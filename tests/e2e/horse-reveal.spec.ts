import { expect, test } from '@playwright/test';
import { projectCompetition } from '../../shared/online-game';
import { horseDrawFixture, openFixture, readCompetition, readOnline } from './online-fixtures';

test('horse card auto-flips to the centre, stays secret until owner confirms, then notifies the target', async ({ browser }) => {
  const fixture = horseDrawFixture('e2e-slow-horse-reveal');
  fixture.online.privateHorseDeck = [4, 1, 2, 3, 5, 6, 7, 8];
  fixture.competition = projectCompetition(fixture.online);
  const drawId = fixture.event.draw!.id;
  const targetId = fixture.competition.ranking![3];
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
  try {
    const host = await context.newPage();
    const horse = await context.newPage();
    const target = await context.newPage();
    await Promise.all([
      openFixture(host, fixture),
      openFixture(horse, fixture, { role: 'participant', participantId: 'winnie', displayName: 'Winnie' }),
      openFixture(target, fixture, { role: 'participant', participantId: targetId, displayName: targetId }),
    ]);
    await horse.locator('[data-horse-card="0"]').click();
    await expect.poll(async () => (await readCompetition(host, drawId)).horseDrawState?.phase).toBe('DRAWN');
    const picked = await readOnline(host, drawId);
    const publicPick = await readCompetition(host, drawId);
    expect(publicPick.horseDrawState).not.toHaveProperty('rank');
    expect(publicPick.horseDrawState).not.toHaveProperty('targetId');
    expect(publicPick.horseDrawState!.revealStartedAt! - publicPick.horseDrawState!.selectedAt).toBe(1000);
    expect(publicPick.horseDrawState!.revealAt! - publicPick.horseDrawState!.revealStartedAt!).toBe(2400);
    expect(publicPick.horseChallenge).toBeNull();
    await expect(target.locator('[data-horse-target-notice]')).toHaveCount(0);
    // No reveal button anywhere: the card travels and flips on its own.
    await expect(horse.locator('button[data-horse-action="reveal"]')).toHaveCount(0);
    await expect(host.locator('button[data-horse-action="confirm"]')).toHaveCount(0);
    await horse.reload();
    expect((await readOnline(horse, drawId)).horseDraw?.requestId).toBe(picked.horseDraw?.requestId);
    await expect(horse.locator('[data-horse-card="1"]')).toBeDisabled();
    await expect(host.locator('[data-horse-hero]')).toBeVisible();
    await target.reload();
    await expect(target.locator('[data-horse-hero]')).toBeVisible();
    // Flip completes for everyone, but only the horse sees the result and
    // the confirm button; the target is not notified yet.
    await expect(horse.locator('button[data-horse-action="confirm"]')).toBeVisible({ timeout: 10_000 });
    await expect(horse.locator('[data-horse-result]')).toBeVisible();
    await expect(horse.locator('[data-horse-announcement]')).toContainText('4');
    await expect(host.locator('[data-horse-result]')).toHaveCount(0);
    await expect(target.locator('[data-horse-result]')).toHaveCount(0);
    await expect(target.locator('[data-horse-target-notice]')).toHaveCount(0);
    await expect(target.locator('[data-horse-confirm-wait]')).toBeVisible();
    await expect(host.locator('[data-horse-start-battle]')).toHaveCount(0);
    const revealed = await readCompetition(host, drawId);
    expect(revealed.horseDrawState?.phase).toBe('REVEALED');
    expect(revealed.horseDrawState).not.toHaveProperty('rank');
    expect(revealed.horseDrawState).not.toHaveProperty('targetId');
    // Owner confirms: outcome publishes, target is notified, host can start.
    await horse.locator('button[data-horse-action="confirm"]').click();
    await Promise.all([host, horse, target].map(page => expect(page.locator('[data-horse-result]')).toBeVisible({ timeout: 10_000 })));
    await expect(target.locator('[data-horse-target-notice]')).toContainText('你被黑馬');
    await expect(host.locator('[data-horse-target-notice]')).toHaveCount(0);
    await expect(horse.locator('[data-horse-target-notice]')).toHaveCount(0);
    await expect(host.locator('[data-horse-announcement]')).toContainText('4');
    await expect(host.locator('[data-horse-target]')).toContainText(/第\s*4\s*名/);
    await expect(host.locator('[data-horse-start-battle]')).toBeEnabled();
    expect((await readCompetition(host, drawId)).status).toBe('HORSE_DRAW');
    expect((await readCompetition(host, drawId)).horseDrawState?.phase).toBe('CONFIRMED');
    await host.screenshot({ path: 'tmp/qa/horse-reveal-host.png', fullPage: true });
    await target.screenshot({ path: 'tmp/qa/horse-reveal-target.png', fullPage: true });
    await host.locator('[data-horse-start-battle]').click();
    await Promise.all([host, horse, target].map(page => expect(page.locator('[data-match-type="horse"]')).toBeVisible()));
  } finally { await context.close(); }
});

