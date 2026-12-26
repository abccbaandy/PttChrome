// @unit-env browser
// 手機推文卡片（render/comment_card.js、docs/mobile.md「推文卡片」）。
// 症狀：換行版面下推文列照 80 欄原樣 pre-wrap，時間戳前的補位空白先折行 ⇒ 時間
// 被擠到下一行最左邊。卡片兩段：標頭一行「推 id 樓號 …… IP 時間」＋內容滿寬另起一行
// （作者與內容分開，合併推文一個標頭、多則內容）。
// 鎖：時間／IP 不在內容裡、合併塊只留最後一則的時間、外部契約保留、只在
// enhance.commentCards 時才取代 buildRow（桌機 golden 不受影響）。
import {
  buildCommentCard,
  commentCardRegions,
  commentCardCopyText,
} from "../../src/render/comment_card";
import mainCss from "../../src/css/main.css?raw";
import { mountScreen, unmountAll } from "./helpers/mount_screen";
import { row, seg, color, SCENARIOS } from "./helpers/screen_fixtures";
import { headRow, moreRow } from "./helpers/modern_comment_rows";

afterEach(() => unmountAll());

const text = (node) => (node ? node.textContent : "");
const easy = SCENARIOS.find((s) => s.name === "article_easy_reading");
// eachTime＝pref mergedCommentEachTime（P82）；不給＝預設開。
const props = (commentCards, eachTime) => ({
  ...easy,
  enhance: {
    ...easy.enhance,
    commentCards,
    ...(eachTime === undefined ? null : { mergedCommentEachTime: eachTime }),
  },
});

describe("buildCommentCard（單一推文列）", () => {
  const chars = row(
    seg("推 someone: 這是一則推文內容", color(2, 0)),
    seg("            1.2.3.4 06/14 12:05"),
  );

  test("標頭一行：標記・id・樓號・IP・時間；內容另起一段、不含 id／IP／時間", () => {
    const { node } = buildCommentCard({
      chars,
      regions: commentCardRegions(chars),
      row: 9,
      forceWidth: 20,
      pusher: "someone",
      pusherContentCol: 12,
      floor: { seq: 7, sub: 3, type: "推" },
    });
    const head = node.querySelector(".commentCardHead");
    expect(text(head.querySelector(".commentCardTag"))).toBe("推");
    expect(text(head.querySelector(".commentCardId"))).toBe("someone");
    expect(text(head.querySelector(".floorBadge[data-floor]"))).toBe("7");
    // IP／時間在標頭那一行（CSS 靠右），不在內容後面。
    const meta = head.querySelector(":scope > .commentCardMeta");
    expect(text(meta.querySelector(".commentCardIp"))).toBe("1.2.3.4");
    expect(text(meta.querySelector(".commentCardTime"))).toBe("06/14 12:05");
    expect(
      Array.from(head.children).map((c) => c.className.split(" ")[0]),
    ).toEqual(["commentCardTag", "commentCardId", "floorBadge", "commentCardMeta"]);
    // 卡片只有兩段：標頭 → 內容。標頭與內容分行 ⇒ 不畫冒號。
    expect(
      Array.from(node.children).map((c) => c.className.split(" ")[0]),
    ).toEqual(["commentCardHead", "commentCardText"]);
    expect(head.querySelector(".commentCardSep")).toBe(null);
    const body = text(node.querySelector(".commentCardText"));
    expect(body).toContain("這是一則推文內容");
    expect(body).not.toContain("06/14");
    expect(body).not.toContain("1.2.3.4");
    expect(body).not.toContain("someone");
  });

  test("id 格：原PO＝commentByAuthor、自己＝commentBySelf（兩者不並存）", () => {
    const build = (over) =>
      buildCommentCard({
        chars,
        regions: commentCardRegions(chars),
        row: 9,
        forceWidth: 20,
        pusher: "someone",
        pusherContentCol: 12,
        ...over,
      }).node.querySelector(".commentCardId").classList;
    const op = build({ authorIdStart: 3 });
    expect([op.contains("commentByAuthor"), op.contains("commentBySelf")]).toEqual([true, false]);
    const mine = build({ authorIdStart: 3, authorIdKind: "self" });
    expect([mine.contains("commentByAuthor"), mine.contains("commentBySelf")]).toEqual([false, true]);
    const plain = build({});
    expect([plain.contains("commentByAuthor"), plain.contains("commentBySelf")]).toEqual([false, false]);
  });

  test("提到我 ⇒ 整張卡片掛 mentionsSelf", () => {
    const card = (over) =>
      buildCommentCard({ chars, regions: commentCardRegions(chars), row: 9, forceWidth: 20, pusher: "someone", ...over }).node;
    expect(card({ mentionsSelf: true }).classList.contains("mentionsSelf")).toBe(true);
    expect(card({}).classList.contains("mentionsSelf")).toBe(false);
  });

  test("外部契約：bbsrow/srow、data-pusher(-col)、每一行都有 bbsline/data-row", () => {
    const { node } = buildCommentCard({
      chars,
      regions: commentCardRegions(chars),
      row: 9,
      forceWidth: 20,
      pusher: "someone",
      pusherContentCol: 12,
      pusherHighlight: true,
    });
    expect(node.getAttribute("type")).toBe("bbsrow");
    expect(node.getAttribute("srow")).toBe("9");
    expect(node.getAttribute("data-pusher")).toBe("someone");
    expect(node.getAttribute("data-pusher-col")).toBe("12");
    expect(node.classList.contains("pusherHighlight")).toBe(true);
    const lines = node.querySelectorAll('[data-type="bbsline"]');
    expect(lines.length).toBeGreaterThanOrEqual(2);
    for (const l of lines) expect(l.getAttribute("data-row")).toBe("9");
  });

  test("認不出推文形狀（沒有時間戳）⇒ 沒有區段，caller 退回一般列", () => {
    expect(commentCardRegions(row(seg("推 someone: 沒有時間")))).toBe(null);
  });
});

