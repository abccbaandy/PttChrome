// 好讀自動開圖的延遲載入佔位盒（原 src/components/LazyInlinePreview.jsx 的純 JS 版）。
//
// 決策與門檻仍在 src/js/lazy_media.js（純函式、unit 守護，一字未改），這裡只負責
// 觀察與掛載/卸載。
//
// 關鍵：**沒進入視野就連 requestPreview() 都不呼叫** —— 它一被呼叫就開始解析網址
// （imgur 無副檔名的還會發兩個 HEAD 探測），單純給 <img> 加 loading="lazy" 攔不到。
//
// 兩個共用的 IntersectionObserver（**root ＝ 捲動容器 `.main`**，見 scrollRoot）：
//   near — rootMargin LAZY_MOUNT_MARGIN_PX  → 相交即掛載
//   far  — rootMargin LAZY_UNMOUNT_MARGIN_PX → 不相交即卸載（釋放已解碼的點陣圖）
// 兩個邊界之間是遲滯區，避免在邊界來回捲動時反覆重載。
// root 不可省略（省略＝隱式 root viewport）：rootMargin 只擴 root，祖先捲動容器 `.main`
// 的裁切照算 ⇒ 兩個 margin 實際≈0，捲到才開始載、捲出就卸（往回捲重新下載／解碼）。
// 守護 tests/e2e/offline/lazy_preview_margin.offline.spec.js。
//
// **ImagePreviewer 仍是 React**（唯一留在核心畫面裡的 React 葉子島）：一張圖進視野
// 才開一個 root、捲遠就 unmount，同時存活的數量是「視野內」等級，不在每幀熱路徑上。
// 佔位盒本身（含替身盒 ghost）是純 JS —— 它每一列都有，才是熱路徑。
//
// ---- 疊層佔位：DOM 結構與硬不變量（2026-09）----
// 每個 slot 固定長這樣：
//   .inlinePreviewSlot        display:grid（靜態 CSS，runtime 永不寫 inline style）
//     .inlinePreviewContent   React root／真圖／讀取中指示器都在這層
//     .inlinePreviewSpacer    佔位高度（min-height）＋卸載期／載入中的替身盒
// 兩層疊在同一個 grid area ⇒ slot 高度 = **max**(內容, 佔位)，不是相加。
//
// **硬不變量：`.inlinePreviewSlot` 與 `.inlinePreviewContent` 在 runtime 一律不得被
// 寫 inline style。** 它們是捲動錨點的祖先（讀者停在圖片中間時錨點就在這裡面），
// 改動 min-height/height/padding/margin/position/transform 任一項都會命中 CSS Scroll
// Anchoring 的 suppression trigger ⇒ 瀏覽器當幀放棄補償上方內容的高度變化 ⇒ 讀者被
// 整整推走一次塌陷量。實測 438px ＝ 一次 PgUp 的 76.6%，兩張圖就吃掉一整次 PgUp
// （使用者回報「多圖時 PgUp 捲不上去、甚至來回跳」的根因）。佔位高度一律寫在
// spacer（**兄弟**節點，不是祖先）上。同理不要在捲動期間對 .main 寫 transform。
// 長頁的捲動位置全部交給瀏覽器內建的 scroll anchoring —— 實測它在 .main 上涵蓋得比
// 自己算更全面（連 transform:scale 與整批節點重建都涵蓋）。
//
// 疊層還順帶收掉兩個坑：
//   1. **掛載當下不再塌陷**：舊版 mount() 先拿掉替身盒、再放進「讀取中」指示器
//      （494 → 56），現在替身盒住在 spacer 裡，取 max ⇒ 全程維持原高度，直到真圖
//      佔到版面才讓位（syncGhost 的判準因此從「有沒有掛載」改成「內容裡有沒有真的
//      佔到版面的媒體」）。
//   2. 量內容高度不必再「拿掉自己的 min-height 再放回去」：content 永遠沒有 inline
//      style，量到的就是純內容高度，舊版那種「過期偏大的值自我增強成永久假空白」
//      的路徑隨結構消失。
//
// ---- 量測結果為什麼要放 module 級（2026-08）----
// pinned/aspect 原本只活在 slot 的閉包裡，節點被 disposeNode 收掉就一起沒了。可是
// **任何會改動 annotationsKey 的操作都走全量重建**（AI 校正逐筆回填最頻繁，一篇文章
// 數十次；還有圖文並排、黑名單、樓號、字級…）⇒ 重建出來的 slot 是全新物件、
// 佔位高度歸零 ⇒ 整份長頁的圖片佔位盒同時塌陷，再等 IntersectionObserver → mount
// → onLoad → ResizeObserver 這串非同步流程才撐回來（症狀：閃爍、閱讀位置往下跳）。
// 所以量到的東西改存在以 href 為鍵的 module 級 memo，重建的 slot 第一幀就有高度。
//
// memo 存兩種量測，**有效範圍不同**，不可混為一談：
//   aspect（媒體原尺寸）— 與版面寬度**無關**。替身盒套的是跟真圖同一組 CSS
//     （.easyReadingImg + --ghost-w + aspect-ratio），寬度換了高度自己會跟著算對
//     （含 .mergedImageCol 的窄欄）⇒ 可以無條件跨重建、跨文章重用。
//   pinned（分尺寸模式的實測高度）— 只在**版面寬度不變**時成立。字級／視窗 resize
//     與圖文並排切換都會改寬度 ⇒ 由 invalidateInlinePreviewHeights() 清掉（見該函式）。
import React from "react";
import ImagePreviewer, {
  forgetPreviewFailure,
  isLinkCardUrl,
  isPreviewableUrl,
  requestPreview,
} from "../components/ImagePreviewer";
import {
  needsTapToLoad,
  onImageLoadGateChange,
  rememberLoaded,
  unlockAllImages,
  unlockImage,
} from "../js/image_load_gate";
import { renderInto, unmountFrom } from "../js/react_root";
import { markLinkCardWanted } from "../js/link_card";
import { i18n } from "../js/i18n";
import { isAndroidApp } from "../js/android_bridge";
import { diag, diagActive, diagMeasuring } from "../js/diag";
import { el } from "./dom";
import {
  LAZY_MEDIA_SELECTOR,
  LAZY_MOUNT_MARGIN_PX,
  LAZY_UNMOUNT_MARGIN_PX,
  nextLazyState,
  recordSlotAspect,
  recordSlotHeight,
  slotFloorHeight,
} from "../js/lazy_media";
import {
  formatZoomLabel,
  isMaxImageZoom,
  isMinImageZoom,
  zoomFromSizeMode,
} from "../js/image_zoom";

