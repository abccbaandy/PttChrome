// @unit-env browser
// 開站回到上次的地方（pref resumeLastPlace，src/js/reconnect_resume.js；docs/reading-record.md
// 「開站回到上次的地方」）：分頁切到背景／關掉時存書籤，下一次開站登入回主功能表後先倒數
// （提示上有「取消」），倒數完還在主功能表才出發；deep link、使用者自己走開、取消都不送鍵。
import {
  ReconnectResume,
  SNAPSHOT_KEY,
  OPEN_RESUME_DELAY_MS,
  RESUME_TOAST_ID,
  bootResumeMode,
  isResumeToastTarget
} from "../../src/js/reconnect_resume";
import { ReadingRecord } from "../../src/js/reading_record";
import { DEFAULT_PREFS, NATIVE_SAFE_MODE_KEYS, writeValues } from "../../src/js/pref_storage";

const LIST = {
  kind: "list",
  board: "C_Chat",
  mode: "plain",
  topNum: 353200,
  topPinnedKey: null,
  scrollFrac: 0,
  cursorNum: 353218
};
const POST = { board: "C_Chat", aid: "1gIeu-3A" };
const MAIN_MENU = "【主功能表】                      批踢踢實業坊";
const LOGIN = "請輸入代號，或以 guest 參觀，或以 new 註冊:";

function harness(extra) {
  const listeners = [];
  const termBuf = {
    rows: 24,
    cols: 80,
    pageState: 3,
    row0: "",
    getRowText(row) {
      return row === 0 ? this.row0 : "";
    },
    addEventListener(type, fn) {
      if (type === "screenSettled") listeners.push(fn);
    }
  };
  const view = { _articleBoard: "C_Chat", currentLineIndex: () => 37 };
  const core = {
    connectState: 1,
    autoLogin: { stop: vi.fn() },
    deepLinkController: { hasPending: () => false },
    aidNavigation: {
      active: false,
      _resuming: false,
      currentPostAid: () => POST,
      // 同 aid_navigation：出發後 active，落地／失敗才放手。
      startResume: vi.fn(function () {
        this.active = true;
        this._resuming = true;
        return true;
      }),
      resuming() {
        return !!(this.active && this._resuming);
      }
    },
    easyReading: { _enabled: true, _functionMode: false },
    listSession: { readingPosition: () => LIST },
    ...extra
  };
  core.readingRecord = new ReadingRecord(core);
  const rr = new ReconnectResume(core, view, termBuf);
  const settle = (row0) => {
    termBuf.row0 = row0;
    for (const fn of listeners) fn();
  };
  return { rr, core, termBuf, settle };
}

// 上一次開站：登入後在文章裡，分頁被關掉（pagehide）。
function leaveFromOldPage() {
  const old = harness();
  old.settle(MAIN_MENU);
  window.dispatchEvent(new Event("pagehide"));
  return old;
}

const toast = () => document.getElementById(RESUME_TOAST_ID);

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  window.localStorage.removeItem(SNAPSHOT_KEY);
  window.localStorage.removeItem("pttchrome.pref.v1");
  if (toast()) toast().remove();
});

describe("bootResumeMode", () => {
  test.each([
    [true, { reconnectResume: true, resumeLastPlace: true }, "restored"],
    [true, { reconnectResume: false, resumeLastPlace: true }, "open"],
    [false, { reconnectResume: true, resumeLastPlace: true }, "open"],
    [false, { reconnectResume: true, resumeLastPlace: false }, null],
    [true, { reconnectResume: false, resumeLastPlace: false }, null]
  ])("restored=%j %j ⇒ %j", (restored, prefs, mode) => {
    expect(bootResumeMode(restored, prefs)).toBe(mode);
  });
});

