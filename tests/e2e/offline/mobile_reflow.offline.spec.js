// 手機版面 Phase 3（docs/mobile.md）：好讀文章改正常字級＋超寬自動換行（term_view.reflow）。
// 只在 offline-mobile project 跑（Pixel 7 模擬、視窗高 390 ⇒ 24 列）。
//
// 同檔另守「長按叫出的選單」：Chromium 長按先選字、後發 contextmenu，舊規則把那個
// 自動選取當成使用者的選取 ⇒ 「加入黑名單」「前已讀後未讀」整組消失（使用者回報）。
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const { findCassette, bootOffline, replayCassette } = require('../helpers/replay');
const { startCapture, peekCapture } = require('../helpers/capture');
const { waitPreviewsSettled, scrollIntoViewStable, waitDialogSettled, waitRectStable } = require('../helpers/layout');

const article = findCassette('article');

// 選取模式在底部工具列的「更多」sheet 裡；切換後 sheet 自動收起，再開一次讀亮燈、再收起
// （sheet 的遮罩蓋住工具列，收起用 Esc）。
async function enableSelectMode(page) {
  await page.locator('[data-key="__more"]').click();
  await waitDialogSettled(page, '[data-key="__select"]');
  await page.locator('[data-key="__select"]').click();
  await expect(page.locator('[data-sheet="more"]')).toHaveCount(0);
  await page.locator('[data-key="__more"]').click();
  await expect(page.locator('[data-key="__select"]')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-sheet="more"]')).toHaveCount(0);
}

// 手機的長按／右鍵選單是 bottom sheet（ContextMenu/ContextSheet.jsx），不是桌機的 .DropdownMenu。
const CONTEXT_SHEET = '[data-sheet="context"]';

// NAWS（IAC SB NAWS）＝重送終端機尺寸。換行版面只換字級與寬度，不可以改列數。
const nawsCount = (page) =>
  page.evaluate(
    () => (window.__replay ? window.__replay.sent : []).filter((s) => String(s).includes('\xff\xfa\x1f')).length
  );

const layout = (page) =>
  page.evaluate(() => {
    const app = window.__app;
    const main = document.querySelector('.main');
    const r = main.getBoundingClientRect();
    const rows = Array.from(document.querySelectorAll('#mainContainer span[type="bbsrow"]'));
    const chh = app.view.chh;
    return {
      reflow: app.view.reflow,
      cls: main.classList.contains('mobileReflow'),
      chh,
      rows: app.buf.rows,
      mainLeft: r.left,
      mainWidth: r.width,
      mainScrollWidth: main.scrollWidth,
      mainClientWidth: main.clientWidth,
      innerWidth: window.innerWidth,
      docScrollWidth: document.documentElement.scrollWidth,
      // 只有文字、沒有預覽盒的列，高度超過 1.5 列 ＝ 被折成多行
      wrapped: rows.filter(
        (el) => !el.querySelector('.inlinePreviewSlot, img, video, iframe') && el.getBoundingClientRect().height > chh * 1.5
      ).length,
    };
  });

