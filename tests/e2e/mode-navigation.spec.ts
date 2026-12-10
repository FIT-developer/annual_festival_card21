import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const DEMO_EVENT_KEY = 'festival:demo:event:v1';
const DEMO_SESSION_KEY = 'festival:demo:session:v1';
const SENTINEL_EVENT = JSON.stringify({
  id: 'mode-navigation-sentinel',
  title: 'mode navigation sentinel',
  phase: 'WAITING',
  round: 37,
  checkedIn: {},
  draw: null,
  competitionId: null,
  updatedAt: 1_700_000_000_000,
});
const SENTINEL_SESSION = 'mode-navigation-session-sentinel';

type Mode = 'live' | 'demo';

function nextModeUrl(currentUrl: string, target: Mode): string {
  const next = new URL(currentUrl);
  if (target === 'demo') next.searchParams.set('demo', '1');
  else next.searchParams.delete('demo');
  return next.toString();
}

function relativeUrl(fullUrl: string): string {
  const next = new URL(fullUrl);
  return `${next.pathname}${next.search}${next.hash}`;
}

async function seedAnonymousDemoStorage(page: Page) {
  await page.evaluate(
    ({ eventKey, eventValue, sessionKey, sessionValue }) => {
      if (localStorage.getItem(eventKey) === null) localStorage.setItem(eventKey, eventValue);
      if (sessionStorage.getItem(sessionKey) === null)
        sessionStorage.setItem(sessionKey, sessionValue);
    },
    {
      eventKey: DEMO_EVENT_KEY,
      eventValue: SENTINEL_EVENT,
      sessionKey: DEMO_SESSION_KEY,
      sessionValue: SENTINEL_SESSION,
    },
  );
}

async function readDemoStorage(page: Page) {
  return page.evaluate(
    ({ eventKey, sessionKey }) => ({
      event: localStorage.getItem(eventKey),
      session: sessionStorage.getItem(sessionKey),
    }),
    { eventKey: DEMO_EVENT_KEY, sessionKey: DEMO_SESSION_KEY },
  );
}

async function expectLandingMode(page: Page, mode: Mode) {
  await expect(page.locator('.landing-shell')).toBeVisible();
  await expect(page.locator('[data-current-mode]')).toHaveAttribute('data-current-mode', mode);
  await expect(page.locator('.header-pill')).toContainText(
    mode === 'demo' ? '示範模式' : '正式模式',
  );
  await expect(page.locator('[data-mode-description]')).toContainText(
    mode === 'demo' ? '僅此瀏覽器試玩' : '跨設備即時同步',
  );
  const switchLink = page.locator('[data-mode-switch]');
  await expect(switchLink).toHaveAttribute('data-mode-switch', mode === 'demo' ? 'live' : 'demo');
  await expect(switchLink).toContainText(mode === 'demo' ? '返回正式模式' : '切換至示範模式');
}

test('anonymous mode links are real full navigations that preserve path, query, hash, and demo storage', async ({
  page,
}) => {
  await page.goto('?campaign=qa&seat=mode#switch');
  await expectLandingMode(page, 'live');
  await seedAnonymousDemoStorage(page);

  const initialStorage = await readDemoStorage(page);
  expect(initialStorage).toEqual({ event: SENTINEL_EVENT, session: SENTINEL_SESSION });

  const demoUrl = nextModeUrl(page.url(), 'demo');
  const liveSwitch = page.locator('[data-mode-switch]');
  await expect(liveSwitch).toHaveAttribute('href', relativeUrl(demoUrl));
  await expect(liveSwitch).toHaveJSProperty('tagName', 'A');
  await page
    .locator('html')
    .evaluate((element) => element.setAttribute('data-navigation-probe', 'live'));
  await liveSwitch.focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(demoUrl);
  await expectLandingMode(page, 'demo');
  await expect(page.locator('html')).not.toHaveAttribute('data-navigation-probe');
  expect(await readDemoStorage(page)).toEqual(initialStorage);

  const liveUrl = nextModeUrl(page.url(), 'live');
  const demoSwitch = page.locator('[data-mode-switch]');
  await expect(demoSwitch).toHaveAttribute('href', relativeUrl(liveUrl));
  await page
    .locator('html')
    .evaluate((element) => element.setAttribute('data-navigation-probe', 'demo'));
  await demoSwitch.click();
  await expect(page).toHaveURL(liveUrl);
  await expectLandingMode(page, 'live');
  await expect(page.locator('html')).not.toHaveAttribute('data-navigation-probe');
  expect(await readDemoStorage(page)).toEqual(initialStorage);

  const final = new URL(page.url());
  const initial = new URL(liveUrl);
  expect(final.pathname).toBe(initial.pathname);
  expect(final.search).toBe(initial.search);
  expect(final.hash).toBe(initial.hash);
});

