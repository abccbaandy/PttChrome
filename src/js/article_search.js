// 搜尋彈窗（文章列表的 / ? a Z ＋看板的 s）：攔截判準、prompt 指紋、送出序列。
//
// 為什麼要攔：pttbbs 的輸入記憶（↑ 叫回上一筆）是**整個登入 session 共用一份**
// （mbbsd/vtuikit.c 的 `static InputHistory ih`＋InputHistoryAdd，IH_BUFSIZE 508 bytes，
// IH_MIN_SIZE ≥2 bytes 才存，只有 VGET_NOECHO／VGET_PASSWORD 不存，見 vgetstring_sz 收尾），
// 跳號 prompt ` 跳至第幾項: `（stuff.c#search_num，NUMECHO）照樣存進去
// ⇒ 列表好讀／看板列表在背景送的 `N\r` 會把使用者真正的搜尋關鍵字擠掉，↑ 只叫得
// 回一串數字。client 關不掉 server 的記憶，所以改成自己記（search_history.js），
// 並在按下搜尋鍵時改開彈窗。細節見 docs/article-search.md。
//
// 純函式吃 App-ish 物件（同 long_push_gate.js 的慣例）：term_view（舊式 prototype）、
// React 工具列與 unit 都能直接呼叫。**只讀 e.key／修飾鍵**，理由同 long_push_gate
// 檔頭（sendKeyAsUser 合成的事件沒有 code/target）。

import { u2b } from './string_util';
import { boardListContextKind } from './board_list_parse';
import { listRenderOwnerOf, OWNER_ARTICLE_LIST } from './list_render_owner';
import { rowHasTitle, MAIN_MENU } from './screen_titles';
import { isArchiveListFooter } from './screen_captions';
import { readEffectivePrefs } from './pref_storage';
import { recordFor } from './reading_record';
import { SLOW_STEP_BUDGET } from './aid_navigation';
import {
  serializedOpHint,
  PROMPT_PENDING_HINT,
  promptPendingNow,
  disconnectedNow,
  disconnectedHint
} from './serialized_op_gate';
import { acquireWire, releaseWire } from './wire_lease';
import { screenBehindKeys } from './typed_ahead';
import { KEY_ABORT } from './screen_dismiss';
export { PROMPT_PENDING_HINT, promptPendingNow };

// 種類 → PTT 端的按鍵。`?` 與 `/` 是同一個指令（read.c#read_cmds 都綁 read_cmd_search_keyword），送出一律用 `/`。
// `Z` 是推文數（大寫；小寫 z 是精華區，bbs.c 的 bbs_cmd_man）。
export const SEARCH_KINDS = ['title', 'author', 'push', 'board'];
export const SEARCH_KEY_OF = { title: '/', author: 'a', push: 'Z', board: 's' };
const KIND_OF_KEY = { '/': 'title', '?': 'title', a: 'author', Z: 'push', s: 'board' };

// 鍵盤攔得到的鍵 → 種類；不是搜尋鍵回 null。`s` 只在 availableSearchKinds 含 board 的
// 畫面才攔（文章列表／看板列表／主功能表），其他選單的 s 是「跳到 s 開頭的項目」。
export function searchKindOfKey(key) {
  return Object.prototype.hasOwnProperty.call(KIND_OF_KEY, key) ? KIND_OF_KEY[key] : null;
}

// prompt 指紋。全部出自 pttbbs 原始碼（Big5 轉 UTF-8 後逐字抄）：
//   read.c#ask_filter_predicate：getdata(b_lines, 0, …)，已在搜尋結果裡
//   （MODE_SELECT）時改成「增加條件 …」。推文數那句在 CONFIG_OLD_RECOMMEND 下少了
//   「 (<0則搜噓文數) 」，所以只比前綴。
//   新留言系統（CONFIG_RATING）的 Z 改由 read.c#ask_score_predicate 問，分「留言數」「推噓數」兩種，
//   提示尾巴是「 [C留言數 V推噓數]: 」；先問哪一種看列表當時顯示哪一種。
//   include/common.h#MSG_SELECT_BOARD（bbs.c#do_select、menu 的 s）與
//   board.c#board_cmd_search_global（看板列表的 s）：兩段式 prompt，輸入在第 1 列。
const BOTTOM_PROMPTS = {
  title: ['搜尋標題: ', '增加條件 標題: '],
  author: ['搜尋作者: ', '增加條件 作者: '],
  push: [
    '搜尋推文數高於多少',
    '增加條件 推文數: ',
    '搜尋留言數高於多少',
    '增加條件 留言數 ',
    '搜尋推噓數高於多少',
    '增加條件 推噓數 '
  ]
};
// 新留言系統的 Z 正在問「留言數」（不收負數）／「推噓數」（可以打負數）。
const PUSH_BY_COMMENTS = ['搜尋留言數高於多少', '增加條件 留言數 '];
const PUSH_BY_SCORE = ['搜尋推噓數高於多少', '增加條件 推噓數 '];
// 輸入欄裡的單鍵（read.c#score_search_peek）：按下馬上換成推噓數重問，不必 ⏎。
const KEY_PUSH_BY_SCORE = 'V';
export const BOARD_PROMPT = '請輸入看板名稱(按空白鍵自動搜尋)';

