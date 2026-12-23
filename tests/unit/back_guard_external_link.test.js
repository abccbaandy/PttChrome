// App 開著時從外面點 PTT 連結：原生用 location.replace('#…') 把連結交進來（android DeepLink.kt）。
// 瀏覽器會把目前這一筆 history 的 state 換成 null，並同步派發 popstate、之後派發 hashchange。
// 連結要照樣收下、不可以當成按了返回，而且返回鍵的 sentinel 要認得回來（docs/mouse.md 坑 7）。
// 真瀏覽器那半：tests/e2e/offline/swipe_back.offline.spec.js。
import { installDeepLink } from "../../src/js/deep_link_entry";
import { installHistoryBackGuard } from "../../src/js/history_back_guard";
import { resetSelfNavigation } from "../../src/js/self_navigation";

beforeEach(resetSelfNavigation);

const BASE = "https://example.github.io/pttchrome/";

// navigationApi=false ＝沒有 Navigation API、換 fragment 也不派發 popstate 的最簡假視窗：
// 補標記這件事不可以依賴那兩樣。
function setup({ navigationApi = true } = {}) {
  const on = {};
  const onNavigate = [];
  const w = {
    location: { href: BASE },
    stack: [{ url: BASE, state: null }],
    index: 0,
    pushes: 0,
    addEventListener: (type, fn) => (on[type] = on[type] || []).push(fn),
    removeEventListener() {},
    fire: (type, e) => (on[type] || []).slice().forEach((fn) => fn(e)),
  };
  if (navigationApi)
    w.navigation = {
      get canGoForward() {
        return w.index < w.stack.length - 1;
      },
      get currentEntry() {
        return { index: w.index };
      },
      addEventListener: (type, fn) => onNavigate.push(fn),
    };
  const navigate = (navigationType, hashChange, index) =>
    onNavigate.forEach((fn) => fn({ navigationType, hashChange, destination: { index } }));
  const traverse = (delta) => {
    const from = w.stack[w.index];
    if (!w.stack[w.index + delta]) return;
    navigate("traverse", false, w.index + delta);
    w.index += delta;
    const to = w.stack[w.index];
    w.location.href = to.url;
    w.fire("popstate", { state: to.state });
    if (from.url !== to.url) w.fire("hashchange", {});
  };
  w.history = {
    get state() {
      return w.stack[w.index].state;
    },
    pushState(state) {
      navigate("push", false, -1);
      w.pushes++;
      w.stack = w.stack.slice(0, w.index + 1).concat({ url: w.location.href, state });
      w.index++;
    },
    replaceState(state, title, url) {
      navigate("replace", false, w.index);
      w.stack[w.index] = { url: url == null ? w.location.href : url, state };
      w.location.href = w.stack[w.index].url;
    },
    forward: () => traverse(1),
    back: () => traverse(-1),
  };
  const timers = [];
  const flush = () => timers.splice(0).forEach((fn) => fn());
  const fragment = (hash, commit) => {
    const url = BASE + hash;
    const changed = url !== w.location.href;
    navigate(commit, changed, w.index);
    if (commit === "push") {
      w.stack = w.stack.slice(0, w.index + 1);
      w.index++;
    }
    w.stack[w.index] = { url, state: null };
    w.location.href = url;
    if (navigationApi) w.fire("popstate", { state: null });
    flush(); // 計時器可能排在 hashchange 前面
    if (changed) w.fire("hashchange", {});
  };
  const keys = [];
  const requests = [];
  const app = {
    connectState: 1,
    deepLinkController: { request: (t) => requests.push(t) },
    mouseGates: () => ({ backNav: 1 }),
    sendNavKeyAsUser: (k) => (keys.push(k), true),
    view: { flashListHint() {} },
  };
  installDeepLink(app, w);
  installHistoryBackGuard(app, w, { now: () => 1000, setTimeout: (fn) => timers.push(fn) });
  return {
    w,
    keys,
    requests,
    openFromOutside: (hash) => fragment(hash, "replace"),
    typeInAddressBar: (hash) => fragment(hash, "push"),
    back: () => (w.history.back(), flush()),
    touch: () => (w.fire("pointerdown", {}), flush()),
    onSentinel: () => !!(w.history.state && w.history.state.pttchromeBackGuard),
  };
}

describe.each([true, false])("Navigation API：%s", (navigationApi) => {
  test("REGRESSION：外面點連結 ⇒ 收下、不送 ←、網址清乾淨；之後每次返回都接得住，不多疊 history", () => {
    const t = setup({ navigationApi });
    t.touch();
    t.openFromOutside("#Stock/1gchySHu");
    expect(t.requests).toHaveLength(1);
    expect(t.keys).toEqual([]);
    expect(t.w.location.href).toBe(BASE);
    expect(t.onSentinel()).toBe(true);
    for (let i = 1; i <= 3; ++i) {
      t.back();
      expect(t.keys).toHaveLength(i);
      expect(t.onSentinel()).toBe(true);
    }
    expect(t.w.pushes).toBe(1);
    expect(t.w.stack).toHaveLength(2);
    expect(t.requests).toHaveLength(1);
  });

  test("連著點好幾個連結，每個都收下", () => {
    const t = setup({ navigationApi });
    t.touch();
    t.openFromOutside("#Stock/1gchySHu");
    t.openFromOutside("#Gossiping/1abcdefg");
    expect(t.requests.map((r) => r.aid)).toEqual(["1gchySHu", "1abcdefg"]);
    expect(t.w.stack).toHaveLength(2);
  });

  test("在網址列貼連結（多一筆 history）⇒ 下一次返回也算數，不會被無聲吞掉", () => {
    const t = setup({ navigationApi });
    t.touch();
    t.typeInAddressBar("#Stock/1gchySHu");
    expect(t.requests).toHaveLength(1);
    expect(t.keys).toEqual([]);
    t.back();
    expect(t.keys).toEqual(["ArrowLeft"]);
    expect(t.onSentinel()).toBe(true);
  });

  test("還沒碰過畫面（沒有 sentinel）⇒ 只收連結，不自己補標記", () => {
    const t = setup({ navigationApi });
    t.openFromOutside("#Stock/1gchySHu");
    expect(t.requests).toHaveLength(1);
    expect(t.onSentinel()).toBe(false);
  });
});

test("又點了正在讀的那一篇（網址沒變、沒有 hashchange）⇒ 不離開文章，標記照樣補回", () => {
  const t = setup();
  t.touch();
  t.w.history.replaceState(t.w.history.state, "", BASE + "#Stock/1gchySHu");
  t.openFromOutside("#Stock/1gchySHu");
  expect(t.keys).toEqual([]);
  expect(t.onSentinel()).toBe(true);
  t.back();
  expect(t.keys).toEqual(["ArrowLeft"]);
});
