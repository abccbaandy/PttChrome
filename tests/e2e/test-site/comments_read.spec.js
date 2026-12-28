// 連自己架的 PTT（docs/ptt-test-site.md「留言」）：讀一篇有三十幾則留言的文章，四種留言樣式各檢查一次：
//   - 每一則都認得出是誰、第幾樓，第二行以後歸到同一則；內文不會被當成留言；
//   - 一讀進來就按 End、從文末往回讀，結果跟從頭讀一樣；
//   - 「只看原 PO」鈕上的則數＝看得到的則數；黑名單的人整則都不見；
//   - 換成手機版面，長留言接回一段（docs/article-paragraphs.md「留言」），每一段跟種子的原文一樣。
// offline 的留言是測試照原始碼手組的；這裡是伺服器自己折行、mbbsd 自己畫的。只讀，不送留言。
const { test, expect } = require('@playwright/test');
const {
  autoLoginBoot,
  applyPrefs,
  gotoBoard,
  pressAndSettle,
  readScreen,
  waitEasyReadingComplete,
  waitScreenIdle,
  attachConsole,
} = require('../helpers/ptt');
const { rightClickElement } = require('../helpers/real_input');
const {
  SEED,
  THEMES,
  expectedRows,
  paragraphTexts,
  readParagraphs, followMarks, readFollowMarks,
  readCommentRows,
  countBy,
  menuItem,
} = require('../helpers/site_comments');

const HIDDEN = 'dave'; // 他的每一則都有「戴夫」（被移除的那則由 PTT 換成固定的字）
const pageState = (page) => page.evaluate(() => window.__app.buf.pageState);
const lastRow = (page) => page.evaluate(() => window.__app.buf.getRowText(window.__app.buf.rows - 1, 0, 80));

const shot = async (page, name) => {
  await page.screenshot({ path: `test-results/test-site-shots/${name}.jpg`, type: 'jpeg', quality: 60 });
  console.log(`--- ${name} ---\n${await readScreen(page)}\n---`);
};

const label = (r) => `#${r.floor}${r.cont ? ' 續行' : ''} ${r.pusher}`;
const lines = (rows) => rows.map((r) => `${label(r)}｜${r.text}`);

async function backToList(page) {
  for (let i = 0; i < 4 && (await pageState(page)) !== 2; i++) await pressAndSettle(page, 'ArrowLeft');
  expect(await pageState(page)).toBe(2);
}

async function moveToArticle(page) {
  await pressAndSettle(page, 'Home');
  await pressAndSettle(page, 'ArrowDown');
}

// 18 秒內連開同一篇第 11 次，PTT 會先問「要直接進入實況模式看新留言嗎？」、不開文章（mbbsd/livepost.c#live_check_repeat）。
// 這支測試一種樣式開四次，機器快的時候就撞上；中間開一次別篇，次數就從頭算。
async function resetLiveRepeat(page) {
  await pressAndSettle(page, 'Home');
  await pressAndSettle(page, 'Enter');
  await expect.poll(() => pageState(page)).toBe(3);
  await backToList(page);
}

async function openFromTop(page) {
  await moveToArticle(page);
  await pressAndSettle(page, 'Enter');
  const r = await waitEasyReadingComplete(page, { timeout: 20000, interval: 200, quiet: 3 });
  expect(r.reachedEnd).toBe(true);
  await expect(page.locator('#mainContainer')).toContainText(SEED.title);
}

