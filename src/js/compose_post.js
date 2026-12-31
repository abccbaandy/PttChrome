// 把「寫文章」頁寫好的一篇發到指定的看板（設計與畫面決策表見 docs/compose-page.md「發到看板」）。
//
// 替使用者走一次 PTT 自己的發文流程，每一步都等畫面真的變成下一張才送下一個鍵：
//   aid_navigation.startBoard（到看板） → ^P → 種類 → 標題 → 編輯器貼內文 → ^X → s → 簽名檔 → 「順利貼出佈告」
// 回文（draft.reply）只有前半不同：startBoard 停在 #AID 那一篇 → y → 回應至看板 → 採用原標題 → 不引用（引言已經在內文裡）。
// 回信（draft.mail）不去任何地方，只從正在讀的那封信出發：y → 採用原標題 → 不引用 → 同一段編輯器 → 「已順利寄出」。
// 新的信（draft.mail.fresh）從哪裡都能出發：到信箱（^Z m）→ ^P → 收信人 → 主題 → 同一段編輯器 → 「已順利寄出」，
// 寄完回到出發的文章／列表（aid_navigation.startResume）。
// 畫面與字樣都出自 upstream mbbsd/bbs.c#do_post_article、mail.c#mail_reply／m_send／mail_ui_send、menu.c#ZA_Select、
// edit.c#write_file／addsignature。
//
// 四條規則：
//   1. **認不出就停，不猜**：每一步只認自己那幾張畫面，其他的（匿名板問 ID、連署板…）停在 PTT 給的畫面、
//      說明停在哪，讓使用者自己接手。逾時不盲送 \f 探路（同長推文）：發文途中的畫面多半是一鍵就生效的提問。
//   2. **成功只認 PTT 自己說的「順利貼出佈告」**（信是「已順利寄出」）：只有真的寫進去之後才印這句。
//   3. 存檔的 s 送出之後沒等到結果（斷線、逾時）⇒ 不知道有沒有發出去，照實說，不可以說「沒發出」讓使用者重發。
//   4. 標題先看輸入欄裡真的是完整的標題才按 Enter（PTT 會默默截掉放不下的）；內文送完先看編輯器的行號對得上才存檔。

import { u2b, textCellWidth, parseStatusRow } from './string_util';
import { stripNonBig5 } from './long_push';
import { parsePostTypes } from './prompt_choices';
import { parseContentDenied, parseVmsgText } from './push_screen';
import { parseActivityAlert, activityAlertHint } from './activity_alert';
import { recordFor } from './reading_record';
import { holdWireWhile, wireLeaseHint } from './wire_lease';
import { disconnectedNow, promptPendingNow, PROMPT_PENDING_HINT } from './serialized_op_gate';
import { BOARD_RE } from './aid_codec';
import { hasOwnText, tooMuchQuote } from './compose_reply';
import { currentMail, isMailId, sameMail } from './compose_mail';
import { footerSelectCaption } from './screen_captions';
import { isMainMenuRow } from './aid_navigation';
import { resumePlanFrom } from './reconnect_resume';
import { i18n } from './i18n';

const KEY_REPLY = 'y';
const KEY_CTRL_P = '\x10';
const KEY_CTRL_X = '\x18';
const KEY_CTRL_Z = '\x1a';
const KEY_LEFT = '\x1b[D';
const KEY_ANY = ' ';

const STEP_TIMEOUT_MS = 6000;
const STEP_HARD_MS = 15000;
// 存檔：CONFIG_SAVE_WAIT 先睡一秒，站方的內容檢查「May take a while」（contentcheck.c）。
const SAVE_TIMEOUT_MS = 45000;

// 標題欄放得下幾格：getdata_buf(…, DISP_TTLEN＝46) ⇒ 含「[種類] 」共 45 格。
export const POST_TITLE_COLS = 45;
// 信的主題欄：getdata(2, 0, "主題：", tmp_title, STRLEN - 20)。
export const MAIL_TITLE_COLS = 59;
// 編輯器一行最多 WRAPMARGIN（511）個位元組，超過會被自動斷行（行數就對不上）。server 內部可能是
// UTF-8（一個中文字 3 bytes）⇒ 用 UTF-8 長度算，留一點餘裕。
export const EDITOR_LINE_BYTES = 480;

