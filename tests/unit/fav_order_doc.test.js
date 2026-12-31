// 整理我的最愛（js/fav_order_doc.js、docs/home-dashboard.md「整理我的最愛」）：一列怎麼讀、要搬哪幾個、號碼怎麼算、
// 別處改過時怎麼接回使用者排的順序。
import {
  favOrderPage,
  moveItem,
  orderChanged,
  pageMatches,
  parseFavOrderRow,
  planMoves,
  rebaseOrder,
  sameList,
  withIds,
} from "../../src/js/fav_order_doc";

// upstream fav.c#move_in_folder 照抄（src、dst 是 board.c#imovefav 減過 1 的）。
function pttMove(list, src, dst) {
  const favh = [...list];
  if (src === dst) return favh;
  const tmp = favh[src];
  if (src < dst) for (let i = src; i < dst; i++) favh[i] = favh[i + 1];
  else for (let i = src; i > dst; i--) favh[i] = favh[i - 1];
  favh[dst] = tmp;
  return favh;
}
const boards = (names) => withIds([...names].map((n) => ({ kind: "board", key: "board:" + n, name: n })));
const names = (list) => list.map((x) => x.name).join("");
// 固定種子的亂數：紅的時候重跑是同一組。
const random = (seed) => () => (seed = (seed * 48271) % 2147483647) / 2147483647;

describe("要搬哪幾個、號碼怎麼算", () => {
  test("隨機排列：照 PTT 的插入規則搬完就是使用者排的順序，搬的次數最少、沒有白搬的", () => {
    const rnd = random(20261231);
    for (let round = 0; round < 300; ++round) {
      const n = 2 + Math.floor(rnd() * 40);
      const base = withIds(Array.from({ length: n }, (_, i) => ({ kind: "board", key: "b" + i, name: String(i) })));
      const order = [...base];
      for (let i = n - 1; i > 0; --i) {
        const j = Math.floor(rnd() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
      }
      const moves = planMoves(base, order);
      let list = base;
      for (const { from, to } of moves) {
        expect(from).not.toBe(to);
        expect(from >= 1 && to >= 1 && from <= n && to <= n).toBe(true);
        expect(moveItem(list, from - 1, to - 1)).toEqual((list = pttMove(list, from - 1, to - 1)));
      }
      expect(list).toEqual(order);
      const best = [];
      order.forEach((x, i) => (best[i] = 1 + Math.max(0, ...order.slice(0, i).map((y, j) => (y.id < x.id ? best[j] : 0)))));
      expect(moves).toHaveLength(n - Math.max(...best));
    }
  });

  test("往下搬、往上搬、沒動", () => {
    const base = boards("ABCDE");
    expect(planMoves(base, moveItem(base, 0, 3))).toEqual([{ from: 1, to: 4 }]);
    expect(planMoves(base, moveItem(base, 4, 0))).toEqual([{ from: 5, to: 1 }]);
    expect(planMoves(base, base)).toEqual([]);
  });

  test("兩條分隔線互換不算改過；換了別的才算", () => {
    const line = { kind: "line", key: "line:", name: "" };
    const base = withIds([line, { kind: "board", key: "board:a", name: "a" }, line]);
    expect(orderChanged(base, [base[2], base[1], base[0]])).toBe(false);
    expect(orderChanged(base, [base[1], base[0], base[2]])).toBe(true);
  });

  test("別處改過：留下來的照使用者排的，不見的拿掉，多的排最後；分隔線幾條就是幾條", () => {
    const base = boards("ABCD");
    const fresh = boards("XBADY");
    const got = rebaseOrder([base[3], base[2], base[0], base[1]], fresh);
    expect(names(got)).toBe("DABXY");
    expect(got.every((x) => fresh.includes(x))).toBe(true);
    const line = { kind: "line", key: "line:", name: "" };
    const lines = withIds([line, line]);
    expect(rebaseOrder([line, line, line], lines)).toEqual(lines);
  });
});

describe("一列怎麼讀（board.c#brdlist_renderer、brdlist_folder、brdlist_separator、brdlist_hidden）", () => {
  test.each([
    ["看板", "     1   C_Chat       閒談 ◎[希洽] 養成好習慣                  HOT somebody", { num: 1, kind: "board", name: "C_Chat", desc: "[希洽] 養成好習慣", unread: false }],
    ["未讀、游標", ">    2 ˇStock        學術 ◎[股版]                             爆! somebody", { num: 2, kind: "board", name: "Stock", unread: true }],
    ["標記過的", "     3 D Test         嘰哩 ◎測試", { num: 3, kind: "board", name: "Test" }],
    ["隱板、群組", "    12)  Secret_1     秘密 Σ群組", { num: 12, kind: "board", name: "Secret_1" }],
    ["敘述裡有「目錄」「[禁入]」的還是看板", "     4   Books        文學 ◎目錄與 [禁入] 書單", { num: 4, kind: "board", name: "Books", blocked: false }],
    ["禁入的看板", "      5X  Gone         [禁入]  <目前無法進入此看板>", { num: 5, kind: "board", name: "Gone", blocked: true }],
    ["目錄", "      6   MyFavFolder  目錄 □常看的 board", { num: 6, kind: "folder", name: "常看的 board" }],
    ["分隔線", "      7   ------------      ------------------------------------------", { num: 7, kind: "line" }],
    ["標記過的分隔線", ">     8 D ------------      ------------------------------------------", { num: 8, kind: "line" }],
  ])("%s", (_n, text, want) => {
    expect(parseFavOrderRow(text)).toMatchObject(want);
  });

  test.each([
    ["空的", ""],
    ["沒有編號", "         C_Chat       閒談 ◎[希洽]"],
    ["編號後面多了一欄", "     1 新增的欄 C_Chat       閒談 ◎[希洽]"],
  ])("認不出：%s", (_n, text) => {
    expect(parseFavOrderRow(text)).toBeNull();
  });

  test("一頁跟預期的那一段比：名稱、順序、有沒有畫完整頁", () => {
    const rowTexts = Array.from({ length: 24 }, () => "");
    rowTexts[0] = "【看板列表】                     批踢踢實業坊";
    rowTexts[2] = "   編號   看  板       類別   中   文   敘   述               人氣 板   主";
    rowTexts[23] = " 我的最愛  (a)增加看板 (d)刪除 (M)移動位置      (←)回上層 (h)說明  ";
    ["A1", "B1", "C1"].forEach((n, i) => (rowTexts[3 + i] = `${String(i + 1).padStart(6)}   ${n.padEnd(12)} 測試 ◎說明`));
    const page = favOrderPage({ rowTexts, rows: 24, curX: 0, curY: 4 });
    expect(page).toMatchObject({ topNum: 1, lastNum: 3, cursorNum: 2, full: false });
    expect(sameList(page.items, page.items.slice().reverse())).toBe(false);
    expect(pageMatches(page, page.items)).toBe(true);
    expect(pageMatches(page, moveItem(page.items, 0, 1))).toBe(false);
    // 後面還有、這頁卻沒畫滿 ⇒ 還在畫。
    expect(pageMatches(page, [...page.items, page.items[0]])).toBe(false);
  });
});
