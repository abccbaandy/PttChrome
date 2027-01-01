// 斷線重連後回到原處（src/js/reconnect_resume.js；docs/reading-record.md「斷線重連」）：
// 斷線那一刻要去哪（resumePlanFrom，純函式）＋什麼時候出發（登入後的主功能表）。
// 實際的鍵序列與落地還原在 aid_navigation.test.js「startResume」。
import { ReconnectResume, resumePlanFrom, kickedForSearchFlood } from "../../src/js/reconnect_resume";
import { ReadingRecord } from "../../src/js/reading_record";

const LIST = {
  kind: "list",
  board: "C_Chat",
  mode: "plain",
  topNum: 353200,
  topPinnedKey: null,
  scrollFrac: 0,
  cursorNum: 353218
};
const ARTICLE = { kind: "article", board: "C_Chat", lineIndex: 37, atBottom: false, easy: true };
const POST = { board: "C_Chat", aid: "1gIeu-3A" };

describe("resumePlanFrom（斷線那一刻要回哪）", () => {
  test("在文章裡、知道本篇 AID ⇒ 回到那篇文章（帶書籤還原列）", () => {
    const bm = { article: ARTICLE, list: LIST };
    expect(resumePlanFrom(bm, POST)).toEqual({
      kind: "article",
      board: "C_Chat",
      aid: "1gIeu-3A",
      bookmark: bm
    });
  });

  test("在文章裡但問不到 AID ⇒ 退回那篇所在的列表，游標放回那篇（不用編號開文）", () => {
    const bm = { article: ARTICLE, list: LIST };
    expect(resumePlanFrom(bm, null)).toEqual({
      kind: "list",
      board: "C_Chat",
      num: 353218,
      bookmark: bm
    });
  });

  test("問不到 AID、而身後的列表是別的板 ⇒ 不回（那份列表不是這篇的）", () => {
    const bm = { article: { ...ARTICLE, board: "Android" }, list: LIST };
    expect(resumePlanFrom(bm, null)).toBeNull();
  });

  test("在文章列表 ⇒ 回到那個板，游標放回斷線前那篇", () => {
    const bm = { article: null, list: LIST };
    expect(resumePlanFrom(bm, null)).toEqual({
      kind: "list",
      board: "C_Chat",
      num: 353218,
      bookmark: bm
    });
  });

  test("搜尋結果／文摘（另一個編號空間）⇒ 回到該板完整列表，不帶編號、不還原視野", () => {
    const bm = { article: null, list: { ...LIST, mode: "select" } };
    const plan = resumePlanFrom(bm, null);
    expect(plan.kind).toBe("list");
    expect(plan.num).toBeNull();
    expect(plan.bookmark.list).toBeNull();
  });

  test("游標在置底文（沒有編號）⇒ 進板就停", () => {
    const plan = resumePlanFrom({ article: null, list: { ...LIST, cursorNum: null } }, null);
    expect(plan.num).toBeNull();
    expect(plan.bookmark.list).toEqual({ ...LIST, cursorNum: null });
  });

  test("主功能表／看板列表／站內信（沒有文章也沒有文章列表）⇒ 不回", () => {
    expect(resumePlanFrom({ article: null, list: null, boardList: { kind: "boardList" } }, null)).toBeNull();
    expect(resumePlanFrom({ article: { ...ARTICLE, board: null }, list: null }, null)).toBeNull();
    expect(resumePlanFrom(null, POST)).toBeNull();
  });
});

const MAIN_MENU = "【主功能表】                      批踢踢實業坊";

