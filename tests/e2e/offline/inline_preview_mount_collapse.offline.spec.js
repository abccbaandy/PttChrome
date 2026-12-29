// 自動開圖佔位盒：掛載那一刻高度不得塌陷（離線重放回歸）。使用者回報與根因見
// easy_reading_scroll_jump.offline.spec.js 檔頭；那支驗症狀（連按 PgUp 的位移），這支驗機制。
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const { loadCassette, bootOffline, replayCassette } = require('../helpers/replay');
const { waitPreviewsSettled, waitRectStable } = require('../helpers/layout');
const { setPageImageProfile } = require('../helpers/offline_images');
const { TOP_OF, walkDown } = require('../helpers/article_walk');

// 有 9 張圖、放大後總高夠長，走到底時前段幾張會被卸載。
const article = loadCassette('stock-end');

const MEDIA_IN_SLOT = 'img.easyReadingImg, video.easyReadingVideo, iframe, .videoFacade';

// = LAZY_MOUNT_MARGIN_PX（src/js/lazy_media.js）。測試一端不能 import 那個 ESM
// 模組（spec 是 CJS），所以抄成常數，並由 tests/unit/e2e_lazy_margin_constant.test.js
// 靜態守護「兩邊一致」——產品端調大這個邊界時，本測試挑候選的死角也必須跟著變大。
const MOUNT_MARGIN_PX = 1500;
// 候選 slot 要離「掛載邊界」再遠一點，才不會踩在邊界上（次像素、捲動容器夾值）。
const OUT_OF_MOUNT_RANGE_SLACK_PX = 200;

// 點視野內任一張已載入的圖 ⇒ 切換放大／縮小。回傳有沒有點到。
const clickAnyLoadedImg = (page) =>
  page.evaluate(() => {
    const img = Array.from(
      document.querySelectorAll('img.hyperLinkPreview')
    ).find((im) => im.offsetWidth > 0 && im.offsetHeight > 0);
    if (!img) return false;
    img.click();
    return true;
  });

// 捲到底。整趟放大態走完之後**明確**回到一個決定性的位置：點縮小那一下會讓整頁高度
// 塌掉好幾倍，最終的 scrollTop 是瀏覽器的 scroll anchoring 決定的，測試不該拿它當前提
// （同一份素材本機恆為 6824，CI 上顯然落在別處 ⇒ 上方一個候選都不剩）。
async function gotoBottom(page) {
  await page.evaluate(() => {
    const s = document.querySelector('.main');
    s.scrollTop = s.scrollHeight;
  });
  await waitPreviewsSettled(page);
}

// 用倍率列把整頁切到「倍率」尺寸模式（真 hover＋click，同 image_zoom.offline.spec.js
// 的 revealBar：倍率列平時 visibility:hidden，要 hover 圖片上緣左側才浮現）。
// 目標取視野內最後一張已載入的圖，把它的上緣捲到視窗頂。
async function zoomInHere(page) {
  const IMG = '[data-e2e-zoom-target]';
  const marked = await page.evaluate(() => {
    const imgs = Array.from(document.querySelectorAll('img.hyperLinkPreview')).filter(
      (im) => im.offsetWidth > 0 && im.offsetHeight > 0
    );
    const img = imgs[imgs.length - 1];
    if (!img) return false;
    img.setAttribute('data-e2e-zoom-target', '1');
    img.scrollIntoView({ block: 'start' });
    return true;
  });
  if (!marked) return false;
  await waitPreviewsSettled(page);
  await waitRectStable(page, IMG);
  const box = await page.locator(IMG).boundingBox();
  await page.locator(IMG).hover({ position: { x: Math.round(box.width / 4), y: 8 } });
  await page
    .locator('.inlinePreviewSlot', { has: page.locator(IMG) })
    .locator('.previewZoomBar > .previewZoomIn')
    .click();
  await waitPreviewsSettled(page);
  return page.evaluate(() =>
    document.getElementById('mainContainer').classList.contains('imagesZoomed')
  );
}

