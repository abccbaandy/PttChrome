// 閱讀紀錄（reading record）：「使用者眼睛看到的位置」的唯一擁有者。
// 設計、決策表與盤點見 docs/reading-record.md —— 改這支之前先讀它。
//
// 為什麼需要它：好讀模式（文章好讀／列表好讀／看板列表平滑捲動）下，使用者看到的
// 畫面常常不是 PTT 的真實畫面。任何會暫時改掉畫面的功能（長推文、重新整理、AID
// 跳轉、設已讀、`s` 看板搜尋…）結束後都要把人送回原處 —— 以前每個功能各自採樣、
// 各自保存、各自還原，同一條「採樣要在切原生之前」的規則寫了四遍，列表側更是只有
// 一個功能做對。這裡把三件事收成一處：
//
//   1. 模型：三種畫面各一型紀錄（文章／文章列表／看板列表），**只存身分與列錨**，
//      外加首頁儀表板的捲動位置（面板頂端那張卡片），
//      不存像素（文章重讀後預覽高度會變；列表補頁、刪頁之後像素對不上）。
//   2. 凍結：畫面擁有者切進原生鏡像那一刻交一份快照進來（鏡像期間畫面不可捲，
//      量到的值沒有意義）。鏡像期間任何人問「現在在哪」都拿到那份快照 ⇒ 呼叫端
//      不必再管採樣順序。快照只在擁有者回報「仍在鏡像中」時有效，離開就自動作廢。
//   3. 交易：功能開始時 begin(feature) 領一張書籤，結束時 end(bookmark, outcome)
//      交回；要不要還原、還原到哪由下面的決策表決定，不由功能端自己判斷。
//      實際捲動仍交給各畫面擁有者既有的還原器（easy_reading 的一次性還原、
//      list_session／board_list_session 的待還原錨），它們負責「認不出就不還原」。
//
// 這支不碰 DOM、不送鍵；量測一律借用畫面擁有者（term_view.currentLineIndex 量節點，
// 手機換行版面也正確；列表的 readingPosition 用編號＋列內比例）。

import { parseStatusRow } from './string_util';
import { PAGE_STATE } from './screen_model';

// ---------------------------------------------------------------------------
// 決策表（純資料，tests/unit/reading_record.test.js 逐格守護）
// ---------------------------------------------------------------------------
//
// 每格：{ article, list, boardList, home }
//   article   'origin' 回到書籤的列（列索引＋比例） | 'bottom' 文末 |
//             'auto'   書籤記著「在文末」就文末，否則原列 | 'none' 不動
//   list      'origin' 回到書籤的列表視野 | 'none'
//   boardList 'origin' | 'none'
//   home      'origin' 回到首頁儀表板的捲動位置（面板下一次畫出來時） | 'none'
// 不在表上的功能／結果 ＝ 全部 'none'（未知就不動，寧可停在 PTT 給的位置）。
const NONE = { article: 'none', list: 'none', boardList: 'none', home: 'none' };

// 好讀文末那張「下一篇」標題卡（next_article.js）佔掉的捲動高度（含上下 margin）；沒顯示
// ⇒ 0。「捲到文末了沒」要扣掉它：讀者停在最後一則推文、卡片還在視窗下面，也算在文末。
// 卡片的上 margin 可以是負的（往上蓋住文末的空白列）：整張縮進空白裡就不佔捲動高度 ⇒ 0。
// 卡片下面的同主題那一列（view.nextThreadRow）也算進去。
export function trailingPx(view) {
  const el = view && view.nextArticleCard;
  if (!el || el.hidden || typeof window === 'undefined' || !window.getComputedStyle) return 0;
  const outer = (n) => {
    const cs = window.getComputedStyle(n);
    return n.offsetHeight + (parseFloat(cs.marginTop) || 0) + (parseFloat(cs.marginBottom) || 0);
  };
  const row = view.nextThreadRow;
  return Math.max(0, outer(el) + (row && !row.hidden ? outer(row) : 0));
}

