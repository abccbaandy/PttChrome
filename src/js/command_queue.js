// Serialized machine-key queue for list easy reading (v4 principle C).
//
// pttbbs skips repaints while client keys are still in its input buffer
// (typeahead — PTT 編的是 pfterm：`mbbsd/pfterm.c#refresh` 開頭
// `if (ft.typeahead && fterm_typeahead()) return;`；screen.c 同義。
// see docs/pttbbs-screen-protocol.md §1/§2), so
// two machine keys in flight guarantee the intermediate screen is swallowed and
// any per-response detection races. This queue enforces ONE in-flight command:
// send keys → wait for a settled screen that satisfies `expect` → only then
// send the next.
//
// Completion is decided by CONTENT (the expect predicate over the settle
// snapshot/facts), never by timing or packet boundaries (§3 of the protocol
// doc: frame boundaries are unreliable). Timing is only used to trigger the
// v5 PROBE, never to conclude:
//   - soft timeout: re-armed on EVERY settle while the command is in flight
//     (a settle that doesn't satisfy expect still proves the link is alive —
//     a slow multi-write response keeps extending its own deadline);
//   - hard timeout: armed once at send, absolute cap. NEVER re-armed after
//     that — the probe branch used to re-arm it, handing a wedged command a
//     SECOND full hard window (worst case 2×hard ≈ 20s of frozen list render,
//     the 「畫面停住十幾秒才切原生」 report). The probe gets its own short
//     window instead (probeTimeoutMs).
// v5 deterministic-transaction contract (protocol §6):
//   - cmd.fullRepaint: append \f (Ctrl+L) to the sent keys — igetch's global
//     hotkey forces ONE full-frame repaint after the command's response, so
//     the expect always gets a complete screen to judge (zero-response
//     ambiguity gone). Safe even if the server is mid-getdata/pmore (§6).
//   - timeout → PROBE: instead of failing, send a bare \f (zero-side-effect
//     "where am I" probe) and give expect ONE more look at the guaranteed
//     full frame. Truthy → onDone as usual (the response was just slow/lost);
//     falsy → onFail('miss', facts) — a REAL answer, the caller reclassifies
//     the known-complete screen. A second silent timeout (probe unanswered =
//     link dead) → onFail('timeout'). Opt out with cmd.probe === false.
//   - opts.isCompleteFrame(facts): only a settle carrying a COMPLETE screen may
//     conclude 'miss'. The probe fires on a SHORT quiet window (list_session
//     runs 250ms), so on a slow link the command's own real response often
//     lands AFTER the probe went out — and a partial response frame is no
//     answer to the probe's "where am I". Without this gate every such frame
//     became a definitive miss → 誤降級原生 on any link slower than the probe
//     window. A non-complete frame re-arms the probe window instead (bounded
//     by MAX_PROBE_EXTENSIONS — an unbounded extension is the wedge this whole
//     design exists to avoid). Default () => true = the pre-gate behaviour,
//     so callers that cannot tell (unit tests, future embedders) are
//     unaffected.
//   - opts.stallCapMs（線路靜默寬限）：送出後**一個 byte 都還沒收到**時，探針窗
//     到期不判 timeout，改等到「送出起算 stallCapMs」為止。量到的事實（手機 APK
//     實錄）：行動網路上閒置一下之後的第一個命令，回應常常 1～2 秒後才整包到，
//     到了之後內容完全正確；同一條線上緊接著的命令只要十幾 ms。250/600/1200 的
//     快速失敗預算是照桌機 RTT 定的，在那種線上**每一個**前景交易都會判 timeout
//     降級原生（開文、離開列表全部失敗，回應晚一秒才到也救不回使用者的動作）。
//     這**不是** RTT 自適應：判定仍只看內容，計時仍只觸發探針；它只區分「線路有
//     回應但不是答案」（照舊快速 miss／timeout）與「線路完全沒聲音」（降級原生也
//     看不到任何新東西，只會丟掉使用者的動作）。有界：上限是送出起算的絕對值，
//     探針已經送過，超過就照舊 onFail('timeout')。收到任何 byte（noteRecv）即失去
//     寬限；被 expedite 催過的背景命令不享有（前景交易在等它讓線）。0／未設＝關。
//     凍結畫面的看門狗用 stallWaitMs() 讓路，否則 2.5s 後盾會先降級。
//   - opts.hasUnsettledOutput()（回應已到、還沒判讀）：資料寫進畫面緩衝之後，要再過
//     30ms（notify）＋50ms（settle）才輪到 onSettle；逾時計時器卻是送出時就排好的。
//     主執行緒卡過一陣（手機切回 App、機器忙）時逾時會先跑，把手上的回應說成
//     timeout。所以要判失敗的當下還有沒判讀的輸出，就再等 SETTLE_GRACE_MS，最多
//     MAX_SETTLE_GRACES 次（一直有輸出也不會無限等）。只延後判定、不改判準；沒有
//     未判讀的輸出時，逾時時間一毫秒都不變。預設 () => false。
//
// Zero dependencies: send and the timer functions are injected so unit tests
// drive it with vitest fake timers and the app binds it to conn.send.

