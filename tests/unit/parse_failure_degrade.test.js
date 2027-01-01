// @unit-env browser
// 「解析失敗 ⇒ 降級原生」的高可用守護。
//
// 列表好讀／看板列表平滑捲動／文章好讀／跳過進板畫面這類功能會**接管或改寫 PTT 的
// 原生畫面行為**，它們靠畫面指紋判斷「現在是哪一種畫面」。PTT 改版或我們解錯時，
// 唯一可接受的結果是：認不出 ⇒ 不接管、不送鍵、照原生畫面顯示（使用者照樣能用）；
// 已接管中認不出 ⇒ 切回原生。絕不能是「認錯 ⇒ 送錯鍵／畫錯清單」。
//
// 兩半：
//   1. 真實畫面（C_Chat、LoL）× 一組「改版／解錯」突變 ⇒ 每個分類器都必須回「不是我的」
//   2. session 層：idle 收到認不出的幀不 engage、不送命令；active 收到 ⇒ functionMode
//      （原生鏡像）
//
// 另含 LoL 回歸：看板描述太長時 server 會整段省略「看板《LoL》」
// （vtuikit.c#vs_draw_header `szmid + szright > w ⇒ szright = 0`），曾被誤判成
// 非文章列表 ⇒ 永遠停在原生（2026-10-09 錄製檔）。
import cchat from "./fixtures/replay/cchat-list.page.json";
import lol from "./fixtures/replay/lol-list-no-board-name.page.json";
import {
  ListSession,
  classifyListScreen,
  isJumpParkedListScreen,
} from "../../src/js/list_session";
import {
  ARCHIVE_LIST,
  boardNameFromKey,
  isArticleListTitleRow,
  parseBoardKey,
  parseBoardName,
  rowHasTitle,
} from "../../src/js/screen_titles";
import {
  boardListContextKind,
  classifyBoardListScreen,
} from "../../src/js/board_list_parse";
import { boardNoteDecision } from "../../src/js/board_note_skip";
import {
  boardMarkReadTargetFromFacts,
  boardJumpLanded,
} from "../../src/js/board_mark_read";
import { boardFavTargetFromFacts, boardFavResponse } from "../../src/js/board_fav_toggle";
import { markReadPromptShown } from "../../src/js/mark_all_read";
import { parseRawModeFromPrefRow, pmorePrefScreenSeen, rawModePrefRowVisible } from "../../src/js/pmore_pref";
import { classifyCardScreen } from "../../src/js/user_card";
import { landedOnBoard } from "../../src/js/aid_navigation";
import { functionModeExitDecision } from "../../src/js/easy_reading";
import { parseStatusRow } from "../../src/js/string_util";
import { parseHelpMenuScreen, HelpMenuController } from "../../src/js/help_menu";
import { HELP_FAV_PAGE1 } from "./fixtures/help_menu_rows";
import { isMenuScreen } from "../../src/js/menu_items";
import { MAIN_MENU_ROWS, MAIN_MENU_STATUS, SUBMENU_ROWS } from "./fixtures/main_menu_rows";
import { isMailListRows, parseMailRow, isMailboxOverLimitNotice, isMailKeyHintRow } from "../../src/js/mail_list";
import { classifyPushScreen, parseContentDenied } from "../../src/js/push_screen";
import { isSearchPromptFrame } from "../../src/js/article_search";
import { isChatWindowScreen } from "../../src/js/waterball_reply";
import { chatWindowRows, chatRoomRows } from "./fixtures/chat_window_rows";
import { MAIL_LIST_ROWS, MAIL_HEADER_ROW, MAIL_ITEM_ROWS } from "./fixtures/mail_list_rows";
import { isMenuUnderWaterball } from "../../src/js/waterball_row";
import { isEditorFooter } from "../../src/js/screen_captions";
import { classifyPostEditScreen, colorCells, lockDoc } from "../../src/js/post_edit_doc";
import editorFx from "./fixtures/ptt_src_screens/editor.json";
import { canConfirmDelete, favOrderPage, isMovePrompt } from "../../src/js/fav_order_doc";
import { isEssenceListRows, isEssenceMouseFooter, parseEssenceRow } from "../../src/js/essence_list";
import { ESSENCE_ROWS, ESSENCE_HEADER_ROW_INDEX, ESSENCE_ITEM_ROWS } from "./fixtures/essence_rows";
import { isClassRootRows, parseClassRootRow } from "../../src/js/class_root";
import { CLASS_ROOT_ROWS, CLASS_ROOT_ITEM_ROWS } from "./fixtures/class_root_rows";
import { listPushTarget, listPushFactsOf } from "../../src/js/list_push";
import searchRefineFx from "./fixtures/ptt_src_screens/search_refine.json";
import boardListFx from "./fixtures/ptt_src_screens/board_list.json";
import mailListFx from "./fixtures/ptt_src_screens/mail_list.json";
import essenceFx from "./fixtures/ptt_src_screens/essence.json";
import classListFx from "./fixtures/ptt_src_screens/class_list.json";
import { TermBuf } from "../../src/js/term_buf";
import { AnsiParser } from "../../src/js/ansi_parser";
import { u2b } from "../../src/js/string_util";
import pushFx from "./fixtures/ptt_src_screens/push.json";
import pushAgainFx from "./fixtures/ptt_src_screens/push_again.json";
import postInfoFx from "./fixtures/ptt_src_screens/post_info.json";
import modernCommentsFx from "./fixtures/ptt_src_screens/modern_comments.json";
import modernCommentsOpBareFx from "./fixtures/ptt_src_screens_legacy/modern_comments_6b8e3151.json";
import { annotateComment, ModernCommentThread, parseModernCommentHeader } from "../../src/js/comment_parse";
import { cellWidth } from "./helpers/modern_comment_rows";
import waterballOfoLegacyFx from "./fixtures/ptt_src_screens_legacy/waterball_ofo_c161c6c.json";
import { promptPanelFromBuf } from "../../src/js/prompt_choices";
import { loadBig5Tables } from "./helpers/load_big5_tables";

const LISTS = {
  "C_Chat（24 列，有《板名》）": {
    rows: cchat.pageScreens[0],
    curX: 1,
    curY: 3,
  },
  "LoL（28 列，《板名》被省略）": {
    rows: lol.pageScreens[0],
    curX: lol.cursor.curX,
    curY: lol.cursor.curY,
  },
};

function listFacts(src, overrides = {}) {
  const rowTexts = src.rows.slice();
  return {
    rowTexts,
    rows: rowTexts.length,
    curX: src.curX,
    curY: src.curY,
    row0Reversed: true,
    row2Reversed: true,
    ...overrides,
  };
}

// 「PTT 改版／我們解錯」的模擬。每一條都只動一個指紋要素，其餘維持真實畫面。
const LIST_MUTATIONS = {
  "標題列改版（沒有【板主】也沒有《板名》）": (f) => {
    f.rowTexts[0] = " 批踢踢實業坊 新版標題列 ";
  },
  "標題列沒反白": (f) => {
    f.row0Reversed = false;
  },
  "表頭「編號」改名": (f) => {
    f.rowTexts[2] = f.rowTexts[2].replace("編號", "序號");
  },
  "表頭沒反白": (f) => {
    f.row2Reversed = false;
  },
  "底列 caption 改版": (f) => {
    f.rowTexts[f.rows - 1] = " 新版列表  (y)回應 (X)推文 ";
  },
  "底列還沒畫（半繪）": (f) => {
    f.rowTexts[f.rows - 1] = "";
  },
  "條目列格式改版（編號解不出來）": (f) => {
    for (let i = 3; i <= f.rows - 2; ++i)
      f.rowTexts[i] = "  ＃" + i + "  某作者  某標題";
  },
  "整頁往下錯一列（多了一列公告）": (f) => {
    f.rowTexts.splice(1, 0, "  [公告] 新版功能說明");
    f.rowTexts.length = f.rows;
  },
  "游標停在底列（PTT 在等輸入）": (f) => {
    f.curY = f.rows - 1;
  },
  "游標停在列中（prompt 疊在列表上）": (f) => {
    f.curX = 30;
  },
  "游標停在表頭": (f) => {
    f.curY = 1;
  },
};

function mutated(src, mutate) {
  const f = listFacts(src);
  mutate(f);
  return f;
}

// ---------------------------------------------------------------------------
// LoL 回歸（純函式）
// ---------------------------------------------------------------------------

describe("看板身分鍵：「看板《X》」被 server 省略也認得出文章列表", () => {
  const lolRow0 = lol.pageScreens[0][0];

  test("錄製檔確實沒有《板名》（素材自我檢查）", () => {
    expect(parseBoardName(lolRow0)).toBeNull();
  });

  test("LoL 真實畫面 → clean-list，身分鍵＝整條標題列", () => {
    const cls = classifyListScreen(listFacts(LISTS["LoL（28 列，《板名》被省略）"]));
    expect(cls.kind).toBe("clean-list");
    expect(cls.boardName).toBe(lolRow0.trim());
  });

  test("身分鍵不是真板名：不可拿去 `s` 跳板", () => {
    expect(boardNameFromKey(parseBoardKey(lolRow0))).toBeNull();
    expect(boardNameFromKey(parseBoardKey(cchat.pageScreens[0][0]))).toBe("C_Chat");
  });

  test("不同板的身分鍵不同（不可把兩板的編號混進同一個緩衝）", () => {
    const other = "【板主:someone】[閒聊] 另一個描述很長很長很長很長很長很長的看板";
    expect(parseBoardKey(other)).not.toBe(parseBoardKey(lolRow0));
  });

  test("突變：右段被省略、描述含《X》⇒ 不可把描述的《》當板名（退回身分鍵，不送 `s`）", () => {
    const mutated = lolRow0.trimEnd() + "《NotABoard》";
    expect(parseBoardName(mutated)).toBeNull();
    expect(boardNameFromKey(parseBoardKey(mutated))).toBeNull();
    expect(isArticleListTitleRow(mutated)).toBe(true);
  });

  test("突變：C_Chat 標題列的描述插入《》⇒ 板名仍取列尾的 看板《C_Chat》", () => {
    const row0 = cchat.pageScreens[0][0];
    const mutated = row0.replace(/】(\s*)/, "】$1《描述》");
    expect(mutated).not.toBe(row0);
    expect(boardNameFromKey(parseBoardKey(mutated))).toBe("C_Chat");
  });

  test("currBM 的兩種形狀（板主:xxx、徵求中）與截斷的 `..` 都認", () => {
    expect(isArticleListTitleRow("【徵求中】[測試] 很長的描述")).toBe(true);
    expect(isArticleListTitleRow("【板主:aaa/bbb/c..】很長的描述")).toBe(true);
  });

  test("其他【】標題不是文章列表", () => {
    for (const t of ["【主功能表】 批踢踢實業坊", "【分類看板】", "【精華文章】", "【 設定 】"])
      expect(isArticleListTitleRow(t)).toBe(false);
    expect(isArticleListTitleRow("")).toBe(false);
    expect(isArticleListTitleRow(null)).toBe(false);
  });

  test("跳號落點（底列空）也認得出 LoL", () => {
    const f = listFacts(LISTS["LoL（28 列，《板名》被省略）"]);
    f.rowTexts[f.rows - 1] = "";
    expect(isJumpParkedListScreen(f)).toBe(true);
  });

  test("看板列表 session 認得出「進到 LoL 了」（否則 Enter 進板的交易永遠等不到落地）", () => {
    expect(boardListContextKind(listFacts(LISTS["LoL（28 列，《板名》被省略）"]))).toBe(
      "article-list"
    );
  });

  test("deep link 跳板：LoL 沒有板名可比也算落地；有板名就照比", () => {
    const lolCls = classifyListScreen(listFacts(LISTS["LoL（28 列，《板名》被省略）"]));
    expect(landedOnBoard(lolCls, "lol")).toBe(true);
    const cchatCls = classifyListScreen(listFacts(LISTS["C_Chat（24 列，有《板名》）"]));
    expect(landedOnBoard(cchatCls, "c_chat")).toBe(true);
    expect(landedOnBoard(cchatCls, "lol")).toBe(false);
    // 不是乾淨列表（prompt／半繪）一律不算落地
    expect(landedOnBoard({ ...lolCls, kind: "transient" }, "lol")).toBe(false);
  });

  test("跳過進板畫面：LoL 列表半繪（底列空、游標在底列）不得被當成公告送 ←（會離板）", () => {
    const f = listFacts(LISTS["LoL（28 列，《板名》被省略）"]);
    f.rowTexts[f.rows - 1] = "";
    f.curY = f.rows - 1;
    f.curX = 0;
    expect(boardNoteDecision(f).action).toBe("wait");
  });
});

