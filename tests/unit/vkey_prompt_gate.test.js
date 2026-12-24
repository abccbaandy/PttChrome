// PTT 用單鍵 vkey 等使用者回答、又不是反白輸入欄的畫面：上面留著的列表／選單是殘影，滑鼠與替使用者
// 送鍵的入口都不可以送（鍵會被當成答案，剩下的落在收掉之後的畫面上）。
//
// 評分選單（mbbsd/bbs.c#vote_post_prompt，按 % ）：⏎／空白／1＝推、2＝噓、0＝取消評分、v／V／3＝明細，
// 其他鍵（含方向鍵、PgUp／PgDn）取消並 FULLUPDATE 回原畫面。游標停在底列的選單上 ⇒ 點列表列送的是
// 「↑×(底列到那一列)＋⏎」：第一個 ↑ 收掉選單，其餘從列表真正的游標往上走，⏎ 開錯文章。
//
// 舊版一對一水球名單（wmsg.c#ofo_my_write，row 0「丟<id>:」等 vkey）：↑／^T、↓／^R 換人，← 離開，
// 其他鍵（PgUp／PgDn、字母…）一律開始回覆目前那位，可印的字直接成為訊息的第一個字。
//
// 多行文字區（vtuikit.c#vtextarea；新留言系統的 bbs.c#comment，另有檢舉理由、修改留言、投票意見）：游標停在已打文字後面的
// 普通空白上，不是反白輸入欄；↑ 在草稿裡移動、⏎ 換行、← 移動游標。畫面照 push_screen.js 檔頭的序列手建。
import fs from "node:fs";
import path from "node:path";
import { TermBuf } from "../../src/js/term_buf";
import { AnsiParser } from "../../src/js/ansi_parser";
import { App } from "../../src/js/pttchrome";
import { AidNavigation } from "../../src/js/aid_navigation";
import { CommandQueue } from "../../src/js/command_queue";
import { submitSearch, submitBlockedHint, PROMPT_PENDING_HINT } from "../../src/js/article_search";
import { functionKeyOnly, functionKeyRows } from "../../src/js/footer_keys";
import { computeAnnotations } from "../../src/js/screen_annotations";
import { navKeyBlockReason } from "../../src/js/nav_key_gate";
import { bottomPromptShown } from "../../src/js/status_hint";
import { u2b } from "../../src/js/string_util";
import { loadBig5Tables } from "./helpers/load_big5_tables";

loadBig5Tables();

const load = (dir, name) =>
  JSON.parse(fs.readFileSync(path.join(process.cwd(), "tests/unit/fixtures", dir, name + ".json"), "utf8"));
const pushFlow = load("ptt_src_screens", "push_flow");
const waterballOfo = load("ptt_src_screens_legacy", "waterball_ofo_c161c6c");

// 依序餵到名為 name 的那一幀（每幀 notify，pageState 照真的連線黏著），再接 extra。
function bufAt(fx, name, extra) {
  const buf = new TermBuf(fx.cols, fx.rows);
  buf.setView({
    update() {},
    updateCursorPos() {},
    refreshCursorVisibility() {},
    applyCursorHighlight() {},
    blinkOn: false,
  });
  buf.useMouseBrowsing = false;
  const parser = new AnsiParser(buf);
  const feed = (bytes) => {
    parser.feed(bytes);
    buf.notify();
    clearTimeout(buf.timerUpdate);
    if (buf._settleTimer) clearTimeout(buf._settleTimer);
  };
  for (const f of fx.frames.slice(0, fx.frames.findIndex((x) => x.name === name) + 1)) feed(f.bytes);
  if (extra) feed(extra);
  buf.useMouseBrowsing = true;
  return buf;
}

// vote_post_prompt 的 move(b_lines, 0); clrtoeol(); outs(…)，顏色照原始碼。
const ratingBytes = (downvote, details) =>
  u2b(
    "\x1b[24;1H\x1b[K\x1b[1m您覺得這篇文章 \x1b[1;33m1.\x1b[m值得推薦(推) " +
      (downvote ? "\x1b[1;31m2.\x1b[m不喜歡(噓) " : "") +
      "\x1b[1;37m0.\x1b[m取消評分 " +
      (details ? "\x1b[1;36mV.\x1b[m評分明細 " : "") +
      "[1]? ",
  );

