// @ts-check
// 「寫文章」頁的草稿（docs/compose-page.md）。只存這台裝置（localStorage），不上雲、不進設定備份。
//
// 規則：
//   1. **滿了不丟還沒發的**：草稿是使用者打的字，不是可以重抓的快取 ⇒ 滿了就不能再開新的，讓使用者自己刪。
//      已經發出去的（postedAt）留著當底稿，滿了先丟最舊的那幾篇。
//   2. **寫不進去要說**：畫面上寫著「已存在這台裝置」，存不進去（容量滿、隱私模式）就不能再那樣寫。
//   3. 每次寫之前重讀、只動自己那一篇：別的分頁同時在寫另一篇不會被蓋掉。寫的是同一篇 ⇒ 那一頁存的留成另一份。

import { readJson, writeJson, removeData } from './user_data';
import { textCellWidth } from './string_util';
import { newMail } from './compose_mail';

export const COMPOSE_DRAFTS_LIMIT = 30;

// PTT 看文章時一列放得下的欄數（pmore.c#mf_display：80 欄的終端機內文寫到第 78 欄），超過會折行。
export const PTT_LINE_COLS = 78;

/**
 * @typedef {{ aid: string, quote: string }} ComposeReply 回哪一篇（在 board 板上）、當初帶進來的引言
 * @typedef {{ to: string, title: string, time: string, quote: string, fresh?: boolean }} ComposeMail 回哪一封信（compose_mail.js）、
 *   當初帶進來的引言；fresh ＝新的信，只有 to（還沒填是空字串）
 * @typedef {{ id: string, board: string, kind: string, title: string, body: string, at: number, postedAt: number, reply?: ComposeReply, mail?: ComposeMail }} ComposeDraft
 * @typedef {'ok' | 'removed' | 'full' | 'failed'} SaveResult
 */

/** @param {unknown} v */
const str = (v) => (typeof v === 'string' ? v : '');

/**
 * @param {any} d
 * @returns {ComposeDraft | null}
 */
export function normalizeDraft(d) {
  if (!d || typeof d !== 'object' || !str(d.id)) return null;
  const reply = d.reply && str(d.reply.aid) ? { reply: { aid: d.reply.aid, quote: str(d.reply.quote) } } : {};
  const m = d.mail;
  const mail =
    m && m.fresh === true
      ? { mail: newMail(str(m.to)) }
      : m && str(m.to) && str(m.title) && str(m.time)
        ? { mail: { to: m.to, title: m.title, time: m.time, quote: str(m.quote) } }
        : {};
  return {
    id: d.id,
    board: str(d.board),
    kind: str(d.kind),
    title: str(d.title),
    body: str(d.body),
    at: Number.isFinite(d.at) ? d.at : 0,
    postedAt: Number.isFinite(d.postedAt) ? d.postedAt : 0,
    ...reply,
    ...mail
  };
}

/**
 * 只填了看板、種類的不算有內容：那是開頁時帶進來的，不是使用者打的字。
 * @param {Pick<ComposeDraft, 'title' | 'body'>} d
 */
export function draftIsEmpty(d) {
  return !d.title.trim() && !d.body.trim();
}

let seq = 0;
/** @param {number} now */
const newId = (now) => {
  seq += 1;
  return now.toString(36) + '-' + seq + '-' + Math.random().toString(36).slice(2, 8);
};

/**
 * @param {number} now
 * @param {{ board?: string }} [seed]
 * @returns {ComposeDraft}
 */
export function newDraft(now, seed) {
  return {
    id: newId(now),
    board: str(seed && seed.board),
    kind: '',
    title: '',
    body: '',
    at: now,
    postedAt: 0
  };
}

/**
 * 最近改過的在前；壞掉的資料略過。
 * @returns {ComposeDraft[]}
 */
export function readDrafts() {
  const raw = /** @type {any} */ (readJson('composeDrafts'));
  const list = raw && Array.isArray(raw.drafts) ? raw.drafts : [];
  const out = [];
  for (const d of list) {
    const n = normalizeDraft(d);
    if (n && !draftIsEmpty(n)) out.push(n);
  }
  return out.sort((a, b) => b.at - a.at);
}

/** @param {ComposeDraft[]} list */
function writeAll(list) {
  if (list.length) return writeJson('composeDrafts', { drafts: list });
  removeData('composeDrafts');
  return true;
}

/**
 * 存一篇（同 id 覆寫）。字全部刪光 ⇒ 從清單拿掉。
 * @param {ComposeDraft} draft
 * @param {number} [knownAt] 這一頁上次讀到或寫進去的那一版（at）。存著的不是它 ⇒ 別的分頁改過同一篇，
 *   那一版換個 id 留著，不蓋掉也不刪。
 * @returns {SaveResult}
 */
export function saveDraft(draft, knownAt) {
  const list = readDrafts();
  const rest = list.filter((d) => d.id !== draft.id);
  const stored = list.find((d) => d.id === draft.id);
  const theirs = stored && knownAt && stored.at !== knownAt ? stored : null;
  if (draftIsEmpty(draft)) {
    if (stored && !theirs) writeAll(rest);
    return 'removed';
  }
  if (theirs) rest.push({ ...theirs, id: newId(theirs.at) });
  while (rest.length >= COMPOSE_DRAFTS_LIMIT) {
    const i = rest.findLastIndex((d) => d.postedAt);
    if (i < 0) return 'full';
    rest.splice(i, 1);
  }
  return writeAll([draft, ...rest]) ? 'ok' : 'failed';
}

/** @param {string} id */
export function removeDraft(id) {
  writeAll(readDrafts().filter((d) => d.id !== id));
}

/**
 * 內文有幾行、哪幾行（1 起算）超過 PTT 一列放得下的寬度。結尾的空行不算。
 * @param {string} body
 */
export function bodyStats(body) {
  const text = body.replace(/\s+$/, '');
  if (!text) return { lines: 0, wide: [] };
  const lines = text.split(/\r\n|\r|\n/);
  /** @type {number[]} */
  const wide = [];
  lines.forEach((l, i) => {
    if (textCellWidth(l) > PTT_LINE_COLS) wide.push(i + 1);
  });
  return { lines: lines.length, wide };
}
