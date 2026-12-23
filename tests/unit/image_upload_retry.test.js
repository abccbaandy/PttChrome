// @unit-env browser
// 上傳失敗的「重試」：真的掛 controller＋浮層（imperative render），只把 XHR 換成假圖床。
// real-input: tests/e2e/offline/image_upload.offline.spec.js
// （真拖放、真點擊不搶焦點、網址真的送上線）
import { act, fireEvent } from "@testing-library/react";
import { ImageUploadController } from "../../src/js/image_upload_controller";
import { i18n, setupI18n } from "../../src/js/i18n";
import "../../src/css/mantine.css";
import "../../src/components/ImageUpload.css";

const NOTICE_MS = 6000;
const png = (name) => new File(["x"], name, { type: "image/png" });
const txt = (name) => new File(["x"], name, { type: "text/plain" });
const url = (name) => `https://i.urusai.cc/${name}`;

// 圖床：outcome[檔名]＝"network"／"timeout"／HTTP 狀態碼／圖床訊息；沒寫＝成功。
let outcome;
let sent;
let gate; // 有值 ⇒ 上傳等它放行
class FakeXHR {
  open() {}
  async send(form) {
    const { name } = form.get("file");
    sent.push(name);
    await gate;
    const o = outcome[name];
    if (o === "network") return this.onerror();
    if (o === "timeout") return this.ontimeout();
    this.status = typeof o === "number" ? o : 200;
    this.responseText =
      typeof o === "number"
        ? "<html>"
        : JSON.stringify(o ? { status: "error", message: o } : { status: "success", data: { url_direct: url(name) } });
    return this.onload();
  }
}

let host;
let ctl;
let core;
const q = (sel) => [...host.querySelectorAll(sel)];
const text = () => host.textContent;
const retry = () => q(".ImageUploadCard__Retry")[0];
const upload = (...files) => act(() => ctl.uploadFiles(files));
const pressRetry = () =>
  act(async () => {
    fireEvent.click(retry());
    await vi.waitFor(() => expect(ctl._busy).toBe(false));
  });
const wait = (ms) => act(() => vi.advanceTimersByTime(ms));
const closeCard = (i = 0) => act(() => fireEvent.click(q(".mantine-Alert-closeButton")[i]));
const partial = (n, m) => i18n("imageUpload_partial").replace("{n}", n).replace("{m}", m);

beforeAll(() => setupI18n());
beforeEach(() => {
  vi.stubGlobal("XMLHttpRequest", FakeXHR);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  outcome = {};
  sent = [];
  gate = null;
  host = document.createElement("div");
  host.id = "imageUploadReact";
  document.body.appendChild(host);
  // 推文內容輸入列 ⇒ 網址走 onPasteDone。
  core = {
    buf: { pageState: 0, rows: 24, cols: 80, getRowText: (r) => (r === 23 ? "推 me: " : "") },
    onPasteDone: vi.fn(),
    doCopy: vi.fn(() => Promise.resolve(true)),
  };
  ctl = new ImageUploadController(core);
});
afterEach(() => {
  act(() => {
    ctl.dismissNotice();
    ctl.dismissFailed();
  });
  vi.useRealTimers();
  vi.unstubAllGlobals();
  host.remove();
  document.body.classList.remove("mobile-layout");
  localStorage.removeItem("pttchrome.upload.v1");
});

test("部分失敗 ⇒ 標題寫幾張成功幾張失敗；重試只傳失敗的、只插入新網址", async () => {
  outcome = { "b.png": "network" };
  await upload(png("a.png"), png("b.png"), png("c.png"));
  expect(text()).toContain(partial(2, 1));
  expect(text()).toContain(i18n("imageUpload_retryHint"));
  expect(core.onPasteDone.mock.calls).toEqual([[url("a.png") + " " + url("c.png")]]);

  outcome = {};
  sent = [];
  await pressRetry();
  expect(sent).toEqual(["b.png"]);
  expect(core.onPasteDone.mock.calls.slice(1)).toEqual([[url("b.png")]]);
  expect(q(".ImageUploadCard").length).toBe(1);
  expect(text()).toContain(i18n("imageUpload_insertedSend"));
  wait(NOTICE_MS);
  expect(q(".ImageUploadCard").length).toBe(0);
});

test("插到哪裡在重試傳完當下判斷", async () => {
  outcome = { "a.png": "network" };
  await upload(png("a.png"));
  outcome = {};
  core.buf.getRowText = () => "【看板列表】";
  await pressRetry();
  expect(core.onPasteDone).not.toHaveBeenCalled();
  expect(core.doCopy).toHaveBeenCalledWith(url("a.png"));
});

test("連線或圖床的問題都能重試；再失敗一次還是能再按", async () => {
  for (const reason of ["network", "timeout", 502, "token invalid"]) {
    outcome = { "a.png": reason };
    await upload(png("a.png"));
    expect(retry()).toBeTruthy();
    await pressRetry();
    expect(retry()).toBeTruthy();
    expect(q(".ImageUploadCard__Failures li").length).toBe(1);
  }
});

test("失敗卡不自動收；不是圖片的不給「重試」，但一樣留著", async () => {
  await upload(txt("note.txt"));
  expect(retry()).toBeUndefined();
  expect(text()).not.toContain(i18n("imageUpload_retryHint"));
  wait(NOTICE_MS * 10);
  expect(text()).toContain("note.txt");
  closeCard();
  expect(q(".ImageUploadCard").length).toBe(0);
});

