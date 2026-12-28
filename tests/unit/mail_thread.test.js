// 跟同一個人的信排成一串（js/mail_thread.js）。鎖：對方的信跟讀過的內文對得上、自己寄的從草稿來、照時間排；
// 列出來不送鍵；沒打開過的在畫面上直接打開、編號對不上就停；不在畫面上走搜尋作者；斷線、關掉開關就清掉。
import { MailThread, buildThread, mailBody, mailTime, rowDay } from "../../src/js/mail_thread";
import { PAGE_STATE } from "../../src/js/screen_model";

const taiwan = (iso) => Date.parse(iso + "+08:00");
const NOW = taiwan("2026-12-28T15:00:00");
const prefs = vi.hoisted(() => ({ enableMailThread: true }));
vi.mock("../../src/js/pref_storage", async (orig) => ({ ...(await orig()), readEffectivePrefs: () => prefs }));
const drafts = vi.hoisted(() => ({ list: [] }));
vi.mock("../../src/js/compose_drafts", () => ({ readDrafts: () => drafts.list }));

const HEADER = "  編號    日 期 作  者          信  件  標  題";
const FOOTER = " 郵件選單  (R)回信 (x)轉寄 (d/D)刪信 (^P)寄發新信                       (←)離開 ";
const mailRow = (num, date, who, title, { mark = " ", cursor = false } = {}) =>
  `${cursor ? ">" : " "}${String(num).padStart(5)} ${mark} ${date} ${who.padEnd(15)} ${title}`;
const LIST = [
  "【郵件選單】", "[→]讀信", HEADER,
  mailRow(1, "12/27", "alice", "◇ 週末"),
  mailRow(2, "12/28", "bob", "◇ 別人的信", { cursor: true }),
  mailRow(3, "12/28", "alice", "R: 海邊", { mark: "+" }),
];
const READING = [
  " 作者  alice (愛麗絲)", " 標題  週末", " 時間  Sun Dec 27 20:10:00 2026", "─".repeat(39),
  "", "一起去海邊嗎", "幾點都可以", "", "--", "※ 發信站: 批踢踢實業坊(ptt.cc)",
];

function make(rows = LIST) {
  const sent = [];
  const hints = [];
  const buf = {
    rows: 24, cols: 80, pageState: PAGE_STATE.MENU, pageLines: [], screen: rows,
    getRowText: (y, a, b, lines) => (lines ? lines[y] : y === 23 ? FOOTER : buf.screen[y] || ""),
    isMailListScreen: () => buf.pageState === PAGE_STATE.MENU,
    pagerContext: () => "mail",
    isPromptPending: () => false,
    addEventListener: (_, fn) => (buf.settle = fn),
  };
  const queue = { enqueue: (c) => sent.push(c) };
  const core = {
    buf, commandQueue: queue, view: { flashListHint: (t) => hints.push(t) },
    easyReading: { _enterFunctionMode: vi.fn() }, composePage: { openNewMail: vi.fn(() => true) },
  };
  const t = new MailThread(core, () => NOW);
  return { t, buf, core, sent, hints };
}
const read = (h, rows = READING) => {
  h.buf.pageState = PAGE_STATE.READING;
  h.buf.pageLines = rows;
  h.buf.settle();
};

beforeEach(() => {
  prefs.enableMailThread = true;
  drafts.list = [];
});

test("一串：只有這個人的；讀過的有內文、沒讀過的只有標題；自己寄的照時間插在中間", () => {
  const h = make();
  h.buf.settle();
  read(h);
  drafts.list = [
    { id: "d1", title: "Re: 週末", body: "好啊，幾點", postedAt: taiwan("2026-12-27T21:00:00"), mail: { to: "Alice" } },
    { id: "d2", title: "還沒寄", body: "x", postedAt: 0, mail: { to: "alice" } },
    { id: "d3", title: "給別人", body: "x", postedAt: NOW, mail: { to: "bob" } },
    { id: "d4", title: "文章", body: "x", postedAt: NOW },
  ];
  expect(h.t.open("alice")).toBe(true);
  expect(h.t.state.items.map((i) => [i.mine, i.title, i.text])).toEqual([
    [false, "週末", "一起去海邊嗎\n幾點都可以"],
    [true, "Re: 週末", "好啊，幾點"],
    [false, "Re: 海邊", null],
  ]);
  expect(h.sent).toEqual([]);
});

test("讀過但沒在信箱列表看過的也列；同標題不同天不會拿錯內文", () => {
  const seen = [{ key: "a", author: "alice", date: "12/26", kind: "normal", title: "週末", num: 1 }];
  const mail = { to: "alice", title: "週末", time: "Sun Dec 27 20:10:00 2026" };
  const items = buildThread("alice", { seen, read: [{ mail, rows: () => READING }], drafts: [], now: NOW });
  expect(items.map((i) => i.text)).toEqual([null, "一起去海邊嗎\n幾點都可以"]);
});

