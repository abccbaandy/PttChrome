// 修改自己發過的文章：讀編輯器畫面、鎖檔頭檔尾、算出要動哪幾行與鍵序（js/post_edit_doc.js、docs/post-edit.md）。
// 真的吃鍵、會畫畫面的編輯器在 post_edit.test.js。
import {
  applyHunk,
  bodyHunks,
  classifyPostEditScreen,
  colorCells,
  diffLines,
  docIs,
  editedLines,
  editedTitle,
  hunkFits,
  hunkKeys,
  joinParts,
  lineLocks,
  lockDoc,
  mergePage,
  moveKeys,
  nextDoc,
  pageIs,
  splitBody,
  titleHunk,
  visiblePart,
  wideLines,
} from "../../src/js/post_edit_doc";
import { b2u } from "../../src/js/string_util";
import { loadBig5Tables } from "./helpers/load_big5_tables";

beforeAll(() => loadBig5Tables());

const HEAD = ["作者: e2ealice (愛麗絲) 看板: Test", "標題: [心得] 洗冷氣", "時間: Wed Dec 30 10:00:00 2026", ""];

const at = (last, rows = {}) => {
  const rowTexts = Array.from({ length: 24 }, (_, i) => rows[i] || "");
  rowTexts[23] = last;
  return { rowTexts, rows: 24, curY: 23, curX: 0, typing: false, listed: false };
};
test.each([
  ["abandon", at(" ◆ 結束但不儲存 [y/N]?                                   [按任意鍵繼續]")],
  ["ownChoice", at("編輯: [1] 文章內文 [2] 我的留言 [q] 取消: ")],
  ["markdown", at("請選擇: [1] 繼續 Markdown 編輯 [2] 轉為 BBS ANSI 編輯 [q] 取消: ")],
  ["paid", at("文章已封存，修改文章要付 10 Ptt幣，確定嗎？[y/N]: ")],
  ["notice", at(" ◆ 文章已封存, 無法修改文章                              [按任意鍵繼續]")],
  ["raced", at("▄▄▄▄ 請按任意鍵繼續 ▄▄▄▄", { 5: "檔案全被其他人修改過，無法寫入。", 6: "新內容已存入您的暫存檔[0]。 請重新編輯。" })],
  ["pause", at("▄▄▄▄ 請按任意鍵繼續 ▄▄▄▄")],
  ["article", at("  瀏覽 第 1/1 頁 (100%)  目前顯示: 第 01~22 行  (y)回應(X)留言  (←)離開 ")],
  ["list", { ...at(" 文章列表  (^P)發表"), listed: true }],
  ["other", at("正在載入檔案...")],
])("畫面分類：%s", (kind, f) => {
  expect(classifyPostEditScreen(f).kind).toBe(kind);
});

// upstream 原始碼產的編輯器畫面、逐一破壞的在 parse_failure_degrade.test.js。
test("編輯器：這一頁從第幾行開始＝行號－游標列；游標還在底列＝畫到一半", () => {
  const f = { ...at(" 編輯文章  (^X)存檔   (^Z)說明║插入│aipm║ 65:  1 "), typing: true };
  expect(classifyPostEditScreen({ ...f, curY: 22 })).toEqual({ kind: "editor", line: 65, col: 1, y: 22, x: 0, top: 42, plainMode: true });
  expect(classifyPostEditScreen(f).kind).toBe("other");
});

test("顏色碼：亮白的 * 算，使用者自己打的灰色 * 不算", () => {
  const plain = { ch: "*", fg: 7, bg: 0 };
  const page = (y, x, c) => (r, col) => (r === y && col === x ? c : { ch: " ", fg: 7, bg: 0 });
  const coloredRows = (cell) => colorCells(cell, 24, 80).flatMap((keep, y) => (keep ? [y] : []));
  expect(coloredRows(page(3, 5, plain))).toEqual([]);
  expect(coloredRows(page(3, 5, { ...plain, fg: 15 }))).toEqual([3]);
  expect(coloredRows(page(3, 5, { ...plain, ch: "字", bg: 4 }))).toEqual([3]);
  // 底列本來就有顏色。
  expect(coloredRows(page(23, 5, { ...plain, fg: 0, bg: 7 }))).toEqual([]);
});

