// 一鍵登出（src/js/logout_session.js）。鎖的是「送出去的 byte 序列」與「什麼時候停手」：
//   - 走 PTT 正常流程：（逃回主選單）→ G⏎ → y⏎ → 任意鍵，連線由 server 關；
//     **從不自己關線**（session 根本拿不到 conn，只有 queue）。
//   - 每一步以畫面內容確認才送下一鍵；認不出的畫面停手，不盲送 G / y。
//   - 已在主選單不送 ←（主選單的 ← 只把游標移到 Goodbye）。
// pttbbs 出處見 logout_session.js 檔頭（menu.c:1354、xyz.c:59-85、mbbsd.c:187-209）。
import {
  LogoutSession,
  logoutEscapeKey,
  isGoodbyeConfirm,
  isAnyKeyPause,
  KEY_GOODBYE,
  KEY_CONFIRM,
  MAX_ESCAPE_STEPS,
} from "../../src/js/logout_session";
import { serializedOpHint, PROMPT_PENDING_HINT } from "../../src/js/serialized_op_gate";
import { TermBuf } from "../../src/js/term_buf";

const ROWS = 24;
const blank = () => Array.from({ length: ROWS }, () => "");

function screen({ row0 = "", last = "", secondLast = "", input = false, extra = "" } = {}) {
  const rows = blank();
  rows[0] = row0;
  rows[1] = extra;
  rows[ROWS - 2] = secondLast;
  rows[ROWS - 1] = last;
  return { rows, input };
}

const ARTICLE = screen({
  row0: " 作者  someone (某人)                                  看板  Test",
  last: "  瀏覽 第 1/2 頁 ( 50%)  目前顯示: 第 01~22 行  (y)回應(X%)推文(h)說明(←)離開",
});
const LIST = screen({
  row0: "【板主:someone】                  看板《Test》",
  last: " 文章選讀  (y)回應(X)推文(^X)轉錄 (=[]<>)相關主題(/?a)找標題/作者 (b)進板畫面",
});
const MAIN_MENU = screen({ row0: "【主功能表】                    批踢踢實業坊" });
const CONFIRM = screen({
  row0: "【主功能表】                    批踢踢實業坊",
  secondLast: "您確定要離開【 批踢踢實業坊 】嗎(Y/N)？[N] ",
  input: true,
});
const STAY = screen({
  row0: "",
  last: " ◆ 此次停留時間: 0 小時 12 分                                  [按任意鍵繼續]",
});
// pttbbs mbbsd/bbs.c#do_reply：getdata(b_lines - 1, …) ⇒ prompt 在倒數第 2 列，
// 最後一列仍是文章的 pmore 狀態列（看起來像「在文章裡」，但游標在輸入欄）。
const REPLY_PROMPT = screen({
  row0: ARTICLE.rows[0],
  secondLast: "▲ 回應至 (F)看板 (M)作者信箱 (B)二者皆是 (Q)取消？[F] ",
  last: ARTICLE.rows[ROWS - 1],
  input: true,
});

// vtuikit.c#vtextarea（留言、檢舉理由…）：提示列在上、游標在下面的文字區，底列是空的。
const TEXT_AREA = {
  ...screen({ row0: ARTICLE.rows[0] }),
  curY: 18,
};
TEXT_AREA.rows[17] = "請輸入留言 (Enter換行, ^Y刪行, ^X送出, ^C取消)";
// 文字區按 ^C 後的 vans（底列，游標也在底列）；空答案（^C）＝N ⇒ 回到文字區。
const GIVE_UP = { ...TEXT_AREA, input: true, curY: ROWS - 1, rows: TEXT_AREA.rows.slice() };
GIVE_UP.rows[ROWS - 1] = "確定要放棄嗎？[y/N]: ";

