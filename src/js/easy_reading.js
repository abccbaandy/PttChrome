import { parseStatusRow, statusRowFits, statusSignature } from './string_util';
import { rowToText } from './comment_parse';
import { readEffectivePrefs } from './pref_storage';
import { ACT_EXIT_ARTICLE } from './mouse_regions';
import { TRACE } from './util';
import { pmorePrefScreenSeen, parseRawModeFromPrefRow } from './pmore_pref';
import { altRemapCharCode, isAltRemapEvent } from './term_keyboard';
import { i18n } from './i18n';
import { findShortcutLabel } from './platform';
import { offsetTopWithin } from './scroll_anchor';
import { renderChunksAround } from '../render/screen_chunk';
import { isJumpParkedListScreen } from './list_session';
import { createBottomStick } from './bottom_stick';
import { recordFor } from './reading_record';
import { isLiveStatusRow, liveKeyMirrors } from './live_mode';
import { PAGE_STATE } from './screen_model';
import { TITLE_ROW_UNICOLOR_COLS } from './screen_titles';

// Pure decision for auto-enabling easy reading, evaluated once per settle edge
// (term_buf 'pageStateSettled'), not per redraw frame. Kept side-effect free so it
// can be regression-tested in tests/unit/easy_reading_logic.test.js.
//
// It operates on term_buf's DEBOUNCED pageState stream: settledPageState only
// advances once the screen has been quiet for SETTLE_MS, so the transient
// half-painted frames (empty last row -> pageState 0) that PTT emits while painting
// an article never appear here. That lets us use a clean, edge-correct "settled into
// an article (3) from a list/menu" check without the transient-frame race the old
// `cameFromList` latch had to work around. Because it is edge-triggered (the caller
// only invokes it on a settle transition), the in-post flicker after
// switchToNativeAtBottom (still pageState 3, settled stays 3 → no new edge) can no
// longer re-enable against the user's choice; likewise a pass/edit/normal screen
// (5/6/0) is excluded, so e.g. returning from in-article help does not re-enable.
// See docs/easy-reading.md.
export function nextEasyReadingState({
  settledPageState, prevSettledPageState, prevSettledParkedList, enabled, enablePref, supported, navActive
}) {
  // navActive：AID 跳文／deep link 正在驅動畫面。導航途中的每一張畫面都是「別人
  // 的」—— 尤其進板畫面是不折不扣的 pmore（與文章同形，pageState 3），在主功能表
  // (1) 之後就構成一個 1→3 edge，好讀會把進板公告當成文章開始累積（送鍵雖然被
  // _send 的閘門擋住，_enabled 卻已經被翻成 true）。目標文章的落地改由
  // ensureEnabledOnArticle 負責 —— 只有它知道哪一張畫面才是真的目標。
  if (navActive) return false;
  // Re-enable when we settled INTO an article (3) FROM a screen you open articles
  // from: a board LIST (2) or a MENU (1). The 1 covers 精華區 (essence): its top
  // level (首列【精華文章】) settles to MENU(1) and sub-folder listings to MENU(1)
  // or LIST(2) — both let you Enter straight into an article. Without the 1, after
  // switchToNativeAtBottom inside 精華區 the next article arrives on a 1->3 (not
  // 2->3) edge, so easy reading never re-enabled — stuck native until you backed out
  // to a real board list. 主功能表/分類看板 are also MENU(1) but you can't open an
  // article directly from them (you pass through a board LIST first), so a 1->3 edge
  // in practice only comes from 精華區.
  return settledPageState === PAGE_STATE.READING &&
    settledFromListOrMenu(prevSettledPageState, prevSettledParkedList) &&
    !enabled && enablePref && supported;
}

// 「上一張靜止畫面是能直接開文的列表／選單」。0 只在 prevSettledParkedList 時算數：
// 舊版 server 跳號後底列留空（list_session#isJumpParkedListScreen），使用者停在
// 落點再 Enter，文章就踩 settled 0→3 進來。**不是放寬成「0→3 都算」**：文章中途
// 的 0 dip（footer 半畫）不會長成列表指紋，那條仍然不開（P4，見下方
// nextEasyReadingExternalLanding 的註解）。
export function settledFromListOrMenu(prevSettledPageState, prevSettledParkedList) {
  if (prevSettledPageState === PAGE_STATE.LIST || prevSettledPageState === PAGE_STATE.MENU) return true;
  return prevSettledPageState === PAGE_STATE.NORMAL && !!prevSettledParkedList;
}

// Pure decision for the SECOND auto-enable route: easy reading is off because the user
// switched to native inside a post (the End/F8 key), and the screen has now settled on
// the FIRST page of a DIFFERENT post. nextEasyReadingState cannot see this — `[`/`]`/
// `a`/`b`/`f`/`=` keep pageState at 3 the whole way, so there is no settle edge at all,
// and easy reading stayed off until the user went back through a list. That is the
// "半永久原生模式" report.
//
// Keyed on article IDENTITY, deliberately not on a pageState edge:
//   - docs/easy-reading.md forbids treating "dipped out of 3 and came back" as a new
//     article (a mid-article status-row misparse does exactly that, and re-enabling
//     there would re-send a PageDown for the same page — the P4 duplicate);
//   - the one false positive an edge-based rule cannot exclude is the user pressing
//     native Home/0/g back to line 1 of the SAME post. Comparing the header rows kills
//     it outright.
// `articleKey` = the post's 作者/標題/時間 rows; row 0 alone collides on an `a`
// (same-author) jump. `nativeArticleKey` is the key of the post the user switched away
// from — see _applyRowState for where it is captured (every CONFIRMED first page, not
// once per enterEasyReading: that older single capture point stored the WRONG post on
// two paths and made the comparison below vacuous, which is the 「原生下按 Home 就被切
// 回好讀」 report).
//
// Both keys must be KNOWN — this route exists solely for "the user switched to native
// themselves and has since jumped elsewhere", so not knowing which post they switched
// away from means staying native (the hotkey is always there). Treating an unknown
// `nativeArticleKey` as "easy reading was never on here ⇒ re-enable" is fail-OPEN: any
// missed capture turns a same-post native Home back into a false re-entry. The ordinary
// list→article enable is nextEasyReadingState's job, not this one's.
export function nextEasyReadingReentry({
  pageState, complete, enabled, enablePref, supported, functionMode,
  statusStart, articleKey, nativeArticleKey, navActive
}) {
  if (enabled || !enablePref || !supported || functionMode || navActive) return false;
  if (pageState !== PAGE_STATE.READING || !complete) return false;
  if (statusStart !== 1) return false;          // only ever on a post's first page
  if (!articleKey || !nativeArticleKey) return false;  // can't tell → stay native
  return articleKey !== nativeArticleKey;
}

// 第三條自動開好讀的路線：**外部導航 run 的落地**（aid_navigation._enqueueOpen 的
// onDone —— 全專案唯一「run 確定落在目標文章上」的點）。另外兩條在這裡結構性地
// 不可能成立：
//
//   - nextEasyReadingState 要的是 settled 1|2 → 3 edge，但文章的前一步是 AID 搜尋
//     落地，而 pttbbs 把那張畫面的 footer 列留成空白（見 aid_navigation
//     ._enqueueAidSearch 的註解：# prompt 清掉它、跳轉重畫不補、\f 也補不回來）
//     ⇒ term_buf.setPageState 末段的 isLineEmpty 分支 ⇒ pageState 0 ⇒ 目標文章是
//     踩著 0→3 進來的，edge 永遠不成立。
//   - nextEasyReadingReentry 要 nativeArticleKey 已知，而冷啟動 deep link 從來沒
//     開過任何一篇文章，那個 key 必然是 null（fail-safe 設計，不能為此放寬）。
//
// 刻意**不是**去放寬 nextEasyReadingState 的 edge 條件（「0→3 也算」）：文章中途
// 任何一次 prompt／編輯器／footer 半畫的 dip 都會產生 3→0→3，那會在同一頁重新
// enterEasyReading（它會 _resetPagingState 清掉 _inFlightSig）並重送一次 PageDown
// ⇒ pttbbs typeahead skip ⇒ 整頁文字永久遺失（P4）。docs/easy-reading.md 明文禁止。
// 所以本路線 edge-free 但**一次性**：只由導航自己的落地 callback 觸發。
//
// `enabled` 那道 gate 是整個設計最不能拿掉的一行：既有 edge 路線若已經開了好讀，
// 這裡必須是 no-op，否則就是上面說的那個重複 enterEasyReading。
export function nextEasyReadingExternalLanding({
  pageState, complete, statusStart, enabled, enablePref, supported, navActive
}) {
  if (enabled || !enablePref || !supported || navActive) return false;
  if (pageState !== PAGE_STATE.READING || !complete) return false;
  return statusStart === 1;   // 只認文章第一頁：從中途頁開始累積會少掉前面的內容
}

// Pure per-frame row-state machine for _onChanged: given the current pageState and
// cursor position (the status-row parse is computed by the caller and passed in as a
// boolean, keeping this free of string_util/DOM), decide the next easy-reading render
// state. Returns the next flag values plus three control signals: `pageStateOverride`
// (5 when a non-article "press any key" screen is detected, else null),
// `consumeIgnoreOneUpdate` (clear the one-shot suppression), and `halt` (the caller had
// an early return here — purely informational now since nothing follows the apply).
// Side-effect free so the branchy logic is regression-tested in
// tests/unit/easy_reading_logic.test.js.
//
// 只認「游標停在末列末欄」的完整幀：文章內的 prompt / 選單 / 編輯器一律由 functionMode
// 鏡像原生畫面處理（_onKeyDownProcessUI 對任何單字元鍵都先 _enterFunctionMode，而
// _onChanged 在 functionMode 下直接 return），所以這裡不需要、也不應該再去辨識
// 推文輸入列 / 回應選單那類 prompt 幀。
export function nextEasyReadingRowState({
  pageState, startedEasyReading,
  reachedPageEnd, sendCommandAfterUpdate, ignoreOneUpdate,
  curX, curY, lastRowNum, lastColNum,
  isStatusRow, lastRowFirstChFg, lastRowFirstChBg, pagePercent, isLiveRow
}) {
  let pageStateOverride = null;
  let consumeIgnoreOneUpdate = false;
  let halt = false;

  // dealing with page state jump to 0 because last row wasn't updated fully
  startedEasyReading = (pageState == PAGE_STATE.READING);

  if (startedEasyReading) {
    if (curY == lastRowNum && curX == lastColNum) {
      if (ignoreOneUpdate) {
        consumeIgnoreOneUpdate = true;
        halt = true;
      } else if (isStatusRow) {
        // 「已看完整篇」的判準（pttbbs @ efc21a30）：
        //
        // 主判準 = footer 的百分比（P3）。mf_display_footer 算
        //   progress = (int)((dispe - start) * 100 / len)
        // 整數除法使 progress==100 ⟺ dispe >= end ⟺ mf_viewedAll()，**完全等價**。
        //
        // 次判準 = footer 第一段的配色（mf_display_footer 依 mf_viewedAll()/
        // mf_viewedNone() 選色）：
        //   PMORE_COLOR_FOOTER1_VIEWALL  ANSI_COLOR(37;44) → fg 7 / bg 4 ← 這裡
        //   PMORE_COLOR_FOOTER1_VIEWNONE ANSI_COLOR(33;45) → fg 3 / bg 5
        //   PMORE_COLOR_FOOTER1          ANSI_COLOR(34;46) → fg 4 / bg 6
        // 保留為 fallback（pagePercent 拿不到時），但**不再是主判準**：pfterm 是
        // per-cell dirty 更新（P6），(rows-1, 0) 這一格只有在真的變色時才會重畫，
        // 用單一格的顏色推論全域狀態比讀百分比脆弱。
        if (pagePercent >= 100 ||
            (pagePercent == null && lastRowFirstChBg == 4 && lastRowFirstChFg == 7)) {
          reachedPageEnd = true;
        } else {
          reachedPageEnd = false;
          if (!sendCommandAfterUpdate) {
            // send page down
            sendCommandAfterUpdate = '[6~';
          }
        }
      } else if (isLiveRow) {
        // 官方推文實況（文章裡按 v）：還在文章裡，但畫面是 live_run 的，不是 pmore 的頁 ⇒
        // 不翻頁（PageDown 在實況裡沒有意義）、讀完與否維持原判，也不是 PASS 畫面。
        // 推文由 term_view._accumulateLive 接進累積頁。
      } else {
        pageStateOverride = 5;
        startedEasyReading = false;
      }
    } else {
      // 游標不在末列末欄 ⇒ 這一幀不是「PTT 畫完、正在等輸入」的完整文章畫面
      // （半畫好的幀、或 prompt 幀——後者已由 functionMode 接手）。什麼都不做。
      halt = true;
    }
  }

  return {
    startedEasyReading, reachedPageEnd,
    sendCommandAfterUpdate, pageStateOverride, consumeIgnoreOneUpdate, halt
  };
}

// How many times the recovery path may re-send a PageDown that produced no response.
export const PAGE_DOWN_MAX_RETRIES = 1;

// How long after OUR OWN send a recovery trigger must wait before it may conclude the
// key was lost. See nextPageDownDecision's `recovery` note for why the settle event
// alone is not evidence of a lost key.
//
// 600ms ≈ 3x the worst frame cycle and ~8x the worst send→receive RTT observed in the
// 4700-line recording (ptt-debug-20260809). The two error costs are wildly asymmetric:
// too short ⇒ a duplicate key ⇒ P4 ⇒ a page lost for good; too long ⇒ one extra pause
// in the rare genuinely-lost-key case, invisible next to the 200ms frame period a long
// article already has. Deliberately a constant, not an adaptive RTT estimate: the only
// measurable input (settle latency) is itself polluted by render time, and a moving
// threshold makes the decision untestable. Tune it from recordings — _maybeSendPageDown
// logs sinceSentMs on every non-send/wait action.
export const PAGE_DOWN_GRACE_MS = 600;

// Precise gap seeks allowed per article before falling back to the whole-article
// re-read. A seek costs one round trip and keeps everything already accumulated, so it
// is worth retrying a few times; the Home fallback costs the entire article.
export const HEAL_GOTO_MAX = 3;

// Pure decision for the auto page-down loop, expressed as a SINGLE IN-FLIGHT
// request/response transaction. See docs/pttbbs-screen-protocol.md §13.
//
// WHY a transaction and not "send whenever the screen looks ready":
//   P4 — pfterm.c#refresh returns WITHOUT drawing while the client still has keys in
//   pttbbs' input buffer (`if (ft.typeahead && fterm_typeahead()) return;`). So if a
//   second PageDown reaches PTT while it is still drawing the answer to the first, the
//   intermediate screen is never sent — that page's text is lost for good. This is the
//   "※ 發信站 / ※ 文章網址 那段消失" report: not a parse bug, a lost screen.
//   The previous code only deduped on the settle path; the fast path (_onViewUpdated)
//   recorded the page signature but never checked it, so any second "complete-looking"
//   frame on the SAME page (functionMode resume's forced notify, a waterball repaint,
//   any other forced notify) fired a duplicate PageDown.
//
// The response ack is the page SIGNATURE — the status row's "第 S~E 行" range, which
// changes on every successful page-down (P1/P2). While it still equals what we sent
// from, the response has not arrived and we must not send again.
//
//   P3 — progress==100 ⟺ mf_viewedAll() (the integer division makes them exactly
//   equivalent), and PMORE_UINAV_FORWARDPAGE returns immediately when viewedAll, i.e.
//   PTT answers a PageDown at the bottom with COMPLETE SILENCE. So percent is the
//   authoritative "stop" signal — more robust than the footer's first-cell colour,
//   which pfterm only repaints when that cell actually changes (P6).
//
//   P6 — only a frame whose cursor is parked at (rows-1, cols-1) is a complete server
//   response; anything else still carries the previous page's footer.
//
// `recovery` marks a path that is ALLOWED to re-send: the settle event, or the
// send-anchored watchdog (_armWatchdog). A resend is only safe once PTT has flushed and
// is blocked in dogetch, with no in-flight repaint left for the key to be swallowed by.
//
// `sinceSentMs` — ms since WE sent the outstanding key — is what actually establishes
// that. The settle event does NOT: term_buf's settle timer is armed by the frames that
// arrived BEFORE our send, and on a long article (4600+ accumulated rows) the React
// render pushes its callback out past our own send, so the quiet period it measured
// says nothing about whether PTT answered us. That is the 4700-line "自動跳回第一頁"
// report: settle fired 77ms after the send, in the same millisecond the answer arrived,
// concluded the key was lost, and the duplicate PageDown cost a whole page to P4 —
// which the gap self-heal then "fixed" by re-reading the article from line 1.
//
// null sinceSentMs is treated as elapsed (fail-open): the caller always stamps it
// alongside inFlightSig, and a missing stamp must never wedge the transaction.
// Returns the next state alongside the action so the caller stays a thin shim.
export function nextPageDownDecision({
  enabled, functionMode, complete, isStatusRow, pagePercent,
  sig, inFlightSig, retries, recovery, sinceSentMs, graceMs
}) {
  const keep = { action: 'none', inFlightSig, retries, reachedPageEnd: undefined };
  if (!enabled || functionMode || !complete || !isStatusRow || sig == null)
    return keep;
  if (pagePercent >= 100)
    return { action: 'done', inFlightSig: null, retries: 0, reachedPageEnd: true };
  const gate = inFlightGate({ sig, inFlightSig, retries, recovery, sinceSentMs, graceMs });
  if (gate)
    return { action: gate.action, inFlightSig, retries: gate.retries, reachedPageEnd: false };
  return { action: 'send', inFlightSig: sig, retries: 0, reachedPageEnd: false };
}

// 單一 in-flight 交易的閘門（nextPageDownDecision 與 nextReverseReadDecision 共用）：
// 畫面簽章仍等於送鍵當下的簽章 ⇒ 回應還沒到。回 null ＝ 線上沒有未回應的鍵（可以送下
// 一個）；否則回 { action: 'wait' | 'retry' | 'giveup', retries }。grace／retry 的理由
// 見 nextPageDownDecision 上方的長註解（P4、sinceSentMs）。
export function inFlightGate({ sig, inFlightSig, retries, recovery, sinceSentMs, graceMs }) {
  if (inFlightSig == null || sig !== inFlightSig) return null;
  const elapsed = sinceSentMs == null ? Infinity : sinceSentMs;
  const grace = graceMs == null ? PAGE_DOWN_GRACE_MS : graceMs;
  if (!recovery || elapsed < grace) return { action: 'wait', retries };
  if (retries < PAGE_DOWN_MAX_RETRIES) return { action: 'retry', retries: retries + 1 };
  return { action: 'giveup', retries };
}

// 反向讀取：wrap 缺口每個 tail 起點最多重新對準幾次（見 nextReverseReadDecision）。
export const REVERSE_RESEEK_MAX = 3;

// debugRecorder `easyReading.reverse` 的送鍵事件名稱。
const REVERSE_KEY_NAMES = {
  '\x1b[4~': 'sendEnd',
  '\x1b[5~': 'sendPageUp',
  '\x1b[6~': 'sendPageDown'
};

