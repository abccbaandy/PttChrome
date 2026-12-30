// 新推文標記（src/js/new_comments.js、docs/new-comments.md）：推文的數法＝樓層的數法、讀完才記、
// 重開時找出第一則新推文那一列；標註層把它標在那一列（或它所在的合併塊）上。
const prefOverride = vi.hoisted(() => ({}));
vi.mock("../../src/js/pref_storage", async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, readEffectivePrefs: () => ({ ...real.readEffectivePrefs(), ...prefOverride }) };
});
import { DEFAULT_PREFS, NATIVE_SAFE_MODE_KEYS } from "../../src/js/pref_storage";
import {
  CommentScanner,
  NewComments,
  articleKey,
  loadSeen,
  saveSeen,
  NEW_COMMENTS_KEY,
} from "../../src/js/new_comments";
import { applyNewCommentsMark } from "../../src/js/screen_annotations";
import { annotationsKey } from "../../src/js/screen_annotate_cache";
import { Event, setListenerErrorPolicy } from "../../src/js/event";

function memStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    raw: m,
  };
}

// 推文列：「推 id: 內容 … 日期」（comment_parse.parseComment 的形狀）。
const push = (id, text, type = "推") => (type + " " + id + ": " + text).padEnd(67) + " 10/20 12:00";
const ARTICLE = [
  "作者  alice (Alice) 看板 Test",
  "標題  [閒聊] 測試",
  "時間  Mon Oct 20 12:00:00 2026",
  "",
  "內文",
  push("fake", "內文裡的假推文"),
  "--",
  "※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 1.2.3.4",
  "※ 文章網址: https://www.ptt.cc/bbs/Test/M.1700000000.A.ABC.html",
];
const withComments = (n) => ARTICLE.concat(Array.from({ length: n }, (_, i) => push("u" + i, "第 " + (i + 1) + " 則")));

describe("CommentScanner：與樓層同一個數法", () => {
  test("只算 meta 列之後的推文；第 k 則在哪一列", () => {
    const s = new CommentScanner();
    withComments(3).forEach((t) => s.feed(t));
    expect(s.count).toBe(3);
    // 上次看到 1 則 ⇒ 第 2 則（ARTICLE 之後第 2 列）
    expect(s.rowAfter(1)).toBe(ARTICLE.length + 1);
    expect(s.rowAfter(0)).toBe(ARTICLE.length);
    expect(s.rowAfter(3)).toBeNull();
    expect(s.rowAfter(null)).toBeNull();
  });
  test("內文貼了別篇的結尾（它的發信站＋推文）⇒ 只算本篇 meta 列之後的推文，推噓分也重算", () => {
    const pasted = [
      "作者  alice (Alice) 看板 Test",
      "標題  [閒聊] 轉貼",
      "",
      "※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 9.9.9.9",
      push("old1", "貼來的推文"),
      push("old2", "貼來的噓文", "噓"),
      "我的心得",
      "--",
      "※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 1.2.3.4",
      "※ 文章網址: https://www.ptt.cc/bbs/Test/M.1700000000.A.ABC.html",
    ];
    const s = new CommentScanner();
    pasted.concat([push("u1", "本篇第一則"), push("u2", "第二則")]).forEach((t) => s.feed(t));
    expect(s.count).toBe(2);
    expect(s.rowAfter(0)).toBe(pasted.length);
    expect(s.score).toBe(2);
  });
  test("沒有 meta 列（數不準）⇒ 0 則，不標", () => {
    const s = new CommentScanner();
    [push("a", "x"), push("b", "y")].forEach((t) => s.feed(t));
    expect(s.count).toBe(0);
    expect(s.rowAfter(0)).toBeNull();
  });
});

describe("紀錄（localStorage，只在這個瀏覽器）", () => {
  test("存讀；看板不分大小寫", () => {
    const st = memStorage();
    expect(articleKey("Test", "1abcDEFG")).toBe("test/1abcDEFG");
    expect(articleKey(null, "x")).toBeNull();
    saveSeen(st, "test/a", 5, 1);
    expect(loadSeen(st, "test/a")).toBe(5);
    expect(loadSeen(st, "test/b")).toBeNull();
  });
  test("超過上限丟最久的", () => {
    const st = memStorage();
    saveSeen(st, "a", 1, 10, 2);
    saveSeen(st, "b", 1, 20, 2);
    saveSeen(st, "c", 1, 30, 2);
    expect(Object.keys(JSON.parse(st.getItem(NEW_COMMENTS_KEY)))).toEqual(["b", "c"]);
  });
  test("壞掉的資料 ⇒ 當作沒有", () => {
    const st = memStorage();
    st.setItem(NEW_COMMENTS_KEY, "{not json");
    expect(loadSeen(st, "a")).toBeNull();
  });
});

