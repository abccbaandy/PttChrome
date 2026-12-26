import {
  parseKeySpec,
  pageKindOf,
  createAgentTools,
  installAgentTools,
  findArticleUrl,
  keySpecCost,
  createRateCap,
  AGENT_RATE_LIMIT,
  AGENT_RATE_WINDOW_MS,
} from '../../src/js/agent_tools';
import { parseBlacklist, parseTitleBlacklist } from '../../src/js/comment_parse';
import { wireFakeSessions } from "./helpers/session_wire";
import { serializedOpHint } from '../../src/js/serialized_op_gate';
import { acquireWire } from '../../src/js/wire_lease';

const MAIN_MENU = ['【主功能表】                     批踢踢實業坊', '', ''];

function fakeCore(overrides = {}) {
  const buf = new EventTarget();
  Object.assign(buf, {
    rows: 3,
    cols: 80,
    cur_x: 2,
    cur_y: 1,
    pageState: 1,
    lines: MAIN_MENU.slice(),
    pageLines: [],
    getRowText(r, c0, c1, lines) {
      return (lines || this.lines)[r] || '';
    },
  });
  const sent = [];
  const core = {
    buf,
    connectState: 1,
    sent,
    view: {
      useEasyReadingMode: false,
      _send: (b) => sent.push(['bytes', b]),
      _convSend: (t) => sent.push(['text', t]),
    },
    easyReading: { _enabled: false, _pendingEnableOnArticle: false },
    aidNavigation: {
      active: false,
      calls: [],
      // 預設：導航立刻成功（真的流程由 aid_navigation.test.js 守）。
      result: { ok: true },
      onStart: null,
      _go(name, args, cb) {
        this.calls.push([name, ...args]);
        if (this.onStart) this.onStart(name, args);
        cb(this.result);
        return true;
      },
      startBoard(board, opts, cb) {
        return this._go('startBoard', [board, opts], cb);
      },
      startNum(board, num, cb) {
        return this._go('startNum', [board, num], cb);
      },
      startPinned(board, index, cb) {
        return this._go('startPinned', [board, index], cb);
      },
      startExternal(aid, board, cb) {
        return this._go('startExternal', [aid, board], cb);
      },
    },
    ...overrides,
  };
  wireFakeSessions(core);
  return core;
}

const tools = (core) => createAgentTools(core, { pollMs: 5 });
const tool = (core, name) => tools(core).find((t) => t.name === name);

describe('parseKeySpec', () => {
  test('文字與具名鍵分段，文字段合併', () => {
    expect(parseKeySpec('s{Ctrl-U}Gossiping{Enter}')).toEqual([
      { text: 's' },
      { bytes: '\x15' },
      { text: 'Gossiping' },
      { bytes: '\r' },
    ]);
  });

  test('別名與方向鍵對到 term_keyboard 的 byte', () => {
    expect(parseKeySpec('{Esc}{PgUp}{PgDn}{Up}{Left}')).toEqual([
      { bytes: '\x1b' },
      { bytes: '\x1b[5~' },
      { bytes: '\x1b[6~' },
      { bytes: '\x1b[A' },
      { bytes: '\x1b[D' },
    ]);
  });

  test('字面大括號用 LBrace/RBrace，併入文字段', () => {
    expect(parseKeySpec('a{LBrace}b{RBrace}')).toEqual([{ text: 'a{b}' }]);
  });

  test('未知鍵、未配對大括號、空字串都拒絕（不猜）', () => {
    expect(() => parseKeySpec('{F13}')).toThrow('未知的按鍵');
    expect(() => parseKeySpec('abc{Enter')).toThrow('大括號');
    expect(() => parseKeySpec('')).toThrow();
    expect(() => parseKeySpec(undefined)).toThrow();
  });
});

test('pageKindOf', () => {
  expect(pageKindOf(1)).toBe('menu');
  expect(pageKindOf(3)).toBe('article');
  expect(pageKindOf(0)).toBe('other');
});

