// 文章已從看板刪掉、但收在文摘裡時，#<AID>⏎ 會直接打開文摘裡那一篇（read.c#select_by_aid →
// bbs.c#enter_digest_at 先塞一個 Enter），不是停在列表上 ⇒ 不可以說「找不到文章」，也不必再送 ⏎。
import { CommandQueue } from "../../src/js/command_queue";
import { AidNavigation, aidSearchLanded, STEP_PROBE_AFTER_MS } from "../../src/js/aid_navigation";
import { TermBuf } from "../../src/js/term_buf";
import { AnsiParser } from "../../src/js/ansi_parser";
import { classifyListScreen } from "../../src/js/list_session";
import { pushGateFacts, shouldInterceptPushKey } from "../../src/js/long_push_gate";
import { aidToFn, fnToAid } from "../../src/js/aid_codec";
import { loadBig5Tables } from "./helpers/load_big5_tables";
import digestAidFx from "./fixtures/ptt_src_screens/digest_aid.json";

loadBig5Tables();

// "g-aid" 幀＝看板 # 找不到、轉去文摘開文（看板上已刪的那篇走同一段 enter_digest_at）。
function bufAt(name) {
  const buf = new TermBuf(80, 24);
  buf.setView({ update() {}, updateCursorPos() {}, refreshCursorVisibility() {}, blinkOn: false });
  buf.useMouseBrowsing = false;
  const parser = new AnsiParser(buf);
  for (const f of digestAidFx.frames) {
    parser.feed(f.bytes);
    buf.notify();
    if (f.name === name) break;
  }
  clearTimeout(buf.timerUpdate);
  if (buf._settleTimer) clearTimeout(buf._settleTimer);
  return buf;
}

function factsOf(buf) {
  const rowTexts = Array.from({ length: 24 }, (_, y) => buf.getRowText(y, 0, 80));
  const base = {
    rowTexts,
    rows: 24,
    curX: buf.cur_x,
    curY: buf.cur_y,
    row0Reversed: buf.isUnicolor(0, 0, 29),
    row2Reversed: buf.isUnicolor(2, 0, 70),
  };
  return { cursorRowNum: null, ...base, ...classifyListScreen(base) };
}

function harness() {
  const sent = [];
  const hints = [];
  const queue = new CommandQueue({ send: (d) => sent.push(d) });
  const rowTexts = new Array(24).fill("");
  rowTexts[0] = "【主功能表】";
  const termBuf = { startedEasyReading: false, rows: 24, cols: 80, pageState: 1, pagerFromEssence: false, getRowText: (r) => rowTexts[r] };
  const view = {
    flashListHint: (m) => hints.push(m),
    chh: 20,
    showBackButton() {},
    hideBackButton() {},
    currentLineIndex: () => 0,
  };
  const restores = [];
  const core = {
    easyReading: { _enterFunctionMode() {}, ensureEnabledOnArticle: () => true, requestScrollRestore: (n) => restores.push(n) },
    listSession: { state: "idle", currentAnchor: () => null, beginExternalNavigation() {} },
  };
  const nav = new AidNavigation(core, view, termBuf, queue);
  return { nav, queue, sent, hints, termBuf, restores };
}

const LIST = (board = "gossip") => ({
  kind: "clean-list", boardName: board, cursorRowNum: null, rows: 24, rowTexts: new Array(24).fill(""), curX: 0, curY: 0,
});
const FAILED = /找不到|失敗|已停在/;

