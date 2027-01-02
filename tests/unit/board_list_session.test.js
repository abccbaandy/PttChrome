// @unit-env browser
// 看板列表平滑捲動的 session 守護（src/js/board_list_session.js）。
//
// 三塊：純 reducer 的轉移表、鍵盤白名單（board.c 的同義鍵集合）、以及會送到
// PTT 的交易（抓頁跳號／Enter 進板的本地守門／離開）。
// 捲動數學本身在 list_scroll.test.js 已有守護（兩種列表共用同一組純函式）。
import {
  BoardListSession,
  transitionBoardListSession,
} from "../../src/js/board_list_session";
import { BRD_CMD_PREFIX } from "../../src/js/list_render_owner";
import { LIST_CARD_ROWS } from "../../src/js/mobile_layout";
import { serializedOpHint } from "../../src/js/serialized_op_gate";

const pad7 = (n) => String(n).padStart(7, " ");
const brdRow = (num, name) =>
  pad7(num) + "  " + String(name).padEnd(13, " ") + "綜合  ｜閒聊｜ 測試看板";
const lineRow = (num) =>
  pad7(num) + "   " + "-".repeat(12) + "      " + "-".repeat(42);
const blockedRow = (num, name) =>
  pad7(num) + "X  " + String(name).padEnd(13, " ") + "[禁入] <目前無法進入此看板>";
const FOOT_FAV =
  "  選擇看板    (a)增加看板 (s)進入已知板名 (y)列出全部 (v/V)已讀/未讀";
const HEADER_NUM =
  "   編號   看  板       類別   中   文   敘   述               人氣 板   主";

// totalRows ＝終端機列數；body 佔 rows-4（＝pttbbs 的 p_lines）。預設 24 列。
function brdScreenRows({
  startNum = 1,
  count = 20,
  bodyRows = null,
  totalRows = 24,
} = {}) {
  const rowTexts = ["【看板列表】 批踢踢實業坊", "[←][q]回上層 [↑↓]選擇", HEADER_NUM];
  const body =
    bodyRows ||
    Array.from({ length: count }, (_, i) => brdRow(startNum + i, "B" + (startNum + i)));
  for (let i = 0; i < totalRows - 4; ++i) rowTexts.push(body[i] || "");
  rowTexts.push(FOOT_FAV);
  return rowTexts;
}

// TermChar 夠用的替身：render 層不參與這支測試，只要 ch/isLeadByte/resetAttr。
const charOf = (ch) => ({ ch, isLeadByte: false, resetAttr() {} });
const rowChars = (text) =>
  Array.from({ length: 80 }, (_, i) => charOf(text[i] || " "));

function makeSession({ prefOn = true, rows = 24 } = {}) {
  window.localStorage.setItem(
    "pttchrome.pref.v1",
    JSON.stringify({ values: { enableBoardListSmoothScroll: prefOn } })
  );
  const enqueued = [];
  const hints = [];
  const core = { conn: { isConnected: true, send() {} } };
  const view = {
    chh: 0, // 沒有 DOM ⇒ 捲動數學一律走「量不到」的分支
    hideCursor() {},
    showCursor() {},
    resetBoardListAccumulation() {},
    flashListHint: (m) => hints.push(m),
    promptListInput: null,
    componentScreen: null,
  };
  let settleListener = null;
  const termBuf = {
    rows,
    cols: 80,
    lines: [],
    brdListLines: [],
    brdListLineNums: [],
    listRenderMode: "native",
    listRenderOwner: null,
    lineChangeds: new Array(rows).fill(false),
    changed: false,
    settleSnapshot: null,
    startedEasyReading: false,
    _rowTexts: new Array(rows).fill(""),
    getRowText(r) {
      return this._rowTexts[r] || "";
    },
    addEventListener(name, fn) {
      if (name === "screenSettled") settleListener = fn;
    },
    notify() {},
    // 餵一幀畫面進 session（模擬 term_buf 的 screenSettled）。
    feed(rowTexts, { curX = 0, curY = 3, changedRows = null } = {}) {
      this._rowTexts = rowTexts;
      this.cur_x = curX;
      this.cur_y = curY;
      this.settleSnapshot = {
        curX,
        curY,
        changedRows: changedRows || new Set([3]),
        cursorMoved: true,
      };
      settleListener();
    },
  };
  const queue = {
    idle: true,
    inFlightKind: null,
    enqueue(cmd) {
      enqueued.push(cmd);
    },
    onSettle() {
      return null;
    },
    flush() {},
    flushPending() {},
    flushPendingKind(prefix) {
      this.pendingKindFlushed = prefix;
    },
    expedite(ms) {
      this.expedited = ms;
    },
    hasKind(prefix) {
      return enqueued.some((c) => (c.kind || "").indexOf(prefix) === 0);
    },
    flushKind() {},
  };
  const s = new BoardListSession(core, view, termBuf, queue);
  return { s, termBuf, queue, enqueued, hints, view };
}

// 把一頁畫面塞進緩衝（term_view.accumulateBoardListLines 在真實路徑上做的事）。
function seedBuffer(termBuf, startNum, count) {
  termBuf.brdListLines = [];
  termBuf.brdListLineNums = [];
  for (let i = 0; i < count; ++i) {
    termBuf.brdListLines.push(rowChars(brdRow(startNum + i, "B" + (startNum + i))));
    termBuf.brdListLineNums.push(startNum + i);
  }
}

const keyEvent = (key, mods = {}) => ({
  key,
  ctrlKey: false,
  altKey: false,
  metaKey: false,
  shiftKey: false,
  ...mods,
  defaultPrevented: false,
  preventDefault() {
    this.defaultPrevented = true;
  },
});

afterEach(() => localStorage.clear());

// ---------------------------------------------------------------------------

describe("transitionBoardListSession（純 reducer）", () => {
  const settle = (o) => ({ type: "settle", ctx: "brdlist", ...o });

  test("idle：可 engage 的看板列表 ＋ pref 開著 → active（seed + start-fill）", () => {
    expect(
      transitionBoardListSession("idle", settle({ engageEligible: true }))
    ).toEqual({ next: "active", actions: ["seed", "start-fill"] });
  });

  test("idle：pref 關著就不 engage", () => {
    expect(
      transitionBoardListSession("idle", settle({ engageEligible: false })).next
    ).toBe("idle");
  });

  test("idle：不在本期範圍的看板列表（全部看板／newflag）不 engage", () => {
    expect(
      transitionBoardListSession(
        "idle",
        settle({ ctx: "brdlist-other", engageEligible: true })
      ).next
    ).toBe("idle");
  });

  test("active：同變體的看板列表 → 續抓；換了變體 → 整份重建（編號空間換了）", () => {
    expect(
      transitionBoardListSession("active", settle({ sameVariant: true })).actions
    ).toEqual(["continue-fill"]);
    expect(
      transitionBoardListSession("active", settle({ sameVariant: false })).actions
    ).toEqual(["rebuild"]);
  });

  test("active：進板 → suspended（緩衝留著）；回主功能表 → 收攤回 idle", () => {
    // 進板＝還會從同一個 choose_board 退回來 ⇒ 緩衝與捲動錨留著，
    // 退板時原樣接上（不變量 N6）。主功能表＝真的離開，上一層是另一個編號空間。
    expect(
      transitionBoardListSession("active", settle({ ctx: "article-list" }))
    ).toEqual({ next: "suspended", actions: ["suspend"] });
    expect(transitionBoardListSession("active", settle({ ctx: "menu" }))).toEqual({
      next: "idle",
      actions: ["cleanup"],
    });
  });

  test("suspended：退回同一份清單 → resume-in-place（捲動錨不動）", () => {
    expect(
      transitionBoardListSession(
        "suspended",
        settle({ sameVariant: true, landedSameList: true, engageEligible: true })
      )
    ).toEqual({ next: "active", actions: ["resume-in-place"] });
  });

  test("suspended：落到別份清單（目錄看板遞迴／換變體）→ 整份重建", () => {
    // 分類看板的目錄列 Enter 會遞迴進另一份 choose_board：footer 變體一模一樣、
    // 編號同樣是絕對位置 ⇒ 只比 variant 會把兩份清單混進同一個緩衝。
    for (const o of [
      { sameVariant: true, landedSameList: false },
      { sameVariant: false, landedSameList: true },
    ])
      expect(
        transitionBoardListSession(
          "suspended",
          settle({ ...o, engageEligible: true })
        )
      ).toEqual({ next: "active", actions: ["seed", "start-fill"] });
  });

  test("suspended：板內的一切 settle 都只是 stay", () => {
    for (const ctx of ["article-list", "brdlist-other", "other"])
      expect(
        transitionBoardListSession("suspended", settle({ ctx })).next
      ).toBe("suspended");
  });

  test("suspended：回主功能表 → cleanup；交易在飛時不得插隊", () => {
    expect(
      transitionBoardListSession("suspended", settle({ ctx: "menu" }))
    ).toEqual({ next: "idle", actions: ["cleanup"] });
    // AID 退出前導段行經選單／看板列表時不得被 cleanup 的 flush 打斷（同 functionMode）。
    for (const ctx of ["menu", "brdlist"])
      expect(
        transitionBoardListSession(
          "suspended",
          settle({ ctx, inFlightKind: "aid-escape", engageEligible: true })
        )
      ).toEqual({ next: "suspended", actions: [] });
  });

  test("suspended：pref 關掉／不可 engage → 收攤", () => {
    expect(
      transitionBoardListSession("suspended", { type: "pref-off" })
    ).toEqual({ next: "idle", actions: ["cleanup"] });
    expect(
      transitionBoardListSession(
        "suspended",
        settle({ sameVariant: true, landedSameList: true, engageEligible: false })
      )
    ).toEqual({ next: "idle", actions: ["cleanup"] });
  });

  test("REGRESSION（I10）：active 收到不在本期範圍的看板列表 → 顯性切原生", () => {
    // 在我的最愛按 y 會就地變成「全部看板」（footer 變體換掉、編號空間也換掉）。
    // 沿用舊緩衝繼續畫就是畫錯的清單。
    expect(
      transitionBoardListSession("active", settle({ ctx: "brdlist-other" }))
    ).toEqual({ next: "functionMode", actions: ["enter-native"] });
  });

  test("active：交易在飛／這一幀剛被命令消費 → 中間幀，不得誤降級", () => {
    expect(
      transitionBoardListSession(
        "active",
        settle({ ctx: "other", inFlightKind: "brd-fetch-down" })
      ).next
    ).toBe("active");
    expect(
      transitionBoardListSession("active", settle({ ctx: "other", consumed: true }))
        .next
    ).toBe("active");
  });

  test("functionMode：黏性原生 —— settle 本身不解除 hold，只有情境變換才放開", () => {
    expect(
      transitionBoardListSession("functionMode", settle({ ctx: "brdlist" })).next
    ).toBe("functionMode");
    expect(
      transitionBoardListSession("functionMode", settle({ ctx: "brdlist-other" })).next
    ).toBe("functionMode");
    expect(
      transitionBoardListSession("functionMode", settle({ ctx: "menu" }))
    ).toEqual({ next: "idle", actions: ["cleanup"] });
  });

  test("functionMode：交易在飛時不得收攤（會 flush 掉自己的命令）", () => {
    expect(
      transitionBoardListSession(
        "functionMode",
        settle({ ctx: "menu", inFlightKind: "brd-leave" })
      ).next
    ).toBe("functionMode");
  });

  test("opening：任何 settle 都不轉態（落地由 queue 的 expect 判），鍵一律吞掉", () => {
    expect(transitionBoardListSession("opening", settle({ ctx: "menu" })).next).toBe(
      "opening"
    );
    expect(
      transitionBoardListSession("opening", { type: "key", keyClass: "nav" }).next
    ).toBe("opening");
    expect(
      transitionBoardListSession("opening", { type: "transaction-failed" })
    ).toEqual({ next: "functionMode", actions: ["enter-native"] });
  });

  test("pref 關掉 → 不論在哪個狀態都收攤（idle 時是 no-op）", () => {
    expect(transitionBoardListSession("active", { type: "pref-off" })).toEqual({
      next: "idle",
      actions: ["cleanup"],
    });
    expect(
      transitionBoardListSession("idle", { type: "pref-off" }).actions
    ).toEqual([]);
  });
});