test('mode switch stays usable and the anonymous landing has no horizontal overflow at phone and desktop widths', async ({
  page,
}) => {
  const qaDir = join(process.cwd(), 'tmp', 'qa');
  mkdirSync(qaDir, { recursive: true });

  for (const viewport of [
    { width: 320, height: 740 },
    { width: 390, height: 844 },
    { width: 1280, height: 900 },
  ]) {
    await page.setViewportSize(viewport);
    await page.goto(`?viewport=${viewport.width}#mode`);
    await expectLandingMode(page, 'live');

    const metrics = await page.locator('[data-mode-switch]').evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return {
        height: rect.height,
        left: rect.left,
        right: rect.right,
        innerWidth: window.innerWidth,
        documentWidth: document.documentElement.scrollWidth,
        bodyWidth: document.body.scrollWidth,
      };
    });
    expect(metrics.height, `${viewport.width}px mode link height`).toBeGreaterThanOrEqual(44);
    expect(metrics.left, `${viewport.width}px mode link left edge`).toBeGreaterThanOrEqual(-1);
    expect(metrics.right, `${viewport.width}px mode link right edge`).toBeLessThanOrEqual(
      viewport.width + 1,
    );
    expect(metrics.documentWidth, `${viewport.width}px document overflow`).toBeLessThanOrEqual(
      metrics.innerWidth + 1,
    );
    expect(metrics.bodyWidth, `${viewport.width}px body overflow`).toBeLessThanOrEqual(
      metrics.innerWidth + 1,
    );

    if (viewport.width === 320 || viewport.width === 390) {
      await page.screenshot({
        path: join(qaDir, `mode-home-${viewport.width}.png`),
        fullPage: true,
      });
    }
  }
});

test('authentication callout is shown only for the demo client', async ({ page }) => {
  await page.goto('?entry=auth#mode');
  await expectLandingMode(page, 'live');
  await page.getByRole('button', { name: '我是參賽者' }).click();
  let dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.demo-callout')).toHaveCount(0);
  await dialog.getByRole('button', { name: '關閉視窗' }).click();
  await expect(dialog).toBeHidden();

  const demoUrl = nextModeUrl(page.url(), 'demo');
  await page.locator('[data-mode-switch]').click();
  await expect(page).toHaveURL(demoUrl);
  await expectLandingMode(page, 'demo');
  await page.getByRole('button', { name: '我是參賽者' }).click();
  dialog = page.getByRole('dialog');
  await expect(dialog.locator('.demo-callout')).toHaveText(/示範模式/);
});

test('a logged demo participant returns from the formal landing with the demo session and event intact', async ({
  page,
}) => {
  await page.goto('?demo=1');
  await expectLandingMode(page, 'demo');
  await page.getByRole('button', { name: '我是參賽者' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: /Jacky/ }).click();
  await dialog.locator('#credential').fill('1111');
  await dialog.getByRole('button', { name: '入座', exact: true }).click();
  await expect(page.locator('.game-shell')).toBeVisible();
  await expect(page.locator('.game-header__account')).toContainText('Jacky');
  await expect(page.locator('.participant-status')).toContainText('已入席');

  const demoStorage = await readDemoStorage(page);
  expect(demoStorage.event).toBeTruthy();
  expect(JSON.parse(demoStorage.event!)).toMatchObject({
    checkedIn: { jacky: expect.objectContaining({ checkedInAt: expect.any(Number) }) },
  });
  expect(JSON.parse(demoStorage.session!)).toMatchObject({
    participantId: 'jacky',
    displayName: 'Jacky',
    role: 'participant',
  });

  const forbiddenWrites: string[] = [];
  page.on('request', (request) => {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method())) return;
    const url = new URL(request.url());
    if (url.pathname.startsWith('/api/') || /firebase|googleapis/i.test(url.hostname)) {
      forbiddenWrites.push(`${request.method()} ${request.url()}`);
    }
  });

  const formalUrl = new URL(page.url());
  formalUrl.search = '';
  formalUrl.hash = '';
  await page.goto(formalUrl.toString());
  await expectLandingMode(page, 'live');
  await expect(page.locator('.game-shell')).toHaveCount(0);
  expect(await readDemoStorage(page)).toEqual(demoStorage);

  const demoUrl = new URL(formalUrl);
  demoUrl.searchParams.set('demo', '1');
  await page.locator('[data-mode-switch]').click();
  await expect(page).toHaveURL(demoUrl.toString());
  await expect(page.locator('.game-shell')).toBeVisible();
  await expect(page.locator('.game-header__account')).toContainText('Jacky');
  await expect(page.locator('.connection-pill')).toContainText('示範模式');
  await expect(page.locator('.participant-status')).toContainText('已入席');
  expect(await readDemoStorage(page)).toEqual(demoStorage);
  expect(forbiddenWrites, 'mode navigation must not write to live auth or Firebase').toEqual([]);
});
