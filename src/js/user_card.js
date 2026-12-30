// 看某個帳號的 PTT 名片，不離開文章、文章列表（docs/user-card.md）。畫面序列（upstream mbbsd/talk.c）：
//   文章或列表 ^U（talk_key_hook，自己存還原畫面）⇒ 使用者名單 Q（userlist_cmd_query_input → t_query）⇒
//   「請輸入使用者代號:」帳號⏎ ⇒ 名片（my_query）⇒ 任意鍵 ⇒ 使用者名單 ← ⇒ 原本的文章或列表。
// 沒有這個帳號 ⇒ 不畫名片，直接回使用者名單。
//
// 使用者按了才查，一次一個人：PTT 會把查詢算進限速，兩次太近也會多等。不存任何人的資料。
import { i18n } from './i18n';
import { PAGE_STATE } from './screen_model';
import { isLiveStatusRow } from './live_mode';
import { atPagerStatusRow } from './long_push_gate';
import { parseVmsgText } from './push_screen';
import { SLOW_STATUS, activityAlertHint, parseActivityAlert } from './activity_alert';
import { isArticleListLanding } from './list_session';
import { articleHasBoardList } from './author_posts';
import { recordFor } from './reading_record';
import { holdWireWhile } from './wire_lease';
import { disconnectedNow, promptPendingNow, serializedOpHint } from './serialized_op_gate';
import { KEY_DISMISS } from './screen_dismiss';
import { waterballGuardKey } from './waterball_row';

const KEY_USERS = '\x15'; // ^U
const KEY_LEFT = '\x1b[D';
const PAUSE_TEXT = '請按任意鍵繼續';
const STEP_MS = 5000;
const STEP_HARD_MS = 12000;
const MAX_BACK_STEPS = 6;
const KIND = 'user-card';
// 名片上不列出來的：下棋戰績、信箱與經濟狀況（看的人用不到）。
const SKIP_LABELS = new Set(['經濟狀況', '私人信箱']);
// 使用者名單的底列（talk.c#userlist 的 caption；開著好友列表時標題會換，底列不變）。
const USERS_FOOTER_RE = /^\s*休閒聊天\s/;
// 使用者名單的一列（talk.c#userlist_renderer）：編號或 UID、呼叫器兩格（「* 」「X)」「f 」…）、帳號。
const USERS_ROW_RE = /^\D?\s*\d+\s+(?:[*fX ][) ]\s*)?([A-Za-z][A-Za-z0-9]{1,11})(?=\s|$)/;
const CHESS_RE = /《\s*五子棋\s*》/;
const USER_ID_RE = /^[A-Za-z][A-Za-z0-9]{1,11}$/;

// 名片畫面 ⇒ { id, nick, fields: [{ label, value }], plan: [列…] }；不是、還沒畫完 ⇒ null。
// 戰績那一列每張名片都有，它上面是固定欄位、下面是使用者自己寫的名片檔（可能有任何字）。
export function parseUserCard(rowTexts, rows) {
  const t = rowTexts || [];
  if (String(t[rows - 1] || '').indexOf(PAUSE_TEXT) < 0) return null;
  const head = /^《ＩＤ暱稱》(\S+) \((.*?)\)\s*(?:《|$)/.exec(String(t[1] || ''));
  if (!head) return null;
  let y = 1;
  const fields = [];
  for (; y < rows - 1 && !CHESS_RE.test(String(t[y] || '')); ++y) {
    if (y === 1) continue;
    for (const m of String(t[y] || '').matchAll(/《([^》]+)》([^《]*)/g)) {
      const label = m[1].trim();
      const value = m[2].replace('(同天內只計一次)', '').trim();
      if (value && !SKIP_LABELS.has(label)) fields.push({ label: label, value: value });
    }
  }
  if (y >= rows - 1) return null;
  const plan = t.slice(y + 1, rows - 1).map((s) => String(s || '').trimEnd());
  while (plan.length && !plan[plan.length - 1]) plan.pop();
  while (plan.length && !plan[0]) plan.shift();
  const none = plan.length === 1 && /^《個人名片》\S+ 目前沒有名片$/.test(plan[0]);
  return { id: head[1], nick: head[2].trim(), fields: fields, plan: none ? [] : plan };
}

// 使用者名單上第 row 列的帳號；不是使用者名單、那一列沒有人（離站中、空白）⇒ null。
export function userListRowId(rowTexts, row) {
  const t = rowTexts || [];
  if (row < 3 || row >= t.length - 1 || !USERS_FOOTER_RE.test(String(t[t.length - 1] || ''))) return null;
  const m = USERS_ROW_RE.exec(String(t[row] || ''));
  return m ? m[1] : null;
}

