// 連自己架的 PTT（docs/ptt-test-site.md）：手機讀信時按「回信」，在「寫文章」頁寫好寄出去（docs/compose-page.md「回信」）；
// 在文章的留言帳號上按右鍵「寄信給」、在信箱按「寫信」，寄一封新的信（「寫一封新的信」）。
// unit 的 PTT 是照原始碼寫的假貨；這裡守的是真的 mbbsd：信件檔頭與底列認不認得、每一題的字樣、信真的到了信箱。
const { test, expect } = require('@playwright/test');
const { scrollIntoViewStable } = require('../helpers/layout');
const { SEED } = require('../helpers/site_comments');
const { autoLoginBoot, applyPrefs, gotoBoard, pressAndSettle, readScreen, waitEasyReadingComplete, waitScreenIdle } = require('../helpers/ptt');

const pageState = (page) => page.evaluate(() => window.__app.buf.pageState);
const screenHas = (page, text) => expect.poll(() => readScreen(page), { timeout: 15000 }).toContain(text);
const shot = async (page, name) => {
  await page.screenshot({ path: `test-results/test-site-shots/${name}.jpg`, type: 'jpeg', quality: 60 });
  console.log(`--- ${name} ---\n${await readScreen(page)}\n---`);
};

// PTT 自己的寄信流程（mail.c#m_send）：每一步等到下一題才送。
// 緊接在 autoLoginBoot 後面呼叫：主功能表還沒靜止就送出第一個鍵，自動登入要已經收手，不然「信件已寄出」會被它按掉。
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
  await expect.poll(() => pageState(page)).toBe(3).catch(async (e) => {
    await shot(page, 'mail-open-failed');
    throw e;
  });
  await waitEasyReadingComplete(page, { timeout: 20000 });
}

const sendFromPage = async (page, to) => {
  await page.locator('[data-key="__composePost"]').click();
  await page.locator('[data-key="__composePostYes"]').click();
  await expect(page.locator('[data-post-phase="done"], [data-post-phase="failed"]')).toBeVisible({ timeout: 60000 });
  // 失敗時把頁面上的原因印出來。
  await expect(page.locator('[data-post-phase]')).toContainText(`已經寄給 ${to}`);
  await page.locator('[data-key="__composeClose"]').click();
};

