// @unit-env browser
// real-input: tests/e2e/offline/mobile_home_dashboard.offline.spec.js
// 「整理我的最愛」頁的畫面（components/FavOrder、docs/home-dashboard.md「整理我的最愛」）。鎖：
//  1. 看板、目錄、分隔線都列出來；拖把手、鍵盤、「移到最上面」都能換順序，換完焦點還在那一項上。
//  2. 拖的時候只是移開，放開才換；手勢被系統接走就放回原位。
//  3. 刪掉的留在原位、可以復原，按存才列出來問；目錄名稱不行的當場說、按不下去；加出來的跟別列一樣。
//  5. 點看板的名稱選目錄：留在原位寫要搬去哪裡、可以復原；沒有目錄就不能點；同名的目錄分得出來。
//  6. 目錄：點名稱是打開；打開後標題是目錄的名稱、有「回上一層」，返回鍵與 Esc 也是回上一層；沒存的先問。
//  7. 改名、搬走、移到最上面、刪除都在「⋯」裡；列上只有它與把手，窄手機上目錄名稱看得到一半以上。
//  4. 換過順序的要關先問；存的途中不能動、關不掉；沒存成的原因寫出來，順序還在。
import { render, act, fireEvent } from "@testing-library/react";
import { FavOrder as FavOrderPage } from "../../src/components/FavOrder";
import { HomeDashboard } from "../../src/components/HomeDashboard";
import { FavOrder } from "../../src/js/fav_order";
import { withIds } from "../../src/js/fav_order_doc";
import { setupI18n, i18n } from "../../src/js/i18n";
import { loadBig5Tables } from "./helpers/load_big5_tables";

beforeAll(() => {
  setupI18n();
  loadBig5Tables(); // 目錄名稱要查 PTT 畫不畫得出來
});
// 手捏的 pointer 事件沒有真的指標可以 capture（真的在 real-input 那支）。
beforeEach(() => vi.spyOn(Element.prototype, "setPointerCapture").mockImplementation(() => {}));
afterEach(() => vi.restoreAllMocks());

const ITEMS = [
  { kind: "board", key: "board:a", name: "A", desc: "第一個看板" },
  { kind: "folder", key: "folder:常看的", name: "常看的" },
  { kind: "line", key: "line:", name: "" },
  { kind: "board", key: "board:b", name: "B" },
  { kind: "board", key: "board:c", name: "C" },
];

function mount(items = ITEMS) {
  const app = {
    homeDashboard: {},
    view: { flashListHint: vi.fn() },
    setModalOpen: vi.fn(),
    dismissers: [],
    registerSheetDismiss(fn) {
      app.dismissers.push(fn);
      return () => app.dismissers.splice(app.dismissers.indexOf(fn), 1);
    },
  };
  const ctl = new FavOrder(app);
  ctl._base = withIds(items);
  app.favOrder = ctl;
  render(<FavOrderPage pttchrome={app} />);
  act(() => ctl._set({ phase: "editing", items: ctl._base }));
  return { app, ctl };
}
const page = () => document.querySelector(".composePage");
const key = (k) => document.querySelector(`[data-key="__${k}"]`);
const panel = (phase) => document.querySelector(`[data-fav-phase="${phase}"]`);
const rows = () => [...document.querySelectorAll(".favOrderRow")];
const order = () => rows().map((r) => r.dataset.favItem || "--").join(" ");
const handle = (i) => rows()[i].querySelector("[data-fav-handle]");
const actions = () => [...document.querySelectorAll("[data-fav-action]")];
// 第 i 列的「⋯」→ 選一項。
const act1 = (i, id) => {
  fireEvent.click(rows()[i].querySelector("[data-fav-actions]"));
  fireEvent.click(document.querySelector(`[data-fav-action="${id}"]`));
};
const H = () => rows()[0].offsetHeight;
const at = (i, dy = 0) => {
  const r = handle(i).getBoundingClientRect();
  return { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 + dy, pointerId: 7, button: 0 };
};