describe("ScreenController：只在 enhance.commentCards 時畫卡片", () => {
  test("卡片模式：合併塊一張、單則一張；黑名單列照舊移除", () => {
    const m = mountScreen(props(true));
    // 頂層節點（累積長頁的列住在分塊 .screenChunk 裡，見 render/screen_chunk.js）。
    const cards = m.container.querySelectorAll(
      ":scope > .screenChunk > .commentCard",
    );
    expect(cards.length).toBe(2);
    expect(m.container.querySelectorAll(".mergedCommentBlock").length).toBe(0);

    const [merged, single] = cards;
    expect(merged.getAttribute("data-pusher")).toBe("gooduser");
    const mergedBody = text(merged.querySelector(".commentCardText"));
    expect(mergedBody).toContain("第一則");
    expect(mergedBody).toContain("同一人第二則");
    expect(mergedBody).not.toContain("06/14");
    // P82（預設開）：標頭是**第一則**的時間（它就在標頭下面那行），第二則起行右淡灰「時:分」。
    // 時間畫在 ::before（data-time），不進內容文字。
    expect(text(merged.querySelector(".commentCardTime"))).toBe("06/14 12:01");
    expect(
      [...merged.querySelectorAll(".commentCardLineTime")].map((n) =>
        n.getAttribute("data-time"),
      ),
    ).toEqual(["12:02"]);
    const lineTime = merged.querySelector(".commentCardLineTime");
    expect(lineTime.parentElement.textContent).toContain("同一人第二則");
    expect(text(merged.querySelector(".floorBadge[data-floor]"))).toBe("1");

    expect(single.getAttribute("data-pusher")).toBe("other");
    expect(text(single.querySelector(".commentCardTag"))).toBe("噓");
    expect(text(single.querySelector(".commentCardTime"))).toBe("06/14 12:04");
    expect(m.container.textContent).not.toContain("黑名單這則");
  });

  // 同一人隔天（甚至隔幾天）又推：行右只寫「時:分」會被讀成標頭那天的時間 ⇒ 日期跟上一則
  // 不同時，行右寫完整「月/日 時:分」。
  test("合併塊裡跨日的那則，行右時間帶日期；同一天的照舊只寫時:分", () => {
    const lines = easy.lines.slice(0, 10).concat([
      row(seg("推 gooduser: 隔幾天第三則", color(2, 0)), seg("        06/20 09:15")),
      row(seg("推 gooduser: 同一天第四則", color(2, 0)), seg("        06/20 09:16")),
    ]);
    const m = mountScreen({ ...props(true), lines });
    const merged = m.container.querySelector('.commentCard[data-pusher="gooduser"]');
    expect(
      [...merged.querySelectorAll(".commentCardLineTime")].map((n) => n.getAttribute("data-time")),
    ).toEqual(["12:02", "06/20 09:15", "09:16"]);
  });

  test("合併推文標每則時間關掉：只留最後一則的時間、沒有行右時間", () => {
    const m = mountScreen(props(true, false));
    const merged = m.container.querySelector(
      '.commentCard[data-pusher="gooduser"]',
    );
    expect(text(merged.querySelector(".commentCardTime"))).toBe("06/14 12:02");
    expect(merged.querySelector(".commentCardLineTime")).toBeNull();
    expect(text(merged.querySelector(".commentCardText"))).not.toContain("06/14");
  });

  test("桌機（沒有 commentCards）：一張卡片都沒有", () => {
    const m = mountScreen(props(undefined));
    expect(m.container.querySelectorAll(".commentCard").length).toBe(0);
  });

  test("同一批列物件切換 ⇒ 節點重建（commentCards 進 annotationsKey）", () => {
    const m = mountScreen(props(undefined));
    m.update(props(true));
    expect(m.container.querySelectorAll(".commentCard").length).toBe(2);
    m.update(props(undefined));
    expect(m.container.querySelectorAll(".commentCard").length).toBe(0);
    expect(m.container.querySelectorAll(".mergedCommentBlock").length).toBe(1);
  });
});

