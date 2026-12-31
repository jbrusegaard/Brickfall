import '@fontsource/bebas-neue/400.css';
import '@fontsource/barlow-condensed/400.css';
import '@fontsource/barlow-condensed/600.css';
import '@fontsource/barlow-condensed/700.css';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/600.css';
import '../styles/main.css';
import { CITY } from '../game/config';
import type {
  GameScreen,
  HudSnapshot,
  QualityLevel,
  UICallbacks,
  UIApi,
} from '../game/types';
import { BUILDING_PLANS } from '../world/plans';
import {
  clamp,
  formatChaos,
  formatReserve,
  getHeatLevel,
  getMinimapPoint,
  normalizeProgress,
} from './ui-utils';

type OverlayScreen = Exclude<GameScreen, 'playing'>;

interface WeaponSlotNodes {
  element: HTMLElement;
  name: HTMLElement;
}

interface NotificationNodes {
  root: HTMLElement;
  title: HTMLElement;
  detail: HTMLElement;
}

interface UIElements {
  canvas: HTMLCanvasElement;
  overlay: HTMLElement;
  screens: Record<OverlayScreen, HTMLElement>;
  hud: HTMLElement;
  titleSettingsSlot: HTMLElement;
  hudSettingsSlot: HTMLElement;
  pauseSettingsSlot: HTMLElement;
  settingsDock: HTMLElement;
  audioButton: HTMLButtonElement;
  musicButton: HTMLButtonElement;
  qualityButton: HTMLButtonElement;
  minimap: HTMLCanvasElement;
  minimapCoordinates: HTMLElement;
  chaos: HTMLElement;
  combo: HTMLElement;
  comboCount: HTMLElement;
  comboMultiplier: HTMLElement;
  fps: HTMLElement;
  heatMeter: HTMLElement;
  heatStars: HTMLElement[];
  objectiveCard: HTMLElement;
  objectiveTitle: HTMLElement;
  objectiveDescription: HTMLElement;
  objectiveProgress: HTMLElement;
  objectivePercent: HTMLElement;
  objectiveProgressBar: HTMLElement;
  objectiveHint: HTMLElement;
  objectiveReward: HTMLElement;
  objectiveCompleteStamp: HTMLElement;
  hp: HTMLElement;
  maxHp: HTMLElement;
  hpFill: HTMLElement;
  hpState: HTMLElement;
  statusChip: HTMLElement;
  interiorBanner: HTMLElement;
  interiorName: HTMLElement;
  weaponCard: HTMLElement;
  weaponName: HTMLElement;
  weaponSlotLabel: HTMLElement;
  ammo: HTMLElement;
  reserve: HTMLElement;
  reloadRow: HTMLElement;
  reloadBar: HTMLElement;
  weaponSlots: WeaponSlotNodes[];
  speedCard: HTMLElement;
  vehicleName: HTMLElement;
  speed: HTMLElement;
  gear: HTMLElement;
  rpmFill: HTMLElement;
  carHp: HTMLElement;
  carHpFill: HTMLElement;
  crosshair: HTMLElement;
  prompt: HTMLElement;
  promptKey: HTMLElement;
  promptText: HTMLElement;
  focusHint: HTMLButtonElement;
  notifications: HTMLElement;
  lowHealth: HTMLElement;
  loadingProgress: HTMLElement;
  loadingBar: HTMLElement;
  loadingLabel: HTMLElement;
  loadingTip: HTMLElement;
  sensitivity: HTMLInputElement;
  sensitivityValue: HTMLElement;
}

const LOADING_TIPS = [
  'TIP / Ground-floor columns carry the whole building. Start there.',
  'TIP / Any car is stealable. Traffic is just parked with extra steps.',
  'TIP / A short chain keeps your chaos multiplier alive.',
  'TIP / The Meridian has five floors. The wrecking ball is optional.',
];

function required<T extends Element>(root: ParentNode, selector: string): T {
  const element = root.querySelector<T>(selector);
  if (!element) throw new Error(`BRICKFALL UI: missing element ${selector}`);
  return element;
}

function requiredAll<T extends Element>(root: ParentNode, selector: string): T[] {
  return Array.from(root.querySelectorAll<T>(selector));
}

function setText(element: Element, value: string): void {
  if (element.textContent !== value) element.textContent = value;
}

function setHidden(element: HTMLElement, hidden: boolean): void {
  if (element.hidden !== hidden) element.hidden = hidden;
}

function percent(value: number): string {
  return `${Math.round(clamp(Number.isFinite(value) ? value : 0, 0, 1) * 100)}%`;
}

function loadingFraction(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value > 1 ? clamp(value / 100, 0, 1) : clamp(value, 0, 1);
}

/**
 * DOM-only presentation layer for BRICKFALL. Game state remains in HudSnapshot;
 * this class deliberately owns no simulation, input, or keyboard pause logic.
 */
export class UI implements UIApi {
  private readonly root: HTMLElement;
  private readonly callbacks: UICallbacks;
  private readonly nodes: UIElements;

  private currentScreen: GameScreen = 'title';
  private screenBeforeLoading: GameScreen = 'title';
  private loadingActive = false;
  private pointerLocked = false;
  private audioEnabled = true;
  private musicEnabled = true;
  private quality: QualityLevel = 'high';
  private sensitivity = 1;

  private lastMinimapDraw = -Infinity;
  private notificationNodes = new Map<number, NotificationNodes>();
  private notificationOrder = '';
  private hitMarkerTimer: number | null = null;
  private objectiveCompleteTimer: number | null = null;
  private chaosTimer: number | null = null;
  private previousObjectiveCompleted = false;
  private previousChaos: number | null = null;
  private loadingTipTimer: number | null = null;
  private loadingTipIndex = 0;

