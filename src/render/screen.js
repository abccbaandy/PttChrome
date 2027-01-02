// 終端機畫面的渲染控制器（原 src/components/Screen.jsx 的純 JS 版）。
//
// 它擁有 #mainContainer，四個核心模組（文章列表／列表好讀／文章／文章好讀）全部
// 走這一條路徑——**不可以有第二條**。2026-06 的教訓（舊 docs 坑 #11 / commit
// 06696b9、63139be）：好讀曾直接竄改 #mainContainer，React 樹的 Row 節點變成
// detached，切回 React 路徑後更新全打在 detached 節點上 ⇒ 畫面永久凍結。
//
// 對外介面刻意與舊的 React handle 相容，term_view 一行都不用改：
//   update(props)                 ← term_ui.renderScreen
//   setCursorHighlight({row,cls,col}) ← term_view.applyCursorHighlight
//   setSelectedPusher(userid)     ← term_view.togglePusherHighlight
//
// 逐列標註仍走 src/js/screen_annotations.js（與 React 版共用的純函式）。
// 兩層快取的**判準**一字沿用舊版，只是產物從 React element 換成 DOM 節點：
//   1. 標註層 — screen_annotate_cache 的 annotationsKey/sameKey/spliceShape，
//      只在 enhance.stableRows（好讀累積長頁的快照列）為真時啟用。
//   2. 節點層 — 列參考 + annotation 參考 + 該列高亮狀態都沒變就沿用同一個 DOM 節點。
// 沒有這兩層，8000 列的累積頁每頁都要重建 8000 列（長文「越讀越慢」的來源，
// 見 screen_annotate_cache.js 檔頭的實測）。
import { el } from "./dom";
import { i18n } from "../js/i18n";
import { buildRow } from "./row";
import { buildPlainRow } from "./plain_row";
import { buildListCard } from "./list_card";
import {
  buildMenuCard,
  buildMenuBlankRow,
  buildMenuBannerBar,
  isBlankRow,
} from "./menu_card";
import {
  bannerSummaryText,
  isMenuBannerRow,
  isUsongAlertRow,
} from "../js/menu_banner";
import { buildMailCard } from "./mail_card";
import { buildEssenceCard, buildEssenceCrumb } from "./essence_card";
import { buildClassRootCard } from "./class_root_card";
import { ESSENCE_HEADER_RE } from "../js/essence_list";
import { MAIL_HEADER_RE, isMailKeyHintRow } from "../js/mail_list";
import { buildCollapsedRow } from "./collapsed_row";
import {
  buildArticleMetaRow,
  ARTICLE_META_MAX_ROWS,
} from "./article_meta_card";
import {
  buildCommentCard,
  commentCardRegions,
  mergedCommentCardRegions,
  buildModernCommentCard,
  buildModernCommentCont,
  modernCommentCardRegions,
} from "./comment_card";
import {
  createMergeImageCaptionButton,
  createMergeImageCaptionAiButton,
  createLightsOnButton,
  createJumpNewCommentsButton,
  createDebugRecordButton,
  createDebugSaveButton,
  createFloatingTools,
} from "./merge_buttons";
import { createToolbarTools } from "./toolbar_tools";
import { createSignatureTask } from "./signature_task";
import React from "react";
import ImagePreviewer, {
  isLinkCardUrl,
  of,
  requestPreview,
  resolveSrcToImageUrl,
  resolveWithImageDOM,
} from "../components/ImagePreviewer";
import { renderInto, unmountFrom } from "../js/react_root";
import {
  PAGE_READING,
  computeAnnotations,
  annotationsAreRowIndependent,
} from "../js/screen_annotations";
import { isPusherHighlighted, rowToText } from "../js/comment_parse";
import { spanKey, spanNeedsAi } from "../js/caption_ai_logic";
import {
  captionAiAvailability,
  classifySpans,
  destroyCaptionAi,
} from "../js/caption_ai";
import { domainKey, fixKey } from "../js/url_ai_logic";
import { MFDISP_RAW_PLAIN } from "../js/pmore_pref";
import {
  classifyBrokenUrls,
  classifyDomains,
  destroyUrlAi,
} from "../js/url_ai";
import {
  clearInlinePreviewGray,
  invalidateInlinePreviewHeights,
} from "./inline_preview_slot";
import { resetImageUnlocks } from "../js/image_load_gate";
import { computeAnchoredScrollTop, offsetTopWithin } from "../js/scroll_anchor";
import { ChunkLayer } from "./screen_chunk";
import {
  buildQuoteFold,
  buildQuoteSkipHead,
  installQuoteCopy,
} from "./quote_fold";
import { buildJustSentEdit } from "./just_sent_edit";
import { applyHangIndent, hangIndentOf } from "../js/hang_indent";
import { isLiveBannerRow } from "../js/live_mode";
import { applyArticleLineClasses } from "../js/line_spacing";
import { imageSizeMode, stepImageZoom } from "../js/image_zoom";
import { setFullResWanted } from "../js/image_fit";
import { diag, diagActive, diagMeasuring } from "../js/diag";
import {
  annotationsKey,
  sameKey,
  spliceShape,
} from "../js/screen_annotate_cache";

// 沿用的列節點換了 index（反向讀取在接合點插入新頁 ⇒ 之後的列整批位移）：把節點
// 本身與子孫的 srow／data-row 改成新值。**不在每幀呼叫**——只由
// ScreenController.syncRowIndex() 對累積起來的位移結算一次（理由見該方法）。
// 這兩個屬性是外部契約（row.js 檔頭：選取反查、_scrollToPageRow、合併塊排版），
// 節點裡沒有其他地方記著列號（link_segment 只把 this.row 寫進 data-row 屬性，
// 不進任何閉包）。
function shiftRowIndex(node, delta) {
  if (!delta || !node || node.nodeType !== 1) return;
  const bump = (e) => {
    const s = e.getAttribute("srow");
    if (s !== null) e.setAttribute("srow", String(Number(s) + delta));
    const d = e.getAttribute("data-row");
    if (d !== null) e.setAttribute("data-row", String(Number(d) + delta));
  };
  bump(node);
  const inner = node.querySelectorAll("[srow],[data-row]");
  for (let i = 0; i < inner.length; ++i) bump(inner[i]);
}

// 列物件 → 它在 lines 裡的 index；出現不只一次的列物件不收（認不出哪一份是哪一列）。
function uniqueLineIndex(lines) {
  const at = new Map();
  const dup = new Set();
  for (let i = 0; i < lines.length; ++i) {
    const line = lines[i];
    if (!line || dup.has(line)) continue;
    if (at.has(line)) {
      at.delete(line);
      dup.add(line);
    } else at.set(line, i);
  }
  return at;
}

// 游標底色的「沒有」值。凍結成模組常數讓「已經是不上色」的重複呼叫在比較階段就
// 被吃掉。col＝底色從第幾欄畫起（0＝整列），與可點區同源
// （js/mouse_regions.clickableColStart）。
const NO_HIGHLIGHT = Object.freeze({ row: -1, cls: null, col: 0 });
// 手機「更多」面板裡歸「除錯」區的浮動工具（其餘歸「這篇文章」）。
const DEBUG_TOOL_IDS = new Set(["debugRecordBtn", "debugSaveBtn"]);
// 列表視口「捲動靜止」的判準：這麼久沒有 scroll 事件（慣性甩動每幀都有一個）。
const LIST_RESERVE_IDLE_MS = 250;
// 推文者高亮的整列底色（main.css .pusherHighlight）。
const PUSHER_HIGHLIGHT_CLASS = "pusherHighlight";

// 一列被丟棄時要收掉它建立的延遲載入佔位盒（IntersectionObserver /
// ResizeObserver / ImagePreviewer 的 React root）。React 卸載時自動做的事，
// 純 JS 必須自己做——這是去 React 化唯一新增的洩漏面。
function disposeNode(node) {
  if (!node) return;
  const slots = node.__slots;
  if (!slots) return;
  for (let i = 0; i < slots.length; ++i) slots[i].destroy();
  node.__slots = null;
}

// 推文篩選（P29）：連續被篩掉的推文收成的一條細線「略過 N 則」（screen_annotations
// #applyCommentFilterSkips）。不是 bbsrow（不帶 type／srow／data-row）⇒ 選取複製、閱讀紀錄、
// 版面量測這些找 bbsrow 的消費端都直接略過它。
//
// 點一下就地展開／收起那幾則（P38）：<button>（App 的滑鼠入口認 isOwnControlTarget，不落到
// 推文高亮／邊緣翻頁）。展開時 label 換成「收起 N 則」，放在那串第一列上面（見
// _buildRowNode 的 filterExpanded）。tabindex -1：點了不留焦點在它身上（鍵盤歸 #t）。
function buildFilterSkipNode(row, count, ann, onToggle) {
  const expanded = !!ann.filterExpanded;
  const node = el(
    "button",
    {
      // 不寫 type="button"：消費端用 [type] 認 bbsrow（不在 form 裡，submit 也無作用）。
      tabindex: "-1",
      class: "commentFilterSkip",
      "data-filter-skip": row,
      "aria-expanded": expanded ? "true" : "false",
    },
    String(
      i18n(expanded ? "commentFilter_collapse" : "commentFilter_skipped") || "",
    ).replace("{n}", String(count)),
  );
  const key = ann.filterSkipKey;
  node.__filterKey = key;
  if (onToggle && key !== undefined) {
    node.addEventListener("click", (e) => {
      e.preventDefault();
      onToggle(key, node);
    });
  }
  return node;
}

export class ScreenController {
  constructor(screenRoot) {
    this.screenRoot = screenRoot;
    this.container = el("div", { id: "mainContainer" });
    screenRoot.appendChild(this.container);
    // 長引言收起（P106）：系統複製碰到收起段時補回全文（只裝一次）。
    installQuoteCopy(document);
    // 複製時要對照的那一份（render/copy_paragraphs.js）：上一幀畫出來的列與標註。素色畫面不給。
    this.container.__copyRows = () => {
      if (this._plain || !this.props) return null;
      this.syncRowIndex();
      const { lines, enhance } = this.props;
      return { lines, annotations: this._annotations, enhance };
    };

    // 最後一次 update() 的 props（互動 state 改變時據此重畫）。
    this.props = null;

    // ---- 互動狀態（原本是 Screen 的 11 個 useState）----
    // 游標底色：要上色的列 + color.css 背景 class + 起始欄。row -1 / cls null ＝
    // 不上色；col 0 ＝ 整列，col > 0 ＝ 只有 [col, 行尾) 上色。決策全在
    // js/cursor_highlight.js，套用入口是 term_view.applyCursorHighlight。
    this.highlight = NO_HIGHLIGHT;
    // 推文者高亮（點推文列 → 該作者的每一則整列 tint）。與 highlight 同性質：
    // 純互動狀態、只影響 class，**不進 annotation、不進 annotationsKey**
    // （理由見 js/screen_annotate_cache.js 的「刻意不含」段）。真相源仍是
    // term_view._selectedPusher，這裡由 update() 同步進來。
    this._selectedPusher = null;
    // DOM 上實際套著的那個值。兩者不同 ⇒ 有沿用的節點還帶著舊 class，_render
    // 收尾補一次對帳（正常翻頁兩者相等 ⇒ 零成本）。
    this._appliedPusher = null;
    // 目前畫的是素色（renderPlain）：_render 一律不動，直到下一次 update()。
    this._plain = false;
    this._hoverPreview = undefined;
    this._hoverPos = { left: undefined, top: undefined };
    // 好讀自動開圖「一鍵放大全部圖片至視窗寬度」；點任一張內嵌預覽圖切換。
    this._imagesEnlarged = false;
    // 好讀自動開圖的「整頁圖片倍率」（圖上浮現的 －／＋，見 js/image_zoom.js）。作用在
    // 小圖模式；放大態優先、倍率保留。生命週期同 imagesEnlarged。
    this._imageZoom = 1;
    // 開燈（隱藏文字提亮）。**只是軌 A 的 CSS 開關**——軌 B（server 已擦掉的內容）
    // 由 App 切 pmore rawmode 處理，狀態在 enhance.rawMode，不在這裡。與
    // imagesEnlarged 同生命週期：同篇 page-down 保留、換文章（articleId 變）重置。
    this._lightsOn = false;
    // 推文區塊行距的容器 class（pref commentBlockSpacing）。每幀由 _render 推導，
    // 這裡只是欄位種子（見 _setCommentSpacing 的 DOM 同步守衛）。
    this._commentSpacing = false;
    // 已讀文章低亮的容器 class（pref dimReadArticles），同 _commentSpacing 的形狀。
    this._dimRead = false;
    // 好讀「圖左字右合併」三態：null（關）→ "imageFirst" → "captionFirst" → null。
    // 與 imagesEnlarged 同生命週期——同篇 page-down 保留、換文章／退出再進
    // （articleId 變）才重置，所以不會「換到沒按鈕的文章卻還開著、關不掉」。
    this._mergeCaption = null;
    // 裝置端 AI 校正（第二顆浮動按鈕，per-session）。
    this._captionAi = false;
    this._aiKeep = {};
    this._aiPending = 0;
    // 模型是否真的就緒。光看 window.LanguageModel 存不存在不夠：Chromium 也有這個
    // global，但 availability() 會回 'unavailable'（沒有模型元件）——那種情況下
    // 按鈕按下去只會每塊 fallback 回規則，等於一顆沒有作用的按鈕。
    this._aiReady = false;
    // 裸網域連結的 AI 複核結果 cache：domainKey → boolean。只有明確 false 會撤掉
    // 規則已允許的連結（單向收縮，見 url_ai_logic.js）。
    this._aiLink = {};
    // URL 修復 gray 候選的 AI 複核結果 cache：fixKey → boolean。方向相反——只有
    // 明確 true 才**放行**一筆規則層不敢認的修復。
    this._aiFix = {};

    // ---- 渲染狀態 ----
    this._cache = null; // { key, lines, cache, annotations, nodes, highlight }
    // 上一幀的渲染條件，dirty-row 逐列 patch 用（見 _buildNodes）。與 _cache
    // **刻意分離**：_cache 是「標註增量」的載體、只有好讀累積長頁（stableRows）
    // 才有；_prevFrame 是「節點重用」的載體、每一幀都寫。攪在一起會讓原生／列表
    // 的節點重用被綁上 stableRows 的前提（列參考不變 ⇒ 內容不變），那個前提在活
    // buffer 上不成立。
    this._prevFrame = null; // { lines, key, highlight, sizeMode, rowIndependent }
    this._nodes = []; // 上一幀每一列的節點（null ＝ 這一列不佔版面）
    // 還沒寫進 DOM 的列號位移（節點 → 累計 delta，見 syncRowIndex）。
    this._pendingShift = new Map();
    this._annotations = []; // 上一幀的 annotations（與 _nodes 逐列對齊）
    // 上一幀有、這一幀不要的節點（_buildNodes 收集；分塊路徑據此把它們移出所屬的塊，
    // 不必像 _patchInto 那樣逐一走過全部 DOM 子節點）。
    this._staleNodes = [];
    // 這一幀 nodes[0, _stableFrom) 與上一幀相同且都已就位（_buildNodes 的前沿快路徑）。
    this._stableFrom = 0;
    // 好讀累積長頁的分塊（render/screen_chunk.js）。只在 enhance.stableRows 時啟用。
    this._chunkLayer = new ChunkLayer(this.container);
    this._liveSlots = new Set(); // 目前掛著的佔位盒（imagesEnlarged 切換要通知）
    this._overlayNodes = []; // 尾端固定浮層（「⋯」工具鈕 + hover 預覽宿主）
    this._captionAiEnabledSeen = null;
    this._availabilityToken = 0;

    // 列表好讀的捲動視口（見 _ensureBodyView）。它一旦建立就常駐 controller，
    // listener 只掛一次；`onListScroll` 由 term_view 接到 ListSession.onDomScroll。
    this._bodyView = null;
    this.onListScroll = null;
    this._onListScroll = () => {
      this._listScrollAt = performance.now();
      if (this.onListScroll) this.onListScroll();
    };
    // 頂端保留區（見 absorbListShift）與它的「捲動靜止」判斷。
    this._listReservePx = 0;
    this._listReserveTarget = 0;
    this._listReserveTimer = null;
    this._listScrollAt = -Infinity;

    // 事件委派：點到內嵌預覽圖（.hyperLinkPreview）即切換整頁圖片放大/縮小。
    // hover 預覽的 OnHover img 無此 class，不受影響。
    this._onContainerClick = this._onContainerClick.bind(this);
    this._onContainerMouseMove = this._onContainerMouseMove.bind(this);
    this._onPreviewZoom = this._onPreviewZoom.bind(this);
    this.onHyperLinkMouseOver = this.onHyperLinkMouseOver.bind(this);
    this.onHyperLinkMouseOut = this.onHyperLinkMouseOut.bind(this);
    this.container.addEventListener("click", this._onContainerClick);
    this.container.addEventListener("mousemove", this._onContainerMouseMove);
    // 倍率列的按鈕（inline_preview_slot.js）派發的 bubbling 事件。
    this.container.addEventListener("previewzoom", this._onPreviewZoom);

    this._mergeButton = null;
    this._aiButton = null;
    this._lightsButton = null;
    this._debugRecordButton = null;
    this._debugSaveButton = null;
    this._debugRecording = false;
    this._floatTools = null; // 收那些工具的「⋯」（merge_buttons.js#createFloatingTools）
    this._toolbarInDot = false;
    this._toolbarTools = null; // 電腦版工具列收進「⋯」的項目（toolbar_tools.js）
    this._sheetTools = []; // P76：手機改收進「更多」時，同一份工具交給 sheetTools()
    this._hoverHost = null;

    this._initAiTasks();
  }