describe('ptt_list_articles', () => {
  const LIST = [
    '【板主:mod】[八卦] 標語    看板《Gossiping》',
    '[←]離開 [→]閱讀',
    '   編號    日 期 作  者       文  章  標  題',
    ' 780296 + 110/14 someone1     □ [問卦] 較舊',
    ' 780297 +1610/14 someone2     □ [新聞] 最新',
    '>   ★  !   2/21 boardmod     □ [公告] 板規',
    ' 文章選讀  (y)回應(X)推文',
  ];

  test('走 startBoard(end) 後解析畫面：一般文章由新到舊、置底分開', async () => {
    const core = fakeCore();
    core.aidNavigation.onStart = () => {
      core.buf.lines = LIST;
      core.buf.rows = LIST.length;
    };
    const r = await tool(core, 'ptt_list_articles').execute({ board: 'Gossiping' });
    expect(core.aidNavigation.calls).toEqual([['startBoard', 'Gossiping', { end: true }]]);
    expect(r.board).toBe('Gossiping');
    expect(r.articles.map((a) => [a.num, a.title, a.recommend])).toEqual([
      [780297, '[新聞] 最新', '16'],
      [780296, '[問卦] 較舊', '1'],
    ]);
    expect(r.pinned.map((a) => a.title)).toEqual(['[公告] 板規']);
    expect(r.articles[0]).not.toHaveProperty('cursor');
  });

  test('置底文帶 index（給 ptt_read_article 的 pinned），最新頁給 nextBefore', async () => {
    const core = fakeCore();
    core.aidNavigation.onStart = () => {
      core.buf.lines = LIST;
      core.buf.rows = LIST.length;
    };
    const r = await tool(core, 'ptt_list_articles').execute({ board: 'Gossiping' });
    expect(r.pinned.map((a) => [a.index, a.title])).toEqual([[0, '[公告] 板規']]);
    expect(r.nextBefore).toBe(780296);
  });

  test('使用者黑名單（作者／標題）命中的不給 agent；置底 index 與 nextBefore 照畫面算', async () => {
    const PAGE = [
      LIST[0],
      LIST[1],
      LIST[2],
      ' 780295 + 110/14 Spammer      □ [問卦] 被擋的作者',
      ' 780296 + 110/14 someone1     □ [問卦] 較舊',
      ' 780297 +1610/14 someone2     □ [新聞] 抽獎活動',
      '    ★  !   2/21 boardmod     □ [公告] 抽獎辦法',
      '>   ★  !   2/21 boardmod     □ [公告] 板規',
      LIST[6],
    ];
    const core = fakeCore();
    core.view.blacklist = parseBlacklist('spammer');
    core.view.titleBlacklist = parseTitleBlacklist('抽獎');
    core.aidNavigation.onStart = () => {
      core.buf.lines = PAGE;
      core.buf.rows = PAGE.length;
    };
    const r = await tool(core, 'ptt_list_articles').execute({ board: 'Gossiping' });
    expect(r.articles.map((a) => a.num)).toEqual([780296]);
    expect(r.articles[0]).not.toHaveProperty('text');
    // 板規是畫面上第 2 篇置底（index 1）：ptt_read_article 照畫面位置找。
    expect(r.pinned.map((a) => [a.index, a.title])).toEqual([[1, '[公告] 板規']]);
    expect(r.pinned[0]).not.toHaveProperty('keep');
    expect(r.nextBefore).toBe(780295);
  });

  test('before：跳到 before-1 停在列表（不開文），只回編號小於 before 的、不含置底', async () => {
    const OLD = [
      LIST[0],
      LIST[1],
      LIST[2],
      ' 780293 + 110/13 someone1     □ [問卦] 第三舊',
      '>780294 + 110/13 someone2     □ [問卦] 第二舊',
      ' 780295 + 110/14 someone3     □ [問卦] 第一舊',
      ' 780296 + 110/14 someone4     □ [問卦] 不該出現',
      LIST[6],
    ];
    const core = fakeCore();
    core.aidNavigation.onStart = () => {
      core.buf.lines = OLD;
      core.buf.rows = OLD.length;
    };
    const r = await tool(core, 'ptt_list_articles').execute({ board: 'Gossiping', before: 780296 });
    expect(core.aidNavigation.calls).toEqual([['startBoard', 'Gossiping', { num: 780295 }]]);
    expect(r.articles.map((a) => a.num)).toEqual([780295, 780294, 780293]);
    expect(r.pinned).toEqual([]);
    expect(r.nextBefore).toBe(780293);
  });

  test('before 到第一篇 ⇒ nextBefore null；不合法的 before 拒絕、不開導航', async () => {
    const FIRST = [LIST[0], LIST[1], LIST[2], '>     1 + 1 1/01 someone1     □ [公告] 開板', LIST[6]];
    const core = fakeCore();
    core.aidNavigation.onStart = () => {
      core.buf.lines = FIRST;
      core.buf.rows = FIRST.length;
    };
    const r = await tool(core, 'ptt_list_articles').execute({ board: 'Gossiping', before: 2 });
    expect(r.articles.map((a) => a.num)).toEqual([1]);
    expect(r.nextBefore).toBe(null);
    for (const before of [1, 0, -5, 2.5, 'abc']) {
      const c = fakeCore();
      await expect(tool(c, 'ptt_list_articles').execute({ board: 'Gossiping', before })).rejects.toThrow('before');
      expect(c.aidNavigation.calls).toEqual([]);
    }
  });

  test('導航失敗 ⇒ 帶原因 reject', async () => {
    const core = fakeCore();
    core.aidNavigation.result = { ok: false, error: '切換看板 X 失敗（miss）' };
    await expect(tool(core, 'ptt_list_articles').execute({ board: 'X' })).rejects.toThrow('切換看板 X 失敗');
  });

  test('沒看過主功能表（未登入）⇒ 拒絕，一個導航都不開', async () => {
    const core = fakeCore();
    core.buf.lines = ['請輸入代號，或以 guest 參觀，或以 new 註冊:', '', ''];
    await expect(tool(core, 'ptt_list_articles').execute({ board: 'Gossiping' })).rejects.toThrow('尚未登入');
    expect(core.aidNavigation.calls).toEqual([]);
  });

  test('登入過一次就算（之後畫面不在主功能表也可以）', async () => {
    const core = fakeCore();
    const ts = tools(core);
    core.buf.dispatchEvent(new CustomEvent('screenSettled'));
    core.buf.lines = LIST;
    core.buf.rows = LIST.length;
    await ts.find((t) => t.name === 'ptt_list_articles').execute({ board: 'Gossiping' });
    expect(core.aidNavigation.calls.length).toBe(1);
  });

  test('背景分頁 ⇒ 拒絕並說明要切到前景（計時器被節流，判定會全錯）', async () => {
    const core = fakeCore();
    const t = createAgentTools(core, { pollMs: 5, doc: { hidden: true } }).find((x) => x.name === 'ptt_list_articles');
    await expect(t.execute({ board: 'Gossiping' })).rejects.toThrow('Page.bringToFront');
    expect(core.aidNavigation.calls).toEqual([]);
  });

  test('板名不是英文名 ⇒ 拒絕（不把任意字串打進 PTT）', async () => {
    await expect(tool(fakeCore(), 'ptt_list_articles').execute({ board: '八卦{Enter}' })).rejects.toThrow('英文名');
  });

  test('序列化操作在線上 ⇒ 拒絕', async () => {
    const core = fakeCore();
    core.aidNavigation.active = true;
    await expect(tool(core, 'ptt_list_articles').execute({ board: 'Gossiping' })).rejects.toThrow('不能操作');
  });
});