// ---------------------------------------------------------------------------
// 1. 分類器：改版／解錯 ⇒ 一律「不是我的」
// ---------------------------------------------------------------------------

describe("文章列表指紋：真實畫面通過，任一要素壞掉就不接管", () => {
  for (const [name, src] of Object.entries(LISTS)) {
    test(`${name}：原樣 → clean-list（突變測試的對照組）`, () => {
      expect(classifyListScreen(listFacts(src)).kind).toBe("clean-list");
    });

    test.each(Object.entries(LIST_MUTATIONS))(`${name}：%s → 不是 clean-list`, (_m, mutate) => {
      expect(classifyListScreen(mutated(src, mutate)).kind).not.toBe("clean-list");
    });

    // 看名片：退回列表了沒有。只有底列空著的那一張也算（舊版跳號後就長那樣）。
    test.each(Object.entries(LIST_MUTATIONS))(`${name}：%s → 看名片不當成退回列表`, (m, mutate) => {
      const kindOf = (f) => classifyCardScreen({ ...f, kind: classifyListScreen(f).kind }).kind;
      expect(kindOf(listFacts(src))).toBe("list");
      expect(kindOf(mutated(src, mutate)) === "list").toBe(m === "底列還沒畫（半繪）");
    });
  }
});

describe("看板列表指紋：認不出就不 engage", () => {
  const pad7 = (n) => String(n).padStart(7, " ");
  const brdRow = (n) => pad7(n) + "  " + ("B" + n).padEnd(13, " ") + "綜合  ｜閒聊｜ 測試看板";
  const base = () => {
    const rowTexts = [
      "【看板列表】 批踢踢實業坊",
      "[←][q]回上層 [↑↓]選擇",
      "   編號   看  板       類別   中   文   敘   述               人氣 板   主",
    ];
    for (let i = 0; i < 20; ++i) rowTexts.push(brdRow(i + 1));
    rowTexts.push("  選擇看板    (a)增加看板 (s)進入已知板名 (y)列出全部 (v/V)已讀/未讀");
    return { rowTexts, rows: 24, curX: 0, curY: 3 };
  };

  test("對照組：我的最愛 → 可 engage", () => {
    expect(classifyBoardListScreen(base()).engageable).toBe(true);
  });

  test.each([
    ["標題改版", (f) => (f.rowTexts[0] = " 看板總覽 ")],
    ["底列 caption 改版", (f) => (f.rowTexts[23] = " 新版選單 (a)加入 ")],
    ["底列還沒畫", (f) => (f.rowTexts[23] = "")],
    ["表頭改名", (f) => (f.rowTexts[2] = f.rowTexts[2].replace("編號", "序號"))],
    [
      "條目格式改版（編號解不出來）",
      (f) => {
        for (let i = 3; i <= 22; ++i) f.rowTexts[i] = "  ＃" + i + " 某看板";
      },
    ],
  ])("%s → 不可 engage", (_n, mutate) => {
    const f = base();
    mutate(f);
    const brd = classifyBoardListScreen(f);
    expect(!!(brd && brd.engageable)).toBe(false);
  });

  // 右鍵／長按「<板名> 設為已讀」（board_mark_read.js）：`v` 只作用在真游標那一列、沒有
  // 確認 ⇒ 目標認不出就不給選單項；跳號落地認不出就不送 `v`。
  test("對照組：設為已讀的目標與跳號落地都認得出", () => {
    expect(boardMarkReadTargetFromFacts(base(), 7)).toEqual({ num: 5, name: "B5" });
    expect(boardJumpLanded({ ...base(), curY: 7 }, { num: 5, name: "B5" })).toBe(true);
  });

  test.each([
    ["標題改版", (f) => (f.rowTexts[0] = " 看板總覽 ")],
    ["底列 caption 改版", (f) => (f.rowTexts[23] = " 新版選單 (a)加入 ")],
    ["表頭改名", (f) => (f.rowTexts[2] = f.rowTexts[2].replace("編號", "序號"))],
    ["條目格式改版", (f) => (f.rowTexts[7] = "  ＃5 某看板")],
  ])("設為已讀目標：%s → 不給", (_n, mutate) => {
    const f = base();
    mutate(f);
    expect(boardMarkReadTargetFromFacts(f, 7)).toBe(null);
  });

  test.each([
    ["游標停在列中（prompt 疊在列表上）", (f) => (f.curX = 30)],
    ["游標停在表頭", (f) => (f.curY = 1)],
    ["同編號換了看板（清單變動）", (f) => (f.rowTexts[7] = brdRow(5).replace("B5 ", "XX "))],
    ["底列還沒畫", (f) => (f.rowTexts[23] = "")],
  ])("設為已讀跳號落地：%s → 不送 v", (_n, mutate) => {
    const f = { ...base(), curY: 7 };
    mutate(f);
    expect(boardJumpLanded(f, { num: 5, name: "B5" })).toBe(false);
  });

  // 右鍵／長按「<板名> 加入／移出我的最愛」（board_fav_toggle.js，P112）：多一道「清單種類認得出」
  // （我的最愛的 m 會問刪除確認，分類看板不會）。認不出種類 ⇒ 不給選單項。
  test("對照組：加入／移出我的最愛的目標認得出", () => {
    expect(boardFavTargetFromFacts(base(), 7)).toEqual(
      expect.objectContaining({ num: 5, name: "B5" })
    );
  });

  test.each([
    ["標題改版", (f) => (f.rowTexts[0] = " 看板總覽 ")],
    ["底列指令提示全改版（分不出最愛／分類）", (f) => (f.rowTexts[23] = "  選擇看板    (s)進入已知板名 (v/V)已讀/未讀 ")],
    ["表頭改名", (f) => (f.rowTexts[2] = f.rowTexts[2].replace("編號", "序號"))],
    ["條目格式改版", (f) => (f.rowTexts[7] = "  ＃5 某看板")],
  ])("加入／移出我的最愛目標：%s → 不給", (_n, mutate) => {
    const f = base();
    mutate(f);
    expect(boardFavTargetFromFacts(f, 7)).toBe(null);
  });

  test.each([
    ["底列還沒畫", (f) => (f.rowTexts[23] = "")],
    ["游標停在列中（別的 prompt）", (f) => (f.curX = 30)],
    ["主功能表", (f) => (f.rowTexts[0] = "【主功能表】 批踢踢實業坊")],
  ])("m 之後的回應：%s → 認不出（不算落地）", (_n, mutate) => {
    const f = { ...base(), curY: 7 };
    mutate(f);
    expect(boardFavResponse(f)).toBe(null);
  });
});

describe("文章列表「設為全部已讀」：prompt 認不出就不送第二步", () => {
  const PROMPT = "設定所有文章 (U)未讀 (V)已讀 (W)前已讀後未讀 (Q)取消？[Q] ";
  const rows = (prompt) => {
    const r = new Array(24).fill("");
    r[22] = prompt;
    return r;
  };
  test("對照組：真 prompt 認得出", () => {
    expect(markReadPromptShown(rows(PROMPT))).toBe(true);
  });
  test.each([
    ["prompt 改字（沒有「設定所有文章」）", PROMPT.replace("設定所有文章", "設定文章")],
    ["選項改版（沒有 (V)已讀）", PROMPT.replace("(V)已讀", "(R)已讀")],
    ["prompt 還沒畫", ""],
    ["不在行首（文章標題引用了這段字）", "    123 +96 6/21 someone      [問題] " + PROMPT],
  ])("%s → 判否", (_n, prompt) => {
    expect(markReadPromptShown(rows(prompt))).toBe(false);
  });
});

describe("pmore 設定頁：認不出 ⇒ 不整篇重讀、不送數字鍵", () => {
  // 快速設定頁（pmore.c#pmore_QuickRawModePref）的真實三列，畫在 b_lines-2..b_lines。
  const quick = () => {
    const r = new Array(24).fill("");
    r[0] = " 作者  someuser (nick)                                            看板  Test   ";
    r[21] = " piaip's more: pmore 2007+ 快速設定 - 色彩(ANSI碼)顯示模式                      ";
    r[22] = " \\ 色彩顯示方式:         1*預設格式化內容 |2 原始ANSI控制碼 |3 純文字           ";
    r[23] = " ◆ 請調整設定 (1-3 可直接選定，\\可切換) 或其它任意鍵結束。     [按任意鍵繼續]  ";
    return r;
  };
  test("對照組：真實畫面認得出", () => {
    expect(pmorePrefScreenSeen(quick())).toBe(true);
    expect(rawModePrefRowVisible(quick())).toBe(true);
  });
  test.each([
    ["標題改版", (r) => (r[21] = " pmore 2026: 色彩顯示模式設定 ")],
    ["標題不在行首（內文引用）", (r) => (r[21] = "> " + r[21])],
    ["選項列改版", (r) => (r[22] = " [\\] 顯示模式: 1*預設 |2 原始 |3 純文字")],
    ["選項列還沒畫", (r) => (r[22] = "")],
    ["底列不是 vmsg（文章狀態列）", (r) => (r[23] = "  瀏覽 第 1/1 頁 (100%)  目前顯示: 第 01~20 行  (←)離開  ")],
    ["底列還沒畫（半繪）", (r) => (r[23] = "")],
  ])("%s → 判否", (_n, mutate) => {
    const r = quick();
    mutate(r);
    expect(pmorePrefScreenSeen(r)).toBe(false);
    expect(rawModePrefRowVisible(r)).toBe(false);
  });

  // 選中的色彩模式（開燈按鈕的狀態來源）：選項列認不出 ⇒ null（不更新記住的模式）。
  test("對照組：快速設定與完整設定的選項列都讀得出選中項", () => {
    expect(parseRawModeFromPrefRow(quick())).toBe(0);
    const full = quick();
    full[22] = " \\ 色彩顯示方式:          預設格式化內容 | 原始ANSI控制碼 |*純文字              ";
    expect(parseRawModeFromPrefRow(full)).toBe(2);
  });
  test.each([
    ["兩個都打星（半繪）", " \\ 色彩顯示方式:         1*預設格式化內容 |2*原始ANSI控制碼 |3 純文字"],
    ["沒有星號（還沒畫到）", " \\ 色彩顯示方式:         1 預設格式化內容 |2 原始ANSI控制碼 |3 純文字"],
    ["多一個選項（改版）", " \\ 色彩顯示方式:         1*預設 |2 原始 |3 純文字 |4 新模式"],
    ["少一個選項（截斷）", " \\ 色彩顯示方式:         1*預設格式化內容 |2 原始ANSI控制碼"],
  ])("選項列%s → null", (_n, row) => {
    const r = quick();
    r[22] = row;
    expect(parseRawModeFromPrefRow(r)).toBeNull();
  });
});

describe("文章好讀：狀態列認不出 ⇒ 不進好讀；functionMode 認不出 ⇒ 繼續原生", () => {
  const STATUS = "  瀏覽 第 1/8 頁 ( 12%)  目前顯示: 第 01~23 行  (y)回應(X%)推文(h)說明(←)離開 ";

  test("對照組：真狀態列解析得出來", () => {
    expect(parseStatusRow(STATUS)).not.toBeNull();
  });

  test.each([
    ["措辭改版", "  閱讀 第 1/8 頁 ( 12%)  顯示 第 01~23 行  (←)離開 "],
    ["數字欄位改版", "  瀏覽 第 一/八 頁  目前顯示: 第 一~二三 行  (←)離開 "],
    ["半繪（只畫到一半）", "  瀏覽 第 1/8 "],
    ["模式字不是瀏覽／實況", "  直播 第 1/8 頁 ( 12%)  目前顯示: 第 01~23 行  (←)離開 "],
    ["override 是沒見過的訊息", "  瀏覽 第 1/8 頁 ( 12%)  [不明訊息] (←)離開 "],
    ["空白", ""],
  ])("%s → null（pageState 不會變 3，好讀不接管）", (_n, row) => {
    expect(parseStatusRow(row)).toBeNull();
  });

  test.each([0, 5, 6])("functionMode 中落在認不出的畫面（pageState %i）→ stay 原生", (pageState) => {
    expect(
      functionModeExitDecision({ pageState, isStatusRow: false, curY: 23, lastRowNum: 23 })
    ).toBe("stay");
  });

  test("pageState 3 但游標不在狀態列（prompt 疊在文章上）→ stay，不得回好讀", () => {
    expect(
      functionModeExitDecision({ pageState: 3, isStatusRow: true, curY: 10, lastRowNum: 23 })
    ).toBe("stay");
  });
});