const TAB_SPACES = '    ';
const PAUSE_RE = /請按任意鍵繼續|請按 空白鍵 繼續|\[按任意鍵繼續\]/;
const EDITOR_POS_RE = /(\d+):\s*(\d+)\s*$/;

/** @param {string} line */
export function splitLongLine(line) {
  const enc = new TextEncoder();
  if (enc.encode(line).length <= EDITOR_LINE_BYTES) return [line];
  const out = [];
  let cur = '';
  let bytes = 0;
  for (const ch of line) {
    const n = enc.encode(ch).length;
    if (bytes + n > EDITOR_LINE_BYTES) {
      out.push(cur);
      cur = '';
      bytes = 0;
    }
    cur += ch;
    bytes += n;
  }
  out.push(cur);
  return out;
}

// 內文 → PTT 畫得出來的字：換行統一成 \n、Tab 換空白、畫不出來的字濾掉（畫面上已經列給使用者看）。
/** @param {string} text */
export function cleanBody(text) {
  return stripNonBig5(text.replace(/\r\n/g, '\n').replace(/\t/g, TAB_SPACES)).text;
}

// 草稿 → 真的要送的字（純函式）。
export function preparePost(draft) {
  const one = (s) => stripNonBig5(String(s || '').replace(/\s+/g, ' ')).text.trim();
  const body = cleanBody(String(draft.body || '')).replace(/\s+$/, '');
  return {
    board: String(draft.board || '').trim(),
    kind: one(draft.kind).replace(/^\[|\]$/g, ''),
    title: one(draft.title),
    replyAid: (draft.reply && draft.reply.aid) || '',
    lines: body ? body.split('\n').flatMap(splitLongLine) : [],
    ...(draft.mail ? { mail: Object.assign({}, draft.mail, { to: draft.mail.to.trim() }) } : {})
  };
}

// 還不能發的原因（i18n key）；可以發回 null。
export function postProblem(p) {
  if (!p.mail && !BOARD_RE.test(p.board)) return 'compose_needBoard';
  const fresh = !!p.mail && p.mail.fresh;
  if (fresh && !isMailId(p.mail.to)) return 'compose_needTo';
  if (!p.title) return 'compose_needTitle';
  if (!p.lines.length) return 'compose_needBody';
  if (!hasOwnText(p.lines)) return 'compose_needOwnText';
  // 信的引言再多 PTT 也不擋（edit.c#write_file：EDITFLAG_KIND_SENDMAIL 不檢查）。
  if (!p.mail && tooMuchQuote(p.lines)) return 'compose_tooMuchQuote';
  if (fresh) return textCellWidth(p.title) > MAIL_TITLE_COLS ? 'compose_mailTitleTooLong' : null;
  // 回文、回信的標題由 PTT 自己帶（太長也是它截）。
  if (p.replyAid || p.mail) return null;
  if (textCellWidth((p.kind ? '[' + p.kind + '] ' : '') + p.title) > POST_TITLE_COLS) return 'compose_titleTooLong';
  return null;
}

// 種類清單裡是哪一個（畫面上的名稱截到 4 格，bbs.c 的 %4.4s）；沒有回 null。
export function matchPostType(types, kind) {
  const want = kind.toLowerCase();
  if (!want) return null;
  return (
    types.find((t) => t.label.toLowerCase() === want) ||
    types.find((t) => textCellWidth(t.label) === 4 && want.indexOf(t.label.toLowerCase()) === 0) ||
    null
  );
}

// 自己打的種類比清單放得下的 4 格長 ⇒ 清單上可能只有前面這幾個字（matchPostType 會選它，發出去的標題就是它）；
// 不會發生 ⇒ null。發文前的確認框用：那時還沒看到看板的清單，只能說「可能」。
export function shortenedPostType(kind) {
  let head = '';
  for (const c of String(kind || '').trim()) {
    if (textCellWidth(head) >= 4) return textCellWidth(head) === 4 ? head : null;
    head += c;
  }
  return null;
}