  constructor(root: HTMLElement, callbacks: UICallbacks) {
    this.root = root;
    this.callbacks = callbacks;
    this.root.classList.add('brickfall-app');
    this.root.innerHTML = UI_MARKUP;
    this.nodes = this.cacheNodes(this.root);

    this.root.dataset.screen = 'title';
    this.nodes.canvas.addEventListener('click', this.handleCanvasClick);
    this.nodes.overlay.addEventListener('click', this.handleOverlayClick);
    this.nodes.overlay.addEventListener('input', this.handleOverlayInput);

    this.placeSettings('title');
    this.updateSettingsButtons();
    this.applyScreen();
  }

  getCanvas(): HTMLCanvasElement {
    return this.nodes.canvas;
  }

  setScreen(screen: GameScreen): void {
    if (screen === 'loading') {
      if (this.currentScreen !== 'loading') this.screenBeforeLoading = this.currentScreen;
      this.loadingActive = true;
    } else {
      this.loadingActive = false;
    }
    this.currentScreen = screen;
    this.applyScreen();
  }

  showLoading(progress: number, label?: string): void {
    if (!this.loadingActive) this.screenBeforeLoading = this.currentScreen;
    this.loadingActive = true;
    this.currentScreen = 'loading';
    this.updateLoading(progress, label);
    this.applyScreen();
  }

  hideLoading(): void {
    this.loadingActive = false;
    if (this.currentScreen === 'loading') this.currentScreen = this.screenBeforeLoading;
    this.applyScreen();
  }

  update(snapshot: HudSnapshot): void {
    if (!this.loadingActive && snapshot.screen !== this.currentScreen) {
      this.setScreen(snapshot.screen);
    }

    this.pointerLocked = snapshot.pointerLocked;
    this.audioEnabled = snapshot.audioEnabled;
    this.musicEnabled = snapshot.musicEnabled;
    this.quality = snapshot.quality;
    this.updateSettingsButtons();

    if (this.currentScreen === 'loading' || this.loadingActive) {
      this.updateLoading(snapshot.loadingProgress, snapshot.loadingLabel);
    }

    this.updateBrand(snapshot);
    this.updateObjective(snapshot);
    this.updateHealth(snapshot);
    this.updateWeapon(snapshot);
    this.updateVehicle(snapshot);
    this.updateCrosshair(snapshot);
    this.updatePrompt(snapshot);
    this.updateNotifications(snapshot);
    this.updateFocusHint();
    this.drawMinimapThrottled(snapshot);
  }

  dispose(): void {
    this.nodes.canvas.removeEventListener('click', this.handleCanvasClick);
    this.nodes.overlay.removeEventListener('click', this.handleOverlayClick);
    this.nodes.overlay.removeEventListener('input', this.handleOverlayInput);
    this.stopLoadingTips();
    if (this.hitMarkerTimer !== null) window.clearTimeout(this.hitMarkerTimer);
    if (this.objectiveCompleteTimer !== null) window.clearTimeout(this.objectiveCompleteTimer);
    if (this.chaosTimer !== null) window.clearTimeout(this.chaosTimer);
    this.notificationNodes.clear();
    this.root.innerHTML = '';
    delete this.root.dataset.screen;
  }

  private cacheNodes(root: HTMLElement): UIElements {
    const weaponSlots = requiredAll<HTMLElement>(root, '.weapon-slot').map((element) => ({
      element,
      name: required<HTMLElement>(element, '[data-slot-name]'),
    }));
    return {
      canvas: required<HTMLCanvasElement>(root, '#game-canvas'),
      overlay: required<HTMLElement>(root, '#ui-overlay'),
      screens: {
        title: required<HTMLElement>(root, '#screen-title'),
        loading: required<HTMLElement>(root, '#screen-loading'),
        paused: required<HTMLElement>(root, '#screen-pause'),
        dead: required<HTMLElement>(root, '#screen-dead'),
      },
      hud: required<HTMLElement>(root, '#hud'),
      titleSettingsSlot: required<HTMLElement>(root, '#title-settings-slot'),
      hudSettingsSlot: required<HTMLElement>(root, '#hud-settings-slot'),
      pauseSettingsSlot: required<HTMLElement>(root, '#pause-settings-slot'),
      settingsDock: required<HTMLElement>(root, '#settings-dock'),
      audioButton: required<HTMLButtonElement>(root, '#btn-audio'),
      musicButton: required<HTMLButtonElement>(root, '#btn-music'),
      qualityButton: required<HTMLButtonElement>(root, '#btn-quality'),
      minimap: required<HTMLCanvasElement>(root, '#minimap'),
      minimapCoordinates: required<HTMLElement>(root, '#minimap-coordinates'),
      chaos: required<HTMLElement>(root, '#hud-chaos'),
      combo: required<HTMLElement>(root, '#hud-combo'),
      comboCount: required<HTMLElement>(root, '#hud-combo-count'),
      comboMultiplier: required<HTMLElement>(root, '#hud-combo-multiplier'),
      fps: required<HTMLElement>(root, '#hud-fps'),
      heatMeter: required<HTMLElement>(root, '#heat-meter'),
      heatStars: requiredAll<HTMLElement>(root, '.heat-star'),
      objectiveCard: required<HTMLElement>(root, '#objective-card'),
      objectiveTitle: required<HTMLElement>(root, '#objective-title'),
      objectiveDescription: required<HTMLElement>(root, '#objective-description'),
      objectiveProgress: required<HTMLElement>(root, '#objective-progress'),
      objectivePercent: required<HTMLElement>(root, '#objective-percent'),
      objectiveProgressBar: required<HTMLElement>(root, '#objective-progress-bar'),
      objectiveHint: required<HTMLElement>(root, '#objective-hint'),
      objectiveReward: required<HTMLElement>(root, '#objective-reward'),
      objectiveCompleteStamp: required<HTMLElement>(root, '#objective-complete-stamp'),
      hp: required<HTMLElement>(root, '#hud-hp'),
      maxHp: required<HTMLElement>(root, '#hud-max-hp'),
      hpFill: required<HTMLElement>(root, '#hp-fill'),
      hpState: required<HTMLElement>(root, '#hp-state'),
      statusChip: required<HTMLElement>(root, '#hud-status'),
      interiorBanner: required<HTMLElement>(root, '#interior-banner'),
      interiorName: required<HTMLElement>(root, '#interior-name'),
      weaponCard: required<HTMLElement>(root, '#weapon-card'),
      weaponName: required<HTMLElement>(root, '#weapon-name'),
      weaponSlotLabel: required<HTMLElement>(root, '#weapon-slot-label'),
      ammo: required<HTMLElement>(root, '#hud-ammo'),
      reserve: required<HTMLElement>(root, '#hud-reserve'),
      reloadRow: required<HTMLElement>(root, '#reload-row'),
      reloadBar: required<HTMLElement>(root, '#reload-bar'),
      weaponSlots,
      speedCard: required<HTMLElement>(root, '#speedometer'),
      vehicleName: required<HTMLElement>(root, '#vehicle-name'),
      speed: required<HTMLElement>(root, '#speed-value'),
      gear: required<HTMLElement>(root, '#gear-value'),
      rpmFill: required<HTMLElement>(root, '#rpm-fill'),
      carHp: required<HTMLElement>(root, '#car-hp'),
      carHpFill: required<HTMLElement>(root, '#car-hp-fill'),
      crosshair: required<HTMLElement>(root, '#crosshair'),
      prompt: required<HTMLElement>(root, '#prompt-pill'),
      promptKey: required<HTMLElement>(root, '#prompt-key'),
      promptText: required<HTMLElement>(root, '#prompt-text'),
      focusHint: required<HTMLButtonElement>(root, '#focus-hint'),
      notifications: required<HTMLElement>(root, '#notifications'),
      lowHealth: required<HTMLElement>(root, '#low-health-vignette'),
      loadingProgress: required<HTMLElement>(root, '#loading-progress'),
      loadingBar: required<HTMLElement>(root, '#loading-bar'),
      loadingLabel: required<HTMLElement>(root, '#loading-label'),
      loadingTip: required<HTMLElement>(root, '#loading-tip'),
      sensitivity: required<HTMLInputElement>(root, '#sensitivity'),
      sensitivityValue: required<HTMLElement>(root, '#sensitivity-value'),
    };
  }