// 反向讀取（End）的純決策。docs/easy-reading.md「反向讀取」；協定依據 pmore.c：
//   End ＝ pmore_cmd_end → mf_goBottom，線上只有一幀，落地**可能 <100%**
//        （PMORE_ACCURATE_WRAPEND，P11）⇒ tail 先往下補到 100%（PageDown，P1）。
//   PgUp ＝ pmore_cmd_pgup → mf_backward(t_lines-2)，以檔案行計 ⇒ 新頁 E' == S（重疊
//        一行）。PTT 的 build 沒有 PMORE_AUTONEXT_ON_PAGEFLIP（只在 M3_USE_PMORE 區塊
//        定義），第 1 行按 PgUp **零回應** ⇒ 交易永遠等不到 ack，絕不能在 S==1 送。
//        wrap 模式（bpref 預設）下 dispedlines 不含續列 ⇒ 可能 E' < S_t（缺口）⇒
//        用 goto-line（`:N`，同 _healAtLine）重新對準，每個 S_t 最多 REVERSE_RESEEK_MAX 次。
//
// 交易模型與 forward 相同（單一 in-flight、ack＝簽章改變、stamp-after-send），所以先過
// inFlightGate。`accumulated`＝這個畫面已經進過 accumulatePageLines（它的簽章等於
// view._lastAccumulatedSig）：決策一律建立在「累積狀態已反映這個畫面」之上。
//
// 輸入的 tail 事實來自 term_view._reverse；`result`＝它結束的方式（view._reverse 已清）：
//   'stitched' 接合完成 ⇒ 若指標不在文末就送 End 停回去（seekBack／functionMode resume／
//              pagePercent===100 都假設指標在文末），然後 done
//   'joined' / 'dropped' ⇒ cancel（回 forward：前者照常往下讀，後者什麼都不剩）
//
// 回傳 action：none | wait | retry | giveup | cancel | done | abort |
//   send（keys 帶在 keys 欄位：End／PgUp／PgDn）| goto（line；reseek 旗標表示消耗重新
//   對準額度）
export function nextReverseReadDecision({
  enabled, functionMode, complete, isStatusRow, sig, accumulated,
  statusStart, statusEnd, pagePercent, pageRows,
  phase, result, headEndLine, tailStartLine, tailEndLine, tailComplete,
  inFlightSig, retries, recovery, sinceSentMs, graceMs, reseeks
}) {
  const keep = { action: 'none', inFlightSig, retries };
  if (!enabled || functionMode || !complete || !isStatusRow || sig == null)
    return keep;
  const gate = inFlightGate({ sig, inFlightSig, retries, recovery, sinceSentMs, graceMs });
  if (gate) return { action: gate.action, inFlightSig, retries: gate.retries };
  if (!accumulated) return keep;
  const free = { inFlightSig: null, retries: 0 };
  if (phase === 'requested') {
    // 在途的 PageDown 已回來、也接進 head 了。剛好讀完 ⇒ 沒有反向的必要。
    if (pagePercent >= 100) return { action: 'cancel', ...free };
    return { action: 'send', keys: '\x1b[4~', begin: true, inFlightSig: sig, retries: 0 };
  }
  if (result === 'stitched') {
    if (pagePercent >= 100) return { action: 'done', ...free };
    return { action: 'send', keys: '\x1b[4~', inFlightSig: sig, retries: 0 };
  }
  if (result) return { action: 'cancel', ...free };
  // End 已回應卻什麼都沒建立（落地頁不在 head 之後）：不該發生，放棄反向。
  if (tailStartLine == null) return { action: 'abort', ...free };
  const send = (keys) => ({ action: 'send', keys, inFlightSig: sig, retries: 0 });
  const goto = (line, reseek) =>
    line === statusStart || line < 1
      ? { action: 'abort', ...free }   // 落地簽章不會變 ⇒ 等不到 ack
      : { action: 'goto', line, reseek: !!reseek, inFlightSig: sig, retries: 0 };
  if (!tailComplete) {
    // 往下補 tail（End 落地 <100%）。指標在 tail 尾端 ⇒ PageDown；否則拉回尾端。
    if (statusEnd === tailEndLine) return send('\x1b[6~');
    return goto(tailEndLine, false);
  }
  // 往上讀。指標就停在 tail 的第一頁 ⇒ PgUp（S==1 絕不送：接合條件是 S_t ≤ H_E，而
  // head 一定含第 1 行，走到這裡還是 1 代表狀態壞了）。
  if (statusStart === tailStartLine)
    return statusStart > 1 ? send('\x1b[5~') : { action: 'abort', ...free };
  // wrap 缺口：落地頁在 tail 之上、卻沒碰到 S_t（E' < S_t，缺了中間幾行）。把落地點往
  // 下挪「差了幾行」，最多挪到 S_t-1（該行一開頭就顯示 ⇒ 下一行 S_t 一定在畫面內，
  // 除非一行 wrap 超過一整頁）。
  if (statusStart < tailStartLine && statusEnd < tailStartLine) {
    if (reseeks >= REVERSE_RESEEK_MAX) return { action: 'abort', ...free };
    const line = Math.min(tailStartLine - 1, statusStart + (tailStartLine - statusEnd));
    return line > statusStart ? goto(line, true) : { action: 'abort', ...free };
  }
  // 指標在別處（剛補完 tail 停在文末、functionMode 裡被移動過…）⇒ 直接跳到「tail 上面
  // 那一頁」的起點，落地頁的結尾正好是 S_t（與 PgUp 同形，重疊一行）。
  return goto(Math.max(1, tailStartLine - pageRows), false);
}

// Pure decision for leaving functionMode, evaluated on each settle (screenSettled)
// while functionMode is on. Side-effect free so it can be regression-tested.
//   'resume' — back to a clean article reading page (status row at the bottom with the
//              cursor parked on it): turn functionMode off and resume the accumulated
//              long page (same article).
//   'leave'  — the screen settled into a board LIST (2) or MENU (1): the user navigated
//              out of the post; drop easy-reading per-post state and let the normal
//              settle re-enable pick up the next article.
//   'stay'   — anything else (the prompt/menu is still up, or an editor/pass screen
//              5/6/0, or a transient): keep mirroring native.
export function functionModeExitDecision({ pageState, isStatusRow, curY, lastRowNum, isLiveRow }) {
  if (pageState === PAGE_STATE.READING && isStatusRow && curY === lastRowNum) return 'resume';
  // 官方推文實況（按 v 進來、或留言完 scr_restore 回來）：狀態列是實況的 ⇒ 回好讀，由
  // term_view._accumulateLive 把推文接在累積頁後面（認不出時它自己退回原生鏡像）。
  if (pageState === PAGE_STATE.READING && isLiveRow && curY === lastRowNum) return 'resume';
  if (pageState === PAGE_STATE.MENU || pageState === PAGE_STATE.LIST) return 'leave';
  return 'stay';
}

// 「關設定頁」要對好讀做哪些事——App.switchToEasyReadingMode 的純決策（unit 守護：
// tests/unit/switch_mode_plan.test.js）。
//
// PrefModal 的 X／點空白／Esc 全部匯流到 onPrefSaveImpl → switchToEasyReadingMode(
// view.useEasyReadingMode)。它原本無條件重置（leaveCurrentPost + 清 pageLines），但
// 使用者可能正停在 PTT 的 prompt 上（X 推文、r 回應、y 收暫存檔…），此時好讀在
// functionMode 鏡像原生畫面。重置會清掉 _functionMode ⇒ ^L 回來的整頁重繪落進好讀
// 文章分支 ⇒ 但游標停在輸入欄（不是 (rows-1, cols-1)）⇒ accumulatePageLines 的 P6
// gate 判 complete=false ⇒ decideAccumulateBranch 回 'skip' ⇒ pageLines 維持 []
// ⇒ 渲染 0 列 ⇒ **整頁全黑**，且之後每一幀游標都在 prompt 上，永遠回不來（實測 100%
// 複現，只能離開文章再進）。所以鏡像原生時只重繪，什麼狀態都不准動。
//
//   leavePost        — easyReading.leaveCurrentPost()（含清 _functionMode）
//   restoreNativeView— 還原 overlay 列／底部 padding（好讀關掉時）
//   clearPageLines   — 丟掉累積長頁
//   cursorNudge      — 送 \x1b[D\x1b[C（原本用來把文章畫面推一下）；在 prompt 上那是
//                      vgets 的左右移游標（實測回 BEL），一個 byte 都不該多送。
// ^L 一律送：pttbbs 的 system_key_hook 把 Ctrl('L') 攔成 redrawwin()+refresh() 並回
// KEY_INCOMPLETE（mbbsd/io.c），prompt 底下也只是重繪，不會被當成輸入內容。
export function switchModePlan({ doSwitch, functionMode, pageState }) {
  if (doSwitch && functionMode)
    return { leavePost: false, restoreNativeView: false, clearPageLines: false, cursorNudge: false };
  return {
    leavePost: true,
    restoreNativeView: !doSwitch,
    clearPageLines: true,
    cursorNudge: !!doSwitch && pageState === PAGE_STATE.READING
  };
}

export function EasyReading(core, view, termBuf) {
  this._core = core;
  this._view = view;
  this._termBuf = termBuf;

  this._turnPageLines = 22;

  this.easyReadingReachedPageEnd = false;
  this.sendCommandAfterUpdate = '';
  this.ignoreOneUpdate = false;
  // Auto-paging transaction state (see nextPageDownDecision). _inFlightSig = the page
  // signature ("第 a~b 行" range) we issued the outstanding PageDown FROM, or null when
  // idle; the response is acked by the signature CHANGING. BOTH the fast path
  // (_onViewUpdated) and the settle recovery (_onScreenSettled) go through it, so a
  // duplicate PageDown — which pttbbs' typeahead skip turns into a permanently lost
  // page (P4) — is impossible. Reset per article (enterEasyReading / leaveCurrentPost).
  this._inFlightSig = null;
  this._pageDownRetries = 0;
  // The exact bytes of the outstanding request, and when they went out. The watchdog
  // re-sends _inFlightKeys (never the caller's keys — the transaction may be a gap
  // heal, not a PageDown), and sinceSentMs is the ONLY evidence that a key was lost;
  // see nextPageDownDecision.
  this._inFlightKeys = null;
  this._inFlightSentAt = null;
  // 上面那筆交易是在哪一篇開始的（view._articleInstanceId）。見 _pagingIsForCurrentArticle。
  this._pagingArticleId = null;
  // Send-anchored recovery timer. term_buf's settle timer is re-armed only by SERVER
  // activity (term_buf.notify → _armSettleTimer), so a key that PTT never answered
  // produces no further settle at all — grace-gating the settle path without this
  // would turn a false retry into a permanent stall.
  this._watchdogTimer = null;
  this._watchdogSig = null;
  // 被 _wireBusy 延後的那一次自動翻頁請求（bytes），等 onWireIdle 補送。這不是
  // 「已送出」的 in-flight，所以刻意跟 _inFlightKeys 分開放。per-article：
  // _resetPagingState 會清掉它。
  this._deferredPageDownKeys = null;
  // Gap self-heal budget, per article (see _healGap): a few cheap precise seeks, then
  // one expensive re-read from the top, then give up — bounded so a pathological
  // article can never loop.
  this._healGotoCount = 0;
  this._healHomeUsed = false;
  // 反向讀取（End）的交易狀態；null＝沒有在反向。per-article（_resetPagingState 清）。
  //   phase       'requested'（按了 End，等在途的 PageDown 回來）| 'running'（End 已送）
  //   reseeks / reseekFor  wrap 缺口重新對準的額度，對「哪一個 tail 起點」計
  //   followBottom  tail 還沒補完之前，每次重畫都貼齊底部（讀者要看的是文末）
  // 累積事實（head/tail 行號、接合點）在 term_view._reverse。
  this._reverse = null;
  // functionMode: while the user is interacting with a native PTT prompt/menu/editor
  // triggered from inside the article (r 回應、X/% 推文、y 收暫存檔…), we stop the
  // easy-reading accumulation/overlay illusion and mirror the native 24-row screen
  // LIVE so whatever PTT draws appears exactly as native. Entered key-driven
  // (_onKeyDownProcessUI default → _enterFunctionMode), exited by content judgement on
  // settle (_evalFunctionModeExit). buf.pageLines is preserved throughout so the
  // accumulated long page resumes without re-paging. See docs/easy-reading.md.
  this._functionMode = false;
  // functionMode 期間看過 pmore 的「設定」畫面（`\` 快速設定／`o` 完整設定）。
  // 離開 functionMode 時據此改走「整篇重讀」而不是續接累積 —— 理由見
  // _evalFunctionModeExit 的 pmore 段。清除點：'leave' 分支、_resetPagingState、
  // leaveCurrentPost、exitEasyReading（少一個就會讓之後每個 prompt 退出時誤觸重讀）。
  this._pmorePrefSeen = false;
  // 目前的 pmore 色彩顯示模式（bpref.rawmode，0/1/2；null＝這條連線還沒看過設定頁）。
  // 「開燈」的按鈕標籤靠它（見 render/screen.js#_lightsActive）。真相源是**設定頁上
  // 選中的那一項**，加上我們自己程式化切換時記下的目標值 —— 使用者按 1/2/3 直選時
  // pmore 不重畫選項列，那一種情形下這個值會落後一步（只影響標籤，無其他後果）。
  // bpref 是 pmore 的 process 層全域、沒有 load/save ⇒ 跨文章持續到登出，所以它
  // **不是** per-article 狀態，不進 _resetPagingState。
  this._rawMode = null;
  this._savedScrollTop = null;
  // One-shot reading-position restore for an AID back run (requestScrollRestore).
  // Deliberately NOT _savedScrollTop: that one is the functionMode round trip and
  // is cleared by every enter/leave, so it cannot survive across articles.
  this._pendingScrollRestore = null;
  // 落地後守位（_startScrollRestoreHold）：{ lineIndex, ro, raf, timer, onInput } 或 null。
  this._scrollRestoreHold = null;
  // One-shot retry for the external-landing enable (ensureEnabledOnArticle): the
  // navigation's onDone fires before the screen is necessarily complete, so it may
  // ask to be re-evaluated on the NEXT settle — once, then dropped.
  this._pendingEnableOnArticle = false;
  // 上一次 screenSettled 的畫面是不是「跳號落點列表」（底列空 ⇒ pageState 0）。
  // 同一次 settle 裡 pageStateSettled 先於 screenSettled ⇒ _onPageStateSettled 讀到
  // 的永遠是**前一張**靜止畫面的判定。見 settledFromListOrMenu。
  this._lastSettleParkedList = false;
  // Article identity (作者/標題/時間 rows) — see nextEasyReadingReentry. _articleKey is
  // re-read on every confirmed first-page frame while easy reading is on (_applyRowState,
  // which is the only capture point that covers all the ways a post becomes current);
  // _nativeArticleKey is the one we left behind on a switch-to-native, and is what tells
  // "another post" apart from "the same post, scrolled back to the top by a native Home".
  // null on either side means "unknown" and blocks the re-entry route (fail-safe).
  this._articleKey = null;
  this._nativeArticleKey = null;

  function bindProperty(target, name, obj, prop) {
    if (!prop) prop = name;
    Object.defineProperty(obj, prop, {
      get: function() { return target[name]; },
      set: function(val) { target[name] = val; }
    });
  }
  bindProperty(this._view, 'useEasyReadingMode', this, '_enabled');
  bindProperty(this._termBuf, 'startedEasyReading', this);
  // Exposed on term_buf so term_view.redraw / onKeyDown can read it (mirrors
  // startedEasyReading above). Setting this._functionMode writes buf.easyReadingFunctionMode.
  bindProperty(this._termBuf, 'easyReadingFunctionMode', this, '_functionMode');

  // 四條監聽者是同一個功能：任何一條連續 2 次丟例外 ⇒ 一起停用、退回原生，直到重新連線
  // （docs/feature-isolation.md；停用中 pausedByError 擋住每一條再開啟的路）。
  const isolation = (owner) => ({
    owner: owner, failures: 2, group: this,
    feature: 'enableEasyReading', disable: () => this._stopAfterError()
  });
  this._changeListener = this._onChanged.bind(this);
  this._termBuf.addEventListener('change', this._changeListener, isolation());
  this._termBuf.addEventListener('viewUpdate', this._onViewUpdated.bind(this), isolation());
  // Auto re-enable is driven by the debounced pageState (see nextEasyReadingState),
  // fired once per settle edge — not by every per-frame 'change'.
  this._termBuf.addEventListener('pageStateSettled', this._onPageStateSettled.bind(this), isolation());
  // Settle-driven page-down recovery: 'screenSettled' fires every quiet window (even
  // while pageState stays 3), catching the case where the per-frame loop stalled
  // because the cursor parked on the status row in a content-less (changed=false)
  // frame _onChanged never sees. See _onScreenSettled and docs/easy-reading.md.
  this._termBuf.addEventListener('screenSettled', this._onScreenSettled.bind(this), isolation('easyReading'));
};

// 這條連線因為出錯停用中（event.js 的故障隔離）。
function pausedByError(er) {
  const buf = er._termBuf;
  return !!(buf.isListenerDisabled && buf.isListenerDisabled(er._changeListener));
}

// 記下現在的翻頁交易是在哪一篇開始的。見 _pagingIsForCurrentArticle。
function markPagingArticle(er) {
  er._pagingArticleId = er._view ? er._view._articleInstanceId : null;
}

// 畫面畫不出來（render_fallback.js）⇒ 立刻停用，不等連續次數。
EasyReading.prototype.pauseAfterError = function(err) {
  if (!pausedByError(this)) this._termBuf.reportListenerError('render', this._changeListener, err, true);
};

// 素色畫面期間不接手：同 list_engine_shared.js 的那一對。
EasyReading.prototype.pauseForPlain = function() {
  if (pausedByError(this)) return false;
  this._termBuf.pauseListener(this._changeListener);
  return true;
};

EasyReading.prototype.resumeFromPlain = function() {
  this._termBuf.resumeListener(this._changeListener);
};

// 跟使用者在設定裡關掉同一條出口。沒開著就沒有東西要收（也不必請 PTT 重畫）。
EasyReading.prototype._stopAfterError = function() {
  this._pendingEnableOnArticle = false;
  if (this._enabled) this.exitEasyReading();
};

// 只在 pageState 0 時才讀畫面：其餘狀態這個判定不會被用到（settledFromListOrMenu
// 只對 0 問它），也省掉文章好讀每次 settle 的整頁 getRowText。
EasyReading.prototype._isJumpParkedListNow = function() {
  const buf = this._termBuf;
  if (buf.pageState !== PAGE_STATE.NORMAL || !buf.getRowText || !buf.isUnicolor) return false;
  const rowTexts = [];
  for (let r = 0; r < buf.rows; ++r) rowTexts.push(buf.getRowText(r, 0, buf.cols));
  return isJumpParkedListScreen({
    rowTexts,
    curX: buf.cur_x,
    curY: buf.cur_y,
    rows: buf.rows,
    row0Reversed: buf.isUnicolor(0, 0, TITLE_ROW_UNICOLOR_COLS),
    row2Reversed: buf.isUnicolor(2, 0, buf.cols - 10)
  });
};

// 正在看名片（人還在這一篇，只是畫面暫時換成使用者名單、名片）。
function awayFromArticle(er) {
  const card = er._core && er._core.userCard;
  return !!(card && card.active);
}

// Fired once per term_buf settle edge. Auto-enable easy reading when we have just
// settled from a board list (2) into an article (3) with the pref on.
EasyReading.prototype._onPageStateSettled = function() {
  // 看名片途中的使用者名單不是離開文章（見 _evalFunctionModeExit）：來回都不算文章邊界。
  if (awayFromArticle(this)) return;
  // ARTICLE BOUNDARY — the only structural place the per-article paging transaction is
  // guaranteed to be reset. Do NOT rely on the key handlers for this: ← leaves an
  // article through stopEasyReading() (never leaveCurrentPost), and while easy reading
  // is already on, opening the next article does NOT go through enterEasyReading()
  // either (nextEasyReadingState requires !enabled). So the previous article's state
  // used to follow the user into the next one, wedging it permanently — see
  // _resetPagingState.
  //
  // Edge-scoped on purpose (3 <-> list/menu only). A mid-article dip (footer caught
  // half-repainted → pageState 0/5 for one settle) must NOT reset: dropping
  // _inFlightSig there would let the SAME page be paged down twice, which is exactly
  // the typeahead-skip page loss (P4) the transaction exists to prevent.
  //
  // 好讀已經開著時，這條邊界常常**晚於**這一篇的第一個 PageDown（第一頁一到就送，靜止要再等
  // 50ms）：那時的交易已經是這一篇的，清掉就會疊送第二個 PageDown，按下的 End 也會被忘掉。
  const settled = this._termBuf.settledPageState;
  const prevSettled = this._termBuf.prevSettledPageState;
  const prevParkedList = this._lastSettleParkedList;
  const enteringArticle = settled === 3 && settledFromListOrMenu(prevSettled, prevParkedList);
  const leavingArticle = prevSettled === 3 && (settled === 1 || settled === 2);
  if (enteringArticle && this._pagingIsForCurrentArticle())
    this._dropPreviousArticleState();
  else if (enteringArticle || leavingArticle)
    this._resetPagingState();

  const values = readEffectivePrefs();
  const shouldEnable = nextEasyReadingState({
    settledPageState: this._termBuf.settledPageState,
    prevSettledPageState: this._termBuf.prevSettledPageState,
    prevSettledParkedList: prevParkedList,
    enabled: this._enabled,
    enablePref: values.enableEasyReading,
    supported: this._core.connectedUrl.easyReadingSupported,
    navActive: this._navActive()
  });
  if (shouldEnable) {
    this.enterEasyReading();
  }
};

// 目前的翻頁交易（在途的鍵、反向讀取）是不是在現在這一篇開始的。view._articleInstanceId 每次
// 從第一頁重建就 +1；_accEndRow 在靜止於文章以外的畫面時清空 ⇒ 第一頁還沒累積就不算。
EasyReading.prototype._pagingIsForCurrentArticle = function() {
  const view = this._view;
  return !!view && this._pagingArticleId != null && view._accEndRow != null &&
    this._pagingArticleId === view._articleInstanceId;
};

