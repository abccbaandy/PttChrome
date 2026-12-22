// @unit-env browser
// 「⋯」浮動工具（圖文並排／開燈／debug 錄製）不可以被貼在畫面邊緣的工具列蓋住。
// #BBSWindow 是 fixed＋z-index:1（自成堆疊環境）：「⋯」留在裡面時 z-index 寫再高也沒用，
// 文章工具側欄（整條貼右、z 140）一出現就整顆看不到、點不到。這裡用真樣式＋真的疊放順序
// （elementFromPoint）守，不比 z-index 數字。
import mainCss from "../../src/css/main.css?raw";
import toolsCss from "../../src/components/ArticleTools/ArticleTools.css?raw";
import commentBarCss from "../../src/components/CommentBar/CommentBar.css?raw";
import toolbarCss from "../../src/components/MobileToolbar/MobileToolbar.css?raw";
import { ScreenController } from "../../src/render/screen";
import { setupI18n } from "../../src/js/i18n";
import { publishStackClear, STACK_CLEAR_VAR } from "../../src/js/bottom_stack";

let style;
let controller = null;
const extra = [];
const root = document.documentElement;

beforeAll(() => {
  setupI18n();
  style = document.createElement("style");
  style.textContent = [mainCss, toolsCss, commentBarCss, toolbarCss].join("\n");
  document.head.appendChild(style);
});
afterAll(() => style.remove());
afterEach(() => {
  if (controller) controller.destroy();
  controller = null;
  while (extra.length) extra.pop().remove();
  root.style.removeProperty(STACK_CLEAR_VAR);
  root.style.removeProperty("--term-bottom-inset");
});

function add(parent, attrs) {
  const n = document.createElement("div");
  Object.entries(attrs).forEach(([k, v]) => n.setAttribute(k, v));
  parent.appendChild(n);
  return n;
}

const props = (debugRecordButton = true) => ({
  lines: [],
  forceWidth: 20,
  enhance: { pageState: 1, debugRecordButton, onDebugRecord: () => true },
});

// 與 App 同樣的巢狀：#BBSWindow > .main > #screenRoot > #mainContainer。
function mountInApp() {
  const win = add(document.body, { id: "BBSWindow" });
  extra.push(win);
  const main = add(win, { class: "main" });
  controller = new ScreenController(add(main, { id: "screenRoot" }));
  controller.update(props());
  return document.querySelector("#floatTools .floatTools__fab");
}

const onTop = (fab) => {
  const r = fab.getBoundingClientRect();
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return hit === fab;
};

test("文章工具側欄展開（整條貼視窗右邊）⇒ 「⋯」在它上面，看得到也點得到", () => {
  const fab = mountInApp();
  extra.push(add(document.body, { class: "articleTools", style: "width: 200px" }));
  expect(onTop(fab)).toBe(true);
});

test("底部推文列 ⇒ 「⋯」移到推文列上面，不重疊；推文列收起就回原位", () => {
  const fab = mountInApp();
  const before = fab.getBoundingClientRect().bottom;
  const bar = add(document.body, {
    class: "commentBar",
    style: "left: 0; right: 0; bottom: 54px; height: 40px",
  });
  extra.push(bar);
  publishStackClear(94);
  expect(fab.getBoundingClientRect().bottom).toBeLessThanOrEqual(bar.getBoundingClientRect().top);
  expect(onTop(fab)).toBe(true);
  publishStackClear(0);
  expect(fab.getBoundingClientRect().bottom).toBe(before);
});

// 手機底部工具列 48px＋手勢列 safe-area 34px：「⋯」預設離底 64px，會有一截壓在工具列下面。
test("手機底部工具列加上 safe-area ⇒ 「⋯」整顆在工具列上面", () => {
  const fab = mountInApp();
  const bar = add(document.body, { class: "mobileToolbar", style: "height: 82px" });
  extra.push(bar);
  root.style.setProperty("--term-bottom-inset", "82px");
  expect(fab.getBoundingClientRect().bottom).toBeLessThanOrEqual(bar.getBoundingClientRect().top);
  expect(onTop(fab)).toBe(true);
});

test("沒有工具要顯示、或畫面收掉 ⇒ 「⋯」不留在 body 上；重畫不會多出一顆", () => {
  mountInApp();
  controller.update(props());
  expect(document.querySelectorAll("#floatTools").length).toBe(1);
  controller.update(props(false));
  expect(document.querySelectorAll("#floatTools").length).toBe(0);
  controller.update(props());
  expect(document.querySelectorAll("#floatTools").length).toBe(1);
  controller.destroy();
  controller = null;
  expect(document.querySelectorAll("#floatTools").length).toBe(0);
});