// 假 termBuf：row0 決定「是不是主功能表」，settle() 觸發 screenSettled。
function harness({ pageState = 3 } = {}) {
  const listeners = [];
  const frames = [];
  const termBuf = {
    rows: 24,
    cols: 80,
    pageState,
    row0: "",
    // 真實 TermBuf.isMailListScreen 的替身（指紋本身守在 mail_list.test.js）。
    mailList: false,
    isMailListScreen() {
      return this.mailList;
    },
    getRowText(row) {
      return row === 0 ? this.row0 : "";
    },
    addEventListener(type, fn) {
      if (type === "screenSettled") listeners.push(fn);
      if (type === "change") frames.push(fn);
    }
  };
  const view = { _articleBoard: "C_Chat", currentLineIndex: () => 37 };
  const core = {
    connectState: 1,
    autoLogin: { stop: vi.fn() },
    deepLinkController: { pending: false, hasPending() { return this.pending; } },
    aidNavigation: {
      active: false,
      post: POST,
      currentPostAid() {
        return this.post;
      },
      startResume: vi.fn(() => true)
    },
    easyReading: { _enabled: true, _functionMode: false },
    listSession: { readingPosition: () => LIST }
  };
  core.readingRecord = new ReadingRecord(core);
  const rr = new ReconnectResume(core, view, termBuf);
  const settle = row0 => {
    termBuf.row0 = row0;
    for (const fn of listeners) fn();
  };
  // 畫出來了、還沒靜止。
  const paint = row0 => {
    termBuf.row0 = row0;
    for (const fn of frames) fn();
  };
  return { rr, core, termBuf, settle, paint };
}