function makeHarness(initial) {
  const buf = {
    rows: ROWS,
    cols: 80,
    get cur_y() {
      return this.cur.curY || 0;
    },
    isChatWindowNow: () => false,
    promptKind: TermBuf.prototype.promptKind,
    _isTextArea: TermBuf.prototype._isTextArea,
    _isAnyKeyAgrees: TermBuf.prototype._isAnyKeyAgrees,
    cur: initial,
    getRowText(r, _start, end) {
      // 只問列首兩格（一個全形字）時別給整列（term_buf#_isTextArea 先看列首）。
      const row = this.cur.rows[r] || "";
      return end === 2 ? row.slice(0, 1) : row;
    },
    isCursorOnInputField() {
      return !!this.cur.input;
    },
  };
  const sent = [];
  const queue = {
    cmds: [],
    enqueue(cmd) {
      this.cmds.push(cmd);
      sent.push(cmd.keys);
    },
    get current() {
      return this.cmds[this.cmds.length - 1];
    },
  };
  const hints = [];
  const core = {
    isConnected: () => true,
    autoLogin: { stop: vi.fn() },
    easyReading: { _enterFunctionMode: vi.fn() },
    listSession: { beginExternalNavigation: vi.fn() },
    boardListSession: { beginExternalNavigation: vi.fn() },
  };
  const view = { flashListHint: (m) => hints.push(m), hideListHint: vi.fn() };
  const session = new LogoutSession(core, view, buf, queue);
  core.logout = session;
  // server 回了一幀 next：設好畫面，交給 in-flight 命令的 expect 判。
  const respond = (next) => {
    const cmd = queue.current;
    buf.cur = next;
    const facts = { rowTexts: next.rows.slice(), rows: ROWS };
    const r = cmd.expect(null, facts);
    if (r) cmd.onDone(r);
    return r;
  };
  // 逾時／probe 之後仍不符 ⇒ queue 回報 miss。
  const miss = () => queue.current.onFail("miss");
  return { buf, queue, sent, hints, view, core, session, respond, miss };
}

describe("純函式", () => {
  test("主選單 ⇒ 不送逃生鍵", () => {
    expect(logoutEscapeKey({ row0: MAIN_MENU.rows[0] })).toEqual({ menu: true });
  });
  test("輸入欄 ⇒ ^C；按任意鍵 ⇒ 空白；其餘 ⇒ ←", () => {
    expect(logoutEscapeKey({ row0: "x", lastRowText: "", cursorOnInputField: true })).toEqual({ bytes: "\x03" });
    expect(logoutEscapeKey({ row0: "x", lastRowText: STAY.rows[ROWS - 1] })).toEqual({ bytes: " " });
    expect(logoutEscapeKey({ row0: "x", lastRowText: "隨便" })).toEqual({ bytes: "\x1b[D" });
  });
  test("輸入欄的空答案會照預設做事（(Y/n)）⇒ 不送 ^C", () => {
    const k = logoutEscapeKey({ row0: "x", lastRowText: "隨便", cursorOnInputField: true, inputPromptText: "收入看板文摘?(Y/n)" });
    expect(k.bytes).not.toBe("\x03");
  });
  test("離站確認列在最後兩列之一", () => {
    expect(isGoodbyeConfirm(CONFIRM.rows)).toBe(true);
    expect(isGoodbyeConfirm(MAIN_MENU.rows)).toBe(false);
  });
  test("停留時間橫幅是 pressanykey", () => {
    expect(isAnyKeyPause(STAY.rows[ROWS - 1])).toBe(true);
    expect(isAnyKeyPause(LIST.rows[ROWS - 1])).toBe(false);
  });
});

