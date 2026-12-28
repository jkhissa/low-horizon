import * as THREE from 'three';
import type { EntityUpdateContext, Vec3, WorldEntity } from '../contracts';
import { clamp, SeededRNG } from './prng';
import { composePartMatrix, mergeColoredGeometries } from './instancing';

const _mat4 = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _euler = new THREE.Euler();
const _scale = new THREE.Vector3();

export interface CloudLayerConfig {
  readonly id: string;
  readonly count: number;
  readonly minY: number;
  readonly maxY: number;
  readonly zMin: number;
  readonly zMax: number;
  readonly halfX: number;
  readonly colorHex: number;
  readonly opacity: number;
  readonly driftX: number;
  readonly driftZ: number;
}

/**
 * Drifting high-altitude sunlit painterly clouds (1 draw call InstancedMesh).
 * Multi-puff silhouette with bright sunlit crown & soft warm underside; uses MeshBasicMaterial
 * so undersides never turn dark/muddy against the sky.
 */
export function createCloudLayerEntity(
  config: CloudLayerConfig,
  rng: SeededRNG,
): WorldEntity {
  const cloudGeom = mergeColoredGeometries([
    {
      geometry: new THREE.IcosahedronGeometry(1.0, 2),
      color: 0xffffff,
      matrix: composePartMatrix(0, 0.14, 0, 0, 0, 0, 1.55, 0.48, 1.05),
    },
    {
      geometry: new THREE.IcosahedronGeometry(0.82, 2),
      color: 0xfffaf4,
      matrix: composePartMatrix(1.05, 0.04, 0.22, 0, 0.4, 0, 1.32, 0.42, 0.92),
    },
    {
      geometry: new THREE.IcosahedronGeometry(0.78, 2),
      color: 0xfbf4ec,
      matrix: composePartMatrix(-1.08, 0.02, -0.18, 0, -0.3, 0, 1.28, 0.4, 0.88),
    },
    {
      geometry: new THREE.IcosahedronGeometry(0.68, 1),
      color: 0xf3e9df,
      matrix: composePartMatrix(0.35, -0.1, -0.42, 0, 0.2, 0, 1.45, 0.28, 0.95),
    },
    {
      geometry: new THREE.IcosahedronGeometry(0.58, 1),
      color: 0xffffff,
      matrix: composePartMatrix(-0.28, 0.26, 0.12, 0, 0.6, 0, 0.95, 0.42, 0.82),
    },
  ]);

  // Soft unlit material keeps cloud undersides bright and airy against the sky
  const cloudMat = new THREE.MeshBasicMaterial({
    color: config.colorHex,
    vertexColors: true,
    transparent: true,
    opacity: config.opacity * 0.84,
    depthWrite: false,
  });

  const fullCount = config.count;
  const mesh = new THREE.InstancedMesh(cloudGeom, cloudMat, fullCount);
  mesh.name = config.id;
  mesh.frustumCulled = false;

  const xs = new Float32Array(fullCount);
  const ys = new Float32Array(fullCount);
  const zs = new Float32Array(fullCount);
  const rxs = new Float32Array(fullCount);
  const sxs = new Float32Array(fullCount);
  const sys = new Float32Array(fullCount);
  const szs = new Float32Array(fullCount);

  const indices = Array.from({ length: fullCount }, (_, i) => i);
  rng.shuffleInPlace(indices);

  for (let i = 0; i < fullCount; i++) {
    const slot = indices[i]!;
    xs[slot] = rng.range(-config.halfX, config.halfX);
    ys[slot] = rng.range(config.minY, config.maxY);
    zs[slot] = rng.range(config.zMin, config.zMax);
    rxs[slot] = rng.range(0, Math.PI * 2);
    sxs[slot] = rng.range(52, 132);
    sys[slot] = rng.range(24, 52);
    szs[slot] = rng.range(40, 98);
  }

  let activeCount = fullCount;

  const syncMatrices = (): void => {
    for (let i = 0; i < activeCount; i++) {
      _pos.set(xs[i]!, ys[i]!, zs[i]!);
      _euler.set(0, rxs[i]!, 0);
      _quat.setFromEuler(_euler);
      _scale.set(sxs[i]!, sys[i]!, szs[i]!);
      _mat4.compose(_pos, _quat, _scale);
      mesh.setMatrixAt(i, _mat4);
    }
    mesh.instanceMatrix.needsUpdate = true;
  };
  syncMatrices();

  const spanX = config.halfX * 2;
  const spanZ = config.zMax - config.zMin;
  const centerZ = (config.zMin + config.zMax) * 0.5;

  return {
    id: config.id,
    kind: 'cloud',
    faction: 'neutral',
    object3D: mesh,
    getPosition(out: Vec3): Vec3 {
      out.x = 0;
      out.y = (config.minY + config.maxY) * 0.5;
      out.z = centerZ;
      return out;
    },
    setDensityScale(scale: number): void {
      activeCount = Math.max(1, Math.floor(fullCount * clamp(scale, 0.1, 1.0)));
      mesh.count = activeCount;
    },
    update(ctx: EntityUpdateContext): void {
      const dx = config.driftX * ctx.dt;
      const dz = config.driftZ * ctx.dt;
      for (let i = 0; i < activeCount; i++) {
        let nx = xs[i]! + dx;
        let nz = zs[i]! + dz;
        if (nx > config.halfX) nx -= spanX;
        else if (nx < -config.halfX) nx += spanX;
        if (nz > config.zMax) nz -= spanZ;
        else if (nz < config.zMin) nz += spanZ;
        xs[i] = nx;
        zs[i] = nz;
      }
      syncMatrices();
    },
    dispose(): void {
      cloudGeom.dispose();
      cloudMat.dispose();
    },
  };
}