// 發文途中的畫面分類（純函式）。f：{ rowTexts, rows, prompt, field, typing, mailList }，
// prompt／field ＝游標所在輸入欄前面的字／欄裡的字（不在輸入欄 ⇒ '' / null），typing ＝打字會進編輯器內文，
// mailList ＝信件列表（term_buf.isMailListScreen）。
export function classifyPostScreen(f) {
  const rows = f.rowTexts;
  const last = rows[f.rows - 1] || '';
  if (f.field === null) {
    if (f.typing) {
      const m = EDITOR_POS_RE.exec(last);
      return {
        kind: 'editor',
        line: m ? Number(m[1]) : 0,
        // 空白的編輯器：第一列是空的游標行，其餘每列畫一個「~」（edit.c#display_textline_internal）。
        blank: rows.slice(0, f.rows - 1).every((t) => /^\s*~?\s*$/.test(t))
      };
    }
    const denied = parseContentDenied(rows, f.rows);
    if (denied) return { kind: 'denied', message: denied };
    const limited = parseActivityAlert(rows, f.rows);
    // 站方要使用者本人看到的通知 ⇒ 不替他按掉（activity_alert.js 檔頭）。
    if (limited) return { kind: 'denied', message: activityAlertHint(limited), keep: true };
    if (f.mailList) return { kind: 'mailList' };
    if (footerSelectCaption(last) === '快速切換') return { kind: 'switch' };
    if (!PAUSE_RE.test(last)) {
      if (parseStatusRow(last)) return { kind: 'pager' };
      if (isMainMenuRow(rows[0])) return { kind: 'mainMenu' };
      // menu.c#maillist 的「(S)end　站內寄信」。
      if (rows.some((t) => /\(S\)end\s+站內寄信/.test(t))) return { kind: 'mailMenu' };
      return { kind: 'other' };
    }
    if (rows.some((t) => t.indexOf('順利貼出佈告') >= 0)) return { kind: 'posted' };
    const msg = parseVmsgText(last);
    if (msg === '信件已寄出') return { kind: 'mailEnd' };
    if (msg === '您沒有來信') return { kind: 'mailEmpty' };
    // mail.c#mail_reply：原因印在上面，底列只說「放棄寄信。」。
    if (msg === '放棄寄信。') return { kind: 'denied', message: (rows[2] || '').trim() || msg };
    return msg ? { kind: 'denied', message: msg } : { kind: 'other' };
  }
  const prompt = f.prompt.trim();
  const types = parsePostTypes(f.prompt);
  if (types) {
    const note = rows.find((t) => t.indexOf('保留給板主使用') >= 0);
    return { kind: 'types', types: types, note: note ? note.trim() : '' };
  }
  // bbs.c#do_generalboardreply、do_reply_title；edit.c#edit_quote_into。
  if (/^▲ 回應至 \(F\)看板 .*\[F\]$/.test(prompt)) return { kind: 'replyTo' };
  if (prompt === '採用原標題[Y/n]?') return { kind: 'replyTitle' };
  if (prompt === '請問要引用原文嗎(Y/N/All/Repost)？[Y]') {
    const to = rows.map((t) => /^收信人: (\S+)/.exec(t)).find(Boolean);
    return { kind: 'quote', to: to ? to[1] : '' };
  }
  // mail.c#m_send：收信人、主題。
  if (prompt === '請輸入使用者代號:' && rows[0].indexOf('站內寄信') >= 0) return { kind: 'mailTo', field: f.field };
  if (prompt === '主題：') {
    const to = rows.map((t) => /^請輸入使用者代號:\s*([0-9A-Za-z]+)/.exec(t)).find(Boolean);
    return { kind: 'mailTitle', field: f.field, to: to ? to[1] : '' };
  }
  if (prompt === '標題：') return { kind: 'title', field: f.field };
  if (prompt === '確定要儲存檔案嗎？' && rows[0].indexOf('檔案處理') >= 0 && /^\s*[[(]S(?:\/V)?[\])]發[文信]/.test(rows[1]))
    return { kind: 'save' };
  if (prompt.indexOf('請選擇簽名檔') === 0) return { kind: 'signature' };
  // mail.c#hold_mail：信真的送出去了才問這一題。
  if (/^已順利寄出，是否自存底稿\(Y\/N\)？\[[YN]\]$/.test(prompt)) return { kind: 'mailed' };
  return { kind: 'ask', prompt: prompt };
}

