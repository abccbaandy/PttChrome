// @unit-env browser
// 長推文送出序列的狀態機（src/js/long_push_session.js）。
//
// 用**真的** CommandQueue ＋ 假的 buf/view（harness 形狀同 aid_navigation.test.js），
// 斷言「這一幀畫面進來之後，線上到底送出了哪些 byte」。這批 case 全是會把錯誤內容
// 推到公開看板、或讓整條序列卡死的坑：
//   - 在「時間太近」那一幀送型別鍵 → 那個 "1" 變成推文內容
//   - 型別鍵帶 Enter → Enter 被下一個 getdata 吃掉 → 空內容 → 整則靜默取消
//   - 冷卻橫幅沒消掉就重送 X → 鍵全被 vmsg 的 vkey() 吃光
//   - 失敗／取消沒有釋放 active → 整頁再也收不到鍵盤

import { loadBig5Tables } from "./helpers/load_big5_tables";
import { u2b } from "../../src/js/string_util";
// harness 與畫面常數與 long_push_preflight.test.js 共用，見該檔頭。
import {
  harness,
  vmsg,
  ROWS,
  PROMPT,
  ARROW_PROMPT,
  TYPE_MENU,
  CONFIRM,
  ARTICLE_FOOTER,
  AID,
  ANCHOR_ROW,
  ANCHOR_AUTHOR,
  ANCHOR_TITLE,
  LIST_FOOTER,
  listRow,
  PINNED_ANCHOR_ROW,
  OTHER_ROW,
  LIVE_REPEAT_PROMPT,
  LIVE_REPEAT_PROMPT_MODERN,
  MODERN_INPUT,
  LEGACY_RATING_MENU,
  modernInputRows,
  modernConfirmRows,
  modernAreaRows,
  MODERN_AREA_CONFIRM,
  MODERN_GIVE_UP,
} from "./helpers/long_push_harness";
import { abortKeyFor } from "../../src/js/long_push_session";
import { acquireWire, holdWireWhile } from "../../src/js/wire_lease";
import { VK_NORMAL, nextSendState } from "../../src/js/vtkbd_send_state";

beforeAll(() => loadBig5Tables());

// 一則推文的完整往返（走型別選單的版本）。
const runOne = (h) => {
  h.settle(TYPE_MENU);
  h.settle(PROMPT);
  h.settle(CONFIRM);
  h.settle(ARTICLE_FOOTER);
};

describe("一則推文的完整往返", () => {
  test("X → 型別鍵 → 內容+Enter → y+Enter", () => {
    const h = harness();
    h.session.start({ text: "安安你好", type: "push" });
    expect(h.sent).toEqual(["X"]);

    h.settle(TYPE_MENU);
    // bbs.c:2996 是 vkey()：**單一 byte，絕不可帶 Enter**。
    expect(h.sent).toEqual(["X", "1"]);

    h.settle(PROMPT);
    expect(h.sent[2]).toBe(u2b("安安你好") + "\r");

    h.settle(CONFIRM);
    expect(h.sent[3]).toBe("y\r");

    h.settle(ARTICLE_FOOTER);
    expect(h.session.active).toBe(false);
    expect(h.sent).toHaveLength(4);
  });

  test("選噓 / 只加→ 時送對應的型別鍵", () => {
    const boo = harness();
    boo.session.start({ text: "噓爆", type: "boo" });
    boo.settle(TYPE_MENU);
    expect(boo.sent[1]).toBe("2");

    const arrow = harness();
    arrow.session.start({ text: "補充", type: "arrow" });
    arrow.settle(TYPE_MENU);
    expect(arrow.sent[1]).toBe("3");
  });

  test("空內容不啟動", () => {
    const h = harness();
    expect(h.session.start({ text: "   \n  ", type: "push" })).toBe(false);
    expect(h.session.active).toBe(false);
    expect(h.sent).toEqual([]);
  });
});

// bbs.c#recommend 的 if/else if/else：作者本人與「時間太近」(90 秒內連推) 兩個分支
// **沒有型別選單**，底列直接就是輸入列。這時多送一個 "1" 會變成推文內容。
describe("沒有型別選單的變體", () => {
  test("時間太近 → 不送型別鍵，直接送內容", () => {
    const h = harness();
    h.session.start({ text: "第二則", type: "push" });
    h.settle(ARROW_PROMPT, {
      rows: { [ROWS - 2]: "時間太近, 使用 → 加註方式" },
    });
    expect(h.sent).toEqual(["X", u2b("第二則") + "\r"]);
  });

  test("作者本人 → 同樣直接送內容", () => {
    const h = harness();
    h.session.start({ text: "自己補充", type: "push" });
    h.settle("→ myself: ", {
      rows: { [ROWS - 2]: "作者本人, 使用 → 加註方式" },
    });
    expect(h.sent[1]).toBe(u2b("自己補充") + "\r");
  });
});

describe("多則連送", () => {
  test("第一則走型別選單、第二則走降級的 → 分支", () => {
    const h = harness();
    h.session.start({ text: "第一段\n第二段", type: "push" });
    runOne(h);
    // 第一則送完馬上開始第二則。
    expect(h.sent[4]).toBe("X");
    h.settle(ARROW_PROMPT, {
      rows: { [ROWS - 2]: "時間太近, 使用 → 加註方式" },
    });
    expect(h.sent[5]).toBe(u2b("第二段") + "\r");
    h.settle(CONFIRM);
    h.settle(ARTICLE_FOOTER);
    expect(h.session.active).toBe(false);
  });
});

describe("小天使匿名詢問", () => {
  // vans() 的空 Enter 等於答 YES，所以一定要明確送 n。
  test("送 n + Enter 而不是空 Enter", () => {
    const h = harness();
    h.session.start({ text: "內容", type: "push" });
    h.settle(TYPE_MENU);
    h.settle("要使用小天使匿名推文嗎？ [Y/n]: ");
    expect(h.sent[2]).toBe("n\r");
    h.settle(PROMPT);
    expect(h.sent[3]).toBe(u2b("內容") + "\r");
  });
});

describe("冷卻", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  test("先按鍵消掉橫幅，倒數完才重送 X", () => {
    const h = harness();
    h.session.start({ text: "內容", type: "push" });
    h.settle(vmsg("本板禁止快速連續推文，請再等 3 秒"));
    // vmsg 的 vkey() 迴圈要一個真按鍵才消得掉（Ctrl-L 會被 system_key_hook 吃掉）。
    expect(h.sent).toEqual(["X", " "]);

    h.settle(ARTICLE_FOOTER);
    expect(h.sent).toHaveLength(2); // 倒數期間不送任何東西
    vi.advanceTimersByTime(2999);
    expect(h.sent).toHaveLength(2);
    vi.advanceTimersByTime(2000); // 3 秒 + 一秒寬限
    expect(h.sent[2]).toBe("X");
    expect(h.session.active).toBe(true);
  });

  // REGRESSION：倒數完重按 X 原本不過守門。橫幅消掉落在列表、游標停在別篇（PTT 在列表上被
  // 擋 ⇒ 回到列表）時，X 會推到游標所在的那一篇。
  test("REGRESSION 橫幅消掉後落在列表、游標在別篇 ⇒ 倒數完不直接按 X", () => {
    const h = harness();
    h.session.start({ text: "內容", type: "push" });
    h.settle(vmsg("本板禁止快速連續推文，請再等 3 秒"));
    expect(h.sent).toEqual(["X", " "]);
    h.settleList([OTHER_ROW(100, true), ANCHOR_ROW(101, false)], 0);
    vi.advanceTimersByTime(5000);
    // 先用 #AID 把游標帶回原篇，落地確認是原篇才按 X，照樣推下去。
    expect(h.sent[2]).toBe("#" + AID + "\r\f");
    h.settleList([OTHER_ROW(100), ANCHOR_ROW(101, true)], 1);
    expect(h.sent[3]).toBe("X");
    expect(h.session.active).toBe(true);
  });

  test("倒數期間會把剩餘秒數報給遮罩", () => {
    const h = harness();
    const seen = [];
    h.session.onChange = (p) => seen.push(p);
    h.session.start({ text: "內容", type: "push" });
    h.settle(vmsg("冷靜一下吧！ (限制 0 分 5 秒)"));
    h.settle(ARTICLE_FOOTER);
    const cooldowns = seen.filter((p) => p && p.phase === "cooldown");
    expect(cooldowns.length).toBeGreaterThan(0);
    expect(cooldowns[cooldowns.length - 1].waitSec).toBe(5);
    expect(cooldowns[0].message).toBe("冷靜一下吧！ (限制 0 分 5 秒)");
  });
});

