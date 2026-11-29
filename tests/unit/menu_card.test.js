// @unit-env browser
// 手機主功能表大按鈕（docs/mobile.md「Phase 5」）：
//   - enhance.menuCards 時選單項列畫成按鈕（render/menu_card.js），ANSI 圖／標題／狀態列
//     照舊是格線列，選單項之後的空白列收起來；DOM 契約（bbsrow/srow、bbsline/data-row）保留；
//   - 桌機（沒有 menuCards）一列都不換；
//   - CSS 高度／字級與常數一致；
//   - 點按鈕由 DOM 目標取列（data-menu-row），送「移游標＋Enter」；點 art 什麼都不送；
//   - `.main` 撐到可視高（mobileMenuLayout）。
// real-input: tests/e2e/offline/mobile_main_menu.offline.spec.js
import { mountScreen, unmountAll } from "./helpers/mount_screen";
import {
  MENU_CARD_PX,
  buildMenuCard,
  menuCardParts,
} from "../../src/render/menu_card";
import {
  MOBILE_ROW_FONT_PX,
  menuCardTargetRow,
  mobileMenuLayout,
} from "../../src/js/mobile_layout";
import { App } from "../../src/js/pttchrome";
import { acquireWire } from "../../src/js/wire_lease";
import mainCss from "../../src/css/main.css?raw";
import {
  MAIN_MENU_ROWS,
  MAIN_MENU_ITEM_ROWS,
  MAIN_MENU_CURSOR_ROW,
  SUBMENU_ROWS,
  SUBMENU_ITEM_ROWS,
} from "./fixtures/main_menu_rows";

afterEach(() => {
  unmountAll();
  vi.restoreAllMocks();
});

const NORMAL = {
  fg: 7,
  bg: 0,
  blink: false,
  equals(o) {
    return !!o && o.fg === this.fg && o.bg === this.bg && o.blink === this.blink;
  },
};

const line = (str) =>
  str.split("").map((c) => ({
    ch: c,
    isLeadByte: false,
    isStartOfURL: () => false,
    isEndOfURL: () => false,
    getFullURL: () => null,
    getColor: () => NORMAL,
  }));

// 錄製畫面 row 0–22 ＋ 4 列空白 ＋ 狀態列（內容用佔位，不含帳號）＝ 28 列。
const STATUS = " 主選單   某節日   10/9 週五 13:31 | someone | 線上1人      (h)說明  ";
const ROWS = [...MAIN_MENU_ROWS, ...Array(4).fill(" ".repeat(80)), STATUS];
const LINES = ROWS.map(line);

function render(menuCards) {
  return mountScreen({
    lines: LINES,
    enableLinkInlinePreview: false,
    enableLinkHoverPreview: false,
    enhance: { pageState: 1, menuCards },
  });
}

const rowNode = (s, r) => s.container.querySelector(`[type="bbsrow"][srow="${r}"]`);

