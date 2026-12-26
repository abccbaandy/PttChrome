// 手機好讀文章折行後的懸掛縮排（P86，js/hang_indent.js、docs/mobile.md「折行時保留縮排」）。
// 只在 offline-mobile project 跑（Pixel 7 模擬）。素材 stock-end：盤後閒聊的內文用行首空白
// 排名單，手機上一列折成好幾行。
// 症狀：續行一律回到最左邊，夾在兩行縮排之間像另一行字。
// 鎖：真 boot、真字型與 fixedResize 的格寬下，續行左緣對齊第一行的第一個字；關掉開關回到原狀。
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const { findCassettes, bootOffline, replayCassette } = require('../helpers/replay');
const { scrollIntoViewStable } = require('../helpers/layout');
const { openLongArticle } = require('../helpers/pmore_long_article');

const cassette = findCassettes('article').find((a) => a.__file === 'stock-end.json');

// 行首有空白、而且真的被折成多行的內文列（沒有預覽盒）的 srow。
const wrappedIndentedRows = (page) =>
  page.evaluate(() => {
    const chh = window.__app.view.chh;
    return Array.from(document.querySelectorAll('#mainContainer span[type="bbsrow"]'))
      .filter((el) => {
        if (el.querySelector('.inlinePreviewSlot, img, video, iframe')) return false;
        if (el.hasAttribute('data-pusher')) return false;
        const t = el.textContent;
        if (!/^[ 　]+\S/.test(t)) return false;
        return el.getBoundingClientRect().height > chh * 1.5;
      })
      .map((el) => el.getAttribute('srow'));
  });

// 每一行（line box）第一個字的 x，以及第一個非空白字的 x（相對列節點左緣）。
const lineStarts = (page, srow) =>
  page.evaluate((srow) => {
    const node = document.querySelector(`#mainContainer span[type="bbsrow"][srow="${srow}"]`);
    const left = node.getBoundingClientRect().left;
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    const starts = [];
    let lastTop = null;
    let firstText = null;
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      for (let i = 0; i < t.length; ++i) {
        const r = document.createRange();
        r.setStart(t, i);
        r.setEnd(t, i + 1);
        const rect = r.getClientRects()[0];
        if (!rect || !rect.width) continue;
        if (lastTop === null || rect.top > lastTop + 5) {
          starts.push(rect.left - left);
          lastTop = rect.top;
        }
        if (firstText === null && t.data[i].trim()) firstText = rect.left - left;
      }
    }
    return { starts, firstText, hang: node.classList.contains('hangIndent') };
  }, srow);

test.describe('手機折行保留縮排（P86，離線重放 stock-end）', () => {
  test.skip(!cassette, '缺 stock-end cassette');

  for (const on of [true, false]) {
    test(on ? '開：續行對齊第一行的第一個字' : '關：續行回到最左邊、不加 class', async ({ page }) => {
      test.setTimeout(90000);
      await bootOffline(page, ptt);
      await ptt.applyPrefs(page, { enableEasyReading: true, mobileHangIndent: on });
      await replayCassette(page, cassette, { easyReading: true });
      await expect.poll(() => page.evaluate(() => window.__app.view.reflow)).toBe(true);

      const rows = await wrappedIndentedRows(page);
      expect(rows.length).toBeGreaterThan(0);
      const srow = rows[0];
      await scrollIntoViewStable(page, `#mainContainer span[type="bbsrow"][srow="${srow}"]`);
      const { starts, firstText, hang } = await lineStarts(page, srow);
      expect(hang).toBe(on);
      expect(starts.length).toBeGreaterThan(1);
      expect(firstText).toBeGreaterThan(4);
      // 第一行照舊從 0 起（行首空白自己佔住縮排）。
      expect(starts[0]).toBeLessThan(1);
      for (const s of starts.slice(1)) {
        if (on) expect(Math.abs(s - firstText)).toBeLessThan(1.5);
        else expect(s).toBeLessThan(1);
      }
      // 不能把版面撐出水平捲軸。
      const overflow = await page.evaluate(() => {
        const main = document.querySelector('.main');
        return main.scrollWidth - main.clientWidth;
      });
      expect(overflow).toBeLessThanOrEqual(0);
    });
  }
});

