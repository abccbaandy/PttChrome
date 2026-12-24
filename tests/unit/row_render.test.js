// @unit-env browser
// 一列的渲染契約（同作者高亮／推文者高亮／範圍型連結／樓層徽章／黑名單通知列）。
// 真 Chromium、不連網。Fake TermChar cells 一律 ASCII，所以 DBCS 路徑（需要 window.lib
// 的 Big5 表）不會被走到——那條由 render_dom_equivalence 的 golden 場景覆蓋。
//
// The marker (推/噓/→) is a 2-col DBCS char in reality; here two placeholder ASCII
// cells stand in for cols 0-1 so the column math (user id at col 3) still holds.

import { mountRow, unmountAll } from "./helpers/mount_screen";
import { requestPreview } from "../../src/components/ImagePreviewer";

// 讓自動開圖／修復連結行掛上的 ImagePreviewer resolver 在斷言前沉澱（不可預覽的
// 連結會在後續 microtask reject）。
const flushPreviews = () => new Promise(resolve => setTimeout(resolve, 0));

afterEach(unmountAll);

// One shared color so all cells coalesce; equals() is identity-based.
const COLOR = {
  fg: 7,
  bg: 0,
  blink: false,
  equals(o) {
    return o === this;
  }
};

function cell(c) {
  return {
    ch: c,
    isStartOfURL: () => false,
    isEndOfURL: () => false,
    getFullURL: () => null,
    getColor: () => COLOR
  };
}

// "PU wowbenny: hi" → cols: P=0 U=1 (marker stand-in) space=2 user id from col 3.
function chars(str) {
  return str.split("").map(cell);
}

// 一列的外層節點就是 bbsrow span（<span type="bbsrow">）。
const bbsrow = container => container.querySelector('span[type="bbsrow"]');

describe("列的同作者高亮", () => {
  test("commentByAuthor wraps exactly the user id columns", () => {
    const { container } = mountRow({ chars: chars("PU wowbenny: hi"), row: 0, authorIdStart: 3, authorIdEnd: 11 });
    const authorSpan = container.querySelector(".commentByAuthor");
    expect(authorSpan).not.toBeNull();
    expect(authorSpan.textContent).toBe("wowbenny"); // not "PU ", not the content
  });

  test("自己的推文（authorIdKind self）→ 同一段 id 改包 commentBySelf", () => {
    const { container } = mountRow({ chars: chars("PU wowbenny: hi"), row: 0, authorIdStart: 3, authorIdEnd: 11, authorIdKind: "self" });
    expect(container.querySelector(".commentByAuthor")).toBeNull();
    expect(container.querySelector(".commentBySelf").textContent).toBe("wowbenny");
  });

  test("提到我（mentionsSelf）→ 外層 bbsrow 掛 mentionsSelf class，不包任何文字", () => {
    const { container } = mountRow({ chars: chars("PU wowbenny: hi"), row: 0, mentionsSelf: true });
    expect(bbsrow(container).classList.contains("mentionsSelf")).toBe(true);
    expect(container.querySelector(".commentBySelf")).toBeNull();
    const plain = mountRow({ chars: chars("PU wowbenny: hi"), row: 1 });
    expect(bbsrow(plain.container).hasAttribute("class")).toBe(false);
  });

  test("no author range → no commentByAuthor span", () => {
    const { container } = mountRow({ chars: chars("PU wowbenny: hi"), row: 0 });
    expect(container.querySelector(".commentByAuthor")).toBeNull();
  });
});

