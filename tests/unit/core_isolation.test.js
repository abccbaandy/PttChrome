// 核心畫面與四個接管功能的故障退回（docs/feature-isolation.md「核心畫面出錯」「連續兩次才停用」）。
//
// 症狀：好讀／列表好讀／看板列表平滑捲動／說明選單的監聽者每幀丟例外時永遠卡在接管狀態；
// 畫面加工丟例外時 notify 中斷 ⇒ changed 留著、viewUpdate 不派發、游標不動，畫面凍住。
// 這裡鎖（真的 TermBuf／EasyReading／ListSession／CommandQueue，假的 view）：
//   1. failures／group：連續 2 次才停、中間成功歸零、同組一起停、新連線恢復。
//   2. 停用走既有的退出路徑、不多送鍵；停用中每一條再接手的入口都擋住；新連線恢復。
//   3. 列表好讀停用後，共用的指令佇列照樣有人推。
//   4. 重畫退級：先停接管者、再素色；重入不遞迴；strict 照樣丟。直接重畫（redraw(true)）同一套。
//   5. notify 的其他步驟壞掉 ⇒ 字照畫、旗標歸零、settle 照到。
//   6. 素色換到別的畫面就恢復；同一個畫面不重試。
// 真 DOM 上的畫面（素色的字、游標、恢復後的一般畫法）在 render_fallback.test.js。
import listCassette from "../e2e/cassettes/cchat-list.json";
import articleCassette from "../e2e/cassettes/test-xmen.json";
import { TermBuf } from "../../src/js/term_buf";
import { AnsiParser } from "../../src/js/ansi_parser";
import { Event, setListenerErrorPolicy } from "../../src/js/event";
import { EasyReading } from "../../src/js/easy_reading";
import { ListSession } from "../../src/js/list_session";
import { BoardListSession } from "../../src/js/board_list_session";
import { HelpMenuController } from "../../src/js/help_menu";
import { i18n } from "../../src/js/i18n";
import { CommandQueue } from "../../src/js/command_queue";
import { OWNER_ARTICLE_LIST, OWNER_BOARD_LIST } from "../../src/js/list_render_owner";
import { takeoverOf } from "../../src/js/render_fallback";
import { TermView } from "../../src/js/term_view";
import { PAGE_STATE } from "../../src/js/screen_model";
import { HELP_FAV_PAGE1 } from "./fixtures/help_menu_rows";
import { loadBig5Tables, decodeRecv } from "./helpers/load_big5_tables";

loadBig5Tables();

let prev;
let errors;
beforeEach(() => {
  vi.useFakeTimers();
  errors = [];
});
afterEach(() => {
  if (prev) setListenerErrorPolicy(prev);
  prev = null;
  vi.clearAllTimers();
  vi.useRealTimers();
});
const production = () => {
  prev = setListenerErrorPolicy({ strict: false, onError: (info) => errors.push(info) });
};
const pausedFeatures = () => errors.filter((e) => e.disabled).map((e) => e.feature);
const boom = () => {
  throw new Error("boom");
};

