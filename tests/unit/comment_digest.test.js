// 「整理留言」的控制器（src/js/comment_digest.js、docs/comment-digest.md），模型是注入的假 window.LanguageModel：
// 什麼時候出現、按了才推論、換文章／關框／再按一次會中止、同一篇記在記憶體、失敗一律「整理不出來」。
const prefOverride = vi.hoisted(() => ({}));
vi.mock("../../src/js/pref_storage", async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, readEffectivePrefs: () => ({ ...real.DEFAULT_PREFS, ...prefOverride }) };
});
import { DEFAULT_PREFS, NATIVE_SAFE_MODE_KEYS } from "../../src/js/pref_storage";
import { CommentDigest } from "../../src/js/comment_digest";
import { Event, setListenerErrorPolicy } from "../../src/js/event";
import { setupI18n } from "../../src/js/i18n";

const push = (type, user, content) => (type + " " + user + ": " + content).padEnd(67) + "09/01 12:00";
const article = (title, n = 6) => [
  "作者  alice (愛麗絲)                                         看板  Test",
  "標題  " + title,
  "時間  Mon Sep  1 12:00:00 2025",
  "─────────────────────────────────────",
  "內文",
  "※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 1.2.3.4 (臺灣)",
  ...Array.from({ length: n }, (_, i) => push("推", "user" + i, "留言" + i)),
];
const REPLY = '{"points":[{"text":"大家都說好","floors":[2,3]}]}';

// 假模型。reply：值或函式；signals 記每次 prompt 收到的 AbortSignal。
function installLM({ availability = "available", reply = REPLY, window: size, tokens = (t) => t.length } = {}) {
  const lm = { prompts: [], signals: [], destroyed: 0, created: 0, availability };
  const session = () => ({
    ...(size ? { contextWindow: size, contextUsage: 100, measureContextUsage: async (t) => tokens(t) } : {}),
    prompt: (text, opts) => {
      lm.prompts.push(text);
      lm.signals.push(opts.signal);
      lm.constraint = opts.responseConstraint;
      return typeof reply === "function" ? reply(text, opts) : Promise.resolve(reply);
    },
    clone: () => Promise.resolve(session()),
    destroy: () => void lm.destroyed++,
  });
  window.LanguageModel = {
    availability: () => Promise.resolve(lm.availability),
    create: () => {
      lm.created++;
      return Promise.resolve(session());
    },
  };
  return lm;
}

const flush = () => new Promise((r) => setTimeout(r, 0));

async function make({ lines = article("甲"), isolate = false, mobile = false } = {}) {
  const t = { lines, inArticle: true, hints: [], shown: [], listeners: {} };
  const core = {
    mobile,
    buf: {
      cols: 80,
      get pageLines() {
        return t.lines;
      },
      getRowText: (r, _a, _b, acc) => acc[r],
      addEventListener: (name, fn) => (t.listeners[name] = fn),
    },
    view: { _articleInstanceId: 1, blacklist: new Set(), flashListHint: (m) => t.hints.push(m) },
    easyReading: { _reverse: null, easyReadingReachedPageEnd: true },
    articleTools: { _inEasyArticle: () => t.inArticle },
    floorJump: { showRow: (row) => (t.shown.push(row), row !== 404) },
  };
  if (isolate) Event.mixin(core.buf, { isolate: true });
  t.core = core;
  t.digest = new CommentDigest(core);
  t.settle = isolate ? () => core.buf.dispatchEvent({ type: "screenSettled" }) : () => t.listeners.screenSettled();
  t.settle();
  await flush();
  return t;
}

beforeAll(() => setupI18n());
beforeEach(() => {
  vi.stubGlobal("window", {});
  Object.assign(prefOverride, { enableAi: true, enableCommentDigest: true });
});
afterEach(() => vi.unstubAllGlobals());