describe("致命錯誤", () => {
  test("中止、釋放 active，剩餘內容進剪貼簿", () => {
    const h = harness();
    h.session.start({ text: "第一段\n第二段", type: "push" });
    h.settle(vmsg("本文已刪除"));
    expect(h.session.active).toBe(false);
    // PTT 的原文照錄，而且標明是 PTT 說的（不是我們判斷的）。
    expect(h.results[0]).toMatchObject({
      source: "ptt",
      message: "本文已刪除",
      sent: 0,
      rest: "第一段\n第二段",
    });
    // 剩餘內容**不會**自動蓋掉使用者的剪貼簿。
    expect(h.copied).toEqual([]);
  });

  // upstream db2e6d86：禁推板上的板主按 X 改問「要以管理身份強制推文嗎？ [y/N]」（會寫 modlog）。
  test("REGRESSION 送到一半遇到強制推文詢問 ⇒ 不答 y、Ctrl-C 收掉、剩下的留在錯誤框", () => {
    const h = harness();
    h.session.start({ text: "第一段\n第二段", type: "push" });
    runOne(h);
    const before = h.sent.length;
    h.settle("此板目前禁推，要以管理身份強制推文嗎？ [y/N]: ");
    expect(h.sent.slice(before)).toEqual(["\x03"]);
    h.settle(ARTICLE_FOOTER);
    expect(h.sent).not.toContain("y");
    expect(h.session.active).toBe(false);
    expect(h.results[0]).toMatchObject({ source: "ptt", sent: 1, rest: "第二段" });
    expect(h.results[0].message).toMatch(/禁推/);
  });

  test("已送出的那幾則不會被算進剩餘內容", () => {
    const h = harness();
    h.session.start({ text: "第一段\n第二段", type: "push" });
    runOne(h);
    h.settle(vmsg("抱歉, 禁止推薦"));
    expect(h.results[0]).toMatchObject({ source: "ptt", sent: 1, rest: "第二段" });
    expect(h.copied).toEqual([]);
  });

  // upstream 254a21b content_alert（畫面取自 ptt_src_screens/push_content_denied）：確定之後整頁
  // 「內容檢查 未送出」＋pressanykey。舊碼把「離開確認列」當成這則已送出 ⇒ 則數多算一則、
  // 剩餘內容少了被擋的那段，接著第 2 則的 X 被 pressanykey 吃掉。
  test("REGRESSION 確定之後被內容檢查擋下 ⇒ 這則不算送出、不再按 X，被擋的那段留在剩餘內容", () => {
    const h = harness();
    h.session.start({ text: "第一段\n第二段", type: "push" });
    h.settle(TYPE_MENU);
    h.settle(PROMPT);
    h.settle(CONFIRM);
    const before = h.sent.length;
    h.settle(" ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄ 請按任意鍵繼續 ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄", {
      rows: { 0: "  內容檢查    未送出", 2: "  疑似廣告內容" },
    });
    expect(h.sent).toHaveLength(before);
    expect(h.session.active).toBe(false);
    expect(h.results[0]).toMatchObject({
      source: "ptt",
      message: "內容檢查未送出：疑似廣告內容",
      sent: 0,
      rest: "第一段\n第二段",
    });
  });

  test("認不得的畫面也停手（不繼續盲送鍵）", () => {
    const h = harness();
    h.session.start({ text: "內容", type: "push" });
    h.settle(TYPE_MENU);
    h.settle(PROMPT);
    h.settle(CONFIRM);
    const before = h.sent.length;
    // 存檔階段 server 回了資料庫錯誤。
    h.settle(vmsg("錯誤: 資料庫連線異常，無法寫入。請稍候再試。"));
    expect(h.session.active).toBe(false);
    expect(h.sent).toHaveLength(before);
  });
});

describe("取消", () => {
  test("輸入列上取消 → 送 Ctrl-C（清空 + abort，什麼都不寫）", () => {
    const h = harness();
    h.session.start({ text: "第一段\n第二段", type: "push" });
    h.settle(TYPE_MENU);
    h.settle(PROMPT);
    const before = h.sent.length;
    h.session.cancel(); // 內容+Enter 還在路上 ⇒ 先等它的回應
    expect(h.sent).toHaveLength(before);
    h.settle(CONFIRM);
    expect(h.sent.slice(before)).toEqual(["\x03"]);

    h.settle(ARTICLE_FOOTER);
    expect(h.session.active).toBe(false);
    expect(h.results[0]).toMatchObject({
      phase: "cancelled",
      source: "client",
      rest: "第一段\n第二段",
    });
    expect(h.copied).toEqual([]);
  });

  test("冷卻橫幅上取消 → 送任意鍵消橫幅", () => {
    const h = harness();
    h.session.start({ text: "內容", type: "push" });
    h.settle(vmsg("本板禁止快速連續推文，請再等 3 秒"));
    h.settle(vmsg("本板禁止快速連續推文，請再等 3 秒")); // 橫幅還在
    h.session.cancel();
    expect(h.sent[h.sent.length - 1]).toBe(" ");
  });

  test("已經回到文章時取消不多送鍵", () => {
    const h = harness();
    h.session.start({ text: "內容", type: "push" });
    h.settle(vmsg("本板禁止快速連續推文，請再等 3 秒"));
    h.settle(ARTICLE_FOOTER);
    const before = h.sent.length;
    h.session.cancel();
    expect(h.sent).toHaveLength(before);
    expect(h.session.active).toBe(false);
  });
});

// 取消那一刻還有鍵在路上：手上的畫面是舊的，拿它選收尾鍵會送錯（q⏎ 落在列表＝離開看板再開別的板），
// 已經寫進去的那一則也會被算成沒送出。先等在途指令的回應、記好帳，才決定收尾鍵。
describe("REGRESSION 取消時還有鍵在路上", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const toAreaConfirm = (h, text) => {
    h.session.start({ text, type: "push" });
    h.settle(MODERN_INPUT, modernInputRows());
    h.settle(" 留言 ", modernAreaRows());
    h.settle(MODERN_AREA_CONFIRM);
    expect(h.sent[h.sent.length - 1]).toBe("y\r");
  };

  test("文字區的 y 在路上 ⇒ 不送 q；寫進去了、沒有剩 ⇒ 算整段送完", () => {
    const h = harness();
    let sentAll = 0;
    h.session.onSent = () => sentAll++;
    toAreaConfirm(h, "第一行\n第二行");
    const before = h.sent.length;
    h.session.cancel();
    expect(h.sent).toHaveLength(before);
    h.settle(ARTICLE_FOOTER);
    expect(h.sent).toHaveLength(before);
    expect(h.session.active).toBe(false);
    expect(h.results).toEqual([]);
    expect(sentAll).toBe(1);
  });

  test("確定[y/N] 的 y 在路上、後面還有 ⇒ 這則算送出、剩下的不送，不送收尾鍵（只有回文章的 ⏎）", () => {
    const h = harness();
    h.session.start({ text: "第一段\n第二段", type: "push" });
    h.settle(TYPE_MENU);
    h.settle(PROMPT);
    h.settle(CONFIRM);
    const before = h.sent.length;
    h.session.cancel();
    h.settle(CONFIRM); // 半途的一幀不算回應
    expect(h.sent).toHaveLength(before);
    h.settleList([ANCHOR_ROW(10, true)], 0);
    expect(h.sent.slice(before)).toEqual(["\r"]);
    h.settle(ARTICLE_FOOTER);
    expect(h.session.active).toBe(false);
    expect(h.results).toHaveLength(1);
    expect(h.results[0]).toMatchObject({ phase: "cancelled", sent: 1, rest: "第二段" });
  });

  test("X 在路上 ⇒ 之後出現的類型選單要收掉（不留給使用者下一個鍵）", () => {
    const h = harness();
    h.session.start({ text: "內容", type: "push" });
    h.session.cancel();
    expect(h.sent).toEqual(["X"]);
    expect(h.session.active).toBe(true);
    h.settle(TYPE_MENU);
    expect(h.sent).toEqual(["X", "\x03"]);
    h.settle(PROMPT);
    expect(h.sent).toEqual(["X", "\x03", "\x03"]);
    h.settle(ARTICLE_FOOTER);
    expect(h.session.active).toBe(false);
    expect(h.results[0]).toMatchObject({ phase: "cancelled", sent: 0, rest: "內容" });
  });

  test("X 一直沒回應 ⇒ 逾時收工，畫面認不出就不送任何鍵", () => {
    const h = harness();
    h.session.start({ text: "內容", type: "push" });
    h.session.cancel();
    vi.advanceTimersByTime(20000);
    expect(h.sent).toEqual(["X"]);
    expect(h.session.active).toBe(false);
    expect(h.results[0]).toMatchObject({ phase: "cancelled", rest: "內容" });
  });

  test("y 一直沒回應 ⇒ 不拿舊的確認列送鍵，回報失敗、不清草稿", () => {
    const h = harness();
    let sentAll = 0;
    h.session.onSent = () => sentAll++;
    toAreaConfirm(h, "第一行\n第二行");
    const before = h.sent.length;
    h.session.cancel();
    vi.advanceTimersByTime(20000);
    expect(h.sent).toHaveLength(before);
    expect(h.session.active).toBe(false);
    expect(h.results[0]).toMatchObject({ phase: "sending", rest: "第一行\n第二行" });
    expect(sentAll).toBe(0);
  });

  test("等回應的期間遮罩馬上變成收尾中；queue 被別人 flush 也放得掉", () => {
    const h = harness();
    const seen = [];
    h.session.onChange = (p) => seen.push(p);
    h.session.start({ text: "內容", type: "push" });
    h.session.cancel();
    expect(seen[seen.length - 1]).toMatchObject({ phase: "cancelling" });
    h.queue.flush();
    expect(h.session.active).toBe(false);
    expect(seen[seen.length - 1]).toBeNull();
    expect(h.sent).toEqual(["X"]);
  });

  test("冷卻橫幅的空白鍵在路上 ⇒ 橫幅消掉後收工，不倒數、不再按 X", () => {
    const h = harness();
    h.session.start({ text: "內容", type: "push" });
    h.settle(vmsg("本板禁止快速連續推文，請再等 3 秒"));
    h.session.cancel();
    h.settle(ARTICLE_FOOTER);
    vi.advanceTimersByTime(20000);
    expect(h.sent).toEqual(["X", " "]);
    expect(h.session.active).toBe(false);
  });
});

