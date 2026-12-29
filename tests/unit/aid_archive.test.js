// 封存的舊文章（upstream bcc7336）：#<AID>⏎ 在看板上找不到時，PTT 直接開那一年的封存列表、游標停在那篇
// （read.c#select_by_aid → bbs.c#enter_archive_at），還要再 ⏎。封存列表沒有綁 s，板名打進去會變成那裡的
// 按鍵（d 刪除、X 推文…）；用 #AID 開的封存文章裡按 s 又會落回原本的板 ⇒ 從封存文章換板一律用 ← 退。
import { CommandQueue } from "../../src/js/command_queue";
import { AidNavigation, aidLandedOnBoard, aidSearchLanded } from "../../src/js/aid_navigation";
import { TermBuf } from "../../src/js/term_buf";
import { AnsiParser } from "../../src/js/ansi_parser";
import { ListSession } from "../../src/js/list_session";
import { pushGateFacts, shouldInterceptPushKey } from "../../src/js/long_push_gate";
import { loadBig5Tables } from "./helpers/load_big5_tables";
import fx from "./fixtures/ptt_src_screens/archive_aid.json";

loadBig5Tables();

const AID = "1bnjpQ1A";
const LEFT = "\x1b[D";

function bufAt(name) {
  const buf = new TermBuf(80, 24);
  buf.setView({ update() {}, updateCursorPos() {}, refreshCursorVisibility() {}, blinkOn: false });
  buf.useMouseBrowsing = false;
  const parser = new AnsiParser(buf);
  for (const f of fx.frames) {
    parser.feed(f.bytes);
    buf.notify();
    if (f.name === name) break;
  }
  clearTimeout(buf.timerUpdate);
  if (buf._settleTimer) clearTimeout(buf._settleTimer);
  return buf;
}

const factsOf = (buf) => ListSession.prototype._collectFacts.call({ _termBuf: buf }, null);

function harness(termBuf) {
  const sent = [];
  const hints = [];
  const queue = new CommandQueue({ send: (d) => sent.push(d) });
  const view = {
    flashListHint: (m) => hints.push(m),
    chh: 20,
    showBackButton() {},
    hideBackButton() {},
    currentLineIndex: () => 0,
    _articleBoard: "Old",
    _articleAuthor: "tester",
    _articleTitle: "Re: [問題] 封存的第一篇",
  };
  const core = {
    easyReading: { _enterFunctionMode() {}, ensureEnabledOnArticle: () => true, requestScrollRestore() {} },
    listSession: { state: "idle", currentAnchor: () => null, beginExternalNavigation() {} },
  };
  const nav = new AidNavigation(core, view, termBuf, queue);
  return { nav, queue, sent, hints };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

test("從封存列表開的文章認得出來；資訊框蓋住時沿用，回到看板列表就清掉", () => {
  for (const name of ["article", "info", "hit-article"]) expect(bufAt(name).pagerContext()).toBe("archive");
  for (const name of ["list-back", "switched"]) expect(bufAt(name).pagerFromArchive).toBe(false);
  const prefs = { enableLongPush: true, pushKeyOpensLongPush: true };
  expect(shouldInterceptPushKey({ key: "X", prefs, ...pushGateFacts({ buf: bufAt("article") }) })).toBe(true);
});

test("連到封存的文章：停在封存列表的那一篇算找到，再 ⏎ 打開", () => {
  const menu = { rows: 24, cols: 80, pageState: 1, getRowText: (r) => (r === 0 ? "【主功能表】" : "") };
  const h = harness(menu);
  h.nav.startExternal(AID, "Old");
  h.queue.onSettle({}, factsOf(bufAt("list")));
  expect(h.sent.at(-1)).toBe("#" + AID + "\r\f");
  const hit = factsOf(bufAt("hit"));
  expect(aidSearchLanded(hit)).toBe(true);
  h.queue.onSettle({}, hit);
  expect(h.sent.at(-1)).toMatch(/^\r/);
  h.queue.onSettle({}, factsOf(bufAt("hit-article")));
  expect(h.nav.active).toBe(false);
  expect(h.hints.filter((m) => /找不到|失敗/.test(m))).toEqual([]);
});

test("人在封存文章，跳去別的板：先用 ← 退，一個 s 都不送", () => {
  const h = harness(bufAt("article"));
  h.nav.startExternal("1gIeu-3A", "Test");
  expect(h.sent).toEqual([LEFT + "\f"]);
  h.queue.onSettle({}, factsOf(bufAt("posts-back")));
  h.queue.onSettle({}, factsOf(bufAt("list-back")));
  expect(h.sent).toEqual([LEFT + "\f", LEFT + "\f", LEFT + "\f"]);
});

test("點文章裡的連結：按 Q 記下這一篇之後，框也用 ← 收，不把 s<板> 送進封存列表", () => {
  const h = harness(bufAt("article"));
  h.nav.start("1gIeu-3A", "Test", { inPager: true });
  expect(h.sent).toEqual(["Q"]);
  h.queue.onSettle({}, factsOf(bufAt("info")));
  expect(h.sent.slice(1)).toEqual([LEFT + "\f"]);
});

test("重新整理：# 落在同一個封存列表就是找到了；別的子列表照舊不算", () => {
  const hit = factsOf(bufAt("hit-again"));
  expect(aidLandedOnBoard(hit, "old")).toBe(true);
  expect(aidLandedOnBoard(hit, "test")).toBe(false);
  const rowTexts = hit.rowTexts.slice();
  rowTexts[23] = rowTexts[23].replace("封存文章", "系列文章");
  expect(aidLandedOnBoard({ ...hit, rowTexts }, "old")).toBe(false);
});
