// @unit-env browser
// 相簿、flickr、tenor 解析網址時暫時抓不到（斷網、逾時、對方忙線）：連結下面要有跟單張圖同一款的
// 「圖片載入失敗，點擊重試」，點了馬上重抓（不用等 PREVIEW_RETRY_AFTER_MS）。
// 確定沒有的、以及一般網頁的預覽卡照舊什麼都不畫。快取與重抓間隔見 preview_transient_failure.test.js。
import {
  createInlinePreviewSlot,
  resetLazyObserversForTest,
} from "../../src/render/inline_preview_slot";
import { setImageProxyConfig, resetImageProxyConfig } from "../../src/js/image_proxy";
import { setLinkPreviewCard } from "../../src/js/link_card";

const PIXEL =
  "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
const ok = (json) => ({ ok: true, status: 200, json: async () => json });
const offline = () => Promise.reject(new TypeError("Failed to fetch"));

let slot, fetchMock, seq = 0;
const album = () => "https://imgur.com/a/retry" + ++seq;
const open = (href) => {
  slot = createInlinePreviewSlot(href);
  document.body.appendChild(slot.el);
  return slot.el;
};
const text = (el) => el.textContent;

beforeEach(() => {
  resetLazyObserversForTest();
  // 立即掛載（沒有 IntersectionObserver 的環境）。
  vi.stubGlobal("IntersectionObserver", undefined);
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  setImageProxyConfig({ enabled: true, base: "https://proxy.example.dev" });
  setLinkPreviewCard(true);
});
afterEach(() => {
  slot.destroy();
  slot.el.remove();
  resetImageProxyConfig();
  vi.unstubAllGlobals();
});

test("REGRESSION 相簿抓的當下斷網 ⇒ 顯示重試提示；點了馬上重抓、開出圖片", async () => {
  fetchMock.mockImplementationOnce(offline).mockResolvedValue(ok({ data: { images: [{ link: PIXEL }] } }));
  const el = open(album());
  await vi.waitFor(() => expect(el.querySelector(".previewError")).not.toBeNull());
  expect(text(el)).toBe("圖片載入失敗，點擊重試");
  expect(fetchMock).toHaveBeenCalledTimes(1);

  el.querySelector(".previewError").click();
  await vi.waitFor(() => expect(el.querySelector("img")).not.toBeNull());
  expect(el.querySelector(".previewError")).toBeNull();
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

test("重試還是抓不到 ⇒ 提示還在，可以再點", async () => {
  let fail;
  fetchMock.mockImplementation(() => new Promise((_, reject) => (fail = reject)));
  const el = open(album());
  for (let i = 1; i <= 3; ++i) {
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(i));
    await vi.waitFor(() => expect(el.querySelector(".previewLoading")).not.toBeNull());
    expect(el.querySelector(".previewError")).toBeNull();
    fail(new TypeError("Failed to fetch"));
    await vi.waitFor(() => expect(el.querySelector(".previewError")).not.toBeNull());
    el.querySelector(".previewError").click();
  }
});

test.each([
  ["相簿確定沒有（404）", album, async () => ({ ok: false, status: 404, json: async () => ({}) })],
  ["一般網頁的預覽卡斷網", () => "https://news.example.com/retry/" + ++seq, offline],
])("%s ⇒ 什麼都不畫", async (_n, url, reply) => {
  fetchMock.mockImplementation(reply);
  const el = open(url());
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
  await vi.waitFor(() => expect(el.querySelector(".previewLoading")).toBeNull());
  expect(text(el)).toBe("");
});
