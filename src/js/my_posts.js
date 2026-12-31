// 我發過的文章（pref enableMyPosts，預設開）。設計與 PTT 讀碼依據見 docs/my-posts.md —— 改這支之前先讀它。
//
// 首頁列出自己發的文章，點了就開。兩個來源，都一個 byte 都不送：
//   1. 打開文章時作者就是登入的帳號 ⇒ 記下來（身分取自文末網址列，同最近讀過）。
//   2. 「寫文章」頁發出去的當下先記一筆沒有文章代碼的（PTT 發完不告訴你代碼，也不把游標移到新文章）；
//      第一次打開那篇時補上代碼，兩筆併成一筆。沒有代碼的點下去只進看板，不替使用者找。
// 每一筆記著是哪個帳號發的，清單只給現在登入的這個帳號；還不知道是誰 ⇒ 空的。
//
// 使用者自己走到文章列表、看得到自己的文章時，順便記下讀完之後多了幾（＝列表上那個「+N」，
// new_comments.pageNewPushesOf）。之後又讀完一次 ⇒ 那次讀完的時間比較新，記的就不算了。

import { defaultStorage, readRaw, writeJson } from './user_data';
import { readEffectivePrefs } from './pref_storage';
import { BOARD_RE, aidToFn, isAidc } from './aid_codec';
import { recentKey } from './recent_articles';
import { loadSeenRecords } from './new_comments';
import { PAGE_STATE, screenOf } from './screen_model';

export const MY_POSTS_LIMIT = 50;
// 沒有代碼的那筆記的是這台的時間，代碼裡的是站上的時間：差在這之內才算同一篇。
export const SAME_POST_MS = 60 * 60 * 1000;

const OWNER_RE = /^[a-z][a-z0-9]{1,11}$/;
const TW_OFFSET_MS = 8 * 3600 * 1000;

const lower = (s) => String(s || '').toLowerCase();

// 發文時間：檔名（＝代碼）裡就有。不是一般文章的代碼 ⇒ null。
function postedAtOfAid(aid) {
  const m = /^M\.(\d+)\./.exec(aidToFn(aid) || '');
  return m ? parseInt(m[1], 10) * 1000 : null;
}

// 清單上的日期（台灣時間，同文章列表）；不是今年的帶年份。
export function postDateText(at, now) {
  const d = new Date(at + TW_OFFSET_MS);
  const year = d.getUTCFullYear();
  const day = d.getUTCMonth() + 1 + '/' + String(d.getUTCDate()).padStart(2, '0');
  return year === new Date(now + TW_OFFSET_MS).getUTCFullYear() ? day : year + '/' + day;
}

export function myPostKey(e) {
  return e.aid ? recentKey(e.board, e.aid) : lower(e.board) + '@' + e.at;
}

function cleanEntry(e) {
  if (!e || typeof e !== 'object' || !BOARD_RE.test(e.board) || !OWNER_RE.test(e.owner)) return null;
  const aid = isAidc(e.aid) ? e.aid : '';
  const at = (aid && postedAtOfAid(aid)) || e.at;
  if (typeof at !== 'number' || !(at > 0) || !isFinite(at)) return null;
  const out = { owner: e.owner, board: e.board, aid: aid, title: typeof e.title === 'string' ? e.title : '', at: at };
  // 在列表上看到讀完之後多了幾、什麼時候看到的（舊資料沒有這兩欄）。
  if (aid && Number.isInteger(e.more) && e.more >= 0 && e.moreAt > 0 && isFinite(e.moreAt)) {
    out.more = e.more;
    out.moreAt = e.moreAt;
  }
  return out;
}

// 檔案或 storage 讀到的值 → 乾淨的清單：新的在前、去重、照上限截。
export function cleanMyPosts(list) {
  const seen = new Set();
  return (Array.isArray(list) ? list : [])
    .map(cleanEntry)
    .filter((e) => e && !seen.has(myPostKey(e)) && seen.add(myPostKey(e)))
    .sort((a, b) => b.at - a.at)
    .slice(0, MY_POSTS_LIMIT);
}