// 經典醒目主題的原PO 留言畫面上沒有 id，卡片自己寫：大小寫照檔頭，不是比對用的小寫。
test("原PO 裸文字的卡片：帳號照檔頭的大小寫", () => {
  const line = "OP reply".padEnd(65) + " 12/03 12:05 #3";
  expect(line).toHaveLength(80);
  const mounted = (articleAuthorName) => {
    const m = mountScreen({
      ...easy,
      lines: [row(seg(line))],
      enhance: {
        ...easy.enhance,
        commentCards: true,
        modernCommentCards: true,
        highlightAuthor: true,
        articleAuthor: "myname",
        articleAuthorName,
      },
    });
    const id = text(m.container.querySelector(".modernCommentCard .commentCardId"));
    unmountAll();
    return id;
  };
  expect(mounted("MyName")).toBe("MyName");
  expect(mounted(undefined)).toBe("myname");
  expect(mounted("Someone")).toBe("myname"); // 對不上比對用的那個人 ⇒ 不採用
});

describe("新留言系統的長留言卡片", () => {
  const cards = (rows, over) => {
    const m = mountScreen({
      ...easy,
      lines: rows.map((t) => row(seg(t))),
      enhance: { ...easy.enhance, commentCards: true, modernCommentCards: true, ...over },
    });
    return Array.from(m.container.querySelectorAll('[type="bbsrow"]'));
  };
  test("第一列塞不下時間（右邊只有樓號）⇒ 照畫卡片，樓號不混進內容、沒有時間欄", () => {
    const long = "一二三四五六七八九十".repeat(3);
    const [card] = cards([headRow("simple", "gooduser", long, "12/23 10:00", 5)]);
    expect(card.classList.contains("modernCommentCard")).toBe(true);
    expect(text(card.querySelector(".commentCardId"))).toBe("gooduser");
    expect(text(card.querySelector(".floorBadge"))).toBe("5");
    expect(text(card.querySelector(".commentCardText"))).toBe(long);
    expect(card.querySelector(".commentCardMeta")).toBeNull();
  });
  test("每一行都認得出是誰、第幾樓；選了那個人就整則上底色", () => {
    const m = mountScreen({
      ...easy,
      lines: [
        headRow("simple", "GoodUser", "第一段", "12/23 10:00", 5),
        moreRow("simple", "GoodUser", "第二段"),
        headRow("simple", "other", "別人", "12/23 10:01", 6),
      ].map((t) => row(seg(t))),
      enhance: { ...easy.enhance, commentCards: true, modernCommentCards: true },
    });
    const nodes = Array.from(m.container.querySelectorAll('[type="bbsrow"]'));
    const attr = (name) => nodes.map((n) => n.getAttribute(name));
    expect(attr("data-pusher")).toEqual(["gooduser", "gooduser", "other"]);
    expect(attr("data-pusher-cont")).toEqual([null, "GoodUser", null]);
    expect(attr("data-pusher-floor")).toEqual(["5", "5", "6"]);
    m.controller.setSelectedPusher("gooduser");
    expect(nodes.map((n) => n.classList.contains("pusherHighlight"))).toEqual([true, true, false]);
  });
  test("被切成兩行的網址：每一行都連到完整網址（REGRESSION：只開到前半段）", () => {
    const url = "https://www.example.com/news/2026/12/24/" + "slug-".repeat(6) + "end?id=7";
    const nodes = cards(
      [
        headRow("simple", "gooduser", url.slice(0, 60), "12/23 10:00", 5),
        moreRow("simple", "gooduser", url.slice(60) + " 看這篇"),
      ],
      { autoFixUrl: true },
    );
    const as = nodes.map((n) => n.querySelector("a"));
    expect(as.map((a) => a && a.getAttribute("href"))).toEqual([url, url]);
    expect(as.map((a) => text(a)).join("")).toBe(url);
  });
  test.each(["simple", "aligned"])("%s：中間的空行也是續行卡片、佔一行高，後半段接在同一則", (th) => {
    const m = (t) => moreRow(th, "gooduser", t);
    const nodes = cards([headRow(th, "gooduser", "第一段", "12/23 10:00", 5), m(""), m("第二段"), m(" 縮排")]);
    expect(nodes.map((n) => n.classList.contains("commentCardCont"))).toEqual([false, true, true, true]);
    expect(nodes.slice(1).map((n) => text(n).replace(/\u00a0/g, " "))).toEqual([" ", "第二段", " 縮排"]);
    // 高度靠真的樣式（.commentCardText 的 block＋pre-wrap）：只有一格空白的列也要撐出一行。
    const style = document.createElement("style");
    style.textContent = mainCss;
    document.head.appendChild(style);
    try {
      const height = (n) => n.querySelector(".commentCardText").getBoundingClientRect().height;
      expect(height(nodes[1])).toBeGreaterThan(0);
      expect(height(nodes[1])).toBeCloseTo(height(nodes[2]), 0);
    } finally {
      style.remove();
    }
  });
});