// ---------------------------------------------------------------------------

describe("engage / 收攤", () => {
  test("進到我的最愛 → active，並宣告 buf.listRenderMode 的所有權", () => {
    const { s, termBuf } = makeSession();
    termBuf.feed(brdScreenRows());
    expect(s.state).toBe("active");
    expect(termBuf.listRenderMode).toBe("buffer");
    expect(termBuf.listRenderOwner).toBe("board-list");
  });

  test("pref 關著就不接管（畫面維持原生）", () => {
    const { s, termBuf } = makeSession({ prefOn: false });
    termBuf.feed(brdScreenRows());
    expect(s.state).toBe("idle");
    expect(termBuf.listRenderMode).toBe("native");
  });

  // REGRESSION：設定頁「BBS 終端機大小 → 固定字體大小」的列數是由視窗高度反推
  // （term_size.calcTermSize），可視高 > 480px 就 > 24 列 ⇒ 舊碼的 `rows === 24`
  // 讓整個功能靜默失效（勾了設定完全沒反應）。下界 24 照 mbbsd/term.c:55。
  test("REGRESSION：非 24 列的終端機（固定字體大小模式）照樣接管", () => {
    const { s, termBuf } = makeSession({ rows: 40 });
    expect(s._engageEligible()).toBe(true);
    termBuf.feed(brdScreenRows({ count: 36, totalRows: 40 }), { curY: 3 });
    expect(s.state).toBe("active");
    expect(termBuf.listRenderMode).toBe("buffer");
    expect(termBuf.listRenderOwner).toBe("board-list");
  });

  test("落到主功能表 → 收攤，所有權釋放回原生", () => {
    const { s, termBuf } = makeSession();
    termBuf.feed(brdScreenRows());
    const menu = new Array(24).fill("");
    menu[0] = "【主功能表】 批踢踢實業坊";
    termBuf.feed(menu, { curY: 5 });
    expect(s.state).toBe("idle");
    expect(termBuf.listRenderMode).toBe("native");
    expect(termBuf.listRenderOwner).toBeNull();
  });

  // 看板列表的 header 是**自己的**常數（BRD_HEADER_ROWS，與文章列表的
  // LIST_HEADER_ROWS 同值但語意不同）。滑鼠座標鏈兩種列表共用，所以「render row
  // ↔ body idx」的換算一律走 session 的 headerRows()，不得寫死任一常數。
  test("列號換算走 session 的 headerRows()（不是寫死的常數）", () => {
    const mk = () => {
      const ctx = makeSession();
      ctx.termBuf.feed(brdScreenRows());
      seedBuffer(ctx.termBuf, 1, 20);
      ctx.s._serverNum = ctx.s._selectedNum; // 真游標已同步 ⇒ 開板不必先跳號
      return ctx;
    };
    // baseline：header = 3 ⇒ render row 3 是 body 第 0 項，點下去會開板。
    // （少了這段，下面那條會在「其實根本沒走到換算」的情況下沉默通過。）
    const base = mk();
    expect(base.s.headerRows()).toBe(3);
    base.s.onMouseClick(3, 10);
    expect(base.s.state).toBe("opening");
    expect(base.s._selectedNum).toBe(1);

    // headerRows 換成 4 ⇒ 同一個 render row 落在 header 區，不得開板。
    const moved = mk();
    moved.s.headerRows = () => 4;
    moved.s.onMouseClick(3, 10);
    expect(moved.s.state).toBe("active");
    // row 4 才是 body 第 0 項。
    moved.s.onMouseClick(4, 10);
    expect(moved.s.state).toBe("opening");
    expect(moved.s._selectedNum).toBe(1);
  });

  test("disable()：pref 關掉一律回到原生", () => {
    const { s, termBuf } = makeSession();
    termBuf.feed(brdScreenRows());
    s.disable();
    expect(s.state).toBe("idle");
    expect(termBuf.listRenderMode).toBe("native");
  });
});

// ---------------------------------------------------------------------------

describe("鍵盤白名單（board.c:1751-1840 的同義鍵）", () => {
  // _classifyKey 讀 this._autoResumeEnabled()（A 類鍵的 pref 閘門），所以要給一個
  // 有那支方法的 receiver。預設開＝產品預設值。
  const cls = (key, mods, autoResume = true) =>
    BoardListSession.prototype._classifyKey.call(
      { _autoResumeEnabled: () => autoResume },
      keyEvent(key, mods)
    );

  test("導覽鍵：board.c 的同義鍵集合（PgUp 多一個 'b'、Home 是 '0'）", () => {
    expect(cls("ArrowUp")).toEqual({ class: "nav", op: "up" });
    expect(cls("k")).toEqual({ class: "nav", op: "up" });
    expect(cls("p")).toEqual({ class: "nav", op: "up" });
    expect(cls("j")).toEqual({ class: "nav", op: "down" });
    expect(cls("n")).toEqual({ class: "nav", op: "down" });
    expect(cls("b")).toEqual({ class: "nav", op: "pgup" });
    expect(cls("P")).toEqual({ class: "nav", op: "pgup" });
    expect(cls(" ")).toEqual({ class: "nav", op: "pgdn" });
    expect(cls("N")).toEqual({ class: "nav", op: "pgdn" });
    expect(cls("0")).toEqual({ class: "nav", op: "home" });
    expect(cls("$")).toEqual({ class: "nav", op: "end" });
  });

  // 'e' 在 board.c 新舊兩代都是離開：舊 choose_board `case 'e': case KEY_LEFT: … ch = 'q'`、
  // newui `board.c#boardlist_cmds` `{ 'e', …, board_cmd_quit }`。以前誤分成 passthrough
  // （切原生鏡像繞一圈才離開）。
  test("開／離開：'r'/'l' 也是開，'e' 也是離開（board.c 新舊版皆然）", () => {
    expect(cls("Enter").class).toBe("open");
    expect(cls("r").class).toBe("open");
    expect(cls("l").class).toBe("open");
    expect(cls("ArrowLeft").class).toBe("leave");
    expect(cls("q").class).toBe("leave");
    expect(cls("e").class).toBe("leave");
  });

  test("1-9 收集跳號；改寫清單／換編號空間的鍵一律 passthrough（回來要整份重建）", () => {
    expect(cls("5")).toEqual({ class: "jump-digit", digit: "5" });
    // `*`（tag all）刻意留在 B 類：它一次翻掉整份清單的 tag 標記，緩衝裡其他頁
    // 會殘留舊標記 ⇒ 必須切原生、回來整份重建。
    for (const k of ["y", "c", "/", "a", "D", "m", "S", "s", "*"])
      expect(cls(k).class).toBe("passthrough");
  });

  test("A 類鍵（t / v / V：board.c 原地重繪）→ native-inplace，全程不切原生", () => {
    // 枚舉即合約（board.c#choose_board）：t 是 fav_tag + fall through KEY_DOWN、
    // v/V 是 brc_toggle_all_read → show_brdlist 原地重畫。三者都不開 prompt、
    // 不換編號空間 ⇒ 走凍結交易。
    for (const k of ["t", "v", "V"]) expect(cls(k).class).toBe("native-inplace");
  });

  test("pref enableListNativeAutoResume 關掉 → A 類鍵整組落回 passthrough（逐位元回到舊行為）", () => {
    for (const k of ["t", "v", "V"]) expect(cls(k, {}, false).class).toBe("passthrough");
  });

  test("送不出 byte 的鍵（F1 / CapsLock）→ ignore，不轉態也不 preventDefault", () => {
    expect(cls("F1").class).toBe("ignore");
    expect(cls("CapsLock").class).toBe("ignore");
  });
});

// ---------------------------------------------------------------------------

describe("本地導覽（游標夾住，不照抄 PTT 的 wrap）", () => {
  function activeSession(count = 40) {
    const { s, termBuf, queue, enqueued, hints } = makeSession();
    termBuf.feed(brdScreenRows());
    seedBuffer(termBuf, 1, count);
    s._edgeUp = true;
    s._edgeDown = true;
    s._selectedNum = 1;
    s._topNum = 1;
    return { s, termBuf, queue, enqueued, hints };
  }

  test("REGRESSION：第一項按 ↑ **停在原地**（board.c 會 wrap 到最後一項）", () => {
    const { s } = activeSession();
    s.onKeyDown(keyEvent("ArrowUp"));
    expect(s._selectedNum).toBe(1);
  });

  test("REGRESSION：第一項按 PgUp 停在第一項（board.c 會 fall-through 到 KEY_END）", () => {
    const { s } = activeSession();
    s.onKeyDown(keyEvent("PageUp"));
    expect(s._selectedNum).toBe(1);
  });

  test("REGRESSION：最後一項按 ↓／PgDn 停在最後（board.c 會回捲到第 1 項）", () => {
    const { s } = activeSession();
    s._selectedNum = 40;
    s._topNum = 21;
    s.onKeyDown(keyEvent("ArrowDown"));
    expect(s._selectedNum).toBe(40);
    s.onKeyDown(keyEvent("PageDown"));
    expect(s._selectedNum).toBe(40);
  });

  test("PgDn 以視口頂為基準往下一整頁（p_lines=20）", () => {
    const { s } = activeSession();
    s.onKeyDown(keyEvent("PageDown"));
    expect(s._selectedNum).toBe(21);
  });

  // 合約變更 2026-09-05（與 list_session 同步）：Home/End 一律走 server 並送
  // 原生鍵。board.c:1768/1830 CONFIRMED —— KEY_END → num = brdnum-1、
  // KEY_HOME/'0' → num = 0。邊界已確認也照送（舊碼在這裡是本地瞬移＋零 byte）。
  test("End／Home 一律送原生鍵交易，不本地跳", () => {
    for (const [key, kind, keys] of [
      ["End", "jump-end", "\x1b[4~"],
      ["Home", "jump-home", "\x1b[1~"]
    ]) {
      const { s, enqueued } = activeSession();
      s._edgeUp = true;
      s._edgeDown = true;
      s.onKeyDown(keyEvent(key));
      expect(enqueued.map((c) => c.kind)).toEqual([BRD_CMD_PREFIX + kind]);
      expect([enqueued[0].keys, enqueued[0].fullRepaint]).toEqual([keys, true]);
    }
  });

  // REGRESSION 2026-09-05（與 list_session 同一個洞）：舊碼
  // `if (!this._queue.idle) return;` 讓背景抓頁在飛時整個按鍵靜默消失。
  test("背景抓頁在飛時 End 仍送得出去（舊碼靜默丟棄 → 紅）", () => {
    const { s, queue, enqueued } = activeSession();
    queue.idle = false;
    queue.inFlightKind = BRD_CMD_PREFIX + "fetch-down";
    s.onKeyDown(keyEvent("End"));
    expect(enqueued.map((c) => c.kind)).toEqual([BRD_CMD_PREFIX + "jump-end"]);
    // 前景優先：排隊中的抓頁丟掉、在飛的那筆縮短等待（不 flush，保持配對）。
    expect(queue.pendingKindFlushed).toBe(BRD_CMD_PREFIX + "fetch");
    expect(queue.expedited).toBe(250);
  });

  // REGRESSION（同 list_session）：End 還沒落地就按 Enter ⇒ 進的是按 End 之前選的那一板。
  test("End 在路上就按 Enter ⇒ 等落地才進板，進的是最後一板；又按了別的鍵就不進", () => {
    for (const cancel of [false, true]) {
      const { s, enqueued } = activeSession();
      s.onKeyDown(keyEvent("End"));
      s.onKeyDown(keyEvent("Enter"));
      expect(enqueued).toHaveLength(1);
      if (cancel) s.onKeyDown(keyEvent("ArrowUp"));
      const last = s._termBuf.brdListLineNums[s._termBuf.brdListLineNums.length - 1];
      enqueued[0].expect({}, { brd: { parked: true, cursorNum: last } });
      enqueued[0].onDone();
      expect(s.state).toBe(cancel ? "active" : "opening");
      if (!cancel) expect(s._selectedNum).toBe(last);
    }
  });

  test("連按 End 只排一筆", () => {
    const { s, queue, enqueued } = activeSession();
    queue.idle = false;
    s.onKeyDown(keyEvent("End"));
    s.onKeyDown(keyEvent("End"));
    expect(enqueued.length).toBe(1);
  });
});