describe("render：menuCards", () => {
  test("選單項列是按鈕，其餘不是", () => {
    const s = render(true);
    const cards = Array.from(s.container.querySelectorAll(".menuCard")).map((n) =>
      Number(n.getAttribute("data-menu-row")),
    );
    expect(cards).toEqual(MAIN_MENU_ITEM_ROWS);
    for (let r = 0; r <= 12; ++r) expect(rowNode(s, r).classList.contains("menuCard")).toBe(false);
  });

  // P68：中文名稱為主、英文名稱小字放右邊，拿掉【】與對齊空白。英文名稱前的快捷鍵照原生
  // 畫成青色粗體「(F)」（原生畫面看得到的資訊不藏）。
  test("按鈕內容：中文名稱＋英文名稱（快捷鍵照原生 (F)）；游標記號不進按鈕", () => {
    const s = render(true);
    const card = rowNode(s, MAIN_MENU_CURSOR_ROW);
    expect(card.querySelector(".menuCardName").textContent).toBe("我的最愛");
    expect(card.querySelector(".menuCardEn").textContent).toBe("(F)avorite");
    expect(card.querySelector(".menuCardEn .menuCardKey").textContent).toBe("(F)");
    expect(card.textContent).not.toContain(">");
    expect(card.textContent).not.toContain("【");
  });

  test("主選單每一顆的中文名稱", () => {
    const s = render(true);
    const names = Array.from(s.container.querySelectorAll(".menuCardName")).map(
      (n) => n.textContent,
    );
    expect(names).toEqual([
      "精華公佈欄",
      "我的最愛",
      "分組討論區",
      "私人信件區",
      "休閒聊天區",
      "個人設定區",
      "系統資訊區",
      "娛樂與休閒",
      "編特別名單",
      "離開，再見…",
    ]);
  });

  test("主選單每一顆的英文名稱都帶原生快捷鍵 (X)", () => {
    const s = render(true);
    const ens = Array.from(s.container.querySelectorAll(".menuCardEn")).map(
      (n) => n.textContent,
    );
    expect(ens).toEqual([
      "(A)nnounce",
      "(F)avorite",
      "(C)lass",
      "(M)ail",
      "(T)alk",
      "(U)ser",
      "(X)yz",
      "(P)lay",
      "(N)amelist",
      "(G)oodbye",
    ]);
    for (const n of s.container.querySelectorAll(".menuCardEn")) {
      expect(n.firstChild.classList.contains("menuCardKey")).toBe(true);
    }
  });

  test("拆不出中文的項目照原樣畫 (X)desc", () => {
    const card = buildMenuCard({ chars: line("                      (Q)uit Game"), row: 14 }).node;
    expect(card.querySelector(".menuCardKey").textContent).toBe("(Q)");
    expect(card.querySelector(".menuCardDesc").textContent).toBe("uit Game");
    expect(card.querySelector(".menuCardName")).toBe(null);
  });

  test("DOM 契約：bbsrow/srow ＋ bbsline/data-row", () => {
    const s = render(true);
    for (const r of MAIN_MENU_ITEM_ROWS) {
      const body = rowNode(s, r).querySelector('[data-type="bbsline"]');
      expect(body.getAttribute("data-row")).toBe(String(r));
    }
  });

  test("選單項之後的空白列收起來", () => {
    const s = render(true);
    for (let r = 23; r <= 26; ++r)
      expect(rowNode(s, r).classList.contains("menuBlankRow")).toBe(true);
    expect(rowNode(s, 27).classList.contains("menuBlankRow")).toBe(false);
  });

  // 標題已在 App Bar、按鍵在底部導覽（docs/mobile.md「收起終端機標頭／狀態列」）。
  test("標題列（第 0 列）與狀態列（末列）收起，DOM 契約（srow／data-row）保留", () => {
    const s = render(true);
    for (const r of [0, 27]) {
      const n = rowNode(s, r);
      expect(n.classList.contains("mobileCollapsedRow")).toBe(true);
      expect(n.getAttribute("type")).toBe("bbsrow");
      expect(n.querySelector(`[data-type="bbsline"][data-row="${r}"]`)).not.toBe(null);
      expect(n.textContent).toBe("");
    }
  });

  test("游標底色下在按鈕本體", () => {
    const s = render(true);
    s.controller.setCursorHighlight({ row: 16, cls: "b4", col: 8 });
    expect(rowNode(s, 16).querySelector(".menuCardBody").classList.contains("b4")).toBe(
      true,
    );
  });

  test("子選單（個人設定區）一樣：選單項是按鈕，數字快捷鍵也算", () => {
    const s = mountScreen({
      lines: SUBMENU_ROWS.map(line),
      enableLinkInlinePreview: false,
      enableLinkHoverPreview: false,
      enhance: { pageState: 1, menuCards: true },
    });
    const cards = Array.from(s.container.querySelectorAll(".menuCard"));
    expect(cards.map((n) => Number(n.getAttribute("data-menu-row")))).toEqual(
      SUBMENU_ITEM_ROWS,
    );
    expect(cards[6].querySelector(".menuCardEn").textContent).toBe("(2)FA");
    expect(cards[6].querySelector(".menuCardKey").textContent).toBe("(2)");
    expect(cards[6].querySelector(".menuCardName").textContent).toBe("設定兩階段認證");
    expect(cards[3].querySelector(".menuCardName").textContent).toBe(
      "個人檔案 (名片,簽名檔...)",
    );
    // 狀態列（「回到上層」那一列）收起；標題列同樣
    expect(rowNode(s, 23).classList.contains("mobileCollapsedRow")).toBe(true);
    expect(rowNode(s, 0).classList.contains("mobileCollapsedRow")).toBe(true);
  });

  test("桌機（沒有 menuCards）一列都不換", () => {
    const s = render(undefined);
    expect(s.container.querySelector(".menuCard")).toBe(null);
    expect(s.container.querySelector(".menuBlankRow")).toBe(null);
  });
});