describe("failures／group（event.js）", () => {
  function Bus() {}
  Event.mixin(Bus.prototype, { isolate: true });

  test("連續 2 次才停用；中間成功一次就歸零；新連線從頭算", () => {
    production();
    const bus = new Bus();
    let fail = true;
    let calls = 0;
    const disable = vi.fn();
    bus.addEventListener("x", () => (++calls, fail && boom()), { feature: "f", disable, failures: 2 });
    const go = (f) => ((fail = f), bus.dispatchEvent({ type: "x" }));
    go(true);
    go(false);
    go(true);
    expect(disable).not.toHaveBeenCalled();
    expect(errors.map((e) => e.disabled)).toEqual([false, false]);
    go(true);
    expect(disable).toHaveBeenCalledTimes(1);
    go(true);
    expect(calls).toBe(4);
    bus.enableAllListeners();
    go(true);
    expect(calls).toBe(5);
    expect(disable).toHaveBeenCalledTimes(1);
  });

  test("同一組：停一條＝整組一起停，disable 只叫一次；別組照跑", () => {
    production();
    const bus = new Bus();
    const ran = [];
    const disable = vi.fn();
    const group = {};
    const meta = { feature: "f", disable, failures: 2, group };
    bus.addEventListener("a", boom, { ...meta });
    bus.addEventListener("b", () => ran.push("same"), { ...meta });
    bus.addEventListener("b", () => ran.push("other"));
    bus.dispatchEvent({ type: "a" });
    bus.dispatchEvent({ type: "b" }); // 別條成功不幫 a 歸零
    bus.dispatchEvent({ type: "a" });
    bus.dispatchEvent({ type: "b" });
    expect(ran).toEqual(["same", "other", "other"]);
    expect(disable).toHaveBeenCalledTimes(1);
  });

  test("reportListenerError 的 now：一次就停", () => {
    production();
    const bus = new Bus();
    const fn = () => {};
    const disable = vi.fn();
    bus.addEventListener("x", fn, { feature: "f", disable, failures: 2 });
    bus.reportListenerError("render", fn, new Error("boom"), true);
    expect(bus.isListenerDisabled(fn)).toBe(true);
    expect(disable).toHaveBeenCalledTimes(1);
  });
});

// ---- 真的 TermBuf＋真的接管功能，假的 view -----------------------------------
function setup() {
  const buf = new TermBuf(80, 24);
  const parser = new AnsiParser(buf);
  const sent = [];
  const draws = []; // 每次真的畫出來時：誰在畫
  const hints = [];
  const ctl = { breakDraw: null, paints: 0 };
  const queue = new CommandQueue({ send: (b) => sent.push(b) });
  const view = {
    buf,
    charset: "big5",
    chh: 20,
    mainDisplay: { scrollTop: 0, scrollHeight: 0, clientHeight: 480 },
    componentScreen: {},
    _plainRender: false,
    updateCursorPos: vi.fn(),
    refreshCursorVisibility() {},
    applyCursorHighlight() {},
    showCursor() {},
    hideCursor() {},
    resetListAccumulation() {},
    resetBoardListAccumulation() {},
    hideEasyReadingOverlays() {
      buf.pageLines = [];
    },
    _scheduleFooterRefresh() {},
    flashListHint: (m) => hints.push(m),
    // term_view._paint 的替身：決定誰在畫，然後（測試要的話）丟例外。入口（redraw…）是真的。
    _paint: () => {
      ++ctl.paints;
      const who = view._plainRender ? "plain" : (takeoverOf(view) || { name: "native" }).name;
      buf.lineChangeds.fill(false);
      if (ctl.breakDraw && ctl.breakDraw(who)) boom();
      draws.push(who);
      buf.prevPageState = buf.pageState;
    },
    redraw: TermView.prototype.redraw,
    update: TermView.prototype.update,
    resetRenderFallback: TermView.prototype.resetRenderFallback,
    retryNormalRender: TermView.prototype.retryNormalRender,
    releaseTakeover: TermView.prototype.releaseTakeover,
  };
  buf.setView(view);
  const core = {
    view,
    buf,
    commandQueue: queue,
    connectedUrl: { easyReadingSupported: true },
    sendMachineBytes: (b) => (sent.push(b), true),
    switchToEasyReadingMode() {
      core.easyReading.leaveCurrentPost();
      buf.pageLines = [];
      sent.push("\x0c");
    },
    activeListSession: () => null,
  };
  view.bbscore = core;
  core.easyReading = new EasyReading(core, view, buf);
  core.listSession = new ListSession(core, view, buf, queue);
  core.boardListSession = new BoardListSession(core, view, buf, queue);
  core.easyReading.name = "easyReading";
  core.listSession.name = "listSession";
  core.boardListSession.name = "boardListSession";
  const feed = (cassette) => parser.feed(decodeRecv(cassette.steps[0].recv));
  return {
    buf, view, core, queue, sent, draws, hints, ctl,
    er: core.easyReading,
    ls: core.listSession,
    feed,
    // 收到一張畫面：過 30ms 重畫、再過 50ms 靜止。
    show(cassette) {
      feed(cassette);
      vi.advanceTimersByTime(100);
    },
    openArticle() {
      feed(articleCassette);
      buf.pageLines = [];
      buf.notify();
      core.easyReading.enterEasyReading();
      sent.length = 0;
      draws.length = 0;
    },
    frame() {
      buf.changed = true;
      buf.lineChangeds.fill(true);
      buf.notify();
    },
  };
}

