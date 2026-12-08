import { describe, expect, it } from 'vitest';
import { initialEvent } from '../shared/domain';
import { acceptsSnapshot } from '../src/services/event-order';

describe('out-of-order network delivery', () => {
  it('keeps a reset/new round when a previous status request finishes late', () => {
    const previous = initialEvent(200);
    const current = { ...initialEvent(300), round: 2 };
    expect(acceptsSnapshot(current, previous)).toBe(false);
    expect(acceptsSnapshot(previous, current)).toBe(true);
  });
  it('keeps the newest update within a round', () => {
    expect(acceptsSnapshot(initialEvent(300), initialEvent(200))).toBe(false);
    expect(acceptsSnapshot(initialEvent(200), initialEvent(300))).toBe(true);
  });
  it('does not put a revealed draw back into animation at an equal version', () => {
    const current = { ...initialEvent(300), phase: 'REVEALED' as const };
    expect(acceptsSnapshot(current, { ...current, phase: 'DRAWING' })).toBe(false);
    expect(acceptsSnapshot(current, current)).toBe(true);
  });
});
