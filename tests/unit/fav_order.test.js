// 整理我的最愛（js/fav_order.js、docs/home-dashboard.md「整理我的最愛」）。
//
// 真的 TermBuf／AnsiParser／CommandQueue，對面是照 upstream 寫的假 PTT（menu.c、board.c#fav_cmd_*／imovefav、
// fav.c#move_in_folder、vtuikit.c#vgetstring_sz）。鎖的症狀：
//   1. 只動真的改過的，做完 PTT 上的就是使用者要的；使用者改的時候人在主功能表。
//   2. 清單在別處改過、認不出、做完不一樣、斷線 ⇒ 停手，使用者改的還在。
//   3. 刪除的問句上面標著的不是要刪的那一項 ⇒ 不會送出 y。
//   4. 搬進目錄、搬到上一層：只搬要搬的（以前留下的標記不會跟著走）、不會變兩個；哪一步停手都不留標記。
//   5. 目錄裡面：只動那個目錄；不確定在哪一層、分不出是哪一個目錄 ⇒ 什麼都不改。
import { TermBuf } from "../../src/js/term_buf";
import { AnsiParser } from "../../src/js/ansi_parser";
import { CommandQueue } from "../../src/js/command_queue";
import { b2u, u2b } from "../../src/js/string_util";
import { FavOrder, FAV_ORDER_MAX_PAGES, MOVE_LIMIT } from "../../src/js/fav_order";
import { UP } from "../../src/js/fav_order_doc";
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
const ASK_DELETE = "你確定刪除嗎? [N/y]";
const at = (row, text) => `\x1b[${row + 1};1H\x1b[m\x1b[K${text}`;
const CLEAR = "\x1b[m\x1b[2J";
const board = (n) => ({ board: n });
const LINE = { line: true };
const many = (n) => Array.from({ length: n }, (_, i) => board("B" + (i + 1)));
const dir = (name, ...inside) => ({ folder: name, in: inside });
const label = (x) => x.board || x.folder || (x.gone ? "x" + x.gone : "--");

function rowOf(x, i, cursor) {
  const n7 = String(i + 1).padStart(7);
  const d = x.tag_ ? "D" : " ";
  const text = x.line
    ? `${n7} ${d} ------------      ------------------------------------------`
    : x.folder
      ? `${n7} ${d} MyFavFolder  目錄 □${x.folder}`
      : x.gone
        ? `${n7}X${d} ${x.gone.padEnd(13)}[禁入]  <目前無法進入此看板>`
        : `${String(i + 1).padStart(6)} ${x.tag_ ? "D " : x.unread ? "ˇ" : "  "}${x.board.padEnd(13)}測試 ◎${x.board} 的說明`;
  return cursor ? ">" + text.slice(1) : text;
}

