// List easy reading v4 — the pure decision layer (this file, top half) and the
// ListSession owner class (bottom half, added in M6).
//
// Three principles (docs/easy-reading-list.md; blueprint was docs/handoff):
//   A. Content classification: the settle event only decides WHEN to evaluate;
//      WHAT the screen is comes from content predicates (screen fingerprints,
//      docs/pttbbs-screen-protocol.md §3/§5) — never from timing heuristics.
//   B. Explicit state machine: transitionListSession is the single source of
//      truth for mode changes; render/keyboard read the resulting state instead
//      of guessing from pageState.
//   C. Serialized commands: machine keys go through CommandQueue one in-flight
//      at a time (pttbbs typeahead skips repaints when keys race — protocol §2).
// Misclassification always degrades toward NATIVE (functionMode mirrors the raw
// screen), never toward a stale buffer.
import { isHiddenListText, isFollowOnlyHidden } from './list_row_filter';
import {
  parseListAuthor,
  parseListTitle,
  pageArticleNums,
  parseListArticleNumLoose,
  parseListArticleNum,
  isPinnedListRow,
  isDeletedListRow,
  rowToText,
  parseListTitleRaw,
  isMaskedListSubject,
  subjectOfListRow,
  subjectOfListText,
  LIST_AUTHOR_COL_START,
  LIST_AUTHOR_COL_END,
} from './comment_parse';
import { clickableColStart } from './mouse_regions';
import {
  parseStatusRow,
  isMoviePromptRow,
  parseListRow,
  u2b,
  ansiHalfColorConv,
  normalizePasteText
} from './string_util';
import {
  keyEventToBytes,
  altRemapCharCode,
  isAltRemapEvent,
  isBrowserClipboardEvent
} from './term_keyboard';
import { decideUserBytes, PASS, SWALLOW } from './list_user_bytes';
import { TypeAhead, TYPE_AHEAD_DROPPED_HINT } from './list_type_ahead';
// 列表游標的**身分**錨定（作者＋主題）。檔名帶 long_push 是因為長推文先需要它，
// 內容是通用的純邏輯：「crs_ln 是純行號、同編號 ≠ 同一篇」對每一條跳號腿都成立。
import { listRowIdentity, checkCursorAnchor, anchorMatchCount, neighborsAgree, subjectMatches } from './long_push_anchor';
import {
  topPosFromScrollTop,
  anchorScrollTop,
  revealScrollTop,
  revealPlan,
  maxScrollTopFor,
  isRowVisible,
  landingTopPos,
  listReservePx,
  shiftOnlyDelta
} from './list_scroll';
import { LEFT_ARROW } from './function_key_plan';
import { readEffectivePrefs } from './pref_storage';
import { canQueueListClick, pendingClickDecision } from './list_pending_click';
import { HINT_ERROR } from './status_hint';
import { openPromptText, openPromptHint } from './open_prompt';
import {
  BOARD_LIST,
  FAVOURITE,
  MENU_TITLES,
  boardNameFromKey,
  parseBoardKey,
  rowHasAnyTitle,
  rowHasTitle,
  TITLE_ROW_UNICOLOR_COLS
} from './screen_titles';
import { isArchiveYearsScreen, isArticleListFooter, isSubListFooter } from './screen_captions';
import { recordFor, listRecordMatches } from './reading_record';
import { markReadPromptShown } from './mark_read_prompt';
import { postInfoAnswer } from './aid_navigation';
import { KEY_DISMISS } from './screen_dismiss';
import { LIST_ENGINE_SHARED } from './list_engine_shared';
import { holdWireWhile } from './wire_lease';
import {
  windowVisibleSequence,
  LIST_HEADER_ROWS,
} from './list_window';
import {
  defineOwnedRenderMode,
  OWNER_ARTICLE_LIST,
  isBoardListCommandKind
} from './list_render_owner';

// 兩次導覽操作間隔小於這個值就算「連發」（按住鍵的 OS 自動重複約 30/s、滾輪一次
// 一頁的連續刻度也在這個量級）⇒ 該次 reveal 退成 instant，見 list_scroll.revealPlan。
// e.repeat 抓得到「自動重複的第一發」（初次延遲約 500ms，落在這個視窗外），這一支
// 則補上沒有 repeat 旗標的來源（滾輪、貼上的 bytes、使用者自己連按）。
const NAV_BURST_MS = 250;