// 「已卸載＋只剩替身盒頂著」而且**保證不會自己掛回來**的佔位盒。
// 三個條件缺一不可（缺了就抓不到 bug，只是靜默變成恆綠）：
//   a. 內容層是空的 ⇒ 真的卸載了。只看「沒有媒體」不夠：預載會讓視野外的盒子先掛上，
//      'slow' 情境下它在讀取中（還沒有媒體、替身盒頂著）—— 挑到它就量不到掛載那一幀；
//   b. spacer 沒有 inline min-height ⇒ 當下尺寸模式那格從沒量過，高度純靠替身盒；
//   c. 整個 slot 落在「視野 + LAZY_MOUNT_MARGIN_PX」之外 ⇒ 它在原地不會被 near
//      observer 掛回來。少了 c 就會挑到邊界上的 slot：在慢一點的機器上它早就掛回來、
//      圖也載好了（本地 fixture 秒回）⇒ 條件 a 反過來把它刷掉。
// 一律回傳整張表，失敗時直接印出來（不必再猜「素材太短」是哪一種太短）。
const pickGhostOnlySlot = (page) =>
  page.evaluate(
    ({ topOfSrc, mediaSel, margin }) => {
      const topOf = eval(topOfSrc);
      const scroller = document.querySelector('.main');
      const limit = scroller.scrollTop - margin;
      const table = [];
      let chosen = null;
      const slots = Array.from(document.querySelectorAll('.inlinePreviewSlot'));
      for (let i = slots.length - 1; i >= 0; --i) {
        const s = slots[i];
        const spacer = s.querySelector('.inlinePreviewSpacer');
        const ghost = s.querySelector('.inlinePreviewGhost');
        const y = topOf(s);
        const row = {
          i: i,
          y: Math.round(y),
          h: s.offsetHeight,
          media: !!s.querySelector(mediaSel),
          mounted: s.querySelector('.inlinePreviewContent').childNodes.length > 0,
          minHeight: spacer ? spacer.style.minHeight : null,
          ghostHeight: ghost ? ghost.offsetHeight : null,
        };
        table.push(row);
        if (chosen) continue;
        if (row.media || row.mounted) continue;
        if (row.minHeight) continue;
        if (!(row.ghostHeight >= 200)) continue;
        if (y + row.h > limit) continue;
        chosen = row;
        window.__slotSamples = [s.offsetHeight];
        window.__slotRO = new ResizeObserver(() => {
          window.__slotSamples.push(s.offsetHeight);
        });
        window.__slotRO.observe(s);
      }
      table.reverse();
      return {
        ok: !!chosen,
        chosen: chosen,
        scrollTop: Math.round(scroller.scrollTop),
        limit: Math.round(limit),
        slots: table,
      };
    },
    { topOfSrc: TOP_OF, mediaSel: MEDIA_IN_SLOT, margin: MOUNT_MARGIN_PX + OUT_OF_MOUNT_RANGE_SLACK_PX }
  );

