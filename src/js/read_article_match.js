// 讀過的文章全文搜尋的純邏輯（無 DOM、無儲存）：查詢 → 關鍵字、一筆紀錄符不符合、給人看的那一行。
// 儲存在 read_articles_store.js，設計見 docs/read-article-search.md。

// 那一行最多顯示幾個字、第一個符合處前面留幾個字。
export const SNIPPET_MAX = 60;
const SNIPPET_LEAD = 12;
// 文章檔頭（作者／標題／時間／分隔線）最多佔開頭幾列：那幾列符合時標題就看得到，不拿來當「符合的那一行」。
const HEADER_ROWS = 5;
const HEADER_RE = /^\s*(?:作者|標題|時間|看板)\s|^[─\s]+$/;

// 空白隔開的每個詞都要有。單一個英數字太短（幾乎每篇都有）⇒ 整個不搜；中文一個字就可以。
export function readQueryTerms(query) {
  const terms = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  // eslint-disable-next-line no-control-regex
  if (terms.length === 1 && terms[0].length < 2 && /^[\x00-\x7f]*$/.test(terms[0])) return [];
  return Array.from(new Set(terms));
}

// 一行 → { text, ranges }：第一個符合處附近的一段，ranges 是要標亮的 [起, 迄) （對 text 的位置）。
export function snippetOf(line, terms) {
  const src = String(line || '').trim();
  const lower = src.toLowerCase();
  let first = src.length;
  for (const t of terms) {
    const i = lower.indexOf(t);
    if (i >= 0 && i < first) first = i;
  }
  if (first === src.length) return { text: '', ranges: [] };
  const from = src.length <= SNIPPET_MAX ? 0 : Math.max(0, first - SNIPPET_LEAD);
  const to = Math.min(src.length, from + SNIPPET_MAX);
  const head = from > 0 ? '…' : '';
  const text = head + src.slice(from, to) + (to < src.length ? '…' : '');
  const body = lower.slice(from, to);
  const ranges = [];
  for (const t of terms)
    for (let i = body.indexOf(t); i >= 0; i = body.indexOf(t, i + t.length))
      ranges.push([i + head.length, i + head.length + t.length]);
  ranges.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push(r);
  }
  return { text, ranges: merged };
}

// rec：read_articles_store 的一筆。每個詞都在標題或內文裡 ⇒ 給面板用的一筆，否則 null。
// 那一行挑「含最多個詞」的第一行。
export function matchReadArticle(rec, terms) {
  if (!rec || !rec.key || typeof rec.text !== 'string' || !terms.length) return null;
  const title = String(rec.title || '');
  const lowerTitle = title.toLowerCase();
  // toLowerCase 會改變少數字元的長度（例：İ），所以列是各自轉小寫比，不用整篇的位置回推。
  const lower = rec.text.toLowerCase();
  if (!terms.every((t) => lower.indexOf(t) >= 0 || lowerTitle.indexOf(t) >= 0)) return null;
  let best = '';
  let score = 0;
  const lines = rec.text.split('\n');
  for (let i = 0; i < lines.length && score < terms.length; ++i) {
    if (i < HEADER_ROWS && HEADER_RE.test(lines[i])) continue;
    const l = lines[i].toLowerCase();
    let n = 0;
    for (const t of terms) if (l.indexOf(t) >= 0) ++n;
    if (n > score) {
      score = n;
      best = lines[i];
    }
  }
  const snip = snippetOf(best, terms);
  return {
    key: rec.key,
    board: rec.board,
    aid: rec.aid,
    title,
    at: rec.at,
    snippet: snip.text,
    ranges: snip.ranges,
  };
}

// 「今天／昨天／12/20 讀過」：{ key: i18n 鍵, date }。不同年份帶年。
export function readWhen(at, now) {
  const d = new Date(at);
  const n = new Date(now);
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(n) - day(d)) / 86400000);
  if (diff <= 0) return { key: 'readSearch_today', date: '' };
  if (diff === 1) return { key: 'readSearch_yesterday', date: '' };
  const md = d.getMonth() + 1 + '/' + d.getDate();
  return {
    key: 'readSearch_onDate',
    date: d.getFullYear() === n.getFullYear() ? md : d.getFullYear() + '/' + md,
  };
}
