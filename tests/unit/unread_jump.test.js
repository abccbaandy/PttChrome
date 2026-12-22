// 跳到第一篇未讀（src/js/unread_jump.js、docs/unread-jump.md）：已讀標記怎麼讀、
// 「第一篇」怎麼從新往舊判斷、End → PgUp… → 跳號的送鍵序列、收手條件。
const prefOverride = vi.hoisted(() => ({}));
vi.mock("../../src/js/pref_storage", async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, readEffectivePrefs: () => ({ ...real.readEffectivePrefs(), ...prefOverride }) };
});
import { acquireWire } from "../../src/js/wire_lease";
import { REFRESH_FLAG, REFRESH_HINT } from "../../src/js/screen_refresh";
import {
  listRowMark,
  pageUnreadEntries,
  initialScanState,
  scanUnreadPage,
  nextUnreadAction,
  UnreadJump,
  windowRowOfNum,
  stillOnLandedList,
  READ_RUN,
  MAX_PGUP,
} from "../../src/js/unread_jump";
import { pageArticleNums, parseBlacklist, parseTitleBlacklist } from "../../src/js/comment_parse";
import { LANDED_MIN_MS } from "../../src/js/unread_jump_ui";
import { OWNER_ARTICLE_LIST, OWNER_BOARD_LIST } from "../../src/js/list_render_owner";
import { serializedOpHint } from "../../src/js/serialized_op_gate";
import { HINT_ERROR } from "../../src/js/status_hint";

const ROWS = 24;
const END = "\x1b[4~";
const PGUP = "\x1b[5~";
const pad7 = (n) => String(n).padStart(7, " ");
// pttbbs bbs.c#readdoent：%7d 序號、空白、type（cell 8）、推文數、日期、作者、標題。
const lrow = (num, mark, cursor) =>
  (cursor ? ">" + String(num).padStart(6, " ") : pad7(num)) +
  " " + mark + "96 6/21 " + "gary861226".padEnd(13, " ") + "R: [新聞] 台灣牛奶";

const HEADER = "【板主:someone】                  看板《Test》";
const FOOTER = " 文章選讀  (y)回應(X)推文(^X)轉錄 (=[]<>)相關主題(/?a)找標題/作者 (b)進板畫面 ";

// 一頁：entries 由舊到新排在 rows 3..，cursorAt ＝游標在第幾筆（預設最後一筆＝End）。
function page(entries, cursorAt) {
  const rowTexts = Array.from({ length: ROWS }, () => "");
  rowTexts[0] = HEADER;
  rowTexts[ROWS - 1] = FOOTER;
  const cur = cursorAt == null ? entries.length - 1 : cursorAt;
  entries.forEach(([num, mark], i) => (rowTexts[3 + i] = lrow(num, mark, i === cur)));
  const curY = 3 + cur;
  // 同 list_session._settleFacts 的形狀。
  const nums = pageArticleNums(rowTexts, curY);
  return {
    rowTexts,
    rows: ROWS,
    curX: 0,
    curY,
    boardName: "Test",
    kind: "clean-list",
    nums,
    cursorRowNum: nums[curY],
  };
}
const range = (from, to, markOf) => {
  const out = [];
  for (let n = from; n <= to; ++n) out.push([n, markOf(n)]);
  return out;
};

describe("listRowMark：cell 8 的已讀標記", () => {
  test("使用者給的例子", () => {
    expect(listRowMark(" 202612   8 6/20 abc0203      R: [請益] 期貨風險真的大嗎？")).toBe(" ");
    expect(listRowMark(" 202613 ~36 6/21 pujos        R: [新聞] 台灣牛奶")).toBe("~");
    expect(listRowMark(" 202614 +96 6/21 gary861226   R: [新聞] 台灣牛奶")).toBe("+");
  });
  test("新游標 > 與舊全形 ●（佔兩格）都不影響", () => {
    expect(listRowMark(">202614 +96 6/21 gary861226   R: [新聞]")).toBe("+");
    expect(listRowMark("●02614 ~96 6/21 gary861226   R: [新聞]")).toBe("~");
  });
});

