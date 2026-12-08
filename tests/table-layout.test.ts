import { describe, expect, it } from 'vitest';
import { PARTICIPANTS } from '../shared/domain';
import { getSeatTarget, SEAT_LAYOUT } from '../src/components/table-layout';

const angle = (point: { x: number; y: number }) => (Math.atan2(point.y - 50, point.x - 50) * 180 / Math.PI + 450) % 360;
const radius = (point: { x: number; y: number }) => Math.hypot(point.x - 50, point.y - 50);

describe('even circular seating and dish destinations', () => {
  it('gives all ten chairs identical angular space and distance from the center', () => {
    expect(SEAT_LAYOUT).toHaveLength(10);
    for (let index = 0; index < SEAT_LAYOUT.length; index++) {
      const seat = SEAT_LAYOUT[index];
      const next = SEAT_LAYOUT[(index + 1) % SEAT_LAYOUT.length];
      expect((angle(next) - angle(seat) + 360) % 360).toBeCloseTo(36, 8);
      expect(radius(seat)).toBeCloseTo(radius(SEAT_LAYOUT[0]), 8);
    }
    expect(SEAT_LAYOUT[0].id).toBe('host');
    expect(angle(SEAT_LAYOUT[0])).toBeCloseTo(0);
    expect(angle(SEAT_LAYOUT.find((seat) => seat.id === 'jimmy')!)).toBeCloseTo(180);
  });

  it('aligns every participant dish and preferred name with the same chair sector', () => {
    for (const participant of PARTICIPANTS) {
      const seat = SEAT_LAYOUT.find((item) => item.id === participant.id)!;
      const dish = getSeatTarget(participant.id);
      expect(angle(dish)).toBeCloseTo(angle(seat), 8);
      expect(angle({ x: seat.labelX, y: seat.labelY })).toBeCloseTo(angle(seat), 8);
      expect(radius(dish)).toBeCloseTo(radius(getSeatTarget('jacky')), 8);
      expect(radius(dish)).toBeLessThan(radius(seat));
      expect(radius({ x: seat.labelX, y: seat.labelY })).toBeGreaterThan(radius(seat));
    }
  });

  it('leaves a plate diameter of clearance between all possible recipient destinations', () => {
    const points = PARTICIPANTS.map((participant) => getSeatTarget(participant.id));
    for (let a = 0; a < points.length; a++) {
      for (let b = a + 1; b < points.length; b++) {
        expect(Math.hypot(points[a].x - points[b].x, points[a].y - points[b].y)).toBeGreaterThan(11);
      }
    }
    expect(getSeatTarget(undefined)).toEqual({ x: 50, y: 50 });
  });
});
