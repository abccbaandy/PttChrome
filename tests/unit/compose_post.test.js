// 從「寫文章」頁發到看板（js/compose_post.js、docs/compose-page.md「發到看板」）。
//
// 真的 TermBuf／AnsiParser／CommandQueue，對面是照 upstream 原始碼畫面寫的假 PTT
// （mbbsd/bbs.c#do_post_article、edit.c#write_file／addsignature）。鎖的症狀：
//   1. 每一步等畫面變了才送下一個鍵；整篇送完、只在「順利貼出佈告」之後才說發出去了。
//   2. 標題被截掉、種類有範本、行號對不上、PTT 多問一題 ⇒ 停手，不替使用者回答、不存檔。
//   3. 存檔的鍵送出之後斷線／沒回音 ⇒ 說不確定，不可以說沒發出去。
import { TermBuf } from '../../src/js/term_buf';
import { AnsiParser } from '../../src/js/ansi_parser';
import { CommandQueue } from '../../src/js/command_queue';
import { b2u, u2b } from '../../src/js/string_util';
import {
  ComposePost,
  EDITOR_LINE_BYTES,
  classifyPostScreen,
  matchPostType,
  shortenedPostType,
  postProblem,
  preparePost,
} from '../../src/js/compose_post';
import { serializedOpHint } from '../../src/js/serialized_op_gate';
import { setupI18n, i18n } from '../../src/js/i18n';
import { loadBig5Tables } from './helpers/load_big5_tables';
import replyFx from './fixtures/ptt_src_screens/reply_prompt.json';
import { MAIL_LIST_ROWS } from './fixtures/mail_list_rows';
import { MAIN_MENU_ROWS } from './fixtures/main_menu_rows';

beforeAll(() => {
  setupI18n();
  loadBig5Tables();
});
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const at = (row, text) => `\x1b[${row + 1};1H\x1b[K${text}`;
const CLEAR = '\x1b[m\x1b[2J';
const PAUSE = at(23, '▄▄▄▄ 請按任意鍵繼續 ▄▄▄▄');
// getdata：提示＋反白輸入欄，游標停在已經打的字後面。
const ask = (row, prompt, width, value = '') => {
  const col = u2b(prompt).length + u2b(value).length + 1;
  return `${at(row, prompt)}\x1b[30;47m${value.padEnd(width - u2b(value).length + value.length)}\x1b[m\x1b[${row + 1};${col}H`;
};

// 假 PTT：press(keys) 回這串鍵之後畫出來的東西（unicode ANSI）。opts 換掉某一步。
function fakePtt(opts = {}) {
  let state = 'list';
  let title = '';
  let body = [''];
  const kinds = ['問題', '建議', '討論', '心得'];
  const screens = {
    list: () => CLEAR + at(0, '【板主：sysop】   測試   看板《Test》') + '\x1b[4;1H',
    types: (note) =>
      CLEAR + at(19, '發表文章於【 Test 】 測試 看板') + (note ? at(22, note) : '') +
      ask(21, '種類：' + kinds.map((k, i) => `${i + 1}.${k} `).join('') + '(1-4或不選)', 3),
    title: () => ask(22, '標題：', 46, title),
    editor: () =>
      CLEAR +
      Array.from({ length: 23 }, (_, r) => at(r, r < body.length ? body[r] : '~')).join('') +
      at(23, ` 編輯文章  (^Z/F1)說明 (^P/^G)插入符號/範本 (^X/^Q)離開  ║插入│aipr║${String(body.length).padStart(3)}:  1`) +
      '\x1b[1;1H',
    save: () => CLEAR + at(0, '【 檔案處理 】') + at(1, '[S/V]發文 (T)改標題 (A)放棄 (E)繼續 (R/W/D)讀寫刪暫存檔') + ask(2, '確定要儲存檔案嗎？ ', 2),
    signature: () => CLEAR + ask(0, '請選擇簽名檔 (1-9, 0=不加 x=隨機)[0]: ', 4),
    posted: () => CLEAR + at(2, '順利貼出佈告，這是您的第 5 篇有效文章') + PAUSE,
    ...opts.screens,
  };
  const go = (s, arg) => {
    state = s;
    return screens[s](arg);
  };
  const log = [];
  const press = (raw) => {
    const keys = b2u(raw);
    log.push(keys);
    const o = opts.on && opts.on[state];
    if (o) {
      const r = o(keys, go);
      if (r !== undefined) return r;
    }
    if (state === 'list' && keys === '\x10') return go('types');
    if (state === 'types') {
      const m = /^([1-4]?)\r$/.exec(keys);
      title = m[1] ? `[${kinds[m[1] - 1]}] ` : '';
      return go('title');
    }
    if (state === 'title' && keys !== '\r') {
      title = b2u(u2b(title + keys).slice(0, 45));
      return go('title');
    }
    if (state === 'title') {
      body = opts.template || [''];
      return go('editor');
    }
    if (state === 'editor' && keys === '\x18') return go('save');
    if (state === 'editor') {
      body = keys.split('\r');
      return go('editor');
    }
    if (state === 'save' && keys === 's\r') return go(opts.noSignature ? 'posted' : 'signature');
    if (state === 'signature' && keys === '\r') return go('posted');
    if (state === 'posted') return go('list');
    throw new Error(`假 PTT 在 ${state} 收到沒料到的鍵 ${JSON.stringify(keys)}`);
  };
  return { press, log, text: () => body, title: () => title, state: () => state };
}

