// @unit-env browser
// 內嵌影片載不到：<video> 只發 error、loadeddata 永遠不來，不能一直停在「讀取中…」，
// 要跟圖片一樣給「載入失敗，點擊重試」。失敗由真的瀏覽器發（解不開的 data: 影片），不手捏事件。
import { act, render } from "@testing-library/react";
import ImagePreviewer from "../../src/components/ImagePreviewer";

const BROKEN = "data:video/mp4;base64,AAAA";
const q = (c, sel) => c.querySelector(sel);

test.each([
  ["一般影片", {}],
  ["動圖（tenor）", { gif: true }],
])("%s：載不到 ⇒ 失敗提示取代讀取中；點了重新載入", async (_name, extra) => {
  const { container } = render(
    <ImagePreviewer.Inline value={{ type: "video", src: BROKEN, ...extra }} />,
  );
  const failed = () =>
    vi.waitFor(() => expect(q(container, ".previewError")).not.toBeNull());
  expect(q(container, ".previewLoading")).not.toBeNull();

  await failed();
  expect(q(container, ".previewError").textContent).toBe(
    "影片載入失敗，點擊重試",
  );
  expect(q(container, ".previewLoading")).toBeNull();
  expect(q(container, "video")).toBeNull();

  act(() => q(container, ".previewError").click());
  const video = q(container, "video");
  expect(video.getAttribute("src")).toBe(BROKEN);
  // 重掛的 <video> 也要是靜音的 property，動圖才會自己播。
  expect(video.muted).toBe(!!extra.gif);
  expect(q(container, ".previewLoading")).not.toBeNull();
  await failed();
});
