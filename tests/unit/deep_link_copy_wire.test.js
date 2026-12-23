// @unit-env browser
// 「複製本篇連結」／「分享」按 Q 那條路（deep_link_controller._resolveCurrentPost）的線路使用權。
//
// 讀不到「※ 文章網址」的文章要送 Q → 空白（關框）→ ⏎（重開）三步。沒佔線的話，第一個 Q 還沒回應
// 就再按一次，第二個 Q 會搶在關框的空白之前送出：框被它關掉，空白落在文章列表上（翻頁）、接著的
// ⏎ 開成別篇。這裡用假的 PTT 狀態機＋真的 CommandQueue／AidNavigation 走完整條序列。
import { CommandQueue } from "../../src/js/command_queue";
import { AidNavigation } from "../../src/js/aid_navigation";
import {
  DeepLinkController,
  NOT_RETURNED_HINT,
  POST_LINK_FLAG,
  POST_LINK_HINT,
} from "../../src/js/deep_link_controller";
import { DesktopToolbar } from "../../src/js/desktop_toolbar";
import { SEARCH_INFLIGHT_MAX_MS } from "../../src/js/article_search";
import { serializedOpHint } from "../../src/js/serialized_op_gate";
import { acquireWire } from "../../src/js/wire_lease";

const STATUS =
  "  瀏覽 第 1/2 頁 ( 45%)  目前顯示: 第 1~23 行  (y)回應(X%)推文(h)說明(←)離開 ";
const ORIGIN = 10; // 一開始讀的是列表上第 10 篇

// 文章 —Q→ 資訊框 —任意鍵→ 列表；列表：空白＝下一頁、⏎＝開游標那篇、Q＝資訊框。
function makePtt() {
  const p = { at: "article", cursor: ORIGIN, opened: ORIGIN, wire: [] };
  p.key = (k) => {
    if (k === "\f") return;
    if (p.at === "box") p.at = "list";
    else if (p.at === "article") {
      if (k === "Q") p.at = "box";
    } else if (k === " ") p.cursor += 20;
    else if (k === "Q") p.at = "box";
    else if (k === "\r") {
      p.at = "article";
      p.opened = p.cursor;
    }
  };
  p.rows = () => {
    const r = new Array(24).fill("");
    if (p.at === "article") {
      r[5] = "內文";
      r[23] = STATUS;
    } else if (p.at === "box") {
      r[19] = "│ 文章代碼(AID): #1gKF7GO4 (C_Chat) [ptt.cc] [閒聊] 原本那篇";
      r[23] = "                              請按任意鍵繼續";
    } else {
      r[0] = "【板主:x】  C_Chat  看板《C_Chat》";
      r[23] = " 文章選讀 ";
    }
    return r;
  };
  p.facts = () => ({
    kind: { article: "article", box: "transient", list: "clean-list" }[p.at],
    boardName: "C_Chat",
    cursorRowNum: null,
    rows: 24,
    rowTexts: p.rows(),
    curX: 0,
    curY: 0,
  });
  return p;
}

function setup() {
  vi.useFakeTimers();
  const ptt = makePtt();
  const queue = new CommandQueue({ send: (d) => ptt.wire.push(d) });
  const hints = [];
  const copied = [];
  const view = {
    flashListHint: (m) => hints.push(m),
    _articleBoard: "C_Chat",
    mainDisplay: { scrollTop: 0 },
    chh: 20,
    currentLineIndex: () => 0,
    showBackButton() {},
    hideBackButton() {},
  };
  let screenRows = ptt.rows();
  const buf = {
    startedEasyReading: true,
    rows: 24,
    cols: 80,
    pageState: 3,
    pageLines: null,
    isPromptPending: () => false,
    addEventListener() {},
    getRowText: (r) => screenRows[r] || "",
  };
  const core = {
    connectState: 1,
    conn: { isConnected: true },
    view,
    buf,
    commandQueue: queue,
    easyReading: { _enterFunctionMode() {}, requestScrollRestore() {} },
  };
  const nav = (core.aidNavigation = new AidNavigation(core, view, buf, queue));
  const ctl = new DeepLinkController(core, view, buf);
  ctl._clipboard = () => ({ writeText: (t) => (copied.push(t), Promise.resolve()) });
  // 一趟往返：PTT 收完線上的鍵、回一幀完整畫面。
  const roundTrip = () => {
    for (const k of ptt.wire.splice(0).join("")) ptt.key(k);
    screenRows = ptt.rows();
    queue.onSettle({}, ptt.facts());
  };
  const drain = () => {
    for (let i = 0; i < 12; ++i) {
      if (ptt.wire.length) roundTrip();
      else vi.advanceTimersByTime(2500);
    }
  };
  const held = () => serializedOpHint(core) === POST_LINK_HINT;
  return { ptt, queue, core, nav, ctl, hints, copied, roundTrip, drain, held };
}
afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
});

