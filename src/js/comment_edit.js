// 修改、刪除自己的留言（新留言系統）——畫面判讀，無 DOM／無網路。流程在 comment_edit_session.js，
// 規則與畫面序列見 docs/comment-edit.md。upstream：psb.c#pvcm_main／pvcm_cmd_edit／pvcm_cmd_delete、vtuikit.c#vta_draw。

import { isCommentListScreen } from './screen_captions';
import { isPagerStatusOfBoardPost, isRatingFooter } from './long_push_gate';
import { isLiveRepeatPrompt } from './open_prompt';
import { parseContentDenied, parseVmsgText } from './push_screen';
import { MODERN_COMMENT_LINE_LEN, MODERN_COMMENT_MAX_ROWS, modernCommentRows } from './long_push';

// bbs.c#edit_post：自己的文章、而且有自己的留言時先問。
const OWN_CHOICE_RE = /^編輯: \[1\] 文章內文 \[2\] 我的(?:留言|推文) /;
const LINE_PROMPT_RE = /^請編輯(?:留言|推文)內容 \(Tab\/Ctrl-I 改為多行\)\s*$/;
const AREA_PROMPT_RE = /^請編輯(?:留言|推文)內容 \(Enter換行, \^Y刪行, \^X送出, \^C取消\)\s*$/;
const AREA_CONFIRM_RE = /^確定要送出嗎\? \(Y\/S\)送出/;
const DELETE_CONFIRM_RE = /^確定要刪除此(?:留言|推文)嗎？\[y\/N\]/;
const GIVE_UP_RE = /^確定要放棄嗎？\[y\/N\]:/;
// psb.c#pvcm_renderer："%c %6d %-12.12s %s"
const LIST_ROW_RE = /^([> ]) +(\d+) ([A-Za-z][0-9A-Za-z]{1,11}) +(.*)$/;
const LIST_TOP = 2;

// 這一幀是哪一種畫面。message 只有 'notice'（◆ 橫幅、內容檢查）有；row 只有 'area' 有（提示那一列）。
export function classifyEditScreen(rowTexts, rows) {
  const last = String(rowTexts[rows - 1] || '');
  const denied = parseContentDenied(rowTexts, rows);
  if (denied) return { kind: 'notice', message: denied };
  const message = parseVmsgText(last);
  if (message != null) return { kind: 'notice', message: message };
  if (OWN_CHOICE_RE.test(last)) return { kind: 'ownChoice' };
  if (AREA_CONFIRM_RE.test(last)) return { kind: 'areaConfirm' };
  if (DELETE_CONFIRM_RE.test(last)) return { kind: 'deleteConfirm' };
  if (GIVE_UP_RE.test(last)) return { kind: 'giveUp' };
  if (LINE_PROMPT_RE.test(String(rowTexts[rows - 2] || ''))) return { kind: 'line' };
  for (let y = 0; y < rows - 1; ++y)
    if (AREA_PROMPT_RE.test(String(rowTexts[y] || ''))) return { kind: 'area', row: y };
  if (isCommentListScreen(rowTexts[1] || '', last)) return { kind: 'list' };
  if (isLiveRepeatPrompt(last)) return { kind: 'liveRepeat' };
  return { kind: 'other' };
}

// 「我的留言」清單這一頁：[{ row, floor, userid, current, text }]。text 是 PTT 併成一行的內容，太長會被切掉；
// 刪掉、移除的是「<已刪除>」「<已移除>」。
export function commentListRows(rowTexts, rows) {
  const out = [];
  for (let y = LIST_TOP; y < rows - 1; ++y) {
    const m = LIST_ROW_RE.exec(String(rowTexts[y] || ''));
    if (m) out.push({ row: y, floor: Number(m[2]), userid: m[3].toLowerCase(), current: m[1] === '>', text: m[4].trim() });
  }
  return out;
}

