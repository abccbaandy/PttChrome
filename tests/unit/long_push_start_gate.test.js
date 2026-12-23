// 長推文／推文列的探路（LongPushSession.startPreflight）出發前的守門：電腦版工具列、右鍵選單、手機「更多」、
// 推文列按 Enter 都不經過鍵盤／滑鼠的序列閘門，別的按鍵序列還佔著線路時要在這裡停手，
// 不然 Q／X 會插進走到一半的序列（分享途中的 Q → 空白 → ⏎），最後開成別篇。
import { CommandQueue } from "../../src/js/command_queue";
import { AidNavigation } from "../../src/js/aid_navigation";
import { DeepLinkController } from "../../src/js/deep_link_controller";
import { LongPushSession } from "../../src/js/long_push_session";
import { serializedOpHint } from "../../src/js/serialized_op_gate";
import { longPushBlockedKey } from "../../src/js/long_push_gate";
import { zh_TW } from "../../src/js/zh_TW_messages";
import { en_US } from "../../src/js/en_US_messages";
import { acquireWire } from "../../src/js/wire_lease";
import { loadBig5Tables } from "./helpers/load_big5_tables";
import {
  harness,
  ROWS,
  ARTICLE_FOOTER,
  MODERN_INPUT,
  MODERN_GIVE_UP,
  PROMPT,
  CONFIRM,
  TYPE_MENU,
  vmsg,
  ANCHOR_ROW,
  OTHER_ROW,
  ARTICLE_HEAD,
  modernInputRows,
  modernAreaRows,
} from "./helpers/long_push_harness";

beforeAll(() => loadBig5Tables());

const STATUS =
  "  瀏覽 第 1/2 頁 ( 45%)  目前顯示: 第 1~23 行  (y)回應(X%)推文(h)說明(←)離開 ";
const ORIGIN = 10;