const STATUS = (page, total, pct, a, b) =>
  `  瀏覽 第 ${page}/${total} 頁 (${pct}%)  目前顯示: 第 ${a}~${b} 行  (y)回應(X%)推文(h)說明(←)離開 `;

const ARTICLE = [
  ' 作者  someuser (暱稱)                                       看板  Gossiping',
  ' 標題  [問卦] 測試',
  ' 時間  Wed Oct 14 21:00:00 2026',
  '內文 A',
  '內文 B',
  '--',
  '※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 1.2.3.4 (臺灣)',
  '※ 文章網址: https://www.ptt.cc/bbs/Gossiping/M.1760446800.A.123.html',
  '推 user1: 推                                                       10/14 21:01',
];

describe('ptt_read_article', () => {
  test('原生 pmore：自己 PgDn 到 100%，以重疊去重，解析出檔頭／內文／推文', async () => {
    const core = fakeCore();
    // 一頁 4 列內容＋1 列狀態；第二頁與第一頁重疊 1 列（內文 A）。
    const pages = [
      [...ARTICLE.slice(0, 4), STATUS(1, 2, 60, 1, 4)],
      [...ARTICLE.slice(3), STATUS(2, 2, 100, 4, 9)],
    ];
    let page = 0;
    const show = () => {
      core.buf.lines = pages[page];
      core.buf.rows = pages[page].length;
      core.buf.pageState = 3;
    };
    core.aidNavigation.onStart = show;
    // collectNative 的 PgDn 是機器序列 ⇒ 走 sendMachineBytes，不走真鍵盤出口 view._send
    // （那條保留懸空 ESC 態、會先問 adoptUserBytes；見 tests/unit/view_send_callers.test.js）。
    core.view._send = (b) => core.sent.push(['userKey', b]);
    core.sendMachineBytes = (b) => {
      core.sent.push(['bytes', b]);
      page++;
      setTimeout(show, 10);
      return true;
    };
    const r = await tool(core, 'ptt_read_article').execute({ board: 'Gossiping', num: 780297 });
    expect(core.aidNavigation.calls).toEqual([['startNum', 'Gossiping', 780297]]);
    expect(core.sent).toEqual([['bytes', '\x1b[6~']]);
    expect(r).toMatchObject({
      board: 'Gossiping',
      num: 780297,
      author: 'someuser',
      title: '[問卦] 測試',
      time: 'Wed Oct 14 21:00:00 2026',
      aid: expect.any(String),
      url: 'https://www.ptt.cc/bbs/Gossiping/M.1760446800.A.123.html',
      complete: true,
    });
    expect(r.content.split('\n').filter((l) => l.startsWith('內文'))).toEqual(['內文 A', '內文 B']);
    expect(r.comments).toEqual([expect.objectContaining({ type: '推', user: 'user1', content: '推' })]);
  });

  // 自己翻頁的整段都要佔著線路：中間插進使用者的鍵或外部連結的跳文，「等下一頁」就等到別的畫面。
  describe('原生 pmore 翻頁期間佔著線路，每一種收尾都放掉', () => {
    // onSend(n, show)：第 n 次 PgDn 之後畫面怎麼變。
    const readWith = async (onSend, args) => {
      const core = fakeCore();
      const page = (n) => [...ARTICLE.slice(0, 4), STATUS(n, 3, n >= 3 ? 100 : n * 30, n, n + 3)];
      const show = (lines) => {
        core.buf.lines = lines;
        core.buf.rows = lines.length;
        core.buf.pageState = 3;
      };
      const during = [];
      core.aidNavigation.onStart = () => show(page(1));
      let n = 0;
      core.sendMachineBytes = () => {
        during.push(serializedOpHint(core));
        n++;
        const mine = n;
        setTimeout(() => {
          during.push(serializedOpHint(core));
          onSend(mine, show, page, core);
        }, 10);
        return true;
      };
      let result;
      try {
        result = await tool(core, 'ptt_read_article').execute({ board: 'Test', num: 5, ...args });
      } catch (e) {
        result = e;
      }
      expect(during.length).toBeGreaterThan(0);
      for (const h of during) expect(h).toMatch(/讀取文章/);
      expect(serializedOpHint(core)).toBe(null);
      return result;
    };

    test('翻到底', async () => {
      const r = await readWith((n, show, page) => show(page(n + 1)));
      expect(r.complete).toBe(true);
    });

    test('翻到一半畫面不是文章了', async () => {
      const r = await readWith((n, show, page) => show(n === 1 ? page(2) : MAIN_MENU), { timeoutMs: 200 });
      expect(r.complete).toBe(false);
    });

    test('PTT 沒反應、逾時', async () => {
      const r = await readWith(() => {}, { timeoutMs: 60 });
      expect(r.complete).toBe(false);
    });

    test('送鍵那一刻丟例外', async () => {
      const core = fakeCore();
      core.aidNavigation.onStart = () => {
        core.buf.lines = [...ARTICLE.slice(0, 4), STATUS(1, 2, 60, 1, 4)];
        core.buf.rows = 5;
      };
      core.sendMachineBytes = () => {
        throw new Error('斷線');
      };
      await expect(tool(core, 'ptt_read_article').execute({ board: 'Test', num: 5 })).rejects.toThrow('斷線');
      expect(serializedOpHint(core)).toBe(null);
    });

    test('落地後線路已經被別的功能拿走 ⇒ 不送鍵，也不放掉別人的', async () => {
      const core = fakeCore();
      core.aidNavigation.onStart = () => {
        core.buf.lines = [...ARTICLE.slice(0, 4), STATUS(1, 2, 60, 1, 4)];
        core.buf.rows = 5;
        acquireWire(core, 'fooInFlight', '忙著做 foo', 0);
      };
      core.sendMachineBytes = vi.fn();
      const r = await tool(core, 'ptt_read_article').execute({ board: 'Test', num: 5 });
      expect(core.sendMachineBytes).not.toHaveBeenCalled();
      expect(r.complete).toBe(false);
      expect(serializedOpHint(core)).toBe('忙著做 foo');
    });
  });

  test('好讀模式開著：不自己送鍵，等累積頁翻到底且不再長', async () => {
    const core = fakeCore();
    core.view.useEasyReadingMode = true;
    const er = core.easyReading;
    core.aidNavigation.onStart = () => {
      er._enabled = true;
      er.easyReadingReachedPageEnd = false;
      core.buf.pageLines = ARTICLE.slice(0, 3);
      setTimeout(() => {
        core.buf.pageLines = ARTICLE.slice();
        er.easyReadingReachedPageEnd = true;
      }, 20);
    };
    const r = await tool(core, 'ptt_read_article').execute({ board: 'Gossiping', aid: '#1gIeu-3A' });
    expect(core.aidNavigation.calls).toEqual([['startExternal', '1gIeu-3A', 'Gossiping']]);
    expect(core.sent).toEqual([]);
    expect(r.complete).toBe(true);
    expect(r.num).toBe(null);
    expect(r.comments.length).toBe(1);
  });

  // after(core)：讀到一半（已經有 3 列）時畫面怎麼變。
  const readInterrupted = (after) => {
    const core = fakeCore();
    core.view.useEasyReadingMode = true;
    core.view._articleInstanceId = 1;
    core.aidNavigation.onStart = () => {
      core.easyReading._enabled = true;
      core.easyReading.easyReadingReachedPageEnd = false;
      core.view._articleInstanceId = 2;
      core.buf.pageLines = ARTICLE.slice(0, 4);
      setTimeout(() => after(core), 20);
    };
    return tool(core, 'ptt_read_article').execute({ board: 'Gossiping', num: 780297, timeoutMs: 1000 });
  };

  test('好讀讀到一半使用者自己開了別篇 ⇒ 停手，只交出要求的那篇已讀到的部分、complete: false', async () => {
    const r = await readInterrupted((core) => {
      core.buf.pageLines = [
        ' 作者  other (別人)                                          看板  Gossiping',
        ' 標題  [閒聊] 使用者點開的別篇',
        ' 時間  Thu Oct 15 08:00:00 2026',
        '別篇內文',
      ];
      core.view._articleInstanceId = 3;
      core.easyReading.easyReadingReachedPageEnd = true;
    });
    expect(r).toMatchObject({ title: '[問卦] 測試', author: 'someuser', complete: false });
    expect(r.content).toContain('內文 A');
    expect(r.content).not.toContain('別篇內文');
  });

  test('好讀自己從頭重讀同一篇（文章 id 也會換）⇒ 照常讀完', async () => {
    const r = await readInterrupted((core) => {
      core.buf.pageLines = [];
      setTimeout(() => {
        core.buf.pageLines = ARTICLE.slice();
        core.view._articleInstanceId = 3;
        core.easyReading.easyReadingReachedPageEnd = true;
      }, 20);
    });
    expect(r).toMatchObject({ title: '[問卦] 測試', complete: true });
    expect(r.comments).toHaveLength(1);
  });

  test('num／aid／pinned 都沒給 ⇒ 拒絕', async () => {
    await expect(tool(fakeCore(), 'ptt_read_article').execute({ board: 'Gossiping' })).rejects.toThrow('擇一');
  });

  test('pinned：走 startPinned 開置底文，num 回 null、aid 取自全文網址', async () => {
    const core = fakeCore();
    core.aidNavigation.onStart = () => {
      core.buf.lines = [...ARTICLE, STATUS(1, 1, 100, 1, 7)];
      core.buf.rows = ARTICLE.length + 1;
      core.buf.pageState = 3;
    };
    const r = await tool(core, 'ptt_read_article').execute({ board: 'Gossiping', pinned: 0 });
    expect(core.aidNavigation.calls).toEqual([['startPinned', 'Gossiping', 0]]);
    expect(r.num).toBe(null);
    expect(r.url).toContain('M.1760446800');
    expect(r.complete).toBe(true);
  });

  test('pinned 不是 0 起整數 ⇒ 拒絕、不開導航', async () => {
    for (const pinned of [-1, 1.5, 'x']) {
      const core = fakeCore();
      await expect(tool(core, 'ptt_read_article').execute({ board: 'Gossiping', pinned })).rejects.toThrow('pinned');
      expect(core.aidNavigation.calls).toEqual([]);
    }
  });
});

