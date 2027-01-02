import { describe, expect, it } from "vitest";
import {
  classifyEditScreen,
  commentEditTarget,
  commentListRows,
  editRows,
  isGoneText,
  readArea,
  sameContent,
  stepToFloor,
  tidyComment,
} from "../../src/js/comment_edit";

// 照 vtuikit.c#vta_layout／vta_draw 把文字畫成一格一格（全形字佔兩格，第二格是空字串）。
const W = 60;
const cw = (c) => (c < "\x80" ? 1 : 2);
function draw(text, minRows = 2) {
  const rows = [];
  text.split("\n").forEach((p, pi, all) => {
    let line = "";
    let w = 0;
    const cut = [];
    for (const c of p) {
      if (w + cw(c) > W) {
        cut.push(line);
        line = "";
        w = 0;
      }
      line += c;
      w += cw(c);
    }
    cut.push(line);
    cut.forEach((t, i) => rows.push({ t, end: i < cut.length - 1 ? "soft" : pi < all.length - 1 ? "nl" : "last" }));
  });
  const n = Math.max(minRows, Math.min(15, rows.length + 1));
  const cells = [[]]; // 第 0 列是提示
  for (let r = 0; r < n; ++r) {
    const line = [" ", " "].map((ch) => ({ ch, rev: false }));
    const put = (ch, rev) => line.push({ ch, rev });
    const o = rows[r];
    let used = 0;
    if (o) {
      for (const c of o.t) {
        put(c, true);
        if (cw(c) === 2) put("", true);
        used += cw(c);
      }
      const fill = o.end === "soft" ? W + 1 - used : o.end === "nl" || !text ? 1 : 0;
      for (let i = 0; i < fill; ++i) put(" ", true);
      used += fill;
      if (!fill) {
        put(" ", false);
        used += 1;
      }
    }
    for (; used < W + 1; ++used) put("_", false);
    while (line.length < 80) put(" ", false);
    cells.push(line);
  }
  cells.push([]); // 底列
  return cells;
}
const read = (text, minRows) => {
  const cells = draw(text, minRows);
  return readArea(
    (y, x) => cells[y][x] || { ch: " ", rev: false },
    (y, a, b) => cells[y].slice(a, b).map((c) => c.ch).join(""),
    0,
    cells.length,
  );
};

describe("從文字區讀回原文", () => {
  it.each([
    ["一行", "推這篇"],
    ["換行與空行", "第一行\n第二行\n\n第四行"],
    ["英文折行，折在空白上也不掉字", ("word ".repeat(30) + "end").trim()],
    ["全形折行", "字".repeat(100) + "\n下一段"],
    ["奇數欄的折行（列尾補一格）", "a" + "字".repeat(70)],
    ["剛好 59 欄才換行", "a" + "字".repeat(29) + "\nb"],
    ["剛好滿一列就結束", "字".repeat(30)],
    ["底線是使用者打的", "a_b__\n__c"],
    ["15 列全滿", Array.from({ length: 15 }, (_, i) => "第" + i + "行").join("\n")],
  ])("%s", (_, text) => {
    const r = read(text);
    expect(r.text).toBe(text);
    expect(r.clears).toBeGreaterThanOrEqual(text.split("\n").length);
  });
  // 從頭按 k 次 ^Y 之後剩下的（vtextarea 的 Ctrl('Y')：刪掉游標所在那一段連同換行；框裡只有這一則，空了就只響鈴）。
  const afterCtrlY = (text, k) => text.split("\n").slice(k).join("\n");
  it.each([
    ["兩行都剛好打滿才換行", ["字".repeat(30), "a".repeat(60), "最後一行"].join("\n")],
    ["15 行全部打滿", Array(15).fill("字".repeat(30)).join("\n")],
    ["打滿的行與折行混在一起", ["字".repeat(70), "b".repeat(60), "", "字".repeat(30), "尾"].join("\n")],
    ["一般自動折行的長留言", "word ".repeat(100).trim()],
  ])("REGRESSION 舊內容清得乾淨：%s", (_, text) => {
    expect(afterCtrlY(text, read(text).clears)).toBe("");
  });
  it("空的文字區是空字串；比一列寬的反白不是文字區", () => {
    expect(read("").text).toBe("");
    const wide = [[], Array.from({ length: 80 }, () => ({ ch: "x", rev: true })), []];
    expect(readArea((y, x) => wide[y][x], () => "", 0, 3)).toBeNull();
  });
  it("分不出來的兩種：滿 60 欄才換行接成一段，內容比對不受影響", () => {
    const text = "字".repeat(30) + "\n下一段";
    expect(read(text).text).toBe(text.replace("\n", ""));
    expect(sameContent(read(text).text, text)).toBe(true);
  });
});

