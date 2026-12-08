import { describe, expect, it } from 'vitest';
import { layoutNameplates, rectForOffset, rectsOverlap } from '../src/components/name-layout';
import { getSeatTarget, SEAT_LAYOUT } from '../src/components/TableScene';
import { PARTICIPANTS } from '../shared/domain';

describe('compact nameplate layout', () => {
  for (const size of [260, 300, 350]) {
    it(`shows full labels near their seats without overlap in a ${size}px stage`, () => {
      const items = SEAT_LAYOUT.map((seat) => ({ id: seat.id, x: seat.x * size / 100, y: seat.y * size / 100, width: seat.id === 'jasmine' ? 78 : 70, height: 44 }));
      const offsets = layoutNameplates(items, size, size);
      const rects = items.map((item) => rectForOffset(item, offsets[item.id]));
      for (let i = 0; i < rects.length; i++) {
        expect(rects[i].left).toBeGreaterThanOrEqual(3.9);
        expect(rects[i].left + rects[i].width).toBeLessThanOrEqual(size - 3.9);
        expect(rects[i].top).toBeGreaterThanOrEqual(3.9);
        expect(rects[i].top + rects[i].height).toBeLessThanOrEqual(size - 3.9);
        for (let j = i + 1; j < rects.length; j++) expect(rectsOverlap(rects[i], rects[j], 0)).toBe(false);
      }
      // The bottom-center identity remains beside its chair, rather than
      // being moved into the center of the table by the collision solver.
      expect(Math.hypot(offsets.jimmy.x, offsets.jimmy.y)).toBeLessThan(40);
    });
  }

  it('keeps every compact food destination apart for any possible horse selection', () => {
    const targets = PARTICIPANTS.map((participant) => getSeatTarget(participant.id, true));
    for (let i = 0; i < targets.length; i++) {
      for (let j = i + 1; j < targets.length; j++) {
        const overlapping = Math.abs(targets[i].x - targets[j].x) < 11 && Math.abs(targets[i].y - targets[j].y) < 11;
        expect(overlapping).toBe(false);
      }
    }
  });
});