test("預設開；一個 byte 都不送 ⇒ 不在安全模式名單內", () => {
  expect(DEFAULT_PREFS.markNewComments).toBe(true);
  expect(NATIVE_SAFE_MODE_KEYS).not.toContain("markNewComments");
});

// ── 控制器：假 App ─────────────────────────────────────────────────────────
function makeCore(storage) {
  let settled = null;
  const easyReading = { _enabled: true, _functionMode: false, _reverse: null, easyReadingReachedPageEnd: false };
  const core = {
    easyReading,
    buf: {
      cols: 80,
      pageState: 3,
      pageLines: [],
      getRowText: (r, s, e, lines) => lines[r],
      addEventListener: (name, fn) => name === "screenSettled" && (settled = fn),
    },
    view: { _articleBoard: "Test" },
    aidNavigation: {
      findLocalPostAid() {
        return core.buf.pageLines.some((t) => t.includes("文章網址")) ? { aid: "1ABCDEFG" } : null;
      },
    },
  };
  const nc = new NewComments(core, storage);
  const show = (lines, atEnd) => {
    core.buf.pageLines = lines;
    easyReading.easyReadingReachedPageEnd = !!atEnd;
    const row = nc.rowFor(lines);
    settled();
    return row;
  };
  return { core, nc, show, easyReading };
}