test("混合：重試途中與重試成功後，不可重試的原因都還看得到", async () => {
  outcome = { "a.png": "timeout" };
  await upload(txt("note.txt"), png("a.png"));
  outcome = {};
  sent = [];
  let open;
  gate = new Promise((r) => (open = r));
  act(() => fireEvent.click(retry()));
  expect(text()).toContain("note.txt");
  expect(text()).not.toContain(i18n("imageUploadErr_timeout"));
  expect(retry()).toBeUndefined();
  await act(async () => {
    open();
    await vi.waitFor(() => expect(ctl._busy).toBe(false));
  });
  expect(sent).toEqual(["a.png"]);
  expect(text()).toContain(partial(1, 1));
  expect(text()).toContain("note.txt");
  expect(retry()).toBeUndefined();
});

test("6 秒的提示與被擋下的檔不會蓋掉還能重試的卡片", async () => {
  outcome = { "a.png": "network" };
  await upload(png("a.png"));
  await act(() => ctl.copyUrl(url("old.png")));
  expect(text()).toContain(i18n("imageUpload_insertedClipboard"));
  expect(retry()).toBeTruthy();
  const [failed, notice] = q(".ImageUploadCard").map((el) => el.getBoundingClientRect());
  expect(failed.bottom).toBeLessThanOrEqual(notice.top);
  await upload(txt("note.txt"));
  wait(NOTICE_MS);
  expect(q(".ImageUploadCard").length).toBe(1);
  expect(text()).toContain("note.txt");
  outcome = {};
  sent = [];
  await pressRetry();
  expect(sent).toEqual(["a.png"]);
});

describe("網址沒寫進剪貼簿（切到別的分頁或 App 時瀏覽器會拒絕）", () => {
  const copyButton = () => q(".ImageUploadCard__Copy")[0];
  const pressCopy = () =>
    act(async () => {
      core.doCopy.mockClear();
      fireEvent.click(copyButton());
      expect(core.doCopy).toHaveBeenCalledTimes(1);
      for (let i = 0; i < 10; ++i) await Promise.resolve(); // 等寫入結果回到卡片上
    });
  beforeEach(() => {
    core.buf.getRowText = () => "【看板列表】";
    core.doCopy.mockImplementation(() => Promise.resolve(false));
  });

  test("全部傳完 ⇒ 說沒複製到、不自動收；按「點這裡複製」成功才說已複製", async () => {
    await upload(png("a.png"), png("b.png"));
    expect(text()).toContain(i18n("imageUpload_copyFailed"));
    expect(text()).not.toContain(i18n("imageUpload_insertedClipboard"));
    wait(NOTICE_MS * 10);
    await pressCopy();
    expect(text()).toContain(i18n("imageUpload_copyFailed"));

    core.doCopy.mockImplementation(() => Promise.resolve(true));
    await pressCopy();
    expect(core.doCopy).toHaveBeenLastCalledWith(url("a.png") + " " + url("b.png"));
    expect(text()).toContain(i18n("imageUpload_insertedClipboard"));
    expect(copyButton()).toBeUndefined();
    wait(NOTICE_MS);
    expect(q(".ImageUploadCard").length).toBe(0);
  });

  test("有幾張沒傳成功 ⇒ 兩顆按鈕都在；複製成功後還能重試", async () => {
    outcome = { "b.png": "network" };
    await upload(png("a.png"), png("b.png"));
    expect(text()).toContain(i18n("imageUpload_copyFailed"));
    expect(retry()).toBeTruthy();
    core.doCopy.mockImplementation(() => Promise.resolve(true));
    await pressCopy();
    expect(core.doCopy).toHaveBeenLastCalledWith(url("a.png"));
    expect(text()).toContain(i18n("imageUpload_insertedClipboard"));
    expect(copyButton()).toBeUndefined();
    expect(retry()).toBeTruthy();
  });
});

test("重試途中又丟圖進來 ⇒ 只說上一批還在傳，重試的結果照樣出來", async () => {
  outcome = { "a.png": "network" };
  await upload(png("a.png"));
  let open;
  gate = new Promise((r) => (open = r));
  act(() => fireEvent.click(retry()));
  await upload(png("b.png"));
  expect(text()).toContain(i18n("imageUploadErr_busy"));
  await act(async () => {
    open();
    await vi.waitFor(() => expect(ctl._busy).toBe(false));
  });
  expect(sent).toEqual(["a.png", "a.png"]);
  expect(text()).not.toContain(i18n("imageUploadErr_busy"));
  expect(retry()).toBeTruthy();
});

test("按 ✕ 或開始新的上傳 ⇒ 留著的檔案放掉", async () => {
  outcome = { "a.png": "network" };
  await upload(png("a.png"));
  closeCard();
  expect(ctl._state.failed).toBeNull();
  sent = [];
  await act(() => ctl.retryFailed());
  expect(sent).toEqual([]);

  await upload(png("a.png"));
  await upload(png("b.png"));
  expect(ctl._state.failed).toBeNull();
  expect(text()).not.toContain("a.png：");
});

test("手機的按鈕至少 40px 高，桌機維持小顆；按下去不搶焦點", async () => {
  outcome = { "a.png": "network" };
  await upload(png("a.png"));
  const heights = () => q(".ImageUploadCard button").map((b) => b.getBoundingClientRect().height);
  expect(heights().length).toBe(3);
  expect(Math.max(...heights())).toBeLessThan(32);
  document.body.classList.add("mobile-layout");
  expect(Math.min(...heights())).toBeGreaterThanOrEqual(40);
  // fireEvent 回 false ＝被 preventDefault。
  expect(fireEvent.mouseDown(retry())).toBe(false);
  expect(fireEvent.mouseDown(q(".ImageUploadCard__Failures")[0])).toBe(true);
});
