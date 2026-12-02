// 手機底部工具列第 4 格「到底」⇄「到頂」（src/js/toolbar_end_to_top.js）。
// 鎖：內容沒到尾（文章沒讀完／列表沒補到板尾／反向讀取／功能模式／推文實況）一律維持「到底」；
// 到尾而且真的捲到底、離開過頂端才換「到頂」。元件與真捲動見 mobile_toolbar.test.jsx、
// tests/e2e/offline/mobile_toolbar_end_to_top.offline.spec.js。
import {
  endSlotMode,
  endReachedFromCore,
  easyArticleReadToEnd,
  scrollPosFor,
  END_TO_TOP_EPS_PX,
} from "../../src/js/toolbar_end_to_top";
import {
  mobileToolbarContext,
  staticReaderContext,
  sameToolbarContext,
  EMPTY_TOOLBAR_CONTEXT,
} from "../../src/js/mobile_toolbar";
import { ListSession } from "../../src/js/list_session";

const READ_END_ROW =
  "  瀏覽 第 2/2 頁 (100%)  目前顯示: 第 20~42 行  (y)回應(X%)推文(h)說明(←)離開 ";

function articleBuf({ live = false } = {}) {
  const rows = new Array(24).fill("");
  rows[23] = READ_END_ROW;
  return {
    rows: 24,
    cols: 80,
    cur_y: 23,
    cur_x: 79,
    pageState: 3,
    pageLines: [[], [], []],
    getRowText: (r) => rows[r] || "",
    inputFieldText: () => "",
    inputPromptText: () => "",
    isLiveScreenNow: () => live,
  };
}

const readEr = (over) => ({
  _enabled: true,
  _functionMode: false,
  _reverse: false,
  easyReadingReachedPageEnd: true,
  ...over,
});

describe("endSlotMode（純函式）", () => {
  const bottom = { top: 800, bottomGap: 0 };
  test("到尾＋捲到底＋離開過頂端 ⇒ 到頂", () => {
    expect(endSlotMode(true, "main", bottom)).toBe("top");
    expect(endSlotMode(true, "list", bottom)).toBe("top");
  });
  test("非整數 DPR 的量化誤差內也算到底", () => {
    expect(endSlotMode(true, "main", { top: 800, bottomGap: END_TO_TOP_EPS_PX })).toBe("top");
    expect(endSlotMode(true, "main", { top: 800, bottomGap: END_TO_TOP_EPS_PX + 1 })).toBe("end");
  });
  test.each([
    ["pref 關掉", false, "main", bottom],
    ["內容沒到尾", true, null, bottom],
    ["量不到容器", true, "main", null],
    ["還沒捲到底", true, "main", { top: 400, bottomGap: 300 }],
    ["一屏放得下（沒得捲回頂端）", true, "main", { top: 0, bottomGap: 0 }],
  ])("%s ⇒ 維持到底", (_n, enabled, reached, pos) => {
    expect(endSlotMode(enabled, reached, pos)).toBe("end");
  });
});

describe("easyArticleReadToEnd（與「下一篇」卡片共用的已讀到文末判準）", () => {
  test("好讀文章讀到 100% ⇒ true", () => {
    expect(easyArticleReadToEnd({ buf: articleBuf(), easyReading: readEr() })).toBe(true);
  });
  test.each([
    ["還沒讀到文末", { easyReadingReachedPageEnd: false }],
    ["反向讀取（End 落地 100% 但中段沒讀）", { _reverse: true }],
    ["功能模式（原生畫面）", { _functionMode: true }],
    ["好讀關掉", { _enabled: false }],
  ])("%s ⇒ false", (_n, over) => {
    expect(easyArticleReadToEnd({ buf: articleBuf(), easyReading: readEr(over) })).toBe(false);
  });
  test("推文實況（文末一直在長）⇒ false", () => {
    expect(easyArticleReadToEnd({ buf: articleBuf({ live: true }), easyReading: readEr() })).toBe(false);
  });
  test("緩衝沒內容 ⇒ false", () => {
    const buf = articleBuf();
    buf.pageLines = [];
    expect(easyArticleReadToEnd({ buf, easyReading: readEr() })).toBe(false);
  });
});

