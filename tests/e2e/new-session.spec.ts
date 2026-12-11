import { expect, test, type Page } from '@playwright/test';
import { applyCompetitionCommand } from '../../shared/competition';
import { PARTICIPANTS, type EventSnapshot, type Session } from '../../shared/domain';
import { projectCompetition } from '../../shared/online-game';
import { podiumFixture } from './group-tiebreak-fixtures';
import {
  competitionKey,
  EVENT_KEY,
  onlineKey,
  openFixture,
  readCompetition,
  readOnline,
  SESSION_KEY,
  startedFixture,
} from './online-fixtures';

const PARTICIPANT_NAMES = PARTICIPANTS.map((participant) => participant.name);

async function readEvent(page: Page): Promise<EventSnapshot> {
  return page.evaluate(
    (key) => JSON.parse(localStorage.getItem(key) || 'null') as EventSnapshot,
    EVENT_KEY,
  );
}

async function readSession(page: Page): Promise<Session | null> {
  return page.evaluate(
    (key) => JSON.parse(sessionStorage.getItem(key) || 'null') as Session | null,
    SESSION_KEY,
  );
}

async function expectNewEventButton(page: Page) {
  await expect(page.getByRole('button', { name: '開啟全新一場', exact: true })).toBeVisible();
}

async function expectFreshWaitingUi(page: Page) {
  await expect(page.locator('.game-shell')).toBeVisible();
  await expect(page.locator('.round-pill')).toHaveText('第 2 場');
  await expect(page.locator('.game-banner__count')).toContainText('0');
  await expect(page.locator('.competition-panel')).toHaveCount(0);
  await expect(page.locator('.group-card.is-revealed')).toHaveCount(0);
  await expect(page.locator('.group-member.is-arrived')).toHaveCount(0);
  await expect(page.locator('[data-winners-podium]')).toHaveCount(0);
  await expect(page.locator('[data-award-rank]')).toHaveCount(0);
  await expect(
    page.locator('.oc-owner-hand, .oc-observer-hand, [data-public-round], [data-group-public-round]'),
  ).toHaveCount(0);
}

