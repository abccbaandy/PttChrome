// 水球從畫面上那一列讀（message_inbox.js#_noteRow）：同一個人連丟、上一則還在底列時，pfterm 只送有變的
// 格子（pfterm.c#doupdate），位元組裡沒有完整的一則。真的 TermBuf／AnsiParser 吃 PTT 會送的位元組。
// 順序照 chat.c#chat_on_msg_deliver：outmsg → bell()（term.c：先 refresh、再響鈴）。
import { TermBuf } from "../../src/js/term_buf";
import { AnsiParser } from "../../src/js/ansi_parser";
import { MessageInbox, mergeRowMessages } from "../../src/js/message_inbox";
import { u2b } from "../../src/js/string_util";
import { loadBig5Tables } from "./helpers/load_big5_tables";

loadBig5Tables();

const BEL = "\x07";
const full = (from, text) =>
  u2b(`\x1b[24;1H\x1b[1;33;46m★${from}\x1b[0;1;37;45m ${text} \x1b[m\x1b[K`);
// 只重畫從第 col 欄起的幾格（欄從 1 起算），最後游標停在 end。
const part = (col, text, end) => u2b(`\x1b[24;${col}H\x1b[1;37;45m${text}\x1b[m`) + (end ? `\x1b[24;${end}H` : "");

function session() {
  const buf = new TermBuf(80, 24);
  buf.setView({ update() {}, updateCursorPos() {}, refreshCursorVisibility() {}, blinkOn: false });
  buf.useMouseBrowsing = false;
  const parser = new AnsiParser(buf);
  const notified = [];
  const core = { buf, notifyMessages: (list) => notified.push(...list.map((m) => m.text)) };
  const inbox = new MessageInbox(core);
  const feed = (bytes) => {
    parser.feed(bytes);
    inbox.noteData(bytes);
  };
  const settle = () => {
    buf.notify();
    clearTimeout(buf.timerUpdate);
    clearTimeout(buf._settleTimer);
    buf._settleTimer = null;
    buf.dispatchEvent(new CustomEvent("screenSettled"));
  };
  const got = () => inbox.state.items.map((i) => (i.from ? i.from + ":" : "") + i.text).reverse();
  return { inbox, feed, settle, got, notified };
}

// "★e2ebob wb1 "：★ 佔 1-2、e2ebob 3-8、空白 9、wb1 10-12、空白 13 ⇒ 游標停第 14 欄。
// 有變的那幾格剛好長得像廣播（BROADCAST_SCAN_RE）。
test("同一個人連丟兩則，第二則只送有變的字 ⇒ 收到整則，不是「2」", () => {
  const s = session();
  s.feed(full("e2ebob", "wb1") + BEL);
  s.feed(part(12, "2", 14) + BEL);
  s.settle();
  expect(s.got()).toEqual(["e2ebob:wb1", "e2ebob:wb2"]);
  expect(s.notified).toEqual(["wb1", "wb2"]);
});

test("中文也一樣；三則擠在同一包，每一則都收到", () => {
  const s = session();
  s.feed(full("bob", "在嗎") + BEL + part(9, "哪", 12) + BEL + part(7, "你", 12) + BEL);
  s.settle();
  expect(s.got()).toEqual(["bob:在嗎", "bob:在哪", "bob:你哪"]);
  expect(s.notified).toEqual(["在嗎", "在哪", "你哪"]);
});

test("有變的那幾格切成兩包、中間畫面停過 ⇒ 只收畫完的那一則", () => {
  const s = session();
  s.feed(full("bob", "abcdef") + BEL);
  s.feed("\x1b[24;7H\x1b[1;37;45mxy");
  s.settle();
  s.feed("z\x1b[m\x1b[24;14H" + BEL);
  s.settle();
  expect(s.got()).toEqual(["bob:abcdef", "bob:xyzdef"]);
});

test("新的比較短：尾巴清掉之後才算一則", () => {
  const s = session();
  s.feed(full("bob", "abcdef") + BEL);
  s.feed("\x1b[24;9H\x1b[1;37;45m \x1b[m\x1b[K" + BEL);
  expect(s.got()).toEqual(["bob:abcdef", "bob:ab"]);
});

test("換一個人丟：名字不同、字相同（名字那幾格才有送）也是新的一則", () => {
  const s = session();
  s.feed(full("bob", "hi") + BEL);
  s.feed("\x1b[24;3H\x1b[1;33;46mann\x1b[m\x1b[24;10H" + BEL);
  expect(s.got()).toEqual(["bob:hi", "ann:hi"]);
});

test("沒有響鈴的伺服器：畫面停下時讀", () => {
  const s = session();
  s.feed(full("bob", "wb1"));
  s.feed(part(9, "2", 11));
  expect(s.got()).toEqual(["bob:wb1"]);
  s.settle();
  expect(s.got()).toEqual(["bob:wb1", "bob:wb2"]);
  expect(s.notified).toEqual(["wb1", "wb2"]);
});

test("^L 重畫、畫面停好幾次、按錯鍵的響鈴 ⇒ 不重複收、不重複通知", () => {
  const s = session();
  s.feed(full("bob", "wb1") + BEL);
  s.settle();
  s.feed(BEL);
  s.settle();
  expect(s.notified).toEqual(["wb1"]);
  s.feed("\x1b[H\x1b[2J" + full("bob", "wb1"));
  s.settle();
  expect(s.got()).toEqual(["bob:wb1"]);
});

test("同一個字過了很久、換過別的字再丟一次，照收；兩包之間的順序不亂", () => {
  const s = session();
  s.feed(full("bob", "wb1"));
  s.feed(BEL + full("ann", "yo") + BEL + part(7, "no", 10) + BEL);
  expect(s.got()).toEqual(["bob:wb1", "ann:yo", "ann:no"]);
});

test("水球之後的系統廣播整則重畫 ⇒ 照收成廣播", () => {
  const s = session();
  s.feed(full("bob", "wb1") + BEL);
  s.feed(u2b("\x1b[24;01H\x1b[1;37;45m系統將於十分鐘後維護\x1b[m") + BEL);
  expect(s.got()).toEqual(["bob:wb1", "系統將於十分鐘後維護"]);
});

test("使用者按清空之後，還留在底列的那一則不會再收一次", () => {
  const s = session();
  s.feed(full("bob", "wb1") + BEL);
  s.inbox.clearByUser();
  s.settle();
  expect(s.got()).toEqual([]);
});

test("mergeRowMessages：照收到的順序、同一則只留一次", () => {
  const w = (text) => ({ kind: "waterball", from: "a", text });
  const cast = { kind: "broadcast", from: "", text: "x", col: 1 };
  expect(mergeRowMessages([w("2")], [w("1"), w("2")])).toEqual([w("1"), w("2")]);
  expect(mergeRowMessages([w("1"), w("2")], [w("1"), cast])).toEqual([w("1"), cast, w("2")]);
  expect(mergeRowMessages([w("1"), w("2"), w("3")], [w("2")])).toEqual([w("1"), w("2"), w("3")]);
});
