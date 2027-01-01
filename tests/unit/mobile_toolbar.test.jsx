// @unit-env browser
// real-input: tests/e2e/offline/mobile_toolbar.offline.spec.js
//   （touchscreen.tap；本檔手捏事件只測分支邏輯，見 tests/unit/e2e_real_input.test.js）
// 手機底部工具列（src/components/MobileToolbar）。鎖：
//  1. 按鈕依畫面顯示（推＝文章裡；搜尋＝列表）——資料來自 App.onScreenContextChange；
//  2. 送鍵走 view.sendKeyAsUser（鍵盤同一條分派），不是裸送 byte；
//  3. mousedown 被 preventDefault（不搶 #t 焦點）、滑鼠事件不外洩到 window；
//  4. 工具列高度 ＝ MOBILE_TOOLBAR_PX（終端機可用高度扣的就是它）。
import { render, fireEvent, act, cleanup } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { MobileToolbar, HAPTIC_MS } from "../../src/components/MobileToolbar";
import { App } from "../../src/js/pttchrome";
import { SHEET_DISMISS_DRAG_PX } from "../../src/components/MobileSheet";
import { MOBILE_TOOLBAR_PX } from "../../src/js/mobile_layout";
import { setupI18n, i18n } from "../../src/js/i18n";
import { zh_TW } from "../../src/js/zh_TW_messages";
import { en_US } from "../../src/js/en_US_messages";
import { readValuesWithDefault, writeValues } from "../../src/js/pref_storage";
import { promptChoicesFromBuf, promptPanelFromBuf } from "../../src/js/prompt_choices";
import toolbarCss from "../../src/components/MobileToolbar/MobileToolbar.css?raw";
import { setNetworkMetered } from "../../src/js/image_load_gate";

beforeAll(() => {
  setupI18n();
});

function makeCore({ mobile = true, context } = {}) {
  const listeners = new Set();
  const ctxListeners = new Set();
  let ctx = context || { push: false, search: [] };
  const core = {
    mobile,
    softKeyboard: false,
    mobileSelectMode: false,
    mobileCtrlArmed: false,
    view: { sendKeyAsUser: vi.fn() },
    startLogout: vi.fn(() => true),
    setMobileKeysPanelInset: vi.fn(),
    setMobileSelectMode: vi.fn((on) => {
      core.mobileSelectMode = !!on;
      return core.mobileSelectMode;
    }),
    setMobileCtrlArmed: vi.fn((on) => {
      core.mobileCtrlArmed = !!on;
      return core.mobileCtrlArmed;
    }),
    toggleSoftKeyboard: vi.fn(() => {
      core.softKeyboard = !core.softKeyboard;
      return core.softKeyboard;
    }),
    onMobileChange: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    onScreenContextChange: (fn) => {
      ctxListeners.add(fn);
      fn(ctx);
      return () => ctxListeners.delete(fn);
    },
    emit: (m, kb = false, sel = false, c = false) => {
      core.mobile = m;
      listeners.forEach((fn) => fn(m, kb, sel, c));
    },
    setContext: (next) => {
      ctx = next;
      ctxListeners.forEach((fn) => fn(next));
    },
  };
  return core;
}

const byKey = (k) => document.querySelector(`[data-key="${k}"]`);
// 面板的內容可能晚一拍才掛上／卸下。上限 5s：整批 unit 並行時會超過 vi.waitFor 預設的 1s（只是等久一點，斷言不變）。
const SHEET_WAIT = { timeout: 5000 };
const openMore = async () => {
  fireEvent.click(byKey("__more"));
  await vi.waitFor(() => expect(byKey("__select")).not.toBeNull(), SHEET_WAIT);
};
const sheetClosed = () =>
  vi.waitFor(() => expect(byKey("__select")).toBeNull(), SHEET_WAIT);
// 「更多」是 Mantine Drawer（components/MobileSheet）⇒ 要 MantineProvider。env="test"＝不跑進出場動畫：
// 這支開關面板一百多次，每次等動畫 0.2～0.4 秒；動畫本身由手機的 e2e 看。
const renderBar = (core, props = {}) =>
  render(
    <MantineProvider env="test">
      <MobileToolbar pttchrome={core} {...props} />
    </MantineProvider>,
  );

describe("顯示", () => {
  test("非手機不渲染；mobile 變化時跟著出現／消失", () => {
    const core = makeCore({ mobile: false });
    renderBar(core);
    expect(document.getElementById("mobileToolbar")).toBeNull();
    act(() => core.emit(true));
    expect(document.getElementById("mobileToolbar")).not.toBeNull();
    act(() => core.emit(false));
    expect(document.getElementById("mobileToolbar")).toBeNull();
  });

  test("modal 開著時隱藏", () => {
    renderBar(makeCore(), { hidden: true });
    expect(document.getElementById("mobileToolbar")).toBeNull();
  });

  test("按鍵、更多常駐；推只在文章、搜尋只在列表", () => {
    const core = makeCore();
    renderBar(core);
    expect(byKey("__keys")).not.toBeNull();
    expect(byKey("__more")).not.toBeNull();
    expect(byKey("X")).toBeNull();
    expect(byKey("__search")).toBeNull();
    act(() => core.setContext({ push: true, search: [] }));
    expect(byKey("X")).not.toBeNull();
    expect(byKey("__search")).toBeNull();
    act(() => core.setContext({ push: false, search: ["title", "author", "push", "board"] }));
    expect(byKey("X")).toBeNull();
    expect(byKey("__search")).not.toBeNull();
  });

  test("工具列高度與 MOBILE_TOOLBAR_PX 一致（終端機可用高度扣的就是它）", () => {
    const m = /\.mobileToolbarBar\s*\{[^}]*?\bheight:\s*(\d+)px/.exec(toolbarCss);
    expect(m && Number(m[1])).toBe(MOBILE_TOOLBAR_PX);
  });
});

describe("推／搜尋", () => {
  test("推送 X（走 sendKeyAsUser，跟實體鍵盤同一條分派 ⇒ 預設開長推文）", () => {
    const core = makeCore({ context: { push: true, search: [] } });
    renderBar(core);
    fireEvent.click(byKey("X"));
    expect(core.view.sendKeyAsUser).toHaveBeenCalledWith("X");
  });

  test("推文列收進底部導覽（收合模式）⇒ 推＝展開推文列，不送 X；收合關掉或列不可用 ⇒ 照送 X", () => {
    const core = makeCore({ context: { push: true, search: [] } });
    core.commentBar = { state: { available: true, folded: true }, expand: vi.fn(() => true) };
    renderBar(core);
    fireEvent.click(byKey("X"));
    expect(core.commentBar.expand).toHaveBeenCalledTimes(1);
    expect(core.view.sendKeyAsUser).not.toHaveBeenCalled();
    core.commentBar.state = { available: true, folded: false };
    fireEvent.click(byKey("X"));
    expect(core.view.sendKeyAsUser).toHaveBeenLastCalledWith("X");
    core.commentBar.state = { available: false, folded: true };
    fireEvent.click(byKey("X"));
    expect(core.commentBar.expand).toHaveBeenCalledTimes(1);
    expect(core.view.sendKeyAsUser).toHaveBeenCalledTimes(2);
  });

  // REGRESSION（P90 W4）：列表上的類型選單已經換成推文列，工具列「推」照送 X 會落到 PTT 的選單上。
  test("列表推文列開著 ⇒ 推＝聚焦推文列，不送 X；列沒開 ⇒ 照送 X", () => {
    const core = makeCore({ context: { push: true, search: [] } });
    core.commentBar = { state: { available: true, folded: false, mode: "list" }, expand: vi.fn(), focusList: vi.fn(() => true) };
    renderBar(core);
    fireEvent.click(byKey("X"));
    expect(core.commentBar.focusList).toHaveBeenCalledTimes(1);
    expect(core.view.sendKeyAsUser).not.toHaveBeenCalled();
    core.commentBar.focusList.mockReturnValue(false);
    fireEvent.click(byKey("X"));
    expect(core.view.sendKeyAsUser).toHaveBeenCalledWith("X");
  });

  // 使用者定案：不要子選單，直接開彈窗（種類在彈窗上方切）。
  test("搜尋直接開彈窗：文章列表預設標題，不出現子選單", () => {
    const core = makeCore({ context: { push: false, search: ["title", "author", "push", "board"] } });
    const onOpenSearch = vi.fn();
    renderBar(core, { onOpenSearch });
    fireEvent.click(byKey("__search"));
    expect(onOpenSearch).toHaveBeenCalledWith("title");
    expect(document.querySelector('[data-panel="search"]')).toBeNull();
    expect(document.querySelector('[data-key^="__search_"]')).toBeNull();
  });

  test("看板列表／主功能表：預設看板", () => {
    const core = makeCore({ context: { push: false, search: ["board"] } });
    const onOpenSearch = vi.fn();
    renderBar(core, { onOpenSearch });
    fireEvent.click(byKey("__search"));
    expect(onOpenSearch).toHaveBeenCalledWith("board");
  });

  test("按搜尋會收掉開著的按鍵面板", () => {
    const core = makeCore({ context: { push: false, search: ["title"] } });
    renderBar(core, { onOpenSearch: vi.fn() });
    fireEvent.click(byKey("__keys"));
    expect(byKey("PageDown")).not.toBeNull();
    fireEvent.click(byKey("__search"));
    expect(byKey("PageDown")).toBeNull();
  });
});