describe("NewComments：讀完才記，重開時標第一則新推文", () => {
  test("第一次讀：不標；讀到文末記下推文數", () => {
    const st = memStorage();
    const { show } = makeCore(st);
    expect(show(withComments(2), false)).toBeNull();
    expect(loadSeen(st, "test/1ABCDEFG")).toBeNull();
    expect(show(withComments(3), true)).toBeNull();
    expect(loadSeen(st, "test/1ABCDEFG")).toBe(3);
  });
  test("重開：多了兩則 ⇒ 第 4 則那一列；讀完更新紀錄，但這一次的標線不動", () => {
    const st = memStorage();
    saveSeen(st, "test/1ABCDEFG", 3, 1);
    const { show } = makeCore(st);
    expect(show(withComments(5), true)).toBe(ARTICLE.length + 3);
    expect(loadSeen(st, "test/1ABCDEFG")).toBe(5);
    expect(show(withComments(5), true)).toBe(ARTICLE.length + 3);
  });
  // 剛發的文章第一次點進來幾乎都是這樣；不記的話，之後多的推文永遠標不出來。
  test("讀完時一則都沒有 ⇒ 記 0，之後的第一則就是新的", () => {
    const st = memStorage();
    const tail = ["※ 編輯: alice (1.2.3.4 臺灣), 10/20/2026 12:01:00", ""];
    expect(makeCore(st).show(ARTICLE.concat(tail), true)).toBeNull();
    expect(loadSeen(st, "test/1ABCDEFG")).toBe(0);
    expect(makeCore(st).show(withComments(2), true)).toBe(ARTICLE.length);
  });
  test("一則都沒數到、但網址列後面有認不得的字 ⇒ 不記；數到過的也不會被 0 蓋掉", () => {
    const st = memStorage();
    makeCore(st).show(ARTICLE.concat("│ 別種格式的留言"), true);
    expect(loadSeen(st, "test/1ABCDEFG")).toBeNull();
    saveSeen(st, "test/1ABCDEFG", 3, 1);
    makeCore(st).show(ARTICLE, true);
    expect(loadSeen(st, "test/1ABCDEFG")).toBe(3);
  });
  test("沒有新推文 ⇒ 不標", () => {
    const st = memStorage();
    saveSeen(st, "test/1ABCDEFG", 3, 1);
    expect(makeCore(st).show(withComments(3), true)).toBeNull();
  });
  test("換文章（首列變了）⇒ 重來，用新的那篇的紀錄", () => {
    const st = memStorage();
    saveSeen(st, "test/1ABCDEFG", 1, 1);
    const { show, core } = makeCore(st);
    expect(show(withComments(2), true)).toBe(ARTICLE.length + 1);
    const other = withComments(2).map((t, i) => (i === 0 ? "作者  bob (Bob) 看板 Test" : t));
    core.aidNavigation.findLocalPostAid = () => ({ aid: "1ZZZZZZZ" });
    expect(show(other, false)).toBeNull();
  });
  // 同作者、同看板的兩篇：首列（「作者 … 看板 …」）一字不差，上一篇只有一頁、下一篇的第一頁又比較長 ⇒
  // 首列與長度兩個訊號都認不出換了文章。換文章的權威訊號是 term_view 的 _articleInstanceId。
  // 症狀：下一篇的推文數記到上一篇的紀錄（storage 被寫壞），下一篇用上一篇的「看過幾則」標新推文。
  test("同作者同看板、下一篇較長（首列相同）⇒ 換文章仍要重來，各記各的", () => {
    const st = memStorage();
    const { show, core } = makeCore(st);
    core.view._articleInstanceId = 1;
    expect(show(withComments(1), true)).toBeNull();
    expect(loadSeen(st, "test/1ABCDEFG")).toBe(1);
    core.view._articleInstanceId = 2;
    core.aidNavigation.findLocalPostAid = () => ({ aid: "1ZZZZZZZ" });
    const next = withComments(4).map((t, i) => (i === ARTICLE.length ? push("xyz", "另一篇的推文") : t));
    expect(show(next, true)).toBeNull();
    expect(loadSeen(st, "test/1ABCDEFG")).toBe(1);
    expect(loadSeen(st, "test/1ZZZZZZZ")).toBe(4);
  });
  test("反向讀取中 ⇒ 不標、不記；接合後從頭重掃", () => {
    const st = memStorage();
    saveSeen(st, "test/1ABCDEFG", 1, 1);
    const { show, easyReading } = makeCore(st);
    easyReading._reverse = {};
    expect(show(withComments(3), true)).toBeNull();
    expect(loadSeen(st, "test/1ABCDEFG")).toBe(1);
    easyReading._reverse = null;
    expect(show(withComments(3), true)).toBe(ARTICLE.length + 1);
  });
  test("切原生（functionMode）時不記", () => {
    const st = memStorage();
    const { show, easyReading } = makeCore(st);
    easyReading._functionMode = true;
    show(withComments(3), true);
    expect(loadSeen(st, "test/1ABCDEFG")).toBeNull();
  });
  test("pref 關 ⇒ 不標也不記（列表 +N 也關著時；那邊開著就照記，見 list_new_push.test.js）", () => {
    const st = memStorage();
    saveSeen(st, "test/1ABCDEFG", 1, 1);
    prefOverride.markNewComments = false;
    prefOverride.listNewPushCount = false;
    try {
      expect(makeCore(st).show(withComments(3), true)).toBeNull();
      expect(loadSeen(st, "test/1ABCDEFG")).toBe(1);
    } finally {
      delete prefOverride.markNewComments;
      delete prefOverride.listNewPushCount;
    }
  });
});

describe("applyNewCommentsMark：標在哪一列", () => {
  test("就是那一列；不動其他列的物件", () => {
    const a = { userid: "a" };
    const b = { userid: "b" };
    const result = [a, b];
    applyNewCommentsMark(result, { newCommentsRow: 1 });
    expect(result[0]).toBe(a);
    expect(result[1]).toEqual({ userid: "b", newCommentsStart: true });
    expect(b.newCommentsStart).toBeUndefined();
    expect(result.newCommentsRow).toBe(1);
  });
  test("被合併進同作者推文塊 ⇒ 標在塊的第一列", () => {
    const result = [{ userid: "a" }, { userid: "a", mergedIntoComment: 0 }];
    applyNewCommentsMark(result, { newCommentsRow: 1 });
    expect(result[0].newCommentsStart).toBe(true);
    expect(result.newCommentsRow).toBe(0);
  });
  test("黑名單藏起來的推文看不到線 ⇒ 往後找第一則看得到的", () => {
    const result = [{ userid: "x", hidden: true }, { userid: "b" }];
    applyNewCommentsMark(result, { newCommentsRow: 0 });
    expect(result[1].newCommentsStart).toBe(true);
  });
  test("沒有／超出範圍 ⇒ 什麼都不做", () => {
    const result = [{ userid: "a" }];
    applyNewCommentsMark(result, { newCommentsRow: null });
    applyNewCommentsMark(result, { newCommentsRow: 5 });
    expect(result[0].newCommentsStart).toBeUndefined();
    expect(result.newCommentsRow).toBeUndefined();
  });
});

