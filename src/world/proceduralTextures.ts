import * as THREE from 'three';
import { clamp, SeededRNG } from './prng';

export type TerrainTextureStyle = 'european' | 'levant' | 'tundra';
export type FacadeStyle = 'european' | 'levant' | 'timber';
export type RoofStyle = 'terracotta' | 'slate' | 'snow-timber';
export type WaterStyle = 'river' | 'sea';

export interface TexturePair {
  readonly map: THREE.CanvasTexture | null;
  readonly bumpMap: THREE.CanvasTexture | null;
}

interface CanvasContext {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
}

function createCanvas(width: number, height: number): CanvasContext | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  return { canvas, ctx };
}

function finalizeTexture(
  canvas: HTMLCanvasElement,
  options: {
    srgb?: boolean;
    repeatX?: number;
    repeatY?: number;
    anisotropy?: number;
  } = {},
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(options.repeatX ?? 1, options.repeatY ?? 1);
  tex.anisotropy = options.anisotropy ?? 4;
  if (options.srgb) {
    tex.colorSpace = THREE.SRGBColorSpace;
  }
  tex.needsUpdate = true;
  return tex;
}

/** Draws a wrapped ellipse across tile edges so repeated textures have zero seams. */
function fillWrappedEllipse(
  ctx: CanvasRenderingContext2D,
  size: number,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  rot: number,
): void {
  for (let ox = -1; ox <= 1; ox++) {
    const px = cx + ox * size;
    if (px + Math.max(rx, ry) < 0 || px - Math.max(rx, ry) > size) continue;
    for (let oy = -1; oy <= 1; oy++) {
      const py = cy + oy * size;
      if (py + Math.max(rx, ry) < 0 || py - Math.max(rx, ry) > size) continue;
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(rot);
      ctx.beginPath();
      ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }
}

/**
 * Generates deterministic tileable 512x512 terrain micro-detail albedo & bump textures.
 * Albedo stays bright (215..255) so vertex colors remain accurate while gaining crisp painterly grain.
 * Returns { map: null, bumpMap: null } safely in headless Node Vitest environments.
 */
export function createTerrainDetailTexture(
  style: TerrainTextureStyle,
  seed: number,
): TexturePair {
  const size = 512;
  const albedo = createCanvas(size, size);
  const bump = createCanvas(size, size);
  if (!albedo || !bump) {
    return { map: null, bumpMap: null };
  }

  const rng = new SeededRNG(seed);
  const { ctx } = albedo;
  const bctx = bump.ctx;

  // Bright neutral base for multiplicative blending with terrain vertex colors
  ctx.fillStyle = style === 'tundra' ? '#f6f8fa' : style === 'levant' ? '#f5efe6' : '#f2f1ea';
  ctx.fillRect(0, 0, size, size);

  bctx.fillStyle = '#808080';
  bctx.fillRect(0, 0, size, size);

  if (style === 'european') {
    // Soft meadow patches, warm soil micro-variation, subtle cultivated furrow bands
    for (let i = 0; i < 180; i++) {
      const cx = rng.range(0, size);
      const cy = rng.range(0, size);
      const rx = rng.range(18, 64);
      const ry = rng.range(10, 34);
      const rot = rng.range(-0.4, 0.4);
      const bright = rng.chance(0.5);
      ctx.fillStyle = bright ? 'rgba(255, 252, 240, 0.14)' : 'rgba(170, 178, 145, 0.12)';
      fillWrappedEllipse(ctx, size, cx, cy, rx, ry, rot);
      bctx.fillStyle = bright ? 'rgba(200, 200, 200, 0.15)' : 'rgba(65, 65, 65, 0.15)';
      fillWrappedEllipse(bctx, size, cx, cy, rx, ry, rot);
    }
    // Fine painterly grass / meadow strokes
    for (let i = 0; i < 1600; i++) {
      const x = rng.range(0, size);
      const y = rng.range(0, size);
      const len = rng.range(4, 14);
      const ang = rng.range(-0.35, 0.35);
      ctx.strokeStyle = rng.chance(0.55)
        ? 'rgba(255, 255, 248, 0.13)'
        : 'rgba(148, 158, 128, 0.14)';
      ctx.lineWidth = rng.range(0.8, 1.8);
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len);
      ctx.stroke();

      bctx.strokeStyle = rng.chance(0.5)
        ? 'rgba(215, 215, 215, 0.18)'
        : 'rgba(55, 55, 55, 0.18)';
      bctx.lineWidth = 1.1;
      bctx.beginPath();
      bctx.moveTo(x, y);
      bctx.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len);
      bctx.stroke();
    }
  } else if (style === 'levant') {
    // Limestone strata + wind-rippled desert sand & warm ochre pebbles
    for (let y = 0; y < size; y += 16) {
      const waveAmp = rng.range(2, 6);
      const freq = (Math.PI * 2 * rng.int(1, 3)) / size;
      const phase = rng.range(0, Math.PI * 2);
      ctx.strokeStyle = rng.chance(0.5)
        ? 'rgba(255, 248, 232, 0.16)'
        : 'rgba(195, 174, 142, 0.15)';
      ctx.lineWidth = rng.range(2.5, 6.0);
      ctx.beginPath();
      bctx.strokeStyle = rng.chance(0.5)
        ? 'rgba(210, 210, 210, 0.22)'
        : 'rgba(60, 60, 60, 0.2)';
      bctx.lineWidth = 3.5;
      bctx.beginPath();
      for (let x = 0; x <= size; x += 16) {
        const yy = y + Math.sin(x * freq + phase) * waveAmp;
        if (x === 0) {
          ctx.moveTo(x, yy);
          bctx.moveTo(x, yy);
        } else {
          ctx.lineTo(x, yy);
          bctx.lineTo(x, yy);
        }
      }
      ctx.stroke();
      bctx.stroke();
    }
    // Mineral speckle & limestone flecks
    for (let i = 0; i < 1800; i++) {
      const x = rng.range(0, size);
      const y = rng.range(0, size);
      const r = rng.range(0.8, 2.4);
      const light = rng.chance(0.55);
      ctx.fillStyle = light ? 'rgba(255, 250, 238, 0.18)' : 'rgba(165, 145, 118, 0.16)';
      ctx.fillRect(x, y, r, r);
      bctx.fillStyle = light ? 'rgba(225, 225, 225, 0.2)' : 'rgba(50, 50, 50, 0.2)';
      bctx.fillRect(x, y, r, r);
    }
  } else {
    // Sub-arctic wind-swept snow grain & soft sastrugi drifts
    for (let i = 0; i < 150; i++) {
      const cx = rng.range(0, size);
      const cy = rng.range(0, size);
      const rx = rng.range(28, 92);
      const ry = rng.range(6, 18);
      const rot = rng.range(-0.22, 0.22);
      const crisp = rng.chance(0.58);
      ctx.fillStyle = crisp ? 'rgba(255, 255, 255, 0.2)' : 'rgba(186, 206, 224, 0.14)';
      fillWrappedEllipse(ctx, size, cx, cy, rx, ry, rot);
      bctx.fillStyle = crisp ? 'rgba(218, 218, 218, 0.18)' : 'rgba(72, 72, 72, 0.16)';
      fillWrappedEllipse(bctx, size, cx, cy, rx, ry, rot);
    }
    // Fine snow sparkle grain
    for (let i = 0; i < 1400; i++) {
      const x = rng.range(0, size);
      const y = rng.range(0, size);
      const r = rng.range(0.8, 2.0);
      ctx.fillStyle = rng.chance(0.6)
        ? 'rgba(255, 255, 255, 0.24)'
        : 'rgba(176, 196, 216, 0.14)';
      ctx.fillRect(x, y, r, r);
    }
  }

  return {
    map: finalizeTexture(albedo.canvas, { srgb: true, repeatX: 1, repeatY: 1, anisotropy: 4 }),
    bumpMap: finalizeTexture(bump.canvas, { srgb: false, repeatX: 1, repeatY: 1, anisotropy: 4 }),
  };
}

