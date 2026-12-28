// 「寫文章」頁的信（docs/compose-page.md「回信」「寫一封新的信」）：現在讀的是哪一封、還是不是同一封；新的信寄給誰。
// 純判讀，不送鍵。
//
// 信沒有網址，也沒有可以跳過去的編號（信箱的編號刪一封就全變）⇒ 只認「現在畫面上正在讀的這一封」：寄件人、標題、時間
// 三列都一樣才算同一封。草稿留到之後再寄，也要先把那封信打開。
import { PAGE_STATE } from './screen_model';
import { quoteAuthor } from './compose_reply';

// PTT 的帳號。站外寄來的（foo@bar.com）、系統信（[系統]）回法不一樣 ⇒ 認不出，用原生的 y。
const SENDER_RE = /^([A-Za-z][0-9A-Za-z]{1,11})(?:\s*\(|$)/;
const BOARD_IN_HEADER_RE = /\s看板[:：]?\s+\S+\s*$/;

// 檔頭前三列 → { to, title, time }；不是站內信的檔頭 ⇒ null。
// 檔頭寫著看板的是轉寄來的文章：寫在上面的是原作者，PTT 回信會回給轉寄的人 ⇒ 不認。
export function parseMailHead(rowTexts) {
  const row0 = rowTexts[0] || '';
  if (BOARD_IN_HEADER_RE.test(row0)) return null;
  const from = SENDER_RE.exec(quoteAuthor(row0));
  const title = /^\s*標題[:：]?\s+(\S.*?)\s*$/.exec(rowTexts[1] || '');
  const time = /^\s*時間[:：]?\s+(\S.*?)\s*$/.exec(rowTexts[2] || '');
  return from && title && time ? { to: from[1], title: title[1], time: time[1] } : null;
}

// 好讀正在讀的那封信；不是在讀信、沒有累積頁 ⇒ null。
export function currentMail(core) {
  const buf = core.buf;
  const lines = (buf && buf.pageLines) || [];
  if (!buf || buf.pageState !== PAGE_STATE.READING || lines.length < 3) return null;
  if (typeof buf.pagerContext !== 'function' || buf.pagerContext() !== 'mail') return null;
  return parseMailHead([0, 1, 2].map((r) => buf.getRowText(r, 0, buf.cols, lines)));
}

// 新的信（不是回信）：收信人自己填，標題在草稿的 title。
export const newMail = (to) => ({ to: to, title: '', time: '', quote: '', fresh: true });

// 站內信的收信人：PTT 的帳號。
export const isMailId = (id) => /^[A-Za-z][0-9A-Za-z]{1,11}$/.test(id);

export const sameMail = (a, b) => !!a && !!b && a.to === b.to && a.title === b.title && a.time === b.time;
