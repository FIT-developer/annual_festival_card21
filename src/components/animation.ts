import { useEffect, useState } from 'react';
import type { GroupId } from '../../shared/domain';
import { DRAW_DURATION_MS, DRAW_SLOTS } from '../../shared/domain';

/** The eight food plates; the dark horse is a badge, never a moving plate. */
export const FOOD_SLOTS: GroupId[] = DRAW_SLOTS.filter((group): group is Exclude<GroupId, 'dark_horse'> => group !== 'dark_horse');

export const SPIN_DURATION_MS = 4_000;
export const PLATE_DEPART_INTERVAL_MS = 1_000;
export const PLATE_FLIGHT_DURATION_MS = 1_200;
export const PLATE_RING_RADIUS = 18;
export const PLATE_COUNT = FOOD_SLOTS.length;
export const CARD_REVEAL_TIMES_MS = [12_200, 12_550, 12_900, 13_250, 13_600] as const;

export interface Point {
  x: number;
  y: number;
}

export interface PlateTimelineState {
  position: Point;
  ringPosition: Point;
  target: Point;
  angle: number;
  departed: boolean;
  arrived: boolean;
}

export const clamp = (value: number, min = 0, max = 1) => Math.min(max, Math.max(min, value));

/** Quintic smoothstep gives the spinner a gentle acceleration and deceleration. */
export function smootherstep(value: number) {
  const t = clamp(value);
  return t * t * t * (t * (t * 6 - 15) + 10);
}

export const smoothStep = smootherstep;

export function getSpinnerAngle(elapsedMs: number) {
  return 1_080 * smootherstep(elapsedMs / SPIN_DURATION_MS);
}

export const spinnerAngle = getSpinnerAngle;

export function getRingPoint(index: number, count = PLATE_COUNT, radius = PLATE_RING_RADIUS): Point {
  const angle = -Math.PI / 2 + (index / count) * Math.PI * 2;
  return { x: 50 + Math.cos(angle) * radius, y: 50 + Math.sin(angle) * radius };
}

export function rotateAround(point: Point, degrees: number, center: Point = { x: 50, y: 50 }): Point {
  const angle = (degrees * Math.PI) / 180;
  const x = point.x - center.x;
  const y = point.y - center.y;
  return {
    x: center.x + x * Math.cos(angle) - y * Math.sin(angle),
    y: center.y + x * Math.sin(angle) + y * Math.cos(angle),
  };
}

export function cubicBezier(start: Point, controlA: Point, controlB: Point, end: Point, progress: number): Point {
  const t = smootherstep(progress);
  const inverse = 1 - t;
  return {
    x: inverse ** 3 * start.x + 3 * inverse ** 2 * t * controlA.x + 3 * inverse * t ** 2 * controlB.x + t ** 3 * end.x,
    y: inverse ** 3 * start.y + 3 * inverse ** 2 * t * controlA.y + 3 * inverse * t ** 2 * controlB.y + t ** 3 * end.y,
  };
}

/** A shallow perpendicular bow keeps the plates readable while they fly outward. */
export function curvedFlightPoint(start: Point, end: Point, progress: number, bow = 4.2): Point {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const length = Math.max(0.001, Math.hypot(dx, dy));
  const perpendicular = { x: -dy / length, y: dx / length };
  const bend = bow * Math.sin(Math.PI * clamp(progress));
  const midpoint = { x: (start.x + end.x) / 2 + perpendicular.x * bend, y: (start.y + end.y) / 2 + perpendicular.y * bend };
  return cubicBezier(start, midpoint, midpoint, end, progress);
}

export function getPlateDepartAt(index: number) {
  return SPIN_DURATION_MS + index * PLATE_DEPART_INTERVAL_MS;
}

export function getPlateArriveAt(index: number) {
  return getPlateDepartAt(index) + PLATE_FLIGHT_DURATION_MS;
}

export function getPlateTimelineState(index: number, elapsedMs: number, target: Point): PlateTimelineState {
  const safeElapsed = Math.max(0, elapsedMs);
  const ringPosition = getRingPoint(index);
  const departAt = getPlateDepartAt(index);
  const arriveAt = getPlateArriveAt(index);
  const angle = getSpinnerAngle(safeElapsed);
  if (safeElapsed < SPIN_DURATION_MS) {
    return { angle, position: rotateAround(ringPosition, angle), ringPosition, target, departed: false, arrived: false };
  }
  if (safeElapsed < departAt) {
    return { angle: 1_080, position: ringPosition, ringPosition, target, departed: false, arrived: false };
  }
  if (safeElapsed >= arriveAt) {
    return { angle: 1_080, position: target, ringPosition, target, departed: true, arrived: true };
  }
  const flightProgress = (safeElapsed - departAt) / PLATE_FLIGHT_DURATION_MS;
  return {
    angle: 1_080,
    position: curvedFlightPoint(ringPosition, target, flightProgress),
    ringPosition,
    target,
    departed: true,
    arrived: false,
  };
}

export const platePositionAt = getPlateTimelineState;

export function getCardRevealState(index: number, elapsedMs: number) {
  return Math.max(0, elapsedMs) >= CARD_REVEAL_TIMES_MS[index] || elapsedMs >= DRAW_DURATION_MS;
}

export function usePrefersReducedMotion() {
  const [reduced, setReduced] = useState(() => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReduced(query.matches);
    update();
    query.addEventListener?.('change', update);
    return () => query.removeEventListener?.('change', update);
  }, []);
  return reduced;
}