// ---------------------------------------------------------------------------

// 遠跳（Home/End）期間 evict 的樞紐必須是落點那一側 —— 與 ListSession 同構的同一個
// bug（2026-09-10 回報「好讀列表 Home/End 有時失效」）。
// 樞紐若還是「跳之前的視口頂」，evictListBuffer 的「砍離樞紐最遠的那一端」正好把剛
// 落地的那一頁砍掉（緩衝吃滿 MAX_LIST_ROWS 時）。
describe("evictPivot（遠跳期間改用落點樞紐）", () => {
  test("沒有遠跳在飛 → 視口優先，退路才是選取", () => {
    const { s } = makeSession();
    s._topNum = 115;
    s._selectedNum = 100;
    expect(s.evictPivot()).toBe(115);
    s._topNum = null;
    expect(s.evictPivot()).toBe(100);
  });

  test("遠跳在飛 → 與 prunePivot 同一個覆寫（null 留板尾、1 留第 1 項）", () => {
    const { s } = makeSession();
    s._topNum = 115;
    s._selectedNum = 100;
    s._prunePivotOverride = null; // brd-jump-end 在飛
    expect(s.evictPivot()).toBe(null);
    expect(s.prunePivot()).toBe(null);
    s._prunePivotOverride = 1; // brd-jump-home 在飛
    expect(s.evictPivot()).toBe(1);
    s._prunePivotOverride = undefined;
    expect(s.evictPivot()).toBe(115);
  });
});

describe("數字跳號（看板列表）", () => {
  test("輸入超長數字：送出的鍵只含數字（不可送出指數記號 1e+21 ⇒ server 收成 121）", () => {
    // board.c 的數字鍵走 stuff.c#search_num：NUMECHO 只收數字、最多 8 位，超過總數夾到最後。
    for (const val of ["1000000000000000000000", "123456789"]) {
      const { s, termBuf, view, enqueued } = makeSession();
      let inputCb = null;
      view.promptListInput = (l, i, cb) => (inputCb = cb);
      termBuf.feed(brdScreenRows());
      seedBuffer(termBuf, 1, 20);
      s.onKeyDown(keyEvent("1"));
      inputCb(val);
      const jump = enqueued.find((c) => c.kind === BRD_CMD_PREFIX + "jump-number");
      expect({ val, keys: jump && jump.keys }).toEqual({ val, keys: "99999999\r" });
    }
  });
});

describe("抓頁（跳號一腿，不用會 wrap 的 PgUp/PgDn）", () => {
  test("往下抓：跳到緩衝底端的下一號，帶 \\f 保證有回應", () => {
    const { s, termBuf, enqueued } = makeSession();
    termBuf.feed(brdScreenRows());
    seedBuffer(termBuf, 1, 20);
    s._fillPages = 0;
    s._enqueueFetch(1, "key");
    expect(enqueued).toHaveLength(1);
    expect(enqueued[0].keys).toBe("21\r");
    expect(enqueued[0].fullRepaint).toBe(true);
    expect(enqueued[0].kind.startsWith(BRD_CMD_PREFIX)).toBe(true);
  });

  test("往下抓卻停在原地 ⇒ 板尾（search_num 夾住），設 edgeDown 且不再送", () => {
    const { s, termBuf, enqueued } = makeSession();
    termBuf.feed(brdScreenRows());
    seedBuffer(termBuf, 1, 20);
    s._enqueueFetch(1, "key");
    const cmd = enqueued[0];
    // 落點編號 20 ＝ base，代表 21 被夾回 20 ⇒ 到底了
    const facts = { brd: { parked: true, cursorNum: 20 } };
    expect(cmd.expect(null, facts)).toBe(true);
    cmd.onDone();
    expect(s._edgeDown).toBe(true);
  });

  test("已經在第 1 項時往上不送任何 byte，直接確認上緣", () => {
    const { s, termBuf, enqueued } = makeSession();
    termBuf.feed(brdScreenRows());
    seedBuffer(termBuf, 1, 20);
    s._enqueueFetch(-1, "key");
    expect(enqueued).toHaveLength(0);
    expect(s._edgeUp).toBe(true);
  });

  test("REGRESSION：落在最後一頁時，往下到邊之後要**換方向往上**補", () => {
    // `choose_board` 的 `num` 是 static（board.c:1646）⇒ PTT 記得上次離開的位置，
    // 進來常常直接落在最後一頁。只往下填的話那一腿一次就撞到板尾，背景填充就此
    // 結束，畫面只剩落點那幾列 ＋ 一整片空白列（2026-09-03 live 實測 buffered=4）。
    const { s, termBuf, enqueued } = makeSession();
    termBuf.feed(brdScreenRows({ startNum: 21, count: 4 }), { curY: 3 });
    seedBuffer(termBuf, 21, 4); // 落點頁＝板尾那 4 項
    expect(s.state).toBe("active");
    s._fillTarget = 200;
    s._fillPages = 0;
    s._edgeUp = false;
    s._edgeDown = false;
    s._topNum = 21;
    s._maybeFill();
    // 第一腿往下 → 被 search_num 夾住 ⇒ 板尾
    expect(enqueued).toHaveLength(1);
    expect(enqueued[0].keys).toBe("25\r");
    // 落點停在 24（＝base）⇒ search_num 夾住了，也就是板尾
    enqueued[0].expect(null, { brd: { parked: true, cursorNum: 24 } });
    enqueued[0].onDone();
    expect(s._edgeDown).toBe(true);
    // **關鍵**：緊接著要有第二腿往上，否則上面整份清單永遠補不回來
    expect(enqueued).toHaveLength(2);
    expect(enqueued[1].keys).toBe("20\r");
    expect(enqueued[1].kind).toBe(BRD_CMD_PREFIX + "fetch-up");
  });

  test("兩端都確認之後就停手（不得無限往返）", () => {
    const { s, termBuf, enqueued } = makeSession();
    termBuf.feed(brdScreenRows({ startNum: 1, count: 20 }));
    seedBuffer(termBuf, 1, 20);
    s._edgeUp = true;
    s._edgeDown = true;
    s._fillTarget = 200;
    s._maybeFill();
    expect(enqueued).toHaveLength(0);
  });

  test("抓頁逾時是良性的：當作到邊、不切模式", () => {
    const { s, termBuf, enqueued } = makeSession();
    termBuf.feed(brdScreenRows());
    seedBuffer(termBuf, 1, 20);
    s._enqueueFetch(1, "fill");
    enqueued[0].onFail("timeout");
    expect(s._edgeDown).toBe(true);
    expect(s.state).toBe("active");
    expect(termBuf.listRenderMode).toBe("buffer");
  });
});

// ---------------------------------------------------------------------------

describe("Enter 進看板", () => {
  function ready() {
    const ctx = makeSession();
    ctx.termBuf.feed(brdScreenRows());
    seedBuffer(ctx.termBuf, 1, 20);
    ctx.s._selectedNum = 3;
    ctx.s._serverNum = 3; // 真游標已同步 ⇒ 不必先跳號
    return ctx;
  }

  test("一般看板：送 Enter，落地後交還畫面讓另一邊接手", () => {
    const { s, termBuf, enqueued } = ready();
    s.onKeyDown(keyEvent("Enter"));
    expect(s.state).toBe("opening");
    expect(termBuf.listRenderMode).toBe("frozen");
    const cmd = enqueued[enqueued.length - 1];
    expect(cmd.keys).toBe("\r");
    // 任何一幀 settle 都是回應：落點可能是進板畫面、文章列表，也可能是進了
    // 資料夾／群組看板的另一份看板列表，一律交還畫面後由內容重新決定。
    expect(cmd.expect()).toBe(true);
    cmd.onDone();
    // 落點未知（facts 缺）⇒ 保留緩衝等退板指紋判（見 _enqueueLandingKey）。
    expect(s.state).toBe("suspended");
    expect(termBuf.listRenderMode).toBe("native");
  });

  test("REGRESSION：分隔線列不得送 Enter（board.c 直接 break ⇒ 零回應會凍畫面）", () => {
    const { s, termBuf, enqueued, hints } = ready();
    termBuf.brdListLines[2] = rowChars(lineRow(3));
    s.onKeyDown(keyEvent("Enter"));
    expect(enqueued).toHaveLength(0);
    expect(s.state).toBe("active");
    expect(termBuf.listRenderMode).toBe("buffer");
    expect(hints.length).toBe(1); // 吞掉不得無聲
  });

  test("REGRESSION：禁入／隱板列同樣不得送 Enter（HasBoardPerm 為假，零回應）", () => {
    const { s, enqueued, termBuf, hints } = ready();
    termBuf.brdListLines[2] = rowChars(blockedRow(3, "SYSOP"));
    s.onKeyDown(keyEvent("Enter"));
    expect(enqueued).toHaveLength(0);
    expect(s.state).toBe("active");
    expect(hints.length).toBe(1);
  });

  test("真游標落後選取時先跳號同步（choose_board 的 num 是 static，會決定落點）", () => {
    const { s, enqueued } = ready();
    s._serverNum = 1;
    s._selectedNum = 7;
    s.onKeyDown(keyEvent("Enter"));
    expect(enqueued).toHaveLength(1);
    expect(enqueued[0].keys).toBe("7\r");
    expect(enqueued[0].kind).toBe(BRD_CMD_PREFIX + "open-sync-jump");
    // 同步腿落地後才送 Enter（同 tick 直送會踩 pttbbs typeahead）
    enqueued[0].onDone();
    expect(enqueued[1].keys).toBe("\r");
  });

  // 背景抓頁的跳號（`N⏎`）在線上時，真游標正往 N 走，`_serverNum` 要等它 onDone 才更新
  // ⇒ 拿舊值判斷「選取＝真游標」就不跳號直接送 ⏎，進到抓頁落點那一板（同 list_session#_serverCursorAt）。
  test("REGRESSION：背景抓頁在線上時 _serverNum 是舊值 ⇒ Enter 先跳號同步", () => {
    const { s, queue, enqueued } = ready();
    s._serverNum = 7;
    s._selectedNum = 7;
    queue.idle = false;
    queue.inFlightKind = BRD_CMD_PREFIX + "fetch-down";
    s.onKeyDown(keyEvent("Enter"));
    expect(enqueued[0].keys).toBe("7\r");
    expect(enqueued[0].kind).toBe(BRD_CMD_PREFIX + "open-sync-jump");
  });

  test("REGRESSION：End 落地後 _serverNum 跟著落點（之後選回原列按 Enter 要先同步）", () => {
    const { s, queue, enqueued } = ready();
    s._serverNum = 7;
    s._selectedNum = 7;
    s.onKeyDown(keyEvent("End"));
    const end = enqueued.find((c) => c.kind === BRD_CMD_PREFIX + "jump-end");
    expect(end.expect(null, { brd: { parked: true, cursorNum: 60 } })).toBe(true);
    end.onDone();
    expect(s._serverNum).toBe(60);
    queue.idle = true;
    queue.inFlightKind = null;
    s._selectedNum = 7;
    enqueued.length = 0;
    s.onKeyDown(keyEvent("Enter"));
    expect(enqueued[0].keys).toBe("7\r");
  });

  test("REGRESSION：同步腿只認同一份清單 —— 換了清單同編號是別的看板，不得接著送 Enter", () => {
    const { s, termBuf, enqueued } = ready();
    s._serverNum = 1;
    s._selectedNum = 7;
    s.onKeyDown(keyEvent("Enter"));
    const sync = enqueued[0];
    const landedFacts = (bodyRows) => {
      termBuf._rowTexts = brdScreenRows({ bodyRows });
      termBuf.cur_y = 3 + 6;
      return s._collectFacts(null);
    };
    const same = Array.from({ length: 20 }, (_, i) => brdRow(1 + i, "B" + (1 + i)));
    const other = Array.from({ length: 20 }, (_, i) => brdRow(1 + i, "C" + (1 + i)));
    expect(sync.expect(null, landedFacts(same))).toBe(true);
    // 同變體、同編號，但板名整頁對不上（目錄看板遞迴進另一份 choose_board）
    expect(sync.expect(null, landedFacts(other))).toBe(false);
    // 游標列是分隔線（解析不出板名）不算矛盾
    const withLine = same.slice();
    withLine[6] = lineRow(7);
    expect(sync.expect(null, landedFacts(withLine))).toBe(true);
    // 變體換了
    s._variant = "class";
    expect(sync.expect(null, landedFacts(same))).toBe(false);
  });
});

