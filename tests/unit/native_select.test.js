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
  selectModeHidden,
  selectedComment,
} from "../../src/js/native_select";
import { i18n, setupI18n } from "../../src/js/i18n";
import { buildCommentCard, commentCardRegions } from "../../src/render/comment_card";
import { row, seg } from "./helpers/screen_fixtures";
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

beforeAll(() => setupI18n());

// 真的推文卡片（標頭一行＋內容）。
function commentCard(text) {
  const chars = row(seg(`推 someone: ${text}`), seg("            1.2.3.4 06/14 12:05"));
  return buildCommentCard({
    chars,
    regions: commentCardRegions(chars),
    row: 9,
    forceWidth: 20,
    pusher: "someone",
    pusherContentCol: 12,
  }).node;
}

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
        <span type="bbsrow" class="commentCard"><div data-type="bbsline"><i id="angel">小天使推文</i></div></span>
        <span type="bbsrow" data-pusher="abc"><div data-type="bbsline"><i id="plain">不排成卡片的推文</i></div></span>
        <span type="bbsrow" class="commentCard commentCardCont" data-pusher="abc" data-pusher-cont="abc"><div data-type="bbsline"><i id="cont">續行</i></div></span>
        <span type="bbsrow" class="articleMeta articleMeta--author"><span data-type="bbsline"><i id="author">e2ealice</i></span></span>
        <span type="bbsrow" class="articleMeta articleMeta--title"><span data-type="bbsline"><i id="title">標題</i></span></span>
        <div id="gap"></div>
      </div>
      <div class="mobileToolbarBar"><i id="bar">推文</i></div>`;
  };
  const at = (id, reflow = true) => articleTextRegion(document.getElementById(id), { reflow });

  test("內文／推文分開；連結、自己處理長按的按鈕、列外空白、工具列都不是文章文字", () => {
    mount();
    expect(at("body")).toBe("body");
    expect(at("comment")).toBe("comment");
    expect(at("title")).toBe("body");
    expect(at("author")).toBe("author"); // 長按檔頭的作者是開選單
    for (const id of ["cont", "angel", "plain"]) expect(at(id), id).toBe("comment");
    for (const id of ["link", "own", "gap", "bar"]) expect(at(id), id).toBeNull();
    expect(articleTextRegion(null, { reflow: true })).toBeNull();
  });

  test("推文卡片：帳號、時間那一行是標頭，不是推文的字", () => {
    mount();
    const card = commentCard("abc");
    document.getElementById("gap").before(card);
    const region = (sel) => articleTextRegion(card.querySelector(sel), { reflow: true });
    for (const sel of [".commentCardId", ".commentCardTime", ".commentCardHead"]) expect(region(sel), sel).toBe("commentHead");
    expect(region(".commentCardText [data-type=bbsline]")).toBe("comment");
  });

  test("不是好讀文章的換行版面（列表、原生 24 列）⇒ 都不算", () => {
    mount();
    expect(at("body", false)).toBeNull();
  });
});

describe("選到的是哪一則推文（selectedComment）", () => {
  const range = (a, ao, b, bo) => {
    const r = document.createRange();
    r.setStart(a, ao);
    r.setEnd(b, bo);
    return r;
  };
  let body, first, second, link;
  beforeEach(() => {
    document.body.innerHTML = `<div id="mainContainer"><p id="b">內文</p>
      <span class="commentCard" data-pusher="a"><i id="c1">第一則</i></span><span class="commentCard" data-pusher="b"><i
        id="c2">第二則<a href="#"><b id="l">連結</b></a></i></span></div>`;
    [body, first, second, link] = ["b", "c1", "c2", "l"].map((id) => document.getElementById(id).firstChild);
  });

  test("整段在推文裡 ⇒ 起點那一則；跨好幾則也是", () => {
    expect(selectedComment(range(first, 1, first, 2)).id).toBe("c1");
    expect(selectedComment(range(first, 1, second, 2)).id).toBe("c1");
    expect(selectedComment(range(second.parentNode, 0, second, 2)).id).toBe("c2");
  });
  test("有一端在內文、沒有選取 ⇒ null", () => {
    expect(selectedComment(range(body, 0, first, 2))).toBeNull();
    expect(selectedComment(range(first, 1, first, 1))).toBeNull();
    expect(selectedComment(null)).toBeNull();
  });
  test("起點在連結裡 ⇒ 拿連結外面那一層，不會開成連結的選單", () => {
    expect(selectedComment(range(link, 0, link, 1)).id).toBe("c2");
  });
});

describe("「更多」要不要拿掉選取模式（selectModeHidden）", () => {
  const core = (view, over = {}) => ({ view, mobileSelectMode: false, selectTextPage: { enabled: () => true }, ...over });
  const app = (flags) => {
    window.__PTT_ANDROID__ = Object.freeze(flags);
    window.PttAndroid = { postMessage: () => {}, addEventListener: () => {} };
  };
  beforeEach(() => localStorage.clear());
  afterEach(() => localStorage.clear());

  test("App：好讀文章與列表卡片拿掉；其他畫面（選單、終端機原樣）留著", () => {
    app({ selectMenu: true });
    expect(selectModeHidden(core({ reflow: true }))).toBe(true);
    expect(selectModeHidden(core({ listCards: true }))).toBe(true);
    expect(selectModeHidden(core({ menuCards: true }))).toBe(false);
    expect(selectModeHidden(core({}))).toBe(false);
  });
  test("模式正開著、列表沒有「選取文字」可用 ⇒ 留著", () => {
    app({ selectMenu: true });
    expect(selectModeHidden(core({ reflow: true }, { mobileSelectMode: true }))).toBe(false);
    expect(selectModeHidden(core({ listCards: true }, { selectTextPage: { enabled: () => false } }))).toBe(false);
  });
  test("手機瀏覽器、舊版 App、開關關掉 ⇒ 留著", () => {
    expect(selectModeHidden(core({ reflow: true }))).toBe(false);
    app({ fetchOg: true });
    expect(selectModeHidden(core({ reflow: true }))).toBe(false);
    app({ selectMenu: true });
    localStorage.setItem(PREF_KEY, JSON.stringify({ values: { appLongPressSelect: false } }));
    expect(selectModeHidden(core({ reflow: true }))).toBe(false);
  });
});

describe("要不要放行給系統選字（longPressSelects）", () => {
  const press = { enabled: true, touch: true, hasSelection: true, region: "body" };
  test("長按內文、推文選到字 ⇒ 放行；推文的帳號那一行、連結等其他地方 ⇒ 開我們的選單", () => {
    expect(longPressSelects(press)).toBe(true);
    expect(longPressSelects({ ...press, region: "comment" })).toBe(true);
    expect(longPressSelects({ ...press, region: "commentHead" })).toBe(false);
    expect(longPressSelects({ ...press, region: "author" })).toBe(false);
    expect(longPressSelects({ ...press, region: null })).toBe(false);
  });
  test("沒選到字（空白處）、開關關著 ⇒ 照舊", () => {
    expect(longPressSelects({ ...press, hasSelection: false })).toBe(false);
    expect(longPressSelects({ ...press, enabled: false })).toBe(false);
  });
  test("拖完把手補發的那次（不是觸控）：還有選取就放行，落在哪裡都一樣", () => {
    expect(longPressSelects({ ...press, touch: false, region: "commentHead" })).toBe(true);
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
  test("選的是推文 ⇒ 最前面多一顆「這則推文」", () => {
    expect(ids(selectMenuItems(VALUES, "黃仁勳", true))).toEqual(["__comment", "google", "c1", "c2"]);
    expect(selectMenuItems(VALUES, "黃仁勳", true)[0].title).toBe(i18n("selectMenu_comment"));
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

  test("「這則推文」：手指按在推文上就先推；選到推文以外就拿掉；按了清掉選取、開起點那一則的選單", () => {
    const sent = install({ selectMenu: true });
    document.body.innerHTML = '<div id="mainContainer"><p data-type="bbsline" id="b">內文</p></div>';
    const main = document.getElementById("mainContainer");
    main.append(commentCard("abc"));
    const body = document.getElementById("b");
    const line = main.querySelector(".commentCardText [data-type=bbsline]");
    const listeners = {};
    const opened = [];
    const sel = window.getSelection();
    const page = {
      getSelection: () => sel,
      document: { addEventListener: (type, fn) => (listeners[type] = fn) },
    };
    let reflow = true;
    installNativeSelectMenu({ win: page, readText: () => String(sel), isReflow: () => reflow, openCommentMenu: (at) => opened.push(at) });
    const last = () => menus(sent).pop();
    expect(last()).toEqual(["google"]);
    listeners.pointerdown({ target: line });
    expect(last()).toEqual(["__comment", "google"]);
    select(line);
    listeners.selectionchange();
    expect(last()).toEqual(["__comment", "google"]);

    // 選字列還開著時手指按到內文（捲動）：不拿掉，免得閃一下。
    listeners.pointerdown({ target: body });
    listeners.pointercancel();
    expect(menus(sent)).toHaveLength(2);

    expect(page.pttSelectAction("__comment")).toBeNull();
    expect(opened).toHaveLength(1);
    expect(line.contains(opened[0].target)).toBe(true);
    expect(sel.rangeCount && !sel.isCollapsed).toBeFalsy();

    listeners.pointerdown({ target: body });
    expect(last()).toEqual(["google"]);
    expect(page.pttSelectAction("__comment")).toBeNull();
    expect(opened).toHaveLength(1);

    // 原生 24 列的畫面、開關關掉 ⇒ 沒有這一顆。
    reflow = false;
    listeners.pointerdown({ target: line });
    expect(last()).toEqual(["google"]);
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

test("原生端：分享出去的文字也收乾淨", () => {
  expect(activity).toMatch(/override fun startActivity\([\s\S]*?EXTRA_TEXT, clean\)[\s\S]*?super\.startActivity\(/);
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
