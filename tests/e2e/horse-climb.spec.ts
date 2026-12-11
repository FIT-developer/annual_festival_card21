import { expect, test, type Page } from '@playwright/test';
import { projectCompetition } from '../../shared/online-game';
import {
  acknowledgeResult,
  card,
  chooseAndComplete,
  deckWithPrefix,
  horseDrawFixture,
  onlineKey,
  openFixture,
  readCompetition,
  readOnline,
  revealAndStartHorse,
  revealTopThree,
  waitForDealFinished,
} from './online-fixtures';

/** Pin the active battle deck so player 0 (the horse) wins or loses in one round. */
async function seedBattleDeck(host: Page, drawId: string, horseWins: boolean) {
  const state = await readOnline(host, drawId);
  const matchId = state.competition.activeMatchId!;
  const cards = horseWins
    ? deckWithPrefix([card('K', 'spades'), card('A', 'clubs'), card('3', 'hearts'), card('2', 'diamonds')])
    : deckWithPrefix([card('A', 'clubs'), card('K', 'spades'), card('2', 'diamonds'), card('3', 'hearts')]);
  await host.evaluate(
    ({ key, matchId: id, deck }) => {
      const raw = JSON.parse(localStorage.getItem(key) || 'null');
      raw.decks[id] = { cards: deck, shuffleNumber: 0 };
      localStorage.setItem(key, JSON.stringify(raw));
    },
    { key: onlineKey(drawId), matchId, deck: cards },
  );
  return matchId;
}

async function playBattle(host: Page, horse: Page, target: Page) {
  await expect(host.locator('[data-deal-round]')).toBeEnabled();
  await host.locator('[data-deal-round]').click();
  await Promise.all([waitForDealFinished(horse), waitForDealFinished(target)]);
  await chooseAndComplete(horse, 0);
  await chooseAndComplete(target, 0);
}

test.describe('black-horse forced climb (demo)', () => {
  test('winning rank 3 forces a rank 2 challenge; losing there keeps rank 3', async ({
    browser,
  }) => {
    test.setTimeout(110_000);
    const fixture = horseDrawFixture('e2e-horse-climb');
    fixture.online.privateHorseDeck = [3, 1, 2, 4, 5, 6, 7, 8];
    fixture.competition = projectCompetition(fixture.online);
    const drawId = fixture.event.draw!.id;
    const ranking = fixture.competition.ranking!;
    const rank3Target = ranking[2];
    const rank2Target = ranking[1];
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
      const nextTarget = await context.newPage();
      await openFixture(nextTarget, fixture, {
        role: 'participant',
        participantId: rank2Target,
        displayName: rank2Target,
      });
      await expect(nextTarget.locator('[data-horse-climb-notice]')).toHaveCount(0);

      await horse.locator('[data-horse-card="0"]').click();
      // The flipped front face carries the logo only as a faded watermark.
      const confirm = horse.locator('button[data-horse-action="confirm"]');
      await expect(confirm).toBeVisible({ timeout: 10_000 });
      const watermarkOpacity = await horse
        .locator('.oh-card-watermark')
        .evaluate((element) => Number(getComputedStyle(element).opacity));
      expect(watermarkOpacity).toBeGreaterThan(0);
      expect(watermarkOpacity).toBeLessThan(0.3);
      await revealAndStartHorse(horse, host);
      await expect
        .poll(async () => (await readCompetition(host, drawId)).status)
        .toBe('HORSE_BATTLE');
      expect((await readCompetition(host, drawId)).horseChallenge?.targetId).toBe(rank3Target);

      const target = await context.newPage();
      await openFixture(target, fixture, {
        role: 'participant',
        participantId: rank3Target,
        displayName: rank3Target,
      });
      await seedBattleDeck(host, drawId, true);
      await playBattle(host, horse, target);

      // Win: provisional rank 3, forced climb, no stop/finalize entry point.
      await expect(host.locator('[data-horse-advance-card]')).toContainText('暫定第 3 名');
      await expect(host.locator('[data-horse-advance-card]')).toContainText(
        '必須繼續往上挑戰第 2 名',
      );
      await expect(host.locator('[data-horse-advance-card]')).toContainText('還不是最終排名');
      await expect(host.getByRole('button', { name: /見好就收|停止挑戰/ })).toHaveCount(0);
      await expect(host.locator('[data-finalize-rankings]')).toHaveCount(0);
      const climbAdvance = host.locator('[data-horse-climb-advance="2"]');
      await expect(climbAdvance).toHaveText('開始挑戰第 2 名');
      await expect(climbAdvance).toBeDisabled();

      await acknowledgeResult(horse);
      await expect(climbAdvance).toBeDisabled();
      await acknowledgeResult(target);
      await expect(climbAdvance).toBeEnabled();
      await climbAdvance.click();

      await expect
        .poll(async () => (await readCompetition(host, drawId)).activeMatchId)
        .toBe('horse:2');
      const climbing = await readCompetition(host, drawId);
      expect(climbing.status).toBe('HORSE_BATTLE');
      expect(climbing.finalRanking).toBeNull();
      expect(climbing.horseChallenge?.battles).toHaveLength(2);
      expect(climbing.matches['horse:2'].players).toEqual(['winnie', rank2Target]);
      // The next challenged participant is notified in the public state.
      await expect(nextTarget.locator('[data-horse-climb-notice]')).toBeVisible({
        timeout: 10_000,
      });
      await expect(nextTarget.locator('[data-horse-climb-notice]')).toContainText(
        '你被黑馬指名挑戰第 2 名',
      );

      // Lose the rank 2 battle: the horse keeps the secured rank 3.
      await seedBattleDeck(host, drawId, false);
      await playBattle(host, horse, nextTarget);
      await expect(host.locator('[data-horse-advance-card]')).toContainText('黑馬將排第 3 名');
      await acknowledgeResult(horse);
      await acknowledgeResult(nextTarget);
      await expect(host.locator('[data-finalize-rankings]')).toBeEnabled();
      await host.locator('[data-finalize-rankings]').click();
      await expect
        .poll(async () => (await readCompetition(host, drawId)).status)
        .toBe('FINALIZED');
      const final = await readCompetition(host, drawId);
      expect(final.finalRanking?.indexOf('winnie')).toBe(2);
      expect(final.finalRanking).toHaveLength(9);
      // Ceremony masks the top three until the host reveals them in order.
      await expect(host.locator('[data-final-rank="3"]')).toContainText('？？？');
      await revealTopThree(host);
      await expect(host.locator('[data-final-rank="3"]')).toContainText('Winnie');
    } finally {
      await context.close();
    }
  });
});