describe("列 pusher highlight", () => {
  test("pusherHighlight → whole-row class + data-pusher on the bbsrow", () => {
    const { container } = mountRow({ chars: chars("PU wowbenny: hi"), row: 0, pusher: "wowbenny", pusherHighlight: true });
    const row = bbsrow(container);
    expect(row.classList.contains("pusherHighlight")).toBe(true);
    expect(row.getAttribute("data-pusher")).toBe("wowbenny");
  });

  test("data-pusher present but not highlighted when not selected", () => {
    const { container } = mountRow({ chars: chars("PU wowbenny: hi"), row: 0, pusher: "wowbenny" });
    const row = bbsrow(container);
    expect(row.getAttribute("data-pusher")).toBe("wowbenny");
    expect(row.classList.contains("pusherHighlight")).toBe(false);
  });

  // 推文可點區（mouse_regions.pusherClickRange）讀這幾個屬性判斷「這一點落在哪一段」
  // （App.mouse_click 點擊、App.onMouse_move 指標）。沒有它們，推文列會整列攔下左鍵
  // ⇒ 文章左側的退出帶與右側翻頁點不到。
  test("data-pusher-col / -end / -date-end 帶出內容起訖與日期結尾欄", () => {
    const { container } = mountRow({
      chars: chars("PU wowbenny: hi"),
      row: 0,
      pusher: "wowbenny",
      pusherContentCol: 13,
      pusherContentEnd: 15,
      pusherDateEnd: 70,
    });
    const row = bbsrow(container);
    expect(row.getAttribute("data-pusher-col")).toBe("13");
    expect(row.getAttribute("data-pusher-end")).toBe("15");
    expect(row.getAttribute("data-pusher-date-end")).toBe("70");
  });

  test("data-pusher-id-col：新格式推文帶帳號起始欄（0 也要帶）；舊格式不帶", () => {
    const at = (extra) =>
      bbsrow(mountRow({ chars: chars("wowbenny: hi"), row: 0, pusher: "wowbenny", ...extra }).container);
    expect(at({ pusherIdCol: 0 }).getAttribute("data-pusher-id-col")).toBe("0");
    expect(at({}).hasAttribute("data-pusher-id-col")).toBe(false);
  });

  test("多行推文的第二行以後：帶帳號的寫法與樓號；一般推文列不帶", () => {
    const at = (extra) =>
      bbsrow(mountRow({ chars: chars("      second"), row: 1, pusher: "amy", ...extra }).container);
    const cont = at({ pusherCont: "Amy", pusherFloor: 12 });
    expect(cont.getAttribute("data-pusher")).toBe("amy");
    expect(cont.getAttribute("data-pusher-cont")).toBe("Amy");
    expect(cont.getAttribute("data-pusher-floor")).toBe("12");
    expect(at({}).hasAttribute("data-pusher-cont")).toBe(false);
    expect(at({}).hasAttribute("data-pusher-floor")).toBe(false);
  });

  test("沒給終點欄位（合併塊）⇒ 不輸出屬性（點擊端放寬成整列到底）", () => {
    const { container } = mountRow({ chars: chars("PU wowbenny: hi"), row: 0, pusher: "wowbenny", pusherContentCol: 13 });
    expect(bbsrow(container).hasAttribute("data-pusher-end")).toBe(false);
    expect(bbsrow(container).hasAttribute("data-pusher-date-end")).toBe(false);
  });
});

// 游標底色的範圍＝可點區範圍（使用者 2026-08 定案）。底色 class 掛在 block 級的
// bbsline span 上就是滿版，所以部分寬度必須改掛在一個「從該欄包到行尾」的 span。
describe("列 部分寬度底色（點擊範圍）", () => {
  const bbsline = (container) =>
    container.querySelector('span[data-type="bbsline"]');

  test("highlightColStart 未給（點擊範圍不生效）：class 掛整列，DOM 與改版前一致", () => {
    const { container } = mountRow({ chars: chars("PU wowbenny: hi"), row: 0, highlightClass: "b7" });
    expect(bbsline(container).classList.contains("b7")).toBe(true);
    expect(container.querySelectorAll(".b7").length).toBe(1);
  });

  test("highlightColStart > 0：bbsline 不上色，改由包裝 span 從該欄包到行尾", () => {
    const text = "PU wowbenny: hello";
    const { container } = mountRow({ chars: chars(text), row: 0, highlightClass: "b7", highlightColStart: 13 });
    expect(bbsline(container).classList.contains("b7")).toBe(false);
    // .cursorHighlight 是識別標記：bN 同時也是 ANSI 背景色 class，光看顏色分不出
    // 「這是光棒」還是「這格本來就有底色」。
    const wrap = container.querySelector(
      'span[data-type="bbsline"] > .cursorHighlight.b7'
    );
    expect(wrap).not.toBeNull();
    expect(wrap.textContent).toBe(text.slice(13)); // "hello"
    // 整列的文字一個字都沒少（包裝只是重新分段）。
    expect(bbsline(container).textContent).toBe(text);
  });

  test("起始欄 0 等同整列（總開關關掉時的實際值）", () => {
    const { container } = mountRow({ chars: chars("PU wowbenny: hi"), row: 0, highlightClass: "b7", highlightColStart: 0 });
    expect(bbsline(container).classList.contains("b7")).toBe(true);
  });

  test("沒有底色 class 時不多切一段 —— DOM 與沒傳起始欄時一模一樣", () => {
    const withCol = mountRow({ chars: chars("PU wowbenny: hi"), row: 0, highlightColStart: 13 });
    const without = mountRow({ chars: chars("PU wowbenny: hi"), row: 0 });
    expect(withCol.container.innerHTML).toBe(without.container.innerHTML);
  });
});

