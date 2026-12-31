// 手機「更多」的分組（P40，src/components/MobileToolbar/more_sheet_layout.js）：常用的收成上面的
// 圖示格、少用的留在清單；太少就不收；順序照圖示格清單；每個常用項目都有短字。
import {
  splitMoreGrid,
  stableMoreSplit,
  MORE_GRID_KEYS,
  MORE_GRID_MIN,
  MORE_GRID_LABEL_KEYS,
  MORE_INPUT_TOOL_KEYS,
  ARTICLE_GRID_ORDER,
} from "../../src/components/MobileToolbar/more_sheet_layout";
import { zh_TW } from "../../src/js/zh_TW_messages";
import { en_US } from "../../src/js/en_US_messages";

describe("splitMoreGrid", () => {
  test("常用的進圖示格（照 MORE_GRID_KEYS 順序），其餘照原順序留在清單", () => {
    const visible = ["__unreadJump", "__markAllRead", "__help", "__threadNav", "__select", "__selectAll", "__settings", "__logout"];
    expect(splitMoreGrid(visible)).toEqual({
      grid: ["__unreadJump", "__markAllRead", "__select", "__selectAll", "__help"],
      tools: [],
      list: ["__threadNav", "__settings", "__logout"],
    });
  });

  test(`少於 ${MORE_GRID_MIN} 個就不收`, () => {
    const visible = ["__select", "__settings", "__logout"];
    expect(splitMoreGrid(visible)).toEqual({ grid: [], tools: [], list: visible });
  });

  test("設定、登出、文章導覽、上傳紀錄永遠不進圖示格", () => {
    for (const k of ["__settings", "__logout", "__threadNav", "__uploadHistory"]) {
      expect(MORE_GRID_KEYS).not.toContain(k);
    }
  });

  test("每個常用項目兩個語系都有短字", () => {
    for (const k of MORE_GRID_KEYS) {
      const key = MORE_GRID_LABEL_KEYS[k];
      expect(key).toBeTruthy();
      expect(zh_TW[key] && zh_TW[key].message).toBeTruthy();
      expect(en_US[key] && en_US[key].message).toBeTruthy();
    }
  });
});

// 開著時 context 變了：已經畫出來的項目不在圖示格與清單之間搬家（節點不換，手指下的 tap 不會被吃掉）。
describe("stableMoreSplit", () => {
  test("剛打開（prev=null）＝ splitMoreGrid", () => {
    const visible = ["__markAllRead", "__select", "__selectAll", "__settings"];
    expect(stableMoreSplit(visible, null)).toEqual(splitMoreGrid(visible));
  });

  test("原本在清單的不因圖示格湊滿而搬進去；新出現的常用項目在圖示格空著時進清單", () => {
    const prev = splitMoreGrid(["__select", "__settings", "__logout"]);
    const next = stableMoreSplit(["__select", "__selectAll", "__uploadImage", "__settings", "__logout"], prev);
    expect(next).toEqual({ grid: [], tools: [], list: ["__select", "__selectAll", "__uploadImage", "__settings", "__logout"] });
  });

  test("原本在圖示格的留著（就算少於下限）；新出現的常用項目跟進圖示格；消失的拿掉", () => {
    const prev = splitMoreGrid(["__markAllRead", "__select", "__selectAll", "__settings"]);
    const next = stableMoreSplit(["__select", "__help", "__settings"], prev);
    expect(next).toEqual({ grid: ["__select", "__help"], tools: [], list: ["__settings"] });
  });
});

