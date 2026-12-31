/**
 * BRICKFALL — lead-owned game orchestrator.
 *
 * Owns the frame loop, pause/resume/death flow, explosion queue, scoring,
 * objectives, notifications, HUD snapshots, and the QA debug bridge.
 */
import * as THREE from 'three';
import { EventBus } from './events';
import type {
  BuildingStatus,
  CollisionEvent,
  ExplosionEvent,
  GameScreen,
  HudSnapshot,
  MinimapEntity,
  NotificationItem,
  NpcRayHit,
  ObjectiveState,
  PlayerSnapshot,
  QualityLevel,
  UIApi,
  Vec3,
  VehicleInput,
  WeaponHudState,
  WeaponId,
} from './types';
import {
  CAMERA,
  DESTRUCTION,
  HEAT,
  OBJECTIVE_DEFS,
  SCORE,
  WEAPONS,
} from './config';
import { BUILDING_PLANS, BUILDING_PLAN_BY_ID } from '../world/plans';
import { RenderSystem } from '../render/RenderSystem';
import { VFXSystem } from '../vfx/VFX';
import { createCity, type CityInstance } from '../world/City';
import { createBuildings, type BuildingsInstance } from '../world/Buildings';
import { StructuralSystem } from '../physics/Structure';
import { VehicleSystem } from '../vehicles/VehicleSystem';
import { PlayerController } from '../player/PlayerController';
import { AudioSystem } from '../audio/AudioSystem';
import { NPCSystem } from '../npc/NPCSystem';

const SIM_DT = 1 / 60;
const MAX_SUBSTEPS = 4;
const MAX_PENDING_EXPLOSIONS = 64;
const MAX_EXPLOSIONS_PER_STEP = 8;

/** Duck-typed NPC system contract; filled in once the NPC module lands. */
export interface NPCSystemLike {
  update(dt: number, elapsed: number, playerPosition: Vec3): void;
  raycast(origin: Vec3, direction: Vec3, maxDistance: number): NpcRayHit | null;
  damage(npcId: number, amount: number, point?: Vec3, direction?: Vec3): void;
  applyBlast(center: Vec3, radius: number, damage: number): void;
  getMinimapEntities(): MinimapEntity[];
  dispose(): void;
}

export interface BrickfallDebugApi {
  getState(): Record<string, unknown>;
  getSnapshot(): HudSnapshot | null;
  start(): void;
  pause(): void;
  resume(): void;
  respawn(): void;
  restart(): void;
  teleport(x: number, y: number, z: number, yaw?: number): void;
  explode(x: number, y: number, z: number, radius?: number, damage?: number, impulse?: number): void;
  collapseBuilding(buildingId: number): void;
  damageChunk(chunkId: number, amount: number): void;
  damageVehicle(vehicleId: number, amount: number): void;
  setVehicleInput(input: VehicleInput): void;
  getBuildings(): Record<string, unknown>[];
  getBuildingStatuses(): BuildingStatus[];
  getVehicles(): Record<string, unknown>;
  getNpcs(): { id: number; x: number; z: number; down: boolean }[];
  getPlayer(): Record<string, unknown>;
  getChunks(buildingId?: number): { id: number; buildingId: number; kind: string; floor: number; center: Vec3; size: [number, number, number] }[];
  getStructuralStats(): Record<string, unknown>;
  getPerformance(): Record<string, unknown>;
  advance(seconds: number): void;
}

declare global {
  interface Window {
    __BRICKFALL__?: BrickfallDebugApi;
  }
}

const nextFrame = (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => resolve()));

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

export class Game {
  private readonly canvas: HTMLCanvasElement;
  private readonly ui: UIApi;
  private events!: EventBus;
  private render!: RenderSystem;
  private audio!: AudioSystem;
  private city!: CityInstance;
  private buildings!: BuildingsInstance;
  private structural!: StructuralSystem;
  private vehicles!: VehicleSystem;
  private player!: PlayerController;
  private vfx!: VFXSystem;
  private npcs: NPCSystem | null = null;

  private screen: GameScreen = 'loading';
  private quality: QualityLevel = 'high';
  private audioEnabled = true;
  private musicEnabled = true;
  private sensitivity = 1.0;
  private ready = false;
  private disposed = false;
  private raf = 0;
  private lastTime = 0;
  private elapsed = 0;
  private accumulator = 0;
  private fps = 60;
  private lastPauseAt = 0;
  private lastPointerUnlockPauseAt = -Infinity;
  private loadingProgress = 0;
  private loadingLabel = '';

