import type { HUDState } from '../../contracts';

const SVG_NS = 'http://www.w3.org/2000/svg';

function normalizeDeg(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

/**
 * Vintage Soviet utility analog round dial cluster for Antonov An-2 "Kukuruznik".
 * Styled in warm cream/amber bakelite tones along the lower corner:
 * - Airspeed dial (0..200 km/h)
 * - Altimeter dial (0..500 m AGL, low-alt highlight below 25 m)
 * - Compass dial (rotating card + destination bearing needle)
 * - Right-corner brass/bakelite destination distance & throttle plate
 */
export class An2AnalogHud {
  readonly root: HTMLDivElement;

  private readonly speedNeedle: SVGLineElement;
  private readonly speedNumText: SVGTextElement;
  private readonly altSvg: SVGSVGElement;
  private readonly altNeedle: SVGLineElement;
  private readonly altNumText: SVGTextElement;
  private readonly compassCard: SVGGElement;
  private readonly beaconNeedle: SVGGElement;
  private readonly distValEl: HTMLDivElement;
  private readonly thrValEl: HTMLSpanElement;
  private readonly brgValEl: HTMLSpanElement;
  private readonly skimTagEl: HTMLDivElement;

  constructor() {
    this.root = document.createElement('div');
    this.root.className = 'lh-an2-hud lh-hidden';
    this.root.dataset.testid = 'hud-an2';

    const cluster = document.createElement('div');
    cluster.className = 'lh-an2-cluster';

    // 1. Airspeed Dial (0..200 km/h)
    const speedDial = createBaseDial('KM/H', 'IAS', [0, 40, 80, 120, 160, 200]);
    this.speedNeedle = speedDial.needle;
    this.speedNumText = speedDial.numText;

    // 2. Altitude Dial (0..500 m)
    const altDial = createBaseDial('M AGL', 'ALT', [0, 100, 200, 300, 400, 500]);
    this.altSvg = altDial.svg;
    this.altNeedle = altDial.needle;
    this.altNumText = altDial.numText;

    // 3. Compass Dial with Destination Needle
    const compassDial = createCompassDial();
    this.compassCard = compassDial.cardGroup;
    this.beaconNeedle = compassDial.beaconNeedle;

    cluster.append(speedDial.svg, altDial.svg, compassDial.svg);

    // 4. Right-hand Destination & Throttle Plate
    const plate = document.createElement('div');
    plate.className = 'lh-an2-side-plate';

    const plateLbl = document.createElement('div');
    plateLbl.className = 'lh-an2-plate-label';
    plateLbl.textContent = 'Destination';

    this.distValEl = document.createElement('div');
    this.distValEl.className = 'lh-an2-plate-dist';
    this.distValEl.textContent = '8.0 km';

    const sub = document.createElement('div');
    sub.className = 'lh-an2-plate-sub';
    this.brgValEl = document.createElement('span');
    this.brgValEl.textContent = 'BRG 000°';
    this.thrValEl = document.createElement('span');
    this.thrValEl.textContent = 'THR 58%';
    sub.append(this.brgValEl, this.thrValEl);

    this.skimTagEl = document.createElement('div');
    this.skimTagEl.className = 'lh-an2-skim-tag lh-hidden';
    this.skimTagEl.textContent = 'Low Skim';

    plate.append(plateLbl, this.distValEl, sub, this.skimTagEl);

    this.root.append(cluster, plate);
  }

  setVisible(visible: boolean): void {
    this.root.classList.toggle('lh-hidden', !visible);
  }

  update(hud: Readonly<HUDState>): void {
    // Airspeed needle: -135 deg (0 km/h) -> +135 deg (200 km/h)
    const clampedKmh = Math.max(0, Math.min(200, hud.airspeedKmh));
    const speedAngle = -135 + (clampedKmh / 200) * 270;
    this.speedNeedle.setAttribute('transform', `rotate(${speedAngle.toFixed(1)} 60 60)`);
    this.speedNumText.textContent = String(Math.max(0, Math.round(hud.airspeedKmh)));

    // Altitude needle: -135 deg (0 m) -> +135 deg (500 m)
    const clampedAlt = Math.max(0, Math.min(500, hud.altitudeM));
    const altAngle = -135 + (clampedAlt / 500) * 270;
    this.altNeedle.setAttribute('transform', `rotate(${altAngle.toFixed(1)} 60 60)`);
    this.altNumText.textContent = String(Math.max(0, Math.round(hud.altitudeM)));
    this.altSvg.classList.toggle('is-low-alt', hud.lowAltWarning || hud.altitudeM < 25);

    // Compass: rotate dial card by -heading so current heading is at top (12 o'clock)
    const hdg = normalizeDeg(hud.headingDeg);
    const brg = normalizeDeg(hud.beaconBearingDeg);
    const relBrg = normalizeDeg(brg - hdg);
    this.compassCard.setAttribute('transform', `rotate(${(-hdg).toFixed(1)} 60 60)`);
    this.beaconNeedle.setAttribute('transform', `rotate(${relBrg.toFixed(1)} 60 60)`);

    // Side plate
    const distKm = Math.max(0, hud.beaconDistanceM / 1000);
    this.distValEl.textContent = `${distKm.toFixed(1)} km`;
    this.brgValEl.textContent = `BRG ${String(Math.round(brg) % 360).padStart(3, '0')}°`;
    this.thrValEl.textContent = `THR ${Math.round(Math.max(0, Math.min(1, hud.throttle)) * 100)}%`;
    this.skimTagEl.classList.toggle('lh-hidden', !hud.skimming && hud.altitudeM >= 25);
  }
}

function createBaseDial(
  unitLabel: string,
  titleLabel: string,
  ticks: readonly number[],
): { svg: SVGSVGElement; needle: SVGLineElement; numText: SVGTextElement } {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 120 120');
  svg.classList.add('lh-an2-dial');

  // Outer bakelite bezel
  const outer = document.createElementNS(SVG_NS, 'circle');
  outer.setAttribute('cx', '60');
  outer.setAttribute('cy', '60');
  outer.setAttribute('r', '57');
  outer.setAttribute('fill', '#2a1f16');
  outer.setAttribute('stroke', '#8c6945');
  outer.setAttribute('stroke-width', '3');
  svg.appendChild(outer);

  // Cream dial face
  const face = document.createElementNS(SVG_NS, 'circle');
  face.setAttribute('cx', '60');
  face.setAttribute('cy', '60');
  face.setAttribute('r', '50');
  face.setAttribute('fill', '#f3e5c6');
  face.setAttribute('stroke', '#5e442c');
  face.setAttribute('stroke-width', '1.5');
  svg.appendChild(face);

  // Ticks & labels spanning -135..+135 deg
  const count = ticks.length - 1;
  for (let i = 0; i <= count * 2; i++) {
    const frac = i / (count * 2);
    const deg = -135 + frac * 270;
    const rad = ((deg - 90) * Math.PI) / 180;
    const isMajor = i % 2 === 0;
    const r1 = 46;
    const r2 = isMajor ? 38 : 41;

    const tick = document.createElementNS(SVG_NS, 'line');
    tick.setAttribute('x1', (60 + Math.cos(rad) * r1).toFixed(1));
    tick.setAttribute('y1', (60 + Math.sin(rad) * r1).toFixed(1));
    tick.setAttribute('x2', (60 + Math.cos(rad) * r2).toFixed(1));
    tick.setAttribute('y2', (60 + Math.sin(rad) * r2).toFixed(1));
    tick.setAttribute('stroke', '#3b291a');
    tick.setAttribute('stroke-width', isMajor ? '1.8' : '1');
    svg.appendChild(tick);

    if (isMajor) {
      const val = ticks[i / 2];
      const lbl = document.createElementNS(SVG_NS, 'text');
      const rl = 30;
      lbl.setAttribute('x', (60 + Math.cos(rad) * rl).toFixed(1));
      lbl.setAttribute('y', (60 + Math.sin(rad) * rl + 3).toFixed(1));
      lbl.setAttribute('text-anchor', 'middle');
      lbl.setAttribute('fill', '#3b291a');
      lbl.setAttribute('font-size', '8.5');
      lbl.setAttribute('font-weight', '700');
      lbl.setAttribute('font-family', 'sans-serif');
      lbl.textContent = String(val ?? '');
      svg.appendChild(lbl);
    }
  }

  // Title & numeric window
  const title = document.createElementNS(SVG_NS, 'text');
  title.setAttribute('x', '60');
  title.setAttribute('y', '45');
  title.setAttribute('text-anchor', 'middle');
  title.setAttribute('fill', '#735334');
  title.setAttribute('font-size', '8');
  title.setAttribute('font-weight', '700');
  title.setAttribute('font-family', 'sans-serif');
  title.textContent = titleLabel;
  svg.appendChild(title);

  const numText = document.createElementNS(SVG_NS, 'text');
  numText.setAttribute('x', '60');
  numText.setAttribute('y', '91');
  numText.setAttribute('text-anchor', 'middle');
  numText.setAttribute('fill', '#2d1e12');
  numText.setAttribute('font-size', '11');
  numText.setAttribute('font-weight', '700');
  numText.setAttribute('font-family', 'monospace');
  numText.textContent = '0';
  svg.appendChild(numText);

  const unit = document.createElementNS(SVG_NS, 'text');
  unit.setAttribute('x', '60');
  unit.setAttribute('y', '101');
  unit.setAttribute('text-anchor', 'middle');
  unit.setAttribute('fill', '#735334');
  unit.setAttribute('font-size', '7');
  unit.setAttribute('font-weight', '700');
  unit.setAttribute('font-family', 'sans-serif');
  unit.textContent = unitLabel;
  svg.appendChild(unit);

  // Amber/crimson needle
  const needle = document.createElementNS(SVG_NS, 'line');
  needle.setAttribute('x1', '60');
  needle.setAttribute('y1', '66');
  needle.setAttribute('x2', '60');
  needle.setAttribute('y2', '18');
  needle.setAttribute('stroke', '#b53a24');
  needle.setAttribute('stroke-width', '2.5');
  needle.setAttribute('stroke-linecap', 'round');
  svg.appendChild(needle);

  const cap = document.createElementNS(SVG_NS, 'circle');
  cap.setAttribute('cx', '60');
  cap.setAttribute('cy', '60');
  cap.setAttribute('r', '5');
  cap.setAttribute('fill', '#3a2718');
  cap.setAttribute('stroke', '#c4965b');
  cap.setAttribute('stroke-width', '1.2');
  svg.appendChild(cap);

  return { svg, needle, numText };
}

function createCompassDial(): {
  svg: SVGSVGElement;
  cardGroup: SVGGElement;
  beaconNeedle: SVGGElement;
} {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 120 120');
  svg.classList.add('lh-an2-dial');

  const outer = document.createElementNS(SVG_NS, 'circle');
  outer.setAttribute('cx', '60');
  outer.setAttribute('cy', '60');
  outer.setAttribute('r', '57');
  outer.setAttribute('fill', '#2a1f16');
  outer.setAttribute('stroke', '#8c6945');
  outer.setAttribute('stroke-width', '3');
  svg.appendChild(outer);

  const face = document.createElementNS(SVG_NS, 'circle');
  face.setAttribute('cx', '60');
  face.setAttribute('cy', '60');
  face.setAttribute('r', '50');
  face.setAttribute('fill', '#221a14');
  face.setAttribute('stroke', '#a37b4b');
  face.setAttribute('stroke-width', '1.5');
  svg.appendChild(face);

  // Rotating compass rose card
  const cardGroup = document.createElementNS(SVG_NS, 'g');
  const cardinals: Array<[number, string]> = [
    [0, 'N'],
    [90, 'E'],
    [180, 'S'],
    [270, 'W'],
  ];

  for (let deg = 0; deg < 360; deg += 15) {
    const rad = ((deg - 90) * Math.PI) / 180;
    const isMajor = deg % 30 === 0;
    const r1 = 46;
    const r2 = isMajor ? 38 : 42;
    const tick = document.createElementNS(SVG_NS, 'line');
    tick.setAttribute('x1', (60 + Math.cos(rad) * r1).toFixed(1));
    tick.setAttribute('y1', (60 + Math.sin(rad) * r1).toFixed(1));
    tick.setAttribute('x2', (60 + Math.cos(rad) * r2).toFixed(1));
    tick.setAttribute('y2', (60 + Math.sin(rad) * r2).toFixed(1));
    tick.setAttribute('stroke', deg === 0 ? '#e6a855' : '#ead8b4');
    tick.setAttribute('stroke-width', isMajor ? '1.6' : '0.9');
    cardGroup.appendChild(tick);
  }

  for (const [deg, text] of cardinals) {
    const rad = ((deg - 90) * Math.PI) / 180;
    const lbl = document.createElementNS(SVG_NS, 'text');
    lbl.setAttribute('x', (60 + Math.cos(rad) * 29).toFixed(1));
    lbl.setAttribute('y', (60 + Math.sin(rad) * 29 + 3.5).toFixed(1));
    lbl.setAttribute('text-anchor', 'middle');
    lbl.setAttribute('fill', deg === 0 ? '#f5b349' : '#f4e4c4');
    lbl.setAttribute('font-size', '10');
    lbl.setAttribute('font-weight', '700');
    lbl.setAttribute('font-family', 'sans-serif');
    lbl.textContent = text;
    cardGroup.appendChild(lbl);
  }
  svg.appendChild(cardGroup);

  // Destination bearing needle (amber pointer)
  const beaconNeedle = document.createElementNS(SVG_NS, 'g');
  const arrow = document.createElementNS(SVG_NS, 'polygon');
  arrow.setAttribute('points', '60,20 55,34 60,31 65,34');
  arrow.setAttribute('fill', '#f5b349');
  const shaft = document.createElementNS(SVG_NS, 'line');
  shaft.setAttribute('x1', '60');
  shaft.setAttribute('y1', '72');
  shaft.setAttribute('x2', '60');
  shaft.setAttribute('y2', '28');
  shaft.setAttribute('stroke', '#f5b349');
  shaft.setAttribute('stroke-width', '2');
  beaconNeedle.append(shaft, arrow);
  svg.appendChild(beaconNeedle);

  // Fixed lubber triangle at 12 o'clock
  const lubber = document.createElementNS(SVG_NS, 'polygon');
  lubber.setAttribute('points', '60,9 56,16 64,16');
  lubber.setAttribute('fill', '#d94d34');
  svg.appendChild(lubber);

  // Center aircraft silhouette
  const cap = document.createElementNS(SVG_NS, 'circle');
  cap.setAttribute('cx', '60');
  cap.setAttribute('cy', '60');
  cap.setAttribute('r', '4');
  cap.setAttribute('fill', '#c4965b');
  svg.appendChild(cap);

  return { svg, cardGroup, beaconNeedle };
}
