// 整理我的最愛（js/fav_order_doc.js、docs/home-dashboard.md「整理我的最愛」）：一列怎麼讀、要做哪幾步、號碼怎麼算、
// 什麼時候可以答「確定刪除」、別處改過時怎麼接回使用者改的。
import {
  NEW_FOLDER,
  UP,
  applyStep,
  findFolder,
  folderMoves,
  canConfirmDelete,
  favListUnder,
  favOrderPage,
  folderName,
  isDeletePrompt,
  moveItem,
  orderChanged,
  pageMatches,
  parseFavOrderRow,
  planMoves,
  planSteps,
  rebaseEdits,
  renamePrompt,
  sameList,
  stepsSize,
  takeSteps,
  withIds,
} from "../../src/js/fav_order_doc";
import { loadBig5Tables } from "./helpers/load_big5_tables";

beforeAll(() => loadBig5Tables());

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

});

const LINE = { kind: "line", key: "line:", name: "" };
const folder = (name) => ({ kind: "folder", key: "folder:" + name, name });
const show = (list) => list.map((x) => (x.removed ? "-" : "") + (x.name || "--")).join(" ");

describe("刪、改名、加、排", () => {
  // upstream 的清單：刪掉第 at 項；加在最後再搬到游標那一列（move_in_current_folder(brdnum, curr)）。
  const pttDo = (list, s) => {
    const i = s.at - 1;
    if (s.do === "move") return pttMove(list, i, s.to - 1);
    if (s.do === "delete") return list.filter((_, j) => j !== i);
    // 接在目錄最後面，照原來的先後。
    if (s.do === "into")
      return list.map((x, j) => (j === i ? { ...x, in: [...(x.in || []), ...list.filter((_, k) => s.boards.includes(k + 1)).map((y) => y.name)] } : x)).filter((_, j) => !s.boards.includes(j + 1));
    if (s.do === "up") return list.filter((_, j) => !s.boards.includes(j + 1));
    if (s.do === "rename") return list.map((x, j) => (j === i ? { ...x, name: s.name } : x));
    const added = { kind: s.item.kind, name: s.item.kind === "line" ? "" : NEW_FOLDER, tag: "new" };
    return list.length ? pttMove([...list, added], list.length, i) : [added];
  };
  test("隨機改一通：照 PTT 的規則重放就是使用者要的；刪除在最前面、由下往上，刪的正是那一個", () => {
    const rnd = random(20270101);
    const int = (n) => Math.floor(rnd() * n);
    for (let round = 0; round < 200; ++round) {
      // tag ＝哪一個：目錄的名字會重複，分隔線都一樣。
      const base = withIds(
        Array.from({ length: int(25) }, (_, i) => {
          const k = int(4);
          return { ...(k === 0 ? LINE : k === 1 ? folder("F" + int(3)) : { kind: "board", key: "b" + i, name: "B" + i }), tag: i };
        }),
      );
      let items = base.map((x) => ({
        ...x,
        removed: int(4) === 0,
        name: x.kind === "folder" && int(3) === 0 ? "改" + int(2) : x.name,
      }));
      for (let n = int(5); n > 0; --n)
        items.splice(int(items.length + 1), 0, { id: 100 + n, kind: n % 2 ? "line" : "folder", name: n % 2 ? "" : n > 2 ? NEW_FOLDER : "新" + n, tag: "new" });
      for (let n = int(4); n > 0 && items.length > 1; --n) items = moveItem(items, int(items.length), int(items.length));
      const folders = items.filter((x) => x.kind === "folder");
      if (folders.length) items = items.map((x) => (x.kind === "board" && int(3) === 0 ? { ...x, into: folders[int(folders.length)].id } : x));
      // 一半的回合是在目錄裡：有些搬到上一層。
      if (round % 2) items = items.map((x) => (x.kind === "board" && int(4) === 0 ? { ...x, into: UP } : x));
      const steps = planSteps(base, items);
      let list = base;
      let mine = base;
      const went = [];
      for (const s of steps) {
        if (s.do === "up") {
          went.push(...list.filter((_, k) => s.boards.includes(k + 1)).map((x) => x.id));
          expect(s).toBe(steps.at(-1));
        } else expect(s.at >= 1 && s.at <= Math.max(1, list.length)).toBe(true);
        list = pttDo(list, s);
        mine = applyStep(mine, s);
        expect(names(mine)).toBe(names(list));
      }
      const { into, up } = folderMoves(items);
      expect(went.sort()).toEqual(items.filter(up).map((x) => x.id).sort());
      const plain = (l) => l.map((x) => (x.kind === "line" ? "--" : x.tag + x.name + (x.in || ""))).join(" ");
      const moved = (f) => base.filter((b) => items.some((x) => x.id === b.id && into(x) === f)).map((b) => b.name);
      const want = items.filter((x) => !x.removed && !into(x) && !up(x));
      expect(plain(list)).toBe(plain(want.map((x) => ({ ...x, in: x.kind === "folder" && moved(x).join() }))));
      const deletes = steps.filter((s) => s.do === "delete").map((s) => s.at);
      expect(deletes).toEqual(base.flatMap((x, i) => (items.find((y) => y.id === x.id).removed ? [i + 1] : [])).reverse());
      expect(steps.findLastIndex((s) => s.do === "delete")).toBe(deletes.length - 1);
      expect(planSteps(mine, want)).toEqual([]);
    }
  });

  test("搬進目錄一個看板算一項：分次時把一批切開", () => {
    const base = withIds([folder("F"), ...boards("ABC")]);
    const steps = planSteps(base, base.map((x) => (x.kind === "board" ? { ...x, into: 0 } : x)));
    expect(steps).toEqual([{ do: "into", at: 1, boards: [2, 3, 4] }]);
    expect(stepsSize(steps)).toBe(3);
    const more = [{ do: "delete", at: 9 }, ...steps, { do: "move", at: 1, to: 2 }];
    expect(takeSteps(more, 3)).toEqual([more[0], { do: "into", at: 1, boards: [2, 3] }]);
    expect(takeSteps(more, 9)).toEqual(more);
  });

  test("要搬到上一層的不用先排；有兩個的看板不給搬，只有在目錄裡才有上一層", () => {
    const base = boards("ABCD");
    const up = (x) => ({ ...x, into: UP });
    expect(planSteps(base, [base[1], up(base[3]), up(base[0]), base[2]])).toEqual([{ do: "up", boards: [1, 4] }]);
    expect(planSteps(base, [base[2], up(base[3]), base[0], base[1]])).toEqual([{ do: "move", at: 3, to: 1 }, { do: "up", boards: [4] }]);
    const two = withIds([...boards("A"), ...boards("A")]);
    expect(planSteps(two, two.map(up))).toEqual([]);
    expect([folderMoves(base).movable(base[0]), folderMoves(base, true).movable(base[0]), folderMoves(two, true).movable(two[0])]).toEqual([false, true, false]);
  });

  test("加在中間的不用再搬；加了又刪掉的什麼都不做", () => {
    const base = boards("AB");
    const line = { ...LINE, id: 9 };
    expect(planSteps(base, [base[0], line, base[1]])).toEqual([{ do: "add", at: 2, item: line }]);
    expect(planSteps(base, [base[0], { ...line, removed: true }, base[1]])).toEqual([]);
    expect(planSteps([], [line])).toEqual([{ do: "add", at: 1, item: line }]);
  });
});

