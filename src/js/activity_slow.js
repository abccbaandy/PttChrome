// 記住 PTT 的「限速中」：畫面上看得到，這段時間我們自動的動作先停。
//
// PTT 判定帳號動作太頻繁時，在進板／開文／#AID／搜尋之前畫一整頁「使用限制　限速中」（畫面與認法見
// activity_alert.js 檔頭），之後這幾種動作每一次都被延遲。這裡聽 screenSettled，不管是我們的流程還是
// 使用者自己按鍵碰到那一頁都記下來。一個 byte 都不送。
//
// ---- 這份記錄什麼時候清掉（依據 upstream pttbbs）----
//   - 限速是**帳號**的：服務收到的 nav／read 帶 userid，回的 "slow <until> <message>" 說的是這個帳號
//     （include/activity.h）。斷線重連之後照樣在限速 ⇒ 換連線**不清**（自動回到原處正好就在重連之後）。
//   - 「通知過了沒」是**每個連線**記的：common/bbs/activity.c#act_pause 的 static told 在每個 mbbsd 行程各一份
//     ⇒ 重新登入後第一個動作會再通知一次，這裡用新的那次更新理由與時間。
//   - 換帳號登入 ⇒ 清掉：選單底列的帳號跟記下時不同。認不出帳號就留著（會自己過期，使用者也關得掉）。
//   - 同一次限速被延長時 told 只往後挪、不再通知 ⇒ 我們顯示的時間可能比實際早結束，無從得知。
//   - 只放記憶體：重新整理頁面就忘了，PTT 會再通知。
//
// 到幾點：理由本文是站方私有服務給的（Big5，「why and until when」），原始碼看不到格式 ⇒ 不猜死一種：
// parseSlowUntil 認幾種常見寫法，而且要緊鄰「到／至／為止／解除…」這類字、在合理範圍內、只有一個答案；
// 其餘一律當沒給時間，改用 SLOW_FALLBACK_MS 自己過期。

import { parseActivityAlert, SLOW_STATUS } from './activity_alert';
import { parseStatusUserid } from './string_util';

export const ACTIVITY_SLOW_ID = 'activitySlowNotice';

// PTT 沒說到幾點（或我們認不出）時，記多久就自己忘掉。**這個數字是我們訂的**，不是 PTT 的規則。
export const SLOW_FALLBACK_MS = 30 * 60 * 1000;
// 認出來的時間離現在超過這麼久就當認錯（我們訂的）。只有時分的寫法要靠「過了就算明天」推日期 ⇒ 抓緊一點：
// 剛過去的時間（例：理由裡提到違規發生的時刻）推成明天會超過 12 小時，就不會被當成結束時間。
const MAX_CLOCK_AHEAD_MS = 12 * 60 * 60 * 1000;
const MAX_DATED_AHEAD_MS = 7 * 24 * 60 * 60 * 1000;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
// PTT 的時間是台北時間（固定 UTC+8，沒有日光節約）。
const TAIPEI_MS = 8 * HOUR_MS;

// 台北時間的年月日時分。
function taipeiParts(ms) {
  const d = new Date(ms + TAIPEI_MS);
  return { y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes() };
}

function taipeiMs(y, mo, d, h, mi, s) {
  const day = Date.UTC(y, mo - 1, d);
  // 日期要真的存在（2/30 會被 Date 進位成 3/2）。
  if (new Date(day).getUTCDate() !== d || mo < 1 || mo > 12) return null;
  return day - TAIPEI_MS + h * HOUR_MS + mi * 60000 + s * 1000;
}

// [日期] 時:分[:秒]。日期：2026/12/26、12/26、12/26/2026（pttbbs Cdate 的寫法）、12月26日、明天；可夾星期。
const WHEN_RE = new RegExp(
  '(?:(?:(\\d{4})[/.-](\\d{1,2})[/.-](\\d{1,2})|(\\d{1,2})[/-](\\d{1,2})(?:[/-](\\d{4}))?|' +
    '(?:(\\d{4}) ?年 ?)?(\\d{1,2}) ?月 ?(\\d{1,2}) ?日|([今明])[天日])' +
    '\\s*(?:[(（]?(?:星期|禮拜|週|周)?[日一二三四五六][)）]?)?\\s*)?' +
    '(\\d{1,2}) ?[:：時點] ?(\\d{2})(?: ?[:：分] ?(\\d{2}) ?秒?| ?分)?',
  'g'
);
// 緊鄰在前／在後的字說明它是「結束時間」。
const END_BEFORE_RE =
  /(?:到|至|until|till|(?:解除|結束|恢復|截止|到期|期限)(?:時間|日期)?)\s*[:：為是於]?\s*$/i;