// 走真的 App 滑鼠入口，回傳送出去的東西（點每一列、滾輪、中鍵）。
function mouseSends(buf) {
  const sent = [];
  const app = Object.create(App.prototype);
  Object.assign(app, {
    modalShown: false,
    conn: { isConnected: true },
    buf,
    aidNavigation: { active: false },
    easyReading: { _onMouseClick() {} },
    mouseButtons: { syncFromButtons() {}, right: false, left: false },
    CmdHandler: { setAttribute() {} },
    _onUploadLayer: () => false,
    mouseGates: () => ({ wheel: true, wheelSmoothScroll: false, middleClick: 2 }),
    view: { useEasyReadingMode: false, _send: (s) => sent.push(s), flashListHint() {} },
    setBBSCmd: (cmd) => sent.push(cmd),
  });
  const clicks = {};
  for (let y = 0; y < buf.rows; ++y) {
    for (const x of [0, 40]) {
      buf.onMouse_move(x, y);
      app.onMouse_click({ defaultPrevented: false, preventDefault() {} });
      if (sent.length) clicks[y + "," + x] = sent.splice(0).join("");
    }
  }
  // real-input: tests/e2e/offline/mouse.offline.spec.js
  app.mouse_scroll({ deltaX: 0, deltaY: 120, buttons: 0, preventDefault() {}, stopPropagation() {} });
  const wheel = sent.splice(0);
  app.middleMouse_down({ button: 1, target: null });
  return { clicks, wheel, middle: sent.splice(0) };
}
const NOTHING = { clicks: {}, wheel: [], middle: [] };

// 替使用者送的多步序列（換板、搜尋、AID 跳文）。
function serializedSends(buf) {
  const sent = [];
  const queue = new CommandQueue({ send: (d) => sent.push(d), setTimeout: () => 0, clearTimeout: () => {} });
  const core = { buf, commandQueue: queue, activeListSession: () => null };
  const started = [submitSearch(core, "board", "Movie"), submitSearch(core, "title", "測試")];
  const begin = vi.fn();
  buf.startedEasyReading = true;
  const nav = Object.assign(Object.create(AidNavigation.prototype), {
    active: false,
    _termBuf: buf,
    _hint() {},
    _begin: begin,
    _pagerContext: () => "reading",
  });
  nav.startBoard("Test", {});
  return { started, sent, aid: begin.mock.calls.length, hint: submitBlockedHint(core) };
}
const BLOCKED = { started: [false, false], sent: [], aid: 0, hint: PROMPT_PENDING_HINT };

describe("對照組：文章列表", () => {
  test("點游標那一列送 ⏎、點別列送 ↑↓＋⏎；滾輪、中鍵、換板都送得出去", () => {
    const buf = bufAt(pushFlow, "list");
    const y = buf.cur_y;
    const s = mouseSends(buf);
    expect(s.clicks[y + ",40"]).toBe("\r");
    expect(s.clicks[y - 1 + ",40"]).toBe("\x1b[A\r");
    expect(s.wheel).toEqual(["doPageDown"]);
    expect(s.middle).toEqual(["\x1b[D"]);
    expect(serializedSends(buf).sent[0]).toBe("s\f");
  });
});

describe("評分選單（%）開著", () => {
  const MENUS = [
    ["一般", ratingBytes(true, true)],
    ["不開放噓", ratingBytes(false, true)],
    ["沒有評分明細", ratingBytes(true, false)],
  ];

  test.each(MENUS)("%s：點列、滾輪、中鍵都不送", (_n, bytes) => {
    const buf = bufAt(pushFlow, "list", bytes);
    expect(buf.pageState).toBe(2); // 黏在列表
    expect(buf.isCursorOnInputField()).toBe(false);
    expect(mouseSends(buf)).toEqual(NOTHING);
    expect(buf.promptKind()).toBe("ratingMenu");
  });

  test.each(MENUS)("%s：換板、搜尋、AID 跳文不出發，提示先完成輸入", (_n, bytes) => {
    expect(serializedSends(bufAt(pushFlow, "list", bytes))).toEqual(BLOCKED);
  });

  test("文章裡按 %：左側退出帶、翻頁區也不送", () => {
    const buf = bufAt(pushFlow, "article", ratingBytes(true, true));
    expect(buf.pageState).toBe(3);
    expect(mouseSends(buf)).toEqual(NOTHING);
  });

  test("功能鍵按鈕只掃選單自己那一列（[1] 留著），row 1 的列表殘影不掃", () => {
    const buf = bufAt(pushFlow, "list", ratingBytes(true, true));
    expect(functionKeyRows(buf.pageState, buf.rows, buf.isMenuScreen(), buf.promptKind())).toEqual([23]);
  });

  test("返回手勢的 ← 照送：這個選單收到它是取消", () => {
    const buf = bufAt(pushFlow, "list", ratingBytes(true, true));
    expect(navKeyBlockReason({ modalShown: false, conn: { isConnected: true }, buf })).toBe(null);
  });
});

