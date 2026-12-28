import { createAircraftFactory } from './aircraft';
import { createAudioEngine } from './audio';
import { GameApp } from './core';
import { EntityManager } from './entities';
import { createUIController } from './ui';
import { createWorldFactory } from './world';

const canvas = document.getElementById('game-canvas');
const uiRoot = document.getElementById('ui-root');

if (!(canvas instanceof HTMLCanvasElement) || !uiRoot) {
  throw new Error('Low Horizon: missing #game-canvas or #ui-root');
}

const app = new GameApp({
  canvas,
  uiContainer: uiRoot,
  aircraftFactory: createAircraftFactory(),
  worldFactory: createWorldFactory(),
  audioEngine: createAudioEngine(),
  uiController: createUIController(),
  entityManager: new EntityManager(),
  enableWindowDebugHook: true,
});

window.addEventListener('beforeunload', () => {
  app.dispose();
});
