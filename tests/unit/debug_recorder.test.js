// @unit-env browser
// real-input: tests/e2e/offline/debug_record.offline.spec.js
//   （好讀長頁的真滾輪寫進錄製檔；本檔手捏事件只測分支邏輯，見 tests/unit/e2e_real_input.test.js）
import { DebugRecorder, snapshotState, cursorGeomSample, keyboardSample } from "../../src/js/debug_recorder";
import { RING_WINDOW_MS } from "../../src/js/debug_recorder_logic";
import { diag, diagActive, diagMeasuring } from "../../src/js/diag";

// mock app：只給 recorder 用到的面。onData / conn._sendRaw 保留原行為可驗證。
function makeApp() {
  const calls = { onData: [], sendRaw: [] };
  const app = {
    connectState: 1,
    connectedUrl: { url: "wstelnet://x/bbs" },
    buf: { pageState: 2, cur_x: 1, cur_y: 3, cols: 80, rows: 24, easyReadingFunctionMode: false },
    view: {
      useEasyReadingMode: true,
      _gridRender: true,
      chw: 12, chh: 24, scaleX: 1, scaleY: 1,
    },
    listSession: { state: "idle" },
    onData(d) {
      calls.onData.push(d);
    },
    conn: {
      // 真 TelnetConnection 的建構初值（VK_NORMAL）
      _vkStatePrev: 0,
      _sendRaw(d) {
        calls.sendRaw.push(d);
      },
    },
  };
  return { app, calls };
}

describe("snapshotState", () => {
  it("還沒連上（app.conn 不存在）也不會炸", () => {
    const { app } = makeApp();
    app.conn = null;
    expect(() => snapshotState(app)).not.toThrow();
    expect(snapshotState(app).vkState).toBeFalsy();
  });

  it("純讀取輕量快照", () => {
    const { app } = makeApp();
    expect(snapshotState(app)).toEqual({
      pageState: 2,
      cur_x: 1,
      cur_y: 3,
      connectState: 1,
      easyReading: true,
      listState: "idle",
      // 看板列表平滑捲動：本例的 app stub 沒建這個 session ⇒ undefined
      brdListState: undefined,
      // 這一幀的列表畫面是誰在畫（null＝原生）
      listOwner: null,
      fnMode: false,
      gridRender: true,
      srowIsBufRow: false,
      // server 端 vtkbd 停在哪（送出之前）；stub 的 conn 沒送過東西 ⇒ 建構初值 0
      vkState: 0,
      chw: 12,
      chh: 24,
      scaleX: 1,
      scaleY: 1,
      dpr: window.devicePixelRatio,
      fontsReady: document.fonts ? document.fonts.status === "loaded" : undefined,
    });
  });

  // 好讀長頁 ↔ 原生鏡像是游標幾何問題的第一個分岔（推文 prompt 走鏡像）。
  // srowIsBufRow 與 gridRender **不等價**：列表好讀視窗兩者一真一假，而
  // #cursor／#t 的錨點只在兩者皆真時才可信（見 term_view._rowAnchor）。
  it("錄下 functionMode 與 gridRender／srowIsBufRow", () => {
    const { app } = makeApp();
    app.buf.easyReadingFunctionMode = true;
    app.view._gridRender = false;
    const s = snapshotState(app);
    expect(s.fnMode).toBe(true);
    expect(s.gridRender).toBe(false);

    app.view._gridRender = true;
    app.view._srowIsBufRow = true;
    expect(snapshotState(app).srowIsBufRow).toBe(true);
  });

  it("view / buf 缺席時不丟例外", () => {
    expect(() => snapshotState({})).not.toThrow();
    expect(snapshotState({}).gridRender).toBe(false);
  });
});

