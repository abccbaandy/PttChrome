// 列表好讀模式的滑鼠 hover（TermView.onListMouseMove）。直接以 stub `this` 呼叫
// prototype method —— 這條邏輯不碰真 DOM 以外的東西。
//
// 守住 2026-08 滑鼠重新設計的三件事：
//  (1) 總開關關掉 ⇒ 連 hover 都不該有（改版前這條路徑完全不看 useMouseBrowsing）；
//  (2) pointer 只給列表起點以右（pref mouseListClickStart；測試預設標題欄 col >= 30）；hover 列
//      （＝要上底色的列）兩種情況都認整列，底色的**寬度**另由 applyCursorHighlight
//      決定（與可點區同源，見 cursor_highlight.highlightColStart）；
//  (3) 左側退出帶（cols 0..EXIT_COL_END，2026-08 重新加回列表）：停在正文列的
//      左緣時亮提示帶＋back 指標，其餘一律關掉（不關的話從文章切回列表會留殘影）。
import { TermView } from "../../src/js/term_view";
import { LIST_HEADER_ROWS } from "../../src/js/list_window";
import { LIST_TITLE_COL_START } from "../../src/js/comment_parse";
import { EXIT_COL_END } from "../../src/js/mouse_regions";

const TITLE_COL = LIST_TITLE_COL_START + 5;
const AUTHOR_COL = LIST_TITLE_COL_START - 1;
const bodyRow = (idx) => LIST_HEADER_ROWS + idx;

function makeView({
  useMouseBrowsing = true,
  mouseLeftClick = true,
  mouseListClickStart = "title",
  mouseEdgePaging = true,
  listRenderMode = "buffer",
  bodyLen = 10,
} = {}) {
  const affordance = [];
  const highlightCalls = [];
  const v = Object.create(TermView.prototype);
  v.mouseLeftClick = mouseLeftClick;
  v.mouseListClickStart = mouseListClickStart;
  v.mouseEdgePaging = mouseEdgePaging;
  v._listHoverRow = -1;
  v.buf = {
    useMouseBrowsing,
    listRenderMode,
    rows: 24,
    cols: 80,
    BBSWin: { style: { cursor: "auto" } },
  };
  // 分派一律走 App.activeListSession（buf.listRenderOwner 決定是文章列表還是
  // 看板列表的 session）——term_view 不再直接讀 bbscore.listSession。
  const listSession = {
    // header 列數由 session 回答（term_view 不得自己挑常數，見
    // tests/unit/list_header_rows_source.test.js）。
    headerRows: () => LIST_HEADER_ROWS,
    // idx >= seq.length ＝ 短板補到 bodyRows 的空白列，沒有文章可 hover
    getListView: () => ({
      seq: Array.from({ length: bodyLen }, (_, i) => 100 + i),
      cursorAbs: 100,
      cursorPos: 0,
    }),
  };
  v.bbscore = {
    listSession,
    activeListSession: () =>
      v.buf.listRenderMode === "buffer" || v.buf.listRenderMode === "frozen"
        ? listSession
        : null,
  };
  v.setExitAffordance = (on) => affordance.push(!!on);
  v.applyCursorHighlight = () => highlightCalls.push(v._listHoverRow);
  const bands = [];
  v.setEdgeHintBand = (b) => bands.push(b);
  return { v, affordance, highlightCalls, bands };
}

