// @unit-env browser
// 看名片的框（components/ContextMenu/UserCardModal.jsx，docs/user-card.md）。
import "../../src/css/mantine.css";
import { render, screen } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { UserCardModal } from "../../src/components/ContextMenu/UserCardModal";
import { setupI18n } from "../../src/js/i18n";

beforeAll(() => setupI18n());

const LINE = "+" + "-".repeat(76) + "+";
const open = (plan) =>
  render(
    <MantineProvider>
      <UserCardModal
        mobile
        state={{ phase: "card", card: { id: "someone", nick: "", fields: [], plan } }}
        onClose={() => {}}
        actions={() => []}
      />
    </MantineProvider>,
  );

// 名片檔是照 80 欄排的圖案：手機放不下時左右捲，折行的話整張圖就散了（Mantine 的 Text 會把 <pre> 改成折行）。
test("REGRESSION 手機：80 欄的名片檔一列還是一列，左右捲得到", async () => {
  open([LINE]);
  const pre = await screen.findByTestId("userCardPlan");
  pre.style.width = "360px";
  const one = pre.scrollHeight;
  expect(pre.scrollWidth).toBeGreaterThan(pre.clientWidth);
  pre.textContent = "+";
  expect(one).toBe(pre.scrollHeight);
});
