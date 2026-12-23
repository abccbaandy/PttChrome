// 設定頁（桌機兩欄版）的版面：左欄固定 160px，裡面的字不可以被切掉。
// 英文的「Restore defaults」曾經在按鈕裡被截成「Restore defau」（Mantine Button 的 label
// 是 nowrap＋overflow hidden）。只有完整頁面（Mantine 全域樣式＋PrefModal.css）量得到。
const { test, expect } = require('@playwright/test');
const { installReplay, waitConnected, feedRaw } = require('../helpers/replay');

const label = (page, key) => page.evaluate((k) => window.__i18n(k), key);

async function openSettings(page) {
  await installReplay(page);
  await page.goto('/');
  await waitConnected(page);
  await feedRaw(page, '\x1b[2J\x1b[H  PREF LAYOUT TEST LINE  ');
  await page.locator('#BBSWindow').click({ button: 'right', position: { x: 40, y: 20 } });
  await page
    .locator('.DropdownMenu')
    .first()
    .getByText(await label(page, 'cmenu_settings'), { exact: true })
    .click();
  await expect(page.locator('.PrefModal')).toBeVisible();
}

test('左欄的分頁與「還原預設值」字都完整顯示', async ({ page }) => {
  await openSettings(page);
  const reset = page.locator('.PrefModal__Grid__Col--left__Reset');
  await expect(reset).toBeVisible();
  const clipped = await page.evaluate(() =>
    Array.from(
      document.querySelectorAll(
        '.PrefModal__Grid__Col--left .mantine-Tabs-tabLabel, .PrefModal__Grid__Col--left__Reset .mantine-Button-label'
      )
    )
      .filter((el) => el.scrollWidth > el.clientWidth + 1)
      .map((el) => el.textContent)
  );
  expect(clipped).toEqual([]);
});

// 「全部設回預設值…」的確認視窗疊在設定頁上：真的 Esc／點外面只能收最上面那個。兩個 Mantine
// Modal 都在 window 上聽 Esc，手捏事件量不到「第一個聽的人先改了 state、第二個拿到新值」。
test('確認視窗開著時，Esc 與點外面只收確認視窗，設定頁還在', async ({ page }) => {
  await openSettings(page);
  const confirm = page.locator('.PrefResetConfirm');
  const reset = page.locator('.PrefModal__Grid__Col--left__Reset');

  await reset.click();
  await expect(confirm).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(confirm).toHaveCount(0);
  await expect(page.locator('.PrefModal')).toBeVisible();
  expect(await page.evaluate(() => window.__app.modalShown)).toBe(true);

  await reset.click();
  await expect(confirm).toBeVisible();
  await page.mouse.click(5, 5);
  await expect(confirm).toHaveCount(0);
  await expect(page.locator('.PrefModal')).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(page.locator('.PrefModal')).toHaveCount(0);
  expect(await page.evaluate(() => window.__app.modalShown)).toBe(false);
});
