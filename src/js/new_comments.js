// 新推文標記（pref markNewComments，預設開）：重開讀過的文章時，上次讀完之後才出現的推文
// 前面畫一條灰色細線「以下是新推文」，浮動工具面板多一顆「跳到新推文」。設計見
// docs/new-comments.md —— 改這支之前先讀它。
//
// 三條規則：
//   1. **一個 byte 都不送**：推文數取自好讀的累積頁（buf.pageLines），文章身分是看板＋AID
//      （aid_navigation.findLocalPostAid，只讀文末的網址列，不按 Q）。紀錄只存在這個瀏覽器
//      （localStorage，不上雲）。
//   2. **只在好讀讀到文末才記**：沒讀完的文章不算「看過」，下次照樣不標。
//   3. **推文的數法＝樓層的數法**（comment_parse.FloorCounter，BePTT 演算法）：過了
//      「※ 發信站／文章網址」那一列之後的第 k 則推文。兩邊用同一個計數器，記的與找的對得上。
//      新格式推文（`│` 內容列）目前不算 ⇒ 那種文章不標（認不出 ⇒ 不動）。
//
// 文章列表的「+N」（pref listNewPushCount，預設開）也住在這裡：讀完時順手記下這篇的
// 推噓分（推 +1、噓 -1、→ 0，＝pttbbs post.c 改 .DIR recommend 的規則）與作者＋主題，
// 列表上同一板、作者＋主題對得上唯一一筆紀錄、推文數欄是精確數字（1～99）時，顯示
// 「列表推文數 − 讀完時的分數」（> 0 才顯示）。一樣一個 byte 都不送。
//
// 點「+N」徽章＝開這篇並跳到新推文（armJumpOnOpen）：開文照列表原本那一下（同一條開文
// 交易），多的只是好讀載到「以下是新推文」那一列時把視口捲過去。一樣一個 byte 都不送。

import { STORAGE_KEYS } from './user_data_keys';
import { defaultStorage, readRaw, writeJson } from './user_data';
import { parseComment, FloorCounter, parseModernCommentHeader } from './comment_parse';
import { readEffectivePrefs } from './pref_storage';
import { parseListEntry } from './agent_parse';
import { listRowIdentity, subjectKey, subjectMatches } from './long_push_anchor';
import { aidToFn } from './aid_codec';
import { PAGE_STATE, screenOf } from './screen_model';

export const NEW_COMMENTS_KEY = STORAGE_KEYS.newComments;
// 最多記幾篇（超過丟最久沒讀的）。一篇一筆 [推文數, 時間]，一千篇約 40KB。
export const NEW_COMMENTS_LIMIT = 1000;

// ---------------------------------------------------------------------------
// 純邏輯（tests/unit/new_comments.test.js）
// ---------------------------------------------------------------------------

// 逐列餵文字，記下第 k 則推文在哪一列（只算過了文末 meta 列之後的）。
// 新留言系統（issue 578，CONFIG_NEST）的留言（comment_parse.parseModernCommentHeader 認的標頭列）自帶樓號：
// 數法改成「看過的最大樓號」、第 k 樓的列＝樓號 k 的標頭列（續行不算）。一樣只算 meta 列之後的。
// 新留言不帶推噓 ⇒ 沒有推噓分（modern 為 true 時 score 沒有意義，列表 +N 不用它，見 NewComments._onSettled）。
// opAuthor：原PO 的 id（經典醒目主題的原PO 標頭列沒有 id，要知道是誰才認得出）。
export class CommentScanner {
  constructor(opAuthor) {
    this.counter = new FloorCounter();
    this.rows = []; // rows[k-1] ＝第 k 則推文的列
    this.scanned = 0;
    this.score = 0; // 推噓分（只算過了文末 meta 列之後的）
    this.opAuthor = opAuthor || null;
    this.modernRows = []; // modernRows[k-1] ＝第 k 樓新留言的標頭列
    this.modernMax = 0; // 看過的最大樓號
    this.unknown = false; // meta 列之後有認不得的字（別種格式的留言？）⇒ 數到 0 則不算數
  }