// Regression: a row re-render (e.g. on pusherHighlight toggle) must reuse the
// same preview request Promise for an unchanged href. A fresh Promise each
// render would reset ImagePreviewer (PureComponent) state to undefined and
// remount the media element — reloading YouTube iframes and flashing them.
// The stability comes from requestPreview's href→Promise cache; assert it
// directly (the request prop is internal and not observable in the DOM).
describe("列 inline preview request identity", () => {
  test("same href → requestPreview returns the same Promise reference", () => {
    const url = "https://youtu.be/aYIdRD_Gvz0";
    expect(requestPreview(url)).toBe(requestPreview(url));
  });
});

// Auto-fixed URL line (src/js/url_fix.js detects; LinkSegmentBuilder renders below).
describe("列 fixed-URL line", () => {
  const fixed = "https://www.google.com/";

  test("easy-reading (inline preview) → renders a clickable .fixedUrlLine", async () => {
    const { container } = mountRow({ chars: chars("broken url above"), row: 0, enableLinkInlinePreview: true, fixedUrls: [{ original: "www . google .com/", fixed }] });
    const line = container.querySelector(".fixedUrlLine");
    expect(line).not.toBeNull();
    expect(line.textContent).toContain(fixed);
    // FixedUrlLine always mounts an ImagePreviewer; google.com/ is non-previewable
    // → the resolver rejects in a later microtask. Flush it under act().
    await flushPreviews();
  });

  test("native grid (no inline preview) → fixed-URL line is NOT rendered", () => {
    const { container } = mountRow({ chars: chars("broken url above"), row: 0, fixedUrls: [{ original: "www . google .com/", fixed }] });
    expect(container.querySelector(".fixedUrlLine")).toBeNull();
  });
});

// X(Twitter) @handle auto-link. Screen decides which handles are verified and
// passes their [startCol, endCol) ranges; Row/LinkSegmentBuilder wraps them.
describe("列 X mention link", () => {
  test("verified mention → .xMention <a> wrapping exactly @handle, opens new tab", () => {
    // h0 i1 sp2 @3 j4 a5 c6 k7 sp8 y9 a10
    const { container } = mountRow({ chars: chars("hi @jack ya"), row: 0, mentions: [
          { startCol: 3, endCol: 8, handle: "jack", href: "https://x.com/jack" }
        ] });
    const a = container.querySelector("a.xMention");
    expect(a).not.toBeNull();
    expect(a.getAttribute("href")).toBe("https://x.com/jack");
    expect(a.getAttribute("target")).toBe("_blank");
    expect(a.getAttribute("rel")).toBe("noreferrer");
    expect(a.textContent).toBe("@jack");
  });

  test("no mentions prop → plain text, no .xMention", () => {
    const { container } = mountRow({ chars: chars("hi @jack ya"), row: 0 });
    expect(container.querySelector(".xMention")).toBeNull();
    expect(bbsrow(container).textContent).toBe("hi @jack ya");
  });

  test("mention reaching the end of the line is still wrapped", () => {
    // a0 t1 sp2 @3 b4 o5 b6  → endCol 7 == line length
    const { container } = mountRow({ chars: chars("at @bob"), row: 0, mentions: [
          { startCol: 3, endCol: 7, handle: "bob", href: "https://x.com/bob" }
        ] });
    const a = container.querySelector("a.xMention");
    expect(a).not.toBeNull();
    expect(a.textContent).toBe("@bob");
  });
});