describe("endReachedFromCore／工具列 context", () => {
  test("end 格不能用 ⇒ null（不論內容）", () => {
    expect(endReachedFromCore({ buf: articleBuf(), easyReading: readEr() }, { end: false })).toBeNull();
  });
  test("列表補到板尾 ⇒ 'list'；沒補到 ⇒ null", () => {
    expect(endReachedFromCore({ listSession: { tailLoaded: () => true } }, { end: true })).toBe("list");
    expect(endReachedFromCore({ listSession: { tailLoaded: () => false } }, { end: true })).toBeNull();
  });
  test("好讀文章在文末：mobileToolbarContext 帶 endReached 'main'", () => {
    const core = { buf: articleBuf(), view: {}, easyReading: readEr() };
    const c = mobileToolbarContext(core);
    expect(c.end).toBe(true);
    expect(c.endReached).toBe("main");
  });
  test("文章還沒讀完：endReached 是 null（「到底」要讓 PTT 吐出後面幾頁）", () => {
    const core = { buf: articleBuf(), view: {}, easyReading: readEr({ easyReadingReachedPageEnd: false }) };
    expect(mobileToolbarContext(core).endReached || null).toBeNull();
  });
  test("唯讀頁：內容全在本機 ⇒ 'main'", () => {
    expect(staticReaderContext({ _staticRows: [[]] }).endReached).toBe("main");
  });
  test("endReached 變了 ⇒ context 要通知（工具列才會開始量捲動位置）", () => {
    const base = { end: true, search: [] };
    expect(sameToolbarContext({ ...base, endReached: "main" }, { ...base })).toBe(false);
    expect(sameToolbarContext({ ...base, endReached: "main" }, { ...base, endReached: "list" })).toBe(false);
    expect(sameToolbarContext({ ...base, endReached: null }, { ...base })).toBe(true);
    expect(EMPTY_TOOLBAR_CONTEXT.endReached).toBeNull();
  });
});

describe("ListSession.tailLoaded", () => {
  const tail = (o) => ListSession.prototype.tailLoaded.call(o);
  test("列表好讀緩衝、已確認板尾 ⇒ true", () => {
    expect(tail({ state: "active", _renderMode: "buffer", _edgeDown: true })).toBe(true);
  });
  test.each([
    ["板尾沒確認", { state: "active", _renderMode: "buffer", _edgeDown: false }],
    ["不是緩衝模式（原生鏡像）", { state: "active", _renderMode: "native", _edgeDown: true }],
    ["session 沒接手", { state: "idle", _renderMode: "buffer", _edgeDown: true }],
  ])("%s ⇒ false", (_n, o) => {
    expect(tail(o)).toBe(false);
  });
});

describe("scrollPosFor", () => {
  test("main：離頂端／離底部", () => {
    const view = { mainDisplay: { isConnected: true, scrollTop: 500, clientHeight: 300, scrollHeight: 800 } };
    expect(scrollPosFor(view, "main")).toEqual({ top: 500, bottomGap: 0 });
  });
  test("list：走 screen.getListScrollPos；視口不在 DOM 上 ⇒ null", () => {
    const pos = { top: 10, bottomGap: 0 };
    const screen = { hasListViewport: () => true, getListScrollPos: () => pos };
    expect(scrollPosFor({ componentScreen: screen }, "list")).toBe(pos);
    expect(scrollPosFor({ componentScreen: { hasListViewport: () => false } }, "list")).toBeNull();
  });
  test("detached 的 .main（scrollTop 恆 0 是沒有資訊）⇒ null", () => {
    expect(scrollPosFor({ mainDisplay: { isConnected: false } }, "main")).toBeNull();
  });
});
