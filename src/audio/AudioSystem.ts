import type { EventBus } from '../game/events';
import type { CollisionEvent, ExplosionEvent, WeaponId } from '../game/types';

type AudioContextConstructor = new () => AudioContext;

type AudioScope = {
  AudioContext?: AudioContextConstructor;
  webkitAudioContext?: AudioContextConstructor;
};

type EngineState = {
  active: boolean;
  rpm: number;
  load: number;
  speed: number;
  skid: number;
  kind: string;
};

type ToneOptions = {
  type?: OscillatorType;
  frequency: number;
  endFrequency?: number;
  duration: number;
  volume?: number;
  attack?: number;
  delay?: number;
  detune?: number;
  destination?: AudioNode;
  filterType?: BiquadFilterType;
  filterFrequency?: number;
  filterEndFrequency?: number;
  q?: number;
};

type NoiseOptions = {
  duration: number;
  volume?: number;
  attack?: number;
  delay?: number;
  playbackRate?: number;
  destination?: AudioNode;
  filterType?: BiquadFilterType;
  filterFrequency?: number;
  filterEndFrequency?: number;
  q?: number;
};

type EngineVoice = {
  gain: GainNode;
  filter: BiquadFilterNode;
  oscillators: OscillatorNode[];
  skidGain: GainNode;
  skidFilter: BiquadFilterNode;
};

