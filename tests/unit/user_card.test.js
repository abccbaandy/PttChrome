// 看名片的送鍵流程：假的 PTT 照 upstream（mbbsd/talk.c）的順序換畫面。
import { describe, expect, it, vi } from "vitest";
import { UserCardSession, classifyCardScreen, parseUserCard, userListRowId } from "../../src/js/user_card";
import { i18n } from "../../src/js/i18n";
import { EasyReading } from "../../src/js/easy_reading";
import { ListSession } from "../../src/js/list_session";
import { serializedOpHint } from "../../src/js/serialized_op_gate";
import cchat from "./fixtures/replay/cchat-list.page.json";

const PAGER = "  瀏覽 第 1/1 頁 (100%)  目前顯示: 第 01~22 行  (y)回應(X)留言  (←)離開 ";
const PAUSE = " ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄ 請按任意鍵繼續 ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄";
const USERS = " 休閒聊天  (TAB/f)排序/好友 (a/o)交友 (q/w)查詢/丟水球 (t/m)聊天/寫信";
const at = (rows, last) => Object.assign(Array.from({ length: 24 }, () => ""), rows, { 23: last });
const CARD = {
  1: "《ＩＤ暱稱》e2ebob (鮑伯 (副))            《經濟狀況》赤貧",
  2: "《登入次數》1000 次 (同天內只計一次)    《有效文章》12 篇 (退:0)",
  3: "《目前動態》不在站上                    《私人信箱》最近無新信件",
  4: "《上次上站》12/28/2026 14:20:00 Mon     《上次故鄉》127.0.0.1",
  5: "《 五子棋 》    0 勝     0 敗     0 和  《象棋戰績》    0 勝     0 敗     0 和",
};

function setup(opts = {}) {
  const ptt = { screen: "article", sent: [], ...opts };
  ptt.home = ptt.screen;
  ptt.facts = () => ({ rows: 24, rowTexts: ptt.rows(), kind: ptt.screen === "list" ? "clean-list" : "transient" });
  ptt.rows = () =>
    ({
      article: () => at({ 0: " 作者  e2ealice" }, PAGER),
      users: () => at({ 1: " 排序:[代號] 站上:3", 3: ">     1   e2ebob       鮑伯              127.0.0.1", 4: "      2                < 離站中..>" }, USERS),
      ask: () => at({ 0: "【 查詢網友 】", 1: "請輸入使用者代號: " }, ""),
      card: () => at({ ...CARD, 6: "《個人名片》e2ebob 目前沒有名片" }, PAUSE),
      denied: () => at({ 0: " 使用限制  未查詢 ", 2: "  查詢太頻繁" }, PAUSE),
      list: () => at({ 0: "【板主:nobody】      看板《Test》", 2: "   編號    日 期 作  者       文  章  標  題" }, " 文章列表  (y)回應(X)推文"),
      slow: () => at({ 0: " 使用限制  限速中 ", 2: "  帳號限速" }, PAUSE),
    })[ptt.screen]();
  ptt.press = (keys) => {
    ptt.sent.push(keys);
    const s = ptt.screen;
    if (s === ptt.home && keys === "\x15" && !ptt.dead) ptt.screen = "users";
    else if (s === "users" && keys === "Q") ptt.screen = "ask";
    else if (s === "users" && keys === "\x1b[D") ptt.screen = ptt.home;
    else if (s === "users" && keys === "\r") ptt.screen = "talk";
    else if (s === "ask") ptt.screen = ptt.answer || "card";
    else if (s === "card" || s === "denied" || s === "slow") ptt.screen = "users";
  };
  const buf = {
    rows: 24,
    cols: 80,
    get pageState() {
      return { article: 3, list: 2 }[ptt.screen] || 1;
    },
    getRowText: (y) => ptt.rows()[y],
  };
  const held = [];
  const run = (cmd) => {
    ptt.press(cmd.keys);
    const r = cmd.expect(null, ptt.facts());
    if (r) cmd.onDone(r);
    else cmd.onFail("timeout");
  };
  const queue = { enqueue: (cmd) => (ptt.hold ? held.push(cmd) : run(cmd)), flushKind: vi.fn() };
  const view = { flashListHint: vi.fn() };
  // 列表好讀沒在畫（關著、或正停在原生畫面）：不凍住，走 beginExternalNavigation。
  const listSession = {
    currentFacts: ptt.facts,
    overlayTripReady: () => false,
    beginOverlayTrip: () => null,
    beginExternalNavigation: vi.fn(),
    endExternalNavigation: vi.fn(),
  };
  const easyReading = { _enterFunctionMode: vi.fn(), onWireIdle: vi.fn() };
  const core = { buf, view, isConnected: () => true, easyReading, listSession };
  const s = new UserCardSession(core, view, buf, queue);
  const states = [];
  s.onChange = (state) => states.push(state || {});
  return { s, ptt, view, core, states, next: () => run(held.shift()), held };
}