// 送到一半使用者自己按取消：comment() 每一條出口回到 read_post 都是 FULLUPDATE ⇒ 人停在文章列表、
// 游標行號不動。認得出還在原篇才替他按一個 ⏎ 回文章並還原閱讀位置；任何一項認不出就停在原地。
describe("取消之後自動回到原來那篇", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const LIST = [OTHER_ROW(1233), ANCHOR_ROW(1234, true), OTHER_ROW(1235)];

  // 讀到第 7 列時送出，停在「內容＋Enter 在路上」。o 是 harness 的 opts（測試中途可以改 o.live）。
  const sending = (o) => {
    const h = harness(o);
    h.ends = [];
    h.core.debugRecorder = {
      log: (name, info) => {
        if (name === "readingRecord.end") h.ends.push([info.feature, info.outcome]);
      },
    };
    h.session._view.mainDisplay = { scrollTop: 140 };
    h.session._view.chh = 20;
    h.session.start({ text: "第一段\n第二段", type: "push" });
    h.settle(TYPE_MENU);
    h.settle(PROMPT);
    return h;
  };
  // 取消 → 等到確認列 → Ctrl-C。回傳之後新送出的鍵。
  const cancelAtConfirm = (h) => {
    h.session.cancel();
    h.settle(CONFIRM);
    expect(h.sent[h.sent.length - 1]).toBe("\x03");
    const n = h.sent.length;
    return () => h.sent.slice(n);
  };
  // 停在原地：沒有再送鍵、報取消、不還原、書籤有交回（而且只交回一次）。
  const expectStayed = (h, after) => {
    expect(after()).toEqual([]);
    expect(h.session.active).toBe(false);
    expect(h.results).toHaveLength(1);
    expect(h.results[0]).toMatchObject({ phase: "cancelled", message: "長推文已取消" });
    expect(h.restored).toEqual([]);
    expect(h.ends).toEqual([["long-push", "fail"]]);
    vi.advanceTimersByTime(300000);
    expect(after()).toEqual([]);
  };

  test("收尾完停在列表、游標在原篇 ⇒ 只送一個 ⏎，回到文章還原原列，最後才報取消", () => {
    const h = sending();
    const after = cancelAtConfirm(h);
    h.settleList(LIST, 1);
    expect(after()).toEqual(["\r"]);
    expect(h.session.active).toBe(true); // 回文章途中使用者的鍵照擋
    expect(h.results).toEqual([]);
    h.settle(ARTICLE_FOOTER);
    expect(after()).toEqual(["\r"]);
    expect(h.session.active).toBe(false);
    expect(h.restored).toEqual([7]);
    expect(h.toBottom).toBe(0);
    expect(h.results).toHaveLength(1);
    expect(h.results[0]).toMatchObject({ phase: "cancelled", sent: 0, rest: "第一段\n第二段" });
    expect(h.ends).toEqual([["long-push", "cancel"]]);
  });

  test("y 在路上時取消、後面還有 ⇒ 等寫完記帳，再回文章原列（不是文末）", () => {
    const h = sending();
    h.settle(CONFIRM);
    const n = h.sent.length;
    h.session.cancel();
    h.settleList(LIST, 1);
    expect(h.sent.slice(n)).toEqual(["\r"]);
    h.settle(ARTICLE_FOOTER);
    expect(h.restored).toEqual([7]);
    expect(h.toBottom).toBe(0);
    expect(h.results[0]).toMatchObject({ phase: "cancelled", sent: 1, rest: "第二段" });
  });

  test("探路 → 送出 → 取消（平常走的路）⇒ 還原到探路前採的那一列", () => {
    const h = harness();
    h.session._view.mainDisplay = { scrollTop: 140 };
    h.session._view.chh = 20;
    h.session.startPreflight({});
    h.settle(TYPE_MENU);
    h.settle(PROMPT);
    h.settleList(LIST, 1);
    h.settle(ARTICLE_FOOTER);
    h.session._view.mainDisplay.scrollTop = 0; // 進過原生鏡像，捲動已歸零
    h.restored.length = 0;
    h.session.start({ text: "內容", type: "push" });
    h.session.cancel();
    h.settle(TYPE_MENU);
    h.settle(PROMPT);
    h.settleList(LIST, 1);
    expect(h.sent.slice(-4)).toEqual(["X", "\x03", "\x03", "\r"]);
    h.settle(ARTICLE_FOOTER);
    expect(h.restored).toEqual([7]);
    expect(h.session.busy).toBe(false);
  });

  test("冷卻倒數中取消（停在列表原篇）⇒ 回文章，不再按 X", () => {
    const h = harness();
    h.session.start({ text: "內容", type: "push" });
    h.settle(vmsg("本板禁止快速連續推文，請再等 30 秒"));
    h.settleList(LIST, 1);
    h.session.cancel();
    expect(h.sent).toEqual(["X", " ", "\r"]);
    h.settle(ARTICLE_FOOTER);
    vi.advanceTimersByTime(300000);
    expect(h.sent).toEqual(["X", " ", "\r"]);
    expect(h.results[0]).toMatchObject({ phase: "cancelled", rest: "內容" });
  });

  test("新留言系統：多行文字區放棄後停在列表 ⇒ 一樣回文章", () => {
    const h = harness();
    h.session.start({ text: "第一行\n第二行", type: "push" });
    h.settle(MODERN_INPUT, modernInputRows());
    h.session.cancel();
    h.settle(" 留言 ", modernAreaRows());
    h.settle(MODERN_GIVE_UP);
    h.settleList(LIST, 1);
    expect(h.sent).toEqual(["X", "\t", "\x03", "y\r", "\r"]);
    h.settle(ARTICLE_FOOTER);
    expect(h.session.active).toBe(false);
  });

  test("重開時 PTT 問要不要進實況 ⇒ 答 n 一次，照常回到文章", () => {
    const h = sending();
    const after = cancelAtConfirm(h);
    h.settleList(LIST, 1);
    h.settle(LIVE_REPEAT_PROMPT, { kind: "other" });
    expect(after()).toEqual(["\r", "n\r"]);
    h.settle(ARTICLE_FOOTER);
    expect(after()).toEqual(["\r", "n\r"]);
    expect(h.restored).toEqual([7]);
    expect(h.session.active).toBe(false);
  });

  test("⏎ 之後一直回不到文章 ⇒ 照取消收工，不還原、不再送鍵", () => {
    const h = sending();
    const after = cancelAtConfirm(h);
    h.settleList(LIST, 1);
    vi.advanceTimersByTime(300000);
    expect(after()).toEqual(["\r"]);
    expect(h.session.active).toBe(false);
    expect(h.results[0]).toMatchObject({ phase: "cancelled", rest: "第一段\n第二段" });
    expect(h.restored).toEqual([]);
    expect(h.ends).toEqual([["long-push", "fail"]]);
  });

  test("⏎ 在路上時斷線 ⇒ 放掉、不還原、重連後不送鍵", () => {
    const h = sending();
    const after = cancelAtConfirm(h);
    h.settleList(LIST, 1);
    h.session.onDisconnect();
    expect(h.session.active).toBe(false);
    expect(h.results).toHaveLength(1);
    expect(h.restored).toEqual([]);
    h.settle(ARTICLE_FOOTER);
    vi.advanceTimersByTime(300000);
    expect(after()).toEqual(["\r"]);
  });

  describe("認不出就不送鍵、停在原地", () => {
    test.each([
      ["游標那列作者不同", [ANCHOR_ROW(1233), OTHER_ROW(1234, true)], 1],
      ["作者相同、標題不同", [listRow(1234, ANCHOR_AUTHOR, "[閒聊] 另一篇", true)], 0],
      ["標題相同、作者不同", [listRow(1234, "someoneElse", ANCHOR_TITLE, true)], 0],
      ["游標那列讀不出身分", [ANCHOR_ROW(1233), ""], 1],
      ["同一頁有兩列同身分", [ANCHOR_ROW(1233), ANCHOR_ROW(1234, true)], 1],
    ])("%s", (name, rows, cursor) => {
      const h = sending();
      const after = cancelAtConfirm(h);
      h.settleList(rows, cursor);
      expectStayed(h, after);
    });

    test("畫面沒被認成乾淨列表（就算游標那列看起來是原篇）", () => {
      const h = sending();
      const after = cancelAtConfirm(h);
      h.settleList(LIST, 1, { kind: "transient" });
      expectStayed(h, after);
    });

    test("PTT 正在等輸入", () => {
      const h = sending();
      const after = cancelAtConfirm(h);
      h.setPrompt(true);
      h.settleList(LIST, 1);
      expectStayed(h, after);
    });

    test("實況畫面", () => {
      const o = {};
      const h = sending(o);
      const after = cancelAtConfirm(h);
      o.live = true;
      h.settleList(LIST, 1);
      expectStayed(h, after);
    });

    test("線路使用權在別人手上", () => {
      const h = sending();
      const after = cancelAtConfirm(h);
      acquireWire(h.core, "searchInFlight", "搜尋中", 0);
      h.settleList(LIST, 1);
      expectStayed(h, after);
    });

    test("別的 session 佔著線路", () => {
      const h = sending();
      const after = cancelAtConfirm(h);
      holdWireWhile(h.core, "logout", () => "登出中");
      h.settleList(LIST, 1);
      expectStayed(h, after);
    });

    test("別人的命令排在佇列裡", () => {
      const h = sending();
      const after = cancelAtConfirm(h);
      h.queue.enqueue({ kind: "other", keys: "O", probe: false, expect: () => false });
      h.settleList(LIST, 1);
      expect(after()).toEqual(["O"]);
      expect(h.session.active).toBe(false);
    });

    test("收尾途中斷線", () => {
      const h = sending();
      const after = cancelAtConfirm(h);
      h.session.onDisconnect();
      h.settleList(LIST, 1);
      expectStayed(h, after);
    });

    test("收尾鍵沒有回應", () => {
      const h = sending();
      const after = cancelAtConfirm(h);
      vi.advanceTimersByTime(20000);
      h.settleList(LIST, 1);
      expectStayed(h, after);
    });

    // 第 2 則的 X 沒回應：畫面還是舊的列表，看起來一切正常；但遲到的 X 會打開類型選單，那時 ⏎＝選「推」。
    test("取消時在路上的那一步逾時 ⇒ 列表畫面不可信", () => {
      const h = sending();
      h.settle(CONFIRM);
      h.settleList(LIST, 1);
      expect(h.sent[h.sent.length - 1]).toBe("X");
      const n = h.sent.length;
      h.session.cancel();
      vi.advanceTimersByTime(20000);
      expectStayed(h, () => h.sent.slice(n));
    });

    test("冷卻倒數期間畫面變了", () => {
      const h = sending();
      h.settle(CONFIRM);
      h.settleList(LIST, 1);
      h.settle(vmsg("本板禁止快速連續推文，請再等 30 秒"));
      h.settleList(LIST, 1);
      h.paintListMenu([OTHER_ROW(1233, true)], LIST_FOOTER);
      const n = h.sent.length;
      h.session.cancel();
      expectStayed(h, () => h.sent.slice(n));
    });

    test("已經在文章裡", () => {
      const h = sending();
      const after = cancelAtConfirm(h);
      h.settle(ARTICLE_FOOTER);
      expectStayed(h, after);
    });
  });

  test("失敗（被 PTT 擋下）⇒ 不回文章、不還原，書籤照樣交回", () => {
    const h = sending();
    const n = h.sent.length;
    h.settle(vmsg("無法寫入"));
    h.settleList(LIST, 1);
    vi.advanceTimersByTime(300000);
    expect(h.sent.slice(n)).toEqual([]);
    expect(h.results[0]).toMatchObject({ phase: "sending", source: "ptt" });
    expect(h.restored).toEqual([]);
    expect(h.ends).toEqual([["long-push", "fail"]]);
  });

  test("最後一則的 y 在路上時取消 ⇒ 沒東西可取消，照送完收工落在文末", () => {
    const h = harness();
    h.session.start({ text: "內容", type: "push" });
    h.settle(TYPE_MENU);
    h.settle(PROMPT);
    h.settle(CONFIRM);
    h.session.cancel();
    h.settleList(LIST, 1);
    expect(h.sent[h.sent.length - 1]).toBe("\r");
    h.settle(ARTICLE_FOOTER);
    expect(h.toBottom).toBe(1);
    expect(h.restored).toEqual([]);
    expect(h.results).toEqual([]);
  });
});

