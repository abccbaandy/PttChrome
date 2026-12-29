// 連自己架的 PTT（upstream pttbbs 整站、新留言系統開著，docs/ptt-test-site.md）：
// 登入 → 開文章 → 長推文送一則多行留言 → 重新開文章，留言真的在裡面。
//
// offline spec 的「server 回什麼」是測試餵的；這裡是真的 mbbsd 在回，守的是整段往返：
// 鍵序、等待時機、送出後 PTT 真的收下。登入的是自己的站，不受真 PTT 的登入額度限制。
const { test, expect } = require('@playwright/test');
const {
  applyPrefs,
  autoLoginBoot,
  gotoBoard,
  pressAndSettle,
  readScreen,
  waitEasyReadingComplete,
  waitScreenIdle,
  attachConsole,
} = require('../helpers/ptt');

const LINES = ['第一行：測試站的多行留言', '第二行：換行要留著', '第三行：到這裡結束'];
// 一列 60 欄放不下 ⇒ PTT 折成兩列。
const LONG_URL = 'https://www.example.com/news/2026/12/24/a-very-long-article-slug-that-goes-on?id=123456';

const pageState = (page) => page.evaluate(() => window.__app.buf.pageState);

const shot = async (page, name) => {
  await page.screenshot({ path: `test-results/test-site-shots/${name}.jpg`, type: 'jpeg', quality: 60 });
  console.log(`--- ${name} ---\n${await readScreen(page)}\n---`);
};

async function openLatestArticle(page) {
  await pressAndSettle(page, 'End');
  await pressAndSettle(page, 'Enter');
  await expect.poll(() => pageState(page)).toBe(3);
  await waitScreenIdle(page);
}

test('多行留言送得出去，重新開文章看得到每一行', async ({ page }) => {
  const logs = attachConsole(page);
  try {
    const boot = await autoLoginBoot(page, { prefs: { pushKeyOpensLongPush: true } });
    console.log(`登入 ${boot.waitedMs}ms`);
    await shot(page, '1-menu');

    await gotoBoard(page, 'Test');
    await shot(page, '2-list');
    await openLatestArticle(page);
    await waitEasyReadingComplete(page, { timeout: 20000 });
    await shot(page, '3-article');

    await page.locator('#t').focus();
    await page.keyboard.press('Shift+X');
    const box = page.locator('[name="longPushText"]');
    await expect(box).toBeVisible({ timeout: 20000 });
    await box.fill(LINES.concat(LONG_URL).join('\n'));
    await shot(page, '4-typed');
    await box.press('Control+Enter');
    await expect.poll(() => page.evaluate(() => window.__app.longPush.active), { timeout: 30000 }).toBe(false);
    await expect(page.getByTestId('longPushProgressStatus')).toHaveCount(0);
    await waitScreenIdle(page);
    await shot(page, '5-sent');

    // 剛送出的那則下面直接有「修改」（docs/comment-edit.md），看得到、按了就是那一則的原文。手機版面按，兩種都看過。
    const edit = page.locator('#mainContainer .justSentEdit');
    await expect(edit).toHaveCount(1);
    await expect(edit).toBeInViewport({ ratio: 1 });
    await page.setViewportSize({ width: 412, height: 839 });
    await page.waitForFunction(() => window.__app.view.innerBounds.height === 839 && !window.__app.resizeTimeout);
    await applyPrefs(page, { mobileLayout: 'on' });
    await waitScreenIdle(page);
    await edit.scrollIntoViewIfNeeded();
    await shot(page, '5-sent-phone');
    await edit.click();
    const editing = page.locator('textarea[name="commentEditText"]');
    await expect(editing).toHaveValue(LINES.concat(LONG_URL).join('\n'), { timeout: 20000 });
    await page.locator('[data-sheet="commentEdit"]').getByRole('button', { name: /取消|Cancel/ }).click();
    await expect(editing).toHaveCount(0, { timeout: 30000 });
    await expect.poll(() => pageState(page)).toBe(3);
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.waitForFunction(() => window.__app.view.innerBounds.height === 720 && !window.__app.resizeTimeout);
    await applyPrefs(page, { mobileLayout: 'off' });
    await waitScreenIdle(page);

    // 退回列表再開一次：看的是 PTT 存下來的，不是畫面上殘留的。
    for (let i = 0; i < 4 && (await pageState(page)) !== 2; i++) await pressAndSettle(page, 'ArrowLeft');
    await openLatestArticle(page);
    await waitEasyReadingComplete(page, { timeout: 20000 });
    await shot(page, '6-reopened');
    const text = await readScreen(page);
    for (const line of LINES) expect(text).toContain(line);
    // 折成兩列的長網址：每一列都連到完整的網址（js/body_wrap.js#detectCommentWrappedUrls）。
    const hrefs = await page.locator('#mainContainer [data-pusher] a[href^="https://www.example.com"]').evaluateAll((els) => els.map((a) => a.getAttribute('href')));
    console.log(`長網址的連結：${JSON.stringify(hrefs)}`);
    expect(hrefs).toHaveLength(2);
    for (const h of hrefs) expect(h).toBe(LONG_URL);
  } catch (e) {
    await shot(page, 'failed').catch(() => {});
    console.log(logs.slice(-40).join('\n'));
    throw e;
  }
});