const tidy = (s) => s.replace(/\s+/g, ' ').trim();

// a、b 是不是同一篇（一個有代碼、一個沒有）。回文的標題太長時 PTT 會截短 ⇒ 開頭相同就算。
function samePost(a, b) {
  if (a.owner !== b.owner || lower(a.board) !== lower(b.board) || Math.abs(a.at - b.at) > SAME_POST_MS) return false;
  const x = tidy(a.title);
  const y = tidy(b.title);
  return !!x && !!y && (x.startsWith(y) || y.startsWith(x));
}

// 加一筆。有代碼的：已經有了就不動；否則頂替發文當下記的那一筆（同標題發了兩篇 ⇒ 時間最近的那筆）。
export function addMyPost(list, entry) {
  const e = cleanEntry(entry);
  if (!e || list.some((x) => myPostKey(x) === myPostKey(e))) return list;
  const twin = e.aid
    ? list
        .filter((x) => !x.aid && samePost(x, e))
        .sort((a, b) => (tidy(b.title) === tidy(e.title)) - (tidy(a.title) === tidy(e.title)) || Math.abs(a.at - e.at) - Math.abs(b.at - e.at))[0]
    : null;
  return cleanMyPosts(list.filter((x) => x !== twin).concat(e));
}

// 設定備份匯入：跟這台合併。那邊還沒有代碼、這台已經打開過的那篇不要再多一筆；兩邊都有的那篇，
// 「多了幾」留比較晚看到的。
export function mergeMyPosts(local, incoming) {
  const theirs = new Map(incoming.filter((e) => e.moreAt).map((e) => [myPostKey(e), e]));
  const mine = (local || []).map((e) => {
    const t = theirs.get(myPostKey(e));
    return t && t.moreAt > (e.moreAt || 0) ? { ...e, more: t.more, moreAt: t.moreAt } : e;
  });
  const withAid = incoming.filter((e) => e.aid).reduce(addMyPost, mine);
  return incoming
    .filter((e) => !e.aid && !withAid.some((x) => x.aid && samePost(x, e)))
    .reduce(addMyPost, withAid);
}

// 記下的「多了幾」還算不算：看到之後又讀完過一次（readAt 比較新）⇒ 0。
const moreSince = (e, readAt) => (e.moreAt >= readAt ? e.more : 0);

export class MyPosts {
  constructor(core, storage) {
    this._core = core;
    this._storage = storage !== undefined ? storage : defaultStorage();
    this._listeners = new Set();
    this._raw = undefined;
    this._all = [];
    this._account = null;
    this._lastKey = null;
    // 故障停用（docs/feature-isolation.md）：這次連線不再自動記；已記的照樣列得出來、點得開。
    core.buf?.addEventListener?.('screenSettled', () => this._onSettled(), {
      feature: 'enableMyPosts',
      disable: () => {
        this._lastKey = null;
      }
    });
  }

  enabled() {
    return !!readEffectivePrefs().enableMyPosts;
  }

  onChange(fn) {
    this._listeners.add(fn);
    return () => this._listeners.delete(fn);
  }

  _notify() {
    this._listeners.forEach((fn) => fn());
  }

  // 每次比對 storage 原文：別的分頁記的讀得到，寫回時也不會蓋掉它。
  _read() {
    const raw = readRaw('myPosts', this._storage);
    if (raw !== this._raw) {
      this._raw = raw;
      try {
        this._all = cleanMyPosts(JSON.parse(raw));
      } catch (_e) {
        this._all = [];
      }
    }
    return this._all;
  }

  _write(list) {
    // 寫不進去（無痕、容量滿）：這次不記。
    writeJson('myPosts', list, this._storage);
    this._notify();
  }

  _add(entry) {
    const list = this._read();
    const next = addMyPost(list, entry);
    if (next !== list) this._write(next);
  }

  // 登入的帳號（小寫；term_view 從選單底列認的）。還沒到過選單 ⇒ null。
  _owner() {
    return this._core.view?._selfId || null;
  }

