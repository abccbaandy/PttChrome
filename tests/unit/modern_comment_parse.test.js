// 新格式推文（post.svc）與舊格式（推/噓/→ 單列）並存的解析。
//
// 依據（CONFIRMED @ pttbbs 908bb063，PTT 端是否已全面上線未知 ⇒ 新舊一律兩種都吃）：
//   service/post/storage/engine.go#RenderFullPostText
//     "[%d] %s %s\n"（Sequence, Author, creation） ＋ 每行內容 "  <content>"
//     creation ＝ `[<IP> ]` ＋ `01/02/2006 15:04`
//   mbbsd/pmore.c#mf_display_comment_header
//     `[N] ` ＋ id ＋ 右靠 creation；內容列前 2 格空白換成 `│`；只在最後一個「※ 」
//     列之後（comments_start）。
// 畫面列文字照上面的規則手組（不是從被測程式反推）。
import {
  parseComment,
  parseModernCommentHeader,
  annotateComment,
  ModernCommentThread,
  FloorCounter,
  FilterChipCounter,
  commentIdHit,
} from '../../src/js/comment_parse';
import { groupSameAuthorRuns } from '../../src/js/comment_merge';
import { parseArticleLines } from '../../src/js/agent_parse';
import { computeAnnotations } from '../../src/js/screen_annotations';
import { row, seg } from './helpers/screen_fixtures';

// pmore 的右靠：headerw 78（80 欄），creation 靠右貼齊 col 77。
function header(n, id, creation) {
  const left = '[' + n + '] ' + id;
  return left + ' '.repeat(78 - left.length - creation.length) + creation;
}
const H1 = header(1, 'someuser', '10/16/2026 13:45');
const H2_IP = header(2, 'badguy', '1.2.3.4 10/16/2026 13:46');
const LEGACY = '推 olduser: 舊格式推文                                         10/16 13:40';

describe('parseModernCommentHeader', () => {
  test('標頭列：樓號、id（小寫）、id 起始欄', () => {
    expect(parseModernCommentHeader(H1)).toEqual({ seq: 1, userid: 'someuser', user: 'someuser', idCol: 4 });
    expect(parseModernCommentHeader(header(123, 'Abc12', '10/16/2026 13:45'))).toEqual({
      seq: 123,
      userid: 'abc12',
      user: 'Abc12',
      idCol: 6,
    });
  });

  // 典雅邊框主題（comments.c#comment_themes）：標頭前多「╭ 」（第一則）／「├ 」（其他），
  // id 與 creation 之間用 ─ 填。upstream 原始碼產的實畫面另由 ptt_src_screens.test.js 守。
  test('典雅邊框：「╭ 」「├ 」前綴、─ 填充也認，id 欄往右 3 格', () => {
    expect(parseModernCommentHeader('╭ [1] alice ──────── 1.2.3.4 10/28/2026 12:00')).toEqual({
      seq: 1,
      userid: 'alice',
      user: 'alice',
      idCol: 7,
    });
    expect(parseModernCommentHeader('├ [12] Bob ──────────── 10/28/2026 12:01')).toMatchObject({ seq: 12, userid: 'bob', idCol: 8 });
    expect(parseModernCommentHeader('╰ [1] alice ──── 10/28/2026 12:00')).toBeNull();
  });

  // 刪除的推文（engine.go#RenderFullPostText）：單列、沒有 creation。
  test('刪除的推文：「留言已刪除」「留言不顯示 (原因)」兩種都認，帶 deleted', () => {
    expect(parseModernCommentHeader('[4] carol 留言已刪除')).toEqual({
      seq: 4,
      userid: 'carol',
      user: 'carol',
      idCol: 4,
      deleted: '留言已刪除',
    });
    expect(parseModernCommentHeader('├ [5] dave 留言不顯示 (廣告)')).toMatchObject({ userid: 'dave', deleted: '留言不顯示 (廣告)' });
    // 內文裡長得像但不是整列的
    expect(parseModernCommentHeader('[4] carol 留言已刪除了')).toBeNull();
    expect(parseModernCommentHeader('[4] carol 說他的留言已刪除')).toBeNull();
  });

  test('帶 IP 的 creation 也認', () => {
    expect(parseModernCommentHeader(H2_IP)).toMatchObject({ seq: 2, userid: 'badguy' });
  });

  test('內文裡的「[1] 某某 …」沒有列尾 creation ⇒ 不認', () => {
    expect(parseModernCommentHeader('[1] someone 說的那段話')).toBeNull();
    expect(parseModernCommentHeader('[1] someone 10/16 13:45')).toBeNull();
  });

  test('id 不合 is_validuserid 形狀 ⇒ 不認（fail-safe）', () => {
    expect(parseModernCommentHeader(header(1, '1abc', '10/16/2026 13:45'))).toBeNull();
    expect(parseModernCommentHeader(header(1, 'a', '10/16/2026 13:45'))).toBeNull();
    expect(parseModernCommentHeader(header(1, 'abcdefghijklm', '10/16/2026 13:45'))).toBeNull();
  });

  test('舊格式推文不受影響、也不被誤認成新格式', () => {
    expect(parseComment(LEGACY)).toMatchObject({ type: '推', userid: 'olduser' });
    expect(parseModernCommentHeader(LEGACY)).toBeNull();
    expect(parseComment(H1)).toBeNull();
  });
});

