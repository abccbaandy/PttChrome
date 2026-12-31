// @unit-env browser
// real-input: tests/e2e/offline/context_menu_icons.offline.spec.js
//   （真右鍵開選單量版面；本檔手捏的 click 只用來打開「更多」）
// 動作 → 圖示的共用表（src/components/action_icons.js）。鎖：
//  1. 右鍵／長按選單的每個項目都在表裡（沒有合適圖示的明寫 null），新增項目忘了配圖示會紅；
//  2. 桌機右鍵選單與手機「更多」的同一個動作，畫出來的是同一個圖示；
//  3. 右鍵選單有沒有圖示、一行還兩行，文字左緣都對齊；圖示 16px、淡色。
import mantineCss from "@mantine/core/styles.css?raw";
import entriesSrc from "../../src/components/ContextMenu/context_menu_entries.js?raw";
import { render, fireEvent } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import DropdownMenu, {
  MenuIcon,
} from "../../src/components/ContextMenu/DropdownMenu";
import { buildContextMenuEntries } from "../../src/components/ContextMenu/context_menu_entries";
import { MobileToolbar } from "../../src/components/MobileToolbar";
import { ACTION_ICONS, actionIcon } from "../../src/components/action_icons";
import { setupI18n } from "../../src/js/i18n";
import { readValuesWithDefault, writeValues } from "../../src/js/pref_storage";

let style;
beforeAll(() => {
  setupI18n();
  // 要真版面：Mantine 的樣式排在最前面，元件自己的 CSS 才蓋得過它（同 app 的順序）。
  style = document.createElement("style");
  style.textContent = mantineCss;
  document.head.prepend(style);
});
afterAll(() => style.remove());
afterEach(() => window.localStorage.clear());

const noop = () => {};
// 桌機右鍵選單盡量全開（互斥的由 VARIANTS 補）。
const ALL_ON = {
  open: true,
  onHide: noop,
  pageX: 10,
  pageY: 10,
  normalEnabled: true,
  selEnabled: true,
  urlEnabled: true,
  authorBlacklistId: "someone",
  followEnabled: true,
  titleBlacklistText: "[公告] 標題",
  markReadTarget: { num: 1 },
  boardMarkReadTarget: { name: "movie" },
  boardFavTarget: { name: "movie" },
  markAllReadEnabled: true,
  replyCommentTarget: "someone",
  commentFilterTarget: { pusher: "someone", op: "poster" },
  quickSearchItems: [{ id: "google", name: "Google", url: "https://g/?q=%s" }],
  quickSearchQuery: "abc",
  contextArticle: { board: "movie", aid: "1gIeu-3A" },
  readLaterTarget: { saved: false, current: true },
  saveLocalEnabled: true,
  articleLinkEnabled: true,
  articleLinkRow: true,
  longPushEnabled: true,
  composeEnabled: true,
  editPostEnabled: true,
  userCardEnabled: true,
  mailThreadTarget: "someone",
  inputHelperEnabled: true,
  liveArticleHelperEnabled: true,
  imageUploadEnabled: true,
  commandPaletteEnabled: true,
  commandPaletteKey: "F4",
  previews: {
    copyLinkUrl: "https://i.imgur.com/Pn3XurX.jpeg",
    copyArticlePttUrl: "https://www.ptt.cc/bbs/movie/M.1783270974.A.0CA.html",
  },
  onMenuSelect: noop,
  onTitleBlacklistClick: noop,
  onQuickSearchSelect: noop,
  onLongPushClick: noop,
  onInputHelperClick: noop,
  onLiveArticleHelperClick: noop,
  onCommandPaletteClick: noop,
  onSettingsClick: noop,
};
const VARIANTS = [
  ALL_ON,
  {
    ...ALL_ON,
    authorFollowExists: true,
    titleFollowKeyword: "公告",
    commentFilterTarget: { active: true },
    readLaterTarget: { saved: true, current: true },
    articleLinkRow: false,
  },
];

const renderMenu = (props) =>
  render(
    <MantineProvider>
      <DropdownMenu {...props} />
    </MantineProvider>,
  );
// 選單的每一列（不含分隔線與「複製本篇連結」裡的小鈕），順序＝entries 的順序。
const menuRows = () => [
  ...document.querySelectorAll(
    ".DropdownMenu .mantine-Menu-item:not(.DropdownMenu__chip), .DropdownMenu__chipRow",
  ),
];
// { 動作 key: 那一列圖示的 SVG 內容 }（沒有圖示是 null）。
const desktopIcons = (props) => {
  const { unmount } = renderMenu(props);
  const entries = buildContextMenuEntries(props).filter(
    (e) => e.type !== "divider",
  );
  const rows = menuRows();
  expect(rows).toHaveLength(entries.length);
  const out = {};
  rows.forEach((row, i) => {
    const slots = row.querySelectorAll(".DropdownMenu__icon");
    expect(slots, entries[i].key).toHaveLength(1);
    const svg = slots[0].querySelector("svg");
    out[entries[i].key] = svg ? svg.innerHTML : null;
  });
  unmount();
  return out;
};

