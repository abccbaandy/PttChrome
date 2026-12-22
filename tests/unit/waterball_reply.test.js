// 水球收件匣回覆「最新一位以外的寄件人」（src/js/waterball_reply.js）。
// 畫面照 mbbsd/wmsg.c 的版型寫（讀碼，見檔頭）：
//   一對一模式 ofo_my_write：row 0 `丟<id>:`、row 1 col 29 「 ↑反擊對象↓ 」、row 2 起名單。
//   一般模式：第一下 row 0 `訊息傳過去: `；第二下起 row 1 回顧面板標題、row 2 分頁、
//   row 3 起最近的水球（選中那則行首 `>`）。
import {
  classifyReplyScreen,
  isChatWindowScreen,
  nextReplyStep,
  startWaterballReply,
  MAX_SWITCH_STEPS,
  STEP_TIMEOUT_MS,
} from "../../src/js/waterball_reply";
import { TermBuf } from "../../src/js/term_buf";
import { AnsiParser } from "../../src/js/ansi_parser";
import { u2b } from "../../src/js/string_util";
import { loadBig5Tables } from "./helpers/load_big5_tables";
import { chatWindowRows, chatRoomRows } from "./fixtures/chat_window_rows";

const OFO_LIST = "                             ↑反擊對象↓ ";
const ofo = (id) => [`丟${id}:`, OFO_LIST, "                            > aaa", "                              bbb"];
const firstDefault = () => ["訊息傳過去: ", "", "", "★bbb 二"];
const PANEL_TITLE = "───────訊─息─回─顧──用[Ctrl-R Tab/S-Tab Ctrl-F Ctrl-G]鍵切換───";
const panel = (selectedIdx, senders) => [
  "訊息傳過去: ",
  PANEL_TITLE,
  "  全部   bbb          aaa",
  ...senders.map((id, i) => (i === selectedIdx ? ">" : " ") + id + " 訊息內容" + i),
  "───────────────────────────────────────",
];

describe("classifyReplyScreen", () => {
  test("一對一模式：row 0 的對象", () => {
    expect(classifyReplyScreen(ofo("bbb"))).toEqual({ mode: "ofo", selected: "bbb", panel: false });
  });

  test("一般模式第一下：還沒有回顧面板；對象讀底列 outmsg 的「★id」", () => {
    expect(classifyReplyScreen(firstDefault())).toEqual({ mode: "default", selected: "bbb", panel: false });
    // 底列讀不出 ★（舊版／被別的東西蓋掉）⇒ 對象未知
    expect(classifyReplyScreen(["訊息傳過去: ", "", "", ""])).toEqual({ mode: "default", selected: null, panel: false });
  });

  test("一般模式回顧面板：行首 > 那則的寄件人", () => {
    expect(classifyReplyScreen(panel(1, ["bbb", "aaa", "ccc"]))).toEqual({
      mode: "default",
      selected: "aaa",
      panel: true,
    });
  });

  // 面板只畫到分隔線（wmsg_render_history_section），下面是回覆前的原畫面：文章裡「>id 」開頭的
  // 引文列不可以算成第二個選中（否則認不出 ⇒ 換不到人、逾時收手）。
  test("面板下面原畫面的「>xxx 」引文列不算", () => {
    const rows = [...panel(0, ["bbb", "aaa"]), ">someone 說的話", ">another 引文"];
    expect(classifyReplyScreen(rows)).toEqual({ mode: "default", selected: "bbb", panel: true });
    // 中間夾「To id: …」（自己上一次丟的）也一樣到分隔線為止。
    const withLast = [...panel(1, ["bbb", "aaa"]).slice(0, -1), "To ccc: 上一則", PANEL_TITLE.replace(/./g, "─"), ">x y"];
    expect(classifyReplyScreen(withLast)).toEqual({ mode: "default", selected: "aaa", panel: true });
  });

  test.each([
    ["文章內文剛好有「丟xxx:」但沒有反擊對象名單", ["丟aaa: 這是內文", "作者 someone"]],
    ["一般畫面", ["【主功能表】", "", ""]],
    ["小天使的提示（不是 PROMPT_OFO／PROMPT_TO）", ["問小天使: ", OFO_LIST]],
    ["提示不在行首", [" 訊息傳過去: ", PANEL_TITLE, "", ">aaa x"]],
    ["回顧面板看不到選中的那則", panel(-1, ["bbb", "aaa"])],
    ["兩列都像選中", ["訊息傳過去: ", PANEL_TITLE, "", ">aaa x", ">bbb y"]],
  ])("認不出：%s", (_name, rows) => {
    expect(classifyReplyScreen(rows)).toBeNull();
  });
});

