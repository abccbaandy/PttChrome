// 斷線重連後回到原處（docs/reading-record.md「斷線重連」）。
//
// 斷線那一刻向閱讀紀錄領一張書籤（使用者眼睛看到的位置），連同「本篇是哪一篇」
// （AID）一起收著；重新連線、登入回到主功能表後，用 AID 跳文同一套機器
// （aid_navigation.startResume）把人帶回去，落地後的列／視野由閱讀紀錄的決策表
// （'reconnect-resume'）交給各畫面擁有者的還原器。
//
// 為什麼要另外記 AID：PTT 的 session（每個板的 getkeep 游標）跟著斷線一起死了，
// 重連後只能重新導航；開文章只准用 AID（編號會因刪文漂移，開錯篇比停在列表糟，
// 見 aid_navigation.js 檔頭），所以書籤裡的列號之外還要知道是哪一篇。斷線當下已經
// 沒有連線可以按 Q 問，只能用免費路徑（網址列／跳文落地記下的那篇）；問不到就退回
// 那篇所在的列表。
//
// 待回目標平常只在記憶體（同 deep link 的 pending）。存檔（localStorage SNAPSHOT_KEY）兩種：
//   - Android APK 被系統回收（docs/android-app.md「renderer 被回收」）：App 切到背景
//     （'pttandroid:stop'）時存，重建的頁面（config.restored）開機接回（pref reconnectResume）。
//   - 開站回到上次的地方（pref resumeLastPlace，預設開；docs/reading-record.md「開站回到上次的
//     地方」）：分頁切到背景／關掉（visibilitychange hidden、pagehide）時存，下一次開站接回。
//     手機瀏覽器回收分頁、使用者關掉再開，都像原生 App 一樣回到上次讀的文章或列表。出發前
//     有一段倒數提示可以取消；deep link 進來時以 deep link 為準（同一套 superseded）。
//   兩者都要求「存的那一刻已登入、連線中」才算新位置；接回途中（已出發、還沒落地）存出發的
//   那份計畫；算不出時若手上還有待回目標（斷線後還沒重連登入、開站接回倒數中）就存那份，
//   否則清掉存檔（登出已作廢待回目標 ⇒ 登出後關掉不會在下次跳走）；開機讀一次就刪，
//   太舊（SNAPSHOT_MAX_AGE_MS）不接。
//
// 收手條件（未知就不動，寧可停在 PTT 給的位置）：
//   - 自己登出（logout）不算斷線，不回去。
//   - 這條連線從沒登入過（還在登入畫面就斷了）不重記：保留上一份待回目標，連續幾次
//     重連失敗之後登入成功仍回得去。
//   - 登入後使用者先動了（離開主功能表）、或 deep link 也在等登入（使用者剛給的連結
//     比斷線前的位置新）⇒ 作廢。
//   - 登入途中被超額信箱帶進信件列表（check_mailbox_quota）⇒ 作廢：整理完才回主功能表。
//   - 使用者關掉了（pref reconnectResume，預設開）：斷線時不記，重連途中才關也不出發
//     ⇒ 停在 PTT 原生的登入落點（主功能表）。
//   - PTT 因為搜尋太頻繁把人踢掉（斷線那一刻畫面是 read.c#select_by_aid／select_read 的
//     vmsg「偵測到異常高頻自動搜尋行為…」，之後 abort_bbs）⇒ 作廢：回到原處本身就是一次
//     #AID 搜尋，重連就再送等於火上加油（upstream b4d9a0e 起由 activity service 判定）。
//   - PTT 說帳號限速中（activity_slow.js 還記著）⇒ 不自動出發，改留著（_held），提示問「還是回去」；
//     使用者按了才走，自己離開主功能表或按「不用了」就作廢。

import { STORAGE_KEYS } from './user_data_keys';
import { readJson, writeJson, removeData } from './user_data';
import { isMainMenuRow } from './aid_navigation';
import { recordFor } from './reading_record';
import { boardNameFromKey } from './screen_titles';
import { readEffectivePrefs } from './pref_storage';
import { isAndroidApp, androidRestored, STOP_EVENT } from './android_bridge';
import { slowNow, slowUntilNote } from './activity_slow';

// 開站接回時，登入回到主功能表後先倒數這麼久（提示上有「取消」）才出發。
export const OPEN_RESUME_DELAY_MS = 2500;
export const RESUME_TOAST_ID = 'resumeLastPlace';

