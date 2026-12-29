// 推完文短暫標出自己剛推的那幾則（P42，pref markJustPushed，預設開）。設計見
// docs/long-push.md「剛推的那幾則」。
//
// 長推文一鍵發送（含底部推文列）整段送完、落回文末後，把畫面上自己剛推的那幾則淡淡亮一下
// （約 2 秒，CSS 動畫淡出）。**只看畫面、一個 byte 都不送**；認不出就什麼都不標：
//   - 帳號＝推文輸入列上的 id（LongPushSession._userId），沒有就退回選單底列記下的登入者；
//   - 時間＝推文列尾的 `MM/DD HH:mm`，要落在「開始送出前 1 分鐘」到「現在後 1 分鐘」之內
//     （PTT 寫的是台北時間；本機時鐘差太多 ⇒ 對不上 ⇒ 不標）；
//   - 從畫面最下面往上找，最多標 count（＝這次送出的則數）則。
// 跨列耦合只有「被併進哪一塊」（同作者推文合併 ⇒ 標在塊的第一列），與 applyNewCommentsMark
// 同一種寫法：只寫 result[row]，key 進 annotationsKey（設定、到期各翻一次 ⇒ 那一幀全量重算）。

import { COMMENT_TIME_RE } from './string_util';
import { parseModernCommentHeader } from './comment_parse';

// 新留言系統：同一人離自己上一則留言 3 分鐘內的下一則會併進上一則（nest engine.go#AddComment，CONFIRMED @ 552975e），
// 樓號與標頭時間都不變；可以一直接下去，一樓最多 15 行 ⇒ 標頭最多早 14 × 3 分鐘。只有文章最後一樓會被併。
const MERGE_BACK_MINUTES = 14 * 3;

// 標多久（ms）。CSS 動畫（main.css .justPushed）同長；到期後清掉狀態重畫一次。
export const JUST_PUSHED_MS = 2000;
// 時間窗的前後寬限（ms）：PTT 的時間只到分、本機時鐘可能差一點。
const SLACK_MS = 60 * 1000;

const TAIPEI_FMT =
  typeof Intl !== 'undefined'
    ? new Intl.DateTimeFormat('en-US', {
        timeZone: 'Asia/Taipei',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23'
      })
    : null;

// ms → 'MM/DD HH:mm'（台北時間）。
export function taipeiMinute(ms) {
  if (!TAIPEI_FMT) return null;
  const p = {};
  for (const part of TAIPEI_FMT.formatToParts(new Date(ms))) p[part.type] = part.value;
  return p.month + '/' + p.day + ' ' + p.hour + ':' + p.minute;
}

// [since − 1 分, now + 1 分] 之間每一分鐘的 'MM/DD HH:mm'。送很久（冷卻等待）也只是多幾格。
export function justPushedMinutes(since, now) {
  const out = [];
  const end = now + SLACK_MS;
  for (let t = since - SLACK_MS; t <= end; t += 60 * 1000) {
    const m = taipeiMinute(t);
    if (m && out[out.length - 1] !== m) out.push(m);
  }
  const last = taipeiMinute(end);
  if (last && out[out.length - 1] !== last) out.push(last);
  return out;
}

// 推文列尾的時間 → 'MM/DD HH:mm'（月份補成兩位）；不是推文列尾就 null。
export function commentMinute(text) {
  const t = typeof text === 'string' && text.match(COMMENT_TIME_RE);
  if (!t) return null;
  const m = t[0].trim().match(/^(\d{1,2})\/(\d{2})\s+(\d{2}):(\d{2})$/);
  if (!m) return null;
  return (m[1].length === 1 ? '0' + m[1] : m[1]) + '/' + m[2] + ' ' + m[3] + ':' + m[4];
}

// 新留言系統（issue 578）的標頭列時間 → 'MM/DD HH:mm'：右邊的 meta 是「[IP ]MM/DD[/YYYY] HH:MM」再接樓號
// （comment_parse.parseModernCommentHeader 的 time）；塞不下只剩「HH:MM」時沒有日期 ⇒ null（不標）。
// opAuthor：原PO 的 id，只有經典醒目主題的原PO 標頭列（沒有 id，標註帶 opBare）需要。
export function modernCommentMinute(text, opAuthor) {
  return headerMinute(typeof text === 'string' ? parseModernCommentHeader(text, opAuthor) : null);
}

function headerMinute(h) {
  const m = h && h.time && /^(\d{2})\/(\d{2})(?:\/\d{4})? (\d{2}):(\d{2})$/.exec(h.time);
  return m ? m[1] + '/' + m[2] + ' ' + m[3] + ':' + m[4] : null;
}

