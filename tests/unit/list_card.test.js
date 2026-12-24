// @unit-env browser
// 手機 Phase 4：列表卡片（render/list_card.js、docs/mobile.md「Phase 4」）。
// 鎖三件事：欄位切在哪（出處 bbs.c#readdoent／board.c#brdlist_renderer）、外部契約
// （srow／data-row／data-list-*）、以及只在 enhance.listCards 時才取代 buildRow。
import {
  buildListCard,
  cardSegment,
  CARD_LAYOUT,
  layoutSpans,
} from "../../src/render/list_card";
import { listCardLines } from "../../src/js/select_text_page";
import { mountScreen, unmountAll } from "./helpers/mount_screen";
import { row, seg, color, listRow } from "./helpers/screen_fixtures";
import {
  listRowSpan,
  listPageRows,
  isListCardTarget,
  isTouchCardMultiTap,
  listViewportGeometry,
  listFillRows,
  LIST_CARD_ROWS,
  LIST_CARD_LINES,
} from "../../src/js/mobile_layout";
import { ListSession } from "../../src/js/list_session";
import { BoardListSession } from "../../src/js/board_list_session";

afterEach(() => unmountAll());

const text = (node) => (node ? node.textContent : "");
// 引用穩定的功能鍵 handler（進 annotationsKey 的 refs，每幀換新的就永遠不同 key）。
const noopFnKey = () => {};