// facts＝列表 session 每次 settle 算好的那一份（list_session._collectFacts）：rowTexts、rows，認列表另外
// 要游標、反白與 kind。
export function classifyCardScreen(facts) {
  const { rowTexts, rows } = facts;
  const t = rowTexts || [];
  const last = String(t[rows - 1] || '');
  const alert = parseActivityAlert(t, rows);
  if (alert) return { kind: 'alert', alert: alert };
  const card = parseUserCard(t, rows);
  if (card) return { kind: 'card', card: card };
  if (parseVmsgText(last) != null || last.indexOf(PAUSE_TEXT) >= 0) return { kind: 'notice' };
  if (t.slice(0, 4).some((s) => /^\s*請輸入使用者代號:/.test(String(s || '')))) return { kind: 'askId' };
  if (USERS_FOOTER_RE.test(last)) return { kind: 'users' };
  if (atPagerStatusRow(last)) return { kind: 'article' };
  if (isArticleListLanding(facts)) return { kind: 'list' };
  return { kind: 'other' };
}

export function UserCardSession(core, view, termBuf, queue) {
  this._core = core;
  this._view = view;
  this._termBuf = termBuf;
  this._queue = queue;
  this.active = false;
  // 框的狀態（null＝沒開）：{ phase: 'loading'|'card'|'closing'|'error', id, card, message, busy, posts }；
  // busy＝還沒退回原本的畫面，posts＝這裡找得到他在這個板的文章（author_posts.js）。
  this.state = null;
  this.onChange = null;
  this._reset('');
  holdWireWhile(core, 'userCard', () => (this.active ? i18n('userCard_loading') : null));
}

