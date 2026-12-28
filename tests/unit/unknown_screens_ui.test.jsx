// @unit-env browser
// real-input: tests/e2e/offline/debug_record.offline.spec.js
// 設定 → 關於 的「認不出的畫面」清單。鎖：沒有記到就一句話；標題只當文字放；存的是點的那一筆；清掉要按兩下。
import { fireEvent, render, screen } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { UnknownScreensList } from "../../src/components/ContextMenu/UnknownScreensList";
import { setupI18n, i18n } from "../../src/js/i18n";
import * as util from "../../src/js/util";

vi.mock("../../src/js/util", async (orig) => ({ ...(await orig()), downloadAsFile: vi.fn() }));
beforeAll(() => setupI18n());

const at = new Date(2027, 0, 9, 12, 3).getTime();
const ITEMS = [
  { at: at + 420000, board: "C_Chat", title: "[閒聊] <b>改版</b>", rows: 7 },
  { at, board: "Stock", title: "", rows: 5 },
];
const mount = (us) =>
  render(
    <MantineProvider>
      <UnknownScreensList unknownScreens={us} />
    </MantineProvider>,
  );

test("沒有記到：一句話，沒有按鈕", () => {
  mount({ list: () => [] });
  expect(screen.getByText(i18n("unknownScreens_empty"))).toBeTruthy();
  expect(document.querySelector("button")).toBe(null);
});

test("每一頁一顆存檔，存的是那一筆；全部清掉要按兩下", () => {
  const us = { list: () => ITEMS, serialize: (e) => "file of " + e.board, clear: vi.fn() };
  mount(us);
  expect([...document.querySelectorAll("time")].map((n) => n.textContent)).toEqual(["01/09 12:10", "01/09 12:03"]);
  expect(document.querySelector("li small").textContent).toBe(ITEMS[0].title);
  fireEvent.click(screen.getAllByText(i18n("unknownScreens_save"))[1]);
  expect(util.downloadAsFile).toHaveBeenCalledWith("ptt-unknown-20270109-120300.json", "file of Stock");
  const clear = document.querySelector("[data-unknown-screens-clear]");
  fireEvent.click(clear);
  expect(us.clear).not.toHaveBeenCalled();
  expect(clear.textContent).toBe(i18n("unknownScreens_clearConfirm"));
  fireEvent.click(clear);
  expect(us.clear).toHaveBeenCalledTimes(1);
  expect(document.querySelector("[data-unknown-screens]").dataset.unknownScreens).toBe("0");
});