// 種子文章沒有「※ 文章網址」⇒ 認不出是哪一篇，寄完回到那個看板的列表、游標在同一篇（回到文章的守在 compose_post.spec）。
test('文章裡在帳號上按右鍵「寄信給」：寄完離開信箱、回到同一塊板的同一篇，信箱真的收到', async ({ page }) => {
  test.setTimeout(120000);
  await autoLoginBoot(page);
  await gotoBoard(page, 'Test');
  await pressAndSettle(page, 'Home');
  await pressAndSettle(page, 'ArrowDown');
  await pressAndSettle(page, 'Enter');
  await waitEasyReadingComplete(page, { timeout: 20000 });
  await expect(page.locator('#mainContainer')).toContainText(SEED.title);

  const row = '#mainContainer [type="bbsrow"][data-pusher="e2ealice"]';
  await scrollIntoViewStable(page, row);
  const at = await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    const r = el.getBoundingClientRect();
    return { x: r.left + (Number(el.getAttribute('data-pusher-id-col')) + 2) * window.__app.view.chw, y: r.top + r.height / 2 };
  }, row);
  await page.mouse.click(at.x, at.y, { button: 'right' });
  const item = page.locator('.DropdownMenu').getByRole('menuitem').filter({ hasText: "寄信給 'e2ealice'" });
  await waitScreenIdle(page);
  await shot(page, 'mail-new-menu');
  await item.click();
  await expect(page.locator('input[name="compose_to"]')).toHaveValue('e2ealice');
  await page.locator('input[name="compose_title"]').fill('關於你的留言');
  await page.locator('textarea[name="compose_body"]').fill('想請教一下\n\n謝謝');
  await shot(page, 'mail-new-write');
  await sendFromPage(page, 'e2ealice');

  await expect.poll(() => pageState(page), { timeout: 20000 }).toBe(2);
  await expect.poll(() => page.evaluate(() => !window.__app.aidNavigation.active)).toBe(true);
  await waitScreenIdle(page);
  await shot(page, 'mail-new-back');
  await pressAndSettle(page, 'Enter');
  await waitEasyReadingComplete(page, { timeout: 20000 });
  await expect(page.locator('#mainContainer')).toContainText(SEED.title);

  await pressAndSettle(page, 'ArrowLeft');
  // 列表好讀接管中：像使用者一樣按鍵，直接塞 byte 會跟它自己的讀取混在一起。
  // 連著按，不等「快速切換」出現：列表先把 PTT 的游標對回選取列再送 ^Z，那段時間按的 m 不可以掉。
  await page.keyboard.press('Control+z');
  await page.keyboard.press('m');
  await expect.poll(() => page.evaluate(() => window.__app.buf.isMailListScreen()), { timeout: 15000 }).toBe(true);
  await shot(page, 'mail-new-mailbox');
  await openLastMail(page);
  await expect(page.locator('#mainContainer')).toContainText('關於你的留言');
  await expect(page.locator('#mainContainer')).toContainText('想請教一下');

  // 跟這個人的信排成一串（docs/mail-thread.md）：寄給自己 ⇒ 兩邊都有這一封，收到的那邊讀過，有內文。
  await waitScreenIdle(page);
  await page.locator('#mainContainer').click({ button: 'right', position: { x: 300, y: 200 } });
  await page.locator('.DropdownMenu').getByRole('menuitem').filter({ hasText: "跟 'e2ealice' 的信" }).click();
  const thread = page.locator('.mailThread');
  await expect(thread.locator('[data-mail-thread="mine"] .mailThreadText').last()).toHaveText('想請教一下\n\n謝謝');
  await expect(thread.locator('[data-mail-thread="theirs"] .mailThreadText').last()).toHaveText('想請教一下\n\n謝謝');
  await shot(page, 'mail-thread');
  await page.setViewportSize({ width: 412, height: 839 });
  await shot(page, 'mail-thread-mobile');
  await page.setViewportSize({ width: 1280, height: 720 });
  await thread.locator('[data-key="__mailThreadFind"]').click();
  // PTT 的搜尋作者：回到信箱，每一封都是這個人寄的。
  await expect.poll(() => page.evaluate(() => window.__app.buf.isMailListScreen()), { timeout: 15000 }).toBe(true);
  await waitScreenIdle(page);
  await shot(page, 'mail-thread-find');
  const authors = await page.evaluate(() => {
    const b = window.__app.buf;
    return Array.from({ length: b.rows - 1 }, (_, r) => b.getRowText(r, 0, b.cols)).map((t) => /^[>●]?\s*\d+\s.*?\d+\/\d{2}\s+(\S+)/.exec(t)).filter(Boolean).map((m) => m[1]);
  });
  expect(authors.length).toBeGreaterThan(0);
  expect(new Set(authors)).toEqual(new Set(['e2ealice']));
});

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

  // 信箱底部的「寫信」：同一頁寫，寄完停在信箱。
  await pressAndSettle(page, 'ArrowLeft');
  await page.locator('[data-key="__mailCompose"]').click();
  await page.locator('input[name="compose_to"]').fill('E2EALICE'); // 大小寫不同也是同一個人
  await page.locator('input[name="compose_title"]').fill('新的一封');
  await page.locator('textarea[name="compose_body"]').fill('從信箱寫的');
  await shot(page, 'mail-new-mobile');
  await sendFromPage(page, 'E2EALICE');
  await openLastMail(page);
  await expect(page.locator('#mainContainer')).toContainText('從信箱寫的');
});
