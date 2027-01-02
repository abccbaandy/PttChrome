// 換網路造成的斷線自動重連（src/js/network_reconnect.js）與它在 App 的接線（pttchrome.jsx）：
//   - 斷線與換網路哪個先發生都要接得到；相隔太久就不是同一件事。
//   - 自己登出、沒登入過、提示有話要說 ⇒ 不自動重連；背景裡等回前景；短時間內只自動一次。
//   - 換網路時還連著 ⇒ 立刻 probe，幾秒沒回應就收掉；過一會再查一次。
// App.onClose 的接線（要 DOM）在 network_reconnect_wiring.test.js。
//
// **檔案層級 import**：載入 App 會拖進整條主程式（見 tests/unit/module_load_cost.test.js）。
import { App } from "../../src/js/pttchrome";
import { NetworkReconnect, WINDOW_MS, MIN_GAP_MS } from "../../src/js/network_reconnect";
import {
  NETWORK_PROBE_TIMEOUT_MS,
  NETWORK_RECHECK_MS,
  KEEP_ALIVE_TIMEOUT_MS,
  KEY_UNANSWERED_MS,
} from "../../src/js/keep_alive";
import { TelnetConnection } from "../../src/js/telnet";
import { Event } from "../../src/js/event";

const PROBE = "\xff\xfd\x06";

describe("NetworkReconnect", () => {
  let now, visible, reconnect, nr;
  beforeEach(() => {
    now = 1e6;
    visible = true;
    reconnect = vi.fn();
    nr = new NetworkReconnect({ now: () => now, visible: () => visible });
  });
  const close = (eligible = true) => nr.noteClose({ eligible, reconnect });

  test("設定關掉 ⇒ 不自動重連（照一般斷線提示）；斷線之後才關掉也算", () => {
    let enabled = false;
    nr = new NetworkReconnect({ now: () => now, visible: () => visible, enabled: () => enabled });
    nr.noteNetworkChange();
    expect(close()).toBe(false);
    enabled = true;
    nr.noteConnect();
    now += WINDOW_MS + 1;
    close();
    enabled = false;
    expect(nr.noteNetworkChange()).toBe(false);
    expect(reconnect).not.toHaveBeenCalled();
  });

  test("先換網路、後斷線 ⇒ 斷線當下就重連", () => {
    nr.noteNetworkChange();
    now += 7000;
    expect(close()).toBe(true);
    expect(reconnect).toHaveBeenCalledTimes(1);
  });

  test("先斷線、後有新網路 ⇒ 等到新網路才重連", () => {
    expect(close()).toBe(false);
    now += 7000;
    expect(reconnect).not.toHaveBeenCalled();
    nr.noteNetworkChange();
    expect(reconnect).toHaveBeenCalledTimes(1);
  });

  test("沒換網路的斷線、相隔太久、不符資格 ⇒ 不動", () => {
    expect(close()).toBe(false);
    now += WINDOW_MS + 1;
    nr.noteNetworkChange();
    now += WINDOW_MS + 1;
    expect(close()).toBe(false);
    nr.noteNetworkChange();
    reconnect.mockClear();
    nr = new NetworkReconnect({ now: () => now, visible: () => visible });
    nr.noteNetworkChange();
    expect(close(false)).toBe(false);
    expect(reconnect).not.toHaveBeenCalled();
  });

  test("在背景 ⇒ 不連，回到前景才連（隔多久都算）", () => {
    visible = false;
    nr.noteNetworkChange();
    expect(close()).toBe(false);
    now += 3600e3;
    visible = true;
    nr.noteVisible();
    expect(reconnect).toHaveBeenCalledTimes(1);
    nr.noteVisible();
    expect(reconnect).toHaveBeenCalledTimes(1);
  });

  test("使用者自己先按了重連 ⇒ 舊的作廢", () => {
    close();
    nr.noteConnect();
    nr.noteNetworkChange();
    expect(reconnect).not.toHaveBeenCalled();
  });

  test("訊號不穩連續斷：一段時間內只自動一次", () => {
    nr.noteNetworkChange();
    expect(close()).toBe(true);
    now += 10000;
    nr.noteNetworkChange();
    expect(close()).toBe(false);
    now += MIN_GAP_MS;
    nr.noteConnect();
    nr.noteNetworkChange();
    expect(close()).toBe(true);
  });
});

