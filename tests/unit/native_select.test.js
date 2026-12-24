// @unit-env browser
// real-input: tests/e2e/android/native_select.android.spec.js
// Android App 的原生選字（src/js/native_select.js，docs/mobile.md「App 長按選字」）：
// 長按哪裡放行給系統選字、選字列上放哪些快速搜尋、系統複製的文字。
// 真長按、真的選字列在 Android 模擬器 e2e。
import mainCss from "../../src/css/main.css?raw";
import activity from "../../android/app/src/main/java/io/github/abccbaandy/pttchrome/MainActivity.kt?raw";
import nativeView from "../../android/app/src/main/java/io/github/abccbaandy/pttchrome/SelectionWebView.kt?raw";
import {
  articleTextRegion,
  installNativeSelectMenu,
  longPressSelects,
  nativeSelectEnabled,
  selectActionUrl,
  selectMenuItems,
} from "../../src/js/native_select";
import { contextMenuDisposition } from "../../src/js/context_menu_items";
import { DEFAULT_PREFS, NATIVE_SAFE_MODE_KEYS } from "../../src/js/pref_storage";
import { cleanSelectionText } from "../../src/js/string_util";
import { buildQuoteFold, systemCopyText } from "../../src/render/quote_fold";

const PREF_KEY = "pttchrome.pref.v1";
const NBSP = String.fromCharCode(0xa0);
const custom = (id, name, over = {}) => ({
  id,
  name,
  urlTemplate: `https://${id}.example/?q=%s`,
  match: "any",
  enabled: true,
  ...over,
});
const VALUES = {
  ...DEFAULT_PREFS,
  quickSearchCustom: [
    custom("c1", "維基百科"),
    custom("c2", "名字很長很長的自訂搜尋網站"),
    custom("c3", "關掉的", { enabled: false }),
  ],
};
const ids = (items) => items.map((i) => i.id);

function select(node, start = 0, end = node.childNodes.length) {
  const r = document.createRange();
  r.setStart(node, start);
  r.setEnd(node, end);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(r);
  return sel;
}

afterEach(() => {
  window.getSelection().removeAllRanges();
  document.body.innerHTML = "";
  document.body.className = "";
  delete window.__PTT_ANDROID__;
  delete window.PttAndroid;
  delete window.pttSelectAction;
});

describe("手指下是什麼（articleTextRegion）", () => {
  const mount = () => {
    document.body.innerHTML = `
      <div id="mainContainer">
        <span type="bbsrow"><div><span data-type="bbsline" data-row="1"><i id="body">內文</i>
          <a href="https://a.example"><i id="link">連結</i></a>
          <button data-own-contextmenu><i id="own">開圖</i></button></span></div></span>
        <span type="bbsrow" class="commentCard" data-pusher="abc"><div data-type="bbsline"><i id="comment">推文</i></div></span>
        <span type="bbsrow" class="commentCardCont" data-pusher="abc" data-pusher-cont="abc"><div data-type="bbsline"><i id="cont">續行</i></div></span>
        <div id="gap"></div>
      </div>
      <div class="mobileToolbarBar"><i id="bar">推文</i></div>`;
  };
  const at = (id, reflow = true) => articleTextRegion(document.getElementById(id), { reflow });

  test("內文／推文分開；連結、自己處理長按的按鈕、列外空白、工具列都不是文章文字", () => {
    mount();
    expect(at("body")).toBe("body");
    expect(at("comment")).toBe("comment");
    expect(at("cont")).toBe("comment");
    for (const id of ["link", "own", "gap", "bar"]) expect(at(id), id).toBeNull();
    expect(articleTextRegion(null, { reflow: true })).toBeNull();
  });

  test("不是好讀文章的換行版面（列表、原生 24 列）⇒ 都不算", () => {
    mount();
    expect(at("body", false)).toBeNull();
  });
});

