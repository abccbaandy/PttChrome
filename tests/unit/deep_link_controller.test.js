// @unit-env browser
// Unit tests for DeepLinkController (src/js/deep_link_controller.js): 決定
// 「什麼時候可以跳」與「用哪個入口跳」。AidNavigation 用假物件（它自己的序列
// 已經在 aid_navigation.test.js 驗過了），這裡守的是排程行為。

import { acquireWire, releaseWire } from "../../src/js/wire_lease";
import { UNREAD_JUMP_FLAG, UNREAD_JUMP_HINT } from "../../src/js/unread_jump";
import { MARK_ALL_READ_FLAG, MARK_ALL_READ_HINT } from "../../src/js/mark_all_read";
import { DeepLinkController } from "../../src/js/deep_link_controller";
import { parseDeepLink } from "../../src/js/deep_link";
import { wireFakeSessions } from "./helpers/session_wire";

const TARGET = { board: "Gossiping", aid: "1gIeu-3A" };
// 分享連結的正規形式是檔名形式（#<Board>/M.<v1>.A.<v2>.html），不是短碼。
// 換算對照值守在 aid_codec.test.js。
const FN = "M.1783270974.A.0CA.html";
const MAIN_MENU_ROW0 = "【主功能表】 (0)離開 (1)資訊 (2)聊天";
// 文章 pager 的末列（string_util.parseStatusRow 認得的形狀）
const STATUS_ROW =
  "  瀏覽 第 1/2 頁 ( 45%)  目前顯示: 第 1~23 行  (y)回應(X%)推文(h)說明(←)離開 ";

function makeHarness({
  connectState = 1,
  startedEasyReading = false,
  lastRow = "",
  // 閱讀位置：錨點記的是行索引 = scrollTop / chh
  scrollTop = null,
  chh = 20
} = {}) {
  const listeners = {};
  const termBuf = {
    startedEasyReading,
    rows: 24,
    cols: 80,
    row0: "",
    lastRow,
    // 真實 TermBuf.isMailListScreen 的替身（指紋本身守在 mail_list.test.js）。
    // 真實 TermBuf.isPromptPending 的替身（游標在輸入欄：pmore 的 / 搜尋、: 跳行畫在倒數第二列、
    // 狀態列留著）。真畫面的認法守在 term_buf／ptt_src_screens。
    promptPending: false,
    isPromptPending() {
      return this.promptPending;
    },
    mailList: false,
    isMailListScreen() {
      return this.mailList;
    },
    getRowText(row) {
      if (row === 0) return this.row0;
      return row === 23 ? this.lastRow : "";
    },
    addEventListener(type, fn) {
      (listeners[type] = listeners[type] || []).push(fn);
    }
  };
  const nav = {
    active: false,
    startCalls: [],
    externalCalls: [],
    // queryPostAid / reopenAfterPostInfo 的假版本：把 handler 收起來，由 test
    // 決定 PTT「回答」了什麼（真實序列已在 aid_navigation.test.js 驗過）。
    queries: [],
    reopenArgs: [],
    // 免費路徑（文章畫面上的「※ 文章網址:」那行）的答案，由 test 指定。
    localAid: null,
    localCalls: 0,
    findLocalPostAid() {
      this.localCalls++;
      return this.localAid;
    },
    queryPostAid(handlers) {
      this.queries.push(handlers);
    },
    reopenAfterPostInfo(lineIndex) {
      this.reopenArgs.push(lineIndex);
    },
    // start() 沒有回傳值，成功與否由 active 表達（真實行為）
    start(aid, board) {
      this.startCalls.push({ aid, board });
      this.active = true;
    },
    startExternal(aid, board) {
      this.externalCalls.push({ aid, board });
      if (this.active) return false;
      this.active = true;
      return true;
    }
  };
  const autoLogin = { stopCalls: 0, stop() { this.stopCalls++; } };
  const easyReading = {
    functionModeCalls: 0,
    // 忠實模擬真實副作用：_enterFunctionMode 結尾的 termBuf.notify() 是**同步**的
    // （term_buf.js 的 changed 分支直接呼叫 view.update()），而 term_view.redraw 的
    // functionMode 分支第一件事就是 mainDisplay.scrollTop = 0（24 列原生畫面本來就
    // 該從頂端顯示）。沒有這一行，任何「先進 functionMode 才讀捲動位置」的順序錯誤
    // 在這裡都測不出來 —— 下面那條 REGRESSION 曾因此是假綠燈。
    _enterFunctionMode() {
      this.functionModeCalls++;
      if (view.mainDisplay) view.mainDisplay.scrollTop = 0;
    }
  };
  const hints = [];
  const handoffNotices = [];
  const view = {
    flashListHint: msg => hints.push(msg),
    notifyDeepLinkHandoff: t => handoffNotices.push(t),
    mainDisplay: scrollTop == null ? null : { scrollTop },
    // 同 term_view.currentLineIndex 量不到節點時的格線版面退路（真 DOM 量測見該函式）。
    currentLineIndex() {
      return this.mainDisplay && this.chh ? Math.round(this.mainDisplay.scrollTop / this.chh) : null;
    },
    chh
  };
  const core = wireFakeSessions({ connectState, aidNavigation: nav, autoLogin, easyReading });
  const ctl = new DeepLinkController(core, view, termBuf);
  const settle = () => (listeners.screenSettled || []).forEach(fn => fn());
  // 畫出來了、還沒靜止。
  const frame = () => (listeners.change || []).forEach(fn => fn());
  const arriveAtMainMenu = () => {
    termBuf.row0 = MAIN_MENU_ROW0;
    settle();
  };
  return {
    ctl, core, nav, autoLogin, easyReading, termBuf, view, hints, handoffNotices,
    settle, frame, arriveAtMainMenu
  };
}

