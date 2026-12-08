import { useLayoutEffect, useState, type RefObject } from 'react';
import type { EventSnapshot } from '../../shared/domain';
import { DRAW_DURATION_MS } from '../../shared/domain';
import {
  FOOD_SLOTS,
  getPlateArriveAt,
  getPlateDepartAt,
  getPlateTimelineState,
  getSpinnerAngle,
  SPIN_DURATION_MS,
  type Point,
} from './animation';

/** The sampling interval is short enough that Cartesian spinner keyframes stay visually circular. */
export const PLATE_MOTION_SAMPLE_MS = 1_000 / 60;

export type MotionKeyframe = Keyframe & {
  offset: number;
  transform: string;
  easing: 'linear';
};

export interface StageSize {
  width: number;
  height: number;
}

export interface UsePlateMotionOptions {
  draw: EventSnapshot['draw'];
  active: boolean;
  reducedMotion: boolean;
  targets: readonly Point[];
  serverNow: () => number;
}

const CENTER_TRANSFORM = 'translate(-50%, -50%)';

function finite(value: number) {
  return Number.isFinite(value) ? value : 0;
}

function formatPixel(value: number) {
  const normalized = Math.abs(value) < 0.00005 ? 0 : value;
  return `${Number(normalized.toFixed(4))}px`;
}

/**
 * Convert the existing percentage-space timeline position into a transform
 * offset from the stage's top-left anchor. The plate itself is anchored at
 * (0, 0), so its centering transform must remain part of every keyframe.
 */
export function plateTransform(position: Point, stage: StageSize) {
  const x = (finite(position.x) / 100) * stage.width;
  const y = (finite(position.y) / 100) * stage.height;
  return `translate3d(${formatPixel(x)}, ${formatPixel(y)}, 0) ${CENTER_TRANSFORM}`;
}

export function spinnerTransform(angle: number) {
  return `${CENTER_TRANSFORM} rotate(${Number(finite(angle).toFixed(4))}deg)`;
}

function addTime(times: Set<number>, time: number) {
  if (Number.isFinite(time)) times.add(Math.max(0, Math.min(DRAW_DURATION_MS, time)));
}

/** Add only moving samples; long stationary holds are represented by endpoints. */
function addSamples(times: Set<number>, start: number, end: number, step = PLATE_MOTION_SAMPLE_MS) {
  addTime(times, start);
  if (end <= start) return;
  for (let time = start + step; time < end; time += step) addTime(times, time);
  addTime(times, end);
}

function asKeyframes(times: Set<number>, transformAt: (time: number) => string): MotionKeyframe[] {
  return [...times]
    .sort((a, b) => a - b)
    .map((time) => ({ offset: time / DRAW_DURATION_MS, transform: transformAt(time), easing: 'linear' as const }));
}

/**
 * Build one complete fourteen-second plate track. Spinner motion and each
 * individual flight are sampled at display cadence; stationary periods only
 * contribute their exact boundary keyframes.
 */
export function getPlateMotionKeyframes(index: number, target: Point, stage: StageSize): MotionKeyframe[] {
  const times = new Set<number>();
  const departAt = getPlateDepartAt(index);
  const arriveAt = getPlateArriveAt(index);
  addSamples(times, 0, SPIN_DURATION_MS);
  addTime(times, departAt);
  addSamples(times, departAt, arriveAt);
  addTime(times, DRAW_DURATION_MS);
  return asKeyframes(times, (time) => plateTransform(getPlateTimelineState(index, time, target).position, stage));
}

/** Build the center spinner track while keeping the transform's centering term. */
export function getSpinnerMotionKeyframes(): MotionKeyframe[] {
  const times = new Set<number>();
  addSamples(times, 0, SPIN_DURATION_MS);
  addTime(times, DRAW_DURATION_MS);
  return asKeyframes(times, (time) => spinnerTransform(getSpinnerAngle(time)));
}

/** Native timeline start corresponding to a server-relative draw timestamp. */
export function getAnimationStartTime(serverTime: number, startedAt: number, nativeTime: number) {
  return nativeTime - (serverTime - startedAt);
}

export function getAnimationElapsed(serverTime: number, startedAt: number) {
  return Math.max(0, serverTime - startedAt);
}

export function animationNeedsSync(currentTime: number | null, serverTime: number, startedAt: number) {
  return currentTime === null || Math.abs(currentTime - (serverTime - startedAt)) > 100;
}

function readStageSize(stage: HTMLElement): StageSize | null {
  const rect = stage.getBoundingClientRect();
  if (!(rect.width > 0) || !(rect.height > 0)) return null;
  return { width: rect.width, height: rect.height };
}

