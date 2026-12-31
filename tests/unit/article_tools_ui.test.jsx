// @unit-env browser
// real-input: tests/e2e/offline/article_tools.offline.spec.js
//   （page.mouse；本檔手捏事件只測分支邏輯，見 tests/unit/e2e_real_input.test.js）
// 文章工具側欄（src/components/ArticleTools）。鎖：
//  1. 只照 articleTools.state 畫：不可見就不畫；AID、統計、推文者（原PO、選中）、圖片數；
//  2. 點推文者 → selectUser，點一則推文／縮圖 → jumpTo(row)，複製 → copyUrl／copyAid，
//     收起 → setCollapsed(true)，把手 → setCollapsed(false)；
//  3. 縮圖候選依序試，全部失敗整格收掉；關掉自動載入時不載縮圖，只畫一格「圖」；
//  4. mousedown preventDefault（不搶 #t 焦點）、滑鼠事件不外洩到 window；
//  5. #articleTools 被 App 的滑鼠入口認得（isArticleToolsTarget），滾輪才不會變成翻頁；
//  6. 電腦版工具列併成最上面一排：側欄展開才有、照 groups 分組、按下走同一個 run；分享原地換成三種。
import { render, fireEvent, act } from "@testing-library/react";
import { ArticleTools } from "../../src/components/ArticleTools";
import { isArticleToolsTarget, ARTICLE_TOOLS_ID } from "../../src/js/article_tools";
import { desktopToolbarGroups } from "../../src/components/DesktopToolbar/toolbar_items";
import { setupI18n, i18n } from "../../src/js/i18n";
import { setAutoLoadImages, unlockImage, resetImageUnlocks } from "../../src/js/image_load_gate";

beforeAll(() => {
  setupI18n();
});

function fakeTools(state) {
  const listeners = new Set();
  const tools = {
    state: {
      visible: true,
      width: 220,
      collapsed: false,
      board: "Test",
      aid: "1gU3wwNZ",
      url: "https://www.ptt.cc/bbs/Test/M.1786265274.A.5E3.html",
      author: "alice",
      stats: { push: 3, boo: 1, arrow: 2, modern: 0 },
      users: [
        { user: "bob", count: 3, op: false },
        { user: "alice", count: 1, op: true },
      ],
      images: [
        { url: "https://example.com/a.jpg", row: 4, thumbs: [GIF + "#a1", GIF + "#a2"] },
        { url: "https://example.com/b.jpg", row: 9, thumbs: [GIF + "#b"] },
      ],
      selectedUser: null,
      selectedComments: [],
      ...state,
    },
    onChange(fn) {
      listeners.add(fn);
      fn(tools.state);
      return () => listeners.delete(fn);
    },
    push(patch) {
      tools.state = { ...tools.state, ...patch };
      listeners.forEach((fn) => fn(tools.state));
    },
    selectUser: vi.fn(),
    jumpTo: vi.fn(),
    copyUrl: vi.fn(),
    copyAid: vi.fn(),
    setCollapsed: vi.fn(),
  };
  return tools;
}

// 合法的 1×1 gif：自己不會觸發 error，分支只由 fireEvent.error 推進（不跟真的載入失敗搶）。
const GIF = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

const root = () => document.getElementById(ARTICLE_TOOLS_ID);
const q = (sel) => document.querySelector(sel);

test("不可見就不畫；可見時照 state 畫（寬度、AID、統計、推文者）", () => {
  const tools = fakeTools({ visible: false });
  render(<ArticleTools pttchrome={{ articleTools: tools }} />);
  expect(root()).toBeNull();
  act(() => tools.push({ visible: true }));
  expect(root().style.width).toBe("220px");
  expect(q("[data-tools-info]").textContent).toContain("#1gU3wwNZ");
  expect(q('[data-kind="push"]').textContent).toContain("3");
  expect(q('[data-kind="boo"]').textContent).toContain("1");
  expect(q('[data-kind="arrow"]').textContent).toContain("2");
  expect(q('[data-kind="modern"]')).toBeNull();
  expect(q('[data-tools-user="alice"]').hasAttribute("data-op")).toBe(true);
  expect(q('[data-tools-user="alice"]').textContent).toContain(i18n("tools_op"));
  expect(q('[data-tools-user="bob"]').hasAttribute("data-op")).toBe(false);
  act(() => tools.push({ visible: false }));
  expect(root()).toBeNull();
});

