// 按 End 從文末讀（反向讀取）：接合點以下（tail）的新格式留言也要整則認得。
// 症狀：接合完成前，黑名單的人只藏掉標頭列，第 2 行以後看得到；續行也不是卡片。
import { computeAnnotations } from "../../src/js/screen_annotations";
import { spliceShape } from "../../src/js/screen_annotate_cache";
import { row, seg } from "./helpers/screen_fixtures";
import { headRow, moreRow, THEME_NAMES } from "./helpers/modern_comment_rows";

const T = "12/23 10:00";
const J = 6;
const HEAD = [
  "作者  nina (n) 看板 Test",
  "標題  t",
  "時間  Mon Sep  1 12:00:00 2026",
  "內文",
  "--",
  "※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 1.2.3.4",
];
const enhance = {
  blacklist: new Set(["baduser"]),
  titleBlacklist: [],
  pageState: 3,
  easyReading: true,
  dropHidden: true,
  articleId: 1,
  showFloorNumbers: true,
  mergeSameAuthorComments: true,
  autoFixUrl: true,
  onAidClick() {},
  onFloorJump() {},
  reverseJunction: J,
};
const compute = (lines, reuse, shape) =>
  computeAnnotations(lines, enhance, null, false, {}, {}, {}, reuse || null, shape || null);
const plain = (a) => JSON.parse(JSON.stringify(Array.from(a, (x) => x || null)));
const hidden = (a) => Array.from(a, (x) => !!(x && x.hidden));

describe.each(THEME_NAMES)("主題 %s", (th) => {
  const comments = [];
  const users = ["gooduser", "baduser", "other", "baduser", "baduser", "gooduser"];
  users.forEach((u, i) => {
    comments.push(headRow(th, u, i === 5 ? ">>1 第一段" : "第一段", T, i + 1));
    comments.push(moreRow(th, u, "第二段"), moreRow(th, u, ""), moreRow(th, u, "第三段"));
  });
  const lines = HEAD.concat(comments).map((t) => row(seg(t)));
  const from = (t) => lines.slice(0, J).concat(lines.slice(t));

  test("文末那一頁：黑名單的人整則藏起來，別人的續行認得", () => {
    // 從第 2 則（黑名單）的標頭開始。
    const a = compute(from(J + 4)).annotations;
    expect(hidden(a).slice(J, J + 8)).toEqual([true, true, true, true, false, false, false, false]);
    expect(a[J + 5]).toMatchObject({ modernBody: true, pusher: "other" });
  });

  test("一頁從留言中間開始：標頭還沒讀到不硬認；往上一頁插進來之後整則藏起來", () => {
    const mid = from(J + 5); // baduser 的第 2 行起
    const first = compute(mid);
    expect(hidden(first.annotations).slice(J, J + 4)).toEqual([false, false, false, false]);
    const next = from(J + 2);
    const inc = compute(next, first.cache, spliceShape(mid, next));
    expect(hidden(inc.annotations).slice(J + 2, J + 7)).toEqual([true, true, true, true, false]);
  });

  test("逐頁往上插（任何切點）＝一次算完；插入點以下不相關的列沿用同一個物件", () => {
    for (let page = 1; page <= 9; ++page) {
      let prev = null;
      for (let t = lines.length - page; ; t = Math.max(J, t - page)) {
        const now = from(t);
        const inc = compute(now, prev && prev.out.cache, prev && spliceShape(prev.now, now));
        expect(plain(inc.annotations)).toEqual(plain(compute(now).annotations));
        if (prev) {
          const d = now.length - prev.now.length;
          // 舊的 tail 裡第一則標頭之後的列都不受上面插進來的影響（接合點那一列有標記，除外）。
          const old = prev.out.cache.base;
          const at = old.findIndex((x, i) => i >= J && x && x.userid !== undefined);
          if (at >= 0) for (let i = at; i < old.length; ++i) expect(inc.cache.base[i + d]).toBe(old[i]);
        }
        prev = { now, out: inc };
        if (t === J) break;
      }
    }
  });

  test("接合前不給「>>1」跳樓連結（那一樓在不在上面還不知道）", () => {
    const a = compute(lines).annotations;
    expect(a.filter((x) => x && x.floorRefs)).toEqual([]);
  });
});
