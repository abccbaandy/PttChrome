// @unit-env browser
// 長推文的**探路**（src/js/long_push_session.js#startPreflight）。
//
// 使用者按下 X 之後、輸入框出現之前，先送一個 X 問 PTT「這篇我推得了嗎」，
// 讀完答案再從推文流程退出來、按 ⏎ 回原文章。為什麼問得到、為什麼可以白按一次
// （lastrecommend 只在成功寫檔後更新），見 startPreflight 的註解與 docs/long-push.md。
//
// 這批 case 全是「答錯就會讓使用者白打一大段字」或「把人丟在半途的推文流程裡」
// 的坑：
//   - 被擋下來卻還是開輸入框（今天的行為）
//   - 冷卻被當成「不能推」（打完字通常早就過了那幾秒）
//   - 型別選單上只送一次 Ctrl-C → 那個 Ctrl-C 被 vkey() 當成預設值 → 停在輸入列
//   - 探完路重採錨點 → 採到已經進過 functionMode 的污染畫面

import { loadBig5Tables } from "./helpers/load_big5_tables";
import { u2b } from "../../src/js/string_util";
import {
  harness,
  vmsg,
  PROMPT,
  ARROW_PROMPT,
  TYPE_MENU,
  ARTICLE_FOOTER,
  AID,
  ANCHOR_ROW,
  OTHER_ROW,
  LIVE_REPEAT_PROMPT,
  MODERN_INPUT,
  LEGACY_RATING_MENU,
  modernInputRows,
  MODERN_LINE_PROMPT,
  MODERN_FIELD_WIDTH,
  ROWS,
} from "./helpers/long_push_harness";

import { FORCE_COMMENT_MESSAGE } from "../../src/js/push_screen";

beforeAll(() => loadBig5Tables());

const NO_BOO_TYPE_MENU = "您覺得這篇文章 1.值得推薦 3.只加→註解 [1]? ";

// 探路的 harness：多掛一個 onPreflight 收集器。
function pre(opts) {
  const h = harness(opts);
  h.preflight = [];
  h.session.onPreflight = (r) => h.preflight.push(r);
  return h;
}

// 送 X 之後 PTT 回了 lastRow 這一幀。
const probe = (h, lastRow, opts) => {
  h.session.startPreflight({});
  h.settle(lastRow, opts);
};

// 退出推文流程之後落回文章列表（游標還在原篇），再按 ⏎ 回到文章。
const leaveToArticle = (h) => {
  h.settleList([ANCHOR_ROW(1234, true), OTHER_ROW(1235)], 0);
  h.settle(ARTICLE_FOOTER);
};