function setup(ptt) {
  const buf = new TermBuf(80, 24);
  buf.setView({ update() {}, updateCursorPos() {}, refreshCursorVisibility() {}, applyCursorHighlight() {}, blinkOn: false });
  buf.useMouseBrowsing = false;
  const parser = new AnsiParser(buf);
  const pending = [];
  const show = (ansi) => {
    parser.feed(u2b(ansi));
    buf.notify(); // 全形字的前半格要這一步才認得
    const rowTexts = Array.from({ length: buf.rows }, (_, r) => buf.getRowText(r, 0, buf.cols));
    core.commandQueue.onSettle(null, {
      rowTexts,
      rows: buf.rows,
      curY: buf.cur_y,
      kind: rowTexts[0].includes('看板《') ? 'clean-list' : 'transient',
    });
  };
  const core = {
    buf,
    connected: true,
    isConnected: () => core.connected,
    reconnectResume: { loggedInThisConnection: () => core.loggedIn !== false },
    listSession: { beginExternalNavigation: vi.fn(), endExternalNavigation: vi.fn() },
    aidNavigation: {
      startBoard: vi.fn((board, opts, onEnd) => {
        core.landBoard = onEnd;
        return true;
      }),
    },
    sendMachineBytes: vi.fn(),
  };
  core.commandQueue = new CommandQueue({ send: (keys) => pending.push(keys) });
  const post = new ComposePost(core);
  const run = (draft) => {
    const steps = [];
    const onEnd = vi.fn();
    if (!draft?.mail) parser.feed(u2b(at(0, '【主功能表】')));
    post.start({ board: 'Test', kind: '心得', title: '洗冷氣', body: '第一行\n\n第三行', ...draft }, (k) => steps.push(k), onEnd);
    if (core.landBoard) {
      parser.feed(u2b(at(0, '看板《Test》')));
      core.landBoard({ ok: true });
    }
    // 一次只會有一條命令在飛：收鍵 → 假 PTT 畫面 → 判讀 → 下一條。
    for (let i = 0; i < 40 && pending.length; ++i) {
      expect(pending).toHaveLength(1);
      const out = ptt.press(pending.shift());
      if (out !== null) show(out);
    }
    return { onEnd, steps, result: () => onEnd.mock.calls[0] && onEnd.mock.calls[0][0] };
  };
  return { core, post, run, show };
}

describe('preparePost／postProblem', () => {
  const draft = { board: ' Test ', kind: '[心得]', title: ' 標題😀 ', body: '一\t二\r\n三\n\n\n' };
  test('濾掉畫不出來的字、Tab 換空白、去掉結尾空行', () => {
    expect(preparePost(draft)).toEqual({ board: 'Test', kind: '心得', title: '標題', replyAid: '', lines: ['一    二', '三'] });
  });
  test('超過編輯器一行上限的長行先斷開，字一個不少', () => {
    const long = '字'.repeat(400);
    const { lines } = preparePost({ ...draft, body: long });
    expect(lines.join('')).toBe(long);
    expect(lines.length).toBeGreaterThan(1);
    for (const l of lines) expect(new TextEncoder().encode(l).length).toBeLessThanOrEqual(EDITOR_LINE_BYTES);
  });
  test('不換行空白這類別的空白變成一般空白，字不會黏在一起；行分隔字元算換行', () => {
    const body = 'hello\u00a0world\n\u2003縮排\u202f1\u2009000\u2028下一行\ufeff';
    expect(preparePost({ ...draft, body }).lines).toEqual(['hello world', ' 縮排 1 000', '下一行']);
  });
  test('缺看板、標題、內文、標題太長各有說法', () => {
    const ok = preparePost(draft);
    expect(postProblem(ok)).toBe(null);
    expect(postProblem({ ...ok, board: '測試' })).toBe('compose_needBoard');
    expect(postProblem({ ...ok, title: '' })).toBe('compose_needTitle');
    expect(postProblem({ ...ok, lines: [] })).toBe('compose_needBody');
    expect(postProblem({ ...ok, title: '長'.repeat(19) })).toBe(null);
    expect(postProblem({ ...ok, title: '長'.repeat(20) })).toBe('compose_titleTooLong');
  });
  test('種類：整個名稱相同，或畫面上被截成 4 格', () => {
    const types = [{ n: 1, label: '問題' }, { n: 2, label: 'Vtub' }];
    expect(matchPostType(types, '問題').n).toBe(1);
    expect(matchPostType(types, 'vtuber').n).toBe(2);
    expect(matchPostType(types, '問')).toBe(null);
    expect(matchPostType(types, '')).toBe(null);
  });
  test('自己打的種類超過 4 格 ⇒ 說得出清單上可能只剩哪幾個字；跟 matchPostType 選到的同一個', () => {
    expect(shortenedPostType('心得分享')).toBe('心得');
    expect(shortenedPostType('vtuber')).toBe('vtub');
    expect(matchPostType([{ n: 4, label: '心得' }], '心得分享').label).toBe(shortenedPostType('心得分享'));
    for (const kind of ['', undefined, '心得', 'abcd', 'a心得文']) expect(shortenedPostType(kind)).toBe(null);
  });
});

