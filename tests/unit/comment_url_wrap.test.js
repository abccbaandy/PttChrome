// 新留言系統的留言裡，超過 60 欄的網址被 PTT 折成好幾列（nest commenttext.go#WrapComment）⇒ 每一列都是同一條
// 完整的連結（js/body_wrap.js#detectCommentWrappedUrls）。舊推文的同一件事見 url_wrap.test.js。
import { computeAnnotations } from "../../src/js/screen_annotations";
import { row, seg } from "./helpers/screen_fixtures";
import { headRow, moreRow, THEME_NAMES } from "./helpers/modern_comment_rows";

const T = "12/23 10:00";
const LONG = "https://www.example.com/news/2026/12/24/" + "a-very-long-slug-".repeat(6) + "end?id=123456";
const enhance = (over) => ({
  blacklist: new Set(), titleBlacklist: [], pageState: 3, easyReading: true, dropHidden: true, articleId: 1, autoFixUrl: true, ...over,
});
const compute = (texts, over, reuse) =>
  computeAnnotations(texts.map((t) => (Array.isArray(t) ? t : row(seg(t)))), enhance(over), null, false, {}, {}, {}, reuse || null, null);
// 照 WrapComment 把一則留言折成畫面列（全半形字都照格數）。
const comment = (th, user, text, no) => {
  const rows = [""];
  let w = 0;
  for (const ch of text) {
    const c = ch.charCodeAt(0) > 0x7f ? 2 : 1;
    if (w + c > 60) {
      rows.push("");
      w = 0;
    }
    rows[rows.length - 1] += ch;
    w += c;
  }
  return rows.map((t, i) => (i ? moreRow(th, user, t) : headRow(th, user, t, T, no)));
};
const cut = (text, r) => {
  const cells = [...text].flatMap((ch) => (ch.charCodeAt(0) > 0x7f ? [ch, ""] : [ch]));
  return cells.slice(r.startCol, r.endCol).join("");
};
const links = (rows, anns) => rows.map((t, i) => ((anns[i] && anns[i].wrapUrls) || []).map((r) => [cut(t, r), r.href]));

describe.each(THEME_NAMES)("主題 %s", (th) => {
  test("折成三列的網址：每一列都連到完整網址，底線不多不少", () => {
    const rows = comment(th, "amy", `來源 ${LONG} 看這篇`, 1);
    expect(rows).toHaveLength(3);
    const got = links(rows, compute(rows).annotations);
    expect(got.map((x) => x[0][1])).toEqual([LONG, LONG, LONG]);
    expect(got.map((x) => x[0][0]).join("")).toBe(LONG);
  });
  test("下一則留言、寫滿但不是網址的，不會接在一起", () => {
    const full = LONG.slice(0, 60);
    const next = [headRow(th, "amy", full, T, 1), headRow(th, "bob", "abc.html", T, 2)];
    expect(links(next, compute(next).annotations)).toEqual([[], []]);
    const words = comment(th, "amy", "x".repeat(75), 1);
    expect(links(words, compute(words).annotations)).toEqual([[], []]);
  });
});

test("黑名單藏起來的、關掉自動修復的不接", () => {
  const rows = comment("simple", "amy", LONG, 1);
  expect(links(rows, compute(rows, { blacklist: new Set(["amy"]) }).annotations).flat()).toEqual([]);
  expect(links(rows, compute(rows, { autoFixUrl: false }).annotations).flat()).toEqual([]);
});

test("網址剛好斷在一頁的最後一列、下一頁才接上 ⇒ 結果跟一次算完一樣", () => {
  const rows = [headRow("simple", "bob", "前面的留言", T, 1), ...comment("simple", "amy", LONG, 2)].map((t) => row(seg(t)));
  const texts = [headRow("simple", "bob", "前面的留言", T, 1), ...comment("simple", "amy", LONG, 2)];
  for (let cutAt = 1; cutAt < rows.length; ++cutAt) {
    const first = computeAnnotations(rows.slice(0, cutAt), enhance(), null, false, {}, {}, {}, null, null);
    const second = computeAnnotations(rows, enhance(), null, false, {}, {}, {}, first.cache, null);
    expect(links(texts, second.annotations)).toEqual(links(texts, compute(texts).annotations));
  }
});