// 這一則的時間：{ minute, noTime }。noTime ＝長留言的標頭列塞不下時間、只印樓號（parseNoTimeCommentHeader）。
function commentTimeOf(a, text) {
  if (!a.modern) return { minute: commentMinute(text), noTime: false };
  const h = typeof text === 'string' ? parseModernCommentHeader(text, a.opBare ? a.userid : null) : null;
  return { minute: headerMinute(h), noTime: !!h && h.time == null };
}

// 'MM/DD HH:mm' 的 b 比 a 晚幾分鐘（沒有年份：跨年照一年繞回來算）。
const YEAR_MINUTES = 366 * 24 * 60;
function minutesBetween(a, b) {
  const [x, y] = [a, b].map((s) => {
    const m = /^(\d{2})\/(\d{2}) (\d{2}):(\d{2})$/.exec(s);
    return m ? Date.UTC(2024, m[1] - 1, +m[2], +m[3], +m[4]) / 60000 : NaN;
  });
  return (((y - x) % YEAR_MINUTES) + YEAR_MINUTES) % YEAR_MINUTES;
}

// 樓號照時間遞增 ⇒ 往上第一則看得到時間的若已經在窗裡，這一則一定更晚。
function followsRecentComment(result, texts, row, minutes) {
  for (let r = row - 1; r >= 0; --r) {
    const a = result[r];
    if (!a || a.type == null) continue;
    const { minute, noTime } = commentTimeOf(a, texts && texts[r]);
    if (!noTime) return minutes.indexOf(minute) >= 0;
  }
  return false;
}

// 標頭列 row 那一樓的最後一列。
function floorEnd(result, row) {
  let r = row;
  while (r + 1 < result.length && result[r + 1] && result[r + 1].modernBody) ++r;
  return r;
}

// enhance.justPushed ＝ { key, userid, count, minutes }（term_view.justPushedEnhance）。
// 一則新留言可以多行，只有標頭列帶時間 ⇒ 續行（modernBody）本來就不會被數到。補進上一則的只有最下面幾行是
// 新的，但畫面上看不出從哪一行開始 ⇒ 整樓一起亮（只亮標頭的話，長的那一樓標頭可能在畫面外）。
export function applyJustPushedMark(result, texts, enhance) {
  eachJustPushed(result, texts, enhance && enhance.justPushed, (r, merged) => {
    const row = result[r].mergedIntoComment != null ? result[r].mergedIntoComment : r;
    const last = merged ? floorEnd(result, r) : row;
    for (let k = row; k <= last; ++k) if (result[k] && !result[k].justPushed) result[k] = { ...result[k], justPushed: true };
  });
}

// enhance.justSent（term_view.justSentEnhance，跟 justPushed 同一份內容，但留到離開這篇）：剛送出的那幾則下面放一顆
// 「修改這則留言」（render/just_sent_edit.js，docs/comment-edit.md）⇒ justSentEdit: 樓號，標在那一樓的最後一列。
// 樓號要認得出來（新留言系統才有）。手機把長留言接成一段時（要排在 applyCommentParagraphs 之後）標在那一段的第一列：
// 整段是一個節點。
export function applyJustSentEdit(result, texts, enhance) {
  eachJustPushed(result, texts, enhance && enhance.justSent, (r) => {
    const floor = result[r].modern ? Number(result[r].seq) : 0;
    if (!(floor > 0)) return;
    let at = floorEnd(result, r);
    while (at > r && result[at].mergedIntoParagraph) --at;
    if (result[at].justSentEdit !== floor) result[at] = { ...result[at], justSentEdit: floor };
  });
}

// 由下往上找出剛送出的那幾則，逐則叫 found(標頭列, 是不是補進上一則)。
function eachJustPushed(result, texts, jp, found) {
  if (!jp || !jp.userid || !(jp.count > 0) || !jp.minutes || !jp.minutes.length) return;
  let left = jp.count;
  // 到目前為止由下往上的每一則都是剛推的（一開始也算）⇒ 這一則在文章最後面。
  let atEnd = true;
  let seenComment = false;
  for (let r = result.length - 1; r >= 0 && left > 0; --r) {
    const a = result[r];
    if (!a || a.type == null) continue;
    let hit = false;
    let merged = false;
    if (a.userid === jp.userid && !a.hidden) {
      const { minute, noTime } = commentTimeOf(a, texts && texts[r]);
      // 沒有時間可比：在文章最後面（剛送完、後面沒有別人的），或接在窗內的留言後面，才算剛推的。
      hit = noTime ? atEnd || followsRecentComment(result, texts, r, jp.minutes) : jp.minutes.indexOf(minute) >= 0;
      if (!hit && a.modern && minute && !seenComment) hit = merged = minutesBetween(minute, jp.minutes[0]) <= MERGE_BACK_MINUTES;
    }
    seenComment = true;
    if (!hit) {
      atEnd = false;
      continue;
    }
    --left;
    found(r, merged);
  }
}