test('走完整段：種類、標題、內文、存檔、簽名檔；看到「順利貼出佈告」才算成功', () => {
  const ptt = fakePtt();
  const { run, core, post } = setup(ptt);
  const r = run();
  expect(r.result()).toEqual({ ok: true });
  expect(ptt.log).toEqual(['\x10', '4\r', '洗冷氣', '\r', '第一行\r\r第三行', '\x18', 's\r', '\r', ' ']);
  expect(ptt.title()).toBe('[心得] 洗冷氣');
  expect(r.steps).toEqual(['compose_stepBoard', 'compose_stepForm', 'compose_stepBody', 'compose_stepSave']);
  expect(core.aidNavigation.startBoard.mock.calls[0][0]).toBe('Test');
  expect(core.listSession.beginExternalNavigation).toHaveBeenCalledWith({ fromIdle: true });
  expect(core.listSession.endExternalNavigation).toHaveBeenCalled();
  expect(post.active).toBe(false);
  expect(serializedOpHint(core)).toBe(null);
});

test('看到「順利貼出佈告」當下記進「我發過的文章」，標題是 PTT 收下的那個；沒發成不記', () => {
  const posted = (ptt, draft) => {
    const s = setup(ptt);
    s.core.myPosts = { notePosted: vi.fn() };
    s.run(draft);
    return s.core.myPosts.notePosted.mock.calls;
  };
  expect(posted(fakePtt())).toEqual([['Test', '[心得] 洗冷氣']]);
  expect(posted(fakePtt(), { kind: '開箱' })).toEqual([['Test', '[開箱] 洗冷氣']]);
  expect(posted(fakePtt({ template: ['範本'] }))).toEqual([]);
});

test('沒選種類、清單裡沒有的種類、沒設簽名檔都走得完', () => {
  let ptt = fakePtt({ noSignature: true });
  expect(setup(ptt).run({ kind: '' }).result()).toEqual({ ok: true });
  expect(ptt.title()).toBe('洗冷氣');
  ptt = fakePtt();
  expect(setup(ptt).run({ kind: '開箱' }).result()).toEqual({ ok: true });
  expect(ptt.log[1]).toBe('\r');
  expect(ptt.title()).toBe('[開箱] 洗冷氣');
});

test('不能發：還沒登入、斷線、人在編輯器、填得不夠 ⇒ 一個鍵都不送', () => {
  const cases = [
    [(c) => (c.loggedIn = false), {}, 'compose_needLogin'],
    [(c) => (c.connected = false), {}, 'compose_needLogin'],
    [(c) => (c.buf.isEditorScreenNow = () => true), {}, 'compose_inEditor'],
    [() => {}, { body: ' ' }, 'compose_needBody'],
  ];
  for (const [prep, draft, key] of cases) {
    const ptt = fakePtt();
    const s = setup(ptt);
    prep(s.core);
    const r = s.run(draft);
    expect(r.result()).toEqual({ ok: false, message: i18n(key) });
    expect(ptt.log).toEqual([]);
    expect(s.core.aidNavigation.startBoard).not.toHaveBeenCalled();
  }
});

test('沒有發文權限 ⇒ 把 PTT 的話給使用者，按掉訊息', () => {
  const ptt = fakePtt({
    on: { list: () => at(23, ' ◆ 無法發文: 未達看板發文限制                      [按任意鍵繼續]') },
  });
  const { run, core } = setup(ptt);
  expect(run().result()).toEqual({ ok: false, message: '無法發文: 未達看板發文限制', unsure: false, takeover: false });
  expect(core.sendMachineBytes).toHaveBeenCalledWith(' ');
});

test('種類保留給板主 ⇒ 停手，不替使用者改成別的', () => {
  const ptt = fakePtt({ on: { types: (k, go) => go('types', '抱歉，[公告] 保留給板主使用。') } });
  const r = setup(ptt).run().result();
  expect(r).toMatchObject({ ok: false, takeover: true });
  expect(r.message).toContain('保留給板主使用');
  expect(ptt.log).toHaveLength(2);
});

