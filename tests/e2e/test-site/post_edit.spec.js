// 連自己架的 PTT（docs/ptt-test-site.md）：修改自己發過的文章（js/post_edit.js、docs/post-edit.md）。
//
// unit（post_edit.test）的對面是照原始碼寫的假編輯器；這裡是真的 mbbsd：編輯器畫什麼、鍵吃不吃、存檔之後看板上
// 真的只有那幾行不一樣、留言還在。電腦改一次、手機連標題改一次，再改一篇有鎖住的行的（只登入一次）。
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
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
const peek = async (page, name) => {
  const b64 = (await page.screenshot({ type: 'jpeg', quality: 45, scale: 'css' })).toString('base64');
  for (let i = 0; i < b64.length; i += 4000) console.log(`PEEK ${name} ${i / 4000} ${b64.slice(i, i + 4000)}`);
};
const key = (page, k) => page.locator(`[data-key="__${k}"]`);
const body = (page) => page.locator('textarea[name="postEdit_body"]');

async function backToList(page) {
  for (let i = 0; i < 4 && (await pageState(page)) !== 2; i++) await pressAndSettle(page, 'ArrowLeft');
  await expect.poll(() => pageState(page)).toBe(2);
}
// 開倒數第 back＋1 篇。
async function openFromEnd(page, back) {
  await pressAndSettle(page, 'End');
  for (let i = 0; i < back; i++) await pressAndSettle(page, 'ArrowUp');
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

// 這一列第一格的 [字色, 底色]。
const colorOf = (page, text) =>
  page.evaluate((t) => {
    const b = window.__app.buf;
    const cell = b.pageLines[b.pageLines.findIndex((_, r) => b.getRowText(r, 0, b.cols, b.pageLines).includes(t))][0];
    return [cell.getFg(), cell.getBg()];
  }, text);

// 改好（parts：每一段欄位裡的行，null ＝不動）→ 存回去 → 看過改了哪幾行 → 確認 → 回到同一篇。
async function saveAs(page, parts, diff, tag, title) {
  for (const [i, lines] of parts.entries()) if (lines) await body(page).nth(i).fill(lines.join('\n'));
  if (title) await page.locator('input[name="postEdit_title"]').fill(title);
  await key(page, 'postEditSave').click();
  await expect(page.locator('[data-diff="del"] .postEditText')).toHaveText(diff.del);
  await expect(page.locator('[data-diff="ins"] .postEditText')).toHaveText(diff.ins);
  await shot(page, `${tag}-confirm`);
  if (tag === 'post-edit-locked') await peek(page, 'confirm');
  await key(page, 'postEditYes').click();
  await expect(key(page, 'postEdit')).toHaveCount(0, { timeout: 60000 });
  await expect.poll(() => pageState(page)).toBe(3);
  await waitEasyReadingComplete(page, { timeout: 20000 });
}

test('自己的文章：電腦、手機各改一次（手機連標題），只有改的變了、留言還在；有顏色、太長的行鎖住，前後照改', async ({ page }) => {
  test.setTimeout(180000);
  const logs = attachConsole(page);
  try {
    // 兩篇都是登入的帳號發的（內文檔 start.sh 寫好了）：兩頁多一點的、有一行顏色與一行太長的。
    tool('post', 'Test', '[test] typo', 'e2ealice', 'post.edit');
    const file = fs.readdirSync(path.join(SITE, 'boards/T/Test')).filter((n) => /^M\.\d+\.A/.test(n)).sort().pop();
    tool('post', 'Test', '[test] color', 'e2ealice', 'post.color');
    // 自己也留過言 ⇒ PTT 會先問要改文章還是留言。
    for (const [user, text] of [['e2ebob', '第八行打錯了'], ['e2ealice', '謝謝，等等改']]) tool('nest.ctl', 'comment', `${file}@Test`, user, text);
    tool('nest.ctl', 'sync-dir', 'Test');
    const lines = Array.from({ length: 50 }, (_, i) => `第 ${i + 1} 行：發出去的內文 abc`);
    lines[40] = '';
    lines[41] = '* 自己打的星號不是顏色';

    await autoLoginBoot(page);
    await gotoBoard(page, 'Test');
    await openFromEnd(page, 1);
    await expect(page.locator('#mainContainer')).toContainText('謝謝，等等改');

    const row = page.locator('#mainContainer [type="bbsrow"]', { hasText: '第 20 行：' });
    await row.evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await waitScreenIdle(page);
    const topRow = () => page.evaluate(() => Math.floor(window.__app.view.currentLineIndex()));
    const before = await topRow();
    expect(before).toBeGreaterThan(10);
    await row.click({ button: 'right' });
    await page.locator('.DropdownMenu').getByText('修改這篇', { exact: true }).click();
    await expect(body(page)).toHaveValue(lines.join('\n'), { timeout: 30000 });
    await expect(page.locator('input[name="postEdit_title"]')).toHaveValue('[test] typo');
    await shot(page, 'post-edit-page');

    lines[7] = '第 8 行：改對了';
    lines.splice(30, 1);
    lines.splice(45, 0, '', '加的一行');
    await saveAs(page, [lines], { del: ['第 8 行：發出去的內文 abc', '第 31 行：發出去的內文 abc'], ins: ['第 8 行：改對了', '（空行）', '加的一行'] }, 'post-edit');
    await expect.poll(async () => Math.abs((await topRow()) - before), { timeout: 10000 }).toBeLessThanOrEqual(1);
    await shot(page, 'post-edit-saved');
    let rows = await articleRows(page);
    const first = rows.indexOf(lines[0]);
    expect(rows.slice(first, first + lines.length)).toEqual(lines);
    for (const s of ['第八行打錯了', '謝謝，等等改']) expect(rows.join('\n')).toContain(s);

    // 手機：「更多」→「修改這篇」。
    await page.setViewportSize({ width: 412, height: 839 });
    await page.waitForFunction(() => window.__app.view.innerBounds.height === 839 && !window.__app.resizeTimeout);
    await applyPrefs(page, { mobileLayout: 'on' });
    await waitScreenIdle(page);
    const openMore = async () => {
      await key(page, 'more').click();
      // 面板滑出來了才點。
      await expect(key(page, 'editPost')).toBeInViewport({ ratio: 1 });
    };
    await openMore();
    await shot(page, 'post-edit-phone-more');
    await key(page, 'editPost').click();
    await expect(body(page)).toHaveValue(lines.join('\n'), { timeout: 30000 });
    // 整頁都在畫面裡，按鈕點得到。
    expect(await page.evaluate(() => document.querySelector('.composePage').scrollWidth <= window.innerWidth)).toBe(true);
    await expect(key(page, 'postEditSave')).toBeInViewport({ ratio: 1 });
    await shot(page, 'post-edit-phone');
    const title = '[測試] 標題也改了 2';
    lines[0] = '第 1 行：手機改的，這一行寫得比較長，看看在窄的畫面上改了哪幾行的框會不會折行、會不會跑到外面';
    await saveAs(page, [lines], { del: ['[test] typo', '第 1 行：發出去的內文 abc'], ins: [title, lines[0]] }, 'post-edit-phone', title);
    rows = await articleRows(page);
    // 檔頭的標題跟著變（PTT 自己換的）；手機的標題列也是新的。
    expect(rows.slice(0, 4).join('\n')).toContain(title);
    expect(rows.join('\n')).not.toContain('[test] typo');
    await shot(page, 'post-edit-phone-saved');
    expect(rows.join('')).toContain('看看在窄的畫面上改了哪幾行');
    expect(rows).toContain('第 8 行：改對了');
    expect(rows.join('\n')).toContain('謝謝，等等改');

    // 有鎖住的行：開頭加一行、改顏色行後面的一行；顏色與太長的那行都還是原來的樣子。
    await backToList(page);
    await expect(page.locator('#mainContainer')).toContainText(title);
    await expect(page.locator('#mainContainer')).not.toContainText('[test] typo');
    await shot(page, 'post-edit-phone-list');
    await openFromEnd(page, 0);
    await expect(page.locator('#mainContainer')).toContainText('有顏色的一行');
    const yellow = await colorOf(page, '有顏色的一行');
    expect(yellow).toEqual([11, 0]);
    await waitScreenIdle(page);
    await openMore();
    await key(page, 'editPost').click();
    await expect(page.locator('.postEditLocked')).toHaveText(['有顏色的一行', `${'寬'.repeat(39)}…`], { timeout: 30000 });
    expect(await body(page).evaluateAll((els) => els.map((el) => el.value))).toEqual(['一般的一行', '後面的一行', '\n--']);
    await expect(key(page, 'postEditNative')).toBeVisible();
    await shot(page, 'post-edit-locked');
    await peek(page, 'phone');
    await page.setViewportSize({ width: 1180, height: 760 });
    await peek(page, 'desktop');
    await page.setViewportSize({ width: 412, height: 839 });
    await page.waitForFunction(() => window.__app.view.innerBounds.height === 839 && !window.__app.resizeTimeout);
    await saveAs(page, [['[已解決]', '一般的一行'], ['後面改了'], null], { del: ['後面的一行'], ins: ['[已解決]', '後面改了'] }, 'post-edit-locked');
    rows = await articleRows(page);
    const top = rows.indexOf('[已解決]');
    expect(rows.slice(top, top + 4)).toEqual(['[已解決]', '一般的一行', '有顏色的一行', '後面改了']);
    expect(rows.join('').match(/寬/g)).toHaveLength(60);
    expect(await colorOf(page, '有顏色的一行')).toEqual(yellow);
    expect(await colorOf(page, '後面改了')).toEqual([7, 0]);
    await shot(page, 'post-edit-locked-saved');
  } catch (e) {
    await shot(page, 'post-edit-failed').catch(() => {});
    console.log(logs.slice(-40).join('\n'));
    throw e;
  }
});
