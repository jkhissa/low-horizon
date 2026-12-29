import type { AircraftConfig, AircraftId, UICallbacks } from '../../contracts';

export class HangarScreen {
  readonly root: HTMLDivElement;
  private readonly cards = new Map<AircraftId, HTMLButtonElement>();
  private readonly aircraftList: readonly AircraftConfig[];

  constructor(aircraftList: readonly AircraftConfig[], callbacks: UICallbacks) {
    this.aircraftList = aircraftList;
    this.root = document.createElement('div');
    this.root.className = 'lh-screen lh-hangar';
    this.root.dataset.testid = 'screen-hangar';

    // Top bar
    const header = document.createElement('div');
    header.className = 'lh-hangar-header';

    const titleWrap = document.createElement('div');
    const kicker = document.createElement('div');
    kicker.className = 'lh-kicker';
    kicker.textContent = 'Low Horizon · Hangar';

    const title = document.createElement('h1');
    title.className = 'lh-title';
    title.textContent = 'Select Your Aircraft';

    const subtitle = document.createElement('p');
    subtitle.className = 'lh-subtitle';
    subtitle.textContent = 'Choose between sweeping Cold-War jet speed or forgiving Soviet radial biplane cruising.';

    titleWrap.append(kicker, title, subtitle);

    const badge = document.createElement('div');
    badge.className = 'lh-hangar-badge';
    badge.textContent = 'Scenic A → B Flight · Offline Procedural 3D';

    header.append(titleWrap, badge);

    // Bottom deck: 2 aircraft comparison cards + Confirm CTA
    const bottom = document.createElement('div');
    bottom.className = 'lh-hangar-bottom';

    const grid = document.createElement('div');
    grid.className = 'lh-aircraft-grid lh-interactive';

    const maxCruise = Math.max(...aircraftList.map((a) => a.afterburnerSpeed || a.maxSpeed), 120);

    for (const cfg of this.aircraftList) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'lh-aircraft-card';
      card.dataset.testid = `aircraft-card-${cfg.id}`;

      const cruiseKmh = Math.round(cfg.cruiseSpeed * 3.6);
      const topKmh = Math.round((cfg.hasAfterburner ? cfg.afterburnerSpeed : cfg.maxSpeed) * 3.6);
      const speedPct = Math.min(100, Math.round((cfg.cruiseSpeed / maxCruise) * 100));
      // Tighter turn & strong self-leveling represent agility/forgiveness
      const agilityPct = cfg.id === 'an2' ? 92 : 68;
      const climbPct = Math.min(
        100,
        Math.round(((cfg.maxPitchRad ?? (cfg.id === 'mig29' ? 0.65 : 0.5)) / 0.7) * 100),
      );

      card.innerHTML = `
        <div class="lh-aircraft-card-top">
          <div>
            <span class="lh-aircraft-name">${escapeHtml(cfg.name)}</span>
            <span class="lh-aircraft-nick">"${escapeHtml(cfg.nickname)}"</span>
          </div>
          <span class="lh-aircraft-era">${escapeHtml(cfg.eraTag)}</span>
        </div>
        <p class="lh-aircraft-mood">${escapeHtml(cfg.moodSummary)}</p>
        <div class="lh-spec-list">
          <div class="lh-spec-row">
            <span>Cruise</span>
            <div class="lh-spec-bar"><div class="lh-spec-fill" style="width:${speedPct}%"></div></div>
            <span class="lh-spec-val">${cruiseKmh} km/h</span>
          </div>
          <div class="lh-spec-row">
            <span>Top Speed</span>
            <div class="lh-spec-bar"><div class="lh-spec-fill" style="width:${Math.min(100, Math.round(((cfg.hasAfterburner ? cfg.afterburnerSpeed : cfg.maxSpeed) / maxCruise) * 100))}%"></div></div>
            <span class="lh-spec-val">${topKmh} km/h</span>
          </div>
          <div class="lh-spec-row">
            <span>Agility</span>
            <div class="lh-spec-bar"><div class="lh-spec-fill" style="width:${agilityPct}%"></div></div>
            <span class="lh-spec-val">${cfg.id === 'an2' ? 'Tight' : 'Sweeping'}</span>
          </div>
          <div class="lh-spec-row">
            <span>Cockpit HUD</span>
            <div class="lh-spec-bar"><div class="lh-spec-fill" style="width:${climbPct}%"></div></div>
            <span class="lh-spec-val">${cfg.hudStyle === 'vector-soviet' ? 'Vector' : 'Analog'}</span>
          </div>
        </div>
      `;

      card.addEventListener('click', () => {
        callbacks.onSelectAircraft(cfg.id);
      });

      this.cards.set(cfg.id, card);
      grid.appendChild(card);
    }

    const actions = document.createElement('div');
    actions.className = 'lh-hangar-actions lh-interactive';

    const confirmBtn = document.createElement('button');
    confirmBtn.type = 'button';
    confirmBtn.className = 'lh-btn lh-btn-primary';
    confirmBtn.dataset.testid = 'btn-confirm-aircraft';
    confirmBtn.textContent = 'Choose Landscape →';
    confirmBtn.addEventListener('click', () => {
      callbacks.onConfirmAircraft();
    });

    const hint = document.createElement('div');
    hint.className = 'lh-controls-hint';
    hint.innerHTML = `
      <span class="lh-controls-hint-line">W/S Throttle · Shift/Ctrl (↑/↓) Pitch · A/D (←/→) Roll 360° · Q/E Yaw</span>
      <span class="lh-controls-hint-line">Mouse Drag / Wheel Orbit &amp; Zoom · V / Double-Click Reset Cam · C View · M Mute</span>
    `;

    actions.append(confirmBtn, hint);
    bottom.append(grid, actions);

    this.root.append(header, bottom);
  }

  setVisible(visible: boolean): void {
    this.root.classList.toggle('is-active', visible);
  }

  setSelected(aircraftId: AircraftId): void {
    for (const [id, card] of this.cards) {
      const selected = id === aircraftId;
      card.classList.toggle('is-selected', selected);
      card.setAttribute('aria-pressed', String(selected));
    }
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