test('標題被 PTT 截掉 ⇒ 不按 Enter', () => {
  const ptt = fakePtt({ on: { title: (k) => ask(22, '標題：', 46, '[心得] 洗') } });
  const s = setup(ptt);
  const r = s.run();
  expect(r.onEnd).not.toHaveBeenCalled();
  vi.advanceTimersByTime(60000);
  expect(r.result()).toMatchObject({ ok: false, message: i18n('compose_failTitle'), takeover: true });
  expect(ptt.log.at(-1)).toBe('洗冷氣');
});

test('這個種類有範本 ⇒ 不把內文塞進範本裡', () => {
  const ptt = fakePtt({ template: ['1. 廠牌：', '2. 心得：'] });
  expect(setup(ptt).run().result()).toMatchObject({ message: i18n('compose_failTemplate'), takeover: true, unsure: false });
  expect(ptt.state()).toBe('editor');
  expect(ptt.log.at(-1)).toBe('\r');
});

test('編輯器的行號對不上 ⇒ 不存檔', () => {
  let ptt;
  const o = { on: { editor: (k, go) => (k === '\x18' ? undefined : go('editor')) } };
  ptt = fakePtt(o);
  const r = setup(ptt).run();
  vi.advanceTimersByTime(60000);
  expect(r.result()).toMatchObject({ message: i18n('compose_failBody'), takeover: true, unsure: false });
  expect(ptt.log).not.toContain('\x18');
});

test('放內文時 PTT 跳出訊息（行數到上限）⇒ 人還在編輯器裡：不替他按掉，說要自己接手', () => {
  const ptt = fakePtt({ on: { editor: () => at(23, ' ◆ 已到達最大行數限制。                      [按任意鍵繼續]') } });
  const { run, core } = setup(ptt);
  expect(run().result()).toEqual({ ok: false, message: '已到達最大行數限制。', unsure: false, takeover: true });
  expect(core.sendMachineBytes).not.toHaveBeenCalled();
  expect(ptt.log).not.toContain('\x18');
});

test('匿名板存檔時問 ID ⇒ 停在那一題讓使用者自己答；確定還沒發出去', () => {
  const prompt = '請輸入你想用的ID，也可直接按[Enter]或[r]或[R]使用原ID：';
  const ptt = fakePtt({ on: { save: () => at(2, '') + ask(3, prompt, 13) } });
  const r = setup(ptt).run().result();
  expect(r).toMatchObject({ ok: false, unsure: false, takeover: true });
  expect(r.message).toContain('使用原ID');
});

