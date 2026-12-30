// 「他在這個板的文章」（src/js/author_posts.js、docs/user-card.md）：假的 PTT 照 read.c 的順序換畫面；
// 認得出來的列表才往下走，條件不疊在原本的搜尋結果上。
// real-input: tests/e2e/test-site/my_comments.spec.js（從文章按鈕一路走到 PTT 收下）
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { articleHasBoardList, searchAuthorPosts } from "../../src/js/author_posts";
import { i18n } from "../../src/js/i18n";

const LEFT = "\x1b[D";
const at = (rows, last) => Object.assign(Array.from({ length: 24 }, () => ""), rows, { 23: last });
const HEAD = { 0: "【板主:nobody】      看板《Test》", 2: "   編號    日 期 作  者       文  章  標  題" };
const SCREENS = {
  article: at({ 0: " 作者  e2ebob" }, "  瀏覽 第 1/1 頁 (100%)  目前顯示: 第 01~22 行  (y)回應(X)留言  (←)離開 "),
  list: at(HEAD, " 文章列表  (y)回應(X)推文(^X)轉錄"),
  digest: at(HEAD, " 文摘列表  (y)回應(X)推文(^X)轉錄"),
  year: at({ ...HEAD, 0: "【 Test 】   2024 年的封存文章        看板《Test》" }, " 封存文章  (y)回應"),
  yearFound: at({ ...HEAD, 0: "【 Test 】   2024 年的封存文章        系列《Test》" }, " 封存文章  (y)回應"),
  jump: at(HEAD, " 跳至第幾項: "),
  found: at(HEAD, " 系列文章  (y)回應(X)推文(^X)轉錄"),
  ask: at(HEAD, "搜尋作者: "),
  mail: at({ 0: "郵件選單" }, " 鴻雁往返  (R)回信"),
};

function setup(screen, { under = "list" } = {}) {
  const ptt = { screen, sent: [] };
  const facts = () => ({
    rows: 24,
    rowTexts: SCREENS[ptt.screen],
    curY: ptt.screen === "ask" ? 23 : 5,
    kind: /^(list|found|digest|year|yearFound)$/.test(ptt.screen) ? "clean-list" : "transient",
  });
  const press = (keys) => {
    ptt.sent.push(keys);
    if (keys === LEFT) ptt.screen = ptt.screen === "article" ? under : ptt.screen === "yearFound" ? "year" : "list";
    else if (keys === "a") ptt.screen = "ask";
    else if (ptt.screen === "ask") ptt.screen = "found";
  };
  const session = () => ({ beginExternalNavigation: vi.fn(), endExternalNavigation: vi.fn(), currentFacts: facts, overlayTripReady: () => false });
  const noted = vi.fn();
  const core = {
    isConnected: () => true,
    conn: { isConnected: true },
    buf: {
      rows: 24,
      cols: 80,
      get pageState() {
        return ptt.screen === "article" ? 3 : 2;
      },
      getRowText: (y) => SCREENS[ptt.screen][y],
    },
    view: { _articleBoard: "Test", flashListHint: vi.fn() },
    easyReading: { _enterFunctionMode: vi.fn() },
    listSession: session(),
    boardListSession: session(),
    searchStatus: { beginSearch: vi.fn(() => noted) },
    commandQueue: {
      enqueue(cmd) {
        press(cmd.keys);
        const r = cmd.expect(null, facts());
        if (r) cmd.onDone(r);
        else cmd.onFail("timeout");
      },
    },
  };
  return { core, ptt, noted };
}

describe("他在這個板的文章", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  const go = (t) => {
    searchAuthorPosts(t.core, "e2ebob");
    vi.runAllTimers();
    return t.ptt.sent;
  };

  it("在完整列表 ⇒ 直接搜作者；搜尋狀態列記得條件", () => {
    const t = setup("list");
    expect(go(t)).toEqual(["a", "e2ebob\r"]);
    expect(t.core.searchStatus.beginSearch).toHaveBeenCalledWith("author", "e2ebob");
    expect(t.noted).toHaveBeenCalledTimes(1);
    expect(t.core.easyReading._enterFunctionMode).not.toHaveBeenCalled();
  });
  it("已經在搜尋結果 ⇒ 先退到完整列表，不疊條件", () => {
    expect(go(setup("found"))).toEqual([LEFT, "a", "e2ebob\r"]);
    expect(go(setup("digest"))).toEqual([LEFT, "a", "e2ebob\r"]);
  });
  it("封存那一年的列表 ⇒ 就在那一年搜；搜過了才先退", () => {
    expect(go(setup("year"))).toEqual(["a", "e2ebob\r"]);
    expect(go(setup("yearFound"))).toEqual([LEFT, "a", "e2ebob\r"]);
  });
  it("列表好讀正在背景補頁（PTT 那邊開著跳號提問）⇒ 問列表 session 是不是搜尋結果", () => {
    const t = setup("found");
    t.core.listSession.overlayTripReady = () => true;
    t.ptt.screen = "jump";
    // 退到完整列表之後 session 也跟著是完整列表。
    t.core.listSession.readingPosition = () => ({ mode: t.ptt.screen === "jump" ? "select" : "plain" });
    expect(go(t)).toEqual([LEFT, "a", "e2ebob\r"]);
  });
  it("在文章 ⇒ 先回列表；那份列表是搜尋結果就再退一次；列表 session 停泊後放開", () => {
    const t = setup("article");
    expect(go(t)).toEqual([LEFT, "a", "e2ebob\r"]);
    expect(t.core.listSession.beginExternalNavigation).toHaveBeenCalledTimes(1);
    expect(t.core.listSession.endExternalNavigation).toHaveBeenCalledTimes(1);
    expect(go(setup("article", { under: "found" }))).toEqual([LEFT, LEFT, "a", "e2ebob\r"]);
  });
  it("退出來不是文章列表 ⇒ 停手，不送搜尋鍵", () => {
    const t = setup("article", { under: "mail" });
    expect(go(t)).toEqual([LEFT]);
    expect(t.core.view.flashListHint.mock.calls[0][0]).toBe(i18n("userCard_postsFailed"));
    expect(t.core.listSession.endExternalNavigation).toHaveBeenCalledTimes(1);
  });
  it("站內信、精華區的文章沒有這顆鈕", () => {
    const { core } = setup("article");
    expect(articleHasBoardList(core)).toBe(true);
    core.buf.pagerFromEssence = true;
    expect(articleHasBoardList(core)).toBe(false);
    core.buf.pagerFromEssence = false;
    core.view._articleBoard = null;
    expect(articleHasBoardList(core)).toBe(false);
  });
});
