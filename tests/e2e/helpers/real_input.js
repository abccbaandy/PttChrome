// 真輸入管線（2026-10）。
//
// **由瀏覽器／OS 決定形狀或順序的輸入**（右鍵、滾輪、鍵盤、剪貼簿、IME、拖放、焦點）
// 在 e2e 裡一律從這裡送：Playwright `page.mouse`／`page.keyboard`，或 CDP `Input.*`。
// 手捏 `new XxxEvent(...)`＋`dispatchEvent` 等於把「我們以為瀏覽器會送什麼」寫進測試，
// 是用假設驗證假設（issue #22、選取模式的 pointerType 都是這樣漏掉的）。
// 規範與對照表見 tests/e2e/README.md「真輸入」；靜態守護 tests/unit/e2e_real_input.test.js。
//
// 量座標一律經 helpers/layout（先等版面停，點下去前再確認底下是誰），理由同
// tests/unit/e2e_layout_settle.test.js。
const { expect } = require('@playwright/test');
const {
  scrollIntoViewStable,
  plainLeftEdge,
  assertPlainTextUnder,
} = require('./layout');
const { writeDropFiles } = require('./drop_files');

// CDP session 每頁一個（Chromium only；offline-firefox 只跑 selection.offline，不會走到）。
const cdpSessions = new WeakMap();
async function cdp(page) {
  let s = cdpSessions.get(page);
  if (!s) {
    s = await page.context().newCDPSession(page);
    cdpSessions.set(page, s);
  }
  return s;
}

// ---------------------------------------------------------------------------
// 右鍵
// ---------------------------------------------------------------------------

// 畫面上那串字的可視矩形（含 .main 的 transform 縮放）。
async function textRect(page, needle) {
  const rect = await page.evaluate((text) => {
    const walker = document.createTreeWalker(
      document.getElementById('mainContainer'),
      NodeFilter.SHOW_TEXT
    );
    for (let node; (node = walker.nextNode()); ) {
      const idx = node.textContent.indexOf(text);
      if (idx < 0) continue;
      const range = document.createRange();
      range.setStart(node, idx);
      range.setEnd(node, idx + text.length);
      const r = range.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    }
    return null;
  }, needle);
  if (!rect || rect.width < 4) {
    throw new Error(`${needle} 未渲染到畫面（或量不到寬度），測試前提失效`);
  }
  return rect;
}

// 真滑鼠從字串左緣拖到右緣，並確認選到的就是它（不是「非空就算過」）。
async function dragSelectText(page, needle) {
  const rect = await textRect(page, needle);
  const y = rect.y + rect.height / 2;
  await page.mouse.move(rect.x + 1, y);
  await page.mouse.down();
  await page.mouse.move(rect.x + rect.width - 1, y, { steps: 12 });
  await page.mouse.up();
  await expect
    .poll(() => page.evaluate(() => window.getSelection().toString()))
    .toContain(needle);
  return rect;
}

// 選字後在選取範圍內按右鍵（落在範圍外，瀏覽器的 mousedown 會先收合選取 ——
// 那是真實行為，不是要繞過的東西）。
async function rightClickSelectedText(page, needle) {
  const rect = await dragSelectText(page, needle);
  await page.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2, {
    button: 'right',
  });
  return rect;
}

// 對某個元素按真右鍵：捲進視窗、等版面停、確認指標底下真的是它，才按。
// inline 元素（跨行連結）取第一個 client rect 的中心，避免落到兩行之間的空隙。
async function rightClickElement(page, selector) {
  await scrollIntoViewStable(page, selector);
  const pt = await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getClientRects()[0] || el.getBoundingClientRect();
    const x = r.left + Math.min(r.width / 2, Math.max(2, r.width - 2));
    const y = r.top + r.height / 2;
    const at = document.elementFromPoint(x, y);
    return { x, y, hit: !!at && (at === el || el.contains(at)) };
  }, selector);
  if (!pt) throw new Error('未渲染到畫面，測試前提失效: ' + selector);
  if (!pt.hit) {
    throw new Error(
      `版面位移：(${Math.round(pt.x)}, ${Math.round(pt.y)}) 底下不是 ${selector}`
    );
  }
  await page.mouse.click(pt.x, pt.y, { button: 'right' });
  return pt;
}

