import { expect, test, type Page } from '@playwright/test';
import type { Competition } from '../../shared/competition';
import {
  PARTICIPANTS,
  type EventSnapshot,
  type ParticipantId,
  type Session,
} from '../../shared/domain';
import { competitionKey, EVENT_KEY, SESSION_KEY } from './online-fixtures';

const PARTICIPANT_NAMES = PARTICIPANTS.map((participant) => participant.name);
const participantIds = PARTICIPANTS.map((participant) => participant.id);

async function openDemo(page: Page) {
  await page.goto('?demo=1');
  await expect(page.getByRole('heading', { name: /決戰 21 點/ })).toBeVisible();
}

async function loginHost(page: Page) {
  await page.getByRole('button', { name: '我是主持人' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('#credential')).toHaveAttribute('maxlength', '8');
  await dialog.locator('#credential').fill('host1111');
  await dialog.getByRole('button', { name: '進入主持台' }).click();
  await expect(page.locator('.game-shell')).toBeVisible();
  await expect(page.locator('.game-header__account')).toContainText('主持人');
}

async function loginParticipant(page: Page, name: string) {
  await page.getByRole('button', { name: '我是參賽者' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: new RegExp(name) }).click();
  await expect(dialog.locator('#credential')).toHaveAttribute('maxlength', '4');
  await dialog.locator('#credential').fill('1111');
  await dialog.getByRole('button', { name: '入座', exact: true }).click();
  await expect(page.locator('.game-shell')).toBeVisible();
  await expect(page.locator('.game-header__account')).toContainText(name);
}

async function readEvent(page: Page): Promise<EventSnapshot> {
  return page.evaluate(
    (key) => JSON.parse(localStorage.getItem(key) || 'null') as EventSnapshot,
    EVENT_KEY,
  );
}

async function readCompetition(page: Page, drawId: string): Promise<Competition | null> {
  return page.evaluate(
    (key) => JSON.parse(localStorage.getItem(key) || 'null') as Competition | null,
    competitionKey(drawId),
  );
}

async function readSession(page: Page): Promise<Session | null> {
  return page.evaluate(
    (key) => JSON.parse(sessionStorage.getItem(key) || 'null') as Session | null,
    SESSION_KEY,
  );
}

async function beginOpeningMatch(page: Page): Promise<{ drawId: string; event: EventSnapshot }> {
  const before = await readEvent(page);
  const drawId = before.draw?.id;
  if (!drawId) throw new Error('expected the completed draw before opening the competition');
  const cta = page.locator('[data-start-opening-match]');
  await expect(cta).toBeVisible({ timeout: 10_000 });
  await expect(cta).toBeEnabled();
  await cta.click();
  await expect
    .poll(
      async () => {
        const event = await readEvent(page);
        const competition = await readCompetition(page, drawId);
        return {
          eventCompetitionId: event.competitionId ?? null,
          competitionStatus: competition?.status ?? null,
          activeMatchId: competition?.activeMatchId ?? null,
        };
      },
      { timeout: 20_000 },
    )
    .toEqual({
      eventCompetitionId: drawId,
      competitionStatus: 'PRELIMINARY',
      activeMatchId: 'preliminary:bear',
    });
  return { drawId, event: await readEvent(page) };
}

test.describe('ten-window online card flow', () => {
  test('one host and nine real demo logins draw once, start bear from the single CTA, and synchronize private choices/public score', async ({
    browser,
  }) => {
    test.setTimeout(120_000);
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    const pages = await Promise.all(Array.from({ length: 10 }, () => context.newPage()));
    const host = pages[0];

    try {
      await Promise.all(pages.map((page) => openDemo(page)));
      await loginHost(host);
      for (const [index, name] of PARTICIPANT_NAMES.entries())
        await loginParticipant(pages[index + 1], name);

      await expect(host.locator('.checkin-meter__copy b')).toContainText('9');
      await expect(host.getByRole('button', { name: '啟動分菜', exact: true })).toBeEnabled();
      const sessions = await Promise.all(pages.map((page) => readSession(page)));
      expect(sessions[0]).toMatchObject({ role: 'host', displayName: '主持人' });
      expect(sessions.slice(1).map((session) => session?.displayName)).toEqual(PARTICIPANT_NAMES);

      // Keep the original real draw assignment flow and the full 14-second
      // reveal timeline. Only the host owns this CTA.
      await host.getByRole('button', { name: '啟動分菜', exact: true }).click();
      await expect(host.getByRole('button', { name: '分菜進行中…' })).toBeDisabled();
      await expect
        .poll(async () => (await readEvent(host)).draw?.id ?? '', { timeout: 5_000 })
        .not.toBe('');
      const drawn = await readEvent(host);
      expect(drawn.draw).not.toBeNull();
      const drawId = drawn.draw!.id;
      expect(drawn.competitionId).toBeUndefined();
      expect(
        Object.values(drawn.draw!.assignments).filter((group) => group === 'bear'),
      ).toHaveLength(2);
      expect(
        Object.values(drawn.draw!.assignments).filter((group) => group === 'carp'),
      ).toHaveLength(2);
      expect(
        Object.values(drawn.draw!.assignments).filter((group) => group === 'plum'),
      ).toHaveLength(2);
      expect(
        Object.values(drawn.draw!.assignments).filter((group) => group === 'bubble_tea'),
      ).toHaveLength(2);
      expect(
        Object.values(drawn.draw!.assignments).filter((group) => group === 'dark_horse'),
      ).toHaveLength(1);

      await Promise.all(
        pages.map((page) =>
          expect(page.locator('.table-finished-mark')).toBeVisible({ timeout: 30_000 }),
        ),
      );
      await Promise.all(
        pages.map((page) => expect(page.locator('.group-card.is-revealed')).toHaveCount(5)),
      );

      await expect(host.locator('[data-start-opening-match]')).toBeDisabled();
      await Promise.all(pages.slice(1).map(async page => {
        const rules = page.getByRole('dialog');
        await expect(rules).toBeVisible();
        await rules.getByRole('button', { name: '我了解，準備開戰', exact: true }).click();
        await expect(rules).toBeHidden();
      }));
      const opening = await beginOpeningMatch(host);
      expect(opening.event.draw?.assignments).toEqual(drawn.draw!.assignments);
      await Promise.all(
        pages.map((page) => {
          return Promise.all([
            expect(page.locator('.competition-panel')).toBeVisible({ timeout: 20_000 }),
            expect(page.locator('[data-competition-status="PRELIMINARY"]')).toBeVisible(),
            expect(page.locator('[data-online-match]')).toBeVisible(),
          ]);
        }),
      );

      const competition = await readCompetition(host, drawId);
      expect(competition).toMatchObject({
        drawId,
        status: 'PRELIMINARY',
        activeMatchId: 'preliminary:bear',
        assignments: drawn.draw!.assignments,
      });
      const bearPlayers = participantIds.filter((id) => drawn.draw!.assignments[id] === 'bear') as [
        ParticipantId,
        ParticipantId,
      ];
      const pageByParticipant = new Map<ParticipantId, Page>(
        participantIds.map((id, index) => [id, pages[index + 1]]),
      );
      const bearPages = bearPlayers.map((id) => pageByParticipant.get(id)!);

      // Start the online deal exactly once from the host. Before reveal every
      // non-owner receives only backs; each owner receives only their own pair.
      await expect(host.locator('[data-deal-round]')).toBeEnabled();
      await host.locator('[data-deal-round]').click();
      await expect
        .poll(async () => (await readCompetition(host, drawId))?.onlineRound?.phase ?? null)
        .toBe('SELECTING');
      await Promise.all(
        pages.map(async (page, index) => {
          await expect(page.locator('.oc-deal-stage')).toBeVisible({ timeout: 10_000 });
          const participant = index > 0 ? participantIds[index - 1] : undefined;
          if (participant && bearPlayers.includes(participant)) {
            await expect(page.locator('.oc-owner-hand')).toBeVisible();
          } else {
            await expect(page.locator('.oc-observer-hand')).toBeVisible();
            await expect(page.locator('.oc-card-face')).toHaveCount(0);
          }
        }),
      );

      const publicSelecting = await host.evaluate(
        (key) => JSON.parse(localStorage.getItem(key) || 'null'),
        competitionKey(drawId),
      );
      expect(publicSelecting).not.toHaveProperty('round');
      expect(JSON.stringify(publicSelecting)).not.toContain('hands');
      expect(JSON.stringify(publicSelecting)).not.toContain('choices');

      // The two bear owners choose in parallel; the second choice triggers the
      // existing reducer exactly once and publishes the four-card round.
      await Promise.all(
        bearPages.map(async (page) => {
          await expect(page.locator('.oc-owner-hand .oc-card-face--hand')).toHaveCount(2, {
            timeout: 10_000,
          });
          await page.locator('[data-point-card="0"]').click();
        }),
      );
      await Promise.all(
        bearPages.map(async (page) => {
          await expect(page.locator('[data-complete-hand]')).toBeEnabled();
          await page.locator('[data-complete-hand]').click();
        }),
      );

      await expect
        .poll(async () => (await readCompetition(host, drawId))?.onlineRound?.phase ?? null)
        .toBe('REVEALED');
      const saved = await readCompetition(host, drawId);
      const match = saved!.matches['preliminary:bear'];
      expect(match.rounds).toHaveProperty('1');
      expect(match.totals[0] + match.totals[1]).toBeGreaterThanOrEqual(0);
      expect(Object.keys(match.rounds)).toHaveLength(1);
      await Promise.all(
        pages.map(async (page) => {
          await expect(page.locator('[data-public-round]')).toBeVisible({ timeout: 15_000 });
          await expect(page.locator('[data-public-round] .oc-public-card')).toHaveCount(4);
        }),
      );

      // Reload a real owner after scoring: history and the same public totals
      // remain available, with no second round generated.
      await bearPages[0].reload();
      await expect(bearPages[0].locator('[data-public-round]')).toBeVisible();
      await expect
        .poll(async () =>
          Object.keys(
            (await readCompetition(bearPages[0], drawId))!.matches['preliminary:bear'].rounds,
          ),
        )
        .toHaveLength(1);
      const reloaded = await readCompetition(bearPages[0], drawId);
      expect(reloaded!.matches['preliminary:bear'].totals).toEqual(match.totals);
    } finally {
      await context.close();
    }
  });
});
