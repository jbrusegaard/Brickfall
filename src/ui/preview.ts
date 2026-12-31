import { UI } from './UI';
import type { GameScreen, HudSnapshot, UICallbacks } from '../game/types';

const root = document.querySelector<HTMLElement>('#app');
if (!root) throw new Error('BRICKFALL UI preview needs #app');

const sidearm: HudSnapshot['weapon'] = {
  id: 'sidearm',
  name: 'ROOK .45',
  shortName: 'ROOK',
  slot: 1,
  ammo: 12,
  reserve: 999,
  magazine: 12,
  reloading: false,
  reloadProgress: 0,
};

const snapshot: HudSnapshot = {
  screen: 'title',
  paused: false,
  pointerLocked: false,
  hp: 100,
  maxHp: 100,
  weapon: sidearm,
  weapons: [
    sidearm,
    {
      id: 'rifle',
      name: 'MARAUDER AR',
      shortName: 'MARAUDER',
      slot: 2,
      ammo: 24,
      reserve: 210,
      magazine: 30,
      reloading: false,
      reloadProgress: 0,
    },
    {
      id: 'rocket',
      name: 'WRECKER RPG',
      shortName: 'WRECKER',
      slot: 3,
      ammo: 4,
      reserve: 20,
      magazine: 4,
      reloading: false,
      reloadProgress: 0,
    },
  ],
  vehicle: null,
  inVehicle: false,
  insideBuildingId: null,
  insideBuildingName: null,
  chaos: 12500,
  combo: 7,
  comboMultiplier: 1.75,
  heat: 3,
  collapseCount: 4,
  chunksDestroyed: 128,
  chunksTotal: 2400,
  objective: {
    id: 'first-collapse',
    title: 'BRING IT DOWN',
    description: 'Collapse any building in the district.',
    progress: 0,
    target: 1,
    completed: false,
    hint: 'Aim for the ground-floor columns with the WRECKER.',
    reward: 2500,
  },
  objectives: [
    {
      id: 'enter-city',
      title: 'CLOCK IN',
      description: 'Find your feet. Head north into The Meridian lobby.',
      progress: 1,
      target: 1,
      completed: true,
      reward: 500,
    },
    {
      id: 'first-collapse',
      title: 'BRING IT DOWN',
      description: 'Collapse any building in the district.',
      progress: 0,
      target: 1,
      completed: false,
      hint: 'Aim for the ground-floor columns with the WRECKER.',
      reward: 2500,
    },
  ],
  prompt: { key: 'E', text: 'Steal the orange muscle car' },
  notifications: [
    { id: 1, title: 'STRUCTURE DOWN', detail: 'Ironworks Lofts lost a floor.', tone: 'chaos', ttl: 4 },
    { id: 2, title: 'CHAIN x1.75', detail: 'Keep the noise going.', tone: 'success', ttl: 3 },
    { id: 3, title: 'HEAT RISING', detail: 'District patrols are looking.', tone: 'danger', ttl: 2 },
    { id: 4, title: 'GLASS SHATTERED', detail: '+35 chaos', tone: 'info', ttl: 1 },
  ],
  minimap: {
    entities: [
      { id: 1, kind: 'player', x: 2.5, z: 31, heading: 0 },
      { id: 2, kind: 'vehicle', x: 8.2, z: 34.6, heading: -1.57, color: '#ff5b35' },
      { id: 3, kind: 'traffic', x: -40, z: 12, heading: 0, color: '#ffc24b' },
      { id: 4, kind: 'npc', x: -18, z: 24, color: '#54d6cc' },
      { id: 5, kind: 'objective', x: 0, z: 9 },
    ],
    playerX: 2.5,
    playerZ: 31,
    playerYaw: 0,
    bounds: { minX: -127, maxX: 127, minZ: -127, maxZ: 127 },
  },
  crosshair: { spread: 0.012, aiming: false, hitMarker: false, hitMarkerTone: 'body' },
  fps: 60,
  quality: 'high',
  audioEnabled: true,
  musicEnabled: true,
  time: 0,
  loadingProgress: 0.65,
  loadingLabel: 'POURING THE CONCRETE',
};

let ui: UI;
let sensitivity = 1;
const refresh = (): void => ui.update(snapshot);
const showScreen = (screen: GameScreen): void => {
  snapshot.screen = screen;
  snapshot.paused = screen === 'paused';
  ui.setScreen(screen);
  refresh();
};

const callbacks: UICallbacks = {
  onStart: () => showScreen('playing'),
  onResume: () => showScreen('playing'),
  onPause: () => showScreen('paused'),
  onRestart: () => showScreen('title'),
  onRespawn: () => {
    snapshot.hp = 100;
    showScreen('playing');
  },
  onToggleAudio: () => {
    snapshot.audioEnabled = !snapshot.audioEnabled;
    refresh();
  },
  onToggleMusic: () => {
    snapshot.musicEnabled = !snapshot.musicEnabled;
    refresh();
  },
  onQualityChange: (quality) => {
    snapshot.quality = quality;
    refresh();
  },
  onSensitivityChange: (value) => {
    sensitivity = value;
  },
  onRequestPointerLock: () => {
    snapshot.pointerLocked = true;
    refresh();
  },
};

ui = new UI(root, callbacks);
ui.update(snapshot);

const params = new URLSearchParams(window.location.search);
const requestedScreen = params.get('screen');
if (requestedScreen && ['title', 'loading', 'playing', 'paused', 'dead'].includes(requestedScreen)) {
  showScreen(requestedScreen as GameScreen);
}
if (params.get('locked') === '1') {
  snapshot.pointerLocked = true;
  refresh();
}
if (params.get('vehicle') === '1') {
  snapshot.inVehicle = true;
  snapshot.vehicle = {
    vehicleId: 2,
    name: 'Orange Muscle',
    speedKmh: 86,
    gear: 3,
    rpm: 4200,
    hp: 168,
    maxHp: 240,
    skidding: false,
  };
  refresh();
}
// Kept for preview-only manual sensitivity checks; the real Game owns this setting.
void sensitivity;