describe("別處改過：接回使用者改的", () => {
  const edit = (base, map) => base.map((x) => ({ ...x, ...map[x.name] }));
  test("留下來的照使用者排的，不見的拿掉，多的排最後；要刪的、還沒加的都還在", () => {
    const base = boards("ABCD");
    const [a, b, c, d] = base;
    const added = { ...folder("我加的"), id: 7 };
    const r = rebaseEdits([d, c, { ...a, removed: true }, added, b], base, boards("XBADY"));
    expect(show(r.items)).toBe("D -A 我加的 B X Y");
    expect(names(r.base)).toBe("XBADY");
    expect(r.gone).toEqual([]);
    expect(new Set(r.items.map((x) => x.id)).size).toBe(r.items.length);
    expect(show(applySteps(r))).toBe("D 我加的 B X Y");
  });
  const applySteps = ({ base, items }) => planSteps(base, items).reduce(applyStep, base);

  test("要刪的已經不在 ⇒ 當刪好了；要改名的不在 ⇒ 說出來；已經是新名字 ⇒ 當改好了", () => {
    const base = withIds([folder("甲"), folder("乙"), folder("丙")]);
    const items = edit(base, { 甲: { removed: true }, 乙: { name: "乙二" }, 丙: { name: "丙二" } });
    const r = rebaseEdits(items, base, [folder("丙二")]);
    expect(show(r.items)).toBe("丙二");
    expect(r.gone).toEqual(["乙"]);
    expect(planSteps(r.base, r.items)).toEqual([]);
  });

  test("刪了一條分隔線、沒看到結果就停手 ⇒ 少掉的那一條就是它，不拿剩下的那條來刪；有兩個的看板也一樣", () => {
    for (const twin of [LINE, ...boards("T")]) {
      const base = withIds([...boards("A"), twin, ...boards("B"), twin, ...boards("C")]);
      const [a, , b, , c] = base;
      const items = base.map((x, i) => (i === 1 ? { ...x, removed: true } : x));
      const r = rebaseEdits(items, base, [a, b, twin, c]);
      expect(r.items.filter((x) => x.removed)).toEqual([]);
      expect(planSteps(r.base, r.items)).toEqual([]);
      // 兩條都要刪、只刪成一條：剩下的那條照樣要刪。
      const both = rebaseEdits(base.map((x, i) => ({ ...x, removed: i % 2 === 1 })), base, [a, b, twin, c]);
      expect(planSteps(both.base, both.items)).toEqual([{ do: "delete", at: 3 }]);
      // 一條都沒少：要刪的還是原來那條。
      const none = rebaseEdits(items, base, [...boards("X"), ...base]);
      expect(planSteps(none.base, none.items)).toContainEqual({ do: "delete", at: 3 });
    }
  });

  test("有同名的目錄又對不上 ⇒ 分不出是哪一個，刪除與改名都不帶過去；清單沒變就照帶", () => {
    const base = withIds([folder("同名"), ...boards("A"), folder("同名")]);
    const items = base.map((x, i) => (i === 2 ? { ...x, removed: true } : i === 0 ? { ...x, name: "改" } : x));
    expect(show(rebaseEdits(items, base, [folder("同名"), ...boards("AB"), folder("同名")]).items)).toBe("同名 A 同名 B");
    expect(show(rebaseEdits(items, base, [folder("同名"), ...boards("A")]).items)).toBe("同名 A");
    const same = rebaseEdits(items, base, base);
    expect(show(same.items)).toBe("改 A -同名");
    expect(planSteps(same.base, same.items)).toMatchObject([{ do: "delete", at: 3 }, { do: "rename", at: 1 }]);
  });

  test("要搬進目錄的：剛加的、改了名的目錄都跟得到；看板不在、目錄不在或分不出來的不帶過去並說出來", () => {
    const base = withIds([...boards("ABC"), folder("甲"), folder("乙")]);
    const mine = { ...folder("我的"), id: 9 };
    const items = [...edit(base, { A: { into: 9 }, B: { into: 3 }, C: { into: 4 }, 甲: { name: "甲二" } }), mine];
    const target = (r, name) => folderMoves(r.items).into(r.items.find((x) => x.name === name))?.name;
    // 甲的改名已經做好了、乙不見了；剛加的也加好了。
    const r = rebaseEdits(items, base, [folder(NEW_FOLDER), ...boards("CBA"), folder("甲二")], 9);
    expect(["A", "B", "C"].map((n) => target(r, n))).toEqual(["我的", "甲二", undefined]);
    expect([r.away, r.stuck]).toEqual([[], ["C"]]);
    const two = rebaseEdits(items, base, [...boards("BC"), folder("甲"), folder("甲"), folder("乙")]);
    expect([two.away, two.stuck]).toEqual([["A"], ["B"]]);
    expect(target(two, "C")).toBe("乙");
  });

  test("要搬到上一層的：還在就照帶，不在了說出來，變成兩個就留在原位", () => {
    const base = boards("ABC");
    const items = base.map((x) => ({ ...x, into: UP }));
    const r = rebaseEdits(items, base, boards("CCXB"));
    expect(r.items.filter(folderMoves(r.items).up).map((x) => x.name)).toEqual(["B"]);
    expect([r.away, r.stuck]).toEqual([["A"], ["C"]]);
  });

  test("記得的目錄在新的清單裡是第幾項：同名的靠編號，清單不一樣又同名就分不出來", () => {
    const list = [folder("甲"), ...boards("A"), folder("乙"), folder("甲")];
    expect(findFolder(list, 4, list)).toBe(4);
    expect(findFolder(list, 3, [folder("乙"), ...boards("AB")])).toBe(1);
    expect(findFolder(list, 4, [...list, LINE])).toBe(null);
    expect(findFolder(list, 3, [...list, folder("乙")])).toBe(null);
    expect(findFolder(list, 3, boards("A"))).toBe(null);
  });

  test("加的鍵送出去就斷線：多出來的那一個就是它，不再加一次；沒加成就還是要加", () => {
    const base = boards("A");
    const mine = { ...folder("我的"), id: 5 };
    const line = { ...LINE, id: 6 };
    const got = rebaseEdits([base[0], mine, line], base, [folder(NEW_FOLDER), ...boards("A")], 5);
    expect(planSteps(got.base, got.items).map((s) => s.do)).toEqual(["rename", "add", "move"]);
    const not = rebaseEdits([base[0], mine], base, boards("A"), 5);
    expect(planSteps(not.base, not.items).map((s) => s.do)).toEqual(["add", "rename", "move"]);
    // 不是我們送的：別人加的就是多一個。
    expect(show(rebaseEdits([base[0], mine], base, [folder(NEW_FOLDER), ...boards("A")]).items)).toBe("A 我的 " + NEW_FOLDER);
  });
});