describe("看板上已刪、文摘裡有", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  test("深連結：文章開出來就算成功，不再送 ⏎；標成精華區文章", () => {
    const landed = factsOf(bufAt("g-aid"));
    expect(landed.kind).toBe("article");
    expect(landed.rowTexts[1]).toMatch(/第二篇文摘/);

    const h = harness();
    h.nav.startExternal("1giJk-0-", "Gossip");
    h.queue.onSettle({}, LIST());
    expect(h.sent.at(-1)).toBe("#1giJk-0-\r\f");
    h.queue.onSettle({}, landed);
    expect(h.nav.active).toBe(false);
    expect(h.sent.at(-1)).toBe("#1giJk-0-\r\f");
    expect(h.hints.filter((m) => FAILED.test(m))).toEqual([]);
    expect(h.hints.at(-1)).toContain("文摘");
    expect(h.termBuf.pagerFromEssence).toBe(true);
    vi.advanceTimersByTime(STEP_PROBE_AFTER_MS * 5);
    expect(h.sent.at(-1)).toBe("#1giJk-0-\r\f"); // 沒有懸著的探路
  });

  test("標成精華區之後：不當看板文章、X 不接長推文；回到列表標記就清掉", () => {
    const buf = bufAt("g-aid");
    buf.pagerFromEssence = true;
    expect(buf.pagerContext()).toBe("essence");
    const prefs = { enableLongPush: true, pushKeyOpensLongPush: true };
    expect(shouldInterceptPushKey({ key: "X", prefs, ...pushGateFacts({ buf }) })).toBe(false);
    expect(bufAt("g-plain").pagerFromEssence).toBe(false);
  });

  test("← 返回：原文只剩文摘那份 ⇒ 照樣回到原文與原本那一列，不說已被刪除", () => {
    const h = harness();
    h.nav._history.beginJump({ kind: "aid", board: "Gossip", aid: "1giJk-0-", lineIndex: 7, label: "#1giJk-0-" }, { board: "Test", aid: "1gIeu-3A" });
    h.nav._history.commitJump(null);
    h.nav.back();
    h.queue.onSettle({}, LIST());
    expect(h.sent.at(-1)).toBe("#1giJk-0-\r\f");
    h.queue.onSettle({}, factsOf(bufAt("g-aid")));
    expect(h.nav.active).toBe(false);
    expect(h.hints.filter((m) => FAILED.test(m))).toEqual([]);
    expect(h.termBuf.pagerFromEssence).toBe(true);
    expect(h.restores).toEqual([7]);
    expect(h.nav._history.landed()).toMatchObject({ board: "Gossip", aid: "1giJk-0-" });
  });

  // 整篇在一屏內時看得到系統寫的網址列 ⇒ 可以驗身分。
  const withUrl = (aid, percent) => {
    const f = factsOf(bufAt("g-aid"));
    const rowTexts = f.rowTexts.slice();
    rowTexts[10] = "※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 1.2.3.4 (臺灣)";
    rowTexts[11] = "※ 文章網址: https://www.ptt.cc/bbs/Gossip/" + aidToFn(aid) + ".html";
    rowTexts[23] = "  瀏覽 第 1/" + (percent === 100 ? 1 : 2) + " 頁 (" + percent + "%)  目前顯示: 第 01~23 行  (h)說明 (←)離開 ";
    return { ...f, rowTexts };
  };
  const run = (facts) => {
    const h = harness();
    h.nav.startExternal("1giJk-0-", "Gossip");
    h.queue.onSettle({}, LIST());
    h.queue.onSettle({}, facts);
    return h;
  };
  const OTHER = fnToAid("M.1760000000.A.123");

  test("整篇看得到：網址是要求的那篇 ⇒ 成功；是別篇 ⇒ 明講開錯", () => {
    expect(run(withUrl("1giJk-0-", 100)).hints.at(-1)).toContain("文摘");
    const wrong = run(withUrl(OTHER, 100));
    expect(wrong.nav.active).toBe(false);
    expect(wrong.hints.at(-1)).toContain("不是 #1giJk-0-");
  });

  test("還有下一頁：看到的網址可能是內文貼的 ⇒ 不拿來否定", () => {
    expect(run(withUrl(OTHER, 45)).hints.at(-1)).toContain("文摘");
  });

  test("文摘選單本身不算落地", () => {
    const menu = factsOf(bufAt("g-back"));
    expect(aidSearchLanded(menu)).toBe(false);
    expect(run(menu).nav.active).toBe(true);
  });
});