describe("文章好讀", () => {
  test("素材前提：開得起來、是好讀在畫", () => {
    const h = setup();
    h.openArticle();
    expect(h.buf.pageState).toBe(3);
    expect(h.er._enabled).toBe(true);
    h.frame();
    expect(h.draws).toEqual(["easyReading"]);
  });

  test("viewUpdate 每一幀都丟 ⇒ 第二幀退回原生：只請 PTT 重畫一次、不再翻頁；之後的幀照常更新", () => {
    production();
    const h = setup();
    h.openArticle();
    h.er._maybeSendPageDown = boom;
    h.er._computeRowState = () => ({ startedEasyReading: true, reachedPageEnd: false, sendCommandAfterUpdate: "\x1b[6~", pageStateOverride: null });
    h.frame();
    expect(h.er._enabled).toBe(true); // 偶爾一次不停用
    h.frame();
    expect(h.er._enabled).toBe(false);
    expect(h.sent).toEqual(["\x0c"]);
    expect(pausedFeatures()).toEqual(["enableEasyReading"]);
    h.draws.length = 0;
    h.frame();
    expect(h.draws).toEqual(["native"]);
    expect(h.buf.changed).toBe(false);
  });

  test("偶爾丟一次 ⇒ 不停用", () => {
    production();
    const h = setup();
    h.openArticle();
    const real = h.er._computeRowState;
    for (let i = 0; i < 3; ++i) {
      h.er._computeRowState = boom;
      h.frame();
      h.er._computeRowState = real;
      h.frame();
    }
    expect(h.er._enabled).toBe(true);
    expect(errors).toHaveLength(3);
    expect(pausedFeatures()).toEqual([]);
  });

  test("停用中：開文、跳文落地、切回好讀的鍵都不再打開、不送鍵；新連線恢復", () => {
    production();
    const h = setup();
    h.openArticle();
    h.er._computeRowState = boom;
    h.frame();
    h.frame();
    delete h.er._computeRowState;
    expect(h.er._enabled).toBe(false);
    h.sent.length = 0;
    h.er.enterEasyReading();
    expect(h.er.ensureEnabledOnArticle(true)).toBe(false);
    expect(h.er._pendingEnableOnArticle).toBe(false);
    expect(h.er.tryReenterFromNative({ key: "End" })).toBe(false);
    h.er.reenterFromTop({ rowIndexStart: 5, rowIndexEnd: 9, pagePercent: 10 });
    h.show(listCassette);
    h.core.listSession.disable();
    h.sent.length = 0;
    h.show(articleCassette);
    expect(h.er._enabled).toBe(false);
    expect(h.sent).toEqual([]);

    h.buf.enableAllListeners();
    h.er.enterEasyReading();
    expect(h.er._enabled).toBe(true);
  });
});