describe("onListMouseMove", () => {
  test("停在標題欄的文章列：pointer + 上底色", () => {
    const { v, highlightCalls } = makeView();
    v.onListMouseMove(bodyRow(2), TITLE_COL);
    expect(v.buf.BBSWin.style.cursor).toBe("pointer");
    expect(v._listHoverRow).toBe(bodyRow(2));
    expect(highlightCalls).toEqual([bodyRow(2)]);
  });

  test("列表起點＝推文數：作者欄也給 pointer", () => {
    const { v, highlightCalls } = makeView({ mouseListClickStart: "push" });
    v.onListMouseMove(bodyRow(2), AUTHOR_COL);
    expect(v.buf.BBSWin.style.cursor).toBe("pointer");
    expect(v._listHoverRow).toBe(bodyRow(2));
    expect(highlightCalls).toEqual([bodyRow(2)]);
  });

  test("總開關關掉 ⇒ 點擊範圍也不生效（但整列本來就沒有 hover）", () => {
    const { v } = makeView({ useMouseBrowsing: false });
    v.onListMouseMove(bodyRow(2), AUTHOR_COL);
    expect(v.buf.BBSWin.style.cursor).toBe("auto");
    expect(v._listHoverRow).toBe(-1);
  });

  test("停在作者欄：不給 pointer，但整列照樣上底色", () => {
    const { v, highlightCalls } = makeView();
    v.onListMouseMove(bodyRow(2), AUTHOR_COL);
    expect(v.buf.BBSWin.style.cursor).toBe("auto");
    expect(v._listHoverRow).toBe(bodyRow(2));
    expect(highlightCalls).toEqual([bodyRow(2)]);
  });

  test("左鍵功能關閉：底色仍在，只是不再提示可點", () => {
    const { v } = makeView({ mouseLeftClick: false });
    v.onListMouseMove(bodyRow(2), TITLE_COL);
    expect(v.buf.BBSWin.style.cursor).toBe("auto");
    expect(v._listHoverRow).toBe(bodyRow(2));
  });

  test("總開關關閉：連 hover 都沒有", () => {
    const { v, highlightCalls } = makeView({ useMouseBrowsing: false });
    v.onListMouseMove(bodyRow(2), TITLE_COL);
    expect(v.buf.BBSWin.style.cursor).toBe("auto");
    expect(v._listHoverRow).toBe(-1);
    expect(highlightCalls).toEqual([]);
  });

  test("frozen（開文交易進行中）：不接受互動", () => {
    const { v } = makeView({ listRenderMode: "frozen" });
    v.onListMouseMove(bodyRow(2), TITLE_COL);
    expect(v._listHoverRow).toBe(-1);
  });

  test("header / footer / 短頁補列：沒有 hover", () => {
    const { v } = makeView({ bodyLen: 3 });
    [
      [0, TITLE_COL],
      [2, TITLE_COL],
      [bodyRow(9), TITLE_COL], // 只有 3 篇，第 9 格是 filler
    ].forEach(([row, col]) => {
      v.onListMouseMove(row, col);
      expect(v._listHoverRow).toBe(-1);
    });
  });

  test("停在標題／作者欄時退出提示帶一律關掉", () => {
    const { v, affordance } = makeView();
    v.onListMouseMove(bodyRow(1), TITLE_COL);
    v.onListMouseMove(bodyRow(1), AUTHOR_COL);
    expect(affordance).toEqual([false, false]);
  });

  test("同一列內移動不重複觸發重繪", () => {
    const { v, highlightCalls } = makeView();
    v.onListMouseMove(bodyRow(1), TITLE_COL);
    v.onListMouseMove(bodyRow(1), TITLE_COL + 3);
    expect(highlightCalls).toEqual([bodyRow(1)]);
  });
});