/** Draws facade graphics into a target rectangle of a canvas context. */
function paintFacadeRect(
  ctx: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  w: number,
  h: number,
  style: FacadeStyle,
  rng: SeededRNG,
): void {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x0, y0, w, h);
  ctx.clip();

  if (style === 'european') {
    // Warm sunlit limestone/plaster base
    const grad = ctx.createLinearGradient(x0, y0, x0, y0 + h);
    grad.addColorStop(0, '#f4e9d6');
    grad.addColorStop(0.72, '#eadbc2');
    grad.addColorStop(1, '#ccb99c');
    ctx.fillStyle = grad;
    ctx.fillRect(x0, y0, w, h);

    // Subtle plaster / masonry grain
    for (let i = 0; i < 240; i++) {
      ctx.fillStyle = rng.chance(0.5)
        ? 'rgba(255, 250, 240, 0.14)'
        : 'rgba(155, 134, 108, 0.12)';
      ctx.fillRect(x0 + rng.range(0, w), y0 + rng.range(0, h), rng.range(8, 26), rng.range(3, 9));
    }

    // Ground-floor stone rustication & arched shopfronts
    const groundY = y0 + h * 0.76;
    ctx.fillStyle = '#c8b496';
    ctx.fillRect(x0, groundY, w, h * 0.24);
    ctx.fillStyle = '#b49e7e';
    ctx.fillRect(x0, groundY - 4, w, 5);

    const cols = 4;
    const rows = 3;
    const cellW = w / cols;
    const upperH = h * 0.72;
    const cellH = upperH / rows;

    // Cornice stringcourses between stories
    ctx.fillStyle = '#d6c4a8';
    for (let r = 0; r <= rows; r++) {
      ctx.fillRect(x0, y0 + r * cellH, w, 4);
    }

    // Upper-story mullioned windows + wooden shutters
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const wx = x0 + c * cellW + cellW * 0.24;
        const wy = y0 + r * cellH + cellH * 0.2;
        const ww = cellW * 0.52;
        const wh = cellH * 0.62;

        // Shutters
        ctx.fillStyle = rng.chance(0.5) ? '#5b6d66' : '#735a47';
        ctx.fillRect(wx - ww * 0.22, wy, ww * 0.2, wh);
        ctx.fillRect(wx + ww + ww * 0.02, wy, ww * 0.2, wh);

        // Stone lintel & sill
        ctx.fillStyle = '#dfd0b8';
        ctx.fillRect(wx - 4, wy - 4, ww + 8, 5);
        ctx.fillRect(wx - 3, wy + wh, ww + 6, 4);

        // Window glass: mix of warm sunset/interior glow & cool shaded panes
        const lit = rng.chance(0.32);
        ctx.fillStyle = lit ? '#e8b66d' : '#3a4959';
        ctx.fillRect(wx, wy, ww, wh);
        if (lit) {
          ctx.fillStyle = 'rgba(255, 238, 190, 0.45)';
          ctx.fillRect(wx + 2, wy + wh * 0.45, ww - 4, wh * 0.5);
        } else {
          ctx.fillStyle = 'rgba(130, 160, 185, 0.25)';
          ctx.fillRect(wx + 2, wy + 2, ww * 0.45, wh * 0.45);
        }

        // Cream window mullions
        ctx.strokeStyle = '#efe4d2';
        ctx.lineWidth = 2;
        ctx.strokeRect(wx, wy, ww, wh);
        ctx.beginPath();
        ctx.moveTo(wx + ww * 0.5, wy);
        ctx.lineTo(wx + ww * 0.5, wy + wh);
        ctx.moveTo(wx, wy + wh * 0.46);
        ctx.lineTo(wx + ww, wy + wh * 0.46);
        ctx.stroke();
      }
    }

    // Ground-floor arched doorways / shop windows
    for (let c = 0; c < cols; c++) {
      const ax = x0 + c * cellW + cellW * 0.5;
      const ay = groundY + h * 0.07;
      const aw = cellW * 0.56;
      const ah = h * 0.17;
      ctx.fillStyle = rng.chance(0.4) ? '#d99e56' : '#3d3632';
      ctx.beginPath();
      ctx.arc(ax, ay + aw * 0.35, aw * 0.5, Math.PI, 0);
      ctx.lineTo(ax + aw * 0.5, groundY + h * 0.24);
      ctx.lineTo(ax - aw * 0.5, groundY + h * 0.24);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = '#e5d5bc';
      ctx.lineWidth = 2.5;
      ctx.stroke();
      // Subtle awning accent
      if (ah > 0 && c % 2 === 0) {
        ctx.fillStyle = '#a8523b';
        ctx.fillRect(ax - aw * 0.55, ay - 3, aw * 1.1, 6);
      }
    }
  } else if (style === 'levant') {
    // Sun-warmed cream stucco & dressed pale limestone masonry
    const grad = ctx.createLinearGradient(x0, y0, x0, y0 + h);
    grad.addColorStop(0, '#f7f1e3');
    grad.addColorStop(0.65, '#eee2cc');
    grad.addColorStop(1, '#d8c5a6');
    ctx.fillStyle = grad;
    ctx.fillRect(x0, y0, w, h);

    // Dressed stone block courses
    const courseH = Math.max(12, Math.floor(h / 14));
    ctx.strokeStyle = 'rgba(175, 152, 120, 0.24)';
    ctx.lineWidth = 1.2;
    for (let row = 0; row * courseH < h; row++) {
      const yy = y0 + row * courseH;
      ctx.beginPath();
      ctx.moveTo(x0, yy);
      ctx.lineTo(x0 + w, yy);
      ctx.stroke();
      const offset = (row % 2) * 24;
      for (let xx = x0 + offset; xx < x0 + w; xx += 48) {
        ctx.beginPath();
        ctx.moveTo(xx, yy);
        ctx.lineTo(xx, yy + courseH);
        ctx.stroke();
      }
    }

    // Recessed arched Mediterranean windows + wooden balconies
    const cols = 4;
    const rows = 2;
    const cellW = w / cols;
    const cellH = h / rows;

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const cx = x0 + c * cellW + cellW * 0.5;
        const wy = y0 + r * cellH + cellH * 0.22;
        const ww = cellW * 0.42;
        const wh = cellH * 0.52;

        // Recessed shadow arch
        ctx.fillStyle = rng.chance(0.28) ? '#d9a45b' : '#2c3d4a';
        ctx.beginPath();
        ctx.arc(cx, wy + ww * 0.5, ww * 0.5, Math.PI, 0);
        ctx.lineTo(cx + ww * 0.5, wy + wh);
        ctx.lineTo(cx - ww * 0.5, wy + wh);
        ctx.closePath();
        ctx.fill();

        // Warm terracotta / limestone arch trim
        ctx.strokeStyle = '#c48358';
        ctx.lineWidth = 2.5;
        ctx.stroke();

        // Wooden balcony rail on upper floor
        if (r === 0 && (c + r) % 2 === 0) {
          ctx.fillStyle = '#734e35';
          ctx.fillRect(cx - ww * 0.65, wy + wh - 2, ww * 1.3, 5);
          ctx.strokeStyle = '#5c3c28';
          ctx.lineWidth = 1.5;
          ctx.strokeRect(cx - ww * 0.62, wy + wh - 14, ww * 1.24, 12);
        }
      }
    }
  } else {
    // Siberian horizontal timber log courses with dark chinking & warm lantern windows
    ctx.fillStyle = '#7a5236';
    ctx.fillRect(x0, y0, w, h);

    const logCount = 12;
    const logH = h / logCount;
    for (let i = 0; i < logCount; i++) {
      const ly = y0 + i * logH;
      const g = ctx.createLinearGradient(x0, ly, x0, ly + logH);
      const tone = rng.range(-10, 10);
      const r1 = clamp(Math.round(145 + tone), 90, 180);
      const g1 = clamp(Math.round(98 + tone * 0.7), 60, 130);
      const b1 = clamp(Math.round(64 + tone * 0.5), 40, 95);
      g.addColorStop(0, `rgb(${r1 - 35}, ${g1 - 24}, ${b1 - 16})`);
      g.addColorStop(0.35, `rgb(${r1}, ${g1}, ${b1})`);
      g.addColorStop(0.75, `rgb(${r1 - 12}, ${g1 - 8}, ${b1 - 5})`);
      g.addColorStop(1, '#3b2416');
      ctx.fillStyle = g;
      ctx.fillRect(x0, ly, w, logH);

      // Pale oakum chinking seam
      ctx.fillStyle = 'rgba(218, 204, 178, 0.35)';
      ctx.fillRect(x0, ly + logH - 2, w, 1.5);
    }

    // Corner log joint vertical shadows
    ctx.fillStyle = 'rgba(42, 24, 14, 0.45)';
    ctx.fillRect(x0, y0, 14, h);
    ctx.fillRect(x0 + w - 14, y0, 14, h);

    // Two cozy carved windows with warm amber glow
    const cols = 2;
    const cellW = w / cols;
    for (let c = 0; c < cols; c++) {
      const wx = x0 + c * cellW + cellW * 0.25;
      const wy = y0 + h * 0.26;
      const ww = cellW * 0.5;
      const wh = h * 0.44;

      // Carved painted wooden surround (traditional Russian blue/cream trim)
      ctx.fillStyle = '#dce6ef';
      ctx.fillRect(wx - 8, wy - 8, ww + 16, wh + 16);
      ctx.fillStyle = '#4c7394';
      ctx.fillRect(wx - 4, wy - 4, ww + 8, wh + 8);

      // Warm amber interior lantern glow
      const wg = ctx.createLinearGradient(wx, wy, wx, wy + wh);
      wg.addColorStop(0, '#ffd88a');
      wg.addColorStop(1, '#e89b42');
      ctx.fillStyle = wg;
      ctx.fillRect(wx, wy, ww, wh);

      // Window cross mullions
      ctx.strokeStyle = '#eef4f8';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(wx + ww * 0.5, wy);
      ctx.lineTo(wx + ww * 0.5, wy + wh);
      ctx.moveTo(wx, wy + wh * 0.48);
      ctx.lineTo(wx + ww, wy + wh * 0.48);
      ctx.stroke();
    }
  }

  ctx.restore();
}

