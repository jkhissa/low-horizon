import * as THREE from 'three';
import type {
  AircraftConfig,
  AircraftFactory,
  AircraftId,
  AircraftVisual,
  AudioEngine,
  AudioFlightParams,
  BiomeId,
  BiomeWorld,
  CameraMode,
  DiscreteAction,
  EntityManager as IEntityManager,
  EntityUpdateContext,
  FlightInput,
  FlightState,
  FlightSummary,
  GameState,
  HUDState,
  InputManager as IInputManager,
  LowHorizonDebugAPI,
  PowerManager as IPowerManager,
  PowerMode,
  PowerStats,
  Quat,
  SurfaceType,
  UICallbacks,
  UIController,
  UserSettings,
  Vec3,
  WorldFactory,
} from '../contracts';
import { EntityManager } from '../entities/EntityManager';
import { CameraController, type FreeOrbitState } from './CameraController';
import { InputManager } from './InputManager';

export interface CoreDebugAPI extends LowHorizonDebugAPI {
  getCameraOrbit(): FreeOrbitState;
  setCameraOrbit(yaw: number, pitch: number, zoom?: number, immediate?: boolean): void;
  resetCameraOrbit(immediate?: boolean): void;
}
import { PowerManager } from './PowerManager';
import { RendererHost, type RendererBackend } from './RendererHost';
import { RewindBuffer } from './RewindBuffer';
import { StateMachine } from './StateMachine';

export const FIXED_DT = 1 / 60;
export const MAX_FRAME_DT = 0.05;

export interface GameAppDeps {
  canvas: HTMLCanvasElement;
  uiContainer: HTMLElement;
  aircraftFactory: AircraftFactory;
  worldFactory: WorldFactory;
  audioEngine: AudioEngine;
  uiController: UIController;
  rendererHost?: RendererBackend;
  powerManager?: IPowerManager;
  inputManager?: IInputManager;
  entityManager?: IEntityManager;
  enableWindowDebugHook?: boolean;
}

export class GameApp {
  private readonly renderer: RendererBackend;
  private readonly ownsRenderer: boolean;
  private readonly powerManager: IPowerManager;
  private readonly ownsPowerManager: boolean;
  private readonly inputManager: IInputManager;
  private readonly ownsInputManager: boolean;
  private readonly entityManager: IEntityManager;

  private readonly aircraftFactory: AircraftFactory;
  private readonly worldFactory: WorldFactory;
  private readonly audioEngine: AudioEngine;
  private readonly uiController: UIController;

  private readonly stateMachine = new StateMachine('HANGAR');
  private readonly cameraController = new CameraController();
  private readonly rewindBuffer = new RewindBuffer(300);

  private readonly settings: UserSettings = {
    powerMode: 'quality',
    invertPitch: false,
    muted: false,
    cameraMode: 'chase',
  };

  private selectedAircraftId: AircraftId = 'mig29';
  private selectedBiomeId: BiomeId = 'european-city';

  private activeAircraftVisual: AircraftVisual | null = null;
  private activeWorld: BiomeWorld | null = null;
  private flightState: FlightState | null = null;

  private elapsedSec = 0;
  private lowestCleanSkimM = Infinity;
  private distanceFlownM = 0;
  private rewindsUsed = 0;
  private lastCrashReason: SurfaceType = 'ground';

  // Reusable zero-GC structs
  private readonly scratchInput: FlightInput = { pitch: 0, roll: 0, yaw: 0, throttleDelta: 0 };
  private readonly scratchQuat = new THREE.Quaternion();
  private readonly scratchPrevQuat = new THREE.Quaternion();
  private readonly scratchCurrQuat = new THREE.Quaternion();
  private readonly scratchRenderQuat = new THREE.Quaternion();
  private readonly scratchEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly scratchForward = new THREE.Vector3(0, 0, -1);

  // Zero-GC fixed-timestep render interpolation buffers
  private readonly prevPosition: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly prevQuaternion: Quat = { x: 0, y: 0, z: 0, w: 1 };
  private readonly renderFlightState: FlightState = {
    position: { x: 0, y: 0, z: 0 },
    velocity: { x: 0, y: 0, z: 0 },
    quaternion: { x: 0, y: 0, z: 0, w: 1 },
    yaw: 0,
    pitch: 0,
    roll: 0,
    speed: 0,
    throttle: 0,
    afterburner: false,
    agl: 0,
    skimming: false,
  };
  private readonly scratchAudioParams: AudioFlightParams = {
    speedNorm: 0,
    throttle: 0,
    afterburner: false,
    agl: 100,
    surface: 'ground',
    bankAbsRad: 0,
  };
  private readonly entityCtxScratch: {
    dt: number;
    elapsedSec: number;
    flightState: FlightState | null;
    worldQuery: BiomeWorld['query'] | null;
    densityScale: number;
  } = {
    dt: 0,
    elapsedSec: 0,
    flightState: null,
    worldQuery: null,
    densityScale: 1,
  };
  private cachedHudFps = 0;
  private lastFpsSampleMs = -1000;
  private readonly scratchHud: HUDState = {
    aircraftId: 'mig29',
    biomeId: 'european-city',
    airspeedKmh: 0,
    altitudeM: 0,
    headingDeg: 0,
    beaconBearingDeg: 0,
    beaconDistanceM: 0,
    pitchRad: 0,
    rollRad: 0,
    throttle: 0,
    afterburner: false,
    lowAltWarning: false,
    skimming: false,
    corridorWarning: false,
    cameraMode: 'chase',
    powerMode: 'quality',
    muted: false,
    fps: 0,
  };

  // Loop & power state
  private rafId: number | null = null;
  private lastFrameMs = -1;
  private accumulator = 0;
  private rafTicks = 0;
  private suspended = false;
  private needsIdleRender = false;
  private disposed = false;

  private readonly unsubs: Array<() => void> = [];
  private readonly enableWindowDebugHook: boolean;

