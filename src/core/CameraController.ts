import * as THREE from 'three';
import type { AircraftConfig, AircraftVisual, CameraMode, FlightState } from '../contracts';

const WORLD_UP = new THREE.Vector3(0, 1, 0);

export class CameraController {
  private readonly currentPos = new THREE.Vector3(0, 4.2, 15);
  private readonly currentLookAt = new THREE.Vector3(0, 0.5, 0);
  private readonly desiredPos = new THREE.Vector3();
  private readonly desiredLookAt = new THREE.Vector3();
  private readonly scratchOffset = new THREE.Vector3();
  private readonly scratchForward = new THREE.Vector3();
  private readonly scratchEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly scratchQuat = new THREE.Quaternion();
  private readonly cockpitPos = new THREE.Vector3();
  private readonly cockpitQuat = new THREE.Quaternion();

  private smoothedBank = 0;
  private smoothedFov = 58;
  private orbitAngle = 0;
  private hangarAngle = 0.55;

  private shakeRemainingSec = 0;
  private shakeDurationSec = 0.35;
  private shakeAmplitude = 0;
  private shakeElapsedSec = 0;

  public triggerShake(durationSec = 0.35, amplitude = 1.2): void {
    this.shakeDurationSec = Math.max(0.05, durationSec);
    this.shakeRemainingSec = this.shakeDurationSec;
    this.shakeAmplitude = amplitude;
    this.shakeElapsedSec = 0;
  }

  public isShaking(): boolean {
    return this.shakeRemainingSec > 0;
  }

  public clearShake(): void {
    this.shakeRemainingSec = 0;
  }

  public resetOrbit(initialYaw = 0): void {
    this.orbitAngle = initialYaw + 0.5;
  }

  public snapToChase(
    camera: THREE.PerspectiveCamera,
    state: Readonly<FlightState>,
    config: AircraftConfig,
    surfaceHeight: number,
  ): void {
    this.computeChaseTargets(state, config, surfaceHeight);
    this.currentPos.copy(this.desiredPos);
    this.currentLookAt.copy(this.desiredLookAt);
    this.smoothedBank = -0.35 * state.roll;
    this.smoothedFov = config.baseFov;

    camera.position.copy(this.currentPos);
    camera.up.copy(WORLD_UP);
    camera.lookAt(this.currentLookAt);
    camera.rotateZ(this.smoothedBank);
    this.applyFov(camera, this.smoothedFov);
  }

  public updateHangar(camera: THREE.PerspectiveCamera, dt: number): void {
    this.hangarAngle += 0.22 * dt;
    camera.position.set(
      Math.sin(this.hangarAngle) * 15,
      4.2,
      Math.cos(this.hangarAngle) * 15,
    );
    camera.up.copy(WORLD_UP);
    camera.lookAt(0, 0.5, 0);
    this.applyFov(camera, 48);
  }

  public updateFlight(
    camera: THREE.PerspectiveCamera,
    mode: CameraMode,
    state: Readonly<FlightState>,
    config: AircraftConfig,
    visual: AircraftVisual,
    surfaceHeight: number,
    dt: number,
  ): void {
    const isCockpit = mode === 'cockpit';
    visual.cockpitFrame.visible = isCockpit;

    if (isCockpit) {
      visual.root.updateMatrixWorld(true);
      visual.cockpitAnchor.getWorldPosition(this.cockpitPos);
      visual.cockpitAnchor.getWorldQuaternion(this.cockpitQuat);
      camera.position.copy(this.cockpitPos);
      camera.quaternion.copy(this.cockpitQuat);
      this.applyFov(camera, config.cockpitFov);
    } else {
      this.computeChaseTargets(state, config, surfaceHeight);

      const posAlpha = 1 - Math.exp(-6.5 * dt);
      const lookAlpha = 1 - Math.exp(-9.0 * dt);
      const bankAlpha = 1 - Math.exp(-4.5 * dt);

      this.currentPos.lerp(this.desiredPos, posAlpha);
      if (this.currentPos.y < surfaceHeight + 2.5) {
        this.currentPos.y = surfaceHeight + 2.5;
      }
      this.currentLookAt.lerp(this.desiredLookAt, lookAlpha);
      this.smoothedBank += (-0.35 * state.roll - this.smoothedBank) * bankAlpha;

      camera.position.copy(this.currentPos);
      camera.up.copy(WORLD_UP);
      camera.lookAt(this.currentLookAt);
      camera.rotateZ(this.smoothedBank);

      const speedSpan = Math.max(1, config.afterburnerSpeed - config.cruiseSpeed);
      const speedNorm = Math.max(0, Math.min(1, (state.speed - config.cruiseSpeed) / speedSpan));
      const boostFactor = state.afterburner ? 1.0 : Math.max(speedNorm, state.throttle * 0.35);
      const targetFov = config.baseFov + (config.boostFov - config.baseFov) * boostFactor;
      const fovAlpha = 1 - Math.exp(-4.0 * dt);
      this.smoothedFov += (targetFov - this.smoothedFov) * fovAlpha;
      this.applyFov(camera, this.smoothedFov);
    }

    this.applyShake(camera, dt);
  }