// 文章 —Q→ 資訊框 —任意鍵→ 列表；列表：空白＝下一頁、⏎＝開游標那篇、Q＝資訊框（同 deep_link_copy_wire.test.js）。
function makePtt() {
  const p = {
    at: "article",
    cursor: ORIGIN,
    opened: ORIGIN,
    wire: [],
    log: [],
  };
  p.key = (k) => {
    if (k === "\f") return;
    p.log.push(p.at + ":" + JSON.stringify(k));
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
      r[0] = "作者  abcUser (安安) 看板 C_Chat";
      r[1] = "標題  [閒聊] 原本那篇";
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
  const view = {
    flashListHint() {},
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
    isLiveScreenNow: () => false,
    inputFieldWidth: () => null,
    addEventListener() {},
    getRowText: (r) => screenRows[r] || "",
  };
  const core = {
    connectState: 1,
    conn: { isConnected: true },
    view,
    buf,
    commandQueue: queue,
    easyReading: {
      _enterFunctionMode() {},
      requestScrollRestore() {},
      onWireIdle() {},
    },
  };
  core.aidNavigation = new AidNavigation(core, view, buf, queue);
  const ctl = new DeepLinkController(core, view, buf);
  ctl._clipboard = () => ({ writeText: () => Promise.resolve() });
  const push = (core.longPush = new LongPushSession(core, view, buf, queue));
  const drain = () => {
    for (let i = 0; i < 20; ++i) {
      if (ptt.wire.length) {
        for (const k of ptt.wire.splice(0).join("")) ptt.key(k);
        screenRows = ptt.rows();
        queue.onSettle({}, ptt.facts());
      } else vi.advanceTimersByTime(2500);
    }
  };
  return { ptt, core, ctl, push, drain };
}
afterEach(() => vi.useRealTimers());

describe("線路被別的序列佔著", () => {
  test("對照：只按分享 ⇒ 回到原篇", () => {
    const h = setup();
    h.ctl.copyCurrentPostLink("aid");
    h.drain();
    expect(h.ptt).toMatchObject({ at: "article", opened: ORIGIN });
  });

  test("按了分享（按 Q 那條路）還沒走完就按長推文 ⇒ 不接，仍回到原篇", () => {
    const h = setup();
    expect(h.ctl.copyCurrentPostLink("aid")).toBe(true);
    h.push.startPreflight({});
    h.drain();
    expect({ at: h.ptt.at, opened: h.ptt.opened }, h.ptt.log.join(" ")).toEqual(
      { at: "article", opened: ORIGIN },
    );
  });

  test("線路被別人佔著 ⇒ startPreflight 回 false、不送鍵", () => {
    const h = setup();
    acquireWire(
      h.core,
      "agentReadInFlight",
      "AI 助理讀取文章中，請稍候…",
      15000,
    );
    expect(serializedOpHint(h.core)).toBeTruthy();
    expect(h.push.startPreflight({})).toBe(false);
    expect(h.ptt.wire).toEqual([]);
  });

  test("分享走完之後照常接手", () => {
    const h = setup();
    h.ctl.copyCurrentPostLink("aid");
    h.drain();
    expect(h.push.startPreflight({})).toBe(true);
    expect(h.ptt.wire.length).toBeGreaterThan(0);
  });
});

// 使用者自己在原生畫面按出來的 prompt：探路的 X 會打進他正在打的內容，收尾的 ^C、y⏎ 再把草稿放棄掉。
describe("PTT 正在等使用者輸入", () => {
  const typing = (lastRow, over) => {
    const h = harness();
    h.settle(lastRow, over);
    h.setPrompt(true);
    return h;
  };

  test("多行留言打到一半 ⇒ 不送任何鍵", () => {
    const h = typing(" 留言 ", modernAreaRows());
    const started = h.session.startPreflight({});
    if (started) {
      h.settle(" 留言 ", modernAreaRows()); // X 打進草稿
      h.settle(MODERN_GIVE_UP); // ^C ⇒ 有字，問要不要放棄
    }
    expect(h.sent).toEqual([]);
    expect(started).toBe(false);
  });

  test("單行留言打到一半 ⇒ 不送任何鍵", () => {
    const h = typing(MODERN_INPUT + "打到一半的留言", modernInputRows());
    const started = h.session.startPreflight({});
    if (started) h.settle(MODERN_INPUT + "打到一半的留言X", modernInputRows());
    expect(h.sent).toEqual([]);
  });

  test("文章裡開著 / 搜尋（底列狀態列還在）⇒ 不送任何鍵；搜尋結束後照常探路", () => {
    const h = typing(ARTICLE_FOOTER, {
      rows: { [ROWS - 2]: "[搜尋] 關鍵字: abc" },
    });
    expect(h.session.startPreflight({})).toBe(false);
    expect(h.sent).toEqual([]);
    h.setPrompt(false);
    expect(h.session.startPreflight({})).toBe(true);
    expect(h.sent).toEqual(["X"]);
  });
});

// 推完一則 PTT 一定把人丟回文章列表（bbs.c#read_post：RP_COMMENT 後 return FULLUPDATE）⇒ 送了幾則才失敗的人
// 都停在列表。錯誤框的「改成只送剩下的」在那裡探不了路，提示不可以叫他「稍候」：等再久也不會好。
describe("探不了路的原因與提示", () => {
  test("第 1 則送出、第 2 則被擋 ⇒ 人在列表：說明要先打開原來那篇，不說正在忙", () => {
    const h = harness();
    const buf = h.session._termBuf;
    const list = () => {
      buf.pageState = 2;
      h.settleList([ANCHOR_ROW(1234, true), OTHER_ROW(1235)], 0);
    };
    h.session.startPreflight({});
    h.settle(TYPE_MENU);
    h.settle(PROMPT);
    list();
    buf.pageState = 3;
    h.settle(ARTICLE_FOOTER, { rows: { ...ARTICLE_HEAD } });
    h.session.start({ text: "第一段\n第二段", type: "push" });
    h.settle(TYPE_MENU);
    h.settle(PROMPT);
    h.settle(CONFIRM);
    list();
    h.settle(vmsg("本文已達回應上限"));
    expect(h.results[0]).toMatchObject({ phase: "sending", sent: 1, rest: "第二段" });

    list(); // 按掉橫幅
    h.sent.length = 0;
    expect(h.session.startPreflight({})).toBe(false);
    expect(h.sent).toEqual([]);
    const key = longPushBlockedKey(h.session.preflightBlock(), true);
    expect(key).toBe("longPushError_resumeNotArticle");
    expect(zh_TW[key].message).toContain("打開原來那篇");
    expect(en_US[key].message).toContain("original post");

    // 照著做：打開那一篇 ⇒ 探得了路。
    buf.pageState = 3;
    h.settle(ARTICLE_FOOTER, { rows: { ...ARTICLE_HEAD } });
    expect(h.session.preflightBlock()).toBeNull();
    expect(h.session.startPreflight({})).toBe(true);
  });

  test("斷線後（畫面還停在文章）⇒ 不探路、不送鍵，馬上說連線已中斷", () => {
    const h = harness();
    h.core.isConnected = () => false;
    const results = [];
    h.session.onPreflight = (r) => results.push(r);
    expect(h.session.startPreflight({})).toBe(false);
    expect(h.sent).toEqual([]);
    expect(h.session.busy).toBe(false);
    expect(results).toEqual([]);
    // 斷線前正在打字（PTT 的輸入欄還在畫面上）也一樣是斷線，不是「忙碌」。
    h.setPrompt(true);
    const key = longPushBlockedKey(h.session.preflightBlock(), true);
    expect(key).toBe("longPushError_disconnected");
    expect(zh_TW[key].message).toContain("連線已中斷");
    expect(en_US[key].message).toContain("Disconnected");
    h.setPrompt(false);
    h.core.isConnected = () => true;
    expect(h.session.startPreflight({})).toBe(true);
  });

  test("別的入口：不在文章裡、在實況裡各說各的；線路被佔著才是忙碌", () => {
    const h = harness({ pageState: 2 });
    expect(longPushBlockedKey(h.session.preflightBlock())).toBe("longPushError_notArticle");
    const live = harness({ live: true });
    expect(longPushBlockedKey(live.session.preflightBlock())).toBe("longPushError_live");
    const busy = harness();
    acquireWire(busy.core, "agentReadInFlight", "AI 助理讀取文章中，請稍候…", 0);
    expect(longPushBlockedKey(busy.session.preflightBlock(), true)).toBe("longPushError_busy");
    const typing = harness();
    typing.setPrompt(true);
    expect(longPushBlockedKey(typing.session.preflightBlock())).toBe("longPushError_busy");
    for (const key of ["longPushError_notArticle", "longPushError_live", "longPushError_busy"])
      for (const t of [zh_TW, en_US]) expect(t[key].message).toBeTruthy();
  });
});

// 探完路、輸入框開著的那段時間線路是空的：外部連結跳文、AI 助理都可能把畫面帶走。
describe("輸入框開著時畫面被別的操作帶走，才按送出", () => {
  const LIST = [ANCHOR_ROW(1234, true), OTHER_ROW(1235)];
  const armed = (opts) => {
    const h = harness(opts);
    h.session.startPreflight({});
    h.settle(TYPE_MENU);
    h.settle(PROMPT); // 收尾的 Ctrl-C 落到輸入列
    h.settleList(LIST, 0);
    // 按 X 時沒有檔頭可以認人 ⇒ 先用 #AID 定位，再按 ⏎。
    if (h.sent.at(-1) !== "\r") h.settleList(LIST, 0);
    expect(h.sent.at(-1)).toBe("\r");
    h.settle(ARTICLE_FOOTER, { rows: { ...ARTICLE_HEAD } });
    expect(h.session.busy && !h.session.active).toBe(true);
    h.sent.length = 0;
    return h;
  };
  const submit = (h) => h.session.start({ text: "打好的內容", type: "push" });
  const expectRefused = (h, message) => {
    expect(submit(h)).toBe(false);
    expect(h.sent).toEqual([]);
    expect(h.session.busy).toBe(false);
    expect(h.results).toEqual([
      expect.objectContaining({
        blocked: true,
        sent: 0,
        rest: "打好的內容",
        message,
      }),
    ]);
  };

  test("對照：還是同一篇 ⇒ 照常按 X", () => {
    const h = armed();
    expect(submit(h)).toBe(true);
    expect(h.sent).toEqual(["X"]);
  });

  // 好讀關著、讀到文章中段才按 X：那一刻畫面上沒有檔頭，要從重開落地的第一頁取。
  const MIDDLE = { articleRows: ["內文第 40 行", "內文第 41 行", "內文第 42 行"] };

  test("從文章中段按 X：還是同一篇 ⇒ 照常按 X（捲回中段看不到檔頭也一樣）", () => {
    const h = armed(MIDDLE);
    expect(submit(h)).toBe(true);
    expect(h.sent).toEqual(["X"]);
    const m = armed(MIDDLE);
    m.settle(ARTICLE_FOOTER, { rows: { ...MIDDLE.articleRows } });
    expect(submit(m)).toBe(true);
    expect(m.sent).toEqual(["X"]);
  });

  test.each([
    ["檔頭在畫面上時按 X", undefined],
    ["從文章中段按 X", MIDDLE],
  ])("%s，已經換成別篇 ⇒ 不送鍵（會推到別篇），內容留在錯誤框", (_name, opts) => {
    const h = armed(opts);
    h.settle(ARTICLE_FOOTER, {
      rows: {
        0: "作者  someoneElse (路人) 看板 Test",
        1: "標題  [公告] 別篇",
        2: ARTICLE_HEAD[2],
      },
    });
    expectRefused(h, "畫面已經換成別篇文章");
  });

  test("同一人同一串的回文（只有時間不同）也算別篇", () => {
    const h = armed();
    h.settle(ARTICLE_FOOTER, {
      rows: { ...ARTICLE_HEAD, 2: "時間  Tue Sep  2 12:00:00 2026" },
    });
    expectRefused(h, "畫面已經換成別篇文章");
  });

  test("別的序列還在跑 ⇒ 不送鍵，內容留在錯誤框", () => {
    const h = armed();
    acquireWire(h.core, "agentReadInFlight", "AI 助理讀取文章中，請稍候…", 0);
    expectRefused(h, "AI 助理讀取文章中，請稍候…");
  });

  test("PTT 正在等輸入 ⇒ 不送鍵，內容留在錯誤框", () => {
    const h = armed();
    h.setPrompt(true);
    expectRefused(h, "請先完成或取消目前的輸入，再操作");
  });

  test("停在列表上 ⇒ 先看清楚游標在哪一篇，不直接按 X", () => {
    const h = armed();
    h.session._termBuf.pageState = 2;
    expect(submit(h)).toBe(true);
    expect(h.sent).toEqual(["\f"]);
  });
});

// 新留言系統一則可以多行：探路時就知道是新系統 ⇒ 送出的第一個進度就要照多行算總則數。
test("新留言系統：三行的內容一則就送完，進度從頭就寫總共 1 則", () => {
  const h = harness();
  h.session.onPreflight = () => {};
  h.session.startPreflight({});
  h.settle(MODERN_INPUT, modernInputRows());
  h.settleList([ANCHOR_ROW(101, true)], 0);
  h.settle(ARTICLE_FOOTER);
  const totals = [];
  h.session.onChange = (p) => p && totals.push(p.total);
  expect(h.session.start({ text: "第一行\n第二行\n第三行", type: "arrow" })).toBe(true);
  expect(totals.length).toBeGreaterThan(0);
  expect(new Set(totals)).toEqual(new Set([1]));
});
