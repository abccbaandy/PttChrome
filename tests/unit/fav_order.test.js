// 整理我的最愛（js/fav_order.js、docs/home-dashboard.md「整理我的最愛」）。
//
// 真的 TermBuf／AnsiParser／CommandQueue，對面是照 upstream 寫的假 PTT（menu.c、board.c#fav_cmd_move／imovefav、
// fav.c#move_in_folder）。鎖的症狀：
//   1. 只搬真的換位置的，搬完 PTT 上的順序就是使用者排的；使用者排的時候人在主功能表。
//   2. 清單在別處改過、認不出、搬完不一樣、斷線 ⇒ 停手，使用者排的順序還在。
import { TermBuf } from "../../src/js/term_buf";
import { AnsiParser } from "../../src/js/ansi_parser";
import { CommandQueue } from "../../src/js/command_queue";
import { b2u, u2b } from "../../src/js/string_util";
import { FavOrder, FAV_ORDER_MAX_PAGES, MOVE_LIMIT } from "../../src/js/fav_order";
import { serializedOpHint } from "../../src/js/serialized_op_gate";
import { STORAGE_KEYS } from "../../src/js/user_data_keys";
import { setupI18n, i18n } from "../../src/js/i18n";
import { loadBig5Tables } from "./helpers/load_big5_tables";

beforeAll(() => {
  setupI18n();
  loadBig5Tables();
});
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const stubPrefs = (values) =>
  vi.stubGlobal("window", { localStorage: { getItem: (k) => (k === STORAGE_KEYS.prefs ? JSON.stringify({ values }) : null) } });