test('findArticleUrl：轉錄標頭之後、看板不符、內文貼的網址都不算本篇', () => {
  const origin = '※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 1.2.3.4 (臺灣)';
  const url = '※ 文章網址: https://www.ptt.cc/bbs/Gossiping/M.1760446800.A.123.html';
  expect(findArticleUrl([origin, url], 'gossiping')).toMatchObject({ board: 'Gossiping', url: expect.stringContaining('M.1760446800') });
  expect(findArticleUrl(['※ [本文轉錄自 Gossiping 看板 #1gIeu-3A ]', origin, url], 'Gossiping')).toBe(null);
  expect(findArticleUrl([origin, url], 'C_Chat')).toBe(null);
  // 系統寫的那行緊接在「※ 發信站」之後（edit.c#addsimplesignature＋bbs.c 的 file_appendf）；
  // 內文貼的同板網址沒有 ⇒ 不是本篇。
  expect(findArticleUrl(['前情提要：', url], 'Gossiping')).toBe(null);
  // 內文整段貼了同板另一篇的結尾（也有發信站＋網址）：兩組不同 ⇒ 分不出本篇。
  const other = '※ 文章網址: https://www.ptt.cc/bbs/Gossiping/M.1700000000.A.ABC.html';
  expect(findArticleUrl([origin, other, '內文', origin, url], 'Gossiping')).toBe(null);
  // 同一組出現兩次照常認得。
  expect(findArticleUrl([origin, url, origin, url], 'Gossiping')).toMatchObject({ board: 'Gossiping' });
});