/** Draws roof tile graphics into a target rectangle of a canvas context. */
function paintRoofRect(
  ctx: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  w: number,
  h: number,
  style: RoofStyle,
  rng: SeededRNG,
): void {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x0, y0, w, h);
  ctx.clip();

  if (style === 'terracotta') {
    ctx.fillStyle = '#b95a3a';
    ctx.fillRect(x0, y0, w, h);

    const tileW = 24;
    const tileH = 18;
    for (let row = 0; row * tileH < h + tileH; row++) {
      const yy = y0 + row * tileH;
      const shift = (row % 2) * (tileW * 0.5);
      for (let xx = x0 - tileW + shift; xx < x0 + w + tileW; xx += tileW) {
        const shade = rng.range(-16, 16);
        const r = clamp(Math.round(196 + shade), 140, 235);
        const g = clamp(Math.round(98 + shade * 0.6), 65, 145);
        const b = clamp(Math.round(62 + shade * 0.4), 40, 100);
        ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
        ctx.beginPath();
        ctx.arc(xx + tileW * 0.5, yy + tileH * 0.45, tileW * 0.52, 0, Math.PI);
        ctx.lineTo(xx, yy);
        ctx.lineTo(xx + tileW, yy);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = 'rgba(85, 36, 20, 0.35)';
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }
    }
  } else if (style === 'slate') {
    ctx.fillStyle = '#4e5b6e';
    ctx.fillRect(x0, y0, w, h);

    const tileW = 28;
    const tileH = 18;
    for (let row = 0; row * tileH < h + tileH; row++) {
      const yy = y0 + row * tileH;
      const shift = (row % 2) * (tileW * 0.5);
      for (let xx = x0 - tileW + shift; xx < x0 + w + tileW; xx += tileW) {
        const shade = rng.range(-12, 14);
        const r = clamp(Math.round(84 + shade), 55, 120);
        const g = clamp(Math.round(97 + shade), 68, 134);
        const b = clamp(Math.round(115 + shade), 84, 152);
        ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
        ctx.fillRect(xx + 1, yy + 1, tileW - 2, tileH - 2);
        ctx.fillStyle = 'rgba(220, 232, 245, 0.12)';
        ctx.fillRect(xx + 1, yy + 1, tileW - 2, 2);
        ctx.fillStyle = 'rgba(25, 32, 42, 0.28)';
        ctx.fillRect(xx + 1, yy + tileH - 2, tileW - 2, 2);
      }
    }
  } else {
    // Snow-blanketed Siberian timber roof
    const grad = ctx.createLinearGradient(x0, y0, x0, y0 + h);
    grad.addColorStop(0, '#f4f8fc');
    grad.addColorStop(0.82, '#e4eef7');
    grad.addColorStop(1, '#5a3e2b');
    ctx.fillStyle = grad;
    ctx.fillRect(x0, y0, w, h);

    for (let i = 0; i < 48; i++) {
      ctx.fillStyle = rng.chance(0.55)
        ? 'rgba(255, 255, 255, 0.35)'
        : 'rgba(182, 206, 228, 0.22)';
      ctx.beginPath();
      ctx.ellipse(
        x0 + rng.range(0, w),
        y0 + rng.range(0, h * 0.85),
        rng.range(18, 56),
        rng.range(6, 16),
        rng.range(-0.2, 0.2),
        0,
        Math.PI * 2,
      );
      ctx.fill();
    }
  }

  ctx.restore();
}

