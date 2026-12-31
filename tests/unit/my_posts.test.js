// 我發過的文章（js/my_posts.js、docs/my-posts.md）。鎖的症狀：
//   1. 換帳號登入後看到別的帳號發的文章；還不知道是誰時就列出來。
//   2. 發文當下記的那筆（沒有代碼）與之後打開的同一篇變成兩筆；同標題連發兩篇時認錯。
//   3. 別人的文章、認不出是哪一篇的也被記進來；開關關掉還在記。
//   4. 沒有代碼的那筆點下去替使用者搜尋。
//   5. 列表上看到自己的文章多了推文，首頁沒跟著變；讀完了還掛著；認不出來時把記著的洗掉或記錯篇。
// 首頁那一區的畫面在 home_remove_undo.test.jsx。
const prefOverride = vi.hoisted(() => ({}));
vi.mock('../../src/js/pref_storage', async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, readEffectivePrefs: () => ({ ...real.DEFAULT_PREFS, ...prefOverride }) };
});
import { DEFAULT_PREFS, NATIVE_SAFE_MODE_KEYS } from '../../src/js/pref_storage';
import { MY_POSTS_LIMIT, MyPosts, cleanMyPosts, mergeMyPosts, postDateText } from '../../src/js/my_posts';
import { NewComments, postDateOfAid, saveSeen } from '../../src/js/new_comments';
import { STORAGE_KEYS } from '../../src/js/user_data_keys';
import { fnToAid } from '../../src/js/aid_codec';

const NOW = Date.UTC(2026, 11, 28, 4); // 台灣 12/28 中午
const aidAt = (ms, tail = '123') => fnToAid('M.' + Math.floor(ms / 1000) + '.A.' + tail);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
});
afterEach(() => {
  vi.useRealTimers();
  for (const k of Object.keys(prefOverride)) delete prefOverride[k];
});

function memStorage() {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) };
}

function setup(storage = memStorage()) {
  const listeners = [];
  const core = {
    buf: { pageState: 3, addEventListener: (_type, fn) => listeners.push(fn), getRowText: () => '' },
    view: { _selfId: 'alice', _articleAuthor: null, _articleTitle: null },
    aidNavigation: { findLocalPostAid: vi.fn(() => core.current) },
    recentArticles: { open: vi.fn(() => true) },
    homeDashboard: { openBoard: vi.fn(() => true) },
    current: null,
  };
  const posts = new MyPosts(core, storage);
  const settle = () => listeners.forEach((fn) => fn());
  // 打開一篇、讀到網址列，再退回列表。
  const read = (author, board, aid, title) => {
    Object.assign(core.view, { _articleAuthor: author, _articleTitle: title });
    core.current = { board, aid };
    core.buf.pageState = 3;
    settle();
    core.buf.pageState = 2;
    settle();
  };
  return { core, posts, settle, read, storage };
}

describe('記下來', () => {
  test('打開自己的文章才記；別人的、讀不到網址列的不記；同一篇只有一筆', () => {
    const { core, posts, settle, read } = setup();
    const aid = aidAt(NOW - 86400000);
    read('bob', 'Test', aid, '[問題] 別人的');
    Object.assign(core.view, { _articleAuthor: 'alice', _articleTitle: '[心得] 換了新鍵盤' });
    core.current = null;
    core.buf.pageState = 3;
    settle();
    expect(posts.list()).toEqual([]);
    read('alice', 'Test', aid, '[心得] 換了新鍵盤');
    read('alice', 'Test', aid, '[心得] 換了新鍵盤');
    expect(posts.list()).toEqual([
      { owner: 'alice', board: 'Test', aid, title: '[心得] 換了新鍵盤', at: NOW - 86400000, key: 'test/' + aid, date: '12/27', seen: null, more: 0 },
    ]);
  });

  test('標題後來改過 ⇒ 再打開那篇就換成新的，其他欄位不動；讀不到標題時留著舊的', () => {
    const { posts, read } = setup();
    const aid = aidAt(NOW - 86400000);
    read('alice', 'Test', aid, '[心得] 換了新鍵盤');
    const [before] = posts.list();
    read('bob', 'Test', aidAt(NOW - 3600000), '別人的');
    read('alice', 'Test', aid, '[心得] 換了新滑鼠');
    expect(posts.list()).toEqual([{ ...before, title: '[心得] 換了新滑鼠' }]);
    read('bob', 'Test', aidAt(NOW - 3600000), '別人的');
    read('alice', 'Test', aid, '');
    expect(posts.list()[0].title).toBe('[心得] 換了新滑鼠');
  });

  test('開關關掉 ⇒ 打開、發文都不記；預設開、不在安全模式名單', () => {
    expect(DEFAULT_PREFS.enableMyPosts).toBe(true);
    expect(NATIVE_SAFE_MODE_KEYS).not.toContain('enableMyPosts');
    prefOverride.enableMyPosts = false;
    const { posts, read } = setup();
    read('alice', 'Test', aidAt(NOW), 'a');
    posts.notePosted('Test', 'b');
    expect(posts.list()).toEqual([]);
  });

  test('照發文時間排，滿了丟最舊的', () => {
    const { posts, read } = setup();
    const aids = Array.from({ length: MY_POSTS_LIMIT + 2 }, (_, i) => aidAt(NOW - i * 86400000));
    // 先打開最舊的：順序跟打開的先後無關。
    [...aids].reverse().forEach((aid, i) => read('alice', 'Test', aid, 't' + i));
    expect(posts.list().map((e) => e.aid)).toEqual(aids.slice(0, MY_POSTS_LIMIT));
  });

  test('別的分頁剛記的不會被這一頁蓋掉', () => {
    const storage = memStorage();
    const a = setup(storage);
    const b = setup(storage);
    a.read('alice', 'Test', aidAt(NOW), 'A');
    b.read('alice', 'Test', aidAt(NOW - 5000), 'B');
    a.read('alice', 'Test', aidAt(NOW - 9000), 'C');
    expect(b.posts.list().map((e) => e.title)).toEqual(['A', 'B', 'C']);
  });
});