function startsWithAny(text, prefixes) {
  return prefixes.some((p) => text.indexOf(p) === 0);
}

// facts：{ rowTexts, rows, curY }（CommandQueue 的 settle facts 就是這個形狀）。
// 回 true ＝ 這一幀就是 kind 的輸入 prompt，游標停在輸入列上。
export function isSearchPromptFrame(kind, facts) {
  const rowTexts = (facts && facts.rowTexts) || [];
  const rows = (facts && facts.rows) || rowTexts.length;
  if (kind === 'board') {
    return facts.curY === 1 && (rowTexts[1] || '').indexOf(BOARD_PROMPT) === 0;
  }
  const prefixes = BOTTOM_PROMPTS[kind];
  if (!prefixes) return false;
  return facts.curY === rows - 1 && startsWithAny(rowTexts[rows - 1] || '', prefixes);
}

function isPushPromptOf(prefixes, facts) {
  return isSearchPromptFrame('push', facts) && startsWithAny(facts.rowTexts[facts.rows - 1], prefixes);
}

// server 端輸入欄最多收幾個 byte：read.c#ask_filter_predicate 的 getdata 欄寬是
// 推文數 7、作者 IDLEN+1、標題 TTLEN（include/pttstruct.h：IDLEN 12、TTLEN 64），
// vgetstring 只收「欄寬 − 1」個 byte，多打的響 bell 丟掉 ⇒ 送出去的條件會被靜默截斷。
const SEARCH_MAX_BYTES = { push: 6, author: 12, title: 63 };

// Big5 長度：ASCII 1 byte、其餘 2 bytes（Big5 沒有 3-byte 字）。
function big5Length(s) {
  let n = 0;
  for (let i = 0; i < s.length; ++i) n += s.charCodeAt(i) > 0x7f ? 2 : 1;
  return n;
}

// 推文數只收非零整數（可負＝噓文數）。PTT 端 `atoi(keyword) == 0` 就當取消
// （read.c ask_filter_predicate），送一個一定被丟掉的值只是多一趟。
export function normalizeSearchText(kind, text) {
  const t = String(text == null ? '' : text).trim();
  if (!t) return '';
  // 結尾是全形字時少 1 byte：關鍵字＋\r 同一包送出，剛好塞滿時後半 byte 落在 len - iend == 2，
  // 舊版 vgetstring 的 DBCS 保護會 vkey_purge() 把 \r 一起清掉（同 long_push.splitPushSpans）。
  const max = SEARCH_MAX_BYTES[kind];
  if (max && big5Length(t) > max - (t.charAt(t.length - 1) >= '\x80' ? 1 : 0)) return '';
  if (kind === 'push') {
    if (!/^-?\d+$/.test(t)) return '';
    return parseInt(t, 10) === 0 ? '' : String(parseInt(t, 10));
  }
  // 看板名稱：namecomplete 是 VGET_ASCII_ONLY（name.c#namecomplete_internal），
  // 非 ASCII 打進去也只會被丟掉 ⇒ 這裡先擋，彈窗才能說清楚。
  if (kind === 'board' && !/^[\x21-\x7e]+$/.test(t)) return '';
  return t;
}