// 這一篇的交易已經開始 ⇒ 只清上一篇可能留下、不屬於交易的部分（整篇讀完都沒靜止過時，離開那一
// 條邊界不會發生）。其餘見 _resetPagingState。
EasyReading.prototype._dropPreviousArticleState = function() {
  this._healGotoCount = 0;
  this._healHomeUsed = false;
  this._pmorePrefSeen = false;
  if (!this._reverse && this._bottomStick) this._bottomStick.release();
};

// AID 跳文／deep link 正在驅動畫面嗎？導航途中的畫面不屬於使用者的閱讀動線，
// 兩條自動開好讀的路線都要避開它（見 nextEasyReadingState 的 navActive 註解）。
//
// 跳過進板畫面（board_note_skip）同理：arm／代按期間出現的 pmore 是進板公告，
// 好讀若在 2→3 edge 上把它當文章開，會送 PageDown 跟我們搶那一鍵。
EasyReading.prototype._navActive = function() {
  const nav = this._core.aidNavigation;
  const skip = this._core.boardNoteSkip;
  return !!((nav && nav.active) || (skip && skip.active));
};

EasyReading.prototype._onChanged = function(e) {
  if (TRACE)
    console.log("page state: " + this._termBuf.prevPageState + "->" + this._termBuf.pageState);
  const values = readEffectivePrefs()
  // Auto-enable is handled on the settle edge (_onPageStateSettled, see
  // nextEasyReadingState). Here we only react to the pref being turned off
  // mid-post: flipping _enabled alone would switch back to the React renderScreen
  // path while #mainContainer still holds the DOM that easy reading mutated
  // directly, so React keeps updating detached Row nodes and the view freezes.
  // Run the full exit recipe instead.
  if (!values.enableEasyReading && this._enabled) {
    this.exitEasyReading();
  }

  if (!this._enabled)
    return;

  // functionMode mirrors the native screen LIVE (term_view.redraw handles rendering);
  // the auto-paging row-state machine must NOT run here (no page-downs while a prompt
  // is up). Exit is decided on settle by _evalFunctionModeExit.
  if (this._functionMode)
    return;

  this._applyRowState(this._computeRowState());
};

// Run the pure per-frame row-state machine against the CURRENT term_buf state.
// Reads the live cursor / last-row parse, returns the rowState the caller applies.
// Shared by _onChanged (fast path, per redraw frame) and _onScreenSettled (recovery,
// per quiet window) so both drive the exact same decision.
EasyReading.prototype._computeRowState = function() {
  const lastColNum = this._termBuf.cols - 1;
  const lastRowNum = this._termBuf.rows - 1;
  const lastRowText = this._termBuf.getRowText(lastRowNum, 0, this._termBuf.cols);
  const lastRowFirstCh = this._termBuf.lines[lastRowNum][0];
  const status = this._currentPageStatus();
  const rowState = nextEasyReadingRowState({
    // P3: progress==100 ⟺ mf_viewedAll(). Authoritative "already at the bottom" signal;
    // the footer colour below stays only as a fallback (see nextEasyReadingRowState).
    pagePercent: status ? status.pagePercent : null,
    pageState: this._termBuf.pageState,
    startedEasyReading: this.startedEasyReading,
    reachedPageEnd: this.easyReadingReachedPageEnd,
    sendCommandAfterUpdate: this.sendCommandAfterUpdate,
    ignoreOneUpdate: this.ignoreOneUpdate,
    curX: this._termBuf.cur_x,
    curY: this._termBuf.cur_y,
    lastRowNum,
    lastColNum,
    isStatusRow: !!status,
    isLiveRow: !status && isLiveStatusRow(lastRowText),
    lastRowFirstChFg: lastRowFirstCh.getFg(),
    lastRowFirstChBg: lastRowFirstCh.getBg()
  });
  // Carried alongside the pure result (not an input to it): _applyRowState needs to know
  // whether this frame is a post's FIRST page to refresh the article identity, and the
  // status row is already parsed here — no second parse. See _applyRowState.
  rowState.statusStart = status ? status.rowIndexStart : null;
  return rowState;
};

// Apply a computed rowState back onto term_buf / this. Idempotent on a stable frame.
EasyReading.prototype._applyRowState = function(rowState) {
  this.startedEasyReading = rowState.startedEasyReading;
  this.easyReadingReachedPageEnd = rowState.reachedPageEnd;
  this.sendCommandAfterUpdate = rowState.sendCommandAfterUpdate;
  // 反向讀取中：畫面的百分比描述的是 PTT 指標（在 tail 某處），不是累積頁完不完整
  // ——End 落地就是 100%，但中段還沒讀。forward 的「排一個 PageDown」也不適用，翻頁
  // 由 _maybeSendReverse 決定。接合完成（done）後這條不再成立，回到照實計算。
  if (this._reverse) {
    this.easyReadingReachedPageEnd = false;
    if (this.sendCommandAfterUpdate !== 'skipOne') this.sendCommandAfterUpdate = '';
  }
  if (rowState.consumeIgnoreOneUpdate)
    this.ignoreOneUpdate = false;
  if (rowState.pageStateOverride !== null)
    this._termBuf.pageState = rowState.pageStateOverride;
  // ARTICLE IDENTITY — the 作者/標題/時間 header is only on screen on a post's FIRST
  // page, so re-read it on every confirmed first-page frame. This is the ONLY point
  // that covers all three ways a post becomes "the current post":
  //   - settle edge list/menu → article (enterEasyReading, then its replayed notify);
  //   - `[` `]` `a` `b` `f` `=` jumps, which do NOT go through enterEasyReading at all
  //     (nextEasyReadingState requires !enabled — see _onPageStateSettled);
  //   - the Home landing frame after reenterFromTop (the F8 toggle enters easy reading
  //     while still MID-post, where rows 0..2 are body text, not the header).
  // Capturing once inside enterEasyReading stored the previous post's key on the second
  // path and body text on the third; nextEasyReadingReentry's identity check was then
  // vacuous and a plain native Home re-enabled easy reading. Callers are gated on
  // _enabled && !_functionMode (_onChanged), so prompt/menu frames never capture.
  if (rowState.statusStart === 1) {
    const key = this._readArticleKey();
    if (key) this._articleKey = key;
  }
};

// Identity of the article page currently shown, taken from the status row's
// "目前顯示: 第 a~b 行" range (unique per page; advances on every page-down). Returns
// null off a status row. Used to dedup the per-frame send against the settle recovery.
EasyReading.prototype._currentPageSignature = function() {
  const s = this._currentPageStatus();
  return statusSignature(s);
};

// parseStatusRow of the CURRENT bottom row (null off an article page).
EasyReading.prototype._currentPageStatus = function() {
  const lastRowText = this._termBuf.getRowText(this._termBuf.rows - 1, 0, this._termBuf.cols);
  const status = parseStatusRow(lastRowText);
  if (!statusRowFits(status, this._termBuf.rows)) return null;
  // 讀完之後視窗變矮：PTT 的指標到不了最後幾行，百分比不會再是 100（見 planTermResize）。
  if (status && this._completeLine && status.rowIndexEnd <= this._completeLine)
    status.pagePercent = 100;
  return status;
};

// Identity of the post currently on screen, from its header rows (作者 / 標題 / 時間).
// Only meaningful on a post's FIRST page — every caller checks statusStart === 1 first.
// Read through getRowText so both capture sites (enter, and the re-entry check) build
// the string exactly the same way.
EasyReading.prototype._readArticleKey = function() {
  const cols = this._termBuf.cols;
  const parts = [];
  for (let r = 0; r < 3; ++r)
    parts.push((this._termBuf.getRowText(r, 0, cols) || '').replace(/\s+$/, ''));
  const key = parts.join('|');
  return key.replace(/\|/g, '') === '' ? null : key;
};

// One clean auto-paging transaction per ARTICLE. Every field here is per-post state
// that MUST NOT survive into the next article:
//   _inFlightSig        — the page signature is NOT unique across articles: every
//                         article's first page is "1~22". A leftover "1~22" makes the
//                         next article's first page look like "the response we are
//                         still waiting for" ⇒ 'wait' forever on the fast path,
//                         'giveup' forever on the settle path ⇒ stuck on page 1.
//   _pageDownRetries    — a spent retry budget would carry the giveup into the next
//                         article as well.
//   easyReadingReachedPageEnd — set once an article is read to the bottom
//                         (pagePercent 100); it used to veto the whole settle recovery
//                         for the NEXT article, which is the "很容易卡在第一頁" report.
//   _healGotoCount / _healHomeUsed — each article gets its own gap self-heal budget.
// Callers: the settle article boundary (_onPageStateSettled), leaveCurrentPost (the
// article→article jumps that never pass a list: [ ] a b f = + -), enterEasyReading /
// exitEasyReading, and _healFromTop.
EasyReading.prototype._resetPagingState = function() {
  this.sendCommandAfterUpdate = '';
  this.easyReadingReachedPageEnd = false;
  this._inFlightSig = null;
  this._pageDownRetries = 0;
  this._inFlightKeys = null;
  this._inFlightSentAt = null;
  this._pagingArticleId = null;
  this._completeLine = null;
  // 待補送的鍵是「這一篇」的：跨文章帶過去就是在新文章上憑空多送一次 PageDown
  // （P4 重複送鍵）。與 _pendingScrollRestore / _pendingEnableOnArticle 同規。
  this._deferredPageDownKeys = null;
  this._clearWatchdog();
  this._healGotoCount = 0;
  this._healHomeUsed = false;
  this._termBuf.easyReadingHealInFlight = false;
  // seekBack 落地（term_view.accumulatePageLines 升的）是「這一篇」的，同規。
  this._termBuf.easyReadingSeekBack = null;
  // ignoreOneUpdate is per-post too, and leaving it set is not "one skipped frame":
  // the frame it halts is usually enterEasyReading()'s own replayed notify(), which is
  // a LOCAL repaint (no _touchRows ⇒ term_buf._serverActivity stays false ⇒ the settle
  // timer is NOT re-armed) ⇒ no 'screenSettled' either ⇒ not a single PageDown goes out
  // for the whole article. That is the "F8 之後下一篇卡在第一頁" report. Callers that
  // genuinely want the one-shot (leaveCurrentPost) re-arm it AFTER this runs.
  this.ignoreOneUpdate = false;
  // 「剛看過 pmore 設定頁」是 per-post 的一次性旗標。留著它，之後**每一個** prompt
  // （推文、回應、搜尋…）退出 functionMode 時都會誤觸整篇重讀。
  this._pmorePrefSeen = false;
  // 反向讀取是 per-post 的：交易狀態（上面已清）與 view 端的 head/tail 事實一起丟。
  this._reverse = null;
  if (this._view && typeof this._view.clearReverse === 'function')
    this._view.clearReverse('dropped');
  // 「按了 End、黏在文末」也是這一篇的。
  if (this._bottomStick) this._bottomStick.release();
};

// Arm the recovery timer for the outstanding request. _watchdogSig is the identity
// guard: if the answer arrives inside the grace the transaction has already moved on to
// another page, and a timer that fired anyway would send a second key on top of an
// in-flight repaint — exactly the P4 duplicate this whole transaction exists to prevent.
EasyReading.prototype._armWatchdog = function() {
  this._clearWatchdog();
  this._watchdogSig = this._inFlightSig;
  this._watchdogTimer = setTimeout(() => {
    this._watchdogTimer = null;
    if (this._inFlightSig == null || this._inFlightSig !== this._watchdogSig)
      return;  // answered (or reset) in the meantime — nothing to recover
    // Server bytes are in the buffer but not processed yet (the 30ms notify is still
    // queued, or a BSU frame is open): the answer is arriving, the key was not lost.
    // With a busy main thread the expired timers run in expiry order, so this one can
    // fire between the last onData and the notify that would mark the transaction
    // answered — a recovery key then lands in the middle of the response (P4). Re-arm
    // instead; if the screen is still unanswered after that, the next expiry recovers.
    const buf = this._termBuf;
    if (buf && (buf.timerUpdate || buf.inSyncUpdate)) {
      this._core.debugRecorder?.log('easyReading.watchdog', {
        action: 'rearm', inFlightSig: this._inFlightSig,
        pendingNotify: !!buf.timerUpdate, inSyncUpdate: !!buf.inSyncUpdate
      });
      this._armWatchdog();
      return;
    }
    this._maybeSendPageDown(this._inFlightKeys, /* recovery */ true);
  }, PAGE_DOWN_GRACE_MS + 20);
};

EasyReading.prototype._clearWatchdog = function() {
  if (this._watchdogTimer != null) {
    clearTimeout(this._watchdogTimer);
    this._watchdogTimer = null;
  }
  this._watchdogSig = null;
};

// Single gate every auto page-down goes through — both the per-frame fast path
// (_onViewUpdated) and the settle recovery (_onScreenSettled). Gathers the facts,
// runs the pure nextPageDownDecision, writes the resulting transaction state back and
// sends at most one key. See nextPageDownDecision for the pmore invariants behind it.
EasyReading.prototype._maybeSendPageDown = function(keys, recovery) {
  // 線路上有別人的交易：這一次請求**延後**，不是丟棄。決策連跑都不跑，所以
  // _inFlightSig／_inFlightSentAt／_pageDownRetries 全部原封不動，也不上膛 watchdog
  // ——留下一筆「送出去了」的假紀錄正是 620ms 死時間與 giveup 的來源（見 onWireIdle）。
  if (this._wireBusy()) {
    this._deferredPageDownKeys = keys || this._inFlightKeys || '\x1b[6~';
    this._core.debugRecorder?.log('easyReading.pageDown', {
      action: 'blocked',
      recovery: !!recovery,
      navActive: !!this._core.aidNavigation?.active,
      inFlightKind: this._core.commandQueue?.inFlightKind || null
    });
    return 'blocked';
  }
  // 反向讀取（End）接管翻頁：同一個 choke point ⇒ 延後補送、stamp-after-send、
  // watchdog 重送 _inFlightKeys、onWireIdle 全部原樣沿用。
  if (this._reverse)
    return this._maybeSendReverse(recovery);
  const status = this._currentPageStatus();
  const sinceSentMs = this._inFlightSentAt == null
    ? null : Date.now() - this._inFlightSentAt;
  const d = nextPageDownDecision({
    enabled: this._enabled,
    functionMode: this._functionMode,
    // P6: the cursor is parked at (rows-1, cols-1) only at the end of a full response.
    complete: this._termBuf.cur_y === this._termBuf.rows - 1 &&
              this._termBuf.cur_x === this._termBuf.cols - 1,
    isStatusRow: !!status,
    pagePercent: status ? status.pagePercent : null,
    sig: statusSignature(status),
    inFlightSig: this._inFlightSig,
    retries: this._pageDownRetries,
    recovery: !!recovery,
    sinceSentMs: sinceSentMs,
    graceMs: PAGE_DOWN_GRACE_MS
  });
  if (d.action === 'none')
    return d.action;
  // Record the transaction's turning points. Without this, every way the auto-paging
  // can stall looks the same in a debug capture — "not a single send event after the
  // article opened" — and there is no way to tell a spent retry budget from a stale
  // reachedPageEnd. 'send'/'wait' are left out: one is visible as the send event
  // itself, the other fires on every frame.
  if (d.action !== 'send' && d.action !== 'wait') {
    this._core.debugRecorder?.log('easyReading.pageDown', {
      action: d.action,
      recovery: !!recovery,
      sig: statusSignature(status),
      // state BEFORE the decision is applied — that is what explains the action
      wasInFlightSig: this._inFlightSig,
      wasRetries: this._pageDownRetries,
      // The field that makes a recurrence self-diagnosing: a `retry` with a small
      // sinceSentMs is the false-retry bug, a large one is a genuinely lost key.
      sinceSentMs: sinceSentMs
    });
  }
  const sends = d.action === 'send' || d.action === 'retry';
  if (sends) {
    // A retry re-sends the ORIGINAL bytes, never the caller's: the outstanding request
    // may be a gap heal (':N\r'), and the watchdog has no idea what it is recovering.
    const bytes = d.action === 'retry' ? (this._inFlightKeys || keys) : keys;
    // ---- stamp-after-send（2026-09-20，防第 3 次復發）----
    // 交易狀態是 **commit**，不是樂觀寫入：`_send` 回 false ＝ bytes 從來沒上線，
    // 處置必須與本函式開頭的 `_wireBusy()` 早退**逐項相同**（存待補送、三件套一格
    // 都不動、不上膛 watchdog）。
    //
    // 為什麼非這樣不可：a3aaa6e 只把 `_wireBusy()` 搬到最前面，沒有防住「`_send`
    // 下游有別人吞掉」。78c276a 就在下游加了一道（`adoptUserBytes`），於是同一個
    // 620ms 死時間原封回來 —— 而且假紀錄還會燒掉 `PAGE_DOWN_MAX_RETRIES`=1 的唯一
    // 額度，再撞一次就 `giveup`（整篇停在第一頁）。
    //
    // 通則：**任何掛在送出下游的閘門，對機器狀態機而言都是「送出失敗」，呼叫端必須
    // 看回傳值。** 這樣下一次有人在線路出口加東西，最壞只是「等下一次 idle 補送」。
    //
    // ⚠️ `d.retries`／`d.inFlightSig` 的寫回必須在這之後：`retry` 分支的 `d.retries`
    // 已經 +1，送失敗時寫回去就是憑空消耗額度。
    if (!this._send(bytes)) {
      this._deferredPageDownKeys = bytes;
      this._core.debugRecorder?.log('easyReading.pageDown', {
        action: 'sendFailed',
        decided: d.action,
        recovery: !!recovery,
        sig: statusSignature(status),
        wasInFlightSig: this._inFlightSig,
        wasRetries: this._pageDownRetries
      });
      return 'blocked';
    }
    this._inFlightKeys = bytes;
    this._inFlightSentAt = Date.now();
    markPagingArticle(this);
  }
  // 單一 commit 點（刻意不複製成兩份：這三行漂移過一次就是整個交易機制失效）。
  this._inFlightSig = d.inFlightSig;
  this._pageDownRetries = d.retries;
  if (d.reachedPageEnd !== undefined)
    this.easyReadingReachedPageEnd = d.reachedPageEnd;
  if (sends) {
    this._armWatchdog(); // 讀 _inFlightSig ⇒ 必須在上面那行之後
  } else if (d.action === 'done' || d.action === 'giveup') {
    this._clearWatchdog();
    // Bounded escape for a seek PTT never answered: without this the heal gate would
    // stay up forever and the settle teardown could never run again.
    this._termBuf.easyReadingHealInFlight = false;
    // 文章正在開的那一刻變矮（holdTermResize 攔不到）⇒ 停在這裡是 PTT 到不了，不是掉了鍵。
    if (d.action === 'giveup' && Date.now() - (this._termResizeAt || 0) < TERM_RESIZE_WATCH_MS &&
        this._view.flashListHint)
      this._view.flashListHint(String(i18n('hint_easyReadingResizedTail') || ''), 5000);
  }
  return d.action;
};

// User-driven rescue for a stalled auto-paging transaction, wired to PageDown (key and
// mouse) when the accumulated page cannot scroll any further. Auto-paging is supposed
// to be invisible, but every failure mode of it looks identical to the user — the long
// page just stops growing and PgDn does nothing at all. Clearing the transaction and
// re-issuing is safe only once the outstanding key is past PAGE_DOWN_GRACE_MS (same
// argument as the watchdog retry). "Can't scroll" also happens right after the article
// opens (accumulated page shorter than the viewport), i.e. while the first auto
// PageDown is still on the wire — re-sending then puts two PageDowns in pttbbs' input
// buffer ⇒ P4 drops the middle page. Inside the grace the transaction is left alone
// and inFlightGate answers 'wait' (same rule as the reverse branch below).
// Does nothing once the status row says 100%
// (pmore answers a PageDown at the bottom with silence anyway, P3).
EasyReading.prototype._kickPageDown = function() {
  // 反向讀取中：PTT 的指標本來就在文章中段（pagePercent < 100 是常態），送 PageDown
  // 只會打亂 tail。而且反向時讀者**本來就停在底部**（tail 是文末），在底部按 PgDn
  // 是常態、不代表卡住 ⇒ 不可以像 forward 那樣無條件清交易重送（在途的 PgUp 還沒
  // 回來就再送一個 ＝ P4）。只在交易已經超過 grace（等同 giveup）時補一次額度，其餘
  // 交給 inFlightGate 判斷（未過 grace ⇒ wait）。
  if (this._reverse) {
    const since = this._inFlightSentAt == null ? null : Date.now() - this._inFlightSentAt;
    if (since == null || since >= PAGE_DOWN_GRACE_MS) {
      this._core.debugRecorder?.log('easyReading.reverse', {
        action: 'kick', inFlightSig: this._inFlightSig, retries: this._pageDownRetries,
        sinceSentMs: since
      });
      this._pageDownRetries = 0;
    }
    this._maybeSendPageDown(null, /* recovery */ true);
    return;
  }
  const status = this._currentPageStatus();
  if (!status || status.pagePercent >= 100)
    return;
  const since = this._inFlightSentAt == null ? null : Date.now() - this._inFlightSentAt;
  const fresh = this._inFlightSig != null && since != null && since < PAGE_DOWN_GRACE_MS;
  this._core.debugRecorder?.log('easyReading.pageDownKick', {
    sig: statusSignature(status),
    inFlightSig: this._inFlightSig,
    retries: this._pageDownRetries,
    sinceSentMs: since,
    held: fresh
  });
  // 在途的鍵還在 grace 內：交易不動（watchdog 照常上膛中），交給 inFlightGate。
  // 回應若已到（簽章已變），gate 回 null ⇒ 正常送下一頁。
  if (fresh) {
    this._maybeSendPageDown('\x1b[6~', /* recovery */ true);
    return;
  }
  this._inFlightSig = null;
  this._pageDownRetries = 0;
  this._inFlightSentAt = null;  // user-driven: the grace has nothing to measure against
  this._clearWatchdog();
  this._maybeSendPageDown('\x1b[6~', /* recovery */ true);
};