  private readonly handleCanvasClick = (): void => {
    if (this.currentScreen === 'playing' && !this.pointerLocked) {
      this.callbacks.onRequestPointerLock();
    }
  };

  private readonly handleOverlayClick = (event: MouseEvent): void => {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest<HTMLButtonElement>('button[data-action]');
    if (!button) return;
    switch (button.dataset.action) {
      case 'start':
        this.callbacks.onStart();
        break;
      case 'resume':
        this.callbacks.onResume();
        break;
      case 'pause':
        this.callbacks.onPause();
        break;
      case 'restart':
        this.callbacks.onRestart();
        break;
      case 'respawn':
        this.callbacks.onRespawn();
        break;
      case 'toggle-audio':
        this.audioEnabled = !this.audioEnabled;
        this.updateSettingsButtons();
        this.callbacks.onToggleAudio();
        break;
      case 'toggle-music':
        this.musicEnabled = !this.musicEnabled;
        this.updateSettingsButtons();
        this.callbacks.onToggleMusic();
        break;
      case 'quality': {
        const next: QualityLevel = this.quality === 'high' ? 'low' : 'high';
        this.quality = next;
        this.updateSettingsButtons();
        this.callbacks.onQualityChange(next);
        break;
      }
      case 'request-pointer-lock':
        this.callbacks.onRequestPointerLock();
        break;
      default:
        break;
    }
  };

  private readonly handleOverlayInput = (event: Event): void => {
    if (!(event.target instanceof HTMLInputElement)) return;
    if (event.target.dataset.action !== 'sensitivity') return;
    const value = Number(event.target.value);
    if (!Number.isFinite(value)) return;
    this.sensitivity = clamp(value, 0.25, 2);
    setText(this.nodes.sensitivityValue, `${this.sensitivity.toFixed(2)}×`);
    this.callbacks.onSensitivityChange(this.sensitivity);
  };

  private applyScreen(): void {
    const overlayScreens = ['title', 'loading', 'paused', 'dead'] as const;
    for (const name of overlayScreens) {
      const element = this.nodes.screens[name];
      const visible = name === this.currentScreen;
      setHidden(element, !visible);
      element.setAttribute('aria-hidden', String(!visible));
    }
    const hudVisible = this.currentScreen === 'playing';
    setHidden(this.nodes.hud, !hudVisible);
    this.nodes.hud.setAttribute('aria-hidden', String(!hudVisible));
    this.root.dataset.screen = this.currentScreen;
    this.placeSettings(this.currentScreen);
    this.updateFocusHint();
    if (this.currentScreen === 'loading') this.startLoadingTips();
    else this.stopLoadingTips();
  }

  private placeSettings(screen: GameScreen): void {
    const target = screen === 'playing'
      ? this.nodes.hudSettingsSlot
      : screen === 'paused'
        ? this.nodes.pauseSettingsSlot
        : this.nodes.titleSettingsSlot;
    if (this.nodes.settingsDock.parentElement !== target) target.appendChild(this.nodes.settingsDock);
    this.nodes.settingsDock.classList.toggle('settings-dock--hud', screen === 'playing');
    setHidden(this.nodes.qualityButton, screen === 'playing');
  }

  private updateFocusHint(): void {
    setHidden(
      this.nodes.focusHint,
      this.currentScreen !== 'playing' || this.pointerLocked,
    );
  }

