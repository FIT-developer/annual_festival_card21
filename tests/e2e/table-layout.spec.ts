import { expect, test } from '@playwright/test';
import { DRAW_SLOTS, initialEvent, PARTICIPANTS, type GroupId, type ParticipantId } from '../../shared/domain';

test('every possible horse keeps dishes on one even ring, aligned with chairs and clear of names', async ({ page }) => {
  await page.addInitScript(() => {
    sessionStorage.setItem('festival:demo:session:v1', JSON.stringify({ role: 'host', displayName: '主持人' }));
  });
  await page.goto('?demo=1');

  for (const horse of PARTICIPANTS) {
    const now = Date.now();
    const event = initialEvent(now);
    const food = DRAW_SLOTS.filter((group) => group !== 'dark_horse');
    let index = 0;
    event.phase = 'REVEALED';
    event.checkedIn = Object.fromEntries(PARTICIPANTS.map((participant) => [participant.id, { checkedInAt: now }]));
    event.draw = {
      id: `layout-${horse.id}`, startedAt: now - 20_000, revealAt: now - 6_000,
      assignments: Object.fromEntries(PARTICIPANTS.map((participant) => [participant.id, participant.id === horse.id ? 'dark_horse' : food[index++]])) as Record<ParticipantId, GroupId>,
    };
    await page.evaluate((fixture) => localStorage.setItem('festival:demo:event:v1', JSON.stringify(fixture)), event);
    await page.reload();
    await expect(page.locator('.draw-plate.is-arrived')).toHaveCount(8);
    await expect(page.locator('.seat-horse-badge')).toHaveCount(1);
    await page.evaluate(() => document.fonts.ready);

    for (const width of [320, 390, 821, 1440]) {
      await page.setViewportSize({ width, height: width > 820 ? 1000 : 844 });
      await page.waitForTimeout(120);
      const geometry = await page.evaluate(() => {
        const stage = document.querySelector('.table-stage')!.getBoundingClientRect();
        const center = { x: (stage.left + stage.right) / 2, y: (stage.top + stage.bottom) / 2 };
        const labels = Array.from(document.querySelectorAll<HTMLElement>('.seat-nameplate'));
        const chairs = Array.from(document.querySelectorAll<HTMLElement>('.table-seat')).map((element) => {
          const rect = element.getBoundingClientRect();
          return { id: element.querySelector<HTMLElement>('[data-nameplate]')!.dataset.nameplate, x: (rect.left + rect.right) / 2 - center.x, y: (rect.top + rect.bottom) / 2 - center.y };
        });
        const recipients = Array.from(document.querySelectorAll<HTMLElement>('.draw-plate, .seat-horse-badge'));
        const collisions: string[] = [];
        const targets = recipients.map((element) => {
          const rect = element.getBoundingClientRect();
          const x = (rect.left + rect.right) / 2;
          const y = (rect.top + rect.bottom) / 2;
          const radius = rect.width / 2;
          const caption = element.querySelector('.draw-plate__label, b')!.getBoundingClientRect();
          for (const label of labels) {
            const box = label.getBoundingClientRect();
            const nearX = Math.min(box.right, Math.max(box.left, x));
            const nearY = Math.min(box.bottom, Math.max(box.top, y));
            const circleOverlap = Math.hypot(nearX - x, nearY - y) < radius + 2;
            const captionOverlap = Math.min(caption.right, box.right) - Math.max(caption.left, box.left) > 0.5 && Math.min(caption.bottom, box.bottom) - Math.max(caption.top, box.top) > 0.5;
            if (circleOverlap || captionOverlap) collisions.push(`${element.dataset.recipient}/${label.dataset.nameplate}`);
          }
          const chair = chairs.find((item) => item.id === element.dataset.recipient)!;
          const dx = x - center.x;
          const dy = y - center.y;
          return { radiusPercent: Math.hypot(dx, dy) / stage.width * 100, angleError: Math.abs(Math.atan2(dx * chair.y - dy * chair.x, dx * chair.x + dy * chair.y)) * 180 / Math.PI };
        });
        const chairGaps = chairs.map((chair, index) => {
          const next = chairs[(index + 1) % chairs.length];
          return (Math.atan2(next.y, next.x) * 180 / Math.PI - Math.atan2(chair.y, chair.x) * 180 / Math.PI + 360) % 360;
        });
        return { collisions, targets, chairGaps };
      });
      const label = `${width}px / horse=${horse.id}`;
      expect(geometry.collisions, `${label} dish/name clearance`).toEqual([]);
      expect(geometry.targets, `${label} all nine recipients`).toHaveLength(9);
      const radii = geometry.targets.map((target) => target.radiusPercent);
      expect(Math.max(...radii) - Math.min(...radii), `${label} dishes share one circle`).toBeLessThan(0.05);
      for (const target of geometry.targets) {
        expect(target.radiusPercent, `${label} dishes outside center emblem`).toBeGreaterThan(20);
        expect(target.radiusPercent, `${label} dishes inside tabletop`).toBeLessThan(35);
        expect(target.angleError, `${label} dish aligns with its chair`).toBeLessThan(0.1);
      }
      for (const gap of geometry.chairGaps) expect(gap, `${label} equal chair angle`).toBeCloseTo(36, 1);
    }
  }
});
