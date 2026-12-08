import { expect, test, type Page } from '@playwright/test';
import { DRAW_DURATION_MS, DRAW_SLOTS, initialEvent, PARTICIPANTS, type EventSnapshot, type GroupId, type ParticipantId } from '../../shared/domain';
import { FOOD_SLOTS, getPlateTimelineState, getRingPoint } from '../../src/components/animation';
import { getSeatTarget } from '../../src/components/table-layout';

const EVENT_KEY = 'festival:demo:event:v1';
const SESSION_KEY = 'festival:demo:session:v1';
const HOST_SESSION = { role: 'host', displayName: '主持人' };

type FixtureOptions = {
  elapsedMs: number;
  id: string;
};

function fixtureAssignments() {
  const food = [...DRAW_SLOTS];
  let participantIndex = 0;
  return Object.fromEntries(PARTICIPANTS.map((participant) => [participant.id, food[participantIndex++]])) as Record<ParticipantId, GroupId>;
}

function makeDrawingFixture({ elapsedMs, id }: FixtureOptions) {
  const now = Date.now();
  const event = initialEvent(now);
  event.phase = 'DRAWING';
  event.checkedIn = Object.fromEntries(PARTICIPANTS.map((participant) => [participant.id, { checkedInAt: now }])) as EventSnapshot['checkedIn'];
  const startedAt = now - elapsedMs;
  event.draw = {
    id,
    startedAt,
    revealAt: startedAt + DRAW_DURATION_MS,
    assignments: fixtureAssignments(),
  };
  return event;
}

function targetForIndex(index: number, assignments: Record<ParticipantId, GroupId>) {
  const group = FOOD_SLOTS[index];
  const occurrence = FOOD_SLOTS.slice(0, index).filter((slot) => slot === group).length;
  const member = PARTICIPANTS.filter((participant) => assignments[participant.id] === group)[occurrence];
  return getSeatTarget(member?.id);
}

function targetList(assignments: Record<ParticipantId, GroupId>) {
  return FOOD_SLOTS.map((_, index) => targetForIndex(index, assignments));
}

async function openDrawingDemo(page: Page, fixture: EventSnapshot, options: { reducedMotion?: 'reduce' | 'no-preference' } = {}) {
  await page.addInitScript(({ key, session }) => {
    sessionStorage.setItem(key, JSON.stringify(session));
  }, { key: SESSION_KEY, session: HOST_SESSION });
  if (options.reducedMotion) await page.emulateMedia({ reducedMotion: options.reducedMotion });
  await page.goto('?demo=1');
  await page.evaluate(() => document.fonts.ready);
  // Start the fixture after the first load, so network/font latency cannot
  // consume a future-start or in-flight test window before animation mounts.
  const elapsed = fixture.updatedAt - fixture.draw!.startedAt;
  fixture.updatedAt = Date.now();
  fixture.draw = { ...fixture.draw!, startedAt: fixture.updatedAt - elapsed, revealAt: fixture.updatedAt - elapsed + DRAW_DURATION_MS };
  await page.evaluate(([key, snapshot]) => {
    localStorage.setItem(key, JSON.stringify(snapshot));
  }, [EVENT_KEY, fixture] as const);
  await page.reload();
  await expect(page.locator('.game-shell')).toBeVisible();
  await expect(page.locator('.table-stage')).toBeVisible();
  await expect(page.locator('.draw-plate')).toHaveCount(8);
  await expect(page.locator('.lazy-susan.lazy-susan--active')).toHaveCount(1);
  await page.evaluate(() => document.fonts.ready);
}

async function readMotionState(page: Page) {
  return page.evaluate(() => {
    const animationFor = (element: Element) => element.getAnimations().filter((animation) => animation.id.startsWith('festival-'));
    const stage = document.querySelector<HTMLElement>('.table-stage')?.getBoundingClientRect();
    const plates = Array.from(document.querySelectorAll<HTMLElement>('.draw-plate')).map((element) => {
      const rect = element.getBoundingClientRect();
      const animations = animationFor(element);
      return {
        index: Number(element.dataset.plateIndex),
        left: getComputedStyle(element).left,
        top: getComputedStyle(element).top,
        center: { x: (rect.left + rect.right) / 2, y: (rect.top + rect.bottom) / 2 },
        animationIds: animations.map((animation) => animation.id),
        animationStates: animations.map((animation) => ({ playState: animation.playState, currentTime: Number(animation.currentTime) })),
      };
    });
    const spinner = document.querySelector<HTMLElement>('.lazy-susan');
    const spinnerAnimations = spinner ? animationFor(spinner).map((animation) => ({ id: animation.id, playState: animation.playState, currentTime: Number(animation.currentTime) })) : [];
    return {
      stage: stage ? { left: stage.left, top: stage.top, width: stage.width, height: stage.height } : null,
      plates,
      spinnerAnimations,
    };
  });
}

