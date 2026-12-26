// @unit-env browser
// real-input: tests/e2e/offline/activity_slow_alert.offline.spec.js
// 「PTT 限速中」提示的外殼（src/components/ActivitySlowNotice）：沒在限速不畫；桌機浮動版與手機
// App Bar 版只畫一個；點開看得到 PTT 的理由；關掉就清；滑鼠事件不外洩。
import { render, fireEvent, act } from "@testing-library/react";
import { ActivitySlowNotice } from "../../src/components/ActivitySlowNotice";
import { ACTIVITY_SLOW_ID, ActivitySlow, isActivitySlowTarget } from "../../src/js/activity_slow";
import { setupI18n, i18n } from "../../src/js/i18n";

beforeAll(() => setupI18n());

const root = () => document.getElementById(ACTIVITY_SLOW_ID);
const q = (sel) => document.querySelector(sel);
let main;
beforeEach(() => {
  main = document.createElement("div");
  main.style.cssText = "position:fixed;left:60px;right:60px;top:0;bottom:0";
  document.body.appendChild(main);
});
afterEach(() => main.remove());

const app = (extra) => ({ activitySlow: new ActivitySlow({}), view: { mainDisplay: main }, mobile: false, ...extra });
const slow = (reason, time = "") => ({ reason, time, expiresAt: Date.now() + 60000, user: null });

test("沒在限速不畫；限速中出現在終端機左邊的空白，點開有說明與 PTT 的理由，關掉就清", () => {
  const a = app();
  render(<ActivitySlowNotice pttchrome={a} />);
  expect(root()).toBeNull();
  act(() => a.activitySlow._set(slow("reason from PTT")));
  expect(root().dataset.slot).toBe("side");
  expect(root().getBoundingClientRect().right).toBeLessThanOrEqual(60);
  expect(q(".activitySlowTime")).toBeNull();
  expect(q(".activitySlowCard")).toBeNull();
  const onWindow = vi.fn();
  window.addEventListener("click", onWindow);
  try {
    expect(fireEvent.mouseDown(q(".activitySlowChip"))).toBe(false); // 不搶 #t 焦點
    fireEvent.click(q(".activitySlowChip"));
    expect(onWindow).not.toHaveBeenCalled();
  } finally {
    window.removeEventListener("click", onWindow);
  }
  expect(q(".activitySlowCard").textContent).toContain("reason from PTT");
  expect(q(".activitySlowCard").textContent).toContain(i18n("activitySlow_noteUnknown"));
  expect(isActivitySlowTarget(q(".activitySlowReason"))).toBe(true);
  expect(isActivitySlowTarget(document.body)).toBe(false);
  fireEvent.click(q("[data-slow-clear]"));
  expect(root()).toBeNull();
  expect(a.activitySlow.current()).toBeNull();
});

test("有時間就寫出來；點外面收起說明、提示還在", () => {
  const a = app();
  render(<ActivitySlowNotice pttchrome={a} />);
  act(() => a.activitySlow._set(slow("x", "14:30")));
  expect(q(".activitySlowTime").textContent).toBe("14:30");
  // 「限速中」一個字一行、時間在下面，不疊在一起，也不超出那條空白。
  const word = q(".activitySlowWord").getBoundingClientRect();
  const clock = q(".activitySlowTime").getBoundingClientRect();
  expect(word.height).toBeGreaterThan(word.width * 2);
  expect(clock.top).toBeGreaterThanOrEqual(word.bottom);
  expect(clock.right).toBeLessThanOrEqual(60);
  fireEvent.click(q(".activitySlowChip"));
  expect(q(".activitySlowCard").textContent).toContain(i18n("activitySlow_noteUntil"));
  fireEvent.mouseDown(document.body);
  expect(q(".activitySlowCard")).toBeNull();
  expect(root()).not.toBeNull();
});

test("手機只畫 App Bar 那一個", () => {
  const a = app({ mobile: true });
  a.activitySlow._set(slow("x"));
  const { unmount } = render(<ActivitySlowNotice pttchrome={a} />);
  expect(root()).toBeNull();
  unmount();
  render(<ActivitySlowNotice pttchrome={a} inline />);
  expect(root().dataset.slot).toBe("bar");
});