describe("舊版一對一水球名單（還在選人）", () => {
  const NAMES = ["ofo-1", "ofo-2", "ofo-3"];

  test("對照組：名單開之前的主功能表，滾輪與中鍵照送", () => {
    const buf = bufAt(waterballOfo, "menu");
    expect(buf.promptKind()).toBeNull();
    expect(mouseSends(buf)).toMatchObject({ wheel: ["doPageDown"], middle: ["\x1b[D"] });
  });

  test.each(NAMES)("%s：點列、滾輪、中鍵都不送", (name) => {
    const buf = bufAt(waterballOfo, name);
    expect(buf.isCursorOnInputField()).toBe(false);
    expect(mouseSends(buf)).toEqual(NOTHING);
    expect(buf.promptKind()).toBe("ofoReply");
  });

  test.each(NAMES)("%s：換板、搜尋、AID 跳文不出發，提示先完成輸入", (name) => {
    expect(serializedSends(bufAt(waterballOfo, name))).toEqual(BLOCKED);
  });

  test("底列殘留的功能鍵一顆都不掃", () => {
    const buf = bufAt(waterballOfo, "ofo-1");
    expect(functionKeyRows(buf.pageState, buf.rows, buf.isMenuScreen(), buf.promptKind())).toBeNull();
  });

  test("返回手勢的 ← 照送（離開名單）；提示留在底部，不蓋住畫面上方的名單", () => {
    const buf = bufAt(waterballOfo, "ofo-1");
    expect(navKeyBlockReason({ modalShown: false, conn: { isConnected: true }, buf })).toBe(null);
    expect(bottomPromptShown(buf)).toBe(false);
  });
});