describe("存書籤", () => {
  test("登入後關掉分頁 ⇒ 存「回到那篇」", () => {
    leaveFromOldPage();
    const snap = JSON.parse(window.localStorage.getItem(SNAPSHOT_KEY));
    expect(snap.plan).toMatchObject({ kind: "article", board: "C_Chat", aid: "1gIeu-3A" });
  });

  test("還沒登入、斷線中、功能關掉 ⇒ 不存（清掉舊的）", () => {
    const h = harness();
    window.localStorage.setItem(SNAPSHOT_KEY, "{}");
    window.dispatchEvent(new Event("pagehide"));
    expect(window.localStorage.getItem(SNAPSHOT_KEY)).toBeNull();
    h.settle(MAIN_MENU);
    h.core.connectState = 2;
    h.rr.saveSnapshot();
    expect(window.localStorage.getItem(SNAPSHOT_KEY)).toBeNull();
    h.core.connectState = 1;
    writeValues({ ...DEFAULT_PREFS, resumeLastPlace: false });
    h.rr.saveSnapshot();
    expect(window.localStorage.getItem(SNAPSHOT_KEY)).toBeNull();
  });
// 手上還有待回目標（斷線後尚未重連登入、開站接回倒數中）時切到背景：「現在」算不出要回哪，
  // 但待回目標仍是使用者上次的地方 ⇒ 存它，不清檔（手機瀏覽器隨後回收分頁也回得去）。
  test("斷線後（有待回目標）、重連登入前切到背景 ⇒ 存檔保留那篇", () => {
    const h = harness();
    h.settle(MAIN_MENU);
    h.rr.capture(false);
    h.core.connectState = 2;
    h.rr.saveSnapshot();
    const snap = JSON.parse(window.localStorage.getItem(SNAPSHOT_KEY));
    expect(snap && snap.plan).toMatchObject({ kind: "article", board: "C_Chat", aid: "1gIeu-3A" });
    expect(snap.plan.fromOpen).toBeUndefined();
  });

  test("開站接回倒數中切到背景 ⇒ 存檔保留那篇；功能關掉 ⇒ 照舊清掉", () => {
    leaveFromOldPage();
    const h = harness();
    h.termBuf.pageState = 0;
    h.core.listSession.readingPosition = () => null;
    h.core.aidNavigation.currentPostAid = () => null;
    h.settle(MAIN_MENU);
    expect(toast().hidden).toBe(false);
    h.rr.saveSnapshot();
    const snap = JSON.parse(window.localStorage.getItem(SNAPSHOT_KEY));
    expect(snap && snap.plan).toMatchObject({ kind: "article", board: "C_Chat", aid: "1gIeu-3A" });
    expect(snap.plan.fromOpen).toBeUndefined();
    writeValues({ ...DEFAULT_PREFS, resumeLastPlace: false });
    h.rr.saveSnapshot();
    expect(window.localStorage.getItem(SNAPSHOT_KEY)).toBeNull();
  });

  test("登出（待回目標已作廢）後切到背景 ⇒ 不存", () => {
    const h = harness();
    h.settle(MAIN_MENU);
    h.rr.capture(true);
    h.core.connectState = 2;
    window.localStorage.setItem(SNAPSHOT_KEY, "{}");
    h.rr.saveSnapshot();
    expect(window.localStorage.getItem(SNAPSHOT_KEY)).toBeNull();
  });
});

// 接回已出發（交給 aid_navigation 跑 s<板>⏎ → 找文 → 開文）、還沒落地：手上的待回目標已
// 交出去、畫面是主功能表或途中的列表 ⇒「現在」算不出、或只算得出途中的位置。出發的那份
// 計畫才是使用者上次的地方 ⇒ 存它（落地後書籤算得出新位置，自然以新的為準）。
describe("存書籤：接回途中", () => {
  // 開站接回：登入回主功能表、倒數跑完出發（途中還在主功能表）。
  function dispatched() {
    leaveFromOldPage();
    const h = harness();
    h.termBuf.pageState = 0;
    h.core.listSession.readingPosition = () => null;
    h.core.aidNavigation.currentPostAid = () => null;
    h.settle(MAIN_MENU);
    vi.advanceTimersByTime(OPEN_RESUME_DELAY_MS);
    expect(h.core.aidNavigation.startResume).toHaveBeenCalledTimes(1);
    expect(h.rr.hasPending()).toBe(false);
    return h;
  }
  const savedPlan = () => {
    const snap = JSON.parse(window.localStorage.getItem(SNAPSHOT_KEY));
    return snap && snap.plan;
  };

  test("已出發、還在主功能表時切到背景 ⇒ 存檔保留那篇", () => {
    const h = dispatched();
    h.rr.saveSnapshot();
    expect(savedPlan()).toMatchObject({ kind: "article", board: "C_Chat", aid: "1gIeu-3A" });
    expect(savedPlan().fromOpen).toBeUndefined();
  });

  test("已出發、途中進了看板列表時切到背景 ⇒ 存的是那篇，不是途中的列表", () => {
    const h = dispatched();
    h.termBuf.pageState = 2;
    h.core.listSession.readingPosition = () => LIST;
    h.settle("【板主:someone】            C_Chat");
    h.rr.saveSnapshot();
    expect(savedPlan()).toMatchObject({ kind: "article", board: "C_Chat", aid: "1gIeu-3A" });
  });

  test("落地後使用者自己回到主功能表再切到背景 ⇒ 不再存那份舊計畫", () => {
    const h = dispatched();
    h.core.aidNavigation.active = false;
    h.core.aidNavigation._resuming = false;
    h.settle("【板主:someone】            C_Chat");
    h.settle(MAIN_MENU);
    window.localStorage.setItem(SNAPSHOT_KEY, "{}");
    h.rr.saveSnapshot();
    expect(window.localStorage.getItem(SNAPSHOT_KEY)).toBeNull();
  });

  test("接回失敗（停在原生畫面）後切到背景 ⇒ 不再存那份舊計畫", () => {
    const h = dispatched();
    h.core.aidNavigation.active = false;
    h.core.aidNavigation._resuming = false;
    window.localStorage.setItem(SNAPSHOT_KEY, "{}");
    h.rr.saveSnapshot();
    expect(window.localStorage.getItem(SNAPSHOT_KEY)).toBeNull();
  });

  test("接回途中斷線 ⇒ 出發的計畫不留到下一條連線", () => {
    const h = dispatched();
    h.rr.capture(false);
    h.core.connectState = 2;
    h.core.aidNavigation.active = false;
    h.core.aidNavigation._resuming = false;
    expect(h.rr.hasPending()).toBe(false);
  });
});

