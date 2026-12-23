// 好讀文章底部常駐推文列（src/js/comment_bar.js、docs/long-push.md「底部常駐推文列」）：
//   - 探路回來之後直接送，還是退回長推文輸入框（quickPushPlan）；
//   - 什麼時候出現（只在好讀文章、長推文與本功能都開著、不在安全模式）、畫在哪。
const prefOverride = vi.hoisted(() => ({}));
// 斷線時打到一半的字存進長推文草稿 ⇒ 要有 localStorage（node 環境沒有；user_data 讀 window.localStorage）。
const storage = vi.hoisted(() => {
  const map = new Map();
  const localStorage = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => void map.set(k, String(v)),
    removeItem: (k) => void map.delete(k),
  };
  return { map, localStorage };
});
vi.mock("../../src/js/pref_storage", async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, readEffectivePrefs: () => ({ ...real.readEffectivePrefs(), ...prefOverride }) };
});
import { DEFAULT_PREFS, NATIVE_SAFE_MODE_KEYS, effectivePrefs } from "../../src/js/pref_storage";
import {
  CommentBar,
  commentBarEnabled,
  commentBarFolded,
  commentBarGeometry,
  commentBarCounter,
  commentBarMaxBytes,
  commentBarHeight,
  commentBarText,
  COMMENT_BAR_HEIGHT,
  quickPushPlan,
  modernArticleFooter,
  listPushPlan,
  QUICK_PUSH_MAX_SEGMENTS,
} from "../../src/js/comment_bar";
import { pushMaxBytes } from "../../src/js/long_push";
import { readDraft, writeDraft, resetDraftCacheForTests } from "../../src/js/long_push_draft";
import { i18n } from "../../src/js/i18n";
import { Event, setListenerErrorPolicy } from "../../src/js/event";
import { loadBig5Tables } from "./helpers/load_big5_tables";

beforeAll(() => loadBig5Tables());

const MAX = pushMaxBytes({ userId: "testuser" });
const OK = { blocked: false, maxBytes: MAX, booAllowed: true, degraded: false };

describe("quickPushPlan：探路回來直接送，或退回輸入框讓使用者看一眼", () => {
  test("一般推文 ⇒ 直接送，內容原樣", () => {
    expect(quickPushPlan(OK, { text: "推推", type: "push" }, MAX)).toEqual({ direct: true, reason: "ok", text: "推推" });
    expect(quickPushPlan(OK, { text: "補充", type: "arrow" }, MAX).direct).toBe(true);
    expect(quickPushPlan(OK, { text: "不推", type: "boo" }, MAX).direct).toBe(true);
  });
  // PTT 自己就會改成 →（bbs.c：作者本人／90 秒內連推，原生也不多問）⇒ 照送。
  // 回歸：連推第二則時跳出長推文輸入框，要再按一次送出。
  test("PTT 會把這次改成 →（作者本人／90 秒內）⇒ 照樣直接送，不退回", () => {
    for (const type of ["push", "boo", "arrow"])
      expect(quickPushPlan({ ...OK, degraded: true }, { text: "推推", type }, MAX)).toEqual({
        direct: true,
        reason: "ok",
        text: "推推",
      });
    // 小天使匿名板也是型別選單被跳過的那一支（degraded＋angel）。
    expect(quickPushPlan({ ...OK, degraded: true, angel: true }, { text: "推推", type: "push" }, MAX).direct).toBe(true);
  });
  test("禁噓板選了噓 ⇒ 退回（送 2 會被當成預設的推）；選推照送", () => {
    const noBoo = { ...OK, booAllowed: false };
    expect(quickPushPlan(noBoo, { text: "不推", type: "boo" }, MAX).reason).toBe("noBoo");
    expect(quickPushPlan(noBoo, { text: "推推", type: "push" }, MAX).direct).toBe(true);
  });
  test("有 Big5 收不下的字會被濾掉 ⇒ 退回（輸入框那裡會標出來）", () => {
    expect(quickPushPlan(OK, { text: "推 😀", type: "push" }, MAX).reason).toBe("dropped");
  });
  test(`超過 ${QUICK_PUSH_MAX_SEGMENTS} 則 ⇒ 退回（輸入框有二次確認）；剛好 ${QUICK_PUSH_MAX_SEGMENTS} 則照送`, () => {
    const per = Math.floor(MAX / 2); // 全形字一個 2 bytes
    const at = "測".repeat(per * QUICK_PUSH_MAX_SEGMENTS);
    expect(quickPushPlan(OK, { text: at, type: "push" }, MAX).direct).toBe(true);
    expect(quickPushPlan(OK, { text: at + "測".repeat(per), type: "push" }, MAX).reason).toBe("tooMany");
  });
  test("只有空白 ⇒ 不送", () => {
    expect(quickPushPlan(OK, { text: "   ", type: "push" }, MAX).direct).toBe(false);
  });
});

describe("commentBarEnabled", () => {
  test("預設開，而且從屬於長推文總開關", () => {
    expect(DEFAULT_PREFS.enableCommentBar).toBe(true);
    expect(commentBarEnabled(DEFAULT_PREFS)).toBe(true);
    expect(commentBarEnabled({ ...DEFAULT_PREFS, enableLongPush: false })).toBe(false);
    expect(commentBarEnabled({ ...DEFAULT_PREFS, enableCommentBar: false })).toBe(false);
  });
  test("會替使用者送鍵 ⇒ 在安全模式名單內，安全模式開著就不出現", () => {
    expect(NATIVE_SAFE_MODE_KEYS).toContain("enableCommentBar");
    expect(commentBarEnabled(effectivePrefs({ ...DEFAULT_PREFS, nativeSafeMode: true }))).toBe(false);
  });
});

