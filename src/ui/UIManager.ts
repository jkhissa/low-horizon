import './styles.css';
import type {
  AircraftConfig,
  AircraftId,
  BiomeId,
  BiomeMeta,
  FlightSummary,
  GameState,
  HUDState,
  PowerMode,
  SurfaceType,
  UICallbacks,
  UIController,
  UserSettings,
} from '../contracts';
import { HangarScreen } from './screens/HangarScreen';
import { LandscapeScreen } from './screens/LandscapeScreen';
import { PauseModal } from './screens/PauseModal';
import { CrashOverlay } from './screens/CrashOverlay';
import { ArrivalOverlay } from './screens/ArrivalOverlay';
import { MigVectorHud } from './huds/MigVectorHud';
import { An2AnalogHud } from './huds/An2AnalogHud';

/**
 * Coordinates all DOM/SVG screens, era-specific HUDs, and overlays for Low Horizon.
 * Implements `UIController` from `src/contracts/ui.ts`.
 */
export class UIManager implements UIController {
  private container: HTMLElement | null = null;
  private rootEl: HTMLDivElement | null = null;

  private hangar: HangarScreen | null = null;
  private landscape: LandscapeScreen | null = null;
  private pauseModal: PauseModal | null = null;
  private crashOverlay: CrashOverlay | null = null;
  private arrivalOverlay: ArrivalOverlay | null = null;

  private hudLayer: HTMLDivElement | null = null;
  private migHud: MigVectorHud | null = null;
  private an2Hud: An2AnalogHud | null = null;
  private powerBadgeBtn: HTMLButtonElement | null = null;
  private camBadgeBtn: HTMLButtonElement | null = null;
  private muteBadgeBtn: HTMLButtonElement | null = null;
  private pauseBadgeBtn: HTMLButtonElement | null = null;
  private corridorWarnEl: HTMLDivElement | null = null;

  private currentState: GameState = 'HANGAR';
  private currentSettings: UserSettings = {
    powerMode: 'quality',
    invertPitch: false,
    muted: false,
    cameraMode: 'chase',
  };
  private currentSelection: { aircraftId: AircraftId; biomeId: BiomeId } = {
    aircraftId: 'mig29',
    biomeId: 'european-city',
  };

  mount(
    container: HTMLElement,
    aircraftList: readonly AircraftConfig[],
    biomeList: readonly BiomeMeta[],
    initialSettings: Readonly<UserSettings>,
    callbacks: UICallbacks,
  ): void {
    this.dispose();

    this.container = container;
    this.currentSettings = { ...initialSettings };
    const firstAircraft = aircraftList[0]?.id ?? 'mig29';
    const firstBiome = biomeList[0]?.id ?? 'european-city';
    this.currentSelection = { aircraftId: firstAircraft, biomeId: firstBiome };

    const root = document.createElement('div');
    root.className = 'lh-ui-root';
    root.style.position = 'absolute';
    root.style.inset = '0';
    root.style.pointerEvents = 'none';
    this.rootEl = root;

    // Screens
    this.hangar = new HangarScreen(aircraftList, callbacks);
    this.landscape = new LandscapeScreen(aircraftList, biomeList, callbacks);
    this.pauseModal = new PauseModal(initialSettings, callbacks);
    this.crashOverlay = new CrashOverlay(callbacks);
    this.arrivalOverlay = new ArrivalOverlay(aircraftList, biomeList, callbacks);

    // Flight HUD Layer
    const hudLayer = document.createElement('div');
    hudLayer.className = 'lh-hud-layer';
    this.hudLayer = hudLayer;

    this.migHud = new MigVectorHud();
    this.an2Hud = new An2AnalogHud();

    const topRight = document.createElement('div');
    topRight.className = 'lh-hud-topbar-right';

    this.powerBadgeBtn = document.createElement('button');
    this.powerBadgeBtn.type = 'button';
    this.powerBadgeBtn.className = 'lh-hud-pill';
    this.powerBadgeBtn.dataset.testid = 'hud-power-badge';
    this.powerBadgeBtn.title = 'Cycle Power Mode (Quality / Balanced / Eco)';
    this.powerBadgeBtn.addEventListener('click', () => {
      callbacks.onChangePowerMode(nextPowerMode(this.currentSettings.powerMode));
    });

    this.camBadgeBtn = document.createElement('button');
    this.camBadgeBtn.type = 'button';
    this.camBadgeBtn.className = 'lh-hud-pill';
    this.camBadgeBtn.dataset.testid = 'hud-camera-badge';
    this.camBadgeBtn.title =
      'Toggle Chase / Cockpit Camera (C) · Drag / Wheel to Orbit & Zoom · V / Double-Click to Reset';
    this.camBadgeBtn.addEventListener('click', () => callbacks.onToggleCamera());

    this.muteBadgeBtn = document.createElement('button');
    this.muteBadgeBtn.type = 'button';
    this.muteBadgeBtn.className = 'lh-hud-pill';
    this.muteBadgeBtn.dataset.testid = 'hud-mute-badge';
    this.muteBadgeBtn.title = 'Mute / Unmute Audio (M)';
    this.muteBadgeBtn.addEventListener('click', () => callbacks.onToggleMute());

    this.pauseBadgeBtn = document.createElement('button');
    this.pauseBadgeBtn.type = 'button';
    this.pauseBadgeBtn.className = 'lh-hud-pill';
    this.pauseBadgeBtn.dataset.testid = 'hud-pause-btn';
    this.pauseBadgeBtn.textContent = 'PAUSE [P]';
    this.pauseBadgeBtn.addEventListener('click', () => callbacks.onOpenPause());

    topRight.append(this.powerBadgeBtn, this.camBadgeBtn, this.muteBadgeBtn, this.pauseBadgeBtn);

    this.corridorWarnEl = document.createElement('div');
    this.corridorWarnEl.className = 'lh-hud-corridor-warn lh-hidden';
    this.corridorWarnEl.textContent = 'RETURNING TO SCENIC CORRIDOR';

    hudLayer.append(this.migHud.root, this.an2Hud.root, topRight, this.corridorWarnEl);

    root.append(
      this.hangar.root,
      this.landscape.root,
      hudLayer,
      this.pauseModal.root,
      this.crashOverlay.root,
      this.arrivalOverlay.root,
    );

    container.appendChild(root);

    this.updateSettings(initialSettings);
    this.setState('HANGAR', this.currentSelection);
  }