const callbacks = new WeakMap();
// root → { root, near, far }。實務上只有一個 `.main`；root 為 null（找不到捲動容器，
// 例如 unit 測試直接掛在 body）走隱式 root，行為等同沒有捲動容器的頁面。
let observerPairs = new Map();

// 媒體載入完成／尺寸改變時把高度記進當下模式那一格，這樣「還沒在這個模式下卸載過」
// 的圖也有高度可用（見 lazy_media.recordSlotHeight 的時機說明）。
let sizeObserver = null;
const sizeCallbacks = new WeakMap();

// 每個 slot 節點的解除觀察函式（destroy 用）。
const slotTeardown = new WeakMap();
const sizeTeardown = new WeakMap();

// ---------------------------------------------------------------- 量測 memo
// href → { pinned, aspect }。跨 slot 重建、跨文章保留（同一張圖再看到就直接有正確
// 佔位）。Map 的插入順序即 LRU 順序：命中時 delete+set 刷新，超過上限刪最舊的。
const sizeMemo = new Map();
export const SIZE_MEMO_MAX = 500;

function recallSize(href) {
  const entry = sizeMemo.get(href);
  if (!entry) return null;
  sizeMemo.delete(href);
  sizeMemo.set(href, entry);
  return entry;
}

function rememberSize(href, pinned, aspect) {
  let entry = sizeMemo.get(href);
  if (entry) {
    sizeMemo.delete(href);
    entry.pinned = pinned;
    entry.aspect = aspect;
  } else {
    entry = { pinned: pinned, aspect: aspect };
  }
  sizeMemo.set(href, entry);
  if (sizeMemo.size > SIZE_MEMO_MAX) {
    sizeMemo.delete(sizeMemo.keys().next().value);
  }
}

// ------------------------------------------------------- 單張圖的暫時性灰階
// 使用者動線：把某張圖轉灰階 → 用瀏覽器內建的「以圖找圖」查。灰階是 CSS filter
// （render-time 效果，不動圖片位元組）—— 本地產不出真正灰階的位元組：預覽圖全是
// 跨網域、又刻意帶 referrerPolicy="no-referrer" 且沒有 crossorigin 屬性，畫進
// canvas 會被 taint、toBlob() 直接 throw；補 crossorigin="anonymous" 則會讓大量
// 圖床改為載入失敗。
//
// 狀態放 module 級、以 href 為鍵，理由同上面的 sizeMemo：**任何改動 annotationsKey
// 的操作都會整份重建 slot**（AI 校正逐筆回填一篇文章就數十次），存在閉包裡的話
// 灰階會在使用者眼前自己跳回原彩。生命週期比照 imagesEnlarged：同篇 page-down
// 保留、換文章／退出再進由 ScreenController 清掉（clearInlinePreviewGray）。
// 刻意**不做成 pref**（比照 imagesEnlarged／mergeCaption，純 runtime 切換），
// 也刻意不進 annotationsKey（不改變任何一列的標註）。
const grayHrefs = new Set();

// 換文章的唯一入口（呼叫端 render/screen.js#_resetImagesGray）。只清 Set 不夠：
// 已經掛在畫面上的節點還帶著 data-gray，所以呼叫端必須連帶對存活中的 slot
// 逐一 syncGray()。
export function clearInlinePreviewGray() {
  grayHrefs.clear();
}

