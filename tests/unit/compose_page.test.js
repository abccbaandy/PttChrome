// 「寫文章」頁的草稿與控制器（js/compose_drafts.js、js/compose_page.js、docs/compose-page.md）。
//
// 鎖的症狀：
//   1. 寫到一半關掉／換一篇／分頁切走 ⇒ 字都還在。
//   2. 存不進去或草稿滿了 ⇒ 不可以說「已存」，那一篇也不可以不見。
//   3. 別的分頁同時在寫另一篇、或把這篇刪了 ⇒ 不互相蓋掉、不寫回來。
import {
  COMPOSE_DRAFTS_LIMIT,
  bodyStats,
  newDraft,
  readDrafts,
  removeDraft,
  saveDraft,
} from '../../src/js/compose_drafts';
import { ComposePage, SAVE_DELAY_MS } from '../../src/js/compose_page';
import { loadBig5Tables } from './helpers/load_big5_tables';

const KEY = 'pttchrome.composeDrafts.v1';

function memStorage() {
  const m = new Map();
  return {
    blocked: false,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem(k, v) {
      if (this.blocked) throw Object.assign(new Error('full'), { name: 'QuotaExceededError' });
      m.set(k, String(v));
    },
    removeItem: (k) => m.delete(k),
  };
}

let storage;
let winHandlers;
let docHandlers;
let clock;