// How many non-complete frames a probed command may absorb before its next
// unsatisfying settle is taken as the verdict regardless (see _concludes).
// 1 = worst case two probe windows on top of the soft window.
const MAX_PROBE_EXTENSIONS = 1;

// 見檔頭 opts.hasUnsettledOutput：notify 30ms ＋ settle 50ms，留一倍餘裕。
const SETTLE_GRACE_MS = 150;
const MAX_SETTLE_GRACES = 3;

// dropForNewConnection 最多清幾輪（失敗回呼可能再排下一步；一失敗就重排自己的也要停得下來）。
const MAX_DROP_ROUNDS = 20;

// App 實際接上的線路靜默寬限（見檔頭 opts.stallCapMs）。實錄的靜默長度
// 1.1～2.0 秒，留一倍餘裕；死線最壞多凍這麼久，之後照舊降級原生。
export const LINK_STALL_CAP_MS = 4000;

export function CommandQueue(opts) {
  this._send = opts.send;
  // Wrap the globals instead of storing them bare: calling a detached
  // setTimeout as this._setTimeout(...) makes `this` the queue → Chrome throws
  // "Illegal invocation".
  this._setTimeout =
    opts.setTimeout ||
    function(fn, ms) {
      return setTimeout(fn, ms);
    };
  this._clearTimeout =
    opts.clearTimeout ||
    function(t) {
      clearTimeout(t);
    };
  // Optional diagnostics tap (app wires it to debugRecorder?.log). Null by
  // default = zero cost; when a hang is reproduced the recording carries the
  // full per-command timeline (which kind, how long, done/miss/timeout).
  this._onEvent = opts.onEvent || null;
  // Optional "the wire is free now" notification (opt-in, null = zero cost).
  // Fired ONLY when the queue really went empty — no in-flight AND no pending —
  // which is why every call site sits AFTER _maybeSendNext(): open-jump's onDone
  // enqueues open-enter, and announcing idle in between would hand the wire to a
  // caller whose bytes the next command is about to collide with.
  // Consumer: EasyReading.onWireIdle — its auto page-down is gated on this queue
  // (easy_reading._send) and must be re-issued the moment the gate opens, not
  // 620ms later via its own watchdog.
  this._onIdle = opts.onIdle || null;
  // See the header: gates the 'miss' verdict on a complete screen. Default
  // "everything is complete" keeps the pre-gate behaviour for callers with no
  // way to tell one apart.
  this._isCompleteFrame =
    opts.isCompleteFrame ||
    function() {
      return true;
    };
  // See the header: 0 = off (the pre-stall behaviour, kept for embedders/tests
  // that drive timeouts without a wire).
  this._stallCapMs = opts.stallCapMs || 0;
  // See the header: bytes already in the screen buffer that no settle has judged.
  this._hasUnsettledOutput =
    opts.hasUnsettledOutput ||
    function() {
      return false;
    };
  this._inFlight = null;
  this._pending = [];
  this._dropping = false; // dropForNewConnection 進行中：回呼裡排的命令不送
  this._softTimer = null;
  this._hardTimer = null;
}