test("annotationsKey：newCommentsRow 變了 ⇒ 快取鍵變（那一幀全量重算）", () => {
  const k = (row) => annotationsKey({ enhance: { pageState: 3, easyReading: true, newCommentsRow: row } });
  expect(k(null)).not.toEqual(k(12));
  expect(k(12)).toEqual(k(12));
});

// 故障停用（docs/feature-isolation.md；架構 review A6）：沒登記時 settle 出錯每幀再炸，渲染時問的
// rowFor／listBadge 照樣標，點徽章的跳轉還掛著。
describe("NewComments：故障停用", () => {
  test("settle 出錯 ⇒ 不標、不記、列表 +N 收掉、點徽章不再跳；新連線恢復", () => {
    const prev = setListenerErrorPolicy({ strict: false, onError: () => {} });
    try {
      const st = memStorage();
      // 帶作者／主題的紀錄，列表才認得出是哪一篇（listBadge）。
      saveSeen(st, "test/1ABCDEFG", 1, 1, null, { score: 0, author: "alice", subject: "測試" });
      const easyReading = { _enabled: true, _functionMode: false, _reverse: null, easyReadingReachedPageEnd: true };
      const core = {
        easyReading,
        buf: { cols: 80, pageState: 3, pageLines: withComments(3), getRowText: (r, s0, e, lines) => lines[r] },
        view: { _articleBoard: "Test", _articleInstanceId: 1 },
        aidNavigation: { findLocalPostAid: () => ({ aid: "1ABCDEFG" }) },
      };
      Event.mixin(core.buf, { isolate: true });
      const nc = new NewComments(core, st);
      const settle = () => core.buf.dispatchEvent({ type: "screenSettled" });
      expect(nc.rowFor(core.buf.pageLines)).toBe(ARTICLE.length + 1);
      expect(nc.listBadge("Test")).not.toBeNull();
      nc.armJumpOnOpen();

      const find = core.aidNavigation.findLocalPostAid;
      core.view._articleInstanceId = 2;
      core.aidNavigation.findLocalPostAid = () => {
        throw new Error("boom");
      };
      settle();
      expect(core.buf.isListenerDisabled(nc._onSettle)).toBe(true);
      expect(nc._jump).toBeNull();

      core.aidNavigation.findLocalPostAid = find;
      expect(nc.rowFor(core.buf.pageLines)).toBeNull();
      expect(nc.listBadge("Test")).toBeNull();
      nc.armJumpOnOpen();
      expect(nc._jump).toBeNull();
      core.buf.pageLines = withComments(5);
      settle();
      expect(loadSeen(st, "test/1ABCDEFG")).toBe(1);

      core.buf.enableAllListeners();
      settle();
      expect(loadSeen(st, "test/1ABCDEFG")).toBe(5);
      expect(nc.rowFor(core.buf.pageLines)).toBe(ARTICLE.length + 1);
    } finally {
      setListenerErrorPolicy(prev);
    }
  });
});

// issue 578 第 3 批：新留言系統（CONFIG_NEST）的留言自帶樓號（comment_parse.parseModernCommentHeader）。
// 單純易讀主題：標頭列「id: 內容 … MM/DD HH:MM #N」、續行「→ 」＋空白縮到內容欄。
const modern = (id, text, seq) => (id + ": " + text).padEnd(66) + " 12/20 12:00 #" + seq;
const cont = (text) => "→ " + "".padEnd(6) + text;
const withModern = (n) =>
  ARTICLE.concat(...Array.from({ length: n }, (_, i) => [modern("u" + i, "第 " + (i + 1) + " 樓", i + 1), cont("續行")]));