function sameStageSize(a: StageSize | null, b: StageSize | null) {
  return Boolean(a && b && Math.abs(a.width - b.width) < 0.01 && Math.abs(a.height - b.height) < 0.01);
}

function nativeTimelineNow() {
  if (typeof document !== 'undefined') {
    const currentTime = document.timeline?.currentTime;
    if (typeof currentTime === 'number' && Number.isFinite(currentTime)) return currentTime;
  }
  if (typeof performance !== 'undefined' && Number.isFinite(performance.now())) return performance.now();
  return 0;
}

function alignAnimation(animation: Animation, serverTime: number, startedAt: number, nativeTime: number) {
  const elapsed = serverTime - startedAt;
  // Calling play first also reactivates an animation that was finished before
  // a visibility-change seek. The explicit currentTime assignment is useful
  // for native implementations that do not immediately recompute startTime.
  animation.play();
  animation.currentTime = Math.max(0, elapsed);
  animation.startTime = getAnimationStartTime(serverTime, startedAt, nativeTime);
}

function targetKey(targets: readonly Point[]) {
  return targets.map((target) => `${finite(target.x)}:${finite(target.y)}`).join('|');
}

/**
 * Drives the eight persistent plates and central spinner on the compositor.
 * React owns semantic state; this hook is intentionally independent of the
 * semantic `now` value so ordinary renders never restart the native tracks.
 */
export function usePlateMotion(stageRef: RefObject<HTMLDivElement | null>, options: UsePlateMotionOptions) {
  const { draw, active, reducedMotion, targets, serverNow } = options;
  const [stageSize, setStageSize] = useState<StageSize | null>(null);
  const targetsKey = targetKey(targets);

  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    let lastSize: StageSize | null = null;
    let disposed = false;

    const measure = () => {
      if (disposed) return;
      const nextSize = readStageSize(stage);
      if (!nextSize) return;
      stage.style.setProperty('--stage-unit', `${nextSize.width / 100}px`);
      if (sameStageSize(lastSize, nextSize)) return;
      lastSize = nextSize;
      setStageSize((previous) => (sameStageSize(previous, nextSize) ? previous : nextSize));
    };

    measure();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    observer?.observe(stage);
    window.addEventListener('resize', measure, { passive: true });
    return () => {
      disposed = true;
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [stageRef]);

  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage || !draw || !active || reducedMotion || !stageSize) return;
    const animate = (element: HTMLElement, keyframes: MotionKeyframe[], id: string) => {
      if (typeof element.animate !== 'function') return null;
      return element.animate(keyframes, {
        duration: DRAW_DURATION_MS,
        easing: 'linear',
        fill: 'both',
        id,
      });
    };

    const animations: Animation[] = [];
    const plateElements = new Map<number, HTMLElement>();
    stage.querySelectorAll<HTMLElement>('[data-plate-index]').forEach((element) => {
      const index = Number(element.dataset.plateIndex);
      if (Number.isInteger(index) && index >= 0 && index < FOOD_SLOTS.length) plateElements.set(index, element);
    });

    for (let index = 0; index < FOOD_SLOTS.length; index += 1) {
      const element = plateElements.get(index);
      if (!element) continue;
      const target = targets[index] || { x: 50, y: 50 };
      const animation = animate(element, getPlateMotionKeyframes(index, target, stageSize), `festival-plate-${index}`);
      if (animation) animations.push(animation);
    }

    const spinner = stage.querySelector<HTMLElement>('.lazy-susan');
    if (spinner) {
      const animation = animate(spinner, getSpinnerMotionKeyframes(), 'festival-spinner');
      if (animation) animations.push(animation);
    }

    if (!animations.length) return;

    const seek = () => {
      const serverTime = serverNow();
      const nativeTime = nativeTimelineNow();
      animations.forEach((animation) => alignAnimation(animation, serverTime, draw.startedAt, nativeTime));
    };
    seek();
    // Firebase may refine the clock offset after the draw snapshot arrives.
    // Only seek on meaningful drift; normal movement stays on the native track.
    const clockCheck = window.setInterval(() => {
      const currentTime = animations[0].currentTime;
      if (animationNeedsSync(typeof currentTime === 'number' ? currentTime : null, serverNow(), draw.startedAt)) seek();
    }, 250);
    document.addEventListener('visibilitychange', seek);
    return () => {
      window.clearInterval(clockCheck);
      document.removeEventListener('visibilitychange', seek);
      animations.forEach((animation) => animation.cancel());
    };
  }, [active, draw?.id, draw?.startedAt, reducedMotion, serverNow, stageRef, stageSize, targetsKey]);
}