test("列上放不下的標題（結尾 …）跟讀過的對得上", () => {
  const seen = [{ key: "a", author: "alice", date: "12/27", kind: "reply", title: "很長很長的…", num: 1 }];
  const mail = { to: "alice", title: "Re: 很長很長的標題在這裡", time: "Sun Dec 27 20:10:00 2026" };
  const items = buildThread("alice", { seen, read: [{ mail, rows: () => READING }], drafts: [], now: NOW });
  expect(items).toHaveLength(1);
  expect(items[0].title).toBe("Re: 很長很長的標題在這裡");
});

test("rowDay：比今天晚的日期是去年的；mailBody：沒有發信站也收得乾淨", () => {
  expect(rowDay("12/28", NOW)).toBe(taiwan("2026-12-28T00:00:00"));
  expect(rowDay("12/31", NOW)).toBe(taiwan("2025-12-31T00:00:00"));
  expect(rowDay(" 1/01", taiwan("2027-01-01T01:00:00"))).toBe(taiwan("2027-01-01T00:00:00"));
  expect(mailTime("Sun Dec 27 20:10:00 2026")).toBe(taiwan("2026-12-27T20:10:00"));
  expect(mailBody(["a", "b", "c", "─".repeat(39), "", "只有一行  ", ""])).toBe("只有一行");
});

test("選單對象：信箱那一列的寄件人、正在讀的信；站外的信、別的畫面沒有", () => {
  const h = make([...LIST, mailRow(4, "12/28", "foo@bar.com", "◇ 站外")]);
  expect(h.t.targetAt(3)).toBe("alice");
  expect(h.t.targetAt(6)).toBe(null);
  expect(h.t.targetAt(2)).toBe(null);
  read(h);
  expect(h.t.targetAt(null)).toBe("alice");
  h.buf.pagerContext = () => null;
  expect(h.t.targetAt(3)).toBe(null);
});

test("沒打開過的：在畫面上 ⇒ 跳到那一列，對得上才打開", () => {
  const h = make();
  h.buf.settle();
  h.t.open("alice");
  h.t.openMail(h.t.state.items.at(-1).key);
  expect(h.t.state.open).toBe(false);
  expect(h.sent.map((c) => c.keys)).toEqual(["3\r"]);
  expect(h.sent[0].expect()).toBe(false); // 游標還在 2
  h.buf.screen = LIST.map((r) => r.replace(/^>/, " ")).map((r) => (r.includes("海邊") ? ">" + r.slice(1) : r));
  expect(h.sent[0].expect()).toBe(true);
  h.sent[0].onDone();
  expect(h.sent[1].keys).toBe("\r");
});

test("編號對不上（刪過信）⇒ 停在那裡，不送 Enter", () => {
  const h = make();
  h.buf.settle();
  h.t.open("alice");
  h.t.openMail(h.t.state.items.at(-1).key);
  h.sent[0].onFail();
  expect(h.sent).toHaveLength(1);
  expect(h.hints).toHaveLength(1);
});

test("不在畫面上 ⇒ 用 PTT 的搜尋作者；正在讀信先離開，回到信箱才接著送", async () => {
  vi.useFakeTimers();
  const h = make();
  h.buf.settle();
  read(h);
  h.t.open("alice");
  h.t.find();
  expect(h.sent.map((c) => c.keys)).toEqual(["\x1b[D"]);
  expect(h.sent[0].expect()).toBe(false);
  h.buf.pageState = PAGE_STATE.MENU;
  expect(h.sent[0].expect()).toBe(true);
  h.sent[0].onDone();
  vi.runAllTimers();
  expect(h.sent[1].keys).toBe("a");
  vi.useRealTimers();
});

test("寫信給他：關掉這一頁、開寫信頁", () => {
  const h = make();
  h.t.open("alice");
  expect(h.t.write()).toBe(true);
  expect(h.t.state.open).toBe(false);
  expect(h.core.composePage.openNewMail).toHaveBeenCalledWith("alice");
});

test("斷線、關掉開關 ⇒ 看過的信都清掉", () => {
  const h = make();
  h.buf.settle();
  read(h);
  h.t.clear();
  h.t.open("alice");
  expect(h.t.state.items).toEqual([]);
  h.t.close();
  read(h);
  prefs.enableMailThread = false;
  h.buf.settle();
  expect(h.t.targetAt(3)).toBe(null);
  prefs.enableMailThread = true;
  h.t.open("alice");
  expect(h.t.state.items).toEqual([]);
});
