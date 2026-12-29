import * as THREE from 'three';
import { clamp, SeededRNG } from './prng';

export interface InstancePlacement {
  x: number;
  y: number;
  z: number;
  rx?: number;
  ry?: number;
  rz?: number;
  sx?: number;
  sy?: number;
  sz?: number;
  colorHex?: number;
}

export interface DensityHandle {
  readonly mesh: THREE.InstancedMesh;
  readonly fullCount: number;
}

export interface UVRect {
  readonly u0: number;
  readonly v0: number;
  readonly u1: number;
  readonly v1: number;
}

export interface ColoredGeometryPart {
  geometry: THREE.BufferGeometry;
  color: number;
  matrix?: THREE.Matrix4;
  /** Optional UV sub-rectangle remapping (used for combined facade/roof texture atlases). */
  uvRect?: UVRect;
  /**
   * Replace faceted normals with radial normals from the part's local origin before transforming.
   * Gives low-poly foliage lobes / domes a soft, rounded, painterly shading.
   */
  softNormals?: boolean;
}

export interface InstancedMeshOptions {
  readonly castShadow?: boolean;
  readonly receiveShadow?: boolean;
}

const _dummy = new THREE.Object3D();
const _color = new THREE.Color();
const _v3 = new THREE.Vector3();

/**
 * Builds a single vertex-colored + UV-preserving BufferGeometry from multiple sub-geometries.
 * Disposes temporary clones; callers pass fresh geometries with `disposeInputs = true` (default).
 */
export function mergeColoredGeometries(
  parts: readonly ColoredGeometryPart[],
  disposeInputs = true,
): THREE.BufferGeometry {
  const expanded: Array<{ geom: THREE.BufferGeometry; color: number; uvRect?: UVRect }> = [];
  let totalVerts = 0;

  for (const part of parts) {
    const src = part.geometry;
    const nonIndexed = src.index ? src.toNonIndexed() : src.clone();
    if (part.softNormals) {
      const pAttr = nonIndexed.getAttribute('position');
      const normals = new Float32Array(pAttr.count * 3);
      for (let i = 0; i < pAttr.count; i++) {
        _v3.fromBufferAttribute(pAttr, i);
        if (_v3.lengthSq() < 1e-10) _v3.set(0, 1, 0);
        _v3.normalize();
        normals[i * 3] = _v3.x;
        normals[i * 3 + 1] = _v3.y;
        normals[i * 3 + 2] = _v3.z;
      }
      nonIndexed.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    }
    if (!nonIndexed.getAttribute('normal')) {
      nonIndexed.computeVertexNormals();
    }
    if (part.matrix) {
      // BufferGeometry.applyMatrix4 transforms positions AND normals (via the normal matrix,
      // correct for non-uniform scales), so normals must not be transformed a second time.
      nonIndexed.applyMatrix4(part.matrix);
    }

    const posAttr = nonIndexed.getAttribute('position');
    totalVerts += posAttr.count;
    expanded.push({ geom: nonIndexed, color: part.color, uvRect: part.uvRect });

    if (disposeInputs) {
      src.dispose();
    }
  }

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const colors = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);

  let offset = 0;
  for (const item of expanded) {
    const posAttr = item.geom.getAttribute('position');
    const normAttr = item.geom.getAttribute('normal');
    const uvAttr = item.geom.getAttribute('uv');
    const rect = item.uvRect;
    _color.setHex(item.color);

    for (let i = 0; i < posAttr.count; i++) {
      const idx = (offset + i) * 3;
      positions[idx] = posAttr.getX(i);
      positions[idx + 1] = posAttr.getY(i);
      positions[idx + 2] = posAttr.getZ(i);

      normals[idx] = normAttr.getX(i);
      normals[idx + 1] = normAttr.getY(i);
      normals[idx + 2] = normAttr.getZ(i);

      colors[idx] = _color.r;
      colors[idx + 1] = _color.g;
      colors[idx + 2] = _color.b;

      const uIdx = (offset + i) * 2;
      const rawU = uvAttr ? uvAttr.getX(i) : 0.5;
      const rawV = uvAttr ? uvAttr.getY(i) : 0.5;
      if (rect) {
        uvs[uIdx] = rect.u0 + rawU * (rect.u1 - rect.u0);
        uvs[uIdx + 1] = rect.v0 + rawV * (rect.v1 - rect.v0);
      } else {
        uvs[uIdx] = rawU;
        uvs[uIdx + 1] = rawV;
      }
    }

    offset += posAttr.count;
    item.geom.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  merged.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  merged.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  merged.computeBoundingSphere();
  return merged;
}

