// 留言開頭的 >>12（js/floor_refs.js）與標註（comment_parse#annotateModernComment 的 floorRefs）。
import { parseFloorRefs } from "../../src/js/floor_refs";
import { computeAnnotations } from "../../src/js/screen_annotations";
import { row, seg } from "./helpers/screen_fixtures";
import { headRow, moreRow, THEME_NAMES } from "./helpers/modern_comment_rows";

const floors = (...hidden) => new Map(Array.from({ length: 20 }, (_, i) => [i + 1, hidden.includes(i + 1)]));
const parse = (s, f = floors()) => (parseFloorRefs(s, f) || []).map((r) => [s.slice(r.start, r.end), r.from, r.to]);

test("PTT 說明裡的三種寫法", () => {
  expect(parse(">>5 謝謝")).toEqual([[">>5", 5, 5]]);
  expect(parse(">>5-8 都是")).toEqual([[">>5-8", 5, 8]]);
  expect(parse(">>1, 4, 7 同意")).toEqual([[">>1", 1, 1], ["4", 4, 4], ["7", 7, 7]]);
  expect(parse(">>12謝謝")).toEqual([[">>12", 12, 12]]);
});

test("不是樓號的不認：不在開頭、後面的數字是別的東西、範圍顛倒", () => {
  expect(parse("請看 >>5")).toEqual([]);
  expect(parse(">> 5")).toEqual([]);
  expect(parse(">>1, 4月再說")).toEqual([[">>1", 1, 1]]);
  expect(parse(">>8-5")).toEqual([]);
});

test("還沒載入、被藏起來的不給點；範圍裡看得到一則就給", () => {
  expect(parse(">>99")).toEqual([]);
  expect(parse(">>5", floors(5))).toEqual([]);
  expect(parse(">>5-6", floors(5))).toEqual([[">>5-6", 5, 6]]);
  expect(parse(">>5-6", floors(5, 6))).toEqual([]);
});

describe.each(THEME_NAMES)("標註：主題 %s", (th) => {
  const T = "12/23 10:00";
  const go = () => {};
  const compute = (texts, over) =>
    computeAnnotations(
      texts.map((t) => row(seg(t))),
      { blacklist: new Set(), titleBlacklist: [], pageState: 3, easyReading: true, dropHidden: true, articleId: 1, onFloorJump: go, ...over },
      null, false, {}, {}, {}, null, null,
    ).annotations;
  const rows = [
    headRow(th, "amy", "第一則", T, 1),
    moreRow(th, "amy", "第二行"),
    headRow(th, "bob", ">>1 謝謝", T, 2),
    headRow(th, "carol", ">>9 還沒有這一樓", T, 3),
  ];
  const linkText = (a, i) => {
    const cells = [...rows[i]].flatMap((ch) => (ch.charCodeAt(0) > 0x7f ? [ch, ""] : [ch]));
    return ((a[i] && a[i].aids) || []).map((x) => cells.slice(x.startCol, x.endCol).join(""));
  };

  test("連結剛好蓋住 >>1；查不到的那一樓是普通文字", () => {
    const a = compute(rows);
    expect(linkText(a, 2)).toEqual([">>1"]);
    expect(linkText(a, 3)).toEqual([]);
  });
  test("那一樓被黑名單藏起來、開關關著、不是好讀 ⇒ 普通文字", () => {
    expect(linkText(compute(rows, { blacklist: new Set(["amy"]) }), 2)).toEqual([]);
    expect(linkText(compute(rows, { onFloorJump: null }), 2)).toEqual([]);
    expect(linkText(compute(rows, { easyReading: false }), 2)).toEqual([]);
  });
  test("點下去帶著樓號與那個連結", () => {
    const seen = [];
    const a = compute(rows, { onFloorJump: (...args) => seen.push(args) });
    a[2].aids[0].onClick("link");
    expect(seen).toEqual([[1, 1, "link"]]);
  });
});