describe("commentBarGeometry", () => {
  test("同終端機寬、貼在好讀 footer 之上；bottom 是距視窗底", () => {
    const mainRect = { left: 100.4, width: 800, bottom: 960 };
    expect(commentBarGeometry({ mainRect, footerTop: 940, innerHeight: 1000 })).toEqual({ left: 100, width: 800, bottom: 60 });
    // 手機換行版面 footer 收起：貼在終端機底（＝底部導覽上緣）
    expect(commentBarGeometry({ mainRect, innerHeight: 1000 }).bottom).toBe(40);
  });
  // footer 疊在格線最後一列、不在 .main 最下緣（.main 比格線高 10px）：1280×720 時 .main
  // 下緣在 730、footer 在 690～720。舊算法（.main 下緣扣 footer 高）把列放在 700，壓住狀態列 10px。
  test("footer 不貼 .main 最下緣 ⇒ 照 footer 上緣排，不壓到狀態列", () => {
    const mainRect = { left: 35, width: 1210, bottom: 730 };
    expect(commentBarGeometry({ mainRect, footerTop: 690, innerHeight: 720 }).bottom).toBe(30);
  });
  // e2e mobile_bottom_overlay 抓到的：手機的 .main 因列高取整比可用高度高 5px，延伸到底部
  // 導覽列後面 ⇒ 只看 .main 下緣，推文列就壓在導覽列上 5px（按鈕下緣被切掉）。
  test("終端機延伸到底部浮層（導覽列／軟鍵盤）後面 ⇒ 推文列仍在浮層上面", () => {
    const mainRect = { left: 0, width: 412, bottom: 347 };
    expect(commentBarGeometry({ mainRect, innerHeight: 390, bottomInset: 48 }).bottom).toBe(48);
    // 浮層比終端機下緣低 ⇒ 照舊貼終端機。
    expect(commentBarGeometry({ mainRect, innerHeight: 390, bottomInset: 10 }).bottom).toBe(43);
  });
  test("量不到終端機 ⇒ null", () => {
    expect(commentBarGeometry({ mainRect: null, innerHeight: 1000 })).toBeNull();
    expect(commentBarGeometry({ mainRect: { left: 0, width: 0, bottom: 0 }, innerHeight: 1000 })).toBeNull();
  });
});

// issue 578 第 2 批：新留言系統一則可以多行（15 列 × 60 欄）。
describe("新留言系統（modern）的則數與剩餘字數", () => {
  test("一則放得下 ⇒ 剩的是整則（15 列）的空間；超過才算成好幾則", () => {
    expect(commentBarCounter("中".repeat(100), 60, true)).toEqual({ segments: 1, remaining: 350 });
    expect(commentBarCounter("中".repeat(100), 60, false).segments).toBeGreaterThan(1);
    expect(commentBarCounter("中".repeat(500), 60, true).segments).toBe(2);
  });
  test("探路回報 modern ⇒ quickPushPlan 照多行分則算（不會因為舊算法超過 20 則被退回）", () => {
    const text = "中".repeat(700); // 舊算法 ≥ 24 則，多行 2 則
    expect(quickPushPlan({ maxBytes: 60 }, { text, type: "push" }, 60)).toMatchObject({ direct: false, reason: "tooMany" });
    expect(quickPushPlan({ maxBytes: 60, modern: true }, { text, type: "arrow" }, 60)).toMatchObject({ direct: true });
    expect(listPushPlan({ text }, 60, true)).toMatchObject({ ok: true });
  });
  // 留言不帶推噓：選了噓照送會變成一則公開的一般留言，使用者以為噓了。
  test("PTT 沒有型別選單、選了推或噓 ⇒ 不直接送；→ 照送", () => {
    const r = { maxBytes: 60, modern: true };
    expect(quickPushPlan(r, { text: "x", type: "boo" }, 60)).toMatchObject({ direct: false, reason: "noRating" });
    expect(quickPushPlan(r, { text: "x", type: "push" }, 60)).toMatchObject({ direct: false, reason: "noRating" });
    expect(quickPushPlan(r, { text: "x", type: "arrow", arrowOnly: true }, 60).direct).toBe(true);
  });
  test("傳統推文模式（選單有「3.只留言」）⇒ 推噓是真的，直接送；列上只給 → 時先讓使用者選", () => {
    const r = { maxBytes: 60, modern: true, commentOnly: true, booAllowed: true };
    for (const type of ["push", "boo", "arrow"]) expect(quickPushPlan(r, { text: "x", type }, 60).direct).toBe(true);
    expect(quickPushPlan(r, { text: "x", type: "arrow", arrowOnly: true }, 60)).toMatchObject({ direct: false, reason: "chooseType" });
  });
  test("評過分的文章：選推照送（PTT 自己改成留言），選噓不送", () => {
    const r = { maxBytes: 60, modern: true, alreadyRated: true };
    expect(quickPushPlan(r, { text: "x", type: "push" }, 60).direct).toBe(true);
    expect(quickPushPlan(r, { text: "x", type: "boo" }, 60).direct).toBe(false);
  });
  test("文章底列：(X)留言＝新系統、(X)推文／(X%)推文＝舊系統、看不出來＝null", () => {
    expect(modernArticleFooter("  瀏覽 第 1/1 頁 (100%)  目前顯示: 第 01~14 行 (y)回應(X)留言(%)評分  (←)離開(h)說明  ")).toBe(true);
    expect(modernArticleFooter("  瀏覽 第 1/1 頁 (100%)  目前顯示: 第 01~14 行 (y)回應(X)推文  (←)離開(h)說明  ")).toBe(false);
    expect(modernArticleFooter("  瀏覽 第 1/2 頁 ( 45%)  目前顯示: 第 1~23 行  (y)回應(X%)推文(h)說明(←)離開 ")).toBe(false);
    expect(modernArticleFooter("  瀏覽 第 1000/1000 頁 (100%)  目前顯示: 第 10001~10024 行")).toBeNull();
    expect(modernArticleFooter("")).toBeNull();
  });
});

describe("commentBarCounter：推文列打字時的「剩 N 字／會分成 N 則」", () => {
  test("空的（含只有空白）⇒ 不顯示", () => {
    expect(commentBarCounter("", MAX)).toBeNull();
    expect(commentBarCounter("   ", MAX)).toBeNull();
  });
  test("一則放得下 ⇒ 還能打幾個全形字（半形算半個，捨去）", () => {
    // MAX = 37 byte（IP 板、帳號 8 字）
    expect(MAX).toBe(37);
    expect(commentBarCounter("推推", MAX)).toEqual({ segments: 1, remaining: 16 });
    // 結尾是全形字的一則最多 MAX - 1 byte（long_push.splitPushSpans 的 DBCS 餘裕）：
    // abc ＋ 17 個全形 ＝ 37 byte 會被分成兩則，所以只剩 16。
    expect(commentBarCounter("abc", MAX)).toEqual({ segments: 1, remaining: 16 });
    const fill = "abc" + "好".repeat(16);
    expect(commentBarCounter(fill, MAX)).toEqual({ segments: 1, remaining: 0 });
    expect(commentBarCounter(fill + "好", MAX).segments).toBe(2);
    expect(commentBarCounter("a".repeat(37), MAX)).toEqual({ segments: 1, remaining: 0 });
  });
  test("放不下 ⇒ 會分成幾則，則數與長推文送出時的分段同一支", () => {
    expect(commentBarCounter("a".repeat(38), MAX)).toEqual({ segments: 2, remaining: 0 });
    expect(commentBarCounter("好".repeat(40), MAX).segments).toBe(3);
  });
  test("PTT 畫不出來的字（emoji）不算：送出前本來就會被濾掉", () => {
    expect(commentBarCounter("😀", MAX)).toBeNull();
    expect(commentBarCounter("推😀", MAX)).toEqual({ segments: 1, remaining: 17 });
  });
});

