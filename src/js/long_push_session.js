// 長推文一鍵發送的狀態機（探路 ＋ 送出）。
//
// 使用者在右鍵選單開的輸入框打一大段話 → long_push.js 依 Big5 byte 上限切成 N 則
// → 這裡把每一則都跑完一次完整的 PTT 推文互動（X → 型別 → 內容 → 確定[y/N]），
// 撞到冷卻就等，等完繼續。整段期間 term_view / pttchrome 的輸入入口靠 `active`
// 擋掉使用者按鍵（比照 aid_navigation.active），畫面上蓋一層進度遮罩。
//
// ---- 三階段 ----
//   preflight  使用者一按 X 就先送一個 X 問 PTT「這篇推得了嗎」，讀完答案再退出
//              推文流程、按 ⏎ 回原文章。推不了就把 PTT 的**原話**交給錯誤框，
//              使用者一個字都不必打（startPreflight / _afterProbeX）。
//   armed      探完路、輸入框開著、使用者在打字。**線路真的空著 ⇒ active=false**，
//              但 busy=true（畫面還是我們的，見 easy_reading._wireBusy）。
//   sending    逐則送出。沿用 armed 採好的錨點／閱讀位置／AID，絕不重採。
//
// ---- 為什麼每一步都得先讀畫面才能決定送什麼 ----
// bbs.c#recommend 的型別選單（1a）與「作者本人／時間太近」（1b/1c）是互斥分支，
// 而 1b/1c 沒有型別選單。**第 2 則起 90 秒內一定走 1c**（bbs.c#comment，寫死 90 秒的
// lastcomment 比較，舊名 lastrecommend），這時若照第 1 則的劇本送一個 "1"，那個 1 會直接變成推文
// 內容。所以每一步都是「送鍵 → 等 settle → classifyPushScreen → 才決定下一步」，
// 完成判定一律看內容不看時間（CommandQueue 的核心契約）。
//
// ---- 三個刻意的保守選擇 ----
// 1. **推文流程裡不用 fullRepaint／probe（兩者都會送 Ctrl-L）**：型別選單那一格是 vkey() 取
//    單一 byte（bbs.c#comment `type = vkey()`），非數字一律當 RECTYPE_DEFAULT＝推。萬一 Ctrl-L 沒有被
//    io.c#system_key_hook 完全吃掉，就是在使用者沒選的情況下推出去。這個功能會把
//    內容寫進公開看板，「送錯」比「失敗」嚴重得多 ⇒ 逾時直接失敗，停在原生畫面。
// 2. **未知畫面一律停手**（classifyPushScreen 回 'other'/'fatal'）：繼續盲送鍵在
//    PTT 上等於亂按快捷鍵。
// 2.5 **每次在列表按 X 之前，先確認游標指的還是原篇**。第 2 則起的 X 是在列表按
//    的（bbs.c#read_post 對 RP_COMMENT（舊名 RET_DORECOMMEND）一律
//    `comment(...); return FULLUPDATE;` ⇒ 推完必定離開 pager），而列表游標
//    crs_ln 只是 .DIR 行號、不綁文章身分 ⇒ 板上一有增刪就同編號≠同一篇，第 2 則
//    會推到別篇（使用者實測，熱門版）。判準與重新定位見 long_push_anchor.js。
// 3. **每則的內容長度用當下畫面校正**（見 _enqueueContent）：估短了只是多切一則，
//    估長了會踩到 vgetstring 的 DBCS 保護 → vkey_purge() 連 Enter 一起清掉 → 卡死。
//
// 位移模型：`_text` 是使用者打的原文（已過 stripNonBig5），`_offset` 是「已經送出
// 到哪個字」。每次要送就拿 `_text.slice(_offset)` 現切一段（splitPushSpans），所以
// 長度上限中途變準時，剩下的內容會**重新**依新上限分段；中止時交給剪貼簿的也是
// 原文的一段 slice，不是切開又接回去的版本。
//
// 詳見 docs/long-push.md。

import { u2b } from './string_util';
import { PUSH_TYPE_KEY, pushMaxBytes, splitPushSpans, splitModernCommentSpans, fitsModernLine } from './long_push';
import { classifyPushScreen, detectIpLogged, detectAlignedComments } from './push_screen';
import {
  articleAnchor,
  captureCursorAnchor,
  checkCursorAnchor,
  findAnchorRowNum,
  anchorMatchCount
} from './long_push_anchor';
import { aidSearchLanded } from './aid_navigation';
import { parseActivityAlert, activityAlertHint } from './activity_alert';
import { toPostAid } from './aid_codec';
// 收尾鍵（Ctrl-C 取消輸入列／確認列，空白鍵收掉 vmsg 橫幅）與完整的 pttbbs 出處
// 註解都在 screen_dismiss.js，與「滑鼠點空白處關框」**共用同一份**。
// 不要在這裡再定義第二份。
import { KEY_ABORT, KEY_DISMISS } from './screen_dismiss';
import { recordFor } from './reading_record';
import { isLiveRepeatPrompt, LIVE_REPEAT_DECLINE } from './open_prompt';
import { PAGE_STATE } from './screen_model';
import { holdWireWhile, wireLeaseHint } from './wire_lease';
import { serializedOpHint, disconnectedNow, promptPendingNow, PROMPT_PENDING_HINT } from './serialized_op_gate';
import { parseArticleTitle } from './comment_parse';
import { listPushTarget, listPushFactsOf, sameListPushTarget } from './list_push';

function isLiveScreen(buf) {
  return !!(buf && typeof buf.isLiveScreenNow === 'function' && buf.isLiveScreenNow());
}

// facts（list_session._collectFacts）的底列文字。
function lastRow(facts) {
  const texts = facts && facts.rowTexts;
  return texts && texts.length ? texts[texts.length - 1] : '';
}

// 這一幀是推文流程在等我們回答嗎（'busy' 是 PTT 自己在忙，不是在等我們）。
function isPushAnswerable(c) {
  return c.kind !== 'other' && c.kind !== 'busy';
}

// 每一步的等待預算。推文的回應是 server 立刻重畫底列，正常在一個 round-trip 內。
const STEP_TIMEOUT_MS = 5000;
const STEP_HARD_TIMEOUT_MS = 12000;
// 冷卻倒數多等一秒：server 的秒數是整數截斷的（(int)time4_diff），剛好踩點會再被擋一次。
const COOLDOWN_SLACK_MS = 1000;
// 取消時最多送幾次收尾鍵。收不回來就放手，畫面留給使用者自己處理。
// 4 步是最壞情況的預算：小天使板（BRD_ANGELANONYMOUS）上 Ctrl-C 會被 vans 當成
// 「非 n」＝匿名 YES ⇒ 匿名詢問 → 輸入列 → 取消，比一般情況多一步。
const MAX_ABORT_STEPS = 4;

// 收尾時每一種畫面要送什麼鍵（vtuikit.c 的兩個 vans 要回答，不是按 Ctrl-C）：
//   橫幅（cooldown／fatal）    任意鍵
//   giveUp「確定要放棄嗎？[y/N]」 y＋Enter（我們就是要放棄）
//   areaConfirm「確定要送出嗎? (Y/S)… (Q/A)放棄」 q＋Enter
//   其餘（輸入列、確認列、型別／評分選單、多行文字區） Ctrl-C
export function abortKeyFor(c) {
  if (c.kind === 'cooldown' || c.kind === 'fatal') return KEY_DISMISS;
  if (c.kind === 'giveUp') return 'y\r';
  if (c.kind === 'areaConfirm') return 'q\r';
  return KEY_ABORT;
}
// 每一則最多重新定位一次。定位完還對不上就是我們迷路了 —— 這種時候再送 X 等於
// 亂推，寧可停手把剩下的內容還給使用者。
const MAX_RELOCATIONS = 1;

// 本程式自己判斷出來的失敗原因（source: 'client'）。**PTT 回報的訊息一律原文透傳**
// （classifyPushScreen 的 message，已經剝掉 ◆ 與 [按任意鍵繼續]），絕不在這裡改寫或
// 對照翻譯 —— 那會在 PTT 改字串的那天靜默壞掉，而這正是本功能的重點之一。
// 集中在這裡是為了日後要 i18n 時只有一個地方要動（session 是純 JS，刻意不 import
// i18n：那會把整包語系表拉進 unit test 的冷載入成本裡）。
const MSG = {
  cancelled: '長推文已取消',
  screenChanged: '畫面已變更',
  articleMoved: '文章位置已變動',
  articleChanged: '畫面已經換成別篇文章',
  cursorUnreadable: '讀不出游標所在的文章',
  aidUnreadable: '讀不到文章代碼',
  // 「改成只送剩下的」替使用者開原文時，游標已經不在原來那篇（resumeFromList）。
  resumeMoved:
    '列表的游標不確定還在原來那篇，沒有替你打開。剩下的內容已存成草稿：請關掉這個視窗，從列表打開原來那篇，再按長推文。',
  unknownScreen: '看不出現在的畫面',
  // 按 X 出現評分選單或多行文字區（新留言系統的畫面，但不是我們按 X 該到的那一格）。
  unexpectedScreen: '按 X 之後出現沒預期的畫面，已收掉；請在原生畫面按 X 自己留言',
  // 同 longPushModal_preflightNoBoo。
  noBoo: '本板禁止噓文',
  noResponse: 'PTT 沒有回應',
  disconnected: '連線已中斷',
  // 接在別的原因後面：確定的 y 已經送出、看不到結果。
  maybeSent: '，這一則不確定有沒有送出，請先看文章再決定要不要重送'
};

// 佔著線路時給使用者看的提示；沒佔著回 null（wire_lease.holdWireWhile 用）。
// 看 active 不看 busy：armed 時使用者在輸入框打字，線路空著。
export function longPushWireHint(s) {
  return s && s.active ? s.opHint || '長推文送出中，請稍候…' : null;
}

