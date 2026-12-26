// 文章列表「使用者看不到哪幾列」的唯一判準（src/js/list_row_filter.js、docs/list-row-filter.md）。
// 列表列照 pttbbs bbs.c#readdoent 的欄位手寫：%7d 序號、空白、type、推文數、日期、作者 %-13.12s、標題。
import {
  blacklistHit,
  followHit,
  titleKeywordHit,
  isHiddenListText,
  hiddenReason,
  listFilterOf,
  filterSummary,
} from "../../src/js/list_row_filter";
import { parseBlacklist, parseListTitleRaw, parseTitleBlacklist } from "../../src/js/comment_parse";
import { visibleListIndices } from "../../src/js/list_session";

const row = (num, author, title, o = {}) =>
  String(num).padStart(7) + " " + (o.type || "+") + (o.push || " 5") + " 9/01 " + author.padEnd(13).slice(0, 13) + (o.mark || "□") + " " + title;

const ALICE = row(101, "alice", "[閒聊] 早安");
const BOB = row(102, "Bob", "[問題] 有人抽獎嗎");
const DELETED = row(103, "-", "(本文已被刪除) [someone]", { mark: "□" });
const LOCKED = row(104, "carol", "[公告] 鎖起來", { push: "--", mark: "鎖" });
const HIDDEN = row(105, "carol", "[已隱藏]", { push: "--", mark: "隱" }); // d299e1e 起
const BLOCKED = row(106, "erin", "[已封鎖]", { push: "--", mark: "  " }); // 使用者在 PTT 封鎖的作者：開得了
const HEADER = "   編號    日 期 作  者       文  章  標  題                       人氣:123";

describe("blacklistHit", () => {
  test("作者精確比對（不分大小寫）", () => {
    expect(blacklistHit(BOB, parseBlacklist("BOB"), [])).toEqual({ by: "author" });
    expect(blacklistHit(BOB, parseBlacklist("bo"), [])).toBeNull();
  });
  test("標題關鍵字子字串比對，回報命中的關鍵字", () => {
    expect(blacklistHit(BOB, new Set(), parseTitleBlacklist("抽獎"))).toEqual({ by: "title", keyword: "抽獎" });
  });
  test("作者先比", () => {
    expect(blacklistHit(BOB, parseBlacklist("bob"), parseTitleBlacklist("抽獎"))).toEqual({ by: "author" });
  });
  test("沒有名單／空列 ⇒ null", () => {
    expect(blacklistHit(BOB, null, null)).toBeNull();
    expect(blacklistHit("", parseBlacklist("bob"), [])).toBeNull();
  });
});

// 選單的「取消關注標題「X」」手上只有列的標題（data-list-title）：說的關鍵字要跟上色用的同一個。
describe("titleKeywordHit：與 followHit 同一個答案", () => {
  test.each([
    ["Holo\n閒聊", "[閒聊] HOLO 新曲", "holo"],
    ["閒聊\nHolo", "[閒聊] HOLO 新曲", "閒聊"],
    ["□ [閒聊", "[閒聊] 早安", "□ [閒聊"],
    ["抽獎", "[閒聊] 早安", null],
    ["", "[閒聊] 早安", null],
  ])("名單 %j、標題 %j ⇒ %j", (list, title, want) => {
    const text = row(105, "dave", title);
    const keywords = parseTitleBlacklist(list);
    expect(titleKeywordHit(parseListTitleRaw(text), keywords)).toBe(want);
    const hit = followHit(text, new Set(), keywords);
    expect(hit && hit.keyword).toBe(want);
  });
});

describe("isHiddenListText／hiddenReason：列表好讀藏起來的列", () => {
  const bl = parseBlacklist("bob");
  test("刪除文、鎖文、黑名單", () => {
    expect(hiddenReason(DELETED, null, null)).toBe("deleted");
    expect(hiddenReason(LOCKED, null, null)).toBe("locked");
    expect(hiddenReason(BOB, bl, null)).toBe("author");
    expect(hiddenReason(BOB, null, parseTitleBlacklist("抽獎"))).toBe("title");
    expect(hiddenReason(ALICE, bl, null)).toBeNull();
    expect(hiddenReason(HIDDEN, null, null)).toBe("locked");
    expect(hiddenReason(BLOCKED, null, null)).toBeNull();
    for (const t of [DELETED, LOCKED, HIDDEN, BOB]) expect(isHiddenListText(t, bl, null)).toBe(true);
    expect(isHiddenListText(ALICE, bl, null)).toBe(false);
  });
  test("不是列表形的列一律可見（表頭含關鍵字也不藏）", () => {
    expect(isHiddenListText(HEADER, null, parseTitleBlacklist("標  題"))).toBe(false);
    expect(hiddenReason(HEADER, null, parseTitleBlacklist("標  題"))).toBeNull();
  });
  test("列表好讀的導覽（visibleListIndices）吃的就是這一份", () => {
    const texts = [ALICE, BOB, DELETED, LOCKED, HIDDEN, BLOCKED];
    const expected = texts.map((t, i) => (isHiddenListText(t, bl, null) ? null : i)).filter((i) => i != null);
    expect(visibleListIndices(texts, bl, null)).toEqual(expected);
    expect(expected).toEqual([0, 5]);
  });
});

test("listFilterOf／filterSummary：讀 view 當下的名單", () => {
  const view = { blacklist: parseBlacklist("Bob\ncarol"), titleBlacklist: parseTitleBlacklist("抽獎") };
  expect(listFilterOf(view)).toEqual({ blacklist: view.blacklist, titleKeywords: view.titleBlacklist });
  expect(listFilterOf(null)).toEqual({ blacklist: null, titleKeywords: null });
  expect(filterSummary(view)).toEqual({ authors: ["bob", "carol"], titleKeywords: ["抽獎"] });
  expect(filterSummary({})).toEqual({ authors: [], titleKeywords: [] });
});