  // ---------------------------------------------------------------- AI 任務
  // 三套裝置端推論都是「內容簽章變了才重跑、逐筆回填、不擋畫面」，抽在
  // signature_task.js。舊版是三段幾乎相同的 useEffect。
  _initAiTasks() {
    this._captionAiTask = createSignatureTask(
      (todo, ctx) => {
        this._aiPending = todo.length;
        this._syncAiButton();
        // 逐塊推論、逐塊回填：規則結果早就畫出來了，AI 只是漸進式修正。
        return classifySpans(todo, {
          signal: ctx.signal,
          onResult: (span, r) => {
            if (ctx.isCancelled()) return;
            this._aiKeep = { ...this._aiKeep, [spanKey(span)]: r.keep };
            this._aiPending = this._aiPending > 0 ? this._aiPending - 1 : 0;
            this._rerender();
          },
        })
          .catch(() => {})
          .then(() => {
            if (ctx.isCancelled()) return;
            this._aiPending = 0;
            this._syncAiButton();
          });
      },
      {
        // 關掉 AI／換頁重算時，殘留的「推論中」計數不可留在按鈕上。
        onCancel: () => {
          this._aiPending = 0;
          this._syncAiButton();
        },
      },
    );

    this._urlAiTask = createSignatureTask((todo, ctx) =>
      classifyDomains(todo, {
        signal: ctx.signal,
        onResult: (cand, r) => {
          // link === null（逾時／垃圾回覆／不支援）不寫進 cache：留著 undefined
          // 等於「沒有判決」→ 連結保留，也不會被記成永久答案。
          if (ctx.isCancelled() || r.link === null) return;
          this._aiLink = { ...this._aiLink, [domainKey(cand)]: r.link };
          this._rerender();
        },
      }).catch(() => {}),
    );

    this._fixAiTask = createSignatureTask((todo, ctx) =>
      classifyBrokenUrls(todo, {
        signal: ctx.signal,
        onResult: (cand, r) => {
          if (ctx.isCancelled() || r.link === null) return;
          this._aiFix = { ...this._aiFix, [fixKey(cand)]: r.link };
          this._rerender();
        },
      }).catch(() => {}),
    );
  }

  // 三套推論的記帳（signature_task.js#stats）。e2e 用它當推論鏈的 idle 訊號：
  // 「沒有推論」＝runs 為 0；「推論都回來了」＝inFlight 為 0。
  aiTaskStats() {
    return {
      caption: this._captionAiTask.stats(),
      url: this._urlAiTask.stats(),
      fix: this._fixAiTask.stats(),
    };
  }

  // ------------------------------------------------------------------- 入口
  update(props) {
    this._plain = false;
    const prev = this.props;
    // lines 參考改變（換頁／重渲染）即關掉開啟中的 hover 圖片預覽。
    if (
      prev &&
      props.lines !== prev.lines &&
      this._hoverPreview !== undefined
    ) {
      this._hoverPreview = undefined;
    }
    // imagesEnlarged 以 enhance.articleId 為準：好讀同篇 page-down 會 concat 出新
    // lines 參考但 articleId 不變，放大狀態因此在同篇捲動載入時保留；換文章／退出
    // 再進（articleId 變）才重置。
    const articleId = props.enhance && props.enhance.articleId;
    const prevArticleId = prev && prev.enhance && prev.enhance.articleId;
    if (prev && articleId !== prevArticleId) {
      // 走唯一入口：直接賦值欄位會漏掉容器 class（＝圖片尺寸的真正決定者）與
      // 存活中 slot 的 sizeMode，下一篇就會一開場就是大圖。
      this._setImagesEnlarged(false);
      this._setImageZoom(1);
      // 單張圖的暫時性灰階同理走唯一入口（直接清 Set 會漏掉已經掛著、還帶著
      // data-gray 的節點 ⇒ 下一篇一開場就有幾張莫名其妙的灰圖）。
      this._resetImagesGray();
      // 「點了才開圖」的解鎖（含長按全部開）是 per-article 的（js/image_load_gate.js）。
      resetImageUnlocks();
      // 開燈的 CSS 態同樣走唯一入口（直接賦值會漏掉容器 class）。**軌 B 不會被
      // 這裡還原**：pmore 的 bpref 是 per-connection 全域，下一篇文章仍是純文字
      // 模式，所以按鈕會依 enhance.rawMode 直接顯示成「關燈」（刻意，見
      // docs/handoff 決策 D6 → docs/enhanced-addon.md）。
      this._setLightsOn(false);
      this._mergeCaption = null;
      // AI 結果是 per-article 的：換文章一律丟掉（spanKey 只保證同一篇內唯一；
      // domainKey 含整列文字，舊判斷也沒有沿用價值）。
      this._captionAi = false;
      this._aiKeep = {};
      this._aiLink = {};
      this._aiFix = {};
    }
    // 設定關掉某顆浮動鈕 ⇒ 它的效果一併還原，否則「按鈕不見、效果還在、關不掉」。
    // 開燈只還原軌 A（CSS）：軌 B 要送鍵給 PTT，不在 render 裡做，按鈕會因
    // rawMode 仍是純文字而繼續顯示（見 _syncOverlays）。
    const enh = props.enhance;
    if (
      enh &&
      enh.mergeCaptionButton === false &&
      this._mergeCaption !== null
    ) {
      this._mergeCaption = null;
      this._captionAi = false;
      this.notifyLayoutChanged();
    }
    if (enh && enh.lightsButton === false) this._setLightsOn(false);
    // selectedPusher 由 term_view 帶進來（它仍是唯一真相），但 render 時一律讀
    // this._selectedPusher —— setCursorHighlight 慢路徑那種「不換 props 的
    // _render()」才不會讀到過期值。這行同時是**新建 controller 的種子**。
    this._selectedPusher =
      (props.enhance && props.enhance.selectedPusher) || null;
    this.props = props;
    this._render();
  }

  // 素色：只把這幾列字元照顏色畫出來（js/render_fallback.js：一般畫法丟例外時的最後一級）。
  // 上一次可能停在畫到一半的地方 ⇒ 不沿用它的任何快取，所有列換新；浮動工具（除錯錄製等）留著。
  renderPlain(lines, forceWidth) {
    const prev = this._plain ? this._nodes : null;
    if (!prev) {
      this._cache = null;
      this._prevFrame = null;
      this._nodes = []; // 這次也畫到一半才丟的話，下一次不能把舊畫面的節點當成素色的列來換
      this._staleNodes = [];
      this._pendingShift.clear();
      this._annotations = [];
      this.highlight = NO_HIGHLIGHT;
      this._hoverPreview = undefined;
      // 收拾舊畫面的附屬物：一般畫法的程式，收不乾淨也不能擋住素色。
      try {
        for (const slot of this._liveSlots) slot.destroy();
        this._chunkLayer.release();
        if (this.props) this._syncOverlays([], this.props.enhance);
      } catch {}
    }
    this._plain = true;
    const nodes = lines.map((chars, row) => {
      const node = buildPlainRow(chars, row, forceWidth);
      // 沒變的列留在原處：選取中的文字才不會每一幀被清掉。
      return prev && prev[row] && prev[row].isEqualNode(node)
        ? prev[row]
        : node;
    });
    if (prev && prev.length === nodes.length) {
      nodes.forEach((n, i) => {
        if (n !== prev[i]) prev[i].replaceWith(n);
      });
    } else {
      this.container.replaceChildren(...nodes, ...this._overlayNodes);
    }
    this._nodes = nodes;
  }

  // 把反向讀取累積下來的列號位移寫進 DOM（srow／data-row）。
  //
  // 反向讀取每插入一頁，接合點之後的每個沿用節點都位移同一段。舊版當幀就對整段
  // tail 逐節點 querySelectorAll + setAttribute ⇒ tail 8000 列時每幀數萬次 DOM
  // 寫入、整篇 O(n²)（超長文反向讀取每頁週期 20ms 一路變慢到 90ms，按鍵跟著卡）。
  // 現在只記在 _pendingShift，**讀 srow／data-row 的人先呼叫這裡**：選取反查
  // （term_view.getSelectionColRow）、_scrollToPageRow、接合幀的 _captureRowAnchor、
  // 本檔的 _toggleRowClass。沒有待結算的位移時是 O(1)。
  // 接合（J 消失 ⇒ annotationsKey 改變 ⇒ 全量重建）與 abort（tail 丟掉）都會換掉
  // 這些節點，所以反向結束後 DOM 契約與改版前逐字相同。
  syncRowIndex() {
    if (!this._pendingShift.size) return;
    for (const [node, delta] of this._pendingShift) shiftRowIndex(node, delta);
    this._pendingShift.clear();
  }

  // 上一幀第 row 列的頂層節點（null＝這一列不佔版面：dropHidden 移除／已併進合併塊）。
  // O(1)，不掃 DOM：文章導覽軸每次捲動都要量幾百個標記的位置（js/article_nav.js）。
  // `lines` 不是上一幀畫的那一份 ⇒ undefined（列號對不上，呼叫端別量）。
  rowNode(row, lines) {
    if (!this._prevFrame || this._prevFrame.lines !== lines) return undefined;
    return this._nodes[row] || null;
  }

  // 游標底色的套用點。term_view.applyCursorHighlight 是唯一呼叫者。
  //
  // 快路徑：整列底色（col 0，絕大多數情形）只是把 class 從舊列搬到新列，**不重畫**
  // ——舊版走 useState 會讓整個 Screen re-render（靠元素快取 bailout 才不致於重建
  // 每一列）。col > 0 的部分底色是包在 LinkSegmentBuilder 建的 wrapper span 裡，
  // 沒有辦法只換 class，退回重畫。
  // 手機列表卡片（enhance.listCards）的底色下在整張卡片本體、不吃 col（list_card.js），
  // body 列全是卡片 ⇒ 一律走快路徑，**包含從「沒有底色」（NO_HIGHLIGHT 的 col 是 0）
  // 開始的那一下**。**不可以重畫**：觸控 tap 的 mouseup 會移動 hover 底色（畫面有選取
  // 時 mousemove 不追 hover），重畫換掉手指下那張卡片 ⇒ Chromium 不發 click，tap 落空
  // （gesture_manager.cc：click 發給 mousedown／mouseup 目標的共同祖先）。症狀：底色移到
  // 那張卡片、文章沒開，再點一次才開。
  setCursorHighlight(next) {
    if (this._plain) return;
    const prev = this.highlight;
    const state = next || NO_HIGHLIGHT;
    if (
      prev.row === state.row &&
      prev.cls === state.cls &&
      prev.col === state.col
    )
      return;
    this.highlight = state;
    const enhance = this.props && this.props.enhance;
    const cards = !!(enhance && enhance.listCards);
    if ((prev.col === 0 && state.col === 0) || cards) {
      if (prev.row >= 0 && prev.cls)
        this._toggleRowClass(prev.row, prev.cls, false);
      if (state.row >= 0 && state.cls)
        this._toggleRowClass(state.row, state.cls, true);
      if (this._cache) this._cache.highlight = state;
      // 快路徑已經把 class 搬到正確的列上了 ⇒ 那些節點現在就是「新 highlight 下
      // 該有的樣子」，下一幀沿用它們是對的。不同步的話下一幀的 frame gate 會因為
      // highlight 對不上而整批重建（結果正確，但白白浪費）。
      if (this._prevFrame) this._prevFrame.highlight = state;
      return;
    }
    this._render();
  }