describe("列表好讀", () => {
  test("settle 連續丟兩次 ⇒ 回原生、之後的幀照常更新；新連線恢復接手", () => {
    production();
    const h = setup();
    h.show(listCassette);
    expect(h.ls.state).toBe("active");
    expect(h.buf.listRenderOwner).toBe(OWNER_ARTICLE_LIST);
    const settle = () => {
      h.buf._touchRows(5, 5);
      h.frame();
      vi.advanceTimersByTime(60);
    };
    h.ls._settleEvent = boom;
    settle();
    expect(h.ls.state).toBe("active");
    settle();
    expect(h.ls.state).toBe("idle");
    expect(h.buf.listRenderMode).toBe("native");
    expect(pausedFeatures()).toEqual(["enableEasyReadingList"]);
    delete h.ls._settleEvent;
    h.sent.length = 0;
    h.draws.length = 0;
    settle();
    h.ls.evaluateNow(); // 設定頁再打開走的入口
    h.ls.beginExternalNavigation({ fromIdle: true }); // 斷線回原處走的入口
    expect(h.ls.state).toBe("idle");
    expect(h.draws).toEqual(["native"]);
    expect(h.sent).toEqual([]);
    h.buf.enableAllListeners();
    settle();
    expect(h.ls.state).toBe("active");
  });

  test("停用後指令佇列照樣推得動（跳文、長推文共用），同一次 settle 不推兩次", () => {
    production();
    const h = setup();
    h.show(listCassette);
    h.ls.pauseAfterError(new Error("boom"));
    const done = vi.fn();
    const seen = [];
    h.queue.enqueue({
      keys: "x",
      kind: "aid-test",
      expect: (snap) => (seen.push(snap), "done"),
      onDone: done,
      onFail: () => {},
      timeoutMs: 5000,
      hardTimeoutMs: 9000,
    });
    h.show(listCassette);
    expect(done).toHaveBeenCalledTimes(1);
    expect(seen).toHaveLength(1);

    // 本體已經把這次 settle 交給佇列之後才停用：備用的那條不能再交一次。
    h.buf.enableAllListeners();
    const onSettle = vi.spyOn(h.queue, "onSettle");
    h.ls._settleEvent = () => (h.ls.pauseAfterError(new Error("boom")), boom());
    h.show(listCassette);
    expect(onSettle).toHaveBeenCalledTimes(1);
  });

  test("接手當下就畫不出來 ⇒ 停用，不接著送補頁的鍵", () => {
    production();
    const h = setup();
    h.ctl.breakDraw = (who) => who === "listSession";
    h.show(listCassette);
    expect(h.ls.state).toBe("idle");
    expect(h.view._plainRender).toBe(false);
    expect(h.draws.at(-1)).toBe("native");
    expect(h.sent).toEqual([]);
    expect(h.queue.idle).toBe(true);
  });
});

test("看板列表平滑捲動：連續丟兩次 ⇒ 停用、不再接手；新連線恢復", () => {
  production();
  const h = setup();
  const bs = h.core.boardListSession;
  bs.state = "active";
  bs._renderMode = "buffer";
  expect(h.buf.listRenderOwner).toBe(OWNER_BOARD_LIST);
  bs._collectFacts = boom;
  const settle = () => {
    h.buf._touchRows(5, 5);
    h.frame();
    vi.advanceTimersByTime(60);
  };
  settle();
  expect(bs.state).toBe("active");
  settle();
  expect(bs.state).toBe("idle");
  expect(h.buf.listRenderMode).toBe("native");
  expect(pausedFeatures()).toEqual(["enableBoardListSmoothScroll"]);
  expect(bs._engageEligible()).toBe(false);
  h.buf.enableAllListeners();
  expect(bs._engageEligible()).toBe(true);
});

test("收攤自己也丟 ⇒ 畫面所有權照樣還給原生", () => {
  production();
  const h = setup();
  h.show(listCassette);
  h.ls._cancelScroll = boom; // cleanup 的第一步
  h.ls.pauseAfterError(new Error("boom"));
  expect(h.buf.listRenderMode).toBe("native");
  h.draws.length = 0;
  h.frame();
  expect(h.draws).toEqual(["native"]);
});