/** Standalone 512x512 building facade texture (European / Levant / Timber). */
export function createFacadeTexture(
  style: FacadeStyle,
  seed: number,
): THREE.CanvasTexture | null {
  const c = createCanvas(512, 512);
  if (!c) return null;
  paintFacadeRect(c.ctx, 0, 0, 512, 512, style, new SeededRNG(seed));
  return finalizeTexture(c.canvas, { srgb: true, repeatX: 1, repeatY: 1, anisotropy: 4 });
}

/** Standalone 256x256 roof tile texture (Terracotta / Slate / Snow-Timber). */
export function createRoofTexture(
  style: RoofStyle,
  seed: number,
): THREE.CanvasTexture | null {
  const c = createCanvas(256, 256);
  if (!c) return null;
  paintRoofRect(c.ctx, 0, 0, 256, 256, style, new SeededRNG(seed));
  return finalizeTexture(c.canvas, { srgb: true, repeatX: 1, repeatY: 1, anisotropy: 4 });
}

/**
 * Combined 512x512 building texture atlas:
 * - UV v in [0.02, 0.54] -> facade walls (canvas y: 235..502)
 * - UV v in [0.58, 0.98] -> roof tiles   (canvas y: 10..215)
 * Enables rich textured walls + roofs on an InstancedMesh in a single draw call!
 */