test("有顏色的列：去掉顏色碼之後留下的字；自己打的灰色 *[1m 留著，碼被右邊切掉也去得乾淨", () => {
  // {…} 裡的是亮白的。
  const shown = (text, cols = 40) => {
    const cells = [];
    let fg = 7;
    for (const ch of text) {
      if (ch === "{" || ch === "}") fg = ch === "{" ? 15 : 7;
      else cells.push({ ch, fg, bg: 0 });
    }
    const [keep] = colorCells((_, x) => cells[x] || { ch: " ", fg: 7, bg: 0 }, 2, cols);
    return keep && keep.map(([a, b]) => cells.slice(a, b).map((c) => c.ch).join("")).join("");
  };
  expect(shown("*[1m plain")).toBe(null);
  expect(shown("a{*[1;33m}yellow{*[m}b *[1m")).toBe("ayellowb *[1m");
  expect(shown("{*[m}")).toBe("");
  expect(shown("{*}x{*[}")).toBe("x");
  expect(shown("abc{*[1;3", 9)).toBe("abc");
  expect(shown("abc{*", 4)).toBe("abc");
});

describe("鎖檔頭與檔尾", () => {
  const body = (lines) => {
    const d = lockDoc(lines);
    return d && lines.slice(d.head, d.end);
  };
  test("新系統：只有內文，最後那個空行不算；自己打的簽名檔照樣改得到", () => {
    const d = lockDoc([...HEAD, "第一行", "", "--", "簽名", ""]);
    expect(d).toMatchObject({ head: 4, end: 8, board: "Test", title: "[心得] 洗冷氣", tail: false });
    // 檔案結尾沒有換行。
    expect(body([...HEAD, "第一行"])).toEqual(["第一行"]);
  });
  test("還沒換系統的 PTT：從發文時加的空行起全部鎖住（發信站、網址、編輯記錄、推文）", () => {
    const tail = ["", "--", "※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 1.2.3.4", "※ 文章網址: https://www.ptt.cc/bbs/Test/M.1.A.html", "推 e2ebob: 推 12/30 10:00", "※ 編輯: e2ealice (1.2.3.4), 12/30/2026 11:00:00", ""];
    const lines = [...HEAD, "第一行", "", "--", "簽名", ...tail];
    expect(body(lines)).toEqual(["第一行", "", "--", "簽名"]);
    expect(lockDoc(lines).tail).toBe(true);
    // 轉錄的只有空行、沒有 --；內文只剩空的也不會鎖到檔頭裡面。
    expect(body([...HEAD, "內文", "", "※ 發信站: 批踢踢實業坊(ptt.cc)", "※ 轉錄者: e2ealice"])).toEqual(["內文"]);
    expect(body([...HEAD, "※ 發信站: 批踢踢實業坊(ptt.cc)", ""])).toEqual([]);
  });
  test("四行檔頭少一行、換了樣子 ⇒ 不接管", () => {
    for (const i of [0, 1, 2, 3]) {
      expect(lockDoc([...HEAD.filter((_, j) => j !== i), "內文", "後面", ""])).toBe(null);
      expect(lockDoc([...HEAD.map((l, j) => (j === i ? "x" + l : l)), "內文", ""])).toBe(null);
    }
  });
});

test("分頁讀：重疊的列一樣才併；檔尾以下的 ~ 不算內容", () => {
  const lines = [];
  expect(mergePage(lines, ["a", "b", "c"], 0, 4)).toBe(true);
  expect(mergePage(lines, ["c", "d", "~"], 2, 4)).toBe(true);
  expect(lines).toEqual(["a", "b", "c", "d"]);
  expect(mergePage(lines, ["x", "d", "~"], 2, 4)).toBe(false);
});

