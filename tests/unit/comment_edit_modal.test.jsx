// @unit-env browser
// real-input: tests/e2e/test-site/my_comments.spec.js
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { i18n, setupI18n } from "../../src/js/i18n";
import { loadBig5Tables } from "./helpers/load_big5_tables";
import { CommentEditModal } from "../../src/components/ContextMenu/CommentEditModal";

beforeAll(() => {
  loadBig5Tables();
  setupI18n();
});
afterEach(cleanup);
const mount = (state, props = {}) => {
  const p = { onSend: vi.fn(), onDelete: vi.fn(), onCancel: vi.fn(), onCopy: vi.fn(), ...props };
  const ui = (s) => (
    <MantineProvider env="test">
      <CommentEditModal state={s} {...p} />
    </MantineProvider>
  );
  const r = render(ui(state));
  return { ...p, show: (s) => r.rerender(ui(s)) };
};
const base = { floor: 12, text: null, message: "", fromPtt: false };

describe("修改留言的輸入框", () => {
  it("讀回原文就填好；改完按送出，濾掉 PTT 打不出來的字", () => {
    const m = mount({ ...base, phase: "opening" });
    expect(screen.queryByRole("textbox")).toBeNull();
    m.show({ ...base, phase: "editing", text: "原文\n第二行" });
    const box = screen.getByRole("textbox");
    expect(box.value).toBe("原文\n第二行");
    expect(screen.getByText(/ #12$/)).toBeTruthy();
    fireEvent.change(box, { target: { value: "改過🙂" } });
    fireEvent.click(screen.getByRole("button", { name: i18n("commentEdit_send") }));
    expect(m.onSend).toHaveBeenCalledWith("改過");
  });
  it("空的、超過 15 行都送不出去", () => {
    mount({ ...base, phase: "editing", text: "x" });
    const box = screen.getByRole("textbox");
    const send = screen.getByRole("button", { name: i18n("commentEdit_send") });
    fireEvent.change(box, { target: { value: "  \n" } });
    expect(send.disabled).toBe(true);
    fireEvent.change(box, { target: { value: "行\n".repeat(16) } });
    expect(send.disabled).toBe(true);
    expect(screen.getByText(i18n("commentEdit_tooLong").replace("#n#", "15"))).toBeTruthy();
  });
  it("刪除：看得到是哪一則，按刪除才算；取消不算", () => {
    const m = mount({ ...base, phase: "confirm", deleting: true, text: "第一行 / 第二行" });
    expect(screen.getByTestId("commentDeleteText").textContent).toBe("第一行 / 第二行");
    expect(screen.queryByRole("textbox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: i18n("longPushModal_cancel") }));
    expect(m.onDelete).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("commentDeleteYes"));
    expect(m.onDelete).toHaveBeenCalledTimes(1);
  });
  it("改到一半斷線：留著的是使用者打的字，不是原文", () => {
    const m = mount({ ...base, phase: "editing", text: "原文" });
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "打了很久的字" } });
    m.show({ ...base, phase: "error", text: "原文", message: "連線已中斷" });
    expect(screen.getByRole("textbox").value).toBe("打了很久的字");
    fireEvent.click(screen.getByRole("button", { name: i18n("commentEdit_copy") }));
    expect(m.onCopy).toHaveBeenCalledWith("打了很久的字");
    // 下一次還沒讀到原文就失敗：不可以拿上一則的字出來。
    m.show(null);
    m.show({ ...base, phase: "opening" });
    m.show({ ...base, phase: "error", message: "找不到" });
    expect(screen.queryByRole("textbox")).toBeNull();
  });
  it("沒改成：原因照顯示，字可以複製", () => {
    const m = mount({ ...base, phase: "error", text: "我的字", message: "抱歉, 禁止留言", fromPtt: true });
    expect(screen.getByTestId("commentEditError").textContent).toBe("抱歉, 禁止留言");
    fireEvent.click(screen.getByRole("button", { name: i18n("commentEdit_copy") }));
    expect(m.onCopy).toHaveBeenCalledWith("我的字");
  });
});