  private readonly handleResize = (): void => {
    this.renderer.resize();
    if (this.isIdleRenderState()) {
      this.renderOnceIfAllowed();
    }
  };

  private readonly handleFirstGesture = (): void => {
    this.audioEngine.unlock();
  };

  private readonly handleRaf = (nowMs: number): void => {
    this.rafId = null;
    if (this.disposed || this.suspended) return;

    this.rafTicks++;

    if (this.lastFrameMs < 0) {
      this.lastFrameMs = nowMs;
    }

    if (this.powerManager.shouldRenderFrame(nowMs)) {
      const rawDt = Math.max(0, (nowMs - this.lastFrameMs) / 1000);
      const clampedDt = Math.min(rawDt, MAX_FRAME_DT);
      this.lastFrameMs = nowMs;

      this.tick(clampedDt, nowMs);
    }

    if (!this.disposed && !this.suspended && !this.shouldParkLoop()) {
      this.scheduleNextFrame();
    }
  };

  constructor(deps: GameAppDeps) {
    this.aircraftFactory = deps.aircraftFactory;
    this.worldFactory = deps.worldFactory;
    this.audioEngine = deps.audioEngine;
    this.uiController = deps.uiController;
    this.enableWindowDebugHook = deps.enableWindowDebugHook ?? true;

    this.ownsPowerManager = !deps.powerManager;
    this.powerManager = deps.powerManager ?? new PowerManager(this.settings.powerMode);
    this.settings.powerMode = this.powerManager.getMode();

    this.ownsRenderer = !deps.rendererHost;
    this.renderer = deps.rendererHost ?? new RendererHost(deps.canvas, this.settings.powerMode);

    this.ownsInputManager = !deps.inputManager;
    this.inputManager = deps.inputManager ?? new InputManager();

    this.entityManager = deps.entityManager ?? new EntityManager();
    this.renderer.scene.add(this.entityManager.root);

    this.renderer.applyPowerProfile(this.powerManager.getProfile());
    this.inputManager.attach();
    if (this.inputManager instanceof InputManager) {
      this.inputManager.attachCanvas(deps.canvas, {
        onDrag: (deltaYawRad, deltaPitchRad) => {
          this.cameraController.addFreeOrbitDelta(deltaYawRad, deltaPitchRad);
        },
        onZoom: (deltaY) => {
          this.cameraController.addFreeOrbitZoomWheel(deltaY);
        },
        onReset: () => {
          this.cameraController.resetFreeOrbit(false);
        },
        isOrbitActive: () =>
          this.stateMachine.state === 'FLYING' && this.settings.cameraMode === 'chase',
      });
    }

    this.unsubs.push(
      this.inputManager.onAction((action) => this.handleDiscreteAction(action)),
      this.powerManager.onVisibilityChange((hidden) => this.handleVisibilityChange(hidden)),
      this.powerManager.onModeChange((profile) => {
        this.settings.powerMode = profile.mode;
        this.renderer.applyPowerProfile(profile);
        if (this.activeWorld) {
          this.activeWorld.setDensityScale(profile.densityScale);
          this.syncShadowAnchor();
        }
        this.entityManager.setDensityScale(profile.densityScale);
        this.uiController.updateSettings(this.settings);
        if (this.isIdleRenderState()) {
          this.renderOnceIfAllowed();
        }
      }),
    );

    if (typeof window !== 'undefined') {
      window.addEventListener('resize', this.handleResize);
      window.addEventListener('pointerdown', this.handleFirstGesture, { passive: true });
      window.addEventListener('keydown', this.handleFirstGesture, { passive: true });
    }

    const callbacks: UICallbacks = {
      onSelectAircraft: (id) => this.selectAircraft(id),
      onConfirmAircraft: () => this.confirmAircraft(),
      onSelectBiome: (id) => this.selectBiome(id),
      onLaunchFlight: () => this.launchFlight(),
      onBackToHangar: () => this.gotoHangar(),
      onResume: () => this.resumeFlight(),
      onRestartLeg: () => this.restartLeg(),
      onRewind: () => this.rewindFlight(),
      onChangePowerMode: (mode) => this.setPowerMode(mode),
      onToggleInvertPitch: (invert) => this.setInvertPitch(invert),
      onToggleMute: () => this.toggleMute(),
      onToggleCamera: () => this.toggleCamera(),
      onOpenPause: () => this.pauseFlight(),
      onChangeLandscape: () => this.gotoLandscapeSelect(),
    };

    this.uiController.mount(
      deps.uiContainer,
      this.aircraftFactory.list,
      this.worldFactory.list,
      this.settings,
      callbacks,
    );

    this.loadHangarVisual(this.selectedAircraftId);
    this.syncUIState();

    if (this.enableWindowDebugHook && typeof window !== 'undefined') {
      window.__lowHorizon = this.createDebugAPI();
    }

    if (this.powerManager.isHidden()) {
      this.suspended = true;
    } else {
      this.ensureLoopRunning();
    }
  }

  public getState(): GameState {
    return this.stateMachine.state;
  }

  public getSelection(): { aircraftId: AircraftId; biomeId: BiomeId } {
    return { aircraftId: this.selectedAircraftId, biomeId: this.selectedBiomeId };
  }

  public getFlightState(): Readonly<FlightState> | null {
    return this.flightState;
  }

  public getSettings(): Readonly<UserSettings> {
    return this.settings;
  }

  public getPowerStats(): PowerStats {
    return this.powerManager.getStats(
      this.renderer.getDpr(),
      this.rafTicks,
      this.suspended,
      this.renderer.webglPowerPreference,
    );
  }

  public selectAircraft(id: AircraftId): void {
    this.audioEngine.unlock();
    this.selectedAircraftId = id;
    this.stateMachine.dispatch({ type: 'SELECT_AIRCRAFT', aircraftId: id });
    if (this.stateMachine.state === 'HANGAR' || this.stateMachine.state === 'LANDSCAPE_SELECT') {
      this.loadHangarVisual(id);
    }
    this.syncUIState();
  }