describe("完整流程", () => {
  test("文章 → 列表 → 主選單 → G⏎ → y⏎ → 空白，最後一鍵等 server 關線", () => {
    const h = makeHarness(ARTICLE);
    expect(h.session.start()).toBe(true);
    expect(h.core.autoLogin.stop).toHaveBeenCalled();
    expect(h.core.easyReading._enterFunctionMode).toHaveBeenCalled();
    expect(h.core.listSession.beginExternalNavigation).toHaveBeenCalled();
    expect(serializedOpHint(h.core)).toBe("登出中，請稍候…");

    h.respond(LIST);
    h.respond(MAIN_MENU);
    h.respond(CONFIRM);
    h.respond(STAY);
    expect(h.sent).toEqual(["\x1b[D", "\x1b[D", KEY_GOODBYE, KEY_CONFIRM, " "]);
    // 逃生步驟附 \f 取整幀；最後一鍵不 probe（線會被關，\f 沒有意義）。
    expect(h.queue.cmds[0].fullRepaint).toBe(true);
    expect(h.queue.current.probe).toBe(false);
    expect(h.session.awaitingClose).toBe(true);

    // 「登出中…」要顯示 8 秒，登出多半一秒就好 ⇒ 關線時收掉，不疊在「已登出」上。
    expect(h.view.hideListHint).not.toHaveBeenCalled();
    expect(h.session.onConnectionClosed()).toEqual({ loggedOut: true, quitApp: false, switchTo: "" });
    expect(h.view.hideListHint).toHaveBeenCalledWith("登出中，請稍候…");
    expect(h.session.active).toBe(false);
    expect(serializedOpHint(h.core)).toBe(null);
  });

  test("「登出並關閉 App」：同一組 byte，server 關線後回報 quitApp", () => {
    const h = makeHarness(MAIN_MENU);
    expect(h.session.start({ quitApp: true })).toBe(true);
    h.respond(CONFIRM);
    h.respond(STAY);
    expect(h.sent).toEqual([KEY_GOODBYE, KEY_CONFIRM, " "]);
    expect(h.session.onConnectionClosed()).toEqual({ loggedOut: true, quitApp: true, switchTo: "" });
    // 用過就清：下一次（重連後）的斷線不會再關 App。
    expect(h.session.onConnectionClosed()).toEqual({ loggedOut: false, quitApp: false, switchTo: "" });
  });

  test("已在主選單 ⇒ 第一鍵就是 G⏎（不送 ←）", () => {
    const h = makeHarness(MAIN_MENU);
    h.session.start();
    expect(h.sent).toEqual([KEY_GOODBYE]);
  });

  test("停在輸入欄 ⇒ 先送 ^C 取消，不是 ←", () => {
    const h = makeHarness(REPLY_PROMPT);
    h.session.start();
    expect(h.sent).toEqual(["\x03"]);
  });

  test("站方多一個 pressanykey ⇒ 再送一次空白", () => {
    const h = makeHarness(MAIN_MENU);
    h.session.start();
    h.respond(CONFIRM);
    h.respond(STAY);
    h.respond(STAY);
    expect(h.sent).toEqual([KEY_GOODBYE, KEY_CONFIRM, " ", " "]);
  });
});