// 從 buf 讀出判斷要的畫面事實（讀 buf 不讀 DOM，DOM 慢一幀）。buf 還沒建起來回 null。
export function searchGateFacts(core) {
  const buf = core && core.buf;
  if (!buf || typeof buf.getRowText !== 'function') return null;
  const rowTexts = [];
  for (let r = 0; r < buf.rows; ++r) rowTexts.push(buf.getRowText(r, 0, buf.cols));
  return {
    rowTexts: rowTexts,
    rows: buf.rows,
    curX: buf.cur_x,
    curY: buf.cur_y,
    // 游標停在反白輸入欄＝已經有一個 prompt 開著（使用者在打字），搜尋鍵是內容。
    inputField: typeof buf.isCursorOnInputField === 'function' && buf.isCursorOnInputField(),
    listOwner: listRenderOwnerOf(buf),
    // pager 是看板精華區開的（TermBuf.pagerContext）：footer 跟看板文章一樣，按鍵卻不通
    pagerFromEssence: !!buf.pagerFromEssence,
    // P59：手機信件列表（pref mobileMailListTools）。只在手機開：桌機的 / 與 a 照舊是 PTT
    // 原生的搜尋 prompt（鍵盤攔截也讀這個判準）。
    mailListTools:
      !!core.mobile &&
      !!readEffectivePrefs().mobileMailListTools &&
      typeof buf.isMailListScreen === 'function' &&
      buf.isMailListScreen()
  };
}

// 信件列表能用的搜尋：read.c 的共用指令（/ 標題、a 作者）；推文數在 RMAIL 直接取消
// （read.c#ask_filter_predicate `currstat == RMAIL ||`），看板 s 不是這裡的指令。
export const MAIL_SEARCH_KINDS = Object.freeze(['title', 'author']);

// 這一幀可以開哪幾種搜尋（工具列的選單與鍵盤攔截共用同一個判準）。
//   文章列表 → 全部；看板列表 → 只有看板（看板列表的 / 是「看板中文關鍵字」，
//   board.c#board_cmd_search_keyword，另一種東西，不接）；主功能表 → 只有看板（menu.c 的
//   menu_board_shortcut_cmds＝s→menu_cmd_select_board，只在 has_board_shortcuts＝
//   MMENU/TMENU/XMENU 掛上 ⇒ 只有這三個選單的 s 是選擇看板，其他選單的 s 是跳到 s 開頭的項目）；
//   手機信件列表（P59，facts.mailListTools）→ 標題、作者；
//   其他（文章、prompt、編輯器…）→ 無。
export function availableSearchKinds(facts) {
  if (!facts || facts.inputField) return [];
  if (facts.mailListTools) return MAIL_SEARCH_KINDS.slice();
  const ctx = boardListContextKind(facts);
  if (facts.listOwner === OWNER_ARTICLE_LIST || ctx === 'article-list') {
    const rowTexts = facts.rowTexts || [];
    // 封存文章沒有綁 s：送出去板名會一個字一個字變成那裡的按鍵（d 是刪除）。
    return isArchiveListFooter(rowTexts[rowTexts.length - 1])
      ? SEARCH_KINDS.filter((k) => k !== 'board')
      : SEARCH_KINDS.slice();
  }
  if (ctx === 'brdlist' || ctx === 'brdlist-other') return ['board'];
  if (rowHasTitle((facts.rowTexts || [])[0] || '', MAIN_MENU)) return ['board'];
  return [];
}

// 鍵盤／IME 兩條攔截入口的判準。
export function shouldInterceptSearchKey(opts) {
  const o = opts || {};
  const kind = searchKindOfKey(o.key);
  if (!kind) return false;
  if (o.ctrlKey || o.altKey || o.metaKey) return false;
  if (!(o.prefs && o.prefs.searchKeyOpensModal)) return false;
  return availableSearchKinds(o.facts).indexOf(kind) >= 0;
}

// term_view 的鍵盤（onKeyDown）與 IME（onTextInput）兩條入口共用。e 為 null ＝ IME
// 上字（沒有修飾鍵）。回 true ＝彈窗開了，呼叫端吞掉這個鍵；core.openSearchModal
// 是 noop（ContextMenu 還沒 mount）時回 false ⇒ 照原生送出，**絕不吞了又不開**。
export function tryOpenSearchModal(core, key, e) {
  const kind = searchKindOfKey(key);
  if (!kind || !core || typeof core.openSearchModal !== 'function') return false;
  // 畫面還停在上一個鍵之前（打字太快）：這個鍵多半是提問的內容。
  if (screenBehindKeys(core)) return false;
  if (
    !shouldInterceptSearchKey({
      key: key,
      ctrlKey: !!(e && e.ctrlKey),
      altKey: !!(e && e.altKey),
      metaKey: !!(e && e.metaKey),
      prefs: readEffectivePrefs(),
      facts: searchGateFacts(core)
    })
  )
    return false;
  return !!core.openSearchModal(kind);
}