describe("nextReplyStep", () => {
  test("對上了就停手", () => {
    expect(nextReplyStep({ mode: "ofo", selected: "aaa" }, "aaa", "bbb", 1)).toBe("done");
    expect(nextReplyStep({ mode: "default", selected: "aaa", panel: true }, "aaa", "bbb", 2)).toBe("done");
  });

  test("一般模式第一下：讀得出 ★id 就照它判，讀不出才假設是最新一位", () => {
    const first = { mode: "default", selected: null, panel: false };
    expect(nextReplyStep(first, "bbb", "bbb", 0)).toBe("done");
    expect(nextReplyStep(first, "aaa", "bbb", 0)).toBe("next");
    // 使用者剛丟過 ccc（wmsg.c my_write 的 swater_get_slot 把收件人提到 swater[0]）⇒ 第一下指向
    // ccc，不是清單裡最新的寄件人 bbb：照畫面再按，不可以當成對上（不然訊息送給 ccc）。
    const toCcc = { mode: "default", selected: "ccc", panel: false };
    expect(nextReplyStep(toCcc, "bbb", "bbb", 0)).toBe("next");
    expect(nextReplyStep(toCcc, "ccc", "bbb", 0)).toBe("done");
  });

  test("換滿一輪還找不到 ⇒ 停手", () => {
    expect(nextReplyStep({ mode: "ofo", selected: "bbb" }, "aaa", "bbb", MAX_SWITCH_STEPS - 1)).toBe("next");
    expect(nextReplyStep({ mode: "ofo", selected: "bbb" }, "aaa", "bbb", MAX_SWITCH_STEPS)).toBe("stop");
  });

  test("認不出 ⇒ 等（不送鍵）", () => {
    expect(nextReplyStep(null, "aaa", "bbb", 0)).toBe("wait");
  });
});