// ---- 反向讀取（End）----
// 讀取中按 End：保留已從頭累積的 head，跳到文末建立 tail，逐頁往上讀、插在 head 與
// tail 之間，碰到 head 就接合。已經讀完就只捲到底（呼叫端先捲，這裡判斷要不要反向）。
// 回傳是否真的啟動了反向讀取。
EasyReading.prototype._requestReverse = function() {
  // 按鍵可能落在「新一幀已寫進 TermBuf、30ms notify 計時器還沒跑」的空窗：此時 lead
  // byte 還沒標（updateCharAttr 只在 notify 裡跑），狀態列讀出來是沒解碼的 Big5 ⇒
  // parseStatusRow 失配 ⇒ End 被靜默吃掉。先把那一幀 flush 掉（等同計時器提早觸發，
  // 同 _forceRepaint 走 notify 的理由）；下面的守門要看 flush 之後的狀態（這一幀可能
  // 剛好讀到文末）。
  if (this._termBuf.changed && typeof this._termBuf.notify === 'function')
    this._termBuf.notify();
  if (!this._enabled || this._functionMode || !this.startedEasyReading) return false;
  if (this._reverse || this.easyReadingReachedPageEnd) return false;
  if (this._termBuf.easyReadingHealInFlight) return false;
  const view = this._view;
  if (!view || typeof view.beginReverse !== 'function' || view._accEndRow == null)
    return false;
  const status = this._currentPageStatus();
  if (!status || status.pagePercent >= 100) return false;
  this._reverse = { phase: 'requested', reseeks: 0, reseekFor: null, followBottom: true };
  markPagingArticle(this);
  // 已經掛著的 seekBack realign 就作廢：反向讀取自己會把指標帶到該去的地方。
  this._termBuf.easyReadingSeekBack = null;
  this._core.debugRecorder?.log('easyReading.reverse', {
    action: 'request',
    sig: statusSignature(status),
    headEndLine: view._accEndRow,
    inFlightSig: this._inFlightSig
  });
  if (this._view.flashListHint)
    this._view.flashListHint(String(i18n('hint_easyReadingReverse') || ''), 2500);
  // 從按鍵觸發 ⇒ 不是 recovery：若有 PageDown 在途，決策回 wait，等它的回應（或它
  // 自己的 watchdog）再推下一步 —— 同時只有一個鍵在線上（P4）。
  this._maybeSendPageDown(null, /* recovery */ false);
  return true;
};

// 反向讀取的單一出口（由 _maybeSendPageDown 轉進來，因此已經過 _wireBusy）。決策在純
// 函式 nextReverseReadDecision，這裡只收集事實、寫回交易狀態、送至多一個鍵。
EasyReading.prototype._maybeSendReverse = function(recovery) {
  const rv = this._reverse;
  const view = this._view;
  const vr = view ? view._reverse : null;
  const status = this._currentPageStatus();
  const sig = statusSignature(status);
  const sinceSentMs = this._inFlightSentAt == null
    ? null : Date.now() - this._inFlightSentAt;
  const tailStart = vr ? vr.tailStartLine : null;
  const d = nextReverseReadDecision({
    enabled: this._enabled,
    functionMode: this._functionMode,
    complete: this._termBuf.cur_y === this._termBuf.rows - 1 &&
              this._termBuf.cur_x === this._termBuf.cols - 1,
    isStatusRow: !!status,
    sig: sig,
    accumulated: !!view && sig != null && view._lastAccumulatedSig === sig,
    statusStart: status ? status.rowIndexStart : null,
    statusEnd: status ? status.rowIndexEnd : null,
    pagePercent: status ? status.pagePercent : null,
    pageRows: this._termBuf.rows - 2,   // MFNAV_PAGE = t_lines-2
    phase: rv.phase,
    result: rv.phase === 'running' && !vr ? (view._reverseResult || 'dropped') : null,
    headEndLine: vr ? vr.headEndLine : null,
    tailStartLine: tailStart,
    tailEndLine: vr ? vr.tailEndLine : null,
    tailComplete: vr ? vr.tailComplete : false,
    inFlightSig: this._inFlightSig,
    retries: this._pageDownRetries,
    recovery: !!recovery,
    sinceSentMs: sinceSentMs,
    graceMs: PAGE_DOWN_GRACE_MS,
    reseeks: rv.reseekFor === tailStart ? rv.reseeks : 0
  });
  if (d.action === 'none' || d.action === 'wait')
    return d.action;
  this._core.debugRecorder?.log('easyReading.reverse', {
    action: d.action === 'send' ? (REVERSE_KEY_NAMES[d.keys] || 'send') : d.action,
    recovery: !!recovery,
    sig: sig,
    line: d.line,
    headEndLine: vr ? vr.headEndLine : null,
    tailStartLine: tailStart,
    tailEndLine: vr ? vr.tailEndLine : null,
    result: vr ? null : (view && view._reverseResult),
    wasInFlightSig: this._inFlightSig,
    wasRetries: this._pageDownRetries,
    sinceSentMs: sinceSentMs
  });
  switch (d.action) {
    case 'retry': {
      const bytes = this._inFlightKeys;
      if (!bytes || !this._send(bytes)) {
        this._deferredPageDownKeys = bytes || '\x1b[6~';
        return 'blocked';
      }
      this._inFlightSentAt = Date.now();
      this._pageDownRetries = d.retries;
      this._armWatchdog();
      return d.action;
    }
    case 'giveup':
      this._pageDownRetries = d.retries;
      this._clearWatchdog();
      this._termBuf.easyReadingHealInFlight = false;
      return d.action;
    case 'cancel':
    case 'done':
      this._endReverse(d.action);
      return d.action;
    case 'abort':
      this._abortReverse();
      return d.action;
    case 'goto':
      // _seekLine 自帶 stamp-after-send 與 heal 閘門（「跳至此行:」提示幀可能讓
      // pageState 掉出 3，見那裡的註解）。送不出去 ⇒ 留一個待補送的觸發，等 idle。
      if (!this._seekLine(d.line)) {
        this._deferredPageDownKeys = '\x1b[6~';
        return 'blocked';
      }
      if (d.reseek) {
        rv.reseeks = (rv.reseekFor === tailStart ? rv.reseeks : 0) + 1;
        rv.reseekFor = tailStart;
      }
      return d.action;
    case 'send': {
      // stamp-after-send（同 _maybeSendPageDown）：送不出去就什麼都不寫。
      if (!this._send(d.keys)) {
        this._deferredPageDownKeys = d.keys;
        return 'blocked';
      }
      // End 真的上線了才凍結 head：回應不可能在這個同步區塊裡被解析，所以先送後凍結
      // 沒有競態，而且送失敗時 head 仍是可以往下長的一般累積頁。
      if (d.begin) {
        view.beginReverse();
        rv.phase = 'running';
      }
      this._inFlightSig = d.inFlightSig;
      this._inFlightKeys = d.keys;
      this._inFlightSentAt = Date.now();
      this._pageDownRetries = 0;
      this._armWatchdog();
      return d.action;
    }
  }
  return d.action;
};

// 反向讀取結束（'done'＝接合並停回文末；'cancel'＝不需要／被別的路徑收掉）。之後
// 回到 forward：若累積頁還沒到底（'joined'），forward 決策照常送 PageDown。
EasyReading.prototype._endReverse = function(action) {
  this._reverse = null;
  if (this._view && typeof this._view.clearReverse === 'function')
    this._view.clearReverse('dropped');
  this._inFlightSig = null;
  this._pageDownRetries = 0;
  this._clearWatchdog();
  this._termBuf.easyReadingHealInFlight = false;
  if (action === 'done') {
    this.easyReadingReachedPageEnd = true;
    return;
  }
  this._maybeSendPageDown('\x1b[6~', /* recovery */ false);
};

// 放棄反向讀取：丟掉 tail，把 PTT 的指標拉回 head 尾（goto，落地與 _healAtLine 同形
// ⇒ forward 的 continuation），之後照常往下讀。只在病態 wrap 或狀態壞掉時走到。
EasyReading.prototype._abortReverse = function() {
  const view = this._view;
  const headEnd = view && view._reverse ? view._reverse.headEndLine : null;
  this._reverse = null;
  if (view && typeof view.abortReverse === 'function') view.abortReverse();
  this._inFlightSig = null;
  this._pageDownRetries = 0;
  this._clearWatchdog();
  this._termBuf.easyReadingHealInFlight = false;
  // 刻意不 _forceRepaint：此刻畫面停在 tail 某處，以 H_E 為基準重跑 accumulate 會判成
  // forward 的 'gap' 而啟動缺頁自癒，與下面這個 goto 疊送。畫面由 goto 的落地幀重畫。
  if (headEnd != null && headEnd >= 1) this._seekLine(headEnd);
};

// tail 還沒補完之前（End 落地、往下補的那一兩頁），每次重畫都把長頁貼齊底部：讀者
// 按 End 要看的是文末。tail 補完就放手 —— 之後的插入都在接合點（視窗上方），交給
// 瀏覽器內建的 scroll anchoring 保持位置（docs/easy-reading.md「長頁的捲動位置」）。
EasyReading.prototype._followReverseBottom = function() {
  const rv = this._reverse;
  const vr = this._view ? this._view._reverse : null;
  if (!rv || !rv.followBottom || !vr || vr.tailStartLine == null) return;
  this._scrollBottom();
  if (vr.tailComplete) rv.followBottom = false;
};

// Gap self-heal (pmore invariant P1, raised by term_view.accumulatePageLines as
// buf.easyReadingGapDetected). A page was swallowed — pmore will never send its text
// again on its own, so we must navigate back to it.
//
// Strategy order per article: up to HEAL_GOTO_MAX precise seeks, then ONE re-read from
// the top, then give up (leave the page as is; PgDn and the switch-to-native key both
// still work). The precise seek costs one round trip and keeps everything already
// accumulated; the Home re-read costs the whole article, which on a 4700-line post is
// the "讀到一半自動從第一頁重讀" report — so it is the fallback, not the first move.
EasyReading.prototype._healGap = function() {
  // 線路上有別人的交易：整個自癒延後到下一次 settle（旗標刻意還沒清）。不能往下走
  // 的理由是 _healFromTop 會先清掉 pageLines 才送 Home——被 _send 的閘門吞掉就只剩
  // 一片空白畫面，而它沒有 watchdog 兜底。
  if (this._wireBusy())
    return;
  this._termBuf.easyReadingGapDetected = false;
  // Never stack heals: the outstanding one either lands (accumulatePageLines clears
  // easyReadingHealInFlight on the append) or the watchdog gives up on it.
  if (this._termBuf.easyReadingHealInFlight) {
    this._core.debugRecorder?.log('easyReading.gapHeal', { mode: 'busy' });
    return;
  }
  const status = this._currentPageStatus();
  const accEndRow = this._view ? this._view._accEndRow : null;
  const base = {
    accEndRow: accEndRow,
    lastAccumulatedSig: this._view ? this._view._lastAccumulatedSig : null,
    screenStart: status ? status.rowIndexStart : null,
    screenEnd: status ? status.rowIndexEnd : null,
    missingLines: (status && accEndRow != null) ? status.rowIndexStart - accEndRow - 1 : null,
    gotoCount: this._healGotoCount,
    homeUsed: this._healHomeUsed
  };
  if (accEndRow != null && accEndRow >= 1 && this._healGotoCount < HEAL_GOTO_MAX) {
    this._core.debugRecorder?.log('easyReading.gapHeal',
      Object.assign({ mode: 'goto', targetLine: accEndRow }, base));
    this._healAtLine(accEndRow);
    return;
  }
  if (!this._healHomeUsed) {
    this._core.debugRecorder?.log('easyReading.gapHeal', Object.assign({ mode: 'home' }, base));
    this._healFromTop();
    return;
  }
  console.log('easy reading: gap again after healing — leaving the page as is');
  this._core.debugRecorder?.log('easyReading.gapHeal', Object.assign({ mode: 'exhausted' }, base));
};

// Seek straight to the first missing line with pmore's goto-line
// (pmore.c#pmore `case ':'` → pageMode 0 → getdata_buf(PMORE_MSG_GOTO_LINE) →
// `if (i-- > 0) mf_goto(i)` → mf.lineno = N-1), so the landing screen's status row
// reads exactly "第 N~… 行".
//
// N = _accEndRow, NOT _accEndRow + 1: statusStart === accEndRow is pmore's own
// PageDown post-condition (P1, S' == E), so the landing frame is shaped exactly like a
// normal page-down — classifyPageTransition 'continuation', resolvePageOverlap k = 1,
// decideAccumulateBranch 'append'. No new code path, and the one overlapping row is a
// free content cross-check. (Clamping by mf.maxdisps near the end only makes the
// overlap bigger, which those same functions already handle.)
//
// Nothing accumulated is touched: pageLines, _accEndRow, _lastAccumulatedSig, the
// scroll position and the article instance id all stay put — the missing rows are
// spliced in on the landing frame's append.
EasyReading.prototype._healAtLine = function(line) {
  console.log('easy reading: lost page, seeking back to line ' + line);
  ++this._healGotoCount;
  if (!this._seekLine(line)) {
    --this._healGotoCount;
    // 旗標刻意留著：下一次 settle 會再試一次（與 _healGap 的 _wireBusy 早退同規）。
    this._termBuf.easyReadingGapDetected = true;
  }
};

// seekBack 的後半段（term_view.accumulatePageLines 升 buf.easyReadingSeekBack）：使用者
// 在 functionMode 用 `:N`／`;N`／搜尋把 PTT 的頁指標**往回**移到已累積的範圍內。長頁
// 本身沒動（分支 'seekBack'），但 PTT 的指標已經不在 _accEndRow ⇒ 放著不管，自動翻頁
// 會從落地處一頁一頁走回尾端（每頁都是 backward no-op，長文要走幾百趟）。改用同一個
// goto-line 一次拉回 `:_accEndRow`：落地幀與 _healAtLine 完全同形（continuation，
// k=1），已到文末則 pagePercent 100 ⇒ 'done'。**不吃** HEAL_GOTO_MAX 額度——這不是掉頁。
// 捲到跳轉目的地由 _evalFunctionModeExit 負責（它讀 easyReadingSeekBack.row）。
// 把累積長頁捲到第 row 列（pageLines 絕對索引）的頂端。量的是**畫出來的列節點**
// （`[type=bbsrow][srow=N]`，srow＝pageLines 索引，見 docs/easy-reading.md「render 單軌」），
// 不用 row*chh 算術：行內圖片佔位盒讓每列高度不均。黑名單列被整列拿掉（dropHidden）
// 時往後找最近的一列。找不到任何節點回 false（呼叫端退回原本的捲動位置）。
EasyReading.prototype._scrollToPageRow = function(row) {
  const view = this._view;
  const disp = view && view.mainDisplay;
  const mc = view && view.mainContainer;
  if (!disp || !mc || typeof mc.querySelector !== 'function')
    return false;
  // 反向讀取期間 tail 的 srow 是延遲結算的（render/screen.js#syncRowIndex）。
  if (view.componentScreen && view.componentScreen.syncRowIndex) view.componentScreen.syncRowIndex();
  const n = (this._termBuf.pageLines || []).length;
  const limit = Math.min(n, row + (this._termBuf.rows || 24));
  for (let r = row; r < limit; ++r) {
    const el = mc.querySelector('[type="bbsrow"][srow="' + r + '"]');
    if (el) {
      // 目標列多半在離視窗很遠的閉塊裡（長頁分塊）：先讓它照常渲染再量。
      renderChunksAround(el);
      disp.scrollTop = offsetTopWithin(el, disp);
      return true;
    }
  }
  return false;
};

// 對外的跳列入口（文章工具側欄點推文／縮圖）：只捲好讀的視口，不送鍵。
EasyReading.prototype.scrollToArticleRow = function(row) {
  return this._scrollToPageRow(row);
};

// 畫面是文章，但狀態列因為剛改過列數而不在該在的地方（見 planTermResize）：
//   變高 ⇒ 停在中間某列、下面全空；變矮 ⇒ 舊版面被夾進來（statusRowFits 為假），或整列不見、
//   只剩文章開頭的「作者／標題」認得出來。
// 游標要停在最後一欄（pmore 等按鍵時停的位置）：編輯器、輸入框裡一律不算。
export function articleLostStatusRow({ rows, cols, curX, rowText }) {
  if (curX !== cols - 1) return false;
  const last = parseStatusRow(rowText(rows - 1));
  if (last) return !statusRowFits(last, rows);
  for (let r = rows - 2; r > 0; --r) {
    const text = rowText(r);
    if (!text.trim()) continue;
    if (parseStatusRow(text)) return true;
    break;
  }
  return /^\s*作者/.test(rowText(0)) && /^\s*標題/.test(rowText(1));
}

const TERM_RESIZE_RETRIES = 3;
const TERM_RESIZE_WATCH_MS = 10000;

// 剛改過列數：接下來幾個靜止的畫面要檢查狀態列還在不在（recoverTermResize）。
EasyReading.prototype.noteTermResize = function() {
  this._termResizeBudget = TERM_RESIZE_RETRIES;
  this._termResizeAt = Date.now();
};

// 改列數落在「文章正在開」的那一刻：改的當下還認不出文章，planTermResize 沒事可做，PTT 的第一頁
// 卻是照舊大小畫的。畫面靜止後認出來就送 `:N` 請 pmore 重畫。回傳有沒有接手。
function recoverTermResize(er) {
  if (!er._termResizeBudget) return false;
  if (Date.now() - er._termResizeAt > TERM_RESIZE_WATCH_MS) er._termResizeBudget = 0;
  const buf = er._termBuf;
  const values = readEffectivePrefs();
  // 官方實況：狀態列由 resize_repaint.js 請 PTT 重畫。送 `:1` 沒有用（live_run 不理），還會把累積頁丟掉、
  // 停在原生小字。
  if (isEasyReadingLive(er) || (buf.isLiveScreenNow && buf.isLiveScreenNow())) return false;
  if (!er._termResizeBudget || er._functionMode || !values.enableEasyReading || pausedByError(er) ||
      !er._core.connectedUrl.easyReadingSupported)
    return false;
  if (buf.easyReadingHealInFlight) return true;   // planTermResize 的那一筆還沒落地
  if (!articleLostStatusRow({
    rows: buf.rows, cols: buf.cols, curX: buf.cur_x,
    rowText: (r) => buf.getRowText(r, 0, buf.cols) || ''
  })) {
    if (buf.pageState === PAGE_STATE.READING) er._termResizeBudget = 0;   // 好好的文章：沒事了
    return false;
  }
  if (er._wireBusy()) return false;   // onWireIdle 會再來一次
  --er._termResizeBudget;
  const line = er._view ? er._view._accEndRow : null;
  er._core.debugRecorder?.log('easyReading.termResize', { rows: buf.rows, accEndRow: line, opening: true });
  if (er._enabled && line >= 1 && (buf.pageLines || []).length && !buf.easyReadingPendingReset)
    return er._seekLine(line);
  if (!er._send(':1\r')) return false;
  er._resetPagingState();
  buf.pageLines = [];
  buf.easyReadingPendingReset = true;
  if (!er._enabled) er._pendingEnableOnArticle = true;
  return true;
}

