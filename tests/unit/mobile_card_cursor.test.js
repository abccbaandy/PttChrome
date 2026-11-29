// @unit-env browser
// 手機卡片（列表卡片 .listCardBody、選單大按鈕 .menuCardBody）的游標樣式：整張卡片換底色＋左側色條，
// 不再讓文字發光（color.css .cursorBrighten 的 text-shadow 在手機小字上看起來像字糊掉，且卡片本身
// 沒變、一眼看不出游標停在哪張）。前景色提亮一階照舊（等同原生粗體）。
// 鎖的是畫出來的樣子（真 main.css＋color.css、getComputedStyle），不是 class 名：
//  ①預設（只開提亮）：卡片有底色、左側色條、沒有 text-shadow；
//  ②使用者另開了游標底色（bN）：卡片底色用他選的顏色，不被預設底色蓋掉；
//  ③非游標卡片不受影響；選單按鈕原本的外框（inset 1px）跟色條並存，不被蓋掉；
//  ④桌機 80 欄（bbsline 列）的提亮發光不變；
//  ⑤卡片高度不變（列表捲動數學是純乘除）。
// real-input: tests/e2e/offline/mobile_list_cards.offline.spec.js
import mainCss from "../../src/css/main.css?raw";
import colorCss from "../../src/css/color.css?raw";
import { buildListCard } from "../../src/render/list_card";
import { buildMenuCard } from "../../src/render/menu_card";
import { cursorHighlightClasses } from "../../src/js/cursor_highlight";
import { listRow } from "./helpers/screen_fixtures";

const NORMAL = {
  fg: 7,
  bg: 0,
  blink: false,
  equals(o) {
    return !!o && o.fg === this.fg && o.bg === this.bg && o.blink === this.blink;
  },
};
const line = (str) =>
  str.split("").map((c) => ({
    ch: c,
    isLeadByte: false,
    isStartOfURL: () => false,
    isEndOfURL: () => false,
    getFullURL: () => null,
    getColor: () => NORMAL,
  }));

const MENU_ITEM = "                      (F)avorite     【 我 的 最 愛 】";

let style;
let host;
beforeAll(() => {
  style = document.createElement("style");
  style.textContent = colorCss + "\n" + mainCss;
  document.head.appendChild(style);
});
afterAll(() => style.remove());
afterEach(() => {
  if (host) host.remove();
  host = null;
});

const BRIGHTEN = cursorHighlightClasses({ brighten: true });
const BRIGHTEN_BG = cursorHighlightClasses({ brighten: true, background: true, colorIndex: 4 });
const BG_ONLY = cursorHighlightClasses({ background: true, colorIndex: 4 });
const B4 = "rgb(0, 0, 128)"; // color.css .b4

function mountList(highlightClass) {
  host = document.createElement("div");
  host.className = "main mobileListCards";
  host.style.cssText = "font: 16px monospace; position: absolute; left: 0; top: 0; width: 400px;";
  const view = document.createElement("div");
  view.className = "listBodyView";
  const plain = buildListCard({ chars: listRow("alice", "□ 第一篇"), row: 3, kind: "article", forceWidth: 16 }).node;
  const cur = buildListCard({
    chars: listRow("bob", "□ 第二篇"),
    row: 4,
    kind: "article",
    forceWidth: 16,
    highlightClass,
  }).node;
  view.append(plain, cur);
  host.appendChild(view);
  document.body.appendChild(host);
  return { plain, cur, plainBody: plain.querySelector(".listCardBody"), curBody: cur.querySelector(".listCardBody") };
}

function mountMenu(highlightClass) {
  host = document.createElement("div");
  host.className = "main mobileMenu";
  host.style.cssText = "position: absolute; left: 0; top: 0; width: 400px;";
  const mc = document.createElement("div");
  mc.id = "mainContainer";
  const plain = buildMenuCard({ chars: line(MENU_ITEM), row: 13 }).node;
  const cur = buildMenuCard({ chars: line(MENU_ITEM), row: 14, highlightClass }).node;
  mc.append(plain, cur);
  host.appendChild(mc);
  document.body.appendChild(host);
  return {
    plain,
    cur,
    plainBody: plain.querySelector(".menuCardBody"),
    curBody: cur.querySelector(".menuCardBody"),
  };
}

const cs = (el) => getComputedStyle(el);
const transparent = (c) => c === "rgba(0, 0, 0, 0)" || c === "transparent";
// box-shadow 裡有一道「左側 3px 不模糊」的 inset 色條。
const hasLeftBar = (el) => /inset\s+3px\s+0px\s+0px|3px 0px 0px 0px[^,]*inset/.test(cs(el).boxShadow);

describe.each([
  ["列表卡片", mountList],
  ["選單大按鈕", mountMenu],
])("%s 游標樣式", (_name, mount) => {
  test("預設（只開提亮）：整張卡片換底色＋左側色條，文字不發光", () => {
    const { curBody, plainBody } = mount(BRIGHTEN);
    expect(transparent(cs(curBody).backgroundColor)).toBe(false);
    expect(hasLeftBar(curBody)).toBe(true);
    expect(cs(curBody).textShadow).toBe("none");
    for (const s of curBody.querySelectorAll("span")) expect(cs(s).textShadow).toBe("none");
    // 基準：非游標卡片沒有底色、沒有色條（否則上面是假綠）。
    expect(transparent(cs(plainBody).backgroundColor)).toBe(true);
    expect(hasLeftBar(plainBody)).toBe(false);
  });

  test("使用者開了游標底色：卡片用他選的顏色，色條照畫", () => {
    for (const cls of [BRIGHTEN_BG, BG_ONLY]) {
      const { curBody } = mount(cls);
      expect(cs(curBody).backgroundColor).toBe(B4);
      expect(hasLeftBar(curBody)).toBe(true);
      expect(cs(curBody).textShadow).toBe("none");
      host.remove();
    }
  });

  test("卡片高度不因游標改變", () => {
    const { cur, plain } = mount(BRIGHTEN);
    expect(cur.getBoundingClientRect().height).toBe(plain.getBoundingClientRect().height);
  });
});

test("選單大按鈕：游標那顆的色條與原本的外框並存（外框不被蓋掉）", () => {
  const { curBody, plainBody } = mountMenu(BRIGHTEN);
  const frame = /inset\s+0px\s+0px\s+0px\s+1px|0px 0px 0px 1px[^,]*inset/;
  expect(cs(plainBody).boxShadow).toMatch(frame);
  expect(cs(curBody).boxShadow).toMatch(frame);
});

test("桌機 80 欄的游標列：提亮發光不變（只改手機卡片）", () => {
  host = document.createElement("div");
  host.innerHTML = `<span type="bbsrow"><div><span data-type="bbsline" data-row="4" class="${BRIGHTEN}"><span class="q7">x</span></span></div></span>`;
  document.body.appendChild(host);
  const ln = host.querySelector('[data-type="bbsline"]');
  expect(cs(ln).textShadow).not.toBe("none");
  expect(transparent(cs(ln).backgroundColor)).toBe(true);
});
