import { expect, test, type Browser, type Page } from '@playwright/test';
import { DRAW_SLOTS, initialEvent, PARTICIPANTS, type EventSnapshot, type GroupId, type ParticipantId } from '../../shared/domain';

const EVENT_KEY = 'festival:demo:event:v1';
const SESSION_KEY = 'festival:demo:session:v1';
const EXPECTED_SEAT_NAMES = ['主持人', 'Winnie', 'R2', 'Yoro', 'Jasmine', 'Jimmy', 'Wei', 'Berlin', 'Brian', 'Jacky'];

type ViewportSnapshot = {
  layoutWidth: number;
  layoutHeight: number;
  visualWidth: number;
  visualHeight: number;
  visualScale: number;
};

type TableGeometry = {
  stage: { left: number; right: number; top: number; bottom: number; width: number; height: number };
  names: Array<{ text: string; visible: boolean; clipped: boolean; textOverflow: string }>;
  hiddenNames: string[];
  panels: Array<{ selector: string; visible: boolean; width: number; height: number }>;
  mobilePanelOrder: string[];
  chairGaps: number[];
  targets: Array<{ recipient: string; radiusPercent: number; angleError: number }>;
};

async function openRevealedDemo(page: Page) {
  await page.addInitScript(({ key, value }) => {
    sessionStorage.setItem(key, JSON.stringify(value));
  }, { key: SESSION_KEY, value: { role: 'host', displayName: '主持人' } });
  await page.goto('?demo=1');

  const now = Date.now();
  const event = initialEvent(now);
  const horse = PARTICIPANTS[0];
  const food = DRAW_SLOTS.filter((group) => group !== 'dark_horse');
  let foodIndex = 0;
  event.phase = 'REVEALED';
  event.checkedIn = Object.fromEntries(PARTICIPANTS.map((participant) => [participant.id, { checkedInAt: now }])) as EventSnapshot['checkedIn'];
  event.draw = {
    id: 'viewport-stability',
    startedAt: now - 20_000,
    revealAt: now - 6_000,
    assignments: Object.fromEntries(PARTICIPANTS.map((participant) => [
      participant.id,
      participant.id === horse.id ? 'dark_horse' : food[foodIndex++],
    ])) as Record<ParticipantId, GroupId>,
  };
  await page.evaluate(([key, snapshot]) => {
    localStorage.setItem(key, JSON.stringify(snapshot));
  }, [EVENT_KEY, event] as const);
  await page.reload();
  await expect(page.locator('.game-shell')).toBeVisible();
  await expect(page.locator('.table-stage')).toBeVisible();
  await expect(page.locator('.draw-plate.is-arrived')).toHaveCount(8);
  await expect(page.locator('.seat-horse-badge')).toHaveCount(1);
  await page.evaluate(() => document.fonts.ready);
}

async function readViewport(page: Page): Promise<ViewportSnapshot> {
  return page.evaluate(() => ({
    layoutWidth: window.innerWidth,
    layoutHeight: window.innerHeight,
    visualWidth: window.visualViewport?.width ?? window.innerWidth,
    visualHeight: window.visualViewport?.height ?? window.innerHeight,
    visualScale: window.visualViewport?.scale ?? 1,
  }));
}

