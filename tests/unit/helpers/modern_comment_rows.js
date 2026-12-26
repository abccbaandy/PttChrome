// 照 pttbbs mbbsd/comments.c#comment_render_modern_header／print_more_prefix（max_width 80）手組新留言系統的畫面列。
// 每列補到 80 格（同 buf.getRowText）。主題：simple 單純易讀／aligned 對齊顯示／classic 經典醒目／classic2 經典批兔。
export const cellWidth = (s) => [...s].reduce((n, c) => n + (c.charCodeAt(0) > 0x7f ? 2 : 1), 0);
export const pad80 = (s) => s + " ".repeat(Math.max(0, 80 - cellWidth(s)));

const THEMES = {
  simple: { id: (u) => u + ": ", more: (u) => "→ " + " ".repeat(Math.max(0, u.length + 2 - 3)) },
  aligned: { id: (u) => u.padEnd(12) + ": ", more: () => " ".repeat(14) },
  classic: { id: (u) => "推 " + u + ": ", more: (u) => "→ " + u + ": " },
  classic2: { id: (u) => "→ " + u + ":", more: (u) => "   " + u + ":", mark: "推 " },
};
export const THEME_NAMES = Object.keys(THEMES);

export function headRow(theme, user, text, time, no) {
  const left = THEMES[theme].id(user) + text;
  const avail = 80 - cellWidth(left);
  const floor = "#" + no;
  if (avail < floor.length + 1) return pad80(left);
  const room = avail - floor.length - 2;
  const mark = THEMES[theme].mark && 11 + 3 <= room ? THEMES[theme].mark : "";
  const right = 11 <= room ? mark + time + " " + floor : floor;
  return left + " ".repeat(avail - cellWidth(right)) + right;
}
export const moreRow = (theme, user, text) => pad80(THEMES[theme].more(user) + text);

// 一則留言在伺服器上折成哪幾列（service/nest/model/commenttext.go#WrapComment／wrapRow）：一列放到下一個字會超過 60 格才切，
// 不看單字、不丟字。
export function wrapLine(s, width = 60) {
  const rows = [];
  let r = "";
  for (const ch of s) {
    if (r && cellWidth(r + ch) > width) {
      rows.push(r);
      r = "";
    }
    r += ch;
  }
  rows.push(r);
  return rows;
}
export const wrapRows = (text) => text.split("\n").flatMap((l) => wrapLine(l));
