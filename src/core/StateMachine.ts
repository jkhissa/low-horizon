import type { GameEvent, GameState, StateMachine as IStateMachine } from '../contracts';

type TransitionListener = (from: GameState, to: GameState, event: GameEvent) => void;

export class StateMachine implements IStateMachine {
  private _state: GameState;
  private readonly listeners = new Set<TransitionListener>();

  constructor(initialState: GameState = 'HANGAR') {
    this._state = initialState;
  }

  public get state(): GameState {
    return this._state;
  }

  public dispatch(event: GameEvent): GameState {
    const from = this._state;
    const to = this.resolveNextState(from, event);
    if (to !== from) {
      this._state = to;
      for (const listener of this.listeners) {
        listener(from, to, event);
      }
    }
    return this._state;
  }

  public onTransition(cb: TransitionListener): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  private resolveNextState(current: GameState, event: GameEvent): GameState {
    switch (current) {
      case 'HANGAR':
        if (event.type === 'CONFIRM_AIRCRAFT') return 'LANDSCAPE_SELECT';
        return current;

      case 'LANDSCAPE_SELECT':
        if (event.type === 'LAUNCH_FLIGHT') return 'FLYING';
        if (event.type === 'GOTO_HANGAR') return 'HANGAR';
        return current;

      case 'FLYING':
        if (event.type === 'PAUSE') return 'PAUSED';
        if (event.type === 'CRASH') return 'CRASHED';
        if (event.type === 'ARRIVE') return 'ARRIVED';
        if (event.type === 'GOTO_HANGAR') return 'HANGAR';
        if (event.type === 'GOTO_LANDSCAPE') return 'LANDSCAPE_SELECT';
        return current;

      case 'PAUSED':
        if (event.type === 'RESUME') return 'FLYING';
        if (event.type === 'RESTART_LEG') return 'FLYING';
        if (event.type === 'GOTO_HANGAR') return 'HANGAR';
        if (event.type === 'GOTO_LANDSCAPE') return 'LANDSCAPE_SELECT';
        return current;

      case 'CRASHED':
        if (event.type === 'REWIND') return 'FLYING';
        if (event.type === 'RESTART_LEG') return 'FLYING';
        if (event.type === 'GOTO_HANGAR') return 'HANGAR';
        if (event.type === 'GOTO_LANDSCAPE') return 'LANDSCAPE_SELECT';
        return current;

      case 'ARRIVED':
        if (event.type === 'RESTART_LEG') return 'FLYING';
        if (event.type === 'GOTO_HANGAR') return 'HANGAR';
        if (event.type === 'GOTO_LANDSCAPE') return 'LANDSCAPE_SELECT';
        return current;
    }
  }
}