describe("什麼時候出現", () => {
  test("預設關；不送鍵 ⇒ 不在安全模式名單", () => {
    expect(DEFAULT_PREFS.enableCommentDigest).toBe(false);
    expect(NATIVE_SAFE_MODE_KEYS).not.toContain("enableCommentDigest");
  });

  test("兩個開關都開、模型就緒、好讀文章 ⇒ 出現；沒按之前一次都不推論", async () => {
    const lm = installLM();
    const t = await make();
    expect(t.digest.state).toMatchObject({ available: true, status: "idle" });
    expect(lm.created).toBe(0);
  });

  test.each(["enableAi", "enableCommentDigest"])("%s 關 ⇒ 不出現，連可不可用都不問", async (key) => {
    prefOverride[key] = false;
    installLM();
    const ask = vi.spyOn(window.LanguageModel, "availability");
    expect((await make()).digest.state.available).toBe(false);
    expect(ask).not.toHaveBeenCalled();
  });

  test.each(["unavailable", "downloadable", "downloading"])("模型 %s ⇒ 不出現、不下載", async (availability) => {
    const lm = installLM({ availability });
    expect((await make()).digest.state.available).toBe(false);
    expect(lm.created).toBe(0);
  });

  test("不是 Chrome（沒有 LanguageModel）、手機、不在好讀文章 ⇒ 不出現", async () => {
    expect((await make()).digest.state.available).toBe(false);
    installLM();
    expect((await make({ mobile: true })).digest.state.available).toBe(false);
    const t = await make();
    t.inArticle = false;
    t.settle();
    expect(t.digest.state.available).toBe(false);
  });

  test("模型讀到一半才下載好 ⇒ 進下一篇就出現", async () => {
    const lm = installLM({ availability: "downloading" });
    const t = await make();
    lm.availability = "available";
    t.core.view._articleInstanceId = 2;
    t.settle();
    await flush();
    expect(t.digest.state.available).toBe(true);
  });
});

describe("整理", () => {
  test("按了 ⇒ 進行中 → 完成；帶 JSON schema；最近一次的提示詞與原始回覆留著給 console 看", async () => {
    const lm = installLM();
    const t = await make();
    t.digest.start();
    expect(t.digest.state).toMatchObject({ status: "running", total: 6 });
    await flush();
    const row = (floor) => 5 + floor;
    expect(t.digest.state).toMatchObject({
      status: "done",
      total: 6,
      used: 6,
      complete: true,
      points: [{ text: "大家都說好", floors: [{ floor: 2, row: row(2) }, { floor: 3, row: row(3) }] }],
    });
    expect(lm.constraint.required).toEqual(["points"]);
    expect(lm.prompts[0]).toContain("[2] user1: 留言1");
    expect(t.digest.last).toMatchObject({ prompt: lm.prompts[0], raw: REPLY });
  });

  test("放不下 ⇒ 只送一部分，框裡老實寫幾則；沒送進去的樓號不認", async () => {
    let asked = null;
    installLM({
      window: 4000,
      reply: (text) => {
        asked = [...text.matchAll(/^\[(\d+)\]/gm)].map((m) => Number(m[1]));
        const missing = asked.findIndex((n, i) => n !== i + 1) + 1;
        return Promise.resolve(JSON.stringify({ points: [{ text: "點", floors: [missing, asked[0]] }] }));
      },
    });
    const t = await make({ lines: article("長", 300) });
    t.digest.start();
    await flush();
    expect(t.digest.state.status).toBe("done");
    expect(t.digest.state.total).toBe(300);
    expect(t.digest.state.used).toBe(asked.length);
    expect(asked.length).toBeLessThan(300);
    expect(t.digest.state.points[0].floors.map((f) => f.floor)).toEqual([asked[0]]);
  });

  test("黑名單的人不送進去", async () => {
    const lm = installLM();
    const t = await make();
    t.core.view.blacklist = new Set(["user1"]);
    t.digest.start();
    await flush();
    expect(lm.prompts[0]).not.toContain("user1");
    expect(t.digest.state.total).toBe(5);
  });

  test.each([
    ["亂回", () => Promise.resolve("我不知道")],
    ["樓號全是編的", () => Promise.resolve('{"points":[{"text":"x","floors":[999]}]}')],
    ["模型丟例外（例：不支援的語言）", () => Promise.reject(new Error("NotSupportedError"))],
  ])("%s ⇒ 整理不出來；沒有留著，再按會重試", async (_l, reply) => {
    const lm = installLM({ reply });
    const t = await make();
    t.digest.start();
    await flush();
    expect(t.digest.state).toMatchObject({ status: "failed", reason: "none", points: null });
    t.digest.start();
    await flush();
    expect(lm.prompts).toHaveLength(2);
  });

  test("沒有留言、文章還在倒著讀 ⇒ 說原因，不推論", async () => {
    const lm = installLM();
    const t = await make({ lines: article("空", 0) });
    t.digest.start();
    expect(t.digest.state).toMatchObject({ status: "failed", reason: "empty" });
    t.lines = article("甲");
    t.core.easyReading._reverse = {};
    t.digest.start();
    expect(t.digest.state).toMatchObject({ status: "failed", reason: "reading" });
    expect(lm.created).toBe(0);
  });
});