// ---------------------------------------------------------------------------
// 掛載那一幀不得塌陷（**這條就是 bug 的機制，舊碼必紅**）。
//
// 動線是 §3 case 1 的同型：某些圖在**目前的尺寸模式**下從沒被量到高度（pinned 為空），
// 卸載後只剩替身盒頂著。往回捲時舊碼在 mount() 當下先把替身盒拿掉、再放進「讀取中…」
// 指示器 ⇒ slot 從 ~570px 掉到 ~56px。（原本用 normal 模式；延遲載入的預載／遲滯邊界
// 修好之後 stock-end 太短，normal 做不出候選，改用倍率模式，見測試本體開頭。）
// 那一次塌陷（實測 438px ＝ 一次 PgUp 的 76.6%）就是使用者「PgUp 捲不上去」的量。
//
// 用 ResizeObserver 逐幀採樣而不是事後量一次：事後量到的是已經撐回來的值 ⇒ 恆綠。
//
// **每一個捲動位置都由素材決定、不由載入節奏決定**（見 gotoBottom／zoomInHere）：
// 這條測試的前提（找得到「只剩替身盒」的佔位盒）本身就是被那些位置決定的，起點一飄
// 前提就會落空，紅的還是一句看不出原因的「素材太短」。
//
// **掛載那一刻的圖一定要慢**：'cache' 下圖片秒回，mount 到真圖佔到版面之間跨不過一次排版 ⇒ 中間態根本
// 不存在，斷言恆綠。實測（2026-09-05，把 syncGhost 的判準改回舊碼的「有沒有掛載」當突變）：cache 下 3/3 綠、
// samples 全程 [600,600]；slow 下 3/3 紅、samples 是 600,65,600,65… —— 65px 就是「讀取中…」指示器，
// 那串來回正是使用者說的「來回跳」。
// 前面的準備動線只要求每張圖都載入過（每一步都等到終局才往下走），圖回得快慢不影響最後的狀態 ⇒ 準備時用
// 'cache'，量測前才換成 'slow'。整趟都慢的話，光等圖就要 90 秒（2026-12-29 以前）。
// 情境由本 spec 自己指定，跟 project 無關 ⇒ **不放進** playwright.config.js 的 ADVERSE_IMAGE_SPECS（只會原封不動再跑一次）。
test('往回捲時佔位盒掛載：高度不得塌陷（替身盒讓位給讀取中指示器）', async ({ page }) => {
  await bootOffline(page, ptt, { imageProfile: 'cache' });
  await ptt.applyPrefs(page, {
    enableEasyReading: true,
    enablePicPreview: true,
  });
  await replayCassette(page, article, { easyReading: true });
  await waitPreviewsSettled(page);

  // 「某尺寸模式從沒量過、又已經卸載」的佔位盒要靠模式切換做出來，而延遲載入會預載
  // 視野 ± LAZY_MOUNT_MARGIN_PX、離開 LAZY_UNMOUNT_MARGIN_PX 才卸載 ⇒ 重放時（圖還沒
  // 撐開、整篇很短）前段的盒子早就在 normal 下量過了，normal 不可能有候選。改用第三種
  // 模式「倍率」：
  // 1. 文末點放大，放大態由頂走到底 —— 每張圖都在放大態載入過（量到 aspect），離文末
  //    超過卸載邊界的前段幾張在走到底時被卸載。
  await gotoBottom(page);
  expect(await clickAnyLoadedImg(page), '文末應有可點的圖來切換放大').toBe(true);
  await waitPreviewsSettled(page);
  expect(
    await page.evaluate(() =>
      document.getElementById('mainContainer').classList.contains('imagesEnlarged')
    )
  ).toBe(true);
  await walkDown(page);

  // 2. 就地（文末）點縮小、再按倍率 ＋。前段那幾張全程卸載著，倍率那格從沒量過。
  expect(await clickAnyLoadedImg(page), '縮小前視野內應有可點的圖').toBe(true);
  await waitPreviewsSettled(page);
  expect(
    await page.evaluate(() =>
      document.getElementById('mainContainer').classList.contains('imagesEnlarged')
    )
  ).toBe(false);
  expect(await zoomInHere(page), '文末應能用倍率列切到倍率模式').toBe(true);

  // 3. 捲到底（決定性的觀察位置），再找一個「已卸載、只剩替身盒頂著、而且遠在掛載
  //    邊界之外」的佔位盒，在它身上裝 ResizeObserver 逐幀記高度。
  await gotoBottom(page);
  const target = await pickGhostOnlySlot(page);
  expect(
    target.ok,
    '找不到「已卸載＋只剩替身盒」的佔位盒 ⇒ 抓不到這個 bug。' +
      `scrollTop=${target.scrollTop}、候選須整個落在 y+h ≤ ${target.limit}，` +
      `佔位盒現況：${JSON.stringify(target.slots)}`
  ).toBe(true);

  // 掛載那一刻的圖必須真的走一次（'slow' 的）網路：它在放大態走過時已經載入過，
  // Chromium 的記憶體快取會讓同一個 URL 的 <img> 在一幀內就佔到版面 ⇒ 「讀取中」那段
  // 中間態根本不存在，把 syncGhost 改回舊判準也照樣綠（實測 samples 全程 743）。
  // 關快取之後同一個突變穩定塌到 65px 撐 5.2 秒。
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });

  setPageImageProfile(page, 'slow');

  // 4. 捲回去讓它進入掛載範圍。
  await page.evaluate((y) => {
    document.querySelector('.main').scrollTop = Math.max(0, y - 200);
  }, target.chosen.y);
  await waitPreviewsSettled(page);

  const samples = await page.evaluate(() => {
    window.__slotRO.disconnect();
    return window.__slotSamples;
  });
  const min = Math.min(...samples);
  console.log(
    `[mount-collapse] ${JSON.stringify({
      ghostHeight: target.chosen.ghostHeight,
      before: target.chosen.h,
      min,
      samples: samples.slice(0, 12),
    })}`
  );
  // 舊碼：mount() 先 removeGhost() ⇒ 掉到「讀取中…」指示器的高度（~56px）。
  // 新碼：替身盒住在 spacer 裡，疊層取 max ⇒ 全程維持替身盒的高度。
  expect(
    min,
    `掛載過程中佔位盒一度塌到 ${min}px（替身盒 ${target.chosen.ghostHeight}px）` +
      '⇒ 讀者會被整整推走那一截'
  ).toBeGreaterThanOrEqual(Math.round(target.chosen.ghostHeight * 0.9));
});
