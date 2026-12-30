// 右鍵選單的旗標與「複製什麼」邏輯（src/js/context_menu_items.js）。
//
// 回歸來源：selEnabled 曾被寫成 `!normalEnabled`（normalEnabled 的補集）。
// 在連結上按右鍵、又沒有選取任何文字時 urlEnabled=true ⇒ normalEnabled=false
// ⇒ selEnabled 被算成 true ⇒ 選單畫出「複製」「複製 (包含 ANSI 顏色)」，
// 但 selectedText 是空字串 ⇒ 點了什麼都沒發生。
import {
  menuTargetFlags,
  isTouchContextMenu,
  copyTextFor,
  copyPreviews,
  truncateMiddle,
  headerAuthorTarget,
  listBlacklistTargets,
  displayUserId
} from "../../src/js/context_menu_items";
import { parseListTitleRaw, parseTitleBlacklist } from "../../src/js/comment_parse";
import { blacklistHit } from "../../src/js/list_row_filter";

describe("displayUserId", () => {
  test("照推文上顯示的大小寫（data-pusher 是小寫過的）", () => {
    expect(displayUserId("推 BigCat: 應該不是你的問題 bigcat 08/12 00:21", "bigcat")).toBe("BigCat");
  });
  test("文章列表列、手機卡片的作者段也照畫面上的大小寫", () => {
    expect(displayUserId(" 351360 + 2 8/12 RQMW         R: [閒聊] rqmw", "rqmw")).toBe("RQMW");
    expect(displayUserId("RQMW", "rqmw")).toBe("RQMW");
  });
  test("畫面上沒有帳號的原PO 推文 ⇒ 用檔頭的寫法（內文裡剛好出現的不算）；別人的不受影響", () => {
    expect(displayUserId("原PO回覆            12/03 12:05 #3", "nina", "Nina")).toBe("Nina");
    expect(displayUserId("我是 NINA 本人      12/03 12:05 #3", "nina", "Nina")).toBe("Nina");
    expect(displayUserId("BigCat: hi          12/03 12:05 #4", "bigcat", "Nina")).toBe("BigCat");
    expect(displayUserId("BigCat: hi          12/03 12:05 #4", "bigcat", null)).toBe("BigCat");
  });
  test("找不到 ⇒ 用原值；沒有帳號 ⇒ null", () => {
    expect(displayUserId("", "abc")).toBe("abc");
    expect(displayUserId("推 x", null)).toBe(null);
  });
});

describe("headerAuthorTarget（文章檔頭的作者）", () => {
  const ROW = " 作者  e2eAlice (小明)                                        看板  Test ";
  const at = (o) => headerAuthorTarget({ rowText: ROW, col: 8, author: "e2eAlice", ...o });
  test("帳號與暱稱那一段有，看板那一段沒有", () => {
    expect(at()).toBe("e2eAlice");
    expect(at({ col: 17 })).toBe("e2eAlice");
    expect(at({ col: ROW.indexOf("看板") + 4 })).toBeNull(); // 「作者」「小明」各多佔兩格
  });
  test("開燈的純文字檔頭、手機檔頭卡片（整列、沒有空白）也認得", () => {
    expect(at({ rowText: "作者: e2eAlice (小明) 看板: Test" })).toBe("e2eAlice");
    expect(at({ rowText: "作者e2eAlice (小明)", wholeRow: true, col: 70 })).toBe("e2eAlice");
  });
  test("轉錄內文裡別篇的檔頭、站外寄件人、系統文章、不是檔頭 ⇒ 沒有", () => {
    expect(at({ author: "e2ebob" })).toBeNull();
    expect(at({ rowText: " 作者  bob.lee@example.com", author: "bob" })).toBeNull();
    expect(at({ rowText: " 作者  [系統]            看板  Test", author: null })).toBeNull();
    expect(at({ rowText: " 標題  作者 e2eAlice" })).toBeNull();
  });
});

