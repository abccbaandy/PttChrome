// 解析網址的 API（imgur 相簿、flickr、tenor、網頁預覽卡）抓的當下斷網一次，不能整頁都不再開圖；
// 也不能反過來：每次重畫都重打 API。「確定沒有」（404、回應裡沒有圖）照舊只問一次。
import {
  forgetPreviewFailure,
  isTransientError,
  requestPreview,
  PREVIEW_RETRY_AFTER_MS,
} from "../../src/components/ImagePreviewer";
import { setImageProxyConfig, resetImageProxyConfig } from "../../src/js/image_proxy";
import { markLinkCardWanted, setLinkPreviewCard } from "../../src/js/link_card";

const ok = (json) => ({ ok: true, status: 200, json: async () => json });
const status = (n) => ({ ok: n < 400, status: n, json: async () => ({}) });
const settle = (p) => p.then((v) => v, () => null);

// 每種連結：網址（requestPreview 以網址快取 ⇒ 每個 case 用沒看過的）、抓得到時的回應、開出來的樣子。
let seq = 0;
const KINDS = [
  [
    "imgur 相簿",
    () => "https://imgur.com/a/album" + ++seq,
    { data: { images: [{ link: "https://i.imgur.com/AbCdEfG.jpg" }] } },
    { type: "album" },
  ],
  [
    "flickr",
    () => "https://www.flickr.com/photos/someone/" + (1000 + ++seq),
    { photo: { farm: 1, server: "2", id: "3", secret: "4" } },
    { type: "image" },
  ],
  [
    "tenor",
    () => "https://tenor.com/view/cat-" + (1000 + ++seq),
    { mp4: "https://media.tenor.com/x.mp4" },
    { type: "video" },
  ],
  ["網頁預覽卡", () => "https://news.example.com/a/" + ++seq, { title: "標題" }, { type: "card" }],
];

let fetchMock;
let wanted;
const request = (url) => {
  wanted.push(url);
  markLinkCardWanted(url, 1);
  return requestPreview(url);
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  wanted = [];
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  setImageProxyConfig({ enabled: true, base: "https://proxy.example.dev" });
  setLinkPreviewCard(true);
});
afterEach(() => {
  wanted.forEach((u) => markLinkCardWanted(u, -1));
  resetImageProxyConfig();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe.each(KINDS)("%s", (_name, freshUrl, json, want) => {
  test.each([
    ["斷網", () => Promise.reject(new TypeError("Failed to fetch"))],
    ["對方 503", () => Promise.resolve(status(503))],
    ["限流 429", () => Promise.resolve(status(429))],
    [
      "回應讀到一半斷掉",
      () => Promise.resolve({ ok: true, status: 200, json: () => Promise.reject(new SyntaxError("eof")) }),
    ],
  ])("%s ⇒ 過一陣子再看到就重抓；那之前重畫不重打", async (_why, fail) => {
    const url = freshUrl();
    fetchMock.mockImplementationOnce(fail).mockResolvedValue(ok(json));
    expect(await settle(request(url))).toBeNull();

    vi.advanceTimersByTime(PREVIEW_RETRY_AFTER_MS - 1);
    for (let i = 0; i < 5; ++i) expect(await settle(request(url))).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1);
    expect(await settle(request(url))).toMatchObject(want);
    // 抓到之後就固定住（同一個 promise，不再抓）。
    vi.advanceTimersByTime(PREVIEW_RETRY_AFTER_MS * 10);
    expect(await settle(request(url))).toMatchObject(want);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test("使用者點重試 ⇒ 馬上重抓；抓到之後再叫也不會丟掉結果", async () => {
    const url = freshUrl();
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValue(ok(json));
    await expect(request(url)).rejects.toSatisfy(isTransientError);
    forgetPreviewFailure(url);
    expect(await settle(request(url))).toMatchObject(want);
    forgetPreviewFailure(url);
    expect(await settle(request(url))).toMatchObject(want);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test("一直失敗 ⇒ 每隔一段才試一次", async () => {
    const url = freshUrl();
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    for (let i = 0; i < 3; ++i) {
      await settle(request(url));
      await settle(request(url));
      expect(fetchMock).toHaveBeenCalledTimes(i + 1);
      vi.advanceTimersByTime(PREVIEW_RETRY_AFTER_MS);
    }
  });

  test.each([
    ["404", status(404)],
    ["回應裡沒有東西", ok({})],
  ])("確定沒有（%s）⇒ 只問一次", async (_why, res) => {
    const url = freshUrl();
    fetchMock.mockResolvedValue(res);
    expect(isTransientError(await request(url).then(() => null, (e) => e))).toBe(false);
    forgetPreviewFailure(url);
    vi.advanceTimersByTime(PREVIEW_RETRY_AFTER_MS * 10);
    await settle(request(url));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

// 無副檔名的 imgur 連結：型別靠 HEAD 探測（imgur_probe.js）。沒問到時先開 .jpg 頂著，不能就此認定是靜態圖。
describe("imgur 無副檔名的動圖", () => {
  const head = (type) => ({ ok: true, status: 200, headers: { get: () => type } });
  const online = async (u) => head(/\.mp4$/.test(u) ? "video/mp4" : "image/jpeg");
  const freshUrl = () => "https://imgur.com/probe" + ++seq;

  test("探測當下斷網 ⇒ 先開圖片；過一陣子再看到就重新探測、開成影片", async () => {
    const url = freshUrl();
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    expect(await settle(request(url))).toMatchObject({ type: "image" });
    fetchMock.mockImplementation(online);

    vi.advanceTimersByTime(PREVIEW_RETRY_AFTER_MS - 1);
    const p = request(url);
    expect(request(url)).toBe(p); // 重畫拿到同一個 promise（畫面上的圖不重掛）
    expect(await settle(p)).toMatchObject({ type: "image" });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(1);
    expect(await settle(request(url))).toMatchObject({ type: "video" });
    vi.advanceTimersByTime(PREVIEW_RETRY_AFTER_MS * 10);
    expect(await settle(request(url))).toMatchObject({ type: "video" });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  test("問到了、只是認不出（不是圖片）⇒ 只問一次", async () => {
    const url = freshUrl();
    fetchMock.mockResolvedValue(head("text/html"));
    expect(await settle(request(url))).toMatchObject({ type: "image" });
    vi.advanceTimersByTime(PREVIEW_RETRY_AFTER_MS * 10);
    await settle(request(url));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
