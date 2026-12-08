import { describe, expect, it } from 'vitest';
import { DRAW_DURATION_MS } from '../shared/domain';
import { CARD_REVEAL_TIMES_MS, FOOD_SLOTS, getCardRevealState, getPlateArriveAt, getPlateDepartAt, getPlateTimelineState, getRingPoint, getSpinnerAngle } from '../src/components/animation';

describe('shared-time plate presentation', () => {
  const target = { x: 81, y: 36 };

  it('has exactly eight food plates and keeps the horse outside the spinner', () => {
    expect(FOOD_SLOTS).toHaveLength(8);
    expect(FOOD_SLOTS).not.toContain('dark_horse');
    for (const group of ['bear', 'carp', 'plum', 'bubble_tea']) expect(FOOD_SLOTS.filter((x) => x === group)).toHaveLength(2);
  });

  it('keeps plate positions continuous when the spinner stops and flight starts', () => {
    for (let index = 0; index < 8; index++) {
      const departure = getPlateDepartAt(index);
      const before = getPlateTimelineState(index, departure - 0.001, target);
      const after = getPlateTimelineState(index, departure, target);
      expect(Math.hypot(before.position.x - after.position.x, before.position.y - after.position.y)).toBeLessThan(0.001);
    }
  });

  it('reconstructs the same in-flight state after a reload, with no stored animation progress', () => {
    const firstDevice = getPlateTimelineState(3, 7600, target);
    const reconnectedDevice = getPlateTimelineState(3, 7600, target);
    expect(firstDevice).toEqual(reconnectedDevice);
    expect(firstDevice.departed).toBe(true);
    expect(firstDevice.arrived).toBe(false);
    expect(firstDevice.position).not.toEqual(getRingPoint(3));
    expect(firstDevice.position).not.toEqual(target);
  });

  it('holds every completed plate at the fixed table target after rotation ends', () => {
    for (let index = 0; index < 8; index++) {
      for (const time of [getPlateArriveAt(index), DRAW_DURATION_MS, 60000]) {
        expect(getPlateTimelineState(index, time, target)).toMatchObject({ arrived: true, position: target });
      }
    }
    expect(getSpinnerAngle(-100)).toBe(0);
    expect(getSpinnerAngle(4000)).toBe(1080);
    expect(getSpinnerAngle(60000)).toBe(1080);
  });

  it('reveals cards after all dishes arrive, with the horse last and before completion', () => {
    expect(CARD_REVEAL_TIMES_MS[0]).toBeGreaterThanOrEqual(getPlateArriveAt(7));
    expect(CARD_REVEAL_TIMES_MS[4]).toBeLessThan(DRAW_DURATION_MS);
    for (let index = 0; index < 5; index++) {
      expect(getCardRevealState(index, CARD_REVEAL_TIMES_MS[index] - 1)).toBe(false);
      expect(getCardRevealState(index, CARD_REVEAL_TIMES_MS[index])).toBe(true);
    }
  });
});
