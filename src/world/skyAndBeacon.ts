import * as THREE from 'three';
import type { AtmosphereConfig, BeaconDef, Vec3 } from '../contracts';
import { clamp, smoothstep } from './prng';
import { composePartMatrix, mergeColoredGeometries } from './instancing';

export interface SkyDomeHandle {
  readonly mesh: THREE.Mesh;
  readonly material: THREE.ShaderMaterial;
  followPosition(pos: Readonly<Vec3>): void;
  setColors(zenithHex: number, horizonHex: number, sunGlowHex: number): void;
  setLerpAtmosphere(
    atmA: Readonly<AtmosphereConfig>,
    atmB: Readonly<AtmosphereConfig>,
    t: number,
    fog: THREE.Fog | null,
  ): void;
}

const SKY_VERTEX_SHADER = /* glsl */ `
varying vec3 vWorldDir;
void main() {
  vWorldDir = normalize(position);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const SKY_FRAGMENT_SHADER = /* glsl */ `
uniform vec3 uZenithColor;
uniform vec3 uHorizonColor;
uniform vec3 uSunGlowColor;
uniform vec3 uSunDir;
varying vec3 vWorldDir;

void main() {
  vec3 dir = normalize(vWorldDir);
  vec3 sunDir = normalize(uSunDir);
  float elev = clamp(dir.y, 0.0, 1.0);

  // Smooth painterly Rayleigh-inspired sky dome gradient
  float horizonMix = pow(1.0 - elev, 2.25);
  vec3 col = mix(uZenithColor, uHorizonColor, horizonMix);

  // Warm atmospheric horizon veil (Mie band hugging low altitudes)
  float horizonBand = exp(-abs(dir.y) * 9.5);
  float sunAzimuth = pow(max(dot(normalize(vec3(dir.x, 0.0, dir.z) + vec3(1e-5)), normalize(vec3(sunDir.x, 0.0, sunDir.z) + vec3(1e-5))), 0.0), 2.5);
  col = mix(col, mix(uHorizonColor, uSunGlowColor, 0.55), horizonBand * (0.22 + 0.34 * sunAzimuth));

  // Gentle lower-hemisphere bounce matching atmospheric haze
  if (dir.y < 0.0) {
    col = mix(uHorizonColor, uHorizonColor * 0.86, clamp(-dir.y * 2.4, 0.0, 1.0));
  }

  // Broad atmospheric Mie glow + warm corona + crisp solar disc
  float sunDot = max(dot(dir, sunDir), 0.0);
  float wideHalo = pow(sunDot, 5.0) * 0.28;
  float corona = pow(sunDot, 36.0) * 0.52;
  float coreGlow = pow(sunDot, 180.0) * 0.65;
  float disc = smoothstep(0.9986, 0.99955, sunDot) * 1.15;
  col += uSunGlowColor * (wideHalo + corona + coreGlow + disc);

  gl_FragColor = vec4(col, 1.0);
}
`;

const _tmpColorA = new THREE.Color();
const _tmpColorB = new THREE.Color();

export function createSkyDome(atmosphere: Readonly<AtmosphereConfig>): SkyDomeHandle {
  const geom = new THREE.SphereGeometry(4600, 32, 20);
  const sunDir = new THREE.Vector3(
    atmosphere.sunDirection.x,
    atmosphere.sunDirection.y,
    atmosphere.sunDirection.z,
  ).normalize();

  const material = new THREE.ShaderMaterial({
    vertexShader: SKY_VERTEX_SHADER,
    fragmentShader: SKY_FRAGMENT_SHADER,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uZenithColor: { value: new THREE.Color(atmosphere.skyZenithHex) },
      uHorizonColor: { value: new THREE.Color(atmosphere.skyHorizonHex) },
      uSunGlowColor: { value: new THREE.Color(atmosphere.sunGlowHex) },
      uSunDir: { value: sunDir },
    },
  });

  const mesh = new THREE.Mesh(geom, material);
  mesh.name = 'sky-dome';
  mesh.frustumCulled = false;
  mesh.renderOrder = -10;

  return {
    mesh,
    material,
    followPosition(pos: Readonly<Vec3>): void {
      mesh.position.set(pos.x, pos.y * 0.25, pos.z);
    },
    setColors(zenithHex: number, horizonHex: number, sunGlowHex: number): void {
      (material.uniforms.uZenithColor!.value as THREE.Color).setHex(zenithHex);
      (material.uniforms.uHorizonColor!.value as THREE.Color).setHex(horizonHex);
      (material.uniforms.uSunGlowColor!.value as THREE.Color).setHex(sunGlowHex);
    },
    setLerpAtmosphere(
      atmA: Readonly<AtmosphereConfig>,
      atmB: Readonly<AtmosphereConfig>,
      t: number,
      fog: THREE.Fog | null,
    ): void {
      const ct = clamp(t, 0, 1);

      _tmpColorA.setHex(atmA.skyZenithHex);
      _tmpColorB.setHex(atmB.skyZenithHex);
      (material.uniforms.uZenithColor!.value as THREE.Color).copy(_tmpColorA).lerp(_tmpColorB, ct);

      _tmpColorA.setHex(atmA.skyHorizonHex);
      _tmpColorB.setHex(atmB.skyHorizonHex);
      (material.uniforms.uHorizonColor!.value as THREE.Color).copy(_tmpColorA).lerp(_tmpColorB, ct);

      _tmpColorA.setHex(atmA.sunGlowHex);
      _tmpColorB.setHex(atmB.sunGlowHex);
      (material.uniforms.uSunGlowColor!.value as THREE.Color).copy(_tmpColorA).lerp(_tmpColorB, ct);

      const uSun = material.uniforms.uSunDir!.value as THREE.Vector3;
      uSun
        .set(
          atmA.sunDirection.x + (atmB.sunDirection.x - atmA.sunDirection.x) * ct,
          atmA.sunDirection.y + (atmB.sunDirection.y - atmA.sunDirection.y) * ct,
          atmA.sunDirection.z + (atmB.sunDirection.z - atmA.sunDirection.z) * ct,
        )
        .normalize();

      if (fog) {
        _tmpColorA.setHex(atmA.fogColorHex);
        _tmpColorB.setHex(atmB.fogColorHex);
        fog.color.copy(_tmpColorA).lerp(_tmpColorB, ct);
        fog.near = atmA.fogNear + (atmB.fogNear - atmA.fogNear) * ct;
        fog.far = atmA.fogFar + (atmB.fogFar - atmA.fogFar) * ct;
      }
    },
  };
}

export interface BeaconVisualHandle {
  readonly group: THREE.Group;
  update(dt: number, viewerPos?: Readonly<Vec3>): void;
}

/**
 * Soft vertical light-pillar + inner core + animated horizon rings visible from afar.
 * Uses exactly 3 draw calls (outer glow pillar, inner core pillar, merged rings).
 */
export function createBeaconVisual(
  beacon: Readonly<BeaconDef>,
  primaryColorHex: number,
  coreColorHex = 0xfff8dc,
): BeaconVisualHandle {
  const group = new THREE.Group();
  group.name = 'destination-beacon';
  group.position.set(beacon.position.x, beacon.position.y, beacon.position.z);

  const pillarHeight = 680;
  const outerGeom = new THREE.CylinderGeometry(
    beacon.radius * 0.24,
    beacon.radius * 0.36,
    pillarHeight,
    16,
    1,
    true,
  );
  const outerMat = new THREE.MeshBasicMaterial({
    color: primaryColorHex,
    transparent: true,
    opacity: 0.22,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: false,
  });
  const outerPillar = new THREE.Mesh(outerGeom, outerMat);
  outerPillar.position.y = pillarHeight * 0.42;
  outerPillar.frustumCulled = false;
  group.add(outerPillar);

  const innerGeom = new THREE.CylinderGeometry(
    beacon.radius * 0.06,
    beacon.radius * 0.1,
    pillarHeight,
    12,
    1,
    true,
  );
  const innerMat = new THREE.MeshBasicMaterial({
    color: coreColorHex,
    transparent: true,
    opacity: 0.42,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: false,
  });
  const innerPillar = new THREE.Mesh(innerGeom, innerMat);
  innerPillar.position.y = pillarHeight * 0.42;
  innerPillar.frustumCulled = false;
  group.add(innerPillar);

  // Merged double capture ring at target flight altitude (1 draw call)
  const ringsGeom = mergeColoredGeometries([
    {
      geometry: new THREE.TorusGeometry(beacon.radius * 0.62, 2.4, 8, 36),
      color: primaryColorHex,
      matrix: composePartMatrix(0, 0, 0, Math.PI / 2, 0, 0),
    },
    {
      geometry: new THREE.TorusGeometry(beacon.radius * 0.4, 1.6, 8, 28),
      color: coreColorHex,
      matrix: composePartMatrix(0, 12, 0, Math.PI / 2 + 0.18, 0, 0),
    },
  ]);
  const ringsMat = new THREE.MeshBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity: 0.72,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    fog: false,
  });
  const ringsMesh = new THREE.Mesh(ringsGeom, ringsMat);
  ringsMesh.frustumCulled = false;
  group.add(ringsMesh);

  let phase = 0;

  return {
    group,
    update(dt: number, viewerPos?: Readonly<Vec3>): void {
      phase += dt;
      ringsMesh.rotation.y += dt * 0.55;
      const pulse = 1 + Math.sin(phase * 2.2) * 0.05;
      ringsMesh.scale.set(pulse, 1, pulse);

      // Smoothly attenuate vertical light-pillar when close (e.g. Arrival orbit)
      let distFactor = 1;
      if (viewerPos) {
        const horizDist = Math.hypot(
          viewerPos.x - beacon.position.x,
          viewerPos.z - beacon.position.z,
        );
        distFactor = smoothstep(85, 260, horizDist);
      }

      const outerAlpha = (0.2 + Math.sin(phase * 1.8) * 0.04) * distFactor;
      const innerAlpha = 0.38 * distFactor;
      outerMat.opacity = outerAlpha;
      innerMat.opacity = innerAlpha;
      outerPillar.visible = outerAlpha > 0.005;
      innerPillar.visible = innerAlpha > 0.005;
      ringsMat.opacity = 0.24 + 0.48 * distFactor;
    },
  };
}
