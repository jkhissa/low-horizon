// Composition root (engineer-core). Scaffold stub: wiring lands in M4.
import type { UserSettings } from './contracts';

const defaultSettings: UserSettings = {
  powerMode: 'balanced',
  invertPitch: false,
  muted: false,
  cameraMode: 'chase',
};

const canvas = document.getElementById('game-canvas');
const uiRoot = document.getElementById('ui-root');
if (!(canvas instanceof HTMLCanvasElement) || !uiRoot) {
  throw new Error('Low Horizon: missing #game-canvas or #ui-root');
}
uiRoot.dataset.powerMode = defaultSettings.powerMode;
