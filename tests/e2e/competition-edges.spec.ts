import { expect, test } from '@playwright/test';
import { projectCompetition } from '../../shared/online-game';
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
  acknowledgeResult,
  card,
  revealAndStartHorse,
  confirmCompleteHand,
  revealTopThree,
} from './online-fixtures';

test.describe('online card edge flows', () => {
  test('a failed challenge against rank four inserts the horse at five and shifts the later awards', async ({
    browser,
  }) => {
    const fixture = horseDrawFixture('e2e-horse-failure-next-rank');
    fixture.online.privateHorseDeck = [4, 1, 2, 3, 5, 6, 7, 8];
    fixture.competition = projectCompetition(fixture.online);
    const drawId = fixture.event.draw!.id;
    const context = await browser.newContext();
    try {
      const host = await context.newPage();
      const horse = await context.newPage();
      await openFixture(host, fixture);
      await openFixture(horse, fixture, {
        role: 'participant',
        participantId: 'winnie',
        displayName: 'Winnie',
      });
      await horse.locator('[data-horse-card="0"]').click();
      await revealAndStartHorse(horse, host);
      await expect
        .poll(async () => (await readCompetition(host, drawId)).status)
        .toBe('HORSE_BATTLE');
      const state = await readOnline(host, drawId);
      const original = [...state.competition.ranking!];
      const targetId = state.competition.horseChallenge!.targetId;
      expect(targetId).toBe(original[3]);
      const matchId = state.competition.activeMatchId!;
      state.decks[matchId] = {
        cards: deckWithPrefix([
          card('A', 'clubs'),
          card('K', 'spades'),
          card('2', 'diamonds'),
          card('3', 'hearts'),
        ]),
        shuffleNumber: 0,
      };
      await host.evaluate(({ key, value }) => localStorage.setItem(key, JSON.stringify(value)), {
        key: onlineKey(drawId),
        value: state,
      });
      const target = await context.newPage();
      await openFixture(target, fixture, {
        role: 'participant',
        participantId: targetId,
        displayName: targetId,
      });
      await expect(host.locator('[data-horse-result]')).toContainText('輸了排第 5 名');
      await host.locator('[data-deal-round]').click();
      await Promise.all([waitForDealFinished(horse), waitForDealFinished(target)]);
      await Promise.all([
        horse.locator('[data-point-card="0"]').click(),
        target.locator('[data-point-card="0"]').click(),
      ]);
      await Promise.all([
        confirmCompleteHand(horse),
        confirmCompleteHand(target),
      ]);
      await expect(host.locator('.competition-finalize-card')).toContainText('黑馬將排第 5 名');
      await acknowledgeResult(horse);
      await acknowledgeResult(target);
      await expect(host.locator('[data-finalize-rankings]')).toBeEnabled();
      await host.locator('[data-finalize-rankings]').click();
      const expected = [...original];
      expected.splice(4, 0, 'winnie');
      await expect
        .poll(async () => (await readCompetition(host, drawId)).finalRanking)
        .toEqual(expected);
      await expect(host.locator('[data-final-rank="5"]')).toContainText('Winnie');
      await revealTopThree(host);
      await host.locator('[data-confirm-awards]').click();
      await expect.poll(async () => (await readCompetition(host, drawId)).status).toBe('AWARDS');
      const result = await readCompetition(host, drawId);
      expect(result.awards?.find((award) => award.participantId === 'winnie')).toMatchObject({
        rank: 5,
        amount: 8600,
      });
      expect(new Set(result.finalRanking).size).toBe(9);
    } finally {
      await context.close();
    }
  });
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
    // Card index 2 draws rank 1, so winning this battle tops the climb and
    // finalizes; winning a lower rank would force another challenge.
    fixture.online.privateHorseDeck = [2, 3, 1, 4, 5, 6, 7, 8];
    fixture.competition = projectCompetition(fixture.online);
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
      await revealAndStartHorse(horse, host);
      await expect
        .poll(async () => (await readCompetition(host, drawId)).status)
        .toBe('HORSE_BATTLE');
      const afterHorse = await readOnline(host, drawId);
      expect(afterHorse.horseDraw).toMatchObject({ requestId: expect.any(String), cardIndex: 2 });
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
        confirmCompleteHand(horse),
        confirmCompleteHand(target),
      ]);

      await expect
        .poll(async () => (await readCompetition(host, drawId)).matches[horseMatchId].status)
        .toBe('COMPLETED');
      await expect(host.locator('[data-finalize-rankings]')).toBeVisible();
      await expect(host.locator('[data-finalize-rankings]')).toBeDisabled();
      await acknowledgeResult(horse);
      await acknowledgeResult(target);
      await expect(host.locator('[data-finalize-rankings]')).toBeEnabled();
      await host.locator('[data-finalize-rankings]').click();
      await expect.poll(async () => (await readCompetition(host, drawId)).status).toBe('FINALIZED');
      await expect(host.locator('[data-final-ranking]')).toBeVisible();
      await expect(host.locator('[data-final-rank]')).toHaveCount(9);
      await expect(host.locator('[data-confirm-awards]')).toBeVisible();
      await revealTopThree(host);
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
