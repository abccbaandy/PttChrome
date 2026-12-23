// @unit-env browser
// real-input: tests/e2e/offline/article_nav.offline.spec.js
// 文章導覽軸（components/ArticleNav）拖到一半軸消失（按 ← 離開文章、斷線）。
//
// 症狀：放開的事件收不到 ⇒ 一直當成還在拖。電腦：回到文章後滑鼠只是滑過軸（沒按）就捲動文章；
// 手機：軸不再自動隱藏，蓋住推文時間、接走觸控。
import { render, fireEvent, act } from "@testing-library/react";
import { ArticleNav } from "../../src/components/ArticleNav";
import { setupI18n } from "../../src/js/i18n";

const SHOWN = { visible: true, mobile: false, left: 300, top: 0, height: 400, marks: [] };

beforeAll(() => setupI18n());
let main;
beforeEach(() => {
  main = document.createElement("div");
  document.body.appendChild(main);
});
afterEach(() => {
  main.remove();
  vi.useRealTimers();
});

function mount(state = SHOWN) {
  let push;
  const nav = {
    state,
    onChange: (fn) => {
      push = fn;
      return () => {};
    },
    scrollToFraction: vi.fn(),
    jumpTo: vi.fn(),
  };
  render(<ArticleNav pttchrome={{ view: { mainDisplay: main }, articleNav: nav }} />);
  return { nav, set: (over) => act(() => push({ ...state, ...over })) };
}
const el = () => {
  const node = document.getElementById("articleNav");
  // 合成事件沒有對應的 active pointer，真的 capture 會丟 NotFoundError。
  if (node) node.setPointerCapture = vi.fn();
  return node;
};
const press = () => fireEvent.pointerDown(el(), { button: 0, buttons: 1, pointerId: 1, clientY: 100 });
const move = (o) => fireEvent.pointerMove(el(), { buttons: 1, pointerId: 1, clientY: 200, ...o });

test("按著拖 ⇒ 捲動；放開之後不捲", () => {
  const { nav } = mount();
  press();
  move();
  expect(nav.scrollToFraction).toHaveBeenCalledTimes(2);
  fireEvent.pointerUp(el(), { pointerId: 1, clientY: 200 });
  move({ buttons: 0 });
  expect(nav.scrollToFraction).toHaveBeenCalledTimes(2);
});

test("拖到一半軸消失，回來後滑鼠滑過 ⇒ 不捲動文章", () => {
  const { nav, set } = mount();
  press();
  set({ visible: false });
  expect(el()).toBeNull();
  set({ visible: true });
  nav.scrollToFraction.mockClear();
  // 按著別的東西滑過來（buttons 不是 0）也不算。
  move();
  move({ buttons: 0 });
  expect(nav.scrollToFraction).not.toHaveBeenCalled();
});

test("放開的事件沒收到、軸還在 ⇒ 沒按著的移動視為已放開", () => {
  const { nav } = mount();
  press();
  nav.scrollToFraction.mockClear();
  move({ buttons: 0 });
  move();
  expect(nav.scrollToFraction).not.toHaveBeenCalled();
});

test("手機：拖到一半軸消失，回來後照樣自動隱藏", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { set } = mount({ ...SHOWN, mobile: true });
  press();
  set({ visible: false });
  set({ visible: true });
  act(() => vi.advanceTimersByTime(5000));
  expect(el().className).toContain("articleNav--idle");
});
