// @unit-env browser
// real-input: tests/e2e/offline/floor_jump.offline.spec.js
//   （page.click／手機 tap；本檔手捏事件只測分支邏輯，見 tests/unit/e2e_real_input.test.js）
// 點 >>12 跳到那一樓（js/floor_jump.js）與「回到剛才的位置」（components/FloorBackButton）：
//   1. 同一篇有兩份樓號（轉錄進來的留言）⇒ 取點的那一則之前最近的那一份；多行留言整則一起亮；
//   2. 目標已經在畫面上 ⇒ 不捲、不出現按鈕；
//   3. 連跳兩次一層一層退；換一篇、離開文章就全部收掉。
import { render, act, fireEvent } from "@testing-library/react";
import { FloorBackButton } from "../../src/components/FloorBackButton";
import { FloorJump } from "../../src/js/floor_jump";
import { setupI18n } from "../../src/js/i18n";

beforeAll(() => setupI18n());

const ROW = 20;
let main, flashed;
afterEach(() => main.remove());

// rows：[樓號, 是不是第二行以後]；null ＝內文列。每列 20px，視口 200px。
function make(rows) {
  main = document.createElement("div");
  main.style.cssText = "position:fixed; top:0; left:0; width:300px; height:200px; overflow-y:auto";
  const mc = document.createElement("div");
  main.appendChild(mc);
  flashed = [];
  rows.forEach((r, i) => {
    const el = document.createElement("span");
    el.setAttribute("type", "bbsrow");
    el.setAttribute("srow", String(i));
    el.style.cssText = `display:block; height:${ROW}px`;
    if (r) el.setAttribute("data-pusher-floor", String(r[0]));
    if (r && r[1]) el.setAttribute("data-pusher-cont", "amy");
    el.appendChild(document.createElement("a"));
    el.animate = () => void flashed.push(i);
    mc.appendChild(el);
  });
  document.body.appendChild(main);
  const buf = { pageState: 3, pageLines: rows, addEventListener() {} };
  const core = { buf, view: { mainDisplay: main, mainContainer: mc, _articleInstanceId: 1 }, easyReading: { _enabled: true } };
  core.floorJump = new FloorJump(core);
  const link = (i) => mc.children[i].firstChild;
  return { core, jump: core.floorJump, link };
}
const button = () => document.getElementById("floorBackButton");
const body = (n) => Array.from({ length: n }, () => null);

test("取點的那一則之前最近的那一份；多行整則一起亮；上面留兩列", () => {
  const rows = [[1], [2], ...body(30), [1], [2], [2, true], [3], ...body(30), [4]];
  const { jump, link } = make(rows);
  main.scrollTop = 1e6;
  expect(jump.go(2, 2, link(rows.length - 1))).toBe(true);
  expect(flashed).toEqual([33, 34]);
  expect(main.scrollTop).toBe(31 * ROW);
});

test("目標已經看得到 ⇒ 只亮一下", () => {
  const { jump, link } = make([[1], [2], ...body(30)]);
  jump.go(1, 1, link(1));
  expect(flashed).toEqual([0]);
  expect(main.scrollTop).toBe(0);
  expect(jump.state.visible).toBe(false);
});

test("連跳兩次一層一層退回原位；換一篇就收掉", () => {
  const rows = [[1], ...body(30), [2], ...body(30), [3], ...body(5)];
  const { core, jump, link } = make(rows);
  render(<FloorBackButton pttchrome={core} />);
  expect(button()).toBeNull();
  main.scrollTop = 1e6;
  const start = main.scrollTop;
  act(() => void jump.go(2, 2, link(62)));
  expect(button().textContent).toContain("#3");
  const middle = main.scrollTop;
  act(() => void jump.go(1, 1, link(31)));
  expect(button().textContent).toContain("#2");
  fireEvent.click(button());
  expect(main.scrollTop).toBe(middle);
  expect(button().textContent).toContain("#3");
  fireEvent.click(button());
  expect(main.scrollTop).toBe(start);
  expect(button()).toBeNull();

  act(() => void jump.go(1, 1, link(62)));
  expect(button()).not.toBeNull();
  core.view._articleInstanceId = 2;
  act(() => jump.refresh());
  expect(button()).toBeNull();
});

test("從清單跳過來（整理留言）⇒ 捲過去、整則亮一下，不出現返回鈕；那一列沒畫出來 ⇒ false、不捲", () => {
  const { core, jump } = make([[1], ...body(30), [2], [2, true], [3], ...body(30)]);
  expect(jump.showRow(31)).toBe(true);
  expect(flashed).toEqual([31, 32]);
  expect(main.scrollTop).toBe(29 * ROW);
  expect(jump.state.visible).toBe(false);
  core.view.mainContainer.children[0].remove();
  const at = main.scrollTop; // 上面少一列，瀏覽器自己會補償捲動位置 ⇒ 拿掉之後才量
  expect(jump.showRow(0)).toBe(false);
  expect(main.scrollTop).toBe(at);
});