describe('ptt_read_screen／ptt_send_keys', () => {
  test('read_screen 回傳去尾空白的列、畫面種類、游標', () => {
    const core = fakeCore();
    core.buf.lines = ['【主功能表】  ', 'abc', ''];
    expect(tool(core, 'ptt_read_screen').execute({})).toEqual({
      connected: true,
      page: 'menu',
      rows: ['【主功能表】', 'abc', ''],
      cursor: { row: 1, col: 2 },
      busy: null,
    });
  });

  test('send_keys：文字走 _convSend、具名鍵走 _send，等 screenSettled 後回畫面', async () => {
    const core = fakeCore();
    const p = tool(core, 'ptt_send_keys').execute({ keys: '中{Enter}' });
    expect(core.sent).toEqual([['text', '中'], ['bytes', '\r']]);
    core.buf.lines[1] = 'changed';
    core.buf.dispatchEvent(new CustomEvent('screenSettled'));
    const r = await p;
    expect(r.settled).toBe(true);
    expect(r.rows[1]).toBe('changed');
  });

  test('send_keys 逾時回 settled:false；忙碌或未連線拒絕且不送', async () => {
    expect((await tool(fakeCore(), 'ptt_send_keys').execute({ keys: 'x', timeoutMs: 10 })).settled).toBe(false);
    const busy = fakeCore();
    busy.aidNavigation.active = true;
    await expect(tool(busy, 'ptt_send_keys').execute({ keys: 'x' })).rejects.toThrow('不能操作');
    expect(busy.sent).toEqual([]);
    await expect(tool(fakeCore({ connectState: 2 }), 'ptt_send_keys').execute({ keys: 'x' })).rejects.toThrow(
      '尚未連線'
    );
  });
});

