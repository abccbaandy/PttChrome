// @unit-env browser
// 換網路造成的斷線自動重連（src/js/network_reconnect.js）在 App.onClose 的接線：不跳斷線提示、
// 直接重連；自己登出、沒登入過、從沒連上則照舊。判斷本身見 network_reconnect.test.js。
//
// **檔案層級 import**：載入 App 會拖進整條主程式（見 tests/unit/module_load_cost.test.js）。
import { App } from "../../src/js/pttchrome";
import { NetworkReconnect } from "../../src/js/network_reconnect";
import { DEFAULT_PREFS, writeValues } from "../../src/js/pref_storage";

const inert = () => new Proxy({}, { get: () => () => {} });
let alert;
beforeEach(() => {
  alert = document.createElement("div");
  alert.id = "reactAlert";
  document.body.appendChild(alert);
});
afterEach(() => {
  alert.remove();
  writeValues({ ...DEFAULT_PREFS });
});

function closedApp({ loggedIn = true, loggedOut = false, opened = true, messageInbox } = {}) {
  const app = Object.create(App.prototype);
  return Object.assign(app, {
    logout: { onConnectionClosed: () => ({ loggedOut, quitApp: false }) },
    autoLogin: { loginBlockSeen: () => false, noteClosed() {}, switchTargets: () => [] },
    conn: {},
    buf: { resetTerminalModes() {} },
    view: { flashListHint: vi.fn() },
    networkReconnect: new NetworkReconnect({ now: () => 5000, visible: () => true }),
    reconnectResume: { capture: vi.fn(), loggedInThisConnection: () => loggedIn },
    listSession: inert(),
    boardListSession: inert(),
    aidNavigation: inert(),
    boardNoteSkip: inert(),
    helpMenu: inert(),
    longPush: inert(),
    commentEdit: inert(),
    userCard: inert(),
    deepLinkController: inert(),
    messageInbox: messageInbox || inert(),
    cancelMbTimer() {},
    connectedUrl: { url: "wstelnet://x/bbs", opened },
    updateTabIcon: vi.fn(),
    connect: vi.fn(),
  });
}

test("換網路後斷線 ⇒ 直接重連、跟使用者說，不跳斷線提示", () => {
  const app = closedApp();
  app.networkReconnect.noteNetworkChange();
  app.onClose();
  expect(app.reconnectResume.capture).toHaveBeenCalledWith(false);
  expect(app.connect).toHaveBeenCalledWith("wstelnet://x/bbs");
  expect(app.view.flashListHint).toHaveBeenCalledTimes(1);
  expect(alert.childElementCount).toBe(0);
});

test("設定 reconnectOnNetworkChange 關掉 ⇒ 換網路斷線也不自動重連", () => {
  writeValues({ ...DEFAULT_PREFS, reconnectOnNetworkChange: false });
  const app = closedApp();
  app.networkReconnect.noteNetworkChange();
  app.onClose();
  app.onNetworkChange();
  expect(app.connect).not.toHaveBeenCalled();
  expect(app.view.flashListHint).not.toHaveBeenCalled();
});

test("先斷線（提示已經跳出來）、新網路後到 ⇒ 重連", () => {
  const app = closedApp();
  app.onClose();
  expect(app.connect).not.toHaveBeenCalled();
  app.onNetworkChange();
  expect(app.connect).toHaveBeenCalledWith("wstelnet://x/bbs");
});

test.each([
  ["還沒登入過", { loggedIn: false }],
  ["從沒連上", { opened: false }],
  ["自己登出", { loggedOut: true }],
])("%s ⇒ 不自動重連", (_n, opts) => {
  const app = closedApp(opts);
  app.networkReconnect.noteNetworkChange();
  app.onClose();
  app.onNetworkChange();
  expect(app.connect).not.toHaveBeenCalled();
});
