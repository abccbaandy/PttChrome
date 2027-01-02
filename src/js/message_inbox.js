// 水球／系統訊息收件匣（pref enableMessageInbox，預設開）：這次連線收到的水球與廣播
// 留在一份清單裡，鈴鐺（components/MessageInbox）打開來看。設計見 docs/message-inbox.md。
//
// - 收只看收到的資料、一個 byte 都不送；認不出的格式 ⇒ 不收（畫面照原生顯示）。唯一會
//   送的是使用者點「回覆」時的 Ctrl+R（見 reply；回別人時會再按幾下換對象，waterball_reply.js）。
// - 只放記憶體、跟著連線走：斷線清空（App.onClose），不寫 localStorage、不上雲。
// - 使用者按「清空」後 10 秒內可以復原（clearByUser／undoClear；小卡在 components/InboxClearUndo）。
//   斷線、關設定、故障停用走 clear()：不留，已經出現的小卡一起收。
// - 解析：string_util 的 WATERBALL_SCAN_RE／BROADCAST_SCAN_RE（wmsg.c 的水球列、doupdate 的廣播列），
//   但收件匣**每個 chunk 都解析**（失焦通知那條只在 !appFocused 時跑）。WebSocket 會在
//   任意位元組切塊 ⇒ 一則水球可能跨兩包：沒收尾的開頭留到下一包再接（carry）。
// - 讀畫面上那一列：同一個人連丟、上一則還在底列時，PTT 只重畫有變的格子（「wb1」→「wb2」只送
//   「2」），位元組裡沒有完整的一則 ⇒ 響鈴（PTT 畫完才響）與畫面停下時讀底列的格子（_noteRow）。
// - 重畫去重：^L 重繪會把還在畫面上的水球列再送一次 ⇒ 跟最後一則一模一樣（同人同字）
//   且在 REPAINT_WINDOW_MS 內就當成重畫。防閒置自己送的 ^L（server_wake.js）不受時間窗限制。
// - 新信提示：標題列中段的「你有新信件」由無變有時收一則（noteScreen，見 newMailOnScreen）。
import { b2u, WATERBALL_SCAN_RE, BROADCAST_SCAN_RE } from './string_util';
import { readEffectivePrefs } from './pref_storage';
import { parseBoardName, parseHeaderTitle } from './screen_titles';
import { NEW_MAIL_MARK } from './mobile_app_bar';
import { i18n } from './i18n';
import { startWaterballReply } from './waterball_reply';
import { PAGE_STATE } from './screen_model';
import { isFooterWaterball, isOwnRedraw, readFooterWaterball } from './waterball_row';
import { UNDO_MS } from './blacklist_undo';

export const MESSAGE_INBOX_ID = 'messageInbox';
export const INBOX_LIMIT = 100;
export const REPAINT_WINDOW_MS = 10 * 60 * 1000;
// 沒收尾的開頭最多留這麼長（一則水球列 < 80 格＋色碼）；超過就不是水球，丟掉。
export const CARRY_LIMIT = 400;

// 開頭標記只取 ASCII 的 ESC 序列（★ 在 Big5 線路上是兩個 byte，b2u 前後長得不一樣）：
// b2u 不會吃掉或生出 ESC ⇒ 同一個標記在 raw 與 text 都找得到。
const WATERBALL_STARTS = ['\x1b[1;33;46m', '\x1b[1;37;46m'];
const BROADCAST_START = '\x1b[24;';
const SGR_RESET = '\x1b[m';

function lastStart(text, from) {
  let best = -1;
  for (const m of WATERBALL_STARTS) best = Math.max(best, text.lastIndexOf(m));
  const b = text.lastIndexOf(BROADCAST_START);
  if (b > best) best = b;
  return best >= from ? best : -1;
}