  feed(text) {
    const row = this.scanned++;
    const c = parseComment(text);
    if (!c) {
      // 留言先認：標頭列的內容可能就是「※ 文章網址: …」（經典醒目的原PO 沒有 id，在列首）。
      const h = this.counter.metaSeen ? parseModernCommentHeader(text, this.opAuthor) : null;
      if (h && h.seq > 0) {
        if (this.modernRows[h.seq - 1] == null) this.modernRows[h.seq - 1] = row;
        if (h.seq > this.modernMax) this.modernMax = h.seq;
        return;
      }
      if (this.counter.nonComment(text)) {
        this.rows = [];
        this.score = 0;
        this.modernRows = [];
        this.modernMax = 0;
        this.unknown = false;
      } else if (this.counter.metaSeen && !/^\s*(※|$)/.test(text)) this.unknown = true;
      return;
    }
    const f = this.counter.next(c.type);
    if (!this.counter.metaSeen) return;
    this.rows[f.seq - 1] = row;
    if (c.type === '推') this.score++;
    else if (c.type === '噓') this.score--;
  }

  // 這篇是新留言系統的格式（看到新留言的樓號）。轉換過的文章只有新格式；兩種都有時以新格式為準。
  get modern() {
    return this.counter.metaSeen && this.modernMax > 0;
  }

  get count() {
    if (!this.counter.metaSeen) return 0;
    return this.modernMax > 0 ? this.modernMax : this.counter.seq;
  }

  // 確定一則都沒有（不是認不出來）。
  get none() {
    return this.counter.metaSeen && this.count === 0 && !this.unknown;
  }

  // 上次看到 seen 則 ⇒ 第 seen+1 則（第一則新推文）在哪一列；還沒有／沒讀到 ⇒ null。
  // 新留言：第 seen+1 樓的標頭列沒畫出來（樓號被擠掉、經典醒目的原PO 不知道是誰）就往後找第一個看得到的。
  rowAfter(seen) {
    if (seen == null || seen < 0) return null;
    if (this.modern) {
      for (let k = seen; k < this.modernMax; ++k) if (this.modernRows[k] != null) return this.modernRows[k];
      return null;
    }
    const r = this.rows[seen];
    return r == null ? null : r;
  }
}

export function articleKey(board, aid) {
  return board && aid ? String(board).toLowerCase() + '/' + aid : null;
}

function readAll(storage) {
  return parseAll(readRaw('newComments', storage || null));
}

function parseAll(raw) {
  try {
    const v = raw ? JSON.parse(raw) : null;
    return v && typeof v === 'object' ? v : {};
  } catch (e) {
    return {};
  }
}

export function loadSeen(storage, key) {
  if (!storage || !key) return null;
  const e = readAll(storage)[key];
  return Array.isArray(e) && typeof e[0] === 'number' ? e[0] : null;
}

// 一次查好幾篇（首頁「我發過的文章」）：{ key: { count: 上次讀到第幾則, at: 那次讀完的時間 } }，
// 沒讀完過的不在裡面。
export function loadSeenRecords(storage, keys) {
  const all = readAll(storage);
  const out = {};
  keys.forEach((k) => {
    if (Array.isArray(all[k]) && typeof all[k][0] === 'number') out[k] = { count: all[k][0], at: all[k][1] || 0 };
  });
  return out;
}

// AID → 這篇在列表日期欄印的字（去掉前導空白）。.DIR 的 date 是發文那一刻
// （fhdr_stamp.c 用同一個 dtime 取檔名、fhdr_set_date），檔名的時間戳就在 AID 裡；
// 格式 include/cmbbs.h#fhdr_set_date_tm 的 "%2d/%02d"，時區是站上的 localtime（台灣，UTC+8）。
// 不是一般文章（G 文摘）或認不出 ⇒ null。
const TW_OFFSET_SEC = 8 * 3600;
export function postDateOfAid(aid) {
  const fn = aidToFn(aid);
  const m = fn && /^M\.(\d+)\./.exec(fn);
  if (!m) return null;
  const d = new Date((parseInt(m[1], 10) + TW_OFFSET_SEC) * 1000);
  return d.getUTCMonth() + 1 + '/' + String(d.getUTCDate()).padStart(2, '0');
}