  public confirmAircraft(): void {
    this.audioEngine.unlock();
    this.stateMachine.dispatch({ type: 'CONFIRM_AIRCRAFT' });
    this.syncUIState();
  }

  public selectBiome(id: BiomeId): void {
    this.audioEngine.unlock();
    this.selectedBiomeId = id;
    this.stateMachine.dispatch({ type: 'SELECT_BIOME', biomeId: id });
    this.syncUIState();
  }

  public launchFlight(): void {
    this.audioEngine.unlock();
    if (this.stateMachine.state === 'HANGAR') {
      this.stateMachine.dispatch({ type: 'CONFIRM_AIRCRAFT' });
    }
    this.stateMachine.dispatch({ type: 'LAUNCH_FLIGHT' });
    if (this.stateMachine.state !== 'FLYING') return;

    this.teardownWorld();

    const world = this.worldFactory.createWorld(this.selectedBiomeId);
    this.activeWorld = world;
    const density = this.powerManager.getProfile().densityScale;
    world.setDensityScale(density);

    this.renderer.setHangarMode(false);
    this.renderer.applyAtmosphere(world.atmosphere);
    this.renderer.scene.add(world.root);
    this.renderer.refineTextures?.(world.root);

    const ambientEntities = world.createAmbientEntities();
    this.entityManager.setDensityScale(density);
    for (const entity of ambientEntities) {
      this.entityManager.add(entity);
    }

    if (!this.activeAircraftVisual || this.activeAircraftVisual.id !== this.selectedAircraftId) {
      this.replaceAircraftVisual(this.selectedAircraftId);
    }

    this.audioEngine.setAircraftProfile(this.selectedAircraftId);
    this.audioEngine.setMuted(this.settings.muted);
    this.audioEngine.setPaused(false);

    this.resetLegState();
    this.syncUIState();
    this.updateHUD();
    this.ensureLoopRunning();
  }

  public pauseFlight(): void {
    if (this.stateMachine.state !== 'FLYING') return;
    this.stateMachine.dispatch({ type: 'PAUSE' });
    this.inputManager.resetKeys();
    this.cancelOrbitDrag();
    this.audioEngine.setPaused(true);
    this.needsIdleRender = true;
    this.syncUIState();
    this.renderOnceIfAllowed();
    this.stopLoop();
  }

  public resumeFlight(): void {
    if (this.stateMachine.state !== 'PAUSED') return;
    this.audioEngine.unlock();
    this.stateMachine.dispatch({ type: 'RESUME' });
    this.inputManager.resetKeys();
    this.accumulator = 0;
    this.lastFrameMs = -1;
    this.audioEngine.setPaused(false);
    this.syncUIState();
    this.ensureLoopRunning();
  }

  public restartLeg(): void {
    const state = this.stateMachine.state;
    if (state !== 'FLYING' && state !== 'PAUSED' && state !== 'CRASHED' && state !== 'ARRIVED') {
      return;
    }
    if (!this.activeWorld) return;
    this.audioEngine.unlock();
    if (state !== 'FLYING') {
      this.stateMachine.dispatch({ type: 'RESTART_LEG' });
    }
    this.inputManager.resetKeys();
    this.cancelOrbitDrag();
    this.cameraController.clearShake();
    this.cameraController.resetFreeOrbit(true);
    this.resetLegState();
    this.audioEngine.setPaused(false);
    this.syncUIState();
    this.updateHUD();
    this.ensureLoopRunning();
  }

  public rewindFlight(): void {
    if (this.stateMachine.state !== 'CRASHED' || !this.activeWorld || !this.flightState) return;
    this.audioEngine.unlock();
    this.stateMachine.dispatch({ type: 'REWIND' });
    this.inputManager.resetKeys();
    this.cancelOrbitDrag();
    this.cameraController.clearShake();
    this.cameraController.resetFreeOrbit(true);

    const config = this.getAircraftConfig();
    const restored = this.rewindBuffer.rewind(this.flightState);
    if (restored) {
      this.elapsedSec = restored.elapsedSec;
      this.lowestCleanSkimM = restored.lowestCleanSkimM;
      this.distanceFlownM = restored.distanceFlownM;
    } else {
      this.flightState = this.aircraftFactory.flightModel.createInitialState(
        this.activeWorld.spawn.position,
        this.activeWorld.spawn.yaw,
        config,
      );
      this.elapsedSec = 0;
      this.lowestCleanSkimM = Infinity;
      this.distanceFlownM = 0;
    }

    const surfaceY = this.activeWorld.query.getSurfaceHeight(
      this.flightState.position.x,
      this.flightState.position.z,
    );
    if (this.flightState.position.y < surfaceY + 25) {
      this.flightState.position.y = surfaceY + 25;
    }
    // Reset attitude to upright safe climb (DESIGN_V2 §3.2)
    this.flightState.pitch = Math.max(0.06, this.flightState.pitch);
    this.flightState.roll = 0;

    this.scratchEuler.set(this.flightState.pitch, this.flightState.yaw, 0, 'YXZ');
    this.scratchQuat.setFromEuler(this.scratchEuler).normalize();
    this.flightState.quaternion.x = this.scratchQuat.x;
    this.flightState.quaternion.y = this.scratchQuat.y;
    this.flightState.quaternion.z = this.scratchQuat.z;
    this.flightState.quaternion.w = this.scratchQuat.w;

    // Recompute velocity to stay consistent with upright safe climb orientation
    this.scratchForward.set(0, 0, -1).applyQuaternion(this.scratchQuat);
    this.flightState.velocity.x = this.scratchForward.x * this.flightState.speed;
    this.flightState.velocity.y = this.scratchForward.y * this.flightState.speed;
    this.flightState.velocity.z = this.scratchForward.z * this.flightState.speed;
    this.flightState.agl = Math.max(0, this.flightState.position.y - surfaceY);
    this.flightState.skimming = this.flightState.agl <= 25;

    this.rewindsUsed++;
    this.rewindBuffer.push(
      this.flightState,
      this.elapsedSec,
      this.lowestCleanSkimM,
      this.distanceFlownM,
    );

    this.snapshotPrevPose();
    this.syncAircraftTransform(0, this.flightState);
    this.syncShadowAnchor(this.flightState);
    this.cameraController.snapToChase(
      this.renderer.camera,
      this.flightState,
      config,
      surfaceY,
    );

    this.accumulator = 0;
    this.lastFrameMs = -1;
    this.audioEngine.setPaused(false);
    this.syncUIState();
    this.updateHUD();
    this.ensureLoopRunning();
  }