describe("commentBarMaxBytes：從這篇的推文列認 IP 欄／對齊推文", () => {
  const ip = "推 someone: 好文 1.2.3.4 10/23 12:34";
  const noIp = "推 someone: 好文 10/23 12:34";
  const aligned = "推 someone     : 好文 10/23 12:34";
  test("沒有推文 ⇒ 同長推文輸入框的保守預估（當 IP 板）", () => {
    expect(commentBarMaxBytes([], "testuser")).toBe(pushMaxBytes({ userId: "testuser" }));
  });
  test("非 IP 板 ⇒ 多 15 byte（不會把一則顯示成兩則）", () => {
    expect(commentBarMaxBytes([noIp], "testuser")).toBe(52);
    expect(commentBarMaxBytes([noIp, ip], "testuser")).toBe(37);
  });
  test("對齊推文板 ⇒ 帳號一律扣 12", () => {
    expect(commentBarMaxBytes([aligned], "testuser")).toBe(48);
  });
});

function makeCore(opts = {}) {
  const listeners = {};
  let pageState = opts.pageState == null ? 3 : opts.pageState;
  let lines = opts.lines || [[], []];
  const sheets = [];
  const core = {
    mobile: !!opts.mobile,
    // 同 App.registerSheetDismiss／dismissTopSheet（系統返回先收最上面的 sheet）。
    registerSheetDismiss: (fn) => {
      sheets.push(fn);
      return () => {
        const i = sheets.lastIndexOf(fn);
        if (i >= 0) sheets.splice(i, 1);
      };
    },
    buf: {
      get pageState() {
        return pageState;
      },
      get pageLines() {
        return lines;
      },
      cols: 80,
      getRowText: (r, s, e, acc) => String((acc || lines)[r]),
      addEventListener: (name, fn) => (listeners[name] = fn),
      isLiveScreenNow: () => !!opts.live,
    },
    easyReading: { _enabled: opts.easy !== false, _functionMode: !!opts.functionMode },
    view: {
      _selfId: opts.selfId || null,
      mainDisplay: { getBoundingClientRect: () => ({ left: 10, width: 640, bottom: 480 }) },
      lastRowDiv: { getBoundingClientRect: () => ({ top: 460, height: 20 }) },
    },
  };
  // isolate：換成真的 TermBuf 派發（event.js 的故障隔離），測停用。
  if (opts.isolate) Event.mixin(core.buf, { isolate: true });
  const bar = new CommentBar(core);
  return {
    bar,
    core,
    settle: opts.isolate ? () => core.buf.dispatchEvent({ type: "screenSettled" }) : () => listeners.screenSettled(),
    setPageState: (s) => (pageState = s),
    setFunctionMode: (v) => (core.easyReading._functionMode = v),
    sheets,
    back: () => (sheets.length ? (sheets[sheets.length - 1](), true) : false),
  };
}