async function readTableGeometry(page: Page): Promise<TableGeometry> {
  return page.evaluate(() => {
    const stage = document.querySelector<HTMLElement>('.table-stage');
    if (!stage) throw new Error('table stage is missing');
    const stageRect = stage.getBoundingClientRect();
    const center = { x: (stageRect.left + stageRect.right) / 2, y: (stageRect.top + stageRect.bottom) / 2 };
    const rect = (element: Element) => {
      const box = element.getBoundingClientRect();
      return { left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width, height: box.height };
    };
    const seats = Array.from(document.querySelectorAll<HTMLElement>('.table-seat')).map((element) => {
      const box = element.getBoundingClientRect();
      const nameplate = element.querySelector<HTMLElement>('[data-nameplate]');
      return {
        id: nameplate?.dataset.nameplate ?? '',
        x: (box.left + box.right) / 2 - center.x,
        y: (box.top + box.bottom) / 2 - center.y,
      };
    });
    const targets = Array.from(document.querySelectorAll<HTMLElement>('.draw-plate, .seat-horse-badge')).map((element) => {
      const box = element.getBoundingClientRect();
      const x = (box.left + box.right) / 2 - center.x;
      const y = (box.top + box.bottom) / 2 - center.y;
      const chair = seats.find((seat) => seat.id === element.dataset.recipient);
      const angleError = chair
        ? Math.abs(Math.atan2(x * chair.y - y * chair.x, x * chair.x + y * chair.y)) * 180 / Math.PI
        : Number.POSITIVE_INFINITY;
      return {
        recipient: element.dataset.recipient || element.dataset.plateIndex || 'unknown',
        radiusPercent: Math.hypot(x, y) / stageRect.width * 100,
        angleError,
      };
    });
    const chairGaps = seats.map((seat, index) => {
      const next = seats[(index + 1) % seats.length];
      return (Math.atan2(next.y, next.x) * 180 / Math.PI - Math.atan2(seat.y, seat.x) * 180 / Math.PI + 360) % 360;
    });
    const names = Array.from(document.querySelectorAll<HTMLElement>('.seat-nameplate__name')).map((element) => {
      const style = getComputedStyle(element);
      return {
        text: element.textContent?.trim() ?? '',
        visible: style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) !== 0,
        clipped: element.scrollWidth > element.clientWidth + 1,
        textOverflow: style.textOverflow,
      };
    });
    const hiddenNames = Array.from(document.querySelectorAll<HTMLElement>('.seat-nameplate')).filter((element) => {
      const style = getComputedStyle(element);
      return style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0;
    }).map((element) => element.querySelector<HTMLElement>('.seat-nameplate__name')?.textContent?.trim() ?? 'unknown');
    const panelSelectors = ['.host-controls', '.groups-panel', '.rules-card'];
    const panels = panelSelectors.map((selector) => {
      const element = document.querySelector<HTMLElement>(selector);
      if (!element) return { selector, visible: false, width: 0, height: 0 };
      const style = getComputedStyle(element);
      const box = element.getBoundingClientRect();
      return {
        selector,
        visible: style.display !== 'none' && style.visibility !== 'hidden' && box.width > 0 && box.height > 0,
        width: box.width,
        height: box.height,
      };
    });
    const mobilePanelOrder = [...document.querySelectorAll<HTMLElement>('.table-panel, .host-controls, .groups-panel, .rules-card')]
      .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)
      .map((element) => element.className.split(' ').find((name) => ['table-panel', 'host-controls', 'groups-panel', 'rules-card'].includes(name)) || 'unknown');
    return {
      stage: rect(stage),
      names,
      hiddenNames,
      panels,
      mobilePanelOrder,
      chairGaps,
      targets,
    };
  });
}

function expectNamesAndPanels(geometry: TableGeometry, label: string) {
  expect(geometry.hiddenNames, `${label}: hidden names`).toEqual([]);
  expect(geometry.names.map((name) => name.text).sort(), `${label}: complete names`).toEqual([...EXPECTED_SEAT_NAMES].sort());
  for (const name of geometry.names) {
    expect(name.visible, `${label}: ${name.text} visible`).toBe(true);
    expect(name.clipped, `${label}: ${name.text} not clipped`).toBe(false);
    expect(name.textOverflow, `${label}: ${name.text} not ellipsized`).not.toBe('ellipsis');
  }
  for (const panel of geometry.panels) expect(panel.visible, `${label}: ${panel.selector} visible`).toBe(true);
}

function expectRingGeometry(geometry: TableGeometry, label: string) {
  expect(geometry.chairGaps, `${label}: ten equal chair sectors`).toHaveLength(10);
  for (const gap of geometry.chairGaps) expect(gap, `${label}: chair sector`).toBeCloseTo(36, 1);
  expect(geometry.targets, `${label}: nine recipients`).toHaveLength(9);
  const radii = geometry.targets.map((target) => target.radiusPercent);
  expect(Math.max(...radii) - Math.min(...radii), `${label}: one dish ring`).toBeLessThan(0.05);
  for (const target of geometry.targets) {
    expect(target.radiusPercent, `${label}: ${target.recipient} at 27% dish ring`).toBeCloseTo(27, 1);
    expect(target.angleError, `${label}: ${target.recipient} aligned with chair`).toBeLessThan(0.1);
  }
}

async function expectStableInteraction(page: Page, expectedWidth: number, label: string) {
  const geometry = await readTableGeometry(page);
  expect(Math.abs(geometry.stage.width - expectedWidth), `${label}: stage width changed`).toBeLessThanOrEqual(1);
  expectNamesAndPanels(geometry, label);
}

async function newMobileContext(browser: Browser) {
  return browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 1,
  });
}