UserCardSession.prototype = {
  _reset: function(id) {
    this._id = id;
    this._home = 'article'; // 從哪裡查的、要退回哪裡：'article' | 'list' | 'users'（使用者名單上點一列）
    this._posts = false;
    this._listFrozen = false; // 列表好讀由 beginOverlayTrip 凍著，收尾要 endOverlayTrip
    this._bookmark = null;
    this._closing = false; // 使用者已經按了關閉，等退回去
    this._backSteps = 0;
  },

  _emit: function(patch) {
    this.state = patch && Object.assign({ id: this._id, card: null, message: '' }, patch, { busy: this.active, posts: this._posts });
    if (this.onChange) this.onChange(this.state);
  },

  // 選單要不要放「看名片」：文章裡、文章列表上（含搜尋結果；信箱、看板列表不算）。
  available: function() {
    return this._termBuf.pageState === PAGE_STATE.READING || this._onList();
  },

  _onList: function() {
    const ls = this._core.listSession;
    return !!ls && (ls.overlayTripReady() || isArticleListLanding(ls.currentFacts()));
  },

  // 現在查得了嗎：回提示用的語系鍵，可以就回 null（同 CommentEditSession.blocked）。
  blocked: function() {
    const buf = this._termBuf;
    if (disconnectedNow(this._core)) return 'longPushError_disconnected';
    if (this.active || serializedOpHint(this._core)) return 'longPushError_busy';
    if (this._onList()) {
      // 列表好讀的背景補頁也會開提問（跳號）；^U 排在它後面，不必擋。
      const free = this._core.listSession.overlayTripReady() || !promptPendingNow(this._core);
      return free ? null : 'longPushError_busy';
    }
    if (buf.pageState !== PAGE_STATE.READING) return 'longPushError_notArticle';
    const last = buf.getRowText(buf.rows - 1, 0, buf.cols);
    if (isLiveStatusRow(last) || !atPagerStatusRow(last) || promptPendingNow(this._core)) return 'longPushError_busy';
    return null;
  },

  // 使用者名單上點一列（App._sendRowEnter）：看他的名片。PTT 的 Enter 是邀請聊天，點一下太容易按到。
  // 回 true＝這一下是我們的（忙的時候給提示，也不送 Enter）。
  openFromUserList: function(row) {
    const buf = this._termBuf;
    const rows = [];
    for (let r = 0; r < buf.rows; ++r) rows.push(buf.getRowText(r, 0, buf.cols));
    const id = userListRowId(rows, row);
    if (!id) return false;
    this.open(id, true);
    return true;
  },

  _usersBlocked: function() {
    if (disconnectedNow(this._core)) return 'longPushError_disconnected';
    return this.active || serializedOpHint(this._core) || promptPendingNow(this._core) ? 'longPushError_busy' : null;
  },

  open: function(id, fromUsers) {
    if (!USER_ID_RE.test(String(id || ''))) return false;
    const blocked = fromUsers ? this._usersBlocked() : this.blocked();
    if (blocked) {
      this._view.flashListHint(i18n(blocked), 5000);
      return false;
    }
    this._reset(id);
    if (fromUsers) this._home = 'users';
    else if (this._onList()) this._home = 'list';
    // 出發前就看好：回來那一刻列表好讀可能正在背景補頁，看畫面認不出是列表。
    this._posts = this._home === 'list' || (this._home === 'article' && articleHasBoardList(this._core));
    this.active = true;
    const ls = this._core.listSession;
    const list = this._home === 'list' ? ls.beginOverlayTrip() : null;
    this._listFrozen = !!list;
    // 看到第幾列要在切到原生鏡像之前量（列表好讀的那份 beginOverlayTrip 量好了）。
    const own = { view: this._view, buf: this._termBuf };
    this._bookmark = recordFor(this._core).begin('user-card', list ? { ...own, list: list, listOwner: ls } : own);
    const er = this._core.easyReading;
    if (this._home === 'article' && er && er._enterFunctionMode) er._enterFunctionMode();
    for (const s of [list ? null : ls, this._core.boardListSession])
      if (s && s.beginExternalNavigation) s.beginExternalNavigation();
    this._emit({ phase: 'loading' });
    const guard = waterballGuardKey(this._termBuf);
    // 已經在使用者名單 ⇒ 直接查。照帳號查，不移游標：名單隨時會重排。
    const ask = (keys) =>
      this._step(keys, ['askId'], () =>
        this._step(id + '\r', ['card', 'users', 'alert', 'notice'], (s) => this._onAnswer(s))
      );
    if (fromUsers) ask(guard + 'Q');
    else this._step(guard + KEY_USERS, ['users'], () => ask('Q'));
    return true;
  },

  _enqueue: function(keys, expect, onDone, onFail) {
    this._queue.enqueue({
      kind: KIND,
      keys: keys,
      fullRepaint: false,
      probe: false,
      timeoutMs: STEP_MS,
      hardTimeoutMs: STEP_HARD_MS,
      expect: (snapshot, facts) => {
        const s = classifyCardScreen(facts);
        return expect(s) ? s : false;
      },
      onDone: (s) => this.active && onDone(s),
      onFail: () => this.active && onFail(),
      onFlushed: () => this.active && this._finish()
    });
  },

  _step: function(keys, kinds, done) {
    this._enqueue(
      keys,
      (s) => kinds.indexOf(s.kind) >= 0,
      (s) => (this._closing ? this._back() : done(s)),
      () => this._fail(i18n('userCard_failed'))
    );
  },

  _onAnswer: function(s) {
    if (s.kind === 'card') {
      this._emit({ phase: 'card', card: s.card });
      return this._back();
    }
    if (s.kind === 'alert') {
      // 「限速中」是站方要使用者本人看到的 ⇒ 不替他按掉（activity_alert.js 檔頭）。
      if (s.alert.status === SLOW_STATUS) {
        this._emit({ phase: 'error', message: activityAlertHint(s.alert) });
        return this._finish();
      }
      return this._fail(s.alert.reason || i18n('userCard_failed'));
    }
    this._fail(i18n(s.kind === 'users' ? 'userCard_notFound' : 'userCard_failed'));
  },

  _fail: function(message) {
    if (!this._closing) this._emit({ phase: 'error', message: message });
    this._back();
  },

  // 照原路退回文章或列表：看眼前是哪一張就收哪一層，畫面換了才收下一層。
  _back: function() {
    const now = classifyCardScreen(this._core.listSession.currentFacts()).kind;
    let keys = { card: KEY_DISMISS, alert: KEY_DISMISS, notice: KEY_DISMISS, askId: '\r', users: KEY_LEFT }[now];
    if (now === this._home) {
      // 一開始就沒離開過的（^U 沒反應）請 PTT 重畫一次，好讀才會接回來。
      if (this._backSteps) return this._finish(true);
      keys = '\f';
    }
    if (!keys || ++this._backSteps > MAX_BACK_STEPS) return this._finish();
    this._enqueue(
      keys,
      (s) => s.kind !== 'other' && (s.kind !== now || keys === '\f'),
      () => this._back(),
      () => this._finish()
    );
  },

  // landed：真的回到原本的文章或列表了。文章的長頁一直都在（easy_reading.awayFromArticle），但重畫之後各列的高度要重量一次，
  // 只照原來的像素捲會偏掉好幾列 ⇒ 照「第幾列」還原。回來那一幀已經畫完、不會再有下一頁 ⇒ 馬上套用。
  _finish: function(landed) {
    // 先放掉：列表切回原生時會清佇列，在飛那一步的 onFlushed 不可以再收一次尾。
    this.active = false;
    // 列表好讀可能不接（退回來的不是同一個板）⇒ 一樣算沒回來。
    if (this._listFrozen) landed = this._core.listSession.endOverlayTrip(!!landed);
    const rec = recordFor(this._core);
    rec.end(this._bookmark, landed ? 'done' : 'fail', { only: this._home });
    rec.releaseExternal();
    // 名片留著：框裡的鈕要等回到原本的畫面才能按。
    this._emit(this._closing || (this.state && this.state.phase === 'loading') ? null : this.state);
    if (this._home !== 'article') return;
    const er = this._core.easyReading;
    if (landed && er && er._advanceScrollRestore) er._advanceScrollRestore();
    if (er && er.onWireIdle) er.onWireIdle({ force: true });
  },

  // 關掉框。還沒退回去 ⇒ 等退完才關：先關的話使用者的下一個鍵會打進使用者名單。
  close: function() {
    if (!this.state) return;
    if (!this.active) return this._emit(null);
    this._closing = true;
    this._emit(Object.assign({}, this.state, { phase: 'closing' }));
  },

  onDisconnect: function() {
    if (!this.active) return;
    if (!this.state || this.state.phase !== 'card') this._emit({ phase: 'error', message: i18n('longPushError_disconnected') });
    this._finish();
    this._queue.flushKind(KIND);
  }
};
