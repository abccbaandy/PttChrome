// 改列數（手機轉向、改視窗高度）之後，列表與選單要請 PTT 照新大小重畫（src/js/resize_repaint.js）。
// PTT 收到新大小只照抄舊畫面、等下一個鍵才重畫 ⇒ 底列停在中間或不見，列表好讀與卡片掉回原生畫面。
import { TermBuf } from "../../src/js/term_buf";
import { AnsiParser } from "../../src/js/ansi_parser";
import { App } from "../../src/js/pttchrome";
import { ResizeRepaint } from "../../src/js/resize_repaint";
import { KEY_ABSORB } from "../../src/js/waterball_row";
import { u2b } from "../../src/js/string_util";
import { loadBig5Tables } from "./helpers/load_big5_tables";
import essenceFx from "./fixtures/ptt_src_screens/essence.json";
import classListFx from "./fixtures/ptt_src_screens/class_list.json";
import mailFx from "./fixtures/ptt_src_screens/mail_list.json";
import listFx from "./fixtures/ptt_src_screens/article_list.json";
import liveFx from "./fixtures/ptt_src_screens/live_long.json";
import helpFx from "./fixtures/ptt_src_screens/article_help.json";
import promptFx from "./fixtures/ptt_src_screens/search_prompts.json";

loadBig5Tables();

function settle(buf) {
  buf.notify();
  clearTimeout(buf.timerUpdate);
  clearTimeout(buf._settleTimer);
  buf._settleTimer = null;
}

// 停在 fx 的 name 那一幀的 App。sent＝送給 PTT 的，改大小記成 "80x46"。
function appAt(fx, name, extra, over) {
  const buf = new TermBuf(fx.cols, fx.rows);
  buf.setView({ update() {}, updateCursorPos() {}, refreshCursorVisibility() {}, blinkOn: false });
  buf.useMouseBrowsing = false;
  const p = new AnsiParser(buf);
  for (const f of fx.frames) {
    p.feed(f.bytes);
    settle(buf);
    if (f.name === name) break;
  }
  if (extra) {
    p.feed(extra);
    settle(buf);
  }
  const sent = [];
  let t = 0;
  const conn = {
    isConnected: true,
    lastSendAt: 0,
    send(d) {
      sent.push(d);
      this.lastSendAt = ++t;
    },
    sendNaws(c, r) {
      sent.push(`${c}x${r}`);
    },
  };
  const app = Object.assign(Object.create(App.prototype), { buf, conn, commandQueue: { idle: true }, ...over });
  app.resizeRepaint = new ResizeRepaint(app);
  return { app, buf, conn, sent };
}

test.each([
  ["文章列表", listFx, "list"],
  ["主功能表", classListFx, "menu"],
  ["分類看板", classListFx, "group"],
  ["信件列表", mailFx, "mail"],
  ["精華區", essenceFx, "menu"],
  // 不送的話狀態列不見，而且新留言全部停住（live_mode.liveNudgeKey）。
  ["文章的官方實況", liveFx, "live-2"],
])("%s：送完新大小接著請 PTT 重畫；大小沒變就不送", (_, fx, name) => {
  const { app, sent } = appAt(fx, name);
  app.setTermSize(80, 46);
  expect(sent).toEqual(["80x46", KEY_ABSORB]);
  app.setTermSize(80, 46);
  expect(sent).toHaveLength(2);
});

test("轉過去馬上轉回來：重畫還沒到、底列是空的，照樣要", () => {
  const { app, buf, sent } = appAt(listFx, "list");
  app.setTermSize(80, 46);
  expect(buf.isLineEmpty(45)).toBe(true);
  app.setTermSize(80, 40);
  expect(sent).toEqual(["80x46", KEY_ABSORB, "80x40", KEY_ABSORB]);
});

test("那之後送過別的鍵 ⇒ 不知道 PTT 停在哪，不送", () => {
  const { app, conn, sent } = appAt(listFx, "list");
  app.setTermSize(80, 46);
  conn.send("h");
  app.setTermSize(80, 40);
  expect(sent.slice(2)).toEqual(["h", "80x40"]);
});

const ALERT = "\x1b[24;1H\x1b[1;33;46m" + u2b("★carol") + "\x1b[0;1;37;45m " + u2b("在嗎") + " \x1b[m\x1b[K";
test.each([
  ["說明選單（沒綁的鍵會離開）", () => appAt(helpFx, "help")],
  ["搜尋提示開著", () => appAt(promptFx, "title")],
  ["底列是水球（會被關掉）", () => appAt(listFx, "list", ALERT)],
])("%s ⇒ 只送新大小", (_, make) => {
  const { app, sent } = make();
  app.setTermSize(80, 46);
  expect(sent).toEqual(["80x46"]);
});

describe("列表好讀還在背景抓頁（指令佇列忙）", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  test("等它跑完再請 PTT 重畫，只請一次", () => {
    const commandQueue = { idle: false };
    const { app, sent } = appAt(listFx, "list", "", { commandQueue });
    app.setTermSize(80, 46);
    vi.advanceTimersByTime(600);
    expect(sent).toEqual(["80x46"]);
    commandQueue.idle = true;
    vi.advanceTimersByTime(2000);
    expect(sent).toEqual(["80x46", KEY_ABSORB]);
  });

  test("等的時候又改一次大小 ⇒ 照最後的大小請一次", () => {
    const commandQueue = { idle: false };
    const { app, sent } = appAt(listFx, "list", "", { commandQueue });
    app.setTermSize(80, 46);
    app.setTermSize(80, 40);
    commandQueue.idle = true;
    vi.advanceTimersByTime(2000);
    expect(sent).toEqual(["80x46", "80x40", KEY_ABSORB]);
  });

  test("一直忙 ⇒ 放棄，不會永遠等下去", () => {
    const { app, sent } = appAt(listFx, "list", "", { commandQueue: { idle: false } });
    app.setTermSize(80, 46);
    vi.advanceTimersByTime(20000);
    expect(vi.getTimerCount()).toBe(0);
    expect(sent).toEqual(["80x46"]);
  });

  test.each([
    ["PTT 已經自己重畫好", (p) => p.feed("\x1b[46;1H" + u2b(" 文章列表  (y)回應"))],
    ["已經到別的畫面", (p) => p.feed("\x1b[1;1H\x1b[K" + u2b(" 作者  alice"))],
    ["在等按任意鍵", (p) => p.feed("\x1b[46;1H" + u2b(" ◆ 找不到    [按任意鍵繼續]"))],
  ])("等完發現%s ⇒ 不送", (_, change) => {
    const commandQueue = { idle: false };
    const { app, buf, sent } = appAt(listFx, "list", "", { commandQueue });
    app.setTermSize(80, 46);
    change(new AnsiParser(buf));
    commandQueue.idle = true;
    vi.advanceTimersByTime(2000);
    expect(sent).toEqual(["80x46"]);
  });
});
