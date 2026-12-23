// 回覆站外信寫完後的「確定要寄出嗎? (Y/N) [Y]」（mail.c#mail_ui_send_internet）：clear() 後 prints＋vkey()，
// 不是輸入欄；N／n 以外的任何鍵（含 ←）都寄出 ⇒ 登出、跳看板、分享連結的逃生 ← 會替使用者把信寄出去。
import { TermBuf } from "../../src/js/term_buf";
import { AnsiParser } from "../../src/js/ansi_parser";
import { AidNavigation } from "../../src/js/aid_navigation";
import { CommandQueue } from "../../src/js/command_queue";
import { LogoutSession } from "../../src/js/logout_session";
import { navKeyBlockReason } from "../../src/js/nav_key_gate";
import { isAnyKeyAgreesScreen } from "../../src/js/screen_dismiss";
import { promptPendingNow, PROMPT_PENDING_HINT } from "../../src/js/serialized_op_gate";
import { bottomPromptShown } from "../../src/js/status_hint";
import { u2b } from "../../src/js/string_util";
import { loadBig5Tables } from "./helpers/load_big5_tables";
import mailFx from "./fixtures/ptt_src_screens/mail_list.json";

loadBig5Tables();

const ASK = "\x1b[H\x1b[2J" + u2b("信件即將寄給 someone@example.com") + "\r\n" +
  u2b("標題為：Re: hello") + "\r\n" + u2b("確定要寄出嗎? (Y/N) [Y]");
const BALL = "\x1b[24;1H\x1b[1;33;46m" + u2b("★carol") + "\x1b[0;1;37;45m " + u2b("在嗎") + " \x1b[m\x1b[K";

function make(bytes = ASK) {
  const buf = new TermBuf(mailFx.cols, mailFx.rows);
  buf.setView({ update() {}, updateCursorPos() {}, refreshCursorVisibility() {}, blinkOn: false });
  buf.useMouseBrowsing = false;
  const p = new AnsiParser(buf);
  for (const b of [mailFx.frames[0].bytes, bytes]) {
    p.feed(b);
    buf.notify();
  }
  clearTimeout(buf.timerUpdate);
  if (buf._settleTimer) clearTimeout(buf._settleTimer);
  return buf;
}

const STARTS = [
  ["登出", (core, view, buf, q) => new LogoutSession(core, view, buf, q).start()],
  ["跳看板", (core, view, buf, q) => new AidNavigation(core, view, buf, q).startBoard("Test")],
  ["分享連結", (core, view, buf, q) => new AidNavigation(core, view, buf, q).startExternal("1giJk505", "Test")],
];

describe.each([["一般", ASK], ["水球蓋住底列、游標停在那裡", ASK + BALL]])("%s", (_w, bytes) => {
  test("PTT 在等回答：不給點空白關框，返回手勢不送 ←，提示不蓋住提問", () => {
    const buf = make(bytes);
    expect(buf.promptKind()).toBe("anyKeyAgrees");
    expect(promptPendingNow({ buf })).toBe(true);
    expect(buf.dismissTarget()).toBeNull();
    for (const pageState of [0, 1, 2, 3]) {
      buf.pageState = pageState;
      expect(navKeyBlockReason({ buf, conn: { isConnected: true } })).not.toBeNull();
    }
    expect(bottomPromptShown(buf)).toBe(false);
  });

  test.each(STARTS)("%s：一個鍵都不送，請使用者先回答", (_n, run) => {
    const sent = [];
    const hints = [];
    const queue = new CommandQueue({ send: (d) => sent.push(d) });
    const view = { flashListHint: (m) => hints.push(m), hideBackButton() {}, showBackButton() {} };
    expect(run({ easyReading: { _enterFunctionMode() {} } }, view, make(bytes), queue)).toBe(false);
    expect(sent).toEqual([]);
    expect(hints).toEqual([PROMPT_PENDING_HINT]);
  });
});

test("按了 Y 之後就不再算", () => {
  expect(make(ASK + u2b("Y\r\n請稍候, 信件傳遞中...\r\n")).promptKind()).toBeNull();
});

describe("認法：要素缺一就不認", () => {
  const ROWS = ["信件即將寄給 a@example.com", "標題為：Re: hello", "確定要寄出嗎? (Y/N) [Y]", "", "", ""];
  const ok = (rows, footerFree = true) => isAnyKeyAgreesScreen((y) => rows[y] || "", rows.length, footerFree);
  const withRow = (i, t) => ROWS.map((r, j) => (j === i ? t : r));

  test("對照組", () => expect(ok(ROWS)).toBe(true));
  test.each([
    ["第一列改字", withRow(0, "信件將寄給 a@example.com")],
    ["提問改字", withRow(2, "確定寄出嗎? (Y/N) [Y]")],
    ["預設不是 Y", withRow(2, "確定要寄出嗎? (Y/N) [N]")],
    ["已經回答了", withRow(2, "確定要寄出嗎? (Y/N) [Y]Y")],
    ["提問下面還有字（貼在文章內文裡）", withRow(4, "以上是畫面")],
    ["沒有提問", withRow(2, "")],
  ])("%s ⇒ 不認", (_n, rows) => expect(ok(rows)).toBe(false));
  test("底列是文章狀態列或編輯器 ⇒ 不認", () => expect(ok(ROWS, false)).toBe(false));
});
