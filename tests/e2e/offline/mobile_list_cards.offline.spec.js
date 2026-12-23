// 手機版面 Phase 4（docs/mobile.md「Phase 4」）：列表好讀的 body 列畫成卡片。
// 只在 offline-mobile project 跑（Pixel 7、DPR 2.625、視窗高 390 ⇒ 24 列）。
//
// 捲動數學的前提是「每筆等高」（list_scroll.js）：卡片一筆＝LIST_CARD_ROWS × chh。
// 這裡的 chh 是小數（(390-10)/24 對齊裝置像素 ＝ 15.619…），卡片高也是小數 ⇒
// 「非整數 DPR 下 scrollTop 量化少算一列」（手機 PgUp 卡住，SCROLL_QUANT_EPS）在卡片
// 模式下同樣由這支守（easy-reading-list 那支是 80 欄格線的斷言，只在桌機跑）。
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const { loadCassette, bootOffline, replayListCassette } = require('../helpers/replay');
const { waitScrollStable, waitRectStable, waitDialogSettled, OVERRIDING_SEL } = require('../helpers/layout');
const { touchDrag } = require('../helpers/real_input');
const { startCapture, takeCapture } = require('../helpers/capture');

const nav = loadCassette('cchat-list-nav');

// 兩行內容＋卡片間距（mobile_layout.LIST_CARD_ROWS）。
const CARD_ROWS = 3;

const state = (page) =>
  page.evaluate(() => {
    const app = window.__app;
    const ls = app.listSession;
    const v = document.querySelector('#mainContainer .listBodyView');
    return {
      state: ls.state,
      renderMode: app.buf.listRenderMode,
      listLen: (app.buf.listLines || []).length,
      queueIdle: app.commandQueue.idle,
      listCards: app.view.listCards,
      chh: app.view.chh,
      rows: app.buf.rows,
      topNum: ls._topNum,
      selectedNum: ls._selectedNum,
      scrollTop: v ? v.scrollTop : -1,
      viewportPx: v ? v.clientHeight : -1,
    };
  });

async function waitState(page, pred, timeout = 20000) {
  let last = null;
  await expect
    .poll(async () => {
      last = await state(page);
      return pred(last);
    }, { timeout })
    .toBe(true)
    .catch(() => {
      throw new Error('waitState 逾時：' + JSON.stringify(last));
    });
  return last;
}

async function engage(page) {
  await bootOffline(page, ptt);
  const before = await page.evaluate(() => ({ chh: window.__app.view.chh, rows: window.__app.buf.rows }));
  await replayListCassette(page, nav);
  await page.waitForFunction(() => window.__app.buf.pageState === 2);
  await ptt.applyPrefs(page, {
    enableEasyReadingList: true,
    easyReadingListPrefetchCount: 200,
    useMouseBrowsing: true,
    mouseLeftClick: true,
  });
  await waitState(page, (x) => x.state === 'active' && x.listLen > 50 && x.queueIdle && x.listCards);
  return before;
}