// 裸網域自動連結。Screen 用 bare_domain.js 偵測 [startCol, endCol) 範圍，
// Row/LinkSegmentBuilder 原位包成 .bareDomainLink <a>。與 fixedUrls 的關鍵差別：
// **不另起一行**，所以原生 24 列 grid 也能用（不破壞對齊）。
describe("列 bare-domain link", () => {
  test("裸網域 → .bareDomainLink <a> 正好包住網域，開新分頁", () => {
    // 去0 sp1... 用 ASCII 佔位：s0 e1 e2 sp3 host 4..14 sp15
    const { container } = mountRow({ chars: chars("see indiegametw.com ok"), row: 0, bareDomains: [
          {
            startCol: 4,
            endCol: 19,
            host: "indiegametw.com",
            href: "https://indiegametw.com",
            gray: true
          }
        ] });
    const a = container.querySelector("a.bareDomainLink");
    expect(a).not.toBeNull();
    expect(a.getAttribute("href")).toBe("https://indiegametw.com");
    expect(a.getAttribute("target")).toBe("_blank");
    expect(a.getAttribute("rel")).toBe("noreferrer");
    expect(a.textContent).toBe("indiegametw.com");
  });

  test("原生模式（無 inline preview）照樣渲染——不像 fixedUrls 只在好讀", () => {
    const { container } = mountRow({ chars: chars("see a.com ok"), row: 0, enableLinkInlinePreview: false, bareDomains: [
          { startCol: 4, endCol: 9, host: "a.com", href: "https://a.com" }
        ] });
    expect(container.querySelector("a.bareDomainLink")).not.toBeNull();
  });

  test("不掛 inline ImagePreviewer（裸網域多半不是圖，不做無謂請求）", () => {
    const { container } = mountRow({ chars: chars("see a.com ok"), row: 0, enableLinkInlinePreview: true, bareDomains: [
          { startCol: 4, endCol: 9, host: "a.com", href: "https://a.com" }
        ] });
    expect(container.querySelector("a.bareDomainLink")).not.toBeNull();
    expect(container.querySelector(".imagePreview")).toBeNull();
    expect(container.querySelector(".fixedUrlLine")).toBeNull();
  });

  test("無 bareDomains prop → 純文字", () => {
    const { container } = mountRow({ chars: chars("see indiegametw.com ok"), row: 0 });
    expect(container.querySelector(".bareDomainLink")).toBeNull();
    expect(bbsrow(container).textContent).toBe("see indiegametw.com ok");
  });

  test("裸網域落在行尾也要收邊界", () => {
    // s0 e1 e2 sp3 a4 .5 c6 o7 m8 → endCol 9 == 行長
    const { container } = mountRow({ chars: chars("see a.com"), row: 0, bareDomains: [
          { startCol: 4, endCol: 9, host: "a.com", href: "https://a.com" }
        ] });
    expect(container.querySelector("a.bareDomainLink").textContent).toBe(
      "a.com"
    );
  });
});