describe("中止與記著的結果", () => {
  // 永遠不回的模型：只有中止會結束它。
  const hang = (_text, { signal }) => new Promise((_r, reject) => signal.addEventListener("abort", () => reject(new Error("abort"))));

  test("關框 ⇒ 中止、模型放掉、晚到的結果不會把框打開", async () => {
    let finish = null;
    const lm = installLM({ reply: () => new Promise((r) => (finish = r)) });
    const t = await make();
    t.digest.start();
    await flush();
    t.digest.close();
    expect(lm.signals[0].aborted).toBe(true);
    finish(REPLY);
    await flush();
    expect(t.digest.state).toMatchObject({ status: "idle", points: null });
    expect(lm.destroyed).toBe(2); // base session＋這次的 clone
  });

  test("換一篇、離開文章 ⇒ 中止並收掉", async () => {
    const lm = installLM({ reply: hang });
    const t = await make();
    t.digest.start();
    await flush();
    t.core.view._articleInstanceId = 2;
    t.settle();
    expect(lm.signals[0].aborted).toBe(true);
    expect(t.digest.state).toMatchObject({ available: true, status: "idle" });

    t.digest.start();
    await flush();
    t.inArticle = false;
    t.settle();
    expect(lm.signals[1].aborted).toBe(true);
    expect(t.digest.state).toMatchObject({ available: false, status: "idle" });
  });

  test("進行中再按 ⇒ 前一次中止，只有最後一次算數", async () => {
    let n = 0;
    const lm = installLM({ reply: (text, opts) => (n++ ? Promise.resolve(REPLY) : hang(text, opts)) });
    const t = await make();
    t.digest.start();
    await flush();
    t.digest.start();
    await flush();
    expect(lm.signals.map((s) => s.aborted)).toEqual([true, false]);
    expect(t.digest.state.status).toBe("done");
  });

  test("同一篇再打開 ⇒ 直接給上次的；多了留言、按「再整理一次」⇒ 重跑", async () => {
    const lm = installLM();
    const t = await make();
    const press = async (again) => {
      t.digest.start(again);
      await flush();
      return lm.prompts.length;
    };
    expect(await press()).toBe(1);
    t.core.view._articleInstanceId = 2; // 離開再進來：累積頁重建
    t.settle();
    expect(await press()).toBe(1);
    expect(t.digest.state.status).toBe("done");
    expect(await press(true)).toBe(2);
    t.lines = article("甲", 7);
    expect(await press()).toBe(3);
    t.lines = article("乙", 7);
    expect(await press()).toBe(4);
  });

  test("沒讀完就整理過，讀完剛好沒有更多留言 ⇒ 給上次的，但不再說「還沒讀完」", async () => {
    const lm = installLM();
    const t = await make();
    t.core.easyReading.easyReadingReachedPageEnd = false;
    t.digest.start();
    await flush();
    expect(t.digest.state).toMatchObject({ status: "done", complete: false });
    t.digest.close();
    t.core.easyReading.easyReadingReachedPageEnd = true;
    t.digest.start();
    expect(t.digest.state).toMatchObject({ status: "done", complete: true });
    expect(lm.prompts).toHaveLength(1);
  });

  test("關掉設定 ⇒ 下一次畫面靜止就收掉", async () => {
    installLM();
    const t = await make();
    t.digest.start();
    await flush();
    prefOverride.enableCommentDigest = false;
    t.settle();
    expect(t.digest.state).toMatchObject({ available: false, status: "idle" });
  });
});

test("點樓號 ⇒ 跳到那一列；那一列沒畫出來 ⇒ 說一聲", async () => {
  installLM();
  const t = await make();
  expect(t.digest.jumpTo(8)).toBe(true);
  expect(t.digest.jumpTo(404)).toBe(false);
  expect(t.shown).toEqual([8, 404]);
  expect(t.hints).toHaveLength(1);
});

test("故障停用：settle 出錯 ⇒ 收掉、問到一半的可用性回來也不會再出現", async () => {
  const prev = setListenerErrorPolicy({ strict: false, onError: () => {} });
  try {
    installLM();
    const t = await make({ isolate: true });
    expect(t.digest.state.available).toBe(true);
    t.core.articleTools._inEasyArticle = () => {
      throw new Error("boom");
    };
    t.settle();
    expect(t.digest.state.available).toBe(false);
    t.core.articleTools._inEasyArticle = () => true;
    t.settle();
    await flush();
    expect(t.digest.state.available).toBe(false);
  } finally {
    setListenerErrorPolicy(prev);
  }
});
