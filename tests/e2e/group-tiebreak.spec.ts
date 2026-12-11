import { expect, test, type Browser, type Page } from '@playwright/test';
import { resolvedRankingOrder, type Competition } from '../../shared/competition';
import { PARTICIPANTS, type ParticipantId } from '../../shared/domain';
import { projectCompetition } from '../../shared/online-game';
import {
  competitionKey,
  onlineKey,
  openFixture,
  readCompetition,
  readOnline,
  confirmGroupComplete,
  type DemoFixture,
} from './online-fixtures';
import {
  groupRoundPrefix,
  groupTiebreakFixture,
  replaceGroupDeck,
  selectedTiebreakPlayers,
} from './group-tiebreak-fixtures';

const NAME_BY_ID = Object.fromEntries(
  PARTICIPANTS.map((entry) => [entry.id, entry.name]),
) as Record<ParticipantId, string>;

function groupId(competition: Competition) {
  return competition.activeTiebreakId ?? 'tiebreak-group:24';
}

function groupPlayers(competition: Competition) {
  const id = groupId(competition);
  return competition.groupTiebreaks?.[id]?.players ?? [];
}

function groupCards(page: Page, participantId: ParticipantId) {
  return page.locator(
    `[data-group-player="${participantId}"] [data-group-card], ` +
      `[data-group-player="${participantId}"] [data-group-card-face], ` +
      `[data-group-player="${participantId}"] .oc-card-face`,
  );
}

async function installGroupDeck(
  page: Page,
  drawId: string,
  prefix: ReturnType<typeof groupRoundPrefix>,
) {
  const state = await readOnline(page, drawId);
  replaceGroupDeck(state, prefix);
  await page.evaluate(({ key, value }) => localStorage.setItem(key, JSON.stringify(value)), {
    key: onlineKey(drawId),
    value: state,
  });
  await page.reload();
  await expect(page.locator('[data-group-tiebreak]')).toBeVisible();
}

async function setDeckBelowThreshold(page: Page, drawId: string) {
  const state = await readOnline(page, drawId);
  const activeId = state.competition.activeTiebreakId;
  if (!activeId) throw new Error('Expected active tiebreak while testing the shuffle threshold.');
  const pendingSize = state.competition.groupTiebreaks![activeId].buckets.find(
    (bucket) => bucket.length > 1,
  )!.length;
  const remainingCount = 2 * pendingSize - 1;
  state.decks[activeId].cards = state.decks[activeId].cards.slice(0, remainingCount);
  if (state.competition.onlineRound?.matchId === activeId)
    state.competition.onlineRound.deckRemaining = state.decks[activeId].cards.length;
  const projected = projectCompetition(state);
  await page.evaluate(
    ({ onlineStorageKey, publicStorageKey, value, publicValue }) => {
      localStorage.setItem(onlineStorageKey, JSON.stringify(value));
      localStorage.setItem(publicStorageKey, JSON.stringify(publicValue));
    },
    {
      onlineStorageKey: onlineKey(drawId),
      publicStorageKey: competitionKey(drawId),
      value: state,
      publicValue: projected,
    },
  );
  await page.reload();
  await expect(page.locator('[data-group-tiebreak]')).toBeVisible();
  return remainingCount;
}

async function openGroupPages(browser: Browser, fixture: DemoFixture, players: ParticipantId[]) {
  const context = await browser.newContext({ viewport: { width: 1024, height: 900 } });
  const host = await context.newPage();
  const participantPages = new Map<ParticipantId, Page>();
  for (const participantId of players) participantPages.set(participantId, await context.newPage());
  await Promise.all([
    openFixture(host, fixture, { role: 'host', displayName: '主持人' }),
    ...players.map((participantId) =>
      openFixture(participantPages.get(participantId)!, fixture, {
        role: 'participant',
        participantId,
        displayName: NAME_BY_ID[participantId],
      }),
    ),
  ]);
  return { context, host, participantPages };
}