describe("未登入", () => {
  test("連結先到 → 暫存，什麼都不跳，並告訴使用者", () => {
    const h = makeHarness();
    expect(h.ctl.request(TARGET)).toBe("pending");
    expect(h.nav.startCalls).toEqual([]);
    expect(h.nav.externalCalls).toEqual([]);
    expect(h.hints.some(m => m.includes("登入後將跳至 #1gIeu-3A"))).toBe(true);
  });

  test("登入完成（畫面出現主功能表）→ 自動跳", () => {
    const h = makeHarness();
    h.ctl.request(TARGET);
    h.arriveAtMainMenu();
    expect(h.nav.externalCalls).toEqual([
      { aid: "1gIeu-3A", board: "Gossiping" }
    ]);
    expect(h.ctl.hasPending()).toBe(false);
  });

  // 使用者在主功能表還沒靜止時就按了下一個鍵：之後點連結不可以一直停在「登入後將跳至」。
  test("主功能表一閃而過也算登入過 ⇒ 之後的連結照樣跳", () => {
    const h = makeHarness();
    h.termBuf.row0 = MAIN_MENU_ROW0;
    h.frame();
    h.termBuf.row0 = "【看板列表】";
    h.settle();
    expect(h.nav.externalCalls).toEqual([]);
    expect(h.ctl.request(TARGET)).toBe("navigating");
    expect(h.nav.externalCalls).toHaveLength(1);
  });

  test("只跳一次：主功能表再次 settle 不會重跳", () => {
    const h = makeHarness();
    h.ctl.request(TARGET);
    h.arriveAtMainMenu();
    h.nav.active = false;
    h.arriveAtMainMenu();
    expect(h.nav.externalCalls).toHaveLength(1);
  });

  test("登入前的其他畫面（帳號 prompt 等）settle 不觸發", () => {
    const h = makeHarness();
    h.ctl.request(TARGET);
    h.termBuf.row0 = "請輸入代號，或以 guest 參觀，或以 new 註冊:";
    h.settle();
    expect(h.nav.externalCalls).toEqual([]);
    expect(h.ctl.hasPending()).toBe(true);
  });

  test("後到的連結覆蓋先到的（只留最後一個）", () => {
    const h = makeHarness();
    h.ctl.request(TARGET);
    h.ctl.request({ board: "movie", aid: "2AbCdEf0" });
    h.arriveAtMainMenu();
    expect(h.nav.externalCalls).toEqual([{ aid: "2AbCdEf0", board: "movie" }]);
  });

  // 超額信箱：mbbsd.c#user_login → check_mailbox_quota 不進主功能表、直接 m_read() 進信件
  // 列表（遠超上限時離開又被送回來）。使用者要整理完、自己回主功能表才算登入完成——那可能是
  // 好幾分鐘後，連結早就不是他眼前的事了。登入前看到信件列表就丟掉，並說清楚為什麼。
  test("REGRESSION：登入途中被帶進信件列表（超額信箱）→ 丟掉待跳目標，整理完回主功能表也不跳", () => {
    const h = makeHarness();
    h.ctl.request(TARGET);
    h.termBuf.row0 = "【郵件選單】";
    h.termBuf.mailList = true;
    h.settle();
    expect(h.ctl.hasPending()).toBe(false);
    expect(h.hints.some(m => m.includes("信箱") && m.includes("#1gIeu-3A"))).toBe(true);
    h.termBuf.mailList = false;
    h.arriveAtMainMenu();
    expect(h.nav.externalCalls).toEqual([]);
  });

  test("登入後自己進信箱（已看過主功能表）不算超額：照舊收著、之後照跳", () => {
    const h = makeHarness();
    h.arriveAtMainMenu();
    h.nav.active = true; // 前一個跳轉還在線上 ⇒ 收著
    h.ctl.request(TARGET);
    h.termBuf.row0 = "【郵件選單】";
    h.termBuf.mailList = true;
    h.settle();
    expect(h.ctl.hasPending()).toBe(true);
    h.nav.active = false;
    h.settle();
    expect(h.nav.externalCalls).toHaveLength(1);
  });

  test("尚未連上線（connectState 0）→ 一樣先收著", () => {
    const h = makeHarness({ connectState: 0 });
    expect(h.ctl.request(TARGET)).toBe("pending");
    h.core.connectState = 1;
    h.arriveAtMainMenu();
    expect(h.nav.externalCalls).toHaveLength(1);
  });
});