describe("探路的鍵序", () => {
  test("startPreflight 只送一個 X，而且線路上就只有那一個", () => {
    const h = pre();
    expect(h.session.startPreflight({})).toBe(true);
    expect(h.sent).toEqual(["X"]);
    expect(h.session.active).toBe(true);
    expect(h.preflight).toHaveLength(0);
  });

  test("型別選單 → Ctrl-C 兩次退出 → ⏎ 回文章 → 回報可以推", () => {
    const h = pre();
    probe(h, TYPE_MENU);
    // 型別選單那一格是 vkey()：第一個 Ctrl-C 會被當成「非數字＝預設值」落到輸入
    // 列，第二個才真的 abort 掉（bbs.c:2996 / vgetstring）。
    expect(h.sent).toEqual(["X", "\x03"]);
    h.settle(PROMPT);
    expect(h.sent).toEqual(["X", "\x03", "\x03"]);

    leaveToArticle(h);
    expect(h.sent).toEqual(["X", "\x03", "\x03", "\r"]);
    expect(h.session.active).toBe(false);
    expect(h.preflight[0]).toMatchObject({ blocked: false, booAllowed: true });
  });

  test("禁噓板的型別選單沒有 2. ⇒ booAllowed 為 false", () => {
    const h = pre();
    probe(h, NO_BOO_TYPE_MENU);
    h.settle(PROMPT);
    leaveToArticle(h);
    expect(h.preflight[0]).toMatchObject({ blocked: false, booAllowed: false });
  });

  test("沒有型別選單（作者本人／90 秒內）⇒ 只要一次 Ctrl-C，並回報已被降級成 →", () => {
    const h = pre();
    probe(h, ARROW_PROMPT);
    expect(h.sent).toEqual(["X", "\x03"]);
    leaveToArticle(h);
    expect(h.sent).toEqual(["X", "\x03", "\r"]);
    expect(h.preflight[0]).toMatchObject({
      blocked: false,
      degraded: true,
      // prompt 上有自己的帳號 ⇒ 單則上限算得準（不必再猜 12 字）。
      userId: "testuser",
    });
  });

  test("探完路 ⏎ 回文章時 PTT 問要不要進實況 → 答 n，照常回報可以推", () => {
    const h = pre();
    probe(h, ARROW_PROMPT);
    h.settleList([ANCHOR_ROW(1234, true), OTHER_ROW(1235)], 0);
    expect(h.sent).toEqual(["X", "\x03", "\r"]);
    h.settle(LIVE_REPEAT_PROMPT, { kind: "other" });
    expect(h.sent).toEqual(["X", "\x03", "\r", "n\r"]);
    expect(h.preflight).toHaveLength(0);
    h.settle(ARTICLE_FOOTER);
    expect(h.session.active).toBe(false);
    expect(h.preflight[0]).toMatchObject({ blocked: false });
  });

  // 實況裡 Q 是「離開」、推完也不回列表 ⇒ 一個鍵都不送（留言走實況自己的 X）。
  test("官方推文實況畫面上不啟動（startPreflight／start 都回 false、不送任何鍵）", () => {
    const h = pre({ live: true, localAid: null });
    expect(h.session.startPreflight({})).toBe(false);
    expect(h.session.start({ text: "內容", type: "push" })).toBe(false);
    expect(h.sent).toEqual([]);
    expect(h.session.active).toBe(false);
  });

  test("小天使匿名詢問也算推得了（型別選單被跳過）", () => {
    const h = pre();
    probe(h, "要使用小天使匿名推文嗎？ [Y/n]: ");
    h.settle(PROMPT); // Ctrl-C 非 n ⇒ vans 當成 YES，落到輸入列
    leaveToArticle(h);
    expect(h.preflight[0]).toMatchObject({
      blocked: false,
      angel: true,
      degraded: true,
    });
  });
});

describe("探路量推文輸入欄寬（單則上限）", () => {
  // 型別選單上的第一個 Ctrl-C 會被當成預設「推」、先落到輸入列 ⇒ 那一幀就有反白欄，
  // 不必多送任何鍵。畫面上沒有推文列時公式只能保守當 IP 板（37），欄寬才是真值。
  test("型別選單路徑：Ctrl-C 的中間幀量到欄寬 ⇒ 回報精確上限", () => {
    const h = pre();
    probe(h, TYPE_MENU);
    h.settle(PROMPT, { fieldWidth: 53 });
    leaveToArticle(h);
    expect(h.preflight[0]).toMatchObject({
      blocked: false,
      maxBytes: 52,
      userId: "testuser",
    });
  });

  test("沒有型別選單（降級）：探路那一幀就是輸入列", () => {
    const h = pre();
    h.session.startPreflight({});
    h.settle(ARROW_PROMPT, { fieldWidth: 38 });
    leaveToArticle(h);
    expect(h.preflight[0]).toMatchObject({ blocked: false, maxBytes: 37 });
  });

  test("量不到欄寬 ⇒ 退回公式（保守當 IP 板）", () => {
    const h = pre();
    probe(h, TYPE_MENU);
    h.settle(PROMPT);
    leaveToArticle(h);
    expect(h.preflight[0].maxBytes).toBe(37); // 46 - 8 - 1
  });

  test("start() 沿用探路量到的欄寬", () => {
    const h = pre();
    probe(h, TYPE_MENU);
    h.settle(PROMPT, { fieldWidth: 53 });
    leaveToArticle(h);
    h.session.start({ text: "測".repeat(40), type: "push" });
    h.settle(TYPE_MENU);
    h.settle(PROMPT); // 這一幀量不到 ⇒ 沿用 armed 的 53
    expect(h.sent[h.sent.length - 1]).toBe(u2b("測".repeat(25)) + "\r");
  });
});

