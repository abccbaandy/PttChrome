// @unit-env browser
// 上傳紀錄的「復原」：移除本筆／清除全部一按就沒了，連帶弄丟圖床給的刪除連結。
// 真的掛 controller＋面板（imperative render），量列高：移除的那筆原地換成「復原」，下面的不往上跳。
import { act, fireEvent } from "@testing-library/react";
import { ImageUploadController } from "../../src/js/image_upload_controller";
import { MAX_HISTORY, readHistory, restoreHistoryEntries } from "../../src/js/upload_history";
import { REMOVED_ROW_MS, UNDO_GUARD_MS } from "../../src/js/removed_rows";
import { i18n, setupI18n } from "../../src/js/i18n";
import "../../src/css/mantine.css";

const KEY = "pttchrome.upload.v1";
const entry = (name, at) => ({
  url: "data:image/gif;base64,R0lGODlhAQABAAAAACw=#" + name,
  deleteUrl: `https://urusai.cc/del/${name}`,
  filename: `${name}.png`,
  at,
});
const LIST = [entry("c", 3000), entry("b", 2000), entry("a", 1000)];
const names = () => readHistory().map((it) => it.filename[0]).join("");

let host;
let ctl;
const q = (sel) => [...host.querySelectorAll(sel)];
const click = (el) => act(() => fireEvent.click(el));
const wait = (ms) => act(() => vi.advanceTimersByTime(ms));
const boxes = () =>
  q(".ImageUploadPanel__Item").map((li) => {
    const r = li.getBoundingClientRect();
    return [Math.round(r.top), Math.round(r.height)];
  });

beforeAll(() => setupI18n());
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  localStorage.setItem(KEY, JSON.stringify(LIST));
  host = document.createElement("div");
  host.id = "imageUploadReact";
  document.body.appendChild(host);
  ctl = new ImageUploadController({});
  act(() => ctl.openPanel());
});
afterEach(() => {
  act(() => {
    ctl.closePanel();
    ctl._removed.clear();
    ctl._cleared.clear();
  });
  vi.useRealTimers();
  host.remove();
  localStorage.removeItem(KEY);
});

test("移除本筆 ⇒ 原地換成「復原」、其他筆不動；按了整筆回來（含刪除連結）", () => {
  const before = boxes();
  expect(before.length).toBe(3);
  click(q(".ImageUploadPanel__Remove")[1]);
  expect(names()).toBe("ca");
  expect(boxes()).toEqual(before);
  expect(host.textContent).toContain(i18n("removedRow").replace("{title}", "b.png"));
  // 連點的第二下不算。
  click(q(".ImageUploadPanel__UndoRemove")[0]);
  expect(names()).toBe("ca");
  wait(UNDO_GUARD_MS);
  click(q(".ImageUploadPanel__UndoRemove")[0]);
  expect(readHistory()).toEqual(LIST);
  expect(q(".ImageUploadPanel__UndoRemove").length).toBe(0);
});

test("不按 ⇒ 時間到收掉，紀錄真的沒了", () => {
  click(q(".ImageUploadPanel__Remove")[0]);
  wait(REMOVED_ROW_MS);
  expect(q(".ImageUploadPanel__Item").length).toBe(2);
  expect(names()).toBe("ba");
});

test("清除全部 ⇒ 一行「已清除 3 筆　復原」；這段時間內新傳的不會被蓋掉", () => {
  click(q(".ImageUploadPanel__Clear")[0]);
  expect(readHistory()).toEqual([]);
  expect(q(".ImageUploadPanel__Cleared")[0].textContent).toBe(
    i18n("imageUpload_cleared").replace("{n}", "3") + i18n("undo"),
  );
  act(() => ctl._pushHistory(entry("n", 9000)));
  wait(1000);
  click(q(".ImageUploadPanel__UndoClear")[0]);
  expect(names()).toBe("ncba");
  expect(q(".ImageUploadPanel__Cleared").length).toBe(0);
});

test("移除一筆之後再清除全部 ⇒ 復原只還原清除當下的那些", () => {
  click(q(".ImageUploadPanel__Remove")[0]);
  click(q(".ImageUploadPanel__Clear")[0]);
  expect(q(".ImageUploadPanel__UndoRemove").length).toBe(0);
  wait(1000);
  click(q(".ImageUploadPanel__UndoClear")[0]);
  expect(names()).toBe("ba");
});

test("restoreHistoryEntries：已經有的不重複、照時間排、不超過上限", () => {
  expect(restoreHistoryEntries(LIST, [LIST[1]])).toEqual(LIST);
  expect(restoreHistoryEntries([LIST[0], LIST[2]], [LIST[1]])).toEqual(LIST);
  const full = Array.from({ length: MAX_HISTORY }, (_, i) => entry("x" + i, 5000 - i));
  const out = restoreHistoryEntries(full, [entry("new", 9000)]);
  expect(out.length).toBe(MAX_HISTORY);
  expect(out[0].filename).toBe("new.png");
});