test("一列最多畫 79 欄；寫到最右邊的才要按 End 量", () => {
  const w = "字".repeat(39);
  // 內部用 Big5 的站把放不下的左半邊畫成「?」；放得下的不會有。
  expect(visiblePart(w + "後面", "?")).toBe(w + "?");
  expect(visiblePart("x".repeat(76) + "  後面", "?")).toBe("x".repeat(76) + "  ?");
  for (const l of [w, w + "a後面", "x".repeat(200)]) expect(visiblePart(l, "?")).toBe(visiblePart(l));
  expect(visiblePart(w + "a後面")).toBe(w + "a");
  expect(visiblePart(w + "後面")).toBe(w);
  expect(wideLines(["x".repeat(77), "x".repeat(78), w], 0, 3)).toEqual([1, 2]);
  const doc = { lines: ["a", w], colored: [null, null], widths: new Map([[1, 82]]) };
  const free = (lines) => ({ lines, locks: lines.map(() => null) });
  expect(docIs(doc, free(["a", w + "後面"]))).toBe(true);
  expect(docIs(doc, free(["a", w]))).toBe(false);
  expect(docIs(doc, free(["a", w + "後面", ""]))).toBe(false);
});

describe("鎖住的行", () => {
  const long = "x".repeat(79);
  const doc = {
    lines: ["", "*[1mA*[m", "b", long, long, "*[31m" + "y".repeat(74), ""],
    colored: [null, "A", null, null, null, "y".repeat(74), null],
    widths: new Map([[3, 79], [4, 200]]),
  };
  const locks = [null, "A", null, null, 200, "y".repeat(74), null];
  const want = { lines: doc.lines, locks };

  test("有顏色的、量出來比畫面寬的才鎖；剛好寫滿的不鎖", () => {
    expect(lineLocks(doc)).toEqual(locks);
  });
  test("核對：字、哪幾行有顏色、太長的有多長，一樣不對就不是", () => {
    expect(docIs(doc, want)).toBe(true);
    const but = (i, v) => ({ lines: doc.lines, locks: locks.map((l, n) => (n === i ? v : l)) });
    for (const bad of [but(1, null), but(1, "B"), but(2, "b"), but(4, null), but(4, 201), but(2, 1)]) expect(docIs(doc, bad)).toBe(false);
  });
  test("換掉一段：後面鎖住的跟著移動；送鍵之前的防呆", () => {
    expect(nextDoc(want, { at: 2, del: ["b"], ins: ["c", "d"] }).locks).toEqual([null, "A", null, null, null, 200, "y".repeat(74), null]);
    expect(hunkFits({ at: 2, del: ["b", long], ins: [] }, want)).toBe(true);
    expect(hunkFits({ at: 2, del: [], ins: ["c"] }, want)).toBe(true);
    for (const h of [{ at: 1, del: ["*[1mA*[m"] }, { at: 3, del: [long, long] }, { at: 2, del: ["c"] }]) expect(hunkFits(h, want)).toBe(false);
  });

  const split = (body, lockAt) => splitBody({ lines: ["頭", ...body, ""], locks: [null, ...body.map((l, i) => (lockAt.includes(i) ? l : null)), null], head: 1, end: 1 + body.length });
  test("切段：沒有鎖住的就一段；連續的合成一塊；開頭結尾一定有一段", () => {
    expect(split(["a", ""], [])).toEqual([{ at: 1, locked: false, lines: ["a", ""] }]);
    expect(split([], [])).toEqual([{ at: 1, locked: false, lines: [] }]);
    expect(split(["R", "G", "a", "B"], [0, 1, 3])).toEqual([
      { at: 1, locked: false, lines: [] },
      { at: 1, locked: true, lines: ["R", "G"] },
      { at: 3, locked: false, lines: ["a"] },
      { at: 4, locked: true, lines: ["B"] },
      { at: 5, locked: false, lines: [] },
    ]);
    expect(splitBody({ ...want, head: 4, end: 6 })[1].lines).toEqual([long + "…", "y".repeat(74) + "…"]);
  });
  test("空的欄位：原來沒有行 ⇒ 沒有行；原來是空行 ⇒ 還是一個空行；字刪光 ⇒ 沒有行", () => {
    const parts = split(["R", "", "G", "a", "b"], [0, 2]);
    const texts = parts.map((p) => p.lines.join("\n"));
    expect(texts).toEqual(["", "R", "", "G", "a\nb"]);
    expect(bodyHunks(parts, texts)).toEqual({ hunks: [], empty: false });
    expect(joinParts(parts, texts)).toBe("R\n\nG\na\nb");
    expect(bodyHunks(parts, [" ", "R", " ", "G", ""]).hunks).toEqual([{ at: 4, del: ["a", "b"], ins: [] }]);
    expect(joinParts(parts, ["", "R", "", "G", ""])).toBe("R\n\nG");
    expect(bodyHunks(parts, ["上", "R", "中", "G", "a\nb\n下"]).hunks).toEqual([
      { at: 1, del: [], ins: ["上"] },
      { at: 2, del: [""], ins: ["中"] },
      { at: 6, del: [], ins: ["下"] },
    ]);
    // 沒有鎖住的：整篇刪光 ⇒ empty。
    expect(bodyHunks(split(["a"], []), [""]).empty).toBe(true);
    expect(bodyHunks(split(["a"], []), ["😀"]).empty).toBe(true);
  });
  test("一段一段比：字跟鎖住的行一樣也不會認錯", () => {
    const parts = split(["*[mx", "*[mx", "後"], [1]);
    expect(bodyHunks(parts, ["", "*[mx", "後"]).hunks).toEqual([{ at: 1, del: ["*[mx"], ins: [] }]);
    expect(bodyHunks(parts, ["*[mx", "*[mx", "*[mx\n後"]).hunks).toEqual([{ at: 3, del: [], ins: ["*[mx"] }]);
  });
});

