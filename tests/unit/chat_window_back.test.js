// 手機返回手勢在水球訊息視窗、聊天室：PTT 停在輸入欄，← 只移游標 ⇒ 按了沒反應、出不去。離開要送 ^C
// （chat.c#chat_ui_vgetcb_peek）。畫面用 upstream 原始碼產的那一份。
import { TermBuf } from "../../src/js/term_buf";
import { AnsiParser } from "../../src/js/ansi_parser";
import { App } from "../../src/js/pttchrome";
import { loadBig5Tables } from "./helpers/load_big5_tables";
import chatFx from "./fixtures/ptt_src_screens/waterball_default.json";
import listFx from "./fixtures/ptt_src_screens/article_list.json";

loadBig5Tables();

function backAt(fx, frame) {
  const buf = new TermBuf(fx.cols, fx.rows);
  buf.setView({ update() {}, updateCursorPos() {}, refreshCursorVisibility() {}, blinkOn: false });
  buf.useMouseBrowsing = false;
  const parser = new AnsiParser(buf);
  for (const f of fx.frames) {
    parser.feed(f.bytes);
    buf.notify();
    clearTimeout(buf.timerUpdate);
    clearTimeout(buf._settleTimer);
    if (f.name === frame) break;
  }
  buf.pageState = 2; // 從文章列表叫出來的：pageState 黏著
  const keys = [];
  const app = Object.assign(Object.create(App.prototype), {
    buf,
    conn: { isConnected: true },
    view: { sendKeyAsUser: (key, mods) => keys.push([key, mods]) },
  });
  return { sent: app.sendNavKeyAsUser("ArrowLeft"), keys };
}

test("訊息視窗：返回送 ^C，不送 ←", () => {
  expect(backAt(chatFx, "chat")).toEqual({ sent: true, keys: [["c", { ctrlKey: true }]] });
});

test("文章列表：照舊送 ←", () => {
  expect(backAt(listFx, "list")).toEqual({ sent: true, keys: [["ArrowLeft", undefined]] });
});