test("目錄名稱：空的、放不下、畫不出來的擋下來", () => {
  expect(folderName("  常看的 ")).toEqual({ name: "常看的" });
  expect(folderName("  ")).toEqual({ problem: "favOrder_nameEmpty" });
  expect(folderName("一".repeat(24))).toEqual({ name: "一".repeat(24) });
  expect(folderName("一".repeat(24) + "a")).toEqual({ problem: "favOrder_nameLong" });
  expect(folderName("好😀讀")).toEqual({ problem: "favOrder_nameChars", chars: "😀" });
});

describe("一列怎麼讀（board.c#brdlist_renderer、brdlist_folder、brdlist_separator、brdlist_hidden）", () => {
  test.each([
    ["看板", "     1   C_Chat       閒談 ◎[希洽] 養成好習慣                  HOT somebody", { num: 1, kind: "board", name: "C_Chat", desc: "[希洽] 養成好習慣", unread: false }],
    ["未讀、游標", ">    2 ˇStock        學術 ◎[股版]                             爆! somebody", { num: 2, kind: "board", name: "Stock", unread: true, tagged: false }],
    ["D 開頭的看板", "     2   D_Test       學術 ◎測試", { num: 2, kind: "board", name: "D_Test", tagged: false }],
    ["標記過的", "     3 D Test         嘰哩 ◎測試", { num: 3, kind: "board", name: "Test", tagged: true }],
    ["隱板、群組", "    12)  Secret_1     秘密 Σ群組", { num: 12, kind: "board", name: "Secret_1" }],
    ["敘述裡有「目錄」「[禁入]」的還是看板", "     4   Books        文學 ◎目錄與 [禁入] 書單", { num: 4, kind: "board", name: "Books", blocked: false }],
    ["禁入的看板", "      5X  Gone         [禁入]  <目前無法進入此看板>", { num: 5, kind: "board", name: "Gone", blocked: true, tagged: false }],
    ["標記過的禁入、目錄", "      5XD Gone         [禁入]  <目前無法進入此看板>", { num: 5, name: "Gone", blocked: true, tagged: true }],
    ["標記過的目錄", "      6 D MyFavFolder  目錄 □常看的", { num: 6, kind: "folder", name: "常看的", tagged: true }],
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

  const frame = (rows, last, curY, mark = 2) => {
    const rowTexts = Array.from({ length: 24 }, () => "");
    rowTexts[0] = "【看板列表】                     批踢踢實業坊";
    rowTexts[2] = "   編號   看  板       類別   中   文   敘   述               人氣 板   主";
    rows.forEach((n, i) => (rowTexts[3 + i] = `${i + 1 === mark ? ">" : " "}${String(i + 1).padStart(5)}   ${n.padEnd(12)} 測試 ◎說明`));
    rowTexts[23] = last;
    return { rowTexts, rows: 24, curX: 22, curY };
  };
  const ASK = "你確定刪除嗎? [N/y]   ";
  const LIST = boards(["A1", "B1", "C1"]).map((x) => ({ ...x, key: "board:" + x.name.toLowerCase() }));
  const at2 = () => frame(["A1", "B1", "C1"], ASK, 23);

  test("可以答 y：問句、清單、標著的那一項都對", () => {
    expect(canConfirmDelete(at2(), LIST, 2)).toBe(true);
  });
  test.each([
    ["標著的是別項", () => frame(["A1", "B1", "C1"], ASK, 23, 3)],
    ["沒有標著哪一項", () => frame(["A1", "B1", "C1"], ASK, 23, 0)],
    ["標了兩項", () => { const f = at2(); f.rowTexts[5] = ">" + f.rowTexts[5].slice(1); return f; }],
    ["那一項的名稱不一樣", () => frame(["A1", "B2", "C1"], ASK, 23)],
    ["那一項的種類不一樣", () => { const f = at2(); f.rowTexts[4] = ">     2   MyFavFolder  目錄 □B1"; return f; }],
    ["別的列不一樣", () => frame(["A1", "B1", "D1"], ASK, 23)],
    ["清單少一項", () => frame(["A1", "B1"], ASK, 23)],
    ["清單不見了", () => frame([], ASK, 23)],
    ["問的是別件事", () => frame(["A1", "B1", "C1"], "刪除所有標記[N]?", 23)],
    ["預設變成刪除", () => frame(["A1", "B1", "C1"], "你確定刪除嗎? [Y/n]", 23)],
    ["欄位裡已經有字", () => frame(["A1", "B1", "C1"], ASK.trim() + "n", 23)],
    ["游標不在問句上", () => frame(["A1", "B1", "C1"], ASK, 4)],
    ["不是我的最愛", () => { const f = at2(); f.rowTexts[0] = "【主功能表】"; return f; }],
    ["新文章模式", () => { const f = at2(); f.rowTexts[2] = f.rowTexts[2].replace("編號", "總數"); return f; }],
  ])("不可以答 y：%s", (_n, make) => {
    expect(canConfirmDelete(make(), LIST, 2)).toBe(false);
  });
  test("底列被蓋掉也讀得到上面的清單；改名的提問讀得出欄位裡的字", () => {
    expect(isDeletePrompt(at2())).toBe(true);
    expect(favListUnder(at2())).toMatchObject({ lastNum: 3, cursorNum: 2 });
    const f = at2();
    f.rowTexts[22] = "請修改名稱: 常看的 board   ";
    expect(renamePrompt(f)).toBe(null);
    f.curY = 22;
    expect(renamePrompt(f)).toEqual({ field: "常看的 board" });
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
