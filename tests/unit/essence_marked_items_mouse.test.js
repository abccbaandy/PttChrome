// 精華區有標記項目時底列 caption 會換掉（gem.c#announce_caption「標記項目」；舊版「【已標記(複製) N 項】」）：
// 認不出的話，點空白列／說明列會送 ↑↓＋⏎，游標繞回頭開錯項目。
import { TermBuf } from "../../src/js/term_buf";
import { AnsiParser } from "../../src/js/ansi_parser";
import { ACT_ENTER, ACT_EXIT, ACT_NONE } from "../../src/js/mouse_regions";
import { u2b } from "../../src/js/string_util";
import { loadBig5Tables } from "./helpers/load_big5_tables";
import essenceFx from "./fixtures/ptt_src_screens/essence.json";

loadBig5Tables();

function essenceWithFooter(footer) {
  const buf = new TermBuf(80, 24);
  buf.setView({ update() {}, updateCursorPos() {}, refreshCursorVisibility() {}, blinkOn: false });
  buf.useMouseBrowsing = false;
  const p = new AnsiParser(buf);
  for (const f of essenceFx.frames) {
    p.feed(f.bytes);
    buf.notify();
    if (f.name === "menu") break;
  }
  if (footer) {
    p.feed("\x1b[24;1H\x1b[0;34;46m" + u2b(footer[0]) + "\x1b[0;30;47m" + u2b(footer[1]) + "\x1b[K\x1b[m" + "\x1b[4;9H" + "c" + "\x1b[4;1H");
    buf.notify();
  }
  clearTimeout(buf.timerUpdate);
  if (buf._settleTimer) clearTimeout(buf._settleTimer);
  return buf;
}

describe.each([
  ["一般瀏覽（對照組）", null],
  ["精華管理（對照組）", [" 精華管理 ", " (f)新增文章 (d)刪除文章        (←)離開 (h)說明  "]],
  ["標記項目（新版）", [" 標記項目 ", " (p)貼上項目 (a)附加文章 (c)標記/複製   (←)離開 (h)說明  "]],
  ["【已標記(複製) 1 項】（舊版）", [" 【已標記(複製) 1 項】 ", "  (c)標記/複製 - 無管理權限，無法貼上 "]],
])("%s", (_n, footer) => {
  test("項目列可點、不是項目的列中段不可點、左側退出帶留著", () => {
    const buf = essenceWithFooter(footer);
    expect(buf._resolveMouseRegionAt(40, 3).action).toBe(ACT_ENTER);
    expect(buf._resolveMouseRegionAt(40, 4).action).toBe(ACT_ENTER);
    expect(buf._resolveMouseRegionAt(2, 20).action).toBe(ACT_EXIT);
    const clickable = [1, 2, 5, 12, 22].filter((r) => buf._resolveMouseRegionAt(40, r).action !== ACT_NONE);
    expect(clickable).toEqual([]);
  });
});