test("帳號照推文上的大小寫顯示", () => {
  const tools = fakeTools({
    users: [{ user: "bobthecat", name: "BobTheCat", count: 3, op: false }],
    mentions: [{ row: 3, type: "推", user: "bobthecat", name: "BobTheCat", content: "@me" }],
  });
  render(<ArticleTools pttchrome={{ articleTools: tools }} />);
  expect(q("[data-tools-user]").textContent).toContain("BobTheCat");
  expect(q("[data-tools-mention]").textContent).toContain("BobTheCat");
  fireEvent.click(q("[data-tools-user]"));
  expect(tools.selectUser).toHaveBeenCalledWith("bobthecat");
});

test("沒有 AID ⇒ 不畫複製區；有新格式推文 ⇒ 另列", () => {
  const tools = fakeTools({ aid: null, url: null, stats: { push: 0, boo: 0, arrow: 0, modern: 5 } });
  render(<ArticleTools pttchrome={{ articleTools: tools }} />);
  expect(q("[data-tools-info]")).toBeNull();
  expect(q('[data-kind="modern"]').textContent).toContain("5");
});

test("點推文者 → selectUser；選中後列出他的推文，點一則 → jumpTo(row)", () => {
  const tools = fakeTools({});
  render(<ArticleTools pttchrome={{ articleTools: tools }} />);
  fireEvent.click(q('[data-tools-user="bob"]'));
  expect(tools.selectUser).toHaveBeenCalledWith("bob");
  expect(q("[data-tools-comments]")).toBeNull();
  act(() =>
    tools.push({
      selectedUser: "bob",
      selectedComments: [
        { row: 12, type: "推", user: "bob", content: "第一" },
        { row: 15, type: "→", user: "bob", content: "" },
      ],
    })
  );
  expect(q('[data-tools-user="bob"]').hasAttribute("data-selected")).toBe(true);
  expect(q('[data-tools-comment="12"]').textContent).toBe("第一");
  expect(q('[data-tools-comment="15"]').textContent).toBe("…");
  fireEvent.click(q('[data-tools-comment="15"]'));
  expect(tools.jumpTo).toHaveBeenCalledWith(15);
});

test("複製網址／AID", () => {
  const tools = fakeTools({});
  render(<ArticleTools pttchrome={{ articleTools: tools }} />);
  fireEvent.click(q("[data-tools-copy-url]"));
  fireEvent.click(q("[data-tools-copy-aid]"));
  expect(tools.copyUrl).toHaveBeenCalledTimes(1);
  expect(tools.copyAid).toHaveBeenCalledTimes(1);
});

test("圖片牆預設收著（不下載）；展開才畫縮圖，點縮圖 → jumpTo(row)", () => {
  const tools = fakeTools({});
  render(<ArticleTools pttchrome={{ articleTools: tools }} />);
  const toggle = q("[data-tools-images-toggle]");
  expect(toggle.textContent).toContain("2");
  expect(q("[data-tools-images]")).toBeNull();
  expect(document.querySelectorAll("#" + ARTICLE_TOOLS_ID + " img")).toHaveLength(0);
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(q('[data-tools-image="9"]'));
  expect(tools.jumpTo).toHaveBeenCalledWith(9);
});

test("縮圖候選依序試，全部失敗 ⇒ 整格收掉", () => {
  const tools = fakeTools({});
  render(<ArticleTools pttchrome={{ articleTools: tools }} />);
  fireEvent.click(q("[data-tools-images-toggle]"));
  const img = () => q('[data-tools-image="4"] img');
  expect(img().getAttribute("src")).toBe(GIF + "#a1");
  fireEvent.error(img());
  expect(img().getAttribute("src")).toBe(GIF + "#a2");
  fireEvent.error(img());
  expect(q('[data-tools-image="4"]')).toBeNull();
  expect(q('[data-tools-image="9"]')).not.toBeNull();
});

test("關掉自動載入 ⇒ 展開圖片牆也不載縮圖，點了照樣捲過去；在文章裡開了那張才換成縮圖", () => {
  setAutoLoadImages(false);
  try {
    const tools = fakeTools({});
    render(<ArticleTools pttchrome={{ articleTools: tools }} />);
    fireEvent.click(q("[data-tools-images-toggle]"));
    expect(document.querySelectorAll("[data-tools-images] img")).toHaveLength(0);
    expect(q('[data-tools-image="4"]').textContent).toBe("圖");
    fireEvent.click(q('[data-tools-image="4"]'));
    expect(tools.jumpTo).toHaveBeenCalledWith(4);
    act(() => unlockImage("https://example.com/a.jpg"));
    expect(q('[data-tools-image="4"] img').getAttribute("src")).toBe(GIF + "#a1");
    expect(q('[data-tools-image="9"] img')).toBeNull();
  } finally {
    act(() => {
      resetImageUnlocks();
      setAutoLoadImages(true);
    });
  }
});