// 回歸：手機卡片上只有長按正好落在作者那一小段／標題那一行才給黑名單選項，
// 實際手指幾乎按不中 ⇒ 兩個選項都不出現。卡片改成整張同一組、作者與標題一起給。
describe("listBlacklistTargets", () => {
  const row = { listAuthor: "someone", listTitle: "[問卦] 標題" };

  test("手機卡片：不論長按落在哪一段，作者與標題都給", () => {
    for (const region of [null, "author", "title"]) {
      expect(listBlacklistTargets({ cards: true, region, ...row })).toEqual({
        author: "someone",
        title: "[問卦] 標題"
      });
    }
  });

  test("手機卡片的刪除列：沒有作者、標題空字串 ⇒ 兩項都不給", () => {
    expect(
      listBlacklistTargets({ cards: true, region: null, listAuthor: null, listTitle: "" })
    ).toEqual({ author: null, title: null });
  });

  test("桌機格線：依欄位區分作者／標題，欄位外都不給", () => {
    expect(listBlacklistTargets({ cards: false, region: "author", ...row })).toEqual({
      author: "someone",
      title: null
    });
    expect(listBlacklistTargets({ cards: false, region: "title", ...row })).toEqual({
      author: null,
      title: "[問卦] 標題"
    });
    expect(listBlacklistTargets({ cards: false, region: null, ...row })).toEqual({
      author: null,
      title: null
    });
  });
});

// 症狀：「加入標題黑名單」照預填字直接按加入，從原文（□）加的擋不到回文（R:）與轉錄，反過來也是。
// 比對是「小寫後的標題區包含關鍵字」⇒ 預填字不能帶開頭的類型記號。
describe("標題黑名單預填字：原文、回文、轉錄互相都擋得到", () => {
  const row = (mark) => ` 350024 + 2 6/14 a0930307148  ${mark} [閒聊] Re:Zero 烙印勇士384`;
  const prefill = (mark) =>
    listBlacklistTargets({ cards: false, region: "title", listTitle: parseListTitleRaw(row(mark)) }).title;
  const MARKS = ["□", "R:", "轉", "鎖", "隱", "ˇ"];

  test.each(MARKS)("從「%s」加入：去掉記號、保留大小寫，各種列都擋得到", (mark) => {
    expect(prefill(mark)).toBe("[閒聊] Re:Zero 烙印勇士384");
    const keywords = parseTitleBlacklist(prefill(mark));
    for (const other of MARKS) expect(blacklistHit(row(other), null, keywords)).not.toBeNull();
  });

  test("標題本身的開頭不動；只剩記號 ⇒ 不給這個選項", () => {
    const title = (listTitle) => listBlacklistTargets({ cards: true, listTitle }).title;
    expect(title("□ R: 開頭的標題")).toBe("R: 開頭的標題");
    expect(title("轉職心得")).toBe("轉職心得");
    expect(title("□")).toBeNull();
  });
});

const HREF = "https://example.github.io/pttchrome/?site=x#Gossiping/M.1.A.2.html";
const BASE = "https://example.github.io/pttchrome/";

describe("menuTargetFlags", () => {
  test("連結上 + 沒有選取 → 不算「有選取」（REGRESSION）", () => {
    const f = menuTargetFlags({
      contextOnUrl: "https://i.imgur.com/a.jpg",
      selectionCollapsed: true
    });
    expect(f).toEqual({
      urlEnabled: true,
      normalEnabled: false,
      selEnabled: false
    });
  });

  test("連結上 + 有選取 → 連結項目與複製項目並存", () => {
    expect(
      menuTargetFlags({
        contextOnUrl: "https://i.imgur.com/a.jpg",
        selectionCollapsed: false
      })
    ).toEqual({ urlEnabled: true, normalEnabled: false, selEnabled: true });
  });

  test("空白處 + 有選取 → 只有複製那一組", () => {
    expect(
      menuTargetFlags({ contextOnUrl: "", selectionCollapsed: false })
    ).toEqual({ urlEnabled: false, normalEnabled: false, selEnabled: true });
  });

  test("空白處 + 沒有選取 → 一般項目", () => {
    expect(
      menuTargetFlags({ contextOnUrl: "", selectionCollapsed: true })
    ).toEqual({ urlEnabled: false, normalEnabled: true, selEnabled: false });
  });
});

