// 「寫文章」頁（js/compose_page.js、docs/compose-page.md）—— 真瀏覽器、真鍵盤、真滑鼠。
// unit（compose_page*.test）釘死什麼時候存、存不進去怎麼說；這裡守 unit 碰不到的：
//   - 指令面板開頁 ⇒ 焦點留在這一頁（面板關閉不可以把焦點搶回終端機），打的字不漏給 PTT
//   - 重新整理網頁 ⇒ 草稿還在
//   - 斷線提示框上也開得了，打得了字
//   - 把圖拖進來 ⇒ 進度卡看得到（不被這一頁蓋住）、網址進內文，一個 byte 都不送
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const { bootOffline, waitConnected } = require('../helpers/replay');
const { startCapture, peekCapture } = require('../helpers/capture');
const { dropFiles } = require('../helpers/real_input');

const PAGE = '.composePage';

async function openFromPalette(page) {
  await page.evaluate(() => window.__app.setInputAreaFocus());
  await page.keyboard.press('F4');
  await expect(page.locator('input[name="commandPaletteQuery"]')).toBeFocused();
  await page.keyboard.type('compose');
  await expect(page.locator('[data-palette-item="action:compose"]')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.locator(PAGE)).toBeVisible();
}

test.describe('寫文章頁（離線）', () => {
  test('指令面板開頁 → 打字不漏給 PTT → 重新整理後草稿還在', async ({ page }) => {
    test.setTimeout(60000);
    await bootOffline(page, ptt);
    await startCapture(page);
    await openFromPalette(page);
    // 面板的關閉動畫跑完之後焦點還在這一頁（看板欄，因為畫面上認不出看板）。
    await expect(page.locator('input[name="commandPaletteQuery"]')).toHaveCount(0);
    await expect(page.locator('input[name="compose_board"]')).toBeFocused();
    await page.keyboard.type('Test');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await page.keyboard.type('my title');
    await page.keyboard.press('Tab');
    await page.keyboard.type('line one');
    await page.keyboard.press('Enter');
    await page.keyboard.type('line two');
    expect(await peekCapture(page)).toBe('');
    expect(await page.evaluate(() => window.__app.modalShown)).toBe(true);

    await page.reload();
    await waitConnected(page);
    await openFromPalette(page);
    await page.locator('[data-compose-draft]').click();
    await expect(page.locator('input[name="compose_board"]')).toHaveValue('Test');
    await expect(page.locator('input[name="compose_title"]')).toHaveValue('my title');
    await expect(page.locator('textarea[name="compose_body"]')).toHaveValue('line one\nline two');
    await page.keyboard.press('Escape');
    await expect(page.locator(PAGE)).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => window.__app.modalShown)).toBe(false);
  });

  test('斷線提示框也開得了，關掉之後提示框還在', async ({ page }) => {
    test.setTimeout(60000);
    await bootOffline(page, ptt);
    await page.evaluate(() => window.__stubWS.close());
    const label = await page.evaluate(() => window.__i18n('alert_connectionCompose'));
    await page.getByRole('button', { name: label }).click();
    const body = page.locator('textarea[name="compose_body"]');
    await body.click();
    await page.keyboard.type('offline draft');
    await page.keyboard.press('Enter');
    await page.keyboard.type('second');
    await expect(body).toHaveValue('offline draft\nsecond');
    await page.keyboard.press('Escape');
    await expect(page.locator(PAGE)).toHaveCount(0);
    await expect(page.getByRole('button', { name: label })).toBeVisible();
  });

  test('把圖拖進來 ⇒ 進度卡在這一頁上面、網址進內文、不送給 PTT', async ({ page }) => {
    test.setTimeout(60000);
    let release;
    const held = new Promise((r) => (release = r));
    await bootOffline(page, ptt);
    // 攔截要在開站之後掛：開站自己會擋所有對外連線，後掛的才先問到。
    await page.route('**api-v1-t2-upload.urusai.cc**', async (route) => {
      const headers = {
        'access-control-allow-origin': '*',
        'access-control-allow-headers': '*',
        'access-control-allow-methods': 'POST, OPTIONS'
      };
      if (route.request().method() === 'OPTIONS') {
        await route.fulfill({ status: 204, headers, body: '' });
        return;
      }
      await held;
      await route.fulfill({
        status: 200,
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({
          status: 'success',
          message: 'uploaded',
          data: { id: 'img1', r18: '0', filename: 'img1.png', mime: 'image/png',
            url_preview: 'https://i.urusai.cc/img1', url_direct: 'https://i.urusai.cc/img1.png',
            url_delete: 'https://urusai.cc/del/img1' }
        })
      });
    });
    await startCapture(page);
    await openFromPalette(page);
    const body = page.locator('textarea[name="compose_body"]');
    await body.click();
    await page.keyboard.type('hello');
    await dropFiles(page, ['a.png']);
    const card = page.locator('.ImageUploadStack .ImageUploadCard').first();
    await expect(card).toBeVisible();
    // 真的看得到、點得到，不是被這一頁蓋住（trial ＝ 只做命中檢查，不按下去）。
    await card.click({ trial: true });
    release();
    await expect(body).toHaveValue('hello\nhttps://i.urusai.cc/img1.png\n');
    expect(await peekCapture(page)).toBe('');
  });
});