async function startGroup(host: Page, drawId: string, score = 24) {
  await expect(host.locator(`[data-group-start="${score}"]`)).toBeVisible();
  await expect(host.locator(`[data-group-start="${score}"]`)).toBeEnabled();
  await host.locator(`[data-group-start="${score}"]`).click();
  await expect
    .poll(async () => (await readCompetition(host, drawId)).activeTiebreakId ?? null)
    .toBe(`tiebreak-group:${score}`);
}

async function dealGroup(host: Page, drawId: string) {
  await expect(host.locator('[data-group-deal]')).toBeEnabled();
  await host.locator('[data-group-deal]').click();
  await expect
    .poll(async () => (await readCompetition(host, drawId)).onlineRound?.phase ?? null)
    .toBe('SELECTING');
}

async function completeGroupPlayer(page: Page, pointIndex: 0 | 1 = 0) {
  await expect(page.locator('[data-group-point]')).toHaveCount(2, { timeout: 15_000 });
  await expect(page.locator(`[data-group-point="${pointIndex}"]`)).toBeEnabled();
  await page.locator(`[data-group-point="${pointIndex}"]`).click();
  await confirmGroupComplete(page);
  // Wait for this player's own submission to register.  Generic text such as
  // 等待/已鎖定 already exists on the stage before submitting, so it cannot
  // prove the async demo mutation (Web Lock + localStorage write) finished.
  // The last player to complete reveals the round instead, which removes the
  // complete button, so accept the public round as the submitted signal too.
  await expect
    .poll(async () => {
      const submitted = await page
        .locator('[data-group-complete]')
        .filter({ hasText: '已完成選牌' })
        .count();
      const revealed = await page.locator('[data-group-public-round]').count();
      return submitted + revealed;
    })
    .toBeGreaterThan(0);
}