describe("開站接回", () => {
  test("登入回主功能表 ⇒ 先倒數（提示）、不送鍵；倒數完才出發", () => {
    leaveFromOldPage();
    const h = harness();
    expect(h.rr.hasPending()).toBe(true);
    expect(window.localStorage.getItem(SNAPSHOT_KEY)).toBeNull();
    h.settle(LOGIN);
    h.settle(MAIN_MENU);
    expect(h.core.aidNavigation.startResume).not.toHaveBeenCalled();
    expect(toast().hidden).toBe(false);
    expect(toast().textContent).toContain("C_Chat");
    expect(h.rr.hasPending()).toBe(true);
    vi.advanceTimersByTime(OPEN_RESUME_DELAY_MS);
    expect(h.core.aidNavigation.startResume).toHaveBeenCalledTimes(1);
    expect(h.core.aidNavigation.startResume.mock.calls[0][0]).toMatchObject({
      kind: "article",
      board: "C_Chat",
      aid: "1gIeu-3A",
      fromOpen: true
    });
    expect(toast().hidden).toBe(true);
    expect(h.rr.hasPending()).toBe(false);
  });

  test("按「取消」⇒ 一個鍵都不送，停在主功能表", () => {
    leaveFromOldPage();
    const h = harness();
    h.settle(MAIN_MENU);
    toast().querySelector("button").click();
    vi.advanceTimersByTime(OPEN_RESUME_DELAY_MS * 2);
    expect(h.core.aidNavigation.startResume).not.toHaveBeenCalled();
    expect(toast().hidden).toBe(true);
    expect(h.rr.hasPending()).toBe(false);
  });

  test("倒數中使用者自己走開（離開主功能表）⇒ 作廢", () => {
    leaveFromOldPage();
    const h = harness();
    h.settle(MAIN_MENU);
    h.settle("【看板列表】");
    vi.advanceTimersByTime(OPEN_RESUME_DELAY_MS);
    expect(h.core.aidNavigation.startResume).not.toHaveBeenCalled();
  });

  test("倒數中 deep link 登記了 ⇒ 以 deep link 為準", () => {
    leaveFromOldPage();
    const h = harness();
    h.settle(MAIN_MENU);
    h.core.deepLinkController.hasPending = () => true;
    vi.advanceTimersByTime(OPEN_RESUME_DELAY_MS);
    expect(h.core.aidNavigation.startResume).not.toHaveBeenCalled();
  });

  test("倒數中斷線 ⇒ 作廢這份計畫", () => {
    leaveFromOldPage();
    const h = harness();
    h.settle(MAIN_MENU);
    h.core.connectState = 2;
    h.rr.capture(false);
    vi.advanceTimersByTime(OPEN_RESUME_DELAY_MS);
    expect(h.core.aidNavigation.startResume).not.toHaveBeenCalled();
  });

  test("功能關掉 ⇒ 開站不接回", () => {
    leaveFromOldPage();
    writeValues({ ...DEFAULT_PREFS, resumeLastPlace: false });
    const h = harness();
    expect(h.rr.hasPending()).toBe(false);
  });

  test("提示認得出來（App._onUploadLayer 靠它不把點提示當成點終端機）", () => {
    leaveFromOldPage();
    const h = harness();
    h.settle(MAIN_MENU);
    expect(isResumeToastTarget(toast().querySelector("button"))).toBe(true);
    expect(isResumeToastTarget(document.body)).toBe(false);
  });
});

