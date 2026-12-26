// 記住 PTT 的「限速中」（src/js/activity_slow.js，docs/activity-slow.md）：什麼時候記／清、到幾點、提示放哪裡。
// 畫面用 upstream 原始碼產的（activity_slow.json）；理由本文是站方私有服務給的，格式未知 ⇒ 解析只驗
// 「認得出才給、有疑慮就當沒給」。
import fx from "./fixtures/ptt_src_screens/activity_slow.json";
import { TermBuf } from "../../src/js/term_buf";
import { AnsiParser } from "../../src/js/ansi_parser";
import { loadBig5Tables } from "./helpers/load_big5_tables";
import {
  ActivitySlow,
  SLOW_FALLBACK_MS,
  formatSlowUntil,
  parseSlowUntil,
  slowNoticeSlot,
  slowNow,
  slowUntilNote
} from "../../src/js/activity_slow";

loadBig5Tables();

// 台北時間 → ms
const tp = (s) => Date.parse(s.replace(" ", "T") + ":00+08:00");
const NOW = tp("2026-12-26 14:00");

describe("parseSlowUntil（理由文字 → 結束時刻）", () => {
  test.each([
    ["操作太頻繁，限速到 14:30", "2026-12-26 14:30"],
    ["操作太頻繁，限速至14:30:15 止", "2026-12-26 14:30"],
    ["將於 14 時 30 分解除", "2026-12-26 14:30"],
    ["直到 2026/12/26 14:30 為止", "2026-12-26 14:30"],
    ["請於 12/26 (六) 14:30 後再試", "2026-12-26 14:30"],
    ["解除時間：2026-12-27 00:20", "2026-12-27 00:20"],
    ["until 12/26/2026 14:30:00 Sat", "2026-12-26 14:30"],
    ["限速到 12月27日 09:05", "2026-12-27 09:05"],
    ["限速到明天 09:05", "2026-12-27 09:05"],
    // 違規時刻＋結束時刻：只有後者緊鄰「到」，前者也不在未來。
    ["您在 13:58 進板 60 次，限速到 14:30", "2026-12-26 14:30"],
    ["14:30 前會變慢（到 14:30）", "2026-12-26 14:30"]
  ])("%s", (reason, want) => {
    expect(Math.floor(parseSlowUntil(reason, NOW) / 60000)).toBe(tp(want) / 60000);
  });

  test("跨日：只有時分、已經過了 ⇒ 明天；跨年的月/日 ⇒ 明年", () => {
    expect(parseSlowUntil("到 00:20", tp("2026-12-26 23:50"))).toBe(tp("2026-12-27 00:20"));
    expect(parseSlowUntil("到 24:00", tp("2026-12-26 23:50"))).toBe(tp("2026-12-27 00:00"));
    expect(parseSlowUntil("到 1/1 00:20", tp("2026-12-31 23:50"))).toBe(tp("2027-01-01 00:20"));
  });

  test.each([
    ["placeholder slow reason from activity.svc"],
    [""],
    [null],
    ["開文章太頻繁（10 分鐘內 60 篇）"],
    // 說不出是不是結束時間
    ["紀錄時間 14:30"],
    // 剛過去的時刻：不推成明天
    ["您在 13:50 到 13:58 之間進板 60 次"],
    // 兩個不同的答案
    ["換板限速到 14:30，搜尋限速到 15:00"],
    // 沒讀懂整串
    ["限速到下午 2:30"],
    ["until 2:30 PM"],
    ["115/12/27 14:30 解除"],
    // 不存在、離譜的日期時間
    ["限速到 2/30 14:30"],
    ["限速到 25:30"],
    ["限速到 14:75"],
    ["限速到 2027/12/26 14:30"]
  ])("認不出 ⇒ 當沒給時間：%s", (reason) => {
    expect(parseSlowUntil(reason, NOW)).toBeNull();
  });
});

test("formatSlowUntil：今天只寫時分，別天帶月/日（台北時間）", () => {
  expect(formatSlowUntil(tp("2026-12-26 14:30"), NOW)).toBe("14:30");
  expect(formatSlowUntil(tp("2026-12-27 00:20"), NOW)).toBe("12/27 00:20");
  expect(slowUntilNote({ time: "14:30" })).toBe("（到 14:30）");
  expect(slowUntilNote({ time: "" })).toBe("");
});

const PLACEHOLDER = "placeholder slow reason from activity.svc";
// 第 0..name 幀餵進 app 自己的解析器，拿到的每一列文字。
function at(name) {
  const buf = new TermBuf(fx.cols, fx.rows);
  buf.setView({ update() {}, updateCursorPos() {}, refreshCursorVisibility() {}, applyCursorHighlight() {}, blinkOn: false });
  const parser = new AnsiParser(buf);
  const last = fx.frames.findIndex((f) => f.name === name);
  for (let i = 0; i <= last; ++i) parser.feed(fx.frames[i].bytes);
  buf.notify(); // 全形字的前後半格要跑過 updateCharAttr 才認得
  clearTimeout(buf.timerUpdate);
  clearTimeout(buf._settleTimer);
  return Array.from({ length: buf.rows }, (_, y) => buf.getRowText(y, 0, buf.cols));
}
const menu = (id) => ["【主功能表】", ...Array(22).fill(""), " 12/26 週六 14:00 | " + id + "  (h)說明"];

