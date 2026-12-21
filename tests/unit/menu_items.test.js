// 選單畫面判定（menu_items.js）：上半的 ANSI 圖／心情點播不可以被當成選單項
// （回歸：滑鼠移到 art 上會上底色、點下去送 ↑↓＋Enter 到別的項）；子選單（個人設定區…）
// 的標題列舉不完，靠狀態列（menu.c#show_status_bar，指紋＝string_util.parseListRow）認。
import { parseMenuItemRow, isMenuScreen, menuLabelParts } from "../../src/js/menu_items";
import {
  MAIN_MENU_ROWS,
  MAIN_MENU_ITEM_ROWS,
  MAIN_MENU_STATUS,
  SUBMENU_ROWS,
  SUBMENU_ITEM_ROWS,
} from "./fixtures/main_menu_rows";

const itemRows = (rows) =>
  rows.map((t, i) => (parseMenuItemRow(t) ? i : -1)).filter((i) => i >= 0);

test("主選單錄製畫面：只有 row 13–22 是選單項（含游標列），art／心情點播／分隔線都不是", () => {
  expect(itemRows(MAIN_MENU_ROWS)).toEqual(MAIN_MENU_ITEM_ROWS);
});

test("子選單：快捷鍵可以是數字（2FA），(X) 後面接什麼都行", () => {
  expect(itemRows(SUBMENU_ROWS)).toEqual(SUBMENU_ITEM_ROWS);
  expect(parseMenuItemRow(SUBMENU_ROWS[19])).toEqual({ key: "2" });
  expect(parseMenuItemRow(SUBMENU_ROWS[16])).toEqual({ key: "M" });
});

test("快捷鍵取 (X) 裡的字元", () => {
  expect(parseMenuItemRow(MAIN_MENU_ROWS[14])).toEqual({ key: "F" });
  expect(parseMenuItemRow(MAIN_MENU_ROWS[22])).toEqual({ key: "G" });
});

test("UF_CURSOR_LEGACY 的 ● 游標（stuff.c#cursor_show 寫 STR_CURSOR2）也認得", () => {
  expect(parseMenuItemRow(" ".repeat(20) + "●(F)avorite     【 我 的 最愛 】")).toEqual({
    key: "F",
  });
});

test("空列、非字串、行中出現的 (X) 都不是選單項", () => {
  expect(parseMenuItemRow(" ".repeat(80))).toBe(null);
  expect(parseMenuItemRow(undefined)).toBe(null);
  expect(parseMenuItemRow("│   功德經 (節錄)│")).toBe(null);
  expect(parseMenuItemRow("   1   + (A) 標題")).toBe(null);
});

// menu.c#adbanner：動態看板／點歌寫在 row 1～FILMROW(11)（move(1,0) 起 out_lines 11 列），
// 選單項從 menu_row(12) 以下才開始（menu.c#decide_menu_row）。別人寫的動態看板某一行剛好
// 以「(A)」開頭時，只看列文字形狀會被當成選單項 ⇒ 可點、上底色、手機變大按鈕，點下去送
// ↑↓＋Enter 落到別的項目（選單上下會繞）。帶列號時 row 1～11 一律不是選單項。
describe("動態看板區（row 1～11）不是選單項", () => {
  const BANNER_LINE = "   (A) 動態看板活動：留言抽獎";

  test("同一段文字在動態看板區不算、在選單區算", () => {
    for (let r = 1; r <= 11; ++r) expect(parseMenuItemRow(BANNER_LINE, r)).toBe(null);
    expect(parseMenuItemRow(BANNER_LINE, 12)).toEqual({ key: "A" });
    expect(parseMenuItemRow(BANNER_LINE, 14)).toEqual({ key: "A" });
  });

  test("錄製畫面的動態看板換成 (X) 開頭的行，選單項列不變", () => {
    const rows = MAIN_MENU_ROWS.slice();
    rows[3] = BANNER_LINE;
    rows[11] = "  (1) 點歌給你";
    const items = rows.map((t, i) => (parseMenuItemRow(t, i) ? i : -1)).filter((i) => i >= 0);
    expect(items).toEqual(MAIN_MENU_ITEM_ROWS);
  });
});