let store;
beforeEach(() => {
  store = new Map();
  vi.stubGlobal("window", {
    innerHeight: 600,
    addEventListener: () => {},
    getComputedStyle: () => ({ display: "block" }),
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("CommentBar：何時出現、畫在哪", () => {
  test("好讀文章 ⇒ 出現，同終端機寬、貼在 footer 上面", () => {
    const { bar, settle } = makeCore();
    settle();
    expect(bar.state).toEqual({
      visible: true,
      available: true,
      folded: false,
      expanded: false,
      left: 10,
      width: 640,
      bottom: 140,
      height: COMMENT_BAR_HEIGHT,
      mobile: false,
      counter: true,
      prefill: null,
      focusN: 0,
      mode: "article",
      listTarget: null,
      booAllowed: true,
      arrowOnly: false,
      modern: false,
      notice: null,
      coverExtra: 0,
    });
  });
  // 貼視窗底的提示（底部提示、讀取中、上傳卡片…）讀 --bottom-stack-clear 讓開推文列
  // （bottom_stack.aboveStackCss）。桌機推文列離視窗底 140px，以前提示只讓 48px ⇒ 疊在輸入框上。
  test("畫著時把上緣離視窗底多遠寫給提示（--bottom-stack-clear），收起歸零；長高跟著變", () => {
    const vars = {};
    vi.stubGlobal("document", { documentElement: { style: { setProperty: (k, v) => (vars[k] = v) } } });
    const { bar, settle, setPageState } = makeCore();
    settle();
    expect(vars["--bottom-stack-clear"]).toBe(140 + COMMENT_BAR_HEIGHT + "px");
    bar.setHeight(64);
    expect(vars["--bottom-stack-clear"]).toBe(140 + 64 + "px");
    setPageState(0);
    settle();
    expect(bar.state.visible).toBe(false);
    expect(vars["--bottom-stack-clear"]).toBe("0px");
  });
  describe("新留言系統的文章（底列寫「(X)留言」）", () => {
    const status = (x) => "  瀏覽 第 1/1 頁 (100%)  目前顯示: 第 01~14 行 (y)回應(X)" + x + "  (←)離開(h)說明  ";
    const withFooter = (first) => {
      const t = makeCore({ selfId: "testuser" });
      const rowText = t.core.buf.getRowText;
      let last = first;
      t.core.buf.rows = 24;
      t.core.buf.getRowText = (r, s, e, acc) => (acc ? rowText(r, s, e, acc) : r === 23 ? last : "");
      t.core.longPush = { busy: false, legacyTypeMenu: false };
      return { ...t, footer: (v) => (last = v) };
    };
    test("只給 →，則數照一則多行算；底列暫時看不出來 ⇒ 沿用", () => {
      const { bar, settle, footer } = withFooter(status("留言"));
      settle();
      expect(bar.state).toMatchObject({ visible: true, mode: "article", arrowOnly: true, modern: true });
      expect(bar.maxBytes()).toBe(60);
      footer("  瀏覽 第 1000/1000 頁 (100%)  目前顯示: 第 10001~10024 行");
      settle();
      expect(bar.state).toMatchObject({ arrowOnly: true, modern: true });
      footer(status("推文"));
      settle();
      expect(bar.state).toMatchObject({ arrowOnly: false, modern: false });
      expect(bar.maxBytes()).not.toBe(60);
    });
    test("傳統推文模式的人（最近一次按 X 出現過推／噓／只留言）⇒ 照樣給三種", () => {
      const { bar, core, settle } = withFooter(status("留言"));
      core.longPush.legacyTypeMenu = true;
      settle();
      expect(bar.state).toMatchObject({ arrowOnly: false, modern: true });
    });
  });
  test("手機收合關掉 ⇒ 手機也常駐（底部導覽上方）", () => {
    prefOverride.mobileCommentBarFold = false;
    try {
      const { bar, settle } = makeCore({ mobile: true });
      settle();
      expect(bar.state).toMatchObject({ visible: true, mobile: true, folded: false });
    } finally {
      delete prefOverride.mobileCommentBarFold;
    }
  });
  test.each([
    ["原生 pmore（好讀關）＝認不出 ⇒ 原生", { easy: false }],
    ["好讀的功能鍵模式／長推文送出中的原生鏡像", { functionMode: true }],
    ["文章列表", { pageState: 2 }],
    ["累積頁是空的", { lines: [] }],
    // 留言走實況自己的 (X)留言；這一列送出走長推文，而長推文在實況裡不成立（Q 是離開）。
    ["官方推文實況（好讀正在接推文）", { live: true }],
  ])("%s ⇒ 不出現", (_l, opts) => {
    const { bar, settle } = makeCore(opts);
    settle();
    expect(bar.state.visible).toBe(false);
  });
  test("送出時切進原生鏡像 ⇒ 收起；回到好讀 ⇒ 再出現", () => {
    const t = makeCore();
    t.settle();
    t.setFunctionMode(true);
    t.settle();
    expect(t.bar.state.visible).toBe(false);
    t.setFunctionMode(false);
    t.settle();
    expect(t.bar.state.visible).toBe(true);
  });
  test.each([
    ["本功能關", { enableCommentBar: false }],
    ["長推文總開關關", { enableLongPush: false }],
  ])("%s ⇒ 下一次 settle 收起", (_l, override) => {
    const t = makeCore();
    t.settle();
    Object.assign(prefOverride, override);
    try {
      t.settle();
      expect(t.bar.state.visible).toBe(false);
    } finally {
      for (const k of Object.keys(override)) delete prefOverride[k];
    }
  });
  test("預填（回覆這則）：列出現時才收，每次請求序號遞增；列沒出現 ⇒ 不收、回 false", () => {
    const t = makeCore({ pageState: 2 });
    t.settle();
    expect(t.bar.prefill({ type: "arrow", text: "abc " })).toBe(false);
    expect(t.bar.state.prefill).toBe(null);
    t.setPageState(3);
    t.settle();
    expect(t.bar.prefill({ type: "arrow", text: "abc " })).toBe(true);
    expect(t.bar.state.prefill).toEqual({ type: "arrow", text: "abc ", n: 1 });
    // 同一個人再按一次也要重新填（使用者可能改過字）⇒ 序號不同。
    t.bar.prefill({ type: "arrow", text: "abc " });
    expect(t.bar.state.prefill.n).toBe(2);
  });

  test("onChange 先給一次現況，之後只在變了才通知", () => {
    const t = makeCore();
    const seen = [];
    t.bar.onChange((s) => seen.push(s.visible));
    t.settle();
    t.settle();
    expect(seen).toEqual([false, true]);
  });
});

describe("CommentBar：故障停用", () => {
  test("好讀文章 settle 出錯 ⇒ 列收起、resize／展開叫不回來；新連線恢復", () => {
    const prev = setListenerErrorPolicy({ strict: false, onError: () => {} });
    try {
      const { bar, core, settle } = makeCore({ isolate: true });
      settle();
      expect(bar.state).toMatchObject({ visible: true, available: true });

      const geo = core.view.mainDisplay.getBoundingClientRect;
      core.view.mainDisplay.getBoundingClientRect = () => {
        throw new Error("boom");
      };
      settle();
      expect(bar.state).toMatchObject({ visible: false, available: false });
      expect(core.buf.isListenerDisabled(bar._onSettle)).toBe(true);

      core.view.mainDisplay.getBoundingClientRect = geo;
      bar.refresh(); // resize 入口
      settle();
      expect(bar.state.visible).toBe(false);
      expect(bar.expand()).toBe(false);
      expect(bar.prefill({ type: "push", text: "x" })).toBe(false);

      core.buf.enableAllListeners();
      settle();
      expect(bar.state).toMatchObject({ visible: true, available: true });
    } finally {
      setListenerErrorPolicy(prev);
    }
  });
});

describe("推文列高度（打字中長高，讓位的功能問 commentBarHeight）", () => {
  test("沒畫 ⇒ 0；畫著 ⇒ 量到的高度，至少單行高", () => {
    expect(commentBarHeight(null)).toBe(0);
    expect(commentBarHeight({ visible: false, height: 120 })).toBe(0);
    expect(commentBarHeight({ visible: true })).toBe(COMMENT_BAR_HEIGHT);
    expect(commentBarHeight({ visible: true, height: 10 })).toBe(COMMENT_BAR_HEIGHT);
    expect(commentBarHeight({ visible: true, height: 117.6 })).toBe(118);
  });
  test("setHeight：變了才通知；不低於單行高", () => {
    const t = makeCore();
    t.settle();
    const seen = [];
    t.bar.onChange((s) => seen.push(s.height));
    t.bar.setHeight(118);
    t.bar.setHeight(118);
    t.bar.setHeight(3);
    expect(seen).toEqual([COMMENT_BAR_HEIGHT, 118, COMMENT_BAR_HEIGHT]);
    expect(commentBarHeight(t.bar.state)).toBe(COMMENT_BAR_HEIGHT);
  });
});

describe("commentBarText：推文一則一行", () => {
  test("貼上的換行換成空白（不會變成長推文分段的強制斷點）", () => {
    expect(commentBarText("a\nb\r\nc\rd")).toBe("a b c d");
    expect(commentBarText("推推")).toBe("推推");
    expect(commentBarText(null)).toBe("");
  });
});

describe("推文列計數（pref commentBarCounter）", () => {
  test("預設開、不送鍵 ⇒ 不在安全模式名單；關掉 ⇒ state.counter 為 false", () => {
    expect(DEFAULT_PREFS.commentBarCounter).toBe(true);
    expect(NATIVE_SAFE_MODE_KEYS).not.toContain("commentBarCounter");
    const { bar, settle } = makeCore();
    settle();
    expect(bar.state.counter).toBe(true);
    prefOverride.commentBarCounter = false;
    try {
      settle();
      expect(bar.state.counter).toBe(false);
    } finally {
      delete prefOverride.commentBarCounter;
    }
  });
  test("maxBytes 用自己的帳號＋這篇推文列認出的 IP 欄；累積頁長了才重掃", () => {
    const lines = ["標題", "內文", "推 someone: 好文 10/23 12:34"];
    const { bar, core } = makeCore({ lines, selfId: "testuser" });
    expect(bar.maxBytes()).toBe(52);
    lines.push("推 other: 嗯 1.2.3.4 10/23 12:35");
    expect(bar.maxBytes()).toBe(37);
    core.view._selfId = "ab";
    expect(bar.maxBytes()).toBe(43);
  });
});

describe("手機收合：推文列收進底部導覽（pref mobileCommentBarFold）", () => {
  test("預設開；只在手機收合，桌機不受影響", () => {
    expect(DEFAULT_PREFS.mobileCommentBarFold).toBe(true);
    expect(commentBarFolded({ mobileCommentBarFold: true }, true)).toBe(true);
    expect(commentBarFolded({ mobileCommentBarFold: true }, false)).toBe(false);
    expect(commentBarFolded({ mobileCommentBarFold: false }, true)).toBe(false);
    // 只決定列怎麼出現、不送鍵 ⇒ 不在安全模式名單。
    expect(NATIVE_SAFE_MODE_KEYS).not.toContain("mobileCommentBarFold");
  });
  test("手機好讀文章：平常收著（available 但不畫）；桌機照常駐", () => {
    const m = makeCore({ mobile: true });
    m.settle();
    expect(m.bar.state).toMatchObject({ visible: false, available: true, folded: true, expanded: false });
    const d = makeCore();
    d.settle();
    expect(d.bar.state).toMatchObject({ visible: true, folded: false });
  });
  test("expand ⇒ 展開並要求聚焦；之後的 settle 不會把它收回去", () => {
    const t = makeCore({ mobile: true });
    t.settle();
    expect(t.bar.expand()).toBe(true);
    expect(t.bar.state).toMatchObject({ visible: true, expanded: true, focusN: 1 });
    t.settle();
    expect(t.bar.state).toMatchObject({ visible: true, expanded: true });
  });
  test("collapse（送出／離開輸入框／收鍵盤）⇒ 收回", () => {
    const t = makeCore({ mobile: true });
    t.settle();
    t.bar.expand();
    t.bar.collapse();
    expect(t.bar.state).toMatchObject({ visible: false, expanded: false, available: true });
    expect(t.sheets).toHaveLength(0);
  });
  test("系統返回 ⇒ 先收推文列（不送 ←）；收起後返回就不再被它吃掉", () => {
    const t = makeCore({ mobile: true });
    t.settle();
    t.bar.expand();
    expect(t.back()).toBe(true);
    expect(t.bar.state).toMatchObject({ visible: false, expanded: false });
    expect(t.back()).toBe(false);
  });
  test("離開文章（列表）⇒ 收回、返回登記解除；回到文章時仍是收著", () => {
    const t = makeCore({ mobile: true });
    t.settle();
    t.bar.expand();
    t.setPageState(2);
    t.settle();
    expect(t.bar.state).toMatchObject({ visible: false, available: false, expanded: false });
    expect(t.sheets).toHaveLength(0);
    t.setPageState(3);
    t.settle();
    expect(t.bar.state).toMatchObject({ visible: false, available: true, expanded: false });
  });
  test("不在好讀文章 ⇒ expand 回 false、不登記返回（導覽的推文照原生送 X）", () => {
    const t = makeCore({ mobile: true, pageState: 2 });
    t.settle();
    expect(t.bar.expand()).toBe(false);
    expect(t.bar.state.visible).toBe(false);
    expect(t.sheets).toHaveLength(0);
  });
  test("預填（回覆這則）在收合中 ⇒ 先展開再填", () => {
    const t = makeCore({ mobile: true });
    t.settle();
    expect(t.bar.prefill({ type: "arrow", text: "abc " })).toBe(true);
    expect(t.bar.state).toMatchObject({ visible: true, expanded: true, prefill: { type: "arrow", text: "abc ", n: 1 } });
  });
  test("展開中把收合關掉（設定改了）⇒ 常駐，返回登記解除", () => {
    const t = makeCore({ mobile: true });
    t.settle();
    t.bar.expand();
    prefOverride.mobileCommentBarFold = false;
    try {
      t.settle();
      expect(t.bar.state).toMatchObject({ visible: true, folded: false, expanded: false });
      expect(t.sheets).toHaveLength(0);
    } finally {
      delete prefOverride.mobileCommentBarFold;
    }
  });
});

// P90 列表按推文改出推文列：列表上 PTT 畫著推文類型選單時，同一條列以 list 模式出現。
describe("CommentBar 列表模式（P90）", () => {
  const TITLE = "【板主:sysop】                 測試看板                    看板《Test》";
  const HEADER = "   編號    日 期 作  者       文  章  標  題                        人氣:1";
  const row = (num, author, title, cursor) =>
    (cursor ? ">" + String(num).padStart(6) : String(num).padStart(7)) + "    " + " 9/01 " + author.padEnd(13) + "□" + title;
  const MENU = "您覺得這篇文章 1.值得推薦 2.給它噓聲 3.只加→註解 [1]? ";
  function makeListCore(opts = {}) {
    const listeners = {};
    let rows = [];
    const paint = (last, notice) => {
      rows = new Array(24).fill("");
      rows[0] = TITLE;
      rows[2] = HEADER;
      rows[3] = row(100, "someone", "[公告] 別篇", false);
      rows[4] = row(101, "abcUser", "[閒聊] 原本那篇", true);
      if (notice) rows[22] = notice;
      rows[23] = last;
    };
    paint(opts.last === undefined ? MENU : opts.last);
    const sheets = [];
    const session = {
      busy: false,
      startFromList: vi.fn(() => true),
      dismissListMenu: vi.fn(() => true),
    };
    const core = {
      mobile: !!opts.mobile,
      registerSheetDismiss: (fn) => {
        sheets.push(fn);
        return () => {
          const i = sheets.lastIndexOf(fn);
          if (i >= 0) sheets.splice(i, 1);
        };
      },
      longPush: session,
      buf: {
        rows: 24,
        cols: 80,
        pageState: 2,
        pageLines: [],
        getRowText: (r) => rows[r] || "",
        isUnicolor: (r) => r === 0 || r === 2,
        addEventListener: (name, fn) => (listeners[name] = fn),
        isLiveScreenNow: () => false,
      },
      easyReading: { _enabled: true, _functionMode: false },
      view: {
        _selfId: "testuser",
        mainDisplay: { getBoundingClientRect: () => ({ left: 10, width: 640, bottom: 480 }) },
        lastRowDiv: { getBoundingClientRect: () => ({ top: 460, height: 20 }) },
      },
    };
    if (opts.isolate) Event.mixin(core.buf, { isolate: true });
    const bar = new CommentBar(core);
    const settle = opts.isolate ? () => core.buf.dispatchEvent({ type: "screenSettled" }) : () => listeners.screenSettled();
    return { bar, core, session, sheets, paint, settle };
  }
  afterEach(() => {
    for (const k of Object.keys(prefOverride)) delete prefOverride[k];
  });

  test("類型選單出現 ⇒ 列表模式出現、聚焦一次、讀出要推的那一篇；選單收了 ⇒ 收起", () => {
    const h = makeListCore();
    h.settle();
    expect(h.bar.state).toMatchObject({ visible: true, mode: "list", booAllowed: true, focusN: 1 });
    expect(h.bar.state.listTarget).toMatchObject({ author: "abcuser", date: "9/01", num: 101 });
    h.settle();
    expect(h.bar.state.focusN).toBe(1); // 同一幀重畫不重複聚焦
    h.paint(" 文章選讀  (y)回應(X)推文(^X)轉錄 ");
    h.settle();
    expect(h.bar.state.visible).toBe(false);
    expect(h.bar.state.mode).toBe("article");
  });

  test("手機收合模式也直接展開（使用者剛按 X）", () => {
    prefOverride.mobileCommentBarFold = true;
    const h = makeListCore({ mobile: true });
    h.settle();
    expect(h.bar.state).toMatchObject({ visible: true, mode: "list", folded: false });
  });

  test.each([
    ["按推文鍵開長推文關掉", { pushKeyOpensLongPush: false }],
    ["推文列關掉", { enableCommentBar: false }],
    ["長推文總開關關掉", { enableLongPush: false }],
    ["安全模式", { nativeSafeMode: true }],
  ])("%s ⇒ 照舊原生類型選單", (_n, prefs) => {
    Object.assign(prefOverride, prefs);
    if (prefs.nativeSafeMode) Object.assign(prefOverride, effectivePrefs({ ...DEFAULT_PREFS, ...prefs }));
    const h = makeListCore();
    h.settle();
    expect(h.bar.state.visible).toBe(false);
  });

  // REGRESSION（W4）：推文列出現到輸入框聚焦之間隔一次 render＋rAF，這段時間打的字落到終端機 #t
  // 照送 PTT ⇒ 底下的類型選單把「2」當噓。認出選單那一刻就要擋住終端機收鍵，聚焦時把字接過去。
  test("認出選單那一刻擋終端機收鍵；聚焦時解除並接走 #t 裡的字", () => {
    const h = makeListCore();
    const modals = new Set();
    h.core.setModalOpen = vi.fn((src, on) => (on ? modals.add(src) : modals.delete(src)));
    h.core.view.input = { value: "" };
    h.settle();
    expect(modals.has("commentBarPending")).toBe(true);
    h.core.view.input.value = "2好文";
    expect(h.bar.takePendingInput()).toBe("2好文");
    expect(h.core.view.input.value).toBe("");
    expect(modals.size).toBe(0);
    expect(h.bar.takePendingInput()).toBe(""); // 第二次（focus 與聚焦請求都收一次）不重複
  });

  test.each([
    ["選單收了", (h) => { h.paint(" 文章選讀  (y)回應(X)推文(^X)轉錄 "); h.settle(); }],
    ["取消", (h) => h.bar.cancelList()],
    ["送出", (h) => h.bar.submitList({ text: "推推", type: "push" })],
  ])("還沒聚焦就%s ⇒ 擋鍵一定解除", (_n, act) => {
    const h = makeListCore();
    const modals = new Set();
    h.core.setModalOpen = (src, on) => (on ? modals.add(src) : modals.delete(src));
    h.core.view.input = { value: "" };
    h.settle();
    expect(modals.has("commentBarPending")).toBe(true);
    h.core.view.input.value = "2";
    act(h);
    expect(modals.has("commentBarPending")).toBe(false);
    // 擋鍵期間打的字不可以留在 #t：下一次打字時會一起送到（已經不是選單的）畫面。
    expect(h.core.view.input.value).toBe("");
  });

  test("聚焦失敗 ⇒ releasePendingInput 解除擋鍵、丟掉 #t 的字", () => {
    const h = makeListCore();
    const modals = new Set();
    h.core.setModalOpen = (src, on) => (on ? modals.add(src) : modals.delete(src));
    h.core.view.input = { value: "" };
    h.settle();
    h.core.view.input.value = "2";
    h.bar.releasePendingInput();
    expect(modals.size).toBe(0);
    expect(h.core.view.input.value).toBe("");
    expect(h.bar.state.visible).toBe(true);
  });

  test("focusList：列表推文列開著才聚焦（手機工具列「推文」不送 X）", () => {
    const h = makeListCore({ last: " 文章選讀  (y)回應(X)推文(^X)轉錄 " });
    h.settle();
    expect(h.bar.focusList()).toBe(false);
    h.paint(MENU);
    h.settle();
    const n = h.bar.state.focusN;
    expect(h.bar.focusList()).toBe(true);
    expect(h.bar.state.focusN).toBe(n + 1);
  });

  // P91：90 秒內連推／推自己的文，PTT 直接給 → 輸入列。
  test("只有 → 的輸入列 ⇒ 列表模式出現、只能 →、帶 PTT 原話；送出一律當 →", () => {
    const h = makeListCore();
    h.paint("→ testuser:                    ", "時間太近, 使用 → 加註方式");
    h.settle();
    expect(h.bar.state).toMatchObject({ visible: true, mode: "list", arrowOnly: true, booAllowed: false, notice: "時間太近, 使用 → 加註方式" });
    expect(h.bar.submitList({ text: "補充", type: "push" }).ok).toBe(true);
    expect(h.session.startFromList).toHaveBeenCalledWith(expect.objectContaining({ type: "arrow" }));
    expect(h.bar.state).toMatchObject({ visible: false, arrowOnly: false, notice: null });
  });

  // issue 578：新留言系統按 X 直接是單行輸入列（底列「id: 」、上一列 line prompt），留言不帶推噓。
  test("新留言系統的輸入列 ⇒ 列表模式出現、只能 →（modern）；送出一律當 →", () => {
    const h = makeListCore();
    h.paint("testuser:                      ", "請輸入留言 (Tab/Ctrl-I 改為多行)");
    h.settle();
    expect(h.bar.state).toMatchObject({ visible: true, mode: "list", arrowOnly: true, modern: true, booAllowed: false, notice: null });
    expect(h.bar.submitList({ text: "補充", type: "push" }).ok).toBe(true);
    expect(h.session.startFromList).toHaveBeenCalledWith(expect.objectContaining({ type: "arrow" }));
    expect(h.bar.state).toMatchObject({ visible: false, arrowOnly: false, modern: false });
  });

  test("斷線後按送出 ⇒ 說是斷線、不交給長推文，列與字都留著", () => {
    const h = makeListCore();
    h.settle();
    h.core.isConnected = () => false;
    expect(h.bar.submitList({ text: "補充", type: "push" })).toMatchObject({ ok: false, reason: "disconnected" });
    expect(h.session.startFromList).not.toHaveBeenCalled();
    expect(h.bar.state).toMatchObject({ visible: true, mode: "list" });
  });

  describe("斷線讓推文選單消失 ⇒ 打到一半的字進長推文草稿", () => {
    const LOGIN = "請輸入代號，或以 guest 參觀，或以 new 註冊: ";
    beforeEach(() => {
      vi.stubGlobal("localStorage", storage.localStorage);
      if (typeof window === "undefined") vi.stubGlobal("window", { localStorage: storage.localStorage, innerHeight: 600, addEventListener() {} });
      storage.map.clear();
      resetDraftCacheForTests();
    });
    afterEach(() => vi.unstubAllGlobals());
    function open() {
      const h = makeListCore();
      h.hints = [];
      h.core.view.flashListHint = (msg) => h.hints.push(msg);
      h.core.conn = { id: 1 };
      h.settle();
      h.drop = () => (h.core.isConnected = () => false);
      // 重連：新的連線物件，PTT 畫出登入畫面。
      h.reconnect = () => {
        h.core.conn = { id: 2 };
        h.core.isConnected = () => true;
        h.paint(LOGIN);
        h.settle();
      };
      return h;
    }

    test("按過送出：當下就存好（說在哪裡找回），重連後草稿還在、列收起", () => {
      const h = open();
      h.bar.noteListText("打了很久的一段");
      h.drop();
      expect(h.bar.submitList({ text: "打了很久的一段", type: "push" })).toMatchObject({ reason: "disconnected", saved: true });
      expect(readDraft()).toBe("打了很久的一段");
      h.reconnect();
      expect(h.bar.state).toMatchObject({ visible: false, listTarget: null });
      expect(readDraft()).toBe("打了很久的一段");
      expect(h.hints).toEqual([i18n("commentBar_listLostDraft")]);
    });

    // REGRESSION：以前重連後第一幀才存、才提示，自動登入時馬上被「回到斷線前的位置…」蓋掉。
    test("沒按送出：斷線當下就存、那句交給斷線提示框；重連後不再存一次、也不再提示", () => {
      writeDraft("上次沒送完的");
      const h = open();
      h.bar.noteListText("打到一半");
      h.drop();
      expect(h.bar.onDisconnect()).toBe(i18n("commentBar_listLostDraft"));
      expect(readDraft()).toBe("上次沒送完的\n打到一半");
      expect(h.bar.state).toMatchObject({ visible: true, mode: "list" });
      h.reconnect();
      expect(readDraft()).toBe("上次沒送完的\n打到一半");
      expect(h.bar.state).toMatchObject({ visible: false, listTarget: null });
      expect(h.hints).toEqual([]);
    });

    test("斷線提示框開著時又改了字 ⇒ 草稿換成改過的那一版，不會兩版都留", () => {
      const h = open();
      h.bar.noteListText("第一版");
      h.drop();
      h.bar.onDisconnect();
      h.bar.noteListText("第二版");
      h.reconnect();
      expect(readDraft()).toBe("第二版");
    });

    test("斷線後才開始打字（提示框沒說過）⇒ 重連後第一幀存、並提示草稿在哪裡", () => {
      const h = open();
      h.drop();
      expect(h.bar.onDisconnect()).toBeNull();
      h.bar.noteListText("打到一半");
      h.reconnect();
      expect(readDraft()).toBe("打到一半");
      expect(h.hints).toEqual([i18n("commentBar_listLostDraft")]);
    });

    test("斷線前就取消了、或在文章裡斷線 ⇒ 不存、斷線提示框不提草稿", () => {
      const h = open();
      h.bar.noteListText("不要了");
      h.bar.cancelList();
      h.drop();
      expect(h.bar.onDisconnect()).toBeNull();
      expect(readDraft()).toBe("");
    });

    test("草稿裡有別的內容 ⇒ 接在後面、不蓋掉；同一段改過再存只換自己那一段", () => {
      writeDraft("上次沒送完的");
      const h = open();
      h.drop();
      h.bar.noteListText("第一版");
      h.bar.submitList({ text: "第一版", type: "push" });
      expect(readDraft()).toBe("上次沒送完的\n第一版");
      h.bar.noteListText("第二版");
      h.reconnect();
      expect(readDraft()).toBe("上次沒送完的\n第二版");
    });

    test("沒打字 ⇒ 不動草稿、不提示", () => {
      writeDraft("上次沒送完的");
      const h = open();
      h.bar.noteListText("  ");
      h.drop();
      h.reconnect();
      expect(readDraft()).toBe("上次沒送完的");
      expect(h.hints).toEqual([]);
    });

    test("沒斷線：選單收了、或自己取消 ⇒ 照舊丟掉，不進草稿", () => {
      const h = open();
      h.bar.noteListText("不要了");
      h.paint("");
      h.settle();
      h.paint(MENU);
      h.settle();
      h.bar.noteListText("也不要了");
      h.bar.cancelList();
      expect(readDraft()).toBe("");
      expect(h.hints).toEqual([]);
    });

    test("已經重連、畫面還停在斷線前的選單 ⇒ 送出、取消都不送鍵", () => {
      const h = open();
      h.core.conn = { id: 2 };
      h.core.isConnected = () => true;
      expect(h.bar.submitList({ text: "補充", type: "push" })).toMatchObject({ ok: false, reason: "disconnected" });
      expect(h.session.startFromList).not.toHaveBeenCalled();
      h.bar.cancelList();
      expect(h.session.dismissListMenu).not.toHaveBeenCalled();
    });

    test("存不進去（localStorage 被關掉）⇒ 不說已存成草稿", () => {
      const h = open();
      vi.stubGlobal("window", { localStorage: null, innerHeight: 600, addEventListener() {} });
      h.drop();
      expect(h.bar.submitList({ text: "補充", type: "push" })).toMatchObject({ reason: "disconnected", saved: false });
    });
  });

  test("takesOverListPrompt：推文列接手的那一幀才是 true（手機工具列靠它讓位）", () => {
    const h = makeListCore();
    expect(h.bar.takesOverListPrompt()).toBe(true);
    h.session.busy = true;
    expect(h.bar.takesOverListPrompt()).toBe(false);
    h.session.busy = false;
    prefOverride.pushKeyOpensLongPush = false;
    expect(h.bar.takesOverListPrompt()).toBe(false);
    delete prefOverride.pushKeyOpensLongPush;
    h.paint(" 文章選讀  (y)回應(X)推文(^X)轉錄 ");
    expect(h.bar.takesOverListPrompt()).toBe(false);
    // 量不到版面（推文列出不來）⇒ 工具列的面板照出。
    h.paint(MENU);
    h.core.view.mainDisplay = null;
    expect(h.bar.takesOverListPrompt()).toBe(false);
  });

  test("長推文還握著畫面（我們自己按出來的類型選單）⇒ 不出現", () => {
    const h = makeListCore();
    h.session.busy = true;
    h.settle();
    expect(h.bar.state.visible).toBe(false);
  });

  // REGRESSION：送出／取消之後長推文失敗或晚收尾，畫面還停在（我們按出來的）類型選單 ⇒ 列又跳出來、
  // focusN 把焦點從錯誤框搶走。要等畫面離開選單一次，使用者自己再按 X 才准再出現。
  test.each([
    ["送出後失敗", (h) => h.bar.submitList({ text: "推推", type: "push" })],
    ["取消收尾沒成功", (h) => h.bar.cancelList()],
  ])("%s、選單還在 ⇒ 不再出現；離開選單後再按 X ⇒ 照常出現", (_n, act) => {
    const h = makeListCore();
    h.settle();
    act(h);
    expect(h.bar.state.visible).toBe(false);
    const focusN = h.bar.state.focusN;
    h.settle(); // 長推文已經放手（busy false），選單還在
    expect(h.bar.state.visible).toBe(false);
    expect(h.bar.state.focusN).toBe(focusN);
    h.paint(" 文章選讀  (y)回應(X)推文(^X)轉錄 ");
    h.settle();
    h.paint(MENU);
    h.settle();
    expect(h.bar.state).toMatchObject({ visible: true, mode: "list" });
  });

  // REGRESSION（W4）：長推文在 timer／點擊裡放手（冷卻倒數中取消、逾時），畫面已經是乾淨列表、
  // 之後沒有新的一幀 ⇒ 旗標沒機會清，使用者下一次按 X 推文列出不來。放手當下用現在的畫面判一次。
  test("放手時畫面已經不是選單（沒有新的一幀）⇒ 下一次按 X 照常出現", () => {
    const h = makeListCore();
    h.settle();
    h.bar.submitList({ text: "推推", type: "push" });
    h.session.busy = true;
    h.paint(" 文章選讀  (y)回應(X)推文(^X)轉錄 ");
    h.settle(); // 握著畫面期間的列表幀
    h.session.busy = false;
    h.bar.onWireReleased(); // 在 timer 裡放手，沒有 settle
    h.paint(MENU);
    h.settle();
    expect(h.bar.state).toMatchObject({ visible: true, mode: "list" });
  });

  test("放手時畫面還是選單 ⇒ 照樣壓著", () => {
    const h = makeListCore();
    h.settle();
    h.bar.submitList({ text: "推推", type: "push" });
    h.bar.onWireReleased();
    h.settle();
    expect(h.bar.state.visible).toBe(false);
  });

  test("列表推文關掉期間經過非選單畫面 ⇒ 重新打開後第一次按 X 就出現", () => {
    const h = makeListCore();
    h.settle();
    h.bar.submitList({ text: "推推", type: "push" });
    prefOverride.pushKeyOpensLongPush = false;
    h.paint(" 文章選讀  (y)回應(X)推文(^X)轉錄 ");
    h.settle();
    delete prefOverride.pushKeyOpensLongPush;
    h.paint(MENU);
    h.settle();
    expect(h.bar.state).toMatchObject({ visible: true, mode: "list" });
  });

  test("長推文握著畫面期間看到的選單 ⇒ 放手後選單還在也不出現", () => {
    const h = makeListCore();
    h.session.busy = true;
    h.settle();
    h.session.busy = false;
    h.settle();
    expect(h.bar.state.visible).toBe(false);
  });

  test("送出 ⇒ 交給 startFromList（帶推文列出現時讀到的那一篇）並收起；emoji ⇒ 擋下不送", () => {
    const h = makeListCore();
    h.settle();
    expect(h.bar.submitList({ text: "推 😀", type: "push" })).toMatchObject({ ok: false, reason: "dropped" });
    expect(h.session.startFromList).not.toHaveBeenCalled();
    expect(h.bar.submitList({ text: "推推", type: "arrow" }).ok).toBe(true);
    expect(h.session.startFromList).toHaveBeenCalledWith(
      expect.objectContaining({ text: "推推", type: "arrow", target: expect.objectContaining({ author: "abcuser" }) }),
    );
    expect(h.bar.state.visible).toBe(false);
  });

  test("狀態機不接手（畫面變了）⇒ 回 gone、列留著", () => {
    const h = makeListCore();
    h.settle();
    h.session.startFromList.mockReturnValue(false);
    expect(h.bar.submitList({ text: "推推", type: "push" })).toMatchObject({ ok: false, reason: "gone" });
  });

  // 故障停用（docs/feature-isolation.md；架構 review A6）：列表上出錯 ⇒ 列收起、PTT 的類型選單露出來
  // 給使用者原生回答：擋鍵解除、系統返回不再被列攔、手機工具列不再讓位（不然選單上兩邊都沒有按鈕）。
  test("故障停用：類型選單上出錯 ⇒ 收起、交還鍵盤與系統返回、工具列不讓位；新連線恢復", () => {
    const prev = setListenerErrorPolicy({ strict: false, onError: () => {} });
    try {
      const h = makeListCore({ isolate: true });
      const modals = new Set();
      h.core.setModalOpen = (src, on) => (on ? modals.add(src) : modals.delete(src));
      h.settle();
      expect(h.bar.state).toMatchObject({ visible: true, mode: "list" });
      expect(modals.has("commentBarPending")).toBe(true);
      expect(h.sheets).toHaveLength(1);

      const geo = h.core.view.mainDisplay.getBoundingClientRect;
      h.core.view.mainDisplay.getBoundingClientRect = () => {
        throw new Error("boom");
      };
      h.settle();
      expect(h.bar.state.visible).toBe(false);
      expect(modals.has("commentBarPending")).toBe(false);
      expect(h.sheets).toHaveLength(0);
      expect(h.session.dismissListMenu).not.toHaveBeenCalled(); // 不替使用者取消，選單留給原生

      // 原因消失了也不回來；工具列照出自己的選項。
      h.core.view.mainDisplay.getBoundingClientRect = geo;
      h.settle();
      h.bar.refresh();
      expect(h.bar.state.visible).toBe(false);
      expect(h.bar.takesOverListPrompt()).toBe(false);

      h.core.buf.enableAllListeners();
      h.settle();
      expect(h.bar.state).toMatchObject({ visible: true, mode: "list" });
      expect(h.bar.takesOverListPrompt()).toBe(true);
    } finally {
      setListenerErrorPolicy(prev);
    }
  });

  test("系統返回／✕ ⇒ 替使用者取消（dismissListMenu），列收起", () => {
    const h = makeListCore();
    h.settle();
    expect(h.sheets).toHaveLength(1);
    h.sheets[0]();
    expect(h.session.dismissListMenu).toHaveBeenCalledTimes(1);
    expect(h.bar.state.visible).toBe(false);
    expect(h.sheets).toHaveLength(0);
  });
});
