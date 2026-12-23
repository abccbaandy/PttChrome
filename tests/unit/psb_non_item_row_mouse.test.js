// 個人設定區 →「偏好設定」（user.c#Customize，psb）：從選單進來 pageState 黏在 1，標題（兩段式）、底列都不是
// 認得的畫面 ⇒ 空白列、標題列曾經都算可點。psb.c#psb_cmd_down／up 夾在頭尾 ⇒ 點空白處＝↓…⏎ 切換**最後一項**、
// 點上面的標題列＝切換第一項。畫面照 customize_header／customize_renderer／customize_footer 排。
import { TermBuf } from "../../src/js/term_buf";
import { AnsiParser } from "../../src/js/ansi_parser";
import { ACT_ENTER, ACT_EXIT, ACT_NONE } from "../../src/js/mouse_regions";
import { u2b } from "../../src/js/string_util";
import { loadBig5Tables } from "./helpers/load_big5_tables";
import menuFx from "./fixtures/ptt_src_screens/main_menu.json";

loadBig5Tables();

function bufWith(bytes) {
  const buf = new TermBuf(menuFx.cols, menuFx.rows);
  buf.setView({ update() {}, updateCursorPos() {}, refreshCursorVisibility() {}, blinkOn: false });
  buf.useMouseBrowsing = false;
  const p = new AnsiParser(buf);
  for (const b of [menuFx.frames.find((f) => f.name === "menu").bytes, bytes]) {
    p.feed(b);
    buf.notify();
  }
  clearTimeout(buf.timerUpdate);
  if (buf._settleTimer) clearTimeout(buf._settleTimer);
  return buf;
}

const ITEMS = ["ADBANNER   顯示動態看板", "ADBANNER   顯示使用者心情點播(需開啟動態看板)", "MAIL       拒收站外信",
  "BACKUP     預設備份信件與其它記錄", "MYFAV      新看板自動進我的最愛", "MYFAV      單色顯示我的最愛",
  "DBCS       禁止在雙位元中使用色碼(去除一字雙色)", "CURSOR     使用光棒式游標", "CURSOR     使用舊式實心圓游標●",
  "MOUSE      啟用滑鼠支援", "PAGER      OFO訊息: ^R 先選對象再按 Enter 輸入", "COMMENT    留言色彩主題", "COMMENT    傳統推文模式"];
const TOP = 3; // header_lines
const at = (y, x = 0) => "\x1b[" + (y + 1) + ";" + (x + 1) + "H";
const REV = "\x1b[0;30;47m";

// cursorItem：游標在第幾項；mark：游標記號；row1：標題下面那一列的說明文字（其他 psb 畫面有）。
function screen({ cursorItem = 0, mark = ">", row1 = "", tail = "" } = {}) {
  return "\x1b[H\x1b[2J\x1b[1;37;46m" + u2b(" 偏好設定列表 ") + REV + u2b(" 調整介面顯示與操作偏好") + " ".repeat(42) + "\x1b[m" +
    at(1) + u2b(row1) +
    at(2) + REV + u2b("    項  項目") + " ".repeat(40) + u2b("設定值") + " ".repeat(22) + "\x1b[m" +
    ITEMS.map((t, i) => at(TOP + i, 3) + "\x1b[1;36m" + "abcdefghijklm"[i] + "\x1b[m. " + u2b(t)).join("") +
    at(23) + "\x1b[0;34;46m" + u2b(" 偏好設定 ") + REV + u2b(" (↑/↓/PgUp/PgDn)移動 (Enter/Space/→)切換/修改 (q/←)結束") + " ".repeat(12) + "\x1b[m" +
    at(TOP + cursorItem) + u2b(mark) + at(TOP + cursorItem) + tail;
}

const actions = (buf, rows, col = 40) => rows.map((r) => buf._resolveMouseRegionAt(col, r).action);
const itemRows = ITEMS.map((_t, i) => TOP + i);
const blankRows = Array.from({ length: 23 - TOP - ITEMS.length }, (_, i) => TOP + ITEMS.length + i);
const all = (rows, v) => rows.map(() => v);

test.each([
  ["游標在第一項", {}],
  ["游標在最後一項", { cursorItem: ITEMS.length - 1 }],
  ["舊式實心圓游標", { cursorItem: 4, mark: "●" }],
  ["標題下面有說明文字（其他 psb 畫面）", { cursorItem: 6, row1: "請注意本系統不會永久保留所有的編輯歷史。" }],
  ["光棒式游標（整列反白）", { cursorItem: 5, tail: at(TOP + 5) + REV + ">" + " ".repeat(79) + "\x1b[m" + at(TOP + 5) }],
  ["底列被水球蓋住（游標停在底列）", { cursorItem: 5, tail: at(23) + "\x1b[1;33;46m" + u2b("★carol") + "\x1b[0;1;37;45m " + u2b("在嗎") + " \x1b[m\x1b[K" }],
])("%s：項目列照舊可點，空白列與標題列不可以改到設定", (_n, opts) => {
  const buf = bufWith(screen(opts));
  expect(buf.pageState).toBe(1);
  expect(actions(buf, itemRows)).toEqual(all(itemRows, ACT_ENTER));
  expect(actions(buf, blankRows)).toEqual(all(blankRows, ACT_NONE));
  expect(actions(buf, [1, 2])).toEqual([ACT_NONE, ACT_NONE]);
});

test("空列、標題列的左側退出帶要留著", () => {
  const buf = bufWith(screen());
  expect(actions(buf, [2, 20], 2)).toEqual([ACT_EXIT, ACT_EXIT]);
});

test("認不出標題列（第 0 列沒有底色）⇒ 有字的列照原生可點", () => {
  const buf = bufWith("\x1b[H\x1b[2Jabc" + at(4) + "text" + at(9) + ">");
  expect(actions(buf, [4])).toEqual([ACT_ENTER]);
});