test.describe('all-player group tiebreaks', () => {
  for (const size of [2, 3, 4] as const) {
    test(`deals two private cards to every ${size}-player tie and reveals only after all complete`, async ({
      browser,
    }) => {
      test.setTimeout(110_000);
      const drawId = `e2e-group-tiebreak-${size}`;
      const fixture = groupTiebreakFixture(drawId, size);
      const players = selectedTiebreakPlayers(size);
      const { context, host, participantPages } = await openGroupPages(browser, fixture, players);

      try {
        await startGroup(host, drawId);
        const firstPrefix = groupRoundPrefix(size, 1);
        await installGroupDeck(host, drawId, firstPrefix);
        await dealGroup(host, drawId);

        const selecting = await readCompetition(host, drawId);
        const active = groupId(selecting);
        expect(selecting.onlineRound?.players).toEqual(players);
        expect(selecting.groupTiebreaks?.[active]?.rounds ?? {}).toEqual({});
        expect(JSON.stringify(selecting)).not.toContain('hands');
        expect(JSON.stringify(selecting)).not.toContain('choices');
        await expect(host.locator('[data-group-point]')).toHaveCount(0);
        await expect(host.locator('[data-tiebreak-rule-hint]')).toBeVisible();
        await expect(host.locator('[data-tiebreak-rule-hint]')).toContainText('同點比花色牌的花色');

        for (const playerId of players) {
          const playerPage = participantPages.get(playerId)!;
          await expect(playerPage.locator(`[data-group-player="${playerId}"]`)).toBeVisible();
          await expect(groupCards(playerPage, playerId)).toHaveCount(2);
          await expect(playerPage.locator('[data-group-point]')).toHaveCount(2);
        }

        // Leave one owner unsubmitted.  The public projection still contains
        // only readiness/timing, while each submitted choice remains private.
        for (const playerId of players.slice(0, -1))
          await completeGroupPlayer(participantPages.get(playerId)!);
        // Submissions land in shared demo storage asynchronously; poll the
        // public projection until every submitted player shows as ready.
        await expect
          .poll(
            async () =>
              Object.keys((await readCompetition(host, drawId)).onlineRound?.ready ?? {}).length,
          )
          .toBe(size - 1);
        const partial = await readCompetition(host, drawId);
        expect(partial.onlineRound?.phase).toBe('SELECTING');
        expect(Object.keys(partial.onlineRound?.ready ?? {})).toHaveLength(size - 1);
        const partialRounds = Object.values(partial.groupTiebreaks?.[active]?.rounds ?? {});
        expect(partialRounds.every((round) => Object.keys(round.cards ?? {}).length === 0)).toBe(
          true,
        );

        // A ready participant can reload without losing the immutable choice.
        const firstOwner = participantPages.get(players[0])!;
        await firstOwner.reload();
        await expect(firstOwner.locator('[data-group-tiebreak]')).toBeVisible();
        await expect(firstOwner.locator('[data-group-point="0"]')).toHaveClass(/is-selected/);
        const reloadedComplete = firstOwner.locator('[data-group-complete]');
        if (await reloadedComplete.count()) await expect(reloadedComplete).toBeDisabled();

        await completeGroupPlayer(participantPages.get(players.at(-1)!)!);
        await expect
          .poll(async () => (await readCompetition(host, drawId)).onlineRound?.phase ?? null)
          .toBe('REVEALED');
        for (const page of [host, ...participantPages.values()]) {
          await expect(page.locator('[data-group-public-round]')).toBeVisible();
          await expect(page.locator('[data-group-public-round]')).toContainText(
            NAME_BY_ID[players[0]],
          );
        }
        const revealed = await readCompetition(host, drawId);
        const revealedGroup = revealed.groupTiebreaks?.[active];
        const revealedRound = Object.values(revealedGroup?.rounds ?? {}).at(-1);
        expect(Object.keys(revealedRound?.cards ?? {})).toHaveLength(size);
        expect(Object.keys(revealedRound?.pointValues ?? {})).toHaveLength(size);

        if (size === 4) {
          // K/Q are fixed singletons; only the J/J bucket is dealt again.
          expect(revealedGroup?.buckets).toEqual([
            [players[0]],
            [players[1]],
            [players[2], players[3]],
          ]);
          const secondPrefix = groupRoundPrefix(size, 2);
          const remainingCount = await setDeckBelowThreshold(host, drawId);
          const thresholdState = await readOnline(host, drawId);
          const thresholdId = thresholdState.competition.activeTiebreakId!;
          expect(thresholdState.decks[thresholdId].cards).toHaveLength(remainingCount);
          await expect(host.locator('[data-group-shuffle], [data-reshuffle-deck]')).toHaveCount(1);
          await expect(host.locator('[data-group-shuffle], [data-reshuffle-deck]')).toBeEnabled();
          await expect(host.locator('[data-group-deal]')).toBeDisabled();
          await host.locator('[data-group-shuffle], [data-reshuffle-deck]').click();
          await expect
            .poll(async () => (await readOnline(host, drawId)).decks[thresholdId].cards.length)
            .toBe(52);
          const shuffled = await readCompetition(host, drawId);
          expect(shuffled.groupTiebreaks?.[active]?.buckets).toEqual(revealedGroup?.buckets);
          expect(Object.keys(shuffled.groupTiebreaks?.[active]?.rounds ?? {})).toHaveLength(1);

          const secondState = await readOnline(host, drawId);
          replaceGroupDeck(secondState, secondPrefix);
          const secondProjected = projectCompetition(secondState);
          await host.evaluate(
            ({ onlineStorageKey, publicStorageKey, value, publicValue }) => {
              localStorage.setItem(onlineStorageKey, JSON.stringify(value));
              localStorage.setItem(publicStorageKey, JSON.stringify(publicValue));
            },
            {
              onlineStorageKey: onlineKey(drawId),
              publicStorageKey: competitionKey(drawId),
              value: secondState,
              publicValue: secondProjected,
            },
          );
          await host.reload();
          await dealGroup(host, drawId);
          await expect(participantPages.get(players[0])!.locator('[data-group-point]')).toHaveCount(
            0,
          );
          await expect(participantPages.get(players[1])!.locator('[data-group-point]')).toHaveCount(
            0,
          );
          await expect(participantPages.get(players[2])!.locator('[data-group-point]')).toHaveCount(
            2,
          );
          await expect(participantPages.get(players[3])!.locator('[data-group-point]')).toHaveCount(
            2,
          );
          await Promise.all([
            completeGroupPlayer(participantPages.get(players[2])!),
            completeGroupPlayer(participantPages.get(players[3])!),
          ]);
          await expect
            .poll(
              async () => (await readCompetition(host, drawId)).groupTiebreaks?.[active]?.status,
            )
            .toBe('COMPLETED');
        }

        // Ranking confirmation is derived from buckets. The host has no
        // arbitrary order controls with which to swap a resolved player.
        await expect(host.locator('[data-group-tiebreak] select')).toHaveCount(0);
        const beforeConfirm = await readCompetition(host, drawId);
        const expectedOrder = resolvedRankingOrder(beforeConfirm);
        await expect(host.locator('[data-group-confirm-ranking]')).toBeEnabled();
        await host.locator('[data-group-confirm-ranking]').click();
        await expect
          .poll(async () => (await readCompetition(host, drawId)).status)
          .toBe('HORSE_DRAW');
        const afterConfirm = await readCompetition(host, drawId);
        expect(afterConfirm.ranking).toEqual(expectedOrder);
      } finally {
        await context.close();
      }
    });
  }
});