describe("被擋下來", () => {
  test("擋人橫幅 → 只送空白消橫幅（不送 Ctrl-C），回報 PTT 原文", () => {
    const h = pre();
    probe(h, vmsg("抱歉, 禁止推薦"));
    expect(h.sent).toEqual(["X", " "]);
    leaveToArticle(h);
    expect(h.sent).toEqual(["X", " ", "\r"]);
    expect(h.sent).not.toContain("\x03");
    expect(h.session.active).toBe(false);
    expect(h.preflight[0]).toMatchObject({
      blocked: true,
      source: "ptt",
      message: "抱歉, 禁止推薦",
      sent: 0,
      rest: "",
    });
    // 還沒打字，當然不該動剪貼簿——而且從此以後任何情況都不會自動動它。
    expect(h.copied).toEqual([]);
  });

  test.each([
    "抱歉, 禁止推薦",
    "無法推文: 權限不足",
    "未達看板發文限制: 您的文章數不足",
    "本板推文限定管理人員使用。",
    // PTT 哪天新增了我們沒看過的擋人訊息，照樣原文轉達（這正是不 hardcode 的重點）。
    "未來才會有的新規則: 這台 client 沒看過",
  ])("PTT 原文照錄：%s", (msg) => {
    const h = pre();
    probe(h, vmsg(msg));
    leaveToArticle(h);
    expect(h.preflight[0].message).toBe(msg);
    expect(h.preflight[0].source).toBe("ptt");
  });

  // upstream db2e6d86（bbs.c#recommend）：禁推板上的板主按 X 改問 vans「要以管理身份強制推文嗎？」。
  // 強制推文會寫 modlog ⇒ 不替使用者答 y；舊碼把這一幀當 'other' ⇒ 逾時、prompt 留在畫面上。
  test("REGRESSION 禁推板問板主要不要強制推文 ⇒ 不答 y、Ctrl-C 收掉、算不能推", () => {
    const h = pre();
    probe(h, "此板目前禁推，要以管理身份強制推文嗎？ [y/N]: ");
    expect(h.sent).toEqual(["X", "\x03"]);
    leaveToArticle(h);
    expect(h.sent).toEqual(["X", "\x03", "\r"]);
    expect(h.sent).not.toContain("y");
    expect(h.session.active).toBe(false);
    expect(h.preflight[0]).toMatchObject({ blocked: true, source: "ptt", message: FORCE_COMMENT_MESSAGE });
  });

  test("被擋之後仍然回到原文章並還原閱讀位置", () => {
    const h = pre();
    h.session._readLineIndex = null;
    h.session._view.mainDisplay = { scrollTop: 420 };
    h.session._view.chh = 10;
    probe(h, vmsg("抱歉, 禁止推薦"));
    leaveToArticle(h);
    expect(h.restored).toEqual([42]);
  });
});

describe("冷卻不算不能推", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  test("消掉橫幅、照常開輸入框，並把秒數帶回去", () => {
    const h = pre();
    probe(h, vmsg("本板禁止快速連續推文，請再等 30 秒"));
    expect(h.sent).toEqual(["X", " "]);
    leaveToArticle(h);
    expect(h.preflight[0]).toMatchObject({
      blocked: false,
      cooldownSec: 30,
      cooldownMessage: "本板禁止快速連續推文，請再等 30 秒",
    });
  });

  test("探路階段不倒數（打字的時間通常早就超過那幾秒）", () => {
    const h = pre();
    probe(h, vmsg("本板禁止快速連續推文，請再等 30 秒"));
    leaveToArticle(h);
    const before = h.sent.length;
    vi.advanceTimersByTime(60000);
    expect(h.sent).toHaveLength(before);
    expect(h.session.active).toBe(false);
  });
});

describe("探路失敗", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  test("X 沒有回應 → 一個收尾鍵都不送（未知畫面一律停手）", () => {
    const h = pre();
    h.session.startPreflight({});
    vi.advanceTimersByTime(20000);
    expect(h.sent).toEqual(["X"]);
    expect(h.session.active).toBe(false);
    expect(h.preflight[0]).toMatchObject({ blocked: true, source: "client" });
  });

  test("queue 被別人 flush → 釋放 active，不留下 armed", () => {
    const h = pre();
    h.session.startPreflight({});
    h.queue.flush();
    expect(h.session.active).toBe(false);
    expect(h.session.busy).toBe(false);
    expect(h.preflight[0]).toMatchObject({ blocked: true, source: "client" });
  });

  test("探路途中取消 → 走同一個收尾迴圈", () => {
    const h = pre();
    probe(h, TYPE_MENU);
    h.session.cancel();
    expect(h.sent[h.sent.length - 1]).toBe("\x03");
    h.settle(ARTICLE_FOOTER);
    expect(h.session.active).toBe(false);
    expect(h.preflight[0]).toMatchObject({ blocked: true, source: "client" });
  });
});