export function LongPushSession(core, view, termBuf, queue) {
  this._core = core;
  this._view = view;
  this._termBuf = termBuf;
  this._queue = queue;
  // 送出序列進行中：term_view.onKeyDown / App.onFunctionKey / 各 mouse 入口都
  // 檢查它並吞掉使用者輸入（同 aidNavigation.active）。
  //
  // **語意是「線路上正在跑序列化操作」，不是「這個功能正在用」**：armed
  // （探完路、使用者在輸入框打字）期間線路真的空著，active 必須是 false，
  // 否則 serializedOpHint 會把他打的字吞掉。要問「這個功能是不是還握著畫面」
  // 用 busy（見下面的 getter）。
  this.active = false;
  // 三階段：'idle' → 'preflight'（送一個 X 問 PTT 能不能推）→ 'armed'（使用者
  // 在輸入框打字）→ 'sending'（逐則送出）。preflight 失敗或送完就回 'idle'。
  this._phase = 'idle';
  // preflight 的成果，**跨越使用者打字那段時間**的唯一狀態（_reset 不清它）。
  this._armed = null;
  // 輸入框開著（armed）時斷過線：重連後按送出不可以送鍵（start()）。
  this._armedLost = false;
  // 送了幾則才失敗／取消的那一篇（{ anchor, conn }），給「改成只送剩下的」從列表開回去（resumeFromList）。
  // 跨越錯誤框開著那段時間 ⇒ _reset 不清它；下一次探路或送完就作廢。
  this._resume = null;
  this._lineLost = false; // onDisconnect 收攤的那一刻（_onFlushed 選訊息用）
  // 新留言系統：最近一次按 X 有沒有出現傳統推文模式的選單（使用者設定開著、而且這個板開放評分）。文章底列
  // 看不出來 ⇒ 推文列靠它決定給不給推／噓（comment_bar.refresh）。跟著最近一次的結果走，_reset 不清它。
  this.legacyTypeMenu = false;
  // 進度回呼（ContextMenu 掛上來畫遮罩）。null = 沒人看。
  this.onChange = null;
  // 探路結果 → ContextMenu 決定開輸入框還是錯誤框。
  this.onPreflight = null;
  // 送出階段的終局（失敗／取消）→ 錯誤框。成功仍走 _hint 的 toast。
  this.onResult = null;
  // **整段成功送完**才會呼叫（失敗／取消一律不叫）。目前唯一的消費者是草稿清除：
  // 送到一半失敗時草稿要留著，使用者才有機會把沒送出去的那段救回來
  // （long_push_draft.js 檔頭）。
  this.onSent = null;
  this._timer = null;
  this._reset();
  // active（不是 busy）期間線路歸我們：armed 時使用者在輸入框打字，線路空著。
  // 提示字隨階段不同（探路／送出），opHint 給。
  const self = this;
  holdWireWhile(core, 'longPush', function() {
    return longPushWireHint(self);
  });
}