describe("停手條件（不盲送）", () => {
  test("畫面沒變（編輯器裡 ← 只移游標）⇒ 失敗停手，不送 G", () => {
    const h = makeHarness(ARTICLE);
    h.session.start();
    expect(h.respond(ARTICLE)).toBe(false);
    h.miss();
    expect(h.sent).toEqual(["\x1b[D"]);
    expect(h.session.active).toBe(false);
    expect(h.hints.some((m) => m.indexOf("登出失敗") === 0)).toBe(true);
  });

  // menu.c#menu_cmd_left：信箱超過上限時郵件選單的 ← 只會 vmsg「…超出上限, 請整理」再把游標
  // 移到 (R)ead ⇒ 永遠離不開信箱。看到那則 vmsg 就停手並講原因（不送空白再繞一圈）。
  test("REGRESSION：信箱超過上限的 vmsg ⇒ 當場停手並說明，不再送鍵", () => {
    const h = makeHarness(screen({ row0: "【電子郵件】", extra: "  (R)ead 我的信箱" }));
    h.session.start();
    h.respond(screen({
      row0: "【電子郵件】",
      extra: "  (R)ead 我的信箱",
      last: " ◆ 您保存信件數目 1600 遠超出上限 100, 請整理                [按任意鍵繼續]",
    }));
    expect(h.session.active).toBe(false);
    expect(h.sent).toEqual(["\x1b[D"]);
    expect(h.hints.some((m) => m.includes("信箱") && m.includes("上限"))).toBe(true);
  });

  test("一直退不回主選單 ⇒ 到上限停手", () => {
    const h = makeHarness(ARTICLE);
    h.session.start();
    for (let i = 0; i < MAX_ESCAPE_STEPS + 2 && h.session.active; ++i) {
      h.respond(screen({ row0: "郵件選單 " + i, extra: String(i) }));
    }
    expect(h.session.active).toBe(false);
    expect(h.sent.length).toBe(MAX_ESCAPE_STEPS);
    expect(h.sent).not.toContain(KEY_GOODBYE);
  });

  test("「登出並關閉 App」中途失敗 ⇒ 之後的斷線不關 App（停在原生畫面讓使用者處理）", () => {
    const h = makeHarness(ARTICLE);
    h.session.start({ quitApp: true });
    expect(h.respond(ARTICLE)).toBe(false);
    h.miss();
    expect(h.session.active).toBe(false);
    expect(h.session.quitApp).toBe(false);
    expect(h.session.onConnectionClosed()).toEqual({ loggedOut: false, quitApp: false, switchTo: "" });
  });

  test("換帳號：PTT 關線才交出要換成誰；中途失敗 ⇒ 忘掉，之後的斷線不換", () => {
    const h = makeHarness(ARTICLE);
    h.session.start({ switchTo: "bob" });
    h.session.awaitingClose = true;
    expect(h.session.onConnectionClosed()).toEqual({ loggedOut: true, quitApp: false, switchTo: "bob" });
    const f = makeHarness(ARTICLE);
    f.session.start({ switchTo: "bob" });
    expect(f.respond(ARTICLE)).toBe(false);
    f.miss();
    f.session.start();
    f.session.awaitingClose = true;
    expect(f.session.onConnectionClosed()).toEqual({ loggedOut: true, quitApp: false, switchTo: "" });
  });

  test("中途斷線（還沒等關線）⇒ 不關 App", () => {
    const h = makeHarness(ARTICLE);
    h.session.start({ quitApp: true });
    expect(h.session.onConnectionClosed()).toEqual({ loggedOut: false, quitApp: false, switchTo: "" });
  });

  test("停在多行文字區（草稿還沒送）⇒ 一個鍵都不送、什麼都不動，請使用者先完成或取消", () => {
    const h = makeHarness(TEXT_AREA);
    expect(h.session.start()).toBe(false);
    expect(h.sent).toEqual([]);
    expect(h.session.active).toBe(false);
    expect(h.core.easyReading._enterFunctionMode).not.toHaveBeenCalled();
    expect(h.core.autoLogin.stop).not.toHaveBeenCalled();
    expect(h.hints).toEqual([PROMPT_PENDING_HINT]);
  });

  test("「確定要放棄嗎？[y/N]」⇒ ^C 回到草稿就停手，不在草稿裡移游標", () => {
    const h = makeHarness(GIVE_UP);
    h.session.start();
    h.respond(TEXT_AREA);
    expect(h.sent).toEqual(["\x03"]);
    expect(h.session.active).toBe(false);
    expect(h.hints.pop()).toContain(PROMPT_PENDING_HINT);
  });

  test("G⏎ 之後沒出現確認列 ⇒ 不送 y", () => {
    const h = makeHarness(MAIN_MENU);
    h.session.start();
    expect(h.respond(MAIN_MENU)).toBe(false);
    h.miss();
    expect(h.sent).toEqual([KEY_GOODBYE]);
    expect(h.session.active).toBe(false);
  });

  test("確認列文字對、但游標不在輸入欄 ⇒ 不送 y", () => {
    const h = makeHarness(MAIN_MENU);
    h.session.start();
    expect(h.respond({ ...CONFIRM, input: false })).toBe(false);
  });

  test("沒連線 ⇒ 不開始", () => {
    const h = makeHarness(MAIN_MENU);
    h.core.isConnected = () => false;
    expect(h.session.start()).toBe(false);
    expect(h.sent).toEqual([]);
  });

  test("中途斷線（不是在等關線）⇒ 不算登出", () => {
    const h = makeHarness(ARTICLE);
    h.session.start();
    expect(h.session.onConnectionClosed()).toEqual({ loggedOut: false, quitApp: false, switchTo: "" });
    // 之後佇列被清（onFlushed）不再冒出失敗提示。
    h.queue.current.onFlushed();
    expect(h.hints.some((m) => m.indexOf("登出失敗") === 0)).toBe(false);
  });
});
