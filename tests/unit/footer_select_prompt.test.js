// 底列指令列（psb.c#cmd_footer_select：畫 vs_cmd_bar 後 vkey() 一次，沒綁的鍵一律當取消、丟掉）：
//  (1) Ctrl-Z（menu.c#ZA_Select，caption「快速切換」），上方列表原樣留著；
//  (2) 新留言系統的 Q（bbs.c#view_postinfo 的 CONFIG_RATING 分支，caption「文章資訊」），不再是「請按任意鍵繼續」。
// 認不出來 ⇒ 點列送的第一個方向鍵被吃掉、開到差一列的文章；跳看板的 s 被吃掉、板名逐字變成選單快捷鍵。
import { TermBuf } from "../../src/js/term_buf";
import { AnsiParser } from "../../src/js/ansi_parser";
import { App } from "../../src/js/pttchrome";
import { AidNavigation, postInfoAnswer } from "../../src/js/aid_navigation";
import { CommandQueue } from "../../src/js/command_queue";
import { functionKeyRows } from "../../src/js/footer_keys";
import { logoutEscapeKey } from "../../src/js/logout_session";
import { navKeyBlockReason } from "../../src/js/nav_key_gate";
import { promptPanelFromBuf } from "../../src/js/prompt_choices";
import { footerSelectCaption } from "../../src/js/screen_captions";
import { promptPendingNow } from "../../src/js/serialized_op_gate";
import { bottomPromptShown } from "../../src/js/status_hint";
import { u2b } from "../../src/js/string_util";
import { loadBig5Tables } from "./helpers/load_big5_tables";
import listFx from "./fixtures/ptt_src_screens/article_list.json";
import infoFx from "./fixtures/ptt_src_screens/post_info.json";
import menuFx from "./fixtures/ptt_src_screens/main_menu.json";

loadBig5Tables();

function bufAt(fx, name, extra) {
  const buf = new TermBuf(fx.cols, fx.rows);
  buf.setView({ update() {}, updateCursorPos() {}, refreshCursorVisibility() {}, blinkOn: false });
  buf.useMouseBrowsing = false;
  const p = new AnsiParser(buf);
  for (const f of fx.frames) {
    p.feed(f.bytes);
    buf.notify();
    if (f.name === name) break;
  }
  if (extra) p.feed(extra);
  buf.notify();
  clearTimeout(buf.timerUpdate);
  if (buf._settleTimer) clearTimeout(buf._settleTimer);
  return buf;
}

// psb.c#vs_cmd_bar：caption、選項、右端離開／說明，收尾 outc(' ') ⇒ 游標停在底列最後一格。
const cells = (s) => [...s].reduce((n, c) => n + (c.charCodeAt(0) > 0x7f ? 2 : 1), 0);
const cmdBar = (color, caption, items, right) => {
  const pad = 79 - cells(" " + caption + " " + items + right);
  return "\x1b[24;1H\x1b[" + color + "m" + u2b(" " + caption + " ") + "\x1b[0;30;47m" +
    u2b(items + " ".repeat(pad) + right) + "\x1b[m";
};
const ZA = cmdBar("1;37;42", "快速切換", " (b)文章列表 (c)分類 (t)熱門 (f)我的最愛 (m)信箱", " (←)離開 ");
const INFO_BAR = cmdBar("0;34;46", "文章資訊", " (Q)價格列表 (C)推噓列表 (V)推噓明細", " (←)離開 (h)說明 ");
const NO_AID = "\x1b[10;1H" + u2b("│") + "\x1b[K" + INFO_BAR;
const INFO = ["┌" + "─".repeat(37) + "┐", "│ 文章代碼(AID): #1giJk505 (Test) [ptt2.cc] [公告] 置底公告                │",
  "│ 價值:0 Ptt幣  留言:0  推:0  噓:0                                         │", "└" + "─".repeat(37) + "┘"]
  .map((t, i) => "\x1b[" + (10 + i) + ";1H" + u2b(t)).join("") + INFO_BAR;

const CASES = [["Ctrl-Z 快速切換", ZA], ["Q 文章資訊（新留言系統）", INFO]];

