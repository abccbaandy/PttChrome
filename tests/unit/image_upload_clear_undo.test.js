// @unit-env browser
// 上傳紀錄「清除全部」的復原（image_upload_controller）。圖床的刪除連結只存在這份紀錄裡，
// 復原不回來就永遠刪不掉那張圖 ⇒ 還在復原時間內又清一次，兩批都要回得來。
import { ImageUploadController } from "../../src/js/image_upload_controller";
import { readHistory } from "../../src/js/upload_history";
import { REMOVED_ROW_MS, UNDO_GUARD_MS } from "../../src/js/removed_rows";

const KEY = "pttchrome.upload.v1";
const entry = (n, at) => ({ url: "https://i/" + n, deleteUrl: "https://del/" + n, filename: n, at });
const names = () => readHistory().map((x) => x.filename).join("");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  localStorage.setItem(KEY, JSON.stringify([entry("b", 2), entry("a", 1)]));
});
afterEach(() => {
  vi.useRealTimers();
  localStorage.removeItem(KEY);
});

test("清除 → 新傳一張 → 再清除 ⇒ 復原兩批都回來，刪除連結還在", () => {
  const c = new ImageUploadController({});
  c.clearHistoryAll();
  c._pushHistory(entry("n", 9));
  vi.advanceTimersByTime(1000);
  c.clearHistoryAll();
  expect(names()).toBe("");
  vi.advanceTimersByTime(UNDO_GUARD_MS);
  c.undoClearHistory();
  expect(names()).toBe("nba");
  expect(readHistory().at(-1).deleteUrl).toBe("https://del/a");
});

test("上一批已經過了復原時間 ⇒ 只還原這一次清掉的", () => {
  const c = new ImageUploadController({});
  c.clearHistoryAll();
  vi.advanceTimersByTime(REMOVED_ROW_MS);
  c._pushHistory(entry("n", 9));
  c.clearHistoryAll();
  vi.advanceTimersByTime(UNDO_GUARD_MS);
  c.undoClearHistory();
  expect(names()).toBe("n");
});