describe("已登入", () => {
  test("在主功能表：立刻跳，走 startExternal（沒有原文可回）", () => {
    const h = makeHarness();
    h.arriveAtMainMenu();
    expect(h.ctl.request(TARGET)).toBe("navigating");
    expect(h.nav.externalCalls).toHaveLength(1);
    expect(h.nav.startCalls).toEqual([]);
  });

  test("正在看文章：走 start()，這樣跳完才有「← 返回原文」", () => {
    const h = makeHarness({ startedEasyReading: true });
    h.arriveAtMainMenu();
    h.termBuf.row0 = "作者  someone (某人)  看板  movie";
    expect(h.ctl.request(TARGET)).toBe("navigating");
    expect(h.nav.startCalls).toEqual([{ aid: "1gIeu-3A", board: "Gossiping" }]);
    expect(h.nav.externalCalls).toEqual([]);
  });

  test("原生 pmore 讀文（好讀關著）：也走 start()（帶 inPager），跳完才有「← 返回原文」", () => {
    const h = makeHarness();
    h.arriveAtMainMenu();
    h.termBuf.pageState = 3;
    h.termBuf.lastRow = "  瀏覽 第 1/3 頁 ( 30%)  目前顯示: 第 01~23 行  (y)回應(X%)推文(h)說明(←)離開 ";
    h.termBuf.row0 = "作者  someone (某人)  看板  movie";
    h.view._articleBoard = "movie";
    // start() 的假版本只收 (aid, board)；第三個參數要原樣帶到。
    h.nav.start = function(aid, board, opts) {
      this.startCalls.push({ aid, board, opts });
      this.active = true;
    };
    expect(h.ctl.request(TARGET)).toBe("navigating");
    expect(h.nav.startCalls).toEqual([{ aid: "1gIeu-3A", board: "Gossiping", opts: { inPager: true } }]);
    expect(h.nav.externalCalls).toEqual([]);
  });

  // P51：最近讀過／稍後再讀開回去帶 quietLanding，三個入口都要原樣帶到 aid_navigation。
  test("quietLanding 帶到 start／startExternal（落地不閃「已跳至」）", () => {
    const h = makeHarness();
    h.arriveAtMainMenu();
    const ext = [];
    h.nav.startExternal = function(aid, board, onEnd, opts) {
      ext.push(opts);
      this.active = true;
      return true;
    };
    expect(h.ctl.request(TARGET, { quietLanding: true })).toBe("navigating");
    expect(ext).toEqual([{ quietLanding: true }]);

    const h2 = makeHarness({ startedEasyReading: true });
    h2.arriveAtMainMenu();
    const starts = [];
    h2.nav.start = function(aid, board, opts) {
      starts.push(opts);
      this.active = true;
    };
    h2.ctl.request(TARGET, { quietLanding: true });
    expect(starts).toEqual([{ quietLanding: true }]);
  });

  test("跳轉派工前先關掉 AutoLogin 的輪詢", () => {
    // AutoLogin 的「看到請按任意鍵就送空白」分支會踩進板畫面，打亂
    // CommandQueue 正在等的那一幀。
    const h = makeHarness();
    h.arriveAtMainMenu();
    h.ctl.request(TARGET);
    expect(h.autoLogin.stopCalls).toBe(1);
  });

  test("正在跳往同一篇（連點的第二下）→ 'already'，落地後不再跳一次", () => {
    const h = makeHarness();
    h.arriveAtMainMenu();
    h.nav.isJumpingTo = function(board, aid) {
      return this.active && board === TARGET.board && aid === TARGET.aid;
    };
    expect(h.ctl.request(TARGET)).toBe("navigating");
    const hints = h.hints.length;
    expect(h.ctl.request(TARGET)).toBe("already");
    expect(h.ctl.hasPending()).toBe(false);
    expect(h.hints.length).toBe(hints);
    // 別篇照舊收著；接著又點回正在跳的那篇 ⇒ 最後一個為準，不必再跳去別篇。
    expect(h.ctl.request({ board: "movie", aid: "2AbCdEf0" })).toBe("pending");
    expect(h.ctl.request(TARGET)).toBe("already");
    h.nav.active = false;
    h.settle();
    expect(h.nav.externalCalls).toHaveLength(1);
  });

  test("已有跳轉在跑 → 收著，下一次 settle 再試", () => {
    const h = makeHarness();
    h.arriveAtMainMenu();
    h.nav.active = true;
    expect(h.ctl.request(TARGET)).toBe("pending");
    expect(h.nav.externalCalls).toEqual([]);
    h.nav.active = false;
    h.settle();
    expect(h.nav.externalCalls).toHaveLength(1);
  });

  // 交接（別的分頁把連結交過來）、hashchange、PWA launchQueue 都跟這個分頁正在做什麼無關，
  // 隨時會到。線路上若正跑著別的程式化鍵序列（長推文逐則送出、登出、找未讀…），AID 跳文
  // 一出發就 flush 掉對方 in-flight 的那一步、再把自己的鍵插進去：長推文送到一半斷掉、
  // 登出的確認框被打掉。使用者自己按的鍵早就被 serialized_op_gate 擋著，外部入口要同一道。
  test.each([
    ["長推文送出中", core => { core.longPush = { active: true }; }, core => { core.longPush.active = false; }],
    ["登出中", core => { core.logout = { active: true }; }, core => { core.logout.active = false; }],
    ["找第一篇未讀中", core => { acquireWire(core, UNREAD_JUMP_FLAG, UNREAD_JUMP_HINT, 0); }, core => { releaseWire(core, UNREAD_JUMP_FLAG); }],
    ["設為已讀中", core => { acquireWire(core, MARK_ALL_READ_FLAG, MARK_ALL_READ_HINT, 0); }, core => { releaseWire(core, MARK_ALL_READ_FLAG); }]
  ])("別的鍵序列在線上（%s）→ 收著不派工，做完後下一次 settle 才跳", (_name, busy, done) => {
    const h = makeHarness();
    h.arriveAtMainMenu();
    busy(h.core);
    expect(h.ctl.request(TARGET, { source: "handoff" })).toBe("pending");
    expect(h.nav.externalCalls).toEqual([]);
    expect(h.nav.startCalls).toEqual([]);
    expect(h.autoLogin.stopCalls).toBe(0);
    // 還在忙：settle 不派工
    h.settle();
    expect(h.nav.externalCalls).toEqual([]);
    done(h.core);
    h.settle();
    expect(h.nav.externalCalls).toEqual([{ aid: TARGET.aid, board: TARGET.board }]);
    expect(h.ctl.hasPending()).toBe(false);
  });

  test("已登入但忙 → 提示不說「登入後」（人早就登入了）", () => {
    const h = makeHarness();
    h.arriveAtMainMenu();
    h.core.longPush = { active: true };
    h.ctl.request(TARGET);
    const last = h.hints[h.hints.length - 1];
    expect(last).not.toMatch(/登入後/);
    expect(last).toContain("#" + TARGET.aid);
  });

  test("派工失敗（startExternal 回 false）→ 目標放回去，不會被吃掉", () => {
    const h = makeHarness();
    h.arriveAtMainMenu();
    h.ctl.request(TARGET);
    h.nav.externalCalls.length = 0;
    // 模擬「settle 當下 nav 剛好忙起來」：_canNavigate 過了但 dispatch 失敗
    h.ctl.request({ board: "movie", aid: "2AbCdEf0" }); // active 仍為 true → pending
    expect(h.ctl.hasPending()).toBe(true);
  });
});

