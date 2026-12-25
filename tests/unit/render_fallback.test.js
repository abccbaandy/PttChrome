// @unit-env browser
// 這一幀畫不出來時退一級重畫（src/js/render_fallback.js、docs/feature-isolation.md）：真的
// TermView／TermBuf／ScreenController／好讀／列表好讀接在一起。
//
// 症狀：畫面加工遇到沒想到的內容丟例外 ⇒ 畫面停在上一頁，之後每一幀照樣丟。
// 退級的順序、不多送鍵、重入這些邏輯在 core_isolation.test.js（node）；這裡鎖 DOM 上看得到什麼：
//   1. 標註丟例外 ⇒ 同一幀就看得到那一頁的字（24 列、內容逐列相同），之後照常更新、沒變的列不動。
//   2. 畫到一半才丟 ⇒ 一樣換成完整的一頁。
//   3. 好讀／列表好讀的加工壞了 ⇒ 回原生 24 列（一般畫法），不是素色。
//   4. 重新連線（App.onConnect）或換到別的畫面 ⇒ 恢復一般畫法。
//   5. 唯讀頁（存檔的文章）、畫到一半的素色、配不成對的全形字。
import listCassette from "../e2e/cassettes/cchat-list.json";
import articleCassette from "../e2e/cassettes/test-xmen.json";
import { App } from "../../src/js/pttchrome";
import { TermView } from "../../src/js/term_view";
import { TermBuf } from "../../src/js/term_buf";
import { AnsiParser } from "../../src/js/ansi_parser";
import { EasyReading } from "../../src/js/easy_reading";
import { ListSession } from "../../src/js/list_session";
import { BoardListSession } from "../../src/js/board_list_session";
import { CommandQueue } from "../../src/js/command_queue";
import { setListenerErrorPolicy } from "../../src/js/event";
import { buildPlainRow } from "../../src/render/plain_row";
import { loadBig5Tables, decodeRecv } from "./helpers/load_big5_tables";

loadBig5Tables();

const boom = () => {
  throw new Error("boom");
};
// 標註層把黑名單轉成快取鍵時就會碰到它 ⇒ 每一種一般畫法都丟。
const badKeyword = { toString: boom };