// 送出序列：先送搜尋鍵，**等 prompt 真的出現**才送關鍵字＋Enter。不可以一次送出：
// pttbbs 的 typeahead 會吞掉中間幀（協定 §2），而搜尋鍵沒被接受時（例如畫面在送出前
// 變了）關鍵字的每個字母都會落回列表按鍵 —— `a`/`Z`/`s`/數字全是指令。
export function buildSearchSteps(kind, text, cb) {
  const key = SEARCH_KEY_OF[kind];
  const value = normalizeSearchText(kind, text);
  if (!key || !value) return null;
  const c = cb || {};
  let askingComments = false;
  const steps = [
    {
      keys: key,
      kind: 'search-open',
      expect: function(snapshot, facts) {
        if (!isSearchPromptFrame(kind, facts || {})) return false;
        askingComments = kind === 'push' && isPushPromptOf(PUSH_BY_COMMENTS, facts);
        return true;
      },
      // prompt 沒出現＝PTT 不接受（站內信的推文數搜尋、沒權限…）：關鍵字絕不送。
      onFail: c.onFail
    },
    {
      // CommandQueue 綁的是 raw conn.send ⇒ Big5 轉碼要自己做（同
      // list_session._beginTextPassthrough）。
      keys: u2b(value) + '\r',
      kind: 'search-submit',
      // 搜尋要等 server 的搜尋服務（read.c#select_read → search_predicates_window）、
      // 看板搜尋是進板 ⇒ 不是一般按鍵的回應速度。
      ...SLOW_STEP_BUDGET,
      // 落地＝prompt 消失：結果列表（NEWDIRECT）、找不到的 vmsg、進板都會蓋掉它
      // （getdata／namecomplete 收到 Enter 一定返回，name.c#nc_cb_peek）。打字回顯的
      // 那一幀 prompt 還在，不能當落地——列表好讀的落地即回好讀就是拿這一幀判落點。
      expect: function(snapshot, facts) {
        return !isSearchPromptFrame(kind, facts || {});
      },
      onDone: c.onDone
    }
  ];
  if (kind === 'push' && value.charAt(0) === '-') {
    // 新留言系統先問哪一種看列表顯示哪一種（沒開評分的板是留言數，bbs.c#board_lists_comments；那裡新文章的
    // 推噓數恆為 0）⇒ 正數照 PTT 問的直接送，跟使用者自己按 Z 打同一個數字一樣。只有負數而且問的是留言數
    // 才先換成推噓數（留言數不收負號，「-10」會變成 10），畫面真的換過來才送數字。
    // 已經是推噓數、或舊系統的推文數 ⇒ 第一步落地時把這一步拿掉。
    steps[0].onDone = function() {
      if (!askingComments) steps.splice(1, 1);
    };
    steps.splice(1, 0, {
      keys: KEY_PUSH_BY_SCORE,
      kind: 'search-by-score',
      fullRepaint: true,
      expect: function(snapshot, facts) {
        return isPushPromptOf(PUSH_BY_SCORE, facts || {});
      },
      // 換不過來：數字不送，輸入欄也不留著。
      onFail: function(reason, facts) {
        if (c.closePrompt) c.closePrompt(facts);
        if (c.onFail) c.onFail(reason, facts);
      }
    });
  }
  return steps;
}

// 兩步在途時拿著線路使用權（wire_lease，owner 'searchInFlight'），由 serialized_op_gate 讀：期間使用者的鍵一律
// 吞掉＋提示。少了它，「搜尋鍵已上線、prompt 還沒畫出來」那一刻按的 Enter 會先到
// server，把空 prompt 送出（＝取消），關鍵字接著落到列表上變成指令（live 錄製檔
// live-2026-10-07T12-51-14：`/\f` → End → `\r` → 關鍵字永遠沒送）。
// 解除點：第二步完成／任一步失敗／被 flush；保底計時器防任何一條漏掉造成永久吞鍵。
export const SEARCH_INFLIGHT_MAX_MS = 15000;

export const SEARCH_HINT = '搜尋中，請稍候…';

