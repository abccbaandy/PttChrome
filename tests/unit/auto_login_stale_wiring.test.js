// @unit-env browser
// 自動登入的「畫面殘影」接線（App.onData／onClose → AutoLogin.noteData／noteClosed／loginBlockSeen）。
// 判斷本身在 auto_login_stale_screen.test.js；這裡只守 App 有沒有餵、斷線時有沒有問。
//
// **檔案層級 import**：載入 App 會拖進整條主程式（見 tests/unit/module_load_cost.test.js）。
import { App } from "../../src/js/pttchrome";
import { AutoLogin } from "../../src/js/auto_login";

const CLEAR = "\x1b[H\x1b[2J";
const BLOCK = "帳號 xxx 已被暫時禁止登入。";

const inert = () => new Proxy({}, { get: () => () => {} });

beforeEach(() => {
  const alert = document.createElement("div");
  alert.id = "reactAlert";
  document.body.appendChild(alert);
});
afterEach(() => {
  document.getElementById("reactAlert").remove();
});

function fakeApp(screen) {
  const app = {
    screen,
    logout: { onConnectionClosed: () => ({ loggedOut: true, quitApp: false }) },
    conn: {},
    buf: {
      rows: 24,
      cols: 80,
      getRowText: (r) => app.screen.split("\n")[r] || "",
      resetTerminalModes() {},
    },
    appFocused: true,
    commandQueue: { noteRecv() {} },
    parser: { feed() {} },
    view: { enableNotifications: false },
    reconnectResume: { capture() {}, loggedInThisConnection: () => false },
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
    updateTabIcon() {},
  };
  app.autoLogin = new AutoLogin(app);
  return app;
}

test("登入途中的畫面是封鎖 ⇒ 斷線時本頁停手", () => {
  const app = fakeApp(BLOCK);
  App.prototype.onClose.call(app);
  expect(app.autoLogin.isSuspended()).toBe(true);
});

test("斷線後沒連上又收到 close ⇒ 不拿上一條連線留下的文章當封鎖", () => {
  const app = fakeApp("一般畫面");
  App.prototype.onClose.call(app);
  app.screen = ": " + BLOCK;
  App.prototype.onClose.call(app);
  expect(app.autoLogin.isSuspended()).toBe(false);
});

test("新連線清過畫面（onData）之後，畫面上的封鎖才算數", () => {
  const app = fakeApp("一般畫面");
  App.prototype.onClose.call(app);
  App.prototype.onData.call(app, CLEAR);
  app.screen = BLOCK;
  App.prototype.onClose.call(app);
  expect(app.autoLogin.isSuspended()).toBe(true);
});