export const ATLAS_WALL_UV = { u0: 0.02, v0: 0.02, u1: 0.98, v1: 0.54 } as const;
export const ATLAS_ROOF_UV = { u0: 0.02, v0: 0.58, u1: 0.98, v1: 0.98 } as const;

export function createBuildingAtlasTexture(
  facadeStyle: FacadeStyle,
  roofStyle: RoofStyle,
  seed: number,
): THREE.CanvasTexture | null {
  const c = createCanvas(512, 512);
  if (!c) return null;
  const rng = new SeededRNG(seed);
  // Top half (canvas y 0..226 => UV v 0.56..1.0): roof
  paintRoofRect(c.ctx, 0, 0, 512, 226, roofStyle, rng);
  // Bottom half (canvas y 226..512 => UV v 0.0..0.56): facade
  paintFacadeRect(c.ctx, 0, 226, 512, 286, facadeStyle, rng);
  return finalizeTexture(c.canvas, { srgb: true, repeatX: 1, repeatY: 1, anisotropy: 4 });
}

/**
 * Seamless 512x512 living water ripple albedo + bump textures for river and sea.
 */
export function createWaterRippleTexture(
  style: WaterStyle,
  seed: number,
  repeatX = 18,
  repeatY = 48,
): TexturePair {
  const size = 512;
  const albedo = createCanvas(size, size);
  const bump = createCanvas(size, size);
  if (!albedo || !bump) {
    return { map: null, bumpMap: null };
  }

  const rng = new SeededRNG(seed);
  const { ctx } = albedo;
  const bctx = bump.ctx;

  // Base water palette
  const grad = ctx.createLinearGradient(0, 0, size, size);
  if (style === 'sea') {
    grad.addColorStop(0, '#1e8aa3');
    grad.addColorStop(0.5, '#26a0b8');
    grad.addColorStop(1, '#1d839c');
  } else {
    grad.addColorStop(0, '#446e82');
    grad.addColorStop(0.5, '#4e7c90');
    grad.addColorStop(1, '#41697c');
  }
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  bctx.fillStyle = '#808080';
  bctx.fillRect(0, 0, size, size);

  // Soft swells & sunlit ripple crests
  for (let i = 0; i < 240; i++) {
    const cx = rng.range(0, size);
    const cy = rng.range(0, size);
    const rx = rng.range(20, 74);
    const ry = rng.range(4, 14);
    const rot = rng.range(-0.18, 0.18);
    const crest = rng.chance(0.55);

    ctx.fillStyle = crest
      ? style === 'sea'
        ? 'rgba(182, 240, 248, 0.16)'
        : 'rgba(248, 224, 188, 0.14)'
      : 'rgba(18, 56, 74, 0.15)';
    fillWrappedEllipse(ctx, size, cx, cy, rx, ry, rot);

    bctx.fillStyle = crest ? 'rgba(232, 232, 232, 0.25)' : 'rgba(42, 42, 42, 0.22)';
    fillWrappedEllipse(bctx, size, cx, cy, rx, ry, rot);
  }

  // Fine shimmering ripple filaments
  for (let i = 0; i < 320; i++) {
    const x = rng.range(0, size);
    const y = rng.range(0, size);
    const len = rng.range(14, 42);
    ctx.strokeStyle = style === 'sea'
      ? 'rgba(222, 250, 255, 0.22)'
      : 'rgba(255, 236, 202, 0.18)';
    ctx.lineWidth = rng.range(0.8, 1.8);
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + len, y + rng.range(-3, 3));
    ctx.stroke();
  }

  return {
    map: finalizeTexture(albedo.canvas, { srgb: true, repeatX, repeatY, anisotropy: 4 }),
    bumpMap: finalizeTexture(bump.canvas, { srgb: false, repeatX, repeatY, anisotropy: 4 }),
  };
}