// 斷線（App.onClose）。冷卻倒數與「輸入框開著」這兩段 queue 是空的，只靠 onFlushed 收不到：
// 倒數完會在重連後的登入畫面按 X（混進帳號欄），active 也一直擋著鍵盤。
describe("REGRESSION 斷線（onDisconnect）", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  // 重連後的登入畫面：任何殘留的步驟／計時器都不可以再送鍵。
  const reconnect = (h) => {
    h.settle("請輸入代號，或以 guest 參觀，或以 new 註冊: ", { kind: "other" });
    vi.advanceTimersByTime(300000);
    h.settle("請輸入代號，或以 guest 參觀，或以 new 註冊: ", { kind: "other" });
  };

  test("冷卻倒數中 ⇒ 停計時器、放掉 active、內容交回；重連後不送 X", () => {
    const h = harness();
    let sentAll = 0;
    h.session.onSent = () => sentAll++;
    h.session.start({ text: "第一段\n第二段", type: "push" });
    h.settle(vmsg("本板禁止快速連續推文，請再等 240 秒"));
    h.settle(ARTICLE_FOOTER);
    h.session.onDisconnect();
    expect(h.session.active).toBe(false);
    expect(h.session.busy).toBe(false);
    expect(h.results).toHaveLength(1);
    expect(h.results[0]).toMatchObject({ source: "client", message: "連線已中斷", sent: 0, rest: "第一段\n第二段" });
    expect(sentAll).toBe(0);
    reconnect(h);
    expect(h.sent).toEqual(["X", " "]);
    expect(h.results).toHaveLength(1);
  });

  test("鍵在路上 ⇒ 新連線的畫面不會被當成那一步的回應", () => {
    const h = harness();
    h.session.start({ text: "內容", type: "push" });
    h.session.onDisconnect();
    expect(h.session.active).toBe(false);
    expect(h.results[0]).toMatchObject({ message: "連線已中斷", rest: "內容" });
    h.settle(TYPE_MENU);
    reconnect(h);
    expect(h.sent).toEqual(["X"]);
  });

  test("確定的 y 在路上 ⇒ 說明不確定有沒有送出", () => {
    const h = harness();
    h.session.start({ text: "內容", type: "push" });
    h.settle(TYPE_MENU);
    h.settle(PROMPT);
    h.settle(CONFIRM);
    h.session.onDisconnect();
    expect(h.results[0]).toMatchObject({ phase: "sending", rest: "內容" });
    expect(h.results[0].message).toMatch(/連線已中斷.*不確定有沒有送出/);
  });

  test("取消收尾中 ⇒ 一樣放掉", () => {
    const h = harness();
    h.session.start({ text: "內容", type: "push" });
    h.session.cancel();
    h.settle(TYPE_MENU);
    h.session.onDisconnect();
    expect(h.session.active).toBe(false);
    reconnect(h);
    expect(h.sent).toEqual(["X", "\x03"]);
  });

  test("輸入框開著時斷線、重連後才按送出 ⇒ 不送鍵，內容交回", () => {
    const h = harness();
    h.session.startPreflight({});
    h.settle(TYPE_MENU);
    h.settle(PROMPT);
    h.settleList([ANCHOR_ROW(10, true)], 0);
    h.settle(ARTICLE_FOOTER);
    expect(h.session.busy).toBe(true);
    const before = h.sent.length;
    h.session.onDisconnect();
    expect(h.session.busy).toBe(false);
    expect(h.results).toEqual([]);
    expect(h.session.start({ text: "內容", type: "push" })).toBe(false);
    expect(h.sent).toHaveLength(before);
    expect(h.results[0]).toMatchObject({ message: "連線已中斷", sent: 0, rest: "內容" });
    // 重新按 X 探路 ⇒ 恢復正常。
    expect(h.session.startPreflight({})).toBe(true);
    expect(h.sent).toHaveLength(before + 1);
  });

  test("沒在推文時斷線 ⇒ 什麼都不報", () => {
    const h = harness();
    h.session.onDisconnect();
    expect(h.results).toEqual([]);
    expect(h.session.start({ text: "內容", type: "push" })).toBe(true);
  });
});

// 文章正被別人編輯／推文：y 之後 PTT 每秒在底列畫一次等待列（post.c#comment_wait），最多 5 次，
// 結果可能是寫進去了，也可能是「無法寫入」。等待列不是結果。
describe("REGRESSION 送出後 PTT 在等檔案鎖", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const WAIT = (n) => "==> 檔案正被它人編輯中，等待完成: " + n;
  const toWait = (h, text) => {
    h.session.start({ text, type: "push" });
    h.settle(TYPE_MENU);
    h.settle(PROMPT);
    h.settle(CONFIRM);
    for (let n = 5; n > 0; --n) {
      h.settle(WAIT(n));
      vi.advanceTimersByTime(1000);
    }
  };

  test("等待期間不算送出、不按下一個 X；寫進去之後才繼續", () => {
    const h = harness();
    toWait(h, "第一段\n第二段");
    const before = h.sent.length;
    expect(h.sent[before - 1]).toBe("y\r");
    expect(h.session._sent).toBe(0);
    h.settle(ARTICLE_FOOTER);
    expect(h.sent.slice(before)).toEqual(["X"]);
    expect(h.session._sent).toBe(1);
  });

  test("等完寫不進去 ⇒ 回報 PTT 原文，一則都不算送出、草稿不清", () => {
    const h = harness();
    let sentAll = 0;
    h.session.onSent = () => sentAll++;
    toWait(h, "內容");
    expect(sentAll).toBe(0);
    h.settle(vmsg("錯誤: 檔案正被它人編輯中，無法寫入。"));
    expect(h.session.active).toBe(false);
    expect(h.results[0]).toMatchObject({
      source: "ptt",
      message: "錯誤: 檔案正被它人編輯中，無法寫入。",
      sent: 0,
      rest: "內容",
    });
    expect(sentAll).toBe(0);
  });

  test("一直等不到結果 ⇒ 逾時報「不確定有沒有送出」，不送任何鍵、草稿不清", () => {
    const h = harness();
    let sentAll = 0;
    h.session.onSent = () => sentAll++;
    toWait(h, "第一段\n第二段");
    const before = h.sent.length;
    vi.advanceTimersByTime(20000);
    expect(h.sent).toHaveLength(before);
    expect(h.session.active).toBe(false);
    expect(h.results[0]).toMatchObject({ source: "client", sent: 0, rest: "第一段\n第二段" });
    expect(h.results[0].message).toMatch(/不確定有沒有送出/);
    expect(sentAll).toBe(0);
  });

  test("等待中取消 ⇒ 不送鍵，等到結果再收工", () => {
    const h = harness();
    toWait(h, "第一段\n第二段");
    const before = h.sent.length;
    h.session.cancel();
    h.settle(WAIT(1));
    expect(h.session.active).toBe(true);
    h.settleList([ANCHOR_ROW(10, true)], 0);
    expect(h.sent.slice(before)).toEqual(["\r"]); // 只有回文章的 ⏎
    h.settle(ARTICLE_FOOTER);
    expect(h.results[0]).toMatchObject({ phase: "cancelled", sent: 1, rest: "第二段" });
  });
});