describe("startWaterballReply", () => {
  function setup() {
    const sent = [];
    const buf = Object.assign(new EventTarget(), { rows: 24, screen: [] });
    buf.getRowText = (i) => buf.screen[i] || "";
    const show = (rows) => {
      buf.screen = rows;
      buf.dispatchEvent(new CustomEvent("screenSettled"));
    };
    const view = { sendKeyAsUser: (k, m) => sent.push(k + (m && m.ctrlKey ? "^" : "")) };
    const ends = [];
    return { buf, view, sent, show, ends, onEnd: (o) => ends.push(o) };
  }

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  test("一般模式：第一下 → 開回顧面板 → 往舊的選到 aaa 為止", () => {
    const t = setup();
    startWaterballReply({ buf: t.buf, view: t.view }, "aaa", "bbb", { onEnd: t.onEnd });
    expect(t.sent).toEqual(["r^"]);
    t.show(firstDefault());
    expect(t.sent).toHaveLength(2);
    t.show(panel(0, ["bbb", "ccc", "aaa"]));
    t.show(panel(1, ["bbb", "ccc", "aaa"]));
    t.show(panel(2, ["bbb", "ccc", "aaa"]));
    expect(t.sent).toHaveLength(4);
    expect(t.ends).toEqual(["done"]);
    // 結束後不再理畫面
    t.show(panel(0, ["bbb", "ccc", "aaa"]));
    expect(t.sent).toHaveLength(4);
  });

  test("一對一模式：換到對象為止", () => {
    const t = setup();
    startWaterballReply({ buf: t.buf, view: t.view }, "ccc", "aaa", { onEnd: t.onEnd });
    t.show(ofo("aaa"));
    t.show(ofo("bbb"));
    t.show(ofo("ccc"));
    expect(t.sent).toEqual(["r^", "r^", "r^"]);
    expect(t.ends).toEqual(["done"]);
  });

  test("按下第一下時先停一次舊畫面（好讀切原生鏡像）：不送鍵，等 PTT 的回應", () => {
    const t = setup();
    startWaterballReply({ buf: t.buf, view: t.view }, "aaa", "bbb", { onEnd: t.onEnd });
    t.show(["作者 someone 看板 Test", "標題 hello"]);
    expect(t.sent).toEqual(["r^"]);
    t.show(ofo("aaa"));
    expect(t.ends).toEqual(["done"]);
  });

  test("一直認不出（例如小天使提示）⇒ 逾時收手，一個鍵都不多送", () => {
    const t = setup();
    startWaterballReply({ buf: t.buf, view: t.view }, "aaa", "bbb", { onEnd: t.onEnd });
    t.show(["問小天使: ", OFO_LIST]);
    vi.advanceTimersByTime(STEP_TIMEOUT_MS);
    expect(t.ends).toEqual(["timeout"]);
    expect(t.sent).toEqual(["r^"]);
  });

  test("對象不在名單裡（離線、超過回顧則數）⇒ 換滿一輪就停手", () => {
    const t = setup();
    startWaterballReply({ buf: t.buf, view: t.view }, "zzz", "aaa", { onEnd: t.onEnd });
    for (let i = 0; i < 20 && !t.ends.length; i++) t.show(ofo(i % 2 ? "bbb" : "aaa"));
    expect(t.ends).toEqual(["stop"]);
    expect(t.sent).toHaveLength(MAX_SWITCH_STEPS + 1);
  });

  test("按了沒有反應（名單只有一人時 ofo_switch_user 不重畫）⇒ 逾時收手", () => {
    const t = setup();
    startWaterballReply({ buf: t.buf, view: t.view }, "aaa", "bbb", { onEnd: t.onEnd });
    t.show(ofo("bbb"));
    expect(t.sent).toHaveLength(2);
    vi.advanceTimersByTime(STEP_TIMEOUT_MS);
    expect(t.ends).toEqual(["timeout"]);
    expect(t.sent).toHaveLength(2);
  });

  test("cancel：之後的畫面不再送鍵", () => {
    const t = setup();
    const cancel = startWaterballReply({ buf: t.buf, view: t.view }, "aaa", "bbb", { onEnd: t.onEnd });
    cancel();
    t.show(ofo("bbb"));
    expect(t.sent).toEqual(["r^"]);
    expect(t.ends).toEqual(["cancel"]);
  });
});

// upstream d5d1a74 起 ^R 開的是 chat.c 的全螢幕訊息視窗（版型照 chat.c 的 msg_ui_header／msg_ui_top_bar／
// msg_ui_footer 寫）：row 0「聊天訊息 … tester → <id>」、row 1 分頁列、底列 footer。一般模式換人是 Tab
// （視窗裡再按 ^R 在對象分頁上什麼都不做），一對一選人（UF_CHAT_OFO）是 ^R。
const CHAT_FOOTER = " 聊天訊息  (Tab/S-Tab)切換對象 (PgUp/PgDn)回顧 (^Z)說明         (^C/空行)離開";
const CHAT_OFO_FOOTER = " 聊天訊息  (^R/↓)下一位 (^T/↑)上一位 (Enter)開始輸入            (←/^C)離開   ";
const chatTabs = (ids, sel) =>
  (sel < 0 ? "[全部] " : " 全部  ") + ids.map((id, i) => (i === sel ? `[${id}]` : ` ${id}* `)).join(" ");
