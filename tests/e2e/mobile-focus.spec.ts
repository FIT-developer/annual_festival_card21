import { expect, test, type Browser, type Page } from '@playwright/test';
import { openFixture, startedFixture, waitForDealFinished } from './online-fixtures';
import { groupTiebreakFixture, selectedTiebreakPlayers } from './group-tiebreak-fixtures';

/** The element's box sits fully inside the viewport without manual scrolling. */
async function expectInViewport(page: Page, selector: string) {
  const viewport = page.viewportSize()!;
  await expect
    .poll(async () => {
      const box = await page.locator(selector).first().boundingBox();
      if (!box) return 'missing';
      return box.y >= -1 && box.y + box.height <= viewport.height + 1
        ? 'in-viewport'
        : `y=${Math.round(box.y)} h=${Math.round(box.height)} vh=${viewport.height}`;
    })
    .toBe('in-viewport');
}

async function openSelectingPages(
  browser: Browser,
  drawId: string,
  viewport: { width: number; height: number },
) {
  const fixture = startedFixture(drawId);
  const context = await browser.newContext({ viewport });
  const host = await context.newPage();
  const player = await context.newPage();
  await openFixture(host, fixture, { role: 'host', displayName: '主持人' });
  await openFixture(player, fixture, {
    role: 'participant',
    participantId: 'jacky',
    displayName: 'Jacky',
  });
  return { context, host, player };
}

test.describe('mobile focus mode', () => {
  test('390x844: host deal button and player hand are on the first screen', async ({ browser }) => {
    const { context, host, player } = await openSelectingPages(
      browser,
      'e2e-mobile-focus-390',
      { width: 390, height: 844 },
    );
    try {
      // Focus mode reorders the page chrome after the action area.
      await expect(host.locator('.game-shell--focus')).toBeVisible();
      const bar = host.locator('[data-focus-status-bar]');
      await expect(bar).toContainText('黑熊組初賽・第 1 回合');
      await expect(bar).toContainText('Jacky 0：Brian 0');
      await expect(bar).toContainText('剩 52 張');
      // Current user is identifiable on phones: full name in the header
      // (not just the avatar initial) and in the focus status bar.
      await expect(host.locator('[data-focus-current-user]')).toHaveText('主持人');
      await expect(host.locator('.game-header__account [data-current-user-name]')).toBeVisible();
      await expect(host.locator('.game-header__account [data-current-user-name]')).toHaveText('主持人');
      await expect(host.locator('[data-open-game-rules-focus]')).toBeVisible();
      await expectInViewport(host, '[data-focus-status-bar]');
      await expectInViewport(host, '[data-deal-round]');

      // HOST DESK and the banner sit after the action area, not before it.
      const dealBox = await host.locator('[data-deal-round]').boundingBox();
      const hostDeskBox = await host.locator('[data-host-desk]').boundingBox();
      const bannerBox = await host.locator('.game-banner').boundingBox();
      expect(dealBox).not.toBeNull();
      expect(hostDeskBox!.y).toBeGreaterThan(dealBox!.y + dealBox!.height);
      expect(bannerBox!.y).toBeGreaterThan(dealBox!.y + dealBox!.height);

      await host.locator('[data-deal-round]').click();
      await waitForDealFinished(player);
      await expect(player.locator('[data-focus-status-bar]')).toContainText('剩 48 張');
      // The participant sees their own full name marked in the status bar
      // detail and in the header account area.
      await expect(player.locator('[data-focus-status-detail]')).toContainText('Jacky（我）');
      await expect(player.locator('.game-header__account [data-current-user-name]')).toBeVisible();
      await expect(player.locator('.game-header__account [data-current-user-name]')).toHaveText('Jacky');
      await expectInViewport(player, '[data-point-card="0"]');
      await expectInViewport(player, '[data-point-card="1"]');
      await expectInViewport(player, '[data-complete-hand]');
    } finally {
      await context.close();
    }
  });

  test('320x568: player hand and complete button fit the first screen', async ({ browser }) => {
    const { context, host, player } = await openSelectingPages(
      browser,
      'e2e-mobile-focus-320',
      { width: 320, height: 568 },
    );
    try {
      await expectInViewport(host, '[data-deal-round]');
      await host.locator('[data-deal-round]').click();
      await waitForDealFinished(player);
      await expectInViewport(player, '[data-focus-status-bar]');
      await expectInViewport(player, '[data-point-card="0"]');
      await expectInViewport(player, '[data-point-card="1"]');
      await expectInViewport(player, '[data-complete-hand]');
    } finally {
      await context.close();
    }
  });

  test('390x844: tiebreak hand and complete button fit the first screen', async ({ browser }) => {
    const drawId = 'e2e-mobile-focus-tiebreak';
    const fixture = groupTiebreakFixture(drawId, 2);
    const players = selectedTiebreakPlayers(2);
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    try {
      const host = await context.newPage();
      const player = await context.newPage();
      await openFixture(host, fixture, { role: 'host', displayName: '主持人' });
      await openFixture(player, fixture, {
        role: 'participant',
        participantId: players[0],
        displayName: players[0],
      });
      await host.locator('[data-group-start="24"]').click();
      await expect(host.locator('[data-group-deal]')).toBeEnabled();
      await host.locator('[data-group-deal]').click();

      await expect(player.locator('[data-group-point]')).toHaveCount(2, { timeout: 15_000 });
      await expect(player.locator('[data-focus-status-bar]')).toContainText('同分加賽');
      await expect(player.locator('[data-focus-status-bar]')).toContainText('剩');
      await expectInViewport(player, '[data-group-point="0"]');
      await expectInViewport(player, '[data-group-point="1"]');
      await expectInViewport(player, '[data-group-complete]');
    } finally {
      await context.close();
    }
  });
});