test('mobile reduced-motion auto reveal keeps A as one point and retains confirm and host gates', async ({ browser }) => {
  const fixture = horseDrawFixture('e2e-horse-reduced-mobile');
  fixture.online.privateHorseDeck = [1, 2, 3, 4, 5, 6, 7, 8];
  fixture.competition = projectCompetition(fixture.online);
  const context = await browser.newContext({ viewport: { width: 320, height: 900 }, reducedMotion: 'reduce' });
  try {
    const host = await context.newPage();
    const horse = await context.newPage();
    await Promise.all([openFixture(host, fixture), openFixture(horse, fixture, { role: 'participant', participantId: 'winnie', displayName: 'Winnie' })]);
    await horse.locator('[data-horse-card="0"]').click();
    await expect(horse.locator('button[data-horse-action="confirm"]')).toBeVisible({ timeout: 10_000 });
    await expect(host.locator('[data-horse-start-battle]')).toHaveCount(0);
    await expect(host.locator('[data-horse-result]')).toHaveCount(0);
    await horse.locator('button[data-horse-action="confirm"]').click();
    await expect(host.locator('[data-horse-result]')).toBeVisible({ timeout: 10_000 });
    await expect(host.locator('[data-horse-announcement]')).toContainText('1');
    await expect(host.locator('[data-horse-target]')).toContainText(/第\s*1\s*名/);
    await expect(host.locator('[data-horse-start-battle]')).toBeEnabled();
    const layout = await host.evaluate(() => ({ width: innerWidth, document: document.documentElement.scrollWidth }));
    expect(layout.document).toBeLessThanOrEqual(layout.width + 1);
    await host.screenshot({ path: 'tmp/qa/horse-reveal-320.png', fullPage: true });
  } finally { await context.close(); }
});

test('arena hint is fully visible and never overlaps the draw cards', async ({ browser }) => {
  for (const viewport of [{ width: 1280, height: 1000 }, { width: 390, height: 844 }, { width: 320, height: 568 }]) {
    const fixture = horseDrawFixture(`e2e-horse-hint-${viewport.width}`);
    const context = await browser.newContext({ viewport });
    try {
      const horse = await context.newPage();
      await openFixture(horse, fixture, { role: 'participant', participantId: 'winnie', displayName: 'Winnie' });
      const hint = horse.locator('[data-horse-arena-hint]');
      await expect(hint).toBeVisible();
      const overlap = await horse.evaluate(() => {
        const hintRect = document.querySelector('[data-horse-arena-hint]')!.getBoundingClientRect();
        return [...document.querySelectorAll('[data-horse-card]')].some(card => {
          const rect = card.getBoundingClientRect();
          return rect.left < hintRect.right && rect.right > hintRect.left
            && rect.top < hintRect.bottom && rect.bottom > hintRect.top;
        });
      });
      expect(overlap).toBe(false);
    } finally { await context.close(); }
  }
});
