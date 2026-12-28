// 測試站留言區那篇（tools/ptt-test-site/comments.json）：PTT 會畫成哪幾列、網頁上認成哪幾列。
const SEED = require('../../../tools/ptt-test-site/comments.json');

const cells = (s) => [...s].reduce((n, ch) => n + (ch.charCodeAt(0) < 0x80 ? 1 : 2), 0);

// 一則留言折成幾列：bof/service/nest/model/commenttext.go#WrapComment（一列 60 欄，只在放不下時折，不看字）。
const ROW_CELLS = 60;
function wrap(text) {
  const rows = [];
  for (const line of text.split('\n')) {
    let row = '';
    for (const ch of line) {
      if (cells(row + ch) > ROW_CELLS) {
        rows.push(row);
        row = '';
      }
      row += ch;
    }
    rows.push(row);
  }
  return rows;
}
const shownText = (c) => (c.deleted ? '留言已刪除' : c.removed ? `留言已移除 (${c.removed})` : c.text);

// 留言樣式：mbbsd/comments.c 的 comment_themes（照文章裡按 o、c 輪替的順序）。
const THEMES = ['單純易讀', '對齊顯示', '經典醒目', '經典批兔']; // 從哪一種開始、照什麼順序換由 PTT 決定

/**
 * 這個樣式下每一列應該認成什麼：[{ floor, user, cont, text }]。
 * 經典醒目有兩種列在畫面上沒有任何記號、認不出是留言（comment_parse.js 的 parseNoTimeCommentHeader、modernCommentBodyText 寫明不認），不列在內：
 *   - 原 PO 的留言從第一欄開始、沒有帳號 ⇒ 第二行以後跟內文一模一樣；
 *   - 帳號 12 個字、第一列又寫滿 ⇒ 連樓號都放不下（comments.c 的 avail < 樓號寬＋1）。
 */
function expectedRows(theme) {
  const out = [];
  SEED.comments.forEach((c, i) => {
    const floor = i + 1;
    const rows = wrap(shownText(c));
    if (theme === '經典醒目') {
      const op = c.user === SEED.author;
      if (op) rows.length = 1;
      const left = 80 - (op ? 0 : 3 + c.user.length + 2) - cells(rows[0]);
      if (left < String(floor).length + 2) return;
    }
    rows.forEach((text, k) => out.push({ floor, user: c.user.toLowerCase(), cont: k > 0, text: text.trimEnd() }));
  });
  return out;
}

// 網頁上認成留言的列，由上到下。inView：只要看得到的。
const readCommentRows = (page, { inView = false } = {}) =>
  page.evaluate((inView) => {
    const view = document.querySelector('.main').getBoundingClientRect();
    return [...document.querySelectorAll('#mainContainer [type="bbsrow"][data-pusher]')]
      .map((el, i, all) => {
        const r = el.getBoundingClientRect();
        const block = el.closest('.commentParagraph');
        return {
          floor: Number(el.getAttribute('data-pusher-floor')),
          pusher: el.getAttribute('data-pusher'),
          cont: el.hasAttribute('data-pusher-cont'),
          joined: !!block && i > 0 && all[i - 1].closest('.commentParagraph') === block,
          text: el.textContent.replace(/\u00a0/g, ' ').trimEnd(),
          rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom },
        };
      })
      .filter((o) => !inView || (o.rect.bottom > view.top && o.rect.top < view.bottom));
  }, inView);

// 長留言接回一段（docs/article-paragraphs.md「留言」）之後應該有哪幾段：作者自己換的每一行各一段，字跟種子一樣。
// 刪掉、移除的不列；經典醒目的原 PO 只認得出第一列（見 expectedRows），所以只有第一列、不接。
const gone = (floor) => !!(SEED.comments[floor - 1].deleted || SEED.comments[floor - 1].removed);
function paragraphTexts(theme) {
  const seen = new Set(expectedRows(theme).map((r) => r.floor));
  return SEED.comments.flatMap((c, i) => {
    const floor = i + 1;
    if (!seen.has(floor) || gone(floor)) return [];
    const bare = theme === '經典醒目' && c.user === SEED.author;
    return (bare ? wrap(c.text).slice(0, 1) : c.text.split('\n')).map((text) => ({ floor, text: text.trimEnd() }));
  });
}

// 畫面上的留言有哪幾段（手機卡片）：同一個 .commentParagraph 的列照順序相連，其餘一列一段。
const readParagraphs = async (page) => {
  const all = await page.evaluate(() => {
    const out = [];
    for (const el of document.querySelectorAll('#mainContainer [type="bbsrow"][data-pusher] .commentCardText')) {
      const block = el.closest('.commentParagraph');
      const floor = Number(el.closest('[type="bbsrow"]').getAttribute('data-pusher-floor'));
      const text = [...el.querySelectorAll('[data-type="bbsline"]')].map((n) => n.textContent).join('');
      const last = out[out.length - 1];
      if (block && last && last.block === block) last.text += text;
      else out.push({ block, floor, text });
    }
    return out.map(({ floor, text }) => ({ floor, text: text.replace(/\u00a0/g, ' ').trimEnd() }));
  });
  return all.filter((o) => !gone(o.floor));
};

// 手機卡片：同一個人緊接著的下一則不再寫帳號，右邊標樓號與時間（docs/article-paragraphs.md「同一個人連續幾則」）。
// 種子每 5 分鐘一則、都在同一天。經典醒目的原 PO 第二行起認不出是留言 ⇒ 隔著內文，不算連續。
// 帳號加第一列的字太長時 PTT 只寫樓號、不寫時間（mbbsd/comments.c#comment_render_modern_header）。
function followMarks(theme) {
  const idCells = { 單純易讀: (u) => u.length + 2, 對齊顯示: () => 14, 經典醒目: (u) => (u === SEED.author ? 0 : u.length + 5), 經典批兔: (u) => u.length + 4 };
  const start = new Date(SEED.firstAt).getTime();
  return SEED.comments.flatMap((c, i) => {
    const prev = SEED.comments[i - 1];
    if (!prev || prev.user !== c.user) return [];
    if (theme === '經典醒目' && prev.user === SEED.author && wrap(prev.text).length > 1) return [];
    const at = new Date(start + i * SEED.everySeconds * 1000 + 8 * 3600e3).toISOString().slice(11, 16);
    const floor = `#${i + 1}`;
    const room = 80 - idCells[theme](c.user) - cells(wrap(shownText(c))[0]) - floor.length - 2;
    return [room >= 11 ? `${floor} ${at}` : floor];
  });
}
const readFollowMarks = (page) =>
  page.evaluate(() => [...document.querySelectorAll('#mainContainer .commentCardFollowMark')].map((n) => n.getAttribute('data-time')));

// 某個人有幾則（篩選列上的數字也是這樣數）。
const countBy = (user) => SEED.comments.filter((c) => c.user === user).length;

// 開著的右鍵／長按選單裡的一項（context_menu_entries.js 的 key）。手機有 data-cmenu，電腦只有字。
const menuItem = async (page, key) => {
  const text = await page.evaluate((k) => window.__i18n(`cmenu_${k}`), key);
  return page.locator(`[data-cmenu="${key}"]`).or(page.locator('.DropdownMenu').getByText(text, { exact: true }));
};

module.exports = { SEED, THEMES, expectedRows, paragraphTexts, readParagraphs, followMarks, readFollowMarks, readCommentRows, countBy, menuItem };
