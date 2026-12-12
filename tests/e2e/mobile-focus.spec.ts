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


async function expectNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => {
    const el = document.documentElement;
    return { scrollWidth: el.scrollWidth, clientWidth: el.clientWidth };
  });
  expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth + 1);
}

async function expectBoxInside(page: Page, inner: string, outer: string) {
  const innerBox = await page.locator(inner).first().boundingBox();
  const outerBox = await page.locator(outer).first().boundingBox();
  expect(innerBox).not.toBeNull();
  expect(outerBox).not.toBeNull();
  expect(innerBox!.x).toBeGreaterThanOrEqual(outerBox!.x - 1);
  expect(innerBox!.x + innerBox!.width).toBeLessThanOrEqual(outerBox!.x + outerBox!.width + 1);
  return { innerBox: innerBox!, outerBox: outerBox! };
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
  for (const width of [320, 390, 820]) {
    test(`${width}px: 4-player tiebreak complete control never overflows its card`, async ({
      browser,
    }) => {
      const drawId = `e2e-tiebreak-overflow-${width}`;
      const fixture = groupTiebreakFixture(drawId, 4);
      const players = selectedTiebreakPlayers(4);
      const context = await browser.newContext({ viewport: { width, height: 900 } });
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
        await player.locator('[data-group-point="0"]').click();
        await expect(player.locator('[data-group-complete]')).toBeEnabled();
        // Arm the two-step confirm: this is the state that squeezed the
        // hint into a vertical sliver beside an overflowing button.
        await player.locator('[data-group-complete]').click();
        await expect(player.locator('[data-group-complete-armed]')).toBeVisible();
        const hint = player.locator('.group-tiebreak-complete-row > span');
        await expect(hint).toContainText('再按一次才會送出');
        await expectNoHorizontalOverflow(player);
        const { innerBox: buttonBox, outerBox: cardBox } = await expectBoxInside(
          player,
          '[data-group-complete]',
          '.group-tiebreak-player.is-owner',
        );
        const hintBox = await hint.boundingBox();
        expect(hintBox).not.toBeNull();
        // Hint is a full-width line under the button, not a side sliver.
        expect(hintBox!.width).toBeGreaterThan(cardBox.width * 0.7);
        expect(hintBox!.y).toBeGreaterThanOrEqual(buttonBox.y + buttonBox.height - 1);
        expect(hintBox!.height).toBeLessThan(70);
        if (width <= 390) {
          // Single column: every player card fits the viewport width.
          const cards = player.locator('.group-tiebreak-player');
          await expect(cards).toHaveCount(4);
          for (let i = 0; i < 4; i += 1) {
            const box = await cards.nth(i).boundingBox();
            expect(box!.x).toBeGreaterThanOrEqual(-1);
            expect(box!.x + box!.width).toBeLessThanOrEqual(width + 1);
          }
        }
      } finally {
        await context.close();
      }
    });
  }

  for (const width of [320, 390]) {
    test(`${width}px: preliminary armed complete control stays inside its container`, async ({
      browser,
    }) => {
      const { context, host, player } = await openSelectingPages(
        browser,
        `e2e-prelim-overflow-${width}`,
        { width, height: 844 },
      );
      try {
        await host.locator('[data-deal-round]').click();
        await waitForDealFinished(player);
        await player.locator('[data-point-card="0"]').click();
        await expect(player.locator('[data-complete-hand]')).toBeEnabled();
        await player.locator('[data-complete-hand]').click();
        await expect(player.locator('[data-complete-armed]')).toBeVisible();
        await expect(player.locator('.oc-note')).toContainText('再按一次才會送出');
        await expectNoHorizontalOverflow(player);
        const viewport = player.viewportSize()!;
        const buttonBox = await player.locator('[data-complete-hand]').boundingBox();
        const noteBox = await player.locator('.oc-note').boundingBox();
        expect(buttonBox!.x).toBeGreaterThanOrEqual(-1);
        expect(buttonBox!.x + buttonBox!.width).toBeLessThanOrEqual(viewport.width + 1);
        expect(noteBox!.width).toBeGreaterThan(viewport.width * 0.6);
        expect(noteBox!.height).toBeLessThan(70);
      } finally {
        await context.close();
      }
    });
  }

});