test('只列現在登入的帳號發的；還不知道是誰 ⇒ 空的；換了帳號會通知首頁重畫', () => {
  const { core, posts, settle, read } = setup();
  read('alice', 'Test', aidAt(NOW), '甲');
  const changed = vi.fn();
  posts.onChange(changed);
  core.view._selfId = null;
  settle();
  expect(posts.list()).toEqual([]);
  core.view._selfId = 'bob';
  settle();
  expect(changed).toHaveBeenCalledTimes(2);
  expect(posts.list()).toEqual([]);
  posts.notePosted('Test', '乙');
  expect(posts.list().map((e) => e.title)).toEqual(['乙']);
  core.view._selfId = 'alice';
  expect(posts.list().map((e) => e.title)).toEqual(['甲']);
});

describe('發文當下記的那一筆（沒有代碼）', () => {
  test('第一次打開那篇 ⇒ 補上代碼，還是一筆；看板大小寫照文章上的', () => {
    const { posts, read } = setup();
    posts.notePosted('test', '[心得] 換了新鍵盤');
    expect(posts.list()).toMatchObject([{ aid: '', board: 'test', date: '12/28' }]);
    const aid = aidAt(NOW - 3000);
    read('alice', 'Test', aid, '[心得] 換了新鍵盤');
    expect(posts.list()).toMatchObject([{ aid, board: 'Test' }]);
  });

  test('回文標題被 PTT 截短也認得', () => {
    const { posts, read } = setup();
    posts.notePosted('Test', 'Re: [心得] 很長很長很長的標題結尾');
    read('alice', 'Test', aidAt(NOW), 'Re: [心得] 很長很長很長的標');
    expect(posts.list()).toHaveLength(1);
  });

  test('同一個標題連發兩篇 ⇒ 各自補各自的；別板、很久以前、標題不同的不會認錯', () => {
    const { posts, read } = setup();
    posts.notePosted('Test', '徵求');
    vi.setSystemTime(NOW + 600000);
    posts.notePosted('Test', '徵求');
    const pending = () => posts.list().filter((e) => !e.aid).map((e) => e.at);
    read('alice', 'Food', aidAt(NOW), '徵求');
    read('alice', 'Test', aidAt(NOW - 5 * 86400000), '徵求');
    read('alice', 'Test', aidAt(NOW, '456'), '別的');
    expect(pending()).toEqual([NOW + 600000, NOW]);
    read('alice', 'Test', aidAt(NOW + 598000), '徵求');
    expect(pending()).toEqual([NOW]);
    // 已經補過的再打開一次，不會把另一篇的也吃掉。
    read('alice', 'Test', aidAt(NOW + 598000), '徵求');
    expect(pending()).toEqual([NOW]);
    read('alice', 'Test', aidAt(NOW - 2000), '徵求');
    expect(pending()).toEqual([]);
  });

  test('點下去：有代碼的開文，沒有代碼的只進看板', () => {
    const { core, posts, read } = setup();
    posts.notePosted('Test', '甲');
    posts.open(posts.list()[0]);
    expect(core.homeDashboard.openBoard).toHaveBeenCalledWith('Test');
    expect(core.recentArticles.open).not.toHaveBeenCalled();
    read('alice', 'Test', aidAt(NOW), '甲');
    core.recentArticles.open.mockReturnValueOnce(false);
    expect(posts.open(posts.list()[0])).toBe(false);
    // 從第一則新的推文看起（recent_articles.open 的 fromNew）
    expect(core.recentArticles.open.mock.calls[0][1]).toEqual({ fromNew: true });
    expect(core.homeDashboard.openBoard).toHaveBeenCalledTimes(1);
  });
});