export interface ChimneyEmitter {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/**
 * Rising village chimney smoke plumes batched into 1 draw call (InstancedMesh).
 */
export function createChimneySmokeEntity(
  id: string,
  emitters: readonly ChimneyEmitter[],
  rng: SeededRNG,
  tintHex = 0xe8eef5,
): WorldEntity {
  const puffsPerChimney = 5;
  const fullCount = Math.max(1, emitters.length * puffsPerChimney);

  const geom = new THREE.IcosahedronGeometry(1.4, 1);
  const mat = new THREE.MeshBasicMaterial({
    color: tintHex,
    transparent: true,
    opacity: 0.42,
    depthWrite: false,
  });

  const mesh = new THREE.InstancedMesh(geom, mat, fullCount);
  mesh.name = id;
  mesh.frustumCulled = false;

  const baseX = new Float32Array(fullCount);
  const baseY = new Float32Array(fullCount);
  const baseZ = new Float32Array(fullCount);
  const phase = new Float32Array(fullCount);
  const riseSpeed = new Float32Array(fullCount);

  const shuffledEmitters = emitters.slice();
  rng.shuffleInPlace(shuffledEmitters);

  let k = 0;
  for (let e = 0; e < shuffledEmitters.length; e++) {
    const em = shuffledEmitters[e]!;
    for (let p = 0; p < puffsPerChimney; p++) {
      baseX[k] = em.x;
      baseY[k] = em.y;
      baseZ[k] = em.z;
      phase[k] = p / puffsPerChimney + rng.range(0, 0.15);
      riseSpeed[k] = rng.range(0.08, 0.12);
      k++;
    }
  }

  let activeCount = fullCount;

  const updatePuffs = (dt: number): void => {
    _quat.identity();
    for (let i = 0; i < activeCount; i++) {
      let t = phase[i]! + riseSpeed[i]! * dt;
      if (t >= 1) t -= 1;
      phase[i] = t;

      const yOff = t * 34;
      const windX = t * 14 + Math.sin(t * 6.283 + i) * 1.4;
      const windZ = t * 5;
      const s = (0.7 + t * 2.8) * Math.sin(t * Math.PI);

      _pos.set(baseX[i]! + windX, baseY[i]! + yOff, baseZ[i]! + windZ);
      _scale.set(s, s * 0.85, s);
      _mat4.compose(_pos, _quat, _scale);
      mesh.setMatrixAt(i, _mat4);
    }
    mesh.instanceMatrix.needsUpdate = true;
  };
  updatePuffs(0);

  return {
    id,
    kind: 'smoke',
    faction: 'neutral',
    object3D: mesh,
    getPosition(out: Vec3): Vec3 {
      const first = emitters[0];
      out.x = first ? first.x : 0;
      out.y = first ? first.y : 0;
      out.z = first ? first.z : 0;
      return out;
    },
    setDensityScale(scale: number): void {
      activeCount = Math.max(1, Math.floor(fullCount * clamp(scale, 0.1, 1.0)));
      mesh.count = activeCount;
    },
    update(ctx: EntityUpdateContext): void {
      updatePuffs(ctx.dt);
    },
    dispose(): void {
      geom.dispose();
      mat.dispose();
    },
  };
}

export interface RiverBoatSpec {
  readonly id: string;
  readonly count: number;
  readonly zMin: number;
  readonly zMax: number;
  readonly riverCenterX: (z: number) => number;
  readonly waterY: number;
  readonly rng: SeededRNG;
}

/**
 * Stylized river barges / coastal boats gliding smoothly along a spline (1 draw call).
 */
export function createRiverBoatsEntity(spec: RiverBoatSpec): WorldEntity {
  const hullGeom = mergeColoredGeometries([
    {
      geometry: new THREE.BoxGeometry(5.5, 2.2, 16),
      color: 0x5c3c28,
      matrix: composePartMatrix(0, 0.8, 0),
    },
    {
      geometry: new THREE.BoxGeometry(4.4, 2.0, 5.2),
      color: 0xf2e8d8,
      matrix: composePartMatrix(0, 2.4, -2.5),
    },
    {
      geometry: new THREE.BoxGeometry(4.2, 1.2, 7.5),
      color: 0xb85239,
      matrix: composePartMatrix(0, 2.0, 3.6),
    },
  ]);

  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.78,
    metalness: 0.05,
  });

  const fullCount = spec.count;
  const mesh = new THREE.InstancedMesh(hullGeom, mat, fullCount);
  mesh.name = spec.id;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;

  const zs = new Float32Array(fullCount);
  const lateral = new Float32Array(fullCount);
  const speed = new Float32Array(fullCount);

  for (let i = 0; i < fullCount; i++) {
    zs[i] = spec.rng.range(spec.zMin, spec.zMax);
    lateral[i] = spec.rng.range(-24, 24);
    const dir = spec.rng.chance(0.5) ? 1 : -1;
    speed[i] = dir * spec.rng.range(4.5, 8.5);
  }

  let activeCount = fullCount;

  const updateBoats = (dt: number): void => {
    for (let i = 0; i < activeCount; i++) {
      let z = zs[i]! + speed[i]! * dt;
      if (z > spec.zMax) z = spec.zMin;
      else if (z < spec.zMin) z = spec.zMax;
      zs[i] = z;

      const x = spec.riverCenterX(z) + lateral[i]!;
      const xAhead = spec.riverCenterX(z + (speed[i]! > 0 ? 10 : -10)) + lateral[i]!;
      const yaw = Math.atan2(xAhead - x, speed[i]! > 0 ? 10 : -10);

      _pos.set(x, spec.waterY, z);
      _euler.set(0, yaw, 0);
      _quat.setFromEuler(_euler);
      _scale.set(1, 1, 1);
      _mat4.compose(_pos, _quat, _scale);
      mesh.setMatrixAt(i, _mat4);
    }
    mesh.instanceMatrix.needsUpdate = true;
  };
  updateBoats(0);

  return {
    id: spec.id,
    kind: 'boat',
    faction: 'neutral',
    object3D: mesh,
    getPosition(out: Vec3): Vec3 {
      const zMid = (spec.zMin + spec.zMax) * 0.5;
      out.x = spec.riverCenterX(zMid);
      out.y = spec.waterY;
      out.z = zMid;
      return out;
    },
    setDensityScale(scale: number): void {
      activeCount = Math.max(1, Math.floor(fullCount * clamp(scale, 0.1, 1.0)));
      mesh.count = activeCount;
    },
    update(ctx: EntityUpdateContext): void {
      updateBoats(ctx.dt);
    },
    dispose(): void {
      hullGeom.dispose();
      mat.dispose();
    },
  };
}

