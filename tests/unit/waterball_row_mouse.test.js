// 收到水球、還沒按任何鍵時（chat.c#chat_on_msg_deliver：outmsg 蓋掉底列，接著 vkey() 等一個鍵並丟掉）：
//  (1) 點列送的 ↑↓…⏎ 第一下被吃掉 ⇒ 開到別篇；水球關掉後 ★ 還留在底列、游標也還停在那裡；
//  (2) 底列指紋失效 ⇒ 精華區／分類根／信件列表的空白列、子選單的圖區又變成可點。
import { TermBuf } from "../../src/js/term_buf";
import { AnsiParser } from "../../src/js/ansi_parser";
import { ACT_ENTER, ACT_NONE } from "../../src/js/mouse_regions";
import { App } from "../../src/js/pttchrome";
import { AidNavigation } from "../../src/js/aid_navigation";
import { CommandQueue } from "../../src/js/command_queue";
import { isWaterballRow, markedCursorRow, KEY_ABSORB } from "../../src/js/waterball_row";
import { PROMPT_PENDING_HINT } from "../../src/js/serialized_op_gate";
import { ROW_ENTER_RETRY_HINT } from "../../src/js/row_enter_sync";
import { u2b } from "../../src/js/string_util";
import { loadBig5Tables } from "./helpers/load_big5_tables";
import essenceFx from "./fixtures/ptt_src_screens/essence.json";
import classListFx from "./fixtures/ptt_src_screens/class_list.json";
import mailFx from "./fixtures/ptt_src_screens/mail_list.json";
import listFx from "./fixtures/ptt_src_screens/article_list.json";
import helpFx from "./fixtures/ptt_src_screens/article_help.json";
import promptFx from "./fixtures/ptt_src_screens/search_prompts.json";

loadBig5Tables();

// outmsg 之後、vkey() 之前的 refresh：游標停在訊息後面（底列）。
const alertBytes = (rows, { color = "1;33;46", from = "carol", text = "在嗎" } = {}) =>
  "\x1b[" + rows + ";1H\x1b[" + color + "m" + u2b("★" + from) + "\x1b[0;1;37;45m " + u2b(text) + " \x1b[m\x1b[K";

function settleNow(buf) {
  buf.notify();
  clearTimeout(buf.timerUpdate);
  if (buf._settleTimer) clearTimeout(buf._settleTimer);
}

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
  settleNow(buf);
  return buf;
}

