import type {
  DiscreteAction,
  FlightInput,
  InputManager as IInputManager,
} from '../contracts';

type ActionListener = (action: DiscreteAction) => void;

const PREVENT_DEFAULT_CODES = new Set([
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
]);

function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const tagName = (target as { tagName?: string }).tagName;
  if (!tagName) return false;
  const upper = tagName.toUpperCase();
  return upper === 'INPUT' || upper === 'TEXTAREA' || upper === 'SELECT';
}

function isInteractiveButton(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const tagName = (target as { tagName?: string }).tagName;
  return typeof tagName === 'string' && tagName.toUpperCase() === 'BUTTON';
}

export class InputManager implements IInputManager {
  private readonly pressed = new Set<string>();
  private readonly listeners = new Set<ActionListener>();
  private target: Window | null = null;

  private readonly handleKeyDown = (e: KeyboardEvent): void => {
    const editable = isEditableTarget(e.target);
    if (PREVENT_DEFAULT_CODES.has(e.code) && !editable) {
      e.preventDefault();
    } else if (e.code === 'Space' && !editable && !isInteractiveButton(e.target)) {
      e.preventDefault();
    }

    if (!editable) {
      this.pressed.add(e.code);
    }

    if (e.repeat) return;
    if (editable && e.code !== 'Escape') return;

    const action = this.mapDiscreteAction(e.code);
    if (action) {
      for (const listener of this.listeners) {
        listener(action);
      }
    }
  };

  private readonly handleKeyUp = (e: KeyboardEvent): void => {
    this.pressed.delete(e.code);
  };

  private readonly handleBlur = (): void => {
    this.resetKeys();
  };

  public attach(target?: Window): void {
    const win = target ?? (typeof window !== 'undefined' ? window : null);
    if (!win) return;
    if (this.target === win) return;
    this.detach();
    this.target = win;
    win.addEventListener('keydown', this.handleKeyDown);
    win.addEventListener('keyup', this.handleKeyUp);
    win.addEventListener('blur', this.handleBlur);
  }

  public detach(): void {
    if (!this.target) return;
    this.target.removeEventListener('keydown', this.handleKeyDown);
    this.target.removeEventListener('keyup', this.handleKeyUp);
    this.target.removeEventListener('blur', this.handleBlur);
    this.target = null;
    this.resetKeys();
  }

  /**
   * GTA San Andreas flight control convention (DESIGN_V2 §3.1):
   * - W / S: Throttle Up (+1) / Throttle Down (-1)
   * - Shift / ArrowUp & Ctrl / ArrowDown: Pitch Up (+1) / Pitch Down (-1) (flipped if invertPitch)
   * - A / ArrowLeft & D / ArrowRight: Roll Left (-1) / Roll Right (+1) (360° aerobatics)
   * - Q / E: Yaw / Rudder Left (-1) / Right (+1)
   */
  public sampleFlightInput(invertPitch: boolean, out: FlightInput): FlightInput {
    const pitchUpPressed =
      this.pressed.has('ShiftLeft') ||
      this.pressed.has('ShiftRight') ||
      this.pressed.has('ArrowUp');
    const pitchDownPressed =
      this.pressed.has('ControlLeft') ||
      this.pressed.has('ControlRight') ||
      this.pressed.has('ArrowDown');
    let rawPitch = 0;
    if (pitchUpPressed) rawPitch += 1;
    if (pitchDownPressed) rawPitch -= 1;
    out.pitch = invertPitch ? -rawPitch : rawPitch;

    const rollRightPressed = this.pressed.has('KeyD') || this.pressed.has('ArrowRight');
    const rollLeftPressed = this.pressed.has('KeyA') || this.pressed.has('ArrowLeft');
    let roll = 0;
    if (rollRightPressed) roll += 1;
    if (rollLeftPressed) roll -= 1;
    out.roll = roll;

    const yawRightPressed = this.pressed.has('KeyE');
    const yawLeftPressed = this.pressed.has('KeyQ');
    let yaw = 0;
    if (yawRightPressed) yaw += 1;
    if (yawLeftPressed) yaw -= 1;
    out.yaw = yaw;

    const throttleUpPressed = this.pressed.has('KeyW');
    const throttleDownPressed = this.pressed.has('KeyS');
    let throttleDelta = 0;
    if (throttleUpPressed) throttleDelta += 1;
    if (throttleDownPressed) throttleDelta -= 1;
    out.throttleDelta = throttleDelta;

    return out;
  }

  public onAction(listener: ActionListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public resetKeys(): void {
    this.pressed.clear();
  }

  private mapDiscreteAction(code: string): DiscreteAction | null {
    switch (code) {
      case 'KeyC':
        return 'toggleCamera';
      case 'KeyM':
        return 'toggleMute';
      case 'KeyP':
      case 'Escape':
        return 'togglePause';
      case 'KeyR':
        return 'restart';
      case 'Space':
        return 'rewind';
      default:
        return null;
    }
  }
}