// ---------------------------------------------------------------------------

describe("離開（←/q）", () => {
  test("先同步真游標再送 ←，落地後收攤（上層可能是主功能表或另一份看板列表）", () => {
    const { s, termBuf, enqueued } = makeSession();
    termBuf.feed(brdScreenRows());
    seedBuffer(termBuf, 1, 20);
    s._selectedNum = 5;
    s._serverNum = 1;
    s.onKeyDown(keyEvent("ArrowLeft"));
    expect(enqueued[0].keys).toBe("5\r");
    enqueued[0].onDone();
    expect(enqueued[1].keys).toBe("\x1b[D");
    enqueued[1].onDone();
    expect(s.state).toBe("idle");
    expect(termBuf.listRenderMode).toBe("native");
  });
});

// ---------------------------------------------------------------------------

describe("佇列所有權（與 ListSession 共用同一條 CommandQueue）", () => {
  test("in-flight 不是 brd- 開頭時**不得**呼叫 queue.onSettle", () => {
    const { s, termBuf, queue } = makeSession();
    let calls = 0;
    queue.onSettle = () => {
      calls++;
      return null;
    };
    queue.inFlightKind = "prefetch-down"; // ListSession 的命令
    termBuf.feed(brdScreenRows());
    expect(calls).toBe(0);
    queue.inFlightKind = BRD_CMD_PREFIX + "fetch-down";
    termBuf.feed(brdScreenRows());
    expect(calls).toBe(1);
    expect(s).toBeTruthy();
  });

  test("收攤只清自己的命令（flushKind），不得整條 flush 掉別人的", () => {
    const { s, termBuf, queue } = makeSession();
    const flushed = [];
    queue.flushKind = (p) => flushed.push(p);
    queue.flush = () => flushed.push("ALL");
    termBuf.feed(brdScreenRows());
    const menu = new Array(24).fill("");
    menu[0] = "【主功能表】 批踢踢實業坊";
    termBuf.feed(menu, { curY: 5 });
    expect(flushed).toEqual([BRD_CMD_PREFIX]);
    expect(s.state).toBe("idle");
  });
});

// ---------------------------------------------------------------------------
// 非導覽操作完成後自動回平滑捲動（pref enableListNativeAutoResume，2026-09-03）
// ---------------------------------------------------------------------------
// 與 list_session 同一套設計；差別是回復＝**重新 seed**（_enterNative 已把緩衝
// 整份丟掉），而且**不可以走「回 idle 等下一個 settle」**——畫面靜止時不會再有
// settle，那會卡死。

describe("reducer：functionMode × resume-probe（看板列表）", () => {
  const probe = (extra = {}) => ({
    type: "resume-probe",
    ctx: "brdlist",
    holdReason: "passthrough",
    inFlightKind: null,
    consumed: false,
    sameVariant: false,
    engageEligible: true,
    withinResumeGrace: false,
    ...extra,
  });

  test("條件全中 → 直接回 active 並重新 seed（不得先回 idle）", () => {
    expect(transitionBoardListSession("functionMode", probe())).toEqual({
      next: "active",
      actions: ["seed", "start-fill"],
    });
  });

  test.each([
    ["external hold（AID／長推文停泊）", { holdReason: "external" }],
    ["沒有停泊", { holdReason: null }],
    ["命令還在線上", { inFlightKind: BRD_CMD_PREFIX + "native-key" }],
    ["畫面不是可接管的看板列表", { ctx: "brdlist-other" }],
    ["回到選單", { ctx: "menu" }],
    ["pref 關／非 24 列", { engageEligible: false }],
  ])("%s → stay 鏡像", (_label, extra) => {
    expect(transitionBoardListSession("functionMode", probe(extra))).toEqual({
      next: "functionMode",
      actions: [],
    });
  });
});

describe("reducer：回復後的寬限窗（不變量 N4，看板列表）", () => {
  const settle = (extra = {}) => ({
    type: "settle",
    ctx: "other",
    inFlightKind: null,
    consumed: false,
    sameVariant: true,
    engageEligible: true,
    holdReason: null,
    withinResumeGrace: false,
    ...extra,
  });
  test("grace 內的殘餘幀 → stay（不得 banner／不得切原生）", () => {
    expect(
      transitionBoardListSession("active", settle({ withinResumeGrace: true }))
    ).toEqual({ next: "active", actions: [] });
  });
  test("grace 外 → 照舊自癒降級", () => {
    expect(transitionBoardListSession("active", settle())).toEqual({
      next: "functionMode",
      actions: ["enter-native"],
    });
  });
});

describe("靜置探針（看板列表 session）", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function parked() {
    const h = makeSession();
    h.termBuf.feed(brdScreenRows());
    expect(h.s.state).toBe("active");
    // 按一個 B 類鍵（`/` 中文關鍵字搜尋）→ 切原生鏡像
    h.s.onKeyDown(keyEvent("/"));
    h.enqueued[h.enqueued.length - 1].onDone &&
      h.enqueued[h.enqueued.length - 1].onDone();
    expect(h.s.state).toBe("functionMode");
    expect(h.s._holdReason).toBe("passthrough");
    return h;
  }

  test("原生操作完成、畫面靜下來 → 自動重新 engage（seed）", () => {
    const h = parked();
    h.termBuf._rowTexts = brdScreenRows();
    h.termBuf.cur_x = 0;
    h.termBuf.cur_y = 3;
    vi.advanceTimersByTime(400);
    expect(h.s.state).toBe("active");
    expect(h.s._renderMode).toBe("buffer");
    expect(h.hints.some((m) => m.includes("平滑捲動"))).toBe(true);
  });

  test("使用者還在打字（又送了 byte）→ 重新計時，不搶畫面", () => {
    const h = parked();
    h.termBuf._rowTexts = brdScreenRows();
    h.termBuf.cur_x = 0;
    h.termBuf.cur_y = 3;
    vi.advanceTimersByTime(200);
    h.s.noteNativeInput();
    vi.advanceTimersByTime(200);
    expect(h.s.state).toBe("functionMode");
    vi.advanceTimersByTime(100);
    expect(h.s.state).toBe("active");
  });

  test("external hold（beginExternalNavigation）→ 永不自動解除（不變量 N1）", () => {
    const h = makeSession();
    h.termBuf.feed(brdScreenRows());
    h.s.beginExternalNavigation();
    expect(h.s._holdReason).toBe("external");
    expect(h.s._resumeProbe).toBe(null);
    vi.advanceTimersByTime(5000);
    expect(h.s.state).toBe("functionMode");
  });

  test("pref 關掉 → 一次探針都沒排，停在原生（逐位元回到舊行為）", () => {
    const h = makeSession(); // makeSession 自己會寫 pref ⇒ 關掉要在它之後
    h.termBuf.feed(brdScreenRows());
    window.localStorage.setItem(
      "pttchrome.pref.v1",
      JSON.stringify({
        values: {
          enableBoardListSmoothScroll: true,
          enableListNativeAutoResume: false,
        },
      })
    );
    h.s.onKeyDown(keyEvent("/"));
    expect(h.s._resumeProbe).toBe(null);
    vi.advanceTimersByTime(5000);
    expect(h.s.state).toBe("functionMode");
  });
});

describe("B 類 passthrough 的命令形狀", () => {
  test("代送的鍵尾附 \\f（PTT 忽略該鍵時是零 byte 零 settle，否則要空等 3s）", () => {
    const h = makeSession();
    h.termBuf.feed(brdScreenRows());
    seedBuffer(h.termBuf, 1, 20);
    h.s._selectedNum = 5;
    h.s._serverNum = 5; // 已同步 ⇒ 免 sync 腿
    h.enqueued.length = 0;
    h.s.onKeyDown(keyEvent("/"));
    const cmd = h.enqueued[0];
    expect(cmd.kind).toBe(BRD_CMD_PREFIX + "native-key");
    expect(cmd.keys).toBe("/");
    expect(cmd.fullRepaint).toBe(true);
    expect(cmd.timeoutMs).toBe(3000); // 不凍畫面 ⇒ 維持長窗（撐住 settle 吸收）
  });

  test("Ctrl-C/A/V 放行給 app 層，但 Ctrl-X 走 sync 腿代送 \\x18", () => {
    // 與 list_keys.test.js 同一條回歸（2026-09-19 Ctrl+X）。兩個 session 共用
    // term_keyboard.isBrowserClipboardEvent，'x' 不在裡面：終端機沒有剪下對象，
    // 舊碼放行的後果是裸送 ^X、跳過 cursor-sync 腿。
    for (const k of ["c", "a", "v"]) {
      const h = makeSession();
      h.termBuf.feed(brdScreenRows());
      seedBuffer(h.termBuf, 1, 20);
      h.enqueued.length = 0;
      const e = keyEvent(k, { ctrlKey: true });
      h.s.onKeyDown(e);
      expect(e.defaultPrevented).toBe(false);
      expect(h.enqueued).toEqual([]);
    }

    const h = makeSession();
    h.termBuf.feed(brdScreenRows());
    seedBuffer(h.termBuf, 1, 20);
    h.s._selectedNum = 5;
    h.s._serverNum = null; // 真游標未知 ⇒ 必須先同步
    h.enqueued.length = 0;
    const e = keyEvent("x", { ctrlKey: true });
    h.s.onKeyDown(e);
    expect(e.defaultPrevented).toBe(true);
    expect(h.enqueued[0].kind).toBe(BRD_CMD_PREFIX + "native-sync-jump");
    h.enqueued[0].onDone();
    expect(h.enqueued[1].kind).toBe(BRD_CMD_PREFIX + "native-key");
    expect(h.enqueued[1].keys).toBe("\x18");
  });
});

describe("A 類鍵的凍結交易（看板列表：t / v / V）", () => {
  test("按 v → frozen（不是 native）、緩衝保住、命令是 brd-native-inplace", () => {
    const h = makeSession();
    h.termBuf.feed(brdScreenRows());
    seedBuffer(h.termBuf, 1, 20);
    h.s._selectedNum = 5;
    h.s._serverNum = 5; // 已同步 ⇒ 直送鍵
    h.enqueued.length = 0;
    const e = keyEvent("v");
    h.s.onKeyDown(e);
    expect(e.defaultPrevented).toBe(true);
    expect(h.s._renderMode).toBe("frozen");
    expect(h.s._holdReason).toBe(null); // 不是原生小旅行
    expect(h.termBuf.brdListLineNums.length).toBe(20); // 緩衝沒被丟掉
    const cmd = h.enqueued[0];
    expect(cmd.kind).toBe(BRD_CMD_PREFIX + "native-inplace");
    expect(cmd.keys).toBe("v");
    expect(cmd.fullRepaint).toBe(true);
  });

  test("落地採用真落點、回 buffer，錨不動（不變量 N6）", () => {
    const h = makeSession();
    h.termBuf.feed(brdScreenRows());
    seedBuffer(h.termBuf, 1, 20);
    h.s._selectedNum = 5;
    h.s._serverNum = 5;
    h.s._topNum = 3;
    h.enqueued.length = 0;
    h.s.onKeyDown(keyEvent("t"));
    const cmd = h.enqueued[0];
    const landed = {
      brd: { parked: true, cursorNum: 6, variant: h.s._variant, topNum: 1 },
      rows: 24,
      curX: 0,
      curY: 4,
      rowTexts: brdScreenRows()
    };
    expect(cmd.expect(null, landed)).toBe(true);
    cmd.onDone();
    expect(h.s.state).toBe("active");
    expect(h.s._renderMode).toBe("buffer");
    expect(h.s._selectedNum).toBe(6);
    expect(h.s._topNum).toBe(3); // 錨不動
  });

  test("逾時 → 顯性降級原生＋banner（不變量 N8）", () => {
    const h = makeSession();
    h.termBuf.feed(brdScreenRows());
    seedBuffer(h.termBuf, 1, 20);
    h.s._selectedNum = 5;
    h.s._serverNum = 5;
    h.enqueued.length = 0;
    h.s.onKeyDown(keyEvent("V"));
    h.hints.length = 0;
    h.enqueued[0].onFail("timeout");
    expect(h.s._renderMode).toBe("native");
    expect(h.s._holdReason).toBe("passthrough");
    expect(h.hints.some((m) => m.includes("逾時"))).toBe(true);
  });
});