// 記下這篇讀完時的推文數；超過上限丟最久的。
// info（可省）＝{ score, author, subject, date? }：列表的「+N」用（listNewPush）。score 是 null ＝新留言系統的文章
//（留言不帶推噓），只能跟「留言數」比。
export function saveSeen(storage, key, count, now, limit, info) {
  if (!storage || !key) return;
  const all = readAll(storage);
  all[key] = info && info.author && info.subject
    ? [count, now, info.score == null ? null : info.score | 0, String(info.author).toLowerCase(), info.subject].concat(info.date ? [info.date] : [])
    : [count, now];
  const keys = Object.keys(all);
  const cap = limit || NEW_COMMENTS_LIMIT;
  if (keys.length > cap) {
    keys
      .sort((a, b) => (all[a][1] || 0) - (all[b][1] || 0))
      .slice(0, keys.length - cap)
      .forEach((k) => delete all[k]);
  }
  // 滿了／被擋：這次不記，下次照樣不標（writeJson 安靜放棄）。
  writeJson('newComments', all, storage);
}

// 文章列表表頭在畫面第幾列（read.c：標題、按鍵說明、表頭）。
export const LIST_HEADER_ROW = 2;

// 列表「+N」的快取鍵（進 annotationsKey）：紀錄的原文或看板一變就換號，整批重算。
let badgeRevision = 0;

// 列表推文數欄（pttbbs bbs.c#readdoent）→ 精確的推噓分；「爆」「XX」「X5」、空白（0 與
// -1～-10 都畫成空白）這類不精確的值 ⇒ null。
export function listRecommendValue(recommend) {
  const t = String(recommend || '').trim();
  if (!/^\d{1,2}$/.test(t)) return null;
  const v = parseInt(t, 10);
  return v >= 1 && v <= 99 ? v : null;
}

// 某一板的紀錄 → [{ key, at, author, subject, score, date? }]（只收帶身分的新格式紀錄；at ＝讀完的時間）。score ＝讀完時的數字，跟列表上
// 那一欄同一種才比得起來：列表是推噓分 ⇒ 紀錄的推噓分；byComments（留言數）⇒ 讀到第幾則（樓號）。
export function boardRecords(all, board, byComments) {
  const out = [];
  if (!all || !board) return out;
  const prefix = String(board).toLowerCase() + '/';
  for (const k of Object.keys(all)) {
    if (k.indexOf(prefix) !== 0) continue;
    const e = all[k];
    if (!Array.isArray(e) || e.length < 5 || !e[3] || !e[4]) continue;
    const score = byComments ? e[0] : e[2];
    if (typeof score !== 'number') continue;
    const r = { key: k, at: e[1] || 0, author: e[3], subject: e[4], score: score };
    if (typeof e[5] === 'string' && e[5]) r.date = e[5];
    out.push(r);
  }
  return out;
}

// 列表的一列（parseListEntry 的結果 e）是哪一筆紀錄；認不出、對到零筆或多筆 ⇒ null。
function recordOfRow(records, text, e) {
  const id = listRowIdentity(text);
  if (!id) return null;
  let hit = null;
  for (const r of records) {
    if (r.author !== id.author || !subjectMatches(id.subject, r.subject)) continue;
    // 同一人同一串的原文／回文身分一樣：只讀過其中一篇時，另一篇會被當成讀過那篇。發文日期
    // 不同就不是同一篇（沒有日期的舊紀錄照舊只比身分）。
    if (r.date && e.date !== r.date) continue;
    if (hit) return null; // 同作者同主題好幾篇讀過：分不出是哪一篇，不標
    hit = r;
  }
  return hit;
}

// 那一筆紀錄讀完之後多了幾分（可以是 0 或負的）；讀完時已經到上下限、現在的數字不精確 ⇒ null。
function sinceRecord(hit, now) {
  return now == null || hit.score <= -100 || hit.score >= 100 ? null : now - hit.score;
}

// 列表的一列 → 讀完之後多了幾分（> 0 才回數字）；認不出、對到零筆或多筆、推文數不精確 ⇒ null。
export function listNewPush(records, text) {
  if (!records || !records.length) return null;
  const e = parseListEntry(text || '');
  if (!e || e.deleted || e.locked) return null;
  const now = listRecommendValue(e.recommend);
  if (now == null) return null;
  const hit = recordOfRow(records, text, e);
  const d = hit && sinceRecord(hit, now);
  return d > 0 ? d : null;
}

