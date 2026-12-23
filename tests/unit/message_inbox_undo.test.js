// 清空水球收件匣的「復原」（js/message_inbox.js#clearByUser／undoClear；小卡的畫面在
// message_inbox_ui.test.jsx）。鎖的症狀：
//   1. 「清空」按錯就救不回來 ⇒ 10 秒內可以放回來，鈴鐺跟著回來；過了就真的沒了。
//   2. 這 10 秒內收到的水球不可以被蓋掉，順序照時間，總數不超過 INBOX_LIMIT。
//   3. 上一次連線的水球不可以帶到下一次；設定關掉後也不可以再放回來。
import { MessageInbox, mergeCleared, INBOX_LIMIT } from "../../src/js/message_inbox";
import { UNDO_MS } from "../../src/js/blacklist_undo";
import { DEFAULT_PREFS, writeValues } from "../../src/js/pref_storage";
import { u2b } from "../../src/js/string_util";
import { loadBig5Tables } from "./helpers/load_big5_tables";

beforeAll(() => loadBig5Tables());

const wire = (from, msg) => u2b("\x1b[1;33;46m★" + from + "\x1b[0;1;37;45m " + msg + " \x1b[m");
const froms = (inbox) => inbox.state.items.map((i) => i.from);

let inbox;
// 收兩則、打開看過、按「清空」。
beforeEach(() => {
  vi.useFakeTimers();
  inbox = new MessageInbox({});
  inbox.noteData(wire("aaa", "一"));
  vi.advanceTimersByTime(1000);
  inbox.noteData(wire("bbb", "二"));
  inbox.setOpen(true);
  inbox.clearByUser();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("馬上清掉；復原放回原本的內容、時間與順序，都是看過的", () => {
  expect(inbox.state).toEqual({ items: [], unread: 0, open: false, cleared: 2 });
  vi.advanceTimersByTime(3000);
  inbox.undoClear();
  expect(froms(inbox)).toEqual(["bbb", "aaa"]);
  expect(inbox.state.items[0].at - inbox.state.items[1].at).toBe(1000);
  expect(inbox.state).toMatchObject({ unread: 0, open: false, cleared: 0 });
});

test("10 秒到 ⇒ 不能再復原；✕ 也一樣，都不動現在的清單", () => {
  vi.advanceTimersByTime(UNDO_MS - 1);
  expect(inbox.state.cleared).toBe(2);
  inbox.noteData(wire("ccc", "三"));
  vi.advanceTimersByTime(1);
  expect(inbox.state.cleared).toBe(0);
  inbox.undoClear();
  expect(froms(inbox)).toEqual(["ccc"]);

  inbox.clearByUser();
  inbox.dismissCleared();
  inbox.undoClear();
  expect(inbox.state).toMatchObject({ items: [], cleared: 0 });
});

test("期間新收到的留著、排在前面，未讀只算新的", () => {
  inbox.noteData(wire("ccc", "三"));
  inbox.noteData(wire("ddd", "四"));
  inbox.undoClear();
  expect(froms(inbox)).toEqual(["ddd", "ccc", "bbb", "aaa"]);
  expect(inbox.state.unread).toBe(2);
});

test("期間 ^L 把剛清掉的那則再畫一次 ⇒ 復原後不會有兩則一樣的，也不算未讀", () => {
  inbox.noteData(wire("bbb", "二"));
  inbox.noteData(wire("ccc", "三"));
  inbox.undoClear();
  expect(froms(inbox)).toEqual(["ccc", "bbb", "aaa"]);
  expect(inbox.state.unread).toBe(1);
});

test("期間又來一封新信 ⇒ 兩則新信提示都留（不當成重畫）", () => {
  const mail = (id, at) => ({ id, kind: "mail", from: "", text: "你有新信件", at });
  expect(mergeCleared([mail(2, 5000)], 1, [mail(1, 1000)])).toEqual({
    items: [mail(2, 5000), mail(1, 1000)],
    unread: 1,
  });
});

test("合起來超過 INBOX_LIMIT ⇒ 留最新的", () => {
  for (let i = 0; i < INBOX_LIMIT - 1; i++) inbox.noteData(wire("u" + i, "m" + i));
  inbox.undoClear();
  expect(inbox.state.items).toHaveLength(INBOX_LIMIT);
  expect(froms(inbox).slice(-2)).toEqual(["u0", "bbb"]);
});

test("10 秒內又清空一次 ⇒ 兩次的都救得回來，重新計時", () => {
  vi.advanceTimersByTime(UNDO_MS - 1000);
  inbox.noteData(wire("ccc", "三"));
  inbox.clearByUser();
  expect(inbox.state.cleared).toBe(3);
  vi.advanceTimersByTime(UNDO_MS - 1000);
  inbox.undoClear();
  expect(froms(inbox)).toEqual(["ccc", "bbb", "aaa"]);
});

test("斷線 ⇒ 小卡一起收，復原不了，下一次連線的清單是乾淨的", () => {
  inbox.reset();
  expect(inbox.state.cleared).toBe(0);
  inbox.undoClear();
  expect(inbox.state.items).toEqual([]);
  // 斷線清掉的本來就不留。
  inbox.noteData(wire("ccc", "三"));
  inbox.reset();
  expect(inbox.state.cleared).toBe(0);
});

test("使用中關掉設定 ⇒ 下一包資料進來時小卡一起收（清單已經是空的也要收）", () => {
  const store = new Map();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
  });
  writeValues({ ...DEFAULT_PREFS, enableMessageInbox: false });
  inbox.noteData("x");
  expect(inbox.state.cleared).toBe(0);
  inbox.undoClear();
  expect(inbox.state.items).toEqual([]);
});