describe("連按第二次", () => {
  test("按一下 ⇒ 複製一次、回到原篇", () => {
    const h = setup();
    expect(h.ctl.copyCurrentPostLink("aid")).toBe(true);
    h.drain();
    expect(h.ptt).toMatchObject({ at: "article", opened: ORIGIN });
    expect(h.copied).toHaveLength(1);
  });

  // steps＝第二下之前走了幾趟往返：0＝Q 還沒回應、1＝資訊框、2＝列表（⏎ 還在路上）。
  test.each([0, 1, 2])("走了 %i 趟往返時再按 ⇒ 提示、不多送鍵、仍回到原篇", (steps) => {
    const h = setup();
    h.ctl.copyCurrentPostLink("aid");
    for (let i = 0; i < steps; ++i) h.roundTrip();
    const wire = h.ptt.wire.slice();
    h.hints.length = 0;
    expect(h.ctl.copyCurrentPostLink("ptt")).toBe(false);
    expect(h.ctl.shareCurrentPostLink("t")).toBe(false);
    expect(h.hints).toEqual([POST_LINK_HINT, POST_LINK_HINT]);
    expect(h.ptt.wire).toEqual(wire);
    h.drain();
    expect(h.ptt).toMatchObject({ at: "article", opened: ORIGIN });
    expect(h.copied).toHaveLength(1);
  });

  test("做完之後可以再按一次", () => {
    const h = setup();
    h.ctl.copyCurrentPostLink("aid");
    h.drain();
    expect(h.ctl.copyCurrentPostLink("ptt")).toBe(true);
    h.drain();
    expect(h.copied).toHaveLength(2);
    expect(h.ptt).toMatchObject({ at: "article", opened: ORIGIN });
  });
});

describe("佔線與放掉", () => {
  test("Q 送出到文章重新開好都佔著；開好就放", () => {
    const h = setup();
    h.ctl.copyCurrentPostLink();
    expect(h.held()).toBe(true);
    h.roundTrip(); // 資訊框
    expect(h.held()).toBe(true);
    h.roundTrip(); // 列表
    expect(h.held()).toBe(true);
    h.roundTrip(); // 文章
    expect(h.ptt.at).toBe("article");
    expect(h.held()).toBe(false);
  });

  test("關框那步發現人還在文章裡（沒有框要關）⇒ 放", () => {
    const h = setup();
    h.ctl.copyCurrentPostLink();
    h.roundTrip();
    h.ptt.at = "article";
    h.ptt.wire.length = 0;
    h.roundTrip();
    expect(h.held()).toBe(false);
  });

  // PTT 從第 n 步起不再回應：0＝Q、1＝關框、2＝⏎。
  test.each([0, 1, 2])("第 %i 步沒有回應 ⇒ 逾時後放（早於 15 秒保底）", (steps) => {
    const h = setup();
    h.ctl.copyCurrentPostLink();
    for (let i = 0; i < steps; ++i) h.roundTrip();
    expect(h.held()).toBe(true);
    vi.advanceTimersByTime(5000);
    expect(h.held()).toBe(false);
    expect(h.queue.idle).toBe(true);
  });

  test.each([0, 1, 2])("第 %i 步被別人清掉佇列 ⇒ 放", (steps) => {
    const h = setup();
    h.ctl.copyCurrentPostLink();
    for (let i = 0; i < steps; ++i) h.roundTrip();
    h.queue.flush();
    expect(h.held()).toBe(false);
  });

  test.each([0, 1, 2])("第 %i 步斷線（App.onClose → reset）⇒ 放", (steps) => {
    const h = setup();
    h.ctl.copyCurrentPostLink();
    for (let i = 0; i < steps; ++i) h.roundTrip();
    h.ctl.reset();
    expect(h.held()).toBe(false);
  });

  test("收尾全漏掉也有逾時保底", () => {
    const h = setup();
    h.nav.queryPostAid = () => {};
    h.ctl.copyCurrentPostLink();
    vi.advanceTimersByTime(SEARCH_INFLIGHT_MAX_MS - 1);
    expect(h.core[POST_LINK_FLAG]).toBe(true);
    vi.advanceTimersByTime(1);
    expect(h.held()).toBe(false);
  });
});