  public gotoHangar(): void {
    this.stateMachine.dispatch({ type: 'GOTO_HANGAR' });
    this.teardownWorld();
    this.flightState = null;
    this.inputManager.resetKeys();
    this.cancelOrbitDrag();
    this.cameraController.clearShake();
    this.cameraController.resetFreeOrbit(true);
    this.audioEngine.setPaused(true);
    this.renderer.setHangarMode(true);
    this.loadHangarVisual(this.selectedAircraftId);
    this.syncUIState();
    this.ensureLoopRunning();
  }

  public gotoLandscapeSelect(): void {
    this.stateMachine.dispatch({ type: 'GOTO_LANDSCAPE' });
    this.teardownWorld();
    this.flightState = null;
    this.inputManager.resetKeys();
    this.cancelOrbitDrag();
    this.cameraController.clearShake();
    this.cameraController.resetFreeOrbit(true);
    this.audioEngine.setPaused(true);
    this.renderer.setHangarMode(true);
    this.loadHangarVisual(this.selectedAircraftId);
    this.syncUIState();
    this.ensureLoopRunning();
  }

  public setPowerMode(mode: PowerMode): void {
    this.powerManager.setMode(mode);
  }

  public setInvertPitch(invert: boolean): void {
    if (this.settings.invertPitch === invert) return;
    this.settings.invertPitch = invert;
    this.uiController.updateSettings(this.settings);
  }

  public toggleMute(): void {
    this.audioEngine.unlock();
    this.settings.muted = !this.settings.muted;
    this.audioEngine.setMuted(this.settings.muted);
    this.uiController.updateSettings(this.settings);
    if (this.stateMachine.state === 'FLYING') {
      this.updateHUD();
    }
  }

  public toggleCamera(): void {
    const next: CameraMode = this.settings.cameraMode === 'chase' ? 'cockpit' : 'chase';
    this.setCameraMode(next);
  }

  public setCameraMode(mode: CameraMode): void {
    if (this.settings.cameraMode === mode) return;
    this.settings.cameraMode = mode;
    this.cancelOrbitDrag();
    if (mode === 'cockpit') {
      this.cameraController.resetFreeOrbit(true);
    }
    this.uiController.updateSettings(this.settings);
    if (this.stateMachine.state === 'FLYING' && this.flightState && this.activeWorld && this.activeAircraftVisual) {
      const alpha = Math.max(0, Math.min(1, this.accumulator / FIXED_DT));
      const renderState = this.computeRenderFlightState(alpha);
      const surfaceY = this.activeWorld.query.getSurfaceHeight(
        renderState.position.x,
        renderState.position.z,
      );
      this.activeAircraftVisual.update(0, renderState, mode === 'cockpit');
      if (mode === 'chase') {
        this.activeAircraftVisual.cockpitFrame.visible = false;
        this.cameraController.snapToChase(
          this.renderer.camera,
          renderState,
          this.getAircraftConfig(),
          surfaceY,
        );
      } else {
        this.cameraController.updateFlight(
          this.renderer.camera,
          mode,
          renderState,
          this.getAircraftConfig(),
          this.activeAircraftVisual,
          surfaceY,
          0,
        );
      }
      this.updateHUD();
    }
  }

  public getCameraOrbit(): FreeOrbitState {
    return this.cameraController.getFreeOrbit();
  }

  public setCameraOrbit(yaw: number, pitch: number, zoom?: number, immediate = true): void {
    this.cameraController.setFreeOrbit(yaw, pitch, zoom, immediate);
    if (
      immediate &&
      this.stateMachine.state === 'FLYING' &&
      this.settings.cameraMode === 'chase' &&
      this.flightState &&
      this.activeWorld &&
      this.activeAircraftVisual
    ) {
      const alpha = Math.max(0, Math.min(1, this.accumulator / FIXED_DT));
      const renderState = this.computeRenderFlightState(alpha);
      const surfaceY = this.activeWorld.query.getSurfaceHeight(
        renderState.position.x,
        renderState.position.z,
      );
      this.cameraController.updateFlight(
        this.renderer.camera,
        'chase',
        renderState,
        this.getAircraftConfig(),
        this.activeAircraftVisual,
        surfaceY,
        0,
      );
    }
  }

  public resetCameraOrbit(immediate = false): void {
    this.cameraController.resetFreeOrbit(immediate);
  }

  /**
   * Advances simulation and renders a single frame (public for deterministic unit testing).
   */
  public stepFrame(dtSec: number, nowMs = performance.now()): void {
    const clampedDt = Math.min(Math.max(0, dtSec), MAX_FRAME_DT);
    this.tick(clampedDt, nowMs);
  }

  public teleportToBeacon(): void {
    if (this.stateMachine.state !== 'FLYING' || !this.activeWorld || !this.flightState) return;
    const beacon = this.activeWorld.beacon;
    this.flightState.position.x = beacon.position.x;
    this.flightState.position.y = Math.max(
      beacon.minY + 2,
      Math.min(beacon.maxY - 2, (beacon.minY + beacon.maxY) * 0.5),
    );
    this.flightState.position.z = beacon.position.z;
    const surfaceY = this.activeWorld.query.getSurfaceHeight(
      this.flightState.position.x,
      this.flightState.position.z,
    );
    this.flightState.agl = Math.max(0, this.flightState.position.y - surfaceY);
    this.flightState.skimming = this.flightState.agl <= 25;
    this.snapshotPrevPose();
    this.syncAircraftTransform(0, this.flightState);
    if (this.activeWorld.query.isInsideBeacon(this.flightState.position)) {
      this.triggerArrival();
    }
  }

