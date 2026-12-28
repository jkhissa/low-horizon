import type { UICallbacks, UserSettings } from '../../contracts';

export class PauseModal {
  readonly root: HTMLDivElement;
  private readonly ecoBtn: HTMLButtonElement;
  private readonly invertBtn: HTMLButtonElement;
  private readonly muteBtn: HTMLButtonElement;
  private currentSettings: UserSettings;

  constructor(initialSettings: Readonly<UserSettings>, callbacks: UICallbacks) {
    this.currentSettings = { ...initialSettings };

    this.root = document.createElement('div');
    this.root.className = 'lh-overlay';
    this.root.dataset.testid = 'modal-pause';

    const card = document.createElement('div');
    card.className = 'lh-panel lh-modal-card';

    const header = document.createElement('div');
    header.className = 'lh-modal-header';
    header.innerHTML = `
      <div>
        <div class="lh-kicker">Simulation Paused</div>
        <h2 class="lh-modal-title">Flight Settings</h2>
      </div>
      <span class="lh-kicker">P / Esc</span>
    `;

    // Power Mode row
    const ecoRow = document.createElement('div');
    ecoRow.className = 'lh-setting-row';
    ecoRow.innerHTML = `
      <div>
        <div class="lh-setting-name">Battery Saver (Eco Mode)</div>
        <div class="lh-setting-desc">30 FPS cap · DPR ≤ 1.0 · 60% scenic instance density</div>
      </div>
    `;
    this.ecoBtn = document.createElement('button');
    this.ecoBtn.type = 'button';
    this.ecoBtn.className = 'lh-toggle-btn';
    this.ecoBtn.dataset.testid = 'toggle-power-eco';
    this.ecoBtn.addEventListener('click', () => {
      const next = this.currentSettings.powerMode === 'eco' ? 'balanced' : 'eco';
      callbacks.onChangePowerMode(next);
    });
    ecoRow.appendChild(this.ecoBtn);

    // Invert Pitch row
    const invertRow = document.createElement('div');
    invertRow.className = 'lh-setting-row';
    invertRow.innerHTML = `
      <div>
        <div class="lh-setting-name">Invert Pitch</div>
        <div class="lh-setting-desc">Swap W/↑ and S/↓ elevator direction (default: W/↑ nose down)</div>
      </div>
    `;
    this.invertBtn = document.createElement('button');
    this.invertBtn.type = 'button';
    this.invertBtn.className = 'lh-toggle-btn';
    this.invertBtn.dataset.testid = 'toggle-invert-pitch';
    this.invertBtn.addEventListener('click', () => {
      callbacks.onToggleInvertPitch(!this.currentSettings.invertPitch);
    });
    invertRow.appendChild(this.invertBtn);

    // Mute row
    const muteRow = document.createElement('div');
    muteRow.className = 'lh-setting-row';
    muteRow.innerHTML = `
      <div>
        <div class="lh-setting-name">Audio Output</div>
        <div class="lh-setting-desc">Toggle procedural engine, wind, and chime sound effects (M)</div>
      </div>
    `;
    this.muteBtn = document.createElement('button');
    this.muteBtn.type = 'button';
    this.muteBtn.className = 'lh-toggle-btn';
    this.muteBtn.dataset.testid = 'toggle-mute';
    this.muteBtn.addEventListener('click', () => callbacks.onToggleMute());
    muteRow.appendChild(this.muteBtn);

    // Controls Reference
    const controls = document.createElement('div');
    controls.className = 'lh-controls-grid';
    controls.innerHTML = `
      <div class="lh-ctrl-item"><span>Pitch</span><span class="lh-ctrl-key">W / S · ↑ / ↓</span></div>
      <div class="lh-ctrl-item"><span>Bank & Turn</span><span class="lh-ctrl-key">A / D · ← / →</span></div>
      <div class="lh-ctrl-item"><span>Throttle</span><span class="lh-ctrl-key">Shift/Ctrl · Q/E</span></div>
      <div class="lh-ctrl-item"><span>Camera View</span><span class="lh-ctrl-key">C</span></div>
      <div class="lh-ctrl-item"><span>Mute Audio</span><span class="lh-ctrl-key">M</span></div>
      <div class="lh-ctrl-item"><span>Quick Restart</span><span class="lh-ctrl-key">R</span></div>
    `;

    // Action buttons
    const actions = document.createElement('div');
    actions.className = 'lh-modal-actions';

    const resumeBtn = document.createElement('button');
    resumeBtn.type = 'button';
    resumeBtn.className = 'lh-btn lh-btn-primary';
    resumeBtn.dataset.testid = 'btn-resume';
    resumeBtn.textContent = 'Resume Flight';
    resumeBtn.addEventListener('click', () => callbacks.onResume());

    const restartBtn = document.createElement('button');
    restartBtn.type = 'button';
    restartBtn.className = 'lh-btn';
    restartBtn.dataset.testid = 'btn-pause-restart';
    restartBtn.textContent = 'Restart Leg';
    restartBtn.addEventListener('click', () => callbacks.onRestartLeg());

    const hangarBtn = document.createElement('button');
    hangarBtn.type = 'button';
    hangarBtn.className = 'lh-btn lh-btn-ghost';
    hangarBtn.dataset.testid = 'btn-return-hangar';
    hangarBtn.textContent = 'Return to Hangar';
    hangarBtn.addEventListener('click', () => callbacks.onBackToHangar());

    actions.append(resumeBtn, restartBtn, hangarBtn);
    card.append(header, ecoRow, invertRow, muteRow, controls, actions);
    this.root.appendChild(card);

    this.updateSettings(initialSettings);
  }

  setVisible(visible: boolean): void {
    this.root.classList.toggle('is-active', visible);
  }

  updateSettings(settings: Readonly<UserSettings>): void {
    this.currentSettings = { ...settings };

    const isEco = settings.powerMode === 'eco';
    this.ecoBtn.textContent = isEco ? 'Eco · 30 FPS' : 'Balanced · 60';
    this.ecoBtn.classList.toggle('is-on', isEco);
    this.ecoBtn.setAttribute('aria-pressed', String(isEco));

    this.invertBtn.textContent = settings.invertPitch ? 'Inverted' : 'Standard';
    this.invertBtn.classList.toggle('is-on', settings.invertPitch);
    this.invertBtn.setAttribute('aria-pressed', String(settings.invertPitch));

    this.muteBtn.textContent = settings.muted ? 'Muted' : 'Active';
    this.muteBtn.classList.toggle('is-on', !settings.muted);
    this.muteBtn.setAttribute('aria-pressed', String(settings.muted));
  }
}