describe("說明選單好讀：認不出 ⇒ 不開彈窗、不送鍵（原生說明選單照常可用）", () => {
  const mutate = (i, text) => HELP_FAV_PAGE1.map((r, j) => (j === i ? text : r));
  const last = HELP_FAV_PAGE1.length - 1;

  test("對照組：真實畫面（我的最愛按 h）認得出", () => {
    expect(parseHelpMenuScreen(HELP_FAV_PAGE1)).not.toBeNull();
  });

  test.each([
    ["標題改版", mutate(0, "【我的最愛】                    說明 (Help)")],
    ["欄位列改版", mutate(1, "  快捷鍵                        功能")],
    ["footer 改版", mutate(last, " 說明  [第 1/2 頁] (Enter)執行  (q/←)離開")],
    ["項目列格式改版", mutate(3, "  [a/i] 增加看板                輸入看板名稱加入最愛")],
    ["半繪（底列還沒畫）", mutate(last, "")],
  ])("%s → 不接管", (_n, rows) => {
    expect(parseHelpMenuScreen(rows)).toBeNull();
    const sent = [];
    const ctrl = new HelpMenuController({}, null, { send: (b) => sent.push(b), enabled: () => true });
    ctrl.noteScreen(parseHelpMenuScreen(rows));
    expect(ctrl.phase).toBe("idle");
    expect(sent).toEqual([]);
  });
});

// 選單畫面（手機主功能表卡片、滑鼠點選單項、footer 鍵）：row 0 一定是 vs_draw_header 畫的
// 「【標題】」（mbbsd/vtuikit.c，VMSG_HEADER_PREFIX）。被別的東西蓋掉（一對一水球的「丟<id>:」
// 輸入列、半繪）⇒ 不是選單，照原生畫，不然卡片會把輸入列跟對象名單整個蓋住。
describe("選單畫面：row 0 不是【標題】⇒ 不是選單（手機卡片讓開）", () => {
  const status = MAIN_MENU_STATUS;
  test("對照組：主選單、子選單認得出", () => {
    expect(isMenuScreen(1, MAIN_MENU_ROWS[0], status)).toBe(true);
    expect(isMenuScreen(1, SUBMENU_ROWS[0], SUBMENU_ROWS[23])).toBe(true);
  });
  test.each([
    ["一對一水球輸入列（wmsg.c PROMPT_OFO）", "丟carol:"],
    ["一般水球輸入列（PROMPT_TO）", "訊息傳過去: "],
    ["半繪（row 0 還沒畫）", ""],
    ["標題前綴改版", "[主功能表]                     批踢踢實業坊"],
  ])("%s → 不是選單", (_n, row0) => {
    expect(isMenuScreen(1, row0, status)).toBe(false);
  });
});

describe("手機信件列表卡片：認不出 ⇒ 照舊格線（不畫卡片、點擊照原生）", () => {
  const mutate = (i, text) => MAIL_LIST_ROWS.map((r, j) => (j === i ? text : r));
  const last = MAIL_LIST_ROWS.length - 1;

  test("對照組：upstream 產的信件列表認得出、三封信都解得出", () => {
    expect(isMailListRows(MAIL_LIST_ROWS)).toBe(true);
    for (const y of MAIL_ITEM_ROWS) expect(parseMailRow(MAIL_LIST_ROWS[y])).not.toBeNull();
  });

  test.each([
    ["底列 caption 改版", mutate(last, " 郵件  (^P)寄信 (y)回信 (x)轉寄 (d)刪信       (←)離開 (h)說明  ")],
    ["欄位標題列改版", mutate(MAIL_HEADER_ROW, "  #      Date  From           Subject")],
    ["欄位標題列不見", mutate(MAIL_HEADER_ROW, " ".repeat(80))],
    ["半繪（底列還沒畫）", mutate(last, "")],
  ])("畫面指紋：%s → 不是信件列表", (_n, rows) => {
    expect(isMailListRows(rows)).toBe(false);
  });

  test.each([
    ["標題標記改版（□）", "     1 + 10/01 alice          □ 第一封信"],
    ["日期欄改版（沒有 /）", "     1 + 1001  alice          ◇ 第一封信"],
    ["編號欄不是數字", "     - + 10/01 alice          ◇ 第一封信"],
    ["沒有標題", "     1 + 10/01 alice"],
  ])("信件列：%s → 這一列不畫卡片", (_n, row) => {
    expect(parseMailRow(row)).toBeNull();
  });

  // P59：按鍵說明列（第 1 列）收起。認不出 ⇒ 照舊縮小格線（不藏任何字）。
  test("對照組：upstream 的按鍵說明列認得出", () => {
    expect(isMailKeyHintRow(MAIL_LIST_ROWS[1], 1)).toBe(true);
  });
  test.each([
    ["改成一般文字", "讀信請按右鍵，寄信請按 Ctrl+P"],
    ["夾了提示字", "[→]讀信 [z]信件夾 [~]資源回收筒 ★ 您有 3 封新信"],
    ["只剩兩項", "[→]讀信 [z]信件夾"],
    ["改用（鍵）括號", "(→)讀信 (z)信件夾 (~)資源回收筒 (/)搜尋"],
  ])("按鍵說明列：%s → 不收起", (_n, row) => {
    expect(isMailKeyHintRow(row, 1)).toBe(false);
  });
});

// 信箱超過上限的 vmsg（mail.c#chkmailbox／chkmailbox_tidy_limit）：認出來只會讓 AID 跳文／
// 一鍵登出「提早停手並說明」，認不出就照舊按到層數上限 —— 兩邊都不多送鍵。
describe("信箱超過上限提示：要素缺一就不認", () => {
  const WARN = " ◆ 您保存信件數目 132 超出上限 100, 請整理                    [按任意鍵繼續]";
  const TIDY = " ◆ 您保存信件數目 1600 遠超出上限 100, 請整理                 [按任意鍵繼續]";

  test("對照組：一般超額與遠超出上限兩種都認得", () => {
    expect(isMailboxOverLimitNotice(WARN)).toBe(true);
    expect(isMailboxOverLimitNotice(TIDY)).toBe(true);
  });

  test.each([
    ["沒有「請整理」", WARN.replace("請整理", "")],
    ["數字被拿掉", " ◆ 您保存信件數目 超出上限, 請整理"],
    ["只是文章標題提到超出上限", "   123 + 11/04 someone      □ 我的信箱超出上限怎麼辦"],
    ["空列", ""],
  ])("%s → 不認", (_n, row) => {
    expect(isMailboxOverLimitNotice(row)).toBe(false);
  });
});

// 推文被內容檢查擋下（contentcheck.c#content_alert，upstream 254a21b）：認出來 ⇒ 長推文停手說明；
// 兩要素（標題列＋底列 pressanykey）缺一就不認。理由本文是私有服務給的，不當要素。
describe("內容檢查擋下的整頁警告：要素缺一就不認", () => {
  const PAUSE = " ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄ 請按任意鍵繼續 ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄";
  const screen = (row0, last) => {
    const rows = Array(24).fill("");
    rows[0] = row0;
    rows[2] = "  疑似廣告內容";
    rows[23] = last;
    return rows;
  };

  test("對照組：真實版型認得，理由帶出來", () => {
    expect(parseContentDenied(screen("  內容檢查    未送出", PAUSE))).toBe("內容檢查未送出：疑似廣告內容");
  });

  test.each([
    ["標題列不是內容檢查", screen("  【板主:sysop】  內容檢查  看板《Test》", PAUSE)],
    ["沒有「未送出」", screen("  內容檢查", PAUSE)],
    ["底列不是 pressanykey（還在確認列）", screen("  內容檢查    未送出", "推 tester: 內容   確定[y/N]:")],
    ["底列是 ◆ 橫幅", screen("  內容檢查    未送出", " ◆ 請按任意鍵繼續     [按任意鍵繼續]")],
    ["文章內文第一列剛好寫著內容檢查未送出", screen(" 作者  bob   內容檢查 未送出", PAUSE)],
  ])("%s → 不認", (_n, rows) => {
    expect(parseContentDenied(rows)).toBeNull();
  });
});

// upstream db2e6d86：禁推板問板主要不要強制推文。認錯的代價是長推文中止（不送 y），
// 認不出就退回舊行為（等到逾時），兩邊都不會替使用者答 y。
describe("禁推板的強制推文詢問：要素缺一就不認", () => {
  const kindOf = (last) => {
    const rows = Array(24).fill("");
    rows[23] = last;
    return classifyPushScreen(rows, 24).kind;
  };
  test("對照組：bbs.c#recommend 的整句認得", () => {
    expect(kindOf("此板目前禁推，要以管理身份強制推文嗎？ [y/N]: ")).toBe("forceComment");
  });
  test.each([
    ["沒有 [y/N]", "此板目前禁推，要以管理身份強制推文嗎？"],
    ["字串被截斷", "此板目前禁推，要以管理身份 [y/N]: "],
    ["不在列首", "  此板目前禁推，要以管理身份強制推文嗎？ [y/N]: "],
  ])("%s → 不認", (_n, last) => {
    expect(kindOf(last)).not.toBe("forceComment");
  });
});

// 新留言系統的 Z 搜尋提示（read.c#ask_score_predicate）。認得 ⇒ 替使用者送 V 與數字；認錯的話
// 那幾個字會落在列表上變成指令。
describe("Z 搜尋的留言數／推噓數提示：要素缺一就不認", () => {
  const HINT = " [C留言數 V推噓數]: ";
  const recognised = (last, curY = 23) => {
    const rowTexts = Array(24).fill("");
    rowTexts[23] = last;
    return isSearchPromptFrame("push", { rowTexts, rows: 24, curY });
  };
  const REAL = "搜尋留言數高於多少的文章" + HINT;
  test("對照組：真實字串都認得", () => {
    expect(recognised(REAL)).toBe(true);
    expect(recognised("增加條件 推噓數" + HINT)).toBe(true);
  });
  test("游標不在底列 → 不認", () => {
    expect(recognised(REAL, 5)).toBe(false);
  });
  test.each([
    ["不在列首", "推 abc: " + REAL],
    ["換成別的條件", "搜尋價格高於多少的文章: "],
    ["增加別的條件", "增加條件 文章價格: "],
    ["只剩切換鍵", HINT],
  ])("%s → 不認", (_n, last) => {
    expect(recognised(last)).toBe(false);
  });
});

// 送出後等檔案鎖（post.c#comment_wait）。認得 ⇒ 什麼鍵都不送、繼續等結果；只看底列開頭那一句，
// 倒數的數字與尾巴不當要素（半途的一幀也要認得，認不出會被當成已送出）。
describe("等檔案鎖的等待列：不是這一列就不當成等待", () => {
  const kindOf = (last, above) => {
    const rows = Array(24).fill("");
    rows[23] = last;
    if (above) rows[22] = above;
    return classifyPushScreen(rows, 24).kind;
  };
  const REAL = "==> 檔案正被它人編輯中，等待完成: 5";
  test("對照組：真實字串與尾巴沒畫完的一幀都認得", () => {
    expect(kindOf(REAL)).toBe("busy");
    expect(kindOf("==> 檔案正被它人編輯中，")).toBe("busy");
  });
  test.each([
    ["不在底列", "", REAL],
    ["不在列首（內容裡剛好打了這句）", "推 tester: ==> 檔案正被它人編輯中，等待完成: 5"],
    ["沒有 ==>", "檔案正被它人編輯中，等待完成: 5"],
    ["換成別的訊息", "==> 檔案處理中，等待完成: 5"],
    ["結果橫幅", " ◆ 錯誤: 檔案正被它人編輯中，無法寫入。   [按任意鍵繼續]"],
  ])("%s → 不認", (_n, last, above) => {
    expect(kindOf(last, above)).not.toBe("busy");
  });
});