describe("scanUnreadPage／nextUnreadAction：從新往舊找", () => {
  test("使用者的例子：202614 是第一篇（往上 ~、空白…連續非未讀）", () => {
    const f = page(range(202600, 202620, (n) => (n >= 202614 ? "+" : n === 202613 ? "~" : " ")));
    const s = scanUnreadPage(initialScanState(), pageUnreadEntries(f.rowTexts, f.nums, f.rows));
    expect(s.done).toBe(true);
    expect(nextUnreadAction(s, 0)).toEqual({ action: "jump", num: 202614 });
  });

  test("中間挑著讀過幾篇（< READ_RUN）不算走進已讀區", () => {
    const mark = (n) => (n >= 202610 && n <= 202611 ? " " : n >= 202600 ? "+" : " ");
    const f = page(range(202585, 202620, mark).slice(-20));
    const s = scanUnreadPage(initialScanState(), pageUnreadEntries(f.rowTexts, f.nums, f.rows));
    expect(s.done).toBe(false);
    expect(s.lastUnread).toBe(202601);
    expect(nextUnreadAction(s, 0)).toEqual({ action: "pgup" });
  });

  test("最新幾篇都讀過了 ⇒ none", () => {
    const f = page(range(202601, 202620, () => " "));
    const s = scanUnreadPage(initialScanState(), pageUnreadEntries(f.rowTexts, f.nums, f.rows));
    expect(nextUnreadAction(s, 0)).toEqual({ action: "none" });
  });

  test("M（M 標記的未讀）算未讀；D／! 蓋掉了未讀資訊 ⇒ 中性，不算進已讀連續數", () => {
    const marks = { 10: "+", 9: "D", 8: "!", 7: "M", 6: " ", 5: " ", 4: " ", 3: " ", 2: " " };
    const f = page(range(2, 10, (n) => marks[n]));
    const s = scanUnreadPage(initialScanState(), pageUnreadEntries(f.rowTexts, f.nums, f.rows));
    expect(s.lastUnread).toBe(7);
    expect(s.done).toBe(true);
    expect(READ_RUN).toBe(5);
  });

  // 列表好讀把黑名單列藏起來 ⇒ 跳過去游標會停在看不到的列。判準同 list_row_filter#isHiddenListText。
  test("黑名單（作者／標題）命中的未讀 ⇒ 中性，不會跳到看不到的那篇", () => {
    const marks = { 10: "+", 9: "+", 8: " ", 7: " ", 6: " ", 5: " ", 4: " " };
    const f = page(range(4, 10, (n) => marks[n]));
    const r9 = f.rowTexts.findIndex((t) => t.startsWith(pad7(9)));
    f.rowTexts[r9] = f.rowTexts[r9].replace("gary861226", "Spammer   ");
    const scan = (filter) => scanUnreadPage(initialScanState(), pageUnreadEntries(f.rowTexts, f.nums, f.rows, filter));
    expect(nextUnreadAction(scan(undefined), 0)).toEqual({ action: "jump", num: 9 });
    const s = scan({ blacklist: parseBlacklist("spammer"), titleKeywords: null });
    expect(s.done).toBe(true);
    expect(nextUnreadAction(s, 0)).toEqual({ action: "jump", num: 10 });
    // 整頁都被擋 ⇒ 沒有判斷依據，繼續往上找（不是「沒有未讀」）。
    expect(nextUnreadAction(scan({ blacklist: null, titleKeywords: parseTitleBlacklist("台灣牛奶") }), 0)).toEqual({
      action: "pgup",
    });
  });

  test("翻到第 1 篇（PgUp 不再往上）⇒ 最上面那篇未讀就是答案", () => {
    const f = page(range(1, 20, () => "+"), 0);
    const s = scanUnreadPage(initialScanState(), pageUnreadEntries(f.rowTexts, f.nums, f.rows));
    expect(nextUnreadAction(s, 3)).toEqual({ action: "jump", num: 1 });
  });

  test("同一頁再讀一次（PgUp 沒動）⇒ 沒有進展，用目前找到的", () => {
    const f = page(range(30, 49, () => "+"), 0);
    const entries = pageUnreadEntries(f.rowTexts, f.nums, f.rows);
    const s1 = scanUnreadPage(initialScanState(), entries);
    const s2 = scanUnreadPage(s1, entries);
    expect(s2.progressed).toBe(false);
    expect(nextUnreadAction(s2, 1)).toEqual({ action: "jump", num: 30 });
  });

  test("翻滿 MAX_PGUP 頁還沒走進已讀區 ⇒ 放棄", () => {
    const f = page(range(1000, 1019, () => "+"));
    const s = scanUnreadPage(initialScanState(), pageUnreadEntries(f.rowTexts, f.nums, f.rows));
    expect(nextUnreadAction(s, MAX_PGUP)).toEqual({ action: "give-up" });
    expect(MAX_PGUP).toBe(20);
  });
});

