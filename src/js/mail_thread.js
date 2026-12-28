// 「跟某個人的信」頁的控制器（pref enableMailThread，設計見 docs/mail-thread.md；畫面在 components/MailThread）。
//
// 把跟同一個人往來的信照時間排成一串：
//   - 對方寄來的：這次連線在信箱畫面上看過的那幾列；打開讀過的連內文一起列。只放記憶體，斷線、登出就清掉。
//   - 自己寄的：從「寫文章」頁寄出去的（compose_drafts 的 postedAt）。PTT 預設不留底稿，別處寄的列不出來。
// 列出來一個 byte 都不送。使用者點沒打開過的信、按「在信箱找」才送鍵，一次一封、一次一個搜尋。

import { readEffectivePrefs } from './pref_storage';
import { readDrafts } from './compose_drafts';
import { currentMail } from './compose_mail';
import { parseMailRow } from './mail_list';
import { submitBlockedHint, submitSearch, submitSerializedSteps } from './article_search';
import { PAGE_STATE } from './screen_model';
import { i18n } from './i18n';

const SEEN_MAX = 500;
const READ_MAX = 50;
const KEY_LEFT = '\x1b[D';
const FLAG = 'mailThreadInFlight';

const CLOSED = Object.freeze({ open: false, who: '', items: Object.freeze([]) });

const bareTitle = (t) => t.replace(/^(?:(?:Re|Fw):\s*)+/i, '').trim();

// PTT 寫的時間都是台灣時間；自己寄的是這台裝置的時間 ⇒ 換成同一種才排得對（人在國外時差好幾個小時）。
const TAIWAN = 8 * 3600000;
export const mailTime = (text) => Date.parse(text + ' GMT+0800');
const taiwanDay = (year, m, d) => Date.UTC(year, m - 1, d) - TAIWAN;

// 信箱那一列只有月／日 ⇒ 當成最近一次的那一天（明年的 1/2 不會早於今天）。
export function rowDay(date, now) {
  const [m, d] = date.split('/').map(Number);
  const year = new Date(now + TAIWAN).getUTCFullYear();
  const at = taiwanDay(year, m, d);
  return at > now ? taiwanDay(year - 1, m, d) : at;
}

// 讀過的內文：去掉檔頭三列與分隔線、結尾的發信站。
export function mailBody(rows) {
  const text = rows.slice(3).map((r) => r.trimEnd());
  if (/^─{10,}/.test(text[0] || '')) text.shift();
  const end = text.findLastIndex((r) => /^※ 發信站/.test(r));
  if (end >= 0) text.splice(text[end - 1] === '--' ? end - 1 : end);
  return text.join('\n').replace(/^\n+|\s+$/g, '');
}

// 這一列就是讀過的那一封嗎：寄件人、標題（列上放不下會截斷）、哪一天都對得上。
const isSameMail = (row, mail) => {
  const at = new Date(mailTime(mail.time) + TAIWAN);
  const [m, d] = row.date.split('/').map(Number);
  const shown = bareTitle(row.title).replace(/…$/, '');
  return (
    row.author.toLowerCase() === mail.to.toLowerCase() &&
    at.getUTCMonth() + 1 === m &&
    at.getUTCDate() === d &&
    (bareTitle(mail.title) === shown || (shown !== bareTitle(row.title) && bareTitle(mail.title).startsWith(shown)))
  );
};

// 一串：[{ key, mine, at, day, title, text }]，舊的在前。text ＝ null：還沒打開過；day：只知道哪一天（"12/28"），
// 其餘是 null。
export function buildThread(who, { seen, read, drafts, now }) {
  const id = who.toLowerCase();
  const mails = read.filter((r) => r.mail.to.toLowerCase() === id);
  const used = new Set();
  const theirs = seen
    .filter((r) => r.author.toLowerCase() === id)
    .map((r) => {
      const hit = mails.find((x) => !used.has(x) && isSameMail(r, x.mail));
      if (hit) used.add(hit);
      return hit
        ? { key: r.key, mine: false, at: mailTime(hit.mail.time), day: null, title: hit.mail.title, text: mailBody(hit.rows()) }
        : { key: r.key, mine: false, at: rowDay(r.date, now), day: r.date, title: (r.kind === 'reply' ? 'Re: ' : '') + r.title, text: null };
    });
  for (const x of mails)
    if (!used.has(x))
      theirs.push({ key: 'read ' + x.mail.time, mine: false, at: mailTime(x.mail.time), day: null, title: x.mail.title, text: mailBody(x.rows()) });
  const mine = drafts
    .filter((d) => d.postedAt && d.mail && d.mail.to.toLowerCase() === id)
    .map((d) => ({ key: d.id, mine: true, at: d.postedAt, day: null, title: d.title || d.mail.title, text: d.body }));
  return [...theirs, ...mine].sort((a, b) => a.at - b.at);
}

export class MailThread {
  constructor(core, now) {
    this._core = core;
    this._now = now || Date.now;
    this._listeners = new Set();
    this._seen = new Map(); // 看過的信箱列，舊的在前
    this._read = []; // 讀過的信 { mail, lines }，新的在後
    this.state = CLOSED;
    if (core && core.buf && core.buf.addEventListener)
      core.buf.addEventListener('screenSettled', () => this._onSettled(), {
        feature: 'enableMailThread',
        disable: () => this.clear()
      });
  }

  enabled() {
    return !!readEffectivePrefs().enableMailThread;
  }

  onChange(fn) {
    this._listeners.add(fn);
    fn(this.state);
    return () => this._listeners.delete(fn);
  }

  _set(state) {
    this.state = state;
    this._listeners.forEach((fn) => fn(state));
  }