  public teleportToCrash(): void {
    if (this.stateMachine.state !== 'FLYING' || !this.activeWorld || !this.flightState) return;
    const surfaceY = this.activeWorld.query.getSurfaceHeight(
      this.flightState.position.x,
      this.flightState.position.z,
    );
    const config = this.getAircraftConfig();
    this.flightState.position.y = surfaceY - config.collisionRadius - 5;
    this.flightState.agl = 0;
    this.flightState.skimming = true;
    this.snapshotPrevPose();
    this.syncAircraftTransform(0, this.flightState);
    const col = this.activeWorld.query.queryCollision(
      this.flightState.position,
      config.collisionRadius,
    );
    this.triggerCrash(col.hit ? col.surface : this.activeWorld.query.getSurfaceType(
      this.flightState.position.x,
      this.flightState.position.z,
    ));
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopLoop();

    for (const unsub of this.unsubs) {
      unsub();
    }
    this.unsubs.length = 0;

    if (typeof window !== 'undefined') {
      window.removeEventListener('resize', this.handleResize);
      window.removeEventListener('pointerdown', this.handleFirstGesture);
      window.removeEventListener('keydown', this.handleFirstGesture);
      if (this.enableWindowDebugHook && window.__lowHorizon) {
        delete window.__lowHorizon;
      }
    }

    this.teardownWorld();
    if (this.activeAircraftVisual) {
      this.renderer.scene.remove(this.activeAircraftVisual.root);
      this.activeAircraftVisual.dispose();
      this.activeAircraftVisual = null;
    }

    this.renderer.scene.remove(this.entityManager.root);
    this.uiController.dispose();
    this.audioEngine.dispose();
    if (this.ownsInputManager) {
      this.inputManager.detach();
    } else if (this.inputManager instanceof InputManager) {
      this.inputManager.detachCanvas();
    }
    if (this.ownsPowerManager) {
      this.powerManager.dispose();
    }
    if (this.ownsRenderer) {
      this.renderer.dispose();
    }
  }

  private tick(dt: number, nowMs: number): void {
    const state = this.stateMachine.state;

    if (state === 'HANGAR' || state === 'LANDSCAPE_SELECT') {
      if (this.activeAircraftVisual) {
        this.activeAircraftVisual.updateHangar(dt);
      }
      this.cameraController.updateHangar(this.renderer.camera, dt);
      const metrics = this.renderer.render();
      this.powerManager.recordFrame(nowMs, metrics.drawCalls, metrics.triangles);
      return;
    }

    if (state === 'FLYING' && this.activeWorld && this.flightState && this.activeAircraftVisual) {
      const config = this.getAircraftConfig();
      this.accumulator += dt;
      let steps = 0;
      const maxSteps = 3;

      while (this.accumulator >= FIXED_DT && steps < maxSteps && this.stateMachine.state === 'FLYING') {
        this.accumulator -= FIXED_DT;
        steps++;
        this.snapshotPrevPose();
        this.stepPhysics(config, FIXED_DT);
      }
      if (steps >= maxSteps && this.accumulator > FIXED_DT) {
        this.accumulator = FIXED_DT;
      }

      if (this.stateMachine.state === 'FLYING') {
        const alpha = Math.max(0, Math.min(1, this.accumulator / FIXED_DT));
        const renderState = this.computeRenderFlightState(alpha);
        const surfaceY = this.activeWorld.query.getSurfaceHeight(
          renderState.position.x,
          renderState.position.z,
        );
        renderState.agl = Math.max(0, renderState.position.y - surfaceY);
        renderState.skimming = renderState.agl <= 25;

        this.syncAircraftTransform(dt, renderState);
        this.syncShadowAnchor(renderState);
        this.activeWorld.update(
          dt,
          renderState,
          this.renderer.scene.fog instanceof THREE.Fog ? this.renderer.scene.fog : null,
        );
        this.updateEntities(dt);
        this.cameraController.updateFlight(
          this.renderer.camera,
          this.settings.cameraMode,
          renderState,
          config,
          this.activeAircraftVisual,
          surfaceY,
          dt,
        );
        this.updateAudio(config);
        this.updateHUD();
      } else {
        this.snapshotPrevPose();
        this.syncAircraftTransform(0, this.flightState);
      }

      const metrics = this.renderer.render();
      this.powerManager.recordFrame(nowMs, metrics.drawCalls, metrics.triangles);
      return;
    }

    if (state === 'ARRIVED' && this.activeWorld && this.flightState && this.activeAircraftVisual) {
      const surfaceY = this.activeWorld.query.getSurfaceHeight(
        this.flightState.position.x,
        this.flightState.position.z,
      );
      this.activeWorld.update(
        dt,
        this.flightState,
        this.renderer.scene.fog instanceof THREE.Fog ? this.renderer.scene.fog : null,
      );
      this.syncShadowAnchor();
      this.updateEntities(dt);
      this.cameraController.updateOrbit(
        this.renderer.camera,
        this.flightState,
        this.activeAircraftVisual,
        surfaceY,
        dt,
      );
      const metrics = this.renderer.render();
      this.powerManager.recordFrame(nowMs, metrics.drawCalls, metrics.triangles);
      return;
    }

    if (state === 'CRASHED') {
      if (this.cameraController.isShaking()) {
        this.cameraController.stepCrashShakeOnly(this.renderer.camera, dt);
        const metrics = this.renderer.render();
        this.powerManager.recordFrame(nowMs, metrics.drawCalls, metrics.triangles);
      } else if (this.needsIdleRender) {
        this.needsIdleRender = false;
        const metrics = this.renderer.render();
        this.powerManager.recordFrame(nowMs, metrics.drawCalls, metrics.triangles);
      }
      return;
    }

    if (state === 'PAUSED' && this.needsIdleRender) {
      this.needsIdleRender = false;
      const metrics = this.renderer.render();
      this.powerManager.recordFrame(nowMs, metrics.drawCalls, metrics.triangles);
    }
  }