// 文章畫面（grouped）：看文章用的排上面一組，打字／輸入才用的另成「輸入工具」一組；一項都不收。
describe("文章畫面的分組（grouped）", () => {
  const G = { grouped: true };
  // 文章畫面開「更多」時全部會出現的項目（照 MobileToolbar moreItems 的宣告順序）。
  const ARTICLE_VISIBLE = [
    "__help", "__share", "__readLater", "__longPush", "__editPost", "__saveLocal", "__threadNav",
    "__selectText", "__findText", "__articleInfo", "__select", "__selectAll",
    "__uploadImage", "__uploadHistory", "__paste", "__commandPalette",
    "__inputHelper", "__liveArticleHelper", "__settings", "__logout",
  ];

  test("閱讀動作在上面一組（分享、稍後閱讀、長推文、修改這篇、找字、資訊、選取文字、選取模式、說明），輸入工具另一組", () => {
    expect(splitMoreGrid(ARTICLE_VISIBLE, G)).toEqual({
      grid: ["__share", "__readLater", "__longPush", "__editPost", "__findText", "__articleInfo", "__selectText", "__select", "__help"],
      tools: ["__selectAll", "__uploadImage", "__paste", "__commandPalette"],
      list: ["__saveLocal", "__threadNav", "__uploadHistory", "__inputHelper", "__liveArticleHelper", "__settings", "__logout"],
    });
  });

  test("只換位置：兩組加清單恰好是原本出現的每一項，不多不少", () => {
    const { grid, tools, list } = splitMoreGrid(ARTICLE_VISIBLE, G);
    expect([...grid, ...tools, ...list].sort()).toEqual(ARTICLE_VISIBLE.slice().sort());
    // 同一組項目不拆時也全在圖示格（grouped 只是把圖示格切兩段）
    const flat = splitMoreGrid(ARTICLE_VISIBLE);
    expect([...grid, ...tools].sort()).toEqual(flat.grid.slice().sort());
    expect(list).toEqual(flat.list);
  });

  test("排序表涵蓋每個常用項目；輸入工具都是常用項目", () => {
    expect(ARTICLE_GRID_ORDER.slice().sort()).toEqual(MORE_GRID_KEYS.slice().sort());
    for (const k of MORE_INPUT_TOOL_KEYS) expect(MORE_GRID_KEYS).toContain(k);
  });

  test("不 grouped（列表）：順序與分組照舊，輸入工具留在同一個圖示格", () => {
    const visible = ["__markAllRead", "__help", "__select", "__selectAll", "__paste", "__commandPalette", "__settings"];
    expect(splitMoreGrid(visible, { grouped: false })).toEqual({
      grid: ["__markAllRead", "__select", "__selectAll", "__paste", "__commandPalette", "__help"],
      tools: [],
      list: ["__settings"],
    });
  });

  test(`下限算兩組加起來：輸入工具湊得到 ${MORE_GRID_MIN} 個就收`, () => {
    const visible = ["__select", "__selectAll", "__paste", "__settings"];
    expect(splitMoreGrid(visible, G)).toEqual({
      grid: ["__select"],
      tools: ["__selectAll", "__paste"],
      list: ["__settings"],
    });
    expect(splitMoreGrid(["__select", "__paste", "__settings"], G)).toEqual({
      grid: [],
      tools: [],
      list: ["__select", "__paste", "__settings"],
    });
  });

  test("開著時：已在某組的不搬家；新出現的進它該去的那組", () => {
    const prev = splitMoreGrid(["__share", "__select", "__paste", "__settings"], G);
    expect(prev).toEqual({ grid: ["__share", "__select"], tools: ["__paste"], list: ["__settings"] });
    const next = stableMoreSplit(["__share", "__findText", "__select", "__commandPalette", "__paste", "__settings"], prev, G);
    expect(next).toEqual({
      grid: ["__share", "__findText", "__select"],
      tools: ["__paste", "__commandPalette"],
      list: ["__settings"],
    });
  });

  test("開著時 grouped 變了（開機還沒認出文章就開了「更多」）：原本在圖示格的輸入工具不搬進新的一組", () => {
    const prev = splitMoreGrid(["__select", "__selectAll", "__paste", "__settings"]);
    expect(prev.tools).toEqual([]);
    const next = stableMoreSplit(["__share", "__select", "__selectAll", "__paste", "__settings"], prev, G);
    expect(next).toEqual({
      grid: ["__share", "__select", "__selectAll", "__paste"],
      tools: [],
      list: ["__settings"],
    });
  });
});
