import type { SurfaceType, UICallbacks } from '../../contracts';

const SURFACE_LABELS: Record<SurfaceType, string> = {
  ground: 'terrain',
  water: 'water surface',
  ice: 'frozen lake ice',
  sand: 'desert ridge',
  snow: 'snowy slope',
  structure: 'landmark structure',
};

export class CrashOverlay {
  readonly root: HTMLDivElement;
  private readonly reasonEl: HTMLParagraphElement;

  constructor(callbacks: UICallbacks) {
    this.root = document.createElement('div');
    this.root.className = 'lh-overlay';
    this.root.dataset.testid = 'overlay-crash';

    const card = document.createElement('div');
    card.className = 'lh-panel lh-modal-card-sm';

    const kicker = document.createElement('div');
    kicker.className = 'lh-kicker';
    kicker.textContent = 'Flight Interrupted';

    const title = document.createElement('h2');
    title.className = 'lh-modal-title';
    title.textContent = 'Wing Clipped the Horizon';

    this.reasonEl = document.createElement('p');
    this.reasonEl.className = 'lh-subtitle';
    this.reasonEl.textContent = 'Contacted terrain. Rewind 5 seconds back to a safe line or restart the leg.';

    const actions = document.createElement('div');
    actions.className = 'lh-modal-actions';

    const rewindBtn = document.createElement('button');
    rewindBtn.type = 'button';
    rewindBtn.className = 'lh-btn lh-btn-primary';
    rewindBtn.dataset.testid = 'btn-rewind';
    rewindBtn.textContent = 'Rewind ~5s (Space)';
    rewindBtn.addEventListener('click', () => callbacks.onRewind());

    const restartBtn = document.createElement('button');
    restartBtn.type = 'button';
    restartBtn.className = 'lh-btn';
    restartBtn.dataset.testid = 'btn-restart';
    restartBtn.textContent = 'Restart Leg (R)';
    restartBtn.addEventListener('click', () => callbacks.onRestartLeg());

    actions.append(rewindBtn, restartBtn);
    card.append(kicker, title, this.reasonEl, actions);
    this.root.appendChild(card);
  }

  setVisible(visible: boolean, reason?: SurfaceType): void {
    this.root.classList.toggle('is-active', visible);
    if (reason) {
      const label = SURFACE_LABELS[reason] ?? reason;
      this.reasonEl.textContent = `Contacted ${label}. Rewind ~5 seconds to recover cleanly or restart the leg.`;
    }
  }
}