describe("buildListCard：文章列表", () => {
  const chars = listRow("someone", "□ [心得] 手機卡片測試");

  test("第一行標題、第二行作者＋靠右的序號・日期", () => {
    const { node } = buildListCard({ chars, row: 5, kind: "article", forceWidth: 16 });
    expect(text(node.querySelector(".listCardTitle"))).toContain("[心得] 手機卡片測試");
    expect(text(node.querySelector(".listCardTitle"))).not.toContain("someone");
    expect(text(node.querySelector(".listCardAuthor")).trim()).toBe("someone");
    const info = node.querySelector(".listCardMeta > .listCardEnd.listCardInfo");
    expect(text(info)).toContain("350024");
    expect(text(info)).toContain("6/14");
  });

  test("長按選單的「選取文字」：標題一行、作者一行；按在卡片哪裡都一樣，空卡片沒有", () => {
    const { node } = buildListCard({ chars, row: 5, kind: "article", hideTitleBox: true, listNewPush: 3, forceWidth: 16 });
    const want = ["[心得] 手機卡片測試", "someone"];
    expect(listCardLines(node.querySelector(".listCardInfo"))).toEqual(want);
    expect(listCardLines(node.querySelector(".listCardTitleText"))).toEqual(want);
    expect(listCardLines(buildListCard({ chars: row(), row: 6, kind: "article", forceWidth: 16 }).node)).toEqual([]);
    expect(listCardLines(document.body)).toEqual([]);
  });

  // 推文數與已讀標記是列表最常掃的兩個欄位：各自進左欄（兩行同寬、上下對齊），
  // 不混在序號・日期那串小字裡。
  test("左欄：標題行放推文數 [9,11)、次行放已讀標記 [7,9)（顏色照原列）", () => {
    const c = row(
      seg("350024 "),
      seg("+ ", color(7, 0)),
      seg("爆", color(1, 0)),
      seg("6/14  "),
      seg("someone      "),
      seg("□ 測試"),
    );
    const { node } = buildListCard({ chars: c, row: 5, kind: "article", forceWidth: 16 });
    const push = node.querySelector(".listCardTitle > .listCardLead > .listCardPush");
    const mark = node.querySelector(".listCardMeta > .listCardLead > .listCardMark");
    expect(text(push)).toBe("爆");
    expect(push.querySelector(".q1")).not.toBe(null);
    expect(text(mark)).toBe("+");
    expect(text(node.querySelector(".listCardTitle .listCardMain"))).toBe("□ 測試");
    expect(text(node.querySelector(".listCardInfo"))).not.toContain("爆");
    expect(text(node.querySelector(".listCardInfo"))).not.toContain("+");
  });

  // P55：原文標題前的「□」（readdoent 的 mark，cells [30,32)）在卡片上只佔寬度。
  describe("hideTitleBox（pref mobileCardHideTitleBox）", () => {
    // 作者欄 %-13.12s 佔滿 13 格 ⇒ mark 落在 cell 30（同 upstream 產的列表畫面）。
    const at30 = (mark) => row(seg(" 350024 + 2 6/14 "), seg("someone      "), seg(mark + " [心得] 手機卡片"));
    const title = (chars, hide) =>
      text(buildListCard({ chars, row: 5, kind: "article", hideTitleBox: hide, forceWidth: 16 }).node.querySelector(".listCardTitleText"));

    test("開著：「□」拿掉，標題從下一個字開始", () => {
      expect(title(at30("□"), true)).toBe("[心得] 手機卡片");
      expect(title(at30("□"), false)).toBe("□ [心得] 手機卡片");
    });

    test("R:／轉 帶資訊，照留", () => {
      expect(title(at30("R:"), true)).toBe("R: [心得] 手機卡片");
      expect(title(at30("轉"), true)).toBe("轉 [心得] 手機卡片");
    });

    test("「□」不在 mark 欄（標題自己裡面的 □）不動", () => {
      const c = row(seg(" 350024 + 2 6/14 "), seg("someone      "), seg("R: □□ 測試"));
      expect(title(c, true)).toBe("R: □□ 測試");
    });

    test("看板列表不受影響", () => {
      const c = row(seg("     12   Board    類別 ◎□ 中文敘述"));
      const { node } = buildListCard({ chars: c, row: 5, kind: "board", hideTitleBox: true, forceWidth: 16 });
      expect(text(node)).toContain("◎□ 中文敘述");
    });
  });

  test("外部契約：bbsrow/srow、data-list-*、data-row（游標底色靠它）", () => {
    const { node } = buildListCard({
      chars,
      row: 7,
      kind: "article",
      forceWidth: 16,
      listAuthor: "someone",
      listTitle: "[心得] 手機卡片測試",
      highlightClass: "b4",
    });
    expect(node.getAttribute("type")).toBe("bbsrow");
    expect(node.getAttribute("srow")).toBe("7");
    expect(node.getAttribute("data-list-author")).toBe("someone");
    expect(node.getAttribute("data-list-title")).toBe("[心得] 手機卡片測試");
    const body = node.querySelector(".listCardBody");
    expect(body.getAttribute("data-type")).toBe("bbsline");
    expect(body.getAttribute("data-row")).toBe("7");
    // 游標底色下在卡片本體 ⇒ 整張卡片上色
    expect(body.classList.contains("b4")).toBe(true);
  });

  test("已讀列帶 data-list-read（低亮由容器 class 決定），未讀列不帶", () => {
    const read = buildListCard({ chars, row: 1, kind: "article", forceWidth: 16, listRead: true }).node;
    const unread = buildListCard({ chars, row: 2, kind: "article", forceWidth: 16 }).node;
    expect(read.hasAttribute("data-list-read")).toBe(true);
    expect(unread.hasAttribute("data-list-read")).toBe(false);
  });

  // 次行縮字後 + 與 ~ 分不出來（使用者回報）：卡片依 cell 8 帶 data-list-mark，CSS 放大
  // 未讀標記、把 ~ 調暗一階（list_card_css.test.js 鎖 CSS 那半）。
  test("data-list-mark：+／M ＝ unread、~ ＝ updated、已讀與看板列表不帶", () => {
    const withMark = (m) =>
      row(seg(" 350024 "), seg(m), seg(" 5"), seg(" 6/14 "), seg("someone      "), seg("□ 測試"));
    const mark = (m, kind = "article") =>
      buildListCard({ chars: withMark(m), row: 1, kind, forceWidth: 16 }).node.getAttribute(
        "data-list-mark",
      );
    expect(mark("+")).toBe("unread");
    expect(mark("M")).toBe("unread");
    expect(mark("~")).toBe("updated");
    // bbs.c#readdoent：已標記（FILE_MARKED）的文章 isunread 0／1／2 分別是 m／M／=，
    // = 跟 ~ 一樣是「讀過但有新推文」。
    expect(mark("=")).toBe("updated");
    expect(mark(" ")).toBe(null);
    expect(mark("m")).toBe(null);
    expect(mark("+", "board")).toBe(null);
  });

  test("空白列（短板補到 bodyRows）仍是一張卡片（固定高才對得上捲動數學）", () => {
    const { node } = buildListCard({ chars: row(seg("")), row: 9, kind: "article", forceWidth: 16 });
    expect(node.classList.contains("listCard")).toBe(true);
    expect(node.querySelectorAll(".listCardLine").length).toBe(LIST_CARD_LINES);
    expect(text(node).trim()).toBe("");
  });
});

