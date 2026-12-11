import { expect, test } from '@playwright/test';
import { openFixture, revealTopThree } from './online-fixtures';
import { podiumFixture } from './group-tiebreak-fixtures';

const TOP = [
  { rank: 1, name: 'Jimmy', score: '29', className: 'podium-card--gold' },
  { rank: 2, name: 'Jacky', score: '24', className: 'podium-card--silver' },
  { rank: 3, name: 'Berlin', score: '22', className: 'podium-card--bronze' },
] as const;

async function expectPodiumContent(page: Parameters<typeof openFixture>[0]) {
  // Ceremony: top three start masked; the host reveals 3rd -> 2nd -> 1st.
  await expect(page.locator('[data-podium-masked]')).toHaveCount(3);
  await revealTopThree(page);
  await expect(page.locator('[data-winners-podium]')).toBeVisible();
  await expect(page.locator('[data-podium-rank="1"]')).toHaveCount(1);
  await expect(page.locator('[data-podium-rank="2"]')).toHaveCount(1);
  await expect(page.locator('[data-podium-rank="3"]')).toHaveCount(1);
  for (const item of TOP) {
    const card = page.locator(`[data-podium-rank="${item.rank}"]`);
    await expect(card).toHaveClass(new RegExp(item.className));
    await expect(card).toContainText(item.name);
    await expect(card).toContainText(item.score);
  }
  await expect(page.locator('[data-final-ranking]')).toBeVisible();
  await expect(page.locator('[data-final-rank]')).toHaveCount(9);
  await expect(page.locator('[data-final-ranking] [data-podium-rank]')).toHaveCount(0);
}

async function podiumMotionStyles(page: Parameters<typeof openFixture>[0]) {
  return page.locator('[data-podium-rank]').evaluateAll((cards) =>
    cards.map((card) => {
      const shine = card.querySelector<HTMLElement>('.podium-card__shine');
      const spark = card.querySelector<HTMLElement>('.podium-card__sparks svg');
      const cardStyle = getComputedStyle(card);
      return {
        rank: card.getAttribute('data-podium-rank'),
        sparkOpacityVariable: cardStyle.getPropertyValue('--podium-spark-opacity').trim(),
        shineAnimation: shine ? getComputedStyle(shine).animationName : '',
        sparkAnimation: spark ? getComputedStyle(spark).animationName : '',
        sparkOpacity: spark ? getComputedStyle(spark).opacity : '',
      };
    }),
  );
}

test.describe('winners podium', () => {
  test('shows actual names and scores in three unique hero cards while retaining nine final rows', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const fixture = podiumFixture('e2e-podium-final');
    await openFixture(page, fixture, { role: 'host', displayName: '主持人' });
    await expectPodiumContent(page);

    const names = await page
      .locator('[data-podium-rank]')
      .evaluateAll((cards) =>
        cards.map((card) => card.querySelector('h4')?.textContent?.trim() ?? ''),
      );
    expect(new Set(names).size).toBe(3);
    expect(names).toEqual(['Jimmy', 'Jacky', 'Berlin']);

    const styles = await podiumMotionStyles(page);
    expect(styles.map((item) => Number(item.sparkOpacityVariable))).toEqual([0.95, 0.6, 0.4]);
    expect(styles.every((item) => item.shineAnimation !== 'none')).toBe(true);
    expect(styles.every((item) => item.sparkAnimation !== 'none')).toBe(true);
  });

  test('honors reduced motion while keeping the gold/silver/bronze hierarchy', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const fixture = podiumFixture('e2e-podium-reduced-motion');
    await openFixture(page, fixture, { role: 'host', displayName: '主持人' });
    await expectPodiumContent(page);
    const styles = await podiumMotionStyles(page);
    expect(styles.every((item) => item.shineAnimation === 'none')).toBe(true);
    expect(styles.every((item) => item.sparkAnimation === 'none')).toBe(true);
    expect(styles.map((item) => Number(item.sparkOpacityVariable))).toEqual([0.95, 0.6, 0.4]);
    expect(styles.map((item) => Number(item.sparkOpacity))).toEqual([
      expect.any(Number),
      expect.any(Number),
      expect.any(Number),
    ]);
    expect(Number(styles[0].sparkOpacity)).toBeGreaterThan(Number(styles[1].sparkOpacity));
    expect(Number(styles[1].sparkOpacity)).toBeGreaterThan(Number(styles[2].sparkOpacity));
  });

  for (const width of [320, 390, 768, 1440]) {
    test(`keeps podium and final ranking readable at ${width}px`, async ({ page }) => {
      const fixture = podiumFixture(`e2e-podium-layout-${width}`);
      await page.setViewportSize({ width, height: 900 });
      await openFixture(page, fixture, { role: 'host', displayName: '主持人' });
      await expectPodiumContent(page);
      await page.locator('[data-final-rank="9"]').scrollIntoViewIfNeeded();

      const layout = await page.evaluate(() => {
        const podium = document.querySelector<HTMLElement>('[data-winners-podium]')!;
        const ranking = document.querySelector<HTMLElement>('[data-final-ranking]')!;
        const cards = [...document.querySelectorAll<HTMLElement>('[data-podium-rank]')];
        const names = cards.map((card) => {
          const name = card.querySelector<HTMLElement>('h4');
          return {
            text: name?.textContent?.trim() ?? '',
            clientWidth: name?.clientWidth ?? 0,
            scrollWidth: name?.scrollWidth ?? 0,
          };
        });
        return {
          bodyScrollWidth: document.body.scrollWidth,
          viewport: innerWidth,
          podium: podium.getBoundingClientRect().toJSON(),
          ranking: ranking.getBoundingClientRect().toJSON(),
          cards: cards.map((card) => card.getBoundingClientRect().toJSON()),
          names,
        };
      });
      expect(layout.bodyScrollWidth).toBeLessThanOrEqual(layout.viewport + 1);
      expect(layout.podium.left).toBeGreaterThanOrEqual(-1);
      expect(layout.podium.right).toBeLessThanOrEqual(layout.viewport + 1);
      expect(layout.ranking.top).toBeGreaterThanOrEqual(layout.podium.bottom - 1);
      for (const card of layout.cards) {
        expect(card.left).toBeGreaterThanOrEqual(-1);
        expect(card.right).toBeLessThanOrEqual(layout.viewport + 1);
      }
      for (const name of layout.names)
        expect(name.scrollWidth, `${width}px ${name.text} clipped`).toBeLessThanOrEqual(
          name.clientWidth + 1,
        );
      await page.screenshot({ path: `tmp/qa/podium-${width}.png`, fullPage: true });
      await expect(page.locator('[data-final-rank="4"]')).toBeVisible();
      await expect(page.locator('[data-final-rank="9"]')).toBeVisible();
    });
  }
});