// 讀到一半按 End。測試站就在同一台，一頁不到幾毫秒 ⇒ 收到的資料照順序晚一點才給網頁，跟真的網路一樣，才按得到「一半」。
async function openFromEnd(page) {
  await moveToArticle(page);
  await page.evaluate(() => {
    const app = window.__app;
    const c = app.conn;
    const undo = [app.onData, c.onDataSent];
    window.__keys = '';
    window.__before = app.view._articleInstanceId;
    window.__undoSlow = () => ([app.onData, c.onDataSent] = undo);
    app.onData = (d) => setTimeout(() => undo[0].call(app, d), 200);
    c.onDataSent = (s) => {
      window.__keys += s;
      if (undo[1]) undo[1](s);
    };
  });
  try {
    await page.keyboard.press('Enter');
    // 這一篇（不是上一次讀的）好讀接手了、正在等下一頁就按，不等畫面安定。
    await page.waitForFunction(
      () => {
        const { easyReading: er, view } = window.__app;
        return (
          view._articleInstanceId !== window.__before &&
          er.startedEasyReading &&
          !er.easyReadingReachedPageEnd &&
          er._inFlightSig != null
        );
      },
      null,
      { timeout: 20000 },
    );
    await page.keyboard.press('End');
    const r = await waitEasyReadingComplete(page, { timeout: 30000, interval: 300, quiet: 3 });
    expect(r.reachedEnd).toBe(true);
    await expect.poll(() => page.evaluate(() => window.__app.easyReading._reverse)).toBe(null);
    // 真的從文末往回讀過，不是剛好讀完了。
    expect(await page.evaluate(() => JSON.stringify(window.__keys))).toContain('[4~');
    await waitScreenIdle(page);
  } finally {
    await page.evaluate(() => window.__undoSlow());
  }
}

// 文章裡 o（選項設定）→ c（換下一種留言樣式）→ 任意鍵結束（mbbsd/pmore.c#pmore_Preference）。
// 回傳設定頁上打星號的那一種：預設與順序 PTT 改過（2026-12-28 起預設從單純易讀改成對齊顯示）。
async function themeSetting(page, { next = false } = {}) {
  await pressAndSettle(page, 'o');
  await expect.poll(() => lastRow(page)).toContain('請調整設定');
  if (next) await pressAndSettle(page, 'c');
  const theme = await page.evaluate((names) => {
    const b = window.__app.buf;
    for (let r = 0; r < b.rows; r++) {
      const t = b.getRowText(r, 0, b.cols);
      if (t.includes('留言色彩主題')) return names.find((n) => t.includes('*' + n)) || t;
    }
    return '設定頁沒有留言色彩主題';
  }, THEMES);
  await pressAndSettle(page, 'Space');
  await expect.poll(() => lastRow(page)).not.toContain('請調整設定');
  return theme;
}

async function checkOnlyOp(page) {
  await rightClickElement(page, `#mainContainer [type="bbsrow"][data-pusher="${SEED.author}"]`);
  await (await menuItem(page, 'filterCommentOp')).click({ timeout: 5000 });
  const op = page.locator('#commentFilterBar [data-filter="op"]');
  await expect(op).toHaveAttribute('aria-pressed', 'true');
  const n = countBy(SEED.author);
  await expect(op.locator('.commentFilterChipCount')).toHaveText(String(n));
  const heads = (await readCommentRows(page)).filter((r) => !r.cont);
  expect(heads.map((r) => r.pusher)).toEqual(Array(n).fill(SEED.author));
  await page.locator('#commentFilterBar [data-filter="all"]').click();
  await expect(page.locator('#commentFilterBar')).toHaveCount(0);
}

async function checkBlacklist(page, all) {
  await applyPrefs(page, { blacklist: HIDDEN });
  await expect.poll(async () => (await readCommentRows(page)).filter((r) => r.pusher === HIDDEN).length).toBe(0);
  expect((await readCommentRows(page)).map(label)).toEqual(all.filter((r) => r.pusher !== HIDDEN).map(label));
  await expect(page.locator('#mainContainer')).not.toContainText('戴夫');
  await applyPrefs(page, { blacklist: '' });
  await expect.poll(async () => (await readCommentRows(page)).length).toBe(all.length);
}

// 同一次登入裡換成手機版面，不必另外登入。在列表畫面換：列數會跟著變。
async function usePhone(page, height) {
  await page.setViewportSize({ width: 412, height });
  // 改視窗大小要等 0.5 秒才會真的改列數（App.onWindowResize），沒等到就開文章會讀到一半被改掉。
  await page.waitForFunction((h) => window.__app.view.innerBounds.height === h && !window.__app.resizeTimeout, height);
  await applyPrefs(page, { mobileLayout: 'on' });
  await waitScreenIdle(page);
  await expect(page.locator('body')).toHaveClass(/mobile-layout/);
}
async function useDesktop(page, size) {
  await applyPrefs(page, { mobileLayout: 'off' });
  await page.setViewportSize(size);
  await waitScreenIdle(page);
}

