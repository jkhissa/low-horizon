import * as THREE from 'three';
import type { AircraftConfig, AircraftVisual, CameraMode, FlightState, Vec3 } from '../contracts';

const WORLD_UP = new THREE.Vector3(0, 1, 0);

/** External views: 1.0 m near plane keeps 24-bit depth crisp out to the 9500 m far plane. */
export const CAMERA_NEAR_EXTERNAL = 1.0;
/** Cockpit view: canopy/dash geometry sits within ~0.3 m of the eye, so pull the near plane in. */
export const CAMERA_NEAR_COCKPIT = 0.1;

/** Mid-flight free-orbit camera bounds (yaw is unclamped 360°). */
export const ORBIT_PITCH_MIN_RAD = (-35 * Math.PI) / 180;
export const ORBIT_PITCH_MAX_RAD = (65 * Math.PI) / 180;
export const ORBIT_ZOOM_MIN = 0.65;
export const ORBIT_ZOOM_MAX = 1.8;

export interface FreeOrbitState {
  yaw: number;
  pitch: number;
  zoom: number;
  targetYaw: number;
  targetPitch: number;
  targetZoom: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function wrapAngleRad(rad: number): number {
  const twoPi = Math.PI * 2;
  let wrapped = ((rad + Math.PI) % twoPi + twoPi) % twoPi - Math.PI;
  if (wrapped < -Math.PI) wrapped += twoPi;
  return wrapped;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

export class CameraController {
  private readonly currentPos = new THREE.Vector3(0, 4.2, 15);
  private readonly currentLookAt = new THREE.Vector3(0, 0.5, 0);
  private readonly currentUp = new THREE.Vector3(0, 1, 0);
  private readonly smoothedFwd = new THREE.Vector3(0, 0, -1);

  private readonly desiredPos = new THREE.Vector3();
  private readonly desiredLookAt = new THREE.Vector3();
  private readonly desiredUp = new THREE.Vector3(0, 1, 0);

  // Zero-GC scratch objects
  private readonly scratchQuat = new THREE.Quaternion();
  private readonly scratchFwd = new THREE.Vector3();
  private readonly scratchAcUp = new THREE.Vector3();
  private readonly scratchRight = new THREE.Vector3();
  private readonly scratchChaseFwd = new THREE.Vector3();
  private readonly scratchHorizUp = new THREE.Vector3();
  private readonly scratchRollUp = new THREE.Vector3();
  private readonly cockpitPos = new THREE.Vector3();
  private readonly cockpitQuat = new THREE.Quaternion();

  private smoothedFov = 58;
  private orbitAngle = 0;
  private hangarAngle = 0.55;

  // Mid-flight free-orbit camera offsets (relative to tail chase view)
  private orbitYawTarget = 0;
  private orbitYawCurrent = 0;
  private orbitPitchTarget = 0;
  private orbitPitchCurrent = 0;
  private orbitZoomTarget = 1.0;
  private orbitZoomCurrent = 1.0;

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

  /** Incrementally pan the mid-flight free-orbit camera (yaw unclamped 360°, pitch clamped -35°..+65°). */
  public addFreeOrbitDelta(deltaYawRad: number, deltaPitchRad: number): void {
    this.orbitYawTarget += deltaYawRad;
    this.orbitPitchTarget = clamp(
      this.orbitPitchTarget + deltaPitchRad,
      ORBIT_PITCH_MIN_RAD,
      ORBIT_PITCH_MAX_RAD,
    );
  }

  /** Adjust mid-flight chase zoom multiplier smoothly (clamped 0.65×..1.8×). */
  public addFreeOrbitZoomWheel(deltaY: number): void {
    const scale = Math.exp(deltaY * 0.0012);
    this.orbitZoomTarget = clamp(this.orbitZoomTarget * scale, ORBIT_ZOOM_MIN, ORBIT_ZOOM_MAX);
  }

  /** Set free-orbit angles and optional zoom directly (clamps pitch & zoom; yaw unclamped). */
  public setFreeOrbit(
    yawRad: number,
    pitchRad: number,
    zoom?: number,
    immediate = false,
  ): void {
    this.orbitYawTarget = yawRad;
    this.orbitPitchTarget = clamp(pitchRad, ORBIT_PITCH_MIN_RAD, ORBIT_PITCH_MAX_RAD);
    if (typeof zoom === 'number' && Number.isFinite(zoom)) {
      this.orbitZoomTarget = clamp(zoom, ORBIT_ZOOM_MIN, ORBIT_ZOOM_MAX);
    }
    if (immediate) {
      this.orbitYawCurrent = this.orbitYawTarget;
      this.orbitPitchCurrent = this.orbitPitchTarget;
      this.orbitZoomCurrent = this.orbitZoomTarget;
    }
  }

  /**
   * Recenters mid-flight free-orbit camera back behind the tail.
   * When `immediate` is false, wraps current yaw into [-π, π] so recentering takes the shortest smooth arc.
   */
  public resetFreeOrbit(immediate = false): void {
    this.orbitYawTarget = 0;
    this.orbitPitchTarget = 0;
    this.orbitZoomTarget = 1.0;
    if (immediate) {
      this.orbitYawCurrent = 0;
      this.orbitPitchCurrent = 0;
      this.orbitZoomCurrent = 1.0;
    } else {
      this.orbitYawCurrent = wrapAngleRad(this.orbitYawCurrent);
    }
  }

  public getFreeOrbit(): FreeOrbitState {
    return {
      yaw: this.orbitYawCurrent,
      pitch: this.orbitPitchCurrent,
      zoom: this.orbitZoomCurrent,
      targetYaw: this.orbitYawTarget,
      targetPitch: this.orbitPitchTarget,
      targetZoom: this.orbitZoomTarget,
    };
  }

  public getCurrentUp(out: Vec3 = { x: 0, y: 1, z: 0 }): Vec3 {
    out.x = this.currentUp.x;
    out.y = this.currentUp.y;
    out.z = this.currentUp.z;
    return out;
  }

  public snapToChase(
    camera: THREE.PerspectiveCamera,
    state: Readonly<FlightState>,
    config: AircraftConfig,
    surfaceHeight: number,
  ): void {
    this.computeDesiredUp(state);
    this.currentUp.copy(this.desiredUp).normalize();
    this.smoothedFwd.copy(this.scratchFwd).normalize();
    this.computeChaseTargets(state, config, surfaceHeight);
    this.currentPos.copy(this.desiredPos);
    this.currentLookAt.copy(this.desiredLookAt);
    this.smoothedFov = config.baseFov;

    camera.position.copy(this.currentPos);
    camera.up.copy(this.currentUp);
    camera.lookAt(this.currentLookAt);
    this.applyNear(camera, CAMERA_NEAR_EXTERNAL);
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
    this.applyNear(camera, CAMERA_NEAR_EXTERNAL);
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
      camera.up.copy(WORLD_UP).applyQuaternion(this.cockpitQuat);
      this.applyNear(camera, CAMERA_NEAR_COCKPIT);
      this.applyFov(camera, config.cockpitFov);
    } else {
      this.applyNear(camera, CAMERA_NEAR_EXTERNAL);
      this.computeDesiredUp(state);

      if (dt > 0) {
        const upAlpha = 1 - Math.exp(-6.5 * dt);
        this.currentUp.lerp(this.desiredUp, upAlpha);
        if (this.currentUp.lengthSq() > 1e-8) {
          this.currentUp.normalize();
        } else {
          this.currentUp.copy(WORLD_UP);
        }

        const fwdAlpha = 1 - Math.exp(-9.0 * dt);
        this.smoothedFwd.lerp(this.scratchFwd, fwdAlpha);
        if (this.smoothedFwd.lengthSq() > 1e-8) {
          this.smoothedFwd.normalize();
        } else {
          this.smoothedFwd.copy(this.scratchFwd);
        }

        const orbitAlpha = 1 - Math.exp(-12.0 * dt);
        this.orbitYawCurrent += (this.orbitYawTarget - this.orbitYawCurrent) * orbitAlpha;
        this.orbitPitchCurrent += (this.orbitPitchTarget - this.orbitPitchCurrent) * orbitAlpha;
        this.orbitZoomCurrent += (this.orbitZoomTarget - this.orbitZoomCurrent) * orbitAlpha;
      }

      // Compute aircraft-relative chase/orbit offset using smoothly damped basis & orbit state.
      // Anchoring directly on interpolated `state.position` eliminates world-space lag jitter
      // at high speeds and keeps frontal 180° orbit views cleanly ahead of the nose.
      this.computeChaseTargets(state, config, surfaceHeight);
      this.currentPos.copy(this.desiredPos);
      this.currentLookAt.copy(this.desiredLookAt);

      camera.position.copy(this.currentPos);
      camera.up.copy(this.currentUp);
      camera.lookAt(this.currentLookAt);

      const speedSpan = Math.max(1, config.afterburnerSpeed - config.cruiseSpeed);
      const speedNorm = Math.max(0, Math.min(1, (state.speed - config.cruiseSpeed) / speedSpan));
      const boostFactor = state.afterburner ? 1.0 : Math.max(speedNorm, state.throttle * 0.35);
      const targetFov = config.baseFov + (config.boostFov - config.baseFov) * boostFactor;
      if (dt > 0) {
        const fovAlpha = 1 - Math.exp(-4.0 * dt);
        this.smoothedFov += (targetFov - this.smoothedFov) * fovAlpha;
      }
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
    this.applyNear(camera, CAMERA_NEAR_EXTERNAL);
    this.applyFov(camera, 56);
  }

  public stepCrashShakeOnly(camera: THREE.PerspectiveCamera, dt: number): void {
    if (this.shakeRemainingSec <= 0) return;
    // Restore base chase position before applying decayed shake offset
    camera.position.copy(this.currentPos);
    camera.up.copy(this.currentUp);
    camera.lookAt(this.currentLookAt);
    this.applyShake(camera, dt);
  }

  /**
   * C^infinity singularity-free up-vector blender (DESIGN_V2 §3.3):
   * - Extracts aircraft forward & up from authoritative quaternion.
   * - Blends horizUp * 0.72 + acUp * 0.28 so dot(rollUp, horizUp) >= 0.44 > 0
   *   across the entire 0..360° roll range (zero wrap/flip discontinuity).
   * - Smoothly blends toward acUp near vertical loops (|fwd.y| > 0.82).
   */
  private computeDesiredUp(state: Readonly<FlightState>): void {
    const q = state.quaternion;
    this.scratchQuat.set(q.x, q.y, q.z, q.w);
    if (this.scratchQuat.lengthSq() > 1e-8) {
      this.scratchQuat.normalize();
    } else {
      this.scratchQuat.identity();
    }

    this.scratchFwd.set(0, 0, -1).applyQuaternion(this.scratchQuat).normalize();
    this.scratchAcUp.set(0, 1, 0).applyQuaternion(this.scratchQuat).normalize();

    const absFwdY = Math.abs(this.scratchFwd.y);
    if (absFwdY <= 0.96) {
      // Project WORLD_UP perpendicular to fwd: WORLD_UP - fwd * (WORLD_UP · fwd)
      this.scratchHorizUp
        .copy(WORLD_UP)
        .addScaledVector(this.scratchFwd, -this.scratchFwd.y);
      if (this.scratchHorizUp.lengthSq() > 1e-8) {
        this.scratchHorizUp.normalize();
      } else {
        this.scratchHorizUp.copy(this.currentUp);
      }
    } else {
      // Near-vertical flight: project currentUp perpendicular to fwd
      this.scratchHorizUp
        .copy(this.currentUp)
        .addScaledVector(this.scratchFwd, -this.currentUp.dot(this.scratchFwd));
      if (this.scratchHorizUp.lengthSq() > 1e-8) {
        this.scratchHorizUp.normalize();
      } else {
        this.scratchHorizUp.copy(this.scratchAcUp);
      }
    }

    // Anti-flip blended up vector: tilts smoothly +/- ~21 deg on bank, glides calmly through 0 at 180 deg
    this.scratchRollUp
      .copy(this.scratchHorizUp)
      .multiplyScalar(0.72)
      .addScaledVector(this.scratchAcUp, 0.28);
    if (this.scratchRollUp.lengthSq() > 1e-8) {
      this.scratchRollUp.normalize();
    } else {
      this.scratchRollUp.copy(this.scratchHorizUp);
    }

    if (absFwdY > 0.82) {
      const loopBlend = smoothstep(0.82, 0.96, absFwdY);
      this.desiredUp.copy(this.scratchRollUp).lerp(this.scratchAcUp, loopBlend);
      if (this.desiredUp.lengthSq() > 1e-6) {
        this.desiredUp.normalize();
      } else {
        this.desiredUp.copy(this.currentUp);
      }
    } else {
      this.desiredUp.copy(this.scratchRollUp);
    }
  }

  private computeChaseTargets(
    state: Readonly<FlightState>,
    config: AircraftConfig,
    surfaceHeight: number,
  ): void {
    // Build orthonormal chase frame (scratchRight, currentUp, scratchChaseFwd)
    this.scratchRight.crossVectors(this.smoothedFwd, this.currentUp);
    if (this.scratchRight.lengthSq() > 1e-8) {
      this.scratchRight.normalize();
    } else {
      this.scratchRight.set(1, 0, 0);
    }
    this.scratchChaseFwd.crossVectors(this.currentUp, this.scratchRight).normalize();

    const baseDist = Math.hypot(config.chaseOffset.y, config.chaseOffset.z);
    const basePitch = Math.atan2(config.chaseOffset.y, config.chaseOffset.z);
    const elev = clamp(basePitch + this.orbitPitchCurrent, -Math.PI * 0.44, Math.PI * 0.47);
    const dist = baseDist * this.orbitZoomCurrent;

    const horiz = dist * Math.cos(elev);
    const vert = dist * Math.sin(elev);
    const cosYaw = Math.cos(this.orbitYawCurrent);
    const sinYaw = Math.sin(this.orbitYawCurrent);

    this.desiredPos
      .set(state.position.x, state.position.y, state.position.z)
      .addScaledVector(this.scratchChaseFwd, -horiz * cosYaw)
      .addScaledVector(
        this.scratchRight,
        horiz * sinYaw + config.chaseOffset.x * this.orbitZoomCurrent,
      )
      .addScaledVector(this.currentUp, vert);

    if (this.desiredPos.y < surfaceHeight + 2.5) {
      this.desiredPos.y = surfaceHeight + 2.5;
    }

    // In standard chase (orbit ~0), look ahead of the nose for horizon framing;
    // when orbiting around the plane, smoothly focus on the aircraft center.
    const orbitDeflection = Math.hypot(wrapAngleRad(this.orbitYawCurrent), this.orbitPitchCurrent);
    const lookAheadBlend = 1 - smoothstep(0.0, 0.55, orbitDeflection);
    const upOffset = 0.4 + 0.6 * lookAheadBlend;

    this.desiredLookAt
      .set(state.position.x, state.position.y, state.position.z)
      .addScaledVector(this.scratchChaseFwd, config.chaseLookAhead * lookAheadBlend)
      .addScaledVector(this.currentUp, upOffset);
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

  private applyNear(camera: THREE.PerspectiveCamera, near: number): void {
    if (Math.abs(camera.near - near) > 1e-4) {
      camera.near = near;
      camera.updateProjectionMatrix();
    }
  }

  private applyFov(camera: THREE.PerspectiveCamera, fov: number): void {
    if (Math.abs(camera.fov - fov) > 0.01) {
      camera.fov = fov;
      camera.updateProjectionMatrix();
    }
  }
}