// 讀文章時終端機改列數（手機轉向、改視窗高度）。PTT 收到新大小只把舊畫面照抄一次
// （term.c#term_resize 的 redrawwin＋refresh），pmore 要等下一個鍵才照新大小重畫 ⇒ 最後一列
// 不再是狀態列，好讀會當成「離開文章」拆掉長頁、停在原生畫面。這裡跟在改大小後面送一次
// `:N` 回到已讀到的地方，pmore 就會重畫，累積照常接下去（落地形狀同 _healAtLine）。
// pmore 能捲到的最後一頁（maxdisps）只在開文時照當時的列數算一次 ⇒ 視窗變矮之後，最後幾行
// **PTT 自己也到不了**，要重開文章才行。所以還在讀的文章先讀完再改（holdTermResize）；已經讀完的
// 記住讀完了（_completeLine），不再看百分比。
// 要在 buf.resize **之前**問：改完列數就認不出文章了。回傳改完之後要做的事，沒事回 null。
EasyReading.prototype.holdTermResize = function() {
  const buf = this._termBuf;
  return !!(this._enabled && !this._functionMode && !this.easyReadingReachedPageEnd &&
    !isEasyReadingLive(this) && buf.pageState === PAGE_STATE.READING && (buf.pageLines || []).length);
};

EasyReading.prototype.planTermResize = function() {
  const line = this._view ? this._view._accEndRow : null;
  if (!this._enabled || this._functionMode || isEasyReadingLive(this) || this._wireBusy() ||
      this._termBuf.pageState !== PAGE_STATE.READING || !(line >= 1) ||
      !(this._termBuf.pageLines || []).length)
    return null;
  const complete = this._completeLine || (this.easyReadingReachedPageEnd && !this._reverse ? line : null);
  return () => {
    this._completeLine = complete;
    this._core.debugRecorder?.log('easyReading.termResize', {
      rows: this._termBuf.rows, accEndRow: line, reverse: !!this._reverse
    });
    this.sendCommandAfterUpdate = '';
    this._deferredPageDownKeys = null;
    this.easyReadingReachedPageEnd = false;
    // 一頁就讀完的短文，累積頁帶著舊畫面下半部的空白列；照行號算重疊時會多出這幾列而對不上。
    let n = this._termBuf.pageLines.length;
    while (n > line && rowToText(this._termBuf.pageLines[n - 1]).trim() === '') --n;
    this._termBuf.pageLines = this._termBuf.pageLines.slice(0, n);
    // 反向讀取的每一步都用一頁的列數算 ⇒ 放掉，從 head 的尾端往下讀完。
    if (this._reverse) this._abortReverse();
    else this._seekLine(line);
    // 畫面上暫時沒有狀態列可當簽章：填一個不會跟任何頁相同的，讓落地那一幀算作回應。
    if (this._termBuf.easyReadingHealInFlight) {
      this._inFlightSig = 'term-resize';
      this._armWatchdog();
    }
  };
};

EasyReading.prototype._needsRealign = function() {
  const seek = this._termBuf.easyReadingSeekBack;
  return !!(seek && !seek.realigned);
};

EasyReading.prototype._realignAfterSeek = function() {
  const seek = this._termBuf.easyReadingSeekBack;
  if (!seek || seek.realigned)
    return;
  // 已有 seek 在途（heal 或上一次 realign）：它落地後指標自然回到 _accEndRow。
  if (this._termBuf.easyReadingHealInFlight) {
    seek.realigned = true;
    // 改列數後的重畫不是使用者跳頁，離開 prompt 時不可以捲過去。
    if (this._completeLine) {
      seek.scrolled = true;
      this._maybeSendPageDown(null, false);   // 已經讀完 ⇒ 'done'，當場收掉這筆交易
    }
    return;
  }
  // 視窗變矮過 ⇒ 指標回不到 _accEndRow（送了只會一直落在同一頁）。整篇都讀完了，不用拉。
  if (this._completeLine) {
    seek.realigned = true;
    return;
  }
  // 線路上有別人的交易：留著旗標，下一次 viewUpdate／settle 再試。
  if (this._wireBusy())
    return;
  const accEndRow = this._view ? this._view._accEndRow : null;
  this._core.debugRecorder?.log('easyReading.seekBack', {
    landingStart: seek.landingStart, row: seek.row, accEndRow: accEndRow
  });
  if (accEndRow == null || accEndRow < 1) {
    seek.realigned = true;  // 無基準可拉：退回「逐頁走回去」的慢路徑
    return;
  }
  if (this._seekLine(accEndRow))
    seek.realigned = true;
};

// 送 pmore goto-line（`:N\r`）當成一筆 in-flight 交易。回傳 byte 有沒有真的上線；
// 送不出去時交易狀態一格都不寫（stamp-after-send）。_healAtLine／_realignAfterSeek 共用。
EasyReading.prototype._seekLine = function(line) {
  // Two separate gates, both needed while the prompt row is up. Upstream pmore draws
  // 「跳至此行: 」 on b_lines-1 and leaves the status row alone (pmore.c#pmore_do_goto,
  // pinned by tests/unit/ptt_src_screens.test.js), and the prompt frame's cursor sits in
  // the input field, so term_view's cursor-park `complete` gate already keeps it out of
  // accumulation. These gates stay for servers whose prompt does cover the status row
  // (parseStatusRow fails, pageState can drop out of 3):
  //   buf.easyReadingHealInFlight — term_view.redraw writes buf.prevPageState on EVERY
  //     rendered frame, so one prompt frame classified as non-3 would make the landing
  //     frame take decideAccumulateBranch's `prevPageState !== 3 → rebuild` path and
  //     restart pageLines from the middle of the article, silently dropping everything
  //     above it. Worse than the gap it is healing.
  //     It is also what makes _onScreenSettled early-return: its
  //     `pageState !== 3 → teardown` calls hideEasyReadingOverlays(), which empties
  //     pageLines outright.
  this._termBuf.easyReadingHealInFlight = true;
  // The seek is a transaction like any page-down: ack = the signature changing, and the
  // watchdog re-sends _inFlightKeys if PTT never answers. Without this the paging
  // machine would see the next complete frame with inFlightSig null and fire a
  // PageDown on top of the in-flight seek — the very P4 duplicate we are recovering from.
  //
  // stamp-after-send（同 _maybeSendPageDown 的推導）：送不出去就整筆回滾。
  // **兩個回滾都是必要的**——`easyReadingHealInFlight` 留 true 會讓之後每一次
  // `_healGap` 都判 'busy' 早退（掉頁永遠補不回來，唯一的逃生門在 done/giveup，
  // 而這裡連交易都沒建立）；另一個是呼叫端 _healAtLine 的 `_healGotoCount`，留著會
  // 憑空消耗 HEAL_GOTO_MAX=3 的額度，用盡後退化成整篇重讀（＝「讀到一半自動從第一頁
  // 重讀」那個回報）。
  const keys = ':' + line + '\r';
  if (!this._send(keys)) {
    this._termBuf.easyReadingHealInFlight = false;
    return false;
  }
  this._inFlightSig = this._currentPageSignature();
  this._inFlightKeys = keys;
  this._inFlightSentAt = Date.now();
  markPagingArticle(this);
  this._pageDownRetries = 0;
  this._armWatchdog();
  return true;
};

// Last-resort heal: re-read the whole article. Home is pmore's KEY_HOME → mf_goTop
// (pmore.c#pmore_cmds → pmore_cmd_home). Used once per article, only after the precise seeks are spent or
// when there is no accumulated position to seek back to.
EasyReading.prototype._healFromTop = function() {
  console.log('easy reading: lost page detected, re-reading from the top');
  // **先送再拆**（2026-09-20）：下面那一串會清掉 pageLines，而被下游閘門吞掉的 Home
  // 沒有 watchdog 兜底 ⇒ 只剩一片空白畫面，永遠回不來（原本 `_healGap` 檔頭把這個
  // 情境列為「不能往下走」的理由）。送出是同步的、回應不可能在本函式返回前被解析，
  // 所以顛倒順序沒有競態，而且把那個最壞情況整個消掉。
  // 旗標留著 ⇒ 下一次 settle 會再試一次（與 `_healAtLine` 的失敗路徑同規）。
  if (!this._send('\x1b[1~')) {  // KEY_HOME → mf_goTop
    this._termBuf.easyReadingGapDetected = true;
    return;
  }
  this._resetPagingState();
  this._healHomeUsed = true;  // AFTER the reset — this article's Home budget is spent
  this._termBuf.easyReadingHealInFlight = false;
  this._termBuf.pageLines = [];
  this._termBuf.easyReadingPendingReset = true;
  this._termBuf.prevPageState = PAGE_STATE.NORMAL;
  if (this._view) {
    this._view._accEndRow = null;
    this._view._lastAccumulatedSig = null;
    if (this._view.mainDisplay) this._view.mainDisplay.scrollTop = 0;
  }
};

// Settle-driven page-down recovery. Fired once per quiet window (term_buf 'screenSettled'),
// i.e. after BOTH content and the cursor have stopped. The per-frame fast path
// (_onChanged) can stall: PTT parks the cursor on the bottom status row in a
// content-less (changed=false) notify, so the 'change'/'viewUpdate' events never fire
// for that frame and the next PageDown is never queued, truncating the accumulated
// page (most often on the heavy first article after login). When the screen is stable
// we re-evaluate the SAME pure decision and, if a page-down is warranted AND we have
// not already paged down from THIS exact page, send it — the page signature dedups
// against the fast path so a slow PTT response cannot trigger a double page-down (which
// would skip a page). See docs/easy-reading.md.
EasyReading.prototype._onScreenSettled = function() {
  this._lastSettleParkedList = this._isJumpParkedListNow();
  // pmore 設定頁的偵測要在**停在設定頁的那一幀**做：離開之後那一幀，設定頁的字
  // 已經被文章蓋掉了。好讀關著時也照掃 —— rawmode 是 per-connection 的全域狀態，
  // 「開燈」按鈕的標籤在原生模式下也要跟得上（決策 D3）。
  // 但 _pmorePrefSeen（整篇重讀的觸發旗標）只在鏡像模式下才有意義：好讀關著時
  // 畫面本來就是即時鏡像，沒有累積長頁要重讀。
  if (this._notePmorePrefScreen() && this._enabled && this._functionMode)
    this._pmorePrefSeen = true;
  if (recoverTermResize(this)) return;
  if (!this._enabled) {
    // 導航落地當下判不出來（游標還沒 park 之類）才會留下這個一次性旗標，只在這裡
    // 重試這一次就丟掉 —— 不做重試迴圈。見 ensureEnabledOnArticle。
    if (this._pendingEnableOnArticle && this.ensureEnabledOnArticle(false))
      return;
    this._maybeReenterOnNewArticle();
    return;
  }
  // While mirroring native (functionMode), the only thing settle decides is whether to
  // leave functionMode — never a page-down. Handle it first (the pageState !== 3 guard
  // below would otherwise skip the editor/menu screens we need to evaluate).
  if (this._functionMode) {
    this._evalFunctionModeExit();
    return;
  }
  // A gap seek (':N\r') is in flight: PTT is showing its 「跳至此行:」 prompt. Upstream
  // keeps the status row under it, but a server whose prompt covers it would make
  // pageState momentarily leave 3 (see _seekLine). The teardown below would
  // read that as "the user left the article" and empty the accumulated page. The screen
  // WILL come back to 3 — and if it doesn't, the transaction watchdog gives up and
  // clears the flag, so this cannot wedge. See _healAtLine.
  if (this._termBuf.easyReadingHealInFlight)
    return;
  if (this._termBuf.pageState !== PAGE_STATE.READING) {
    // Settled OFF the article. term_view.redraw deliberately KEEPS the accumulated page
    // while settledPageState is still 3 (a per-frame pageState dip mid-article must not
    // throw the long page away), so the teardown moved here: the debounced state now
    // agrees we really left, and this is the last chance to run it — no further redraw
    // is guaranteed after the list has finished painting.
    this._teardownAccumulationOffArticle();
    return;
  }
  // P1 violated on the last accumulate → a page was lost; nothing else matters.
  if (this._termBuf.easyReadingGapDetected) {
    this._healGap();
    return;
  }
  if (this._needsRealign()) {
    this._realignAfterSeek();
    return;
  }
  // A response whose cursor park landed in a CURSOR-ONLY notify window never reached
  // redraw (notify only calls view.update() on the 'changed' branch), so its page was
  // never accumulated. The screen is quiet and the cursor parked now, so replay one
  // full repaint — accumulatePageLines then sees a complete frame and appends it.
  const sig = this._currentPageSignature();
  if (sig && this._view && this._view._lastAccumulatedSig !== sig) {
    this._forceRepaint();
    if (this._termBuf.easyReadingGapDetected) {
      this._healGap();
      return;
    }
    if (this._needsRealign()) {
      this._realignAfterSeek();
      return;
    }
    // _forceRepaint replays 'change'/'viewUpdate', so the fast path has already run
    // the paging decision for this screen; nothing left for the settle path to do.
    return;
  }

  // 反向讀取：End 落地是 100%，forward 的 row-state 不會再排任何指令，所以 settle
  // 必須自己推一次（recovery：可以依 grace 判定重送）。
  if (this._reverse && this.sendCommandAfterUpdate !== 'skipOne') {
    this._maybeSendPageDown(null, /* recovery */ true);
    return;
  }

  if (this.sendCommandAfterUpdate)  // a command is mid-flight (incl. skipOne) — let the frame loop drive
    return;
  // NOTE: deliberately NO `if (this.easyReadingReachedPageEnd) return;` here. The
  // settle path must be idempotent on the CURRENT screen — "already at the bottom" is
  // re-derived from this screen's status row twice over (pagePercent in
  // _computeRowState and again in nextPageDownDecision, P3), so letting a possibly
  // stale flag veto the whole recovery bought nothing and wedged the next article.
  const rowState = this._computeRowState();
  this._applyRowState(rowState);  // fix any cursor-dependent flag against the now-stable cursor

  if (rowState.sendCommandAfterUpdate && rowState.sendCommandAfterUpdate !== 'skipOne') {
    // A settle-path send has no following 'viewUpdate' to flush the queue, so never
    // leave the command queued — it would re-fire on the next frame's viewUpdate.
    this.sendCommandAfterUpdate = '';
    this._maybeSendPageDown(rowState.sendCommandAfterUpdate, /* fromSettle */ true);
  }
};

// Second auto-enable route, evaluated on every settle while easy reading is OFF: the
// user switched to native inside a post and has since navigated to a DIFFERENT post
// without passing a list ([ ] a b f = + -), which produces no settled 1|2 → 3 edge for
// nextEasyReadingState to fire on. See nextEasyReadingReentry for why this is keyed on
// article identity rather than on a pageState edge.
EasyReading.prototype._maybeReenterOnNewArticle = function() {
  const status = this._currentPageStatus();
  const values = readEffectivePrefs();
  const articleKey = status && status.rowIndexStart === 1 ? this._readArticleKey() : null;
  const ok = nextEasyReadingReentry({
    pageState: this._termBuf.pageState,
    // P6: only a parked cursor means the whole response has arrived.
    complete: this._termBuf.cur_y === this._termBuf.rows - 1 &&
              this._termBuf.cur_x === this._termBuf.cols - 1,
    enabled: this._enabled,
    enablePref: values.enableEasyReading,
    supported: this._core.connectedUrl.easyReadingSupported,
    functionMode: this._functionMode,
    statusStart: status ? status.rowIndexStart : null,
    articleKey: articleKey,
    nativeArticleKey: this._nativeArticleKey,
    navActive: this._navActive()
  });
  if (!ok)
    return;
  this._core.debugRecorder?.log('easyReading.reenter', {
    reason: 'newArticleInNative', articleKey: articleKey
  });
  // Already on line 1 — no rewind needed, enterEasyReading accumulates from here.
  this.enterEasyReading();
};

// Replay one full repaint of the CURRENT screen.
//
// MUST go through term_buf.notify() rather than view.redraw(true) directly: notify is
// what runs updateCharAttr(), which is where a Big5 lead byte gets its isLeadByte flag.
// A settle can fire between "bytes arrived" and "the 30ms notify timer ran", so a bare
// redraw there would clone rows whose DBCS pairs are not yet marked — rowToText then
// returns raw Big5 (¡° instead of ※), those rows go into pageLines, and the NEXT page's
// overlap comparison against them fails ⇒ overlap 0 ⇒ the shared row is appended twice
// (a duplicated 「※ 文章網址」 line). Caught by the offline split-frame test.
EasyReading.prototype._forceRepaint = function() {
  this._termBuf.lineChangeds.fill(true);
  this._termBuf.changed = true;
  this._termBuf.notify();
};

// Drop the accumulated long page + its padding/scroll once the DEBOUNCED state says we
// are off the article for good. Counterpart to term_view.redraw's transient guard.
EasyReading.prototype._teardownAccumulationOffArticle = function() {
  const view = this._view;
  if (!view || typeof view.hideEasyReadingOverlays !== 'function')
    return;
  const hasPage = !!(this._termBuf.pageLines && this._termBuf.pageLines.length);
  const hasPadding = !!(view.mainContainer && view.mainContainer.style &&
                        view.mainContainer.style.paddingBottom);
  if (!hasPage && !hasPadding)
    return;
  view.hideEasyReadingOverlays();
  this._forceRepaint();
};

// Enter functionMode: stop the easy-reading illusion and mirror the native 24-row
// screen LIVE. Called from _onKeyDownProcessUI when the user presses a key that falls
// through to native and may open a prompt/menu (r/X/%/y…). Saves the current scroll so
// _evalFunctionModeExit('resume') can restore the reading position, then forces one
// repaint so the native screen shows immediately (before PTT's response arrives).
EasyReading.prototype._enterFunctionMode = function() {
  // functionMode 只在好讀**開著**時才有意義：term_view.redraw 的分支條件是
  // `useEasyReadingMode && buf.easyReadingFunctionMode`，而唯一的出口
  // _evalFunctionModeExit 只能經 _onScreenSettled 進入 —— 那裡第一行就是
  // `if (!this._enabled) { _maybeReenterOnNewArticle(); return; }`。
  //
  // 所以在好讀關閉時設這個旗標：畫面上什麼都不會變，卻**永遠清不掉**，而且一次
  // 同時廢掉兩條回好讀的路 —— nextEasyReadingReentry 的 functionMode gate（自動
  // 重入），以及 term_view.onKeyDown 的 `!buf.easyReadingFunctionMode` gate
  // （End/F8 手動切回）。冷啟動 deep link 就是這樣鎖死整個 session 的：
  // aid_navigation._begin 無條件呼叫本函式，而那時使用者還沒開過任何文章。
  // 好讀關著時畫面本來就是原生的，這裡什麼都不用做。
  // 守護：tests/unit/easy_reading_function_mode_gate.test.js
  if (!this._enabled)
    return;
  if (this._functionMode)
    return;
  console.log('enter function mode');
  // 閱讀紀錄凍結：鏡像那一幀的 redraw 會把 scrollTop 歸零，之後任何人問「讀到哪」
  // 都要拿到**這一刻**的位置（reading_record.freeze；取代各功能自己記的採樣順序）。
  // 一定要在 _functionMode = true 之前：量的是好讀長頁。
  recordFor(this._core).freeze('article', undefined, { view: this._view, buf: this._termBuf });
  // Drop any in-flight auto page-down so it can't fire (via _onViewUpdated) while we
  // are mirroring a native prompt.
  this.sendCommandAfterUpdate = '';
  this._savedScrollTop = this._view.mainDisplay.scrollTop;
  this._savedAtBottom = !!(this._view._scrolledToBottom && this._view._scrolledToBottom());
  this._functionMode = true;
  this._termBuf.lineChangeds.fill(true);
  this._termBuf.changed = true;
  this._termBuf.notify();
};

// 使用者「送了一段文字給 PTT」——不是按鍵，所以繞過了 _onKeyDown 那條進 functionMode
// 的路。三個實例，同一個缺口：
//   a) 中文 IME 開著時按 X 推文：keydown 的 e.key 是 'Process'（keyCode 229），
//      `e.key.length === 1` 不成立 ⇒ 不進鏡像；字元改由 input 事件送出
//      （term_view.onInput **不看 keyCode**，任何字元都往下走）→ onTextInput →
//      _convSend。PTT 開了推文 prompt（只 patch 最後一列），好讀長頁卻原封不動
//      ⇒ **看不到輸入框，字卻真的送出去了**。
//   b) 貼上：App.onPasteDone 早就自己補過這一刀（同樣理由）。
//   c) 列表好讀：同一個漏斗上的 ListSession.noteTextInput（2026-08-31 才補，見
//      docs/easy-reading-list.md 不變量 12d）。它回 true 代表已接手，那條路徑不會
//      走到本函式 —— 兩種好讀不可能同時擁有畫面。
// 由 term_view.onTextInput 這條共用漏斗統一呼叫，keydown／IME／貼上三條入口行為一致。
// _enterFunctionMode 本身有 _enabled 與重入 gate，這裡只多一道「文章真的開著」。
// 守護：tests/unit/easy_reading_text_input.test.js。
EasyReading.prototype.noteTextInput = function() {
  if (!this._enabled || !this.startedEasyReading)
    return;
  this._enterFunctionMode();
};

