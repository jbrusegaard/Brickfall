import { UI } from './ui/UI';
import { Game } from './game/Game';
import type { UICallbacks } from './game/types';

const root = document.getElementById('app');
if (!root) throw new Error('#app root missing');

let game: Game | null = null;

const callbacks: UICallbacks = {
  onStart: () => game?.start(),
  onResume: () => game?.resume(),
  onPause: () => game?.pause(),
  onRestart: () => game?.restart(),
  onRespawn: () => game?.respawn(),
  onToggleAudio: () => game?.toggleAudio(),
  onToggleMusic: () => game?.toggleMusic(),
  onQualityChange: (quality) => game?.setQuality(quality),
  onSensitivityChange: (value) => game?.setSensitivity(value),
  onRequestPointerLock: () => game?.requestPointerLock(),
};

const ui = new UI(root, callbacks);
const canvas = ui.getCanvas();
game = new Game(canvas, ui);

game.init().catch((error) => {
  console.error('[BRICKFALL] fatal init error', error);
  const label = document.getElementById('loading-label');
  if (label) label.textContent = 'THE DISTRICT FAILED TO LOAD — CHECK CONSOLE';
});

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    game?.dispose();
  });
}