// 探路遇到冷卻時讀不到「禁噓」，輸入框照樣選得到噓。真的送出時選單沒有 2.，照送 2 的話舊系統記成 →、
// 新系統的傳統推文模式一律 +1（bbs.c#comment 的 legacy_vote）＝噓變成推。
describe("REGRESSION 選了噓、這塊板的類型選單沒有 2.", () => {
  test.each([
    ["舊系統", TYPE_MENU],
    ["新留言系統的傳統推文模式", LEGACY_RATING_MENU],
  ])("%s ⇒ 不送類型鍵也不改型別，收掉選單、報禁噓、內容交回", (_n, menu) => {
    const h = harness();
    h.session.start({ text: "內容", type: "boo" });
    h.settle(menu.replace("2.給它噓聲 ", ""));
    expect(h.sent).toEqual(["X", "\x03"]);
    h.settle(ARTICLE_FOOTER);
    expect(h.sent).toEqual(["X", "\x03"]);
    expect(h.session.active).toBe(false);
    expect(h.results[0]).toMatchObject({ phase: "sending", source: "client", message: "本板禁止噓文", sent: 0, rest: "內容" });
  });

  test("同一個選單，推／→ 不受影響", () => {
    for (const [type, key] of [["push", "1"], ["arrow", "3"]]) {
      const h = harness();
      h.session.start({ text: "內容", type });
      h.settle(TYPE_MENU.replace("2.給它噓聲 ", ""));
      expect(h.sent).toEqual(["X", key]);
    }
  });
});

describe("queue 被別人 flush 掉", () => {
  // command_queue.js:114-119：持有輸入阻擋旗標的人一定要實作 onFlushed，否則
  // active 卡在 true = 整頁再也收不到鍵盤。
  test("釋放 active 並把剩餘內容交出去", () => {
    const h = harness();
    h.session.start({ text: "第一段", type: "push" });
    h.queue.flush();
    expect(h.session.active).toBe(false);
    expect(h.results[0]).toMatchObject({ source: "client", rest: "第一段" });
    expect(h.copied).toEqual([]);
  });
});

describe("送完之後的落地", () => {
  // recommend() 一律 return FULLUPDATE ⇒ 上游會把人丟回文章列表。使用者是從文章
  // 裡按的，就用一個 Enter 把他送回去（游標仍停原篇）。
  test("落在列表且起點是文章 → 補一個 Enter 回文章", () => {
    const h = harness();
    h.session.start({ text: "內容", type: "push" });
    h.settle(TYPE_MENU);
    h.settle(PROMPT);
    h.settle(CONFIRM);
    // 游標還停在原篇 ⇒ 直接 Enter 開回去，不多送任何定位鍵。
    h.settleList([OTHER_ROW(1233), ANCHOR_ROW(1234, true)], 1);
    expect(h.sent[h.sent.length - 1]).toBe("\r");
    h.settle(ARTICLE_FOOTER);
    expect(h.session.active).toBe(false);
  });

  test("落在文章 → 不多送任何鍵", () => {
    const h = harness();
    h.session.start({ text: "內容", type: "push" });
    runOne(h);
    expect(h.sent).toHaveLength(4);
  });

  // more.c#live_check_repeat：同一篇連開 10 次後，第 11 次開文前在列表殘影的底列 vans
  // 「要直接進入實況模式看新推文嗎？ [Y/n]: 」。長推文每段都要重開文章（探路一次、收工一次），
  // 推幾段就撞上它。那個 ⏎ 是我們替使用者按的、目的是「回到文章」⇒ 答 n 繼續開文；
  // 以前停在提示上等到逾時，畫面留著問題、使用者以為是長推文壞了。
  test.each([
    ["看新推文嗎", LIVE_REPEAT_PROMPT],
    ["看新留言嗎（新留言系統）", LIVE_REPEAT_PROMPT_MODERN],
  ])("重開文章時 PTT 問要不要進實況（%s）→ 答 n、照常回到文章", (_n, prompt) => {
    const h = harness();
    h.session.start({ text: "內容", type: "push" });
    h.settle(TYPE_MENU);
    h.settle(PROMPT);
    h.settle(CONFIRM);
    h.settleList([OTHER_ROW(1233), ANCHOR_ROW(1234, true)], 1);
    expect(h.sent[h.sent.length - 1]).toBe("\r");
    h.settle(prompt, { kind: "other" });
    // vans 讀的是 vgets(buf, 3)：要帶 ⏎ 才送出；不是 n 就會進實況。
    expect(h.sent[h.sent.length - 1]).toBe("n\r");
    expect(h.session.active).toBe(true);
    h.settle(ARTICLE_FOOTER);
    expect(h.session.active).toBe(false);
    expect(h.results).toEqual([]);
    expect(h.toBottom).toBe(1);
    // 只答一次：之後沒有多送任何鍵。
    expect(h.sent.filter((s) => s === "n\r")).toHaveLength(1);
  });
});

describe("長度上限的畫面校正", () => {
  // 輸入框階段是用預估值切的；真正送出前用 prompt 裡的帳號＋畫面上的推文列
  // （有沒有 IP 欄）重算，剩下的內容依新上限重切——絕不可以超過 vgetstring 的上限。
  test("IP 記錄板上過長的段落會被再切一次", () => {
    const h = harness();
    const long = "測".repeat(30); // 60 bytes
    h.session.start({ text: long, type: "push", maxBytes: 60 });
    h.settle(TYPE_MENU);
    h.settle(PROMPT, {
      rows: { 5: "推 someone: 前人的推文 1.2.3.4 08/26 12:00" },
    });
    // maxBytes = 46 - len("testuser") - 1 = 37 ⇒ 段末全形再讓 1 byte ⇒ 36 bytes。
    expect(h.sent[2]).toBe(u2b("測".repeat(18)) + "\r");
  });

  test("非 IP 板則用得到完整長度", () => {
    const h = harness();
    const long = "測".repeat(40); // 80 bytes
    h.session.start({ text: long, type: "push", maxBytes: 33 });
    h.settle(TYPE_MENU);
    h.settle(PROMPT, {
      rows: { 5: "推 someone: 前人的推文 08/26 12:00" },
    });
    // maxBytes = 61 - 8 - 1 = 52；26 個字剛好 52 bytes 會貼到上限，段末又是全形
    // ⇒ 讓出 1 byte 只送 25 個字（50 bytes）。
    expect(h.sent[2]).toBe(u2b("測".repeat(25)) + "\r");
  });

  test("遮罩看到的總則數會跟著校正後的長度更新", () => {
    const h = harness();
    const seen = [];
    h.session.onChange = (p) => seen.push(p);
    h.session.start({ text: "測".repeat(40), type: "push", maxBytes: 33 });
    expect(seen[0].total).toBe(3); // 33 bytes/則的預估
    h.settle(TYPE_MENU);
    h.settle(PROMPT, { rows: { 5: "推 someone: 前人的推文 08/26 12:00" } });
    expect(seen[seen.length - 1].total).toBe(2); // 校正成 52 bytes/則
  });
  // 使用者回報：非 IP 板每則尾巴固定空 15 格。畫面上看不到任何推文列時（停在文章
  // 開頭、或推完落回列表）公式只能保守當 IP 板。輸入列本身的反白欄寬就是
  // maxlength（IP 板 36 格、非 IP 51 格），
  // 量得到就以它為準。
  test("量得到輸入欄寬 ⇒ 沒有推文列可看也用完整長度", () => {
    const h = harness();
    h.session.start({ text: "測".repeat(40), type: "push", maxBytes: 33 });
    h.settle(TYPE_MENU);
    h.settle(PROMPT, { fieldWidth: 53 }); // 61 - len("testuser")
    // maxBytes = 53 - 1 = 52 ⇒ 段末全形讓 1 byte ⇒ 25 個字。
    expect(h.sent[2]).toBe(u2b("測".repeat(25)) + "\r");
  });

  test("欄寬優先於畫面上推文列的 IP 推論", () => {
    const h = harness();
    h.session.start({ text: "測".repeat(40), type: "push", maxBytes: 60 });
    h.settle(TYPE_MENU);
    h.settle(PROMPT, {
      fieldWidth: 20,
      rows: { 5: "推 someone: 前人的推文 08/26 12:00" },
    });
    // 公式會給 52，但欄只有 20 格 ⇒ 19 bytes ⇒ 全形 9 個字（18 bytes）。
    expect(h.sent[2]).toBe(u2b("測".repeat(9)) + "\r");
  });

  test("第 2 則起落回列表（沒有推文列）也不退回保守值", () => {
    const h = harness();
    h.session.start({ text: "測".repeat(60), type: "push", maxBytes: 33 });
    h.settle(TYPE_MENU);
    h.settle(PROMPT, { fieldWidth: 53 });
    h.settle(CONFIRM);
    h.settle(ARTICLE_FOOTER); // 推完落回文章（無推文列）
    h.settle(TYPE_MENU);
    h.settle(PROMPT); // 這一幀量不到欄寬 ⇒ 沿用上一則量到的
    expect(h.sent[h.sent.length - 1]).toBe(u2b("測".repeat(25)) + "\r");
  });
});

