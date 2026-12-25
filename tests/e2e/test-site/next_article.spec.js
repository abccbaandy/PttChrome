// 連自己架的 PTT（docs/ptt-test-site.md）：讀到文末點「下一篇」，連讀五篇（docs/next-article.md）。
//
// PTT 把「進看板」記進帳號的動作，換一篇只可以多一次「開文章」⇒ 數的是真的送上線路的位元組。
// offline spec 的列表是測試餵的；這裡守的是真的 mbbsd 按 ← 之後停在哪、列表有沒有重讀、開的是哪一篇。
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { test, expect } = require('@playwright/test');
const { autoLoginBoot, gotoBoard, pressAndSettle, readScreen, attachConsole } = require('../helpers/ptt');

const BOARD = 'NextRead'; // start.sh 種的五篇，第 2、3 篇作者與標題完全一樣
const SITE = process.env.PTT_TEST_HOME || '/tmp/ptt-test-site';

const pageState = (page) => page.evaluate(() => window.__app.buf.pageState);
const card = (page) => page.locator('#nextArticleCard');

const shot = async (page, name) => {
  await page.screenshot({ path: `test-results/test-site-shots/${name}.jpg`, type: 'jpeg', quality: 60 });
  console.log(`--- ${name} ---\n${await readScreen(page)}\n---`);
};

// 列表上每一篇是不是未讀：{ 編號: 有沒有「+」 }（bbs.c#readdoent 的 type 欄）。
const unreadMarks = (page) =>
  page.evaluate(() => {
    const b = window.__app.buf;
    const out = {};
    for (let r = 3; r < b.rows - 1; r++) {
      const m = /^[>●\s]*(\d+) (.)/.exec(b.getRowText(r, 0, b.cols));
      if (m) out[m[1]] = m[2] === '+';
    }
    return out;
  });

// 現在開著第 n 篇、好讀接手了、遮罩也拿掉了。
async function expectReading(page, n) {
  await expect(page.locator('#mainContainer')).toContainText(`next-read body ${n}`, { timeout: 20000 });
  await expect(card(page)).toBeVisible({ timeout: 20000 });
  await expect(page.locator('#nextArticleVeil:visible')).toHaveCount(0);
}

// 種子之後才有人發的文章：同一支 upstream 工具。
function postOneMore(n) {
  const file = path.join(SITE, `next.${n}`);
  fs.writeFileSync(file, `next-read body ${n}\n\n--\n`);
  execFileSync(path.join(SITE, 'bin/post'), [BOARD, `[test] post ${n}`, 'e2ebob', file], { cwd: SITE, timeout: 30000 });
}

test('連讀下一篇：每一篇只送 ←、編號、⏎，不重新進看板；開的是對的那篇，讀過的變已讀', async ({ page }) => {
  test.setTimeout(120000);
  const logs = attachConsole(page);
  let sent = '';
  page.on('websocket', (ws) => ws.on('framesent', (f) => (sent += Buffer.from(f.payload).toString('latin1'))));
  try {
    await autoLoginBoot(page, { prefs: { enableNextArticleCard: true } });
    await gotoBoard(page, BOARD);
    expect(await unreadMarks(page)).toEqual({ 1: true, 2: true, 3: true, 4: true, 5: true });

    await pressAndSettle(page, 'Home');
    await pressAndSettle(page, 'Enter');
    await expect.poll(() => pageState(page)).toBe(3);
    await expectReading(page, 1);

    const started = Date.now();
    for (let n = 2; n <= 6; n++) {
      // 讀到一半有人發了新文章：回列表時 PTT 重讀，第 5 篇的下一篇就是它。
      if (n === 5) postOneMore(6);
      sent = '';
      await card(page).click();
      await expectReading(page, n);
      // 逾時探路與整頁重畫的 \f 不是動作（mbbsd/io.c 自己吃掉）。
      expect(sent.replace(/\f/g, ''), `換到第 ${n} 篇`).toBe(`\x1b[D${n}\r\r`);
    }
    console.log(`連讀五篇 ${Date.now() - started}ms`);
    await expect(card(page)).toHaveAttribute('data-end', 'last');
    await shot(page, 'next-article-6');

    await pressAndSettle(page, 'ArrowLeft');
    await expect.poll(() => pageState(page)).toBe(2);
    await shot(page, 'next-article-list');
    await expect
      .poll(() => unreadMarks(page))
      .toEqual({ 1: false, 2: false, 3: false, 4: false, 5: false, 6: false });
  } catch (e) {
    await shot(page, 'next-article-failed').catch(() => {});
    console.log(JSON.stringify(sent));
    console.log(logs.slice(-40).join('\n'));
    throw e;
  }
});