test('上次看到幾則：拿新推文標記記的數字，沒讀完過的沒有', () => {
  const { posts, read, storage } = setup();
  const [a, b] = [aidAt(NOW), aidAt(NOW - 5000)];
  storage.setItem(STORAGE_KEYS.newComments, JSON.stringify({ ['test/' + a]: [38, NOW] }));
  read('alice', 'Test', a, 'A');
  read('alice', 'Test', b, 'B');
  expect(posts.list().map((e) => e.seen)).toEqual([38, null]);
});

// 使用者自己走到文章列表時順便記（new_comments.pageNewPushesOf，比對跟列表的「+N」同一套）。
describe('在列表上看到自己的文章多了推文', () => {
  const A = aidAt(NOW - 86400000); // 12/27
  const HEAD = '   編號    日 期 作  者       文  章  標  題';
  const row = (num, push, author, title, date = '12/27') =>
    String(num).padStart(7) + '  ' + push.padStart(2) + date.padStart(5) + ' ' + author.padEnd(13) + '□ ' + title;

  // 讀完過 A：38 則、推噓分 20。
  function setupList() {
    const s = setup();
    const { core, posts, settle, read, storage } = s;
    core.newComments = new NewComments({ buf: core.buf }, storage);
    read('alice', 'Test', A, '[心得] 鍵盤');
    const readToEnd = (aid, score, count = 38) =>
      saveSeen(storage, 'test/' + aid, count, Date.now(), null, { score, author: 'alice', subject: '[心得] 鍵盤', date: postDateOfAid(aid) });
    readToEnd(A, 20);
    const list = (rows, o = {}) => {
      vi.setSystemTime(Date.now() + 1000);
      const texts = { 0: '【板主:x】  看板《' + (o.board || 'Test') + '》', 2: o.head ?? HEAD, 23: o.foot || ' 文章選讀  (y)回應(X)推文' };
      rows.forEach((t, i) => (texts[3 + i] = t));
      Object.assign(core.buf, { pageState: 2, rows: 24, cols: 80, getRowText: (r) => texts[r] || '' });
      settle();
    };
    const more = () => posts.list().find((e) => e.aid === A).more;
    return { ...s, list, more, readToEnd };
  }
  const mine = (push) => row(7, push, 'alice', '[心得] 鍵盤');

  test('記下多了幾、跟著列表變；一樣的不重寫；讀完就歸零', () => {
    const { list, more, readToEnd, storage, posts } = setupList();
    expect(more()).toBe(0);
    list([row(6, '9', 'bob', '[心得] 鍵盤'), mine('23')]);
    expect(more()).toBe(3);
    expect(posts.list()[0].seen).toBe(38);
    const raw = storage.getItem(STORAGE_KEYS.myPosts);
    list([mine('23')]);
    expect(storage.getItem(STORAGE_KEYS.myPosts)).toBe(raw);
    list([mine('30')]);
    expect(more()).toBe(10);
    vi.setSystemTime(Date.now() + 1000);
    readToEnd(A, 30, 50);
    expect(more()).toBe(0);
    list([mine('30')]);
    expect(more()).toBe(0);
    list([mine('31')]);
    expect(more()).toBe(1);
    // 看清楚了、沒有比上次讀完多 ⇒ 跟列表一樣不標。
    list([mine('30')]);
    expect(more()).toBe(0);
  });

  test('認不出來 ⇒ 不記，已經記下的留著', () => {
    const { list, more } = setupList();
    list([mine('23')]);
    [
      [[mine('爆')]],
      [[mine('')]],
      [[row(7, '40', 'alice', '[心得] 別的')]],
      [[row(7, '40', 'alice', '[心得] 鍵盤', '12/26')]],
      [[mine('40')], { board: 'Food' }],
      // 新留言系統的評分、認不出表頭
      [[mine('40')], { foot: ' 文章選讀  (y)回應(X)留言', head: HEAD.replace('編號  ', '編號推') }],
      [[mine('40')], { foot: ' 文章選讀  (y)回應(X)留言', head: '' }],
      [[]],
    ].forEach(([rows, o]) => {
      list(rows, o);
      expect(more()).toBe(3);
    });
  });

  test('同一天同一串發了兩篇：讀過其中一篇、兩篇都讀過，都分不出是哪一篇 ⇒ 不記', () => {
    const { list, more, readToEnd } = setupList();
    list([mine('23'), row(8, '40', 'alice', '[心得] 鍵盤')]);
    expect(more()).toBe(0);
    list([mine('23'), row(8, '', 'alice', '[心得] 鍵盤')]);
    expect(more()).toBe(0);
    readToEnd(aidAt(NOW - 86400000 + 5000), 1);
    list([mine('23')]);
    expect(more()).toBe(0);
  });

  test('置底又列一次的同一篇照樣算；新留言系統比的是留言數', () => {
    const { list, more } = setupList();
    list([mine('23'), mine('23').replace('      7', '    ★ ')]);
    expect(more()).toBe(3);
    list([mine('45')], { foot: ' 文章選讀  (y)回應(X)留言' });
    expect(more()).toBe(7);
  });

  test('開關：列表「+N」關著、我發過的文章關著都不記；列表「+N」關掉之後首頁也不標', () => {
    const { list, more } = setupList();
    for (const pref of ['listNewPushCount', 'enableMyPosts']) {
      prefOverride[pref] = false;
      list([mine('23')]);
      delete prefOverride[pref];
      expect(more()).toBe(0);
    }
    list([mine('23')]);
    prefOverride.listNewPushCount = false;
    expect(more()).toBe(0);
  });

  test('這一板沒有自己的文章 ⇒ 不比對', () => {
    const { core, list } = setupList();
    const ask = vi.spyOn(core.newComments, 'pageNewPushesOf');
    list([mine('23')], { board: 'Food' });
    expect(ask).not.toHaveBeenCalled();
  });
});