// 症狀（使用者回報）：手機上很難複製推文 —— 內容從卡片左緣起，第一個字貼著螢幕邊，
// 選取把手拉不過去。長按選單直接給「複製這則推文」，文字由這支從卡片讀出來。
describe("commentCardCopyText（長按選單的複製推文）", () => {
  test("單則：按內容或標頭都拿到那則內容（不含 id／IP／時間、&nbsp; 換回空白）", () => {
    const chars = row(
      seg("推 someone: 前段 後段", color(2, 0)),
      seg("                1.2.3.4 06/14 12:05"),
    );
    const { node } = buildCommentCard({
      chars,
      regions: commentCardRegions(chars),
      row: 9,
      forceWidth: 20,
      pusher: "someone",
      pusherContentCol: 12,
    });
    const inBody = node.querySelector(
      ".commentCardText [data-type=bbsline] span",
    );
    const r = commentCardCopyText(inBody);
    expect(r).toEqual({ line: "前段 後段", all: "前段 後段", count: 1 });
    expect(commentCardCopyText(node.querySelector(".commentCardTime"))).toEqual(
      r,
    );
  });

  test("合併塊：按某一則＝那一則；按標頭＝不知道哪一則（line=null）；all 每則一行", () => {
    const m = mountScreen(props(true));
    const merged = m.container.querySelector(
      '.commentCard[data-pusher="gooduser"]',
    );
    const lines = merged.querySelectorAll(
      ".commentCardText [data-type=bbsline]",
    );
    expect(lines.length).toBe(2);
    const second = commentCardCopyText(lines[1].firstElementChild || lines[1]);
    expect(second.count).toBe(2);
    expect(second.line).toContain("同一人第二則");
    expect(second.line).not.toContain("第一則");
    // 行右的「時:分」（P82）不混進複製的文字。
    expect(second.all).not.toMatch(/\d\d:\d\d/);
    expect(second.all.split("\n")).toHaveLength(2);
    expect(second.all.split("\n")[0]).toContain("第一則");
    const head = commentCardCopyText(merged.querySelector(".commentCardHead"));
    expect(head.line).toBe(null);
    expect(head.all).toBe(second.all);
  });

  test("不在推文卡片上（桌機一般列）⇒ null", () => {
    const m = mountScreen(props(undefined));
    const pusherRow = m.container.querySelector("[data-pusher]");
    expect(pusherRow).not.toBe(null);
    expect(commentCardCopyText(pusherRow)).toBe(null);
    expect(commentCardCopyText(null)).toBe(null);
  });
});