describe('annotateComment：新格式', () => {
  const ctxOf = (o = {}) => ({
    blacklist: new Set(['badguy']),
    showFloorNumbers: true,
    floorCounter: new FloorCounter(),
    highlightAuthor: true,
    articleAuthor: 'someuser',
    modernThread: new ModernCommentThread(),
    ...o,
  });

  test('標頭列：推文者、原PO 高亮欄，不編本地樓層（[N] 就是樓號）', () => {
    const a = annotateComment(H1, ctxOf());
    expect(a).toMatchObject({ modern: true, userid: 'someuser', pusher: 'someuser', hidden: false });
    expect(a.floor).toBeUndefined();
    expect([a.authorIdStart, a.authorIdEnd]).toEqual([4, 12]);
  });

  test('自己的推文（新格式標頭）⇒ authorIdKind self，同一個 id 欄', () => {
    const a = annotateComment(H1, ctxOf({ articleAuthor: 'other', selfId: 'someuser' }));
    expect([a.authorIdStart, a.authorIdEnd, a.authorIdKind]).toEqual([4, 12, 'self']);
  });

  test('提到我（新格式）：標在含那段字的 │ 內容列；自己那一則的內容不算', () => {
    const ctx = ctxOf({ selfId: 'meuser' });
    const rows = [H1, '│第一行沒有', '│第二行 @MeUser 看這', ''];
    const anns = rows.map((t) => annotateComment(t, ctx));
    expect(anns[0].mentionsSelf).toBeUndefined();
    // 續行一律標 modernBody（P60 手機卡片從 modernBodyCol 讀內容：「│」2 格，後面沒有空白）。
    expect(anns[1]).toMatchObject({ hidden: false, modernBody: true, modernBodyCol: 2 });
    expect(anns[1].mentionsSelf).toBeUndefined();
    expect(anns[2]).toMatchObject({ hidden: false, modernBody: true, modernBodyCol: 2, mentionsSelf: true });
    const own = ctxOf({ selfId: 'someuser' });
    expect([H1, '│someuser 自己'].map((t) => annotateComment(t, own))[1].mentionsSelf).toBeUndefined();
  });

  test('黑名單：標頭與其後的 │ 內容列一起藏，遇到非內容列就停', () => {
    const ctx = ctxOf();
    const rows = [H2_IP, '│第一行', '│第二行', H1, '│別人的內容', ''];
    const anns = rows.map((t) => annotateComment(t, ctx));
    expect(anns[0]).toMatchObject({ hidden: true, userid: 'badguy' });
    expect(anns[1]).toEqual({ hidden: true, modernBody: true });
    expect(anns[2]).toEqual({ hidden: true, modernBody: true });
    expect(anns[3]).toMatchObject({ hidden: false, userid: 'someuser' });
    expect(anns[4]).toMatchObject({ hidden: false, modernBody: true, modernBodyCol: 2 });
    expect(anns[5]).toBeNull();
  });

  test('「│ 」後面的一格空白算縮排：內容從第 3 格起', () => {
    const ctx = ctxOf();
    expect([H1, '│ 內容'].map((t) => annotateComment(t, ctx))[1]).toMatchObject({ modernBodyCol: 3 });
  });

  test('標頭之前就出現的 │ 列（一般內文）不受影響', () => {
    const ctx = ctxOf();
    expect(annotateComment('│表格線', ctx)).toBeNull();
  });

  test('沒有 thread（反向讀取 tail）：標頭照認、內容列不標', () => {
    const ctx = ctxOf({ modernThread: undefined });
    expect(annotateComment(H2_IP, ctx)).toMatchObject({ hidden: true });
    expect(annotateComment('│內容', ctx)).toBeNull();
  });

  test('新舊並存：新留言之前的舊格式照編樓層，之後的不編（樓號由 PTT 編，自己數的會跟它打架）；夾在中間的舊推文結束新格式那一則', () => {
    const ctx = ctxOf();
    const meta = '※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 1.2.3.4';
    const rows = [meta, LEGACY, H2_IP, '│藏起來', LEGACY, '│這列不是任何一則的內容'];
    const anns = rows.map((t) => annotateComment(t, ctx));
    expect(anns[1].floor).toMatchObject({ seq: 1 });
    expect(anns[2]).toMatchObject({ modern: true, hidden: true });
    expect(anns[3]).toMatchObject({ hidden: true });
    expect(anns[4]).toMatchObject({ type: '推', floor: undefined });
    expect(anns[5]).toBeNull();
  });
});

describe('同作者推文合併不碰新格式', () => {
  test('連續兩則同作者的新格式標頭不組成 run', () => {
    const a = { userid: 'x', modern: true };
    expect(groupSameAuthorRuns([a, a, a])).toEqual([]);
  });
  test('舊格式照常合併', () => {
    const a = { userid: 'x' };
    expect(groupSameAuthorRuns([a, a])).toEqual([{ userid: 'x', rows: [0, 1] }]);
  });
});

describe('agent_parse.parseArticleLines：新舊推文都收', () => {
  test('新格式標頭＋多列內容合成一則，舊格式照舊', () => {
    const r = parseArticleLines([
      '作者  poster (暱稱) 看板  Test',
      '標題  [測試] 新格式',
      '內文',
      '※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 1.2.3.4',
      LEGACY,
      H2_IP,
      '│第一行',
      '│第二行',
    ]);
    expect(r.comments).toHaveLength(2);
    expect(r.comments[0]).toMatchObject({ type: '推', user: 'olduser' });
    expect(r.comments[1]).toEqual({
      type: 'modern',
      seq: 2,
      user: 'badguy',
      content: '第一行\n第二行',
      ip: '1.2.3.4',
      time: '10/16/2026 13:46',
    });
    expect(r.content).not.toContain('第一行');
  });
});

// ── upstream 87c3a1f3 之後的格式（CONFIRMED @ pttbbs 87c3a1f3）────────────────────
//   檔案：service/post/storage/engine.go "|id[!]|第一行|creation|[~]N" ＋ "| 續行"
//   畫面：mbbsd/comments.c#comment_render_modern_header
//     經典醒目／單純易讀：`id: 內容` ＋ 空白填 ＋ meta ＋ ` [N]`，樓號貼齊 col 78（max_width 79）
//     對齊顯示：id 前補空白到 IDLEN（12）格
//     meta 依塞得下的程度：IP 日期 時間 → IP 月/日 時間 → 日期 時間 → 月/日 時間 → 時間 → 不印
//   續行：comment_render_body_prefix 印 cur_header_width（id 寬＋2；對齊顯示 14）格空白再接原文。
// 畫面列文字照上面的規則手組（不是從被測程式反推）；upstream 實際產的畫面另由
// ptt_src_screens.test.js 的 modern_comments 守。
function pipeHeader(id, content, meta, floor, { aligned = false, mark = '' } = {}) {
  const left = (mark ? mark + ' ' : '') + (aligned ? ' '.repeat(Math.max(0, 12 - id.length)) : '') + id + ': ' + content;
  const right = (meta ? meta + ' ' : '') + '[' + floor + ']';
  const w = (t) => [...t].reduce((n, ch) => n + (ch.charCodeAt(0) > 0x7f ? 2 : 1), 0);
  return left + ' '.repeat(Math.max(1, 79 - w(left) - w(right))) + right;
}
const P1 = pipeHeader('alice', '第一則推文', '1.2.3.4 10/28/2026 12:00', '1');
const P2 = pipeHeader('badguy', '壞話第一行', '10/28/2026 12:01', '2');
const P2_BODY = ' '.repeat('badguy'.length + 2) + '壞話第二行';

