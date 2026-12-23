// 電腦版工具列的控制器（src/js/desktop_toolbar.js、docs/desktop-toolbar.md）：依右側空白決定呈現、
// 直欄的位置、什麼時候重算、忙碌中不換項目、故障停用。
const prefOverride = vi.hoisted(() => ({}));
vi.mock("../../src/js/pref_storage", async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, readEffectivePrefs: () => ({ ...real.DEFAULT_PREFS, ...prefOverride }) };
});
import { DEFAULT_PREFS, NATIVE_SAFE_MODE_KEYS } from "../../src/js/pref_storage";
import { Event, setListenerErrorPolicy } from "../../src/js/event";
import { acquireWire, releaseWire } from "../../src/js/wire_lease";
import {
  BUSY_RETRY_MS,
  DesktopToolbar,
  columnGeometry,
  toolbarPresentation,
} from "../../src/js/desktop_toolbar";

const on = (sideSpace, extra) => toolbarPresentation({ enabled: true, sideSpace, ...extra });

describe("toolbarPresentation", () => {
  test("依右側空白分級：≥76 圖示＋短字、32～75 只有圖示、更窄收進「⋯」", () => {
    expect([155, 76, 75.9, 32, 31.9, 0].map((s) => on(s))).toEqual(["wide", "wide", "narrow", "narrow", "dot", "dot"]);
  });
  test("開關關掉、手機、量不到版面、側欄展開 ⇒ 不出現", () => {
    expect(on(155, { enabled: false })).toBe("off");
    expect(on(155, { mobile: true })).toBe("off");
    expect(on(null)).toBe("off");
    expect(on(155, { sidePanel: true })).toBe("off");
    expect(toolbarPresentation()).toBe("off");
  });
});

describe("columnGeometry", () => {
  const geo = (space, extra) => {
    const innerWidth = 1280;
    const termRight = innerWidth - space;
    const mode = space >= 76 ? "wide" : "narrow";
    return { termRight, innerWidth, ...columnGeometry({ mode, termTop: 0, termRight, innerWidth, ...extra }) };
  };
  test("每一種空白都完全在終端機與視窗右緣之間", () => {
    for (let space = 32; space <= 420; space += 0.5) {
      const g = geo(space);
      expect(g.left, "空白 " + space).toBeGreaterThanOrEqual(g.termRight);
      expect(g.left + g.width, "空白 " + space).toBeLessThanOrEqual(g.innerWidth);
    }
  });
  test("水球鈴鐺會疊到才往下讓；不會疊到就照樣貼頂", () => {
    expect(geo(35).top).toBe(8);
    expect(geo(35, { bell: true }).top).toBe(48);
    expect(geo(300, { bell: true }).top).toBe(8);
  });
  test("首頁儀表板開著 ⇒ 讓開它貼右緣的捲軸；空白夠寬就不動", () => {
    for (const space of [32, 35, 76]) {
      const g = geo(space, { home: true });
      expect(g.left + g.width, "空白 " + space).toBe(g.innerWidth - 17);
    }
    expect(geo(155, { home: true }).left).toBe(geo(155).left);
  });
  test("側欄收起時的把手（右緣 28px；側欄要空白 ≥148px 才出現）碰不到直欄", () => {
    const g = geo(148);
    expect(g.left + g.width).toBeLessThanOrEqual(g.innerWidth - 28);
  });
});

const G = (...keys) => [keys.map((key) => ({ key }))];

function setup(over) {
  function Buf() {}
  Event.mixin(Buf.prototype, { isolate: true });
  const emitter = (state) => {
    const fns = new Set();
    return {
      state,
      onChange(fn) {
        fns.add(fn);
        fn(this.state);
        return () => fns.delete(fn);
      },
      push(next) {
        this.state = next;
        fns.forEach((fn) => fn(next));
      },
    };
  };
  const side = { space: 155 };
  const core = {
    buf: new Buf(),
    conn: { isConnected: true },
    mobile: false,
    view: {
      mainDisplay: {
        getBoundingClientRect: () => ({ top: 0, right: 1920 - side.space, width: 1610 }),
      },
    },
    articleTools: emitter({ visible: false, collapsed: false }),
    messageInbox: emitter({ items: [] }),
    recentArticles: emitter({}),
    ...over,
  };
  const toolbar = new DesktopToolbar(core);
  const source = { groups: G("settings"), query: vi.fn(() => source.groups), run: vi.fn() };
  const settle = () => core.buf.dispatchEvent(new CustomEvent("screenSettled"));
  return { core, side, toolbar, source, settle };
}

