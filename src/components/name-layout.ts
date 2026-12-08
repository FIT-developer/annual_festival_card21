import { useLayoutEffect, useRef, useState, type RefObject } from 'react';

export interface NameAnchor {
  id: string;
  x: number;
  y: number;
  labelX?: number;
  labelY?: number;
}

export interface NameMeasurement extends NameAnchor {
  width: number;
  height: number;
}

export interface NameRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface NameOffset {
  x: number;
  y: number;
}

export type NameOffsets = Record<string, NameOffset>;

const EPSILON = 0.25;

export function rectForOffset(item: NameMeasurement, offset: NameOffset): NameRect {
  return {
    left: item.x - item.width / 2 + offset.x,
    top: item.y - item.height / 2 + offset.y,
    width: item.width,
    height: item.height,
  };
}

export function clampRect(rect: NameRect, stageWidth: number, stageHeight: number, safe = 4): NameRect {
  const maxLeft = Math.max(safe, stageWidth - safe - rect.width);
  const maxTop = Math.max(safe, stageHeight - safe - rect.height);
  return {
    ...rect,
    left: Math.min(maxLeft, Math.max(safe, rect.left)),
    top: Math.min(maxTop, Math.max(safe, rect.top)),
  };
}

export function rectsOverlap(a: NameRect, b: NameRect, gap = 6) {
  return a.left < b.left + b.width + gap - EPSILON && a.left + a.width + gap - EPSILON > b.left && a.top < b.top + b.height + gap - EPSILON && a.top + a.height + gap - EPSILON > b.top;
}

function overlapArea(a: NameRect, b: NameRect, gap = 6) {
  const left = Math.max(a.left, b.left - gap);
  const right = Math.min(a.left + a.width, b.left + b.width + gap);
  const top = Math.max(a.top, b.top - gap);
  const bottom = Math.min(a.top + a.height, b.top + b.height + gap);
  return Math.max(0, right - left) * Math.max(0, bottom - top);
}

function distanceSquared(a: NameRect, b: NameRect) {
  const ax = a.left + a.width / 2;
  const ay = a.top + a.height / 2;
  const bx = b.left + b.width / 2;
  const by = b.top + b.height / 2;
  return (ax - bx) ** 2 + (ay - by) ** 2;
}

function candidateOffsets(item: NameMeasurement, stageWidth: number, stageHeight: number, safe: number, gap: number) {
  const raw = [
    [0, 0],
    [0, -(item.height + gap)],
    [0, item.height + gap],
    [-(item.width + gap), 0],
    [item.width + gap, 0],
    [-(item.width / 2 + gap), -(item.height / 2 + gap)],
    [item.width / 2 + gap, -(item.height / 2 + gap)],
    [-(item.width / 2 + gap), item.height / 2 + gap],
    [item.width / 2 + gap, item.height / 2 + gap],
  ];

  // A bounded grid is used only when the nearby preferred anchors collide.
  // Its deterministic spacing keeps the labels close to their chairs while
  // still finding a legal slot on compact 320px stages.
  const stride = Math.max(18, Math.min(item.width, item.height) + gap);
  for (let x = -stageWidth; x <= stageWidth; x += stride) {
    for (let y = -stageHeight; y <= stageHeight; y += stride) raw.push([x, y]);
  }

  return raw.map(([x, y]) => {
    const preferred = rectForOffset(item, { x, y });
    const rect = clampRect(preferred, stageWidth, stageHeight, safe);
    return { offset: { x: rect.left - (item.x - item.width / 2), y: rect.top - (item.y - item.height / 2) }, rect };
  });
}

/**
 * Solve natural-content label rectangles without moving their fixed chairs.
 * The solver is intentionally pure so responsive geometry can be tested without
 * mounting React. It prioritizes the nearest legal rectangle, then collision-free
 * candidates, with a six-pixel breathing gap between neighbors.
 */
export function layoutNameplates(items: NameMeasurement[], stageWidth: number, stageHeight: number, safe = 4, gap = 6): NameOffsets {
  if (!items.length || stageWidth <= 0 || stageHeight <= 0) return {};
  // Reserve the top/bottom center seats first. Otherwise a greedy corner
  // placement can force the bottom name into the middle of a compact table.
  const ordered = [...items].sort((a, b) => Math.abs(a.x - stageWidth / 2) - Math.abs(b.x - stageWidth / 2) || a.y - b.y || a.x - b.x || a.id.localeCompare(b.id));
  const placed: Array<{ item: NameMeasurement; rect: NameRect; offset: NameOffset }> = [];

  for (const item of ordered) {
    const preferred = clampRect(rectForOffset(item, { x: 0, y: 0 }), stageWidth, stageHeight, safe);
    const candidates = candidateOffsets(item, stageWidth, stageHeight, safe, gap);
    let best = candidates[0];
    let bestScore = Number.POSITIVE_INFINITY;
    for (const candidate of candidates) {
      const collision = placed.reduce((sum, previous) => sum + overlapArea(candidate.rect, previous.rect, gap), 0);
      const travel = distanceSquared(candidate.rect, preferred);
      const score = collision * 100_000 + travel;
      if (score < bestScore) {
        best = candidate;
        bestScore = score;
      }
      if (collision === 0 && travel <= EPSILON) break;
    }
    placed.push({ item, rect: best.rect, offset: best.offset });
  }

  // A small deterministic relaxation pass handles the rare case where the
  // greedy order boxed a later label into a collision-free nearby candidate.
  for (let pass = 0; pass < 2; pass += 1) {
    for (let index = 0; index < placed.length; index += 1) {
      const current = placed[index];
      const others = placed.filter((_, otherIndex) => otherIndex !== index);
      const candidates = candidateOffsets(current.item, stageWidth, stageHeight, safe, gap);
      const currentScore = others.reduce((sum, other) => sum + overlapArea(current.rect, other.rect, gap), 0);
      let best = current;
      let bestScore = currentScore * 100_000 + distanceSquared(current.rect, rectForOffset(current.item, { x: 0, y: 0 }));
      for (const candidate of candidates) {
        const collision = others.reduce((sum, other) => sum + overlapArea(candidate.rect, other.rect, gap), 0);
        const score = collision * 100_000 + distanceSquared(candidate.rect, rectForOffset(current.item, { x: 0, y: 0 }));
        if (score + EPSILON < bestScore) {
          best = { item: current.item, rect: candidate.rect, offset: candidate.offset };
          bestScore = score;
        }
      }
      placed[index] = best;
    }
  }

  return Object.fromEntries(placed.map(({ item, offset }) => [item.id, offset]));
}