test("三種都列出來；最上面的不能再往上；沒換過不能存", () => {
  const { app } = mount();
  expect(app.setModalOpen).toHaveBeenLastCalledWith("favOrder", true);
  expect(order()).toBe("A 常看的 -- B C");
  expect(rows()[0].textContent).toContain("第一個看板");
  expect(rows()[1].querySelector("svg")).not.toBeNull();
  expect(rows()[2].textContent).toContain(i18n("favOrder_line"));
  expect(key("favOrderSave").disabled).toBe(true);
  expect(new Set(rows().map((r) => r.offsetHeight)).size).toBe(1);
  expect(getComputedStyle(handle(0)).touchAction).toBe("none");
});

test("拖把手：放開才換、別的列讓開；拖超過頭尾就停在頭尾；被系統接走放回原位", () => {
  mount();
  const from = at(0);
  const h = handle(0);
  fireEvent.pointerDown(h, from);
  fireEvent.pointerMove(h, { ...from, clientY: from.clientY + H() * 2 + 5 });
  expect(order()).toBe("A 常看的 -- B C");
  expect(rows()[0].hasAttribute("data-dragging")).toBe(true);
  expect(rows()[1].style.transform).toBe(`translateY(${-H()}px)`);
  expect(rows()[3].style.transform).toBe("");
  fireEvent.pointerUp(h, { ...from, clientY: from.clientY + H() * 2 + 5 });
  expect(order()).toBe("常看的 -- A B C");
  expect(rows().every((r) => !r.style.transform)).toBe(true);
  expect(document.activeElement).toBe(handle(2));
  expect(key("favOrderSave").disabled).toBe(false);

  const last = at(4);
  const c = handle(4);
  fireEvent.pointerDown(c, last);
  fireEvent.pointerMove(c, { ...last, clientY: last.clientY - H() * 40 });
  fireEvent.pointerUp(c, last);
  expect(order()).toBe("C 常看的 -- A B");

  const b = at(4);
  const hb = handle(4);
  fireEvent.pointerDown(hb, b);
  fireEvent.pointerMove(hb, { ...b, clientY: b.clientY - H() });
  fireEvent.pointerCancel(hb, b);
  expect(order()).toBe("C 常看的 -- A B");
  expect(rows().every((r) => !r.style.transform)).toBe(true);
});

test("不用拖：把手上按 ↑↓ Home End，或按「移到最上面」；焦點跟著那一項走", () => {
  mount();
  handle(0).focus();
  fireEvent.keyDown(document.activeElement, { key: "ArrowDown" });
  expect(order()).toBe("常看的 A -- B C");
  expect(document.activeElement).toBe(handle(1));
  fireEvent.keyDown(document.activeElement, { key: "ArrowUp" });
  fireEvent.keyDown(document.activeElement, { key: "ArrowUp" });
  expect(order()).toBe("A 常看的 -- B C");
  fireEvent.keyDown(document.activeElement, { key: "End" });
  expect(order()).toBe("常看的 -- B C A");
  fireEvent.keyDown(document.activeElement, { key: "Home" });
  expect(order()).toBe("A 常看的 -- B C");
  act1(3, "top");
  expect(order()).toBe("B A 常看的 -- C");
  expect(document.activeElement).toBe(rows()[0].querySelector("[data-fav-actions]"));
});

