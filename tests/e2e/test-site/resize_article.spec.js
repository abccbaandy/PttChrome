// 讀文章時轉手機／改視窗高度（列數會變）：好讀照樣是完整的一篇，不掉回原生畫面。
// PTT 收到新大小只照抄舊畫面、等下一個鍵才重畫（docs/easy-reading.md「讀文章時改列數」），
// 這件事只有真的伺服器做得出來 ⇒ 守在測試站；各種時機的內容比對在 easy_reading_term_resize.test.js。
const { test, expect } = require("@playwright/test");
const {
  autoLoginBoot,
  applyPrefs,
  gotoBoard,
  pressAndSettle,
  waitScreenIdle,
} = require("../helpers/ptt");

const TALL = 839;
const SHORT = 440;

const waitRows = (page, height) =>
  page.waitForFunction(
    (h) =>
      window.__app.view.innerBounds.height === h && !window.__app.resizeTimeout,
    height,
  );

// 好讀讀完、線路上沒有還沒回來的鍵，回傳整篇的字（去掉空白列）。
async function readWhole(page) {
  await page.waitForFunction(
    () => {
      const { easyReading: er, buf } = window.__app;
      return (
        er._enabled &&
        er.easyReadingReachedPageEnd &&
        !er._reverse &&
        er._inFlightSig == null &&
        !buf.easyReadingHealInFlight &&
        buf.pageState === 3 &&
        buf.pageLines.length > 0
      );
    },
    null,
    { timeout: 15000 },
  );
  return page.evaluate(() => {
    const { buf } = window.__app;
    return buf.pageLines
      .map((_, r, all) => buf.getRowText(r, 0, buf.cols, all).trimEnd())
      .filter(Boolean);
  });
}

test("讀文章時改視窗高度：讀完、讀到一半、正在開，都還是完整的一篇", async ({
  page,
}) => {
  test.setTimeout(180000);
  await autoLoginBoot(page, { prefs: { enableEasyReadingList: false } });
  await gotoBoard(page, "Test");
  await page.setViewportSize({ width: 412, height: TALL });
  await waitRows(page, TALL);
  await applyPrefs(page, { mobileLayout: "on" });
  await waitScreenIdle(page);
  const toArticle = async () => {
    await pressAndSettle(page, "Home");
    await pressAndSettle(page, "ArrowDown");
  };
  const rows = () => page.evaluate(() => window.__app.buf.rows);
  const resize = async (height) => {
    const before = await rows();
    await page.setViewportSize({ width: 412, height });
    await waitRows(page, height);
    expect(await rows()).not.toBe(before);
  };
  const backToList = () => pressAndSettle(page, "ArrowLeft");

  await toArticle();
  await page.keyboard.press("Enter");
  const whole = await readWhole(page);
  expect(whole[0]).toContain("作者");

  await test.step("讀完之後變矮、再變高", async () => {
    await resize(SHORT);
    expect(await readWhole(page)).toEqual(whole);
    await resize(TALL);
    expect(await readWhole(page)).toEqual(whole);
    await backToList();
  });

  // 還在讀就改 ⇒ 先讀完才真的改列數（PTT 變矮後到不了最後幾行）。
  await test.step("讀到一半變矮", async () => {
    await toArticle();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => window.__app.buf.pageLines.length > 0);
    await resize(SHORT);
    expect(await readWhole(page)).toEqual(whole);
    await backToList();
  });

  // 伺服器回的資料先扣住，改完大小才放行 ⇒ 第一頁一定是照舊大小畫的。
  await test.step("正在開的時候變高", async () => {
    await toArticle();
    await page.evaluate(() => {
      const app = window.__app;
      const held = [];
      const own = Object.getOwnPropertyDescriptor(app, "onData");
      const real = app.onData;
      app.onData = (d) => held.push(d);
      window.__release = () => {
        if (own) Object.defineProperty(app, "onData", own);
        else delete app.onData;
        held.forEach((d) => real.call(app, d));
        return held.length;
      };
    });
    await page.keyboard.press("Enter");
    await resize(TALL);
    expect(await page.evaluate(() => window.__release())).toBeGreaterThan(0);
    expect(await readWhole(page)).toEqual(whole);
    await backToList();
  });

  await test.step("改完馬上按 End", async () => {
    await toArticle();
    await page.keyboard.press("Enter");
    await readWhole(page);
    await resize(SHORT);
    await page.keyboard.press("End");
    expect(await readWhole(page)).toEqual(whole);
    await backToList();
  });

  // 列表：PTT 也是等下一個鍵才照新大小重畫，由 resize_repaint.js 請它重畫（docs/terminal-size.md §3）。
  await test.step("停在文章列表變高、變矮、馬上再變高：底列都在、還是列表", async () => {
    const onList = () =>
      expect
        .poll(
          () =>
            page.evaluate(() => {
              const b = window.__app.buf;
              return b.pageState + b.getRowText(b.rows - 1, 0, 11);
            }),
          { timeout: 10000 },
        )
        .toContain("2 文章列表");
    await onList();
    await resize(TALL);
    await onList();
    await resize(SHORT);
    await onList();
    await resize(TALL);
    await resize(SHORT);
    await onList();
  });
});