describe('parseModernCommentHeader：87c3a1f3 之後（id: 內容 … [N]）', () => {
  test('經典／單純：id 從第 0 欄、內容、IP、時間、樓號、續行起始欄', () => {
    expect(parseModernCommentHeader(P1)).toEqual({
      seq: 1,
      userid: 'alice',
      user: 'alice',
      idCol: 0,
      bodyCol: 7,
      bodyIdx: 7,
      contPrefix: 'alice: ',
      content: '第一則推文',
      ip: '1.2.3.4',
      time: '10/28/2026 12:00',
    });
  });

  test('對齊顯示：id 靠右補到 12 格，id 欄與續行欄跟著右移', () => {
    const h = parseModernCommentHeader(pipeHeader('nina', '原PO回覆', '10/28/2026 12:05', '3', { aligned: true }));
    expect(h).toMatchObject({ seq: 3, userid: 'nina', idCol: 8, bodyCol: 14, content: '原PO回覆', ip: null });
    // 補的空白不是補到 12 格 ⇒ 不是 pmore 畫的
    expect(parseModernCommentHeader('  ' + P1)).toBeNull();
  });

  test('改過的樓號 [~N]、刪除的兩種內容', () => {
    expect(parseModernCommentHeader(pipeHeader('erin', '最後一則', '10/28/2026 12:10', '~6'))).toMatchObject({ seq: 6 });
    expect(parseModernCommentHeader(pipeHeader('carol', '留言已刪除', '10/28/2026 12:06', '4'))).toMatchObject({
      deleted: '留言已刪除',
    });
    expect(parseModernCommentHeader(pipeHeader('dave', '留言已隱藏 (廣告)', '10/28/2026 12:07', '5'))).toMatchObject({
      deleted: '留言已隱藏 (廣告)',
    });
    expect(parseModernCommentHeader(P1).deleted).toBeUndefined();
  });

  test('meta 塞不下時退成短日期或只剩時間也認；連時間都沒有就不認（fail-safe）', () => {
    expect(parseModernCommentHeader(pipeHeader('alice', '長', '1.2.3.4 10/28 12:00', '1'))).toMatchObject({
      ip: '1.2.3.4',
      time: '10/28 12:00',
    });
    expect(parseModernCommentHeader(pipeHeader('alice', '長', '12:00', '1'))).toMatchObject({ ip: null, time: '12:00' });
    expect(parseModernCommentHeader(pipeHeader('alice', '很長很長', '', '1'))).toBeNull();
  });

  test('內文裡的「someone: 某句話」或結尾剛好有 [N] 但沒有時間 ⇒ 不認', () => {
    expect(parseModernCommentHeader('someone: 我覺得這樣不行')).toBeNull();
    expect(parseModernCommentHeader('note: 參考資料 [1]')).toBeNull();
    expect(parseModernCommentHeader('1abc: 內容 10/28/2026 12:00 [1]')).toBeNull();
  });

  test('舊格式推文不會被認成新格式，新格式也不會被認成舊格式', () => {
    expect(parseModernCommentHeader(LEGACY)).toBeNull();
    expect(parseComment(P1)).toBeNull();
  });
});

describe('annotateComment：87c3a1f3 之後', () => {
  const ctxOf = (o = {}) => ({
    blacklist: new Set(['badguy']),
    showFloorNumbers: true,
    floorCounter: new FloorCounter(),
    highlightAuthor: true,
    articleAuthor: 'alice',
    modernThread: new ModernCommentThread(),
    ...o,
  });

  test('黑名單：標頭與縮到內容欄的續行一起藏；縮排對不上的列不算續行', () => {
    const ctx = ctxOf();
    const rows = [P2, P2_BODY, P1, ' '.repeat(7) + '別人的續行', '   縮排不對', ''];
    const anns = rows.map((t) => annotateComment(t, ctx));
    expect(anns[0]).toMatchObject({ modern: true, hidden: true, userid: 'badguy' });
    expect(anns[1]).toEqual({ hidden: true, modernBody: true });
    expect(anns[2]).toMatchObject({ hidden: false, userid: 'alice' });
    expect(anns[2].floor).toBeUndefined();
    expect(anns[3]).toMatchObject({ hidden: false, modernBody: true, modernBodyCol: 7 });
    expect(anns[4]).toBeNull();
    expect(anns[5]).toBeNull();
  });

  test('黑名單那一則的續行之後接到不同縮排的列 ⇒ 停止藏', () => {
    const ctx = ctxOf();
    const anns = [P2, P2_BODY, ' '.repeat(7) + '縮到別人的欄'].map((t) => annotateComment(t, ctx));
    expect(anns[2]).toBeNull();
  });

  test('原PO 高亮落在 id 那幾格（對齊顯示右移）', () => {
    const a = annotateComment(pipeHeader('alice', '嗨', '10/28/2026 12:00', '1', { aligned: true }), ctxOf());
    expect([a.authorIdStart, a.authorIdEnd]).toEqual([7, 12]);
  });

  test('提到我：內容在標頭列上就標標頭列，在續行就標續行；自己的不算', () => {
    const ctx = ctxOf({ selfId: 'meuser' });
    const head = pipeHeader('bob', '找 @meuser', '10/28/2026 12:00', '3');
    expect(annotateComment(head, ctx)).toMatchObject({ mentionsSelf: true });
    const ctx2 = ctxOf({ selfId: 'meuser' });
    const anns = [pipeHeader('bob', '第一行', '10/28/2026 12:00', '3'), '     MeUser 看這'].map((t) => annotateComment(t, ctx2));
    expect(anns[0].mentionsSelf).toBeUndefined();
    expect(anns[1]).toMatchObject({ hidden: false, modernBody: true, modernBodyCol: 5, mentionsSelf: true });
    const own = ctxOf({ selfId: 'bob' });
    expect(annotateComment(head.replace('@meuser', '@bob'), own).mentionsSelf).toBeUndefined();
  });
});

describe('agent_parse.parseArticleLines：87c3a1f3 之後', () => {
  test('標頭列的內容＋續行合成一則，刪除的帶 deleted、後面不接續行', () => {
    const r = parseArticleLines([
      '作者  poster (暱稱) 看板  Test',
      '標題  [測試] 新格式',
      '內文',
      '※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 1.2.3.4',
      P2,
      P2_BODY,
      pipeHeader('carol', '留言已刪除', '10/28/2026 12:06', '4'),
      P1,
    ]);
    expect(r.comments).toEqual([
      { type: 'modern', seq: 2, user: 'badguy', content: '壞話第一行\n壞話第二行', ip: null, time: '10/28/2026 12:01' },
      { type: 'modern', seq: 4, user: 'carol', content: '留言已刪除', ip: null, time: '10/28/2026 12:06', deleted: true },
      { type: 'modern', seq: 1, user: 'alice', content: '第一則推文', ip: '1.2.3.4', time: '10/28/2026 12:00' },
    ]);
    expect(r.content).not.toContain('壞話');
  });
});