test("刪掉的留在原位可以復原；按存先列出會刪掉什麼，目錄寫明裡面的看板也會不見", () => {
  const { ctl } = mount();
  const save = vi.spyOn(ctl, "_begin").mockImplementation(() => {});
  ctl._blocked = () => null;
  ctl._walk = () => {};
  const undo = (i) => rows()[i].querySelector("[data-fav-undo]");
  act1(1, "remove");
  expect(document.activeElement).toBe(undo(1));
  expect(order()).toBe("A 常看的 -- B C");
  expect(rows()[1].hasAttribute("data-removed")).toBe(true);
  expect(rows()[1].textContent).toContain(i18n("favOrder_removedFolder"));
  expect(rows()[1].querySelector("[data-fav-handle], [data-fav-actions]")).toBeNull();
  expect(new Set(rows().map((r) => r.offsetHeight)).size).toBe(1);
  expect(undo(1).textContent).toBe(i18n("favOrder_undo"));
  expect(undo(1).offsetHeight).toBeGreaterThanOrEqual(44);
  fireEvent.click(undo(1));
  expect(rows()[1].hasAttribute("data-removed")).toBe(false);
  expect(key("favOrderSave").disabled).toBe(true);

  act1(0, "remove");
  act1(1, "remove");
  fireEvent.click(key("favOrderSave"));
  const items = [...panel("confirm").querySelectorAll("li")].map((li) => li.textContent);
  expect(items).toEqual(["A", i18n("favOrder_confirmFolder").replace("#name#", "常看的")]);
  expect(save).not.toHaveBeenCalled();
  expect(rows()[2].querySelector("[data-fav-actions]").disabled && key("favOrderSave").disabled).toBe(true);
  // Esc 收掉的是詢問，不是整頁。
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(panel("confirm")).toBeNull();
  expect(rows()[0].hasAttribute("data-removed")).toBe(true);
  fireEvent.click(key("favOrderSave"));
  fireEvent.click(key("favOrderConfirmYes"));
  expect(save).toHaveBeenCalledTimes(1);
  expect(panel("saving")).not.toBeNull();
});

test("改名、加目錄、加分隔線：不行的名稱當場說；收掉之後焦點回到原來那一顆", () => {
  const { ctl } = mount();
  const input = () => document.querySelector("[name=favOrder_name]");
  const type = (value) => fireEvent.change(input(), { target: { value } });
  const problem = () => document.querySelector("[data-fav-name-problem]")?.textContent;
  act1(1, "rename");
  expect(input().value).toBe("常看的");
  expect(document.activeElement).toBe(input());
  type("");
  expect(problem()).toBeUndefined();
  expect(key("favOrderNameOk").disabled).toBe(true);
  type("長".repeat(25));
  expect(problem()).toBe(i18n("favOrder_nameLong"));
  type("好😀");
  expect(problem()).toContain("😀");
  fireEvent.click(key("favOrderNameNo"));
  expect(order()).toBe("A 常看的 -- B C");
  expect(document.activeElement).toBe(rows()[1].querySelector("[data-fav-actions]"));

  act1(1, "rename");
  type("改過");
  fireEvent.click(key("favOrderNameOk"));
  fireEvent.click(key("favOrderAddFolder"));
  expect(input().value).toBe("");
  type("新加的");
  fireEvent.submit(input().form);
  fireEvent.click(key("favOrderAddLine"));
  expect(order()).toBe("A 改過 -- B C 新加的 --");
  expect(ctl.stepCount()).toBe(5); // 改名、加分隔線、加目錄、改它的名字、C 往上搬
  act1(5, "top");
  expect(order()).toBe("新加的 A 改過 -- B C --");
  expect(new Set(rows().map((r) => r.offsetHeight)).size).toBe(1);
});

