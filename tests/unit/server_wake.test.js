// 防閒置（telnet TIMING-MARK）之後 PTT 會卡到下一個按鍵，水球不跳出來 ⇒ 跟著送一個沒有作用的鍵（src/js/server_wake.js）。
// 這裡守「哪些畫面送、送什麼、哪些一律不送」；水球真的收得到由測試站的 resize_article.spec.js 守。
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { TermBuf } from "../../src/js/term_buf";
import { AnsiParser } from "../../src/js/ansi_parser";
import { App } from "../../src/js/pttchrome";
import { MessageInbox } from "../../src/js/message_inbox";
import { KEY_REDRAW, wakeKey } from "../../src/js/server_wake";
import { KEY_ABSORB } from "../../src/js/waterball_row";
import { holdWireWhile } from "../../src/js/wire_lease";
import { u2b } from "../../src/js/string_util";
import { loadBig5Tables } from "./helpers/load_big5_tables";

loadBig5Tables();

const DIR = resolve(__dirname, "fixtures/ptt_src_screens");
const fixture = (name) => JSON.parse(readFileSync(resolve(DIR, name + ".json"), "utf8"));

function settle(buf) {
  buf.notify();
  clearTimeout(buf.timerUpdate);
  clearTimeout(buf._settleTimer);
  buf._settleTimer = null;
}

// 逐幀重放，每一幀交給 each(buf, 幀名)。
function play(fx, each) {
  const buf = new TermBuf(fx.cols, fx.rows);
  buf.setView({ update() {}, updateCursorPos() {}, refreshCursorVisibility() {}, blinkOn: false });
  buf.useMouseBrowsing = false;
  const p = new AnsiParser(buf);
  const feed = (bytes) => {
    p.feed(bytes);
    settle(buf);
  };
  for (const f of fx.frames) {
    feed(f.bytes);
    if (each(buf, f.name, feed) === false) break;
  }
  return buf;
}

function appAt(name, frame, extra) {
  let found = false;
  const buf = play(fixture(name), (_, n, feed) => {
    if (n !== frame) return true;
    found = true;
    if (extra) feed(extra);
    return false;
  });
  if (!found) throw new Error(`${name} 沒有 ${frame} 這一幀`);
  const sent = [];
  const conn = {
    isConnected: true,
    lastSendAt: 1,
    lastRecvAt: 1,
    unansweredSince: null,
    send(d) {
      sent.push(d);
      this.lastSendAt++;
    },
    sendTimingMark() {
      sent.push("TM");
      this.lastSendAt++;
    },
  };
  const app = Object.assign(Object.create(App.prototype), {
    buf,
    conn,
    connectState: 1,
    antiIdleTime: 0,
    commandQueue: { idle: true },
  });
  return { app, conn, sent };
}

const ALERT = "\x1b[24;1H\x1b[1;33;46m" + u2b("★carol") + "\x1b[0;1;37;45m " + u2b("在嗎") + " \x1b[m\x1b[K";

describe("送防閒置時跟著送什麼", () => {
  test.each([
    ["主功能表", "class_list", "menu"],
    ["我的最愛", "board_list", "fav"],
    ["文章列表", "article_list", "list"],
    ["信件列表", "mail_list", "mail"],
    ["精華區", "essence", "menu"],
    ["文章", "article", "article"],
    ["文章的官方實況", "live_long", "live-2"],
  ])("REGRESSION %s ⇒ 沒有作用的 F12", (_, fx, frame) => {
    const { app, sent } = appAt(fx, frame);
    app._sendLineProbe(30000);
    expect(sent).toEqual(["TM", KEY_ABSORB]);
  });

  test("底列是水球 ⇒ ^L（F12 會替使用者把它按掉）", () => {
    const { app, sent } = appAt("article_list", "list", ALERT);
    app._sendLineProbe(30000);
    expect(sent).toEqual(["TM", KEY_REDRAW]);
  });
});

