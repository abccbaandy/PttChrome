// 看板分頁在手機（src/js/board_tabs.js、docs/board-tabs.md）：App Bar 右邊、只列別的板（標題就是
// 現在這個板），tap 切板送原生 s。素材是逐幀餵的文章列表（同 board_tabs.offline.spec.js，各自一份）。
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const { bootOffline, waitScreenSettled } = require('../helpers/replay');
const { startCapture, peekCapture, takeCapture } = require('../helpers/capture');

const U2B_SRC = `(str) => {
  let out = '';
  for (const ch of str) {
    const c = ch.charCodeAt(0);
    if (c < 0x80) { out += ch; continue; }
    out += String.fromCharCode(window.lib.u2bArray[2 * c]) +
      String.fromCharCode(window.lib.u2bArray[2 * c + 1]);
  }
  return out;
}`;

// head：{ row0, row2 } 換掉標題列／表頭列（預設沒有看板中文標題與人氣）。
async function drawList(page, board, head) {
  await page.evaluate(
    ({ src, board, head }) => {
      const u2b = new Function('return ' + src)();
      const REV = '\x1b[7m';
      const OFF = '\x1b[0m';
      let d = '\x1b[2J';
      d += '\x1b[1;1H' + REV + u2b(head ? head.row0 : ('【板主:test】' + '看板《' + board + '》').padEnd(80)) + OFF;
      d += '\x1b[2;1H' + u2b('[←]離開 [→]閱讀 [^P]發表文章 [b]備忘錄');
      d += '\x1b[3;1H' + REV + u2b(head ? head.row2 : '  編號    日 期 作  者       文  章  標  題'.padEnd(70)) + OFF;
      [1233, 1234, 1235].forEach((n, i) => {
        d += '\x1b[' + (4 + i) + ';1H' + u2b(String(n).padStart(7) + '    ' + ' 9/01 ' + 'someone'.padEnd(13) + '□[閒聊] 測試 ' + n);
      });
      d += '\x1b[24;1H' + u2b(' 文章選讀  (y)回應(X)推文(^X)轉錄 ');
      d += '\x1b[4;1H';
      window.__app.onData(d);
    },
    { src: U2B_SRC, board, head }
  );
  await waitScreenSettled(page, { 2: '編號', 23: '文章選讀' });
}

const tabs = (page) => page.locator('#boardTabs');

async function boot(page, prefs) {
  await page.addInitScript(() => {
    try {
      localStorage.setItem(
        'pttchrome.boardTabs.v1',
        JSON.stringify([
          { name: 'Stock', at: 1 },
          { name: 'Gossiping', at: 2 },
        ])
      );
    } catch (e) {}
  });
  await bootOffline(page, ptt, { boardTabs: true });
  // 自己畫的列表驗的是原生路徑；列表好讀一 engage 就會自己往線路送機器鍵。
  await ptt.applyPrefs(page, Object.assign({ enableEasyReadingList: false }, prefs || {}));
  await drawList(page, 'Test');
}

// 分頁浮在 App Bar 上：列表副標（人氣 · 看板中文標題）在分頁左邊就截斷，不從分頁底下露出來。
test('手機：App Bar 副標在分頁左邊截斷、單行，人氣看得到', async ({ page }) => {
  await boot(page);
  await drawList(page, 'Test', {
    row0: '【板主:test】  很長很長很長很長很長很長很長很長的看板標題  看板《Test》 ',
    row2: '   編號    日 期 作  者       文  章  標  題                          人氣:1945 ',
  });
  const sub = page.locator('#mobileAppBar [data-key="__subtitle"]');
  await expect(sub).toHaveText('人氣 1945 · 很長很長很長很長很長很長很長很長的看板標題');
  await expect(tabs(page)).toBeVisible();
  const m = () =>
    page.evaluate(() => {
      const s = document.querySelector('#mobileAppBar [data-key="__subtitle"]');
      const r = document.createRange();
      r.setStart(s.firstChild, 0);
      r.setEnd(s.firstChild, '人氣 1945'.length);
      const box = s.getBoundingClientRect();
      const left = document.getElementById('boardTabs').getBoundingClientRect().left;
      return {
        clear: box.right <= left,
        cut: s.scrollWidth > s.clientWidth,
        oneLine: Math.abs(box.height - parseFloat(getComputedStyle(s).lineHeight)) < 0.5,
        popularityShown: r.getBoundingClientRect().right <= box.right,
      };
    });
  // 分頁寬度由 ResizeObserver 在下一幀寫進 CSS 變數。
  await expect.poll(m).toEqual({ clear: true, cut: true, oneLine: true, popularityShown: true });
});

test('手機：分頁在 App Bar 右邊、只列別的板；tap ⇒ 送原生 s', async ({ page }) => {
  await boot(page);
  await expect(page.locator('body')).toHaveClass(/mobile-layout/);
  await expect(tabs(page).locator('[data-board-tab]')).toHaveText(['Stock', 'Gossiping']);
  const bar = await page.locator('.mobileAppBar').first().boundingBox();
  const box = await tabs(page).boundingBox();
  expect(box.y).toBeGreaterThanOrEqual(bar.y);
  expect(box.y + box.height).toBeLessThanOrEqual(bar.y + bar.height + 1);
  await startCapture(page);
  await tabs(page).locator('[data-board-tab="Stock"]').tap();
  await expect.poll(() => peekCapture(page)).toContain('s');
  expect(await takeCapture(page)).toBe('s\f');
});