const END_AFTER_RE = /^\s*(?:[(（]?[台臺]北時間[)）]?)?\s*(?:以前|前|為止|止|之?後|以後|自動|解除|恢復|結束)/;
// 前面還黏著數字或日期的零件、寫了上午下午、後面是 AM/PM ⇒ 我們沒讀懂整串，不算。
const HALF_READ_BEFORE_RE = /(?:[\d/.\-年月日號)）]\s?|\d[:：]|[上下中]午\s*|凌晨\s*|早上\s*|晚上\s*|傍晚\s*)$/;
const HALF_READ_AFTER_RE = /^(?:\d|\s*[ap]\.?m)/i;

// 理由文字 → 限速結束的時刻（ms）；沒寫、認不出、有兩個答案 ⇒ null。純函式。
export function parseSlowUntil(reason, now) {
  const text = String(reason || '');
  const today = taipeiParts(now);
  const found = new Set();
  for (const m of text.matchAll(WHEN_RE)) {
    const before = text.slice(0, m.index);
    const after = text.slice(m.index + m[0].length);
    if (HALF_READ_BEFORE_RE.test(before) || HALF_READ_AFTER_RE.test(after)) continue;
    if (!END_BEFORE_RE.test(before) && !END_AFTER_RE.test(after)) continue;
    const h = Number(m[11]);
    const mi = Number(m[12]);
    const s = Number(m[13] || 0);
    if (h > 24 || mi > 59 || s > 59 || (h === 24 && mi + s > 0)) continue;
    const mo = Number(m[2] || m[4] || m[8] || 0);
    const d = Number(m[3] || m[5] || m[9] || 0);
    const y = Number(m[1] || m[6] || m[7] || 0);
    let tries;
    if (mo) {
      // 沒寫年 ⇒ 今年或（跨年時）明年。
      tries = (y ? [y] : [today.y, today.y + 1]).map((yy) => taipeiMs(yy, mo, d, h, mi, s));
    } else {
      const base = taipeiMs(today.y, today.mo, today.d, h, mi, s);
      tries = m[10] ? [base + (m[10] === '明' ? DAY_MS : 0)] : [base, base + DAY_MS];
    }
    const max = mo || m[10] ? MAX_DATED_AHEAD_MS : MAX_CLOCK_AHEAD_MS;
    const at = tries.find((t) => t != null && t > now && t <= now + max);
    if (at != null) found.add(at);
  }
  return found.size === 1 ? [...found][0] : null;
}

const pad2 = (n) => String(n).padStart(2, '0');

// 結束時刻 → '14:30'；台北時間的今天以外 ⇒ '12/27 00:20'。
export function formatSlowUntil(until, now) {
  const u = taipeiParts(until);
  const n = taipeiParts(now);
  const clock = pad2(u.h) + ':' + pad2(u.mi);
  return u.y === n.y && u.mo === n.mo && u.d === n.d ? clock : u.mo + '/' + u.d + ' ' + clock;
}

// 沒有限速 ⇒ null；否則目前的狀態。給要先停手的自動流程用（假 core 沒有這個功能也安全）。
export function slowNow(core) {
  const s = core && core.activitySlow;
  return s ? s.current() : null;
}

// '（到 14:30）'；沒有時間 ⇒ ''。
export function slowUntilNote(slow) {
  return slow && slow.time ? '（到 ' + slow.time + '）' : '';
}

export function ActivitySlow(core) {
  this._core = core;
  this._listeners = new Set();
  // { reason, time（要顯示的結束時間；''＝PTT 沒說或認不出）, expiresAt, user } | null
  this._state = null;
  this._timer = null;
  // 選單底列看到的登入帳號。
  this._user = null;
  // 這一張通知記過了：還停在同一張時使用者關掉提示，不要下一幀又記回來。
  this._noted = false;
  const buf = core && core.buf;
  // **不登記 feature／disable**（docs/feature-isolation.md）：沒有開關。出錯時別的監聽者照跑、下一幀再試。
  // 要排在 reconnectResume 前面：換帳號那一幀先清掉，它才判斷要不要出發。
  if (buf && buf.addEventListener)
    buf.addEventListener('screenSettled', () => this._onSettled(), { owner: 'activitySlow' });
}