// ── upstream ea9fe3d6 之後（CONFIRMED @ pttbbs ea9fe3d6）──────────────────────────────
//   檔案：bof/service/nest/storage/engine.go#FormatCommentBlock
//     "RS[*][-|!]id|[~]N|MM/DD/YYYY HH:MM|[ip]|第一行" ＋ 續行 "RS[*]+id|內容"（RS＝0x1e）
//     刪除：- ＝「留言已刪除」、! ＝「留言已移除」或「留言已移除 (原因)」
//   畫面：mbbsd/comments.c#comment_render_modern_header／print_more_prefix
//     經典醒目：標頭 mark_first「推 」＋`id: 內容`…`[N]`；續行 mark_more「→ 」＋`id: 內容`
//     單純易讀：標頭同 87c3a1f3；續行重複 `id: `（灰色）
//     對齊顯示：沒有續行色 ⇒ 續行照舊空白縮到內容欄（14）
// 畫面列文字照上面的規則手組；upstream 實際產的畫面另由 ptt_src_screens.test.js 的 modern_comments 守。
const classicHeader = (id, content, meta, floor) => pipeHeader(id, content, meta, floor, { mark: '推' });
const C2 = classicHeader('badguy', '壞話第一行', '10/28/2026 12:01', '2');

describe('parseModernCommentHeader：ea9fe3d6 之後（經典醒目「推 」、續行重複 id）', () => {
  test('經典醒目：「推 」之後才是 id；id 欄與內容欄是 cell（推是全形），續行字首「→ id: 」', () => {
    const h = parseModernCommentHeader(C2);
    expect(h).toMatchObject({
      seq: 2,
      userid: 'badguy',
      idCol: 3,
      bodyCol: 11,
      bodyIdx: 10,
      contPrefix: '→ badguy: ',
      content: '壞話第一行',
      ip: null,
      time: '10/28/2026 12:01',
    });
    // 「推 id: 」開頭但列尾是 [N] 不是舊格式的「MM/DD HH:MM」⇒ 不會被當成舊格式推文
    expect(parseComment(C2)).toBeNull();
  });

  test('單純易讀：續行字首是「id: 」；對齊顯示沒有字首（只有空白縮排）', () => {
    expect(parseModernCommentHeader(P1).contPrefix).toBe('alice: ');
    const aligned = parseModernCommentHeader(pipeHeader('nina', '嗨', '10/28/2026 12:05', '3', { aligned: true }));
    expect(aligned.contPrefix).toBeNull();
  });

  test('「推 」之後又補空白（不是 pmore 畫的）⇒ 不認；噓／→ 開頭不是標頭', () => {
    expect(parseModernCommentHeader('推 ' + pipeHeader('nina', '嗨', '10/28/2026 12:05', '3', { aligned: true }))).toBeNull();
    expect(parseModernCommentHeader(C2.replace(/^推/, '噓'))).toBeNull();
    expect(parseModernCommentHeader(C2.replace(/^推/, '→'))).toBeNull();
  });

  test('板主移除的內容「留言已移除 (原因)」／「留言已移除」算刪除', () => {
    expect(parseModernCommentHeader(classicHeader('dave', '留言已移除 (廣告)', '10/28/2026 12:07', '5'))).toMatchObject({
      deleted: '留言已移除 (廣告)',
    });
    expect(parseModernCommentHeader(pipeHeader('dave', '留言已移除', '10/28/2026 12:07', '5'))).toMatchObject({
      deleted: '留言已移除',
    });
  });
});

describe('annotateComment：ea9fe3d6 之後', () => {
  const ctxOf = (o = {}) => ({
    blacklist: new Set(['badguy']),
    showFloorNumbers: true,
    floorCounter: new FloorCounter(),
    highlightAuthor: true,
    articleAuthor: 'alice',
    modernThread: new ModernCommentThread(),
    ...o,
  });

  test('經典醒目：黑名單連「→ id: 」續行一起藏；別人的「→ id: 」不算續行', () => {
    const ctx = ctxOf();
    const rows = [C2, '→ badguy: 壞話第二行', '→ alice: 不是這一則', ''];
    const anns = rows.map((t) => annotateComment(t, ctx));
    expect(anns[0]).toMatchObject({ modern: true, hidden: true, userid: 'badguy' });
    expect(anns[1]).toEqual({ hidden: true, modernBody: true });
    expect(anns[2]).toBeNull();
  });

  test('單純易讀：「id: 」續行接在同一則下，內容欄＝標頭的內容欄；原PO 高亮落在「推 」之後', () => {
    const ctx = ctxOf();
    const anns = [P1, 'alice: 第二行', 'bob: 別人'].map((t) => annotateComment(t, ctx));
    expect(anns[1]).toMatchObject({ hidden: false, modernBody: true, modernBodyCol: 7 });
    expect(anns[2]).toBeNull();
    const c = annotateComment(classicHeader('alice', '嗨', '10/28/2026 12:00', '1'), ctxOf());
    expect([c.authorIdStart, c.authorIdEnd]).toEqual([3, 8]);
    const ctx2 = ctxOf();
    const cont = [classicHeader('alice', '嗨', '10/28/2026 12:00', '1'), '→ alice: 第二行'].map((t) => annotateComment(t, ctx2));
    expect(cont[1]).toMatchObject({ hidden: false, modernBody: true, modernBodyCol: 10 });
  });

  test('提到我：在「id: 」續行就標續行', () => {
    const ctx = ctxOf({ selfId: 'meuser' });
    const anns = [pipeHeader('bob', '第一行', '10/28/2026 12:00', '3'), 'bob: MeUser 看這'].map((t) => annotateComment(t, ctx));
    expect(anns[1]).toMatchObject({ hidden: false, modernBody: true, modernBodyCol: 5, mentionsSelf: true });
  });
});

describe('agent_parse.parseArticleLines：ea9fe3d6 之後', () => {
  test('經典醒目／單純易讀的重複 id 續行都接回同一則，字首不混進內容', () => {
    const r = parseArticleLines([
      '作者  poster (暱稱) 看板  Test',
      '標題  [測試] 新格式',
      '內文',
      '※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 1.2.3.4',
      C2,
      '→ badguy: 壞話第二行',
      classicHeader('dave', '留言已移除 (廣告)', '10/28/2026 12:07', '5'),
      P1,
      'alice: 第二行 >>2',
    ]);
    expect(r.comments).toEqual([
      { type: 'modern', seq: 2, user: 'badguy', content: '壞話第一行\n壞話第二行', ip: null, time: '10/28/2026 12:01' },
      { type: 'modern', seq: 5, user: 'dave', content: '留言已移除 (廣告)', ip: null, time: '10/28/2026 12:07', deleted: true },
      { type: 'modern', seq: 1, user: 'alice', content: '第一則推文\n第二行 >>2', ip: '1.2.3.4', time: '10/28/2026 12:00' },
    ]);
  });
});