const chatWin = (ids, sel, ofoMode) => {
  const rows = Array(24).fill("");
  rows[0] = ` 聊天訊息  tester → ${sel < 0 ? `全部 (${ids.length} 位對象)` : ids[sel]}`;
  rows[1] = chatTabs(ids, sel);
  rows[2] = "09:06 carol: 第三顆水球";
  rows[21] = "──────────────────────────────  ^Z 說明 ^C 離開   ";
  rows[22] = sel < 0 ? "無對話對象: " : `傳給${ids[sel]}:`;
  rows[23] = ofoMode ? CHAT_OFO_FOOTER : CHAT_FOOTER;
  return rows;
};

describe("chat.c 訊息視窗（d5d1a74 起）", () => {
  test("認得出選中的對象分頁；一對一選人時標 ofo", () => {
    expect(classifyReplyScreen(chatWin(["carol", "bob"], 0, false))).toEqual({
      mode: "chat",
      selected: "carol",
      panel: false,
      ofo: false,
    });
    expect(classifyReplyScreen(chatWin(["carol", "bob"], 1, true))).toEqual({
      mode: "chat",
      selected: "bob",
      panel: false,
      ofo: true,
    });
    // 有未讀的分頁是 [id*]
    const unread = chatWin(["carol", "bob"], 0, false);
    unread[1] = " 全部  [carol*]  bob* ";
    expect(classifyReplyScreen(unread).selected).toBe("carol");
  });

  test("停在「全部」分頁 ⇒ 沒有對象，要換", () => {
    const s = classifyReplyScreen(chatWin(["carol", "bob"], -1, false));
    expect(s).toEqual({ mode: "chat", selected: null, panel: false, ofo: false });
    expect(nextReplyStep(s, "carol", "carol", 1)).toBe("next");
  });

  test("分頁列讀不懂（兩格都像選中）⇒ 認不出", () => {
    const rows = chatWin(["carol", "bob"], 0, false);
    rows[1] = " 全部  [carol]  [bob] ";
    expect(classifyReplyScreen(rows)).toBe(null);
  });

  test("只有標題像、沒有分頁列與 footer ⇒ 不是訊息視窗（交給舊版判斷）", () => {
    expect(classifyReplyScreen([" 聊天訊息  tester → carol", "", "", ""])).toBe(null);
  });

  test("一般模式：第一下 ^R 打開，之後送 Tab 換到對象為止（不是 ^R：在對象分頁上 ^R 沒反應）", () => {
    const sent = [];
    const buf = Object.assign(new EventTarget(), { rows: 24, screen: [] });
    buf.getRowText = (i) => buf.screen[i] || "";
    const show = (rows) => {
      buf.screen = rows;
      buf.dispatchEvent(new CustomEvent("screenSettled"));
    };
    const view = { sendKeyAsUser: (k, m) => sent.push(k + (m && m.ctrlKey ? "^" : "")) };
    const ends = [];
    startWaterballReply({ buf, view }, "alice", "carol", { onEnd: (o) => ends.push(o) });
    const ids = ["carol", "bob", "alice"];
    show(chatWin(ids, 0, false));
    show(chatWin(ids, 1, false));
    show(chatWin(ids, 2, false));
    expect(sent).toEqual(["r^", "Tab", "Tab"]);
    expect(ends).toEqual(["done"]);
  });

  test("一對一選人：換人送 ^R", () => {
    const sent = [];
    const buf = Object.assign(new EventTarget(), { rows: 24, screen: [] });
    buf.getRowText = (i) => buf.screen[i] || "";
    const view = { sendKeyAsUser: (k, m) => sent.push(k + (m && m.ctrlKey ? "^" : "")) };
    const ends = [];
    startWaterballReply({ buf, view }, "bob", "carol", { onEnd: (o) => ends.push(o) });
    for (const sel of [0, 1]) {
      buf.screen = chatWin(["carol", "bob"], sel, true);
      buf.dispatchEvent(new CustomEvent("screenSettled"));
    }
    expect(sent).toEqual(["r^", "r^"]);
    expect(ends).toEqual(["done"]);
  });
});