test("說明選單：連續丟兩次 ⇒ 彈窗收起、不送鍵、不再彈出；新連線恢復", () => {
  production();
  function Bus() {}
  Event.mixin(Bus.prototype, { isolate: true });
  const bus = new Bus();
  let broken = false;
  Object.assign(bus, {
    rows: HELP_FAV_PAGE1.length,
    cols: 80,
    getRowText: (r) => (broken ? boom() : HELP_FAV_PAGE1[r]),
  });
  const sent = [];
  const c = new HelpMenuController({ commandQueue: { inFlightKind: null } }, bus, {
    send: (b) => sent.push(b),
    enabled: () => true,
  });
  const seen = [];
  c.onChange = (s) => seen.push(s.open);
  const settle = () => bus.dispatchEvent({ type: "screenSettled" });
  settle();
  expect(c.open).toBe(true);
  sent.length = 0;
  broken = true;
  settle();
  expect(c.open).toBe(true);
  settle();
  expect(c.open).toBe(false);
  expect(seen.at(-1)).toBe(false);
  broken = false;
  settle();
  vi.advanceTimersByTime(10000); // 補頁的計時也停了
  expect(c.open).toBe(false);
  expect(sent).toEqual([]);
  bus.enableAllListeners();
  settle();
  expect(c.open).toBe(true);
});

describe("這一幀畫不出來（render_fallback.js）", () => {
  test("好讀的加工壞了 ⇒ 同一幀停掉好讀、畫出原生；viewUpdate 與游標照走、只請 PTT 重畫一次", () => {
    production();
    const h = setup();
    h.openArticle();
    const updates = vi.fn();
    h.buf.addEventListener("viewUpdate", updates);
    h.ctl.breakDraw = (who) => who === "easyReading";
    h.buf.posChanged = true;
    h.view.updateCursorPos.mockClear();
    h.frame();
    expect(h.er._enabled).toBe(false);
    expect(h.draws.at(-1)).toBe("native");
    expect(h.view._plainRender).toBe(false);
    expect(h.buf.changed).toBe(false);
    expect(h.buf.posChanged).toBe(false);
    expect(updates).toHaveBeenCalled();
    expect(h.view.updateCursorPos).toHaveBeenCalled();
    expect(h.sent).toEqual(["\x0c"]);
    expect(pausedFeatures()).toEqual(["enableEasyReading"]);
    expect(h.hints).toEqual([]);
  });

  test("原生也畫不出來 ⇒ 素色；三種接管都不接手、只有出錯的那個算停用；提示一次；下一幀直接素色；新連線恢復", () => {
    production();
    const h = setup();
    h.openArticle();
    h.ctl.breakDraw = (who) => who !== "plain";
    h.frame();
    expect(h.draws.at(-1)).toBe("plain");
    expect(h.sent).toEqual(["\x0c"]);
    expect(pausedFeatures()).toEqual(["enableEasyReading"]);
    expect(h.ls._engageEligible()).toBe(false);
    expect(h.core.boardListSession._engageEligible()).toBe(false);
    h.draws.length = 0;
    h.frame();
    h.show(listCassette);
    expect(new Set(h.draws)).toEqual(new Set(["plain"]));
    expect(h.ls.state).toBe("idle");
    expect(h.hints).toEqual([i18n("renderFallbackPlain")]);
    h.buf.enableAllListeners();
    h.view.resetRenderFallback();
    expect(h.view._plainRender).toBe(false);
    h.ctl.breakDraw = null;
    h.show(listCassette);
    expect(h.ls.state).toBe("active");
  });

  test("一開文就畫不出來（換文章重讀那條）⇒ 不再多送倒帶的 Home", () => {
    production();
    const h = setup();
    h.feed(articleCassette);
    h.buf.notify();
    h.ctl.breakDraw = (who) => who === "easyReading";
    h.er.reenterFromTop({ rowIndexStart: 5, rowIndexEnd: 9, pagePercent: 10 });
    expect(h.er._enabled).toBe(false);
    expect(h.sent).toEqual(["\x0c"]);
  });

  test("連素色都丟 ⇒ 不往外丟、不重複提示，下一幀再試", () => {
    production();
    const h = setup();
    h.feed(listCassette);
    h.ctl.breakDraw = () => true;
    h.buf.notify();
    h.frame();
    expect(h.buf.changed).toBe(false);
    expect(h.hints).toHaveLength(1);
    h.ctl.breakDraw = null;
    h.draws.length = 0;
    h.frame();
    expect(h.draws).toEqual(["plain"]);
  });

  test("dev／測試（strict）：照樣丟出", () => {
    const h = setup();
    h.openArticle();
    h.ctl.breakDraw = () => true;
    expect(() => h.frame()).toThrow("boom");
    expect(h.er._enabled).toBe(true);
    expect(h.view._plainRender).toBe(false);
  });
});