// 被 PTT 切成好幾列的段落接回一段（docs/article-paragraphs.md）。規則與畫法在 unit；這裡守真 boot 下：
// 跨頁也接得起來、列號定位（跳到某列、閱讀位置來回）仍正確、找字跨得過接合處、關掉開關恢復。
const TEXT = '這一段是用來確認長段落的內文，寫的人在編輯器裡一路打下去沒有自己按換行，系統存檔之後會自動排成每列七十八欄，讀的人看到的應該還是完整的一段話';
// 每列 39 個全形字＝78 格。第 21～25 行一段，跨過第一頁的尾巴（一頁 23 行）。
const CHARS = Array.from(TEXT.repeat(3));
const PARA = Object.fromEntries([0, 1, 2, 3].map((i) => [21 + i, CHARS.slice(i * 39, i * 39 + 39).join('')]));
PARA[25] = '結尾在這裡。';
const FIRST = 20; // 第 21 行的 srow
const rowSel = (r) => `#mainContainer span[type="bbsrow"][srow="${r}"]`;

test('段落接回一段：跨頁接續、列號定位與閱讀位置正確、關掉開關恢復', async ({ page }) => {
  test.setTimeout(90000);
  await openLongArticle(page, ptt, { total: 80, bodies: PARA, read: 'forward' });
  await expect.poll(() => page.evaluate(() => window.__app.view.reflow)).toBe(true);
  const block = page.locator('#mainContainer .articleParagraph');
  await expect(block).toHaveCount(1);
  expect(await block.evaluate((b) => [...b.querySelectorAll('[srow]')].map((e) => Number(e.getAttribute('srow'))))).toEqual(
    [0, 1, 2, 3, 4].map((i) => FIRST + i)
  );
  expect((await block.evaluate((b) => b.textContent)).trimEnd()).toBe(Object.values(PARA).join(''));
  await scrollIntoViewStable(page, rowSel(FIRST));

  // 上一列最後一個字與下一列第一個字在同一行、緊鄰。
  const gap = await page.evaluate(
    ([a, b]) => {
      const texts = (sel) => {
        const w = document.createTreeWalker(document.querySelector(sel), NodeFilter.SHOW_TEXT);
        const out = [];
        for (let t = w.nextNode(); t; t = w.nextNode()) out.push(t);
        return out;
      };
      const box = (t, i) => {
        const r = document.createRange();
        r.setStart(t, i);
        r.setEnd(t, i + 1);
        return r.getBoundingClientRect();
      };
      const last = texts(a).pop();
      const x = box(last, last.length - 1);
      const y = box(texts(b)[0], 0);
      return { dx: Math.abs(y.left - x.right), dy: Math.abs(y.top - x.top) };
    },
    [rowSel(FIRST), rowSel(FIRST + 1)]
  );
  expect(gap.dx).toBeLessThan(2);
  expect(gap.dy).toBeLessThan(2);

  // 跳到段落中間那一列：那一列在畫面頂端；讀出來的閱讀位置放回去，停在同一處。
  const pos = await page.evaluate((r) => {
    const { view, easyReading } = window.__app;
    const main = document.querySelector('.main');
    easyReading.scrollToArticleRow(r);
    const el = document.querySelector(`#mainContainer span[type="bbsrow"][srow="${r}"]`);
    const jump = el.getBoundingClientRect().top - main.getBoundingClientRect().top;
    const at = main.scrollTop;
    const index = view.currentLineIndex();
    main.scrollTop = 0;
    main.scrollTop = view.pageRowTop(index);
    return { jump, at, index, back: main.scrollTop };
  }, FIRST + 2);
  expect(Math.abs(pos.jump)).toBeLessThan(4);
  expect(pos.index).toBeGreaterThanOrEqual(FIRST + 1);
  expect(pos.index).toBeLessThan(FIRST + 3);
  expect(Math.abs(pos.back - pos.at)).toBeLessThan(3);

  // 關掉：每一列回到自己一行，字不變。
  const text = await page.locator(rowSel(FIRST + 1)).evaluate((e) => e.textContent.trimEnd());
  await ptt.applyPrefs(page, { mobileJoinParagraphs: false });
  await page.evaluate(() => window.__app.view.redraw(true));
  await expect(block).toHaveCount(0);
  await expect(page.locator(rowSel(FIRST + 1))).toHaveCSS('display', 'block');
  expect(await page.locator(rowSel(FIRST + 1)).evaluate((e) => e.textContent.trimEnd())).toBe(text);
});
