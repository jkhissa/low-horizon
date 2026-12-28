import type { HUDState } from '../../contracts';

const SVG_NS = 'http://www.w3.org/2000/svg';
const RAD_TO_DEG = 180 / Math.PI;
const PITCH_PX_PER_DEG = 4.2;
const HDG_PX_PER_DEG = 4.4;
const INVERTED_THRESHOLD_RAD = (115 * Math.PI) / 180;

function normalizeDeg(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

function shortestAngleDiffDeg(target: number, current: number): number {
  let diff = ((target - current + 540) % 360) - 180;
  if (diff < -180) diff += 360;
  return diff;
}

/**
 * 1980s Soviet green vector HUD for MiG-29 "Fulcrum".
 * Features:
 * - Central SVG pitch ladder & horizon line rotating with bank and translating with pitch
 * - Top scrolling heading tape with destination bearing caret
 * - Airspeed (km/h) & Radar Altitude (m) with gentle pulse below 25 m AGL
 * - Throttle bar (+ afterburner highlight) & destination distance readout
 */
export class MigVectorHud {
  readonly root: HTMLDivElement;

  private readonly headingTrack: SVGGElement;
  private readonly headingNumText: SVGTextElement;
  private readonly bearingCaret: SVGGElement;
  private readonly ladderGroup: SVGGElement;
  private readonly invBadgeEl: HTMLDivElement;
  private readonly speedValEl: HTMLDivElement;
  private readonly altBoxEl: HTMLDivElement;
  private readonly altValEl: HTMLDivElement;
  private readonly lowAltWarnEl: HTMLDivElement;
  private readonly throttleLabelEl: HTMLDivElement;
  private readonly throttleFillEl: HTMLDivElement;
  private readonly distValEl: HTMLDivElement;
  private readonly bearingValEl: HTMLDivElement;

  constructor() {
    this.root = document.createElement('div');
    this.root.className = 'lh-mig-hud lh-hidden';
    this.root.dataset.testid = 'hud-mig29';

    // 1. Top Heading Tape + Bearing Caret
    const headingWrap = document.createElement('div');
    headingWrap.className = 'lh-mig-heading-wrap';

    const hdgSvg = document.createElementNS(SVG_NS, 'svg');
    hdgSvg.setAttribute('viewBox', '0 0 360 54');
    hdgSvg.style.width = '100%';
    hdgSvg.style.height = '100%';

    const defs = document.createElementNS(SVG_NS, 'defs');
    const clip = document.createElementNS(SVG_NS, 'clipPath');
    clip.setAttribute('id', 'lh-mig-hdg-clip');
    const clipRect = document.createElementNS(SVG_NS, 'rect');
    clipRect.setAttribute('x', '10');
    clipRect.setAttribute('y', '0');
    clipRect.setAttribute('width', '340');
    clipRect.setAttribute('height', '44');
    clip.appendChild(clipRect);
    defs.appendChild(clip);
    hdgSvg.appendChild(defs);

    // Baseline
    const baseLine = document.createElementNS(SVG_NS, 'line');
    baseLine.setAttribute('x1', '14');
    baseLine.setAttribute('y1', '34');
    baseLine.setAttribute('x2', '346');
    baseLine.setAttribute('y2', '34');
    baseLine.setAttribute('stroke', '#58ff8a');
    baseLine.setAttribute('stroke-width', '1.2');
    baseLine.setAttribute('stroke-opacity', '0.75');
    hdgSvg.appendChild(baseLine);

    // Scrolling tick track (-90..450 deg so wrapping around 0/360 is seamless)
    const clippedGroup = document.createElementNS(SVG_NS, 'g');
    clippedGroup.setAttribute('clip-path', 'url(#lh-mig-hdg-clip)');
    this.headingTrack = document.createElementNS(SVG_NS, 'g');
    const cardinals: Record<number, string> = { 0: 'N', 90: 'E', 180: 'S', 270: 'W' };

    for (let deg = -90; deg <= 450; deg += 5) {
      const x = deg * HDG_PX_PER_DEG;
      const isMajor = deg % 10 === 0;
      const tick = document.createElementNS(SVG_NS, 'line');
      tick.setAttribute('x1', String(x));
      tick.setAttribute('x2', String(x));
      tick.setAttribute('y1', '34');
      tick.setAttribute('y2', isMajor ? '24' : '29');
      tick.setAttribute('stroke', '#58ff8a');
      tick.setAttribute('stroke-width', isMajor ? '1.4' : '1');
      this.headingTrack.appendChild(tick);

      if (deg % 30 === 0) {
        const norm = normalizeDeg(deg);
        const label = document.createElementNS(SVG_NS, 'text');
        label.setAttribute('x', String(x));
        label.setAttribute('y', '18');
        label.setAttribute('text-anchor', 'middle');
        label.setAttribute('fill', '#58ff8a');
        label.setAttribute('font-size', '11');
        label.setAttribute('font-family', 'monospace');
        label.textContent = cardinals[norm] ?? String(norm / 10).padStart(2, '0');
        this.headingTrack.appendChild(label);
      }
    }
    clippedGroup.appendChild(this.headingTrack);
    hdgSvg.appendChild(clippedGroup);

    // Destination bearing caret
    this.bearingCaret = document.createElementNS(SVG_NS, 'g');
    const caret = document.createElementNS(SVG_NS, 'polygon');
    caret.setAttribute('points', '0,35 -6,45 6,45');
    caret.setAttribute('fill', '#ffe27a');
    caret.setAttribute('stroke', '#58ff8a');
    caret.setAttribute('stroke-width', '0.9');
    this.bearingCaret.appendChild(caret);
    hdgSvg.appendChild(this.bearingCaret);

    // Center lubber box
    const lubber = document.createElementNS(SVG_NS, 'polygon');
    lubber.setAttribute('points', '180,34 175,26 185,26');
    lubber.setAttribute('fill', '#58ff8a');
    hdgSvg.appendChild(lubber);

    const hdgBox = document.createElementNS(SVG_NS, 'rect');
    hdgBox.setAttribute('x', '159');
    hdgBox.setAttribute('y', '37');
    hdgBox.setAttribute('width', '42');
    hdgBox.setAttribute('height', '16');
    hdgBox.setAttribute('fill', 'rgba(6, 20, 12, 0.72)');
    hdgBox.setAttribute('stroke', '#58ff8a');
    hdgBox.setAttribute('stroke-width', '1.1');
    hdgSvg.appendChild(hdgBox);

    this.headingNumText = document.createElementNS(SVG_NS, 'text');
    this.headingNumText.setAttribute('x', '180');
    this.headingNumText.setAttribute('y', '49');
    this.headingNumText.setAttribute('text-anchor', 'middle');
    this.headingNumText.setAttribute('fill', '#58ff8a');
    this.headingNumText.setAttribute('font-size', '11');
    this.headingNumText.setAttribute('font-weight', '700');
    this.headingNumText.setAttribute('font-family', 'monospace');
    this.headingNumText.textContent = '000';
    hdgSvg.appendChild(this.headingNumText);

    headingWrap.appendChild(hdgSvg);

    // 2. Central Pitch Ladder + Fixed Aircraft Bore-Sight Reticle
    const centerSvg = document.createElementNS(SVG_NS, 'svg');
    centerSvg.setAttribute('viewBox', '-200 -150 400 300');
    centerSvg.classList.add('lh-mig-center-svg');

    const centerDefs = document.createElementNS(SVG_NS, 'defs');
    const ladderClip = document.createElementNS(SVG_NS, 'clipPath');
    ladderClip.setAttribute('id', 'lh-mig-ladder-clip');
    const ladderClipRect = document.createElementNS(SVG_NS, 'rect');
    ladderClipRect.setAttribute('x', '-155');
    ladderClipRect.setAttribute('y', '-120');
    ladderClipRect.setAttribute('width', '310');
    ladderClipRect.setAttribute('height', '240');
    ladderClip.appendChild(ladderClipRect);
    centerDefs.appendChild(ladderClip);
    centerSvg.appendChild(centerDefs);

    const ladderClipWrap = document.createElementNS(SVG_NS, 'g');
    ladderClipWrap.setAttribute('clip-path', 'url(#lh-mig-ladder-clip)');
    this.ladderGroup = document.createElementNS(SVG_NS, 'g');

    // Horizon line (0 deg)
    const horizonL = document.createElementNS(SVG_NS, 'line');
    horizonL.setAttribute('x1', '-130');
    horizonL.setAttribute('x2', '-28');
    horizonL.setAttribute('y1', '0');
    horizonL.setAttribute('y2', '0');
    horizonL.setAttribute('stroke', '#58ff8a');
    horizonL.setAttribute('stroke-width', '1.8');

    const horizonR = document.createElementNS(SVG_NS, 'line');
    horizonR.setAttribute('x1', '28');
    horizonR.setAttribute('x2', '130');
    horizonR.setAttribute('y1', '0');
    horizonR.setAttribute('y2', '0');
    horizonR.setAttribute('stroke', '#58ff8a');
    horizonR.setAttribute('stroke-width', '1.8');

    this.ladderGroup.append(horizonL, horizonR);

    // Pitch rungs every 10 deg across full aerobatic range (-80 to +80)
    for (let deg = -80; deg <= 80; deg += 10) {
      if (deg === 0) continue;
      const y = -deg * PITCH_PX_PER_DEG;
      const isNeg = deg < 0;
      const rungW = Math.abs(deg) >= 60 ? 54 : 66;
      const gap = 28;
      const hook = isNeg ? -7 : 7;

      const leftRung = document.createElementNS(SVG_NS, 'path');
      leftRung.setAttribute('d', `M ${-rungW} ${y + hook} L ${-rungW} ${y} L ${-gap} ${y}`);
      leftRung.setAttribute('fill', 'none');
      leftRung.setAttribute('stroke', '#58ff8a');
      leftRung.setAttribute('stroke-width', '1.3');
      if (isNeg) leftRung.setAttribute('stroke-dasharray', '6 4');

      const rightRung = document.createElementNS(SVG_NS, 'path');
      rightRung.setAttribute('d', `M ${gap} ${y} L ${rungW} ${y} L ${rungW} ${y + hook}`);
      rightRung.setAttribute('fill', 'none');
      rightRung.setAttribute('stroke', '#58ff8a');
      rightRung.setAttribute('stroke-width', '1.3');
      if (isNeg) rightRung.setAttribute('stroke-dasharray', '6 4');

      const lbl = document.createElementNS(SVG_NS, 'text');
      lbl.setAttribute('x', String(rungW + 8));
      lbl.setAttribute('y', String(y + 4));
      lbl.setAttribute('fill', '#58ff8a');
      lbl.setAttribute('font-size', '10');
      lbl.setAttribute('font-family', 'monospace');
      lbl.textContent = String(Math.abs(deg));

      this.ladderGroup.append(leftRung, rightRung, lbl);
    }

    ladderClipWrap.appendChild(this.ladderGroup);
    centerSvg.appendChild(ladderClipWrap);

    // Fixed central aircraft watermark (W-reticle)
    const reticle = document.createElementNS(SVG_NS, 'path');
    reticle.setAttribute('d', 'M -24 0 L -9 0 L -4 6 L 0 0 L 4 6 L 9 0 L 24 0');
    reticle.setAttribute('fill', 'none');
    reticle.setAttribute('stroke', '#58ff8a');
    reticle.setAttribute('stroke-width', '2');
    centerSvg.appendChild(reticle);

    const centerDot = document.createElementNS(SVG_NS, 'circle');
    centerDot.setAttribute('cx', '0');
    centerDot.setAttribute('cy', '0');
    centerDot.setAttribute('r', '2');
    centerDot.setAttribute('fill', '#58ff8a');
    centerSvg.appendChild(centerDot);

    // Subtle inverted-flight indicator shown when |roll| > 115 deg
    this.invBadgeEl = document.createElement('div');
    this.invBadgeEl.className = 'lh-mig-inv-badge lh-hidden';
    this.invBadgeEl.dataset.testid = 'hud-mig-inv';
    this.invBadgeEl.textContent = 'INV';

    // 3. Left Airspeed Box (km/h)
    const speedBox = document.createElement('div');
    speedBox.className = 'lh-mig-readout lh-mig-readout-left';
    const spdLbl = document.createElement('div');
    spdLbl.className = 'lh-mig-label';
    spdLbl.textContent = 'IAS';
    this.speedValEl = document.createElement('div');
    this.speedValEl.className = 'lh-mig-value';
    this.speedValEl.textContent = '288';
    const spdUnit = document.createElement('div');
    spdUnit.className = 'lh-mig-unit';
    spdUnit.textContent = 'KM/H';
    speedBox.append(spdLbl, this.speedValEl, spdUnit);

    // 4. Right Radar Altitude Box (m AGL, pulse < 25m)
    this.altBoxEl = document.createElement('div');
    this.altBoxEl.className = 'lh-mig-readout lh-mig-readout-right';
    const altLbl = document.createElement('div');
    altLbl.className = 'lh-mig-label';
    altLbl.textContent = 'R-ALT';
    this.altValEl = document.createElement('div');
    this.altValEl.className = 'lh-mig-value';
    this.altValEl.textContent = '75';
    const altUnit = document.createElement('div');
    altUnit.className = 'lh-mig-unit';
    altUnit.textContent = 'M AGL';
    this.lowAltWarnEl = document.createElement('div');
    this.lowAltWarnEl.className = 'lh-mig-low-warn lh-hidden';
    this.lowAltWarnEl.textContent = 'LOW ALT';
    this.altBoxEl.append(altLbl, this.altValEl, altUnit, this.lowAltWarnEl);

    // 5. Bottom-Left Throttle / Afterburner indicator
    const bottomLeft = document.createElement('div');
    bottomLeft.className = 'lh-mig-bottom-left';
    this.throttleLabelEl = document.createElement('div');
    this.throttleLabelEl.textContent = 'THR 50%';
    const bar = document.createElement('div');
    bar.className = 'lh-mig-throttle-bar';
    this.throttleFillEl = document.createElement('div');
    this.throttleFillEl.className = 'lh-mig-throttle-fill';
    this.throttleFillEl.style.width = '50%';
    bar.appendChild(this.throttleFillEl);
    bottomLeft.append(this.throttleLabelEl, bar);

    // 6. Bottom-Right Destination Distance & Bearing
    const bottomRight = document.createElement('div');
    bottomRight.className = 'lh-mig-bottom-right';
    const dstLbl = document.createElement('div');
    dstLbl.className = 'lh-mig-label';
    dstLbl.textContent = 'BEACON DIST';
    this.distValEl = document.createElement('div');
    this.distValEl.className = 'lh-mig-dist-val';
    this.distValEl.textContent = '7.4 km';
    this.bearingValEl = document.createElement('div');
    this.bearingValEl.className = 'lh-mig-unit';
    this.bearingValEl.textContent = 'BRG 000°';
    bottomRight.append(dstLbl, this.distValEl, this.bearingValEl);

    this.root.append(
      headingWrap,
      centerSvg,
      this.invBadgeEl,
      speedBox,
      this.altBoxEl,
      bottomLeft,
      bottomRight,
    );
  }

  setVisible(visible: boolean): void {
    this.root.classList.toggle('lh-hidden', !visible);
  }

  update(hud: Readonly<HUDState>): void {
    const hdg = normalizeDeg(hud.headingDeg);
    const brg = normalizeDeg(hud.beaconBearingDeg);

    // Heading tape translation: center (x=180) aligns with current heading
    const tx = 180 - hdg * HDG_PX_PER_DEG;
    this.headingTrack.setAttribute('transform', `translate(${tx.toFixed(1)}, 0)`);
    this.headingNumText.textContent = String(Math.round(hdg) % 360).padStart(3, '0');

    // Bearing caret clamped within tape bounds [22, 338]
    const diff = shortestAngleDiffDeg(brg, hdg);
    const caretX = Math.max(22, Math.min(338, 180 + diff * HDG_PX_PER_DEG));
    this.bearingCaret.setAttribute('transform', `translate(${caretX.toFixed(1)}, 0)`);

    // Full 360° pitch ladder: bank rotates horizon opposite to aircraft roll; nose-up pushes horizon down
    const rollDeg = -hud.rollRad * RAD_TO_DEG;
    const pitchPx = hud.pitchRad * RAD_TO_DEG * PITCH_PX_PER_DEG;
    this.ladderGroup.setAttribute(
      'transform',
      `rotate(${rollDeg.toFixed(2)}) translate(0, ${pitchPx.toFixed(2)})`,
    );

    const isInverted = Math.abs(hud.rollRad) > INVERTED_THRESHOLD_RAD;
    this.invBadgeEl.classList.toggle('lh-hidden', !isInverted);

    // Numeric readouts
    this.speedValEl.textContent = String(Math.max(0, Math.round(hud.airspeedKmh)));
    this.altValEl.textContent = String(Math.max(0, Math.round(hud.altitudeM)));

    const isLowAlt = hud.lowAltWarning || hud.altitudeM < 25;
    this.altBoxEl.classList.toggle('is-low-alt', isLowAlt);
    this.lowAltWarnEl.classList.toggle('lh-hidden', !isLowAlt);

    const thrPct = Math.round(Math.max(0, Math.min(1, hud.throttle)) * 100);
    this.throttleLabelEl.textContent = hud.afterburner ? `FORSAZH ${thrPct}%` : `THR ${thrPct}%`;
    this.throttleFillEl.style.width = `${thrPct}%`;
    this.throttleFillEl.classList.toggle('is-ab', hud.afterburner);

    const distKm = Math.max(0, hud.beaconDistanceM / 1000);
    this.distValEl.textContent = `${distKm.toFixed(1)} km`;
    this.bearingValEl.textContent = `BRG ${String(Math.round(brg) % 360).padStart(3, '0')}°`;
  }
}