const keysOf = (bytes) => bytes.match(/\x1b\[(?:[A-D]|\d+~)|[^\x1b]/g) || [];

// 點一下，跟一個假 server 對話到兩邊都沒事做為止。server 每收到一段就回 reply(keys) 的位元組（空＝沒反應）。
// 回 { sent（送出的每一段）, hints }。沒反應的命令直接讓它逾時。
function clickRow(buf, row, reply = () => "") {
  const sent = [];
  const hints = [];
  const inbox = [];
  const send = (d) => { sent.push(d); inbox.push(d); };
  const timers = [];
  const queue = new CommandQueue({ send, setTimeout: (fn) => timers.push(fn), clearTimeout: (id) => { timers[id - 1] = null; } });
  const app = Object.assign(Object.create(App.prototype), {
    buf, commandQueue: queue, view: { _send: send, flashListHint: (m) => hints.push(m) },
  });
  const g = buf._resolveMouseRegionAt(40, row);
  app._sendRowEnter(g.row);
  const p = new AnsiParser(buf);
  while (inbox.length) {
    const bytes = reply(keysOf(inbox.shift()));
    if (bytes) {
      p.feed(bytes);
      settleNow(buf);
      queue.onSettle({}, {});
    }
    if (!inbox.length) timers.splice(0).forEach((fn) => fn && fn());
  }
  expect(queue.idle).toBe(true);
  expect(!!app.rowEnterSync).toBe(false);
  return { sent, hints };
}

// 列表那一層的 server：waiting ⇒ 第一個鍵拿去關水球。其餘的鍵進列表，處理完把游標放回第 row 列的記號上
// （col＝記號在第幾欄）。opened＝⏎ 開的那一列。
function listServer({ row, col, waiting }) {
  const s = { opened: null };
  s.reply = (keys) => {
    if (waiting) {
      waiting = false;
      keys = keys.slice(1);
    }
    if (!keys.length) return "";
    for (const k of keys) {
      if (k === "\r") s.opened = row;
      else if (k === "\x1b[A") row--;
      else if (k === "\x1b[B") row++;
      else if (k !== KEY_ABSORB) throw new Error("沒預期的鍵 " + JSON.stringify(k));
    }
    return "\x1b[" + (row + 1) + ";" + (col + 1) + "H";
  };
  return s;
}

const LISTS = [
  ["文章列表", listFx, "list"],
  ["信件列表", mailFx, "mail"],
  ["精華區", essenceFx, "menu"],
  ["分類看板根目錄", classListFx, "root"],
  ["主功能表", classListFx, classListFx.frames[0].name],
];

describe.each(LISTS)("%s：底列是水球時點項目", (_n, fx, name) => {
  const before = bufAt(fx, name);
  const cur = before.cur_y;
  const col = before.cur_x;
  const items = Array.from({ length: fx.rows - 2 }, (_, i) => i + 1).filter(
    (r) => before._resolveMouseRegionAt(40, r).action === ACT_ENTER,
  );

  test.each([
    ["還在等一個鍵", true],
    ["已經關掉（★ 還留著）", false],
  ])("%s ⇒ 開的就是點的那一列", (_w, waiting) => {
    expect(items.length).toBeGreaterThan(0);
    for (const r of items) {
      const buf = bufAt(fx, name, alertBytes(fx.rows));
      expect(buf.cur_y).toBe(fx.rows - 1);
      expect(markedCursorRow(buf)).toBe(cur);
      const server = listServer({ row: cur, col, waiting });
      const { sent, hints } = clickRow(buf, r, server.reply);
      expect(server.opened).toBe(r);
      expect(hints).toEqual([]);
      // 游標回到列表之前，方向鍵與 Enter 一個都不能送。
      expect(sent[0]).toBe(KEY_ABSORB + KEY_ABSORB);
    }
  });

  test("★ 還留著、但游標已經回到項目上 ⇒ 直接送，不必再等", () => {
    const buf = bufAt(fx, name, alertBytes(fx.rows) + "\x1b[" + (cur + 1) + ";" + (col + 1) + "H");
    const server = listServer({ row: cur, col, waiting: false });
    const { sent } = clickRow(buf, items[0], server.reply);
    expect(sent).toHaveLength(1);
    expect(server.opened).toBe(items[0]);
  });
});

test("沒有水球時照舊只送方向鍵＋Enter，不多墊鍵", () => {
  const buf = bufAt(listFx, "list");
  expect(clickRow(buf, buf.cur_y - 1).sent).toEqual(["\x1b[A\r"]);
});

// ipc.c 的系統廣播也用 outmsg 蓋底列，但不等鍵、也不是水球格式。
test("系統廣播蓋住底列：同樣先把游標叫回來", () => {
  const { cur_y: cur, cur_x: col } = bufAt(listFx, "list");
  const buf = bufAt(listFx, "list", "\x1b[" + listFx.rows + ";1H\x1b[1;37;45m" + u2b("系統即將維護") + "\x1b[m\x1b[K");
  const server = listServer({ row: cur, col, waiting: false });
  expect(clickRow(buf, cur - 2, server.reply).sent).toEqual([KEY_ABSORB + KEY_ABSORB, "\x1b[A\x1b[A\r"]);
  expect(server.opened).toBe(cur - 2);
});

// 列表上開著輸入提示時收到水球：outmsg 蓋掉底列、游標停在底列，列表與 `>` 還在 ⇒ 看起來跟一般列表一樣。
// ↑↓⏎ 會打進輸入欄（↑ 叫回上次輸入的字、⏎ 送出）。
describe("輸入到一半收到水球，點列表列 ⇒ 不可以把方向鍵或 Enter 送進輸入欄", () => {
  const PROMPTS = [
    ["選擇看板（提示在最上面）", promptFx, "board"],
    ["搜尋標題（提示整列被蓋掉）", promptFx, "title"],
  ];
  // vgetstring_sz：F12 不是可印字元 ⇒ 只響鈴，迴圈開頭把欄位重畫、游標放回去。
  const inputServer = ({ cur_y, cur_x }, waiting) => (keys) => {
    if (waiting) {
      waiting = false;
      keys = keys.slice(1);
    }
    if (!keys.length) return "";
    if (keys.some((k) => k !== KEY_ABSORB)) throw new Error("打進輸入欄了 " + JSON.stringify(keys));
    const at = "\x1b[" + (cur_y + 1) + ";" + (cur_x + 1) + "H";
    return at + "\x1b[0;30;47m" + " ".repeat(13) + "\x1b[m" + at;
  };

  test.each(PROMPTS.flatMap(([n, fx, f]) => [[n, "還在等一個鍵", fx, f, true], [n, "水球已經關掉", fx, f, false]]))(
    "%s，%s", (_n, _w, fx, name, waiting) => {
      const before = bufAt(fx, name);
      expect(before.promptKind()).toBe("input");
      const buf = bufAt(fx, name, alertBytes(fx.rows));
      expect(buf.promptKind()).toBeNull();
      const { sent, hints } = clickRow(buf, 4, inputServer(before, waiting));
      expect(sent).toEqual([KEY_ABSORB + KEY_ABSORB]);
      expect(hints).toEqual([PROMPT_PENDING_HINT]);
    });
});

test("游標一直沒回到列表上 ⇒ 停手，只送過 F12", () => {
  const cur = bufAt(listFx, "list").cur_y;
  const { sent, hints } = clickRow(bufAt(listFx, "list", alertBytes(listFx.rows)), cur - 2);
  expect(sent).toEqual([KEY_ABSORB + KEY_ABSORB]);
  expect(hints).toEqual([ROW_ENTER_RETRY_HINT]);
});

test("等待期間列表換過內容 ⇒ 不開（點的已經不是那一篇）", () => {
  const { cur_y: cur, cur_x: col } = bufAt(listFx, "list");
  const { sent, hints } = clickRow(bufAt(listFx, "list", alertBytes(listFx.rows)), cur - 2,
    () => "\x1b[" + (cur - 1) + ";20Hzzzz\x1b[" + (cur + 1) + ";" + (col + 1) + "H");
  expect(sent).toEqual([KEY_ABSORB + KEY_ABSORB]);
  expect(hints).toEqual([ROW_ENTER_RETRY_HINT]);
});

test("看不出游標在哪一列 ⇒ 一個鍵都不送", () => {
  const cur = bufAt(listFx, "list").cur_y;
  const noMark = "\x1b[" + (cur + 1) + ";1H  ";
  expect(clickRow(bufAt(listFx, "list", noMark + alertBytes(listFx.rows)), cur - 2).sent).toEqual([]);
  const twoMarks = "\x1b[" + cur + ";1H>";
  expect(clickRow(bufAt(listFx, "list", twoMarks + alertBytes(listFx.rows)), cur - 2).sent).toEqual([]);
});

// 說明選單：沒綁的鍵一律離開 ⇒ F12 會先跳回列表、後面的鍵開錯文章。
test("說明選單被水球蓋住：只送 Home，不送 F12、不執行任何一項", () => {
  const frame = helpFx.frames.find((f) => f.bytes.includes("(Help)")).name;
  const buf = bufAt(helpFx, frame, alertBytes(helpFx.rows));
  const sent = [];
  App.prototype._sendRowEnter.call({ buf, view: { _send: (d) => sent.push(d) } }, 5);
  expect(sent).toEqual(["\x1b[1~"]);

  // 水球關掉、游標已經回到第一項（★ 還留著）⇒ 照常執行點的那一項，還是不能有 F12。
  const back = bufAt(helpFx, frame, alertBytes(helpFx.rows) + "\x1b[3;1H");
  App.prototype._sendRowEnter.call({ buf: back, view: { _send: (d) => sent.push(d) } }, 4);
  expect(sent[1]).toBe("\x1b[B\x1b[B\r");
});

test.each([
  ["精華區", essenceFx, "menu", [1, 2, 5, 12]],
  ["分類看板根目錄", classListFx, "root", [1, 3, 12]],
  ["信件列表", mailFx, "mail", [1, 2, 20]],
])("%s：水球蓋住底列時，不是項目的列仍不可點", (_n, fx, name, rows) => {
  const pick = (b) => rows.filter((r) => b._resolveMouseRegionAt(40, r).action !== ACT_NONE);
  expect(pick(bufAt(fx, name))).toEqual([]);
  expect(pick(bufAt(fx, name, alertBytes(fx.rows)))).toEqual([]);
});

// 子選單的標題不是主功能表，平常靠底列狀態列認。
test("子選單：水球蓋住底列時，上半的圖區仍不可點、選單項照樣可點", () => {
  const title = "\x1b[1;1H\x1b[1;37;46m" + u2b("【個人設定】") + "\x1b[m";
  const first = classListFx.frames[0].name;
  const cur = bufAt(classListFx, first).cur_y;
  const at = (extra) => {
    const buf = bufAt(classListFx, first, title + "\x1b[" + (cur + 1) + ";21H" + extra);
    const act = (r) => buf._resolveMouseRegionAt(40, r).action;
    expect([2, 5, 9].map(act)).toEqual([ACT_NONE, ACT_NONE, ACT_NONE]);
    expect(act(cur)).toBe(ACT_ENTER);
  };
  at("");
  at(alertBytes(classListFx.rows));
});

describe("水球列的認法：要素缺一就不認", () => {
  const rowOf = (bytes) => isWaterballRow(bufAt(listFx, "list", bytes), listFx.rows - 1);
  const raw = (s) => "\x1b[" + listFx.rows + ";1H\x1b[K" + s + "\x1b[m\x1b[K";
  const NAME = "\x1b[1;33;46m" + u2b("★carol");
  const TEXT = "\x1b[0;1;37;45m " + u2b("在嗎") + " ";

  test("對照組：一般、自己的小天使、第二段沒有粗體、長到貼齊右邊", () => {
    expect(rowOf(alertBytes(listFx.rows))).toBe(true);
    expect(rowOf(alertBytes(listFx.rows, { color: "1;37;46", from: "暱稱小天使" }))).toBe(true);
    expect(rowOf(raw(NAME + "\x1b[0;37;45m " + u2b("在嗎") + " "))).toBe(true);
    expect(rowOf(alertBytes(listFx.rows, { text: "a".repeat(listFx.cols - 9) }))).toBe(true);
  });

  test.each([
    ["一般底列", ""],
    ["不是 ★", raw("\x1b[1;33;46m" + u2b("◆carol") + TEXT)],
    ["★ 不在列首", raw(" " + NAME + TEXT)],
    ["沒有寄件人", raw("\x1b[1;33;46m" + u2b("★") + TEXT)],
    ["寄件人那段換底色", raw("\x1b[1;33;44m" + u2b("★carol") + TEXT)],
    ["沒有內文", raw(NAME)],
    ["內文那段換底色", raw(NAME + "\x1b[1;37;44m " + u2b("在嗎") + " ")],
    ["內文前面沒有空白", raw(NAME + "\x1b[0;1;37;45m" + u2b("在嗎") + " ")],
    ["後面還有別的字", raw(NAME + TEXT + "\x1b[m abc")],
  ])("%s ⇒ 不認", (_n, bytes) => {
    expect(rowOf(bytes)).toBe(false);
  });
});

// 主功能表上從儀表板／分享連結跳看板送 `s<板名>⏎`：s 被水球吃掉 ⇒ 板名逐字變成選單快捷鍵、⏎ 執行某一項。
test.each([
  ["有水球", true, KEY_ABSORB + KEY_ABSORB + "sGossiping\r"],
  ["沒有水球", false, "sGossiping\r"],
])("主功能表跳看板，%s", (_n, covered, expected) => {
  const buf = bufAt(classListFx, classListFx.frames[0].name, covered ? alertBytes(classListFx.rows) : "");
  const sent = [];
  const queue = new CommandQueue({ send: (d) => sent.push(d) });
  const core = { easyReading: { _enterFunctionMode() {} } };
  const view = { flashListHint() {}, hideBackButton() {}, showBackButton() {} };
  const nav = new AidNavigation(core, view, buf, queue);
  expect(nav.startBoard("Gossiping")).toBe(true);
  expect(sent[0]).toBe(expected + "\f");
  queue.flush();
});