describe("名片畫面", () => {
  it("拆出欄位；括號裡還有括號的暱稱不會切壞；沒有名片檔", () => {
    const c = parseUserCard(at({ ...CARD, 6: "《個人名片》e2ebob 目前沒有名片" }, PAUSE), 24);
    expect(c).toMatchObject({ id: "e2ebob", nick: "鮑伯 (副)", plan: [] });
    expect(c.fields).toEqual([
      { label: "登入次數", value: "1000 次" },
      { label: "有效文章", value: "12 篇 (退:0)" },
      { label: "目前動態", value: "不在站上" },
      { label: "上次上站", value: "12/28/2026 14:20:00 Mon" },
      { label: "上次故鄉", value: "127.0.0.1" },
    ]);
  });
  it("名片檔裡寫了像欄位的字，不會混進欄位", () => {
    const c = parseUserCard(at({ ...CARD, 7: "  《登入次數》很多  ", 9: "bye" }, PAUSE), 24);
    expect(c.plan).toEqual(["  《登入次數》很多", "", "bye"]);
    expect(c.fields.filter((f) => f.label === "登入次數")).toHaveLength(1);
  });
  it("還沒畫完的名片不算", () => {
    expect(parseUserCard(at(CARD, ""), 24)).toBeNull();
    expect(classifyCardScreen({ rowTexts: at({}, PAUSE), rows: 24 }).kind).toBe("notice");
  });
});

describe("看名片", () => {
  it("查完退回同一篇，框留著", () => {
    const t = setup();
    expect(t.s.open("e2ebob")).toBe(true);
    expect(t.ptt.sent).toEqual(["\x15", "Q", "e2ebob\r", " ", "\x1b[D"]);
    expect(t.ptt.screen).toBe("article");
    expect(t.s.active).toBe(false);
    expect(t.s.state).toMatchObject({ phase: "card", id: "e2ebob" });
    // 框裡的鈕：退回來之前不能按。
    expect(t.states.filter((x) => x.phase === "card").map((x) => x.busy)).toEqual([true, false]);
    t.s.close();
    expect(t.s.state).toBeNull();
  });
  it("沒有這個帳號 ⇒ 說清楚、退回文章", () => {
    const t = setup({ answer: "users" });
    t.s.open("nobody");
    expect(t.s.state).toMatchObject({ phase: "error", message: i18n("userCard_notFound") });
    expect(t.ptt.screen).toBe("article");
  });
  it("被 PTT 拒絕 ⇒ 寫出理由、退回文章；限速中那一頁不替使用者按掉", () => {
    const t = setup({ answer: "denied" });
    t.s.open("e2ebob");
    expect(t.s.state).toMatchObject({ phase: "error", message: "查詢太頻繁" });
    expect(t.ptt.screen).toBe("article");
    const u = setup({ answer: "slow" });
    u.s.open("e2ebob");
    expect(u.s.state.message).toContain("帳號限速");
    expect(u.ptt.screen).toBe("slow");
    expect(u.s.active).toBe(false);
  });
  it("^U 沒反應 ⇒ 停手，請 PTT 重畫一次文章", () => {
    const t = setup({ dead: true });
    t.s.open("e2ebob");
    expect(t.ptt.sent).toEqual(["\x15", "\f"]);
    expect(t.s.state.phase).toBe("error");
    expect(t.s.active).toBe(false);
  });
  it("查到一半按關閉：等退回文章才關，不會再往下查", () => {
    const t = setup({ hold: true });
    t.s.open("e2ebob");
    t.s.close();
    expect(t.s.state.phase).toBe("closing");
    while (t.held.length) t.next();
    expect(t.ptt.sent).toEqual(["\x15", "\x1b[D"]);
    expect(t.s.state).toBeNull();
    expect(t.s.active).toBe(false);
  });
  it("不在文章也不在列表、帳號不像帳號 ⇒ 一個鍵都不送", () => {
    const t = setup({ screen: "users" });
    expect(t.s.available()).toBe(false);
    expect(t.s.open("e2ebob")).toBe(false);
    expect(t.view.flashListHint).toHaveBeenCalled();
    expect(setup().s.open("小天使")).toBe(false);
    expect(t.ptt.sent).toEqual([]);
  });
  it("斷線 ⇒ 放掉線路", () => {
    const t = setup({ hold: true });
    t.s.open("e2ebob");
    t.s.onDisconnect();
    expect(t.s.active).toBe(false);
    expect(t.s.state.phase).toBe("error");
  });
});

