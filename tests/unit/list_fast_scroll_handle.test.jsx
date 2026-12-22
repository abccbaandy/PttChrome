// @unit-env browser
// real-input: tests/e2e/offline/list_fast_scroll.offline.spec.js
// 列表快速捲動把手的元件（components/ListFastScroll）：哪些按鍵算抓住把手。
//
// 症狀：在把手上按右鍵／中鍵也算抓住，放開就送出 `<N>⏎` 跳號（右鍵選單又被把手吞掉，
// 使用者看不出為什麼跳走）。只有主鍵（觸控的 button 也是 0）才算。
import { render, fireEvent } from "@testing-library/react";
import { ListFastScroll } from "../../src/components/ListFastScroll";
import { FAST_SCROLL_ID } from "../../src/js/list_fast_scroll";
import { setupI18n } from "../../src/js/i18n";

const STATE = { visible: true, dragging: false, frac: 0.5, num: null, hi: 40000, top: 100, height: 400, right: 300 };

function mount() {
  const ctl = {
    state: STATE,
    onChange: (fn) => {
      fn(STATE);
      return () => {};
    },
    dragStart: vi.fn(() => true),
    dragMove: vi.fn(),
    dragEnd: vi.fn(() => false),
  };
  render(<ListFastScroll pttchrome={{ listFastScroll: ctl }} />);
  const handle = document.getElementById(FAST_SCROLL_ID);
  // 合成事件沒有對應的 active pointer，真的 capture 會丟 NotFoundError。
  handle.setPointerCapture = vi.fn();
  return { ctl, handle };
}

describe("快速捲動把手：只有主鍵算抓住", () => {
  beforeAll(() => setupI18n());

  test("右鍵／中鍵 ⇒ 不開始拖、不搶 pointer capture，焦點照樣不被搶走", () => {
    const { ctl, handle } = mount();
    for (const button of [1, 2]) {
      const notPrevented = fireEvent.pointerDown(handle, { button, pointerId: 1, clientY: 300 });
      expect(notPrevented).toBe(false); // preventDefault 照做 ⇒ #t 不失焦
    }
    expect(ctl.dragStart).not.toHaveBeenCalled();
    expect(handle.setPointerCapture).not.toHaveBeenCalled();
  });

  test("主鍵 ⇒ 開始拖，放開交給控制器收尾", () => {
    const { ctl, handle } = mount();
    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientY: 300 });
    expect(ctl.dragStart).toHaveBeenCalledWith(300);
    fireEvent.pointerUp(handle, { button: 0, pointerId: 1, clientY: 300 });
    expect(ctl.dragEnd).toHaveBeenCalledWith(true);
  });
});
