// 開站先跟圖床連線：只有圖會自動載入時才連。
import indexHtml from "../../index.html?raw";
import mainJsx from "../../src/js/main.jsx?raw";
import { preconnectImageHost } from "../../src/js/image_preconnect";
import { setAutoLoadImages, setNetworkMetered } from "../../src/js/image_load_gate";

let added;
const links = () => added.filter((el) => el.rel === "preconnect").map((el) => el.href);

beforeEach(() => {
  added = [];
  vi.stubGlobal("document", { createElement: () => ({}), head: { appendChild: (el) => added.push(el) } });
});

afterEach(() => {
  vi.unstubAllGlobals();
  setAutoLoadImages(true);
  setNetworkMetered(false);
});

test("圖會自動載入 ⇒ 先連 i.imgur.com", () => {
  preconnectImageHost();
  expect(links()).toEqual(["https://i.imgur.com"]);
});

test.each([
  ["關掉自動載圖", () => setAutoLoadImages(false)],
  ["行動網路點了才開", () => setNetworkMetered(true)],
])("%s ⇒ 不連", (_label, arrange) => {
  arrange();
  preconnectImageHost();
  expect(links()).toEqual([]);
});

test("index.html 沒有寫死的連線；main.jsx 等偏好套用完才問", () => {
  expect(indexHtml).not.toMatch(/rel="(?:preconnect|dns-prefetch)"/);
  const applied = mainJsx.split("app.onValuesPrefChange(prefs);").slice(1);
  expect(applied).toHaveLength(2);
  for (const after of applied) expect(after.trimStart().startsWith("preconnectImageHost();")).toBe(true);
});
