// 封存文章「往前一年找」（src/js/archive_search.js、docs/article-search.md「封存文章」）。畫面全部是 upstream
// 原始碼產的（場景 archive_search），一步一步餵給真的 CommandQueue：送出去的鍵、停在哪裡、狀態列寫什麼。
import { archiveFrame, archiveYears, searchOlderYear, stepsToOlder } from "../../src/js/archive_search";
import { CommandQueue } from "../../src/js/command_queue";
import { SearchStatus, olderYearOf, rememberYears } from "../../src/js/search_status";
import { searchStatusLabel } from "../../src/components/SearchStatus";
import { ListSession } from "../../src/js/list_session";
import { TermBuf } from "../../src/js/term_buf";
import { AnsiParser } from "../../src/js/ansi_parser";
import { setupI18n } from "../../src/js/i18n";
import { loadBig5Tables } from "./helpers/load_big5_tables";
import fx from "./fixtures/ptt_src_screens/archive_search.json";

loadBig5Tables();

const LEFT = "\x1b[D\f";
const DOWN = "\x1b[B\f";

function framesOf(names) {
  const buf = new TermBuf(fx.cols, fx.rows);
  buf.setView({ update() {}, updateCursorPos() {}, refreshCursorVisibility() {}, blinkOn: false });
  buf.useMouseBrowsing = false;
  const parser = new AnsiParser(buf);
  const out = {};
  for (const f of fx.frames) {
    parser.feed(f.bytes);
    buf.notify();
    if (names.includes(f.name))
      out[f.name] = {
        facts: ListSession.prototype._collectFacts.call({ _termBuf: buf }, null),
        pageState: buf.pageState,
        input: buf.isCursorOnInputField(),
      };
  }
  clearTimeout(buf.timerUpdate);
  if (buf._settleTimer) clearTimeout(buf._settleTimer);
  return out;
}
const F = framesOf(fx.frames.map((f) => f.name));
const rowsOf = (name) => F[name].facts.rowTexts;

function harness(start) {
  const sent = [];
  const hints = [];
  let now = F[start];
  const queue = new CommandQueue({ send: (d) => sent.push(d) });
  let settled = null;
  const core = {
    mobile: false,
    conn: { isConnected: true },
    commandQueue: queue,
    buf: {
      rows: 24,
      cols: 80,
      get pageState() {
        return now.pageState;
      },
      get cur_x() {
        return now.facts.curX;
      },
      get cur_y() {
        return now.facts.curY;
      },
      getRowText: (r) => now.facts.rowTexts[r] || "",
      isCursorOnInputField: () => now.input,
      addEventListener: (name, fn) => {
        settled = fn;
      },
    },
    view: {
      mainDisplay: { getBoundingClientRect: () => ({ right: 900, top: 0, width: 800 }) },
      sendKeyAsUser: (k) => sent.push("user:" + k),
      flashListHint: (m) => hints.push(m),
    },
  };
  const ctl = new SearchStatus(core);
  const show = (...names) => {
    for (const name of names) {
      now = F[name];
      queue.onSettle({}, now.facts);
      settled();
    }
  };
  return { core, ctl, sent, hints, show, queue };
}