// ---------------------------------------------------------------------------
// 使用者實測的 bug：在熱門版推完第 1 則，列表一有增刪游標就飄掉，第 2 則**推到
// 別篇文章**。根因在 pttbbs：read_post 對 RET_DORECOMMEND 一律
// `recommend(...); return FULLUPDATE;`（bbs.c:2471-2473）⇒ 推完必定回列表，而
// 列表游標 crs_ln 只是 .DIR 行號、不綁文章身分（read.c:1198-1221 重讀 headers
// 時 crs_ln 原地不動）⇒ 同編號 ≠ 同一篇。
//
// 這一批 case 全部只問一件事：**那個會把內容推到別篇的 "X" 有沒有被送出去。**
describe("游標錨定", () => {
  // 一則推文的完整往返，最後停在指定的列表畫面上。
  const pushOneThenList = (h, rows, cursorRow) => {
    h.settle(TYPE_MENU);
    h.settle(PROMPT);
    h.settle(CONFIRM);
    h.settleList(rows, cursorRow);
  };

  test("游標飄到別篇時，不會把第 2 則推出去", () => {
    const h = harness({ localAid: null, qAid: null }); // 拿不到 AID ＝ 只能靠比對
    h.session.start({ text: "第一段\n第二段", type: "push" });
    h.settle("文章代碼(AID): 按任意鍵繼續"); // Q 回「本篇沒有 AID」
    h.settle(ARTICLE_FOOTER); // 空白關掉框 → 回到文章
    const beforeX = h.sent.length;
    expect(h.sent[h.sent.length - 1]).toBe("X");

    // 第 1 則送出 → 落回列表，游標底下已經換成別人剛貼的新文，而原篇也不在
    // 這一頁上（被擠掉了）⇒ 無從定位。
    pushOneThenList(h, [OTHER_ROW(1234), OTHER_ROW(1235, true)], 1);

    expect(h.sent.slice(beforeX)).not.toContain("X");
    expect(h.session.active).toBe(false);
    expect(h.results[0]).toMatchObject({ source: "client", rest: "第二段" });
    expect(h.results[0].message).toContain("文章位置已變動");
    expect(h.copied).toEqual([]);
  });

  test("有 AID → 先送 #<aid> 把游標釘回原篇，才送 X", () => {
    const h = harness();
    h.session.start({ text: "第一段\n第二段", type: "push" });
    pushOneThenList(h, [ANCHOR_ROW(1233), OTHER_ROW(1234, true)], 1);

    // fullRepaint: true ⇒ queue 會在 keys 後面附一個 \f。
    expect(h.sent[h.sent.length - 1]).toBe("#" + AID + "\r\f");

    // 落地：游標回到原篇 ⇒ 這時才輪到 X。
    h.settleList([ANCHOR_ROW(1233, true), OTHER_ROW(1234)], 0);
    expect(h.sent[h.sent.length - 1]).toBe("X");
  });

  // upstream 368f91f5：#AID 被 activity.svc 拒絕 ⇒「使用限制 未搜尋」整頁＋pressanykey。
  // 舊版當成還沒落地、等到逾時才報「找不到原本那篇文章（timeout）」。
  test("#<aid> 被 PTT 使用限制擋下 → 馬上停手、帶 PTT 的理由，不送 X", () => {
    const h = harness();
    h.session.start({ text: "第一段\n第二段", type: "push" });
    pushOneThenList(h, [ANCHOR_ROW(1233), OTHER_ROW(1234, true)], 1);
    expect(h.sent[h.sent.length - 1]).toBe("#" + AID + "\r\f");
    const before = h.sent.length;
    h.settle(" ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄ 請按任意鍵繼續 ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄   ", {
      kind: "transient",
      rows: { 0: "  使用限制    未搜尋", 2: "  placeholder reason from activity.svc" },
    });
    expect(h.sent.length).toBe(before);
    expect(h.session.active).toBe(false);
    expect(h.results[0]).toMatchObject({ source: "ptt", rest: "第二段" });
    expect(h.results[0].message).toContain("PTT 暫時限制搜尋");
    expect(h.results[0].message).toContain("placeholder reason");
  });

  // 置底文：#AID 的落地列印的是 ★ 而不是序號（bbs.c:843）⇒ cursorRowNum 為 null。
  // 舊判準把它讀成「找不到原本那篇文章」而中止送出，剩下的內容被丟回剪貼簿。
  // 判準已與 aid_navigation 共用（aidSearchLanded），這裡守住不再回歸。
  test("REGRESSION：#aid 落在置底 ★ 列 → 照樣送 X，不當成找不到", () => {
    const h = harness();
    h.session.start({ text: "第一段\n第二段", type: "push" });
    pushOneThenList(h, [PINNED_ANCHOR_ROW(false), OTHER_ROW(1234, true)], 1);
    expect(h.sent[h.sent.length - 1]).toBe("#" + AID + "\r\f");

    h.settleList([PINNED_ANCHOR_ROW(true), OTHER_ROW(1234)], 0);
    expect(h.sent[h.sent.length - 1]).toBe("X");
    expect(h.session.active).toBe(true);
  });

  // 同一人在同一串連發（原文＋自己的回文，或兩篇 Re:）：主題剝掉 Re: 之後相同 ⇒ 列表上
  // 同身分。游標飄到另一篇同身分的列上，舊版身分比對 'ok' 就直接送 X ⇒ 推到別篇。
  test("REGRESSION 游標落在同身分的另一篇（同頁兩列同身分）+ 有 AID → 先 #<aid>，才送 X", () => {
    const h = harness();
    h.session.start({ text: "第一段\n第二段", type: "push" });
    pushOneThenList(h, [ANCHOR_ROW(1233), ANCHOR_ROW(1234, true)], 1);
    expect(h.sent[h.sent.length - 1]).toBe("#" + AID + "\r\f");
    h.settleList([ANCHOR_ROW(1233, true), ANCHOR_ROW(1234)], 0);
    expect(h.sent[h.sent.length - 1]).toBe("X");
  });

  test("REGRESSION 同頁兩列同身分 + 沒有 AID → 停手，不送 X", () => {
    const h = harness({ localAid: null, qAid: null });
    h.session.start({ text: "第一段\n第二段", type: "push" });
    h.settle("文章代碼(AID): 按任意鍵繼續");
    h.settle(ARTICLE_FOOTER);
    const beforeList = h.sent.length;
    pushOneThenList(h, [ANCHOR_ROW(1233), ANCHOR_ROW(1234, true)], 1);
    expect(h.sent.slice(beforeList + 3)).not.toContain("X");
    expect(h.session.active).toBe(false);
    expect(h.results[0]).toMatchObject({ source: "client", rest: "第二段" });
  });

  test("沒有 AID 但原篇還在同一頁 → 用編號跳回去，才送 X", () => {
    const h = harness({ localAid: null, qAid: null });
    h.session.start({ text: "第一段\n第二段", type: "push" });
    h.settle("文章代碼(AID): 按任意鍵繼續");
    h.settle(ARTICLE_FOOTER);

    pushOneThenList(h, [ANCHOR_ROW(1233), OTHER_ROW(1234, true)], 1);
    expect(h.sent[h.sent.length - 1]).toBe("1233\r\f");

    h.settleList([ANCHOR_ROW(1233, true), OTHER_ROW(1234)], 0);
    expect(h.sent[h.sent.length - 1]).toBe("X");
  });

  test("編號跳落地後身分對不上 → 停手（編號沒有身分保證）", () => {
    const h = harness({ localAid: null, qAid: null });
    h.session.start({ text: "第一段\n第二段", type: "push" });
    h.settle("文章代碼(AID): 按任意鍵繼續");
    h.settle(ARTICLE_FOOTER);
    pushOneThenList(h, [ANCHOR_ROW(1233), OTHER_ROW(1234, true)], 1);
    const afterRelocate = h.sent.length;

    // 跳到 1233 了，但那一列在這一幀已經又換成別人的文章。
    h.settleList([OTHER_ROW(1233, true), OTHER_ROW(1234)], 0);
    expect(h.sent.slice(afterRelocate)).not.toContain("X");
    expect(h.session.active).toBe(false);
    expect(h.results[0]).toMatchObject({ source: "client", rest: "第二段" });
    expect(h.copied).toEqual([]);
  });

  // 轉錄文的內文標頭是**原文**作者，列表上印的是轉錄者 ⇒ 文章標頭錨點必定對不上。
  // #AID 落地是權威的，重採錨點之後就該安定下來，不可以每一則都再定位一次。
  test("#aid 落地會重採錨點，不會每則都重複定位", () => {
    const h = harness();
    h.session.start({ text: "一\n二\n三", type: "push" });
    pushOneThenList(h, [OTHER_ROW(1234, true)], 0);
    expect(h.sent[h.sent.length - 1]).toContain("#" + AID);

    h.settleList([OTHER_ROW(1234, true)], 0); // 定位落地（實務上就是原篇）
    expect(h.sent[h.sent.length - 1]).toBe("X");

    // 第 3 則：同一列，這次守門應該直接放行。
    pushOneThenList(h, [OTHER_ROW(1234, true)], 0);
    expect(h.sent[h.sent.length - 1]).toBe("X");
  });

  // 有 AID 卻沒有文章標頭（例如標頭被捲出畫面）時，絕不可以把落地幀認成基準：
  // 那一幀可能就是已經飄掉的畫面。AID 是權威的，寧可多送一次 #<aid>。
  test("讀不到文章標頭但有 AID → 用 #<aid> 定位，不拿落地幀當基準", () => {
    const h = harness({ articleRows: [] });
    h.session.start({ text: "第一段\n第二段", type: "push" });
    pushOneThenList(h, [OTHER_ROW(1234, true)], 0);
    expect(h.sent[h.sent.length - 1]).toContain("#" + AID);
  });

  test("游標沒飄 → 一個定位鍵都不多送", () => {
    const h = harness();
    h.session.start({ text: "第一段\n第二段", type: "push" });
    pushOneThenList(h, [OTHER_ROW(1233), ANCHOR_ROW(1234, true)], 1);
    // X → 1 → 內容 → y → X，中間沒有 # 也沒有編號跳。
    expect(h.sent).toHaveLength(5);
    expect(h.sent[4]).toBe("X");
  });

  test("落在文章（不是列表）就不守門 —— X 推的本來就是當前這篇", () => {
    const h = harness();
    h.session.start({ text: "第一段\n第二段", type: "push" });
    h.settle(TYPE_MENU);
    h.settle(PROMPT);
    h.settle(CONFIRM);
    h.settle(ARTICLE_FOOTER);
    expect(h.sent[h.sent.length - 1]).toBe("X");
  });

  test("最後回文章之前也守門：游標飄了就不盲送 Enter", () => {
    const h = harness({ localAid: null, qAid: null });
    h.session.start({ text: "只有一段", type: "push" });
    h.settle("文章代碼(AID): 按任意鍵繼續");
    h.settle(ARTICLE_FOOTER);
    pushOneThenList(h, [OTHER_ROW(1234), OTHER_ROW(1235, true)], 1);
    // 開錯文章比推錯更糟：定位不了就停在列表，不送 Enter。
    expect(h.sent[h.sent.length - 1]).not.toBe("\r");
    expect(h.session.active).toBe(false);
  });
});