// 假 App：buf 從 frame 讀（判斷是不是文章列表），CommandQueue 只收集命令。
function makeCore(start = page(range(1, 20, () => " "))) {
  const enqueued = [];
  const hints = [];
  const core = {
    conn: { isConnected: true },
    buf: {
      rows: ROWS,
      cols: 80,
      cur_x: start.curX,
      cur_y: start.curY,
      pageState: 2,
      getRowText: (r) => start.rowTexts[r],
      isCursorOnInputField: () => false,
    },
    view: { flashListHint: (m, ms, level) => hints.push({ m, ms, level }) },
    commandQueue: { enqueue: (cmd) => enqueued.push(cmd) },
  };
  return { core, enqueued, hints };
}
// 第 i 個命令落地在 frame 上：expect 必須認得它，然後 onDone。
function land(cmd, frame) {
  expect(cmd.expect(null, frame)).toBe(true);
  cmd.onDone(true);
}

describe("UnreadJump.start：End → PgUp… → 跳號", () => {
  test("使用者的例子：End 這頁還沒走進已讀區 ⇒ PgUp，下一頁湊滿 ⇒ 跳 202614", () => {
    const { core, enqueued, hints } = makeCore();
    const mark = (n) => (n >= 202614 ? "+" : n === 202613 ? "~" : " ");
    expect(new UnreadJump(core).start()).toBe(true);
    expect(enqueued.map((c) => c.keys)).toEqual([END]);
    expect(core.unreadJumpInFlight).toBe(true);
    expect(serializedOpHint(core)).toBe("正在找第一篇未讀，請稍候…");
    // 每一步都補 \f（PgUp 到頂、跳號目標就是游標列時 PTT 送零 byte）。
    expect(enqueued[0].fullRepaint).toBe(true);

    land(enqueued[0], page(range(202611, 202630, mark)));
    expect(enqueued.map((c) => c.keys)).toEqual([END, PGUP]);
    expect(core.unreadJumpInFlight).toBe(true);

    land(enqueued[1], page(range(202591, 202610, mark), 0));
    expect(enqueued.map((c) => c.keys)).toEqual([END, PGUP, "202614\r"]);

    const jumped = page(range(202611, 202630, mark), 3);
    expect(jumped.nums[jumped.curY]).toBe(202614);
    land(enqueued[2], jumped);
    expect(core.unreadJumpInFlight).toBe(false);
    // 完成提示帶出篇數（202614～202630），至少留 5 秒。
    expect(hints.at(-1)).toMatchObject({ m: "✓ 已跳到第一篇未讀，以下未讀 17 篇", ms: LANDED_MIN_MS });
  });

  test("黑名單取 view 當下的設定：作者被擋的未讀不是答案", () => {
    const { core, enqueued } = makeCore();
    core.view.blacklist = parseBlacklist("spammer");
    new UnreadJump(core).start();
    const f = page(range(81, 100, (n) => (n >= 90 ? "+" : " ")));
    // 90～99 的未讀都是黑名單作者 ⇒ 中性；100 之下接著連續已讀 ⇒ 答案是 100（不是 90）。
    for (let n = 90; n <= 99; ++n) f.rowTexts[3 + n - 81] = f.rowTexts[3 + n - 81].replace("gary861226", "Spammer   ");
    land(enqueued[0], f);
    expect(enqueued.at(-1).keys).toBe("100\r");
  });

  test("End 的 expect 不吃還沒捲到底的畫面（游標下面還有文章）", () => {
    const { core, enqueued } = makeCore();
    new UnreadJump(core).start();
    expect(enqueued[0].expect(null, page(range(1, 20, () => " "), 5))).toBe(false);
  });

  test("跳號的 expect 只認游標停在目標編號", () => {
    const { core, enqueued } = makeCore();
    new UnreadJump(core).start();
    land(enqueued[0], page(range(81, 100, (n) => (n >= 90 ? "+" : " "))));
    expect(enqueued.at(-1).keys).toBe("90\r");
    expect(enqueued.at(-1).expect(null, page(range(81, 100, () => " ")))).toBe(false);
  });

  test("沒有未讀 ⇒ 停在 End、提示、解除在途", () => {
    const { core, enqueued, hints } = makeCore();
    new UnreadJump(core).start();
    land(enqueued[0], page(range(1, 20, () => " ")));
    expect(enqueued.length).toBe(1);
    expect(core.unreadJumpInFlight).toBe(false);
    expect(hints.at(-1).m).toBe("最新的文章都讀過了，沒有未讀");
  });

  test("PgUp 20 次仍找不到 ⇒ 放棄、停在原地（不跳號）", () => {
    const { core, enqueued, hints } = makeCore();
    new UnreadJump(core).start();
    let top = 100000;
    land(enqueued[0], page(range(top - 19, top, () => "+")));
    for (let i = 1; i <= MAX_PGUP; ++i) {
      expect(enqueued[i].keys).toBe(PGUP);
      top -= 20;
      land(enqueued[i], page(range(top - 19, top, () => "+"), 0));
    }
    expect(enqueued.length).toBe(MAX_PGUP + 1);
    expect(core.unreadJumpInFlight).toBe(false);
    expect(hints.at(-1).m).toBe("往上翻了 20 頁仍找不到第一篇未讀，停在這裡");
  });

  test("某一步失敗 ⇒ 錯誤提示、解除在途", () => {
    const { core, enqueued, hints } = makeCore();
    new UnreadJump(core).start();
    enqueued[0].onFail();
    expect(core.unreadJumpInFlight).toBe(false);
    expect(hints.at(-1)).toMatchObject({ m: "跳到第一篇未讀失敗（已停在原生畫面）", level: HINT_ERROR });
  });

  test("不是文章列表 ⇒ 不送鍵、給提示（快捷鍵仍吞掉，不交給瀏覽器）", () => {
    const { core, enqueued, hints } = makeCore();
    core.buf.getRowText = (r) => (r === 0 ? "【主功能表】    批踢踢實業坊" : "");
    expect(new UnreadJump(core).start()).toBe(true);
    expect(enqueued).toEqual([]);
    expect(hints.at(-1).m).toBe("只有在文章列表才能跳到第一篇未讀");
  });

  // 列表好讀接管中：凍結交易，翻頁過程不畫給使用者看、跳號落地那一幀直接回好讀（少了
  // resumeOnLanding 就是「切原生 → 看著 End／PgUp 翻頁 → 空等靜置探針 → 切回」）。
  // PgUp 的落地指紋（pageLanded）不能自證游標 ⇒ 它若是最後一步（翻到上限放棄）就不可以
  // 直接回好讀，標 trustLanding:false；End（endLanded）與跳號（numJumpLanded）自證得了。
  test("列表好讀接管中：要求落地即回好讀；只有 PgUp 標 trustLanding:false", () => {
    const { core } = makeCore();
    const calls = [];
    core.activeListSession = () => ({
      state: "active",
      _renderMode: "buffer",
      _beginPassthroughBytes: (steps, opts) => calls.push({ steps, opts }),
    });
    const mark = (n) => (n >= 202614 ? "+" : n === 202613 ? "~" : " ");
    expect(new UnreadJump(core).start()).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].opts.resumeOnLanding).toBe(true);
    const steps = calls[0].steps;
    land(steps[0], page(range(202611, 202630, mark)));
    land(steps[1], page(range(202591, 202610, mark), 0));
    expect(steps.map((s) => [s.keys, s.trustLanding !== false])).toEqual([
      [END, true],
      [PGUP, false],
      ["202614\r", true],
    ]);
  });

  test("線路忙碌（別的序列化操作在途）⇒ 不送鍵、給該操作的提示", () => {
    const { core, enqueued, hints } = makeCore();
    acquireWire(core, REFRESH_FLAG, REFRESH_HINT, 0);
    new UnreadJump(core).start();
    expect(enqueued).toEqual([]);
    expect(hints.at(-1).m).toBe("重新整理中，請稍候…");
  });
});