  // 推文者高亮的套用點。term_view.togglePusherHighlight 是唯一呼叫者。
  // 與 setCursorHighlight 的快路徑同構：**絕對不呼叫 _render()**，只把 class 搬到
  // 正確的列上。走重畫的年代 = 整份好讀長頁重算 + 每一列節點重建（症狀見
  // js/comment_parse.js#isPusherHighlighted 的註解）。
  setSelectedPusher(userid) {
    const next = userid || null;
    if (this._selectedPusher === next) return;
    this._selectedPusher = next;
    this._syncPusherClasses();
  }

  destroy() {
    this._captionAiTask.stop();
    this._urlAiTask.stop();
    this._fixAiTask.stop();
    destroyCaptionAi();
    destroyUrlAi();
    for (let i = 0; i < this._nodes.length; ++i) disposeNode(this._nodes[i]);
    this._nodes = [];
    this._staleNodes = [];
    this._chunkLayer.destroy();
    this._pendingShift.clear();
    this._annotations = [];
    this._liveSlots.clear();
    if (this._hoverHost) unmountFrom(this._hoverHost);
    if (this._floatTools) this._floatTools.el.remove();
    if (this._toolbarTools) this._toolbarTools.destroy();
    if (this._bodyView) {
      this._bodyView.removeEventListener("scroll", this._onListScroll);
      this._bodyView = null;
    }
    if (this._listReserveTimer != null) clearTimeout(this._listReserveTimer);
    this._listReserveTimer = null;
    this.onListScroll = null;
    this.container.removeEventListener("click", this._onContainerClick);
    this.container.removeEventListener("mousemove", this._onContainerMouseMove);
    this.container.removeEventListener("previewzoom", this._onPreviewZoom);
    this.container.remove();
    this._cache = null;
    this._prevFrame = null;
  }

  // --------------------------------------------------------------- 事件處理
  // 縮放會讓整份內容高度驟變，而捲動容器（.main）的 scrollTop 不變 → 視窗相對文章
  // 整個位移，被點的那張圖跑出視野。故點擊當下先記下錨點（此時讀到的還是**舊
  // layout**，正是我們要的 before 值），套用後立刻補回捲動位置。
  // 量測一律用 offsetTop/offsetHeight，不可用 getBoundingClientRect——見
  // scroll_anchor.js 開頭的座標系規則（.main 與 img 各有 transform scale）。
  _onContainerClick(e) {
    const t = e.target;
    if (!t || t.tagName !== "IMG" || !t.classList.contains("hyperLinkPreview"))
      return;
    this._withImageAnchor(t, () =>
      this._setImagesEnlarged(!this._imagesEnlarged),
    );
  }

  // 倍率列：dir +1／-1 一格、0 回 100%。錨點取按鈕所屬那張圖（同點圖放大）。
  _onPreviewZoom(e) {
    const detail = e.detail || {};
    const next = stepImageZoom(this._imageZoom, detail.dir);
    const img = detail.img && detail.img.isConnected ? detail.img : null;
    const apply = () => this._setImageZoom(next);
    if (img) this._withImageAnchor(img, apply);
    else apply();
    this._refocusTerminal();
  }

  // 套用一個會改變圖片尺寸的動作，並把 `el` 釘在原本的視窗位置（見上方說明）。
  _withImageAnchor(el, fn) {
    const scroller = this.container.closest(".main");
    const anchor = scroller
      ? {
          el,
          scroller,
          topBefore: offsetTopWithin(el, this.container),
          heightBefore: el.offsetHeight,
          scrollBefore: scroller.scrollTop,
        }
      : null; // 拿不到捲動容器就單純切換，不補償（不 crash）。
    fn();
    if (!anchor || !anchor.el.isConnected) return;
    anchor.scroller.scrollTop = computeAnchoredScrollTop({
      topBefore: anchor.topBefore,
      heightBefore: anchor.heightBefore,
      scrollBefore: anchor.scrollBefore,
      topAfter: offsetTopWithin(anchor.el, this.container),
      heightAfter: anchor.el.offsetHeight,
      maxScroll: anchor.scroller.scrollHeight - anchor.scroller.clientHeight,
    });
  }

  _onContainerMouseMove(e) {
    if (this._hoverPreview === undefined) return;
    this._hoverPos = { left: e.clientX, top: e.clientY };
    this._syncHoverPreview();
  }

  onHyperLinkMouseOver(e) {
    if (!this.props || !this.props.enableLinkHoverPreview) return;
    const href = e.currentTarget.href;
    // 座標要在這一刻就記下：本函式結尾會立刻渲染一次預覽，而 _hoverPos 原本只有
    // mousemove 會填 ⇒ 滑進連結後、第一次 mousemove 之前那一幀座標是 undefined，
    // OnHover 的 `left + 20` 算成 NaN（主控台噴 "`NaN` is an invalid value for
    // the `left` css style property"）。守護 tests/unit/hover_preview_position。
    if (Number.isFinite(e.clientX) && Number.isFinite(e.clientY)) {
      this._hoverPos = { left: e.clientX, top: e.clientY };
    }
    // P110 預覽卡的連結走 requestPreview 的同一份快取：懸停不畫卡（OnHover 只畫圖片），
    // 不走快取的話滑過一次就打一次 Worker。圖片照舊每次重新解析（暫時失敗滑過可重試）。
    const preview = (
      isLinkCardUrl(href)
        ? requestPreview(href)
        : of(href).then(resolveSrcToImageUrl)
    ).then(resolveWithImageDOM);
    // 同 requestPreview：不可預覽連結立即 reject，消費端（ImagePreviewer effect）
    // 晚一拍才掛 handler —— 先標記 handled，避免 unhandledrejection。
    preview.catch(() => {});
    this._hoverPreview = preview;
    this._syncHoverPreview();
  }

  onHyperLinkMouseOut() {
    if (this._hoverPreview === undefined) return;
    this._hoverPreview = undefined;
    this._syncHoverPreview();
  }

  // 按鈕切換純屬本控制器的內部狀態；換回終端機輸入焦點（隱藏 input #t），
  // 否則按鈕吃掉鍵盤、方向鍵失效。
  _refocusTerminal() {
    const input = document.getElementById("t");
    if (input) input.focus();
  }

  _toggleMergeCaption() {
    const v = this._mergeCaption;
    const next =
      v === null ? "imageFirst" : v === "imageFirst" ? "captionFirst" : null;
    // 循環回「還原排版」時把 AI 一起關掉（畫面上沒有合併塊，AI 開著沒有意義）。
    if (next === null) this._captionAi = false;
    this._mergeCaption = next;
    // 左欄比全寬窄（.mergedImageCol .easyReadingImg { max-width:100% }）⇒ 圖片顯示
    // 寬度改變 ⇒ 之前量到的 pinned 高度過期，必須在重畫前作廢。
    this.notifyLayoutChanged();
    this._rerender();
    this._refocusTerminal();
  }

  // AI 按鈕：關 → 開（若尚未合併就順手開成「上圖下文」），再按一次只關 AI，
  // 手動合併狀態保留（兩顆按鈕互不吃掉對方的狀態）。
  _toggleCaptionAi() {
    if (!this._captionAi && !this._mergeCaption)
      this._mergeCaption = "imageFirst";
    this._captionAi = !this._captionAi;
    this._rerender();
    this._refocusTerminal();
  }

  // 開燈鈕：軌 A 的 CSS 立刻生效（同步、零延遲），軌 B 只在偵測到「被 server 擦掉
  // 的隱藏內容」時才動 —— 那要請 App 替使用者切 pmore 的色彩顯示模式並重讀整篇
  // （見 pttchrome.jsx#onLightsRawMode）。關燈則把切過的模式切回預設格式化。
  _toggleLights() {
    const enhance = this.props && this.props.enhance;
    const ann = this._annotations || [];
    const next = !this._lightsActive();
    this._setLightsOn(next);
    const switchRawMode = enhance && enhance.onLightsRawMode;
    if (switchRawMode) {
      if (next) {
        if (ann.hasErasedHidden) switchRawMode(MFDISP_RAW_PLAIN);
      } else if (enhance.rawMode === MFDISP_RAW_PLAIN) {
        switchRawMode(0);
      }
    }
    this._syncLightsButton();
    this._refocusTerminal();
  }

  // 按鈕上顯示的「燈亮著嗎」。軌 B 切過模式之後畫面上已經沒有隱藏文字可提亮，
  // 但燈確實是亮的 —— 兩軌任一成立就算亮，否則使用者會找不到關燈的路。
  _lightsActive() {
    const enhance = this.props && this.props.enhance;
    return !!(
      this._lightsOn ||
      (enhance && enhance.rawMode === MFDISP_RAW_PLAIN)
    );
  }

  // 開燈不需要重建任何一列：容器 class 決定樣式（同 imagesEnlarged 的形狀）。
  _setLightsOn(next) {
    const domInSync = this.container.classList.contains("lightsOn") === next;
    if (this._lightsOn === next && domInSync) return;
    this._lightsOn = next;
    this.container.classList.toggle("lightsOn", next);
  }

  _syncLightsButton() {
    if (!this._lightsButton) return;
    this._lightsButton.update(this._lightsActive());
    this._syncFloatToolsActive();
  }

  // imagesEnlarged 不需要重建任何一列：容器 class 決定圖片尺寸，佔位盒只要知道
  // 現在是哪個模式（分模式各記一筆高度，見 lazy_media.recordSlotHeight）。
  _setImagesEnlarged(next) {
    // 早退守衛同時看 DOM：欄位對、class 卻沒跟上（有人繞過本入口直接改欄位）時
    // 不可早退，否則會靜默停在不同步狀態。
    const domInSync =
      this.container.classList.contains("imagesEnlarged") === next;
    if (this._imagesEnlarged === next && domInSync) return;
    this._imagesEnlarged = next;
    this._syncImageSize();
  }

  // 整頁圖片倍率（同 imagesEnlarged 的形狀：容器 class + CSS 變數決定尺寸，不重建列）。
  _setImageZoom(next) {
    const domInSync =
      this.container.classList.contains("imagesZoomed") ===
      (next !== 1 && !this._imagesEnlarged);
    if (this._imageZoom === next && domInSync) return;
    this._imageZoom = next;
    this._syncImageSize();
  }

  // 圖片尺寸的 DOM 同步唯一入口：兩個容器 class 互斥（放大態優先），倍率走
  // --img-zoom（寫在容器上：slot/content 不得有 runtime inline style，見
  // inline_preview_slot.js 檔頭硬不變量），再把 sizeMode 廣播給存活中的 slot。
  _syncImageSize() {
    const enlarged = this._imagesEnlarged;
    const zoomed = !enlarged && this._imageZoom !== 1;
    this.container.classList.toggle("imagesEnlarged", enlarged);
    this.container.classList.toggle("imagesZoomed", zoomed);
    if (zoomed)
      this.container.style.setProperty("--img-zoom", String(this._imageZoom));
    else this.container.style.removeProperty("--img-zoom");
    // 顯示框比「剛好夠用的縮圖」大 ⇒ 預覽換回原圖（js/image_fit.js）。縮小（倍率 < 100%）不用。
    setFullResWanted(enlarged || (zoomed && this._imageZoom > 1));
    const mode = this._sizeMode();
    diag("image.size", { mode, slots: this._liveSlots.size });
    for (const slot of this._liveSlots) slot.setSizeMode(mode);
  }

  // 單張圖的暫時性灰階（hover 圖片浮現的切換鈕）。狀態是 module 級、以 href 為鍵
  // （見 inline_preview_slot.js），這裡是**換文章重置**的唯一入口：清掉狀態之後
  // 還得叫每個存活中的 slot 把 data-gray 拿掉，否則畫面停在灰階、按鈕文字也錯。
  // 與 imagesEnlarged 同生命週期：同篇 page-down 保留、換文章／退出再進才重置。
  _resetImagesGray() {
    clearInlinePreviewGray();
    for (const slot of this._liveSlots) slot.syncGray();
  }

  // 推文區塊行距（pref commentBlockSpacing）：同 lightsOn／imagesEnlarged 的形狀 ——
  // 容器 class 決定樣式，不重建任何一列，也不進 annotationsKey。
  //
  // **判準是 stableRows 而不是 easyReading && pageState===3**：functionMode 原生鏡像
  // 與「防黑守門」兩條 fallback 也帶著 easyReading:true / pageState:3，畫的卻是活的
  // 24 列 buffer（見 js/screen_annotations.js 的 annotationsAreRowIndependent 註解）。
  // 那裡多出任何高度就打破「原生鏡像期間畫面必須不可捲」的不變量 ⇒ 復發「推文時
  // 游標戳出反白輸入匡」（docs/easy-reading.md）。stableRows 只在 term_view 渲染
  // buf.pageLines 的兩個呼叫點為真，正好就是「文章好讀累積長頁」。
  // 守護：tests/unit/comment_spacing_class.test.js
  _setCommentSpacing(next) {
    // 早退守衛同時看 DOM（同 _setImagesEnlarged）：欄位對、class 沒跟上時不可早退。
    const domInSync =
      this.container.classList.contains("commentSpacing") === next;
    if (this._commentSpacing === next && domInSync) return;
    this._commentSpacing = next;
    this.container.classList.toggle("commentSpacing", next);
  }

  // 已讀文章低亮（pref dimReadArticles）：列本身永遠帶 data-list-read（標註層
  // 無條件標），這裡只 toggle 容器 class ⇒ 切 pref 不重建任何一列、不進 annotationsKey。
  // 只有列表列會帶該屬性，所以不必再判畫面類型。守護：tests/unit/dim_read_class.test.js
  _setDimRead(next) {
    const domInSync = this.container.classList.contains("dimReadList") === next;
    if (this._dimRead === next && domInSync) return;
    this._dimRead = next;
    this.container.classList.toggle("dimReadList", next);
  }

