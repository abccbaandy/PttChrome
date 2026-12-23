// real-input: tests/e2e/android/apk.android.spec.js（真的按 Home 再回來，問系統鍵盤有沒有開）
// 手機切出 App 再回來，軟鍵盤不可以自己跳出來（src/js/keyboard_on_return.js、docs/mobile.md）。
import { installKeyboardOnReturn, isTextEntry, SETTLE_MS } from "../../src/js/keyboard_on_return";

// 假的視窗與頁面：只有「焦點在誰」「看不看得見」「視窗有沒有焦點」三件事。
function makeStage() {
  const on = {};
  const listen = (prefix) => ({
    addEventListener: (type, fn) => (on[prefix + type] = fn),
    removeEventListener: (type) => delete on[prefix + type],
  });
  const body = { tagName: "BODY" };
  const st = { focused: true, collapsed: true };
  const doc = { ...listen("d:"), hidden: false, hasFocus: () => st.focused, activeElement: body };
  const win = { ...listen("w:"), getSelection: () => ({ isCollapsed: st.collapsed }) };
  const makeInput = (tagName = "INPUT", type = "text") => {
    const el = {
      tagName,
      type,
      focus: () => (doc.activeElement = el),
      blur: () => (doc.activeElement = doc.activeElement === el ? body : doc.activeElement),
    };
    return el;
  };
  const input = makeInput();
  const app = {
    mobile: true,
    softKeyboard: false,
    _keyboardInset: 0,
    _keyboardAway: false,
    _focusParked: false,
    inputArea: input,
    view: { isComposition: false },
    setInputAreaFocus: vi.fn(() => input.focus()),
    dropSoftKeyboard: vi.fn(() => {
      app.softKeyboard = false;
      app._keyboardAway = false;
    }),
    settleKeyboard: vi.fn(() => (app._keyboardAway = false)),
  };
  input.focus();
  const uninstall = installKeyboardOnReturn(app, win, doc);
  // Android 的順序：離開＝視窗先失去焦點、頁面後變成看不見；回來＝先看得見、視窗後拿到焦點。
  const steps = {
    blur: () => ((st.focused = false), on["w:blur"]()),
    hide: () => ((doc.hidden = true), on["d:visibilitychange"]()),
    show: () => ((doc.hidden = false), on["d:visibilitychange"]()),
    focus: () => ((st.focused = true), on["w:focus"]()),
  };
  const leave = () => (steps.blur(), steps.hide());
  return { app, doc, input, makeInput, st, steps, leave, uninstall, body, on };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("鍵盤沒開著時離開", () => {
  test("REGRESSION：視窗一失去焦點，輸入框就不再有焦點（系統回來時不會替它叫出鍵盤）", () => {
    const { app, doc, input, steps, body } = makeStage();
    expect(doc.activeElement).toBe(input);
    steps.blur();
    expect(doc.activeElement).toBe(body);
    expect(app._focusParked).toBe(true);
  });

  test("回來：頁面先看得見時還不放回焦點，等視窗真的有焦點才放回 #t", () => {
    const { app, doc, input, steps, leave, body } = makeStage();
    leave();
    steps.show();
    expect(doc.activeElement).toBe(body);
    steps.focus();
    expect(doc.activeElement).toBe(input);
    expect(app._focusParked).toBe(false);
  });

  test("只有視窗失去焦點又拿回（通知列拉下來）⇒ 焦點放回", () => {
    const { doc, input, steps } = makeStage();
    steps.blur();
    steps.focus();
    expect(doc.activeElement).toBe(input);
  });

  test("沒有 blur、只有頁面看不見 ⇒ 一樣收起來、一樣放回", () => {
    const { doc, input, steps, body } = makeStage();
    steps.hide();
    expect(doc.activeElement).toBe(body);
    steps.show();
    expect(doc.activeElement).toBe(input);
  });

  test("softKeyboard 沒跟上（鍵盤早就不在了）⇒ 一併歸零，回來不會以為鍵盤開著", () => {
    const { app, doc, steps, body } = makeStage();
    app.softKeyboard = true;
    steps.blur();
    expect(app.dropSoftKeyboard).toHaveBeenCalledTimes(1);
    expect(app.softKeyboard).toBe(false);
    expect(doc.activeElement).toBe(body);
  });

  test("焦點在別的輸入框（推文列、搜尋）⇒ 也收起來；回來焦點給 #t", () => {
    const { doc, input, makeInput, steps, leave, body } = makeStage();
    makeInput("TEXTAREA").focus();
    leave();
    expect(doc.activeElement).toBe(body);
    steps.show();
    steps.focus();
    expect(doc.activeElement).toBe(input);
  });

  test("回來時畫面上選著字 ⇒ 不搶焦點（會把選取清掉）", () => {
    const { app, st, steps, leave } = makeStage();
    leave();
    st.collapsed = false;
    steps.show();
    steps.focus();
    expect(app.setInputAreaFocus).not.toHaveBeenCalled();
    expect(app._focusParked).toBe(false);
  });

  test("可以一再切出切入", () => {
    const { doc, input, steps, leave, body } = makeStage();
    for (let i = 0; i < 3; ++i) {
      leave();
      expect(doc.activeElement).toBe(body);
      steps.show();
      steps.focus();
      expect(doc.activeElement).toBe(input);
    }
  });
});

describe("鍵盤開著時離開（打字到一半）", () => {
  test("什麼都不動；途中鍵盤不見不算使用者收的，回來一會兒之後才結算", () => {
    const { app, doc, input, steps, leave } = makeStage();
    app.softKeyboard = true;
    app._keyboardInset = 300;
    steps.blur();
    app._keyboardInset = 0;
    steps.hide();
    expect(doc.activeElement).toBe(input);
    expect(app.softKeyboard).toBe(true);
    expect(app._keyboardAway).toBe(true);
    steps.show();
    steps.focus();
    expect(app.settleKeyboard).not.toHaveBeenCalled();
    vi.advanceTimersByTime(SETTLE_MS);
    expect(app.settleKeyboard).toHaveBeenCalledTimes(1);
    leave();
  });

  test("別的輸入框開著鍵盤 ⇒ 焦點留著（打到一半的推文不動）", () => {
    const { app, doc, makeInput, leave } = makeStage();
    const other = makeInput("TEXTAREA");
    other.focus();
    app._keyboardInset = 300;
    leave();
    expect(doc.activeElement).toBe(other);
  });
});

test("桌機、組字中、焦點不在輸入框 ⇒ 都不動", () => {
  const a = makeStage();
  a.app.mobile = false;
  a.leave();
  expect(a.doc.activeElement).toBe(a.input);

  const b = makeStage();
  b.app.view.isComposition = true;
  b.leave();
  expect(b.doc.activeElement).toBe(b.input);

  const c = makeStage();
  const button = c.makeInput("BUTTON", "submit");
  button.focus();
  c.leave();
  expect(c.doc.activeElement).toBe(button);
  expect(c.app._focusParked).toBe(false);
});

test("uninstall 解除全部監聽", () => {
  const { uninstall, on } = makeStage();
  uninstall();
  expect(Object.keys(on)).toEqual([]);
});

test("isTextEntry：會叫出鍵盤的才算", () => {
  expect(isTextEntry({ tagName: "INPUT", type: "text" })).toBe(true);
  expect(isTextEntry({ tagName: "INPUT", type: "search" })).toBe(true);
  expect(isTextEntry({ tagName: "TEXTAREA" })).toBe(true);
  expect(isTextEntry({ tagName: "DIV", isContentEditable: true })).toBe(true);
  expect(isTextEntry({ tagName: "INPUT", type: "checkbox" })).toBe(false);
  expect(isTextEntry({ tagName: "BODY" })).toBe(false);
  expect(isTextEntry(null)).toBe(false);
});