// 進度卡（P83）與落地分界（P84）的資料：讀過幾篇、其中幾篇未讀。
describe("scanUnreadPage：seen／unread 計數", () => {
  test("seen 數每篇只算一次（同一頁重讀不加）；unread 只數走進已讀區之前的未讀", () => {
    let s = initialScanState();
    const mark = (n) => (n >= 110 ? "+" : n === 107 ? "+" : " ");
    const f = page(range(101, 120, mark));
    const entries = pageUnreadEntries(f.rowTexts, f.nums, ROWS);
    s = scanUnreadPage(s, entries);
    // 120..110 未讀（11 篇）、109、108 已讀、107 未讀 ⇒ 連續數歸零、106..102 再 5 篇已讀才收手。
    expect(s.done).toBe(true);
    expect(s.lastUnread).toBe(107);
    expect(s.unread).toBe(12);
    expect(s.seen).toBe(120 - 102 + 1); // 收手那篇（102）之後不再讀
    // PgUp 沒動（同一頁再來一次）：已經讀過的那些不再加。
    const again = scanUnreadPage(Object.assign({}, s, { done: false }), entries.filter((e) => e.num >= 102));
    expect(again.seen).toBe(s.seen);
  });
});

// 假的進度 UI：記下呼叫（DOM 版本在 unread_jump_ui.test.js 用真瀏覽器測）。
function fakeUi() {
  const calls = [];
  const ui = {};
  for (const k of ["begin", "update", "cancelling", "committing", "end", "showDivider", "followDivider", "clearDivider"])
    ui[k] = (...a) => {
      calls.push([k, ...a]);
      return true;
    };
  return { ui, calls };
}

