// 新留言系統留言開頭的樓號寫法（純函式；點下去的動作在 js/floor_jump.js）。
// 官方說明（mbbsd/bbs.c，第一次留言時印的）：「>>5」「>>5-8」「>>1, 4, 7」。

// 一段範圍（>>5-8）最多看幾樓。
export const FLOOR_RANGE_LIMIT = 50;

const REF_HEAD_RE = /^>>(\d+)(?:-(\d+))?/;
const REF_MORE_RE = /^, ?(\d+)(?:-(\d+))?(?=[\s,]|$)/;

/**
 * 留言內容開頭的樓號 → [{ start, end, from, to }]（start／end 是 content 裡的字元位置，全是半形）。
 * floors：Map<樓號, 是否藏起來>（這一則之前看過的）。範圍裡一則都看不到的不給 ⇒ 照舊是普通文字。
 */
export function parseFloorRefs(content, floors) {
  if (!content || !floors || !content.startsWith('>>')) return null;
  const refs = [];
  const visible = (from, to) => {
    for (let n = from; n <= Math.min(to, from + FLOOR_RANGE_LIMIT - 1); ++n) if (floors.get(n) === false) return true;
    return false;
  };
  let at = 0;
  for (let m = REF_HEAD_RE.exec(content); m; m = REF_MORE_RE.exec(content.slice(at))) {
    const from = Number(m[1]);
    const to = m[2] ? Number(m[2]) : from;
    const start = at + (at === 0 ? 0 : m[0].length - m[0].replace(/^, ?/, '').length);
    at += m[0].length;
    if (to >= from && visible(from, to)) refs.push({ start, end: at, from, to });
  }
  return refs.length ? refs : null;
}