describe("REGRESSION 探路途中取消、鍵還在路上", () => {
  test("X 在路上 ⇒ 等到選單再收掉、⏎ 回文章，不打開輸入框", () => {
    const h = pre();
    h.session.startPreflight({});
    h.session.cancel();
    expect(h.sent).toEqual(["X"]);
    h.settle(TYPE_MENU);
    h.settle(PROMPT);
    expect(h.sent).toEqual(["X", "\x03", "\x03"]);
    leaveToArticle(h);
    expect(h.sent[3]).toBe("\r");
    expect(h.session.busy).toBe(false);
    expect(h.preflight).toHaveLength(1);
    expect(h.preflight[0]).toMatchObject({ blocked: true, source: "client", message: "長推文已取消" });
  });

  test("取 AID 的 Q 在路上 ⇒ 關掉資訊框、⏎ 回文章，不按 X", () => {
    const h = pre({ localAid: null });
    h.session.startPreflight({});
    h.session.cancel();
    expect(h.sent).toEqual(["Q"]);
    h.settle("請按任意鍵繼續", { rows: { 10: "文章代碼(AID): #1_abcDEF" } });
    expect(h.sent).toEqual(["Q", " "]);
    leaveToArticle(h);
    expect(h.sent).toEqual(["Q", " ", "\r"]);
    expect(h.session.busy).toBe(false);
    expect(h.preflight).toHaveLength(1);
    expect(h.preflight[0]).toMatchObject({ blocked: true, message: "長推文已取消" });
  });
});

describe("採樣的所有權（ORDER INVARIANT）", () => {
  test("閱讀位置是在 _enterFunctionMode() 把 scrollTop 歸零**之前**採的", () => {
    const h = pre();
    h.session._view.mainDisplay = { scrollTop: 420 };
    h.session._view.chh = 10;
    // 真的 _enterFunctionMode 結尾會同步 redraw ⇒ mainDisplay.scrollTop = 0。
    h.session._core.easyReading._enterFunctionMode = () => {
      h.session._view.mainDisplay.scrollTop = 0;
    };
    probe(h, TYPE_MENU);
    h.settle(PROMPT);
    leaveToArticle(h);
    expect(h.session._armed.readLineIndex).toBe(42);
  });

  test("探路採到的錨點就是原篇，start() 不重採", () => {
    const h = pre();
    probe(h, TYPE_MENU);
    h.settle(PROMPT);
    leaveToArticle(h);
    const anchor = h.session._armed.anchor;
    // author 在 long_push_anchor 裡是正規化過的（大小寫不敏感）。
    expect(anchor).toMatchObject({ aid: AID, author: "abcuser" });

    // 送出時畫面早就不是當初那一幀了（已經進過 functionMode）；沿用 armed 的錨點
    // 才不會把污染當成基準。
    h.session.start({ text: "內容", type: "push" });
    expect(h.session._anchor).toBe(anchor);
  });

  test("start() 不再解一次 AID（免費路徑要 pageState 3，那時人可能已在列表）", () => {
    const h = pre();
    probe(h, TYPE_MENU);
    h.settle(PROMPT);
    leaveToArticle(h);
    const before = h.sent.length;
    const spy = vi.spyOn(h.session._core.aidNavigation, "resolvePostAid");
    h.session.start({ text: "內容", type: "push" });
    expect(spy).not.toHaveBeenCalled();
    // 人已經回到文章 ⇒ 直接按 X，不多送任何定位鍵。
    expect(h.sent.slice(before)).toEqual(["X"]);
  });

  test("探路回不到文章時，start() 先送 \\f 看清楚畫面再決定", () => {
    const h = pre();
    probe(h, TYPE_MENU);
    h.settle(PROMPT);
    // 收尾之後停在列表，而且那個 ⏎ 沒把人帶回文章（逾時 ⇒ 放手，不算失敗）。
    vi.useFakeTimers();
    h.settleList([ANCHOR_ROW(1234, true), OTHER_ROW(1235)], 0);
    vi.advanceTimersByTime(20000);
    vi.useRealTimers();
    expect(h.session._armed.landedInArticle).toBe(false);

    const before = h.sent.length;
    h.session.start({ text: "內容", type: "push" });
    // fullRepaint ⇒ 線路上只有 Ctrl-L，一個 X 都沒有。
    expect(h.sent.slice(before)).toEqual(["\f"]);
    h.settleList([ANCHOR_ROW(1234, true), OTHER_ROW(1235)], 0);
    expect(h.sent[h.sent.length - 1]).toBe("X");
  });

  test("disarm 之後 start() 退回自己跑序幕的舊路", () => {
    const h = pre();
    probe(h, TYPE_MENU);
    h.settle(PROMPT);
    leaveToArticle(h);
    h.session.disarm();
    expect(h.session.busy).toBe(false);

    const spy = vi.spyOn(h.session._core.aidNavigation, "resolvePostAid");
    h.session.start({ text: "內容", type: "push" });
    expect(spy).toHaveBeenCalled();
  });
});

