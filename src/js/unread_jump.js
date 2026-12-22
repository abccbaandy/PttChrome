// 跳到第一篇未讀（桌機快捷鍵 pref unreadJumpKey，預設 F7；手機工具列「更多」）。
// 設計與 pttbbs 讀碼依據見 docs/unread-jump.md。
//
// 流程（全程原生鍵；列表好讀時畫面凍著、落地即回好讀）：End → 從最新往回讀這一頁的已讀標記 → 還沒到已讀區
// 就 PgUp 再讀一頁 …… 最多 MAX_PGUP 次；找到就送 `<編號>⏎` 把游標停在那一篇。
//
// 「第一篇未讀」要**從新往舊**判斷：最新的文章是未讀、往上連續出現 READ_RUN 篇非未讀
// （已讀 ' '、~ 有新推文…）＝已經走進已讀區，那段已讀區之下、最上面的那篇未讀就是答案。
// 只看單一篇已讀會被「中間挑著讀過幾篇」騙到。
//
// 已讀標記（pttbbs mbbsd/bbs.c#readdoent，cell 8）：`isunread ? '+' : ' '`，modified 是 '~'；
// M 標記的未讀是 'M'。這裡的「未讀」＝ '+' 與 'M'（兩者都是 brc_unread == 1）。
// 'D'（tag）、'!'（solved）蓋掉了未讀資訊 ⇒ 中性：不算未讀、也不算進已讀連續數。

import { isHiddenListText, listFilterOf } from './list_row_filter';
import { charCells } from './string_util';
import { parseListArticleNum, rowToText } from './comment_parse';
import { OWNER_BOARD_LIST } from './list_render_owner';
import { refreshTargetOf } from './screen_refresh';
import { submitSerializedSteps, submitBlockedHint, beginInFlight, endInFlight } from './article_search';
import { endLanded, numJumpLanded } from './aid_navigation';
import { serializedOpHint } from './serialized_op_gate';
import { HINT_ERROR } from './status_hint';
import { recordFor } from './reading_record';
import { readEffectivePrefs } from './pref_storage';
import { UnreadJumpProgress, rowShowsNum, dividerLabel, LANDED_MIN_MS } from './unread_jump_ui';

export const UNREAD_JUMP_FLAG = 'unreadJumpInFlight';
export const UNREAD_JUMP_HINT = '正在找第一篇未讀，請稍候…';
// 往上連續幾篇非未讀＝走進已讀區。
export const READ_RUN = 5;
// 最多往上翻幾頁，找不到就放棄、停在原地。
export const MAX_PGUP = 20;

const KEY_END = '\x1b[4~';
const KEY_PGUP = '\x1b[5~';

const UNREAD_MARKS = '+M';
const NEUTRAL_MARKS = 'D!';
const MARK_CELL = 8;

// 一列的已讀標記（cell 8）。全形字（舊游標 ●、★）佔兩格，按格數算。
export function listRowMark(text) {
  let cell = 0;
  for (const ch of text || '') {
    if (cell === MARK_CELL) return ch;
    cell += charCells(ch);
    if (cell > MARK_CELL) return null;
  }
  return null;
}

// 一頁畫面 → 有編號的文章 [{ num, mark }]，由新到舊。置底（★，無編號）不算；
// 列表好讀會藏起來的列（刪除文、鎖文、黑名單：list_row_filter#isHiddenListText）標記是
// 中性——不會跳到使用者在列表上看不到的那篇。nums ＝ list_session facts.nums（游標列的
// 編號已補回）；filter ＝ listFilterOf(view)。
export function pageUnreadEntries(rowTexts, nums, rows, filter) {
  const out = [];
  const last = (rows || rowTexts.length) - 2;
  const f = filter || {};
  for (let r = 3; r <= last; ++r) {
    const num = nums ? nums[r] : null;
    if (num == null) continue;
    const text = rowTexts[r] || '';
    const mark = isHiddenListText(text, f.blacklist, f.titleKeywords) ? null : listRowMark(text);
    out.push({ num: num, mark: mark });
  }
  out.sort(function(a, b) {
    return b.num - a.num;
  });
  return out;
}