// resolvePostAid 的合約（aid_navigation.js:485）：免費路徑命中就不按 Q，
// 落空才按；按了 Q 就一定要負責關掉那個資訊框（meta.boxOpen）。
describe("取得文章代碼", () => {
  test("畫面上掃得到文章網址 → 不按 Q，第一則直接在文章內按 X", () => {
    const h = harness();
    h.session.start({ text: "內容", type: "push" });
    expect(h.sent).toEqual(["X"]);
  });

  test("掃不到 → 按 Q，關掉資訊框之後才繼續", () => {
    const h = harness({ localAid: null });
    h.session.start({ text: "內容", type: "push" });
    expect(h.sent).toEqual(["Q"]);

    h.settle("文章代碼(AID): #1_abcDEF 按任意鍵繼續");
    expect(h.sent[1]).toBe(" "); // KEY_DISMISS，不可用 \f（會被 pressanykey 吃掉）
    h.settle(ARTICLE_FOOTER);
    expect(h.sent[2]).toBe("X");
  });

  test("Q 沒有回應 → 停手（畫面在哪都不知道，送 X 等於亂推）", () => {
    const h = harness({ localAid: null });
    h.session.start({ text: "內容", type: "push" });
    h.queue.flush();
    expect(h.session.active).toBe(false);
    expect(h.sent).not.toContain("X");
  });

  // 推完要看到自己剛推的那幾則 ⇒ 落在文末，**不是**推之前的閱讀位置
  // （舊行為：還原到按 X 那一刻的位置，等於把人丟回剛才讀到的地方）。
  test("推完回文章時落在文末，不還原推之前的閱讀位置", () => {
    const h = harness();
    h.session._readLineIndex = 42;
    h.session.start({ text: "內容", type: "push" });
    h.session._readLineIndex = 42; // start() 會重讀（假 view 沒有 mainDisplay）
    h.settle(TYPE_MENU);
    h.settle(PROMPT);
    h.settle(CONFIRM);
    h.settleList([ANCHOR_ROW(1234, true)], 0);
    h.settle(ARTICLE_FOOTER);
    expect(h.restored).toEqual([]);
    expect(h.toBottom).toBe(1);
  });
});

// 長推文送出期間送的每一個 payload 都必須讓 server 的 vtkbd 停在 VK_NORMAL。
//
// 這是「化解懸空 ESC 態」那條守門能安全的**前提**：VK_ESC 只可能來自使用者按的
// 裸 Escape，所以化解永遠只會發生在序列的第一個命令（人在 pager／列表，多出來的
// KEY_ESC 是 no-op）。一旦某個 payload 以 ESC 結尾，化解就可能落在推文流程中間，
// 而那裡有兩格不是 no-op：型別選單的 vkey()（KEY_ESC → RECTYPE_DEFAULT＝推）與
// ◆ 橫幅的 vmsg（任何鍵都消橫幅 ⇒ 原本的空白鍵會落到底下的 pager＝下一頁）。
// 推導與 pttbbs 出處見 src/js/vtkbd_send_state.js 檔頭。
describe("送出序列不得把 server 的按鍵解析器留在半途", () => {
  const allNormal = (sent) =>
    sent.reduce((s, keys) => nextSendState(s, keys), VK_NORMAL);

  test("完整往返（型別選單版）送完，狀態是 VK_NORMAL", () => {
    const h = harness();
    h.session.start({ text: "內容", type: "boo" });
    runOne(h);
    expect(h.sent.length).toBeGreaterThan(0);
    expect(allNormal(h.sent)).toBe(VK_NORMAL);
  });

  test("每一個 payload 各自送完都回 VK_NORMAL（不只是整串抵銷）", () => {
    const h = harness();
    h.session.start({ text: "內容", type: "boo" });
    runOne(h);
    for (const keys of h.sent) expect(nextSendState(VK_NORMAL, keys)).toBe(VK_NORMAL);
  });

  test("走 Q 取 AID ＋ 冷卻 ＋ 重新定位的長路徑也一樣", () => {
    const h = harness({ localAid: null });
    h.session.start({ text: "內容", type: "arrow" });
    h.settle("文章代碼(AID): #" + AID + " 按任意鍵繼續");
    h.settle(ARTICLE_FOOTER);
    h.settle(vmsg("本板禁止快速連續推文，請再等 3 秒"));
    h.settle(ARTICLE_FOOTER);
    for (const keys of h.sent) expect(nextSendState(VK_NORMAL, keys)).toBe(VK_NORMAL);
  });

  test("取消的收尾鍵也不留狀態", () => {
    const h = harness();
    h.session.start({ text: "內容", type: "push" });
    h.settle(TYPE_MENU);
    h.session.cancel();
    h.settle(PROMPT);
    h.settle(ARTICLE_FOOTER);
    for (const keys of h.sent) expect(nextSendState(VK_NORMAL, keys)).toBe(VK_NORMAL);
  });
});