// chat.c 的訊息視窗／聊天室（透明輸入欄）。認得 ⇒ 滑鼠整幀不可點、替使用者送鍵的入口停手；
// 缺一個要素就不認 ⇒ 滑鼠照原本的規則（認錯會讓一般畫面整個點不動）。
describe("聊天訊息視窗／聊天室：要素缺一就不認", () => {
  const with_ = (rows, y, text) => {
    const r = rows.slice();
    r[y] = text;
    return r;
  };
  test("對照組：兩種都認得", () => {
    expect(isChatWindowScreen(chatWindowRows())).toBe(true);
    expect(isChatWindowScreen(chatRoomRows())).toBe(true);
  });
  const M = chatWindowRows();
  const R = chatRoomRows();
  test.each([
    ["訊息視窗：標題改名", with_(M, 0, M[0].replace("聊天訊息", "即時訊息"))],
    ["訊息視窗：標題只是開頭相同", with_(M, 0, " 聊天訊息區的公告")],
    ["訊息視窗：標題不在頂列", ["", ...M.slice(0, 23)]],
    ["訊息視窗：沒有分頁列", with_(M, 1, "")],
    ["訊息視窗：分頁列沒有「全部」", with_(M, 1, " [carol]  bob*   alice* ")],
    ["訊息視窗：輸入列上方沒有分隔線", with_(M, 21, "")],
    ["訊息視窗：分隔線換位置", with_(with_(M, 21, ""), 20, M[21])],
    ["聊天室：標題沒有房名", with_(R, 0, " 聊天室  話題: 閒聊")],
    ["聊天室：row 1 不是分隔線", with_(R, 1, " 全部  [carol] ")],
    ["聊天室：輸入列上方沒有分隔線", with_(R, 21, "")],
    ["文章內文貼了一份（底列是 pmore 狀態列）", with_(M, 23, "  瀏覽 第 2/3 頁 ( 66%)  目前顯示: 第 23~44 行  (h)說明 (←)離開 ")],
    ["編輯器裡貼了一份（底列是編輯文章）", with_(R, 23, " 編輯文章  (^Z/F1)說明 (^P/^G)插入符號/範本 (^X/^Q)離開║插入│aipr║  1:  1")],
    ["空畫面", Array(24).fill("")],
  ])("%s ⇒ 不認", (_n, rows) => {
    expect(isChatWindowScreen(rows)).toBe(false);
  });
});

// 單鍵 vkey 的 prompt（term_buf.promptKind）：認得 ⇒ 滑鼠與替使用者送鍵的入口停手；
// 缺一個要素就不認 ⇒ 照原本的規則（認錯會讓一般列表整個點不動）。
describe("promptKind 的評分選單：要素缺一就不認", () => {
  const kindOf = (last, above) => {
    loadBig5Tables();
    const buf = new TermBuf(80, 24);
    buf.setView({ update() {}, updateCursorPos() {}, refreshCursorVisibility() {}, blinkOn: false });
    buf.useMouseBrowsing = false;
    new AnsiParser(buf).feed(u2b((above ? "\x1b[23;1H" + above : "") + "\x1b[24;1H" + last));
    buf.notify();
    clearTimeout(buf.timerUpdate);
    if (buf._settleTimer) clearTimeout(buf._settleTimer);
    return buf.promptKind();
  };
  const REAL = "您覺得這篇文章 1.值得推薦(推) 2.不喜歡(噓) 0.取消評分 V.評分明細 [1]? ";
  test("對照組：有沒有噓、有沒有評分明細都認得", () => {
    expect(kindOf(REAL)).toBe("ratingMenu");
    expect(kindOf("您覺得這篇文章 1.值得推薦(推) 0.取消評分 [1]? ")).toBe("ratingMenu");
  });
  test.each([
    ["不在底列", "", REAL],
    ["不在列首（留言內容剛好打了這句）", "推 tester: " + REAL],
    ["開頭的問句改了", REAL.replace("您覺得這篇文章", "你覺得這篇文章")],
    ["評完分的橫幅", " ◆ 已推                                      [按任意鍵繼續]"],
  ])("%s → 不當成在等回答", (_n, last, above) => {
    expect(kindOf(last, above)).toBeNull();
  });
  test("沒有「0.取消評分」⇒ 退回型別選單（一樣不送鍵）", () => {
    expect(kindOf(REAL.replace("0.取消評分 ", ""))).toBe("typeMenu");
  });
});

