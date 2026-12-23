// 列表好讀中收到水球：切回原生時的提示要說「收到水球」，不是「畫面偏離列表格式」。
// 真的水球底列以 ★ 開頭（chat.c#format_msg_alert，outmsg 從第 0 欄起印）；◆ 是 vmsg 的記號。
import { TermBuf } from "../../src/js/term_buf";
import { AnsiParser } from "../../src/js/ansi_parser";
import { u2b } from "../../src/js/string_util";
import { isWaterballSettle } from "../../src/js/list_session";
import { loadBig5Tables } from "./helpers/load_big5_tables";

loadBig5Tables();

function screenWithBottomRow(bytes) {
  const buf = new TermBuf(80, 24);
  buf.setView({ update() {}, updateCursorPos() {}, refreshCursorVisibility() {}, blinkOn: false });
  buf.useMouseBrowsing = false;
  new AnsiParser(buf).feed("\x1b[24;1H\x1b[m\x1b[K" + bytes);
  buf.notify();
  clearTimeout(buf.timerUpdate);
  if (buf._settleTimer) clearTimeout(buf._settleTimer);
  return {
    changedRows: new Set([23]),
    rowTexts: Array.from({ length: 24 }, (_, y) => buf.getRowText(y, 0, 80)),
    rows: 24,
  };
}

test.each([
  ["一般水球", "\x1b[1;33;46m"],
  ["小天使回話", "\x1b[1;37;46m"],
])("%s ⇒ 認得是水球", (_n, color) => {
  const facts = screenWithBottomRow(color + u2b("★carol") + "\x1b[0;1;37;45m " + u2b("在嗎") + " \x1b[m");
  expect(isWaterballSettle(facts)).toBe(true);
});

test("vmsg 橫幅（◆）⇒ 不是水球", () => {
  expect(isWaterballSettle(screenWithBottomRow(u2b(" ◆ 抱歉, 禁止推文          [按任意鍵繼續]")))).toBe(false);
});

// ipc.c 的系統廣播是 outmsg(b->text)：沒有固定的記號或顏色 ⇒ 認不出，照一般的「畫面偏離」說。
test("系統廣播沒有固定格式 ⇒ 不猜", () => {
  expect(isWaterballSettle(screenWithBottomRow(u2b("系統將於五分鐘後重新啟動")))).toBe(false);
});