  private updateSettingsButtons(): void {
    setText(this.nodes.audioButton, this.audioEnabled ? 'AUDIO ON' : 'AUDIO OFF');
    setText(this.nodes.musicButton, this.musicEnabled ? 'MUSIC ON' : 'MUSIC OFF');
    setText(this.nodes.qualityButton, `QUALITY ${this.quality.toUpperCase()}`);
    this.nodes.audioButton.setAttribute('aria-pressed', String(this.audioEnabled));
    this.nodes.musicButton.setAttribute('aria-pressed', String(this.musicEnabled));
    this.nodes.qualityButton.dataset.quality = this.quality;
    this.nodes.qualityButton.setAttribute(
      'aria-label',
      `Quality ${this.quality}. Activate to switch to ${this.quality === 'high' ? 'low' : 'high'}.`,
    );
  }

  private updateLoading(progress: number, label?: string): void {
    const fraction = loadingFraction(progress);
    this.nodes.loadingBar.style.width = percent(fraction);
    setText(this.nodes.loadingProgress, percent(fraction));
    if (label) setText(this.nodes.loadingLabel, label.toUpperCase());
  }

  private startLoadingTips(): void {
    if (this.loadingTipTimer !== null) return;
    this.loadingTipTimer = window.setInterval(() => {
      this.loadingTipIndex = (this.loadingTipIndex + 1) % LOADING_TIPS.length;
      setText(this.nodes.loadingTip, LOADING_TIPS[this.loadingTipIndex]);
    }, 3500);
  }

  private stopLoadingTips(): void {
    if (this.loadingTipTimer === null) return;
    window.clearInterval(this.loadingTipTimer);
    this.loadingTipTimer = null;
  }

  private updateBrand(snapshot: HudSnapshot): void {
    const chaosText = formatChaos(snapshot.chaos);
    if (this.nodes.chaos.textContent !== chaosText) {
      setText(this.nodes.chaos, chaosText);
      if (this.previousChaos !== null && this.chaosTimer !== null) {
        window.clearTimeout(this.chaosTimer);
      }
      this.nodes.chaos.classList.remove('is-bumping');
      // Restart the print-registration bump only when the score actually changes.
      void this.nodes.chaos.offsetWidth;
      this.nodes.chaos.classList.add('is-bumping');
      this.chaosTimer = window.setTimeout(() => {
        this.nodes.chaos.classList.remove('is-bumping');
        this.chaosTimer = null;
      }, 220);
    }
    this.previousChaos = snapshot.chaos;
    setText(
      this.nodes.comboCount,
      snapshot.combo > 0 ? `${snapshot.combo} HIT CHAIN` : 'NO ACTIVE CHAIN',
    );
    setText(this.nodes.comboMultiplier, `×${snapshot.comboMultiplier.toFixed(2)}`);
    this.nodes.combo.classList.toggle('is-active', snapshot.combo > 0);
    setText(this.nodes.fps, `${Math.round(snapshot.fps)} FPS`);

    const heat = getHeatLevel(snapshot.heat);
    this.nodes.heatStars.forEach((star, index) => {
      star.classList.toggle('is-lit', index < heat);
    });
    this.nodes.heatMeter.setAttribute('aria-label', `District heat ${heat} of 5`);
    this.nodes.heatMeter.dataset.heat = String(heat);
  }

  private updateObjective(snapshot: HudSnapshot): void {
    const objective = snapshot.objective
      ?? snapshot.objectives.find((item) => !item.completed)
      ?? snapshot.objectives[0]
      ?? null;
    const completed = objective?.completed ?? false;
    const ratio = objective ? normalizeProgress(objective.progress, objective.target) : 0;
    const target = objective?.target ?? 0;
    const progress = objective ? Math.min(target, Math.max(0, objective.progress)) : 0;

    setText(this.nodes.objectiveTitle, objective?.title ?? 'AWAITING ORDERS');
    setText(
      this.nodes.objectiveDescription,
      objective?.description ?? 'The district is quiet. Make some noise.',
    );
    setText(
      this.nodes.objectiveProgress,
      objective ? `${Math.round(progress)} / ${target}` : '—',
    );
    setText(this.nodes.objectivePercent, objective ? percent(ratio) : '—');
    this.nodes.objectiveProgressBar.style.width = objective ? percent(ratio) : '0%';
    setText(
      this.nodes.objectiveHint,
      completed
        ? 'DIRECTIVE COMPLETE / KEEP MAKING NOISE.'
        : objective?.hint || 'FOLLOW THE GOLD MARKER. BREAK WHAT HOLDS.',
    );
    setText(
      this.nodes.objectiveReward,
      objective?.reward ? `+${formatChaos(objective.reward)}` : '—',
    );
    this.nodes.objectiveCard.classList.toggle('is-complete', completed);
    setHidden(this.nodes.objectiveCompleteStamp, !completed);

    if (completed && !this.previousObjectiveCompleted) {
      this.nodes.objectiveCard.classList.remove('just-completed');
      void this.nodes.objectiveCard.offsetWidth;
      this.nodes.objectiveCard.classList.add('just-completed');
      if (this.objectiveCompleteTimer !== null) window.clearTimeout(this.objectiveCompleteTimer);
      this.objectiveCompleteTimer = window.setTimeout(() => {
        this.nodes.objectiveCard.classList.remove('just-completed');
        this.objectiveCompleteTimer = null;
      }, 700);
    }
    this.previousObjectiveCompleted = completed;
  }