CommandQueue.prototype = {
  // cmd = {
  //   keys:          string to send verbatim,
  //   kind:          caller tag surfaced via inFlightKind (reducer context),
  //   expect(snapshot, facts): truthy when the settled screen IS the response —
  //                  the truthy value is passed to onDone (so an expect can
  //                  report HOW it completed, e.g. { edge: true }),
  //   fullRepaint:   append \f to keys — response ends in a guaranteed full
  //                  frame (protocol §6), for transactions whose bare response
  //                  is ambiguous (jump landings, zero-response edges),
  //   probe:         default true — on timeout send a bare \f and let expect
  //                  judge the full frame before failing; false = fail direct,
  //   timeoutMs:     soft timeout (default 3000) — triggers the probe, not
  //                  the failure,
  //   hardTimeoutMs: absolute cap from send (default 10000), never re-armed,
  //   probeTimeoutMs: how long the probe's full frame gets (default 2000),
  //   onDone(result), onFail(reason, facts) — reason 'miss' carries the
  //                  probed full frame's facts; 'timeout' = link silent;
  //                  'bail' = the bail predicate below ended it early,
  //   bail(snapshot, facts): optional. Checked on every settle the expect
  //                  rejected; truthy ⇒ the screen is conclusively NOT going to
  //                  become the response (PTT asks the user something instead)
  //                  ⇒ fail right away with reason 'bail' instead of waiting out
  //                  the soft/probe/hard budget. The truthy value is onFail's
  //                  3rd argument,
  //   onSend():      opt-in notification fired IMMEDIATELY BEFORE the keys go out.
  //                  A command that sits in `_pending` behind a background
  //                  prefetch must not decide anything at enqueue time — the
  //                  buffer can still grow, and a pivot/anchor captured then is
  //                  stale by the time it is sent (list_session's jump-home sets
  //                  prunePivot 1, which would steer the PREFETCH's prune while
  //                  article 1 is not in the buffer yet). Everything derived from
  //                  "the state right now" belongs here, not in the caller,
  //   onFlushed():   opt-in notification that flush() dropped this command
  //                  while in flight — flush stays SILENT for everyone else
  //                  (callers whose own state machine self-converges from the
  //                  native mirror), but a caller holding an input-blocking
  //                  flag (AidNavigation.active) must be able to release it.
  // }
  enqueue: function(cmd) {
    this._emit('enqueue', cmd);
    this._pending.push(cmd);
    this._maybeSendNext();
  },

  // Evaluate the in-flight command against a settled screen. Call on every
  // screenSettled BEFORE the state-machine reducer runs, so the reducer sees
  // inFlightKind AFTER completion is accounted for.
  // Returns how the settle was CONSUMED by the in-flight command — 'done'
  // (expect satisfied) or 'miss' (probe frame conclusively rejected) — else
  // null. The caller must mark such settles as command-owned: a completing
  // settle reads inFlightKind null right after, and a non-clean-list
  // completion frame (board-tail probe, jump park) would otherwise look like
  // an ownerless transient to the reducer's catch-all（2026-07-14 錄製檔：
  // 整板一頁的 prefetch edge 探針幀誤降級 functionMode）.
  onSettle: function(snapshot, facts) {
    const cmd = this._inFlight;
    if (!cmd) return null;
    const result = cmd.expect(snapshot, facts);
    if (result) {
      this._emit('done', cmd);
      this._finish();
      if (cmd.onDone) cmd.onDone(result);
      this._maybeSendNext();
      this._maybeIdle();
      return 'done';
    }
    const bailed = cmd.bail ? cmd.bail(snapshot, facts) : null;
    if (bailed) {
      // Same consumption contract as a miss: the frame is accounted for.
      this._emit('bail', cmd);
      this._finish();
      if (cmd.onFail) cmd.onFail('bail', facts, bailed);
      this._maybeSendNext();
      this._maybeIdle();
      return 'miss';
    }
    if (cmd._probed && this._concludes(cmd, facts)) {
      // The probe's full frame arrived and expect still says no — that is a
      // definitive MISS, not a maybe: hand the known-complete screen's facts
      // to the caller for reclassification (v5: failures are explicit).
      this._emit('miss', cmd);
      this._finish();
      if (cmd.onFail) cmd.onFail('miss', facts);
      this._maybeSendNext();
      this._maybeIdle();
      return 'miss';
    }
    // Response still in progress — the settle proves activity, extend. Once
    // probed, extend by the PROBE window only: falling back to the full soft
    // window here would hand a wedged command a fresh budget, which is exactly
    // what the hard timer exists to prevent.
    this._emit('settle-pending', cmd);
    this._armSoft(cmd, cmd._probed ? cmd.probeTimeoutMs || 2000 : undefined);
    return null;
  },

  // A FOREGROUND transaction is queued behind a background command: cut the
  // in-flight command's remaining wait down to `ms` so the queue hands over in
  // ~a round-trip instead of its full soft/hard budget. The short deadline
  // triggers the ordinary \f probe (zero side effects, guaranteed full-frame
  // answer — protocol §6), so this is NOT a cancellation: the command stays in
  // flight and keeps its pairing, and its answer is still judged by content.
  // Deliberately never _finish()es early — that is what turns an on-the-wire
  // response into an ownerless settle able to satisfy the next transaction's
  // expect (invariant 7's live race: the leave-board expect ate a prefetch
  // anchor's landing).
  // Without this, pressing Enter/←/digits right after a burst of page keys
  // froze the list render for the in-flight prefetch's ENTIRE budget before a
  // single byte of the user's command went out（回報：「畫面停住、顯示處理中，
  // 過一陣子才復原」）.
  expedite: function(ms) {
    const cmd = this._inFlight;
    if (!cmd) return;
    // 有人在等它讓線 ⇒ 不給線路靜默寬限（見檔頭 stallCapMs）；已經在寬限裡
    // 乾等的，照一般 expedite 的短窗收掉（到期走 fail，同樣不提前 finish）。
    cmd._expedited = true;
    if (cmd._stalling) {
      this._emit('expedite', cmd);
      this._armSoft(cmd, ms || 250);
      return;
    }
    if (cmd._probed || cmd.probe === false) return;
    this._emit('expedite', cmd);
    this._armSoft(cmd, ms || 250);
  },

  // Drop everything, silently (no onFail): entering functionMode / pref off /
  // leaving the board. Whatever response is still on the wire gets absorbed by
  // the native mirror, which renders anything correctly.
  flush: function() {
    const cmd = this._inFlight;
    const wasBusy = !!cmd || this._pending.length > 0;
    if (cmd) this._emit('flush', cmd);
    this._finish();
    this._pending = [];
    // opt-in only (see cmd.onFlushed): everyone else keeps the silent contract.
    if (cmd && cmd.onFlushed) cmd.onFlushed();
    // Only when the flush actually freed the wire — an already-idle flush
    // (cleanup runs it unconditionally) must not spin the consumer.
    if (wasBusy) this._maybeIdle();
  },

  // 新連線開始前（App.onConnect，線路還沒接通）：清掉在飛與排隊中的每一條，並通知每一條
  // （onFlushed，沒有就 onFail('disconnected')）。斷線那一刻的清法是列表 session cleanup 的
  // flush()，只在它接管畫面時才跑，而且斷線之後還排得進新的命令：它的鍵被關掉的線路吃掉，自己
  // 卻還在等回應 ⇒ 幾秒內重連的話，下一步（s<板名>⏎）會打進登入畫面。
  // 跟 flush() 不同：排隊中的也通知（這裡沒有「別的擁有者接手」，不說就永遠握著輸入閘門）；
  // 回呼裡接著排的命令不送出去、下一輪一起清；不叫 onIdle（好讀不該對登入畫面翻頁）。
  // 登入後才跳的（深層連結、回到原處）等看到主功能表才排，不在這裡。
  dropForNewConnection: function() {
    this._dropping = true;
    try {
      for (let round = 0; round < MAX_DROP_ROUNDS && !this.idle; ++round) {
        const cmds = this._inFlight ? [this._inFlight].concat(this._pending) : this._pending;
        this._finish();
        this._pending = [];
        cmds.forEach((cmd) => {
          this._emit('flush', cmd);
          if (cmd.onFlushed) cmd.onFlushed();
          else if (cmd.onFail) cmd.onFail('disconnected');
        });
      }
    } finally {
      this._finish();
      this._pending = [];
      this._dropping = false;
    }
  },

  // Drop only the queued-but-unsent commands, keeping the in-flight one so its
  // response stays PAIRED (v5): flushing an in-flight command turns its
  // still-on-the-wire response into an ownerless settle that can prematurely
  // satisfy the next transaction's expect (live race: the leave-board expect
  // ate a prefetch anchor's landing). A T2 transaction enqueued after this
  // waits its turn behind the in-flight command — serialization is the fix.
  flushPending: function() {
    this._pending = [];
  },

  // Drop only the pending commands whose kind starts with `prefix` — a failed
  // prefetch anchor must cancel its paired page command but never a user
  // transaction serialized behind it (the preamble's flushPending may have
  // already replaced the page command with the transaction).
  flushPendingKind: function(prefix) {
    this._pending = this._pending.filter(function(c) {
      return (c.kind || '').indexOf(prefix) !== 0;
    });
  },

  // flush() 的**限縮版**：只丟掉 kind 以 `prefix` 開頭的命令（含在飛的那一條）。
  // 這條佇列被四個擁有者共用（ListSession / BoardListSession / AidNavigation /
  // LongPush），而 cleanup 這種「我收攤了」的動作以前一律 flush() 整條 —— 兩種
  // 列表 session 都掛在同一個 screenSettled 上，**同一幀**可能一邊收攤、另一邊
  // 剛排好 prefetch，整條 flush 就會把對方的命令靜默殺掉。收攤只該清自己的。
  flushKind: function(prefix) {
    this.flushPendingKind(prefix);
    const cmd = this._inFlight;
    if (!cmd || (cmd.kind || '').indexOf(prefix) !== 0) return;
    this._emit('flush', cmd);
    this._finish();
    if (cmd.onFlushed) cmd.onFlushed();
    this._maybeSendNext();
    this._maybeIdle();
  },

  // App.onData 每收到一包就呼叫：在飛的命令從此「聽過線路的聲音」，失去靜默寬限。
  // 不用 settle 判定：settle 只會送到佇列擁有者那一邊（list_render_owner 的分流），
  // 收包才是唯一不分擁有者的事實。
  noteRecv: function() {
    if (this._inFlight) this._inFlight._heard = true;
  },

  // 在飛命令還能因線路靜默再等多久（ms）；0 ＝不在靜默寬限內（已收過 byte、
  // 被催過、寬限關閉或已用完）。凍結看門狗用它讓路（見檔頭 stallCapMs）。
  stallWaitMs: function() {
    return this._inFlight ? this._stallLeft(this._inFlight) : 0;
  },

  get inFlightKind() {
    return this._inFlight ? this._inFlight.kind : null;
  },

  // 這條佇列上（在飛的 ＋ 排隊中的）有沒有 kind 以 `prefix` 開頭的命令？
  // 前景導覽鍵的**冪等守門**：Home/End 連按時只該排一筆交易，第二筆會排在
  // 第一筆後面，把使用者拉去同一個落點兩次（多一趟 round-trip，還會讓
  // 「讀取中…」在中間閃一下）。用 kind 而不是自己在 caller 記旗標：旗標的清除
  // 路徑（onDone／onFail／flush／flushKind）有四條，漏一條就是永久卡死。
  hasKind: function(prefix) {
    if (this._inFlight && (this._inFlight.kind || '').indexOf(prefix) === 0)
      return true;
    return this._pending.some(function(c) {
      return (c.kind || '').indexOf(prefix) === 0;
    });
  },

  get idle() {
    return !this._inFlight && this._pending.length === 0;
  },

  _maybeSendNext: function() {
    if (this._dropping || this._inFlight || this._pending.length === 0) return;
    const cmd = this._pending.shift();
    this._inFlight = cmd;
    cmd._probed = false;
    cmd._probeExtensions = 0;
    cmd._heard = false;
    cmd._expedited = false;
    cmd._stalling = false;
    cmd._settleGraces = 0;
    cmd._sentAt = Date.now();
    this._armBoth(cmd);
    this._emit('send', cmd);
    // See cmd.onSend: last chance to derive state, and the ONLY point at which a
    // queued command may touch shared state — a command dropped by flush() while
    // still pending must never have run it.
    if (cmd.onSend) cmd.onSend();
    this._send(cmd.fullRepaint ? cmd.keys + '\f' : cmd.keys);
  },

  _armBoth: function(cmd) {
    this._armSoft(cmd);
    this._clearTimeout(this._hardTimer);
    this._hardTimer = this._setTimeout(() => {
      this._timedOut(cmd);
    }, cmd.hardTimeoutMs || 10000);
  },

  // ms omitted = the command's own soft window; expedite/probe pass a short one.
  _armSoft: function(cmd, ms) {
    this._clearTimeout(this._softTimer);
    this._softTimer = this._setTimeout(() => {
      this._timedOut(cmd);
    }, ms || cmd.timeoutMs || 3000);
  },

  // Quiet link. First time (probe allowed): force a full frame with a bare \f
  // and let onSettle's expect judge it. Second time / probe opted out: fail.
  _timedOut: function(cmd) {
    if (this._inFlight !== cmd) return; // already completed/flushed
    if (cmd.probe !== false && !cmd._probed) {
      cmd._probed = true;
      // SOFT only: re-arming hard here would grant a second full hard window
      // (2×hard worst case). The hard timer armed at send stays the absolute
      // deadline; if it already fired, this short probe window is the cap.
      this._armSoft(cmd, cmd.probeTimeoutMs || 2000);
      this._emit('probe', cmd);
      this._send('\f');
      return;
    }
    // 回應已經在畫面緩衝裡、只差 settle 還沒輪到跑 ⇒ 等它判讀（見檔頭 hasUnsettledOutput）。
    // hard 走到這裡也一樣；之後由 soft 的短窗收尾。
    if (cmd._settleGraces < MAX_SETTLE_GRACES && this._hasUnsettledOutput()) {
      cmd._settleGraces++;
      this._emit('settle-grace', cmd);
      this._armSoft(cmd, SETTLE_GRACE_MS);
      return;
    }
    // 線路從送出到現在一個 byte 都沒回：降級原生也看不到任何新東西，只會丟掉
    // 使用者的動作 ⇒ 在絕對上限內繼續等（見檔頭 stallCapMs）。soft／hard 兩個
    // 計時器都會走到這裡，重複進來只是把 soft 重設成同一個截止點。
    const stallLeft = this._stallLeft(cmd);
    if (stallLeft > 0) {
      cmd._stalling = true;
      this._emit('stall', cmd);
      this._armSoft(cmd, stallLeft);
      return;
    }
    this._emit('fail', cmd);
    this._finish();
    if (cmd.onFail) cmd.onFail('timeout');
    this._maybeSendNext();
    this._maybeIdle();
  },

  // May THIS settle end a probed command as 'miss'? Only a complete screen is
  // an answer to the probe (see the header). A partial frame buys one more
  // probe window; past MAX_PROBE_EXTENSIONS we stop believing a full frame is
  // ever coming and take the verdict anyway.
  _concludes: function(cmd, facts) {
    if (this._isCompleteFrame(facts)) return true;
    if (cmd._probeExtensions >= MAX_PROBE_EXTENSIONS) return true;
    cmd._probeExtensions++;
    return false;
  },

  _stallLeft: function(cmd) {
    if (!this._stallCapMs || cmd._heard || cmd._expedited || cmd.probe === false) return 0;
    const left = this._stallCapMs - (Date.now() - cmd._sentAt);
    return left > 0 ? left : 0;
  },

  // See _onIdle: announce ONLY a genuinely empty queue, and only to an opt-in
  // consumer. Never called before _maybeSendNext.
  _maybeIdle: function() {
    if (this._onIdle && this.idle) this._onIdle();
  },

  _emit: function(name, cmd) {
    if (!this._onEvent) return;
    this._onEvent(name, {
      kind: cmd.kind || null,
      sinceSentMs: cmd._sentAt ? Date.now() - cmd._sentAt : null,
      pendingLen: this._pending.length,
      probed: !!cmd._probed
    });
  },

  _finish: function() {
    this._clearTimeout(this._softTimer);
    this._clearTimeout(this._hardTimer);
    this._softTimer = null;
    this._hardTimer = null;
    this._inFlight = null;
  }
};