test("menuCardParts：不是選單項回 null", () => {
  expect(menuCardParts(LINES[3])).toBe(null);
  expect(menuCardParts(LINES[22])).toEqual({
    key: "G",
    desc: "oodbye         離開，再見…",
    label: { name: "離開，再見…", en: "Goodbye" },
  });
});

test("動態看板區（row 1～11）以 (X) 開頭的行不變成按鈕（menu.c#adbanner）", () => {
  const banner = line("   (A) 動態看板活動：留言抽獎");
  expect(buildMenuCard({ chars: banner, row: 3 })).toBe(null);
  expect(buildMenuCard({ chars: banner, row: 11 })).toBe(null);
  expect(buildMenuCard({ chars: banner, row: 14 })).not.toBe(null);
});

test("CSS 高度／字級與常數一致", () => {
  const card = mainCss.match(/span\.menuCard \{([^}]*)\}/)[1];
  expect(card).toContain(`height: ${MENU_CARD_PX}px;`);
  const body = mainCss.match(/\.menuCard \.menuCardBody \{([^}]*)\}/)[1];
  expect(body).toContain(`font-size: ${MOBILE_ROW_FONT_PX}px;`);
});

test("menuCardTargetRow：按鈕內任何子元素都取得到列，按鈕外 -1", () => {
  const card = buildMenuCard({ chars: LINES[15], row: 15 }).node;
  document.body.appendChild(card);
  expect(menuCardTargetRow(card.querySelector(".menuCardEn"))).toBe(15);
  expect(menuCardTargetRow(card.querySelector(".menuCardName"))).toBe(15);
  expect(menuCardTargetRow(card)).toBe(15);
  expect(menuCardTargetRow(document.body)).toBe(-1);
  expect(menuCardTargetRow(null)).toBe(-1);
  card.remove();
});

describe("mobileMenuLayout", () => {
  test("可視高比格線高 ⇒ 撐滿、貼頂", () => {
    expect(
      mobileMenuLayout({ innerHeight: 780, bottomInset: 48, chh: 10, rows: 45 }),
    ).toEqual({ height: 732, marginTop: 0 });
  });

  test("可視高不夠 ⇒ 退回格線規則", () => {
    expect(
      mobileMenuLayout({ innerHeight: 300, bottomInset: 0, chh: 10, rows: 45 }),
    ).toEqual({ height: 460, marginTop: 0 });
  });

  test("頂部 App Bar：撐滿兩條 bar 之間、貼在 App Bar 下面", () => {
    expect(
      mobileMenuLayout({ innerHeight: 780, bottomInset: 48, topInset: 48, chh: 10, rows: 45 }),
    ).toEqual({ height: 684, marginTop: 48 });
  });
});

