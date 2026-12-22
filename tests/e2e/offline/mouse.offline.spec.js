// 滑鼠功能重新設計（2026-08）的端到端守護 —— 離線重放，真瀏覽器、真渲染。
//
// 這裡鎖的東西 unit 抓不到：
//  * 提示帶的 CSS（pointer-events:none）與它跟可點區的像素對齊；
//  * 「連結／內嵌圖優先於左側退出」的實際 DOM 命中順序（含 a > span > span 的
//    雙色字 —— 舊的 isAnchorTarget 只往上找一層，那種字上會誤退出文章）；
//  * 總開關對中鍵與滾輪的 gate（改版前那兩個根本不看它）。
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const {
  findCassette,
  findCassettes,
  loadCassette,
  bootOffline,
  replayCassette,
  replayListCassette,
  waitScreenSettled,
  offlineImageProfile,
  waitPageDownIdle,
} = require('../helpers/replay');
const {
  startCapture,
  peekCapture,
  takeCapture,
  expectOnlyFence,
} = require('../helpers/capture');
const { nextFrames } = require('../helpers/real_input');
// 量座標前一律先等版面停：好讀長頁的行內預覽會在 scrollIntoView 之後才撐高。
// 判準與 helper 的單一來源在 helpers/layout.js（靜態掃描守護
// tests/unit/e2e_layout_settle.test.js）。
const {
  EDGE_PAGING_BLOCKERS,
  assertElementUnder,
  assertPlainTextUnder,
  plainLeftEdge,
  scrollIntoViewStable,
  stableCommentRow,
  waitPreviewsSettled,
  waitScrollStable,
} = require('../helpers/layout');

const article = findCassette('article');

// 「捲得動」是前提的那幾條測試專用的素材：**頁數最多的那一卷**（仍是「撿到什麼用
// 什麼」，不寫死檔名）。
//
// 為什麼不能沿用 article（檔名排序的第一卷，現為 ask-urlline-blank／2 頁）：逆境桶
// 下圖片全部 404 ⇒ 行內預覽佔位盒從 600px 塌到 65px（2026-09-22 實測），整份好讀長頁
// 只剩 1083px、可捲距離 353px —— **比一次翻頁的 22 列（660px）還短**。那條「上半／
// 下半＝捲動一頁」於是在 broken 桶退化成「捲到底」，`toBeGreaterThan(0)` 照樣綠，而
// 真正的翻頁量從來沒被驗過。素材短到貼著 `_scrollBy` 的下界時，任何幾十 px 的版面
// 抖動都會讓它靜默回 false（PageDown 什麼都不做，且 _kickPageDown 在 100% 時不送
// byte ⇒ 連「0 byte」斷言都還是綠的）。細節見 docs/offline-replay-testing.md。
const longArticle = findCassettes('article').sort(
  (a, b) => (b.meta.pages || 0) - (a.meta.pages || 0)
)[0];

// 「現場不存在」只在逆境圖片情境（慢／404／混合）下成立：cache 情境圖片秒回、素材固定，
// 現場一定在。從渲染結果決定 skip 的話，渲染一退化這條就變 skip、CI 照綠 ⇒ cache 下改成斷言。
function requireScene(ok, why) {
  if (ok) return;
  if (offlineImageProfile() !== 'cache') test.skip(true, why);
  expect(ok, `cache 情境下現場應該存在：${why}`).toBeTruthy();
}

const ARROW_LEFT = '\x1b[D';
const PAGE_UP = '\x1b[5~';
const PAGE_DOWN = '\x1b[6~';

// 一次左鍵點擊「處理完了」的訊號：滑鼠瀏覽開著時 mousedown 必立 dblclickTimer，
// 點擊的送出在 mouseup → click 的同一次派發內同步完成 ⇒ timer 清空時早已落地。
// 等的是 timer 本身，不是猜一個 > 350ms 的固定值（機器忙時 timer 會晚跑）。
const waitClickSettled = (page) =>
  page.waitForFunction(() => !window.__app.dblclickTimer, null, { timeout: 5000 });

// 終端機第 col 欄的畫面 x（取格子中心，避開邊界的 ±0.5 誤差）。
async function colX(page, col) {
  return page.evaluate((c) => {
    const left = window.__app.view.firstGridOffset.left;
    return parseFloat(left) + window.__app.view.chw * (c + 0.5);
  }, col);
}

// 終端機第 row 列的畫面 y（取格子中心）。
async function rowY(page, row) {
  return page.evaluate((r) => {
    const top = window.__app.view.firstGridOffset.top;
    return parseFloat(top) + window.__app.view.chh * (r + 0.5);
  }, row);
}

// 滑鼠移到 (col, row) 並回傳當下的可觀察狀態。
async function hoverCell(page, col, row) {
  const x = await colX(page, col);
  const y = await page.evaluate(
    (r) => {
      const top = window.__app.view.firstGridOffset.top;
      return parseFloat(top) + window.__app.view.chh * (r + 0.5);
    },
    row
  );
  await page.mouse.move(x, y);
  await nextFrames(page);
  return page.evaluate(() => ({
    band: document.getElementById('exitHintBand').classList.contains('active'),
    cursor: window.__app.buf.BBSWin.style.cursor,
    action: window.__app.buf.mouseAction,
  }));
}

// plainLeftEdge / stableCommentRow / assertElementUnder 都搬到 helpers/layout.js —— 這裡
// 原本各有一份，pusher_highlight.offline 也有一份（且始終沒補上 settle，是 50fa35c
// 那個 bug 的活體）。合併之後只剩一處判準，補強會同時生效。

const highlightedPushers = (page) =>
  page.evaluate(() =>
    Array.from(
      // 好讀長頁的列住在分塊 .screenChunk 裡（render/screen_chunk.js）。
      document.querySelectorAll('#mainContainer > .screenChunk > span[type="bbsrow"].pusherHighlight')
    ).map((el) => el.getAttribute('data-pusher'))
  );

// 找一張「左側留白整段蓋過左側退出帶」的內嵌圖，回傳一個落在那片留白裡、且仍在
// 退出帶之內的座標（取圖片的垂直中心，確定跟圖片同高）。找不到回 null。
//
// 自動開圖是延遲載入的：不捲進視野連 requestPreview() 都不會被呼叫 ⇒ 得逐段捲著找
// （同 image_gray.offline.spec.js#seekGrayableImage）。本 cassette 實測 slot 1210px、
// 圖 760px ⇒ 單側留白 225px ＝ 15 欄，而退出帶是 7 欄。
async function seekWidePadding(page) {
  const geom = await page.evaluate(() => {
    const s = document.querySelector('.main');
    return s ? { h: s.scrollHeight, ch: s.clientHeight } : null;
  });
  if (!geom) return null;
  const bandRight = await page.evaluate(
    () => document.getElementById('exitHintBand').getBoundingClientRect().right
  );
  const step = Math.max(200, geom.ch * 0.8);
  for (let top = 0; top <= geom.h; top += step) {
    await page.evaluate((t) => {
      document.querySelector('.main').scrollTop = t;
    }, top);
    await waitPreviewsSettled(page);
    const hit = await page.evaluate((right) => {
      for (const slot of document.querySelectorAll('.inlinePreviewSlot')) {
        const img = slot.querySelector('img.easyReadingImg');
        if (!img || !(img.offsetWidth > 0 && img.offsetHeight > 0)) continue;
        const sr = slot.getBoundingClientRect();
        const ir = img.getBoundingClientRect();
        // 留白得整段蓋過退出帶，否則量到的是「圖片真的在那幾欄」＝既有的圖片優先。
        if (ir.left <= right) continue;
        const y = ir.top + ir.height / 2;
        if (y < 0 || y > window.innerHeight) continue;
        return { x: Math.round(sr.left + 2), y: Math.round(y) };
      }
      return null;
    }, bandRight);
    if (hit) return hit;
  }
  return null;
}