function harness() {
  const settled = [];
  const core = {
    buf: {
      rows: 24,
      cols: 80,
      lines: [],
      getRowText(y) {
        return this.lines[y] || "";
      },
      addEventListener: (type, fn) => settled.push(fn)
    }
  };
  core.activitySlow = new ActivitySlow(core);
  const show = (rows) => {
    core.buf.lines = rows;
    settled.forEach((fn) => fn());
  };
  return { core, slow: core.activitySlow, show };
}
const withReason = (name, reason) => at(name).map((r) => r.replace(PLACEHOLDER, reason));

describe("ActivitySlow（記與清）", () => {
  beforeEach(() => vi.useFakeTimers({ now: NOW }));
  afterEach(() => vi.useRealTimers());

  test.each(["board-slow", "read-slow", "aid-slow"])("%s：停在那一頁就記下，按掉之後仍記得", (name) => {
    const h = harness();
    h.show(at(name));
    expect(slowNow(h.core)).toMatchObject({ reason: PLACEHOLDER, time: "", expiresAt: NOW + SLOW_FALLBACK_MS });
    h.show(at("list"));
    expect(slowNow(h.core)).toMatchObject({ reason: PLACEHOLDER });
  });

  test("一般畫面、「未搜尋」被拒、內文提到限速中 ⇒ 不記", () => {
    const h = harness();
    h.show(at("list"));
    h.show(at("article"));
    h.show(at("read-slow").map((r, y) => (y ? r : r.replace("限速中", "未搜尋"))));
    h.show(["標題  [問題] 使用限制 限速中 是什麼"]);
    expect(slowNow(h.core)).toBeNull();
  });

  test("有給時間 ⇒ 到點自動清掉並通知；沒給 ⇒ SLOW_FALLBACK_MS 後清掉", () => {
    const h = harness();
    const seen = [];
    h.slow.onChange((s) => seen.push(s && s.time));
    h.show(withReason("read-slow", "限速到 14:10"));
    vi.advanceTimersByTime(9 * 60000);
    expect(slowNow(h.core)).not.toBeNull();
    vi.advanceTimersByTime(61000);
    expect(seen).toEqual([null, "14:10", null]);

    const g = harness();
    g.show(at("read-slow"));
    vi.advanceTimersByTime(SLOW_FALLBACK_MS - 1000);
    expect(slowNow(g.core)).not.toBeNull();
    vi.advanceTimersByTime(2000);
    expect(slowNow(g.core)).toBeNull();
  });

  test("背景分頁計時器被節流：到點後一問就清", () => {
    const h = harness();
    h.show(withReason("read-slow", "限速到 14:10"));
    vi.setSystemTime(tp("2026-12-26 14:11"));
    expect(slowNow(h.core)).toBeNull();
  });

  test("使用者關掉 ⇒ 還停在同一張時不會記回來；離開後再通知一次就更新", () => {
    const h = harness();
    h.show(at("read-slow"));
    h.slow.clear("user");
    h.show(at("read-slow"));
    expect(slowNow(h.core)).toBeNull();
    h.show(at("article"));
    h.show(withReason("aid-slow", "限速到 15:00"));
    expect(slowNow(h.core).time).toBe("15:00");
  });

  test("重新連線、同一個帳號 ⇒ 留著；換帳號登入 ⇒ 清掉；認不出帳號 ⇒ 留著", () => {
    const h = harness();
    h.show(menu("alice"));
    h.show(at("board-slow"));
    h.show(["請輸入代號，或以 guest 參觀，或以 new 註冊:"]);
    h.show(menu("Alice"));
    expect(slowNow(h.core)).not.toBeNull();
    h.show(["【主功能表】"]);
    expect(slowNow(h.core)).not.toBeNull();
    h.show(menu("bob"));
    expect(slowNow(h.core)).toBeNull();
  });

  test("上一條連線的殘影不判", () => {
    const h = harness();
    h.core.autoLogin = { screenIsStale: () => true };
    h.show(at("read-slow"));
    expect(slowNow(h.core)).toBeNull();
  });
});

describe("slowNoticeSlot（桌機只用終端機以外的空白）", () => {
  // .main 的框（term_view：80 欄＋10px，水平置中、垂直置中）。
  const box = (w, h, chh) => ({ left: (w - chh * 40 - 10) / 2, right: (w + chh * 40 + 10) / 2, top: (h - chh * 24) / 2 });
  test.each([
    ["1280x800 上方有空白", box(1280, 800, 30), "top"],
    ["1280x720 左邊 35px", box(1280, 720, 30), "side"],
    ["1920x1080", box(1920, 1080, 44), "side"],
    ["1920x900 左邊很寬", box(1920, 900, 36), "top"],
    ["四周都窄", box(1300, 768, 32), "edge"]
  ])("%s", (_, main, slot) => {
    const r = slowNoticeSlot({ main });
    expect(r.slot).toBe(slot);
    const s = r.style;
    if (slot === "top") expect(s.top + 22 <= main.top || s.left + s.maxWidth <= main.left).toBe(true);
    if (slot === "side") expect(s.left + s.width).toBeLessThanOrEqual(main.left);
    // 右緣那條縫：從第 80 欄之後開始，不出視窗。
    if (slot === "edge") {
      expect(s.left).toBeGreaterThanOrEqual(main.right - 10);
      expect(s.left + s.width).toBeLessThanOrEqual(1300);
    }
  });

  test("左欄畫著 ⇒ 放在左欄下面；首頁儀表板 ⇒ 左上角", () => {
    const main = box(1920, 1080, 44);
    expect(slowNoticeSlot({ main, pane: true }).slot).toBe("pane");
    expect(slowNoticeSlot({ main, home: true }).slot).toBe("top");
  });
});