describe("copyTextFor：預覽與實際複製同源", () => {
  const article = { board: "movie", aid: "1gIeu-3A" };

  test("連結網址就是 href 原文", () => {
    expect(
      copyTextFor("copyLinkUrl", { contextOnUrl: "https://i.imgur.com/a.jpg" }, HREF)
    ).toBe("https://i.imgur.com/a.jpg");
  });

  test("文章代碼是 PTT 慣用的帶看板寫法", () => {
    expect(copyTextFor("copyArticleAid", { contextArticle: article }, HREF)).toBe(
      "#1gIeu-3A (movie)"
    );
  });

  test("分享連結是檔名形式，且丟掉目前網址的 query", () => {
    expect(
      copyTextFor("copyArticleDeepLink", { contextArticle: article }, HREF)
    ).toBe(BASE + "#movie/M.1783270974.A.0CA.html");
  });

  test("本篇連結走 currentArticle（findLocalPostAid 的結果）", () => {
    expect(
      copyTextFor("copyArticleLink", { currentArticle: article }, HREF)
    ).toBe(BASE + "#movie/M.1783270974.A.0CA.html");
  });

  // P93 一列三顆的另外兩顆：與 deep_link_controller 交件同一組格式函式 ⇒ 預覽＝實際複製的字。
  test("本篇的 PTT 網址／AID 預覽也走 currentArticle；沒有看板就不給", () => {
    expect(copyTextFor("copyArticlePttUrl", { currentArticle: article }, HREF)).toBe(
      "https://www.ptt.cc/bbs/movie/M.1783270974.A.0CA.html"
    );
    expect(copyTextFor("copyArticleCode", { currentArticle: article }, HREF)).toBe(
      "#1gIeu-3A (movie)"
    );
    const noBoard = { currentArticle: { board: null, aid: "1gIeu-3A" } };
    expect(copyTextFor("copyArticlePttUrl", noBoard, HREF)).toBeNull();
    expect(copyTextFor("copyArticleCode", noBoard, HREF)).toBeNull();
    expect(copyTextFor("copyArticlePttUrl", { currentArticle: null }, HREF)).toBeNull();
  });

  test("算不出來一律 null（不是 undefined、不是空字串）", () => {
    expect(copyTextFor("copyLinkUrl", {}, HREF)).toBeNull();
    expect(copyTextFor("copyArticleAid", {}, HREF)).toBeNull();
    expect(copyTextFor("copyArticleDeepLink", {}, HREF)).toBeNull();
    // 長文還沒捲到「※ 文章網址」那行：沒有預覽，但選項本身照樣在。
    expect(copyTextFor("copyArticleLink", { currentArticle: null }, HREF)).toBeNull();
    expect(copyTextFor("notAnEventKey", { contextOnUrl: "x" }, HREF)).toBeNull();
  });
});

describe("truncateMiddle：省略中段、保住結尾", () => {
  test("短字串原樣不動", () => {
    expect(truncateMiddle("#1gIeu-3A (movie)", 72)).toBe("#1gIeu-3A (movie)");
  });

  test("長網址：頭尾都在，副檔名不會被切掉", () => {
    const url =
      "https://cdn.example.com/" + "a".repeat(200) + "/Pn3XurX.jpeg";
    const out = truncateMiddle(url, 72);
    expect(out.length).toBe(72);
    expect(out.startsWith("https://")).toBe(true);
    expect(out.endsWith("/Pn3XurX.jpeg")).toBe(true);
    expect(out).toContain("…");
  });

  test("null/undefined 不炸", () => {
    expect(truncateMiddle(null)).toBe("");
    expect(truncateMiddle(undefined)).toBe("");
  });
});