describe("斷線", () => {
  test("重連後畫面還是上一條連線的主功能表 ⇒ 登入途中來的連結先收著，不打進代號欄", () => {
    const h = makeHarness();
    let stale = true;
    h.autoLogin.screenIsStale = () => stale;
    h.arriveAtMainMenu();
    stale = false;
    h.termBuf.row0 = "請輸入代號，或以 new 註冊:";
    h.settle();
    expect(h.ctl.request({ board: "Test", aid: "1gIeu-3A" })).toBe("pending");
    expect(h.nav.externalCalls).toEqual([]);
    h.arriveAtMainMenu();
    expect(h.nav.externalCalls).toHaveLength(1);
  });

  test("reset 清掉待跳目標與登入狀態", () => {
    const h = makeHarness();
    h.arriveAtMainMenu();
    h.nav.active = true;
    h.ctl.request(TARGET);
    expect(h.ctl.hasPending()).toBe(true);
    h.ctl.reset();
    expect(h.ctl.hasPending()).toBe(false);
    // 登入狀態也一起清掉：重連後回到登入畫面，之前的主功能表不算數
    h.nav.active = false;
    h.termBuf.row0 = "作者  someone";
    h.settle();
    expect(h.ctl.request(TARGET)).toBe("pending");
  });
});