beforeAll(() => loadBig5Tables());
beforeEach(() => {
  vi.useFakeTimers();
  storage = memStorage();
  winHandlers = {};
  docHandlers = {};
  clock = 1000;
  vi.stubGlobal('window', {
    ...globalThis.window,
    localStorage: storage,
    addEventListener: (type, fn) => (winHandlers[type] = fn),
  });
  vi.stubGlobal('document', {
    visibilityState: 'visible',
    addEventListener: (type, fn) => (docHandlers[type] = fn),
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const make = (row0 = '') =>
  new ComposePage({ buf: { cols: 80, getRowText: () => row0 } }, { now: () => (clock += 1) });
const seed = (n) => {
  for (let i = 0; i < n; ++i) saveDraft({ ...newDraft(i + 1), title: 't' + i });
};

describe('compose_drafts', () => {
  test('最近改的在前；同一篇覆寫；標題和內文都清空就拿掉', () => {
    const a = { ...newDraft(1), title: 'A' };
    const b = { ...newDraft(2), body: 'B' };
    expect(saveDraft(a)).toBe('ok');
    expect(saveDraft(b)).toBe('ok');
    expect(readDrafts().map((d) => d.id)).toEqual([b.id, a.id]);
    expect(saveDraft({ ...a, body: '改過', at: 3 })).toBe('ok');
    expect(readDrafts()[0]).toMatchObject({ id: a.id, title: 'A', body: '改過' });
    expect(saveDraft({ ...a, title: ' ', body: '\n', board: 'Test' })).toBe('removed');
    expect(readDrafts().map((d) => d.id)).toEqual([b.id]);
    removeDraft(b.id);
    expect(storage.getItem(KEY)).toBe(null);
  });

  test('滿了不丟舊的：新的存不進去，舊的照樣能改', () => {
    seed(COMPOSE_DRAFTS_LIMIT);
    expect(saveDraft({ ...newDraft(999), title: '多的' })).toBe('full');
    expect(readDrafts()).toHaveLength(COMPOSE_DRAFTS_LIMIT);
    const old = readDrafts().at(-1);
    expect(saveDraft({ ...old, body: '繼續寫' })).toBe('ok');
  });

  test('儲存裡是壞東西 ⇒ 當成沒有，不炸', () => {
    storage.setItem(KEY, '{oops');
    expect(readDrafts()).toEqual([]);
    storage.setItem(KEY, JSON.stringify({ drafts: [null, { id: 5 }, { id: 'x', title: 7, body: 'ok' }] }));
    expect(readDrafts()).toEqual([{ id: 'x', board: '', kind: '', title: '', body: 'ok', at: 0, postedAt: 0 }]);
  });

  test('bodyStats：78 欄放得下、79 欄會折行；結尾空行不算', () => {
    expect(bodyStats('')).toEqual({ lines: 0, wide: [] });
    expect(bodyStats('一'.repeat(39) + '\n\n' + '一'.repeat(39) + 'a\r\nb\n\n')).toEqual({ lines: 4, wide: [3] });
  });
});

describe('ComposePage', () => {
  test('沒有草稿 ⇒ 直接開新的一篇並帶入看板；有草稿 ⇒ 先列清單', () => {
    const c = make('【板主:foo】  綜合閒聊  看板《Gossiping》');
    expect(c.open()).toBe(true);
    expect(c.state.draft).toMatchObject({ board: 'Gossiping', title: '', body: '' });
    c.edit({ title: '標題' });
    c.close();
    expect(c.state.open).toBe(false);
    c.open();
    expect(c.state.draft).toBe(null);
    expect(c.state.drafts).toHaveLength(1);
    c.openDraft(c.state.drafts[0].id);
    expect(c.state.draft).toMatchObject({ title: '標題', board: 'Gossiping' });
  });

  describe('回正在讀的那一篇', () => {
    const rows = [
      ' 作者  someone (小明)                                   看板  Test',
      ' 標題  Re: [心得] 洗冷氣',
      ' 時間  Thu Dec 24 12:00:00 2026',
      '─'.repeat(39),
      '內文第一行',
      '--',
      '※ 發信站: 批踢踢實業坊(ptt.cc)',
    ];
    const reading = (c, over) => {
      Object.assign(c._core.buf, { pageState: 3, pageLines: rows.map(() => ({})), getRowText: (r) => rows[r] || '' });
      c._core.view = { _articleTitle: 'Re: [心得] 洗冷氣' };
      c._core.aidNavigation = { findLocalPostAid: () => ({ aid: '1abcDEFG', board: 'Test' }) };
      Object.assign(c._core.buf, over);
      return c;
    };

    test('開頁先給「回這一篇」；標題只有一個 Re:，內文先放引言；沒動過就不留草稿', () => {
      const c = reading(make());
      c.open();
      expect(c.state).toMatchObject({ draft: null, replyTo: { board: 'Test', aid: '1abcDEFG', title: 'Re: [心得] 洗冷氣' } });
      c.startReply();
      const quote = '※ 引述《someone (小明)》之銘言：\n: 內文第一行';
      expect(c.state.draft).toMatchObject({ board: 'Test', title: 'Re: [心得] 洗冷氣', body: quote + '\n\n', reply: { aid: '1abcDEFG', quote } });
      c.close();
      expect(readDrafts()).toEqual([]);
    });

    test('回哪一篇跟著草稿存下來；引言拿掉還放得回來', () => {
      const c = reading(make());
      c.open();
      c.startReply();
      const { quote } = c.state.draft.reply;
      c.edit({ body: c.state.draft.body + '我的回應' });
      c.toggleQuote();
      expect(c.state.draft.body).toBe('我的回應');
      c.close();
      expect(readDrafts()[0]).toMatchObject({ title: 'Re: [心得] 洗冷氣', body: '我的回應', reply: { aid: '1abcDEFG', quote } });
      c.open();
      c.openDraft(readDrafts()[0].id);
      c.toggleQuote();
      expect(c.state.draft.body).toBe(quote + '\n\n我的回應');
    });

    test('不在文章裡、原生畫面沒有累積頁、認不出是哪一篇 ⇒ 沒有回文，直接開新的', () => {
      for (const over of [{ pageState: 2 }, { pageLines: [] }]) {
        const c = reading(make(), over);
        c.open();
        expect(c.state.replyTo).toBe(null);
        expect(c.state.draft).not.toBe(null);
      }
      const c = reading(make());
      c._core.aidNavigation.findLocalPostAid = () => null;
      c.open();
      expect(c.state.replyTo).toBe(null);
    });
  });

  describe('回正在讀的那封信', () => {
    const head = (who = 'bob (鮑伯)', time = 'Sun Dec 27 14:00:00 2026') => [' 作者  ' + who, ' 標題  Re: 週末', ' 時間  ' + time];
    const reading = (c, rows, context = 'mail') => {
      const all = rows.concat('─'.repeat(39), '一起去嗎', '--', '※ 發信站: 批踢踢實業坊(ptt.cc)');
      Object.assign(c._core.buf, {
        pageState: 3,
        pageLines: all.map(() => ({})),
        getRowText: (r) => all[r] || '',
        pagerContext: () => context,
      });
      c._core.view = { _articleTitle: 'Re: 週末' };
      return c;
    };
    const mail = { to: 'bob', title: 'Re: 週末', time: 'Sun Dec 27 14:00:00 2026' };

    test('按「回信」直接開好：收信人、標題、引言；寫到一半關掉，再按一次接著寫；寄出去的不接', () => {
      const c = reading(make(), head());
      expect(c.openMailReply()).toBe(true);
      const quote = '※ 引述《bob (鮑伯)》之銘言：\n: 一起去嗎';
      expect(c.state.draft).toMatchObject({ board: '', title: 'Re: 週末', body: quote + '\n\n', mail: { ...mail, quote } });
      expect(c.state.draft.reply).toBeUndefined();
      c.toggleQuote();
      c.edit({ body: '好啊' });
      c.close();
      expect(readDrafts()[0]).toMatchObject({ body: '好啊', mail: { ...mail, quote } });

      expect(c.openMailReply()).toBe(true);
      expect(c.state.draft.body).toBe('好啊');
      c._save({ ...c.state.draft, postedAt: 9 });
      c.close();
      c.openMailReply();
      expect(c.state.draft.body).toBe(quote + '\n\n');
    });

    test('從選單開頁先給「回這封信」；別封信的草稿不會被當成這一封', () => {
      const c = reading(make(), head());
      c.openMailReply();
      c.edit({ body: '好啊' });
      c.close();
      reading(c, head('bob (鮑伯)', 'Mon Dec 28 09:00:00 2026'));
      c.open();
      expect(c.state).toMatchObject({ draft: null, replyTo: { mail: { ...mail, time: 'Mon Dec 28 09:00:00 2026' }, title: 'Re: 週末' } });
      c.close();
      c.openMailReply();
      expect(c.state.draft.body).toContain('引述');
    });

    test('站外的信、系統信、轉寄來的文章、不是在讀信、功能關掉 ⇒ 不接手（照舊送 y）', () => {
      for (const who of ['foo@example.com (Foo)', '[系統]', 'bob (鮑伯)              看板  Test']) expect(reading(make(), head(who)).openMailReply()).toBe(false);
      expect(reading(make(), head(), 'reading').openMailReply()).toBe(false);
      const c = reading(make(), head());
      c.available = () => false;
      expect(c.openMailReply()).toBe(false);
      expect(c.state.open).toBe(false);
    });
  });

  describe('寫一封新的信', () => {
    const fresh = (to) => ({ to, title: '', time: '', quote: '', fresh: true });

    test('收信人、標題自己填，邊寫邊存；還沒填收信人的也存得下來', () => {
      const c = make();
      expect(c.openNewMail('')).toBe(true);
      expect(c.state.draft).toMatchObject({ board: '', title: '', mail: fresh('') });
      c.edit({ body: '一起去嗎' });
      c.close();
      expect(readDrafts()[0]).toMatchObject({ body: '一起去嗎', mail: fresh('') });
      c.openNewMail(''); // 有還沒寄的 ⇒ 停在清單
      c.openDraft(readDrafts()[0].id);
      c.editTo(' bob ');
      c.close();
      c.openNewMail('');
      c.openDraft(readDrafts()[0].id);
      expect(c.state.draft.mail).toEqual(fresh('bob'));
    });

    test('指定人：同一個人還沒寄的接著寫，寄過的、別人的不接；沒指定人而有沒寄的 ⇒ 先列清單', () => {
      const c = make();
      c.openNewMail('bob');
      c.edit({ body: '寫到一半' });
      c.close();
      c.openNewMail('Bob');
      expect(c.state.draft.body).toBe('寫到一半');
      c.close();
      c.openNewMail('amy');
      expect(c.state.draft).toMatchObject({ body: '', mail: fresh('amy') });
      c.close();
      c.openNewMail('');
      expect(c.state).toMatchObject({ open: true, draft: null });
      expect(c.state.drafts).toHaveLength(1);
      c.openDraft(c.state.drafts[0].id);
      c._save({ ...c.state.draft, postedAt: 9 });
      c.close();
      c.openNewMail('bob');
      expect(c.state.draft.body).toBe('');
    });

    test('在信箱從選單開頁、沒有草稿 ⇒ 開的是信，不是文章；功能關掉 ⇒ 不接手', () => {
      const c = make();
      c._core.buf.isMailListScreen = () => true;
      c.open();
      expect(c.state.draft.mail).toEqual(fresh(''));
      c.close();
      c.available = () => false;
      expect(c.openNewMail('bob')).toBe(false);
    });

    test('回信的收信人改不了', () => {
      const c = make();
      c.startNew();
      c.edit({ mail: { to: 'bob', title: 'a', time: 'b', quote: '' } });
      c.editTo('amy');
      expect(c.state.draft.mail.to).toBe('bob');
    });
  });

  test('認不出看板 ⇒ 留白', () => {
    const c = make('【主功能表】              批踢踢實業坊');
    c.open();
    expect(c.state.draft.board).toBe('');
  });

  test('停手才存；換一篇、關頁、分頁切走都當下存', () => {
    const c = make();
    c.open();
    c.edit({ body: '一' });
    c.edit({ body: '一二' });
    expect(readDrafts()).toEqual([]);
    vi.advanceTimersByTime(SAVE_DELAY_MS);
    expect(readDrafts()[0].body).toBe('一二');
    expect(c.state.save).toMatchObject({ result: 'ok' });

    c.edit({ body: '一二三' });
    document.visibilityState = 'hidden';
    docHandlers.visibilitychange();
    expect(readDrafts()[0].body).toBe('一二三');
    c.edit({ body: '一二三四' });
    winHandlers.pagehide();
    expect(readDrafts()[0].body).toBe('一二三四');

    c.edit({ body: '第一篇' });
    c.startNew();
    c.edit({ body: '第二篇' });
    c.close();
    expect(readDrafts().map((d) => d.body)).toEqual(['第二篇', '第一篇']);
  });

  test('別的分頁把這篇刪了、我沒再改 ⇒ 關頁不會寫回來', () => {
    const c = make();
    c.open();
    c.edit({ body: '字' });
    vi.advanceTimersByTime(SAVE_DELAY_MS);
    removeDraft(readDrafts()[0].id);
    c.close();
    expect(readDrafts()).toEqual([]);
  });

  test('存不進去 ⇒ 不說已存；關掉再開那一篇還在，儲存恢復後存得回去', () => {
    const c = make();
    c.open();
    storage.blocked = true;
    c.edit({ body: '很長的文章' });
    vi.advanceTimersByTime(SAVE_DELAY_MS);
    expect(c.state.save.result).toBe('failed');
    c.close();
    c.open();
    expect(c.state.drafts.map((d) => d.body)).toEqual(['很長的文章']);
    storage.blocked = false;
    c.openDraft(c.state.drafts[0].id);
    expect(c.state).toMatchObject({ draft: { body: '很長的文章' }, save: { result: 'ok' } });
    expect(readDrafts()[0].body).toBe('很長的文章');
  });

  test('存不進去時接連寫了兩篇 ⇒ 兩篇都還在', () => {
    const c = make();
    storage.blocked = true;
    c.open();
    c.edit({ body: '第一篇' });
    c.showList();
    c.startNew();
    c.edit({ body: '第二篇' });
    c.close();
    c.open();
    expect(c.state.drafts.map((d) => d.body)).toEqual(['第二篇', '第一篇']);
    storage.blocked = false;
    c.openDraft(c.state.drafts[1].id);
    c.openDraft(c.state.drafts.find((d) => d.body === '第二篇').id);
    expect(readDrafts().map((d) => d.body)).toEqual(['第二篇', '第一篇']);
  });

  describe('兩個分頁開著同一篇', () => {
    const both = () => {
      const [a, b] = [make(), make()];
      a.open();
      a.edit({ body: '開頭' });
      a.flush();
      b.open();
      b.openDraft(a.state.draft.id);
      return [a, b];
    };
    const bodies = () => readDrafts().map((d) => d.body).sort();

    test('另一頁改過之後這一頁再打字 ⇒ 另一頁的字留成另一份，不被蓋掉', () => {
      const [a, b] = both();
      b.edit({ body: '開頭，另一頁寫的一大段' });
      b.flush();
      a.edit({ body: '開頭。' });
      a.edit({ body: '開頭。這一頁寫的' });
      a.flush();
      expect(bodies()).toEqual(['開頭，另一頁寫的一大段', '開頭。這一頁寫的'].sort());
      expect(a.state.draft.id).toBe(readDrafts().find((d) => d.body === '開頭。這一頁寫的').id);
      // 接著寫不會一直長出新的。
      a.edit({ body: '開頭。這一頁寫的，接著寫' });
      a.flush();
      expect(readDrafts()).toHaveLength(2);
    });

    test('這一頁把字清空 ⇒ 不會把另一頁剛寫的一起刪掉', () => {
      const [a, b] = both();
      b.edit({ body: '另一頁寫的' });
      b.flush();
      a.edit({ body: '' });
      a.flush();
      expect(bodies()).toEqual(['另一頁寫的']);
    });

    test('放不下第二份 ⇒ 不蓋掉另一頁的，說還沒存', () => {
      const [a, b] = both();
      seed(COMPOSE_DRAFTS_LIMIT - 1);
      b.edit({ body: '另一頁寫的' });
      b.flush();
      a.edit({ body: '這一頁寫的' });
      a.flush();
      expect(a.state.save.result).toBe('full');
      expect(bodies()).toContain('另一頁寫的');
      a.showList();
      expect(a.state.drafts[0].body).toBe('這一頁寫的');
    });
  });

  test('發文：填得不夠當場說、不送；確認才送；成功標成已發出，再改就不算', () => {
    const c = make('看板《Test》');
    const start = (c._poster.start = vi.fn());
    c.open();
    c.edit({ title: '標題' });
    c.askPost();
    expect(c.state.post).toMatchObject({ phase: 'failed' });
    c.edit({ body: '內文' });
    expect(c.state.post).toBe(null);
    c.askPost();
    expect(c.state.post.phase).toBe('confirm');
    expect(start).not.toHaveBeenCalled();
    c.confirmPost();
    expect(start.mock.calls[0][0]).toMatchObject({ board: 'Test', title: '標題', body: '內文' });

    // 送到一半：關不掉、改不動。
    c.close();
    c.edit({ body: '改' });
    expect(c.state).toMatchObject({ open: true, draft: { body: '內文' }, post: { phase: 'running' } });
    start.mock.calls[0][2]({ ok: true });
    expect(c.state.post.phase).toBe('done');
    expect(readDrafts()[0].postedAt).toBeGreaterThan(0);
    c.edit({ body: '內文二' });
    c.flush();
    expect(readDrafts()[0]).toMatchObject({ body: '內文二', postedAt: 0 });
  });

  test('發文失敗：草稿還在，說得出是還沒發、要自己接手，還是不確定', () => {
    const c = make('看板《Test》');
    const start = (c._poster.start = vi.fn());
    c.open();
    c.edit({ title: '標題', body: '內文' });
    const fail = (r) => {
      c.askPost();
      c.confirmPost();
      start.mock.lastCall[2]({ ok: false, message: '原因', ...r });
      return c.state.post;
    };
    const kept = fail({});
    const takeover = fail({ takeover: true });
    const unsure = fail({ unsure: true });
    expect(new Set([kept.note, takeover.note, unsure.note]).size).toBe(3);
    expect(unsure).toEqual({ phase: 'failed', message: '原因', note: '' });
    expect(readDrafts()[0]).toMatchObject({ body: '內文', postedAt: 0 });
  });

  test('滿了先丟最舊的已發出，還沒發的不丟', () => {
    seed(COMPOSE_DRAFTS_LIMIT);
    const [a, b] = readDrafts().slice(-2);
    saveDraft({ ...a, postedAt: 1 });
    saveDraft({ ...b, postedAt: 1 });
    expect(saveDraft({ ...newDraft(999), title: '新的' })).toBe('ok');
    const ids = readDrafts().map((d) => d.id);
    expect(ids).toHaveLength(COMPOSE_DRAFTS_LIMIT);
    expect(ids).toContain(a.id);
    expect(ids).not.toContain(b.id);
  });

  test('草稿滿了 ⇒ 刪掉一篇就自動補存；刪除可以復原', () => {
    seed(COMPOSE_DRAFTS_LIMIT);
    const c = make();
    c.open();
    c.startNew();
    c.edit({ title: '第 31 篇' });
    c.showList();
    expect(readDrafts()).toHaveLength(COMPOSE_DRAFTS_LIMIT);
    expect(c.state.drafts[0].title).toBe('第 31 篇');
    c.remove(c.state.drafts.at(-1).id);
    expect(readDrafts().map((d) => d.title)).toContain('第 31 篇');

    c.remove(c.state.drafts[0].id);
    expect(readDrafts().map((d) => d.title)).not.toContain('第 31 篇');
    c.undoRemove();
    expect(readDrafts().map((d) => d.title)).toContain('第 31 篇');
    expect(c.state.removed).toBe(null);
  });

  test('刪一篇騰出的位子被還沒存的那篇補走 ⇒ 按復原，刪掉的那篇還是回得來', () => {
    seed(COMPOSE_DRAFTS_LIMIT);
    const c = make();
    c.open();
    c.startNew();
    c.edit({ title: '第 31 篇' });
    c.showList();
    const gone = c.state.drafts.at(-1);
    c.remove(gone.id);
    c.undoRemove();
    expect(c.state.removed).toBe(null);
    expect(c.state.drafts.map((d) => d.id)).toContain(gone.id);
    c.remove(c.state.drafts.at(-1).id);
    expect(readDrafts().map((d) => d.id)).toContain(gone.id);
  });
});
