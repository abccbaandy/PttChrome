// 列表好讀：按一個原生鍵（^Z、s、/…）之後馬上接著按，後面的鍵不可以掉（原生 PTT 連著打不會掉字）。
// 等游標對到選取那一列的那一小段時間，鍵先記著，跟第一個鍵一起送。
import { TypeAhead, TYPE_AHEAD_DROPPED_HINT, typedKeyBytes } from "../../src/js/list_type_ahead";
import { ListSession } from "../../src/js/list_session";
import { BoardListSession } from "../../src/js/board_list_session";
import { loadBig5Tables } from "./helpers/load_big5_tables";

loadBig5Tables();

const key = (k, mods = {}) => ({
  key: k, code: "", ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, repeat: false, ...mods,
  defaultPrevented: false,
  preventDefault() { this.defaultPrevented = true; },
});

function make(Session) {
  const enqueued = [];
  const hints = [];
  const sent = [];
  const view = {
    hideCursor() {}, showCursor() {}, resetListAccumulation() {}, resetBoardListAccumulation() {}, flashListHint: (m) => hints.push(m),
    blacklist: new Set(), titleBlacklist: [],
  };
  const termBuf = {
    rows: 24, cols: 80, listLines: [], listLineNums: [], brdListLines: [], brdListLineNums: [],
    lineChangeds: new Array(24).fill(false), changed: false, getRowText: () => "", isUnicolor: () => false,
    cur_x: 0, cur_y: 0, addEventListener() {}, notify() {},
  };
  const queue = {
    idle: true, inFlightKind: null, flush() {}, flushPending() {}, flushPendingKind() {}, hasKind: () => false,
    enqueue: (c) => enqueued.push(c), onSettle() {}, expedite() {},
  };
  const s = new Session({ conn: { isConnected: true, send: (d) => sent.push(d) } }, view, termBuf, queue);
  s.state = "active";
  s._renderMode = "buffer";
  s._selectedNum = 42;
  return { s, enqueued, hints, sent };
}

describe.each([["文章列表", ListSession], ["看板列表", BoardListSession]])("%s", (_, Session) => {
  test("^Z 之後馬上按 m：游標對好之後一起送，沒有「請稍候」", () => {
    const { s, enqueued, hints, sent } = make(Session);
    s.onKeyDown(key("z", { ctrlKey: true }));
    expect(enqueued[0].keys).toBe("42\r");
    const m = key("m");
    s.onKeyDown(m);
    expect(m.defaultPrevented).toBe(true);
    expect(hints.join()).not.toContain("請稍候");
    expect(enqueued).toHaveLength(1); // 還沒對好之前不上線
    enqueued[0].onDone();
    expect(enqueued[1].keys).toBe("\x1am");
    expect(sent).toEqual([]);
  });

  test("s＋板名＋Enter 一個字都不掉", () => {
    const { s, enqueued } = make(Session);
    for (const k of ["s", "T", "e", "s", "t", "Enter"]) s.onKeyDown(key(k));
    enqueued[0].onDone();
    expect(enqueued[1].keys).toBe("sTest\r");
  });

  test("游標沒對上：第一個鍵照舊送，後面的丟掉並提示（d 落在別篇時 y 不可以跟上）", () => {
    const { s, enqueued, hints } = make(Session);
    s.onKeyDown(key("d"));
    s.onKeyDown(key("y"));
    enqueued[0].onFail();
    expect(enqueued[1].keys).toBe("d");
    expect(hints.at(-1)).toBe(TYPE_AHEAD_DROPPED_HINT);
  });

  test("按住不放的重複不收：照舊擋掉並提示", () => {
    const { s, enqueued, hints } = make(Session);
    s.onKeyDown(key("d"));
    s.onKeyDown(key("d", { repeat: true }));
    expect(hints.join()).toContain("請稍候");
    enqueued[0].onDone();
    expect(enqueued[1].keys).toBe("d");
  });

  test("別的凍結（離板）不收：照舊擋掉並提示，也不會帶到之後", () => {
    const { s, enqueued, hints } = make(Session);
    s.onKeyDown(key("s")); // 開著收，但 queue 沒有收尾
    s._freezeForTransaction();
    s.onKeyDown(key("x"));
    expect(hints.join()).toContain("請稍候");
    enqueued[0].onDone();
    expect(enqueued[1].keys).toBe("s");
  });
});

test("typedKeyBytes：Alt 當 Ctrl、中文轉 Big5、方向鍵；算不出來是 null", () => {
  expect(typedKeyBytes(key("z", { altKey: true }))).toBe("\x1a");
  expect(typedKeyBytes(key("推"))).toBe("\xb1\xc0");
  expect(typedKeyBytes(key("ArrowUp"))).toBe("\x1b[A");
  expect(typedKeyBytes(key("CapsLock"))).toBe(null);
  expect(typedKeyBytes(key("ArrowLeft", { altKey: true }))).toBe(null);
});

test("TypeAhead：沒開不收、最多 64 個 byte、拿走就清空", () => {
  const t = new TypeAhead();
  expect(t.add(key("a"))).toBe(false);
  t.open();
  for (let i = 0; i < 64; i++) expect(t.add(key("a"))).toBe(true);
  expect(t.add(key("a"))).toBe(false);
  expect(t.take()).toHaveLength(64);
  expect(t.add(key("a"))).toBe(false);
});