// 整頁列表 → [{ key, at, more }]：每一筆認得出的紀錄多了幾（0 ＝看清楚了，沒有新的）。比對跟 listNewPush
// 同一套，另外不收：數字不精確的、同一筆對到兩列而且數字不同（同一天同一串發了兩篇，分不出是哪一篇）。
export function pageNewPushes(records, texts) {
  const byKey = new Map();
  for (const text of records.length ? texts : []) {
    const e = parseListEntry(text || '');
    if (!e || e.deleted || e.locked) continue;
    const hit = recordOfRow(records, text, e);
    if (!hit) continue;
    const d = sinceRecord(hit, listRecommendValue(e.recommend));
    const more = d == null ? null : Math.max(0, d);
    const prev = byKey.get(hit.key);
    byKey.set(hit.key, { key: hit.key, at: hit.at, more: prev && prev.more !== more ? null : more });
  }
  return [...byKey.values()].filter((x) => x.more != null);
}

// 點了「+N」徽章之後，開文後要不要捲到新推文（純決策，tests/unit/new_comments_jump.test.js）。
//   還沒綁定：等下一篇文章出現（_articleInstanceId 換了、在文章畫面）⇒ 'bind'；等太久 ⇒ 'drop'。
//   已綁定：換文章／離開文章／使用者自己捲了 ⇒ 'drop'；找到第一則新推文那一列 ⇒ 'jump'；
//           讀到文末還是沒有（沒有新推文、沒有紀錄、網址列認不出）⇒ 'drop'。
export const JUMP_ARM_MS = 10000;
export const JUMP_BOUND_MS = 60000;
export function nextJumpStep(s) {
  if (!s.bound) {
    if (s.pageState === PAGE_STATE.READING && s.inst != null && s.inst !== s.armedInst) return 'bind';
    return s.ageMs > JUMP_ARM_MS ? 'drop' : 'wait';
  }
  if (s.inst !== s.boundInst || s.pageState !== PAGE_STATE.READING || s.userScrolled) return 'drop';
  if (s.row != null) return 'jump';
  if (s.reachedEnd || s.ageMs > JUMP_BOUND_MS) return 'drop';
  return 'wait';
}

// 點的是列表上的「+N」徽章嗎（render/list_card.js、row.js 的 .listNewPush）。
export function isListNewPushTarget(target) {
  return !!(target && typeof target.closest === 'function' && target.closest('.listNewPush'));
}


// ---------------------------------------------------------------------------
// 控制器
// 原PO（新留言系統經典醒目主題的原PO 標頭列沒有 id，CommentScanner 要知道是誰）。
function articleAuthorOf(core) {
  const view = (core && core.view) || {};
  return view._articleAuthor || null;
}

// 文章列表的底列是不是新留言系統的（bbs.c 的 cmd bar 用 COMMENT_STR：CONFIG_RATING 時 X 標「留言」，舊系統標「推文」）。
// 底列被提問、訊息蓋住時看不出來 ⇒ null，沿用上一次的判斷。
export function modernListFooter(lastRowText) {
  const m = /\(X\)(留言|推文)/.exec(String(lastRowText || ''));
  return m ? m[1] === '留言' : null;
}

// 新留言系統的列表數字有兩種，看表頭那一欄的名字（bbs.c#readtitle 的 bbs_coldefs／bbs_coldefs_comments，
// @ c268dfd）：寫「推」＝評分（推－噓），空白＝留言數（沒開評分的看板，或使用者切成留言數列表）。
// 留言數就是最後一樓的樓號（nest engine.go#AddComment 的 NumComments ＝ Sequence，刪掉的也算）
// ⇒ 跟讀完時記的樓號直接相減。舊系統的表頭也是空白，所以只在確定是新系統時才問。
//   'comments' 留言數；'score' 評分；null 認不出表頭。
export function modernListNumber(headerText) {
  const m = /編號(.*?)(?:日 期|價 格)\s*作\s*者\s*文\s*章\s*標\s*題/.exec(String(headerText || ''));
  if (!m) return null;
  if (!m[1].trim()) return 'comments';
  return m[1].trim() === '推' ? 'score' : null;
}

// ---------------------------------------------------------------------------