test("把看板搬進目錄：點名稱、選目錄；留在原位寫搬去哪裡、一樣高、可以復原；焦點不掉", () => {
  const { ctl } = mount();
  const into = (i) => rows()[i].querySelector("[data-fav-into]");
  const folders = () => [...document.querySelectorAll("[data-fav-folder]")];
  expect(rows().map((r, i) => !!into(i))).toEqual([true, false, false, true, true]);
  expect(document.querySelector("[data-fav-up]")).toBeNull();
  fireEvent.click(into(3));
  // 只有一個目錄也要自己選，看得到是哪一個。
  expect(panel("picking").textContent).toContain("「B」");
  expect(folders().map((b) => b.textContent)).toEqual(["常看的"]);
  expect(folders()[0].offsetHeight).toBeGreaterThanOrEqual(44);
  expect(document.activeElement).toBe(folders()[0]);
  expect(key("favOrderSave").disabled && into(0).disabled).toBe(true);
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(panel("picking")).toBeNull();
  expect(document.activeElement).toBe(into(3));

  fireEvent.click(into(3));
  fireEvent.click(folders()[0]);
  expect(order()).toBe("A 常看的 -- B C");
  expect(rows()[3].textContent).toContain(i18n("favOrder_goesInto").replace("#name#", "常看的"));
  expect(rows()[3].querySelector("[data-fav-handle], [data-fav-actions], [data-fav-into]")).toBeNull();
  expect(new Set(rows().map((r) => r.offsetHeight)).size).toBe(1);
  const undo = rows()[3].querySelector("[data-fav-undo]");
  expect(undo.textContent).toBe(i18n("favOrder_undo"));
  expect(document.activeElement).toBe(undo);
  expect(ctl.stepCount()).toBe(1);

  // 剛加的也能選；兩個同名的寫出是第幾項。
  act(() => (ctl.askName(null), ctl.setName("常看的")));
  expect(rows()[3].dataset.into).toBe("常看的");
  fireEvent.click(into(0));
  expect(folders().map((b) => b.textContent)).toEqual([2, 6].map((i) => i18n("favOrder_intoNth").replace("#name#", "常看的").replace("#i#", i)));
  fireEvent.click(key("favOrderIntoNo"));

  // 目錄要刪掉 ⇒ 不搬了；兩個都刪掉就沒得選。
  act1(1, "remove");
  expect(rows()[3].dataset.into).toBeUndefined();
  expect(into(3)).not.toBeNull();
  act1(5, "remove");
  expect(into(0)).toBeNull();
  fireEvent.click(rows()[1].querySelector("[data-fav-undo]"));
  fireEvent.click(rows()[3].querySelector("[data-fav-undo]"));
  expect(rows()[3].dataset.into).toBeUndefined();
  expect(into(3)).not.toBeNull();
});

test("打開目錄：標題換成它、有「回上一層」；看板可以搬到上一層；沒存就要換一層先問", () => {
  const { app, ctl } = mount();
  const title = () => document.querySelector(".composePageTitle").textContent;
  const open = () => document.querySelector("[data-fav-open]");
  expect(title()).toBe(i18n("favOrder_page"));
  expect(key("composeBack")).toBeNull();
  expect(rows().map((r) => !!r.querySelector("[data-fav-open]"))).toEqual([false, true, false, false, false]);
  expect(open().offsetHeight).toBeGreaterThanOrEqual(44);

  // 走進去那一段送鍵由 fav_order.test.js 守，這裡直接給讀到的。
  let arrive;
  ctl._begin = () => {};
  ctl._blocked = () => null;
  ctl._visit = (path) => {
    arrive = () => (ctl._arrive({ path, base: withIds([ITEMS[3], ITEMS[0], { ...ITEMS[1], name: "子", key: "folder:子" }]) }), ctl._set({ phase: "editing", items: ctl._base }));
  };
  fireEvent.click(open());
  expect(panel("opening").textContent).toContain("常看的");
  expect(title()).toBe(i18n("favOrder_page"));
  expect(open().disabled && key("favOrderAddLine").disabled).toBe(true);
  act(() => arrive());
  expect(title()).toBe("常看的");
  expect(order()).toBe("B A 子");
  expect(new Set(rows().map((r) => r.offsetHeight)).size).toBe(1);
  expect(key("composeBack").getAttribute("aria-label")).toBe(i18n("favOrder_up"));

  fireEvent.click(rows()[0].querySelector("[data-fav-into]"));
  const up = document.querySelector("[data-fav-up]");
  expect(up.textContent).toBe(i18n("favOrder_intoUp").replace("#name#", i18n("favOrder_topLevel")));
  expect(document.activeElement).toBe(up);
  fireEvent.click(up);
  expect(rows()[0].textContent).toContain(i18n("favOrder_goesUp"));
  expect(rows()[0].querySelector("[data-fav-handle], [data-fav-actions], [data-fav-into]")).toBeNull();
  expect(new Set(rows().map((r) => r.offsetHeight)).size).toBe(1);

  // 系統返回：先問；再按一次是收掉詢問，不是丟掉。
  act(() => app.dismissers.at(-1)());
  expect(panel("leaving").textContent).toContain(i18n("favOrder_leaveLevel"));
  act(() => app.dismissers.at(-1)());
  expect(panel("leaving")).toBeNull();
  expect(rows()[0].hasAttribute("data-up")).toBe(true);
  const save = vi.spyOn(ctl, "save").mockImplementation(() => {});
  fireEvent.click(key("composeBack"));
  fireEvent.click(key("favOrderSaveFirst"));
  expect(save).toHaveBeenCalledWith({ up: true });
  fireEvent.click(key("favOrderDiscard"));
  expect(title()).toBe(i18n("favOrder_page"));
  expect(order()).toBe("A 常看的 -- B C");
  expect(document.activeElement).toBe(open());
  expect(ctl.dirty()).toBe(false);

  // 剛加的目錄：說要先存，不換頁。
  act(() => (ctl.askName(null), ctl.setName("新的")));
  fireEvent.click(rows()[5].querySelector("[data-fav-open]"));
  expect(panel("note").textContent).toBe(i18n("favOrder_openUnsaved").replace("#name#", "新的"));
  // 最上層：Esc 照樣是關掉（先問）。
  fireEvent.keyDown(document.body, { key: "Escape" });
  fireEvent.click(key("favOrderDiscard"));
  expect(page()).toBeNull();
});