describe("P83：進度卡與取消", () => {
  afterEach(() => {
    for (const k of Object.keys(prefOverride)) delete prefOverride[k];
  });

  test("進度卡：開始 begin、每讀完一頁 update(翻了幾頁, 看過幾篇)、跳號時收起取消、結束 end", () => {
    const { core, enqueued } = makeCore();
    const suppressed = [];
    core.view.setListLoadingSuppressed = (on) => suppressed.push(on);
    const uj = new UnreadJump(core);
    const { ui, calls } = fakeUi();
    uj._ui = ui;
    const mark = (n) => (n >= 202614 ? "+" : n === 202613 ? "~" : " ");
    uj.start();
    // 原生（沒有列表好讀接管）⇒ 不調暗。進度卡期間藏「讀取中…」。
    expect(calls[0]).toEqual(["begin", false]);
    expect(suppressed).toEqual([true]);
    land(enqueued[0], page(range(202611, 202630, mark)));
    expect(calls.at(-1)).toEqual(["update", 0, 20]);
    land(enqueued[1], page(range(202591, 202610, mark), 0));
    expect(calls.filter((c) => c[0] === "update").at(-1)).toEqual(["update", 1, 22]); // 第二頁讀到湊滿 5 篇已讀就停
    expect(calls.at(-1)).toEqual(["committing"]);
    land(enqueued[2], page(range(202611, 202630, mark), 3));
    expect(calls.at(-1)).toEqual(["end"]);
    expect(suppressed).toEqual([true, false]);
  });

  test("每個出口都收起進度卡：失敗、被 flush、根本沒送出", () => {
    for (const exit of ["fail", "flush", "blocked"]) {
      const { core, enqueued } = makeCore();
      const suppressed = [];
      core.view.setListLoadingSuppressed = (on) => suppressed.push(on);
      if (exit === "blocked") core.commandQueue = null;
      const uj = new UnreadJump(core);
      const { ui, calls } = fakeUi();
      uj._ui = ui;
      uj.start();
      if (exit === "fail") enqueued[0].onFail();
      if (exit === "flush") enqueued[0].onFlushed();
      expect(calls.at(-1)).toEqual(["end"]);
      expect(suppressed).toEqual([true, false]);
      expect(uj.cancel()).toBe(false);
    }
  });

  test("列表好讀接管中 ⇒ begin(true)（凍結的列表調暗）", () => {
    const { core } = makeCore();
    core.activeListSession = () => ({ state: "active", _renderMode: "buffer", _beginPassthroughBytes: () => {} });
    const uj = new UnreadJump(core);
    const { ui, calls } = fakeUi();
    uj._ui = ui;
    uj.start();
    expect(calls[0]).toEqual(["begin", true]);
  });

  test("設定關掉（unreadJumpProgress=false）或狀態提示總開關關掉 ⇒ 不出進度卡，送鍵照舊", () => {
    for (const setup of [() => (prefOverride.unreadJumpProgress = false), (core) => (core.view.showStatusHints = false)]) {
      const { core, enqueued } = makeCore();
      setup(core);
      const uj = new UnreadJump(core);
      const { ui, calls } = fakeUi();
      uj._ui = ui;
      uj.start();
      expect(enqueued.map((c) => c.keys)).toEqual([END]);
      expect(calls).toEqual([]);
      for (const k of Object.keys(prefOverride)) delete prefOverride[k];
    }
  });

  test("取消：等這一頁讀完 ⇒ 不再 PgUp，改跳回按之前那篇（書籤的游標編號），閱讀紀錄記 cancel", () => {
    const { core, enqueued, hints } = makeCore();
    const restore = vi.fn();
    core.listSession = {
      readingPosition: () => ({ kind: "list", board: "Test", mode: "plain", topNum: 1, cursorNum: 7 }),
      requestViewportRestore: restore,
    };
    const uj = new UnreadJump(core);
    const { ui, calls } = fakeUi();
    uj._ui = ui;
    uj.start();
    expect(uj.cancel()).toBe(true);
    expect(calls.at(-1)).toEqual(["cancelling"]);
    // 再按一次 Esc 也還是吞掉，不重複。
    expect(uj.cancel()).toBe(true);
    expect(calls.filter((c) => c[0] === "cancelling")).toHaveLength(1);
    // 正在等的 End 照常收完；這頁還沒走進已讀區，但取消了 ⇒ 不送 PgUp。
    land(enqueued[0], page(range(81, 100, () => "+")));
    expect(enqueued.map((c) => c.keys)).toEqual([END, "7\r"]);
    // 跳號中不能再取消（Esc 交回忙碌閘門）。
    expect(uj.cancel()).toBe(false);
    land(enqueued[1], page(range(1, 20, () => " "), 6));
    expect(core.unreadJumpInFlight).toBe(false);
    expect(hints.at(-1).m).toBe("已取消，回到原本的位置");
    expect(restore).toHaveBeenCalledTimes(1);
    expect(calls.at(-1)).toEqual(["end"]);
    expect(uj.cancel()).toBe(false);
  });

  test("取消但不知道原本那篇（置底／不在列表）⇒ 停在翻到的那頁，不送鍵", () => {
    const { core, enqueued, hints } = makeCore();
    const uj = new UnreadJump(core);
    uj._ui = fakeUi().ui;
    uj.start();
    uj.cancel();
    land(enqueued[0], page(range(81, 100, () => "+")));
    expect(enqueued.map((c) => c.keys)).toEqual([END]);
    expect(core.unreadJumpInFlight).toBe(false);
    expect(hints.at(-1).m).toBe("已取消跳到第一篇未讀");
  });

  test("沒在跑 ⇒ cancel() 回 false（Esc 照常送給 PTT）", () => {
    const { core } = makeCore();
    expect(new UnreadJump(core).cancel()).toBe(false);
  });
});