  // 斷線：下一次登入可能是別的帳號。
  clear() {
    this._seen.clear();
    this._read = [];
    this.close();
  }

  // 畫面上的信件列（同一頁裡完全一樣的兩封用第幾次出現分開）。
  _rows() {
    const { buf } = this._core;
    if (!buf.isMailListScreen || !buf.isMailListScreen()) return [];
    const times = new Map();
    const out = [];
    for (let y = 0; y < buf.rows - 1; ++y) {
      const r = parseMailRow(buf.getRowText(y, 0, buf.cols));
      if (!r) continue;
      const same = [r.author, r.date, r.kind, r.title].join('|');
      const n = (times.get(same) || 0) + 1;
      times.set(same, n);
      out.push({ ...r, key: same + '|' + n });
    }
    return out;
  }

  _onSettled() {
    if (!this.enabled()) {
      if (this._seen.size || this._read.length) this.clear();
      return;
    }
    const { buf } = this._core;
    if (buf.pageState === PAGE_STATE.READING) this._noteReading();
    else for (const r of this._rows()) this._note(r);
  }

  _note(r) {
    if (this._seen.has(r.key)) return;
    this._seen.set(r.key, r);
    if (this._seen.size > SEEN_MAX) this._seen.delete(this._seen.keys().next().value);
  }

  // 只記住那幾列，打開這一頁時才轉成文字（列物件不會原地改，見 read_articles.js#_sync）。
  _noteReading() {
    const { buf } = this._core;
    const mail = currentMail(this._core);
    if (!mail) return;
    const last = this._read[this._read.length - 1];
    if (last && last.mail.time === mail.time && last.mail.to === mail.to && last.mail.title === mail.title) {
      last.lines = buf.pageLines;
      return;
    }
    this._read = this._read.filter((x) => x.mail.time !== mail.time || x.mail.to !== mail.to || x.mail.title !== mail.title);
    this._read.push({ mail, lines: buf.pageLines });
    if (this._read.length > READ_MAX) this._read.shift();
  }

  // 正在讀的信、或信箱第 row 列是誰寄的（站內帳號才有）；不是信 ⇒ null。
  targetAt(row) {
    if (!this.enabled()) return null;
    const { buf } = this._core;
    if (buf.pageState === PAGE_STATE.READING) return this.readingTarget();
    if (row == null || !buf.isMailListScreen || !buf.isMailListScreen()) return null;
    const r = parseMailRow(buf.getRowText(row, 0, buf.cols));
    return r && /^[A-Za-z][0-9A-Za-z]{1,11}$/.test(r.author) ? r.author : null;
  }

  readingTarget() {
    const mail = this.enabled() ? currentMail(this._core) : null;
    return mail ? mail.to : null;
  }

  open(who) {
    if (!who || !this.enabled()) return false;
    const { buf } = this._core;
    const read = this._read.map((x) => ({
      mail: x.mail,
      rows: () => x.lines.map((_, i) => buf.getRowText(i, 0, buf.cols, x.lines))
    }));
    const items = buildThread(who, { seen: [...this._seen.values()], read, drafts: readDrafts(), now: this._now() });
    this._set({ open: true, who, items });
    return true;
  }

  close() {
    if (this.state.open) this._set(CLOSED);
  }

  write() {
    const { who } = this.state;
    this.close();
    const page = this._core.composePage;
    return !!page && page.openNewMail(who);
  }

  // 沒打開過的那一封：現在就在信箱畫面上 ⇒ 直接打開；不在 ⇒ 列出這個人的信讓使用者挑。
  openMail(key) {
    const { who } = this.state;
    this.close();
    this._fromMailbox(() => {
      const row = this._rows().find((r) => r.key === key);
      if (!row) return this._find(who);
      const here = () => this._rows().find((r) => r.cursor && r.key === key);
      return submitSerializedSteps(
        this._core,
        [
          // 對到的不是同一封（刪過信，編號變了）就停在那裡，不打開。
          { keys: row.num + '\r', kind: 'mail-thread-jump', fullRepaint: true, expect: () => !!here(), onFail: () => this._hint(i18n('mailThread_moved')) },
          { keys: '\r', kind: 'mail-thread-open', expect: () => this._core.buf.pageState === PAGE_STATE.READING }
        ],
        { flag: FLAG, hint: i18n('mailThread_opening') }
      );
    });
  }

  // PTT 自己的「搜尋作者」：信箱只列出這個人寄來的。
  find() {
    const { who } = this.state;
    this.close();
    this._fromMailbox(() => this._find(who));
  }

  _find(who) {
    return submitSearch(this._core, 'author', who, {
      onFail: () => this._hint(i18n('mailThread_findFailed'))
    });
  }

  // 正在讀信 ⇒ 先 ← 回信箱；已經在信箱就直接做。
  _fromMailbox(then) {
    const core = this._core;
    const go = () => {
      if (!then()) this._hint(submitBlockedHint(core));
    };
    if (core.buf.pageState !== PAGE_STATE.READING) return go();
    if (core.easyReading) core.easyReading._enterFunctionMode();
    const sent = submitSerializedSteps(
      core,
      [
        {
          keys: KEY_LEFT,
          kind: 'mail-thread-leave',
          fullRepaint: true,
          expect: () => core.buf.isMailListScreen(),
          onDone: () => setTimeout(go, 0),
          onFail: () => this._hint(i18n('mailThread_findFailed'))
        }
      ],
      { flag: FLAG, hint: i18n('mailThread_opening') }
    );
    if (!sent) this._hint(submitBlockedHint(core));
  }

  _hint(text) {
    const { view } = this._core;
    if (view && view.flashListHint) view.flashListHint(text, 4000);
  }
}