test("「⋯」：列出這一項能做的；名稱寫完整；搬走接著選目錄；返回鍵、取消收掉它，焦點還在原來那一顆", () => {
  const { app } = mount();
  const menu = (i) => rows()[i].querySelector("[data-fav-actions]");
  const ids = (i) => {
    fireEvent.click(menu(i));
    const out = actions().map((b) => b.dataset.favAction);
    fireEvent.click(key("favOrderActionsNo"));
    return out.join(" ");
  };
  // 最上面那一項不用再往上；分隔線、目錄不能搬。
  expect([0, 1, 2, 3].map(ids)).toEqual(["move remove", "rename top remove", "top remove", "move top remove"]);
  fireEvent.click(menu(1));
  expect(panel("acting").textContent).toContain("常看的");
  expect(rows()[1].hasAttribute("data-acting")).toBe(true);
  expect(document.activeElement).toBe(actions()[0]);
  expect(actions().every((b) => b.offsetHeight >= 44)).toBe(true);
  expect(menu(0).disabled && key("favOrderSave").disabled).toBe(true);
  act(() => app.dismissers.at(-1)());
  expect(panel("acting")).toBeNull();
  expect(document.activeElement).toBe(menu(1));

  act1(3, "move");
  fireEvent.click(document.querySelector("[data-fav-folder]"));
  expect(rows()[3].dataset.into).toBe("常看的");
});

test("窄手機：最長的目錄名稱看得到一半以上，列一樣高，按鈕夠大；目錄裡改過，「還沒存」不被長標題擠掉", () => {
  const name = "平常上班通勤的時候會看的那幾個看板都放在這裡面喔";
  const { ctl } = mount([...ITEMS, { kind: "folder", key: "folder:" + name, name }]);
  page().style.width = "360px";
  expect(new Set(rows().map((r) => r.offsetHeight)).size).toBe(1);
  const box = rows()[5].querySelector(".favOrderName > span");
  const line = parseFloat(getComputedStyle(box).fontSize);
  const shown = Math.floor(box.clientWidth / line) * 2; // 兩行，一個中文字寬＝字級
  expect(shown).toBeGreaterThanOrEqual(name.length / 2);
  expect(box.closest("button").offsetHeight).toBeGreaterThanOrEqual(box.offsetHeight);
  for (const b of rows()[5].querySelectorAll("button")) expect(Math.min(b.offsetWidth, b.offsetHeight)).toBeGreaterThanOrEqual(44);

  act(() => (ctl._arrive({ path: [{ list: ctl._base, at: 6 }], base: withIds([ITEMS[0], ITEMS[3]]) }), ctl._set({ phase: "editing", items: ctl._base })));
  act(() => ctl.move(0, 1));
  const status = document.querySelector(".composePageStatus");
  expect(status.textContent).toBe(i18n("favOrder_untouched"));
  expect(status.scrollWidth).toBeLessThanOrEqual(status.clientWidth);
  expect(status.clientWidth).toBeGreaterThan(0);
  // 電腦上「還沒存」與關閉鈕還是靠右。
  page().style.width = "1200px";
  const edge = page().getBoundingClientRect().right - key("composeClose").getBoundingClientRect().right;
  expect(edge).toBeLessThan(10);
});

