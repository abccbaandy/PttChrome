// real-input: tests/e2e/android/apk.android.spec.js（真的按 Home 再回來，問系統鍵盤有沒有開）
// 手機切出 App 再回來，軟鍵盤不可以自己跳出來（src/js/keyboard_on_return.js、docs/mobile.md）。
import {
  HARD_KEY_MS,
  installKeyboardOnReturn,
  isTextEntry,
  MAX_CLOSES,
  PUT_BACK_MS,
  QUIET_MS,
  RECHECK_MS,
  SETTLE_MS,
} from "../../src/js/keyboard_on_return";
import { App } from "../../src/js/pttchrome";

// 假的視窗與頁面：「焦點在誰」「看不看得見」「視窗有沒有焦點」，加上一個 16ms 的畫面幀。
// WebView 只在幀的結尾才把「現在有沒有輸入框」告訴系統 ⇒ 每一幀記一次（toSystem）。
const FRAME = 16;
function makeStage() {
  const on = {};
  const listen = (prefix) => ({
    addEventListener: (type, fn) => (on[prefix + type] = fn),
    removeEventListener: (type) => delete on[prefix + type],
  });
  const body = { tagName: "BODY" };
  const st = { focused: true, collapsed: true };
  const doc = { ...listen("d:"), hidden: false, hasFocus: () => st.focused, activeElement: body };
  const toSystem = [];
  const win = {
    ...listen("w:"),
    getSelection: () => ({ isCollapsed: st.collapsed }),
    requestAnimationFrame: (cb) =>
      setTimeout(() => {
        cb();
        toSystem.push(doc.activeElement === body ? "none" : "editor");
      }, FRAME),
  };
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
    _focusSettling: false,
    inputArea: input,
    view: { isComposition: false },
    setInputAreaFocus: vi.fn(() => input.focus()),
    dropSoftKeyboard: vi.fn(() => {
      app.softKeyboard = false;
      app._keyboardAway = false;
    }),
    settleKeyboard: vi.fn(() => (app._keyboardAway = false)),
    adoptSoftKeyboard: vi.fn(() => (app.softKeyboard = true)),
  };
  input.focus();
  const { uninstall, onKeyboardInset } = installKeyboardOnReturn(app, win, doc);
  // 鍵盤高度變了（App._onVisualViewport 的順序：先寫 _keyboardInset 再通知）。
  const inset = (px) => ((app._keyboardInset = px), onKeyboardInset());
  // Android 的順序：離開＝視窗先失去焦點、頁面後變成看不見；回來＝先看得見、視窗後拿到焦點。
  const steps = {
    blur: () => ((st.focused = false), on["w:blur"]()),
    hide: () => ((doc.hidden = true), on["d:visibilitychange"]()),
    show: () => ((doc.hidden = false), on["d:visibilitychange"]()),
    focus: () => ((st.focused = true), on["w:focus"]()),
  };
  const leave = () => (steps.blur(), steps.hide());
  const comeBack = () => (steps.show(), steps.focus());
  return { app, doc, input, makeInput, st, steps, leave, comeBack, inset, uninstall, body, on, toSystem };
}
const twoFrames = () => vi.advanceTimersByTime(FRAME * 2);
// 回來之後等到焦點放回 #t 為止。
const settle = () => vi.advanceTimersByTime(FRAME * 2 + PUT_BACK_MS);

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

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
    settle();
    expect(doc.activeElement).toBe(input);
    expect(app._focusParked).toBe(false);
    expect(app._focusSettling).toBe(false);
  });

  test("REGRESSION：App 裡只收得到 visibilitychange、離開後一幀都沒出 ⇒ 回來先讓 WebView 回報「沒有輸入框」，等系統決定完才放回焦點", () => {
    const { app, doc, input, st, steps, body, toSystem } = makeStage();
    st.focused = true; // WebView：切出去網頁仍以為視窗有焦點
    steps.hide();
    steps.show();
    expect(app._focusSettling).toBe(true);
    twoFrames();
    expect(doc.activeElement).toBe(body);
    settle();
    expect(doc.activeElement).toBe(input);
    expect(toSystem[0]).toBe("none");
  });

  test("放回之前又切出去 ⇒ 維持收起來，下次回來才放回", () => {
    const { app, doc, input, leave, comeBack, body } = makeStage();
    leave();
    comeBack();
    leave();
    settle();
    expect(doc.activeElement).toBe(body);
    expect(app._focusParked).toBe(true);
    comeBack();
    settle();
    expect(doc.activeElement).toBe(input);
  });

  test("放回之前按了實體鍵盤 ⇒ 立刻放回，那個字不會漏", () => {
    const { doc, input, leave, comeBack, on } = makeStage();
    leave();
    comeBack();
    on["w:keydown"]();
    expect(doc.activeElement).toBe(input);
  });

  test("放回之前使用者已經點進推文列 ⇒ 不搶", () => {
    const { doc, makeInput, leave, comeBack } = makeStage();
    leave();
    comeBack();
    const other = makeInput("TEXTAREA");
    other.focus();
    settle();
    expect(doc.activeElement).toBe(other);
  });

  test("只有視窗失去焦點又拿回（通知列拉下來）⇒ 焦點放回", () => {
    const { doc, input, steps } = makeStage();
    steps.blur();
    steps.focus();
    settle();
    expect(doc.activeElement).toBe(input);
  });

  test("沒有 blur、只有頁面看不見 ⇒ 一樣收起來、一樣放回", () => {
    const { doc, input, steps, body } = makeStage();
    steps.hide();
    expect(doc.activeElement).toBe(body);
    steps.show();
    settle();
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
    settle();
    expect(doc.activeElement).toBe(input);
  });

  test("回來時畫面上選著字 ⇒ 不搶焦點（會把選取清掉）", () => {
    const { app, st, steps, leave } = makeStage();
    leave();
    st.collapsed = false;
    steps.show();
    steps.focus();
    settle();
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
      settle();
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

describe("鍵盤自己出現（沒有人要它）", () => {
  test("REGRESSION：切出去馬上切回，網頁沒收到 blur ⇒ 鍵盤一出現就失焦、讓 WebView 回報「沒有輸入框」（它收到就會收鍵盤）、再放回 #t", () => {
    const { doc, input, inset, body, toSystem } = makeStage();
    inset(300);
    expect(doc.activeElement).toBe(body);
    twoFrames();
    expect(toSystem[0]).toBe("none");
    expect(doc.activeElement).toBe(input);
  });

  test("回來、焦點還沒放回時鍵盤就出現 ⇒ WebView 自己會收，先不動；放回後還開著才再收", () => {
    const { doc, input, leave, comeBack, inset, toSystem } = makeStage();
    leave();
    comeBack();
    const blur = vi.spyOn(input, "blur");
    inset(300);
    settle();
    expect(toSystem[0]).toBe("none");
    expect(doc.activeElement).toBe(input);
    expect(blur).not.toHaveBeenCalled();
    vi.advanceTimersByTime(RECHECK_MS);
    expect(blur).toHaveBeenCalledTimes(1);
    inset(0);
    twoFrames();
    vi.advanceTimersByTime(RECHECK_MS * 3);
    expect(doc.activeElement).toBe(input);
    expect(blur).toHaveBeenCalledTimes(1);
  });

  test("怎麼收都收不掉，或收了又冒出來 ⇒ 連續最多收 MAX_CLOSES 次就停，不會反覆開關", () => {
    const stuck = makeStage();
    const a = vi.spyOn(stuck.input, "blur");
    stuck.inset(300);
    for (let i = 0; i < 20; ++i) {
      vi.advanceTimersByTime(QUIET_MS / 2);
      stuck.inset(300 + (i % 2));
    }
    expect(a).toHaveBeenCalledTimes(MAX_CLOSES);
    expect(stuck.app._focusSettling).toBe(false);
    // 鍵盤還在 ⇒ 認了：不然它蓋住工具列，鍵盤鈕也要按兩下。
    expect(stuck.app.adoptSoftKeyboard).toHaveBeenCalledTimes(1);

    const again = makeStage();
    const b = vi.spyOn(again.input, "blur");
    for (let i = 0; i < 6; ++i) {
      again.inset(300);
      vi.advanceTimersByTime(300);
      again.inset(0);
      vi.advanceTimersByTime(300);
    }
    expect(b).toHaveBeenCalledTimes(MAX_CLOSES);
  });

  test("停手的時候焦點在別的輸入框 ⇒ 鍵盤是它的，不算鍵盤鈕開著", () => {
    const { app, makeInput, inset } = makeStage();
    inset(300);
    vi.advanceTimersByTime(RECHECK_MS);
    makeInput("TEXTAREA").focus();
    vi.advanceTimersByTime(RECHECK_MS * 3);
    expect(app.adoptSoftKeyboard).not.toHaveBeenCalled();
  });

  test("REGRESSION：在鍵盤高度變化的當下停手 ⇒ App 的狀態、讓位高度都算鍵盤開著", () => {
    const style = {};
    let ime = 0;
    vi.stubGlobal("document", {
      documentElement: { clientHeight: 800, style: { setProperty: (k, v) => (style[k] = v) } },
      activeElement: null,
      hasFocus: () => true,
    });
    vi.stubGlobal("window", {
      get visualViewport() {
        return { height: 800 - ime, offsetTop: 0, scale: 1 };
      },
    });
    const app = Object.assign(Object.create(App.prototype), {
      mobile: true,
      softKeyboard: false,
      _keyboardInset: 0,
      _keyboardSeen: false,
      _keyboardAway: false,
      _applyInputMode: vi.fn(),
      _emitMobileState: vi.fn(),
      _readSafeInsets: () => ({ top: 0, bottom: 0 }),
      view: {},
    });
    app._keyboardOnReturn = { onKeyboardInset: () => ime && app.adoptSoftKeyboard() };
    ime = 300;
    app._onVisualViewport();
    expect(app.softKeyboard).toBe(true);
    expect(style["--kb-inset"]).toBe("300px");
    // 使用者用系統的方式收掉 ⇒ 照平常歸零。
    ime = 0;
    app._onVisualViewport();
    expect(app.softKeyboard).toBe(false);
    expect(style["--kb-inset"]).toBe("0px");
  });

  test("REGRESSION：每隔幾秒切出切回一次，第三次以後也照樣收", () => {
    expect(QUIET_MS).toBeLessThanOrEqual(2000);
    const { input, inset } = makeStage();
    const blur = vi.spyOn(input, "blur");
    for (let i = 1; i <= 4; ++i) {
      inset(300);
      vi.advanceTimersByTime(100);
      inset(0);
      vi.advanceTimersByTime(QUIET_MS);
      expect(blur).toHaveBeenCalledTimes(i);
    }
  });

  test("有人要的鍵盤 ⇒ 不收", () => {
    const cases = {
      鍵盤鈕: ({ app }) => (app.softKeyboard = true),
      推文列: ({ makeInput }) => makeInput("TEXTAREA").focus(),
      組字中: ({ app }) => (app.view.isComposition = true),
      離開時就開著: ({ app }) => (app._keyboardAway = true),
      實體鍵盤剛按過鍵: ({ on }) => on["w:keydown"](),
      桌機: ({ app }) => (app.mobile = false),
    };
    for (const [name, arrange] of Object.entries(cases)) {
      const s = makeStage();
      arrange(s);
      const el = s.doc.activeElement;
      s.inset(300);
      vi.advanceTimersByTime(RECHECK_MS * 3);
      expect(s.doc.activeElement, name).toBe(el);
      expect(s.toSystem, name).toEqual([]);
    }
  });

  test("按鍵盤鈕收起、關掉推文列：鍵盤還在畫面上的那段時間不算「出現」", () => {
    const { app, input, inset } = makeStage();
    const blur = vi.spyOn(input, "blur");
    app.softKeyboard = true;
    inset(300);
    app.softKeyboard = false;
    inset(280);
    vi.advanceTimersByTime(HARD_KEY_MS);
    expect(blur).not.toHaveBeenCalled();
  });
});

// App 裡切出去：網頁收不到 blur、document.hasFocus() 一直是 true，只有 visibilitychange；
// 放不放得回去由真的 App.setInputAreaFocus 決定。
describe("App 切出去之後，背景裡發生的事", () => {
  const appStage = () => {
    const s = makeStage();
    vi.stubGlobal("document", s.doc);
    s.app.modalShown = false;
    s.app.setInputAreaFocus = App.prototype.setInputAreaFocus;
    // App.setModalOpen 關掉最後一個對話框之後的那一下。
    s.closeModal = () => {
      s.app.modalShown = false;
      s.app.setInputAreaFocus();
    };
    // 回來：先讓 WebView 報出「沒有輸入框」，等完才放回 #t。
    s.expectSettled = () => {
      s.steps.show();
      expect(s.doc.activeElement).toBe(s.body);
      settle();
      expect(s.toSystem[0]).toBe("none");
      expect(s.doc.activeElement).toBe(s.input);
      expect([s.app._focusParked, s.app._focusSettling]).toEqual([false, false]);
    };
    return s;
  };

  test("REGRESSION：重新連上 ⇒ 焦點不放回，回來才照步驟放回", () => {
    const s = appStage();
    s.steps.hide();
    s.app.setInputAreaFocus();
    expect(s.doc.activeElement).toBe(s.body);
    s.expectSettled();
  });

  test("REGRESSION：離開時焦點在對話框的按鈕上，對話框在背景裡自己關掉", () => {
    const s = appStage();
    s.app.modalShown = true;
    const button = s.makeInput("BUTTON", "submit");
    button.focus();
    s.steps.hide();
    button.blur();
    s.closeModal();
    expect(s.doc.activeElement).toBe(s.body);
    s.expectSettled();
  });

  test("對話框關掉時元件庫直接把焦點還給 #t（不經過 setInputAreaFocus）⇒ 回來那一刻先拿掉", () => {
    const s = appStage();
    s.app.modalShown = true;
    s.makeInput("BUTTON", "submit").focus();
    s.steps.hide();
    s.closeModal();
    s.input.focus();
    s.expectSettled();
  });

  test("對話框一直開著 ⇒ 回來不搶它的焦點，關掉之後打字照樣有反應", () => {
    const s = appStage();
    s.app.modalShown = true;
    s.makeInput("BUTTON", "submit").focus();
    s.steps.hide();
    s.steps.show();
    settle();
    expect(s.doc.activeElement).not.toBe(s.input);
    s.closeModal();
    expect(s.doc.activeElement).toBe(s.input);
  });

  test("對話框在剛回來、還在等的那一秒關掉 ⇒ 等完照樣放回", () => {
    const s = appStage();
    s.app.modalShown = true;
    s.makeInput("BUTTON", "submit").focus();
    s.steps.hide();
    s.steps.show();
    s.doc.activeElement = s.body;
    s.closeModal();
    expect(s.doc.activeElement).toBe(s.body);
    settle();
    expect(s.doc.activeElement).toBe(s.input);
  });

  test("推文列開著鍵盤離開，背景裡斷線、推文列收掉 ⇒ 回來焦點給 #t", () => {
    const s = appStage();
    const bar = s.makeInput("TEXTAREA");
    bar.focus();
    s.app._keyboardInset = 300;
    s.steps.hide();
    s.app._keyboardInset = 0;
    bar.blur();
    s.app.setInputAreaFocus();
    expect(s.doc.activeElement).toBe(s.body);
    s.expectSettled();
    vi.advanceTimersByTime(SETTLE_MS);
    expect(s.app._keyboardAway).toBe(false);
  });

  test("組字中離開 ⇒ 回來不動它；輸入框在背景裡不見了才放回 #t", () => {
    const a = appStage();
    a.app.view.isComposition = true;
    a.steps.hide();
    const blur = vi.spyOn(a.input, "blur");
    a.steps.show();
    settle();
    expect(blur).not.toHaveBeenCalled();
    expect(a.doc.activeElement).toBe(a.input);

    const b = appStage();
    b.app.view.isComposition = true;
    const bar = b.makeInput("TEXTAREA");
    bar.focus();
    b.steps.hide();
    bar.blur();
    b.expectSettled();
  });

  test("還在背景就開好站（沒收過「離開」）⇒ 第一次看得見時放回", () => {
    const s = appStage();
    s.input.blur();
    s.doc.hidden = true;
    s.app.setInputAreaFocus();
    expect(s.doc.activeElement).toBe(s.body);
    s.expectSettled();
  });

  test("桌機不受影響：分頁在背景照樣放回", () => {
    const s = appStage();
    s.app.mobile = false;
    s.input.blur();
    s.steps.hide();
    s.app.setInputAreaFocus();
    expect(s.doc.activeElement).toBe(s.input);
    s.steps.show();
    expect(s.app._focusSettling).toBe(false);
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