// seen ＝讀過幾篇（進度卡第二行）、unread ＝其中幾篇未讀（落地分界的「以下未讀 N 篇」：
// 走進已讀區之前看到的未讀都在答案那篇以下）。
export function initialScanState() {
  return { lastUnread: null, run: 0, lowest: Infinity, done: false, seen: 0, unread: 0 };
}

// 吃一頁（由新到舊），回新的 state。done ＝已經走進已讀區；那時 lastUnread 就是答案
// （null ＝最新的幾篇都讀過了，沒有未讀）。progressed ＝這頁有沒有比上一頁更舊的文章
// （PgUp 到頂時 read_move_cursor 夾在第 1 篇，畫面不再往上 ⇒ false）。
export function scanUnreadPage(state, entries) {
  const s = Object.assign({}, state, { progressed: false });
  for (let i = 0; i < entries.length && !s.done; ++i) {
    const e = entries[i];
    if (e.num >= s.lowest) continue;
    s.lowest = e.num;
    s.progressed = true;
    s.seen++;
    if (e.mark == null || NEUTRAL_MARKS.indexOf(e.mark) >= 0) continue;
    if (UNREAD_MARKS.indexOf(e.mark) >= 0) {
      s.lastUnread = e.num;
      s.unread++;
      s.run = 0;
    } else if (++s.run >= READ_RUN) {
      s.done = true;
    }
  }
  return s;
}

// 這一頁讀完之後下一步做什麼：
//   { action: 'jump', num }  找到了（或翻到第 1 篇，最上面那篇未讀就是答案）
//   { action: 'none' }       最新的幾篇都讀過了
//   { action: 'pgup' }       還沒走進已讀區，再往上一頁
//   { action: 'give-up' }    翻了 MAX_PGUP 頁還找不到，停在原地
export function nextUnreadAction(state, pgups) {
  if (state.done || !state.progressed || state.lowest <= 1) {
    return state.lastUnread != null
      ? { action: 'jump', num: state.lastUnread }
      : { action: 'none' };
  }
  if (pgups >= MAX_PGUP) return { action: 'give-up' };
  return { action: 'pgup' };
}

// PgUp 落地：同板的列表、游標在條目區、這頁讀得到編號。
export function pageLanded(facts) {
  if (!facts || facts.boardName == null) return false;
  if (facts.curY < 3 || facts.curY > facts.rows - 2) return false;
  return (facts.nums || []).some(function(n) {
    return n != null;
  });
}

// 落地分界（P84）：落地後等列表好讀重建、畫面穩定再量那一列。
const DIVIDER_SETTLE_MS = 120;
const DIVIDER_RETRY_MS = 250;

// 這一幀畫的列表快照（term_view._listWindowLines）裡編號 num 是第幾列（＝data-row）；沒有 ⇒ -1。
// 捲動時每個事件都會問、整段序列可到數百列 ⇒ 同一份快照只掃一次。
let rowOfNumMemo = { lines: null, num: null, row: -1 };
export function windowRowOfNum(lines, num) {
  if (!lines || num == null) return -1;
  if (rowOfNumMemo.lines !== lines || rowOfNumMemo.num !== num) {
    const row = lines.findIndex(function(l) {
      return !!l && parseListArticleNum(rowToText(l)) === num;
    });
    rowOfNumMemo = { lines: lines, num: num, row: row };
  }
  return rowOfNumMemo.row;
}

// 落地之後還在不在同一個列表。列表好讀在畫（buffer／交易中凍住的 frozen）⇒ 看是不是同一個板、有沒有
// 正在開文章；原生畫面 ⇒ 看這一幀是不是文章列表（重新整理同一個判準）。
export function stillOnLandedList(core, landed) {
  const buf = core && core.buf;
  if (!buf || !landed) return false;
  const mode = buf.listRenderMode;
  if (mode === 'buffer' || mode === 'frozen') {
    if (buf.listRenderOwner === OWNER_BOARD_LIST) return false;
    const ls = core.listSession;
    if (!ls || ls.state === 'opening') return false;
    const pos = typeof ls.readingPosition === 'function' ? ls.readingPosition() : null;
    // 交易途中看板身分可能暫時清掉（pos 是 null）⇒ 畫面還凍著，不當成離開。
    return !pos || pos.board == null || landed.board == null || pos.board === landed.board;
  }
  const t = refreshTargetOf(core);
  return !!t && t.kind === 'article-list';
}

