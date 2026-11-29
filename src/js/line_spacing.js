// @ts-check
// 手機好讀文章內文行距（pref mobileArticleLineHeight → body.mobileArticleLineHeight，main.css）。
//
// 換行版面（`.main.mobileReflow`）的內文列沿用終端機列高（line-height＝chh＝1.0），上下兩行的字
// 幾乎貼在一起；這裡只替「內文列」分類，行距本身由 CSS 加（開關＝純 CSS，切換不必重畫）：
//   - LINE_SPACED：一般文字列 ⇒ 行距加大。
//   - LINE_BLANK ：整列空白（同時帶 LINE_SPACED）⇒ 段落間空行跟著加大；但夾在兩列 ANSI 圖
//                  之間時 CSS 退回 1.0（`lineTight + lineBlank:has(+ lineTight)`），圖不被拉開。
//   - LINE_TIGHT ：ANSI 圖／框線列 ⇒ 維持 1.0。行距一加大，有背景色的列之間會出現橫向黑縫、
//                  框線字（│ █ ◢）上下斷開。判準只看該列自己（dirty-row patch 的列獨立前提）：
//                  任一格有背景色（含反白，getColor 已把 invert 攤平），或有框線／方塊字。
//
// 只改行高，左右寬度不變 ⇒ 每列折成幾行跟原本一樣（不會多折行）。推文卡片、檔頭卡片、合併塊
// 走 render/screen.js 各自的分支，不經這裡。

import { rowToText } from "./comment_parse";

export const LINE_SPACED = "lineSpaced";
export const LINE_BLANK = "lineBlank";
export const LINE_TIGHT = "lineTight";

// 框線（U+2500–257F）、方塊（U+2580–259F：█▄▀▌▐░▒▓▁…▇）、ANSI 圖的斜角三角（◢◣◤◥）。
// ●○■□ 之類常被拿來當條列符號，不算。
const ART_CHAR_RE = /[─-▟◢-◥]/;

/**
 * @param {ReadonlyArray<any>} chars 該列的 TermChar（需有 getColor()）
 * @returns {string[]} 要加在列節點上的 class
 */
export function articleLineClasses(chars) {
  if (!chars) return [];
  for (let i = 0; i < chars.length; ++i) {
    const c = chars[i];
    if (c && c.getColor().bg) return [LINE_TIGHT];
  }
  const text = rowToText(/** @type {any} */ (chars));
  if (ART_CHAR_RE.test(text)) return [LINE_TIGHT];
  if (!text.trim()) return [LINE_SPACED, LINE_BLANK];
  return [LINE_SPACED];
}

/**
 * @param {HTMLElement} node 列節點（span[type="bbsrow"]）
 * @param {ReadonlyArray<any>} chars
 */
export function applyArticleLineClasses(node, chars) {
  if (!node) return;
  const cls = articleLineClasses(chars);
  if (cls.length) node.classList.add(...cls);
}
