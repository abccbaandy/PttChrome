// 長留言接回一段的規則（docs/article-paragraphs.md「留言」；畫出來的樣子在 article_paragraphs_render.test.js）。
// 切行照 pttbbs 重寫一份（helpers/modern_comment_rows.js#wrapLine），案例對 common/sys/testdata/wrap_rows.txt；拿測試站的留言當樣本，切開再接回來要等於原文。
import { applyCommentParagraphs, commentRowsJoin } from '../../src/js/comment_paragraphs';
import { computeAnnotations } from '../../src/js/screen_annotations';
import { row, seg } from './helpers/screen_fixtures';
import { headRow, moreRow, pad80, cellWidth, wrapLine, THEME_NAMES } from './helpers/modern_comment_rows';
import SEED from '../../tools/ptt-test-site/comments.json';

// [{ text（畫面上看得到的，沒有列尾空白）, cont }]
const wrapComment = (t) =>
  t.split('\n').flatMap((l) => wrapLine(l, 60).map((r, i) => ({ text: r.trimEnd(), cont: i > 0 })));

function joinAll(rows) {
  const out = [rows[0].text];
  for (let i = 1; i < rows.length; ++i) {
    const j = commentRowsJoin(rows[i - 1].text, rows[i].text);
    if (j) out[out.length - 1] += (j.space ? ' ' : '') + rows[i].text;
    else out.push(rows[i].text);
  }
  return out.join('\n');
}

test('切行跟 upstream 的案例一樣（wrap_rows.txt）', () => {
  const cases = [
    [10, 'hello world', ['hello worl', 'd']],
    [5, '一二三', ['一二', '三']],
    [10, '中文 english words', ['中文 engli', 'sh words']],
    [5, 'abcde fgh', ['abcde', ' fgh']],
    [6, 'ab cd中文', ['ab cd', '中文']],
  ];
  for (const [w, t, rows] of cases) expect(wrapLine(t, w)).toEqual(rows);
});

test('測試站的每一則留言：切開再接回來等於原文', () => {
  for (const c of SEED.comments) expect(joinAll(wrapComment(c.text))).toBe(c.text);
});

test('中英混排的長句，從每一個位置切都接得回來（含切在空白上）', () => {
  const s = '昨天去 Costco 買了一台 air fryer 回來，原本以為 it is just another oven，結果 3 分鐘就把薯條弄得很脆，really surprised 我了，推薦給大家';
  for (let k = 0; k < 60; ++k) {
    const t = 'x'.repeat(k) + s;
    const got = joinAll(wrapComment(t));
    // 已知分不出來的一種：第 60 格是空白、下一列是全形字 ⇒ 少一格空白，字都在。
    expect(got.replace(/ /g, '')).toBe(t.replace(/ /g, ''));
    if (got !== t) {
      const lost = wrapLine(t, 60).some((r, i, a) => r.endsWith(' ') && a[i + 1] && cellWidth(a[i + 1][0]) === 2);
      expect(lost).toBe(true);
    }
  }
});

describe('不接', () => {
  const FULL = '一'.repeat(30);
  test.each([
    ['短行', '第一點', '第二點'],
    ['58 格＋半形字', '一'.repeat(29), 'abc'],
    ['58 格的中文＋中文（作者自己換行）', '一'.repeat(29), '第二行'],
    ['空行', FULL, ''],
    ['剛好滿格＋條列', FULL, '2. 防蚊液'],
    ['剛好滿格＋回覆樓號', FULL, '>>7 這樣喔'],
    ['剛好滿格＋分隔線', FULL, '----------'],
  ])('%s', (_, a, b) => expect(commentRowsJoin(a, b)).toBeNull());
  test('作者剛好寫滿 60 格又按 Enter：分不出來，會接（已知）', () => {
    expect(commentRowsJoin(FULL, '新的一句')).toEqual({ space: false });
  });
});

// ---- 標註與畫面 ----
const enhance = (over) => ({
  blacklist: new Set(),
  titleBlacklist: [],
  pageState: 3,
  easyReading: true,
  dropHidden: true,
  stableRows: true,
  articleId: 1,
  autoFixUrl: true,
  commentCards: true,
  modernCommentCards: true,
  joinParagraphs: true,
  onFloorJump: () => {},
  ...over,
});
const T = '12/24 10:00';
const LONG = '這一則留言寫得比較長，' + '所以伺服器會把它切成好幾列，'.repeat(8) + '結束';
const page = (th) =>
  [
    pad80('內文'),
    pad80(''),
    pad80('※ 發信站: 批踢踢實業坊'),
    headRow(th, 'amy', '頭香', T, 1),
    ...[LONG, '短行\n\n' + LONG, '>>1 ' + LONG].flatMap((t, i) =>
      wrapComment(t).map((r, k) => (k ? moreRow(th, 'GoodUser', r.text) : headRow(th, 'GoodUser', r.text, T, i + 2))),
    ),
    headRow(th, 'bob', '推', T, 5),
  ].map((t) => row(seg(t)));
const compute = (lines, e, reuse) => computeAnnotations(lines, e, null, false, {}, {}, {}, reuse || null, null);
const marks = (anns) => anns.map((a) => (a ? [a.commentParagraph || 0, !!a.mergedIntoParagraph, !!a.joinSpace] : null));

describe.each(THEME_NAMES)('主題 %s', (th) => {
  const lines = page(th);
  const full = compute(lines, enhance()).annotations;
  const n = wrapComment(LONG).length;

  test('每一則長行各接成一段；短行、空行自己一列', () => {
    expect(full.filter((a) => a && a.commentParagraph).map((a) => a.commentParagraph)).toEqual([
      n,
      n,
      wrapComment('>>1 ' + LONG).length,
    ]);
  });
  test('一頁一頁載入：不管從哪一列斷開，結果跟一次讀完一樣', () => {
    for (let cut = 4; cut < lines.length; ++cut) {
      const first = compute(lines.slice(0, cut), enhance());
      const got = compute(lines, enhance(), first.cache);
      expect(marks(got.annotations), `斷在第 ${cut} 列`).toEqual(marks(full));
      if (got.stablePrefix) expect(got.annotations[got.stablePrefix]?.mergedIntoParagraph).toBeFalsy();
    }
  });
  test('一次一列往下長也一樣', () => {
    let r = compute(lines.slice(0, 4), enhance());
    for (let k = 5; k <= lines.length; ++k) r = compute(lines.slice(0, k), enhance(), r.cache);
    expect(marks(r.annotations)).toEqual(marks(full));
  });
  test('黑名單整則藏、只看別人時整則藏；開關關掉、反向讀取接合前不接', () => {
    const none = (e) => expect(compute(lines, e).annotations.some((a) => a && a.commentParagraph)).toBe(false);
    none(enhance({ blacklist: new Set(['gooduser']) }));
    none(enhance({ commentFilter: 'amy' }));
    none(enhance({ joinParagraphs: false }));
    none(enhance({ commentCards: false }));
    none(enhance({ reverseJunction: 3 }));
  });
});

test('出錯的輸入不會丟例外', () => {
  expect(() => applyCommentParagraphs([], [], 0, new WeakMap())).not.toThrow();
});