describe('installAgentTools', () => {
  const NAMES = ['ptt_list_articles', 'ptt_read_article', 'ptt_read_screen', 'ptt_send_keys'];

  test('掛 window.pttAgent；沒有 WebMCP 時不註冊', async () => {
    const win = { navigator: {} };
    installAgentTools(fakeCore(), win, {});
    expect(win.pttAgent.list().map((t) => t.name)).toEqual(NAMES);
    expect(win.pttAgent.help).toContain('pttAgent.list()');
    expect((await win.pttAgent.call('ptt_read_screen')).page).toBe('menu');
    await expect(win.pttAgent.call('nope')).rejects.toThrow('未知的工具');
  });

  test('有 document.modelContext 就註冊每個工具，回 MCP text content', async () => {
    const registered = [];
    const doc = { modelContext: { registerTool: (t) => registered.push(t) } };
    installAgentTools(fakeCore(), { navigator: {} }, doc);
    expect(registered.map((t) => t.name)).toEqual(NAMES);
    const out = await registered.find((t) => t.name === 'ptt_read_screen').execute({});
    expect(out.content[0].type).toBe('text');
    expect(JSON.parse(out.content[0].text).page).toBe('menu');
  });

  test('舊名 navigator.modelContext 也認', () => {
    const registerTool = vi.fn();
    installAgentTools(fakeCore(), { navigator: { modelContext: { registerTool } } }, {});
    expect(registerTool).toHaveBeenCalledTimes(NAMES.length);
  });

  test('留一個 meta 提示給掃 DOM 的 agent', () => {
    const appended = [];
    const doc = { head: { appendChild: (n) => appended.push(n) }, createElement: () => ({}) };
    installAgentTools(fakeCore(), { navigator: {} }, doc);
    expect(appended[0]).toMatchObject({ name: 'ai-agent-tools' });
  });
});