export function NewComments(core, storage) {
  this._core = core;
  this._storage = storage === undefined ? defaultStorage() : storage;
  // 這次執行看過新留言系統的文章（CommentScanner.modern）：列表底列被擠掉「(X)留言」時的退路。
  this._modern = false;
  this._reset(null);
  const self = this;
  // 故障停用（docs/feature-isolation.md）：settle 出錯 ⇒ 這次連線不再記推文數、不再標新推文與
  // 列表「+N」、還沒落地的「點徽章跳到新推文」作廢。兩個開關（markNewComments、listNewPushCount）
  // 共用這一條監聽與同一份紀錄 ⇒ 一起停；提示用 markNewComments 的名稱。渲染時問的 rowFor／
  // listBadge 也擋（回 null ＝畫面照原文，下一次重畫標記就消失）。新連線 enableAllListeners 恢復。
  this._onSettle = function() {
    self._onSettled();
  };
  if (core.buf && core.buf.addEventListener)
    core.buf.addEventListener('screenSettled', this._onSettle, {
      feature: 'markNewComments',
      disable: () => self.cancelJumpOnOpen()
    });
}

NewComments.prototype = {
  // 列表上的一下點擊（App.mouse_click，只在這一下會開文時呼叫）：點在「+N」徽章上 ⇒ 開文後跳到
  // 新推文；點在別處 ⇒ 取消上一次還沒用掉的。
  noteListClick: function(target) {
    if (isListNewPushTarget(target)) this.armJumpOnOpen();
    else this.cancelJumpOnOpen();
  },

  _disabled: function() {
    const buf = this._core.buf;
    return !!(buf && buf.isListenerDisabled && buf.isListenerDisabled(this._onSettle));
  },

  armJumpOnOpen: function() {
    if (this._disabled()) return;
    const view = this._core.view || {};
    this._jump = { armedInst: view._articleInstanceId, at: Date.now(), bound: false };
  },

  // 已經落在要看的那一篇（首頁「我發過的文章」，recent_articles._advanceResume）：載到第一則新推文
  // 就捲過去。讀完過這篇、開關開著才接（回 true）；接了之後恰好叫一次 onFound 或 onMiss，使用者
  // 自己動了、換了文章則都不叫。
  //   after    上次讀到哪一列（可省）：比第一則新推文還後面 ⇒ 不往回拉，當成沒有（onMiss）。
  //   onFound(n)  捲過去了；n ＝新的有幾則，還沒讀到文末時是 null，讀到了再叫一次帶數字的。
  //   onMiss()    沒有新推文。
  startFromNew: function(board, aid, opts) {
    if (this._disabled() || !readEffectivePrefs().markNewComments) return false;
    if (loadSeen(this._storage, articleKey(board, aid)) == null) return false;
    const view = this._core.view || {};
    const disp = view.mainDisplay;
    const inst = view._articleInstanceId;
    this._counting = null;
    this._jump = { bound: true, boundInst: inst, at: Date.now(), top: disp ? disp.scrollTop : 0, opts: opts };
    // 整篇可能已經載完，之後不會再有 settle。
    this._advanceJump();
    return true;
  },

  // 使用者按了別的鍵（term_view.onKeyDown）、點了別的列：作廢。
  cancelJumpOnOpen: function() {
    this._jump = null;
    this._counting = null;
  },

  // startFromNew 捲過去時還沒讀到文末：讀到了才知道有幾則。
  _advanceCount: function() {
    const c = this._counting;
    if (!c) return;
    const buf = this._core.buf;
    const er = this._core.easyReading;
    if (c.inst !== (this._core.view || {})._articleInstanceId || !buf || !screenOf(buf).inArticle) {
      this._counting = null;
      return;
    }
    const n = er && er.easyReadingReachedPageEnd && !this._reversing() ? this._newCount() : null;
    if (n == null) return;
    this._counting = null;
    c.onFound(n);
  },

  _newCount: function() {
    this._sync(this._core.buf.pageLines || []);
    const n = this._seen == null ? 0 : this._scanner.count - this._seen;
    return n > 0 ? n : null;
  },

  _advanceJump: function() {
    const j = this._jump;
    if (!j) return;
    const core = this._core;
    const view = core.view || {};
    const buf = core.buf;
    const er = core.easyReading;
    const disp = view.mainDisplay;
    const now = Date.now();
    const inArticle = !!(buf && screenOf(buf).inArticle && er && er._enabled && !er._functionMode);
    let row = null;
    if (j.bound && inArticle && !this._reversing()) {
      const lines = buf.pageLines || [];
      if (lines.length) {
        this._sync(lines);
        if (this._seen != null) row = this._scanner.rowAfter(this._seen);
      }
    }
    const opts = j.opts;
    // 接著上次讀到的地方比第一則新推文還後面 ⇒ 不往回拉。
    const passed = !!(opts && row != null && opts.after != null && opts.after > row);
    const chh = view.chh || 16;
    const userScrolled = !!(j.bound && disp && Math.abs(disp.scrollTop - j.top) > chh * 2);
    const step = nextJumpStep({
      bound: j.bound,
      armedInst: j.armedInst,
      boundInst: j.boundInst,
      inst: view._articleInstanceId,
      pageState: buf ? screenOf(buf).pageState : null,
      ageMs: now - j.at,
      userScrolled: userScrolled,
      row: row,
      reachedEnd: !!(er && er.easyReadingReachedPageEnd)
    });
    if (step === 'wait') return;
    if (step === 'bind') {
      // 綁定這一篇；之後視口被使用者捲走（超過兩列）就不搶。
      // 同一次 settle 接著判（好讀可能一口氣載完整篇，之後不會再有 settle）。
      this._jump = { bound: true, boundInst: view._articleInstanceId, at: now, top: disp ? disp.scrollTop : 0 };
      this._advanceJump();
      return;
    }
    if (step === 'jump' && !passed) {
      // 那一列還沒畫進 DOM（量不到）⇒ 留著，下一次 settle 再試。
      if (!er.scrollToArticleRow(row)) return;
      core.debugRecorder?.log('newComments.jumpOnOpen', { row: row });
    }
    this._jump = null;
    if (!opts) return;
    if (step === 'jump' && !passed) {
      const n = er.easyReadingReachedPageEnd ? this._newCount() : null;
      if (n == null) this._counting = { inst: j.boundInst, onFound: opts.onFound };
      opts.onFound(n);
    } else if (passed || (inArticle && er.easyReadingReachedPageEnd && view._articleInstanceId === j.boundInst && !userScrolled)) {
      opts.onMiss();
    }
  },

  _reset: function(head) {
    this._head = head;
    this._scanner = new CommentScanner(articleAuthorOf(this._core));
    this._key = null;
    this._date = null;
    // 這篇開文時讀到的「上次看到幾則」：整段閱讀期間不變（讀完會寫新的進 storage，但
    // 這一次的標線照舊標在原處）。undefined ＝還不知道是哪一篇。
    this._seen = undefined;
    this._saved = null;
  },

  // 累積頁同步：換文章（_articleInstanceId 變了、首列變了、變短）就重來；只餵新列。
  _sync: function(lines) {
    const buf = this._core.buf;
    const head = lines.length ? buf.getRowText(0, 0, buf.cols, lines) : null;
    const inst = (this._core.view || {})._articleInstanceId;
    // 換文章的權威訊號是 view._articleInstanceId（accumulatePageLines 'rebuild' 分支 bump）：首列是
    // 「作者 … 看板 …」，同作者同看板的兩篇一字不差，下一篇又比上一篇長時首列與長度都認不出來。
    // 認錯會把這一篇的推文數記到上一篇的紀錄裡。
    if (inst !== this._inst || head !== this._head || lines.length < this._scanner.scanned) this._reset(head);
    this._inst = inst;
    for (let r = this._scanner.scanned; r < lines.length; ++r) this._scanner.feed(buf.getRowText(r, 0, buf.cols, lines));
    if (this._scanner.modern) this._modern = true;
    if (this._key) return;
    const view = this._core.view || {};
    const nav = this._core.aidNavigation;
    const local = nav && typeof nav.findLocalPostAid === 'function' ? nav.findLocalPostAid() : null;
    const key = articleKey(view._articleBoard, local && local.aid);
    if (!key) return;
    this._key = key;
    this._date = postDateOfAid(local.aid);
    this._seen = loadSeen(this._storage, key);
  },

  // 反向讀取（End）把新頁插在中間：列號會位移、餵進去的順序也不是文章順序 ⇒ 掃描作廢，
  // 接合完成後從頭重掃（看板／AID／上次看到幾則留著）。
  _reversing: function() {
    const er = this._core.easyReading;
    if (!er || !er._reverse) return false;
    this._scanner = new CommentScanner(articleAuthorOf(this._core));
    return true;
  },

  // term_view 每次畫好讀累積頁時問：第一則新推文在哪一列（pageLines 的列號）；沒有 ⇒ null。
  rowFor: function(lines) {
    if (!readEffectivePrefs().markNewComments || !lines || !lines.length || this._disabled()) return null;
    if (this._reversing()) return null;
    this._sync(lines);
    if (this._seen == null) return null;
    return this._scanner.rowAfter(this._seen);
  },

  // term_view 畫文章列表時問：{ key, fn(text), records }（key 進 annotationsKey）；關掉／認不出板 ⇒ null。
  listBadge: function(board) {
    if (!board || !this._storage || !readEffectivePrefs().listNewPushCount || this._disabled()) return null;
    // 列表每一幀都會問：原文沒變就沿用上次解析的結果（別的分頁寫的也認得出來）。
    const raw = readRaw('newComments', this._storage);
    const lb = String(board).toLowerCase();
    // 新留言系統：列表是留言數才比得起來（紀錄的樓號）；是評分、或表頭認不出 ⇒ 不畫。
    const seen = modernListFooter(this._listFooterText());
    if (seen != null) this._modern = seen;
    const modern = this._modern;
    if (modern && modernListNumber(this._rowText(LIST_HEADER_ROW)) !== 'comments') return null;
    let c = this._badgeCache;
    if (!c || c.raw !== raw || c.board !== lb || c.modern !== modern) {
      c = this._badgeCache = { raw: raw, board: lb, modern: modern, records: boardRecords(parseAll(raw), lb, modern), rev: ++badgeRevision };
    }
    const records = c.records;
    if (!records.length) return null;
    return {
      key: lb + '#' + c.rev,
      records: records,
      fn: function(text) {
        return listNewPush(records, text);
      }
    };
  },

  // 首頁「我發過的文章」（my_posts.js）在列表靜止時問：這一頁上 author 的文章各多了幾（pageNewPushes）。
  // 該不該比、跟哪種數字比都照 listBadge（開關關掉、認不出表頭 ⇒ 空的）。
  pageNewPushesOf: function(board, author) {
    const badge = this.listBadge(board);
    const mine = badge ? badge.records.filter((r) => r.author === author) : [];
    if (!mine.length) return [];
    const texts = [];
    for (let r = LIST_HEADER_ROW + 1; r < this._core.buf.rows - 1; ++r) texts.push(this._rowText(r));
    return pageNewPushes(mine, texts);
  },

  _rowText: function(row) {
    const buf = this._core.buf;
    if (!buf || typeof buf.getRowText !== 'function' || !buf.rows) return '';
    return buf.getRowText(row, 0, buf.cols);
  },

  _listFooterText: function() {
    return this._rowText(((this._core.buf || {}).rows || 0) - 1);
  },

  _onSettled: function() {
    this._advanceJump();
    this._advanceCount();
    const core = this._core;
    const er = core.easyReading;
    const buf = core.buf;
    const prefs = readEffectivePrefs();
    // 兩個功能共用這份紀錄：任一個開著就記。
    if (!prefs.markNewComments && !prefs.listNewPushCount) return;
    if (!buf || !screenOf(buf).inArticle || !er || !er._enabled || er._functionMode || this._reversing()) return;
    if (!er.easyReadingReachedPageEnd) return;
    const lines = buf.pageLines || [];
    if (!lines.length) return;
    this._sync(lines);
    const count = this._scanner.count;
    if (!this._key || count === this._saved) return;
    // 0 則也要記，不然讀完之後的第一則標不出來。
    if (!count && (!this._scanner.none || this._seen > 0)) return;
    const view = core.view || {};
    // 新留言系統的文章沒有推噓分 ⇒ 記 null，舊系統的列表不會拿它比（boardRecords）。
    saveSeen(this._storage, this._key, count, Date.now(), null, {
      score: this._scanner.modern ? null : this._scanner.score,
      author: view._articleAuthor,
      subject: subjectKey(view._articleTitle),
      date: this._date
    });
    this._saved = count;
  }
};

export default NewComments;