let resize;
beforeEach(() => {
  for (const k of Object.keys(prefOverride)) delete prefOverride[k];
  resize = null;
  vi.stubGlobal("window", {
    innerWidth: 1920,
    addEventListener: (name, fn) => {
      if (name === "resize") resize = fn;
    },
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("DesktopToolbar", () => {
  test("首頁儀表板收起不伴隨新的一幀 ⇒ 自己回到空白正中間", () => {
    const fns = new Set();
    const home = { state: { visible: true }, onChange: (fn) => (fns.add(fn), fn(home.state), () => {}) };
    const t = setup({ homeDashboard: home });
    t.side.space = 35;
    t.toolbar.setSource(t.source);
    expect(t.toolbar.state.left + t.toolbar.state.width).toBe(1920 - 17);
    home.state = { visible: false };
    fns.forEach((fn) => fn(home.state));
    expect(t.toolbar.state.left).toBeGreaterThanOrEqual(1920 - 35);
  });

  test("預設開；使用者按了才動作 ⇒ 不在安全模式名單", () => {
    expect(DEFAULT_PREFS.enableDesktopToolbar).toBe(true);
    expect(NATIVE_SAFE_MODE_KEYS).not.toContain("enableDesktopToolbar");
  });

  test("項目還沒接上不出現；接上後照空白分級，視窗變窄跟著換", () => {
    const t = setup();
    t.settle();
    expect(t.toolbar.state.mode).toBe("off");
    t.toolbar.setSource(t.source);
    expect(t.toolbar.state).toMatchObject({ mode: "wide", groups: t.source.groups });
    t.side.space = 35;
    resize();
    expect(t.toolbar.state.mode).toBe("narrow");
    t.side.space = 10;
    resize();
    expect(t.toolbar.state).toMatchObject({ mode: "dot", groups: t.source.groups });
  });

  test("開關關掉 ⇒ 收起，連項目都不算；手機同樣", () => {
    const t = setup();
    prefOverride.enableDesktopToolbar = false;
    t.toolbar.setSource(t.source);
    expect(t.toolbar.state).toMatchObject({ mode: "off", groups: [] });
    prefOverride.enableDesktopToolbar = true;
    t.core.mobile = true;
    t.settle();
    expect(t.toolbar.state).toMatchObject({ mode: "off", groups: [] });
    expect(t.source.query).not.toHaveBeenCalled();
  });

  test("執行中切成手機／切回電腦版 ⇒ 馬上收起／回來；解除後不再聽", () => {
    const fns = new Set();
    const t = setup({ onMobileChange: (fn) => (fns.add(fn), () => fns.delete(fn)) });
    // App 建構子建這個功能時還沒有訂閱清單 ⇒ 建構當下不可以訂。
    expect(fns.size).toBe(0);
    const off = t.toolbar.setSource(t.source);
    t.core.mobile = true;
    fns.forEach((fn) => fn(true));
    expect(t.toolbar.state.mode).toBe("off");
    t.core.mobile = false;
    fns.forEach((fn) => fn(false));
    expect(t.toolbar.state.mode).toBe("wide");
    off();
    expect(fns.size).toBe(0);
  });

  test("文章工具側欄展開 ⇒ 直欄不畫、項目照給；收起 ⇒ 馬上回到直欄", () => {
    const t = setup();
    t.toolbar.setSource(t.source);
    t.core.articleTools.push({ visible: true, collapsed: false });
    expect(t.toolbar.state).toMatchObject({ mode: "off", sidePanel: true, groups: t.source.groups });
    t.core.articleTools.push({ visible: true, collapsed: true });
    expect(t.toolbar.state).toMatchObject({ mode: "wide", sidePanel: false });
  });

  test("畫面靜止、稍後閱讀清單變了都重算；沒變就不通知", () => {
    const t = setup();
    t.toolbar.setSource(t.source);
    const seen = [];
    t.toolbar.onChange((s) => seen.push(s.groups));
    t.settle();
    expect(seen.length).toBe(1);
    t.source.groups = G("markAllRead", "settings");
    t.settle();
    t.source.groups = G("readLater", "settings");
    t.core.recentArticles.push({});
    expect(seen.slice(1)).toEqual([G("markAllRead", "settings"), G("readLater", "settings")]);
  });

  test("替使用者送序列的途中、列表凍結中 ⇒ 項目不換；結束後的那一幀才換", () => {
    const t = setup();
    const list = G("markAllRead", "readLater", "settings");
    t.source.groups = list;
    t.toolbar.setSource(t.source);
    t.source.groups = G("settings");
    acquireWire(t.core, "testInFlight", "處理中");
    t.settle();
    expect(t.toolbar.state.groups).toBe(list);
    releaseWire(t.core, "testInFlight");
    t.core.buf.listRenderMode = "frozen";
    t.settle();
    expect(t.toolbar.state.groups).toBe(list);
    t.core.buf.listRenderMode = "buffer";
    t.settle();
    expect(t.toolbar.state.groups).toEqual(G("settings"));
  });

  test("序列結束時畫面沒再動（沒有下一幀）⇒ 過一下自己補換", () => {
    vi.useFakeTimers();
    try {
      const t = setup();
      t.source.groups = G("markAllRead", "settings");
      t.toolbar.setSource(t.source);
      t.source.groups = G("settings");
      acquireWire(t.core, "testInFlight", "處理中");
      t.settle();
      releaseWire(t.core, "testInFlight");
      vi.advanceTimersByTime(BUSY_RETRY_MS);
      expect(t.toolbar.state.groups).toEqual(G("settings"));
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  test("按下交給接上的那一份", () => {
    const t = setup();
    t.toolbar.run("settings");
    t.toolbar.setSource(t.source);
    t.toolbar.run("share", "copyArticleCode");
    expect(t.source.run.mock.calls).toEqual([["share", "copyArticleCode"]]);
  });

  test("故障停用：settle 出錯 ⇒ 收起、resize 叫不回來；新連線恢復", () => {
    const prev = setListenerErrorPolicy({ strict: false, onError: () => {} });
    try {
      const t = setup();
      t.toolbar.setSource(t.source);
      const query = t.source.query;
      t.source.query = () => {
        throw new Error("boom");
      };
      t.settle();
      expect(t.toolbar.state.mode).toBe("off");
      t.source.query = query;
      resize();
      expect(t.toolbar.state.mode).toBe("off");
      t.core.buf.enableAllListeners();
      t.settle();
      expect(t.toolbar.state.mode).toBe("wide");
    } finally {
      setListenerErrorPolicy(prev);
    }
  });
});