test.describe('demo fresh event sessions', () => {
  test('opens a fresh event from every host view, preserves logins, and re-seats all devices', async ({
    browser,
  }) => {
    test.setTimeout(120_000);

    const fixture = podiumFixture('e2e-new-session-awards');
    for (const step of [1, 2, 3] as const)
      fixture.online.competition = applyCompetitionCommand(fixture.online.competition, {
        type: 'award-reveal',
        step,
      });
    fixture.online.competition = applyCompetitionCommand(fixture.online.competition, {
      type: 'awards',
    });
    fixture.competition = projectCompetition(fixture.online);
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    const pages = await Promise.all(Array.from({ length: 10 }, () => context.newPage()));
    const host = pages[0];
    const oldDrawId = fixture.event.draw!.id;

    try {
      await Promise.all(
        pages.map((page, index) =>
          openFixture(
            page,
            fixture,
            index === 0
              ? { role: 'host', displayName: '主持人' }
              : {
                  role: 'participant',
                  participantId: PARTICIPANTS[index - 1].id,
                  displayName: PARTICIPANT_NAMES[index - 1],
                },
          ),
        ),
      );

      const before = await readEvent(host);
      const oldCompetition = await readCompetition(host, oldDrawId);
      const oldOnline = await readOnline(host, oldDrawId);
      expect(before).toMatchObject({
        round: 1,
        competitionId: oldDrawId,
        draw: { id: oldDrawId },
      });
      expect(oldCompetition.status).toBe('AWARDS');
      expect(oldOnline.competition.drawId).toBe(oldDrawId);

      // The completed competition and podium are the current host view. The
      // new-event action must remain reachable without losing that context.
      await expect(host.locator('[data-winners-podium]')).toBeVisible();
      await expect(host.locator('[data-final-ranking]')).toBeVisible();
      await expectNewEventButton(host);

      // It is also available from the table view, then remains available when
      // returning to the competition/results view.
      await host.getByRole('button', { name: '圓桌與分組', exact: true }).click();
      await expect(host.locator('.table-panel')).toBeVisible();
      await expectNewEventButton(host);
      await host.getByRole('button', { name: '決戰 21 點・積分與獎項', exact: true }).click();
      await expect(host.locator('[data-winners-podium]')).toBeVisible();
      await expectNewEventButton(host);

      await host.getByRole('button', { name: '開啟全新一場', exact: true }).click();
      const confirm = host.getByRole('dialog');
      await expect(confirm).toBeVisible();
      await expect(confirm).toContainText(/重新入座|分組|戰績|全新一場/);
      await expect(confirm.getByRole('button', { name: /確認|開啟/ })).toBeVisible();

      // Opening the confirmation dialog is non-mutating.
      await expect.poll(async () => (await readEvent(host)).round).toBe(1);
      await expect(confirm.getByRole('button', { name: '先不要' })).toBeVisible();
      await confirm.getByRole('button', { name: /確認|開啟/ }).click();

      await expect
        .poll(async () => {
          const event = await readEvent(host);
          return {
            round: event.round,
            phase: event.phase,
            checkedIn: Object.keys(event.checkedIn || {}).length,
            draw: event.draw,
            competitionId: event.competitionId,
          };
        })
        .toEqual({ round: 2, phase: 'WAITING', checkedIn: 0, draw: null, competitionId: undefined });

      await Promise.all(pages.map((page) => expectFreshWaitingUi(page)));

      // The current event pointer is new, while the old public/private records
      // remain addressable by draw id. A stale command must not bind to it.
      const retained = await host.evaluate(
        ({ publicKey, privateKey }) => ({
          publicRecord: localStorage.getItem(publicKey),
          privateRecord: localStorage.getItem(privateKey),
        }),
        { publicKey: competitionKey(oldDrawId), privateKey: onlineKey(oldDrawId) },
      );
      expect(retained.publicRecord).toBeTruthy();
      expect(retained.privateRecord).toBeTruthy();
      expect(JSON.parse(retained.publicRecord!)).toMatchObject({ drawId: oldDrawId, status: 'AWARDS' });
      expect(JSON.parse(retained.privateRecord!)).toMatchObject({ competition: { drawId: oldDrawId } });

      // Reset keeps each browser session. Every participant explicitly joins
      // the new round through the participant-side action.
      const sessionsBeforeCheckIn = await Promise.all(pages.map(readSession));
      expect(sessionsBeforeCheckIn[0]).toMatchObject({ role: 'host', displayName: '主持人' });
      expect(sessionsBeforeCheckIn.slice(1).map((session) => session?.displayName)).toEqual(
        PARTICIPANT_NAMES,
      );

      for (const [index, page] of pages.slice(1).entries()) {
        await expect(page.getByRole('button', { name: '報到入座', exact: true })).toBeVisible();
        await page.getByRole('button', { name: '報到入座', exact: true }).click();
        await expect(page.locator('.participant-status')).toContainText('已入席');
        await expect(page.locator('.game-header__account')).toContainText(PARTICIPANT_NAMES[index]);
      }

      await expect(host.locator('.checkin-meter__copy b')).toHaveText(/9/);
      await expect(host.getByRole('button', { name: '啟動分菜', exact: true })).toBeEnabled();
      await Promise.all(
        pages.slice(1).map((page) => expect(page.locator('.participant-status')).toContainText('已入席')),
      );
      await expect.poll(async () => Object.keys((await readEvent(host)).checkedIn).length).toBe(9);

      const sessionsAfterCheckIn = await Promise.all(pages.map(readSession));
      expect(sessionsAfterCheckIn).toEqual(sessionsBeforeCheckIn);
    } finally {
      await context.close();
    }
  });

  test('cancels an active-round reset and closes a stale second-host confirmation', async ({
    browser,
  }) => {
    const fixture = startedFixture('e2e-new-session-active');
    const oldDrawId = fixture.event.draw!.id;
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const host = await context.newPage();
    const secondHost = await context.newPage();

    try {
      await Promise.all([
        openFixture(host, fixture, { role: 'host', displayName: '主持人' }),
        openFixture(secondHost, fixture, { role: 'host', displayName: '主持人' }),
      ]);
      await expect(host.locator('[data-competition-status="PRELIMINARY"]')).toBeVisible();
      await expect(secondHost.locator('[data-competition-status="PRELIMINARY"]')).toBeVisible();
      await expectNewEventButton(host);
      await expectNewEventButton(secondHost);

      // Opening and cancelling is non-mutating even while a competition is active.
      await host.getByRole('button', { name: '開啟全新一場', exact: true }).click();
      const firstDialog = host.getByRole('dialog');
      await expect(firstDialog).toBeVisible();
      await firstDialog.getByRole('button', { name: '先不要' }).click();
      await expect(firstDialog).toBeHidden();
      await expect.poll(async () => (await readEvent(host)).round).toBe(1);
      await expect(host.locator('[data-competition-status="PRELIMINARY"]')).toBeVisible();

      // Both hosts capture the same round in their confirmation state. Only
      // the first confirmation may win the round CAS; the other modal closes
      // when its stale event snapshot arrives.
      await host.getByRole('button', { name: '開啟全新一場', exact: true }).click();
      await secondHost.getByRole('button', { name: '開啟全新一場', exact: true }).click();
      const hostDialog = host.getByRole('dialog');
      const secondDialog = secondHost.getByRole('dialog');
      await expect(hostDialog).toBeVisible();
      await expect(secondDialog).toBeVisible();
      await expect(hostDialog).toContainText('將結束第 1 場並開啟第 2 場');
      await expect(secondDialog).toContainText('將結束第 1 場並開啟第 2 場');

      await hostDialog.getByRole('button', { name: '開啟全新一場', exact: true }).click();
      await expect.poll(async () => (await readEvent(host)).round).toBe(2);
      await expect(secondDialog).toBeHidden();
      await expect(hostDialog).toBeHidden();
      await expectFreshWaitingUi(host);
      await expectFreshWaitingUi(secondHost);

      // The active competition and its online state remain archived under the
      // old draw id; only the current event pointer was replaced.
      const retainedCompetition = await readCompetition(secondHost, oldDrawId);
      const retainedOnline = await readOnline(secondHost, oldDrawId);
      expect(retainedCompetition.status).toBe('PRELIMINARY');
      expect(retainedOnline.competition.drawId).toBe(oldDrawId);
      await expect
        .poll(async () => (await readEvent(secondHost)).round)
        .toBe(2);
    } finally {
      await context.close();
    }
  });
});