/** Convenience helper to build a transform Matrix4 for geometry merging. */
export function composePartMatrix(
  x: number,
  y: number,
  z: number,
  rx = 0,
  ry = 0,
  rz = 0,
  sx = 1,
  sy = 1,
  sz = 1,
): THREE.Matrix4 {
  _dummy.position.set(x, y, z);
  _dummy.rotation.set(rx, ry, rz);
  _dummy.scale.set(sx, sy, sz);
  _dummy.updateMatrix();
  return _dummy.matrix.clone();
}

/**
 * Creates an InstancedMesh with a mandatory deterministic Fisher-Yates shuffle on placements
 * so Balanced/Eco density thinning (`mesh.count = floor(fullCount * scale)`) reduces density
 * uniformly along the entire corridor instead of clipping the far end.
 */
export function createShuffledInstancedMesh(
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
  placements: readonly InstancePlacement[],
  rng: SeededRNG,
  name: string,
  options: InstancedMeshOptions = {},
): DensityHandle {
  const shuffled = placements.slice();
  rng.shuffleInPlace(shuffled);

  const count = shuffled.length;
  const mesh = new THREE.InstancedMesh(geometry, material, Math.max(1, count));
  mesh.name = name;
  mesh.castShadow = options.castShadow ?? false;
  mesh.receiveShadow = options.receiveShadow ?? false;

  let hasInstanceColors = false;
  for (let i = 0; i < count; i++) {
    if (shuffled[i]?.colorHex !== undefined) {
      hasInstanceColors = true;
      break;
    }
  }

  for (let i = 0; i < count; i++) {
    const p = shuffled[i]!;
    _dummy.position.set(p.x, p.y, p.z);
    _dummy.rotation.set(p.rx ?? 0, p.ry ?? 0, p.rz ?? 0);
    _dummy.scale.set(p.sx ?? 1, p.sy ?? 1, p.sz ?? 1);
    _dummy.updateMatrix();
    mesh.setMatrixAt(i, _dummy.matrix);

    if (hasInstanceColors) {
      _color.setHex(p.colorHex ?? 0xffffff);
      mesh.setColorAt(i, _color);
    }
  }

  mesh.count = count;
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) {
    mesh.instanceColor.needsUpdate = true;
  }
  // Keep bounding sphere valid and prevent premature frustum culling of spread-out batches
  mesh.computeBoundingSphere();
  mesh.frustumCulled = false;

  return { mesh, fullCount: count };
}

/** Uniformly scales visible instance count across all decorative InstancedMeshes. */
export function applyDensityScale(handles: readonly DensityHandle[], scale: number): void {
  const s = clamp(scale, 0.1, 1.0);
  for (let i = 0; i < handles.length; i++) {
    const h = handles[i]!;
    h.mesh.count = h.fullCount === 0 ? 0 : Math.max(1, Math.floor(h.fullCount * s));
  }
}

/** Recursively disposes geometries, materials, and all attached textures owned by a group. */
export function disposeObject3D(root: THREE.Object3D): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();

  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry) {
      geometries.add(mesh.geometry);
    }
    if (mesh.material) {
      if (Array.isArray(mesh.material)) {
        for (const m of mesh.material) materials.add(m);
      } else {
        materials.add(mesh.material);
      }
    }
  });

  for (const g of geometries) {
    g.dispose();
  }
  for (const m of materials) {
    const mat = m as THREE.MeshStandardMaterial;
    if (mat.map) textures.add(mat.map);
    if (mat.bumpMap) textures.add(mat.bumpMap);
    if (mat.normalMap) textures.add(mat.normalMap);
    if (mat.roughnessMap) textures.add(mat.roughnessMap);
    m.dispose();
  }
  for (const t of textures) {
    t.dispose();
  }
}