// 幾何取樣**只錄數字座標，不錄任何文字** ⇒ 不觸及 serializeRecording 的 redact 契約。
describe("cursorGeomSample", () => {
  function mountGrid() {
    document.body.innerHTML =
      '<div class="main" id="m">' +
      '<div id="mainContainer">' +
      '<span type="bbsrow" srow="0">a</span>' +
      '<span type="bbsrow" srow="3">b</span>' +
      "</div>" +
      '<div id="cursor"></div>' +
      "</div>";
    return document.getElementById("m");
  }

  it("取樣 cursor / 該列 / .main（含捲動量）", () => {
    const main = mountGrid();
    const view = { buf: { cur_x: 1, cur_y: 3 }, mainDisplay: main };
    const s = cursorGeomSample(view, document);
    expect(s.cur_x).toBe(1);
    expect(s.cur_y).toBe(3);
    expect(s.cursor).not.toBe(null);
    expect(s.row).not.toBe(null);
    expect(s.main).toHaveProperty("scrollTop");
    expect(s.main).toHaveProperty("scrollHeight");
    expect(s.main).toHaveProperty("clientHeight");
    // 只有數字，沒有任何文字內容
    expect(JSON.stringify(s)).not.toContain("bbsrow");
  });

  it("找不到該列節點時回 null 欄位而不是丟例外", () => {
    const main = mountGrid();
    const view = { buf: { cur_x: 0, cur_y: 99 }, mainDisplay: main };
    expect(cursorGeomSample(view, document).row).toBe(null);
  });

  it("view 缺席回 null", () => {
    expect(cursorGeomSample(null, document)).toBe(null);
  });
});