// Decide (pure functionModeExitDecision) and act when functionMode settles. 'resume'
// turns it off and replays one render so accumulatePageLines continues the SAME article
// (prevPageState=3 → continuation branch; findPageOverlap dedups the unchanged screen to
// a no-op append), then restores the saved scroll. 'leave' drops per-post state so the
// normal settle re-enable handles the next article. 'stay' keeps mirroring native.
// 目前的 pmore 色彩顯示模式（唯讀對外，term_view 塞進 enhance.rawMode 給浮動按鈕）。
Object.defineProperty(EasyReading.prototype, 'rawMode', {
  get: function() { return this._rawMode; }
});

// 這一幀停在 pmore 的「設定」畫面上嗎？順便把選中的色彩顯示模式記下來。
//
// **掃整個畫面、不綁死列號**：快速設定頁畫在 row 21、完整設定頁在 row 15
// （pmore.c 的 b_lines-2 / b_lines-9），不同 t_lines 或版本都會位移。24×80 全掃在
// 一秒最多幾次的 settle 上成本可忽略。判準見 js/pmore_pref.js。
EasyReading.prototype._notePmorePrefScreen = function() {
  const buf = this._termBuf;
  const rowTexts = [];
  for (let r = 0; r < buf.rows; ++r) rowTexts.push(buf.getRowText(r, 0, buf.cols));
  if (!pmorePrefScreenSeen(rowTexts))
    return false;
  const mode = parseRawModeFromPrefRow(rowTexts);
  if (mode != null) this._rawMode = mode;
  return true;
};

EasyReading.prototype._evalFunctionModeExit = function() {
  const lastRowNum = this._termBuf.rows - 1;
  const lastRowText = this._termBuf.getRowText(lastRowNum, 0, this._termBuf.cols);
  const decision = functionModeExitDecision({
    pageState: this._termBuf.pageState,
    isStatusRow: !!parseStatusRow(lastRowText),
    isLiveRow: isLiveStatusRow(lastRowText),
    curY: this._termBuf.cur_y,
    lastRowNum
  });
  if (decision === 'stay')
    return;
  // 看名片（user_card.js）：^U 的使用者名單 pageState 也是列表，但 PTT 自己存了還原畫面，等一下就回到
  // 同一篇的同一頁 ⇒ 累積頁與捲動位置都留著，回來走 'resume'。照 'leave' 丟掉的話，回來只剩 PTT 停著的
  // 那一頁（多半是最後一頁）。
  if (decision === 'leave' && awayFromArticle(this))
    return;
  console.log('exit function mode: ' + decision);
  this._functionMode = false;
  // 剛離開 pmore 的設定頁 ⇒ **整篇重讀**，不可以走下面的續接分支。
  //
  // 為什麼續接會壞（實錄，見 docs/easy-reading.md「pmore 設定頁」）：好讀畫的是
  // 累積長頁，去重的主判準是狀態列的絕對行號。離開設定頁時 pmore 只重畫「目前這
  // 一頁」，而「預設格式化 ↔ 純文字」的行號完全相同 ⇒ kStatus === maxK ⇒ 一列都
  // 不 append ⇒ 畫面仍是舊 rawmode 的舊 chars ⇒ 使用者看到的是「必須重進文章才
  // 生效」。切到「原始ANSI控制碼」更糟：離開後停在 66%，翻頁狀態機會把新格式的
  // 推文接在舊格式的長頁尾巴後面（同一批推文出現兩次、格式還不一樣）。
  // 累積模型與 rawmode 正交，唯一可靠的修法就是重讀。
  if (decision === 'resume' && this._pmorePrefSeen) {
    this._pmorePrefSeen = false;
    this._savedScrollTop = null;  // 整篇重讀，舊捲動位置無意義
    const status = this._currentPageStatus();
    if (status) {
      this.reenterFromTop(status);
      return;
    }
    // 沒有狀態列可判（理論上到不了，decision 'resume' 的前提就是有）——退回現行
    // 續接路徑，最壞只是維持舊行為。
  }
  this._pmorePrefSeen = false;
  if (decision === 'resume') {
    const wasLive = isEasyReadingLive(this);
    this._termBuf.prevPageState = PAGE_STATE.READING;  // force accumulatePageLines continuation branch
    // Resume = SAME article: a leftover pending-reset would make a short article's
    // first page rebuild (drop accumulation) — clear it explicitly.
    this._termBuf.easyReadingPendingReset = false;
    this._termBuf.lineChangeds.fill(true);
    this._termBuf.changed = true;
    this._termBuf.notify();
    // PTT 的頁指標被 goto／搜尋往回移了（上面那次 notify 的 accumulatePageLines 升
    // easyReadingSeekBack）⇒ 捲到跳轉目的地；否則（推文、回應這類沒移動的）還原原位。
    // 往**前**跳到還沒累積的地方走的是 gap 自癒，這裡維持原位（已知邊界）。
    // 實況：剛按 v 進來 ⇒ 到底看新推文；留言回來 ⇒ 原本在底就回到底（自己剛推的那則
    // 就接在那裡），原本捲在上面看就留在原處。
    if (isEasyReadingLive(this)) {
      if (!wasLive || this._savedAtBottom || this._savedScrollTop == null)
        this._stickBottom();
      else
        this._view.mainDisplay.scrollTop = this._savedScrollTop;
      this._savedScrollTop = null;
      return;
    }
    const seek = this._termBuf.easyReadingSeekBack;
    let landed = false;
    if (seek && !seek.scrolled) {
      seek.scrolled = true;
      landed = this._scrollToPageRow(seek.row);
    }
    if (!landed && this._savedScrollTop != null)
      this._view.mainDisplay.scrollTop = this._savedScrollTop;
  } else {  // 'leave'
    this.startedEasyReading = false;
    this.leaveCurrentPost();
    this._termBuf.lineChangeds.fill(true);
    this._termBuf.changed = true;
    this._termBuf.notify();
  }
  this._savedScrollTop = null;
};

EasyReading.prototype._onViewUpdated = function(e) {
  if (TRACE) console.log('view update');
  // accumulatePageLines (which just ran inside view.update()) may have found a lost
  // page — handle that before anything else, it invalidates the whole transaction.
  if (this._enabled && !this._functionMode && this._termBuf.easyReadingGapDetected) {
    this.sendCommandAfterUpdate = '';
    this._healGap();
    return;
  }
  // Same slot for a seek back into the accumulated range (goto / search from
  // functionMode): the landing screen must not trigger a PageDown from THERE — re-align
  // PTT's pointer to _accEndRow instead. See _realignAfterSeek.
  if (this._enabled && !this._functionMode && this._needsRealign()) {
    this.sendCommandAfterUpdate = '';
    this._realignAfterSeek();
    return;
  }
  // 反向讀取（End）：每一個剛接進累積頁的畫面都推一次反向的下一步。不能等
  // sendCommandAfterUpdate —— End 落地是 100%，forward 的 row-state 什麼都不會排。
  if (this._reverse && this._enabled && !this._functionMode &&
      this.sendCommandAfterUpdate !== 'skipOne') {
    this.sendCommandAfterUpdate = '';
    this._maybeSendPageDown(null, false);
    this._followReverseBottom();
    this._advanceScrollRestore();
    return;
  }
  // 推完回文章的「落在文末」（requestScrollToBottom）要排在 forward 送鍵**之前**：
  // 先送了 PageDown，End 就得等它回來（P4），白讀一頁。啟動了反向讀取就把這一幀
  // 交給它（同上面的反向分支）。
  if (this._pendingScrollRestore && this._pendingScrollRestore.bottom) {
    this._advanceScrollRestore();
    if (this._reverse) {
      this.sendCommandAfterUpdate = '';
      return;
    }
  }
  if (this.sendCommandAfterUpdate) {
    const keys = this.sendCommandAfterUpdate;
    this.sendCommandAfterUpdate = '';
    if (keys != 'skipOne') {
      // Fast path goes through the SAME single-in-flight gate as the settle recovery.
      // It used to send unconditionally (recording the signature but never checking
      // it), so a second complete-looking frame on the same page fired a duplicate
      // PageDown → pttbbs typeahead skip → that page's text lost. See
      // nextPageDownDecision.
      // 送鍵絕不可以寫在 log 的字串運算式裡：一旦哪天把 log 包進條件式就會連送鍵
      // 一起關掉，而那正是好讀唯一的翻頁動力。
      const action = this._maybeSendPageDown(keys, false);
      if (TRACE) console.log("send:" + keys + " -> " + action);
    }
  }
  // Last: the page that just merged in may finally make the saved reading
  // position reachable (AID back run). No-op when nothing is pending.
  this._advanceScrollRestore();
};

// "Leaving this post" hook: stays in easy reading (does NOT touch _enabled) but
// resets the per-post render state. Called directly by the in-post key/mouse
// handlers, and transitively by switchToEasyReadingMode (pttchrome.js:344) on every
// manual exit. Zeroing prevPageState forces the next article down
// accumulatePageLines' "new article" branch (restart pageLines) even on a direct
// article->article jump with no list in between. Auto re-enable is now edge-triggered
// on the settle stream (nextEasyReadingState), so there is no latch to clear here.
// See docs/easy-reading.md.
EasyReading.prototype.leaveCurrentPost = function() {
  console.log('leave curent post');
  // Read BEFORE _resetPagingState (which clears both flags) and re-arm AFTER it —
  // otherwise the reset silently eats the one-shot this function exists to set.
  const wasAtEnd = this.easyReadingReachedPageEnd;
  this._termBuf.prevPageState = PAGE_STATE.NORMAL;
  // Sticky companion to the one-shot prevPageState=0 above: redraw overwrites
  // prevPageState every frame, so a stale old-article frame between here and the
  // new article's first page can eat the one-shot and the new article would take
  // the continuation branch (pile-up). This flag is only consumed by
  // accumulatePageLines on a CONFIRMED first article page (statusStart===1) — see
  // decideAccumulateBranch.
  this._termBuf.easyReadingPendingReset = true;
  // New post → a clean auto-paging transaction. Covers the article→article jumps that
  // never pass through a list ([ ] 同標題、a/b/f/=/+/-), which the settle article
  // boundary in _onPageStateSettled cannot see. See _resetPagingState.
  this._resetPagingState();
  if (!wasAtEnd)
    this.ignoreOneUpdate = true;
  this._functionMode = false;
  this._savedScrollTop = null;
  // Leaving the post the restore was meant for: drop it (a later article must
  // never inherit someone else's reading position).
  if (this._pendingScrollRestore) this._diagScrollRestore('drop', { reason: 'leave' });
  this._pendingScrollRestore = null;
  if (this._scrollRestoreHold) this._endScrollRestoreHold('leave');
  // Same reasoning for the external-landing one-shot: it was aimed at the post we
  // are leaving, so a later article must not inherit it.
  this._pendingEnableOnArticle = false;
  // Structural belt-and-braces for the article identity: this is the jump-to-another-post
  // path ([ ] a b f = + -), and the OLD post's key must not survive into the new one even
  // for the few frames before _applyRowState re-captures it (an F8 in that window would
  // hand nextEasyReadingReentry the wrong nativeArticleKey).
  this._articleKey = null;
  // Pure notification (changes nothing here): this is the only hook that sees
  // an article→article jump, which never passes a list screen — aid_navigation's
  // back anchors describe the post we just left, so they are now stale. No-ops
  // while aid_navigation itself is driving.
  if (this._core.aidNavigation) this._core.aidNavigation.noteLeftPost();
};

EasyReading.prototype.stopEasyReading = function() {
  console.log('stop easy reading');
  this.sendCommandAfterUpdate = 'skipOne';
};

EasyReading.prototype._send = function(data) {
  // **有序列化交易在飛時，好讀模式一個 byte 都不准送。**
  //
  // CommandQueue 的整個設計前提是「同時只有一個鍵在線上，回應由畫面內容判定」
  // （v5，見 command_queue.js）。使用者的鍵盤早就被 term_view.onKeyDown /
  // App.onMouse_click 的入口擋掉了；漏掉的是好讀**狀態機自己送的鍵**——它繞過
  // queue 直接送，過去沒有交叉場景所以沒事，deep link 把兩者湊在一起就爆了。
  //
  // 實測 2026-08-16 的兩個症狀，同一個根因：
  //   a) 跳到有進板畫面的看板（Steam）卡死：進板畫面是 pmore，與一篇文章同形，
  //      好讀把公告當文章開始累積並送 PageDown → 餵掉了進板畫面收尾的
  //      pressanykey（bbs.c:4470-4477）→ 導航的 ← 永遠等不到它要的畫面。
  //   b) 「複製本篇連結」複製完就跳出文章：落地後好讀正把文章自動翻到底，它的
  //      PageDown 先關掉了 Q 資訊框、又把 pager 翻到 100%，於是 dismissPostInfo
  //      送的空白鍵成了 pmore 的「離開」。
  //
  // 只擋 aidNavigation.active 不夠（b 不在導航中），只進 functionMode 也不夠：
  // _onViewUpdated 處理 sendCommandAfterUpdate 那段沒有看 functionMode，進入
  // 鏡像模式**之前**就排好的 PageDown 照樣送得出去。
  //
  // 反過來不會卡到好讀：queue 的交易都在列表／選單／prompt 畫面上跑，而好讀只在
  // pageState 3 才送鍵；真的卡住也有 hardTimeout 兜底。
  // 守護：tests/unit/easy_reading_send_gate.test.js。
  // 最後一道防線：自動翻頁那條路在 _maybeSendPageDown 開頭就先攔下來並保留待補送
  // （見 _wireBusy／onWireIdle）；這裡涵蓋其餘直接送鍵的呼叫點（_onKeyDown 的
  // 方向鍵、switchToNativeAtBottom 的 End…），它們被吞掉只是該次動作沒發生，
  // 不會像翻頁那樣留下假的 in-flight。
  if (this._wireBusy()) return false;
  // **走 App.sendMachineBytes（機器出口），不是 view._send（真鍵盤／IME 出口）**
  // ——2026-09-20，a3aaa6e 的症狀第 2 次復發的治本層。
  //
  // 78c276a 在 `view._send` 上掛了一道**使用者按鍵**的 cursor-sync 守門
  // （`adoptUserBytes`），而好讀是機器狀態機 ⇒ 它的 PageDown 被列表 session 當成
  // 使用者按鍵吞掉。文章落地那一瞬間的窗口是**決定性**的：`queue.onSettle` →
  // `queue.done` → `_maybeIdle` → `onWireIdle` 同步跑在 `list_session._dispatch`
  // **之前** ⇒ 送鍵當下 owner 還是 article-list、state 還是 `opening` ⇒ SWALLOW ⇒
  // 零 byte 上線。症狀：每篇文章開頭固定卡 620ms（只剩 watchdog 能救）＋閃一次假的
  // 「好讀列表：開啟文章中，請稍候…」。推導與實錄見 `docs/easy-reading.md`
  // 「送鍵閘門」與 `pttchrome.jsx` 的 `sendMachineBytes` 註解。
  //
  // **刻意不做 fallback 到 `view._send`**：靜默的退路正是這個 bug 的藏身處。
  // 機器出口缺席（測試替身）就回報「沒送出」，由呼叫端當成事實處理。
  //
  // **回傳值是合約**：true ＝ bytes 真的上線。`_maybeSendPageDown` 靠它決定要不要
  // 寫交易狀態（stamp-after-send，見那裡的長註解）。`sendMachineBytes` 內含
  // `conn && conn.isConnected` 的守門，所以「連線從未成功」的保護沒有變弱。
  if (!this._core.sendMachineBytes) return false;
  return !!this._core.sendMachineBytes(data);
};

// 線路上有別人的交易嗎？（AID 跳文／deep link 導航，或 CommandQueue 的序列化指令）
EasyReading.prototype._wireBusy = function() {
  const core = this._core;
  if (core.aidNavigation && core.aidNavigation.active) return true;
  if (core.commandQueue && core.commandQueue.inFlightKind) return true;
  // 長推文有兩段「queue 空著、但畫面還是它的」的空窗：冷卻倒數（最長 240 秒）與
  // armed（探完路、使用者正在輸入框打字）。那兩段 inFlightKind 是 null，只看 queue
  // 會讓自動翻頁插進線路 —— 而且探路收尾按 ⏎ 回文章那一幀正好會讓 functionMode
  // 退出，等於把翻頁重新打開。所以這裡問的是 busy 不是 active。
  if (core.longPush && core.longPush.busy) return true;
  if (core.commentEdit && core.commentEdit.active) return true;
  if (core.userCard && core.userCard.active) return true;
  return false;
};

// 線路空出來了（CommandQueue.onIdle → pttchrome 接線）。把被閘門延後的那個自動翻頁
// 補送出去。
//
// 為什麼一定要有這條路：文章落地的那一個 settle 上，好讀**必然**比 queue 早一步跑
// （pttchrome.jsx 的「ORDER MATTERS」刻意保證的註冊順序），所以它送第一個 PageDown
// 時 open-enter／aid-open 都還掛在線上 → 一定被擋。少了這個通知，就只剩 _armWatchdog
// 的 620ms 能救，等於每篇文章開頭固定卡一下（2026-08-17 回報），而且那次 retry 若又
// 撞上別的交易就 giveup，整篇停在第一頁。
//
// 刻意不做重試迴圈：仍然忙的話 _maybeSendPageDown 會把鍵原封不動存回 _deferredPageDownKeys，
// 下一次 idle 通知再試——自我保持，沒有 timer。
//
// opts.force ＝ 呼叫者剛剛才是**握著線路的那個人**，而且它不是 queue 上的交易
// （目前唯一的來源：長推文放手，long_push_session._releaseWire）。這種來源沒有
// 「下一次 idle」可以等：queue 的 onIdle 早在它的收尾鍵那一刻就發過了，
// longPush.busy 是**之後**才翻 false。而且 _deferredPageDownKeys 未必還在——
// 取消長推文的路徑會退出文章再重開，那個文章邊界的 _resetPagingState 就把它清成
// null 了（:600）。所以 force 要能在沒有待補送的鍵時也重新評估一次。
// 多評估一次是安全的：真正要不要送鍵由 nextPageDownDecision 決定（functionMode／
// 非完整幀／已 100%／同一頁簽章未過 grace 全都不送），不可能違反 P4。
EasyReading.prototype.onWireIdle = function(opts) {
  if (recoverTermResize(this)) return;
  const keys =
    this._deferredPageDownKeys || (opts && opts.force ? '\x1b[6~' : null);
  if (!keys) return;
  // 好讀已關 / 進了鏡像模式：這個補送已無意義（換文章的清除見 _resetPagingState）。
  if (!this._enabled || this._functionMode) {
    this._deferredPageDownKeys = null;
    return;
  }
  this._deferredPageDownKeys = null;
  // recovery：這條路不是「畫面剛更新」的 fast path，而是補送一次從未上線的請求。
  this._maybeSendPageDown(keys, /* recovery */ true);
};

// Temporarily leave easy reading: switch back to native rendering and jump to
// the bottom of the post. Auto-paging stops, so the native in-post search ('/')
// and navigation become usable. Easy reading is re-enabled automatically by
// _onPageStateSettled when the next post settles in from a list (settled 2 -> 3).
// The other half of switchToNativeAtBottom: pressing the same configurable key again
// while in native puts easy reading back on for THIS post. Called from
// term_view.onKeyDown's native path (the easy-reading key gate below it requires
// useEasyReadingMode, which is false here). Returns true when it handled the key.
//
// `$` / `G` deliberately do NOT toggle back: in native pmore they are real navigation
// (mf_goBottom), and their meaning is "jump to the end", not "switch modes".
EasyReading.prototype.tryReenterFromNative = function(e) {
  const prefs = readEffectivePrefs();
  if (pausedByError(this))
    return false;
  if (!prefs.easyReadingEndSwitchNative || e.key !== prefs.easyReadingEndSwitchKey)
    return false;
  if (!prefs.enableEasyReading || !this._core.connectedUrl.easyReadingSupported)
    return false;
  // pageState can be stale on a prompt frame (term_buf.setPageState has no default
  // branch), so require a real status row rather than trusting pageState alone.
  const status = this._currentPageStatus();
  if (!status)
    return false;
  this.reenterFromTop(status);
  return true;
};