test.describe('手機 Phase 3：好讀文章換行版面（離線重放）', () => {
  test.skip(!article, '尚無 article cassette');

  test('好讀文章：正常字級、寬＝視窗寬、不橫向溢出、超寬列換行；列數不變不重送 NAWS', async ({ page }) => {
    test.setTimeout(90000);
    await bootOffline(page, ptt);
    await ptt.applyPrefs(page, { enableEasyReading: true });
    const before = await page.evaluate(() => ({ rows: window.__app.buf.rows, chh: window.__app.view.chh }));
    await replayCassette(page, article, { easyReading: true });
    await expect.poll(() => page.evaluate(() => window.__app.view.reflow)).toBe(true);
    await waitPreviewsSettled(page);

    const g = await layout(page);
    expect(g.cls).toBe(true);
    expect(g.chh).toBeGreaterThan(before.chh);
    expect(g.chh).toBeLessThanOrEqual(16);
    expect(g.rows).toBe(before.rows);
    expect(Math.abs(g.mainWidth - g.innerWidth)).toBeLessThanOrEqual(1);
    expect(g.mainLeft).toBeGreaterThanOrEqual(-0.5);
    expect(g.mainScrollWidth).toBeLessThanOrEqual(g.mainClientWidth + 1);
    expect(g.docScrollWidth).toBeLessThanOrEqual(g.innerWidth);
    expect(g.wrapped).toBeGreaterThan(0);
    expect(await nawsCount(page)).toBe(0);
  });

  // 按鍵面板展開放不下：格線畫面是「底對齊、頂端推出畫面」，但好讀文章的 .main 是捲動容器，
  // 推上去的那段躲在 App Bar 後面 ⇒ 捲到頂端時檔頭與前幾列永遠看不到。換行版面改成 .main
  // 變矮、上緣貼 App Bar（同列表卡片，term_size.listViewportCut）。
  test('按鍵面板展開：文章不躲進 App Bar 後面，捲到頂端看得到檔頭；收起面板回原高', async ({ page }) => {
    test.setTimeout(90000);
    await bootOffline(page, ptt);
    await ptt.applyPrefs(page, { enableEasyReading: true });
    await replayCassette(page, article, { easyReading: true });
    await expect.poll(() => page.evaluate(() => window.__app.view.reflow)).toBe(true);
    await waitPreviewsSettled(page);
    const before = await page.evaluate(() => document.querySelector('.main').clientHeight);

    await page.locator('[data-key="__keys"]').tap();
    const panel = await waitRectStable(page, '#mobileKeypad');
    const bar = await waitRectStable(page, '#mobileAppBar');
    const barBottom = bar.top + bar.height;
    await page.evaluate(() => { document.querySelector('.main').scrollTop = 0; });
    const main = await waitRectStable(page, '.main');
    expect(main.top).toBeGreaterThanOrEqual(barBottom - 0.5);
    // +10：.main 平常就比 chh*rows 高 10px（easy_reading._scrollBy 的下界靠它），縮的時候照留。
    expect(main.top + main.height).toBeLessThanOrEqual(panel.top + 10.5);
    const first = await page.evaluate(() => {
      const r = document.querySelector('#mainContainer span[type="bbsrow"]').getBoundingClientRect();
      return r.top;
    });
    expect(first).toBeGreaterThanOrEqual(barBottom - 1);

    await page.locator('[data-key="__keys"]').tap();
    await expect(page.locator('#mobileKeypad')).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => document.querySelector('.main').clientHeight)).toBe(before);
  });

  test('進 functionMode（原生鏡像）／退出好讀 ⇒ 回到 Phase 2 的塞滿縮放', async ({ page }) => {
    test.setTimeout(90000);
    await bootOffline(page, ptt);
    await ptt.applyPrefs(page, { enableEasyReading: true });
    const grid = await page.evaluate(() => window.__app.view.chh);
    await replayCassette(page, article, { easyReading: true });
    await expect.poll(() => page.evaluate(() => window.__app.view.reflow)).toBe(true);

    await page.evaluate(() => window.__app.easyReading._enterFunctionMode());
    await expect.poll(() => page.evaluate(() => window.__app.view.reflow)).toBe(false);
    let g = await layout(page);
    expect(g.cls).toBe(false);
    expect(g.chh).toBeCloseTo(grid, 5);
    expect(g.mainLeft).toBeGreaterThanOrEqual(0);
    expect(g.mainLeft + g.mainWidth).toBeLessThanOrEqual(g.innerWidth + 0.5);

    await page.evaluate(() => window.__app.easyReading.exitEasyReading());
    await expect.poll(() => page.evaluate(() => window.__app.view.useEasyReadingMode)).toBe(false);
    g = await layout(page);
    expect(g.reflow).toBe(false);
    expect(g.chh).toBeCloseTo(grid, 5);
    expect(await nawsCount(page)).toBe(0);
  });

  test('換行版面下 tap 內文左緣不會被當成「左側退出帶」跳出文章', async ({ page }) => {
    test.setTimeout(90000);
    await bootOffline(page, ptt);
    await ptt.applyPrefs(page, { enableEasyReading: true });
    await replayCassette(page, article, { easyReading: true });
    await expect.poll(() => page.evaluate(() => window.__app.view.reflow)).toBe(true);
    await waitPreviewsSettled(page);
    const sentBefore = await page.evaluate(() => window.__replay.sent.length);
    const box = await page.locator('.main').boundingBox();
    // tap 的 click handler 是同步送鍵的：tap() resolve 時該送的早就送了。
    await page.touchscreen.tap(box.x + 4, box.y + 60);
    const sent = await page.evaluate((n) => window.__replay.sent.slice(n), sentBefore);
    expect(sent.join('')).not.toContain('\x1b[D');
    expect(await page.evaluate(() => window.__app.view.useEasyReadingMode)).toBe(true);
  });
});