describe("CommentScanner：新留言系統（issue 578）", () => {
  test("數法＝看過的最大樓號，第 k 樓＝它的標頭列（續行不算）", () => {
    const s = new CommentScanner();
    withModern(3).forEach((t) => s.feed(t));
    expect(s.modern).toBe(true);
    expect(s.count).toBe(3);
    expect(s.rowAfter(1)).toBe(ARTICLE.length + 2);
    expect(s.rowAfter(3)).toBeNull();
  });
  test("某樓的標頭列沒認出來（樓號被擠掉）⇒ 往後找第一個看得到的", () => {
    const s = new CommentScanner();
    const rows = withModern(3);
    rows[ARTICLE.length + 2] = "u1: 很長很長的留言".padEnd(80, "長"); // 第 2 樓沒有樓號
    rows.forEach((t) => s.feed(t));
    expect(s.rowAfter(1)).toBe(ARTICLE.length + 4);
  });
  test("meta 列之前（內文裡）的長相不算", () => {
    const s = new CommentScanner();
    [modern("a", "x", 1), modern("b", "y", 2)].forEach((t) => s.feed(t));
    expect(s.count).toBe(0);
    expect(s.modern).toBe(false);
  });
});

// 留言內容貼了「※ 文章網址: 」（分享別篇的結尾）：不是這篇文末的 meta 列，樓數不可以歸零。
describe("CommentScanner：新留言的內容裡有「※ 文章網址: 」", () => {
  const scan = (rows, op) => {
    const s = new CommentScanner(op);
    ARTICLE.concat(rows).forEach((t) => s.feed(t));
    return s;
  };
  const URL_TEXT = "※ 文章網址: https://www.ptt.cc/a";

  test("標頭列：最後一則、中間一則都照數", () => {
    const last = scan([modern("aa", "x", 1), modern("bb", "y", 2), modern("cc", URL_TEXT, 3)]);
    expect(last.count).toBe(3);
    expect(last.rowAfter(2)).toBe(ARTICLE.length + 2);
    const mid = scan([modern("aa", "x", 1), modern("bb", URL_TEXT, 2), modern("cc", "z", 3)]);
    expect(mid.count).toBe(3);
    expect(mid.rowAfter(1)).toBe(ARTICLE.length + 1);
  });

  test("續行（字首「bb: 」或「→ 」＋縮排）照數", () => {
    for (const row of ["bb: " + URL_TEXT, cont(URL_TEXT)]) {
      const s = scan([modern("aa", "x", 1), modern("bb", "y", 2), row]);
      expect(s.count, row).toBe(2);
      expect(s.rowAfter(1), row).toBe(ARTICLE.length + 1);
    }
  });

  test("經典醒目的原PO 標頭列沒有 id，「※ 文章網址: 」就在列首：認得出是標頭就照數", () => {
    // 整列 80 格；「※文章網址」五個全形字各佔 2 格。
    const bare = URL_TEXT.padEnd(80 - 5 - " 12/20 12:00 #2".length) + " 12/20 12:00 #2";
    const s = scan([modern("aa", "x", 1), bare], "op1");
    expect(s.count).toBe(2);
    expect(s.rowAfter(1)).toBe(ARTICLE.length + 1);
  });

  test("對照：真正的文末 meta 列（列首）照舊歸零（內文貼了別篇的結尾與留言）", () => {
    const s = scan([modern("aa", "別篇的", 1), "※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 1.1.1.1", modern("bb", "這篇的", 1)]);
    expect(s.count).toBe(1);
    expect(s.rowAfter(0)).toBe(ARTICLE.length + 2);
  });
});

describe("NewComments：新留言系統的文章（issue 578）", () => {
  test("讀完只記樓數（不帶身分與推噓分 ⇒ 列表 +N 不拿它比）；重開時標第一則新留言的標頭列", () => {
    const st = memStorage();
    const { show } = makeCore(st);
    show(withModern(2), true);
    expect(loadSeen(st, "test/1ABCDEFG")).toBe(2);
    expect(JSON.parse(st.raw.get(NEW_COMMENTS_KEY))["test/1ABCDEFG"]).toHaveLength(2);
    const again = makeCore(st);
    expect(again.show(withModern(4), true)).toBe(ARTICLE.length + 4);
  });
});
