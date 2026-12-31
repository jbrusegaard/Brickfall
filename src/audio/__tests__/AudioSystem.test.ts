import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventBus } from '../../game/events';
import { AudioSystem } from '../AudioSystem';

class FakeAudioParam {
  value = 0;

  setValueAtTime(value: number): this {
    this.value = value;
    return this;
  }

  linearRampToValueAtTime(value: number): this {
    this.value = value;
    return this;
  }

  exponentialRampToValueAtTime(value: number): this {
    this.value = value;
    return this;
  }

  setTargetAtTime(value: number): this {
    this.value = value;
    return this;
  }

  cancelScheduledValues(): this {
    return this;
  }
}

class FakeAudioNode {
  connect<T extends FakeAudioNode>(destination: T): T {
    return destination;
  }

  disconnect(): void {}
}

class FakeAudioSource extends FakeAudioNode {
  onended: (() => void) | null = null;

  start(): void {}

  stop(): void {
    this.onended?.();
  }
}

class FakeGain extends FakeAudioNode {
  gain = new FakeAudioParam();
}

class FakeFilter extends FakeAudioNode {
  frequency = new FakeAudioParam();
  Q = new FakeAudioParam();
  gain = new FakeAudioParam();
  type = 'lowpass';
}

class FakeOscillator extends FakeAudioSource {
  type: OscillatorType = 'sine';
  frequency = new FakeAudioParam();
  detune = new FakeAudioParam();
}

class FakeBufferSource extends FakeAudioSource {
  buffer: AudioBuffer | null = null;
  loop = false;
  playbackRate = new FakeAudioParam();
}

class FakeCompressor extends FakeAudioNode {
  threshold = new FakeAudioParam();
  knee = new FakeAudioParam();
  ratio = new FakeAudioParam();
  attack = new FakeAudioParam();
  release = new FakeAudioParam();
}

class FakeAudioContext {
  static instances: FakeAudioContext[] = [];

  currentTime = 0;
  sampleRate = 48000;
  state = 'suspended';
  destination = new FakeAudioNode();
  oscillatorCount = 0;
  resumeCount = 0;
  closeCount = 0;

  constructor() {
    FakeAudioContext.instances.push(this);
  }

  createGain(): FakeGain {
    return new FakeGain();
  }

  createDynamicsCompressor(): FakeCompressor {
    return new FakeCompressor();
  }

  createBiquadFilter(): FakeFilter {
    return new FakeFilter();
  }

  createOscillator(): FakeOscillator {
    this.oscillatorCount += 1;
    return new FakeOscillator();
  }

  createBufferSource(): FakeBufferSource {
    return new FakeBufferSource();
  }

  createBuffer(channels: number, length: number, sampleRate: number): AudioBuffer {
    const data = Array.from({ length: channels }, () => new Float32Array(length));
    return {
      numberOfChannels: channels,
      length,
      sampleRate,
      getChannelData: (channel: number) => data[channel],
    } as AudioBuffer;
  }

  resume(): Promise<void> {
    this.state = 'running';
    this.resumeCount += 1;
    return Promise.resolve();
  }

  suspend(): Promise<void> {
    this.state = 'suspended';
    return Promise.resolve();
  }

  close(): Promise<void> {
    this.state = 'closed';
    this.closeCount += 1;
    return Promise.resolve();
  }
}

const point = { x: 0, y: 0, z: 0 };
const direction = { x: 0, y: 0, z: -1 };

const explosion = {
  position: point,
  radius: 10,
  damage: 500,
  impulse: 20,
  source: 'rocket' as const,
};

afterEach(() => {
  FakeAudioContext.instances = [];
  vi.unstubAllGlobals();
});

describe('AudioSystem', () => {
  it('starts and updates safely when WebAudio is unavailable', async () => {
    vi.stubGlobal('AudioContext', undefined);
    vi.stubGlobal('webkitAudioContext', undefined);
    const events = new EventBus();
    const audio = new AudioSystem(events);

    await expect(audio.start()).resolves.toBeUndefined();
    await expect(audio.start()).resolves.toBeUndefined();
    expect(() => {
      events.emit('weapon:fire', {
        weaponId: 'sidearm',
        origin: point,
        direction,
        muzzle: point,
      });
      events.emit('explosion', explosion);
      audio.setPaused(true);
      audio.setAudioEnabled(false);
      audio.setMusicEnabled(false);
      audio.update(1 / 60, 1);
      audio.dispose();
    }).not.toThrow();
  });

  it('uses the webkit fallback and creates only one context', async () => {
    vi.stubGlobal('AudioContext', undefined);
    vi.stubGlobal('webkitAudioContext', FakeAudioContext);
    const events = new EventBus();
    const audio = new AudioSystem(events);

    await audio.start();
    await audio.start();

    expect(FakeAudioContext.instances).toHaveLength(1);
    expect(FakeAudioContext.instances[0].resumeCount).toBeGreaterThan(0);
    audio.dispose();
  });

  it('subscribes to gameplay events without duplicating vehicle explosions', async () => {
    vi.stubGlobal('AudioContext', FakeAudioContext);
    const events = new EventBus();
    const audio = new AudioSystem(events);
    const requiredEvents = [
      'weapon:fire',
      'weapon:reloadStart',
      'weapon:reloadEnd',
      'weapon:empty',
      'weapon:hit',
      'explosion',
      'building:collapseStart',
      'chunk:destroyed',
      'glass:shatter',
      'vehicle:enter',
      'vehicle:exit',
      'vehicle:collision',
      'vehicle:destroyed',
      'vehicle:engine',
      'player:jump',
      'player:land',
      'player:footstep',
      'player:damaged',
      'npc:down',
      'npc:panic',
      'notification',
      'game:start',
      'game:pause',
      'game:resume',
    ] as const;

    for (const event of requiredEvents) {
      expect(events.listenerCount(event), event).toBeGreaterThan(0);
    }
    expect(events.listenerCount('vehicle:explode')).toBe(0);

    await audio.start();
    const context = FakeAudioContext.instances[0];
    const before = context.oscillatorCount;
    events.emit('vehicle:explode', { ...explosion, vehicleId: 7 });
    expect(context.oscillatorCount).toBe(before);
    events.emit('explosion', explosion);
    expect(context.oscillatorCount).toBeGreaterThan(before);
    audio.dispose();
    expect(context.closeCount).toBe(1);
  });

  it('handles mix controls, engine updates, pause, and disposal', async () => {
    vi.stubGlobal('AudioContext', FakeAudioContext);
    const events = new EventBus();
    const audio = new AudioSystem(events);
    await audio.start();

    expect(() => {
      audio.setAudioEnabled(false);
      audio.setMusicEnabled(false);
      audio.setPaused(true);
      events.emit('vehicle:engine', {
        active: true,
        rpm: 4200,
        load: 0.8,
        speed: 24,
        skid: 0.7,
        kind: 'muscle',
      });
      audio.update(1 / 60, 1);
      audio.setPaused(false);
      audio.setAudioEnabled(true);
      audio.setMusicEnabled(true);
      audio.update(1 / 60, 2);
    }).not.toThrow();
    audio.dispose();
  });
});