describe("buildListCard：看板列表（board.c#brdlist_renderer 欄位）", () => {
  // %7d 序號 [0,7)、隱板字 [7]、未讀 [8,10)、板名 [10,23)、類別 [23,28)、◎ [28,30)、
  // 敘述 [30,64)、人氣 [64,67)、板主 [67,80)
  const brd = row(
    seg("     12  "),
    seg(" "),
    seg("Gossiping    "),
    seg("綜合 "),
    seg("◎"),
    seg("[八卦]沒有開放政問" + " ".repeat(16)), // 18 + 16 ＝ %-34.34s
    seg("爆!"),
    seg("mod1/mod2"),
  );

  test("第一行板名・類別＋人氣；第二行敘述＋板主", () => {
    const { node } = buildListCard({ chars: brd, row: 3, kind: "board", forceWidth: 16 });
    const title = text(node.querySelector(".listCardTitle"));
    const meta = text(node.querySelector(".listCardMeta"));
    expect(title).toContain("Gossiping");
    expect(title).toContain("綜合");
    expect(text(node.querySelector(".listCardPopularity"))).toBe("爆!");
    expect(meta).toContain("[八卦]沒有開放政問");
    expect(text(node.querySelector(".listCardBM"))).toBe("mod1/mod2");
  });

  // 回歸：游標列 cell 0 的 `>`（labelListCursor）不是空白剪不掉，連同 %7d 補白留在
  // 序號前 ⇒ 游標那張卡片整行右移（「>   102   SYSOP」對上「101   Shadowverse」）。
  test("游標列：記號進固定寬游標欄，序號欄與非游標列同形", () => {
    const cur = row(
      seg(">   102  "),
      seg(" "),
      seg("SYSOP        "),
      seg("本站 "),
      seg("◎"),
      seg("被盜帳號發廣告" + " ".repeat(20)),
      seg("  2"),
      seg("站長"),
    );
    const other = row(
      seg("    101  "),
      seg(" "),
      seg("Shadowverse  "),
      seg("線上 "),
      seg("◎"),
      seg("[闇影詩章]" + " ".repeat(24)),
      seg("   "),
      seg("wen17"),
    );
    const a = buildListCard({ chars: cur, row: 3, kind: "board", forceWidth: 16 }).node;
    const b = buildListCard({ chars: other, row: 4, kind: "board", forceWidth: 16 }).node;
    expect(text(a.querySelector(".listCardInfo")).startsWith("102")).toBe(true);
    expect(text(b.querySelector(".listCardInfo")).startsWith("101")).toBe(true);
    expect(text(a.querySelector(".listCardCursor"))).toBe(">");
    expect(text(b.querySelector(".listCardCursor"))).toBe(" ");
    // 游標欄是標題行的第一個子節點，兩張卡片的欄位起點一致
    expect(a.querySelector(".listCardTitle").firstChild.className).toBe("listCardCursor");
    expect(b.querySelector(".listCardTitle").firstChild.className).toBe("listCardCursor");
  });

  test("文章列表游標列同理：記號不進序號欄", () => {
    const chars = listRow("someone", "□ 測試");
    chars[0].ch = ">";
    const { node } = buildListCard({ chars, row: 5, kind: "article", forceWidth: 16 });
    expect(text(node.querySelector(".listCardInfo")).startsWith("350024")).toBe(true);
    expect(text(node.querySelector(".listCardCursor"))).toBe(">");
  });

  describe("boardUnread（pref mobileBoardCardUnread）", () => {
    // 未讀 ˇ 在 [8,10)：序號 %7d＋隱板字一格後就是 ˇ。
    const board = (unread, bullet = "◎") =>
      row(
        seg("     12 "),
        seg(unread ? "ˇ" : "  "),
        seg("Gossiping    "),
        seg("綜合 "),
        seg(bullet),
        seg("[八卦]沒有開放政問" + " ".repeat(16)),
        seg("爆!"),
        seg("mod1/mod2"),
      );
    const card = (chars, on = true) =>
      buildListCard({ chars, row: 3, kind: "board", boardUnread: on, forceWidth: 16 }).node;

    test("有新文章：左欄是圓點、data-board-unread=new", () => {
      const n = card(board(true));
      expect(n.getAttribute("data-board-unread")).toBe("new");
      expect(n.querySelector(".listCardTitle .listCardLead .listCardUnreadDot")).not.toBe(null);
      expect(text(n.querySelector(".listCardTitle .listCardLead"))).toBe("");
    });

    test("沒有新文章：左欄空、data-board-unread=none", () => {
      const n = card(board(false));
      expect(n.getAttribute("data-board-unread")).toBe("none");
      expect(n.querySelector(".listCardUnreadDot")).toBe(null);
    });

    test("「◎」不畫，敘述照留", () => {
      const meta = text(card(board(true)).querySelector(".listCardMeta"));
      expect(meta).not.toContain("◎");
      expect(meta).toContain("[八卦]沒有開放政問");
    });

    test("目錄列（沒有 ◎）不動：不帶屬性、照原樣畫", () => {
      const dir = board(true, "  ");
      const n = card(dir);
      expect(n.hasAttribute("data-board-unread")).toBe(false);
      expect(n.querySelector(".listCardUnreadDot")).toBe(null);
      expect(n.outerHTML).toBe(card(dir, false).outerHTML);
    });

    test("開關關掉：照原樣（ˇ 與 ◎ 都在）", () => {
      const n = card(board(true), false);
      expect(n.hasAttribute("data-board-unread")).toBe(false);
      expect(text(n)).toContain("ˇ");
      expect(text(n)).toContain("◎");
    });

    test("文章列表不受影響", () => {
      const chars = listRow("someone", "□ 測試");
      const a = buildListCard({ chars, row: 5, kind: "article", boardUnread: true, forceWidth: 16 }).node;
      const b = buildListCard({ chars, row: 5, kind: "article", forceWidth: 16 }).node;
      expect(a.outerHTML).toBe(b.outerHTML);
    });
  });

  test("版型表的 cell 範圍前後相接、不重疊", () => {
    for (const kind of Object.keys(CARD_LAYOUT)) {
      const spans = [...layoutSpans(CARD_LAYOUT[kind].title), ...layoutSpans(CARD_LAYOUT[kind].meta)]
        .map(([a, b]) => [a, b])
        .sort((x, y) => x[0] - y[0]);
      for (let i = 1; i < spans.length; ++i)
        expect(spans[i][0]).toBeGreaterThanOrEqual(spans[i - 1][1]);
    }
  });
});