  private updateHealth(snapshot: HudSnapshot): void {
    const maxHp = Math.max(1, snapshot.maxHp);
    const hp = clamp(snapshot.hp, 0, maxHp);
    const ratio = hp / maxHp;
    setText(this.nodes.hp, Math.round(hp).toString());
    setText(this.nodes.maxHp, Math.round(maxHp).toString());
    this.nodes.hpFill.style.width = percent(ratio);
    this.nodes.hpFill.classList.toggle('is-critical', ratio <= 0.3);
    setText(this.nodes.hpState, ratio > 0.6 ? 'STABLE' : ratio > 0.3 ? 'WOUNDED' : 'CRITICAL');
    const status = snapshot.inVehicle
      ? 'DRIVING'
      : snapshot.insideBuildingName?.toUpperCase() || 'ON FOOT';
    setText(this.nodes.statusChip, status);
    this.nodes.statusChip.classList.toggle('is-driving', snapshot.inVehicle);
    this.nodes.statusChip.classList.toggle('is-interior', !snapshot.inVehicle && !!snapshot.insideBuildingName);
    setHidden(this.nodes.interiorBanner, !snapshot.insideBuildingName || snapshot.inVehicle);
    setText(this.nodes.interiorName, snapshot.insideBuildingName?.toUpperCase() ?? '');
    this.nodes.lowHealth.classList.toggle('is-active', ratio <= 0.3 && snapshot.screen === 'playing');
  }

  private updateWeapon(snapshot: HudSnapshot): void {
    const weapon = snapshot.weapon;
    setText(this.nodes.weaponName, weapon.name);
    setText(this.nodes.weaponSlotLabel, `SLOT ${weapon.slot}`);
    setText(this.nodes.ammo, Math.max(0, Math.round(weapon.ammo)).toString());
    setText(this.nodes.reserve, formatReserve(weapon.reserve));
    this.nodes.weaponCard.dataset.weapon = weapon.id;
    setHidden(this.nodes.reloadRow, !weapon.reloading);
    this.nodes.reloadBar.style.width = percent(weapon.reloadProgress);

    for (const slot of this.nodes.weaponSlots) {
      const slotNumber = Number(slot.element.dataset.weaponSlot);
      const slotWeapon = snapshot.weapons.find((item) => item.slot === slotNumber);
      const active = slotWeapon ? slotWeapon.id === weapon.id : slotNumber === weapon.slot;
      slot.element.classList.toggle('is-active', active);
      if (slotWeapon) setText(slot.name, slotWeapon.shortName);
    }
  }

  private updateVehicle(snapshot: HudSnapshot): void {
    const vehicle = snapshot.vehicle;
    setHidden(this.nodes.speedCard, !snapshot.inVehicle);
    if (!snapshot.inVehicle) return;
    setText(this.nodes.vehicleName, vehicle?.name.toUpperCase() ?? 'VEHICLE');
    setText(this.nodes.speed, Math.round(vehicle?.speedKmh ?? 0).toString());
    const gear = vehicle?.gear ?? 0;
    setText(this.nodes.gear, gear > 0 ? `GEAR ${gear}` : gear < 0 ? 'REVERSE' : 'NEUTRAL');
    this.nodes.rpmFill.style.width = percent((vehicle?.rpm ?? 0) / 7000);
    const carMaxHp = Math.max(1, vehicle?.maxHp ?? 1);
    const carHp = clamp(vehicle?.hp ?? 0, 0, carMaxHp);
    setText(this.nodes.carHp, `${Math.round(carHp)} / ${Math.round(carMaxHp)}`);
    this.nodes.carHpFill.style.width = percent(carHp / carMaxHp);
  }

  private updateCrosshair(snapshot: HudSnapshot): void {
    const spread = snapshot.crosshair.spread * (snapshot.crosshair.aiming ? 560 : 850);
    const gap = clamp(7 + spread, 7, 30);
    this.nodes.crosshair.style.setProperty('--spread', `${gap.toFixed(1)}px`);
    this.nodes.crosshair.classList.toggle('is-aiming', snapshot.crosshair.aiming);
    this.nodes.crosshair.dataset.hitTone = snapshot.crosshair.hitMarkerTone;
    if (snapshot.crosshair.hitMarker && !this.nodes.crosshair.classList.contains('is-hit')) {
      this.nodes.crosshair.classList.add('is-hit');
      if (this.hitMarkerTimer !== null) window.clearTimeout(this.hitMarkerTimer);
      this.hitMarkerTimer = window.setTimeout(() => {
        this.nodes.crosshair.classList.remove('is-hit');
        this.hitMarkerTimer = null;
      }, 140);
    }
  }

  private updatePrompt(snapshot: HudSnapshot): void {
    const prompt = snapshot.prompt;
    setHidden(this.nodes.prompt, !prompt);
    if (!prompt) return;
    setText(this.nodes.promptKey, prompt.key);
    setText(this.nodes.promptText, prompt.text.toUpperCase());
  }

  private updateNotifications(snapshot: HudSnapshot): void {
    const visible = snapshot.notifications.slice(0, 4);
    const visibleIds = new Set(visible.map((item) => item.id));
    for (const [id, nodes] of this.notificationNodes) {
      if (!visibleIds.has(id)) {
        nodes.root.remove();
        this.notificationNodes.delete(id);
      }
    }

    for (const item of visible) {
      let nodes = this.notificationNodes.get(item.id);
      if (!nodes) {
        const root = document.createElement('div');
        root.className = 'notification';
        root.dataset.notificationId = String(item.id);
        const title = document.createElement('strong');
        const detail = document.createElement('span');
        root.append(title, detail);
        nodes = { root, title, detail };
        this.notificationNodes.set(item.id, nodes);
      }
      nodes.root.className = `notification notification--${item.tone}`;
      nodes.root.dataset.tone = item.tone;
      setText(nodes.title, item.title.toUpperCase());
      setText(nodes.detail, item.detail ?? '');
      setHidden(nodes.detail, !item.detail);
    }

    const order = visible.map((item) => item.id).join(',');
    if (order !== this.notificationOrder) {
      for (const item of visible) {
        const nodes = this.notificationNodes.get(item.id);
        if (nodes) this.nodes.notifications.appendChild(nodes.root);
      }
      this.notificationOrder = order;
    }
  }

  private drawMinimapThrottled(snapshot: HudSnapshot): void {
    if (this.currentScreen !== 'playing') return;
    const now = window.performance.now();
    if (now - this.lastMinimapDraw < 50) return;
    this.lastMinimapDraw = now;
    this.drawMinimap(snapshot);
  }

