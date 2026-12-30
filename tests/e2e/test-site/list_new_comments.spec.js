// 連自己架的 PTT（docs/ptt-test-site.md）：新留言系統的文章列表「+N」（docs/new-comments.md）。
// 讀完一篇有兩則留言的文章，別人再留三則 ⇒ 列表那一列標「+3」；點「+3」開文就跳到第三則。
// offline 的列表是測試餵的；這裡守的是真的 mbbsd：表頭怎麼寫、數字是不是留言數、跟樓號對不對得上。
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { test, expect } = require('@playwright/test');
const { autoLoginBoot, applyPrefs, gotoBoard, pressAndSettle, readScreen, waitEasyReadingComplete, waitScreenIdle, attachConsole } = require('../helpers/ptt');
const { menuItem } = require('../helpers/site_comments');

const SITE = process.env.PTT_TEST_HOME || '/tmp/ptt-test-site';
const nest = (...args) => execFileSync(path.join(SITE, 'bin/nest.ctl'), args, { cwd: SITE, timeout: 30000, encoding: 'utf8' });
const pageState = (page) => page.evaluate(() => window.__app.buf.pageState);
const badge = (page) => page.locator('.listNewPush:visible');
const shot = async (page, name) => {
  await page.screenshot({ path: `test-results/test-site-shots/${name}.jpg`, type: 'jpeg', quality: 60 });
  console.log(`--- ${name} ---\n${await readScreen(page)}\n---`);
};

async function openLast(page) {
  await pressAndSettle(page, 'End');
  await pressAndSettle(page, 'Enter');
  await expect.poll(() => pageState(page)).toBe(3);
  expect((await waitEasyReadingComplete(page, { timeout: 20000 })).reachedEnd).toBe(true);
}
async function backToList(page) {
  for (let i = 0; i < 4 && (await pageState(page)) !== 2; i++) await pressAndSettle(page, 'ArrowLeft');
  await expect.poll(() => pageState(page)).toBe(2);
}