describe("cardSegment：邊界落在全形字中間時擴成完整的字", () => {
  test("起點是全形字的第二格 ⇒ 往前含進 lead byte", () => {
    const chars = row(seg("ab"), seg("中文"));
    // 「中」佔 [2,4)，從 3 開始切
    expect(text(cardSegment(chars, 3, 6, 16, 0))).toBe("中文");
  });

  test("行尾空白剪掉；全空白回 null", () => {
    expect(text(cardSegment(row(seg("abc")), 0, 20, 16, 0))).toBe("abc");
    expect(cardSegment(row(seg("")), 0, 20, 16, 0)).toBe(null);
  });
});

describe("ScreenController：只在 enhance.listCards 時畫卡片", () => {
  const LINES = [
    row(seg("看板《Test》")),
    row(seg("  編號     日 期  作 者        文  章  標  題")),
    row(seg("")),
    listRow("alice", "□ 第一篇"),
    listRow("bob", "□ 第二篇"),
    row(seg(" 文章選讀  (y)回應(X)推文")),
  ];
  const props = (listCards) => ({
    lines: LINES,
    enableLinkInlinePreview: false,
    enableLinkHoverPreview: false,
    enhance: {
      pageState: 2,
      listEasyReading: true,
      easyReading: true,
      listCards,
      listScroll: { bodyStart: 3, viewportPx: 320, scrollable: true },
    },
  });

  test("卡片模式：body 列變卡片，header／footer 不在視口裡", () => {
    const m = mountScreen(props("article"));
    const view = m.container.querySelector(".listBodyView");
    const cards = view.querySelectorAll(":scope > .listCard");
    expect(cards.length).toBe(2);
    expect(cards[0].getAttribute("srow")).toBe("3");
    expect(text(cards[1].querySelector(".listCardAuthor")).trim()).toBe("bob");
    expect(m.container.querySelectorAll(":scope > .listCard").length).toBe(0);
  });

  // 看板名在 App Bar、動作在底部導覽（docs/mobile.md「收起終端機標頭／狀態列」）。
  test("卡片模式：header 三列與 footer 收起，DOM 契約（srow／data-row）保留", () => {
    const m = mountScreen(props("article"));
    for (const r of [0, 1, 2, 5]) {
      const n = m.container.querySelector(`:scope > [type="bbsrow"][srow="${r}"]`);
      expect(n.classList.contains("mobileCollapsedRow")).toBe(true);
      expect(n.querySelector(`[data-type="bbsline"][data-row="${r}"]`)).not.toBe(null);
      expect(n.textContent).toBe("");
    }
  });

  test("桌機（沒有 listCards）：一張卡片都沒有、header／footer 照畫", () => {
    const m = mountScreen(props(undefined));
    expect(m.container.querySelectorAll(".listCard").length).toBe(0);
    expect(m.container.querySelectorAll(".mobileCollapsedRow").length).toBe(0);
    expect(m.container.textContent).toContain("看板《Test》");
  });

  // 回歸（tap 卡片偶爾落空）：卡片的底色下在整張卡片本體、不吃 col，所以點擊範圍讓
  // col > 0 時也只能搬 class，不准重畫。重畫會換掉手指下那張卡片，而觸控 tap 的
  // mouseup 會移動 hover 底色 ⇒ Chromium 不發 click。真 tap 的守護見
  // tests/e2e/offline/mobile_list_cards.offline.spec.js「畫面上有選取時 tap 卡片」。
  test("卡片模式移動游標底色（col > 0）：不換任何卡片節點，class 搬到新卡片", () => {
    const m = mountScreen(props("article"));
    const nodes = () =>
      Array.from(m.container.querySelectorAll('.listBodyView > .listCard, .listBodyView .listCardBody'));
    const lit = () =>
      Array.from(m.container.querySelectorAll(".listCardBody.b2")).map((n) => n.getAttribute("data-row"));
    const before = nodes();
    m.controller.setCursorHighlight({ row: 3, cls: "b2", col: 17 });
    expect(lit()).toEqual(["3"]);
    m.controller.setCursorHighlight({ row: 4, cls: "b2", col: 17 });
    expect(lit()).toEqual(["4"]);
    expect(nodes()).toEqual(before);
    // 快取與 DOM 同步：同一批列重畫一次，DOM 與從頭畫的一致。
    m.update(props("article"));
    const fresh = mountScreen(props("article"));
    fresh.controller.setCursorHighlight({ row: 4, cls: "b2", col: 17 });
    expect(m.container.querySelector(".listBodyView").innerHTML).toBe(
      fresh.container.querySelector(".listBodyView").innerHTML
    );
  });

  // 回歸（tap 卡片偶爾落空，第二輪）：上一條只守「col 不變」。畫面原本**沒有底色**
  // （NO_HIGHLIGHT 的 col 是 0，例如鍵盤底色關掉、游標列捲出序列）時，第一下 tap 的
  // mouseup 把 hover 底色從無變有（col 17）⇒ 舊條件走重畫，手指下那張卡片被換掉，
  // click 不發。斷言用 toBe 比**節點身分**（toEqual 只比結構，重建的節點也會過）。
  test("卡片模式從「沒有底色」到有底色（col > 0）：同一個節點，不重畫", () => {
    const m = mountScreen(props("article"));
    const card = (r) => m.container.querySelector(`.listBodyView > .listCard[srow="${r}"]`);
    const before = [card(3), card(4)];
    m.controller.setCursorHighlight({ row: 4, cls: "b2", col: 17 });
    expect(card(3)).toBe(before[0]);
    expect(card(4)).toBe(before[1]);
    expect(card(4).querySelector(".listCardBody").classList.contains("b2")).toBe(true);
    // 回到沒有底色也一樣只搬 class。
    m.controller.setCursorHighlight(null);
    expect(card(4)).toBe(before[1]);
    expect(m.container.querySelectorAll(".listCardBody.b2").length).toBe(0);
  });

  // 往上補頁在序列前面插入卡片：已經在畫面上的卡片（可能正在手指下）不准被換掉。
  test("卡片模式往上補頁：既有卡片同一個節點，列號跟著位移", () => {
    const older = listRow("zed", "□ 更早的一篇");
    const stable = (lines) => {
      const p = props("article");
      return { ...p, lines, enhance: { ...p.enhance, rowIdentityStable: true } };
    };
    const m = mountScreen(stable(LINES));
    const card = (r) => m.container.querySelector(`.listBodyView > .listCard[srow="${r}"]`);
    const before = [card(3), card(4)];
    const grown = [...LINES.slice(0, 3), older, ...LINES.slice(3)];
    m.update(stable(grown));
    expect(card(4)).toBe(before[0]);
    expect(card(5)).toBe(before[1]);
    expect(card(4).querySelector(".listCardBody").getAttribute("data-row")).toBe("4");
    const fresh = mountScreen(stable(grown));
    expect(m.container.querySelector(".listBodyView").innerHTML).toBe(
      fresh.container.querySelector(".listBodyView").innerHTML
    );
  });

  // 上面那條的真實版本：term_view 會帶 functionKeyRows＝[1, 最後一列]（footer_keys.functionKeyRows），
  // 序列一變長最後一列的列號就跟著變。它曾經整串進 annotationsKey ⇒ 補頁還沒到上限之前，
  // 每補一頁 key 都不同、整份序列（手機約 300 張卡片）重建，手指下那張也被換掉。
  test("卡片模式往上補頁（帶功能鍵列）：序列變長也沿用既有卡片", () => {
    const older = listRow("zed", "□ 更早的一篇");
    const stable = (lines) => {
      const p = props("article");
      return {
        ...p,
        lines,
        enhance: { ...p.enhance, rowIdentityStable: true, functionKeyRows: [1, lines.length - 1], onFunctionKey: noopFnKey },
      };
    };
    const m = mountScreen(stable(LINES));
    const card = (r) => m.container.querySelector(`.listBodyView > .listCard[srow="${r}"]`);
    const before = [card(3), card(4)];
    const grown = [...LINES.slice(0, 3), older, ...LINES.slice(3)];
    m.update(stable(grown));
    expect(card(4)).toBe(before[0]);
    expect(card(5)).toBe(before[1]);
    const fresh = mountScreen(stable(grown));
    expect(m.container.innerHTML).toBe(fresh.container.innerHTML);
  });

  test("同一批列物件切換卡片模式 ⇒ 節點重建（listCards 進 annotationsKey）", () => {
    const m = mountScreen(props(undefined));
    m.update(props("article"));
    expect(m.container.querySelectorAll(".listBodyView > .listCard").length).toBe(2);
    m.update(props(undefined));
    expect(m.container.querySelectorAll(".listCard").length).toBe(0);
  });

  test("切「□」開關 ⇒ 同一批列物件重畫（listCardHideTitleBox 進 annotationsKey）", () => {
    const lines = LINES.slice();
    lines[3] = row(seg(" 350024 + 2 6/14 "), seg("alice        "), seg("□ 第一篇"));
    const p = (hide) => {
      const base = props("article");
      return { ...base, lines, enhance: { ...base.enhance, listCardHideTitleBox: hide } };
    };
    const firstTitle = (m) => text(m.container.querySelector(".listCardTitleText"));
    const m = mountScreen(p(false));
    expect(firstTitle(m)).toBe("□ 第一篇");
    m.update(p(true));
    expect(firstTitle(m)).toBe("第一篇");
  });

  test("切看板新文章開關 ⇒ 同一批列物件重畫（listCardBoardUnread 進 annotationsKey）", () => {
    const lines = LINES.slice();
    lines[3] = row(
      seg("     12 "),
      seg("ˇ"),
      seg("Gossiping    "),
      seg("綜合 "),
      seg("◎"),
      seg("[八卦]沒有開放政問"),
    );
    const p = (on) => {
      const base = props("board");
      return { ...base, lines, enhance: { ...base.enhance, listCardBoardUnread: on } };
    };
    const dots = (m) => m.container.querySelectorAll(".listCardUnreadDot").length;
    const m = mountScreen(p(false));
    expect(dots(m)).toBe(0);
    m.update(p(true));
    expect(dots(m)).toBe(1);
    m.update(p(false));
    expect(dots(m)).toBe(0);
  });
});