describe("複製本篇連結", () => {
  const BASE = "https://example.github.io/pttchrome/";

  // controller 只透過這兩個 seam 碰瀏覽器，測試裡換掉即可。
  function withClipboard(ctl, impl) {
    const written = [];
    ctl._locationHref = () => BASE;
    ctl._clipboard = () => ({
      writeText: text => {
        written.push(text);
        return impl ? impl(text) : Promise.resolve();
      }
    });
    return written;
  }

  test("在文章裡：Q 問出 AID → 組出正規連結 → 進剪貼簿，並關掉資訊框", async () => {
    const h = makeHarness({ lastRow: STATUS_ROW });
    const written = withClipboard(h.ctl);
    expect(h.ctl.copyCurrentPostLink()).toBe(true);
    expect(h.nav.queries).toHaveLength(1);
    h.nav.queries[0].onDone({ aid: "1gIeu-3A", board: "movie" });
    expect(written).toEqual([BASE + "#movie/" + FN]);
    // 回原處永遠要走，否則使用者被丟在 Q 之後的文章列表上
    expect(h.nav.reopenArgs).toHaveLength(1);
    await Promise.resolve();
    expect(h.hints.some(m => m.includes("已複製"))).toBe(true);
  });

  test("REGRESSION：複製完必須回到原本那篇，並帶回閱讀位置", () => {
    // mbbsd/bbs.c:2375-2377：Q 的回應是 view_postinfo(...) 之後 return
    // FULLUPDATE ⇒ pttbbs 一定把畫面換成文章列表。實測 2026-08-16：複製完就
    // 跳出該篇。回原處由 reopenAfterPostInfo 負責（關框 → Enter）。
    const h = makeHarness({ lastRow: STATUS_ROW, scrollTop: 240, chh: 20 });
    withClipboard(h.ctl);
    h.ctl.copyCurrentPostLink();
    h.nav.queries[0].onDone({ aid: "1gIeu-3A", board: "movie" });
    expect(h.nav.reopenArgs).toEqual([12]); // 240 / 20
  });

  test("REGRESSION：閱讀位置必須在 _enterFunctionMode **之前**擷取", () => {
    // ORDER INVARIANT（與 aid_navigation.start() 同一條）：_enterFunctionMode 會同步
    // 把 mainDisplay.scrollTop 歸零，順序反過來讀到的永遠是 0 ⇒ _enqueueReopen 的
    // `if (lineIndex …)` falsy ⇒ 複製完雖然回到原篇，卻停在第一行。
    // 實測 2026-08-16：「複製連結會跳出文章，只是單純再按一次 Enter 進來」。
    const h = makeHarness({ lastRow: STATUS_ROW, scrollTop: 240, chh: 20 });
    withClipboard(h.ctl);
    h.ctl.copyCurrentPostLink();
    // 前提成立：確實進了 functionMode，畫面也確實被歸零了
    expect(h.easyReading.functionModeCalls).toBe(1);
    expect(h.view.mainDisplay.scrollTop).toBe(0);
    // 但帶回去的必須是歸零**之前**的第 12 行
    h.nav.queries[0].onDone({ aid: "1gIeu-3A", board: "movie" });
    expect(h.nav.reopenArgs).toEqual([12]);
  });

  test("按 Q 前先進 functionMode（停掉好讀的累積／翻頁）", () => {
    const h = makeHarness({ lastRow: STATUS_ROW });
    withClipboard(h.ctl);
    h.ctl.copyCurrentPostLink();
    expect(h.easyReading.functionModeCalls).toBe(1);
  });

  test("不在文章畫面時不進 functionMode（根本沒按 Q）", () => {
    const h = makeHarness({ lastRow: "" });
    h.ctl.copyCurrentPostLink();
    expect(h.easyReading.functionModeCalls).toBe(0);
  });

  test("不在文章畫面（末列不是 pager 狀態列）→ 不按 Q，直接說明", () => {
    const h = makeHarness({ lastRow: "" });
    expect(h.ctl.copyCurrentPostLink()).toBe(false);
    expect(h.nav.queries).toEqual([]);
    expect(h.hints.some(m => m.includes("請在文章內"))).toBe(true);
  });

  // pmore 的 `/` 搜尋、`:` 跳行是 getdata(b_lines - 1, …)：底列的 pager 狀態列還在。F2／右鍵
  // 「複製本篇連結」這時按 Q ＝ Q 打進輸入欄，資訊框永遠不會出現，還要逾時才收手。
  test("pager 底下有 prompt 開著 → 不按 Q、不進 functionMode，說明原因", () => {
    const h = makeHarness({ lastRow: STATUS_ROW });
    h.termBuf.promptPending = true;
    withClipboard(h.ctl);
    expect(h.ctl.copyCurrentPostLink()).toBe(false);
    expect(h.nav.queries).toEqual([]);
    expect(h.easyReading.functionModeCalls).toBe(0);
    expect(h.hints.length).toBe(1);
  });

  test("prompt 開著但讀得到文章網址 → 免費路徑照樣給（一個鍵都不送）", () => {
    const h = makeHarness({ lastRow: STATUS_ROW });
    h.termBuf.promptPending = true;
    h.nav.localAid = { aid: "1gIeu-3A", board: "movie" };
    const written = withClipboard(h.ctl);
    expect(h.ctl.copyCurrentPostLink()).toBe(true);
    expect(h.nav.queries).toEqual([]);
    expect(written).toEqual([BASE + "#movie/" + FN]);
  });

  test("問不出看板（站內信／精華區，pttbbs 印「不明」）→ 不產生連結，但仍回原處", () => {
    const h = makeHarness({ lastRow: STATUS_ROW });
    const written = withClipboard(h.ctl);
    h.ctl.copyCurrentPostLink();
    h.nav.queries[0].onDone({ aid: "1gIeu-3A", board: null });
    expect(written).toEqual([]);
    expect(h.nav.reopenArgs).toHaveLength(1);
    expect(h.hints.some(m => m.includes("無法產生連結"))).toBe(true);
  });

  test("這篇根本沒有 AID → onDone(null) 也要回原處", () => {
    const h = makeHarness({ lastRow: STATUS_ROW });
    withClipboard(h.ctl);
    h.ctl.copyCurrentPostLink();
    h.nav.queries[0].onDone(null);
    expect(h.nav.reopenArgs).toHaveLength(1);
    expect(h.hints.some(m => m.includes("無法產生連結"))).toBe(true);
  });

  test("剪貼簿被擋 → 退而把連結顯示出來，讓使用者自己複製", async () => {
    const h = makeHarness({ lastRow: STATUS_ROW });
    withClipboard(h.ctl, () => Promise.reject(new Error("NotAllowedError")));
    h.ctl.copyCurrentPostLink();
    h.nav.queries[0].onDone({ aid: "1gIeu-3A", board: "movie" });
    await Promise.resolve();
    await Promise.resolve();
    expect(h.hints.some(m => m.includes(BASE + "#movie/" + FN))).toBe(true);
  });

  test("跳轉進行中不搶 queue", () => {
    const h = makeHarness({ lastRow: STATUS_ROW });
    h.nav.active = true;
    expect(h.ctl.copyCurrentPostLink()).toBe(false);
    expect(h.nav.queries).toEqual([]);
  });

  test("沒連線就不做", () => {
    const h = makeHarness({ connectState: 2, lastRow: STATUS_ROW });
    expect(h.ctl.copyCurrentPostLink()).toBe(false);
    expect(h.nav.queries).toEqual([]);
  });
});

