import { expect, test } from '@playwright/test';
import {
  competitionKey,
  deckWithPrefix,
  depletedScoredFixture,
  horseDrawFixture,
  openFixture,
  onlineKey,
  readCompetition,
  readOnline,
  waitForDealFinished,
  card,
} from './online-fixtures';

test.describe('online card edge flows', () => {
  test('depleted decks require explicit host shuffle and preserve the running score/history', async ({
    page,
  }) => {
    const fixture = depletedScoredFixture('e2e-online-depleted-shuffle');
    const drawId = fixture.event.draw!.id;
    const matchId = fixture.online.competition.activeMatchId!;
    await openFixture(page, fixture);

    await expect(page.locator('.oc-deck-count strong')).toHaveText('3');
    await expect(page.locator('[data-reshuffle-deck]')).toBeEnabled();
    await expect(page.locator('[data-deal-round]')).toHaveCount(0);
    const before = await readCompetition(page, drawId);
    expect(before.matches[matchId].totals).toEqual([10, 0]);
    expect(before.matches[matchId].rounds['1']).toBeDefined();

    await page.locator('[data-reshuffle-deck]').click();
    await expect
      .poll(async () => (await readOnline(page, drawId)).decks[matchId].cards.length)
      .toBe(52);
    await expect
      .poll(async () => (await readCompetition(page, drawId)).matches[matchId].shuffleNumber)
      .toBe(1);
    await expect(page.locator('.oc-deck-count strong')).toHaveText('52');
    await expect(page.locator('[data-deal-round]')).toBeEnabled();

    const after = await readCompetition(page, drawId);
    expect(after.matches[matchId].totals).toEqual(before.matches[matchId].totals);
    expect(after.matches[matchId].rounds['1']).toEqual(before.matches[matchId].rounds['1']);
    expect(after.matches[matchId].shuffleEvents.at(-1)).toMatchObject({
      reason: 'remaining-under-four',
      usedBefore: 49,
      number: 1,
    });
    expect(after.matches[matchId].usedCards).toEqual([]);
    const publicRaw = await page.evaluate(
      (key) => JSON.parse(localStorage.getItem(key) || 'null'),
      competitionKey(drawId),
    );
    expect(publicRaw).not.toHaveProperty('decks');
    expect(publicRaw).not.toHaveProperty('round');
    expect(JSON.stringify(publicRaw)).not.toContain('privateHorseDeck');
  });

  test('only the horse owner may draw once, then both owners finish the horse battle and publish final ranking', async ({
    browser,
  }) => {
    const fixture = horseDrawFixture('e2e-online-horse-final-ranking');
    const drawId = fixture.event.draw!.id;
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const host = await context.newPage();
    const horse = await context.newPage();

    try {
      await Promise.all([
        openFixture(host, fixture, { role: 'host', displayName: '主持人' }),
        openFixture(horse, fixture, {
          role: 'participant',
          participantId: 'winnie',
          displayName: 'Winnie',
        }),
      ]);
      await expect(host.locator('[data-online-horse-draw]')).toBeVisible();
      await expect(horse.locator('[data-online-horse-draw]')).toBeVisible();
      await expect(host.locator('[data-horse-card]')).toHaveCount(8);
      await expect(horse.locator('[data-horse-card]')).toHaveCount(8);
      await expect(host.locator('[data-horse-card]').nth(0)).toBeDisabled();
      await expect(horse.locator('[data-horse-card]').nth(0)).toBeEnabled();
      const publicBefore = await host.evaluate(
        (key) => JSON.parse(localStorage.getItem(key) || 'null'),
        competitionKey(drawId),
      );
      expect(JSON.stringify(publicBefore)).not.toContain('privateHorseDeck');

      // Index 2 is chosen through the horse-owner UI. A host has no enabled
      // button and cannot submit the legacy rank command from this stage.
      await horse.locator('[data-horse-card="2"]').click();
      await expect
        .poll(async () => (await readCompetition(host, drawId)).status)
        .toBe('HORSE_BATTLE');
      const afterHorse = await readOnline(host, drawId);
      expect(afterHorse.horseDraw).toEqual({ requestId: expect.any(String), cardIndex: 2 });
      expect(afterHorse.competition.horseChallenge?.cardIndex).toBe(2);
      const targetId = afterHorse.competition.horseChallenge!.targetId;

      // The horse deck creates a new private match after the draw. Pin its
      // private deck only in this local fixture so the one-round final flow is
      // deterministic; the production UI still obtains it through DemoClient.
      const horseMatchId = afterHorse.competition.activeMatchId!;
      const deterministicHorseDeck = deckWithPrefix([
        card('K', 'spades'),
        card('A', 'clubs'),
        card('3', 'hearts'),
        card('2', 'diamonds'),
      ]);
      await host.evaluate(
        ({ key, matchId, cards }) => {
          const raw = JSON.parse(localStorage.getItem(key) || 'null');
          raw.decks[matchId] = { cards, shuffleNumber: 0 };
          localStorage.setItem(key, JSON.stringify(raw));
        },
        { key: onlineKey(drawId), matchId: horseMatchId, cards: deterministicHorseDeck },
      );

      const target = await context.newPage();
      await openFixture(target, fixture, {
        role: 'participant',
        participantId: targetId,
        displayName: targetId === 'jimmy' ? 'Jimmy' : targetId === 'jacky' ? 'Jacky' : targetId,
      });
      await expect(host.locator('[data-deal-round]')).toBeEnabled();
      await host.locator('[data-deal-round]').click();
      await Promise.all([waitForDealFinished(horse), waitForDealFinished(target)]);
      await Promise.all([
        horse.locator('[data-point-card="0"]').click(),
        target.locator('[data-point-card="1"]').click(),
      ]);
      await Promise.all([
        horse.locator('[data-complete-hand]').click(),
        target.locator('[data-complete-hand]').click(),
      ]);

      await expect
        .poll(async () => (await readCompetition(host, drawId)).matches[horseMatchId].status)
        .toBe('COMPLETED');
      await expect(host.locator('[data-finalize-rankings]')).toBeVisible();
      await host.locator('[data-finalize-rankings]').click();
      await expect.poll(async () => (await readCompetition(host, drawId)).status).toBe('FINALIZED');
      await expect(host.locator('[data-final-ranking]')).toBeVisible();
      await expect(host.locator('[data-final-rank]')).toHaveCount(9);
      await expect(host.locator('[data-confirm-awards]')).toBeVisible();
      await host.locator('[data-confirm-awards]').click();
      await expect.poll(async () => (await readCompetition(host, drawId)).status).toBe('AWARDS');
      await expect(host.locator('[data-award-rank]')).toHaveCount(9);

      const final = await readCompetition(host, drawId);
      expect(final.finalRanking).toHaveLength(9);
      expect(final.awards).toHaveLength(9);
      const publicAfter = await host.evaluate(
        (key) => JSON.parse(localStorage.getItem(key) || 'null'),
        competitionKey(drawId),
      );
      expect(publicAfter).not.toHaveProperty('privateHorseDeck');
      expect(publicAfter).not.toHaveProperty('round');
    } finally {
      await context.close();
    }
  });
});
