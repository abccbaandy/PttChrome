// Deep link 的排程器：把「外面送進來的一個 { board, aid }」接到既有的 AID 跳轉
// 機器上，並處理「連結先到、人還沒登入」這個必然情況。
//
// URL 怎麼解析在 deep_link.js（純函式）；怎麼跳在 aid_navigation.js。這裡只管
// 兩件事：**什麼時候可以跳**，以及**該用哪個入口跳**。
//
// 待跳目標刻意只放在記憶體（不落 localStorage）：重整頁面就該忘掉它。一個
// 幾分鐘前貼的連結在使用者早就跑去別的地方以後才突然把畫面搶走，比讓他再點一
// 次連結糟糕得多。
//
// 「已登入」的判準是**畫面出現過主功能表**——全專案唯一可靠的登入訊號
// （auto_login.js 也是這樣認的）。掛在 termBuf 的 'screenSettled' 上而不是接進
// AutoLogin，是因為手動登入根本不經過 AutoLogin。

import { isMainMenuRow } from './aid_navigation';
import { buildDeepLink, stripDeepLink } from './deep_link';
import { parseStatusRow } from './string_util';
import { HINT_ERROR } from './status_hint';
import { recordFor } from './reading_record';
import { serializedOpHint, promptPendingNow, PROMPT_PENDING_HINT } from './serialized_op_gate';
import { PAGE_STATE } from './screen_model';
import { articleUrl } from './article_tools';
import { beginInFlight, endInFlight } from './article_search';
import { formatArticleCode } from './article_link_target';

// 按 Q 問本篇代碼那條路（Q → 關框 → ⏎ 重開）的線路使用權（wire_lease）：owner 與被擋下時的提示字。
export const POST_LINK_FLAG = 'postLinkInFlight';
export const POST_LINK_HINT = '讀取本篇連結中，請稍候…';

// 複製成功的提示：三種格式各說各的，使用者才知道剪貼簿裡是哪一種。
export const NOT_RETURNED_HINT = '沒能回到原文，請從列表重新打開這篇';
const COPIED_HINT = {
  deep: '已複製本篇連結',
  ptt: '已複製 PTT 網址',
  aid: '已複製文章代碼'
};

export function DeepLinkController(core, view, termBuf) {
  this._core = core;
  this._view = view;
  this._termBuf = termBuf;
  // { board, aid } | null — 等登入的目標，只在記憶體。
  this._pending = null;
  // 這次連線看過主功能表了嗎（＝登入完成）。斷線時由 reset() 清掉。
  this._loggedIn = false;
  if (termBuf && termBuf.addEventListener) {
    termBuf.addEventListener('change', this._onFrame.bind(this), { owner: 'deepLinkController' });
    termBuf.addEventListener('screenSettled', this._onSettled.bind(this), { owner: 'deepLinkController' });
  }
}

