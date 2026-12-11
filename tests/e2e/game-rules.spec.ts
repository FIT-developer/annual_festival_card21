import { expect, test, type Page } from '@playwright/test';
import { GAME_RULES_VERSION, PARTICIPANTS, type Session } from '../../shared/domain';
import { eventFixture, EVENT_KEY, SESSION_KEY } from './online-fixtures';

async function seedRules(page: Page, session: Session) {
  const event = eventFixture('e2e-rules-required');
  delete event.competitionId;
  event.rulesVersion = GAME_RULES_VERSION;
  event.rulesRead = Object.fromEntries(PARTICIPANTS.filter(participant => participant.id !== 'brian').map(participant => [participant.id, { readAt: Date.now() - 1000 }]));
  await page.addInitScript(({ event, session, eventKey, sessionKey }) => {
    if (!localStorage.getItem(eventKey)) localStorage.setItem(eventKey, JSON.stringify(event));
    sessionStorage.setItem(sessionKey, JSON.stringify(session));
  }, { event, session, eventKey: EVENT_KEY, sessionKey: SESSION_KEY });
  await page.goto('?demo=1');
  await expect(page.locator('.game-shell')).toBeVisible();
}

test('mandatory rules cannot be dismissed and all nine confirmations unlock the first match', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
  try {
    const host = await context.newPage();
    const participant = await context.newPage();
    await seedRules(host, { role: 'host', displayName: '主持人' });
    await seedRules(participant, { role: 'participant', participantId: 'brian', displayName: 'Brian' });
    const dialog = participant.getByRole('dialog', { name: '遊戲玩法' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: '關閉視窗' })).toHaveCount(0);
    await participant.keyboard.press('Escape');
    await expect(dialog).toBeVisible();
    await participant.mouse.click(3, 3);
    await expect(dialog).toBeVisible();
    await expect(host.locator('[data-start-opening-match]')).toBeDisabled();
    await expect(dialog).toContainText('點數牌');
    await expect(dialog).toContainText('5 × 2 = 10');
    await expect(dialog).toContainText('第 5 名');
    await expect(dialog).toContainText('不能見好就收');
    await expect(dialog).toContainText('被挑戰者才收到通知');
    await expect(dialog).toContainText('四組初賽全部結束後');
    await expect(dialog).toContainText('知道結果了');
    await expect(dialog).toContainText('點數相同時，再比花色牌的花色');
    await expect(dialog).toContainText('點數牌的花色不算、花色牌的點數不算');
    await expect(dialog).toContainText('黑桃勝出');
    await participant.screenshot({ path: 'tmp/qa/game-rules-desktop.png', fullPage: true });
    await dialog.getByRole('button', { name: '我了解，準備開戰', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(host.locator('[data-start-opening-match]')).toBeEnabled();
    await participant.reload();
    await expect(participant.getByRole('dialog')).toHaveCount(0);
    await participant.getByRole('button', { name: '遊戲玩法', exact: true }).click();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: '關閉視窗' })).toBeVisible();
    await dialog.getByRole('button', { name: '關閉視窗' }).click();
    await host.locator('[data-start-opening-match]').click();
    await expect(host.locator('[data-match-type="preliminary"]')).toBeVisible();
  } finally { await context.close(); }
});

test('mandatory mobile gameplay instructions remain readable and the confirmation is reachable', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await seedRules(page, { role: 'participant', participantId: 'brian', displayName: 'Brian' });
  const dialog = page.getByRole('dialog', { name: '遊戲玩法' });
  await expect(dialog).toBeVisible();
  // The whole dialog must sit inside the visible viewport: the eyebrow at the
  // top is not clipped and the sticky acknowledgement stays reachable.
  const dialogBox = await dialog.boundingBox();
  const eyebrowBox = await dialog.locator('.modal__eyebrow').boundingBox();
  const ackBox = await dialog.getByRole('button', { name: '我了解，準備開戰', exact: true }).boundingBox();
  expect(dialogBox).not.toBeNull();
  expect(eyebrowBox).not.toBeNull();
  expect(ackBox).not.toBeNull();
  expect(dialogBox!.y).toBeGreaterThanOrEqual(0);
  expect(dialogBox!.y + dialogBox!.height).toBeLessThanOrEqual(568);
  expect(eyebrowBox!.y).toBeGreaterThanOrEqual(0);
  expect(ackBox!.y).toBeGreaterThanOrEqual(0);
  expect(ackBox!.y + ackBox!.height).toBeLessThanOrEqual(568);
  const layout = await dialog.evaluate(element => ({ viewport: innerWidth, scroll: document.documentElement.scrollWidth, left: element.getBoundingClientRect().left, right: element.getBoundingClientRect().right }));
  expect(layout.scroll).toBeLessThanOrEqual(layout.viewport + 1);
  expect(layout.left).toBeGreaterThanOrEqual(0);
  expect(layout.right).toBeLessThanOrEqual(layout.viewport);
  await page.screenshot({ path: 'tmp/qa/game-rules-320.png', fullPage: true });
});

test('every rules card uses the same stacked layout: heading on top, full-width body below', async ({ page }) => {
  for (const viewport of [{ width: 1280, height: 1000 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await seedRules(page, { role: 'participant', participantId: 'brian', displayName: 'Brian' });
    const dialog = page.getByRole('dialog', { name: '遊戲玩法' });
    await expect(dialog).toBeVisible();
    const cards = await dialog.locator('.game-rules-modal__card').evaluateAll(elements => elements.map(card => {
      const heading = card.querySelector('.game-rules-modal__card-heading')!.getBoundingClientRect();
      const bodies = [...card.querySelectorAll(':scope > p, :scope > ul')].map(el => el.getBoundingClientRect());
      const cardRect = card.getBoundingClientRect();
      return {
        headingWidth: heading.width,
        cardWidth: cardRect.width,
        headingBottom: heading.bottom,
        bodyTops: bodies.map(rect => rect.top),
        bodyWidths: bodies.map(rect => rect.width),
      };
    }));
    expect(cards).toHaveLength(6);
    for (const card of cards) {
      // Heading is a full-width row, not a narrow side rail.
      expect(card.headingWidth).toBeGreaterThan(card.cardWidth * 0.8);
      // Every body block sits below the heading and spans the card width.
      for (const [index, top] of card.bodyTops.entries()) {
        expect(top).toBeGreaterThanOrEqual(card.headingBottom - 1);
        expect(card.bodyWidths[index]).toBeGreaterThan(card.cardWidth * 0.8);
      }
    }
    await page.evaluate(() => localStorage.clear());
  }
});