function expectedCenter(stage: { left: number; top: number; width: number; height: number }, position: { x: number; y: number }) {
  return { x: stage.left + (position.x / 100) * stage.width, y: stage.top + (position.y / 100) * stage.height };
}

function distance(a: { x: number; y: number }, b: { x: number; y: number }) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

test('uses native compositor tracks without moving plate layout coordinates', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 900 });
  const fixture = makeDrawingFixture({ elapsedMs: 1_000, id: 'motion-steady-spin' });
  await openDrawingDemo(page, fixture);

  const initial = await readMotionState(page);
  expect(initial.plates.flatMap((plate) => plate.animationIds)).toHaveLength(8);
  expect(initial.plates.every((plate) => plate.animationStates.some((animation) => animation.playState === 'running' && animation.currentTime > 0))).toBe(true);
  expect(initial.spinnerAnimations).toHaveLength(1);
  expect(initial.spinnerAnimations[0].playState).toBe('running');
  expect(initial.plates.every((plate) => plate.left === '0px' && plate.top === '0px')).toBe(true);

  const settled = await page.evaluate(async () => {
    const plates = Array.from(document.querySelectorAll<HTMLElement>('.draw-plate'));
    const center = () => plates.map((element) => {
      const rect = element.getBoundingClientRect();
      return { x: (rect.left + rect.right) / 2, y: (rect.top + rect.bottom) / 2 };
    });
    let styleWrites = 0;
    const observer = new MutationObserver((records) => {
      styleWrites += records.filter((record) => record.attributeName === 'style').length;
    });
    plates.forEach((plate) => observer.observe(plate, { attributes: true, attributeFilter: ['style'] }));
    const before = center();
    await new Promise((resolve) => window.setTimeout(resolve, 1_000));
    const after = center();
    observer.disconnect();
    return {
      styleWrites,
      moved: Math.max(...before.map((point, index) => Math.hypot(point.x - after[index].x, point.y - after[index].y))),
      positions: plates.map((plate) => ({ left: getComputedStyle(plate).left, top: getComputedStyle(plate).top })),
    };
  });
  expect(settled.styleWrites).toBeLessThanOrEqual(2);
  expect(settled.moved).toBeGreaterThan(1);
  expect(settled.positions.every((position) => position.left === '0px' && position.top === '0px')).toBe(true);
});

test('reload, true resize, and visibility seek preserve shared in-flight time', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 900 });
  const fixture = makeDrawingFixture({ elapsedMs: 7_600, id: 'motion-reconnect' });
  await openDrawingDemo(page, fixture);

  const target = targetForIndex(3, fixture.draw!.assignments);
  const first = await readMotionState(page);
  const firstAnimation = first.plates.find((plate) => plate.index === 3)!.animationStates[0];
  expect(Math.abs(firstAnimation.currentTime - (Date.now() - fixture.draw!.startedAt))).toBeLessThan(350);
  expect(first.plates[0].left).toBe('0px');
  expect(first.plates[0].top).toBe('0px');

  await page.reload();
  await expect(page.locator('.draw-plate')).toHaveCount(8);
  await expect(page.locator('.lazy-susan.lazy-susan--active')).toHaveCount(1);
  await page.evaluate(() => document.fonts.ready);
  const reloaded = await readMotionState(page);
  const reloadedPlate = reloaded.plates.find((plate) => plate.index === 3)!;
  const reloadedAnimation = reloadedPlate.animationStates[0];
  expect(reloaded.plates.flatMap((plate) => plate.animationIds)).toHaveLength(8);
  expect(Math.abs(reloadedAnimation.currentTime - (Date.now() - fixture.draw!.startedAt))).toBeLessThan(350);
  expect(reloaded.stage).not.toBeNull();
  const reloadedExpected = expectedCenter(reloaded.stage!, getPlateTimelineState(3, reloadedAnimation.currentTime, target).position);
  expect(distance(reloadedPlate.center, reloadedExpected)).toBeLessThan(2.5);

  const beforeResize = reloaded.stage!.width;
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(async () => (await readMotionState(page)).stage?.width ?? 0).toBeLessThan(beforeResize - 20);
  await page.waitForTimeout(120);
  const resized = await readMotionState(page);
  const resizedPlate = resized.plates.find((plate) => plate.index === 3)!;
  const resizedAnimation = resizedPlate.animationStates[0];
  expect(resized.stage).not.toBeNull();
  expect(Math.abs(resizedAnimation.currentTime - (Date.now() - fixture.draw!.startedAt))).toBeLessThan(350);
  const resizedExpected = expectedCenter(resized.stage!, getPlateTimelineState(3, resizedAnimation.currentTime, target).position);
  expect(distance(resizedPlate.center, resizedExpected)).toBeLessThan(2.5);

  await page.evaluate(() => {
    const animation = document.querySelector<HTMLElement>('[data-plate-index="3"]')?.getAnimations().find((candidate) => candidate.id === 'festival-plate-3');
    if (!animation) throw new Error('plate animation missing');
    animation.pause();
    animation.currentTime = 0;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect.poll(async () => {
    const state = await readMotionState(page);
    return state.plates.find((plate) => plate.index === 3)!.animationStates[0].currentTime;
  }).toBeGreaterThan(7_200);
  const afterVisibility = await readMotionState(page);
  const afterVisibilityPlate = afterVisibility.plates.find((plate) => plate.index === 3)!;
  const afterVisibilityAnimation = afterVisibilityPlate.animationStates[0];
  const visibilityExpected = expectedCenter(afterVisibility.stage!, getPlateTimelineState(3, afterVisibilityAnimation.currentTime, target).position);
  expect(distance(afterVisibilityPlate.center, visibilityExpected)).toBeLessThan(2.5);
});