  private stepPhysics(config: AircraftConfig, dt: number): void {
    if (!this.activeWorld || !this.flightState) return;

    this.inputManager.sampleFlightInput(this.settings.invertPitch, this.scratchInput);
    this.aircraftFactory.flightModel.step(
      this.flightState,
      this.scratchInput,
      config,
      dt,
      this.activeWorld.corridorHalfWidth,
    );

    const surfaceY = this.activeWorld.query.getSurfaceHeight(
      this.flightState.position.x,
      this.flightState.position.z,
    );
    this.flightState.agl = Math.max(0, this.flightState.position.y - surfaceY);
    this.flightState.skimming = this.flightState.agl <= 25;

    this.elapsedSec += dt;
    this.distanceFlownM += this.flightState.speed * dt;

    const collision = this.activeWorld.query.queryCollision(
      this.flightState.position,
      config.collisionRadius,
    );
    if (collision.hit) {
      this.triggerCrash(collision.surface);
      return;
    }

    if (this.flightState.agl > 0) {
      this.lowestCleanSkimM = Math.min(this.lowestCleanSkimM, this.flightState.agl);
    }

    if (this.flightState.agl > 2.0) {
      this.rewindBuffer.push(
        this.flightState,
        this.elapsedSec,
        this.lowestCleanSkimM,
        this.distanceFlownM,
      );
    }

    if (this.activeWorld.query.isInsideBeacon(this.flightState.position)) {
      this.triggerArrival();
    }
  }

  private triggerCrash(reason: SurfaceType): void {
    if (this.stateMachine.state !== 'FLYING') return;
    this.lastCrashReason = reason;
    this.stateMachine.dispatch({ type: 'CRASH', reason });
    this.inputManager.resetKeys();
    this.cancelOrbitDrag();
    // Silence flight engine/wind layers while keeping AudioContext active so crash thud plays cleanly
    this.scratchAudioParams.speedNorm = 0;
    this.scratchAudioParams.throttle = 0;
    this.scratchAudioParams.afterburner = false;
    this.scratchAudioParams.agl = 100;
    this.scratchAudioParams.surface = reason;
    this.scratchAudioParams.bankAbsRad = 0;
    this.audioEngine.updateFlight(this.scratchAudioParams);
    this.audioEngine.playCrashThud();
    this.cameraController.triggerShake(0.35, 1.2);
    this.needsIdleRender = true;
    this.syncUIState();
  }

  private triggerArrival(): void {
    if (this.stateMachine.state !== 'FLYING' || !this.flightState) return;
    this.stateMachine.dispatch({ type: 'ARRIVE' });
    this.inputManager.resetKeys();
    this.cancelOrbitDrag();
    // Soften engine layer while keeping AudioContext active so arrival chime rings out cleanly
    this.scratchAudioParams.speedNorm = 0.2;
    this.scratchAudioParams.throttle = 0.1;
    this.scratchAudioParams.afterburner = false;
    this.scratchAudioParams.agl = 100;
    this.scratchAudioParams.bankAbsRad = 0;
    this.audioEngine.updateFlight(this.scratchAudioParams);
    this.audioEngine.playArrivalChime();
    this.cameraController.resetOrbit(this.flightState.yaw);
    this.syncUIState();
  }

  private resetLegState(): void {
    if (!this.activeWorld) return;
    const config = this.getAircraftConfig();
    this.flightState = this.aircraftFactory.flightModel.createInitialState(
      this.activeWorld.spawn.position,
      this.activeWorld.spawn.yaw,
      config,
    );
    const surfaceY = this.activeWorld.query.getSurfaceHeight(
      this.flightState.position.x,
      this.flightState.position.z,
    );
    this.flightState.agl = Math.max(0, this.flightState.position.y - surfaceY);
    this.flightState.skimming = this.flightState.agl <= 25;

    this.elapsedSec = 0;
    this.lowestCleanSkimM = this.flightState.agl;
    this.distanceFlownM = 0;
    this.rewindsUsed = 0;
    this.accumulator = 0;
    this.lastFrameMs = -1;

    this.rewindBuffer.clear();
    this.rewindBuffer.push(
      this.flightState,
      this.elapsedSec,
      this.lowestCleanSkimM,
      this.distanceFlownM,
    );

    this.snapshotPrevPose();
    this.cameraController.resetFreeOrbit(true);
    this.syncAircraftTransform(0, this.flightState);
    this.syncShadowAnchor(this.flightState);
    this.cameraController.snapToChase(
      this.renderer.camera,
      this.flightState,
      config,
      surfaceY,
    );
  }

  private cancelOrbitDrag(): void {
    if (this.inputManager instanceof InputManager) {
      this.inputManager.cancelOrbitDrag();
    }
  }

  private snapshotPrevPose(): void {
    if (!this.flightState) return;
    this.prevPosition.x = this.flightState.position.x;
    this.prevPosition.y = this.flightState.position.y;
    this.prevPosition.z = this.flightState.position.z;
    this.prevQuaternion.x = this.flightState.quaternion.x;
    this.prevQuaternion.y = this.flightState.quaternion.y;
    this.prevQuaternion.z = this.flightState.quaternion.z;
    this.prevQuaternion.w = this.flightState.quaternion.w;
  }