// on：{ 狀態: (keys, ptt) => 換掉那一次的反應（回畫面；undefined ＝照常） }
function fakePtt(list, opts = {}) {
  const ptt = { list: [...list], stack: [], state: "home", cur: opts.cur || 0, log: [], note: "", field: "", ask: ASK_DELETE, noFoot: false, header: "   編號   看  板       類別   中   文   敘   述" };
  Object.defineProperty(ptt, "dir", { get: () => ptt.stack.at(-1)?.dir || null });
  const here = () => (ptt.dir ? ptt.dir.in : ptt.list);
  const screens = {
    home: () => CLEAR + at(0, "【主功能表】                 批踢踢實業坊") + at(13, "              (A)nnounce     【 精華公佈欄 】") + at(14, "            > (F)avorite     【 我 的 最愛 】") + at(23, " 主選單  12/31 週四 線上100人 (h)說明 ") + "\x1b[15;13H",
    list: () => {
      const top = Math.floor(ptt.cur / PAGE) * PAGE;
      let out = CLEAR + at(0, "【看板列表】                 批踢踢實業坊") + at(1, "[y]列出全部 [c]新文章 [/]搜尋") + at(2, ptt.header);
      if (!here().length) out += at(3, "          --- 空目錄，請按 a 新增或用 y 列出全部看板後按 z 增刪 ---");
      here().slice(top, top + PAGE).forEach((x, i) => (out += at(3 + i, rowOf(x, top + i, top + i === ptt.cur))));
      if (ptt.cur >= 0 && ptt.noFoot) return out + `\x1b[${4 + ptt.cur - top};1H`;
      return out + at(23, " 我的最愛  (a)增加看板 (d)刪除 (M)移動位置      (←)回上層 (h)說明  ") + `\x1b[${4 + ptt.cur - top};1H`;
    },
    prompt: () => at(22, "請輸入新次序:\x1b[7m    \x1b[m") + "\x1b[23;14H",
    del: () => at(23, `${ptt.ask}\x1b[7m${ptt.field.padEnd(3)}\x1b[m`) + `\x1b[24;${u2b(ptt.ask).length + 1 + ptt.field.length}H`,
    name: () => at(22, `請修改名稱: \x1b[7m${ptt.field}${" ".repeat(49 - u2b(ptt.field).length)}\x1b[m`) + `\x1b[23;${13 + u2b(ptt.field).length}H`,
    vmsg: () => at(23, ` ◆ ${ptt.note}  [按任意鍵繼續]`),
  };
  const go = (s) => screens[(ptt.state = s)]();
  ptt.move = (src, dst) => here().splice(dst, 0, ...here().splice(src, 1));
  ptt.go = go;
  ptt.remove = (i) => here().splice(i, 1);
  // fav.c#fav_do_recursively：子目錄先，再輪到自己。
  const lists = (list = ptt.list) => [...list.flatMap((x) => (x.in ? lists(x.in) : [])), list];
  ptt.tagged = () => lists().flatMap((l) => l.filter((x) => x.tag_).map(label));
  const set = (list, i, tag_) => (list[i] = { ...list[i], tag_ });
  // board.c#board_cmd_tag：標完往下一項，最後一項之後回到第一項；同一個看板有兩個時標到前面那個（fav.c#fav_tag）。
  ptt.tag = (i) => {
    const l = here();
    const first = l.findIndex((x) => (l[i].board ? x.board === l[i].board : x === l[i]));
    set(l, first, !l[first].tag_);
    ptt.cur = (i + 1) % l.length;
  };
  ptt.untag = () => lists().forEach((l) => l.forEach((x, i) => x.tag_ && set(l, i, false)));
  // fav.c#fav_add_all_tagged_item：一個一個接到現在這個目錄最後面、從原來的地方拿掉，不查重複。
  ptt.addTagged = () => {
    for (const l of lists())
      for (const x of l.filter((y) => y.tag_)) {
        l.splice(l.indexOf(x), 1);
        here().push({ ...x, tag_: false });
      }
  };
  ptt.enter = () => {
    ptt.stack.push({ dir: here()[ptt.cur], back: ptt.cur });
    ptt.cur = 0;
  };
  ptt.leave = () => {
    ptt.cur = Math.min(ptt.stack.pop().back, here().length - 1);
  };
  const add = (item) => {
    // fav.h#FAV_MAXDEPTH（含最上層）：滿了不給加。
    if (item.folder && ptt.stack.length === 4) return (ptt.noFoot = true), (ptt.note = "目錄已達最大層數!!"), go("vmsg");
    if (here().filter((x) => !!x.line === !!item.line && !x.board).length >= 64) {
      ptt.noFoot = true; // 按掉之後不重畫底列
      return (ptt.note = `新增失敗，${item.line ? "分隔線" : "目錄"}/總最愛 數量達最大值。`), go("vmsg");
    }
    here().push(item);
    ptt.move(here().length - 1, ptt.cur);
    return go("list");
  };
  ptt.press = (raw) => {
    const keys = b2u(raw).replace(/\f$/, "");
    ptt.log.push(keys);
    const custom = opts.on && opts.on[ptt.state] && opts.on[ptt.state](keys, ptt);
    if (custom !== undefined && custom !== false) return custom;
    if (keys === "") return go(ptt.state);
    const num = /^(\d*)\r$/.exec(keys);
    if (ptt.state === "home" && keys === "\x1af") return go("list");
    if (ptt.state === "list" && keys === "M") return go("prompt");
    if (ptt.state === "list" && keys === "d") return (ptt.field = ""), go("del");
    if (ptt.state === "list" && keys === "T") return (ptt.field = here()[ptt.cur].folder), go("name");
    if (ptt.state === "list" && keys === "g") return add(dir("新的目錄"));
    if (ptt.state === "list" && keys === "L") return add({ line: true });
    if (ptt.state === "del") {
      if (keys === "\x03") ptt.field = "";
      else {
        ptt.field += keys.replace(/\r$/, "");
        if (!keys.endsWith("\r")) return go("del");
      }
      if (ptt.field[0] === "y") ptt.remove(ptt.cur);
      ptt.cur = Math.max(0, Math.min(ptt.cur, here().length - 1));
      return go("list");
    }
    if (ptt.state === "name") {
      const typed = keys.replace(/\r$/, "");
      ptt.field = typed[0] === "\x19" ? typed.slice(1) : ptt.field + typed;
      if (!keys.endsWith("\r")) return go("name");
      here()[ptt.cur] = { ...here()[ptt.cur], folder: ptt.field };
      return go("list");
    }
    if (ptt.state === "list" && keys === "q") return ptt.dir ? (ptt.leave(), go("list")) : go("home");
    if (ptt.state === "list" && keys === "t") return ptt.tag(ptt.cur), go("list");
    if (ptt.state === "list" && keys === "\x05") return ptt.untag(), go("list");
    if (ptt.state === "list" && keys === "\x01") return ptt.addTagged(), go("list");
    if (ptt.state === "list" && keys === "\r" && here()[ptt.cur].in) return ptt.enter(), go("list");
    if (ptt.state === "vmsg" && keys === " ") return go("list");
    if (ptt.state === "list" && num && num[1]) {
      ptt.noFoot = false;
      ptt.cur = Math.min(Number(num[1]), here().length) - 1; // stuff.c#search_num 夾回最後一項
      return go("list");
    }
    if (ptt.state === "prompt" && num) {
      const to = Number(num[1]) - 1;
      if (to < 0 || to >= here().length) return (ptt.note = "輸入範圍有誤!"), go("vmsg");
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
    show,
    open: () => (fav.open(), pump(), fav.state),
    // 裡面有刪除的要再按一次。
    save: () => ((ptt.log.length = 0), fav.save(), fav.state?.confirming && fav.save(), pump(), fav.state),
    id: (name) => fav.state.items.find((x) => x.name === name).id,
    remove: (name) => fav.setRemoved(t.id(name), true),
    rename: (name, to) => (fav.askName(t.id(name)), fav.setName(to)),
    into: (name, folder) => (fav.askFolder(t.id(name)), expect(fav.state.picking).toBe(t.id(name)), fav.setInto(t.id(name), t.id(folder))),
    inside: (...names) => names.reduce((l, name) => l.find((x) => x.folder === name).in, ptt.list).map(label).join(" "),
    enter: (name) => (fav.openFolder(t.id(name)), pump(), fav.state),
    up: (name) => (fav.askFolder(t.id(name)), expect(fav.state.picking).toBe(t.id(name)), fav.setInto(t.id(name), UP)),
    addFolder: (name) => (fav.askName(null), fav.setName(name)),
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
    expect(t.fav.stepCount()).toBe(3);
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
    expect(t.fav.stepCount()).toBe(25);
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

describe("刪、改名、加", () => {
  const LIST = [board("A1"), { folder: "舊的", tag: 1 }, LINE, board("B1"), { folder: "新的目錄", tag: 2 }, { gone: "Hidden" }];

  test("一次存回：刪除先問過才送，由下往上；改名、加目錄（同名的認得出剛加的那個）、加分隔線、排順序", () => {
    const t = setup(fakePtt(LIST, { cur: 5 }));
    t.open();
    t.remove("A1");
    t.remove("Hidden");
    t.rename("舊的", "常看的 板");
    t.addFolder("工作");
    t.fav.addLine();
    t.fav.move(6, 0);
    expect(t.shown()).toBe("工作 A1 常看的 板 -- B1 新的目錄 Hidden --");
    t.fav.save();
    expect(t.fav.state).toMatchObject({ phase: "editing", confirming: true });
    expect(t.fav.removals().map((x) => x.name)).toEqual(["A1", "Hidden"]);
    expect(t.ptt.log.filter((k) => k === "d")).toEqual([]);
    expect(t.save()).toBe(null);
    expect(t.order()).toBe("工作 常看的 板 -- B1 新的目錄 --");
    expect(t.ptt.list.map((x) => x.tag)).toEqual([undefined, 1, undefined, undefined, 2, undefined]);
    expect(t.ptt.log.filter((k) => /^(d|y\r|T|g|L|M)$/.test(k)).join("")).toBe("dy\rdy\rTLgTM");
    expect(t.core.homeDashboard.adoptFavorites.mock.lastCall[0].map((b) => b.name)).toEqual(["B1"]);
    idle(t);
  });

  test("隨機改幾輪：存完 PTT 上的就是頁面上的", () => {
    let seed = 7;
    const int = (n) => (seed = (seed * 48271) % 2147483647) % n;
    const t = setup(fakePtt(LIST));
    for (let round = 0; round < 6; ++round) {
      t.open();
      const { items } = t.fav.state;
      items.forEach((x) => int(4) === 0 && t.fav.setRemoved(x.id, true));
      items.forEach((x) => x.kind === "folder" && int(2) && (t.fav.askName(x.id), t.fav.setName("改" + int(9))));
      if (int(3)) t.addFolder("加" + round);
      if (int(3)) t.fav.addLine();
      for (let n = 0; n < 2; ++n) t.fav.move(int(t.fav.state.items.length), int(t.fav.state.items.length));
      const want = t.fav.state.items.filter((x) => !x.removed).map((x) => x.name || "--").join(" ");
      if (t.fav.dirty()) expect(t.save()).toBe(null);
      expect(t.order().replace("xHidden", "Hidden")).toBe(want);
      idle(t);
      t.fav.close();
    }
  });

  test("全部刪光、從空的開始加", () => {
    const t = setup(fakePtt([board("A1"), LINE], { cur: 1 }));
    t.open();
    t.fav.state.items.forEach((x) => t.fav.setRemoved(x.id, true));
    expect(t.save()).toBe(null);
    expect(t.ptt.list).toEqual([]);
    expect(t.core.homeDashboard.adoptFavorites).toHaveBeenLastCalledWith([]);
    idle(t);
    expect(t.open()).toEqual({ phase: "editing", items: [] });
    t.fav.addLine();
    t.addFolder("甲");
    expect(t.save()).toBe(null);
    expect(t.order()).toBe("-- 甲");
    idle(t);
  });

  test("復原、加了又刪、改回原名 ⇒ 沒有東西要存；不行的名稱不收", () => {
    const t = setup(fakePtt(LIST));
    t.open();
    t.remove("A1");
    t.fav.setRemoved(t.id("A1"), false);
    t.addFolder("甲");
    t.remove("甲");
    t.rename("舊的", "乙");
    t.rename("乙", "舊的");
    expect(t.fav.dirty()).toBe(false);
    for (const bad of [" ", "一".repeat(25), "😀"]) {
      t.rename("舊的", bad);
      expect(t.fav.state.naming).toMatchObject({ name: "舊的" });
      t.fav.close(); // 先收掉詢問，頁面還在
      expect(t.fav.state).toMatchObject({ phase: "editing" });
      expect(t.fav.state.naming).toBeUndefined();
    }
  });

  test(`合起來超過 ${MOVE_LIMIT} 步也分次；做好的刪除不再留在頁面上`, () => {
    const t = setup(fakePtt(many(24)));
    t.open();
    many(22).forEach((b) => t.remove(b.board));
    t.fav.addLine();
    expect(t.save()).toMatchObject({ note: say("favOrder_more", { n: 20, left: 4 }) });
    expect(t.shown()).toBe("B1 B2 B23 B24 --");
    expect(t.save()).toBe(null);
    expect(t.order()).toBe("B23 B24 --");
  });
});

describe("刪除：標著的不是要刪的那一項 ⇒ 不送 y", () => {
  const wrong = (change) => ({ list: (keys, ptt) => (keys === "d" ? (change(ptt), (ptt.field = ""), ptt.go("list") + ptt.go("del")) : undefined) });
  test.each([
    ["游標在別項", wrong((p) => (p.cur = 2))],
    ["那一項變成別的看板", wrong((p) => (p.list[1] = board("Other")))],
    ["那一項變成同名的目錄", wrong((p) => (p.list[1] = { folder: "B2" }))],
    ["前面多了一項", wrong((p) => p.list.unshift(board("New")))],
    ["後面少了一項", wrong((p) => p.list.pop())],
    ["問的字改了", wrong((p) => (p.ask = "你確定刪除嗎? [Y/n]"))],
    ["欄位裡已經有字", { list: (keys, p) => (keys === "d" ? ((p.field = "x"), p.go("del")) : undefined) }],
    ["按 d 沒有反應", { list: (keys, p) => (keys === "d" ? p.go("list") : undefined) }],
    ["按 d 出現一句訊息", { list: (keys, p) => (keys === "d" ? ((p.note = "不能刪"), p.go("vmsg")) : undefined) }],
  ])("%s", (_n, on) => {
    const ptt = fakePtt(many(4), { on });
    ptt.remove = vi.fn();
    const t = setup(ptt);
    t.open();
    t.remove("B2");
    expect(t.save()).toMatchObject({ phase: "editing", error: i18n("favOrder_errMove") });
    expect(ptt.log.filter((k) => k.includes("y"))).toEqual([]);
    expect(ptt.remove).not.toHaveBeenCalled();
    expect(t.fav.removals().map((x) => x.name)).toEqual(["B2"]);
    idle(t);
  });

  test("問句認不出來 ⇒ 什麼都不答，停在那裡告訴使用者", () => {
    const t = setup(fakePtt(many(3), { on: wrong((p) => (p.ask = "確定要移除? [N/y]")) }));
    t.open();
    t.remove("B2");
    expect(t.save().error).toContain(i18n("favOrder_notBack"));
    expect(t.ptt.log.filter(Boolean).at(-1)).toBe("d"); // 空的＝請 PTT 重畫
    expect(t.ptt.list).toHaveLength(3);
  });

  test("答了 y 之後清單跟預期不一樣 ⇒ 不再刪下一個", () => {
    const ptt = fakePtt(many(5));
    ptt.remove = (i) => ptt.list.splice(i, 2);
    const t = setup(ptt);
    t.open();
    t.remove("B1");
    t.remove("B3");
    const s = t.save();
    expect(s.error).toContain(i18n("favOrder_errMove"));
    expect(ptt.log.filter((k) => k === "d")).toHaveLength(1);
    expect(t.order()).toBe("B1 B2 B5");
    idle(t);
  });
});

describe("改名、加：停手", () => {
  const LIST = [board("A1"), { folder: "舊的" }];
  test.each([
    ["欄位裡不是舊名字", { list: (keys, p) => (keys === "T" ? ((p.field = "別的"), p.go("name")) : undefined) }, "別的"],
    ["打進去的字少了", { name: (keys, p) => (keys === "\x19新名字" ? ((p.field = "新名"), p.go("name")) : undefined) }, "舊的"],
    ["按 T 沒有反應", { list: (keys, p) => (keys === "T" ? p.go("list") : undefined) }, "舊的"],
  ])("%s ⇒ 不改，原來的名字還在", (_n, on, left) => {
    const t = setup(fakePtt(LIST, { on }));
    t.open();
    t.rename("舊的", "新名字");
    expect(t.save()).toMatchObject({ phase: "editing", error: i18n("favOrder_errMove") });
    expect(t.order()).toBe("A1 " + left);
    expect(t.shown()).toBe("A1 新名字");
    idle(t);
  });

  test("分隔線滿了：PTT 說的話給使用者看，清單照樣退得出來", () => {
    const list = [board("A1"), ...Array.from({ length: 64 }, () => LINE)];
    const t = setup(fakePtt(list));
    t.open();
    t.fav.addLine();
    expect(t.save().error).toBe(say("favOrder_errSaid", { said: "新增失敗，分隔線/總最愛 數量達最大值。" }));
    expect(t.ptt.list).toEqual(list);
    idle(t);
  });

  test("加好目錄、改名前停手 ⇒ 下一次只補改名，不再加一個", () => {
    let bad = true;
    const t = setup(fakePtt(LIST, { on: { list: (keys, p) => (keys === "T" && bad ? p.go("list") : undefined) } }));
    t.open();
    t.addFolder("甲");
    expect(t.save().error).toContain(say("favOrder_partly", { n: 1 }));
    bad = false;
    expect(t.save()).toBe(null);
    expect(t.order()).toBe("A1 舊的 甲");
  });

  test("別處改過：要刪的已經不在就當刪好了；要改名的目錄不在就說", () => {
    const t = setup(fakePtt([...LIST, board("B1")]));
    t.open();
    t.remove("B1");
    t.rename("舊的", "新名字");
    t.addFolder("甲");
    t.ptt.list = [board("A1"), board("C1")];
    const s = t.save();
    expect(s.error).toContain(i18n("favOrder_errChanged"));
    expect(s.error).toContain(say("favOrder_errGone", { names: "「舊的」" }));
    expect(t.ptt.log).not.toContain("d");
    expect(t.shown()).toBe("A1 甲 C1");
    expect(t.save()).toBe(null);
    expect(t.order()).toBe("A1 甲 C1");
  });
});

describe("把看板搬進目錄", () => {
  const LIST = () => [board("A1"), dir("舊的", board("Old")), LINE, board("B1"), dir("別的", { ...board("Stray"), tag_: true }), { ...board("C1"), tag_: true }, { gone: "Hidden" }, board("D1")];

  test("一次存回：搬進原有的與剛加的目錄（接在最後、照最上層的先後），同時刪、排；以前留下的標記不會跟著走", () => {
    const t = setup(fakePtt(LIST(), { cur: 3 }));
    t.open();
    t.addFolder("工作");
    t.into("D1", "舊的");
    t.into("Hidden", "工作");
    t.into("A1", "舊的");
    t.remove("B1");
    t.fav.move(5, 0);
    expect(t.fav.stepCount()).toBe(7); // 刪、加、改名、搬進三個、C1 往上
    expect(t.save()).toBe(null);
    expect(t.order()).toBe("C1 舊的 -- 別的 工作");
    expect(t.inside("舊的")).toBe("Old A1 D1");
    expect(t.inside("工作")).toBe("xHidden");
    expect(t.inside("別的")).toBe("Stray");
    expect(t.ptt.tagged()).toEqual([]);
    expect(t.ptt.log.filter((k) => /^(d|y\r|T|g|L|M|t|q|\r|[\x01\x05])$/.test(k)).join("")).toBe("dy\rgT\r\x05tt\r\x01q\x05t\r\x01qMq");
    expect(t.core.view.flashListHint).toHaveBeenLastCalledWith(i18n("favOrder_saved"), 5000);
    expect(t.core.homeDashboard.adoptFavorites.mock.lastCall[0].map((b) => b.name)).toEqual(["C1"]);
    idle(t);
  });

  test("隨機改幾輪：存完最上層與每個目錄裡面都是要的", () => {
    let seed = 11;
    const int = (n) => (seed = (seed * 48271) % 2147483647) % n;
    const t = setup(fakePtt([...many(22), dir("F0"), LINE, dir("F1", board("In"))]));
    for (let round = 0; round < 3; ++round) {
      t.open();
      t.addFolder("加" + round);
      t.fav.state.items.forEach((x) => int(6) === 0 && t.fav.setRemoved(x.id, true));
      t.fav.state.items.forEach((x) => x.kind === "folder" && int(2) && t.rename(x.name, "改" + round + x.id));
      const folders = t.fav.state.items.filter((x) => x.kind === "folder");
      t.fav.state.items.forEach((x) => x.kind === "board" && int(4) === 0 && t.fav.setInto(x.id, folders[int(folders.length)].id));
      t.fav.move(int(t.fav.state.items.length), int(t.fav.state.items.length));
      const was = new Map(t.ptt.list.map((x, i) => [t.fav._base[i].id, x.in || []]));
      const { items } = t.fav.state;
      const kept = items.filter((x) => !x.removed);
      const into = (x) => kept.find((f) => f.kind === "folder" && f.id === x.into);
      const moved = (f) => t.fav._base.filter((b) => kept.some((x) => x.id === b.id && into(x) === f)).map((b) => b.name);
      const want = kept.filter((x) => !into(x)).map((x) => [x.name || "--", x.kind === "folder" && [...(was.get(x.id) || []).map(label), ...moved(x)]]);
      expect(t.save()).toBe(null);
      expect(t.ptt.list.map((x) => [label(x), !!x.in && x.in.map(label)])).toEqual(want);
      expect(t.ptt.tagged()).toEqual([]);
      idle(t);
    }
  });

  test("目錄裡已經有的不搬、留在最上層並說出來；其餘照搬", () => {
    const t = setup(fakePtt([board("A1"), board("B1"), board("C1"), dir("工作", board("b1"), LINE)]));
    t.open();
    ["A1", "B1", "C1"].forEach((n) => t.into(n, "工作"));
    const already = say("favOrder_already", { name: "B1", folder: "工作" });
    expect(t.save()).toMatchObject({ phase: "editing", note: i18n("favOrder_saved") + " " + already });
    expect(t.fav.dirty()).toBe(false);
    expect(t.order()).toBe("B1 工作");
    expect(t.inside("工作")).toBe("b1 -- A1 C1");
    expect(t.ptt.log.filter((k) => k === "\x01")).toHaveLength(1);
    idle(t);
    // 只剩它 ⇒ 連 ^A 都不按。
    t.into("B1", "工作");
    expect(t.save().note).toContain(already);
    expect(t.ptt.log).not.toContain("\x01");
    expect(t.inside("工作")).toBe("b1 -- A1 C1");
    expect(t.ptt.tagged()).toEqual([]);
    idle(t);
  });

  test(`一個看板算一項，超過 ${MOVE_LIMIT} 項分次；目錄超過一頁也讀得完`, () => {
    const t = setup(fakePtt([dir("工作", ...Array.from({ length: PAGE }, (_, i) => board("In" + i))), ...many(23)]));
    t.open();
    many(23).forEach((b) => t.into(b.board, "工作"));
    expect(t.save()).toMatchObject({ note: say("favOrder_more", { n: 20, left: 3 }) });
    expect(t.shown()).toBe("工作 B21 B22 B23");
    expect(t.save()).toBe(null);
    expect(t.order()).toBe("工作");
    expect(t.ptt.list[0].in.slice(PAGE).map(label)).toEqual(many(23).map(label));
  });

  test("目錄、分隔線、有兩個的看板不給搬；沒有目錄就沒得搬；目錄要刪掉就留著，復原又算", () => {
    const t = setup(fakePtt([board("A1"), board("B1"), board("b1"), LINE, dir("工作")]));
    t.open();
    for (const x of t.fav.state.items.slice(1)) {
      t.fav.askFolder(x.id);
      expect(t.fav.state.picking).toBeUndefined();
      t.fav.setInto(x.id, t.id("工作"));
    }
    expect(t.fav.dirty()).toBe(false);
    t.into("A1", "工作");
    t.remove("工作");
    expect(t.fav._steps().map((s) => s.do)).toEqual(["delete"]);
    t.fav.askFolder(t.id("A1"));
    expect(t.fav.state.picking).toBeUndefined();
    t.fav.setRemoved(t.id("工作"), false);
    expect(t.fav._steps().map((s) => s.do)).toEqual(["into"]);
    t.fav.setInto(t.id("A1"), null);
    expect(t.fav.dirty()).toBe(false);
  });

  test("刪掉的目錄以後 id 換別人用，原本要搬進去的不會跟過去", () => {
    const t = setup(fakePtt([...many(21), dir("工作")]));
    t.open();
    t.into("B21", "工作");
    t.remove("工作");
    many(20).forEach((b) => t.remove(b.board));
    expect(t.save().note).toContain(say("favOrder_more", { n: 20, left: 1 }));
    t.addFolder("新的");
    expect(t.fav._steps().map((s) => s.do)).toEqual(["delete", "add", "rename", "move"]);
  });

  // 每一種停手：最上層、目錄裡面都沒有少東西，標記清掉，退回主功能表。
  const once = (key, react) => {
    let hit = false;
    return { list: (keys, p) => (keys === key && !hit ? ((hit = true), react(p), p.go("list")) : undefined) };
  };
  const never = (key, react = () => {}) => ({ list: (keys, p) => (keys === key ? (react(p), p.go("list")) : undefined) });
  const same = "A1 B1 工作 C1 | In";
  test.each([
    ["按 t 沒有反應", never("t"), same],
    ["標到別項", once("t", (p) => p.tag(3)), same],
    ["標第二個的時候第一個的不見了", { list: (keys, p) => (keys === "t" && p.cur === 1 ? (p.untag(), p.tag(1), p.go("list")) : undefined) }, same],
    ["以前的標記清不掉", { list: (keys, p) => (keys === "\x05" && !p.log.includes("t") ? ((p.list[3] = { ...p.list[3], tag_: true }), p.go("list")) : undefined) }, same, true],
    ["⏎ 進不去目錄", never("\r"), same],
    ["目錄裡有一列認不出", never("\r", (p) => (p.enter(), (p.dir.in[0] = { board: "" }))), null],
    ["按 ^A 沒有反應", never("\x01"), same],
    ["^A 之後目錄裡少了一項", never("\x01", (p) => (p.addTagged(), p.dir.in.pop())), "工作 C1 | In A1"],
    ["^A 沒有從最上層拿掉", never("\x01", (p) => p.dir.in.push(board("A1"), board("B1"))), "A1 B1 工作 C1 | In A1 B1"],
    ["搬完 ← 沒反應一次", { list: (keys, p) => (keys === "q" && p.dir && p.log.filter((k) => k === "q").length === 1 ? p.go("list") : undefined) }, "工作 C1 | In A1 B1"],
  ])("%s ⇒ 停，不留標記", (_n, on, want, stuck) => {
    const t = setup(fakePtt([board("A1"), board("B1"), dir("工作", board("In")), board("C1")], { on }));
    t.open();
    t.into("A1", "工作");
    t.into("B1", "工作");
    const s = t.save();
    expect(s).toMatchObject({ phase: "editing", error: expect.stringContaining(i18n("favOrder_errMove")) });
    expect(s.error.includes(i18n("favOrder_tagged"))).toBe(false);
    if (!stuck) expect(t.ptt.tagged()).toEqual([]);
    if (want === null) {
      // 不知道在哪一層 ⇒ 標記清掉就停在那裡，不再按。
      expect(s.error).toContain(i18n("favOrder_notBack"));
      expect(t.ptt.log.filter(Boolean).at(-1)).toBe("\x05");
      return;
    }
    expect(t.order() + " | " + t.inside("工作")).toBe(want);
    idle(t);
  });

  test("標記清不掉就說出來", () => {
    const t = setup(fakePtt([board("A1"), dir("工作")], { on: { list: (keys, p) => (p.log.includes("t") && /^[\x01\x05]$/.test(keys) ? p.go("list") : undefined) } }));
    t.open();
    t.into("A1", "工作");
    expect(t.save().error).toContain(i18n("favOrder_tagged"));
    expect(t.order()).toBe("A1 工作");
    idle(t);
  });

  test("目錄裡太多項 ⇒ 說原因、退出來", () => {
    const t = setup(fakePtt([board("A1"), dir("工作", ...many(PAGE * FAV_ORDER_MAX_PAGES + 1))]));
    t.open();
    t.into("A1", "工作");
    expect(t.save().error).toBe(say("favOrder_errManyInside", { n: PAGE * FAV_ORDER_MAX_PAGES }));
    expect(t.ptt.tagged()).toEqual([]);
    idle(t);
  });

  test("別處改過：看板不在了、目錄不在了都說出來，其餘接回來", () => {
    const t = setup(fakePtt([board("A1"), board("B1"), board("C1"), dir("甲"), dir("乙")]));
    t.open();
    t.into("A1", "甲");
    t.into("B1", "甲");
    t.into("C1", "乙");
    t.ptt.list = [board("C1"), dir("甲"), board("B1")];
    const s = t.save();
    expect(s.error).toContain(say("favOrder_errAway", { names: "「A1」" }));
    expect(s.error).toContain(say("favOrder_errStuck", { names: "「C1」" }));
    expect(t.ptt.log).not.toContain("t");
    expect(t.save()).toBe(null);
    expect(t.order() + " | " + t.inside("甲")).toBe("C1 甲 | B1");
  });
});

describe("打開目錄，在裡面整理", () => {
  const LIST = () => [board("A1"), LINE, dir("工作", board("W1"), LINE, board("W2"), dir("子", board("S1")), board("W3")), board("B1"), dir("空的")];

  test("排、刪、改名、加、搬進子目錄、搬到上一層，一次存回；存好留在這裡，回上一層看得到搬來的", () => {
    const t = setup(fakePtt(LIST(), { cur: 3 }));
    t.open();
    t.ptt.log.length = 0;
    expect(t.enter("工作")).toMatchObject({ phase: "editing" });
    expect(t.ptt.log).toEqual(["\x1af", "3\r", "\r", "q", "4\r", "q"]);
    expect(t.ptt.cur).toBe(3);
    expect(t.fav.folders()).toEqual(["工作"]);
    expect(t.shown()).toBe("W1 -- W2 子 W3");
    idle(t);
    t.remove("W1");
    t.rename("子", "裡面");
    t.addFolder("新");
    t.into("W2", "裡面");
    t.up("W3");
    t.fav.move(5, 0);
    t.fav.move(2, 5);
    expect(t.save()).toMatchObject({ phase: "editing", note: i18n("favOrder_saved") });
    expect(t.shown()).toBe("新 裡面 --");
    expect(t.inside("工作")).toBe("新 裡面 --");
    expect(t.inside("工作", "裡面")).toBe("S1 W2");
    expect(t.order()).toBe("A1 -- 工作 B1 空的 W3");
    expect(t.ptt.tagged()).toEqual([]);
    expect(t.ptt.log.filter((k) => /^(d|y\r|T|g|L|M|t|q|\r|[\x01\x05])$/.test(k)).join("")).toBe("\rdy\rT\rgT\r\x05t\r\x01qM\x05tq\x01\rqq");
    expect(t.core.homeDashboard.adoptFavorites.mock.lastCall[0].map((b) => b.name)).toEqual(["A1", "B1", "W3"]);
    idle(t);
    t.ptt.log.length = 0;
    t.fav.goUp();
    expect(t.fav.state).toMatchObject({ phase: "editing", from: 2 });
    expect(t.shown()).toBe("A1 -- 工作 B1 空的 W3");
    expect(t.fav.folders()).toEqual([]);
    expect(t.ptt.log).toEqual([]);
  });

  // 兩層隨機改：頁面上要的樣子 ＝ 存完 PTT 上的；別的目錄沒有動到。
  test("隨機改幾輪：目錄裡面、上一層、子目錄都是要的", () => {
    let seed = 23;
    const int = (n) => (seed = (seed * 48271) % 2147483647) % n;
    const t = setup(fakePtt([board("A1"), dir("同名", board("X1")), LINE, dir("同名", ...many(7), LINE, dir("F0"), dir("F1", board("In"))), board("B9")]));
    for (let round = 0; round < 3; ++round) {
      t.open();
      // 同名的有兩個，靠編號認。
      t.fav.openFolder(t.fav.state.items.filter((x) => x.name === "同名")[1].id);
      t.pump();
      const ptt = () => t.ptt.list.filter((x) => x.folder === "同名")[1].in;
      const was = new Map(ptt().map((x, i) => [i, x.in || []]));
      const top = t.order();
      t.addFolder("加" + round);
      t.fav.state.items.forEach((x) => x.kind !== "folder" && int(6) === 0 && t.fav.setRemoved(x.id, true));
      t.fav.state.items.forEach((x) => x.kind === "folder" && int(2) && (t.fav.askName(x.id), t.fav.setName("改" + round + x.id)));
      const folders = t.fav.state.items.filter((x) => x.kind === "folder");
      t.fav.state.items.forEach((x) => x.kind === "board" && int(2) && t.fav.setInto(x.id, int(2) ? UP : folders[int(folders.length)].id));
      for (let n = 0; n < 2; ++n) t.fav.move(int(t.fav.state.items.length), int(t.fav.state.items.length));
      const items = t.fav.state.items.filter((x) => !x.removed);
      const order = new Map(t.fav._base.map((x, i) => [x.id, i]));
      const ups = items.filter((x) => x.into === UP).map((x) => x.name);
      const moved = (f) => items.filter((x) => x.into === f.id).sort((a, b) => order.get(a.id) - order.get(b.id)).map((x) => x.name);
      const want = items.filter((x) => x.into == null).map((x) => [x.name || "--", x.kind === "folder" && [...(was.get(x.id) || []).map(label), ...moved(x)]]);
      const note = i18n("favOrder_saved");
      expect(t.save()).toMatchObject({ phase: "editing", note });
      expect(ptt().map((x) => [label(x), !!x.in && x.in.map(label)])).toEqual(want);
      expect(t.order().slice(0, top.length)).toBe(top);
      expect(t.order().slice(top.length).split(" ").filter(Boolean).sort()).toEqual(ups.sort());
      expect(t.ptt.list[1].in.map(label)).toEqual(["X1"]);
      expect(t.ptt.tagged()).toEqual([]);
      idle(t);
      t.fav.close();
    }
  });

  test("一層一層進到最深：在最裡面加目錄，PTT 說的話給使用者看；往上搬一層", () => {
    const t = setup(fakePtt([dir("一", dir("二", dir("三", dir("四", board("Deep"), board("Keep")))))]));
    t.open();
    for (const name of ["一", "二", "三", "四"]) {
      expect(t.fav.canOpen()).toBe(true);
      expect(t.enter(name).phase).toBe("editing");
    }
    expect(t.fav.canOpen()).toBe(false);
    expect(t.fav.folders()).toEqual(["一", "二", "三", "四"]);
    t.addFolder("五");
    expect(t.save().error).toBe(say("favOrder_errSaid", { said: "目錄已達最大層數!!" }));
    idle(t);
    t.remove("五");
    t.up("Deep");
    expect(t.save().note).toBe(i18n("favOrder_saved"));
    expect(t.inside("一", "二", "三")).toBe("四 Deep");
    expect(t.inside("一", "二", "三", "四")).toBe("Keep");
    idle(t);
    t.fav.back();
    expect(t.shown()).toBe("四 Deep");
    expect(t.fav.folders()).toEqual(["一", "二", "三"]);
  });

  test("空的目錄打得開、加得了；整個搬光也對", () => {
    const t = setup(fakePtt(LIST()));
    t.open();
    expect(t.enter("空的").items).toEqual([]);
    t.fav.addLine();
    expect(t.save().note).toBe(i18n("favOrder_saved"));
    expect(t.inside("空的")).toBe("--");
    t.fav.goUp();
    t.enter("工作");
    t.enter("子");
    t.up("S1");
    expect(t.save().items).toEqual([]);
    expect(t.inside("工作")).toBe("W1 -- W2 子 W3 S1");
    expect(t.inside("工作", "子")).toBe("");
    idle(t);
  });

  test("有沒存的就先問：留下、不存了、存回再去；刪除照樣先確認；沒存過的目錄不能打開", () => {
    const t = setup(fakePtt(LIST()));
    t.open();
    t.addFolder("剛加");
    t.ptt.log.length = 0;
    t.fav.openFolder(t.id("剛加"));
    expect(t.fav.state.note).toBe(say("favOrder_openUnsaved", { name: "剛加" }));
    t.fav.openFolder(t.id("工作"));
    expect(t.fav.state).toMatchObject({ leaving: true, to: { open: 2 } });
    t.fav.close(); // 收掉的是詢問
    expect(t.fav.state.leaving).toBeUndefined();
    t.fav.openFolder(t.id("工作"));
    t.fav.discard();
    t.pump();
    expect(t.fav.folders()).toEqual(["工作"]);
    expect(t.order()).toBe("A1 -- 工作 B1 空的");

    t.remove("W1");
    t.fav.back();
    expect(t.fav.state).toMatchObject({ leaving: true, to: { up: true } });
    t.fav.save(t.fav.state.to);
    expect(t.fav.state).toMatchObject({ confirming: true, to: { up: true } });
    t.fav.save(t.fav.state.to);
    t.pump();
    expect(t.fav.folders()).toEqual([]);
    expect(t.inside("工作")).toBe("-- W2 子 W3");

    // 改了名的目錄：存好接著打開。
    t.rename("工作", "上班");
    t.fav.openFolder(t.id("上班"));
    t.core.homeDashboard.state.visible = false; // 首頁比我們晚一步知道回到主功能表
    t.fav.save(t.fav.state.to);
    t.core.homeDashboard.state.visible = true;
    expect(t.fav.state.error).toBe(i18n("favOrder_errElsewhere"));
    t.fav.openFolder(t.id("上班"));
    t.fav.save(t.fav.state.to);
    t.core.homeDashboard.state.visible = false;
    t.pump();
    expect(t.fav.folders()).toEqual(["上班"]);
    expect(t.shown()).toBe("-- W2 子 W3");
    idle(t);
  });

  test("上一層已經有的不搬、不按 ^A，說出來；其餘照搬", () => {
    const t = setup(fakePtt([dir("工作", board("a1"), board("W1")), board("A1")]));
    t.open();
    t.enter("工作");
    t.up("a1");
    t.up("W1");
    expect(t.save().note).toBe(i18n("favOrder_saved") + " " + say("favOrder_alreadyUp", { name: "a1" }));
    expect(t.order()).toBe("工作 A1 W1");
    expect(t.inside("工作")).toBe("a1");
    t.up("a1");
    t.save();
    expect(t.ptt.log).not.toContain("\x01");
    expect(t.ptt.log).not.toContain("t");
    idle(t);
  });

  test(`往上搬也算步數：超過 ${MOVE_LIMIT} 項分次`, () => {
    const t = setup(fakePtt([dir("工作", ...many(23)), ...Array.from({ length: PAGE }, (_, i) => board("T" + i))]));
    t.open();
    t.enter("工作");
    many(23).forEach((b) => t.up(b.board));
    expect(t.save()).toMatchObject({ note: say("favOrder_more", { n: 20, left: 3 }) });
    expect(t.shown()).toBe("B21 B22 B23");
    expect(t.save().items).toEqual([]);
    expect(t.ptt.list.slice(PAGE + 1).map(label)).toEqual(many(23).map(label));
  });

  const quit = (key, react) => ({ list: (keys, p) => (keys === key ? (react(p), p.go("list")) : undefined) });
  test.each([
    ["打開：⏎ 沒有反應", quit("\r", () => {}), false],
    ["打開：裡面有一列認不出", quit("\r", (p) => (p.enter(), (p.dir.in[0] = { board: "" }))), true],
  ])("%s ⇒ 留在原來那一層，說明原因", (_n, on, stuck) => {
    const t = setup(fakePtt(LIST(), { on }));
    t.open();
    const s = t.enter("工作");
    expect(s.error).toContain(i18n("favOrder_errScreen"));
    expect(s.error.includes(i18n("favOrder_notBack"))).toBe(stuck);
    expect(t.shown()).toBe("A1 -- 工作 B1 空的");
    expect(t.fav.folders()).toEqual([]);
    if (!stuck) idle(t);
  });

  // 存的時候才出事。on 只在存的那一趟有效。
  const inSave = (key, react) => {
    const on = { armed: false, list: (keys, p) => (on.armed && keys === key ? (react(p), p.go("list")) : undefined) };
    return on;
  };
  const once = (key) => {
    const on = { armed: false, list: (keys, p) => (on.armed && keys === key ? ((on.armed = false), p.go("list")) : undefined) };
    return on;
  };
  const same = "A1 工作 | W1 W2 W3";
  const done = "A1 工作 W2 | W1 W3";
  // want ＝停下來的時候；end ＝再按「存回 PTT」之後。
  test.each([
    ["⏎ 沒有反應（還在上一層）", inSave("\r", () => {}), same, done],
    ["⏎ 進到別的地方，裡面不一樣", inSave("\r", (p) => (p.enter(), (p.stack[0] = { ...p.stack[0], dir: dir("?", board("A1"), board("W2")) }))), same, done],
    ["標完 ← 沒有反應一次", once("q"), same, done],
    ["^A 沒有反應", inSave("\x01", () => {}), same, done],
    ["^A 之後上一層少了一項", inSave("\x01", (p) => (p.addTagged(), p.list.pop())), "A1 工作 | W1 W3", "A1 工作 | W1 W3"],
    ["^A 沒有從目錄裡拿掉", inSave("\x01", (p) => (p.untag(), p.list.push(board("W2")))), "A1 工作 W2 | W1 W2 W3", "A1 工作 W2 | W1 W2 W3"],
    ["按 t 沒有反應", inSave("t", () => {}), same, done],
  ])("搬到上一層：%s ⇒ 停，不留標記；再按一次會重新對過", (_n, on, want, end) => {
    const t = setup(fakePtt([board("A1"), dir("工作", board("W1"), board("W2"), board("W3"))], { on }));
    t.open();
    t.enter("工作");
    t.up("W2");
    on.armed = true;
    const s = t.save();
    expect(s.phase).toBe("editing");
    expect(s.error).toBeTruthy();
    expect(t.order() + " | " + t.inside("工作")).toBe(want);
    expect(t.ptt.tagged()).toEqual([]);
    expect(t.ptt.log.filter((k) => /^(d|M|T|g|L)$/.test(k))).toEqual([]);
    on.armed = false;
    idle(t);
    for (let i = 0; i < 2 && t.fav.dirty(); ++i) t.save();
    expect(t.order() + " | " + t.inside("工作")).toBe(end);
  });

  test.each([
    ["⏎ 沒有反應", (p) => p],
    ["⏎ 進到另一個目錄", (p) => ((p.cur = 2), p.enter())],
    ["⏎ 之後又跳回最上層", (p) => (p.enter(), p.leave())],
  ])("不確定在要改的那個目錄裡 ⇒ 不送 d：%s", (_n, react) => {
    const on = inSave("\r", react);
    const ptt = fakePtt([board("W1"), dir("工作", board("W1"), board("W2")), dir("別的", board("W1"))], { on });
    ptt.remove = vi.fn();
    const t = setup(ptt);
    t.open();
    t.enter("工作");
    t.remove("W1");
    on.armed = true;
    expect(t.save().error).toBeTruthy();
    expect(ptt.log).not.toContain("d");
    expect(ptt.remove).not.toHaveBeenCalled();
  });

  test("上一層在別處改過：目錄還認得出來就接過去、再按一次才存；找不到或分不出來就說，不帶過去", () => {
    const t = setup(fakePtt(LIST()));
    t.open();
    t.enter("工作");
    t.remove("W1");
    t.ptt.list.unshift(board("New"));
    expect(t.save().error).toBe(i18n("favOrder_errChanged"));
    expect(t.ptt.log).not.toContain("d");
    expect(t.save().note).toBe(i18n("favOrder_saved"));
    expect(t.inside("工作")).toBe("-- W2 子 W3");

    t.remove("W2");
    t.ptt.list.push(dir("工作", board("W2")));
    expect(t.save().error).toBe(say("favOrder_errLost", { name: "工作" }) + " " + i18n("favOrder_errLostEdits"));
    expect(t.ptt.log).not.toContain("d");
    expect(t.fav.folders()).toEqual([]);
    expect(t.shown()).toBe("New A1 -- 工作 B1 空的 工作");
    expect(t.fav.dirty()).toBe(false);
    idle(t);

    // 沒有沒存的：只說換成最新的。
    t.ptt.list = [board("A1")];
    expect(t.enter("空的").error).toBe(say("favOrder_errLost", { name: "空的" }));
    expect(t.shown()).toBe("A1");
  });

  test("斷線接回：回到那個目錄；目錄不在了就說、不帶過去", () => {
    for (const gone of [false, true]) {
      const t = setup(fakePtt(LIST()));
      t.open();
      t.enter("工作");
      t.remove("W1");
      t.up("W2");
      expect(t.fav.onDisconnect()).toBe(i18n("favOrder_kept"));
      if (gone) t.ptt.list.splice(2, 1);
      const s = t.open();
      if (gone) {
        expect(s.error).toBe(say("favOrder_errLost", { name: "工作" }) + " " + i18n("favOrder_errLostEdits"));
        expect(t.fav.folders()).toEqual([]);
        expect(t.fav.dirty()).toBe(false);
        continue;
      }
      expect(s.note).toBe(i18n("favOrder_keptBack"));
      expect(t.fav.folders()).toEqual(["工作"]);
      expect(t.save().note).toBe(i18n("favOrder_saved"));
      expect(t.inside("工作")).toBe("-- 子 W3");
      expect(t.order()).toBe("A1 -- 工作 B1 空的 W2");
      // 接過一次就沒有了。
      t.fav.close();
      t.open();
      expect(t.fav.folders()).toEqual([]);
    }
  });

  test.each(["t", "q", "\x01", "\r"])("搬到上一層，做到 %j 就斷線：接回來再存，不會多搬也不會少", (key) => {
    const t = setup(fakePtt(LIST()));
    t.open();
    t.enter("工作");
    t.up("W2");
    t.ptt.log.length = 0;
    t.fav.save();
    // ⏎ 要的是搬完再進去的那一次。
    const sent = () => b2u(t.pending[0]).replace(/\f$/, "") === key && (key !== "\r" || t.ptt.log.includes("\x01"));
    for (let i = 0; i < 80 && !sent(); ++i) t.pump(1);
    t.ptt.press(t.pending.shift());
    t.core.connected = false;
    t.fav.onDisconnect();
    t.core.commandQueue.dropForNewConnection();
    t.core.connected = true;
    t.ptt.stack = [];
    t.show(t.ptt.go("home"));
    t.open();
    if (t.fav.dirty()) expect(t.save().note).toBe(i18n("favOrder_saved"));
    expect(t.order()).toBe("A1 -- 工作 B1 空的 W2");
    expect(t.inside("工作")).toBe("W1 -- 子 W3");
  });

  test("打開到一半關掉 ⇒ 一層一層退回主功能表，頁面不再跳出來", () => {
    for (let steps = 1; steps < 6; ++steps) {
      const t = setup(fakePtt(LIST()));
      t.open();
      t.fav.openFolder(t.id("工作"));
      t.pump(steps);
      t.fav.close();
      t.pump();
      expect(t.fav.state).toBe(null);
      idle(t);
    }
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

  test("太多項 ⇒ 說明原因", () => {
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

  // 送出去的那一鍵 PTT 做了，畫面還沒回來線就斷了。
  test.each([
    ["刪除", "y\r", (t) => t.remove("B2"), "B1 B3"],
    ["加目錄", "g", (t) => t.addFolder("甲"), "B1 B2 B3 甲"],
    ["改名", "\r", (t) => t.rename("F", "甲"), "甲 B1 B2 B3"],
    ["標記", "t", (t) => t.into("B2", "F"), "F B1 B3", "B2"],
    ["進目錄", "\r", (t) => t.into("B2", "F"), "F B1 B3", "B2"],
    ["搬進目錄", "\x01", (t) => t.into("B2", "F"), "F B1 B3", "B2"],
  ])("%s做到一半斷線：接回來再存，不會多做一次", (kind, key, edit, want, inside) => {
    const t = setup(fakePtt([...(kind === "改名" || inside ? [dir("F")] : []), ...many(3)]));
    t.open();
    edit(t);
    t.fav.save();
    if (t.fav.state.confirming) t.fav.save();
    for (let i = 0; i < 50 && b2u(t.pending[0]).replace(/\f$/, "") !== key; ++i) t.pump(1);
    t.ptt.press(t.pending.shift());
    t.core.connected = false;
    expect(t.fav.onDisconnect()).toBe(i18n("favOrder_kept"));
    t.core.commandQueue.dropForNewConnection();
    t.core.connected = true;
    t.ptt.stack = [];
    t.show(t.ptt.go("home"));
    expect(t.open().note).toContain(i18n("favOrder_keptBack"));
    if (t.fav.dirty()) expect(t.save()).toBe(null);
    expect(t.order()).toBe(want);
    if (inside) expect(t.inside("F")).toBe(inside);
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
