import type { AircraftConfig, AircraftId, BiomeId, BiomeMeta, FlightSummary, UICallbacks } from '../../contracts';

export class ArrivalOverlay {
  readonly root: HTMLDivElement;
  private readonly aircraftVal: HTMLDivElement;
  private readonly biomeVal: HTMLDivElement;
  private readonly durationVal: HTMLDivElement;
  private readonly skimVal: HTMLDivElement;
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
    this.root.className = 'lh-overlay lh-overlay-arrival';
    this.root.dataset.testid = 'overlay-arrival';

    const card = document.createElement('div');
    card.className = 'lh-panel lh-modal-card-sm';

    const kicker = document.createElement('div');
    kicker.className = 'lh-kicker';
    kicker.textContent = 'Destination Reached';

    const title = document.createElement('h2');
    title.className = 'lh-modal-title';
    title.textContent = 'Flight Complete';

    const grid = document.createElement('div');
    grid.className = 'lh-summary-grid';

    const aircraftStat = createStatBox('Aircraft');
    const biomeStat = createStatBox('Region');
    const durationStat = createStatBox('Duration');
    const skimStat = createStatBox('Lowest Clean Skim');

    this.aircraftVal = aircraftStat.valueEl;
    this.biomeVal = biomeStat.valueEl;
    this.durationVal = durationStat.valueEl;
    this.skimVal = skimStat.valueEl;

    grid.append(aircraftStat.box, biomeStat.box, durationStat.box, skimStat.box);

    const actions = document.createElement('div');
    actions.className = 'lh-modal-actions';

    const flyAgainBtn = document.createElement('button');
    flyAgainBtn.type = 'button';
    flyAgainBtn.className = 'lh-btn lh-btn-primary';
    flyAgainBtn.dataset.testid = 'btn-fly-again';
    flyAgainBtn.textContent = 'Fly Again';
    flyAgainBtn.addEventListener('click', () => callbacks.onRestartLeg());

    const changePlaneBtn = document.createElement('button');
    changePlaneBtn.type = 'button';
    changePlaneBtn.className = 'lh-btn';
    changePlaneBtn.dataset.testid = 'btn-change-plane';
    changePlaneBtn.textContent = 'Change Plane';
    changePlaneBtn.addEventListener('click', () => callbacks.onBackToHangar());

    const changeLandscapeBtn = document.createElement('button');
    changeLandscapeBtn.type = 'button';
    changeLandscapeBtn.className = 'lh-btn lh-btn-ghost';
    changeLandscapeBtn.dataset.testid = 'btn-change-landscape';
    changeLandscapeBtn.textContent = 'Change Landscape';
    changeLandscapeBtn.addEventListener('click', () => callbacks.onChangeLandscape());

    actions.append(flyAgainBtn, changePlaneBtn, changeLandscapeBtn);
    card.append(kicker, title, grid, actions);
    this.root.appendChild(card);
  }

  setVisible(
    visible: boolean,
    selection: { aircraftId: AircraftId; biomeId: BiomeId },
    summary?: FlightSummary,
  ): void {
    this.root.classList.toggle('is-active', visible);
    if (!visible) return;

    const aId = summary?.aircraftId ?? selection.aircraftId;
    const bId = summary?.biomeId ?? selection.biomeId;
    const aircraft = this.aircraftById.get(aId);
    const biome = this.biomeById.get(bId);

    this.aircraftVal.textContent = aircraft ? `${aircraft.name}` : aId;
    this.biomeVal.textContent = biome ? biome.title : bId;
    this.durationVal.textContent = formatDuration(summary?.durationSec ?? 0);

    const skimM = summary?.lowestCleanSkimM;
    this.skimVal.textContent =
      skimM !== undefined && Number.isFinite(skimM) && skimM < 9999
        ? `${Math.max(0, Math.round(skimM))} m AGL`
        : '—';
  }
}

function createStatBox(label: string): { box: HTMLDivElement; valueEl: HTMLDivElement } {
  const box = document.createElement('div');
  box.className = 'lh-stat-box';
  const labelEl = document.createElement('div');
  labelEl.className = 'lh-stat-label';
  labelEl.textContent = label;
  const valueEl = document.createElement('div');
  valueEl.className = 'lh-stat-value';
  valueEl.textContent = '—';
  box.append(labelEl, valueEl);
  return { box, valueEl };
}

function formatDuration(sec: number): string {
  const clamped = Math.max(0, Math.round(sec));
  const mins = Math.floor(clamped / 60);
  const rem = clamped % 60;
  return `${mins}:${rem.toString().padStart(2, '0')}`;
}
