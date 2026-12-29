import type {
  DiscreteAction,
  FlightInput,
  InputManager as IInputManager,
} from '../contracts';

type ActionListener = (action: DiscreteAction) => void;
type OrbitDragListener = (deltaYawRad: number, deltaPitchRad: number) => void;
type OrbitZoomListener = (deltaY: number) => void;
type OrbitResetListener = () => void;

export interface CameraOrbitListeners {
  onDrag: OrbitDragListener;
  onZoom: OrbitZoomListener;
  onReset: OrbitResetListener;
  isOrbitActive: () => boolean;
}

const ORBIT_DRAG_YAW_SENSITIVITY = 0.005;
const ORBIT_DRAG_PITCH_SENSITIVITY = 0.0042;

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
  private readonly resetCameraListeners = new Set<OrbitResetListener>();
  private target: Window | null = null;

  private orbitCanvas: HTMLCanvasElement | null = null;
  private orbitHandlers: CameraOrbitListeners | null = null;
  private draggingPointerId: number | null = null;
  private lastPointerX = 0;
  private lastPointerY = 0;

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

    if (e.code === 'KeyV') {
      for (const listener of this.resetCameraListeners) {
        listener();
      }
      if (this.orbitHandlers && this.orbitHandlers.isOrbitActive()) {
        this.orbitHandlers.onReset();
      }
      return;
    }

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
    this.cancelOrbitDrag();
  };

  private readonly handlePointerDown = (e: PointerEvent): void => {
    if (!this.orbitHandlers || !this.orbitHandlers.isOrbitActive()) return;
    // Left (0) or right (2) mouse button starts free-orbit drag
    if (e.button !== 0 && e.button !== 2) return;
    this.draggingPointerId = typeof e.pointerId === 'number' ? e.pointerId : 0;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;
    if (typeof e.preventDefault === 'function') {
      e.preventDefault();
    }
  };

  private readonly handlePointerMove = (e: PointerEvent): void => {
    if (this.draggingPointerId === null || !this.orbitHandlers) return;
    if (typeof e.pointerId === 'number' && e.pointerId !== this.draggingPointerId) return;
    if (!this.orbitHandlers.isOrbitActive()) {
      this.cancelOrbitDrag();
      return;
    }
    const dx = e.clientX - this.lastPointerX;
    const dy = e.clientY - this.lastPointerY;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;
    if (dx !== 0 || dy !== 0) {
      this.orbitHandlers.onDrag(
        -dx * ORBIT_DRAG_YAW_SENSITIVITY,
        dy * ORBIT_DRAG_PITCH_SENSITIVITY,
      );
    }
  };

  private readonly handlePointerUp = (e: PointerEvent): void => {
    if (this.draggingPointerId === null) return;
    if (typeof e.pointerId === 'number' && e.pointerId !== this.draggingPointerId) return;
    this.cancelOrbitDrag();
  };

  private readonly handleWheel = (e: WheelEvent): void => {
    if (!this.orbitHandlers || !this.orbitHandlers.isOrbitActive()) return;
    if (typeof e.preventDefault === 'function') {
      e.preventDefault();
    }
    if (e.deltaY !== 0) {
      this.orbitHandlers.onZoom(e.deltaY);
    }
  };

  private readonly handleDblClick = (e: MouseEvent): void => {
    if (!this.orbitHandlers || !this.orbitHandlers.isOrbitActive()) return;
    if (typeof e.preventDefault === 'function') {
      e.preventDefault();
    }
    this.orbitHandlers.onReset();
  };

  private readonly handleContextMenu = (e: MouseEvent): void => {
    if (!this.orbitHandlers || !this.orbitHandlers.isOrbitActive()) return;
    if (typeof e.preventDefault === 'function') {
      e.preventDefault();
    }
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
    win.addEventListener('pointermove', this.handlePointerMove);
    win.addEventListener('pointerup', this.handlePointerUp);
    win.addEventListener('pointercancel', this.handlePointerUp);
  }

  public detach(): void {
    this.detachCanvas();
    if (!this.target) return;
    this.target.removeEventListener('keydown', this.handleKeyDown);
    this.target.removeEventListener('keyup', this.handleKeyUp);
    this.target.removeEventListener('blur', this.handleBlur);
    this.target.removeEventListener('pointermove', this.handlePointerMove);
    this.target.removeEventListener('pointerup', this.handlePointerUp);
    this.target.removeEventListener('pointercancel', this.handlePointerUp);
    this.target = null;
    this.resetKeys();
  }

  public attachCanvas(canvas: HTMLCanvasElement, handlers: CameraOrbitListeners): void {
    this.detachCanvas();
    this.orbitHandlers = handlers;
    if (!canvas || typeof canvas.addEventListener !== 'function') return;
    this.orbitCanvas = canvas;
    canvas.addEventListener('pointerdown', this.handlePointerDown);
    canvas.addEventListener('wheel', this.handleWheel, { passive: false });
    canvas.addEventListener('dblclick', this.handleDblClick);
    canvas.addEventListener('contextmenu', this.handleContextMenu);
  }

  public detachCanvas(): void {
    this.cancelOrbitDrag();
    if (this.orbitCanvas && typeof this.orbitCanvas.removeEventListener === 'function') {
      this.orbitCanvas.removeEventListener('pointerdown', this.handlePointerDown);
      this.orbitCanvas.removeEventListener('wheel', this.handleWheel);
      this.orbitCanvas.removeEventListener('dblclick', this.handleDblClick);
      this.orbitCanvas.removeEventListener('contextmenu', this.handleContextMenu);
    }
    this.orbitCanvas = null;
    this.orbitHandlers = null;
  }

  public cancelOrbitDrag(): void {
    this.draggingPointerId = null;
  }

  public onResetCamera(listener: OrbitResetListener): () => void {
    this.resetCameraListeners.add(listener);
    return () => {
      this.resetCameraListeners.delete(listener);
    };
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