  // 版面**寬度**改變的唯一入口（字級／視窗 resize 走 term_view.setTermFontSize，
  // 圖左字右合併走 _toggleMergeCaption）。佔位盒記的 pinned 高度是在舊寬度下量到
  // 的，換寬度就過期；aspect（原尺寸）與寬度無關，一律保留讓替身盒接手。
  // **不含 imagesEnlarged**：那是 sizeMode，本來就分模式各記一筆高度。
  notifyLayoutChanged() {
    invalidateInlinePreviewHeights();
    for (const slot of this._liveSlots) slot.invalidatePinned();
  }

  // ----------------------------------------------------------------- 渲染
  _rerender() {
    if (this.props) this._render();
  }

  _render() {
    if (this._plain) return;
    const { lines, enhance, forceWidth, enableLinkInlinePreview } = this.props;

    // ---- 增量重算快取（好讀文章累積頁專用）----
    // 前提由 `enhance.stableRows` 帶進來，term_view 只在渲染 buf.pageLines（好讀
    // 累積的長頁）時給。那裡的列是 cloneRow 出來的**快照**，append 之後永不再被
    // 寫，所以「列物件參考相同 ⇒ 內容相同」成立。原生 24 列畫面與列表視窗則是
    // term_buf 就地改寫的活 buffer：參考相同但內容每幀在變，套快取會畫出上一幀。
    const cacheKey = annotationsKey({
      enhance,
      // functionKeyRows 以倒數列號入 key（screen_annotate_cache#fnRowsKey）。
      lineCount: lines ? lines.length : 0,
      mergeCaption: this._mergeCaption,
      captionAi: this._captionAi,
      aiKeep: this._aiKeep,
      aiLink: this._aiLink,
      aiFix: this._aiFix,
      forceWidth,
      enableLinkInlinePreview,
      enableLinkHoverPreview: this.props.enableLinkHoverPreview,
      onHyperLinkMouseOver: this.onHyperLinkMouseOver,
      onHyperLinkMouseOut: this.onHyperLinkMouseOut,
    });
    const stableRows = !!(enhance && enhance.stableRows);
    this._setCommentSpacing(
      !!(
        enhance &&
        enhance.commentBlockSpacing &&
        enhance.easyReading &&
        enhance.pageState === PAGE_READING &&
        stableRows
      ),
    );
    this._setDimRead(!!(enhance && enhance.dimReadArticles));
    const prevCache = this._cache;
    // 可重用的形狀：純 append（suffix 0）；或反向讀取（End）把新頁插在接合點 J
    // （suffix > 0）。後者只在插入點不早於 J 時成立 —— tail 不編樓層，J 之後的列
    // 標註只取決於該列本身；插在 J 之前會讓後面每一列的樓層都變，只能全量重算。
    let shape = null;
    if (stableRows && prevCache && sameKey(prevCache.key, cacheKey)) {
      const sh = spliceShape(prevCache.lines, lines);
      const J = enhance ? enhance.reverseJunction : null;
      if (
        sh &&
        sh.removed === 0 &&
        (sh.suffix === 0 || (J != null && sh.prefix >= J))
      )
        shape = sh;
    }
    const reusable = shape ? prevCache : null;
    const computed = computeAnnotations(
      lines,
      enhance,
      this._mergeCaption,
      this._captionAi,
      this._aiKeep,
      this._aiLink,
      this._aiFix,
      reusable ? reusable.cache : null,
      shape,
    );
    const annotations = computed.annotations;

    this._syncAiTasks(annotations, enhance);

    // ---- dirty-row 逐列 patch 的整幀輸入（非 stableRows 專用）----
    // rowIndependent：這組 enhance 之下，每一列的 annotation 是不是只取決於該列
    //   自己（判準住在 screen_annotations.js，那裡才看得到所有跨列耦合）。
    // changedRows：term_view 從 buf.lineChangeds 帶下來的「server 這一幀寫了哪些
    //   列」。只有 lines 直接來自 buf.lines 的分支會給；沒給就是 null（＝這一幀
    //   不知道誰髒 ⇒ 不走 dirty-row 路徑）。
    const rowIndependent = annotationsAreRowIndependent(enhance);
    const changedRows =
      enhance && enhance.changedRows ? new Set(enhance.changedRows) : null;
    const nodes = this._buildNodes(lines, annotations, reusable, stableRows, {
      shape,
      key: cacheKey,
      rowIndependent,
      changedRows,
      stablePrefix: reusable ? computed.stablePrefix || 0 : 0,
    });
    this._cache =
      computed.cache && stableRows
        ? {
            key: cacheKey,
            lines,
            cache: computed.cache,
            annotations,
            nodes,
            highlight: this.highlight,
          }
        : null;
    this._nodes = nodes;
    // 與 _nodes 逐列對齊，_syncPusherClasses 據此判斷哪些列是推文列。
    this._annotations = annotations;
    // 必須排在 _buildNodes 之後：那裡讀的是**上一幀**的 _prevFrame。
    this._prevFrame = {
      lines,
      key: cacheKey,
      highlight: this.highlight,
      sizeMode: this._sizeMode(),
      rowIndependent,
    };

    this._syncOverlays(annotations, enhance);
    this._patchRows(nodes);
    // 沿用上一幀的節點不會自己更新 pusher class（它不在 annotation 裡）。只有
    // 「欄位被 update(props) 換掉、卻沒經過 setSelectedPusher」時才需要補一次；
    // 正常翻頁 append 兩者相等 ⇒ 這裡零成本，O(新增列) 的不變量不破。
    if (this._appliedPusher !== this._selectedPusher) this._syncPusherClasses();
  }

  // ---- 每列節點快取 ----
  // 重用條件三件（與舊版 Screen.jsx 的元素快取一字對應）：列內容（chars 參考，由
  // spliceShape 保證）、最終 annotation 物件參考、以及這一列的高亮狀態。
  // 反向讀取插入一頁之後，接合點之後的列整批位移：上一幀的節點照樣沿用，只把節點
  // 裡的 srow／data-row 改成新 index（shiftRowIndex）—— 圖片佔位盒與捲動錨點都保住。
  // mergeBlock 列例外——它的內容還取決於右欄那些說明行的 annotation，條件不只自己
  // 這一列，直接重建（只有使用者手動開「圖文並排」時才存在，且塊數有限）。
  _buildNodes(lines, annotations, reusable, stableRows, frame) {
    const prevNodes = reusable ? reusable.nodes : null;
    const prevAnnotations = reusable ? reusable.annotations : null;
    const prevHighlight = reusable ? reusable.highlight : NO_HIGHLIGHT;
    // 顏色（cls）或起始欄（col）換掉時整批失效——使用者在設定頁改底色／改列表點擊起點
    // 才會發生，罕見到不值得逐列記住上一次用的值。
    const sameHighlightCls =
      prevHighlight.cls === this.highlight.cls &&
      prevHighlight.col === this.highlight.col;
    const oldNodes = this._nodes;

    // ---- dirty-row 逐列 patch：整幀守門（原生／列表，非 stableRows）----
    // 通過的話，下面的逐列迴圈對「這一幀沒被寫過的列」**完全不建節點、不序列化**
    // ——省掉 buildRow + 兩次 outerHTML。任何一條不成立就退回既有的全量路徑
    // （每列重建 + outerHTML 比對），行為與導入這層之前逐字相同。
    // sizeMode 要另外比：annotationsKey 刻意不含它（_setImagesEnlarged 走 slot
    // 廣播、不重畫），但它會進 buildRow ⇒ 是節點重用的前提之一。
    const pf = stableRows ? null : this._prevFrame;
    const frameReuse =
      !!pf &&
      frame.rowIndependent &&
      pf.rowIndependent &&
      sameKey(pf.key, frame.key) &&
      pf.sizeMode === this._sizeMode() &&
      pf.highlight.cls === this.highlight.cls &&
      pf.highlight.col === this.highlight.col;
    const prevLines = frameReuse ? pf.lines : null;
    const frameHighlightRow = pf ? pf.highlight.row : -1;
    const changedRows = frame.changedRows;
    // 這批列是快照（存進去之後不再就地改寫）⇒ 列參考相同即內容相同。列表好讀的
    // 視窗（buffer/frozen）才有，見 term_view.buildListWindowLines。
    const rowIdentityStable = !!(
      this.props.enhance && this.props.enhance.rowIdentityStable
    );
    // 列表視窗的「位移重用」：body 是整段序列，往上補頁（PTT 看板從最新那頁進、往上
    // 捲是常態）在前面插入列、達上限 evict 頂端列，之後每一列都換了 index ⇒ 上面的
    // index 條件全部不成立，舊做法是整份序列（≈300 張卡片）逐列重建＋序列化比對。
    // 快照列（rowIdentityStable）的參考在別的 index 出現 ＝ 同一列搬家：沿用舊節點，
    // 只把 srow／data-row 改成新 index（與反向讀取的 shiftRowIndex 同一招）。
    // 只收上一幀**只出現一次**的列物件（共用的 blank 列會出現很多次，認不出誰是誰）；
    // used 擋同一個舊節點被兩列拿走（index 路徑與位移路徑都登記）。
    const movedFrom =
      frameReuse && rowIdentityStable ? uniqueLineIndex(prevLines) : null;
    const used = movedFrom ? new Set() : null;
    if (movedFrom) this.syncRowIndex();

    const shape = frame.shape;
    const insFrom = shape ? shape.prefix : prevNodes ? prevNodes.length : 0;
    const insTo = shape ? shape.prefix + shape.inserted : lines.length;
    // 前沿快路徑（screen_annotations.js 的 stablePrefix）：前綴的 annotation 與上一幀
    // 是同一批物件 ⇒ 逐列重用條件必然成立（mergeBlock 也是：圖文塊已定型，右欄說明
    // 列的標註同樣原封不動）——只剩高亮狀態要另外確認。整段 slice 沿用，迴圈只跑尾段。
    let from = 0;
    if (
      frame.stablePrefix > 0 &&
      prevNodes &&
      sameHighlightCls &&
      prevHighlight.row === this.highlight.row &&
      frame.stablePrefix <= prevNodes.length &&
      frame.stablePrefix <= insFrom
    ) {
      from = frame.stablePrefix;
    }
    const nodes = from ? prevNodes.slice(0, from) : new Array(lines.length);
    if (from) nodes.length = lines.length;
    this._stableFrom = from;
    for (let row = from; row < lines.length; ++row) {
      const ann = annotations[row];
      const p =
        row < insFrom ? row : row >= insTo ? row - (insTo - insFrom) : -1;
      if (
        prevNodes &&
        p >= 0 &&
        p < prevNodes.length &&
        prevAnnotations[p] === ann &&
        sameHighlightCls &&
        (prevHighlight.row === p) === (this.highlight.row === row) &&
        !(ann && ann.mergeBlock)
      ) {
        if (prevNodes[p] && p !== row) {
          const node = prevNodes[p];
          this._pendingShift.set(
            node,
            (this._pendingShift.get(node) || 0) + (row - p),
          );
        }
        nodes[row] = prevNodes[p];
        continue;
      }
      // ---- dirty-row 逐列重用 ----
      // prevLines[row] === lines[row] 是**承重條件**，一次擋掉三件事：
      //   1. 原生 24 列 ↔ 列表視窗 24 列互換（長度相同、來源不同）
      //   2. buf.lines ↔ buf.pageLines 互換
      //   3. term_buf.scroll() 的 unshift/pop/splice 把列物件換到別的 index
      // 所以呼叫端不需要自我宣告「這一幀是什麼來源」——那種 token 漏傳沒人擋得住。
      // 原生／列表的 lines 是 term_buf 就地改寫的活 buffer，列參考相同**不**代表
      // 內容相同，故必須再配一個「誰髒」的來源：changedRows（server 這一幀寫過的
      // 列）或 rowIdentityStable（這批列是快照）。
      if (
        frameReuse &&
        oldNodes[row] &&
        prevLines[row] === lines[row] &&
        (frameHighlightRow === row) === (this.highlight.row === row) &&
        (rowIdentityStable || (changedRows && !changedRows.has(row))) &&
        !(used && used.has(oldNodes[row]))
      ) {
        // 沿用的節點會被下面的 keep 集合收錄 ⇒ 不會被誤 dispose
        // （守護：tests/unit/render_dispose.test.js）。
        nodes[row] = oldNodes[row];
        if (used) used.add(oldNodes[row]);
        continue;
      }
      if (movedFrom) {
        const p = movedFrom.get(lines[row]);
        const node = p != null && p !== row ? oldNodes[p] : null;
        if (
          node &&
          !used.has(node) &&
          (frameHighlightRow === p) === (this.highlight.row === row)
        ) {
          shiftRowIndex(node, row - p);
          nodes[row] = node;
          used.add(node);
          continue;
        }
      }
      const built = this._buildRowNode(row, lines, annotations);
      if (built && ann && ann.reverseJunction)
        built.classList.add("reverseJunction");
      // 推文篩選展開出來的別人推文（P38）：淡一點，跟「只看的那個人」分得出來。
      if (built && ann && ann.filterShown)
        built.classList.add("commentFilterShown");
      // 原生／列表（非 stableRows）每幀都要重算，但畫面內容往往一字未變。序列化
      // 比對後沿用舊節點，可以省掉整列的 DOM 抽換——選取範圍與捲動位置因此不會
      // 每 30ms 被打斷一次。長頁走上面的參考快取，不必付這個序列化成本。
      if (
        !stableRows &&
        built &&
        oldNodes[row] &&
        !(used && used.has(oldNodes[row]))
      ) {
        const have = oldNodes[row];
        if (have.outerHTML === built.outerHTML) {
          disposeNode(built);
          nodes[row] = have;
          if (used) used.add(have);
          continue;
        }
      }
      nodes[row] = built;
    }
    // 這一幀沒有留下來的舊節點：收掉它們的佔位盒。
    // 前沿快路徑：前綴的節點兩幀相同（oldNodes 就是上一幀的 nodes），只比尾段。
    const keep = new Set();
    for (let i = from; i < nodes.length; ++i) if (nodes[i]) keep.add(nodes[i]);
    const stale = [];
    for (let i = from; i < oldNodes.length; ++i) {
      if (oldNodes[i] && !keep.has(oldNodes[i])) {
        disposeNode(oldNodes[i]);
        this._pendingShift.delete(oldNodes[i]);
        stale.push(oldNodes[i]);
      }
    }
    this._staleNodes = stale;
    return nodes;
  }

