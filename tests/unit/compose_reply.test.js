// 回文的引言（js/compose_reply.js）：跟 PTT 自己引用出來的一樣（mbbsd/edit.c#edit_quote_into、garbage_line、check_quote）。
import { buildReplyQuote, hasOwnText, quoteAuthor, toggleQuote, tooMuchQuote } from '../../src/js/compose_reply';
import { loadBig5Tables } from './helpers/load_big5_tables';

beforeAll(() => loadBig5Tables());

const HEAD = [
  ' 作者  someone (小明 (^_^))                                   看板  Test',
  ' 標題  Re: [心得] 洗冷氣',
  ' 時間  Thu Dec 24 12:00:00 2026',
  '─'.repeat(39),
];
const quote = (...body) => buildReplyQuote([...HEAD, ...body], 80);

test('作者帶暱稱，取到最後一個右括號；看不懂的檔頭回空字串', () => {
  expect(quoteAuthor(HEAD[0])).toBe('someone (小明 (^_^))');
  expect(quoteAuthor(' 作者  noNick   看板  C_Chat')).toBe('noNick');
  expect(quoteAuthor('推 someone: 看板')).toBe('');
});

test('只引內文：空行、簽名檔、推文、兩層引言、被引的「※ 引述」都不帶', () => {
  expect(
    quote('', '※ 引述《abc (x)》之銘言：', ': 上一篇說的', ': : 更早的', ': ※ 引述《def》之銘言：', '', '我覺得可以', '', '--', '簽名檔', '※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 1.2.3.4', '推 a: 好'),
  ).toEqual(['※ 引述《someone (小明 (^_^))》之銘言：', ': ※ 引述《abc (x)》之銘言：', ': : 上一篇說的', ': 我覺得可以']);
});

test('折成好幾列的同一段接回一行；分隔線、沒寫滿的不接', () => {
  const full = '字'.repeat(39);
  expect(quote(full, '後半段', '下一段')).toEqual([expect.any(String), ': ' + full + '後半段', ': 下一段']);
  expect(quote(full + '\\', '後半段')[1]).toBe(': ' + full + '後半段');
  expect(quote('='.repeat(78), '下一段')).toHaveLength(3);
});

test('認不出檔頭、沒有內文 ⇒ 不帶引言', () => {
  expect(buildReplyQuote(['沒有檔頭的文章', '內文'], 80)).toEqual([]);
  expect(quote('', '--')).toEqual([]);
});

test('自己寫的字、引言比例（PTT 存檔時擋的那一條）', () => {
  const q = ['※ 引述《a》之銘言：', ...Array.from({ length: 12 }, (_, i) => ': ' + i)];
  expect(hasOwnText([...q, '', '  '])).toBe(false);
  expect(hasOwnText([...q, '推'])).toBe(true);
  expect(tooMuchQuote([...q, '一行'])).toBe(true); // 12 >> 2 = 3 > 2
  expect(tooMuchQuote([...q, '一行', '兩行'])).toBe(false);
  expect(tooMuchQuote(['--', ...q])).toBe(false);
});

test('拿掉引言、放回引言，自己寫的字不動', () => {
  const q = '※ 引述《a》之銘言：\n: 原文';
  const body = q + '\n\n我的回應\n第二行';
  expect(toggleQuote(body, q)).toBe('我的回應\n第二行');
  expect(toggleQuote('我的回應\n第二行', q)).toBe(body);
});