describe("守門與旗標", () => {
  test("不在文章裡就不探路（列表按 X 推的是游標所指的文章，錨點取不到）", () => {
    const h = pre({ pageState: 2 });
    expect(h.session.startPreflight({})).toBe(false);
    expect(h.sent).toEqual([]);
  });

  test("已經在跑的時候不重複啟動", () => {
    const h = pre();
    h.session.startPreflight({});
    expect(h.session.startPreflight({})).toBe(false);
    expect(h.sent).toEqual(["X"]);
  });

  test("armed 期間 active 是 false（使用者正在打字，不可以吞他的鍵）但 busy 是 true", () => {
    const h = pre();
    probe(h, TYPE_MENU);
    expect(h.session.opHint).toContain("確認");
    h.settle(PROMPT);
    leaveToArticle(h);
    expect(h.session.active).toBe(false);
    expect(h.session.busy).toBe(true);
  });
});

// 系統發的文章（作者 [系統]，PttCurrent 的公告）。作者不是合法 userid 時錨點身分讀不出來，
// 守門恆為 unknown：Q 取 AID 關框落回列表時已經用掉唯一一次 #AID 重新定位，探路收尾
// 回到列表再過守門 ⇒ 定位額度用完 ⇒「原本那篇文章不見了」，整篇推不了。
describe("系統文章（作者 [系統]）", () => {
  const SYS_SUBJECT = "[開發資訊] 系統變更: 新式留言與評分";
  const SYS_HEAD = [
    " 作者  [系統]                                                看板  PttCurrent   ",
    " 標題  " + SYS_SUBJECT,
    " 時間  Wed Nov 25 00:00:01 CST 2026",
  ];
  // 線上實測的列表列：作者欄 `系統`（寬字，佔 4 格）＋ 9 格 padding。
  const SYS_ROW = (num, cursor) =>
    (cursor ? ">" + String(num).padStart(6) : String(num).padStart(7)) +
    "    11/25 系統         □ " +
    SYS_SUBJECT;

  test("Q 取 AID → 列表 → 探路 → 收尾後照常 ⏎ 回文章、回報可以推", () => {
    const h = pre({ articleRows: SYS_HEAD, localAid: null });
    expect(h.session.startPreflight({})).toBe(true);
    expect(h.sent).toEqual(["Q"]);
    h.settle("文章代碼(AID): #" + AID + " 按任意鍵繼續");
    expect(h.sent).toEqual(["Q", " "]);
    // view_postinfo 回 FULLUPDATE ⇒ 關框後人在列表，游標在原篇：身分對得上就直接 X。
    h.settleList([OTHER_ROW(1670), SYS_ROW(1671, true)], 1);
    expect(h.sent).toEqual(["Q", " ", "X"]);
    h.settle(TYPE_MENU);
    h.settle(PROMPT);
    h.settleList([OTHER_ROW(1670), SYS_ROW(1671, true)], 1);
    expect(h.sent).toEqual(["Q", " ", "X", "\x03", "\x03", "\r"]);
    h.settle(ARTICLE_FOOTER);
    expect(h.session.active).toBe(false);
    expect(h.preflight).toHaveLength(1);
    expect(h.preflight[0]).toMatchObject({ blocked: false, booAllowed: true });
  });
});

