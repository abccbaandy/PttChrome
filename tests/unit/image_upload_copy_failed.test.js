// 圖片傳完要複製網址、剪貼簿卻寫不進去（切到別的分頁／App 時瀏覽器會拒絕）⇒ 不可以說已複製。
// 卡片與按鈕：image_upload_retry.test.js。
import { ImageUploadController } from "../../src/js/image_upload_controller";
vi.mock("../../src/js/react_root", () => ({ renderInto() {}, unmountFrom() {} }));

const URL_A = "https://i.example/a.jpg";
let c;
let copied;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("window", globalThis);
  copied = false;
  c = Object.create(ImageUploadController.prototype);
  c._state = {};
  c._render = () => {};
  c._insertTarget = null;
  c._core = {
    buf: { pageState: 2, rows: 24, cols: 80, getRowText: () => "" },
    doCopy: vi.fn(() => Promise.resolve(copied)), // App.doCopy 的合約：寫不進去回 false
  };
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test.each(["copyUrl", "insertOne"])("REGRESSION：%s 沒寫進剪貼簿 ⇒ 卡片說沒複製到，而且留著", async (method) => {
  await c[method](URL_A);
  expect(c._state.notice).toMatchObject({ mode: "copyFailed", urls: [URL_A] });
  vi.advanceTimersByTime(60000);
  expect(c._state.notice).not.toBeNull();
});

// 畫面停在編輯器／推文列，但貼上漏斗說沒送（斷線、別的序列佔著線路）。
test.each([
  ["offline", false],
  ["busy", true],
])("REGRESSION：沒送進終端機（%s）⇒ 不可以說已插入，卡片留著；按「點這裡複製」就換成已複製", async (mode, connected) => {
  c._core.buf = { pageState: 0, rows: 24, cols: 80, getRowText: (r) => (r === 23 ? "推 me: " : "") };
  c._core.onPasteDone = vi.fn(() => false);
  c._core.isConnected = () => connected;
  await c.insertOne(URL_A);
  expect(c._core.onPasteDone).toHaveBeenCalledWith(URL_A);
  expect(c._state.notice).toMatchObject({ mode, urls: [URL_A] });
  vi.advanceTimersByTime(60000);
  expect(c._state.notice).not.toBeNull();
  copied = true;
  await c.copyNoticeAgain();
  expect(c._state.notice).toMatchObject({ mode: "clipboard" });
});

test("寫進去了 ⇒ 照舊說已複製，6 秒後收掉", async () => {
  copied = true;
  await c.copyUrl(URL_A);
  expect(c._state.notice).toMatchObject({ type: "success", mode: "clipboard" });
  vi.advanceTimersByTime(6000);
  expect(c._state.notice).toBeNull();
});

test("前一張提示的倒數不會把「沒複製到」收掉", async () => {
  copied = true;
  await c.copyUrl(URL_A);
  copied = false;
  await c.copyUrl(URL_A);
  vi.advanceTimersByTime(60000);
  expect(c._state.notice).toMatchObject({ mode: "copyFailed" });
});

test("再按一次複製：等結果的時候失敗卡被收掉 ⇒ 不會又冒出來", async () => {
  c._state.failed = { mode: "copyFailed", urls: [URL_A], failures: [{ name: "b", reason: "network" }] };
  copied = true;
  const p = c.copyFailedAgain();
  c.dismissFailed();
  await p;
  expect(c._state.failed).toBeNull();
});

// 「寫文章」頁：上傳要好幾秒，傳完時已經換一篇或關頁 ⇒ 只複製，不插進別篇也不打進終端機。
test("開始上傳時的目標已經不在 ⇒ 複製；還在 ⇒ 插進去", async () => {
  copied = true;
  c._core.onPasteDone = vi.fn();
  const insert = vi.fn();
  c.setInsertTarget({ key: "compose:1", insert });
  expect(await c.insertUrls([URL_A], "compose:1")).toBe("target");
  expect(insert).toHaveBeenCalledWith(URL_A);
  c.setInsertTarget({ key: "compose:2", insert });
  expect(await c.insertUrls([URL_A], "compose:1")).toBe("clipboard");
  c.setInsertTarget(null);
  expect(await c.insertUrls([URL_A], "compose:1")).toBe("clipboard");
  expect(insert).toHaveBeenCalledTimes(1);
  expect(c._core.onPasteDone).not.toHaveBeenCalled();
});
