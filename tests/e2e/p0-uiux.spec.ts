import { expect, test, type Page } from '@playwright/test';
import { projectCompetition } from '../../shared/online-game';
import {
  acknowledgeResult,
  card,
  chooseAndComplete,
  confirmCompleteHand,
  confirmGroupComplete,
  deckWithPrefix,
  horseDrawFixture,
  onlineKey,
  openFixture,
  readCompetition,
  revealAndStartHorse,
  revealTopThree,
  SESSION_KEY,
  startedFixture,
  waitForDealFinished,
} from './online-fixtures';
import { podiumFixture, seededPreliminaryFixture } from './group-tiebreak-fixtures';

test.describe('P0 UI/UX audit fixes', () => {
  test('non-first tiebreak group shows global ranks, two-step complete, reveal first', async ({
    browser,
  }) => {
    test.setTimeout(110_000);
    // Four distinct winners above; three losers tied at 5 contest ranks 5-7.
    const fixture = seededPreliminaryFixture('e2e-p0-tiebreak-ranks', {
      bear: { winnerScore: 29, loserScore: 5 },
      carp: { winnerScore: 24, loserScore: 5 },
      plum: { winnerScore: 22, loserScore: 5 },
      bubble_tea: { winnerScore: 21, loserScore: 0 },
      dark_horse: { winnerScore: 21, loserScore: 0 },
    });
    const drawId = fixture.event.draw!.id;
    const players = ['brian', 'wei', 'jasmine'] as const;
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    try {
      const host = await context.newPage();
      await openFixture(host, fixture);
      await expect(host.locator('[data-group-score="5"]')).toContainText('本群爭第 5～7 名');
      const pages = new Map<string, Page>();
      for (const id of players) {
        const page = await context.newPage();
        await openFixture(page, fixture, {
          role: 'participant',
          participantId: id,
          displayName: id,
        });
        pages.set(id, page);
      }
      await host.locator('[data-group-start="5"]').click();
      await expect(host.locator('.group-tiebreak-active')).toContainText('本群爭第 5～7 名');
      await expect(host.locator('[data-bucket-rank-label]')).toHaveText(['第 5～7 名']);
      await expect(host.locator('[data-group-deal]')).toBeEnabled();
      await host.locator('[data-group-deal]').click();

      // Two-step guard: first press arms only, changing the card disarms.
      const first = pages.get(players[0])!;
      await expect(first.locator('[data-group-point="0"]')).toBeEnabled({ timeout: 15_000 });
      await first.locator('[data-group-point="0"]').click();
      const completeButton = first.locator('[data-group-complete]');
      await expect(completeButton).toContainText('送出後不能改');
      await completeButton.click();
      await expect(completeButton).toContainText('確定送出？送出後不能改');
      await expect
        .poll(async () => Object.keys((await readCompetition(host, drawId)).onlineRound?.ready ?? {}).length)
        .toBe(0);
      await first.locator('[data-group-point="1"]').click();
      await expect(completeButton).not.toHaveAttribute('data-group-complete-armed');
      await first.locator('[data-group-point="0"]').click();
      await confirmGroupComplete(first);
      for (const id of players.slice(1)) {
        const page = pages.get(id)!;
        await expect(page.locator('[data-group-point="0"]')).toBeEnabled({ timeout: 15_000 });
        await page.locator('[data-group-point="0"]').click();
        await confirmGroupComplete(page);
      }

      // Reveal leads the action area on mobile and labels stay global.
      await expect(host.locator('[data-group-reveal-first]')).toBeVisible({ timeout: 15_000 });
      const revealBox = await host.locator('[data-group-reveal-first]').boundingBox();
      const bucketBox = await host.locator('.group-tiebreak-buckets').boundingBox();
      expect(revealBox).not.toBeNull();
      expect(bucketBox).not.toBeNull();
      expect(revealBox!.y).toBeLessThan(bucketBox!.y);
      await expect(host.locator('[data-group-public-round]')).toContainText('第 5');
      await expect(host.locator('[data-group-public-round]')).not.toContainText('第 1 名');
      const labels = await host.locator('[data-bucket-rank-label]').allTextContents();
      expect(labels.join(' ')).toMatch(/第 [567]/);
      expect(labels.join(' ')).not.toContain('第 1');
    } finally {
      await context.close();
    }
  });

  test('online complete is two-step and host correction clears acknowledgements', async ({
    browser,
  }) => {
    test.setTimeout(110_000);
    const fixture = startedFixture('e2e-p0-correction');
    const matchId = fixture.online.competition.activeMatchId!;
    fixture.online.decks[matchId].cards = deckWithPrefix([
      card('K', 'spades'),
      card('A', 'clubs'),
      card('3', 'hearts'),
      card('2', 'diamonds'),
    ]);
    fixture.competition = projectCompetition(fixture.online);
    const drawId = fixture.event.draw!.id;
    const context = await browser.newContext();
    try {
      const host = await context.newPage();
      const jacky = await context.newPage();
      const brian = await context.newPage();
      await openFixture(host, fixture);
      await openFixture(jacky, fixture, {
        role: 'participant',
        participantId: 'jacky',
        displayName: 'Jacky',
      });
      await openFixture(brian, fixture, {
        role: 'participant',
        participantId: 'brian',
        displayName: 'Brian',
      });
      await host.locator('[data-deal-round]').click();
      await Promise.all([waitForDealFinished(jacky), waitForDealFinished(brian)]);

      await jacky.locator('[data-point-card="0"]').click();
      const completeButton = jacky.locator('[data-complete-hand]');
      await expect(completeButton).toContainText('完成選擇（送出後不能改）');
      await completeButton.click();
      await expect(completeButton).toContainText('確定送出？送出後不能改');
      await expect(jacky.locator('.oc-success')).toHaveCount(0);
      await jacky.locator('[data-point-card="1"]').click();
      await expect(completeButton).not.toHaveAttribute('data-complete-armed');
      await jacky.locator('[data-point-card="0"]').click();
      await confirmCompleteHand(jacky);
      await expect(jacky.locator('.oc-success')).toBeVisible();
      await chooseAndComplete(brian, 0);

      // Correction entry is host-only.
      await expect(host.locator('[data-correct-round="1"]')).toBeVisible({ timeout: 15_000 });
      await expect(jacky.locator('[data-correct-round]')).toHaveCount(0);
      await expect(brian.locator('[data-correct-round]')).toHaveCount(0);

      await acknowledgeResult(jacky);
      await acknowledgeResult(brian);
      await host.locator('[data-correct-round="1"]').first().click();
      const dialog = host.getByRole('dialog');
      await expect(dialog).toContainText('分數會重新計算');
      await expect(dialog).toContainText('雙方必須重新確認結果');
      // Swap Brian's roles: K vs 2 with hearts over clubs still ends 22-0,
      // so the match stays completed and both acknowledgements must clear.
      await dialog.locator('[data-correction-swap="1"]').check();
      await dialog.locator('[data-correction-reason]').fill('點數與花色用途記錄顛倒');
      await dialog.getByRole('button', { name: '確定更正' }).click();
      await expect(dialog).toBeHidden();

      const corrected = await readCompetition(host, drawId);
      expect(corrected.matches[matchId].totals).toEqual([22, 0]);
      expect(corrected.matches[matchId].status).toBe('COMPLETED');
      expect(corrected.matches[matchId].resultAck ?? {}).toEqual({});
      expect(corrected.audit.at(-1)).toMatchObject({ type: 'correction', roundNumber: 1 });
      // Both players must acknowledge the corrected result again.
      await expect(jacky.locator('[data-result-ack]')).toBeEnabled({ timeout: 15_000 });
      await expect(brian.locator('[data-result-ack]')).toBeEnabled({ timeout: 15_000 });
    } finally {
      await context.close();
    }
  });

  test('mobile seating first screen and signed-in syncing screen', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('?demo=1');
    await page.getByRole('button', { name: '我是主持人' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.locator('#credential').fill('host1111');
    await dialog.getByRole('button', { name: '進入主持台' }).click();
    await expect(page.locator('[data-seating]')).toBeVisible();
    await expect(page.locator('[data-current-user-name]')).toHaveText('主持人');
    await expect(page.locator('.checkin-meter')).toBeInViewport();
    await expect(page.locator('.rules-card')).not.toHaveAttribute('open');
    const fill = page.getByRole('button', { name: '填入示範座位' });
    if (await fill.count()) await fill.click();
    await expect(page.getByRole('button', { name: '啟動分菜' })).toBeInViewport();
  });

  test('signed-in syncing screen replaces landing and times out with retry', async ({ page }) => {
    test.setTimeout(60_000);
    await page.addInitScript(
      ({ key }) => {
        sessionStorage.setItem(key, JSON.stringify({ role: 'host', displayName: '主持人' }));
      },
      { key: SESSION_KEY },
    );
    await page.goto('?demo=1&demo-event-delay-ms=12000');
    await expect(page.locator('[data-syncing-screen]')).toContainText('已登入為 主持人，同步中');
    await expect(page.getByRole('button', { name: '我是主持人' })).toHaveCount(0);
    await expect(page.locator('[data-sync-retry]')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('[data-sync-resubscribe]')).toBeVisible();
    await expect(page.locator('[data-sync-reload]')).toBeVisible();
  });

  test('award ceremony focus mode, host-controlled reveal syncs to participants', async ({
    browser,
  }) => {
    test.setTimeout(110_000);
    const fixture = podiumFixture('e2e-p0-awards');
    const drawId = fixture.event.draw!.id;
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    try {
      const host = await context.newPage();
      const guest = await context.newPage();
      await openFixture(host, fixture);
      await openFixture(guest, fixture, {
        role: 'participant',
        participantId: 'jacky',
        displayName: 'Jacky',
      });
      await expect(host.locator('.game-shell--focus')).toBeVisible();
      await expect(host.locator('[data-focus-status-bar]')).toContainText('頒獎儀式');
      await expect(host.locator('[data-podium-masked]')).toHaveCount(3);
      await expect(host.locator('[data-final-rank="4"]')).not.toContainText('？？？');
      await expect(host.locator('[data-confirm-awards]')).toBeDisabled();
      await expect(guest.locator('[data-award-reveal-next]')).toHaveCount(0);
      await expect(guest.locator('[data-award-reveal-waiting]')).toContainText('等待主持人揭曉第 3 名');

      // Host desk sinks below the ceremony but stays reachable.
      const panelBox = await host.locator('.competition-panel').boundingBox();
      const deskBox = await host.locator('[data-host-desk]').boundingBox();
      expect(deskBox!.y).toBeGreaterThan(panelBox!.y + panelBox!.height);

      // Local expand shows the full list without advancing the ceremony.
      await host.locator('[data-award-expand-all]').click();
      await expect(host.locator('[data-final-rank="1"]')).toContainText('Jimmy');
      await expect(guest.locator('[data-final-rank="1"]')).toContainText('？？？');
      await host.locator('[data-award-expand-all]').click();

      await host.locator('[data-award-reveal-next="1"]').click();
      await expect(guest.locator('[data-final-rank="3"]')).toContainText('Berlin', {
        timeout: 15_000,
      });
      await expect(guest.locator('[data-final-rank="1"]')).toContainText('？？？');
      await host.locator('[data-award-reveal-next="2"]').click();
      await host.locator('[data-award-reveal-next="3"]').click();
      await expect(guest.locator('[data-final-rank="1"]')).toContainText('Jimmy', {
        timeout: 15_000,
      });
      await expect(host.locator('[data-confirm-awards]')).toBeEnabled();
      await host.locator('[data-confirm-awards]').click();
      await expect.poll(async () => (await readCompetition(host, drawId)).status).toBe('AWARDS');
      await expect(host.locator('[data-award-rank]')).toHaveCount(9);
      await expect(host.locator('[data-focus-status-bar]')).toContainText('頒獎儀式');
    } finally {
      await context.close();
    }
  });

  test('climbing horse next target gets an exclusive notice before the host advances', async ({
    browser,
  }) => {
    test.setTimeout(110_000);
    const fixture = horseDrawFixture('e2e-p0-horse-next');
    fixture.online.privateHorseDeck = [3, 1, 2, 4, 5, 6, 7, 8];
    fixture.competition = projectCompetition(fixture.online);
    const drawId = fixture.event.draw!.id;
    const ranking = fixture.competition.ranking!;
    const context = await browser.newContext();
    try {
      const host = await context.newPage();
      const horse = await context.newPage();
      const target = await context.newPage();
      const nextTarget = await context.newPage();
      await openFixture(host, fixture);
      await openFixture(horse, fixture, {
        role: 'participant',
        participantId: 'winnie',
        displayName: 'Winnie',
      });
      await openFixture(target, fixture, {
        role: 'participant',
        participantId: ranking[2],
        displayName: ranking[2],
      });
      await openFixture(nextTarget, fixture, {
        role: 'participant',
        participantId: ranking[1],
        displayName: ranking[1],
      });
      await horse.locator('[data-horse-card="0"]').click();
      await revealAndStartHorse(horse, host);
      const state = await readCompetition(host, drawId);
      const matchId = state.activeMatchId!;
      await host.evaluate(
        ({ key, matchId: id, deck }) => {
          const raw = JSON.parse(localStorage.getItem(key) || 'null');
          raw.decks[id] = { cards: deck, shuffleNumber: 0 };
          localStorage.setItem(key, JSON.stringify(raw));
        },
        {
          key: onlineKey(drawId),
          matchId,
          deck: deckWithPrefix([
            card('K', 'spades'),
            card('A', 'clubs'),
            card('3', 'hearts'),
            card('2', 'diamonds'),
          ]),
        },
      );
      await expect(host.locator('[data-deal-round]')).toBeEnabled();
      await host.locator('[data-deal-round]').click();
      await Promise.all([waitForDealFinished(horse), waitForDealFinished(target)]);
      await chooseAndComplete(horse, 0);
      await chooseAndComplete(target, 0);

      // Intermediate climb state: only the next target sees the yellow card.
      await expect(nextTarget.locator('[data-horse-next-target-notice]')).toBeVisible({
        timeout: 15_000,
      });
      await expect(nextTarget.locator('[data-horse-next-target-notice]')).toContainText(
        '你被黑馬指名挑戰第 2 名',
      );
      await expect(host.locator('[data-horse-next-target-notice]')).toHaveCount(0);
      await expect(horse.locator('[data-horse-next-target-notice]')).toHaveCount(0);
      await expect(target.locator('[data-horse-next-target-notice]')).toHaveCount(0);
      await expect(nextTarget.locator('[data-horse-advance-card]')).toContainText('暫定第 3 名');
    } finally {
      await context.close();
    }
  });
});