// 送了會出事的畫面：說明選單任何沒綁的鍵都離開、單鍵提問會被當成答案、「按任意鍵」會被按掉、編輯器與輸入欄是使用者正在打的字。
// 掃所有場景，凡是會送的畫面，底列都要是列表／選單／文章／實況的。
test("每一個錄到的畫面：只有列表、選單、文章、實況會送", () => {
  const SAFE = /^\s*(瀏覽 第|實況中|主選單|[^\s()]+(列表|文章|看板|選單|最愛|留言|往返|文摘) +\()/;
  const bad = [];
  let fed = 0;
  for (const f of readdirSync(DIR).filter((n) => n.endsWith(".json")))
    play(fixture(f.slice(0, -5)), (buf, name) => {
      const key = wakeKey({ buf, conn: { unansweredSince: null }, commandQueue: { idle: true } });
      const last = buf.getRowText(buf.rows - 1, 0, buf.cols);
      if (key) ++fed;
      if (key === KEY_ABSORB && !SAFE.test(last)) bad.push([f, name, last.trim()]);
    });
  expect(bad).toEqual([]);
  expect(fed).toBeGreaterThan(50);
});

test.each([
  ["列表的說明選單", "article_help", "help"],
  ["搜尋提示", "search_prompts", "title"],
])("%s ⇒ 不送", (_, fx, frame) => {
  const { app, sent } = appAt(fx, frame);
  app._sendLineProbe(30000);
  expect(sent).toEqual(["TM"]);
});

test("正在替使用者送一串鍵、指令還沒跑完 ⇒ 不插進去", () => {
  const a = appAt("article_list", "list");
  a.app.commandQueue.idle = false;
  a.app._sendLineProbe(30000);
  expect(a.sent).toEqual(["TM"]);
  const b = appAt("article_list", "list");
  holdWireWhile(b.app, "aidNavigation", () => "跳文中");
  b.app._sendLineProbe(30000);
  expect(b.sent).toEqual(["TM"]);
});

describe("使用者的鍵還沒有回應（畫面不可信）", () => {
  const probeWhileWaiting = () => {
    const x = appAt("article_list", "list");
    x.conn.unansweredSince = 1;
    x.app._sendLineProbe(30000);
    expect(x.sent).toEqual(["TM"]);
    x.app.antiIdle();
    expect(x.sent).toEqual(["TM"]);
    return x;
  };

  test("先不送；有回應之後補上，只補一次", () => {
    const { app, conn, sent } = probeWhileWaiting();
    conn.unansweredSince = null;
    conn.lastRecvAt = Date.now() + 1;
    app.antiIdle();
    app.antiIdle();
    expect(sent).toEqual(["TM", "TM", KEY_ABSORB]);
  });

  test("等的時候使用者按了別的鍵 ⇒ PTT 已經醒了，不補", () => {
    const { app, conn, sent } = probeWhileWaiting();
    conn.send("x");
    conn.unansweredSince = null;
    app.antiIdle();
    app.antiIdle();
    expect(sent).toEqual(["TM", "x"]);
  });
});

test("^L 重畫出來的同一則水球：不再通知、不再收進收件匣；別的照收", () => {
  const { app } = appAt("article_list", "list", ALERT);
  const notify = vi.fn();
  let now = Date.now();
  Object.assign(app, {
    appFocused: false,
    waterball: { userId: "", message: "" },
    boardNoteSkip: { noteRecv() {} },
    parser: { feed() {} },
    view: { enableNotifications: true, showWaterballNotification: notify },
  });
  app.commandQueue.noteRecv = () => {};
  app.messageInbox = new MessageInbox(app, { now: () => now });
  const texts = () => app.messageInbox.state.items.map((i) => i.text);
  app.onData(ALERT);
  expect([notify.mock.calls.length, texts()]).toEqual([1, ["在嗎"]]);
  now += 20 * 60 * 1000; // 放了二十分鐘：收件匣自己的去重（10 分鐘）已經過了
  app._sendLineProbe(30000);
  app.onData(ALERT);
  expect([notify.mock.calls.length, texts()]).toEqual([1, ["在嗎"]]);
  app.onData(ALERT.replace(u2b("在嗎"), u2b("睡了")));
  expect([notify.mock.calls.length, texts()]).toEqual([2, ["睡了", "在嗎"]]);
});