describe("使用者名單上點一列", () => {
  it("那一列的帳號：編號或 UID、呼叫器記號不影響；離站中、空白、不是使用者名單 ⇒ 沒有", () => {
    const row = (text, last = USERS) => userListRowId(at({ 3: text }, last), 3);
    expect(row(">     1   e2ealice     愛麗絲            127.0.0.1")).toBe("e2ealice");
    expect(row("     12 * Bob99        鮑伯")).toBe("Bob99");
    expect(row("      3 X)carol        ")).toBe("carol");
    expect(row("      4 f dave         戴夫")).toBe("dave");
    expect(row(" 123456 * eve          伊芙")).toBe("eve");
    expect(row("      5                < 離站中..>")).toBeNull();
    expect(row("")).toBeNull();
    expect(row("      1   e2ealice     愛麗絲", " 文章列表  (y)回應")).toBeNull();
    expect(userListRowId(at({ 2: "   編號 P 代號         暱稱" }, USERS), 2)).toBeNull();
  });
  it("查完停在使用者名單，不送 Enter（＝不邀請聊天）、不移游標", () => {
    const t = setup({ screen: "users" });
    expect(t.s.openFromUserList(3)).toBe(true);
    expect(t.ptt.sent).toEqual(["Q", "e2ebob\r", " "]);
    expect(t.ptt.screen).toBe("users");
    expect(t.s.state).toMatchObject({ phase: "card", id: "e2ebob", posts: false, busy: false });
    expect(t.core.listSession.endExternalNavigation).toHaveBeenCalledTimes(1);
  });
  it("沒有人的那一列 ⇒ 不是我們的；忙的時候給提示、也不送 Enter", () => {
    const t = setup({ screen: "users" });
    expect(t.s.openFromUserList(4)).toBe(false);
    t.s.active = true;
    expect(t.s.openFromUserList(3)).toBe(true);
    expect(t.view.flashListHint).toHaveBeenCalled();
    expect(t.ptt.sent).toEqual([]);
  });
});

describe("從原生文章列表看名片（列表好讀關著）", () => {
  it("查完退回列表；不碰文章好讀，列表 session 停泊再放開", () => {
    const t = setup({ screen: "list" });
    expect(t.s.available()).toBe(true);
    expect(t.s.open("e2ebob")).toBe(true);
    expect(t.ptt.sent).toEqual(["\x15", "Q", "e2ebob\r", " ", "\x1b[D"]);
    expect(t.ptt.screen).toBe("list");
    expect(t.s.active).toBe(false);
    expect(t.s.state).toMatchObject({ phase: "card", id: "e2ebob" });
    expect(t.core.easyReading._enterFunctionMode).not.toHaveBeenCalled();
    expect(t.core.listSession.beginExternalNavigation).toHaveBeenCalledTimes(1);
    expect(t.core.listSession.endExternalNavigation).toHaveBeenCalledTimes(1);
  });
  it("^U 沒反應 ⇒ 停手，請 PTT 重畫一次列表", () => {
    const t = setup({ screen: "list", dead: true });
    t.s.open("e2ebob");
    expect(t.ptt.sent).toEqual(["\x15", "\f"]);
    expect(t.s.state.phase).toBe("error");
    expect(t.s.active).toBe(false);
  });
});