describe("copyPreviews", () => {
  test("只列出算得出內容的 key", () => {
    const previews = copyPreviews(
      { contextOnUrl: "https://i.imgur.com/a.jpg", currentArticle: null },
      HREF
    );
    expect(Object.keys(previews)).toEqual(["copyLinkUrl"]);
    expect(previews.copyLinkUrl).toBe("https://i.imgur.com/a.jpg");
  });

  test("預覽字串是「實際會複製的字串」截斷後的結果", () => {
    const url = "https://cdn.example.com/" + "a".repeat(200) + "/Pn3XurX.jpeg";
    const previews = copyPreviews({ contextOnUrl: url }, HREF);
    expect(previews.copyLinkUrl).toBe(truncateMiddle(url));
  });
});

// REGRESSION（手機長按）：Chromium 長按先選字、後發 contextmenu ⇒ 照桌機規則
// normalEnabled 恆 false，「加入黑名單」「前已讀後未讀」整組消失。
describe("menuTargetFlags：觸控長按", () => {
  test("長按自動選到的字不算刻意選取：一般項目照出，複製那個字也保留", () => {
    expect(
      menuTargetFlags({ contextOnUrl: "", selectionCollapsed: false, touchLongPress: true })
    ).toEqual({ urlEnabled: false, normalEnabled: true, selEnabled: true });
  });

  test("長按在連結上：仍是連結那一組（不因觸控多出一般項目）", () => {
    expect(
      menuTargetFlags({ contextOnUrl: "https://i.imgur.com/a.jpg", selectionCollapsed: false, touchLongPress: true })
    ).toEqual({ urlEnabled: true, normalEnabled: false, selEnabled: true });
  });

  test("滑鼠右鍵＋有選取：維持桌機規則", () => {
    expect(
      menuTargetFlags({ contextOnUrl: "", selectionCollapsed: false, touchLongPress: false })
    ).toEqual({ urlEnabled: false, normalEnabled: false, selEnabled: true });
  });
});

describe("isTouchContextMenu", () => {
  test("PointerEvent 的 pointerType", () => {
    expect(isTouchContextMenu({ pointerType: "touch" })).toBe(true);
    expect(isTouchContextMenu({ pointerType: "mouse" })).toBe(false);
    expect(isTouchContextMenu({ pointerType: "pen" })).toBe(false);
  });

  test("沒有 pointerType 時退回 sourceCapabilities.firesTouchEvents", () => {
    expect(isTouchContextMenu({ sourceCapabilities: { firesTouchEvents: true } })).toBe(true);
    expect(isTouchContextMenu({ sourceCapabilities: { firesTouchEvents: false } })).toBe(false);
    expect(isTouchContextMenu({})).toBe(false);
    expect(isTouchContextMenu(null)).toBe(false);
  });
});

// 手機推文卡片的「複製推文」：預覽與實際複製同源；「整段」只在合併塊（>1 則）出現。
describe("copyComment／copyCommentAll", () => {
  test("單則：只有「這則」，沒有「整段」", () => {
    const state = { commentCopy: { line: "推文內容", all: "推文內容", count: 1 } };
    expect(copyTextFor("copyComment", state, HREF)).toBe("推文內容");
    expect(copyTextFor("copyCommentAll", state, HREF)).toBe(null);
    expect(copyPreviews(state, HREF)).toEqual({ copyComment: "推文內容" });
  });

  test("合併塊：按在某一則上 ⇒ 兩項都有；按在標頭（line=null）⇒ 只有整段", () => {
    const all = "第一則\n第二則";
    expect(
      copyPreviews({ commentCopy: { line: "第二則", all, count: 2 } }, HREF),
    ).toEqual({ copyComment: "第二則", copyCommentAll: all });
    expect(
      copyPreviews({ commentCopy: { line: null, all, count: 2 } }, HREF),
    ).toEqual({ copyCommentAll: all });
  });

  test("不在推文卡片上（commentCopy=null）⇒ 都沒有", () => {
    expect(copyTextFor("copyComment", { commentCopy: null }, HREF)).toBe(null);
    expect(copyTextFor("copyCommentAll", {}, HREF)).toBe(null);
  });
});