ActivitySlow.prototype = {
  // 目前的狀態（過期的當場清掉：背景分頁的計時器會被節流）。
  current: function() {
    if (this._state && Date.now() >= this._state.expiresAt) this.clear('expired');
    return this._state;
  },

  onChange: function(fn) {
    this._listeners.add(fn);
    fn(this._state);
    return () => this._listeners.delete(fn);
  },

  // 使用者關掉提示（'user'）、到點（'expired'）、換帳號（'account'）。
  clear: function(why) {
    if (!this._state) return;
    this._diag('clear', { why: why });
    this._set(null);
  },

  _diag: function(name, info) {
    const rec = this._core && this._core.debugRecorder;
    if (rec && rec.log) rec.log('activitySlow.' + name, info);
  },

  _set: function(state) {
    clearTimeout(this._timer);
    this._timer = state
      ? setTimeout(() => this.current(), Math.max(0, state.expiresAt - Date.now()) + 50)
      : null;
    this._state = state;
    this._listeners.forEach((fn) => fn(state));
  },

  _onSettled: function() {
    // 重連後還沒清過的畫面是上一條連線的，不能判。
    if (this._core.autoLogin?.screenIsStale?.()) return;
    const buf = this._core.buf;
    const row = (y) => buf.getRowText(y, 0, buf.cols) || '';
    // 每次 settle 都會跑：先看標題列，像才讀整頁。
    let alert = null;
    if (row(0).indexOf(SLOW_STATUS) >= 0) {
      const rows = [];
      for (let y = 0; y < buf.rows; ++y) rows.push(row(y));
      alert = parseActivityAlert(rows, buf.rows);
    }
    if (!alert || alert.status !== SLOW_STATUS) {
      this._noted = false;
      this._noteUser(parseStatusUserid(row(buf.rows - 1)));
      return;
    }
    if (this._noted) return;
    this._noted = true;
    const now = Date.now();
    const until = parseSlowUntil(alert.reason, now);
    const time = until ? formatSlowUntil(until, now) : '';
    this._diag('noted', { time: time });
    this._set({ reason: alert.reason, time: time, expiresAt: until || now + SLOW_FALLBACK_MS, user: this._user });
  },

  _noteUser: function(id) {
    if (!id) return;
    this._user = id;
    if (this._state && this._state.user && this._state.user !== id) this.clear('account');
  }
};

export function isActivitySlowTarget(el) {
  return !!(el && typeof el.closest === 'function' && el.closest('#' + ACTIVITY_SLOW_ID));
}

// ---- 桌機放哪裡 ----
// 只用終端機以外的空白，不蓋 PTT 的字、不改終端機大小（docs/terminal-size.md LOCKED）。
export const SLOW_CHIP_HEIGHT = 22;
const TOP_MIN_PX = SLOW_CHIP_HEIGHT + 2;
const SIDE_MIN_PX = 30;
const SIDE_MAX_PX = 44;
// 左邊空白夠放橫的一行。
const SIDE_WIDE_PX = 170;
// .main 比 80 欄多出來的捲軸讓位（term_view.setTermFontSize 的 +10），上面沒有字。
const MAIN_GUTTER_PX = 10;
const EDGE_WIDTH_PX = 14;

// main：.main 的框；pane：雙欄閱讀的左欄畫著（左邊空白是它的）；home：首頁儀表板蓋滿視窗。純函式。
//   pane  左欄最下面（左欄自己縮短讓位，ActivitySlowNotice.css）
//   top   終端機上方的空白、或左邊很寬的空白，橫的一行      side  終端機左邊的空白，直的
//   edge  上下左右都太窄：終端機最右邊沒有字的那條縫，只放「限速中」
export function slowNoticeSlot({ main, pane, home }) {
  if (pane) return { slot: 'pane', style: { left: 8, bottom: 8 } };
  if (home) return { slot: 'top', style: { left: 8, top: 9 } };
  const blank = Math.floor(main.top);
  if (blank >= TOP_MIN_PX) return { slot: 'top', style: { left: 8, top: Math.floor((blank - SLOW_CHIP_HEIGHT) / 2) } };
  const side = Math.floor(main.left);
  if (side >= SIDE_WIDE_PX)
    return { slot: 'top', style: { left: 8, top: Math.max(0, blank) + 8, maxWidth: side - 16 } };
  if (side >= SIDE_MIN_PX) {
    const width = Math.min(side - 2, SIDE_MAX_PX);
    return { slot: 'side', style: { left: Math.floor((side - width) / 2), top: Math.max(0, blank) + 8, width: width } };
  }
  return {
    slot: 'edge',
    style: { left: Math.ceil(main.right - MAIN_GUTTER_PX), top: Math.max(0, blank) + 8, width: EDGE_WIDTH_PX }
  };
}

export default ActivitySlow;
