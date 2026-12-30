// @unit-env browser
// 「登出並關閉 App」在 App 這一層的串接（pttchrome.jsx startLogout／onClose）：
//   - 走完 PTT 正常登出、server 關線（logout.onConnectionClosed 回 quitApp）才送 bridge 'quitApp'；
//   - 只登出、登出失敗 ⇒ 不關，照舊畫「已登出」／連線中斷提示；
//   - 按下時本來就沒連線 ⇒ 沒東西要登出，直接關。
// LogoutSession 本身的 byte 序列與 quitApp 旗標見 tests/unit/logout_session.test.js。
//
// **檔案層級 import**：載入 App 會拖進整條主程式（見 tests/unit/module_load_cost.test.js）。
import { App } from "../../src/js/pttchrome";
import { acquireWire } from "../../src/js/wire_lease";
import { EMPTY_TOOLBAR_CONTEXT } from "../../src/js/mobile_toolbar";

// 什麼方法都吃、什麼都不做的替身（onClose 的收攤會碰一長串 session）。
const inert = () => new Proxy({}, { get: () => () => {} });

let sent;
beforeEach(() => {
  sent = [];
  window.__PTT_ANDROID__ = { version: "1", site: "x", quitApp: true };
  window.PttAndroid = {
    postMessage: (s) => sent.push(JSON.parse(s)),
    addEventListener() {},
  };
  const alert = document.createElement("div");
  alert.id = "reactAlert";
  document.body.appendChild(alert);
});

afterEach(() => {
  delete window.__PTT_ANDROID__;
  delete window.PttAndroid;
  document.getElementById("reactAlert").remove();
});

function fakeApp(closed) {
  return {
    logout: { onConnectionClosed: () => closed },
    conn: {},
    buf: inert(),
    reconnectResume: { capture: vi.fn(), loggedInThisConnection: () => true },
    listSession: inert(),
    boardListSession: inert(),
    aidNavigation: inert(),
    boardNoteSkip: inert(),
    helpMenu: inert(),
    longPush: inert(),
    commentEdit: inert(),
    userCard: inert(),
    deepLinkController: inert(),
    messageInbox: inert(),
    cancelMbTimer() {},
    connectedUrl: { url: "wstelnet://x/bbs", opened: true },
    updateTabIcon: vi.fn(),
  };
}

const quitOps = () => sent.filter((m) => m.op === "quitApp");

describe("onClose", () => {
  test("登出並關閉 App：收攤照做、送 quitApp、不畫提示", () => {
    const app = fakeApp({ loggedOut: true, quitApp: true });
    App.prototype.onClose.call(app);
    expect(app.reconnectResume.capture).toHaveBeenCalledWith(true);
    expect(quitOps()).toHaveLength(1);
    expect(document.getElementById("reactAlert").childElementCount).toBe(0);
  });

  test("只登出 ⇒ 不關 App", () => {
    App.prototype.onClose.call(fakeApp({ loggedOut: true, quitApp: false }));
    expect(quitOps()).toHaveLength(0);
  });

  test("REGRESSION 斷線走長推文的斷線收尾，而且在列表 session 清佇列之前", () => {
    const app = fakeApp({ loggedOut: false, quitApp: false });
    const order = [];
    app.longPush = { onDisconnect: () => order.push("longPush") };
    app.listSession = { disable: () => order.push("listSession") };
    App.prototype.onClose.call(app);
    expect(order).toEqual(["longPush", "listSession"]);
  });

  test("一般斷線 ⇒ 不關 App", () => {
    App.prototype.onClose.call(fakeApp({ loggedOut: false, quitApp: false }));
    expect(quitOps()).toHaveLength(0);
  });
});