// App.mouse_click 的 menuCards 分支。
function makeApp({ cur_y = MAIN_MENU_CURSOR_ROW, leftClick = true } = {}) {
  const app = Object.create(App.prototype);
  app.modalShown = false;
  app.CmdHandler = { getAttribute: () => "0", setAttribute: () => {} };
  app.buf = {
    useMouseBrowsing: true,
    listRenderMode: "native",
    pageState: 1,
    cols: 80,
    rows: 28,
    cur_y,
    onMouse_move: vi.fn(),
    dismissTarget: vi.fn(() => null),
    isPromptPending: vi.fn(() => false),
    mouseAction: "none",
    mouseActionRow: -1,
  };
  app.view = { _send: vi.fn(), menuCards: true, flashListHint: vi.fn(), _essenceCardsNow: () => false, _classRootCardsNow: () => false };
  app.conn = { isConnected: true };
  app.mouseButtons = {
    onMouseDown: vi.fn(),
    onMouseUp: vi.fn(),
    syncFromButtons: vi.fn(),
  };
  app.aidNavigation = { active: false };
  app.setDblclickTimer = vi.fn();
  // 格子座標刻意給錯的列：分支若偷用 clientToPos 會送錯。
  app.clientToPos = vi.fn(() => ({ col: 40, row: 3 }));
  app.mouseGates = vi.fn(() => ({
    leftClick,
    clickRange: true,
    serverReport: false,
    wheel: true,
  }));
  app.activeListSession = vi.fn(() => null);
  app.onMouse_click = vi.fn();
  app.setInputAreaFocus = vi.fn();
  app.checkClass = vi.fn(() => false);
  app._onUploadLayer = vi.fn(() => false);
  vi.spyOn(window, "getSelection").mockReturnValue({
    isCollapsed: true,
    toString: () => "",
  });
  return app;
}

const click = (target) => ({
  button: 0,
  clientX: 100,
  clientY: 100,
  target,
  preventDefault: vi.fn(),
  stopPropagation: vi.fn(),
});

describe("App.mouse_click：手機主選單按鈕", () => {
  test("點 (M) 按鈕 ⇒ 從游標列往下移兩列＋Enter（不經 clientToPos）", () => {
    const app = makeApp();
    const card = buildMenuCard({ chars: LINES[16], row: 16 }).node;
    document.body.appendChild(card);
    app.mouse_click(click(card.querySelector(".menuCardName")));
    expect(app.view._send).toHaveBeenCalledWith("\x1b[B\x1b[B\r");
    expect(app.onMouse_click).not.toHaveBeenCalled();
    card.remove();
  });

  test("點游標所在那顆 ⇒ 只送 Enter", () => {
    const app = makeApp();
    const card = buildMenuCard({ chars: LINES[14], row: 14 }).node;
    document.body.appendChild(card);
    app.mouse_click(click(card));
    expect(app.view._send).toHaveBeenCalledWith("\r");
    card.remove();
  });

  test("點按鈕以外（縮小的 ANSI 圖）⇒ 什麼都不送，也不落到格子座標那條", () => {
    const app = makeApp();
    const art = document.createElement("span");
    document.body.appendChild(art);
    app.mouse_click(click(art));
    expect(app.view._send).not.toHaveBeenCalled();
    expect(app.onMouse_click).not.toHaveBeenCalled();
    art.remove();
  });

  // 輸入欄已到、卡片還沒重畫的那一下：↑↓⏎ 會打進 PTT 的輸入欄。
  test("PTT 在問東西（isPromptPending）⇒ 點按鈕什麼都不送", () => {
    const app = makeApp();
    app.buf.isPromptPending = vi.fn(() => true);
    const card = buildMenuCard({ chars: LINES[16], row: 16 }).node;
    document.body.appendChild(card);
    app.mouse_click(click(card.querySelector(".menuCardName")));
    expect(app.view._send).not.toHaveBeenCalled();
    card.remove();
  });

  test("序列化操作在途（佔著線路）⇒ 點按鈕不插鍵、出提示", () => {
    const app = makeApp();
    acquireWire(app, "menuCardTest", "處理中，請稍候…", 0);
    const card = buildMenuCard({ chars: LINES[16], row: 16 }).node;
    document.body.appendChild(card);
    app.mouse_click(click(card.querySelector(".menuCardName")));
    expect(app.view._send).not.toHaveBeenCalled();
    expect(app.view.flashListHint).toHaveBeenCalled();
    card.remove();
  });
});