// 在終端機的純文字處按真右鍵（不壓在連結／預覽上 ⇒ 開的是 normalEnabled 那組）。
async function rightClickPlainText(page) {
  const pt = await plainLeftEdge(page);
  await assertPlainTextUnder(page, pt.x, pt.y);
  await page.mouse.click(pt.x, pt.y, { button: 'right' });
  return pt;
}

// 記錄 contextmenu 的**事後**狀態：capture 階段先抓住事件物件，讀值延到派發完
// （defaultPrevented 要等所有 handler 跑完才有意義）。
async function recordContextMenu(page) {
  await page.evaluate(() => {
    window.__cm = [];
    if (window.__cmInstalled) return;
    window.__cmInstalled = true;
    window.addEventListener('contextmenu', (ev) => window.__cm.push(ev), true);
  });
}

async function lastContextMenu(page) {
  await expect.poll(() => page.evaluate(() => window.__cm.length)).toBeGreaterThan(0);
  return page.evaluate(() => {
    const ev = window.__cm[window.__cm.length - 1];
    return {
      isTrusted: ev.isTrusted,
      defaultPrevented: ev.defaultPrevented,
      pointerType: ev.pointerType,
    };
  });
}

// ---------------------------------------------------------------------------
// 滑鼠按鍵／滾輪（CDP）—— page.mouse.wheel 不會帶 buttons（實測：先
// page.mouse.down({ button: 'right' }) 再 wheel，頁面收到的仍是 buttons=0）。
// ---------------------------------------------------------------------------
const BUTTON_BIT = { left: 1, right: 2, middle: 4 };

async function mousePress(page, x, y, button) {
  await (await cdp(page)).send('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x,
    y,
    button,
    buttons: BUTTON_BIT[button],
    clickCount: 1,
  });
}

async function mouseRelease(page, x, y, button) {
  await (await cdp(page)).send('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x,
    y,
    button,
    buttons: 0,
    clickCount: 1,
  });
}

async function mouseWheel(page, x, y, { deltaY, buttons = 0 }) {
  await (await cdp(page)).send('Input.dispatchMouseEvent', {
    type: 'mouseWheel',
    x,
    y,
    deltaX: 0,
    deltaY,
    buttons,
  });
}

// ---------------------------------------------------------------------------
// 剪貼簿／IME／拖放
// ---------------------------------------------------------------------------

// 真貼上：寫進系統剪貼簿 → 在有焦點的 #t 上按 Ctrl/Cmd+V，paste 事件由瀏覽器生。
// 呼叫端要先 context.grantPermissions(['clipboard-read', 'clipboard-write'])。
async function pasteText(page, text) {
  await page.evaluate((t) => navigator.clipboard.writeText(t), text);
  await page.locator('#t').focus();
  await page.keyboard.press('ControlOrMeta+V');
}

// 真 IME 組字：imeSetComposition ⇒ compositionstart／update；insertText ⇒ 確定（compositionend）。
async function imeSetComposition(page, text) {
  await (await cdp(page)).send('Input.imeSetComposition', {
    text,
    selectionStart: text.length,
    selectionEnd: text.length,
  });
}

async function imeCommit(page, text) {
  await (await cdp(page)).send('Input.insertText', { text });
}

// 真拖放檔案：CDP Input.dispatchDragEvent，DataTransfer（含 File 的 type）由瀏覽器依
// 實體檔案生成。names 是檔名（副檔名決定 MIME）；檔案寫在純 ASCII 的暫存目錄（理由見 drop_files.js）。
// 回傳 { drop, cancel }：dragEnter＋dragOver 已送出（遮罩該亮了），由呼叫端決定何時放開。
async function dragFiles(page, names, { x, y } = {}) {
  const files = writeDropFiles(names);
  const vp = page.viewportSize() || { width: 1280, height: 720 };
  const at = { x: x ?? Math.round(vp.width / 2), y: y ?? Math.round(vp.height / 2) };
  const data = { items: [], files, dragOperationsMask: 1 | 2 | 16 };
  const s = await cdp(page);
  await s.send('Input.dispatchDragEvent', { type: 'dragEnter', ...at, data });
  await s.send('Input.dispatchDragEvent', { type: 'dragOver', ...at, data });
  return {
    drop: () => s.send('Input.dispatchDragEvent', { type: 'drop', ...at, data }),
    cancel: () => s.send('Input.dispatchDragEvent', { type: 'dragCancel', ...at, data }),
  };
}

