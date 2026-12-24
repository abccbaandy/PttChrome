// 精華區／分類看板根目錄：不是項目的列（底下的空列、標題底下的說明列與 ANSI 圖）點下去會送 ↑↓＋⏎，
// 而 PTT 的游標會繞回頭（psb.c 的 wrap，gem.c 與 board.c#choose_board 都開著）⇒ 打開不相干的項目。
// 畫面取自 upstream 原始碼產的 fixture。
import { TermBuf } from "../../src/js/term_buf";
import { AnsiParser } from "../../src/js/ansi_parser";
import { ACT_ENTER, ACT_EXIT, ACT_NONE } from "../../src/js/mouse_regions";
import { App } from "../../src/js/pttchrome";
import { u2b } from "../../src/js/string_util";
import { loadBig5Tables } from "./helpers/load_big5_tables";
import essenceFx from "./fixtures/ptt_src_screens/essence.json";
import classListFx from "./fixtures/ptt_src_screens/class_list.json";
import boardListFx from "./fixtures/ptt_src_screens/board_list.json";

loadBig5Tables();

function bufAt(fx, name) {
  const idx = fx.frames.findIndex((f) => f.name === name);
  const buf = new TermBuf(fx.cols, fx.rows);
  buf.setView({ update() {}, updateCursorPos() {}, refreshCursorVisibility() {}, blinkOn: false });
  buf.useMouseBrowsing = false;
  const parser = new AnsiParser(buf);
  for (let i = 0; i <= idx; ++i) {
    parser.feed(fx.frames[i].bytes);
    buf.notify();
  }
  clearTimeout(buf.timerUpdate);
  if (buf._settleTimer) clearTimeout(buf._settleTimer);
  return buf;
}

// psb.c（wrap = true）：游標在第 curr 項時收到這串鍵，⏎ 開的是第幾項（0 起算）。
function openedItem(bytes, curr, total) {
  for (const k of bytes.match(/\x1b\[[AB]|\r/g) || []) {
    if (k === "\r") return curr;
    curr = k === "\x1b[B" ? (curr + 1) % total : (curr - 1 + total) % total;
  }
  return null;
}

const CASES = [
  ["精華區", essenceFx, "menu", [3, 4]],
  ["分類看板根目錄", classListFx, "root", [7]],
];

describe.each(CASES)("%s", (_n, fx, frame, itemRows) => {
  const others = Array.from({ length: 22 }, (_, i) => i + 1).filter((r) => !itemRows.includes(r));

  test("項目列照舊可點", () => {
    const buf = bufAt(fx, frame);
    for (const r of itemRows) expect(buf._resolveMouseRegionAt(40, r).action).toBe(ACT_ENTER);
  });

  test("不是項目的列中段不可點、不上底色", () => {
    const buf = bufAt(fx, frame);
    const wrong = others.filter((r) => {
      const g = buf._resolveMouseRegionAt(40, r);
      return g.action !== ACT_NONE || g.highlightRow !== -1;
    });
    expect(wrong).toEqual([]);
  });

  test("空列的左側退出帶要留著（跟其他列表一樣）", () => {
    const buf = bufAt(fx, frame);
    expect(buf._resolveMouseRegionAt(2, 20).action).toBe(ACT_EXIT);
  });
});

// board.c#brdlist_empty_renderer：空的看板列表只有第 4 列一行說明，點它不會開任何東西。
test.each(["空目錄，請按 a 新增或用 y 列出全部看板後按 z 增刪", "通過認證的使用者才能新增看板喔 (可按 s 手動選取)", "本目錄目前尚無看板"])(
  "空的看板列表：「%s」那一列看起來不能點",
  (text) => {
    const fx = { ...boardListFx, frames: [{ name: "fav", bytes: boardListFx.frames[0].bytes + "\x1b7\x1b[4;1H\x1b[K          " + u2b(`--- ${text} ---`) + "\x1b8" }] };
    const buf = bufAt(fx, "fav");
    expect(buf.pageState).toBe(2);
    expect(buf.getRowText(3, 0, 80)).toContain(text);
    const r = buf._resolveMouseRegionAt(40, 3);
    expect([r.action, r.cursor, r.highlightRow]).toEqual([ACT_NONE, "auto", -1]);
  },
);

test("精華區點第 5 列（空白）⇒ 不可以開任何項目", () => {
  const buf = bufAt(essenceFx, "menu");
  const region = buf._resolveMouseRegionAt(40, 5);
  const sent = [];
  App.prototype._sendRowEnter.call({ buf, view: { _send: (d) => sent.push(d) } }, region.row);
  expect(sent.length ? openedItem(sent[0], buf.cur_y - 3, 2) : null).toBeNull();
});