describe("依畫面的動作（文章／信件／文章列表）", () => {
  const ARTICLE = { push: true, reply: true, mail: false, share: true, threadNav: true, post: false, search: [] };

  test("文章：推／回文（分享在「更多」裡），回文送 y（pager_common_cmds）", () => {
    const core = makeCore({ context: ARTICLE });
    renderBar(core);
    expect(["X", "__reply", "__keys", "__more"].every((k) => byKey(k))).toBe(true);
    expect(byKey("__share")).toBeNull();
    expect(byKey("__post")).toBeNull();
    expect(byKey("__reply").textContent).toBe(i18n("mobileToolbar_reply"));
    fireEvent.click(byKey("__reply"));
    expect(core.view.sendKeyAsUser).toHaveBeenLastCalledWith("y");
  });

  // P57：編輯器第 2 格「存檔」送 ^X（Alt remap）。按下去那一刻再看本幀：使用者自己按出了 ^S 搜尋
  // 之類的 prompt（工具列的 context 還沒更新）⇒ 不送，免得 ^X 打進 prompt。
  test("編輯器：存檔送 ^X；按下時 prompt 開著就不送", () => {
    const core = makeCore({ context: { editor: true, editorSave: true, search: [] } });
    let typing = true;
    core.buf = { isEditorTypingNow: () => typing };
    renderBar(core);
    expect(byKey("__editorSave").textContent).toBe(i18n("mobileToolbar_editorSave"));
    fireEvent.click(byKey("__editorSave"));
    expect(core.view.sendKeyAsUser).toHaveBeenLastCalledWith("x", { altKey: true });
    typing = false;
    fireEvent.click(byKey("__editorSave"));
    expect(core.view.sendKeyAsUser).toHaveBeenCalledTimes(1);
  });

  // P59：信件列表第 2 格「寫信」送 Alt+P（^P）。按下去那一刻再看本幀（screenOf 的 mailList／
  // promptPending）：已經不是信件列表、或列表上開著 prompt（工具列 context 還沒更新）⇒ 不送，
  // 免得 ^P 打進別的畫面或 prompt。
  test("信件列表：寫信送 Alt+P；按下時不是信件列表或 prompt 開著就不送", () => {
    const core = makeCore({ context: { mailList: true, search: [] } });
    let mailList = true;
    let prompt = false;
    core.buf = { isMailListScreen: () => mailList, isPromptPending: () => prompt };
    renderBar(core);
    expect(byKey("__mailCompose").textContent).toBe(i18n("mobileToolbar_mailCompose"));
    fireEvent.click(byKey("__mailCompose"));
    expect(core.view.sendKeyAsUser).toHaveBeenLastCalledWith("p", { altKey: true });
    prompt = true;
    fireEvent.click(byKey("__mailCompose"));
    mailList = false;
    prompt = false;
    fireEvent.click(byKey("__mailCompose"));
    expect(core.view.sendKeyAsUser).toHaveBeenCalledTimes(1);
  });

  test("信件列表的寫信先開「寫文章」頁，開得了就不送 ^P；功能關掉（回 false）照舊送", () => {
    const core = makeCore({ context: { mailList: true, search: [] } });
    core.buf = { isMailListScreen: () => true, isPromptPending: () => false };
    let on = true;
    core.composePage = { openNewMail: vi.fn(() => on) };
    renderBar(core);
    fireEvent.click(byKey("__mailCompose"));
    expect(core.composePage.openNewMail).toHaveBeenCalledWith("");
    expect(core.view.sendKeyAsUser).not.toHaveBeenCalled();
    on = false;
    fireEvent.click(byKey("__mailCompose"));
    expect(core.view.sendKeyAsUser).toHaveBeenLastCalledWith("p", { altKey: true });
  });

  test("信件 pager：只有回信（label 換成回信），沒有推／分享", () => {
    renderBar(makeCore({ context: { ...ARTICLE, push: false, share: false, threadNav: false, mail: true } }));
    expect(byKey("__reply").textContent).toBe(i18n("mobileToolbar_replyMail"));
    expect(byKey("X")).toBeNull();
    expect(byKey("__share")).toBeNull();
  });

  test("回信：先問「寫文章」頁接不接，不接（認不出、功能關掉）才送 y；看板文章的回文不問", () => {
    const openMailReply = vi.fn(() => true);
    const press = (context) => {
      const core = makeCore({ context: { ...ARTICLE, ...context } });
      core.composePage = { openMailReply };
      const { unmount } = renderBar(core);
      fireEvent.click(byKey("__reply"));
      unmount();
      return core.view.sendKeyAsUser.mock.calls.length;
    };
    expect(press({ mail: true })).toBe(0);
    openMailReply.mockReturnValue(false);
    expect(press({ mail: true })).toBe(1);
    openMailReply.mockClear();
    expect(press({ mail: false })).toBe(1);
    expect(openMailReply).not.toHaveBeenCalled();
  });

  // 「分享」：articleCopyLinkRow 開著（預設）⇒ 開子頁（系統分享＋三種複製本篇連結，各帶預覽）；
  // 關著 ⇒ 直接叫系統分享。三列複製原本攤在「更多」主頁，佔掉約 200px。
  const shareShown = () =>
    vi.waitFor(() => expect(document.querySelector('[data-panel="share"]')).not.toBeNull(), SHEET_WAIT);
  const openShare = async () => {
    await openMore();
    fireEvent.click(byKey("__share"));
    await shareShown();
  };

  test("分享子頁：「分享到其他 App」同步呼叫 deepLinkController.shareCurrentPostLink（帶 App Bar 標題）", async () => {
    const core = makeCore({
      context: { ...ARTICLE, appBar: { kind: "article", title: "[問卦] 測試", subtitle: "", newMail: false } },
    });
    core.deepLinkController = { shareCurrentPostLink: vi.fn(() => true) };
    renderBar(core);
    expect(byKey("__share")).toBeNull();
    await openShare();
    expect(core.deepLinkController.shareCurrentPostLink).not.toHaveBeenCalled();
    // 「更多」主頁不再有複製本篇連結那一塊（收進子頁）。
    expect(document.querySelector('[data-panel="more"] [data-copy-link-row]')).toBeNull();
    fireEvent.click(byKey("__shareSystem"));
    expect(core.deepLinkController.shareCurrentPostLink).toHaveBeenCalledWith("[問卦] 測試");
    await vi.waitFor(() => expect(document.querySelector('[data-panel="share"]')).toBeNull());
  });

  test("分享子頁：「‹ 分享」回到「更多」", async () => {
    renderBar(makeCore({ context: ARTICLE }));
    await openShare();
    fireEvent.click(document.querySelector("[data-share-back]"));
    await vi.waitFor(() => expect(byKey("__select")).not.toBeNull());
    await vi.waitFor(() => expect(document.querySelector('[data-panel="share"]')).toBeNull());
  });

  test("articleCopyLinkRow 關掉 ⇒ 沒有子頁，「分享」直接叫系統分享並收起", async () => {
    writeValues({ ...readValuesWithDefault(), articleCopyLinkRow: false });
    try {
      const core = makeCore({ context: ARTICLE });
      core.deepLinkController = { shareCurrentPostLink: vi.fn(() => true) };
      renderBar(core);
      await openMore();
      fireEvent.click(byKey("__share"));
      expect(core.deepLinkController.shareCurrentPostLink).toHaveBeenCalledTimes(1);
      await sheetClosed();
      expect(document.querySelector('[data-panel="share"]')).toBeNull();
      expect(document.querySelector("[data-copy-link-row]")).toBeNull();
    } finally {
      window.localStorage.clear();
    }
  });

  test("更多：不是文章（share false）就沒有分享", async () => {
    renderBar(makeCore({ context: { ...ARTICLE, share: false } }));
    await openMore();
    expect(byKey("__share")).toBeNull();
  });

  // P93：子頁裡一塊「複製本篇連結」三顆，各自帶 format 呼叫 copyCurrentPostLink。
  test("分享子頁：「複製本篇連結」三顆，點哪顆就用哪種格式複製", async () => {
    const core = makeCore({ context: ARTICLE });
    core.deepLinkController = { copyCurrentPostLink: vi.fn(() => true) };
    renderBar(core);
    await openShare();
    const row = document.querySelector("[data-copy-link-row]");
    expect(row).not.toBeNull();
    const chips = [...row.querySelectorAll("[data-copy-link]")];
    expect(chips.map((b) => b.textContent)).toEqual([
      i18n("cmenu_chipPttUrl"),
      i18n("cmenu_chipAid"),
      i18n("cmenu_chipShareLink"),
    ]);
    fireEvent.click(chips[1]);
    expect(core.deepLinkController.copyCurrentPostLink).toHaveBeenCalledWith("aid");
    await vi.waitFor(() => expect(document.querySelector('[data-panel="share"]')).toBeNull());
    expect(core.view.sendKeyAsUser).not.toHaveBeenCalled();
  });

  // P95：手機沒有 hover ⇒ 三種各自帶一行預覽（開「更多」當下從畫面上的文章網址列算，零送鍵），
  // 網址中段省略、保住尾巴的檔名。
  test("分享子頁：「複製本篇連結」三種各自看得到預覽，長網址中段省略", async () => {
    const core = makeCore({ context: ARTICLE });
    core.deepLinkController = { copyCurrentPostLink: vi.fn(() => true) };
    core.aidNavigation = { findLocalPostAid: vi.fn(() => ({ board: "LongBoardName", aid: "1abcDEFG" })) };
    renderBar(core);
    await openShare();
    const items = [...document.querySelectorAll("[data-copy-link-row] [data-copy-link]")];
    const previews = items.map((b) => b.querySelector(".mobileSheetItemPreview")?.textContent ?? null);
    expect(previews[0]).toMatch(/^https:\/\/www\.pt.*…\d+\.A\.[0-9A-F]{3}\.html$/);
    expect(previews[0].length).toBeLessThanOrEqual(36);
    expect(previews[1]).toBe("#1abcDEFG (LongBoardName)");
    // 分享連結（本站網址＋同一個檔名）。
    expect(previews[2]).toMatch(/^https?:\/\/.*…\d+\.A\.[0-9A-F]{3}\.html$/);
    expect(core.view.sendKeyAsUser).not.toHaveBeenCalled();
  });

  test("分享子頁：讀不到本篇代碼 ⇒ 三列只有名稱，照樣點得到", async () => {
    const core = makeCore({ context: ARTICLE });
    core.deepLinkController = { copyCurrentPostLink: vi.fn(() => true) };
    core.aidNavigation = { findLocalPostAid: vi.fn(() => null) };
    renderBar(core);
    await openShare();
    const items = [...document.querySelectorAll("[data-copy-link-row] [data-copy-link]")];
    expect(items).toHaveLength(3);
    expect(document.querySelector("[data-copy-link-row] .mobileSheetItemPreview")).toBeNull();
    fireEvent.click(items[0]);
    expect(core.deepLinkController.copyCurrentPostLink).toHaveBeenCalledWith("ptt");
  });

  test("重整：永遠在，context.refresh 為假時反灰；按下走 screenRefresh.refresh('toolbar')", () => {
    const core = makeCore({ context: { ...ARTICLE, refresh: false } });
    core.screenRefresh = { refresh: vi.fn(() => true) };
    renderBar(core);
    expect(byKey("__refresh").disabled).toBe(true);
    fireEvent.click(byKey("__refresh"));
    expect(core.screenRefresh.refresh).not.toHaveBeenCalled();
    act(() => core.setContext({ ...ARTICLE, refresh: true }));
    expect(byKey("__refresh").disabled).toBe(false);
    fireEvent.click(byKey("__refresh"));
    expect(core.screenRefresh.refresh).toHaveBeenCalledWith("toolbar");
    expect(core.view.sendKeyAsUser).not.toHaveBeenCalled();
  });

  test("到底：永遠在，context.end 為假時反灰；送 End（走 sendKeyAsUser）", () => {
    const core = makeCore({ context: { ...ARTICLE, end: false } });
    renderBar(core);
    expect(byKey("__end").disabled).toBe(true);
    act(() => core.setContext({ ...ARTICLE, end: true }));
    fireEvent.click(byKey("__end"));
    expect(core.view.sendKeyAsUser).toHaveBeenLastCalledWith("End");
  });

  // 「到底」已在底部時換成「到頂」（toolbar_end_to_top.js）。真的捲動容器（真版面、真 scroll 事件）。
  describe("到底 ⇄ 到頂", () => {
    let scroller;
    beforeEach(() => {
      scroller = document.createElement("div");
      scroller.style.cssText = "height:100px;overflow-y:auto";
      const inner = document.createElement("div");
      inner.style.height = "1000px";
      scroller.appendChild(inner);
      document.body.appendChild(scroller);
    });
    afterEach(() => {
      scroller.remove();
      window.localStorage.clear();
    });
    const mode = () => byKey("__end").getAttribute("data-mode");
    // 寫 scrollTop 由瀏覽器自己發 scroll 事件（不手捏）。
    const toBottom = () => {
      scroller.scrollTop = scroller.scrollHeight;
    };

    test("文章讀到文末＋捲到底 ⇒ 到頂；點了捲回頂端、不送鍵；往上捲離開底部 ⇒ 變回到底", async () => {
      const core = makeCore({ context: { ...ARTICLE, end: true, endReached: "main" } });
      core.view.mainDisplay = scroller;
      renderBar(core);
      expect(mode()).toBe("end");
      toBottom();
      await vi.waitFor(() => expect(mode()).toBe("top"));
      expect(byKey("__end").textContent).toBe(i18n("mobileToolbar_top"));
      expect(byKey("__end").disabled).toBe(false);
      fireEvent.click(byKey("__end"));
      await vi.waitFor(() => expect(scroller.scrollTop).toBe(0));
      expect(core.view.sendKeyAsUser).not.toHaveBeenCalled();
      await vi.waitFor(() => expect(mode()).toBe("end"));
      expect(byKey("__end").textContent).toBe(i18n("mobileToolbar_end"));
    });

    test("內容沒到尾（endReached null）：捲到底也維持到底、送 End", async () => {
      const core = makeCore({ context: { ...ARTICLE, end: true, endReached: null } });
      core.view.mainDisplay = scroller;
      renderBar(core);
      toBottom();
      // 給量測的 rAF 跑完。
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      expect(mode()).toBe("end");
      fireEvent.click(byKey("__end"));
      expect(core.view.sendKeyAsUser).toHaveBeenLastCalledWith("End");
    });

    test("context 換成到尾（已經停在底部、沒有再捲）⇒ 也會換成到頂", async () => {
      const core = makeCore({ context: { ...ARTICLE, end: true, endReached: null } });
      core.view.mainDisplay = scroller;
      renderBar(core);
      toBottom();
      act(() => core.setContext({ ...ARTICLE, end: true, endReached: "main" }));
      await vi.waitFor(() => expect(mode()).toBe("top"));
    });

    // 停在底部後，文末的行內預覽第一次載入把內容撐高：scrollTop 不變、不發 scroll 事件，
    // 只有 inline_preview_slot 的 bubbling previewresize ⇒ 必須重量，離底部已經有距離就變回「到底」。
    test("到頂之後文末預覽長高（沒有捲動）⇒ 重量、變回到底", async () => {
      const core = makeCore({ context: { ...ARTICLE, end: true, endReached: "main" } });
      core.view.mainDisplay = scroller;
      renderBar(core);
      toBottom();
      await vi.waitFor(() => expect(mode()).toBe("top"));
      const top = scroller.scrollTop;
      const slot = document.createElement("div");
      slot.style.height = "300px";
      scroller.appendChild(slot);
      // 同 inline_preview_slot.js#onResize：只發事件、不捲動。
      slot.dispatchEvent(new CustomEvent("previewresize", { bubbles: true }));
      expect(scroller.scrollTop).toBe(top);
      await vi.waitFor(() => expect(mode()).toBe("end"));
    });

    test("pref mobileToolbarEndToTop 關掉 ⇒ 維持到底", async () => {
      writeValues({ ...readValuesWithDefault(), mobileToolbarEndToTop: false });
      const core = makeCore({ context: { ...ARTICLE, end: true, endReached: "main" } });
      core.view.mainDisplay = scroller;
      renderBar(core);
      toBottom();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      expect(mode()).toBe("end");
    });
  });

  test("格位固定：重整／到底／按鍵／更多在文章、列表、主功能表都在同一格", () => {
    const core = makeCore({ context: ARTICLE });
    renderBar(core);
    const slotOf = (k) => [...document.querySelector(".mobileToolbarBar").children].indexOf(byKey(k));
    const positions = () => ["__refresh", "__end", "__keys", "__more"].map(slotOf);
    const inArticle = positions();
    expect(inArticle).toEqual([2, 3, 4, 5]);
    act(() => core.setContext({ push: false, search: ["title"], post: true, refresh: true, end: true }));
    expect(positions()).toEqual(inArticle);
    expect(slotOf("__search")).toBe(0);
    expect(slotOf("__post")).toBe(1);
    act(() => core.setContext({ push: false, search: ["board"] }));
    expect(positions()).toEqual(inArticle);
    expect(slotOf("__search")).toBe(0);
    // 沒有第 2 格動作 ⇒ 佔位（寬度照算），不是把後面的按鈕往前擠。
    expect(document.querySelector('[data-slot-empty="1"]')).not.toBeNull();
    expect(document.querySelector(".mobileToolbarBar").children.length).toBe(6);
  });

  test("冷卻：反灰＋按鈕上倒數，歸零後恢復（F5／下拉觸發的冷卻也會通知）", () => {
    vi.useFakeTimers();
    try {
      let left = 0;
      const listeners = new Set();
      const core = makeCore({ context: { ...ARTICLE, refresh: true } });
      core.screenRefresh = {
        refresh: vi.fn(() => true),
        cooldownLeftMs: () => left,
        onCooldown: (fn) => {
          listeners.add(fn);
          return () => listeners.delete(fn);
        },
      };
      renderBar(core);
      expect(byKey("__refresh").disabled).toBe(false);
      expect(byKey("__refresh").textContent).toBe(i18n("mobileToolbar_refresh"));
      left = 4200;
      act(() => listeners.forEach((fn) => fn(left)));
      expect(byKey("__refresh").disabled).toBe(true);
      expect(byKey("__refresh").textContent).toBe("5" + i18n("mobileToolbar_secUnit"));
      left = 1500;
      act(() => vi.advanceTimersByTime(300));
      expect(byKey("__refresh").textContent).toBe("2" + i18n("mobileToolbar_secUnit"));
      left = 0;
      act(() => vi.advanceTimersByTime(300));
      expect(byKey("__refresh").disabled).toBe(false);
      expect(byKey("__refresh").textContent).toBe(i18n("mobileToolbar_refresh"));
    } finally {
      vi.useRealTimers();
    }
  });

  test("文章列表：發文送 Ctrl+P（Alt remap，繞過瀏覽器的列印）", () => {
    const core = makeCore({ context: { push: false, search: ["title"], post: true } });
    renderBar(core);
    fireEvent.click(byKey("__post"));
    expect(core.view.sendKeyAsUser).toHaveBeenLastCalledWith("p", { altKey: true });
  });

  test("更多：文章導覽只在文章出現，送 [ ] = b f 並收起 sheet", async () => {
    const core = makeCore({ context: ARTICLE });
    renderBar(core);
    for (const k of ["[", "]", "=", "b", "f"]) {
      await openMore();
      fireEvent.click(byKey(k));
      await sheetClosed();
    }
    expect(core.view.sendKeyAsUser.mock.calls.map((c) => c[0])).toEqual(["[", "]", "=", "b", "f"]);
    act(() => core.setContext({ push: false, search: [] }));
    await openMore();
    expect(byKey("__threadNav")).toBeNull();
  });

  test("P104 更多：讀信時清單第一列是上一封／下一封，送 b／f 並收起 sheet；文章不出現", async () => {
    const core = makeCore({ context: { push: false, reply: true, mail: true, mailNav: true, search: [] } });
    renderBar(core);
    await openMore();
    const nav = byKey("__mailNav");
    expect(nav).not.toBeNull();
    expect(byKey("__threadNav")).toBeNull();
    // 清單最上面（最前面的一項）。
    const listItems = [...nav.parentElement.children].filter((el) => el.getAttribute("data-key"));
    expect(listItems[0]).toBe(nav);
    expect([...nav.querySelectorAll("button")].map((b) => b.getAttribute("data-key"))).toEqual(["b", "f"]);
    expect(nav.querySelector(".mobileToolbarNavLabel").textContent).toBe(i18n("mobileToolbar_navGroupMail"));
    expect(byKey("b").getAttribute("aria-label")).toBe(i18n("mobileToolbar_mailPrev"));
    fireEvent.click(byKey("f"));
    await sheetClosed();
    await openMore();
    fireEvent.click(byKey("b"));
    await sheetClosed();
    expect(core.view.sendKeyAsUser.mock.calls.map((c) => c[0])).toEqual(["f", "b"]);
    act(() => core.setContext(ARTICLE));
    await openMore();
    expect(byKey("__mailNav")).toBeNull();
  });

  test("更多：開放評分的文章有「評分」；別的文章沒有", async () => {
    renderBar(makeCore({ context: { ...ARTICLE, rate: true } }));
    await openMore();
    expect(byKey("__rate").getAttribute("aria-label")).toBe(i18n("mobileToolbar_rate"));
    fireEvent.click(byKey("__rate"));
    await sheetClosed();
  });
  test("更多：沒開放評分 ⇒ 沒有「評分」", async () => {
    renderBar(makeCore({ context: ARTICLE }));
    await openMore();
    expect(byKey("__rate")).toBeNull();
  });

  // P56：「前一篇」「下一篇」不再被拆到兩列；同一組的前／下在同一列，箭頭標方向。
  test("更多：文章導覽兩列成對——同主題（首篇｜前篇｜下篇）、看板（前一篇｜下一篇）", async () => {
    renderBar(makeCore({ context: ARTICLE }));
    await openMore();
    const rows = [...byKey("__threadNav").querySelectorAll(".mobileToolbarNavRow")];
    expect(rows).toHaveLength(2);
    const keysOf = (r) => [...r.querySelectorAll("button")].map((b) => b.getAttribute("data-key"));
    expect(keysOf(rows[0])).toEqual(["=", "[", "]"]);
    expect(keysOf(rows[1])).toEqual(["b", "f"]);
    expect(rows[0].querySelector(".mobileToolbarNavLabel").textContent).toBe(i18n("mobileToolbar_navGroupThread"));
    expect(rows[1].querySelector(".mobileToolbarNavLabel").textContent).toBe(i18n("mobileToolbar_navGroupBoard"));
    // 每顆都有方向圖示；完整名稱留在 aria-label。
    for (const b of byKey("__threadNav").querySelectorAll("button")) expect(b.querySelector("svg")).not.toBeNull();
    expect(byKey("[").getAttribute("aria-label")).toBe(i18n("mobileToolbar_threadPrev"));
    expect(byKey("f").getAttribute("aria-label")).toBe(i18n("mobileToolbar_articleNext"));
    // 「下」的箭頭在字後面、「前」在字前面。
    expect(byKey("]").lastElementChild.tagName.toLowerCase()).toBe("svg");
    expect(byKey("b").firstElementChild.tagName.toLowerCase()).toBe("svg");
  });

  test("按下有觸覺回饋（navigator.vibrate 短震）", () => {
    const vibrate = vi.fn(() => true);
    const orig = Object.getOwnPropertyDescriptor(Navigator.prototype, "vibrate");
    Object.defineProperty(navigator, "vibrate", { configurable: true, value: vibrate });
    try {
      renderBar(makeCore({ context: ARTICLE }));
      fireEvent.click(byKey("__reply"));
      expect(vibrate).toHaveBeenCalledWith(HAPTIC_MS);
    } finally {
      delete navigator.vibrate;
      if (orig) Object.defineProperty(Navigator.prototype, "vibrate", orig);
    }
  });

  test("每個按鈕都有 icon＋文字 label", () => {
    renderBar(makeCore({ context: ARTICLE }));
    for (const btn of document.querySelectorAll(".mobileToolbarBtn")) {
      expect(btn.querySelector("svg")).not.toBeNull();
      expect(btn.querySelector(".mobileToolbarLabel").textContent.length).toBeGreaterThan(0);
    }
  });
});

