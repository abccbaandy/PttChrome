// @unit-env browser
// App 層的故障隔離（架構 review A1 步驟 b，docs/feature-isolation.md）：
//   - onClose 逐功能收攤：正式版某一個丟例外 ⇒ 其餘照收、斷線狀態與提示照走；dev／測試照樣丟出。
//   - _onFeatureError：同一個錯每一幀都來 ⇒ 不洗版。
//   - onPrefChange 逐 key：正式版交給 onError（以前默默吞掉）；dev／測試照樣丟出。
//
// **檔案層級 import**：載入 App 會拖進整條主程式（見 tests/unit/module_load_cost.test.js）。
import { App } from "../../src/js/pttchrome";
import { setListenerErrorPolicy } from "../../src/js/event";
import { AidNavigation } from "../../src/js/aid_navigation";
import { CommandQueue } from "../../src/js/command_queue";

const inert = () => new Proxy({}, { get: () => () => {} });

let prev;
beforeEach(() => {
  const alert = document.createElement("div");
  alert.id = "reactAlert";
  document.body.appendChild(alert);
});
afterEach(() => {
  if (prev) setListenerErrorPolicy(prev);
  prev = null;
  document.getElementById("reactAlert").remove();
});

function fakeApp() {
  return {
    logout: { onConnectionClosed: () => ({ loggedOut: true, quitApp: false }) },
    conn: {},
    buf: inert(),
    reconnectResume: { capture: vi.fn(), loggedInThisConnection: () => true },
    listSession: {
      disable: () => {
        throw new Error("list boom");
      },
    },
    boardListSession: inert(),
    aidNavigation: inert(),
    boardNoteSkip: inert(),
    helpMenu: inert(),
    longPush: inert(),
    commentEdit: inert(),
    userCard: inert(),
    deepLinkController: inert(),
    messageInbox: { reset: vi.fn() },
    cancelMbTimer() {},
    connectedUrl: { url: "wstelnet://x/bbs", opened: true },
    updateTabIcon: vi.fn(),
  };
}

describe("onClose 逐功能收攤", () => {
  test("正式版：一個收攤丟例外 ⇒ 其餘照收、斷線狀態與提示照走、例外交給 onError", () => {
    const errors = [];
    prev = setListenerErrorPolicy({ strict: false, onError: (info) => errors.push(info) });
    const app = fakeApp();
    App.prototype.onClose.call(app);
    expect(app.messageInbox.reset).toHaveBeenCalledTimes(1);
    expect(app.connectState).toBe(2);
    expect(app.updateTabIcon).toHaveBeenCalledWith("disconnect");
    expect(errors).toEqual([expect.objectContaining({ type: "close:listSession", feature: null, disabled: false })]);
  });

  test("dev／測試（strict）：照樣丟出", () => {
    expect(() => App.prototype.onClose.call(fakeApp())).toThrow("list boom");
  });
});

// REGRESSION：列表 session 收攤時清佇列，跳文當場收到「被清掉」；那時 App 還說自己連著 ⇒ 原因說成「畫面已變更」。
test("onClose：收攤清掉途中的 AID 跳文 ⇒ 提示說的是連線已中斷", () => {
  const hints = [];
  const app = Object.assign(Object.create(App.prototype), fakeApp(), { connectState: 1 });
  const queue = new CommandQueue({ send() {} });
  app.listSession = { disable: () => queue.flush() };
  const view = { flashListHint: (msg) => hints.push(msg) };
  app.aidNavigation = new AidNavigation(app, view, { rows: 24, cols: 80, getRowText: () => "" }, queue);
  app.aidNavigation.active = true;
  app.aidNavigation._enqueueEscape({ target: { board: "Android" } }, 0, "");
  expect(app.isConnected()).toBe(true);
  app.onClose();
  expect(app.aidNavigation.active).toBe(false);
  expect(hints).toEqual([expect.stringContaining("連線已中斷")]);
});

// 斷線期間才排進佇列的命令（關掉的線路吃掉它的鍵）留到新連線，下一步就會打進登入畫面。
test("onConnect：線路接通之前先清掉上一條連線的命令；自動登入在那之後才開始", () => {
  const order = [];
  const conn = { isConnected: false };
  const app = {
    conn,
    commandQueue: { dropForNewConnection: () => order.push("drop:" + conn.isConnected) },
    buf: inert(),
    view: inert(),
    connectedUrl: { opened: false },
    updateTabIcon() {},
    autoLogin: { start: () => order.push("login:" + conn.isConnected) },
  };
  App.prototype.onConnect.call(app);
  app.timerEverySec.cancel();
  expect(order).toEqual(["drop:false", "login:true"]);
});

test("關掉水球收件匣 ⇒ 當下就收掉（含「清空」的復原小卡），不等下一包資料；開著不動", () => {
  const messageInbox = { clear: vi.fn() };
  App.prototype.onPrefChange.call({ messageInbox }, "enableMessageInbox", true);
  expect(messageInbox.clear).not.toHaveBeenCalled();
  App.prototype.onPrefChange.call({ messageInbox }, "enableMessageInbox", false);
  expect(messageInbox.clear).toHaveBeenCalledTimes(1);
});

describe("onPrefChange 逐 key", () => {
  // mobileLayout 會呼叫 this.applyMobileLayout：替身沒有這個方法 ⇒ 丟 TypeError。
  test("正式版：交給 onError（帶 key），不往外丟", () => {
    const errors = [];
    prev = setListenerErrorPolicy({ strict: false, onError: (info) => errors.push(info) });
    expect(() => App.prototype.onPrefChange.call({}, "mobileLayout", 1)).not.toThrow();
    expect(errors).toEqual([expect.objectContaining({ type: "pref:mobileLayout" })]);
  });

  test("dev／測試（strict）：照樣丟出，不再默默吞掉", () => {
    expect(() => App.prototype.onPrefChange.call({}, "mobileLayout", 1)).toThrow(TypeError);
  });
});

test("_onFeatureError：同一個錯 10 秒記一次；別的錯與停用照記", () => {
  vi.useFakeTimers();
  const print = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const log = vi.fn();
    const app = { debugRecorder: { log }, view: inert() };
    const report = (type, message, disabled = false) =>
      App.prototype._onFeatureError.call(app, { type, feature: null, disabled, error: new Error(message) });
    for (let i = 0; i < 50; ++i) report("frame:cursor", "boom");
    expect(log).toHaveBeenCalledTimes(1);
    expect(print).toHaveBeenCalledTimes(1);
    report("frame:mouse", "boom");
    report("frame:cursor", "other");
    report("frame:cursor", "boom", true);
    expect(log).toHaveBeenCalledTimes(4);
    vi.advanceTimersByTime(10000);
    report("frame:cursor", "boom");
    expect(log).toHaveBeenCalledTimes(5);
  } finally {
    print.mockRestore();
    vi.useRealTimers();
  }
});