describe("P84：落地分界", () => {
  afterEach(() => {
    vi.useRealTimers();
    for (const k of Object.keys(prefOverride)) delete prefOverride[k];
  });

  function runToJump(core, uj) {
    const enqueued = [];
    core.commandQueue = { enqueue: (cmd) => enqueued.push(cmd) };
    uj.start();
    land(enqueued[0], page(range(81, 100, (n) => (n >= 90 ? "+" : " "))));
    land(enqueued[1], page(range(81, 100, () => " "), 9));
  }

  test("跳到之後畫分界，N＝找的過程數到的未讀數；設定關掉就不畫", () => {
    vi.useFakeTimers();
    const { core } = makeCore();
    const uj = new UnreadJump(core);
    const draws = [];
    uj._drawDivider = (num, n) => draws.push([num, n]);
    uj._ui = fakeUi().ui;
    runToJump(core, uj);
    expect(draws).toEqual([[90, 11]]);

    prefOverride.unreadJumpDivider = false;
    const uj2 = new UnreadJump(core);
    const draws2 = [];
    uj2._drawDivider = (num, n) => draws2.push([num, n]);
    uj2._ui = fakeUi().ui;
    runToJump(core, uj2);
    expect(draws2).toEqual([]);
  });

  test("沒有未讀／放棄／失敗都不畫分界", () => {
    const { core, enqueued } = makeCore();
    const uj = new UnreadJump(core);
    const draws = [];
    uj._drawDivider = (num, n) => draws.push([num, n]);
    uj._ui = fakeUi().ui;
    uj.start();
    land(enqueued[0], page(range(1, 20, () => " ")));
    expect(draws).toEqual([]);
  });
});