// 右鍵／長按「<板名> 設為已讀」（js/board_mark_read.js）。board.c 的 `v` 只作用在**真游標**
// 那一列 ⇒ 送 `v` 前一定要先把真游標搬過去；路徑與鍵盤按 `v` 是同一條凍結交易。
describe("右鍵「設為已讀」：markBoardReadTargetAtRow／markBoardRead", () => {
  const bodyRow = (idx) => 3 + idx;
  const engaged = () => {
    const h = makeSession();
    h.termBuf.feed(brdScreenRows());
    seedBuffer(h.termBuf, 1, 20);
    h.s.state = "active";
    h.s._renderMode = "buffer";
    return h;
  };

  test("目標＝那一列的編號與板名；header／超出序列 → null", () => {
    const h = engaged();
    expect(h.s.markBoardReadTargetAtRow(bodyRow(4))).toEqual({ num: 5, name: "B5" });
    expect(h.s.markBoardReadTargetAtRow(2)).toBe(null);
    expect(h.s.markBoardReadTargetAtRow(bodyRow(20))).toBe(null);
  });

  test("分隔線／禁入列 → null（server 不會動，選單項不出現）", () => {
    const h = engaged();
    h.termBuf.brdListLines[1] = rowChars(lineRow(2));
    h.termBuf.brdListLines[2] = rowChars(blockedRow(3, "SYSOP"));
    expect(h.s.markBoardReadTargetAtRow(bodyRow(1))).toBe(null);
    expect(h.s.markBoardReadTargetAtRow(bodyRow(2))).toBe(null);
  });

  test("非 buffer（原生鏡像／凍結中）→ null", () => {
    const h = engaged();
    h.s._renderMode = "native";
    expect(h.s.markBoardReadTargetAtRow(bodyRow(4))).toBe(null);
    h.s._renderMode = "frozen";
    expect(h.s.markBoardReadTargetAtRow(bodyRow(4))).toBe(null);
  });

  test("真游標不在那一列 → 先跳號同步，落地後才送 v；全程凍結交易", () => {
    const h = engaged();
    h.s._selectedNum = 1;
    h.s._serverNum = 1;
    h.enqueued.length = 0;
    const done = vi.fn();
    expect(h.s.markBoardRead(5, { onDone: done })).toBe(true);
    expect(h.s._selectedNum).toBe(5);
    expect(h.s._renderMode).toBe("frozen");
    expect(h.enqueued).toHaveLength(1);
    expect(h.enqueued[0].keys).toBe("5\r");
    expect(h.enqueued[0].kind).toBe(BRD_CMD_PREFIX + "inplace-sync-jump");
    h.enqueued[0].onDone();
    const v = h.enqueued[1];
    expect(v.keys).toBe("v");
    expect(v.kind).toBe(BRD_CMD_PREFIX + "native-inplace");
    const landed = {
      brd: { parked: true, cursorNum: 5, variant: h.s._variant, topNum: 1 },
      rows: 24,
      curX: 0,
      curY: 7,
      rowTexts: brdScreenRows(),
    };
    expect(v.expect(null, landed)).toBe(true);
    v.onDone();
    expect(h.s._renderMode).toBe("buffer");
    expect(done).toHaveBeenCalledTimes(1);
  });

  test("選單開著期間緩衝換掉、同編號變成別的看板 → 不送任何 byte，提示失敗", () => {
    const h = engaged();
    h.s._selectedNum = 1;
    h.s._serverNum = 1;
    h.enqueued.length = 0;
    const target = h.s.markBoardReadTargetAtRow(bodyRow(4));
    expect(target).toEqual({ num: 5, name: "B5" });
    h.termBuf.brdListLines[4] = rowChars(brdRow(5, "Other"));
    const done = vi.fn();
    expect(h.s.markBoardRead(target.num, { name: target.name, onDone: done })).toBe(true);
    expect(h.enqueued).toEqual([]);
    expect(h.s._selectedNum).toBe(1);
    expect(h.s._renderMode).toBe("buffer");
    expect(h.hints.at(-1)).toContain("B5");
    expect(done).not.toHaveBeenCalled();
  });

  test("板名仍一致 → 照常同步再送 v", () => {
    const h = engaged();
    h.s._selectedNum = 1;
    h.s._serverNum = 1;
    h.enqueued.length = 0;
    expect(h.s.markBoardRead(5, { name: "B5" })).toBe(true);
    expect(h.enqueued[0].keys).toBe("5\r");
  });

  test("跳號同步失敗 → 不送 v，降級原生", () => {
    const h = engaged();
    h.s._selectedNum = 1;
    h.s._serverNum = 1;
    h.enqueued.length = 0;
    h.s.markBoardRead(5);
    h.enqueued[0].onFail("timeout");
    expect(h.enqueued.filter((c) => c.keys === "v")).toEqual([]);
    expect(h.s._renderMode).toBe("native");
  });

  test("pref 關（自動回復關）→ passthrough 路徑，仍先同步再送 v", () => {
    const h = engaged();
    localStorage.setItem(
      "pttchrome.pref.v1",
      JSON.stringify({
        values: { enableBoardListSmoothScroll: true, enableListNativeAutoResume: false },
      })
    );
    h.s._selectedNum = 1;
    h.s._serverNum = 1;
    h.enqueued.length = 0;
    h.s.markBoardRead(5);
    expect(h.enqueued[0].keys).toBe("5\r");
    h.enqueued[0].onDone();
    expect(h.enqueued[1].keys).toBe("v");
    expect(h.enqueued[1].kind).toBe(BRD_CMD_PREFIX + "native-key");
  });

  test("交易在飛 → 提示、不排新指令；原生鏡像 → 回 false", () => {
    const h = engaged();
    h.s.state = "functionMode";
    h.s._renderMode = "frozen";
    h.enqueued.length = 0;
    expect(h.s.markBoardRead(5)).toBe(true);
    expect(h.enqueued).toEqual([]);
    expect(h.hints.join()).toContain("處理中");
    h.s._renderMode = "native";
    expect(h.s.markBoardRead(5)).toBe(false);
  });
});