// 版面寬度改變了（字級／視窗 resize、圖文並排切換）⇒ pinned 全部過期。
// **只清有 aspect 的那些**：那些 slot 的替身盒能在新寬度下自己算出正確高度，交給它
// 更準；沒有 aspect 的（iframe、相簿）留著舊值當最佳猜測 —— 播放器框寬度封頂 800px（之上固定
// 450px 高）、手機只有轉向才會變，丟掉只換來一次無謂的塌陷。
// 呼叫端是 render/screen.js#notifyLayoutChanged（同時廣播給存活中的 slot）。
export function invalidateInlinePreviewHeights() {
  for (const entry of sizeMemo.values()) {
    if (entry.aspect) entry.pinned = null;
  }
}

export const lazyPreviewSupported = () =>
  typeof IntersectionObserver === "function";

const sizeObserverSupported = () => typeof ResizeObserver === "function";

// slot 裡有沒有**已經佔到版面**的媒體。單純 querySelector 不夠：FallbackImage 在載入
// 完成前就已經把 <img> 放進 DOM（只是 display:none）並疊一層「讀取中…」指示器，這時
// 量到的是指示器的高度，記進去會變成假空白（同 recordSlotHeight 註解裡的 65px 實例）。
function hasLoadedMedia(node) {
  const media = node.querySelectorAll(LAZY_MEDIA_SELECTOR);
  for (let i = 0; i < media.length; ++i) {
    if (media[i].offsetHeight > 0) return true;
  }
  return false;
}

// 媒體的原尺寸。<img> 是 naturalWidth/Height、<video> 是 videoWidth/Height；
// <iframe> 沒有原尺寸（回 0），那種 slot 只能靠分模式記的高度。
function measureIntrinsic(node) {
  const media = node.querySelectorAll(LAZY_MEDIA_SELECTOR);
  if (media.length !== 1) return { count: media.length, w: 0, h: 0 };
  const m = media[0];
  return {
    count: 1,
    w: m.naturalWidth || m.videoWidth || 0,
    h: m.naturalHeight || m.videoHeight || 0,
  };
}

// 好讀長頁的捲動容器。slot 建立當下還沒接進 DOM（closest 找不到），所以直接查文件；
// 萬一 slot 最後不在它裡面，onIntersect 會改綁隱式 root（見 rebindIfOutsideRoot）。
function scrollRoot() {
  return document.querySelector(".main");
}

function observersFor(root) {
  let pair = observerPairs.get(root);
  if (pair) return pair;
  const dispatch = (kind) => (entries) => {
    for (let i = 0; i < entries.length; ++i) {
      const cb = callbacks.get(entries[i].target);
      if (cb) cb(kind, entries[i].isIntersecting);
    }
  };
  pair = {
    root,
    near: new IntersectionObserver(dispatch("near"), {
      root,
      rootMargin: LAZY_MOUNT_MARGIN_PX + "px 0px",
    }),
    far: new IntersectionObserver(dispatch("far"), {
      root,
      rootMargin: LAZY_UNMOUNT_MARGIN_PX + "px 0px",
    }),
  };
  observerPairs.set(root, pair);
  return pair;
}

function ensureSizeObserver() {
  if (sizeObserver || !sizeObserverSupported()) return;
  sizeObserver = new ResizeObserver((entries) => {
    for (let i = 0; i < entries.length; ++i) {
      const cb = sizeCallbacks.get(entries[i].target);
      if (cb) cb();
    }
  });
}

// 測試用逃生門：測試要同步控制交集回呼時會注入假的 IntersectionObserver，之後必須能
// 把 module 級的 observer 丟掉重建。量測 memo 同為 module 級狀態，一併清掉 ——
// 既有測試都已在 beforeEach/afterEach 呼叫它，跨測試隔離因此自動成立。
export function resetLazyObserversForTest() {
  observerPairs = new Map();
  sizeObserver = null;
  sizeMemo.clear();
  grayHrefs.clear();
}