test("一項都沒有：說一聲，還是可以加", () => {
  mount([]);
  expect(document.querySelector("[data-fav-empty]")).not.toBeNull();
  fireEvent.click(key("favOrderAddLine"));
  expect(rows()).toHaveLength(1);
  expect(document.querySelector("[data-fav-empty]")).toBeNull();
});

test("換過順序要關先問；存的途中鎖住；沒存成的原因寫出來、順序還在", () => {
  const { app, ctl } = mount();
  act1(3, "top");
  expect(page().textContent).toContain(i18n("favOrder_untouched"));
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(panel("leaving").getAttribute("role")).toBe("alert");
  fireEvent.click(key("favOrderStay"));
  expect(panel("leaving")).toBeNull();

  act(() => ctl._saving("favOrder_step", { i: 1, n: 3 }));
  expect(panel("saving").textContent).toMatch(/1.*3/);
  expect(handle(1).disabled && key("favOrderSave").disabled).toBe(true);
  act(() => app.dismissers.at(-1)());
  expect(page()).not.toBeNull();

  act(() => ctl._set({ phase: "editing", items: ctl.state.items, error: "別處改過" }));
  expect(panel("failed").textContent).toBe("別處改過");
  expect(order()).toBe("B A 常看的 -- C");
  act(() => app.dismissers.at(-1)());
  fireEvent.click(key("favOrderDiscard"));
  expect(page()).toBeNull();
  expect(app.setModalOpen).toHaveBeenLastCalledWith("favOrder", false);
});

test("要搬的超過一次的上限 ⇒ 先說會分次；不接管的說明原因", () => {
  const { ctl } = mount(Array.from({ length: 30 }, (_, i) => ({ kind: "board", key: "board:" + i, name: "B" + i })));
  const count = () => document.querySelector("[data-fav-count]")?.textContent;
  expect(count()).toBeUndefined();
  act(() => ctl._set({ phase: "editing", items: [...ctl._base].reverse() }));
  expect(count()).toMatch(/29.*20/);
  act(() => ctl._set({ phase: "refused", message: "認不出" }));
  expect(panel("refused").getAttribute("role")).toBe("alert");
  fireEvent.click(key("favOrderClose"));
  expect(page()).toBeNull();
});

test("首頁的「整理」：我的最愛讀過了才有，正在更新時不能按，設定關掉就沒有", () => {
  const state = { visible: true, fetching: false, boards: [{ name: "A" }], savedAt: null, recents: [] };
  let on = true;
  let push;
  const app = {
    homeDashboard: { state, onChange: (fn) => ((push = fn), fn(state), () => {}) },
    favOrder: { available: () => on, open: vi.fn() },
  };
  render(<HomeDashboard pttchrome={app} />);
  const button = () => document.querySelector("[data-home-fav-order]");
  fireEvent.click(button());
  expect(app.favOrder.open).toHaveBeenCalledTimes(1);
  act(() => push({ ...state, fetching: true }));
  expect(button().disabled).toBe(true);
  act(() => push({ ...state, boards: null }));
  expect(button()).toBeNull();
  on = false;
  act(() => push({ ...state }));
  expect(button()).toBeNull();
});
