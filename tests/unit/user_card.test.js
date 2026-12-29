// 看名片的送鍵流程：假的 PTT 照 upstream（mbbsd/talk.c）的順序換畫面。
import { describe, expect, it, vi } from "vitest";
import { UserCardSession, classifyCardScreen, parseUserCard } from "../../src/js/user_card";
import { i18n } from "../../src/js/i18n";
import { EasyReading } from "../../src/js/easy_reading";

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
  ptt.rows = () =>
    ({
      article: () => at({ 0: " 作者  e2ealice" }, PAGER),
      users: () => at({ 1: " 排序:[代號] 站上:3" }, USERS),
      ask: () => at({ 0: "【 查詢網友 】", 1: "請輸入使用者代號: " }, ""),
      card: () => at({ ...CARD, 6: "《個人名片》e2ebob 目前沒有名片" }, PAUSE),
      denied: () => at({ 0: " 使用限制  未查詢 ", 2: "  查詢太頻繁" }, PAUSE),
      slow: () => at({ 0: " 使用限制  限速中 ", 2: "  帳號限速" }, PAUSE),
    })[ptt.screen]();
  ptt.press = (keys) => {
    ptt.sent.push(keys);
    const s = ptt.screen;
    if (s === "article" && keys === "\x15" && !ptt.dead) ptt.screen = "users";
    else if (s === "users" && keys === "Q") ptt.screen = "ask";
    else if (s === "users" && keys === "\x1b[D") ptt.screen = "article";
    else if (s === "ask") ptt.screen = ptt.answer || "card";
    else if (s === "card" || s === "denied" || s === "slow") ptt.screen = "users";
  };
  const buf = {
    rows: 24,
    cols: 80,
    get pageState() {
      return ptt.screen === "article" ? 3 : 1;
    },
    getRowText: (y) => ptt.rows()[y],
  };
  const held = [];
  const run = (cmd) => {
    ptt.press(cmd.keys);
    const r = cmd.expect(null, { rows: 24, rowTexts: ptt.rows() });
    if (r) cmd.onDone(r);
    else cmd.onFail("timeout");
  };
  const queue = { enqueue: (cmd) => (ptt.hold ? held.push(cmd) : run(cmd)), flushKind: vi.fn() };
  const view = { flashListHint: vi.fn() };
  const core = { buf, view, isConnected: () => true, easyReading: { _enterFunctionMode: vi.fn(), onWireIdle: vi.fn() } };
  const s = new UserCardSession(core, view, buf, queue);
  return { s, ptt, view, core, next: () => run(held.shift()), held };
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
    expect(classifyCardScreen(at({}, PAUSE), 24).kind).toBe("notice");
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
  it("不在文章、帳號不像帳號 ⇒ 一個鍵都不送", () => {
    const t = setup({ screen: "users" });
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