// Turn easy reading back on for the post we are sitting in, and rewind to line 1 so the
// accumulated page holds the WHOLE post rather than starting from wherever native left
// the cursor.
//
// Order matters: enterEasyReading() ends with a replayed notify() whose fast path would
// otherwise issue a PageDown from the middle of the post — arming the rewind as the
// outstanding transaction first is what keeps exactly one key in flight (P4).
EasyReading.prototype.reenterFromTop = function(status) {
  const sig = statusSignature(status);
  this.enterEasyReading();
  // 第一頁就畫不出來 ⇒ 已經退回原生（render_fallback），不再替使用者送倒帶的 Home。
  if (!this._enabled)
    return;
  // pfterm diffs the screen and parks the cursor with fterm_rawmove_opt, so a Home that
  // changes nothing is answered with ZERO bytes — an unanswerable transaction. Only
  // rewind when there is something to rewind.
  if (status.rowIndexStart > 1) {
    // stamp-after-send：送不出去就什麼都不記（模式切換本身已經發生，只是少了倒帶）。
    if (!this._send('\x1b[1~'))  // KEY_HOME → mf_goTop
      return;
    this._inFlightSig = sig;
    this._inFlightKeys = '\x1b[1~';
    this._inFlightSentAt = Date.now();
    this._pageDownRetries = 0;
    this._armWatchdog();
  }
};

EasyReading.prototype.switchToNativeAtBottom = function() {
  console.log('switch to native at bottom');
  // jump to the bottom of the post with native End
  this._send('\x1b[4~');
  this.exitEasyReading();
};

// Single entry point that turns easy reading ON for the current article, symmetric
// with exitEasyReading(). Driven by _onPageStateSettled (the settle edge), which
// fires AFTER the first page has painted and the screen went quiet — i.e. outside
// the normal per-frame 'change' loop. So, unlike the old inline `_enabled = true`,
// we must replay one render+viewUpdate cycle ourselves to (a) repaint the
// already-drawn page in easy-reading mode and (b) kick off the auto page-down loop.
EasyReading.prototype.enterEasyReading = function() {
  if (pausedByError(this))
    return;
  console.log('enter easy reading');
  this._core.debugRecorder?.log('easyReading.enter');
  this._enabled = true;
  this._functionMode = false;
  this._savedScrollTop = null;
  // Opening a post in easy reading retires whatever native excursion came before it.
  // The identity itself is NOT captured here: reenterFromTop calls us while the screen
  // is still mid-post (it only sends Home afterwards), so rows 0..2 would be body text.
  // _applyRowState re-reads it on the next confirmed first-page frame — the replayed
  // notify() below when we are already there, the Home landing frame otherwise.
  this._articleKey = null;
  this._nativeArticleKey = null;
  // Force accumulatePageLines down its "new article" branch (restart pageLines as
  // the whole screen) instead of the same-article continuation branch, and start
  // page accumulation from empty.
  this._termBuf.prevPageState = PAGE_STATE.NORMAL;
  this._termBuf.easyReadingPendingReset = true; // sticky twin — see leaveCurrentPost
  this._termBuf.pageLines = [];
  this._termBuf.easyReadingGapDetected = false;
  this._resetPagingState();  // fresh article → nothing in flight, own heal budget
  // Mark every row dirty so the forced redraw actually paints (update() only redraws
  // changed rows), then replay a full notify so 'change' (_onChanged sets the first
  // page-down) and 'viewUpdate' (_onViewUpdated sends it) both fire.
  this._termBuf.lineChangeds.fill(true);
  this._termBuf.changed = true;
  this._termBuf.notify();
};

// Full recipe to leave easy reading rendering. Single exit point: every code path
// that turns easy reading off mid-post (End/$/G, ContextMenu 取消好讀, pref-off)
// MUST go through this; see docs/enhanced-addon.md 踩坑 #11. NOTE the transitive
// chain: this -> _core.switchToEasyReadingMode() -> easyReading.leaveCurrentPost()
// (pttchrome.js:344), which resets per-post render state. Easy to miss — that
// hidden hop is what an earlier bug tripped on.
EasyReading.prototype.exitEasyReading = function() {
  console.log('exit easy reading');
  this._core.debugRecorder?.log('easyReading.exit');
  // Stop any pending/in-flight auto page down. This also clears
  // easyReadingReachedPageEnd, which the transitive switchToEasyReadingMode() →
  // leaveCurrentPost() below reads to decide ignoreOneUpdate — so leaving from the
  // bottom now arms that one-shot too. Harmless: it only skips ONE frame's paging
  // decision, and the settle recovery re-runs it right after.
  this._resetPagingState();
  this._functionMode = false;
  this._savedScrollTop = null;
  // Switch off easy reading and restore the native view. switchToEasyReadingMode()
  // restores the overlay rows / padding / pageLines and forces a full redraw via
  // Ctrl-L. Both modes now render through <Screen> (React owns #mainContainer), so
  // turning easy reading off just re-renders with the 24-row screen and React
  // reconciles the long accumulated page down — no unmount hack needed any more
  // (the old vdom-desync freeze is gone now that nothing mutates #mainContainer
  // by hand).
  this._enabled = false;
  // Retire the debounced pageState snapshot: from here on it must speak for THIS
  // screen, not for whatever was on it before the post was opened.
  //
  // docs/easy-reading.md used to claim the exit suppression was structurally correct
  // because settledPageState is already 3 here and never advances again. That holds
  // if the article settled at least once while it was open — and the auto page-down
  // loop makes that the exception, not the rule: it repaints every ~30-40ms, so the
  // 50ms settle timer is re-armed continuously and NEVER fires for the whole article
  // (long posts = more page-downs = more likely). settledPageState then still holds
  // the LIST(2) value from before we entered, and the first quiet moment after this
  // exit — the ^L repaint below — settles to 3 and looks exactly like a fresh
  // "list -> article" edge, so _onPageStateSettled turns easy reading straight back
  // on. The user sees the F8 land on the post's last page and freeze there: easy
  // reading re-accumulates from the bottom page, whose footer already reads 100%, so
  // no further PageDown is ever sent. That is the 「F8 切原生卡在最後一頁」 report
  // (easyReading.exit → easyReading.enter 100ms later).
  this._termBuf.syncSettledPageState();
  // Remember which post we are leaving behind, so the settle re-entry route can tell a
  // genuinely different post from a native Home back to this one's line 1.
  this._nativeArticleKey = this._articleKey;
  this._core.switchToEasyReadingMode();
  // --- everything below must run AFTER switchToEasyReadingMode: it transitively
  // calls leaveCurrentPost(), which re-arms ignoreOneUpdate.
  //
  // startedEasyReading means "a post is open IN EASY READING". Its only clear site is
  // _applyRowState, reachable only through _onChanged, which early-returns while
  // disabled — so without this line it stays true forever and
  // list_session._engageEligible() (which reads it) never lets the list easy reading
  // engage again: the "半永久原生模式" report.
  this.startedEasyReading = false;
  // See _resetPagingState: a leftover ignoreOneUpdate halts the next article's only
  // locally-replayed frame and there is no settle to fall back on.
  this.ignoreOneUpdate = false;
  // Local safety net for "F8 → 卡在最底部, PgUp 沒反應". switchToEasyReadingMode asks
  // PTT for a full repaint with ^L, but that is a SERVER round trip and pfterm skips
  // refreshes while the client still has keys queued (P4) — if a PageDown was still in
  // flight when the user hit the key, the DOM keeps showing the multi-thousand-row
  // accumulated page, scrolled to the bottom, until the input buffer drains. Collapse
  // it to the native 24 rows right now, locally.
  //
  // MUST go through term_buf.notify() (_forceRepaint), never view.redraw() —
  // updateCharAttr (the Big5 lead-byte pass) only runs inside notify. Also note the
  // native redraw branch guards its scroll/overlay reset with `if (useEasyReadingMode)`,
  // which is already false here, so nothing else resets the scroll position.
  if (this._view && this._view.mainDisplay)
    this._view.mainDisplay.scrollTop = 0;
  this._termBuf.easyReadingGapDetected = false;
  this._termBuf.easyReadingSeekBack = null;
  this._forceRepaint();
};

// 「這個 keydown 在好讀模式裡代表哪一顆 Ctrl 字母鍵？」回小寫字母或 null。
//
// 為什麼好讀模式要認 Alt：Alt＝PTT 的 Ctrl（見 term_keyboard），但 ^F/^B/^H 這三顆
// **不能**裸送給 server —— pmore.c#pmore_cmds 的 Ctrl('F')/Ctrl('B')/Ctrl('H')
// （pmore_cmd_pgdn／pmore_cmd_pgup；^H 到頂時由 more.c#more_cmd_prev_at_top 改讀上一篇）
// 直接移動 pmore 的頁指標，而好讀模式的狀態機自己在驅動 PageDown 累積長頁。裸送會讓
// server 的頁指標被移走而長頁不知道 ⇒ 失同步（症狀：之後翻頁跳格／重複段落）。
// 所以這三顆在好讀底下一律由本地模擬接手，Ctrl 版與 Alt 版走同一條路。
// 這與「Alt 繞過 app 的 UI 快捷鍵」不衝突：繞過的是複製／全選／貼上那種純 UI 動作，
// 不是「app 代替 PTT 管狀態」的模擬。
//
// **Alt 一律經 altRemapCharCode 還原**，不可比對 e.key：macOS 上 ⌥F/⌥B/⌥H 的 e.key
// 是 ƒ/∫/˙，比 e.key 會靜默失效（同 docs/enhanced-addon.md 的 e.code 那條）。
// 順帶：Ctrl 分支的 toLowerCase() 讓 CapsLock 開著時的 Ctrl+F（e.key === 'F'）也接得到。
export function ctrlLetterOf(e) {
  if (isAltRemapEvent(e))
    return String.fromCharCode(altRemapCharCode(e) + 96);
  if (e.ctrlKey && !e.altKey && typeof e.key === 'string' && e.key.length === 1)
    return e.key.toLowerCase();
  return null;
}

// 好讀文章裡的「搜尋」鍵要怎麼處理：'browser' | 'hint' | null（null＝照舊）。
//
// 為什麼原生 `/` 在好讀下不能用（pref 預設開＝不送 PTT）：
//   pmore 的 mf_search（pmore.c）從 **PTT 端目前頁** mf_forward(1) 起找，而好讀
//   早就自動翻到文末了 ⇒ 起點與使用者眼睛所在位置無關；找不到時 disps = maxdisps
//   （停在最後一頁）。網頁沒有 API 能開瀏覽器的尋找列，所以改成：
//   - Ctrl+F → 'browser'：不攔截、不送 PTT（^F 會移走 pmore 的頁指標，見 ctrlLetterOf
//     上方），讓瀏覽器預設行為接手——累積長頁本來就是 DOM，直接可搜。
//   - `/`    → 'hint'：吞掉並提示改用 Ctrl+F／⌘F。
// **只認真的 Ctrl**，不用 ctrlLetterOf：它把 Alt+F 也算成 f，而 Alt+F 必須保留本地
// 翻頁（Ctrl+F 讓位後翻頁的替代鍵之一）。鍵盤行為不分平台（platform.js 檔頭），Mac
// 的 Ctrl+F 也讓位，只有提示文案分 ⌘F。
// 只在好讀文章、非 functionMode 生效（呼叫端 term_view.onKeyDown 的 gate）；prompt
// 內 Ctrl+F 是編輯鍵，照送 PTT。守護 tests/unit/easy_reading_browser_find.test.js。
export function easyReadingFindKeyAction(e, prefs) {
  if (!prefs || !prefs.easyReadingBrowserFind)
    return null;
  if (typeof e.key !== 'string')
    return null;
  if (e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey && e.key.toLowerCase() === 'f')
    return 'browser';
  if (!e.ctrlKey && !e.altKey && !e.metaKey && e.key === '/')
    return 'hint';
  return null;
}

// 回傳 'browser' 代表「這個鍵交給瀏覽器」：呼叫端必須就此 return，既不 preventDefault
// 也不往下送給 PTT（見 easyReadingFindKeyAction）。
EasyReading.prototype._onKeyDown = function(e) {
  if (!this._enabled || !this.startedEasyReading)
    return;

  // The user took over: a pending AID-back scroll restore must not yank the
  // view out from under them a page later.
  if (this._pendingScrollRestore) this._diagScrollRestore('drop', { reason: 'key', key: e.key });
  this._pendingScrollRestore = null;
  if (this._scrollRestoreHold) this._endScrollRestoreHold('key');

  // 官方推文實況但好讀沒接管（文章段對不上累積頁 ⇒ term_view 照原生鏡像）：按鍵一律原生，
  // 不可以拿看不見的累積頁去捲、捲不動又 leaveCurrentPost（PTT 還在實況）。
  if (!isEasyReadingLive(this) && this._termBuf.isLiveScreenNow && this._termBuf.isLiveScreenNow())
    return;
  // 實況中下面那幾條「替使用者翻上一篇／下一篇」都不適用（live_run 不認），整段交給 _onLiveKeyDown。
  const live = isEasyReadingLive(this);
  if (this._onKeyDownProcessUI(e) === 'browser')
    return 'browser';
  if (e.defaultPrevented || live)
    return;

  var stop = false;
  if (!e.ctrlKey && !e.altKey) {
    switch (e.key) {
      case 'Backspace':
      case 'ArrowUp':
        this._send('\x1b[D\x1b[A\x1b[C');
        stop = true;
        break;
      case 'ArrowDown':
        this._send('\x1b[D\x1b[B\x1b[C');
        stop = true;
        break;
    }
  } else if (ctrlLetterOf(e) === 'h') {
    // ^H ＝ 到頂讀上一篇：more.c#more_list_nav_cmds 的 Ctrl('H') → more_cmd_prev_at_top
    // （at_top＝pmore 回報的 mf_viewedNone ⇒ READ_PREV；不在頂端時落回 pmore.c#pmore_cmds
    // 的 pmore_cmd_pgup）。走到這裡＝_onKeyDownProcessUI 已捲不動（到頂）。Ctrl 版與 Alt 版
    // 同路，理由見 ctrlLetterOf 上方。
    this._send('\x1b[D\x1b[A\x1b[C');
    stop = true;
  }
  if (stop)
    e.preventDefault();
};

// Scroll restore after an AID back run (aid_navigation): the article is re-read
// from the server, so easy reading starts at the top and grows page by page
// (nextEasyReadingRowState keeps sending PageDown until the footer reads 100%).
// The saved position is therefore only reachable once enough of the article has
// accumulated — this decides, per view update, whether we can land yet.
//
// Pure so it can be unit-tested: no DOM, no state.
export const MAX_SCROLL_RESTORE_TRIES = 120;

//
// targetTop：量到的該列頂端（px）。好讀長頁的列高不一致（行內預覽佔位盒、推文間距；
// 手機換行版面一列還會折成好幾行），lineIndex*chh 失準 ⇒ 呼叫端量 srow 節點
// （term_view.pageRowTop）；那一列還沒畫出來時是 null ＝還到不了。undefined ＝沒有
// DOM 可量，照 lineIndex*chh 算。
export function nextScrollRestoreStep({
  lineIndex, tries, chh, targetTop, scrollHeight, clientHeight, reachedPageEnd
}) {
  if (tries > MAX_SCROLL_RESTORE_TRIES) return { action: 'giveup' };
  const max = Math.max(0, scrollHeight - clientHeight);
  const target = targetTop === undefined ? lineIndex * chh : targetTop;
  if (target != null && max >= target) return { action: 'apply', scrollTop: target };
  // Whole article loaded and it still isn't that tall (window resized, images
  // collapsed, the post shrank): land as close as we can instead of hanging on.
  if (reachedPageEnd) return { action: 'apply', scrollTop: max };
  return { action: 'wait' };
}

// 導航（AID 跳文／deep link）落地在目標文章上時呼叫，補上 settle edge 給不了的那次
// 開啟。回傳是否真的開了好讀。另一個呼叫端是列表好讀自己開文的落地
// （list_session 的 enable-article-reading，reason 'listOpen'）：跳號後底列留空的
// 列表畫面會 settle 成 0，同樣讓 edge 不成立。
//
// allowRetry：來自落地 callback 時傳 true —— 判斷不過就留一個一次性旗標，由**下一
// 次** screenSettled 再試一次然後丟掉（_onScreenSettled 的 disabled 分支消費）。與
// _pendingScrollRestore 同規：這是補償而不是輪詢，落地那一刻若畫面還沒完整，通常
// 下一個 settle 就完整了；再判不過就退化成今天的行為（維持原生），不會更糟。
//
// 為什麼不會造成重複 PageDown（P4）：同一次 settle 的順序是 _onPageStateSettled →
// _onScreenSettled → CommandQueue 的 onDone（後者由 list_session._onScreenSettled
// 驅動，而 pttchrome.jsx 先建 easyReading 才建 listSession）。既有 edge 路線若成立，
// _enabled 早已是 true，nextEasyReadingExternalLanding 第一個條件就直接擋掉。
EasyReading.prototype.ensureEnabledOnArticle = function(allowRetry, reason) {
  this._pendingEnableOnArticle = false;
  if (pausedByError(this))
    return false;
  const values = readEffectivePrefs();
  const status = this._currentPageStatus();
  const ok = nextEasyReadingExternalLanding({
    pageState: this._termBuf.pageState,
    // P6：只有游標停在 (rows-1, cols-1) 的畫面才是一次完整的 server 回應。
    complete: this._termBuf.cur_y === this._termBuf.rows - 1 &&
              this._termBuf.cur_x === this._termBuf.cols - 1,
    statusStart: status ? status.rowIndexStart : null,
    enabled: this._enabled,
    enablePref: values.enableEasyReading,
    supported: this._core.connectedUrl.easyReadingSupported,
    navActive: this._navActive()
  });
  if (!ok) {
    if (allowRetry && !this._enabled) this._pendingEnableOnArticle = true;
    return false;
  }
  this._core.debugRecorder?.log('easyReading.enter', { reason: reason || 'externalLanding' });
  this.enterEasyReading();
  return this._enabled;
};

// Ask for the reading position to be restored once the article has grown enough.
// lineIndex 0 (or null) means "was at the top" — nothing to do.
EasyReading.prototype.requestScrollRestore = function(lineIndex) {
  if (!lineIndex) return;
  if (this._scrollRestoreHold) this._endScrollRestoreHold('request');
  this._pendingScrollRestore = { lineIndex: lineIndex, tries: 0 };
  this._diagScrollRestore('request', { lineIndex: lineIndex });
};

// debug 錄製檔 `easyReading.scrollRestore`：request／apply／giveup／settled。settled ＝
// 套用後隔一段時間（預覽載完、版面靜下來）實際停在哪一列 —— 與 apply 的 lineIndex
// 對照就知道偏差是「記錯」（request 就不對）還是「套用後被推走」。只記錄，不改行為。
EasyReading.prototype._diagScrollRestore = function(action, info) {
  const rec = this._core && this._core.debugRecorder;
  if (rec && rec.log) rec.log('easyReading.scrollRestore', Object.assign({ action: action }, info));
};

const SCROLL_RESTORE_SETTLED_MS = 2000;

EasyReading.prototype._diagScrollRestoreSettled = function(lineIndex) {
  const rec = this._core && this._core.debugRecorder;
  if (!rec || !rec.log) return;
  const view = this._view;
  setTimeout(() => {
    const disp = view && view.mainDisplay;
    this._diagScrollRestore('settled', {
      lineIndex: lineIndex,
      now: view && view.currentLineIndex ? view.currentLineIndex() : null,
      topText: view && view.topRowSnippet ? view.topRowSnippet() : null,
      scrollTop: disp ? Math.round(disp.scrollTop) : null,
      scrollHeight: disp ? disp.scrollHeight : null
    });
  }, SCROLL_RESTORE_SETTLED_MS);
};

// 長推文送完回到文章：落在文末（＝按 End：捲到底黏住，讀取中則反向讀取直接跳文末）。
// 與 requestScrollRestore 共用同一個 one-shot 欄位 ⇒ 離開文章／使用者按鍵接手的清除
// 點一併適用，兩者也不會同時掛著。
EasyReading.prototype.requestScrollToBottom = function() {
  if (this._scrollRestoreHold) this._endScrollRestoreHold('request');
  this._pendingScrollRestore = { bottom: true, tries: 0 };
};

// 發起還原的功能自己收回（最近讀過的「回到開頭」）：還沒落地的那次不再套用。
EasyReading.prototype.cancelScrollRestore = function(reason) {
  if (this._pendingScrollRestore) this._diagScrollRestore('drop', { reason: reason || 'cancel' });
  this._pendingScrollRestore = null;
  if (this._scrollRestoreHold) this._endScrollRestoreHold(reason || 'cancel');
};

