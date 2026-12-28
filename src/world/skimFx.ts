import * as THREE from 'three';
import type { FlightState, SurfaceType, WorldQuery } from '../contracts';

const POOL_SIZE = 40;

const _mat4 = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _scale = new THREE.Vector3();
const _color = new THREE.Color();

function getSkimColorHex(surface: SurfaceType): number {
  switch (surface) {
    case 'water':
      return 0xe2f6ff;
    case 'ice':
    case 'snow':
      return 0xf0f7ff;
    case 'sand':
      return 0xebcb91;
    case 'ground':
    case 'structure':
    default:
      return 0xdccbb0;
  }
}

export interface SkimFxHandle {
  readonly mesh: THREE.InstancedMesh;
  update(dt: number, state: Readonly<FlightState>, query: WorldQuery): void;
  dispose(): void;
}

/**
 * Pooled surface-skim particle system (water spray / snow dust / warm desert dust).
 * Uses 1 draw call (InstancedMesh of 40 low-poly puffs) and zero per-frame allocations.
 */
export function createSkimFx(): SkimFxHandle {
  const geom = new THREE.OctahedronGeometry(1.15, 0);
  const mat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.52,
    depthWrite: false,
  });

  const mesh = new THREE.InstancedMesh(geom, mat, POOL_SIZE);
  mesh.name = 'surface-skim-fx';
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.frustumCulled = false;

  const px = new Float32Array(POOL_SIZE);
  const py = new Float32Array(POOL_SIZE);
  const pz = new Float32Array(POOL_SIZE);
  const vx = new Float32Array(POOL_SIZE);
  const vy = new Float32Array(POOL_SIZE);
  const vz = new Float32Array(POOL_SIZE);
  const life = new Float32Array(POOL_SIZE);
  const maxLife = new Float32Array(POOL_SIZE);
  const baseScale = new Float32Array(POOL_SIZE);

  // Initialize hidden
  _scale.set(0, 0, 0);
  _mat4.compose(_pos.set(0, -1000, 0), _quat, _scale);
  _color.setHex(0xffffff);
  for (let i = 0; i < POOL_SIZE; i++) {
    mesh.setMatrixAt(i, _mat4);
    mesh.setColorAt(i, _color);
    life[i] = 0;
    maxLife[i] = 1;
  }
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;

  let cursor = 0;
  let emitAccum = 0;
  let spreadSign = 1;

  return {
    mesh,
    update(dt: number, state: Readonly<FlightState>, query: WorldQuery): void {
      let dirtyColor = false;

      if (state.skimming && state.agl <= 25 && state.agl >= 0) {
        const intensity = 1 - state.agl / 25;
        const rate = 18 + intensity * 38;
        emitAccum += dt * rate;

        const surfY = query.getSurfaceHeight(state.position.x, state.position.z);
        const surfType = query.getSurfaceType(state.position.x, state.position.z);
        const tintHex = getSkimColorHex(surfType);

        // Right vector perpendicular to heading
        const rightX = Math.cos(state.yaw);
        const rightZ = -Math.sin(state.yaw);

        while (emitAccum >= 1) {
          emitAccum -= 1;
          const i = cursor;
          cursor = (cursor + 1) % POOL_SIZE;
          spreadSign = -spreadSign;

          const lateralOffset = spreadSign * (2.5 + (i % 5) * 0.9);
          px[i] = state.position.x + rightX * lateralOffset;
          py[i] = surfY + 0.9;
          pz[i] = state.position.z + rightZ * lateralOffset;

          const outSpeed = (6 + (i % 4) * 2.2) * spreadSign * (0.6 + intensity * 0.6);
          vx[i] = rightX * outSpeed + state.velocity.x * 0.12;
          vy[i] = 3.2 + intensity * 4.5 + (i % 3) * 0.9;
          vz[i] = rightZ * outSpeed + state.velocity.z * 0.12;

          const ml = 0.55 + (i % 4) * 0.12;
          life[i] = ml;
          maxLife[i] = ml;
          baseScale[i] = 0.9 + intensity * 1.45;

          _color.setHex(tintHex);
          mesh.setColorAt(i, _color);
          dirtyColor = true;
        }
      } else {
        emitAccum = 0;
      }

      let anyActive = false;
      for (let i = 0; i < POOL_SIZE; i++) {
        const rem = life[i]!;
        if (rem > 0) {
          anyActive = true;
          const nextLife = rem - dt;
          life[i] = nextLife;

          if (nextLife <= 0) {
            _pos.set(0, -1000, 0);
            _scale.set(0, 0, 0);
          } else {
            px[i] = px[i]! + vx[i]! * dt;
            py[i] = py[i]! + vy[i]! * dt;
            pz[i] = pz[i]! + vz[i]! * dt;
            vy[i] = vy[i]! - 4.5 * dt;

            const t = 1 - nextLife / maxLife[i]!;
            const s = baseScale[i]! * (0.65 + t * 1.6) * (1 - t);
            _pos.set(px[i]!, py[i]!, pz[i]!);
            _scale.set(s, s * 0.72, s);
          }

          _mat4.compose(_pos, _quat, _scale);
          mesh.setMatrixAt(i, _mat4);
        }
      }

      if (anyActive || dirtyColor) {
        mesh.instanceMatrix.needsUpdate = true;
      }
      if (dirtyColor && mesh.instanceColor) {
        mesh.instanceColor.needsUpdate = true;
      }
    },
    dispose(): void {
      geom.dispose();
      mat.dispose();
    },
  };
}