// mail.c#mail_reply → mail_ui_send → edit.c → hold_mail → mail_ui_send_result
describe('回信', () => {
  const mail = { to: 'bob', title: 'Re: 週末', time: 'Sun Dec 27 14:00:00 2026', quote: '' };
  const draft = { board: '', kind: '', title: 'Re: 週末', body: '好啊', mail };
  const MAIL =
    CLEAR + at(0, ' 作者  bob (鮑伯)') + at(1, ' 標題  Re: 週末') + at(2, ' 時間  Sun Dec 27 14:00:00 2026') + at(4, '一起去嗎') +
    at(23, '  瀏覽 第 1/1 頁 (100%)  目前顯示: 第 01~06 行   (y)回信 (h)說明 (←)離開 ');
  const vmsg = (t) => at(23, ` ◆ ${t}                      [按任意鍵繼續]`);
  const mailPtt = (over, to = 'bob') =>
    fakePtt({
      screens: {
        replyTitle: () => CLEAR + at(0, '【回  信】') + at(3, '原標題: Re: 週末') + ask(4, '採用原標題[Y/n]? ', 3),
        quote: () => at(5, '收信人: ' + to) + at(6, '標  題: Re: 週末') + ask(22, '請問要引用原文嗎(Y/N/All/Repost)？[Y] ', 3),
        save: () =>
          CLEAR + at(0, '【 檔案處理 】') + at(1, '[S/V]發信 (T)改標題 (A)放棄 (E)繼續 (R/W/D)讀寫刪暫存檔') +
          at(4, '注意：您即將 寄出 私人信件') + ask(2, '確定要儲存檔案嗎？ ', 2),
        mailed: () => CLEAR + ask(22, '已順利寄出，是否自存底稿(Y/N)？[N] ', 3),
        mailEnd: () => CLEAR + vmsg('信件已寄出'),
        mailbox: () => CLEAR + at(0, '【郵件選單】') + '\x1b[4;1H',
      },
      on: {
        list: (k, go) => (k === 'y' ? go('replyTitle') : undefined),
        replyTitle: (k, go) => (k === '\r' ? go('quote') : undefined),
        quote: (k, go) => (k === 'n\r' ? go('editor') : undefined),
        save: (k, go) => (k === 's\r' ? go('mailed') : undefined),
        mailed: (k, go) => (k === '\r' ? go('mailEnd') : undefined),
        mailEnd: (k, go) => (k === ' ' ? go('mailbox') : undefined),
        ...over,
      },
    });
  const reading = (ptt, screen = MAIL) => {
    const s = setup(ptt);
    s.core.easyReading = { _enterFunctionMode: vi.fn() };
    s.show(screen);
    s.core.buf.pageState = 3;
    s.core.buf.pageLines = s.core.buf.lines.slice();
    return s;
  };

  test('從正在讀的那封信出發，不換看板；看到「已順利寄出」才算成功，底稿照使用者的預設', () => {
    const ptt = mailPtt();
    const s = reading(ptt);
    const r = s.run(draft);
    expect(r.result()).toEqual({ ok: true });
    expect(ptt.log).toEqual(['y', '\r', 'n\r', '好啊', '\x18', 's\r', '\r', ' ']);
    expect(ptt.state()).toBe('mailbox');
    expect(s.core.easyReading._enterFunctionMode).toHaveBeenCalled();
    expect(s.core.aidNavigation.startBoard).not.toHaveBeenCalled();
    expect(s.post.active).toBe(false);
  });

  test('有設簽名檔也走得完', () => {
    const ptt = mailPtt({ save: (k, go) => go('signature'), signature: (k, go) => go('mailed') });
    expect(reading(ptt).run(draft).result()).toEqual({ ok: true });
  });

  test('現在讀的不是那封信（別封、沒在讀信、轉寄來的文章）⇒ 一個鍵都不送', () => {
    const screens = [
      MAIL.replace('14:00:00', '14:00:01'),
      MAIL.replace('bob (鮑伯)', 'amy (艾咪)'),
      MAIL.replace('(y)回信', '(y)回應'),
      MAIL.replace('bob (鮑伯)', 'bob (鮑伯)              看板  Test'),
    ];
    for (const screen of screens) {
      const ptt = mailPtt();
      const r = reading(ptt, screen).run(draft).result();
      expect(r.ok).toBe(false);
      expect(r.message).toContain('bob');
      expect(ptt.log).toEqual([]);
    }
  });

  test('PTT 要回的人跟信上寫的不一樣（別人轉寄來的信）⇒ 還沒寫字就停', () => {
    const ptt = mailPtt({}, 'carol');
    const r = reading(ptt).run(draft).result();
    expect(r).toMatchObject({ ok: false, takeover: true, unsure: false });
    expect(r.message).toContain('carol');
    expect(ptt.log).toEqual(['y', '\r']);
  });

  test('免費封數用完要付錢 ⇒ 停在那一題讓使用者自己答，不替他花錢', () => {
    const fee = '今日免費額度(225封)已滿，寄此封信需 5 Ptt幣，確定繼續？[y/N] ';
    const ptt = mailPtt({ replyTitle: () => ask(22, fee, 3) });
    const r = reading(ptt).run(draft).result();
    expect(r).toMatchObject({ ok: false, takeover: true, unsure: false });
    expect(r.message).toContain('需 5 Ptt幣');
    expect(ptt.log).toEqual(['y', '\r']);
  });

  test('PTT 說不能寄 ⇒ 把原因給使用者，按掉訊息', () => {
    const cases = [
      [() => CLEAR + vmsg('無法回信。'), '無法回信。'],
      [() => CLEAR + at(2, '已找不到此使用者。') + vmsg('放棄寄信。'), '已找不到此使用者。'],
      [() => CLEAR + vmsg('使用者 [bob] 信箱已滿，無法收信'), '使用者 [bob] 信箱已滿，無法收信'],
    ];
    for (const [list, message] of cases) {
      const s = reading(mailPtt({ list }));
      expect(s.run(draft).result()).toEqual({ ok: false, message, unsure: false, takeover: false });
      expect(s.core.sendMachineBytes).toHaveBeenCalledWith(' ');
    }
  });

  test('按了寄出之後沒回音 ⇒ 說不確定，不可以說沒寄出', () => {
    const ptt = mailPtt({ save: (k) => (k === 's\r' ? null : undefined) });
    const r = reading(ptt).run(draft);
    vi.advanceTimersByTime(120000);
    expect(r.result()).toMatchObject({ ok: false, unsure: true, message: i18n('compose_mailUnsure') });
  });
});

