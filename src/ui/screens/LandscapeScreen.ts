import type { AircraftConfig, AircraftId, BiomeId, BiomeMeta, UICallbacks } from '../../contracts';

const SVG_NS = 'http://www.w3.org/2000/svg';

export class LandscapeScreen {
  readonly root: HTMLDivElement;
  private readonly cards = new Map<BiomeId, HTMLButtonElement>();
  private readonly summaryEl: HTMLDivElement;
  private readonly aircraftById = new Map<AircraftId, AircraftConfig>();
  private readonly biomeById = new Map<BiomeId, BiomeMeta>();

  constructor(
    aircraftList: readonly AircraftConfig[],
    biomeList: readonly BiomeMeta[],
    callbacks: UICallbacks,
  ) {
    for (const a of aircraftList) this.aircraftById.set(a.id, a);
    for (const b of biomeList) this.biomeById.set(b.id, b);

    this.root = document.createElement('div');
    this.root.className = 'lh-screen lh-landscape';
    this.root.dataset.testid = 'screen-landscape';

    // Header
    const header = document.createElement('div');
    header.className = 'lh-landscape-header';

    const titleWrap = document.createElement('div');
    titleWrap.innerHTML = `
      <div class="lh-kicker">Low Horizon · Flight Plan</div>
      <h1 class="lh-title">Choose a Scenic Corridor</h1>
      <p class="lh-subtitle">Deterministic low-altitude A → B routes with distinctive terrain, lighting, and destination beacons.</p>
    `;

    const backBtn = document.createElement('button');
    backBtn.type = 'button';
    backBtn.className = 'lh-btn lh-btn-ghost lh-interactive';
    backBtn.dataset.testid = 'btn-back-hangar';
    backBtn.textContent = '← Back to Hangar';
    backBtn.addEventListener('click', () => callbacks.onBackToHangar());

    header.append(titleWrap, backBtn);

    // 3-card biome grid
    const grid = document.createElement('div');
    grid.className = 'lh-biome-grid lh-interactive';

    for (const biome of biomeList) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'lh-biome-card';
      card.dataset.testid = `biome-card-${biome.id}`;

      const art = document.createElement('div');
      art.className = 'lh-biome-art';
      art.appendChild(createBiomeSilhouetteSvg(biome));

      const swatches = document.createElement('div');
      swatches.className = 'lh-biome-swatches';
      for (const hex of biome.paletteHex) {
        const dot = document.createElement('span');
        dot.className = 'lh-swatch';
        dot.style.backgroundColor = hex;
        swatches.appendChild(dot);
      }
      art.appendChild(swatches);

      const km = (biome.corridorLengthM / 1000).toFixed(1);
      const body = document.createElement('div');
      body.className = 'lh-biome-body';
      body.innerHTML = `
        <div class="lh-biome-mood">${escapeHtml(biome.lightingMood)}</div>
        <div class="lh-biome-title">${escapeHtml(biome.title)}</div>
        <div class="lh-biome-sub">${escapeHtml(biome.subtitle)}</div>
        <div class="lh-biome-meta">
          <span>${escapeHtml(biome.terrainProfile)}</span>
          <strong>${km} km</strong>
        </div>
      `;

      card.append(art, body);
      card.addEventListener('click', () => callbacks.onSelectBiome(biome.id));

      this.cards.set(biome.id, card);
      grid.appendChild(card);
    }

    // Footer
    const footer = document.createElement('div');
    footer.className = 'lh-landscape-footer lh-interactive';

    this.summaryEl = document.createElement('div');
    this.summaryEl.className = 'lh-selected-summary';

    const launchBtn = document.createElement('button');
    launchBtn.type = 'button';
    launchBtn.className = 'lh-btn lh-btn-primary';
    launchBtn.dataset.testid = 'btn-launch-flight';
    launchBtn.textContent = 'Take Off →';
    launchBtn.addEventListener('click', () => callbacks.onLaunchFlight());

    footer.append(this.summaryEl, launchBtn);

