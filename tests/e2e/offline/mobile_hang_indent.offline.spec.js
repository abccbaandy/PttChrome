// 手機好讀文章折行後的懸掛縮排（P86，js/hang_indent.js、docs/mobile.md「折行時保留縮排」）。
// 只在 offline-mobile project 跑（Pixel 7 模擬）。素材 stock-end：盤後閒聊的內文用行首空白
// 排名單，手機上一列折成好幾行。
// 症狀：續行一律回到最左邊，夾在兩行縮排之間像另一行字。
// 鎖：真 boot、真字型與 fixedResize 的格寬下，續行左緣對齊第一行的第一個字；關掉開關回到原狀。
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const { findCassettes, bootOffline, replayCassette } = require('../helpers/replay');
const { installPaintedFrameProbe, scrollIntoViewStable, waitScrollStable } = require('../helpers/layout');
const { installLongArticleSim, openLongArticle } = require('../helpers/pmore_long_article');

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

// 長留言接回一段（docs/article-paragraphs.md「留言」）。End 往回讀時一列一列畫，整篇接起來的那一刻才接成段落 ⇒
// 那一幀整頁高度變很多，停在文末、捲到留言中間的人都不可以被帶走。
// 第 20 行起是新格式留言：每三則有一則 4 列的長留言（每列 30 個全形字＝60 格）。
function longComments(atLeast) {
  const bodies = {};
  const room = (t) => 80 - Array.from(t).reduce((w, c) => w + (c > '\x7f' ? 2 : 1), 0);
  let n = 20;
  let last = 0; // 最後一則離文末還有 8 行以上的長留言
  for (let floor = 1; n <= atLeast; ++floor) {
    const user = ['alice', 'bob', 'carol'][floor % 3];
    const text = floor % 3 ? ['短短一句'] : [0, 1, 2, 3].map((k) => CHARS.slice(k * 30 + (floor % 7), k * 30 + 30 + (floor % 7)).join(''));
    if (text.length > 1 && n + 12 <= atLeast) last = floor;
    text.forEach((t, k) => {
      const left = k ? `→ ${' '.repeat(user.length - 1)}${t}` : `${user}: ${t}`;
      // 放不下時間就只剩樓號（mbbsd/comments.c）。
      const right = k ? '' : room(left) > 16 ? `12/24 10:00 #${floor}` : `#${floor}`;
      bodies[n++] = left + ' '.repeat(room(left) - right.length) + right;
    });
  }
  return { bodies, total: n - 1, last };
}

for (const place of ['停在文末', '捲到留言中間'])
  for (const on of [true, false]) test(`長留言接回一段：End 往回讀接合的那一刻，畫面不跳（${place} ${on}）`, async ({ page }) => {
    const { bodies, total, last } = longComments(300);
    await bootOffline(page, ptt);
    await ptt.applyPrefs(page, { enableEasyReadingList: false, mobileJoinParagraphs: on });
    // 按 End 之前不回應；文末到了再停一次，等讀者站好才放行。
    await page.evaluate(() => {
      window.__step = 0;
      window.__simHold = () => {
        const rv = window.__app.view._reverse;
        return window.__step === 0 || (window.__step === 1 && !!(rv && rv.tailComplete));
      };
    });
    await installLongArticleSim(page, { total, bodies });
    await page.waitForFunction(() => window.__app.buf.pageState === 3);
    await page.evaluate(() => window.__app.easyReading.enterEasyReading());
    await page.waitForFunction(() => window.__app.view.useEasyReadingMode && window.__app.buf.pageLines.length > 0);
    await page.keyboard.press('End');
    await page.evaluate(() => (window.__step = 1));
    await page.waitForFunction(() => window.__app.view._reverse && window.__app.view._reverse.tailComplete);
    await expect(page.locator('#mainContainer .commentParagraph')).toHaveCount(0);

    // 讀者看著的那一列：長留言的第三列。
    const third = `#mainContainer [data-pusher-floor="${last}"][data-pusher-cont]`;
    if (place !== '停在文末') {
      const size = page.viewportSize();
      await page.mouse.move(size.width / 2, size.height / 2);
      await page.mouse.wheel(0, -100); // 自己捲過才不再貼著文末（bottom_stick.js）
      await page.waitForFunction(() => !window.__app.easyReading._bottomStick.engaged);
      await waitScrollStable(page, '.main');
      await page.locator(third).nth(1).evaluate((el) => el.scrollIntoView({ block: 'start' }));
      await waitScrollStable(page, '.main');
    }
    await installPaintedFrameProbe(page);
    await page.evaluate(
      ([sel, bottom]) => {
        const m = document.querySelector('.main');
        window.__at = [];
        window.__raw = [];
        const read = () => {
          if (bottom) return Math.round(m.scrollHeight - m.clientHeight - m.scrollTop);
          const el = document.querySelectorAll(sel)[1];
          const t = el && document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode();
          if (!t) return null;
          const r = document.createRange();
          r.setStart(t, 0);
          r.setEnd(t, 1);
          return Math.round(r.getBoundingClientRect().top - m.getBoundingClientRect().top);
        };
        window.__paintedFrame.add(() => window.__at.push(read()));
        const raf = () => (window.__raw.push(read()), requestAnimationFrame(raf));
        requestAnimationFrame(raf);
        window.__step = 2;
      },
      [third, place === '停在文末']
    );
    await page.waitForFunction(() => !window.__app.easyReading._reverse && window.__app.easyReading.easyReadingReachedPageEnd);
    const frames = await page.evaluate(() => window.__at.length);
    await page.waitForFunction((n) => window.__at.length > n + 5, frames);
    const at = await page.evaluate(() => window.__at);
    console.log(`JOIN ${place} on=${on} painted=${JSON.stringify([...new Set(at)])} raw=${JSON.stringify([...new Set(await page.evaluate(() => window.__raw))])}`);
    if (on) await expect(page.locator(`#mainContainer .commentParagraph:has([data-pusher-floor="${last}"])`)).toHaveCount(1);
    const from = place === '停在文末' ? 0 : at[0];
    expect(Math.max(...at.map((v) => Math.abs(v - from))), JSON.stringify(at)).toBeLessThanOrEqual(4);
  });