describe("按鍵面板", () => {
  test("預設收起，按「按鍵」展開，按鍵走 sendKeyAsUser", () => {
    const core = makeCore();
    renderBar(core);
    expect(byKey("PageDown")).toBeNull();
    fireEvent.click(byKey("__keys"));
    for (const k of ["PageDown", "ArrowLeft", "Escape", "Tab", "Delete"]) fireEvent.click(byKey(k));
    expect(core.view.sendKeyAsUser.mock.calls.map((c) => c[0])).toEqual([
      "PageDown",
      "ArrowLeft",
      "Escape",
      "Tab",
      "Delete",
    ]);
    fireEvent.click(byKey("__keys"));
    expect(byKey("PageDown")).toBeNull();
  });

  test("展開時把面板高度回報給 App（終端機排在面板上方），收起回 0", () => {
    const core = makeCore();
    renderBar(core);
    fireEvent.click(byKey("__keys"));
    const last = () => core.setMobileKeysPanelInset.mock.calls.at(-1)[0];
    expect(last()).toBeGreaterThan(0);
    fireEvent.click(byKey("__keys"));
    expect(last()).toBe(0);
  });

  test("鍵盤鈕呼叫 toggleSoftKeyboard；App 自己歸零時亮燈跟著熄", () => {
    const core = makeCore();
    renderBar(core);
    fireEvent.click(byKey("__keys"));
    fireEvent.click(byKey("__keyboard"));
    expect(core.toggleSoftKeyboard).toHaveBeenCalledTimes(1);
    expect(byKey("__keyboard").getAttribute("aria-pressed")).toBe("true");
    act(() => core.emit(true, false));
    expect(byKey("__keyboard").getAttribute("aria-pressed")).toBe("false");
  });

  test("鍵盤鈕顯示文字（中文「鍵盤」／英文「Kbd」），不是小到認不出的 ⌨ 符號；aria-label 照舊", () => {
    const core = makeCore();
    renderBar(core);
    fireEvent.click(byKey("__keys"));
    const btn = byKey("__keyboard");
    expect(btn.textContent).toBe(i18n("mobileKeypad_keyboardLabel"));
    expect(btn.textContent).not.toContain("⌨");
    expect(btn.getAttribute("aria-label")).toBe(i18n("mobileKeypad_keyboard"));
    expect(zh_TW.mobileKeypad_keyboardLabel.message).toBe("鍵盤");
    expect(en_US.mobileKeypad_keyboardLabel.message).toBe("Kbd");
  });

  test("Ctrl：切 App 的黏滯狀態，用掉之後（App 通知）亮燈熄", () => {
    const core = makeCore();
    renderBar(core);
    fireEvent.click(byKey("__keys"));
    fireEvent.click(byKey("__ctrl"));
    expect(core.setMobileCtrlArmed).toHaveBeenCalledWith(true);
    expect(byKey("__ctrl").getAttribute("aria-pressed")).toBe("true");
    act(() => core.emit(true, false, false, false));
    expect(byKey("__ctrl").getAttribute("aria-pressed")).toBe("false");
    expect(core.view.sendKeyAsUser).not.toHaveBeenCalled();
  });
});

