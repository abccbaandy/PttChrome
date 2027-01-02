// 打字比 PTT 回應快：畫面還是上一個，搜尋鍵（/ ? a Z s）與推文鍵（X %）不可以拿舊畫面判斷，
// 要照原樣送。下面的畫面就是 upstream pttbbs 在我的最愛按 `a` 時送的（縮成 24 列）。
import { vi } from "vitest";
import { TermBuf } from "../../src/js/term_buf";
import { AnsiParser } from "../../src/js/ansi_parser";
import { TermView } from "../../src/js/term_view";
import { TypedAhead, NO_ANSWER_MS, screenBehindKeys } from "../../src/js/typed_ahead";
import { TypeAhead } from "../../src/js/list_type_ahead";
import { u2b } from "../../src/js/string_util";
import { loadBig5Tables } from "./helpers/load_big5_tables";

loadBig5Tables();

const BODY =
  "\x1b[30;47m   編號   看  板       類別   中   文   敘   述                 … 板   主      \x1b[4;7H\x1b[m1   \x1b[1;36mTest" +
  "\x1b[4;24H\x1b[0;36m測試 \x1b[m◎測試專用看板\r\n>     2   \x1b[1;36mRated\x1b[5;24H\x1b[0;36m測試 \x1b[m◎開放評分的看板\r" +
  "\x1b[24;1H\x1b[34;46m 我的最愛 \x1b[30;47m \x1b[31m(a)\x1b[30m增加看板 \x1b[31m(d)\x1b[30m刪除      \x1b[31m(h)\x1b[30m說明 \x1b[m";
const LIST =
  "\x1b[?2026h\x1b[H\x1b[2J\x1b[1;37;46m【看板列表】                     \x1b[33m批踢踢實業坊\x1b[0;1;37;46m                                  " +
  "\r\n\x1b[m[y]列出全部 [→]進入 [s]找看板 [/]搜尋 [c]新文章 [S]排序 [PgUp]上頁 [PgDn]下頁\r\n" + BODY + "\x1b[5;1H\x1b[?2026l";
const ASK =
  "\x1b[?2026h\x1b[H\x1b[2J\x1b[30;47m【 增加我的最愛 】\r\n\x1b[m請輸入欲加入的看板名稱(按空白鍵自動搜尋)：\x1b[30;47m             \r\n" +
  BODY + "\x1b[2;43H\x1b[?2026l";
const echo = (c) => `\x1b[30;47m${c}\x1b[m`;
const PAGER =
  "\x1b[H\x1b[2J 作者  e2ebob\r\n\r\n內文\x1b[24;1H\x1b[34;46m  瀏覽 第 1/2 頁 ( 50%) \x1b[1;30;47m 目前顯示: 第 01~22 行\x1b[0;47m  " +
  "\x1b[31m(y)\x1b[30m回應\x1b[31m(X%)\x1b[30m推文\x1b[31m(h)\x1b[30m說明\x1b[31m(←)\x1b[30m離開 \x1b[m";