// 向線路取得使用權（wire_lease）。flag ＝使用權的 owner（也是 core 上的鏡像欄位名），
// 預設 'searchInFlight'；別的功能（screen_refresh 的 'refreshInFlight'、unread_jump…）
// 走同一條送出路徑、但用自己的 owner 與提示字。**帶 flag 就要帶 hint**（被擋下時
// 使用者看到的字；守護 tests/unit/wire_lease.test.js）。
export function beginInFlight(core, flag, hint) {
  const f = flag || 'searchInFlight';
  acquireWire(core, f, hint || (f === 'searchInFlight' ? SEARCH_HINT : ''), SEARCH_INFLIGHT_MAX_MS);
}

export function endInFlight(core, flag) {
  releaseWire(core, flag || 'searchInFlight');
}

// 把旗標的解除接進每一步的終局 callback（保留呼叫端原本的 callback）。
function trackInFlight(core, steps, flag) {
  const end = function() {
    endInFlight(core, flag);
  };
  const wrap = function(fn) {
    return function(a, b) {
      end();
      if (fn) fn(a, b);
    };
  };
  steps.forEach(function(step, i) {
    step.onFail = wrap(step.onFail);
    // 呼叫端自己的 onFlushed 也要叫（跳到第一篇未讀靠它收起進度卡；直接蓋掉＝第一步被
    // flush 時卡片永久掛著）。
    const flushed = step.onFlushed;
    step.onFlushed = flushed
      ? function() {
          end();
          flushed();
        }
      : end;
    if (i === steps.length - 1) step.onDone = wrap(step.onDone);
  });
  return steps;
}

// 送出。三條路，選誰由「現在誰在畫列表」決定（App.activeListSession 的同一個真相源）：
//   - 文章列表好讀／看板列表平滑捲動接管中 ⇒ 交給該 session 的多步 passthrough
//     （cursor sync 腿、進原生鏡像、序列化都在裡面，與 `v` prompt 同一條路）。
//   - 原生 ⇒ 直接排進共用 CommandQueue，第二步只在第一步 onDone 才排。
// 回 false ＝ 沒送（沒有可送的內容或沒有佇列）。
//
// 閱讀紀錄（決策表 'article-search'；看板 `s` 走一般兩步時是 'board-search'）：送出前領
// 書籤（列表好讀接著會切原生、丟掉緩衝）。prompt 沒開出來＝'fail'，送出後第一個回應
// ＝'done'；回到哪裡、認不認得出來由決策表＋列表 session 的落點驗證決定。
export function submitSearch(core, kind, text, cb) {
  const c = cb || {};
  let bm = null;
  const end = function(outcome) {
    if (bm) recordFor(core).end(bm, outcome);
    bm = null;
  };
  const built = buildSearchSteps(kind, text, {
    // 中途放棄：^C 收掉 PTT 的輸入欄。只在輸入欄還開著時送（列表上的 ^C 是清掉標記）。
    // 這一刻佇列是空的 ⇒ enqueue 當場送出，之後列表 session 切原生的 flush 收不回它。
    closePrompt: function(facts) {
      if (!core.commandQueue || !isSearchPromptFrame(kind, facts || searchGateFacts(core) || {})) return;
      core.commandQueue.enqueue({
        keys: KEY_ABORT,
        kind: 'search-abort',
        fullRepaint: true,
        expect: function(snapshot, now) {
          return !isSearchPromptFrame(kind, now || {});
        }
      });
    },
    onDone: function(a, b) {
      end('done');
      if (c.onDone) c.onDone(a, b);
    },
    onFail: function(a, b) {
      end('fail');
      if (c.onFail) c.onFail(a, b);
    }
  });
  if (!built || !core) return false;
  if (disconnectedNow(core)) return false;
  if (promptPendingNow(core)) return false;
  // 別的序列在線上：submitSerializedSteps 也會擋，這裡先擋是為了不留下沒收尾的閱讀紀錄書籤。
  if (serializedOpHint(core)) return false;
  bm = recordFor(core).begin(kind === 'board' ? 'board-search' : 'article-search');
  // 列表好讀接管中：凍結交易、結果列表一落地就回好讀（最後一步從 prompt 送出，
  // 見 list_session._beginLandingTransaction）。認不出（找不到的 vmsg、進板畫面）
  // 照舊停在原生鏡像。
  if (submitSerializedSteps(core, built, { kind: 'search', resumeOnLanding: true })) return true;
  bm = null;
  return false;
}