  private computeRenderFlightState(alpha: number): FlightState {
    const curr = this.flightState!;
    const t = Math.max(0, Math.min(1, alpha));
    const out = this.renderFlightState;

    out.position.x = this.prevPosition.x + (curr.position.x - this.prevPosition.x) * t;
    out.position.y = this.prevPosition.y + (curr.position.y - this.prevPosition.y) * t;
    out.position.z = this.prevPosition.z + (curr.position.z - this.prevPosition.z) * t;

    this.scratchPrevQuat.set(
      this.prevQuaternion.x,
      this.prevQuaternion.y,
      this.prevQuaternion.z,
      this.prevQuaternion.w,
    );
    if (this.scratchPrevQuat.lengthSq() > 1e-8) {
      this.scratchPrevQuat.normalize();
    } else {
      this.scratchPrevQuat.identity();
    }

    this.scratchCurrQuat.set(
      curr.quaternion.x,
      curr.quaternion.y,
      curr.quaternion.z,
      curr.quaternion.w,
    );
    if (this.scratchCurrQuat.lengthSq() > 1e-8) {
      this.scratchCurrQuat.normalize();
    } else {
      this.scratchCurrQuat.identity();
    }

    this.scratchRenderQuat.slerpQuaternions(this.scratchPrevQuat, this.scratchCurrQuat, t);
    out.quaternion.x = this.scratchRenderQuat.x;
    out.quaternion.y = this.scratchRenderQuat.y;
    out.quaternion.z = this.scratchRenderQuat.z;
    out.quaternion.w = this.scratchRenderQuat.w;

    out.velocity.x = curr.velocity.x;
    out.velocity.y = curr.velocity.y;
    out.velocity.z = curr.velocity.z;
    out.yaw = curr.yaw;
    out.pitch = curr.pitch;
    out.roll = curr.roll;
    out.speed = curr.speed;
    out.throttle = curr.throttle;
    out.afterburner = curr.afterburner;
    out.agl = curr.agl;
    out.skimming = curr.skimming;
    return out;
  }

  private syncAircraftTransform(dt: number, state: Readonly<FlightState> = this.flightState!): void {
    if (!this.activeAircraftVisual || !state) return;
    this.activeAircraftVisual.root.position.set(
      state.position.x,
      state.position.y,
      state.position.z,
    );
    this.activeAircraftVisual.root.quaternion.set(
      state.quaternion.x,
      state.quaternion.y,
      state.quaternion.z,
      state.quaternion.w,
    );
    this.activeAircraftVisual.update(
      dt,
      state,
      this.settings.cameraMode === 'cockpit',
    );
  }

  private syncShadowAnchor(state: Readonly<FlightState> | null = this.flightState): void {
    if (!this.activeWorld || !state) return;
    const q = state.quaternion;
    this.scratchQuat.set(q.x, q.y, q.z, q.w);
    if (this.scratchQuat.lengthSq() > 1e-8) {
      this.scratchQuat.normalize();
    } else {
      this.scratchQuat.identity();
    }
    this.scratchForward.set(0, 0, -1).applyQuaternion(this.scratchQuat);
    this.renderer.updateShadowAnchor(
      state.position,
      this.scratchForward,
      this.activeWorld.atmosphere.sunDirection,
    );
  }

  private updateEntities(dt: number): void {
    if (!this.activeWorld || !this.flightState) return;
    const ctx = this.entityCtxScratch;
    ctx.dt = dt;
    ctx.elapsedSec = this.elapsedSec;
    ctx.flightState = this.flightState;
    ctx.worldQuery = this.activeWorld.query;
    ctx.densityScale = this.powerManager.getProfile().densityScale;
    this.entityManager.update(ctx as EntityUpdateContext);
  }

  private updateAudio(config: AircraftConfig): void {
    if (!this.flightState || !this.activeWorld) return;
    this.scratchAudioParams.speedNorm =
      config.cruiseSpeed > 0 ? this.flightState.speed / config.cruiseSpeed : 0;
    this.scratchAudioParams.throttle = this.flightState.throttle;
    this.scratchAudioParams.afterburner = this.flightState.afterburner;
    this.scratchAudioParams.agl = this.flightState.agl;
    this.scratchAudioParams.surface = this.activeWorld.query.getSurfaceType(
      this.flightState.position.x,
      this.flightState.position.z,
    );
    this.scratchAudioParams.bankAbsRad = Math.abs(this.flightState.roll);
    this.audioEngine.updateFlight(this.scratchAudioParams);
  }

  private updateHUD(): void {
    if (!this.flightState || !this.activeWorld) return;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (now - this.lastFpsSampleMs >= 250) {
      this.lastFpsSampleMs = now;
      this.cachedHudFps = this.getPowerStats().measuredFps;
    }
    const headingDeg = (((-this.flightState.yaw * 180) / Math.PI) % 360 + 360) % 360;

    this.scratchHud.aircraftId = this.selectedAircraftId;
    this.scratchHud.biomeId = this.selectedBiomeId;
    this.scratchHud.airspeedKmh = this.flightState.speed * 3.6;
    this.scratchHud.altitudeM = this.flightState.agl;
    this.scratchHud.headingDeg = headingDeg;
    this.scratchHud.beaconBearingDeg = this.activeWorld.query.getBearingToBeaconDeg(
      this.flightState.position,
    );
    this.scratchHud.beaconDistanceM = this.activeWorld.query.getDistanceToBeacon(
      this.flightState.position,
    );
    this.scratchHud.pitchRad = this.flightState.pitch;
    this.scratchHud.rollRad = this.flightState.roll;
    this.scratchHud.throttle = this.flightState.throttle;
    this.scratchHud.afterburner = this.flightState.afterburner;
    this.scratchHud.lowAltWarning = this.flightState.agl < 25;
    this.scratchHud.skimming = this.flightState.skimming;
    this.scratchHud.corridorWarning =
      Math.abs(this.flightState.position.x) > this.activeWorld.corridorHalfWidth - 150;
    this.scratchHud.cameraMode = this.settings.cameraMode;
    this.scratchHud.powerMode = this.settings.powerMode;
    this.scratchHud.muted = this.settings.muted;
    this.scratchHud.fps = this.cachedHudFps;

    this.uiController.updateHUD(this.scratchHud);
  }