function cell(article, list, boardList, home) {
  return {
    article: article || 'none',
    list: list || 'none',
    boardList: boardList || 'none',
    home: home || 'none'
  };
}

export const RESTORE_TABLE = {
  // 長推文：三種都要**真的回到文章**才算數：送完落在文末看自己剛推的；探路／被擋／使用者取消回到推之前的
  // 位置。失敗、或收尾的 ⏎ 沒回到文章＝停在 PTT 給的畫面（多半是列表），不還原（掛著的還原會套到別篇）。
  'long-push': {
    done: cell('bottom'),
    cancel: cell('origin'),
    fail: NONE
  },
  // 修改自己發過的文章（post_edit.js）：讀原文、存回去都會離開文章再重開；真的回到文章 ⇒ 原列。
  'post-edit': {
    done: cell('origin'),
    cancel: cell('origin'),
    fail: NONE
  },
  // 看名片（user_card.js）。文章：退回同一篇 ⇒ 原列；停在別的畫面 ⇒ 不動。列表：順利退回時
  // 畫面一直凍著、沒什麼要還原（list_session.endOverlayTrip）；停在別的畫面 ⇒ 之後回到同一份
  // 列表再還原。
  'user-card': {
    done: cell('origin'),
    cancel: NONE,
    fail: cell(null, 'origin')
  },
  // AID 跳文：目的地就是結果（不還原）；返回的列由返回堆疊的錨帶（end 的 opts）。
  'aid-jump': { done: NONE, cancel: NONE, fail: NONE },
  'aid-back': { done: cell('origin'), cancel: NONE, fail: NONE },
  // 無看板 AID 指定看板（aid_navigation.preparePicked）：送出＝跳文（不還原）；在 `s`
  // 補全彈窗取消 ＝ 原生取消落在文章列表 ⇒ 重開原文回原列（reopenPicked 落地時才下）。
  'aid-board-pick': { done: NONE, cancel: cell('origin'), fail: NONE },
  // 文章重新整理：原本在文末就黏回文末（新推文在那裡），否則同一列。
  'article-refresh': { done: cell('auto'), cancel: NONE, fail: NONE },
  // 複製本篇連結（Q 路徑會被踢回列表再重開）：一律回原列。
  'deep-link-copy': {
    done: cell('origin'),
    cancel: cell('origin'),
    fail: cell('origin')
  },
  // 外部帶進來的連結：目的地就是結果；出發點進返回堆疊，返回時走 'aid-back'。從首頁儀表板
  // 點一篇文章也走這條：不論結果，回到首頁時面板捲回點的那裡。
  'deep-link-jump': {
    done: cell(null, null, null, 'origin'),
    cancel: cell(null, null, null, 'origin'),
    fail: cell(null, null, null, 'origin')
  },
  // 列表重新整理（F5／工具列／下拉）：游標原地（getkeep），視野也回原處。
  'list-refresh': {
    done: cell(null, 'origin'),
    cancel: cell(null, 'origin'),
    fail: cell(null, 'origin')
  },
  'board-list-refresh': {
    done: cell(null, null, 'origin'),
    cancel: cell(null, null, 'origin'),
    fail: cell(null, null, 'origin')
  },
  // 設已讀類：編號空間不變，只有已讀標記變了 ⇒ 回原處。看板列表的「<板> 設為已讀」
  // 不在表上：接管時是原地交易（_resumeInPlace，視野本來就不動），沒接管就是原生。
  'mark-read-before': {
    done: cell(null, 'origin'),
    cancel: cell(null, 'origin'),
    fail: cell(null, 'origin')
  },
  // 列表按推文改出推文列（P90，long_push_session.startFromList）：推完 PTT 整頁重畫回同一份
  // 列表、游標不動 ⇒ 一律回原處。
  'list-push': {
    done: cell(null, 'origin'),
    cancel: cell(null, 'origin'),
    fail: cell(null, 'origin')
  },
  // 列表的稍後再讀（Q 問 AID 再關框）：列表沒變，一律回原處。
  'read-later-list': {
    done: cell(null, 'origin'),
    cancel: cell(null, 'origin'),
    fail: cell(null, 'origin')
  },
  'mark-all-read': {
    done: cell(null, 'origin'),
    cancel: cell(null, 'origin'),
    fail: cell(null, 'origin')
  },
  // `s` 看板搜尋：送出＝換板（不還原）；取消／開不出來＝回原處。從首頁儀表板點看板
  // 也走這條（home_dashboard.openBoard）：不論結果，回到首頁時面板捲回點的那裡。
  'board-search': {
    done: cell(null, null, null, 'origin'),
    cancel: cell(null, 'origin', 'origin', 'origin'),
    fail: cell(null, 'origin', 'origin', 'origin')
  },
  // 文章搜尋（article_search.submitSearch）：送出後有結果＝落在搜尋結果（MODE_SELECT，
  // 另一個編號空間）⇒ 列表的編號空間比對不符，待還原錨自動丟棄；找不到
  // （read.c#select_read 的 vmsg「找不到符合條件的文章。」＋READ_REDRAW）或 prompt
  // 沒開出來（失敗，關鍵字沒送）＝回到同一份列表 ⇒ 原處。取消本來就零送出。
  'article-search': {
    done: cell(null, 'origin'),
    cancel: NONE,
    fail: cell(null, 'origin')
  },
  // 說明選單（help_menu.js）：從列表按 h 會切原生、丟掉緩衝；離開（q／原生畫面裡自己
  // 離開）回到同一份列表 ⇒ 原處。執行某一項＝那個指令的結果就是目的地（不還原）。
  // 文章裡按 h 不在這裡還原：那是 easy_reading 自己的 functionMode 來回
  // （_savedScrollTop，同推文、回應）。
  'help-menu': {
    done: NONE,
    cancel: cell(null, 'origin', 'origin'),
    fail: cell(null, 'origin', 'origin')
  },
  // 跳到第一篇未讀：目的就是移動；找不到時停在翻到的那頁（使用者拍板）。找的過程中取消（P83）
  // ＝跳號回原本那篇（unread_jump 自己送）＋列表視野回原處。
  'unread-jump': { done: NONE, cancel: cell(null, 'origin'), fail: NONE },
  // 封存文章往前一年找（archive_search.js）：目的地是另一年的列表，每一年各自一份編號 ⇒ 不還原。
  'archive-search': { done: NONE, cancel: NONE, fail: NONE },
  // 列表快速捲動把手（list_fast_scroll.js）放開＝跳號：目的就是移動；跳號逾時退原生，
  // 停在 PTT 給的那頁（同鍵盤數字跳號）；取消＝一個 byte 都沒送。
  'list-fast-scroll': { done: NONE, cancel: NONE, fail: NONE },
  // 首頁儀表板（home_dashboard.js）：抓我的最愛＝Ctrl+Z f → 讀頁 → q 回主功能表，清單
  // 換新之後面板仍停在同一張卡片；失敗停在 PTT 給的畫面，回到首頁時一樣捲回原處。
  // 開信箱＝目的地，從信箱回到首頁時捲回原處。
  'home-favorites': {
    done: cell(null, null, null, 'origin'),
    cancel: cell(null, null, null, 'origin'),
    fail: cell(null, null, null, 'origin')
  },
  // 整理我的最愛的順序（fav_order.js）：進清單讀、搬，做完 q 回主功能表。
  'fav-order': {
    done: cell(null, null, null, 'origin'),
    cancel: cell(null, null, null, 'origin'),
    fail: cell(null, null, null, 'origin')
  },
  'home-mail': {
    done: cell(null, null, null, 'origin'),
    cancel: cell(null, null, null, 'origin'),
    fail: cell(null, null, null, 'origin')
  },
  // 寬螢幕雙欄閱讀（split_reader.js）：點左欄一篇＝split_reader.openListedArticle 換文，目的地就是
  // 結果；失敗停在 PTT 給的畫面（原文已經離開，沒有入口回原列）；取消＝一個 byte 都沒送。
  // 「寫文章」頁發文：發完停在那個看板的列表，失敗停在 PTT 給的畫面。
  'compose-post': { done: NONE, cancel: NONE, fail: NONE },
  // 寫一封新的信：寄信要離開現在的地方去信箱。寄完、或 PTT 說不能寄 ⇒ 用 AID 跳文同一套機器回到
  // 出發的文章／列表（aid_navigation.startResume），落地同 'reconnect-resume'；停在寄到一半的畫面 ⇒ 不回去。
  'compose-mail': {
    done: cell('auto', 'origin'),
    cancel: NONE,
    fail: cell(null, 'origin')
  },
  'split-open': { done: NONE, cancel: NONE, fail: NONE },
  // 讀完接著讀下一篇（next_article.js）：點文末的標題卡＝同一條路換文，理由同上。
  'next-article': { done: NONE, cancel: NONE, fail: NONE },
  // 斷線重連後回到原處（reconnect_resume.js）：落在文章 ⇒ 斷線前在文末就黏回文末，
  // 否則原列；落在列表 ⇒ 原處。找不到原文（被刪）停在該板列表 ⇒ 列表回原處。
  // 取消（使用者登入後先動了、deep link 搶先）＝不動。
  'reconnect-resume': {
    done: cell('auto', 'origin'),
    cancel: NONE,
    fail: cell(null, 'origin')
  }
};