async function checkPhone(page, theme, i) {
  const want = paragraphTexts(theme);
  await usePhone(page, 839);
  await openFromTop(page);
  expect.soft(await readParagraphs(page), `${theme}：手機，每一段的字`).toEqual(want);
  expect.soft(await readFollowMarks(page), `${theme}：手機，同一個人連續幾則`).toEqual(followMarks(theme));
  if (i === 0) {
    await page.locator('#mainContainer [data-pusher-floor="2"]').first().evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await page.screenshot({ path: 'test-results/test-site-shots/comments-phone-same.jpg', type: 'jpeg', quality: 70 });
  }
  const long = SEED.comments.findIndex((c) => c.text.startsWith('上禮拜剛帶')) + 1;
  await page.locator(`#mainContainer [data-pusher-floor="${long}"]`).first().evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await page.screenshot({ path: `test-results/test-site-shots/comments-phone-${i + 1}.jpg`, type: 'jpeg', quality: 70 });
  await backToList(page);
  await usePhone(page, 440); // 矮一點，一頁列數少，按 End 時才真的還有沒讀到的頁
  await openFromEnd(page);
  expect.soft(await readParagraphs(page), `${theme}：手機，從文末讀進來`).toEqual(want);
  expect.soft(await readFollowMarks(page), `${theme}：手機，從文末讀進來，同一個人連續幾則`).toEqual(followMarks(theme));
  await backToList(page);
}

test('留言區：四種樣式都認得出每一則；從文末讀回來也一樣；只看原 PO、黑名單數得對；手機上長留言接回一段', async ({ page }) => {
  test.setTimeout(240000);
  const desktop = page.viewportSize();
  const logs = attachConsole(page);
  try {
    // 列表好讀關著：它的 Home 只動網頁自己的游標，PTT 的畫面不變，pressAndSettle 會等到逾時。
    await autoLoginBoot(page, { prefs: { enableEasyReadingList: false } });
    await gotoBoard(page, 'Test');
    await openFromTop(page);
    let theme = await themeSetting(page);
    await backToList(page);
    const seen = [];
    for (let i = 0; i < THEMES.length; i++) {
      seen.push(theme);
      const startedAt = Date.now();
      await openFromTop(page);
      await page.locator('#mainContainer [data-pusher-floor="7"]').first().scrollIntoViewIfNeeded();
      await shot(page, `comments-read-${i + 1}`);
      const rows = await readCommentRows(page);
      const want = expectedRows(theme);
      expect.soft(rows.map(label), `${theme}：誰、第幾樓、哪幾列是同一則`).toEqual(
        want.map((r) => `#${r.floor}${r.cont ? ' 續行' : ''} ${r.user}`),
      );
      const missing = want.filter((r, k) => !(rows[k] && rows[k].text.includes(r.text)));
      expect.soft(missing, `${theme}：每一列的字`).toEqual([]);
      await checkOnlyOp(page);
      await checkBlacklist(page, rows);

      await backToList(page);
      await checkPhone(page, theme, i);
      await useDesktop(page, desktop);
      await openFromEnd(page);
      expect.soft(lines(await readCommentRows(page)), `${theme}：從文末讀進來`).toEqual(lines(rows));

      // 最後一種再按一次就回到第一種：帳號上的設定留給後面的 spec 用。
      console.log(`${theme} ${Date.now() - startedAt}ms`);
      theme = await themeSetting(page, { next: true });
      await backToList(page);
      if (i === 1) await resetLiveRepeat(page); // 連看設定那一次共 17 次 ⇒ 前 9 次、後 8 次
    }
    expect([...seen].sort()).toEqual([...THEMES].sort());
    expect(theme).toBe(seen[0]);
  } catch (e) {
    await shot(page, 'comments-read-failed').catch(() => {});
    console.log(await page.evaluate(() => {
      const { buf, view, easyReading: er } = window.__app;
      return JSON.stringify({ rows: buf.rows, ps: buf.pageState, h: view.innerBounds.height, before: window.__before, now: view._articleInstanceId, started: er.startedEasyReading, end: er.easyReadingReachedPageEnd, wait: er._inFlightSig });
    }).catch(String));
    console.log(logs.slice(-40).join('\n'));
    throw e;
  }
});