  private handleDiscreteAction(action: DiscreteAction): void {
    const state = this.stateMachine.state;
    switch (action) {
      case 'toggleCamera':
        if (state === 'FLYING') {
          this.toggleCamera();
        }
        break;
      case 'toggleMute':
        this.toggleMute();
        break;
      case 'togglePause':
        if (state === 'FLYING') {
          this.pauseFlight();
        } else if (state === 'PAUSED') {
          this.resumeFlight();
        }
        break;
      case 'restart':
        if (state === 'FLYING' || state === 'PAUSED' || state === 'CRASHED' || state === 'ARRIVED') {
          this.restartLeg();
        }
        break;
      case 'rewind':
        if (state === 'CRASHED') {
          this.rewindFlight();
        }
        break;
    }
  }

  private handleVisibilityChange(hidden: boolean): void {
    if (hidden) {
      this.suspended = true;
      this.stopLoop();
      this.audioEngine.setPaused(true);
      this.inputManager.resetKeys();
      this.cancelOrbitDrag();
      if (this.stateMachine.state === 'FLYING') {
        this.stateMachine.dispatch({ type: 'PAUSE' });
        this.syncUIState();
      }
    } else {
      this.suspended = false;
      this.lastFrameMs = -1;
      this.accumulator = 0;
      if (this.isIdleRenderState()) {
        this.renderOnceIfAllowed();
      } else {
        this.ensureLoopRunning();
      }
    }
  }

  private loadHangarVisual(id: AircraftId): void {
    if (!this.activeAircraftVisual || this.activeAircraftVisual.id !== id) {
      this.replaceAircraftVisual(id);
    }
    if (this.activeAircraftVisual) {
      this.activeAircraftVisual.root.position.set(0, 0.8, 0);
      this.activeAircraftVisual.root.quaternion.identity();
      this.activeAircraftVisual.cockpitFrame.visible = false;
    }
  }

  private replaceAircraftVisual(id: AircraftId): void {
    if (this.activeAircraftVisual) {
      this.renderer.scene.remove(this.activeAircraftVisual.root);
      this.activeAircraftVisual.dispose();
    }
    this.activeAircraftVisual = this.aircraftFactory.createVisual(id);
    this.activeAircraftVisual.cockpitFrame.visible = false;
    this.renderer.scene.add(this.activeAircraftVisual.root);
    this.renderer.refineTextures?.(this.activeAircraftVisual.root);
  }

  private teardownWorld(): void {
    this.entityManager.clear();
    if (this.activeWorld) {
      this.renderer.scene.remove(this.activeWorld.root);
      this.activeWorld.dispose();
      this.activeWorld = null;
    }
    this.rewindBuffer.clear();
  }

  private syncUIState(): void {
    const state = this.stateMachine.state;
    const selection = {
      aircraftId: this.selectedAircraftId,
      biomeId: this.selectedBiomeId,
    };

    if (state === 'CRASHED') {
      this.uiController.setState(state, selection, { crashReason: this.lastCrashReason });
    } else if (state === 'ARRIVED') {
      const summary: FlightSummary = {
        aircraftId: this.selectedAircraftId,
        biomeId: this.selectedBiomeId,
        durationSec: this.elapsedSec,
        lowestCleanSkimM: Number.isFinite(this.lowestCleanSkimM)
          ? this.lowestCleanSkimM
          : (this.flightState?.agl ?? 0),
        distanceFlownM: this.distanceFlownM,
        rewindsUsed: this.rewindsUsed,
      };
      this.uiController.setState(state, selection, { summary });
    } else {
      this.uiController.setState(state, selection);
    }
  }

  private getAircraftConfig(): AircraftConfig {
    return this.aircraftFactory.configs[this.selectedAircraftId];
  }

  private isIdleRenderState(): boolean {
    const s = this.stateMachine.state;
    return s === 'PAUSED' || (s === 'CRASHED' && !this.cameraController.isShaking());
  }

  private shouldParkLoop(): boolean {
    return this.isIdleRenderState() && !this.needsIdleRender;
  }

  private renderOnceIfAllowed(): void {
    if (this.disposed || this.suspended) return;
    this.needsIdleRender = false;
    const metrics = this.renderer.render();
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.powerManager.recordFrame(now, metrics.drawCalls, metrics.triangles);
  }

  private ensureLoopRunning(): void {
    if (this.disposed || this.suspended || this.rafId !== null) return;
    if (typeof requestAnimationFrame === 'undefined') return;
    this.lastFrameMs = -1;
    this.scheduleNextFrame();
  }

  private scheduleNextFrame(): void {
    if (typeof requestAnimationFrame === 'undefined') return;
    this.rafId = requestAnimationFrame(this.handleRaf);
  }

  private stopLoop(): void {
    if (this.rafId !== null && typeof cancelAnimationFrame !== 'undefined') {
      cancelAnimationFrame(this.rafId);
    }
    this.rafId = null;
  }

  private createDebugAPI(): CoreDebugAPI {
    return {
      getState: () => this.getState(),
      getSelection: () => this.getSelection(),
      getFlightState: () => this.getFlightState(),
      getPowerStats: () => this.getPowerStats(),
      getSettings: () => this.getSettings(),
      teleportToBeacon: () => this.teleportToBeacon(),
      teleportToCrash: () => this.teleportToCrash(),
      setPowerMode: (mode) => this.setPowerMode(mode),
      setCameraMode: (mode) => this.setCameraMode(mode),
      getCameraUp: () => ({
        x: this.renderer.camera.up.x,
        y: this.renderer.camera.up.y,
        z: this.renderer.camera.up.z,
      }),
      getCameraOrbit: () => this.getCameraOrbit(),
      setCameraOrbit: (yaw, pitch, zoom, immediate) =>
        this.setCameraOrbit(yaw, pitch, zoom, immediate),
      resetCameraOrbit: (immediate) => this.resetCameraOrbit(immediate),
    };
  }
}