    this.root.append(header, grid, footer);
  }

  setVisible(visible: boolean): void {
    this.root.classList.toggle('is-active', visible);
  }

  setSelection(aircraftId: AircraftId, biomeId: BiomeId): void {
    for (const [id, card] of this.cards) {
      const selected = id === biomeId;
      card.classList.toggle('is-selected', selected);
      card.setAttribute('aria-pressed', String(selected));
    }

    const aircraft = this.aircraftById.get(aircraftId);
    const biome = this.biomeById.get(biomeId);
    const aircraftLabel = aircraft ? `${aircraft.name} "${aircraft.nickname}"` : aircraftId;
    const biomeLabel = biome ? biome.title : biomeId;
    const distKm = biome ? (biome.corridorLengthM / 1000).toFixed(1) : '8.0';
    const estMin =
      aircraft && biome
        ? Math.max(1.2, biome.corridorLengthM / Math.max(10, aircraft.cruiseSpeed) / 60).toFixed(1)
        : '2.5';

    this.summaryEl.innerHTML = `Flight: <strong>${escapeHtml(aircraftLabel)}</strong> over <strong>${escapeHtml(biomeLabel)}</strong> · ${distKm} km (~${estMin} min)`;
  }
}

function createBiomeSilhouetteSvg(biome: BiomeMeta): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 320 120');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.style.width = '100%';
  svg.style.height = '100%';
  svg.style.display = 'block';

  const [c0, c1, c2, c3] = biome.paletteHex;
  const gradId = `lh-bg-${biome.id}`;

  const defs = document.createElementNS(SVG_NS, 'defs');
  const grad = document.createElementNS(SVG_NS, 'linearGradient');
  grad.setAttribute('id', gradId);
  grad.setAttribute('x1', '0');
  grad.setAttribute('y1', '0');
  grad.setAttribute('x2', '0');
  grad.setAttribute('y2', '1');

  const stop1 = document.createElementNS(SVG_NS, 'stop');
  stop1.setAttribute('offset', '0%');
  stop1.setAttribute('stop-color', c0);
  const stop2 = document.createElementNS(SVG_NS, 'stop');
  stop2.setAttribute('offset', '100%');
  stop2.setAttribute('stop-color', c1);
  grad.append(stop1, stop2);
  defs.appendChild(grad);
  svg.appendChild(defs);

  const sky = document.createElementNS(SVG_NS, 'rect');
  sky.setAttribute('width', '320');
  sky.setAttribute('height', '120');
  sky.setAttribute('fill', `url(#${gradId})`);
  svg.appendChild(sky);

  // Subtle sun disc
  const sun = document.createElementNS(SVG_NS, 'circle');
  sun.setAttribute('cx', biome.id === 'european-city' ? '245' : biome.id === 'siberian-tundra' ? '92' : '218');
  sun.setAttribute('cy', biome.id === 'siberian-tundra' ? '64' : '42');
  sun.setAttribute('r', '18');
  sun.setAttribute('fill', '#fff5dc');
  sun.setAttribute('fill-opacity', '0.55');
  svg.appendChild(sun);

  // Midground ridge + foreground profile tailored per biome
  const backPath = document.createElementNS(SVG_NS, 'path');
  const frontPath = document.createElementNS(SVG_NS, 'path');

  if (biome.id === 'european-city') {
    backPath.setAttribute('d', 'M0,88 Q65,64 135,78 T265,68 L320,82 L320,120 L0,120 Z');
    frontPath.setAttribute(
      'd',
      'M0,100 L28,100 L28,88 L46,84 L62,88 L62,96 L90,96 L98,74 L104,52 L110,74 L118,96 L154,96 L176,102 L206,96 L224,80 L240,80 L248,66 L262,80 L284,84 L320,96 L320,120 L0,120 Z',
    );
  } else if (biome.id === 'siberian-tundra') {
    backPath.setAttribute('d', 'M0,92 L48,50 L92,76 L146,38 L204,74 L260,46 L320,84 L320,120 L0,120 Z');
    frontPath.setAttribute('d', 'M0,98 L65,94 L145,100 L225,95 L320,98 L320,120 L0,120 Z');
  } else {
    // Northern Levant: coastal sea -> cedar mountain -> arid plateau
    backPath.setAttribute('d', 'M0,96 L78,94 L126,54 L172,42 L222,68 L272,78 L320,74 L320,120 L0,120 Z');
    frontPath.setAttribute('d', 'M0,102 Q52,98 92,102 L152,84 L216,90 L282,88 L320,92 L320,120 L0,120 Z');
  }

  backPath.setAttribute('fill', c2);
  backPath.setAttribute('fill-opacity', '0.78');
  frontPath.setAttribute('fill', c3);
  frontPath.setAttribute('fill-opacity', '0.94');
  svg.append(backPath, frontPath);

  return svg;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