export const OUTCOMES = ['done', 'cancel', 'fail'];

export function restorePlan(feature, outcome) {
  const row = RESTORE_TABLE[feature];
  if (!row) return NONE;
  return row[outcome] || NONE;
}

// 文章 'auto' 的展開：書籤記著在文末 ⇒ 'bottom'，否則 'origin'。
export function resolveArticleMode(mode, article) {
  if (mode !== 'auto') return mode;
  return article && article.atBottom ? 'bottom' : 'origin';
}

// ---------------------------------------------------------------------------
// 列表紀錄的比對（純函式）
// ---------------------------------------------------------------------------
//
// 列表紀錄：{ kind:'list', board, mode, topNum, topPinnedKey, scrollFrac, cursorNum }
//   board     看板身分鍵（screen_titles.parseBoardKey；有《板名》就是板名）
//   mode      'plain' 完整列表 | 'select' 搜尋結果／文摘（獨立編號空間）| null 不明
//   cursorNum 書籤當下的選取（列表好讀的選取＝我們同步給 server 的游標）
//
// 還原的前提是「落地的是同一份清單」：同板、同編號空間，而且游標停在書籤記的那一篇
// （原生交易沒有移動游標的證據）。matchBoardOnly：返回堆疊的看板錨（`s<板>` 回列表）
// server 游標是 getkeep 的 crs_ln，不一定等於列表好讀的本地選取 ⇒ 只比板與編號空間。
export function listRecordMatches(record, landing) {
  if (!record || !landing) return false;
  if (record.board == null || landing.board == null) return false;
  if (record.board !== landing.board) return false;
  if (record.mode && landing.mode && record.mode !== landing.mode) return false;
  if (record.matchBoardOnly) return true;
  return landing.cursorNum != null && landing.cursorNum === record.cursorNum;
}