// PTT 正等著一個 prompt（輸入欄、推文型別選單；term_buf.isPromptPending，本幀事實）。
// 浮在畫面上的入口（看板分頁、首頁卡片、工具列、指令面板）在使用者自己按出 prompt 之後
// 還按得到：這時送多步序列的第一個鍵，會被打進輸入欄（「跳至第幾項」「搜尋標題」）或被
// vans／getans 的一鍵 prompt 當成答案（[Y/n] 預設 Y 的 prompt 上 s 就是 Y）。認不出＝不送。
// submitSearch／submitSerializedSteps 回 false 時給使用者的提示（呼叫端共用）。
export function submitBlockedHint(core, fallback) {
  // 斷線時畫面還停在斷線前那一幀 ⇒ 排在從畫面推出來的原因之前。
  if (disconnectedNow(core)) return disconnectedHint();
  if (promptPendingNow(core)) return PROMPT_PENDING_HINT;
  return serializedOpHint(core) || fallback || '指令處理中，請稍候再試';
}
// submitSearch 的送出半段：多步序列（每步 {keys, kind, expect, onDone, onFail}）交給
// 「現在誰在畫列表」。opts.kind ＝ passthrough 的診斷名稱，opts.flag／opts.hint ＝線路使用權的
// owner 與提示字（預設 'searchInFlight'／搜尋中，見 beginInFlight），opts.resumeOnLanding ＝列表好讀時走凍結交易、落地即回好讀
// （list_session._beginLandingTransaction 寫了誰能用）。回 false ＝沒送（斷線／線路被別的交易
// 佔住／沒有佇列）。
export function submitSerializedSteps(core, built, opts) {
  if (!built || !built.length || !core) return false;
  // 斷線：鍵送不出去，排進佇列只會空等，重連後下一步還會打進登入畫面。
  if (disconnectedNow(core)) return false;
  // 第一步就會送鍵：prompt 開著時一個 byte 都不送（見 promptPendingNow）。
  if (promptPendingNow(core)) return false;
  // 別的序列在線上（AID 跳文、長推文、跳到第一篇未讀…）：一個 byte 都不送。序列是邊走邊長的、
  // CommandQueue 只排隊 ⇒ 插進它的步驟之間會讓它在別的畫面上繼續送鍵（點看板分頁換板後，未讀
  // 那條在新板送「<編號>⏎」開了一篇文）。呼叫端用 submitBlockedHint 告訴使用者在等誰。
  if (serializedOpHint(core)) return false;
  const o = opts || {};
  const flag = o.flag || 'searchInFlight';
  const hint = o.hint;
  const steps = trackInFlight(core, built, flag);
  const owner = typeof core.activeListSession === 'function' ? core.activeListSession() : null;
  if (owner && typeof owner._beginPassthroughBytes === 'function') {
    // 序列化交易進行中（開文／凍結中的指令）：線路歸它，同 list_session.onFunctionKey
    // 的守門。呼叫端負責提示，不可無聲吞掉。
    if (owner.state === 'opening' || (owner.state === 'functionMode' && owner._renderMode === 'frozen'))
      return false;
    beginInFlight(core, flag, hint);
    owner._beginPassthroughBytes(steps, {
      kind: o.kind || 'search',
      hint: null,
      resumeOnLanding: !!o.resumeOnLanding
    });
    return true;
  }
  const queue = core.commandQueue;
  if (!queue) return false;
  beginInFlight(core, flag, hint);
  // 原生鏡像：文章好讀不會在列表上，這裡不必切 functionMode。
  const enqueue = function(i) {
    const step = steps[i];
    queue.enqueue({
      keys: step.keys,
      kind: step.kind,
      // 預設只有第一步補 \f；步驟自己指定時照它（unread_jump 每一步都要）。
      fullRepaint: 'fullRepaint' in step ? step.fullRepaint : i === 0,
      // 步驟自帶的預算（沒給＝佇列預設）。
      timeoutMs: step.timeoutMs,
      probeTimeoutMs: step.probeTimeoutMs,
      hardTimeoutMs: step.hardTimeoutMs,
      expect:
        step.expect ||
        function() {
          return true;
        },
      onDone: function(result) {
        if (step.onDone) step.onDone(result);
        if (i + 1 < steps.length) enqueue(i + 1);
      },
      onFail: step.onFail,
      onFlushed: step.onFlushed
    });
  };
  enqueue(0);
  return true;
}
