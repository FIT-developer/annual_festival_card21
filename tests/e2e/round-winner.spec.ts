import { expect, test } from '@playwright/test';
import { confirmChoice, dealRound, projectCompetition } from '../../shared/online-game';
import { card, deckWithPrefix, openFixture, startedFixture } from './online-fixtures';

function revealedFixture(drawId: string, tied = false) {
  const now = Date.now();
  const fixture = startedFixture(drawId, now - 10_000);
  const matchId = fixture.competition.activeMatchId!;
  fixture.online.decks[matchId].cards = deckWithPrefix([card('8', 'spades'), card(tied ? '8' : '3', 'clubs'), card('2', 'hearts'), card('A', 'diamonds')]);
  let state = dealRound(fixture.online, { matchId, roundNumber: 1, requestId: 'winner-fixture' }, now - 5000);
  state = confirmChoice(state, 'jacky', `${matchId}:1`, 0, now - 1000);
  state = confirmChoice(state, 'brian', `${matchId}:1`, 0, now - 900);
  return { event: fixture.event, online: state, competition: projectCompetition(state) };
}

test('round winner keeps the gold outline through reload and loses it when the next deal begins', async ({ page }) => {
  await openFixture(page, revealedFixture('e2e-round-winner'));
  await expect(page.locator('[data-round-winner="jacky"]')).toContainText('本回合勝出');
  await expect(page.locator('[data-public-winner="jacky"]')).toBeVisible();
  await expect(page.locator('[data-round-winner="brian"]')).toHaveCount(0);
  await page.reload();
  await expect(page.locator('[data-round-winner="jacky"]')).toBeVisible();
  await page.screenshot({ path: 'tmp/qa/round-winner.png', fullPage: true });
  await page.locator('[data-deal-round]').click();
  await expect(page.locator('[data-round-winner]')).toHaveCount(0);
  await expect(page.locator('[data-public-winner]')).toHaveCount(0);
});

test('tied points do not mark either player as the round winner', async ({ page }) => {
  await openFixture(page, revealedFixture('e2e-round-tied', true));
  await expect(page.locator('[data-public-round]')).toContainText('點數平手');
  await expect(page.locator('[data-round-winner]')).toHaveCount(0);
  await expect(page.locator('[data-public-winner]')).toHaveCount(0);
});

test('reduced-motion mobile winner uses a static gold outline without overflow', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 320, height: 900 });
  await openFixture(page, revealedFixture('e2e-round-winner-reduced'));
  const winner = page.locator('[data-round-winner="jacky"]');
  await expect(winner).toBeVisible();
  const style = await winner.evaluate(element => ({ animation: getComputedStyle(element, '::after').animationName, width: innerWidth, scroll: document.documentElement.scrollWidth }));
  expect(style.animation).toBe('none');
  expect(style.scroll).toBeLessThanOrEqual(style.width + 1);
});