test.describe('滑鼠（離線重放）', () => {
  if (!article) {
    test.skip('尚無 article cassette；先 yarn record:cassette', () => {});
  }

  test('文章左側：滑鼠靠近亮出提示帶，移開就熄；點下去送左方向鍵離開', async ({ page }) => {
    test.setTimeout(90000);
    await bootOffline(page, ptt);
    await ptt.applyPrefs(page, {
      enableEasyReading: true,
      useMouseBrowsing: true,
      mouseLeftClick: true,
      // 這一條測的是左側退出帶本身 ⇒ 把 2026-09 找回來的邊緣翻頁區關掉，讓
      // 「第 7 欄起沒有動作」維持成立（那一區另有自己的 describe）。
      mouseEdgePaging: false,
    });
    await replayCassette(page, article, { easyReading: true });

    // 左側 7 欄：帶子亮起 + 自訂指標（url(...)，括號要平衡才不會被 CSS 丟棄）
    const near = await hoverCell(page, 1, 10);
    expect(near.band).toBe(true);
    expect(near.action).toBe('exitArticle');
    expect(near.cursor).toMatch(/^url\(.+\)\s+\d+\s+\d+,\s*auto$/);

    // 第 7 欄起就沒有動作了
    const away = await hoverCell(page, 20, 10);
    expect(away.band).toBe(false);
    expect(away.action).toBe('none');
    expect(away.cursor).toBe('auto');

    // 點左側 → 真的送出左方向鍵
    const spot = await plainLeftEdge(page);
    await page.mouse.move(spot.x, spot.y);
    await nextFrames(page); // hover → mouseAction 更新
    // 探測點的 y 來自格子數學所以自己不會飄，但**底下的內容會**（上方預覽長高會把
    // 連結／預覽推進這一列）—— 連結與內嵌圖在 App.mouse_click 的優先權高過退出帶。
    await assertPlainTextUnder(page, spot.x, spot.y);
    await startCapture(page);
    await page.mouse.down();
    await page.mouse.up();
    await expect.poll(() => peekCapture(page)).toContain(ARROW_LEFT);
  });

  test('提示帶不吃滑鼠事件：底下的元素照樣是 elementFromPoint 的命中目標', async ({ page }) => {
    test.setTimeout(90000);
    await bootOffline(page, ptt);
    await ptt.applyPrefs(page, {
      enableEasyReading: true,
      useMouseBrowsing: true,
      mouseLeftClick: true,
    });
    await replayCassette(page, article, { easyReading: true });
    await waitPreviewsSettled(page);

    await hoverCell(page, 1, 10);
    const hit = await page.evaluate(() => {
      const band = document.getElementById('exitHintBand');
      const r = band.getBoundingClientRect();
      const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return {
        isBand: el === band,
        pointerEvents: getComputedStyle(band).pointerEvents,
      };
    });
    // pointer-events:none 少了的話，左側 7 欄的連結與圖片全部點不到。
    expect(hit.pointerEvents).toBe('none');
    expect(hit.isBand).toBe(false);
  });

  test('提示帶右緣＝可點區右緣（幾何與 clientToPos 同源）', async ({ page }) => {
    test.setTimeout(90000);
    await bootOffline(page, ptt);
    await ptt.applyPrefs(page, {
      enableEasyReading: true,
      useMouseBrowsing: true,
      mouseLeftClick: true,
    });
    await replayCassette(page, article, { easyReading: true });
    await waitPreviewsSettled(page);

    const probe = await page.evaluate(() => {
      const r = document.getElementById('exitHintBand').getBoundingClientRect();
      const app = window.__app;
      return {
        inside: app.clientToPos(r.right - 1, 200).col,
        outside: app.clientToPos(r.right + 1, 200).col,
        left: app.clientToPos(r.left + 1, 200).col,
      };
    });
    expect(probe.left).toBe(0);
    expect(probe.inside).toBe(6);
    expect(probe.outside).toBe(7);
  });

  // 真滑鼠 hover 到 selector 上 → 回傳點擊座標與當下的 mouseAction。
  // hover 路徑純看格子座標、不看 DOM ⇒ 這裡量到的就是「若點擊被當成終端機動作，會發生什麼」。
  async function hoverElement(page, selector) {
    // target=_blank 的連結被真點擊會開新分頁；離線測試不需要它。
    page.context().on('page', (p) => p.close().catch(() => {}));
    await scrollIntoViewStable(page, selector);
    const pt = await page.evaluate((sel) => {
      const el = document.querySelector(sel);
      const r = el.getClientRects()[0] || el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }, selector);
    await page.mouse.move(pt.x, pt.y);
    await nextFrames(page); // hover → mouseAction 更新
    const hit = await page.evaluate(
      ({ x, y, sel }) => {
        const at = document.elementFromPoint(x, y);
        const el = document.querySelector(sel);
        return at === el;
      },
      { x: pt.x, y: pt.y, sel: selector }
    );
    expect(hit, 'elementFromPoint 不是目標元素本身（版面位移，或量到的是外層）').toBe(true);
    return { pt, action: await page.evaluate(() => window.__app.buf.mouseAction) };
  }

  // 懸停預覽（原生畫面＋enablePicPreview；好讀下不開）：真滑鼠滑進圖片連結，預覽要
  // 貼著游標出現（OnHover 的 left＝clientX＋20）。座標的分支邏輯（mouseover 當下就記
  // 座標、非有限值退回 0）在 tests/unit/hover_preview_position.test.js。
  test('懸停預覽：滑進圖片連結，預覽貼著游標出現', async ({ page }) => {
    const errors = [];
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text());
    });
    await bootOffline(page, ptt);
    await ptt.applyPrefs(page, { enablePicPreview: true });
    await page.evaluate(() =>
      window.__app.onData('\x1b[2J\x1b[H' + '\x1b[5;10Hhttps://i.imgur.com/hover.jpg')
    );
    await expect(page.locator('#mainContainer a')).toHaveCount(1);

    const HOVER_SEL =
      '#mainContainer .previewSpinner, #mainContainer img[referrerpolicy="no-referrer"]';
    // 逆境桶（圖 404）下轉圈只會閃一下就換成「什麼都不畫」⇒ 輪詢 DOM 抓不到。改在
    // 掛上去的當下記下它的位置（MutationObserver 在 commit 後的 microtask 就會跑）。
    await page.evaluate((sel) => {
      window.__hoverLefts = [];
      new MutationObserver(() => {
        for (const el of document.querySelectorAll(sel)) {
          window.__hoverLefts.push(parseFloat(el.style.left));
        }
      }).observe(document.getElementById('mainContainer'), {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['style'],
      });
    }, HOVER_SEL);

    const box = await page.locator('#mainContainer a').boundingBox();
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x - 200, y + 100);
    await page.mouse.move(x, y, { steps: 6 });
    await assertElementUnder(page, x, y, 'A.y', { closest: 'a' });

    await expect
      .poll(() => page.evaluate(() => window.__hoverLefts.length))
      .toBeGreaterThan(0);
    const lefts = await page.evaluate(() => window.__hoverLefts);
    // 最後一次量到的位置貼著游標（中途的值可能是 steps 移動途中的座標）。
    expect(lefts.every(Number.isFinite), JSON.stringify(lefts)).toBe(true);
    expect(Math.abs(lefts[lefts.length - 1] - (x + 20))).toBeLessThanOrEqual(1);
    const hover = page.locator(HOVER_SEL);
    expect(errors.filter((t) => /NaN/.test(t))).toEqual([]);

    await page.mouse.move(x, y + 200);
    await expect(hover).toHaveCount(0);
  });

  // 素材裡的連結**沒有**任何一條真的有 a > span > span（2026-10 掃過全部 article
  // cassette）：以前用 `a.querySelector('span span')` 挑目標，外層那個 span 其實是 <a>
  // 之外的列節點 ⇒ 挑到的是 <a> 的直接子節點，舊的「只往上找一層」照樣認得 —— 這條
  // 從來沒測到它名字說的東西。改成自己畫一條：網址中段放一個前後半色不同的雙位元組字，
  // ColorSegmentBuilder 會把它包成 TwoColorWord（a > span > span）。
  //
  // 原生文章畫面（pageState 3、不進好讀）：下半部是邊緣翻頁的 PageDown 區，而原生模式
  // 的翻頁會**真的送 \x1b[6~ 上線** ⇒ 漏判成終端機動作時看得到 byte。
  test('連結優先於邊緣翻頁：點在連結內層 span（雙色字）上不會翻頁', async ({ page }) => {
    test.setTimeout(90000);
    await bootOffline(page, ptt);
    await ptt.applyPrefs(page, { useMouseBrowsing: true, mouseLeftClick: true });
    await page.evaluate(() => {
      const u2b = (str) => {
        let out = '';
        for (const ch of str) {
          const c = ch.charCodeAt(0);
          if (c < 0x80) { out += ch; continue; }
          out += String.fromCharCode(window.lib.u2bArray[2 * c]) +
            String.fromCharCode(window.lib.u2bArray[2 * c + 1]);
        }
        return out;
      };
      const zh = u2b('台');
      window.__app.onData(
        '\x1b[2J\x1b[H' + 'article body' +
        '\x1b[17;1H' + 'https://ex.com/' + zh[0] + '\x1b[1;33m' + zh[1] + '\x1b[m/x' +
        '\x1b[24;1H' +
        u2b('  瀏覽 第 1/2 頁 ( 50%)  目前顯示: 第 01~23 行  (y)回應(X%)推文(h)說明(←)離開 ')
      );
    });
    await expect.poll(() => page.evaluate(() => window.__app.buf.pageState)).toBe(3);
    const deep = await page.evaluate(() => {
      for (const a of document.querySelectorAll('#mainContainer a')) {
        const inner = a.querySelector(':scope span span');
        if (!inner) continue;
        inner.setAttribute('data-e2e-deep-link', '1');
        return inner.parentElement !== a;
      }
      return false;
    });
    expect(deep, '前提：畫面上有 a > span > span').toBe(true);

    const { action } = await hoverElement(page, '[data-e2e-deep-link]');
    expect(action, '前提：那一格若被當成終端機點擊會翻頁').toBe('pageDown');

    await startCapture(page);
    await page.mouse.down();
    await page.mouse.up();
    await waitClickSettled(page);
    const sent = await takeCapture(page);
    expect(sent).not.toContain(PAGE_DOWN);
    expect(sent).not.toContain(PAGE_UP);
    expect(sent).not.toContain(ARROW_LEFT);
  });

  test('內嵌預覽圖優先：點圖只切放大，不會翻頁或退出文章', async ({ page }) => {
    test.setTimeout(90000);
    await bootOffline(page, ptt);
    await ptt.applyPrefs(page, {
      enableEasyReading: true,
      useMouseBrowsing: true,
      mouseLeftClick: true,
      enablePicPreview: true,
    });
    await replayCassette(page, article, { easyReading: true });

    // 插槽只在好讀的文章頁畫（term_view：pageState 3 才帶 inlinePreview）。重放的
    // done 只代表 bytes 餵完，機器忙時好讀那一幀還沒畫出來，waitPreviewsSettled
    // 看到的是「沒有圖、版面也不動」就放行 ⇒ 先等插槽真的出現（auto-wait），
    // 等不到才是真的壞，訊息附 pageState 好分辨卡在哪一層。
    await expect
      .poll(
        () =>
          page.evaluate(() => ({
            slot: !!document.querySelector('#mainContainer .inlinePreviewSlot'),
            pageState: window.__app.buf.pageState,
          })),
        { timeout: 15000, message: '好讀長頁沒有任何內嵌預覽插槽' }
      )
      .toMatchObject({ slot: true });
    // 圖是延遲載入的：先把佔位盒捲進視窗、等它載完，再找畫出來的那張圖。
    await waitPreviewsSettled(page);
    const slot = await page.evaluate(() => {
      const el = document.querySelector('.inlinePreviewSlot');
      if (el) el.setAttribute('data-e2e-preview-slot', '1');
      return !!el;
    });
    // 插槽是佔位盒，跟圖片載不載得到無關；素材有圖片連結 ⇒ 一定要有。
    expect(slot, '好讀長頁沒有任何內嵌預覽插槽').toBe(true);
    await scrollIntoViewStable(page, '[data-e2e-preview-slot]');
    const img = await page.evaluate(() => {
      const el = Array.from(
        document.querySelectorAll('[data-e2e-preview-slot] img.hyperLinkPreview')
      ).find((im) => im.offsetWidth > 0 && im.offsetHeight > 0);
      if (!el) return false;
      el.setAttribute('data-e2e-preview-img', '1');
      return true;
    });
    // 逆境桶（404／慢）下圖不會畫出來 ⇒ 沒有可點的圖，這條的現場不存在。
    requireScene(img, '這個圖片情境下預覽圖沒有畫出來');

    const { action } = await hoverElement(page, '[data-e2e-preview-img]');
    // 前提：漏判成終端機點擊時**看得到後果**（捲動或送鍵）。翻頁要往有空間的方向。
    const room = await page.evaluate(() => {
      const m = document.querySelector('.main');
      return { up: m.scrollTop > 0, down: m.scrollTop < m.scrollHeight - m.clientHeight - 1 };
    });
    const observable =
      action === 'exitArticle' ||
      (action === 'pageUp' && room.up) ||
      ((action === 'pageDown' || action === 'end') && room.down);
    expect(observable, `前提：mouseAction=${action} 在此捲動位置有可觀察的後果 ${JSON.stringify(room)}`).toBe(true);

    const enlarged = () =>
      page.evaluate(() =>
        document.getElementById('mainContainer').classList.contains('imagesEnlarged')
      );
    const before = await enlarged();
    const scrollBefore = await page.evaluate(() => document.querySelector('.main').scrollTop);
    await startCapture(page);
    await page.mouse.down();
    await page.mouse.up();
    // 「只切放大」：點圖的那個動作確實發生了（先等它，下面的「沒送 ←」才有意義）。
    await expect.poll(enlarged).toBe(!before);
    expect(await takeCapture(page)).not.toContain(ARROW_LEFT);
    // 沒有被翻頁捲走。放大本身靠 scroll anchoring 不動 scrollTop（實測 0px）；容忍
    // 一列以內。**不可放寬到「幾列」**：翻頁撞到頂只會捲剩下的距離（實測 235px ≈ 8 列），
    // 放寬到 10 列時拿掉 isPreviewTarget 這條照樣是綠的。
    const scrollAfter = await waitScrollStable(page, '.main');
    const chh = await page.evaluate(() => window.__app.view.chh);
    expect(Math.abs(scrollAfter - scrollBefore)).toBeLessThan(chh);
  });

  // 2026-09 回報：有圖時左側退出點擊區幾乎點不到。.inlinePreviewSlot 是**整列寬**的
  // 區塊（沒有 width 宣告，逐層繼承 .main 的 chw*80+10px），圖片卻是 max-width:39em
  // ＋ margin:auto 置中 ⇒ 直式圖／小圖左右各留下數十欄空白。那片空白以前也被
  // isPreviewTarget 當成「點在預覽上」⇒ App.mouse_click 第 5 條直接 return。
  // 而 hover 路徑**純看格子座標、完全不看 DOM** ⇒ 提示帶照亮、指標照樣是 back，
  // 點下去 0 byte —— affordance 在說謊。
  //
  // 修法是 CSS 的 pointer-events 收斂（宣告本身由 tests/unit/preview_pointer_events_css
  // 靜態守護，那是「改壞了也不會有其他測試紅」的那種）；真幾何只有這裡量得到。
  // 上面那條「內嵌預覽圖優先」守的是相反方向 —— 它用 dispatchEvent 直接打在 slot 上
  // （不經 hit-test），守的是「PREVIEW_CLICK_SELECTOR 這道安全網還在」。
  test('圖片左右留白不算預覽：那裡的左側退出照樣送左方向鍵', async ({ page }) => {
    test.setTimeout(90000);
    await bootOffline(page, ptt);
    await ptt.applyPrefs(page, {
      enableEasyReading: true,
      useMouseBrowsing: true,
      mouseLeftClick: true,
      enablePicPreview: true,
    });
    await replayCassette(page, article, { easyReading: true });
    await waitPreviewsSettled(page);

    const spot = await seekWidePadding(page);
    requireScene(!!spot, 'cassette 裡沒有左右留白寬於退出帶的內嵌圖');

    // 座標在圖片之外、退出帶之內。改動前 elementFromPoint 會回 .inlinePreviewSlot
    // （它在 helpers/layout.js 的 OVERRIDING_SEL 裡）⇒ 這一行就先紅。
    await assertPlainTextUnder(page, spot.x, spot.y);

    await page.mouse.move(spot.x, spot.y);
    await nextFrames(page); // hover → mouseAction 更新
    expect(await page.evaluate(() => window.__app.buf.mouseAction)).toBe('exitArticle');

    await startCapture(page);
    await page.mouse.down();
    await page.mouse.up();
    await expect
      .poll(() => peekCapture(page), '提示帶亮著、指標是 back，點下去卻 0 byte')
      .toContain(ARROW_LEFT);
  });

  test('左鍵功能關閉：沒有提示帶、沒有自訂指標、點了不送鍵', async ({ page }) => {
    test.setTimeout(90000);
    await bootOffline(page, ptt);
    await ptt.applyPrefs(page, {
      enableEasyReading: true,
      useMouseBrowsing: true,
      mouseLeftClick: false,
    });
    await replayCassette(page, article, { easyReading: true });

    const near = await hoverCell(page, 1, 10);
    expect(near.band).toBe(false);
    expect(near.cursor).toBe('auto');

    const spot = await plainLeftEdge(page);
    await page.mouse.move(spot.x, spot.y);
    await nextFrames(page); // hover → mouseAction 更新
    // 探測點的 y 來自格子數學所以自己不會飄，但**底下的內容會**（上方預覽長高會把
    // 連結／預覽推進這一列）—— 連結與內嵌圖在 App.mouse_click 的優先權高過退出帶。
    await assertPlainTextUnder(page, spot.x, spot.y);
    await startCapture(page);
    await page.mouse.down();
    await page.mouse.up();
    await waitClickSettled(page);
    expect(await takeCapture(page)).not.toContain(ARROW_LEFT);
  });

  test('總開關關閉：中鍵與滾輪一併失效（改版前這兩個不受它管）', async ({ page }) => {
    test.setTimeout(90000);
    await bootOffline(page, ptt);
    await replayCassette(page, article, { easyReading: false });
    await ptt.applyPrefs(page, {
      enableEasyReading: false,
      useMouseBrowsing: false,
      mouseMiddleClick: 2, // 左方向鍵
      mouseWheel: 1, // 上下頁
    });

    // 中鍵與滾輪的 handler 都是同步送出。中鍵：mouse.up 回來時派發已完成；滾輪：
    // page.mouse.wheel **不等**事件派發 ⇒ 自己數 wheel 事件真的到了頁面才算做完。
    await page.evaluate(() => {
      window.__wheels = 0;
      window.addEventListener('wheel', () => window.__wheels++, true);
    });
    const exercise = async () => {
      await startCapture(page);
      await page.evaluate(() => {
        window.__wheels = 0;
      });
      await page.mouse.move(300, 300);
      await page.mouse.down({ button: 'middle' });
      await page.mouse.up({ button: 'middle' });
      await page.mouse.wheel(0, -120);
      await page.mouse.wheel(0, 120);
      await expect.poll(() => page.evaluate(() => window.__wheels)).toBe(2);
    };

    await exercise();
    // 對照組：同一個畫面上鍵盤必定送得出去 ⇒ 記帳有接上，且前面若有漏網 byte 會排在它前面。
    await expectOnlyFence(page, () => page.locator('#t').press('x'), 'x', '總開關關閉');

    // 關閉時 mouse_scroll 是裸 return（不 preventDefault）＝把滾輪交還瀏覽器。
    // 前提是原生模式根本沒有可捲距離，否則畫面會被捲走。
    const scrollable = await page.evaluate(() => {
      const de = document.documentElement;
      const main = window.__app.view.mainDisplay;
      return {
        page: de.scrollHeight - de.clientHeight,
        main: main.scrollHeight - main.clientHeight,
      };
    });
    expect(scrollable.page).toBeLessThanOrEqual(0);
    expect(scrollable.main).toBeLessThanOrEqual(0);

    // 打開總開關後兩者都活過來
    await ptt.applyPrefs(page, { useMouseBrowsing: true });
    await exercise();
    await expect(async () => {
      const on = await peekCapture(page);
      expect(on).toContain(ARROW_LEFT); // 中鍵
      expect(on).toContain(PAGE_UP);
      expect(on).toContain(PAGE_DOWN);
    }).toPass();
  });

  test('好讀長頁捲到中段後，左側帶仍覆蓋整個視窗高度且點擊仍退出', async ({ page }) => {
    test.setTimeout(90000);
    await bootOffline(page, ptt);
    await ptt.applyPrefs(page, {
      enableEasyReading: true,
      useMouseBrowsing: true,
      mouseLeftClick: true,
    });
    await replayCassette(page, article, { easyReading: true });

    await waitPreviewsSettled(page);
    await page.evaluate(() => {
      window.__app.view.mainDisplay.scrollTop = 400;
    });
    // 捲動會把新的佔位盒帶進「接近視野」而觸發載入 ⇒ 量帶子幾何前要重新等穩。
    await waitPreviewsSettled(page);

    // clientToPos 會把 row clamp 進 0..rows-1，所以視窗內任何 y、只要 col<7 都是離開。
    for (const row of [0, 12, 22]) {
      const s = await hoverCell(page, 2, row);
      expect(s.action).toBe('exitArticle');
      expect(s.band).toBe(true);
    }

    const covers = await page.evaluate(() => {
      const r = document.getElementById('exitHintBand').getBoundingClientRect();
      const win = document.getElementById('BBSWindow').getBoundingClientRect();
      return Math.abs(r.height - win.height) < 2 && Math.abs(r.top - win.top) < 2;
    });
    expect(covers).toBe(true);
  });

  // 2026-08 回報：推文區的左側退出區點不到。data-pusher 掛在**整列**上，而
  // App.mouse_click 的 pusher 分支走在滑鼠瀏覽 gate 之前 ⇒ 推文列的 cols 0-6
  // 一律被 pusher 高亮吃掉，退出手勢在整個推文區失效。
  // 推文可點區（issue #56，取代防誤觸開關）預設「內容起 → 內容止」：左側還給退出帶、
  // 右側（IP／日期／時間）還給邊緣翻頁；起訖可在設定頁改。
  test.describe('推文列的可點區（點擊範圍）', () => {
    const boot = async (page, prefs) => {
      await bootOffline(page, ptt);
      await ptt.applyPrefs(page, {
        enableEasyReading: true,
        useMouseBrowsing: true,
        mouseLeftClick: true,
        // 合併會把整個 run 包成一個 div（懸掛縮排、多行），逐列的欄位幾何不成立。
        mergeSameAuthorComments: false,
        ...prefs,
      });
      await replayCassette(page, article, { easyReading: true });
    };

    test('預設：推文列左側＝離開文章，不會變成 pusher 高亮', async ({ page }) => {
      test.setTimeout(90000);
      await boot(page, {});

      const row = await stableCommentRow(page);
      await page.mouse.move(row.leftX, row.y);
      await nextFrames(page); // hover → mouseAction 更新
      await assertElementUnder(page, row.leftX, row.y, row.pusher, {
        closest: '[data-pusher]',
        attribute: 'data-pusher',
      });
      expect(await page.evaluate(() => window.__app.buf.mouseAction)).toBe(
        'exitArticle'
      );

      await startCapture(page);
      await page.mouse.down();
      await page.mouse.up();
      await expect.poll(() => peekCapture(page)).toContain(ARROW_LEFT);
      expect(await highlightedPushers(page)).toEqual([]);
    });

    test('預設：點推文內容＝同作者高亮，且不會離開文章；hover 是 pointer', async ({ page }) => {
      test.setTimeout(90000);
      await boot(page, {});

      const row = await stableCommentRow(page);
      await page.mouse.move(row.contentX, row.y);
      await nextFrames(page); // hover → mouseAction 更新
      // 指標＝點下去會發生的事：可點區裡是 pointer，沒有退出帶／翻頁的提示。
      expect(await page.evaluate(() => window.__app.buf.BBSWin.style.cursor)).toBe('pointer');
      expect(await page.evaluate(() => window.__app.buf.mouseAction)).toBe('none');
      // 點擊前再確認一次指標底下還是同一列：版面若在量測之後又位移，這裡會直接說出
      // 「預期 X、實際 Y」，而不是讓斷言退化成看不出原因的「高亮 0 列」。
      await assertElementUnder(page, row.contentX, row.y, row.pusher, {
        closest: '[data-pusher]',
        attribute: 'data-pusher',
      });
      await startCapture(page);
      await page.mouse.down();
      await page.mouse.up();

      // 先等高亮真的上了，下面的「沒送 ←」才有意義。
      await expect.poll(async () => (await highlightedPushers(page)).length).toBeGreaterThan(0);
      expect(await takeCapture(page)).not.toContain(ARROW_LEFT);
      const on = await highlightedPushers(page);
      on.forEach((p) => expect(p).toBe(row.pusher));
    });

    test('預設：推文列右側（日期欄）＝邊緣翻頁，不會變成 pusher 高亮', async ({ page }) => {
      test.setTimeout(90000);
      await boot(page, { mouseEdgePaging: true });

      const row = await stableCommentRow(page);
      expect(row.tailX, '素材的推文列應量得到日期欄').not.toBeNull();
      await page.mouse.move(row.tailX, row.y);
      await nextFrames(page);
      await assertElementUnder(page, row.tailX, row.y, row.pusher, {
        closest: '[data-pusher]',
        attribute: 'data-pusher',
      });
      expect(['pageUp', 'pageDown']).toContain(
        await page.evaluate(() => window.__app.buf.mouseAction)
      );
      await page.mouse.down();
      await page.mouse.up();
      await nextFrames(page);
      expect(await highlightedPushers(page)).toEqual([]);
    });

    test('起點＝推文者、終點＝時間：整條推文列（含左側與日期）都觸發同作者高亮', async ({ page }) => {
      test.setTimeout(90000);
      await boot(page, { mousePushClickStart: 'author', mousePushClickEnd: 'time' });

      // 日期欄同樣算可點（終點＝時間）。
      const row = await stableCommentRow(page);
      expect(row.tailX).not.toBeNull();
      await page.mouse.move(row.tailX, row.y);
      await nextFrames(page);
      expect(await page.evaluate(() => window.__app.buf.BBSWin.style.cursor)).toBe('pointer');

      // 左側：取 id 的第一格（col 3，在退出帶 0-6 內）——使用者選了推文者起點，推文高亮贏。
      const idX = await colX(page, 3);
      await page.mouse.move(idX, row.y);
      await nextFrames(page); // hover → mouseAction 更新
      await assertElementUnder(page, idX, row.y, row.pusher, {
        closest: '[data-pusher]',
        attribute: 'data-pusher',
      });
      expect(await page.evaluate(() => window.__app.buf.BBSWin.style.cursor)).toBe('pointer');
      // 退出提示帶不可亮著（affordance 不說謊）。
      expect(
        await page.evaluate(() =>
          document.getElementById('exitHintBand').classList.contains('active')
        )
      ).toBe(false);

      await startCapture(page);
      await page.mouse.down();
      await page.mouse.up();

      // 先等高亮真的上了，下面的「沒送 ←」才有意義。
      await expect.poll(async () => (await highlightedPushers(page)).length).toBeGreaterThan(0);
      expect(await takeCapture(page)).not.toContain(ARROW_LEFT);
      const on = await highlightedPushers(page);
      on.forEach((p) => expect(p).toBe(row.pusher));
    });

    // 推文區塊行距（commentBlockSpacing，預設開）的 margin-top 不屬於任何推文元素 ⇒
    // 指標在兩則推文中間時事件目標是 #mainContainer，曾被當成「不在推文上」而變成
    // 上下頁。空隙要跟著最近那一則推文走（App._pusherAt），unit 守在 pusher_click_range_dom。
    test('兩則推文中間的行距空隙＝推文高亮，不是翻頁', async ({ page }) => {
      test.setTimeout(90000);
      await boot(page, { mouseEdgePaging: true });
      await waitPreviewsSettled(page, { timeout: 60000 });

      // 相鄰兩則推文（同一個分塊 .screenChunk 裡的直系兄弟），下面那則內容至少兩格。
      const found = await page.evaluate(() => {
        const rows = document.querySelectorAll('#mainContainer > .screenChunk > span[type="bbsrow"][data-pusher]');
        for (const el of rows) {
          const prev = el.previousElementSibling;
          if (!prev || !prev.matches('span[type="bbsrow"][data-pusher]')) continue;
          const col = Number(el.getAttribute('data-pusher-col'));
          const end = Number(el.getAttribute('data-pusher-end'));
          if (!(col > 7) || !(end > col + 1)) continue;
          if (el.style.visibility === 'hidden' || prev.style.visibility === 'hidden') continue;
          el.setAttribute('data-e2e-gap-row', '1');
          return { col: col, pusher: el.getAttribute('data-pusher') };
        }
        return null;
      });
      requireScene(found, '素材裡找不到相鄰的兩則推文');
      await scrollIntoViewStable(page, '[data-e2e-gap-row="1"]');

      const x = await colX(page, found.col);
      // 空隙裡靠下面那則的一點（margin 是它的，round(0.55em) 至少好幾 px）。
      const y = await page.evaluate(
        () => document.querySelector('[data-e2e-gap-row="1"]').getBoundingClientRect().top - 2
      );
      // 前提：這一點真的是空隙（不是任何推文元素）。好讀長頁的列住在分塊裡
      // （render/screen_chunk.js），空隙的事件目標是那個塊。
      expect(
        await page.evaluate(([px, py]) => {
          const h = document.elementFromPoint(px, py);
          return h.id === 'mainContainer' || h.classList.contains('screenChunk');
        }, [x, y])
      ).toBe(true);

      await page.mouse.move(x, y);
      await nextFrames(page);
      expect(await page.evaluate(() => window.__app.buf.mouseAction)).toBe('none');
      expect(await page.evaluate(() => window.__app.buf.BBSWin.style.cursor)).toBe('pointer');

      // 好讀的翻頁是本地捲動（不送鍵），所以「沒翻頁」改看捲動位置沒動。
      const scrollBefore = await page.evaluate(() => window.__app.view.mainDisplay.scrollTop);
      await page.mouse.down();
      await page.mouse.up();
      await expect.poll(async () => (await highlightedPushers(page)).length).toBeGreaterThan(0);
      (await highlightedPushers(page)).forEach((p) => expect(p).toBe(found.pusher));
      expect(await page.evaluate(() => window.__app.view.mainDisplay.scrollTop)).toBe(scrollBefore);
    });
  });

  // 合併推文塊（同作者連推一則一行，懸掛縮排）照位置比照：每一行內容結尾以右是翻頁區，
  // 不是整行到底都算推文。非末行的內容後面**沒有**空白字元 ⇒ 點那裡的事件目標是外層
  // 容器，行號要用 y 找（App.pusherClickRangeOf）。unit 守在 pusher_click_range_dom。
  test.describe('合併推文塊的可點區（逐行比照）', () => {
    // stock-end：rz2x 七連推合成一塊（comment_merge.offline 指名斷言的同一卷）。
    const stockEnd = findCassettes('article').find((a) => a.__file === 'stock-end.json');
    test.skip(!stockEnd, '缺 stock-end cassette');
    test('非首行：內容＝高亮＋pointer；內容右側空白＝翻頁、不高亮', async ({ page }) => {
      test.setTimeout(90000);
      await bootOffline(page, ptt);
      await ptt.applyPrefs(page, {
        enableEasyReading: true,
        useMouseBrowsing: true,
        mouseLeftClick: true,
        mouseEdgePaging: true,
        mergeSameAuthorComments: true,
      });
      await replayCassette(page, stockEnd, { easyReading: true });
      await waitPreviewsSettled(page, { timeout: 60000 });

      const found = await page.evaluate(() => {
        const rows = document.querySelectorAll(
          '#mainContainer .mergedCommentBlock span[type="bbsrow"][data-pusher]'
        );
        for (const el of rows) {
          const ends = (el.getAttribute('data-pusher-end') || '').split(',').map(Number);
          const col = Number(el.getAttribute('data-pusher-col'));
          const dateEnd = Number(el.getAttribute('data-pusher-date-end'));
          const lines = el.querySelectorAll('[data-type="bbsline"]');
          // 第 2 行起（非首行，沒有前綴）挑一行：內容 ≥2 格、沒有連結（連結優先於推文
          // 高亮，是另一條規則）、內容右側到日期之間有空白可點。
          for (let i = 1; i < ends.length && i < lines.length; ++i) {
            if (!(ends[i] > col + 1) || !(dateEnd - 3 > ends[i])) continue;
            if (lines[i].querySelector('a')) continue;
            // 整塊（7 則＋預覽圖）可能比視窗高 ⇒ 只把這一行捲進來。
            lines[i].setAttribute('data-e2e-line2', '1');
            return { col: col, end: ends[i], pusher: el.getAttribute('data-pusher') };
          }
        }
        return null;
      });
      requireScene(found, '素材裡找不到「非首行、純文字、右側有空白」的合併推文行');

      // 合併塊的 row 不是 #mainContainer 直系子層 ⇒ 不能用 highlightedPushers。
      const anyHighlighted = () =>
        page.evaluate(() =>
          Array.from(document.querySelectorAll('#mainContainer .pusherHighlight')).map(
            (el) => el.getAttribute('data-pusher')
          )
        );
      await scrollIntoViewStable(page, '[data-e2e-line2="1"]');
      // 該行的 y（每則一個 bbsline）。
      const lineY = () =>
        page.evaluate(() => {
          const r = document.querySelector('[data-e2e-line2="1"]').getBoundingClientRect();
          return (r.top + r.bottom) / 2;
        });

      // 內容右側空白（內容結尾 +1 格，仍在日期之前）＝翻頁區。
      let y = await lineY();
      const blankX = await colX(page, found.end + 1);
      await page.mouse.move(blankX, y);
      await nextFrames(page);
      expect(['pageUp', 'pageDown']).toContain(
        await page.evaluate(() => window.__app.buf.mouseAction)
      );
      expect(await page.evaluate(() => window.__app.buf.BBSWin.style.cursor)).not.toBe(
        'pointer'
      );
      // 點下去不高亮（翻頁在好讀是捲動，捲完再量下一點）。
      await page.mouse.down();
      await page.mouse.up();
      // 等雙擊判定窗口過去：否則下一下會被當成雙擊（瀏覽器選字 ⇒ 推文分支跳過）。
      await waitClickSettled(page);
      await nextFrames(page);
      expect(await anyHighlighted()).toEqual([]);

      // 內容第一格 ＝ 推文可點區：pointer、點了高亮同一人。
      await scrollIntoViewStable(page, '[data-e2e-line2="1"]');
      y = await lineY();
      const contentX = await colX(page, found.col);
      await page.mouse.move(contentX, y);
      await nextFrames(page);
      await assertElementUnder(page, contentX, y, found.pusher, {
        closest: '[data-pusher]',
        attribute: 'data-pusher',
      });
      await assertPlainTextUnder(page, contentX, y);
      expect(await page.evaluate(() => window.__app.buf.BBSWin.style.cursor)).toBe('pointer');
      await page.mouse.down();
      await page.mouse.up();
      await expect.poll(async () => (await anyHighlighted()).length).toBeGreaterThan(0);
      (await anyHighlighted()).forEach((p) => expect(p).toBe(found.pusher));
    });
  });

  // 「列表左緣離開」2026-08 重新加回（當初移除是因為舊版 15 種動作完全沒有提示；
  // 提示帶＋back 指標補上之後 affordance 問題已解決）。見 docs/mouse.md。
  test.describe('列表的左側退出帶', () => {
    // 用 list cassette 才畫得出真的看板列表（article cassette 送 ← 在離線重放
    // 下沒有回應，畫面會停在文章上）。
    const listCassette = loadCassette('cchat-list-nav');

    const bootList = async (page, prefs) => {
      await bootOffline(page, ptt);
      await ptt.applyPrefs(page, {
        enableEasyReading: false,
        enableEasyReadingList: false,
        useMouseBrowsing: true,
        mouseLeftClick: true,
        ...prefs,
      });
      await replayListCassette(page, listCassette);
      await waitScreenSettled(page);
      const ps = await page.evaluate(() => window.__app.buf.pageState);
      expect(ps, '重放後應停在看板列表').toBe(2);
    };

    test('原生列表：左緣亮提示帶 ＋ back 指標；點下去送左方向鍵', async ({
      page,
    }) => {
      test.setTimeout(90000);
      await bootList(page);

      const near = await hoverCell(page, 1, 10);
      expect(near.band).toBe(true);
      expect(near.action).toBe('exit');
      expect(near.cursor).toMatch(/^url\(.+\)\s+\d+\s+\d+,\s*auto$/);

      // 第 7 欄起就不是退出帶了（那裡是一般的列表可點區）。
      const away = await hoverCell(page, 40, 10);
      expect(away.band).toBe(false);
      expect(away.action).not.toBe('exit');

      await hoverCell(page, 1, 10);
      await startCapture(page);
      await page.mouse.down();
      await page.mouse.up();
      await expect.poll(() => peekCapture(page)).toContain(ARROW_LEFT);
    });

    test('列表起點改成推文數也一樣成立（固定手勢，不是欄位判定）', async ({ page }) => {
      test.setTimeout(90000);
      await bootList(page, { mouseListClickStart: 'push' });

      const near = await hoverCell(page, 1, 10);
      expect(near.action).toBe('exit');
      expect(near.band).toBe(true);
    });

    // 列表不滿一頁（同標題列表、搜尋結果）：下面整片空列的左緣也要能退出。素材＝upstream
    // 原始碼產的「搜尋標題」流程，result 幀只有一篇文章。
    test('原生列表不滿一頁：空列的左緣也亮提示帶，點下去送左方向鍵', async ({ page }) => {
      const fx = require('../../unit/fixtures/ptt_src_screens/search_refine.json');
      await bootOffline(page, ptt);
      await ptt.applyPrefs(page, {
        enableEasyReadingList: false,
        useMouseBrowsing: true,
        mouseLeftClick: true,
      });
      for (const frame of fx.frames.slice(0, fx.frames.findIndex((x) => x.name === 'result') + 1))
        await page.evaluate((d) => window.__app.onData(d), frame.bytes);
      await waitScreenSettled(page, { 2: '編號', 23: '系列文章' });
      expect(await page.evaluate(() => window.__app.buf.isLineEmpty(12))).toBe(true);

      const away = await hoverCell(page, 40, 12);
      expect(away).toMatchObject({ band: false, action: 'none' });
      expect(await hoverCell(page, 1, 12)).toMatchObject({ band: true, action: 'exit' });

      await startCapture(page);
      await page.mouse.down();
      await page.mouse.up();
      await expect.poll(() => peekCapture(page)).toContain(ARROW_LEFT);
    });
  });
  // ── 邊緣點擊翻頁（2026-09 找回原版的四個區域）──────────────────────────────
  //
  // unit 抓不到的三件事：真的送出去的 byte（原生）／真的捲動（好讀）、提示帶與
  // 可點區的像素對齊、以及「功能鍵按鈕仍然贏過整列翻頁區」這條元素層優先權。
  test.describe('邊緣點擊翻頁', () => {
    const listCassette2 = loadCassette('cchat-list-nav');
    const HOME = '\x1b[1~';
    const END = '\x1b[4~';

    const bootNativeList = async (page, prefs) => {
      await bootOffline(page, ptt);
      await ptt.applyPrefs(page, {
        enableEasyReading: false,
        enableEasyReadingList: false,
        useMouseBrowsing: true,
        mouseLeftClick: true,
        mouseEdgePaging: true,
        ...prefs,
      });
      await replayListCassette(page, listCassette2);
      await waitScreenSettled(page);
      expect(await page.evaluate(() => window.__app.buf.pageState)).toBe(2);
    };

    // 素材預設用 longArticle：這個 describe 的文章測試全都在量「一次翻頁捲了多少」
    // 或「捲到文末」，可捲距離不足就沒有現場（見 longArticle 的說明）。
    const bootArticle = async (page, prefs) => {
      await bootOffline(page, ptt);
      await ptt.applyPrefs(page, {
        enableEasyReading: true,
        useMouseBrowsing: true,
        mouseLeftClick: true,
        mouseEdgePaging: true,
        ...prefs,
      });
      await replayCassette(page, longArticle, { easyReading: true });
      // longArticle（stock-end）是截斷卷：喂完後好讀的 PageDown 沒人回，watchdog 會在
      // ~620ms 後重送一次 —— 落進下面點擊的擷取窗就變成「點一下送了 ESC[6~」。
      await waitPageDownIdle(page);
    };

    const edgeBand = (page) =>
      page.evaluate(() => {
        const el = document.getElementById('edgeHintBand');
        const r = el.getBoundingClientRect();
        return {
          active: el.classList.contains('active'),
          left: r.left,
          right: r.right,
          top: r.top,
          bottom: r.bottom,
        };
      });

    // 連續點擊之間**必須等雙擊窗口關閉**：mouse_down 在 dblclickTimer 還活著時會立
    // SkipMouseClick（雙擊選詞不可以順便翻兩頁，見 App.setDblclickTimer）。少等的話
    // 第二下之後全部被吞掉，看起來像功能壞了。等的是 timer 本身清空，不是猜一個
    // 「> 350ms」的固定值：機器忙時 timer 會晚於 350ms 才跑，固定 sleep 就壓不住。
    // 點擊的送出在 mouseup → click 的同一次派發內同步完成，窗口關閉時早已落地。
    const clickAt = async (page, x, y) => {
      await page.mouse.move(x, y);
      await nextFrames(page);
      // 擷取窗裡只能有這一下點擊的 byte：好讀的翻頁 watchdog 還在待命 ⇒ 它隨時會自己重送
      // PageDown（截斷卷的卷尾），斷言就看運氣。先等 waitPageDownIdle。
      expect(
        await page.evaluate(() => (window.__app.easyReading || {})._watchdogTimer ?? null),
        '擷取前好讀的 PageDown watchdog 還在待命（boot 後沒等 waitPageDownIdle）'
      ).toBeNull();
      await startCapture(page);
      await page.mouse.down();
      await page.mouse.up();
      await waitClickSettled(page);
      return takeCapture(page);
    };

    // 好讀長頁上一個「真的會走到 buf.mouseAction」的點。排除清單是
    // helpers/layout.js 的 EDGE_PAGING_BLOCKERS —— App.mouse_click 在讀 mouseAction
    // 之前就 return 的每一種目標（連結／內嵌預覽／我們自己的浮動 button／推文列的
    // pusher 高亮）。**這裡原本只排 a 與 .inlinePreviewSlot**，少掉的那幾種點下去
    // 會觸發別的功能，而斷言只看得到「沒捲動」這個沉默的 0。
    //
    // 呼叫端必須先 waitPreviewsSettled：座標本身出自格子數學（不會飄），但**底下的
    // 內容會飄**，量完到點下去之間還會位移（見 helpers/layout.js 檔頭）。
    const plainPointInHalf = (page, half) =>
      page.evaluate(
        ({ h, blockers }) => {
          const view = window.__app.view;
          const top = parseFloat(view.firstGridOffset.top);
          const left = parseFloat(view.firstGridOffset.left);
          const rows = window.__app.buf.rows;
          const mid = Math.floor(rows / 2);
          const range = [];
          if (h === 'up') for (let r = 2; r <= mid; ++r) range.push(r);
          else for (let r = mid + 1; r <= rows - 2; ++r) range.push(r);
          for (const r of range) {
            const y = top + view.chh * (r + 0.5);
            for (const c of [40, 30, 50, 20, 60, 70]) {
              const x = left + view.chw * (c + 0.5);
              const el = document.elementFromPoint(x, y);
              if (!el || !el.closest) continue;
              if (el.closest(blockers)) continue;
              return { x, y, row: r, col: c };
            }
          }
          return null;
        },
        { h: half, blockers: EDGE_PAGING_BLOCKERS }
      );

    // 好讀長頁的捲動幾何。產品端用的是同一組數字：
    // easy_reading._scrollBy 捲得動的條件是 `scrollTop < mainContainer.clientHeight
    // - chh * rows`（那條下界是刻意的產品決策，見 easy_reading.js 的長註解），
    // 一次翻頁是 chh * _turnPageLines。
    const scrollGeometry = (page) =>
      page.evaluate(() => {
        const v = window.__app.view;
        const m = document.querySelector('.main');
        return {
          scrollTop: m.scrollTop,
          maxScroll: m.scrollHeight - m.clientHeight,
          scrollByFloor: v.mainContainer.clientHeight - v.chh * window.__app.buf.rows,
          pageStep: v.chh * window.__app.easyReading._turnPageLines,
          chh: v.chh,
        };
      });

    // 「上半／下半翻頁」這組測試的前提：這份長頁在**當前 profile** 下真的捲得動一整頁。
    // 逆境桶會讓佔位盒塌陷 ⇒ 素材不夠長時整條測試會退化成「捲到底」，而沉默地通過。
    const assertScrollable = async (page) => {
      const g = await scrollGeometry(page);
      expect(
        g.maxScroll,
        '此 profile 下整份好讀長頁的可捲距離（' +
          Math.round(g.maxScroll) +
          'px）不足一次翻頁（' +
          Math.round(g.pageStep) +
          'px）——「捲動一頁」的前提不成立，換更長的素材，不要把斷言放寬成 >0'
      ).toBeGreaterThan(g.pageStep);
      return g;
    };

    // 邊緣區的一下點擊，**每一步都有具名斷言**。沉默的 0 有四種來源（連結／預覽／
    // 浮動鈕／pusher 早退、mouseAction 沒算到、版面在量完之後位移、捲不動），全部
    // 壓成同一個 `scrollTop === 0` 就沒人查得出是哪一種。
    const clickEdgeRegion = async (page, point, expectAction) => {
      await page.mouse.move(point.x, point.y);
      // 等**內容條件**而不是固定 60ms：mouseAction 是 hover 當下由 mouse_regions
      // 算出來寫進 termBuf 的，機器忙時那一幀可能還沒跑到。
      await expect
        .poll(() => page.evaluate(() => window.__app.buf.mouseAction), { timeout: 5000 })
        .toBe(expectAction);
      // 點下去之前再確認一次指標底下仍是純文字（量完到點下去之間版面又動了的話，
      // 這裡會直接說出來，而不是讓下游退化成 0）。
      await assertPlainTextUnder(page, point.x, point.y, { sel: EDGE_PAGING_BLOCKERS });
      return clickAt(page, point.x, point.y);
    };

    test('原生列表：頂列 Home／底列 End／右緣上下半翻頁，送的是真的按鍵序列', async ({
      page,
    }) => {
      test.setTimeout(90000);
      await bootNativeList(page);

      // 頂列（標題列）＝ Home。row 1 是功能鍵提示列，刻意避開。
      expect(await clickAt(page, await colX(page, 40), await rowY(page, 0))).toContain(
        HOME
      );
      // 底列＝ End。點在狀態列右側的空白處（功能鍵按鈕自己有元素層 listener）。
      expect(await clickAt(page, await colX(page, 76), await rowY(page, 23))).toContain(
        END
      );
      // 右緣：上半上一頁、下半下一頁。
      expect(await clickAt(page, await colX(page, 70), await rowY(page, 6))).toContain(
        PAGE_UP
      );
      expect(await clickAt(page, await colX(page, 70), await rowY(page, 20))).toContain(
        PAGE_DOWN
      );
    });

    // PgUp／PgDn 區面積太大（文章內是整片上下半），半透明帶子會蓋住內文 ⇒ 只留
    // 自訂指標、不畫帶子（mouse_regions.visibleHintBand）。區域與點擊行為不變。
    test('右緣 PgUp／PgDn 區：動作照舊，但不畫提示帶', async ({ page }) => {
      test.setTimeout(90000);
      await bootNativeList(page);

      for (const [row, action] of [
        [6, 'pageUp'],
        [20, 'pageDown'],
      ]) {
        await page.mouse.move(await colX(page, 70), await rowY(page, row));
        await expect
          .poll(() => page.evaluate(() => window.__app.buf.mouseAction), { timeout: 5000 })
          .toBe(action);
        expect((await edgeBand(page)).active).toBe(false);
      }
    });

    test('Home 提示帶與可點區逐格對齊（整列寬，離開頂列就熄）', async ({ page }) => {
      test.setTimeout(90000);
      await bootNativeList(page);

      await page.mouse.move(await colX(page, 40), await rowY(page, 0));
      await expect
        .poll(() => page.evaluate(() => window.__app.buf.mouseAction), { timeout: 5000 })
        .toBe('home');
      const band = await edgeBand(page);
      expect(band.active).toBe(true);

      // 帶子右緣就是行尾：往內 2px 仍是 Home。
      await page.mouse.move(band.right - 2, await rowY(page, 0));
      await nextFrames(page);
      expect(await page.evaluate(() => window.__app.buf.mouseAction)).toBe('home');

      // 帶子下緣往下 2px ⇒ 不再是 Home 區，帶子也要熄掉（row 1 是 PgUp，不畫帶子）。
      await page.mouse.move(await colX(page, 40), band.bottom + 2);
      await nextFrames(page);
      expect(await page.evaluate(() => window.__app.buf.mouseAction)).not.toBe('home');
      expect((await edgeBand(page)).active).toBe(false);
    });

    test('提示帶 pointer-events:none —— 不得擋掉底下的任何點擊', async ({ page }) => {
      test.setTimeout(90000);
      await bootNativeList(page);
      expect(
        await page.evaluate(
          () =>
            getComputedStyle(document.getElementById('edgeHintBand')).pointerEvents
        )
      ).toBe('none');
    });

    test('功能鍵按鈕仍然贏過翻頁區（元素層 listener 先跑）', async ({ page }) => {
      test.setTimeout(90000);
      await bootNativeList(page, { mouseFunctionKeys: true });

      const key = await page.evaluate(() => {
        const a = document.querySelector('#mainContainer a.fnKey');
        if (!a) return null;
        const r = a.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      // 素材固定 ⇒ 功能鍵按鈕一定在；找不到是渲染壞了。
      expect(key, '這一幀沒有功能鍵按鈕').toBeTruthy();

      const sent = await clickAt(page, key.x, key.y);
      // 送出去的是那顆按鍵本身，翻頁序列一個都不能混進去。
      expect(sent).not.toContain(PAGE_UP);
      expect(sent).not.toContain(HOME);
      expect(sent).not.toContain(END);
      expect(sent.length).toBeGreaterThan(0);
    });

    test('pref 關掉 ⇒ 一格都沒有邊緣區（退回找回之前的行為）', async ({ page }) => {
      test.setTimeout(90000);
      await bootNativeList(page, { mouseEdgePaging: false });

      await page.mouse.move(await colX(page, 70), await rowY(page, 6));
      await nextFrames(page);
      expect((await edgeBand(page)).active).toBe(false);
      expect(await page.evaluate(() => window.__app.buf.mouseAction)).not.toMatch(
        /^page/
      );
      expect(await clickAt(page, await colX(page, 40), await rowY(page, 0))).not.toContain(
        HOME
      );
    });

    test('文章好讀：上半／下半＝捲動一頁，底列＝捲到文末，0 byte 送給 PTT', async ({
      page,
    }) => {
      test.setTimeout(90000);
      await bootArticle(page);
      await waitPreviewsSettled(page);

      const scrollTop = () =>
        page.evaluate(() => Math.round(document.querySelector('.main').scrollTop));
      await page.evaluate(() => {
        document.querySelector('.main').scrollTop = 0;
      });
      // **歸零本身是一次捲動** ⇒ 會觸發新一輪 lazy mount／unmount（行內預覽的
      // near/far IntersectionObserver），整份長頁的高度還會再變一次。量座標之前
      // 一定要再等一次終局，否則量到的是還在動的版面。
      await waitPreviewsSettled(page);
      const geom = await assertScrollable(page);

      // 下半 ⇒ 往下捲**整整一頁**，而且**不送 byte 給 PTT**（好讀的語意是捲動）。
      // 捲動量寫死成 chh * _turnPageLines 而不是「> 0」：這一條是刻意的 ——
      // scrollTop 是同步賦值（沒有平滑捲動），量到的就該是那個數；放寬成 >0 會讓
      // 「其實只捲到底」「其實捲了別的量」都靜默通過。
      const down = await plainPointInHalf(page, 'down');
      expect(down, '找不到可點的純文字處（下半）').not.toBeNull();
      expect(await clickEdgeRegion(page, down, 'pageDown')).toBe('');
      await expect.poll(scrollTop, { timeout: 5000 }).toBe(Math.round(geom.pageStep));

      // 上半 ⇒ 捲回去（同樣一整頁 ⇒ 回到頂）。
      await waitPreviewsSettled(page);
      const up = await plainPointInHalf(page, 'up');
      expect(up, '找不到可點的純文字處（上半）').not.toBeNull();
      expect(await clickEdgeRegion(page, up, 'pageUp')).toBe('');
      await expect.poll(scrollTop, { timeout: 5000 }).toBe(0);

      // 底列 ⇒ 捲到文末（與鍵盤 End 同一條路：easy_reading._scrollBottom，
      // `scrollTop = scrollHeight`）。
      //
      // 比的是**點擊當下**的 maxScroll，不是事後再量一次：捲到文末會把文末那幾個
      // 行內預覽帶進視野 ⇒ 掛載 ⇒ 長頁再長高 ⇒ 事後量到的 maxScroll 必定大於 End
      // 執行時的值，拿它比就永遠差一截（實測：長素材在一般桶下就會紅）。長高是
      // 延遲載入的副作用，不屬於 End 的語意。
      const beforeEnd = await scrollGeometry(page);
      const end = { x: await colX(page, 40), y: await rowY(page, 23) };
      expect(await clickEdgeRegion(page, end, 'end')).toBe('');
      await expect
        .poll(scrollTop, { timeout: 5000 })
        .toBeGreaterThan(beforeEnd.maxScroll - 5);
    });

    test('文章好讀：左側退出帶贏過底列 End（帶子亮著就得是離開）', async ({
      page,
    }) => {
      test.setTimeout(90000);
      await bootArticle(page);

      const at = await hoverCell(page, 2, 23);
      expect(at.action).toBe('exitArticle');
      expect(at.band).toBe(true);
    });

    // 第三條 render 分支：列表好讀（buffer）。它的點擊**永遠不會**走到 action
    // switch —— App.mouse_click 提早分流給 ListSession，所以邊緣區在那裡另外接了
    // 一次，而且吃的是**螢幕列號**（body 的 row 是整段序列的 index）。
    test('列表好讀：右緣下半＝下一頁、頂列＝Home，交易照走不破封閉互動', async ({
      page,
    }) => {
      test.setTimeout(120000);
      await bootOffline(page, ptt);
      await ptt.applyPrefs(page, {
        useMouseBrowsing: true,
        mouseLeftClick: true,
        mouseEdgePaging: true,
      });
      await replayListCassette(page, listCassette2);
      await page.waitForFunction(() => window.__app.buf.pageState === 2);
      await ptt.applyPrefs(page, {
        enableEasyReadingList: true,
        easyReadingListPrefetchCount: 200,
      });
      await page.waitForFunction(
        () =>
          window.__app.listSession &&
          window.__app.listSession.state === 'active' &&
          window.__app.buf.listRenderMode === 'buffer',
        null,
        { timeout: 20000 }
      );

      // **位置一律用序列 index（getListView().cursorPos）**：_selectedNum 在置底文
      // 上是 null，拿它當位置會在「翻到列表尾端」時退化成 null vs null 的假斷言。
      const pos = () =>
        page.evaluate(() => {
          const ls = window.__app.listSession;
          const v = ls.getListView();
          return {
            cursor: v ? v.cursorPos : -1,
            len: v ? v.seq.length : 0,
            state: ls.state,
            mode: window.__app.buf.listRenderMode,
          };
        });
      // 交易在途時 ListSession 會吞掉按鍵並給提示（v5 封閉互動）⇒ 等它閒下來再動，
      // 不用固定 timeout（慢速桶下那是必紅的寫法）。
      const settle = () =>
        page.waitForFunction(
          () =>
            window.__app.commandQueue.idle &&
            window.__app.listSession.state === 'active',
          null,
          { timeout: 20000 }
        );

      await settle();
      const before = await pos();
      expect(before.len).toBeGreaterThan(5);

      // 右緣下半（螢幕列 20）＝下一頁：游標往序列後面走。
      await clickAt(page, await colX(page, 70), await rowY(page, 20));
      await expect
        .poll(async () => (await pos()).cursor, { timeout: 15000 })
        .toBeGreaterThan(before.cursor);
      const afterPgDn = await pos();
      // 封閉互動沒有被繞過：session 還活著、畫面還是它在畫。
      expect(afterPgDn.state).toBe('active');
      expect(afterPgDn.mode).toBe('buffer');

      // 頂列＝Home。**它不是本地瞬移**：ListSession 的 home/end 一律走 server 交易
      // （list_session._requestHome，2026-09-05 定案），所以離線重放下落點不會動 ——
      // 這裡鎖的是「那一下真的變成 session 的 jump-home 交易」，也就是走了
      // CommandQueue 而不是繞過它裸送 byte。
      await settle();
      await startCapture(page);
      await page.mouse.move(await colX(page, 40), await rowY(page, 0));
      await nextFrames(page);
      await page.mouse.down();
      await page.mouse.up();
      await expect
        .poll(
          () =>
            page.evaluate(() => {
              const q = window.__app.commandQueue;
              return q.inFlightKind || (window.__sentLog || []).join('');
            }),
          { timeout: 15000 }
        )
        .toMatch(/jump-home|\x1b\[1~/);
      const afterHome = await pos();
      expect(afterHome.state).toBe('active');
      expect(afterHome.mode).toBe('buffer');
    });

    // 「拖捲軸不會翻頁」在 mouse_scrollbar.offline.spec.js（要拿掉 --hide-scrollbars，
    // 那是 worker 級設定，只能放檔案頂層）。
  });
});