describe("要不要放行給系統選字（longPressSelects）", () => {
  const press = { enabled: true, touch: true, hasSelection: true, region: "body" };
  test("長按內文選到字 ⇒ 放行；推文、連結等其他地方 ⇒ 照舊", () => {
    expect(longPressSelects(press)).toBe(true);
    expect(longPressSelects({ ...press, region: "comment" })).toBe(false);
    expect(longPressSelects({ ...press, region: null })).toBe(false);
  });
  test("沒選到字（空白處）、開關關著 ⇒ 照舊", () => {
    expect(longPressSelects({ ...press, hasSelection: false })).toBe(false);
    expect(longPressSelects({ ...press, enabled: false })).toBe(false);
  });
  test("拖完把手補發的那次（不是觸控）：還有選取就放行，落在推文上也一樣", () => {
    expect(longPressSelects({ ...press, touch: false, region: "comment" })).toBe(true);
    expect(longPressSelects({ ...press, touch: false, region: null })).toBe(true);
    expect(longPressSelects({ ...press, touch: false, hasSelection: false })).toBe(false);
  });
  test("contextMenuDisposition：放行＝native；桌機版面不算；右鍵滾輪與自己處理的元素仍先判", () => {
    expect(contextMenuDisposition({ mobile: true, nativeSelect: true })).toBe("native");
    expect(contextMenuDisposition({ mobile: true, nativeSelect: false })).toBe("menu");
    expect(contextMenuDisposition({ mobile: false, nativeSelect: true })).toBe("menu");
    expect(contextMenuDisposition({ mobile: true, nativeSelect: true, doDOMMouseScroll: true })).toBe("swallow");
    expect(contextMenuDisposition({ mobile: true, nativeSelect: true, ownTarget: true })).toBe("own");
  });
});

describe("選字列的項目", () => {
  test("照設定的順序；關掉的不放；只收數字的選到數字才放", () => {
    expect(ids(selectMenuItems(VALUES, "黃仁勳"))).toEqual(["google", "c1", "c2"]);
    expect(ids(selectMenuItems(VALUES, " 2030 "))).toEqual(["google", "pixiv-user", "pixiv-artwork", "c1", "c2"]);
    expect(selectMenuItems(VALUES, "黃仁勳")[1]).toEqual({ id: "c1", title: "維基百科" });
  });
  test("還沒選字 ⇒ 給一般文字那一份（選字列打開前就要在原生那邊）", () => {
    expect(selectMenuItems(VALUES, "")).toEqual(selectMenuItems(VALUES, "黃仁勳"));
  });
  test("全部關掉 ⇒ 空清單", () => {
    expect(selectMenuItems({ quickSearchDisabled: ["google", "pixiv-user", "pixiv-artwork"] }, "字")).toEqual([]);
  });
  test("按下去開的網址：換行與補位空白收乾淨；認不得的項目、沒有字 ⇒ null", () => {
    expect(selectActionUrl(VALUES, "google", `SK${NBSP}海力士${NBSP}${NBSP}\n正式 `)).toBe(
      "https://www.google.com/search?q=" + encodeURIComponent("SK 海力士 正式"),
    );
    expect(selectActionUrl(VALUES, "nope", "字")).toBeNull();
    expect(selectActionUrl(VALUES, "pixiv-user", "字")).toBeNull();
    expect(selectActionUrl(VALUES, "google", "  \n ")).toBeNull();
  });
});

