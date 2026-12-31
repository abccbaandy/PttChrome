// 連自己架的 PTT（docs/ptt-test-site.md）：修改自己發過的文章（js/post_edit.js、docs/post-edit.md）。
//
// unit（post_edit.test）的對面是照原始碼寫的假編輯器；這裡是真的 mbbsd：編輯器畫什麼、鍵吃不吃、存檔之後看板上
// 真的只有那幾行不一樣、留言還在。電腦改一次、手機改一次，再開一篇有顏色的確認不接管（只登入一次）。
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { test, expect } = require('@playwright/test');
const { autoLoginBoot, applyPrefs, gotoBoard, pressAndSettle, readScreen, waitEasyReadingComplete, waitScreenIdle, attachConsole } = require('../helpers/ptt');

const SITE = process.env.PTT_TEST_HOME || '/tmp/ptt-test-site';
const tool = (name, ...args) => execFileSync(path.join(SITE, 'bin', name), args, { cwd: SITE, timeout: 30000, encoding: 'utf8' });
const pageState = (page) => page.evaluate(() => window.__app.buf.pageState);
const shot = async (page, name) => {
  await page.screenshot({ path: `test-results/test-site-shots/${name}.jpg`, type: 'jpeg', quality: 60 });
  console.log(`--- ${name} ---\n${await readScreen(page)}\n---`);
};
const key = (page, k) => page.locator(`[data-key="__${k}"]`);
const body = (page) => page.locator('textarea[name="postEdit_body"]');

async function backToList(page) {
  for (let i = 0; i < 4 && (await pageState(page)) !== 2; i++) await pressAndSettle(page, 'ArrowLeft');
  await expect.poll(() => pageState(page)).toBe(2);
}
async function openLast(page) {
  await backToList(page);
  await pressAndSettle(page, 'End');
  await pressAndSettle(page, 'Enter');
  await expect.poll(() => pageState(page)).toBe(3);
  await waitEasyReadingComplete(page, { timeout: 20000 });
}
// 重開之後的整篇（好讀的累積頁）。
const articleRows = (page) =>
  page.evaluate(() => {
    const b = window.__app.buf;
    return b.pageLines.map((_, r) => b.getRowText(r, 0, b.cols, b.pageLines).trimEnd());
  });
const bodyOf = (rows) => rows.slice(rows.findIndex((r) => r.startsWith('第 1 行')), rows.findIndex((r) => r.startsWith('※ 發信站')));

// 改好 → 存回去 → 看過改了哪幾行 → 確認 → 回到同一篇。
async function saveAs(page, lines, diff, tag) {
  await body(page).fill(lines.join('\n'));
  await key(page, 'postEditSave').click();
  await expect(page.locator('[data-diff="del"] .postEditText')).toHaveText(diff.del);
  await expect(page.locator('[data-diff="ins"] .postEditText')).toHaveText(diff.ins);
  await shot(page, `${tag}-confirm`);
  await key(page, 'postEditYes').click();
  await expect(key(page, 'postEdit')).toHaveCount(0, { timeout: 60000 });
  await expect.poll(() => pageState(page)).toBe(3);
  await waitEasyReadingComplete(page, { timeout: 20000 });
}