// 換帳號（docs/enhanced-addon.md「多組帳號」）：登出成功之後才換。
describe("onClose：換帳號", () => {
  const appWith = (closed) => {
    const app = fakeApp(closed);
    app.autoLogin = {
      noteClosed() {},
      useAccount: vi.fn(),
      switchTargets: () => ["second"],
    };
    app.view = { flashListHint: vi.fn() };
    app.connect = vi.fn();
    return app;
  };

  test("登出完就用那一組重連，不畫提示", () => {
    const app = appWith({ loggedOut: true, quitApp: false, switchTo: "second" });
    App.prototype.onClose.call(app);
    expect(app.autoLogin.useAccount).toHaveBeenCalledWith("second");
    expect(app.connect).toHaveBeenCalledWith(app.connectedUrl.url);
    expect(document.getElementById("reactAlert").childElementCount).toBe(0);
  });

  test("只是登出、或換帳號途中斷線 ⇒ 不換", () => {
    for (const loggedOut of [true, false]) {
      const app = appWith({ loggedOut, quitApp: false, switchTo: "" });
      App.prototype.onClose.call(app);
      expect(app.autoLogin.useAccount).not.toHaveBeenCalled();
      expect(app.connect).not.toHaveBeenCalled();
    }
  });
});

// 手機的工具列與 App Bar（App._screenContext）：連線換了，不可以留著上一條連線的。
describe("手機：斷線、重新連上", () => {
  test("斷線當下重算一次（提問面板要收，斷線不伴隨 settle）", () => {
    const app = fakeApp({ loggedOut: true, quitApp: false });
    app._refreshScreenContext = vi.fn(() => expect(app.connectState).toBe(2));
    App.prototype.onClose.call(app);
    expect(app._refreshScreenContext).toHaveBeenCalledTimes(1);
  });

  test("REGRESSION 重新連上 ⇒ App Bar 不留上一條連線的標題（登入畫面還寫著「主功能表」）", () => {
    const seen = [];
    const app = {
      commandQueue: inert(),
      conn: {},
      buf: inert(),
      view: inert(),
      autoLogin: inert(),
      updateTabIcon() {},
      _setScreenContext: App.prototype._setScreenContext,
      _screenContextListeners: new Set([(c) => seen.push(c.appBar.title)]),
      _screenContext: { ...EMPTY_TOOLBAR_CONTEXT, appBar: { ...EMPTY_TOOLBAR_CONTEXT.appBar, kind: "menu", title: "主功能表" } },
    };
    App.prototype.onConnect.call(app);
    app.timerEverySec.cancel();
    expect(seen).toEqual([""]);
  });
});

describe("startLogout", () => {
  const appWith = (connected) => ({
    isConnected: () => connected,
    logout: { start: vi.fn(() => true) },
  });

  test("連線中：交給 LogoutSession（帶著 quitApp），不先關", () => {
    const app = appWith(true);
    expect(App.prototype.startLogout.call(app, { quitApp: true })).toBe(true);
    expect(app.logout.start).toHaveBeenCalledWith({ quitApp: true });
    expect(quitOps()).toHaveLength(0);
  });

  test("線路正忙 ⇒ 不登出，說明在等誰（確認畫面已經收掉，不能像沒按到）", () => {
    const hints = [];
    const app = { ...appWith(true), view: { flashListHint: (m) => hints.push(m) } };
    acquireWire(app, "otherInFlight", "別的事進行中", 0);
    expect(App.prototype.startLogout.call(app, { quitApp: false })).toBe(false);
    expect(app.logout.start).not.toHaveBeenCalled();
    expect(hints).toEqual(["別的事進行中"]);
  });

  test("本來就沒連線 ⇒ 直接關 App", () => {
    const app = appWith(false);
    expect(App.prototype.startLogout.call(app, { quitApp: true })).toBe(true);
    expect(app.logout.start).not.toHaveBeenCalled();
    expect(quitOps()).toHaveLength(1);
  });

  test("沒連線、只登出 ⇒ 什麼都不做", () => {
    const app = appWith(false);
    expect(App.prototype.startLogout.call(app, { quitApp: false })).toBe(false);
    expect(quitOps()).toHaveLength(0);
  });
});