test('重連後還沒登入（含畫面仍是上一條連線的主功能表）⇒ 高階工具拒絕，不把板名打進代號欄', async () => {
  const core = fakeCore({ conn: {} });
  let stale = false;
  core.autoLogin = { screenIsStale: () => stale };
  const t = tool(core, 'ptt_list_articles');
  await t.execute({ board: 'Test' });
  expect(core.aidNavigation.calls).toHaveLength(1);
  core.conn = {}; // 重連：新的連線物件，畫面還沒清
  stale = true;
  await expect(t.execute({ board: 'Test' })).rejects.toThrow('尚未登入');
  stale = false;
  core.buf.lines = ['請輸入代號，或以 new 註冊:', '', ''];
  await expect(t.execute({ board: 'Test' })).rejects.toThrow('尚未登入');
  expect(core.aidNavigation.calls).toHaveLength(1);
});

describe('PTT 限速中', () => {
  const slowCore = () => fakeCore({ activitySlow: { current: () => ({ time: '14:30', reason: '操作太頻繁' }) } });

  test.each([
    ['ptt_list_articles', { board: 'C_Chat' }],
    ['ptt_read_article', { board: 'C_Chat', num: 5 }],
    ['ptt_send_keys', { keys: '{Down}' }],
  ])('%s 直接回報限速中與到幾點，一個 byte 都不送', async (name, args) => {
    const core = slowCore();
    await expect(tool(core, name).execute(args)).rejects.toThrow(/PTT 限速中（到 14:30）.*操作太頻繁/);
    expect(core.sent).toEqual([]);
    expect(core.aidNavigation.calls).toEqual([]);
  });

  test('ptt_read_screen 不擋', () => {
    expect(tool(slowCore(), 'ptt_read_screen').execute({}).connected).toBe(true);
  });
});