describe("isMenuScreen", () => {
  test("主選單：標題就夠", () => {
    expect(isMenuScreen(1, MAIN_MENU_ROWS[0], "")).toBe(true);
  });

  // 狀態列指紋沿用 string_util.parseListRow（setPageState 判子選單用的同一個），
  // 兩種格式各自的細節在 string_util.test.js；這裡只鎖「接上了」。
  test("子選單：標題不在白名單，靠狀態列（新格式，剪掉線上人數）", () => {
    expect(isMenuScreen(1, SUBMENU_ROWS[0], SUBMENU_ROWS[23])).toBe(true);
    expect(isMenuScreen(1, SUBMENU_ROWS[0], "")).toBe(false);
  });

  test("子選單：舊格式狀態列（線上實測位元組，帳號為佔位）也認得", () => {
    expect(
      isMenuScreen(
        1,
        "【工具程式】",
        "9/10周四 17:09 [ 射手時 ]    線上25809人,我是bbsuser001,呼叫器開啟          (h)說明",
      ),
    ).toBe(true);
  });

  test("子選單標題配上非選單的狀態列 ⇒ 不是", () => {
    expect(
      isMenuScreen(1, SUBMENU_ROWS[0], " 文章選讀  (y)回應(X)推文(^X)轉錄 (=[]<>)相關主題 "),
    ).toBe(false);
  });

  test("分類看板根目錄：同一個狀態列，但它是看板列表", () => {
    expect(isMenuScreen(1, "【分類看板】                     批踢踢實業坊", MAIN_MENU_STATUS)).toBe(false);
    expect(isMenuScreen(1, "【看板列表】", MAIN_MENU_STATUS)).toBe(false);
  });

  test("pageState 不是 1 ⇒ 不是", () => {
    expect(isMenuScreen(2, MAIN_MENU_ROWS[0], MAIN_MENU_STATUS)).toBe(false);
  });
});

// P68 手機主功能表卡片：選單項拆成中文名稱／英文名稱。寫法取自 mbbsd/menu.c 各選單表。
describe("menuLabelParts", () => {
  const split = (s) => menuLabelParts(s[0], s.slice(1));
  test.each([
    ["Announce     【 精華公佈欄 】", "精華公佈欄", "Announce"],
    ["Favorite     【 我 的 最愛 】", "我的最愛", "Favorite"],
    ["Goodbye         離開，再見… ", "離開，再見…", "Goodbye"],
    ["Users List     列出註冊名單", "列出註冊名單", "Users List"],
    ["Leave message 留言給小主人", "留言給小主人", "Leave message"],
    ["ILicense       GNU 使用執照", "GNU 使用執照", "ILicense"],
    ["My Files      【個人檔案】 (名片,簽名檔...)", "個人檔案 (名片,簽名檔...)", "My Files"],
    ["Week          《本週五十大熱門話題》", "《本週五十大熱門話題》", "Week"],
    ["2FA           設定兩階段認證", "設定兩階段認證", "2FA"],
    ["2FA           設定兩步驟驗證", "設定兩步驟驗證", "2FA"],
    ["Register      帳號認證", "帳號認證", "Register"],
    ["1CChessFight    象棋邀局 ", "象棋邀局", "1CChessFight"],
    ["0Give        給其他人Ptt幣", "給其他人Ptt幣", "0Give"],
  ])("%s", (raw, name, en) => {
    expect(split(raw)).toEqual({ name, en });
  });

  test("拆不出中文 ⇒ null（卡片照原樣）", () => {
    expect(split("Quit Game")).toBe(null);
    expect(split("Xyz           ")).toBe(null);
    expect(split("Xyz        【  】")).toBe(null);
    expect(menuLabelParts("A", undefined)).toBe(null);
  });
});