describe('agent_parse.parseArticleLines：單純易讀同一人連推', () => {
  // 續行字首「id: 」跟同一人下一則的標頭列開頭一樣 ⇒ 標頭（有 [N]）要先認，不能被吃成續行。
  test('第二則標頭不會被併進第一則的內容', () => {
    const r = parseArticleLines([
      '作者  poster (暱稱) 看板  Test',
      '標題  [測試] 新格式',
      '內文',
      '※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 1.2.3.4',
      P1,
      'alice: 第二行',
      pipeHeader('alice', '再推一則', '10/28/2026 12:03', '2'),
    ]);
    expect(r.comments).toEqual([
      { type: 'modern', seq: 1, user: 'alice', content: '第一則推文\n第二行', ip: '1.2.3.4', time: '10/28/2026 12:00' },
      { type: 'modern', seq: 2, user: 'alice', content: '再推一則', ip: null, time: '10/28/2026 12:03' },
    ]);
  });
});

// ── upstream 0c3e3973 之後（CONFIRMED @ pttbbs 0c3e3973 mbbsd/comments.c）──────────────
//   print_more_prefix：先 print_mark(mark_more)（「→」＋一格空白＝3 格），該主題沒有續行 id 色
//   （color_commenter_more／_op 為 NULL）時不印 id，改用空白補到標頭內容欄
//   head ＝ (mark_first ? strlen+1 : 0) ＋ id 寬 ＋ 2。
//     單純易讀：沒有 mark_first，mark_more「→」，兩種續行色都 NULL ⇒「→ 」＋(id寬+2-3) 格空白
//     經典醒目原PO：color_commenter_more_op NULL ⇒「→ 」＋(id寬+2) 格空白（非原PO 照舊「→ id: 」）
//   內容欄＝標頭的內容欄（bodyCol）。
const simpleCont = (id, text) => '→ ' + ' '.repeat(id.length + 2 - 3) + text;
const classicOpCont = (id, text) => '→ ' + ' '.repeat(id.length + 2) + text;

describe('0c3e3973 之後：續行「→ 」＋空白縮到內容欄', () => {
  const ctxOf = (o = {}) => ({
    blacklist: new Set(['badguy']),
    showFloorNumbers: true,
    floorCounter: new FloorCounter(),
    highlightAuthor: true,
    articleAuthor: 'alice',
    modernThread: new ModernCommentThread(),
    ...o,
  });

  test('單純易讀：黑名單那一則的「→ 」空白續行一起藏', () => {
    const ctx = ctxOf();
    const anns = [P2, simpleCont('badguy', '壞話第二行'), ''].map((t) => annotateComment(t, ctx));
    expect(anns[0]).toMatchObject({ modern: true, hidden: true, userid: 'badguy' });
    expect(anns[1]).toEqual({ hidden: true, modernBody: true });
  });

  test('單純易讀／經典醒目原PO：續行內容欄＝標頭內容欄', () => {
    const ctx = ctxOf();
    const a = [P1, simpleCont('alice', '第二行')].map((t) => annotateComment(t, ctx));
    expect(a[1]).toMatchObject({ hidden: false, modernBody: true, modernBodyCol: 7 });
    const ctx2 = ctxOf();
    const b = [classicHeader('alice', '嗨', '10/28/2026 12:00', '1'), classicOpCont('alice', '第二行')].map((t) =>
      annotateComment(t, ctx2),
    );
    expect(b[1]).toMatchObject({ hidden: false, modernBody: true, modernBodyCol: 10 });
  });

  test('縮排不到內容欄、或「→ 」後面直接是字 ⇒ 不算續行；多出來的空白是內容自己的', () => {
    const ctx = ctxOf();
    expect([P1, '→ ' + '   ' + '少一格'].map((t) => annotateComment(t, ctx))[1]).toBeNull();
    const ctx2 = ctxOf();
    expect([P1, '→ ' + '      ' + '多一格'].map((t) => annotateComment(t, ctx2))[1]).toMatchObject({
      hidden: false,
      modernBody: true,
      modernBodyCol: 7,
    });
    const ctx3 = ctxOf();
    expect([P1, '→ 不是空白縮排'].map((t) => annotateComment(t, ctx3))[1]).toBeNull();
  });

  test('agent_parse：「→ 」空白續行接回同一則，字首不混進內容', () => {
    const r = parseArticleLines([
      '作者  poster (暱稱) 看板  Test',
      '標題  [測試] 新格式',
      '內文',
      '※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 1.2.3.4',
      P1,
      simpleCont('alice', '第二行 >>2'),
      classicHeader('nina', '原PO回覆', '10/28/2026 12:05', '3'),
      classicOpCont('nina', '原PO第二行'),
    ]);
    expect(r.comments).toEqual([
      { type: 'modern', seq: 1, user: 'alice', content: '第一則推文\n第二行 >>2', ip: '1.2.3.4', time: '10/28/2026 12:00' },
      { type: 'modern', seq: 3, user: 'nina', content: '原PO回覆\n原PO第二行', ip: null, time: '10/28/2026 12:05' },
    ]);
  });
});

// ── upstream 0c3e3973 之後的對齊顯示（CONFIRMED @ pttbbs 0c3e3973 mbbsd/comments.c#print_commenter）──
//   以前 prints("%*s", pad) 在 id 前面補空白（id 靠右）；之後 prints("%.*s%*s", user_len, user, pad, "")
//   ⇒ id 靠左、後面補空白到 IDLEN（12）格再接「: 」。續行（沒有續行色）照舊空白補到內容欄 14。
const alignedLeftHeader = (id, content, time, floor) =>
  pipeHeader(id + ' '.repeat(Math.max(0, 12 - id.length)), content, time, floor);

describe('0c3e3973 之後：對齊顯示 id 靠左、後面補空白', () => {
  const ctxOf = (o = {}) => ({
    blacklist: new Set(['badguy']),
    showFloorNumbers: true,
    floorCounter: new FloorCounter(),
    highlightAuthor: true,
    articleAuthor: 'alice',
    modernThread: new ModernCommentThread(),
    ...o,
  });

  test('標頭：id 在第 0 欄、內容欄 14、沒有續行字首', () => {
    expect(parseModernCommentHeader(alignedLeftHeader('alice', '第一則', '10/28 12:00', '1'))).toEqual({
      seq: 1,
      userid: 'alice',
      user: 'alice',
      idCol: 0,
      bodyCol: 14,
      bodyIdx: 14,
      contPrefix: null,
      content: '第一則',
      ip: null,
      time: '10/28 12:00',
    });
  });

  test('判定不放寬：補的空白不是剛好到 12 格、或「推 」配靠左補白 ⇒ 不認', () => {
    expect(parseModernCommentHeader(pipeHeader('alice' + '   ', '第一則', '10/28 12:00', '1'))).toBeNull();
    expect(parseModernCommentHeader(pipeHeader('alice' + ' '.repeat(7), '第一則', '10/28 12:00', '1', { mark: '推' }))).toBeNull();
  });

  test('黑名單連 14 格空白續行一起藏；原PO 高亮落在 id 那幾格', () => {
    const ctx = ctxOf();
    const anns = [
      alignedLeftHeader('badguy', '壞話第一行', '10/28 12:01', '2'),
      ' '.repeat(14) + '壞話第二行',
      alignedLeftHeader('alice', '原PO回覆', '10/28 12:05', '3'),
    ].map((t) => annotateComment(t, ctx));
    expect(anns[0]).toMatchObject({ modern: true, hidden: true, userid: 'badguy' });
    expect(anns[1]).toEqual({ hidden: true, modernBody: true });
    expect(anns[2]).toMatchObject({ modern: true, hidden: false, userid: 'alice', authorIdStart: 0, authorIdEnd: 5 });
  });
});

