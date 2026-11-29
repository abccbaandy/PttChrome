// @unit-env browser
// 手機好讀文章左右留白（pref mobileArticleSidePadding → body.mobileArticleSidePad，main.css）。
// 承重條件：原本一行的推文不可以因為留白變成兩行。預設字級（16px）的手機上，長推文（48～51 格）
// 剛好塞滿 412px 一行；兩側各縮 14px 就會折成兩行 ⇒ 推文卡片只在「最長一行推文也放得下」時
// 才跟著內縮。真版面量：同一組推文開／關留白，每張推文卡片的行數一樣；內文列內縮 14px。
import mainCss from "../../src/css/main.css?raw";
import { mountScreen, unmountAll } from "./helpers/mount_screen";
import { row, seg, color, SCENARIOS } from "./helpers/screen_fixtures";

const PAD_CLASS = "mobileArticleSidePad";
let style;
beforeAll(() => {
  style = document.createElement("style");
  style.textContent = mainCss;
  document.head.appendChild(style);
});
afterAll(() => style.remove());
afterEach(() => {
  unmountAll();
  document.body.classList.remove(PAD_CLASS);
});

const easy = SCENARIOS.find((s) => s.name === "article_easy_reading");

// 推文內容剛好 cells 格：全形字為主，奇數補一個半形。
function content(cells) {
  const wide = "這是一則很長的推文內容測試用的文字";
  let s = "";
  for (let i = 0; s.length * 2 + 2 <= cells; ++i) s += wide[i % wide.length];
  return cells % 2 ? s + "x" : s;
}

// 舊格式推文內容上限 58 格（long_push.js#pushMaxBytes：61 − 帳號長度 − 1）。
const CELLS = [30, 44, 46, 48, 49, 50, 51, 52, 54, 56, 58];

function lines() {
  const out = easy.lines.slice(0, 8);
  CELLS.forEach((n, i) => {
    const id = "u" + String(i).padStart(2, "0");
    out.push(row(seg(`推 ${id}: ${content(n)}`, color(3, 0)), seg(" 06/14 12:05")));
  });
  return out;
}

function mount({ width, font, pad }) {
  document.body.classList.toggle(PAD_CLASS, pad);
  const m = mountScreen({
    ...easy,
    lines: lines(),
    enhance: { ...easy.enhance, commentCards: true, mergeSameAuthorComments: false },
  });
  m.root.classList.add("mobileReflow");
  m.root.style.width = width + "px";
  m.root.style.fontSize = font + "px";
  m.root.style.lineHeight = font + "px";
  return m;
}

const lineCount = (el) =>
  Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight));

function measure(opts) {
  const m = mount(opts);
  const left = m.root.getBoundingClientRect().left;
  const cards = [...m.container.querySelectorAll(".commentCard")];
  const out = {
    lines: cards.map((c) => lineCount(c.querySelector(".commentCardText"))),
    // 卡片內容（文字）左緣距螢幕左緣
    cardInset: cards.map((c) => c.querySelector(".commentCardText").getBoundingClientRect().left - left),
    // 內容不折行時要多寬（判斷這組推文裡有沒有落在「留白會擠成兩行」的危險區）
    natural: cards.map((c) => {
      const t = c.querySelector(".commentCardText");
      const old = t.style.whiteSpace;
      t.style.whiteSpace = "pre";
      t.style.width = "max-content";
      const w = t.getBoundingClientRect().width;
      t.style.whiteSpace = old;
      t.style.width = "";
      return w;
    }),
    bodyInset:
      m.container.querySelector('span[type="bbsrow"]:not(.commentCard)').getBoundingClientRect().left - left,
  };
  unmountAll();
  return out;
}

describe("手機好讀文章左右留白", () => {
  // 寬 × 字級：預設字級的一般手機、小字級、小螢幕、平板／橫向。
  const CASES = [
    { width: 412, font: 16 },
    { width: 412, font: 12 },
    { width: 360, font: 14 },
    { width: 600, font: 16 },
    { width: 800, font: 16 },
  ];

  test.each(CASES)("$width px／$font px：每張推文卡片的行數跟沒留白時一樣", ({ width, font }) => {
    const off = measure({ width, font, pad: false });
    const on = measure({ width, font, pad: true });
    expect(off.lines.length).toBe(CELLS.length);
    expect(on.lines).toEqual(off.lines);
    // 內文列內縮 14px（關掉＝貼邊）
    expect(off.bodyInset).toBeCloseTo(0, 0);
    expect(on.bodyInset).toBeCloseTo(14, 0);
    // 推文卡片內縮在 0～14px 之間
    for (const x of on.cardInset) {
      expect(x).toBeGreaterThanOrEqual(-0.5);
      expect(x).toBeLessThanOrEqual(14.5);
    }
  });

  test("預設字級的手機：這組推文裡真的有「留白就會擠成兩行」的長推文，而卡片照舊滿寬", () => {
    const off = measure({ width: 412, font: 16, pad: false });
    const atRisk = off.natural.filter((w, i) => off.lines[i] === 1 && w > 412 - 28);
    expect(atRisk.length).toBeGreaterThan(0);
    const on = measure({ width: 412, font: 16, pad: true });
    for (const x of on.cardInset) expect(x).toBeCloseTo(0, 0);
  });

  test("螢幕夠寬時推文卡片也跟內文一樣內縮 14px", () => {
    const on = measure({ width: 800, font: 16, pad: true });
    for (const x of on.cardInset) expect(x).toBeCloseTo(14, 0);
  });
});
