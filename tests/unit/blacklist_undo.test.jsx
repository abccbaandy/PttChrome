// @unit-env browser
// 加入黑名單、加入或取消關注後的「復原」小卡（js/blacklist_undo.js、components/BlacklistUndo）。
//
// 鎖的症狀：
//   1. 點錯加入黑名單，那個人的東西無聲消失、不知道藏了誰 ⇒ 要跳卡寫出名字，按「復原」拿掉那一筆。
//   2. 復原只刪那一筆，不可以把這段時間內別處（設定頁、雲端同步）的改動蓋回去。
//   3. 從名片加關注，畫面上沒有任何回應、不知道有沒有加進去 ⇒ 也跳卡，復原拿掉那一筆。
//      取消關注（列上的顏色消失、「只看關注」少一列）⇒ 跳卡，「復原」＝把那一行加回目前的名單。
//   4. 卡片不是 modal：不搶焦點、滑鼠事件不進終端機、不靠捲動或按鍵收掉。
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { BlacklistUndoCard } from "../../src/components/BlacklistUndo";
import {
  quickAddBlacklist,
  quickRemoveFollow,
} from "../../src/components/ContextMenu";
import {
  BlacklistUndo,
  UNDO_MS,
  isUndoCardTarget,
} from "../../src/js/blacklist_undo";
import {
  readValuesWithDefault,
  writeValues,
} from "../../src/js/pref_storage";
import { i18n, setupI18n } from "../../src/js/i18n";

beforeAll(() => setupI18n());

let app;
let applied;
const prefs = () => readValuesWithDefault();
const setPrefs = (patch) => writeValues({ ...prefs(), ...patch });
const mount = () => render(<BlacklistUndoCard pttchrome={app} />).container;
const card = () => document.getElementById("blacklistUndo");
const undoButton = () => card().querySelector(".undoCardButton");
const add = (key, entry) => act(() => quickAddBlacklist(app, key, entry));
const unfollow = (key, entry) =>
  act(() => quickRemoveFollow(app, key, entry));

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
  applied = [];
  app = { onValuesPrefChange: (v) => applied.push(v) };
  app.blacklistUndo = new BlacklistUndo(app);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  localStorage.clear();
});

test("加作者 ⇒ 跳卡寫出帳號；復原只拿掉這一筆，並走同一條存檔管線", () => {
  setPrefs({ blacklist: "oldguy" });
  mount();
  expect(card()).toBeNull();
  add("blacklist", "fish770130");
  expect(card().textContent).toContain("fish770130");
  expect(card().textContent).toContain(i18n("blacklistUndo_hint"));
  expect(prefs().blacklist).toBe("oldguy\nfish770130");

  fireEvent.click(undoButton());
  expect(card()).toBeNull();
  expect(prefs().blacklist).toBe("oldguy");
  expect(applied.map((v) => v.blacklist)).toEqual([
    "oldguy\nfish770130",
    "oldguy",
  ]);
});

test("復原從目前的名單刪：卡片還在時別處加的人、改的設定都留著", () => {
  mount();
  add("blacklist", "wrongguy");
  setPrefs({ blacklist: "wrongguy\nfromcloud", followList: "friend" });
  fireEvent.click(undoButton());
  expect(prefs().blacklist).toBe("fromcloud");
  expect(prefs().followList).toBe("friend");
});

test("這段時間內已經在別處刪掉 ⇒ 復原只收卡，不再存一次", () => {
  mount();
  add("blacklist", "wrongguy");
  setPrefs({ blacklist: "" });
  fireEvent.click(undoButton());
  expect(card()).toBeNull();
  expect(applied.length).toBe(1);
});

test("標題關鍵字也有卡片，復原只動標題名單", () => {
  setPrefs({ blacklist: "someone", titleBlacklist: "公告" });
  mount();
  add("titleBlacklist", "[閒聊] $& 標題 ");
  expect(card().textContent).toContain("「[閒聊] $& 標題」");
  fireEvent.click(undoButton());
  expect(prefs().titleBlacklist).toBe("公告");
  expect(prefs().blacklist).toBe("someone");
});

test("加關注（作者、標題）⇒ 跳卡寫「已關注」；復原只拿掉那一筆", () => {
  setPrefs({ followList: "old", blacklist: "someone" });
  mount();
  add("followList", "friend");
  expect(card().textContent).toContain(
    i18n("blacklistUndo_followAuthor").replace("{name}", "friend"),
  );
  expect(card().textContent).not.toContain(i18n("blacklistUndo_hint"));
  fireEvent.click(undoButton());
  expect(card()).toBeNull();
  expect(prefs().followList).toBe("old");
  expect(prefs().blacklist).toBe("someone");

  add("followTitleList", "Holo");
  expect(card().textContent).toContain(
    i18n("blacklistUndo_followTitle").replace("{name}", "Holo"),
  );
  fireEvent.click(undoButton());
  expect(prefs().followTitleList).toBe("");
});