describe("ReconnectResume（何時出發）", () => {
  // 重連時畫面還是上一條連線的殘影（server 清畫面之前就會先送幾個 byte、觸發一次 settle）。
  // 當成登入完成 ⇒ 登入途中被 PTT 封鎖時認不出來，自動登入不會停手。
  test("主功能表是上一條連線的殘影 ⇒ 不算這條連線登入過；真的回到主功能表才算", () => {
    const h = harness();
    let stale = true;
    h.core.autoLogin.screenIsStale = () => stale;
    h.settle(MAIN_MENU);
    expect(h.rr.loggedInThisConnection()).toBe(false);
    stale = false;
    h.settle("請輸入代號，或以 guest 參觀，或以 new 註冊:");
    expect(h.rr.loggedInThisConnection()).toBe(false);
    h.settle(MAIN_MENU);
    expect(h.rr.loggedInThisConnection()).toBe(true);
  });

  // 測試站抓到的：登入完馬上按下一個鍵，發文、寄信說「要先登入 PTT 才能發」。
  test("主功能表還沒靜止就被使用者換掉 ⇒ 也算登入過，但不出發", () => {
    const h = harness();
    let stale = true;
    h.core.autoLogin.screenIsStale = () => stale;
    h.paint(MAIN_MENU);
    expect(h.rr.loggedInThisConnection()).toBe(false);
    stale = false;
    h.paint(MAIN_MENU);
    expect(h.rr.loggedInThisConnection()).toBe(true);
    h.rr.capture(false);
    expect(h.rr.hasPending()).toBe(true);
    h.paint(MAIN_MENU);
    h.settle("【看板列表】");
    expect(h.core.aidNavigation.startResume).not.toHaveBeenCalled();
    expect(h.rr.hasPending()).toBe(false); // 使用者自己走開了
  });

  test("登入過 → 斷線 → 重連登入回到主功能表 ⇒ 出發；先停 AutoLogin", () => {
    const h = harness();
    h.settle(MAIN_MENU); // 這條連線登入過
    h.rr.capture(false);
    expect(h.rr.hasPending()).toBe(true);
    // 重連中：登入流程的畫面不算「使用者走開了」
    h.settle("請輸入代號，或以 guest 參觀，或以 new 註冊:");
    expect(h.core.aidNavigation.startResume).not.toHaveBeenCalled();
    h.settle(MAIN_MENU);
    expect(h.core.autoLogin.stop).toHaveBeenCalled();
    expect(h.core.aidNavigation.startResume).toHaveBeenCalledTimes(1);
    const plan = h.core.aidNavigation.startResume.mock.calls[0][0];
    expect(plan).toMatchObject({ kind: "article", board: "C_Chat", aid: "1gIeu-3A" });
    // 書籤是斷線那一刻的閱讀紀錄
    expect(plan.bookmark.feature).toBe("reconnect-resume");
    expect(plan.bookmark.article).toMatchObject({ lineIndex: 37 });
    // 一次性
    h.settle(MAIN_MENU);
    expect(h.core.aidNavigation.startResume).toHaveBeenCalledTimes(1);
  });

  test("自己登出 ⇒ 不回去", () => {
    const h = harness();
    h.settle(MAIN_MENU);
    h.rr.capture(true);
    h.settle(MAIN_MENU);
    expect(h.core.aidNavigation.startResume).not.toHaveBeenCalled();
  });

  test("還沒登入就斷了（重連失敗）⇒ 保留上一份，之後登入成功仍回得去", () => {
    const h = harness();
    h.settle(MAIN_MENU);
    h.rr.capture(false);
    h.settle("請輸入代號");
    h.rr.capture(false); // 第二條連線沒登入就斷
    expect(h.rr.hasPending()).toBe(true);
    h.settle(MAIN_MENU);
    expect(h.core.aidNavigation.startResume).toHaveBeenCalledTimes(1);
  });

  test("從沒登入過（開站就斷）⇒ 沒有東西可回", () => {
    const h = harness();
    h.rr.capture(false);
    expect(h.rr.hasPending()).toBe(false);
  });

  test("沒連上就不出發（connectState 不是 1）", () => {
    const h = harness();
    h.settle(MAIN_MENU);
    h.rr.capture(false);
    h.core.connectState = 2;
    h.settle(MAIN_MENU);
    expect(h.core.aidNavigation.startResume).not.toHaveBeenCalled();
    expect(h.rr.hasPending()).toBe(true);
  });

  test("deep link 也在等登入 ⇒ 讓給它（使用者剛給的連結比較新）", () => {
    const h = harness();
    h.settle(MAIN_MENU);
    h.rr.capture(false);
    h.core.deepLinkController.pending = true;
    h.settle(MAIN_MENU);
    expect(h.core.aidNavigation.startResume).not.toHaveBeenCalled();
    expect(h.rr.hasPending()).toBe(false);
  });

  test("同一次 settle 已經有序列在跑（deep link 先跳了）⇒ 作廢", () => {
    const h = harness();
    h.settle(MAIN_MENU);
    h.rr.capture(false);
    h.core.aidNavigation.active = true;
    h.settle(MAIN_MENU);
    expect(h.core.aidNavigation.startResume).not.toHaveBeenCalled();
    expect(h.rr.hasPending()).toBe(false);
  });

  // 超額信箱：mbbsd.c#user_login → check_mailbox_quota 登入後不進主功能表、直接 m_read()
  // 進信件列表，使用者整理完自己回主功能表才算登入完成（可能好幾分鐘後）。那時才突然跳回
  // 斷線前的文章＝幾分鐘前的位置搶走畫面。
  test("REGRESSION：重連登入途中被帶進信件列表（超額信箱）⇒ 作廢，整理完回主功能表也不出發", () => {
    const h = harness();
    h.settle(MAIN_MENU);
    h.rr.capture(false);
    h.termBuf.mailList = true;
    h.settle("【郵件選單】");
    expect(h.rr.hasPending()).toBe(false);
    h.termBuf.mailList = false;
    h.settle(MAIN_MENU);
    expect(h.core.aidNavigation.startResume).not.toHaveBeenCalled();
  });

  test("登入後使用者先走開了（不在主功能表）⇒ 作廢，之後回主功能表也不搶畫面", () => {
    const h = harness();
    h.settle(MAIN_MENU);
    h.rr.capture(false);
    h.core.connectState = 2; // 主功能表那一幀還沒出發（例如連線狀態還沒更新）
    h.settle(MAIN_MENU);
    h.core.connectState = 1;
    h.settle("【看板列表】");
    h.settle(MAIN_MENU);
    expect(h.core.aidNavigation.startResume).not.toHaveBeenCalled();
  });

  // 開關（pref reconnectResume，預設開）：替使用者送鍵的功能都要能關。
  describe("關掉「斷線重連回到原處」", () => {
    const prefs = (values) =>
      vi.stubGlobal("window", {
        localStorage: { getItem: () => JSON.stringify({ values }), setItem() {} }
      });
    afterEach(() => vi.unstubAllGlobals());

    test("斷線時是關的 ⇒ 不記、重連登入後一個鍵都不送", () => {
      prefs({ reconnectResume: false });
      const h = harness();
      h.settle(MAIN_MENU);
      h.rr.capture(false);
      expect(h.rr.hasPending()).toBe(false);
      h.settle(MAIN_MENU);
      expect(h.core.aidNavigation.startResume).not.toHaveBeenCalled();
      expect(h.core.autoLogin.stop).not.toHaveBeenCalled();
    });

    test("斷線後才關（重連途中）⇒ 也不出發", () => {
      const h = harness();
      h.settle(MAIN_MENU);
      h.rr.capture(false);
      expect(h.rr.hasPending()).toBe(true);
      prefs({ reconnectResume: false });
      h.settle(MAIN_MENU);
      expect(h.core.aidNavigation.startResume).not.toHaveBeenCalled();
      expect(h.rr.hasPending()).toBe(false);
    });

    test("安全模式（全部用原生）開著 ⇒ 自己的 pref 開著也不記、不送", () => {
      prefs({ nativeSafeMode: true, reconnectResume: true });
      const h = harness();
      h.settle(MAIN_MENU);
      h.rr.capture(false);
      expect(h.rr.hasPending()).toBe(false);
      h.settle(MAIN_MENU);
      expect(h.core.aidNavigation.startResume).not.toHaveBeenCalled();
    });

    test("預設是開的", () => {
      prefs({});
      const h = harness();
      h.settle(MAIN_MENU);
      h.rr.capture(false);
      h.settle(MAIN_MENU);
      expect(h.core.aidNavigation.startResume).toHaveBeenCalledTimes(1);
    });
  });

  test("在主功能表斷線 ⇒ 沒有東西可回", () => {
    const h = harness({ pageState: 0 });
    h.core.listSession.readingPosition = () => null;
    h.settle(MAIN_MENU);
    h.rr.capture(false);
    expect(h.rr.hasPending()).toBe(false);
  });
});