// menu.c#ZA_Select → mail.c#m_read → m_send → mail_ui_send（docs/compose-page.md「寫一封新的信」）
describe('寫一封新的信', () => {
  const mail = { to: 'bob', title: '', time: '', quote: '', fresh: true };
  const draft = { board: '', kind: '', title: '週末', body: '一起去海邊嗎', mail };
  const vmsg = (t) => at(23, ` ◆ ${t}                      [按任意鍵繼續]`);
  const all = (rows) => CLEAR + rows.map((t, r) => at(r, t)).join('');
  const LIST = CLEAR + at(0, '【板主：sysop】   測試   看板《Test》') + at(23, ' 文章選讀  (y)回應(X)推文 ');
  const ARTICLE =
    CLEAR + at(0, ' 作者  amy (艾咪)                 看板  Test') + at(1, ' 標題  [心得] 洗冷氣') + at(4, '內文') +
    at(23, '  瀏覽 第 1/1 頁 (100%)  目前顯示: 第 01~06 行  (y)回應(X/%)推文(h)說明(←)離開 ');
  // from：出發時停在哪；o.empty ＝信箱是空的；o.to(k) ＝按下 Enter 之後 PTT 真的收下的帳號。
  const newMailPtt = (from, o = {}) => {
    let to = '';
    let title = '';
    const head = (rest) => CLEAR + at(0, '【 站內寄信 】') + rest;
    const ptt = fakePtt({
      screens: {
        behind: () => LIST,
        za: () => at(23, ' 快速切換  (b)文章列表 (c)分類 (t)熱門 (f)我的最愛 (m)信箱 (←)離開 '),
        mailbox: () => all(MAIL_LIST_ROWS),
        empty: () => vmsg('您沒有來信'),
        mainMenu: () => all(MAIN_MENU_ROWS),
        mailMenu: () => CLEAR + at(0, '【電子郵件】') + at(14, '                     > (S)end          站內寄信'),
        mailTo: () => head(ask(1, '請輸入使用者代號: ', 13, to)),
        mailTitle: () =>
          head(at(1, `請輸入使用者代號: ${o.to || to}《個人名片》${to} 目前沒有名片`) + ask(2, '主題：', 60, title)),
        save: () =>
          CLEAR + at(0, '【 檔案處理 】') + at(1, '[S/V]發信 (T)改標題 (A)放棄 (E)繼續 (R/W/D)讀寫刪暫存檔') +
          ask(2, '確定要儲存檔案嗎？ ', 2),
        mailed: () => CLEAR + ask(22, '已順利寄出，是否自存底稿(Y/N)？[N] ', 3),
        mailEnd: () => CLEAR + vmsg('信件已寄出'),
      },
      on: {
        list: (k, go) => {
          if (from === 'mailbox') return k === '\x10' ? go('mailTo') : undefined;
          if (from === 'article') return k === '\x1b[D' ? go('behind') : undefined;
          return k === '\x1a' ? go('za') : undefined;
        },
        behind: (k, go) => (k === '\x1a' ? go('za') : undefined),
        za: (k, go) => (k === 'm' ? go(o.empty ? 'empty' : 'mailbox') : undefined),
        empty: (k, go) => (k === ' ' ? go('mainMenu') : undefined),
        mainMenu: (k, go) => (k === 'm\r' ? go('mailMenu') : undefined),
        mailMenu: (k, go) => (k === 's\r' ? go('mailTo') : undefined),
        mailbox: (k, go) => (k === '\x10' ? go('mailTo') : undefined),
        mailTo: (k, go) => {
          if (k === '\r') return o.refuse ? CLEAR + vmsg(o.refuse) : go('mailTitle');
          if (o.refuse && k === ' ') return go('mailbox');
          to += k;
          return go('mailTo');
        },
        mailTitle: (k, go) => {
          if (k === '\r') return go('editor');
          title += o.cut ? k.slice(0, o.cut) : k;
          return go('mailTitle');
        },
        save: (k, go) => (k === 's\r' ? go('mailed') : undefined),
        mailed: (k, go) => (k === '\r' ? go('mailEnd') : undefined),
        mailEnd: (k, go) => (k === ' ' ? go('mailbox') : undefined),
      },
    });
    const s = setup(ptt);
    s.core.easyReading = { _enterFunctionMode: vi.fn() };
    Object.assign(s.core.aidNavigation, { startResume: vi.fn(() => true), currentPostAid: () => ({ board: 'Test', aid: '1abcDEFG' }) });
    s.show(from === 'mailbox' ? all(MAIL_LIST_ROWS) : from === 'article' ? ARTICLE : from === 'mainMenu' ? all(MAIN_MENU_ROWS) : LIST);
    // 閱讀紀錄（量真的好讀畫面，守在 reading_record.test.js）：這裡只看領了哪一張、之後交給誰。
    const pos = { board: 'Test', lineIndex: 12, atBottom: false };
    s.core.readingRecord = {
      begin: vi.fn((feature) => ({ feature, article: from === 'article' ? pos : null, list: from === 'list' ? { board: '看板《Test》', mode: 'plain', cursorNum: 7 } : null })),
      end: vi.fn(),
      releaseExternal: vi.fn(),
    };
    return { ...s, ptt };
  };
  const TAIL = ['一起去海邊嗎', '\x18', 's\r', '\r', ' '];
  const FORM = ['bob', '\r', '週末', '\r'];

  test('在信箱：直接 ^P，寄完停在信箱，不去別的地方', () => {
    const s = newMailPtt('mailbox');
    const r = s.run(draft);
    expect(r.result()).toEqual({ ok: true });
    expect(s.ptt.log).toEqual(['\x10', ...FORM, ...TAIL]);
    expect(s.core.readingRecord.begin).not.toHaveBeenCalled();
    expect(s.core.aidNavigation.startResume).not.toHaveBeenCalled();
    expect(s.core.readingRecord.releaseExternal).toHaveBeenCalled();
  });

  test('在文章裡：← 離開 → ^Z m 到信箱；寄完回到那一篇', () => {
    const s = newMailPtt('article');
    expect(s.run(draft).result()).toEqual({ ok: true });
    expect(s.ptt.log).toEqual(['\x1b[D', '\x1a', 'm', '\x10', ...FORM, ...TAIL]);
    expect(s.core.listSession.beginExternalNavigation).toHaveBeenCalledWith({ fromIdle: true });
    expect(s.core.aidNavigation.startResume).toHaveBeenCalledTimes(1);
    expect(s.core.aidNavigation.startResume.mock.calls[0][0]).toMatchObject({
      kind: 'article', board: 'Test', aid: '1abcDEFG', before: '寄信前', bookmark: { feature: 'compose-mail' },
    });
  });

  test('信箱是空的（^Z m 進不去）⇒ 改走主功能表的「站內寄信」', () => {
    const s = newMailPtt('mainMenu', { empty: true });
    expect(s.run(draft).result()).toEqual({ ok: true });
    expect(s.ptt.log).toEqual(['\x1a', 'm', ' ', 'm\r', 's\r', ...FORM, ...TAIL]);
    expect(s.core.aidNavigation.startResume).not.toHaveBeenCalled(); // 主功能表沒有可以回的位置
  });

  test('PTT 說不能寄給這個人 ⇒ 按掉、把那句話給使用者，回到出發的地方', () => {
    const s = newMailPtt('article', { refuse: '這裡沒有這個人啦！' });
    const r = s.run(draft).result();
    expect(r).toEqual({ ok: false, message: '這裡沒有這個人啦！', unsure: false, takeover: false });
    expect(s.ptt.log.at(-1)).toBe(' ');
    expect(s.core.sendMachineBytes).not.toHaveBeenCalled();
    expect(s.core.aidNavigation.startResume).toHaveBeenCalledTimes(1);
  });

  test('PTT 收下的不是這個人 ⇒ 還沒寫字就停，留給使用者，不走開', () => {
    const s = newMailPtt('article', { to: 'bobby' });
    expect(s.run(draft).result()).toMatchObject({ ok: false, takeover: true, unsure: false, message: i18n('compose_failTo') });
    expect(s.ptt.log.at(-1)).toBe('\r');
    expect(s.core.aidNavigation.startResume).not.toHaveBeenCalled();
  });

  test('標題被截掉 ⇒ 不按 Enter', () => {
    const s = newMailPtt('mailbox', { cut: 1 });
    const r = s.run(draft);
    vi.advanceTimersByTime(60000);
    expect(r.result()).toMatchObject({ ok: false, takeover: true, message: i18n('compose_failTitle') });
    expect(s.ptt.log.at(-1)).toBe('週末');
  });

  test('收信人、標題不對 ⇒ 一個鍵都不送', () => {
    const cases = [
      [{ mail: { ...mail, to: '' } }, 'compose_needTo'],
      [{ mail: { ...mail, to: 'foo@example.com' } }, 'compose_needTo'],
      [{ title: ' ' }, 'compose_needTitle'],
      [{ title: '長'.repeat(30) }, 'compose_mailTitleTooLong'],
    ];
    for (const [over, key] of cases) {
      const s = newMailPtt('mailbox');
      expect(s.run({ ...draft, ...over }).result()).toMatchObject({ ok: false, message: i18n(key) });
      expect(s.ptt.log).toEqual([]);
    }
    expect(postProblem(preparePost({ ...draft, title: '長'.repeat(29) }))).toBe(null);
  });
});

