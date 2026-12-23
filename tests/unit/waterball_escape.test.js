// 底列是還沒按掉的水球（chat.c#chat_on_msg_deliver：等一個鍵並丟掉）時跳看板、點 AID、登出：退回主功能表的
// 第一個 ← 被水球吃掉、★ 還留在底列 ⇒ 畫面沒變、逾時報「退不回主功能表」。先墊一個 F12。
import { TermBuf } from "../../src/js/term_buf";
import { AnsiParser } from "../../src/js/ansi_parser";
import { AidNavigation } from "../../src/js/aid_navigation";
import { CommandQueue } from "../../src/js/command_queue";
import { LogoutSession } from "../../src/js/logout_session";
import { KEY_ABSORB } from "../../src/js/waterball_row";
import { u2b } from "../../src/js/string_util";
import { loadBig5Tables } from "./helpers/load_big5_tables";
import listFx from "./fixtures/ptt_src_screens/article_list.json";
import menuFx from "./fixtures/ptt_src_screens/main_menu.json";
import promptFx from "./fixtures/ptt_src_screens/search_prompts.json";

loadBig5Tables();

const LEFT = "\x1b[D";
const BALL = "\x1b[24;1H\x1b[1;33;46m" + u2b("★carol") + "\x1b[0;1;37;45m " + u2b("在嗎") + " \x1b[m\x1b[K";

function session(fx, name, extra = "") {
  const buf = new TermBuf(fx.cols, fx.rows);
  buf.setView({ update() {}, updateCursorPos() {}, refreshCursorVisibility() {}, blinkOn: false });
  buf.useMouseBrowsing = false;
  const p = new AnsiParser(buf);
  const sent = [];
  const queue = new CommandQueue({ send: (d) => sent.push(d) });
  const rows = () => Array.from({ length: buf.rows }, (_, y) => buf.getRowText(y, 0, buf.cols));
  const feed = (bytes) => {
    p.feed(bytes);
    buf.notify();
    clearTimeout(buf.timerUpdate);
    if (buf._settleTimer) clearTimeout(buf._settleTimer);
    queue.onSettle({}, { rowTexts: rows(), rows: buf.rows, kind: "other" });
  };
  for (const f of fx.frames) {
    feed(f.bytes);
    if (f.name === name) break;
  }
  if (extra) feed(extra);
  return { buf, queue, sent, feed };
}

const RUNS = [
  ["跳看板", (c, v, b, q) => new AidNavigation(c, v, b, q).startBoard("Gossiping")],
  ["分享連結", (c, v, b, q) => new AidNavigation(c, v, b, q).startExternal("1giJk505", "Test")],
  ["登出", (c, v, b, q) => new LogoutSession(c, v, b, q).start()],
];
const VIEW = { flashListHint() {}, hideBackButton() {}, showBackButton() {} };
const CORE = () => ({ easyReading: { _enterFunctionMode() {} } });

describe.each(RUNS)("%s", (_n, run) => {
  test("底列是水球 ⇒ 第一個 ← 前面墊一個；下一層的 ← 不墊", () => {
    const s = session(listFx, "list", BALL);
    run(CORE(), VIEW, s.buf, s.queue);
    expect(s.sent).toEqual([KEY_ABSORB + LEFT + "\f"]);
    s.feed("\x1b[H\x1b[2J" + u2b("【看板列表】") + "\x1b[24;1H" + u2b(" 我的最愛 "));
    expect(s.sent[1]).toBe(LEFT + "\f");
    s.queue.flush();
  });

  test("沒有水球 ⇒ 不多墊鍵", () => {
    const s = session(listFx, "list");
    run(CORE(), VIEW, s.buf, s.queue);
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0]).not.toContain(KEY_ABSORB);
    s.queue.flush();
  });

  // 底下其實開著輸入欄（被水球蓋住、看不出來）：F12 不是可印字元、← 只移動游標，都不會送出輸入的字。
  test("被蓋住的是輸入欄 ⇒ 第一步沒有會送出的鍵", () => {
    const s = session(promptFx, "title", BALL);
    run(CORE(), VIEW, s.buf, s.queue);
    expect(s.sent.join("")).toBe(KEY_ABSORB + LEFT + "\f");
    s.queue.flush();
  });
});

test("登出時游標在輸入欄 ⇒ 照舊送 ^C，不墊 F12", () => {
  const s = session(promptFx, "title");
  new LogoutSession(CORE(), VIEW, s.buf, s.queue).start();
  expect(s.sent).toEqual(["\x03\f"]);
  s.queue.flush();
});

// G 被水球吃掉的話，⏎ 會打開當下選到的那一項。
test("主功能表上底列是水球時登出 ⇒ 不送 ←，G 前面先墊鍵", () => {
  const s = session(menuFx, "menu", BALL);
  new LogoutSession(CORE(), VIEW, s.buf, s.queue).start();
  expect(s.sent).toEqual([KEY_ABSORB + KEY_ABSORB + "G\r\f"]);
  s.queue.flush();
});
