import { describe, expect, it } from 'vitest';
import { DRAW_DURATION_MS } from '../shared/domain';
import { getPlateArriveAt, getPlateDepartAt, getPlateTimelineState, getSpinnerAngle, SPIN_DURATION_MS } from '../src/components/animation';
import {
  animationNeedsSync,
  getAnimationElapsed,
  getAnimationStartTime,
  getPlateMotionKeyframes,
  getSpinnerMotionKeyframes,
  plateTransform,
  spinnerTransform,
  type MotionKeyframe,
  type StageSize,
} from '../src/components/plate-motion';

const stage: StageSize = { width: 640, height: 640 };
const target = { x: 77, y: 29 };

function frameAt(keyframes: MotionKeyframe[], time: number) {
  const offset = time / DRAW_DURATION_MS;
  return keyframes.find((frame) => Math.abs(frame.offset - offset) < 1e-9);
}

describe('compositor plate motion tracks', () => {
  it('reconciles meaningful server clock corrections without seeking on ordinary frame delay', () => {
    expect(animationNeedsSync(1_000, 11_016, 10_000)).toBe(false);
    expect(animationNeedsSync(1_000, 11_600, 10_000)).toBe(true);
    expect(animationNeedsSync(1_000, 10_400, 10_000)).toBe(true);
    expect(animationNeedsSync(-500, 9_500, 10_000)).toBe(false);
    expect(animationNeedsSync(null, 10_000, 10_000)).toBe(true);
  });
  it('keeps exact phase boundaries and final targets in the generated track', () => {
    for (let index = 0; index < 8; index += 1) {
      const keyframes = getPlateMotionKeyframes(index, target, stage);
      const times = keyframes.map((frame) => frame.offset * DRAW_DURATION_MS);
      const required = [0, SPIN_DURATION_MS, getPlateDepartAt(index), getPlateArriveAt(index), DRAW_DURATION_MS];
      for (const time of required) expect(times.some((sampled) => Math.abs(sampled - time) < 1e-6)).toBe(true);

      const first = frameAt(keyframes, 0);
      const departure = frameAt(keyframes, getPlateDepartAt(index));
      const arrival = frameAt(keyframes, getPlateArriveAt(index));
      const last = frameAt(keyframes, DRAW_DURATION_MS);
      expect(first?.transform).toBe(plateTransform(getPlateTimelineState(index, 0, target).position, stage));
      expect(departure?.transform).toBe(plateTransform(getPlateTimelineState(index, getPlateDepartAt(index), target).position, stage));
      expect(arrival?.transform).toBe(plateTransform(target, stage));
      expect(last?.transform).toBe(plateTransform(target, stage));
    }
  });

  it('samples only moving intervals with a bounded finite frame count', () => {
    for (let index = 0; index < 8; index += 1) {
      const keyframes = getPlateMotionKeyframes(index, target, stage);
      expect(keyframes.length).toBeLessThan(400);
      expect(keyframes.every((frame) => Number.isFinite(frame.offset) && Number.isFinite(frame.transform.length))).toBe(true);
      expect(keyframes.every((frame, frameIndex) => frameIndex === 0 || frame.offset > keyframes[frameIndex - 1].offset)).toBe(true);
    }
    expect(getSpinnerMotionKeyframes().length).toBeLessThan(260);
  });

  it('uses the existing spinner angle and transform centering at endpoints', () => {
    const keyframes = getSpinnerMotionKeyframes();
    expect(frameAt(keyframes, 0)?.transform).toBe(spinnerTransform(getSpinnerAngle(0)));
    expect(frameAt(keyframes, SPIN_DURATION_MS)?.transform).toBe(spinnerTransform(getSpinnerAngle(SPIN_DURATION_MS)));
    expect(frameAt(keyframes, DRAW_DURATION_MS)?.transform).toBe(spinnerTransform(getSpinnerAngle(DRAW_DURATION_MS)));
    expect(keyframes.every((frame) => frame.transform.includes('translate(-50%, -50%)'))).toBe(true);
  });

  it('reconstructs native timing from server time, including a future start', () => {
    expect(getAnimationElapsed(17_600, 10_000)).toBe(7_600);
    expect(getAnimationElapsed(9_500, 10_000)).toBe(0);
    expect(getAnimationStartTime(17_600, 10_000, 1_000)).toBe(-6_600);
    expect(getAnimationStartTime(9_500, 10_000, 1_000)).toBe(1_500);
  });

  it('converts percentage positions to stage-scaled compositor offsets', () => {
    expect(plateTransform({ x: 50, y: 50 }, stage)).toBe('translate3d(320px, 320px, 0) translate(-50%, -50%)');
    expect(plateTransform({ x: 75, y: 25 }, { width: 320, height: 480 })).toBe('translate3d(240px, 120px, 0) translate(-50%, -50%)');
  });
});