function sameOffsets(a: NameOffsets, b: NameOffsets) {
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  return aKeys.length === bKeys.length && aKeys.every((key) => Math.abs((a[key]?.x ?? 0) - (b[key]?.x ?? 0)) < EPSILON && Math.abs((a[key]?.y ?? 0) - (b[key]?.y ?? 0)) < EPSILON);
}

function scheduleFrame(callback: () => void) {
  if (typeof window === 'undefined') return 0;
  return window.requestAnimationFrame ? window.requestAnimationFrame(callback) : window.setTimeout(callback, 16);
}

function cancelFrame(frame: number) {
  if (typeof window === 'undefined') return;
  if (window.cancelAnimationFrame) window.cancelAnimationFrame(frame);
  else window.clearTimeout(frame);
}

/** Measures natural label content and returns offsets relative to fixed chair anchors. */
export function useNameplateLayout(
  stageRef: RefObject<HTMLDivElement | null>,
  anchors: readonly NameAnchor[],
  layoutKey: string,
) {
  const [offsets, setOffsets] = useState<NameOffsets>({});
  const [compact, setCompact] = useState(false);
  const frameRef = useRef<number | null>(null);

  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    let disposed = false;
    let lastMeasurements = '';
    const schedule = () => {
      if (frameRef.current !== null) return;
      frameRef.current = scheduleFrame(() => {
        frameRef.current = null;
        if (disposed) return;
        const stageRect = stage.getBoundingClientRect();
        const width = stageRect.width;
        const height = stageRect.height;
        const isCompact = width > 0 && width < 420;
        const measurements = anchors.map((anchor) => {
          const element = stage.querySelector<HTMLElement>(`[data-nameplate="${anchor.id}"]`);
          return {
            ...anchor,
            x: ((anchor.labelX ?? anchor.x) / 100) * width,
            y: ((anchor.labelY ?? anchor.y) / 100) * height,
            width: Math.max(1, element?.offsetWidth ?? 1),
            height: Math.max(1, element?.offsetHeight ?? 1),
          };
        });
        // The panel's inner padding belongs to the labels too. Keeping every
        // label inside the smaller circular stage needlessly pushes the bottom
        // name over its plate. Use that gutter while respecting viewport edges.
        const gutter = Math.max(0, Math.min(16, stageRect.left - 4, window.innerWidth - stageRect.right - 4));
        const signature = JSON.stringify([width, height, gutter, measurements.map(({ width, height }) => [width, height])]);
        if (signature === lastMeasurements) return;
        lastMeasurements = signature;
        setCompact((previous) => (previous === isCompact ? previous : isCompact));
        const corrections = layoutNameplates(measurements, width, height, -gutter);
        const nextOffsets = Object.fromEntries(anchors.map((anchor) => [anchor.id, {
          x: (corrections[anchor.id]?.x ?? 0) + (((anchor.labelX ?? anchor.x) - anchor.x) / 100) * width,
          y: (corrections[anchor.id]?.y ?? 0) + (((anchor.labelY ?? anchor.y) - anchor.y) / 100) * height,
        }]));
        setOffsets((previous) => (sameOffsets(previous, nextOffsets) ? previous : nextOffsets));
      });
    };

    schedule();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : null;
    observer?.observe(stage);
    anchors.forEach((anchor) => {
      const element = stage.querySelector<HTMLElement>(`[data-nameplate="${anchor.id}"]`);
      if (element) observer?.observe(element);
    });
    window.addEventListener('resize', schedule, { passive: true });
    void document.fonts?.ready.then(schedule).catch(() => undefined);
    return () => {
      disposed = true;
      observer?.disconnect();
      window.removeEventListener('resize', schedule);
      if (frameRef.current !== null) cancelFrame(frameRef.current);
      frameRef.current = null;
    };
  }, [anchors, layoutKey, stageRef]);

  return { offsets, compact };
}