// ── upstream 0a247821 之後（CONFIRMED @ pttbbs 0a247821 include/comments.h、mbbsd/comments.c）──────
//   第四種主題 COMMENT_THEME_CLASSIC2「經典批兔」（PTT2 舊 OLDRECOMMEND 的樣子）：
//     標頭：print_mark(mark_first「→」)＋print_commenter（tight_colon ⇒「id:」冒號後沒有空白）＋內容
//           ＋右靠 meta：info_mark「推」＋一格空白＋「MM/DD HH:MM」＋` [N]`
//     續行：print_mark(mark_more「  」)＝3 格空白；非原PO 有 color_commenter_more ⇒「id:」＋內容；
//           原PO（color_commenter_more_op NULL）⇒ 空白補到 head ＝ (strlen(「→」)+1) ＋ id 寬 ＋ 1。
//   內容欄＝ 3 ＋ id 寬 ＋ 1。
function classic2Header(id, content, time, floor) {
  const left = '→ ' + id + ':' + content;
  const right = (time ? '推 ' + time + ' ' : '') + '[' + floor + ']';
  const w = (t) => [...t].reduce((n, ch) => n + (ch.charCodeAt(0) > 0x7f ? 2 : 1), 0);
  return left + ' '.repeat(Math.max(1, 79 - w(left) - w(right))) + right;
}
const classic2Cont = (id, text) => '   ' + id + ':' + text;
const classic2OpCont = (id, text) => '   ' + ' '.repeat(id.length + 1) + text;

describe('0a247821 之後：經典批兔主題（「→ id:內容 … 推 MM/DD HH:MM [N]」）', () => {
  const ctxOf = (o = {}) => ({
    blacklist: new Set(['badguy']),
    showFloorNumbers: true,
    floorCounter: new FloorCounter(),
    highlightAuthor: true,
    articleAuthor: 'alice',
    modernThread: new ModernCommentThread(),
    ...o,
  });

  test('標頭：「→ 」之後是 id、冒號緊貼內容、時間前的「推」不進內容', () => {
    expect(parseModernCommentHeader(classic2Header('alice', '第一則', '11/28 18:00', '1'))).toEqual({
      seq: 1,
      userid: 'alice',
      user: 'alice',
      idCol: 3,
      bodyCol: 9,
      bodyIdx: 8,
      contPrefix: '   alice:',
      content: '第一則',
      ip: null,
      time: '11/28 18:00',
    });
    expect(parseModernCommentHeader(classic2Header('dave', '留言已移除 (廣告)', '11/28 18:07', '5'))).toMatchObject({
      seq: 5,
      deleted: '留言已移除 (廣告)',
    });
  });

  test('判定不放寬：舊格式單列推文照舊、其他主題沒有「推」記號的冒號緊貼不認', () => {
    expect(parseComment('→ alice:舊式批兔推文                                    推 11/28 18:00')).toMatchObject({
      type: '→',
      userid: 'alice',
    });
    // 「推 id:」（經典醒目的 mark_first 配 tight colon）沒有這種主題。
    const bad = classic2Header('alice', '第一則', '11/28 18:00', '1').replace(/^→/, '推');
    expect(parseModernCommentHeader(bad)).toBeNull();
    // 「→ id:」但 meta 沒有 info_mark「推」：不是經典批兔畫的。
    const noMark = classic2Header('alice', '第一則', '11/28 18:00', '1').replace('推 11/28', '   11/28');
    expect(parseModernCommentHeader(noMark)).toBeNull();
  });

  test('黑名單：非原PO「   id:」續行與原PO空白續行都接回同一則', () => {
    const ctx = ctxOf();
    const anns = [
      classic2Header('badguy', '壞話第一行', '11/28 18:01', '2'),
      classic2Cont('badguy', '壞話第二行'),
      classic2Header('alice', '原PO回覆', '11/28 18:02', '3'),
      classic2OpCont('alice', '原PO第二行'),
      classic2Cont('bob', '別人的續行不算'),
    ].map((t) => annotateComment(t, ctx));
    expect(anns[0]).toMatchObject({ modern: true, hidden: true, userid: 'badguy' });
    expect(anns[1]).toEqual({ hidden: true, modernBody: true });
    expect(anns[2]).toMatchObject({ modern: true, hidden: false, userid: 'alice', authorIdStart: 3, authorIdEnd: 8 });
    expect(anns[3]).toMatchObject({ hidden: false, modernBody: true, modernBodyCol: 9 });
    expect(anns[4]).toBeNull();
  });

  test('agent_parse：續行接回同一則，字首不混進內容', () => {
    const r = parseArticleLines([
      '作者  poster (暱稱) 看板  Test',
      '標題  [測試] 新格式',
      '內文',
      '※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 1.2.3.4',
      classic2Header('bob', '第一則', '11/28 18:00', '1'),
      classic2Cont('bob', '第二行'),
      classic2Header('bob', '同一人下一則', '11/28 18:01', '2'),
    ]);
    expect(r.comments).toEqual([
      { type: 'modern', seq: 1, user: 'bob', content: '第一則\n第二行', ip: null, time: '11/28 18:00' },
      { type: 'modern', seq: 2, user: 'bob', content: '同一人下一則', ip: null, time: '11/28 18:01' },
    ]);
  });
});

// ── upstream 6b8e3151 之後（CONFIRMED @ pttbbs 6b8e3151 include/comments.h、mbbsd/comments.c）──────
//   經典醒目多了 op_bare：comment_render_modern_header 遇到原PO（h.is_op）不印 mark_first 與
//   print_commenter ⇒ 標頭列從第 0 欄就是內容（原PO 色 0;37），右邊照舊（max_width＝t_columns-1＝79，
//   「MM/DD HH:MM [N]」靠右貼齊、樓號 `]` 落在第 78 欄）；print_more_prefix 遇到原PO 回 0 ⇒ 續行也從第 0 欄、
//   沒有任何字首（跟內文一模一樣）。畫面上沒有 id ⇒ 只能取文章作者（ctx.articleAuthor／檔頭）。
//   其他主題不變；非原PO 照舊「推 id: 」。
// 認法：前面幾種格式都認不出、又知道原PO 是誰時才試；整組要齊：第 0 欄不是空白、內容後有空白、
// 「MM/DD HH:MM」＋「 [N]」（可帶 ~）、整列寬剛好 79 格。續行沒有任何指紋 ⇒ 不接（最多少藏幾列）。
function opBareHeader(content, time, floor) {
  const right = time + ' [' + floor + ']';
  const w = (t) => [...t].reduce((n, ch) => n + (ch.charCodeAt(0) > 0x7f ? 2 : 1), 0);
  return content + ' '.repeat(Math.max(1, 79 - w(content) - w(right))) + right;
}
const OP_BARE = opBareHeader('原PO回覆', '12/03 12:05', '3');