LongPushSession.prototype = {
  _reset: function() {
    this._text = '';
    this._offset = 0;
    this._sent = 0;
    this._total = 0;
    this._span = null;
    this._typeKey = PUSH_TYPE_KEY.push;
    this._userId = '';
    this._ipLogged = null;
    // 推文輸入列的反白欄寬（term_buf.inputFieldWidth）＝maxlength，量到過就以它為準。
    this._fieldWidth = null;
    // 新留言系統（CONFIG_NEST，push_screen.js 檔頭）：看過它的輸入列／傳統推文模式選單就是 true。
    // 單則上限改用 vtextarea 的寬度（量不到欄寬時 pushMaxBytes 的 modern 分支）。
    this._modern = false;
    this._maxBytes = pushMaxBytes({});
    this._cancelling = false;
    // 取消途中有一步沒等到回應：遲到的回應隨時會換掉畫面 ⇒ 不回文章（_canReturnToArticle）。
    this._cancelUnsure = false;
    this._abortSteps = 0;
    this._startedInArticle = false;
    // P90：這一趟是從列表上的推文類型選單接手的（startFromList）。收尾不回文章、不標剛推的。
    this._fromList = false;
    // 這一趟長推文綁定的文章身分：{ aid, board, author, subject, num }。
    // aid 由 aidNavigation.resolvePostAid 提供（重新定位用的權威鍵）；
    // author/subject 是列表上比對得到的欄位（bbs.c#readdoent 只印這些）。
    this._anchor = null;
    this._headKey = null; // 探路那一刻的文章檔頭（_articleHeadKey）
    this._relocations = 0;
    // 按 Q 會把使用者踢出文章（view_postinfo 也 return FULLUPDATE），收工回文章
    // 時要把閱讀位置還回去。來源是閱讀紀錄的書籤（_bookmark，reading_record）。
    this._readLineIndex = null;
    this._bookmark = null;
    this._bookmarkEnded = false; // 這一趟的書籤交回了沒（_endBookmark）
    // 最後一次 settle 的 facts。收尾鍵（_enqueueAbort）走的是自己的 enqueue，
    // 沒經過 _step，但收完之後要用**新鮮的** facts 過 _gate ⇒ 兩邊都記一次。
    this._lastFacts = null;
    // preflight 從畫面上讀到、要帶去給輸入框的事實。
    this._preflightScreen = null;
    this._clearTimer();
  },

  // 「這個功能還握著畫面嗎」——包含 armed（使用者在打字，線路空著但畫面是我們
  // 的）與冷卻倒數（queue 空著最長可以到 240 秒）。easy_reading 的自動翻頁要看它，
  // 不能只看 active／inFlightKind，否則會在這兩個空窗插進線路。
  get busy() {
    return this.active || !!this._armed;
  },

  // 序列化操作的提示字串（serialized_op_gate 用）。armed 期間 active 是 false，
  // 自然不會走到這裡。
  get opHint() {
    if (this._phase === 'preflight') return '正在確認能不能推文，請稍候…';
    if (this._phase === 'dismiss') return '正在取消推文，請稍候…';
    return '長推文送出中，請稍候…';
  },

  // 丟掉探路成果。錨點綁在**這條連線**的列表游標上，斷線就失效（同
  // aidNavigation.reset 的理由）。
  disarm: function() {
    this._armed = null;
    this._armedLost = false;
    if (this._phase === 'armed') this._phase = 'idle';
    this._releaseWire();
  },

  // 斷線（App.onClose）。queue 的 onFlushed 只涵蓋「有鍵在路上」；冷卻倒數與 armed 期間 queue
  // 是空的，不在這裡收的話倒數完會在重連後的登入畫面按 X，active 也一直擋著鍵盤。
  onDisconnect: function() {
    const armed = !!this._armed;
    this._clearTimer();
    this._lineLost = true;
    this._queue.flushKind('longpush'); // 在途的那一步 ⇒ 它的 onFlushed 收工
    if (this.active) this._fail(MSG.disconnected);
    this._lineLost = false;
    this.disarm();
    this._armedLost = armed;
  },

  // 放手：這個功能不再握著畫面。**busy 的每一條 true→false 都必須經過這裡**
  // （disarm 是唯一的共同出口：_finish 與 _preflightFail 都呼叫它，start() 那次
  // 則因為 active 已經是 true 而被下面的守門擋掉）。
  //
  // 為什麼非通知不可：好讀的自動翻頁被 easy_reading._wireBusy() 擋下時是**延後**
  // 不是丟棄，喚醒點只有 EasyReading.onWireIdle()，而那是接在 CommandQueue.onIdle
  // 上的。_wireBusy 的三個來源裡，longPush.busy 是唯一一個 queue 管不到的 ——
  // armed（使用者在輸入框打字）與冷卻倒數（最長 240 秒）期間 queue 空著、onIdle
  // 早就發過了，busy 卻要等到這裡才翻 false。少了這一行的症狀：按 X 叫出長推文再
  // 取消，文章就永遠停在當前頁、怎麼捲都不會讀到結尾（沒送鍵就沒有新幀，不會再
  // 評估第二次 ⇒ 死結，只能離開文章再進）。實錄：最後
  // 三筆 easyReading.pageDown 全是 {action:"blocked", inFlightKind:null}。
  //
  // force：待補送的鍵未必還在 —— 取消路徑會退出文章再 ⏎ 重開，那個文章邊界的
  // _resetPagingState 就把 _deferredPageDownKeys 清成 null 了。要不要真的送鍵仍由
  // 好讀自己的 nextPageDownDecision 決定，這裡只負責「叫醒」。
  // 守護：tests/unit/long_push_wire_release.test.js。
  _releaseWire: function() {
    if (this.busy) return;
    const er = this._core && this._core.easyReading;
    if (er && er.onWireIdle) er.onWireIdle({ force: true });
    // 列表推文列（P90）送出／取消後壓著不出現，放手這一刻用當下畫面判一次（之後不一定還有新的一幀）。
    const bar = this._core && this._core.commentBar;
    if (bar && bar.onWireReleased) bar.onWireReleased();
  },

  _clearTimer: function() {
    if (this._timer) {
      clearTimeout(this._timer);
      this._timer = null;
    }
  },

  // 尚未送出的內容（原文 slice）。中止／取消時交給剪貼簿，使用者才不會白打。
  _rest: function() {
    return this._text.slice(this._offset).replace(/^\s+/, '');
  },

  // 新留言系統一則可以多行（long_push.js#splitModernCommentSpans，寬度＝單則上限）。
  _pendingSpans: function() {
    const rest = this._text.slice(this._offset);
    if (this._modern) return splitModernCommentSpans(rest, this._maxBytes);
    return splitPushSpans(rest, this._maxBytes);
  },

  _recount: function() {
    this._total = this._sent + this._pendingSpans().length;
  },

  // 進度快照 → 遮罩。null ＝ 收工（遮罩關掉）。
  _emit: function(patch) {
    if (!this.onChange) return;
    if (patch === null) {
      this.onChange(null);
      return;
    }
    this.onChange({
      index: Math.min(this._sent + 1, this._total),
      total: this._total,
      phase: 'sending',
      waitSec: 0,
      message: '',
      ...patch
    });
  },

  _hint: function(msg) {
    if (this._view && this._view.flashListHint)
      this._view.flashListHint(msg, 6000);
  },

  // 收工。outcome.kind ∈ 'done' | 'fail' | 'cancel'。
  //
  // **剩餘內容不再自動寫進剪貼簿**（2026-09 使用者定案）：那會無聲蓋掉使用者手上
  // 的剪貼簿內容，而且他根本不知道發生了什麼事。改成交給 LongPushErrorModal 顯示
  // 在唯讀 Textarea 裡，要不要複製由他按。
  _finish: function(outcome) {
    const o = outcome || {};
    // 不論成敗：外部導覽到此結束。停在列表時交回靜置探針（否則列表好讀卡在原生
    // 鏡像直到下一次開文），身後的列表紀錄在回到同一份列表時還原。
    recordFor(this._core).releaseExternal();
    // _rest() 讀的是 _text/_offset，**一定要在 _reset() 之前**。
    const rest = o.keepRest ? this._rest() : '';
    const sent = this._sent;
    const userId = this._userId;
    const fromList = this._fromList;
    this._resume =
      o.kind !== 'done' && !fromList && sent > 0 && rest && this._anchor
        ? { anchor: Object.assign({}, this._anchor), conn: this._core.conn }
        : null;
    // 沒走「回文章」那一步（_enqueueReopen）的，書籤在這裡交回。從文章發起的一律當 fail：
    // 沒有替使用者重開文章 ⇒ 沒有東西可以還原。
    if (this._bookmark)
      this._endBookmark(!fromList ? 'fail' : o.kind === 'done' ? 'done' : o.kind === 'cancel' ? 'cancel' : 'fail');
    this.active = false;
    this._clearTimer();
    this._emit(null);
    this.disarm();
    this._phase = 'idle';
    this._reset();
    if (o.kind === 'done') {
      if (o.message) this._hint(o.message);
      // 落回文末了 ⇒ 把自己剛推的那幾則淡淡亮一下（P42，js/just_pushed.js；只看畫面、不送鍵）。
      if (sent > 0 && !fromList && this._view && typeof this._view.markJustPushed === 'function')
        this._view.markJustPushed({ userid: userId, count: sent, since: this._sendStartedAt });
      // 唯一的「整段都送出去了」出口 ⇒ 草稿到這裡才可以清（見建構式的 onSent）。
      // 列表推文列（P90）沒有寫草稿：清掉的會是使用者另外存著的那一份。
      if (this.onSent && !fromList) this.onSent();
      return;
    }
    if (this.onResult)
      this.onResult({
        blocked: true,
        phase: o.kind === 'cancel' ? 'cancelled' : 'sending',
        source: o.source || 'client',
        message: o.message || '',
        reason: o.reason || null,
        sent: sent,
        rest: rest,
        // 從列表接手的（P90）：錯誤框的「改成只送剩下的」會走文章裡的探路，列表上開不起來 ⇒ 不給。
        fromList: fromList
      });
  },

  // 失敗：停在原生畫面，剩下的內容交給錯誤框（使用者可以自己讀回、複製）。
  // source='ptt' ＝ message 是 PTT 原文（classifyPushScreen 的 message），'client'
  // ＝ 本程式的判斷（逾時、畫面變更…）。兩者在錯誤框上會明確標示，因為使用者
  // 對這兩種訊息該做的事完全不同。
  _fail: function(msg, source) {
    if (!this.active) return;
    if (this._phase === 'preflight')
      return this._preflightFail({ source: source || 'client', message: msg });
    this._finish({
      kind: 'fail',
      source: source || 'client',
      message: msg,
      keepRest: true
    });
  },

  // -------------------------------------------------------------------------
  // 探路（preflight）的兩個終點
  // -------------------------------------------------------------------------

  // 能推。把 preflight 讀到的事實封進 _armed 交給輸入框，線路還給使用者。
  _preflightDone: function(facts) {
    // 探完路（回到文章或停在列表）：外部導覽告一段落，start() 會再進一次序幕。
    recordFor(this._core).releaseExternal();
    // 按 X 時檔頭不在畫面上（好讀關著、讀到中段）⇒ 用重開落地這一幀（pmore 開文從第一頁）。守門剛確認過
    // 游標在原篇，所以這就是原篇的檔頭；沒有它，輸入框開著時換成別篇就認不出來（_articleReplaced）。
    if (!this._headKey && facts && facts.kind === 'article') this._headKey = this._articleHeadKey(facts.rowTexts);
    this._armed = {
      anchor: this._anchor,
      headKey: this._headKey,
      readLineIndex: this._readLineIndex,
      bookmark: this._bookmark,
      startedInArticle: this._startedInArticle,
      // reopen 沒回到文章時，start() 要先送 \f 重新確認畫面（_enqueueOrient）。
      landedInArticle: !!(facts && facts.kind === 'article'),
      screen: this._preflightScreen || {},
      maxBytes: this._maxBytes
    };
    this._phase = 'armed';
    this.active = false;
    this._clearTimer();
    // 遮罩收掉與輸入框打開必須落在 React 的**同一次 update**，否則 modalShown 會
    // true→false→true，終端機會把焦點搶回隱藏 input #t（見 ContextMenu 的掛接）。
    this._emit(null);
    if (this.onPreflight)
      this.onPreflight(
        Object.assign({ blocked: false, maxBytes: this._maxBytes }, this._armed.screen)
      );
  },

  // 不能推（或探路本身失敗）。
  _preflightFail: function(payload) {
    const p = payload || {};
    recordFor(this._core).releaseExternal();
    if (this._bookmark) this._endBookmark('fail');
    this.active = false;
    this._clearTimer();
    this._emit(null);
    this.disarm();
    this._phase = 'idle';
    this._reset();
    if (this.onPreflight)
      this.onPreflight({
        blocked: true,
        phase: 'preflight',
        source: p.source || 'client',
        message: p.message || '',
        reason: p.reason || null,
        sent: 0,
        rest: ''
      });
  },

  // -------------------------------------------------------------------------
  // 入口
  // -------------------------------------------------------------------------

  // 探路：在**使用者還沒打字之前**送一個 X 問 PTT「這篇我推得了嗎」。
  //
  // 為什麼問得到：bbs.c#recommend 的每一種擋人判斷（BRD_NORECOMMEND／
  // CheckPostPerm2／guest／已刪除文／看板發文限制／快速連推／check_cooldown）都在
  // getdata 讀內容**之前**做完，一律 vmsg 印 ◆ 橫幅後 return FULLUPDATE。
  // 為什麼可以白按一次：lastcomment（舊名 lastrecommend）只在**成功寫檔後**才更新
  // （bbs.c#comment 尾段），冷卻檢查是唯讀的（舊版 check_cooldown；upstream 在同函式內，
  // 未逐行重驗）⇒ 探路不會害真正送出時被降級或擋下。
  // 唯一的足跡是 comment_in_minute++（bbs.c#comment，舊名 recommend_in_minute，上限 60/分鐘）。
  // 詳見 docs/long-push.md「探路（preflight）」。
  //
  // 回 true ＝ 我接手了這次按鍵（呼叫端才可以 preventDefault）。
  startPreflight: function(opts) {
    const o = opts || {};
    if (this.preflightBlock()) return false;
    this._reset();
    this._armedLost = false;
    this._resume = null;
    this._phase = 'preflight';
    this._maxBytes = o.maxBytes || pushMaxBytes({});
    this._startedInArticle = true;
    this.active = true;
    this._prologue();
    this._emit({ phase: 'preflight' });
    this._enqueueResolveAid();
    return true;
  },

  // 「改成只送剩下的」按下去時人在列表（推完一則 PTT 就退出文章）：替他回到原來那篇、開好輸入框。
  //
  // 就是探路的後半段：第 2 則起的 X 本來就在列表上按，探完再按 ⏎ 進文章（_preflightLeave）。多的只有
  // 開頭——按掉還留在畫面上的擋人橫幅、送 \f 看清楚現在的列表（那時沒有 vkey 在等，同 _enqueueOrient），
  // 游標列還是原來那篇、而且這一頁只有它對得上，才按 X。**刻意不重新定位**（不送 #AID／編號）：使用者
  // 只同意替他開「游標停著的那一篇」，對不上就說明怎麼自己做（MSG.resumeMoved）。
  //
  // 回 true ＝ 接手了；false ＝ 沒送任何鍵（不在列表、換過連線、線路或輸入欄被佔著、沒有上一趟）。
  resumeFromList: function(opts) {
    const o = opts || {};
    const buf = this._termBuf;
    const from = this._resume;
    if (!from || from.conn !== this._core.conn || this.busy || disconnectedNow(this._core)) return false;
    if (!buf || (buf.pageState !== PAGE_STATE.LIST && buf.pageState !== PAGE_STATE.LEGACY_4)) return false;
    if (isLiveScreen(buf) || serializedOpHint(this._core) || promptPendingNow({ buf: buf })) return false;
    this._reset();
    this._armedLost = false;
    this._resume = null;
    this._phase = 'preflight';
    this._maxBytes = o.maxBytes || pushMaxBytes({});
    this._startedInArticle = true; // 探完要按 ⏎ 進文章，送完也回文章
    this._anchor = from.anchor;
    this.active = true;
    this._listPrologue();
    this._emit({ phase: 'preflight' });
    const self = this;
    const lost = function(reason) {
      self._preflightFail({ message: MSG.noResponse, reason: reason || null });
    };
    this._enqueueAbort(function() {
      if (self._cancelling) return self._preflightFail({ message: MSG.cancelled });
      self._step({
        kind: 'longpush-resume-orient',
        keys: '',
        fullRepaint: true,
        failMsg: MSG.unknownScreen,
        accept: function(c, facts) {
          return facts.kind === 'clean-list';
        },
        done: function(c, result) {
          if (self._cancelling) return self._preflightFail({ message: MSG.cancelled });
          const facts = result.facts;
          if (checkCursorAnchor(facts, self._anchor) !== 'ok' || anchorMatchCount(facts, self._anchor) > 1)
            return self._preflightFail({ message: MSG.resumeMoved });
          self._enqueueProbeX();
        }
      });
    }, lost);
    return true;
  },

  // 現在探不了路的原因；null ＝ 可以探。startPreflight 用它守門，入口用它選提示
  // （long_push_gate.longPushBlockedKey）：不在文章裡等再久也不會好，不可以叫使用者「稍候」。
  //   'disconnected' 斷線了（畫面還停在文章）｜'notArticle' 不在文章裡｜'live' 推文實況｜
  //   'busy' 線路或輸入欄被佔著
  preflightBlock: function() {
    // 最先問：X 送不上線，照探就是乾等逾時、再說成「PTT 沒有回應」。
    if (disconnectedNow(this._core)) return 'disconnected';
    if (this.busy) return 'busy';
    // 只在文章裡探。列表上按 X 推的是游標所指的文章，而錨點要從文章標頭取
    // （long_push_gate 的攔截判準也是同一條線）。
    if (!this._termBuf || this._termBuf.pageState !== PAGE_STATE.READING) return 'notArticle';
    // 官方推文實況（pageState 也是 3）：推完留在實況、不回列表，取 AID 的 Q 在實況裡是「離開」
    // ⇒ 整套流程的前提都不成立。留言請用實況自己的 X（long_push_gate.longPushAvailable 同規）。
    if (isLiveScreen(this._termBuf)) return 'live';
    // 別的多步序列還在線上（分享／複製連結按 Q 途中、AI 助理讀文章…）：X／Q 會插進它的步驟之間，
    // 它剩下的鍵就落在別的畫面上（列表上的 ⏎ 開成別篇）。工具列、右鍵選單、手機「更多」、推文列的
    // Enter 都不經過鍵盤／滑鼠的閘門，只有這裡擋得到。自己這時沒佔線（busy 上面擋掉了）。
    if (serializedOpHint(this._core)) return 'busy';
    // PTT 正在等使用者輸入（自己在原生畫面打留言、文章裡的 / 搜尋、: 跳行；pageState 黏在文章）：X 會
    // 打進他的字裡，收尾的 ^C、y⏎ 再把整份草稿放棄掉。startFromList／dismissListMenu 不加這道：
    // 它們接手的就是 PTT 開著的那個 prompt。
    return promptPendingNow({ buf: this._termBuf }) ? 'busy' : null;
  },

  // text 必須是已過 stripNonBig5 的內容；type ∈ 'push' | 'boo' | 'arrow'。
  // maxBytes 是呼叫端算的**預估**上限（拿不到帳號時 pushMaxBytes 會給保守值），
  // 第一則進到輸入列後就會被畫面校正。回 true 表示序列已開始。
  //
  // 正常路徑上 _armed 已經由 startPreflight 準備好（錨點／閱讀位置／AID／上限
  // 都是**還在文章裡**那一刻採的），這裡一律沿用、**絕不重採**：此刻畫面早就
  // 進過 functionMode（scrollTop 已歸零），重採等於把污染當成基準。沒有 _armed
  // 的降級路徑（呼叫端沒探路）才自己跑一次序幕。
  start: function(opts) {
    const o = opts || {};
    if (this.active) return false;
    if (isLiveScreen(this._termBuf)) return false; // 同 startPreflight
    const armed = this._armed;
    const text = String(o.text || '');
    this._reset(); // 刻意不動 _armed
    this._text = text;
    // 輸入框開著時斷過線：現在的畫面跟探路那篇無關（可能是登入畫面），按 X 等於亂按。
    if (this._armedLost) {
      this._finish({ kind: 'fail', message: MSG.disconnected, keepRest: true });
      return false;
    }
    // 輸入框開著時線路是空的（active=false）：外部連結跳文、AI 助理都可能把畫面帶走。別的序列還在跑、
    // PTT 在等輸入、或畫面已經是別篇 ⇒ 一個鍵都不送（X 會推到別篇），打好的字交給錯誤框。
    const refused = promptPendingNow({ buf: this._termBuf })
      ? PROMPT_PENDING_HINT
      : serializedOpHint(this._core) || (this._articleReplaced(armed) ? MSG.articleChanged : null);
    if (refused) {
      this._refuseStart(refused);
      return false;
    }
    this._maxBytes = (armed && armed.maxBytes) || o.maxBytes || pushMaxBytes({});
    // 要在 _recount 之前：新留言系統一則可以多行，算法不同（_pendingSpans）。
    this._modern = !!(armed && armed.screen && armed.screen.modern);
    this._recount();
    if (!this._total) return false;

    this._typeKey = PUSH_TYPE_KEY[o.type] || PUSH_TYPE_KEY.push;
    this._phase = 'sending';
    this.active = true;
    // 剛推的那幾則（P42）的時間窗起點：推文列尾的時間不會早於這一刻（減寬限）。
    this._sendStartedAt = Date.now();

    if (armed) {
      this._anchor = armed.anchor;
      this._readLineIndex = armed.readLineIndex;
      this._bookmark = armed.bookmark || null;
      this._startedInArticle = armed.startedInArticle;
      this._userId = (armed.screen && armed.screen.userId) || '';
      this._ipLogged =
        armed.screen && armed.screen.ipLogged != null
          ? armed.screen.ipLogged
          : null;
      this._fieldWidth = (armed.screen && armed.screen.fieldWidth) || null;
      // 期間被帶到列表 ⇒ X 推的是游標那篇，要先看清楚再過守門。
      const landed = armed.landedInArticle && this._termBuf.pageState === PAGE_STATE.READING;
      this.disarm();
      this._prologue();
      // 探完路人已經回到文章 ⇒ X 推的就是這篇，沒有歧義。回不去（reopen 失敗）
      // 就先看清楚現在在哪，再過守門。
      if (landed) this._enqueueOpen();
      else this._enqueueOrient();
      return true;
    }

    this._startedInArticle = this._termBuf.pageState === PAGE_STATE.READING;
    // 文章標頭必須在 _enterFunctionMode() **之前**讀（理由見 _prologue）；閱讀位置
    // 由閱讀紀錄給（鏡像期間是凍結的那一份，順序不影響）。
    this._takeBookmark();
    this._anchor = articleAnchor(this._articleHeadRows());
    this._prologue();
    this._enqueueResolveAid();
    return true;
  },

  // 送出前就停手：一個鍵都沒送、畫面不是我們的 ⇒ 不收外部導覽（_finish 的 releaseExternal 會動到
  // 別人正在跑的序列），只放手並把內容還給使用者。
  _refuseStart: function(message) {
    const rest = this._rest();
    this.disarm();
    this._phase = 'idle';
    this._reset();
    if (this.onResult)
      this.onResult({
        blocked: true,
        phase: 'sending',
        source: 'client',
        message: message,
        reason: null,
        sent: 0,
        rest: rest,
        fromList: false
      });
  },

  // 文章檔頭三列（作者／標題／時間）；第二列不是標題列 ⇒ null（捲到中間、列表、沒有檔頭的公告）。
  // rowTexts：指定用哪一幀的列（預設讀現在的畫面）。
  // 跟探路那一刻比對用原文，不用 _anchor：那個會被 #AID 重新定位換成列表上的作者（轉錄文不同人）。
  _articleHeadKey: function(rowTexts) {
    const rows = rowTexts || this._articleHeadRows();
    if (!rows || rows.length < 3 || !parseArticleTitle(rows[1])) return null;
    return rows.slice(0, 3).map((t) => String(t).trimEnd()).join('\n');
  },

  _articleReplaced: function(armed) {
    if (!armed || !armed.headKey || this._termBuf.pageState !== PAGE_STATE.READING) return false;
    const now = this._articleHeadKey();
    return now !== null && now !== armed.headKey;
  },

  // P90：列表上 PTT 已經畫出推文類型選單（使用者自己按的 X），底部推文列按送出時從這裡接手。
  //
  // target 是推文列出現那一刻讀到的那一篇（list_push.listPushTarget）。送出這一刻**重讀畫面**，
  // 底列還是整句類型選單、游標列還是同一篇（作者＋主題＋日期＋同一列）才接手；否則回 false，
  // 一個鍵都不送（畫面已經不是推文列出現時那一幀）。
  //
  // 接手之後第一步是類型鍵（選單的 vkey 正在等它），之後跟文章裡的長推文同一套：內容 → y →
  // 推完 PTT 回列表；還有下一則就過 _gate（錨點帶日期，對不上又沒有 AID ⇒ 同頁找回來再驗一次，
  // 找不到就停）→ 在列表重按 X。整段送完停在列表，不開文章。
  startFromList: function(opts) {
    const o = opts || {};
    if (this.busy) return false;
    if (isLiveScreen(this._termBuf)) return false;
    const now = listPushTarget(listPushFactsOf(this._termBuf));
    if (!now || !sameListPushTarget(now, o.target)) return false;
    if (o.type === 'boo' && !now.booAllowed) return false;
    // P91：PTT 已經直接進 → 輸入列（作者本人／90 秒內連推）⇒ 只能 →，不送類型鍵。
    if (now.arrowOnly && o.type && o.type !== 'arrow') return false;
    let arrowScreen = null;
    if (now.arrowOnly) {
      const rows = this._termBuf.rows;
      const rowTexts = [];
      for (let r = 0; r < rows; ++r) rowTexts.push(this._termBuf.getRowText(r, 0, this._termBuf.cols));
      const screen = classifyPushScreen(rowTexts, rows);
      // 新留言系統（now.modern）是直接進單行輸入列；舊系統是 → 輸入列。
      if (screen.kind !== 'inputPrompt' || (now.modern ? !screen.modern : screen.type !== '→')) return false;
      arrowScreen = { screen: screen, result: { fieldWidth: this._measureField(), rowTexts: rowTexts } };
    }
    const text = String(o.text || '');
    this._reset();
    this._text = text;
    this._modern = !!now.modern;
    this._maxBytes = o.maxBytes || pushMaxBytes({ modern: this._modern });
    this._recount();
    if (!this._total) return false;
    // 只有 → 時之後的分段也是 →（過了 90 秒 PTT 改給類型選單，也要選 →，不可以變成推）。
    this._typeKey = now.arrowOnly ? PUSH_TYPE_KEY.arrow : PUSH_TYPE_KEY[o.type] || PUSH_TYPE_KEY.push;
    this._phase = 'sending';
    this.active = true;
    this._sendStartedAt = Date.now();
    this._fromList = true;
    this._anchor = { author: now.author, subject: now.subject, date: now.date, num: now.num };
    this._bookmark = recordFor(this._core).begin('list-push', { view: this._view, buf: this._termBuf });
    this._listPrologue();
    this._emit({});
    // P91：畫面已經是內容輸入列（listPushTarget 認的就是空的 → 欄）⇒ 直接從內容開始，欄寬量這一幀。
    // 之後的分段照常在列表重按 X（90 秒內 PTT 一樣直接給 → 輸入列，_enqueueType 之後的流程本來就吃）。
    if (arrowScreen) this._enqueueContent(arrowScreen.screen, arrowScreen.result);
    else this._enqueueType();
    return true;
  },

  // P90：收起推文列＝替使用者取消。類型選單沒有取消鍵（vkey 收到非數字一律當「推」進內容列），
  // 所以跟長推文的取消同一條收尾：Ctrl-C 進內容列、再 Ctrl-C 放棄（什麼都不寫）回列表。
  // 只在底列還是整句類型選單時動手；回 true ＝ 有送收尾鍵。
  // P91 只有 → 的輸入列：同一個收尾迴圈，Ctrl-C 一次就放棄回列表（迴圈看畫面決定送幾次）。
  dismissListMenu: function() {
    if (this.busy) return false;
    if (!listPushTarget(listPushFactsOf(this._termBuf))) return false;
    this._reset();
    this._phase = 'dismiss';
    this.active = true;
    this._cancelling = true; // 已經在收尾，cancel() 不必再做一次
    this._listPrologue();
    const self = this;
    const done = function() {
      recordFor(self._core).releaseExternal();
      self.active = false;
      self._phase = 'idle';
      self._reset();
      self._releaseWire();
    };
    this._abortSteps = 0;
    this._enqueueAbort(done, done);
    return true;
  },

  // 列表上的序幕：只把列表好讀／看板列表停到外部導覽（共用 queue 淨空、reducer 不搶 settle）。
  // 不碰文章好讀（人不在文章裡，_enterFunctionMode 在這裡沒有要凍結的閱讀位置）。
  _listPrologue: function() {
    if (this._core.listSession && this._core.listSession.beginExternalNavigation)
      this._core.listSession.beginExternalNavigation();
    if (this._core.boardListSession && this._core.boardListSession.beginExternalNavigation)
      this._core.boardListSession.beginExternalNavigation();
  },

  // 序幕：採樣 → 切到原生鏡像。閱讀位置來自閱讀紀錄（reading_record）：它在
  // _enterFunctionMode() 那一刻凍結，所以鏡像之後再問也拿得到真正的位置。
  // 錨點基準一定要在**還在文章裡**的時候取：落回列表那一幀已經是 i_read 重讀
  // headers 之後的畫面，游標列可能早就換人（long_push_anchor.js 檔頭有推導）。
  _prologue: function() {
    if (this._phase === 'preflight') {
      this._takeBookmark();
      this._anchor = articleAnchor(this._articleHeadRows());
      this._headKey = this._articleHeadKey();
    }
    // 把**真的**原生畫面放到台面上再開始驅動它：文章好讀的 functionMode 是既有的
    // 即時鏡像機制（先例 deep_link_controller / aid_navigation），列表好讀則停到
    // 它自己的 functionMode，讓共用 queue 淨空、reducer 不來搶我們的 settle。
    const er = this._core.easyReading;
    if (er && er._enterFunctionMode) er._enterFunctionMode();
    if (this._core.listSession && this._core.listSession.beginExternalNavigation)
      this._core.listSession.beginExternalNavigation();
    if (this._core.boardListSession && this._core.boardListSession.beginExternalNavigation)
      this._core.boardListSession.beginExternalNavigation();
  },

  // 領閱讀紀錄的書籤（決策表 'long-push'）。書籤量不到文章時（unit 的假畫面）退回
  // term_view.currentLineIndex（量 srow 節點；scrollTop/chh 會把行內預覽算成列數）。
  _takeBookmark: function() {
    const bm = recordFor(this._core).begin('long-push', { view: this._view, buf: this._termBuf });
    this._bookmark = bm;
    this._readLineIndex =
      bm.article && bm.article.lineIndex != null ? bm.article.lineIndex : this._currentLineIndex();
  },

  // 書籤只交回一次。沒有書籤（降級路徑）時照樣用讀到的列索引收 'long-push'。
  _endBookmark: function(outcome, ...opts) {
    if (this._bookmarkEnded) return;
    this._bookmarkEnded = true;
    recordFor(this._core).end(this._bookmark || { feature: 'long-push' }, outcome, ...opts);
  },

  _currentLineIndex: function() {
    const view = this._view;
    return view && view.currentLineIndex ? view.currentLineIndex() : null;
  },

  // 文章畫面最前面幾列（好讀模式下是累積頁的前幾列，原生模式就是眼前這幾列）。
  // 作者／標題兩行一定落在這個範圍內。
  _articleHeadRows: function() {
    const buf = this._termBuf;
    if (!buf || !buf.getRowText) return null;
    const acc = buf.pageLines;
    const useAcc = !!(acc && acc.length);
    const n = Math.min(6, useAcc ? acc.length : buf.rows);
    const out = [];
    for (let r = 0; r < n; ++r)
      out.push(
        useAcc
          ? buf.getRowText(r, 0, buf.cols, acc)
          : buf.getRowText(r, 0, buf.cols)
      );
    return out;
  },

  // 取得本篇 AID —— 重新定位的權威鍵（read.c#select_by_aid）。免費路徑（讀畫面
  // 上的「※ 文章網址」）拿不到時 resolvePostAid 會按 Q，那個 Q 的 FULLUPDATE
  // 會把人丟到列表、留一個資訊框（meta.boxOpen）。
  //
  // onDone(info=null) 是**明確答案**「本篇沒有 AID」（bbs.c#view_postinfo 印的是空框行），
  // 不是失敗：照樣繼續，只是之後只能靠作者＋主題比對。真正的 onFail 代表畫面狀態
  // 未知 —— 這時連「我們現在在文章還是列表」都不確定，送 X 等於亂推，停手。
  // 序幕跑完（AID 拿到了）之後要做的事：探路階段是送 X 問一句就走，送出階段是
  // 真的開始推第一則。
  _afterPrologue: function() {
    // 等序幕的回應時使用者按了取消 ⇒ 不要再送 X。
    if (this._cancelling)
      return this._phase === 'preflight' ? this._preflightLeave(null) : this._windDown();
    if (this._phase === 'preflight') return this._enqueueProbeX();
    this._enqueueOpen();
  },

  _enqueueResolveAid: function() {
    const nav = this._core.aidNavigation;
    if (!nav || !nav.resolvePostAid || !this._startedInArticle)
      return this._afterPrologue();
    const self = this;
    nav.resolvePostAid({
      kind: 'longpush-aid',
      onFlushed: function() {
        self._onFlushed();
      },
      onDone: function(info, meta) {
        if (info && info.aid) {
          self._anchor = self._anchor || {};
          self._anchor.aid = info.aid;
          self._anchor.board = info.board;
        }
        if (meta && meta.boxOpen) return self._enqueueDismissPostInfo();
        self._afterPrologue();
      },
      onFail: function(reason) {
        self._fail(MSG.aidUnreadable + '（' + reason + '）');
      }
    });
  },

  // 關掉 Q 的資訊框。只能用 KEY_DISMISS（ 會被 pressanykey 吃掉，
  // aid_navigation.js:501-510 的同一個坑），關完人就在列表上 ⇒ 走守門。
  _enqueueDismissPostInfo: function() {
    const self = this;
    this._step({
      kind: 'longpush-aid-dismiss',
      keys: KEY_DISMISS,
      failMsg: '文章代碼視窗沒有關掉',
      accept: function(c, facts) {
        return (
          facts.kind === 'clean-list' ||
          facts.kind === 'article' ||
          isPushAnswerable(c)
        );
      },
      done: function(c, result) {
        if (c.kind === 'fatal') return self._fail(c.message, 'ptt');
        self._gate(result.facts, function() {
          self._afterPrologue();
        });
      }
    });
  },

  // 取消：只停掉「還沒送出的」，已經送出去的推文收不回來（PTT 沒有這種 API）。
  //
  // 我們的鍵還在路上時**不 flush、不送任何鍵**：手上的畫面是送出之前的舊畫面，拿它選收尾鍵
  // 會送錯（y 已經寫檔回到列表，多送的 q⏎ 是離開看板再開別的板）。立旗標等那一步的回應或
  // 逾時：送出階段由 _step 轉去 _windDown；探路階段剩下的步驟本來就是退出，照走完再回報。
  cancel: function() {
    if (!this.active || this._cancelling) return;
    this._cancelling = true;
    this._clearTimer();
    this._emit({ phase: 'cancelling' });
    if (String(this._queue.inFlightKind || '').indexOf('longpush') === 0) return;
    // 線路上沒有我們的鍵（冷卻倒數中）⇒ 畫面就是現況，直接收尾。
    this._queue.flush();
    const self = this;
    if (this._phase === 'preflight') {
      this._abortSteps = 0;
      return this._enqueueAbort(function() {
        self._preflightFail({ source: 'client', message: MSG.cancelled });
      });
    }
    this._windDown();
  },

  // 送出階段按了取消、而且還有沒送出的內容 ⇒ 不要再開始下一步。全部都送出去了就沒有東西可以
  // 取消，照常走完（回文章、報完成）。
  _stopRequested: function() {
    return this._cancelling && this._phase === 'sending' && this._pendingSpans().length > 0;
  },

  // 取消的收尾：呼叫時畫面必須是現況（剛收到回應，或那一步已經逾時）。收乾淨之後確定停在列表、
  // 游標還在原篇，就替使用者按 ⏎ 回文章原位；其餘停在原地。
  _windDown: function() {
    const self = this;
    const stay = function() {
      self._finishCancelled();
    };
    this._abortSteps = 0;
    this._enqueueAbort(function() {
      if (!self._canReturnToArticle()) return stay();
      self._enqueueReopen(stay, { cancelled: true });
    }, stay);
  },

  _finishCancelled: function() {
    this._finish({
      kind: 'cancel',
      source: 'client',
      message: MSG.cancelled,
      keepRest: true
    });
  },

  // 取消收尾完，可以替使用者按 ⏎ 回原篇嗎？
  //
  // comment() 的每一條出口（取消、寫完、被擋；新舊推文系統都是）回到 read_post 都是 FULLUPDATE：
  // 離開 pager、列表整頁重畫、游標行號不動（bbs.c#read_post）⇒ 正常就停在列表的原篇上。但行號不綁
  // 文章，畫面也可能被別的東西蓋住 ⇒ 每一項都要認得出來才送，任何一項不對就停在原地。
  // 刻意不重新定位（不送 #AID／編號）：取消是要停手，不該再替他多按幾個鍵。
  _canReturnToArticle: function() {
    const buf = this._termBuf;
    const facts = this._lastFacts;
    // 從列表發起的（startFromList）_startedInArticle 恆為 false。
    if (this._cancelUnsure || !this._startedInArticle) return false;
    if (!facts || facts.kind !== 'clean-list' || isLiveScreen(buf)) return false;
    // 冷卻倒數中取消：那一幀是幾秒前的，畫面後來變過就不算數。
    for (let r = 0; r < facts.rows; ++r)
      if (buf.getRowText(r, 0, buf.cols) !== facts.rowTexts[r]) return false;
    if (promptPendingNow({ buf: buf })) return false;
    if (!this._queue.idle || wireLeaseHint(this._core, { exceptOwner: 'longPush' })) return false;
    return checkCursorAnchor(facts, this._anchor) === 'ok' && anchorMatchCount(facts, this._anchor) < 2;
  },

  // queue 被別人 flush 掉（斷線／切原生鏡像／list_session 清理）。持有輸入阻擋
  // 旗標的人一定要實作這個 hook，否則 active 永遠卡在 true，整頁再也收不到鍵盤
  // （command_queue.js:114-119 的硬性要求）。
  _onFlushed: function(commits) {
    this._fail((this._lineLost ? MSG.disconnected : MSG.screenChanged) + (commits ? MSG.maybeSent : ''));
  },

  // -------------------------------------------------------------------------
  // 每一則的四個步驟
  // -------------------------------------------------------------------------

  // cmd.commits：這一步的回應代表「寫進去了沒有」（確定的 y）。取消時也要照常交給 done 記帳；
  // 逾時不知道寫了沒有、畫面也是舊的 ⇒ 不送收尾鍵，直接回報失敗。
  // cmd.leaving：這一步本身就是取消的最後一步（按 ⏎ 回文章）⇒ 不再轉去 _windDown；
  // cmd.flushed：queue 被 flush 時的出口（預設 _onFlushed 報失敗）。
  _step: function(cmd) {
    const self = this;
    this._queue.enqueue({
      kind: cmd.kind,
      keys: cmd.keys,
      // Ctrl-L 預設不送（見檔頭「三個刻意的保守選擇」第 1 點）。唯一的例外是
      // **列表上的重新定位**（#aid / 編號跳）：那時人不在推文流程裡，沒有型別
      // 選單可以被誤觸，而落地又需要一個保證的完整幀才判得準（同
      // aid_navigation._enqueueAidSearch）。probe 則一律關掉——逾時就是失敗，
      // 絕不盲送探針。
      fullRepaint: !!cmd.fullRepaint,
      probe: false,
      timeoutMs: STEP_TIMEOUT_MS,
      hardTimeoutMs: STEP_HARD_TIMEOUT_MS,
      expect: function(snapshot, facts) {
        const c = classifyPushScreen(facts.rowTexts, facts.rows);
        if (!cmd.accept(c, facts)) return false;
        // facts 是 list_session._collectFacts 的產物（純資料，沒有 TermChar
        // 參考），可以整份帶給守門用。
        self._lastFacts = facts;
        return {
          screen: c,
          listKind: facts.kind,
          rowTexts: facts.rowTexts,
          // expect 在 settle 當下呼叫 ⇒ termBuf 就是這一幀。
          fieldWidth: c.kind === 'inputPrompt' ? self._measureField() : null,
          facts: facts
        };
      },
      onDone: function(result) {
        if (!self.active) return;
        if (!cmd.commits && !cmd.leaving && self._stopRequested()) return self._windDown();
        cmd.done(result.screen, result);
      },
      bail: cmd.bail
        ? function(snapshot, facts) {
            return cmd.bail(facts);
          }
        : undefined,
      onFail: function(reason, facts, bailed) {
        if (reason === 'bail' && bailed) return self._fail(bailed, 'ptt');
        if (!cmd.commits && !cmd.leaving && self._stopRequested()) {
          self._cancelUnsure = true;
          return self._windDown();
        }
        if (cmd.fail) cmd.fail(reason);
        else self._fail(cmd.failMsg + '（' + reason + '）' + (cmd.commits ? MSG.maybeSent : ''));
      },
      onFlushed: function() {
        if (cmd.flushed) return cmd.flushed();
        self._onFlushed(cmd.commits);
      }
    });
  },

  // -------------------------------------------------------------------------
  // 探路（preflight）：送一個 X，讀 PTT 的回答，再從推文流程退出來
  // -------------------------------------------------------------------------

  _enqueueProbeX: function() {
    const self = this;
    this._step({
      kind: 'longpush-probe',
      keys: 'X',
      failMsg: '按 X 進推文沒有回應',
      accept: isPushAnswerable,
      done: function(c, result) {
        self._afterProbeX(c, result);
      }
    });
  },

  // PTT 對那一個 X 的回答 → 能不能推 ＋ 順便讀到的事實。
  //
  //   fatal       擋人橫幅（含認不得的）⇒ 不能推，原文帶回去給使用者看
  //   cooldown    「請再等 N 秒」⇒ **不算不能推**：打完字通常早就超過那幾秒，
  //               送出時的既有冷卻等待會處理，這裡只把秒數帶回去提示
  //   typeMenu    推得了，順便知道這塊板讓不讓噓（BRD_NOBOO）
  //   inputPrompt 推得了，但 PTT 已經決定用 → 加註（作者本人／90 秒內連推），
  //               而且 prompt 上有自己的帳號 ⇒ 單則上限可以算準
  //   angel       推得了（小天使匿名板），同樣沒有型別選單
  //
  // 三條路都走同一個 _enqueueAbort 迴圈退出（fatal／cooldown 是橫幅 ⇒ 送空白鍵，
  // 其餘是推文流程 ⇒ 送 Ctrl-C），再過守門、按 ⏎ 回到原文章。
  _afterProbeX: function(c, result) {
    const self = this;
    const screen = {};
    // forceComment（禁推板問板主要不要強制推）：不替使用者答 ⇒ 跟擋人橫幅一樣算不能推，
    // 收尾的 Ctrl-C 收掉 prompt，訊息帶回去叫他自己在原生畫面按。
    const blocked = c.kind === 'fatal' || c.kind === 'forceComment' || c.kind === 'ratingMenu' || c.kind === 'textArea';
    if (blocked) {
      this._preflightScreen = null;
    } else if (c.kind === 'cooldown') {
      screen.cooldownSec = c.waitSec;
      screen.cooldownMessage = c.message;
    } else if (c.kind === 'typeMenu') {
      screen.booAllowed = !!c.booAllowed;
      // 新留言系統的傳統推文模式（第 3 項「只留言」）：1／2 是留言之後另外評分。
      if (c.commentOnly) this._modern = this.legacyTypeMenu = screen.modern = screen.commentOnly = true;
    } else if (c.kind === 'inputPrompt' && c.modern) {
      // 新留言系統：沒有型別選單是常態，不是被降級成 →（留言本來就不帶推噓）。
      this._modern = screen.modern = true;
      if (c.alreadyRated) screen.alreadyRated = true;
      else this.legacyTypeMenu = false;
      if (c.userId) screen.userId = c.userId;
    } else {
      // inputPrompt / angel：型別選單被跳過 ⇒ 這次一定是 →（bbs.c#comment 作者本人／時間太近分支）。
      screen.degraded = true;
      if (c.kind === 'angel') screen.angel = true;
      if (c.userId) screen.userId = c.userId;
    }
    if (!blocked) {
      // 降級分支（inputPrompt）這一幀就量得到欄寬；型別選單要等收尾的 Ctrl-C 落到
      // 輸入列那一幀（_enqueueAbort 裡量）。量不到時畫面上還是文章，既有的推文列
      // 看得出這塊板記不記 IP ⇒ 公式退路的另一半。
      this._calibrate(screen.userId, result && result.fieldWidth, result && result.rowTexts);
      if (this._ipLogged !== null) screen.ipLogged = this._ipLogged;
      if (this._fieldWidth) screen.fieldWidth = this._fieldWidth;
      this._preflightScreen = screen;
    }

    const message = c.message || (blocked ? MSG.unexpectedScreen : null);
    this._abortSteps = 0;
    this._enqueueAbort(
      function() {
        self._preflightLeave(blocked ? message : null);
      },
      function(reason) {
        // 收尾鍵沒有回應／被 flush：畫面狀態未知，不可以再送 ⏎ 回文章。
        self._preflightFail({
          source: 'client',
          message: MSG.noResponse,
          reason: reason || null
        });
      }
    );
  },

  // 退出推文流程之後：過守門、按 ⏎ 回原文章、還原閱讀位置，最後才回報結果。
  // 被擋下來的人也要回得去——他只是按了 X，不該因此丟掉閱讀進度。
  _preflightLeave: function(blockedMessage) {
    const self = this;
    const done = function(facts) {
      if (blockedMessage != null)
        return self._preflightFail({ source: 'ptt', message: blockedMessage });
      // 探路途中按了取消：人送回文章就好，不打開輸入框。
      if (self._cancelling)
        return self._preflightFail({ source: 'client', message: MSG.cancelled });
      self._preflightDone(facts);
    };
    // 取消時已經在文章裡 ⇒ 不必再按 ⏎。
    if (this._cancelling && (!this._lastFacts || this._lastFacts.kind === 'article'))
      return done(this._lastFacts);
    this._gate(this._lastFacts, function() {
      self._enqueueReopen(done);
    });
  },

  // start() 時人不在文章（preflight 的 reopen 沒回去）：先送 \f 看清楚現在在哪，
  // 再過守門。accept 是**白名單**——armed 期間可能已經斷線重連到登入畫面，
  // 在那裡往下送 X 等於亂按。
  //
  // 這裡送 \f 不違反「推文流程裡不用 fullRepaint」那條不變量：此刻人在列表／文章，
  // 沒有 vkey() 在等單一 byte（_enqueueAidRelocate 早就在同樣的位置這樣做）。
  _enqueueOrient: function() {
    const self = this;
    this._step({
      kind: 'longpush-orient',
      keys: '',
      fullRepaint: true,
      failMsg: MSG.unknownScreen,
      accept: function(c, facts) {
        return facts.kind === 'clean-list' || facts.kind === 'article';
      },
      done: function(c, result) {
        self._gate(result.facts, function() {
          self._enqueueOpen();
        });
      }
    });
  },

  // 步驟 1：按 X 進推文。回應有五種可能（型別選單／直接輸入列／小天使／冷卻／擋人）。
  _enqueueOpen: function() {
    const self = this;
    this._emit({});
    this._step({
      kind: 'longpush-open',
      keys: 'X',
      failMsg: '按 X 進推文沒有回應',
      accept: isPushAnswerable,
      done: function(c, result) {
        self._afterOpen(c, result);
      }
    });
  },

  _afterOpen: function(c, result) {
    if (c.kind === 'fatal') return this._fail(c.message, 'ptt');
    if (c.kind === 'forceComment') {
      // 不替使用者答「強制推文」：Ctrl-C 收掉 prompt 再報失敗（剩下的字留在錯誤框）。
      const self = this;
      this._abortSteps = 0;
      return this._enqueueAbort(function() {
        self._fail(c.message, 'ptt');
      });
    }
    if (c.kind === 'ratingMenu' || c.kind === 'textArea') {
      // 按 X 不該出現的畫面（評分選單、多行文字區）：不猜著送內容，Ctrl-C 收掉再停手。
      const self = this;
      this._abortSteps = 0;
      return this._enqueueAbort(function() {
        self._fail(MSG.unexpectedScreen);
      });
    }
    if (c.kind === 'cooldown') return this._enqueueDismissAndWait(c);
    if (c.kind === 'typeMenu') {
      if (c.commentOnly) this._modern = this.legacyTypeMenu = true;
      // 選了噓、選單沒有 2.（探路遇到冷卻時讀不到禁噓）：照送 2 會被記成 → 甚至推，也不替使用者
      // 改型別 ⇒ 收掉選單停手。
      if (this._typeKey === PUSH_TYPE_KEY.boo && !c.booAllowed) {
        const self = this;
        this._abortSteps = 0;
        return this._enqueueAbort(function() {
          self._fail(MSG.noBoo);
        });
      }
      return this._enqueueType();
    }
    if (c.kind === 'angel') return this._enqueueAngel();
    // inputPrompt：作者本人／90 秒內連推的降級分支，沒有型別選單可選。
    this._enqueueContent(c, result);
  },

  // 步驟 2：型別鍵。bbs.c#comment 是 vkey() ⇒ **單一 byte，不帶 Enter**
  // （Enter 會被下一個 getdata 吃掉 → 空內容 → 整則靜默取消）。
  _enqueueType: function() {
    const self = this;
    this._step({
      kind: 'longpush-type',
      keys: this._typeKey,
      failMsg: '選推文類型沒有回應',
      accept: function(c) {
        return (
          c.kind === 'inputPrompt' || c.kind === 'angel' || c.kind === 'fatal'
        );
      },
      done: function(c, result) {
        if (c.kind === 'fatal') return self._fail(c.message, 'ptt');
        if (c.kind === 'angel') return self._enqueueAngel();
        self._enqueueContent(c, result);
      }
    });
  },

  // 步驟 2.5：小天使匿名詢問（bbs.c#comment，vans → 要 Enter）。**空 Enter 等於答
  // YES**，所以一定要明確送 n。
  _enqueueAngel: function() {
    const self = this;
    this._step({
      kind: 'longpush-angel',
      keys: 'n\r',
      failMsg: '小天使匿名詢問沒有回應',
      accept: function(c) {
        return c.kind === 'inputPrompt' || c.kind === 'fatal';
      },
      done: function(c, result) {
        if (c.kind === 'fatal') return self._fail(c.message, 'ptt');
        self._enqueueContent(c, result);
      }
    });
  },

  // 步驟 3：內容 + Enter。queue 的 send 綁的是 raw conn.send（pttchrome.jsx），
  // 所以 convSend 會做的 Big5 轉碼要自己來（同 list_session 的貼上路徑）。
  _enqueueContent: function(screen, result) {
    // 這一幀的反白欄寬就是 maxlength（權威）；量不到才退回公式：prompt 上的帳號
    // ＋畫面上已完成的推文列有沒有 IP 欄（判不出來時取較短的那個＝安全方向）。
    // 這一則走哪一套由**這一幀**的輸入列決定（新留言系統的單行輸入列才有多行文字區可以切）。
    this._modern = !!screen.modern;
    this._calibrate(screen.userId, result && result.fieldWidth, result && result.rowTexts);
    this._recount();

    const spans = this._pendingSpans();
    if (!spans.length) return this._finish({ kind: 'done', message: '長推文完成' });
    this._span = spans[0];
    this._emit({});

    // 新留言系統：多行或一列放不下的一則走多行文字區（Tab → 內容 → ^X → y）。
    if (this._modern && !fitsModernLine(this._span.text, this._maxBytes)) return this._enqueueAreaOpen();

    const self = this;
    this._step({
      kind: 'longpush-content',
      keys: u2b(this._span.text) + '\r',
      failMsg: '推文內容沒有送出',
      accept: function(c) {
        return c.kind === 'confirm' || c.kind === 'fatal';
      },
      done: function(c) {
        if (c.kind === 'fatal') return self._fail(c.message, 'ptt');
        self._enqueueConfirm();
      }
    });
  },

  // 新留言系統的一則多行留言（vtuikit.c#vtextarea，push_screen.js 檔頭）：
  //   單行輸入列按 Tab ⇒ 切進多行文字區（vta_line_peek）。**不能把 Tab 跟內容同一包送**：先看到文字區
  //   才打字，認不出就停手（內容裡的 Enter 在單行輸入列是送出）。
  _enqueueAreaOpen: function() {
    const self = this;
    this._step({
      kind: 'longpush-area-open',
      keys: '\t',
      failMsg: '留言沒有切到多行模式',
      accept: function(c) {
        return c.kind === 'textArea' || c.kind === 'fatal';
      },
      done: function(c) {
        if (c.kind === 'fatal') return self._fail(c.message, 'ptt');
        self._enqueueAreaContent();
      }
    });
  },

  // 文字區裡 Enter＝換行（段落），^X＝送出 ⇒ vans 問「確定要送出嗎? (Y/S)…」。
  _enqueueAreaContent: function() {
    const self = this;
    const keys = this._span.text.split('\n').map((p) => u2b(p)).join('\r') + '\x18';
    this._step({
      kind: 'longpush-area-content',
      keys: keys,
      failMsg: '留言內容沒有送出',
      accept: function(c) {
        return c.kind === 'areaConfirm' || c.kind === 'fatal';
      },
      done: function(c) {
        if (c.kind === 'fatal') return self._fail(c.message, 'ptt');
        self._enqueueAreaConfirm();
      }
    });
  },

  // vans ⇒ 一個字元＋Enter。y 之後 vtextarea 收掉、comment() 寫進去再 FULLUPDATE。
  _enqueueAreaConfirm: function() {
    const self = this;
    this._step({
      kind: 'longpush-area-confirm',
      commits: true,
      keys: 'y\r',
      failMsg: '沒有等到留言存檔的結果',
      accept: function(c) {
        return c.kind !== 'areaConfirm' && c.kind !== 'busy';
      },
      done: function(c, result) {
        if (c.kind === 'fatal') return self._fail(c.message, 'ptt');
        self._onSegmentSent(result);
      }
    });
  },

  // 步驟 4：確定[y/N]。sizeof(ans)==2 ⇒ 只吃一個字元（bbs.c#comment）。
  _enqueueConfirm: function() {
    const self = this;
    this._step({
      kind: 'longpush-confirm',
      commits: true,
      keys: 'y\r',
      failMsg: '沒有等到推文存檔的結果',
      // 寫檔後 return FULLUPDATE，整頁重畫 ⇒ 離開確認列就是回應了；等檔案鎖（busy）還不是。
      accept: function(c) {
        return c.kind !== 'confirm' && c.kind !== 'busy';
      },
      done: function(c, result) {
        if (c.kind === 'fatal') return self._fail(c.message, 'ptt');
        self._onSegmentSent(result);
      }
    });
  },

  _onSegmentSent: function(result) {
    this._offset += this._span ? this._span.end : 0;
    this._span = null;
    this._sent++;
    // 第 1 則落地後畫面上就有自己剛推的那一列，用它把 IP 記錄板判準確
    // （第 1 則是用保守值算的，之後可以放寬）。
    // （已經量到欄寬時這裡不會改變結果，欄寬優先。）
    if (this._userId || this._fieldWidth)
      this._calibrate(null, null, result && result.rowTexts);
    else {
      const ip = detectIpLogged(result ? result.rowTexts : null);
      if (ip !== null) this._ipLogged = ip;
    }
    this._recount();

    // 每一則重新給一次定位額度。
    this._relocations = 0;

    const self = this;
    if (this._stopRequested()) return this._windDown();
    if (this._pendingSpans().length)
      return this._gate(result && result.facts, function() {
        self._enqueueOpen();
      });

    const total = this._sent;
    if (result && result.listKind === 'clean-list' && this._startedInArticle) {
      // comment()（舊名 recommend()）一律 return FULLUPDATE（bbs.c#read_post），上游會把人丟回文章
      // 列表。使用者是從文章裡按的，就把他送回去——但**先確認游標還在原篇**：
      // 開錯文章比推錯更糟（使用者會在錯的地方繼續讀、繼續推）。
      // 推完回文章落在**文末**（剛推的那幾則就在那），不還原推之前的閱讀位置。
      return this._gate(result.facts, function() {
        self._enqueueReopen(function() {
          self._finishDone(total);
        }, { toBottom: true });
      });
    }
    this._finishDone(total);
  },

  _finishDone: function(total) {
    this._finish({
      kind: 'done',
      message: '長推文完成，共送出 ' + total + ' 則'
    });
  },

  // -------------------------------------------------------------------------
  // 游標守門與重新定位
  // -------------------------------------------------------------------------

  // 在列表上做任何「對游標所指文章動手」的事之前都要先過這裡。
  // 決策表見 docs/long-push.md「游標錨定」。
  _gate: function(facts, proceed) {
    // 從列表接手（P90）沒有「人還在文章裡」這回事：認不出是乾淨列表（被水球蓋住、
    // footer 對不上…）就沒有東西能證明游標還在原篇 ⇒ 停手，不盲按 X。
    if (this._fromList && (!facts || facts.kind !== 'clean-list'))
      return this._fail(MSG.unknownScreen);
    // 不在列表上（還在文章／其他畫面）⇒ X 推的就是當前這篇，沒有歧義。
    if (!facts || facts.kind !== 'clean-list') return proceed();

    const state = checkCursorAnchor(facts, this._anchor);
    // 對得上、而且這一頁只有它對得上 ⇒ 就是原篇。同一人在同一串的原文／回文（主題剝掉
    // Re: 之後相同）會有兩列以上同身分：游標可能正好飄到另一篇上，身分照樣 'ok'。
    // 那種頁面只信 #AID（權威）；沒有 AID ⇒ findAnchorRowNum 也分不出來 ⇒ 停手。
    if (state === 'ok' && anchorMatchCount(facts, this._anchor) < 2) return proceed();
    if (state === 'ok' && !this._anchor.aid) return this._fail(MSG.articleMoved);

    // 連基準都沒有（文章標頭讀不到、也沒問到 AID）：退而求其次用**第一次**落地
    // 那一幀採一個。比文章標頭弱（可能已經飄過一次），但總比完全不比對好。
    // 有 AID 就**不**走這條——那是權威的，寧可多送一次 #<aid> 也不要把可能已經
    // 飄掉的畫面認成基準。
    if (!this._anchor || (!this._anchor.author && !this._anchor.aid)) {
      const cap = captureCursorAnchor(facts);
      if (!cap) return this._fail(MSG.cursorUnreadable);
      this._anchor = Object.assign({}, this._anchor, cap);
      return proceed();
    }

    this._enqueueRelocate(facts, proceed);
  },

  _enqueueRelocate: function(facts, proceed) {
    if (this._relocations >= MAX_RELOCATIONS)
      return this._fail(MSG.articleMoved);
    this._relocations++;

    // #<aid>⏎ 是 PTT 原生、權威的定位（read.c#select_by_aid 直接把 crs_ln 設到
    // 那一筆），優先用。
    if (this._anchor.aid) return this._enqueueAidRelocate(proceed);

    // 沒有 AID 就只能在**這一頁**上找回原篇再用編號跳。找不到＝原篇不在眼前，
    // 盲目翻頁去找等於在列表上亂按 —— 停手。
    const num = findAnchorRowNum(facts, this._anchor);
    if (num == null) return this._fail(MSG.articleMoved);
    this._enqueueNumberRelocate(num, proceed);
  },

  // 判準與 aid_navigation._enqueueAidSearch **共用同一個純函式**（aidSearchLanded）：
  // 兩邊送的是同一個 `#<aid>⏎` 交易，抄一份就會像 2026-09 的置底文 bug 一樣只修好
  // 一邊。置底（★）列沒有序號但**是**合法落點，理由與判準細節見該函式。
  _enqueueAidRelocate: function(proceed) {
    const self = this;
    this._step({
      kind: 'longpush-relocate-aid',
      // 舊文摘的 G AID 原樣送 # 會跳過板上的原文、開到文摘副本 ⇒ 換回 M（aid_codec.toPostAid）。
      keys: '#' + toPostAid(this._anchor.aid) + '\r',
      fullRepaint: true,
      failMsg: '找不到原本那篇文章',
      accept: function(c, facts) {
        return aidSearchLanded(facts);
      },
      // PTT 的使用限制整頁（activity_alert.js）：不等逾時，理由交給使用者、畫面留給 PTT。
      // 被拒（368f91f5）與限速中（f369626a，#AID 前先通知）都是：不按掉，理由交給使用者。
      bail: function(facts) {
        const alert = facts ? parseActivityAlert(facts.rowTexts, facts.rows) : null;
        return alert ? activityAlertHint(alert) : null;
      },
      done: function(c, result) {
        // #AID 是權威的：select_by_aid 要嘛把 crs_ln 設到那一筆，要嘛回「找不到」
        // （accept 已經擋掉），所以落地那一列就是原篇本人。
        self._afterRelocate(result.facts, proceed, true);
      }
    });
  },

  _enqueueNumberRelocate: function(num, proceed) {
    const self = this;
    this._step({
      kind: 'longpush-relocate-num',
      keys: String(num) + '\r',
      fullRepaint: true,
      failMsg: '游標移不回原本那篇文章',
      accept: function(c, facts) {
        return (
          facts.cursorRowNum === num &&
          facts.curY >= 3 &&
          facts.curY <= facts.rows - 2
        );
      },
      done: function(c, result) {
        // 編號只是行號，**沒有**身分保證（這整個 bug 的根因就是它）：跳完一定要
        // 用身分再驗一次。
        self._afterRelocate(result.facts, proceed, false);
      }
    });
  },

  // 定位落地之後。
  //
  // authoritative（#AID 那條路）＝這一幀的游標列就是原篇本人，於是**重新採一次
  // 錨點**。這一步同時修掉轉錄文的誤判：轉錄文的內文標頭是**原文**作者，列表上
  // 印的卻是轉錄者 ⇒ 第一次比對必定 moved，重採之後就對得上了，不會每則都來回
  // 定位一次。
  //
  // 非 authoritative（編號跳）＝我們只是把游標移到「自己剛剛比對出來的那一列」，
  // 中間 server 還可能再變一次 ⇒ 必須用身分再驗，不符就停手。
  _afterRelocate: function(facts, proceed, authoritative) {
    if (!authoritative) {
      if (checkCursorAnchor(facts, this._anchor) !== 'ok')
        return this._fail(MSG.articleMoved);
      return proceed();
    }
    const cap = captureCursorAnchor(facts);
    if (cap) {
      this._anchor.author = cap.author;
      this._anchor.subject = cap.subject;
      this._anchor.num = cap.num;
      if (cap.date) this._anchor.date = cap.date;
      else delete this._anchor.date;
    }
    proceed();
  },

  // 按 ⏎ 回到原文章並還原閱讀位置。三個消費者：送完全部推文的收工、探路之後的歸位（被擋下來的人
  // 也要回得去），以及送到一半使用者取消。land(facts) 的 facts 在回不去時是 null。
  // opts.toBottom：送完推文的收工 ⇒ 落在文末看自己剛推的，而不是推之前的位置。
  // opts.cancelled：使用者取消 ⇒ 回不去（逾時、斷線、被 flush）就照取消收工。
  _enqueueReopen: function(onLanded, opts) {
    const self = this;
    const toBottom = !!(opts && opts.toBottom);
    const cancelled = !!(opts && opts.cancelled);
    const land = function(facts) {
      // 決策表 'long-push'：送完（done）落在文末；探路／被擋／取消（cancel）回原列。
      // 沒有真的落在文章（逾時、還停在列表）一律 fail、不還原：還原要求會掛著等下一次
      // 進文章，套到使用者接著開的別篇（一打開就跳到第 N 列／文末）。
      // 按 Q 取 AID 會把使用者踢出文章（view_postinfo 也 return FULLUPDATE），
      // 不還原閱讀位置等於把他的進度吃掉。
      const inArticle = !!facts && facts.kind === 'article';
      self._endBookmark(!inArticle ? 'fail' : toBottom ? 'done' : 'cancel', {
        only: 'article',
        article: { lineIndex: self._readLineIndex }
      });
      onLanded(facts);
    };
    const landed = function(c, facts) {
      return facts.kind === 'article' || isPushAnswerable(c);
    };
    const step = function(keys, answeredLive) {
      self._step({
        kind: answeredLive ? 'longpush-reopen-live-no' : 'longpush-reopen',
        keys: keys,
        leaving: cancelled,
        flushed: cancelled
          ? function() {
              land(null);
            }
          : undefined,
        accept: function(c, facts) {
          return landed(c, facts) ||
            (!answeredLive && isLiveRepeatPrompt(lastRow(facts)));
        },
        done: function(c, result) {
          const facts = (result && result.facts) || null;
          // more.c#live_check_repeat：同一篇連開 10 次後，第 11 次開文前先問要不要直接進實況。
          // 長推文每段都要開回去一次，推幾段就撞上 ⇒ 這個 ⏎ 是我們按的、目的是回到文章，
          // 替使用者答 n（open_prompt.LIVE_REPEAT_DECLINE 的註解寫了為什麼只有這裡可以答）。
          // 答過就重新起算，同一趟不會再問第二次 ⇒ 只答一次，再問就當成回不去。
          if (!answeredLive && facts && isLiveRepeatPrompt(lastRow(facts)) && !landed(c, facts))
            return step(LIVE_REPEAT_DECLINE, true);
          land(facts);
        },
        // 回不去只是停在列表，推文本身已經送完了，不該報成失敗。
        fail: function() {
          land(null);
        }
      });
    };
    step('\r', false);
  },

  // -------------------------------------------------------------------------
  // 冷卻與取消
  // -------------------------------------------------------------------------

  // 冷卻橫幅要一個按鍵才消得掉，消掉後才輪得到倒數（讓畫面回到文章／列表，
  // 使用者看得到自己在哪）。
  _enqueueDismissAndWait: function(c) {
    const self = this;
    this._emit({ phase: 'cooldown', waitSec: c.waitSec, message: c.message });
    this._step({
      kind: 'longpush-cooldown',
      keys: KEY_DISMISS,
      failMsg: '冷卻提示沒有消掉',
      accept: function(s) {
        return s.kind !== 'cooldown' && s.kind !== 'fatal';
      },
      done: function() {
        self._waitCooldown(c);
      }
    });
  },

  _waitCooldown: function(c) {
    const self = this;
    let left = c.waitSec;
    this._emit({ phase: 'cooldown', waitSec: left, message: c.message });
    const tick = function() {
      if (!self.active || self._cancelling) return;
      left--;
      if (left > 0) {
        self._emit({ phase: 'cooldown', waitSec: left, message: c.message });
        self._timer = setTimeout(tick, 1000);
        return;
      }
      self._timer = null;
      // 橫幅消掉那一幀（_lastFacts）可能已經在列表上：重按 X 前同樣要過游標守門。
      self._gate(self._lastFacts, function() {
        self._enqueueOpen();
      });
    };
    this._timer = setTimeout(tick, 1000 + COOLDOWN_SLACK_MS);
  },

  // 取消收尾：把畫面從半途的推文流程帶回文章／列表。輸入列與確認列都吃 Ctrl-C
  // （清空 + abort ⇒ 什麼都不寫），橫幅吃任意鍵，型別選單沒有「取消」——送任何
  // 非數字都會被當成預設值進到輸入列，所以那一步先進去再 Ctrl-C 出來。
  // onSettled 是收尾完成後要做的事（取消、探路、認不得的畫面各傳各的）。onLost 是收尾鍵
  // 逾時／被 flush 時的出口——那時畫面狀態未知，**不可以**再往下送 ⏎ 這類鍵（不變量 2），所以探路那條路會直接回報失敗。
  // 單則上限的唯一計算點。fieldWidth（畫面反白欄寬）優先，其次才是公式的兩個輸入。
  _calibrate: function(userId, fieldWidth, rowTexts) {
    if (userId) this._userId = userId;
    if (fieldWidth) this._fieldWidth = fieldWidth;
    const ip = detectIpLogged(rowTexts || null);
    if (ip !== null) this._ipLogged = ip;
    const aligned = detectAlignedComments(rowTexts || null);
    if (aligned !== null) this._alignedCmt = aligned;
    this._maxBytes = pushMaxBytes({
      modern: this._modern,
      fieldWidth: this._fieldWidth,
      userId: this._userId,
      ipLogged: this._ipLogged,
      alignedCmt: this._alignedCmt
    });
  },

  _measureField: function() {
    const buf = this._termBuf;
    return buf && buf.inputFieldWidth ? buf.inputFieldWidth() : null;
  },

  // 收尾途中經過輸入列：量欄寬、記帳號，探路階段一併交給輸入框。
  _onAbortPrompt: function(s) {
    this._calibrate(s.userId, this._measureField(), null);
    const screen = this._phase === 'preflight' ? this._preflightScreen : null;
    if (!screen) return;
    if (s.userId && !screen.userId) screen.userId = s.userId;
    if (this._fieldWidth) screen.fieldWidth = this._fieldWidth;
  },

  _enqueueAbort: function(onSettled, onLost) {
    const self = this;
    const lost = onLost || onSettled;
    // 整個畫面都要：新留言系統的輸入列／確認列要看底列的上一列（push_screen.js 檔頭）。
    const rows = this._termBuf.rows;
    const rowTexts = [];
    for (let r = 0; r < rows; ++r) rowTexts.push(this._termBuf.getRowText(r, 0, this._termBuf.cols));
    const c = classifyPushScreen(rowTexts, rows);
    if (!isPushAnswerable(c) || this._abortSteps >= MAX_ABORT_STEPS) {
      onSettled();
      return;
    }
    this._abortSteps++;
    const keys = abortKeyFor(c);
    this._queue.enqueue({
      kind: 'longpush-abort',
      keys: keys,
      fullRepaint: false,
      probe: false,
      timeoutMs: STEP_TIMEOUT_MS,
      hardTimeoutMs: STEP_HARD_TIMEOUT_MS,
      expect: function(snapshot, facts) {
        const s = classifyPushScreen(facts.rowTexts, facts.rows);
        if (s.kind === c.kind) return false;
        // 型別選單上的 Ctrl-C 會被 vkey() 當成預設「推」、先落到輸入列 ⇒ 探路最常見
        // 的路徑只有這一幀看得到反白欄，不必多送任何鍵就量得到單則上限。
        if (s.kind === 'inputPrompt') self._onAbortPrompt(s);
        // 收尾完要用**新鮮的** facts 過守門（探路那條路接著要按 ⏎ 回文章）。
        self._lastFacts = facts;
        return { screen: s };
      },
      onDone: function() {
        self._enqueueAbort(onSettled, onLost);
      },
      // 收不回來就放手：畫面留在原生鏡像，使用者自己按 ← 就好。
      onFail: function(reason) {
        lost(reason);
      },
      onFlushed: function() {
        lost('flush');
      }
    });
  }
};

export default LongPushSession;
