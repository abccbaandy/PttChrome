// 編輯 Markdown 格式的文章時底列 caption 是「編輯 Markdown」（edit.c#edit_msg，EDITFLAG_MARKDOWN）：
// 認不出的話 pageState 會黏在列表，點內文送 ↑↓＋⏎（草稿多一行）、點左側送 ←。
import { TermBuf } from "../../src/js/term_buf";
import { AnsiParser } from "../../src/js/ansi_parser";
import { ACT_NONE } from "../../src/js/mouse_regions";
import { App } from "../../src/js/pttchrome";
import { PAGE_STATE } from "../../src/js/screen_model";
import { u2b } from "../../src/js/string_util";
import { isEditorFooter } from "../../src/js/screen_captions";
import { loadBig5Tables } from "./helpers/load_big5_tables";
import editorFx from "./fixtures/ptt_src_screens/editor.json";

loadBig5Tables();

// caption 換成 Markdown（中段按鈕、右側狀態框照原畫面往右擠 3 格 ⇒ 中段少 3 格）。
function editorBuf(markdown) {
  const buf = new TermBuf(80, 24);
  buf.setView({ update() {}, updateCursorPos() {}, refreshCursorVisibility() {}, blinkOn: false });
  buf.useMouseBrowsing = false;
  const p = new AnsiParser(buf);
  p.feed(editorFx.frames[0].bytes); // 文章列表
  buf.notify();
  const listState = buf.pageState;
  // 改成一次到位：真 PTT 按 E 直接畫這張，中間沒有「編輯文章」。
  let bytes = editorFx.frames[1].bytes;
  if (markdown) {
    const cap = u2b("編輯文章");
    expect(bytes.split(cap).length).toBe(2);
    bytes = bytes.replace(cap, () => u2b("編輯 Markdown"));
  }
  p.feed(bytes);
  if (markdown) {
    // 右側狀態框是接在 caption 之後連續印的 ⇒ 重畫整條，維持 80 欄內。
    const y = buf.cur_y + 1, x = buf.cur_x + 1;
    p.feed("\x1b[24;1H\x1b[0;34;46m" + u2b(" 編輯 Markdown ") + "\x1b[0;30;47m" + u2b(" (^X)檔案處理 (^G)格式") +
      " ".repeat(13) + u2b("(^Z)說明║插入│aipr║  1:  1") + "\x1b[m\x1b[" + y + ";" + x + "H");
  }
  buf.notify();
  clearTimeout(buf.timerUpdate);
  if (buf._settleTimer) clearTimeout(buf._settleTimer);
  return { buf, listState };
}

describe.each([["編輯文章（對照組）", false], ["編輯 Markdown", true]])("%s", (_n, md) => {
  test("認得出編輯器", () => {
    const { buf, listState } = editorBuf(md);
    expect(listState).toBe(PAGE_STATE.LIST);
    expect(buf.getRowText(23, 0, 80)).toMatch(md ? /^ 編輯 Markdown .*1:\s+1\s*$/ : /^ 編輯文章/);
    expect(isEditorFooter(buf.getRowText(23, 0, 80))).toBe(true);
    expect(buf.pageState).toBe(PAGE_STATE.EDITOR);
  });

  test("點內文不可以送任何鍵進草稿", () => {
    const { buf } = editorBuf(md);
    const sent = [];
    for (let r = 1; r < 23; ++r)
      for (const c of [2, 40]) {
        const g = buf._resolveMouseRegionAt(c, r);
        if (g.action === ACT_NONE) continue;
        if (g.row >= 0) App.prototype._sendRowEnter.call({ buf, view: { _send: (d) => sent.push([r, c, d]) } }, g.row);
        else sent.push([r, c, g.action]);
      }
    expect(sent).toEqual([]);
  });
});