test('移除、復原', () => {
  const { posts, read } = setup();
  read('alice', 'Test', aidAt(NOW), 'A');
  posts.notePosted('Test', 'B');
  const before = posts.list();
  before.forEach((e) => posts.remove(e.key));
  expect(posts.list()).toEqual([]);
  before.forEach((e) => posts.restore(e));
  expect(posts.list()).toEqual(before);
});

test('日期：今年只寫月日、往年帶年份，用台灣時間', () => {
  expect(postDateText(Date.UTC(2026, 11, 27, 17), NOW)).toBe('12/28');
  expect(postDateText(Date.UTC(2025, 0, 5), NOW)).toBe('2025/1/05');
});

describe('設定備份', () => {
  const aid = aidAt(NOW);
  const post = (extra) => ({ owner: 'alice', board: 'Test', aid: '', title: '甲', at: NOW, ...extra });

  test('壞的單筆丟掉', () => {
    expect(
      cleanMyPosts([null, post({ board: 'a b' }), post({ owner: '<b>' }), post({ at: 'x' }), post({ aid: 'short', at: 0 }), post({ aid, title: 3 })]),
    ).toEqual([post({ aid, title: '' })]);
    expect(cleanMyPosts('x')).toEqual([]);
  });

  test('在列表上看到多了幾：舊資料沒有也讀得動、壞的丟掉；匯入時留比較晚看到的', () => {
    const seen = (more, moreAt) => post({ aid, more, moreAt });
    expect(cleanMyPosts([seen(3, 5)])).toEqual([seen(3, 5)]);
    [seen('3', 5), seen(-1, 5), seen(1.5, 5), seen(3), seen(3, 'x'), post({ aid })].forEach((e) =>
      expect(Object.keys(cleanMyPosts([e])[0])).toEqual(['owner', 'board', 'aid', 'title', 'at']),
    );
    expect(mergeMyPosts([seen(3, 5)], [seen(7, 9)])).toEqual([seen(7, 9)]);
    expect(mergeMyPosts([seen(0, 9)], [seen(3, 5)])).toEqual([seen(0, 9)]);
    expect(mergeMyPosts([post({ aid })], [seen(3, 5)])).toEqual([seen(3, 5)]);
    expect(mergeMyPosts([seen(3, 5)], [post({ aid })])).toEqual([seen(3, 5)]);
    expect(mergeMyPosts([post()], [seen(3, 5)])).toEqual([seen(3, 5)]);
  });

  test('匯入：這台已經打開過的那篇，不會因為檔案裡還沒有代碼就多一筆；反過來也會補上', () => {
    expect(mergeMyPosts([post({ aid })], [post()])).toEqual([post({ aid })]);
    expect(mergeMyPosts([post()], [post({ aid })])).toEqual([post({ aid })]);
    expect(mergeMyPosts(null, [post(), post({ owner: 'bob', board: 'Food' })])).toHaveLength(2);
  });
});