  private drawMinimap(snapshot: HudSnapshot): void {
    const canvas = this.nodes.minimap;
    const context = canvas.getContext('2d');
    if (!context) return;
    const size = canvas.width;
    const bounds = snapshot.minimap.bounds;
    const project = (x: number, z: number) => getMinimapPoint(x, z, bounds, size);
    const ctx = context;

    ctx.clearRect(0, 0, size, size);
    ctx.fillStyle = '#e7d2a7';
    ctx.fillRect(0, 0, size, size);

    ctx.strokeStyle = 'rgba(13, 22, 32, 0.12)';
    ctx.lineWidth = 1;
    for (let i = 1; i < 6; i += 1) {
      const offset = (size / 6) * i;
      ctx.beginPath();
      ctx.moveTo(offset, 0);
      ctx.lineTo(offset, size);
      ctx.moveTo(0, offset);
      ctx.lineTo(size, offset);
      ctx.stroke();
    }

    // CITY.roadLines are shared world coordinates, not a decorative map grid.
    ctx.strokeStyle = '#3c5a66';
    ctx.lineWidth = 11;
    ctx.lineCap = 'butt';
    for (const road of CITY.roadLines) {
      const verticalA = project(road, bounds.minZ);
      const verticalB = project(road, bounds.maxZ);
      ctx.beginPath();
      ctx.moveTo(verticalA.x, verticalA.y);
      ctx.lineTo(verticalB.x, verticalB.y);
      ctx.stroke();
      const horizontalA = project(bounds.minX, road);
      const horizontalB = project(bounds.maxX, road);
      ctx.beginPath();
      ctx.moveTo(horizontalA.x, horizontalA.y);
      ctx.lineTo(horizontalB.x, horizontalB.y);
      ctx.stroke();
    }

    ctx.strokeStyle = '#ffc24b';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 5]);
    for (const road of CITY.roadLines) {
      const verticalA = project(road, bounds.minZ);
      const verticalB = project(road, bounds.maxZ);
      ctx.beginPath();
      ctx.moveTo(verticalA.x, verticalA.y);
      ctx.lineTo(verticalB.x, verticalB.y);
      ctx.stroke();
      const horizontalA = project(bounds.minX, road);
      const horizontalB = project(bounds.maxX, road);
      ctx.beginPath();
      ctx.moveTo(horizontalA.x, horizontalA.y);
      ctx.lineTo(horizontalB.x, horizontalB.y);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    for (const plan of BUILDING_PLANS) {
      const center = project(plan.center[0], plan.center[1]);
      const width = (plan.footprint.width / Math.max(1, bounds.maxX - bounds.minX)) * size;
      const depth = (plan.footprint.depth / Math.max(1, bounds.maxZ - bounds.minZ)) * size;
      ctx.fillStyle = plan.landmark ? '#ffc24b' : '#ff5b35';
      ctx.fillRect(center.x - width / 2, center.y - depth / 2, width, depth);
      ctx.strokeStyle = '#0d1620';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(center.x - width / 2, center.y - depth / 2, width, depth);
    }

    for (const entity of snapshot.minimap.entities) {
      if (entity.kind === 'player') continue;
      const point = project(entity.x, entity.z);
      if (entity.kind === 'objective') {
        ctx.strokeStyle = '#ffc24b';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(point.x, point.y - 5);
        ctx.lineTo(point.x + 5, point.y);
        ctx.lineTo(point.x, point.y + 5);
        ctx.lineTo(point.x - 5, point.y);
        ctx.closePath();
        ctx.stroke();
      } else {
        ctx.fillStyle = entity.color ?? (entity.kind === 'npc' ? '#54d6cc' : '#ff5b35');
        ctx.beginPath();
        ctx.arc(point.x, point.y, entity.kind === 'npc' ? 2 : 3, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    const player = project(snapshot.minimap.playerX, snapshot.minimap.playerZ);
    ctx.save();
    ctx.translate(player.x, player.y);
    ctx.rotate(-snapshot.minimap.playerYaw);
    ctx.fillStyle = '#0d1620';
    ctx.strokeStyle = '#f4ecd9';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(0, -8);
    ctx.lineTo(5, 6);
    ctx.lineTo(0, 3);
    ctx.lineTo(-5, 6);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    ctx.strokeStyle = '#0d1620';
    ctx.lineWidth = 3;
    ctx.strokeRect(1.5, 1.5, size - 3, size - 3);
    setText(
      this.nodes.minimapCoordinates,
      `X${Math.round(snapshot.minimap.playerX)} / Z${Math.round(snapshot.minimap.playerZ)}`,
    );
  }
}

const UI_MARKUP = `
  <canvas id="game-canvas" aria-label="BRICKFALL 3D city viewport"></canvas>
  <div id="ui-overlay" class="ui-overlay">
    <div class="print-grain" aria-hidden="true"></div>

    <section id="screen-title" class="screen screen--title" aria-labelledby="title-wordmark">
      <div class="title-poster paper-panel">
        <div class="poster-registration" aria-hidden="true"><span>D09 / BF</span><span>18:42 / GH</span></div>
        <div class="title-kicker"><span class="brand-block">BF</span><span>MUNICIPAL DEMOLITION DIVISION</span></div>
        <h1 id="title-wordmark" class="wordmark" data-text="BRICKFALL">BRICKFALL</h1>
        <p class="title-tagline">OWN THE STREETS.<br><span>LEVEL THE SKYLINE.</span></p>
        <div class="hazard-rule title-rule" aria-hidden="true"></div>
        <div class="title-stamp" aria-label="District 09, golden hour">
          <span>DISTRICT 09</span><strong>GOLDEN HOUR</strong><small>APPROVED FOR DEMOLITION</small>
        </div>
        <div class="title-actions">
          <button id="btn-start" class="button button--primary" data-action="start" type="button">
            <span>START DEMOLITION</span><small>ENTER DISTRICT 09</small>
          </button>
          <button id="btn-restart" class="button button--secondary" data-action="restart" type="button">RESET DISTRICT</button>
        </div>
        <div id="title-settings-slot" class="settings-slot" aria-label="Title settings"></div>
        <div class="title-controls">
          <div class="panel-label">FIELD MANUAL / CONTROLS</div>
          <div class="control-grid">
            <div><kbd>WASD</kbd><span>MOVE</span></div>
            <div><kbd>MOUSE</kbd><span>LOOK / AIM</span></div>
            <div><kbd>LMB</kbd><span>FIRE</span></div>
            <div><kbd>R</kbd><span>RELOAD</span></div>
            <div><kbd>E</kbd><span>ENTER / EXIT</span></div>
            <div><kbd>1–3</kbd><span>WEAPONS</span></div>
          </div>
        </div>
        <div class="poster-footer"><span>14 STRUCTURES / 09 BLOCKS</span><span>NO SAVES. NO MERCY.</span></div>
      </div>
      <aside class="title-city-note" aria-hidden="true"><span>HARBOR DISTRICT</span><strong>09</strong><small>LIVE CITY FEED</small></aside>
    </section>

    <section id="screen-loading" class="screen screen--loading" aria-labelledby="loading-label" hidden>
      <div class="loading-card paper-panel">
        <div class="loading-brand"><span>BRICKFALL</span><small>DISTRICT 09 / GOLDEN HOUR</small></div>
        <div class="panel-label">STRUCTURAL SURVEY</div>
        <h2 id="loading-label">PREPARING THE BLOCK</h2>
        <div class="loading-track"><div id="loading-bar" class="loading-bar"></div></div>
        <div class="loading-meta"><span id="loading-progress">0%</span><span>INK / BRICK / CHAOS</span></div>
        <p id="loading-tip" class="loading-tip">${LOADING_TIPS[0]}</p>
      </div>
    </section>

    <section id="hud" class="hud" aria-label="Game heads-up display" hidden>
      <div class="hud-brand panel-ink">
        <div class="hud-brand-row"><span class="brand-block">BF</span><div><strong>BRICKFALL</strong><small>DISTRICT 09 / GOLDEN HOUR</small></div><span id="hud-fps" class="fps">60 FPS</span></div>
        <div class="chaos-row"><span class="hud-label">CHAOS SCORE</span><strong id="hud-chaos" data-testid="chaos">0</strong></div>
        <div id="hud-combo" class="combo-badge"><span id="hud-combo-count">NO ACTIVE CHAIN</span><strong id="hud-combo-multiplier">×1.00</strong></div>
      </div>

      <article id="objective-card" class="objective-card paper-panel" data-testid="objective" aria-live="polite">
        <div class="hazard-rule objective-stripe" aria-hidden="true"></div>
        <div class="objective-heading"><span class="hud-label">ACTIVE DIRECTIVE</span><span id="objective-reward" class="objective-reward">+500</span></div>
        <h2 id="objective-title" data-testid="objective-title">CLOCK IN</h2>
        <p id="objective-description">Find your feet. Head north into The Meridian lobby.</p>
        <div class="objective-progress-row"><span id="objective-progress">0 / 1</span><span id="objective-percent">0%</span></div>
        <div class="progress-track"><div id="objective-progress-bar" class="progress-fill"></div></div>
        <p id="objective-hint" class="objective-hint">FOLLOW THE GOLD MARKER. BREAK WHAT HOLDS.</p>
        <div id="objective-complete-stamp" class="complete-stamp" hidden>COMPLETE</div>
      </article>

      <div class="hud-top-right">
        <div id="heat-meter" class="heat-meter" aria-label="District heat 0 of 5">
          <span class="hud-label">DISTRICT HEAT</span>
          <div class="heat-stars" aria-hidden="true"><span class="heat-star">★</span><span class="heat-star">★</span><span class="heat-star">★</span><span class="heat-star">★</span><span class="heat-star">★</span></div>
        </div>
        <div class="minimap-panel panel-ink">
          <div class="minimap-heading"><span>DISTRICT MAP</span><span>N ↑</span></div>
          <canvas id="minimap" width="180" height="180" aria-label="District minimap"></canvas>
          <div class="minimap-footer"><span id="minimap-coordinates">X0 / Z0</span><span>LIVE</span></div>
        </div>
        <div class="hud-controls">
          <button id="btn-pause" class="icon-button" data-action="pause" type="button" aria-label="Pause game">II</button>
          <div id="hud-settings-slot" class="settings-slot settings-slot--hud"></div>
        </div>
      </div>

      <div class="hud-bottom-left">
        <div id="interior-banner" class="interior-banner" hidden><span>INTERIOR</span><strong id="interior-name"></strong></div>
        <div class="health-panel panel-ink">
          <div class="health-heading"><span class="hud-label">VITALS</span><span id="hud-status" class="status-chip">ON FOOT</span></div>
          <div class="health-readout"><strong id="hud-hp" data-testid="hp">100</strong><span>/ <span id="hud-max-hp">100</span> HP</span></div>
          <div class="health-track"><div id="hp-fill" class="health-fill"></div></div>
          <div class="health-footer"><span>STRUCTURAL DAMAGE</span><span id="hp-state">STABLE</span></div>
        </div>
      </div>

      <div class="hud-bottom-right">
        <div id="speedometer" class="speedometer panel-ink" data-testid="speed" hidden>
          <div class="speed-heading"><span>DRIVING</span><span id="vehicle-name">MUSCLE</span></div>
          <div class="speed-readout"><strong id="speed-value">0</strong><span>KM/H</span><span id="gear-value">NEUTRAL</span></div>
          <div class="rpm-track"><div id="rpm-fill" class="rpm-fill"></div></div>
          <div class="car-hp-row"><span>CAR HP</span><span id="car-hp">240 / 240</span></div>
          <div class="car-hp-track"><div id="car-hp-fill" class="car-hp-fill"></div></div>
        </div>
        <article id="weapon-card" class="weapon-card panel-ink" data-testid="weapon">
          <div class="weapon-heading"><span class="hud-label">ACTIVE LOADOUT</span><span id="weapon-slot-label">SLOT 1</span></div>
          <h2 id="weapon-name">ROOK .45</h2>
          <div class="ammo-row"><strong id="hud-ammo" data-testid="ammo">12</strong><span class="ammo-divider">/</span><span id="hud-reserve">96</span><small>RESERVE</small></div>
          <div id="reload-row" class="reload-row" hidden><span>RELOADING</span><div class="reload-track"><div id="reload-bar" class="reload-fill"></div></div></div>
          <div id="weapon-slots" class="weapon-slots">
            <div class="weapon-slot is-active" data-weapon-slot="1"><kbd>1</kbd><span data-slot-name>ROOK</span></div>
            <div class="weapon-slot" data-weapon-slot="2"><kbd>2</kbd><span data-slot-name>MARAUDER</span></div>
            <div class="weapon-slot" data-weapon-slot="3"><kbd>3</kbd><span data-slot-name>WRECKER</span></div>
          </div>
        </article>
      </div>

      <div id="crosshair" class="crosshair" aria-hidden="true">
        <span class="crosshair-line crosshair-line--top"></span><span class="crosshair-line crosshair-line--right"></span><span class="crosshair-line crosshair-line--bottom"></span><span class="crosshair-line crosshair-line--left"></span><span class="crosshair-dot"></span>
        <svg class="hit-marker" viewBox="0 0 40 40" aria-hidden="true"><path d="M8 8l7 7M32 8l-7 7M8 32l7-7M32 32l-7-7" /></svg>
      </div>
      <div id="prompt-pill" class="prompt-pill" data-testid="prompt" hidden><kbd id="prompt-key">E</kbd><span id="prompt-text">STEAL VEHICLE</span></div>
      <button id="focus-hint" class="focus-hint" data-action="request-pointer-lock" type="button" hidden>CLICK TO FOCUS<small>ENABLE MOUSE LOOK</small></button>
      <div id="notifications" class="notifications" aria-live="polite" aria-label="Notifications"></div>
      <div id="low-health-vignette" class="low-health-vignette" aria-hidden="true"></div>
    </section>

    <section id="screen-pause" class="screen screen--pause" aria-labelledby="pause-title" hidden>
      <div class="pause-panel paper-panel">
        <div class="pause-header"><div><div class="panel-label">SHIFT SUSPENDED</div><h2 id="pause-title">HOLD THAT THOUGHT.</h2></div><div class="pause-stamp">PAUSED<br><span>D09</span></div></div>
        <div class="pause-actions"><button id="btn-resume" class="button button--primary" data-action="resume" type="button">RESUME DEMOLITION</button><button id="btn-restart-pause" class="button button--secondary" data-action="restart" type="button">RESTART DISTRICT</button></div>
        <div class="pause-columns">
          <div class="pause-controls"><div class="panel-label">FIELD MANUAL / CONTROLS</div><div class="control-grid control-grid--pause">
            <div><kbd>WASD</kbd><span>MOVE / DRIVE</span></div><div><kbd>SHIFT</kbd><span>SPRINT</span></div><div><kbd>SPACE</kbd><span>JUMP / HANDBRAKE</span></div><div><kbd>MOUSE</kbd><span>LOOK / AIM</span></div><div><kbd>LMB / RMB</kbd><span>FIRE / AIM</span></div><div><kbd>R</kbd><span>RELOAD</span></div><div><kbd>1 / 2 / 3</kbd><span>SWITCH WEAPON</span></div><div><kbd>E</kbd><span>ENTER / EXIT CAR</span></div><div><kbd>ESC / P</kbd><span>PAUSE</span></div>
          </div></div>
          <div class="pause-settings"><div class="panel-label">SETTINGS</div><div id="pause-settings-slot" class="settings-slot"></div><label class="sensitivity-control" for="sensitivity"><span>LOOK SENSITIVITY</span><output id="sensitivity-value" for="sensitivity">1.00×</output></label><input id="sensitivity" data-action="sensitivity" type="range" min="0.25" max="2" step="0.05" value="1" aria-label="Look sensitivity"></div>
        </div>
        <div class="pause-credits"><span>BRICKFALL / A CELL-SHADED DEMOLITION SANDBOX</span><span>BUILT FOR THE BLOCK</span></div>
      </div>
    </section>

    <section id="screen-dead" class="screen screen--dead" aria-labelledby="dead-title" hidden>
      <div class="death-panel">
        <div class="death-kicker">DISTRICT 09 / INCIDENT REPORT</div>
        <h2 id="dead-title">YOU ATE<br>THE PAVEMENT.</h2>
        <p>THE CITY WINS THIS ROUND. GET BACK UP.</p>
        <div class="death-actions"><button id="btn-respawn" class="button button--primary" data-action="respawn" type="button">RESPAWN</button><button id="btn-restart-dead" class="button button--secondary" data-action="restart" type="button">RESTART DISTRICT</button></div>
        <div class="death-stamp" aria-hidden="true">INCIDENT<br>CLOSED?</div>
      </div>
    </section>

    <div id="settings-dock" class="settings-dock" aria-label="Game settings">
      <span class="settings-label">SYSTEM</span>
      <button id="btn-audio" class="setting-button" data-action="toggle-audio" type="button" aria-pressed="true">AUDIO ON</button>
      <button id="btn-music" class="setting-button" data-action="toggle-music" type="button" aria-pressed="true">MUSIC ON</button>
      <button id="btn-quality" class="setting-button" data-action="quality" type="button">QUALITY HIGH</button>
    </div>
  </div>
`;