// 列表好讀：真的 ListSession。緩衝 350000..350059，使用者捲到 350010、選著 350026；PTT 的真游標在
// 別的地方（本地移動不送鍵）。畫面全程凍著，回來選取與捲動位置都不變。
describe("從列表好讀看名片", () => {
  const ROW_H = 20;
  const LIST = cchat.pageScreens[0];
  const SEARCH = [...LIST.slice(0, 23), " 系列文章  (y)回應(X)推文(^X)轉錄"];
  function setupList({ answer = "card", back = () => {}, listRows = LIST } = {}) {
    const ptt = { rows: listRows, curY: 5, curX: 1, sent: [], modes: [] };
    const other = (rows) => Object.assign(ptt, { rows, curY: 1, curX: 20 });
    const list = () => Object.assign(ptt, { rows: listRows, curY: 5, curX: 1 });
    const screens = {
      users: at({ 1: " 排序:[代號] 站上:3" }, USERS),
      ask: at({ 1: "請輸入使用者代號: " }, ""),
      card: at(CARD, PAUSE),
      slow: at({ 0: " 使用限制  限速中 ", 2: "  帳號限速" }, PAUSE),
    };
    const press = (keys) => {
      ptt.sent.push(keys);
      if (keys === "\x15") other(screens.users);
      else if (keys === "Q") other(screens.ask);
      else if (keys === " ") other(screens.users);
      else if (keys === "\x1b[D") {
        list();
        back(ptt);
      } else other(screens[answer]);
    };
    const line = (n) => [...` ${n} +   6/14 author${n}  □ 標題${n}`].map((ch) => ({ ch, isLeadByte: false }));
    const nums = Array.from({ length: 60 }, (_, i) => 350000 + i);
    const buf = {
      rows: 24,
      cols: 80,
      pageState: 2,
      listLines: nums.map(line),
      listLineNums: nums,
      lineChangeds: [],
      getRowText: (r) => ptt.rows[r] || "",
      isUnicolor: () => true,
      get cur_x() {
        return ptt.curX;
      },
      get cur_y() {
        return ptt.curY;
      },
      addEventListener() {},
      // 同 term_view.redraw 的列表分支：重畫前後各擷取、還原一次捲動錨。
      notify() {
        if (ls._renderMode !== "buffer") return;
        ls.captureScrollAnchor();
        ls.applyScrollAfterRender();
      },
    };
    let scrollTop = 10 * ROW_H;
    const view = {
      ...Object.fromEntries(["hideCursor", "showCursor", "setListLoading", "flashListHint", "resetListAccumulation"].map((k) => [k, vi.fn()])),
      blacklist: new Set(),
      titleBlacklist: [],
      chh: ROW_H,
      componentScreen: {
        getListScrollTop: () => scrollTop,
        setListScrollTop: (px) => (scrollTop = px),
        getListViewportPx: () => 20 * ROW_H,
        hasListViewport: () => true,
        scrollListTo() {},
      },
    };
    const core = { conn: { isConnected: true, send() {} }, isConnected: () => true, buf, view };
    const queue = {
      inFlightKind: null,
      flush: vi.fn(),
      flushKind() {},
      flushPending() {},
      flushPendingKind() {},
      hasKind: () => false,
      onSettle: () => null,
      enqueue(cmd) {
        // 列表自己的背景補頁不在這裡測。
        if (cmd.kind !== "user-card") return;
        ptt.modes.push(ls._renderMode);
        press(cmd.keys);
        const r = cmd.expect(null, ls.currentFacts());
        if (r) cmd.onDone(r);
        else cmd.onFail("timeout");
      },
    };
    const ls = new ListSession(core, view, buf, queue);
    core.listSession = ls;
    const s = new UserCardSession(core, view, buf, queue);
    Object.assign(ls, { state: "active", _boardName: ls.currentFacts().boardName, _selectedNum: 350040, _serverNum: 350026, _topNum: 350010 });
    ls._renderMode = "buffer";
    return { s, ls, ptt, core, scrollTop: () => scrollTop };
  }

  it("整趟畫面都凍著；回來選取、捲動位置不變，記住 PTT 的真游標", () => {
    const t = setupList();
    expect(t.s.available()).toBe(true);
    expect(t.s.open("e2ebob")).toBe(true);
    expect(t.ptt.sent).toEqual(["\x15", "Q", "e2ebob\r", " ", "\x1b[D"]);
    expect(new Set(t.ptt.modes)).toEqual(new Set(["frozen"]));
    expect(t.s.state).toMatchObject({ phase: "card", id: "e2ebob" });
    expect(t.ls.state).toBe("active");
    expect(t.ls._renderMode).toBe("buffer");
    expect(t.ls._selectedNum).toBe(350040);
    expect(t.ls._topNum).toBe(350010);
    expect(t.ls._serverNum).toBe(350026);
    expect(t.scrollTop()).toBe(10 * ROW_H);
    expect(serializedOpHint(t.core)).toBeNull();
  });
  it("搜尋結果的列表也一樣，編號空間不變", () => {
    const t = setupList({ listRows: SEARCH });
    t.ls._selectMode = true;
    t.s.open("e2ebob");
    expect(t.s.state).toMatchObject({ phase: "card", busy: false, posts: true });
    expect(t.ls).toMatchObject({ state: "active", _selectMode: true, _selectedNum: 350040, _topNum: 350010 });
  });
  it("限速中那一頁不替使用者按掉 ⇒ 列表切回原生；之後回到同一份列表會還原捲動位置", () => {
    const t = setupList({ answer: "slow" });
    t.s.open("e2ebob");
    expect(t.s.state.message).toContain("帳號限速");
    expect(t.s.active).toBe(false);
    expect(t.ls._renderMode).toBe("native");
    expect(t.ls.state).toBe("functionMode");
    expect(t.ls._pendingViewport).toMatchObject({ topNum: 350010, cursorNum: 350026 });
  });
  it("退回來的是別的看板 ⇒ 不接，停在原生畫面", () => {
    const t = setupList({ back: (ptt) => (ptt.rows = ["【板主:nobody】      看板《Test》", ...LIST.slice(1)]) });
    t.s.open("e2ebob");
    expect(t.ls._renderMode).toBe("native");
    expect(t.s.active).toBe(false);
  });
  it("列表忙著別的事 ⇒ 不送鍵", () => {
    const t = setupList();
    t.ls.state = "opening";
    t.ls._renderMode = "frozen";
    expect(t.s.open("e2ebob")).toBe(false);
    expect(t.ptt.sent).toEqual([]);
  });
});

// REGRESSION：使用者名單的 pageState 是列表，好讀當成離開文章 ⇒ 丟掉長頁，關掉名片後跳到別的位置。
describe("看名片途中，好讀不當成離開文章", () => {
  const settle = (userCardActive) => {
    const ctx = {
      _functionMode: true,
      _core: { userCard: { active: userCardActive } },
      _termBuf: { rows: 24, cols: 80, cur_y: 3, pageState: 2, settledPageState: 2, prevSettledPageState: 3, getRowText: () => USERS, lineChangeds: [], notify: vi.fn() },
      leaveCurrentPost: vi.fn(),
      _resetPagingState: vi.fn(),
    };
    EasyReading.prototype._evalFunctionModeExit.call(ctx);
    return ctx;
  };
  it("查名片：留在鏡像、長頁不丟；一般離開文章照舊", () => {
    const away = settle(true);
    expect(away._functionMode).toBe(true);
    expect(away.leaveCurrentPost).not.toHaveBeenCalled();
    EasyReading.prototype._onPageStateSettled.call(away);
    expect(away._resetPagingState).not.toHaveBeenCalled();
    const left = settle(false);
    expect(left._functionMode).toBe(false);
    expect(left.leaveCurrentPost).toHaveBeenCalled();
  });
});