DeepLinkController.prototype = {
  // 外部入口（啟動時的 URL、hashchange、PWA launchQueue、其他分頁的交接）。
  // 回傳 'navigating'（已經開跳）、'pending'（收下了，等登入／等別的操作做完）或
  // 'already'（正在跳往同一篇，不再送）。
  //
  // opts.source === 'handoff'：**別的分頁**把連結交給我們（deep_link_entry 的
  // serveHandoff）。那代表使用者的眼睛在另一個分頁上，這個分頁得主動出聲；其餘
  // 來源（開站網址、hashchange、launchQueue）都是使用者本人在這個分頁的動作，
  // 通知他自己剛做的事只是噪音。
  //
  // 通知發在跳轉**之前**：接手的分頁若還沒登入，_hold() 會把目標收著等登入，落地
  // 可能永遠不會發生 —— 但使用者仍然得先知道有東西在等他。順序上 _hold 的
  // 「登入後將跳至…」橫幅會蓋在後面，讀起來剛好是「收到了 → 登入後會跳」。
  //
  // opts.quietLanding：落地不閃「已跳至 #AID」（最近讀過／稍後再讀開回去，見
  // aid_navigation._landHint）。只作用在當場開跳；等登入的那條照舊閃（那時使用者剛看完
  // 「登入後將跳至…」，落地確認不是噪音）。
  request: function(target, opts) {
    if (!target || !target.board || !target.aid) return null;
    if (opts && opts.source === 'handoff' && this._view &&
        this._view.notifyDeepLinkHandoff)
      this._view.notifyDeepLinkHandoff(target);
    // 連點兩下：第一下已經在跳這一篇。照「正在忙」收著的話，落地後會對同一篇再跳一次。
    const nav = this._core.aidNavigation;
    if (nav && nav.isJumpingTo && nav.isJumpingTo(target.board, target.aid)) {
      this._pending = null;
      return 'already';
    }
    if (this._canNavigate()) {
      this._pending = null;
      return this._dispatch(target, opts) ? 'navigating' : this._hold(target);
    }
    return this._hold(target);
  },

  // 斷線：pttbbs 的 session（含每個板的游標）沒了，待跳目標也該一起丟——重連
  // 後要重新登入，那時的畫面狀態跟現在毫無關係。
  reset: function() {
    this._pending = null;
    this._loggedIn = false;
    // 問到一半斷線：這條序列不會再走完，不等逾時。
    endInFlight(this._core, POST_LINK_FLAG);
  },

  hasPending: function() {
    return !!this._pending;
  },

  _hold: function(target) {
    this._pending = target;
    // 已登入才收著＝前一個操作還在線上（見 _canNavigate），「登入後」對使用者是錯的話。
    const when = this._loggedIn ? '目前操作完成後將跳至 #' : '登入後將跳至 #';
    this._hint(when + target.aid + ' (' + target.board + ')…', 6000);
    return 'pending';
  },

  // 分享端：問出「目前這篇」的 AID，組成 deep link 丟進剪貼簿。
  //
  // 走 aidNavigation.resolvePostAid：文章本文的「※ 文章網址:」那行看得到時免費換算
  // （畫面完全不動、即時完成），看不到才退回按 Q。畫面上的 #AID 一律是內文引用的
  // 別篇，不是本篇，所以不能拿來用。
  //
  // 差別在收尾：按 Q 那條路會被 FULLUPDATE 抛回文章列表，這裡沒有下一個指令，得自己
  // 走 reopenAfterPostInfo 回原處；免費路徑則什麼都不必做。
  //
  // format（P93「複製本篇連結」一列三顆）：'deep'（預設，我們的分享連結）｜'ptt'（ptt.cc
  // 網頁版網址）｜'aid'（`#AID (板名)`，同右鍵「複製文章代碼」的格式）。三種同一條 AID
  // 解析，只差交件時組哪一種字。
  copyCurrentPostLink: function(format) {
    return this._resolveCurrentPost(format && format !== 'deep' ? { format: format } : null);
  },

  // 手機底部導覽的「分享」：同一條 AID 解析，交件改走系統分享面板
  // （navigator.share；Web Share API 是瀏覽器／OS 的原生 UI，接上去而不是自己畫）。
  // title：分享標題（App Bar 的文章標題）。沒有 share API／被拒（非取消）退回複製。
  // **必須在 click handler 裡同步呼叫**：免費路徑當場 share，user activation 還在；
  // 按 Q 那條路是非同步的，activation 多半已過期 ⇒ share 被拒 ⇒ 退回複製／顯示連結。
  shareCurrentPostLink: function(title) {
    return this._resolveCurrentPost({ share: true, title: title || '' });
  },

  // P92：文章代碼已經在畫面上（列表按 Q 的資訊框）⇒ 不必解析「本篇」，直接交件。
  // info＝{ aid, board }（prompt_choices.postInfoOnScreen 讀的）。format 同 copyCurrentPostLink；
  // format 'share' ＝系統分享面板（沒有／被拒退回複製分享連結）。一個 byte 都不送。
  // 同樣要在 click handler 裡同步呼叫（剪貼簿／分享都要 user activation）。
  deliverPostLink: function(info, format) {
    if (!info || !info.aid || !info.board) return false;
    this._deliverLink(info, format === 'share' ? { share: true } : format && format !== 'deep' ? { format: format } : null);
    return true;
  },

  _resolveCurrentPost: function(deliverOpts) {
    const nav = this._core.aidNavigation;
    if (!nav || this._core.connectState !== 1) return false;
    // 跳文途中畫面隨時會換成別篇，連免費路徑都不給；吞掉要說明。
    if (nav.active) {
      this._hint(serializedOpHint(this._core), 3000);
      return false;
    }
    const buf = this._termBuf;
    // Q 只在 pager 裡才是「文章資訊」。用 parseStatusRow 而不是
    // parsePagerFooterContext 判：長文的 footer 會被頁碼擠掉（part3 消失）
    // ⇒ context 變成 'unknown'，但那仍然是一篇正常的文章。
    const inPager = !!parseStatusRow(buf.getRowText(buf.rows - 1, 0, buf.cols));
    // 免費路徑（畫面上讀得到「※ 文章網址:」）什麼副作用都不該有：不進 functionMode、
    // 不記閱讀位置、不重開文章。所以先問一次，問到了就直接交件。
    const local = inPager && nav.findLocalPostAid && nav.findLocalPostAid();
    if (local) {
      this._deliverLink(local, deliverOpts);
      return true;
    }
    // 線路上有別的序列，或自己上一趟還沒走完（連點、連按兩種格式）：第二個 Q 會搶在上一趟的
    // 關框之前送出 ⇒ 框被它關掉，關框的空白落在列表上（翻頁）、接著的 ⏎ 開成別篇。
    // 排在「請在文章內」之前：自己那一趟的途中畫面就是資訊框／列表。
    const busy = serializedOpHint(this._core);
    if (busy) {
      this._hint(busy, 3000);
      return false;
    }
    if (!inPager) {
      this._hint('請在文章內使用「複製本篇連結」', 3000, HINT_ERROR);
      return false;
    }
    // pmore 的 `/` 搜尋、`:` 跳行是 getdata(b_lines - 1, …)：底列的狀態列還在，上面的判斷照樣過。
    // 這時按 Q ＝ Q 打進輸入欄，資訊框不會出現（還要等逾時）。免費路徑一個鍵都不送，上面照給。
    if (promptPendingNow({ buf: buf })) {
      this._hint(PROMPT_PENDING_HINT, 3000, HINT_ERROR);
      return false;
    }
    // 佇列上還有別的鍵：等它做完，Q 會按在哪個畫面上說不準；而且排隊中的命令被清掉時
    // 不會通知（command_queue.flushPending），使用權就沒人放。
    const queue = this._core.commandQueue;
    if (queue && queue.idle === false) {
      this._hint('指令處理中，請稍候再試', 3000);
      return false;
    }
    // 以下是按 Q 那條路。讀 AID 是有代價的：mbbsd/bbs.c:2375-2377 對 Q 的回應是
    // `view_postinfo(...); return FULLUPDATE;` —— 那個 FULLUPDATE 會離開 pager
    // 把畫面換成文章列表。所以「複製完回到原處」必須自己走完（reopenAfterPostInfo），
    // 順便把閱讀位置一起帶回去。
    //
    // 閱讀位置取自閱讀紀錄（決策表 'deep-link-copy'：一律回原列）。鏡像那一幀的
    // redraw 會把 scrollTop 歸零，紀錄在 _enterFunctionMode() 那一刻凍結，所以這裡
    // 先問後問都拿得到真正的位置。
    const bm = recordFor(this._core).begin('deep-link-copy', { view: this._view, buf: this._termBuf });
    const lineIndex =
      bm.article && bm.article.lineIndex != null ? bm.article.lineIndex : this._currentLineIndex();
    // 按 Q 會蓋出一個原生資訊框：對好讀模式來說跟「r 回應」「X 推文」是同一類
    // 事件，先進 functionMode 停掉它的累積／翻頁，畫面才不會在交易途中被動。
    const er = this._core.easyReading;
    if (er && er._enterFunctionMode) er._enterFunctionMode();
    const self = this;
    // 從 Q 到文章重新開好都佔著線路：使用者的鍵、另一次複製／分享、外部連結都要等。
    // 每一條收尾（問不到、被清掉、重開完成／失敗）都要放；漏了有逾時保底。
    const release = function() {
      endInFlight(self._core, POST_LINK_FLAG);
    };
    beginInFlight(this._core, POST_LINK_FLAG, POST_LINK_HINT);
    nav.queryPostAid({
      kind: 'deeplink-copy-info',
      onFlushed: function() {
        release();
        self._hint('複製連結失敗：畫面已變更', 3000, HINT_ERROR);
      },
      onDone: function(info) {
        // 回原處永遠要做，就算沒問到 AID —— 不然使用者被丟在列表上。
        const notReturned = function() {
          release();
          self._hintNotReturned();
        };
        nav.reopenAfterPostInfo(lineIndex, { onDone: release, onFail: notReturned, onFlushed: notReturned });
        self._deliverLink(info, deliverOpts);
      },
      onFail: function() {
        release();
        self._hint('複製連結失敗：讀不到文章代碼', 3000, HINT_ERROR);
      }
    });
    return true;
  },

  // 重開原文沒走完：人停在資訊框或文章列表，而畫面上只有「已複製」。斷線有自己的畫面；
  // 其實已經在文章裡（回應晚到）也不說。
  _hintNotReturned: function() {
    const buf = this._termBuf;
    if (this._core.connectState !== 1) return;
    if (parseStatusRow(buf.getRowText(buf.rows - 1, 0, buf.cols))) return;
    this._hint(NOT_RETURNED_HINT, 5000, HINT_ERROR);
  },

  // 書籤量不到文章時（unit 的假畫面）的退路：行索引不是像素（文章會被重新讀一次）。
  _currentLineIndex: function() {
    const view = this._view;
    return view && view.currentLineIndex ? view.currentLineIndex() : null;
  },

  // board 可能是 null（站內信／精華區，pttbbs 在 currboard 空時印「不明」）：
  // 沒有看板的 AID 跳不回去（# 只搜 currboard），所以那種連結不該產生。
  // ptt／aid 兩種一樣要求有看板：ptt.cc 網址要板名，`#AID` 沒板名跳不回去（同上）。
  _deliverLink: function(info, opts) {
    const format = (opts && opts.format) || 'deep';
    const hasBoard = !!(info && info.board && info.aid);
    let link = null;
    if (format === 'ptt') link = hasBoard ? articleUrl(info.board, info.aid) : null;
    else if (format === 'aid') link = hasBoard ? formatArticleCode(info) : null;
    else link = info && buildDeepLink(this._locationHref(), info.board, info.aid);
    if (!link) {
      this._hint('這個畫面無法產生連結（沒有文章代碼或看板）', 4000, HINT_ERROR);
      return;
    }
    const self = this;
    const share = opts && opts.share ? this._share() : null;
    if (share) {
      let p;
      try {
        p = share(opts.title ? { title: opts.title, url: link } : { url: link });
      } catch (e) {
        p = Promise.reject(e);
      }
      // 使用者自己關掉分享面板（AbortError）＝完成，不再補複製。其他（activation
      // 過期的 NotAllowedError、不支援的資料）退回複製。
      Promise.resolve(p).then(null, function(err) {
        if (err && err.name === 'AbortError') return;
        self._deliverLink(info, null);
      });
      return;
    }
    const fallback = function() {
      // 剪貼簿被擋（非 secure context、或 user activation 已經過期）：至少把
      // 連結顯示出來，使用者還能自己選起來複製。
      self._hint((format === 'aid' ? '文章代碼：' : '連結：') + link, 12000, HINT_ERROR);
    };
    const okMsg = COPIED_HINT[format] || COPIED_HINT.deep;
    try {
      const clip = this._clipboard();
      if (!clip || !clip.writeText) return fallback();
      clip.writeText(link).then(function() {
        self._hint(okMsg, 2000);
      }, fallback);
    } catch (e) {
      fallback();
    }
  },

  // 網址列跟著「現在在讀哪一篇」走：貼給別人、加書籤、按 F5 都直接落在同一篇。
  //
  // 資料來源只有免費的那條（aidNavigation.findLocalPostAid，讀畫面上的
  // 「※ 文章網址:」那行）。**絕不為了填網址列去按 Q**：那會被 FULLUPDATE 抛回
  // 文章列表再重開，為了網址列讓畫面閃一下完全不划算。所以長文從第一頁開始讀時
  // 網址列會先停在站台根網址，滾到內文末尾那行進畫面後才補上——這是刻意的。
  //
  // 一律 replaceState：不留瀏覽歷史（否則「上一頁」會在文章之間亂跳，而且離開
  // 本站要按很多次），而且 replaceState 不觸發 hashchange ⇒ 不會被
  // deep_link_entry 的 hashchange 監聽者當成「有人貼了新連結」而自我重跳。
  _syncAddressBar: function() {
    const buf = this._termBuf;
    const href = this._locationHref();
    let next;
    // pageState 3 = READING。
    if (buf && buf.pageState === PAGE_STATE.READING) {
      const nav = this._core.aidNavigation;
      const info = nav && nav.findLocalPostAid ? nav.findLocalPostAid() : null;
      // 還算不出本篇是哪一篇 ⇒ 什麼都不做，維持現況（不要清掉，使用者可能正是
      // 從一條 deep link 進來的，清掉反而更差）。
      if (!info) return;
      next = buildDeepLink(href, info.board, info.aid);
      if (!next) return;
    } else {
      // 回到列表／選單：網址列不該還停在剛剛那篇。
      next = stripDeepLink(href);
    }
    if (next === href) return;
    this._replaceState(next);
  },

  // 抽成方法讓 unit test 不必碰真的 window/history。
  // **state 必須原封不動帶過去**：我們改的是「當前 entry」，而使用者站著的那一
  // 層通常是 history_back_guard 的 sentinel（它把身分記在 history.state 裡）。
  // 傳 null 會把 sentinel 洗成一般 entry ⇒ guard 認不出「落回自己那一層」，
  // 使用者按「下一頁」回到它時會被當成一次往外退而多送一個左方向鍵。
  _replaceState: function(href) {
    try {
      if (window.history && window.history.replaceState)
        window.history.replaceState(window.history.state, '', href);
    } catch (e) {
      // file:// 下 replaceState 會 throw。網址列漂亮與否不值得中斷 settle 流程。
    }
  },

  // 抽成方法讓 unit test 不必碰真的 window/navigator。
  _locationHref: function() {
    return window.location.href;
  },

  _clipboard: function() {
    return typeof navigator === 'undefined' ? null : navigator.clipboard;
  },

  // 系統分享（Web Share API）；沒有就 null。
  _share: function() {
    if (typeof navigator === 'undefined' || typeof navigator.share !== 'function') return null;
    return navigator.share.bind(navigator);
  },

  _hint: function(msg, ms, level) {
    if (this._view && this._view.flashListHint) this._view.flashListHint(msg, ms, level);
  },

  _canNavigate: function() {
    if (this._core.connectState !== 1) return false;
    if (!this._loggedIn) return false;
    const nav = this._core.aidNavigation;
    if (!nav || nav.active) return false;
    // 別的程式化鍵序列在線上（長推文逐則送出、登出、找未讀、設為已讀…）：交接／hashchange／
    // launchQueue 跟這個分頁在做什麼無關、隨時會到，AID 跳文一出發就 flush 掉對方 in-flight
    // 那一步再插進自己的鍵（長推文送到一半斷掉、登出確認框被打掉）。使用者自己的鍵早被
    // 同一道擋著；這裡收著，等它做完的下一次 settle 再跳。
    if (serializedOpHint(this._core)) return false;
    // 使用者自己按出來的 prompt（文章裡的「:」「/」、X 型別選單，列表的「跳至第幾項」）開著：
    // 出發的第一個鍵會被打進輸入欄或當成答案。同樣收著，使用者送出／取消之後的 settle 再跳。
    return !promptPendingNow({ buf: this._termBuf });
  },

  _dispatch: function(target, opts) {
    const nav = this._core.aidNavigation;
    // 只在要求時才帶（其餘呼叫維持原本的參數形狀）。
    const quiet = opts && opts.quietLanding ? { quietLanding: true } : null;
    // AutoLogin 用 500ms 輪詢自走，且它的「歡迎畫面 → 送空白鍵」分支只認畫面
    // 上有沒有「請按任意鍵」——而進板畫面正好長那樣。跳轉一旦開始，它每一次
    // 誤送都會打亂 CommandQueue 正在等的那一幀。它自己也是看到主功能表才收
    // 手，但我們可能比它的下一次輪詢更早離開主功能表，所以這裡明講。
    if (this._core.autoLogin && this._core.autoLogin.stop) this._core.autoLogin.stop();
    // 人正在看某篇文章（既有分頁收到連結）→ 走一般的 start()：它會按 Q 問出
    // 本篇 AID 當錨點，跳完就有「← 返回原文」可按。原生 pmore（好讀關著）也算：
    // 狀態列證明是 pager、看得出看板。其餘（列表、主功能表…）用 startExternal：
    // 出發點取自閱讀紀錄（文章列表 ⇒ 返回回到那份列表，見 externalOriginAnchor）。
    if (this._termBuf.startedEasyReading) {
      nav.start(target.aid, target.board, quiet);
      return nav.active;
    }
    if (this._inNativePager()) {
      nav.start(target.aid, target.board, Object.assign({ inPager: true }, quiet));
      return nav.active;
    }
    return nav.startExternal(target.aid, target.board, null, quiet);
  },

  _inNativePager: function() {
    const buf = this._termBuf;
    if (!buf || buf.pageState !== PAGE_STATE.READING || !buf.getRowText) return false;
    if (!this._view || !this._view._articleBoard) return false;
    return !!parseStatusRow(buf.getRowText(buf.rows - 1, 0, buf.cols));
  },

  _atMainMenu: function() {
    const buf = this._termBuf;
    if (!buf || !buf.getRowText) return false;
    return isMainMenuRow(buf.getRowText(0, 0, buf.cols));
  },

  // 登入完成前就進了信件列表＝超額信箱（mbbsd.c#user_login → check_mailbox_quota：不進主
  // 功能表、直接 m_read()，遠超上限時離開又被送回來；登入前沒有別條路會進信件列表）。
  // 使用者得先整理完、自己回主功能表——可能是好幾分鐘後，那時才突然跳走就是「幾分鐘前貼的
  // 連結搶走畫面」（見 docs/deep-link.md 不變量）。所以丟掉，並說清楚要他整理完再點一次。
  _dropIfMailboxDetour: function() {
    if (this._loggedIn || !this._pending) return;
    const buf = this._termBuf;
    if (!buf || typeof buf.isMailListScreen !== 'function' || !buf.isMailListScreen()) return;
    const target = this._pending;
    this._pending = null;
    this._hint('信箱超過上限，PTT 要求先整理信件：已取消跳至 #' + target.aid +
      ' (' + target.board + ')，整理完請再開一次連結', 8000);
  },

  // 主功能表一畫出來就算登入過，不等靜止（理由同 reconnect_resume.js#_onFrame）；要不要跳仍等靜止。
  _onFrame: function() {
    if (this._loggedIn || this._core.autoLogin?.screenIsStale?.()) return;
    if (this._atMainMenu()) this._loggedIn = true;
  },

  _onSettled: function() {
    // 重連後還沒清過的畫面是上一條連線的：主功能表的殘影不算登入，跳文會打進代號欄。
    if (this._core.autoLogin?.screenIsStale?.()) return;
    if (this._atMainMenu()) this._loggedIn = true;
    this._dropIfMailboxDetour();
    this._syncAddressBar();
    if (!this._pending || !this._canNavigate()) return;
    const target = this._pending;
    this._pending = null;
    // 開不成（跳轉正在進行中之類）就放回去，下一次 settle 再試。
    if (!this._dispatch(target)) this._pending = target;
  }
};

export default DeepLinkController;