  // 單一列 → DOM 節點（null ＝ 這一列不佔版面：黑名單 dropHidden、已併進圖文合併
  // 右欄、已併進同作者推文塊）。
  _buildRowNode(row, lines, annotations) {
    const { enhance, forceWidth, enableLinkInlinePreview } = this.props;
    // dropHidden: 好讀累積成一整份長捲頁，黑名單推文整列移除（不留空行）。固定的
    // 原生 grid 則保留該列並隱藏（visibility:hidden），以維持終端機對齊。移除**不會**
    // 位移其餘列的 row/data-row（絕對 pageLines index），跨缺口的選取複製才不會錯位。
    const dropHidden = !!(enhance && enhance.dropHidden);
    const ann = annotations[row];
    const onToggle = enhance && enhance.onCommentFilterToggle;
    if (dropHidden && ann && ann.filterExpanded) {
      // 展開的串（P38）：「收起 N 則」＋第一列本身（黑名單列照藏，只剩細線）。外層 div
      // 只在展開時出現；佔位盒掛在外層（disposeNode 只看頂層節點）。
      const bar = buildFilterSkipNode(row, ann.filterExpanded, ann, onToggle);
      if (ann.hidden) return bar;
      // 借用同一份 annotations 畫第一列本身（暫換這一列的標註、畫完換回）。
      let inner;
      annotations[row] = { ...ann, filterExpanded: undefined };
      try {
        inner = this._buildRowNode(row, lines, annotations);
      } finally {
        annotations[row] = ann;
      }
      if (!inner) return bar;
      const wrap = el("div", { class: "commentFilterExpandedHead" }, [
        bar,
        inner,
      ]);
      wrap.__slots = inner.__slots;
      inner.__slots = null;
      return wrap;
    }
    if (dropHidden && ann && ann.hidden)
      return ann.filterSkip
        ? buildFilterSkipNode(row, ann.filterSkip, ann, onToggle)
        : null;
    // 長引言收起（P106，render/quote_fold.js）：收起的列照常畫、包進 until-found；露出來的最後一行
    // 下面接「展開引言」鈕。借用同一份 annotations 畫列本身（暫換這一列的標註、畫完換回，同 filterExpanded）。
    if (dropHidden && ann && (ann.quoteHidden || ann.quoteSkip)) {
      const onQuote = enhance && enhance.onQuoteExpand;
      let inner;
      annotations[row] = {
        ...ann,
        quoteHidden: undefined,
        quoteSkip: undefined,
      };
      try {
        inner = this._buildRowNode(row, lines, annotations);
      } finally {
        annotations[row] = ann;
      }
      if (ann.quoteHidden) {
        if (!inner) return null;
        const fold = buildQuoteFold(inner, ann.quoteKey, onQuote);
        fold.__slots = inner.__slots;
        inner.__slots = null;
        return fold;
      }
      const head = buildQuoteSkipHead(
        inner,
        row,
        ann.quoteSkip,
        ann.quoteKey,
        onQuote,
      );
      if (inner) {
        head.__slots = inner.__slots;
        inner.__slots = null;
      }
      return head;
    }
    // 剛送出的留言（render/just_sent_edit.js）：照常畫那一列，節點裡最後面多一顆「修改這則留言」。
    if (dropHidden && ann && ann.justSentEdit) {
      let node;
      annotations[row] = { ...ann, justSentEdit: undefined };
      try {
        node = this._buildRowNode(row, lines, annotations);
      } finally {
        annotations[row] = ann;
      }
      if (node)
        node.appendChild(
          buildJustSentEdit(
            ann.justSentEdit,
            enhance.justSent.userid,
            enhance.onEditJustSent,
          ),
        );
      return node;
    }
    // 說明行已併入所屬圖行的右欄；連續同作者推文的後續列已併進 run 首列。
    if (ann && ann.mergedInto !== undefined) return null;
    if (ann && ann.mergedIntoComment !== undefined) return null;
    // 被切成好幾列的段落（js/article_paragraphs.js）：一段一個區塊，裡面每一列照舊是自己的
    // bbsrow（srow／data-row 都在），由 CSS 排成行內接續。
    if (ann && ann.mergedIntoParagraph) return null;
    if (ann && ann.commentParagraph) {
      const slots = [];
      const rows = [];
      for (let i = 0; i < ann.commentParagraph; ++i)
        rows.push(this._renderRow(row + i, lines, annotations, slots));
      const block = el(
        "div",
        {
          class:
            "articleParagraph commentParagraph" +
            (ann.modern ? " commentParagraphHead" : "") +
            (ann.modernFollow !== undefined ? " commentParagraphFollow" : ""),
        },
        rows,
      );
      this._adopt(block, slots);
      return block;
    }
    if (ann && ann.paragraph) {
      const slots = [];
      const block = el(
        "div",
        { class: "articleParagraph" },
        ann.paragraph.map((keep, i) =>
          this._renderRow(row + i, lines, annotations, slots, keep),
        ),
      );
      this._adopt(block, slots);
      return block;
    }

    if (ann && ann.mergeCommentRun) {
      const m = ann.mergeCommentRun;
      // 手機推文卡片（docs/mobile.md「推文卡片」）：合併塊不經 _renderRow，這裡另接一次。
      const card =
        enhance && enhance.commentCards
          ? this._buildCommentCardNode(
              row,
              m.chars,
              mergedCommentCardRegions(m),
              ann,
              m,
            )
          : null;
      if (card) return card;
      // data-row＝run 首列的絕對 pageLines index。塊內複製以 DOM 選取為準
      // （^C 走 window.getSelection().toString()）；getText 的 col 對映在合併段內
      // 失真，已知取捨（同 mergedImageBlock 的脈絡）。
      // 懸掛縮排寬度＝首則內容起始欄 × 半形字寬（forceWidth 是全形字像素寬）
      // → 第 2 則起與第一則的內容對齊（main.css .mergedCommentBlock）。
      const built = buildRow({
        chars: m.chars,
        row,
        forceWidth,
        enableLinkInlinePreview,
        highlightClass:
          this.highlight.row === row ? this.highlight.cls : undefined,
        highlightColStart:
          this.highlight.row === row ? this.highlight.col : undefined,
        floor: ann.floor,
        pusher: ann.pusher,
        pusherContentCol: ann.contentCol,
        // 逐行（每則一行）的內容結尾欄 → data-pusher-end="a,b,c"；日期欄全塊共用。
        // 懸掛縮排讓欄位與原生逐列相同，滑鼠可點區照位置比照（App.pusherClickRangeOf）。
        pusherContentEnd: m.lineEnds ? m.lineEnds.join(",") : undefined,
        pusherDateEnd: m.dateEnd,
        pusherHighlight: isPusherHighlighted(ann, this._selectedPusher),
        authorIdStart: ann.authorIdStart,
        authorIdEnd: ann.authorIdEnd,
        authorIdKind: ann.authorIdKind,
        mentionsSelf: ann.mentionsSelf,
        newCommentsStart: ann.newCommentsStart,
        justPushed: ann.justPushed,
        fixedUrls: m.fixedUrls,
        mentions: m.mentions,
        aids: m.aids,
        giveaways: m.giveaways,
        bareDomains: m.bareDomains,
        onHyperLinkMouseOver: this.onHyperLinkMouseOver,
        onHyperLinkMouseOut: this.onHyperLinkMouseOut,
        sizeMode: this._sizeMode(),
      });
      const wrapper = el(
        "div",
        {
          class: "mergedCommentBlock",
          style: {
            "--merged-comment-indent": `${(m.contentStart * forceWidth) / 2}px`,
          },
        },
        built.node,
      );
      this._adopt(wrapper, built.slots);
      return wrapper;
    }

    if (ann && ann.mergeBlock) {
      const { captionStart, captionEnd } = ann.mergeBlock;
      const slots = [];
      const image = this._renderRow(row, lines, annotations, slots);
      const captionRows = [];
      for (let r = captionStart; r <= captionEnd; ++r) {
        const cAnn = annotations[r];
        if (dropHidden && cAnn && cAnn.hidden) continue;
        captionRows.push(this._renderRow(r, lines, annotations, slots));
      }
      // 右欄不換行：寬度＝最寬翻譯行的顯示欄數（半形1/全形2）× 半形字寬。
      // forceWidth 是全形字強制的像素寬 → 半形 ≈ forceWidth/2；+1 全形字寬當緩衝。
      // 上限 55% 交給 CSS max-width 守（極長行時退回換行，見 main.css pre-wrap）。
      const captionColStyle = annotations.captionMaxCols
        ? { width: `${(annotations.captionMaxCols / 2 + 1) * forceWidth}px` }
        : undefined;
      const wrapper = el("div", { class: "mergedImageBlock" }, [
        el("div", { class: "mergedImageCol" }, image),
        el(
          "div",
          { class: "mergedCaptionCol", style: captionColStyle },
          captionRows,
        ),
      ]);
      this._adopt(wrapper, slots);
      return wrapper;
    }

    const slots = [];
    const node = this._renderRow(row, lines, annotations, slots);
    this._adopt(node, slots);
    return node;
  }

