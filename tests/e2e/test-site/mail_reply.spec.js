// 連自己架的 PTT（docs/ptt-test-site.md）：手機讀信時按「回信」，在「寫文章」頁寫好寄出去（docs/compose-page.md「回信」）。
// unit 的 PTT 是照原始碼寫的假貨；這裡守的是真的 mbbsd：信件檔頭與底列認不認得、每一題的字樣、信真的到了信箱。
const { test, expect } = require('@playwright/test');
const { autoLoginBoot, applyPrefs, pressAndSettle, readScreen, waitEasyReadingComplete, waitScreenIdle } = require('../helpers/ptt');

const pageState = (page) => page.evaluate(() => window.__app.buf.pageState);
const screenHas = (page, text) => expect.poll(() => readScreen(page), { timeout: 15000 }).toContain(text);
const shot = async (page, name) => {
  await page.screenshot({ path: `test-results/test-site-shots/${name}.jpg`, type: 'jpeg', quality: 60 });
  console.log(`--- ${name} ---\n${await readScreen(page)}\n---`);
};

// PTT 自己的寄信流程（mail.c#m_send）：每一步等到下一題才送。
async function sendNatively(page, to, title, body) {
  const steps = [
    ['m\r', '站內寄信'],
    ['s\r', '請輸入使用者代號'],
    [to + '\r', '主題'],
    [title + '\r', '編輯文章'],
    [body, body],
    ['\x18', '確定要儲存檔案嗎'],
    ['s\r', '是否自存底稿'],
    ['\r', '信件已寄出'],
    [' ', '站內寄信'],
  ];
  for (const [keys, next] of steps) {
    await page.evaluate((s) => window.__app.conn.convSend(s), keys);
    await screenHas(page, next);
  }
}

// 人在信箱：打開最後一封。
async function openLastMail(page) {
  await expect.poll(() => page.evaluate(() => window.__app.buf.isMailListScreen()), { timeout: 15000 }).toBe(true);
  await waitScreenIdle(page);
  await pressAndSettle(page, 'End');
  await pressAndSettle(page, 'Enter');
  await expect.poll(() => pageState(page)).toBe(3);
  await waitEasyReadingComplete(page, { timeout: 20000 });
}

test('手機讀信按「回信」：收信人、主旨、引言先帶好，寫完寄出去，信箱真的收到', async ({ page }) => {
  test.setTimeout(120000);
  await autoLoginBoot(page);
  await sendNatively(page, 'e2ealice', '週末', '一起去海邊嗎');
  await page.setViewportSize({ width: 412, height: 839 });
  await page.waitForFunction(() => window.__app.view.innerBounds.height === 839 && !window.__app.resizeTimeout);
  await applyPrefs(page, { mobileLayout: 'on' });
  await page.evaluate(() => window.__app.conn.convSend('\x1am')); // ^Z 快速切換 → 信箱
  await openLastMail(page);
  await expect(page.locator('#mainContainer')).toContainText('一起去海邊嗎');

  await page.locator('[data-key="__reply"]').click();
  await expect(page.locator('input[name="compose_to"]')).toHaveValue('e2ealice');
  await expect(page.locator('input[name="compose_title"]')).toHaveValue('Re: 週末');
  const body = page.locator('textarea[name="compose_body"]');
  await expect(body).toHaveValue('※ 引述《e2ealice (愛麗絲)》之銘言：\n: 一起去海邊嗎\n\n');
  await body.fill((await body.inputValue()) + '好啊，幾點出發');
  await shot(page, 'mail-reply-write');

  await page.locator('[data-key="__composePost"]').click();
  await page.locator('[data-key="__composePostYes"]').click();
  await expect(page.locator('[data-post-phase="done"]')).toContainText('已經寄給 e2ealice', { timeout: 60000 });
  await shot(page, 'mail-reply-done');
  await page.locator('[data-key="__composeClose"]').click();
  // 寄完停在信箱，剛寄的那封已經在裡面。

  await openLastMail(page);
  await expect(page.locator('#mainContainer')).toContainText('好啊，幾點出發');
  await expect(page.locator('#mainContainer')).toContainText('Re: 週末');
  await expect(page.locator('#mainContainer')).toContainText(': 一起去海邊嗎');
  await shot(page, 'mail-reply-received');
});