test("收起 → setCollapsed(true)；收起時只畫把手，把手 → setCollapsed(false)", () => {
  const tools = fakeTools({});
  render(<ArticleTools pttchrome={{ articleTools: tools }} />);
  fireEvent.click(q("[data-tools-collapse]"));
  expect(tools.setCollapsed).toHaveBeenCalledWith(true);
  act(() => tools.push({ collapsed: true }));
  expect(q("[data-tools-stats]")).toBeNull();
  fireEvent.click(q("[data-tools-expand]"));
  expect(tools.setCollapsed).toHaveBeenLastCalledWith(false);
});

test("mousedown 不搶焦點、滑鼠事件不外洩到 window", () => {
  render(<ArticleTools pttchrome={{ articleTools: fakeTools({}) }} />);
  const seen = [];
  const spy = (e) => seen.push(e.type);
  for (const t of ["mousedown", "mouseup", "click"]) window.addEventListener(t, spy);
  try {
    const btn = q('[data-tools-user="bob"]');
    const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    btn.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    fireEvent.mouseUp(btn);
    fireEvent.click(btn);
    const bg = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    root().dispatchEvent(bg);
    expect(bg.defaultPrevented).toBe(true);
    expect(seen).toEqual([]);
  } finally {
    for (const t of ["mousedown", "mouseup", "click"]) window.removeEventListener(t, spy);
  }
});

test("isArticleToolsTarget：側欄裡的節點才算", () => {
  render(<ArticleTools pttchrome={{ articleTools: fakeTools({}) }} />);
  expect(isArticleToolsTarget(q('[data-tools-user="bob"]'))).toBe(true);
  expect(isArticleToolsTarget(document.body)).toBe(false);
  expect(isArticleToolsTarget(null)).toBe(false);
});

describe("電腦版工具列併在最上面", () => {
  const GROUPS = desktopToolbarGroups({
    readLater: { current: true },
    share: { chips: true },
    longPush: true,
    commandPalette: true,
  });
  function fakeToolbar(state) {
    const fns = new Set();
    const bar = {
      state: { mode: "off", sidePanel: true, groups: GROUPS, ...state },
      onChange: (fn) => (fns.add(fn), fn(bar.state), () => fns.delete(fn)),
      push(patch) {
        bar.state = { ...bar.state, ...patch };
        fns.forEach((fn) => fn(bar.state));
      },
      run: vi.fn(),
    };
    return bar;
  }
  const mount = (state) => {
    const desktopToolbar = fakeToolbar(state);
    render(<ArticleTools pttchrome={{ articleTools: fakeTools(), desktopToolbar }} />);
    return desktopToolbar;
  };
  const cells = () =>
    [...document.querySelectorAll(".toolsToolbarItem")].map(
      (n) => n.getAttribute("data-toolbar-item") || n.getAttribute("data-toolbar-chip"),
    );

  test("在標題列與內容之間，照 groups 分組；按下走 run；工具列關掉就沒有這一排", () => {
    const bar = mount();
    expect(q(".toolsToolbar").previousElementSibling.className).toBe("toolsHeader");
    expect(q(".toolsToolbar").nextElementSibling.className).toBe("toolsBody");
    expect(document.querySelectorAll(".toolsToolbarGroup").length).toBe(2);
    expect(cells()).toEqual(["readLater", "share", "longPush", "commandPalette", "settings"]);
    expect(fireEvent.mouseDown(q('[data-toolbar-item="readLater"]'))).toBe(false);
    fireEvent.click(q('[data-toolbar-item="readLater"]'));
    expect(bar.run.mock.calls).toEqual([["readLater"]]);
    act(() => bar.push({ sidePanel: false, groups: [] }));
    expect(q(".toolsToolbar")).toBeNull();
  });

  test("分享原地換成三種格式；選完留著，滑鼠離開、點外面、Esc 才收，Esc 不送進 PTT", () => {
    const bar = mount();
    const open = () => fireEvent.click(q('[data-toolbar-item="share"]'));
    open();
    expect(bar.run).not.toHaveBeenCalled();
    expect(cells()).toEqual([
      "readLater",
      "copyArticlePttUrl",
      "copyArticleCode",
      "copyArticleLink",
      "longPush",
      "commandPalette",
      "settings",
    ]);
    fireEvent.click(q('[data-toolbar-chip="copyArticleCode"]'));
    expect(bar.run.mock.calls).toEqual([["share", "copyArticleCode"]]);
    expect(q("[data-toolbar-chip]")).not.toBeNull();
    fireEvent.mouseLeave(q(".toolsToolbar"));
    expect(q("[data-toolbar-chip]")).toBeNull();
    open();
    fireEvent.mouseDown(document.body);
    expect(q("[data-toolbar-chip]")).toBeNull();
    open();
    const leaked = vi.fn();
    document.body.addEventListener("keydown", leaked);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(q("[data-toolbar-chip]")).toBeNull();
    fireEvent.keyDown(document.body, { key: "Escape" });
    document.body.removeEventListener("keydown", leaked);
    expect(leaked).toHaveBeenCalledTimes(1);
  });

  test("展開著時「分享」自己消失（斷線、瀏覽器上一頁）⇒ 下一個 Esc 照常送；項目回來時是收起的", () => {
    const bar = mount();
    fireEvent.click(q('[data-toolbar-item="share"]'));
    act(() => bar.push({ groups: desktopToolbarGroups({ markAllRead: true }) }));
    const leaked = vi.fn();
    document.body.addEventListener("keydown", leaked);
    fireEvent.keyDown(document.body, { key: "Escape" });
    document.body.removeEventListener("keydown", leaked);
    expect(leaked).toHaveBeenCalledTimes(1);
    act(() => bar.push({ groups: GROUPS }));
    expect(cells()).toContain("share");
  });
});