describe("列表 session 的卡片換算（mobile_layout）", () => {
  test("卡片模式一筆佔 LIST_CARD_ROWS 列（兩行＋間距）；PgDn 翻一屏放得下的筆數", () => {
    expect(LIST_CARD_ROWS).toBe(3);
    expect(listRowSpan(false)).toBe(1);
    expect(listRowSpan(true)).toBe(LIST_CARD_ROWS);
    expect(listPageRows(20, false)).toBe(20);
    expect(listPageRows(20, true)).toBe(Math.floor(20 / LIST_CARD_ROWS));
    expect(listPageRows(21, true)).toBe(Math.floor(21 / LIST_CARD_ROWS));
    expect(listPageRows(1, true)).toBe(1);
  });

});

// 兩個列表 session 的捲動數學只靠 _rowHeight（每筆等高）與 _pageRows（PgUp/PgDn）。
// 看板列表沒有錄製素材可跑 e2e，這裡是它唯一的卡片換算守護。
describe.each([
  ["ListSession", ListSession],
  ["BoardListSession", BoardListSession],
])("%s 的卡片換算", (_, Session) => {
  const fake = (listCards) => ({
    _view: { chh: 15, listCards },
    _termBuf: { rows: 24 },
    _bodyRows: Session.prototype._bodyRows,
    headerRows: Session.prototype.headerRows,
  });

  test("_rowHeight：卡片＝LIST_CARD_ROWS × chh，一般＝chh", () => {
    expect(Session.prototype._rowHeight.call(fake(false))).toBe(15);
    expect(Session.prototype._rowHeight.call(fake(true))).toBe(15 * LIST_CARD_ROWS);
  });

  // 卡片模式 header／footer 收起，視口吃下整個 24 列（listViewportGeometry）。
  test("_pageRows：卡片一次翻 floor(rows/LIST_CARD_ROWS) 筆；_bodyRows（抓頁單位）不變", () => {
    expect(Session.prototype._pageRows.call(fake(false))).toBe(20);
    expect(Session.prototype._pageRows.call(fake(true))).toBe(Math.floor(24 / LIST_CARD_ROWS));
    expect(Session.prototype._bodyRows.call(fake(true))).toBe(20);
  });

  // 實錄（47 列、chh≈15.62、我的最愛 27 個看板）：短清單
  // 補白照桌機補到 bodyRows（43 筆）⇒ 卡片 43×39≈1677px ≫ 視口 734px ⇒ 清單下面一大塊
  // 空白也捲得到（scrollHeight 1679、maxScrollTop 945）。卡片只補到一個視口放得下的筆數。
  test("_maxScrollTop：短清單卡片不因補白多出可捲距離", () => {
    const chh = 734 / 47;
    const cardH = chh * LIST_CARD_ROWS;
    const s = {
      ...fake(true),
      _view: { chh, listCards: true },
      _termBuf: { rows: 47 },
      _rowHeight: Session.prototype._rowHeight,
      _pageRows: Session.prototype._pageRows,
      _sequence: () => new Array(27).fill(0),
      _sequenceLength: () => 27,
      _screen: () => ({ getListViewportPx: () => 734 }),
    };
    expect(Session.prototype._maxScrollTop.call(s)).toBeCloseTo(27 * cardH - 734, 3);
    s._sequence = () => new Array(5).fill(0);
    s._sequenceLength = () => 5;
    expect(Session.prototype._maxScrollTop.call(s)).toBe(0);
  });
});