describe("直接呼叫 view.redraw（改設定、改視窗大小…）", () => {
  test("好讀的加工壞了 ⇒ 不往外丟，停掉好讀、畫出原生", () => {
    production();
    const h = setup();
    h.openArticle();
    h.ctl.breakDraw = (who) => who === "easyReading";
    expect(() => h.view.redraw(true)).not.toThrow();
    expect(h.er._enabled).toBe(false);
    expect(h.draws.at(-1)).toBe("native");
    expect(h.view._plainRender).toBe(false);
  });

  test("原生也壞 ⇒ 素色", () => {
    production();
    const h = setup();
    h.show(listCassette);
    h.ctl.breakDraw = (who) => who !== "plain";
    h.view.redraw(true);
    expect(h.draws.at(-1)).toBe("plain");
  });

  test("dev／測試（strict）：照樣丟回呼叫端", () => {
    const h = setup();
    h.show(listCassette);
    h.ctl.breakDraw = () => true;
    expect(() => h.view.redraw(true)).toThrow("boom");
    expect(h.view._plainRender).toBe(false);
  });
});

describe("notify 的其他步驟壞了", () => {
  const screen = (h) => Array.from({ length: 24 }, (_, r) => h.buf.getRowText(r, 0, 80));
  const good = (cassette) => {
    const h = setup();
    h.feed(cassette);
    h.buf.notify();
    return screen(h);
  };
  // [步驟, 弄壞它, 之後怎麼檢查]
  test.each([
    ["updateCharAttr", (h) => (h.buf.uriRegEx = { exec: boom })],
    ["setPageState", (h) => (h.buf.setPageState = boom)],
    ["clearHighlight", (h) => (h.buf.clearHighlight = boom)],
    ["updateCursorPos", (h) => (h.view.updateCursorPos = boom)],
    ["refreshCursorVisibility", (h) => (h.view.refreshCursorVisibility = boom)],
    ["refreshMouseAction", (h) => (h.buf.refreshMouseAction = boom)],
    ["toggleBlinkPhase", (h) => ((h.view.toggleBlinkPhase = boom), (h.view.blinkOn = true))],
  ])("%s ⇒ 字照畫、旗標歸零、settle 與指令佇列照走、下一幀不整頁重畫", (_name, breakIt) => {
    const expected = good(listCassette);
    production();
    const h = setup();
    h.buf.useMouseBrowsing = true;
    h.view.setExitAffordance = () => {};
    breakIt(h);
    const done = vi.fn();
    h.queue.enqueue({
      keys: "x", kind: "t", expect: () => "done", onDone: done, onFail: () => {},
      timeoutMs: 5000, hardTimeoutMs: 9000,
    });
    const painted = [];
    const paint = h.view._paint;
    h.view._paint = (f) => (painted.push(h.buf.lineChangeds.filter(Boolean).length), paint(f));
    h.feed(listCassette);
    h.buf.notify();
    expect(painted[0]).toBeGreaterThan(20);
    expect(screen(h)).toEqual(expected);
    expect(h.buf.changed).toBe(false);
    expect(h.buf.posChanged).toBe(false);
    expect(h.buf.lineChangeds.some(Boolean)).toBe(false);
    vi.advanceTimersByTime(60);
    expect(done).toHaveBeenCalledTimes(1);
    expect(h.view._plainRender).toBe(false);

    h.ls.disable();
    painted.length = 0;
    h.buf.lines[5][0].needUpdate = true;
    h.buf.changed = true;
    h.buf.notify();
    expect(painted).toEqual([1]);
    expect(errors.length).toBeGreaterThan(0);
  });

  test.each(["updateCharAttr", "setPageState"])("dev／測試（strict）：%s 照樣丟出", (name) => {
    const h = setup();
    h.feed(listCassette);
    h.buf[name] = boom;
    expect(() => h.buf.notify()).toThrow("boom");
  });

  test("認網址的步驟壞了 ⇒ 上一個畫面的連結不留在新的字上", () => {
    production();
    const h = setup();
    h.buf.gotoPos(0, 3);
    h.buf.puts("http://example.com/a");
    h.buf.notify();
    expect(h.buf.lines[3][0].fullurl).toBe("http://example.com/a");
    h.buf.uriRegEx = { exec: boom };
    h.buf.gotoPos(0, 3);
    h.buf.puts("not a link any more");
    h.buf.notify();
    expect(h.buf.lines[3].some((c) => c.partOfURL || c.startOfURL || c.fullurl)).toBe(false);
    expect(h.buf.lines[3].uris).toBe(null);
  });

  test("認畫面的步驟壞了 ⇒ 不沿用上一個畫面的接管，看得到收到的字", () => {
    production();
    const h = setup();
    h.openArticle();
    h.buf.setPageState = boom;
    h.show(listCassette);
    expect(h.buf.pageState).toBe(PAGE_STATE.NORMAL);
    expect(h.er._enabled).toBe(false);
    expect(h.draws.at(-1)).toBe("native");
    expect(h.sent).toEqual(["\x0c"]);
  });

  test("滑鼠動作算不出來 ⇒ 不留上一個畫面的動作", () => {
    production();
    const h = setup();
    h.buf.useMouseBrowsing = true;
    h.buf.clearHighlight = boom;
    h.buf._resolveMouseRegionAt = boom;
    h.buf.mouseAction = "enter";
    h.frame();
    expect(h.buf.mouseAction).not.toBe("enter");
    expect(h.buf.mouseActionRow).toBe(-1);
  });
});