// PTT article-code (AID) auto-link. Screen detects #XXXXXXXX ranges (aid_parse)
// and passes them with an onClick; Row/LinkSegmentBuilder wraps them in a
// .aidLink <a> that navigates in-app (preventDefault) instead of a new tab.
describe("列 AID link", () => {
  test("aid → .aidLink <a> wrapping exactly #AID, click calls onClick", () => {
    // s0 e1 e2 sp3 #4..12 sp13
    const onClick = vi.fn();
    const { container } = mountRow({ chars: chars("see #1gIeu-3A ok"), row: 0, aids: [
          { startCol: 4, endCol: 13, aid: "1gIeu-3A", board: "Android", onClick }
        ] });
    const a = container.querySelector("a.aidLink");
    expect(a).not.toBeNull();
    expect(a.textContent).toBe("#1gIeu-3A");
    a.click();
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  test("no aids prop → plain text, no .aidLink", () => {
    const { container } = mountRow({ chars: chars("see #1gIeu-3A ok"), row: 0 });
    expect(container.querySelector(".aidLink")).toBeNull();
    expect(bbsrow(container).textContent).toBe("see #1gIeu-3A ok");
  });
});

// Steamgifts giveaway 代碼自動連結。Screen 過文章層 gate 後偵測獨立成列的 5 碼
// 代碼（steamgifts_parse），Row/LinkSegmentBuilder 包成 .sgGiveawayLink 外連。
describe("列 Steamgifts giveaway link", () => {
  test("giveaway → .sgGiveawayLink <a> 只包代碼、開新分頁、href 無 slug", () => {
    // sp0 sp1 j2 Q3 t4 f5 0 6
    const { container } = mountRow({ chars: chars("  jQtf0"), row: 0, giveaways: [
          {
            startCol: 2,
            endCol: 7,
            code: "jQtf0",
            href: "https://www.steamgifts.com/giveaway/jQtf0/"
          }
        ] });
    const a = container.querySelector("a.sgGiveawayLink");
    expect(a).not.toBeNull();
    expect(a.textContent).toBe("jQtf0");
    expect(a.getAttribute("href")).toBe(
      "https://www.steamgifts.com/giveaway/jQtf0/"
    );
    expect(a.getAttribute("target")).toBe("_blank");
  });

  test("no giveaways prop → plain text, no .sgGiveawayLink", () => {
    const { container } = mountRow({ chars: chars("jQtf0"), row: 0 });
    expect(container.querySelector(".sgGiveawayLink")).toBeNull();
    expect(bbsrow(container).textContent).toBe("jQtf0");
  });
});

// 好讀「連續同作者推文合併」的 Row 擴充：樓層徽章只顯示 run 首則。時間戳**不是**
// Row 的責任——它是最後一則的原始 cell，已在 comment_merge 併進 chars（故配色同
// 原生、可選取複製）。chars 內的 '\n' 是行邊界：Row 切成多個 bbsline span，每行
// 各自帶自己的自動開圖（見 LinkSegmentBuilder），內容不得遺失。
describe("列 merged-comment extensions", () => {
  test("合併塊徽章維持單一樓號（首則）", () => {
    const { container } = mountRow({ chars: chars("PU wowbenny: hi"), row: 0, floor: { seq: 12, sub: 3, type: "推" } });
    expect(container.querySelector("[data-floor]").textContent).toBe("12");
  });

  test("chars 內的 '\\n' → 切成一行一個 bbsline span，文字零遺失", () => {
    const { container } = mountRow({ chars: chars("PU wowbenny: hi\nsecond line  07/20 14:31"), row: 0 });
    const lines = Array.from(
      container.querySelectorAll('[data-type="bbsline"]')
    ).map(n => n.textContent);
    expect(lines).toEqual(["PU wowbenny: hi", "second line  07/20 14:31"]);
    // 每個 bbsline 都保留 data-row（選取/複製沿用同一絕對 index）。
    container
      .querySelectorAll('[data-type="bbsline"]')
      .forEach(n => expect(n.getAttribute("data-row")).toBe("0"));
  });

  test("無 '\\n' 的一般列：仍是單一 bbsline span（DOM 結構不變）", () => {
    const { container } = mountRow({ chars: chars("PU wowbenny: hi 07/20 14:31"), row: 3 });
    expect(container.querySelectorAll('[data-type="bbsline"]').length).toBe(1);
  });

  // 使用者 2026-08 回報：合併塊裡「行尾是裸網域」時，該則之後的每一行都被畫底線
  // （href 仍正確指向那個網域）。成因是範圍型連結的關閉邊界 `i === endCol` 落在
  // 合成的 '\n' cell 上，而 readChar 對 '\n' 提前 return ⇒ 狀態永遠關不掉、外溢到
  // 後續每一行。comment_merge 會把行尾空白剝掉，所以「行尾 = 換行前一格」是常態。
  test("行尾裸網域不得外溢到後續行（關閉邊界落在 '\\n' 上）", () => {
    // P0 U1 sp2 w3..y10 :11 sp12 → 內容從 col 13 起；duk.tw 佔 13..18，endCol 19='\n'
    const { container } = mountRow({ chars: chars("PU wowbenny: duk.tw\nsecond line\nthird line"), row: 0, bareDomains: [
          { startCol: 13, endCol: 19, host: "duk.tw", href: "https://duk.tw" }
        ] });
    const links = container.querySelectorAll("a.bareDomainLink");
    expect(links.length).toBe(1);
    expect(links[0].textContent).toBe("duk.tw");
    const lines = container.querySelectorAll('[data-type="bbsline"]');
    expect(lines[1].querySelector("a")).toBeNull();
    expect(lines[2].querySelector("a")).toBeNull();
    // 文字仍零遺失。
    expect(Array.from(lines).map(n => n.textContent)).toEqual([
      "PU wowbenny: duk.tw",
      "second line",
      "third line"
    ]);
  });

  test("行尾 AID / mention 同樣不得外溢（同一個關閉邊界）", () => {
    const { container } = mountRow({ chars: chars("PU wowbenny: #1gIeu-3A\nsecond line"), row: 0, aids: [{ startCol: 13, endCol: 22, aid: "1gIeu-3A", board: null }] });
    expect(container.querySelectorAll("a.aidLink").length).toBe(1);
    const lines = container.querySelectorAll('[data-type="bbsline"]');
    expect(lines[1].querySelector("a")).toBeNull();
  });
});

// 樓層徽章的 DOM 契約。徽章是零寬盒（不位移等寬格線），數字靠內層 .floorBadgeNum
// 以 translateX(-100%) 對齊「作者 id 起始欄」向左生長 → 高樓層往標記字方向溢出，
// 永遠不會蓋到作者 id。幾何要整份 main.css＋等寬字型，只能在 e2e 量，這裡守 DOM 結構契約。
describe("列 樓層徽章", () => {
  const renderFloor = seq =>
    mountRow({ chars: chars("PU wowbenny: hi"), row: 0, floor: { seq, sub: 3, type: "推" } });

  test("樓號文字仍是 [data-floor] 的 textContent（scraping 契約）", () => {
    const { container } = renderFloor(123);
    const badge = container.querySelector("[data-floor]");
    expect(badge.textContent).toBe("123");
    expect(badge.querySelector(".floorBadgeNum").textContent).toBe("123");
  });

  test("徽章插在 col 2 空格之前，數字後仍留空格（推文正則 /^(推|噓|→)\\d*\\s+/）", () => {
    const { container } = renderFloor(123);
    expect(bbsrow(container).textContent).toBe("PU123 wowbenny: hi");
  });

  test("3 位數以上掛 floorBadge--wide（要補深色底壓住標記字筆劃）", () => {
    const { container } = renderFloor(123);
    expect(
      container.querySelector("[data-floor]").classList.contains("floorBadge--wide")
    ).toBe(true);
  });

  test("1~2 位數不掛 floorBadge--wide（仍落在空隙內，不需底色）", () => {
    for (const seq of [1, 99]) {
      const { container } = renderFloor(seq);
      const badge = container.querySelector("[data-floor]");
      expect(badge.classList.contains("floorBadge")).toBe(true);
      expect(badge.classList.contains("floorBadge--wide")).toBe(false);
    }
  });
});

describe("列 blacklistNotice (原生列表黑名單通知列)", () => {
  test("blacklistNotice → 內容即通知字串（含 bbsline 結構）、不走原始 char cells", () => {
    const notice = "  62349 + 6 7/09 -            □ （本文已被黑名單） someone";
    const { container } = mountRow({ chars: chars("PU baduser: spam"), row: 7, forceWidth: 20, blacklistNotice: notice });
    const row = bbsrow(container);
    expect(row).not.toBeNull();
    expect(row.textContent).toBe(notice);
    // 有 bbsline 結構（供選取/getText 對齊），非原始 char cells
    expect(container.querySelector('[data-type="bbsline"]')).not.toBeNull();
    // 原始 chars 內容（baduser: spam）不得外洩
    expect(row.textContent).not.toContain("baduser");
  });

  test("無 blacklistNotice → 照常走 char-span 渲染", () => {
    const { container } = mountRow({ chars: chars("PU wowbenny: hi"), row: 0 });
    expect(bbsrow(container).textContent).toBe("PU wowbenny: hi");
  });
});