describe("listFillRows（短清單補白筆數，term_view 補列與 session 捲動數學同源）", () => {
  test("格線：bodyRows（rows-4）；卡片：一個視口放得下的筆數", () => {
    expect(listFillRows({ rows: 24, headerRows: 3, cards: false })).toBe(20);
    expect(listFillRows({ rows: 47, headerRows: 3, cards: false })).toBe(43);
    expect(listFillRows({ rows: 47, headerRows: 3, cards: true })).toBe(Math.floor(47 / LIST_CARD_ROWS));
    expect(listFillRows({ rows: 47, headerRows: 3, cards: true }) * LIST_CARD_ROWS).toBeLessThanOrEqual(47);
  });
});

describe("listViewportGeometry（term_view／clientToPos／_pageRows 同源）", () => {
  test("格線：header 下面 rows-4 列；卡片：從頂端起整個高", () => {
    expect(listViewportGeometry({ rows: 24, headerRows: 3, cards: false })).toEqual({
      bodyTopRows: 3,
      viewportRows: 20,
    });
    expect(listViewportGeometry({ rows: 24, headerRows: 3, cards: true })).toEqual({
      bodyTopRows: 0,
      viewportRows: 24,
    });
  });

  // 卡片上下的間距（.listCard 的 padding-block）也是那張卡片：一張卡片 3em 裡有 0.6em 是間距，
  // 舊版只認本體 ⇒ 每五下 tap 就有一下落在間距、底色移過去卻不開文（debug 錄製留痕
  // listTap outcome 'not-card'、target 'listCard'）。原生 App 的清單整列都點得到。
  // 視口外的留白（header／footer 收起後的 .main）照舊不開。
  test("isListCardTarget：整張卡片（含上下間距）都算，視口外的留白不算", () => {
    document.body.innerHTML =
      '<div class="main"><div class="listBodyView"><span class="listCard" id="card">' +
      '<span class="listCardBody"><span class="listCardLine" id="line">x</span></span>' +
      '</span></div><span id="blank">x</span></div>';
    expect(isListCardTarget(document.getElementById("line"))).toBe(true);
    expect(isListCardTarget(document.querySelector(".listCardBody"))).toBe(true);
    expect(isListCardTarget(document.getElementById("card"))).toBe(true);
    expect(isListCardTarget(document.getElementById("blank"))).toBe(false);
    expect(isListCardTarget(document.querySelector(".main"))).toBe(false);
    expect(isListCardTarget(null)).toBe(false);
    document.body.innerHTML = "";
  });

  // real-input: tests/e2e/offline/mobile_list_cards.offline.spec.js（觸控連點 tap 卡片）
  test("isTouchCardMultiTap：只有觸控的第二下（detail ≥ 2）落在卡片（含間距）／大按鈕才擋選字", () => {
    document.body.innerHTML =
      '<div class="main"><div class="listBodyView"><span class="listCard" id="card">' +
      '<span class="listCardBody"><span class="listCardLine" id="line">x</span></span>' +
      '</span></div><div data-menu-row="5"><span id="menu">x</span></div><span id="blank">x</span></div>';
    const at = (id, over) => ({ detail: 2, pointerType: "touch", target: document.getElementById(id), ...over });
    expect(isTouchCardMultiTap(at("line"))).toBe(true);
    expect(isTouchCardMultiTap(at("menu"))).toBe(true);
    expect(isTouchCardMultiTap(at("line", { detail: 3 }))).toBe(true);
    expect(isTouchCardMultiTap(at("card"))).toBe(true);
    // 第一下、滑鼠雙擊（原生選字不准擋）、筆、卡片以外：都不擋。
    expect(isTouchCardMultiTap(at("line", { detail: 1 }))).toBe(false);
    expect(isTouchCardMultiTap(at("line", { pointerType: "mouse" }))).toBe(false);
    expect(isTouchCardMultiTap(at("line", { pointerType: null }))).toBe(false);
    expect(isTouchCardMultiTap(at("blank"))).toBe(false);
    document.body.innerHTML = "";
  });
});
