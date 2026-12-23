// YouTube 連結的 t：1m30s／1h2m3s 這種寫法不能只取第一個數字（從第 1 秒開始播）。
import { resolveSrcToImageUrl } from "../../src/components/ImagePreviewer";

beforeAll(() => vi.stubGlobal("location", { href: "https://x.test/", hostname: "x.test" }));
afterAll(() => vi.unstubAllGlobals());

test.each([
  ["90", "90"],
  ["90s", "90"],
  ["2m", "120"],
  ["1m30s", "90"],
  ["1h2m3s", "3723"],
  ["1h", "3600"],
  ["1H5S", "3605"],
  ["0", null],
  ["abc", null],
  ["", null],
])("t=%s ⇒ start=%s", async (t, want) => {
  for (const url of ["https://youtu.be/1m2KVNX4DhI?t=" + t, "https://www.youtube.com/watch?v=1m2KVNX4DhI&t=" + t]) {
    const { src } = await resolveSrcToImageUrl({ src: url });
    expect(new URL(src).searchParams.get("start")).toBe(want);
  }
});
