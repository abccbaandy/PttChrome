// real-input: tests/e2e/offline/mobile_refresh.offline.spec.js、mobile_next_article.offline.spec.js
//   （真觸控的單指手勢；「放開了卻還留在 touches 裡」的手指，瀏覽器自動化做不出來，只能在這裡手捏）
// 下拉重整與往上拉開下一篇的共用起手判斷（src/js/single_touch.js）。
import { installPullRefresh, PULL_THRESHOLD_PX, PULL_RESISTANCE } from "../../src/js/pull_refresh";
import { installPullNextArticle } from "../../src/js/pull_next_article";
import { GHOST_STILL_MS } from "../../src/js/single_touch";

const ARM = PULL_THRESHOLD_PX / PULL_RESISTANCE + 20;

let clock;
beforeEach(() => {
  clock = 10000;
  vi.stubGlobal("window", {});
  vi.spyOn(performance, "now").mockImplementation(() => clock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const scroller = { scrollTop: 0, clientHeight: 700, scrollHeight: 700 };
const makeTarget = () => {
  const own = {};
  return {
    isConnected: true,
    closest: (sel) => (sel === ".main" ? scroller : null),
    addEventListener: (type, fn) => (own[type] = fn),
    removeEventListener: (type) => delete own[type],
    own,
  };
};

// 按著的手指由 fingers 管；lose(id)＝手指離開了，但頁面收不到 touchend、touches 裡還留著它。
function makeStage(install) {
  const handlers = {};
  const node = () => ({
    style: {},
    classList: { add() {}, remove() {}, toggle() {} },
    setAttribute() {},
  });
  const doc = {
    body: { appendChild() {} },
    createElement: node,
    getElementById: () => null,
    addEventListener: (type, fn) => (handlers[type] = fn),
    removeEventListener() {},
  };
  const fired = [];
  const core = {
    mobile: true,
    screenRefresh: { target: () => "article", refresh: () => fired.push("refresh") },
    nextArticle: {
      state: { visible: true, entry: {}, pending: false },
      setPull() {},
      open: () => fired.push("next"),
    },
  };
  install(core, doc);
  const fingers = new Map();
  const touchOf = (id) => ({ identifier: id, ...fingers.get(id) });
  const send = (type, id, changed = touchOf(id)) => {
    const target = changed.target;
    const e = { type, target, touches: [...fingers.keys()].map(touchOf), changedTouches: [changed] };
    // 脫離文件的節點：事件只送到它自己身上。
    if (target.isConnected) handlers[type](e);
    else if (target.own[type]) target.own[type](e);
  };
  return {
    fired,
    down(id, x, y, target = makeTarget()) {
      fingers.set(id, { clientX: x, clientY: y, target });
      send("touchstart", id);
      return target;
    },
    move(id, x, y) {
      Object.assign(fingers.get(id), { clientX: x, clientY: y });
      send("touchmove", id);
    },
    up(id) {
      const changed = touchOf(id);
      fingers.delete(id);
      send("touchend", id, changed);
    },
  };
}

// dir：手勢的方向（下拉重整往下、開下一篇往上）。
describe.each([
  ["下拉重整", installPullRefresh, 1, "refresh"],
  ["往上拉開下一篇", installPullNextArticle, -1, "next"],
])("%s", (_name, install, dir, result) => {
  const drag = (s, id, { from = 400, dist = ARM } = {}) => {
    s.down(id, 200, from);
    for (let i = 1; i <= 4; ++i) s.move(id, 200, from + (dir * dist * i) / 4);
  };
  const pull = (s, id, opts) => {
    drag(s, id, opts);
    s.up(id);
  };

  test("沒有幽靈：單指拉過門檻、放手就觸發", () => {
    const s = makeStage(install);
    pull(s, 0);
    expect(s.fired).toEqual([result]);
  });

  test("REGRESSION：有一根放開了卻還留在 touches 裡 ⇒ 之後第一次拉就觸發，而且每次都會", () => {
    const s = makeStage(install);
    s.down(0, 60, 500); // 它的 touchend 從來沒有來
    clock += GHOST_STILL_MS;
    pull(s, 1);
    expect(s.fired).toEqual([result]);
    clock += 50;
    pull(s, 1);
    expect(s.fired).toEqual([result, result]);
  });

  test("留下來的那根碰到的節點已被換掉 ⇒ 不必等，馬上就認得出來", () => {
    const s = makeStage(install);
    s.down(0, 60, 500).isConnected = false;
    clock += 10;
    pull(s, 1);
    expect(s.fired).toEqual([result]);
  });

  test("剛卡住就拉（分不出是不是第二根手指）⇒ 頂多失敗一次", () => {
    const s = makeStage(install);
    s.down(0, 60, 500);
    clock += 10;
    pull(s, 1);
    expect(s.fired).toEqual([]);
    clock += 10;
    pull(s, 1);
    expect(s.fired).toEqual([result]);
  });

  test("真的兩指 ⇒ 不起手", () => {
    const s = makeStage(install);
    s.down(0, 200, 400);
    clock += 80;
    s.down(1, 220, 420);
    s.move(1, 220, 420 + dir * ARM);
    s.move(0, 200, 400 + dir * ARM);
    s.up(1);
    s.up(0);
    expect(s.fired).toEqual([]);
  });

  test("單指拉到一半又放上第二根 ⇒ 取消", () => {
    const s = makeStage(install);
    drag(s, 0);
    s.down(1, 220, 420);
    s.up(1);
    s.up(0);
    expect(s.fired).toEqual([]);
  });

  test("被當成幽靈的那根動了 ⇒ 它是真的手指，放棄這次手勢", () => {
    const s = makeStage(install);
    s.down(0, 200, 400);
    clock += GHOST_STILL_MS;
    drag(s, 1);
    s.move(0, 200, 380);
    s.up(1);
    expect(s.fired).toEqual([]);
  });

  test("位移只看起手的那一根：幽靈排在 touches 前面、離得很遠也不影響", () => {
    const s = makeStage(install);
    s.down(0, 5, 400 + dir * 500);
    clock += GHOST_STILL_MS;
    pull(s, 1, { dist: 40 }); // 沒過門檻
    expect(s.fired).toEqual([]);
    pull(s, 1);
    expect(s.fired).toEqual([result]);
  });

  test("放開的是另一根 ⇒ 不觸發；起手那根放開才算", () => {
    const s = makeStage(install);
    s.down(0, 60, 500);
    clock += GHOST_STILL_MS;
    drag(s, 1);
    s.up(0);
    expect(s.fired).toEqual([]);
    s.up(1);
    expect(s.fired).toEqual([result]);
  });

  test("拉到一半手指底下的節點被重畫換掉 ⇒ 放手照樣算", () => {
    const s = makeStage(install);
    const target = s.down(0, 200, 400);
    s.move(0, 200, 400 + (dir * ARM) / 2);
    target.isConnected = false;
    s.move(0, 200, 400 + dir * ARM);
    s.up(0);
    expect(s.fired).toEqual([result]);
  });
});