  private chaos = 0;
  private combo = 1;
  private comboHits = 0;
  private comboTimer = 0;
  private recentChaos = 0;
  private heat = 0;
  private collapseCount = 0;
  private buildingsLeveled = 0;
  private vehiclesDestroyed = 0;
  private npcsDowned = 0;
  private collapsedBuildings = new Set<number>();
  private leveledBuildings = new Set<number>();
  private destroyedVehicles = new Set<number>();
  private explodedVehicles = new Set<number>();
  private pendingExplosions: ExplosionEvent[] = [];
  private objectives: ObjectiveState[] = [];
  private notifications: NotificationItem[] = [];
  private nextNotificationId = 1;
  private hitMarkerUntil = 0;
  private hitMarkerTone: HudSnapshot['crosshair']['hitMarkerTone'] = 'body';
  private lastInsideBuildingId: number | null = null;
  private lastSnapshot: HudSnapshot | null = null;
  private shotsFired = 0;
  private explosionsProcessed = 0;

  constructor(canvas: HTMLCanvasElement, ui: UIApi) {
    this.canvas = canvas;
    this.ui = ui;
    this.boundKeyDown = this.boundKeyDown.bind(this);
    this.boundResize = this.boundResize.bind(this);
    window.addEventListener('keydown', this.boundKeyDown);
    window.addEventListener('resize', this.boundResize);
  }

  /* ------------------------------------------------------------------ */
  /* Boot                                                                */
  /* ------------------------------------------------------------------ */

  async init(): Promise<void> {
    try {
      this.ui.setScreen('loading');
      this.setLoading(4, 'Inking the skyline');
      await nextFrame();

      this.events = new EventBus();
      this.render = new RenderSystem({ canvas: this.canvas, quality: this.quality });
      this.render.resize(window.innerWidth, window.innerHeight);
      this.audio = new AudioSystem(this.events);

      this.setLoading(16, 'Pouring asphalt');
      await nextFrame();
      this.city = createCity(this.render.scene, this.events);

      this.setLoading(32, 'Raising load-bearing walls');
      await nextFrame();
      this.buildings = createBuildings(this.render.scene, this.events, BUILDING_PLANS);

      this.setLoading(54, 'Wiring the demolition engine');
      await nextFrame();
      this.structural = new StructuralSystem({
        chunks: this.buildings.chunkDefs,
        buildings: this.buildings.buildingDefs,
        events: this.events,
      });

      this.setLoading(68, 'Rolling out the fleet');
      await nextFrame();
      this.vehicles = new VehicleSystem(
        this.render.scene,
        this.events,
        this.structural,
        this.city.data,
      );

      this.setLoading(82, 'Waking the district');
      await nextFrame();
      this.npcs = new NPCSystem(
        this.render.scene,
        this.events,
        this.city.data,
        this.vehicles,
        this.structural,
      );
      this.player = new PlayerController({
        scene: this.render.scene,
        camera: this.render.camera,
        events: this.events,
        canvas: this.canvas,
        structural: this.structural,
        buildings: this.buildings,
        vehicles: this.vehicles,
        npcs: this.npcs,
        city: this.city.data,
      });
      this.vfx = new VFXSystem(this.render.scene, this.events, this.render.camera);

      this.setLoading(93, 'Tuning the chaos');
      await nextFrame();
      this.wireEvents();
      this.initObjectives();
      this.player.setEnabled(false);
      this.lastTime = performance.now();

      this.ui.hideLoading();
      this.setScreen('title');
      this.updateAttractCamera();
      this.ui.update(this.buildSnapshot());
      this.attachDebugApi();
      this.ready = true;
      this.raf = requestAnimationFrame(this.boundLoop);
    } catch (error) {
      console.error('[BRICKFALL] Initialisation failed', error);
      this.loadingLabel = 'Failed to initialise the district';
      this.ui.showLoading(100, this.loadingLabel);
      throw error;
    }
  }

  private setLoading(progress: number, label: string): void {
    this.loadingProgress = progress;
    this.loadingLabel = label;
    this.ui.showLoading(progress, label);
  }

