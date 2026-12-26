// 測試站留言區那篇（tools/ptt-test-site/comments.json）：PTT 會畫成哪幾列、網頁上認成哪幾列。
const SEED = require('../../../tools/ptt-test-site/comments.json');

const cells = (s) => [...s].reduce((n, ch) => n + (ch.charCodeAt(0) < 0x80 ? 1 : 2), 0);

// 一則留言折成幾列：service/nest/model/commenttext.go#WrapComment（一列 60 欄，只在放不下時折，不看字）。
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
const THEMES = ['單純易讀', '對齊顯示', '經典醒目', '經典批兔'];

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
      .map((el) => {
        const r = el.getBoundingClientRect();
        return {
          floor: Number(el.getAttribute('data-pusher-floor')),
          pusher: el.getAttribute('data-pusher'),
          cont: el.hasAttribute('data-pusher-cont'),
          text: el.textContent.replace(/\u00a0/g, ' ').trimEnd(),
          rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom },
        };
      })
      .filter((o) => !inView || (o.rect.bottom > view.top && o.rect.top < view.bottom));
  }, inView);

// 某個人有幾則（篩選列上的數字也是這樣數）。
const countBy = (user) => SEED.comments.filter((c) => c.user === user).length;

// 開著的右鍵／長按選單裡的一項（context_menu_entries.js 的 key）。手機有 data-cmenu，電腦只有字。
const menuItem = async (page, key) => {
  const text = await page.evaluate((k) => window.__i18n(`cmenu_${k}`), key);
  return page.locator(`[data-cmenu="${key}"]`).or(page.locator('.DropdownMenu').getByText(text, { exact: true }));
};

module.exports = { SEED, THEMES, expectedRows, readCommentRows, countBy, menuItem };
