// @unit-env browser
// real-input: tests/e2e/offline/mobile_follow_only.offline.spec.js
// 列表的文章全被黑名單藏起來時的說明（js/list_hidden.js、docs/list-row-filter.md「一列都不剩」）。鎖：
//   空了一下子還是空的才說、有看得到的就收掉；原生列表、文章裡、開著「只看關注」、全是刪除的文章都不說；
//   按鈕去黑名單設定，滑鼠事件不外洩給終端機。
import { render, act, fireEvent } from "@testing-library/react";
import { ListHidden as Note } from "../../src/components/ListHidden";
import { ListHidden, SHOW_AFTER_MS } from "../../src/js/list_hidden";
import { visibleListIndices } from "../../src/js/list_session";
import { OWNER_ARTICLE_LIST } from "../../src/js/list_render_owner";
import { Event } from "../../src/js/event";
import { setupI18n, i18n } from "../../src/js/i18n";
import { row, seg } from "./helpers/screen_fixtures";

beforeAll(() => setupI18n());
beforeEach(() => {
  vi.useFakeTimers();
  document.body.insertAdjacentHTML("beforeend", '<div id="mainContainer"><div class="listBodyView" style="height:400px"></div></div>');
});
afterEach(() => {
  document.getElementById("mainContainer").remove();
  vi.useRealTimers();
});

const listRow = (num, author, title = "□ [閒聊] 隨便") => `${String(num).padStart(7)} + 2 6/14 ${author.padEnd(13)}${title}`;

function mount(texts, blacklist = ["bad"]) {
  const buf = { listRenderMode: "buffer", listRenderOwner: OWNER_ARTICLE_LIST, pageState: 2 };
  Event.mixin(buf);
  const view = { blacklist: new Set(blacklist), titleBlacklist: [], listFollowOnly: () => null };
  const set = (t) => {
    buf.texts = t;
    buf.listLines = t.map((x) => row(seg(x)));
  };
  set(texts);
  const app = { buf, view, listSession: { visibleRowCount: () => visibleListIndices(buf.texts, view.blacklist, view.titleBlacklist).length } };
  app.listHidden = new ListHidden(app);
  const onOpenSetting = vi.fn();
  render(<Note pttchrome={app} onOpenSetting={onOpenSetting} />);
  const settle = (ms = SHOW_AFTER_MS) =>
    act(() => {
      buf.dispatchEvent(new CustomEvent("screenSettled"));
      vi.advanceTimersByTime(ms);
    });
  return { app, buf, view, set, settle, onOpenSetting };
}
const note = () => document.getElementById("listHiddenNote");

test("全被黑名單藏起來：過一下才說，補到看得見的就收掉；按鈕去黑名單設定", () => {
  const { settle, set, onOpenSetting } = mount([listRow(1, "bad"), listRow(2, "bad")]);
  settle(SHOW_AFTER_MS - 1);
  expect(note()).toBeNull();
  settle(1);
  expect(note().textContent).toContain(i18n("listHidden_all"));
  const button = note().querySelector("button");
  expect(button.offsetHeight).toBeGreaterThanOrEqual(44);
  const leaked = vi.fn();
  for (const t of ["mousedown", "mouseup", "click"]) window.addEventListener(t, leaked);
  for (const fire of [fireEvent.mouseDown, fireEvent.mouseUp, fireEvent.click]) fire(button);
  for (const t of ["mousedown", "mouseup", "click"]) window.removeEventListener(t, leaked);
  expect(onOpenSetting).toHaveBeenCalledWith("blacklist");
  expect(leaked).not.toHaveBeenCalled();
  set([listRow(1, "bad"), listRow(2, "good")]);
  settle(0);
  expect(note()).toBeNull();
});

test.each([
  ["有看得到的文章", (m) => m.set([listRow(1, "good")])],
  ["還沒抓到列表", (m) => m.set([])],
  ["原生列表", (m) => (m.buf.listRenderMode = "off")],
  ["文章裡", (m) => (m.buf.pageState = 3)],
  ["看板列表", (m) => (m.buf.listRenderOwner = "other")],
  ["開著只看關注（那邊自己會說）", (m) => (m.view.listFollowOnly = () => ({}))],
  ["全是刪除的，不是黑名單藏的", (m) => m.set(["      1   6/14 -            □ (本文已被刪除) [someone]"])],
])("不說：%s", (_, change) => {
  const m = mount([listRow(1, "bad")]);
  change(m);
  m.settle();
  expect(note()).toBeNull();
});