  setState(
    state: GameState,
    selection: { aircraftId: AircraftId; biomeId: BiomeId },
    extra?: { crashReason?: SurfaceType; summary?: FlightSummary },
  ): void {
    this.currentState = state;
    this.currentSelection = { ...selection };

    if (this.container) {
      this.container.dataset.gameState = state;
    }

    this.hangar?.setVisible(state === 'HANGAR');
    this.hangar?.setSelected(selection.aircraftId);

    this.landscape?.setVisible(state === 'LANDSCAPE_SELECT');
    this.landscape?.setSelection(selection.aircraftId, selection.biomeId);

    const showHud = state === 'FLYING' || state === 'PAUSED';
    this.hudLayer?.classList.toggle('is-active', showHud);
    this.migHud?.setVisible(showHud && selection.aircraftId === 'mig29');
    this.an2Hud?.setVisible(showHud && selection.aircraftId === 'an2');

    this.pauseModal?.setVisible(state === 'PAUSED');
    this.crashOverlay?.setVisible(state === 'CRASHED', extra?.crashReason);
    this.arrivalOverlay?.setVisible(state === 'ARRIVED', selection, extra?.summary);
  }

  updateHUD(hud: Readonly<HUDState>): void {
    if (this.currentState !== 'FLYING' && this.currentState !== 'PAUSED') return;

    const isMig = hud.aircraftId === 'mig29';
    this.migHud?.setVisible(isMig);
    this.an2Hud?.setVisible(!isMig);

    if (isMig) {
      this.migHud?.update(hud);
    } else {
      this.an2Hud?.update(hud);
    }

    if (this.corridorWarnEl) {
      this.corridorWarnEl.classList.toggle('lh-hidden', !hud.corridorWarning);
    }

    if (this.powerBadgeBtn) {
      this.applyPowerBadge(hud.powerMode, hud.fps);
    }
    if (this.camBadgeBtn) {
      this.camBadgeBtn.textContent = hud.cameraMode === 'cockpit' ? 'COCKPIT [C]' : 'CHASE [C]';
    }
    if (this.muteBadgeBtn) {
      this.muteBadgeBtn.textContent = hud.muted ? 'MUTED [M]' : 'AUDIO [M]';
      this.muteBadgeBtn.classList.toggle('is-muted', hud.muted);
    }
  }

  updateSettings(settings: Readonly<UserSettings>): void {
    this.currentSettings = { ...settings };

    if (this.container) {
      this.container.dataset.powerMode = settings.powerMode;
    }

    this.pauseModal?.updateSettings(settings);

    if (this.powerBadgeBtn) {
      this.applyPowerBadge(settings.powerMode, 0);
    }
    if (this.camBadgeBtn) {
      this.camBadgeBtn.textContent = settings.cameraMode === 'cockpit' ? 'COCKPIT [C]' : 'CHASE [C]';
    }
    if (this.muteBadgeBtn) {
      this.muteBadgeBtn.textContent = settings.muted ? 'MUTED [M]' : 'AUDIO [M]';
      this.muteBadgeBtn.classList.toggle('is-muted', settings.muted);
    }
  }

  dispose(): void {
    if (this.rootEl && this.rootEl.parentNode) {
      this.rootEl.parentNode.removeChild(this.rootEl);
    }
    this.rootEl = null;
    this.container = null;
    this.hangar = null;
    this.landscape = null;
    this.pauseModal = null;
    this.crashOverlay = null;
    this.arrivalOverlay = null;
    this.hudLayer = null;
    this.migHud = null;
    this.an2Hud = null;
    this.powerBadgeBtn = null;
    this.camBadgeBtn = null;
    this.muteBadgeBtn = null;
    this.pauseBadgeBtn = null;
    this.corridorWarnEl = null;
  }

  private applyPowerBadge(mode: PowerMode, measuredFps: number): void {
    if (!this.powerBadgeBtn) return;
    const prefix = mode === 'quality' ? 'QUAL' : mode === 'eco' ? 'ECO' : 'BAL';
    const defaultFps = mode === 'eco' ? 30 : 60;
    const fps = measuredFps > 0 ? Math.round(measuredFps) : defaultFps;
    this.powerBadgeBtn.textContent = `${prefix} ${fps}`;
    this.powerBadgeBtn.classList.toggle('is-quality', mode === 'quality');
    this.powerBadgeBtn.classList.toggle('is-eco', mode === 'eco');
  }
}

function nextPowerMode(current: PowerMode): PowerMode {
  if (current === 'quality') return 'balanced';
  if (current === 'balanced') return 'eco';
  return 'quality';
}