test("編輯器這一頁跟預期的一樣嗎：檔尾以下是 ~", () => {
  const f = { rows: 5, rowTexts: ["b", "c   ", "~", "~", "底列"] };
  expect(pageIs(f, 1, ["a", "b", "c"])).toBe(true);
  expect(pageIs(f, 1, ["a", "b", "x"])).toBe(false);
  expect(pageIs(f, 1, ["a", "b", "c", "d"])).toBe(false);
  const w = "字".repeat(39);
  for (const [row, ok] of [[w, true], [w + "?", true], [w + "x", false]]) expect(pageIs({ rows: 2, rowTexts: [row, ""] }, 0, [w + "後面"])).toBe(ok);
  expect(pageIs({ rows: 2, rowTexts: [w + "?", ""] }, 0, [w])).toBe(false);
});

describe("使用者改好的內文", () => {
  test("原文裡有的行一個字都不動；其他的濾掉畫不出來的字、去掉行尾空白、太長先斷行", () => {
    const original = ["有😀的原文", "第二行"];
    expect(editedLines("有😀的原文\r\n第二行  \n新的😀\t一行 \n", original)).toEqual(["有😀的原文", "第二行", "新的    一行", ""]);
    const long = "字".repeat(400);
    const out = editedLines(long, original);
    expect(out.length).toBeGreaterThan(1);
    expect(out.join("")).toBe(long);
  });
  test("換成 PTT 會畫回來的那個字：同一個 Big5 碼的另一個 Unicode 字", () => {
    // 找一個來回會變的字：U+2027 與 U+00B7 這類共用一個碼。
    const drifted = ["·", "•", "‧", "∕", "╱", "～", "∼", "—"].filter((c) => {
      const out = editedLines(c, []);
      return out[0] && out[0] !== c;
    });
    for (const c of drifted) expect(editedLines(editedLines(c, [])[0], [])).toEqual(editedLines(c, []));
  });
});

describe("使用者改好的標題", () => {
  const old = "[心得] 洗冷氣";
  test.each([
    ["沒改", `${old} `, { title: null }],
    ["改了：去掉前後空白，中間的不動", " [心得]  洗 冷氣 ", { title: "[心得]  洗 冷氣" }],
    ["剛好 63 格", "a" + "字".repeat(31), { title: "a" + "字".repeat(31) }],
    ["太長", "字".repeat(32), { problem: "postEdit_titleTooLong" }],
    ["空的", "  ", { problem: "compose_needTitle" }],
    ["PTT 顯示不出來的字", "好😀熱😀", { problem: "postEdit_titleChars", chars: "😀" }],
    ["加上公告", "[公告] 停水", { problem: "postEdit_titleAnnounce" }],
    ["公告不在開頭 PTT 不管", "Re: [公告] 停水", { title: "Re: [公告] 停水" }],
  ])("%s", (_n, text, want) => {
    expect(editedTitle(text, old)).toEqual(want);
  });
  test("原來就不合規矩的：沒改不擋，改了才看；本來就是公告的可以改", () => {
    const long = "[公告] " + "字".repeat(35);
    expect(editedTitle(long, long)).toEqual({ title: null });
    expect(editedTitle(long + "字", long)).toEqual({ problem: "postEdit_titleTooLong" });
    expect(editedTitle("[公告] 停水", long)).toEqual({ title: "[公告] 停水" });
  });
  test("檔頭只換冒號後面", () => {
    expect(titleHunk(HEAD, "新的")).toEqual({ at: 1, del: ["標題: [心得] 洗冷氣"], ins: ["標題: 新的"] });
  });
});