let prev;
let h;
beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "error").mockImplementation(() => {});
  document.body.innerHTML = '<div id="BBSWindow"><input id="t"></div>';
  h = setup();
});
afterEach(() => {
  if (prev) setListenerErrorPolicy(prev);
  prev = null;
  h.view.componentScreen.destroy?.();
  h.core.timerEverySec?.cancel();
  document.body.innerHTML = "";
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function setup() {
  const buf = new TermBuf(80, 24);
  const view = new TermView();
  view.chh = 20;
  view.chw = 10;
  const sent = [];
  const conn = { isConnected: true, send: (b) => sent.push(b), convSend: (b) => sent.push(b) };
  const core = Object.assign(Object.create(App.prototype), {
    view,
    buf,
    conn,
    connectState: 1,
    commandQueue: new CommandQueue({ send: (b) => sent.push(b) }),
    connectedUrl: { easyReadingSupported: true },
    autoLogin: { start() {} },
    updateTabIcon() {},
  });
  view.setBuf(buf);
  view.setCore(core);
  view.setConn(conn);
  buf.setView(view);
  core.easyReading = new EasyReading(core, view, buf);
  core.listSession = new ListSession(core, view, buf, core.commandQueue);
  core.boardListSession = new BoardListSession(core, view, buf, core.commandQueue);
  const parser = new AnsiParser(buf);
  const feed = (cassette) => parser.feed(decodeRecv(cassette.steps[0].recv));
  return { buf, view, core, sent, parser, feed };
}

const production = () => {
  prev = setListenerErrorPolicy({ strict: false, onError: (info) => h.core._onFeatureError(info) });
};
const rows = () => [...document.querySelectorAll('#mainContainer [type="bbsrow"]')];
const texts = () => rows().map((r) => r.textContent.trimEnd());
const screenTexts = () =>
  Array.from({ length: 24 }, (_, r) => h.buf.getRowText(r, 0, 80).trimEnd());
const hint = () => document.querySelector(".ListHint")?.textContent;
const openArticle = () => {
  h.feed(articleCassette);
  h.buf.notify();
  h.core.easyReading.enterEasyReading();
};
const repaint = () => {
  h.buf.changed = true;
  h.buf.lineChangeds.fill(true);
  h.buf.notify();
};

test("標註丟例外 ⇒ 同一幀看得到那一頁的字；之後照常更新；重新連線恢復", () => {
  production();
  h.feed(articleCassette);
  h.buf.notify();
  h.view.titleBlacklist = [badKeyword];
  h.feed(listCassette);
  h.buf.notify();
  expect(h.view._plainRender).toBe(true);
  expect(h.buf.changed).toBe(false);
  expect(h.buf.posChanged).toBe(false);
  expect(texts()).toEqual(screenTexts());
  expect(texts().join("")).toContain("C_Chat");
  expect(rows().map((r) => r.getAttribute("srow"))).toEqual(rows().map((_, i) => String(i)));
  expect(hint()).toContain("別的畫面");

  const before = rows();
  h.parser.feed("\x1b[6;1H\x1b[mPLAIN-UPDATE");
  h.buf.notify();
  expect(texts()).toEqual(screenTexts());
  expect(rows()[5].textContent).toContain("PLAIN-UPDATE");
  expect(rows()[10]).toBe(before[10]); // 沒變的列不動（選取不會被清掉）

  h.view.titleBlacklist = null;
  h.core.onConnect();
  h.feed(articleCassette);
  h.feed(listCassette);
  h.buf.notify();
  expect(h.view._plainRender).toBe(false);
  expect(document.querySelectorAll("#mainContainer [data-list-author]").length).toBeGreaterThan(0);
});

test("畫到一半才丟 ⇒ 換成完整的一頁素色，不留半張舊畫面", () => {
  production();
  h.feed(articleCassette);
  h.buf.notify();
  const screen = h.view.componentScreen;
  screen._patchRows = () => {
    screen.container.firstChild.remove();
    boom();
  };
  h.feed(listCassette);
  h.buf.notify();
  expect(texts()).toEqual(screenTexts());
  delete screen._patchRows;
  h.core.onConnect();
  repaint();
  expect(h.view._plainRender).toBe(false);
  expect(texts()).toEqual(screenTexts());
});

test("好讀的加工壞了 ⇒ 同一幀回原生 24 列（一般畫法）；之後的幀照常更新；重新連線恢復好讀", () => {
  production();
  openArticle();
  expect(h.view.useEasyReadingMode).toBe(true);
  expect(h.buf.pageLines.length).toBeGreaterThan(0);
  h.sent.length = 0;
  h.view._pageRenderOverrides = boom;
  repaint();
  expect(h.view.useEasyReadingMode).toBe(false);
  expect(h.view._plainRender).toBe(false);
  expect(rows()).toHaveLength(24);
  expect(texts()[23]).toBe(screenTexts()[23]);
  expect(h.view.lastRowDiv.style.display).toBe("");
  expect(h.sent).toEqual(["\x0c"]);
  expect(hint()).toContain("先暫停到重新連線");
  h.parser.feed("\x1b[6;1H\x1b[mNATIVE-UPDATE");
  h.buf.notify();
  expect(texts()[5]).toContain("NATIVE-UPDATE");

  delete h.view._pageRenderOverrides;
  h.core.onConnect();
  openArticle();
  expect(h.view.useEasyReadingMode).toBe(true);
});

test("列表好讀的加工壞了 ⇒ 同一幀回原生 24 列（一般畫法）", () => {
  production();
  h.feed(listCassette);
  h.buf.notify();
  vi.advanceTimersByTime(60); // settle ⇒ 接手
  expect(h.core.listSession.state).toBe("active");
  expect(document.querySelector("#mainContainer .listBodyView")).not.toBeNull();
  h.view.buildListWindowLines = boom;
  repaint();
  expect(h.core.listSession.state).toBe("idle");
  expect(h.view._plainRender).toBe(false);
  expect(document.querySelector("#mainContainer .listBodyView")).toBeNull();
  expect(rows()).toHaveLength(24);
  expect(texts()[23]).toBe(screenTexts()[23]);
});

test("dev／測試（strict）：照樣丟出", () => {
  h.view.titleBlacklist = [badKeyword];
  h.feed(listCassette);
  expect(() => h.buf.notify()).toThrow("boom");
  expect(h.view._plainRender).toBe(false);
  h.view.titleBlacklist = null;
});

test("素色的那篇文章：同一篇再靜止不重試；離開後一般畫法自己回來", () => {
  production();
  h.view.titleBlacklist = [badKeyword];
  h.feed(articleCassette);
  h.buf.notify();
  expect(h.view._plainRender).toBe(true);
  h.view.titleBlacklist = null;
  vi.advanceTimersByTime(60);
  h.feed(articleCassette);
  h.buf.notify();
  vi.advanceTimersByTime(60);
  expect(h.view._plainRender).toBe(true);

  h.feed(listCassette);
  h.buf.notify();
  expect(texts()).toEqual(screenTexts()); // 靜止之前先看得到字
  vi.advanceTimersByTime(60);
  expect(h.view._plainRender).toBe(false);
  expect(h.core.listSession.state).toBe("active");
  expect(document.querySelectorAll("#mainContainer [data-list-author]").length).toBeGreaterThan(0);
});

test("唯讀頁（存檔的文章）畫不出來 ⇒ 素色畫存檔的每一列，不是空白的活畫面", () => {
  h.feed(articleCassette);
  h.buf.notify();
  const saved = [...h.buf.lines, ...h.buf.lines];
  const expected = [...screenTexts(), ...screenTexts()];
  const other = setup();
  h.view.componentScreen.destroy?.();
  h = other;
  production();
  h.view._renderScreenLines = boom;
  h.view.showStaticArticle(saved);
  expect(texts()).toEqual(expected);
});

test("素色第一次也畫到一半才丟 ⇒ 下一幀換成完整的一頁", () => {
  production();
  h.feed(listCassette);
  h.buf.notify();
  vi.advanceTimersByTime(60);
  expect(document.querySelector("#mainContainer .listBodyView")).not.toBeNull();
  h.view.titleBlacklist = [badKeyword];
  const cell = h.buf.lines[3][0];
  cell.getFg = boom;
  repaint();
  delete cell.getFg;
  repaint();
  expect(h.view._plainRender).toBe(true);
  expect(document.querySelector("#mainContainer .listBodyView")).toBeNull();
  expect(texts()).toEqual(screenTexts());
});

test("素色的配對看格子本身：旗標沒算到照樣是中文；右半被蓋掉的全形字不吃掉下一格", () => {
  const line = h.buf.lines[3];
  line[0].ch = "\xa4";
  line[1].ch = "\xa4"; // 「中」，isLeadByte 還沒算
  line[2].ch = "\uac00"; // UTF-8 線路的全形 Unicode 格，右半已經被 a 蓋掉
  line[2].isLeadByte = true;
  line[3].ch = "a";
  expect(buildPlainRow(line, 3, 20).textContent.trimEnd()).toBe("中\uac00a");
});
