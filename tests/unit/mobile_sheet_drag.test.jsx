// @unit-env browser
// real-input: tests/e2e/offline/mobile_sheet.offline.spec.js
// 手機 bottom sheet 的拖曳把手（components/MobileSheet）：哪些動作算「往下拉收起」。
//
// 症狀：右鍵／中鍵按著把手往下拉也會收起；手勢被系統取消也當成放開，拉過門檻就收起；拖到一半
// sheet 被別的路徑收起（系統返回），再打開時沒按著、滑過把手 sheet 就跟著跑。
import { render, fireEvent, waitFor } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { MobileSheet, SHEET_DISMISS_DRAG_PX } from "../../src/components/MobileSheet";

const FAR = SHEET_DISMISS_DRAG_PX + 40;
const ui = (props) => (
  <MantineProvider>
    <MobileSheet sheetKey="test" {...props}>
      內容
    </MobileSheet>
  </MantineProvider>
);
const handle = () => document.querySelector("[data-sheet-handle]");
const offset = () => document.querySelector('[data-sheet="test"]').style.transform;

async function mount() {
  const onClose = vi.fn();
  const r = render(ui({ opened: true, onClose }));
  const ready = async () => {
    await waitFor(() => expect(handle()).not.toBeNull());
    // 合成事件沒有對應的 active pointer，真的 capture 會丟 NotFoundError。
    handle().setPointerCapture = vi.fn();
  };
  await ready();
  return { onClose, ready, show: (opened) => r.rerender(ui({ opened, onClose })) };
}
const down = (o) => fireEvent.pointerDown(handle(), { button: 0, pointerId: 1, clientY: 100, ...o });
const move = (dy, o) => fireEvent.pointerMove(handle(), { pointerId: 1, buttons: 1, clientY: 100 + dy, ...o });
const up = (dy, o) => fireEvent.pointerUp(handle(), { pointerId: 1, clientY: 100 + dy, ...o });

test("主鍵往下拉超過門檻 ⇒ 收起；沒過門檻 ⇒ 彈回", async () => {
  const { onClose } = await mount();
  down();
  move(20);
  expect(offset()).toBe("translateY(20px)");
  up(20);
  expect(offset()).toBe("");
  expect(onClose).not.toHaveBeenCalled();
  down();
  move(FAR);
  up(FAR);
  expect(onClose).toHaveBeenCalledTimes(1);
});

test("右鍵／中鍵往下拉 ⇒ 不動、不收", async () => {
  const { onClose } = await mount();
  for (const button of [1, 2]) {
    down({ button });
    move(FAR);
    expect(offset()).toBe("");
    up(FAR, { button });
  }
  expect(onClose).not.toHaveBeenCalled();
});

test("手勢被取消 ⇒ 彈回，不收", async () => {
  const { onClose } = await mount();
  down();
  move(FAR);
  fireEvent(handle(), new PointerEvent("pointercancel", { pointerId: 1, clientY: 100 + FAR, bubbles: true }));
  expect(offset()).toBe("");
  expect(onClose).not.toHaveBeenCalled();
});

test("拖到一半被收起再打開 ⇒ 不算還在拖", async () => {
  const { onClose, ready, show } = await mount();
  down();
  move(20);
  show(false);
  await waitFor(() => expect(handle()).toBeNull());
  show(true);
  await ready();
  move(40, { buttons: 0 });
  expect(offset()).toBe("");
  up(FAR);
  expect(onClose).not.toHaveBeenCalled();
});