// onSent ＝「整段都送出去了」的唯一出口，消費者是草稿清除。
// 送到一半失敗／取消時草稿必須留著，使用者才有機會把沒送出去的那段救回來
// （src/js/long_push_draft.js 檔頭）。
describe("onSent 只在整段成功送完時響一次", () => {
  const withOnSent = (h) => {
    const calls = [];
    h.session.onSent = () => calls.push(1);
    return calls;
  };

  test("整段送完呼叫一次", () => {
    const h = harness();
    const calls = withOnSent(h);
    h.session.start({ text: "內容", type: "push" });
    runOne(h);
    expect(calls.length).toBe(1);
    expect(h.session.active).toBe(false);
  });

  test("多則也只在全部送完之後響一次", () => {
    const h = harness();
    const calls = withOnSent(h);
    // 240 bytes；單則上限由畫面校正（prompt 帶帳號 ⇒ 最多 61）⇒ 至少 4 則。
    h.session.start({ text: "測".repeat(120), type: "push" });
    runOne(h);
    expect(calls.length).toBe(0); // 還有沒送完的
    let guard = 0;
    while (h.session.active && guard++ < 20) {
      h.settle(PROMPT);
      h.settle(CONFIRM);
      h.settle(ARTICLE_FOOTER);
    }
    expect(h.session.active).toBe(false);
    expect(calls.length).toBe(1);
  });

  test("取消不呼叫", () => {
    const h = harness();
    const calls = withOnSent(h);
    h.session.start({ text: "內容", type: "push" });
    h.settle(TYPE_MENU);
    h.session.cancel();
    h.settle(PROMPT);
    h.settle(ARTICLE_FOOTER);
    expect(calls).toEqual([]);
  });

  test("送到一半被 PTT 擋下來不呼叫（草稿要留著）", () => {
    const h = harness();
    const calls = withOnSent(h);
    h.session.start({ text: "內容", type: "push" });
    h.settle(vmsg("抱歉, 禁止推薦"));
    expect(h.session.active).toBe(false);
    expect(calls).toEqual([]);
  });

  test("queue 被別人 flush 掉也不呼叫", () => {
    const h = harness();
    const calls = withOnSent(h);
    h.session.start({ text: "內容", type: "push" });
    h.queue.flush();
    expect(calls).toEqual([]);
  });
});

// issue 578：新留言系統（CONFIG_NEST，bbs.c#comment → vtuikit.c#vtextarea；push_screen.js 檔頭）。
// 沒有型別選單是常態、確認列在底列的上一列，認錯的後果：內容打進確認列（非 y＝整則取消），
// 或把型別鍵 "1" 當成留言內容送出去。
describe("新留言系統（issue 578）", () => {
  test("X → 直接是單行輸入列 ⇒ 不送型別鍵；內容+Enter → 確定要送出嗎 y+Enter", () => {
    const h = harness();
    h.session.start({ text: "安安你好", type: "push" });
    expect(h.sent).toEqual(["X"]);
    h.settle(MODERN_INPUT, modernInputRows());
    expect(h.sent).toEqual(["X", u2b("安安你好") + "\r"]);
    h.settle(MODERN_INPUT + "安安你好", modernConfirmRows());
    expect(h.sent).toEqual(["X", u2b("安安你好") + "\r", "y\r"]);
    h.settle(ARTICLE_FOOTER);
    expect(h.session.active).toBe(false);
    expect(h.results).toEqual([]);
  });

  // vtextarea 寬度 60：多打一個字 PTT 就把輸入切進多行文字區（Enter 變成換行）⇒ 每則一定 ≤ 60 bytes。
  // 一列放得下（≤ 60 欄）才走單行模式：多打一個字 PTT 就把輸入切進多行文字區（Enter 變成換行）。
  test("一列放得下 ⇒ 單行模式；上限＝反白欄寬－1（60），量不到也是 60", () => {
    const h = harness();
    const text = "一二三四五六七八九十".repeat(3); // 60 bytes，以全形結尾
    h.session.start({ text: text.slice(0, 29) + "a", type: "push", maxBytes: 30 });
    h.settle(MODERN_INPUT, modernInputRows({ fieldWidth: null }));
    expect(h.sent[1]).toBe(u2b(text.slice(0, 29) + "a") + "\r");
    expect(h.session._maxBytes).toBe(60);
  });

  // issue 578 第 2 批：一則多行。Tab 切進文字區（看到文字區才打字）→ 段落以 Enter 分、^X 送出 →
  // vans「確定要送出嗎? (Y/S)…」答 y。
  test("有換行 ⇒ 一則多行：Tab → 內容（Enter 分段）＋^X → y＋Enter", () => {
    const h = harness();
    h.session.start({ text: "第一行\n第二行", type: "push" });
    h.settle(MODERN_INPUT, modernInputRows());
    expect(h.sent).toEqual(["X", "\t"]);
    h.settle(" 留言 ", modernAreaRows());
    expect(h.sent[2]).toBe(u2b("第一行") + "\r" + u2b("第二行") + "\x18");
    h.settle(MODERN_AREA_CONFIRM);
    expect(h.sent[3]).toBe("y\r");
    h.settle(ARTICLE_FOOTER);
    expect(h.session.active).toBe(false);
    expect(h.sent).toHaveLength(4);
    expect(h.results).toEqual([]);
  });

  test("一列放不下的長段 ⇒ 一樣一則（不再拆成好幾則 60 欄）", () => {
    const h = harness();
    const text = "一二三四五六七八九十".repeat(8); // 160 bytes
    h.session.start({ text, type: "push" });
    h.settle(MODERN_INPUT, modernInputRows());
    expect(h.sent[1]).toBe("\t");
    h.settle(" 留言 ", modernAreaRows());
    expect(h.sent[2]).toBe(u2b(text) + "\x18");
    h.settle(MODERN_AREA_CONFIRM);
    h.settle(ARTICLE_FOOTER);
    expect(h.session.active).toBe(false);
  });

  test("Tab 之後沒看到文字區 ⇒ 不打字、停手", () => {
    const h = harness();
    h.session.start({ text: "第一行\n第二行", type: "push" });
    h.settle(MODERN_INPUT, modernInputRows());
    h.settle(MODERN_INPUT, modernInputRows()); // 畫面沒變
    expect(h.sent).toEqual(["X", "\t"]);
  });

  test("文字區裡取消 ⇒ Ctrl-C，再對「確定要放棄嗎」答 y", () => {
    const h = harness();
    h.session.start({ text: "第一行\n第二行", type: "push" });
    h.settle(MODERN_INPUT, modernInputRows());
    h.session.cancel(); // Tab 還在路上
    h.settle(" 留言 ", modernAreaRows());
    expect(h.sent[h.sent.length - 1]).toBe("\x03");
    h.settle(MODERN_GIVE_UP);
    expect(h.sent[h.sent.length - 1]).toBe("y\r");
    h.settle(ARTICLE_FOOTER);
    expect(h.session.active).toBe(false);
    expect(h.results[0]).toMatchObject({ phase: "cancelled" });
  });

  test("文字區內容＋^X 在路上時取消 ⇒ 等到送出問答才答 q", () => {
    const h = harness();
    h.session.start({ text: "第一行\n第二行", type: "push" });
    h.settle(MODERN_INPUT, modernInputRows());
    h.settle(" 留言 ", modernAreaRows());
    const before = h.sent.length;
    h.session.cancel();
    expect(h.sent).toHaveLength(before);
    h.settle(MODERN_AREA_CONFIRM);
    expect(h.sent.slice(before)).toEqual(["q\r"]);
    h.settle(ARTICLE_FOOTER);
    expect(h.session.active).toBe(false);
    expect(h.results[0]).toMatchObject({ phase: "cancelled", sent: 0 });
  });

  test("傳統推文模式的選單（3.只留言）：照樣送單一 byte 型別鍵，之後走新的輸入列", () => {
    const h = harness();
    h.session.start({ text: "內容", type: "arrow" });
    h.settle(LEGACY_RATING_MENU);
    expect(h.sent).toEqual(["X", "3"]);
    h.settle(MODERN_INPUT, modernInputRows());
    expect(h.sent[2]).toBe(u2b("內容") + "\r");
  });

  test("「留言」字樣的冷卻橫幅一樣等得到（不是致命）", () => {
    const h = harness();
    h.session.start({ text: "內容", type: "push" });
    h.settle(vmsg("本文已過長, 禁止快速連續留言, 請再等 3 秒"));
    expect(h.sent[h.sent.length - 1]).toBe(" ");
    expect(h.session.active).toBe(true);
  });

  test("單行輸入列上取消 ⇒ Ctrl-C（vgetstring 清空離開，什麼都不寫）", () => {
    const h = harness();
    h.session.start({ text: "內容", type: "push" });
    h.session.cancel(); // X 還在路上
    h.settle(MODERN_INPUT, modernInputRows());
    expect(h.sent).toEqual(["X", "\x03"]);
    h.settle(ARTICLE_FOOTER);
    expect(h.session.active).toBe(false);
    expect(h.results[0]).toMatchObject({ phase: "cancelled", rest: "內容" });
  });

  test("按 X 落到評分選單 ⇒ 不送內容，Ctrl-C 收掉再停手", () => {
    const h = harness();
    h.session.start({ text: "內容", type: "push" });
    h.settle("您覺得這篇文章 1.值得推薦(推) 2.不喜歡(噓) 0.取消評分 V.評分明細 [1]? ");
    expect(h.sent).toEqual(["X", "\x03"]);
    h.settle(ARTICLE_FOOTER);
    expect(h.session.active).toBe(false);
    expect(h.results[0]).toMatchObject({ phase: "sending", rest: "內容" });
  });

  test("收尾遇到多行文字區的兩個 vans：放棄答 y、送出問答 q（abortKeyFor）", () => {
    expect(abortKeyFor({ kind: "giveUp" })).toBe("y\r");
    expect(abortKeyFor({ kind: "areaConfirm" })).toBe("q\r");
    expect(abortKeyFor({ kind: "textArea" })).toBe("\x03");
    expect(abortKeyFor({ kind: "inputPrompt", modern: true })).toBe("\x03");
    expect(abortKeyFor({ kind: "confirm", modern: true })).toBe("\x03");
    expect(abortKeyFor({ kind: "fatal" })).toBe(" ");
  });
});