  private wireEvents(): void {
    const events = this.events;

    events.on('explosion', (e) => this.handleExplosion(e));
    events.on('vehicle:explode', (e) => this.handleVehicleExplode(e));

    events.on('chunk:destroyed', (e) => {
      this.award(SCORE.chunkByKind[e.kind] ?? 100, true);
    });
    events.on('chunk:detached', (e) => {
      this.award(SCORE.chunkByKind[e.kind] ?? 100, true);
    });
    events.on('building:collapseStart', (e) => {
      if (!this.collapsedBuildings.has(e.buildingId)) {
        this.collapsedBuildings.add(e.buildingId);
        this.collapseCount++;
        this.award(e.chaosValue, true);
        this.notify('COLLAPSE IN PROGRESS', `${e.name} · ${e.chunkCount} pieces failing`, 'chaos');
      }
    });
    events.on('building:collapsed', (e) => {
      if (e.leveled && !this.leveledBuildings.has(e.buildingId)) {
        this.leveledBuildings.add(e.buildingId);
        this.buildingsLeveled++;
        this.notify('BUILDING LEVELED', `${e.name} is now a pile of bricks.`, 'success');
      }
    });

    events.on('vehicle:destroyed', (e) => {
      if (!this.destroyedVehicles.has(e.vehicleId)) {
        this.destroyedVehicles.add(e.vehicleId);
        this.vehiclesDestroyed++;
        this.award(SCORE.vehicleDestroy, true);
        this.notify('VEHICLE WRECKED', `${e.name} is out of commission.`, 'info');
      }
    });
    events.on('npc:down', () => {
      this.npcsDowned++;
      this.award(SCORE.npcDown, true);
    });
    events.on('glass:shatter', () => {
      this.award(SCORE.glassShatter, false, false);
    });

    events.on('weapon:fire', () => {
      this.shotsFired++;
    });
    events.on('weapon:hit', (e) => {
      this.hitMarkerUntil = this.elapsed + 0.16;
      if (e.surface === 'glass') this.hitMarkerTone = 'glass';
      else if (e.surface === 'vehicle') this.hitMarkerTone = e.killed ? 'kill' : 'vehicle';
      else if (e.surface === 'npc') this.hitMarkerTone = e.killed ? 'kill' : 'body';
      else if (e.surface === 'structure') this.hitMarkerTone = 'armor';
      else this.hitMarkerTone = 'body';
    });

    events.on('player:died', () => this.onPlayerDied());
    events.on('pointer:unlock', () => {
      if (this.screen === 'playing') {
        this.lastPointerUnlockPauseAt = performance.now();
        this.pause();
      }
    });
    events.on('vehicle:collision', (e) => this.handleVehicleCollision(e));
  }

  private handleVehicleCollision(e: CollisionEvent): void {
    if (e.impact > 10 && this.screen === 'playing') {
      this.events.emit('camera:shake', {
        strength: clamp(e.impact / 60, 0.1, 0.45),
        duration: 0.25,
      });
    }
  }

  /* ------------------------------------------------------------------ */
  /* Explosions                                                          */
  /* ------------------------------------------------------------------ */

  private handleExplosion(e: ExplosionEvent): void {
    // Vehicle blasts are queued by handleVehicleExplode and rebroadcast with source 'vehicle'.
    if (e.source === 'vehicle') return;
    this.enqueueExplosion(e);
  }

  private handleVehicleExplode(e: ExplosionEvent & { vehicleId: number }): void {
    if (this.explodedVehicles.has(e.vehicleId)) return;
    this.explodedVehicles.add(e.vehicleId);
    const payload: ExplosionEvent = {
      position: e.position,
      radius: e.radius,
      damage: e.damage,
      impulse: e.impulse,
      source: 'vehicle',
      sourceId: e.vehicleId,
    };
    this.enqueueExplosion(payload);
    // One broadcast drives VFX, audio, glass, and building reactions for this blast.
    this.events.emit('explosion', payload);
  }

  private enqueueExplosion(e: ExplosionEvent): void {
    if (this.pendingExplosions.length >= MAX_PENDING_EXPLOSIONS) return;
    this.pendingExplosions.push(e);
  }