test('mobile touch and visual-viewport changes keep the table stable', async ({ browser }) => {
  const context = await newMobileContext(browser);
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  try {
    await openRevealedDemo(page);
    const baseline = await readTableGeometry(page);
    const baselineViewport = await readViewport(page);
    expectNamesAndPanels(baseline, 'mobile baseline');
    expect(baseline.mobilePanelOrder.slice(0, 4), 'mobile instructions/table/controls/results order').toEqual(['rules-card', 'table-panel', 'host-controls', 'groups-panel']);
    expectRingGeometry(baseline, 'mobile baseline');

    const viewportMeta = await page.locator('meta[name="viewport"]').getAttribute('content');
    expect(viewportMeta ?? '', 'accessibility zoom remains enabled').not.toMatch(/(?:user-scalable\s*=\s*no|maximum-scale\s*=\s*1)/i);

    const tapX = baseline.stage.left + baseline.stage.width / 2;
    const tapY = Math.max(1, Math.min(baselineViewport.layoutHeight - 1, baseline.stage.top + baseline.stage.height / 2));
    await page.touchscreen.tap(tapX, tapY);
    await expectStableInteraction(page, baseline.stage.width, 'after touch tap');

    await cdp.send('Input.synthesizeScrollGesture', {
      x: baselineViewport.layoutWidth / 2,
      y: Math.max(1, baselineViewport.layoutHeight - 32),
      yDistance: -480,
      speed: 900,
      gestureSourceType: 'touch',
    });
    await page.waitForTimeout(120);
    await expectStableInteraction(page, baseline.stage.width, 'after touch scroll down');
    await cdp.send('Input.synthesizeScrollGesture', {
      x: baselineViewport.layoutWidth / 2,
      y: 32,
      yDistance: 480,
      speed: 900,
      gestureSourceType: 'touch',
    });
    await page.waitForTimeout(120);
    await expectStableInteraction(page, baseline.stage.width, 'after touch scroll up');

    // ResizeObserver/window-resize notifications without a real layout resize
    // must not make the circular stage chase a transient mobile toolbar frame.
    await page.evaluate(() => {
      for (let index = 0; index < 5; index += 1) window.dispatchEvent(new Event('resize'));
      window.visualViewport?.dispatchEvent(new Event('resize'));
    });
    await page.waitForTimeout(120);
    await expectStableInteraction(page, baseline.stage.width, 'after resize notifications');

    // Headless Chrome cannot expose a real URL-bar animation. A CDP scale change
    // is the closest deterministic surrogate: visual viewport changes while the
    // layout viewport stays fixed. This also guards against disabling zoom.
    await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1.25 });
    await expect.poll(async () => (await readViewport(page)).visualScale).toBeGreaterThan(baselineViewport.visualScale);
    const scaledViewport = await readViewport(page);
    const scaledGeometry = await readTableGeometry(page);
    expect(scaledViewport.layoutWidth, 'scale keeps layout width').toBe(baselineViewport.layoutWidth);
    expect(scaledViewport.layoutHeight, 'scale keeps layout height').toBe(baselineViewport.layoutHeight);
    expect(scaledViewport.visualWidth, 'scale changes visual viewport width').toBeLessThan(baselineViewport.visualWidth);
    expect(scaledViewport.visualHeight, 'scale changes visual viewport height').toBeLessThan(baselineViewport.visualHeight);
    expect(Math.abs(scaledGeometry.stage.width - baseline.stage.width), 'visual viewport scale keeps stage width').toBeLessThanOrEqual(1);
    expectNamesAndPanels(scaledGeometry, 'after visual viewport scale');
    await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 });
    await page.waitForTimeout(80);

    // Height-only setViewportSize is intentionally not used as the toolbar
    // regression: it is a true responsive layout resize, not browser chrome.
    await page.setViewportSize({ width: 430, height: 844 });
    await page.waitForTimeout(120);
    const wider = await readTableGeometry(page);
    expect(wider.stage.width, 'true width change resizes table').toBeGreaterThan(baseline.stage.width + 10);
    expectNamesAndPanels(wider, 'wider mobile viewport');
    expectRingGeometry(wider, 'wider mobile viewport');

    await page.setViewportSize({ width: 844, height: 390 });
    await page.waitForTimeout(120);
    const landscape = await readTableGeometry(page);
    expect(Math.abs(landscape.stage.width - wider.stage.width), 'orientation change resizes table').toBeGreaterThan(20);
    expectNamesAndPanels(landscape, 'landscape viewport');
    expectRingGeometry(landscape, 'landscape viewport');

    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(120);
    const restored = await readTableGeometry(page);
    expect(restored.stage.width, 'returning to portrait restores responsive width').toBeCloseTo(baseline.stage.width, 0);
    expectNamesAndPanels(restored, 'restored mobile viewport');
    expectRingGeometry(restored, 'restored mobile viewport');
  } finally {
    await context.close();
  }
});