// 手機底部導覽的「分享」：同一條 AID 解析，交件走系統分享面板（Web Share API）。
describe("分享本篇連結", () => {
  const BASE = "https://example.github.io/pttchrome/";
  const LINK = BASE + "#movie/" + FN;

  function seams(ctl, { share, clip } = {}) {
    const shared = [];
    const written = [];
    ctl._locationHref = () => BASE;
    ctl._share = share === null ? () => null : () => (data) => {
      shared.push(data);
      return share ? share(data) : Promise.resolve();
    };
    ctl._clipboard = () => ({
      writeText: (t) => {
        written.push(t);
        return clip ? clip(t) : Promise.resolve();
      },
    });
    return { shared, written };
  }
  const flush = async () => {
    for (let i = 0; i < 4; i++) await Promise.resolve();
  };

  test("免費路徑：當場（同步）叫出分享面板，帶標題與連結；不按 Q、不進 functionMode", () => {
    const h = makeHarness({ lastRow: STATUS_ROW });
    h.nav.localAid = { aid: "1gIeu-3A", board: "movie" };
    const s = seams(h.ctl);
    expect(h.ctl.shareCurrentPostLink("[新聞] 測試")).toBe(true);
    expect(s.shared).toEqual([{ title: "[新聞] 測試", url: LINK }]);
    expect(h.nav.queries).toEqual([]);
    expect(h.easyReading.functionModeCalls).toBe(0);
    expect(s.written).toEqual([]);
  });

  test("Q 路徑：問到 AID 後分享並回原處", () => {
    const h = makeHarness({ lastRow: STATUS_ROW });
    const s = seams(h.ctl);
    h.ctl.shareCurrentPostLink("");
    h.nav.queries[0].onDone({ aid: "1gIeu-3A", board: "movie" });
    expect(s.shared).toEqual([{ url: LINK }]);
    expect(h.nav.reopenArgs).toHaveLength(1);
  });

  test("使用者自己關掉分享面板（AbortError）＝完成，不補複製", async () => {
    const h = makeHarness({ lastRow: STATUS_ROW });
    h.nav.localAid = { aid: "1gIeu-3A", board: "movie" };
    const err = new Error("abort");
    err.name = "AbortError";
    const s = seams(h.ctl, { share: () => Promise.reject(err) });
    h.ctl.shareCurrentPostLink("t");
    await flush();
    expect(s.written).toEqual([]);
  });

  test("分享被拒（activation 過期等）⇒ 退回複製", async () => {
    const h = makeHarness({ lastRow: STATUS_ROW });
    h.nav.localAid = { aid: "1gIeu-3A", board: "movie" };
    const err = new Error("no");
    err.name = "NotAllowedError";
    const s = seams(h.ctl, { share: () => Promise.reject(err) });
    h.ctl.shareCurrentPostLink("t");
    await flush();
    expect(s.written).toEqual([LINK]);
  });

  test("沒有 Web Share API ⇒ 直接複製", () => {
    const h = makeHarness({ lastRow: STATUS_ROW });
    h.nav.localAid = { aid: "1gIeu-3A", board: "movie" };
    const s = seams(h.ctl, { share: null });
    h.ctl.shareCurrentPostLink("t");
    expect(s.written).toEqual([LINK]);
  });

  test("不在文章畫面 ⇒ 不做", () => {
    const h = makeHarness({ lastRow: "" });
    const s = seams(h.ctl);
    expect(h.ctl.shareCurrentPostLink("t")).toBe(false);
    expect(s.shared).toEqual([]);
  });
});

// 外部連結一定開新分頁，交接是唯一「使用者的眼睛在別的分頁」的情境 —— 這個分頁
// 不出聲的話，跳轉等於靜默發生（實測回報：分頁本身沒有任何反應，得自己翻分頁找）。
describe("跨分頁接手時的通知", () => {
  test("接手（source: handoff）→ 通知使用者", () => {
    const h = makeHarness();
    h.arriveAtMainMenu();
    h.ctl.request(TARGET, { source: "handoff" });
    expect(h.handoffNotices).toEqual([TARGET]);
  });

  test("REGRESSION：還沒登入（走 _hold）也要通知 —— 落地可能永遠不會發生", () => {
    // 接手的分頁若尚未登入，目標會被收著等登入。使用者得先知道有東西在等他，
    // 不然他永遠不會切過來、也就永遠不會登入。
    const h = makeHarness();
    expect(h.ctl.request(TARGET, { source: "handoff" })).toBe("pending");
    expect(h.handoffNotices).toEqual([TARGET]);
  });

  test("使用者自己在這個分頁開的連結不通知（通知他自己剛做的事只是噪音）", () => {
    const h = makeHarness();
    h.arriveAtMainMenu();
    h.ctl.request(TARGET);
    h.ctl.request({ board: "movie", aid: "2AbCdEf0" }, { source: "hashchange" });
    expect(h.handoffNotices).toEqual([]);
  });

  test("壞目標不通知", () => {
    const h = makeHarness();
    h.ctl.request({ board: "Gossiping" }, { source: "handoff" });
    expect(h.handoffNotices).toEqual([]);
  });

  test("view 沒有 notifyDeepLinkHandoff（舊 view／測試替身）不能炸", () => {
    const h = makeHarness();
    delete h.view.notifyDeepLinkHandoff;
    expect(() => h.ctl.request(TARGET, { source: "handoff" })).not.toThrow();
  });
});