describe("提問選項（P61）", () => {
  // 本幀畫面：sendChoice 送之前用它再認一次（prompt_choices.promptChoicesFromBuf）。
  const fakeBuf = (promptText, fieldText = "") => ({
    cols: 80,
    cur_y: 22,
    inputFieldText: () => fieldText,
    inputPromptText: () => promptText,
    getRowText: () => "",
  });
  const EXIT = "您確定要離開【 批踢踢實業坊 】嗎(Y/N)？[N] ";
  const choicesOf = (buf) => promptChoicesFromBuf(buf);

  test("有提問就在工具列上方列出選項，標題是提問本身；點一下送「字＋Enter」", () => {
    const buf = fakeBuf(EXIT);
    const core = makeCore({ context: { push: false, search: [], choices: choicesOf(buf) } });
    core.buf = buf;
    renderBar(core);
    const panel = document.getElementById("mobilePromptChoices");
    expect(panel).not.toBeNull();
    expect(panel.querySelector(".mobilePromptChoicesTitle").textContent).toMatch(/您確定要離開/);
    const btns = [...panel.querySelectorAll("button")];
    expect(btns.map((b) => b.textContent)).toEqual([
      "Y" + i18n("promptChoices_yes"),
      "N" + i18n("promptChoices_no"),
    ]);
    expect(btns[1].classList.contains("isDefault")).toBe(true);
    fireEvent.click(btns[0]);
    expect(core.view.sendKeyAsUser.mock.calls.map((c) => c[0])).toEqual(["y", "Enter"]);
  });

  test("「不選」只送 Enter", () => {
    const buf = fakeBuf("種類：1.問題 2.建議 (1-2或不選)");
    const core = makeCore({ context: { push: false, search: [], choices: choicesOf(buf) } });
    core.buf = buf;
    renderBar(core);
    fireEvent.click(document.querySelector('[data-choice="Enter"]'));
    expect(core.view.sendKeyAsUser.mock.calls.map((c) => c[0])).toEqual(["Enter"]);
  });

  test("點下去時畫面已經換了（提問消失、或使用者已經打了字）⇒ 不送", () => {
    const buf = fakeBuf(EXIT);
    const core = makeCore({ context: { push: false, search: [], choices: choicesOf(buf) } });
    core.buf = fakeBuf(EXIT, "y");
    renderBar(core);
    fireEvent.click(document.querySelector('[data-choice="n"]'));
    core.buf = fakeBuf("別的提問：");
    fireEvent.click(document.querySelector('[data-choice="n"]'));
    expect(core.view.sendKeyAsUser).not.toHaveBeenCalled();
  });

  test("提問在畫面上半部（anchor top）⇒ 不讓位（回報 0），面板照樣出現", () => {
    const buf = { ...fakeBuf(EXIT), cur_y: 2 };
    const core = makeCore({ context: { push: false, search: [], choices: choicesOf(buf) } });
    core.buf = buf;
    renderBar(core);
    expect(document.getElementById("mobilePromptChoices")).not.toBeNull();
    const calls = core.setMobileKeysPanelInset.mock.calls;
    expect(calls.length === 0 || calls.at(-1)[0] === 0).toBe(true);
  });

  test("高度回報給 App（終端機排在上面、提問列不被蓋）；提問消失回 0；按鍵面板開著時讓位", () => {
    const buf = fakeBuf(EXIT);
    const core = makeCore({ context: { push: false, search: [], choices: choicesOf(buf) } });
    core.buf = buf;
    renderBar(core);
    const last = () => core.setMobileKeysPanelInset.mock.calls.at(-1)[0];
    expect(last()).toBeGreaterThan(0);
    fireEvent.click(byKey("__keys"));
    expect(document.getElementById("mobilePromptChoices")).toBeNull();
    fireEvent.click(byKey("__keys"));
    expect(document.getElementById("mobilePromptChoices")).not.toBeNull();
    act(() => core.setContext({ push: false, search: [], choices: null }));
    expect(document.getElementById("mobilePromptChoices")).toBeNull();
    expect(last()).toBe(0);
  });
});

describe("開鍵盤輸入（P62）／繼續（P63）", () => {
  const ALL = { mobilePromptChoices: true, mobilePromptKeyboard: true, mobileAnyKeyContinue: true };
  const fieldBuf = (promptText, fieldText = "") => ({
    cols: 80,
    rows: 24,
    cur_y: 23,
    inputFieldText: () => fieldText,
    inputPromptText: () => promptText,
    getRowText: () => "",
  });
  const pauseBuf = () => ({
    cols: 80,
    rows: 24,
    cur_y: 23,
    inputFieldText: () => null,
    inputPromptText: () => "",
    getRowText: (row) => (row === 23 ? "                         ▄▄▄▄ 請按任意鍵繼續 ▄▄▄▄" : ""),
  });
  const mount = (buf) => {
    const core = makeCore({ context: { push: false, search: [], choices: promptPanelFromBuf(buf, ALL) } });
    core.buf = buf;
    renderBar(core);
    return core;
  };

  test("輸入欄：點「開鍵盤輸入」只叫鍵盤、一個 byte 都不送；鍵盤開著面板收起，收掉又回來", () => {
    const core = mount(fieldBuf("搜尋標題:"));
    expect(document.querySelector(".mobilePromptChoicesTitle").textContent).toBe("搜尋標題:");
    fireEvent.click(document.querySelector('[data-choice="keyboard"]'));
    expect(core.toggleSoftKeyboard).toHaveBeenCalledTimes(1);
    expect(core.view.sendKeyAsUser).not.toHaveBeenCalled();
    expect(document.getElementById("mobilePromptChoices")).toBeNull();
    act(() => core.emit(true, false));
    expect(document.getElementById("mobilePromptChoices")).not.toBeNull();
  });

  test("鍵盤已經開著（App 自己開的）⇒ 不再切一次（不會反而關掉）", () => {
    const core = mount(fieldBuf("搜尋標題:"));
    core.softKeyboard = true;
    fireEvent.click(document.querySelector('[data-choice="keyboard"]'));
    expect(core.toggleSoftKeyboard).not.toHaveBeenCalled();
  });

  test("取消送 ^C（Alt remap，同 TOOLBAR_KEYS.post）、不補 Enter", () => {
    const core = mount(fieldBuf("搜尋標題:"));
    fireEvent.click(document.querySelector('[data-choice="Ctrl-C"]'));
    expect(core.view.sendKeyAsUser.mock.calls).toEqual([["c", { altKey: true }]]);
  });

  test("請按任意鍵繼續：點「繼續」送空白、不補 Enter；面板讓位（回報高度）", () => {
    const core = mount(pauseBuf());
    expect(document.querySelector(".mobilePromptChoicesTitle").textContent).toBe(i18n("promptChoices_anyKey"));
    expect(core.setMobileKeysPanelInset.mock.calls.at(-1)[0]).toBeGreaterThan(0);
    fireEvent.click(document.querySelector('[data-choice="Space"]'));
    expect(core.view.sendKeyAsUser.mock.calls.map((c) => c[0])).toEqual([" "]);
  });

  test("點下去時 pressanykey 已經被按掉（畫面換了）⇒ 不送", () => {
    const core = mount(pauseBuf());
    core.buf = { ...pauseBuf(), getRowText: () => "" };
    fireEvent.click(document.querySelector('[data-choice="Space"]'));
    expect(core.view.sendKeyAsUser).not.toHaveBeenCalled();
  });

  // P92：列表按 Q 的文章資訊框 ⇒「繼續」前面多複製網址／複製 AID／分享，三顆都不送鍵。
  describe("文章資訊框（P92）", () => {
    const INFO_ROWS = {
      4: " ┌────────────────────────────────────────────────────────────┐",
      5:" │ 文章代碼(AID): #1abcDEFG (Test) [ptt.cc] [問題] 測試",
      6: " │ 文章網址: https://www.ptt.cc/bbs/Test/M.1700000000.A.123.html",
      23: "                         ▄▄▄▄ 請按任意鍵繼續 ▄▄▄▄",
    };
    const infoBuf = () => ({ ...pauseBuf(), getRowText: (row) => INFO_ROWS[row] || "" });
    const mountInfo = () => {
      const buf = infoBuf();
      const core = makeCore({
        context: { push: false, search: [], choices: promptPanelFromBuf(buf, { ...ALL, mobilePostInfoActions: true }) },
      });
      core.buf = buf;
      core.deepLinkController = { deliverPostLink: vi.fn(() => true) };
      renderBar(core);
      return core;
    };

    test("標題寫出 AID 與板名；按鈕依序是複製網址、複製 AID、分享、繼續", () => {
      mountInfo();
      expect(document.querySelector(".mobilePromptChoicesTitle").textContent).toBe(
        i18n("promptChoices_postInfo") + " #1abcDEFG (Test)",
      );
      expect([...document.querySelectorAll("[data-choice]")].map((b) => b.getAttribute("data-choice"))).toEqual([
        "copyPttUrl",
        "copyAid",
        "share",
        "Space",
      ]);
    });

    test.each([
      ["copyPttUrl", "ptt"],
      ["copyAid", "aid"],
      ["share", "share"],
    ])("點 %s ⇒ deliverPostLink(畫面上的 AID, %s)，一個 byte 都不送、框留著", (choice, format) => {
      const core = mountInfo();
      fireEvent.click(document.querySelector(`[data-choice="${choice}"]`));
      expect(core.deepLinkController.deliverPostLink).toHaveBeenCalledWith({ aid: "1abcDEFG", board: "Test" }, format);
      expect(core.view.sendKeyAsUser).not.toHaveBeenCalled();
      expect(document.getElementById("mobilePromptChoices")).not.toBeNull();
    });

    test("點下去時框已經換成別篇（AID 不同）⇒ 不複製", () => {
      const core = mountInfo();
      core.buf = { ...infoBuf(), getRowText: (row) => (row === 5 ? INFO_ROWS[5].replace("1abcDEFG", "1zzzzzzz") : INFO_ROWS[row] || "") };
      fireEvent.click(document.querySelector('[data-choice="copyAid"]'));
      expect(core.deepLinkController.deliverPostLink).not.toHaveBeenCalled();
    });
  });
});