  private processExplosions(): void {
    let processed = 0;
    while (this.pendingExplosions.length > 0 && processed < MAX_EXPLOSIONS_PER_STEP) {
      const e = this.pendingExplosions.shift()!;
      processed++;
      this.explosionsProcessed++;

      this.structural.applyRadialDamage(e.position, e.radius, e.damage, e.impulse, {
        type: 'explosion',
        point: e.position,
      });
      this.vehicles.applyBlast(e.position, e.radius, e.damage, e.impulse);
      this.npcs?.applyBlast(e.position, e.radius, e.damage);

      if (this.screen === 'playing') {
        const ps = this.player.getSnapshot();
        if (!ps.dead) {
          const px = ps.position.x - e.position.x;
          const py = ps.position.y + 1.0 - e.position.y;
          const pz = ps.position.z - e.position.z;
          const dist = Math.hypot(px, py, pz);
          if (dist < e.radius) {
            const falloff = Math.pow(1 - dist / e.radius, 1.35);
            const damage = e.damage * 0.055 * falloff;
            if (damage > 0.6) {
              this.player.damage(damage, e.source === 'vehicle' ? 'vehicle explosion' : 'explosion');
            }
          }
        }
      }
    }
  }

  /* ------------------------------------------------------------------ */
  /* Scoring / objectives / notifications                                */
  /* ------------------------------------------------------------------ */

  private initObjectives(): void {
    this.objectives = OBJECTIVE_DEFS.map((o) => ({
      id: o.id,
      title: o.title,
      description: o.description,
      progress: 0,
      target: o.target,
      completed: false,
      hint: o.hint,
      reward: o.reward,
    }));
  }

  private award(base: number, useCombo = true, addHeat = true): number {
    if (base <= 0) return 0;
    if (useCombo) {
      this.comboHits = Math.min(12, this.comboHits + 1);
      this.comboTimer = SCORE.comboWindow;
      this.combo = Math.min(SCORE.maxCombo, 1 + SCORE.comboStep * this.comboHits);
    }
    const delta = Math.round(base * (useCombo ? this.combo : 1));
    this.chaos += delta;
    if (addHeat) this.recentChaos += delta;
    this.events.emit('score:changed', { chaos: this.chaos, delta, combo: this.combo });
    return delta;
  }

  private updateMeters(dt: number): void {
    if (this.comboTimer > 0) {
      this.comboTimer -= dt;
      if (this.comboTimer <= 0) {
        this.comboTimer = 0;
        this.comboHits = 0;
        this.combo = 1;
      }
    }
    this.recentChaos = Math.max(0, this.recentChaos - HEAT.decayPerSecond * dt);
    this.heat = 0;
    for (let i = 1; i < HEAT.thresholds.length; i++) {
      if (this.recentChaos >= HEAT.thresholds[i]) this.heat = i;
    }

    for (const n of this.notifications) {
      n.ttl -= dt;
      n.age = (n.age ?? 0) + dt;
    }
    this.notifications = this.notifications.filter((n) => n.ttl > 0).slice(-4);
  }

  private updateObjectives(): void {
    const ps = this.player.getSnapshot();
    const landmarkId = this.city.data.landmarkBuildingId;
    const landmark = this.structural.getBuildingStatus(landmarkId);

    for (const obj of this.objectives) {
      if (obj.completed) continue;
      let done = false;
      let progress = obj.progress;
      if (obj.id === 'enter-city') {
        done = ps.insideBuildingId === landmarkId;
        progress = done ? 1 : 0;
      } else if (obj.id === 'first-collapse') {
        done = this.collapseCount >= 1;
        progress = Math.min(1, this.collapseCount);
      } else if (obj.id === 'level-meridian') {
        done = landmark.leveled || this.leveledBuildings.has(landmarkId);
        progress = done ? 1 : Math.min(0.95, landmark.damage / DESTRUCTION.leveledThreshold);
      }
      obj.progress = progress;
      if (done) {
        obj.completed = true;
        obj.progress = obj.target;
        this.chaos += obj.reward ?? 0;
        this.events.emit('objective:updated', { id: obj.id, completed: true });
        this.notify('OBJECTIVE COMPLETE', `${obj.title} · +${obj.reward ?? 0} chaos`, 'success');
      }
    }

    if (ps.insideBuildingId !== this.lastInsideBuildingId) {
      this.lastInsideBuildingId = ps.insideBuildingId;
      if (ps.insideBuildingId !== null && ps.insideBuildingName) {
        this.notify('NOW ENTERING', ps.insideBuildingName, 'info');
      }
    }
  }

