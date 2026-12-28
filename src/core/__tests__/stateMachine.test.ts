import { describe, expect, it, vi } from 'vitest';
import { StateMachine } from '../StateMachine';

describe('StateMachine', () => {
  it('handles the complete happy path and recovery transitions', () => {
    const sm = new StateMachine();
    const transitions: string[] = [];
    const unsub = sm.onTransition((from, to, ev) => {
      transitions.push(`${from}->${to}:${ev.type}`);
    });

    expect(sm.state).toBe('HANGAR');
    expect(sm.dispatch({ type: 'CONFIRM_AIRCRAFT' })).toBe('LANDSCAPE_SELECT');
    expect(sm.dispatch({ type: 'LAUNCH_FLIGHT' })).toBe('FLYING');
    expect(sm.dispatch({ type: 'PAUSE' })).toBe('PAUSED');
    expect(sm.dispatch({ type: 'RESUME' })).toBe('FLYING');
    expect(sm.dispatch({ type: 'CRASH', reason: 'ground' })).toBe('CRASHED');
    expect(sm.dispatch({ type: 'REWIND' })).toBe('FLYING');
    expect(sm.dispatch({ type: 'CRASH', reason: 'structure' })).toBe('CRASHED');
    expect(sm.dispatch({ type: 'RESTART_LEG' })).toBe('FLYING');
    expect(sm.dispatch({ type: 'ARRIVE' })).toBe('ARRIVED');
    expect(sm.dispatch({ type: 'GOTO_LANDSCAPE' })).toBe('LANDSCAPE_SELECT');
    expect(sm.dispatch({ type: 'GOTO_HANGAR' })).toBe('HANGAR');

    expect(transitions).toEqual([
      'HANGAR->LANDSCAPE_SELECT:CONFIRM_AIRCRAFT',
      'LANDSCAPE_SELECT->FLYING:LAUNCH_FLIGHT',
      'FLYING->PAUSED:PAUSE',
      'PAUSED->FLYING:RESUME',
      'FLYING->CRASHED:CRASH',
      'CRASHED->FLYING:REWIND',
      'FLYING->CRASHED:CRASH',
      'CRASHED->FLYING:RESTART_LEG',
      'FLYING->ARRIVED:ARRIVE',
      'ARRIVED->LANDSCAPE_SELECT:GOTO_LANDSCAPE',
      'LANDSCAPE_SELECT->HANGAR:GOTO_HANGAR',
    ]);

    unsub();
    sm.dispatch({ type: 'CONFIRM_AIRCRAFT' });
    expect(transitions).toHaveLength(11);
  });

  it('ignores invalid events without notifying listeners', () => {
    const sm = new StateMachine('HANGAR');
    const spy = vi.fn();
    sm.onTransition(spy);

    expect(sm.dispatch({ type: 'LAUNCH_FLIGHT' })).toBe('HANGAR');
    expect(sm.dispatch({ type: 'PAUSE' })).toBe('HANGAR');
    expect(sm.dispatch({ type: 'REWIND' })).toBe('HANGAR');
    expect(sm.dispatch({ type: 'ARRIVE' })).toBe('HANGAR');
    expect(spy).not.toHaveBeenCalled();
  });
});