describe("表", () => {
  test("右鍵／長按選單的每個項目都在表裡（沒有圖示要明寫 null）", () => {
    // 直接讀原始碼裡的 key：新項目不管靠哪個旗標出現都漏不掉。
    const keys = [...entriesSrc.matchAll(/\bitem\(\s*"(\w+)"/g)].map((m) => m[1]);
    for (const p of VARIANTS)
      for (const e of buildContextMenuEntries(p))
        if (e.type !== "divider" && !e.key.startsWith("qs-")) keys.push(e.key);
    expect(new Set(keys).size).toBeGreaterThan(30);
    const missing = [...new Set(keys)].filter((k) => !(k in ACTION_ICONS));
    expect(missing, "src/components/action_icons.js 要補").toEqual([]);
  });

  test("表裡的圖示都真的存在（import 名稱打錯會是 undefined）", () => {
    for (const [k, Icon] of Object.entries(ACTION_ICONS))
      expect(Icon, k).not.toBeUndefined();
  });

  test("快速搜尋（使用者自訂的也算）一律同一個圖示；不認得的動作沒有圖示", () => {
    expect(actionIcon("qs-google")).toBeTruthy();
    expect(actionIcon("qs-custom-1")).toBe(actionIcon("qs-google"));
    expect(actionIcon("noSuchAction")).toBeNull();
  });
});

describe("桌機右鍵選單 ↔ 手機「更多」", () => {
  // 「更多」全開一次，收 { 動作 key: 圖示的 SVG 內容 }（data-key 去掉開頭的 __）。
  const mobileIcons = async (saved) => {
    writeValues({ ...readValuesWithDefault(), enableImageUpload: true });
    const core = {
      mobile: true,
      view: { sendKeyAsUser: noop },
      setModalOpen: noop,
      registerSheetDismiss: () => noop,
      setMobileKeysPanelInset: noop,
      onMobileChange: () => noop,
      onScreenContextChange: (fn) => {
        fn({ push: true, share: true, contentTools: true, markAllRead: true, search: [] });
        return noop;
      },
      savedArticles: { canSave: () => true },
      imageUpload: {},
    };
    const { unmount } = render(
      <MantineProvider>
        <MobileToolbar
          pttchrome={core}
          queryMoreTools={() => ({
            readLater: { board: "movie", aid: "1abc", title: "t", saved, current: true },
            longPush: true,
            inputHelper: true,
            liveArticleHelper: true,
            commandPalette: true,
          })}
          onMoreTool={noop}
        />
      </MantineProvider>,
    );
    fireEvent.click(document.querySelector('[data-key="__more"]'));
    await vi.waitFor(
      () => expect(document.querySelector('[data-panel="more"]')).not.toBeNull(),
      { timeout: 5000 },
    );
    const out = {};
    for (const el of document.querySelectorAll('[data-panel="more"] [data-key^="__"]')) {
      const svg = el.querySelector("svg");
      const key = el.dataset.key.slice(2);
      // 「稍後閱讀」已收過時是同一格換成「移除」，桌機是另一個 key。
      if (svg) out[key === "readLater" && saved ? "removeReadLater" : key] = svg.innerHTML;
    }
    unmount();
    return out;
  };

  test("同一個動作畫出來是同一個圖示", async () => {
    const desktop = Object.assign({}, ...VARIANTS.map(desktopIcons));
    const mobile = { ...(await mobileIcons(false)), ...(await mobileIcons(true)) };
    const shared = Object.keys(desktop).filter((k) => k in mobile);
    // 前提：兩邊都有的動作真的都收到了（不然下面是假綠）。
    expect(shared.sort()).toEqual(
      [
        "markAllRead",
        "readLater",
        "removeReadLater",
        "longPush",
        "saveLocal",
        "selectAll",
        "uploadImage",
        "uploadHistory",
        "paste",
        "commandPalette",
        "inputHelper",
        "liveArticleHelper",
        "settings",
      ].sort(),
    );
    for (const k of shared) {
      expect(desktop[k], k).toBeTruthy();
      expect(desktop[k], k).toBe(mobile[k]);
    }
  });
});

describe("右鍵選單的版面", () => {
  test("文字左緣全部對齊，圖示 16px、淡色、在文字左邊", () => {
    renderMenu(ALL_ON);
    const rows = menuRows();
    expect(rows.length).toBeGreaterThan(20);
    // 前提：三種列都有（一行、兩行帶預覽、「複製本篇連結」一列三顆）。
    expect(document.querySelector(".DropdownMenu__WithPreview")).not.toBeNull();
    expect(document.querySelector(".DropdownMenu__chipRow")).not.toBeNull();
    const lefts = rows.map(
      (row) =>
        row
          .querySelector(".mantine-Menu-itemLabel, .DropdownMenu__chipHead")
          .getBoundingClientRect().left,
    );
    rows.forEach((row, i) => {
      expect(Math.abs(lefts[i] - lefts[0]), row.textContent).toBeLessThan(0.5);
      const svg = row.querySelector(".DropdownMenu__icon svg");
      const r = svg.getBoundingClientRect();
      expect(r.width, row.textContent).toBeCloseTo(16, 0);
      expect(r.height, row.textContent).toBeCloseTo(16, 0);
      expect(r.right, row.textContent).toBeLessThan(lefts[i]);
      // 圖示色＝預覽行那種淡色，不是文字色。
      expect(getComputedStyle(svg).color).toBe(
        getComputedStyle(document.querySelector(".DropdownMenu__preview")).color,
      );
      // 圖示是裝飾：項目的無障礙名稱只有文字。
      expect(svg.closest('[aria-hidden="true"]')).not.toBeNull();
    });
  });

  test("沒有圖示的動作留同寬空位", () => {
    render(
      <MantineProvider>
        <MenuIcon action="noSuchAction" />
        <MenuIcon action="settings" />
      </MantineProvider>,
    );
    const [blank, withIcon] = document.querySelectorAll(".DropdownMenu__icon");
    expect(blank.querySelector("svg")).toBeNull();
    expect(withIcon.querySelector("svg")).not.toBeNull();
    expect(blank.getBoundingClientRect().width).toBe(16);
    expect(withIcon.getBoundingClientRect().width).toBe(16);
  });
});