describe.each(CASES)("%s", (_n, bytes) => {
  const make = () => bufAt(listFx, "list", bytes);

  test("PTT 在等一個鍵：自動程式不出發、上面的殘影不可點", () => {
    const buf = make();
    expect(buf.promptKind()).toBe("footerSelect");
    expect(promptPendingNow({ buf })).toBe(true);
    const sent = [];
    const g = buf._resolveMouseRegionAt(40, 3);
    App.prototype._sendRowEnter.call({ buf, view: { _send: (d) => sent.push(d) } }, g.row);
    expect(sent).toEqual([]);
    expect(bottomPromptShown(buf)).toBe(true);
  });

  test("點空白處、一鍵登出都送空白關掉（不可以是 q：文章資訊的 q 會切成價格列表）", () => {
    const buf = make();
    expect(buf.dismissTarget().bytes).toBe(" ");
    expect(logoutEscapeKey({
      row0: buf.getRowText(0, 0, 80), lastRowText: buf.getRowText(23, 0, 80), cursorOnInputField: false,
    })).toEqual({ bytes: " " });
  });

  test("功能鍵按鈕只留底列；返回手勢的 ← 就是「離開」，照送", () => {
    const buf = make();
    expect(functionKeyRows(buf.pageState, 24, false, buf.promptKind())).toEqual([23]);
    expect(navKeyBlockReason({ buf, conn: { isConnected: true } })).toBeNull();
  });
});

test("關掉之後（底列重畫）就不再算", () => {
  const buf = bufAt(listFx, "list", ZA + "\x1b[24;1H\x1b[0;34;46m" + u2b(" 文章列表 ") + "\x1b[0;30;47m (h)\x1b[m\x1b[K\x1b[9;1H");
  expect(buf.promptKind()).toBeNull();
});

test("主功能表上開著快速切換時跳看板：一個鍵都不送", () => {
  const buf = bufAt(menuFx, "menu", ZA);
  const sent = [];
  const hints = [];
  const queue = new CommandQueue({ send: (d) => sent.push(d) });
  const nav = new AidNavigation({ easyReading: { _enterFunctionMode() {} } },
    { flashListHint: (m) => hints.push(m), hideBackButton() {}, showBackButton() {} }, buf, queue);
  expect(nav.startBoard("Gossiping")).toBe(false);
  expect(sent).toEqual([]);
  expect(hints).toHaveLength(1);
});

// 我們自己按 Q 取 AID 的流程等的就是這個框。
test("按 Q 取 AID：讀得到；這篇沒有 AID 時也是明確答案，不必等到逾時", () => {
  const rowsOf = (buf) => Array.from({ length: 24 }, (_, y) => buf.getRowText(y, 0, 80));
  expect(postInfoAnswer(rowsOf(bufAt(listFx, "list", INFO)), 24)).toEqual({ info: { aid: "1giJk505", board: "Test" } });
  expect(postInfoAnswer(rowsOf(bufAt(listFx, "list", NO_AID)), 24)).toEqual({ info: null });
  expect(postInfoAnswer(rowsOf(bufAt(listFx, "list", ZA)), 24)).toBe(false);
});

describe("手機面板", () => {
  const PREFS = { mobilePostInfoActions: true, mobileAnyKeyContinue: true };
  test("文章資訊：新舊兩種收尾都有「複製網址／AID／分享／繼續」", () => {
    const old = promptPanelFromBuf(bufAt(infoFx, "info"), PREFS);
    const now = promptPanelFromBuf(bufAt(listFx, "list", INFO), PREFS);
    expect(old.kind).toBe("postInfo");
    expect(now.kind).toBe("postInfo");
    expect(now.items).toEqual(old.items);
  });
  test("快速切換、讀不到 AID 的文章資訊：不用面板蓋掉底列的選項", () => {
    expect(promptPanelFromBuf(bufAt(listFx, "list", ZA), PREFS)).toBeNull();
    expect(promptPanelFromBuf(bufAt(listFx, "list", NO_AID), PREFS)).toBeNull();
  });
});

describe("底列的認法：要素缺一就不認", () => {
  test.each([
    " 快速切換  (b)文章列表 (c)分類 (t)熱門 (f)我的最愛 (m)信箱            (←)離開  ",
    " 文章資訊  (Q)價格列表 (C)留言數列表 (V)推噓明細          (←)離開 (h)說明  ",
    " ★快速切換:  (b)文章列表 (c)分類 (t)熱門 (f)我的最愛 (m)信箱 (u)使用者名單 ",
  ])("認得：%s", (row) => expect(footerSelectCaption(row)).not.toBeNull());

  test.each([
    ["內文剛好以這幾個字開頭", "快速切換 看板的方法是按 Ctrl-Z"],
    ["只有 caption", " 文章資訊 "],
    ["離開鈕不在右端", " 文章資訊  (←)離開 之後再按一次 Q"],
    ["caption 不在行首", " 說明  文章資訊 (Q)價格列表 (←)離開 "],
    ["別的底列", " 文章列表  (y)回應 (X)留言 (^X)轉錄 (←)離開 (h)說明 "],
    ["空列", ""],
  ])("%s ⇒ 不認", (_n, row) => expect(footerSelectCaption(row)).toBeNull());
});
