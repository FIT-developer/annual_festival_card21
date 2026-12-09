import { expect, test } from '@playwright/test';
import {
  competitionKey,
  deckWithPrefix,
  openFixture,
  readCompetition,
  readOnline,
  startedFixture,
  waitForDealFinished,
  type DemoFixture,
  card,
} from './online-fixtures';
import { dealRound, projectCompetition } from '../../shared/online-game';

function deterministicRound(fixture: DemoFixture) {
  const matchId = fixture.online.competition.activeMatchId!;
  fixture.online.decks[matchId].cards = deckWithPrefix([
    card('K', 'spades'), // A1
    card('A', 'clubs'), // B1
    card('3', 'hearts'), // A2
    card('2', 'diamonds'), // B2
  ]);
  fixture.competition = projectCompetition(fixture.online);
  return matchId;
}

test.describe('online card competition demo', () => {
  test('host deal progress advances through every card timestamp', async ({ page }) => {
    const start = Date.now() + 1000;
    const fixture = startedFixture('e2e-deal-timeline', start - 1000);
    const matchId = deterministicRound(fixture);
    fixture.online = dealRound(
      fixture.online,
      { matchId, roundNumber: 1, requestId: 'timeline-deal' },
      start - 400,
    );
    fixture.competition = projectCompetition(fixture.online);
    await page.clock.install({ time: new Date(start - 1000) });
    await page.clock.pauseAt(new Date(start - 500));
    await openFixture(page, fixture);
    await expect(page.locator('.oc-deal-step--done')).toHaveCount(0);
    await page.clock.runFor(510);
    await expect(page.locator('.oc-deal-step--done')).toHaveCount(1);
    for (const count of [2, 3, 4]) {
      await page.clock.runFor(450);
      await expect(page.locator('.oc-deal-step--done')).toHaveCount(count);
    }
  });
  test('deals A1/B1/A2/B2, keeps hands private, scores once after both choices, and survives reload', async ({
    browser,
  }) => {
    const fixture = startedFixture('e2e-online-private-round');
    const matchId = deterministicRound(fixture);
    const drawId = fixture.event.draw!.id;
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const host = await context.newPage();
    const jacky = await context.newPage();
    const brian = await context.newPage();
    const spectator = await context.newPage();

    try {
      await Promise.all([
        openFixture(host, fixture, { role: 'host', displayName: '主持人' }),
        openFixture(jacky, fixture, {
          role: 'participant',
          participantId: 'jacky',
          displayName: 'Jacky',
        }),
        openFixture(brian, fixture, {
          role: 'participant',
          participantId: 'brian',
          displayName: 'Brian',
        }),
        openFixture(spectator, fixture, {
          role: 'participant',
          participantId: 'berlin',
          displayName: 'Berlin',
        }),
      ]);

      await expect(host.locator('[data-deal-round]')).toBeEnabled();
      await host.locator('[data-deal-round]').click();
      await expect
        .poll(async () => (await readCompetition(host, drawId)).onlineRound?.phase ?? null)
        .toBe('SELECTING');

      // The public projection contains only timing/readiness; no private round,
      // hands, or choices can be recovered from the public localStorage node.
      const publicDuringDeal = await host.evaluate(
        (key) => JSON.parse(localStorage.getItem(key) || 'null'),
        competitionKey(drawId),
      );
      expect(publicDuringDeal).not.toHaveProperty('round');
      expect(JSON.stringify(publicDuringDeal)).not.toContain('hands');
      expect(JSON.stringify(publicDuringDeal)).not.toContain('choices');
      const privateDuringDeal = await readOnline(host, drawId);
      expect(privateDuringDeal.round?.hands).toBeDefined();
      expect(privateDuringDeal.round?.hands?.jacky).toHaveLength(2);
      expect(privateDuringDeal.round?.hands?.brian).toHaveLength(2);

      // Host and an unrelated participant get only the observer card backs.
      await expect(host.locator('.oc-owner-hand')).toHaveCount(0);
      await expect(host.locator('.oc-observer-hand')).toBeVisible();
      await expect(spectator.locator('.oc-owner-hand')).toHaveCount(0);
      await expect(spectator.locator('.oc-observer-hand')).toBeVisible();
      await expect(host.locator('.oc-card-face')).toHaveCount(0);
      await expect(spectator.locator('.oc-card-face')).toHaveCount(0);

      // Each owner sees exactly two cards, with no other player's face in the DOM.
      await waitForDealFinished(jacky);
      await waitForDealFinished(brian);
      await expect(jacky.locator('.oc-owner-hand .oc-card-face--hand')).toHaveCount(2);
      await expect(brian.locator('.oc-owner-hand .oc-card-face--hand')).toHaveCount(2);
      await expect(jacky.locator('.oc-owner-hand')).toContainText('K');
      await expect(jacky.locator('.oc-owner-hand')).toContainText('3');
      await expect(brian.locator('.oc-owner-hand')).toContainText('A');
      await expect(brian.locator('.oc-owner-hand')).toContainText('2');
      await expect(jacky.locator('.oc-owner-hand')).not.toContainText('♦ 方塊');
      await expect(brian.locator('.oc-owner-hand')).not.toContainText('♠ 黑桃');

      // Both owners choose concurrently. Point index 0 is intentionally used
      // for Jacky, while Brian chooses index 1 to exercise the falsy-index path.
      await Promise.all([
        jacky.locator('[data-point-card="0"]').click(),
        brian.locator('[data-point-card="1"]').click(),
      ]);
      await Promise.all([
        jacky.locator('[data-complete-hand]').click(),
        brian.locator('[data-complete-hand]').click(),
      ]);

      await expect
        .poll(async () => (await readCompetition(host, drawId)).onlineRound?.phase ?? null)
        .toBe('REVEALED');
      const saved = await readCompetition(host, drawId);
      const match = saved.matches[matchId];
      expect(match.status).toBe('COMPLETED');
      expect(match.totals).toEqual([22, 0]);
      expect(Object.keys(match.rounds)).toEqual(['1']);
      expect(match.rounds['1'].cards).toEqual([
        [
          { rank: 'K', suit: 'spades', use: 'point' },
          { rank: '3', suit: 'hearts', use: 'suit' },
        ],
        [
          { rank: '2', suit: 'diamonds', use: 'point' },
          { rank: 'A', suit: 'clubs', use: 'suit' },
        ],
      ]);

      // Public reveal is shared by the host, owners, and spectator; it is the
      // first time the four faces are visible to everyone.
      for (const currentPage of [host, jacky, brian, spectator]) {
        await expect(currentPage.locator('[data-public-round]')).toBeVisible();
        await expect(currentPage.locator('[data-public-round] .oc-public-card')).toHaveCount(4);
      }
      const publicAfterReveal = await host.evaluate(
        (key) => JSON.parse(localStorage.getItem(key) || 'null'),
        competitionKey(drawId),
      );
      expect(publicAfterReveal.onlineRound.phase).toBe('REVEALED');
      expect(publicAfterReveal).not.toHaveProperty('round');
      expect(JSON.stringify(publicAfterReveal)).not.toContain('hands');
      expect(JSON.stringify(publicAfterReveal)).not.toContain('choices');

      // A reload keeps the published history and does not score a second time.
      await jacky.reload();
      await expect(jacky.locator('.competition-panel')).toBeVisible();
      await expect(jacky.locator('[data-public-round]')).toBeVisible();
      await expect
        .poll(async () =>
          Object.keys((await readCompetition(jacky, drawId)).matches[matchId].rounds),
        )
        .toHaveLength(1);
    } finally {
      await context.close();
    }
  });

  test('host reloads during a selecting round without gaining private cards or manual submit controls', async ({
    page,
  }) => {
    const fixture = startedFixture('e2e-online-reload-selecting');
    deterministicRound(fixture);
    const drawId = fixture.event.draw!.id;
    await openFixture(page, fixture);

    await page.locator('[data-deal-round]').click();
    await expect(page.locator('.oc-deal-stage')).toBeVisible();
    await expect(
      page.locator('[data-card-rank], [data-card-suit], [data-card-role], [data-confirm-round]'),
    ).toHaveCount(0);
    await page.reload();
    await expect(page.locator('.oc-deal-stage')).toBeVisible();
    await expect(page.locator('.oc-observer-hand')).toBeVisible();
    await expect(page.locator('.oc-card-face')).toHaveCount(0);
    const current = await readCompetition(page, drawId);
    expect(current.onlineRound).toMatchObject({
      matchId: fixture.online.competition.activeMatchId,
      phase: 'SELECTING',
    });
  });

  test('a completed choice survives reload while the peer keeps an unsubmitted choice private', async ({
    browser,
  }) => {
    const fixture = startedFixture('e2e-ready-reload');
    deterministicRound(fixture);
    const drawId = fixture.event.draw!.id;
    const context = await browser.newContext();
    try {
      const host = await context.newPage();
      const a = await context.newPage();
      const b = await context.newPage();
      await openFixture(host, fixture);
      await openFixture(a, fixture, {
        role: 'participant',
        participantId: 'jacky',
        displayName: 'Jacky',
      });
      await openFixture(b, fixture, {
        role: 'participant',
        participantId: 'brian',
        displayName: 'Brian',
      });
      await host.locator('[data-deal-round]').click();
      await Promise.all([waitForDealFinished(a), waitForDealFinished(b)]);
      await b.locator('[data-point-card="1"]').click();
      await a.locator('[data-point-card="0"]').click();
      await a.locator('[data-complete-hand]').click();
      await expect(host.locator('.oc-ready-list')).toContainText('Jacky・已完成');
      await expect(b.locator('[data-point-card="1"]')).toHaveAttribute('aria-pressed', 'true');
      expect((await readCompetition(host, drawId)).onlineRound?.phase).toBe('SELECTING');
      await expect(host.locator('.oc-public-card')).toHaveCount(0);
      await a.reload();
      await expect(a.locator('.oc-lock-chip')).toBeVisible();
      await expect(a.locator('[data-point-card="0"]')).toBeDisabled();
      await expect(a.locator('.oc-owner-hand .oc-card-face--hand')).toHaveCount(2);
      await b.locator('[data-complete-hand]').click();
      await expect(host.locator('[data-public-round] .oc-public-card')).toHaveCount(4);
      expect((await readCompetition(host, drawId)).matches['preliminary:bear'].totals).toEqual([
        22, 0,
      ]);
    } finally {
      await context.close();
    }
  });

  for (const width of [320, 390, 768, 1440]) {
    test(`owner hand and host controls fit ${width}px without horizontal overflow`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      const fixture = startedFixture(`e2e-online-layout-${width}`);
      const matchId = deterministicRound(fixture);
      fixture.online = dealRound(
        fixture.online,
        { matchId, roundNumber: 1, requestId: 'layout-deal' },
        Date.now() - 3000,
      );
      fixture.competition = projectCompetition(fixture.online);
      await openFixture(page, fixture, {
        role: 'participant',
        participantId: 'jacky',
        displayName: 'Jacky',
      });
      await expect(page.locator('.oc-card-face--hand')).toHaveCount(2);
      await page.locator('[data-point-card="0"]').click();
      await expect(page.locator('[data-complete-hand]')).toBeEnabled();
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
      ).toBe(true);
      await page.screenshot({ path: `tmp/qa/online-owner-${width}.png`, fullPage: true });
    });
  }
});