  // 一列的 <Row> 等價物。抽出來是因為圖文合併時說明行要從頂層移進右欄，兩處必須
  // 用同一份渲染（row/data-row 保留絕對 pageLines index，選取複製才不壞）。
  // keep：段落裡的列（見 _buildRowNode）只畫前 keep 格；0＝整列；其他列不給。
  _renderRow(row, lines, annotations, slots, keep) {
    const { forceWidth, enableLinkInlinePreview } = this.props;
    const ann = annotations[row];
    // 手機列表卡片（term_view.listCards，docs/mobile.md「Phase 4」）：只換 body 列，
    // header／footer（容器直系子層）照舊。body 範圍與 _patchRows 同一個定義。
    const enhance = this.props.enhance;
    // 手機好讀文章的檔頭（render/article_meta_card.js）：作者／標題／時間改成卡片、分隔線
    // 收起。只看該列自己（列號＋文字形狀），認不出就照舊。
    // 手機好讀文章的文末補白（computeAnnotations 的 trailingBlank）：收起、契約保留。
    if (enhance && enhance.commentCards && ann && ann.trailingBlank)
      return buildCollapsedRow(row, "articleTrailingBlankRow");
    if (enhance && enhance.commentCards && row < ARTICLE_META_MAX_ROWS) {
      const meta = buildArticleMetaRow(lines[row], row);
      if (meta) return meta;
    }
    // 手機推文卡片：新格式推文（P60，enhance.modernCommentCards）。標頭列一張卡片、續行接在
    // 它下面；都只看該列自己的 annotation（續行的 modernBodyCol 由 ModernCommentThread 算好）。
    // 認不出退回 buildRow。
    if (
      enhance &&
      enhance.commentCards &&
      enhance.modernCommentCards &&
      ann &&
      !ann.hidden &&
      (ann.modern || ann.modernBody)
    ) {
      const card = this._buildModernCommentCard(row, lines[row], ann);
      if (card) {
        for (let i = 0; i < card.slots.length; ++i) slots.push(card.slots[i]);
        return card.node;
      }
    }
    // 手機推文卡片：單一推文列（合併塊在 _buildRowNode 另接）。認不出推文形狀退回 buildRow。
    if (enhance && enhance.commentCards && ann && ann.pusher && !ann.hidden) {
      const card = this._buildCommentCard(
        row,
        lines[row],
        commentCardRegions(lines[row]),
        ann,
        ann,
      );
      if (card) {
        for (let i = 0; i < card.slots.length; ++i) slots.push(card.slots[i]);
        return card.node;
      }
    }
    // 手機主功能表（enhance.menuCards，docs/mobile.md「Phase 5」）：選單項畫成大按鈕，
    // 空白列收起來讓出高度；標題列（第 0 列，標題已在 App Bar）與狀態列（末列）也收起。
    // 都只看該列自己 ⇒ dirty-row patch 的列獨立前提不破（menuCards 進 annotationsKey，
    // 切換時整批重建）。末列是 prompt 時 buf.isMenuScreen() 不成立 ⇒ 不是 menu 畫面，
    // 收不到它。
    if (enhance && enhance.menuCards) {
      // 動態看板收成一列（P87，js/menu_banner.js）：只看該列自己（列號＋有沒有字）。
      // 展開時標題列改畫「收起」；收起時動態看板區有字的列各畫一條摘要（CSS 只留第一條）。
      const banner =
        enhance.menuCards === true ? enhance.menuBanner : undefined;
      if (banner === "expanded" && row === 0)
        return buildMenuBannerBar({
          row,
          kind: "head",
          onToggle: enhance.onMenuBannerToggle,
        });
      if (
        banner === "collapsed" &&
        isMenuBannerRow(row) &&
        row < lines.length - 1
      ) {
        // 整列空白才收掉；有東西但沒有可讀的字（純框線、色塊）也畫一條（artOnly），
        // 整片都是圖的看板才不會連「展開」都沒有（CSS 有可讀的那條時就藏 artOnly）。
        if (isBlankRow(lines[row])) return buildMenuBlankRow(row);
        const summary = bannerSummaryText(rowToText(lines[row]));
        return buildMenuBannerBar({
          row,
          kind: "summary",
          text: summary || i18n("menuBanner_art"),
          artOnly: !summary,
          onToggle: enhance.onMenuBannerToggle,
        });
      }
      if (banner === "collapsed" && isUsongAlertRow(row, rowToText(lines[row])))
        return buildMenuBlankRow(row);
      // 精華區（P88，render/essence_card.js）：標題列改畫「板名 精華區 › 這一層」一列小字。
      if (enhance.menuCards === "essence" && row === 0)
        return buildEssenceCrumb({ chars: lines[row], row });
      if (row === 0 || row === lines.length - 1)
        return buildCollapsedRow(row, "menuChromeRow");
      // 信件列表（P31，render/mail_card.js）：信件列畫成卡片，欄位標題列收起（卡片自己
      // 帶寄件人／日期）；按鍵說明列照舊縮小格線（功能鍵可點），P59 開著時收起。
      if (enhance.menuCards === "mail") {
        const rowText = rowToText(lines[row]);
        if (MAIL_HEADER_RE.test(rowText))
          return buildCollapsedRow(row, "menuChromeRow");
        // P59：按鍵說明列也收起（動作在底部導覽）；只看該列自己，認不出照舊縮小格線。
        if (enhance.mailHideKeyHint && isMailKeyHintRow(rowText, row))
          return buildCollapsedRow(row, "menuChromeRow");
        const mail = buildMailCard({
          chars: lines[row],
          row,
          highlightClass:
            this.highlight.row === row ? this.highlight.cls : undefined,
        });
        if (mail) return mail.node;
        if (isBlankRow(lines[row])) return buildMenuBlankRow(row);
      } else if (enhance.menuCards === "essence") {
        // 精華區（P88）：項目列畫成卡片、欄位標題列收起（卡片自己帶編選者／日期）；
        // 按鍵說明列（新版第 1 列）照舊縮小格線（功能鍵可點）。只看該列自己。
        if (ESSENCE_HEADER_RE.test(rowToText(lines[row])))
          return buildCollapsedRow(row, "menuChromeRow");
        const card = buildEssenceCard({
          chars: lines[row],
          row,
          highlightClass:
            this.highlight.row === row ? this.highlight.cls : undefined,
        });
        if (card) return card.node;
        if (isBlankRow(lines[row])) return buildMenuBlankRow(row);
      } else if (enhance.menuCards === "classroot") {
        // 分類看板根目錄（P99）：群組列畫成大按鈕，其餘（上方寫死的 ANSI 圖、空白列）收起。
        // 只看該列自己。
        const card = buildClassRootCard({
          chars: lines[row],
          row,
          highlightClass:
            this.highlight.row === row ? this.highlight.cls : undefined,
        });
        if (card) return card.node;
        return buildCollapsedRow(row, "menuChromeRow");
      } else {
        const card = buildMenuCard({
          chars: lines[row],
          row,
          highlightClass:
            this.highlight.row === row ? this.highlight.cls : undefined,
        });
        if (card) return card.node;
        if (isBlankRow(lines[row])) return buildMenuBlankRow(row);
      }
    }
    const ls = enhance && enhance.listScroll;
    // 手機列表卡片：header（看板名、按鍵說明、欄位標題）與 footer 收起 —— 看板名在
    // App Bar、動作在底部導覽；視口吃下整個高（mobile_layout.listViewportGeometry）。
    if (
      enhance &&
      enhance.listCards &&
      ls &&
      (row < ls.bodyStart || row === lines.length - 1)
    )
      return buildCollapsedRow(row, "listChromeRow");
    if (
      enhance &&
      enhance.listCards &&
      ls &&
      row >= ls.bodyStart &&
      row < lines.length - 1
    ) {
      return buildListCard({
        chars: lines[row],
        row,
        kind: enhance.listCards,
        hideTitleBox: !!enhance.listCardHideTitleBox,
        boardUnread: !!enhance.listCardBoardUnread,
        endHint: !!enhance.listCardEndHint,
        forceWidth,
        highlightClass:
          this.highlight.row === row ? this.highlight.cls : undefined,
        listAuthor: ann && ann.listAuthor,
        listTitle: ann && ann.listTitle,
        listRead: ann && ann.listRead,
        listNewPush: ann && ann.listNewPush,
        listFollowed: ann && ann.listFollowed,
      }).node;
    }
    const built = buildRow({
      chars: keep ? lines[row].slice(0, keep) : lines[row],
      row,
      forceWidth,
      enableLinkInlinePreview,
      highlightClass:
        this.highlight.row === row ? this.highlight.cls : undefined,
      highlightColStart:
        this.highlight.row === row ? this.highlight.col : undefined,
      floor: ann && ann.floor,
      hidden: ann && ann.hidden,
      pusher: ann && ann.pusher,
      pusherCont: ann && ann.pusherCont,
      pusherFloor: ann && ann.seq,
      pusherIdCol: ann && ann.idCol,
      pusherContentCol: ann && ann.contentCol,
      pusherContentEnd: ann && ann.contentEnd,
      pusherDateEnd: ann && ann.dateEnd,
      listAuthor: ann && ann.listAuthor,
      listTitle: ann && ann.listTitle,
      listRead: ann && ann.listRead,
      listNewPush: ann && ann.listNewPush,
      listFollowed: ann && ann.listFollowed,
      pusherHighlight: isPusherHighlighted(ann, this._selectedPusher),
      authorIdStart: ann && ann.authorIdStart,
      authorIdEnd: ann && ann.authorIdEnd,
      authorIdKind: ann && ann.authorIdKind,
      mentionsSelf: ann && ann.mentionsSelf,
      newCommentsStart: ann && ann.newCommentsStart,
      justPushed: ann && ann.justPushed,
      fixedUrls: ann && ann.fixedUrls,
      mentions: ann && ann.mentions,
      aids: ann && ann.aids,
      giveaways: ann && ann.giveaways,
      bareDomains: ann && ann.bareDomains,
      // 內文跨行連結（src/js/body_wrap.js）。**上面的 mergeCommentRun 合併分支同樣
      // 不傳**：推文的跨行接合由 url_wrap.js 走 fixedUrls，這條只管內文列。
      wrapUrls: ann && ann.wrapUrls,
      // 功能鍵按鈕。**上面的 mergeCommentRun 合併分支刻意不傳**：那條路的 chars 是
      // comment_merge.buildMergedCommentChars 重組的新序列，原列的 col 範圍全部失效
      // （同理它對 mentions/aids 也改用 m.* 而非 ann.*）。功能鍵列永遠不是推文列。
      fnKeys: ann && ann.fnKeys,
      boardUnread: ann && ann.boardUnread,
      blacklistNotice: ann && ann.blacklistNotice,
      onHyperLinkMouseOver: this.onHyperLinkMouseOver,
      onHyperLinkMouseOut: this.onHyperLinkMouseOut,
      sizeMode: this._sizeMode(),
    });
    // 手機好讀文章折行後的懸掛縮排（P86，js/hang_indent.js）：只看該列自己的行首空白，
    // 不動文字（複製不變）。推文、檔頭、合併塊在上面各自的分支，不會走到這裡。
    if (
      enhance &&
      enhance.commentCards &&
      enhance.hangIndent &&
      keep === undefined &&
      !(ann && ann.hidden)
    )
      applyHangIndent(built.node, hangIndentOf(rowToText(lines[row])));
    // 手機好讀文章內文行距（js/line_spacing.js）：只看該列自己分類（一般／空白／ANSI 圖），
    // 行距由 CSS 依 pref 的 body class 加 ⇒ 不進 annotationsKey，切開關不必重畫。
    if (enhance && enhance.commentCards && !(ann && ann.hidden)) {
      applyArticleLineClasses(built.node, lines[row]);
      if (isLiveBannerRow(rowToText(lines[row])))
        built.node.classList.add("liveBanner", "b1");
    }
    for (let i = 0; i < built.slots.length; ++i) slots.push(built.slots[i]);
    return built.node;
  }

  // 推文卡片（render/comment_card.js）。links ＝帶 fixedUrls／mentions…的來源：單列是
  // ann 本身，合併塊是 ann.mergeCommentRun（欄號對應合併後的 chars）。regions 為 null
  // ＝認不出推文形狀 ⇒ 回 null，caller 照舊畫。
  _buildCommentCard(row, chars, regions, ann, links) {
    if (!regions) return null;
    const { forceWidth, enableLinkInlinePreview } = this.props;
    return buildCommentCard({
      chars,
      regions,
      row,
      forceWidth,
      enableLinkInlinePreview,
      highlightClass:
        this.highlight.row === row ? this.highlight.cls : undefined,
      floor: ann.floor,
      pusher: ann.pusher,
      pusherContentCol: ann.contentCol,
      pusherHighlight: isPusherHighlighted(ann, this._selectedPusher),
      authorIdStart: ann.authorIdStart,
      authorIdKind: ann.authorIdKind,
      mentionsSelf: ann.mentionsSelf,
      newCommentsStart: ann.newCommentsStart,
      justPushed: ann.justPushed,
      fixedUrls: links.fixedUrls,
      mentions: links.mentions,
      aids: links.aids,
      giveaways: links.giveaways,
      bareDomains: links.bareDomains,
      onHyperLinkMouseOver: this.onHyperLinkMouseOver,
      onHyperLinkMouseOut: this.onHyperLinkMouseOut,
      sizeMode: this._sizeMode(),
    });
  }

  _buildModernCommentCard(row, chars, ann) {
    const { forceWidth, enableLinkInlinePreview } = this.props;
    const o = {
      chars,
      row,
      forceWidth,
      enableLinkInlinePreview,
      highlightClass:
        this.highlight.row === row ? this.highlight.cls : undefined,
      pusher: ann.pusher,
      pusherCont: ann.pusherCont,
      pusherFloor: ann.seq,
      follow: ann.modernFollow,
      pusherHighlight: isPusherHighlighted(ann, this._selectedPusher),
      authorIdStart: ann.authorIdStart,
      authorIdBare: ann.authorIdBare,
      joinSpace: ann.joinSpace,
      authorIdKind: ann.authorIdKind,
      mentionsSelf: ann.mentionsSelf,
      newCommentsStart: ann.newCommentsStart,
      justPushed: ann.justPushed,
      fixedUrls: ann.fixedUrls,
      mentions: ann.mentions,
      aids: ann.aids,
      giveaways: ann.giveaways,
      bareDomains: ann.bareDomains,
      wrapUrls: ann.wrapUrls,
      onHyperLinkMouseOver: this.onHyperLinkMouseOver,
      onHyperLinkMouseOut: this.onHyperLinkMouseOut,
      sizeMode: this._sizeMode(),
    };
    if (ann.modern) {
      // 原PO 裸文字（ann.opBare，畫面上沒有 id）：用 annotation 認出的 id 重認同一列。
      const regions = modernCommentCardRegions(
        chars,
        ann.opBare ? ann.opName || ann.userid : null,
      );
      return regions ? buildModernCommentCard({ ...o, regions }) : null;
    }
    return buildModernCommentCont({ ...o, bodyCol: ann.modernBodyCol });
  }

  _buildCommentCardNode(row, chars, regions, ann, links) {
    const card = this._buildCommentCard(row, chars, regions, ann, links);
    if (!card) return null;
    this._adopt(card.node, card.slots);
    return card.node;
  }

  _sizeMode() {
    return imageSizeMode(this._imagesEnlarged, this._imageZoom);
  }

  // 把這一列建立的佔位盒掛到它的頂層節點上，並記進存活集合（imagesEnlarged 切換
  // 要逐一通知）。節點被丟棄時由 disposeNode 收掉。
  _adopt(node, slots) {
    node.__slots = slots;
    for (let i = 0; i < slots.length; ++i) {
      const slot = slots[i];
      this._liveSlots.add(slot);
      const origDestroy = slot.destroy;
      slot.destroy = () => {
        this._liveSlots.delete(slot);
        origDestroy();
      };
    }
  }

  // 把容器的列區塊調成 `nodes` 的樣子。逐位置比對＋就地搬移：沒變的節點原封不動
  // 留在 DOM 裡（好讀累積頁的常態是純 append，這裡就只會做 appendChild）。
  //
  // 列表好讀（enhance.listScroll）多一層：**整段緩衝**（過濾後序列，上限
  // MAX_LIST_ROWS≈300 列）都畫進一個固定高度（＝原本 body 那 20 列）的捲動視口
  // 節點，捲動本身交給瀏覽器 —— 與文章好讀模式同一套引擎。header/footer 留在
  // 容器直系子層 ⇒ 不跟著捲、也不必靠不透明背景去蓋住捲進來的內容。列節點本身
  // 完全沒變（data-row／內容／快取都一樣），只是換了父節點。
  //
  // body 的範圍＝`[bodyStart, nodes.length-1)`：footer 恆是最後一列（它的
  // data-row 因此會隨序列長度變動，那是對的——data-row 的定義就是「傳給
  // <Screen> 的 lines index」，見 term_view._renderScreenLines）。
  _patchRows(nodes) {
    const ls = this.props.enhance && this.props.enhance.listScroll;
    // 列區塊的右邊界＝第一個浮層節點（浮層永遠排在最後）。取 isConnected 的那個：
    // 拿到一個已經被移出 DOM 的節點當終點，下面的清理迴圈會一路把浮層也掃掉。
    const stop = this._overlayNodes.find((n) => n.isConnected) || null;
    const enhance = this.props.enhance;
    if (!ls && enhance && enhance.stableRows) {
      // 好讀累積長頁：列分塊排進 div.screenChunk（content-visibility，見 screen_chunk.js）。
      const J = enhance.reverseJunction;
      this._chunkLayer.patch(
        nodes,
        this._staleNodes,
        stop,
        J != null ? J : null,
        this._stableFrom || 0,
      );
      return;
    }
    // 離開長頁：塊不在 nodes 裡 ⇒ 由 _patchInto 的清理迴圈移除，這裡只收記帳。
    if (this._chunkLayer.size) this._chunkLayer.release();
    if (!ls) {
      // 非列表好讀：視口節點若還在，會因為不在 nodes 裡而被下面的清理迴圈移除。
      this._patchInto(this.container, nodes, stop);
      return;
    }
    const bodyEnd = Math.max(ls.bodyStart, nodes.length - 1);
    const bodyNodes = nodes.slice(ls.bodyStart, bodyEnd);
    const view = this._ensureBodyView(ls);
    const outer = nodes
      .slice(0, ls.bodyStart)
      .concat([view], nodes.slice(bodyEnd));
    this._patchInto(this.container, outer, stop);
    this._patchInto(view, bodyNodes, null);
  }

  // 列表好讀 body 的捲動視口。高度＝body 列數 × 列高（版面總高不變：它取代的就是
  // 那 20 列），內容比它高的部分就是可捲距離。
  //
  // `scrollable=false`（交易 frozen／pref 關掉原生捲動）走 `overflow:hidden`：
  // hidden 的元素**仍是 scroll container**，scrollTop 與 scrollTo() 照常有效，
  // 只是使用者輸入捲不動它。這是「吞掉捲動」的唯一可行做法 —— window 上的 wheel
  // listener 在 Chrome 是 passive-by-default，preventDefault() 是 no-op
  // （見 pttchrome.jsx#mouse_scroll）。
  _ensureBodyView(ls) {
    if (!this._bodyView) {
      this._bodyView = el("div", { class: "listBodyView" });
      this._bodyView.addEventListener("scroll", this._onListScroll, {
        passive: true,
      });
      this._setListReserve(this._listReserveTarget);
    }
    const h = (ls.viewportPx || 0) + "px";
    if (this._bodyView.style.height !== h) this._bodyView.style.height = h;
    const ov = ls.scrollable ? "auto" : "hidden";
    if (this._bodyView.style.overflowY !== ov) {
      diag("listView.overflow", {
        from: this._bodyView.style.overflowY,
        to: ov,
      });
      this._bodyView.style.overflowY = ov;
    }
    return this._bodyView;
  }