export interface BirdFlockCenter {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly radius: number;
}

/**
 * Circling coastal seabirds / mountain hawks batched into 1 draw call (InstancedMesh).
 */
export function createSoaringBirdsEntity(
  id: string,
  centers: readonly BirdFlockCenter[],
  rng: SeededRNG,
  colorHex = 0xf4f0e8,
): WorldEntity {
  const birdGeom = mergeColoredGeometries([
    {
      geometry: new THREE.BoxGeometry(4.2, 0.18, 0.9),
      color: colorHex,
      matrix: composePartMatrix(0, 0, 0),
    },
    {
      geometry: new THREE.ConeGeometry(0.45, 2.2, 4),
      color: colorHex,
      matrix: composePartMatrix(0, 0, 0.4, Math.PI / 2, 0, 0),
    },
  ]);

  const mat = new THREE.MeshBasicMaterial({ vertexColors: true });

  const birdsPerFlock = 6;
  const fullCount = Math.max(1, centers.length * birdsPerFlock);
  const mesh = new THREE.InstancedMesh(birdGeom, mat, fullCount);
  mesh.name = id;
  mesh.frustumCulled = false;

  const cx = new Float32Array(fullCount);
  const cy = new Float32Array(fullCount);
  const cz = new Float32Array(fullCount);
  const rad = new Float32Array(fullCount);
  const ang = new Float32Array(fullCount);
  const angSpd = new Float32Array(fullCount);

  let k = 0;
  for (let f = 0; f < centers.length; f++) {
    const fc = centers[f]!;
    for (let b = 0; b < birdsPerFlock; b++) {
      cx[k] = fc.x;
      cy[k] = fc.y + rng.range(-12, 16);
      cz[k] = fc.z;
      rad[k] = fc.radius * rng.range(0.65, 1.25);
      ang[k] = rng.range(0, Math.PI * 2);
      angSpd[k] = rng.range(0.22, 0.38) * (f % 2 === 0 ? 1 : -1);
      k++;
    }
  }

  let activeCount = fullCount;

  const updateBirds = (dt: number): void => {
    for (let i = 0; i < activeCount; i++) {
      const a = ang[i]! + angSpd[i]! * dt;
      ang[i] = a;
      const r = rad[i]!;
      const x = cx[i]! + Math.cos(a) * r;
      const z = cz[i]! + Math.sin(a) * r;
      const y = cy[i]! + Math.sin(a * 2 + i) * 3.5;

      const tangentYaw = Math.atan2(-Math.sin(a) * angSpd[i]!, Math.cos(a) * angSpd[i]!);
      const bank = angSpd[i]! > 0 ? 0.25 : -0.25;

      _pos.set(x, y, z);
      _euler.set(0, tangentYaw, bank);
      _quat.setFromEuler(_euler);
      _scale.set(1, 1, 1);
      _mat4.compose(_pos, _quat, _scale);
      mesh.setMatrixAt(i, _mat4);
    }
    mesh.instanceMatrix.needsUpdate = true;
  };
  updateBirds(0);

  return {
    id,
    kind: 'bird',
    faction: 'neutral',
    object3D: mesh,
    getPosition(out: Vec3): Vec3 {
      const first = centers[0];
      out.x = first ? first.x : 0;
      out.y = first ? first.y : 0;
      out.z = first ? first.z : 0;
      return out;
    },
    setDensityScale(scale: number): void {
      activeCount = Math.max(1, Math.floor(fullCount * clamp(scale, 0.1, 1.0)));
      mesh.count = activeCount;
    },
    update(ctx: EntityUpdateContext): void {
      updateBirds(ctx.dt);
    },
    dispose(): void {
      birdGeom.dispose();
      mat.dispose();
    },
  };
}