test("預設開、會送鍵 ⇒ 在安全模式名單內", () => {
  expect(DEFAULT_PREFS.resumeLastPlace).toBe(true);
  expect(NATIVE_SAFE_MODE_KEYS).toContain("resumeLastPlace");
});

// PTT 限速中（activity_slow.js 還記著）：回到原處本身是一次 #AID 搜尋 ⇒ 先不出發，問使用者。
describe("限速中不自動出發", () => {
  function slowApp() {
    const fns = [];
    return {
      state: { time: "14:30", reason: "" },
      current() {
        return this.state;
      },
      onChange(fn) {
        fns.push(fn);
        fn(this.state);
      },
      end() {
        this.state = null;
        fns.forEach((fn) => fn(null));
      }
    };
  }
  const buttons = () => [...toast().querySelectorAll("button")].map((b) => b.textContent);
  const press = (label) => [...toast().querySelectorAll("button")].find((b) => b.textContent === label).click();

  function reconnected() {
    const activitySlow = slowApp();
    const h = harness({ activitySlow });
    h.settle(MAIN_MENU);
    h.rr.capture(false);
    h.settle(LOGIN);
    h.settle(MAIN_MENU);
    return { ...h, activitySlow };
  }

  test("斷線重連 ⇒ 不出發，說明原因；按「還是回去」才走", () => {
    const h = reconnected();
    vi.advanceTimersByTime(60000);
    expect(h.core.aidNavigation.startResume).not.toHaveBeenCalled();
    expect(toast().hidden).toBe(false);
    expect(toast().textContent).toContain("PTT 限速中（到 14:30）");
    expect(toast().textContent).toContain("C_Chat");
    expect(buttons()).toEqual(["還是回去", "不用了"]);
    expect(h.rr.holding()).toBe(true);
    press("還是回去");
    expect(h.core.aidNavigation.startResume).toHaveBeenCalledTimes(1);
    expect(toast().hidden).toBe(true);
    expect(h.rr.holding()).toBe(false);
  });

  test("「不用了」、自己離開主功能表 ⇒ 作廢，不送鍵", () => {
    const a = reconnected();
    press("不用了");
    expect(toast().hidden).toBe(true);
    expect(a.rr.holding()).toBe(false);
    const b = reconnected();
    b.settle("【看板列表】");
    expect(toast().hidden).toBe(true);
    expect(b.rr.holding()).toBe(false);
    expect(b.core.aidNavigation.startResume).not.toHaveBeenCalled();
  });

  test("限速結束 ⇒ 不自己出發，提示不再寫限速中", () => {
    const h = reconnected();
    h.activitySlow.end();
    expect(toast().hidden).toBe(false);
    expect(toast().textContent).not.toContain("限速中");
    expect(h.core.aidNavigation.startResume).not.toHaveBeenCalled();
  });

  test("還沒決定就又斷線、或切到背景 ⇒ 那份位置留著", () => {
    const h = reconnected();
    h.core.aidNavigation.currentPostAid = () => null;
    h.core.listSession.readingPosition = () => null;
    h.termBuf.pageState = 0;
    h.rr.saveSnapshot();
    expect(JSON.parse(window.localStorage.getItem(SNAPSHOT_KEY)).plan).toMatchObject({ aid: "1gIeu-3A" });
    h.rr.capture(false);
    expect(toast().hidden).toBe(true);
    expect(h.rr.hasPending()).toBe(true);
    h.activitySlow.state = null;
    h.settle(MAIN_MENU);
    expect(h.core.aidNavigation.startResume.mock.calls[0][0]).toMatchObject({ aid: "1gIeu-3A" });
  });

  test("開站接回：倒數完才發現限速 ⇒ 一樣先問", () => {
    leaveFromOldPage();
    const activitySlow = slowApp();
    const h = harness({ activitySlow });
    h.settle(MAIN_MENU);
    expect(buttons()).toEqual(["取消"]);
    vi.advanceTimersByTime(OPEN_RESUME_DELAY_MS);
    expect(h.core.aidNavigation.startResume).not.toHaveBeenCalled();
    expect(buttons()).toEqual(["還是回去", "不用了"]);
  });
});