const replay = (a, hunks) => [...hunks].reverse().reduce(applyHunk, a);
describe("差別", () => {
  test("只列有改的行：改一行、加一行、刪一行", () => {
    const a = ["一", "二", "三", "四", "五", "六"];
    const b = ["一", "二改", "三", "多的", "四", "六"];
    expect(diffLines(a, b)).toEqual([
      { at: 1, del: ["二"], ins: ["二改"] },
      { at: 3, del: [], ins: ["多的"] },
      { at: 4, del: ["五"], ins: [] },
    ]);
    expect(diffLines(a, a)).toEqual([]);
  });
  test("亂改一通也套得回去、沒改的行不在裡面", () => {
    let seed = 7;
    const rnd = (n) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    for (let round = 0; round < 60; ++round) {
      const a = Array.from({ length: rnd(12) }, () => "abcd"[rnd(4)]);
      const b = Array.from({ length: rnd(12) }, () => "abcd"[rnd(4)]);
      const hunks = diffLines(a, b);
      expect(replay(a, hunks)).toEqual(b);
      for (const h of hunks) for (const l of h.ins) expect(h.ins.filter((x) => x === l).length > h.del.filter((x) => x === l).length).toBe(true);
    }
  });
  test("整篇重貼、大到不比對 ⇒ 當成整段換掉", () => {
    const a = Array.from({ length: 2100 }, (_, i) => "a" + i);
    const b = Array.from({ length: 2000 }, (_, i) => "b" + i);
    expect(diffLines(a, b)).toEqual([{ at: 0, del: a, ins: b }]);
  });
});

describe("鍵序", () => {
  const keysOf = (h, lines) => {
    const k = hunkKeys(h, lines);
    return { ...k, keys: b2u(k.keys) };
  };
  const doc = [...HEAD, "一", "", "三", ""];
  test("走過去：回到行首、翻頁、再一行一行", () => {
    expect(moveKeys(5, 7, 24)).toBe("\x01\x1b[B\x1b[B");
    expect(moveKeys(60, 5, 24)).toBe("\x01" + "\x1b[5~".repeat(2) + "\x1b[A".repeat(11));
  });
  test("改一行：清空重打；空行不按 ^K（會把整行刪掉）", () => {
    expect(keysOf({ at: 4, del: ["一"], ins: ["壹"] }, doc)).toEqual({ start: 5, keys: "\x0b壹\x01", land: 5 });
    expect(keysOf({ at: 5, del: [""], ins: ["二"] }, doc)).toEqual({ start: 6, keys: "二\x01", land: 6 });
  });
  test("多的刪掉、少的先開空行再打", () => {
    expect(keysOf({ at: 4, del: ["一", ""], ins: [] }, doc)).toEqual({ start: 5, keys: "\x19\x19\x01", land: 5 });
    expect(keysOf({ at: 4, del: ["一", ""], ins: ["壹"] }, doc)).toEqual({ start: 5, keys: "\x0b壹\x1b[B\x01\x19\x01", land: 6 });
    expect(keysOf({ at: 6, del: [], ins: ["二", "二半"] }, doc)).toEqual({ start: 7, keys: "\r\x1b[A二\r二半\x01", land: 8 });
  });
  test("檔案結尾沒有換行：接在最後一行後面", () => {
    const noEnd = [...HEAD, "一"];
    expect(keysOf({ at: 5, del: [], ins: ["二"] }, noEnd)).toEqual({ start: 5, keys: "\x05\r二\x01", land: 6 });
    expect(keysOf({ at: 4, del: ["一"], ins: ["壹", "二"] }, noEnd)).toEqual({ start: 5, keys: "\x0b壹\x05\r二\x01", land: 6 });
  });
});
