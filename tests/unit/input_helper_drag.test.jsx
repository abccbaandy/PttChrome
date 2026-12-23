// @unit-env browser
// real-input: tests/e2e/offline/mobile_input_helper.offline.spec.js
// 輸入小幫手面板（components/ContextMenu/InputHelperModal）的位置與拖曳。
//
// 症狀：手機上一打開就在螢幕右邊外面（left 360、寬 ≥340），關閉鈕按不到；觸控拖標題列被瀏覽器
// 接走（pointercancel）後面板一直跟著之後的手指跑；右鍵按著標題列也會拖走。
// 真版面：CSS 以 ?raw 注入，視窗大小用 page.viewport 真的改。
import { page } from "vitest/browser";
import { render, fireEvent, act, waitFor } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import mantineCss from "@mantine/core/styles.css?raw";
import mainCss from "../../src/css/main.css?raw";
import dialogCss from "../../src/components/ContextMenu/InputHelperModal.css?raw";
import { InputHelperModal } from "../../src/components/ContextMenu/InputHelperModal";
import { MOBILE_APPBAR_PX } from "../../src/js/mobile_layout";
import { setupI18n } from "../../src/js/i18n";

let style;
beforeAll(() => {
  setupI18n();
  style = document.createElement("style");
  style.textContent = [mantineCss, mainCss, dialogCss].join("\n");
  document.head.appendChild(style);
});
afterAll(() => style.remove());
afterEach(async () => {
  document.body.classList.remove("mobile-layout");
  for (const v of ["--safe-top", "--term-bottom-inset"])
    document.documentElement.style.removeProperty(v);
  await page.viewport(1024, 768);
});

const ui = (show = true) => (
  <MantineProvider>
    <InputHelperModal
      show={show}
      onReset={() => {}}
      onHide={() => {}}
      onCmdSend={() => {}}
      onConvSend={() => {}}
    />
  </MantineProvider>
);
const open = () => render(ui());
const panel = () => document.querySelector(".InputHelperModal__Dialog");
const header = () => document.querySelector(".InputHelperModal__Header");
const box = () => panel().getBoundingClientRect();
const at = (x, y, o) => ({ pointerId: 1, clientX: x, clientY: y, ...o });
const press = (o) => fireEvent.pointerDown(header(), at(400, 90, { button: 0, ...o }));
const move = (x, y, o) => fireEvent.pointerMove(window, at(x, y, o));

function phone() {
  document.body.classList.add("mobile-layout");
  document.documentElement.style.setProperty("--safe-top", "40px");
  document.documentElement.style.setProperty("--term-bottom-inset", "56px");
}

test("桌機：開在原本的位置（80, 360）", () => {
  open();
  expect(box().top).toBe(80);
  expect(box().left).toBe(360);
});

test.each([412, 320])("手機寬 %i：整個面板在螢幕裡，不壓在 App Bar 底下", async (width) => {
  await page.viewport(width, 839);
  phone();
  open();
  const b = box();
  expect(b.left).toBeGreaterThanOrEqual(0);
  expect(b.right).toBeLessThanOrEqual(width + 1);
  expect(b.top).toBeGreaterThanOrEqual(MOBILE_APPBAR_PX + 40);
  expect(b.bottom).toBeLessThanOrEqual(839 - 56 + 1);
});

test("手機橫放：面板縮到 App Bar 與底部導覽之間，最下面的送出鈕捲得到", async () => {
  await page.viewport(839, 412);
  phone();
  open();
  const b = box();
  expect(b.top).toBeGreaterThanOrEqual(MOBILE_APPBAR_PX + 40);
  expect(b.bottom).toBeLessThanOrEqual(412 - 56 + 1);
  const content = document.querySelector(".InputHelperModal__Content");
  content.scrollTop = content.scrollHeight;
  const buttons = content.querySelectorAll("button");
  expect(buttons[buttons.length - 1].getBoundingClientRect().bottom).toBeLessThanOrEqual(b.bottom);
});

test("左鍵拖標題列會跟著走；拖過頭停在視窗邊，拉回來立刻跟上", () => {
  open();
  press();
  move(350, 120);
  expect(box().left).toBe(310);
  expect(box().top).toBe(110);
  move(-3000, -3000);
  expect(box().left).toBe(0);
  expect(box().top).toBe(0);
  move(3000, 3000);
  // 寬高量的是取整值，容許 1px。
  expect(Math.abs(box().right - window.innerWidth)).toBeLessThanOrEqual(1);
  expect(Math.abs(box().bottom - window.innerHeight)).toBeLessThanOrEqual(1);
  // 位移從按下的地方算：指標回到原處，面板也回原處。
  move(400, 90);
  expect(box().left).toBe(360);
  fireEvent.pointerUp(window, at(400, 90));
  move(100, 100);
  expect(box().left).toBe(360);
});

test("視窗縮小（轉向）⇒ 面板跟著回到視窗裡", async () => {
  open();
  await act(() => page.viewport(500, 768));
  await waitFor(() => expect(box().right).toBeLessThanOrEqual(501));
  expect(box().left).toBeGreaterThanOrEqual(0);
});

test("pointercancel ⇒ 拖曳結束，之後的移動不再帶走面板", () => {
  open();
  press();
  move(350, 90);
  fireEvent(window, new PointerEvent("pointercancel", { pointerId: 1 }));
  const before = box().left;
  move(100, 300);
  expect(box().left).toBe(before);
});

test("右鍵／中鍵不拖", () => {
  open();
  for (const button of [1, 2]) {
    press({ button });
    move(200, 300);
    expect(box().left).toBe(360);
    expect(box().top).toBe(80);
  }
});

test("拖動中別的手指滑動、放開都不影響", () => {
  open();
  press();
  move(100, 300, { pointerId: 2 });
  expect(box().left).toBe(360);
  fireEvent.pointerUp(window, at(100, 300, { pointerId: 2 }));
  move(390, 90);
  expect(box().left).toBe(350);
  fireEvent.pointerUp(window, at(390, 90));
});

test("拖到一半被關掉再打開 ⇒ 不算還在拖", () => {
  const { rerender } = open();
  press();
  rerender(ui(false));
  expect(panel()).toBeNull();
  rerender(ui(true));
  move(100, 300);
  expect(box().left).toBe(360);
});

test("標題列 touch-action: none（觸控拖曳不被瀏覽器接去捲頁）", () => {
  open();
  expect(getComputedStyle(header()).touchAction).toBe("none");
});