test.describe('group tiebreak responsive cards', () => {
  test('a mobile owner can choose both card roles without overflow', async ({ browser }) => {
    const fixture = groupTiebreakFixture('e2e-group-mobile-owner', 3);
    const drawId = fixture.event.draw!.id;
    const { context, host, participantPages } = await openGroupPages(
      browser,
      fixture,
      selectedTiebreakPlayers(3),
    );
    try {
      const owner = participantPages.get(selectedTiebreakPlayers(3)[0])!;
      await owner.setViewportSize({ width: 320, height: 900 });
      await startGroup(host, drawId);
      await installGroupDeck(host, drawId, groupRoundPrefix(3, 1));
      await dealGroup(host, drawId);
      await expect(owner.locator('.group-tiebreak-player.is-owner .oc-card-face')).toHaveCount(2);
      await owner.locator('[data-group-point="0"]').click();
      await expect(owner.locator('.group-tiebreak-private-card__tag')).toHaveText([
        '點數牌',
        '花色牌',
      ]);
      await expect(owner.locator('[data-group-complete]')).toBeEnabled();
      expect(
        await owner.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      ).toBe(true);
      await owner.screenshot({ path: 'tmp/qa/group-tiebreak-mobile-owner.png', fullPage: true });
    } finally {
      await context.close();
    }
  });
  for (const width of [320, 390, 768, 1440]) {
    test(`fits ${width}px without clipping names or controls`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      const fixture = groupTiebreakFixture(`e2e-group-layout-${width}`, 4);
      const drawId = fixture.event.draw!.id;
      await openFixture(page, fixture, { role: 'host', displayName: '主持人' });
      await startGroup(page, drawId);
      await installGroupDeck(page, drawId, groupRoundPrefix(4, 1));
      await dealGroup(page, drawId);
      await expect(page.locator('[data-group-tiebreak]')).toBeVisible();
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
      ).toBe(true);
      const geometry = await page.evaluate(() => {
        const section = document.querySelector<HTMLElement>('[data-group-tiebreak]');
        const players = [...document.querySelectorAll<HTMLElement>('[data-group-player]')];
        return {
          section: section?.getBoundingClientRect(),
          players: players.map((item) => ({
            rect: item.getBoundingClientRect(),
            textWidth: item.scrollWidth,
            clientWidth: item.clientWidth,
          })),
        };
      });
      expect(geometry.section).not.toBeNull();
      await page.screenshot({ path: `tmp/qa/group-tiebreak-${width}.png`, fullPage: true });
      for (const player of geometry.players) {
        expect(player.rect.left).toBeGreaterThanOrEqual(-1);
        expect(player.rect.right).toBeLessThanOrEqual(width + 1);
        expect(player.textWidth).toBeLessThanOrEqual(player.clientWidth + 1);
      }
    });
  }
});
