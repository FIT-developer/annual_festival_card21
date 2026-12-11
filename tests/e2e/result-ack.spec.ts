import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import {
  acknowledgeResult,
  openFixture,
  pendingResultFixture,
  readCompetition,
  type DemoFixture,
} from './online-fixtures';
import type { ParticipantId } from '../../shared/domain';

async function openPlayer(
  context: BrowserContext,
  fixture: DemoFixture,
  participantId: ParticipantId,
): Promise<Page> {
  const page = await context.newPage();
  await openFixture(page, fixture, {
    role: 'participant',
    participantId,
    displayName: participantId,
  });
  return page;
}

test.describe('match result acknowledgement (demo)', () => {
  test('group four stays on the reveal screen until both players confirm and the host advances', async ({
    browser,
  }) => {
    const fixture = pendingResultFixture('e2e-result-ack-group-four', 4);
    const drawId = fixture.event.draw!.id;
    const context = await browser.newContext();
    try {
      const host = await context.newPage();
      await openFixture(host, fixture);
      const yoro = await openPlayer(context, fixture, 'yoro');
      const r2 = await openPlayer(context, fixture, 'r2');
      const spectator = await openPlayer(context, fixture, 'jacky');

      // The reveal screen holds: no jump into the tiebreak stage.  The gated
      // advance button is labelled 前往同分加賽, so assert on the tiebreak
      // stage's own start button instead of any 同分加賽 text.
      await expect(host.locator('[data-online-match]')).toBeVisible();
      await expect(host.locator('.oc-completion')).toBeVisible();
      await expect(host.getByRole('button', { name: /開始 \d+ 人同分加賽/ })).toHaveCount(0);
      await expect
        .poll(async () => (await readCompetition(host, drawId)).status)
        .toBe('PRELIMINARY');

      // The bottom bar slides in after the reveal; host advance is gated.
      const bar = host.locator('[data-result-ack-bar]');
      await expect(bar).toBeVisible({ timeout: 10_000 });
      await expect(bar).toContainText('雙方確認 0/2');
      await expect(host.locator('[data-advance-result]')).toHaveText('前往同分加賽');
      await expect(host.locator('[data-advance-result]')).toBeDisabled();
      await expect(host.locator('[data-result-ack]')).toHaveCount(0);
      await expect(spectator.locator('[data-result-ack-bar]')).toBeVisible();
      await expect(spectator.locator('[data-result-ack]')).toHaveCount(0);

      await acknowledgeResult(yoro);
      await expect(bar).toContainText('雙方確認 1/2');
      await expect(host.locator('[data-advance-result]')).toBeDisabled();

      // Refreshing restores the acknowledgement state.
      await yoro.reload();
      await expect(yoro.locator('[data-result-ack]')).toBeVisible({ timeout: 10_000 });
      await expect(yoro.locator('[data-result-ack]')).toBeDisabled();
      await expect(yoro.locator('[data-result-ack-bar]')).toContainText('雙方確認 1/2');

      await acknowledgeResult(r2);
      await expect(bar).toContainText('雙方確認 2/2');
      await expect(host.locator('[data-advance-result]')).toBeEnabled();
      await host.locator('[data-advance-result]').click();

      await expect
        .poll(async () => (await readCompetition(host, drawId)).status)
        .toBe('TIEBREAK');
      // The fixture's four preliminary results form two 4-player tied
      // groups (24 points and 0 points); both start buttons must appear.
      await expect(host.locator('[data-group-start]')).toHaveCount(2);
      await expect(host.locator('[data-group-start="24"]')).toBeVisible();
      await expect(host.locator('[data-group-start="24"]')).toHaveText(/開始 4 人同分加賽/);
      await expect(host.locator('[data-group-start="0"]')).toBeVisible();
      await expect(host.locator('[data-group-start="0"]')).toHaveText(/開始 4 人同分加賽/);
    } finally {
      await context.close();
    }
  });

  test('tied scores before all four groups finish never show tiebreak; next group starts', async ({
    browser,
  }) => {
    const fixture = pendingResultFixture(
      'e2e-result-ack-early-tie',
      2,
      Date.now() - 10_000,
    );
    const drawId = fixture.event.draw!.id;
    const context = await browser.newContext();
    try {
      const host = await context.newPage();
      await openFixture(host, fixture);
      const berlin = await openPlayer(context, fixture, 'berlin');
      const wei = await openPlayer(context, fixture, 'wei');

      await expect(host.locator('[data-result-ack-bar]')).toBeVisible();
      await expect(host.locator('[data-advance-result]')).toHaveText('開始下一組初賽');
      await expect(host.getByRole('button', { name: /同分加賽/ })).toHaveCount(0);
      await expect
        .poll(async () => (await readCompetition(host, drawId)).status)
        .toBe('PRELIMINARY');

      await acknowledgeResult(berlin);
      await acknowledgeResult(wei);
      await expect(host.locator('[data-advance-result]')).toBeEnabled();
      await host.locator('[data-advance-result]').click();
      await expect
        .poll(async () => (await readCompetition(host, drawId)).activeMatchId)
        .toBe('preliminary:plum');
    } finally {
      await context.close();
    }
  });

  test('host can force-advance when a player does not confirm', async ({ browser }) => {
    const fixture = pendingResultFixture(
      'e2e-result-ack-force',
      1,
      Date.now() - 10_000,
    );
    const drawId = fixture.event.draw!.id;
    const context = await browser.newContext();
    try {
      const host = await context.newPage();
      await openFixture(host, fixture);
      await expect(host.locator('[data-result-ack-bar]')).toBeVisible();
      await expect(host.locator('[data-advance-result]')).toBeDisabled();
      await host.locator('[data-force-advance]').click();
      await expect
        .poll(async () => (await readCompetition(host, drawId)).activeMatchId)
        .toBe('preliminary:carp');
      await expect
        .poll(async () => (await readCompetition(host, drawId)).status)
        .toBe('PRELIMINARY');
    } finally {
      await context.close();
    }
  });
});