// 複製成功、但沒能重開原文：人停在資訊框或文章列表，只看到「已複製」會不知道發生什麼事。
describe("沒能回到原文 ⇒ 要說明", () => {
  // 1＝關框的空白沒有回應（停在資訊框）、2＝⏎ 沒有回應（停在列表）。
  test.each([
    [1, "逾時", () => vi.advanceTimersByTime(5000)],
    [2, "逾時", () => vi.advanceTimersByTime(5000)],
    [1, "被別人清掉佇列", (h) => h.queue.flush()],
    [2, "被別人清掉佇列", (h) => h.queue.flush()],
  ])("第 %i 步%s", async (steps, _why, fail) => {
    const h = setup();
    h.ctl.copyCurrentPostLink("aid");
    for (let i = 0; i < steps; ++i) h.roundTrip();
    await Promise.resolve();
    expect(h.copied).toHaveLength(1);
    expect(h.hints).not.toContain(NOT_RETURNED_HINT);
    fail(h);
    expect(h.hints.at(-1)).toBe(NOT_RETURNED_HINT);
  });

  test("順利回到原文、或途中斷線 ⇒ 不說", () => {
    const done = setup();
    done.ctl.copyCurrentPostLink("aid");
    done.drain();
    expect(done.hints).not.toContain(NOT_RETURNED_HINT);
    vi.useRealTimers();

    const cut = setup();
    cut.ctl.copyCurrentPostLink("aid");
    cut.roundTrip();
    cut.core.connectState = 2;
    cut.queue.flush();
    expect(cut.hints).not.toContain(NOT_RETURNED_HINT);
  });
});

describe("別人佔著線路", () => {
  test("別的序列在線上 ⇒ 不按 Q，提示在等誰", () => {
    const h = setup();
    acquireWire(h.core, "otherInFlight", "別的事進行中", 0);
    expect(h.ctl.copyCurrentPostLink()).toBe(false);
    expect(h.ptt.wire).toEqual([]);
    expect(h.hints).toEqual(["別的事進行中"]);
  });

  test("佇列上還有別的鍵 ⇒ 不排隊，提示", () => {
    const h = setup();
    h.queue.enqueue({ keys: "x", kind: "other", expect: () => false });
    expect(h.ctl.copyCurrentPostLink()).toBe(false);
    expect(h.ptt.wire).toEqual(["x"]);
    expect(h.hints).toHaveLength(1);
    expect(h.held()).toBe(false);
  });

  test("跳文途中 ⇒ 不送鍵，但要說明", () => {
    const h = setup();
    h.nav.active = true;
    expect(h.ctl.copyCurrentPostLink()).toBe(false);
    expect(h.ptt.wire).toEqual([]);
    expect(h.hints).toHaveLength(1);
  });

  test("免費路徑（讀得到文章網址）不受影響：照給、不佔線、不送鍵", () => {
    const h = setup();
    h.nav.findLocalPostAid = () => ({ aid: "1gKF7GO4", board: "C_Chat" });
    acquireWire(h.core, "otherInFlight", "別的事進行中", 0);
    h.queue.enqueue({ keys: "x", kind: "other", expect: () => false });
    expect(h.ctl.copyCurrentPostLink("aid")).toBe(true);
    expect(h.ctl.copyCurrentPostLink("aid")).toBe(true);
    expect(h.copied).toHaveLength(2);
    expect(h.ptt.wire).toEqual(["x"]);
    expect(h.core[POST_LINK_FLAG]).toBeFalsy();
  });
});

// 點連結／返回鈕不經過鍵盤那道閘門。跳文出發會清掉這邊的佇列、把 s<板名> 打在資訊框上：
// s 被當成關框的任意鍵，板名剩下的字母在文章列表上變成一個個指令。
describe("途中從別的地方出發跳文", () => {
  test.each([
    ["點 #AID 連結", (nav) => nav.start("1gIeu-3A", "Android")],
    [
      "← 返回",
      (nav) => {
        nav._history.beginBack = () => ({ kind: "aid", board: "Android", aid: "1gIeu-3A", label: "x" });
        nav.back();
      },
    ],
  ])("%s ⇒ 不出發，提示；這一趟照樣走完", (_name, go) => {
    const h = setup();
    h.ctl.copyCurrentPostLink("aid");
    h.hints.length = 0;
    go(h.nav);
    expect(h.nav.active).toBe(false);
    expect(h.hints).toEqual([POST_LINK_HINT]);
    expect(h.ptt.wire).toEqual(["Q"]);
    h.drain();
    expect(h.ptt).toMatchObject({ at: "article", opened: ORIGIN });
    expect(h.copied).toHaveLength(1);
  });
});

test("途中經過列表時電腦版工具列不換項目（第二下不會按到「全部已讀」）", () => {
  const h = setup();
  document.body.innerHTML =
    '<div id="term" style="position:fixed;top:0;bottom:0;left:0;width:200px"></div>';
  h.core.view.mainDisplay = document.getElementById("term");
  const tb = new DesktopToolbar(h.core);
  tb.setSource({
    query: () => [[{ key: h.ptt.at === "article" ? "share" : "markAllRead" }]],
    run() {},
  });
  const first = () => tb.state.groups[0][0].key;
  expect(first()).toBe("share");
  h.ctl.copyCurrentPostLink("aid");
  h.roundTrip(); // 資訊框
  h.roundTrip(); // 列表
  tb.refresh(); // screenSettled
  expect(first()).toBe("share");
});