// 走到 2024 年的搜尋結果，條件是彈窗送出的 text。
function atHits(text, names = ["years", "newest", "hits"]) {
  const h = harness("list");
  h.show("list", names[0], names[1]);
  const noted = h.ctl.beginSearch("title", text);
  noted();
  h.show(names[2]);
  return h;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("window", { innerWidth: 1000, addEventListener: () => {} });
  vi.stubGlobal("navigator", { languages: ["zh-TW"], language: "zh-TW" });
  setupI18n();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("那一年的列表、搜尋結果、年份清單都認得出來；別的畫面不算", () => {
  expect(archiveFrame(rowsOf("newest"))).toEqual({ year: 2024, searching: false });
  expect(archiveFrame(rowsOf("hits"))).toEqual({ year: 2024, searching: true });
  expect(archiveFrame(rowsOf("older-hits"))).toEqual({ year: 2023, searching: true });
  for (const name of ["list", "years", "prompt", "miss"]) expect(archiveFrame(rowsOf(name))).toBeNull();
  expect(archiveYears(rowsOf("years"))).toEqual({
    board: "Old",
    years: [
      { row: 3, year: 2024 },
      { row: 4, year: 2023 },
    ],
    more: false,
  });
  expect(archiveYears(rowsOf("newest"))).toBeNull();
});

test("從游標到更早一年要按幾次 ↓；最舊那一年下面沒有了就不按", () => {
  expect(stepsToOlder(rowsOf("years"), 3, 2024)).toEqual({ down: 1, year: 2023 });
  expect(stepsToOlder(rowsOf("years-older"), 4, 2023)).toBeNull();
  // 年份排滿一頁：這一頁沒有更早的 ⇒ 按到下一頁才知道是哪一年。
  const full = rowsOf("years").slice();
  for (let r = 3; r < 22; ++r) full[r] = `   ${2029 - r}                 5`;
  expect(archiveYears(full).more).toBe(true);
  expect(stepsToOlder(full, 21, 2008)).toEqual({ down: 1, year: null });
  expect(stepsToOlder(full, 3, 2026)).toEqual({ down: 1, year: 2025 });
});

test("看過的年份：同一個看板累加，換看板重來；沒看過就說不知道", () => {
  const seen = rememberYears(null, archiveYears(rowsOf("years")));
  expect(olderYearOf(seen, "Old", 2024)).toBe(2023);
  expect(olderYearOf(seen, "Old", 2023)).toBeNull();
  expect(olderYearOf(seen, "Test", 2024)).toBeUndefined();
  expect(olderYearOf(null, "Old", 2024)).toBeUndefined();
  const next = rememberYears(seen, { board: "Test", years: [{ row: 3, year: 2020 }], more: true });
  expect(next).toEqual({ board: "Test", years: [2020], complete: false });
});

test("在某一年搜尋：寫出年份與條件，給更早一年的按鈕；知道已經最舊就不給", () => {
  const h = atHits("Re");
  expect(h.ctl.state).toMatchObject({ visible: true, year: 2024, older: true, olderYear: 2023, miss: false });
  expect(searchStatusLabel(h.ctl.state.conds, h.ctl.state)).toBe("2024 年：標題「Re」");
  h.ctl._memory = { known: true, conds: [{ kind: "title", text: "]" }] };
  h.show("older-hits");
  expect(h.ctl.state).toMatchObject({ visible: true, year: 2023, older: false });
});

test("自己用 PTT 原本的搜尋進去的（不知道條件）⇒ 不給按鈕", () => {
  const h = harness("newest");
  h.show("newest", "prompt", "hits");
  expect(h.ctl.state).toMatchObject({ visible: true, conds: null, older: false });
  h.ctl.searchOlder();
  expect(h.sent).toEqual([]);
});

test("那一年有：← ← ↓ ⏎ / 條件，停在更早一年的結果，條件還在", () => {
  const h = atHits("]", ["years-older", "after-miss", "hits-all"]);
  h.ctl.searchOlder();
  expect(h.ctl.state).toMatchObject({ visible: true, busy: true, busyYear: 2023 });
  expect(searchStatusLabel(h.ctl.state.conds, h.ctl.state)).toBe("正在找 2023 年…");
  expect(h.core.archiveSearchInFlight).toBe(true);
  h.show("left-all", "years-again", "years-down-again", "older-again", "prompt-again");
  expect(h.core.archiveSearchInFlight).toBe(true);
  expect(h.ctl.state.busy).toBe(true);
  h.show("older-hits");
  expect(h.sent.map((s) => s.replace(/\f$/, ""))).toEqual(["\x1b[D", "\x1b[D", "\x1b[B", "\r", "/", "]\r"]);
  expect(h.core.archiveSearchInFlight).toBe(false);
  expect(h.ctl.state).toMatchObject({ busy: false, year: 2023, miss: false, conds: [{ kind: "title", text: "]" }] });
  expect(h.hints).toEqual([]);
});

test("那一年沒有：關掉 PTT 的訊息，留著說「那年沒有」；✕ 只收起來，不送鍵", () => {
  const h = atHits("Re");
  h.ctl.searchOlder();
  h.show("left-search", "years-same", "years-down", "older", "prompt-older", "miss");
  expect(h.sent.at(-1).replace(/\f$/, "")).toBe(" ");
  h.show("after-miss");
  expect(h.ctl.state).toMatchObject({ visible: true, busy: false, year: 2023, miss: true, older: false });
  expect(searchStatusLabel(h.ctl.state.conds, h.ctl.state)).toBe("2023 年沒有標題「Re」");
  const n = h.sent.length;
  h.ctl.leave();
  expect(h.ctl.state.visible).toBe(false);
  expect(h.sent.length).toBe(n);
  h.show("after-miss");
  expect(h.ctl.state.visible).toBe(false);
});

test("從「那年沒有」再往前：人已經在完整列表，只按一次 ←", () => {
  const h = harness("newest");
  h.ctl._memory = { known: true, conds: [{ kind: "title", text: "]" }], missYear: 2024 };
  h.show("newest");
  expect(h.ctl.state).toMatchObject({ visible: true, miss: true, older: true, olderYear: null });
  h.ctl.searchOlder();
  h.show("years");
  expect(h.sent.slice(0, 2)).toEqual([LEFT, DOWN]);
});

test("畫面跟預期不同 ⇒ 停手，不再送鍵，說一聲", () => {
  const h = atHits("Re");
  h.ctl.searchOlder();
  h.show("left-search");
  h.show("prompt"); // 不是年份清單
  const n = h.sent.length;
  vi.advanceTimersByTime(60000);
  expect(h.sent.slice(n).filter((s) => s !== "\f")).toEqual([]);
  expect(h.core.archiveSearchInFlight).toBe(false);
  expect(h.ctl.state.busy).toBe(false);
  expect(h.hints.at(-1)).toMatch(/往前一年找沒有成功/);
});

test("按連結直接開到那一年的：← 回的是看板列表 ⇒ 再按 Tab 到年份清單", () => {
  const h = harness("newest");
  const end = vi.fn();
  expect(searchOlderYear(h.core, { year: 2024, searching: false }, [{ kind: "title", text: "]" }], { onEnd: end })).toBe(true);
  h.show("list");
  expect(h.sent.at(-1)).toBe("\t\f");
  h.show("years");
  expect(h.sent.at(-1)).toBe(DOWN);
  expect(end).not.toHaveBeenCalled();
});

test("已經是最舊的一年：停在年份清單，說沒有更早的，不按 ↓", () => {
  const h = harness("older");
  const end = vi.fn();
  searchOlderYear(h.core, { year: 2023, searching: false }, [{ kind: "title", text: "]" }], { onEnd: end });
  h.show("years-older");
  expect(h.sent).toEqual([LEFT]);
  expect(end).toHaveBeenCalledWith({ outcome: "none", year: null });
  expect(h.hints).toEqual(["沒有比 2023 年更早的封存文章了"]);
  expect(h.core.archiveSearchInFlight).toBe(false);
});