  public updateOrbit(
    camera: THREE.PerspectiveCamera,
    state: Readonly<FlightState>,
    visual: AircraftVisual,
    surfaceHeight: number,
    dt: number,
  ): void {
    visual.cockpitFrame.visible = false;
    this.orbitAngle += 0.28 * dt;
    const camX = state.position.x + Math.sin(this.orbitAngle) * 30;
    const camY = Math.max(surfaceHeight + 6, state.position.y + 10);
    const camZ = state.position.z + Math.cos(this.orbitAngle) * 30;

    camera.position.set(camX, camY, camZ);
    camera.up.copy(WORLD_UP);
    camera.lookAt(state.position.x, state.position.y, state.position.z);
    this.applyFov(camera, 56);
  }

  public stepCrashShakeOnly(camera: THREE.PerspectiveCamera, dt: number): void {
    if (this.shakeRemainingSec <= 0) return;
    // Restore base chase position before applying decayed shake offset
    camera.position.copy(this.currentPos);
    camera.up.copy(WORLD_UP);
    camera.lookAt(this.currentLookAt);
    camera.rotateZ(this.smoothedBank);
    this.applyShake(camera, dt);
  }

  private computeChaseTargets(
    state: Readonly<FlightState>,
    config: AircraftConfig,
    surfaceHeight: number,
  ): void {
    const cosP = Math.cos(state.pitch);
    this.scratchForward.set(
      -Math.sin(state.yaw) * cosP,
      Math.sin(state.pitch),
      -Math.cos(state.yaw) * cosP,
    );

    this.scratchEuler.set(state.pitch * 0.45, state.yaw, 0, 'YXZ');
    this.scratchQuat.setFromEuler(this.scratchEuler);
    this.scratchOffset
      .set(config.chaseOffset.x, config.chaseOffset.y, config.chaseOffset.z)
      .applyQuaternion(this.scratchQuat);

    this.desiredPos.set(
      state.position.x + this.scratchOffset.x,
      Math.max(surfaceHeight + 2.5, state.position.y + this.scratchOffset.y),
      state.position.z + this.scratchOffset.z,
    );

    this.desiredLookAt.set(
      state.position.x + this.scratchForward.x * config.chaseLookAhead,
      state.position.y + this.scratchForward.y * config.chaseLookAhead + 1.0,
      state.position.z + this.scratchForward.z * config.chaseLookAhead,
    );
  }

  private applyShake(camera: THREE.PerspectiveCamera, dt: number): void {
    if (this.shakeRemainingSec <= 0) return;
    this.shakeElapsedSec += dt;
    this.shakeRemainingSec = Math.max(0, this.shakeRemainingSec - dt);
    const decay = this.shakeRemainingSec / this.shakeDurationSec;
    const amp = this.shakeAmplitude * decay;
    const t = this.shakeElapsedSec * 55;
    camera.position.x += Math.sin(t * 1.13) * amp;
    camera.position.y += Math.cos(t * 1.47) * amp * 0.75;
    camera.position.z += Math.sin(t * 0.89) * amp * 0.5;
  }

  private applyFov(camera: THREE.PerspectiveCamera, fov: number): void {
    if (Math.abs(camera.fov - fov) > 0.01) {
      camera.fov = fov;
      camera.updateProjectionMatrix();
    }
  }
}