const screen = (rows, last) => {
  const out = Array.from({ length: 24 }, () => "");
  for (const [y, t] of Object.entries(rows)) out[y] = t;
  out[23] = last;
  return out;
};
const LIST_HEAD = "  樓 層 | 作  者     | 內  容";
const LIST_FOOT = " 我的留言  (Enter)修改 (d)刪除 (PgUp)上頁 (PgDn)下頁          (←)離開 (h)說明";

describe("哪一種畫面", () => {
  it.each([
    ["list", screen({ 1: LIST_HEAD }, LIST_FOOT)],
    ["ownChoice", screen({}, "編輯: [1] 文章內文 [2] 我的留言 [q] 取消: ")],
    ["line", screen({ 22: "請編輯留言內容 (Tab/Ctrl-I 改為多行)" }, "  原文")],
    ["area", screen({ 19: "請編輯留言內容 (Enter換行, ^Y刪行, ^X送出, ^C取消)" }, " 修改留言 1/15 ")],
    ["areaConfirm", screen({ 19: "請編輯留言內容 (Enter換行, ^Y刪行, ^X送出, ^C取消)" }, "確定要送出嗎? (Y/S)送出 [N/E]繼續編輯 (Q/A)放棄: ")],
    ["giveUp", screen({ 19: "請編輯留言內容 (Enter換行, ^Y刪行, ^X送出, ^C取消)" }, "確定要放棄嗎？[y/N]: ")],
    ["deleteConfirm", screen({ 1: LIST_HEAD }, "確定要刪除此留言嗎？[y/N] ")],
    ["notice", screen({ 1: LIST_HEAD }, " ◆ 留言已修改。            [按任意鍵繼續]")],
    // 自己寫新留言的文字區不是修改：不可以拿來讀、拿來清。
    ["other", screen({ 19: "請輸入留言 (Enter換行, ^Y刪行, ^X送出, ^C取消)" }, " 編輯留言 1/15 ")],
  ])("%s", (kind, rows) => expect(classifyEditScreen(rows, 24).kind).toBe(kind));
});

describe("在清單上走到那一則", () => {
  const list = commentListRows(
    screen({ 1: LIST_HEAD, 2: ">      8 e2ealice     >>7 我也這樣覺得", 3: "      18 e2ealice     網址", 4: "      29 e2ealice     路過" }, LIST_FOOT),
    24,
  );
  it("內容（給刪除前確認用）；刪掉的認得出來", () => {
    expect(list.map((r) => r.text)).toEqual([">>7 我也這樣覺得", "網址", "路過"]);
    const gone = commentListRows(screen({ 2: ">      8 e2ealice     <已刪除>" }, LIST_FOOT), 24)[0];
    expect([gone.text, "<已移除>", "<已讀>", "我說 <已刪除>"].map(isGoneText)).toEqual([true, true, false, false]);
  });
  it("樓號、帳號、游標", () => {
    expect(list.map((r) => [r.row, r.floor, r.current])).toEqual([[2, 8, true], [3, 18, false], [4, 29, false]]);
  });
  it.each([
    [8, { here: true }],
    [29, { keys: "\x1b[B\x1b[B" }],
    [40, { keys: "\x1b[6~" }],
    [9, null],
  ])("第 %i 樓", (floor, want) => expect(stepToFloor(list, floor, "E2Ealice")).toEqual(want));
  it("樓號對、帳號不對就不走", () => expect(stepToFloor(list, 18, "e2ebob")).toBeNull());
});

it("整理成 PTT 收下的樣子，列數照整理後的算", () => {
  expect(tidyComment("\n\na  \n\n\n\nb\n ")).toBe("a\n\nb");
  expect(editRows("字".repeat(31) + "\n\n\n")).toBe(2);
});

describe("選單項", () => {
  const el = (pusher, floor) => ({
    getAttribute: (k) => ({ "data-pusher": pusher, "data-pusher-floor": floor })[k] ?? null,
  });
  const facts = { pageState: 3, lastRowText: "  瀏覽 第 1/1 頁 (100%)  目前顯示: 第 01~22 行  (y)回應(X)留言  (←)離開 ", pagerFromEssence: false };
  const ask = (o) => commentEditTarget({ el: el("e2ealice", "12"), selfId: "e2ealice", prefs: { enableCommentEdit: true }, facts, ...o });
  it("自己的、有樓號的才給", () => {
    expect(ask()).toBe(12);
    expect(ask({ el: el("e2ebob", "12") })).toBeNull();
    expect(ask({ el: el("e2ealice", null) })).toBeNull();
    expect(ask({ selfId: null })).toBeNull();
    expect(ask({ prefs: {} })).toBeNull();
  });
  it("精華區、舊系統、不在文章裡都不給", () => {
    expect(ask({ facts: { ...facts, pagerFromEssence: true } })).toBeNull();
    expect(ask({ facts: { ...facts, pageState: 2 } })).toBeNull();
    expect(ask({ facts: { ...facts, lastRowText: facts.lastRowText.replace("(X)留言", "(X%)推文") } })).toBeNull();
  });
});