// 好讀列表上編號 num 那一列（手機是卡片本體）。用編號找、不看游標：跳過去之後按 ↓ 游標就走了，
// 分界還要留在原來那一篇。列表好讀沒在畫、那一篇不在這份快照裡 ⇒ null。桌機列的文字還要真的寫著
// 那個編號（手機卡片把編號和日期排在同一段、字串黏在一起，認不了字 ⇒ 只靠快照）。
export function landedRowElement(core, num) {
  const view = core && core.view;
  const mode = view && view.buf && view.buf.listRenderMode;
  if (mode !== 'buffer' && mode !== 'frozen') return null;
  const row = windowRowOfNum(view._listWindowLines, num);
  const root = typeof document !== 'undefined' ? document.getElementById('mainContainer') : null;
  if (row < 0 || !root) return null;
  const el = root.querySelector('[data-type="bbsline"][data-row="' + row + '"]');
  if (!el) return null;
  if (!view.listCards && !rowShowsNum(el.textContent, num)) return null;
  return el;
}

export function UnreadJump(core) {
  this._core = core;
  // 正在跑的那一次（null ＝沒在跑）。cancel() 只在這裡留旗標，下一頁讀完時才收手。
  this._run = null;
  this._ui = null;
  // 落地回饋還掛著的那一次（null ＝沒有）：{ board, num, msg }。離開列表、再找一次就收。
  this._landed = null;
  // 故障停用（docs/feature-isolation.md）：看不到換畫面就收不掉 ⇒ 停用期間不掛落地回饋。
  this._landedOff = false;
  const self = this;
  if (core.buf && core.buf.addEventListener)
    core.buf.addEventListener(
      'screenSettled',
      function() {
        self._landedOff = false; // 新連線恢復監聽 ⇒ 又跑得到這裡
        self._followLanded();
      },
      {
        feature: 'unreadJumpDivider',
        disable: function() {
          self._landedOff = true;
          self._clearLanded();
        }
      }
    );
}