export const SNAPSHOT_KEY = STORAGE_KEYS.rendererResume;
// 回收後多久內回來還接得回去。再久的位置使用者多半不記得了，跳過去反而突兀。
export const SNAPSHOT_MAX_AGE_MS = 12 * 60 * 60 * 1000;

// 讀一次就刪：開機只接這一次，之後的重連要自己再存。
function readSnapshot() {
  const snap = readJson('rendererResume');
  removeData('rendererResume');
  return snap;
}

// 存檔 → 待回目標。純函式：太舊、形狀不對都回 null。
export function planFromSnapshot(snap, now) {
  if (!snap || typeof snap !== 'object' || typeof snap.at !== 'number') return null;
  if (!(now - snap.at >= 0 && now - snap.at <= SNAPSHOT_MAX_AGE_MS)) return null;
  const plan = snap.plan;
  if (!plan || typeof plan.board !== 'string' || !plan.board) return null;
  if (plan.kind !== 'article' && plan.kind !== 'list') return null;
  if (plan.kind === 'article' && !plan.aid) return null;
  return plan;
}

// 斷線那一刻的畫面是不是 PTT「搜尋太頻繁」的踢人訊息（任何一列有那段字）。
export function kickedForSearchFlood(buf) {
  if (!buf || typeof buf.getRowText !== 'function') return false;
  const rows = buf.rows || 24;
  for (let y = 0; y < rows; ++y) {
    if ((buf.getRowText(y, 0, buf.cols || 80) || '').indexOf('異常高頻自動搜尋') >= 0) return true;
  }
  return false;
}

function enabled() {
  return !!readEffectivePrefs().reconnectResume;
}

function openEnabled() {
  return !!readEffectivePrefs().resumeLastPlace;
}

// 開機要不要接回存檔。純函式：APK 回收重建且 reconnectResume 開著 ⇒ 'restored'（照舊直接
// 出發）；其餘（一般開站、APK 正常開啟、重建但只開了 resumeLastPlace）⇒ resumeLastPlace
// 開著才 'open'（倒數、可取消）；都關 ⇒ null。
export function bootResumeMode(restored, prefs) {
  const p = prefs || {};
  if (restored && p.reconnectResume) return 'restored';
  return p.resumeLastPlace ? 'open' : null;
}

const placeOf = (plan) => plan.board + (plan.kind === 'article' ? ' 的文章' : ' 看板');

export function isResumeToastTarget(el) {
  return !!(el && el.closest && el.closest('#' + RESUME_TOAST_ID));
}

// 書籤＋本篇身分 → 重連後要去哪。純函式。
//   { kind:'article', board, aid, bookmark } ：回到那篇文章（列由書籤還原）
//   { kind:'list', board, num, bookmark }    ：回到那個板的文章列表；num ＝斷線前
//                                              游標停的那篇（搜尋結果／文摘的編號是
//                                              另一個空間，不帶）
//   null                                       ：沒有可回的地方（主功能表、看板列表、
//                                              站內信、精華區…）
// post：{ board, aid } | null（aid_navigation.currentPostAid）。
// 文章沒有 AID 時退回那篇所在的列表，但只在列表的板就是文章的板時（身後的列表
// 可能是跳文之前的另一個板）。
export function resumePlanFrom(bm, post) {
  if (!bm) return null;
  const art = bm.article;
  if (art && post && post.aid && post.board)
    return { kind: 'article', board: post.board, aid: post.aid, bookmark: bm };
  const list = bm.list;
  const board = list ? boardNameFromKey(list.board) : null;
  if (!board) return null;
  if (art && !(art.board && String(art.board).toLowerCase() === board.toLowerCase())) return null;
  const plain = list.mode === 'plain';
  return {
    kind: 'list',
    board: board,
    num: plain && list.cursorNum > 0 ? list.cursorNum : null,
    // 搜尋結果／文摘：回到的是完整列表（另一個編號空間），不還原視野。
    bookmark: plain ? bm : Object.assign({}, bm, { list: null })
  };
}