describe("推給原生（bridge 'selectMenu'）", () => {
  const install = (extra) => {
    const sent = [];
    window.__PTT_ANDROID__ = Object.freeze({ version: "1", ...extra });
    window.PttAndroid = { postMessage: (s) => sent.push(JSON.parse(s)), addEventListener: () => {} };
    return sent;
  };
  const menus = (sent) => sent.filter((m) => m.op === "selectMenu").map((m) => ids(m.items));
  const store = (values) => localStorage.setItem(PREF_KEY, JSON.stringify({ values }));
  let win;
  let fire;
  let text;
  beforeEach(() => {
    localStorage.clear();
    text = "";
    fire = () => {};
    win = {
      getSelection: () => ({ toString: () => text }),
      document: { addEventListener: (type, fn) => type === "selectionchange" && (fire = fn) },
    };
  });
  afterEach(() => localStorage.clear());

  test("舊 App（沒有旗標）、瀏覽器 ⇒ 什麼都不做，長按內文也照舊", () => {
    const sent = install({ fetchOg: true });
    installNativeSelectMenu({ win, readText: () => "字" }).refresh();
    expect(sent).toEqual([]);
    expect(win.pttSelectAction).toBeUndefined();
    expect(nativeSelectEnabled(DEFAULT_PREFS)).toBe(false);
  });

  test("開站先推一份；選到數字、換設定才再推；清單沒變不重推", () => {
    const sent = install({ selectMenu: true });
    const menu = installNativeSelectMenu({ win, readText: () => text });
    expect(menus(sent)).toEqual([["google"]]);
    text = "黃仁勳";
    fire();
    expect(menus(sent)).toHaveLength(1);
    text = "2030";
    fire();
    expect(menus(sent)[1]).toEqual(["google", "pixiv-user", "pixiv-artwork"]);
    text = "";
    fire();
    expect(menus(sent)[2]).toEqual(["google"]);
    store({ quickSearchCustom: VALUES.quickSearchCustom });
    menu.refresh();
    expect(menus(sent)[3]).toEqual(["google", "c1", "c2"]);
    text = "黃仁勳";
    expect(win.pttSelectAction("c1")).toBe("https://c1.example/?q=" + encodeURIComponent("黃仁勳"));
  });

  test("開關：預設開、只決定長按開誰（不進安全模式清單）", () => {
    install({ selectMenu: true });
    expect(DEFAULT_PREFS.appLongPressSelect).toBe(true);
    expect(nativeSelectEnabled(DEFAULT_PREFS)).toBe(true);
    expect(nativeSelectEnabled({ appLongPressSelect: false })).toBe(false);
    expect(NATIVE_SAFE_MODE_KEYS).not.toContain("appLongPressSelect");
  });

  test("原生端：宣告了 selectMenu 就要有分支；選字列的 callback 真的有包", () => {
    expect(activity).toMatch(/\.put\("selectMenu",\s*true\)/);
    expect(activity).toMatch(/"selectMenu"\s*->\s*\{\s*wv\.setMenuItems\(/);
    expect(nativeView).toMatch(/super\.startActionMode\(Wrapped\(callback\), type\)/);
    // 不先清掉的話，選字列每次重整就多一份「複製、分享…」。
    expect(nativeView).toMatch(/menu\.clear\(\)[\s\S]*?inner\.onPrepareActionMode/);
  });
});

describe("系統複製的文字", () => {
  const mountRows = () => {
    document.body.innerHTML = '<div id="mainContainer"></div><p id="out">外面  </p>';
    const root = document.getElementById("mainContainer");
    root.style.whiteSpace = "pre-wrap";
    const add = (text, inner = root) => {
      const row = document.createElement("span");
      row.style.display = "block";
      row.textContent = text;
      inner.appendChild(row);
      return row;
    };
    add("第一行" + NBSP.repeat(6));
    add(NBSP.repeat(8));
    add(`${NBSP}${NBSP}縮排${NBSP}中間${NBSP.repeat(4)}`);
    return { root, add };
  };

  test("cleanSelectionText：每行後面的空白去掉，行首縮排、字中間的空白、空行都留著", () => {
    expect(cleanSelectionText(`甲${NBSP}${NBSP}\n${NBSP}\n${NBSP}乙${NBSP}丙　 `)).toBe("甲\n\n 乙 丙");
  });

  test("手機：跨行選取不帶補位空白；選在別的地方 ⇒ 照原生", () => {
    const { root } = mountRows();
    expect(systemCopyText(select(root), root, true).trim()).toBe("第一行\n\n  縮排 中間");
    expect(systemCopyText(select(document.getElementById("out")), root, true)).toBeNull();
  });

  test("桌機照原生（沒碰到收起的引言就不改寫）；手機碰到收起段一樣拿得到全文", () => {
    const { root, add } = mountRows();
    expect(systemCopyText(select(root), root, false)).toBeNull();
    const row = document.createElement("span");
    row.textContent = `: 收起的字${NBSP.repeat(3)}`;
    root.appendChild(buildQuoteFold(row, "k", null));
    add("最後一行  ");
    const text = systemCopyText(select(root), root, true);
    expect(text).toContain(": 收起的字");
    expect(text).not.toMatch(/[ \u00a0]\n/);
  });
});

test("選到的字：手機版面藍底白字（系統預設是藍底配深灰字）", () => {
  const style = document.createElement("style");
  style.textContent = mainCss;
  document.head.appendChild(style);
  try {
    document.body.className = "mobile-layout";
    document.body.innerHTML = '<div id="mainContainer"><span id="t" class="q8">內文</span></div>';
    const cs = getComputedStyle(document.getElementById("t"), "::selection");
    expect(cs.color).toBe("rgb(255, 255, 255)");
    expect(cs.backgroundColor).toBe("rgba(25, 113, 194, 0.99)");
  } finally {
    style.remove();
  }
});