UnreadJump.prototype = {
  _hint: function(msg, ms, level) {
    const view = this._core.view;
    if (view && view.flashListHint) view.flashListHint(msg, ms || 3000, level);
  },

  _progress: function() {
    if (!this._ui) {
      const self = this;
      this._ui = new UnreadJumpProgress({
        onCancel: function() {
          self.cancel();
        }
      });
    }
    return this._ui;
  },

  // 落地回饋收掉：分界線與完成提示一起（提示已經換成別句就不動它）。
  _clearLanded: function() {
    const landed = this._landed;
    if (!landed) return;
    this._landed = null;
    if (this._ui) this._ui.clearDivider();
    const view = this._core.view;
    if (view && view.hideListHint) view.hideListHint(landed.msg);
  },

  // 畫面換了一幀：離開那個列表就收，還在就重新找那一列。
  _followLanded: function() {
    if (!this._landed) return;
    if (!stillOnLandedList(this._core, this._landed)) this._clearLanded();
    else if (this._ui) this._ui.followDivider();
  },

  // 這一幀能不能用（文章列表，與重新整理同一個判準）。
  available: function() {
    const core = this._core;
    if (!core.conn || !core.conn.isConnected) return false;
    const t = refreshTargetOf(core);
    return !!t && t.kind === 'article-list';
  },

  // 找的過程中按「取消」／Esc（P83）。回 true ＝這次在跑而且還能取消（呼叫端吞掉 Esc）。
  // 只留旗標：正在等回應的那一步照常收完，下一頁讀完時改送「回到原本那篇」的跳號。
  // 已經在跳號（最後一步）就不能取消了 ⇒ 回 false，Esc 照舊走忙碌閘門。
  cancel: function() {
    const run = this._run;
    if (!run || run.phase !== 'scan') return false;
    if (!run.cancelled) {
      run.cancelled = true;
      if (run.ui) run.ui.cancelling();
    }
    return true;
  },

  // 一律回 true（呼叫端吞掉快捷鍵）：F 鍵本來就送不到 PTT，不能用時給提示而不是
  // 交給瀏覽器（F7 在 Chrome 是「鍵盤瀏覽模式」對話框）。
  start: function() {
    const core = this._core;
    if (!this.available()) {
      this._hint('只有在文章列表才能跳到第一篇未讀');
      return true;
    }
    const busy = serializedOpHint(core);
    if (busy) {
      this._hint(busy);
      return true;
    }
    this._clearLanded();
    const self = this;
    const prefs = readEffectivePrefs();
    const view = core.view || {};
    // 進度卡跟一般狀態提示同一個總開關（showStatusHints）。
    const showProgress = prefs.unreadJumpProgress !== false && view.showStatusHints !== false;
    const showDivider = prefs.unreadJumpDivider !== false;
    let state = initialScanState();
    let pgups = 0;
    // expect 拿得到 (snapshot, facts)、onDone 拿不到 ⇒ 由 expect 記下落地那一幀。
    let landed = null;
    // 跳號落地那一幀的看板（落地回饋認「還在同一個列表」用）。
    let landedBoard = null;
    // 序列是**邊走邊長**的：每讀完一頁才決定下一步（PgUp／跳號／收手）。兩條送出路徑
    // （列表好讀 passthrough、原生 CommandQueue）都在第 i 步 onDone 之後才讀
    // steps[i + 1]，所以在 onDone 裡 push 進去就會接著送。
    const steps = [];
    const end = function() {
      endInFlight(core, UNREAD_JUMP_FLAG);
    };
    // 閱讀紀錄（決策表 'unread-jump'）：目的就是移動，找不到也停在翻到的那頁；取消＝回原處。
    let bm = recordFor(core).begin('unread-jump');
    // 取消時跳回去的那篇：書籤記著按下去當下游標那篇（好讀＝選取的那篇、原生＝游標列）。
    const originNum = bm && bm.list && bm.list.cursorNum != null ? bm.list.cursorNum : null;
    const run = { phase: 'scan', cancelled: false, ui: null };
    this._run = run;
    // 好讀列表接管中 ⇒ 送出後畫面凍住（調暗）；原生 ⇒ 使用者看得到 PTT 在翻頁，不調暗。
    const owner = typeof core.activeListSession === 'function' ? core.activeListSession() : null;
    if (showProgress) {
      run.ui = this._progress();
      run.ui.begin(!!owner);
      // 進度卡比「讀取中…」具體：期間不疊那一顆（凍結交易會開它）。
      if (view.setListLoadingSuppressed) view.setListLoadingSuppressed(true);
    }
    // 收起進度卡（每個出口都要走，漏一條就是卡片／調暗永久掛著）。
    const closeUi = function() {
      if (self._run === run) self._run = null;
      if (!run.ui) return;
      run.ui.end();
      if (view.setListLoadingSuppressed) view.setListLoadingSuppressed(false);
    };
    const finish = function(outcome) {
      end();
      if (bm) recordFor(core).end(bm, outcome);
      bm = null;
      closeUi();
    };
    const push = function(step) {
      // 每一步都補 \f：PgUp 已經在第一頁、跳號目標就是游標所在列時 PTT 送零 byte，
      // 沒有 settle 就只能等逾時（list_session._enqueueCursorSyncJump 同一個理由）。
      step.fullRepaint = true;
      step.onFail = function() {
        finish('fail');
        self._hint('跳到第一篇未讀失敗（已停在原生畫面）', 0, HINT_ERROR);
      };
      step.onFlushed = function() {
        end();
        closeUi();
      };
      steps.push(step);
    };
    // 跳號（從「跳至第幾項」prompt 送出，numJumpLanded 要求游標列＝目標編號）。
    const pushJump = function(num, kind, onDone) {
      run.phase = 'jump';
      if (run.ui) run.ui.committing();
      beginInFlight(core, UNREAD_JUMP_FLAG, UNREAD_JUMP_HINT);
      push({
        keys: String(num) + '\r',
        kind: kind,
        expect: function(snap, facts) {
          if (!numJumpLanded(facts, num)) return false;
          landedBoard = facts.boardName;
          return true;
        },
        onDone: onDone
      });
    };
    // trust ＝這一步的落點指紋能不能自證游標（列表好讀落地即回好讀的前提，見
    // list_session._beginLandingTransaction）：End 的 endLanded 要求游標＝最後一列非空列，
    // 舊游標能過就跟真落點同一列；PgUp 的 pageLanded 只看「在條目區」，做不到 ⇒ 它若是
    // 最後一步（翻到上限放棄）就照舊交給靜置探針。
    const pageStep = function(keys, kind, landedFn, trust) {
      push({
        keys: keys,
        kind: kind,
        trustLanding: trust,
        expect: function(snap, facts) {
          if (!landedFn(facts)) return false;
          landed = facts;
          return true;
        },
        onDone: onPage
      });
    };
    const onPage = function() {
      const f = landed || {};
      state = scanUnreadPage(state, pageUnreadEntries(f.rowTexts || [], f.nums, f.rows, listFilterOf(core.view)));
      if (run.ui) run.ui.update(pgups, state.seen);
      if (run.cancelled) {
        // 取消（P83）：回到按下去之前那篇。認不出原本那篇（置底、不在列表上）就停在翻到的那頁。
        if (originNum != null) {
          pushJump(originNum, 'unread-cancel', function() {
            finish('cancel');
            self._hint('已取消，回到原本的位置', 1500);
          });
          return;
        }
        finish('cancel');
        self._hint('已取消跳到第一篇未讀', 1500);
        return;
      }
      const next = nextUnreadAction(state, pgups);
      if (next.action === 'pgup') {
        pgups++;
        // 第一步的 onDone 被 submitSerializedSteps 包過、會先解除旗標 ⇒ 接續時重新掛上
        //（同步執行，中間沒有使用者按鍵插得進來）。
        beginInFlight(core, UNREAD_JUMP_FLAG, UNREAD_JUMP_HINT);
        pageStep(KEY_PGUP, 'unread-pgup', pageLanded, false);
        return;
      }
      if (next.action === 'jump') {
        const unread = state.unread;
        pushJump(next.num, 'unread-jump', function() {
          finish('done');
          // 篇數在提示裡也寫一次：原生列表不畫分界，好讀列表那一篇也可能很快就捲出畫面。
          const msg = '✓ 已跳到第一篇未讀，' + dividerLabel(unread);
          self._hint(msg, LANDED_MIN_MS);
          if (self._landedOff) return;
          self._landed = { board: landedBoard, num: next.num, msg: msg };
          if (showDivider) self._drawDivider(next.num, unread);
        });
        return;
      }
      finish('done');
      if (next.action === 'none') self._hint('最新的文章都讀過了，沒有未讀');
      else self._hint('往上翻了 ' + MAX_PGUP + ' 頁仍找不到第一篇未讀，停在這裡');
    };
    pageStep(KEY_END, 'unread-end', endLanded, true);
    // 列表好讀接管中：凍結交易，翻頁過程不畫給使用者看，跳號落地那一幀直接回好讀
    // （跳號從「跳至第幾項」prompt 送出、numJumpLanded 要求游標列＝目標編號）。
    if (
      !submitSerializedSteps(core, steps, {
        kind: 'unread-jump',
        flag: UNREAD_JUMP_FLAG,
        hint: UNREAD_JUMP_HINT,
        resumeOnLanding: true
      })
    ) {
      closeUi();
      if (bm) recordFor(core).end(bm, 'fail');
      this._hint(submitBlockedHint(core, '指令處理中，請稍候再試'));
    }
    return true;
  },

  // 落地分界（P84）：只在好讀列表畫（原生不畫）；畫面重建後才量，量不到再試一次，仍認不出就算了
  // （完成提示已經說了跳到哪一篇）。
  _drawDivider: function(num, unread) {
    const self = this;
    const core = this._core;
    const landed = this._landed;
    const findRow = function() {
      return stillOnLandedList(core, landed) && landedRowElement(core, num);
    };
    const onGone = function() {
      if (self._landed === landed) self._clearLanded();
    };
    const tryDraw = function(retry) {
      // 等待期間已經收掉了（離開列表、又按一次）⇒ 不畫。
      if (self._landed !== landed) return;
      if (self._progress().showDivider(findRow, unread, onGone)) return;
      if (retry) setTimeout(function() {
        tryDraw(false);
      }, DIVIDER_RETRY_MS);
    };
    setTimeout(function() {
      tryDraw(true);
    }, DIVIDER_SETTLE_MS);
  }
};

export default UnreadJump;