describe('6b8e3151 之後：經典醒目的原PO 推文是裸文字（沒有「推 」、沒有 id）', () => {
  const ctxOf = (o = {}) => ({
    blacklist: new Set(['badguy']),
    showFloorNumbers: true,
    floorCounter: new FloorCounter(),
    highlightAuthor: true,
    articleAuthor: 'nina',
    modernThread: new ModernCommentThread(),
    ...o,
  });

  test('知道原PO 才認：id 取文章作者、內容從第 0 欄、樓號與時間照畫面', () => {
    expect(parseModernCommentHeader(OP_BARE)).toBeNull();
    expect(parseModernCommentHeader(OP_BARE, 'Nina')).toEqual({
      seq: 3,
      userid: 'nina',
      user: 'Nina',
      idCol: null,
      bodyCol: 0,
      bodyIdx: 0,
      contPrefix: null,
      content: '原PO回覆',
      ip: null,
      time: '12/03 12:05',
      opBare: true,
    });
    expect(parseModernCommentHeader(opBareHeader('改過的回覆', '12/03 12:06', '~4'), 'nina')).toMatchObject({ seq: 4 });
    expect(parseModernCommentHeader(opBareHeader('留言已刪除', '12/03 12:07', '5'), 'nina')).toMatchObject({
      deleted: '留言已刪除',
    });
  });

  test('別人的標頭照舊（不會被當成原PO 的裸文字）', () => {
    const other = pipeHeader('alice', '嗨', '12/03 12:00', '1', { mark: '推' });
    expect(parseModernCommentHeader(other, 'nina')).toMatchObject({ userid: 'alice', idCol: 3 });
  });

  test('annotateComment：認得是原PO 那一則（不標 id 格子）、黑名單照藏；下一列不接成續行', () => {
    const ctx = ctxOf();
    const anns = [OP_BARE, '下一列是內文'].map((t) => annotateComment(t, ctx));
    expect(anns[0]).toMatchObject({ type: 'modern', modern: true, userid: 'nina', hidden: false, authorIdBare: true });
    expect(anns[0].authorIdStart).toBeUndefined();
    expect(anns[1]).toBeNull();
    const hid = annotateComment(OP_BARE, ctxOf({ blacklist: new Set(['nina']) }));
    expect(hid).toMatchObject({ userid: 'nina', hidden: true });
    expect(hid.authorIdBare).toBeUndefined();
    // 原PO 高亮關掉 ⇒ 照樣認得是那一則，只是不標原PO。
    expect(annotateComment(OP_BARE, ctxOf({ highlightAuthor: false }))).toMatchObject({ userid: 'nina' });
    expect(annotateComment(OP_BARE, ctxOf({ highlightAuthor: false })).authorIdBare).toBeUndefined();
    // 不知道原PO（沒有檔頭的頁）⇒ 不認
    expect(annotateComment(OP_BARE, ctxOf({ articleAuthor: null }))).toBeNull();
  });

  // 手機卡片要自己寫上 id（畫面上沒有）：顯示照檔頭的大小寫，比對用的 userid 仍是小寫。
  test('顯示用的帳號保留檔頭的大小寫；跟比對用的不是同一人就不採用', () => {
    const of = (articleAuthorName) =>
      computeAnnotations(
        [row(seg(opBareHeader('OP reply', '12/03 12:05', '3')))],
        { easyReading: true, pageState: 3, articleAuthor: 'nina', articleAuthorName },
        false, false, {}, {}, {}, null, null,
      ).annotations[0];
    expect(of('Nina')).toMatchObject({ opBare: true, userid: 'nina', opName: 'Nina' });
    expect(of('Other')).toMatchObject({ opBare: true, userid: 'nina' });
    expect(of('Other').opName).toBeUndefined();
    expect(of(null).opName).toBeUndefined();
  });

  test('提到我：標在原PO 的裸文字標頭', () => {
    const a = annotateComment(opBareHeader('MeUser 你看', '12/03 12:05', '3'), ctxOf({ selfId: 'meuser' }));
    expect(a).toMatchObject({ userid: 'nina', mentionsSelf: true });
  });

  test('agent_parse：原PO 那一則的 user 取檔頭作者；下一列不併進內容', () => {
    const r = parseArticleLines([
      '作者  nina (妮娜) 看板  Test',
      '標題  [測試] 新格式',
      '內文',
      '※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 1.2.3.4',
      pipeHeader('alice', '第一則', '12/03 12:00', '1', { mark: '推' }),
      OP_BARE,
      '原PO第二行',
    ]);
    expect(r.comments).toEqual([
      { type: 'modern', seq: 1, user: 'alice', content: '第一則', ip: null, time: '12/03 12:00' },
      { type: 'modern', seq: 3, user: 'nina', content: '原PO回覆', ip: null, time: '12/03 12:05' },
    ]);
    expect(r.content).toContain('原PO第二行');
  });
});

// ── upstream baf205a5／9dda80e2 之後（CONFIRMED @ pttbbs 9dda80e2 mbbsd/comments.c#comment_render_modern_header、
//    mbbsd/pmore.c#mf_display）──────────────────────────────────────────────────────────────────
//   樓號從「[N]」（改過「[~N]」）改成「#N」（改過「#~N」），右邊是「 MM/DD HH:MM #N」；
//   max_width 改成 PMORE_TRADITIONAL_FULLCOL ? t_columns : t_columns-1 ＝ 80 ⇒ 樓號貼齊第 80 格（最後一欄）。
//   時間塞不下就只剩「 #N」（整組指紋齊才認，見 modern_comment_no_time.test.js）。
//   9dda80e2：經典批兔的 info_mark「推 」塞不下時只丟「推 」、時間照留（以前連時間一起丟）。
function hashRow(left, right) {
  const w = (t) => [...t].reduce((n, ch) => n + (ch.charCodeAt(0) > 0x7f ? 2 : 1), 0);
  return left + ' '.repeat(Math.max(1, 80 - w(left) - w(right))) + right;
}