describe("DebugRecorder", () => {
  it("start 後 send/recv 被記錄且原行為保留；stop 還原原函式", () => {
    const { app, calls } = makeApp();
    const origOnData = app.onData;
    const origSendRaw = app.conn._sendRaw;

    const rec = new DebugRecorder(app);
    rec.start();
    expect(rec.isRecording).toBe(true);

    app.onData("server-bytes");
    app.conn._sendRaw("\x1b[6~");
    // 原行為保留
    expect(calls.onData).toEqual(["server-bytes"]);
    expect(calls.sendRaw).toEqual(["\x1b[6~"]);
    // 有記錄（含 record.start log）
    const dirs = rec.events.map((e) => e.dir);
    // 起點補一筆「目前這篇」脈絡（之後只在變動時記）——App Bar 標題殘留類問題靠它定案。
    expect(rec.events.find((e) => e.tag === "article.context").info).toEqual({
      author: null,
      board: null,
      title: null,
    });
    expect(dirs).toContain("recv");
    expect(dirs).toContain("send");
    expect(rec.events.find((e) => e.dir === "recv").state.pageState).toBe(2);

    const json = rec.stop();
    expect(rec.isRecording).toBe(false);
    expect(app.onData).toBe(origOnData);
    expect(app.conn._sendRaw).toBe(origSendRaw);

    const out = JSON.parse(json);
    expect(out.meta.mode).toBe("debug");
    expect(out.cassette.steps.length).toBeGreaterThan(0);
  });

  // 「這篇為什麼沒出現／為什麼出現了」只看 bytes 判斷不了：起點記一筆黑名單設定。
  it("start 記下黑名單設定（list.filter），序列化後還在", () => {
    const { app } = makeApp();
    app.view.blacklist = new Set(["bob", "carol"]);
    app.view.titleBlacklist = ["抽獎"];
    const rec = new DebugRecorder(app);
    rec.start();
    const out = JSON.parse(rec.stop());
    expect(out.events.find((e) => e.tag === "list.filter").info).toEqual({
      authors: ["bob", "carol"],
      titleKeywords: ["抽獎"],
    });
    expect(out.meta.warning).toContain("黑名單");
  });

  it("stop 套 prefs redact（autoLoginUser/Password）", () => {
    const { app } = makeApp();
    const rec = new DebugRecorder(app);
    rec.start();
    app.onData("hi myuser secret99 end");
    const out = JSON.parse(
      rec.stop({ prefs: { autoLoginUser: "myuser", autoLoginPassword: "secret99" } })
    );
    const recvEv = out.events.find((e) => e.dir === "recv");
    const decoded = atob(recvEv.data);
    expect(decoded).toBe("hi xxxxxx xxxxxxxx end");
  });

  // 2FA 密鑰是長期憑證，外洩必須重設 2FA 才能作廢 → 一定要進 redact 清單。
  it("stop 也 redact autoLoginOtpSecret", () => {
    const { app } = makeApp();
    const rec = new DebugRecorder(app);
    rec.start();
    app.onData("code ABCDEFGHIJKLMNOP end");
    const out = JSON.parse(
      rec.stop({
        prefs: {
          autoLoginUser: "myuser",
          autoLoginPassword: "secret99",
          autoLoginOtpSecret: "ABCDEFGHIJKLMNOP"
        }
      })
    );
    const recvEv = out.events.find((e) => e.dir === "recv");
    const decoded = atob(recvEv.data);
    expect(decoded).toBe("code xxxxxxxxxxxxxxxx end");
  });

  // 背景錄製預設開著、從開站就在錄；存檔時的遮蔽只認得 prefs 裡的帳密，手動打的、密碼管理員
  // 填的都不在 prefs ⇒ 密碼不准進緩衝。
  describe("密碼不進緩衝", () => {
    const withScreen = (rows, cur, pageState = 0) => {
      const { app, calls } = makeApp();
      Object.assign(app.buf, {
        rows: rows.length,
        pageState,
        cur_y: cur[1],
        cur_x: cur[0],
        getRowText: (r, a, b) => rows[r].slice(a, b),
      });
      const rec = new DebugRecorder(app, { windowMs: RING_WINDOW_MS });
      rec.start();
      const sent = () => rec.events.filter((e) => e.dir === "send").map((e) => e.data);
      return { app, calls, rec, sent };
    };

    it("登入畫面：代號、密碼整頁都遮，控制鍵照留；真的送出去的不變", () => {
      const t = withScreen(["歡迎", "請輸入代號，或以 guest 參觀: ", ""], [20, 1]);
      t.app.conn._sendRaw("tester\r");
      // 打得快：密碼趕在密碼提示印出來之前送出
      t.app.conn._sendRaw("hunter2\r");
      t.app.conn._sendRaw("h");
      t.app.conn._sendRaw("\x7f");
      t.app.conn._sendRaw("\x1b[D");
      expect(t.sent()).toEqual(["x\r", "x\r", "x", "\x7f", "\x1b[D"]);
      expect(t.calls.sendRaw).toEqual(["tester\r", "hunter2\r", "h", "\x7f", "\x1b[D"]);
      expect(t.rec.snapshot()).not.toContain(btoa("hunter2\r"));
      t.rec.stop({ discard: true });
    });

    it("登入後問密碼的欄位（游標前面就是提示）也遮；兩步驟驗證碼也遮", () => {
      const a = withScreen(["設定", "請輸入原密碼: ", ""], [8, 1], 1);
      a.app.conn._sendRaw("old\r");
      expect(a.sent()).toEqual(["x\r"]);
      a.rec.stop({ discard: true });
      const b = withScreen(["請輸入兩步驟驗證碼(6位限時數字): "], [0, 0]);
      b.app.conn._sendRaw("123456\r");
      expect(b.sent()).toEqual(["x\r"]);
      b.rec.stop({ discard: true });
    });

    it("其他畫面照錄：列表標題、文章內文寫到密碼或登入提示不算；telnet 協商原樣", () => {
      const list = withScreen(["看板", "> 1234  □ [問題] 密碼忘了"], [0, 1], 2);
      list.app.conn._sendRaw("1234\r");
      list.app.conn._sendRaw("\xff\xfb\x1f");
      expect(list.sent()).toEqual(["1234\r", "\xff\xfb\x1f"]);
      list.rec.stop({ discard: true });
      const article = withScreen(["請輸入代號那一行怪怪的", "  瀏覽 第 1/1 頁"], [14, 1], 3);
      article.app.conn._sendRaw("X");
      expect(article.sent()).toEqual(["X"]);
      article.rec.stop({ discard: true });
    });

    it("存檔時連自動登入手上那組帳密、登入後認出的帳號一起遮（prefs 裡沒有）", () => {
      const t = withScreen([""], [0, 0]);
      t.app.autoLogin = { _user: "myuser", _pass: "secret99", _otpSecret: "ABCDEFGH" };
      t.app.view._selfId = "myuser";
      t.app.onData("hi myuser secret99 ABCDEFGH end");
      const out = JSON.parse(t.rec.snapshot({ prefs: { autoLoginUser: "", autoLoginPassword: "" } }));
      const recv = out.events.filter((e) => e.dir === "recv").map((e) => atob(e.data)).join("");
      expect(recv).toContain("hi xxxxxx xxxxxxxx xxxxxxxx end");
      t.rec.stop({ discard: true });
    });
  });

  // 背景錄製常駐 ⇒ 捲動時不准每幀量版面（耗電）；手動錄製才逐筆記、才量。
  it("背景錄製：捲動位置節流、停下來補一筆，渲染鏈不量版面；轉成手動錄製就逐筆", () => {
    const { app } = makeApp();
    const main = document.createElement("div");
    main.style.cssText = "height: 900px; overflow-y: auto";
    const content = document.createElement("div");
    content.style.height = "5000px";
    main.appendChild(content);
    document.body.appendChild(main);
    app.view.mainDisplay = main;
    const rec = new DebugRecorder(app, { windowMs: RING_WINDOW_MS });
    let now = 1000;
    rec._now = () => now;
    rec.start();
    expect(diagActive()).toBe(true);
    expect(diagMeasuring()).toBe(false);
    const tops = () => rec.events.filter((e) => e.tag === "main.scroll").map((e) => e.info.top);
    const scrollTo = (top, type = "scroll") => {
      main.scrollTop = top;
      main.dispatchEvent(new window.Event(type));
    };
    scrollTo(100);
    now += 16;
    scrollTo(200);
    now += 16;
    scrollTo(300);
    expect(tops()).toEqual([100]);
    scrollTo(300, "scrollend");
    expect(tops()).toEqual([100, 300]);
    now += 300;
    scrollTo(400);
    expect(tops()).toEqual([100, 300, 400]);

    rec.promote();
    expect(diagMeasuring()).toBe(true);
    scrollTo(500);
    scrollTo(600);
    expect(tops()).toEqual([100, 300, 400, 500, 600]);
    rec.stop({ discard: true });
    expect(diagMeasuring()).toBe(false);
    main.remove();
  });

  // 「150% 滾輪往上捲不動、畫面上下抖」的錄製檔在開文後
  // 23 秒一筆事件都沒有 —— 捲動軌跡、倍率切換、佔位盒高度全都沒錄到。
  it("錄製期間收進渲染鏈的診斷 log（diag），停止後不再收", () => {
    const { app } = makeApp();
    const rec = new DebugRecorder(app);
    expect(diagActive()).toBe(false);
    rec.start();
    expect(diagActive()).toBe(true);
    diag("image.size", { mode: "zoom@1.5", slots: 3 });
    const ev = rec.events.find((e) => e.tag === "image.size");
    expect(ev && ev.info).toEqual({ mode: "zoom@1.5", slots: 3 });

    rec.stop();
    expect(diagActive()).toBe(false);
    const n = rec.events.length;
    diag("image.size", { mode: "normal" });
    expect(rec.events).toHaveLength(n);
  });

  it("錄製期間記下好讀捲動容器的滾輪輸入與捲動位置，停止後拆掉 listener", () => {
    const { app } = makeApp();
    // 真版面（unit-browser）：scrollTop 只有在真的可捲動時才會停在 1200。
    const main = document.createElement("div");
    main.style.cssText = "height: 900px; overflow-y: auto";
    const content = document.createElement("div");
    content.style.height = "5000px";
    main.appendChild(content);
    document.body.appendChild(main);
    main.scrollTop = 1200;
    app.view.mainDisplay = main;
    const rec = new DebugRecorder(app);
    rec.start();

    main.dispatchEvent(new window.WheelEvent("wheel", { deltaY: -100 }));
    main.dispatchEvent(new window.Event("scroll"));
    const wheel = rec.events.find((e) => e.tag === "main.wheel");
    const scroll = rec.events.find((e) => e.tag === "main.scroll");
    expect(wheel.info).toMatchObject({ dy: -100, top: 1200 });
    expect(scroll.info).toEqual({ top: 1200, sh: 5000, ch: 900 });

    rec.stop();
    const n = rec.events.length;
    main.dispatchEvent(new window.WheelEvent("wheel", { deltaY: -100 }));
    main.dispatchEvent(new window.Event("scroll"));
    expect(rec.events).toHaveLength(n);
    main.remove();
  });

  // 列表好讀的捲動視口在 render 層、可能在錄製開始後才建立 ⇒ 必須在 document capture
  // 層收（scroll 不冒泡）。少了這段，「往上捲卡住」
  // 只剩 bytes 可看。
  it("列表視口 .listBodyView 的 scroll／觸控／滾輪寫進錄製檔（視口晚於 start 建立也收得到）", () => {
    const { app } = makeApp();
    app.buf.listRenderOwner = "article-list";
    app.listSession = { state: "active", _renderMode: "buffer", _topNum: 351699, _edgeUp: false, _edgeDown: true };
    app.commandQueue = { idle: false, inFlightKind: "prefetch-up" };
    app.view.componentScreen = { _listReservePx: 400, getListScrollTop: () => 800 };
    const rec = new DebugRecorder(app);
    rec.start();

    const v = document.createElement("div");
    v.className = "listBodyView";
    v.style.cssText = "height:300px;overflow-y:auto";
    const content = document.createElement("span");
    content.style.cssText = "display:block;height:3000px";
    v.appendChild(content);
    document.body.appendChild(v);
    v.scrollTop = 1200;

    v.dispatchEvent(new window.Event("scroll"));
    content.dispatchEvent(new window.TouchEvent("touchstart", { bubbles: true }));
    content.dispatchEvent(new window.WheelEvent("wheel", { deltaY: -50, bubbles: true }));
    document.body.dispatchEvent(new window.TouchEvent("touchend", { bubbles: true }));

    const scroll = rec.events.find((e) => e.tag === "list.scroll");
    expect(scroll.info).toMatchObject({
      top: 1200, ctop: 800, res: 400, sh: 3000, ch: 300, ov: "auto",
      own: "article-list", st: "active", rm: "buffer", topNum: 351699,
      eu: false, ed: true, idle: false, fl: "prefetch-up",
    });
    const touches = rec.events.filter((e) => e.tag === "touch");
    expect(touches.map((e) => [e.info.type, e.info.inList])).toEqual([
      ["touchstart", true],
      ["touchend", false],
    ]);
    expect(touches[0].info.topNum).toBe(351699);
    expect(rec.events.find((e) => e.tag === "list.wheel").info).toMatchObject({ dy: -50, top: 1200 });

    rec.stop();
    const n = rec.events.length;
    v.dispatchEvent(new window.Event("scroll"));
    content.dispatchEvent(new window.TouchEvent("touchstart", { bubbles: true }));
    expect(rec.events).toHaveLength(n);
    v.remove();
  });

  it("觸控記下還按著的每一根：id、座標、碰到的節點還在不在文件裡（只有數字與旗標）", () => {
    const { app } = makeApp();
    const rec = new DebugRecorder(app);
    rec.start();
    const gone = document.createElement("div");
    document.body.appendChild(gone);
    const touch = (identifier, target, x, y) => new window.Touch({ identifier, target, clientX: x, clientY: y });
    const stuck = touch(3, gone, 60, 500);
    gone.remove();
    const mine = touch(4, document.body, 200, 100.4);
    document.body.dispatchEvent(
      new window.TouchEvent("touchstart", { bubbles: true, touches: [stuck, mine], changedTouches: [mine] }),
    );
    const { info } = rec.events.find((e) => e.tag === "touch");
    rec.stop();
    expect(info).toMatchObject({ n: 2, id: 4 });
    expect(info.pts).toEqual([
      { id: 3, x: 60, y: 500, on: false },
      { id: 4, x: 200, y: 100, on: true },
    ]);
  });

  it("焦點與鍵盤狀態寫進錄製檔：只有標籤與 id，沒有輸入框的內容；停止後不再記", () => {
    const { app } = makeApp();
    const input = document.createElement("input");
    input.id = "kbTest";
    input.value = "secret-text";
    input.setAttribute("inputmode", "none");
    document.body.appendChild(input);
    Object.assign(app, { inputArea: input, softKeyboard: false, _keyboardInset: 0, _focusParked: true });
    const rec = new DebugRecorder(app);
    rec.start();
    input.dispatchEvent(new window.FocusEvent("focusin", { bubbles: true }));
    window.dispatchEvent(new window.Event("blur"));
    const events = rec.events.filter((e) => e.tag === "keyboard");
    expect(events.map((e) => e.info.ev)).toEqual(["start", "focusin", "blur"]);
    expect(events[2].info).toMatchObject({ vis: true, soft: false, mode: "none", kb: 0, away: "parked" });
    input.focus();
    expect(keyboardSample(app, "x").el).toBe("input#kbTest");
    expect(JSON.stringify(rec.events)).not.toContain("secret-text");
    rec.stop();
    const n = rec.events.length;
    window.dispatchEvent(new window.Event("blur"));
    expect(rec.events).toHaveLength(n);
    input.remove();
  });

  it("未錄製時 log() no-op；重複 stop 回 null", () => {
    const { app } = makeApp();
    const rec = new DebugRecorder(app);
    rec.log("x");
    expect(rec.events).toHaveLength(0);
    rec.start();
    rec.stop();
    expect(rec.stop()).toBe(null);
  });
});