  // ---- 列表好讀的捲動存取（唯一入口）----------------------------------------
  // ListSession 一律透過這幾支動 DOM，不直接碰節點：捲動語意的 unit 測試以替身
  // controller 驅動，集中在這裡才替換得乾淨。
  // 視口節點現在還在 DOM 上嗎。它是常駐快取（切到文章／原生鏡像時被 _patchRows
  // 移出容器，物件本身留著），而 **detached 節點的 scrollTop 恆為 0** —— 那是
  // 「沒有資訊」，不是「捲到最上面」。ListSession 的 captureScrollAnchor 必須靠
  // 這一支分辨兩者，否則退出文章那一幀會把錨定到緩衝最舊的一列。
  hasListViewport() {
    return !!(this._bodyView && this._bodyView.isConnected);
  }

  // 以下的 px 一律是**內容座標**（第一列的頂端＝0），不含頂端保留區。保留區在
  // 視野裡時讀到負值。
  getListScrollTop() {
    const v = this._bodyView;
    if (!v || !v.isConnected) return v ? v.scrollTop : 0;
    return v.scrollTop - this._listReservePx;
  }

  // 手機工具列「到底」⇄「到頂」（toolbar_end_to_top.js）：top＝離已載入第一列多遠（內容座標，
  // 同 getListScrollTop），bottomGap＝離捲動底部多遠。視口不在 DOM 上 ⇒ null（沒有資訊）。
  getListScrollPos() {
    const v = this._bodyView;
    if (!v || !v.isConnected) return null;
    return {
      top: v.scrollTop - this._listReservePx,
      bottomGap: v.scrollHeight - v.clientHeight - v.scrollTop,
    };
  }

  getListViewportPx() {
    return this._bodyView ? this._bodyView.clientHeight : 0;
  }

  setListScrollTop(px) {
    const v = this._bodyView;
    if (!v) return;
    const before = v.scrollTop;
    v.scrollTop = (px || 0) + this._listReservePx;
    this._diagWrite("set", px, before);
  }

  // 每一次程式寫入 scrollTop（錄製期間）。busy＝寫入當下使用者正在捲／觸控中——
  // 那時寫入可能被 compositor 蓋掉，搭配之後的 list.scroll 就看得出有沒有生效。
  _diagWrite(kind, px, before) {
    if (!diagActive()) return;
    const v = this._bodyView;
    diag("listView.write", {
      kind,
      px: Math.round(px || 0),
      before: Math.round(before),
      after: v && diagMeasuring() ? Math.round(v.scrollTop) : null,
      res: Math.round(this._listReservePx),
      busy: this._listScrollBusy(),
    });
  }

  scrollListTo(px, behavior) {
    const v = this._bodyView;
    if (!v) return;
    const top = (px || 0) + this._listReservePx;
    const before = v.scrollTop;
    if (behavior === "smooth") {
      // 平滑動畫的第一個 scroll 事件要等下一幀，這段空窗也不准重設保留區
      //（那一次寫入會把剛排定的動畫殺掉）。
      this._listScrollAt = performance.now();
      v.scrollTo({ top: top, behavior: "smooth" });
    } else v.scrollTop = top;
    this._diagWrite(behavior === "smooth" ? "smooth" : "to", px, before);
  }

  // ---- 頂端保留區（往上補頁不寫 scrollTop）-----------------------------------
  // **觸控捲動／慣性甩動進行中，JS 寫進捲動容器的 scrollTop 會被 compositor 蓋回去**
  //（真 Android Chrome 實測：補頁後補償 1765→3522，14ms 後的 scroll 事件讀回 1757；
  // scrollBy、先切 overflow:hidden、改開 overflow-anchor 全部一樣）。往上補頁把列
  // 插在視口上方，舊做法靠寫 scrollTop 把畫面推回原處 ⇒ 甩動中補償遺失，視口留在
  // 新內容的頂端附近 ⇒ 下一幀的錨從 DOM 讀成「快到頂」⇒ 又補一頁 ⇒ 停不下來
  //（6.5 秒連送約 50 次 PgUp，畫面卡住）。
  //
  // 做法：視口頂端留一段空白（css `.listBodyView::before`）。補進 n 列的同一幀把它縮 n 列高 ⇒ 舊列的 DOM
  // 位置一格不動，完全不必寫 scrollTop，甩動照常跑完。保留區耗盡才退回寫入。
  // 往下捲時從頂端 evict 的列也反向吸收（保留區變大）。保留區回到目標大小
  // 需要一次寫入，所以只在**捲動靜止**（LIST_RESERVE_IDLE_MS 內無 scroll 事件）時做，
  // 那時寫入不會被蓋掉。
  //
  // 回傳 true＝已吸收（呼叫端不必、也不准再寫 scrollTop）。
  absorbListShift(dPx) {
    const v = this._bodyView;
    if (!v || !v.isConnected || !(Math.abs(dPx) >= 0.5)) return false;
    const next = this._listReservePx - dPx;
    diag("listView.absorb", {
      d: Math.round(dPx),
      res: Math.round(this._listReservePx),
      ok: next >= 0,
    });
    if (next < 0) return false;
    this._setListReserve(next);
    this._scheduleListReserveSync();
    return true;
  }

  // 保留區的目標大小（px）。session 每幀告知：到頂（_edgeUp）＝0，其餘＝固定頁數。
  setListReserveTarget(px) {
    const t = Math.max(0, Math.round(px || 0));
    if (t === this._listReserveTarget) return;
    this._listReserveTarget = t;
    this._syncListReserve();
  }

  _setListReserve(px) {
    this._listReservePx = px;
    const v = this._bodyView;
    if (!v) return;
    // 高度在 css `.listBodyView::before`；0 時拿掉變數（golden 快照不帶它）。
    if (px > 0) v.style.setProperty("--list-reserve", px + "px");
    else v.style.removeProperty("--list-reserve");
  }

  // **不追蹤觸控**：手指按下的那一列若在觸控中被重畫換掉，touchend 會發到已脫離 DOM
  // 的舊節點，傳不到視口（也傳不到 document）⇒ 計數卡住、保留區永遠不回補（實測
  // `touches:1` 一路 deferred）。手指按著不動時
  // 沒有進行中的捲動，寫入不會被蓋掉；之後再拖是以當下位置加位移繼續捲。
  _listScrollBusy() {
    return performance.now() - this._listScrollAt < LIST_RESERVE_IDLE_MS;
  }

  // 把保留區調回目標。視口不在 DOM 上（scrollTop 恆 0、沒有位置可保）直接改；
  // 捲動中延後；靜止時改保留區＋同量寫 scrollTop，內容在畫面上的位置不變。
  _syncListReserve() {
    const v = this._bodyView;
    const delta = this._listReserveTarget - this._listReservePx;
    if (!delta) return;
    const info = diagActive()
      ? { from: Math.round(this._listReservePx), to: this._listReserveTarget }
      : null;
    if (!v || !v.isConnected) {
      this._setListReserve(this._listReserveTarget);
      if (info)
        diag("listView.reserve", Object.assign(info, { action: "detached" }));
      return;
    }
    if (this._listScrollBusy()) {
      if (info)
        diag("listView.reserve", Object.assign(info, { action: "deferred" }));
      // 只等到「最後一個 scroll 事件後滿 LIST_RESERVE_IDLE_MS」，不是再等一整段。
      this._scheduleListReserveSync(
        LIST_RESERVE_IDLE_MS - (performance.now() - this._listScrollAt) + 1,
      );
      return;
    }
    const top = v.scrollTop;
    this._setListReserve(this._listReserveTarget);
    v.scrollTop = top + delta;
    if (info)
      diag(
        "listView.reserve",
        Object.assign(info, {
          action: "applied",
          before: Math.round(top),
          after: diagMeasuring() ? Math.round(v.scrollTop) : null,
        }),
      );
  }

  _scheduleListReserveSync(delay = LIST_RESERVE_IDLE_MS) {
    if (this._listReserveTimer != null) return;
    this._listReserveTimer = setTimeout(
      () => {
        this._listReserveTimer = null;
        this._syncListReserve();
      },
      Math.max(1, delay),
    );
  }

  _patchInto(parent, nodes, stop) {
    // 這一幀不再需要的舊節點：走到它時**當場移除**，不可以把它留在 cursor 上。
    // 留著的話，它之後每一個沿用的節點都會被 insertBefore 到它前面 ＝ 整段搬家
    // （移出再插回）。反向讀取（End）每頁都會遇到：接合點那一列換了節點，之後整段
    // tail 都是沿用的 ⇒ 每頁搬上千個節點，而**搬動含有捲動錨點的節點會讓瀏覽器丟掉
    // 錨點**、scroll anchoring 當幀不補償 ⇒ 往上插入的內容把讀者一路推走。
    // forward 的純 append 沒踩到，只是因為舊節點從來只出現在尾端。
    const wanted = new Set();
    for (let i = 0; i < nodes.length; ++i) if (nodes[i]) wanted.add(nodes[i]);
    let cursor = parent.firstChild;
    const skipStale = () => {
      while (cursor && cursor !== stop && !wanted.has(cursor)) {
        const next = cursor.nextSibling;
        cursor.remove();
        cursor = next;
      }
    };
    for (let i = 0; i < nodes.length; ++i) {
      const want = nodes[i];
      if (!want) continue;
      skipStale();
      if (cursor === want) {
        cursor = cursor.nextSibling;
        continue;
      }
      parent.insertBefore(want, cursor);
    }
    // 走到這裡，所有要留的列都已經排在 cursor 之前；cursor 到浮層之間的都是舊的。
    while (cursor && cursor !== stop) {
      const next = cursor.nextSibling;
      cursor.remove();
      cursor = next;
    }
  }

  // ------------------------------------------------------------- 尾端浮層
  // 「⋯」要掛在哪。#BBSWindow 是 fixed＋z-index:1 ⇒ 自成堆疊環境，裡面的 z-index 再高也
  // 贏不過外面的浮層（文章工具側欄、推文列都是 140），整顆會被蓋住、也點不到 ⇒ 掛到 body。
  // 不在 #BBSWindow 裡（單獨掛載）就沒有這道牆，照舊放在容器尾端。
  _floatToolsHost() {
    return this.container.closest("#BBSWindow")
      ? document.body
      : this.container;
  }