// 送出換人的鍵之後、PTT 還沒回應時，畫面可能為了別的事再停一次（來了別人的訊息只重畫分頁列與歷史、
// 一頁分兩包隔超過 SETTLE_MS）。還是按下前那個對象 ⇒ 那不是回應，再送一下會多換一位、回錯人。
describe("換人途中同一個對象的畫面多停幾次 ⇒ 不多送鍵", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function run(target, latest) {
    const sent = [];
    const ends = [];
    const buf = Object.assign(new EventTarget(), { rows: 24, screen: [] });
    buf.getRowText = (i) => buf.screen[i] || "";
    const view = { sendKeyAsUser: (k, m) => sent.push(k + (m && m.ctrlKey ? "^" : "")) };
    startWaterballReply({ buf, view }, target, latest, { onEnd: (o) => ends.push(o) });
    const show = (rows) => {
      buf.screen = rows;
      buf.dispatchEvent(new CustomEvent("screenSettled"));
    };
    return { sent, ends, show };
  }

  test("訊息視窗（Tab）：歷史多一則、分頁重排、未讀標記變了都還是同一個對象", () => {
    const t = run("alice", "carol");
    t.show(chatWin(["carol", "bob", "alice"], 0, false));
    expect(t.sent).toEqual(["r^", "Tab"]);
    const more = chatWin(["carol", "bob", "alice"], 0, false);
    more[3] = "09:07 carol: 又一則";
    t.show(more);
    t.show(chatWin(["dave", "carol", "bob", "alice"], 1, false)); // 新來訊的人排到最前面
    expect(t.sent).toEqual(["r^", "Tab"]);
    t.show(chatWin(["dave", "carol", "bob", "alice"], 2, false));
    expect(t.sent).toEqual(["r^", "Tab", "Tab"]);
    t.show(chatWin(["dave", "carol", "bob", "alice"], 3, false));
    expect(t.ends).toEqual(["done"]);
    expect(t.sent).toHaveLength(3);
  });

  test("訊息視窗停在「全部」：同一幀再停一次也不多送", () => {
    const t = run("carol", "carol");
    t.show(chatWin(["carol", "bob"], -1, false));
    t.show(chatWin(["carol", "bob"], -1, false));
    expect(t.sent).toEqual(["r^", "Tab"]);
    t.show(chatWin(["carol", "bob"], 0, false));
    expect(t.ends).toEqual(["done"]);
  });

  test("訊息視窗一對一選人（^R）", () => {
    const t = run("alice", "carol");
    const ids = ["carol", "bob", "alice"];
    t.show(chatWin(ids, 0, true));
    t.show(chatWin(ids, 0, true));
    expect(t.sent).toEqual(["r^", "r^"]);
    t.show(chatWin(ids, 1, true));
    t.show(chatWin(ids, 1, true));
    expect(t.sent).toEqual(["r^", "r^", "r^"]);
    t.show(chatWin(ids, 2, true));
    expect(t.ends).toEqual(["done"]);
  });

  test("舊版一對一名單（^R）", () => {
    const t = run("ccc", "aaa");
    t.show(ofo("aaa"));
    t.show(ofo("aaa"));
    expect(t.sent).toEqual(["r^", "r^"]);
    t.show(ofo("bbb"));
    t.show(ofo("ccc"));
    expect(t.ends).toEqual(["done"]);
    expect(t.sent).toHaveLength(3);
  });

  test("舊版一般模式：回顧面板還沒開、選中的那則還沒動，都不多送", () => {
    const t = run("aaa", "bbb");
    t.show(firstDefault());
    t.show(firstDefault());
    expect(t.sent).toEqual(["r^", "r^"]);
    t.show(panel(0, ["bbb", "ccc", "aaa"]));
    t.show(panel(0, ["bbb", "ccc", "aaa"]));
    expect(t.sent).toHaveLength(3);
    t.show(panel(1, ["bbb", "ccc", "aaa"]));
    t.show(panel(2, ["bbb", "ccc", "aaa"]));
    expect(t.ends).toEqual(["done"]);
    expect(t.sent).toHaveLength(4);
  });

  // 回顧面板一則一列、分頁以連線（userid＋pid）為單位 ⇒ 換過去的下一格可能是同一個 id。
  test("換到同一個 id 的下一格算有回應，要繼續換", () => {
    const old = run("aaa", "bbb");
    old.show(panel(0, ["bbb", "bbb", "aaa"]));
    old.show(panel(1, ["bbb", "bbb", "aaa"]));
    old.show(panel(2, ["bbb", "bbb", "aaa"]));
    expect(old.sent).toHaveLength(3);
    expect(old.ends).toEqual(["done"]);

    const chat = run("alice", "carol");
    const ids = ["carol", "carol", "alice"];
    chat.show(chatWin(ids, 0, false));
    chat.show(chatWin(ids, 1, false));
    chat.show(chatWin(ids, 2, false));
    expect(chat.sent).toEqual(["r^", "Tab", "Tab"]);
    expect(chat.ends).toEqual(["done"]);
  });

  test("一直是同一個對象（只有一個人）⇒ 照舊由逾時收手，不多送", () => {
    for (const frame of [chatWin(["carol"], 0, true), ofo("carol")]) {
      const t = run("zzz", "carol");
      for (let i = 0; i < 5; ++i) t.show(frame);
      expect(t.sent).toEqual(["r^", "r^"]);
      expect(t.ends).toEqual([]);
      vi.advanceTimersByTime(STEP_TIMEOUT_MS);
      expect(t.ends).toEqual(["timeout"]);
      expect(t.sent).toHaveLength(2);
    }
  });
});

