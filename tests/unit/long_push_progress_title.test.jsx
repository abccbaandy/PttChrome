// @unit-env browser
// 按「推」後先問 PTT「這篇推得了嗎」（探路，一則都還沒打），那時視窗標題不可以寫「正在送出長推文」。
import { render, screen } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import LongPushProgressModal from "../../src/components/ContextMenu/LongPushProgressModal";
import { setupI18n, i18n } from "../../src/js/i18n";

beforeAll(() => setupI18n());

test.each([
  ["preflight", "longPushProgress_preflightTitle", "longPushProgress_title"],
  ["sending", "longPushProgress_title", "longPushProgress_preflightTitle"],
  ["cooldown", "longPushProgress_title", "longPushProgress_preflightTitle"],
])("%s 階段的標題", (phase, shown, hidden) => {
  render(
    <MantineProvider>
      <LongPushProgressModal progress={{ phase, index: 1, total: 3, waitSec: 5 }} onCancel={() => {}} />
    </MantineProvider>,
  );
  expect(screen.getByRole("dialog", { name: i18n(shown) })).toBeTruthy();
  expect(screen.queryByText(i18n(hidden))).toBeNull();
});