// 看板列表紀錄：{ kind:'boardList', variant, topNum, scrollFrac, cursorNum }
export function boardListRecordMatches(record, landing) {
  if (!record || !landing) return false;
  if (record.variant == null || record.variant !== landing.variant) return false;
  return landing.cursorNum != null && landing.cursorNum === record.cursorNum;
}

function copy(o) {
  return o ? Object.assign({}, o) : null;
}

// ---------------------------------------------------------------------------
// ReadingRecord
// ---------------------------------------------------------------------------

export function ReadingRecord(core) {
  this._core = core;
  // 各畫面擁有者切進原生鏡像時交進來的快照：{ article, list, boardList }。
  this._frozen = { article: null, list: null, boardList: null };
  // 「身後的列表」：使用者從文章列表進了文章，文章裡的操作（AID 跳轉、長推文、
  // 重新整理）會把列表 session 停進外部導覽、清掉看板身分 ⇒ 退回列表時會 rebuild。
  // 這份紀錄留到下一次列表 rebuild 才交給 list_session 驗證後還原（不符就丟）。
  this._behindList = null;
}

ReadingRecord.prototype = {
  _diag: function(name, info) {
    const rec = this._core && this._core.debugRecorder;
    if (rec && rec.log) rec.log('readingRecord.' + name, info);
  },

  // ---- 量測（借用畫面擁有者） ------------------------------------------------

  // 文章紀錄：{ kind:'article', board, lineIndex, atBottom, easy }。不在文章裡回 null。
  // ctx { view, buf }：發起交易的模組手上的 view／termBuf（unit 的假 core 沒掛這兩個）。
  _liveArticle: function(ctx) {
    const core = this._core || {};
    const c = ctx || {};
    const buf = c.buf || core.buf;
    const view = c.view || core.view;
    if (!buf || buf.pageState !== PAGE_STATE.READING || !view) return null;
    const er = core.easyReading;
    const easy = !!(er && er._enabled && !er._functionMode);
    let atBottom = false;
    if (easy) {
      // 好讀：已讀到文末（反向讀取補完）且捲到底 2 列內（與 aid_navigation.refresh 的
      // 舊判準相同）。
      const disp = view.mainDisplay;
      const slack = (view.chh || 0) * 2;
      atBottom =
        !!er.easyReadingReachedPageEnd &&
        !!disp &&
        disp.scrollHeight - trailingPx(view) - disp.scrollTop - disp.clientHeight <= slack;
    } else if (buf.getRowText) {
      // 原生 pmore：狀態列 100%。
      const status = parseStatusRow(buf.getRowText(buf.rows - 1, 0, buf.cols));
      atBottom = !!status && status.pagePercent === 100;
    }
    return {
      kind: 'article',
      board: view._articleBoard || null,
      lineIndex: view.currentLineIndex ? view.currentLineIndex() : null,
      atBottom: atBottom,
      easy: easy
    };
  },

  _liveList: function() {
    const ls = this._core && this._core.listSession;
    return ls && typeof ls.readingPosition === 'function' ? ls.readingPosition() : null;
  },

  _liveBoardList: function() {
    const bs = this._core && this._core.boardListSession;
    return bs && typeof bs.readingPosition === 'function' ? bs.readingPosition() : null;
  },

  // 首頁儀表板：面板畫著時才有（home_dashboard.readingPosition）。沒有鏡像可言（面板
  // 是蓋在主功能表上的一層，不切原生）⇒ 不凍結。
  _liveHome: function() {
    const hd = this._core && this._core.homeDashboard;
    return hd && typeof hd.readingPosition === 'function' ? hd.readingPosition() : null;
  },

  // 擁有者「仍在原生鏡像中」嗎？快照只在這段期間有效。
  _mirroring: function(surface) {
    const core = this._core || {};
    if (surface === 'article') {
      const er = core.easyReading;
      return !!(er && er._functionMode);
    }
    const owner = surface === 'list' ? core.listSession : core.boardListSession;
    return !!(owner && owner.state === 'functionMode');
  },

  _surface: function(surface, ctx) {
    const frozen = this._frozen[surface];
    if (frozen) {
      if (this._mirroring(surface)) return copy(frozen);
      this._frozen[surface] = null; // 擁有者已離開鏡像：快照作廢
    }
    if (surface === 'article') return this._liveArticle(ctx);
    if (surface === 'list') return this._liveList();
    return this._liveBoardList();
  },

  // ---- 對外 API ---------------------------------------------------------------

  // 使用者現在在哪（鏡像期間＝切進鏡像那一刻）。
  current: function(ctx) {
    return {
      article: this._surface('article', ctx),
      list: this._surface('list'),
      boardList: this._surface('boardList'),
      home: this._liveHome()
    };
  },

  // 畫面擁有者切進原生鏡像的那一刻呼叫（只在「真的切進去」時叫，同一趟鏡像不重叫）。
  // snapshot 省略＝由這裡現場量。
  freeze: function(surface, snapshot, ctx) {
    let snap = snapshot;
    if (snap === undefined) {
      if (surface === 'article') snap = this._liveArticle(ctx);
      else if (surface === 'list') snap = this._liveList();
      else snap = this._liveBoardList();
    }
    this._frozen[surface] = snap ? copy(snap) : null;
  },

  // 開始一筆會改變畫面的交易。回傳的書籤是當下紀錄的副本。
  // own：畫面擁有者自己發起的交易可以直接交出自己的量測與還原對象
  //   （{ list, listOwner } | { boardList, boardListOwner }），不必經過 core 上的掛載點；
  //   { view, buf } ＝量文章用的 term_view／termBuf。
  begin: function(feature, own) {
    const o = own || {};
    const cur = this.current({ view: o.view, buf: o.buf });
    const bm = {
      feature: feature,
      at: Date.now(),
      article: cur.article,
      list: o.list !== undefined ? copy(o.list) : cur.list,
      boardList: o.boardList !== undefined ? copy(o.boardList) : cur.boardList,
      home: cur.home,
      listOwner: o.listOwner || null,
      boardListOwner: o.boardListOwner || null
    };
    const view = o.view || (this._core && this._core.view);
    this._diag('begin', {
      feature: feature,
      lineIndex: bm.article ? bm.article.lineIndex : null,
      // 只給錄製檔對照（「記下的第 N 列」是不是使用者當時看的那句）；還原不讀它。
      // 鏡像期間（快照）畫面上是原生 24 列，這裡量到的不是書籤那一列 ⇒ 不記。
      topText:
        bm.article && !this._frozen.article && view && view.topRowSnippet ? view.topRowSnippet() : null,
      listTop: bm.list ? bm.list.topNum : null,
      boardListTop: bm.boardList ? bm.boardList.topNum : null
    });
    return bm;
  },

  // 交易結束。outcome ∈ 'done' | 'cancel' | 'fail'。
  // opts.article：覆寫要還原的文章紀錄（AID 返回用返回堆疊的錨）。
  // opts.only：只處理某一種畫面（'article' | 'list' | 'boardList'）——文章的還原
  //   要在「文章真的重開了」那一刻才下，列表的還原要在交易收尾時下，兩者在同一個
  //   功能裡可能是不同時間點。
  end: function(bm, outcome, opts) {
    if (!bm) return;
    const o = opts || {};
    const plan = restorePlan(bm.feature, outcome);
    this._diag('end', {
      feature: bm.feature,
      outcome: outcome,
      article: plan.article,
      list: plan.list,
      boardList: plan.boardList,
      home: plan.home
    });
    if (!o.only || o.only === 'article') {
      const art = o.article !== undefined ? o.article : bm.article;
      const mode = resolveArticleMode(plan.article, art);
      if (mode !== 'none') this.restoreArticle(art, mode);
    }
    if ((!o.only || o.only === 'list') && plan.list === 'origin' && bm.list)
      this.restoreList(bm.list, bm.listOwner);
    if ((!o.only || o.only === 'boardList') && plan.boardList === 'origin' && bm.boardList)
      this.restoreBoardList(bm.boardList, bm.boardListOwner);
    if ((!o.only || o.only === 'home') && plan.home === 'origin' && bm.home) this.restoreHome(bm.home);
  },

  // 文章還原。mode 'origin'｜'bottom'。
  //   'bottom'：好讀 ⇒ easy_reading 的「落在文末」；原生 pmore ⇒ 原生 End（mf_goBottom）。
  //   'origin'：交給 easy_reading 的一次性還原（量節點、等累積到位才套用；好讀還沒
  //             接手時請求先掛著）。書籤是在**原生** pmore 量的（easy === false）⇒
  //             列索引沒有意義、pmore 也沒有跳行入口 ⇒ 不還原。lineIndex 0／null
  //             ＝本來就在頂端。
  restoreArticle: function(article, mode) {
    const core = this._core;
    const er = core && core.easyReading;
    const easyNow = !!(er && (er._enabled || er._pendingEnableOnArticle));
    if (mode === 'bottom') {
      // 書籤明說是在原生 pmore 量的、而好讀此刻也沒接手 ⇒ 原生 End。其餘一律交給
      // 好讀的「落在文末」請求（好讀稍後接手時才生效；從沒接手就隨離開文章作廢）。
      if (!easyNow && article && article.easy === false) {
        if (!core || !core.sendMachineBytes) return false;
        core.sendMachineBytes('\x1b[4~');
        return true;
      }
      if (!er || !er.requestScrollToBottom) return false;
      er.requestScrollToBottom();
      return true;
    }
    if (!article || !article.lineIndex || article.easy === false) return false;
    if (!er || !er.requestScrollRestore) return false;
    er.requestScrollRestore(article.lineIndex);
    return true;
  },

  restoreList: function(record, owner) {
    const ls = owner || (this._core && this._core.listSession);
    if (!record || !ls || typeof ls.requestViewportRestore !== 'function') return false;
    ls.requestViewportRestore(record);
    return true;
  },

  restoreBoardList: function(record, owner) {
    const bs = owner || (this._core && this._core.boardListSession);
    if (!record || !bs || typeof bs.requestViewportRestore !== 'function') return false;
    bs.requestViewportRestore(record);
    return true;
  },

  restoreHome: function(record) {
    const hd = this._core && this._core.homeDashboard;
    if (!record || !hd || typeof hd.requestViewportRestore !== 'function') return false;
    hd.requestViewportRestore(record);
    return true;
  },

  // ---- 身後的列表 -------------------------------------------------------------

  noteBehindList: function(record) {
    this._behindList = record ? copy(record) : null;
    if (record) this._diag('behindList', { action: 'noted', topNum: record.topNum });
  },

  peekBehindList: function() {
    return copy(this._behindList);
  },

  // 列表 rebuild 時取走（一次性：不論驗證過不過，下一次 rebuild 都不再用它）。
  takeBehindList: function() {
    const r = this._behindList;
    this._behindList = null;
    return r;
  },

  // 外部導覽（AID 跳轉／長推文／重新整理）收尾：把列表 session 的外部 hold 放開，
  // 交回靜置探針（停在列表時才有作用；落在文章時 handoff 早就解除了）。
  releaseExternal: function() {
    const core = this._core || {};
    if (core.listSession && core.listSession.endExternalNavigation)
      core.listSession.endExternalNavigation();
    if (core.boardListSession && core.boardListSession.endExternalNavigation)
      core.boardListSession.endExternalNavigation();
  }
};

// 取得（必要時建立）core 上的閱讀紀錄。unit 的假 core 沒有掛它也能用 ——
// 功能端一律經過這裡，不直接讀 core.readingRecord。沒有 core（單獨建構的模組）時
// 給一個空的：量不到、也還原不了任何東西，呼叫端不必另外判 null。
export function recordFor(core) {
  if (!core) return new ReadingRecord({});
  if (!core.readingRecord) core.readingRecord = new ReadingRecord(core);
  return core.readingRecord;
}

export default ReadingRecord;