test.describe('長按選單（觸控 contextmenu）', () => {
  test.skip(!article, '尚無 article cassette');

  // 每次 contextmenu 在 window capture 階段記下：當下選取是否為空、事件本身（事後讀
  // defaultPrevented）、pointerType。capture 在 React 的 listener 之前跑 ⇒ 看到的是
  // 我們的 handler 動手前的選取。
  const recordContextMenu = (page) =>
    page.evaluate(() => {
      window.__cm = [];
      if (window.__cmInstalled) return;
      window.__cmInstalled = true;
      window.addEventListener(
        'contextmenu',
        (ev) =>
          window.__cm.push({
            ev,
            collapsed: window.getSelection().isCollapsed,
            text: window.getSelection().toString(),
          }),
        true
      );
    });
  const lastContextMenu = async (page) => {
    await expect.poll(() => page.evaluate(() => window.__cm.length)).toBeGreaterThan(0);
    return page.evaluate(() => {
      const { ev, collapsed, text } = window.__cm[window.__cm.length - 1];
      return {
        collapsed,
        text,
        defaultPrevented: ev.defaultPrevented,
        pointerType: ev.pointerType,
        collapsedAfter: window.getSelection().isCollapsed,
      };
    });
  };

  // sel：長按落在標記列裡的哪個元素（預設第一個 bbsline；推文卡片的第一個是標頭）。
  const TARGET_LINE = '[data-e2e-target] [data-type="bbsline"]';
  const targetPoint = (page, sel = TARGET_LINE) =>
    page.evaluate((sel) => {
      const el = document.querySelector(sel) || document.querySelector('[data-e2e-target]');
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.left + Math.min(r.width - 2, 60)), y: Math.round(r.top + 4) };
    }, sel);

  // 把手指下那個字選起來（Chromium 長按的第一步；也是「使用者已選取」的狀態布置）。
  const selectWordAt = (page, { x, y }) =>
    page.evaluate(({ x, y }) => {
      const range = document.caretRangeFromPoint(x, y);
      const sel = window.getSelection();
      sel.removeAllRanges();
      if (range) {
        range.expand('word');
        sel.addRange(range);
      }
    }, { x, y });

  // 模擬 Chromium 的長按：先選字，再發 pointerType=touch 的 contextmenu。
  // **只能手捏**：CDP 的觸控長按（Input.synthesizeTapGesture duration 900／
  // dispatchTouchEvent 按住 1.2s）在桌機 Chromium（headless shell、new headless、headed
  // 皆然）只產生 pointerdown/up，**不發 contextmenu** —— 拿它斷言「選單 0 個」會是假陽性。
  // 這個 helper 只代表長按事件序列的**第一個**事件；拖選取把手後補發的那次見下方
  // ContextMenu 鍵的 REGRESSION case。
  const longPress = async (page, sel = TARGET_LINE) => {
    const pt = await targetPoint(page, sel);
    await selectWordAt(page, pt);
    await recordContextMenu(page);
    await page.evaluate(({ x, y, sel }) => {
      const el = document.querySelector(sel) || document.querySelector('[data-e2e-target]');
      el.dispatchEvent(
        new PointerEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerType: 'touch' })
      );
    }, { ...pt, sel });
    return lastContextMenu(page);
  };

  const markPusherRow = async (page) => {
    const pusher = await page.evaluate(() => {
      const el = document.querySelector('#mainContainer span[type="bbsrow"][data-pusher]');
      if (!el) return null;
      el.setAttribute('data-e2e-target', '1');
      return el.getAttribute('data-pusher');
    });
    if (pusher) await scrollIntoViewStable(page, '[data-e2e-target]');
    return pusher;
  };

  const label = (page, key) => page.evaluate((k) => window.__i18n(k), key);
  const menu = (page) => page.locator(CONTEXT_SHEET).first();
  // sheet 的項目（data-cmenu＝context_menu_entries.js 的 key）。
  const items = (page) => menu(page).locator('[data-cmenu]');

  test('REGRESSION：長按推文列（手指下的字已被選起來）仍出現「加入黑名單」', async ({ page }) => {
    test.setTimeout(90000);
    await bootOffline(page, ptt);
    await ptt.applyPrefs(page, { enableEasyReading: true });
    await replayCassette(page, article, { easyReading: true });
    await expect.poll(() => page.evaluate(() => window.__app.view.reflow)).toBe(true);
    await waitPreviewsSettled(page);
    const pusher = await markPusherRow(page);
    // 素材固定且有推文（golden commentCount > 0）⇒ 找不到推文列是渲染壞了，不是沒現場。
    expect(pusher, '找不到推文列').toBeTruthy();

    const { collapsed, collapsedAfter, pointerType } = await longPress(page);
    expect(pointerType).toBe('touch');
    expect(collapsed).toBe(false); // 前提：事件發生時真的有選取（Chromium 長按的現場）
    const add = await label(page, 'cmenu_addAuthorBlacklist');
    // 推文長按的常用項目收成最上面一排圖示鈕（P37）：完整文字（含 ID）在 aria-label
    const item = items(page).and(menu(page).locator('[data-cmenu="addAuthorBlacklist"]'));
    await expect(item).toBeVisible();
    const aria = ((await item.getAttribute('aria-label')) || '').toLowerCase();
    expect(aria).toContain(add.toLowerCase());
    expect(aria).toContain(pusher.toLowerCase());
    // 選取模式關（預設）：長按選到的字被收掉，不留原生選取把手跟選單打架；
    // 複製類項目跟著不出現（要選字複製就開選取模式）。
    expect(collapsedAfter).toBe(true);
    await expect(menu(page).locator('[data-cmenu="copy"]')).toHaveCount(0);
  });

  // 症狀（使用者回報）：手機很難複製推文 —— 推文內容從卡片左緣起，第一個字貼著螢幕邊，
  // 選取把手拉不過去。長按推文就給「複製這則推文」，不必選取。
  const COMMENT_LINE = '[data-e2e-target] .commentCardText [data-type="bbsline"]';
  test('長按推文內容：選單有「複製這則推文」（預覽＝那則內容），按下寫進剪貼簿', async ({ page }) => {
    test.setTimeout(90000);
    await page.addInitScript(() => {
      window.__copied = [];
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: (t) => (window.__copied.push(String(t)), Promise.resolve()) },
      });
    });
    await bootOffline(page, ptt);
    await ptt.applyPrefs(page, { enableEasyReading: true });
    await replayCassette(page, article, { easyReading: true });
    await expect.poll(() => page.evaluate(() => window.__app.view.reflow)).toBe(true);
    await waitPreviewsSettled(page);
    expect(await markPusherRow(page), '找不到推文列').toBeTruthy();
    const expected = await page.evaluate(
      (sel) => document.querySelector(sel).textContent.replace(/\u00a0/g, ' ').trim(),
      COMMENT_LINE
    );
    expect(expected.length).toBeGreaterThan(0);

    await longPress(page, COMMENT_LINE);
    const item = menu(page).locator('[data-cmenu="copyComment"]');
    await expect(item).toBeVisible();
    // P37：長按推文的常用項目在最上面一排圖示鈕（短字在畫面上，完整的字在 aria-label）。
    await expect(menu(page).locator('.mobileSheetQuickRow [data-cmenu="copyComment"]')).toBeVisible();
    await expect(item).toHaveAttribute('aria-label', await label(page, 'cmenu_copyComment'));    await item.click();
    await expect.poll(() => page.evaluate(() => window.__copied)).toEqual([expected]);
    await expect(page.locator(CONTEXT_SHEET)).toHaveCount(0);
  });

  // 「回覆這則」（長按推文）：推文列切成 →、預填帳號、輸入框拿到焦點；不送鍵。
  test('長按推文：選單「回覆 帳號」⇒ 推文列預填 → 與帳號', async ({ page }) => {
    test.setTimeout(90000);
    // 手機預設：推文列收進底部導覽（收著），回覆時先展開。
    await bootOffline(page, ptt, { commentBar: true, commentBarFold: true });
    await ptt.applyPrefs(page, { enableEasyReading: true });
    await replayCassette(page, article, { easyReading: true });
    await expect.poll(() => page.evaluate(() => window.__app.view.reflow)).toBe(true);
    await waitPreviewsSettled(page);
    const pusher = await markPusherRow(page);
    expect(pusher, '找不到推文列').toBeTruthy();
    await expect.poll(() => page.evaluate(() => window.__app.commentBar.state.available)).toBe(true);
    await expect(page.locator('#commentBar')).toHaveCount(0);
    await startCapture(page);
    await longPress(page, COMMENT_LINE);
    const item = menu(page).locator('[data-cmenu="replyComment"]');
    // data-pusher 是小寫過的；選單與預填照推文上顯示的大小寫。
    const shown = await page.evaluate((id) => {
      const t = document.querySelector('[data-e2e-target]').textContent;
      return t.substr(t.toLowerCase().indexOf(id), id.length);
    }, pusher);
    await expect(item).toHaveAttribute('aria-label', new RegExp("'" + shown + "'"));
    await item.tap();
    await expect(page.locator(CONTEXT_SHEET)).toHaveCount(0);
    const input = page.locator('#commentBar [name="commentBarText"]');
    await expect(input).toBeFocused();
    await expect(input).toHaveValue(shown + ' ');
    await expect(page.locator('#commentBar [data-comment-type="arrow"]')).toHaveAttribute('aria-checked', 'true');
    expect(await peekCapture(page)).toBe('');
  });

  // 症狀（使用者回報）：手機叫不出快速搜尋。選取模式關時長按選到的字在開選單前就被清掉，
  // 舊邏輯只看「現在有沒有選取」⇒ 快速搜尋永遠不出現。改用長按自動選起來的那個詞。
  test('REGRESSION：長按（選取模式關）⇒ 快速搜尋以長按選到的詞出現', async ({ page }) => {
    test.setTimeout(90000);
    await bootOffline(page, ptt);
    await ptt.applyPrefs(page, { enableEasyReading: true });
    await replayCassette(page, article, { easyReading: true });
    await expect.poll(() => page.evaluate(() => window.__app.view.reflow)).toBe(true);
    await waitPreviewsSettled(page);
    expect(await markPusherRow(page), '找不到推文列').toBeTruthy();

    const r = await longPress(page, COMMENT_LINE);
    const word = r.text.replace(/\s+/g, ' ').trim();
    expect(word.length).toBeGreaterThan(0); // 前提：長按真的選到了字
    expect(r.collapsedAfter).toBe(true); // 選取照舊清掉（不留把手）
    const qs = menu(page).locator('[data-cmenu="qs-google"]');
    await expect(qs).toBeVisible();
    await expect(qs).toContainText(word);
  });

  test('選取模式開：長按＝一般網頁操作（不 preventDefault、不開我們的選單、選取留著）', async ({ page }) => {
    test.setTimeout(90000);
    await bootOffline(page, ptt);
    await ptt.applyPrefs(page, { enableEasyReading: true });
    await replayCassette(page, article, { easyReading: true });
    await expect.poll(() => page.evaluate(() => window.__app.view.reflow)).toBe(true);
    await waitPreviewsSettled(page);
    const pusher = await markPusherRow(page);
    // 素材固定且有推文（golden commentCount > 0）⇒ 找不到推文列是渲染壞了，不是沒現場。
    expect(pusher, '找不到推文列').toBeTruthy();

    // 走底部工具列「更多」裡的開關（真的 UI 入口），不是直接改 App 狀態。
    await enableSelectMode(page);
    expect(await page.evaluate(() => document.body.classList.contains('mobileSelectMode'))).toBe(true);

    const r = await longPress(page);
    expect(r.collapsed).toBe(false);
    expect(r.defaultPrevented).toBe(false);
    expect(r.collapsedAfter).toBe(false);
    await expect(page.locator(CONTEXT_SHEET)).toHaveCount(0);
  });

  // REGRESSION：拖完選取把手放手，Android Chrome 會再補發一次 contextmenu
  // （RenderWidgetHostViewAndroid::ShowContextMenuAtTouchHandle → Blink
  // EventHandler::ShowNonLocatedContextMenu），事件是 pointerType 'mouse'、沒有觸控標記。
  // 舊規則（觸控＋選取模式才放行）讓那次跳出我們的選單、原生複製工具列被吃掉。
  // 桌機的 ContextMenu 鍵走的是**同一個** Blink 函式、事件形狀相同，所以用它當替身。
  test('REGRESSION：選取模式開，拖把手後補發的非觸控 contextmenu 也不開我們的選單', async ({ page }) => {
    test.setTimeout(90000);
    await bootOffline(page, ptt);
    await ptt.applyPrefs(page, { enableEasyReading: true });
    await replayCassette(page, article, { easyReading: true });
    await expect.poll(() => page.evaluate(() => window.__app.view.reflow)).toBe(true);
    await waitPreviewsSettled(page);
    const pusher = await markPusherRow(page);
    // 素材固定且有推文（golden commentCount > 0）⇒ 找不到推文列是渲染壞了，不是沒現場。
    expect(pusher, '找不到推文列').toBeTruthy();

    await enableSelectMode(page);

    // 拖完把手後的現場：有選取、把手在。選取用 Selection API 布置（狀態準備），
    // 觸發用真的 ContextMenu 鍵（瀏覽器自己造 contextmenu，不是測試手捏）。
    await selectWordAt(page, await targetPoint(page));
    await recordContextMenu(page);
    const cdp = await page.context().newCDPSession(page);
    const key = { key: 'ContextMenu', code: 'ContextMenu', windowsVirtualKeyCode: 93, nativeVirtualKeyCode: 93 };
    await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
    const r = await lastContextMenu(page);
    expect(r.collapsed).toBe(false);
    // 前提：這次真的是「沒有觸控標記」的那種事件，不然測不到舊 bug。
    expect(r.pointerType).not.toBe('touch');
    expect(r.defaultPrevented).toBe(false);
    expect(r.collapsedAfter).toBe(false);
    await expect(page.locator(CONTEXT_SHEET)).toHaveCount(0);
  });

  test('滑鼠右鍵＋有選取：維持桌機規則（只有複製那一組）', async ({ page }) => {
    test.setTimeout(90000);
    await bootOffline(page, ptt);
    await ptt.applyPrefs(page, { enableEasyReading: true });
    await replayCassette(page, article, { easyReading: true });
    await expect.poll(() => page.evaluate(() => window.__app.view.reflow)).toBe(true);
    await waitPreviewsSettled(page);
    const pusher = await markPusherRow(page);
    // 素材固定且有推文（golden commentCount > 0）⇒ 找不到推文列是渲染壞了，不是沒現場。
    expect(pusher, '找不到推文列').toBeTruthy();

    // 先選一段字（使用者已選取），再用真的滑鼠右鍵點在選取上。
    const pt = await targetPoint(page);
    await selectWordAt(page, pt);
    await recordContextMenu(page);
    await page.mouse.click(pt.x, pt.y, { button: 'right' });
    const r = await lastContextMenu(page);
    expect(r.pointerType).toBe('mouse');
    expect(r.collapsed).toBe(false);
    await expect(menu(page)).toBeVisible();
    const add = await label(page, 'cmenu_addAuthorBlacklist');
    await expect(items(page).filter({ hasText: add })).toHaveCount(0);
    await expect(menu(page).locator('[data-cmenu="copy"]')).toBeVisible();
  });
});