// 掃一段資料（格子編碼，App.onData 收到的原樣）。`carry` 是上一包沒收尾的開頭。
// 回傳 { messages: [{ kind: 'waterball'|'broadcast', from, text, col }], carry }；col 只有廣播有，
// 是從第幾欄畫起（> 1 可能只是水球那一列有變的幾格）。
export function scanMessages(carry, data) {
  const raw = (carry || '') + (data || '');
  const text = b2u(raw);
  const found = [];
  const re = new RegExp(
    WATERBALL_SCAN_RE.source + '|' + BROADCAST_SCAN_RE.source,
    'g'
  );
  let m;
  let end = 0;
  while ((m = re.exec(text))) {
    if (m[1] != null) found.push({ index: m.index, kind: 'waterball', from: m[1], text: m[2] });
    else found.push({ index: m.index, kind: 'broadcast', from: '', text: m[3], col: parseInt(text.slice(m.index + BROADCAST_START.length), 10) });
    end = m.index + m[0].length;
  }
  found.sort((a, b) => a.index - b.index);
  const messages = found
    .map(({ index: _index, ...f }) => ({ ...f, text: f.text.trim() }))
    .filter((f) => f.text);
  // 最後一則之後有開頭、但還沒收尾（沒有 ESC[m）⇒ 留給下一包。開頭標記是 ASCII，
  // b2u 不會吃掉或生出 ESC ⇒ 「最後一個標記」在 raw 與 text 是同一個。
  let nextCarry = '';
  const at = lastStart(text, end);
  if (at >= 0 && text.indexOf(SGR_RESET, at) < 0) {
    const rawAt = lastStart(raw, 0);
    if (rawAt >= 0 && raw.length - rawAt <= CARRY_LIMIT) nextCarry = raw.slice(rawAt);
  }
  return { messages, carry: nextCarry };
}

// 重畫判定：跟最後一則同類、同人、同字，且在時間窗內。
export function isRepaint(last, msg, now) {
  return (
    !!last &&
    last.kind === msg.kind &&
    last.from === msg.from &&
    last.text === msg.text &&
    now - last.at < REPAINT_WINDOW_MS
  );
}

// 同一包裡從畫面讀到的（fromRow）與從位元組掃到的（scanned）併成一份，照收到的順序、同一則只留一次。
export function mergeRowMessages(fromRow, scanned) {
  const out = [];
  let next = 0;
  for (const msg of scanned) {
    const at = msg.kind === 'waterball' ? fromRow.findIndex((r, i) => i >= next && sameBall(r, msg)) : -1;
    if (at < 0) out.push(msg);
    else {
      out.push(...fromRow.slice(next, at + 1));
      next = at + 1;
    }
  }
  return out.concat(fromRow.slice(next));
}

function sameBall(a, b) {
  return !!a && !!b && a.from === b.from && a.text === b.text;
}

// 復原「清空」：清掉的（held）接在之後才收到的（fresh）後面，兩份都是新的在前。
// 清空後 ^L 會把還在畫面上的那則當新的再收一次 ⇒ 跟 held 接起來是重畫的不留（同 _noteData 的
// 去重；新信提示不走重畫去重，每則都是真的又來一封）。held 都看過了（清空鈕在打開的清單裡），
// 未讀只算 fresh 最新的 unread 則裡留下來的。
export function mergeCleared(fresh, unread, held) {
  let items = held;
  let kept = 0;
  for (let i = fresh.length - 1; i >= 0; i--) {
    const it = fresh[i];
    if (it.kind !== 'mail' && isRepaint(items.find((x) => x.kind === it.kind), it, it.at)) continue;
    items = [it].concat(items);
    if (i < unread) kept++;
  }
  return { items: items.slice(0, INBOX_LIMIT), unread: kept };
}

// 清單裡最新一則水球的寄件人（清單新的在前；廣播不算）。
export function latestSender(items) {
  for (const it of items || []) if (it.kind === 'waterball') return it.from;
  return null;
}

// 這個畫面看不看得出「有沒有新信」：mbbsd/menu.c#redraw_title 在 ISNEWMAIL 時把標題列中段
// 換成「你有新信件」（主選單、看板列表、文章列表共用這條標題列）。true／false 只在 row 0
// 認得出是標題列（【X】或看板標題）時給；文章、prompt、編輯器這類沒有標題列的畫面回 null
// ＝不知道（看不到不代表沒有新信）。
export function newMailOnScreen(row0, pageState) {
  if (pageState === PAGE_STATE.READING) return null;
  const r = row0 || '';
  if (!parseHeaderTitle(r) && !parseBoardName(r)) return null;
  return r.indexOf(NEW_MAIL_MARK) >= 0;
}

function enabled() {
  return readEffectivePrefs().enableMessageInbox !== false;
}