describe("左側退出帶（2026-08 重新加回列表）", () => {
  test("停在正文列的左 7 欄：亮提示帶 ＋ back 指標", () => {
    for (let col = 0; col < EXIT_COL_END; ++col) {
      const { v, affordance } = makeView();
      v.onListMouseMove(bodyRow(2), col);
      expect(affordance).toEqual([true]);
      expect(v.buf.BBSWin.style.cursor).toContain("back");
    }
  });

  test("退出帶上不上底色（與文章一致）：從有底色的列移進去要收掉", () => {
    const { v, highlightCalls } = makeView();
    v.onListMouseMove(bodyRow(2), TITLE_COL);
    expect(v._listHoverRow).toBe(bodyRow(2));
    v.onListMouseMove(bodyRow(2), 0);
    expect(v._listHoverRow).toBe(-1);
    expect(highlightCalls).toEqual([bodyRow(2), -1]);
  });

  test("第 7 欄起不再是退出帶", () => {
    const { v, affordance } = makeView();
    v.onListMouseMove(bodyRow(2), EXIT_COL_END);
    expect(affordance).toEqual([false]);
  });

  test("**不看**列表點擊起點（固定手勢，不是欄位判定）", () => {
    const { v, affordance } = makeView({ mouseListClickStart: "push" });
    v.onListMouseMove(bodyRow(2), 0);
    expect(affordance).toEqual([true]);
  });

  test("header / footer 的左緣不是退出帶（那幾列有功能鍵按鈕）", () => {
    // 邊緣翻頁關掉：否則那幾列先被翻頁區接走，量不到這條。
    const { v, affordance } = makeView({ bodyLen: 3, mouseEdgePaging: false });
    [0, 2, 23].forEach((row) => v.onListMouseMove(row, 0, row));
    expect(affordance).toEqual([false, false, false]);
  });

  // 文章不滿一頁（同標題列表、搜尋結果）：點下去本來就會退出，提示也要亮。
  test("短頁補的空白列：左 7 欄亮提示帶、不上底色；第 7 欄起什麼都沒有", () => {
    const { v, affordance } = makeView({ bodyLen: 3 });
    [bodyRow(3), bodyRow(9), 22].forEach((row) => v.onListMouseMove(row, 0, row));
    expect(affordance).toEqual([true, true, true]);
    expect(v._listHoverRow).toBe(-1);
    v.onListMouseMove(bodyRow(9), EXIT_COL_END, bodyRow(9));
    expect(affordance.at(-1)).toBe(false);
  });

  test("短頁補的空白列：左鍵關閉／總開關關閉／frozen 都不亮", () => {
    for (const opts of [{ mouseLeftClick: false }, { useMouseBrowsing: false }, { listRenderMode: "frozen" }]) {
      const { v, affordance } = makeView({ bodyLen: 3, ...opts });
      v.onListMouseMove(bodyRow(9), 0, bodyRow(9));
      expect(affordance).toEqual([false]);
    }
  });

  test("左鍵功能關閉：提示帶與 back 指標都不給", () => {
    const { v, affordance } = makeView({ mouseLeftClick: false });
    v.onListMouseMove(bodyRow(2), 0);
    expect(affordance).toEqual([false]);
    expect(v.buf.BBSWin.style.cursor).toBe("auto");
  });

  test("總開關關閉：連退出帶都沒有", () => {
    const { v, affordance } = makeView({ useMouseBrowsing: false });
    v.onListMouseMove(bodyRow(2), 0);
    expect(affordance).toEqual([false]);
    expect(v.buf.BBSWin.style.cursor).toBe("auto");
  });

  test("離開退出帶要關掉提示帶（不然留殘影）", () => {
    const { v, affordance } = makeView();
    v.onListMouseMove(bodyRow(2), 0);
    v.onListMouseMove(bodyRow(2), TITLE_COL);
    expect(affordance).toEqual([true, false]);
  });
});