async function dropFiles(page, names, at) {
  const drag = await dragFiles(page, names, at);
  await drag.drop();
}

// 等 rAF 對齊的輸入（mousemove／wheel 等連續事件）真的派發到頁面：Chromium 把它們
// 合併到下一幀開頭才跑 handler，page.mouse.move 回來時 handler 不一定跑過了。兩個
// animation frame 之後必定已派發 —— 取代「hover 完固定 sleep 50ms」。
async function nextFrames(page, n = 2) {
  await page.evaluate(async (count) => {
    for (let i = 0; i < count; i++) await new Promise((r) => requestAnimationFrame(r));
  }, n);
}

// 「滑鼠手勢之後 app 排下的延遲反應全都跑完了」的柵欄，給存活型斷言用（選取／高亮
// 在手勢當下就成立，要證的是「之後沒被打斷」）。會在手勢之後才動手的只有這幾條：
//   dblclickTimer（350ms，滑鼠瀏覽的單／雙擊判定）、mbTimer（100ms）、
//   inputAreaFocusTimer（10ms，選取為空時把焦點搶回 #t —— Firefox 的 focus() 會收合選取）、
//   term_buf 的 notify／settle 計時器（重繪走這裡）。
// 全部清空後再等兩幀（render 之後的 layout／選取更新）。固定睡眠在這裡是**錯的**：
// 舊版的 150ms 連 dblclickTimer 都撐不過。
async function waitClickSettled(page) {
  await page.waitForFunction(() => {
    const app = window.__app;
    return (
      !app.dblclickTimer &&
      !app.mbTimer &&
      !app.inputAreaFocusTimer &&
      !app.buf.timerUpdate &&
      !app.buf._settleTimer
    );
  });
  await nextFrames(page);
}

// 同上，但不乾等 350ms 的雙擊判定與放開滑鼠後的 100ms：直接做那兩個計時器時間到做的事。給「走遍」這種一輪點幾百下、
// 每一下都是各自獨立的單擊用；雙擊本身要測的地方不要用。
async function nextSingleClick(page) {
  await page.evaluate(() => {
    const app = window.__app;
    app.cancelDblclickTimer();
    if (!app.mbTimer) return;
    app.cancelMbTimer();
    app.CmdHandler.setAttribute('SkipMouseClick', '0');
  });
  await waitClickSettled(page);
}

// 文章頁浮動工具「⋯」（render/merge_buttons.js#createFloatingTools）：桌機用真滑鼠
// 移到圓鈕上讓 CSS :hover 展開面板，等面板真的可見才回來。之後 page.click 面板裡的
// 按鈕時滑鼠直線移過去，途中仍在 .floatTools 範圍內（面板用 padding 接圓鈕），不會收合。
async function hoverFloatTools(page) {
  await page.hover('#floatTools .floatTools__fab');
  await page.locator('#floatTools .floatTools__panel').waitFor({ state: 'visible' });
}

// 真的輕點一下（瀏覽器自己產生 touch／pointer 與相容滑鼠事件）。先等上一下的雙擊判定過去：
// 350ms 內的第二下 app 當成雙擊、不送鍵，連著點就測不到東西。
async function tapAt(page, x, y, { settled = waitClickSettled } = {}) {
  await settled(page);
  await page.touchscreen.tap(x, y);
}

