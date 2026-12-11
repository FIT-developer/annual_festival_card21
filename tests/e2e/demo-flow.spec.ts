import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const QA_DIR = join(process.cwd(), 'tmp', 'qa');
const EXPECTED_SEAT_NAMES = ['主持人', 'Winnie', 'R2', 'Yoro', 'Jasmine', 'Jimmy', 'Wei', 'Berlin', 'Brian', 'Jacky'];

async function openDemo(page: Page) {
  await page.goto('?demo=1');
  await expect(page.getByRole('heading', { name: /決戰 21 點/ })).toBeVisible();
}

async function loginHost(page: Page) {
  await page.getByRole('button', { name: '我是主持人' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  const credential = dialog.locator('#credential');
  await expect(credential).toHaveAttribute('maxlength', '8');
  await credential.fill('host1111');
  await dialog.getByRole('button', { name: '進入主持台' }).click();
  await expect(page.locator('.game-shell')).toBeVisible();
  const demoFill = page.getByRole('button', { name: '填入示範座位' });
  if (await demoFill.count()) {
    await expect(page.locator('.checkin-meter__copy b')).toHaveText(/0/);
    await demoFill.click();
  }
  await expect(page.locator('.checkin-meter__copy b')).toHaveText(/9/);
  await expect(page.getByRole('button', { name: '啟動分菜' })).toBeEnabled();
}

async function loginParticipant(page: Page, name = 'Jacky') {
  await page.getByRole('button', { name: '我是參賽者' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: new RegExp(name) }).click();
  const credential = dialog.locator('#credential');
  await expect(credential).toHaveAttribute('maxlength', '4');
  await credential.fill('1111');
  await dialog.getByRole('button', { name: '入座', exact: true }).click();
  await expect(page.locator('.game-shell')).toBeVisible();
  await expect(page.locator('.game-header__account')).toContainText(name);
}

async function waitForReveal(page: Page) {
  await expect(page.locator('.table-finished-mark')).toBeVisible({ timeout: 25_000 });
  await expect(page.locator('.group-card.is-revealed')).toHaveCount(5);
}

async function expectPanelLayout(page: Page, label: string) {
  await expect(page.getByRole('heading', { name: '今晚怎麼玩' })).toBeVisible();
  await expect(page.locator('.rules-card li')).toHaveCount(3);
  await expect(page.locator('.host-controls')).toHaveCount(1);
  await expect(page.locator('.groups-panel')).toHaveCount(1);
  const panels = await page.evaluate(() => {
    const rect = (selector: string) => {
      const box = document.querySelector(selector)!.getBoundingClientRect();
      return { top: box.top, bottom: box.bottom, left: box.left, right: box.right };
    };
    return { width: innerWidth, table: rect('.table-panel'), controls: rect('.host-controls'), groups: rect('.groups-panel'), rules: rect('.rules-card') };
  });
  if (panels.width <= 820) {
    const seating = await page.locator('[data-seating]').count();
    if (seating) {
      // Seating: check-in / host controls first, then table, then rules.
      expect(panels.table.top - panels.controls.bottom, `${label} controls before table`).toBeGreaterThanOrEqual(10);
      expect(panels.rules.top - panels.table.bottom, `${label} instructions after table`).toBeGreaterThanOrEqual(10);
      expect(panels.groups.top - panels.rules.bottom, `${label} results last`).toBeGreaterThanOrEqual(10);
    } else {
      expect(panels.controls.top - panels.table.bottom, `${label} controls immediately after table`).toBeGreaterThanOrEqual(10);
      expect(panels.groups.top - panels.controls.bottom, `${label} controls before results`).toBeGreaterThanOrEqual(10);
      expect(panels.table.top - panels.rules.bottom, `${label} instructions first`).toBeGreaterThanOrEqual(10);
    }
  } else {
    expect(panels.controls.left - panels.table.right, `${label} desktop control sidebar`).toBeGreaterThanOrEqual(10);
    expect(panels.groups.top - panels.table.bottom, `${label} desktop results below table`).toBeGreaterThanOrEqual(10);
    expect(panels.controls.top - panels.rules.bottom, `${label} desktop instructions above controls`).toBeGreaterThanOrEqual(10);
  }
}

test('mobile seating controls come first, instructions start collapsed and can stay collapsed while the draw updates', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openDemo(page);
  await loginHost(page);
  await expectPanelLayout(page, 'mobile ready');
  // First screen: identity, check-in progress and the start control.
  await expect(page.locator('[data-current-user-name]')).toHaveText('主持人');
  await expect(page.locator('.checkin-meter')).toBeInViewport();
  await expect(page.getByRole('button', { name: '啟動分菜' })).toBeInViewport();
  const instructions = page.locator('.rules-card');
  await expect(instructions).not.toHaveAttribute('open');
  await expect(instructions.locator('ol')).toBeHidden();
  await instructions.locator('summary').click();
  await expect(instructions).toHaveAttribute('open', '');
  await instructions.locator('summary').click();
  await expect(instructions).not.toHaveAttribute('open');
  await page.getByRole('button', { name: '啟動分菜' }).click();
  await expect(page.locator('.lazy-susan--active')).toHaveCount(1);
  await expect(page.getByRole('button', { name: '分菜進行中…' })).toBeDisabled();
  await expect(instructions).not.toHaveAttribute('open');
  await instructions.locator('summary').focus();
  await page.keyboard.press('Enter');
  await expect(instructions).toHaveAttribute('open', '');
  await expect(page.locator('.rules-card__tip')).toContainText('分菜時間約 14 秒');
  await expectPanelLayout(page, 'mobile drawing');
});

test('participant auth is friendly, modal focus is trapped, and session survives refresh', async ({ page }) => {
  await openDemo(page);

  const entryButton = page.getByRole('button', { name: '我是參賽者' });
  await entryButton.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('input')).toHaveCount(1);
  await expect(dialog.locator('#credential')).toHaveAttribute('maxlength', '4');

  // The modal starts at its close control and wraps focus at both ends.
  await expect(dialog.getByRole('button', { name: '關閉視窗' })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(dialog.getByRole('button', { name: '顯示通行碼' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('button', { name: '關閉視窗' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(entryButton).toBeFocused();

  await entryButton.click();
  const participantDialog = page.getByRole('dialog');
  await participantDialog.getByRole('button', { name: /Jacky/ }).click();
  await participantDialog.locator('#credential').fill('0000');
  await participantDialog.getByRole('button', { name: '入座', exact: true }).click();
  await expect(participantDialog.getByRole('alert')).toHaveText('密碼輸入不正確，請再試一次。');

  await participantDialog.locator('#credential').fill('1111');
  await participantDialog.getByRole('button', { name: '入座', exact: true }).click();
  await expect(page.locator('.participant-status')).toBeVisible();
  await expect(page.locator('.participant-status')).toContainText('已入席');
  await expect(page.getByRole('button', { name: '啟動分菜' })).toHaveCount(0);

  await page.reload();
  await expect(page.locator('.game-header__account')).toContainText('Jacky');
  await expect(page.locator('.participant-status')).toContainText('已入席');
  await expect(page.getByRole('button', { name: '啟動分菜' })).toHaveCount(0);
});

test('host reveal keeps seats fixed while only the center turns, then reveals all five groups', async ({ page }) => {
  await openDemo(page);
  await loginHost(page);

  const seats = page.locator('.table-seat');
  await expect(seats).toHaveCount(10);
  const seatPositionsBefore = await seats.evaluateAll((items) => items.map((item) => [
    item.style.getPropertyValue('--seat-x'),
    item.style.getPropertyValue('--seat-y'),
  ]));

  const start = page.getByRole('button', { name: '啟動分菜' });
  await expect(page.locator('.draw-plate')).toHaveCount(8);
  await start.click();
  await expect(page.getByRole('button', { name: '分菜進行中…' })).toBeDisabled();
  await expect(page.locator('.lazy-susan.lazy-susan--active')).toHaveCount(1);
  await expect(page.locator('.draw-plate')).toHaveCount(8);
  await expect(page.locator('.table-seat').first()).toHaveCSS('animation-name', 'none');

  // The center turn is server-relative and the first curved flight starts after the spin.
  await expect.poll(() => page.locator('.lazy-susan').evaluate((element) => element.getAnimations().some((animation) => animation.playState === 'running' && Number(animation.currentTime) > 0)), { timeout: 7_000 }).toBe(true);
  await expect.poll(() => page.locator('.draw-plate.is-flying').count(), { timeout: 8_000 }).toBeGreaterThan(0);
  expect(await page.locator('.draw-plate.is-arrived').count()).toBeLessThan(8);
  const seatPositionsDuring = await seats.evaluateAll((items) => items.map((item) => [
    item.style.getPropertyValue('--seat-x'),
    item.style.getPropertyValue('--seat-y'),
  ]));
  expect(seatPositionsDuring).toEqual(seatPositionsBefore);

  await waitForReveal(page);
  await expect(page.getByText('圓桌分組完成')).toBeVisible();
  await expect(page.locator('.lazy-susan')).toHaveCount(1);
  await expect(page.locator('.lazy-susan__center-label')).toHaveText('');
  await expect(page.locator('.draw-plate.is-arrived')).toHaveCount(8);
  // Rules acknowledgement is mandatory with no host override: after the
  // reveal, the host must wait until all nine participants confirm the
  // current rules version before the opening match can start.
  await expect(page.getByRole('button', { name: '等待全員讀完玩法' })).toBeDisabled();
  await expect(page.locator('[data-rules-ack-progress]')).toHaveAttribute('data-rules-read-count', '0');
  await expect(page.locator('.group-card--dark_horse h3')).toHaveText('黑馬');
});

test('host and participant tabs stay synchronized through seating and the draw', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const host = await context.newPage();
  const participant = await context.newPage();
  try {
    await openDemo(host);
    await loginHost(host);

    await openDemo(participant);
    await loginParticipant(participant, 'Jacky');
    await expect(participant.locator('.game-banner__count')).toContainText('9');
    await expect(host.locator('.game-banner__count')).toContainText('9');

    await host.getByRole('button', { name: '啟動分菜' }).click();
    await expect(participant.locator('.lazy-susan.lazy-susan--active')).toHaveCount(1);
    await expect(host.getByRole('button', { name: '分菜進行中…' })).toBeDisabled();

    await waitForReveal(host);
    await waitForReveal(participant);
    const participantGroup = await participant.locator('.your-group b').innerText();
    const hostCardWithJacky = host.locator('.group-card').filter({ hasText: 'Jacky' });
    await expect(hostCardWithJacky).toHaveCount(1);
    await expect(hostCardWithJacky.locator('h3')).toHaveText(participantGroup);
    await expect(participant.locator('.round-pill')).toHaveText('第 1 場');
    await expect(host.locator('.round-pill')).toHaveText('第 1 場');
  } finally {
    await context.close();
  }
});

test('responsive game layouts fit desktop, tablet, and mobile viewports', async ({ page }) => {
  await openDemo(page);
  await loginHost(page);
  await page.getByRole('button', { name: '啟動分菜' }).click();
  await waitForReveal(page);
  mkdirSync(QA_DIR, { recursive: true });

  const viewports = [
    { name: 'game-desktop-1440x1000', width: 1440, height: 1000 },
    { name: 'game-ipad-1024x768', width: 1024, height: 768 },
    { name: 'game-tablet-900x1000', width: 900, height: 1000 },
    { name: 'game-tablet-821x1180', width: 821, height: 1180 },
    { name: 'game-tablet-820x1180', width: 820, height: 1180 },
    { name: 'game-tablet-768x1024', width: 768, height: 1024 },
    { name: 'game-mobile-600x900', width: 600, height: 900 },
    { name: 'game-mobile-430x932', width: 430, height: 932 },
    { name: 'game-mobile-390x844', width: 390, height: 844 },
    { name: 'game-mobile-360x844', width: 360, height: 844 },
    { name: 'game-mobile-320x844', width: 320, height: 844 },
    { name: 'game-landscape-844x390', width: 844, height: 390 },
  ];

  for (const viewport of viewports) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(100);
    await expect(page.locator('.game-shell')).toBeVisible();
    const metrics = await page.evaluate(() => ({
      innerWidth: window.innerWidth,
      documentScrollWidth: document.documentElement.scrollWidth,
      bodyScrollWidth: document.body.scrollWidth,
      documentScrollHeight: document.documentElement.scrollHeight,
    }));
    expect(metrics.documentScrollWidth, `${viewport.name} document overflow`).toBeLessThanOrEqual(metrics.innerWidth);
    expect(metrics.bodyScrollWidth, `${viewport.name} body overflow`).toBeLessThanOrEqual(metrics.innerWidth);
    await expect(page.locator('.game-banner h1')).toBeVisible();
    await expect(page.locator('.host-controls')).toBeVisible();
    await expectPanelLayout(page, viewport.name);
    const copyLayout = await page.evaluate(() => {
      const pills = Array.from(document.querySelectorAll<HTMLElement>('.connection-pill, .round-pill, .draw-state'));
      const clippedText: string[] = [];
      const walker = document.createTreeWalker(document.querySelector('.game-shell')!, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode;
        const text = node.textContent?.trim();
        const element = node.parentElement;
        if (!text || !element?.checkVisibility()) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        const rects = Array.from(range.getClientRects());
        for (let ancestor: HTMLElement | null = element; ancestor; ancestor = ancestor.parentElement) {
          if (!['hidden', 'clip', 'auto', 'scroll'].includes(getComputedStyle(ancestor).overflowX)) continue;
          const box = ancestor.getBoundingClientRect();
          if (rects.some((rect) => rect.left < box.left - 1 || rect.right > box.right + 1)) {
            clippedText.push(text);
            break;
          }
        }
      }
      return {
        brandTop: document.querySelector('.game-header__brand')!.getBoundingClientRect().top,
        clippedText,
        pills: pills.map((pill) => {
          const range = document.createRange();
          range.selectNodeContents(pill);
          const box = pill.getBoundingClientRect();
          const content = range.getBoundingClientRect();
          return { text: pill.textContent?.trim(), leftPadding: content.left - box.left, rightPadding: box.right - content.right };
        }),
      };
    });
    expect(copyLayout.clippedText, `${viewport.name} clipped page copy`).toEqual([]);
    for (const pill of copyLayout.pills) {
      expect(pill.leftPadding, `${viewport.name} ${pill.text} left padding`).toBeGreaterThanOrEqual(5);
      expect(pill.rightPadding, `${viewport.name} ${pill.text} right padding`).toBeGreaterThanOrEqual(5);
    }
    if (viewport.width <= 600) {
      expect(copyLayout.brandTop, `${viewport.name} header top breathing room`).toBeGreaterThanOrEqual(24);
    }
    // Instructions lead the mobile page; inspect the table after scrolling to it.
    if (viewport.width <= 820) await page.locator('.table-panel').scrollIntoViewIfNeeded();
    const geometry = await page.evaluate(() => {
      const stage = document.querySelector<HTMLElement>('.table-stage')?.getBoundingClientRect();
      const plates = Array.from(document.querySelectorAll<HTMLElement>('.draw-plate')).map((element) => ({
        id: element.dataset.recipient || element.dataset.plateIndex || 'unknown',
        rect: element.getBoundingClientRect(),
      }));
      const nameplates = Array.from(document.querySelectorAll<HTMLElement>('.seat-nameplate'));
      const names = Array.from(document.querySelectorAll<HTMLElement>('.seat-nameplate__name'));
      const foodLabels = Array.from(document.querySelectorAll<HTMLElement>('.draw-plate__label')).map((element) => ({
        text: element.textContent?.trim() ?? '',
        rect: element.getBoundingClientRect(),
      }));
      const jimmy = document.querySelector<HTMLElement>('[data-nameplate="jimmy"]')?.getBoundingClientRect();
      const tableHeading = document.querySelector('.table-panel__heading')!.getBoundingClientRect();
      const legendItems = Array.from(document.querySelectorAll<HTMLElement>('.table-panel__legend > span')).filter((element) => element.checkVisibility());
      const foodNameOverlapPairs: string[] = [];
      for (const food of foodLabels) {
        for (const nameplate of nameplates) {
          const rect = nameplate.getBoundingClientRect();
          const horizontal = Math.min(food.rect.right, rect.right) - Math.max(food.rect.left, rect.left);
          const vertical = Math.min(food.rect.bottom, rect.bottom) - Math.max(food.rect.top, rect.top);
          if (horizontal > 1 && vertical > 1) foodNameOverlapPairs.push(`${food.text}/${nameplate.dataset.nameplate ?? 'unknown'}`);
        }
      }
      return {
        plateCount: plates.length,
        clipped: Boolean(stage && plates.some(({ rect }) => rect.left < stage.left - 1 || rect.right > stage.right + 1 || rect.top < stage.top - 1 || rect.bottom > stage.bottom + 1)),
        stageRect: stage ? { left: stage.left, right: stage.right, top: stage.top, bottom: stage.bottom, width: stage.width, height: stage.height } : null,
        minSeatFontSize: Math.min(...names.map((element) => Number.parseFloat(getComputedStyle(element).fontSize))),
        foodLabels: foodLabels.map(({ text }) => text),
        foodNameOverlapPairs,
        tableHeadingGap: Math.min(...nameplates.map((element) => element.getBoundingClientRect().top)) - tableHeading.bottom,
        tableLegendGap: Math.min(...legendItems.map((element) => element.getBoundingClientRect().top)) - Math.max(...nameplates.map((element) => element.getBoundingClientRect().bottom)),
        jimmyCenterOffset: stage && jimmy ? Math.abs((jimmy.left + jimmy.right) / 2 - (stage.left + stage.right) / 2) : Number.POSITIVE_INFINITY,
        jimmyBottomGap: stage && jimmy ? stage.bottom - jimmy.bottom : Number.NEGATIVE_INFINITY,
        names: names.map((element) => ({
          text: element.textContent?.trim() ?? '',
          clientWidth: element.clientWidth,
          scrollWidth: element.scrollWidth,
          overflow: getComputedStyle(element).overflow,
          textOverflow: getComputedStyle(element).textOverflow,
        })),
        nameplateRects: nameplates.map((element) => {
          const rect = element.getBoundingClientRect();
          return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
        }),
      };
    });
    expect(geometry.plateCount, `${viewport.name} persistent plates`).toBe(8);
    expect(geometry.clipped, `${viewport.name} plates clipped by table stage`).toBe(false);
    expect(geometry.minSeatFontSize, `${viewport.name} seat-name font size`).toBeGreaterThanOrEqual(14);
    expect(geometry.foodLabels.filter(Boolean), `${viewport.name} non-empty food captions`).toHaveLength(8);
    expect(geometry.foodNameOverlapPairs, `${viewport.name} food/name caption overlap`).toEqual([]);
    expect(geometry.tableHeadingGap, `${viewport.name} names clear the table heading`).toBeGreaterThanOrEqual(12);
    expect(geometry.tableLegendGap, `${viewport.name} names clear the table legend`).toBeGreaterThanOrEqual(8);
    expect(geometry.jimmyCenterOffset, `${viewport.name} Jimmy bottom-center horizontal offset`).toBeLessThanOrEqual(40);
    expect(geometry.jimmyBottomGap, `${viewport.name} Jimmy nameplate near bottom`).toBeLessThanOrEqual(90);
    if (viewport.width > 820 && viewport.height < 600) {
      expect(geometry.stageRect?.width, `${viewport.name} usable table size while scrolling`).toBeGreaterThanOrEqual(320);
    }
    expect(geometry.names.map((item) => item.text).sort(), `${viewport.name} complete seat names`).toEqual([...EXPECTED_SEAT_NAMES].sort());
    for (const name of geometry.names) {
      expect(name.scrollWidth, `${viewport.name} ${name.text} clipped`).toBeLessThanOrEqual(name.clientWidth + 1);
      expect(name.textOverflow, `${viewport.name} ${name.text} ellipsized`).not.toBe('ellipsis');
      expect(name.overflow, `${viewport.name} ${name.text} hidden-clipped`).not.toBe('hidden');
    }
    for (const rect of geometry.nameplateRects) {
      expect(rect.left, `${viewport.name} nameplate left edge`).toBeGreaterThanOrEqual(-1);
      expect(rect.right, `${viewport.name} nameplate right edge`).toBeLessThanOrEqual(viewport.width + 1);
      expect(rect.top, `${viewport.name} nameplate top edge`).toBeGreaterThanOrEqual(-1);
      const bottomLimit = viewport.height < 600 ? metrics.documentScrollHeight : viewport.height;
      expect(rect.bottom, `${viewport.name} nameplate bottom edge rect=${JSON.stringify(rect)} stage=${JSON.stringify(geometry.stageRect)}`).toBeLessThanOrEqual(bottomLimit + 1);
    }
    for (let index = 0; index < geometry.nameplateRects.length; index += 1) {
      for (let other = index + 1; other < geometry.nameplateRects.length; other += 1) {
        const current = geometry.nameplateRects[index];
        const next = geometry.nameplateRects[other];
        const horizontal = Math.min(current.right, next.right) - Math.max(current.left, next.left);
        const vertical = Math.min(current.bottom, next.bottom) - Math.max(current.top, next.top);
        expect(horizontal > 1 && vertical > 1, `${viewport.name} seat-nameplate ${index}/${other} overlap`).toBe(false);
      }
    }
    await page.screenshot({ path: join(QA_DIR, `${viewport.name}.png`), animations: 'disabled' });
  }
});
