// @unit-env browser
// 讀過的文章的儲存層（src/js/read_articles_store.js），真 IndexedDB。
import { ReadArticlesStore, readAt } from "../../src/js/read_articles_store";

const stores = [];
const make = (opts) => {
  const s = new ReadArticlesStore({ name: "read-articles-test-" + Date.now() + "-" + stores.length, ...opts });
  stores.push(s);
  return s;
};
afterEach(() => {
  while (stores.length) {
    const s = stores.pop();
    s.close();
    if (s._idb) indexedDB.deleteDatabase(s._name);
  }
});
const rec = (aid, at, text = "內文 " + aid, extra) => ({
  key: "test/" + aid, board: "Test", aid, title: "標題" + aid, at, text, lines: text.split("\n").length, ...extra,
});
const aids = async (s, terms, limit = 10, stale) => (await s.search(terms, limit, stale)).map((h) => h.aid);

test("記、搜（新讀的在前、湊滿就停）、清空", async () => {
  const s = make();
  for (const [aid, at] of [["1a", 1], ["1c", 3], ["1b", 2]]) expect(await s.put(rec(aid, at))).toBe(true);
  expect(await aids(s, ["內文"])).toEqual(["1c", "1b", "1a"]);
  expect(await aids(s, ["內文"], 2)).toEqual(["1c", "1b"]);
  expect(await aids(s, ["內文", "1b"])).toEqual(["1b"]);
  expect(await aids(s, [])).toEqual([]);
  expect(await aids(s, ["內文"], 10, () => true)).toEqual([]);
  expect(await s.count()).toBe(3);
  expect(await s.clear()).toBe(true);
  expect(await s.count()).toBe(0);
});

test("滿了丟最舊的；同一篇再讀一次不佔名額、排到最前面", async () => {
  const s = make({ limit: 3 });
  for (let i = 1; i <= 3; ++i) await s.put(rec("1" + i, i));
  await s.put(rec("11", 10));
  await s.put(rec("14", 11));
  expect(await aids(s, ["內文"])).toEqual(["14", "11", "13"]);
});

test("這次只讀到一半 ⇒ 內文留上次那份，時間更新；沒有標題就沿用舊的", async () => {
  const s = make();
  await s.put(rec("1a", 1, "一\n二\n結尾"));
  await s.put(rec("1a", 9, "一", { title: "" }));
  expect(await s.search(["結尾"], 5)).toMatchObject([{ at: 9, title: "標題1a" }]);
  await s.put(rec("1a", 10, "一\n二\n改過\n推文"));
  expect(await aids(s, ["結尾"])).toEqual([]);
  expect(await aids(s, ["推文"])).toEqual(["1a"]);
});

test("全部的摘要：新讀的在前、不含內文；整筆拿得到、沒有就 null", async () => {
  const s = make();
  await s.put(rec("1a", 1));
  await s.put(rec("1b", 2));
  expect(await s.list()).toEqual([
    { key: "test/1b", board: "Test", aid: "1b", title: "標題1b", at: 2 },
    { key: "test/1a", board: "Test", aid: "1a", title: "標題1a", at: 1 },
  ]);
  expect((await s.list(1)).map((e) => e.aid)).toEqual(["1b"]);
  expect((await s.get("test/1a")).text).toBe("內文 1a");
  expect(await s.get("test/9z")).toBeNull();
  const none = make({ indexedDB: null });
  expect(await none.list()).toEqual([]);
  expect(await none.get("test/1a")).toBeNull();
});

test("IndexedDB 不能用 ⇒ 不丟例外，記不進去、搜不到", async () => {
  const broken = { open: () => { throw new DOMException("denied", "SecurityError"); } };
  for (const indexedDB of [null, broken]) {
    const s = make({ indexedDB });
    expect(await s.put(rec("1a", 1))).toBe(false);
    expect(await s.search(["內文"], 5)).toEqual([]);
    expect(await s.count()).toBe(0);
    expect(await s.clear()).toBe(false);
    s._idb = null;
  }
});

test("沒空間 ⇒ 先丟舊的再試一次", async () => {
  const s = make();
  await s.put(rec("1a", 1));
  const real = s._put.bind(s);
  let failed = false;
  s._put = (r) => {
    if (failed) return real(r);
    failed = true;
    return Promise.reject(new DOMException("full", "QuotaExceededError"));
  };
  expect(await s.put(rec("1b", 2))).toBe(true);
  expect(await aids(s, ["內文"])).toEqual(["1b"]);
});

describe("各帳號分開", () => {
  const as = (account, legacy) => (r) => readAt(r, account, legacy);
  const found = async (s, account, legacy) => (await s.search(["內文"], 10, null, as(account, legacy))).map((h) => [h.aid, h.at]);

  test("只找得到、只列得出自己讀過的，時間也是自己的；內文只存一份", async () => {
    const s = make();
    await s.put(rec("1a", 1, undefined, { owner: "amy" }));
    await s.put(rec("1b", 2, undefined, { owner: "bob" }));
    await s.put(rec("1a", 3, undefined, { owner: "constructor" }));
    expect(await found(s, "amy")).toEqual([["1a", 1]]);
    expect(await found(s, "bob")).toEqual([["1b", 2]]);
    expect(await found(s, "constructor")).toEqual([["1a", 3]]);
    expect(await found(s, "toString")).toEqual([]);
    expect(await found(s, "")).toEqual([["1a", 3], ["1b", 2]]); // 不知道是誰 ⇒ 不篩
    expect((await s.list(5, as("bob"))).map((e) => [e.aid, e.at])).toEqual([["1b", 2]]);
    expect(await s.count()).toBe(2);
  });

  test("以前存的算第一個登入的帳號的；別人再讀同一篇，原本那個人的還在", async () => {
    const s = make();
    await s.put(rec("1a", 1));
    expect(await found(s, "amy", "amy")).toEqual([["1a", 1]]);
    expect(await found(s, "bob", "amy")).toEqual([]);
    await s.put(rec("1a", 5, undefined, { owner: "bob" }), "amy");
    expect(await found(s, "amy", "amy")).toEqual([["1a", 1]]);
    expect(await found(s, "bob", "amy")).toEqual([["1a", 5]]);
    // 只讀到一半、不知道是誰讀的：誰讀過照舊。
    await s.put(rec("1a", 6, "", { lines: 0 }), "amy");
    expect(await found(s, "amy", "amy")).toEqual([["1a", 1]]);
  });
});