// 單指觸控拖曳（CDP Input.dispatchTouchEvent：瀏覽器自己產生 touchstart/move/end，
// 含捲動與 overscroll 的原生處理）。steps 個 touchMove 等距走完 from → to。
//
// **拖動有捲到任何東西 ⇒ 等到瀏覽器發 scrollend 才回來**（手勢＋放手後的甩動慣性都結束）。
// 只看 scrollTop 不動不夠：拖到底撞邊界時 scrollTop 立刻停住，甩動卻還在跑；這時的 tap
// 會被 Chromium 拿去「停住甩動」，**不產生 click**（實測：只有 pointerdown/up、touchstart/end，
// scrollend 在 tap 之後才發）⇒ 點標題沒捲、點卡片沒進板。快機器（本機）必撞、慢機器（CI）
// 甩動在下一步之前已自然結束 ⇒「本機紅、CI 綠」。
// 沒捲到（下拉重整、拖把手被 preventDefault）就不等：那種拖動不會有 scrollend。
//
// **拖動本身沒捲、放手之後才開始捲 ⇒ 等捲動停下（連續 QUIET_FRAMES 幀沒有 scroll），不等 scrollend**。
// 實測（macOS Chromium，`mobile_next_article` 往上拉開下一篇）：拖動時 `.main` 內容剛好一屏、捲不動；
// 放手的 touchend 裡 app 同步換成原生鏡像，`.main` 變成捲得動 ⇒ 瀏覽器接著在 `.main` 上跑一段 ~200ms
// 的減速捲動（跟放手速度無關：放手前停 600ms 照樣發生；不是 JS 呼叫的捲動 API），捲到一半就停、
// **永遠不發 scrollend**。只等 scrollend ⇒ 快機器 8 秒逾時、慢機器（換版面晚於那段捲動）不撞 ⇒
// 本機紅、CI 綠。拖動期間有捲到的照舊等 scrollend（甩動撞邊界時 scrollTop 停住但甩動還在，只能靠它）。
const QUIET_FRAMES = 5;
async function touchDrag(page, from, to, steps = 8, { settleTimeout = 8000 } = {}) {
  await page.evaluate(() => {
    const st = { scrolled: false, ended: false, dragScrolled: false, quiet: 0 };
    const onScroll = () => {
      st.scrolled = true;
      st.ended = false;
      st.quiet = 0;
    };
    const onEnd = () => {
      st.ended = true;
    };
    // scroll／scrollend 在元素上不冒泡，但 document 的 capture 階段照樣收得到。
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    document.addEventListener('scrollend', onEnd, { capture: true });
    st.off = () => {
      document.removeEventListener('scroll', onScroll, { capture: true });
      document.removeEventListener('scrollend', onEnd, { capture: true });
    };
    window.__touchDragScroll = st;
  });
  const s = await cdp(page);
  const pt = (x, y) => [{ x, y }];
  await s.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt(from.x, from.y) });
  for (let i = 1; i <= steps; ++i) {
    const x = from.x + ((to.x - from.x) * i) / steps;
    const y = from.y + ((to.y - from.y) * i) / steps;
    await s.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pt(x, y) });
  }
  // 手指停住再放開（不甩）：Chromium 的 VelocityTracker 在「最後一次移動到放手」超過 40ms
  // 時把放手速度當 0（kAssumePointerStoppedTime）⇒ 沒有甩動慣性。不停的話 CDP 的 touchMove
  // 幾乎同一時刻送達，算出來的放手速度離譜，本機實測甩動 8 秒以上都不結束（沒有 scrollend），
  // 期間任何 tap 都被拿去停甩動、不產生 click。
  await new Promise((r) => setTimeout(r, 100));
  // 停的這 100ms（好幾幀）裡拖動造成的 scroll 都已派發：這時有沒有捲過＝「拖動本身有沒有捲」。
  await page.evaluate(() => {
    const st = window.__touchDragScroll;
    if (st) st.dragScrolled = st.scrolled;
  });
  await s.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  try {
    // scroll 事件跟著 rendering update 派發：先過兩幀，免得還沒收到就判成「沒捲」。
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    // polling 'raf'：每幀叫一次 ⇒ quiet＝距上一個 scroll 過了幾幀。
    await page.waitForFunction(
      (quietFrames) => {
        const st = window.__touchDragScroll;
        if (!st || !st.scrolled || st.ended) return true;
        if (st.dragScrolled) return false;
        return ++st.quiet >= quietFrames;
      },
      QUIET_FRAMES,
      { timeout: settleTimeout, polling: 'raf' }
    );
  } catch (e) {
    throw new Error(`touchDrag：拖動捲了畫面，但 ${settleTimeout}ms 內沒等到 scrollend（甩動一直沒停）`);
  } finally {
    await page.evaluate(() => {
      const st = window.__touchDragScroll;
      if (st) st.off();
      window.__touchDragScroll = null;
    });
  }
}

module.exports = {
  tapAt,
  touchDrag,
  hoverFloatTools,
  cdp,
  textRect,
  dragSelectText,
  rightClickSelectedText,
  rightClickElement,
  rightClickPlainText,
  recordContextMenu,
  lastContextMenu,
  mousePress,
  mouseRelease,
  mouseWheel,
  pasteText,
  imeSetComposition,
  imeCommit,
  dragFiles,
  dropFiles,
  nextFrames,
  waitClickSettled,
  nextSingleClick,
};