// 使用者要求減少動態效果時，程式化捲動一律 instant（作業系統／瀏覽器的無障礙
// 設定）。matchMedia 在 node 測試環境不存在 ⇒ 沒有就當作沒開。
function prefersReducedMotion() {
  return !!(
    typeof window !== 'undefined' &&
    window.matchMedia &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

// ---------------------------------------------------------------------------
// Screen classification (pure)
// ---------------------------------------------------------------------------

// 板名／看板身分鍵的解析在 screen_titles.js（parseBoardName／parseBoardKey），
// re-export 給既有呼叫端。
export { parseBoardName, parseBoardKey, boardNameFromKey } from './screen_titles';

// Classify one settled screen from plain facts. facts = {
//   rowTexts:  string[] (getRowText for every row),
//   curX, curY: settle cursor park position (term_buf settleSnapshot),
//   rows:      row count,
//   row0Reversed, row2Reversed: bool (caller runs buf.isUnicolor — kept out of
//              here so the classifier stays free of TermBuf),
// } → { kind: 'clean-list'|'article'|'menu'|'prompt'|'transient', boardName }
//   boardName ＝ screen_titles.parseBoardKey（身分鍵，不一定是真板名）
//
// clean-list fingerprint (protocol doc §3/§5, all five must hold):
//   row0 reversed title with a parsable board key (parseBoardKey), row2 reversed header with
//   「編號」, ≥3 parsable article numbers in the entry area (or the board-tail
//   short-page rule below), the cursor parked in the entry area at col ≤ 1,
//   and the bottom feeter caption is an article list (isArticleListFooter).
// Deliberately NOT parseListRow — that matches the BOARD MENU footer (v3 trap #3).
// feeter 文字對 mbbsd/read.c#i_read 的 READ_REDRAW 分支（pttbbs @ c1ff72df）：
//   vs_footer(" 文章選讀 ", " (y)回應(X)推文(^X)轉錄 …")   一般看板
//   vs_footer(" 鴻雁往返 ", " (R/y)回信 (x)站內轉寄 …")     currstat == RMAIL
// 新版（CONFIRMED 讀碼 @ piaip.newui read.c#i_read_caption）拆成 文章列表／系列文章／
// 文摘列表 與 信件列表；
// caption 集合收在 screen_captions.js。只認文章列表 caption 正好把信箱擋在外面
// （信箱不得 engage 列表好讀）。
// row2 表頭來自 bbs.c 的 vbarf(ANSI_REVERSE "   編號    %s 作  者       文  章  標  題\t人氣:%d ")，
// 其中 %s 是 日 期／價 格（LISTMODE），所以只認「編號」最穩。
export function classifyListScreen(facts) {
  const { rowTexts, curX, curY, rows, row0Reversed, row2Reversed } = facts;
  const lastRowText = rowTexts[rows - 1] || '';
  const boardName = parseBoardKey(rowTexts[0]);

  if (
    row0Reversed &&
    boardName != null &&
    row2Reversed &&
    (rowTexts[2] || '').indexOf('編號') >= 0 &&
    isArticleListFooter(lastRowText) &&
    curY >= 3 &&
    curY <= rows - 2 &&
    curX <= 1
  ) {
    const nums = pageArticleNums(rowTexts, curY);
    let count = 0;
    for (let i = 3; i <= rows - 2; ++i) if (nums[i] != null) ++count;
    if (count >= 3) return { kind: 'clean-list', boardName };
    // 板尾短頁（2026-07-11 錄製檔誤降級）：最後一頁可能只剩 1-2 列編號文章
    // （舊全形 ● 游標蓋掉最高位時連 parseListArticleNum 都是 null，只有 loose 可讀；
    //   新半形 > 游標不蓋數字，strict/loose 同值——但 loose 仍須 strip '>'）
    // ＋置底文＋空白列，湊不滿 3 列 → 永遠 transient → 板尾任何無主 settle 都
    // 降級 functionMode 且無法自癒。放寬條件（半繪防護仍在）：游標列本身必須
    // 是列表形列，且 entry 區每個非空列都是列表形（編號/置底/刪除），至少一列。
    const listShapedRow = i =>
      nums[i] != null ||
      isPinnedListRow(rowTexts[i]) ||
      isDeletedListRow(rowTexts[i]) ||
      (i === curY && parseListArticleNumLoose(rowTexts[i]) != null);
    if ((rowTexts[curY] || '').trim() && listShapedRow(curY)) {
      let shaped = 0;
      let foreign = false;
      for (let i = 3; i <= rows - 2; ++i) {
        if (!(rowTexts[i] || '').trim()) continue;
        if (listShapedRow(i)) ++shaped;
        else foreign = true;
      }
      if (!foreign && shaped >= 1) return { kind: 'clean-list', boardName };
    }
  }

  // Article (pmore): the bottom status row 「瀏覽 第 x/y 頁 …」 is decisive.
  if (parseStatusRow(lastRowText)) return { kind: 'article', boardName };
  // ASCII 動畫的第一頁：底列是「要開始播放嗎？ [Y/n]」取代狀態列，一樣是開好的文章
  // （見 string_util.isMoviePromptRow）。會對 'article' 送鍵的只有進板畫面那兩條
  // （board_note_skip、aid_navigation 的 dismiss），而進板畫面是 PMORE_AUTO_EXIT，
  // 有動畫就直接自動播放、不畫這一列（pmore.c `promptend == PMORE_AUTO_EXIT`）。
  if (isMoviePromptRow(lastRowText)) return { kind: 'article', boardName };

  // Menus: top-level 【主功能表】/【分類看板】/【精華文章】 titles, or the
  // board-MENU footer parseListRow matches (the thing clean-list must NOT use).
  const row0 = rowTexts[0] || '';
  // 【看板列表】/【我的最愛】: the landing screens of a ← leave-board when the
  // board was entered from a board list / favourites (not an `s` jump) — must
  // classify as menu or the leave transaction's expect never completes
  // (timeout → probe → visible degrade: the「退到看板列表卡住」bug, v5/M4).
  if (
    rowHasAnyTitle(row0, MENU_TITLES) ||
    rowHasTitle(row0, BOARD_LIST) ||
    rowHasTitle(row0, FAVOURITE) ||
    parseListRow(lastRowText)
  ) {
    return { kind: 'menu', boardName };
  }

  // Prompt: the server parked the cursor on the bottom row = it is waiting for
  // input there (protocol §5) — search prompts, jump-to-number, y/N questions.
  if (curY === rows - 1) return { kind: 'prompt', boardName };

  return { kind: 'transient', boardName };
}

// 「跳號落點」的文章列表：舊版 server 跳號（`N⏎`）後底列留空、`^L` 也補不回來
// （協定 §4 ✚）⇒ term_buf 判 pageState 0，classifyListScreen 判 transient。畫面
// 其餘部分就是一張完整列表。給文章好讀的 auto-enable 用：列表停在這張畫面再
// Enter，文章是踩 settled 0→3 進來的，要靠它認出「0 其實是列表」。
// 指紋刻意比 clean-list 只少 footer 一項，且**要求底列全空**：文章中途的 0 dip
// （footer 半畫）row0 不會有反白《板名》、row2 不會有反白「編號」表頭。
// facts 形狀同 classifyListScreen。
export function isJumpParkedListScreen(facts) {
  const { rowTexts, curX, curY, rows, row0Reversed, row2Reversed } = facts;
  if (!row0Reversed || !row2Reversed) return false;
  if (parseBoardKey(rowTexts[0]) == null) return false;
  if ((rowTexts[2] || '').indexOf('編號') < 0) return false;
  if ((rowTexts[rows - 1] || '').trim()) return false;
  if (curY < 3 || curY > rows - 2 || curX > 1) return false;
  const row = rowTexts[curY] || '';
  return parseListArticleNumLoose(row) != null || isPinnedListRow(row);
}

// 停在文章列表上：乾淨的列表，或舊版跳號後底列留空的那一張。facts 形狀同上。
export function isArticleListLanding(facts) {
  return !!facts && (facts.kind === 'clean-list' || (!!facts.rowTexts && isJumpParkedListScreen(facts)));
}

// Classify one settle window's dirty-row burst (term_buf settleSnapshot
// .changedRows — the rows the SERVER wrote during the quiet period). This is a
// fast-path HINT only: completion decisions always use the final screen
// predicate above (classifyListScreen), never the burst shape — WS proxy
// coalescing can merge responses (protocol §4, §6 unknown).
//   cursor-move:  exactly the old+new cursor rows, all inside the entry area.
//   page-turn:    move(3,0)+clrtobot repaint — rows 3..rows-1 all dirty, the
//                 row0-2 header untouched.
//   full-repaint: clear() — header dirty too, whole screen covered.
export function classifyListBurst({ changedRows, curY, rows }) {
  if (!changedRows || changedRows.size === 0) return 'other';
  const has = r => changedRows.has(r);
  const headerTouched = has(0) || has(1) || has(2);

  let entryFull = true;
  for (let r = 3; r <= rows - 1; ++r) {
    if (!has(r)) {
      entryFull = false;
      break;
    }
  }
  if (!headerTouched && entryFull) return 'page-turn';

  if (headerTouched && entryFull && has(0) && has(1) && has(2)) {
    let all = true;
    for (let r = 0; r <= rows - 1; ++r) {
      if (!has(r)) {
        all = false;
        break;
      }
    }
    if (all) return 'full-repaint';
  }

  if (changedRows.size <= 2) {
    let inEntry = true;
    changedRows.forEach(r => {
      if (r < 3 || r > rows - 2) inEntry = false;
    });
    if (inEntry && curY >= 3 && curY <= rows - 2) return 'cursor-move';
  }

  return 'other';
}

// T4 non-solicited message fingerprint (v5/M4; protocol §9 CONFIRMED): a
// waterball is outmsg writing ONLY the bottom row (one row up when
// msg_occupied>0), the row starting at column 0 with ★<sender>
// (chat.c#format_msg_alert; ◆ is vmsg, not a waterball). A system broadcast
// (ipc.c: outmsg(b->text)) has no marker at all ⇒ not recognised. The caller
// must already have excluded in-flight transactions — this only inspects the
// settle's dirty-row shape and content. Used to pick the banner wording when
// the active-state catch-all degrades to native.
export function isWaterballSettle({ changedRows, rowTexts, rows }) {
  if (!changedRows || changedRows.size === 0 || changedRows.size > 2)
    return false;
  let bottomOnly = true;
  let marker = false;
  changedRows.forEach(r => {
    if (r < rows - 2) bottomOnly = false;
    else if (/^★\S/.test(rowTexts[r] || '')) marker = true;
  });
  return bottomOnly && marker;
}

// Does this frame's entry area hold at least one NUMBERED article row?
// 錨定式 prefetch 的每一條腿都要一個序號當錨（bufferEdgeNum 給的序號，jump 過去），所以
// 一幀「只有置底文／空白」的 clean-list（getkeep 落點剛好在板尾 ⇒ readdoent 只
// 畫得出那幾列置底就 clrtobot，實錄 20260820-015809）雖然通過板尾短頁放寬規則
// （不變量 3a），卻 seed 不出任何錨點：_startFill/_maybeFill/_maybeDemand/
// _requestEnd 全部在 base==null 靜默 return，導覽鍵只能在那兩三列裡原地打轉
// ＝永久卡死。⇒ 不變量 17：這種幀不得驅動 seed/rebuild/resume。
export function hasNumberedEntryRow(facts) {
  const nums = (facts && facts.nums) || [];
  for (let r = 3; r <= (facts.rows || 0) - 2; ++r) if (nums[r] != null) return true;
  return false;
}

// 這份清單的編號空間：'select' ＝搜尋結果（MODE_SELECT）、文摘（MODE_DIGEST）或封存文章，
// 'plain' ＝完整列表。依底列 caption（read.c#i_read_caption）。舊版 caption 一律
// 「文章選讀」分不出來 ⇒ 當 plain（已知限制，同 screen_refresh）。
export function listModeOf(facts) {
  const rows = (facts && (facts.rows || (facts.rowTexts || []).length)) || 0;
  const last = (facts && facts.rowTexts && facts.rowTexts[rows - 1]) || '';
  return isSubListFooter(last) ? 'select' : 'plain';
}

// ---------------------------------------------------------------------------
// State machine (pure reducer)
// ---------------------------------------------------------------------------

// States: idle → active ⇄ functionMode; active → opening → suspended → active.
//   idle:         not engaged (native render, native keys).
//   active:       buffer render (accumulated listLines), local navigation.
//   functionMode: whole-screen native LIVE mirror, ALL keys pass through —
//                 the catch-all self-heal target for anything unexpected.
//   opening:      frozen render while the serialized open-article commands run.
//   suspended:    an article is open (article easy reading or native renders);
//                 the accumulated buffer is kept for restore.
//
// Events (plain data; the session precomputes every boolean so this table is
// exhaustively unit-enumerable):
//   { type:'settle', kind, boardNameMatch, inFlightKind,
//     landedNumInBuffer, engageEligible, holdReason, withinResumeGrace }
//   { type:'key', keyClass: 'nav'|'open'|'open-pinned'|'other' }
//   { type:'resume-probe', ... }（同 settle 的欄位；靜置探針量當下畫面合成）
//   { type:'pref-off' } | { type:'open-timeout' }
//
// holdReason（functionMode 的停泊理由，取代舊的 boolean _nativeHold）：
//   'passthrough' 非白名單鍵／自癒降級的原生小旅行 —— 操作做完後由靜置探針
//                 （resume-probe）自動切回好讀。
//   'external'    aid_navigation／long_push 的多步序列把我們停泊在這裡 ——
//                 **永不自動解除**（不變量 N1）：序列途中會經過大量 clean-list
//                 幀，命令與命令之間 inFlightKind 也會是 null，自動回復會把
//                 別人的序列從中間截斷。
//   null          沒有停泊（frozen 交易借用 functionMode 吸收 settle）。
//
// Returns { next, actions[] } — action names are interpreted by ListSession.
// Misroutes always fall toward functionMode/native (principle: self-heal).
export function transitionListSession(state, event) {
  const stay = { next: state, actions: [] };

  if (event.type === 'pref-off') {
    return state === 'idle' ? stay : { next: 'idle', actions: ['cleanup'] };
  }

  switch (state) {
    case 'idle': {
      if (
        event.type === 'settle' &&
        event.kind === 'clean-list' &&
        event.engageEligible &&
        // 無編號列的幀 seed 不出錨點（不變量 17）：停在原生，等下一幀再 engage。
        event.hasNumberedRow
      ) {
        return { next: 'active', actions: ['seed', 'start-fill'] };
      }
      return stay;
    }

    case 'active': {
      if (event.type === 'settle') {
        switch (event.kind) {
          case 'clean-list':
            // 無編號列（getkeep 落在板尾 ⇒ 只剩置底文的短頁，不變量 17）：這一幀
            // 帶不進任何序號，rebuild 只會把 buffer 清成無錨點的死局。板名相同就
            // 續用現有 buffer；板名不同則連舊 buffer 都不能當畫面 → 顯性降級原生。
            if (!event.hasNumberedRow)
              return event.boardNameMatch
                ? stay
                : { next: 'functionMode', actions: ['enter-function-mode'] };
            // Accumulation already happened in redraw; a board switch (s-jump,
            // MODE_SELECT filtered list) rebuilds to stop number aliasing.
            return event.boardNameMatch
              ? { next: 'active', actions: ['continue-fill'] }
              : { next: 'active', actions: ['rebuild'] };
          case 'article':
            // Hand off to article easy reading (its own settled 2→3 edge fires
            // independently — zero new coupling; without it the native article
            // renders).
            return { next: 'suspended', actions: ['handoff-article'] };
          case 'menu':
            // A settled menu = we left the board. Exit directly: routing it
            // through functionMode (the old catch-all) needs ANOTHER settle to
            // reach idle, and a static menu screen never produces one — the ←
            // 離板 response can interleave with an in-flight prefetch's jump
            // repaint (jump settle → resume bounce → menu settle lands here),
            // wedging functionMode forever (live soak).
            return { next: 'idle', actions: ['cleanup'] };
          default:
            // prompt/transient: explainable while a serialized command is
            // mid-flight (a slow multi-write response can settle half-painted),
            // OR when this very settle was consumed by the command that just
            // completed on it (inFlightKind already null post-account; a
            // board-tail edge probe's completion frame is transient — jump
            // park keeps the bottom row empty, protocol §4✚/§6. Miss counts
            // too: its onFail already handles the degrade — a catch-all here
            // would double it). Otherwise catch-all self-heal to the native
            // mirror (waterball, 動態看板, misclassification — everything
            // lands here). `withinResumeGrace` 是第三個豁免（不變量 N4）：剛從
            // 原生自動回到好讀的那一瞬間，server 的殘餘幀（半繪／prompt 收尾）
            // 還在路上，打到這裡就是「剛回好讀又被 banner 踢回原生」。與
            // `consumed` 的放寬（不變量 3c）同型，是必要條件不是保險。
            return event.inFlightKind || event.consumed || event.withinResumeGrace
              ? stay
              : { next: 'functionMode', actions: ['enter-function-mode'] };
        }
      }
      if (event.type === 'key') {
        switch (event.keyClass) {
          case 'nav':
            return { next: 'active', actions: ['move-selection'] };
          case 'open':
            return { next: 'opening', actions: ['begin-open'] };
          case 'open-pinned':
            // Pinned rows have no number to jump to; the serialized-safe path
            // is End (last page, deterministic regardless of new arrivals) →
            // locate the target pinned row by CONTENT on the settled screen →
            // arrow steps → Enter (see _beginOpenPinned).
            return { next: 'opening', actions: ['begin-open-pinned'] };
          case 'leave':
            // ←/q/e: leave-board as a serialized TRANSACTION over the frozen
            // snapshot (v5: no native flash) — the response settle routes
            // through functionMode's own table (menu → cleanup, clean-list →
            // resume: MODE_SELECT exit / thread hops land back on a list).
            return { next: 'functionMode', actions: ['begin-leave'] };
          case 'passthrough':
            // One-key native passthrough (2026-07-10, T3 airlock 退役): any
            // non-whitelisted key switches to native in ONE press. The caller
            // (_beginNativePassthrough) runs the optional cursor-sync leg and
            // the actual enter-function-mode + key send — the reducer only
            // moves the state so in-flight settles are absorbed and other keys
            // are swallowed while the sync leg is on the wire.
            return { next: 'functionMode', actions: [] };
          case 'native-inplace':
            // A 類鍵（原地重繪，見 INPLACE_KEYS）：**全程不切原生**。借用
            // functionMode 吸收在途 settle／吞鍵，但 render 維持 frozen
            //（'state=functionMode ∧ render=frozen' 是既有的合法組合），落地由
            // _enqueueInplaceKey 的 expect 判定後 _resumeInPlace 直接回 buffer。
            return { next: 'functionMode', actions: [] };
          case 'transact':
            // A locally-collected parameter transaction commits (number jump):
            // the caller runs the specific begin* right after this dispatch.
            return { next: 'functionMode', actions: [] };
          default:
            return stay;
        }
      }
      return stay;
    }

    case 'functionMode': {
      // 靜置探針：非導覽操作做完了 ⇒ 自動切回好讀（本功能的主體）。事件由
      // ListSession._tryResumeProbe 在「畫面與使用者都靜止 RESUME_QUIET_MS」之後
      // 量當下畫面合成，這裡只做純粹的枚舉判斷。三個洞各自對應一個條件：
      //   洞 1 PTT 還在等輸入 → kind === 'clean-list'（其中的 curX <= 1，見 N9）
      //   洞 2 命令還在線上   → !inFlightKind
      //   洞 3 一個回應 settle 兩次 → 靜置時間（由呼叫端把關，這裡收不到未靜置的探針）
      if (event.type === 'resume-probe') {
        if (event.holdReason !== 'passthrough') return stay; // N1
        if (event.inFlightKind) return stay;
        if (event.kind !== 'clean-list') return stay;
        if (!event.hasNumberedRow) return stay; // 不變量 17
        if (!event.engageEligible) return stay;
        // _enterFunctionMode 依不變量 15 清過 _boardName ⇒ B 類實務上一律 rebuild；
        // 那是對的（原生鍵可以改寫清單內容與編號空間）。快路徑留給保住板名的
        // 凍結交易（L1 的 native-inplace 走自己的 _resumeInPlace，不經這裡）。
        return event.landedNumInBuffer && event.boardNameMatch
          ? { next: 'active', actions: ['resume-buffer'] }
          : { next: 'active', actions: ['resume-buffer', 'rebuild'] };
      }
      if (event.type === 'settle') {
        switch (event.kind) {
          case 'clean-list':
            // A serialized transaction (sync leg / leave / jump) is mid-flight:
            // its own jump-landing settle must not bounce us back to active —
            // keep mirroring until it completes (the completing settle reads
            // inFlightKind null and resumes with the LANDED cursor).
            if (event.inFlightKind) return stay;
            // 停泊中（2026-07-10 起的黏性原生）：clean-list settle **本身**不解除
            // hold。'external' 永遠不解除（N1）；'passthrough' 由靜置探針
            // （resume-probe）解除 —— 不在這裡直接彈回的理由是 §3.4 洞 3：一個
            // 回應可能 settle 兩次，第一個 settle 內容已新、游標還停在舊位置，
            // 在它上面 resume 會採用到錯的落點（游標跳列）。
            if (event.holdReason) return stay;
            // 無編號列的落點無法 resume/rebuild（不變量 17）：繼續鏡像原生，
            // 使用者原生翻一頁就會拿到有序號的幀再恢復好讀。
            if (!event.hasNumberedRow) return stay;
            // Content-decided exit. If the landed cursor row is an article we
            // already hold AND we are on the same board, the page overwrite (in
            // redraw) is enough; otherwise rebuild from the current page
            // (covers `s` board jumps and `/` MODE_SELECT number aliasing).
            // NOTE: entering functionMode via enter-function-mode（airlock/
            // 自癒/降級）clears _boardName at the ACTION layer
            // (_enterFunctionMode) — a native excursion always lands on the
            // rebuild branch here. Only frozen transactions (relative/leave/
            // mark) that keep _boardName can take the fast resume-only path.
            return event.landedNumInBuffer && event.boardNameMatch
              ? { next: 'active', actions: ['resume-buffer'] }
              : { next: 'active', actions: ['resume-buffer', 'rebuild'] };
          case 'article':
            // 外部序列（AID 跳文／長推文）的命令還在線上時，文章幀是**別人送的鍵**
            // 的遲到回應，不是使用者開了文章：好讀自動翻頁的最後一個 PageUp/PageDown
            // 與序列第一個鍵同時在線上（超長文的背景載入一跑好幾秒，點 AID 幾乎
            // 必撞）。handoff-article 會 queue.flush() ⇒ 序列第一步就被 onFlushed
            // 殺掉（三次跳文全死在這裡）。
            // 與下面 menu 的守門同型：等序列自己收尾（最後那個文章 settle 的
            // inFlightKind 已是 null，照常 handoff）。
            if (event.inFlightKind && event.holdReason === 'external') return stay;
            // User opened an article natively while mirrored.
            return { next: 'suspended', actions: ['handoff-article'] };
          case 'menu':
            // A serialized transaction is mid-flight and its route goes THROUGH
            // menus: AidNavigation's escape preamble presses ← up to 主功能表
            // before it may send `s <board>` (old more.c gated s on currstat == READING;
            // upstream binds it in bbs.c#read_post_cmds → select_board_to_read,
            // so 站內信 needs the detour). cleanup() calls
            // queue.flush() → the in-flight command's onFlushed → the whole AID
            // sequence dies on its own first step. Same shape as the clean-list
            // guard above: wait for the transaction to conclude.
            if (event.inFlightKind) return stay;
            // Left the board: clean up entirely, back to native life.
            return { next: 'idle', actions: ['cleanup'] };
          default:
            return stay; // prompt/transient: keep mirroring (like native)
        }
      }
      return stay; // keys never route here — the keyboard hook is off in native
    }

    case 'opening': {
      if (event.type === 'settle') {
        // clean-list settles mid-open (jump prompt echoes, the cursor landing
        // on the target) are consumed by the CommandQueue expects — the reducer
        // just waits for the article.
        // enable-article-reading：這篇是我們自己開的，不能只靠文章好讀的
        // settled 2→3 edge —— 舊版 server 跳號後底列留空（協定 §4 ✚），
        // 列表若在那張畫面靜置（MODE_SELECT 搜尋結果太短、補頁鏈停在
        // `N\r\f`），settled 就是 0，文章踩 0→3 進來永遠不開好讀。
        if (event.kind === 'article') {
          return { next: 'suspended', actions: ['handoff-article', 'enable-article-reading'] };
        }
        return stay;
      }
      if (event.type === 'open-timeout') {
        // Self-heal: abandon the open, mirror whatever the server shows.
        return { next: 'functionMode', actions: ['enter-function-mode'] };
      }
      // Serialization: user keys are swallowed while the open commands are in
      // flight (sub-second; the timeout above self-heals a wedged open).
      if (event.type === 'key') return stay;
      return stay;
    }

    case 'suspended': {
      if (event.type === 'settle') {
        switch (event.kind) {
          case 'clean-list':
            // Back from the article: the server repaints the full list on
            // article exit (READ_REDRAW) with its own getkeep window. Adopt its
            // CURSOR (push counts on the repainted page refresh via the redraw
            // merge) but **not** its window top — 退文不得動捲動錨（不變量 N6）。
            // 文章期間視口不在 DOM 上 ⇒ 錨與緩衝原封不動（不變量 6c），使用者
            // 捲到哪裡、回來就該還在哪裡。舊行為（採用 server 落點的視窗頂列）
            // 把畫面釘回 read.c 的分頁：把某篇捲到視口最下面、進去再退出，那篇
            // 會跳回畫面中間。
            // Same rule as functionMode: landed outside the buffer (pinned
            // cursor parses null num) or board changed → rebuild（畫面本來就要
            // 換一份，那時重新錨定才是對的）。
            // 退文落點只剩置底文時同樣不能 re-seed（不變量 17）：停在原生鏡像
            //（_handoffArticle 已把 renderMode 設 native），等下一幀。
            if (!event.hasNumberedRow) return stay;
            return event.landedNumInBuffer && event.boardNameMatch
              ? { next: 'active', actions: ['resume-in-place'] }
              : { next: 'active', actions: ['resume-buffer', 'rebuild'] };
          case 'menu':
            // Same in-flight guard as functionMode's menu branch: an AID escape
            // preamble routes through menus and cleanup()'s queue.flush() would
            // kill it mid-sequence.
            if (event.inFlightKind) return stay;
            return { next: 'idle', actions: ['cleanup'] };
          default:
            return stay; // article page turns / prompts inside the article
        }
      }
      return stay;
    }

    default:
      return stay;
  }
}

// ---------------------------------------------------------------------------
// Accumulation / selection primitives (pure, ported from the v3 wip branch)
// ---------------------------------------------------------------------------

// Pure list-buffer accumulation core (no DOM / no TermChar). A board page contributes
// `entries`: { num:int|null, key:string|null, row:any }. Numbered rows (num!=null) are
// written into `numMap` keyed by article number, OVERWRITING any existing entry — so a
// re-painted page's live changes (推文數, `v` 已讀標記) replace the stale clone. Number-
// less ★pinned rows go into `pinnedMap` keyed by their TITLE slice (`key`) — NOT the
// whole row text: the push-count column of a pinned row changes live, and a text-keyed
// map would then grow a duplicate row (v3 design bug 5a). Mutates the maps in place.
export function mergeListPage(numMap, pinnedMap, entries) {
  for (let i = 0; i < entries.length; ++i) {
    const e = entries[i];
    if (e.num != null) numMap.set(e.num, e.row);
    else if (e.key != null) pinnedMap.set(e.key, e.row);
  }
}

// Pure flatten of the accumulated maps into parallel render arrays. Numbered rows ASCEND
// by article number (oldest→newest, matching native top→bottom); ★pinned rows follow at
// the very bottom in insertion order (they sit below the newest article on the board, so
// scrolling toward older content naturally moves the selection away from them). Returns
// { lines, nums } parallel arrays; nums is null for the pinned tail rows.
export function flattenListBuffer(numMap, pinnedMap) {
  const sortedNums = Array.from(numMap.keys()).sort((a, b) => a - b);
  const lines = [];
  const nums = [];
  for (let i = 0; i < sortedNums.length; ++i) {
    lines.push(numMap.get(sortedNums[i]));
    nums.push(sortedNums[i]);
  }
  pinnedMap.forEach(function(row) {
    lines.push(row);
    nums.push(null);
  });
  return { lines, nums };
}

// ---- last-read row styling (normalize-on-store / decorate-on-render) -------
// pttbbs 真實邏輯（mbbsd/bbs.c#readdoent 的 currtitle 比對）：last-read 高亮是「標題比對」——
// 讀完文章時 currtitle = subject(title)（bbs.c#read_post `STRLCPY(currtitle, subject(fhdr->title))`，去 Re:/Fw: 前綴），列表上
// 每一列凡 subject_ex(ent->title) == currtitle 就把 mark 起到行尾塗
// ANSI_COLOR(1;3c)，c 依該列自身 title_type：□=1紅 R:=3黃 轉=6青 鎖／隱=5紫 ˇ=2綠
// （bbs.c#readdoent）。所以【同主題多列同時亮是正常行為】，且高亮不含作者欄——
// 作者亮白(1;37)是 isonline（作者在線上，bbs.c#readdoent query_online），與 last-read 無關。
// 實錄驗證：debug 20260717-224420 t=1937（296/298 同紅、289 isonline 亮白）。
// client 模型：map 永遠存 CLEAN（去色）列；session 記 _lastReadTitle（subject
// 正規化字串），render 時對每列比對 subject，命中就以該列自身 mark 的顏色重繪。
// 欄位切分（normalize 的處置，cell 索引）：
//   [0,8)   序號 ─────── 清
//   [8,12)  mark+推文數 ─ 豁免（綠/黃/爆是該欄自己的合法顏色）
//   [12,17) 日期 ─────── 清
//   [17,29) 作者 ─────── 豁免：此區的亮色【只可能】是 isonline（readdoent 在作者
//           前後各包一次 ANSI_COLOR(1)/ANSI_RESET，bbs.c#readdoent），last-read 從
//           mark 才起塗（同函式 currtitle 比對段）→ 這裡沒有 last-read 的色要 strip。曾一併清掉
//           而 paintLastReadListRow 又只重畫 [29,) → 進文章再退回，該列作者永久
//           變灰＝看起來下線（實測 + 錄製 20260725-153131 t=2869：server 明明仍送
//           `ESC[1;37m<author>`）。
//   [29,)   標題 ─────── 清（render 時由 paintLastReadListRow 重畫）
const LASTREAD_EXEMPT_START = 8;
const LASTREAD_EXEMPT_END = 12;

// Detection is attribute-based: a non-blank bold cell in the title region (past
// the author column) carrying one of the five last-read title colors
// (□紅/R:黃/轉青/鎖紫/ˇ綠, readdoent's 1;3c). Returns true on hit; the caller
// normalizes the row and teaches the session the row's SUBJECT. Bold colored
// text never appears in a list row's title region except for the last-read
// marker: "爆"/push-counts live in cols [8,12) (before the region), TN_ANNOUNCE
// is bold WHITE (fg 7, not in the set), and a deleted row's title carries no
// color. A miss keeps today's behavior (fail-safe).
const LASTREAD_TITLE_FGS = [1, 2, 3, 5, 6];
export function isLastReadStyledListRow(row) {
  for (let i = LIST_AUTHOR_COL_END; i < row.length; ++i) {
    const c = row[i];
    if (!c || c.ch === ' ' || !c.bright || c.bg !== 0) continue;
    if (LASTREAD_TITLE_FGS.indexOf(c.fg) >= 0) return c.fg;
  }
  return 0;
}

// subjectOfListText / subjectOfListRow moved to comment_parse (pure layer): the
// long-push cursor anchor needs the same key and must not pull this DOM-coupled
// module in. Re-exported here so the existing consumers (term_view, the
// accumulate tests, aid_navigation) keep their import site unchanged.
export { subjectOfListRow, subjectOfListText };

const LIST_MARK_FG = { 'R': 3, '轉': 6, '鎖': 5, '隱': 5, 'ˇ': 2 };

// Which 1;3c color THIS row's last-read highlight uses — from its own type mark
// (readdoent's title_type switch): R:=3黃 轉=6青 鎖／隱=5紫 ˇ=2綠, default □=1紅.
export function listRowMarkFg(row) {
  const t = parseListTitleRaw(rowToText(row));
  if (!t) return 1;
  const key = t.charAt(0) === 'R' && t.charAt(1) === ':' ? 'R' : t.charAt(0);
  return LIST_MARK_FG[key] || 1;
}

// Strip the last-read styling back to a plain row (default attrs) — called on the
// accumulate-time clone only when detection hit. Two column ranges are exempt (see
// the field map above): the push-count columns and the author column, whose colors
// belong to the row itself (推文數 / isonline), not to the last-read highlight.
// Direct field writes, not resetAttr(): the accumulate unit fixtures use
// plain-object cells.
export function normalizeLastReadListRow(row) {
  for (let i = 0; i < row.length; ++i) {
    if (i >= LASTREAD_EXEMPT_START && i < LASTREAD_EXEMPT_END) continue;
    if (i >= LIST_AUTHOR_COL_START && i < LIST_AUTHOR_COL_END) continue;
    const c = row[i];
    c.fg = 7;
    c.bg = 0;
    c.bright = false;
    c.blink = false;
    c.underLine = false;
    c.invert = false;
  }
}

// Inverse of normalizeLastReadListRow: re-paint the server's last-read styling
// on a render-time clone — mark + title (col LIST_AUTHOR_COL_END →) bold in the
// row's own mark color, author column untouched (readdoent paints from the mark
// only; a bright author is isonline, which the stored row keeps verbatim thanks
// to normalize's author exemption).
export function paintLastReadListRow(row, fg) {
  if (fg == null) fg = listRowMarkFg(row);
  for (let i = LIST_AUTHOR_COL_END; i < row.length; ++i) {
    const c = row[i];
    if (!c) continue;
    c.bright = true;
    c.bg = 0;
    c.fg = fg;
  }
}

// Pure "stop prefetching?" decision. We page until enough VISIBLE (non-blacklisted)
// rows are accumulated (`target`), but cap total pages (`maxPages`) so a board with a
// high blacklist hit rate can't page forever. End-of-board (cursor didn't move on a
// page command) is detected separately by the queue expect and is authoritative.
export function shouldStopListPrefetch({ visibleCount, target, pageCount, maxPages }) {
  return visibleCount >= target || pageCount >= maxPages;
}

// Pure selection movement over the VISIBLE (rendered, non-hidden) rows. `visibleIndices`
// is the ascending list of absolute listLines indices that survive the blacklist drop;
// `currentAbs` is the currently-selected absolute index (may be -1/stale). Returns the
// new absolute index after moving `delta` visible steps, clamped to the ends. When the
// current selection is not itself visible (e.g. it got blacklisted) we snap to the
// nearest visible row in the direction of travel before stepping. Returns -1 only when
// there are no visible rows at all.
export function moveListSelection(visibleIndices, currentAbs, delta) {
  if (!visibleIndices.length) return -1;
  let pos = visibleIndices.indexOf(currentAbs);
  if (pos === -1) {
    // The current selection was dropped (e.g. it just got blacklisted). Find the
    // insertion point: `idx` = first visible row whose absolute index is > currentAbs
    // (== count of visible rows strictly before it). A single step then lands on the
    // visible neighbour in the direction of travel — moving down → first row below,
    // moving up → last row above — and that snap consumes one unit of `delta`.
    let idx = 0;
    while (idx < visibleIndices.length && visibleIndices[idx] < currentAbs) idx++;
    if (delta > 0) {
      pos = idx;
      delta -= 1;
    } else if (delta < 0) {
      pos = idx - 1;
      delta += 1;
    } else pos = idx < visibleIndices.length ? idx : idx - 1;
  }
  let next = pos + delta;
  if (next < 0) next = 0;
  if (next > visibleIndices.length - 1) next = visibleIndices.length - 1;
  return visibleIndices[next];
}

// ---------------------------------------------------------------------------
// ListSession — the single owner (class half; pure layer above)
// ---------------------------------------------------------------------------

// Initial background fill is capped LOW: the window render is cheap, but every
// prefetch is still two server roundtrips — 2-3 pages cover the first screens;
// demand fetches the rest as the user actually navigates.
const FILL_MAX_PAGES = 3;
// Total-row cap: bounds the map / flatten / visibleListIndices cost. The end
// FARTHEST from the selection is evicted; demand re-fetches it later.
export const MAX_LIST_ROWS = 300;
// Last line of defense against a freeze with no exit at all: a no-progress
// backstop for the frozen render (_armFrozenWatchdog). Re-armed on
// every completed leg, so this is "nothing has advanced for 2.5s", NOT a cap on
// a whole multi-leg transaction (_beginOpenPinned can run a dozen legs).
const FROZEN_WATCHDOG_MS = 2500;
// 在飛那一步自帶長預算時（_frozenStepBudgetMs）後盾跟著撐長，但不超過這個絕對上限
// （＝佇列預設的 hard timeout）：預算再離譜也不能變成永久凍結＋吞鍵。
const FROZEN_WATCHDOG_MAX_MS = 10000;
// Fast-fail budgets for the serialized machine keys. PTT answers in ~90ms and
// term_buf needs another SETTLE_MS (50ms) to settle, so anything past ~250ms of
// silence is already abnormal: ask the deterministic question (the queue's
// zero-side-effect \f probe) instead of sitting on a second-scale timeout with
// the list render frozen. 寧可降級回原生，不要凍畫面空等（實測
// open-jump 空等 4002ms）.
const CMD_PROBE_AFTER_MS = 250; // soft: triggers the probe, never a failure
const CMD_PROBE_WINDOW_MS = 600; // how long the probed full frame gets
const CMD_HARD_MS = 1200; // absolute cap from send (never re-armed)
// Background prefetch legs: slightly wider (they hold nothing hostage) but
// still far under the queue's 10s default.
const PREFETCH_HARD_MS = 1500;
// native-key / native-paste deliberately keep a LONG window: they do not freeze
// anything (the native mirror is already on screen) and their only job is to
// hold functionMode's settle absorption until their own response lands. Cutting
// it short ends the absorption early = the state churn they were introduced to
// stop (see _beginPassthroughBytes).
const NATIVE_PASSTHROUGH_MS = 3000;
// 「非導覽操作完成後自動切回好讀」的兩個時間常數（pref enableListNativeAutoResume）。
//
// RESUME_QUIET_MS **不是體感旋鈕**，別拿它調手感。它只堵一個判定漏洞：一個回應的
// 「內容視窗」與「游標 park 視窗」跨過 SETTLE_MS 的間隔時會 **settle 兩次**
// （term_buf.js 的 settle 註解寫明），第一個 settle 的內容已經是新清單、游標卻還
// 停在舊位置 —— 那種幀完全可能通過 clean-list 指紋，在它上面 resume 就會採用到錯
// 的落點（游標跳到別列）。所以要等「畫面真的不動了」而不是「使用者不動了」，時鐘
// 從 max(最後一次 server 活動, 最後一次使用者送 byte) 起算。值直接沿用
// CMD_PROBE_AFTER_MS（PTT 約 90ms 回應 + settle 50ms ⇒ 250ms 靜默已屬異常），
// 不另開一個沒有來源的數字。
const RESUME_QUIET_MS = CMD_PROBE_AFTER_MS;
// 回到 active 之後的寬限窗（不變量 N4）：緊接著的殘餘半繪／prompt 幀不得打到
// active 的 catch-all，否則就是「剛回好讀又被 banner 踢回原生」。
const RESUME_GRACE_MS = 400;
// A 類鍵＝**原地重繪、清單內容與編號空間不變**的非白名單鍵。枚舉即合約
// （不變量 N5，來源是 mbbsd/read.c#i_read_key 的 case 表，pttbbs @ c1ff72df）：
//   thread() → new_ln → cursor_pos()：  =  \  ]  +  [  -  <  ,  .  >
//   search_read(READ_PREV/NEXT)：       {  }
//   ToggleTagItem → crs_ln++ + PARTUPDATE： t
// 它們不開 prompt、不進子畫面，所以走「凍結交易」（送真鍵 → 等真回應 → 採用真
// 落點）全程不切原生 —— 反覆按 [ ] 不再閃動，也不必丟 cache 重抓（不變量 15 的
// 理由只對「會改寫清單」的 B 類成立）。
// **Ctrl-C（ClearTagList）刻意不在這一組**：它是 FULLUPDATE 但只重畫當前那一頁，
// 緩衝裡其他頁的 tag 標記會殘留 ⇒ 走 B 類（切原生，回來 rebuild）。Ctrl 組合本來
// 就在 _classifyKey 的 e.ctrlKey 分支先被判成 passthrough，這裡只是說明理由。
const INPLACE_KEYS = '=\\]+[-<,.>{}t';

// 切原生時提示語的尾巴。自動回復開著＝「做完就回來」；關掉＝維持舊措辭（那時
// 行為也真的是舊的）。**留著舊措辭比沒提示更糟**，所以每一處切原生的 hint 都走
// 這一支，不要再各自寫死字串。
// 畫面上的列表快照（term_view._listWindowLines）裡編號 num 那一列的身分；沒有／讀不出 ⇒ null。
function shownIdentityOf(shown, num) {
  for (let i = 0; i < shown.length; ++i) {
    const text = shown[i] ? rowToText(shown[i]) : '';
    if (parseListArticleNum(text) === num) return listRowIdentity(text);
  }
  return null;
}

function nativeResumeHint() {
  return readEffectivePrefs().enableListNativeAutoResume
    ? '（操作完成後自動恢復好讀）'
    : '（開啟文章或離開看板後恢復好讀）';
}
// 看板列表按 `v` ＝ b_mark_read_unread（mbbsd/bbs.c#b_mark_read_unread，cmd 表 bbs_cmd_mark_read）：畫面下方跳出 getdata
// prompt「設定所有文章 (U)未讀 (V)已讀 (W)前已讀後未讀 (Q)取消？[Q] 」。
// b_lines = t_lines-1 ⇒ 24 列終端時 prompt 畫在 **row 22**（不是最後一列），所以
// 判定要掃整個畫面、不能只看底列（指紋與「設為全部已讀」共用 mark_read_prompt.js）。
// W 分支拿該篇檔名時間戳當參考點，取不到就吐 vmsg 那句。詳見
// docs/pttbbs-screen-protocol.md §11.5。
const MARK_READ_REJECT = '請改用其它文章設定當參考點';
function markReadRejected(rowTexts) {
  return (rowTexts || []).some(function(t) {
    return !!t && t.indexOf(MARK_READ_REJECT) !== -1;
  });
}
// 待還原捲動錨（_pendingViewport）的壽命。涵蓋「v → w⏎ → 靜置探針（RESUME_QUIET_MS）
// → rebuild → 往上補頁」整段；過了還沒套用就放棄，免得很久以後的某次補頁突然
// 把畫面拉走。
const PENDING_VIEWPORT_MAX_MS = 10000;
// (2026-07-10) [ ] = / v / `/` 模擬交易與 T3 airlock 皆退役：非白名單鍵一律
// 走 _beginNativePassthrough（有序號選取先 sync-jump，再切原生鏡像＋代送）。

// 凍結交易在線上時的提示（wire_lease.holdWireWhile），跟 onKeyDown 吞鍵的條件與措辭相同。
export function listWireHint(s) {
  if (!s || s._renderMode !== 'frozen') return null;
  if (s.state === 'opening') return '好讀列表：開啟文章中，請稍候…';
  return s.state === 'functionMode' ? '好讀列表：指令處理中，請稍候…' : null;
}

// Owner of list easy reading. Subscribes to term_buf 'screenSettled' and runs:
//   settle → snapshot+facts → queue.onSettle (command completion first)
//          → event booleans → transitionListSession → execute actions.
// Owns: state, the selection (by article NUMBER, stable across prepends), the
// board name (aliasing guard), and listRenderMode ('native' | 'buffer' |
// 'frozen' — redraw/onKeyDown key off it, never off pageState). That flag is
// SHARED with the board-list session, so it is reached through the ownership
// layer in js/list_render_owner.js rather than written directly.
export function ListSession(core, view, termBuf, queue) {
  this._core = core;
  this._view = view;
  this._termBuf = termBuf;
  this._queue = queue;

  this.state = 'idle';
  this._renderMode = 'native';
  this._typeAhead = new TypeAhead();
  this._boardName = null;
  this._selectedNum = null; // numbered selection (article number)
  // Article number WE opened (set in _beginOpen). Unlike _selectedNum this is
  // never a stale echo of a cursor that moved natively — see currentAnchor.
  this._openedNum = null;
  this._selectedPinnedKey = null; // pinned-row selection (title key)
  this._topNum = null; // 捲動錨：視口頂端那一列的文章編號
  // 視口頂端是置底列（無編號）時的錨。與 _topNum 互斥，同 _selectedPinnedKey。
  this._topPinnedKey = null;
  // 待還原的捲動錨（閱讀進度）：由閱讀紀錄（reading_record.end → requestViewportRestore）
  // 或「身後的列表」（rebuild 時 takeBehindList）放進來；回好讀的 rebuild 驗證過才套用，
  // 而不是採用 PTT 分頁的視窗頂端。
  // { topNum, topPinnedKey, scrollFrac, boardName, mode, cursorNum, matchBoardOnly, at } / null。
  // 見 _adoptPendingViewport / _tryApplyPendingViewport、docs/reading-record.md。
  this._pendingViewport = null;
  // 採用原生落點時那一頁的最後一列（{ num, pinnedKey }）。下一次 applyScrollAfterRender
  // 用 landingTopPos 把視口調到游標可見（手機卡片一屏放不下原生一頁）後清掉。
  this._landingFit = null;
  this._fillTarget = 0;
  this._fillPages = 0;
  this._edgeUp = false;
  this._edgeDown = false;
  this._openAfterJump = false; // 見 _openWaitsForJump
  this._stallUp = false;
  this._stallDown = false;
  // Contiguity-prune pivot override while a far jump is in flight (End/Home):
  // the jump's landing page is DISCONTIGUOUS with the buffer by design, and the
  // prune must keep the TARGET segment, not the one the cursor came from.
  // undefined = no override (prune around the selection).
  this._prunePivotOverride = undefined;
  // Prefetch chain: after a completed same-direction prefetch page command the
  // server cursor position is KNOWN (the landed row) — the next prefetch may
  // skip the anchor-jump leg and send PgUp/PgDn directly (halving the
  // round-trips). ANY other server interaction invalidates the knowledge →
  // _breakChain() at every such point (flush callers, other enqueues, settles
  // with no in-flight command, buffer rebuilds). null = must anchor.
  this._chainState = null; // { dir: -1|1, lastLanded: number }
  // Last KNOWN server cursor article number (v5 speed fix): local T1 nav never
  // moves the real cursor, so after any landing that parked it on a known
  // number (seed/re-seed/resume facts, prefetch landings, relative resume)
  // a cursor-relative transaction ([ ] = / v) whose selection ALREADY equals
  // it can skip the sync-jump leg — one round-trip instead of two. null =
  // unknown (native excursion / probe timeout / article) → always sync first.
  this._serverNum = null;
  // SUBJECT of the last-read article (pttbbs currtitle mirror; see the
  // last-read styling block). Taught two ways: frame-taught when accumulate
  // spots a server-styled row (covers native excursions / search jumps), and
  // actively on our own serialized open (the client KNOWS what it just opened
  // — closes the partial-frame detection hole). Render paints EVERY row whose
  // subjectOfListRow matches, each in its own mark color. null = unknown;
  // reset only on cleanup — currtitle is per-login global on the server, so
  // seed/rebuild/board changes keep it (frames re-teach on any drift).
  this._lastReadTitle = null;
  // (2026-07-10) T3 airlock（同鍵二連擊）與 T2 mark/search 模擬皆退役：非白名單
  // 鍵一律走 _beginNativePassthrough（sync → 切原生 → 代送），單按即生效。
  // Sticky native excursion，兩種語意（reducer 透過 _settleEvent.holdReason 讀）：
  //   'passthrough' 非白名單鍵／自癒降級 —— 操作做完後由靜置探針自動回好讀
  //   'external'    aid_navigation／long_push 的多步序列停泊 —— **永不自動解除**
  //   null          沒有停泊
  // 兩者一定要分開：把黏性直接拿掉會靜默弄壞 deep link 與長推文（它們要的是
  // 「在我這條序列跑完之前你不准自己彈回 buffer、不准自己排命令」）。
  this._holdReason = null;
  // 靜置探針的 timer handle 與它的兩個時鐘來源（見 RESUME_QUIET_MS）。
  // _lastServerActivityAt 只在 settle 上更新（settle 本身就是「server 活動後靜止
  // SETTLE_MS」）——**不要**去 term_buf 另外開 hook，那會踩到不變量 2/2b。
  this._resumeProbe = null;
  this._lastServerActivityAt = 0;
  this._lastUserByteAt = 0;
  // 最近一次回到 active 的時刻（RESUME_GRACE_MS 的起點，不變量 N4）。
  this._resumedAt = 0;
  // MODE_SELECT (`/` filtered list) sub-state: its article-number space is
  // independent from the main list (protocol §8) — entering/leaving forces a
  // rebuild (via _boardName=null) so numbers never alias.
  this._selectMode = false;
  // Absolute frozen-render backstop (see _armFrozenWatchdog). null = disarmed.
  this._frozenWatchdog = null;
  // 這一次凍結裡在飛的那一步自帶的預算（hard + probe 窗，ms；0 ＝沒有）。比
  // FROZEN_WATCHDOG_MS 長的步驟（落地交易裡的進板／搜尋）由它撐長後盾，否則畫面
  // 會在命令自己的逾時之前就被後盾降級。每次凍結歸零。
  this._frozenStepBudgetMs = 0;
  // ---- 捲動（瀏覽器原生；我們只維護錨）----
  // 畫面是「整段序列畫進一個 overflow-y:auto 的視口」，捲動由瀏覽器負責。session
  // 這邊只保存**內容錨**：(_topNum | _topPinnedKey, _scrollFrac) ＝ 視口頂端是哪
  // 一列、那一列被捲掉幾 px。重繪前 captureScrollAnchor 從 DOM 擷取，重繪後
  // applyScrollAfterRender 還原 —— 這是不變量 6（prepend/evict 不動視窗）的
  // 原生捲動形式。
  this._scrollFrac = 0;
  // 這一幀的錨由 action 指定（開文落地／End/Home／re-seed），不從 DOM 擷取。
  this._anchorOverride = false;
  // 待消費的「把某一列帶進視口」：{ pos, block, behavior }，見 _scheduleReveal。
  this._pendingReveal = null;
  // scroll 事件的 rAF 合併 handle，與上一次讀到的 scrollTop（推導捲動方向用）。
  this._scrollRaf = null;
  this._lastScrollTop = 0;
  // 進行中的平滑捲動：{ num, key, block, px, at }。目標記的是**那一列的內容
  // 身分**（序號／置底 key）而不只是像素——背景補頁會讓整段序列上下位移，px
  // 必須跟著重算，否則動畫會朝一個已經不對的地方飛（＝使用者看到的回捲）。
  // null＝沒有動畫在跑。
  this._scrollAnim = null;
  // 上一次導覽操作的時刻（連發判定，見 NAV_BURST_MS）。
  this._lastNavAt = 0;
  // _sequence() 的記憶化（見該函式）：null＝還沒算過。
  this._seqCache = null;
  // 列表忙時點的那一下（P47，js/list_pending_click.js）：{ num, identity, board, at }；null＝沒有。
  this._pendingClick = null;
  // 最近一次已經交給指令佇列的 settle（停用當下那一幀不可以推兩次，見 _driveQueue）。
  this._queuedSnap = null;

  // listRenderMode 是**共用**旗標（看板列表平滑捲動走同一個），所以透過所有權層
  // 存取：寫 buffer/frozen ＝宣告所有權，寫 native ＝只釋放自己持有的，讀 ＝別人
  // 持有時回 'native'。少了它，「進板」那一幀（我們 engage、BoardListSession 收攤）
  // 的結果會取決於兩個 settle listener 誰先跑。見 js/list_render_owner.js。
  defineOwnedRenderMode(this, termBuf, OWNER_ARTICLE_LIST);
  holdWireWhile(core, 'listSession', () => listWireHint(this));
  const self = this;
  this._settleListener = function() {
    self._onScreenSettled();
    // 忙時點的那一下（P47）：settle 是交易落地的地方；_onScreenSettled 中途 return 的分支很多，
    // 統一在它跑完之後判。
    if (self._pendingClick) self._flushPendingClick();
  };
  termBuf.addEventListener('screenSettled', this._settleListener, {
    owner: 'listSession', failures: 2,
    feature: 'enableEasyReadingList', disable: () => self._stopAfterError()
  });
  // 出錯停用之後，指令佇列照樣要有人推（AID 跳文、長推文…也在同一條佇列上，見 _driveQueue）。
  // 緊接在本體後面註冊 ⇒ 派發順序跟本體一樣。
  termBuf.addEventListener('screenSettled', function() {
    if (self._pausedByError()) self._driveQueue();
  });
}

ListSession.prototype = {
  // 兩個列表引擎逐字相同的方法（A9），見 list_engine_shared.js。
  ...LIST_ENGINE_SHARED,

  // ---- settle pipeline -----------------------------------------------------

  _onScreenSettled: function() {
    const snap = this._termBuf.settleSnapshot;
    // A settle window with ZERO server-written rows AND no server cursor move
    // is a purely local repaint — those must never drive state transitions nor
    // feed the queue's expects. A cursor-only window (cursorMoved, zero rows)
    // IS a real response tail: when a response's content window and its final
    // cursor-park escape straddle a >SETTLE_MS gap, the response settles twice
    // and the second settle carries the authoritative park position — dropping
    // it starves the queue (the offline jump-anchor wedge).
    if (
      snap &&
      snap.changedRows &&
      snap.changedRows.size === 0 &&
      !snap.cursorMoved
    )
      return;
    // 這一幀是 server 活動後的靜止點 ⇒ 自動回復的時鐘從這裡起算（洞 3）。上面
    // 那道守門已經把純本地重繪擋掉了，所以不會誤把自己的重繪當成 server 活動。
    this._lastServerActivityAt = Date.now();
    const facts = this._collectFacts(snap);
    // Pure notification (touches nothing here): landing on a list or a menu
    // means the user left the article by themselves, so aid_navigation's back
    // anchors no longer describe where they are. Deliberately BEFORE
    // queue.onSettle — while OUR sequence runs, aidNavigation.active is still
    // true at this point and the call no-ops, so only foreign settles count.
    if (this._core.aidNavigation) this._core.aidNavigation.noteSettle(facts);
    // Server activity with NO command of ours in flight = external interaction
    // (user key passthrough, server-initiated repaint): the server cursor may
    // have moved — the prefetch chain's landed position is no longer trusted.
    // Checked BEFORE onSettle so a completing command's own settle (inFlight
    // still set here) never breaks the chain it is about to extend.
    if (!this._queue.inFlightKind) this._breakChain();
    // Command completion first, so the reducer sees inFlightKind post-account
    // and a completed open/prefetch can chain its next command before we act.
    // `consumed` marks a settle OWNED by the command that just completed on it
    // (done or miss): its inFlightKind is already null here, and a completion
    // frame that isn't clean-list (board-tail probe / jump park, protocol
    // §4✚/§6) must not look ownerless to active's transient catch-all
    //（2026-07-14 錄製檔誤降級）.
    // 佇列所有權（js/list_render_owner.js）：in-flight 是看板列表 session 的命令
    // 時，判定權在它手上——這裡若照樣 onSettle，就是拿**文章列表的 facts**（沒有
    // `brd` 欄位）去跑對方的 expect，靜默判錯。反向的守門在 BoardListSession。
    const consumed = this._settleQueue(snap, facts);
    // A completed leg IS progress: re-arm the frozen backstop so it measures
    // "nothing advanced for FROZEN_WATCHDOG_MS" rather than capping a whole
    // multi-leg transaction (_beginOpenPinned's per-row steps would otherwise
    // race the cap once the per-command budgets got short).
    if (consumed === 'done' && (this._renderMode === 'frozen' || this.state === 'opening'))
      this._armFrozenWatchdog();
    this._dispatch(this._settleEvent(facts, consumed), facts);
    this._scheduleResumeProbe();
  },

  _settleQueue: function(snap, facts) {
    this._queuedSnap = snap;
    return isBoardListCommandKind(this._queue.inFlightKind) ? null : this._queue.onSettle(snap, facts);
  },

  // 出錯停用期間的 settle：只做「不屬於接管畫面」的那兩件（跳文返回堆疊的通知、推佇列），
  // 不碰狀態機。
  _driveQueue: function() {
    const snap = this._termBuf.settleSnapshot;
    if (!snap || snap === this._queuedSnap) return;
    if (snap.changedRows && snap.changedRows.size === 0 && !snap.cursorMoved) return;
    const facts = this._collectFacts(snap);
    if (this._core.aidNavigation) this._core.aidNavigation.noteSettle(facts);
    this._settleQueue(snap, facts);
  },

  // One facts object per settle: everything the classifier, the queue expects
  // and the reducer need, computed once. curX/curY come from the frozen settle
  // snapshot (the server's cursor park position for THIS response).
  _collectFacts: function(snap) {
    const buf = this._termBuf;
    const rowTexts = [];
    for (let r = 0; r < buf.rows; ++r) rowTexts.push(buf.getRowText(r, 0, buf.cols));
    const facts = {
      rowTexts: rowTexts,
      curX: snap ? snap.curX : buf.cur_x,
      curY: snap ? snap.curY : buf.cur_y,
      rows: buf.rows,
      row0Reversed: buf.isUnicolor(0, 0, TITLE_ROW_UNICOLOR_COLS),
      row2Reversed: buf.isUnicolor(2, 0, buf.cols - 10)
    };
    const cls = classifyListScreen(facts);
    facts.kind = cls.kind;
    facts.boardName = cls.boardName;
    // T4 banner wording (isWaterballSettle) reads the settle's dirty-row shape.
    facts.changedRows = snap ? snap.changedRows : null;
    facts.nums = pageArticleNums(rowTexts, facts.curY);
    facts.cursorRowNum =
      facts.curY >= 0 && facts.curY < facts.nums.length ? facts.nums[facts.curY] : null;
    return facts;
  },

  _settleEvent: function(facts, consumed) {
    return {
      type: 'settle',
      kind: facts.kind,
      boardNameMatch: facts.boardName != null && facts.boardName === this._boardName,
      inFlightKind: this._queue.inFlightKind,
      consumed: !!consumed,
      landedNumInBuffer:
        facts.cursorRowNum != null &&
        (this._termBuf.listLineNums || []).indexOf(facts.cursorRowNum) !== -1,
      holdReason: this._holdReason,
      withinResumeGrace: Date.now() - this._resumedAt < RESUME_GRACE_MS,
      hasNumberedRow: hasNumberedEntryRow(facts),
      engageEligible: this._engageEligible()
    };
  },

  // 真游標「現在」是不是在 num 那篇（可以省掉跳號同步腿）。背景補頁還在線上時一律不是：
  // 它的跳號（`<base>⏎`）與配對的翻頁都會移動真游標，_serverNum 要等它 onDone 才更新
  // ⇒ 交易若在這時拿舊值判「不用同步」，後面的 v／Q／t 就落在補頁的落點那一列。
  // 交易自己的 _forceRedraw 就可能觸發補頁（_maybeFill），所以這不是罕見的時序。
  _serverCursorAt: function(num) {
    if (num == null || num !== this._serverNum) return false;
    return (this._queue.inFlightKind || '').indexOf('prefetch') !== 0;
  },

  // pref on ∧ 終端機列數合法 ∧ the article easy reading is not mid-post
  // (startedEasyReading tracks an actually-open post; view.useEasyReadingMode
  // stays latched true between posts, so it is NOT the right guard here).
  //
  // 列數條件曾經是 `=== 24`（v1 的保守 bypass），但整條管線的幾何早就是
  // `buf.rows` 推導的（`_bodyRows() = rows - 4`＝pttbbs 的 p_lines、
  // list_render/clientToPos 同理），沒有任何對 24 的實質依賴 ⇒ 那一行只是讓
  // 設定頁的「固定字體大小」模式靜默廢掉本功能（該模式的 rows 由視窗高度反推，
  // 可視高 > 480px 就必定 > 24）。下界 24 照抄 server 端的 clamp
  // （舊版 term.c `MAX(24, MIN(100, h))`；upstream term.c#term_set_size 改用
  // VALID_TERM_ROWS，config.h MIN_TERM_ROWS=24／MAX_TERM_ROWS=150，下界不變）——比它小的列數 PTT 根本不會接受，
  // 出現就代表 buf 處於不該有的狀態，寧可不接管。
  _engageEligible: function() {
    return (
      !!readEffectivePrefs().enableEasyReadingList &&
      !this._pausedByError() &&
      this._termBuf.rows >= 24 &&
      !this._termBuf.startedEasyReading
    );
  },

  // ---- 靜置探針（非導覽操作完成 → 自動回好讀）--------------------------------

  // 探針到點：**不看事件，直接量當下畫面**（形狀同 evaluateNow）。只讀不寫
  // （不變量 N2：不送 byte、不排命令、不改錨），唯一的輸出是一個合成事件。
  _tryResumeProbe: function() {
    if (this._holdReason !== 'passthrough' || !this._autoResumeEnabled()) return;
    // 洞 3：畫面與使用者都要靜止。還沒靜置滿就補排剩下的時間（不是輪詢）。
    const quietSince = Math.max(this._lastServerActivityAt, this._lastUserByteAt);
    const waited = Date.now() - quietSince;
    if (waited < RESUME_QUIET_MS) return this._scheduleResumeProbe(RESUME_QUIET_MS - waited);
    // 洞 2：命令還在線上。它自己的回應會帶來 settle → 由那裡重排；但「PTT 完全
    // 忽略這個鍵」的情形是零 byte 零 settle，只能等命令自己 timeout ⇒ 這裡補排
    // 一次，讓 timeout 之後仍然有人來看一眼。
    if (this._queue.inFlightKind) return this._scheduleResumeProbe();
    const facts = this._collectFacts(null);
    const event = this._settleEvent(facts, null);
    event.type = 'resume-probe';
    // 內容不合格（洞 1：PTT 還在等輸入 ⇒ classifyListScreen 的 curX<=1 判掉；
    // 子畫面／編輯器根本不是 clean-list）：不再排，等下一個 settle 重新排。
    if (facts.kind !== 'clean-list') return;
    const before = this.state;
    this._dispatch(event, facts);
    // 換畫面永不靜默（不變量 N7）：使用者沒按任何鍵，畫面卻從原生換回好讀，
    // 一定要說一聲。
    if (before !== this.state && this.state === 'active' && this._view.flashListHint)
      this._view.flashListHint('操作完成，已回到好讀列表', 2000);
  },

  _dispatch: function(event, facts) {
    const r = transitionListSession(this.state, event);
    if (r.next !== this.state)
      this._core.debugRecorder?.log('listSession.transition', {
        from: this.state, event, to: r.next,
      });
    this.state = r.next;
    for (let i = 0; i < r.actions.length; ++i) {
      // 前一個動作的重畫出錯、已經停用（render_fallback）⇒ 剩下的不做，尤其是會送鍵的補頁。
      if (this._pausedByError() && event.type !== 'pref-off') return;
      this._runAction(r.actions[i], facts);
    }
  },

  _runAction: function(action, facts) {
    switch (action) {
      case 'seed':
        return this._seed(facts);
      case 'start-fill':
        return this._startFill();
      case 'continue-fill':
        return this._maybeFill();
      case 'rebuild':
        // 驗證要在 _rebuild **之前**：它自己那次重繪的 applyScrollAfterRender 就會
        // 嘗試套用待還原的錨。
        this._adoptPendingViewport(facts);
        return this._rebuild(facts);
      case 'handoff-article':
        return this._handoffArticle();
      case 'enable-article-reading': {
        // 既有 edge 路線若已開好讀，ensureEnabledOnArticle 的 enabled gate 讓這裡
        // no-op（同一次 settle 裡 _onPageStateSettled 先跑）。
        const er = this._core.easyReading;
        if (er && er.ensureEnabledOnArticle) er.ensureEnabledOnArticle(true, 'listOpen');
        return;
      }
      case 'enter-function-mode':
        return this._enterFunctionMode(facts);
      case 'resume-buffer':
        return this._resumeBuffer(facts);
      case 'resume-in-place':
        return this._resumeInPlace(facts);
      case 'cleanup':
        return this._cleanup();
      // 'move-selection' / 'begin-open*' carry key context; executed in onKeyDown.
      case 'move-selection':
      case 'begin-open':
      case 'begin-open-pinned':
        return;
      default:
        return;
    }
  },

  // ---- external entry points ------------------------------------------------

  // Pref flipped ON while the screen sits still (no settle will come): evaluate
  // the current screen as if it just settled. Also used right after connect.
  evaluateNow: function() {
    if (this.state !== 'idle') return;
    const facts = this._collectFacts(null);
    this._dispatch(this._settleEvent(facts), facts);
  },

  // An external serialized navigation (aid_navigation.js) is about to drive
  // the SHARED queue through list screens: park the session in functionMode
  // (native mirror, sticky nativeHold, queue flushed) so the reducer absorbs
  // the intermediate clean-list settles instead of resuming the buffer or
  // enqueuing its own commands mid-sequence. Must be called BEFORE the
  // external commands are enqueued (the flush here would drop them). The
  // final article settle takes the normal handoff-article path.
  //
  // opts.fromIdle：沒接管（idle）時也停泊 —— 斷線重連的回到原處（reconnect_resume）
  // 從主功能表出發，`s<板>` 落地那一幀若讓 idle 直接 seed，游標會先採用 server 的
  // 預設落點，之後序列的 `<編號>⏎` 就與本地選取對不上。停泊起來、序列收尾後由
  // 靜置探針 rebuild（驗證並套用待還原的視野），與看板錨返回同一條路。
  // 列表好讀沒開（不 eligible）就維持 idle：原生列表本來就是使用者要的畫面。
  beginExternalNavigation: function(opts) {
    if (this.state === 'idle' && !(opts && opts.fromIdle && this._engageEligible())) return;
    // 身後的列表（閱讀紀錄）：外部序列會清掉看板身分 ⇒ 之後回到列表一律 rebuild。
    // 先把使用者的視野交給閱讀紀錄，rebuild 時驗證（同板、同編號空間、游標仍在
    // 這一篇）才還原。看板身分已經被上一趟清掉（長推文探路後的第二次序幕）時保留
    // 舊的那份 —— 這時量到的是空的。
    const pos = this.readingPosition();
    if (pos && pos.board != null) recordFor(this._core).noteBehindList(pos);
    this.state = 'functionMode';
    // 'external'：**永不自動解除**（不變量 N1）。序列途中的 clean-list 幀很多，
    // 命令與命令之間 inFlightKind 也會是 null ⇒ 讓靜置探針看到就會把別人的序列
    // 從中間截斷（deep link 跳文、長推文）。
    this._enterFunctionMode(null, { hold: 'external' });
  },

  // 外部序列收尾（reading_record.releaseExternal）：停在列表上時把 'external' hold
  // 換成 'passthrough'，交回靜置探針自動回好讀（不變量 N1 不變：探針仍然不碰
  // external，只有序列的擁有者自己說「我做完了」才放開）。落在文章時 handoff
  // 已經解除 hold ⇒ 這裡什麼都不做。
  endExternalNavigation: function() {
    if (this.state !== 'functionMode' || this._holdReason !== 'external') return;
    this._holdReason = 'passthrough';
    this._diag('listSession.externalEnd', {});
    this._scheduleResumeProbe();
  },

  // 閱讀紀錄（reading_record）的列表量測：使用者現在看到的視野。
  //   { kind:'list', board, mode, topNum, topPinnedKey, scrollFrac, cursorNum }
  // 視口在 DOM 上 ⇒ 從 scrollTop 現場換算（不改任何欄位；重繪前的錨可能落後於
  // 使用者剛捲的位置）；不在（文章期間、鏡像中）⇒ session 手上的錨。
  // 沒接管（idle）時回原生列表的身分（板＋游標），讓 deep link 的返回錨找得到板。
  readingPosition: function() {
    if (this.state === 'idle') return this._nativeListRecord();
    if (this._boardName == null) return null;
    let topNum = this._topNum;
    let topPinnedKey = this._topPinnedKey;
    let frac = this._scrollFrac || 0;
    const screen = this._screen();
    if (
      this._renderMode === 'buffer' &&
      screen &&
      screen.getListScrollTop &&
      (!screen.hasListViewport || screen.hasListViewport())
    ) {
      const rowH = this._rowHeight();
      const seq = this._sequence();
      if (rowH > 0 && seq.length) {
        const t = topPosFromScrollTop({ scrollTop: screen.getListScrollTop(), rowH: rowH });
        const abs = seq[Math.max(0, Math.min(t.pos, seq.length - 1))];
        const nums = this._termBuf.listLineNums || [];
        topNum = nums[abs];
        topPinnedKey = topNum == null ? this._pinnedKeyAt(abs) : null;
        frac = Math.max(0, t.frac || 0);
      }
    }
    return {
      kind: 'list',
      board: this._boardName,
      mode: this._selectMode ? 'select' : 'plain',
      topNum: topNum == null ? null : topNum,
      topPinnedKey: topPinnedKey == null ? null : topPinnedKey,
      scrollFrac: frac,
      cursorNum:
        this.state === 'suspended' && this._openedNum != null ? this._openedNum : this._selectedNum
    };
  },

  _nativeListRecord: function() {
    const buf = this._termBuf;
    if (!buf || !buf.getRowText || !buf.isUnicolor) return null;
    const facts = this._collectFacts(null);
    if (facts.kind !== 'clean-list' || facts.boardName == null) return null;
    return {
      kind: 'list',
      board: facts.boardName,
      mode: listModeOf(facts),
      topNum: null,
      topPinnedKey: null,
      scrollFrac: 0,
      cursorNum: facts.cursorRowNum,
      native: true
    };
  },

  // 閱讀紀錄要求還原（reading_record.restoreList）。原生交易做完、回好讀的那次
  // rebuild 會驗證（_adoptPendingViewport）並等錨進緩衝才套用；已經在好讀上而且
  // 是同一份清單時直接視為已驗證。原生列表（record.native）沒有視野可還原 ——
  // pttbbs 的 getkeep 本來就把游標留在原處。
  requestViewportRestore: function(record) {
    if (!this._setPendingViewport(record)) return;
    if (
      this.state === 'active' &&
      this._renderMode === 'buffer' &&
      this._boardName === record.board
    ) {
      this._pendingViewport.adopted = true;
      this._forceRedraw();
    }
  },

  // 放進待還原錨（未驗證）。回 false ＝這份紀錄沒有可還原的視野。
  _setPendingViewport: function(record) {
    if (!record || record.native) return false;
    if (record.topNum == null && record.topPinnedKey == null) return false;
    this._pendingViewport = {
      topNum: record.topNum,
      topPinnedKey: record.topPinnedKey,
      scrollFrac: record.scrollFrac || 0,
      boardName: record.board,
      mode: record.mode || null,
      cursorNum: record.cursorNum,
      matchBoardOnly: !!record.matchBoardOnly,
      at: Date.now()
    };
    this._diag('listSession.viewportRestore', {
      action: 'saved',
      topNum: record.topNum,
      cursorNum: record.cursorNum
    });
    return true;
  },

  // Read-only snapshot of "which article is open, as a list coordinate".
  // Non-null ⇔ the post on screen was opened by OUR serialized open from a
  // board's article list (_openedNum; native excursions / article→article keys
  // clear it) ⇒ aid_navigation uses it as the proof that currstat is READING
  // when a very long post's footer cannot say so. It is NOT a back anchor: the
  // number shifts on deletion and lives in its own space inside a `/` search
  // (nav_history.js header).
  // MUST be read BEFORE beginExternalNavigation() — _enterFunctionMode() drops
  // _openedNum on entry.
  currentAnchor: function() {
    if (this._openedNum == null) return null;
    return {
      board: boardNameFromKey(this._boardName),
      num: this._openedNum,
      subject: this._lastReadTitle
    };
  },

  // 緩衝已補到板尾（手機工具列「到底」⇄「到頂」的輸入，toolbar_end_to_top.js）：列表好讀
  // 緩衝模式、_edgeDown 已確認。缺一 ⇒ false（「到底」照舊送 End）。
  tailLoaded: function() {
    return this.state === 'active' && this._renderMode === 'buffer' && !!this._edgeDown;
  },

  // The post we opened is no longer the one on screen (article→article keys,
  // which never pass a list screen — relayed by aid_navigation.noteLeftPost).
  noteLeftPost: function() {
    this._openedNum = null;
  },

  // Keyboard, called from term_view.onKeyDown ONLY while renderMode is
  // buffer/frozen (native modes never route here — full passthrough).
  onKeyDown: function(e) {
    // 使用者自己動了 ⇒ 待還原的閱讀進度作廢（不可以在他捲動之後把畫面拉回去）。
    this._dropPendingViewport('user-key');
    // Browser/app-level clipboard combos stay with the handlers right after
    // this hook (term_view: Ctrl-C copy / Ctrl-A select-all / Ctrl-Shift-V
    // paste); Alt/Meta combos are browser shortcuts. Everything ELSE — Ctrl-P
    // 發文 included — falls through to the closed-interaction whitelist below
    // (v4 let all ctrl combos reach the server: an open key-leak).
    //
    // Shift-Insert (the paste shortcut this app tells users to use — i18n
    // alert_pasteShortcutText) MUST be in here too. It isn't a ctrl combo, so
    // it used to fall through to 'passthrough', whose e.preventDefault()
    // CANCELS THE BROWSER'S PASTE: no `paste` event on #t, App.onDOMPaste never
    // fires, and all PTT gets is the \x1b[2~ that keyEventToBytes made of the
    // Insert key. The list flipped to the native mirror with nothing pasted, so
    // the user had to paste a SECOND time (that one worked — by then
    // listRenderMode is 'native' and this hook isn't called at all). Bare
    // Insert stays a passthrough key: only the shifted form is a clipboard
    // action. The paste itself is handled in onPaste (App.onPasteDone routes it
    // back here), not by letting bytes leak straight onto the wire.
    // 判定收斂在 term_keyboard.isBrowserClipboardEvent（成員資格＝「真的有人接手
    // 這顆鍵」，**'x' 刻意不在裡面**，完整理由見該函式上方）。以前這組條件在這裡與
    // board_list_session 兩處手抄，與 Alt remap 當年同型的漂移風險。
    // 該述詞裡的 **`!e.altKey` 是合約的一部分，別拿掉**：Alt+C/A/V 要送 ^C/^A/^V
    // 給 PTT（Alt＝PTT 的 Ctrl，無例外），不是複製／全選／貼上 —— 那幾個維持
    // Ctrl 版（mac 是 ⌘）。拿掉它會讓 Alt 版被這道早退吃掉，靜默壞掉。
    const clipboard = isBrowserClipboardEvent(e);
    // Alt remap（Alt＝PTT 的 Ctrl，全 26 字母）是**本 app 自己造的送鍵入口**，不是
    // 瀏覽器快捷鍵 ⇒ 與 Ctrl 組合同級，必須走 passthrough 的 sync 腿。read.c#read_common_cmds 的
    // Ctrl('T')（read_cmd_tag_thread） 就是對真游標那一列動作的。非字母的 Alt 組合（Alt+←、
    // Alt+數字）才是瀏覽器的，維持放行。
    // 判定一律走 term_keyboard.isAltRemapEvent —— 這組條件以前在這裡、
    // board_list_session、TermKeyboard._onKeyDown 三處手抄，註解還要求「必須對齊」，
    // 而漂移的症狀是啞巴鍵（這裡接手了、原生那邊卻不送）。
    const altRemap = isAltRemapEvent(e) ? altRemapCharCode(e) : null;
    if (clipboard || (e.altKey && altRemap === null) || e.metaKey) return;

    if (this.state === 'opening') {
      // Serialized open in flight: swallow everything (sub-second; the open
      // timeout self-heals a wedged one). Letting keys through would race the
      // jump/enter sequence — the exact v3 failure mode. Never silent: the
      // user gets a hint instead of dead keys (2026-07-10「按了沒反應」).
      e.preventDefault();
      if (this._view.flashListHint)
        this._view.flashListHint('好讀列表：開啟文章中，請稍候…');
      return;
    }
    if (this.state === 'functionMode' && this._renderMode === 'frozen') {
      // A serialized transaction (sync leg / leave / jump) is in flight behind
      // the frozen snapshot: swallow user keys — letting them through would
      // race the serialized bytes (typeahead, protocol §2). A missed command
      // can hold this for up to its timeout (~3s), so never swallow silently.
      // 例外：只是在等游標對好、下一步就要送使用者按的鍵 ⇒ 記著一起送（list_type_ahead.js）。
      e.preventDefault();
      if (this._typeAhead.add(e)) return;
      if (this._view.flashListHint)
        this._view.flashListHint('好讀列表：指令處理中，請稍候…');
      return;
    }
    if (this.state !== 'active') return;

    if (altRemap !== null) {
      // _classifyKey 走不到：keyEventToBytes 對 altKey 一律回 null ⇒ 會被判成
      // 'ignore'（吞掉、零 server），所以這裡自己攔。刻意排在 state gate **之後**：
      // opening／frozen 期間與其他鍵一樣被吞掉並給提示，別跟序列化交易搶線路。
      // **這道攔截排在 _classifyKey 之前是承重的**：j/k/n/p 同時也是導覽白名單的
      // 同義鍵，順序一反，Alt+J 就會變成「本地把游標往下移一格」而不是送 ^J。
      // 另注意 _beginPassthroughBytes 的 cursor-sync 腿是**無條件**的、與是哪個
      // byte 無關 ⇒ 26 個字母全部自動享有（docs §11.7 那張表是說明，不是白名單，
      // 新增鍵不需要動它）。
      e.preventDefault();
      this._beginPassthroughBytes(String.fromCharCode(altRemap));
      return;
    }

    const key = this._classifyKey(e);
    if (key.class === 'ignore') {
      // Deliberately NOT preventDefault'd: F12 devtools / CapsLock's OS
      // behaviour belong to the browser, and the native keyboard path below
      // sends nothing for these keys anyway.
      return;
    }
    if (key.class === 'passthrough') {
      // Non-whitelisted key: one-key switch to native (sync → mirror → send).
      // preventDefault is decided inside (Ctrl/unmappable keys stay native).
      this._beginNativePassthrough(e);
      return;
    }
    e.preventDefault();

    if (key.class === 'jump-digit') {
      // Digits collect LOCALLY (no server prompt round-trip): overlay input
      // pre-filled with the first digit; commit = one jump transaction.
      this._beginJumpCollect(key.digit);
      return;
    }

    if (key.class === 'native-inplace') {
      // A 類鍵：凍結交易（畫面凍住 → 送真鍵 → 採用真落點 → 直接回 buffer）。
      this._beginInplaceTransaction(key.bytes);
      return;
    }

    if (this._openWaitsForJump(key.class)) return;
    const r = transitionListSession(this.state, { type: 'key', keyClass: key.class });
    this.state = r.next;
    for (let i = 0; i < r.actions.length; ++i) {
      const a = r.actions[i];
      // e.repeat＝OS 的自動重複（按住不放）⇒ 這次 reveal 不做動畫，見 _moveSelection。
      if (a === 'move-selection') this._moveSelection(key.op, { repeat: !!e.repeat });
      else if (a === 'begin-open') this._beginOpen();
      else if (a === 'begin-open-pinned') this._beginOpenPinned();
      else if (a === 'begin-leave') this._beginLeave();
      else this._runAction(a, null);
    }
  },

  // 線路出口的 fail-closed 守門（2026-09-19）。`term_view._send` / `_convSend`
  // ——全專案唯一的使用者 byte 出口——在送上線之前問這一支，回 true ＝我接手了，
  // 呼叫端**不可以**再送。
  //
  // 存在理由與推導見 `list_user_bytes.js` 檔頭：sync 腿從「每個按鍵分派點自己記得
  // 要跑」改成「byte 要上線時一律檢查」，於是漏接的鍵（本次的 Ctrl+X）與任何**未來
  // 新增的送字路徑**自動享有同步，不必再靠人去比對 docs §11.7 那張表。
  //
  // 這裡刻意**不看 bytes 的內容**：判準是「現在的畫面是不是好讀緩衝」，不是「這顆鍵
  // 會不會吃真游標」。內容判準正是前四次復發的來源（每次都得有人記得把新鍵加進表）。
  // 代價只是對「不吃游標的鍵」多跑一次跳號，而那一腿本來就有 `_serverNum` 快路徑。
  //
  // `opts.conv === true` ＝這一串是 `_convSend` 的 payload：**Unicode 文字，不是
  // byte**。它必須走會做 `u2b`+`ansiHalfColorConv` 的那條（`_beginTextPassthrough`，
  // 與 IME／貼上共用），直接丟進 `_beginPassthroughBytes` 送出去的是亂碼——
  // CommandQueue 的 send 綁的是 raw `conn.send`（不轉碼），見該函式內的註解。
  // 這條路正常情況走不到（`term_view.onTextInput` 已經先問過 `noteTextInput`），
  // 是同一張網的文字半邊：冪等，沒接手時再問一次仍是沒接手。
  adoptUserBytes: function(bytes, opts) {
    if (!bytes) return false;
    if (opts && opts.conv) {
      if (this._renderMode !== 'buffer' && this._renderMode !== 'frozen') return false;
      return this.noteTextInput(bytes);
    }
    const verdict = decideUserBytes({ renderMode: this._renderMode, state: this.state });
    if (verdict === PASS) return false;
    if (verdict === SWALLOW) {
      // 不變量 N7：吞鍵永不靜默。措辭與 onKeyDown 的兩道守門一致。
      if (this._view.flashListHint)
        this._view.flashListHint(
          this.state === 'opening'
            ? '好讀列表：開啟文章中，請稍候…'
            : '好讀列表：指令處理中，請稍候…'
        );
      return true;
    }
    this._beginPassthroughBytes(bytes);
    return true;
  },

  // One-key native passthrough (2026-07-10; replaces the [ ] = / v / `/`
  // simulated transactions AND the T3 double-press airlock). Contract: any
  // non-whitelisted key = sync the REAL cursor to the selection when needed
  // (cursor-relative native commands act FROM it — [ ] = v; local T1 nav is
  // zero-network so it lags), then enter-function-mode (native excursion:
  // invariant 15 drops the cache via _boardName/_serverNum) and send the key
  // itself. The sync leg is serialized: sending "N\r" + key in one tick trips
  // pttbbs typeahead (protocol §2 — the old「[ 卡住但其實跳了」bug), so the
  // key goes out raw only after the jump's park settle. While the leg is on
  // the wire the reducer already sits in functionMode (keyClass 'passthrough')
  // over the frozen snapshot — other keys are swallowed with a hint.
  //
  // **Ctrl 組合一樣代送**（2026-09-13 修「查詢作者跑去別篇」）：舊碼寫死
  // `e.ctrlKey ? null : ...`，把所有 Ctrl 組合推進下面的 bytes == null 分支，而那條
  // 分支不經過 _beginPassthroughBytes ⇒ **跳過 sync 腿**。read.c#read_common_cmds 的 Ctrl('Q')（read_cmd_query）
  // 查作者名片，對**真游標那一列**動作；好讀列表的
  // T1 導覽零網路，真游標通常停在背景 prefetch 的落點 ⇒ 查到別人，退出後選取也被
  // re-seed 帶走（實測裸送 ^Q 後回的是別人的
  // my_query）。同類 cursor-relative 鍵：read.c Ctrl-S/T/D。keyEventToBytes 的
  // ctrlKey 分支本來就算得出 bytes（CtrlShiftMap），舊註解「can't serialize a key we
  // don't own」的前提早就不成立了。
  //
  // Keys that map to NO bytes never get here at all — _classifyKey turns them into
  // 'ignore' (they would take the same branch and hand over to a native path that
  // also sends nothing).
  _beginNativePassthrough: function(e) {
    let bytes = keyEventToBytes(e);
    // A printable non-ASCII char must go out as Big5 (raw UTF-16 = mojibake).
    // **Ctrl 組合一律不過 u2b**：它們是控制碼（CtrlShiftMap 全 < 0x80），原生鍵盤路徑
    // 也不轉碼。現在 `> 127` 已擋掉它們，`!e.ctrlKey` 留著表達這條合約（當年表內
    // 還有 219/220/221 的 keyCode bug 時，它是唯一讓兩條路徑送同一個 byte 的東西）。
    if (!e.ctrlKey && bytes && bytes.length === 1 && bytes.charCodeAt(0) > 127)
      bytes = u2b(bytes);
    if (bytes == null) {
      // 現在只剩 Ctrl+Shift 組合、以及 Ctrl+數字／Ctrl+F1 這種 CtrlShiftMap 沒對應的
      // 鍵：算不出 bytes 就沒得序列化代送，只能立刻切鏡像，事件不 preventDefault ⇒
      // 原生鍵盤路徑緊接著處理這一次按鍵（對它們多半也是不送）。
      const r0 = transitionListSession(this.state, { type: 'key', keyClass: 'passthrough' });
      this.state = r0.next;
      this._enterFunctionMode();
      if (this._view.flashListHint)
        this._view.flashListHint('已切至原生操作' + nativeResumeHint(), 4000);
      return;
    }
    e.preventDefault();
    this._beginPassthroughBytes(bytes);
  },

  // _beginNativePassthrough 的**後半段**，抽出來給滑鼠點功能鍵（onFunctionKey）、
  // 貼上（onPaste）、IME 送字（noteTextInput）共用。純重構，鍵盤行為一字未改：
  // 前半段的 keyEventToBytes / preventDefault / Ctrl 組合判斷留在原函式，那些只有
  // 鍵盤事件才有。
  //
  // opts.kind / opts.hint 只換佇列命令的診斷名稱與提示措辭；**序列本身**
  //（state transition → cursor sync 腿 → _enterFunctionMode → queue.enqueue）
  // 是不變量 12 的承重部分，三個入口一律共用這一份，勿再各自複製一遍。
  // opts.resumeOnLanding（只對多步序列）＝改走凍結交易、最後一步落地即回好讀，
  // 見 _beginLandingTransaction；只給「最後一步從 prompt 送出（或 expect 能自證
  // 游標）、回應是列表」的序列用（落點指紋的前提，見該函式）。
  _beginPassthroughBytes: function(bytes, opts) {
    const kind = (opts && opts.kind) || 'native-key';
    // hint === null ＝刻意不在切換當下閃提示（多步序列由最後一步自己說「做了
    // 什麼」）。欄位缺席才吃預設值。
    const hint =
      opts && 'hint' in opts
        ? opts.hint
        : '已切至原生操作' + nativeResumeHint();
    // bytes 是字串 ＝ 一步；是陣列 ＝ 多步序列（每步 {keys, kind, expect,
    // onDone, onFail}）。**第 n+1 步只在第 n 步的 onDone 裡 enqueue**，所以前一步
    // 的 expect 沒滿足時後面的鍵絕不會出去 —— 那不是保險，是必要條件：'v' 沒進
    // prompt 時 'w' 會落回列表按鍵 b_call_in（對該列作者送呼叫器，有副作用），
    // '\r' 則會開文（docs/pttbbs-screen-protocol.md §11.5）。
    const steps = Array.isArray(bytes) ? bytes : [{ keys: bytes, kind: kind }];
    if (opts && opts.resumeOnLanding && Array.isArray(bytes) && this._autoResumeEnabled())
      return this._beginLandingTransaction(steps);
    const r = transitionListSession(this.state, { type: 'key', keyClass: 'passthrough' });
    this.state = r.next; // functionMode: absorbs settles / swallows keys meanwhile
    const self = this;
    // 單一個使用者按的鍵才收後面接著按的（list_type_ahead.js）；貼上、IME、多步序列不收。
    const collects = !Array.isArray(bytes) && !(opts && opts.kind);
    const finish = function(synced) {
      const typed = collects ? self._typeAhead.take() : '';
      if (typed && synced) steps[0] = { ...steps[0], keys: steps[0].keys + typed };
      self._enterFunctionMode(); // native excursion: flush + drop cache (inv. 15)
      // The key goes through the QUEUE, not raw conn.send: the sync leg's own
      // settle can be a clean-list (busy board full repaint) and the reducer
      // runs right after queue.onSettle — with nothing in flight it would
      // resume to the buffer immediately and the key's response would land in
      // `active` (state churn; live soak). An in-flight 'native-key' keeps the
      // absorption rule (functionMode + clean-list + inFlight → stay) until
      // the key's OWN response settles; a dead key just times out and we stay
      // in the native mirror (same picture, no harm).
      self._enqueuePassthroughStep(steps, 0);
      const shown = typed && !synced ? TYPE_AHEAD_DROPPED_HINT : hint;
      if (shown && self._view.flashListHint) self._view.flashListHint(shown, 4000);
    };
    const synced = function() {
      finish(true);
    };
    if (this._selectedNum != null && !this._serverCursorAt(this._selectedNum)) {
      this._freezeForTransaction();
      if (collects) this._typeAhead.open();
      // onFail too: still hand over to native + send (visible degrade — the
      // native mirror shows whatever the server did; never a silent dead key).
      this._enqueueCursorSyncJump('native-sync-jump', synced, function() {
        finish(false);
      });
      return;
    }
    if (this._selectedNum == null && this._canPinnedCursorSync()) {
      this._freezeForTransaction();
      if (collects) this._typeAhead.open();
      // onFail **不送鍵**（與上面編號腿相反）：置底序列是多腿逐格走，失敗時真游標
      // 可能停在任一中間列 ⇒ Ctrl-D／Ctrl-X 這類破壞性鍵會落在錯列且無法收回。
      // 等同編號腿 checkCursorAnchor === 'moved' 的處理：明示降級、不代送。
      this._enqueuePinnedCursorSync('native-pinned', synced, function() {
        self._typeAhead.close();
        self._degradeToNative('游標無法對到置底列，已切至原生模式');
      });
      return;
    }
    finish(true);
  },

  // 多步序列的凍結版（opts.resumeOnLanding，pref enableListNativeAutoResume 開著才走）：
  // 形狀照抄 _beginInplaceTransaction —— 畫面逐像素凍住 → （必要時）同步真游標 →
  // 逐步送真鍵 → 最後一步落地那一幀就是結論，**全程不切原生鏡像**。
  //
  // 為什麼可以不等靜置探針（RESUME_QUIET_MS）：探針等的是「使用者做完了沒」與「一個
  // 回應 settle 兩次」。前者這裡不存在（序列自己知道最後一步是哪一步）；後者靠落點
  // 指紋擋：會 opt in 的序列最後一步都是從 prompt 送出（getdata／CompleteBoard／跳號
  // 的「跳至第幾項」，游標停在 prompt 那一列的行中），所以只要落地幀通過 clean-list
  // （游標在編號列行首，N9），游標就一定是 server 重畫完才 park 過來的，不會是舊位置。
  // 不是從 prompt 送出的步驟，expect 本身要能自證游標（End 的 endLanded：游標＝最後
  // 一列非空列，舊位置能過就代表跟真落點同一列）；做不到的（PgUp）標
  // `trustLanding: false`，它若是最後一步就照舊交給探針。指紋不過（vmsg 錯誤、半繪）
  // ⇒ 照舊停在原生鏡像，由靜置探針接手 —— 退路就是原本的行為。
  //
  // 右鍵「前已讀後未讀」三道命令 218ms 就做完，
  // 之後卻是「切原生 → 空等探針 250ms → 切回來」，使用者看到畫面翻面兩次。
  _beginLandingTransaction: function(steps) {
    const r = transitionListSession(this.state, { type: 'key', keyClass: 'transact' });
    this.state = r.next; // functionMode（吸收在途 settle／吞鍵），render 是 frozen
    this._freezeForTransaction();
    const self = this;
    const send = function() {
      self._enqueuePassthroughStep(steps, 0, function(landed) {
        self._resumeFromLanding(landed);
      });
    };
    // 同步腿失敗時**不送**序列（與一般 passthrough 的「照送」相反）：「前已讀後未讀」
    // 是對真游標所在那篇動作的，游標沒對上就送 v → w⏎ 等於拿錯的文章當界線。
    // 第一步的 onFail 一定要叫：它負責收閱讀紀錄書籤與在途旗標，漏叫就是永久卡住。
    // 它自己多半會降級（帶自己的措辭）；沒降級的話這裡補切原生，同步驟失敗的包裝。
    const abort = function() {
      if (steps[0].onFail) steps[0].onFail('sync');
      if (self.state === 'functionMode' && self._renderMode === 'frozen')
        self._degradeToNative('游標同步逾時，已切至原生模式');
    };
    if (this._selectedNum != null && !this._serverCursorAt(this._selectedNum)) {
      this._enqueueCursorSyncJump('native-sync-jump', send, abort);
      return;
    }
    if (this._selectedNum == null && this._canPinnedCursorSync()) {
      this._enqueuePinnedCursorSync('native-pinned', send, abort);
      return;
    }
    send();
  },

  // 凍結序列最後一步落地。條件與靜置探針（reducer 的 resume-probe 分支）逐條相同，
  // 只差不必等靜置：合格 ⇒ resume-buffer + rebuild（已讀標記全變，累積 buffer 過時；
  // rebuild 前先驗證閱讀紀錄留下的待還原錨，同 _runAction('rebuild')）。不合格 ⇒
  // 停在原生鏡像（passthrough hold），之後交給靜置探針，跟沒 opt in 時一樣。
  _resumeFromLanding: function(landed) {
    // 這筆交易收尾了：它的長預算不可以留給之後不經 _freezeForTransaction 的凍結（開文）。
    this._frozenStepBudgetMs = 0;
    // 落地前已經被別人接走（step 的 onDone 自己降級、cleanup、pref-off）⇒ 不碰。
    if (this.state !== 'functionMode' || this._renderMode !== 'frozen') return;
    if (
      landed &&
      landed.kind === 'clean-list' &&
      hasNumberedEntryRow(landed) &&
      this._engageEligible()
    ) {
      this.state = 'active';
      this._resumeBuffer(landed);
      this._runAction('rebuild', landed);
      return;
    }
    this._enterFunctionMode();
  },

  // ---- 蓋在列表上、做完原樣還原的來回（看名片，js/user_card.js）----
  // 只給 PTT 自己存、還原整個畫面的那種（talk.c#talk_key_hook 的 ^U：scr_dump／scr_restore）：
  // 列表內容與真游標都沒動過 ⇒ 畫面凍住就好，不必同步游標、不必切原生，回來也不必重建。
  // 命令由呼叫端自己排進共用佇列；步數不固定、中途要看畫面決定怎麼退，所以不走
  // _beginLandingTransaction 的固定序列。

  overlayTripReady: function() {
    return this.state === 'active' && this._renderMode === 'buffer';
  },

  // 現在這一幀的 facts（同 settle 給佇列 expect 的那一份）。
  currentFacts: function() {
    return this._collectFacts(null);
  },

  // 回凍住前的列表紀錄（給閱讀紀錄當書籤）；列表好讀沒在畫 ⇒ null，呼叫端走
  // beginExternalNavigation。書籤的游標記 PTT 的真游標：這趟不同步選取，回不來、改走
  // rebuild 時要比的是「真游標有沒有被移過」。
  beginOverlayTrip: function() {
    if (!this.overlayTripReady()) return null;
    const record = Object.assign({}, this.readingPosition(), { cursorNum: this._serverNum });
    this.state = transitionListSession(this.state, { type: 'key', keyClass: 'transact' }).next;
    this._freezeForTransaction();
    // 每一步的預算由呼叫端定（PTT 兩次查詢太近會多等 2 秒）⇒ 後盾放到上限。
    this._frozenStepBudgetMs = FROZEN_WATCHDOG_MAX_MS;
    this._armFrozenWatchdog();
    return record;
  },

  // landed：呼叫端看到 PTT 退回列表了。真的是同一個板 ⇒ 解凍，選取與捲動位置一律不動；
  // 不是 ⇒ 切原生鏡像（靜置探針接手）。回傳有沒有接回來。
  endOverlayTrip: function(landed) {
    if (this.state !== 'functionMode' || this._renderMode !== 'frozen') return false;
    this._frozenStepBudgetMs = 0;
    const facts = this.currentFacts();
    if (!landed || !isArticleListLanding(facts) || parseBoardKey(facts.rowTexts[0]) !== this._boardName) {
      this._enterFunctionMode();
      return false;
    }
    this.state = 'active';
    this._resumeInPlace(facts, { keepView: true });
    return true;
  },

  // 送出 passthrough 序列的第 i 步，並在它落地後才排下一步（單步序列＝原本的
  // 行為，一字未改：expect 恆真、無 onDone/onFail、NATIVE_PASSTHROUGH_MS）。
  // onLanding（凍結序列專用）：最後一步 onDone 之後收到那一步 expect 判定的那一幀
  // （step.trustLanding === false ＝那一幀不能自證游標，給 null ⇒ 退回探針）；
  // 任一步失敗而畫面仍凍著 ⇒ 切原生鏡像（失敗必須看得見）。
  // step.timeoutMs／probeTimeoutMs／hardTimeoutMs：比一般按鍵慢的步驟（進板、搜尋
  // 服務）自帶預算；沒給就吃預設。
  _enqueuePassthroughStep: function(steps, i, onLanding) {
    const self = this;
    const step = steps[i];
    let landed = null;
    const expect =
      step.expect ||
      function() {
        return true; // any settle is the response
      };
    this._queue.enqueue({
      keys: step.keys,
      kind: step.kind || 'native-key',
      // 尾附 \f：PTT 完全忽略某個鍵時（無權限、MODE_SELECT 下的 Ctrl-D…）是
      // **零 byte 零 settle**，命令只能等到 NATIVE_PASSTHROUGH_MS(3s) 才 timeout
      // ⇒ 使用者要盯著原生畫面發呆 3 秒，自動回復也無從觸發。\f 保證必有一幀
      // （協定 §6：igetch 全域攔截，getdata/vgets/pmore/編輯器一律吃這條）。
      fullRepaint: 'fullRepaint' in step ? step.fullRepaint : true,
      expect: onLanding
        ? function(snap, facts) {
            const ok = expect(snap, facts);
            if (ok) landed = step.trustLanding === false ? null : facts;
            return ok;
          }
        : expect,
      // 凍結序列：畫面凍著，比照其他凍結交易的快速失敗預算（不是原生鏡像那種
      // 「反正畫面還看得到」的長窗）。
      timeoutMs: step.timeoutMs || (onLanding ? CMD_PROBE_AFTER_MS : NATIVE_PASSTHROUGH_MS),
      probeTimeoutMs: step.probeTimeoutMs || (onLanding ? CMD_PROBE_WINDOW_MS : undefined),
      hardTimeoutMs: step.hardTimeoutMs || (onLanding ? CMD_HARD_MS : undefined),
      // 凍結後盾要撐得過這一步自己的預算（進板／搜尋可以超過 FROZEN_WATCHDOG_MS）。
      onSend: onLanding
        ? function() {
            self._frozenStepBudgetMs =
              (step.hardTimeoutMs || CMD_HARD_MS) + (step.probeTimeoutMs || CMD_PROBE_WINDOW_MS);
            if (self._renderMode === 'frozen') self._armFrozenWatchdog();
          }
        : undefined,
      onDone: function(result) {
        if (step.onDone) step.onDone(result);
        if (i + 1 < steps.length) self._enqueuePassthroughStep(steps, i + 1, onLanding);
        else if (onLanding) onLanding(landed);
      },
      onFail: onLanding
        ? function(reason, facts) {
            self._frozenStepBudgetMs = 0;
            if (step.onFail) step.onFail(reason, facts);
            if (self.state === 'functionMode' && self._renderMode === 'frozen')
              self._enterFunctionMode();
          }
        : step.onFail,
      // opt-in（command_queue cmd.onFlushed）：握著輸入閘門的呼叫端（搜尋彈窗的
      // searchInFlight）要在被 flush 時解除。
      onFlushed: step.onFlushed
    });
  },

  // 滑鼠點畫面上的功能鍵按鈕（`[←]回上層` / `[→]閱讀` / `[c]新文章` …），由
  // App.onFunctionKey 轉進來。回 true ＝我接手了（呼叫端不可以再送一次）。
  //
  // **為什麼不能直送 byte**：v5 的封閉互動合約是「白名單以外的鍵＝一鍵切原生，
  // 永不靜默」（見 _classifyKey / docs/easy-reading-list.md）。滑鼠點功能鍵語意上
  // 完全等同按下那個鍵，必須走同一條路，否則 byte 會落在使用者看不見的畫面上、
  // 又繞過 CommandQueue。
  onFunctionKey: function(bytes) {
    if (this._renderMode === 'native') return false; // 沒接管，交給一般路徑
    if (this.state === 'opening') {
      if (this._view.flashListHint)
        this._view.flashListHint('好讀列表：開啟文章中，請稍候…');
      return true;
    }
    if (this.state === 'functionMode' && this._renderMode === 'frozen') {
      if (this._view.flashListHint)
        this._view.flashListHint('好讀列表：指令處理中，請稍候…');
      return true;
    }
    if (this.state !== 'active') return false;
    if (!bytes) return true;

    const cls = this._classifyBytes(bytes);
    if (cls.class === 'passthrough') {
      this._beginPassthroughBytes(bytes);
      return true;
    }
    if (this._openWaitsForJump(cls.class)) return true;
    const r = transitionListSession(this.state, { type: 'key', keyClass: cls.class });
    this.state = r.next;
    for (let i = 0; i < r.actions.length; ++i) {
      const a = r.actions[i];
      if (a === 'move-selection') this._moveSelection(cls.op);
      else if (a === 'begin-open') this._beginOpen();
      else if (a === 'begin-open-pinned') this._beginOpenPinned();
      else if (a === 'begin-leave') this._beginLeave();
      else this._runAction(a, null);
    }
    return true;
  },

  // byte 序列 → 白名單類別。**刻意獨立於 _classifyKey，不要合併**：
  // 後者認 `q` / `e` / `j` / `k` / `n` / `p` 這些**字元**為導覽鍵，因為那是使用者
  // 按下的按鍵；而 byte 層看到的 'q' 就只是 'q'（例如貼上、或功能鍵標示的字面
  // 按鍵）。合併會把「按鍵」與「送位元組」兩種語意攪在一起。
  //
  // 這裡只認**明確的方向鍵／翻頁鍵序列**，其餘一律 passthrough（切原生＋送出），
  // 方向安全：passthrough 永遠會把鍵送到 PTT，只是畫面切回原生。
  _classifyBytes: function(bytes) {
    switch (bytes) {
      case '\x1b[A': return { class: 'nav', op: 'up' };
      case '\x1b[B': return { class: 'nav', op: 'down' };
      case '\x1b[5~': return { class: 'nav', op: 'pgup' };
      case '\x1b[6~': return { class: 'nav', op: 'pgdn' };
      case '\x1b[1~': return { class: 'nav', op: 'home' };
      case '\x1b[4~': return { class: 'nav', op: 'end' };
      case '\x1b[C':
      case '\r':
        return { class: this._selectedNum == null ? 'open-pinned' : 'open' };
      case LEFT_ARROW: return { class: 'leave' };
      default: return { class: 'passthrough' };
    }
  },

  // 「使用者送了一整串文字給 PTT」的共用主體：貼上（onPaste）與 IME 送字
  // （noteTextInput）都走這裡。回 true ＝本 session 已接手（呼叫端**不得**再送）。
  //
  // Shape is exactly the T3 one-key passthrough (_beginNativePassthrough), only
  // the payload is a whole string instead of one key's bytes: sync the real
  // cursor when it lags the selection, switch to the native mirror, then send.
  // Two reasons it can't just go raw down view.onTextInput like it used to:
  //   - un-serialized bytes race whatever prefetch/jump is in flight (pttbbs
  //     typeahead swallows repaints — protocol §2);
  //   - in buffer mode the screen shows the accumulated list, so the prompt PTT
  //     draws in response is INVISIBLE until some later settle trips the
  //     catch-all. Users read that as "nothing happened" (貼上會再貼一次 →
  //     #1gIeu-3A1gIeu-3A → 找不到文章；IME 則讀成「整個畫面卡住」).
  // What PTT then does with the text is left entirely native — no AID parsing,
  // no synthesized Enter. `#` opens 搜尋文章代碼(AID): # and waits for Enter,
  // and on success only MOVES the cursor (pttbbs read.c#select_by_aid); a
  // pasted trailing newline submits it, exactly as in a real terminal.
  //
  // opts.normalize ＝要不要先套 normalizePasteText（**貼上專屬**的換行／折行
  // 正規化；IME 送的是剛組完的一段字，沒有多行語意，套了會憑空多出 Enter）。
  _beginTextPassthrough: function(text, opts) {
    if (this.state === 'opening') {
      // Same rule as onKeyDown: the serialized open owns the wire. Never
      // silent — a swallowed paste with no feedback is the original bug.
      if (this._view.flashListHint)
        this._view.flashListHint('好讀列表：開啟文章中，請稍候…');
      return true;
    }
    if (this.state === 'functionMode' && this._renderMode === 'frozen') {
      if (this._view.flashListHint)
        this._view.flashListHint('好讀列表：指令處理中，請稍候…');
      return true;
    }
    // Native mirror (or not engaged at all): this hook doesn't own keys there,
    // and a text payload is no different — the ordinary convSend path is correct.
    if (this.state !== 'active') return false;

    // CommandQueue's send is bound to the RAW conn.send (pttchrome.jsx), not
    // conn.convSend, so the Big5 conversion that convSend would have done has
    // to happen here — same two steps, same order (telnet.js#convSend).
    const src = opts.normalize
      ? normalizePasteText(text, this._view.lineWrap)
      : text;
    const keys = ansiHalfColorConv(u2b(src));
    if (!keys) return false; // empty/unconvertible: don't burn a native switch

    this._beginPassthroughBytes(keys, opts); // ← 共用序列（sync 腿也在裡面）
    return true;
  },

  // Paste (Shift-Insert / context menu / middle click), routed here from
  // App.onPasteDone — the single funnel every paste route already goes through.
  onPaste: function(text) {
    return this._beginTextPassthrough(text, {
      normalize: true,
      kind: 'native-paste',
      hint: '已貼上並切至原生操作' + nativeResumeHint()
    });
  },

  // 使用者用中文輸入法在列表上打字（compositionend → term_view.onInput →
  // onTextInput），由那條共用漏斗轉進來。
  //
  // **不是按鍵**：IME 的 keydown keyCode 是 229，被 term_view 的 keyEventFilter
  // 擋在 onKeyDown 之外 ⇒ 走不到 _classifyKey 的 passthrough（一鍵切原生）。舊碼
  // 因此讓 bytes 裸送，症狀＝「切到中文輸入法打字，整個畫面就卡住」——PTT 開了
  // prompt，畫面卻還是累積緩衝視窗，使用者看不到自己打的字。與貼上（不變量 12b）
  // 同源、同一條 T3 路徑，差別只有不套 normalizePasteText 與佇列命令的 kind。
  // 回 true ＝已接手（term_view.onTextInput 不得再 _convSend）。
  // 守護：tests/unit/list_text_input.test.js、tests/unit/term_view_text_input.test.js。
  noteTextInput: function(text) {
    return this._beginTextPassthrough(text, {
      normalize: false,
      kind: 'native-input',
      hint: '已切至原生操作' + nativeResumeHint()
    });
  },

  // Shared sync-jump leg: park the server's REAL cursor on the local selection
  // before a command that acts FROM the cursor ([ ] = / v mark / ← leave —
  // pttbbs remembers the board position via the real cursor, getkeep). Expect
  // = jump-landing park fingerprint (protocol §4 ✚, same as open-jump). NOT
  // clean-list: the post-jump bottom row stays empty even through a \f redraw
  // (redrawwin repaints the server's CURRENT virtual screen — protocol §6 M1
  // correction). Timeout recovery = the queue's \f probe. Callers gate on
  // `_selectedNum != null` and the `_serverNum` fast path themselves.
  _enqueueCursorSyncJump: function(kind, onSynced, onFail) {
    const num = this._selectedNum;
    const self = this;
    // 身分基準＝**跳之前**使用者畫面上那一列的作者／主題（見 onDone 的驗證）。
    const anchor = this._selectedRowIdentity();
    let landed = null;
    this._queue.enqueue({
      keys: String(num) + '\r',
      kind: kind,
      expect: function(snap, facts) {
        if (
          facts.cursorRowNum === num &&
          facts.curY >= 3 &&
          facts.curY <= facts.rows - 2 &&
          facts.curX <= 1
        ) {
          landed = facts;
          return true;
        }
        return false;
      },
      // EVERY number-jump leg carries fullRepaint. A jump whose target is the
      // row the real cursor is ALREADY on produces zero screen delta, so PTT
      // sends ZERO bytes — and term_buf only arms its settle timer on server
      // activity, so no settle ever reaches the expect and the command can only
      // die by timeout (prefetch had
      // just parked the cursor on 2381, the open jumped to 2381 again, 4002ms
      // of frozen screen followed). The appended \f forces one full frame, so
      // the landing is always judgeable. The expect stays the PARK fingerprint:
      // protocol §6 M1 — redrawwin repaints the server's CURRENT virtual screen,
      // so the post-jump bottom row stays empty and this never becomes
      // clean-list.
      fullRepaint: true,
      timeoutMs: CMD_PROBE_AFTER_MS,
      probeTimeoutMs: CMD_PROBE_WINDOW_MS,
      hardTimeoutMs: CMD_HARD_MS,
      onDone: function() {
        self._serverNum = num;
        // ---- 落地驗身分（2026-09-19）----
        // `<編號>\r` 只保證「真游標停在這個**編號**」，**不保證停在使用者看到的
        // 那一篇**：pttbbs 的 crs_ln 是 `.DIR` 純行號、不綁文章身分，一般刪文會把
        // 後面每一筆 index 往前搬（完整推導見 long_push_anchor.js 檔頭與
        // docs/long-push.md）⇒ 緩衝是我們幾秒前累積的，期間板上刪過文就會
        // 「同編號 ≠ 同一篇」。而這一腿的下游正是會對那一列動作的破壞性指令
        //（^X 轉錄、^E 管理、% 推文…），誤動作無法收回。
        //
        // **只在明確 'moved' 時擋**（'unknown' 照舊放行）：讀不出身分的情況很多
        //（置底列、已刪除列、facts 沒帶 rowTexts 的呼叫端），把它們一起擋掉會製造
        // 一批新的「按了就切原生」假陽性。這道守門是純粹加法的安全網——只有在
        // 「讀得出來、而且確定是別篇」時才拒絕。
        // 'ok' 也不一定是同一篇：同一人同一串的原文／回文在列表上同身分（主題剝掉 Re:），
        // 一格位移就落到另一篇上。這一頁有兩列以上同身分時改看編號 ±1 的鄰居有沒有跟著移。
        const anchorState = anchor ? checkCursorAnchor(landed, anchor) : null;
        const ambiguousShift =
          anchorState === 'ok' &&
          anchorMatchCount(landed, anchor) >= 2 &&
          !neighborsAgree(landed, num, function(n) {
            return self._localIdentityAt(n);
          });
        if (anchorState === 'moved' || ambiguousShift) {
          self._serverNum = null;
          self._degradeToNative('列表已變動，游標對不上選取的文章，已切至原生模式');
          return;
        }
        onSynced();
      },
      onFail: function() {
        self._serverNum = null;
        onFail();
      }
    });
  },

  // 目前選取那一列的身分（作者＋主題），取自**本地緩衝**＝使用者眼睛看到的那一列。
  // null ＝讀不出來（沒有選取／空列／已刪除列）⇒ 呼叫端不做身分驗證。
  // 本地緩衝裡編號 num 那一列的身分（使用者眼睛看到的）；沒有那一列／讀不出 ⇒ null。
  _localIdentityAt: function(num) {
    const idx = (this._termBuf.listLineNums || []).indexOf(num);
    if (idx < 0) return null;
    const line = (this._termBuf.listLines || [])[idx];
    return line ? listRowIdentity(rowToText(line)) : null;
  },

  _selectedRowIdentity: function() {
    const idx = this._resolveSelectedIndex();
    if (idx < 0) return null;
    const lines = this._termBuf.listLines || [];
    if (!lines[idx]) return null;
    return listRowIdentity(rowToText(lines[idx]));
  },

  // 'begin-leave' executor (v5 T2): ←/q/e as a serialized transaction over the
  // frozen snapshot — no native flash (blacklist/deleted rows stay hidden while
  // the response is on the wire). The completing settle routes through the
  // functionMode table: menu → cleanup (left the board), clean-list → resume
  // (MODE_SELECT exit / thread hop landed back on a list). Timeout/miss =
  // explicit degrade to the native mirror (v5: failures are visible).
  _beginLeave: function() {
    this._freezeForTransaction();
    const num = this._selectedNum;
    const self = this;
    // Sync the REAL cursor to the selection first: pttbbs stores the board's
    // re-entry position from the real cursor on exit (getkeep) — leaving from
    // a stale cursor makes the NEXT board entry land somewhere else entirely
    // (local T1 navigation is zero-network; 2026-07-08 report).
    // 置底列選取同理，走多腿的 pinned 同步（4+N 腿，換下次進板落點正確）。
    if (num == null && this._canPinnedCursorSync()) {
      this._enqueuePinnedCursorSync('leave-pinned', function() {
        self._enqueueLeaveKey();
      }, function() {
        self._degradeToNative('離開列表逾時，已切至原生模式');
      });
      return;
    }
    if (num == null || this._serverCursorAt(num)) {
      // No selection (nothing to jump to) or the real cursor is already on
      // the selection — skip the sync leg (one round-trip).
      this._enqueueLeaveKey();
      return;
    }
    this._enqueueCursorSyncJump('leave-sync-jump', function() {
      self._enqueueLeaveKey();
    }, function() {
      self._degradeToNative('離開列表逾時，已切至原生模式');
    });
  },

  // A 類鍵（INPLACE_KEYS）的凍結交易 —— 本功能的 L1，形狀完全照抄 _beginLeave：
  // 畫面逐像素凍住 → （必要時）同步真游標 → 送真鍵 → 等真回應 → 採用真落點。
  // **不是** v5 退役的「模擬交易」（那是 client 自己算游標該去哪）；這裡送的是
  // 真的鍵、採用的是 server 的落點，只是全程不讓使用者看到原生鏡像。
  //
  // 為什麼 A 類值得這樣做（2026-07-10 黏性原生當初要解的三題，對 A 類同時消失）：
  //   閃動   —— 反覆 [ ] 不再 buffer↔原生 翻面
  //   丟 cache —— 沒有 _enterFunctionMode ⇒ _boardName 還在，落地走純 resume 快路徑
  //   banner —— 全程沒經過 active 的 catch-all
  _beginInplaceTransaction: function(bytes) {
    const r = transitionListSession(this.state, {
      type: 'key',
      keyClass: 'native-inplace'
    });
    this.state = r.next; // functionMode（吸收在途 settle／吞鍵），render 仍是 frozen
    this._freezeForTransaction();
    const self = this;
    const send = function() {
      self._enqueueInplaceKey(bytes);
    };
    // A 類鍵幾乎都是**對真游標所在那一列**動作的（thread 家族從游標找關聯文、
    // t 標記游標那一列），本地導覽零網路 ⇒ 真游標落後時必須先跳號同步。
    if (this._selectedNum != null && !this._serverCursorAt(this._selectedNum)) {
      this._enqueueCursorSyncJump('inplace-sync-jump', send, function() {
        self._degradeToNative('操作逾時，已切至原生模式');
      });
      return;
    }
    if (this._selectedNum == null && this._canPinnedCursorSync()) {
      this._enqueuePinnedCursorSync('inplace-pinned', send, function() {
        self._degradeToNative('操作逾時，已切至原生模式');
      });
      return;
    }
    send();
  },

  _enqueueInplaceKey: function(bytes) {
    const self = this;
    let landed = null;
    this._queue.enqueue({
      keys: bytes,
      kind: 'native-inplace',
      // 保證必有一幀可判定：thread() 找不到目標時回原位，畫面幾乎沒有變化。
      // \f 在 prompt／pmore／編輯器內都是零副作用的（協定 §6）。
      fullRepaint: true,
      // **不可以寫成 kind === 'clean-list'**（陷阱 T1）：這個鍵前面若剛跑過
      // inplace-sync-jump，舊版 server 虛擬螢幕的底列是空的（協定 §4 ✚），redrawwin
      // 重繪的是**現狀**而不是推進狀態 ⇒ \f 之後仍然不是 clean-list。newui 的
      // read.c#read_cmd_num 會重畫 footer（變 clean-list）；park 指紋兩代通吃。
      expect: function(snap, facts) {
        if (
          facts.curX <= 1 &&
          facts.curY >= 3 &&
          facts.curY <= facts.rows - 2 &&
          (facts.cursorRowNum != null || facts.kind === 'clean-list')
        ) {
          landed = facts;
          return true;
        }
        return false;
      },
      timeoutMs: CMD_PROBE_AFTER_MS,
      probeTimeoutMs: CMD_PROBE_WINDOW_MS,
      hardTimeoutMs: CMD_HARD_MS,
      onDone: function() {
        self.state = 'active';
        const inBuf =
          !!landed &&
          (landed.cursorRowNum != null
            ? (self._termBuf.listLineNums || []).indexOf(landed.cursorRowNum) !== -1
            : self._pinnedIndexOf(self._landedPinnedKey(landed)) !== -1);
        // 落點不在緩衝（`[` 跳到很遠的舊文）＝畫面本來就要換一份 ⇒ 走既有的
        // resume+rebuild（那時視野跳一下是合理的）。落在緩衝裡已有的置底列（對置底列
        // 按 t 之類）算在緩衝內：錨不動（不變量 N6）。
        if (inBuf) self._resumeInPlace(landed);
        else {
          self._resumeBuffer(landed);
          self._rebuild(landed);
        }
      },
      onFail: function() {
        self._degradeToNative('操作逾時，已切至原生模式');
      }
    });
  },

  // 回到 buffer 而**不動使用者的視野**。兩個呼叫端：
  //   1. A 類凍結交易落地（`_enqueueInplaceKey`）——畫面是凍住的 buffer；
  //   2. 退出文章回到列表（reducer `suspended --clean-list--> active`）——文章期間
  //      視口不在 DOM 上，錨與緩衝原封不動（不變量 6c）。
  // **不可以改用 _resumeBuffer**（陷阱 T2）：那一支是給「從原生鏡像回來、畫面本來
  // 就是 server 那一頁」設計的，會把 _topNum 重設成原生畫面第一列並設
  // _anchorOverride ⇒ 使用者自己捲出來的位置被 read.c 的分頁蓋掉，視野瞬間跳走。
  // 這裡只做兩件事：採用落點當選取／server 游標，然後把它帶進視野（不變量 N6）。
  // opts.keepView（endOverlayTrip）：PTT 的游標不是使用者移的 ⇒ 只記真游標，選取與視野都不動。
  _resumeInPlace: function(facts, opts) {
    const keepView = !!(opts && opts.keepView);
    this._holdReason = null;
    this._cancelResumeProbe();
    this._resumedAt = Date.now();
    this._breakChain();
    this._renderMode = 'buffer';
    this._setLoading(false);
    this._view.hideCursor();
    if (keepView) this._serverNum = facts.cursorRowNum;
    else if (facts && facts.cursorRowNum != null) {
      this._serverNum = facts.cursorRowNum;
      this._selectedNum = facts.cursorRowNum;
      this._selectedPinnedKey = null;
    } else if (this._pinnedIndexOf(this._landedPinnedKey(facts)) !== -1) {
      // 落在緩衝裡已有的置底列（無編號）：選取改記 pinned key，_serverNum 照實為 null。
      this._serverNum = null;
      this._selectedNum = null;
      this._selectedPinnedKey = this._landedPinnedKey(facts);
    }
    // 落地幀上有置底文＝板尾已確認（同 _seedAnchors／_resumeBuffer）。錨不動，但
    // 這是 server 剛告訴我們的事實，丟掉就會讓 pinned 尾巴被門控關掉（_sequence）。
    if (facts && !this._edgeDown) {
      for (let r = 3; r <= facts.rows - 2; ++r) {
        const t = (facts.rowTexts && facts.rowTexts[r]) || '';
        if (t.indexOf('★') >= 0 && isPinnedListRow(t)) {
          this._edgeDown = true;
          break;
        }
      }
    }
    // 同步重繪：把落地那一頁併回緩衝（t 的 tag 標記之類的逐列變化靠這一趟生效）。
    // 錨（_topNum/_topPinnedKey/_scrollFrac）一律不碰。
    this._forceRedraw();
    if (keepView) return;
    const seq = this._sequence();
    const pos = this._cursorPos(seq);
    if (pos >= 0 && !this._isPosVisible(seq, pos)) {
      this._scheduleReveal(pos, { block: 'nearest', behavior: 'auto' });
      this._forceRedraw();
    }
  },

  _enqueueLeaveKey: function() {
    const self = this;
    this._serverNum = null; // the landing (menu / main list) re-teaches it
    this._queue.enqueue({
      keys: '\x1b[D',
      kind: 'leave-board',
      expect: function(snap, facts) {
        if (facts.kind === 'menu' || facts.kind === 'clean-list') return true;
        // 封存文章的上一層是年份清單，不是列表也不是選單。
        const rows = facts.rowTexts || [];
        return isArchiveYearsScreen(rows[0], rows[rows.length - 1]);
      },
      timeoutMs: CMD_PROBE_AFTER_MS,
      probeTimeoutMs: CMD_PROBE_WINDOW_MS,
      hardTimeoutMs: CMD_HARD_MS,
      // onDone runs BEFORE the same settle's reducer pass: leaving a
      // MODE_SELECT list lands back on the MAIN list whose number space is
      // different (§8) — clear _boardName so the reducer path rebuilds.
      onDone: function() {
        if (self._selectMode) {
          self._selectMode = false;
          self._boardName = null;
        }
      },
      onFail: function() {
        self._degradeToNative('離開列表逾時，已切至原生模式');
      }
    });
  },

  // ---- T2 transactions (v5, M3) ---------------------------------------------

  // Freeze the window snapshot and clear the pipeline — shared preamble of
  // every serialized transaction (relative pair / leave / T2). flushPending,
  // NOT flush: an in-flight prefetch stays PAIRED so its on-the-wire response
  // can't become an ownerless settle that prematurely satisfies our expect
  // (live race) — the transaction serializes behind it.
  _freezeForTransaction: function() {
    this._typeAhead.close(); // 上一次凍結沒收尾的（queue 被 flush）不可以帶到這一次
    this._cancelScroll(); // 畫面要逐像素凍住 ⇒ 殘留的平滑動畫必須停掉
    this._breakChain();
    this._prunePivotOverride = undefined; // flush is silent — reset here
    this._queue.flushPending();
    this._expediteBackground();
    this._renderMode = 'frozen';
    this._setLoading(true);
    this._frozenStepBudgetMs = 0;
    this._armFrozenWatchdog();
    this._view.hideCursor();
    this._forceRedraw();
  },

  // The render is about to freeze behind a user transaction. If the wire is
  // still owned by a BACKGROUND prefetch, cut its remaining wait to ~a
  // round-trip (queue.expedite fires the ordinary \f probe, so the command
  // keeps its pairing — invariant 7 forbids flushing it). Without this the
  // frozen screen sat out the prefetch's whole soft/hard budget before the
  // user's first byte went out（回報：連按翻頁後開文/離板「畫面停住、顯示
  // 處理中，過一陣子才復原」）. Foreground kinds are left alone: transactions
  // stay strictly serialized with respect to each other.
  _expediteBackground: function() {
    const kind = this._queue.inFlightKind || '';
    if (kind.indexOf('prefetch') === 0 && this._queue.expedite)
      this._queue.expedite(250);
  },

  // Absolute backstop for the frozen render. Every freeze has its own timeout
  // path, but a callback that never runs (a reducer with no transition for the
  // event — e.g. _openFailed dispatched outside `opening` — or a silently
  // flushed command) would strand the list frozen FOREVER: screen never
  // repaints and every key is swallowed. Re-armed per freeze; a no-op if the
  // render already recovered, so it needs no clearing at the many unfreeze
  // points (only _cleanup tears it down).
  _armFrozenWatchdog: function() {
    let ms = FROZEN_WATCHDOG_MS;
    const budget = this._frozenStepBudgetMs;
    if (budget > ms) ms = budget <= FROZEN_WATCHDOG_MAX_MS ? budget : FROZEN_WATCHDOG_MAX_MS;
    this._setFrozenWatchdog(ms);
  },

  // Number jump: digits collected locally (overlay input), one serialized
  // jump transaction on commit. The landing page may be far outside the
  // buffer → rebuild from the landed facts instead of resuming stale anchors.
  _beginJumpCollect: function(firstDigit) {
    const self = this;
    if (!this._view.promptListInput) return; // no UI — stay put (tests)
    this._view.promptListInput('跳至第幾項：', firstDigit, function(val) {
      const num = val ? parseInt(val, 10) : NaN;
      if (!num || num <= 0) return; // cancelled / not a number: zero server
      const r = transitionListSession(self.state, { type: 'key', keyClass: 'transact' });
      self.state = r.next;
      self._beginJumpNumber(num);
    });
  },

  // opts.onDone／onFail：外部入口（列表快速捲動把手，js/list_fast_scroll.js）收閱讀紀錄用；
  // 鍵盤跳號不帶。
  _beginJumpNumber: function(num, opts) {
    const hooks = opts || {};
    this._freezeForTransaction();
    this._prunePivotOverride = null; // far jump: keep the landing segment
    const self = this;
    let landed = null;
    this._queue.enqueue({
      keys: jumpNumberKeys(num),
      kind: 'jump-number',
      expect: function(snap, facts) {
        // Jump-landing park fingerprint. The server CLAMPS an over-large
        // number to the last line (search_num) — accept any entry-area park
        // (the landed page is authoritative, whatever row it chose).
        if (facts.curY >= 3 && facts.curY <= facts.rows - 2 && facts.curX <= 1) {
          landed = facts;
          return true;
        }
        return false;
      },
      // 跳號腿一律 fullRepaint（詳見 _enqueueCursorSyncJump）.
      fullRepaint: true,
      timeoutMs: CMD_PROBE_AFTER_MS,
      probeTimeoutMs: CMD_PROBE_WINDOW_MS,
      hardTimeoutMs: CMD_HARD_MS,
      onDone: function() {
        // Adopt the landed page wholesale (it may be discontiguous with the
        // buffer): rebuild seeds anchors from the landed facts.
        self._prunePivotOverride = undefined;
        self.state = 'active';
        self._renderMode = 'buffer';
        self._setLoading(false);
        self._view.hideCursor();
        self._rebuild(landed);
        if (hooks.onDone) hooks.onDone();
      },
      onFail: function() {
        self._prunePivotOverride = undefined;
        self._degradeToNative('跳號逾時，已切至原生模式');
        if (hooks.onFail) hooks.onFail();
      }
    });
  },

  // 列表快速捲動把手（P30，js/list_fast_scroll.js）讀的現況。只在列表好讀緩衝、閒著、
  // 完整列表（搜尋結果／文摘是另一個編號空間，跳號會跳錯）時給；其餘 null ⇒ 把手不出現。
  //   lo／hi：緩衝裡最小／最大的編號；topNum：視口頂端那一篇；edgeDown：已補到板尾。
  fastScrollInfo: function() {
    if (this.state !== 'active' || this._renderMode !== 'buffer' || this._selectMode) return null;
    if (this._boardName == null) return null;
    const nums = this._termBuf.listLineNums || [];
    let lo = null;
    let hi = null;
    for (let i = 0; i < nums.length; ++i) {
      const n = nums[i];
      if (typeof n !== 'number') continue;
      if (lo == null || n < lo) lo = n;
      if (hi == null || n > hi) hi = n;
    }
    if (lo == null) return null;
    const pos = this.readingPosition();
    return {
      board: this._boardName,
      lo: lo,
      hi: hi,
      topNum: pos && pos.topNum != null ? pos.topNum : lo,
      edgeDown: !!this._edgeDown
    };
  },

  // 外部入口的跳號（快速捲動把手放開）：與鍵盤數字跳號同一條交易（_beginJumpNumber）。
  // 不在列表好讀緩衝、交易進行中 ⇒ 回 false、零送出。
  jumpToNumber: function(num, opts) {
    if (this.state !== 'active' || this._renderMode !== 'buffer') return false;
    if (!(num > 0)) return false;
    this._dropPendingViewport('user-key');
    const r = transitionListSession(this.state, { type: 'key', keyClass: 'transact' });
    this.state = r.next;
    this._beginJumpNumber(Math.floor(num), opts);
    return true;
  },

  // Key → whitelist class (the enumeration IS the contract —
  // docs/easy-reading-list.md §操作分類). Whitelist = navigation / open /
  // number jump / leave; anything else is 'passthrough' (one-key switch to
  // native + resend, _beginNativePassthrough) — never a SILENT passthrough,
  // and never a swallowed dead key (the retired noop/airlock pair).
  _classifyKey: function(e) {
    // Keys that produce NO bytes at all (CapsLock / F1-F12 / NumLock /
    // ScrollLock / unmappable Ctrl-Shift combos): swallow, never transition.
    // The passthrough contract assumes the un-prevented event still reaches
    // PTT through the native keyboard path, but TermKeyboard._onKeyDown drops
    // these too (KeyMap miss + key.length !== 1) — so a native excursion here
    // costs the buffer, the cache (inv. 15) and a sticky hold while the server
    // never moves, leaving a mirror of whatever page the prefetch last landed
    // on (2026-08「按 Caps Lock/F2 畫面跑掉」). The test IS the send path, so
    // no hardcoded key list can drift out of sync with it. Article easy
    // reading has the same guard as `e.key.length === 1` (easy_reading.js).
    if (keyEventToBytes(e) == null) return { class: 'ignore' };
    if (e.ctrlKey) return { class: 'passthrough' }; // Ctrl-P 發文 etc.
    // Navigation synonyms follow pttbbs read.c#read_nav_cmds (' ' / 'N' / KEY_PGDN /
    // Ctrl-F = next page, 'P' / KEY_PGUP / Ctrl-B = prev page, 'p'/'k'/KEY_UP,
    // 'n'/'j'/KEY_DOWN, '$'/KEY_END). Ctrl-F/Ctrl-B deliberately stay out:
    // ctrl combos keep their existing browser-shortcut boundary.
    switch (e.key) {
      case 'ArrowUp':
      case 'k':
      case 'p':
        return { class: 'nav', op: 'up' };
      case 'ArrowDown':
      case 'j':
      case 'n':
        return { class: 'nav', op: 'down' };
      case 'PageUp':
      case 'P':
        return { class: 'nav', op: 'pgup' };
      case 'PageDown':
      case ' ':
      case 'N':
        return { class: 'nav', op: 'pgdn' };
      case 'Home':
        return { class: 'nav', op: 'home' };
      case 'End':
      case '$':
        return { class: 'nav', op: 'end' };
      case 'Enter':
      case 'ArrowRight':
        return { class: this._selectedNum == null ? 'open-pinned' : 'open' };
      case 'ArrowLeft':
      case 'q':
      case 'e':
        // Leave-board family (read.c#read_nav_cmds q/e/KEY_LEFT → read_cmd_quit) — high-frequency, so a
        // first-class serialized transaction rather than an airlock.
        return { class: 'leave' };
      default:
        // Number jump (T2): digits collect locally in an overlay; committing
        // runs a single serialized jump transaction (_beginJumpNumber).
        if (/^[0-9]$/.test(e.key)) return { class: 'jump-digit', digit: e.key };
        // A 類鍵（INPLACE_KEYS，枚舉即合約——不變量 N5）：原地重繪，清單內容與
        // 編號空間都不變 ⇒ 走凍結交易，**全程不切原生**。pref 關掉時整組落回
        // passthrough（＝逐位元回到 2026-09-03 之前的行為）。
        if (
          e.key.length === 1 &&
          INPLACE_KEYS.indexOf(e.key) !== -1 &&
          this._autoResumeEnabled()
        )
          return { class: 'native-inplace', bytes: keyEventToBytes(e) };
        return { class: 'passthrough' };
    }
  },

  // Wheel (routed from App.mouse_scroll with the native pref mapping already
  // applied): execute the op through the SAME nav path as the keyboard.
  onWheel: function(op) {
    // 使用者自己動了 ⇒ 待還原的閱讀進度作廢（不可以在他捲動之後把畫面拉回去）。
    this._dropPendingViewport('user-wheel');
    if (this.state !== 'active' || this._renderMode !== 'buffer') return;
    this._moveSelection(op);
  },

  // 滾輪到邊（`App.mouse_scroll` 在放行給瀏覽器之前呼叫，dir: -1 上 / +1 下）。
  //
  // 為什麼需要它：捲動本身交給瀏覽器之後，demand 是由 scroll 事件驅動的——而
  // **捲不動就沒有 scroll 事件**。buffer 只有一頁時（內容高＝視口高，剛進板的
  // 常態）使用者往上滾，畫面不動也不補頁，看起來就是卡住。到邊的滾輪本身就是
  // 「請給我更多」的意思，這裡把它接回既有的 demand（零 byte 判斷，真正要不要
  // 送命令仍由 _maybeDemand 的水位規則決定）。
  onWheelAtEdge: function(dir) {
    // 使用者自己動了 ⇒ 待還原的閱讀進度作廢（不可以在他捲動之後把畫面拉回去）。
    this._dropPendingViewport('user-wheel');
    if (this.state !== 'active' || this._renderMode !== 'buffer') return;
    const screen = this._screen();
    if (!screen || !screen.getListScrollTop) return;
    const px = screen.getListScrollTop();
    const atEdge = dir < 0 ? px <= 0 : px >= this._maxScrollTop() - 1;
    if (!atEdge) return; // 還捲得動 ⇒ scroll 事件會處理
    this._maybeDemand(dir);
    const moreExpected = dir > 0 ? !this._edgeDown : !this._edgeUp;
    if (moreExpected && !this._queue.idle) this._setLoading(true);
  },

  // 原生捲動的 scroll 事件（`.listBodyView`，passive）。rAF 合併：捲動事件率遠高
  // 於一幀，而這裡每次要走一趟 O(序列長度) 的位置換算＋水位判斷。
  //
  // **絕不重繪**（不變量 2b 的紅線）：本地重繪會餵 term_buf 的 lineChangeds，
  // 一旦混進 settle 視窗就是「按住鍵永遠不 settle → queue expect 餓死」。捲動
  // 只做兩件事：更新錨、必要時補資料。
  onDomScroll: function() {
    if (this.state !== 'active' || this._renderMode !== 'buffer') return;
    if (this._scrollRaf != null) return;
    const self = this;
    const raf =
      typeof requestAnimationFrame === 'function'
        ? function(fn) { return requestAnimationFrame(fn); }
        : function(fn) { return setTimeout(fn, 16); };
    this._scrollRaf = raf(function() {
      self._scrollRaf = null;
      self._onScrollFrame();
    });
  },

  _onScrollFrame: function() {
    if (this.state !== 'active' || this._renderMode !== 'buffer') return;
    const screen = this._screen();
    if (!screen || !screen.getListScrollTop) return;
    const px = screen.getListScrollTop();
    const dir = px > this._lastScrollTop ? 1 : px < this._lastScrollTop ? -1 : 0;
    this._lastScrollTop = px;
    this._scrollAnimSettled(px); // 到站／逾時就把動畫狀態收掉
    this.captureScrollAnchor();
    if (!dir) return;
    this._maybeDemand(dir);
    // 到邊讀取中：視口已貼著 buffer 邊、server 端還有東西、而且有命令在飛
    // （上面那次 demand 或更早的鏈）。prefetch onDone/markEdge 會關掉它。
    const atEdge =
      dir > 0
        ? px >= this._maxScrollTop() - 1
        : px <= 0;
    const moreExpected = dir > 0 ? !this._edgeDown : !this._edgeUp;
    if (atEdge && moreExpected && !this._queue.idle) this._setLoading(true);
  },

  _maxScrollTop: function() {
    const screen = this._screen();
    const rowH = this._rowHeight();
    if (!screen || !(rowH > 0)) return 0;
    const B = this._bodyRows();
    return maxScrollTopFor({
      len: this._sequence().length,
      bodyRows: this._pageRows(),
      rowH: rowH,
      viewportPx: (screen.getListViewportPx && screen.getListViewportPx()) || B * rowH
    });
  },

  // 左鍵單擊某一列（App.mouse_click 已把 client 座標換成**渲染後**的列號）＝
  // 「把選取移到那一列並開文」，與原生滑鼠瀏覽的語意一致。
  //
  // 合約（不可放行到 App.onMouse_click）：那條會依 buf.mouseAction 與 server 的真實
  // 24 列幾何直接 conn.send('\x1b[A'×N + '\r')。畫面上是我們自己組的虛擬視窗，兩套
  // 座標並不對應 ⇒ 會開到別篇，而且繞過 CommandQueue（違反 v5 封閉互動 + 交易序列化）。
  // 這裡改成「解析出絕對索引 → 寫回序號錨 → 走鍵盤同一條 reducer/開文交易」。
  onMouseClick: function(renderRow, col) {
    // 使用者自己動了 ⇒ 待還原的閱讀進度作廢（不可以在他捲動之後把畫面拉回去）。
    this._dropPendingViewport('user-click');
    // 原生鏡像期間（passthrough/functionMode 的 native）不歸這裡管：呼叫端根本不會
    // 進來，但保險起見不處理也不提示，交給原生滑鼠瀏覽。
    if (this._renderMode === 'native') return;
    // renderRow 是**渲染後**的列號：header 之後就是整段序列（body 現在全部畫
    // 出來、由瀏覽器捲），所以 body index 直接是序列位置。
    const idx = renderRow - this.headerRows();
    if (this.state !== 'active' || this._renderMode !== 'buffer') {
      // 交易進行中（開文／leave／jump 的 frozen）：與鍵盤同樣的「吞掉但不靜默」。
      // 凍結交易（到底、跳號、補頁接合、原地重整）的話先記著這一篇，交易一結束還對得上
      // 就替使用者開（P47，_flushPendingClick）。
      const queued = idx >= 0 && this._queuePendingClick(renderRow, col);
      this._core.debugRecorder?.log('listSession.clickBusy', {
        state: this.state,
        renderMode: this._renderMode,
        queued: queued
      });
      if (this._view.flashListHint)
        this._view.flashListHint(queued ? '好讀列表：處理中，完成後開啟這篇…' : '好讀列表：處理中，請稍候…');
      return;
    }
    if (this._pendingClick) {
      // 交易剛結束、補開判定還沒跑就又點了：以這一下為準，排隊那張的標記收掉。
      this._pendingClick = null;
      this._setOpening(false);
    }
    const abs = this._clickedAbs(idx, col);
    if (abs == null) return;
    this._openAbs(abs);
  },

  // 點擊落在哪一筆（整份緩衝的絕對索引）；idx＝body 序列位置。header、可點起始欄左邊、
  // 短板補的空白列 ⇒ null。
  _clickedAbs: function(idx, col) {
    if (idx < 0) return null; // header
    // 可點起始欄（pref mouseListClickStart）與原生一致（避免點到左邊欄位誤開）。
    // 虛擬視窗的欄位與 server 的 readdoent 逐格對齊（buildListWindowLines 取的就是
    // 同一批 80 格 TermChar；relabelListCursorRow 只重寫 cols 0-6、labelListCursor
    // 的半形 '>' 只佔 cell 0），所以 comment_parse 的欄位表在這裡照樣成立。
    const rangeOn = !!(this._termBuf && this._termBuf.useMouseBrowsing);
    const start = this._view && this._view.mouseListClickStart;
    if (col < clickableColStart(2, rangeOn, start)) return null;
    const view = this.getListView();
    if (!view) return null;
    // idx >= seq.length ＝ 短板補到 bodyRows 的空白列（或 footer），沒有文章可點。
    const abs = idx < view.seq.length ? view.seq[idx] : null;
    return abs == null ? null : abs;
  },

  // 把選取移到第 abs 筆並開文（滑鼠單擊與 P47 的補開共用）。
  _openAbs: function(abs) {
    const nums = this._termBuf.listLineNums || [];
    this._selectedNum = nums[abs];
    this._selectedPinnedKey =
      this._selectedNum == null ? this._pinnedKeyAt(abs) : null;
    // 先同步重畫：_beginOpen 會立刻切 frozen 並定住當下的視窗快照，沒有這一步
    // 凍住的會是**點擊前**的游標位置（畫面看起來像點錯列）。
    this._forceRedraw();

    const keyClass = this._selectedNum == null ? 'open-pinned' : 'open';
    const r = transitionListSession(this.state, { type: 'key', keyClass: keyClass });
    this.state = r.next;
    for (let i = 0; i < r.actions.length; ++i) {
      const a = r.actions[i];
      if (a === 'begin-open') this._beginOpen();
      else if (a === 'begin-open-pinned') this._beginOpenPinned();
      else this._runAction(a, null);
    }
  },

  // ---- 忙時點的那一下（P47，js/list_pending_click.js）-------------------------

  // 記住最後點的那一篇（覆蓋前一次）；回傳有沒有記。置底文（沒有編號）、讀不出身分、
  // 開文中／讀文章中、pref 關 ⇒ 不記，照舊只閃提示。
  // 編號與身分取自**畫面上那一列**（term_view._listWindowLines，凍結時就是使用者看到的快照）：
  // 凍結期間緩衝可能已經被補頁／重建改掉，用 getListView 算出來的索引會指到別篇。
  _queuePendingClick: function(renderRow, col) {
    const queued = this._recordPendingClick(renderRow, col);
    // 排隊中被點的那張卡片先標「開啟中」（P45 同一個樣式；凍結交易中游標常不在那張上）。
    // 沒記成的話，只收**先前排隊**留下的標記：開文中（opening）再點不能把那張的標記收掉。
    if (queued) this._setOpening(true, renderRow);
    return queued;
  },

  _recordPendingClick: function(renderRow, col) {
    if (this._pendingClick) {
      this._pendingClick = null;
      this._setOpening(false);
    }
    if (!canQueueListClick(this.state, this._renderMode)) return false;
    if (!readEffectivePrefs().queueListClickWhenBusy) return false;
    const rangeOn = !!(this._termBuf && this._termBuf.useMouseBrowsing);
    if (col < clickableColStart(2, rangeOn, this._view && this._view.mouseListClickStart)) return false;
    const shown = (this._view && this._view._listWindowLines) || [];
    const text = shown[renderRow] ? rowToText(shown[renderRow]) : '';
    const num = parseListArticleNum(text);
    const identity = listRowIdentity(text);
    if (num == null || !identity || this._boardName == null) return false;
    this._pendingClick = {
      num: num,
      identity: identity,
      board: this._boardName,
      at: Date.now(),
      // 同身分好幾列時要比鄰居（list_pending_click.pendingClickDecision）。跟身分一樣取自畫面上
      // 的快照，不讀緩衝（凍結期間緩衝可能已被補頁／重建改掉）。
      neighbors: { prev: shownIdentityOf(shown, num - 1), next: shownIdentityOf(shown, num + 1) }
    };
    return true;
  },

  // 本地緩衝裡跟 id 同身分（作者＋主題）的列數。
  _countLocalIdentity: function(id) {
    const lines = this._termBuf.listLines || [];
    let n = 0;
    for (let i = 0; i < lines.length; ++i) {
      const x = lines[i] ? listRowIdentity(rowToText(lines[i])) : null;
      if (x && x.author === id.author && subjectMatches(x.subject, id.subject)) ++n;
    }
    return n;
  },

  _identityAtAbs: function(abs) {
    const lines = this._termBuf.listLines || [];
    return lines[abs] ? listRowIdentity(rowToText(lines[abs])) : null;
  },

  // 使用者自己按了鍵（term_view.onKeyDown）：作廢。
  cancelPendingClick: function() {
    if (!this._pendingClick) return;
    this._diag('listSession.pendingClick', { action: 'drop', reason: 'key' });
    this._pendingClick = null;
    this._setOpening(false);
  },

  // 交易可能結束的地方都問一次（settle 的最後、讀取中收掉之後）。
  _flushPendingClick: function() {
    const p = this._pendingClick;
    if (!p) return;
    const nums = this._termBuf.listLineNums || [];
    const view = this.state === 'active' && this._renderMode === 'buffer' ? this.getListView() : null;
    let abs = view ? nums.indexOf(p.num) : -1;
    // 要在目前畫得出來的序列裡（被黑名單／只看關注藏起來的不開）。
    if (abs >= 0 && view.seq.indexOf(abs) < 0) abs = -1;
    const d = pendingClickDecision({
      pending: p,
      state: this.state,
      renderMode: this._renderMode,
      now: Date.now(),
      board: this._boardName,
      rowIdentity: abs >= 0 ? this._identityAtAbs(abs) : null,
      sameIdentityCount: abs >= 0 ? this._countLocalIdentity(p.identity) : 0,
      neighborsNow: { prev: this._localIdentityAt(p.num - 1), next: this._localIdentityAt(p.num + 1) }
    });
    if (d.action === 'wait' || d.action === 'none') return;
    this._pendingClick = null;
    this._diag('listSession.pendingClick', { action: d.action, reason: d.reason || null, num: p.num });
    if (d.action === 'open') {
      // _beginOpen 會改標游標那張（選取已移到這篇）。
      this._openAbs(abs);
      return;
    }
    this._setOpening(false);
    if (d.reason === 'moved' && this._view.flashListHint)
      this._view.flashListHint('好讀列表：剛剛點的文章已不在原處，沒有開啟');
  },

  // ---- 右鍵選單「前已讀後未讀」(pttbbs b_mark_read_unread) --------------------

  // 純查詢、零副作用：右鍵選單問「這一列做得了嗎、對象是第幾篇」。回 null ＝
  // 那個選單項不出現（條件全收在這裡，React 端不重複判斷）。
  markReadTargetAtRow: function(renderRow) {
    if (this.state !== 'active' || this._renderMode !== 'buffer') return null;
    const idx = renderRow - this.headerRows();
    if (idx < 0) return null; // header
    const view = this.getListView();
    // idx >= seq.length ＝ 短板補到 bodyRows 的空白列（或 footer）。
    if (!view || idx >= view.seq.length) return null;
    const abs = view.seq[idx];
    if (abs == null) return null;
    // 置底文不支援：沒有序號 ⇒ sync leg 的 `<num>\r` 無從送起，而且它的時間戳
    // 當「界線」語意也不對（置底恆排在最前面）。
    const num = (this._termBuf.listLineNums || [])[abs];
    if (num == null) return null;
    return { num: num };
  },

  // 需求的三步：真游標移到那一列 → `v` → `w` + Enter。回 true ＝我接手了。
  //
  // 為什麼**不能**一次送 'vw\r'：`v` 沒成功進 prompt 時（列表為空、畫面偏移），
  // `w` 會落回列表按鍵 b_call_in（對該列作者送呼叫器）、`\r` 會開文。兩步一定要
  // 序列化，而且第一步的 expect 必須確認 prompt 真的出現才准送第二步。
  //
  // 全程是凍結交易（resumeOnLanding，見 _beginLandingTransaction）：不切原生鏡像，
  // w⏎ 落回列表那一幀直接 rebuild 回好讀（已讀標記全變，累積 buffer 過時）。PTT
  // 拒絕（vmsg 等按鍵）或落點認不出 ⇒ 停在原生鏡像，由靜置探針接手。pref
  // enableListNativeAutoResume 關掉＝舊行為：完成後停在原生、不自動回來。
  markReadUnreadBefore: function(num) {
    if (this._renderMode === 'native') return false; // 沒接管，交給一般路徑
    if (this.state === 'opening') {
      if (this._view.flashListHint)
        this._view.flashListHint('好讀列表：開啟文章中，請稍候…');
      return true;
    }
    if (this.state === 'functionMode' && this._renderMode === 'frozen') {
      if (this._view.flashListHint)
        this._view.flashListHint('好讀列表：指令處理中，請稍候…');
      return true;
    }
    if (this.state !== 'active') return false;
    if (num == null) return false;

    // 先把選取移到目標並**同步重畫**：_beginPassthroughBytes 會立刻凍住畫面，
    // 少了這一步凍住的是點擊前的游標位置（看起來像點錯列）。同 onMouseClick。
    this._selectedNum = num;
    this._selectedPinnedKey = null;
    this._forceRedraw();
    // 使用者的閱讀進度（視口頂端）交給閱讀紀錄：切原生 → resume → rebuild 會改採
    // PTT 分頁的視窗頂端（_seedAnchors），不記就回不來。決策表 'mark-read-before'：
    // 完成／失敗都回原處（rebuild 時 _adoptPendingViewport 驗證）。
    const rr = recordFor(this._core);
    const bm = rr.begin('mark-read-before', { list: this.readingPosition(), listOwner: this });

    const self = this;
    // 第二步的判定畫面：expect 收到的 facts 就是結論這道命令的那一幀，留著給
    // onDone 決定提示措辭（成功 vs PTT 拒絕）。
    let applyFacts = null;
    this._beginPassthroughBytes(
      [
        {
          keys: 'v',
          kind: 'mark-read-prompt',
          // 掃整個畫面：prompt 在 row 22，只看底列會永遠判否。
          expect: function(snap, facts) {
            return markReadPromptShown(facts.rowTexts);
          },
          onFail: function() {
            rr.end(bm, 'fail');
            self._degradeToNative('設定已讀未讀逾時，已切至原生模式');
          }
        },
        {
          keys: 'w\r', // getdata 是整行輸入（vgets）⇒ 必須補 Enter
          kind: 'mark-read-apply',
          // 回應有兩種：正常是 FULLUPDATE 的列表（prompt 消失），錯誤是 vmsg 的
          // 等按鍵畫面（prompt 那一列還留著，所以要另外認拒絕句）。打字回顯那一幀
          // prompt 還在、也沒有拒絕句 ⇒ 不算落地（同 mark_all_read 的第二步）。
          expect: function(snap, facts) {
            applyFacts = facts;
            return (
              markReadRejected(facts.rowTexts) || !markReadPromptShown(facts.rowTexts)
            );
          },
          onFail: function() {
            rr.end(bm, 'fail');
            self._degradeToNative('設定已讀未讀逾時，已切至原生模式');
          },
          onDone: function() {
            rr.end(bm, 'done');
            if (!self._view.flashListHint) return;
            const rejected = !!applyFacts && markReadRejected(applyFacts.rowTexts);
            // 拒絕畫面（vmsg）一定停在原生；成功時只有 pref 關掉才停在原生。
            const native = rejected || !self._autoResumeEnabled();
            self._view.flashListHint(
              (rejected
                ? 'PTT 不接受這篇當參考點，已讀記錄沒有變動（請改用其它文章）。'
                : '已將第 ' + num + ' 篇（含）以前設為已讀、以後設為未讀。') +
                (native ? '已切至原生' + nativeResumeHint() : ''),
              4000,
              rejected ? HINT_ERROR : undefined
            );
          }
        }
      ],
      // 不閃「切原生」提示：結論由上面那句在落地後補（兩句連著閃會互相蓋掉）。
      { kind: 'mark-read', hint: null, resumeOnLanding: true }
    );
    return true;
  },

  // ---- 右鍵選單「稍後再讀」（P53，列表的列沒有 AID ⇒ 按 Q 問）----------------

  // 純查詢：跟「前已讀後未讀」同一組條件（active＋buffer、不是 header／空白列／置底文）。
  // 自動回好讀（enableListNativeAutoResume）關掉時不給：那條路的游標同步失敗仍會照送
  // （_beginPassthroughBytes），Q 落在別列就收錯篇。
  readLaterTargetAtRow: function(renderRow) {
    if (!this._autoResumeEnabled()) return null;
    return this.markReadTargetAtRow(renderRow);
  },

  // 選取（游標）那一列的渲染列號，餵給上面這類 *AtRow 查詢；沒接手畫列表 ⇒ null。
  cursorRenderRow: function() {
    if (this.state !== 'active' || this._renderMode !== 'buffer') return null;
    const view = this.getListView();
    return view ? this.headerRows() + view.cursorPos : null;
  },

  // 兩步：真游標移到那一列 → `Q`（bbs.c#view_postinfo 資訊框）→ 空白關框。回 true ＝接手。
  // 在列表裡 Q 的 FULLUPDATE 只是重畫列表、游標不動（read.c 的 i_read_key），所以關框
  // 落地那一幀就是原本的列表，凍結交易直接 rebuild 回好讀。
  // 第二步只在第一步認出資訊框（postInfoAnswer）之後才送：框沒出現（畫面偏移、PTT 沒反應）
  // ⇒ 逾時切原生，不送空白（列表上的空白是翻頁）。onAnswer({ aid, board } | null) 只在
  // 框關掉、回到列表之後才叫。
  readLaterAt: function(num, onAnswer) {
    if (this._renderMode === 'native') return false;
    if (this.state === 'opening' || (this.state === 'functionMode' && this._renderMode === 'frozen')) {
      if (this._view.flashListHint) this._view.flashListHint('好讀列表：指令處理中，請稍候…');
      return true;
    }
    if (this.state !== 'active' || num == null || !this._autoResumeEnabled()) return false;

    this._selectedNum = num;
    this._selectedPinnedKey = null;
    this._forceRedraw();
    const rr = recordFor(this._core);
    const bm = rr.begin('read-later-list', { list: this.readingPosition(), listOwner: this });

    const self = this;
    let answer = null;
    const fail = function() {
      rr.end(bm, 'fail');
      self._degradeToNative('讀不到文章代碼，已切至原生模式');
    };
    this._beginPassthroughBytes(
      [
        {
          keys: 'Q',
          kind: 'read-later-info',
          // 不可以尾附 \f：會被資訊框的 pressanykey 吃掉當成關框（同 aid_navigation.queryPostAid）。
          fullRepaint: false,
          expect: function(snap, facts) {
            const a = postInfoAnswer(facts.rowTexts, facts.rows);
            if (!a) return false;
            answer = a.info;
            return true;
          },
          onFail: fail
        },
        {
          keys: KEY_DISMISS,
          kind: 'read-later-dismiss',
          // 框收掉、回到列表（游標在編號列行首）才算落地；框還在 ⇒ 繼續等。
          expect: function(snap, facts) {
            return facts.kind === 'clean-list' && postInfoAnswer(facts.rowTexts, facts.rows) === false;
          },
          onFail: fail,
          onDone: function() {
            rr.end(bm, 'done');
            if (onAnswer) onAnswer(answer);
          }
        }
      ],
      { kind: 'read-later', hint: null, resumeOnLanding: true }
    );
    return true;
  },

  // ---- actions ---------------------------------------------------------------

  _seed: function(facts) {
    this._dropPendingViewport('seed');
    this._holdReason = null;
    this._cancelResumeProbe();
    this._breakChain();
    // _lastReadTitle deliberately NOT reset: pttbbs's currtitle is per-login
    // global (readdoent compares it in every board), and a title key doesn't
    // depend on the number space. The seed frame re-teaches anyway.
    this._view.resetListAccumulation();
    this._termBuf.listLines = [];
    this._termBuf.listLineNums = [];
    this._boardName = facts.boardName;
    // 編號空間（離開搜尋結果時 leave-board 靠它強制 rebuild，不變量 §8）。
    this._selectMode = listModeOf(facts) === 'select';
    this._edgeUp = false;
    this._edgeDown = false;
    this._stallUp = false;
    this._stallDown = false;
    this._fillPages = 0;
    this._renderMode = 'buffer';
    this._view.hideCursor();
    this._seedAnchors(facts);
    this._forceRedraw(); // synchronous: accumulates this page into the buffer
    if (this._selectedNum == null && this._selectedPinnedKey == null)
      this._selectLastNumbered();
    // Same as _rebuild: an engage landing mid-board (getkeep restored the read
    // cursor above the newest article) leaves the window short — blank rows below
    // and NOTHING buffered there. Background fill only pages UP; without this the
    // gap never fills until the user presses ↓ (問題1), and the down-prefetch's
    // markEdge never fires so _edgeDown stays false → the whole pinned tail is
    // gated out (問題2b). Fill the visible window downward first; start-fill's
    // upward _maybeFill runs right after (defers while this leg is in flight, then
    // the demand chain's onDone falls back to it).
    this._demandDownIfWindowShort();
  },

  // Fill the visible window downward when the landing page is short (window taller
  // than the buffer below the top anchor = real blank rows), the bottom edge is not
  // yet confirmed, and the queue is idle. Shared by _seed and _rebuild. Guard is
  // intentional: an unconditional demand would probe past a FULL landing page — at
  // a board end that is a zero-response PgDn whose timeout→\f probe races the hard
  // timeout into an ownerless settle (spurious functionMode banner). See
  // docs/easy-reading-list.md 已知限制「滿版落點不得探測」.
  _demandDownIfWindowShort: function() {
    const seq = this._sequence();
    if (!seq.length) return;
    // 有待還原的錨時以**它**為視口頂端：錨列進了緩衝但下方不足一個視窗 ⇒ 捲不到
    // 那裡（_tryApplyPendingViewport 會一直等），要補的是它下面。
    const pending = this._pendingTopPos(seq);
    const top = pending !== -1 ? pending : this._viewportTopPos(seq);
    if (
      seq.length < top + this._bodyRows() &&
      !this._edgeDown &&
      !this._stallDown &&
      this._queue.idle
    )
      this._enqueuePrefetch(false, 'key');
  },

  // `edge`（選用）＝'up'／'down'，落點已經**確定**是那一端的邊界時帶。
  // 必須在這裡套而不是讓呼叫端事後補：下面的 _demandDownIfWindowShort 就看
  // `_edgeDown`，板上沒有置底文時 _seedAnchors 確認不了邊界 ⇒ 會在真板尾送一個
  // 零回應的 PgDn（docs/easy-reading-list.md「滿版落點不得探測」那條已知限制）。
  _rebuild: function(facts, edge) {
    this._breakChain();
    // _lastReadTitle kept: title keys are number-space independent (see _seed).
    this._view.resetListAccumulation();
    this._termBuf.listLines = [];
    this._termBuf.listLineNums = [];
    this._boardName = facts ? facts.boardName : this._boardName;
    if (facts) this._selectMode = listModeOf(facts) === 'select';
    this._edgeUp = false;
    this._edgeDown = false;
    this._stallUp = false;
    this._stallDown = false;
    this._fillPages = 0;
    this._seedAnchors(facts);
    if (edge === 'up') this._edgeUp = true;
    else if (edge === 'down') this._edgeDown = true;
    this._forceRedraw();
    if (this._selectedNum == null && this._selectedPinnedKey == null)
      this._selectLastNumbered();
    // The landing page may sit mid-board with NOTHING buffered below (e.g. a
    // MODE_SELECT exit lands on the account's read cursor over a PARTIAL
    // server frame) — the window would render blank rows until the user
    // happens to press a key. Fill the visible window downward FIRST (shared
    // guard with _seed), then the upward background fill takes over (the demand
    // chain's onDone falls back to _maybeFill).
    this._demandDownIfWindowShort();
    this._maybeFill();
  },

  // Adopt the native screen's cursor + window top as our anchors (facts from a
  // clean-list settle): the window then renders EXACTLY what native shows.
  // The bottom edge is confirmed when a ★pinned row is on screen — 置底文 exist
  // only on the board's last page (read.c bottom_line..last_line); without any
  // pinned row the edge stays unknown and demand discovers it later.
  _seedAnchors: function(facts) {
    this._serverNum = facts ? facts.cursorRowNum : null;
    this._selectedNum = facts ? facts.cursorRowNum : null;
    this._selectedPinnedKey = null;
    this._topNum = null;
    this._landingFit = null;
    // 錨的三個欄位是一組，重設要一起（漏掉 pinned key 會讓 _anchorPos 拿舊的
    // 置底列去對位，畫面定位到別的地方）。
    this._topPinnedKey = null;
    this._scrollFrac = 0;
    if (facts) {
      for (let r = 3; r <= facts.rows - 2; ++r) {
        if (facts.nums[r] != null) {
          this._topNum = facts.nums[r];
          break;
        }
      }
      let hasPinned = false;
      for (let r = 3; r <= facts.rows - 2; ++r) {
        const t = facts.rowTexts[r] || '';
        if (t.indexOf('★') >= 0 && isPinnedListRow(t)) {
          hasPinned = true;
          break;
        }
      }
      if (hasPinned) this._edgeDown = true;
      this._armLandingFit(facts);
      if (this._selectedNum == null) {
        const ct = facts.rowTexts[facts.curY] || '';
        if (isPinnedListRow(ct) && ct.indexOf('★') >= 0) {
          this._selectedPinnedKey = pinnedRowKey(ct);
          return;
        }
      }
    }
  },

  // Background fill: page UP (older articles — we enter at the newest) until
  // enough visible rows, the page cap, or the top edge. One command at a time,
  // chained via onDone — never in parallel with anything.
  _maybeFill: function() {
    if (this.state !== 'active') return;
    // 往上補把待還原的錨帶進來之後，下方可能還不夠捲到它（見 _demandDownIfWindowShort）。
    if (this._pendingViewport && this._queue.idle) this._demandDownIfWindowShort();
    if (this._edgeUp || this._stallUp) return;
    if (!this._queue.idle) return;
    // 待還原的錨還沒進緩衝：不論預抓目標是否已滿，都再往上補（上限兩頁——視口
    // 頂端離游標不到一頁，落點頁再往上一頁一定蓋得到；錨真的找不到由
    // _tryApplyPendingViewport 的逾時／到頂丟棄）。上限**自己計數**（upFills），
    // 不可以看 _fillPages：往下的 demand 每頁也會累加它，實測
    // 往下補了 4 頁 ⇒ 共用計數就永遠不往上補。
    const pv = this._pendingViewport;
    const wantAnchor =
      !!pv && pv.adopted && this._pendingTopPos(this._sequence()) === -1 &&
      (pv.upFills || 0) < 2;
    if (
      !wantAnchor &&
      shouldStopListPrefetch({
        visibleCount: this._visibleIndices().length,
        target: this._fillTarget,
        pageCount: this._fillPages,
        maxPages: FILL_MAX_PAGES
      })
    )
      return;
    if (wantAnchor) pv.upFills = (pv.upFills || 0) + 1;
    this._enqueuePrefetch(true, 'fill');
  },

  // Demand prefetch: keep TWO full pages of rows buffered beyond the window in
  // the direction of travel (one page was too late — the fetch only started
  // once the user was about to hit the edge, so every boundary crossing waited
  // out the full serialized round-trips; two pages of headroom lets the chain
  // finish before the user gets there). Only the direction of travel is
  // extended — in a small buffer everything is "near" both edges.
  _maybeDemand: function(direction) {
    if (this.state !== 'active' || !this._queue.idle) return;
    const seq = this._sequence();
    if (!seq.length) return;
    const top = this._viewportTopPos(seq);
    const B = this._bodyRows();
    if (direction < 0 && top < 2 * B && !this._edgeUp && !this._stallUp)
      this._enqueuePrefetch(true, 'key');
    else if (
      direction > 0 &&
      seq.length - (top + B) < 2 * B &&
      !this._edgeDown &&
      !this._stallDown
    )
      this._enqueuePrefetch(false, 'key');
  },

  // term_view.accumulateListLines evicted rows past MAX_LIST_ROWS on this end:
  // clear the edge flag so demand can re-fetch the dropped segment. The buffer
  // edge moved under the chain → its landed reference may now be discontiguous
  // with the surviving segment: re-anchor.
  noteEvicted: function(direction) {
    if (direction < 0) {
      this._edgeUp = false;
      this._stallUp = false;
    } else {
      this._edgeDown = false;
      this._stallDown = false;
    }
    this._chainState = null;
  },

  // term_view.accumulateListLines：往 direction 補進來的頁被總列數硬上限整段砍回去
  //（隱藏列連續超過 MAX_LIST_TOTAL_ROWS，evictListBuffer 註解）⇒ 這個方向再補也不會
  // 有進展，停手（demand／fill 都不再往這邊送）。**不是**邊界：不設 _edgeUp/_edgeDown
  //（_edgeDown 會放出置底文）。重建緩衝或那一端之後被 evict 時解除（noteEvicted）。
  noteGrowthStalled: function(direction) {
    if (direction < 0) this._stallUp = true;
    else this._stallDown = true;
    this._chainState = null;
    this._core.debugRecorder?.log('listSession.growthStalled', {
      dir: direction,
      len: (this._termBuf.listLineNums || []).length
    });
  },

  // Teach the last-read SUBJECT (pttbbs currtitle mirror). Called frame-taught
  // (accumulate spotted a server-styled row → its subject) and actively on our
  // own serialized open. Render re-paints every row whose subject matches.
  // A masked row (「[已封鎖]」) hides the real subject: the server's currtitle is
  // now something we don't know ⇒ forget ours instead of tinting every such row.
  noteLastRead: function(title) {
    if (title) this._lastReadTitle = isMaskedListSubject(title) ? null : title;
  },

  // Invalidate the prefetch chain: the server cursor is no longer where the
  // last prefetch left it (another command went out / an external response
  // arrived / the buffer was rebuilt). The next prefetch re-anchors (two legs).
  _breakChain: function() {
    this._chainState = null;
  },

  // Pivot for pruneListToSegment (term_view.accumulateListLines): normally the
  // selection's segment survives; while an End jump is in flight the override
  // is null (= keep the LARGEST-number segment, the landing page), while a
  // Home jump keeps article 1's segment.
  // evict／prune 的樞紐＝**視口頂那一列的序號**（使用者眼前的位置），退路才是選取。
  // 見 evictListBuffer 的註解：游標可以離視口很遠，用它當樞紐會丟掉眼前的內容。
  //
  // 但**遠跳期間例外**，而且這個例外是使用者回報的 bug：「跳之前的視口頂」距離
  // 落點極遠 ⇒ evictListBuffer 的「砍離樞紐最遠的那一端」正好就是剛落地的那一頁。
  // 實錄（2026-09-10 回報「Home/End 有時失效、體感只是移到列表頂/底部」）：落點頁正確（End → 真板尾 351832..351846），但約
  // 兩百毫秒後 prefetch 用**舊**緩衝邊界當 anchor 跳號（送 340111 + CR），把 server
  // 游標一起拉回舊位置 ⇒ 整個跳躍被抹平。條件是緩衝已吃滿 MAX_LIST_ROWS=300，
  // 所以症狀是「有時」——剛進板列少時 evict 不觸發，prune 的覆寫就能正常留住落點。
  //
  // 兩道一起修才完整：
  //   1. accumulateListLines 改成 prune 先、evict 後 ⇒ 不相干的舊段先整段丟掉，
  //      evict 量到的列數才是對的（遠跳時通常直接變 no-op）；
  //   2. 這裡——落點頁**與緩衝連續**時沒有洞可 prune（例：緩衝底端剛好接著板尾），
  //      那一道救不了，仍要靠樞紐本身指向落點那一側。
  // null ⇒ sel=Infinity（只從小號端砍，留住 End 的板尾）；1 ⇒ 只從大號端砍
  //（留住 Home 的第 1 篇）。
  evictPivot: function() {
    if (this._prunePivotOverride !== undefined) return this._prunePivotOverride;
    if (this._topNum != null) return this._topNum;
    return this._selectedNum;
  },

  // ANCHORED prefetch (v4-stabilize bug 3: 往上讀卡住/亂跳頁). The single real
  // cursor may sit anywhere after an open/functionMode excursion — blindly
  // paging from there fetches pages around the CURSOR, filling the middle of
  // the buffer instead of extending the edge the user is scrolling toward (and
  // mid-buffer insertions defeat the top-only scroll compensation). So every
  // prefetch is a serialized command PAIR:
  //   1. jump to the buffer-edge article number (re-home the real cursor; the
  //      jump-settle fingerprint is park-in-entry + target number — the bottom
  //      row stays EMPTY until the next response, protocol doc §4 ✚);
  //   2. PgUp/PgDn — cursor number moving past the anchor = a new page (edge
  //      growth guaranteed contiguous), unchanged = the board edge.
  // CHAINED same-direction prefetch skips leg 1: the previous page command's
  // landed cursor is a confirmed server position (nothing else touched the
  // server since — _breakChain() guards every such point), so a direct
  // PgUp/PgDn extends the edge contiguously with ONE round-trip. The reference
  // point for moved/edge is then the last landed row instead of the anchor
  // (a PgDn parks the cursor on the NEW page's TOP, not the buffer's bottom
  // edge — anchor equality would misread every chained page as edge).
  // origin picks the CHAIN rule for the next page (each is self-bounding, so a
  // chain never crosses triggers — that would make the offline gating and the
  // stop condition nondeterministic):
  //   'fill' → _maybeFill (target / page-cap bounded)
  //   'key'  → _maybeDemand (stops once the headroom margin is buffered)
  _enqueuePrefetch: function(up, origin) {
    const dir = up ? -1 : 1;
    const chained = this._chainState !== null && this._chainState.dir === dir;
    const base = chained
      ? this._chainState.lastLanded
      : bufferEdgeNum(this._termBuf.listLineNums, dir);
    // 每一次補頁的起因與當下視口（錄製期間）：「補頁停不下來」要看的是 top 有沒有
    // 隨補頁增加（demand 的水位是 top < 2B）。
    if (this._core.debugRecorder && this._core.debugRecorder.isRecording) {
      const seq = this._sequence();
      this._diag('listSession.prefetch', {
        origin: origin,
        dir: dir,
        chained: chained,
        base: base,
        top: seq.length ? this._viewportTopPos(seq) : null,
        topNum: this._topNum,
        len: seq.length,
        B: this._bodyRows()
      });
    }
    if (base == null) {
      // buffer 裡一列編號都沒有 ⇒ 沒有錨點可跳，這條腿送不出去。reducer 的
      // 不變量 17 守門後不該再發生；真發生了就是「卡在這一頁、按鍵沒反應」的
      // 那個死局，留一則診斷讓下次的 debug 錄製檔一眼看得到（不變量 7f）。
      this._setLoading(false);
      this._core.debugRecorder?.log('listSession.noAnchor', {
        state: this.state,
        origin: origin,
        dir: dir
      });
      return;
    }
    const self = this;
    const markEdge = function() {
      if (up) self._edgeUp = true;
      else self._edgeDown = true;
      self._chainState = null;
      self._setLoading(false); // an edge-waiting user has their answer
      // A confirmed bottom edge un-gates the pinned tail (windowVisibleSequence)
      // — repaint so 置底文 appear, exactly like native's last page.
      self._forceRedraw();
      // 待還原的閱讀進度還在等往上補：rebuild 當下佇列被往下的 demand 佔住，
      // _maybeFill 那時直接返回了，而到邊的鏈不會自己交回背景補頁 ⇒ 錨在落點頁
      // 之上時永遠等不到。
      if (self._pendingViewport) self._maybeFill();
    };
    if (!chained) {
      this._queue.enqueue({
        keys: String(base) + '\r',
        kind: up ? 'prefetch-anchor-up' : 'prefetch-anchor-down',
        expect: function(snap, facts) {
          // Jump-landing park fingerprint (protocol §4 ✚: bottom row stays
          // empty → never clean-list; a \f redraw would not change that, §6).
          return (
            facts.cursorRowNum === base &&
            facts.curY >= 3 &&
            facts.curY <= facts.rows - 2 &&
            facts.curX <= 1
          );
        },
        // 跳號腿一律 fullRepaint（詳見 _enqueueCursorSyncJump）.
        fullRepaint: true,
        // Background work must never hold the foreground hostage: cap the
        // absolute wait well under the queue default (10s). A user pressing
        // against the buffer edge sees 「讀取中…」 for at most this long
        // before the benign edge answer (markEdge) unblocks navigation.
        timeoutMs: CMD_PROBE_AFTER_MS,
        probeTimeoutMs: CMD_PROBE_WINDOW_MS,
        hardTimeoutMs: PREFETCH_HARD_MS,
        onDone: function() {
          self._serverNum = base;
        },
        // Anchor failed (article deleted / weird screen): drop the queued page
        // command too — paging from an unknown position is exactly the bug.
        onFail: function() {
          self._serverNum = null;
          markEdge();
          // Only cancel OUR paired page command: pending may already hold a
          // user transaction (its preamble flushPending-ed the page command
          // and queued itself behind this anchor) — a full flush would kill
          // it silently and strand the session frozen.
          self._queue.flushPendingKind('prefetch');
        }
      });
    }
    this._queue.enqueue({
      keys: up ? '\x1b[5~' : '\x1b[6~',
      kind: up ? 'prefetch-up' : 'prefetch-down',
      expect: function(snap, facts) {
        const now = facts.cursorRowNum;
        if (facts.kind !== 'clean-list') {
          // 第二道防線（2026-07-11 錄製檔）：板尾短頁仍可能被分類 transient，
          // 但 park 指紋（entry 區 col≤1）＋序號相對 base 的位移已足以確定
          // 落點——不收腿就是 timeout→探針 miss→無主 settle→誤降級。null 在
          // transient 幀可能只是半繪解析不到，不得判 edge（等探針的全幅幀）。
          const parked =
            facts.curY >= 3 && facts.curY <= facts.rows - 2 && facts.curX <= 1;
          if (!parked || now == null) return false;
          if (up ? now < base : now > base) return { moved: true, landed: now };
          if (now === base) return { edge: true, landed: now };
          return false;
        }
        // A PgDn on the TRUE last page parks the cursor on a 置底 row (no
        // number → null): that IS the board edge (same precedent as
        // _requestEnd, invariant 3). Without this the response never matches,
        // the leg dies as a hard-timeout miss, and the \f probe's late frame
        // becomes an ownerless settle that the catch-all degrades on (live
        // 2026-07-08「畫面偏離列表格式」誤降級). Pinned rows only exist on the
        // last page, so an UP leg can never legitimately land there.
        if (now == null) return up ? false : { edge: true, landed: null };
        if (up ? now < base : now > base) return { moved: true, landed: now };
        if (now === base) return { edge: true, landed: now };
        return false;
      },
      // The board-edge probe gets ZERO response (cursor already at the end,
      // live-tested). v5: the short quiet window only TRIGGERS the queue's \f
      // probe — the probed full frame then answers deterministically (cursor
      // still on base → {edge:true} judged by CONTENT, old invariant 7's
      // RTT-adaptive timeout retired). No \f on the page key itself: a moved
      // page already responds deterministically (doubling traffic buys nothing).
      timeoutMs: CMD_PROBE_AFTER_MS,
      probeTimeoutMs: CMD_PROBE_WINDOW_MS,
      hardTimeoutMs: PREFETCH_HARD_MS, // background: same as the anchor leg
      onDone: function(r) {
        self._fillPages++;
        self._serverNum = r.landed;
        if (r.edge) markEdge();
        else {
          self._setLoading(false); // new rows arrived — edge wait (if any) over
          self._chainState = { dir: dir, lastLanded: r.landed };
          if (origin === 'key') {
            self._maybeDemand(dir);
            // Demand satisfied (nothing enqueued → queue idle): hand back to
            // the background fill so a rebuild's up-fill isn't starved by the
            // window-first demand pass (_maybeFill no-ops while busy).
            self._maybeFill();
          } else self._maybeFill();
        }
      },
      // Prefetch timeout is BENIGN: treat as the edge and stop paging that way
      // — never flips the mode (the user keeps scrolling what we have).
      onFail: function() {
        self._serverNum = null;
        markEdge();
      }
    });
  },

  // Two-stage serialized open: jump-to-number (expect: cursor landed on it),
  // then Enter (expect: article). The jump prompt's odd settles are EXPECTED
  // inside the opening state — this is why v3's "跳序號亂 settle" is safe here.
  _beginOpen: function() {
    const num = this._selectedNum;
    if (num == null) return;
    this._cancelScroll(); // 同 _freezeForTransaction
    // Active last-read teaching: opening this article sets the server's
    // currtitle to its subject (bbs.c#read_post) — capture it now so the return
    // frame needn't be relied on (partial frames may show no styled row).
    const lrIdx = (this._termBuf.listLineNums || []).indexOf(num);
    const lrSubject =
      lrIdx >= 0 ? subjectOfListRow(this._termBuf.listLines[lrIdx]) : null;
    // The article WE are opening, by number — the only number that is known to
    // match the post actually on screen. _selectedNum is not: while the list is
    // rendered natively (functionMode / list easy reading off) the cursor moves
    // without us and _selectedNum keeps its stale value. See currentAnchor.
    this._openedNum = num;
    this._renderMode = 'frozen';
    this._setLoading(true);
    this._setOpening(true);
    this._armFrozenWatchdog();
    this._breakChain();
    // flushPending: drop queued prefetch but keep an in-flight one paired
    // (see _beginRelative); content predicates absorb the seam.
    this._queue.flushPending();
    this._expediteBackground();
    const self = this;
    this._queue.enqueue({
      keys: String(num) + '\r',
      kind: 'open-jump',
      expect: function(snap, facts) {
        // Recorded protocol fact (protocol §4 ✚): on the old server the
        // bottom row stays EMPTY after a number jump — transient, never
        // clean-list (a \f redraw repaints that same virtual screen, §6).
        // newui (read.c#read_cmd_num) repaints the footer ⇒ clean-list.
        // Accept the landing by the cursor PARK position on the target.
        return (
          facts.cursorRowNum === num &&
          facts.curY >= 3 &&
          facts.curY <= facts.rows - 2 &&
          facts.curX <= 1
        );
      },
      // 跳號腿一律 fullRepaint（詳見 _enqueueCursorSyncJump）.
      fullRepaint: true,
      timeoutMs: CMD_PROBE_AFTER_MS,
      probeTimeoutMs: CMD_PROBE_WINDOW_MS,
      hardTimeoutMs: CMD_HARD_MS,
      onDone: function() {
        self._queue.enqueue({
          keys: '\r',
          kind: 'open-enter',
          expect: function(snap, facts) {
            return facts.kind === 'article';
          },
          // PTT 開文前先問使用者（open_prompt.js）⇒ 馬上交給使用者答。
          bail: function() {
            return openPromptText(self._termBuf);
          },
          // No fullRepaint: entering an article always repaints by itself.
          timeoutMs: CMD_PROBE_AFTER_MS,
          probeTimeoutMs: CMD_PROBE_WINDOW_MS,
          hardTimeoutMs: CMD_HARD_MS,
          onDone: function() {
            self.noteLastRead(lrSubject);
          },
          onFail: function(reason, facts, prompt) {
            self._openFailed(reason === 'bail' ? prompt : null);
          }
        });
      },
      onFail: function() {
        self._openFailed();
      }
    });
  },

  // Serialized open for a ★pinned row (no article number to jump to).
  //   1. jump to the buffer's LARGEST article number (an article number is a
  //      stable identity — new arrivals don't move it — and a number jump
  //      always gets a deterministic response; the existing park fingerprint);
  //   2. End → the bottom-most row of the last page. NOT sent standalone:
  //      when the real cursor is ALREADY at the bottom, End gets no server
  //      response at all and the open would always time out (live-tested) —
  //      after step 1 the cursor sits on a numbered row above the pinned tail,
  //      so End always moves = always answers. Its expect also requires the
  //      TARGET pinned row on screen (located by CONTENT: isPinnedListRow +
  //      pinnedRowKey equality — never a counted offset);
  //   3. one arrow per row toward it, each step expecting the exact curY, the
  //      last step ALSO re-verifying the cursor row's pinned key;
  //   4. Enter → expect article.
  // Any mismatch waits out the step timeout → _openFailed → functionMode
  // self-heal, same as the numbered open.
  _beginOpenPinned: function() {
    this._cancelScroll(); // 同 _beginOpen
    const key = this._selectedPinnedKey;
    if (!this._canPinnedCursorSync()) {
      this._openFailed();
      return;
    }
    this._renderMode = 'frozen';
    this._setLoading(true);
    this._setOpening(true);
    this._armFrozenWatchdog();
    this._breakChain();
    // flushPending: keep an in-flight prefetch paired (see _beginRelative).
    this._queue.flushPending();
    this._expediteBackground();
    const self = this;
    // Active last-read teaching, same as _beginOpen: locate the pinned row in
    // the buffer by its key and capture its subject before the open runs.
    let lrSubject = null;
    const lines = this._termBuf.listLines || [];
    const nums = this._termBuf.listLineNums || [];
    for (let i = 0; i < lines.length; ++i) {
      if (nums[i] == null && this._pinnedKeyAt(i) === key) {
        lrSubject = subjectOfListRow(lines[i]);
        break;
      }
    }
    const fail = function() {
      self._openFailed();
    };
    const enqueueEnter = function() {
      self._queue.enqueue({
        keys: '\r',
        kind: 'open-enter',
        expect: function(snap, facts) {
          return facts.kind === 'article';
        },
        bail: function() {
          return openPromptText(self._termBuf);
        },
        timeoutMs: CMD_PROBE_AFTER_MS,
        probeTimeoutMs: CMD_PROBE_WINDOW_MS,
        hardTimeoutMs: CMD_HARD_MS,
        onDone: function() {
          self.noteLastRead(lrSubject);
        },
        onFail: function(reason, facts, prompt) {
          self._openFailed(reason === 'bail' ? prompt : null);
        }
      });
    };
    this._enqueuePinnedCursorSync('open-pinned', enqueueEnter, fail);
  },

  // 選取是置底列、且緩衝裡有編號列可當 jump 錨 ⇒ 走得了 _enqueuePinnedCursorSync。
  // 緩衝沒有任何編號列只發生在極端情況（測試的空緩衝）；那時呼叫端維持舊行為。
  _canPinnedCursorSync: function() {
    return (
      this._selectedPinnedKey != null &&
      bufferEdgeNum(this._termBuf.listLineNums, 1) != null
    );
  },

  // 把 server 真游標停到選取中的★置底列（`_beginOpenPinned` 原本的 1–3 腿抽出來，
  // 給開文與三個 cursor-relative 入口共用；不變量 12）。腿的 kind ＝
  // `<kindPrefix>-jump/-end/-step`。呼叫端先確認 `_canPinnedCursorSync()`。
  //
  // **沒有「真游標已在這個置底列」的快路徑**（刻意）：那需要一個和 _serverNum 並行的
  // 欄位，而 _serverNum 有十幾個賦值點，漏清一處＝過期快路徑＝ Ctrl-D／t 落在錯列
  // 且無法收回。置底列選取＋連按 cursor-relative 鍵極罕見，每次多跑幾腿換正確性。
  //
  // _serverNum 一開始就清成 null：jump 送出後真游標就離開舊編號，成功時停在置底列
  // （無編號）⇒ null 才是實話，下一個編號選取的鍵會老實走 sync。
  _enqueuePinnedCursorSync: function(kindPrefix, onSynced, onFail) {
    const self = this;
    const key = this._selectedPinnedKey;
    const anchor = bufferEdgeNum(this._termBuf.listLineNums, 1);
    this._serverNum = null;
    let parkY = -1;
    let targetY = -1;
    const fail = function() {
      onFail();
    };
    const synced = function() {
      onSynced();
    };
    const enqueueSteps = function() {
      if (targetY === parkY) {
        synced();
        return;
      }
      const delta = targetY > parkY ? 1 : -1;
      for (let y = parkY + delta; ; y += delta) {
        const stepY = y;
        const isLast = stepY === targetY;
        self._queue.enqueue({
          keys: delta > 0 ? '\x1b[B' : '\x1b[A',
          kind: kindPrefix + '-step',
          expect: function(snap, facts) {
            if (facts.curY !== stepY || facts.curX > 1) return false;
            // Final verification before the caller's key: the cursor row must
            // BE the target pinned row (content identity, not position arithmetic).
            if (isLast && pinnedRowKey(facts.rowTexts[stepY] || '') !== key)
              return false;
            return true;
          },
          timeoutMs: CMD_PROBE_AFTER_MS,
          probeTimeoutMs: CMD_PROBE_WINDOW_MS,
          hardTimeoutMs: CMD_HARD_MS,
          onDone: isLast ? synced : undefined,
          onFail: fail
        });
        if (isLast) break;
      }
    };
    const enqueueEnd = function() {
      self._queue.enqueue({
        keys: '\x1b[4~', // End: park on the last page (pinned rows included)
        kind: kindPrefix + '-end',
        expect: function(snap, facts) {
          if (facts.curY < 3 || facts.curY > facts.rows - 2 || facts.curX > 1)
            return false;
          for (let r = 3; r <= facts.rows - 2; ++r) {
            const text = facts.rowTexts[r] || '';
            if (isPinnedListRow(text) && pinnedRowKey(text) === key) {
              parkY = facts.curY;
              targetY = r;
              return true;
            }
          }
          return false; // target not on the last page → timeout → self-heal
        },
        // fullRepaint: End on a cursor that is already at the bottom answers
        // with NOTHING (live-tested, see the header). Step 1's jump makes that
        // unlikely, not impossible — the \f removes the case entirely.
        fullRepaint: true,
        timeoutMs: CMD_PROBE_AFTER_MS,
        probeTimeoutMs: CMD_PROBE_WINDOW_MS,
        hardTimeoutMs: CMD_HARD_MS,
        onDone: enqueueSteps,
        onFail: fail
      });
    };
    this._queue.enqueue({
      keys: String(anchor) + '\r',
      kind: kindPrefix + '-jump',
      expect: function(snap, facts) {
        // Same jump-landing fingerprint as open-jump / prefetch anchors
        // (protocol §4 ✚: the bottom row stays empty → never clean-list).
        return (
          facts.cursorRowNum === anchor &&
          facts.curY >= 3 &&
          facts.curY <= facts.rows - 2 &&
          facts.curX <= 1
        );
      },
      // 跳號腿一律 fullRepaint（詳見 _enqueueCursorSyncJump）.
      fullRepaint: true,
      timeoutMs: CMD_PROBE_AFTER_MS,
      probeTimeoutMs: CMD_PROBE_WINDOW_MS,
      hardTimeoutMs: CMD_HARD_MS,
      onDone: enqueueEnd,
      onFail: fail
    });
  },

  // prompt：開文的 ⏎ 換來 PTT 的問題（open_prompt.js）⇒ 不是失敗，同一條路切原生把問題
  // 畫出來，提示改成請使用者回答。
  _openFailed: function(prompt) {
    // v5 contract #5: failures are visible — banner, then the reducer routes
    // opening → functionMode (native mirror).
    if (this._view.flashListHint) {
      if (prompt) this._view.flashListHint(openPromptHint(prompt), 6000);
      else this._view.flashListHint('開啟文章失敗，已切至原生模式', 4000, HINT_ERROR);
    }
    this._dispatch({ type: 'open-timeout' }, null);
  },

  // Article open confirmed: hand the screen to the article renderers. The
  // buffer maps are KEPT — coming back re-seeds from the server's landing
  // (suspended → clean-list → resume-buffer), no saved anchors needed (v5/M4).
  _handoffArticle: function() {
    this._dropPendingViewport('article');
    this._holdReason = null; // context change: the article releases the hold
    this._cancelResumeProbe();
    this._setLoading(false);
    this._serverNum = null;
    this._breakChain();
    this._prunePivotOverride = undefined; // flush is silent — reset here
    this._queue.flush();
    this._renderMode = 'native';
    this._view.showCursor();
    // Paint the article: the article easy reading's own settled edge fires on
    // the same settle (pageStateSettled precedes screenSettled) — when it is
    // off, this force paints the plain native article.
    this._forceRedraw();
  },

  // Switch to the native LIVE mirror. `facts` present = the reducer's settle
  // catch-all routed us here (T4 non-solicited / misclassification) — v5
  // failures are VISIBLE: show a banner naming why (waterball fingerprint gets
  // the specific wording). facts null = an explicit entry (airlock consent,
  // internal callers) — no banner.
  // opts.hold: 'passthrough'（預設，靜置後自動回好讀）| 'external'（永不自動解除）。
  _enterFunctionMode: function(facts, opts) {
    // 閱讀紀錄凍結：下面會清掉看板身分、鏡像期間也沒有列表視口 ⇒ 之後任何人問
    // 「使用者在看哪裡」都拿這一刻的視野（reading_record.freeze）。
    const pos = this.readingPosition();
    if (pos) recordFor(this._core).freeze('list', pos);
    this._cancelScroll(); // 原生鏡像沒有捲動視口，排隊中的 reveal 要作廢
    this._holdReason = (opts && opts.hold) || 'passthrough';
    this._setLoading(false);
    this._serverNum = null; // native excursion: the cursor goes wherever
    // Native excursion = the LISTING is no longer trusted either: any native
    // key can rewrite the list's content/number space (Z 推文數、a 作者、`/`
    // 搜尋… MODE_SELECT numbers are an independent space, §8). Clearing the
    // board name forces the returning clean-list settle down the rebuild
    // branch — resume-buffer alone would merge stale rows into the new list
    // (movie 板多輪搜尋混雜、點舊序號開文 timeout，2026-07-10).
    this._boardName = null;
    // Same reason: after a native excursion the post that gets opened may not be
    // the one we last opened ourselves (the cursor moved without us).
    this._openedNum = null;
    this._breakChain();
    this._prunePivotOverride = undefined; // flush is silent — reset here
    this._queue.flush();
    this._renderMode = 'native';
    this._view.showCursor();
    this._forceRedraw();
    // 停泊當下就排一次探針：使用者按完鍵之後可能再也不動（畫面靜止不會有 settle）。
    this._scheduleResumeProbe();
    if (facts && this._view.flashListHint) {
      this._view.flashListHint(
        (isWaterballSettle(facts)
          ? '收到水球／廣播，已切至原生模式'
          : '畫面偏離列表格式，已切至原生模式') + nativeResumeHint(),
        4000,
        HINT_ERROR
      );
    }
  },

  // Explicit visible degrade for transaction failures (timeout after the \f
  // probe, unexpected screens): banner + native mirror. v5 contract #5 — no
  // silent falls.
  _degradeToNative: function(msg) {
    if (this._view.flashListHint) this._view.flashListHint(msg, 4000, HINT_ERROR);
    this._enterFunctionMode();
  },

  // Reusable "loading" indicator (v5 contract #4): shown while a serialized
  // transaction freezes the render, and while a demand prefetch is filling
  // past a window edge the user is pressing against. View-optional (tests).
  _setLoading: function(on) {
    if (!!on !== !!this._loadingShown) this._diag('listSession.loading', { on: !!on });
    this._loadingShown = !!on;
    if (this._view.setListLoading) this._view.setListLoading(on);
    // 每個交易的出口（文章到了、被拒退回、切原生、watchdog）都會關「讀取中」⇒ 開啟中跟著收。
    // 還在排隊（P47）的話那張的標記留著，交給下面的補開判定收或改標。
    if (!on && !this._pendingClick) this._setOpening(false);
    // 忙時點的那一下（P47）：出口的狀態要等這一串同步呼叫跑完才定（resume-buffer 之後還有
    // rebuild）⇒ 排到 microtask 再判。
    if (!on && this._pendingClick) {
      const self = this;
      Promise.resolve().then(function() {
        self._flushPendingClick();
      });
    }
  },

  // 手機卡片「開啟中」（P45）：開文交易一開始就讓那張卡片有回饋，不必等 PTT 回文章畫面。
  // 只改顯示、不送鍵；term_view.setListOpening 自己判卡片模式與開關。
  // row：P47 排隊中被點的那張（渲染列號）；沒給＝游標那張。
  _setOpening: function(on, row) {
    if (this._view.setListOpening) this._view.setListOpening(on, row);
  },

  _resumeBuffer: function(facts) {
    this._holdReason = null;
    this._cancelResumeProbe();
    this._resumedAt = Date.now(); // 不變量 N4：殘餘幀不得打到 active 的 catch-all
    this._breakChain();
    this._renderMode = 'buffer';
    this._setLoading(false);
    this._view.hideCursor();
    this._serverNum = facts ? facts.cursorRowNum : null;
    if (facts && facts.cursorRowNum != null) {
      // Adopt the native screen's cursor AND window top so the buffer render
      // shows exactly the page the user just saw in the mirror (native parity:
      // the mode switch itself must be invisible).
      this._selectedNum = facts.cursorRowNum;
      this._selectedPinnedKey = null;
      // 錨的三個欄位是一組，重設要一起（同 _seedAnchors）。
      this._topNum = null;
      this._topPinnedKey = null;
      this._scrollFrac = 0;
      // 這一幀的錨由這次 action 指定，不從 DOM 擷取——同 _requestEnd/_requestHome。
      // 少了它，緊接著的 _forceRedraw 會讓 captureScrollAnchor 拿**還沒掛回 DOM
      // 的視口**（scrollTop 恆 0）覆寫掉下面剛採用的落點（退文後視野跑掉）。
      this._anchorOverride = true;
      for (let r = 3; r <= facts.rows - 2; ++r) {
        if (facts.nums[r] != null) {
          this._topNum = facts.nums[r];
          break;
        }
      }
      for (let r = 3; r <= facts.rows - 2; ++r) {
        const t = facts.rowTexts[r] || '';
        if (t.indexOf('★') >= 0 && isPinnedListRow(t)) {
          this._edgeDown = true;
          break;
        }
      }
      this._armLandingFit(facts);
    }
    this._forceRedraw();
  },

  // 記下原生落點頁的最後一列（有編號＝num，置底列＝pinned key）。見 _landingFit。
  _armLandingFit: function(facts) {
    this._landingFit = null;
    for (let r = facts.rows - 2; r >= 3; --r) {
      if (facts.nums[r] != null) {
        this._landingFit = { num: facts.nums[r], pinnedKey: null };
        return;
      }
      const t = facts.rowTexts[r] || '';
      if (t.indexOf('★') >= 0 && isPinnedListRow(t)) {
        this._landingFit = { num: null, pinnedKey: pinnedRowKey(t) };
        return;
      }
    }
  },

  // 消費 _landingFit：卡片模式一屏只放 _pageRows() 筆，原生頁頂端當錨會讓頁底的
  // 游標（進板＝最新文章）落在視口外。桌機原生頁恰好一屏 ⇒ landingTopPos 回原錨。
  _applyLandingFit: function(seq) {
    const lf = this._landingFit;
    if (!lf) return;
    this._landingFit = null;
    const top = this._anchorPos(seq);
    if (top === -1) return;
    const nums = this._termBuf.listLineNums || [];
    let last = -1;
    if (lf.num != null) {
      const abs = nums.indexOf(lf.num);
      if (abs !== -1) last = seq.indexOf(abs);
    } else {
      for (let i = seq.length - 1; i >= 0; --i)
        if (nums[seq[i]] == null && this._pinnedKeyAt(seq[i]) === lf.pinnedKey) {
          last = i;
          break;
        }
    }
    // 頁底那列被黑名單隱藏／門控拿掉 ⇒ 至少保證游標看得到。
    const cursor = this._cursorPos(seq);
    const pos = landingTopPos({
      topPos: top,
      cursorPos: cursor,
      lastPos: last === -1 ? cursor : Math.max(last, cursor),
      pageRows: this._pageRows()
    });
    if (pos !== top) this._setAnchorPos(seq, pos, 0);
  },

  _cleanup: function() {
    this._cancelScroll();
    this._holdReason = null;
    this._cancelResumeProbe();
    this._serverNum = null;
    if (this._frozenWatchdog) {
      clearTimeout(this._frozenWatchdog);
      this._frozenWatchdog = null;
    }
    this._breakChain();
    this._queue.flush();
    this._setLoading(false);
    this._selectMode = false;
    if (this._view.hideListOverlay) this._view.hideListOverlay();
    this._renderMode = 'native';
    this._boardName = null;
    this._selectedNum = null;
    this._openedNum = null;
    this._selectedPinnedKey = null;
    this._topNum = null;
    this._topPinnedKey = null;
    this._scrollFrac = 0;
    this._dropPendingViewport('cleanup');
    // 真的離開看板了：身後的列表紀錄跟著作廢。
    recordFor(this._core).takeBehindList();
    this._seqCache = null;
    this._edgeUp = false;
    this._edgeDown = false;
    this._stallUp = false;
    this._stallDown = false;
    this._fillPages = 0;
    this._lastReadTitle = null;
    this._prunePivotOverride = undefined;
    this._view.resetListAccumulation();
    this._termBuf.listLines = [];
    this._termBuf.listLineNums = [];
    this._view.showCursor();
    this._forceRedraw();
  },

  // ---- window navigation ------------------------------------------------------

  // 渲染後畫面裡 body 從第幾列開始。**滑鼠座標鏈一律問 session、不要自己挑常數**
  // ——看板列表的 header 是另一個常數（BRD_HEADER_ROWS，語意不同、刻意各自宣告），
  // 而 clientToPos／onListMouseMove 兩條路兩種列表共用。呼叫端挑常數就會在「其中
  // 一邊改版」時靜默連坐（點進錯的看板、hover 落在錯的列）。
  headerRows: function() {
    return LIST_HEADER_ROWS;
  },

  // The navigable sequence: blacklist-filtered absolute listLines indices,
  // pinned tail gated behind a confirmed bottom edge (native parity: 置底文
  // exist only on the board's last page).
  //
  // 記憶化：這是 O(緩衝列數) 的 rowToText（緩衝上限 MAX_LIST_ROWS=300），而原生
  // 捲動下每個 scroll 事件都要換算一次位置＋判 demand ⇒ 不快取就是每幀重算整份。
  // 失效判準全是**參考比對**，四個來源都只換不改：`listLines`/`listLineNums` 由
  // flattenListBuffer 每次產生新陣列（term_view.accumulateListLines），
  // blacklist/titleBlacklist 由 parseBlacklist/parseTitleBlacklist 換新集合
  // （pttchrome.jsx 的 pref 套用點）。`_edgeDown` 是 pinned 門控的輸入 ⇒ 一併入 key。
  _sequence: function() {
    const buf = this._termBuf;
    const nums = buf.listLineNums || [];
    const lines = buf.listLines || [];
    const bl = this._view.blacklist;
    const tbl = this._view.titleBlacklist;
    // 只看關注：listFollowOnly 開著時回快取的同一個物件、關著回 null ⇒ 參考比對就夠。
    const fo = typeof this._view.listFollowOnly === 'function' ? this._view.listFollowOnly() : null;
    const c = this._seqCache;
    if (
      c &&
      c.lines === lines &&
      c.nums === nums &&
      c.len === lines.length &&
      c.numLen === nums.length &&
      c.edgeDown === this._edgeDown &&
      c.blacklist === bl &&
      c.titleBlacklist === tbl &&
      c.followOnly === fo
    )
      return c.seq;
    const seq = windowVisibleSequence(this._visibleIndices(), nums, this._edgeDown);
    this._seqCache = {
      lines: lines,
      nums: nums,
      // 長度一併入 key：參考比對擋不掉「就地 push/splice」，而快取失效失敗是靜默的
      // （畫面停在舊序列、demand 不觸發）。長度是零成本的第二道網。
      len: lines.length,
      numLen: nums.length,
      edgeDown: this._edgeDown,
      blacklist: bl,
      titleBlacklist: tbl,
      followOnly: fo,
      seq: seq
    };
    return seq;
  },

  // 游標（`>`）落在序列的第幾個位置。選取以**內容**為身分（序號／置底 title
  // key），所以 prepend/evict 都不會移動它。
  //
  // 2026-08-30 起游標與捲動位置**解耦**（網頁式語意）：捲動不動游標、游標也不再
  // 被視窗推著走。舊的 normalizeListWindow（視窗以游標重錨）因此從 render 路徑
  // 退場——那條耦合正是 v1–v4 混合模型失敗的接縫（research doc §4）。
  _cursorPos: function(seq) {
    if (!seq.length) return -1;
    const cursorAbs = this._resolveSelectedIndex();
    const cursor = seq.indexOf(cursorAbs);
    if (cursor !== -1) return cursor;
    // Selection lost (blacklisted / evicted / pinned re-gated): snap to the
    // nearest surviving row, same rule as moveListSelection.
    const snapped = moveListSelection(seq, cursorAbs, 0);
    return snapped === -1 ? seq.length - 1 : seq.indexOf(snapped);
  },

  // 捲動錨（視口頂端那一列）落在序列的第幾個位置。-1＝錨遺失（那一列被 evict／
  // 被黑名單隱藏／pinned 重新門控）。
  _anchorPos: function(seq) {
    if (!seq.length) return -1;
    const nums = this._termBuf.listLineNums || [];
    if (this._topNum != null) {
      const abs = nums.indexOf(this._topNum);
      if (abs !== -1) {
        const p = seq.indexOf(abs);
        if (p !== -1) return p;
      }
    } else if (this._topPinnedKey != null) {
      for (let i = 0; i < seq.length; ++i) {
        if (nums[seq[i]] == null && this._pinnedKeyAt(seq[i]) === this._topPinnedKey)
          return i;
      }
    }
    return -1;
  },

  // 作廢待還原的錨。reason 進 debug 錄製檔（listSession.viewportRestore），「有時不會
  // 捲回閱讀位置」這類回報才看得出它是被誰丟掉的（不變量 7f）。
  _dropPendingViewport: function(reason) {
    if (!this._pendingViewport) return;
    this._diag('listSession.viewportRestore', {
      action: 'dropped',
      reason: reason,
      topNum: this._pendingViewport.topNum
    });
    this._pendingViewport = null;
  },

  // 回好讀的 rebuild 之前：這次落地還是發起交易的那個情境嗎？同板＋真游標仍停在
  // 發起的那一篇 ⇒ 編號空間沒變、錨仍然有效，保留待還原；否則（使用者在原生鏡像
  // 裡自己移動過、換了板）丟棄，走 _seedAnchors 採用落點的舊行為。
  _adoptPendingViewport: function(facts) {
    // 沒有交易留下的錨 ⇒ 看「身後的列表」（文章裡的外部導覽留下的，一次性）。
    if (!this._pendingViewport) {
      const behind = recordFor(this._core).takeBehindList();
      if (behind) this._setPendingViewport(behind);
    }
    const p = this._pendingViewport;
    if (!p) return;
    const record = {
      board: p.boardName,
      mode: p.mode,
      cursorNum: p.cursorNum,
      matchBoardOnly: p.matchBoardOnly
    };
    const landing = facts
      ? { board: facts.boardName, mode: listModeOf(facts), cursorNum: facts.cursorRowNum }
      : null;
    if (!listRecordMatches(record, landing)) this._dropPendingViewport('mismatch');
    else {
      p.adopted = true;
      this._diag('listSession.viewportRestore', { action: 'adopted', topNum: p.topNum });
    }
  },

  // 每次重繪（applyScrollAfterRender）：待還原的錨已經進緩衝了就套用並清掉；
  // 還沒（rebuild 的緩衝只有落點那一頁，錨可能在上一頁）就維持現況等補頁
  // （_maybeFill 會為它往上補）。只在 active+buffer 才消費——原生鏡像期間的重繪
  // 沒有列表視口。逾時或已到頂仍找不到 ⇒ 丟棄，免得很久以後某次補頁突然把
  // 畫面拉走。
  //
  // 「進緩衝」還不夠，還要**捲得到**：rebuild 後緩衝只有一頁，錨列即使在裡面，
  // 下方列數不夠時 scrollTop 會被 maxScrollTop 夾住，下一次重繪的
  // captureScrollAnchor 就從 DOM 把錨改寫成夾住後的那一列 ⇒ 等於沒還原。所以捲不到
  // 就繼續等補頁；已確認到底（_edgeDown）時才接受夾住（原生也只能停在那裡）。
  _tryApplyPendingViewport: function(seq, rowH, maxScrollTop) {
    const p = this._pendingViewport;
    // adopted：一定要等 rebuild 驗證過才套用。同一次 resume 的 'resume-buffer'
    // 先重繪一次，那時緩衝還是切原生之前的舊內容、錨找得到 ⇒ 在那裡消費掉的話，
    // 緊接著的 rebuild 清空緩衝＋_seedAnchors 又把錨蓋回 PTT 分頁頂端。
    if (!p || !p.adopted) return;
    if (this.state !== 'active' || this._renderMode !== 'buffer') return;
    const pos = this._pendingTopPos(seq);
    const frac = p.scrollFrac || 0;
    if (pos !== -1 && (this._edgeDown || pos * rowH + frac <= maxScrollTop)) {
      this._topNum = p.topNum;
      this._topPinnedKey = p.topPinnedKey;
      this._scrollFrac = frac;
      this._diag('listSession.viewportRestore', { action: 'applied', topNum: p.topNum });
      this._pendingViewport = null;
      return;
    }
    // 到頂了還不在緩衝（被黑名單藏掉之類）＝不會再出現；逾時＝不要在很久以後拉畫面。
    if ((pos === -1 && this._edgeUp) || Date.now() - p.at > PENDING_VIEWPORT_MAX_MS)
      this._dropPendingViewport('lost');
  },

  // 待還原的錨（已驗證）現在在序列的第幾個位置；-1＝沒有／還沒進緩衝。
  _pendingTopPos: function(seq) {
    const p = this._pendingViewport;
    if (!p || !p.adopted) return -1;
    const nums = this._termBuf.listLineNums || [];
    if (p.topNum != null) {
      const abs = nums.indexOf(p.topNum);
      return abs === -1 ? -1 : seq.indexOf(abs);
    }
    if (p.topPinnedKey == null) return -1;
    for (let i = 0; i < seq.length; ++i)
      if (nums[seq[i]] == null && this._pinnedKeyAt(seq[i]) === p.topPinnedKey)
        return i;
    return -1;
  },

  // 視口頂端的序列位置，含退路。demand 的水位判斷用它（原生捲動下 scroll 事件
  // 會持續把錨更新成 DOM 的實況，所以這是純狀態讀取、不碰 DOM）。
  _viewportTopPos: function(seq) {
    const p = this._anchorPos(seq);
    if (p !== -1) return p;
    return Math.max(0, this._cursorPos(seq));
  },

  // 翻頁的基準位置。動畫還在飛時要用**動畫的終點**而不是中間值 —— 否則連按
  // PgUp 的第二次只會從半路再翻一頁，距離不足（使用者感受：翻不動／卡卡的）。
  _navTopPos: function(seq) {
    const a = this._scrollAnim;
    const rowH = this._rowHeight();
    if (a && rowH > 0) {
      const p = Math.round(a.px / rowH);
      if (p >= 0 && p < seq.length) return p;
    }
    return this._viewportTopPos(seq);
  },

  // 把序列位置寫回**內容錨**（序號／置底 key）＋列內 px 偏移。錨活得過 prepend
  // 與 evict，位置活不過 —— 這就是不變量 6 在原生捲動下的形式。
  _setAnchorPos: function(seq, pos, frac) {
    if (!seq.length) return;
    const nums = this._termBuf.listLineNums || [];
    const p = Math.max(0, Math.min(pos, seq.length - 1));
    const abs = seq[p];
    this._topNum = nums[abs];
    this._topPinnedKey = this._topNum == null ? this._pinnedKeyAt(abs) : null;
    this._scrollFrac = Math.max(0, frac || 0);
  },

  // 游標寫回內容錨。
  _setCursorPos: function(seq, cursor) {
    if (!seq.length) return;
    const nums = this._termBuf.listLineNums || [];
    const c = Math.max(0, Math.min(cursor, seq.length - 1));
    const cursorAbs = seq[c];
    this._selectedNum = nums[cursorAbs];
    this._selectedPinnedKey =
      nums[cursorAbs] == null ? this._pinnedKeyAt(cursorAbs) : null;
  },

  // 排一次「把第 pos 列帶進視口」，由 applyScrollAfterRender 在重繪後消費
  // （render 之前算 scrollTop 沒有意義：序列長度還沒定案）。
  _scheduleReveal: function(pos, plan) {
    this._pendingReveal = { pos: pos, block: plan.block, behavior: plan.behavior };
  },

  // The render contract with term_view.buildListWindowLines(): 整段過濾後序列
  // （絕對 listLines 索引）＋游標那一列的絕對索引。body 不再是 20 格切片——
  // 全部畫出去，捲動交給瀏覽器。
  getListView: function() {
    const seq = this._sequence();
    if (!seq.length) return null;
    const cursor = this._cursorPos(seq);
    // 每幀把游標寫回內容錨（snap 之後可能換了一列）。捲動錨**不在這裡寫**：它
    // 的真相源是 DOM 的 scrollTop，由 captureScrollAnchor 在重繪前擷取。
    this._setCursorPos(seq, cursor);
    return { seq: seq, cursorAbs: seq[cursor], cursorPos: cursor };
  },

  // ---- 原生捲動的錨定（render 前擷取 / render 後還原）-------------------------

  // 記下一個進行中的平滑捲動：目標那一列的**內容身分**＋當下算出的目標 px。
  _armScrollAnim: function(seq, pos, block, px) {
    const nums = this._termBuf.listLineNums || [];
    const abs = seq[Math.max(0, Math.min(pos, seq.length - 1))];
    const num = nums[abs];
    this._scrollAnim = {
      num: num,
      key: num == null ? this._pinnedKeyAt(abs) : null,
      block: block,
      px: px,
      at: Date.now()
    };
  },

  // 動畫目標那一列現在在序列的第幾個位置（補頁／evict 之後會位移）。-1＝不見了。
  _animTargetPos: function(seq) {
    const a = this._scrollAnim;
    if (!a) return -1;
    const nums = this._termBuf.listLineNums || [];
    if (a.num != null) {
      const abs = nums.indexOf(a.num);
      if (abs !== -1) return seq.indexOf(abs);
      return -1;
    }
    if (a.key == null) return -1;
    for (let i = 0; i < seq.length; ++i)
      if (nums[seq[i]] == null && this._pinnedKeyAt(seq[i]) === a.key) return i;
    return -1;
  },

  // 重繪前：把 DOM 現在的 scrollTop 轉成內容錨。accumulate 會讓整段序列上下位移
  // （merge/evict/prune），位置留不住、錨留得住。
  captureScrollAnchor: function() {
    this._capturedAnchor = null;
    if (this._anchorOverride) {
      // 這一幀的錨由 action 指定（開文落地／End/Home／re-seed），不從 DOM 擷取。
      this._anchorOverride = false;
      return;
    }
    const screen = this._screen();
    if (!screen || !screen.getListScrollTop) return;
    // 視口不在 DOM 上（剛從文章／原生鏡像回來，這一幀還沒把它掛回去）：detached
    // 節點的 scrollTop 恆為 0，那是「沒有資訊」不是「捲到最上面」。拿它當錨會把
    // 畫面丟回緩衝最舊那一列（使用者：退文後視野跑掉）。DOM 沒有意見的時候，
    // session 手上的錨就是唯一的真相。
    if (screen.hasListViewport && !screen.hasListViewport()) return;
    const rowH = this._rowHeight();
    if (!(rowH > 0)) return;
    const seq = this._sequence();
    if (!seq.length) return;
    // **動畫期間照樣擷取**：錨的意義是「現在顯示的是哪一列」，補頁時要靠它把
    // scrollTop 補償到新座標系（DOM 前置插入 N 列＝內容整體下移 N 列）。動畫的
    // 終點另外由 _scrollAnim 記著，兩者是不同的東西 —— 混為一談就是回捲。
    const t = topPosFromScrollTop({
      scrollTop: screen.getListScrollTop(),
      rowH: rowH
    });
    this._setAnchorPos(seq, t.pos, t.frac);
    // 重繪後用來分辨「錨上方多了幾列」與「位置本身被改了」（shiftOnlyDelta）。
    this._capturedAnchor = { pos: t.pos, num: this._topNum, key: this._topPinnedKey };
  },

  // 重繪後：錨 → 新的序列位置 → scrollTop。接著消費 _pendingReveal。
  applyScrollAfterRender: function() {
    const screen = this._screen();
    if (!screen || !screen.setListScrollTop) return;
    const rowH = this._rowHeight();
    if (!(rowH > 0)) return;
    const seq = this._sequence();
    if (!seq.length) return;
    const B = this._bodyRows();
    const cap = this._capturedAnchor;
    this._capturedAnchor = null;
    if (screen.setListReserveTarget)
      screen.setListReserveTarget(listReservePx({ edgeUp: this._edgeUp, bodyRows: B, rowH: rowH }));
    const viewportPx = screen.getListViewportPx() || B * rowH;
    const maxScrollTop = maxScrollTopFor({
      len: seq.length,
      bodyRows: this._pageRows(),
      rowH: rowH,
      viewportPx: viewportPx
    });
    // 待還原的閱讀進度（使用者自己捲出來的視野）優先於落點調整。
    if (this._pendingViewport) this._landingFit = null;
    this._tryApplyPendingViewport(seq, rowH, maxScrollTop);
    this._applyLandingFit(seq);
    let pos = this._anchorPos(seq);
    if (pos === -1) {
      // 錨遺失（那一列被 evict／黑名單／pinned 門控拿掉）。退路：游標 → 0。
      // 這是新架構最可能靜默出錯的地方 ⇒ 留一則診斷（不變量 7f）。
      pos = Math.max(0, this._cursorPos(seq));
      this._diag('listSession.scrollAnchorLost', {
        topNum: this._topNum,
        fallbackPos: pos,
        len: seq.length
      });
      this._setAnchorPos(seq, pos, 0);
    }
    let top = anchorScrollTop({
      pos: pos,
      frac: this._scrollFrac,
      rowH: rowH,
      maxScrollTop: maxScrollTop
    });
    // 補償：把畫面定回「錨那一列」該在的地方。補頁／evict 讓序列整段位移時，
    // 這一步就是「畫面不跳」的全部（不變量 6）。動畫進行中也照做——動畫的中間值
    // 是舊座標系的，不補償就會瞬間跳過頭。
    //
    // **序列沒位移時一格都不准寫**：同步寫 scrollTop 會取消瀏覽器進行中的平滑捲動
    // （_cancelScroll 正是靠這個副作用停住畫面的）。列表每有一幀重繪就寫一次「與
    // 現值相同」的值 ⇒ 動畫被殺，而下面的 _scrollAnim 分支又因為「目標沒變」不重發
    // ⇒ 單按一次 PgUp 只要中途來一幀就捲到一半停住。
    const cur = screen.getListScrollTop ? screen.getListScrollTop() : top;
    // 純粹是錨上方多了／少了幾列（補頁、頂端 evict）⇒ 交給頂端保留區吸收，**不寫
    // scrollTop**：甩動中寫入會被 compositor 蓋掉（screen.js#absorbListShift）。
    const shift = shiftOnlyDelta({
      capturedPos:
        cap && cap.num === this._topNum && cap.key === this._topPinnedKey ? cap.pos : null,
      pos: pos,
      rowH: rowH,
      top: top,
      cur: cur
    });
    const absorbed = shift != null && !!screen.absorbListShift && screen.absorbListShift(shift);
    // 吸收後 DOM 座標沒動 ⇒ 進行中的平滑動畫目標（內容座標）跟著位移，不必重發。
    // _lastScrollTop 同理（內容座標整段平移了 shift）——不跟上的話下一個 scroll 事件
    // 會被 _onScrollFrame 讀成「使用者往反方向捲」而偷送一次反向 demand。
    if (absorbed) {
      if (this._scrollAnim) this._scrollAnim.px += shift;
      this._lastScrollTop += shift;
    }
    const compensated = !absorbed && Math.abs(top - cur) >= 0.5;
    if (absorbed || compensated)
      this._diag('listSession.scrollApply', {
        cur: Math.round(cur),
        top: Math.round(top),
        pos: pos,
        capPos: cap ? cap.pos : null,
        shift: shift,
        absorbed: absorbed,
        topNum: this._topNum
      });
    if (compensated) {
      screen.setListScrollTop(top);
      // 程式化定位＝新的基準。不同步的話它引發的 scroll 事件會被 _onScrollFrame
      // 當成「使用者往這個方向捲」而偷送一次反方向 demand（退文回來必踩：
      // _cancelScroll 已把 _lastScrollTop 歸零）。平滑動畫**不**同步——它的中間
      // 幀是真的位移，方向要照常看得見。
      this._lastScrollTop = top;
    }

    const rv = this._pendingReveal;
    if (rv) {
      this._pendingReveal = null;
      const target = revealScrollTop({
        pos: rv.pos,
        scrollTop: top,
        rowH: rowH,
        viewportPx: viewportPx,
        maxScrollTop: maxScrollTop,
        block: rv.block
      });
      if (target !== top && rv.behavior === 'smooth') {
        screen.scrollListTo(target, 'smooth');
        this._armScrollAnim(seq, rv.pos, rv.block, target);
      } else {
        // instant：**一定要**寫一次，把上一發還在飛的平滑動畫殺掉（連發的第二發
        // 就是這條路；不寫的話舊動畫會繼續把畫面帶走＝放開後還在捲）。
        const hadAnim = !!this._scrollAnim;
        this._scrollAnim = null;
        if (target !== top || hadAnim) screen.scrollListTo(target, rv.behavior);
        this._lastScrollTop = target; // 同上：瞬時定位就是新的基準
        this._syncAnchorFromPx(seq, target, rowH);
      }
      return;
    }

    if (this._scrollAnim) {
      // 動畫還在飛：目標那一列可能被補頁往下推了，px 要跟著它重算，否則動畫會
      // 朝一個已經不對的位置飛（往回捲）。序列沒動時 target 不變 ⇒ 不重發。
      const tpos = this._animTargetPos(seq);
      if (tpos === -1) {
        this._scrollAnim = null; // 目標那一列不見了（evict／黑名單）⇒ 停在原地
        return;
      }
      const target = revealScrollTop({
        pos: tpos,
        scrollTop: top,
        rowH: rowH,
        viewportPx: viewportPx,
        maxScrollTop: maxScrollTop,
        block: this._scrollAnim.block
      });
      // compensated＝剛剛那次寫入已經把動畫殺了 ⇒ 即使目標 px 一樣也必須重發。
      if (compensated || Math.abs(target - this._scrollAnim.px) >= 1) {
        screen.scrollListTo(target, 'smooth');
        this._scrollAnim.px = target;
        this._scrollAnim.at = Date.now();
      }
      return;
    }

    // clamp 可能把位置往回拉（序列變短）⇒ 錨要跟著更新，否則下一幀又被拉一次。
    this._syncAnchorFromPx(seq, top, rowH);
  },

  // 停住捲動：作廢排隊中的 reveal 與 rAF，並**取消瀏覽器還在跑的平滑動畫**。
  //
  // `overflow:hidden` 只擋使用者輸入，不會取消已經排定的 `scrollTo({smooth})`
  // ⇒ 交易 frozen 之後畫面還會自己慢慢捲幾像素（實測 462 → 458）。把 scrollTop
  // 原值寫回去就能停住它（同步寫入會取消進行中的平滑捲動），位置一格都不動。
  // 呼叫點：交易凍結（_freezeForTransaction／_beginOpen／_beginOpenPinned）、
  // 切原生鏡像、cleanup。
  _cancelScroll: function() {
    this._pendingReveal = null;
    this._anchorOverride = false;
    this._landingFit = null;
    this._lastScrollTop = 0;
    this._scrollAnim = null;
    this._lastNavAt = 0; // 交易凍結後的第一發不該被誤判成連發
    const screen = this._screen();
    if (screen && screen.getListScrollTop && screen.setListScrollTop)
      screen.setListScrollTop(screen.getListScrollTop());
    if (this._scrollRaf != null) {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this._scrollRaf);
      else clearTimeout(this._scrollRaf);
      this._scrollRaf = null;
    }
  },

  _syncAnchorFromPx: function(seq, px, rowH) {
    const t = topPosFromScrollTop({ scrollTop: px, rowH: rowH });
    this._setAnchorPos(seq, t.pos, t.frac);
  },

  _diag: function(name, info) {
    const rec = this._core && this._core.debugRecorder;
    if (rec) rec.log(name, info);
  },

  // Local navigation (zero network when the rows are buffered), then directional
  // demand keeps two pages of headroom. Ops that need rows beyond a confirmed
  // edge go to the server (serverOp), exactly like native would.
  //
  // 游標與捲動**解耦**（2026-08-30，網頁式語意）：這裡只算「游標移到哪一篇」，
  // 畫面位置交給瀏覽器 —— 移完排一次 reveal，由 applyScrollAfterRender 用
  // scrollTo 把它帶進視野。兩類操作的基準不同，這是刻意的：
  //   ↑↓（游標相對操作）＝ 以游標為基準，且「本來就看得到」時只做最小的位移
  //   PgUp/PgDn/Home/End（視口操作）＝ 以**視口頂**為基準；游標被捲出視野時
  //     PgUp 若先瞬移回游標再翻一頁會很怪，而游標可見時與 read.c 語意一致。
  // serverOp 的判準一字未改（read.c#read_nav_cmds／read_move_cursor 的邊界條件）。
  _moveSelection: function(op, opts) {
    const seq = this._sequence();
    if (!seq.length) return;
    const len = seq.length;
    const cursor = this._cursorPos(seq);
    const top = this._navTopPos(seq);
    let next;
    switch (op) {
      case 'up':
        if (cursor <= 0) {
          // read.c KEY_UP 在第一列 wrap 到 last_line（板尾）——板尾未確認就得先問。
          if (!this._edgeDown) return this._requestEnd();
          next = len - 1;
        } else next = cursor - 1;
        break;
      case 'down':
        next = Math.min(cursor + 1, len - 1); // read.c KEY_DOWN：到底不 wrap
        break;
      case 'pgup':
        next = Math.max(0, top - this._pageRows());
        break;
      case 'pgdn':
        // read.c 允許 over-scroll（top 越過 maxTop、下面全是空白列）；這裡照 web
        // 慣例夾住（v5 合約允許偏離 read.c，見 docs/easy-reading-list.md）。
        next = Math.min(top + this._pageRows(), len - 1);
        break;
      // Home/End 一律走 server（原生鍵直通，2026-09-05 使用者決定）。以前只在
      // 「該方向的板邊還沒確認」時才發交易，其餘本地瞬移 —— 那讓落點取決於
      // _edgeUp/_edgeDown 這兩個推導旗標，一旦被誤設成 true，End 只會跳到 buffer
      // 末列而不是板尾。原生鍵沒有這個狀態相依（read.c#read_cmd_end → last_line，
      // 含置底文）。代價是每次一趟 round-trip（實測 ~100ms）。
      case 'home':
        return this._requestHome();
      case 'end':
        return this._requestEnd();
      default:
        return;
    }
    const wasVisible = this._isPosVisible(seq, cursor);
    // 連發（按住鍵的自動重複／連續滾輪刻度）＝這次不做動畫。瀏覽器的 programmatic
    // 平滑捲動不保留速度，比它快的按鍵只會讓畫面一直從曲線起點重跑（見 revealPlan）。
    // e.repeat 給第一發、時間差給其餘來源，兩者缺一不可。
    const now = Date.now();
    const repeat = !!(opts && opts.repeat) || now - this._lastNavAt < NAV_BURST_MS;
    this._lastNavAt = now;
    this._setCursorPos(seq, next);
    this._scheduleReveal(
      next,
      revealPlan(op, {
        wasVisible: wasVisible,
        reducedMotion: prefersReducedMotion(),
        repeat: repeat
      })
    );
    this._forceRedraw();
    const direction = op === 'up' || op === 'pgup' || op === 'home' ? -1 : 1;
    this._maybeDemand(direction);
    // 到邊讀取中 (v5/M4): the cursor is pressed against the buffer edge, more
    // rows exist server-side, and a prefetch is in flight (the demand above or
    // an earlier chain) — show the loading indicator until rows arrive
    // (prefetch onDone/markEdge clear it).
    const atEdge = direction > 0 ? next === len - 1 : next === 0;
    const moreExpected = direction > 0 ? !this._edgeDown : !this._edgeUp;
    if (atEdge && moreExpected && !this._queue.idle) this._setLoading(true);
  },

  // 第 pos 列現在看得見嗎（reveal 政策的輸入）。量不到 DOM（尚未 render／unit
  // stub）時一律當作看得見 ⇒ 走 instant，不會憑空放一段動畫。
  _isPosVisible: function(seq, pos) {
    const screen = this._screen();
    const rowH = this._rowHeight();
    if (!screen || !screen.getListScrollTop || !(rowH > 0)) return true;
    return isRowVisible({
      pos: pos,
      scrollTop: screen.getListScrollTop(),
      rowH: rowH,
      viewportPx:
        (screen.getListViewportPx && screen.getListViewportPx()) ||
        this._bodyRows() * rowH
    });
  },

  // End／Home 還在路上就按 Enter（「到底、開最新一篇」連著打）：選取還停在按 End 之前那一列 ⇒ 直接開會
  // 開錯篇。記下來，等落地、選取移到新的那一列再開（原生也是一鍵一鍵照順序吃）。中間又按了別的鍵就作廢。
  // 回 true ＝先不開。
  _openWaitsForJump: function(keyClass) {
    const open = keyClass === 'open' || keyClass === 'open-pinned';
    this._openAfterJump =
      open && (this._queue.hasKind('jump-end') || this._queue.hasKind('jump-home'));
    return this._openAfterJump;
  },

  _openAfterLanding: function() {
    if (!this._openAfterJump) return;
    this._openAfterJump = false;
    if (this.state !== 'active') return;
    const pinned = this._selectedNum == null;
    const r = transitionListSession(this.state, {
      type: 'key',
      keyClass: pinned ? 'open-pinned' : 'open'
    });
    this.state = r.next;
    if (pinned) this._beginOpenPinned();
    else this._beginOpen();
  },

  // End = 原生 End 直通（`\x1b[4~`）。read.c#read_cmd_end CONFIRMED：
  // `read_move_cursor(cx, ctx, last_line, …)`，**含置底文**。舊做法的
  // `99999999\r` 其實落點相同（search_num 夾到 last_line，而 last_line 本來就含
  // 置底：舊 read.c NEWDIRECT 分支／newui read.c#read_loader），原生鍵只是少一段 prompt。
  //
  // 「游標已在底端時 End 零回應會 timeout（live-tested）」是舊做法繞開原生鍵的
  // 唯一理由，`fullRepaint` 已經把它解決掉了：queue 送的是 `\x1b[4~\f`，
  // igetch 的全域熱鍵保證回一個完整幀給 expect 判（protocol §6）。同一招在
  // `open-pinned-end`（本檔 _beginOpenPinned）已經跑了很久。
  //
  // 佇列忙碌時**不再靜默丟棄**（2026-09-05 回報「Home/End 有時失效」）：舊碼
  // `if (!this._queue.idle) return;` 讓整個按鍵零 byte、零重繪、零提示消失，而
  // _moveSelection 尾端必定 _maybeDemand → 剛按過任何導覽鍵佇列通常就非 idle，
  // 進板頭 1-3 秒的鏈式補頁更是必中。改成前景優先 ＋ 排在在飛的那筆後面。
  _requestEnd: function() {
    // 連按冪等：已經有一筆跳號在路上就別再排（見 CommandQueue#hasKind）。
    if (this._queue.hasKind('jump-')) return;
    this._breakChain(); // a non-prefetch command moves the server cursor
    const self = this;
    // 前景導覽鍵優先於背景補頁：還沒送出的 prefetch 直接丟（它們的落點馬上就
    // 不算數了），在飛的那筆用 expedite 把等待縮成一個 round-trip —— 不能 flush
    // 它，那會讓還在線上的回應變成無主 settle 去滿足我們的 expect（不變量 7）。
    this._queue.flushPendingKind('prefetch');
    this._expediteBackground();
    // 吞鍵不得無聲：排在 prefetch 後面時使用者要看得到「在做事」。
    // onDone/onFail 負責關掉（膠囊擁有權見 docs/easy-reading-list.md 7d）。
    this._setLoading(true);
    // anchor 必須在**送出當下**才取：這筆命令可能排在 prefetch 後面，enqueue 當時
    // 的 buffer 邊界到送出時已經長大了。
    let anchor = null;
    // 落地那一幀的 facts（與 _beginJumpNumber 同寫法）：onDone 要用它檢查
    // 落點頁有沒有真的進緩衝。
    let landed = null;
    this._queue.enqueue({
      keys: '\x1b[4~',
      kind: 'jump-end',
      onSend: function() {
        anchor = bufferEdgeNum(self._termBuf.listLineNums, 1);
        self._prunePivotOverride = null; // keep the landing (max-number) segment
      },
      expect: function(snap, facts) {
        // Jump landing fingerprint (protocol §4 ✚: the old server leaves the
        // bottom row empty → transient; newui repaints the footer): parked in
        // the entry area, on a row at
        // or past our previous bottom edge (a pinned row parses as null num).
        // anchor == null（buffer 裡一列編號都沒有）不再靜默 return —— 那是不變量
        // 17 的死局殘留；沒有錨點就純粹不拿它當條件，命令照樣送得出去。
        const ok =
          facts.curY >= 3 &&
          facts.curY <= facts.rows - 2 &&
          facts.curX <= 1 &&
          (anchor == null ||
            facts.cursorRowNum == null ||
            facts.cursorRowNum >= anchor);
        if (ok) landed = facts;
        return ok;
      },
      // 原生 End 在底端零回應 ⇒ 必須 fullRepaint（見上方說明）。
      fullRepaint: true,
      timeoutMs: CMD_PROBE_AFTER_MS,
      probeTimeoutMs: CMD_PROBE_WINDOW_MS,
      hardTimeoutMs: CMD_HARD_MS,
      onDone: function() {
        // The landed page IS the board end (last_line): confirm the edge, then
        // land the local cursor there like native End. The landed row may be a
        // pinned one (no number) — the cheap safe answer is "unknown".
        self._serverNum = null;
        self._prunePivotOverride = undefined;
        // _moveSelection lights 「讀取中…」 whenever the cursor is pressed
        // against a buffer edge with a command in flight — this transaction IS
        // that command, so it owns turning it off (it used to leak: onDone also
        // sets _edgeDown, so the next press no longer re-evaluates the
        // indicator and the pill stayed lit until an article/board change).
        self._setLoading(false);
        self._adoptJumpLandingIfDropped(landed, 'down');
        self._edgeDown = true;
        const seq = self._sequence();
        if (!seq.length) return;
        // 落點就是板尾：游標到最後一列，畫面捲到底（錨由這次 action 指定，
        // 不要讓下一幀的 captureScrollAnchor 拿舊 scrollTop 覆寫掉）。
        self._setCursorPos(seq, seq.length - 1);
        self._anchorOverride = true;
        self._scheduleReveal(seq.length - 1, {
          block: 'end',
          behavior: prefersReducedMotion() ? 'auto' : 'smooth'
        });
        self._forceRedraw();
        self._openAfterLanding();
      },
      // Benign failure: keep the window where it was (native would too if the
      // server didn't answer).
      onFail: function() {
        self._prunePivotOverride = undefined;
        self._setLoading(false);
      }
    });
  },

  // Home = 原生 Home 直通（`\x1b[1~`）。read.c#read_cmd_home CONFIRMED：
  // `read_move_cursor(cx, ctx, 1, 0)` ⇒ 落在第 1 篇（編號在刪文後會重新
  // 壓實，所以第 1 篇恆存在）。與 _requestEnd 同樣的三件事：fullRepaint 保證有
  // 回應、佇列忙碌時排隊而不是靜默丟棄、pivot 在 onSend 才設。
  _requestHome: function() {
    if (this._queue.hasKind('jump-')) return;
    this._breakChain(); // a non-prefetch command moves the server cursor
    const self = this;
    this._queue.flushPendingKind('prefetch');
    this._expediteBackground();
    this._setLoading(true);
    let landed = null;
    this._queue.enqueue({
      keys: '\x1b[1~',
      kind: 'jump-home',
      onSend: function() {
        // 樞紐必須等到送出才設：排在 prefetch 後面時提早設會讓**那筆 prefetch**
        // 的 prune 用「保留第 1 篇所在的段」當樞紐，而第 1 篇還不在 buffer 裡。
        self._prunePivotOverride = 1; // keep article 1's (landing) segment
      },
      expect: function(snap, facts) {
        const ok =
          facts.cursorRowNum === 1 &&
          facts.curY >= 3 &&
          facts.curY <= facts.rows - 2 &&
          facts.curX <= 1;
        if (ok) landed = facts;
        return ok;
      },
      // 跳號腿一律 fullRepaint（詳見 _enqueueCursorSyncJump）.
      fullRepaint: true,
      timeoutMs: CMD_PROBE_AFTER_MS,
      probeTimeoutMs: CMD_PROBE_WINDOW_MS,
      hardTimeoutMs: CMD_HARD_MS,
      onDone: function() {
        self._serverNum = 1;
        self._prunePivotOverride = undefined;
        self._setLoading(false); // same edge-indicator ownership as _requestEnd
        self._adoptJumpLandingIfDropped(landed, 'up');
        self._edgeUp = true;
        const seq = self._sequence();
        if (!seq.length) return;
        self._setCursorPos(seq, 0);
        self._anchorOverride = true;
        self._scheduleReveal(0, {
          block: 'start',
          behavior: prefersReducedMotion() ? 'auto' : 'smooth'
        });
        self._forceRedraw();
        self._openAfterLanding();
      },
      onFail: function() {
        self._prunePivotOverride = undefined;
        self._setLoading(false);
      }
    });
  },

  // 遠跳（Home/End）落地後的保險：落點頁根本不在緩衝裡就整份重建。
  //
  // 為什麼需要這一道（2026-09-10 回報「Home/End 有時失效」）：遠跳落地時緩衝裡會同時存在「舊段」與「落點段」，
  // 而落點段的存活完全依賴 accumulateListLines 裡 prune/evict 兩道的樞紐都算對。
  // 一旦算錯（當時是 evict 的樞紐用了**跳之前**的視口頂，緩衝吃滿 300 列時
  // 把剛落地的那一頁砍掉），下面的 `_setCursorPos(seq, seq.length - 1)` 就落在**舊緩衝**
  // 的末列＝使用者回報的「體感變成單純移到列表頂/底部」，接著 demand prefetch
  // 還會用舊邊界當 anchor 跳號，連 server 游標一起拉回舊位置。樞紐已經修好，
  // 這裡只是把「下次又有人把樞紐算錯」的結果從靈媒失效降級成「退回跳號語意」。
  //
  // 重建路徑與已驗証的 _beginJumpNumber 一樣（落點頁 wholesale）。`edge` 帶給 _rebuild
  // 而不是事後設：理由見 _rebuild 的註解。
  _adoptJumpLandingIfDropped: function(landed, edge) {
    if (!landed) return false;
    // 落點頁的代表編號：Home → 第 1 篇；End → 落點頁最大編號（游標可能停在
    // 置底列 ⇒ cursorRowNum 為 null，不能只看它）。
    let mark = null;
    const nums = landed.nums || [];
    for (let i = 0; i < nums.length; ++i) {
      if (nums[i] == null) continue;
      if (mark == null || (edge === 'up' ? nums[i] < mark : nums[i] > mark))
        mark = nums[i];
    }
    if (mark == null) return false; // 整頁置底文：沒有編號可供比對
    if ((this._termBuf.listLineNums || []).indexOf(mark) !== -1) return false;
    this._core.debugRecorder?.log('listSession.jumpLandingDropped', {
      edge: edge,
      mark: mark,
      bufferLen: (this._termBuf.listLineNums || []).length
    });
    this._rebuild(landed, edge);
    return true;
  },

  // Absolute listLines index of the current selection. Numbered selections
  // resolve by NUMBER (stable across prepends); pinned selections by title key.
  _resolveSelectedIndex: function() {
    const nums = this._termBuf.listLineNums || [];
    if (this._selectedNum != null) return nums.indexOf(this._selectedNum);
    if (this._selectedPinnedKey != null) {
      for (let i = 0; i < nums.length; ++i) {
        if (nums[i] == null && this._pinnedKeyAt(i) === this._selectedPinnedKey)
          return i;
      }
    }
    return -1;
  },

  _pinnedKeyAt: function(idx) {
    const lines = this._termBuf.listLines || [];
    const text = lines[idx] ? rowToText(lines[idx]) : '';
    return pinnedRowKey(text);
  },

  // 緩衝裡 pinned key 為 key 的置底列索引；-1 ＝不在緩衝（或 key 為 null）。
  _pinnedIndexOf: function(key) {
    if (key == null) return -1;
    const nums = this._termBuf.listLineNums || [];
    for (let i = 0; i < nums.length; ++i)
      if (nums[i] == null && this._pinnedKeyAt(i) === key) return i;
    return -1;
  },

  // 落地幀的游標若停在★置底列，回它的 pinned key；否則 null。
  _landedPinnedKey: function(facts) {
    if (!facts || facts.cursorRowNum != null || !facts.rowTexts) return null;
    const t = facts.rowTexts[facts.curY] || '';
    if (t.indexOf('★') < 0 || !isPinnedListRow(t)) return null;
    return pinnedRowKey(t);
  },

  _selectLastNumbered: function() {
    const nums = this._termBuf.listLineNums || [];
    for (let i = nums.length - 1; i >= 0; --i) {
      if (nums[i] != null) {
        this._selectedNum = nums[i];
        this._selectedPinnedKey = null;
        return;
      }
    }
  },

  // 緩衝裡看得到幾列（只看關注的「這一段沒有」提示用，js/follow_only.js）。
  visibleRowCount: function() {
    return this._visibleIndices().length;
  },

  _visibleIndices: function() {
    const lines = this._termBuf.listLines || [];
    const texts = [];
    for (let i = 0; i < lines.length; ++i) texts.push(rowToText(lines[i]));
    const v = this._view;
    return visibleListIndices(texts, v.blacklist, v.titleBlacklist, typeof v.listFollowOnly === 'function' ? v.listFollowOnly() : null);
  },

  // ---- misc -------------------------------------------------------------------

  // 視口高變了（手機按鍵面板／軟鍵盤展開時列表卡片視口變矮，term_view._notifyListViewportCut）：
  // 重畫套新高度，游標掉出視野就捲回來（同 _onLanded 收尾的作法）。
  onViewportResized: function() {
    if (this.state !== 'active') return;
    const screen = this._screen();
    if (!screen || !screen.hasListViewport || !screen.hasListViewport()) return;
    this._forceRedraw();
    const seq = this._sequence();
    const pos = this._cursorPos(seq);
    if (pos >= 0 && !this._isPosVisible(seq, pos)) {
      this._scheduleReveal(pos, { block: 'nearest', behavior: 'auto' });
      this._forceRedraw();
    }
  },

  _forceRedraw: function() {
    this._termBuf.lineChangeds.fill(true);
    this._termBuf.changed = true;
    this._termBuf.notify();
  }
};

// Identity key for a ★pinned/置底 row. Author + title: the push-count column
// changes live (a whole-row key would duplicate the row on repaint — v3 bug 5a),
// while a title-only key COLLAPSES two announcements that share a truncated
// title (v4-stabilize bug 2a: 置底文少一篇). realignListColumns inside the two
// parsers makes the cursor variant key-equal to the clean row for BOTH cursor
// generations (old ● shifts the columns and gets re-padded; new '>' is half-width
// and shifts nothing). Used by BOTH term_view.accumulateListLines (map key) and
// ListSession._pinnedKeyAt (selection identity) — must stay the same function.
export function pinnedRowKey(text) {
  const author = parseListAuthor(text) || '';
  const title = parseListTitle(text) || text || '';
  return author + '|' + title;
}

// Evict numbered rows over the cap, dropping from the end FARTHEST from
// `pivotNum` — **視口**所在的那一列（ListSession.evictPivot），不是選取。
//
// 為什麼是視口而不是選取：游標與捲動位置自 2026-08-30 起解耦（網頁式語意，
// 游標可以被捲出視野），使用者可以把畫面捲到離游標兩百多列外。pivot 若還綁著
// 選取，下一次 prefetch 撞到 cap 時被丟掉的正是**使用者眼前那一段** —— 症狀是
// 列突然消失、畫面跳。
//
// **刻意不做「選取那一列一定留著」**：留下一列孤島會讓 buffer 不連續，隨後的
// pruneListToSegment（只留 pivot 所在的連續段）本來就會把它丟掉，等於白做。
// 選取被淘汰掉的降級是既有且正確的——_cursorPos 會 snap 到最近的存活列，而
// 開文走的是序號 jump 交易、不依賴那一列還在 buffer 裡。
//
// **剛長出來的那一端不砍**（grewDir，見 listGrowthDir）：補頁只朝使用者捲的方向抓，
// 該丟的是另一端。只看「離樞紐的序號距離」會在樞紐落在中段時把剛補進來的那一頁
// 原樣砍掉 ⇒ 緩衝不長、demand 的水位（**可見**列數 top < 2B）永遠不到 ⇒ 每 ~90ms
// 再補一頁、停不下來。序號距離與可見列數的落差來自刪文／黑名單隱藏列（C_Chat 刪文
// 多就容易踩到）；實測長度卡在 230 不再增加，
// 進一篇文章重建緩衝才恢復。另一端只砍到保護區為止，再多的才退回下面的平衡規則。
// **保護區兩邊不對稱**：樞紐＝視口**頂**，視口在它下方 ⇒ 往上長（砍底端）要保住樞紐
// 以下 EVICT_PROTECT_BELOW 列（視口＋餘裕）；往下長（砍頂端）時樞紐以上根本不在畫面
// 裡，只留 EVICT_PROTECT_ABOVE 列餘裕。對稱保護 100 列時往下補照樣卡死（實測
// 長度卡在 222：視口上方只有幾十列，全在保護區內
// ⇒ 退回平衡規則、又把剛補的底端砍掉）。grewDir=0（兩端都動、遠跳、不知道）＝原規則。
//
// **上限算的是可見列，不是原始列**（`opts.isHidden`，見 isHiddenListRow）：上限存在
// 是為了重繪成本，而隱藏列（刪除文／黑名單）根本不渲染（term_view 只畫 seq）。
// 用原始列數當上限時，可見列之間隔著一大段刪除文（Test 板每週清板，
// 214..766 幾乎全刪）就永遠補不過去——剛補的頁離視口
// 超過上限，一合併就被砍、demand 的水位（可見列）永遠不到 ⇒ 一路 PgUp 到第 1 篇再重來。
// 隱藏列也不是免費的（一列 ≈16KB 的 TermChar）⇒ 另有總列數硬上限 `opts.hardCap`；
// 撞到它而砍掉剛長出來的那一端時，由呼叫端回報成長停滯（ListSession.noteGrowthStalled）。
// 沒給 opts ＝每列都可見、沒有硬上限（舊行為，看板列表用這個）。
//
// Mutates numMap in place; the pinned map is never evicted (a handful of rows at
// most). Returns which end(s) got dropped so the session can clear the matching
// _edgeUp/_edgeDown flag — demand must be able to re-fetch an evicted segment.
export const EVICT_PROTECT_BELOW = 100;
export const EVICT_PROTECT_ABOVE = 10;
export function evictListBuffer(numMap, pivotNum, cap, grewDir, opts) {
  const r = { evictedUp: false, evictedDown: false };
  if (!numMap || numMap.size <= cap) return r;
  const isHidden = opts && opts.isHidden;
  const hardCap = opts && opts.hardCap > 0 ? Math.max(opts.hardCap, cap) : Infinity;
  const nums = Array.from(numMap.keys()).sort((a, b) => a - b);
  // 每列的權重：可見 1、隱藏 0。
  const vis = new Array(nums.length);
  let visible = 0;
  for (let i = 0; i < nums.length; ++i) {
    vis[i] = isHidden && isHidden(numMap.get(nums[i])) ? 0 : 1;
    visible += vis[i];
  }
  const sel = pivotNum == null ? Infinity : pivotNum;
  let lo = 0;
  let hi = nums.length - 1;
  const over = () => visible > cap || hi - lo + 1 > hardCap;
  const dropLo = () => {
    visible -= vis[lo];
    numMap.delete(nums[lo++]);
    r.evictedUp = true;
  };
  const dropHi = () => {
    visible -= vis[hi];
    numMap.delete(nums[hi--]);
    r.evictedDown = true;
  };
  if (grewDir) {
    let pivotIdx = nums.length;
    for (let i = 0; i < nums.length; ++i)
      if (nums[i] >= sel) {
        pivotIdx = i;
        break;
      }
    // 保護區也以可見列計（視口裡的是可見列）。
    let visBelow = 0;
    for (let i = pivotIdx + 1; i <= hi; ++i) visBelow += vis[i];
    let visAbove = 0;
    for (let i = lo; i < pivotIdx && i <= hi; ++i) visAbove += vis[i];
    while (over()) {
      if (grewDir < 0 && visBelow > EVICT_PROTECT_BELOW) {
        visBelow -= vis[hi];
        dropHi();
      } else if (grewDir > 0 && visAbove > EVICT_PROTECT_ABOVE) {
        visAbove -= vis[lo];
        dropLo();
      } else break;
    }
  }
  while (over()) {
    if (sel - nums[lo] >= nums[hi] - sel) dropLo();
    else dropHi();
  }
  return r;
}

// 好讀列表緩衝的總列數硬上限（含隱藏列；可見列上限是 MAX_LIST_ROWS）。≈37 頁全隱藏的
// 刪除文，記憶體 ≈ 1200 × 16KB。
export const MAX_LIST_TOTAL_ROWS = 1200;

// numMap 的序號範圍 { lo, hi }；空 map ⇒ { lo: Infinity, hi: -Infinity }。
export function listNumRange(numMap) {
  let lo = Infinity;
  let hi = -Infinity;
  if (numMap)
    for (const n of numMap.keys()) {
      if (n < lo) lo = n;
      if (n > hi) hi = n;
    }
  return { lo, hi };
}

// 這一頁合併進緩衝後，緩衝往哪一端長：-1＝頂端（更舊的序號，往上補頁）、1＝底端、
// 0＝兩端都動／都沒動／緩衝原本是空的（交給 evictListBuffer 的平衡規則）。
// entries 是 accumulateListLines 準備合併的列（num 為 null 的置底列不算）。
export function listGrowthDir(numMap, entries) {
  if (!numMap || !numMap.size || !entries) return 0;
  const range = listNumRange(numMap);
  const prevMin = range.lo;
  const prevMax = range.hi;
  let up = false;
  let down = false;
  for (let i = 0; i < entries.length; ++i) {
    const n = entries[i].num;
    if (n == null) continue;
    if (n < prevMin) up = true;
    if (n > prevMax) down = true;
  }
  return up === down ? 0 : up ? -1 : 1;
}

// 數字跳號送出的鍵（stuff.c#search_num：genbuf[10]、getdata_buf 長度 9 ⇒ NUMECHO 只收前
// 8 位數字，atoi 後超過總數夾到最後一項）。先夾到 8 位上限再轉字串：num ≥ 1e21 時
// String(num) 是指數記號 '1e+21'，NUMECHO 丟掉 e／+ 只剩 '121' ⇒ 跳到第 121 項。
// 9 位以上的數字在 server 端取前 8 位也遠超總數 ⇒ 夾成 99999999 結果相同（跳到最後）。
export const MAX_JUMP_NUM = 99999999;
export function jumpNumberKeys(num) {
  return String(num > MAX_JUMP_NUM ? MAX_JUMP_NUM : num) + '\r';
}

// The article number at a buffer edge: smallest (direction<0, the "older" top)
// or largest (direction>0, bottom) non-null entry of the ASCENDING nums array.
// null when the buffer holds no numbered rows. Anchored prefetch jumps the real
// cursor here before paging (see _enqueuePrefetch).
export function bufferEdgeNum(nums, direction) {
  if (!nums || !nums.length) return null;
  if (direction < 0) {
    for (let i = 0; i < nums.length; ++i) if (nums[i] != null) return nums[i];
    return null;
  }
  for (let i = nums.length - 1; i >= 0; --i) if (nums[i] != null) return nums[i];
  return null;
}

// Which absolute listLines indices survive the blacklist drop. MUST mirror the
// PAGE_LIST branch of Screen.js#computeAnnotations (the render-side hide): an
// author hit on the parsed author column, else a title-keyword hit. Kept here as
// a pure text function so local navigation can walk exactly the rows the user
// sees. `rowTexts` = listLines mapped through rowToText.
// followOnly（P36「只看關注」，view.listFollowOnly()）：開著時沒命中關注名單的列也藏。
export function visibleListIndices(rowTexts, blacklistSet, titleKeywords, followOnly) {
  const hasBlacklist = blacklistSet && blacklistSet.size > 0;
  const hasTitle = titleKeywords && titleKeywords.length > 0;
  const out = [];
  for (let i = 0; i < rowTexts.length; ++i) {
    if (!hiddenListRowText(rowTexts[i], hasBlacklist && blacklistSet, hasTitle && titleKeywords, followOnly))
      out.push(i);
  }
  return out;
}

// 單列版的 visibleListIndices 判斷（兩者共用這一份，不變量 10）。判準本身在
// list_row_filter#isHiddenListText（所有功能共用的唯一一份）：不是列表形的列一律可見
// （與 computeAnnotations 的同一道守門對稱）；刪除文與站方隱藏的文章開不了（pttbbs read_post →
// READ_SKIP，序列化開文會卡住）⇒ 跟黑名單命中一樣藏。
function hiddenListRowText(text, blacklistSet, titleKeywords, followOnly) {
  return isHiddenListText(text, blacklistSet, titleKeywords) || isFollowOnlyHidden(text, followOnly);
}

// 緩衝裡的一列（TermChar 陣列）在好讀視窗會不會被隱藏——evictListBuffer 用它把隱藏列
// 排除在列數上限之外（見該函式註解）。
export function isHiddenListRow(row, blacklistSet, titleKeywords, followOnly) {
  const hasBlacklist = blacklistSet && blacklistSet.size > 0;
  const hasTitle = titleKeywords && titleKeywords.length > 0;
  return hiddenListRowText(rowToText(row), hasBlacklist && blacklistSet, hasTitle && titleKeywords, followOnly);
}