  private notify(
    title: string,
    detail?: string,
    tone: NotificationItem['tone'] = 'info',
  ): void {
    const item: NotificationItem = {
      id: this.nextNotificationId++,
      title,
      detail,
      tone,
      ttl: 4.4,
      age: 0,
    };
    this.notifications.push(item);
    if (this.notifications.length > 4) this.notifications = this.notifications.slice(-4);
    this.events.emit('notification', { title, detail, tone });
  }

  /* ------------------------------------------------------------------ */
  /* Simulation                                                          */
  /* ------------------------------------------------------------------ */

  private stepSim(dt: number, elapsed: number): void {
    this.vehicles.update(dt, elapsed);
    this.player.update(dt, elapsed);
    this.processExplosions();
    this.structural.update(dt);
    if (this.npcs) {
      const activePose = this.vehicles.getActivePose();
      const focus = activePose ? activePose.position : this.player.getSnapshot().position;
      this.npcs.update(dt, elapsed, focus);
    }
    this.buildings.update(dt, this.structural);
    this.updateMeters(dt);
    this.updateObjectives();
  }

  private updateAttractCamera(): void {
    const cam = this.render.camera;
    const t = this.elapsed;
    const angle = 0.62 + Math.sin(t * 0.045) * 0.38;
    const radius = 88;
    cam.position.set(
      Math.sin(angle) * radius,
      29 + Math.sin(t * 0.1) * 2.5,
      Math.cos(angle) * radius + 12,
    );
    cam.lookAt(0, 9, -6);
    cam.fov = CAMERA.fov;
    cam.updateProjectionMatrix();
  }