describe("新留言系統的多行文字區（游標在已打文字後面）", () => {
  const AREA = u2b(
    "\x1b[21;1H\x1b[K請輸入留言 (Enter換行, ^Y刪行, ^X送出, ^C取消)" +
      "\x1b[22;1H\x1b[Ktestuser: 第一行\x1b[23;1H\x1b[K\x1b[24;1H\x1b[K 留言 \x1b[22;17H",
  );

  test.each(["list", "article"])("從 %s 開的：點列、滾輪、中鍵都不送", (from) => {
    const buf = bufAt(pushFlow, from, AREA);
    expect(buf.isCursorOnInputField()).toBe(false);
    expect(mouseSends(buf)).toEqual(NOTHING);
    expect(buf.promptKind()).toBe("textArea");
  });

  test("換板、搜尋、AID 跳文不出發，提示先完成輸入", () => {
    expect(serializedSends(bufAt(pushFlow, "list", AREA))).toEqual(BLOCKED);
  });

  // vta_draw 的底列（vs_cmd_bar，指令表 multiline_cmds）。
  const FOOTER = "\x1b[24;1H\x1b[K 留言 1/15  (^X)送出 (Enter)換行 (↑↓)移動 (^K)刪至行尾 (^Y)刪段 (^Z)說明 (^C)放棄 \x1b[22;17H";
  const fnKeysOf = (buf) => {
    const kind = buf.promptKind();
    const sent = [];
    const { annotations } = computeAnnotations(
      buf.lines,
      {
        pageState: buf.pageState,
        functionKeyRows: functionKeyRows(buf.pageState, buf.rows, buf.isMenuScreen(), kind),
        functionKeyOnly: functionKeyOnly(kind),
        onFunctionKey: (bytes) => sent.push(bytes),
      },
      null, false, {}, {}, {}, null, null,
    );
    const keys = [];
    annotations.forEach((a, y) => a && a.fnKeys && a.fnKeys.forEach((k) => keys.push([y, k.label, k.onClick])));
    return { keys, sent };
  };

  test.each(["list", "article"])("從 %s 開的：底列只有送出、放棄可以點；上方殘留的功能鍵一顆都不掃", (from) => {
    const buf = bufAt(pushFlow, from, AREA + u2b(FOOTER));
    expect(buf.promptKind()).toBe("textArea");
    const { keys, sent } = fnKeysOf(buf);
    expect(keys.map(([y, label]) => [y, label])).toEqual([[23, "(^X)"], [23, "(^C)"]]);
    keys.forEach(([, , click]) => click());
    expect(sent).toEqual(["\x18", "\x03"]);
  });

  test("按了送出、PTT 再問一次：Y／S／N… 都不是按鈕（要按 Enter 的輸入欄）", () => {
    const ask = "\x1b[24;1H\x1b[K確定要送出嗎? (Y/S)送出 [N/E]繼續編輯 (Q/A)放棄: ";
    for (const field of ["", "\x1b[7m  \x1b[m\x1b[24;51H"])
      expect(fnKeysOf(bufAt(pushFlow, "list", AREA + u2b(ask + field))).keys).toEqual([]);
    expect(bufAt(pushFlow, "list", AREA + u2b(ask + "\x1b[30;47m  \x1b[m\x1b[24;51H")).promptKind()).toBe("input");
  });

  // REGRESSION（自己架的 PTT 上抓到的）：文字區的字是反白的，剛開還沒打字、或游標移進已打的字裡時，
  // 游標那格跟輸入欄一樣 ⇒ 曾被當成一般輸入欄，底列整排都變成按鈕。
  test.each([
    ["還沒打字", "\x1b[22;1H\x1b[Ktestuser: \x1b[0;30;47m \x1b[0;1;30m________\x1b[m\x1b[22;11H"],
    ["游標移進已打的字裡", "\x1b[22;1H\x1b[Ktestuser: \x1b[0;30;47mhello\x1b[m \x1b[0;1;30m____\x1b[m\x1b[22;13H"],
  ])("%s：照樣是多行文字區，只有送出、放棄可以點", (_n, row) => {
    const buf = bufAt(pushFlow, "article", AREA + u2b(FOOTER + row));
    expect(buf.isCursorOnInputField()).toBe(true);
    expect(buf.promptKind()).toBe("textArea");
    expect(fnKeysOf(buf).keys.map(([, label]) => label)).toEqual(["(^X)", "(^C)"]);
    expect(mouseSends(buf)).toEqual(NOTHING);
  });

  test("認不出底列 ⇒ 沒有按鈕", () => {
    expect(fnKeysOf(bufAt(pushFlow, "list", AREA)).keys).toEqual([]);
  });

  test("其他提問不受限制：null ＝整列照舊", () => {
    for (const kind of [null, "typeMenu", "ratingMenu", "footerSelect", "input"]) expect(functionKeyOnly(kind)).toBeNull();
  });

  test("返回手勢不送 ←：在這裡是移動草稿裡的游標，不是離開", () => {
    const buf = bufAt(pushFlow, "list", AREA);
    expect(navKeyBlockReason({ modalShown: false, conn: { isConnected: true }, buf })).toBe("textArea");
  });

  // 同一個 vtextarea 的其他三個用途：提示字不是「請輸入留言」，按鍵說明一樣。畫面照原始碼手建。
  const KEYS = "(Enter換行, ^Y刪行, ^X送出, ^C取消)";
  const area = ([row0, title, keys, caption]) =>
    u2b(
      "\x1b[H\x1b[2J" + row0 + "\x1b[3;1H文章: [問卦] 測試" +
        "\x1b[21;1H\x1b[K\x1b[1;36m" + title + "\x1b[m " + keys +
        "\x1b[22;1H\x1b[K  第一行打到一半\x1b[23;1H\x1b[K\x1b[24;1H\x1b[K" + caption + "\x1b[22;17H",
    );
  const OTHERS = [
    ["檢舉理由（bbs.c#report_post）", " 檢舉文章  Test", "請輸入檢舉理由", KEYS, " 檢舉理由 "],
    ["修改留言（psb.c#pvcm_cmd_edit）", " 留言管理  Test", "請編輯留言內容", KEYS, " 修改留言 "],
    [
      "投票意見（poll.c）", " 投票箱", "請問您對這次投票有什麼寶貴的意見？(最多三行)",
      "(Enter換行, ^Y刪行, ^X送出)", " 投票意見 ",
    ],
  ].flatMap(([name, ...screen]) => ["list", "article"].map((from) => [name, from, screen]));

  test.each(OTHERS)("%s，從 %s 開的：滑鼠、換板／搜尋／跳文、返回手勢都不送", (_n, from, screen) => {
    const buf = bufAt(pushFlow, from, area(screen));
    expect(buf.isCursorOnInputField()).toBe(false);
    expect(mouseSends(buf)).toEqual(NOTHING);
    expect(serializedSends(buf)).toEqual(BLOCKED);
    expect(navKeyBlockReason({ modalShown: false, conn: { isConnected: true }, buf })).toBe("textArea");
  });
});
