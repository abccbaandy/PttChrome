// 新留言系統：文章裡按 E 的「我的留言」（psb.c#pvcm_main）。以前認不出 ⇒ pageState 黏在 3（文章），
// 點自己的留言變成翻頁。畫面照 pvcm_header／pvcm_renderer／vs_cmd_bar 排（測試站實際畫出來的樣子）。
import { TermBuf } from "../../src/js/term_buf";
import { AnsiParser } from "../../src/js/ansi_parser";
import { ACT_ENTER, ACT_EXIT, ACT_NONE } from "../../src/js/mouse_regions";
import { u2b } from "../../src/js/string_util";
import { loadBig5Tables } from "./helpers/load_big5_tables";

loadBig5Tables();

const REV = "\x1b[0;30;47m";
const at = (y, x = 0) => "\x1b[" + (y + 1) + ";" + (x + 1) + "H";
const fill = (s, n) => s + " ".repeat(n);
const FOOTER = at(23) + "\x1b[0;34;46m" + u2b(" 我的留言 ") + REV + u2b(" (Enter)修改 (d)刪除 (PgUp)上頁 (PgDn)下頁          (←)離開 (h)說明 ") + "\x1b[m";
const list = (curr = 0) =>
  "\x1b[H\x1b[2J\x1b[1;37;46m" + u2b(" 我的留言 ") + REV + fill(u2b(" 修改留言"), 60) + "\x1b[m" +
  at(1) + REV + fill(u2b("  樓 層 | 作  者     | 內  容"), 51) + "\x1b[m" +
  ["     3 e2ealice     <已刪除>", "    12 e2ealice     第一行 / 第二行"].map((t, i) => at(2 + i) + (i === curr ? ">" : " ") + u2b(t)).join("") +
  FOOTER + at(2 + curr);

function screens(...frames) {
  const buf = new TermBuf(80, 24);
  buf.setView({ update() {}, updateCursorPos() {}, refreshCursorVisibility() {}, blinkOn: false });
  buf.useMouseBrowsing = false;
  const p = new AnsiParser(buf);
  const states = frames.map((b) => {
    p.feed(b);
    buf.notify();
    clearTimeout(buf.timerUpdate);
    clearTimeout(buf._settleTimer);
    return buf.pageState;
  });
  return { buf, states };
}
const article = "\x1b[H\x1b[2J" + u2b(" 作者  op (op)") + at(5) + u2b("內文") + at(23) + "\x1b[34;46m" + u2b("  瀏覽 第 1/1 頁 (100%) ") + REV + u2b(" 目前顯示: 第 01~22 行  (y)回應(X)留言  (←)離開(h)說明 ") + "\x1b[m";
const actions = (buf, rows, col = 40) => rows.map((r) => buf._resolveMouseRegionAt(col, r).action);

test.each([0, 1])("從文章進來（游標在第 %i 項）：留言可以點，標題列與空白列不行，左邊照舊離開", (curr) => {
  const { buf, states } = screens(article, list(curr));
  expect(states).toEqual([3, 1]);
  expect(actions(buf, [2, 3])).toEqual([ACT_ENTER, ACT_ENTER]);
  expect(actions(buf, [1, 4, 12, 22])).toEqual([ACT_NONE, ACT_NONE, ACT_NONE, ACT_NONE]);
  expect(actions(buf, [2, 12], 2)).toEqual([ACT_EXIT, ACT_EXIT]);
});

test("「留言已修改。」按掉之後還是留言清單，不會黏在「按任意鍵」", () => {
  const vmsg = at(23) + "\x1b[1;36;44m" + fill(u2b(" ◆ 留言已修改。"), 48) + "\x1b[1;33;46m" + u2b(" [按任意鍵繼續] ") + "\x1b[m" + at(23, 79);
  const { states } = screens(article, list(), vmsg, list());
  expect(states).toEqual([3, 1, 5, 1]);
});

test("文章裡剛好有一樣的欄位標題：底列是文章的 ⇒ 還是文章", () => {
  const { states } = screens(article, at(1) + REV + fill(u2b("  樓 層 | 作  者     | 內  容"), 51) + "\x1b[m");
  expect(states).toEqual([3, 3]);
});