describe("更多（bottom sheet）", () => {
  test("選取模式：呼叫 setMobileSelectMode", async () => {
    const core = makeCore();
    renderBar(core);
    await openMore();
    expect(byKey("__select").getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(byKey("__select"));
    expect(core.setMobileSelectMode).toHaveBeenCalledWith(true);
  });

  test("App 開著長按選字：好讀文章沒有「選取模式」；正開著時還在，關得掉", async () => {
    window.__PTT_ANDROID__ = Object.freeze({ selectMenu: true });
    window.PttAndroid = { postMessage: () => {}, addEventListener: () => {} };
    try {
      const core = makeCore();
      core.view.reflow = true;
      renderBar(core);
      fireEvent.click(byKey("__more"));
      await vi.waitFor(() => expect(byKey("__settings")).not.toBeNull(), SHEET_WAIT);
      expect(byKey("__select")).toBeNull();
      cleanup();
      core.mobileSelectMode = true;
      renderBar(core);
      await openMore();
      expect(byKey("__select").getAttribute("aria-pressed")).toBe("true");
    } finally {
      delete window.__PTT_ANDROID__;
      delete window.PttAndroid;
    }
  });

  test("設為全部已讀：只在文章列表（context.markAllRead）出現，按下走 markAllRead.start 並收起", async () => {
    const core = makeCore({ context: { push: false, search: [], markAllRead: true } });
    core.markAllRead = { start: vi.fn(() => true) };
    renderBar(core);
    await openMore();
    fireEvent.click(byKey("__markAllRead"));
    expect(core.markAllRead.start).toHaveBeenCalledTimes(1);
    await sheetClosed();
  });

  test("操作說明：底列有 (h)說明 才出現（context.help），按下送 h（sendKeyAsUser）並收起", async () => {
    const core = makeCore({ context: { push: false, search: [], help: true } });
    renderBar(core);
    await openMore();
    fireEvent.click(byKey("__help"));
    expect(core.view.sendKeyAsUser).toHaveBeenCalledWith("h");
    await sheetClosed();
  });

  test("存到本機（P64）：savedArticles.canSave() 才出現，按下走 saveCurrent 並收起", async () => {
    const core = makeCore();
    core.savedArticles = { canSave: () => true, saveCurrent: vi.fn() };
    renderBar(core);
    await openMore();
    fireEvent.click(byKey("__saveLocal"));
    expect(core.savedArticles.saveCurrent).toHaveBeenCalledTimes(1);
    await sheetClosed();
  });

  test("存到本機：不能存（不在好讀文章、pref 關）就沒有", async () => {
    const core = makeCore();
    core.savedArticles = { canSave: () => false, saveCurrent: vi.fn() };
    renderBar(core);
    await openMore();
    expect(byKey("__saveLocal")).toBeNull();
  });

  test("操作說明：沒有 (h)說明 的畫面就沒有", async () => {
    renderBar(makeCore());
    await openMore();
    expect(byKey("__help")).toBeNull();
  });

  test("這個看板（P66）：context.boardTools 才出現在最上面，按下送那個鍵（sendKeyAsUser）並收起", async () => {
    const core = makeCore({ context: { push: false, search: [], markAllRead: true, contentTools: true, boardTools: true } });
    renderBar(core);
    await openMore();
    const row = document.querySelector("[data-board-tools]");
    expect(row).not.toBeNull();
    expect([...row.querySelectorAll("button")].map((b) => b.dataset.key)).toEqual([
      "__boardNotes", "__boardMan", "__boardDigest", "__boardInfo",
    ]);
    expect(byKey("__boardMan").textContent).toBe(i18n("mobileBoardShort_man"));
    expect(byKey("__boardMan").getAttribute("aria-label")).toBe(i18n("mobileBoard_man"));
    // 在原本的圖示格上面
    const grid = document.querySelector("[data-more-grid]");
    expect(row.compareDocumentPosition(grid) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(byKey("__boardDigest"));
    expect(core.view.sendKeyAsUser).toHaveBeenCalledWith("Tab");
    expect(core.view.sendKeyAsUser).toHaveBeenCalledTimes(1);
    await sheetClosed();
  });

  // sheet 開著期間畫面換了（水球、被踢回主選單）：按下時用本幀再算一次，不是文章列表就不送。
  test("這個看板：按下時本幀已經不是文章列表 ⇒ 一個鍵都不送", async () => {
    const core = makeCore({ context: { push: false, search: [], boardTools: true } });
    const rows = Array.from({ length: 24 }, () => "");
    rows[0] = "【主功能表】    批踢踢實業坊";
    core.buf = {
      rows: 24,
      cols: 80,
      pageState: 1,
      cur_x: 0,
      cur_y: 5,
      getRowText: (r) => rows[r] || "",
      isCursorOnInputField: () => false,
    };
    renderBar(core);
    await openMore();
    fireEvent.click(byKey("__boardMan"));
    expect(core.view.sendKeyAsUser).not.toHaveBeenCalled();
    await sheetClosed();
  });

  test("這個看板：沒有 context.boardTools 就沒有", async () => {
    renderBar(makeCore({ context: { push: false, search: [], markAllRead: true } }));
    await openMore();
    expect(document.querySelector("[data-board-tools]")).toBeNull();
  });

  test("設為全部已讀：不是文章列表就沒有", async () => {
    renderBar(makeCore());
    await openMore();
    expect(byKey("__markAllRead")).toBeNull();
  });

  test("全選：有內容的畫面才有（context.contentTools），按下呼叫 doSelectAll（桌機右鍵同一個入口）", async () => {
    const core = makeCore({ context: { push: false, search: [], contentTools: true } });
    core.doSelectAll = vi.fn();
    renderBar(core);
    await openMore();
    fireEvent.click(byKey("__selectAll"));
    expect(core.doSelectAll).toHaveBeenCalledTimes(1);
  });

  test("主功能表（contentTools 假）：沒有全選、也沒有圖片上傳兩項", async () => {
    const core = makeCore();
    core.imageUpload = { openFilePicker: vi.fn(), openPanel: vi.fn() };
    renderBar(core);
    await openMore();
    expect(byKey("__selectAll")).toBeNull();
    expect(byKey("__uploadImage")).toBeNull();
    expect(byKey("__uploadHistory")).toBeNull();
  });

  test("圖片上傳兩項：跟著 enableImageUpload；按下開檔案選擇器／上傳紀錄", async () => {
    const core = makeCore({ context: { push: false, search: [], contentTools: true } });
    core.imageUpload = { openFilePicker: vi.fn(), openPanel: vi.fn() };
    writeValues({ ...readValuesWithDefault(), enableImageUpload: false });
    try {
      const r = renderBar(core);
      await openMore();
      expect(byKey("__uploadImage")).toBeNull();
      expect(byKey("__uploadHistory")).toBeNull();
      r.unmount();

      writeValues({ ...readValuesWithDefault(), enableImageUpload: true });
      renderBar(core);
      await openMore();
      fireEvent.click(byKey("__uploadImage"));
      expect(core.imageUpload.openFilePicker).toHaveBeenCalledTimes(1);
      await sheetClosed();
      await openMore();
      fireEvent.click(byKey("__uploadHistory"));
      expect(core.imageUpload.openPanel).toHaveBeenCalledTimes(1);
    } finally {
      window.localStorage.clear();
    }
  });

  // 症狀（使用者回報）：手機叫不出快速搜尋。選取模式下長按走 Chrome 原生選單，我們的長按
  // 選單（快速搜尋原本唯一的入口）出不來 ⇒ 選好字後從「更多」查。
  describe("快速搜尋（選取模式下的選取）", () => {
    let textEl;
    const selectText = () => {
      const range = document.createRange();
      range.selectNodeContents(textEl);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    };
    beforeEach(() => {
      textEl = document.createElement("div");
      textEl.textContent = "12345678";
      document.body.appendChild(textEl);
    });
    afterEach(() => {
      window.getSelection().removeAllRanges();
      textEl.remove();
    });

    test("REGRESSION：選取模式＋有選取 ⇒ 列出快速搜尋，按下開新分頁並收起", async () => {
      const open = vi.spyOn(window, "open").mockImplementation(() => null);
      try {
        const core = makeCore();
        core.mobileSelectMode = true;
        renderBar(core);
        selectText();
        await openMore();
        // 純數字 ⇒ 內建三項（Google＋pixiv 兩項）都出現，關鍵字畫在第二行。
        const google = byKey("__qs-google");
        expect(google).not.toBeNull();
        expect(byKey("__qs-pixiv-user")).not.toBeNull();
        expect(google.textContent).toContain("12345678");
        fireEvent.click(google);
        expect(open).toHaveBeenCalledWith(
          "https://www.google.com/search?q=12345678",
          "_blank",
          "noopener",
        );
        await sheetClosed();
      } finally {
        open.mockRestore();
      }
    });

    test("按下「更多」的 tap 先把選取清掉也沒關係：用 pointerdown 當下記住的選取", async () => {
      const core = makeCore();
      core.mobileSelectMode = true;
      renderBar(core);
      selectText();
      fireEvent.pointerDown(byKey("__more"));
      window.getSelection().removeAllRanges();
      await openMore();
      expect(byKey("__qs-google")).not.toBeNull();
    });

    test("選取模式關（長按選單本身就有快速搜尋）／沒有選取 ⇒ 不列", async () => {
      const core = makeCore();
      const r = renderBar(core);
      selectText();
      await openMore();
      expect(byKey("__qs-google")).toBeNull();
      r.unmount();

      core.mobileSelectMode = true;
      window.getSelection().removeAllRanges();
      renderBar(core);
      await openMore();
      expect(byKey("__qs-google")).toBeNull();
    });
  });

  // 存到本機的唯讀頁（mobile_toolbar.staticReaderContext 給 readOnly）：沒有連線 ⇒ 上傳圖片、登出不列。
  test("唯讀頁（readOnly）⇒「更多」沒有上傳圖片、登出；設定照常", async () => {
    window.localStorage.setItem(
      "pttchrome.pref.v1",
      JSON.stringify({ values: { enableImageUpload: true } }),
    );
    const core = makeCore();
    core.imageUpload = { setInsertTarget: vi.fn(), clearInsertTarget: vi.fn() };
    renderBar(core);
    act(() => core.setContext({ contentTools: true, end: true, readOnly: true, search: [] }));
    await openMore();
    expect(byKey("__logout")).toBeNull();
    expect(byKey("__uploadImage")).toBeNull();
    expect(byKey("__settings")).not.toBeNull();
    window.localStorage.clear();
  });

  test("設定：交給 onOpenSettings", async () => {
    const onOpenSettings = vi.fn();
    renderBar(makeCore(), { onOpenSettings });
    await openMore();
    fireEvent.click(byKey("__settings"));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  // 登出確認＝全螢幕遮罩＋大按鈕（components/LogoutConfirm，類 Android 關機選單）。
  describe("登出確認", () => {
    afterEach(() => {
      delete window.__PTT_ANDROID__;
      delete window.PttAndroid;
    });
    const openConfirm = async (core) => {
      renderBar(core);
      await openMore();
      fireEvent.click(byKey("__logout"));
      expect(byKey("__logoutConfirm")).not.toBeNull();
    };

    test("按登出：收起「更多」、蓋上全螢幕確認，還不登出", async () => {
      const core = makeCore();
      await openConfirm(core);
      expect(core.startLogout).not.toHaveBeenCalled();
      await sheetClosed();
      const r = byKey("__logoutConfirm").getBoundingClientRect();
      expect(r.width).toBe(window.innerWidth);
      expect(r.height).toBe(window.innerHeight);
    });

    test("點空白處＝取消，不登出", async () => {
      const core = makeCore();
      await openConfirm(core);
      fireEvent.click(byKey("__logoutConfirm"));
      expect(byKey("__logoutConfirm")).toBeNull();
      expect(core.startLogout).not.toHaveBeenCalled();
    });

    test("「登出」＝只登出", async () => {
      const core = makeCore();
      await openConfirm(core);
      fireEvent.click(byKey("__logoutOnly"));
      expect(core.startLogout).toHaveBeenCalledWith({ quitApp: false });
      expect(byKey("__logoutConfirm")).toBeNull();
    });

    test("不是 APK（或舊版 APK 沒宣告 quitApp）⇒ 沒有「登出並關閉 App」", async () => {
      window.__PTT_ANDROID__ = { version: "1", site: "x" };
      window.PttAndroid = { postMessage: vi.fn(), addEventListener: vi.fn() };
      await openConfirm(makeCore());
      expect(byKey("__logoutOnly")).not.toBeNull();
      expect(byKey("__logoutQuit")).toBeNull();
    });

    test("APK 宣告 quitApp ⇒「登出並關閉 App」帶 quitApp 呼叫 startLogout", async () => {
      window.__PTT_ANDROID__ = { version: "1", site: "x", quitApp: true };
      window.PttAndroid = { postMessage: vi.fn(), addEventListener: vi.fn() };
      const core = makeCore();
      await openConfirm(core);
      expect(byKey("__logoutQuit").textContent).toBe(i18n("mobileKeypad_logoutQuit"));
      fireEvent.click(byKey("__logoutQuit"));
      expect(core.startLogout).toHaveBeenCalledWith({ quitApp: true });
    });

    test("開著＝modal、系統返回＝取消；收起時兩者都撤銷", async () => {
      const core = makeCore();
      const sources = new Set();
      core.setModalOpen = vi.fn((s, on) => (on ? sources.add(s) : sources.delete(s)));
      const dismissers = [];
      core.registerSheetDismiss = vi.fn((fn) => {
        dismissers.push(fn);
        return () => dismissers.splice(dismissers.indexOf(fn), 1);
      });
      await openConfirm(core);
      await sheetClosed();
      expect([...sources]).toEqual(["logoutConfirm"]);
      expect(dismissers).toHaveLength(1);
      act(() => dismissers[0]()); // 系統返回
      expect(byKey("__logoutConfirm")).toBeNull();
      expect(core.startLogout).not.toHaveBeenCalled();
      expect(sources.size).toBe(0);
      expect(dismissers).toHaveLength(0);
    });

    test("點擊不外洩到 window（不會被當成點終端機）", async () => {
      const core = makeCore();
      await openConfirm(core);
      const onWin = vi.fn();
      window.addEventListener("click", onWin);
      try {
        fireEvent.click(byKey("__logoutConfirm"));
      } finally {
        window.removeEventListener("click", onWin);
      }
      expect(onWin).not.toHaveBeenCalled();
    });
  });

  // sheet 開著＝modal（遮罩點下去的 click 會到 window 上的 App 滑鼠入口，靠 modalShown
  // 早退）；系統返回＝收起（向 App 登記關閉函式，history_back_guard 先問它）。
  test("開著時以具名來源設 modal、登記系統返回；收起時兩者都撤銷", async () => {
    const core = makeCore();
    const sources = new Set();
    core.setModalOpen = vi.fn((s, on) => (on ? sources.add(s) : sources.delete(s)));
    const dismissers = [];
    core.registerSheetDismiss = vi.fn((fn) => {
      dismissers.push(fn);
      return () => dismissers.splice(dismissers.indexOf(fn), 1);
    });
    renderBar(core);
    expect(sources.size).toBe(0);
    await openMore();
    // sheet 自己的＋「更多」與子頁互換時不中斷的那一個。
    expect(sources.size).toBe(2);
    expect(sources.has("mobileMore")).toBe(true);
    expect(dismissers).toHaveLength(1);
    act(() => dismissers[0]()); // 系統返回
    await sheetClosed();
    expect(sources.size).toBe(0);
    expect(dismissers).toHaveLength(0);
  });
});

// 「更多」→「分享」／「資訊」：系統返回只退一層回「更多」，再一次才收掉；其他收法照舊整個收掉。
// 登記與 modal 用真的 App 方法（core 其餘是假的），焦點有沒有被搶回 #t 看 setInputAreaFocus。
describe("「更多」的子頁：系統返回先回「更多」", () => {
  const SUBS = [
    ["分享", "__share", "share"],
    ["資訊", "__articleInfo", "articleInfo"],
  ];
  const panelEl = (p) => document.querySelector(`[data-panel="${p}"]`);
  const present = (p) => vi.waitFor(() => expect(panelEl(p)).not.toBeNull(), SHEET_WAIT);
  const gone = (p) => vi.waitFor(() => expect(panelEl(p)).toBeNull(), SHEET_WAIT);

  async function openSub(itemKey, panel) {
    const core = makeCore({ context: { push: true, search: [], share: true, contentTools: true } });
    core._openModals = new Set();
    core.modalShown = false;
    core.setInputAreaFocus = vi.fn();
    for (const m of ["setModalOpen", "registerSheetDismiss", "dismissTopSheet"]) core[m] = App.prototype[m];
    core.articleTools = {
      mobileInfoAvailable: () => true,
      mobileInfo: () => ({
        stats: { push: 1, boo: 0, arrow: 0, modern: 0 },
        comments: 1,
        users: [],
        images: [],
      }),
    };
    renderBar(core);
    await openMore();
    fireEvent.click(byKey(itemKey));
    await present(panel);
    await gone("more");
    return core;
  }
  const allClosed = async (core, panel) => {
    await gone(panel);
    await gone("more");
    expect(core.modalShown).toBe(false);
    expect(core._openModals.size).toBe(0);
    expect(core.dismissTopSheet()).toBe(false); // 下一次返回才輪到送 ←
    expect(core.view.sendKeyAsUser).not.toHaveBeenCalled();
  };

  test.each(SUBS)("%s：返回 ⇒ 回「更多」；再返回 ⇒ 收掉", async (_name, key, panel) => {
    const core = await openSub(key, panel);
    let used;
    act(() => {
      used = core.dismissTopSheet();
    });
    expect(used).toBe(true);
    await present("more");
    await gone(panel);
    expect(core.modalShown).toBe(true);
    expect(core._sheetDismissers).toHaveLength(1);
    act(() => {
      used = core.dismissTopSheet();
    });
    expect(used).toBe(true);
    await allClosed(core, panel);
  });

  test.each(SUBS)("%s：兩個面板互換時 modal 不中斷，焦點不會被搶回 #t", async (_name, key, panel) => {
    const core = await openSub(key, panel);
    expect(core.setInputAreaFocus).not.toHaveBeenCalled(); // 更多 → 子頁
    act(() => {
      core.dismissTopSheet();
    });
    await present("more");
    expect(core.setInputAreaFocus).not.toHaveBeenCalled(); // 子頁 → 更多
    act(() => {
      core.dismissTopSheet();
    });
    expect(core.setInputAreaFocus).toHaveBeenCalledTimes(1);
  });

  // 重繪前就按了第二次：兩次都落在子頁登記的那一個函式上。
  test.each(SUBS)("%s：連按兩次返回（重繪前）⇒ 剛好收掉", async (_name, key, panel) => {
    const core = await openSub(key, panel);
    act(() => {
      expect(core.dismissTopSheet()).toBe(true);
      expect(core.dismissTopSheet()).toBe(true);
    });
    await allClosed(core, panel);
  });

  test.each(SUBS)("%s：點遮罩、往下拉、Esc ⇒ 照舊整個收掉，不回「更多」", async (_name, key, panel) => {
    const closers = {
      overlay: () => {
        const list = document.querySelectorAll(".mantine-Drawer-overlay");
        expect(list).toHaveLength(1);
        fireEvent.click(list[0]);
      },
      drag: () => {
        const h = document.querySelector(`[data-sheet="${panel}"] [data-sheet-handle]`);
        // 合成事件沒有對應的 active pointer，真的 capture 會丟 NotFoundError。
        h.setPointerCapture = vi.fn();
        const y = 100 + SHEET_DISMISS_DRAG_PX + 40;
        fireEvent.pointerDown(h, { button: 0, pointerId: 1, clientY: 100 });
        fireEvent.pointerMove(h, { pointerId: 1, buttons: 1, clientY: y });
        fireEvent.pointerUp(h, { pointerId: 1, clientY: y });
      },
      esc: () => fireEvent.keyDown(panelEl(panel), { key: "Escape" }),
    };
    for (const close of Object.values(closers)) {
      const core = await openSub(key, panel);
      await vi.waitFor(() => expect(document.querySelectorAll(".mantine-Drawer-overlay")).toHaveLength(1), SHEET_WAIT);
      close();
      // 收的那一刻就沒有任何面板登記著（沒有先換成「更多」）。
      expect(core._sheetDismissers).toHaveLength(0);
      await allClosed(core, panel);
      cleanup();
    }
  });
});

describe("焦點與事件邊界", () => {
  test("mousedown 被 preventDefault（不搶 #t 焦點）", () => {
    renderBar(makeCore());
    const ev = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    byKey("__keys").dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
  });

  // 「更多」sheet 在 portal 裡、不在這道攔截內：它開著算 modal，App 的滑鼠入口靠
  // modalShown 早退（見上面「更多（bottom sheet）」的 modal 測試）。
  test("工具列與按鍵面板的 mousedown／mouseup／click 不外洩到 window", () => {
    renderBar(makeCore({ context: { push: false, search: ["title"] } }));
    fireEvent.click(byKey("__keys"));
    const seen = [];
    const spy = (e) => seen.push(e.type);
    for (const t of ["mousedown", "mouseup", "click"]) window.addEventListener(t, spy);
    try {
      for (const k of ["__search", "PageDown"])
        for (const t of ["mousedown", "mouseup", "click"])
          byKey(k).dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true }));
    } finally {
      for (const t of ["mousedown", "mouseup", "click"]) window.removeEventListener(t, spy);
    }
    expect(seen).toEqual([]);
  });
});

describe("更多：常用項目的圖示格（P40）", () => {
  const grid = () => document.querySelector("[data-more-grid]");
  const LIST_CTX = { push: false, search: [], markAllRead: true, contentTools: true };

  test("文章列表：常用的收進上面的圖示格（短字＋完整字在 aria-label），設定／登出留在下面清單", async () => {
    const core = makeCore({ context: LIST_CTX });
    renderBar(core);
    await openMore();
    const g = grid();
    expect(g).not.toBeNull();
    for (const k of ["__markAllRead", "__select", "__selectAll"]) {
      expect(g.contains(byKey(k))).toBe(true);
    }
    expect(g.contains(byKey("__settings"))).toBe(false);
    expect(g.contains(byKey("__logout"))).toBe(false);
    const markAll = byKey("__markAllRead");
    expect(markAll.getAttribute("aria-label")).toBe(i18n("cmenu_markAllRead"));
    expect(markAll.textContent).toBe(i18n("mobileMoreShort_markAllRead"));
    expect(markAll.querySelector("svg")).not.toBeNull();
    // 圖示格在清單上面（不捲就點得到）
    expect(g.compareDocumentPosition(byKey("__settings")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test("圖示格裡的開關照舊：選取模式 aria-pressed，點了呼叫 setMobileSelectMode", async () => {
    const core = makeCore({ context: LIST_CTX });
    renderBar(core);
    await openMore();
    const sel = byKey("__select");
    expect(grid().contains(sel)).toBe(true);
    expect(sel.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(sel);
    expect(core.setMobileSelectMode).toHaveBeenCalledWith(true);
  });

  // 開著的時候畫面 context 變了（開機剛連上、還沒第一次 screenSettled 就開了「更多」）：
  // 「選取模式」原本在清單，context 一更新圖示格湊滿 3 格就被搬進去 ⇒ 按鈕節點換掉，
  // 手指按下到放開之間換掉 ⇒ Chromium 不發 click（同 #152）。開著時不搬已經畫出來的項目。
  test("開著時 context 變了：已經畫出來的項目不搬家（節點不換）；關掉重開才重新分組", async () => {
    const core = makeCore();
    renderBar(core);
    await openMore();
    const sel = byKey("__select");
    expect(grid()).toBeNull();
    act(() => core.setContext(LIST_CTX));
    expect(byKey("__select")).toBe(sel);
    expect(sel.isConnected).toBe(true);
    // 新出現的項目照樣出現
    expect(byKey("__markAllRead")).not.toBeNull();
    fireEvent.click(sel);
    expect(core.setMobileSelectMode).toHaveBeenCalledWith(true);
    await sheetClosed();
    await openMore();
    expect(grid().contains(byKey("__select"))).toBe(true);
  });

  test("主功能表（項目太少）：不收圖示格，照舊是清單", async () => {
    const core = makeCore();
    renderBar(core);
    await openMore();
    expect(grid()).toBeNull();
    expect(byKey("__select").classList.contains("mobileSheetItem")).toBe(true);
    expect(byKey("__select").textContent).toBe(i18n("mobileKeypad_select"));
  });
});

// 文章畫面的「更多」：看文章用的排在上面一組，打字／輸入才用的（全選、上傳圖片、貼上、指令面板）
// 另成「輸入工具」一組放下面（more_sheet_layout.js）。只換位置、加小標題，一項都不少。
describe("更多：文章畫面把輸入工具另成一組", () => {
  const TOOLS = {
    readLater: { board: "movie", aid: "1abc", title: "t", saved: false, current: true },
    longPush: true,
    commandPalette: true,
  };
  const ARTICLE_CTX = { push: true, reply: true, share: true, help: true, contentTools: true, search: [] };
  const keysIn = (el) => [...el.querySelectorAll("[data-key]")].map((b) => b.dataset.key);
  afterEach(() => {
    window.localStorage.clear();
  });

  test("文章：上面一組是閱讀動作（照新順序），「輸入工具」小標題下是全選／上傳圖片／貼上／指令面板", async () => {
    writeValues({ ...readValuesWithDefault(), enableImageUpload: true });
    const core = makeCore({ context: ARTICLE_CTX });
    core.imageUpload = { openFilePicker: vi.fn(), openPanel: vi.fn() };
    core.articleFind = { available: () => true };
    core.selectTextPage = { available: () => true };
    core.articleTools = { mobileInfoAvailable: () => true };
    renderBar(core, { queryMoreTools: () => TOOLS, onMoreTool: vi.fn() });
    await openMore();
    const wrap = document.querySelector("[data-more-grid]");
    const groups = wrap.querySelectorAll(".mobileSheetQuickGrid");
    expect(groups.length).toBe(2);
    expect(keysIn(groups[0])).toEqual([
      "__share",
      "__readLater",
      "__longPush",
      "__findText",
      "__articleInfo",
      "__selectText",
      "__select",
      "__help",
    ]);
    const tools = document.querySelector("[data-more-input-tools]");
    expect(tools).toBe(groups[1]);
    expect(keysIn(tools)).toEqual(["__selectAll", "__uploadImage", "__paste", "__commandPalette"]);
    expect(tools.getAttribute("aria-label")).toBe(i18n("mobileMore_sectionInputTools"));
    // 小標題緊接在「輸入工具」那組上面
    const label = tools.previousElementSibling;
    expect(label.classList.contains("mobileSheetSectionLabel")).toBe(true);
    expect(label.textContent).toBe(i18n("mobileMore_sectionInputTools"));
    expect(label.textContent).toBeTruthy();
    // 圖示格（兩組）都在清單上面
    expect(wrap.compareDocumentPosition(byKey("__settings")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test("文章列表：不拆組（沒有「輸入工具」），全選／貼上照舊跟其他常用項目在同一個圖示格", async () => {
    const core = makeCore({ context: { push: false, search: [], markAllRead: true, contentTools: true } });
    renderBar(core);
    await openMore();
    expect(document.querySelector("[data-more-input-tools]")).toBeNull();
    const groups = document.querySelectorAll("[data-more-grid] .mobileSheetQuickGrid");
    expect(groups.length).toBe(1);
    expect(keysIn(groups[0])).toEqual(["__markAllRead", "__select", "__selectAll", "__paste"]);
  });
});

// 「更多」下半部的文字列（存成離線文章／圖片上傳紀錄／小幫手／設定／登出，以及項目太少不收圖示格時的
// 每一列）：前面一個圖示，跟上面的圖示格同一套。圖示在字的左邊、同一行，字不因此折行。
describe("更多：清單列前面都有圖示", () => {
  const ALL_TOOLS = {
    readLater: { board: "movie", aid: "1abc", title: "t", saved: false, current: true },
    longPush: true,
    inputHelper: true,
    liveArticleHelper: true,
    commandPalette: true,
  };
  // 清單裡的一般列（不含同主題／看板那組前後篇按鈕）。
  const listRows = () =>
    [...document.querySelectorAll('[data-panel="more"] [data-key]')].filter(
      (el) =>
        el.classList.contains("mobileSheetItem") &&
        !el.closest("[data-more-grid]") &&
        !el.closest(".mobileToolbarNavGrid") &&
        /^__/.test(el.dataset.key) &&
        !/^__(articleTool|qs)-/.test(el.dataset.key),
    );
  const expectIconRows = (keys) => {
    const rows = listRows();
    expect(rows.map((el) => el.dataset.key)).toEqual(expect.arrayContaining(keys));
    for (const row of rows) {
      const icon = row.querySelector("svg");
      expect(icon, row.dataset.key).not.toBeNull();
      expect(icon.getAttribute("aria-hidden")).toBe("true");
      const label = row.querySelector(".mobileSheetItemLabel");
      expect(label, row.dataset.key).not.toBeNull();
      const ir = icon.getBoundingClientRect();
      const lr = label.getBoundingClientRect();
      // 圖示在字的左邊、同一行（垂直置中對齊）
      expect(ir.right, row.dataset.key).toBeLessThanOrEqual(lr.left);
      const mid = (ir.top + ir.bottom) / 2;
      expect(mid, row.dataset.key).toBeGreaterThan(lr.top);
      expect(mid, row.dataset.key).toBeLessThan(lr.bottom);
      // 字只有一行（加了圖示也不折行）
      const lh = parseFloat(getComputedStyle(label).fontSize) * 1.6;
      expect(lr.height, row.dataset.key).toBeLessThan(lh);
    }
  };

  const navProto = Object.getPrototypeOf(navigator);
  const useLang = (tag) => {
    vi.spyOn(navProto, "languages", "get").mockReturnValue([tag]);
    setupI18n();
  };
  afterEach(() => {
    vi.restoreAllMocks();
    setupI18n();
    window.localStorage.clear();
  });

  test("主功能表（不收圖示格）：每一列都有圖示，設定／登出也有", async () => {
    useLang("zh-TW");
    renderBar(makeCore());
    await openMore();
    expect(document.querySelector("[data-more-grid]")).toBeNull();
    expectIconRows(["__select", "__paste", "__settings", "__logout"]);
    expect(byKey("__logout").classList.contains("mobileSheetDanger")).toBe(true);
  });

  test("文章（圖示格收滿）：存成離線文章／上傳紀錄／小幫手／設定／登出都有圖示；英文長字也不折行", async () => {
    writeValues({ ...readValuesWithDefault(), enableImageUpload: true });
    useLang("en-US");
    expect(i18n("cmenu_uploadHistory")).toBe(en_US.cmenu_uploadHistory.message);
    {
      const core = makeCore({ context: { push: true, share: true, contentTools: true, search: [] } });
      core.savedArticles = { canSave: () => true, saveCurrent: vi.fn() };
      core.imageUpload = { openFilePicker: vi.fn(), openPanel: vi.fn() };
      renderBar(core, { queryMoreTools: () => ALL_TOOLS, onMoreTool: vi.fn() });
      await openMore();
      expect(document.querySelector("[data-more-grid]")).not.toBeNull();
      expectIconRows([
        "__saveLocal",
        "__uploadHistory",
        "__inputHelper",
        "__liveArticleHelper",
        "__settings",
        "__logout",
      ]);
    }
  });
});

// 從長按選單搬過來、跟長按位置無關的幾項（context_menu_entries.js 檔頭）：出現條件由
// ContextMenu 的 queryMoreTools 在開「更多」那一刻給，按下交給 onMoreTool（帶當時的結果）。
describe("更多：從長按選單搬過來的項目", () => {
  const ARTICLE_CTX = { push: true, share: true, contentTools: true, search: [] };
  const ALL = {
    readLater: { board: "movie", aid: "1abc", title: "t", saved: false, current: true },
    longPush: true,
    editPost: true,
    inputHelper: true,
    liveArticleHelper: true,
    commandPalette: true,
  };
  const setup = (tools, context = ARTICLE_CTX) => {
    const queryMoreTools = vi.fn(() => tools);
    const onMoreTool = vi.fn();
    const core = makeCore({ context });
    renderBar(core, { queryMoreTools, onMoreTool });
    return { core, queryMoreTools, onMoreTool };
  };
  const grid = () => document.querySelector("[data-more-grid]");

  test("全開：稍後閱讀／長推文／貼上／指令面板進圖示格，小幫手在清單；按下帶開「更多」當時的結果並收起", async () => {
    const { queryMoreTools, onMoreTool } = setup(ALL);
    await openMore();
    expect(queryMoreTools).toHaveBeenCalledTimes(1);
    for (const k of ["__readLater", "__longPush", "__paste", "__commandPalette"])
      expect(grid().contains(byKey(k))).toBe(true);
    for (const k of ["__inputHelper", "__liveArticleHelper"]) {
      expect(byKey(k)).not.toBeNull();
      expect(grid().contains(byKey(k))).toBe(false);
    }
    expect(byKey("__readLater").textContent).toBe(i18n("mobileMoreShort_readLater"));
    expect(byKey("__readLater").getAttribute("aria-label")).toBe(i18n("cmenu_readLater"));
    fireEvent.click(byKey("__readLater"));
    expect(onMoreTool).toHaveBeenCalledWith("readLater", ALL);
    await sheetClosed();
    for (const [key, tool] of [
      ["__longPush", "longPush"],
      ["__editPost", "editPost"],
      ["__paste", "paste"],
      ["__commandPalette", "commandPalette"],
      ["__inputHelper", "inputHelper"],
      ["__liveArticleHelper", "liveArticleHelper"],
    ]) {
      await openMore();
      fireEvent.click(byKey(key));
      expect(onMoreTool).toHaveBeenLastCalledWith(tool, ALL);
      await sheetClosed();
    }
  });

  test("本篇已在稍後閱讀 ⇒ 同一格改成「移出稍後」", async () => {
    setup({ readLater: { ...ALL.readLater, saved: true } });
    await openMore();
    expect(byKey("__readLater").textContent).toBe(i18n("mobileMoreShort_removeReadLater"));
    expect(byKey("__readLater").getAttribute("aria-label")).toBe(i18n("cmenu_removeReadLater"));
  });

  test("都不能用（queryMoreTools 全空）⇒ 只剩貼上", async () => {
    setup({});
    await openMore();
    for (const k of ["__readLater", "__longPush", "__commandPalette", "__inputHelper", "__liveArticleHelper"])
      expect(byKey(k)).toBeNull();
    expect(byKey("__paste")).not.toBeNull();
  });

  test("唯讀頁（沒有連線）⇒ 不列要送鍵的貼上／長推文／小幫手；稍後閱讀、指令面板照列", async () => {
    setup(ALL, { contentTools: true, end: true, readOnly: true, search: [] });
    await openMore();
    for (const k of ["__paste", "__longPush", "__editPost", "__inputHelper", "__liveArticleHelper"])
      expect(byKey(k)).toBeNull();
    expect(byKey("__readLater")).not.toBeNull();
    expect(byKey("__commandPalette")).not.toBeNull();
  });
});

// 手機「文章資訊」（P102，components/ArticleInfoSheet、js/article_tools.js#mobileInfo）：
// 「更多」那一刻 articleTools 說可以才列；點開換成它自己的 sheet，資料是點的那一刻要的。
describe("文章資訊（P102）", () => {
  const INFO = {
    stats: { push: 3, boo: 1, arrow: 2, modern: 0 },
    comments: 6,
    users: [
      { user: "bob", count: 3, op: false },
      { user: "alice", name: "Alice", count: 2, op: true },
    ],
    images: [{ url: "https://i.imgur.com/abc.jpg", row: 7, thumbs: [] }],
  };
  const withTools = (available) => {
    const core = makeCore({ context: { push: true, search: [] } });
    core.view.setCommentFilter = vi.fn(() => true);
    core.articleTools = {
      mobileInfoAvailable: vi.fn(() => available),
      mobileInfo: vi.fn(() => (available ? INFO : null)),
      jumpTo: vi.fn(() => true),
    };
    return core;
  };
  const infoShown = () => vi.waitFor(() => expect(document.querySelector('[data-panel="articleInfo"]')).not.toBeNull());

  test("不能開（不在手機好讀文章／pref 關）⇒「更多」沒有這一項", async () => {
    renderBar(withTools(false));
    await openMore();
    expect(byKey("__articleInfo")).toBeNull();
  });

  test("點開 ⇒ 推噓統計、比例條、推文最多的人、圖片；點人＝只看他的推文並收起", async () => {
    const core = withTools(true);
    renderBar(core);
    await openMore();
    fireEvent.click(byKey("__articleInfo"));
    await infoShown();
    expect(core.articleTools.mobileInfo).toHaveBeenCalledTimes(1);
    const panel = document.querySelector('[data-panel="articleInfo"]');
    expect(panel.querySelector('[data-info-stats] [data-kind="push"]').textContent).toContain("3");
    expect(panel.querySelector('[data-info-stats] [data-kind="boo"]').textContent).toContain("1");
    const segs = [...panel.querySelectorAll(".articleInfoBar span")].map((e) => [e.dataset.kind, e.style.width]);
    expect(segs.map((g) => g[0])).toEqual(["push", "boo", "arrow"]);
    expect(parseFloat(segs[0][1])).toBeCloseTo(50, 3);
    expect(parseFloat(segs[1][1])).toBeCloseTo(100 / 6, 3);
    expect(parseFloat(segs[2][1])).toBeCloseTo(200 / 6, 3);
    expect([...panel.querySelectorAll("[data-info-user]")].map((e) => e.dataset.infoUser)).toEqual(["bob", "alice"]);
    // 帳號照推文上的大小寫顯示。
    expect(panel.querySelector('[data-info-user="alice"]').textContent).toContain("Alice");
    fireEvent.click(panel.querySelector('[data-info-user="alice"]'));
    // alice 是原 PO ⇒ 篩選橫幅寫「只看原 PO」（同長按選單）。
    expect(core.view.setCommentFilter).toHaveBeenCalledWith("Alice", true);
    await vi.waitFor(() => expect(document.querySelector('[data-panel="articleInfo"]')).toBeNull());
    expect(core.view.sendKeyAsUser).not.toHaveBeenCalled();
  });

  test("點圖片 ⇒ 捲到那一列並收起；「‹ 文章資訊」回到「更多」", async () => {
    const core = withTools(true);
    renderBar(core);
    await openMore();
    fireEvent.click(byKey("__articleInfo"));
    await infoShown();
    fireEvent.click(document.querySelector('[data-info-image="7"]'));
    expect(core.articleTools.jumpTo).toHaveBeenCalledWith(7);
    await vi.waitFor(() => expect(document.querySelector('[data-panel="articleInfo"]')).toBeNull());
    await openMore();
    fireEvent.click(byKey("__articleInfo"));
    await infoShown();
    fireEvent.click(document.querySelector("[data-info-back]"));
    await vi.waitFor(() => expect(byKey("__select")).not.toBeNull());
    expect(core.view.sendKeyAsUser).not.toHaveBeenCalled();
  });

  test("行動網路省流量閘門開著 ⇒ 不載縮圖，只畫一格「圖」，點了照樣捲過去", async () => {
    const core = withTools(true);
    INFO.images[0].thumbs = ["https://i.imgur.com/abcm.jpg"];
    setNetworkMetered(true);
    try {
      renderBar(core);
      await openMore();
      fireEvent.click(byKey("__articleInfo"));
      await infoShown();
      const cell = document.querySelector('[data-info-image="7"]');
      expect(cell.querySelector("img")).toBeNull();
      expect(cell.querySelector(".articleInfoThumbStub")).not.toBeNull();
      fireEvent.click(cell);
      expect(core.articleTools.jumpTo).toHaveBeenCalledWith(7);
    } finally {
      setNetworkMetered(false);
      INFO.images[0].thumbs = [];
    }
  });

  test("縮圖候選全部載入失敗 ⇒ 退成「圖」", async () => {
    const core = withTools(true);
    INFO.images[0].thumbs = ["https://i.imgur.com/abcm.jpg"];
    try {
      renderBar(core);
      await openMore();
      fireEvent.click(byKey("__articleInfo"));
      await infoShown();
      const cell = document.querySelector('[data-info-image="7"]');
      fireEvent.error(cell.querySelector("img"));
      await vi.waitFor(() => expect(cell.querySelector("img")).toBeNull());
      expect(cell.querySelector(".articleInfoThumbStub")).not.toBeNull();
    } finally {
      INFO.images[0].thumbs = [];
    }
  });
});