test("本來就在名單裡 ⇒ 不跳卡", () => {
  setPrefs({ blacklist: "already", followList: "friend" });
  mount();
  add("blacklist", "Already");
  add("followList", "Friend");
  expect(card()).toBeNull();
  expect(applied).toEqual([]);
});

test("取消關注作者 ⇒ 跳卡；復原放回原本的位置與寫法", () => {
  setPrefs({ followList: "first\nFriend\nlast", blacklist: "someone" });
  mount();
  unfollow("followList", "FRIEND");
  expect(prefs().followList).toBe("first\nlast");
  expect(card().textContent).toContain(
    i18n("blacklistUndo_unfollowAuthor").replace("{name}", "FRIEND"),
  );
  expect(card().textContent).not.toContain(i18n("blacklistUndo_hint"));
  fireEvent.click(undoButton());
  expect(card()).toBeNull();
  expect(prefs().followList).toBe("first\nFriend\nlast");
  expect(prefs().blacklist).toBe("someone");
  expect(applied.map((v) => v.followList)).toEqual([
    "first\nlast",
    "first\nFriend\nlast",
  ]);
});

test("取消關注標題 ⇒ 卡上寫出關鍵字；復原前別處的改動都留著", () => {
  setPrefs({ followTitleList: "Holo\n心得", followList: "friend" });
  mount();
  unfollow("followTitleList", "Holo");
  expect(card().textContent).toContain("「Holo」");
  setPrefs({ followTitleList: "心得\n雲端加的", followList: "" });
  fireEvent.click(undoButton());
  expect(prefs().followTitleList).toBe("Holo\n心得\n雲端加的");
  expect(prefs().followList).toBe("");
});

test("取消後別處已經加回來 ⇒ 復原只收卡；名單裡本來就沒有 ⇒ 不存也不跳卡", () => {
  setPrefs({ followList: "friend" });
  mount();
  unfollow("followList", "nobody");
  expect(card()).toBeNull();
  expect(applied).toEqual([]);
  unfollow("followList", "friend");
  setPrefs({ followList: "other\nfriend" });
  fireEvent.click(undoButton());
  expect(card()).toBeNull();
  expect(prefs().followList).toBe("other\nfriend");
  expect(applied.length).toBe(1);
});

test("10 秒後自己收；連續加 ⇒ 換成最新那筆並重新計時", () => {
  mount();
  add("blacklist", "first");
  act(() => vi.advanceTimersByTime(UNDO_MS - 1000));
  expect(card()).not.toBeNull();
  add("blacklist", "second");
  act(() => vi.advanceTimersByTime(UNDO_MS - 1000));
  expect(card().textContent).toContain("second");
  expect(card().textContent).not.toContain("first");
  act(() => vi.advanceTimersByTime(1000));
  expect(card()).toBeNull();
  expect(prefs().blacklist).toBe("first\nsecond");
});

test("✕ 收卡、名單不變；按鍵與捲動不會提早收", () => {
  mount();
  add("blacklist", "someone");
  // real-input: tests/e2e/offline/blacklist_quick_add.offline.spec.js
  fireEvent.keyDown(window, { key: "ArrowDown" });
  fireEvent.wheel(window, { deltaY: 100 });
  expect(card()).not.toBeNull();
  fireEvent.click(card().querySelector(".undoCardClose"));
  expect(card()).toBeNull();
  expect(prefs().blacklist).toBe("someone");
});

test("不搶焦點、滑鼠事件不冒泡到 window（終端機不會跟著動）", () => {
  mount();
  add("blacklist", "someone");
  const seen = [];
  const spy = (e) => seen.push(e.type);
  window.addEventListener("mousedown", spy);
  window.addEventListener("click", spy);
  try {
    // fireEvent 回 false＝有 preventDefault（焦點留在 #t）。
    expect(fireEvent.mouseDown(undoButton())).toBe(false);
    fireEvent.click(card().querySelector(".undoCardText"));
  } finally {
    window.removeEventListener("mousedown", spy);
    window.removeEventListener("click", spy);
  }
  expect(seen).toEqual([]);
  expect(isUndoCardTarget(undoButton())).toBe(true);
  expect(isUndoCardTarget(document.body)).toBe(false);
});