const MASTER_LEVEL = 0.72;
const MUSIC_LEVEL = 0.18;
const SFX_LEVEL = 0.82;
const AMBIENCE_LEVEL = 0.15;
const ENGINE_LEVEL = 0.44;
const MAX_VOICES = 42;
const MUSIC_BPM = 95;
const MUSIC_STEP_SECONDS = 60 / MUSIC_BPM / 4;
const MUSIC_LOOKAHEAD = 0.12;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function numberOr(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function midiToFrequency(note: number): number {
  return 440 * 2 ** ((note - 69) / 12);
}

function getAudioContextConstructor(): AudioContextConstructor | null {
  const scope = globalThis as unknown as AudioScope;
  if (scope.AudioContext) return scope.AudioContext;
  if (scope.webkitAudioContext) return scope.webkitAudioContext;
  if (typeof window !== 'undefined') {
    const windowScope = window as unknown as AudioScope;
    return windowScope.AudioContext ?? windowScope.webkitAudioContext ?? null;
  }
  return null;
}

/**
 * Fully procedural BRICKFALL audio. The context is created only from start(),
 * which the game calls from a user gesture. All sound is synthesized locally.
 */
export class AudioSystem {
  private readonly events: EventBus;
  private readonly subscriptions: Array<() => void> = [];
  private readonly activeSources = new Set<AudioScheduledSourceNode>();
  private readonly activeVoiceNodes = new Map<AudioScheduledSourceNode, AudioNode[]>();
  private readonly continuousSources = new Set<AudioScheduledSourceNode>();
  private readonly ownedNodes = new Set<AudioNode>();
  private readonly cooldowns = new Map<string, number>();

  private context: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private musicBus: GainNode | null = null;
  private sfxBus: GainNode | null = null;
  private ambienceBus: GainNode | null = null;
  private engineBus: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private engine: EngineVoice | null = null;

  private startPromise: Promise<void> | null = null;
  private started = false;
  private disposed = false;
  private audioEnabled = true;
  private musicEnabled = true;
  private paused = false;
  private hidden = false;
  private time = 0;
  private activeVoices = 0;

  private engineState: EngineState = {
    active: false,
    rpm: 800,
    load: 0,
    speed: 0,
    skid: 0,
    kind: 'sedan',
  };

  private musicStep = 0;
  private musicNextStepTime = 0;
  private musicEnergy = 0;
  private ambientNextTime = 8;
  private visibilityListener: (() => void) | null = null;

  constructor(events: EventBus) {
    this.events = events;
    this.subscribeToEvents();

    if (typeof document !== 'undefined') {
      this.hidden = document.hidden;
      this.visibilityListener = () => {
        this.hidden = document.hidden;
        this.applyMix();
        this.updateEngine();
        if (!this.hidden && this.started && !this.paused && this.context?.state === 'suspended') {
          try {
            void Promise.resolve(this.context.resume()).catch(() => undefined);
          } catch {
            // A visibility change must never interrupt the game.
          }
        }
      };
      document.addEventListener('visibilitychange', this.visibilityListener);
    }
  }

  /** Create/resume WebAudio. Safe to call repeatedly and safe without WebAudio. */
  start(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.startPromise) return this.startPromise;
    this.startPromise = this.initialize();
    return this.startPromise;
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    this.applyMix();
    this.updateEngine();
    if (!paused && this.context) {
      this.musicNextStepTime = this.context.currentTime + 0.05;
      this.ambientNextTime = Math.max(this.ambientNextTime, this.time + 4);
    }
  }

  setAudioEnabled(enabled: boolean): void {
    this.audioEnabled = enabled;
    this.applyMix();
    this.updateEngine();
    if (enabled && !this.hidden && this.context?.state === 'suspended') {
      try {
        void Promise.resolve(this.context.resume()).catch(() => undefined);
      } catch {
        // Resume is best-effort; the next user gesture can retry.
      }
    }
  }

  setMusicEnabled(enabled: boolean): void {
    this.musicEnabled = enabled;
    this.applyMix();
    if (enabled && this.context) {
      this.musicNextStepTime = this.context.currentTime + 0.05;
    }
  }

  update(dt: number, elapsed: number): void {
    try {
      const delta = clamp(numberOr(dt, 0), 0, 0.1);
      this.time += delta;
      // elapsed is intentionally not trusted as an audio clock; dt keeps audio
      // stable across pause/resume and tab visibility changes.
      void elapsed;

      if (!this.context || !this.started || this.disposed) return;
      this.updateEngine();
      this.musicEnergy = Math.max(0, this.musicEnergy - delta * 0.12);

      if (this.hidden) return;
      if (!this.paused && this.audioEnabled && this.musicEnabled) this.scheduleMusic();
      if (!this.paused && this.audioEnabled) this.maybePlayAmbientEvent();

      if (this.cooldowns.size > 160) {
        for (const [key, at] of this.cooldowns) {
          if (this.time - at > 2) this.cooldowns.delete(key);
        }
      }
    } catch {
      // Audio is a presentation layer and must never break the game loop.
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    for (const unsubscribe of this.subscriptions) {
      try {
        unsubscribe();
      } catch {
        // Ignore incomplete EventBus implementations during teardown.
      }
    }
    this.subscriptions.length = 0;

    if (typeof document !== 'undefined' && this.visibilityListener) {
      document.removeEventListener('visibilitychange', this.visibilityListener);
    }
    this.visibilityListener = null;

    for (const source of [...this.continuousSources]) {
      try {
        source.stop();
      } catch {
        // Already stopped sources are harmless.
      }
    }
    this.continuousSources.clear();

    for (const source of [...this.activeSources]) {
      try {
        source.stop();
      } catch {
        // Already stopped sources are harmless.
      }
    }
    for (const nodes of this.activeVoiceNodes.values()) {
      for (const node of nodes) {
        try {
          node.disconnect();
        } catch {
          // Ignore duplicate disconnects.
        }
      }
    }
    this.activeSources.clear();
    this.activeVoiceNodes.clear();
    this.activeVoices = 0;

    for (const node of this.ownedNodes) {
      try {
        node.disconnect();
      } catch {
        // Ignore duplicate disconnects.
      }
    }
    this.ownedNodes.clear();

    const context = this.context;
    this.context = null;
    this.masterGain = null;
    this.compressor = null;
    this.musicBus = null;
    this.sfxBus = null;
    this.ambienceBus = null;
    this.engineBus = null;
    this.noiseBuffer = null;
    this.engine = null;

    if (context && context.state !== 'closed') {
      try {
        void Promise.resolve(context.close()).catch(() => undefined);
      } catch {
        // Closing is best-effort in older WebAudio implementations.
      }
    }
  }

  private async initialize(): Promise<void> {
    try {
      const ContextConstructor = getAudioContextConstructor();
      if (!ContextConstructor) {
        this.started = true;
        return;
      }

      const context = new ContextConstructor();
      this.context = context;
      this.setupGraph(context);
      this.started = true;
      this.createNoiseBuffer(context);
      this.createAmbience(context);
      this.createEngine(context);
      this.musicNextStepTime = context.currentTime + 0.06;
      this.applyMix();

      if (context.state === 'suspended') {
        try {
          await context.resume();
        } catch {
          // A later user gesture can resume the context.
        }
      }
    } catch {
      this.dispose();
    }
  }

  private setupGraph(context: AudioContext): void {
    const compressor = context.createDynamicsCompressor();
    compressor.threshold.value = -18;
    compressor.knee.value = 16;
    compressor.ratio.value = 7;
    compressor.attack.value = 0.003;
    compressor.release.value = 0.24;

    const master = context.createGain();
    master.gain.value = MASTER_LEVEL;
    master.connect(compressor);
    compressor.connect(context.destination);

    const music = context.createGain();
    const sfx = context.createGain();
    const ambience = context.createGain();
    const engine = context.createGain();
    music.gain.value = MUSIC_LEVEL;
    sfx.gain.value = SFX_LEVEL;
    ambience.gain.value = AMBIENCE_LEVEL;
    engine.gain.value = ENGINE_LEVEL;
    music.connect(master);
    sfx.connect(master);
    ambience.connect(master);
    engine.connect(master);

    this.compressor = compressor;
    this.masterGain = master;
    this.musicBus = music;
    this.sfxBus = sfx;
    this.ambienceBus = ambience;
    this.engineBus = engine;
    for (const node of [compressor, master, music, sfx, ambience, engine]) {
      this.ownedNodes.add(node);
    }
  }

  private createNoiseBuffer(context: AudioContext): void {
    const sampleRate = context.sampleRate || 48000;
    const length = Math.max(1, Math.floor(sampleRate * 2));
    const buffer = context.createBuffer(1, length, sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i += 1) {
      data[i] = Math.random() * 2 - 1;
    }
    this.noiseBuffer = buffer;
  }

  private createAmbience(context: AudioContext): void {
    const destination = this.ambienceBus ?? context.destination;

    const humFilter = context.createBiquadFilter();
    humFilter.type = 'lowpass';
    humFilter.frequency.value = 190;
    humFilter.Q.value = 0.7;
    const humGain = context.createGain();
    humGain.gain.value = 0.032;
    humFilter.connect(humGain);
    humGain.connect(destination);
    this.ownedNodes.add(humFilter);
    this.ownedNodes.add(humGain);

    const humSpecs: Array<[OscillatorType, number, number]> = [
      ['sine', 48, 0.028],
      ['triangle', 73, 0.012],
    ];
    for (const [type, frequency, volume] of humSpecs) {
      const oscillator = context.createOscillator();
      oscillator.type = type;
      oscillator.frequency.value = frequency;
      const gain = context.createGain();
      gain.gain.value = volume;
      oscillator.connect(gain);
      gain.connect(humFilter);
      this.ownedNodes.add(gain);
      this.trackContinuous(oscillator, [oscillator, gain]);
    }

    if (!this.noiseBuffer) return;

    const traffic = context.createBufferSource();
    traffic.buffer = this.noiseBuffer;
    traffic.loop = true;
    const trafficFilter = context.createBiquadFilter();
    trafficFilter.type = 'lowpass';
    trafficFilter.frequency.value = 430;
    trafficFilter.Q.value = 0.4;
    const trafficGain = context.createGain();
    trafficGain.gain.value = 0.026;
    traffic.connect(trafficFilter);
    trafficFilter.connect(trafficGain);
    trafficGain.connect(destination);
    this.ownedNodes.add(trafficFilter);
    this.ownedNodes.add(trafficGain);
    this.trackContinuous(traffic, [traffic, trafficFilter, trafficGain]);

    const wind = context.createBufferSource();
    wind.buffer = this.noiseBuffer;
    wind.loop = true;
    wind.playbackRate.value = 0.73;
    const windFilter = context.createBiquadFilter();
    windFilter.type = 'bandpass';
    windFilter.frequency.value = 760;
    windFilter.Q.value = 0.55;
    const windGain = context.createGain();
    windGain.gain.value = 0.014;
    wind.connect(windFilter);
    windFilter.connect(windGain);
    windGain.connect(destination);
    this.ownedNodes.add(windFilter);
    this.ownedNodes.add(windGain);
    this.trackContinuous(wind, [wind, windFilter, windGain]);
  }

  private createEngine(context: AudioContext): void {
    const destination = this.engineBus ?? context.destination;
    const gain = context.createGain();
    gain.gain.value = 0.0001;
    gain.connect(destination);

    const filter = context.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 650;
    filter.Q.value = 1.1;
    filter.connect(gain);
    this.ownedNodes.add(gain);
    this.ownedNodes.add(filter);

    const oscillators: OscillatorNode[] = [];
    const specs: Array<[OscillatorType, number, number]> = [
      ['sawtooth', 58, 0],
      ['square', 29, -7],
      ['triangle', 116, 5],
    ];
    for (const [type, frequency, detune] of specs) {
      const oscillator = context.createOscillator();
      oscillator.type = type;
      oscillator.frequency.value = frequency;
      oscillator.detune.value = detune;
      oscillator.connect(filter);
      oscillators.push(oscillator);
      this.trackContinuous(oscillator, [oscillator]);
    }

    const skidSource = context.createBufferSource();
    skidSource.buffer = this.noiseBuffer;
    skidSource.loop = true;
    const skidFilter = context.createBiquadFilter();
    skidFilter.type = 'bandpass';
    skidFilter.frequency.value = 1700;
    skidFilter.Q.value = 2.2;
    const skidGain = context.createGain();
    skidGain.gain.value = 0.0001;
    skidSource.connect(skidFilter);
    skidFilter.connect(skidGain);
    skidGain.connect(destination);
    this.ownedNodes.add(skidFilter);
    this.ownedNodes.add(skidGain);
    this.trackContinuous(skidSource, [skidSource, skidFilter, skidGain]);

    this.engine = { gain, filter, oscillators, skidGain, skidFilter };
    this.updateEngine();
  }

  private trackContinuous(source: AudioScheduledSourceNode, nodes: AudioNode[]): void {
    this.continuousSources.add(source);
    for (const node of nodes) this.ownedNodes.add(node);
    try {
      source.start();
    } catch {
      // Keep teardown safe if a partial WebAudio implementation rejects start.
    }
  }

  private subscribeToEvents(): void {
    this.subscriptions.push(
      this.events.on('weapon:fire', (payload) => this.onWeaponFire(payload.weaponId)),
      this.events.on('weapon:reloadStart', (payload) => this.onReload(true, payload.weaponId)),
      this.events.on('weapon:reloadEnd', (payload) => this.onReload(false, payload.weaponId)),
      this.events.on('weapon:empty', () => this.onEmpty()),
      this.events.on('weapon:hit', (payload) => this.onWeaponHit(payload.surface, payload.damage)),
      this.events.on('explosion', (payload) => this.onExplosion(payload)),
      this.events.on('building:collapseStart', () => this.onCollapse()),
      this.events.on('chunk:destroyed', (payload) => this.onChunkDestroyed(payload.kind, payload.material)),
      this.events.on('glass:shatter', () => this.onGlassShatter()),
      this.events.on('vehicle:enter', () => this.onVehicleDoor(true)),
      this.events.on('vehicle:exit', () => this.onVehicleDoor(false)),
      this.events.on('vehicle:collision', (payload) => this.onVehicleCollision(payload)),
      this.events.on('vehicle:destroyed', () => this.onVehicleDestroyed()),
      this.events.on('vehicle:engine', (payload) => this.onEngine(payload)),
      this.events.on('player:jump', () => this.onPlayerJump()),
      this.events.on('player:land', (payload) => this.onPlayerLand(payload.impact)),
      this.events.on('player:footstep', (payload) => this.onFootstep(payload.running, payload.surface)),
      this.events.on('player:damaged', (payload) => this.onPlayerDamaged(payload.amount)),
      this.events.on('npc:down', (payload) => this.onNpcDown(payload.kind)),
      this.events.on('npc:panic', () => this.onNpcPanic()),
      this.events.on('notification', (payload) => this.onNotification(payload.tone)),
      this.events.on('game:start', () => this.onGameStart()),
      this.events.on('game:pause', () => this.onGamePause()),
      this.events.on('game:resume', () => this.onGameResume()),
      this.events.on('game:restart', () => this.onGameRestart()),
      this.events.on('audio:enabled', (payload) => this.setAudioEnabled(payload.enabled)),
      this.events.on('audio:music', (payload) => this.setMusicEnabled(payload.enabled)),
    );
    // Game rebroadcasts vehicle explosions as `explosion`; do not subscribe to
    // `vehicle:explode` here or the main boom would play twice.
  }

  private canSound(): boolean {
    return Boolean(
      this.context &&
        this.started &&
        !this.disposed &&
        this.audioEnabled &&
        !this.hidden,
    );
  }

  private ready(key: string, cooldown: number): boolean {
    if (!this.canSound()) return false;
    const previous = this.cooldowns.get(key) ?? -Infinity;
    if (this.time - previous < cooldown) return false;
    this.cooldowns.set(key, this.time);
    return true;
  }

  private applyMix(): void {
    const context = this.context;
    if (!context) return;
    const audible = this.audioEnabled && !this.hidden;
    this.setGain(this.masterGain, audible ? MASTER_LEVEL : 0, 0.025);
    this.setGain(
      this.musicBus,
      audible && this.musicEnabled ? (this.paused ? MUSIC_LEVEL * 0.16 : MUSIC_LEVEL) : 0,
      0.08,
    );
    this.setGain(
      this.ambienceBus,
      audible ? (this.paused ? AMBIENCE_LEVEL * 0.18 : AMBIENCE_LEVEL) : 0,
      0.1,
    );
    this.setGain(this.sfxBus, audible ? (this.paused ? SFX_LEVEL * 0.72 : SFX_LEVEL) : 0, 0.05);
    this.setGain(this.engineBus, audible && !this.paused ? ENGINE_LEVEL : 0, 0.06);
  }

  private setGain(gain: GainNode | null, value: number, timeConstant: number): void {
    if (!gain || !this.context) return;
    try {
      gain.gain.setTargetAtTime(value, this.context.currentTime, timeConstant);
    } catch {
      try {
        gain.gain.value = value;
      } catch {
        // Ignore malformed audio params.
      }
    }
  }

  private smoothParam(param: AudioParam, value: number, timeConstant = 0.06): void {
    if (!this.context) return;
    try {
      param.setTargetAtTime(value, this.context.currentTime, timeConstant);
    } catch {
      try {
        param.value = value;
      } catch {
        // Ignore malformed audio params.
      }
    }
  }

  private onEngine(state: EngineState): void {
    this.engineState = {
      active: Boolean(state.active),
      rpm: clamp(numberOr(state.rpm, 800), 700, 7500),
      load: clamp(numberOr(state.load, 0), 0, 1),
      speed: Math.max(0, numberOr(state.speed, 0)),
      skid: clamp(numberOr(state.skid, 0), 0, 1),
      kind: typeof state.kind === 'string' ? state.kind : 'sedan',
    };
    this.updateEngine();
  }

  private updateEngine(): void {
    const engine = this.engine;
    if (!engine) return;
    const state = this.engineState;
    const active = state.active && !this.paused && !this.hidden && this.audioEnabled;
    const rpm = clamp(state.rpm, 700, 7500);
    const load = clamp(state.load, 0, 1);
    const speed = Math.max(0, state.speed);
    const skid = clamp(state.skid, 0, 1);
    const flavor =
      state.kind === 'muscle'
        ? 0.82
        : state.kind === 'van'
          ? 0.72
          : state.kind === 'taxi'
            ? 1.08
            : state.kind === 'hatch'
              ? 1.12
              : 1;
    const fundamental = (rpm / 60) * 3 * flavor;

    const [main, sub, harmonic] = engine.oscillators;
    if (main) this.smoothParam(main.frequency, fundamental, 0.045);
    if (sub) this.smoothParam(sub.frequency, fundamental * 0.5, 0.055);
    if (harmonic) this.smoothParam(harmonic.frequency, fundamental * 2.01, 0.04);
    this.smoothParam(engine.filter.frequency, 300 + rpm * 0.16 + load * 1000, 0.07);
    this.smoothParam(
      engine.gain.gain,
      active ? 0.075 + load * 0.075 + Math.min(speed / 80, 1) * 0.035 : 0.0001,
      0.09,
    );
    this.smoothParam(engine.skidGain.gain, active ? skid * 0.085 : 0.0001, 0.055);
    this.smoothParam(engine.skidFilter.frequency, 1200 + speed * 45 + skid * 500, 0.08);
  }

  private scheduleMusic(): void {
    const context = this.context;
    if (!context || !this.musicBus) return;
    const horizon = context.currentTime + MUSIC_LOOKAHEAD;
    if (this.musicNextStepTime < context.currentTime - 0.25) {
      this.musicNextStepTime = context.currentTime + 0.05;
    }

    let guard = 0;
    while (this.musicNextStepTime < horizon && guard < 16) {
      this.scheduleMusicStep(this.musicStep, this.musicNextStepTime);
      this.musicNextStepTime += MUSIC_STEP_SECONDS;
      this.musicStep = (this.musicStep + 1) % 64;
      guard += 1;
    }
  }

  private scheduleMusicStep(step: number, time: number): void {
    const context = this.context;
    if (!context) return;
    const destination = this.musicBus ?? context.destination;
    const delay = Math.max(0, time - context.currentTime);
    const bar = Math.floor(step / 16) % 4;
    const beatStep = step % 16;
    const roots = [38, 38, 41, 36];
    const root = roots[bar] ?? 38;
    const energy = this.musicEnergy;
    const tone = (options: ToneOptions) =>
      this.playTone({ ...options, destination, delay: delay + (options.delay ?? 0) });
    const noise = (options: NoiseOptions) =>
      this.playNoise({ ...options, destination, delay: delay + (options.delay ?? 0) });

    if (beatStep === 0 || beatStep === 8 || (beatStep === 11 && energy > 0.45)) {
      tone({
        type: 'sine',
        frequency: 125,
        endFrequency: 43,
        duration: 0.19,
        volume: 0.115,
        attack: 0.002,
      });
      noise({
        duration: 0.035,
        volume: 0.025,
        filterType: 'lowpass',
        filterFrequency: 900,
      });
    }

    if (beatStep === 4 || beatStep === 12) {
      noise({
        duration: 0.13,
        volume: 0.065,
        filterType: 'bandpass',
        filterFrequency: 1750,
        q: 0.8,
      });
      tone({
        type: 'triangle',
        frequency: 185,
        endFrequency: 115,
        duration: 0.09,
        volume: 0.032,
      });
    }

    if (beatStep % 2 === 0 || energy > 0.55) {
      noise({
        duration: beatStep % 4 === 2 ? 0.055 : 0.032,
        volume: 0.014 + energy * 0.009,
        filterType: 'highpass',
        filterFrequency: 5900,
        playbackRate: 1.25,
      });
    }

    const bassSteps = [0, 3, 6, 8, 11, 14];
    const bassOffsets = [0, 0, 7, 0, 3, 10];
    const bassIndex = bassSteps.indexOf(beatStep);
    if (bassIndex >= 0) {
      tone({
        type: 'triangle',
        frequency: midiToFrequency(root + bassOffsets[bassIndex]),
        duration: 0.24,
        volume: 0.055 + energy * 0.012,
        attack: 0.008,
        filterType: 'lowpass',
        filterFrequency: 520,
      });
    }

    if (beatStep === 0) {
      const chord = [0, 3, 7, 10];
      for (const interval of chord) {
        tone({
          type: 'triangle',
          frequency: midiToFrequency(root + 24 + interval),
          duration: 2.35,
          volume: 0.012,
          attack: 0.38,
          filterType: 'lowpass',
          filterFrequency: 1050,
        });
      }
    }

    if (beatStep === 6 || (beatStep === 14 && bar % 2 === 1)) {
      tone({
        type: 'triangle',
        frequency: midiToFrequency(root + 36 + (bar === 2 ? 3 : 0)),
        endFrequency: midiToFrequency(root + 31 + (bar === 2 ? 3 : 0)),
        duration: 0.19,
        volume: 0.024,
        attack: 0.004,
        filterType: 'lowpass',
        filterFrequency: 2100,
      });
    }

    if ((bar === 1 || bar === 3) && beatStep === 12) {
      tone({
        type: 'sawtooth',
        frequency: midiToFrequency(root + 12),
        duration: 0.28,
        volume: 0.018,
        attack: 0.015,
        filterType: 'lowpass',
        filterFrequency: 900,
      });
      tone({
        type: 'sawtooth',
        frequency: midiToFrequency(root + 19),
        duration: 0.28,
        volume: 0.014,
        attack: 0.015,
        filterType: 'lowpass',
        filterFrequency: 1100,
      });
    }
  }

  private maybePlayAmbientEvent(): void {
    if (this.time < this.ambientNextTime) return;
    this.ambientNextTime = this.time + 11 + Math.random() * 17;
    const choice = Math.random();
    if (choice < 0.42) {
      // Distant two-tone siren, deliberately quiet and filtered.
      this.playTone({
        type: 'sine',
        frequency: 620,
        endFrequency: 920,
        duration: 1.5,
        volume: 0.012,
        attack: 0.25,
        filterType: 'lowpass',
        filterFrequency: 1300,
      });
      this.playTone({
        type: 'sine',
        frequency: 920,
        endFrequency: 620,
        duration: 1.5,
        volume: 0.009,
        attack: 0.2,
        delay: 1.5,
        filterType: 'lowpass',
        filterFrequency: 1200,
      });
    } else if (choice < 0.72) {
      // A far-off car horn.
      this.playTone({
        type: 'square',
        frequency: 196,
        duration: 0.42,
        volume: 0.009,
        attack: 0.025,
        filterType: 'lowpass',
        filterFrequency: 700,
      });
      this.playTone({
        type: 'square',
        frequency: 247,
        duration: 0.42,
        volume: 0.007,
        attack: 0.025,
        filterType: 'lowpass',
        filterFrequency: 700,
      });
    } else {
      // Small synthesized pigeon coo/flight flutter.
      this.playNoise({
        duration: 0.11,
        volume: 0.012,
        filterType: 'bandpass',
        filterFrequency: 1250,
        q: 1.4,
      });
      this.playTone({
        type: 'sine',
        frequency: 880,
        endFrequency: 540,
        duration: 0.16,
        volume: 0.009,
        attack: 0.015,
      });
    }
  }

  private onWeaponFire(weaponId: WeaponId): void {
    const cooldown = weaponId === 'rifle' ? 0.035 : weaponId === 'rocket' ? 0.18 : 0.07;
    if (!this.ready(`fire:${weaponId}`, cooldown)) return;

    if (weaponId === 'rifle') {
      this.playNoise({
        duration: 0.095,
        volume: 0.27,
        filterType: 'bandpass',
        filterFrequency: 1900,
        filterEndFrequency: 480,
        q: 0.65,
      });
      this.playTone({
        type: 'sawtooth',
        frequency: 215,
        endFrequency: 62,
        duration: 0.085,
        volume: 0.17,
        filterType: 'lowpass',
        filterFrequency: 2200,
      });
      this.playNoise({
        duration: 0.045,
        volume: 0.09,
        delay: 0.026,
        filterType: 'highpass',
        filterFrequency: 2600,
      });
    } else if (weaponId === 'rocket') {
      this.playNoise({
        duration: 0.72,
        volume: 0.19,
        attack: 0.018,
        filterType: 'bandpass',
        filterFrequency: 260,
        filterEndFrequency: 1650,
        q: 0.7,
      });
      this.playTone({
        type: 'sawtooth',
        frequency: 105,
        endFrequency: 38,
        duration: 0.38,
        volume: 0.2,
        filterType: 'lowpass',
        filterFrequency: 750,
      });
      this.playNoise({
        duration: 0.5,
        volume: 0.07,
        delay: 0.12,
        filterType: 'lowpass',
        filterFrequency: 520,
      });
    } else {
      this.playNoise({
        duration: 0.16,
        volume: 0.3,
        filterType: 'highpass',
        filterFrequency: 1050,
        filterEndFrequency: 240,
        q: 0.7,
      });
      this.playTone({
        type: 'square',
        frequency: 175,
        endFrequency: 54,
        duration: 0.13,
        volume: 0.2,
        filterType: 'lowpass',
        filterFrequency: 1800,
      });
      this.playTone({
        type: 'sine',
        frequency: 92,
        endFrequency: 40,
        duration: 0.18,
        volume: 0.16,
      });
    }
  }

  private onReload(starting: boolean, weaponId: WeaponId): void {
    if (!this.ready(starting ? 'reload:start' : 'reload:end', 0.08)) return;
    const rocket = weaponId === 'rocket';
    this.playTone({
      type: 'square',
      frequency: starting ? 620 : 390,
      endFrequency: starting ? 280 : 170,
      duration: 0.055,
      volume: rocket ? 0.07 : 0.045,
      filterType: 'bandpass',
      filterFrequency: 1200,
      q: 1.2,
    });
    this.playNoise({
      duration: 0.045,
      volume: 0.035,
      delay: starting ? 0.09 : 0.04,
      filterType: 'highpass',
      filterFrequency: 1700,
    });
    if (!starting) {
      this.playTone({
        type: 'triangle',
        frequency: 240,
        endFrequency: 130,
        duration: 0.09,
        volume: 0.055,
        delay: 0.1,
      });
    }
  }

  private onEmpty(): void {
    if (!this.ready('empty', 0.12)) return;
    this.playTone({
      type: 'square',
      frequency: 1100,
      endFrequency: 420,
      duration: 0.035,
      volume: 0.035,
      filterType: 'highpass',
      filterFrequency: 900,
    });
  }

  private onWeaponHit(
    surface: 'structure' | 'glass' | 'vehicle' | 'npc' | 'ground' | 'prop',
    damage: number,
  ): void {
    if (!this.ready(`hit:${surface}`, 0.025)) return;
    const strength = clamp(numberOr(damage, 20) / 90, 0.25, 1.4);
    if (surface === 'glass') {
      this.playNoise({
        duration: 0.12,
        volume: 0.07 * strength,
        filterType: 'highpass',
        filterFrequency: 2500,
      });
      this.playTone({
        type: 'sine',
        frequency: 2200,
        endFrequency: 1300,
        duration: 0.1,
        volume: 0.025 * strength,
      });
    } else if (surface === 'vehicle') {
      this.playTone({
        type: 'square',
        frequency: 720,
        endFrequency: 290,
        duration: 0.11,
        volume: 0.045 * strength,
        filterType: 'bandpass',
        filterFrequency: 1300,
        q: 2,
      });
      this.playNoise({
        duration: 0.08,
        volume: 0.055 * strength,
        filterType: 'bandpass',
        filterFrequency: 900,
      });
    } else if (surface === 'npc') {
      this.playTone({
        type: 'sine',
        frequency: 150,
        endFrequency: 75,
        duration: 0.1,
        volume: 0.045 * strength,
      });
    } else {
      this.playNoise({
        duration: surface === 'ground' ? 0.11 : 0.075,
        volume: 0.065 * strength,
        filterType: surface === 'ground' ? 'lowpass' : 'bandpass',
        filterFrequency: surface === 'ground' ? 420 : 1050,
        filterEndFrequency: 180,
      });
      if (surface === 'structure' || surface === 'prop') {
        this.playTone({
          type: 'triangle',
          frequency: 190,
          endFrequency: 85,
          duration: 0.07,
          volume: 0.035 * strength,
        });
      }
    }
  }

  private onExplosion(event: ExplosionEvent): void {
    this.musicEnergy = 1;
    if (!this.ready('explosion', 0.12)) return;
    const power = clamp(
      0.65 + numberOr(event.radius, 10) / 22 + numberOr(event.damage, 400) / 1800,
      0.65,
      1.45,
    );

    this.playTone({
      type: 'sine',
      frequency: 88,
      endFrequency: 27,
      duration: 1.35,
      volume: 0.42 * power,
      attack: 0.004,
      filterType: 'lowpass',
      filterFrequency: 240,
    });
    this.playTone({
      type: 'sawtooth',
      frequency: 52,
      endFrequency: 24,
      duration: 2.1,
      volume: 0.13 * power,
      attack: 0.01,
      filterType: 'lowpass',
      filterFrequency: 170,
    });
    this.playNoise({
      duration: 2.8,
      volume: 0.34 * power,
      attack: 0.006,
      filterType: 'lowpass',
      filterFrequency: 620,
      filterEndFrequency: 75,
      q: 0.6,
    });
    this.playNoise({
      duration: 0.2,
      volume: 0.24 * power,
      filterType: 'highpass',
      filterFrequency: 1500,
      filterEndFrequency: 350,
    });

    // A sparse debris tail, rather than a continuous noisy wall.
    for (let i = 0; i < 6; i += 1) {
      this.playNoise({
        duration: 0.07 + Math.random() * 0.06,
        volume: 0.025 + Math.random() * 0.025,
        delay: 0.28 + i * 0.19 + Math.random() * 0.08,
        playbackRate: 0.7 + Math.random() * 0.7,
        filterType: 'bandpass',
        filterFrequency: 350 + Math.random() * 1100,
        q: 1.1,
      });
    }
  }

  private onCollapse(): void {
    this.musicEnergy = Math.max(this.musicEnergy, 0.85);
    if (!this.ready('collapse', 0.65)) return;
    this.playNoise({
      duration: 4.8,
      volume: 0.2,
      attack: 0.08,
      filterType: 'lowpass',
      filterFrequency: 190,
      filterEndFrequency: 42,
      q: 0.8,
    });
    this.playTone({
      type: 'sawtooth',
      frequency: 68,
      endFrequency: 31,
      duration: 3.8,
      volume: 0.075,
      attack: 0.12,
      filterType: 'lowpass',
      filterFrequency: 210,
    });
    this.playTone({
      type: 'triangle',
      frequency: 113,
      endFrequency: 47,
      duration: 2.9,
      volume: 0.045,
      attack: 0.18,
      delay: 0.25,
      filterType: 'lowpass',
      filterFrequency: 330,
    });
  }

  private onChunkDestroyed(
    kind: 'column' | 'slab' | 'wall' | 'facade' | 'roof' | 'trim',
    material: string,
  ): void {
    if (!this.ready('chunk', 0.045)) return;
    const heavy = kind === 'column' || kind === 'slab';
    this.playTone({
      type: 'sine',
      frequency: heavy ? 105 : 150,
      endFrequency: heavy ? 38 : 62,
      duration: heavy ? 0.28 : 0.16,
      volume: heavy ? 0.16 : 0.09,
      filterType: 'lowpass',
      filterFrequency: 360,
    });
    this.playNoise({
      duration: heavy ? 0.24 : 0.13,
      volume: heavy ? 0.12 : 0.075,
      filterType: 'lowpass',
      filterFrequency: material === 'steel' ? 1500 : 700,
      filterEndFrequency: 120,
    });
    if (material === 'brick' || material === 'concrete' || kind === 'facade') {
      this.playNoise({
        duration: 0.065,
        volume: 0.055,
        delay: 0.025,
        filterType: 'highpass',
        filterFrequency: 1800,
      });
    }
  }

  private onGlassShatter(): void {
    if (!this.ready('glass', 0.055)) return;
    this.playNoise({
      duration: 0.38,
      volume: 0.16,
      filterType: 'highpass',
      filterFrequency: 2400,
      filterEndFrequency: 4200,
      q: 0.7,
    });
    for (let i = 0; i < 5; i += 1) {
      this.playTone({
        type: 'sine',
        frequency: 1700 + Math.random() * 2600,
        endFrequency: 900 + Math.random() * 1800,
        duration: 0.12 + Math.random() * 0.16,
        volume: 0.022 + Math.random() * 0.018,
        delay: i * 0.025,
      });
    }
  }

  private onVehicleDoor(entering: boolean): void {
    if (entering) {
      if (!this.ready('vehicle:enter', 0.15)) return;
    } else {
      this.engineState.active = false;
      this.updateEngine();
      if (!this.ready('vehicle:exit', 0.15)) return;
    }
    this.playTone({
      type: 'sine',
      frequency: entering ? 105 : 88,
      endFrequency: 42,
      duration: 0.2,
      volume: 0.13,
      filterType: 'lowpass',
      filterFrequency: 400,
    });
    this.playNoise({
      duration: 0.12,
      volume: 0.075,
      filterType: 'bandpass',
      filterFrequency: 520,
      q: 1.1,
    });
    if (entering) {
      this.playTone({
        type: 'triangle',
        frequency: 170,
        endFrequency: 260,
        duration: 0.18,
        volume: 0.035,
        delay: 0.12,
      });
    }
  }

  private onVehicleCollision(event: CollisionEvent): void {
    if (!this.ready('vehicle:collision', 0.055)) return;
    const intensity = clamp(numberOr(event.impact, 8) / 24, 0.12, 1.5);
    this.playNoise({
      duration: 0.24,
      volume: 0.13 * intensity,
      filterType: 'bandpass',
      filterFrequency: 420,
      filterEndFrequency: 110,
      q: 0.8,
    });
    this.playTone({
      type: 'square',
      frequency: 82,
      endFrequency: 34,
      duration: 0.2,
      volume: 0.11 * intensity,
      filterType: 'lowpass',
      filterFrequency: 420,
    });
    if (event.other === 'vehicle' || event.other === 'chunk') {
      this.playTone({
        type: 'triangle',
        frequency: 680 + Math.random() * 300,
        endFrequency: 230,
        duration: 0.16,
        volume: 0.035 * intensity,
        filterType: 'bandpass',
        filterFrequency: 1200,
        q: 2,
      });
    }
  }

  private onVehicleDestroyed(): void {
    this.musicEnergy = Math.max(this.musicEnergy, 0.7);
    if (!this.ready('vehicle:destroyed', 0.2)) return;
    // The main boom belongs to `explosion`; this is only a short wreck flourish.
    this.playNoise({
      duration: 0.38,
      volume: 0.11,
      filterType: 'highpass',
      filterFrequency: 1800,
      filterEndFrequency: 700,
    });
    this.playTone({
      type: 'square',
      frequency: 130,
      endFrequency: 42,
      duration: 0.24,
      volume: 0.09,
      filterType: 'lowpass',
      filterFrequency: 500,
    });
    for (let i = 0; i < 3; i += 1) {
      this.playTone({
        type: 'sine',
        frequency: 1900 + i * 570,
        endFrequency: 1100 + i * 240,
        duration: 0.1,
        volume: 0.018,
        delay: 0.04 + i * 0.045,
      });
    }
  }

  private onPlayerJump(): void {
    if (!this.ready('player:jump', 0.15)) return;
    this.playTone({
      type: 'triangle',
      frequency: 170,
      endFrequency: 310,
      duration: 0.12,
      volume: 0.035,
      filterType: 'lowpass',
      filterFrequency: 900,
    });
    this.playNoise({
      duration: 0.07,
      volume: 0.025,
      filterType: 'lowpass',
      filterFrequency: 600,
    });
  }

  private onPlayerLand(impact: number): void {
    if (!this.ready('player:land', 0.12)) return;
    const strength = clamp(numberOr(impact, 1) / 8, 0.2, 1.4);
    this.playTone({
      type: 'sine',
      frequency: 95,
      endFrequency: 42,
      duration: 0.16,
      volume: 0.075 * strength,
    });
    this.playNoise({
      duration: 0.12,
      volume: 0.055 * strength,
      filterType: 'lowpass',
      filterFrequency: 480,
    });
  }

  private onFootstep(running: boolean, surface: string): void {
    if (!this.ready('footstep', running ? 0.19 : 0.27)) return;
    this.playNoise({
      duration: 0.075,
      volume: running ? 0.052 : 0.035,
      filterType: surface === 'metal' ? 'bandpass' : 'lowpass',
      filterFrequency: surface === 'metal' ? 1300 : 520,
      filterEndFrequency: 180,
      q: surface === 'metal' ? 1.8 : 0.6,
    });
    if (surface === 'metal') {
      this.playTone({
        type: 'triangle',
        frequency: 420,
        endFrequency: 190,
        duration: 0.06,
        volume: 0.018,
      });
    }
  }

  private onPlayerDamaged(amount: number): void {
    if (!this.ready('player:damaged', 0.18)) return;
    const strength = clamp(numberOr(amount, 10) / 40, 0.25, 1.3);
    this.playTone({
      type: 'sawtooth',
      frequency: 130,
      endFrequency: 65,
      duration: 0.22,
      volume: 0.055 * strength,
      filterType: 'lowpass',
      filterFrequency: 600,
    });
    this.playNoise({
      duration: 0.13,
      volume: 0.045 * strength,
      filterType: 'bandpass',
      filterFrequency: 700,
    });
  }

  private onNpcDown(kind: 'pedestrian' | 'driver'): void {
    if (!this.ready('npc:down', 0.16)) return;
    this.playTone({
      type: 'triangle',
      frequency: kind === 'driver' ? 390 : 520,
      endFrequency: 190,
      duration: 0.22,
      volume: 0.026,
      attack: 0.015,
      filterType: 'bandpass',
      filterFrequency: 850,
      q: 1.4,
    });
  }

  private onNpcPanic(): void {
    if (!this.ready('npc:panic', 0.22)) return;
    this.playTone({
      type: 'triangle',
      frequency: 610,
      endFrequency: 330,
      duration: 0.16,
      volume: 0.018,
      attack: 0.01,
      filterType: 'bandpass',
      filterFrequency: 1100,
      q: 1.5,
    });
    this.playTone({
      type: 'sine',
      frequency: 740,
      endFrequency: 420,
      duration: 0.12,
      volume: 0.012,
      delay: 0.09,
    });
  }

  private onNotification(tone: 'info' | 'danger' | 'success' | 'chaos' | undefined): void {
    if (!this.ready('notification', 0.09)) return;
    const frequency =
      tone === 'danger' ? 180 : tone === 'success' ? 880 : tone === 'chaos' ? 440 : 660;
    this.playTone({
      type: 'sine',
      frequency,
      endFrequency: frequency * (tone === 'danger' ? 0.72 : 1.12),
      duration: 0.11,
      volume: 0.026,
      attack: 0.005,
    });
    if (tone === 'success' || tone === 'chaos') {
      this.playTone({
        type: 'sine',
        frequency: frequency * 1.25,
        duration: 0.1,
        volume: 0.018,
        delay: 0.07,
      });
    }
  }

  private onGameStart(): void {
    this.musicStep = 0;
    this.musicEnergy = 0.25;
    if (this.context) this.musicNextStepTime = this.context.currentTime + 0.05;
    if (!this.ready('game:start', 0.3)) return;
    this.playTone({
      type: 'sawtooth',
      frequency: 72,
      endFrequency: 144,
      duration: 0.42,
      volume: 0.055,
      attack: 0.03,
      filterType: 'lowpass',
      filterFrequency: 700,
    });
    this.playNoise({
      duration: 0.35,
      volume: 0.035,
      filterType: 'bandpass',
      filterFrequency: 500,
      filterEndFrequency: 1600,
    });
  }

  private onGamePause(): void {
    this.setPaused(true);
    if (!this.ready('game:pause', 0.2)) return;
    this.playTone({
      type: 'triangle',
      frequency: 330,
      endFrequency: 220,
      duration: 0.16,
      volume: 0.035,
    });
  }

  private onGameResume(): void {
    this.setPaused(false);
    if (!this.ready('game:resume', 0.2)) return;
    this.playTone({
      type: 'triangle',
      frequency: 220,
      endFrequency: 440,
      duration: 0.16,
      volume: 0.035,
    });
  }

  private onGameRestart(): void {
    this.engineState.active = false;
    this.musicStep = 0;
    this.musicEnergy = 0;
    this.updateEngine();
    if (this.context) this.musicNextStepTime = this.context.currentTime + 0.05;
  }

  private playTone(options: ToneOptions): void {
    const context = this.context;
    if (!context || !this.canSound() || this.activeVoices >= MAX_VOICES) return;
    const duration = Math.max(0.02, numberOr(options.duration, 0.1));
    const now = context.currentTime + Math.max(0, numberOr(options.delay, 0));
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    const nodes: AudioNode[] = [oscillator, gain];
    oscillator.type = options.type ?? 'sine';
    oscillator.detune.value = numberOr(options.detune, 0);
    oscillator.frequency.setValueAtTime(Math.max(1, options.frequency), now);
    if (options.endFrequency !== undefined) {
      oscillator.frequency.exponentialRampToValueAtTime(
        Math.max(1, options.endFrequency),
        now + duration,
      );
    }

    if (options.filterType) {
      const filter = context.createBiquadFilter();
      filter.type = options.filterType;
      filter.frequency.setValueAtTime(
        Math.max(20, options.filterFrequency ?? 1200),
        now,
      );
      if (options.filterEndFrequency !== undefined) {
        filter.frequency.exponentialRampToValueAtTime(
          Math.max(20, options.filterEndFrequency),
          now + duration,
        );
      }
      filter.Q.value = numberOr(options.q, 0.7);
      oscillator.connect(filter);
      filter.connect(gain);
      nodes.push(filter);
    } else {
      oscillator.connect(gain);
    }
    gain.connect(options.destination ?? this.sfxBus ?? context.destination);
    this.envelope(gain.gain, now, duration, options.volume ?? 0.08, options.attack);

    if (!this.trackOneShot(oscillator, nodes)) return;
    try {
      oscillator.start(now);
      oscillator.stop(now + duration + 0.025);
    } catch {
      this.finishVoice(oscillator);
    }
  }

  private playNoise(options: NoiseOptions): void {
    const context = this.context;
    if (!context || !this.noiseBuffer || !this.canSound() || this.activeVoices >= MAX_VOICES) return;
    const duration = Math.max(0.02, numberOr(options.duration, 0.1));
    const now = context.currentTime + Math.max(0, numberOr(options.delay, 0));
    const source = context.createBufferSource();
    source.buffer = this.noiseBuffer;
    source.playbackRate.value = Math.max(0.25, numberOr(options.playbackRate, 1));
    const gain = context.createGain();
    const nodes: AudioNode[] = [source, gain];

    if (options.filterType) {
      const filter = context.createBiquadFilter();
      filter.type = options.filterType;
      filter.frequency.setValueAtTime(
        Math.max(20, options.filterFrequency ?? 1200),
        now,
      );
      if (options.filterEndFrequency !== undefined) {
        filter.frequency.exponentialRampToValueAtTime(
          Math.max(20, options.filterEndFrequency),
          now + duration,
        );
      }
      filter.Q.value = numberOr(options.q, 0.7);
      source.connect(filter);
      filter.connect(gain);
      nodes.push(filter);
    } else {
      source.connect(gain);
    }
    gain.connect(options.destination ?? this.sfxBus ?? context.destination);
    this.envelope(gain.gain, now, duration, options.volume ?? 0.08, options.attack);

    if (!this.trackOneShot(source, nodes)) return;
    try {
      source.start(now);
      source.stop(now + duration + 0.025);
    } catch {
      this.finishVoice(source);
    }
  }

  private envelope(
    param: AudioParam,
    now: number,
    duration: number,
    volume: number,
    attack = 0.004,
  ): void {
    const peak = Math.max(0.0001, volume);
    const attackTime = Math.min(duration * 0.45, Math.max(0.001, attack));
    try {
      param.setValueAtTime(0.0001, now);
      param.linearRampToValueAtTime(peak, now + attackTime);
      param.exponentialRampToValueAtTime(0.0001, now + duration);
    } catch {
      try {
        param.value = peak;
      } catch {
        // Ignore malformed audio params.
      }
    }
  }

  private trackOneShot(source: AudioScheduledSourceNode, nodes: AudioNode[]): boolean {
    if (this.activeVoices >= MAX_VOICES) {
      for (const node of nodes) {
        try {
          node.disconnect();
        } catch {
          // Ignore cleanup errors.
        }
      }
      return false;
    }
    this.activeVoices += 1;
    this.activeSources.add(source);
    this.activeVoiceNodes.set(source, nodes);
    source.onended = () => this.finishVoice(source);
    return true;
  }

  private finishVoice(source: AudioScheduledSourceNode): void {
    if (!this.activeSources.has(source)) return;
    this.activeSources.delete(source);
    this.activeVoices = Math.max(0, this.activeVoices - 1);
    const nodes = this.activeVoiceNodes.get(source) ?? [];
    this.activeVoiceNodes.delete(source);
    for (const node of nodes) {
      try {
        node.disconnect();
      } catch {
        // Ignore duplicate disconnects.
      }
    }
    source.onended = null;
  }
}