// 右鍵／長按「<板名> 加入／移出我的最愛」（js/board_fav_toggle.js，P112）。board.c 的 `m` 也只作用在
// 真游標那一列；分類看板沒有 prompt（凍結交易），我的最愛會問「你確定刪除嗎」（切原生留給使用者）。
describe("右鍵「加入／移出我的最愛」：markBoardFav", () => {
  const bodyRow = (idx) => 3 + idx;
  const engaged = (variant) => {
    const h = makeSession();
    h.termBuf.feed(brdScreenRows());
    seedBuffer(h.termBuf, 1, 20);
    h.s.state = "active";
    h.s._renderMode = "buffer";
    h.s._variant = variant;
    h.s._selectedNum = 1;
    h.s._serverNum = 1;
    h.enqueued.length = 0;
    return h;
  };

  test("目標與設為已讀同一份（分隔線／禁入列不給）", () => {
    const h = engaged("fav");
    expect(h.s.markBoardFavTargetAtRow(bodyRow(4))).toEqual({ num: 5, name: "B5" });
    h.termBuf.brdListLines[1] = rowChars(lineRow(2));
    expect(h.s.markBoardFavTargetAtRow(bodyRow(1))).toBe(null);
  });

  // 熱門看板也歸 class，`m` 之後 reload 會換掉同編號的板 ⇒ 不准原地續用緩衝（凍結交易）。
  test("分類看板：跳號同步 → 切原生送 m（不走凍結交易），onDone 照叫", () => {
    const h = engaged("class");
    const done = vi.fn();
    expect(h.s.markBoardFav(5, { name: "B5", onDone: done })).toBe(true);
    expect(h.enqueued[0].keys).toBe("5\r");
    h.enqueued[0].onDone();
    expect(h.s._renderMode).toBe("native");
    const m = h.enqueued[1];
    expect(m.keys).toBe("m");
    expect(m.kind).toBe(BRD_CMD_PREFIX + "native-key");
    m.onDone();
    expect(done).toHaveBeenCalledTimes(1);
  });

  test("我的最愛：跳號同步 → 切原生送 m（刪除確認留給使用者）", () => {
    const h = engaged("fav");
    expect(h.s.markBoardFav(5, { name: "B5" })).toBe(true);
    expect(h.enqueued[0].keys).toBe("5\r");
    h.enqueued[0].onDone();
    expect(h.s._renderMode).toBe("native");
    expect(h.enqueued[1].keys).toBe("m");
    expect(h.enqueued[1].kind).toBe(BRD_CMD_PREFIX + "native-key");
  });

  test("我的最愛：跳號同步失敗 → 絕不送 m（鍵盤 passthrough 會照送，選單這條不行）", () => {
    const h = engaged("fav");
    h.s.markBoardFav(5, { name: "B5" });
    h.enqueued[0].onFail("timeout");
    expect(h.enqueued.filter((c) => c.keys === "m")).toEqual([]);
    expect(h.s._renderMode).toBe("native");
    expect(h.hints.at(-1)).toContain("沒有送出");
  });

  test("分類看板：跳號同步失敗 → 不送 m", () => {
    const h = engaged("class");
    h.s.markBoardFav(5, { name: "B5" });
    h.enqueued[0].onFail("timeout");
    expect(h.enqueued.filter((c) => c.keys === "m")).toEqual([]);
  });

  test("選單開著期間同編號換成別的看板 → 不送任何 byte", () => {
    const h = engaged("class");
    h.termBuf.brdListLines[4] = rowChars(brdRow(5, "Other"));
    expect(h.s.markBoardFav(5, { name: "B5" })).toBe(true);
    expect(h.enqueued).toEqual([]);
    expect(h.hints.at(-1)).toContain("加入／移出我的最愛");
  });

  test("自動回復關 → 分類看板也走 passthrough（仍是嚴格同步）", () => {
    const h = engaged("class");
    localStorage.setItem(
      "pttchrome.pref.v1",
      JSON.stringify({
        values: { enableBoardListSmoothScroll: true, enableListNativeAutoResume: false },
      })
    );
    h.s.markBoardFav(5, { name: "B5" });
    h.enqueued[0].onFail("timeout");
    expect(h.enqueued.filter((c) => c.keys === "m")).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// 進板 → 退板：視野不得被 server 那一頁重新釘住
//
// 使用者回報（與文章列表好讀同一個症狀）：
// 用滑鼠把某個看板捲到視口最下面，進去再退出，它會跳回畫面中間。
// 根因：舊行為在進板時 `_reset()` 把緩衝整份丟掉，退板再 `seed` —— 錨變成
// server 落地頁的頂列，而 `head = (num / p_lines) * p_lines` 是 20 列分頁
// （board.c:1710-1716）⇒ 位置一律被吸附回分頁邊界。
// ---------------------------------------------------------------------------
describe("進板 → 退板：緩衝與捲動錨跨畫面保留", () => {
  // 文章列表那一幀（boardListContextKind 的指紋：row0 有《》、footer 有「文章選讀」）。
  const articleListRows = () => {
    const rows = new Array(24).fill("");
    rows[0] = " 【板主:none】看板《C_Chat》";
    rows[23] = "  文章選讀  (y)回應(X)推文";
    return rows;
  };

  // 進板前：緩衝 1..60、使用者把視口捲到頂＝21（序列位置 20）、游標 40。
  const engaged = () => {
    const h = makeSession();
    seedBuffer(h.termBuf, 1, 60);
    h.s.state = "active";
    h.s._variant = "fav";
    h.s._renderMode = "buffer";
    h.s._topNum = 21;
    h.s._scrollFrac = 9;
    h.s._selectedNum = 40;
    h.s._serverNum = 40;
    h.s._edgeUp = true;
    h.s._edgeDown = true;
    return h;
  };

  test("進板（非交易路徑）→ suspended，緩衝／錨／變體原封不動", () => {
    const { s, termBuf } = engaged();
    termBuf.feed(articleListRows(), { curY: 3 });

    expect(s.state).toBe("suspended");
    expect(s._renderMode).toBe("native"); // 畫面所有權已交還
    expect(termBuf.brdListLineNums.length).toBe(60); // 緩衝沒被丟掉
    expect(s._topNum).toBe(21);
    expect(s._scrollFrac).toBe(9);
    expect(s._variant).toBe("fav");
    expect(s._serverNum).toBeNull(); // 板內游標會亂跑 ⇒ 不確定
  });

  test("退板回到同一份清單 → 錨不動，只採用 server 游標", () => {
    const { s, termBuf } = engaged();
    termBuf.feed(articleListRows(), { curY: 3 });
    // server 退板重繪：`num` 是 static（board.c:1646）⇒ 停在剛讀的 40，
    // head 對齊到 [21, 40] 那一頁 —— 舊行為就是被這一頁的頂列釘住。
    termBuf.feed(brdScreenRows({ startNum: 21, count: 20 }), { curY: 3 + 19 });

    expect(s.state).toBe("active");
    expect(s._renderMode).toBe("buffer");
    expect(termBuf.brdListLineNums.length).toBe(60); // 緩衝沒被丟掉重建
    expect(s._topNum).toBe(21); // 沒被 server 落地頁改掉
    expect(s._scrollFrac).toBe(9);
    expect(s._selectedNum).toBe(40); // 游標採用落點
    expect(s._serverNum).toBe(40);
  });

  test("落到別份清單（同變體、同編號、板名不同）→ 整份重建，不得混進舊緩衝", () => {
    // 分類看板的目錄列 Enter 會遞迴進另一份 choose_board：footer 變體一樣、
    // 編號一樣是 1-based 絕對位置 ⇒ 只比編號就會別名。
    const { s, termBuf } = engaged();
    termBuf.feed(articleListRows(), { curY: 3 });
    const other = brdScreenRows({
      bodyRows: Array.from({ length: 20 }, (_, i) => brdRow(21 + i, "OTHER" + i)),
    });
    termBuf.feed(other, { curY: 3 + 19 });

    expect(s.state).toBe("active");
    // 舊緩衝整份丟掉（_resetBuffer）——不得把別份清單 merge 進來。
    expect(termBuf.brdListLineNums.length).toBe(0);
    expect(s._topNum).toBe(21); // seed 採用落地頁頂列（本來就該重新錨定）
    expect(s._selectedNum).toBe(40);
  });

  test("從板內一路回到主功能表 → 收攤，緩衝丟掉", () => {
    const { s, termBuf } = engaged();
    termBuf.feed(articleListRows(), { curY: 3 });
    const menu = new Array(24).fill("");
    menu[0] = "【主功能表】 批踢踢實業坊";
    termBuf.feed(menu, { curY: 3 });

    expect(s.state).toBe("idle");
    expect(termBuf.brdListLineNums.length).toBe(0);
    expect(s._topNum).toBeNull();
  });

  // 落點守門是**排除法**：只有「另一個編號空間」才收攤。進板畫面（notes 頁／
  // 請按任意鍵繼續）是 ctx 'other'，它是進板的**必經中間幀**（bbs.c:4646-4655），
  // 不是離開看板列表。
  test("開板交易：落在另一份清單／選單才 reset，其餘（含進板畫面）一律 suspend", () => {
    for (const [ctx, expected] of [
      ["article-list", "suspended"],
      ["other", "suspended"], // 進板畫面（請按任意鍵繼續）
      [null, "suspended"], // facts 缺 ⇒ 未知，交給退板的 landedSameList 指紋
      ["brdlist", "idle"], // 目錄／群組看板遞迴進另一份 choose_board
      ["brdlist-other", "idle"],
      ["menu", "idle"],
    ]) {
      const { s, enqueued } = engaged();
      s._beginOpen();
      const cmd = enqueued.find((c) => c.kind === BRD_CMD_PREFIX + "open-board");
      expect(cmd).toBeTruthy();
      cmd.expect(null, ctx == null ? null : { ctx });
      cmd.onDone();
      expect(s.state).toBe(expected);
    }
  });

  // 91c6676 之後**還是**會跳位置，因為
  // 開板落地幀不是文章列表而是進板畫面 —— `Read()` 在 `i_read()` 之前先跑
  // `more(<板>/notes)` ＋ `pressanykey()`（bbs.c:4646-4655），只在
  // `currbid != bnote_lastbid` 時出現（同一連線第二次進同一板就沒有 ⇒ 這個 bug
  // 時有時無）。舊守門只認 'article-list' ⇒ `_reset()` 把緩衝丟光。
  const noticeRows = () => {
    const rows = new Array(24).fill("");
    rows[0] = "▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄";
    rows[23] = " ▄▄▄▄▄▄▄ 請按任意鍵繼續 ▄▄▄▄▄▄▄";
    return rows;
  };

  test("開板落在進板畫面 → 按任意鍵 → 文章列表 → 退板：視野全程不動", () => {
    const { s, termBuf, enqueued } = engaged();
    s._beginOpen();
    const cmd = enqueued.find((c) => c.kind === BRD_CMD_PREFIX + "open-board");
    cmd.expect(null, { ctx: "other" });
    cmd.onDone();

    expect(s.state).toBe("suspended");
    expect(termBuf.brdListLineNums.length).toBe(60); // 緩衝沒被丟掉
    expect(s._variant).toBe("fav");

    termBuf.feed(noticeRows(), { curY: 23 }); // 進板畫面自己的那一幀
    expect(s.state).toBe("suspended");
    termBuf.feed(articleListRows(), { curY: 3 }); // 使用者按空白鍵之後
    expect(s.state).toBe("suspended");
    expect(termBuf.brdListLineNums.length).toBe(60);

    // 退板：server 重繪落在含 40 的那一頁（head 對齊 20 列分頁）。
    termBuf.feed(brdScreenRows({ startNum: 21, count: 20 }), { curY: 3 + 19 });

    expect(s.state).toBe("active");
    expect(s._renderMode).toBe("buffer");
    expect(termBuf.brdListLineNums.length).toBe(60);
    expect(s._topNum).toBe(21); // 使用者自己捲出來的錨
    expect(s._scrollFrac).toBe(9);
    expect(s._selectedNum).toBe(40); // 游標採用落點
  });

  // gate 2（landedSameList）是放寬 gate 1 之後唯一的內容守門 ⇒ 指紋不能只看游標
  // 那一列：群組看板遞迴進另一份 choose_board 時，第 1 列剛好同名就會誤接。
  test("退板落地頁：游標列同名但別列不同名 ⇒ 換了一份清單，整份重建", () => {
    const { s, termBuf, enqueued } = engaged();
    s._beginOpen();
    const cmd = enqueued.find((c) => c.kind === BRD_CMD_PREFIX + "open-board");
    cmd.expect(null, { ctx: "other" });
    cmd.onDone();

    // 落地頁 25..44：游標那一列（40）板名對得上，但第一列（25）對不上。
    const body = Array.from({ length: 20 }, (_, i) =>
      brdRow(25 + i, i === 0 ? "OTHER25" : "B" + (25 + i))
    );
    termBuf.feed(brdScreenRows({ bodyRows: body }), { curY: 3 + 15 });

    expect(s.state).toBe("active");
    expect(termBuf.brdListLineNums.length).toBe(0); // 舊緩衝不得混進別份清單
    expect(s._topNum).toBe(25); // seed：重新錨到落地頁頂列
  });

  test("退板落地頁整頁都對得上 ⇒ resume-in-place（錨不動）", () => {
    const { s, termBuf, enqueued } = engaged();
    s._beginOpen();
    const cmd = enqueued.find((c) => c.kind === BRD_CMD_PREFIX + "open-board");
    cmd.expect(null, { ctx: "other" });
    cmd.onDone();

    termBuf.feed(brdScreenRows({ startNum: 25, count: 20 }), { curY: 3 + 15 });

    expect(s.state).toBe("active");
    expect(termBuf.brdListLineNums.length).toBe(60);
    expect(s._topNum).toBe(21);
    expect(s._selectedNum).toBe(40);
  });
});

describe("suspended：外部序列化導覽不得動我們的緩衝", () => {
  test("板內的 AID 導覽呼叫 beginExternalNavigation → 早退（同 idle）", () => {
    const h = makeSession();
    seedBuffer(h.termBuf, 1, 60);
    h.s.state = "suspended";
    h.s._variant = "fav";
    h.s._topNum = 21;

    h.s.beginExternalNavigation();

    expect(h.s.state).toBe("suspended");
    expect(h.termBuf.brdListLineNums.length).toBe(60);
    expect(h.s._topNum).toBe(21);
  });
});

// ---------------------------------------------------------------------------

// 與 list_keys.test.js 檔末那組對稱（2026-09-13 回報「查詢作者會跑去其它文章」）。
// 舊碼兩處把鍵擋在 passthrough 序列之外，因而
// **跳過 native-sync-jump 腿**：
//   1. _beginNativePassthrough 開頭寫死 `e.ctrlKey ? null : keyEventToBytes(e)`；
//   2. onKeyDown 開頭 `if (clipboard || e.altKey || e.metaKey) return;` 把 Alt 重映射
//      鍵（Alt+R/T/W/V ＝ ^R/^T/^W/^V）整個 early-return 掉 —— 連原生鏡像都不切。
// 看板列表這邊的 cursor-relative Ctrl 鍵見 board.c:1890 Ctrl('S')、:2044 Ctrl('T')；
// Alt+W ＝ board.c:1731 Ctrl('W') whereami。
describe("cursor-relative Ctrl／Alt 組合鍵先同步真游標（2026-09-13）", () => {
  function ready({ selected = 7, server = 1 } = {}) {
    const ctx = makeSession();
    ctx.termBuf.feed(brdScreenRows());
    seedBuffer(ctx.termBuf, 1, 20);
    ctx.s._selectedNum = selected;
    ctx.s._serverNum = server;
    return ctx;
  }

  test("Ctrl-S → 先 native-sync-jump，落地後才代送 \\x13", () => {
    const { s, enqueued } = ready();
    const e = keyEvent("s", { ctrlKey: true });
    s.onKeyDown(e);

    expect(e.defaultPrevented).toBe(true); // 代送模式：原事件不放行
    expect(enqueued[0].kind).toBe(BRD_CMD_PREFIX + "native-sync-jump");
    expect(enqueued[0].keys).toBe("7\r");
    enqueued[0].onDone();
    expect(enqueued[1].kind).toBe(BRD_CMD_PREFIX + "native-key");
    expect(enqueued[1].keys).toBe("\x13");
    expect(enqueued[1].fullRepaint).toBe(true);
  });

  test("Ctrl 組合的 bytes 不得過 u2b：Ctrl-] 送 \\x1d（控制碼，非舊 keyCode 221）", () => {
    const { s, enqueued } = ready({ selected: 7, server: 7 });
    s.onKeyDown(keyEvent("]", { ctrlKey: true }));
    expect(enqueued.length).toBe(1);
    expect(enqueued[0].keys).toBe("\x1d");
  });

  test("Alt 重映射鍵 Alt-W（＝^W whereami，board.c:1731）走 sync → 代送", () => {
    const { s, enqueued } = ready();
    const e = keyEvent("w", { altKey: true });
    s.onKeyDown(e);

    expect(e.defaultPrevented).toBe(true);
    expect(enqueued[0].kind).toBe(BRD_CMD_PREFIX + "native-sync-jump");
    enqueued[0].onDone();
    expect(enqueued[1].keys).toBe("\x17"); // ^W
    expect(s._renderMode).toBe("native");
  });

  test("反向守護：非字母的 Alt 組合仍整個放行給瀏覽器", () => {
    // Alt remap 只涵蓋 26 個字母；Alt+← 是瀏覽器的上一頁、Alt+數字不是 PTT 指令。
    // 註：Alt-F 以前在這裡，26 字母 remap 之後它是 ^F（board.c:1775 下一頁）。
    for (const [key, code] of [
      ["5", "Digit5"],
      ["ArrowLeft", "ArrowLeft"],
    ]) {
      const { s, enqueued } = ready();
      const e = keyEvent(key, { altKey: true, code });
      s.onKeyDown(e);
      expect(e.defaultPrevented).toBe(false);
      expect(s.state).toBe("active");
      expect(enqueued).toEqual([]);
    }
  });
});

// ---------------------------------------------------------------------------
// Alt＝PTT 的 Ctrl，全 26 字母（2026-09）。看板列表版：board.c 的 cursor-relative
// Ctrl 鍵（:1731 ^W whereami、:1890 ^S search_local_board、:2038 ^A 加入全部標記、
// :2044 ^T 移除全部標記、:2050 ^P 貼上標記看板）全部必須先同步真游標。
// ---------------------------------------------------------------------------
describe("Alt remap 全 26 字母（看板列表）", () => {
  function ready({ selected = 7, server = 1 } = {}) {
    const ctx = makeSession();
    ctx.termBuf.feed(brdScreenRows());
    seedBuffer(ctx.termBuf, 1, 20);
    ctx.s._selectedNum = selected;
    ctx.s._serverNum = server;
    return ctx;
  }

  test("board.c 的 cursor-relative 鍵：Alt+W/S/A/T/P 各自走 sync → 代送", () => {
    for (const [L, out] of [
      ["W", "\x17"], // whereami
      ["S", "\x13"], // search_local_board
      ["A", "\x01"], // fav_add_all_tagged
      ["T", "\x14"], // fav_remove_all_tag
      ["P", "\x10"], // paste_taged_brds
    ]) {
      const { s, enqueued } = ready();
      const e = keyEvent(L.toLowerCase(), { altKey: true, code: "Key" + L });
      s.onKeyDown(e);

      expect(e.defaultPrevented).toBe(true);
      expect(enqueued[0].kind).toBe(BRD_CMD_PREFIX + "native-sync-jump");
      enqueued[0].onDone();
      expect(enqueued[1].kind).toBe(BRD_CMD_PREFIX + "native-key");
      expect(enqueued[1].keys).toBe(out);
    }
  });

  test("Alt+B 不得變成 PgUp —— 看板列表獨有的同義鍵陷阱", () => {
    // board.c:1763 把 'b' 也當 PgUp（read.c 沒有這個同義鍵）。altRemap 的攔截若被
    // 排到 _classifyKey 之後，Alt+B 就會變成本地翻頁而不是送 ^B 給 PTT。
    const { s, enqueued } = ready();
    const before = s._selectedNum;
    const e = keyEvent("b", { altKey: true, code: "KeyB" });
    s.onKeyDown(e);

    expect(s._selectedNum).toBe(before); // 沒有本地翻頁
    expect(enqueued[0].kind).toBe(BRD_CMD_PREFIX + "native-sync-jump");
    enqueued[0].onDone();
    expect(enqueued[1].keys).toBe("\x02"); // ^B
  });

  test("Alt+C 不被剪貼簿白名單早退吃掉", () => {
    const { s, enqueued } = ready();
    const e = keyEvent("c", { altKey: true, code: "KeyC" });
    s.onKeyDown(e);

    expect(e.defaultPrevented).toBe(true);
    expect(enqueued[0].kind).toBe(BRD_CMD_PREFIX + "native-sync-jump");
    enqueued[0].onDone();
    expect(enqueued[1].keys).toBe("\x03");
  });

  test("macOS 形態（⌥W 的 e.key 是 ∑、⌥E 是 Dead）同樣接得住", () => {
    for (const [key, code, out] of [
      ["∑", "KeyW", "\x17"],
      ["Dead", "KeyE", "\x05"],
    ]) {
      const { s, enqueued } = ready();
      const e = keyEvent(key, { altKey: true, code });
      s.onKeyDown(e);

      expect(e.defaultPrevented).toBe(true);
      expect(enqueued[0].kind).toBe(BRD_CMD_PREFIX + "native-sync-jump");
      enqueued[0].onDone();
      expect(enqueued[1].keys).toBe(out);
    }
  });
});

// 手機卡片：一屏只放 8 筆，原生落點頁（20 列）塞不下 ⇒ 游標若在頁底會落在視口外。
describe("手機卡片：採用原生落點時游標必須在視口內（看板列表）", () => {
  const CHH = 20;
  // 視口：桌機＝body 20 列；卡片＝header／footer 收起、整個 24 列（listViewportGeometry）。
  const vp = (cards) => (cards ? 24 : 20) * CHH;
  const setup = (cards) => {
    const h = makeSession();
    seedBuffer(h.termBuf, 1, 40);
    h.s.state = "active";
    h.s._renderMode = "buffer";
    h.view.chh = CHH;
    h.view.listCards = cards;
    h.screen = {
      top: 0,
      hasListViewport: () => true,
      getListScrollTop() { return this.top; },
      getListViewportPx: () => vp(cards),
      setListScrollTop(px) { this.top = px; },
      scrollListTo(px) { this.top = px; },
    };
    h.view.componentScreen = h.screen;
    return h;
  };
  // 落點頁 21..40（row 3..22）、游標停在 40（頁底）。
  const landing = (cursorNum) => {
    const nums = new Array(24).fill(null);
    for (let r = 3; r <= 22; ++r) nums[r] = 21 + (r - 3);
    return { brd: { variant: "fav", nums, cursorNum, topNum: 21 } };
  };

  test("游標在頁底 ⇒ 頁底貼齊視口底", () => {
    const { s, screen } = setup(true);
    s._adoptLanding(landing(40));
    s.applyScrollAfterRender();
    // 落點規則要頁底 40 貼齊視口底（頂端位置 40 − 一屏筆數），且不超過 總高 − 視口。
    const card = CHH * LIST_CARD_ROWS;
    const page = Math.floor(24 / LIST_CARD_ROWS);
    const top = Math.min((40 - page) * card, 40 * card - vp(true));
    expect(s._isPosVisible(s._cursorPos())).toBe(true);
    expect(screen.top).toBe(top);
    expect(s._topNum).toBe(1 + Math.floor(top / card));
  });

  test("桌機（無卡片）：錨＝原生頁頂端，行為不變", () => {
    const { s, screen } = setup(false);
    s._adoptLanding(landing(40));
    s.applyScrollAfterRender();
    expect(s._topNum).toBe(21);
    expect(screen.top).toBe(20 * CHH);
  });
});

// 同 list_session.test.js「甩動中補頁」：甩動中寫進捲動容器的 scrollTop 會被 compositor
// 蓋回去。往上補頁的位移
// 必須交給頂端保留區吸收，不靠寫入。
describe("甩動中補頁（看板列表，scrollTop 寫入被 compositor 蓋掉）", () => {
  const CHH = 20;
  test("補頁落地：錨仍是原本看著的那一列、不寫 scrollTop", () => {
    const h = makeSession();
    seedBuffer(h.termBuf, 101, 40);
    h.s.state = "active";
    h.s._renderMode = "buffer";
    h.view.chh = CHH;
    h.s._topNum = 101;
    const screen = {
      dom: 0,
      reserve: 0,
      flinging: false,
      setCalls: 0,
      hasListViewport: () => true,
      getListScrollTop() { return this.dom - this.reserve; },
      getListViewportPx: () => 20 * CHH,
      setListScrollTop(px) {
        this.setCalls++;
        if (!this.flinging) this.dom = px + this.reserve;
      },
      scrollListTo(px) { this.setListScrollTop(px); },
      absorbListShift(d) {
        if (this.reserve - d < 0) return false;
        this.reserve -= d;
        return true;
      },
      setListReserveTarget(px) {
        if (this.flinging || px === this.reserve) return;
        this.dom += px - this.reserve;
        this.reserve = px;
      },
    };
    h.view.componentScreen = screen;
    h.s.applyScrollAfterRender();
    screen.dom = screen.reserve + 5 * CHH; // 看著 106
    screen.flinging = true;
    h.s.captureScrollAnchor();
    expect(h.s._topNum).toBe(106);
    seedBuffer(h.termBuf, 81, 60); // 上方補進 81..100
    h.s.applyScrollAfterRender();
    expect(screen.setCalls).toBe(0);
    h.s.captureScrollAnchor();
    expect(h.s._topNum).toBe(106);
  });
});

// 我的最愛從第 1 項進來，頂端保留區（4 頁空白）
// 卻一直留著 ⇒ 滾輪往上捲出一大塊空白（PgUp 走 server，不經保留區所以沒事）。
// 到頂時保留區目標必須是 0，而且上緣在「沒有重繪」的路徑上確認時也要立刻告知。
describe("頂端保留區：到頂一定是 0（看板列表）", () => {
  const CHH = 20;
  const setup = (startNum) => {
    const h = makeSession();
    seedBuffer(h.termBuf, startNum, 40);
    h.s.state = "active";
    h.s._renderMode = "buffer";
    h.view.chh = CHH;
    const targets = [];
    h.view.componentScreen = {
      top: 0,
      hasListViewport: () => true,
      getListScrollTop() { return this.top; },
      getListViewportPx: () => 20 * CHH,
      setListScrollTop(px) { this.top = px; },
      scrollListTo(px) { this.top = px; },
      absorbListShift: () => false,
      setListReserveTarget: (px) => targets.push(px),
    };
    return { ...h, targets };
  };

  test("緩衝含第 1 項的第一幀就不留保留區（不必等探邊）", () => {
    const { s, targets } = setup(1);
    s._topNum = 1;
    s.applyScrollAfterRender();
    expect(targets.at(-1)).toBe(0);
  });

  test("緩衝不含第 1 項 ⇒ 照常留保留區", () => {
    const { s, targets } = setup(21);
    s._topNum = 21;
    s.applyScrollAfterRender();
    expect(targets.at(-1)).toBeGreaterThan(0);
  });

  // 靜止時保留區回補成 4 頁（3072px），當時緩衝從
  // 第 49 項起、上方其實只剩 48 列。之後滾輪連續往上捲，補頁兩次各吸收 24 列就到第
  // 1 項 ⇒ 目標變 0，但收掉保留區要寫 scrollTop、捲動中一路延後 ⇒ 剩下 2304px 空白
  // 被捲進視野。保留區不能比「緩衝第一項之前還剩的列數」大：補到第 1 項時正好吸收完。
  test("捲動中補到第 1 項：保留區已被吸收到 0（不靠捲動停下後的回補）", () => {
    const h = makeSession();
    seedBuffer(h.termBuf, 49, 61);
    h.s.state = "active";
    h.s._renderMode = "buffer";
    h.view.chh = CHH;
    h.s._topNum = 49;
    const screen = {
      dom: 0,
      reserve: 0,
      flinging: false,
      hasListViewport: () => true,
      getListScrollTop() { return this.dom - this.reserve; },
      getListViewportPx: () => 20 * CHH,
      setListScrollTop(px) { if (!this.flinging) this.dom = px + this.reserve; },
      scrollListTo(px) { this.setListScrollTop(px); },
      absorbListShift(d) {
        if (this.reserve - d < 0) return false;
        this.reserve -= d;
        return true;
      },
      setListReserveTarget(px) {
        if (this.flinging || px === this.reserve) return;
        this.dom += px - this.reserve;
        this.reserve = px;
      },
    };
    h.view.componentScreen = screen;
    h.s.applyScrollAfterRender(); // 靜止：保留區回補
    expect(screen.reserve).toBeGreaterThan(0);
    expect(screen.reserve).toBeLessThanOrEqual(48 * CHH);
    screen.flinging = true;
    for (const start of [25, 1]) {
      h.s.captureScrollAnchor();
      seedBuffer(h.termBuf, start, 110 - start);
      h.s.applyScrollAfterRender();
    }
    expect(screen.reserve).toBe(0);
  });

  test("往上抓頁失敗當成到頂：當場收掉保留區（這條路徑不重繪）", () => {
    const { s, targets, enqueued } = setup(21);
    s._topNum = 21;
    s.applyScrollAfterRender();
    s._enqueueFetch(-1, "key");
    enqueued[0].onFail("timeout");
    expect(s._edgeUp).toBe(true);
    expect(targets.at(-1)).toBe(0);
  });
});

// 凍結後盾（2.5s）讓路給 CommandQueue 的線路靜默寬限（command_queue.js 檔頭
// stallCapMs）：手機線路閒置後第一個回應可能 1～2 秒才到，後盾若照舊 2.5s 降級，
// 寬限就白給了。讓路有界：寬限是命令送出起算的絕對值。
describe("凍結後盾 × 線路靜默寬限", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  test("在飛命令還在寬限內 ⇒ 2.5s 不降級；寬限用完才降級", () => {
    const { s, queue, hints } = makeSession();
    let stall = 1500;
    queue.stallWaitMs = () => stall;
    s._freezeForTransaction();
    vi.advanceTimersByTime(2500);
    expect(hints).toEqual([]);
    expect(s._renderMode).toBe("frozen");
    stall = 0; // 寬限用完（佇列自己的 onFail 本該先收，這裡模擬回呼沒跑到的殘局）
    vi.advanceTimersByTime(1500 + 200);
    expect(hints).toEqual(["指令逾時，已切至原生模式"]);
  });

  test("沒有寬限（線路有聲音／寬限關閉）⇒ 照舊 2.5s 降級", () => {
    const { s, queue, hints } = makeSession();
    queue.stallWaitMs = () => 0;
    s._freezeForTransaction();
    vi.advanceTimersByTime(2499);
    expect(hints).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(hints).toEqual(["指令逾時，已切至原生模式"]);
  });
});

// 同 list_read_later.test.js「凍結交易期間線路算佔著」：外部連結等入口只問 serializedOpHint。
describe("凍結交易期間線路算佔著", () => {
  const BUSY = "看板列表：指令處理中，請稍候…";
  const ready = () => {
    const h = makeSession();
    h.termBuf.feed(brdScreenRows());
    seedBuffer(h.termBuf, 1, 20);
    h.s._selectedNum = 5;
    h.s._serverNum = 5;
    h.enqueued.length = 0;
    expect(serializedOpHint(h.s._core)).toBe(null);
    return h;
  };

  test("進板：送出就佔著，落地或逾時都放掉", () => {
    for (const end of ["onDone", "onFail"]) {
      const h = ready();
      h.s.onKeyDown(keyEvent("Enter"));
      expect(serializedOpHint(h.s._core)).toBe(BUSY);
      h.enqueued[0][end]("timeout");
      expect(serializedOpHint(h.s._core)).toBe(null);
    }
  });

  test("原地交易（v）：送出就佔著，逾時降級放掉", () => {
    const h = ready();
    h.s.onKeyDown(keyEvent("v"));
    expect(serializedOpHint(h.s._core)).toBe(BUSY);
    h.enqueued[0].onFail("timeout");
    expect(serializedOpHint(h.s._core)).toBe(null);
  });
});

describe("精華區的目錄（variant essence）", () => {
  const essRow = (num, title, cur) =>
    (cur ? ">" : " ") + String(num).padStart(6) + ".  ◇ [心得] " + title + "   judy         [09/27/26] ";
  const essScreen = ({ startNum = 1, count = 20, name = "第", cur = startNum, foot = " 精華列表  (F)寄回信箱 (c)複製項目 (→)讀取資料 (/)搜尋 " } = {}) => [
    "【精華文章】                        測試板                       看板《Test》 ",
    "[→]讀取資料 [/]搜尋 [i]目錄索引",
    "   編號   標  題                                        編  選       日  期     ",
    ...Array.from({ length: 20 }, (_, i) => (i < count ? essRow(startNum + i, name + (startNum + i) + "篇", startNum + i === cur) : "")),
    foot,
  ];
  const seed = (termBuf, rows, first = 1) => {
    termBuf.brdListLines = [];
    termBuf.brdListLineNums = [];
    rows.slice(3, 23).forEach((t, i) => {
      if (!t) return;
      termBuf.brdListLines.push(rowChars(t));
      termBuf.brdListLineNums.push(first + i);
    });
  };
  const enter = (o) => {
    const h = makeSession();
    h.termBuf.feed(essScreen(o));
    seed(h.termBuf, essScreen(o));
    return h;
  };

  test("進到精華區（或按 Tab 的文摘）就接管；手機版面、板主畫面照舊原生", () => {
    const { s, termBuf } = enter();
    expect(s.state).toBe("active");
    expect(termBuf.listRenderMode).toBe("buffer");
    const phone = makeSession();
    phone.s._core.mobile = true;
    phone.termBuf.feed(essScreen());
    expect(phone.s.state).toBe("idle");
    const bm = makeSession();
    bm.termBuf.feed(essScreen({ foot: " 精華管理  (n)新增文章 (p)貼上 " }));
    expect(bm.s.state).toBe("idle");
  });

  test("接管後換成手機版面 ⇒ 放手，交給卡片", () => {
    const { s, termBuf } = enter();
    s._core.mobile = true;
    s.onViewportResized();
    expect(s.state).toBe("idle");
    expect(termBuf.listRenderMode).toBe("native");
  });

  test("精華區沒綁的鍵（b e l t v V）原樣送出；翻頁、開、離開照舊", () => {
    const { s } = enter();
    for (const k of ["b", "e", "l", "t", "v", "V"]) expect(s._classifyKey(keyEvent(k)).class).toBe("passthrough");
    expect(s._classifyKey(keyEvent("ArrowDown")).class).toBe("nav");
    for (const k of ["Enter", "ArrowRight", "r"]) expect(s._classifyKey(keyEvent(k)).class).toBe("open");
    for (const k of ["q", "ArrowLeft"]) expect(s._classifyKey(keyEvent(k)).class).toBe("leave");
  });

  // gem.c#isvisible_man：看不到的項目按 Enter，PTT 一個 byte 都不回 ⇒ 以前凍住兩三秒再切原生。
  const lockedScreen = (lock, over) => essScreen(over).map((t) => t.replace(/^(.)( +4)\./, "$1$2" + lock));
  const openFourth = (lock) => {
    const h = makeSession();
    h.termBuf.feed(lockedScreen(lock, { cur: 4 }), { curY: 6 });
    seed(h.termBuf, lockedScreen(lock, { cur: 4 }));
    h.enqueued.length = 0;
    h.s.onKeyDown(keyEvent("Enter"));
    return { ...h, cmd: h.enqueued.find((c) => c.kind === BRD_CMD_PREFIX + "open-board") };
  };
  const facts = (h, rows, curY) => {
    Object.assign(h.termBuf, { _rowTexts: rows, cur_y: curY, cur_x: 0 });
    return h.s._collectFacts(null);
  };

  test("板主限定的項目（X）⇒ 不送鍵，說一聲", () => {
    const h = openFourth("X");
    expect(h.cmd).toBe(undefined);
    expect(h.s.state).toBe("active");
    expect(h.hints).toEqual(["這一項只有板主能看"]);
  });

  test("隱藏的項目（)）⇒ 照送（板友看得到），附整頁重畫；還停在原處 ⇒ 說一聲、留在平滑捲動", () => {
    const h = openFourth(")");
    expect(h.cmd.keys).toBe("\r");
    expect(h.cmd.fullRepaint).toBe(true);
    expect(h.cmd.expect(null, facts(h, lockedScreen(")", { cur: 4 }), 6))).toBe(true);
    h.cmd.onDone();
    expect(h.s.state).toBe("active");
    expect(h.termBuf.listRenderMode).toBe("buffer");
    expect(h.s._selectedNum).toBe(4);
    expect(h.hints).toEqual(["這一項沒有開放閱讀"]);
  });

  test("隱藏的項目打得開 ⇒ 文章照常交出畫面、目錄照常重建；一般項目不附整頁重畫", () => {
    const art = openFourth(")");
    art.cmd.expect(null, { ctx: "other" });
    art.cmd.onDone();
    expect(art.s.state).toBe("suspended");
    const dir = openFourth(")");
    dir.cmd.expect(null, facts(dir, essScreen({ name: "別層", count: 5 }), 3));
    dir.cmd.onDone();
    expect(dir.s.state).toBe("idle");
    expect(openFourth(".").cmd.fullRepaint).toBe(false);
  });

  // 測試站實測：130 項的目錄按 End，只畫最後 10 項、下半截空白，要再按一個鍵才補。
  const tail = essScreen({ startNum: 121, count: 10, cur: 130 });
  const pressEnd = () => {
    const h = enter();
    h.s._fillPages = 3; // 進來時的背景填充已經用完額度
    h.s.onKeyDown(keyEvent("End"));
    const end = h.enqueued.find((c) => c.kind === BRD_CMD_PREFIX + "jump-end");
    expect(end.expect(null, facts(h, tail, 12))).toBe(true);
    seed(h.termBuf, tail, 121); // 跟前面接不起來 ⇒ 只留落點那一段
    return { ...h, end };
  };
  const fetchUp = (h) => h.enqueued.filter((c) => c.kind === BRD_CMD_PREFIX + "fetch-up").map((c) => c.keys);

  test("End 落在不滿一頁的最後一段 ⇒ 往上補，不等使用者再按鍵", () => {
    const h = pressEnd();
    h.enqueued.length = 0;
    h.end.onDone();
    h.termBuf.feed(tail, { curY: 12 });
    expect(fetchUp(h)).toEqual(["120\r"]);
  });

  test("緩衝滿一個畫面、額度用完 ⇒ 讀完退回不多抓", () => {
    const h = enter();
    h.s._fillPages = 3;
    h.s.state = "suspended";
    h.enqueued.length = 0;
    h.termBuf.feed(essScreen(), { curY: 3 });
    expect(h.s.state).toBe("active");
    expect(h.enqueued).toEqual([]);
  });

  test("End 完馬上開最後一項，讀完退回 ⇒ 一樣往上補", () => {
    const h = pressEnd();
    h.s.onKeyDown(keyEvent("Enter")); // 等落地再開
    h.enqueued.length = 0;
    h.end.onDone();
    h.termBuf.feed(tail, { curY: 12 });
    expect(h.s.state).toBe("opening");
    expect(fetchUp(h)).toEqual([]);
    h.s._fillPages = 3;
    h.s.state = "suspended";
    h.termBuf.feed(tail, { curY: 12 });
    expect(h.s.state).toBe("active");
    expect(fetchUp(h)).toEqual(["120\r"]);
  });

  test("沒有已讀、最愛的右鍵項（那是看板才有的）", () => {
    const { s } = enter();
    expect(s.markBoardReadTargetAtRow(5)).toBe(null);
    expect(s.markBoardFavTargetAtRow(5)).toBe(null);
  });

  test("讀完文章退回同一層 ⇒ 接回原處；進到別的目錄 ⇒ 整份重建", () => {
    const back = enter();
    back.s.state = "suspended";
    const resume = vi.spyOn(back.s, "_resumeInPlace");
    back.termBuf.feed(essScreen({ cur: 4 }), { curY: 6 });
    expect(back.s.state).toBe("active");
    expect(resume).toHaveBeenCalled();

    const sub = enter();
    sub.s.state = "suspended";
    const again = vi.spyOn(sub.s, "_resumeInPlace");
    sub.termBuf.feed(essScreen({ name: "別層", count: 5 }));
    expect(sub.s.state).toBe("active");
    expect(again).not.toHaveBeenCalled();
    expect(sub.s._selectedNum).toBe(1);
  });
});