describe('回文', () => {
  const reply = { kind: '', title: 'Re: [心得] 洗冷氣', body: '※ 引述《a》之銘言：\n: 原文\n\n我的回應', reply: { aid: '1abcDEFG', quote: '' } };
  const toBoard = '▲ 回應至 (F)看板 (M)作者信箱 (B)二者皆是 (Q)取消？[F] ';
  const replyPtt = (over) =>
    fakePtt({
      screens: {
        replyTo: () => ask(22, toBoard, 3),
        replyTitle: () => CLEAR + at(19, '發表文章於【 Test 】 測試 看板') + at(20, '原標題: Re: [心得] 洗冷氣') + ask(21, '採用原標題[Y/n]? ', 3),
        quote: () => ask(22, '請問要引用原文嗎(Y/N/All/Repost)？[Y] ', 3),
      },
      on: {
        list: (k, go) => (k === 'y' ? go('replyTo') : undefined),
        replyTo: (k, go) => (k === 'f\r' ? go('replyTitle') : undefined),
        replyTitle: (k, go) => (k === '\r' ? go('quote') : undefined),
        quote: (k, go) => (k === 'n\r' ? go('editor') : undefined),
        ...over,
      },
    });

  test('停在那一篇按 y：回看板、用原標題、不再引用一次，接著照發文的後半段', () => {
    const ptt = replyPtt();
    const { run, core } = setup(ptt);
    const r = run(reply);
    expect(r.result()).toEqual({ ok: true });
    expect(core.aidNavigation.startBoard.mock.calls[0].slice(0, 2)).toEqual(['Test', { aid: '1abcDEFG' }]);
    expect(ptt.log).toEqual(['y', 'f\r', '\r', 'n\r', '※ 引述《a》之銘言：\r: 原文\r\r我的回應', '\x18', 's\r', '\r', ' ']);
    expect(r.steps[1]).toBe('compose_stepReply');
  });

  test('upstream 原始碼畫的「回應至」認得出來', () => {
    const { core } = setup(replyPtt());
    const parser = new AnsiParser(core.buf);
    for (const f of replyFx.frames) {
      parser.feed(f.bytes);
      core.buf.notify();
    }
    const rowTexts = Array.from({ length: 24 }, (_, r) => core.buf.getRowText(r, 0, 80));
    expect(classifyPostScreen({ rowTexts, rows: 24, prompt: core.buf.inputPromptText(), field: core.buf.inputFieldText(), typing: false }).kind).toBe('replyTo');
  });

  test('不能回看板、這個板不開放回文 ⇒ 停在那一題，不替使用者改寄信', () => {
    for (const q of ['▲ 無法回應至看板。 改回應至 (M)作者信箱 (Q)取消？[Q] ', '很抱歉, 本板不開放回覆文章，要改回信給作者嗎？ [y/N]: ']) {
      const ptt = replyPtt({ list: () => ask(22, q, 3) });
      const r = setup(ptt).run(reply).result();
      expect(r).toMatchObject({ ok: false, unsure: false, takeover: true });
      expect(r.message).toContain(q.trim());
      expect(ptt.log).toEqual(['y']);
    }
  });

  test('只有引言、引言太多 ⇒ 一個鍵都不送；標題太長不擋（PTT 自己帶）', () => {
    const many = Array.from({ length: 20 }, (_, i) => ': ' + i).join('\n');
    expect(postProblem(preparePost({ ...reply, board: 'Test', body: ': 原文' }))).toBe('compose_needOwnText');
    expect(postProblem(preparePost({ ...reply, board: 'Test', body: many + '\n一行' }))).toBe('compose_tooMuchQuote');
    expect(postProblem(preparePost({ ...reply, board: 'Test', title: 'Re: ' + '長'.repeat(30) }))).toBe(null);
  });
});