  private boundLoop = (now: number): void => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.boundLoop);
    if (!this.ready) return;

    const rawDt = (now - this.lastTime) / 1000;
    this.lastTime = now;
    const dt = clamp(Number.isFinite(rawDt) ? rawDt : 0, 0, 0.05);
    this.elapsed += dt;
    if (rawDt > 0.0001) {
      this.fps = this.fps * 0.9 + Math.min(144, 1 / rawDt) * 0.1;
    }

    const state = this.screen;
    if (state === 'playing' || state === 'dead') {
      this.accumulator += dt;
      let steps = 0;
      while (this.accumulator >= SIM_DT && steps < MAX_SUBSTEPS) {
        this.stepSim(SIM_DT, this.elapsed);
        this.accumulator -= SIM_DT;
        steps++;
      }
      if (steps === MAX_SUBSTEPS) this.accumulator = 0;
      this.vfx.update(dt, this.elapsed);
      this.audio.update(dt, this.elapsed);
      this.city.update(dt, this.elapsed);
    } else if (state === 'title' || state === 'loading') {
      this.city.update(dt, this.elapsed);
      this.vfx.update(dt, this.elapsed);
      this.audio.update(dt, this.elapsed);
      this.updateAttractCamera();
    }

    this.render.render(dt, this.elapsed);
    this.lastSnapshot = this.buildSnapshot();
    this.ui.update(this.lastSnapshot);
  };

  /* ------------------------------------------------------------------ */
  /* Snapshot                                                            */
  /* ------------------------------------------------------------------ */

  private fallbackWeapon(id: WeaponId): WeaponHudState {
    const def = WEAPONS[id];
    return {
      id,
      name: def.name,
      shortName: def.shortName,
      slot: def.slot,
      ammo: 0,
      reserve: 999,
      magazine: def.magazine,
      reloading: false,
      reloadProgress: 0,
    };
  }

  private buildSnapshot(): HudSnapshot {
    const ps: PlayerSnapshot = this.player.getSnapshot();
    const stats = this.structural.getStats();
    const activeHud = this.vehicles.getActiveHud();
    const weapon = ps.weapons.find((w) => w.id === ps.activeWeapon) ?? this.fallbackWeapon(ps.activeWeapon);
    const currentObjective =
      this.objectives.find((o) => !o.completed) ??
      this.objectives[this.objectives.length - 1] ??
      null;

    const minimapEntities: MinimapEntity[] = [
      {
        id: 0,
        kind: 'player',
        x: ps.position.x,
        z: ps.position.z,
        heading: ps.yaw,
        color: '#ff5b35',
      },
      ...this.vehicles.getMinimapEntities(),
    ];
    if (this.npcs) minimapEntities.push(...this.npcs.getMinimapEntities());
    minimapEntities.push({ id: 9000, kind: 'objective', x: 0, z: 11, color: '#ffc24b' });

    return {
      screen: this.screen,
      paused: this.screen === 'paused',
      pointerLocked: ps.pointerLocked,
      hp: ps.hp,
      maxHp: ps.maxHp,
      weapon,
      weapons: ps.weapons.length ? ps.weapons : [this.fallbackWeapon(ps.activeWeapon)],
      vehicle: activeHud,
      inVehicle: ps.mode === 'vehicle',
      insideBuildingId: ps.insideBuildingId,
      insideBuildingName: ps.insideBuildingName,
      chaos: Math.round(this.chaos),
      combo: this.combo,
      comboMultiplier: this.combo,
      heat: this.heat,
      collapseCount: this.collapseCount,
      chunksDestroyed: stats.destroyedChunks + stats.detachedChunks,
      chunksTotal: stats.totalChunks,
      objective: currentObjective,
      objectives: this.objectives,
      prompt: ps.prompt,
      notifications: this.notifications.map((n) => ({ ...n })),
      minimap: {
        entities: minimapEntities,
        playerX: ps.position.x,
        playerZ: ps.position.z,
        playerYaw: ps.yaw,
        bounds: this.city.data.mapBounds,
      },
      crosshair: {
        spread: ps.spread,
        aiming: ps.aiming,
        hitMarker: this.elapsed < this.hitMarkerUntil,
        hitMarkerTone: this.hitMarkerTone,
      },
      fps: Math.round(this.fps),
      quality: this.quality,
      audioEnabled: this.audioEnabled,
      musicEnabled: this.musicEnabled,
      time: this.elapsed,
      loadingProgress: this.loadingProgress,
      loadingLabel: this.loadingLabel,
    };
  }

  /* ------------------------------------------------------------------ */
  /* Public control surface (wired to UI callbacks)                      */
  /* ------------------------------------------------------------------ */

  private setScreen(screen: GameScreen): void {
    this.screen = screen;
    this.ui.setScreen(screen);
  }

  start(): void {
    if (!this.ready || this.screen !== 'title') return;
    this.lastPauseAt = performance.now();
    this.setScreen('playing');
    this.audio.start().catch((err) => console.warn('[BRICKFALL] audio start failed', err));
    this.audio.setPaused(false);
    this.player.setEnabled(true);
    this.events.emit('game:start', {});
    this.player.requestPointerLock();
  }

  pause(): void {
    if (!this.ready || this.screen !== 'playing') return;
    this.lastPauseAt = performance.now();
    this.setScreen('paused');
    this.player.setEnabled(false);
    this.player.exitPointerLock();
    this.audio.setPaused(true);
    this.accumulator = 0;
    this.events.emit('game:pause', {});
  }

  resume(): void {
    if (!this.ready || this.screen !== 'paused') return;
    this.lastPauseAt = performance.now();
    this.setScreen('playing');
    this.player.setEnabled(true);
    this.audio.setPaused(false);
    this.audio.start().catch(() => undefined);
    this.events.emit('game:resume', {});
    this.player.requestPointerLock();
  }

  restart(): void {
    window.location.reload();
  }

  respawn(): void {
    if (!this.ready || this.screen !== 'dead') return;
    this.pendingExplosions = [];
    this.combo = 1;
    this.comboHits = 0;
    this.comboTimer = 0;
    this.hitMarkerUntil = 0;
    this.lastPauseAt = performance.now();
    this.setScreen('playing');
    this.player.respawn();
    this.player.setEnabled(true);
    this.audio.setPaused(false);
    this.audio.start().catch(() => undefined);
    this.ui.setScreen('playing');
    this.player.requestPointerLock();
    this.notify('BACK ON YOUR FEET', 'The district remembers. Finish what you started.', 'info');
  }

  requestPointerLock(): void {
    if (this.screen === 'playing') this.player.requestPointerLock();
  }

  toggleAudio(): void {
    this.audioEnabled = !this.audioEnabled;
    this.audio.setAudioEnabled(this.audioEnabled);
    if (this.audioEnabled) {
      this.audio.start().catch(() => undefined);
      this.audio.setPaused(this.screen === 'paused' || this.screen === 'dead');
    }
    this.events.emit('audio:enabled', { enabled: this.audioEnabled });
  }

  toggleMusic(): void {
    this.musicEnabled = !this.musicEnabled;
    this.audio.setMusicEnabled(this.musicEnabled);
    this.events.emit('audio:music', { enabled: this.musicEnabled });
  }

  setQuality(quality: QualityLevel): void {
    if (quality !== 'high' && quality !== 'low') return;
    this.quality = quality;
    this.render.setQuality(quality);
  }

  setSensitivity(value: number): void {
    this.sensitivity = clamp(value, 0.25, 2.5);
    this.player.setSensitivity(this.sensitivity);
  }

  /* ------------------------------------------------------------------ */
  /* Lifecycle                                                           */
  /* ------------------------------------------------------------------ */

  private onPlayerDied(): void {
    if (this.screen === 'dead') return;
    this.setScreen('dead');
    this.player.setEnabled(false);
    this.player.exitPointerLock();
    this.audio.setPaused(true);
    this.accumulator = 0;
    this.ui.setScreen('dead');
  }

  private boundKeyDown(e: KeyboardEvent): void {
    if (!this.ready || e.repeat) return;
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;

    if (e.code === 'KeyP') {
      if (this.screen === 'playing') this.pause();
      else if (this.screen === 'paused') this.resume();
      return;
    }
    if (e.code === 'Escape') {
      const now = performance.now();
      if (this.screen === 'playing') {
        this.pause();
      } else if (this.screen === 'paused') {
        // When Escape exits pointer lock, pointer:unlock pauses first and a
        // trailing Escape keydown can arrive right after. Ignore that trailing
        // event so it does not immediately resume; later Escape presses resume.
        if (now - this.lastPointerUnlockPauseAt > 350) this.resume();
      }
    }
  }

  private boundResize(): void {
    if (!this.render) return;
    this.render.resize(window.innerWidth, window.innerHeight);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    window.removeEventListener('keydown', this.boundKeyDown);
    window.removeEventListener('resize', this.boundResize);
    try {
      this.player?.dispose();
      this.npcs?.dispose();
      this.vfx?.dispose();
      this.vehicles?.dispose();
      this.buildings?.dispose();
      this.city?.dispose();
      this.audio?.dispose();
      this.render?.dispose();
      this.events?.clear();
      this.ui.dispose();
    } catch (error) {
      console.warn('[BRICKFALL] dispose error', error);
    }
  }

  /* ------------------------------------------------------------------ */
  /* Debug bridge                                                        */
  /* ------------------------------------------------------------------ */

  private getDebugState(): Record<string, unknown> {
    const ps = this.player.getSnapshot();
    const stats = this.structural.getStats();
    return {
      screen: this.screen,
      ready: this.ready,
      time: this.elapsed,
      fps: this.fps,
      chaos: this.chaos,
      combo: this.combo,
      heat: this.heat,
      collapseCount: this.collapseCount,
      buildingsLeveled: this.buildingsLeveled,
      vehiclesDestroyed: this.vehiclesDestroyed,
      npcsDowned: this.npcsDowned,
      shotsFired: this.shotsFired,
      explosionsProcessed: this.explosionsProcessed,
      pendingExplosions: this.pendingExplosions.length,
      chunksDestroyed: stats.destroyedChunks,
      chunksDetached: stats.detachedChunks,
      chunksTotal: stats.totalChunks,
      activeDebris: stats.activeDebris,
      collapsedBuildings: [...this.collapsedBuildings],
      leveledBuildings: [...this.leveledBuildings],
      objectives: this.objectives.map((o) => ({ ...o })),
      player: this.player.getDebugState(),
      playerSnapshot: ps,
      vehicles: this.vehicles.getDebugState(),
      npcs: this.npcs
        ? {
            count: this.npcs.getSnapshot().length,
            downed: this.npcs.getSnapshot().filter((n) => n.down).length,
            entities: this.npcs.getSnapshot().slice(0, 8),
          }
        : null,
      buildingStatuses: this.structural.getAllBuildingStatuses(),
      quality: this.quality,
      audioEnabled: this.audioEnabled,
      musicEnabled: this.musicEnabled,
      sensitivity: this.sensitivity,
      pointerLocked: ps.pointerLocked,
      camera: {
        x: this.render.camera.position.x,
        y: this.render.camera.position.y,
        z: this.render.camera.position.z,
      },
      notifications: this.notifications.map((n) => ({ ...n })),
    };
  }

  private attachDebugApi(): void {
    const api: BrickfallDebugApi = {
      getState: () => this.getDebugState(),
      getSnapshot: () => this.lastSnapshot ?? this.buildSnapshot(),
      start: () => this.start(),
      pause: () => this.pause(),
      resume: () => this.resume(),
      respawn: () => this.respawn(),
      restart: () => this.restart(),
      teleport: (x, y, z, yaw) => {
        if (this.screen === 'title' || this.screen === 'paused') {
          this.setScreen('playing');
          this.player.setEnabled(true);
        }
        this.player.debugTeleport(x, y, z, yaw);
      },
      explode: (x, y, z, radius = 10.5, damage = 560, impulse = 20) => {
        this.events.emit('explosion', {
          position: { x, y, z },
          radius,
          damage,
          impulse,
          source: 'debug',
        });
      },
      collapseBuilding: (buildingId) => {
        const plan = BUILDING_PLAN_BY_ID[buildingId];
        if (!plan) return;
        // Sever every ground-floor column. The upper structure is still standing at
        // that point, so physics detaches it as a real connected-component collapse.
        const groundColumns = this.buildings.chunkDefs.filter(
          (c) => c.buildingId === buildingId && c.kind === 'column' && c.floor === 0,
        );
        if (groundColumns.length > 0) {
          for (const c of groundColumns) {
            this.structural.applyDamage(
              c.id,
              99999,
              { x: c.center[0], y: c.center[1], z: c.center[2] },
              { type: 'debug', point: { x: c.center[0], y: c.center[1], z: c.center[2] } },
            );
          }
        } else {
          const totalHeight =
            plan.groundFloorHeight + Math.max(0, plan.floors - 1) * plan.floorHeight;
          const radius = Math.max(plan.footprint.width, plan.footprint.depth, totalHeight) * 1.2;
          this.events.emit('explosion', {
            position: { x: plan.center[0], y: 1.2, z: plan.center[1] },
            radius,
            damage: 99999,
            impulse: 14,
            source: 'debug',
          });
        }
      },
      damageChunk: (chunkId, amount) => {
        this.structural.applyDamage(chunkId, amount, undefined, { type: 'debug' });
      },
      damageVehicle: (vehicleId, amount) => {
        this.vehicles.damageVehicle(vehicleId, amount, 'debug');
      },
      setVehicleInput: (input) => {
        this.vehicles.setInput(input);
      },
      getBuildings: () =>
        this.buildings.buildingDefs.map((b) => ({
          ...b,
          plan: BUILDING_PLAN_BY_ID[b.id],
        })),
      getBuildingStatuses: () => this.structural.getAllBuildingStatuses(),
      getVehicles: () => this.vehicles.getDebugState(),
      getNpcs: () => (this.npcs ? this.npcs.getSnapshot() : []),
      getPlayer: () => this.player.getDebugState(),
      getChunks: (buildingId) =>
        this.buildings.chunkDefs
          .filter((c) => buildingId === undefined || c.buildingId === buildingId)
          .map((c) => ({
            id: c.id,
            buildingId: c.buildingId,
            kind: c.kind,
            floor: c.floor,
            center: { x: c.center[0], y: c.center[1], z: c.center[2] },
            size: c.size,
          })),
      getStructuralStats: () => {
        const s = this.structural.getStats();
        return { ...s };
      },
      getPerformance: () => ({
        fps: this.fps,
        sceneCalls: this.render.sceneStats.calls,
        sceneTriangles: this.render.sceneStats.triangles,
        scenePoints: this.render.sceneStats.points,
        // renderer.info is reset by the final fullscreen post pass.
        postCalls: this.render.renderer.info.render.calls,
        postTriangles: this.render.renderer.info.render.triangles,
        geometries: this.render.renderer.info.memory.geometries,
        textures: this.render.renderer.info.memory.textures,
        chunks: this.structural.getStats().totalChunks,
        activeDebris: this.structural.getStats().activeDebris,
        pixelRatio: this.render.renderer.getPixelRatio(),
      }),
      advance: (seconds) => {
        const steps = Math.max(1, Math.min(1800, Math.round(seconds / SIM_DT)));
        for (let i = 0; i < steps; i++) {
          this.elapsed += SIM_DT;
          this.stepSim(SIM_DT, this.elapsed);
        }
        this.vfx.update(SIM_DT, this.elapsed);
        this.render.render(SIM_DT, this.elapsed);
        this.lastSnapshot = this.buildSnapshot();
        this.ui.update(this.lastSnapshot);
      },
    };
    window.__BRICKFALL__ = api;
  }
}