// 推文卡片（render/comment_card.js、docs/mobile.md「推文卡片」）。症狀：換行版面下
// 推文列照 80 欄原樣折行，時間被擠到下一行的最左邊。
test.describe('手機推文卡片', () => {
  test.skip(!article, '尚無 article cassette');

  // 版型兩段：標頭一行「推 id 樓號 …… 時間」（時間靠右）＋內容另起一行用滿寬。
  test('每則推文的時間與 id 同一行且靠右；內容另起一行、從卡片左緣起；內容不含時間；內容黃比照網頁版', async ({ page }) => {
    test.setTimeout(90000);
    await bootOffline(page, ptt);
    await ptt.applyPrefs(page, { enableEasyReading: true });
    await replayCassette(page, article, { easyReading: true });
    await expect.poll(() => page.evaluate(() => window.__app.view.reflow)).toBe(true);
    await waitPreviewsSettled(page);
    const cards = await page.evaluate(() =>
      // 好讀長頁的列住在分塊 .screenChunk 裡（render/screen_chunk.js）。
      Array.from(document.querySelectorAll('#mainContainer > .screenChunk > span.commentCard')).map((c) => {
        const card = c.getBoundingClientRect();
        const id = c.querySelector('.commentCardId').getBoundingClientRect();
        const time = c.querySelector('.commentCardTime');
        const t = time ? time.getBoundingClientRect() : null;
        const q3 = c.querySelector('.commentCardText .q3');
        const textRect = c.querySelector('.commentCardText').getBoundingClientRect();
        return {
          idTop: id.top,
          idBottom: id.bottom,
          textTop: textRect.top,
          textLeft: textRect.left,
          timeMid: t ? (t.top + t.bottom) / 2 : null,
          timeLeft: t ? t.left : null,
          timeRight: t ? t.right : null,
          cardLeft: card.left,
          cardRight: card.right,
          body: c.querySelector('.commentCardText').textContent,
          time: time ? time.textContent : null,
          q3Color: q3 ? getComputedStyle(q3).color : null,
        };
      })
    );
    expect(cards.length, '找不到推文卡片').toBeGreaterThan(0);
    for (const c of cards) {
      expect(c.time).toMatch(/\d{1,2}\/\d{2} \d{2}:\d{2}/);
      expect(c.cardRight - c.timeRight).toBeLessThan(24);
      // 原症狀＝時間跑到下一行最左邊：時間的左緣必須在卡片右半邊。
      expect(c.timeLeft - c.cardLeft).toBeGreaterThan((c.cardRight - c.cardLeft) / 2);
      expect(c.body).not.toContain(c.time);
      if (c.q3Color) expect(c.q3Color).toBe('rgb(153, 153, 0)');
      // 時間在 id 那一行；內容在下一行、吃滿寬（左緣＝卡片左緣）。
      expect(c.timeMid).toBeGreaterThanOrEqual(c.idTop);
      expect(c.timeMid).toBeLessThanOrEqual(c.idBottom);
      expect(c.textTop).toBeGreaterThanOrEqual(c.idBottom - 1);
      expect(Math.abs(c.textLeft - c.cardLeft)).toBeLessThan(1);
    }
  });

  // 檔頭與 80 欄狀態列（docs/mobile.md「收起終端機標頭／狀態列」）：標題在 App Bar、
  // 按鍵在底部導覽；檔頭換成卡片，分隔線與 footer overlay 收起。
  test('檔頭變卡片（作者／完整標題／時間）、分隔線與 80 欄狀態列收起、不橫向溢出', async ({ page }) => {
    test.setTimeout(90000);
    await bootOffline(page, ptt);
    await ptt.applyPrefs(page, { enableEasyReading: true });
    await replayCassette(page, article, { easyReading: true });
    await expect.poll(() => page.evaluate(() => window.__app.view.reflow)).toBe(true);
    const m = await page.evaluate(() => {
      const q = (s) => document.querySelector('#mainContainer ' + s);
      const footer = document.getElementById('easyReadingLastRow');
      const rule = document.querySelector('#mainContainer .articleMetaRule');
      return {
        author: q('.articleMeta--author') ? q('.articleMeta--author').textContent : null,
        title: q('.articleMeta--title') ? q('.articleMeta--title').textContent : null,
        time: !!q('.articleMeta--time'),
        ruleH: rule ? rule.getBoundingClientRect().height : null,
        footerShown: getComputedStyle(footer).display !== 'none',
        appTitle: window.__app.view._articleTitle,
        appAuthor: window.__app.view._articleAuthor,
        docScrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      };
    });
    expect(m.author).toContain(await page.evaluate(() => window.__app.view._articleAuthor));
    expect(m.title).toBe(m.appTitle);
    expect(m.time).toBe(true);
    expect(m.ruleH).toBe(0);
    expect(m.footerShown).toBe(false);
    expect(m.docScrollWidth).toBeLessThanOrEqual(m.innerWidth);
    // 作者那一列整列都是這個人：開選單就有「看名片」（docs/user-card.md）。
    await page.locator('#mainContainer .articleMeta--author').click({ button: 'right' });
    const card = page.locator(CONTEXT_SHEET).first().locator('[data-cmenu="userCard"]');
    await expect(card).toBeVisible();
    expect(((await card.getAttribute('aria-label')) || (await card.textContent())).toLowerCase()).toContain(m.appAuthor);
  });
});