describe("落地回饋何時收：還在同一個列表就留著，離開才收", () => {
  const row = (text) => Array.from(text.padEnd(80, " "), (ch) => ({ ch }));

  test("用編號在列表快照裡找列，跟游標在哪無關；1013 不配 11013", () => {
    const lines = [HEADER, "", "", lrow(11013, "+"), lrow(1013, "+"), lrow(1014, "+", true)].map(row);
    expect(windowRowOfNum(lines, 1013)).toBe(4);
    expect(windowRowOfNum(lines, 1014)).toBe(5);
    expect(windowRowOfNum(lines, 999)).toBe(-1);
    // 換一份快照（列位移）要重掃，不沿用上一次的答案。
    expect(windowRowOfNum(lines.slice(1), 1013)).toBe(3);
    expect(windowRowOfNum(null, 1013)).toBe(-1);
  });

  // 列表好讀：render 模式、session 狀態、板名。
  const easy = (mode, state, board, owner = OWNER_ARTICLE_LIST) => ({
    buf: { listRenderMode: mode, listRenderOwner: owner },
    listSession: { state, readingPosition: () => (board === null ? null : { board, cursorNum: 3 }) },
  });
  test.each([
    ["列表好讀", easy("buffer", "active", "Test"), true],
    ["交易中凍住（畫面還是那個列表）", easy("frozen", "functionMode", "Test"), true],
    ["凍住時板名暫時清掉", easy("frozen", "functionMode", null), true],
    ["正在開文章", easy("frozen", "opening", "Test"), false],
    ["換了看板", easy("buffer", "active", "Other"), false],
    ["回到看板列表", easy("buffer", "active", "Test", OWNER_BOARD_LIST), false],
  ])("%s", (_name, core, still) => {
    expect(stillOnLandedList(core, { board: "Test", num: 3 })).toBe(still);
  });

  test("原生列表：這一幀還是文章列表就留著，進了文章就收", () => {
    const { core } = makeCore();
    const landed = { board: "Test", num: 3 };
    expect(stillOnLandedList(core, landed)).toBe(true);
    core.buf.pageState = 3;
    core.buf.getRowText = () => "";
    expect(stillOnLandedList(core, landed)).toBe(false);
  });

  function landedJump() {
    const made = makeCore();
    const { core, enqueued } = made;
    const listeners = [];
    core.buf.addEventListener = (type, fn, opts) => listeners.push({ type, fn, opts });
    const hidden = [];
    core.view.hideListHint = (m) => hidden.push(m);
    const uj = new UnreadJump(core);
    const { ui, calls } = fakeUi();
    uj._ui = ui;
    uj._drawDivider = () => {};
    const run = () => {
      const from = enqueued.length;
      uj.start();
      land(enqueued[from], page(range(81, 100, (n) => (n >= 90 ? "+" : " "))));
      land(enqueued[from + 1], page(range(81, 100, () => " "), 9));
    };
    run();
    const settle = () => listeners.filter((l) => l.type === "screenSettled").forEach((l) => l.fn());
    return { ...made, uj, calls, hidden, listeners, settle, run };
  }
  const MSG = "✓ 已跳到第一篇未讀，以下未讀 11 篇";

  test("還在列表上的 settle ⇒ 只重新找那一列；進了文章 ⇒ 分界與完成提示一起收，只收一次", () => {
    const { core, calls, hidden, settle } = landedJump();
    calls.length = 0;
    settle();
    expect(calls).toEqual([["followDivider"]]);
    expect(hidden).toEqual([]);
    core.buf.pageState = 3;
    core.buf.getRowText = () => "";
    settle();
    expect(calls.at(-1)).toEqual(["clearDivider"]);
    expect(hidden).toEqual([MSG]);
    settle();
    expect(hidden).toEqual([MSG]);
  });

  test("再找一次 ⇒ 上一次的立刻收（進度卡關掉也一樣）", () => {
    prefOverride.unreadJumpProgress = false;
    const { uj, calls, hidden } = landedJump();
    calls.length = 0;
    uj.start();
    delete prefOverride.unreadJumpProgress;
    expect(calls).toEqual([["clearDivider"]]);
    expect(hidden).toEqual([MSG]);
  });

  test("故障停用 ⇒ 收掉，之後的跳號不再掛分界（收不掉的東西不掛）；監聽恢復後照舊", () => {
    const { uj, hidden, listeners, settle, run } = landedJump();
    const reg = listeners.find((l) => l.opts && l.opts.feature === "unreadJumpDivider");
    reg.opts.disable();
    expect(hidden).toEqual([MSG]);
    const draws = [];
    uj._drawDivider = (n) => draws.push(n);
    run();
    expect(draws).toEqual([]);
    settle();
    run();
    expect(draws).toEqual([90]);
  });
});
