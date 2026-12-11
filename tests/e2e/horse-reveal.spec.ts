import { expect, test } from '@playwright/test';
import { projectCompetition } from '../../shared/online-game';
import { horseDrawFixture, openFixture, readCompetition, readOnline } from './online-fixtures';

test('horse selection stays hidden until reveal, flips slowly on all screens, resumes after reload and waits for the host', async ({ browser }) => {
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
    expect(publicPick.horseChallenge).toBeNull();
    await expect(target.locator('[data-horse-target-notice]')).toHaveCount(0);
    await horse.reload();
    await expect(horse.locator('button[data-horse-action="reveal"]')).toBeEnabled();
    expect((await readOnline(horse, drawId)).horseDraw?.requestId).toBe(picked.horseDraw?.requestId);
    await expect(horse.locator('[data-horse-card="1"]')).toBeDisabled();
    await expect(host.locator('button[data-horse-action="reveal"]')).toHaveCount(0);
    await horse.locator('button[data-horse-action="reveal"]').click();
    await expect(host.locator('[data-horse-phase="flipping"]')).toBeVisible();
    await expect(host.locator('[data-horse-result]')).toHaveCount(0);
    await expect(target.locator('[data-horse-target-notice]')).toHaveCount(0);
    await expect(host.locator('[data-horse-start-battle]')).toHaveCount(0);
    const flipping = await readCompetition(host, drawId);
    expect(flipping.horseDrawState!.revealAt! - flipping.horseDrawState!.revealStartedAt!).toBe(2400);
    await target.reload();
    await expect(target.locator('[data-horse-hero]')).toBeVisible();
    await Promise.all([host, horse, target].map(page => expect(page.locator('[data-horse-result]')).toBeVisible({ timeout: 10_000 })));
    await expect(target.locator('[data-horse-target-notice]')).toContainText('你被黑馬');
    await expect(host.locator('[data-horse-target-notice]')).toHaveCount(0);
    await expect(horse.locator('[data-horse-target-notice]')).toHaveCount(0);
    await expect(host.locator('[data-horse-announcement]')).toContainText('4');
    await expect(host.locator('[data-horse-target]')).toContainText(/第\s*4\s*名/);
    await expect(host.locator('[data-horse-start-battle]')).toBeEnabled();
    expect((await readCompetition(host, drawId)).status).toBe('HORSE_DRAW');
    await host.screenshot({ path: 'tmp/qa/horse-reveal-host.png', fullPage: true });
    await target.screenshot({ path: 'tmp/qa/horse-reveal-target.png', fullPage: true });
    await host.locator('[data-horse-start-battle]').click();
    await Promise.all([host, horse, target].map(page => expect(page.locator('[data-match-type="horse"]')).toBeVisible()));
  } finally { await context.close(); }
});

test('mobile reduced-motion reveal keeps A as one point and retains the host start gate', async ({ browser }) => {
  const fixture = horseDrawFixture('e2e-horse-reduced-mobile');
  fixture.online.privateHorseDeck = [1, 2, 3, 4, 5, 6, 7, 8];
  fixture.competition = projectCompetition(fixture.online);
  const context = await browser.newContext({ viewport: { width: 320, height: 900 }, reducedMotion: 'reduce' });
  try {
    const host = await context.newPage();
    const horse = await context.newPage();
    await Promise.all([openFixture(host, fixture), openFixture(horse, fixture, { role: 'participant', participantId: 'winnie', displayName: 'Winnie' })]);
    await horse.locator('[data-horse-card="0"]').click();
    await expect(horse.locator('button[data-horse-action="reveal"]')).toBeEnabled();
    await horse.locator('button[data-horse-action="reveal"]').click();
    await expect(host.locator('[data-horse-start-battle]')).toHaveCount(0);
    await expect(host.locator('[data-horse-result]')).toBeVisible({ timeout: 10_000 });
    await expect(host.locator('[data-horse-announcement]')).toContainText('1');
    await expect(host.locator('[data-horse-target]')).toContainText(/第\s*1\s*名/);
    const layout = await host.evaluate(() => ({ width: innerWidth, document: document.documentElement.scrollWidth }));
    expect(layout.document).toBeLessThanOrEqual(layout.width + 1);
    await host.screenshot({ path: 'tmp/qa/horse-reveal-320.png', fullPage: true });
  } finally { await context.close(); }
});