// 滑鼠與機器代送鍵的守門（term_buf.isPromptPending）用的認法。
describe("isChatWindowScreen：chat.c 的透明輸入欄畫面", () => {
  beforeAll(() => loadBig5Tables());

  test("訊息視窗（一般／一對一／全部分頁／回顧模式）與聊天室都認得", () => {
    expect(isChatWindowScreen(chatWindowRows())).toBe(true);
    expect(isChatWindowScreen(chatWin(["carol", "bob"], 1, true))).toBe(true);
    expect(isChatWindowScreen(chatWin(["carol", "bob"], -1, false))).toBe(true);
    const scrolled = chatWindowRows();
    scrolled[21] = "─".repeat(20) + " [回顧模式: 往上 9 筆，PgDn 回最新] ";
    expect(isChatWindowScreen(scrolled)).toBe(true);
    expect(isChatWindowScreen(chatRoomRows())).toBe(true);
  });

  test("底列被來訊通知／vmsg 蓋掉也認得（輸入欄還在）", () => {
    for (const last of ["★bob 你好", " ◆ 對方不接受訊息。                [按任意鍵繼續]", ""]) {
      const rows = chatWindowRows();
      rows[23] = last;
      expect(isChatWindowScreen(rows), last).toBe(true);
    }
  });

  // chat.c#chat_ui_chatroom 同樣是 VGET_TRANSPARENT；exit_on_empty 為 false，但 ↑ 叫回輸入歷史後 ⏎
  // 就把以前打過的字講給整個聊天室聽。從選單進來 pageState 黏著 1。
  test("聊天室：整幀點不下去", () => {
    const buf = new TermBuf(80, 24);
    buf.setView({
      update() {},
      updateCursorPos() {},
      refreshCursorVisibility() {},
      applyCursorHighlight() {},
      blinkOn: false,
      mouseEdgePaging: true,
    });
    const body = chatRoomRows()
      .map((t, y) => `\x1b[${y + 1};1H${t}`)
      .join("");
    new AnsiParser(buf).feed(u2b(body + "\x1b[23;11H"));
    buf.notify();
    clearTimeout(buf.timerUpdate);
    clearTimeout(buf._settleTimer);
    buf.useMouseBrowsing = true;
    for (const pageState of [1, 2]) {
      buf.pageState = pageState;
      for (let y = 0; y < buf.rows; ++y)
        expect(buf._resolveMouseRegionAt(40, y).action, `pageState ${pageState} row ${y}`).toBe("none");
    }
    expect(buf.isPromptPending()).toBe(true);
    expect(buf.isCursorOnInputField()).toBe(false); // 輸入小幫手、貼上、功能鍵的判準不變
  });
});