// 多行文字區的提示列只是一行字：文章內容、列表都可能剛好有 ⇒ 還要游標在它下面、底列不是已知的狀態列。
describe("promptKind 的多行文字區：要素缺一就不認", () => {
  const PROMPT = "請輸入留言 (Enter換行, ^Y刪行, ^X送出, ^C取消)";
  const STATUS = "  瀏覽 第 1/2 頁 ( 50%)  目前顯示: 第 01~23 行  (y)回應(X%)推文(h)說明(←)離開 ";
  const kindOf = ({ prompt = PROMPT, last = " 留言 ", cursor = "22;17" } = {}) => {
    loadBig5Tables();
    const buf = new TermBuf(80, 24);
    buf.setView({ update() {}, updateCursorPos() {}, refreshCursorVisibility() {}, blinkOn: false });
    buf.useMouseBrowsing = false;
    new AnsiParser(buf).feed(u2b(`\x1b[21;1H${prompt}\x1b[22;1Htestuser: 第一行\x1b[24;1H${last}\x1b[${cursor}H`));
    buf.notify();
    clearTimeout(buf.timerUpdate);
    if (buf._settleTimer) clearTimeout(buf._settleTimer);
    return buf.promptKind();
  };
  test("對照組：留言／推文兩種字樣都認得", () => {
    expect(kindOf()).toBe("textArea");
    expect(kindOf({ prompt: PROMPT.replace("留言", "推文") })).toBe("textArea");
  });
  // 同一個 vtextarea 的其他用途（檢舉理由、修改留言、投票意見、預設提示）。
  const OTHERS = [
    PROMPT.replace("留言", "檢舉理由"),
    PROMPT.replace("請輸入留言", "請編輯留言內容"),
    PROMPT.replace("留言", "內容"),
    "請問您對這次投票有什麼寶貴的意見？(最多三行) (Enter換行, ^Y刪行, ^X送出)",
  ];
  test.each(OTHERS)("對照組：%s 也認得，但不當成留言流程", (prompt) => {
    expect(kindOf({ prompt, last: " 檢舉理由 " })).toBe("textArea");
    const rows = Array(24).fill("");
    rows[20] = prompt;
    rows[23] = " 檢舉理由 ";
    expect(classifyPushScreen(rows, 24).kind).toBe("other");
  });
  test.each(
    OTHERS.flatMap((p) => [
      ["提示列不在列首", { prompt: "→ tester: " + p }],
      ["按鍵說明改字", { prompt: p.replace("^X送出", "^X完成") }],
      ["按鍵說明後面還有字", { prompt: p + "。" }],
      ["單行輸入的提示", { prompt: p.replace(/\(Enter.*$/, "(Tab/Ctrl-I 改為多行)") }],
      ["游標在提示列上面", { prompt: p, cursor: "5;1" }],
      ["底列是閱讀狀態列", { prompt: p, last: STATUS, cursor: "24;80" }],
      ["底列是列表底列", { prompt: p, last: " 文章選讀  (y)回應(X)推文(^X)轉錄 " }],
    ]),
  )("其他用途：%s ⇒ 不認（%o）", (_n, o) => {
    expect(kindOf(o)).toBeNull();
  });
  test.each([
    ["提示列不在列首", { prompt: "推 tester: " + PROMPT }],
    ["提示列改字", { prompt: PROMPT.replace("^X送出", "^X完成") }],
    ["游標不在文字區裡（在提示列上面）", { cursor: "5;1" }],
    ["文章內容剛好有這一行（底列是閱讀狀態列）", { last: STATUS, cursor: "24;80" }],
    ["列表底列還在", { last: " 文章選讀  (y)回應(X)推文(^X)轉錄 " }],
  ])("%s ⇒ 不認", (_n, o) => {
    expect(kindOf(o)).toBeNull();
  });
});

describe("promptKind 的舊版一對一水球名單：要素缺一就不認", () => {
  const kindWith = (mutate) => {
    loadBig5Tables();
    const fx = waterballOfoLegacyFx;
    const buf = new TermBuf(fx.cols, fx.rows);
    buf.setView({ update() {}, updateCursorPos() {}, refreshCursorVisibility() {}, blinkOn: false });
    buf.useMouseBrowsing = false;
    const p = new AnsiParser(buf);
    for (let i = 0; i <= fx.frames.findIndex((f) => f.name === "ofo-1"); ++i) p.feed(fx.frames[i].bytes);
    buf.notify();
    clearTimeout(buf.timerUpdate);
    if (buf._settleTimer) clearTimeout(buf._settleTimer);
    const real = buf.getRowText.bind(buf);
    if (mutate) buf.getRowText = (y, ...a) => mutate(y, real(y, ...a));
    return buf.promptKind();
  };
  test("對照組：真實畫面認得", () => {
    expect(kindWith(null)).toBe("ofoReply");
  });
  test.each([
    ["row 0 換成一般標題列", (y, s) => (y === 0 ? "【主功能表】              批踢踢實業坊" : s)],
    ["row 0 的「丟<id>:」不在列首", (y, s) => (y === 0 ? "  " + s : s)],
    ["row 0 沒有冒號", (y, s) => (y === 0 ? s.replace(":", " ") : s)],
    ["row 1 沒有名單標題", (y, s) => (y === 1 ? "" : s)],
    ["名單標題改字", (y, s) => (y === 1 ? s.replace("反擊對象", "回覆對象") : s)],
  ])("%s ⇒ 不認", (_n, mutate) => {
    expect(kindWith(mutate)).toBeNull();
  });
});

describe("跳過進板畫面：認不出的畫面一律等待，不送鍵", () => {
  test.each([
    ["空白畫面", new Array(24).fill("")],
    ["改版後的進板畫面（無任何已知指紋）", ["", "  歡迎來到本板", ...new Array(21).fill("  公告內文"), " 按任意鍵… "]],
    ["列表標題但其他列全是雜訊", [cchat.pageScreens[0][0], ...new Array(23).fill("雜訊")]],
  ])("%s → wait", (_n, rowTexts) => {
    expect(
      boardNoteDecision({ rowTexts, rows: 24, curX: 5, curY: 10 }).action
    ).toBe("wait");
  });
});

// ---------------------------------------------------------------------------
// 2. session 層：列表好讀
// ---------------------------------------------------------------------------

const PREF_KEY = "pttchrome.pref.v1";

function makeListSession(src) {
  const enqueued = [];
  const banners = [];
  const sent = [];
  const screen = {
    rows: src.rows.slice(),
    curX: src.curX,
    curY: src.curY,
    reversed: { 0: true, 2: true },
  };
  const view = {
    hideCursor() {},
    showCursor() {},
    resetListAccumulation() {},
    setListLoading() {},
    flashListHint: (m) => banners.push(m),
    blacklist: new Set(),
    titleBlacklist: [],
    chh: 20,
    componentScreen: { setListScrollTop() {}, getListScrollTop: () => 0 },
  };
  const termBuf = {
    rows: src.rows.length,
    cols: 80,
    listLines: [],
    listLineNums: [],
    lineChangeds: new Array(src.rows.length).fill(false),
    changed: false,
    startedEasyReading: false,
    settleSnapshot: null,
    getRowText: (r) => screen.rows[r] || "",
    // _collectFacts 只問 row 0／row 2 是不是整段反白。
    isUnicolor: (r) => screen.reversed[r] !== false,
    get cur_x() {
      return screen.curX;
    },
    get cur_y() {
      return screen.curY;
    },
    addEventListener() {},
    notify() {},
  };
  const queue = {
    idle: true,
    inFlightKind: null,
    flush() {},
    flushPending() {},
    flushPendingKind() {},
    hasKind: () => false,
    enqueue: (cmd) => enqueued.push(cmd),
    onSettle: () => null,
  };
  const s = new ListSession({ conn: { send: (d) => sent.push(d) } }, view, termBuf, queue);
  // 餵一幀「server 剛寫完、靜下來」的畫面。
  const feed = (facts) => {
    screen.rows = facts.rowTexts.slice();
    screen.curX = facts.curX;
    screen.curY = facts.curY;
    screen.reversed = { 0: facts.row0Reversed, 2: facts.row2Reversed };
    termBuf.settleSnapshot = {
      changedRows: new Set([0, facts.curY]),
      cursorMoved: true,
      curX: facts.curX,
      curY: facts.curY,
    };
    s._onScreenSettled();
  };
  return { s, feed, enqueued, banners, sent };
}

describe("列表好讀 session：認不出 ⇒ 原生", () => {
  beforeEach(() => {
    window.localStorage.setItem(
      PREF_KEY,
      JSON.stringify({ values: { enableEasyReadingList: true } })
    );
  });
  afterEach(() => window.localStorage.clear());

  for (const [name, src] of Object.entries(LISTS)) {
    test(`${name}：原樣 → idle 接管成 active（對照組）`, () => {
      const h = makeListSession(src);
      h.feed(listFacts(src));
      expect(h.s.state).toBe("active");
    });

    test.each(Object.entries(LIST_MUTATIONS))(
      `${name}：idle 收到「%s」→ 留在 idle，不送任何命令`,
      (_m, mutate) => {
        const h = makeListSession(src);
        h.feed(mutated(src, mutate));
        expect(h.s.state).toBe("idle");
        expect(h.s._renderMode).toBe("native");
        expect(h.enqueued).toEqual([]);
        expect(h.sent).toEqual([]);
      }
    );

    test.each(Object.entries(LIST_MUTATIONS))(
      `${name}：active 中途收到「%s」→ 切原生（functionMode）`,
      (_m, mutate) => {
        const h = makeListSession(src);
        h.feed(listFacts(src));
        expect(h.s.state).toBe("active");
        const f = mutated(src, mutate);
        h.feed(f);
        const cls = classifyListScreen(f);
        // menu／article 有自己的正規出口（離板 → idle、開文 → suspended）；
        // 其餘認不出的幀一律原生鏡像。
        if (cls.kind === "menu") expect(h.s.state).toBe("idle");
        else if (cls.kind === "article") expect(h.s.state).toBe("suspended");
        else expect(h.s.state).toBe("functionMode");
        expect(h.s._renderMode).toBe("native");
      }
    );
  }
});

describe("編輯器底列：要素缺一就不認（認錯會把使用者的字送進別的畫面）", () => {
  const BOX = "(^Z)說明║插入│aipr║  1:  1 ";
  test("對照組：一般與 Markdown 兩種 caption 都認得", () => {
    expect(isEditorFooter(" 編輯文章  (^X)檔案處理 (^G)格式       " + BOX)).toBe(true);
    expect(isEditorFooter(" 編輯 Markdown  (^X)檔案處理 (^G)格式  " + BOX)).toBe(true);
  });
  test.each([
    ["Markdown 沒有右側狀態框", " 編輯 Markdown 的心得分享"],
    ["Markdown 狀態框沒有行:欄", " 編輯 Markdown  (^X)檔案處理     ║插入│aipr║"],
    ["caption 只剩「編輯」", " 編輯  (^X)檔案處理 (^G)格式  " + BOX],
    ["caption 改成別的格式", " 編輯 HTML  (^X)檔案處理 (^G)格式  " + BOX],
    ["caption 後面黏著別的字", " 編輯 Markdown格式  (^X)檔案處理  " + BOX],
    ["caption 不在列首", " 預覽 編輯 Markdown  (^X)檔案處理  " + BOX],
    ["文章狀態列", "  瀏覽 第 1/2 頁 ( 50%)  目前顯示: 第 01~22 行  (h)說明 (←)離開 "],
  ])("%s ⇒ 不認", (_n, row) => {
    expect(isEditorFooter(row)).toBe(false);
  });
});

// 修改自己發過的文章（post_edit.js）：編輯器、存檔提問認錯就會改壞、存錯使用者的文章。
describe("修改自己的文章：認不出編輯器、存檔提問、檔頭 ⇒ 不動手", () => {
  const kindOf = (name, mutate) => {
    loadBig5Tables();
    const buf = new TermBuf(editorFx.cols, editorFx.rows);
    buf.setView({ update() {}, updateCursorPos() {}, refreshCursorVisibility() {}, blinkOn: false });
    buf.useMouseBrowsing = false;
    const p = new AnsiParser(buf);
    for (let i = 0; i <= editorFx.frames.findIndex((f) => f.name === name); ++i) p.feed(editorFx.frames[i].bytes);
    buf.notify();
    clearTimeout(buf.timerUpdate);
    if (buf._settleTimer) clearTimeout(buf._settleTimer);
    const real = buf.getRowText.bind(buf);
    if (mutate) buf.getRowText = (y, ...a) => mutate(y, real(y, ...a));
    const rowTexts = Array.from({ length: buf.rows }, (_, r) => buf.getRowText(r, 0, buf.cols));
    const s = classifyPostEditScreen({ rowTexts, rows: buf.rows, curY: buf.cur_y, curX: buf.cur_x, typing: buf.isEditorTypingNow(), field: buf.inputFieldText(), listed: false });
    return s.kind === "editor" && !s.plainMode ? "editor-odd" : s.kind;
  };
  const row = (n, from, to) => (y, t) => (y === n ? t.replace(from, to) : t);
  test("對照組：upstream 產的畫面認得", () => {
    expect(kindOf("edit")).toBe("editor");
    expect(kindOf("save-menu")).toBe("save");
    expect(kindOf("save-title")).toBe("title");
  });
  test.each([
    ["底列 caption 改了", row(23, "編輯文章", "編輯內容"), "other"],
    ["底列沒有行:欄", row(23, /\d+:\s*\d+/, ""), "other"],
    ["取代模式", row(23, "插入", "取代"), "editor-odd"],
    ["彩色預覽開著", row(23, "│aip", "│Aip"), "editor-odd"],
    ["狀態框換了樣子", row(23, "│aip", "│-aip"), "editor-odd"],
  ])("編輯器：%s", (_n, mutate, want) => {
    expect(kindOf("edit", mutate)).toBe(want);
  });
  test.each([
    ["標題列不是「檔案處理」", row(0, "檔案處理", "暫存檔處理")],
    ["選項不是「儲存」（發文、發信）", row(1, "儲存", "發文")],
    ["問的不是要不要儲存", row(2, "確定要儲存檔案嗎", "確定要放棄嗎")],
  ])("存檔提問：%s", (_n, mutate) => {
    expect(kindOf("save-menu", mutate)).not.toBe("save");
    expect(kindOf("save-title", mutate)).not.toBe("title");
  });
  test.each([
    ["沒有寫舊標題", row(3, "舊標題", "原標題"), "other"],
    ["問的不是新標題", row(4, "新標題", "新暱稱"), "save"],
  ])("改標題的提問：%s", (_n, mutate, want) => {
    expect(kindOf("save-title", mutate)).toBe(want);
  });
  test("顏色碼換了畫法（別的顏色、別的符號、反白）⇒ 照樣當成有顏色鎖住", () => {
    for (const code of [{ ch: "*", fg: 11, bg: 0 }, { ch: "^", fg: 15, bg: 0 }, { ch: "\x1b", fg: 1, bg: 0 }, { ch: "*", fg: 0, bg: 7 }])
      expect(colorCells((y, x) => (x === 3 ? code : { ch: "字", fg: 7, bg: 0 }), 2, 80)[0]).not.toBeNull();
  });
  test("檔頭改版 ⇒ 不接管", () => {
    const doc = ["作者: a (b) 看板: Test", "標題: t", "時間: Wed Dec 30 10:00:00 2026", "", "內文", ""];
    expect(lockDoc(doc)).not.toBeNull();
    for (const bad of ["作者 a (b) 看板 Test", "作者: a (b)"]) expect(lockDoc([bad, ...doc.slice(1)])).toBeNull();
    expect(lockDoc([...doc.slice(0, 3), "IP: 1.2.3.4", ...doc.slice(3)])).toBeNull();
  });
});

describe("手機精華區卡片（P88）：認不出 ⇒ 照舊格線（不畫卡片、點擊照原生）", () => {
  const mutate = (i, text) => ESSENCE_ROWS.map((r, j) => (j === i ? text : r));
  const last = ESSENCE_ROWS.length - 1;

  test("對照組：upstream 產的精華區認得出、項目解得出", () => {
    expect(isEssenceListRows(ESSENCE_ROWS)).toBe(true);
    for (const y of ESSENCE_ITEM_ROWS) expect(parseEssenceRow(ESSENCE_ROWS[y])).not.toBeNull();
  });

  test.each([
    ["標題列不是【精華文章】", mutate(0, "【板主:sysop】                      Gossip                       看板《Gossip》 ")],
    ["標題列的【精華文章】不在 col 0", mutate(0, "  【精華文章】                      Gossip                       看板《Gossip》")],
    ["欄位標題列改版", mutate(ESSENCE_HEADER_ROW_INDEX, "   #      Title                                         Editor       Date")],
    ["欄位標題列不見", mutate(ESSENCE_HEADER_ROW_INDEX, " ".repeat(80))],
    ["底列 caption 改版", mutate(last, " 精華區  (F)寄回信箱 (c)複製項目       (←)離開 (h)說明  ")],
    ["複製佇列中（標記項目）", mutate(last, " 標記項目  (c)標記/複製 (p)貼上       (←)離開 (h)說明  ")],
    ["半繪（底列還沒畫）", mutate(last, "")],
  ])("畫面指紋：%s → 不是精華區", (_n, rows) => {
    expect(isEssenceListRows(rows)).toBe(false);
  });

  test.each([
    ["日期欄改版（沒有 []）", "      1.  ◇ [爆卦] 收進精華區的文章                    judy         09/27/26"],
    ["日期欄改成 MM/DD", "      1.  ◇ [爆卦] 收進精華區的文章                    judy         [09/27]"],
    ["編號後面不是 . X )", "      1:  ◇ [爆卦] 收進精華區的文章                    judy         [09/27/26]"],
    ["編號欄不是數字", "      -.  ◇ [爆卦] 收進精華區的文章                    judy         [09/27/26]"],
  ])("項目列：%s → 這一列不畫卡片", (_n, row) => {
    expect(parseEssenceRow(row)).toBeNull();
  });
});

describe("精華區滑鼠判定（有標記項目也算）：認不出 ⇒ 照原生可點", () => {
  const mutate = (i, text) => ESSENCE_ROWS.map((r, j) => (j === i ? text : r));
  const last = ESSENCE_ROWS.length - 1;
  const MARKED = " 標記項目  (c)標記/複製 (p)貼上       (←)離開 (h)說明  ";
  const ok = (rows) => isEssenceListRows(rows, isEssenceMouseFooter);

  test("對照組：一般瀏覽、標記項目（新舊兩種底列）都認得；卡片只認一般瀏覽", () => {
    expect(ok(ESSENCE_ROWS)).toBe(true);
    for (const foot of [MARKED, " 【已標記(複製) 12 項】   (c)標記/複製 - 無管理權限，無法貼上 "]) {
      expect(ok(mutate(last, foot))).toBe(true);
      expect(isEssenceListRows(mutate(last, foot))).toBe(false);
    }
  });

  test.each([
    ["底列 caption 改版", mutate(last, " 標記  (c)標記/複製 (p)貼上 ")],
    ["caption 只出現在中段", mutate(last, " 其他  標記項目 (p)貼上 ")],
    ["舊版 caption 沒有項數", mutate(last, " 【已標記(複製) 項】 ")],
    ["標題列不是【精華文章】", mutate(last, MARKED).map((r, i) => (i ? r : "【板主:sysop】  Gossip  看板《Gossip》"))],
    ["欄位標題列不見", mutate(last, MARKED).map((r, i) => (i === ESSENCE_HEADER_ROW_INDEX ? "" : r))],
  ])("%s ⇒ 不認", (_n, rows) => {
    expect(ok(rows)).toBe(false);
  });
});

// 水球列本身的突變在 waterball_row_mouse.test.js；這裡是「底列放行之後，其餘要素缺一就不認」。
describe("底列被水球蓋住的滑鼠判定：認不出 ⇒ 照原生可點", () => {
  const covered = (rows, i, text) =>
    rows.map((r, j) => (j === rows.length - 1 ? "★carol 在嗎" : j === i ? text : r));
  const anyFooter = () => true;
  const menuBuf = (rows, pageState = 1) => ({
    pageState, rows: rows.length, cols: 80, getRowText: (y) => rows[y] || "",
  });
  const SUB = SUBMENU_ROWS.map((r, i) => (i === SUBMENU_ROWS.length - 1 ? "★carol 在嗎" : r));
  const ITEMS = SUB.map((r, i) => i).filter((i) => i > 11 && /^ *[>●]? *\([0-9A-Za-z]\)/.test(SUB[i]));
  const CUR = ITEMS.find((i) => /[>●]/.test(SUB[i].slice(0, 22)));

  test("對照組：四種畫面只剩底列認不出 ⇒ 認得", () => {
    expect(isEssenceListRows(covered(ESSENCE_ROWS), anyFooter)).toBe(true);
    expect(isClassRootRows(covered(CLASS_ROOT_ROWS), anyFooter)).toBe(true);
    expect(isMailListRows(covered(MAIL_LIST_ROWS), anyFooter)).toBe(true);
    expect(isMenuUnderWaterball(menuBuf(SUB))).toBe(true);
  });

  test.each([
    ["精華區：標題列改版", () => isEssenceListRows(covered(ESSENCE_ROWS, 0, "【文章精華】"), anyFooter)],
    ["精華區：欄位標題列不見", () => isEssenceListRows(covered(ESSENCE_ROWS, ESSENCE_HEADER_ROW_INDEX, ""), anyFooter)],
    ["分類根：標題列改版", () => isClassRootRows(covered(CLASS_ROOT_ROWS, 0, "【看板分類】"), anyFooter)],
    ["信件列表：欄位標題列改版", () => isMailListRows(covered(MAIL_LIST_ROWS, MAIL_HEADER_ROW, "  # Date From Subject"), anyFooter)],
    ["子選單：沒有【標題】", () => isMenuUnderWaterball(menuBuf(SUB.map((r, i) => (i ? r : "個人設定"))))],
    ["子選單：標題是看板列表", () => isMenuUnderWaterball(menuBuf(SUB.map((r, i) => (i ? r : "【看板列表】"))))],
    ["子選單：沒有游標記號", () => isMenuUnderWaterball(menuBuf(SUB.map((r, i) => (i === CUR ? r.replace(/[>●]/g, " ") : r))))],
    ["子選單：只剩一個選單項", () => isMenuUnderWaterball(menuBuf(SUB.map((r, i) => (ITEMS.includes(i) && i !== CUR ? "" : r))))],
    ["pageState 不是選單", () => isMenuUnderWaterball(menuBuf(SUB, 2))],
  ])("%s ⇒ 不認", (_n, recognised) => {
    expect(recognised()).toBe(false);
  });
});

describe("手機分類看板根目錄大按鈕（P99）：認不出 ⇒ 照舊格線（不畫按鈕、點擊照原生）", () => {
  const mutate = (i, text) => CLASS_ROOT_ROWS.map((r, j) => (j === i ? text : r));
  const last = CLASS_ROOT_ROWS.length - 1;
  const blankItems = CLASS_ROOT_ROWS.map((r, j) => (CLASS_ROOT_ITEM_ROWS.includes(j) ? " ".repeat(80) : r));

  test("對照組：分類根認得出、群組列解得出；舊版底列「選擇看板」也認得", () => {
    expect(isClassRootRows(CLASS_ROOT_ROWS)).toBe(true);
    expect(isClassRootRows(mutate(last, "  選擇看板    (c)新文章模式  (v/V)標記已讀/未讀  (y)篩選  (m)切換最愛"))).toBe(true);
    for (const y of CLASS_ROOT_ITEM_ROWS) expect(parseClassRootRow(CLASS_ROOT_ROWS[y])).not.toBeNull();
  });

  test.each([
    ["標題列不是【分類看板】", mutate(0, "【看板列表】                       新批踢踢                                     ")],
    ["標題列的【分類看板】不在 col 0", mutate(0, "  【分類看板】                     新批踢踢                                     ")],
    ["底列 caption 改版", mutate(last, " 分類群組  (m)加入最愛 (v)已讀/未讀 (t)標記 (y)只列最愛     (←)回上層 (h)說明  ")],
    ["底列是看板列表的 caption", mutate(last, " 看板列表  (m)加入最愛 (v)已讀/未讀 (t)標記 (y)只列最愛     (←)回上層 (h)說明  ")],
    ["半繪（底列還沒畫）", mutate(last, "")],
    ["一列群組都沒有", blankItems],
  ])("畫面指紋：%s → 不是分類根", (_n, rows) => {
    expect(isClassRootRows(rows)).toBe(false);
  });

  test.each([
    ["前導空白不足 10 格（群組裡的看板列表版型）", ">     1   Child        測試 ◎子看板                          sysop"],
    ["編號區有非數字", "          >   1a   ◎市民廣場                                 報告站長"],
    ["名稱沒從第 20 欄開始", "          >     1     ◎市民廣場                               報告站長"],
    ["編號區空白、名稱是選單項 (X)", "                    (C)lass        【 分組討論區 】"],
  ])("群組列：%s → 這一列不畫按鈕", (_n, row) => {
    expect(parseClassRootRow(row)).toBeNull();
  });
});

// 方向跟上面相反：認得出精華區 ⇒ 少接管（重新整理／推文／Q 都不給），認不出 ⇒ 回到只看 footer
// 的舊判準。所以突變只要求「不會把別的畫面認成精華區」（那會讓看板文章的功能憑空消失）。
// 整條鏈（setPageState → pagerContext → 各閘門）在 ptt_src_screens.test.js 的精華區場景。
describe("看板精華區指紋（TermBuf.pagerFromEssence）：只認 col 0 的【精華文章】", () => {
  const REAL = "【精華文章】                        Gossip                       看板《Gossip》 ";

  test("對照組：upstream 精華區標題列", () => {
    expect(rowHasTitle(REAL, ARCHIVE_LIST)).toBe(true);
  });

  test.each([
    ["文章列表", "【板主:sysop】                       八卦                        看板《Gossip》 "],
    ["主功能表", "【主功能表】                        批踢踢實業坊                 看板《Gossip》 "],
    ["文章標題裡有【精華文章】（不在 col 0）", "  標題  【精華文章】整理 "],
    ["半繪", "【精華"],
  ])("%s → 不是精華區", (_n, row) => {
    expect(rowHasTitle(row, ARCHIVE_LIST)).toBe(false);
  });
});

// P90 列表按推文改出推文列（list_push.listPushTarget）：要素缺一就不接手 ⇒ 類型選單照原生，
// 一個鍵都不替使用者按。真實畫面＝upstream 產的「列表按 X」那一幀（ptt_src_screens/push.json push-1）。
describe("列表推文列（P90）：認不出 ⇒ 類型選單照原生", () => {
  const real = (() => {
    loadBig5Tables();
    const buf = new TermBuf(pushFx.cols, pushFx.rows);
    buf.setView({ update() {}, updateCursorPos() {}, refreshCursorVisibility() {}, blinkOn: false });
    buf.useMouseBrowsing = false;
    const p = new AnsiParser(buf);
    for (let i = 0; i <= pushFx.frames.findIndex((f) => f.name === "push-1"); ++i) p.feed(pushFx.frames[i].bytes);
    buf.notify();
    clearTimeout(buf.timerUpdate);
    if (buf._settleTimer) clearTimeout(buf._settleTimer);
    return listPushFactsOf(buf);
  })();
  const last = real.rows - 1;
  const cursorRow = real.rowTexts.findIndex((t, i) => i >= 3 && t.charAt(0) === ">");
  const withRow = (i, text) => ({ ...real, rowTexts: real.rowTexts.map((r, j) => (j === i ? text : r)) });

  test("對照組：upstream 產的畫面認得出", () => {
    expect(cursorRow).toBeGreaterThanOrEqual(3);
    expect(listPushTarget(real)).not.toBeNull();
  });

  test.each([
    ["底列不是類型選單（內容列）", () => withRow(last, "推 tester:                                                    ")],
    ["類型選單改字", () => withRow(last, "您覺得這篇文章 1.推 2.噓 3.→ [1]? ")],
    ["類型選單半繪", () => withRow(last, "您覺得這篇文章 1.值得推薦 ")],
    ["標題列沒有看板", () => withRow(0, " ".repeat(80))],
    ["標題列不是反白", () => ({ ...real, row0Reversed: false })],
    ["欄位表頭不見", () => withRow(2, " ".repeat(80))],
    ["欄位表頭不是反白", () => ({ ...real, row2Reversed: false })],
    ["游標記號不見", () => withRow(cursorRow, " " + real.rowTexts[cursorRow].slice(1))],
    ["兩列都有游標記號", () => withRow(cursorRow === 3 ? 4 : 3, ">" + real.rowTexts[cursorRow === 3 ? 4 : 3].slice(1))],
    ["游標列的作者欄讀不出", () => withRow(cursorRow, real.rowTexts[cursorRow].slice(0, 17) + "           ")],
    ["游標列的日期欄讀不出", () => withRow(cursorRow, real.rowTexts[cursorRow].slice(0, 11) + "  -  " + real.rowTexts[cursorRow].slice(16))],
  ])("%s → 不接手", (_n, make) => {
    expect(listPushTarget(make())).toBeNull();
  });
});

// P91 列表連推（90 秒內再按 X）：PTT 直接給 → 輸入列，倒數第二列「時間太近, 使用 → 加註方式」。
// 真實畫面＝upstream 產的 push_again.json too-close 那一幀。要素缺一 ⇒ 照原生輸入列。
describe("列表推文列只有 →（P91）：認不出 ⇒ 原生輸入列", () => {
  const real = (() => {
    loadBig5Tables();
    const buf = new TermBuf(pushAgainFx.cols, pushAgainFx.rows);
    buf.setView({ update() {}, updateCursorPos() {}, refreshCursorVisibility() {}, blinkOn: false });
    buf.useMouseBrowsing = false;
    const p = new AnsiParser(buf);
    for (let i = 0; i <= pushAgainFx.frames.findIndex((f) => f.name === "too-close"); ++i) p.feed(pushAgainFx.frames[i].bytes);
    buf.notify();
    clearTimeout(buf.timerUpdate);
    if (buf._settleTimer) clearTimeout(buf._settleTimer);
    return listPushFactsOf(buf);
  })();
  const last = real.rows - 1;
  const notice = real.rows - 2;
  const cursorRow = real.rowTexts.findIndex((t, i) => i >= 3 && i < notice && t.charAt(0) === ">");
  const withRow = (i, text) => ({ ...real, rowTexts: real.rowTexts.map((r, j) => (j === i ? text : r)) });

  test("對照組：upstream 產的畫面認得出、只能 →", () => {
    expect(cursorRow).toBeGreaterThanOrEqual(3);
    expect(listPushTarget(real)).toMatchObject({ arrowOnly: true });
  });

  test.each([
    ["說明列不見", () => withRow(notice, " ".repeat(80))],
    ["說明列改字", () => withRow(notice, "時間太近, 請稍候再推                ")],
    ["輸入列不是 →（推）", () => withRow(last, real.rowTexts[last].replace("→", "推"))],
    ["輸入列已經有字", () => withRow(last, real.rowTexts[last].replace(/: +$/, ": abc"))],
    ["輸入列不見", () => withRow(last, " ".repeat(80))],
    ["標題列不是反白", () => ({ ...real, row0Reversed: false })],
    ["欄位表頭不見", () => withRow(2, " ".repeat(80))],
    ["游標記號不見", () => withRow(cursorRow, " " + real.rowTexts[cursorRow].slice(1))],
    ["兩列都有游標記號", () => withRow(cursorRow === 3 ? 4 : 3, ">" + real.rowTexts[cursorRow === 3 ? 4 : 3].slice(1))],
  ])("%s → 不接手", (_n, make) => {
    expect(listPushTarget(make())).toBeNull();
  });
});

// issue 578 新留言系統（CONFIG_NEST）在列表按 X：沒有類型選單，倒數第二列是 vtextarea 的 line prompt
// 「請輸入留言 (Tab/Ctrl-I 改為多行)」、底列「id: 」＋反白欄。upstream 的畫面產生器沒開 CONFIG_NEST ⇒
// 真實畫面＝push_again.json too-close 幀（列表本體是 upstream 吐的），底下兩列照 bbs.c#comment／vta_line 換掉。
describe("列表推文列：新留言系統的輸入列（issue 578）：認不出 ⇒ 原生輸入列", () => {
  const LINE_PROMPT = "請輸入留言 (Tab/Ctrl-I 改為多行)";
  const real = (() => {
    loadBig5Tables();
    const buf = new TermBuf(pushAgainFx.cols, pushAgainFx.rows);
    buf.setView({ update() {}, updateCursorPos() {}, refreshCursorVisibility() {}, blinkOn: false });
    buf.useMouseBrowsing = false;
    const p = new AnsiParser(buf);
    for (let i = 0; i <= pushAgainFx.frames.findIndex((f) => f.name === "too-close"); ++i) p.feed(pushAgainFx.frames[i].bytes);
    buf.notify();
    clearTimeout(buf.timerUpdate);
    if (buf._settleTimer) clearTimeout(buf._settleTimer);
    const facts = listPushFactsOf(buf);
    const n = facts.rows;
    const rowTexts = facts.rowTexts.map((r, j) =>
      j === n - 2 ? LINE_PROMPT.padEnd(72, " ") : j === n - 1 ? "tester: " + " ".repeat(61) : r,
    );
    return { ...facts, rowTexts };
  })();
  const last = real.rows - 1;
  const prompt = real.rows - 2;
  const cursorRow = real.rowTexts.findIndex((t, i) => i >= 3 && i < prompt && t.charAt(0) === ">");
  const withRow = (i, text) => ({ ...real, rowTexts: real.rowTexts.map((r, j) => (j === i ? text : r)) });

  test("對照組：認得出、只能 →（modern）", () => {
    expect(cursorRow).toBeGreaterThanOrEqual(3);
    expect(listPushTarget(real)).toMatchObject({ arrowOnly: true, modern: true, coverRows: 1 });
  });

  test.each([
    ["line prompt 不見", () => withRow(prompt, " ".repeat(80))],
    ["line prompt 改字", () => withRow(prompt, "請輸入留言 (Enter換行, ^Y刪行, ^X送出, ^C取消)")],
    ["line prompt 換成確定要送出嗎", () => withRow(prompt, "確定要送出嗎？[y/N]: ")],
    ["輸入列已經有字", () => withRow(last, "tester: abc")],
    ["輸入列沒有冒號", () => withRow(last, "tester " + " ".repeat(61))],
    ["輸入列不見", () => withRow(last, " ".repeat(80))],
    ["標題列不是反白", () => ({ ...real, row0Reversed: false })],
    ["欄位表頭不見", () => withRow(2, " ".repeat(80))],
    ["游標記號不見", () => withRow(cursorRow, " " + real.rowTexts[cursorRow].slice(1))],
    ["兩列都有游標記號", () => withRow(cursorRow === 3 ? 4 : 3, ">" + real.rowTexts[cursorRow === 3 ? 4 : 3].slice(1))],
  ])("%s → 不接手", (_n, make) => {
    expect(listPushTarget(make())).toBeNull();
  });
});

// P92 列表按 Q 的文章資訊框（prompt_choices.postInfoOnScreen）：認不出 AID／板名 ⇒ 面板照舊只有
// 「繼續」，不給複製／分享（複製出錯的連結比沒有按鈕糟）。真實畫面＝upstream 產的 post_info.json info 幀。
describe("文章資訊框（P92）：認不出 ⇒ 只有「繼續」", () => {
  const PREFS = { mobileAnyKeyContinue: true, mobilePostInfoActions: true };
  const realRows = (() => {
    loadBig5Tables();
    const buf = new TermBuf(postInfoFx.cols, postInfoFx.rows);
    buf.setView({ update() {}, updateCursorPos() {}, refreshCursorVisibility() {}, blinkOn: false });
    buf.useMouseBrowsing = false;
    const p = new AnsiParser(buf);
    for (let i = 0; i <= postInfoFx.frames.findIndex((f) => f.name === "info"); ++i) p.feed(postInfoFx.frames[i].bytes);
    buf.notify();
    clearTimeout(buf.timerUpdate);
    if (buf._settleTimer) clearTimeout(buf._settleTimer);
    const rows = [];
    for (let y = 0; y < buf.rows; ++y) rows.push(buf.getRowText(y, 0, buf.cols));
    return rows;
  })();
  // 只有畫面文字的假 buf（游標不在輸入欄 ⇒ 走「按任意鍵」那條）。
  const stub = (rows) => ({
    rows: rows.length,
    cols: 80,
    cur_y: rows.length - 1,
    getRowText: (y) => rows[y] || "",
    inputFieldText: () => null,
  });
  const aidRow = realRows.findIndex((t) => t.includes("文章代碼(AID)"));
  const urlRow = realRows.findIndex((t) => /│\s*文章網址/.test(t));
  const withRow = (i, text) => realRows.map((r, j) => (j === i ? text : r));

  test("對照組：upstream 產的資訊框認得出 AID 與板名", () => {
    expect(aidRow).toBeGreaterThan(0);
    const p = promptPanelFromBuf(stub(realRows), PREFS);
    expect(p.kind).toBe("postInfo");
    expect(p.postInfo).toEqual({ aid: expect.stringMatching(/^[0-9A-Za-z_-]{8}$/), board: "Test" });
  });

  test.each([
    ["AID 那列不見", () => withRow(aidRow, " ".repeat(80))],
    ["標籤改字（文章代碼 → 代碼）", () => withRow(aidRow, realRows[aidRow].replace("文章代碼(AID)", "代碼"))],
    ["AID 少一碼", () => withRow(aidRow, realRows[aidRow].replace(/#([0-9A-Za-z_-]{8})/, (_m, a) => "#" + a.slice(1) + " "))],
    ["板名印成「不明」且沒有網址列", () =>
      withRow(aidRow, realRows[aidRow].replace(/\(Test\)/, "(不明)")).map((r, j) => (j === urlRow ? " ".repeat(80) : r))],
    ["底列不是按任意鍵", () => withRow(realRows.length - 1, " ".repeat(80))],
    ["框頂不見", () => withRow(aidRow - 1, " ".repeat(80))],
    ["AID 列前面沒有框線 │", () => withRow(aidRow, realRows[aidRow].replace("│", " "))],
    // 文章內文貼了資訊框的字樣（沒有框），底列剛好是 vmsg 的按任意鍵。
    ["文章內文含 AID 字樣＋vmsg 底列", () => {
      const rows = Array.from({ length: realRows.length }, () => " ".repeat(80));
      rows[3] = "文章代碼(AID): " + realRows[aidRow].match(/#[0-9A-Za-z_-]{8} \(Test\)/)[0];
      rows[rows.length - 1] = realRows[realRows.length - 1];
      return rows;
    }],
  ])("%s → 不給複製／分享", (_n, make) => {
    const p = promptPanelFromBuf(stub(make()), PREFS);
    expect(p ? p.kind : null).not.toBe("postInfo");
  });

  test("開關關掉 ⇒ 只有「繼續」", () => {
    expect(promptPanelFromBuf(stub(realRows), { ...PREFS, mobilePostInfoActions: false }).kind).toBe("anyKey");
  });
});

// upstream 6b8e3151：經典醒目的原PO 推文是裸文字（沒有「推 」、沒有 id），只靠右邊的「MM/DD HH:MM [N]」
// 貼齊第 79 格認，id 取文章作者；baf205a5 起樓號改「#N」、貼齊第 80 格（max_width＝t_columns）。
// 認錯的代價是把一列內文當成原PO 推文（黑名單藏掉、手機畫成卡片），所以要素缺一就不認 ⇒ 那一列照原生當內文。
// 真實畫面＝upstream 產的 modern_comments classic 幀（兩代各一份）。
describe.each([
  { label: "baf205a5 之後（#N、80 格）", fx: modernCommentsFx, tag: (n) => "#" + n, w: 80, other: (n) => "[" + n + "]" },
  { label: "6b8e3151 之後（[N]、79 格）", fx: modernCommentsOpBareFx, tag: (n) => "[" + n + "]", w: 79, other: (n) => "#" + n },
])("經典醒目原PO 裸文字推文：要素缺一就不認（照原生當內文）：$label", ({ fx, tag, w: W, other }) => {
  const real = (() => {
    loadBig5Tables();
    const buf = new TermBuf(fx.cols, fx.rows);
    buf.setView({ update() {}, updateCursorPos() {}, refreshCursorVisibility() {}, blinkOn: false });
    buf.useMouseBrowsing = false;
    const p = new AnsiParser(buf);
    for (let i = 0; i <= fx.frames.findIndex((f) => f.name === "classic"); ++i) p.feed(fx.frames[i].bytes);
    buf.notify();
    clearTimeout(buf.timerUpdate);
    if (buf._settleTimer) clearTimeout(buf._settleTimer);
    for (let y = 0; y < buf.rows; ++y) {
      const t = buf.getRowText(y, 0, buf.cols);
      if (t.startsWith("原PO回覆")) return t;
    }
    return null;
  })();
  const width = (t) => [...t].reduce((n, ch) => n + (ch.charCodeAt(0) > 0x7f ? 2 : 1), 0);
  // 照 comments.c#comment_render_modern_header 的版面組列：內容＋空白補到 right 貼齊 max_width。
  const row = (content, right, w = W) => content + " ".repeat(Math.max(0, w - width(content) - width(right))) + right;
  const annotate = (text, author = "nina") =>
    annotateComment(text, {
      blacklist: new Set(["nina"]),
      highlightAuthor: true,
      articleAuthor: author,
      modernThread: new ModernCommentThread(),
    });

  test("對照組：upstream 產的那一列認得出（且跟手組的版面一字不差）", () => {
    expect(real).not.toBeNull();
    expect(real.trimEnd()).toBe(row("原PO回覆", "10/28 12:05 " + tag(3)));
    expect(parseModernCommentHeader(real, "nina")).toMatchObject({ userid: "nina", seq: 3, content: "原PO回覆" });
    expect(annotate(real)).toMatchObject({ userid: "nina", hidden: true });
  });

  test.each([
    ["不知道原PO 是誰", () => [real, null]],
    ["第 0 欄是空白（縮排的內文）", () => [row(" 原PO回覆", "10/28 12:05 " + tag(3)), "nina"]],
    ["右緣少一格", () => [row("原PO回覆", "10/28 12:05 " + tag(3), W - 1), "nina"]],
    ["右緣多一格", () => [row("原PO回覆", "10/28 12:05 " + tag(3), W + 1), "nina"]],
    ["樓號換成另一代的寫法（寬度不配）", () => [row("原PO回覆", "10/28 12:05 " + other(3)), "nina"]],
    ["沒有時間（只剩樓號）", () => [row("原PO回覆", tag(3)), "nina"]],
    ["時間帶年份（不是 op_bare 這一代印的）", () => [row("原PO回覆", "10/28/2026 12:05 " + tag(3)), "nina"]],
    ["沒有日期（只剩時間）", () => [row("原PO回覆", "12:05 " + tag(3)), "nina"]],
    ["樓號不是數字", () => [row("原PO回覆", "10/28 12:05 " + tag("x")), "nina"]],
    ["樓號沒有標記（[ ] 或 #）", () => [row("原PO回覆", "10/28 12:05 3"), "nina"]],
    ["時間跟樓號之間沒有空白", () => [row("原PO回覆", "10/28 12:05" + tag(3)), "nina"]],
    ["內容跟時間之間沒有空白", () => ["原PO回覆" + "x".repeat(W - width("原PO回覆") - 12 - width(tag(3))) + "10/28 12:05 " + tag(3), "nina"]],
  ])("%s → 不認", (_n, make) => {
    const [text, author] = make();
    expect(parseModernCommentHeader(text, author)).toBeNull();
    expect(annotate(text, author)).toBeNull();
  });
});

// 新留言系統的長留言：第一列用滿、時間印不下，右邊只剩「 #N」（comment_parse.parseNoTimeCommentHeader）。內文也會有
// 「someone: 某句話 #3」，認錯會把內文藏掉 ⇒ 要素缺一就照原樣當內文。
describe("只有樓號、沒有時間的長留言：要素缺一就不認（當內文）", () => {
  const LONG = "一二三四五六七八九十".repeat(3); // 60 欄
  const fill = (left, right, w = 80) => left + " ".repeat(Math.max(0, w - cellWidth(left) - cellWidth(right))) + right;
  const annotate = (text) =>
    annotateComment(text, { blacklist: new Set(["baduser", "abc"]), modernThread: new ModernCommentThread() });

  test.each([
    ["單純易讀", "baduser: "],
    ["對齊顯示", "baduser     : "],
    ["經典醒目", "推 baduser: "],
    ["經典批兔", "→ baduser:"],
  ])("對照組：%s 認得出", (_n, prefix) => {
    expect(annotate(fill(prefix + LONG, "#5"))).toMatchObject({ userid: "baduser", hidden: true });
  });

  test.each([
    ["一般句子＋單一空白＋#3", "baduser: 我覺得他說的那句話就在 #3"],
    ["一般句子寫滿整列、樓號前只有一格空白", "baduser: " + "a".repeat(68) + " #3"],
    ["內容超過 60 欄", fill("baduser: " + LONG + "a", "#5")],
    ["右緣少一格", fill("baduser: " + LONG, "#5", 79)],
    ["右緣多一格", fill("baduser: " + LONG, "#5", 81)],
    ["明明放得下時間（短句子右邊剛好有 #5）", fill("baduser: 短短一句", "#5")],
    ["帳號短、用滿也放得下時間", fill("abc: " + LONG, "#5")],
    ["樓號跟內容黏在一起", "baduser: " + "a".repeat(69) + "#5"],
    ["樓號不是數字", fill("baduser: " + LONG, "#x")],
    ["上一代的樓號寫法（那一代塞不下時整段不印）", fill("baduser: " + LONG, "[5]", 79)],
    ["樓號後面還有字", fill("baduser: " + LONG, "#5 樓")],
    ["沒有冒號", fill("baduser " + LONG, "#5")],
    ["帳號不合法（數字開頭）", fill("1baduser: " + LONG, "#5")],
    ["帳號前面縮排、沒有補到 12 格", fill("  baduser: " + LONG, "#5")],
    ["噓開頭（不是任何主題的字首）", fill("噓 baduser: " + LONG, "#5")],
    ["沒有內容", fill("baduser: ", "#5")],
  ])("%s → 不認", (_n, text) => {
    expect(parseModernCommentHeader(text)).toBeNull();
    expect(annotate(text)).toBeNull();
  });
});

// 精華區／分類看板根目錄不是項目的列不可點（term_buf._isNonItemRow）。這是「少送鍵」的規則：畫面或列的
// 形狀認不出 ⇒ 有字的列照原生可點，不可以把真的項目變成點不到。空列不看指紋、一律不可點：PTT 的清單沒有
// 空白的項目，點下去只會開到（在偏好設定是改到）不相干的那一項，見 psb_non_item_row_mouse.test.js。
describe("精華區／分類看板根目錄的滑鼠：認不出 ⇒ 項目照原生可點", () => {
  const bufOf = (fx, name) => {
    loadBig5Tables();
    const buf = new TermBuf(fx.cols, fx.rows);
    buf.setView({ update() {}, updateCursorPos() {}, refreshCursorVisibility() {}, blinkOn: false });
    buf.useMouseBrowsing = false;
    const p = new AnsiParser(buf);
    for (let i = 0; i <= fx.frames.findIndex((f) => f.name === name); ++i) p.feed(fx.frames[i].bytes);
    buf.notify();
    clearTimeout(buf.timerUpdate);
    if (buf._settleTimer) clearTimeout(buf._settleTimer);
    return buf;
  };
  const setRow = (buf, row, text) => {
    const real = buf.getRowText.bind(buf);
    const y = row < 0 ? buf.rows + row : row;
    buf.getRowText = (r, ...a) => (r === y ? text : real(r, ...a));
  };
  const action = (buf, row) => buf._resolveMouseRegionAt(40, row).action;
  const BLANK_ROW = 15;

  const SCREENS = [
    ["精華區", essenceFx, "menu", 3, [["欄位標題列", 2, ""]]],
    ["分類看板根目錄", classListFx, "root", 7, []],
  ];

  test.each(SCREENS)("對照組：%s的空列不可點、項目可點", (_n, fx, name, itemRow) => {
    const buf = bufOf(fx, name);
    expect(action(buf, BLANK_ROW)).toBe("none");
    expect(action(buf, itemRow)).toBe("enter");
  });

  const cases = SCREENS.flatMap(([n, fx, name, itemRow, more]) =>
    [["標題列", 0, "【 投票中心 】"], ["底列 caption", -1, " 請選擇: "], ...more].map(([m, row, text]) => [n, m, fx, name, itemRow, row, text]),
  );
  test.each(cases)("%s：%s換掉 → 項目照原生可點，空列照舊不可點", (_n, _m, fx, name, itemRow, row, text) => {
    const buf = bufOf(fx, name);
    setRow(buf, row, text);
    expect(action(buf, itemRow)).toBe("enter");
    expect(action(buf, BLANK_ROW)).toBe("none");
  });

  test.each([
    ["日期欄改版", "      1.  ◇ [爆卦] 收進精華區的文章                    judy         09/27/26"],
    ["沒有編選者", "      1.  ◆ 目錄                                                    [09/27/26]"],
    ["沒有標題", "●     1X                                                judy         [09/27/26]"],
  ])("精華區項目：%s → 還是點得到", (_n, text) => {
    const buf = bufOf(essenceFx, "menu");
    setRow(buf, 3, text);
    expect(action(buf, 3)).toBe("enter");
  });

  test("分類根：形狀認不出的群組列 → 還是點得到", () => {
    const buf = bufOf(classListFx, "root");
    const real = buf.getRowText.bind(buf);
    // 另一列維持原樣，畫面指紋才成立。
    setRow(buf, 8, real(7, 0, buf.cols));
    buf.isLineEmpty = (r) => r !== 7 && r !== 8;
    const both = buf.getRowText;
    buf.getRowText = (r, ...a) => (r === 7 ? "          >   1a   ◎市民廣場" : both(r, ...a));
    expect(action(buf, 7)).toBe("enter");
  });
});

// 整理我的最愛（fav_order.js）：搬的號碼照畫面上的編號算，少認一列就全部差一。
describe("整理我的最愛：清單認不出 ⇒ 一個都不搬、不刪", () => {
  const factsOf = () => {
    loadBig5Tables();
    const buf = new TermBuf(boardListFx.cols, boardListFx.rows);
    buf.setView({ update() {}, updateCursorPos() {}, refreshCursorVisibility() {}, blinkOn: false });
    buf.useMouseBrowsing = false;
    const p = new AnsiParser(buf);
    p.feed(boardListFx.frames[0].bytes);
    buf.notify();
    clearTimeout(buf.timerUpdate);
    if (buf._settleTimer) clearTimeout(buf._settleTimer);
    const rowTexts = Array.from({ length: buf.rows }, (_, r) => buf.getRowText(r, 0, buf.cols));
    return { rowTexts, rows: buf.rows, curX: buf.cur_x, curY: buf.cur_y };
  };
  const first = 3;
  const row = (r, from, to) => (f) => {
    expect(f.rowTexts[r]).toMatch(from);
    f.rowTexts[r] = f.rowTexts[r].replace(from, to);
  };
  test("對照組：upstream 產的清單每一列都認得", () => {
    const f = factsOf();
    const page = favOrderPage(f);
    expect(page.items).toHaveLength(f.rowTexts.slice(first, -1).filter((t) => t.trim()).length);
    expect(page.topNum).toBe(1);
  });
  const MUTATIONS = [
    ["標題改版", row(0, "看板列表", "看板總覽")],
    ["底列 caption 改版", row(23, /\S+.*/, "新的選單 (a)加入")],
    ["新文章模式（第一欄是文章數）", row(2, "編號", "總數")],
    ["第一列不是編號開頭", row(first, /\d+/, "＃")],
    ["編號跳號", row(first + 1, /\d+/, "9")],
    ["編號與名稱之間多一欄", row(first, /(\d+)/, "$1 新 ")],
    ["按 M 的提問還在", (f) => ((f.rowTexts[22] = "請輸入新次序:"), (f.curY = 22), (f.curX = 13))],
    ["清單下面多了一列字", (f) => (f.rowTexts[21] = " 站方公告")],
    ["游標不在清單上", (f) => (f.curY = 1)],
  ];
  test.each(MUTATIONS)("%s", (_n, mutate) => {
    const f = factsOf();
    mutate(f);
    expect(favOrderPage(f)).toBeNull();
  });
  // 按 d 之後：清單還在，問句蓋掉底列，終端機的游標在問句上。
  test("刪除的問句：照原樣才可以答 y；上面那一頁同樣的改版、問句改字都不答", () => {
    const confirm = (mutate, ask = "你確定刪除嗎? [N/y]") => {
      const f = factsOf();
      const { items, cursorNum } = favOrderPage(f);
      f.rowTexts[23] = ask;
      f.curY = 23;
      mutate(f);
      return canConfirmDelete(f, items, cursorNum);
    };
    expect(confirm(() => {})).toBe(true);
    expect(MUTATIONS.filter(([, mutate]) => confirm(mutate)).map(([n]) => n)).toEqual([]);
    expect(confirm((f) => (f.rowTexts = f.rowTexts.map((t) => t.replace(/^>/, " "))))).toBe(false);
    for (const ask of ["你確定刪除嗎? [Y/n]", "你確定刪除嗎? [N/y] n", "確定移除嗎? [N/y]"]) expect(confirm(() => {}, ask)).toBe(false);
  });
  test("問次序的提問：字改了、游標不在那一列 ⇒ 不送號碼", () => {
    const ask = (text, curY) => isMovePrompt({ rowTexts: Object.assign(factsOf().rowTexts, { 22: text }), rows: 24, curX: 13, curY });
    expect(ask("請輸入新次序:", 22)).toBe(true);
    expect(ask("請輸入新的位置:", 22)).toBe(false);
    expect(ask("請輸入新次序:", 5)).toBe(false);
  });
});

// 列表不滿一頁時，下面空列的左側退出帶會送 ←（term_buf.isEmptyRowExitScreen）。pageState 2 會黏在
// 列表叫出來的別種畫面上（setPageState 沒有 reset 分支）⇒ 要素逐一破壞都不可以送。
describe("空列的左側退出帶：認不出列表 ⇒ 不送 ←", () => {
  const BLANK_ROW = 15;
  const bufOf = (fx, name) => {
    loadBig5Tables();
    const buf = new TermBuf(fx.cols, fx.rows);
    buf.setView({ update() {}, updateCursorPos() {}, refreshCursorVisibility() {}, blinkOn: false });
    buf.useMouseBrowsing = false;
    const p = new AnsiParser(buf);
    for (let i = 0; i <= fx.frames.findIndex((f) => f.name === name); ++i) p.feed(fx.frames[i].bytes);
    buf.notify();
    clearTimeout(buf.timerUpdate);
    if (buf._settleTimer) clearTimeout(buf._settleTimer);
    return buf;
  };
  // 某一列換成別的字；其他列與 pageState 不動（＝黏住）。
  const withRow = (row, text) => (buf) => {
    const real = buf.getRowText.bind(buf);
    const y = row < 0 ? buf.rows + row : row;
    buf.getRowText = (r, ...a) => (r === y ? text : real(r, ...a));
  };
  const cursorAt = (y) => (buf) => {
    buf.cur_y = y;
  };
  const action = (buf) => buf._resolveMouseRegionAt(0, BLANK_ROW).action;

  const SCREENS = [
    ["文章列表", searchRefineFx, "result"],
    ["看板列表", boardListFx, "fav"],
    ["信件列表", mailListFx, "mail"],
  ];
  const MUTATIONS = [
    ["標題列換掉", withRow(0, "【 投票中心 】")],
    ["欄位表頭不見", withRow(2, "")],
    ["底列 caption 換掉", withRow(-1, " 請選擇: ")],
    ["游標在表頭以上（列表上叫出的 prompt）", cursorAt(1)],
  ];

  test.each(SCREENS)("對照組：%s的空列退出", (_n, fx, name) => {
    const buf = bufOf(fx, name);
    expect(buf.isLineEmpty(BLANK_ROW)).toBe(true);
    expect(action(buf)).toBe("exit");
  });

  // 信件列表（pageState 1）文字認不出時走選單那條，不看空列規則 ⇒ 只驗游標。
  const cases = SCREENS.flatMap((s) =>
    (s[0] === "信件列表" ? MUTATIONS.slice(-1) : MUTATIONS).map((m) => [s[0], m[0], s[1], s[2], m[1]]),
  );
  test.each(cases)(
    "%s：%s → 不送",
    (_s, _m, fx, name, mutate) => {
      const buf = bufOf(fx, name);
      mutate(buf);
      expect(action(buf)).toBe("none");
    },
  );
});