// ── 邊緣翻頁區在列表好讀視窗裡 ────────────────────────────────────────────────
//
// 這條路最容易搞錯的一件事：body 區的 row 是**整段序列的 index**（可以到幾千），
// 而邊緣區的上下半分界必須用**螢幕列號**算 —— 所以 onListMouseMove 收第三個參數
// （App 用 mouse_geometry.rowFromClientY 算），兩套座標不可混用。
describe("onListMouseMove：邊緣翻頁區", () => {
  test("螢幕頂列＝Home、底列＝End，指標換成該區域的圖示", () => {
    const { v, bands } = makeView();
    v.onListMouseMove(bodyRow(2), 40, 0);
    expect(bands.at(-1)).toEqual({ colStart: 0, colEnd: 80, rowStart: 0, rowEnd: 1 });
    expect(v.buf.BBSWin.style.cursor).toContain("home");
    v.onListMouseMove(bodyRow(2), 40, 23);
    expect(bands.at(-1).rowStart).toBe(23);
    expect(v.buf.BBSWin.style.cursor).toContain("end");
  });

  test("右緣帶吃螢幕列號：同一個序列列，上半上一頁、下半下一頁", () => {
    const { v } = makeView();
    // 序列 index 一樣是第 500 列（捲了很久的長列表），只有螢幕位置不同。
    v.onListMouseMove(503, 70, 5);
    expect(v.buf.BBSWin.style.cursor).toContain("pageup");
    v.onListMouseMove(503, 70, 20);
    expect(v.buf.BBSWin.style.cursor).toContain("pagedown");
  });

  test("從有底色的列移到邊緣區 ⇒ 底色收掉、退出帶也不亮", () => {
    const { v, affordance, highlightCalls } = makeView();
    // 先停在一般文章列（底色亮著），再移到右緣帶。
    v.onListMouseMove(bodyRow(2), TITLE_COL, 5);
    expect(highlightCalls.at(-1)).toBe(bodyRow(2));
    v.onListMouseMove(bodyRow(2), 70, 20);
    expect(v._listHoverRow).toBe(-1);
    expect(highlightCalls.at(-1)).toBe(-1);
    expect(affordance.at(-1)).toBe(false);
  });

  test("左 7 欄仍然是退出帶（右緣帶不得搶走它）", () => {
    const { v, affordance, bands } = makeView();
    v.onListMouseMove(bodyRow(2), 0, 5);
    expect(affordance.at(-1)).toBe(true);
    expect(bands.at(-1)).toBe(null);
  });

  test("標題欄照常開文（中間那一大片一格都沒被邊緣區吃掉）", () => {
    const { v } = makeView();
    v.onListMouseMove(bodyRow(2), TITLE_COL, 5);
    expect(v.buf.BBSWin.style.cursor).toBe("pointer");
    expect(v._listHoverRow).toBe(bodyRow(2));
  });

  test("pref 關掉 ⇒ 一格都沒有邊緣區（退回找回之前的行為）", () => {
    const { v, bands } = makeView({ mouseEdgePaging: false });
    v.onListMouseMove(bodyRow(2), 70, 20);
    expect(bands.every((b) => b === null)).toBe(true);
    expect(v.buf.BBSWin.style.cursor).not.toContain("pagedown");
  });

  test("總開關關掉 ⇒ 同樣一格都沒有", () => {
    const { v, bands } = makeView({ useMouseBrowsing: false });
    v.onListMouseMove(bodyRow(2), 70, 0);
    expect(bands.every((b) => b === null)).toBe(true);
    expect(v.buf.BBSWin.style.cursor).toBe("auto");
  });

  // 這個功能的區域圖示跟著 mouseEdgePaging 走，**不跟 mouseLeftClick** —— 否則
  // 關掉「點標題開文」會得到一個點得下去卻完全沒有提示的翻頁區。
  // （PgUp／PgDn 區本來就不畫帶子，見下一條；帶子改用頂列 Home 來量。）
  test("關掉左鍵功能不影響邊緣區的指標與提示帶", () => {
    const { v, bands } = makeView({ mouseLeftClick: false });
    v.onListMouseMove(bodyRow(2), 70, 20);
    expect(v.buf.BBSWin.style.cursor).toContain("pagedown");
    v.onListMouseMove(bodyRow(2), 40, 0);
    expect(v.buf.BBSWin.style.cursor).toContain("home");
    expect(bands.at(-1)).not.toBe(null);
  });

  // PgUp／PgDn 區面積太大，半透明帶子會蓋住內文 ⇒ 只給指標、不畫帶子
  // （mouse_regions.visibleHintBand）。區域本身仍在：指標照換、底色照收。
  test("右緣 PgUp／PgDn：指標照換，但不畫提示帶", () => {
    const { v, bands } = makeView();
    v.onListMouseMove(bodyRow(2), 70, 5);
    expect(v.buf.BBSWin.style.cursor).toContain("pageup");
    expect(bands.at(-1)).toBe(null);
    v.onListMouseMove(bodyRow(2), 70, 20);
    expect(v.buf.BBSWin.style.cursor).toContain("pagedown");
    expect(bands.at(-1)).toBe(null);
  });
});