export function composePostWireHint(s) {
  return s && s.active ? i18n('compose_postBusy') : null;
}

// onProgress(i18nKey)：走到哪一步。
export function ComposePost(core) {
  this._core = core;
  this.active = false;
  this._run = null;
  holdWireWhile(core, 'composePost', () => composePostWireHint(this));
}

ComposePost.prototype = {
  // onEnd({ ok } | { ok: false, message, unsure?, takeover? })：
  //   unsure ＝存檔的鍵送出去了、沒等到結果；takeover ＝停在 PTT 發文途中的畫面，要使用者自己接手。
  start: function(draft, onProgress, onEnd) {
    const p = preparePost(draft);
    const refused = this._refuse(p);
    if (refused) {
      onEnd({ ok: false, message: refused });
      return;
    }
    const run = { post: p, onProgress: onProgress, onEnd: onEnd, inEditor: false, sent: false, bm: null, back: null };
    this._run = run;
    if (p.mail) return p.mail.fresh ? this._driveNewMail() : this._driveMail();
    onProgress('compose_stepBoard');
    const started = this._core.aidNavigation.startBoard(p.board, p.replyAid ? { aid: p.replyAid } : null, (r) => {
      if (this._run !== run) return;
      if (!r.ok) return this._fail(r.error || i18n('compose_failBoard'));
      this._drive();
    });
    if (!started) this._fail(i18n('compose_failBusy'));
  },

  _refuse: function(p) {
    const core = this._core;
    if (this._run) return i18n('compose_postBusy');
    const problem = postProblem(p);
    if (problem) return i18n(problem);
    if (disconnectedNow(core) || !core.reconnectResume?.loggedInThisConnection()) return i18n('compose_needLogin');
    // 人在 PTT 的編輯器裡（自己正在寫）：替他按 ← 出不去，還會移動他的游標。
    if (core.buf.isEditorScreenNow()) return i18n('compose_inEditor');
    if (promptPendingNow(core)) return PROMPT_PENDING_HINT;
    if (p.mail && !p.mail.fresh && !sameMail(currentMail(core), p.mail))
      return i18n('compose_needMailOpen').replace('#to#', () => p.mail.to).replace('#title#', () => p.mail.title);
    return wireLeaseHint(core);
  },

  // 正在讀的就是要回的那封信（_refuse 確認過）：好讀切到原生鏡像，直接按 y。
  _driveMail: function() {
    const run = this._run;
    this.active = true;
    this._core.easyReading._enterFunctionMode();
    run.onProgress('compose_stepMail');
    this._step(KEY_REPLY, ['replyTitle'], () =>
      this._step('\r', ['quote'], (s) => {
        // 檔頭寫的寄件人不一定是 PTT 要回的人（別人轉寄來的信）⇒ 還沒寫任何字就停。
        if (s.to.toLowerCase() !== run.post.mail.to.toLowerCase())
          return this._fail(i18n('compose_failMailTo').replace('#to#', () => s.to), { takeover: true });
        this._openEditor('n\r');
      })
    );
  },

  // 新的信：先記下現在在哪，再去信箱。
  _driveNewMail: function() {
    const run = this._run;
    const core = this._core;
    const buf = core.buf;
    const nav = core.aidNavigation;
    const onMailList = buf.isMailListScreen();
    const inPager = !!parseStatusRow(buf.getRowText(buf.rows - 1, 0, buf.cols));
    // 出發點就是信箱（或正在讀信）⇒ 寄完本來就在信箱，不必回去。
    if (!onMailList && !(inPager && buf.pagerContext() === 'mail')) {
      const bm = recordFor(core).begin('compose-mail');
      const plan = resumePlanFrom(bm, bm.article && nav.currentPostAid ? nav.currentPostAid() : null);
      run.back = plan && Object.assign(plan, { before: '寄信前' });
    }
    this.active = true;
    core.easyReading._enterFunctionMode();
    run.parked = true;
    if (core.listSession) core.listSession.beginExternalNavigation({ fromIdle: true });
    if (core.boardListSession) core.boardListSession.beginExternalNavigation();
    run.onProgress('compose_stepMailbox');
    if (onMailList) return this._askTo(KEY_CTRL_P);
    if (!inPager) return this._toMailbox();
    // ^Z 在文章裡（pmore）沒有作用 ⇒ 先 ← 離開。
    this._step(KEY_LEFT, ['mailList', 'mainMenu', 'other'], (s) => (s.kind === 'mailList' ? this._askTo(KEY_CTRL_P) : this._toMailbox()), {
      // 畫到一半（底列還沒來）不算離開了。
      ok: () => !!buf.getRowText(buf.rows - 1, 0, buf.cols).trim()
    });
  },

  // ^Z「快速切換」→ m 信箱，列表、選單都能用（psb.c#bbs_global_cmds）。信箱是空的進不去（mail.c#m_read）⇒
  // 會停在主功能表，改走「私人信件區」的「站內寄信」。
  _toMailbox: function() {
    this._step(KEY_CTRL_Z, ['switch'], () =>
      this._step('m', ['mailList', 'mailEmpty'], (s) => {
        if (s.kind === 'mailList') return this._askTo(KEY_CTRL_P);
        this._step(KEY_ANY, ['mainMenu'], () => this._step('m\r', ['mailMenu'], () => this._askTo('s\r')));
      })
    );
  },

  _askTo: function(keys) {
    const mail = this._run.post.mail;
    const same = (id) => id.trim().toLowerCase() === mail.to.toLowerCase();
    this._run.onProgress('compose_stepMailForm');
    this._step(keys, ['mailTo'], () =>
      this._step(
        u2b(mail.to),
        ['mailTo'],
        () =>
          this._step('\r', ['mailTitle'], (s) => {
            // 這一欄會自動補完帳號（name.c#usercomplete）⇒ 看 PTT 真的收下的是誰。
            if (!same(s.to)) return this._fail(i18n('compose_failTo'), { takeover: true });
            this._typeTitle(this._run.post.title, this._run.post.title, 'mailTitle');
          }),
        { ok: (s) => same(s.field), failKey: 'compose_failTo' }
      )
    );
  },

  // 已經在目標板的文章列表：接手線路，兩種列表好讀都停泊成原生鏡像（同 aid_navigation._begin）。
  _drive: function() {
    const core = this._core;
    this._run.bm = recordFor(core).begin('compose-post');
    this.active = true;
    // fromIdle：從主功能表過來時列表好讀還沒接管，落地這一幀不停泊的話它會接著排自己的預讀，插進發文的鍵中間。
    if (core.listSession) core.listSession.beginExternalNavigation({ fromIdle: true });
    if (core.boardListSession) core.boardListSession.beginExternalNavigation();
    if (this._run.post.replyAid) {
      this._run.onProgress('compose_stepReply');
      this._step(KEY_REPLY, ['replyTo'], () =>
        this._step('f\r', ['replyTitle'], () => this._step('\r', ['quote'], () => this._openEditor('n\r')))
      );
      return;
    }
    this._run.onProgress('compose_stepForm');
    this._step(KEY_CTRL_P, ['types'], (s) => this._pickType(s));
  },

  _facts: function(facts) {
    const buf = this._core.buf;
    return {
      rowTexts: facts.rowTexts,
      rows: facts.rows,
      prompt: buf.inputPromptText(),
      field: buf.inputFieldText(),
      typing: buf.isEditorTypingNow(),
      mailList: buf.isMailListScreen()
    };
  },

  // 送 keys，等到 kinds 其中一張（ok 另外把關內容）；被 PTT 擋下、問了別的問題 ⇒ 停手。
  _step: function(keys, kinds, done, opts) {
    const o = opts || {};
    const run = this._run;
    this._core.commandQueue.enqueue({
      kind: 'compose-post',
      keys: keys,
      probe: false,
      timeoutMs: o.timeoutMs || STEP_TIMEOUT_MS,
      hardTimeoutMs: o.timeoutMs || STEP_HARD_MS,
      expect: (snapshot, facts) => {
        const s = classifyPostScreen(this._facts(facts));
        if (kinds.indexOf(s.kind) >= 0) return !o.ok || o.ok(s) ? s : false;
        return s.kind === 'denied' || s.kind === 'ask' ? s : false;
      },
      onDone: (s) => {
        if (this._run !== run) return;
        if (kinds.indexOf(s.kind) >= 0) done(s);
        else if (s.kind === 'denied') this._denied(s);
        else {
          // PTT 還在等人回答 ⇒ 確定還沒寫進看板。
          run.sent = false;
          this._fail(i18n('compose_failAsk').replace('#prompt#', () => s.prompt), { takeover: true });
        }
      },
      onFail: () => {
        if (this._run === run) this._fail(i18n(o.failKey || 'compose_failStep'), { takeover: true });
      },
      onFlushed: () => {
        if (this._run === run) this._fail(i18n('compose_failStep'), { takeover: true });
      }
    });
  },

  _pickType: function(s) {
    const p = this._run.post;
    const hit = matchPostType(s.types, p.kind);
    // 不在清單裡的種類自己打在標題前面（PTT 也允許）。
    const typed = (p.kind && !hit ? '[' + p.kind + '] ' : '') + p.title;
    // 「公告」這種保留給板主的，PTT 會留在同一題並印一句說明。
    this._step(
      (hit ? hit.n : '') + '\r',
      ['title', 'types'],
      (next) => {
        if (next.kind === 'types') return this._fail(next.note, { takeover: true });
        this._typeTitle(typed, (next.field ? next.field.trim() + ' ' : '') + typed);
      },
      // 選了種類 ⇒ 標題欄會先帶「[心得] 」：等它畫出來，才知道完整的標題長什麼樣。
      { ok: (next) => (next.kind === 'title' ? !hit || /^\[.+\]$/.test(next.field.trim()) : !!next.note) }
    );
  },

  _typeTitle: function(typed, whole, kind) {
    this._run.title = whole;
    const same = (a, b) => a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();
    this._step(u2b(typed), [kind || 'title'], () => this._openEditor(), {
      ok: (s) => same(s.field, whole),
      failKey: 'compose_failTitle'
    });
  },

  _openEditor: function(keys) {
    this._step(keys || '\r', ['editor'], (s) => {
      this._run.inEditor = true;
      // 這個種類有範本（postsample）：不知道該填在哪裡，不猜。
      if (!s.blank) return this._fail(i18n('compose_failTemplate'), { takeover: true });
      this._typeBody();
    });
  },

  _typeBody: function() {
    const lines = this._run.post.lines;
    this._run.onProgress('compose_stepBody');
    this._step(lines.map((l) => u2b(l)).join('\r'), ['editor'], () => this._openSave(), {
      ok: (s) => s.line === lines.length,
      timeoutMs: STEP_HARD_MS,
      failKey: 'compose_failBody'
    });
  },

  _openSave: function() {
    this._run.onProgress('compose_stepSave');
    this._step(KEY_CTRL_X, ['save'], () => {
      this._run.sent = true;
      const sent = this._run.post.mail ? 'mailed' : 'posted';
      const done = () => (this._run.post.mail ? this._mailed() : this._posted());
      this._step(
        's\r',
        ['signature', sent],
        (s) => {
          if (s.kind === sent) return done();
          // 簽名檔照使用者自己在 PTT 的預設（方括號裡那個）。
          this._step('\r', [sent], done, { timeoutMs: SAVE_TIMEOUT_MS });
        },
        { timeoutMs: SAVE_TIMEOUT_MS }
      );
    });
  },

  // 已經發出去了：收掉「請按任意鍵繼續」回到列表。這一步失敗也不影響結果。
  _posted: function() {
    const run = this._run;
    run.posted = true;
    // 回文的標題由 PTT 帶（草稿裡就是「Re: …」）。
    this._core.myPosts?.notePosted(run.post.board, run.title || run.post.title);
    this._finishing(KEY_ANY, (facts) => facts.kind === 'clean-list', () => this._end({ ok: true }));
  },

  // 已經寄出去了：要不要自存底稿照使用者在 PTT 的預設，再收掉「信件已寄出」回到信箱。
  _mailed: function() {
    this._run.posted = true;
    this._finishing('\r', (facts) => classifyPostScreen(this._facts(facts)).kind === 'mailEnd', () =>
      this._finishing(KEY_ANY, (facts) => classifyPostScreen(this._facts(facts)).kind !== 'mailEnd', () => this._end({ ok: true }))
    );
  },

  // 結果已經確定之後的收尾鍵：等不到也算成功（giveUp 另外給的除外）。
  _finishing: function(keys, landed, next, giveUp) {
    const run = this._run;
    const end = () => this._run === run && (giveUp ? giveUp() : this._end({ ok: true }));
    this._core.commandQueue.enqueue({
      kind: 'compose-post',
      keys: keys,
      probe: false,
      timeoutMs: STEP_TIMEOUT_MS,
      hardTimeoutMs: STEP_HARD_MS,
      expect: (snapshot, facts) => landed(facts),
      onDone: () => this._run === run && next(),
      onFail: end,
      onFlushed: end
    });
  },

  // PTT 明講不行。進編輯器之前擋下來的（沒有發文權限、未達發文限制…）按掉訊息就回到列表；
  // 之後的（edit.c#edit_cmd_enter 的行數上限、存檔時的內容檢查）按掉還在編輯器，內文也在 ⇒ 留給使用者。
  _denied: function(s) {
    const stay = this._run.inEditor || !!s.keep;
    this._run.sent = false;
    // 新的信接著要回到出發的地方 ⇒ 等那句話真的收掉才走。
    if (!stay && this._run.back) {
      const fail = () => this._fail(s.message);
      return this._finishing(KEY_ANY, (facts) => classifyPostScreen(this._facts(facts)).kind !== 'denied', fail, fail);
    }
    if (!stay) this._core.sendMachineBytes(KEY_ANY);
    this._fail(s.message, { takeover: stay });
  },

  _fail: function(message, opts) {
    const run = this._run;
    if (disconnectedNow(this._core)) message = i18n('compose_failDisconnected');
    this._end({
      ok: false,
      message: run.sent ? i18n(run.post.mail ? 'compose_mailUnsure' : 'compose_unsure') : message,
      unsure: run.sent,
      takeover: !!(opts && opts.takeover) && !disconnectedNow(this._core)
    });
  },

  _end: function(result) {
    const run = this._run;
    this._run = null;
    this.active = false;
    if (run.bm) {
      recordFor(this._core).end(run.bm, result.ok ? 'done' : 'fail');
    }
    if (run.bm || run.parked) recordFor(this._core).releaseExternal();
    run.onEnd(result);
    // 停在寄到一半的畫面（takeover）要使用者自己接手 ⇒ 不走開。
    if (run.back && !result.takeover && !disconnectedNow(this._core)) this._core.aidNavigation.startResume(run.back);
  },

  // 斷線（features.js 的 onClose）：佇列會通知在飛的那一步，這裡只收沒有步驟在飛的情況。
  onDisconnect: function() {
    if (!this._run) return;
    if (this._run.posted) this._end({ ok: true });
    else this._fail(i18n('compose_failDisconnected'));
  }
};

export default ComposePost;