describe("壞輸入", () => {
  test("null / 缺欄位 → 不收也不跳", () => {
    const h = makeHarness();
    h.arriveAtMainMenu();
    expect(h.ctl.request(null)).toBeNull();
    expect(h.ctl.request({ board: "Gossiping" })).toBeNull();
    expect(h.ctl.request({ aid: "1gIeu-3A" })).toBeNull();
    expect(h.nav.externalCalls).toEqual([]);
    expect(h.ctl.hasPending()).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 免費路徑：文章畫面上讀得到「※ 文章網址:」那行時，AID 用 aid_codec 直接換算，
// 完全不必按 Q。按 Q 的代價是被 FULLUPDATE 抛回文章列表（bbs.c:2375-2377），
// 得再花 ␣ + ⏎ 兩個指令回來 —— 使用者看得到畫面在閃。
// ---------------------------------------------------------------------------
describe("複製本篇連結：免費路徑", () => {
  const BASE = "https://example.github.io/pttchrome/";

  function withClipboard(ctl) {
    const written = [];
    ctl._locationHref = () => BASE;
    ctl._clipboard = () => ({
      writeText: text => {
        written.push(text);
        return Promise.resolve();
      }
    });
    return written;
  }

  test("讀得到文章網址 → 不按 Q，直接組出連結", () => {
    const h = makeHarness({ lastRow: STATUS_ROW });
    h.nav.localAid = { aid: "1gIeu-3A", board: "movie" };
    const written = withClipboard(h.ctl);
    expect(h.ctl.copyCurrentPostLink()).toBe(true);
    expect(h.nav.queries).toEqual([]);
    expect(written).toEqual([BASE + "#movie/" + FN]);
  });

  // 沒按 Q 就沒有框要關、也沒被抛回列表。照舊送 ␣ + ⏎ 的話，那個空白在 pager
  // 裡是 PageDown、⏎ 又再翻一頁 ⇒ 複製一下連結就把閱讀位置弄丟了。
  test("REGRESSION：免費路徑不得呼叫 reopenAfterPostInfo", () => {
    const h = makeHarness({ lastRow: STATUS_ROW, scrollTop: 240, chh: 20 });
    h.nav.localAid = { aid: "1gIeu-3A", board: "movie" };
    withClipboard(h.ctl);
    h.ctl.copyCurrentPostLink();
    expect(h.nav.reopenArgs).toEqual([]);
  });

  // 免費路徑對畫面應該毫無副作用：進 functionMode 會停掉好讀的累積／翻頁並強制
  // 重繪，使用者看得出來，而這裡根本沒有原生插曲要保護。
  test("REGRESSION：免費路徑不得進 functionMode", () => {
    const h = makeHarness({ lastRow: STATUS_ROW });
    h.nav.localAid = { aid: "1gIeu-3A", board: "movie" };
    withClipboard(h.ctl);
    h.ctl.copyCurrentPostLink();
    expect(h.easyReading.functionModeCalls).toBe(0);
  });

  test("讀不到 → 照舊退回按 Q 的完整流程", () => {
    const h = makeHarness({ lastRow: STATUS_ROW, scrollTop: 240, chh: 20 });
    h.nav.localAid = null;
    withClipboard(h.ctl);
    h.ctl.copyCurrentPostLink();
    expect(h.nav.queries).toHaveLength(1);
    expect(h.easyReading.functionModeCalls).toBe(1);
    h.nav.queries[0].onDone({ aid: "1gIeu-3A", board: "movie" });
    expect(h.nav.reopenArgs).toEqual([12]);
  });

  test("不在文章裡時連問都不問", () => {
    const h = makeHarness({ lastRow: "" });
    h.nav.localAid = { aid: "1gIeu-3A", board: "movie" };
    withClipboard(h.ctl);
    expect(h.ctl.copyCurrentPostLink()).toBe(false);
    expect(h.nav.localCalls).toBe(0);
    expect(h.nav.queries).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// P93「複製本篇連結」一列三顆：同一條 AID 解析（免費路徑／按 Q），只差交件格式。
// ---------------------------------------------------------------------------
describe("複製本篇連結：三種格式（P93）", () => {
  const BASE = "https://example.github.io/pttchrome/";
  const PTT_URL = "https://www.ptt.cc/bbs/movie/" + FN;

  function withClipboard(ctl) {
    const written = [];
    ctl._locationHref = () => BASE;
    ctl._clipboard = () => ({
      writeText: text => {
        written.push(text);
        return Promise.resolve();
      }
    });
    return written;
  }

  test("免費路徑：ptt ⇒ ptt.cc 網址、aid ⇒ #AID (板名)、deep／不給 ⇒ 分享連結；都不按 Q", async () => {
    const h = makeHarness({ lastRow: STATUS_ROW });
    h.nav.localAid = { aid: "1gIeu-3A", board: "movie" };
    const written = withClipboard(h.ctl);
    expect(h.ctl.copyCurrentPostLink("ptt")).toBe(true);
    expect(h.ctl.copyCurrentPostLink("aid")).toBe(true);
    expect(h.ctl.copyCurrentPostLink("deep")).toBe(true);
    expect(h.ctl.copyCurrentPostLink()).toBe(true);
    expect(written).toEqual([PTT_URL, "#1gIeu-3A (movie)", BASE + "#movie/" + FN, BASE + "#movie/" + FN]);
    expect(h.nav.queries).toEqual([]);
    expect(h.nav.reopenArgs).toEqual([]);
    await Promise.resolve();
    expect(h.hints).toEqual(
      expect.arrayContaining(["已複製 PTT 網址", "已複製文章代碼", "已複製本篇連結"])
    );
  });

  test("讀不到文章網址 ⇒ 照舊按 Q、回原處，問到後交出指定的格式", () => {
    const h = makeHarness({ lastRow: STATUS_ROW, scrollTop: 240, chh: 20 });
    h.nav.localAid = null;
    const written = withClipboard(h.ctl);
    expect(h.ctl.copyCurrentPostLink("ptt")).toBe(true);
    expect(h.nav.queries).toHaveLength(1);
    h.nav.queries[0].onDone({ aid: "1gIeu-3A", board: "movie" });
    expect(h.nav.reopenArgs).toEqual([12]);
    expect(written).toEqual([PTT_URL]);
  });

  test("剪貼簿被擋 ⇒ 把內容印在提示裡讓人手抄，AID 用「文章代碼：」字首", async () => {
    const h = makeHarness({ lastRow: STATUS_ROW });
    h.nav.localAid = { aid: "1gIeu-3A", board: "movie" };
    h.ctl._locationHref = () => BASE;
    h.ctl._clipboard = () => ({ writeText: () => Promise.reject(new Error("denied")) });
    h.ctl.copyCurrentPostLink("aid");
    h.ctl.copyCurrentPostLink("ptt");
    await vi.waitFor(() => expect(h.hints).toHaveLength(2));
    expect(h.hints).toEqual(["文章代碼：#1gIeu-3A (movie)", "連結：" + PTT_URL]);
  });

  test("沒有看板（站內信／精華區印「不明」）⇒ 三種都不產生、給錯誤提示", () => {
    const h = makeHarness({ lastRow: STATUS_ROW });
    const written = withClipboard(h.ctl);
    for (const f of ["ptt", "aid", "deep"]) {
      h.nav.localAid = null;
      h.ctl.copyCurrentPostLink(f);
      h.nav.queries[h.nav.queries.length - 1].onDone({ aid: "1gIeu-3A", board: null });
    }
    expect(written).toEqual([]);
    expect(h.hints.filter(m => m.includes("無法產生連結"))).toHaveLength(3);
  });
});

// ---------------------------------------------------------------------------
// 網址列跟著「現在在讀哪一篇」走。資料來源只有免費的 findLocalPostAid：
// 絕不為了填網址列去按 Q（那會把畫面抛回列表再重開）。
// ---------------------------------------------------------------------------
describe("網址列自動同步", () => {
  const BASE = "https://example.github.io/pttchrome/";

  function withAddressBar(h, startHref = BASE) {
    const replaced = [];
    let href = startHref;
    h.ctl._locationHref = () => href;
    h.ctl._replaceState = next => {
      replaced.push(next);
      href = next;
    };
    return replaced;
  }

  test("進文章且算得出 AID → 寫入檔名形式的 deeplink", () => {
    const h = makeHarness();
    const replaced = withAddressBar(h);
    h.termBuf.pageState = 3;
    h.nav.localAid = { aid: "1gIeu-3A", board: "movie" };
    h.settle();
    expect(replaced).toEqual([BASE + "#movie/" + FN]);
  });

  test("離開文章 → 清回站台根網址", () => {
    const h = makeHarness();
    const replaced = withAddressBar(h, BASE + "#movie/" + FN);
    h.termBuf.pageState = 1;
    h.settle();
    expect(replaced).toEqual([BASE]);
  });

  // 長文從第一頁開始讀時「※ 文章網址」那行還沒進畫面。這時什麼都不做，
  // 不可以清掉——使用者很可能正是從一條 deep link 點進來的。
  test("在文章裡但還算不出 AID → 網址列維持現況", () => {
    const h = makeHarness();
    const replaced = withAddressBar(h, BASE + "#movie/" + FN);
    h.termBuf.pageState = 3;
    h.nav.localAid = null;
    h.settle();
    expect(replaced).toEqual([]);
  });

  test("同一篇再 settle 一次不重複寫", () => {
    const h = makeHarness();
    const replaced = withAddressBar(h);
    h.termBuf.pageState = 3;
    h.nav.localAid = { aid: "1gIeu-3A", board: "movie" };
    h.settle();
    h.settle();
    expect(replaced).toHaveLength(1);
  });

  test("寫進去的連結自己解得回來（F5 會停在同一篇）", () => {
    const h = makeHarness();
    const replaced = withAddressBar(h);
    h.termBuf.pageState = 3;
    h.nav.localAid = { aid: "1gIeu-3A", board: "movie" };
    h.settle();
    expect(parseDeepLink(replaced[0])).toEqual({
      board: "movie",
      aid: "1gIeu-3A"
    });
  });

  // 絕不按 Q：那是 FULLUPDATE，畫面會被抛回文章列表再重開，只為了網址列不值得。
  test("REGRESSION：算不出來也不得為了網址列送出任何指令", () => {
    const h = makeHarness();
    withAddressBar(h);
    h.termBuf.pageState = 3;
    h.nav.localAid = null;
    h.settle();
    expect(h.nav.queries).toEqual([]);
  });

  // history_back_guard 的 sentinel 把身分記在 history.state 裡，而我們改的正是
  // 使用者站著的那一層 ⇒ 傳 null 會把它洗成一般 entry，guard 從此認不出「落回
  // 自己那一層」（回歸鎖，2026-09-05）。真的瀏覽器 history，不 stub。
  test("_replaceState 只改網址，不動 history.state", () => {
    const h = makeHarness();
    const sentinel = { pttchromeBackGuard: 7 };
    // 測試頁的 origin 不是 example.github.io，pushState 跨 origin 會 throw ⇒
    // 用當前 origin 組網址（本測試只在乎 state，不在乎主機名）。
    const base = window.location.origin + "/pttchrome/";
    window.history.pushState(sentinel, "", base);
    h.ctl._replaceState(base + "#movie/" + FN);
    expect(window.history.state).toEqual(sentinel);
    expect(window.location.href).toBe(base + "#movie/" + FN);
  });

  // file:// 下 replaceState 會 throw。網址列漂亮與否不值得中斷 settle 流程
  // ——後面還接著「登入了沒」與待跳目標的派發。
  test("replaceState throw 不得中斷 settle（待跳目標仍要派發）", () => {
    const h = makeHarness();
    h.ctl._locationHref = () => BASE;
    h.ctl._replaceState = () => {
      throw new Error("SecurityError");
    };
    h.ctl.request(TARGET);
    expect(() => h.arriveAtMainMenu()).not.toThrow();
    expect(h.nav.externalCalls).toEqual([
      { aid: "1gIeu-3A", board: "Gossiping" }
    ]);
  });
});