export function MessageInbox(core, opts) {
  this._core = core;
  this._now = (opts && opts.now) || (() => Date.now());
  this._listeners = new Set();
  this._carry = '';
  this._seq = 0;
  this._mail = false;
  this._rowMessages = []; // 這一包裡從底列讀到、還沒收的
  this._lastBall = null; // 最後一則水球：同一列還在底列就不再讀一次
  // cleared：小卡上的「已清空幾則」，0＝沒有東西可復原（內容在 _held，不進 state）。
  this._held = [];
  this._clearTimer = null;
  this._state = { items: [], unread: 0, open: false, cleared: 0 };
  const buf = core && core.buf;
  const self = this;
  // 故障停用（docs/feature-isolation.md）：settle（新信提示）或 onData（每包解析，經
  // buf.reportListenerError 算在同一條監聽者上）出錯 ⇒ 清空收件匣（鈴鐺消失）、取消進行中的回覆，
  // 這次連線不再收；回覆入口也擋。水球照舊由 PTT 原生畫面顯示。新連線 enableAllListeners 恢復。
  this._onSettle = function() {
    self._noteRow();
    self._flushRow();
    self.noteScreen(buf.getRowText(0), buf.pageState);
  };
  if (buf && buf.addEventListener) {
    buf.addEventListener('screenSettled', this._onSettle, {
      feature: 'enableMessageInbox',
      disable: () => self._shutdown()
    });
    // parser 餵資料的途中響鈴：只記下來，餵完的 noteData 一起收。
    buf.onBell = function() {
      if (self._disabled()) return;
      try {
        self._noteRow();
      } catch (err) {
        buf.reportListenerError('bell', self._onSettle, err);
      }
    };
  }
}