test('自己的文章：電腦、手機各改一次，只有那幾行變了、留言還在；有顏色的不接管', async ({ page }) => {
  test.setTimeout(180000);
  const logs = attachConsole(page);
  try {
    await autoLoginBoot(page);
    await gotoBoard(page, 'Test');
    // 兩頁多一點：要翻頁才讀得完。
    let lines = Array.from({ length: 50 }, (_, i) => `第 ${i + 1} 行：發出去的內文 abc`);
    lines[40] = '';
    lines[41] = '* 自己打的星號不是顏色';
    await page.evaluate(() => window.__app.composePage.open());
    const fresh = key(page, 'composeNew');
    if (await fresh.count()) await fresh.click();
    await page.locator('input[name="compose_board"]').fill('Test');
    await page.locator('input[name="compose_kind"]').fill('心得');
    await page.locator('input[name="compose_title"]').fill('打錯字的文章');
    await page.locator('textarea[name="compose_body"]').fill(lines.join('\n'));
    await key(page, 'composePost').click();
    await key(page, 'composePostYes').click();
    await expect(page.locator('[data-post-phase="done"]')).toBeVisible({ timeout: 60000 });
    await page.keyboard.press('Escape');

    await openLast(page);
    const file = /bbs\/Test\/(M\.\d+\.A\.[0-9A-F]+)\.html/.exec(await page.locator('#mainContainer').textContent())[1];
    await backToList(page);
    // 自己也留過言 ⇒ PTT 會先問要改文章還是留言。
    for (const [user, text] of [['e2ebob', '第八行打錯了'], ['e2ealice', '謝謝，等等改']]) tool('nest.ctl', 'comment', `${file}@Test`, user, text);
    await openLast(page);

    const row = page.locator('#mainContainer [type="bbsrow"]', { hasText: '第 20 行：' });
    await row.evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await waitScreenIdle(page);
    const topRow = () => page.evaluate(() => Math.floor(window.__app.view.currentLineIndex()));
    const before = await topRow();
    expect(before).toBeGreaterThan(10);
    await row.click({ button: 'right' });
    await page.locator('.DropdownMenu').getByText('修改這篇', { exact: true }).click();
    await expect(body(page)).toHaveValue(lines.join('\n'), { timeout: 30000 });
    await expect(page.locator('input[name="postEdit_title"]')).toHaveValue('[心得] 打錯字的文章');
    await shot(page, 'post-edit-page');

    lines[7] = '第 8 行：改對了';
    lines.splice(30, 1);
    lines.splice(45, 0, '', '加的一行');
    await saveAs(page, lines, { del: ['第 8 行：發出去的內文 abc', '第 31 行：發出去的內文 abc'], ins: ['第 8 行：改對了', '（空行）', '加的一行'] }, 'post-edit');
    await expect.poll(async () => Math.abs((await topRow()) - before), { timeout: 10000 }).toBeLessThanOrEqual(1);
    await shot(page, 'post-edit-saved');
    let rows = await articleRows(page);
    expect(bodyOf(rows).slice(0, lines.length)).toEqual(lines);
    for (const s of ['第八行打錯了', '謝謝，等等改']) expect(rows.join('\n')).toContain(s);

    // 手機：「更多」→「修改這篇」。
    await page.setViewportSize({ width: 412, height: 839 });
    await page.waitForFunction(() => window.__app.view.innerBounds.height === 839 && !window.__app.resizeTimeout);
    await applyPrefs(page, { mobileLayout: 'on' });
    await waitScreenIdle(page);
    const fromMore = async () => {
      await key(page, 'more').click();
      await key(page, 'editPost').click();
    };
    await fromMore();
    await expect(body(page)).toHaveValue(lines.join('\n'), { timeout: 30000 });
    // 整頁都在畫面裡，按鈕點得到。
    expect(await page.evaluate(() => document.querySelector('.composePage').scrollWidth <= window.innerWidth)).toBe(true);
    await expect(key(page, 'postEditSave')).toBeInViewport({ ratio: 1 });
    await shot(page, 'post-edit-phone');
    lines[0] = '第 1 行：手機改的，這一行寫得比較長，看看在窄的畫面上改了哪幾行的框會不會折行、會不會跑到外面';
    await saveAs(page, lines, { del: ['第 1 行：發出去的內文 abc'], ins: [lines[0]] }, 'post-edit-phone');
    rows = await articleRows(page);
    expect(rows.join('')).toContain('看看在窄的畫面上改了哪幾行');
    expect(rows).toContain('第 8 行：改對了');
    expect(rows.join('\n')).toContain('謝謝，等等改');

    // 有顏色的文章（內文檔 start.sh 寫好了）：不接管，原因寫出來，看板上的文章沒有動。
    await backToList(page);
    tool('post', 'Test', '[test] color', 'e2ealice', 'post.color');
    await openLast(page);
    await expect(page.locator('#mainContainer')).toContainText('有顏色的一行');
    await waitScreenIdle(page);
    await fromMore();
    await expect(page.locator('[data-post-phase="refused"]')).toContainText('有顏色', { timeout: 30000 });
    await expect(key(page, 'postEditNative')).toBeVisible();
    await shot(page, 'post-edit-refused');
    await key(page, 'postEditClose').click();
    await expect(key(page, 'postEdit')).toHaveCount(0);
    await expect.poll(() => pageState(page)).toBe(3);
    await expect(page.locator('#mainContainer')).toContainText('有顏色的一行');
  } catch (e) {
    await shot(page, 'post-edit-failed').catch(() => {});
    console.log(logs.slice(-40).join('\n'));
    throw e;
  }
});