test.describe('手機 Phase 4：列表卡片（離線重放）', () => {
  test.skip(!nav, '缺 cchat-list-nav cassette');

  test('進板：body 變卡片、正常字級、寬＝視窗寬、卡片固定高、列數不變', async ({ page }) => {
    test.setTimeout(90000);
    const before = await engage(page);
    const g = await page.evaluate(() => {
      const main = document.querySelector('.main');
      const cards = Array.from(document.querySelectorAll('#mainContainer .listBodyView > .listCard'));
      const hs = cards.slice(0, 12).map((c) => c.getBoundingClientRect().height);
      return {
        cls: main.classList.contains('mobileListCards'),
        mainWidth: main.getBoundingClientRect().width,
        innerWidth: window.innerWidth,
        docScrollWidth: document.documentElement.scrollWidth,
        cards: cards.length,
        heights: hs,
        // header／footer 不是卡片（容器直系子層），而且收起（看板名在 App Bar）
        outerCards: document.querySelectorAll('#mainContainer > .listCard').length,
        chromeRows: Array.from(document.querySelectorAll('#mainContainer > [type="bbsrow"]')).map((n) => ({
          collapsed: n.classList.contains('mobileCollapsedRow'),
          h: n.getBoundingClientRect().height,
        })),
        viewTop: document.querySelector('#mainContainer .listBodyView').getBoundingClientRect().top,
        mainTop: main.getBoundingClientRect().top,
        appBarTitle: document.querySelector('#mobileAppBar [data-key="__title"]').textContent,
        // 看板名的真相：server 畫面 row 0 的《板名》（list_session.parseBoardName 同規則）。
        boardName: (/《([^《》]+)》/.exec(window.__app.buf.getRowText(0, 0, 80)) || [])[1] || null,
        firstTitle: cards[0] && cards[0].querySelector('.listCardTitle').textContent,
      };
    });
    const s = await state(page);
    expect(g.cls).toBe(true);
    expect(s.chh).toBeGreaterThan(before.chh);
    expect(s.rows).toBe(before.rows);
    expect(Math.abs(g.mainWidth - g.innerWidth)).toBeLessThanOrEqual(1);
    expect(g.docScrollWidth).toBeLessThanOrEqual(g.innerWidth);
    expect(g.cards).toBeGreaterThan(20);
    expect(g.outerCards).toBe(0);
    expect(g.firstTitle.trim().length).toBeGreaterThan(0);
    for (const h of g.heights) expect(Math.abs(h - CARD_ROWS * s.chh)).toBeLessThan(0.1);
    // header 三列＋footer 一列收起（不佔高度），視口從 .main 頂端起、吃下整個 rows 列
    // （mobile_layout.listViewportGeometry）。
    expect(g.chromeRows).toHaveLength(4);
    for (const r of g.chromeRows) {
      expect(r.collapsed).toBe(true);
      expect(r.h).toBe(0);
    }
    expect(Math.abs(g.viewTop - g.mainTop)).toBeLessThan(1);
    expect(Math.abs(s.viewportPx - s.rows * s.chh)).toBeLessThan(1);
    expect(g.boardName).toBeTruthy();
    expect(g.appBarTitle).toBe(g.boardName);
  });

  // 收起的表頭三列上的人氣與看板中文標題補在 App Bar 副標（mobile_app_bar.js#listSubtitle）：
  // 單行、不溢出 360px，App Bar 高度與列表上緣不變。
  test('App Bar 副標＝人氣＋看板中文標題：360px 單行、App Bar 不變高', async ({ page }) => {
    test.setTimeout(90000);
    await page.setViewportSize({ width: 360, height: page.viewportSize().height });
    await engage(page);
    await expect(page.locator('#mobileAppBar [data-key="__subtitle"]')).toHaveText(
      /^人氣 \d+ · \[希洽\] 8\/11 寶鐘瑪琳7周年3DLive$/
    );
    await waitRectStable(page, '#mobileAppBar');
    const g = await page.evaluate(() => {
      const rect = (sel) => document.querySelector(sel).getBoundingClientRect();
      const sub = document.querySelector('#mobileAppBar [data-key="__subtitle"]');
      const cs = getComputedStyle(sub);
      const bar = rect('#mobileAppBar');
      return {
        innerWidth: window.innerWidth,
        docScrollWidth: document.documentElement.scrollWidth,
        barHeight: bar.height,
        barBottom: bar.bottom,
        subRight: sub.getBoundingClientRect().right,
        subBottom: sub.getBoundingClientRect().bottom,
        subHeight: sub.getBoundingClientRect().height,
        lineHeight: parseFloat(cs.lineHeight),
        titleTop: rect('#mobileAppBar [data-key="__title"]').top,
        barTop: bar.top,
        viewTop: rect('#mainContainer .listBodyView').top,
      };
    });
    expect(g.innerWidth).toBe(360);
    expect(g.docScrollWidth).toBeLessThanOrEqual(g.innerWidth);
    expect(g.subRight).toBeLessThanOrEqual(g.innerWidth);
    expect(Math.abs(g.subHeight - g.lineHeight)).toBeLessThan(0.5);
    expect(g.barHeight).toBe(48);
    expect(g.titleTop).toBeGreaterThanOrEqual(g.barTop);
    expect(g.subBottom).toBeLessThanOrEqual(g.barBottom);
    expect(g.viewTop).toBeGreaterThanOrEqual(g.barBottom - 0.5);
  });

  test('游標所在的卡片整張換底色＋左側色條，文字不發光；`>` 照留、高度不變', async ({ page }) => {
    test.setTimeout(90000);
    await engage(page);
    const m = await page.evaluate(() => {
      const cards = Array.from(document.querySelectorAll('#mainContainer .listBodyView > .listCard'));
      const isCur = (c) => (c.querySelector('.listCardCursor') || {}).textContent === '>';
      const look = (c) => {
        const cs = getComputedStyle(c.querySelector('.listCardBody'));
        return { bg: cs.backgroundColor, shadow: cs.textShadow, box: cs.boxShadow, h: c.getBoundingClientRect().height };
      };
      const cur = cards.filter(isCur);
      return { n: cur.length, cur: cur[0] && look(cur[0]), others: cards.filter((c) => !isCur(c)).slice(0, 10).map(look) };
    });
    expect(m.n).toBe(1);
    expect(m.cur.bg).toBe('rgb(28, 35, 51)');
    expect(m.cur.shadow).toBe('none');
    expect(m.cur.box).toContain('3px 0px 0px 0px inset');
    expect(m.others.length).toBeGreaterThan(0);
    for (const o of m.others) {
      expect(o.bg).toBe('rgba(0, 0, 0, 0)');
      expect(Math.abs(o.h - m.cur.h)).toBeLessThan(0.1);
    }
  });

  test('PgUp／PgDn 一次翻一屏卡片（floor(rows/CARD_ROWS) 筆），小數卡片高下不被量化吃掉一筆', async ({ page }) => {
    test.setTimeout(90000);
    await engage(page);
    const s0 = await state(page);
    // 卡片模式視口＝整個 rows 列（header／footer 收起）。
    const PAGE = Math.floor(s0.rows / CARD_ROWS);
    const cardH = CARD_ROWS * s0.chh;
    const topPos = () =>
      page.evaluate((h) => {
        const v = document.querySelector('#mainContainer .listBodyView');
        return Math.floor((v.scrollTop + 0.5) / h);
      }, cardH);
    await page.locator('#t').focus();
    const p0 = await topPos();
    expect(p0).toBeGreaterThanOrEqual(2 * PAGE);
    for (let i = 1; i <= 2; ++i) {
      await page.keyboard.press('PageUp');
      await waitScrollStable(page, '#mainContainer .listBodyView');
      expect(await topPos()).toBe(p0 - i * PAGE);
    }
    await page.keyboard.press('PageDown');
    await waitScrollStable(page, '#mainContainer .listBodyView');
    expect(await topPos()).toBe(p0 - PAGE);
  });

  // 閱讀紀錄（docs/reading-record.md）的列表量測在卡片模式下也要對：一筆＝CARD_ROWS 列、
  // chh 是小數。量到的頂端那一筆必須就是視口最上面那張卡片（還原要靠它，記錯就回錯地方）。
  test('閱讀紀錄：卡片模式量到的視野頂端＝視口最上面那張卡片', async ({ page }) => {
    test.setTimeout(90000);
    await engage(page);
    await page.locator('#t').focus();
    await page.keyboard.press('PageUp');
    await waitScrollStable(page, '#mainContainer .listBodyView');
    const got = await page.evaluate(() => {
      const app = window.__app;
      const ls = app.listSession;
      const v = document.querySelector('#mainContainer .listBodyView');
      const vr = v.getBoundingClientRect();
      const header = ls.headerRows();
      const seq = ls._sequence();
      // 視口頂端所在的那張卡片（下緣超過視口頂端的第一張）。
      const card = Array.from(v.querySelectorAll(':scope > .listCard')).find(
        (c) => c.getBoundingClientRect().bottom > vr.top + 0.5
      );
      const idx = Number(card.getAttribute('srow')) - header;
      return {
        domTop: app.buf.listLineNums[seq[idx]],
        record: app.readingRecord.current().list,
      };
    });
    expect(got.record).toMatchObject({ kind: 'list', mode: 'plain', topNum: got.domTop });
  });

  test('tap 卡片任何位置（含左緣）＝開那一筆，不是退出', async ({ page }) => {
    test.setTimeout(90000);
    await engage(page);
    const target = await page.evaluate(() => {
      const v = document.querySelector('#mainContainer .listBodyView');
      const vr = v.getBoundingClientRect();
      const cards = Array.from(v.querySelectorAll(':scope > .listCard'));
      const seq = window.__app.listSession._sequence();
      const header = window.__app.listSession.headerRows();
      // 視口內、不是游標所在、而且有序號的一張
      for (const c of cards) {
        const r = c.getBoundingClientRect();
        if (r.top < vr.top + 2 || r.bottom > vr.bottom - 2) continue;
        const idx = Number(c.getAttribute('srow')) - header;
        const num = window.__app.buf.listLineNums[seq[idx]];
        if (num == null || num === window.__app.listSession._selectedNum) continue;
        return { x: r.left + 3, y: r.top + r.height * 0.75, num };
      }
      return null;
    });
    expect(target).not.toBeNull();
    const sentBefore = await page.evaluate(() => window.__replay.sent.length);
    await page.touchscreen.tap(target.x, target.y);
    await expect.poll(async () => (await state(page)).selectedNum).toBe(target.num);
    // 左緣不是退出帶：沒有送左方向鍵
    const sent = await page.evaluate((n) => window.__replay.sent.slice(n).join(''), sentBefore);
    expect(sent).not.toContain('\x1b[D');
  });

  // P45：手指一放開，那張卡片就是「開啟中」（底色＋小轉圈），不必等 PTT 回文章畫面；
  // 交易結束（這卷沒錄開文的回應 ⇒ 由 watchdog 收成原生）就收掉，不留在任何卡片上。
  test('tap 卡片 ⇒ 那張卡片馬上標「開啟中」；交易結束就收掉', async ({ page }) => {
    test.setTimeout(90000);
    await engage(page);
    const target = await page.evaluate(() => {
      const v = document.querySelector('#mainContainer .listBodyView');
      const vr = v.getBoundingClientRect();
      for (const c of v.querySelectorAll(':scope > .listCard')) {
        const r = c.getBoundingClientRect();
        if (r.top < vr.top + 2 || r.bottom > vr.bottom - 2) continue;
        if (c.querySelector('.listCardCursor').textContent.trim()) continue; // 不是游標那張
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, srow: c.getAttribute('srow') };
      }
      return null;
    });
    expect(target).not.toBeNull();
    const sentBefore = await page.evaluate(() => window.__replay.sent.length);
    await page.touchscreen.tap(target.x, target.y);
    const opening = page.locator('#mainContainer .listCardBody.listCardOpening');
    await expect(opening).toHaveCount(1);
    await expect(opening).toHaveAttribute('data-row', target.srow);
    // 只有開文交易自己的序號跳轉，回饋本身一個 byte 都不送（沒有方向鍵、沒有別的指令）
    const sent = await page.evaluate((n) => window.__replay.sent.slice(n).join(''), sentBefore);
    expect(sent).toMatch(/^[\d\s]+$/);
    await waitState(page, (x) => x.renderMode !== 'frozen', 30000);
    await expect(opening).toHaveCount(0);
  });

  // P47：列表在凍結交易中 tap 卡片 ⇒ 記著、交易結束再開；排隊期間**被點的那張**就標「開啟中」
  // （凍結時游標不在那張上，P45 原本只標游標那張）。按了別的鍵作廢 ⇒ 標記收掉、一個 byte 都不送。
  test('凍結中 tap 卡片 ⇒ 被點的那張標「開啟中」；按鍵作廢就收掉', async ({ page }) => {
    test.setTimeout(90000);
    await engage(page);
    const target = await page.evaluate(() => {
      const v = document.querySelector('#mainContainer .listBodyView');
      const vr = v.getBoundingClientRect();
      for (const c of v.querySelectorAll(':scope > .listCard')) {
        const r = c.getBoundingClientRect();
        if (r.top < vr.top + 2 || r.bottom > vr.bottom - 2) continue;
        if (c.querySelector('.listCardCursor').textContent.trim()) continue; // 不是游標那張
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, srow: c.getAttribute('srow') };
      }
      return null;
    });
    expect(target).not.toBeNull();
    await page.evaluate(() => {
      const ls = window.__app.listSession;
      ls.state = 'functionMode';
      ls._freezeForTransaction();
    });
    const sentBefore = await page.evaluate(() => window.__replay.sent.length);
    await page.touchscreen.tap(target.x, target.y);
    expect(await page.evaluate(() => window.__app.listSession._pendingClick)).not.toBeNull();
    const opening = page.locator('#mainContainer .listCardBody.listCardOpening');
    await expect(opening).toHaveCount(1);
    await expect(opening).toHaveAttribute('data-row', target.srow);
    await page.keyboard.press('ArrowDown'); // 凍結中被吞掉，但算「使用者按了別的鍵」
    expect(await page.evaluate(() => window.__app.listSession._pendingClick)).toBeNull();
    await expect(opening).toHaveCount(0);
    expect(await page.evaluate(() => window.__replay.sent.length)).toBe(sentBefore);
    await page.evaluate(() => {
      const ls = window.__app.listSession;
      ls.state = 'active';
      ls._resumeBuffer(null);
    });
  });

  // P48：tap 卡片上的「+N」徽章＝開這一篇（同一條開文交易），並記下「開文後跳到新推文」；
  // tap 卡片其他地方照舊只開文。徽章的比對規則守在 unit（list_new_push.test.js），這裡把
  // listBadge 換成只認目標那一篇，專心驗真 tap 的命中與開文。
  test('tap 卡片上的 +N 徽章 ⇒ 開那一篇，並記下開文後跳到新推文', async ({ page }) => {
    test.setTimeout(90000);
    await engage(page);
    const target = await page.evaluate(() => {
      const v = document.querySelector('#mainContainer .listBodyView');
      const vr = v.getBoundingClientRect();
      const seq = window.__app.listSession._sequence();
      const header = window.__app.listSession.headerRows();
      for (const c of v.querySelectorAll(':scope > .listCard')) {
        const r = c.getBoundingClientRect();
        if (r.top < vr.top + 2 || r.bottom > vr.bottom - 2) continue;
        if (c.querySelector('.listCardCursor').textContent.trim()) continue; // 不是游標那張
        const num = window.__app.buf.listLineNums[seq[Number(c.getAttribute('srow')) - header]];
        if (num == null) continue;
        return { num, srow: c.getAttribute('srow') };
      }
      return null;
    });
    expect(target).not.toBeNull();
    await page.evaluate((num) => {
      const app = window.__app;
      app.newComments.listBadge = () => ({
        key: 'p48-e2e',
        fn: (text) => (parseInt(String(text).slice(0, 7), 10) === num ? 3 : null),
      });
      app.listSession._forceRedraw();
    }, target.num);
    const badge = page.locator(`#mainContainer .listCard[srow="${target.srow}"] .listNewPush`);
    await expect(badge).toHaveCount(1);
    const box = await waitRectStable(page, `#mainContainer .listCard[srow="${target.srow}"] .listNewPush`);
    expect(await page.evaluate(() => window.__app.newComments._jump)).toBeFalsy();
    const sentBefore = await page.evaluate(() => window.__replay.sent.length);
    await page.touchscreen.tap(box.left + box.width / 2, box.top + box.height / 2);
    await expect.poll(async () => (await state(page)).selectedNum).toBe(target.num);
    expect(await page.evaluate(() => window.__app.newComments._jump)).toMatchObject({ bound: false });
    // 開文只有序號跳轉；徽章本身一個 byte 都不多送
    const sent = await page.evaluate((n) => window.__replay.sent.slice(n).join(''), sentBefore);
    expect(sent).toMatch(/^[\d\s]+$/);
  });

  // 回歸（手機點文章偶爾不進去）：卡片上下的間距（.listCard 的 padding-block，本體之外）
  // 也是那張卡片。一張 3em 的卡片有 0.6em 是間距，舊版只認本體 ⇒ 每五下 tap 就有一下落在
  // 間距：底色移過去、文章沒開（debug 錄製留痕 listTap outcome 'not-card'、target 'listCard'）。
  // 斷言：tap 間距第一下就走了開文交易（跳號腿 `<num>\r`）。上下兩側各測一次（列號換算的
  // 邊界：上間距 → 同一張，不是上一張；下間距 → 同一張，不是下一張）。
  for (const side of ['top', 'bottom']) {
    test(`tap 卡片${side === 'top' ? '上' : '下'}方間距 ⇒ 第一下就開那一筆`, async ({ page }) => {
      test.setTimeout(90000);
      await engage(page);
      const target = await page.evaluate(() => {
        const v = document.querySelector('#mainContainer .listBodyView');
        const vr = v.getBoundingClientRect();
        const cards = Array.from(v.querySelectorAll(':scope > .listCard'));
        const seq = window.__app.listSession._sequence();
        const header = window.__app.listSession.headerRows();
        for (const c of cards) {
          const r = c.getBoundingClientRect();
          if (r.top < vr.top + 2 || r.bottom > vr.bottom - 2) continue;
          const idx = Number(c.getAttribute('srow')) - header;
          const num = window.__app.buf.listLineNums[seq[idx]];
          if (num == null || num === window.__app.listSession._selectedNum) continue;
          c.setAttribute('data-e2e-gap-card', '1');
          return { num };
        }
        return null;
      });
      expect(target).not.toBeNull();
      await waitRectStable(page, '[data-e2e-gap-card]');
      Object.assign(
        target,
        await page.evaluate((side) => {
          const c = document.querySelector('[data-e2e-gap-card]');
          const r = c.getBoundingClientRect();
          const b = c.querySelector('.listCardBody').getBoundingClientRect();
          return {
            x: r.left + r.width / 2,
            gapY: side === 'top' ? (r.top + b.top) / 2 : (b.bottom + r.bottom) / 2,
            gapPx: side === 'top' ? b.top - r.top : r.bottom - b.bottom,
          };
        }, side)
      );
      expect(target.gapPx).toBeGreaterThan(1);
      // 點下去的那一刻確實是卡片外框、不是本體，也不是會搶點擊的連結類元素
      const hit = await page.evaluate(
        ({ x, y, sel }) => {
          const el = document.elementFromPoint(x, y);
          return (
            !!el && !!el.closest('[data-e2e-gap-card]') && !el.closest('.listCardBody') && !el.closest(sel)
          );
        },
        { x: target.x, y: target.gapY, sel: OVERRIDING_SEL }
      );
      expect(hit).toBe(true);
      const sentBefore = await page.evaluate(() => window.__replay.sent.length);
      await page.touchscreen.tap(target.x, target.gapY);
      await expect.poll(async () => (await state(page)).selectedNum).toBe(target.num);
      await expect
        .poll(() => page.evaluate((n) => window.__replay.sent.slice(n).join(''), sentBefore))
        .toContain(String(target.num) + '\r');
    });
  }

  // 回歸：tap 卡片偶爾不開文、但游標底色已經移到那一張，再點一次才開。
  // 成因：觸控 tap 的相容事件是 mousemove → mousedown → mouseup → click，Chromium 的
  // click 只發給「mousedown／mouseup 期間還在 DOM 上」的節點（gesture_manager.cc：
  // 兩者的共同祖先）。mousemove 沒移動 hover 時（畫面上有選取 ⇒ App.mouse_move 不追
  // hover），mouseup 才把底色搬過去；卡片的底色若走重畫，手指下那張卡片被換掉 ⇒ click
  // 整個不發。選取是用 API 放的前置狀態（測的輸入是那一下真 tap，不是選字手勢）。
  // 斷言：第一下 tap 就走了開文交易（跳號腿 `<num>\r`），不只是選取移過去。
  async function tapCardWithSelection(page) {
    const target = await page.evaluate(() => {
      const v = document.querySelector('#mainContainer .listBodyView');
      const vr = v.getBoundingClientRect();
      const cards = Array.from(v.querySelectorAll(':scope > .listCard'));
      const seq = window.__app.listSession._sequence();
      const header = window.__app.listSession.headerRows();
      const ok = [];
      for (const c of cards) {
        const r = c.getBoundingClientRect();
        if (r.top < vr.top + 2 || r.bottom > vr.bottom - 2) continue;
        const idx = Number(c.getAttribute('srow')) - header;
        const num = window.__app.buf.listLineNums[seq[idx]];
        if (num == null || num === window.__app.listSession._selectedNum) continue;
        ok.push({ c, num });
      }
      if (ok.length < 2) return null;
      ok[0].c.setAttribute('data-e2e-tap-card', '1');
      ok[1].c.setAttribute('data-e2e-select-card', '1');
      return { num: ok[0].num };
    });
    expect(target).not.toBeNull();
    await waitRectStable(page, '[data-e2e-tap-card]');
    Object.assign(
      target,
      await page.evaluate(() => {
        const b = document.querySelector('[data-e2e-tap-card] .listCardBody').getBoundingClientRect();
        return { x: b.left + b.width / 2, y: (b.top + b.bottom) / 2 };
      })
    );
    await page.evaluate(() => {
      getSelection().selectAllChildren(document.querySelector('[data-e2e-select-card] .listCardMain'));
    });
    expect(await page.evaluate(() => getSelection().isCollapsed)).toBe(false);
    const sentBefore = await page.evaluate(() => window.__replay.sent.length);
    await page.touchscreen.tap(target.x, target.y);
    await expect.poll(async () => (await state(page)).selectedNum).toBe(target.num);
    await expect
      .poll(() => page.evaluate((n) => window.__replay.sent.slice(n).join(''), sentBefore))
      .toContain(String(target.num) + '\r');
  }

  test('畫面上有選取時 tap 卡片：第一下就開那一筆（底色移動不換掉手指下的卡片）', async ({ page }) => {
    test.setTimeout(90000);
    await engage(page);
    await tapCardWithSelection(page);
  });

  // 同上，但畫面原本**沒有任何底色**（鍵盤游標底色關掉、手指還沒點過）：mouseup 那一下
  // 是底色「從無到有」。舊版只有 col 不變才走快路徑，從無到有（NO_HIGHLIGHT 的 col 是 0）
  // 照樣重畫 ⇒ 底色移到那張卡片、文章沒開，再點一次才開（使用者 2026-10-20 回報）。
  test('畫面沒有底色＋有選取時 tap 卡片：第一下就開那一筆', async ({ page }) => {
    test.setTimeout(90000);
    await engage(page);
    await ptt.applyPrefs(page, { keyboardCursorHighlight: false });
    await expect
      .poll(() =>
        page.evaluate(() => {
          const h = window.__app.view.componentScreen.highlight;
          return h.row >= 0 && !!h.cls;
        })
      )
      .toBe(false);
    await tapCardWithSelection(page);
  });

  // 回歸：手指第一下落在卡片間距（沒開，但底色已經跟著移到那張），馬上再點卡片本體
  // ⇒ Chromium 把第二下算成雙擊（mousedown detail=2，判定窗內、距離在 slop 內），預設動作
  // 是選字 ⇒ App.mouse_click 看到選取就不處理（'selection'）、還順手把那個字複製進剪貼簿。
  // 第二下才開不了、第三下才開，就是「點了沒進去、再點一次才進去」。
  // 斷言：觸控的第二下照樣開那一筆、沒有選到字。
  test('觸控連點（第二下落在雙擊判定窗內）tap 卡片本體：照樣開那一筆、不選字', async ({ page }) => {
    test.setTimeout(90000);
    await engage(page);
    const target = await page.evaluate(() => {
      const v = document.querySelector('#mainContainer .listBodyView');
      const vr = v.getBoundingClientRect();
      const seq = window.__app.listSession._sequence();
      const header = window.__app.listSession.headerRows();
      for (const c of v.querySelectorAll(':scope > .listCard')) {
        const r = c.getBoundingClientRect();
        if (r.top < vr.top + 2 || r.bottom > vr.bottom - 2) continue;
        const num = window.__app.buf.listLineNums[seq[Number(c.getAttribute('srow')) - header]];
        if (num == null || num === window.__app.listSession._selectedNum) continue;
        c.setAttribute('data-e2e-dbl-card', '1');
        return { num };
      }
      return null;
    });
    expect(target).not.toBeNull();
    Object.assign(target, await waitRectStable(page, '[data-e2e-dbl-card]'));
    Object.assign(
      target,
      await page.evaluate(() => {
        const b = document.querySelector('[data-e2e-dbl-card] .listCardBody').getBoundingClientRect();
        return { x: b.left + b.width / 2, bodyY: (b.top + b.bottom) / 2 };
      })
    );
    const gapY = target.top + target.height - 1;
    const gapHit = await page.evaluate(
      ({ x, y }) => {
        const el = document.elementFromPoint(x, y);
        return !!el && !!el.closest('[data-e2e-dbl-card]') && !el.closest('.listCardBody');
      },
      { x: target.x, y: gapY }
    );
    expect(gapHit).toBe(true);
    await page.evaluate(() => {
      window.__e2eDblDetail = [];
      window.__e2eDblClickSel = [];
      document.addEventListener('mousedown', (e) => window.__e2eDblDetail.push(e.detail), true);
      // 選取要在 click 當下量（之後 setInputAreaFocus 的計時器會把它清掉）。
      document.addEventListener('click', () => window.__e2eDblClickSel.push(String(document.getSelection())), true);
    });
    const sentBefore = await page.evaluate(() => window.__replay.sent.length);
    // 第一下落在間距（同一張卡片，已經開文）、第二下補點本體：第二下在雙擊判定窗內。
    await page.touchscreen.tap(target.x, gapY);
    await page.touchscreen.tap(target.x, target.bodyY);
    // 前提：第二下真的被瀏覽器算成雙擊（不是的話這條測不到東西）。
    expect(await page.evaluate(() => window.__e2eDblDetail)).toEqual([1, 2]);
    expect(await page.evaluate(() => window.__e2eDblClickSel)).toEqual(['', '']);
    await expect
      .poll(() => page.evaluate((n) => window.__replay.sent.slice(n).join(''), sentBefore))
      .toContain(String(target.num) + '\r');
  });

  // 整張卡片＝同一組點選目標：長按任一段都同時給作者與標題（作者只是第二行一小段字，
  // 依落點分段的舊做法手指按不中，選項就都不出現）。
  // App Bar 點標題捲回頂端（app_bar_scroll_top.js）：列表走 screen.scrollListTo，回到已載入的第一筆。
  test('點 App Bar 標題 ⇒ 列表捲回已載入的最上面', async ({ page }) => {
    test.setTimeout(90000);
    await engage(page);
    const listTop = () => page.evaluate(() => window.__app.view.componentScreen.getListScrollTop());
    expect(await listTop()).toBeGreaterThan(100);
    await page.locator('#mobileAppBar [data-key="__title"]').tap();
    await expect.poll(listTop).toBeLessThan(1);
  });

  // 按鍵面板展開：格線畫面放不下時是「底對齊、頂端列推出畫面」（PTT 的輸入列在底列），
  // 但列表卡片是捲動視口 ⇒ 推上去的那一段躲在 App Bar 後面，游標往上移進那一段時
  // isRowVisible 仍判可見、不捲 ⇒ 游標卡片看不到。卡片模式改成視口變矮、上緣不動。
  test('按鍵面板展開：視口不躲進 App Bar 後面，↑ 移動的游標卡片一直看得到', async ({ page }) => {
    test.setTimeout(90000);
    await engage(page);
    await page.locator('#mobileAppBar [data-key="__title"]').tap();
    await expect.poll(() => page.evaluate(() => window.__app.view.componentScreen.getListScrollTop())).toBeLessThan(1);
    await page.locator('[data-key="__keys"]').tap();
    const panel = await waitRectStable(page, '#mobileKeypad');
    const bar = await waitRectStable(page, '#mobileAppBar');
    const view = await waitRectStable(page, '#mainContainer .listBodyView');
    const barBottom = bar.top + bar.height;
    expect(view.top).toBeGreaterThanOrEqual(barBottom - 0.5);
    expect(view.top + view.height).toBeLessThanOrEqual(panel.top + 0.5);
    // 捲回頂端時第一張卡片在 App Bar 下面（不是被蓋住）。展開時游標會被捲回視野，先點標題回頂端。
    await page.locator('#mobileAppBar [data-key="__title"]').tap();
    await expect.poll(() => page.evaluate(() => window.__app.view.componentScreen.getListScrollTop())).toBeLessThan(1);
    const first = await waitRectStable(page, '#mainContainer .listBodyView > .listCard');
    expect(first.top).toBeGreaterThanOrEqual(barBottom - 0.5);

    // 游標移到最底那張可見卡片，再往上一路按：每一步游標卡片都在 App Bar 與面板之間。
    const cursorRect = () =>
      page.evaluate(() => {
        const c = [...document.querySelectorAll('#mainContainer .listBodyView > .listCard')].find(
          (x) => (x.querySelector('.listCardCursor') || {}).textContent === '>'
        );
        if (!c) return null;
        const r = c.getBoundingClientRect();
        return { top: r.top, bottom: r.bottom };
      });
    const up = page.locator('[data-key="ArrowUp"]');
    const down = page.locator('[data-key="ArrowDown"]');
    for (let i = 0; i < 3; i++) {
      await down.tap();
      await waitState(page, (x) => x.queueIdle);
    }
    for (let i = 0; i < 6; i++) {
      await up.tap();
      await waitState(page, (x) => x.queueIdle);
      await waitScrollStable(page, '#mainContainer .listBodyView');
      const r = await cursorRect();
      expect(r, 'step ' + i).not.toBeNull();
      // 1px：非整數 DPR（2.625）下 scrollTop 量化到裝置像素（list_scroll.SCROLL_QUANT_EPS 同一件事）。
      expect(r.top, 'step ' + i).toBeGreaterThanOrEqual(barBottom - 1);
      expect(r.bottom, 'step ' + i).toBeLessThanOrEqual(panel.top + 1);
    }

    // 收起面板 ⇒ 視口回到原高。
    await page.locator('[data-key="__keys"]').tap();
    await expect(page.locator('#mobileKeypad')).toHaveCount(0);
    await expect
      .poll(() => page.evaluate(() => document.querySelector('#mainContainer .listBodyView').clientHeight))
      .toBeGreaterThan(view.height + 50);
  });

  test('長按卡片任一處 → 選單同時有「加入黑名單」與「加入標題黑名單」', async ({ page }) => {
    test.setTimeout(90000);
    await engage(page);
    const label = (k) => page.evaluate((key) => window.__i18n(key), k);
    // **只能手捏**：桌機 Chromium 的 CDP 觸控長按（synthesizeTapGesture／
    // dispatchTouchEvent 按住）不發 contextmenu（CONFIRMED，docs/mobile.md「長按選單與
    // 選取模式」），拿它斷言會是假陽性。真機驗證只能走 Android emulator。
    const longPress = (sel) =>
      page.evaluate((sel) => {
        const v = document.querySelector('#mainContainer .listBodyView');
        const vr = v.getBoundingClientRect();
        const el = Array.from(v.querySelectorAll(sel)).find((e) => {
          const r = e.getBoundingClientRect();
          return r.top >= vr.top && r.bottom <= vr.bottom && r.width > 0;
        });
        const card = el.closest('.listCard');
        const r = el.getBoundingClientRect();
        el.dispatchEvent(
          new PointerEvent('contextmenu', {
            bubbles: true,
            cancelable: true,
            clientX: r.left + Math.min(r.width / 2, 20),
            clientY: r.top + r.height / 2,
            pointerType: 'touch',
          })
        );
        return card.getAttribute('data-list-author');
      }, sel);
    // 手機的長按選單是 bottom sheet（ContextMenu/ContextSheet.jsx）。
    const menu = page.locator('[data-sheet="context"]').first();
    const items = menu.locator('[data-cmenu]');

    const addAuthor = await label('cmenu_addAuthorBlacklist');
    const addTitle = await label('cmenu_addTitleBlacklist');
    // 落在作者／標題以外的段（序號・推文數・日期）也要兩項都給。
    const author = await longPress('.listCard[data-list-author] .listCardInfo');
    const item = items.filter({ hasText: addAuthor });
    await expect(item).toBeVisible();
    await expect(item).toContainText(author, { ignoreCase: true });
    await expect(items.filter({ hasText: addTitle })).toBeVisible();
    // sheet 開著時標出長按的那張卡片（js/menu_target_highlight.js），收起就消失。
    const markedCards = () =>
      page.evaluate(() =>
        Array.from(document.querySelectorAll('#mainContainer .listCard'))
          .filter((c) => getComputedStyle(c).boxShadow.includes('168, 199, 250'))
          .map((c) => c.getAttribute('data-list-author'))
      );
    await expect.poll(markedCards).toEqual([author]);
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect.poll(markedCards).toEqual([]);

    await longPress('.listCard[data-list-author] .listCardTitleText');
    await expect(items.filter({ hasText: addAuthor })).toBeVisible();
    await expect(items.filter({ hasText: addTitle })).toBeVisible();
  });

  // 取消關注（docs/list-row-filter.md「關注名單」）：同一張卡片的作者與標題都已關注 ⇒ 選單兩項都是
  // 「取消」。拿掉作者後那張卡片還因為標題關鍵字標著，兩個都拿掉才不標；復原馬上標回來。
  test('關注的卡片：選單取消關注作者、標題，色條馬上跟著變，可以復原，不送鍵', async ({ page }) => {
    test.setTimeout(90000);
    await engage(page);
    const target = await page.evaluate(() => {
      const v = document.querySelector('#mainContainer .listBodyView');
      const vr = v.getBoundingClientRect();
      const cards = Array.from(v.querySelectorAll('.listCard[data-list-author][data-list-title]'));
      const card = cards.find((c) => {
        const r = c.getBoundingClientRect();
        return r.top >= vr.top && r.bottom <= vr.bottom && r.height > 0;
      });
      return {
        author: card.getAttribute('data-list-author'),
        shown: card.querySelector('.listCardAuthor').textContent.trim(),
        rawTitle: card.getAttribute('data-list-title'),
        title: card.getAttribute('data-list-title').replace(/^\S+ +/, ''),
      };
    });
    await ptt.applyPrefs(page, { followList: target.author, followTitleList: target.title });
    // 只看這位作者、這個標題的那幾張：讀的是使用者看到的色條依據（data-list-followed）。
    const followed = () =>
      page.evaluate(
        ({ author, title }) =>
          Array.from(document.querySelectorAll('#mainContainer .listCard[data-list-author]'))
            .filter((c) => c.getAttribute('data-list-author') === author && c.getAttribute('data-list-title').includes(title))
            .map((c) => c.hasAttribute('data-list-followed')),
        target
      );
    const allAre = (on) => async () => {
      const f = await followed();
      return f.length > 0 && f.every((x) => x === on);
    };
    await expect.poll(allAre(true)).toBe(true);
    await startCapture(page);

    const sel = `#mainContainer .listCard[data-list-title=${JSON.stringify(target.rawTitle)}] .listCardAuthor`;
    const menu = page.locator('[data-sheet="context"]').first();
    const undoCard = page.locator('#blacklistUndo');
    // 真右鍵代替長按（理由見上面 longPress 的註解）。卡片本來就在視口裡，不捲動（捲動會補頁）。
    const openMenu = async () => {
      await expect(page.locator('.mantine-Drawer-overlay')).toHaveCount(0);
      const r = await waitRectStable(page, sel);
      await page.mouse.click(r.left + Math.min(r.width / 2, 20), r.top + r.height / 2, { button: 'right' });
      await expect(menu).toBeVisible();
      await waitDialogSettled(page, '[data-sheet="context"]');
    };
    await openMenu();
    // 帳號照卡片上的大小寫寫。
    await expect(menu.locator('[data-cmenu="removeAuthorFollow"]')).toContainText(`'${target.shown}'`);
    await expect(menu.locator('[data-cmenu="removeTitleFollow"]')).toContainText(`「${target.title}」`);
    await menu.locator('[data-cmenu="removeAuthorFollow"]').tap();
    await expect(menu).toHaveCount(0);
    await expect(undoCard).toContainText(target.shown);
    await expect.poll(allAre(true)).toBe(true);

    await openMenu();
    await expect(menu.locator('[data-cmenu="addAuthorFollow"]')).toBeVisible();
    await menu.locator('[data-cmenu="removeTitleFollow"]').tap();
    await expect(menu).toHaveCount(0);
    await expect.poll(allAre(false)).toBe(true);
    await undoCard.locator('.blacklistUndoButton').tap();
    await expect(undoCard).toHaveCount(0);
    await expect.poll(allAre(true)).toBe(true);
    expect(await takeCapture(page)).toBe('');
  });

  // 選單不可擋住它要作用的對象，也要長在手指旁邊（js/sheet_placement.js）：長按畫面最下方
  // 那張卡片，固定貼底的 sheet 會整個蓋住它（實錄：「前已讀後未讀」）；改貼頂又離手指
  // 一整個畫面遠。現在像原生浮動選單一樣浮在那張卡片正上方。
  test('長按最下方的卡片 → 選單浮在那張卡片正上方，不蓋住它', async ({ page }) => {
    test.setTimeout(90000);
    await engage(page);
    // 長按事件只能手捏（同上一支的註解：桌機 Chromium 的 CDP 觸控長按不發 contextmenu）。
    const card = await page.evaluate(() => {
      const v = document.querySelector('#mainContainer .listBodyView');
      const vr = v.getBoundingClientRect();
      const cards = Array.from(v.querySelectorAll('.listCard[data-list-author]')).filter((c) => {
        const r = c.getBoundingClientRect();
        return r.top >= vr.top && r.bottom <= vr.bottom && r.height > 0;
      });
      const el = cards[cards.length - 1];
      const r = el.getBoundingClientRect();
      el.dispatchEvent(
        new PointerEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: r.left + 20,
          clientY: r.top + r.height / 2,
          pointerType: 'touch',
        })
      );
      return { top: r.top, bottom: r.bottom, x: r.left + 20, vh: window.innerHeight, vw: window.innerWidth };
    });
    expect(card.bottom, '要選畫面下半部的卡片才測得到').toBeGreaterThan(card.vh / 2);
    const sheet = page.locator('[data-sheet="context"]');
    await expect(sheet).toBeVisible();
    await expect(sheet).toHaveAttribute('data-position', 'float');
    await expect(sheet).toHaveAttribute('data-float-side', 'above');
    const box = await waitRectStable(page, '[data-sheet="context"]');
    expect(box.height).toBeGreaterThan(0);
    expect(box.top + box.height).toBeLessThanOrEqual(card.top + 0.5);
    // 貼著卡片（GAP 8px），不是跑到畫面頂端
    expect(card.top - (box.top + box.height)).toBeLessThanOrEqual(16);
    expect(box.left).toBeGreaterThanOrEqual(0);
    expect(box.left + box.width).toBeLessThanOrEqual(card.vw);
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
  });

  // 手指捲列表不是滑鼠滾輪：設定會跨裝置同步，電腦版關掉「滑鼠滾輪」（或整個滑鼠瀏覽、
  // 平滑捲動）時，手機的列表視口曾經跟著變成 overflow:hidden，手指完全捲不動。
  for (const off of [{ mouseWheel: 0 }, { mouseWheelSmoothScroll: false }, { useMouseBrowsing: false }]) {
    test(`電腦版的滾輪設定不影響手指捲動：${JSON.stringify(off)}`, async ({ page }) => {
      test.setTimeout(90000);
      await engage(page);
      await ptt.applyPrefs(page, off);
      await page.evaluate(() => window.__app.view.redraw(true));
      const v = page.locator('#mainContainer .listBodyView');
      await expect.poll(() => v.evaluate((el) => getComputedStyle(el).overflowY)).toBe('auto');
      const before = (await state(page)).scrollTop;
      const box = await v.boundingBox();
      const x = box.x + box.width / 2;
      await touchDrag(page, { x, y: box.y + 40 }, { x, y: box.y + box.height - 40 });
      await waitScrollStable(page, '#mainContainer .listBodyView');
      expect((await state(page)).scrollTop).toBeLessThan(before);
    });
  }
});