EasyReading.prototype._advanceScrollRestore = function() {
  const pending = this._pendingScrollRestore;
  if (!pending) {
    this._reassertScrollRestore();
    return;
  }
  const disp = this._view.mainDisplay;
  if (!disp || !this._view.chh) {
    this._pendingScrollRestore = null;
    return;
  }
  pending.tries++;
  if (pending.bottom) {
    // 要等好讀真的接手、累積頁有東西了，End 的兩個動作才有對象。
    if (!this._enabled || this._functionMode || !this.startedEasyReading ||
        this._view._accEndRow == null) {
      if (pending.tries > MAX_SCROLL_RESTORE_TRIES) this._pendingScrollRestore = null;
      return;
    }
    this._pendingScrollRestore = null;
    this._stickBottom();
    this._requestReverse();
    return;
  }
  const step = nextScrollRestoreStep({
    lineIndex: pending.lineIndex,
    tries: pending.tries,
    chh: this._view.chh,
    // 兩種版面都量節點（理由見 term_view.currentLineIndex）；量不到 DOM 才是 undefined。
    targetTop: this._view.pageRowTop ? this._view.pageRowTop(pending.lineIndex) : undefined,
    scrollHeight: disp.scrollHeight,
    clientHeight: disp.clientHeight,
    reachedPageEnd: this.easyReadingReachedPageEnd
  });
  if (step.action === 'wait') return;
  if (step.action === 'apply') disp.scrollTop = step.scrollTop;
  this._pendingScrollRestore = null;
  this._diagScrollRestore(step.action, {
    lineIndex: pending.lineIndex,
    tries: pending.tries,
    target: step.scrollTop != null ? Math.round(step.scrollTop) : null,
    scrollTop: Math.round(disp.scrollTop),
    scrollHeight: disp.scrollHeight,
    clientHeight: disp.clientHeight,
    reflow: !!this._view.reflow
  });
  if (step.action === 'apply') {
    this._diagScrollRestoreSettled(pending.lineIndex);
    this._startScrollRestoreHold(pending.lineIndex);
  }
};

// ---- 落地後守位（scroll restore hold）----
// 一次性還原落地的那一刻，文章多半還在累積、行內預覽還是佔位盒，之後的版面變化會把
// 讀者從那一列推走，瀏覽器的 scroll anchoring 收不掉其中兩種：
//   1. 目標列本身是掛圖的那一列（列內比例 > 0）：比例是照「當下」列高換算的，圖載完
//      列撐高，anchoring 保住的是**像素**位移 ⇒ 視窗頂端縮回圖的上緣附近。
//   2. pageRowTop 為了量真位置把鄰塊強制渲染（renderChunksAround），文章「剛好夠長」
//      可能只是那一刻撐出來的；塊的 observer 收回之後內容變短 ⇒ scrollTop 被夾到底，
//      落在好幾列之前，內容長回來也不會自己回去。
// 所以落地後守一段時間：內容高度變了（mainContainer 的 ResizeObserver）或又併進一頁
// （_advanceScrollRestore）就重量一次目標位置，偏了才拉回（nextScrollRestoreHold）。
// 使用者一有任何輸入（鍵盤／滾輪／觸控／指標）立刻放手 —— 守位只補償版面，絕不跟人搶。
// 頁面看不見的時候不計時（沒有畫面幀、圖片也不載入，版面要回來才變），回來重新起算。
export const SCROLL_RESTORE_HOLD_MS = 10000;
const SCROLL_RESTORE_HOLD_END_EVENTS = ['keydown', 'wheel', 'touchstart', 'pointerdown'];

// 純函式：守位期間這一刻要不要把視窗拉回目標。targetTop ＝ pageRowTop 量到的目標位置
// （null ＝那一列量不到 ⇒ 不動）。1px 內視為已在原位（非整數 DPR 的 scrollTop 是小數）。
// 目標暫時捲不到（內容剛被收短）就先不動，等內容長回來的下一次通知再拉。
export function nextScrollRestoreHold({ targetTop, scrollTop, scrollHeight, clientHeight }) {
  if (targetTop == null) return { action: 'keep' };
  if (Math.abs(scrollTop - targetTop) <= 1) return { action: 'keep' };
  if (targetTop > Math.max(0, scrollHeight - clientHeight)) return { action: 'keep' };
  return { action: 'apply', scrollTop: targetTop };
}

EasyReading.prototype._startScrollRestoreHold = function(lineIndex) {
  this._endScrollRestoreHold('restart');
  const view = this._view;
  if (!view || !view.pageRowTop || typeof document === 'undefined') return;
  const hold = { lineIndex: lineIndex, ro: null, raf: 0, timer: null, onInput: null, onVisibility: null };
  hold.onInput = () => this._endScrollRestoreHold('input');
  for (const t of SCROLL_RESTORE_HOLD_END_EVENTS)
    document.addEventListener(t, hold.onInput, { capture: true, passive: true });
  if (typeof ResizeObserver === 'function' && view.mainContainer) {
    // 不在回呼裡直接量：pageRowTop 會強制渲染鄰塊（改內容高度）＝回呼裡改到自己觀察
    // 的目標 ⇒ RO 迴圈（tests/e2e/helpers/resize_observer_guard.js）。挪到下一幀、合併成一次。
    hold.ro = new ResizeObserver(() => {
      if (hold.raf) return;
      hold.raf = requestAnimationFrame(() => {
        hold.raf = 0;
        this._reassertScrollRestore();
      });
    });
    hold.ro.observe(view.mainContainer);
  }
  hold.onVisibility = () => {
    clearTimeout(hold.timer);
    if (!document.hidden)
      hold.timer = setTimeout(() => this._endScrollRestoreHold('timeout'), SCROLL_RESTORE_HOLD_MS);
  };
  document.addEventListener('visibilitychange', hold.onVisibility);
  hold.onVisibility();
  this._scrollRestoreHold = hold;
};

EasyReading.prototype._endScrollRestoreHold = function(reason) {
  const hold = this._scrollRestoreHold;
  if (!hold) return;
  this._scrollRestoreHold = null;
  for (const t of SCROLL_RESTORE_HOLD_END_EVENTS)
    document.removeEventListener(t, hold.onInput, { capture: true });
  document.removeEventListener('visibilitychange', hold.onVisibility);
  if (hold.ro) hold.ro.disconnect();
  if (hold.raf) cancelAnimationFrame(hold.raf);
  clearTimeout(hold.timer);
  if (reason !== 'restart') this._diagScrollRestore('release', { reason: reason });
};

EasyReading.prototype._reassertScrollRestore = function() {
  const hold = this._scrollRestoreHold;
  const disp = this._view && this._view.mainDisplay;
  if (!hold || !disp) return;
  const step = nextScrollRestoreHold({
    targetTop: this._view.pageRowTop(hold.lineIndex),
    scrollTop: disp.scrollTop,
    scrollHeight: disp.scrollHeight,
    clientHeight: disp.clientHeight
  });
  if (step.action !== 'apply') return;
  const from = disp.scrollTop;
  disp.scrollTop = step.scrollTop;
  this._diagScrollRestore('reassert', {
    lineIndex: hold.lineIndex,
    from: Math.round(from),
    scrollTop: Math.round(disp.scrollTop)
  });
};

// 捲動一段列數；回傳「有沒有真的還捲得動」（false ⇒ 呼叫端當作到頂/到底處理）。
//
// **下界刻意用 `mainContainer.clientHeight - chh*rows`，不要「改用捲動容器自己的
// scrollHeight - clientHeight」**（2026-09 實測後放棄的改動，勿再嘗試）：
//   * 兩者的內容項是同一個值（實測 stock-end：`mainContainer.clientHeight` 2700
//     ＝ `.main.scrollHeight` 2700），所以「佔位盒塌陷會讓它低估」對兩式**一樣**成立，
//     換公式治不了那件事。
//   * 差別只在視窗項：`.main.clientHeight` 實測 730，比 `chh*rows`（24×30＝720）多 10px。
//     ⇒ 現行下界 1980 **高於**真正的 maxScroll 1970 ⇒ 到底之後 `_scrollBy` 仍回 true。
//     換成 1969 就會在到底時回 false，於是 **Space／→／↓／Enter 會 leaveCurrentPost()
//     把文章關掉** —— 那是使用者看得到的行為改變（live e2e
//     `easy-reading.spec.js` 的「第一則推文不消失」實測被這個關掉，畫面退回看板列表）。
// 要動這個邊界請當成獨立的產品決策處理（並先補 leaveCurrentPost 的守護），
// 不要順手夾在別的修復裡。守護：tests/unit/easy_reading_logic.test.js
// 「_scrollBy 的捲動下界」。
EasyReading.prototype._scrollBy = function(lines) {
  var cont = this._view.mainDisplay;
  if (lines < 0 && cont.scrollTop == 0)
    return false;
  // 手機按鍵面板／軟鍵盤展開時 .main 變矮（term_view.reflowViewportCutPx）：視窗項跟著扣，
  // 不然下界比真正的 maxScroll 低一截 ⇒ 還沒捲到底就回 false（呼叫端當到底、關掉文章）。
  if (lines > 0 && cont.scrollTop >=
    this._view.mainContainer.clientHeight -
      (this._view.chh * this._termBuf.rows - (this._view.reflowViewportCutPx || 0)))
    return false;
  cont.scrollTop += this._view.chh * lines;
  return true;
};

EasyReading.prototype._scrollTop = function() {
  this._view.mainDisplay.scrollTop = 0;
  return true;
};

EasyReading.prototype._scrollBottom = function() {
  this._view.mainDisplay.scrollTop = this._view.mainDisplay.scrollHeight;
  return true;
};

// End：捲到底並黏住，之後才載入長高的行內預覽不會把文末推出視窗（bottom_stick.js）。
EasyReading.prototype._stickBottom = function() {
  const view = this._view;
  if (!this._bottomStick && view.mainDisplay && view.mainContainer)
    this._bottomStick = createBottomStick({
      scroller: view.mainDisplay, content: view.mainContainer
    });
  if (!this._bottomStick) return this._scrollBottom();
  this._bottomStick.engage();
  return true;
};

// 不再黏在文末：讀者按了別的鍵，或從按鍵以外的入口把畫面捲走（「到頂」、點 App Bar 標題；
// 點的是工具列／App Bar，不在捲動容器裡 ⇒ bottom_stick 自己的 touchstart 放手聽不到）。
EasyReading.prototype.releaseBottomStick = function() {
  if (this._bottomStick) this._bottomStick.release();
};

// 好讀累積頁正在接官方推文實況嗎（term_view._accumulateLive 接管中）。
// 寫成接 er 的函式而不是只靠 method：呼叫端（App.onFunctionKey、按鍵測試的假 this）不一定是
// 完整的 EasyReading。
export function isEasyReadingLive(er) {
  return !!(er && er._enabled && !er._functionMode && er._view &&
    typeof er._view.isLiveReading === 'function' && er._view.isLiveReading());
}

// 實況中的按鍵（見 _onKeyDownProcessUI 的呼叫點）。表見 docs/easy-reading.md「實況模式」。
//   捲動鍵（↑↓ PgUp PgDn 空白 ⏎ j k Home End…）  只捲好讀長頁，一個 byte 都不送
//   ←                                              送 q 離開實況（live_run 不認 ←；q 才是離開，
//                                                  好讀裡 ← 一向是「離開文章」）
//   X x % q Q                                       先切原生鏡像再送（留言 prompt／回列表要畫出來）
//   其他單字元（B T M S…）                         照送，畫面留在好讀（狀態列由底部 footer 鏡像）
EasyReading.prototype._onLiveKeyDown = function(e) {
  let stop = false;
  if (!e.ctrlKey && !e.altKey) {
    switch (e.key) {
      case 'PageUp':
      case 'Backspace':
        this._scrollBy(-this._turnPageLines);
        stop = true;
        break;
      case 'PageDown':
      case ' ':
      case 'ArrowRight':
        this._scrollBy(this._turnPageLines);
        stop = true;
        break;
      case 'ArrowUp':
      case 'k':
        this._scrollBy(-1);
        stop = true;
        break;
      case 'ArrowDown':
      case 'Enter':
      case 'j':
        this._scrollBy(1);
        stop = true;
        break;
      case 'Home':
      case '0':
      case 'g':
        this._scrollTop();
        stop = true;
        break;
      case 'End':
      case '$':
      case 'G':
        this._stickBottom();
        stop = true;
        break;
      case 'Tab':
        stop = true;
        break;
      case 'ArrowLeft':
        this._enterFunctionMode();
        this._core.view._send('q');
        stop = true;
        break;
      default:
        if (e.key.length === 1 && liveKeyMirrors(e.key))
          this._enterFunctionMode();
        break;
    }
  } else if (ctrlLetterOf(e) === 'f') {
    this._scrollBy(this._turnPageLines);
    stop = true;
  } else if (ctrlLetterOf(e) === 'b') {
    this._scrollBy(-this._turnPageLines);
    stop = true;
  }
  if (stop)
    e.preventDefault();
};

// 前進鍵（Space／→／t／↓／Enter）捲不動時：讀完才離開文章、把鍵放給 PTT；回傳是否吞鍵。
//
// 捲不動不等於讀到底：累積頁比視窗矮（剛開文只載了第一頁、手機 reflowViewportCutPx）時
// _scrollBy 恆回 false。這時 pmore 還沒 mf_viewedAll，pmore.c#pmore_cmd_space／_right／
// _thread_next／_down 只會在**同一篇**往下翻（PMORE_UINAV_FORWARDPAGE／FORWARDLINE），
// 不是離開 ⇒ 若照樣 leaveCurrentPost，下一張續頁會 rebuild（文章開頭消失），放出去的鍵
// 還會疊在在途的自動 PageDown 上（P4）。⇒ 狀態列明確 < 100% 就吞鍵，交給自動翻頁。
// 狀態列認不出（pagePercent 拿不到）⇒ 維持原生行為（離開＋放鍵）。
EasyReading.prototype._leaveOrHoldForward = function() {
  const status = this._currentPageStatus();
  if (status && status.pagePercent != null && status.pagePercent < 100)
    return true;
  this.leaveCurrentPost();
  return false;
};

EasyReading.prototype._onKeyDownProcessUI = function(e) {
  var stop = false;
  // 讀者按了別的鍵（捲動、翻頁、進 prompt…）⇒ 不再黏在文末。
  if (this._bottomStick && !(e.key === 'End' || e.key === '$' || e.key === 'G'))
    this.releaseBottomStick();
  // Configurable "switch to native at bottom" key (default End; $/G kept as fixed
  // vi aliases). When the pref is off we don't preventDefault, so the key falls
  // through to the native terminal (term_view.onKeyDown continues past us).
  if (!e.ctrlKey && !e.altKey) {
    const prefs = readEffectivePrefs();
    if (prefs.easyReadingEndSwitchNative &&
        (e.key === prefs.easyReadingEndSwitchKey || e.key === '$' || e.key === 'G')) {
      this.switchToNativeAtBottom();
      e.preventDefault();
      return;
    }
  }
  const findAction = easyReadingFindKeyAction(e, readEffectivePrefs());
  if (findAction === 'browser')
    return 'browser';
  if (findAction === 'hint') {
    if (this._view.flashListHint)
      this._view.flashListHint(
        String(i18n('hint_easyReadingUseBrowserFind') || '').replace('%s', findShortcutLabel()),
        4000);
    e.preventDefault();
    return;
  }
  // 官方推文實況：live_run 只認 q（離開）、X／%（留言）、B／T／M／S（鈴聲、調時），其他鍵
  // 一律忽略（844e8d0 版是「任意鍵離開」）⇒ 不能走下面那些「捲不動就 leaveCurrentPost＋送給
  // PTT 翻文」的分支，否則好讀以為換了文章、PTT 卻還在實況。捲動鍵只捲長頁。
  if (isEasyReadingLive(this))
    return this._onLiveKeyDown(e);
  if (!e.ctrlKey && !e.altKey) {
    switch (e.key) {
      case 'Backspace':
        stop = this._scrollBy(-this._turnPageLines);
        if (!stop)
          this.leaveCurrentPost();
        break;
      case 'ArrowRight':
      case ' ':
      case 't':
        stop = this._scrollBy(this._turnPageLines);
        if (!stop)
          stop = this._leaveOrHoldForward();
        break;
      case 'PageUp':
        this._scrollBy(-this._turnPageLines);
        stop = true;
        break;
      case 'PageDown':
        // Can't scroll any further AND the article isn't fully loaded ⇒ the auto-paging
        // transaction is stuck, and PgDn would silently do nothing (the reported
        // symptom). Kick it. See _kickPageDown.
        if (!this._scrollBy(this._turnPageLines))
          this._kickPageDown();
        stop = true;
        break;
      case 'ArrowLeft':
        this.stopEasyReading();
        break;
      case 'ArrowUp':
        stop = this._scrollBy(-1);
        if (!stop)
          this.leaveCurrentPost();
        break;
      case 'Enter':
      case 'ArrowDown':
        stop = this._scrollBy(1);
        if (!stop)
          stop = this._leaveOrHoldForward();
        break;
      case 'k':
        this._scrollBy(-1);
        stop = true;
        break;
      case 'j':
        this._scrollBy(1);
        stop = true;
        break;
      case 'Home':
      case '0':
      case 'g':
        stop = this._scrollTop();
        break;
      // "Switch to native at bottom" is handled at the top of this function
      // (configurable key + on/off pref). When that did NOT fire (pref off, or the
      // pressed key isn't the configured switch key), End/$/G still jump to the
      // article bottom — but stay in easy reading, like the official term. Symmetric
      // with Home/0/g (_scrollTop).
      case 'End':
      case '$':
      case 'G':
        stop = this._stickBottom();
        // 還在讀取中 ⇒ 反向讀取：直接跳到文末、往上讀（docs/easy-reading.md
        // 「反向讀取」）。已讀完就只是上面那一行的捲到底。
        this._requestReverse();
        break;
      case 'Tab':
        stop = true;
        break;
      default:
        if ("abf=+-[]ABF".indexOf(e.key) >= 0) {
          this.leaveCurrentPost();
          break;
        }
        // Any other key falls through to native PTT and may open an in-post prompt /
        // menu / editor (r 回應、X/% 推文、y 收暫存檔、h 說明、o 選項、p 播放、\ 色彩、
        // / 搜尋、; 指定頁、: 指定行、# 文章代碼、s 切換看板、數字 指定頁、左右捲 ,.<>…).
        // Switch to functionMode so we mirror whatever PTT draws LIVE (no hardcoded
        // overlay, no per-prompt parsing); do NOT preventDefault — the key still reaches
        // PTT. Exit is content-judged on settle (_evalFunctionModeExit).
        //
        // NOTE: there used to be a `"123456789hops;,./\\H#OP:<>"` swallow list here (an
        // upstream pre-functionMode leftover, robertabcd b346f46) that preventDefault'd
        // all those pmore function keys to a no-op, because the old self-drawn long page
        // had no way to show the native in-place menu they open and would cover it. With
        // functionMode that's solved — those keys now fall through here like any other.
        // Removed so 說明(h)/選單/搜尋/指定頁… work again. See docs/easy-reading.md.
        if (e.key.length === 1) {
          this._enterFunctionMode();
        }
        break;
    }
  } else if (ctrlLetterOf(e) !== null) {
    // Ctrl 版與 Alt 版走同一條路，理由見 ctrlLetterOf 上方。
    switch (ctrlLetterOf(e)) {
      case 'f':
        this._scrollBy(this._turnPageLines);
        stop = true;
        break;
      case 'b':
        this._scrollBy(-this._turnPageLines);
        stop = true;
        break;
      case 'h':
        stop = this._scrollBy(-this._turnPageLines);
        if (!stop)
          this.leaveCurrentPost();
        break;
      default:
        // 符號鍵本次不納入 Alt remap，所以這裡仍比對 e.key（Alt 給不出它們）。
        if ("@^_?".indexOf(e.key) >= 0) {
          stop = true;
          break;
        }
    }
  }
  if (stop)
    e.preventDefault();
};

// 好讀長頁裡的滑鼠點擊。文章模式現在只有一種滑鼠動作：左側帶＝離開。
//
// 舊版還依 mouseCursor 分派 PageUp/PageDown/Home/End/`[`/`]`/`=`/重新整理，但那些
// 區域在重新設計後已經不存在（滾輪與鍵盤仍可翻頁；好讀長頁本來就交給瀏覽器捲動）。
//
// **刻意不 preventDefault**：讓上層 App.onMouse_click 的 ACT_EXIT_ARTICLE 真的把
// 左方向鍵送出去，server 端才會真的離開文章 —— 這裡只負責先把好讀狀態機收掉。
EasyReading.prototype._onMouseClick = function(e) {
  if (!this._enabled || !this.startedEasyReading)
    return;
  // `buf.mouseAction` 是**刻意**的單一真相源：純函式決策層 mouse_regions.js 算出動作
  // 後寫進 termBuf，所有消費端（這裡、App.onMouse_click、底色）讀同一格。契約見
  // docs/mouse.md —— 這裡不要自己另算一份區域判斷。
  if (this._termBuf.mouseAction !== ACT_EXIT_ARTICLE)
    return;
  // 官方推文實況：離開帶送 q（live_run 不認 ←），先切原生鏡像，回到列表由 settle 收尾。
  if (isEasyReadingLive(this)) {
    e.preventDefault();
    this._enterFunctionMode();
    this._core.view._send('q');
    return;
  }
  this.stopEasyReading();
};