describe("PTT 因搜尋太頻繁踢人 ⇒ 重連後不回原處（回原處本身就是一次 #AID 搜尋）", () => {
  const KICK = "偵測到異常高頻自動搜尋行為，請關閉自動掃描腳本或更新連線 App！";

  test("斷線那一刻底列是踢人訊息 ⇒ 作廢，重連登入後不出發", () => {
    const h = harness();
    h.settle(MAIN_MENU);
    h.rr.capture(false); // 先有一份待回目標
    h.settle(MAIN_MENU);
    h.core.aidNavigation.startResume.mockClear();
    const rowText = h.termBuf.getRowText;
    h.termBuf.getRowText = (row) => (row === 23 ? "                    " + KICK : rowText.call(h.termBuf, row));
    h.rr.capture(false);
    expect(h.rr.hasPending()).toBe(false);
    h.termBuf.getRowText = rowText;
    h.settle(MAIN_MENU);
    expect(h.core.aidNavigation.startResume).not.toHaveBeenCalled();
  });

  test("kickedForSearchFlood 只認那段字", () => {
    const buf = (last) => ({ rows: 24, cols: 80, getRowText: (y) => (y === 23 ? last : "") });
    expect(kickedForSearchFlood(buf(KICK))).toBe(true);
    expect(kickedForSearchFlood(buf("找不到符合條件的文章。"))).toBe(false);
    expect(kickedForSearchFlood(buf(""))).toBe(false);
    expect(kickedForSearchFlood(null)).toBe(false);
  });
});