MessageInbox.prototype = {
  get state() {
    return this._state;
  },

  onChange: function(fn) {
    this._listeners.add(fn);
    fn(this._state);
    const set = this._listeners;
    return function() {
      set.delete(fn);
    };
  },

  _set: function(patch) {
    const next = Object.assign({}, this._state, patch);
    const keys = Object.keys(patch);
    if (keys.every((k) => next[k] === this._state[k])) return;
    this._state = next;
    this._listeners.forEach(function(fn) {
      fn(next);
    });
  },

  _disabled: function() {
    const buf = this._core && this._core.buf;
    return !!(buf && buf.isListenerDisabled && buf.isListenerDisabled(this._onSettle));
  },

  _shutdown: function() {
    if (this._cancelReply) this._cancelReply();
    this._carry = '';
    this._mail = false;
    this._rowMessages = [];
    this._lastBall = null;
    this.clear();
  },

  // 底列畫完的那一則水球跟上一則不一樣 ⇒ 記下來。
  _noteRow: function() {
    const ball = readFooterWaterball(this._core.buf);
    if (!ball || sameBall(ball, this._lastBall)) return;
    this._lastBall = ball;
    this._rowMessages.push({ kind: 'waterball', from: ball.from, text: ball.text });
  },

  _flushRow: function() {
    const found = this._rowMessages;
    this._rowMessages = [];
    return this._receive(found);
  },

  // App.onData：每個 chunk 都進來。回傳這包新收進的訊息（給測試／呼叫端看）。
  // 出錯算在收件匣自己頭上（停用），不往上丟進連線層。
  noteData: function(data) {
    if (this._disabled()) return [];
    const buf = this._core && this._core.buf;
    if (!buf || typeof buf.reportListenerError !== 'function') return this._noteData(data);
    try {
      return this._noteData(data);
    } catch (err) {
      buf.reportListenerError('data', this._onSettle, err);
      return [];
    }
  },

  _noteData: function(data) {
    // 使用中途關掉：已收的一起收掉（鈴鐺跟著消失）。通知照樣要解析。
    if (!enabled()) this.clear();
    const r = scanMessages(this._carry, data);
    this._carry = r.carry;
    const fromRow = this._rowMessages;
    this._rowMessages = [];
    const footer = fromRow.length > 0 || isFooterWaterball(this._core && this._core.buf);
    const messages = mergeRowMessages(fromRow, r.messages.filter((m) => !(footer && m.col > 1)));
    for (const msg of messages) if (msg.kind === 'waterball') this._lastBall = msg;
    return this._receive(messages);
  },

  // 新讀到的幾則：交給通知（App.notifyMessages），再收進清單。回傳新收進清單的。
  _receive: function(messages) {
    const fresh = messages.filter((m) => !(m.kind === 'waterball' && isOwnRedraw(this._core, m.from, m.text)));
    if (!fresh.length) return [];
    if (this._core && this._core.notifyMessages) this._core.notifyMessages(fresh);
    if (!enabled()) return [];
    const now = this._now();
    let items = this._state.items;
    const added = [];
    for (const msg of fresh) {
      // 跟同類最新一則比（中間夾一則廣播不影響水球的重畫判定，反之亦然）。
      if (isRepaint(items.find((i) => i.kind === msg.kind), msg, now)) continue;
      const item = { id: ++this._seq, kind: msg.kind, from: msg.from, text: msg.text, at: now };
      items = [item].concat(items).slice(0, INBOX_LIMIT);
      added.push(item);
    }
    if (!added.length) return [];
    this._add(items, added.length);
    return added;
  },

  _add: function(items, count) {
    this._set({
      items,
      unread: this._state.open ? 0 : this._state.unread + count
    });
  },

  // screenSettled：標題列的新信提示由無變有 ⇒ 收一則（看得出沒有新信時才重新武裝，
  // 讀完信再來一封會再收一則）。認不出標題列的畫面不動狀態。回傳新收的那則或 null。
  noteScreen: function(row0, pageState) {
    if (!enabled() || this._disabled()) return null;
    const mail = newMailOnScreen(row0, pageState);
    if (mail === null) return null;
    const was = this._mail;
    this._mail = mail;
    if (!mail || was) return null;
    const item = { id: ++this._seq, kind: 'mail', from: '', text: i18n('inbox_newMail'), at: this._now() };
    this._add([item].concat(this._state.items).slice(0, INBOX_LIMIT), 1);
    return item;
  },

  setOpen: function(open) {
    open = !!open;
    this._set(open ? { open: true, unread: 0 } : { open: false });
  },

  toggle: function() {
    this.setOpen(!this._state.open);
  },

  // 全部收掉、不能復原（斷線、關設定、故障停用）。
  clear: function() {
    this._hold([]);
    if (this._state.items.length) this._set({ items: [], unread: 0, open: false });
  },

  // 使用者按「清空」：照樣馬上清掉，留一份 UNDO_MS 內可以復原。前一次清空的還沒過期就併在
  // 一起（重新計時），不會因為再按一次就提早丟掉。
  clearByUser: function() {
    const s = this._state;
    if (!s.items.length) return;
    const held = mergeCleared(s.items, 0, this._held).items;
    this._set({ items: [], unread: 0, open: false });
    this._hold(held);
  },

  undoClear: function() {
    const held = this._held;
    if (!held.length) return;
    this._hold([]);
    this._set(mergeCleared(this._state.items, this._state.unread, held));
  },

  // 小卡的 ✕、時間到：放棄復原，現在的清單不動。
  dismissCleared: function() {
    this._hold([]);
  },

  _hold: function(held) {
    clearTimeout(this._clearTimer);
    this._held = held;
    this._clearTimer = held.length ? setTimeout(() => this.dismissCleared(), UNDO_MS) : null;
    this._set({ cleared: held.length });
  },

  // 點一則水球直接回覆：送的就是使用者自己會按的 Ctrl+R（view.sendKeyAsUser，跟真鍵盤
  // 同一條、同一組序列化閘門），之後的回覆畫面全是 PTT 原生的。pttbbs wmsg.c 兩種水球模式
  // 的第一下 ^R 都指向 swater[0]＝最近一位往來的人（收到水球、自己丟出水球都會換掉它）⇒
  // 不一定是清單裡最新的寄件人。每一下都從畫面認出模式與目前的對象，沒對上就再按 ^R 換人，
  // 認不出就停手（waterball_reply.js）。回傳有沒有開始。
  canReply: function(item) {
    return !!item && item.kind === 'waterball' && !!item.from;
  },

  reply: function(item) {
    if (!this.canReply(item) || this._disabled()) return false;
    const core = this._core;
    const view = core.view;
    if (!view || typeof view.sendKeyAsUser !== 'function') return false;
    this.setOpen(false);
    const latest = latestSender(this._state.items);
    if (!core.buf || typeof core.buf.addEventListener !== 'function') {
      // 認不了畫面：只有最新一位能回（第一下 ^R，跟使用者自己按一樣）。
      if (item.from !== latest) return false;
      view.sendKeyAsUser('r', { ctrlKey: true });
      return true;
    }
    // 最新一位也要認畫面：使用者剛丟過別人時，第一下 ^R 指向的是那個人（waterball_reply.js 檔頭）。
    if (this._cancelReply) this._cancelReply();
    const self = this;
    this._cancelReply = startWaterballReply(core, item.from, latest, {
      onEnd: function() {
        self._cancelReply = null;
      }
    });
    return true;
  },

  // App.onClose：收件匣跟著連線走。
  reset: function() {
    this._shutdown();
  }
};

export function isMessageInboxTarget(el) {
  return !!(el && typeof el.closest === 'function' && el.closest('#' + MESSAGE_INBOX_ID));
}

export default MessageInbox;