describe("素色畫面的恢復", () => {
  const brokenArticle = (h) => (h.ctl.breakDraw = (who) => who !== "plain" && h.buf.pageState === PAGE_STATE.READING);

  test("離開壞掉的那篇 ⇒ 一般畫法回來、列表好讀照常接手；出錯的好讀仍暫停到重新連線", () => {
    production();
    const h = setup();
    h.openArticle();
    brokenArticle(h);
    h.frame();
    expect(h.view._plainRender).toBe(true);
    h.show(listCassette);
    expect(h.view._plainRender).toBe(false);
    expect(h.ls.state).toBe("active");
    expect(h.draws.at(-1)).toBe("listSession");
    expect(h.er.ensureEnabledOnArticle(true)).toBe(false);
  });

  test("同一個畫面一直壞 ⇒ 靜止再多次也不重試", () => {
    production();
    const h = setup();
    h.openArticle();
    brokenArticle(h);
    h.show(articleCassette);
    const failed = errors.length;
    h.draws.length = 0;
    for (let i = 0; i < 5; ++i) h.show(articleCassette);
    expect(errors).toHaveLength(failed);
    expect(new Set(h.draws)).toEqual(new Set(["plain"]));
  });

  test("換到的畫面也壞 ⇒ 只試一次、同一次退回素色、不再提示", () => {
    production();
    const h = setup();
    h.openArticle();
    h.ctl.breakDraw = (who) => who !== "plain";
    h.frame();
    const failed = errors.length;
    h.show(listCassette);
    h.show(listCassette);
    expect(errors).toHaveLength(failed + 1);
    expect(h.draws.at(-1)).toBe("plain");
    expect(h.hints).toHaveLength(1);
    expect(h.ls.state).toBe("idle");
  });

  test("在列表壞掉 ⇒ 開文章時恢復，好讀照樣開得起來", () => {
    production();
    const h = setup();
    h.ctl.breakDraw = (who) => who !== "plain" && h.buf.pageState === PAGE_STATE.LIST;
    h.show(listCassette);
    expect(h.view._plainRender).toBe(true);
    h.show(articleCassette);
    expect(h.view._plainRender).toBe(false);
    h.er.enterEasyReading();
    expect(h.er._enabled).toBe(true);
  });
});