export function ReconnectResume(core, view, termBuf) {
  this._core = core;
  this._view = view;
  this._termBuf = termBuf;
  // resumePlanFrom 的輸出 | null。
  this._pending = null;
  // 這條連線看過主功能表了嗎（＝登入完成）。capture() 時清掉。
  this._loggedIn = false;
  if (termBuf && termBuf.addEventListener) {
    termBuf.addEventListener('change', this._onFrame.bind(this), { owner: 'reconnectResume' });
    termBuf.addEventListener('screenSettled', this._onSettled.bind(this), { owner: 'reconnectResume' });
  }
  // 倒數中的出發（開站接回）：{ timer, plan } | null。
  this._countdown = null;
  // 因為 PTT 限速中而沒有自動出發、等使用者決定的那份 | null。
  this._held = null;
  if (core && core.activitySlow)
    core.activitySlow.onChange(() => {
      if (this._held) this._showHeld(); // 限速結束了：提示不要還寫著限速中
    });
  // 已交給 aid_navigation.startResume、可能還在途中的那份計畫 | null。途中（nav.resuming()）
  // 切到背景時存它：途中的畫面（主功能表、s 選板、看板列表）不是使用者上次的地方。
  this._dispatched = null;
  if (typeof window !== 'undefined' && window.localStorage) {
    // 開機讀一次就刪：APK 回收重建或開站接回（各自的開關）才用，否則丟掉。
    const snap = readSnapshot();
    const mode = bootResumeMode(isAndroidApp() && androidRestored(), readEffectivePrefs());
    if (mode) {
      const plan = planFromSnapshot(snap, Date.now());
      this._pending = plan && mode === 'open' ? Object.assign({}, plan, { fromOpen: true }) : plan;
      this._diag('restoreSnapshot', { mode: mode, kind: this._pending ? this._pending.kind : null });
    }
    const save = this.saveSnapshot.bind(this);
    if (typeof window.addEventListener === 'function') {
      if (isAndroidApp()) window.addEventListener(STOP_EVENT, save);
      // 分頁切到背景／關掉：手機瀏覽器回收分頁之前一定先經過 hidden。
      window.addEventListener('pagehide', save);
    }
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function')
      document.addEventListener('visibilitychange', function() {
        if (document.visibilityState === 'hidden') save();
      });
  }
}