function setup(screen, over = {}) {
  const buf = new TermBuf(80, 24);
  buf.setView({ update() {}, updateCursorPos() {}, refreshCursorVisibility() {}, blinkOn: false });
  buf.useMouseBrowsing = false;
  const parser = new AnsiParser(buf);
  const typedAhead = new TypedAhead();
  const sent = [];
  const opened = [];
  const core = {
    buf,
    typedAhead,
    openSearchModal: (kind) => opened.push(kind),
    openLongPushModal: () => opened.push("longPush"),
    ...over,
  };
  const send = (d) => {
    sent.push(d);
    typedAhead.noteSent(d);
  };
  const ctx = { lineWrap: 0, buf, bbscore: core, useEasyReadingMode: false, _convSend: send, flashListHint() {} };
  ctx._keyboard = { onKeyDown: (e) => send(e.key) };
  core.view = ctx;
  const recv = (s) => {
    typedAhead.noteRecv();
    parser.feed(u2b(s));
  };
  recv(screen);
  vi.advanceTimersByTime(300);
  return {
    core, sent, opened, recv, send,
    ime: (c) => TermView.prototype.onTextInput.call(ctx, c),
    key: (k) =>
      TermView.prototype.onKeyDown.call(ctx, {
        key: k, ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; },
      }),
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe.each(["key", "ime"])("我的最愛按 a 馬上打板名（%s）", (way) => {
  test("提問還沒回來：s 照原樣送，不開搜尋視窗", () => {
    const t = setup(LIST);
    for (const c of "aGossiping") t[way](c);
    t.recv(ASK);
    for (const c of "Gossiping") t.recv(echo(c));
    expect(t.opened).toEqual([]);
    expect(t.sent.join("")).toBe("aGossiping");
  });

  test("先到的是上一個鍵的回應（按 ↓ 之後馬上 a）：照樣不開", () => {
    const t = setup(LIST);
    t.send("\x1b[B");
    t[way]("a");
    t.recv(LIST);
    vi.advanceTimersByTime(40); // 畫好了，還沒靜止
    t[way]("s");
    expect(t.opened).toEqual([]);
    expect(t.sent).toEqual(["\x1b[B", "a", "s"]);
  });
});

describe("列表安靜時照樣開視窗", () => {
  test("沒按過別的鍵", () => {
    const t = setup(LIST);
    t.key("s");
    expect(t.opened).toEqual(["board"]);
    expect(t.sent).toEqual([]);
  });

  test("連按方向鍵之後馬上按：PTT 還沒回應也開", () => {
    const t = setup(LIST);
    for (const k of ["\x1b[B", "\x1b[B\x1b[B", "\x1b[6~", "\x1bOA", "\f"]) t.send(k);
    t.key("s");
    expect(t.opened).toEqual(["board"]);
  });

  test("按了別的鍵、列表重畫好了（畫面靜止）就開", () => {
    const t = setup(LIST);
    t.key("c");
    t.recv(LIST);
    t.key("s");
    expect(t.opened).toEqual([]);
    vi.advanceTimersByTime(100);
    t.key("x"); // 前一個 s 沒有回應，用新的一輪
    t.recv(LIST);
    vi.advanceTimersByTime(100);
    t.key("s");
    expect(t.opened).toEqual(["board"]);
  });

  test("PTT 不理的鍵（一個 byte 都不回）：過一會兒就當沒事", () => {
    const t = setup(LIST);
    t.key("x");
    vi.advanceTimersByTime(NO_ANSWER_MS);
    t.key("s");
    expect(t.opened).toEqual(["board"]);
  });
});

describe("文章裡的推文鍵", () => {
  test.each(["key", "ime"])("按 s 馬上打 XBOX：X 是板名（%s）", (way) => {
    const t = setup(PAGER);
    for (const c of "sXBOX") t[way](c);
    expect(t.opened).toEqual([]);
    expect(t.sent.join("")).toBe("sXBOX");
  });

  test("安靜時按 X 照樣開長推文", () => {
    const t = setup(PAGER);
    t.key("X");
    expect(t.opened).toEqual(["longPush"]);
  });
});

describe("screenBehindKeys：誰在用線路", () => {
  const busy = (over) => {
    const t = setup(LIST, over);
    t.send("a");
    return t.core;
  };

  test("好讀接管中：線路上是自己的補頁、翻頁，不算", () => {
    expect(screenBehindKeys(busy({ activeListSession: () => ({ _renderMode: "buffer" }) }))).toBe(false);
    const core = busy();
    core.view.useEasyReadingMode = true;
    core.buf.startedEasyReading = true;
    expect(screenBehindKeys(core)).toBe(false);
    core.buf.easyReadingFunctionMode = true;
    expect(screenBehindKeys(core)).toBe(true);
  });

  test("列表在等游標對好、正在收使用者接著按的鍵：算", () => {
    const list = { _renderMode: "frozen", _typeAhead: new TypeAhead() };
    const core = { ...setup(LIST).core, activeListSession: () => list };
    expect(screenBehindKeys(core)).toBe(false);
    list._typeAhead.open();
    expect(screenBehindKeys(core)).toBe(true);
    list._renderMode = "buffer"; // 沒收尾的不可以讓搜尋鍵一直打不開
    expect(screenBehindKeys(core)).toBe(false);
  });

  test("使用者的鍵還在佇列裡排隊：算", () => {
    const { core } = setup(LIST);
    expect(screenBehindKeys({ ...core, commandQueue: { idle: true } })).toBe(false);
    expect(screenBehindKeys({ ...core, commandQueue: { idle: false } })).toBe(true);
  });

  test("還沒建好的 core：不攔也不丟錯", () => {
    expect(screenBehindKeys(null)).toBe(false);
    expect(screenBehindKeys({})).toBe(false);
  });
});
