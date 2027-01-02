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

const { SiteUser } = require("../helpers/site_user");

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

  // 官方實況（文章裡按 v）：另一個人留言，這邊什麼鍵都不按就要看得到。借同一次登入，本身不只測改大小。
  // 後半接著守水球：放著沒按鍵（送過防閒置）也要馬上跳出來。
  await test.step("實況：別人的新留言自己出現；往上看不被拉走；防閒置、改大小之後照樣收得到，水球也是", async () => {
    const live = () =>
      page.evaluate(() => {
        const { view } = window.__app;
        const el = view.mainDisplay;
        return {
          live: view.isLiveReading(),
          top: el.scrollTop,
          end: el.scrollTop + el.clientHeight >= el.scrollHeight - view.chh,
        };
      });
    const seen = (text) =>
      expect(
        page.locator('#mainContainer [type="bbsrow"]').filter({ hasText: text }),
      ).toHaveCount(1, { timeout: 10000 });

    const bob = await SiteUser.login("e2ebob", process.env.PTT_PASS);
    try {
      await bob.openBoardLast("Test");
      await pressAndSettle(page, "End");
      await page.keyboard.press("Enter");
      await readWhole(page);
      await page.keyboard.press("v");
      await expect.poll(live, { timeout: 10000 }).toMatchObject({ live: true, end: true });

      bob.burst(Array.from({ length: 9 }, (_, i) => `live talk ${i + 1}.`));
      await seen("live talk 9.");
      await expect.poll(live).toMatchObject({ live: true, end: true });

      await page.keyboard.press("PageUp");
      await expect.poll(live).toMatchObject({ end: false });
      const up = await live();
      await bob.say("while reading above");
      await seen("while reading above");
      expect(await live()).toEqual(up);
      await page.keyboard.press("End");
      await expect.poll(live).toMatchObject({ end: true });

      // PTT 收到整包都是 telnet 指令之後，要再等到一個按鍵才會動（live_mode.liveNudgeKey）。
      await page.evaluate(() => window.__app._sendLineProbe(30000));
      await bob.say("after keep alive");
      await seen("after keep alive");

      await resize(TALL);
      await bob.say("after resize");
      await seen("after resize");
      await seen("live talk 1.");
      await expect.poll(live).toMatchObject({ live: true, end: true });

      await backToList();
      await expect.poll(() => page.evaluate(() => window.__app.buf.pageState)).toBe(2);

      // PTT 收到防閒置之後要等到一個按鍵才會動（server_wake.js）。第二則丟來時第一則還蓋在底列，走的是另一個鍵。
      await waitScreenIdle(page);
      for (const text of ["first ball", "another one"]) {
        await page.evaluate(() => window.__app._sendLineProbe(30000));
        await bob.throwWaterball("e2ealice", text);
        await expect
          .poll(() => page.evaluate(() => window.__app.buf.getRowText(window.__app.buf.rows - 1, 0, 80)), { timeout: 5000 })
          .toContain("★e2ebob " + text);
      }
      // 同一個人再丟、上一則還在底列：PTT 只送有變的那幾個字，收件匣要收到整則。
      await bob.throwWaterball("e2ealice", "another two");
      await expect
        .poll(() => page.evaluate(() => window.__app.messageInbox.state.items.slice(0, 3).map((i) => i.from + " " + i.text)), { timeout: 5000 })
        .toEqual(["e2ebob another two", "e2ebob another one", "e2ebob first ball"]);
    } finally {
      bob.close();
    }
  });
});
