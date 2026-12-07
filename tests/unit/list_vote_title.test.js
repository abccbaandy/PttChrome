// @unit-env browser
// 看板有「未投的投票」時，文章列表的標題列中段換成 bbs.c#readtitle 的
//   ANSI_COLOR(0;30;43) "  本看板投票中,請按 V 投票  "
// （黑字**黃底**、寬 28）。vtuikit.c#vs_draw_header 把中段置中在 max(標題寬, (MAX_COL - 28) / 2)，
// MAX_COL = t_columns - 1 ⇒ 80 欄時從第 25 欄起就不是標題列底色。
// 舊的 row0 反白閘門是 isUnicolor(0, 0, 29) ⇒ 這種板永遠認不出是文章列表：
// pageState 不是 2、列表好讀不接管、進板畫面跳過等全部失效（第三次進板沒有投票提示也一樣）。
// 本檔鎖的是症狀：「投票中的看板標題列仍判得出文章列表」。
import { TermBuf } from "../../src/js/term_buf";
import { AnsiParser } from "../../src/js/ansi_parser";
import { classifyListScreen } from "../../src/js/list_session";
import { listPushFactsOf } from "../../src/js/list_push";
import { TITLE_ROW_UNICOLOR_COLS } from "../../src/js/screen_titles";
import { u2b } from "../../src/js/string_util";
import { loadBig5Tables } from "./helpers/load_big5_tables";
import articleListFx from "./fixtures/ptt_src_screens/article_list.json";

loadBig5Tables();

const width = (s) => {
  let w = 0;
  for (const ch of s) w += ch.charCodeAt(0) > 0x7f ? 2 : 1;
  return w;
};

// vtuikit.c#vs_draw_header 的排版（逐行對照），中段是 readtitle 的投票提示。
// 標題列配色沿用 fixture（upstream 產的 VCLR_HEADER）。
const HEADER = "\x1b[1;37;46m";
const VOTE_MID = "  本看板投票中,請按 V 投票  ";
function voteTitleRow(cols, title, board) {
  const MAX_COL = cols - 1;
  const head = "【" + title + "】";
  const right = "看板《" + board + "》";
  const szmid = width(VOTE_MID);
  let szright = width(right);
  let w = MAX_COL - width(head);
  let lead = 0;
  const l = Math.floor((MAX_COL - szmid) / 2) - (MAX_COL - w);
  if (l > 0) {
    lead = l;
    w -= l;
  }
  if (szmid + szright > w) szright = 0;
  return (
    "\x1b[1;1H\x1b[K" +
    HEADER +
    head +
    " ".repeat(lead) +
    "\x1b[0;30;43m" +
    VOTE_MID +
    HEADER +
    " ".repeat(w - szmid - szright) +
    (szright ? right : "") +
    "\x1b[m"
  );
}

function listWithVoteTitle(title) {
  const fx = articleListFx;
  const buf = new TermBuf(fx.cols, fx.rows);
  buf.setView({
    update() {},
    updateCursorPos() {},
    refreshCursorVisibility() {},
    blinkOn: false,
  });
  buf.useMouseBrowsing = false;
  const parser = new AnsiParser(buf);
  for (const f of fx.frames) parser.feed(f.bytes);
  const curY = buf.cur_y;
  const curX = buf.cur_x;
  // 只重畫標題列，游標回到列表原位（同 server 的 TITLE_REDRAW）。
  parser.feed(u2b(voteTitleRow(fx.cols, title, "Test")) + `\x1b[${curY + 1};${curX + 1}H`);
  buf.notify(); // updateCharAttr＋setPageState
  clearTimeout(buf.timerUpdate);
  if (buf._settleTimer) clearTimeout(buf._settleTimer);
  const rowTexts = Array.from({ length: buf.rows }, (_, y) => buf.getRowText(y, 0, buf.cols));
  return { buf, rowTexts };
}

describe("投票中的看板：標題列中段黃底", () => {
  test.each([
    ["徵求中", "徵求中"],
    ["板主短", "板主:sysop"],
    // 標題比置中起點還寬 ⇒ 中段緊接標題之後（vs_draw_header 的 l <= 0 分支）
    ["板主長", "板主:alice/bob/carol/dave"],
  ])("%s：標題列確實畫成投票提示", (_name, title) => {
    const { rowTexts } = listWithVoteTitle(title);
    expect(rowTexts[0]).toContain("本看板投票中,請按 V 投票");
    expect(rowTexts[0].startsWith("【" + title + "】")).toBe(true);
  });

  test.each([["徵求中"], ["板主:sysop"], ["板主:alice/bob/carol/dave"]])(
    "【%s】pageState 判成文章列表（2）",
    (title) => {
      const { buf } = listWithVoteTitle(title);
      expect(buf.pageState).toBe(2);
    }
  );

  test.each([["徵求中"], ["板主:sysop"], ["板主:alice/bob/carol/dave"]])(
    "【%s】列表好讀的畫面分類是 clean-list",
    (title) => {
      const { buf } = listWithVoteTitle(title);
      // 走 app 真正的 facts 產生端（listPushFactsOf 與 list_session 用同一個閘門常數）
      const facts = listPushFactsOf(buf);
      expect(facts.row0Reversed).toBe(true);
      const cls = classifyListScreen({ ...facts, curX: buf.cur_x, curY: buf.cur_y });
      expect(cls.kind).toBe("clean-list");
      expect(cls.boardName).toBe("Test");
    }
  );

  test("閘門範圍沒有吃進中段：中段起點正好是 TITLE_ROW_UNICOLOR_COLS", () => {
    const { buf, rowTexts } = listWithVoteTitle("徵求中");
    // rowTexts 是 Unicode 字串，換算成欄；VOTE_MID 開頭有兩格空白
    const midStart = width(rowTexts[0].slice(0, rowTexts[0].indexOf("本看板"))) - 2;
    expect(midStart).toBe(TITLE_ROW_UNICOLOR_COLS);
    expect(buf.isUnicolor(0, 0, TITLE_ROW_UNICOLOR_COLS)).toBe(true);
    expect(buf.isUnicolor(0, 0, TITLE_ROW_UNICOLOR_COLS + 1)).toBe(false);
  });
});