  // 現在這個帳號的清單，新的在前。date＝發文日期；seen＝上次讀到第幾則推文（新推文標記記的；沒有 ⇒ null）；
  // more＝上次讀完之後，在列表上看到多了幾（沒看到、之後又讀過、列表「+N」關著 ⇒ 0）。
  list() {
    const owner = this._owner();
    const mine = owner ? this._read().filter((e) => e.owner === owner) : [];
    if (!mine.length) return mine;
    const seen = loadSeenRecords(this._storage, mine.map(myPostKey));
    const counting = !!readEffectivePrefs().listNewPushCount;
    return mine.map((e) => {
      const read = seen[myPostKey(e)];
      return {
        ...e,
        key: myPostKey(e),
        date: postDateText(e.at, Date.now()),
        seen: read ? read.count : null,
        more: counting && read ? moreSince(e, read.at) : 0
      };
    });
  }

  _onSettled() {
    // 換了帳號（重新連線後登入別的）⇒ 首頁換成那個帳號的清單。
    const owner = this._owner();
    if (owner !== this._account) {
      this._account = owner;
      this._notify();
    }
    const { buf, view, aidNavigation: nav } = this._core;
    const screen = screenOf(buf);
    if (!screen.inArticle) {
      this._lastKey = null;
      if (owner && screen.pageState === PAGE_STATE.LIST) this._noteList(owner, screen);
      return;
    }
    if (!owner || lower(view._articleAuthor) !== owner || !this.enabled()) return;
    const hit = nav.findLocalPostAid();
    const key = hit && recentKey(hit.board, hit.aid);
    // 同一篇讀很久只記一次。
    if (!key || key === this._lastKey) return;
    this._lastKey = key;
    const title = view._articleTitle || '';
    const list = this._read();
    const old = list.find((e) => myPostKey(e) === key);
    if (!old) this._add({ owner: owner, board: hit.board, aid: hit.aid, title: title, at: Date.now() });
    // 標題後來改過。
    else if (title && title !== old.title) this._write(list.map((e) => (e === old ? { ...e, title: title } : e)));
  }

  // 文章列表：這一頁上自己的文章各多了幾，跟記著的不同才寫。這一板沒有自己的文章就不必比對。
  _noteList(owner, screen) {
    const board = lower(screen.boardName);
    if (!board || !this._read().some((e) => e.aid && e.owner === owner && lower(e.board) === board) || !this.enabled()) return;
    const found = new Map(this._core.newComments.pageNewPushesOf(board, owner).map((f) => [f.key, f]));
    if (!found.size) return;
    const list = this._read();
    const next = list.map((e) => {
      const f = e.owner === owner && found.get(myPostKey(e));
      // 讀完的時間可能是別台匯入的、比這台的時鐘快。
      return f && f.more !== moreSince(e, f.at) ? { ...e, more: f.more, moreAt: Math.max(Date.now(), f.at) } : e;
    });
    if (next.some((e, i) => e !== list[i])) this._write(next);
  }

  // 「寫文章」頁：PTT 說「順利貼出佈告」的那一刻（compose_post.js）。
  notePosted(board, title) {
    const owner = this._owner();
    if (owner && this.enabled()) this._add({ owner: owner, board: board, aid: '', title: title, at: Date.now() });
  }

  remove(key) {
    this._write(this._read().filter((e) => myPostKey(e) !== key));
  }

  // 首頁按 ✕ 之後的「復原」。
  restore(entry) {
    this._add(entry);
  }

  // 有代碼 ⇒ 跟最近讀過同一條（接著上次讀到的地方）；沒有 ⇒ 進看板讓使用者自己點，不替他搜尋。
  // 開不了（忙、沒連線）⇒ false；進看板那條自己會說原因。
  open(entry) {
    if (entry.aid) return this._core.recentArticles.open(entry, { fromNew: true });
    this._core.homeDashboard.openBoard(entry.board);
    return true;
  }
}

export default MyPosts;