describe("整理留言（js/comment_digest.js）", () => {
  const mount = (state) => {
    const listeners = new Set();
    const digest = {
      state: { available: true, status: "idle", reason: null, points: null, total: 0, used: 0, complete: true, ...state },
      onChange: (fn) => (listeners.add(fn), () => listeners.delete(fn)),
      push: (patch) => {
        digest.state = { ...digest.state, ...patch };
        listeners.forEach((fn) => fn(digest.state));
      },
      start: vi.fn(),
      close: vi.fn(),
      jumpTo: vi.fn(),
    };
    render(<ArticleTools pttchrome={{ articleTools: fakeTools(), commentDigest: digest }} />);
    return digest;
  };
  const box = () => q("[data-tools-digest]");

  test("不能用就沒有按鈕；能用才出現，按了開始", () => {
    const d = mount({ available: false });
    expect(q("[data-tools-digest-start]")).toBeNull();
    act(() => d.push({ available: true }));
    fireEvent.click(q("[data-tools-digest-start]"));
    expect(d.start).toHaveBeenCalledTimes(1);
    expect(box()).toBeNull();
  });

  test("進行中 ⇒ 只有「停止」", () => {
    const d = mount({ status: "running", total: 412 });
    expect(box().textContent).toContain("412");
    expect(q("[data-tools-digest-close]")).toBeNull();
    fireEvent.click(q('[data-tools-digest-action="stop"]'));
    expect(d.close).toHaveBeenCalledTimes(1);
  });

  test("完成 ⇒ 看了幾則、每點的樓號點得到、固定寫可能有錯；模型寫的字當純文字", () => {
    const d = mount({
      status: "done",
      total: 412,
      used: 150,
      complete: false,
      points: [
        { text: '<img src=x onerror="alert(1)"> 更新後就好了', floors: [{ floor: 23, row: 40 }, { floor: 57, row: 80 }] },
        { text: "已經退貨", floors: [{ floor: 301, row: 330 }] },
      ],
    });
    expect(box().textContent).toContain(i18n("digest_usedSome").replace("{total}", "412").replace("{used}", "150"));
    expect(box().textContent).toContain(i18n("digest_partial"));
    expect(box().textContent).toContain(i18n("digest_note"));
    expect(box().textContent).toContain('<img src=x onerror="alert(1)">');
    expect(box().querySelector("img")).toBeNull();
    fireEvent.click(q('[data-tools-digest-row="80"]'));
    expect(d.jumpTo.mock.calls).toEqual([[80]]);
    fireEvent.click(q('[data-tools-digest-action="again"]'));
    expect(d.start).toHaveBeenCalledWith(true);
    fireEvent.click(q("[data-tools-digest-close]"));
    expect(d.close).toHaveBeenCalledTimes(1);
    act(() => d.push({ used: 412, complete: true }));
    expect(box().textContent).toContain(i18n("digest_usedAll").replace("{total}", "412"));
    expect(box().textContent).not.toContain(i18n("digest_partial"));
  });

  test.each(["none", "reading", "empty"])("做不出來（%s）⇒ 說原因，可以再試或關掉", (reason) => {
    mount({ status: "failed", reason });
    expect(box().textContent).toContain(i18n("digest_failed_" + reason));
    expect(q('[data-tools-digest-action="again"]')).not.toBeNull();
    expect(q("[data-tools-digest-close]")).not.toBeNull();
  });
});
