// 連自己架的 PTT（docs/ptt-test-site.md）：不用長推文，自己在 PTT 的多行文字區寫留言。
//   底列的「(^X)送出」用點的 → PTT 再問一次 → 送出；重開文章後，第二行也點得到那個人、
//   「回覆」填的是 >>樓號，而且真的送得出去。
const { test, expect } = require('@playwright/test');
const {
  autoLoginBoot,
  gotoBoard,
  pressAndSettle,
  readScreen,
  waitEasyReadingComplete,
  waitScreenIdle,
  attachConsole,
} = require('../helpers/ptt');

const pageState = (page) => page.evaluate(() => window.__app.buf.pageState);
const promptKind = (page) => page.evaluate(() => window.__app.buf.promptKind());
const label = (page, key) => page.evaluate((k) => window.__i18n(k), key);

const shot = async (page, name) => {
  await page.screenshot({ path: `test-results/test-site-shots/${name}.jpg`, type: 'jpeg', quality: 60 });
  console.log(`--- ${name} ---\n${await readScreen(page)}\n---`);
};

// 從下面數第二篇（最後一篇給 comment_multiline.spec.js 用，兩支不互相影響）。
async function openArticle(page) {
  await pressAndSettle(page, 'End');
  await pressAndSettle(page, 'ArrowUp');
  await pressAndSettle(page, 'Enter');
  await expect.poll(() => pageState(page)).toBe(3);
  await waitScreenIdle(page);
  await waitEasyReadingComplete(page, { timeout: 20000 });
}

async function backToList(page) {
  for (let i = 0; i < 4 && (await pageState(page)) !== 2; i++) await pressAndSettle(page, 'ArrowLeft');
}

test('自己寫多行留言：點「送出」送得出去；第二行也算同一個人；回覆填 >>樓號', async ({ page }) => {
  test.setTimeout(120000);
  const logs = attachConsole(page);
  try {
    await autoLoginBoot(page, { prefs: { pushKeyOpensLongPush: false, enableEasyReadingList: false, enableCommentBar: true } });
    await gotoBoard(page, 'Test');
    await openArticle(page);

    // X → 單行輸入列 → Tab 改多行 → 兩行。
    await page.locator('#t').focus();
    await page.keyboard.press('Shift+X');
    await expect.poll(() => promptKind(page), { timeout: 20000 }).toBe('input');
    await page.keyboard.press('Tab');
    await expect.poll(() => promptKind(page), { timeout: 20000 }).toBe('textArea');
    await page.keyboard.type('first line');
    await page.keyboard.press('Enter');
    await page.keyboard.type('second line');
    await waitScreenIdle(page);
    await shot(page, 'area-1-typed');

    const keys = page.locator('#mainContainer a.fnKey');
    await expect.poll(() => keys.evaluateAll((els) => els.map((e) => e.getAttribute('data-fnkey')))).toEqual(['(^X)', '(^C)']);
    await keys.first().click();
    await expect.poll(() => readScreen(page), { timeout: 20000 }).toContain('(Y/S)送出');
    await shot(page, 'area-2-confirm');
    await page.keyboard.press('y');
    await page.keyboard.press('Enter');
    await expect.poll(() => promptKind(page), { timeout: 20000 }).toBe(null);
    await waitScreenIdle(page);

    await backToList(page);
    await openArticle(page);
    await shot(page, 'area-3-reopened');
    const second = page.locator('#mainContainer [type="bbsrow"][data-pusher-cont]').filter({ hasText: 'second' });
    await expect(second).toHaveCount(1);
    await expect(second).toHaveAttribute('data-pusher', 'e2ealice');
    await expect(second).toHaveAttribute('data-pusher-floor', '1');

    // 第二行：內容左邊的帳號、右邊的空白都不是標人（指標不是手指），點內容 ⇒ 整則都亮。
    const at = await second.evaluate((el) => {
      const w = window.__app.view.chw;
      return ['data-pusher-col', 'data-pusher-end'].map((k) => Number(el.getAttribute(k)) * w);
    });
    const y = (await second.boundingBox()).height / 2;
    const clickable = async (x) => {
      await second.hover({ position: { x, y } });
      return page.evaluate(() => getComputedStyle(document.querySelector('#BBSWin')).cursor === 'pointer');
    };
    expect(await clickable(at[0] - 12)).toBe(false);
    expect(await clickable(at[1] + 40)).toBe(false);
    expect(await clickable(at[0] + 4)).toBe(true);
    await second.click({ position: { x: at[0] + 4, y } });
    await expect(page.locator('#mainContainer .pusherHighlight')).toHaveCount(2);
    await shot(page, 'area-4-highlight');

    // 右鍵第二行 → 回覆 → 推文列先填好 >>1。
    await second.click({ button: 'right' });
    await page
      .locator('.DropdownMenu')
      .first()
      .getByText(`${await label(page, 'cmenu_replyComment')} 'e2ealice'`, { exact: true })
      .click();
    const input = page.locator('#commentBar [name="commentBarText"]');
    await expect(input).toHaveValue('>>1 ');
    await shot(page, 'area-5-reply');
    await page.keyboard.type('reply');
    await page.keyboard.press('Enter');
    await waitScreenIdle(page);
    await expect.poll(() => page.evaluate(() => window.__app.longPush.active), { timeout: 30000 }).toBe(false);

    await backToList(page);
    await openArticle(page);
    await shot(page, 'area-6-replied');
    expect(await readScreen(page)).toContain('>>1 reply');
  } catch (e) {
    await shot(page, 'area-failed').catch(() => {});
    console.log(logs.slice(-40).join('\n'));
    throw e;
  }
});