test('內容檢查擋下 ⇒ 給理由，內文留在 PTT 的編輯器裡', () => {
  const ptt = fakePtt({
    on: { signature: () => CLEAR + at(0, ' 內容檢查   未送出 ') + at(2, '  含有不允許的網址') + PAUSE },
  });
  const { run, core } = setup(ptt);
  expect(run().result()).toEqual({
    ok: false,
    message: '內容檢查未送出：含有不允許的網址',
    unsure: false,
    takeover: true,
  });
  expect(core.sendMachineBytes).not.toHaveBeenCalled();
});

test('存檔的鍵送出之後沒回音或斷線 ⇒ 說不確定；之前斷線 ⇒ 說連線中斷', () => {
  const silent = { on: { save: () => null } };
  let s = setup(fakePtt(silent));
  let r = s.run();
  vi.advanceTimersByTime(100000);
  expect(r.result()).toMatchObject({ ok: false, unsure: true, message: i18n('compose_unsure') });

  s = setup(fakePtt(silent));
  r = s.run();
  s.core.connected = false;
  s.post.onDisconnect();
  expect(r.result()).toMatchObject({ unsure: true, takeover: false });
  vi.advanceTimersByTime(100000);
  expect(r.onEnd).toHaveBeenCalledTimes(1);

  s = setup(fakePtt({ on: { title: () => null } }));
  r = s.run();
  expect(serializedOpHint(s.core)).toBe(i18n('compose_postBusy'));
  s.core.connected = false;
  s.post.onDisconnect();
  expect(r.result()).toMatchObject({ unsure: false, message: i18n('compose_failDisconnected') });
});

test('PTT 已經說「順利貼出佈告」之後才斷線 ⇒ 還是發出去了，不說不確定', () => {
  const { run, core, post } = setup(fakePtt({ on: { posted: () => null } }));
  const r = run();
  expect(r.onEnd).not.toHaveBeenCalled();
  core.connected = false;
  post.onDisconnect();
  expect(r.result()).toEqual({ ok: true });
});

test('文章列表裡剛好有「順利貼出佈告」的標題，不算發文成功', () => {
  const rowTexts = Array.from({ length: 24 }, () => '');
  rowTexts[5] = '   123 + 12/24 someone   □ 順利貼出佈告是什麼意思';
  rowTexts[23] = ' 文章選讀  (y)回應(X)推文';
  expect(classifyPostScreen({ rowTexts, rows: 24, prompt: '', field: null, typing: false }).kind).toBe('other');
});