const say = (key, map) => i18n(key).replace(/#(\w+)#/g, (m, k) => String(map[k]));
const ROWS = 24;
const PAGE = 20;
const at = (row, text) => `\x1b[${row + 1};1H\x1b[m\x1b[K${text}`;
const CLEAR = "\x1b[m\x1b[2J";
const board = (n) => ({ board: n });
const LINE = { line: true };
const many = (n) => Array.from({ length: n }, (_, i) => board("B" + (i + 1)));
const label = (x) => x.board || x.folder || (x.gone ? "x" + x.gone : "--");

function rowOf(x, i, cursor) {
  const n7 = String(i + 1).padStart(7);
  const text = x.line
    ? `${n7}   ------------      ------------------------------------------`
    : x.folder
      ? `${n7}   MyFavFolder  目錄 □${x.folder}`
      : x.gone
        ? `${n7}X  ${x.gone.padEnd(13)}[禁入]  <目前無法進入此看板>`
        : `${String(i + 1).padStart(6)} ${x.unread ? "ˇ" : "  "}${x.board.padEnd(13)}測試 ◎${x.board} 的說明`;
  return cursor ? ">" + text.slice(1) : text;
}

// on：{ 狀態: (keys, ptt) => 換掉那一次的反應（回畫面；undefined ＝照常） }
function fakePtt(list, opts = {}) {
  const ptt = { list: [...list], state: "home", cur: opts.cur || 0, log: [], note: "", header: "   編號   看  板       類別   中   文   敘   述" };
  const screens = {
    home: () => CLEAR + at(0, "【主功能表】                 批踢踢實業坊") + at(13, "              (A)nnounce     【 精華公佈欄 】") + at(14, "            > (F)avorite     【 我 的 最愛 】") + at(23, " 主選單  12/31 週四 線上100人 (h)說明 ") + "\x1b[15;13H",
    list: () => {
      const top = Math.floor(ptt.cur / PAGE) * PAGE;
      let out = CLEAR + at(0, "【看板列表】                 批踢踢實業坊") + at(1, "[y]列出全部 [c]新文章 [/]搜尋") + at(2, ptt.header);
      if (!ptt.list.length) out += at(3, "          --- 空目錄，請按 a 新增或用 y 列出全部看板後按 z 增刪 ---");
      ptt.list.slice(top, top + PAGE).forEach((x, i) => (out += at(3 + i, rowOf(x, top + i, top + i === ptt.cur))));
      return out + at(23, " 我的最愛  (a)增加看板 (d)刪除 (M)移動位置      (←)回上層 (h)說明  ") + `\x1b[${4 + ptt.cur - top};1H`;
    },
    prompt: () => at(22, "請輸入新次序:\x1b[7m    \x1b[m") + "\x1b[23;14H",
    vmsg: () => at(23, ` ◆ ${ptt.note}  [按任意鍵繼續]`),
  };
  const go = (s) => screens[(ptt.state = s)]();
  ptt.move = (src, dst) => ptt.list.splice(dst, 0, ...ptt.list.splice(src, 1));
  ptt.go = go;
  ptt.press = (raw) => {
    const keys = b2u(raw).replace(/\f$/, "");
    ptt.log.push(keys);
    const custom = opts.on && opts.on[ptt.state] && opts.on[ptt.state](keys, ptt);
    if (custom !== undefined && custom !== false) return custom;
    if (keys === "") return go(ptt.state);
    const num = /^(\d*)\r$/.exec(keys);
    if (ptt.state === "home" && keys === "\x1af") return go("list");
    if (ptt.state === "list" && keys === "M") return go("prompt");
    if (ptt.state === "list" && keys === "q") return go("home");
    if (ptt.state === "vmsg" && keys === " ") return go("list");
    if (ptt.state === "list" && num && num[1]) {
      ptt.cur = Math.min(Number(num[1]), ptt.list.length) - 1; // stuff.c#search_num 夾回最後一項
      return go("list");
    }
    if (ptt.state === "prompt" && num) {
      const to = Number(num[1]) - 1;
      if (to < 0 || to >= ptt.list.length) return (ptt.note = "輸入範圍有誤!"), go("vmsg");
      ptt.move(ptt.cur, to);
      return go("list");
    }
    throw new Error(`假 PTT 在 ${ptt.state} 收到沒料到的鍵 ${JSON.stringify(keys)}`);
  };
  return ptt;
}

function setup(ptt) {
  const buf = new TermBuf(80, ROWS);
  buf.setView({ update() {}, updateCursorPos() {}, refreshCursorVisibility() {}, applyCursorHighlight() {}, blinkOn: false });
  buf.useMouseBrowsing = false;
  const parser = new AnsiParser(buf);
  const pending = [];
  const facts = () => ({
    rowTexts: Array.from({ length: ROWS }, (_, r) => buf.getRowText(r, 0, buf.cols)),
    rows: ROWS,
    curX: buf.cur_x,
    curY: buf.cur_y,
  });
  const core = {
    buf,
    connected: true,
    isConnected: () => core.connected,
    view: { _selfId: "e2eAlice", flashListHint: vi.fn() },
    homeDashboard: { state: { visible: true }, adoptFavorites: vi.fn(), markFavoritesStale: vi.fn() },
  };
  const show = (ansi) => {
    parser.feed(u2b(ansi));
    buf.notify();
    core.commandQueue.onSettle(null, facts());
  };
  core.commandQueue = new CommandQueue({ send: (keys) => pending.push(keys) });
  const fav = new FavOrder(core);
  // PTT 沒反應（畫面空的）就等佇列自己逾時、請它重畫。
  const pump = (steps = 2000) => {
    for (let i = 0; i < steps && (pending.length || !core.commandQueue.idle); ++i) {
      if (!pending.length) {
        vi.advanceTimersByTime(500);
        continue;
      }
      expect(pending).toHaveLength(1);
      const ansi = ptt.press(pending.shift());
      if (ansi) show(ansi);
    }
  };
  show(ptt.go("home"));
  const t = {
    core,
    fav,
    ptt,
    pending,
    pump,
    open: () => (fav.open(), pump(), fav.state),
    save: () => ((ptt.log.length = 0), fav.save(), pump(), fav.state),
    // 把頁面上的順序排成 PTT 清單的這個排列。
    arrange: (want) => {
      want.forEach((x, to) => {
        const from = fav.state.items.findIndex((y, i) => i >= to && y.name === (x.board || x.folder || x.gone || ""));
        fav.move(from, to);
      });
    },
    order: () => ptt.list.map(label).join(" "),
    shown: () => fav.state.items.map((x) => x.name || "--").join(" "),
    moved: () => ptt.log.filter((k) => k === "M").length,
  };
  return t;
}
const idle = (t) => {
  expect(t.ptt.state).toBe("home");
  expect(t.fav.active).toBe(false);
  expect(serializedOpHint(t.core)).toBe(null);
};

describe("排好存回去", () => {
  test("兩頁：看板、目錄、分隔線、進不去的看板都列出來；只搬換位置的，存完順序就是排的那樣", () => {
    const list = [...many(18), { folder: "常看的 board" }, LINE, { gone: "Hidden" }, LINE, { ...board("New"), unread: true }, board("Last")];
    const ptt = fakePtt(list, { cur: 22 });
    const t = setup(ptt);
    expect(t.open().phase).toBe("editing");
    // 排的時候人在主功能表，PTT 的游標還在原來那一項。
    idle(t);
    expect(ptt.cur).toBe(22);
    expect(ptt.log).toEqual(["\x1af", "1\r", "21\r", "23\r", "q"]);
    expect(t.shown()).toBe([...list.slice(0, 18).map(label), "常看的 board", "--", "Hidden", "--", "New", "Last"].join(" "));
    const adopted = t.core.homeDashboard.adoptFavorites.mock.lastCall[0];
    expect(adopted).toHaveLength(20);
    expect(adopted[18]).toEqual({ name: "New", desc: "New 的說明", unread: true });

    // New 移到最上面、B2 移到最後、目錄往上兩格。
    const want = [list[22], list[0], ...list.slice(2, 16), list[18], ...list.slice(16, 18), ...list.slice(19, 22), list[23], list[1]];
    t.arrange(want);
    expect(ptt.list).toEqual(list);
    expect(t.fav.moveCount()).toBe(3);
    t.fav.save();
    expect(t.fav.state.phase).toBe("saving");
    expect(serializedOpHint(t.core)).toBe(i18n("favOrder_busy"));
    t.pump();
    expect(t.order()).toBe(want.map(label).join(" "));
    expect(t.moved()).toBe(3);
    expect(t.fav.state).toBe(null);
    expect(t.core.view.flashListHint).toHaveBeenLastCalledWith(i18n("favOrder_saved"), 5000);
    expect(t.core.homeDashboard.adoptFavorites.mock.lastCall[0][0].name).toBe("New");
    idle(t);
  });

  test("往下搬、往上搬的號碼", () => {
    for (const [from, to, keys] of [[0, 3, "4\r"], [4, 1, "2\r"]]) {
      const t = setup(fakePtt(many(5)));
      t.open();
      t.fav.move(from, to);
      const want = t.shown();
      expect(t.save()).toBe(null);
      expect(t.order()).toBe(want);
      expect(t.ptt.log.slice(t.ptt.log.indexOf("M"))[1]).toBe(keys);
    }
  });

  test(`超過 ${MOVE_LIMIT} 項：先搬 ${MOVE_LIMIT} 項，說還有幾項，再按一次搬完`, () => {
    const t = setup(fakePtt(many(26)));
    t.open();
    const want = [...t.ptt.list].reverse();
    t.arrange(want);
    expect(t.fav.moveCount()).toBe(25);
    expect(t.save()).toMatchObject({ phase: "editing", note: say("favOrder_more", { n: 20, left: 5 }) });
    expect(t.moved()).toBe(MOVE_LIMIT);
    expect(t.shown()).toBe(want.map(label).join(" "));
    expect(t.save()).toBe(null);
    expect(t.moved()).toBe(5);
    expect(t.order()).toBe(want.map(label).join(" "));
  });

  test("首頁只換它自己會列的那幾頁", () => {
    const t = setup(fakePtt(many(130)));
    expect(t.open().items).toHaveLength(130);
    expect(t.core.homeDashboard.adoptFavorites.mock.lastCall[0]).toHaveLength(100);
  });

  test("沒有真的換順序 ⇒ 不送鍵", () => {
    const t = setup(fakePtt([board("A1"), LINE, board("B1"), LINE]));
    t.open();
    t.fav.move(1, 3);
    t.fav.move(1, 2);
    t.fav.move(1, 2);
    t.arrange([board("A1"), LINE, board("B1"), LINE]);
    t.save();
    expect(t.ptt.log).toEqual([]);
  });
});

describe("停手：不亂搬，使用者排的順序還在", () => {
  test("打開之後在別處改過 ⇒ 一個都不搬，換成最新的並接上使用者排的；再按一次才存", () => {
    const t = setup(fakePtt(many(4)));
    t.open();
    t.fav.move(3, 0);
    t.ptt.list = [board("B1"), board("New"), board("B3"), board("B4")];
    expect(t.save()).toMatchObject({ phase: "editing", error: i18n("favOrder_errChanged") });
    expect(t.moved()).toBe(0);
    expect(t.shown()).toBe("B4 B1 B3 New");
    idle(t);
    expect(t.save()).toBe(null);
    expect(t.order()).toBe("B4 B1 B3 New");
  });

  test("搬到一半順序不對 ⇒ 停，不再搬下一個；說搬好了幾項，再按一次會重新對過", () => {
    let bad = true;
    const t = setup(
      fakePtt(many(6), {
        on: {
          prompt: (keys, ptt) => {
            if (!bad || ptt.log.filter((k) => k === "M").length < 2 || !/^\d+\r$/.test(keys)) return undefined;
            ptt.move(ptt.cur, 5); // 搬到別的地方去了
            return ptt.go("list");
          },
        },
      }),
    );
    t.open();
    t.arrange(["B6", "B5", "B1", "B2", "B3", "B4"].map(board));
    const s = t.save();
    expect(s.phase).toBe("editing");
    expect(s.error).toContain(say("favOrder_partly", { n: 1 }));
    expect(t.moved()).toBe(2);
    expect(t.shown()).toBe("B6 B5 B1 B2 B3 B4");
    expect(t.core.homeDashboard.markFavoritesStale).toHaveBeenCalled();
    idle(t);
    bad = false;
    t.save();
    expect(t.save()).toBe(null);
    expect(t.order()).toBe("B6 B5 B1 B2 B3 B4");
  });

  test.each([
    ["按 M 被擋（關鍵字過濾中）", { list: (keys, ptt) => keys === "M" && ((ptt.note = "搜尋關鍵字時不能用這個功能，請先按 ← 取消關鍵字。"), ptt.go("vmsg")) }],
    ["按 M 沒有反應", { list: (keys, ptt) => keys === "M" && ptt.go("list") }],
    ["次序打進去被退（輸入範圍有誤）", { prompt: (keys, ptt) => /\d\r/.test(keys) && ((ptt.note = "輸入範圍有誤!"), ptt.go("vmsg")) }],
    ["提問收了號碼卻還停著", { prompt: (keys, ptt) => /\d\r/.test(keys) && ptt.go("prompt") }],
  ])("%s ⇒ 停，退回主功能表", (_n, on) => {
    const t = setup(fakePtt(many(4), { on }));
    t.open();
    t.fav.move(3, 0);
    expect(t.save()).toMatchObject({ phase: "editing", error: i18n("favOrder_errMove") });
    expect(t.order()).toBe("B1 B2 B3 B4");
    expect(t.shown()).toBe("B4 B1 B2 B3");
    idle(t);
  });

  test.each([
    ["新文章模式（第一欄是文章數）", many(3), (p) => (p.header = p.header.replace("編號", "總數"))],
    ["有一列認不出", many(3), (p) => (p.list[1] = { board: "" })],
  ])("打開時%s ⇒ 不接管，說明原因", (_n, list, mutate) => {
    const t = setup(fakePtt(list));
    mutate(t.ptt);
    expect(t.open()).toEqual({ phase: "refused", message: i18n("favOrder_errScreen") });
    expect(t.core.homeDashboard.adoptFavorites).not.toHaveBeenCalled();
    idle(t);
    t.fav.close();
    expect(t.fav.state).toBe(null);
  });

  test("一項、空的、太多項 ⇒ 說明原因", () => {
    for (const list of [many(1), []]) {
      const t = setup(fakePtt(list));
      expect(t.open()).toEqual({ phase: "refused", message: i18n("favOrder_errFew") });
      idle(t);
    }
    const t = setup(fakePtt(many(PAGE * FAV_ORDER_MAX_PAGES + 5)));
    expect(t.open()).toMatchObject({ phase: "refused", message: expect.stringContaining(String(PAGE * FAV_ORDER_MAX_PAGES)) });
    idle(t);
  });
});

describe("斷線、關掉", () => {
  test("排到一半斷線：頁面收掉、順序留著，重新連線再打開接回來；別的帳號不接", () => {
    const t = setup(fakePtt(many(4)));
    t.open();
    t.fav.move(3, 0);
    expect(t.fav.onDisconnect()).toBe(i18n("favOrder_kept"));
    expect(t.fav.state).toBe(null);
    expect(t.open()).toMatchObject({ phase: "editing", note: i18n("favOrder_keptBack") });
    expect(t.shown()).toBe("B4 B1 B2 B3");
    expect(t.save()).toBe(null);
    expect(t.order()).toBe("B4 B1 B2 B3");

    t.open();
    t.fav.move(3, 0);
    t.fav.onDisconnect();
    t.core.view._selfId = "e2ebob";
    expect(t.open().note).toBeUndefined();
    expect(t.shown()).toBe(t.order());
    // 沒排過就沒有話要說。
    expect(t.fav.onDisconnect()).toBe(null);
  });

  test("搬到一半斷線：不再送鍵，順序留著", () => {
    const t = setup(fakePtt(many(4)));
    t.open();
    t.fav.move(3, 0);
    t.ptt.log.length = 0;
    t.fav.save();
    t.pump(2);
    t.core.connected = false;
    expect(t.fav.onDisconnect()).toBe(i18n("favOrder_kept"));
    t.pending.length = 0; // 斷線前送出去的那一鍵
    const sent = t.ptt.log.length;
    t.core.commandQueue.dropForNewConnection();
    t.pump();
    expect(t.ptt.log.length).toBe(sent);
    expect(t.fav.active).toBe(false);
    expect(t.fav.state).toBe(null);
  });

  test("換過順序的要先問；讀到一半關掉 ⇒ 退回主功能表，頁面不再跳出來", () => {
    const t = setup(fakePtt(many(4)));
    t.open();
    t.fav.move(0, 1);
    t.fav.close();
    expect(t.fav.state).toMatchObject({ phase: "editing", leaving: true });
    t.fav.keepEditing();
    expect(t.fav.state.leaving).toBeUndefined();
    t.fav.close();
    t.fav.close();
    expect(t.fav.state).toBe(null);
    expect(t.order()).toBe("B1 B2 B3 B4");

    t.fav.open();
    t.fav.close();
    t.pump();
    expect(t.fav.state).toBe(null);
    idle(t);
  });

  test("不在主功能表、線路有人用 ⇒ 說明、不送鍵；設定關掉或安全模式 ⇒ 沒有", () => {
    const t = setup(fakePtt(many(4)));
    t.core._wireHolders.push({ owner: "x", rank: 1, hintOf: () => "忙" });
    expect(t.fav.open()).toBe(false);
    expect(t.core.view.flashListHint).toHaveBeenLastCalledWith("忙", 5000);
    t.core._wireHolders.pop();
    t.core.homeDashboard.state.visible = false;
    expect(t.fav.open()).toBe(false);
    expect(t.core.view.flashListHint).toHaveBeenLastCalledWith(i18n("favOrder_errElsewhere"), 5000);
    expect(t.ptt.log).toEqual([]);
    t.core.homeDashboard.state.visible = true;
    expect(t.fav.available()).toBe(true);
    for (const off of [{ enableFavOrder: false }, { nativeSafeMode: true }]) {
      stubPrefs(off);
      expect(t.fav.available()).toBe(false);
      expect(t.fav.open()).toBe(false);
    }
  });
});