describe('baf205a5 之後：樓號改成「#N」、貼齊第 80 格', () => {
  test('單純易讀／經典醒目／對齊顯示：標頭照認，樓號（含改過的 ~）照畫面', () => {
    expect(parseModernCommentHeader(hashRow('alice: 第一則推文', '10/28 12:00 #1'))).toEqual({
      seq: 1,
      userid: 'alice',
      user: 'alice',
      idCol: 0,
      bodyCol: 7,
      bodyIdx: 7,
      contPrefix: 'alice: ',
      content: '第一則推文',
      ip: null,
      time: '10/28 12:00',
    });
    expect(parseModernCommentHeader(hashRow('推 bob: 第二則', '10/28 12:01 #2'))).toMatchObject({
      seq: 2,
      userid: 'bob',
      idCol: 3,
      content: '第二則',
    });
    expect(parseModernCommentHeader(hashRow('erin        : 最後一則', '10/28 12:10 #~6'))).toMatchObject({
      seq: 6,
      userid: 'erin',
      content: '最後一則',
    });
    expect(parseModernCommentHeader(hashRow('dave: 留言已移除 (廣告)', '10/28 12:07 #5'))).toMatchObject({
      seq: 5,
      deleted: '留言已移除 (廣告)',
    });
  });

  test('經典批兔：「推 」在時間前照認；9dda80e2 塞不下只丟「推 」、時間還在也認', () => {
    expect(parseModernCommentHeader(hashRow('→ alice:第一則', '推 10/28 12:00 #1'))).toMatchObject({
      seq: 1,
      userid: 'alice',
      content: '第一則',
      time: '10/28 12:00',
    });
    // 「→ alice:」9 格＋54 格內容 ⇒ avail 17、樓號「#~1」3 格 ⇒ room 12：放得下時間、放不下「推 」。
    const long = '一'.repeat(27);
    expect(parseModernCommentHeader(hashRow('→ alice:' + long, '10/28 12:00 #~1'))).toMatchObject({
      seq: 1,
      userid: 'alice',
      content: long,
      time: '10/28 12:00',
    });
    // 舊一代（[N]）沒有「推 」就不認：那一代塞不下會連時間一起丟，不會只剩時間。
    expect(parseModernCommentHeader(hashRow('→ alice:' + long, '10/28 12:00 [1]'))).toBeNull();
    // 塞得下「推 」卻沒印（內容跟時間之間還有 ≥ 4 格空白）：不是 pmore 畫的。
    expect(parseModernCommentHeader(hashRow('→ alice:第一則', '10/28 12:00 #1'))).toBeNull();
    // 空白剛好 3 格（room 13 < 14）仍是塞不下。
    const fit = '一'.repeat(26) + 'xx';
    expect(hashRow('→ alice:' + fit, '10/28 12:00 #1')).toContain(fit + '   10/28');
    expect(parseModernCommentHeader(hashRow('→ alice:' + fit, '10/28 12:00 #1'))).toMatchObject({ seq: 1, content: fit });
  });

  test('經典醒目原PO 裸文字：「#N」要貼齊第 80 格（「[N]」那一代仍是 79）', () => {
    const op = hashRow('原PO回覆', '10/28 12:05 #3');
    expect(parseModernCommentHeader(op, 'nina')).toMatchObject({ seq: 3, userid: 'nina', content: '原PO回覆', opBare: true });
    expect(parseModernCommentHeader(op.replace('  ', ' '), 'nina')).toBeNull();
    expect(parseModernCommentHeader(op.replace('#3', '[3]'), 'nina')).toBeNull();
  });

  test('只剩「#N」、內容卻超過一列的 60 欄 ⇒ 不是 PTT 畫的，不認；內文裡的「#12」不認', () => {
    expect(parseModernCommentHeader(hashRow('alice: ' + '長'.repeat(34), '#1'))).toBeNull();
    expect(parseModernCommentHeader('alice: 去看 #12')).toBeNull();
  });

  test('agent_parse：#N 世代照收（原PO 裸文字 id 取檔頭作者）', () => {
    const r = parseArticleLines([
      '作者  nina (妮娜) 看板  Test',
      '標題  [測試] 新格式',
      '內文',
      '※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 1.2.3.4',
      hashRow('alice: 第一則', '10/28 12:00 #1'),
      hashRow('原PO回覆', '10/28 12:05 #2'),
    ]);
    expect(r.comments).toEqual([
      { type: 'modern', seq: 1, user: 'alice', content: '第一則', ip: null, time: '10/28 12:00' },
      { type: 'modern', seq: 2, user: 'nina', content: '原PO回覆', ip: null, time: '10/28 12:05' },
    ]);
  });
});

// 右鍵選單（關注／取消關注／加入黑名單）與推文可點區起點用標註的 idCol 認帳號：各留言主題的帳號起始欄都不同。
describe('annotateComment 的 idCol：滑鼠點在帳號的哪一格都認得到', () => {
  test.each([
    ['單純易讀', hashRow('abcUser: 內容', '10/28 12:00 #1'), 0],
    ['對齊顯示', hashRow('abcUser     : 內容', '10/28 12:00 #1'), 0],
    ['對齊顯示（靠右補白那一代）', pipeHeader('abcUser', '內容', '10/28/2026 12:01', '1', { aligned: true }), 5],
    ['經典醒目', hashRow('推 abcUser: 內容', '10/28 12:00 #1'), 3],
    ['經典批兔', classic2Header('abcUser', '內容', '11/28 18:00', '1'), 3],
    ['[N] id', header(12, 'abcUser', '10/16/2026 13:45'), 5],
    ['舊格式', LEGACY.replace('olduser', 'abcUser'), 3],
  ])('%s', (_name, text, start) => {
    const a = annotateComment(text, { modernThread: new ModernCommentThread() });
    expect(a.pusher).toBe('abcuser');
    const hit = [];
    for (let col = 0; col < 80; ++col) if (commentIdHit(col, a.pusher, a.idCol)) hit.push(col);
    expect(hit).toEqual([0, 1, 2, 3, 4, 5, 6].map((i) => start + i));
  });

  test('畫面上沒有帳號（經典醒目原PO 的裸文字）⇒ 不帶 idCol', () => {
    expect(annotateComment(OP_BARE, { articleAuthor: 'nina' }).idCol).toBeUndefined();
  });
});

describe('FilterChipCounter：續行貼了「※ 文章網址: 」不是文末 meta 列', () => {
  test('篩選鈕的則數不歸零', () => {
    const c = new FilterChipCounter(null);
    for (const t of [
      '※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 1.2.3.4',
      hashRow('alice: 第一則', '10/28 12:00 #1'),
      hashRow('bob: 分享', '10/28 12:01 #2'),
      'bob: ※ 文章網址: https://www.ptt.cc/a',
    ])
      c.feed(t);
    expect(c.counts('alice', 'bob')).toEqual({ all: 2, push: 0, boo: 0, op: 1, user: 1 });
  });
});