ReconnectResume.prototype = {
  _diag: function(name, info) {
    const rec = this._core && this._core.debugRecorder;
    if (rec && rec.log) rec.log('reconnectResume.' + name, info);
  },

  // App.onClose：**要在任何畫面擁有者被 disable／reset 之前**呼叫（列表 session 的
  // disable 會丟掉看板身分，aidNavigation.reset 會清掉跳文落地的那篇）。
  // loggedOut：這次斷線是使用者自己登出。
  capture: function(loggedOut) {
    // 倒數中斷線：那份計畫作廢（重連後照斷線這一刻的位置重新算）。接回途中斷線同理。
    this._cancelCountdown();
    this._dispatched = null;
    // 因為限速還沒回去的那份：人還停在主功能表，再斷線一次仍是要回那裡。
    const held = this._held;
    this._dropHeld();
    const wasLoggedIn = this._loggedIn;
    this._loggedIn = false;
    if (loggedOut) {
      this.discard('logout');
      return;
    }
    // 還沒登入就斷了：畫面是登入流程，沒有閱讀位置；保留上一份。
    if (!wasLoggedIn) return;
    if (!enabled()) {
      this.discard('disabled');
      return;
    }
    if (kickedForSearchFlood(this._termBuf)) {
      this.discard('search-flood');
      return;
    }
    const core = this._core;
    const bm = recordFor(core).begin('reconnect-resume', { view: this._view, buf: this._termBuf });
    const nav = core.aidNavigation;
    const post = bm.article && nav && nav.currentPostAid ? nav.currentPostAid() : null;
    this._pending = resumePlanFrom(bm, post) || held;
    this._diag('capture', this._pending
      ? { kind: this._pending.kind, board: this._pending.board, aid: this._pending.aid || null, num: this._pending.num || null }
      : { kind: null });
  },

  // APK 切到背景：把「現在斷線的話要回哪」存起來（不動 _pending、不算斷線）。
  // 關掉了、沒有可回的地方（也沒有待回目標）⇒ 清掉存檔。
  saveSnapshot: function() {
    let plan = null;
    const want = openEnabled() || (isAndroidApp() && enabled());
    // 接回途中：出發的那份計畫優先於途中畫面算出來的位置（主功能表算不出、途中的看板列表
    // 會算成「回到列表」）。落地／失敗後（nav 放手）就作廢，之後以書籤算出的新位置為準。
    const nav0 = this._core && this._core.aidNavigation;
    if (this._dispatched && !(nav0 && nav0.resuming && nav0.resuming())) this._dispatched = null;
    if (want && this._dispatched) {
      plan = this._dispatched;
    } else if (this._loggedIn && want && this._core && this._core.connectState === 1) {
      const core = this._core;
      const bm = recordFor(core).begin('reconnect-resume', { view: this._view, buf: this._termBuf });
      const nav = core.aidNavigation;
      const post = bm.article && nav && nav.currentPostAid ? nav.currentPostAid() : null;
      plan = resumePlanFrom(bm, post);
    }
    // 現在算不出要回哪（斷線後還沒重連登入、開站接回倒數中還停在主功能表），但手上還有
    // 待回目標 ⇒ 那就是使用者上次的地方，存它而不是清檔。登出已經在 capture 作廢待回目標，
    // 所以這裡不會讓「登出後關掉」下次跳走。
    if (!plan && want) plan = this._pending || (this._countdown && this._countdown.plan) || this._held || null;
    // fromOpen 不存：重開時由 bootResumeMode 決定。
    if (plan && plan.fromOpen) {
      plan = Object.assign({}, plan);
      delete plan.fromOpen;
    }
    // 存不下（被擋／滿了）：回收後就回不去，跟以前一樣（writeJson 安靜放棄）。
    if (plan) {
      // 書籤裡的畫面擁有者是物件參照，存不下也用不到（還原走 core 上的現役擁有者）。
      const bookmark = Object.assign({}, plan.bookmark, { listOwner: null, boardListOwner: null });
      writeJson('rendererResume', { at: Date.now(), plan: Object.assign({}, plan, { bookmark: bookmark }) });
    } else {
      removeData('rendererResume');
    }
    this._diag('saveSnapshot', { kind: plan ? plan.kind : null });
  },

  discard: function(reason) {
    this._cancelCountdown();
    this._dropHeld();
    // _dispatched 不在這裡清：接回途中每次離開主功能表都會走到 discard('moved')。
    if (!this._pending) return;
    this._diag('discard', { reason: reason });
    this._pending = null;
  },

  // 這條連線到過主功能表了嗎（＝登入完成）。App.onClose 要在 capture() 之前問。
  loggedInThisConnection: function() {
    return !!this._loggedIn;
  },

  hasPending: function() {
    return !!(this._pending || this._countdown);
  },

  // 有一份位置因為限速而沒回去，正在等使用者決定。
  holding: function() {
    return !!this._held;
  },

  // 自動出發的唯一入口：限速中就先留著，問使用者。
  _depart: function(plan) {
    if (!slowNow(this._core)) return this._dispatch(plan);
    this._diag('hold', { kind: plan.kind, board: plan.board });
    this._held = plan;
    this._showHeld();
  },

  _showHeld: function() {
    const plan = this._held;
    const slow = slowNow(this._core);
    this._showToast(
      (slow ? 'PTT 限速中' + slowUntilNote(slow) + '，' : '') + '還沒回到 ' + placeOf(plan),
      [
        ['還是回去', () => {
          this._dropHeld();
          this._dispatch(plan);
        }],
        ['不用了', () => this._dropHeld()]
      ]
    );
  },

  _dropHeld: function() {
    if (!this._held) return;
    this._held = null;
    this._hideToast();
  },

  // 開站接回的倒數：提示＋「取消」。倒數完再確認一次還在主功能表才出發。
  _startCountdown: function(plan) {
    const self = this;
    const timer = setTimeout(function() {
      if (!self._countdown || self._countdown.timer !== timer) return;
      self._countdown = null;
      self._hideToast();
      self._depart(plan);
    }, OPEN_RESUME_DELAY_MS);
    this._countdown = { timer: timer, plan: plan };
    this._showToast('即將回到上次的地方：' + placeOf(plan), [['取消', () => this.cancel()]]);
    this._diag('countdown', { kind: plan.kind, board: plan.board });
  },

  _cancelCountdown: function() {
    if (!this._countdown) return;
    clearTimeout(this._countdown.timer);
    this._countdown = null;
    this._hideToast();
  },

  // 使用者按了「取消」：停在主功能表，這次不回去。
  cancel: function() {
    if (!this._countdown && !this._pending) return;
    this._diag('cancel', {});
    this._cancelCountdown();
    this._pending = null;
  },

  // buttons：[[字, 按下做什麼]…]。
  _showToast: function(message, buttons) {
    if (typeof document === 'undefined') return;
    let el = document.getElementById(RESUME_TOAST_ID);
    if (!el) {
      el = document.createElement('div');
      el.id = RESUME_TOAST_ID;
      el.setAttribute('role', 'status');
      const text = document.createElement('span');
      text.className = 'resumeLastPlaceText';
      // App 的滑鼠入口在 window：不搶 #t 焦點、不外傳成點終端機（App._onUploadLayer 也認它）。
      el.addEventListener('mousedown', function(e) {
        e.preventDefault();
        e.stopPropagation();
      });
      el.addEventListener('mouseup', function(e) {
        e.stopPropagation();
      });
      el.appendChild(text);
      document.body.appendChild(el);
    }
    el.querySelector('.resumeLastPlaceText').textContent = message;
    el.querySelectorAll('button').forEach((b) => b.remove());
    for (const [label, run] of buttons) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'resumeLastPlaceCancel';
      btn.textContent = label;
      btn.addEventListener('click', function(e) {
        e.stopPropagation();
        run();
      });
      el.appendChild(btn);
    }
    el.hidden = false;
  },

  _hideToast: function() {
    if (typeof document === 'undefined') return;
    const el = document.getElementById(RESUME_TOAST_ID);
    if (el) el.hidden = true;
  },

  _dispatch: function(plan) {
    const core = this._core;
    const nav = core.aidNavigation;
    const dl = core.deepLinkController;
    if (core.connectState !== 1 || !this._atMainMenu() || !nav || nav.active || (dl && dl.hasPending && dl.hasPending())) {
      this._diag('discard', { reason: 'superseded' });
      return;
    }
    // 同 deep_link_controller._dispatch：AutoLogin 的「請按任意鍵 ⇒ 送空白」會踩到
    // 進板畫面，打亂序列正在等的那一幀。
    if (core.autoLogin && core.autoLogin.stop) core.autoLogin.stop();
    this._diag('dispatch', { kind: plan.kind, board: plan.board, fromOpen: !!plan.fromOpen });
    if (nav.startResume(plan)) this._dispatched = plan;
  },

  _atMainMenu: function() {
    const buf = this._termBuf;
    if (!buf || !buf.getRowText) return false;
    return isMainMenuRow(buf.getRowText(0, 0, buf.cols));
  },

  _inMailList: function() {
    const buf = this._termBuf;
    return !!(buf && typeof buf.isMailListScreen === 'function' && buf.isMailListScreen());
  },

  // 每次重畫：主功能表畫出來就算登入過。使用者可能還沒靜止就按了下一個鍵，只在靜止時看會漏掉，
  // 之後整條連線都被當成沒登入（發文、寄信說「要先登入」）。出發仍等靜止。
  _onFrame: function() {
    if (this._loggedIn || this._core.autoLogin?.screenIsStale?.()) return;
    if (this._atMainMenu()) this._loggedIn = true;
  },

  _onSettled: function() {
    // 重連後還沒清過的畫面是上一條連線的，什麼都不能判。
    if (this._core.autoLogin?.screenIsStale?.()) return;
    if (!this._atMainMenu()) {
      // 登入後不在主功能表 ＝使用者自己走開了（我們只在主功能表出發）。
      if (this._loggedIn) this.discard('moved');
      // 登入完成前就進了信件列表＝超額信箱（mbbsd.c#user_login → check_mailbox_quota 不進
      // 主功能表、直接 m_read()；登入前沒有別條路會進信件列表）。整理完自己回主功能表可能是
      // 好幾分鐘後，那時才跳回斷線前的位置等於搶走畫面 ⇒ 作廢。
      else if (this._inMailList()) this.discard('mailbox');
      return;
    }
    this._loggedIn = true;
    if (!this._pending) return;
    const core = this._core;
    if (core.connectState !== 1) return;
    if (!(this._pending.fromOpen ? openEnabled() : enabled())) {
      this.discard('disabled');
      return;
    }
    // deep link 先登記了（同一次 settle 它會先跳，已在跑也一樣）：使用者剛給的連結
    // 比斷線前的位置新。
    const dl = core.deepLinkController;
    const nav = core.aidNavigation;
    if ((dl && dl.hasPending && dl.hasPending()) || !nav || nav.active) {
      this.discard('superseded');
      return;
    }
    const plan = this._pending;
    this._pending = null;
    if (plan.fromOpen) {
      // 開站接回：使用者可能根本不想回去 ⇒ 先倒數、可取消。
      if (core.autoLogin && core.autoLogin.stop) core.autoLogin.stop();
      this._startCountdown(plan);
      return;
    }
    this._depart(plan);
  }
};

export default ReconnectResume;