/**
 * Multi-layered 512x512 crystalline Lake Baikal ice fracture albedo + bump textures.
 */
export function createBaikalIceTexture(seed: number): TexturePair {
  const size = 512;
  const albedo = createCanvas(size, size);
  const bump = createCanvas(size, size);
  if (!albedo || !bump) {
    return { map: null, bumpMap: null };
  }

  const rng = new SeededRNG(seed);
  const { ctx } = albedo;
  const bctx = bump.ctx;

  // Deep translucent cobalt-turquoise frozen lake base
  const grad = ctx.createLinearGradient(0, 0, size, size);
  grad.addColorStop(0, '#72a8c9');
  grad.addColorStop(0.48, '#8dc1de');
  grad.addColorStop(1, '#6a9ec2');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  bctx.fillStyle = '#808080';
  bctx.fillRect(0, 0, size, size);

  // Sub-surface deep turquoise glacial veins
  for (let i = 0; i < 65; i++) {
    const cx = rng.range(0, size);
    const cy = rng.range(0, size);
    const rx = rng.range(32, 110);
    const ry = rng.range(14, 44);
    const rot = rng.range(-0.5, 0.5);
    ctx.fillStyle = rng.chance(0.5)
      ? 'rgba(46, 108, 146, 0.2)'
      : 'rgba(170, 224, 245, 0.18)';
    fillWrappedEllipse(ctx, size, cx, cy, rx, ry, rot);
  }

  // Wind-swept surface frost & snow drifts
  for (let i = 0; i < 58; i++) {
    const cx = rng.range(0, size);
    const cy = rng.range(0, size);
    const rx = rng.range(24, 98);
    const ry = rng.range(8, 28);
    const rot = rng.range(-0.28, 0.28);
    ctx.fillStyle = 'rgba(238, 246, 253, 0.26)';
    fillWrappedEllipse(ctx, size, cx, cy, rx, ry, rot);
    bctx.fillStyle = 'rgba(185, 185, 185, 0.22)';
    fillWrappedEllipse(bctx, size, cx, cy, rx, ry, rot);
  }

  // Deep + crisp surface branching Baikal pressure fractures
  for (let i = 0; i < 48; i++) {
    let x = rng.range(0, size);
    let y = rng.range(0, size);
    let angle = rng.range(0, Math.PI * 2);
    const steps = rng.int(7, 16);
    const isBrightCrack = rng.chance(0.62);
    ctx.strokeStyle = isBrightCrack
      ? 'rgba(238, 250, 255, 0.72)'
      : 'rgba(42, 92, 128, 0.52)';
    ctx.lineWidth = rng.range(0.8, 2.3);
    bctx.strokeStyle = isBrightCrack ? 'rgba(245, 245, 245, 0.7)' : 'rgba(28, 28, 28, 0.65)';
    bctx.lineWidth = ctx.lineWidth + 0.6;

    ctx.beginPath();
    bctx.beginPath();
    ctx.moveTo(x, y);
    bctx.moveTo(x, y);
    for (let s = 0; s < steps; s++) {
      angle += rng.range(-0.48, 0.48);
      const stepLen = rng.range(12, 32);
      x += Math.cos(angle) * stepLen;
      y += Math.sin(angle) * stepLen;
      ctx.lineTo(x, y);
      bctx.lineTo(x, y);
    }
    ctx.stroke();
    bctx.stroke();
  }

  return {
    map: finalizeTexture(albedo.canvas, { srgb: true, repeatX: 16, repeatY: 36, anisotropy: 4 }),
    bumpMap: finalizeTexture(bump.canvas, { srgb: false, repeatX: 16, repeatY: 36, anisotropy: 4 }),
  };
}
