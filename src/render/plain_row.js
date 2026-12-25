// 素色的一列：只把字元照顏色畫出來（js/render_fallback.js 的最後一級）。
//
// 刻意不經 buildRow／LinkSegmentBuilder／標註：那些就是這時候壞掉的東西。外層的 type／srow 與
// 內層的 data-type／data-row 照 row.js 檔頭的契約（選取複製、游標錨點靠它們）。
// 全形字的配對看格子本身（同 color_segment），不靠 isLeadByte：算那個旗標的步驟也可能壞掉。
// 全形字的寬度規則同一般畫法：字型寬度不可靠的字固定兩格寬，否則那一列後半會位移。
import { el } from "./dom";
import { shouldForceWidth } from "./color_segment";
import { b2u, isDBCSLead } from "../js/string_util";
import { WIDE_TRAIL, cellPairs } from "../js/unicode_cells";

function fixedWidth(cls, text, px) {
  return el(
    "span",
    { class: cls, style: { display: "inline-block", width: `${px}px` } },
    text,
  );
}

export function buildPlainRow(chars, row, forceWidth) {
  const line = el("span", { "data-type": "bbsline", "data-row": row });
  let cls = null;
  let seg = null;
  for (let i = 0; i < chars.length; ++i) {
    const ch = chars[i];
    const c = `q${ch.getFg()} b${ch.getBg()}`;
    if (c !== cls) {
      cls = c;
      seg = el("span", { class: c });
      line.appendChild(seg);
    }
    let text = ch.ch || " ";
    const lead = isDBCSLead(text);
    const next = chars[i + 1];
    if (lead && next && cellPairs(text, next.ch)) {
      const wide = b2u(text + next.ch);
      ++i;
      if (wide.length !== 1) text = "??";
      else if (forceWidth && shouldForceWidth(wide)) {
        seg.appendChild(fixedWidth("wpadding", wide, forceWidth));
        continue;
      } else text = wide;
    } else if (text === WIDE_TRAIL || (text >= "\x80" && text <= "\xff")) {
      text = "?"; // 落單的半個字
    } else if (forceWidth && !lead && text > "\xff") {
      seg.appendChild(fixedWidth("hpadding", text, forceWidth / 2));
      continue;
    }
    seg.append(text);
  }
  seg && line.normalize();
  return el("span", { type: "bbsrow", srow: row }, line);
}