// 探路階段（還沒打任何字）不可能有東西送出去 ⇒ onSent 一律不響，草稿留著。
describe("探路階段不會誤清草稿", () => {
  test("被 PTT 擋下來不呼叫 onSent", () => {
    const h = harness();
    const calls = [];
    h.session.onSent = () => calls.push(1);
    h.session.startPreflight({});
    h.settle(vmsg("抱歉, 禁止推薦"));
    h.settle(ARTICLE_FOOTER);
    expect(calls).toEqual([]);
  });

  test("探完路可以推、開輸入框也不呼叫 onSent", () => {
    const h = harness();
    const calls = [];
    h.session.onSent = () => calls.push(1);
    h.session.startPreflight({});
    h.settle(TYPE_MENU);
    h.settle(PROMPT);
    h.settle(ARTICLE_FOOTER);
    h.settle(ARTICLE_FOOTER);
    expect(calls).toEqual([]);
  });
});

// issue 578：新留言系統（CONFIG_NEST）。沒有型別選單是常態，不是「被降級成 →」。
describe("新留言系統的探路（issue 578）", () => {
  test("X → 單行輸入列 ⇒ 一次 Ctrl-C 退出；回報 modern、不是 degraded，上限用量到的欄寬（60）", () => {
    const h = pre();
    h.session.startPreflight({});
    h.settle(MODERN_INPUT, modernInputRows());
    expect(h.sent).toEqual(["X", "\x03"]);
    leaveToArticle(h);
    expect(h.session.active).toBe(false);
    expect(h.preflight[0]).toMatchObject({ blocked: false, modern: true, userId: "testuser", maxBytes: 60 });
    expect(h.preflight[0].degraded).toBeUndefined();
  });

  test("量不到欄寬也用 vtextarea 的 60（不退回舊格式的保守公式）", () => {
    const h = pre();
    h.session.startPreflight({});
    h.settle(MODERN_INPUT, modernInputRows({ fieldWidth: null }));
    leaveToArticle(h);
    expect(h.preflight[0]).toMatchObject({ modern: true, maxBytes: 60 });
  });

  test("傳統推文模式的選單（3.只留言）：Ctrl-C 直接離開（CONFIG_RATING 分支不進輸入列），回報 modern", () => {
    const h = pre();
    probe(h, LEGACY_RATING_MENU);
    expect(h.sent).toEqual(["X", "\x03"]);
    leaveToArticle(h);
    expect(h.preflight[0]).toMatchObject({ blocked: false, modern: true, booAllowed: true });
    expect(h.session.legacyTypeMenu).toBe(true); // 推文列靠它知道這個人開著傳統推文模式
  });

  test("評過分的文章不再問推噓 ⇒ 回報 alreadyRated，不算關掉傳統推文模式；一般的輸入列才算", () => {
    const rated = { [ROWS - 3]: "已評分過，使用留言方式", [ROWS - 2]: MODERN_LINE_PROMPT };
    const h = pre();
    h.session.legacyTypeMenu = true;
    probe(h, MODERN_INPUT, { rows: rated, fieldWidth: MODERN_FIELD_WIDTH });
    leaveToArticle(h);
    expect(h.preflight[0]).toMatchObject({ modern: true, alreadyRated: true });
    expect(h.session.legacyTypeMenu).toBe(true);
    const h2 = pre();
    h2.session.legacyTypeMenu = true;
    probe(h2, MODERN_INPUT, modernInputRows());
    leaveToArticle(h2);
    expect(h2.preflight[0].alreadyRated).toBeUndefined();
    expect(h2.session.legacyTypeMenu).toBe(false);
  });

  test("按 X 落到評分選單 ⇒ 收掉、算不能推（不打開輸入框）", () => {
    const h = pre();
    probe(h, "您覺得這篇文章 1.值得推薦(推) 2.不喜歡(噓) 0.取消評分 V.評分明細 [1]? ");
    expect(h.sent).toEqual(["X", "\x03"]);
    leaveToArticle(h);
    expect(h.preflight[0]).toMatchObject({ blocked: true });
  });
});