test('列表「+N」：讀過之後別人又留了三則 ⇒ 標 +3，點了開文並跳到第一則新的', async ({ page }) => {
  test.setTimeout(210000);
  const logs = attachConsole(page);
  try {
    await autoLoginBoot(page);
    await gotoBoard(page, 'Test');
    // 自己發一篇：有「※ 文章網址」才認得出是哪一篇。
    await page.evaluate(() => window.__app.composePage.open());
    const fresh = page.locator('[data-key="__composeNew"]');
    if (await fresh.count()) await fresh.click();
    await page.locator('input[name="compose_board"]').fill('Test');
    await page.locator('input[name="compose_kind"]').fill('閒聊');
    await page.locator('input[name="compose_title"]').fill('週末去哪裡玩');
    await page.locator('textarea[name="compose_body"]').fill(Array.from({ length: 40 }, (_, i) => `想到的地方 ${i + 1}`).join('\n'));
    await page.locator('[data-key="__composePost"]').click();
    await page.locator('[data-key="__composePostYes"]').click();
    await expect(page.locator('[data-post-phase="done"]')).toBeVisible({ timeout: 60000 });
    await page.keyboard.press('Escape');
    await backToList(page);

    await openLast(page);
    const file = /bbs\/Test\/(M\.\d+\.A\.[0-9A-F]+)\.html/.exec(await page.locator('#mainContainer').textContent())[1];
    const say = (user, text) => console.log(nest('comment', `${file}@Test`, user, text).trim());
    await backToList(page);
    say('e2ebob', '去海邊');
    say('amy', '山上比較涼');
    console.log(nest('sync-dir', 'Test').trim());

    await openLast(page);
    await expect(page.locator('#mainContainer')).toContainText('山上比較涼');
    await backToList(page);
    await expect(badge(page)).toHaveCount(0);

    say('dave', '河邊烤肉');
    say('carol88', '在家睡覺');
    say('e2ebob', '看電影');
    console.log(nest('sync-dir', 'Test').trim());
    await pressAndSettle(page, 'F5');
    await expect(badge(page)).toHaveAttribute('data-new-push', '+3', { timeout: 15000 });
    // 列表捲動過，徽章還是要在自己那一列上（render/row.js 的 .listNewPushLine）。
    await expect(badge(page)).toBeInViewport();
    await shot(page, 'list-new-comments');

    await page.setViewportSize({ width: 412, height: 839 });
    await page.waitForFunction(() => window.__app.view.innerBounds.height === 839 && !window.__app.resizeTimeout);
    await applyPrefs(page, { mobileLayout: 'on' });
    await waitScreenIdle(page);
    await expect(badge(page)).toHaveAttribute('data-new-push', '+3', { timeout: 15000 });
    await shot(page, 'list-new-comments-phone');

    await badge(page).click();
    await expect.poll(() => pageState(page)).toBe(3);
    await expect(page.locator('.newCommentsStart')).toBeInViewport({ timeout: 20000 });
    await expect(page.locator('.newCommentsStart')).toContainText('dave');
    await shot(page, 'list-new-comments-jump');

    // 自己的文章裡改自己的留言（手機長按，docs/comment-edit.md）：PTT 會先問要改文章還是留言。
    await backToList(page);
    say('e2ealice', '我選河邊');
    console.log(nest('sync-dir', 'Test').trim());
    // 從手機首頁打開（docs/my-posts.md）：在列表上看到 +1 ⇒ 首頁「我發過的文章」那一列也標；點了開回那篇，停在新的那一則。
    // 重新進一次板，不按 F5：上面剛按過，還在冷卻。
    await pressAndSettle(page, 'ArrowLeft');
    await gotoBoard(page, 'Test');
    await expect(badge(page)).toHaveAttribute('data-new-push', '+1', { timeout: 15000 });
    await applyPrefs(page, { enableHomeDashboard: true });
    await pressAndSettle(page, 'ArrowLeft');
    await expect
      .poll(() => page.evaluate(() => { const s = window.__app.homeDashboard.state; return s.visible && !s.fetching && !!s.fetchedAt; }), { timeout: 20000 })
      .toBe(true);
    const row = page.locator('[data-home-articles="mine"] [data-home-article]').first();
    await expect(row).toContainText('有新推文 +1');
    await row.scrollIntoViewIfNeeded();
    await shot(page, 'my-posts-phone');
    await row.click();
    await expect.poll(() => pageState(page), { timeout: 20000 }).toBe(3);
    await expect(page.locator('.newCommentsStart')).toBeInViewport({ timeout: 20000 });
    await expect(page.locator('.newCommentsStart')).toContainText('我選河邊');
    await shot(page, 'my-posts-phone-open');
    await waitEasyReadingComplete(page, { timeout: 20000 });
    const mine = page.locator('[data-pusher="e2ealice"][data-pusher-floor]').last();
    await expect(mine).toContainText('我選河邊');
    await mine.click({ button: 'right' });
    await menuItem(page, 'editComment').then((l) => l.click());
    const edit = page.locator('textarea[name="commentEditText"]');
    await expect(edit).toHaveValue('我選河邊', { timeout: 20000 });
    await shot(page, 'comment-edit-phone');
    await edit.fill('改去海邊\n帶泳衣');
    await page.locator('[data-sheet="commentEdit"] button[type="submit"]').click();
    await expect(edit).toHaveCount(0, { timeout: 30000 });
    await expect.poll(() => pageState(page)).toBe(3);
    await expect(page.locator('#mainContainer')).toContainText('帶泳衣', { timeout: 20000 });
    await expect(page.locator('#mainContainer')).not.toContainText('我選河邊');
    await shot(page, 'comment-edit-phone-done');

    // 再刪掉：先看到是哪一則，按了才刪（自己的留言只有這一則 ⇒ 刪完 PTT 直接回列表）。
    await waitEasyReadingComplete(page, { timeout: 20000 });
    await mine.click({ button: 'right' });
    await menuItem(page, 'deleteComment').then((l) => l.click());
    await expect(page.getByTestId('commentDeleteText')).toHaveText('改去海邊 / 帶泳衣', { timeout: 20000 });
    await shot(page, 'comment-delete-phone');
    await page.getByTestId('commentDeleteYes').click();
    await expect(page.getByTestId('commentDeleteText')).toHaveCount(0, { timeout: 30000 });
    await expect.poll(() => pageState(page)).toBe(3);
    await expect(page.locator('#mainContainer')).toContainText('留言已刪除', { timeout: 20000 });
    await expect(page.locator('#mainContainer')).not.toContainText('帶泳衣');
    await expect(page.locator('#mainContainer')).toContainText('看電影');
    await shot(page, 'comment-delete-phone-done');
  } finally {
    logs.dump && logs.dump();
  }
});