describe("App：檢查連線", () => {
  let app, socket, conn, lastRow;
  beforeEach(() => {
    vi.useFakeTimers({ now: 1e6 });
    socket = { sent: [], send: (s) => socket.sent.push(s), close: vi.fn() };
    Event.mixin(socket);
    conn = new TelnetConnection(socket);
    lastRow = "";
    const no = () => false;
    app = Object.create(App.prototype);
    Object.assign(app, {
      connectState: 1,
      conn,
      buf: { rows: 24, cols: 80, getRowText: () => lastRow, isMenuScreen: no, isMailListScreen: no, isEssenceListScreen: no },
      antiIdleTime: 180000,
      networkReconnect: new NetworkReconnect({ visible: () => true }),
      _keepAliveProbeAt: null,
      _keepAliveProbeTimeout: KEEP_ALIVE_TIMEOUT_MS,
      _keepAliveProbeTicks: 0,
      _lineRecheckAt: null,
    });
    conn.addEventListener("close", () => {
      app.connectState = 2;
    });
  });
  afterEach(() => vi.useRealTimers());

  const recv = (data = "x") =>
    socket.dispatchEvent(new CustomEvent("data", { detail: { data } }));
  // 每秒一次的檢查，跟正式的 timer 一樣。
  const run = (ms, each) => {
    for (let t = 0; t < ms; t += 1000) {
      vi.advanceTimersByTime(1000);
      if (each) each();
      app.antiIdle();
    }
  };
  const probes = () => socket.sent.filter((s) => s === PROBE).length;

  test("REGRESSION 一直打字但 PTT 都沒回應 ⇒ 30 秒送一次檢查，再沒回應就收掉", () => {
    run(KEY_UNANSWERED_MS - 1000, () => conn.sendUserKey("a"));
    expect(probes()).toBe(0);
    run(2000, () => conn.sendUserKey("a"));
    expect(probes()).toBe(1);
    run(KEEP_ALIVE_TIMEOUT_MS - 2000, () => conn.sendUserKey("a"));
    expect(app.connectState).toBe(1);
    run(3000, () => conn.sendUserKey("a"));
    expect(app.connectState).toBe(2);
    expect(socket.close).toHaveBeenCalled();
  });

  // PTT 的 igetch.c#dogetch 收到整包 telnet 指令後卡在等下一個按鍵 ⇒ 看官方實況時新留言全部停住。
  test("REGRESSION 官方實況裡的防閒置要多送一個沒有作用的鍵", () => {
    lastRow = " 實況中 03:00 [+2]  (X)留言 (B)鈴聲[關閉] (T/M/S)調時 (←/q)離開   01/02 13:42";
    conn.isConnected = true;
    run(181000);
    expect(socket.sent.join("")).toBe(PROBE + "\x1b[24~");
  });

  test("有回應就一直不送：打字、PTT 每次都回", () => {
    run(120000, () => {
      conn.sendUserKey("a");
      recv();
    });
    expect(probes()).toBe(0);
  });

  test("那個鍵 PTT 本來就不回東西 ⇒ 檢查有回應，不斷線、不重複送", () => {
    conn.sendUserKey("a");
    run(KEY_UNANSWERED_MS + 1000);
    expect(probes()).toBe(1);
    recv("\xff\xfc\x06");
    run(100000);
    expect(probes()).toBe(1);
    expect(app.connectState).toBe(1);
  });

  test("換網路 ⇒ 立刻檢查，幾秒沒回應就收掉", () => {
    app.onNetworkChange();
    expect(probes()).toBe(1);
    run(NETWORK_PROBE_TIMEOUT_MS - 1000);
    expect(app.connectState).toBe(1);
    run(1000);
    expect(app.connectState).toBe(2);
  });

  test("換網路時舊連線還通 ⇒ 不斷；過一會再查一次，那時不通才收掉", () => {
    app.onNetworkChange();
    vi.advanceTimersByTime(50);
    recv("\xff\xfc\x06");
    run(NETWORK_RECHECK_MS - 1000);
    expect(probes()).toBe(1);
    run(1000);
    expect(probes()).toBe(2);
    run(NETWORK_PROBE_TIMEOUT_MS);
    expect(app.connectState).toBe(2);
  });

  test("App 被凍結、醒來時離檢查已經很久 ⇒ 先等幾拍，回應可能還排在後面", () => {
    app.onNetworkChange();
    vi.advanceTimersByTime(60000);
    app.antiIdle();
    expect(app.connectState).toBe(1);
    recv("\xff\xfc\x06");
    run(5000);
    expect(app.connectState).toBe(1);
  });

  test("防閒置設 0 ⇒ 兩種檢查都不送", () => {
    app.antiIdleTime = 0;
    conn.sendUserKey("a");
    app.onNetworkChange();
    run(120000);
    expect(probes()).toBe(0);
    expect(app.connectState).toBe(1);
  });
});