describe('每分鐘次數上限', () => {
  test.each([
    ['{PgDn}{Down}{Left}{End}', 0],
    ['{Enter}', 1],
    ['{Right}{Left}{Right}', 2],
    ['sC_Chat{Enter}', 1], // 輸入欄內容算在那個 ⏎
    ['123{Enter}{Enter}', 2],
    ['rq[', 3],
    ['  ', 0], // 空白＝翻頁
    ['x'.repeat(500), AGENT_RATE_LIMIT],
  ])('ptt_send_keys %s 算 %i 次', (keys, cost) => {
    expect(keySpecCost(parseKeySpec(keys))).toBe(cost);
  });

  test('滑動視窗：滿了回還要等多久、不記帳；最舊的過期就放行', () => {
    let t = 1000;
    const cap = createRateCap(3, 100, () => t);
    expect(cap.take(1)).toBe(0);
    t += 40;
    expect(cap.take(2)).toBe(0);
    t += 10;
    expect(cap.take(1)).toBe(50); // 等第 1 個過期
    expect(cap.take(2)).toBe(90); // 要再等第 2 個
    expect(cap.take(0)).toBe(0);
    t += 50;
    expect(cap.take(1)).toBe(0);
    expect(cap.take(1)).toBe(40);
  });

  describe('工具', () => {
    let now;
    beforeEach(() => {
      now = 1e12;
      vi.spyOn(Date, 'now').mockImplementation(() => now);
    });
    afterEach(() => vi.restoreAllMocks());

    test('三個工具共用一份：滿了回「太快了」與要等幾秒，一個 byte 都不送；過了照常', async () => {
      const core = fakeCore();
      const all = tools(core);
      const call = (name, args) => all.find((t) => t.name === name).execute(args);
      for (let i = 0; i < AGENT_RATE_LIMIT - 2; i++) await call('ptt_list_articles', { board: 'Test' });
      const started = core.aidNavigation.calls.length;
      now += 20 * 1000;
      // 還剩 2 個：#代碼要 3 個。
      await expect(call('ptt_read_article', { board: 'Test', aid: '1gIeu-3A' })).rejects.toThrow(/太快了.*等 40 秒/);
      expect(core.aidNavigation.calls).toHaveLength(started);
      void call('ptt_send_keys', { keys: '{Enter}{Enter}', timeoutMs: 1 });
      expect(core.sent).toHaveLength(2);
      await expect(call('ptt_send_keys', { keys: '{Enter}' })).rejects.toThrow('太快了');
      expect(core.sent).toHaveLength(2);
      void call('ptt_send_keys', { keys: '{PgDn}', timeoutMs: 1 }); // 翻頁不算
      expect(core.sent).toHaveLength(3);
      expect(call('ptt_read_screen', {}).connected).toBe(true);
      now += AGENT_RATE_WINDOW_MS - 20 * 1000;
      await call('ptt_list_articles', { board: 'Test' });
      expect(core.aidNavigation.calls).toHaveLength(started + 1);
    });

    test('重連不歸零；被別的理由拒絕的不算次數', async () => {
      const core = fakeCore({ conn: {} });
      const t = tool(core, 'ptt_list_articles');
      core.aidNavigation.active = true;
      for (let i = 0; i < AGENT_RATE_LIMIT; i++) await expect(t.execute({ board: 'Test' })).rejects.toThrow('不能操作');
      core.aidNavigation.active = false;
      for (let i = 0; i < AGENT_RATE_LIMIT; i++) await t.execute({ board: 'Test' });
      core.conn = {};
      await expect(t.execute({ board: 'Test' })).rejects.toThrow('太快了');
    });

    test('編輯器裡打字不算', () => {
      const core = fakeCore();
      core.buf.pageState = 6;
      const t = tool(core, 'ptt_send_keys');
      for (let i = 0; i < 3; i++) void t.execute({ keys: '字'.repeat(AGENT_RATE_LIMIT), timeoutMs: 1 });
      expect(core.sent).toHaveLength(3);
    });
  });
});