// 清單上要怎麼走到那一則：{ keys } 送這些鍵、{ here: true } 已經停在那一則、null 這一頁與後面都沒有。
// 樓號由小到大（bof 依留言順序給）。
export function stepToFloor(list, floor, userid) {
  const cur = list.findIndex((r) => r.current);
  if (cur < 0) return null;
  const at = list.findIndex((r) => r.floor === floor);
  if (at >= 0) {
    if (list[at].userid !== String(userid).toLowerCase()) return null;
    if (at === cur) return { here: true };
    return { keys: (at > cur ? '\x1b[B' : '\x1b[A').repeat(Math.abs(at - cur)) };
  }
  return list[list.length - 1].floor < floor ? { keys: '\x1b[6~' } : null;
}

export const isGoneText = (text) => /^<已(?:刪除|移除)>$/.test(text);

const TEXT_COL = 2;
const W = MODERN_COMMENT_LINE_LEN;

// 文字區裡的原文。列的畫法（vta_draw）分得出「折行」和「使用者換行」：
//   折行   反白到底（W＋1 欄）
//   換行   字的後面多一格反白
//   最後列 字的後面是一格普通空白；再下面是 '_' 畫的空列
// cell(y, x) → { ch, rev }；textOf(y, from, to) → 那幾欄的字。認不出來回 null。
// 兩種分不出來的照機率選：剛好打滿 W 欄才按 Enter ＝ 當折行；折行處「空白＋全形字」＝ 當沒有空白。
// clears：最多有幾段＝要按幾次 ^Y 才清得乾淨。滿的那一列可能是換行 ⇒ 也算一段；多按的 ^Y 只會響鈴
// （vtextarea 的 Ctrl('Y')：框裡只有這一則，空了就沒有東西可刪）。
export function readArea(cell, textOf, promptRow, rows) {
  let text = '';
  let clears = 1;
  let any = false;
  for (let y = promptRow + 1; y < rows - 1; ++y) {
    let n = 0;
    while (n <= W && cell(y, TEXT_COL + n).rev) ++n;
    const next = cell(y, TEXT_COL + n);
    if (next.rev) return null; // 比一列還寬 ⇒ PTT 改了寬度，照舊的算法會讀錯
    if (n === 0 && next.ch === '_') break;
    any = true;
    if (n === W + 1) {
      ++clears;
      const wide = y + 1 < rows - 1 && /^[^\x00-\x7f]/.test(textOf(y + 1, TEXT_COL, TEXT_COL + 2));
      text += textOf(y, TEXT_COL, TEXT_COL + (wide && cell(y, TEXT_COL + W - 1).ch === ' ' ? W - 1 : W));
    } else if (next.ch === '_') {
      text += textOf(y, TEXT_COL, TEXT_COL + n - 1) + '\n';
      ++clears;
    } else {
      text += textOf(y, TEXT_COL, TEXT_COL + n);
      break;
    }
  }
  return any ? { text: text.replace(/\n+$/, ''), clears: clears } : null;
}

// PTT 收下時的整理（vta_output）：每列去掉尾端空白、連續空行併成一行、頭尾不留空行。
export function tidyComment(text) {
  return String(text == null ? '' : text)
    .split('\n')
    .map((l) => l.replace(/\s+$/, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\n+|\n+$/g, '');
}

export const editRows = (text) => modernCommentRows(tidyComment(text), W);
export const EDIT_MAX_ROWS = MODERN_COMMENT_MAX_ROWS;

// 打完之後從畫面讀回來比一次：空白與換行有上面兩種分不出來的，不比。
const bare = (s) => String(s).replace(/\s/g, '');
export const sameContent = (a, b) => bare(a) === bare(b);

// 這篇的留言能不能改：看板上的文章（不是信、精華區、實況）、新留言系統。
export const canEditCommentHere = (facts) => !!facts && isPagerStatusOfBoardPost(facts) && isRatingFooter(facts.lastRowText);

// 右鍵／長按那一則是不是「自己的、新留言系統的」⇒ 樓號，不是回 null。
// el 帶 data-pusher（小寫帳號）、data-pusher-floor（PTT 印的樓號，只有新留言系統有）。
export function commentEditTarget({ el, selfId, prefs, facts }) {
  if (!el || !selfId || !prefs || !prefs.enableCommentEdit || !canEditCommentHere(facts)) return null;
  if (String(el.getAttribute('data-pusher') || '').toLowerCase() !== String(selfId).toLowerCase()) return null;
  const floor = Number(el.getAttribute('data-pusher-floor'));
  return floor > 0 ? floor : null;
}
