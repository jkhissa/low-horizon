import type { PowerMode, UICallbacks, UserSettings } from '../../contracts';

const POWER_MODE_DESCRIPTIONS: Record<PowerMode, string> = {
  quality: 'Quality · 60 FPS · DPR ≤ 1.5 · Soft sun shadows · 100% scenic density',
  balanced: 'Balanced · 60 FPS · DPR ≤ 1.25 · Shadows off · 55% scenic density',
  eco: 'Eco · 30 FPS cap · DPR ≤ 1.0 · Shadows off · 30% scenic density',
};

export class PauseModal {
  readonly root: HTMLDivElement;
  private readonly powerDescEl: HTMLDivElement;
  private readonly powerBtns: Record<PowerMode, HTMLButtonElement>;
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

    // 3-Tier Power Mode row (Quality / Balanced / Eco)
    const powerRow = document.createElement('div');
    powerRow.className = 'lh-setting-row lh-setting-row-power';

    const powerMeta = document.createElement('div');
    const powerName = document.createElement('div');
    powerName.className = 'lh-setting-name';
    powerName.textContent = 'Graphics & Power Mode';
    this.powerDescEl = document.createElement('div');
    this.powerDescEl.className = 'lh-setting-desc';
    this.powerDescEl.textContent = POWER_MODE_DESCRIPTIONS[initialSettings.powerMode];
    powerMeta.append(powerName, this.powerDescEl);

    const segGroup = document.createElement('div');
    segGroup.className = 'lh-seg-group';
    segGroup.setAttribute('role', 'group');
    segGroup.setAttribute('aria-label', 'Power Mode');

    const qualityBtn = createPowerButton('Quality', 'toggle-power-quality', () => {
      callbacks.onChangePowerMode('quality');
    });
    const balancedBtn = createPowerButton('Balanced', 'toggle-power-balanced', () => {
      callbacks.onChangePowerMode('balanced');
    });
    const ecoBtn = createPowerButton('Eco', 'toggle-power-eco', () => {
      callbacks.onChangePowerMode('eco');
    });

    this.powerBtns = {
      quality: qualityBtn,
      balanced: balancedBtn,
      eco: ecoBtn,
    };
    segGroup.append(qualityBtn, balancedBtn, ecoBtn);
    powerRow.append(powerMeta, segGroup);

    // Invert Pitch row
    const invertRow = document.createElement('div');
    invertRow.className = 'lh-setting-row';
    invertRow.innerHTML = `
      <div>
        <div class="lh-setting-name">Invert Pitch</div>
        <div class="lh-setting-desc">Swap Shift/↑ and Ctrl/↓ elevator direction (default: Shift/↑ nose up)</div>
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

    // GTA San Andreas Controls Reference
    const controls = document.createElement('div');
    controls.className = 'lh-controls-grid';
    controls.dataset.testid = 'pause-controls-grid';
    controls.innerHTML = `
      <div class="lh-ctrl-item"><span>Throttle</span><span class="lh-ctrl-key">W / S</span></div>
      <div class="lh-ctrl-item"><span>Pitch</span><span class="lh-ctrl-key">Shift / Ctrl · ↑ / ↓</span></div>
      <div class="lh-ctrl-item"><span>Roll (360°)</span><span class="lh-ctrl-key">A / D · ← / →</span></div>
      <div class="lh-ctrl-item"><span>Rudder / Yaw</span><span class="lh-ctrl-key">Q / E</span></div>
      <div class="lh-ctrl-item"><span>Camera View</span><span class="lh-ctrl-key">C</span></div>
      <div class="lh-ctrl-item"><span>Mute Audio</span><span class="lh-ctrl-key">M</span></div>
      <div class="lh-ctrl-item"><span>Pause</span><span class="lh-ctrl-key">P / Esc</span></div>
      <div class="lh-ctrl-item"><span>Quick Restart</span><span class="lh-ctrl-key">R</span></div>
      <div class="lh-ctrl-item lh-ctrl-item-wide lh-ctrl-divider"><span>Orbit &amp; Zoom Camera (360° mid-flight)</span><span class="lh-ctrl-key">Mouse Drag / Wheel</span></div>
      <div class="lh-ctrl-item lh-ctrl-item-wide"><span>Reset Camera Behind Plane</span><span class="lh-ctrl-key">V / Double-Click</span></div>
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
    card.append(header, powerRow, invertRow, muteRow, controls, actions);
    this.root.appendChild(card);

    this.updateSettings(initialSettings);
  }

  setVisible(visible: boolean): void {
    this.root.classList.toggle('is-active', visible);
  }

  updateSettings(settings: Readonly<UserSettings>): void {
    this.currentSettings = { ...settings };

    const modes: readonly PowerMode[] = ['quality', 'balanced', 'eco'];
    for (const mode of modes) {
      const active = settings.powerMode === mode;
      const btn = this.powerBtns[mode];
      btn.classList.toggle('is-on', active);
      btn.setAttribute('aria-pressed', String(active));
    }
    this.powerDescEl.textContent =
      POWER_MODE_DESCRIPTIONS[settings.powerMode] ?? POWER_MODE_DESCRIPTIONS.quality;

    this.invertBtn.textContent = settings.invertPitch ? 'Inverted' : 'Standard';
    this.invertBtn.classList.toggle('is-on', settings.invertPitch);
    this.invertBtn.setAttribute('aria-pressed', String(settings.invertPitch));

    this.muteBtn.textContent = settings.muted ? 'Muted' : 'Active';
    this.muteBtn.classList.toggle('is-on', !settings.muted);
    this.muteBtn.setAttribute('aria-pressed', String(settings.muted));
  }
}

function createPowerButton(label: string, testId: string, onClick: () => void): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'lh-seg-btn';
  btn.dataset.testid = testId;
  btn.textContent = label;
  btn.addEventListener('click', onClick);
  return btn;
}