test('meaningful server-clock corrections reseek native time without ordinary frame chasing', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 900 });
  const fixture = makeDrawingFixture({ elapsedMs: 1_500, id: 'motion-clock-correction' });
  await openDrawingDemo(page, fixture);

  const correction = await page.evaluate(async (startedAt) => {
    const readCurrentTime = () => {
      const animation = document.querySelector<HTMLElement>('[data-plate-index="0"]')?.getAnimations().find((candidate) => candidate.id === 'festival-plate-0');
      return Number(animation?.currentTime);
    };
    const originalNow = Date.now;
    let shiftedCurrentTime = Number.NaN;
    let shiftedServerTime = Number.NaN;
    let restoredCurrentTime = Number.NaN;
    let restoredServerTime = Number.NaN;
    Date.now = () => originalNow() + 600;
    try {
      await new Promise((resolve) => window.setTimeout(resolve, 550));
      shiftedCurrentTime = readCurrentTime();
      shiftedServerTime = Date.now();
    } finally {
      Date.now = originalNow;
    }
    await new Promise((resolve) => window.setTimeout(resolve, 700));
    restoredCurrentTime = readCurrentTime();
    restoredServerTime = Date.now();
    return { shiftedCurrentTime, shiftedServerTime, restoredCurrentTime, restoredServerTime, startedAt };
  }, fixture.draw!.startedAt);

  expect(Math.abs(correction.shiftedCurrentTime - (correction.shiftedServerTime - correction.startedAt))).toBeLessThan(250);
  expect(Math.abs(correction.restoredCurrentTime - (correction.restoredServerTime - correction.startedAt))).toBeLessThan(300);
});

test('reduced motion cancels native tracks and settles plates at their targets', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 900 });
  const fixture = makeDrawingFixture({ elapsedMs: 1_500, id: 'motion-reduced' });
  await openDrawingDemo(page, fixture);
  const initial = await readMotionState(page);
  expect(initial.plates.flatMap((plate) => plate.animationIds)).toHaveLength(8);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect.poll(async () => (await readMotionState(page)).plates.flatMap((plate) => plate.animationIds)).toHaveLength(0);
  const settled = await readMotionState(page);
  expect(settled.stage).not.toBeNull();
  const targets = targetList(fixture.draw!.assignments);
  for (const plate of settled.plates) {
    expect(distance(plate.center, expectedCenter(settled.stage!, targets[plate.index]))).toBeLessThan(2);
  }
});

test('future-start draw holds every plate at its initial ring position', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 900 });
  const fixture = makeDrawingFixture({ elapsedMs: -2_000, id: 'motion-future-start' });
  await openDrawingDemo(page, fixture);

  const state = await readMotionState(page);
  expect(state.stage).not.toBeNull();
  expect(state.plates.flatMap((plate) => plate.animationIds)).toHaveLength(8);
  expect(state.plates.every((plate) => plate.animationStates[0].currentTime <= 1)).toBe(true);
  for (const plate of state.plates) {
    const expected = expectedCenter(state.stage!, getRingPoint(plate.index));
    expect(distance(plate.center, expected)).toBeLessThan(2);
    expect(plate.left).toBe('0px');
    expect(plate.top).toBe('0px');
  }
});