// 一個佔位盒。回傳的 slot 由 renderer（screen.js）持有；列被換掉時**必須**呼叫
// destroy()，否則 observer 與 React root 都會留著（純 JS 化唯一新增的洩漏面，
// tests/unit/render_dispose.test.js 守）。
//
// sizeMode（"normal" | "enlarged" | "zoom@<倍率>"，見 js/image_zoom.js）原本走 React context（Screen 的 imagesEnlarged），
// 純 JS 版改由 ScreenController 對存活中的 slot 逐一 setSizeMode()。
export function createInlinePreviewSlot(href, sizeMode = "normal") {
  const supported = lazyPreviewSupported();
  // 疊層佔位（見檔頭）：content 放真內容、spacer 放佔位高度與替身盒，兩層疊在同一個
  // grid area ⇒ slot 高度取 max。**node 與 content 一輩子不得有 inline style。**
  const node = el("div", { class: "inlinePreviewSlot" });
  const content = el("div", { class: "inlinePreviewContent" });
  const spacer = el("div", { class: "inlinePreviewSpacer" });
  node.appendChild(content);
  node.appendChild(spacer);

  // 同一個 href 之前量過的話直接接手（見檔頭「量測結果為什麼要放 module 級」）。
  const memo = recallSize(href);

  const state = {
    mounted: false,
    // { [sizeMode]: height }：各尺寸模式下實測到的內容高度。null ＝ 都還沒量過。
    pinned: memo ? memo.pinned : null,
    // { w, h }：媒體原尺寸，真圖還沒佔到版面時拿來擺同比例的替身盒。
    aspect: memo ? memo.aspect : null,
    sizeMode,
    destroyed: false,
  };
  // 兩個 observer 各自回報一半的事實，合起來才是決策輸入。
  const facts = { mounted: !supported, near: false, far: false };
  // 所在的長頁分塊（render/screen_chunk.js）回報的「塊已離開卸載邊界」。閉塊
  // （content-visibility 跳過的塊）裡的元素 IntersectionObserver 幾乎不回報（四引擎實測）
  // ⇒ 塊被跳過之後，slot 自己的 far 可能永遠停在「還在範圍內」。塊離開卸載邊界時
  // slot 必然也在邊界外，所以補一條「塊遠了就卸」。掛載不靠塊：塊一進預載邊界就被
  // ChunkLayer 掛上 .screenChunkNear 照常渲染，slot 自己的 near 在那裡是準的（逐張精準，
  // 不會整塊一起掛）。
  let chunkFar = false;

  let ghost = null;
  // 目前這個替身盒是用哪組原尺寸建的（recordSlotAspect 值沒變就回同一個物件，
  // 所以比參考即可）。syncGhost 每次尺寸回報都會跑，靠它 bail out 免得反覆重建。
  let ghostAspect = null;

  // 佔位高度**只寫 spacer**（兄弟節點）。寫 node/content 會抑制瀏覽器的捲動補償，
  // 見檔頭硬不變量。用 min-height 而非 height：spacer 裡還可能有替身盒，兩者取大。
  function applyFloorHeight() {
    // 「點了才開」期間只有一顆按鈕，不撐出圖片的佔位高度（否則一整片空白中間一顆鈕）。
    const floor = tapGated()
      ? 0
      : slotFloorHeight(state.pinned, state.sizeMode);
    // slotFloorHeight 回的是數字；補 px。
    if (floor) spacer.style.minHeight = `${floor}px`;
    else spacer.style.removeProperty("min-height");
  }

  function removeGhost() {
    if (ghost) {
      ghost.remove();
      ghost = null;
      ghostAspect = null;
    }
  }

  // 真圖還沒佔到版面時的替身盒：套的是**跟真圖同一組** .easyReadingImg 規則（max-width/
  // max-height、放大態的 width:100%），只多給原尺寸 —— 於是高度由 CSS 自己算出來，
  // 與真圖逐像素相同，兩種模式都準，也不必在 JS 裡複製任何 CSS 常數。--ghost-w 走
  // CSS 變數而非 inline width：inline 樣式會蓋過放大態的 width:100%，變數則讓那條
  // 規則照常勝出。
  function syncGhost() {
    // 判準是「內容裡有沒有**真的佔到版面**的媒體」，不是「有沒有掛載」：掛載到圖片
    // 真的畫出來之間還隔著解析網址＋下載＋解碼（imgur 台灣連線常 stall，產品端又
    // 沒有載入 timeout），那段期間 content 只有 56px 的「讀取中」指示器。替身盒留在
    // spacer 裡頂著，slot 高度才不會在 mount 當幀塌陷 438px。
    // 替身盒只在量到過 aspect（＝真的載出過媒體、有原尺寸）時才存在，所以
    // 「非媒體連結」與「從沒載成功過的圖」不會因此留下假空白。
    // 沒掛載時不必查 DOM：內容層必然是空的（unmountFrom 同步清掉 React 的節點）。
    const want =
      state.aspect &&
      !tapGated() &&
      (!state.mounted || !hasLoadedMedia(content))
        ? state.aspect
        : null;
    if (!want) {
      removeGhost();
      return;
    }
    if (ghost && ghostAspect === want) return;
    removeGhost();
    ghost = el("div", {
      class: "easyReadingImg inlinePreviewGhost",
      style: {
        "--ghost-w": `${want.w}px`,
        // 倍率態（.imagesZoomed）的寬度公式吃原尺寸，替身盒要與真圖同一組輸入。
        "--nat-w": String(want.w),
        "--nat-h": String(want.h),
        aspectRatio: `${want.w} / ${want.h}`,
      },
    });
    ghostAspect = want;
    spacer.appendChild(ghost);
  }

  // ------------------------------------------------------------ 灰階切換鈕
  // 平時 visibility:hidden（見 main.css），hover 到**媒體盒**或按鈕取得鍵盤焦點才
  // 浮現 —— 不干擾閱讀。CSS 那條選擇器寫的是 `.inlinePreviewSlot:hover`，而 slot 是
  // 整列寬；它之所以只在圖片上成立，靠的是同檔的
  // `.inlinePreviewSlot { pointer-events: none }` 把 hit target 收斂到媒體盒
  // （:hover 再沿祖先鏈傳上來）。**兩條是綁死的一組**：只拿掉 pointer-events 那條，
  // 按鈕就退回「捲到這張圖就常駐」。
  let grayButton = null;

  // 灰階態的唯一同步點：屬性（CSS 的鉤子）與按鈕文字（永遠說「點下去會發生什麼」）
  // 一起翻，兩邊不會各自為政。
  function syncGray() {
    const on = grayHrefs.has(href);
    if (on) node.dataset.gray = "1";
    else delete node.dataset.gray;
    if (grayButton)
      grayButton.title = i18n(on ? "imageGray_off" : "imageGray_on");
  }

  // 只有「content 裡剛好一張、而且已經佈局出來」的 <img> 才配按鈕：
  //   * 非媒體 slot（「※ 文章網址」那行）、影片、iframe、相簿（多張）不該長出
  //     一顆指涉不明的按鈕；
  //   * 連帶讓 golden 快照（掛載當下圖片還沒載入 ⇒ offsetWidth 恆 0）不會生成它 ⇒
  //     tests/unit/fixtures/screen_golden/*.html 不受影響。
  function singleLaidOutImage() {
    const imgs = content.querySelectorAll("img.easyReadingImg");
    if (imgs.length !== 1) return null;
    return imgs[0].offsetWidth > 0 ? imgs[0] : null;
  }

  function ensureGrayButton(img) {
    if (!grayButton) {
      grayButton = el(
        "button",
        { class: "previewGrayBtn", type: "button" },
        "◐",
      );
      grayButton.addEventListener("click", (e) => {
        // 這一下**只**屬於按鈕：不讓它冒到 ScreenController 掛在容器上的委派
        // （那條是「點圖放大／縮小」）、也不讓它走到終端機的滑鼠路徑。
        e.stopPropagation();
        e.preventDefault();
        if (grayHrefs.has(href)) grayHrefs.delete(href);
        else grayHrefs.add(href);
        syncGray();
      });
      node.appendChild(grayButton);
    }
    // 按鈕要貼的是**圖片**的右上角，不是 slot 的 —— 圖片是 `margin: 0.5em auto`，
    // 左右各有一段置中留白、上面還有一段。兩個量都寫成 CSS 變數交給 main.css：
    // 寬度給那條抵消置中留白的百分比 margin，上緣差給 margin-top。
    //
    // 上緣差**必須量**、不能在 CSS 裡照抄一個 0.5em：em 在按鈕身上是以按鈕自己的
    // font-size（12px）解析，而圖片那個 0.5em 用的是終端機字級（隨設定變動）——
    // 照抄會讓按鈕浮在圖片上緣之外（實測差 9px，直接壓到上一列文字）。
    //
    // 兩個量都走 offsetWidth/offsetTop（**layout 空間**）。**不可**改用
    // getBoundingClientRect + position:fixed：.main 整體經 transform:scale()，圖片
    // 身上還有一條動態反向 scale（term_view.js），viewport 座標與這裡對不起來，
    // 而且得自己處理捲動與 resize。留在同一個 layout 空間內就零 viewport 幾何、
    // 零捲動監聽，放大／縮小／字級改變全自動跟上。
    grayButton.style.setProperty("--img-w", `${img.offsetWidth}px`);
    // 兩者的 offsetParent 必然相同（img 在 content 裡，中間沒有定位祖先），
    // 相減即「圖片上緣相對於內容層上緣」—— 按鈕靠 align-self:start 起算的就是那裡。
    grayButton.style.setProperty(
      "--img-top",
      `${img.offsetTop - content.offsetTop}px`,
    );
    syncGray();
  }

  function removeGrayButton() {
    if (!grayButton) return;
    grayButton.remove();
    grayButton = null;
  }

  // ------------------------------------------------------------ 倍率列
  // 「－ 125% ＋」：整頁圖片倍率（js/image_zoom.js）。與灰階鈕同一套機制：hover 媒體盒
  // 才浮現、grid item 疊在同一格、上緣靠量到的 --img-top（寫在 bar 自己身上）。
  // 水平**置中**（不貼圖片邊角）：倍率改變圖寬時中線不動 ⇒ 可原地連點（見 main.css）。
  //
  // 倍率是整頁共用的狀態，住在 ScreenController：按鈕只派發 bubbling 的
  // `previewzoom` 事件（detail.dir：+1／-1／0＝回 100%），不必把回呼穿過
  // buildRow/link_segment。倍率顯示由 state.sizeMode 反推，不另存。
  let zoomBar = null;

  function zoomButton(cls, text, dir) {
    const b = el("button", { class: cls, type: "button" }, text);
    // 不搶終端機焦點（隱藏 input #t）：焦點一被按鈕拿走，方向鍵就失效。
    b.addEventListener("mousedown", (e) => e.preventDefault());
    b.addEventListener("click", (e) => {
      // 同灰階鈕：不冒到容器的「點圖放大」委派、也不走終端機的滑鼠路徑。
      e.stopPropagation();
      e.preventDefault();
      const img = singleLaidOutImage();
      node.dispatchEvent(
        new CustomEvent("previewzoom", {
          bubbles: true,
          detail: { dir, img },
        }),
      );
    });
    return b;
  }

  function syncZoomBar() {
    if (!zoomBar) return;
    const z = zoomFromSizeMode(state.sizeMode);
    if (z == null) return; // 放大態：CSS 已經把整列藏起來
    const [out, label, inn] = zoomBar.children;
    label.textContent = formatZoomLabel(z);
    out.disabled = isMinImageZoom(z);
    inn.disabled = isMaxImageZoom(z);
  }

  function ensureZoomBar(img) {
    if (!zoomBar) {
      zoomBar = el("div", { class: "previewZoomBar" });
      const out = zoomButton("previewZoomOut", "－", -1);
      const label = zoomButton("previewZoomLabel", "", 0);
      const inn = zoomButton("previewZoomIn", "＋", 1);
      out.title = i18n("imageZoom_out");
      label.title = i18n("imageZoom_reset");
      inn.title = i18n("imageZoom_in");
      zoomBar.appendChild(out);
      zoomBar.appendChild(label);
      zoomBar.appendChild(inn);
      node.appendChild(zoomBar);
    }
    zoomBar.style.setProperty(
      "--img-top",
      `${img.offsetTop - content.offsetTop}px`,
    );
    syncZoomBar();
  }

  function removeZoomBar() {
    if (!zoomBar) return;
    zoomBar.remove();
    zoomBar = null;
  }

  // ------------------------------------------------ 點了才開（關掉自動載入／行動網路）
  // js/image_load_gate.js 成立時，可預覽的連結不掛載預覽、改放一顆「開圖」按鈕：
  // 點一下＝只開這張；長按（觸控的 contextmenu，桌機右鍵同一個事件）＝本篇全部恢復自動開。
  // 長按接的是瀏覽器自己發的 contextmenu，不自己計時（原生行為不模擬）；全域右鍵選單
  // 看到 [data-own-contextmenu] 就讓開（context_menu_items.contextMenuDisposition 'own'）。
  // 按鈕是 slot 的 grid item（與灰階鈕同一套），不放進 content：content 是 React root 的容器。
  const previewable = isPreviewableUrl(href);
  let tapButton = null;
  let lastGated = null;

  // 已經掛載過（正在顯示）的不收回成按鈕：網路中途切到行動數據時，眼前的圖不該消失。
  function tapGated() {
    return !state.mounted && needsTapToLoad(href, previewable);
  }

  // 按鈕字寫明「全篇開圖」怎麼做：手機長按；電腦的滑鼠長按不會發 contextmenu，要寫右鍵。
  // P110 預覽卡跟圖片同一套「點了才抓」（L 11/19 選定），按鈕字講清楚抓的是連結預覽。
  function tapButtonText() {
    const touch =
      isAndroidApp() || document.body.classList.contains("mobile-layout");
    if (isLinkCardUrl(href))
      return i18n(touch ? "linkCardTapLoad" : "linkCardTapLoad_desktop");
    return i18n(touch ? "imageTapLoad" : "imageTapLoad_desktop");
  }

  function ensureTapButton() {
    if (tapButton) return;
    tapButton = el(
      "button",
      {
        class: "previewTapLoad",
        type: "button",
        title: i18n("imageTapLoad_title"),
        "data-own-contextmenu": "1",
      },
      tapButtonText(),
    );
    // 不搶終端機焦點（隱藏 input #t），同倍率列。
    tapButton.addEventListener("mousedown", (e) => e.preventDefault());
    tapButton.addEventListener("click", (e) => {
      // 不冒到容器的「點圖放大」委派、也不走終端機的滑鼠路徑（同灰階鈕）。
      e.stopPropagation();
      e.preventDefault();
      unlockImage(href);
    });
    tapButton.addEventListener("contextmenu", (e) => {
      e.stopPropagation();
      e.preventDefault();
      unlockAllImages();
    });
    node.appendChild(tapButton);
  }

  function removeTapButton() {
    if (!tapButton) return;
    tapButton.remove();
    tapButton = null;
  }

  // 閘門狀態的唯一同步點（建立當下、網路切換、解鎖、換文章、pref 都走這裡）。
  function syncTapGate() {
    if (state.destroyed) return;
    const gated = tapGated();
    if (gated === lastGated) return;
    lastGated = gated;
    if (gated) {
      ensureTapButton();
      applyFloorHeight();
      syncGhost();
      return;
    }
    removeTapButton();
    applyFloorHeight();
    syncGhost();
    // 解鎖了：照一般流程決定要不要掛（在視野附近才掛）。不支援 IntersectionObserver 的
    // 環境本來就是立即掛載。
    if (!supported) mount();
    else decide();
  }

  // 錄製期間的佔位盒軌跡（tag preview.slot，見 js/diag.js）。高度類問題（捲動時
  // 版面跳動）要看的是「哪一張、在哪個模式、內容／佔位／替身盒各多高」。會觸發
  // layout 的量測只在手動錄製時做（背景錄製常駐，只記發生了什麼）。
  function logSlot(ev) {
    if (!diagActive()) return;
    if (!diagMeasuring()) {
      diag("preview.slot", { ev, href, mode: state.sizeMode });
      return;
    }
    diag("preview.slot", {
      ev,
      href,
      mode: state.sizeMode,
      h: node.offsetHeight,
      content: content.offsetHeight,
      floor: slotFloorHeight(state.pinned, state.sizeMode) || 0,
      ghost: ghost ? [ghost.offsetWidth, ghost.offsetHeight] : null,
    });
  }

  // 量到的東西一律回寫 memo，下一次重建才接得住。
  function remember() {
    rememberSize(href, state.pinned, state.aspect);
  }

  // 一般網頁的預覽卡抓不到時不給重試提示（滿篇都是失敗提示比沒有卡更吵）。
  const retry = isLinkCardUrl(href)
    ? undefined
    : () => {
        if (!state.mounted) return;
        forgetPreviewFailure(href);
        renderPreview();
      };

  function renderPreview() {
    renderInto(
      content,
      React.createElement(ImagePreviewer, {
        request: requestPreview(href),
        component: ImagePreviewer.Inline,
        onRetry: retry,
      }),
    );
  }

  function mount() {
    if (state.mounted || state.destroyed) return;
    if (tapGated()) return; // 點了才開：等使用者點（syncTapGate 會再叫回來）
    state.mounted = true;
    // P110 預覽卡：排隊中的請求開始前看還有沒有人要（捲過去就作廢，見 js/link_card.js）。
    // 先記再發 requestPreview，排到的那一刻才查得到。
    markLinkCardWanted(href, 1);
    // 載過的記下來：整份重建、或之後才切到行動網路，都不把看過的圖收回成按鈕。
    rememberLoaded(href);
    removeTapButton();
    lastGated = false;
    renderPreview();
    // 替身盒**不在這裡拿掉**：真圖佔到版面之前它還得繼續頂著（見 syncGhost）。
    syncGhost();
    applyFloorHeight();
    logSlot("mount");
  }

  function unmount() {
    if (!state.mounted) return;
    state.mounted = false;
    markLinkCardWanted(href, -1);
    unmountFrom(content);
    // 圖沒了，按鈕就沒有對象可指（純 JS 渲染鏈要自己收生命週期）。灰階**態**仍留在
    // module 級的 grayHrefs 裡 ⇒ 捲回來重新掛載時圖還是灰的。
    removeGrayButton();
    removeZoomBar();
    syncGhost();
    applyFloorHeight();
    logSlot("unmount");
    // 換文章清了解鎖之後才捲遠的舊 slot：閘門此刻可能成立，按鈕要跟著出來。
    syncTapGate();
  }

  // 這次用的 observer 組（destroy 要 unobserve 的對象）：module 級的組合可能已經被換掉
  // （測試的 resetLazyObserversForTest），不能靠讀當下的模組狀態。
  let pair = null;
  function observe(p) {
    pair = p;
    callbacks.set(node, onIntersect);
    p.near.observe(node);
    p.far.observe(node);
  }
  function unobserve() {
    if (!pair) return;
    pair.near.unobserve(node);
    pair.far.unobserve(node);
    pair = null;
  }
  // 指定 root 卻不在它裡面 ⇒ 交集永遠回報 false，佔位盒永遠不掛。改綁隱式 root。
  function rebindIfOutsideRoot() {
    if (!pair || !pair.root || !node.isConnected || pair.root.contains(node))
      return false;
    unobserve();
    observe(observersFor(null));
    return true;
  }

  function onIntersect(kind, isIntersecting) {
    if (state.destroyed) return;
    if (rebindIfOutsideRoot()) return;
    if (kind === "near") facts.near = isIntersecting;
    else facts.far = !isIntersecting;
    decide();
  }

  function decide() {
    const action = nextLazyState({
      mounted: facts.mounted,
      near: facts.near && !chunkFar,
      far: facts.far || chunkFar,
    });
    if (action === "mount") {
      // 「點了才開」：facts.mounted 維持 false，解鎖後 decide() 會再來一次。
      if (tapGated()) return;
      facts.mounted = true;
      mount();
    } else if (action === "unmount") {
      // 先量再卸：卸載後高度歸零，這個值就拿不到了。同時確認 slot 內是不是**真的**
      // 有媒體：只有「讀取中…」指示器／載入失敗提示／非媒體網址時，量到的高度不是
      // 內容高度，釘住它會變成永久空白（recordSlotHeight 的註解有實例）。
      // 判準與 onResize 相同用 hasLoadedMedia：讀取中的 <img> 已在 DOM（display:none），
      // 只看 querySelector 會把指示器高度當成圖高釘住。預載生效後「讀取中就被推出卸載
      // 邊界」是常態（前面的圖載完撐高版面），不是邊角情況。
      const measured = content.offsetHeight;
      const hasMedia = hasLoadedMedia(content);
      const prevPinned = state.pinned;
      const prevAspect = state.aspect;
      state.pinned = recordSlotHeight(
        state.pinned,
        state.sizeMode,
        measured,
        hasMedia,
      );
      if (hasMedia) {
        const it = measureIntrinsic(content);
        state.aspect = recordSlotAspect(state.aspect, it.count, it.w, it.h);
      }
      if (state.pinned !== prevPinned || state.aspect !== prevAspect)
        remember();
      facts.mounted = false;
      unmount();
    }
  }

  // 媒體載入完成／點圖切換模式造成的尺寸改變都會走這裡，把新高度記進**當下模式**
  // 那一格。少了這一手，只有「在該模式下卸載過」的圖才有高度，而使用者的典型動線
  // （normal 看幾張 → 點放大 → 往下捲才卸載）永遠不會替 normal 那格留值 ⇒ 切回去
  // 佔位盒塌陷、往上捲時圖一張張撐開把閱讀位置往下推（症狀：捲一捲就跳頁）。
  function onResize() {
    if (state.destroyed) return;
    const loaded = hasLoadedMedia(content);
    const prevPinned = state.pinned;
    const prevAspect = state.aspect;
    state.pinned = recordSlotHeight(
      state.pinned,
      state.sizeMode,
      content.offsetHeight,
      loaded,
    );
    applyFloorHeight();
    if (loaded) {
      const it = measureIntrinsic(content);
      state.aspect = recordSlotAspect(state.aspect, it.count, it.w, it.h);
    }
    // 真圖一佔到版面就讓替身盒退場（loaded=false 時它得繼續頂著）。
    syncGhost();
    // 灰階鈕跟著量到的圖寬走。onResize 已經涵蓋「圖片載入完成／放大縮小／字級與
    // 視窗改變」三種會動到圖寬的時機，不必新增任何監聽。
    const img = singleLaidOutImage();
    if (img) {
      ensureGrayButton(img);
      ensureZoomBar(img);
    } else {
      removeGrayButton();
      removeZoomBar();
    }
    if (state.pinned !== prevPinned || state.aspect !== prevAspect) remember();
    logSlot("resize");
    // 通知外層「版面變了、但沒有捲動」（好讀底列的讀到哪要重量，term_view._watchFooterScroll）。
    // 只發事件、不碰版面 ⇒ 不會在 ResizeObserver 回呼裡造成迴圈。
    node.dispatchEvent(new CustomEvent("previewresize", { bubbles: true }));
  }

  // memo 命中 ⇒ 這個節點在**第一幀**就要有高度，不能等 observer 回報（那是下一個
  // task 以後的事，中間會先畫出一幀塌陷 —— 正是本次要修掉的症狀）。
  if (memo) {
    applyFloorHeight();
    syncGhost();
  }
  // 灰階態同理要在**第一幀**就套上。ResizeObserver 首次觀察的回報是下一個 frame
  // 的事，等它的話重建（AI 校正逐筆回填、字級…）會讓灰圖閃一下原彩。按鈕本身
  // 不在這裡建（要等量得到圖寬），只有屬性。
  syncGray();
  // 「點了才開」的按鈕同樣第一幀就要在（等 observer 回報會先畫出一幀什麼都沒有）。
  syncTapGate();
  const unsubscribeGate = onImageLoadGateChange(syncTapGate);

  if (supported) {
    observe(observersFor(scrollRoot()));
    slotTeardown.set(node, () => {
      callbacks.delete(node);
      unobserve();
    });
  } else {
    // 不支援 IntersectionObserver（測試刻意藏起來／很舊的環境）⇒ 直接照舊立即掛載，
    // 行為與這個功能不存在時完全相同。
    mount();
  }

  if (sizeObserverSupported()) {
    ensureSizeObserver();
    const obs = sizeObserver;
    // 觀察 **content** 而不是 slot：疊層之後 slot 高度取 max，spacer 撐著的時候
    // 「讀取中 56px → 真圖 494px」不會改變 slot 高度 ⇒ 觀察 slot 就永遠收不到那次
    // 回報，實測高度也就永遠記不進 pinned。
    sizeCallbacks.set(content, onResize);
    obs.observe(content);
    sizeTeardown.set(node, () => {
      sizeCallbacks.delete(content);
      obs.unobserve(content);
    });
  }

  return {
    el: node,
    // 換文章的重置由 ScreenController 清完 grayHrefs 後逐一呼叫（已掛在畫面上的
    // 節點還帶著 data-gray，只清 Set 會漏掉它們）。
    syncGray,
    // 長頁分塊離開卸載邊界與否（見 chunkFar）。ChunkLayer 在節點放進塊時與塊的
    // observer 每次回報時呼叫。環境沒有 IntersectionObserver 時 slot 早已立即掛載，
    // 這裡不改變它。
    setChunkFar(far) {
      if (state.destroyed || !supported || chunkFar === !!far) return;
      chunkFar = !!far;
      decide();
    },
    setSizeMode(mode) {
      if (state.sizeMode === mode || state.destroyed) return;
      state.sizeMode = mode;
      applyFloorHeight();
      syncZoomBar();
    },
    // 版面寬度變了 ⇒ 這個 slot 的 pinned 也過期。規則同
    // invalidateInlinePreviewHeights：有替身盒可頂就丟掉，沒有就留著當最佳猜測。
    invalidatePinned() {
      if (state.destroyed || !state.pinned || !state.aspect) return;
      state.pinned = null;
      remember();
      applyFloorHeight();
      syncGhost();
    },
    destroy() {
      if (state.destroyed) return;
      state.destroyed = true;
      const t1 = slotTeardown.get(node);
      if (t1) {
        t1();
        slotTeardown.delete(node);
      }
      const t2 = sizeTeardown.get(node);
      if (t2) {
        t2();
        sizeTeardown.delete(node);
      }
      unsubscribeGate();
      removeTapButton();
      removeGrayButton();
      removeZoomBar();
      if (state.mounted) {
        state.mounted = false;
        markLinkCardWanted(href, -1);
        unmountFrom(content);
      }
    },
  };
}