  // hover 圖片預覽住在 #mainContainer 尾端，「⋯」見 _floatToolsHost；位置固定、不參與列
  // diff。需要顯示的組合改變時整段重排（一次至多 2 個節點，且只在使用者操作時發生）。
  // 工具按鈕收在「⋯」的面板裡（merge_buttons.js#createFloatingTools），一顆都
  // 不用顯示時整個「⋯」也不出現。文章工具只在文章頁；debug 錄製鈕在 debug 模式下
  // 任何畫面都出現（登入／選單／列表都可能要錄）。
  _syncOverlays(annotations, enhance) {
    // 浮動「圖文並排」按鈕：好讀文章頁且偵測到 ≥2 個「圖＋說明」塊才出現。純結構
    // 啟發式（見 image_caption_group.js），不確定那段字是不是翻譯 → opt-in 手動切換。
    // 設定可關（pref showMergeCaptionButton → enhance.mergeCaptionButton）。
    const showMergeButton = !!(
      enhance &&
      enhance.mergeCaptionButton !== false &&
      enhance.easyReading &&
      enhance.pageState === PAGE_READING &&
      (annotations.imageCaptionBlockCount || 0) >= 2
    );
    // AI 校正鈕：再多兩個條件——設定啟用（預設關）＋模型 availability 為
    // 'available'。不支援／模型沒下載的環境（Firefox/Safari/未下載的 Chrome）
    // 連按鈕都不出現，行為與沒這功能時完全相同。
    this._probeAiAvailability(enhance);
    const showCaptionAiButton = !!(showMergeButton && this._aiReady);
    // 開燈鈕：文章頁偵測到隱藏文字就出現（**原生模式也要**——隱藏文字在原生一樣
    // 看不見）。第三個條件是燈已經亮著：軌 B 切成純文字之後畫面上再也偵測不到
    // 隱藏文字，少了它按鈕會消失、使用者關不掉燈。
    // 設定關掉（enhance.lightsButton === false）時只剩「燈還亮著」這一條：軌 A 已在
    // update() 熄掉，剩下的只會是軌 B 的純文字模式，留著按鈕讓使用者切回來。
    const lightsAllowed = !!(enhance && enhance.lightsButton !== false);
    const showLightsButton = !!(
      enhance &&
      enhance.pageState === PAGE_READING &&
      ((lightsAllowed &&
        (annotations.hasLitHidden || annotations.hasErasedHidden)) ||
        this._lightsActive())
    );

    const tools = [];
    if (showMergeButton) {
      if (!this._mergeButton) {
        this._mergeButton = createMergeImageCaptionButton(() =>
          this._toggleMergeCaption(),
        );
      }
      this._mergeButton.update(this._mergeCaption);
      tools.push(this._mergeButton.el);
    }
    if (showCaptionAiButton) {
      if (!this._aiButton) {
        this._aiButton = createMergeImageCaptionAiButton(() =>
          this._toggleCaptionAi(),
        );
      }
      this._aiButton.update(
        this._captionAi,
        this._captionAi ? this._aiPending : 0,
      );
      tools.push(this._aiButton.el);
    }
    if (showLightsButton) {
      if (!this._lightsButton) {
        this._lightsButton = createLightsOnButton(() => this._toggleLights());
      }
      this._lightsButton.update(this._lightsActive());
      tools.push(this._lightsButton.el);
    }
    // 跳到新推文（js/new_comments.js）：好讀文章、標註層認出第一則新推文那一列才出現。
    this._newCommentsRow = annotations.newCommentsRow;
    const showJumpNew = !!(
      enhance &&
      enhance.easyReading &&
      enhance.pageState === PAGE_READING &&
      typeof enhance.onJumpToNewComments === "function" &&
      annotations.newCommentsRow != null
    );
    if (showJumpNew) {
      if (!this._jumpNewButton) {
        this._jumpNewButton = createJumpNewCommentsButton(() => {
          const enh = this.props && this.props.enhance;
          if (enh && enh.onJumpToNewComments && this._newCommentsRow != null)
            enh.onJumpToNewComments(this._newCommentsRow);
        });
      }
      tools.push(this._jumpNewButton.el);
    }
    // 錄製狀態的真相在 App（app.debugRecorder），每次都經 enhance.isDebugRecording
    // **現問**；點擊時以 onDebugRecord 的回傳值立即更新（不必等下一幀）。
    // **不可以改回讀布林快照**：setCursorHighlight 的慢路徑（主選單底色從 col 8 起）
    // 是不換 props 的 _render()，快照是點擊前算的 ⇒ 滑鼠一動就把錄製中蓋回灰色。
    const showDebugRecord = !!(enhance && enhance.debugRecordButton);
    this._debugRecording =
      showDebugRecord &&
      typeof enhance.isDebugRecording === "function" &&
      !!enhance.isDebugRecording();
    if (showDebugRecord) {
      if (!this._debugRecordButton) {
        this._debugRecordButton = createDebugRecordButton(() =>
          this._toggleDebugRecord(),
        );
      }
      this._debugRecordButton.update(this._debugRecording);
      tools.push(this._debugRecordButton.el);
    }
    // 背景錄製的「存下最近 3 分鐘」（js/debug_record_control.js）。手動錄製中照樣出現但反灰、
    // 寫明原因：那時背景那卷已併進這次錄製，停止鈕就會整卷下載。整顆消失看不出是功能不見還是暫時不能用。
    const showDebugSave = !!(
      enhance &&
      enhance.debugSaveButton &&
      typeof enhance.onDebugSave === "function"
    );
    if (showDebugSave) {
      if (!this._debugSaveButton) {
        this._debugSaveButton = createDebugSaveButton(() => {
          const enh = this.props && this.props.enhance;
          if (enh && enh.onDebugSave && !this._debugRecording)
            enh.onDebugSave();
        });
      }
      this._debugSaveButton.update(this._debugRecording);
      tools.push(this._debugSaveButton.el);
    }

    // P76：手機把這些工具收進「更多」面板（enhance.floatToolsInSheet＝手機版面＋pref
    // mobileFloatToolsInMore）。**同一份 tools**：清單只在上面算一次，「⋯」與「更多」不會各說各話；
    // 收進去時不畫「⋯」，由 sheetTools() 在開面板那一刻交給 MobileToolbar。
    // 例外：debug 錄製中照舊畫「⋯」（紅色）——「正在錄」要一直看得到，收進面板就只剩打開才知道。
    // 這時「更多」也照樣列出同一份工具（停止錄製、反灰的存下最近 3 分鐘）：開始錄製之後在
    // 「更多」裡找不到停止鈕，會以為功能不見了。sheetTools() 只讀字、點擊轉給按鈕本身，
    // 按鈕節點仍住在「⋯」裡，兩邊不會搶同一個節點。
    // **任何畫面都收**：debug 錄製／存下最近 3 分鐘在主選單、列表也要能用（跟「⋯」時一樣隨時都在），
    // 面板依 sheetTools() 每項的 group 分成「這篇文章」與「除錯」兩區。
    const toSheet = !!(enhance && enhance.floatToolsInSheet);
    const inSheet = toSheet && !this._debugRecording;
    this._sheetTools = toSheet ? tools : [];

    // 電腦版工具列右邊放不下一欄（state.mode 'dot'）⇒ 項目接在這些工具外側，每個畫面都有「⋯」。
    // **不進 _sheetTools**：手機「更多」自己就有這些項目。
    const buttons = this._withToolbarTools(inSheet ? [] : tools, enhance);
    const wanted = [];
    if (buttons.length) {
      if (!this._floatTools)
        this._floatTools = createFloatingTools(undefined, {
          onHidden: () => this._toolbarTools && this._toolbarTools.collapse(),
        });
      this._floatTools.setTools(buttons);
      this._floatTools.setHasToolbar(this._toolbarInDot);
      this._syncFloatToolsActive();
      // _overlayNodes 是列區塊的右邊界（_patchRows），只能放 #mainContainer 裡的節點。
      const host = this._floatToolsHost();
      const node = this._floatTools.el;
      if (host === this.container) wanted.push(node);
      else if (node.parentNode !== host) host.appendChild(node);
    } else if (this._floatTools) {
      // 下次出現時從收合開始（換文章／離開文章頁不該留著上一次釘開的面板）。
      this._floatTools.setOpen(false);
      this._floatTools.el.remove();
    }
    if (this._hoverPreview !== undefined) {
      if (!this._hoverHost) this._hoverHost = el("div", null);
      wanted.push(this._hoverHost);
    }

    const same =
      wanted.length === this._overlayNodes.length &&
      wanted.every((n, i) => n === this._overlayNodes[i]);
    if (!same) {
      for (let i = 0; i < this._overlayNodes.length; ++i) {
        this._overlayNodes[i].remove();
      }
      for (let i = 0; i < wanted.length; ++i) {
        this.container.appendChild(wanted[i]);
      }
      this._overlayNodes = wanted;
    }
    this._syncHoverPreview();
  }

  _withToolbarTools(tools, enhance) {
    const toolbar = enhance && enhance.desktopToolbar;
    const state = toolbar && toolbar.state;
    const groups = state && state.mode === "dot" ? state.groups : [];
    this._toolbarInDot = groups.length > 0;
    if (!this._toolbarInDot && !this._toolbarTools) return tools;
    if (!this._toolbarTools)
      this._toolbarTools = createToolbarTools({
        run: (...args) => this.props.enhance.desktopToolbar.run(...args),
        onChange: () =>
          this._syncOverlays(this._annotations, this.props.enhance),
        isInside: (el) => this._floatTools.el.contains(el),
      });
    return this._toolbarTools.nodes(groups, tools);
  }

  // 工具列的狀態自己變了（畫面靜止後重算、視窗縮放、開關），不伴隨重畫 ⇒ App 在它變的時候叫這裡。
  // 只有收進「⋯」時才跟這裡有關。
  syncToolbarTools() {
    const enhance = this.props && this.props.enhance;
    const toolbar = enhance && enhance.desktopToolbar;
    if (toolbar && (this._toolbarInDot || toolbar.state.mode === "dot"))
      this._syncOverlays(this._annotations, enhance);
  }

  _syncAiButton() {
    if (!this._aiButton) return;
    this._aiButton.update(
      this._captionAi,
      this._captionAi ? this._aiPending : 0,
    );
    this._syncFloatToolsActive();
  }

  // P76：「更多」面板的「這篇文章」／「除錯」區（手機、pref 開著時才有東西）。每一項就是那顆浮動工具按鈕
  // 本身：label＝它此刻的字（一律是「點下去會發生什麼」），run＝按它 ⇒ 效果跟在「⋯」面板裡點
  // 一模一樣。開面板那一刻現問（同 savedArticles.canSave），不另存一份狀態。
  // disabled＋note：暫時不能用的工具（錄製中的「存下最近 3 分鐘」）照樣列出、反灰，note 寫原因。
  sheetTools() {
    return this._sheetTools.map((b) => ({
      id: b.id,
      group: DEBUG_TOOL_IDS.has(b.id) ? "debug" : "article",
      label: b.getAttribute("data-label") || b.textContent,
      active: this._toolActive(b.id),
      disabled: !!b.disabled,
      note: b.getAttribute("data-note"),
      run: () => b.click(),
    }));
  }

  _toolActive(id) {
    switch (id) {
      case "mergeImageCaptionBtn":
        return this._mergeCaption !== null;
      case "mergeImageCaptionAiBtn":
        return !!this._captionAi;
      case "lightsOnBtn":
        return this._lightsActive();
      case "debugRecordBtn":
        return !!this._debugRecording;
      default:
        return null; // 不是開關（跳到新推文、存下最近 3 分鐘）
    }
  }

  // 「⋯」收合時也要看得出有工具作用中（圖文並排／AI／燈），以及正在錄製。
  _syncFloatToolsActive() {
    if (!this._floatTools) return;
    this._floatTools.setActive(
      this._mergeCaption !== null || this._captionAi || this._lightsActive(),
    );
    this._floatTools.setRecording(this._debugRecording);
  }

  _toggleDebugRecord() {
    const enhance = this.props && this.props.enhance;
    const toggle = enhance && enhance.onDebugRecord;
    if (!toggle) return;
    const was = this._debugRecording;
    this._debugRecording = !!toggle();
    if (this._debugRecordButton)
      this._debugRecordButton.update(this._debugRecording);
    if (this._debugSaveButton)
      this._debugSaveButton.update(this._debugRecording);
    this._syncFloatToolsActive();
    // 收進「更多」時，開始錄製要立刻換成紅色「⋯」（停止則收回面板），不等下一幀。
    if (
      was !== this._debugRecording &&
      enhance.floatToolsInSheet &&
      this._annotations
    )
      this._syncOverlays(this._annotations, enhance);
  }

  _syncHoverPreview() {
    if (this._hoverPreview === undefined) {
      if (this._hoverHost && this._hoverHost.isConnected) {
        unmountFrom(this._hoverHost);
        this._hoverHost.remove();
        this._overlayNodes = this._overlayNodes.filter(
          (n) => n !== this._hoverHost,
        );
      }
      return;
    }
    if (!this._hoverHost) this._hoverHost = el("div", null);
    if (!this._hoverHost.isConnected) {
      this.container.appendChild(this._hoverHost);
      this._overlayNodes.push(this._hoverHost);
    }
    renderInto(
      this._hoverHost,
      React.createElement(ImagePreviewer, {
        request: this._hoverPreview,
        component: ImagePreviewer.OnHover,
        left: this._hoverPos.left,
        top: this._hoverPos.top,
      }),
    );
  }

  // 可用性探測：只在設定啟用時查一次（availability() 不會觸發下載）。
  _probeAiAvailability(enhance) {
    const enabled = !!(enhance && enhance.captionAiEnabled);
    if (enabled === this._captionAiEnabledSeen) return;
    this._captionAiEnabledSeen = enabled;
    const token = ++this._availabilityToken;
    if (!enabled) {
      this._aiReady = false;
      return;
    }
    captionAiAvailability().then((a) => {
      if (token !== this._availabilityToken) return;
      const ready = a === "available";
      if (ready === this._aiReady) return;
      this._aiReady = ready;
      this._rerender();
    });
  }

  // 三套推論的簽章同步。收集 todo 的去重規則與舊版逐條相同。
  _syncAiTasks(annotations, enhance) {
    this._captionAiTask.sync(this._captionAi, annotations.captionSpansSig, () =>
      (annotations.captionSpans || []).filter(
        (s) => spanNeedsAi(s) && this._aiKeep[spanKey(s)] === undefined,
      ),
    );
    this._urlAiTask.sync(
      !!(enhance && enhance.urlAiEnabled),
      annotations.domainCandsSig,
      () => {
        const seen = new Set();
        return (annotations.domainCands || []).filter((c) => {
          const k = domainKey(c);
          if (seen.has(k) || this._aiLink[k] !== undefined) return false;
          seen.add(k); // 同一列在合併塊裡會出現兩次，只問一次
          return true;
        });
      },
    );
    this._fixAiTask.sync(
      !!(enhance && enhance.fixAiEnabled),
      annotations.fixCandsSig,
      () => {
        const seen = new Set();
        return (annotations.fixCands || []).filter((c) => {
          const k = fixKey(c);
          if (seen.has(k) || this._aiFix[k] !== undefined) return false;
          seen.add(k);
          return true;
        });
      },
    );
  }

  // 整列底色的快路徑：把 class 掛上／拿掉那一列的 bbsline span。合併推文塊會有
  // 多個同 data-row 的 bbsline（每行一個），全部一起處理。
  // cls 可能是**多個 class**（"cursorBrighten b2"：提亮與底色兩種樣式疊在同一列，
  // 見 js/cursor_highlight.cursorHighlightClasses）⇒ 必須拆 token 再進 classList，
  // 直接丟整串會噴 InvalidCharacterError（空字串同樣會噴，故一併濾掉）。
  _toggleRowClass(row, cls, on) {
    const tokens = String(cls || "")
      .split(/\s+/)
      .filter(Boolean);
    if (!tokens.length) return;
    this.syncRowIndex();
    // 手機列表卡片：底色只下在卡片本體（與 buildListCard 的 highlightClass 同一處）；
    // 卡片裡各欄為了選取反查也帶 data-row，不掛 ⇒ 快路徑與重畫出來的 DOM 一致。
    const card = this.container.querySelector(
      `.listCardBody[data-type="bbsline"][data-row="${row}"]`,
    );
    const spans = card
      ? [card]
      : this.container.querySelectorAll(
          `[data-type="bbsline"][data-row="${row}"]`,
        );
    for (let i = 0; i < spans.length; ++i) {
      if (on) spans[i].classList.add(...tokens);
      else spans[i].classList.remove(...tokens);
    }
  }

  // 一列的頂層節點 → 該掛 .pusherHighlight 的那個元素。合併推文塊的頂層是
  // div.mergedCommentBlock，class 要下在裡面那個 span[type="bbsrow"]（與
  // _buildRowNode 的合併分支交給 buildRow 的位置同一個）。
  _pusherRowTarget(node) {
    if (!node) return null;
    if (node.getAttribute && node.getAttribute("type") === "bbsrow")
      return node;
    return node.querySelector ? node.querySelector('[type="bbsrow"]') : null;
  }

  // 逐列把 .pusherHighlight 對帳到 _selectedPusher。只走推文列（ann.pusher 存在），
  // 長頁的內文列完全不碰。
  _syncPusherClasses() {
    const nodes = this._nodes;
    const anns = this._annotations || [];
    for (let row = 0; row < nodes.length; ++row) {
      const ann = anns[row];
      if (!ann || !ann.pusher) continue;
      // null ＝ 這一列不佔版面（dropHidden 移除／已併進合併塊）。
      const node = this._pusherRowTarget(nodes[row]);
      if (!node) continue;
      if (isPusherHighlighted(ann, this._selectedPusher)) {
        node.classList.add(PUSHER_HIGHLIGHT_CLASS);
      } else if (node.classList.contains(PUSHER_HIGHLIGHT_CLASS)) {
        node.classList.remove(PUSHER_HIGHLIGHT_CLASS);
        // classList.remove 會留下 class=""，而 el() 對 undefined 是**不輸出屬性**
        // （見 render/dom.js）⇒ 不清掉的話「切一次再切回來」與「從沒切過」的 DOM
        // 不等值：golden 快照與 outerHTML 節點重用比對都會失準。
        if (!node.className) node.removeAttribute("class");
      }
    }
    this._appliedPusher = this._selectedPusher;
  }
}

export default ScreenController;
