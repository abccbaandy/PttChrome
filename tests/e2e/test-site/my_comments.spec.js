// 連自己架的 PTT（docs/ptt-test-site.md）：新留言系統可以改自己的留言。文章裡按 E 是「我的留言」清單，
// 點（手機是點一下）自己的留言就開始改；以前這張畫面被當成文章，點下去變成翻頁。
// 右鍵留言的「修改這則留言」也在這裡走一遍（手機長按、自己的文章在 list_new_comments.spec.js）；
// 「看名片」（docs/user-card.md）也是：留言者、檔頭的作者、文章列表上的作者。
const { test, expect } = require('@playwright/test');
const { autoLoginBoot, applyPrefs, gotoBoard, pressAndSettle, waitEasyReadingComplete, waitScreenIdle } = require('../helpers/ptt');
const { menuItem } = require('../helpers/site_comments');

const state = (page) => page.evaluate(() => window.__app.buf.pageState);
const rowText = (page, y) => page.evaluate((r) => window.__app.buf.getRowText(r < 0 ? window.__app.buf.rows + r : r, 0, 80), y);
const kind = (page) => page.evaluate(() => window.__app.buf.promptKind());
const shot = (page, name) =>
  page.screenshot({ path: `test-results/test-site-shots/${name}.jpg`, type: 'jpeg', quality: 60 });

// 清單上的第一則：點下去要開始改（單行的留言先開單行輸入，多行的直接開文字區）。
async function tapMine(page, name) {
  // 編輯時清單的列都還在 ⇒ 看底列回來了沒有才算回到清單。
  await expect.poll(() => rowText(page, -1), { timeout: 10000 }).toContain('(Enter)修改');
  await waitScreenIdle(page);
  // 350ms 內的第二下算雙擊、不送（App.setDblclickTimer）。
  await page.waitForFunction(() => !window.__app.dblclickTimer);
  expect(await state(page)).toBe(1);
  expect(await rowText(page, 2)).toMatch(/^>\s+\d+ e2ealice/);
  // locator.click 會等那一列不再移動（剛換版面時還在排）。要給位置：預設點的地方落在左邊的離開帶。
  const row = page.locator('#mainContainer [data-type="bbsline"]').nth(2);
  const box = await row.boundingBox();
  await row.click({ position: { x: box.width / 2, y: box.height / 2 } });
  await expect
    .poll(async () => `${await kind(page)}：${await rowText(page, -1)}`, { timeout: 10000 })
    .toMatch(/^(input|textArea)：/);
  await shot(page, name);
}

// 右鍵第 col 欄的帳號 → 「看名片」→ 等名片出來 → 關掉（button：改按框裡的這顆鈕，框也會關）。
const cardFields = (page) => page.getByTestId('userCardFields');
async function seeCard(page, row, col, name, button = /^(關閉|Close)$/) {
  const x = await page.evaluate((c) => {
    const g = window.__app.gridGeometry();
    return c * g.chw * g.scaleX;
  }, col);
  await row.click({ button: 'right', position: { x, y: 8 } });
  // 這一項的字後面帶帳號 ⇒ 不能用 menuItem（整串比對）。
  await page.locator('.DropdownMenu').getByText(/'e2ebob'$/).filter({ hasText: /看名片|View profile/ }).click({ timeout: 10000 });
  await expect(cardFields(page)).toContainText('登入次數', { timeout: 20000 });
  await expect(cardFields(page)).toContainText('上次上站');
  await shot(page, name);
  await page.getByRole('button', { name: button }).last().click();
  await expect(cardFields(page)).toHaveCount(0, { timeout: 20000 });
}

// 列表現在的樣子：誰在畫、選著哪一篇、視口頂端是哪一篇；原生列表看 PTT 的游標在哪一列（列表好讀的背景補頁會移它，不看）。
const listState = (page) =>
  page.evaluate(() => {
    const { listSession: s, buf } = window.__app;
    const at = s.readingPosition();
    return { mode: buf.listRenderMode, state: s.state, selected: s._selectedNum, top: at && at.topNum, row: buf.listRenderMode === 'native' ? buf.cur_y : null };
  });
// 從列表第一列的作者查，關掉後停在同一份列表、同一列。
async function seeListCard(page, name) {
  await waitScreenIdle(page);
  const before = await listState(page);
  await seeCard(page, page.locator('#mainContainer [type="bbsrow"][data-list-author="e2ebob"]').first(), 19, name);
  await waitScreenIdle(page);
  expect(await state(page)).toBe(2);
  expect(await listState(page)).toEqual(before);
  return before;
}

// 手機：長按（桌機 Chromium 的長按不發 contextmenu，用真右鍵代替，docs/mobile.md）→「看名片」→ 等名片出來、退回原本的畫面。
async function seeCardOnPhone(page, target, name) {
  await waitScreenIdle(page);
  await target.click({ button: 'right' });
  await page.locator('[data-cmenu="userCard"]').click();
  await expect(cardFields(page)).toContainText('登入次數', { timeout: 20000 });
  await expect.poll(() => page.evaluate(() => window.__app.userCard.active), { timeout: 20000 }).toBe(false);
  // 名片檔的圖不折行：五行就是五行高，放不下的往右捲。
  const plan = page.getByTestId('userCardPlan');
  const size = await plan.evaluate((el) => ({ lines: Math.round(el.clientHeight / parseFloat(getComputedStyle(el).lineHeight)), scrolls: el.scrollWidth > el.clientWidth }));
  expect(size).toEqual({ lines: 5, scrolls: true });
  await shot(page, name);
}

// 文章列表（游標停在「留言區」那一篇）→ 文章 →（inArticle：在文章裡先做的事）→ 「我的留言」。
async function openMine(page, inArticle = async () => {}) {
  await pressAndSettle(page, 'Enter');
  await waitEasyReadingComplete(page, { timeout: 20000 });
  await inArticle();
  await page.locator('#t').focus();
  await page.keyboard.press('Shift+E');
  await expect.poll(() => rowText(page, 0), { timeout: 10000 }).toContain('我的留言');
}

// 電腦與手機版面在同一次登入裡做（每多登入一次，「留言」那格就慢十幾秒）。
test('文章裡按 E，點自己的留言就開始改：電腦、手機版面', async ({ page }) => {
  test.setTimeout(180000);
  await autoLoginBoot(page);
  await gotoBoard(page, 'Test');
  await pressAndSettle(page, 'Home');
  await pressAndSettle(page, 'ArrowDown');
  await openMine(page);
  await tapMine(page, 'my-comments-edit');

  // 單行輸入按 ^C 直接放棄，回到清單；清單按 ← 回文章列表。
  await page.keyboard.press('Control+c');
  await expect.poll(() => rowText(page, -1), { timeout: 10000 }).toContain('(Enter)修改');
  await pressAndSettle(page, 'ArrowLeft');
  await expect.poll(() => state(page), { timeout: 10000 }).toBe(2);

  // 右鍵自己的留言直接改（docs/comment-edit.md）。改的是最後一則「路過」；comments_read 已經跑完，種子不用還原。
  await pressAndSettle(page, 'Enter');
  await waitEasyReadingComplete(page, { timeout: 20000 });
  const last = page.locator('[data-pusher="e2ealice"][data-pusher-floor]').last();
  await expect(last).toContainText('路過');
  const box = await last.boundingBox();
  await last.click({ button: 'right', position: { x: 300, y: box.height / 2 } });
  await (await menuItem(page, 'editComment')).click();
  const edit = page.locator('textarea[name="commentEditText"]');
  await expect(edit).toHaveValue('路過', { timeout: 20000 });
  await edit.fill(`改過的第一行\n\n${'很長的一行'.repeat(9)}`);
  await shot(page, 'comment-edit');
  await edit.press('Control+Enter');
  await expect(edit).toHaveCount(0, { timeout: 30000 });
  await expect.poll(() => state(page), { timeout: 10000 }).toBe(3);
  await waitEasyReadingComplete(page, { timeout: 20000 });
  await expect(page.locator('#mainContainer')).toContainText('改過的第一行');
  await expect(page.locator('#mainContainer')).not.toContainText('路過');
  await shot(page, 'comment-edit-done');
  // 再打開：讀回來的原文沒有多出折行的換行。按取消，回到文章、沒有改。
  await last.scrollIntoViewIfNeeded();
  await last.click({ button: 'right', position: { x: 300, y: box.height / 2 } });
  await (await menuItem(page, 'editComment')).click();
  await expect(edit).toHaveValue(`改過的第一行\n\n${'很長的一行'.repeat(9)}`, { timeout: 20000 });
  await page.getByRole('button', { name: '取消' }).or(page.getByRole('button', { name: 'Cancel' })).click();
  await expect(edit).toHaveCount(0, { timeout: 30000 });
  await expect.poll(() => state(page), { timeout: 10000 }).toBe(3);
  await waitEasyReadingComplete(page, { timeout: 20000 });
  // 看留言者的名片（docs/user-card.md）：不離開文章，關掉之後停在原來的地方。
  const someone = page.locator('[data-pusher="e2ebob"][data-pusher-floor]').last();
  await someone.scrollIntoViewIfNeeded();
  await waitScreenIdle(page);
  const top = async () => Math.round((await someone.boundingBox()).y);
  const where = () => page.evaluate(() => {
    const v = window.__app.view;
    const d = v.mainDisplay;
    return { line: v.currentLineIndex(), top: Math.round(d.scrollTop), height: d.scrollHeight, lines: window.__app.buf.pageLines.length };
  });
  const before = await top();
  const whereBefore = await where();
  // 帳號那幾格才有這一項（留言內文是「回覆這則」那些）。
  const idCol = await someone.evaluate((el) => parseInt(el.getAttribute('data-pusher-id-col'), 10) || 3);
  await seeCard(page, someone, idCol + 2, 'user-card');
  await expect.poll(() => state(page), { timeout: 10000 }).toBe(3);
  await waitEasyReadingComplete(page, { timeout: 20000 });
  await expect
    .poll(async () => Math.abs((await top()) - before), { timeout: 10000, message: `看名片前 ${JSON.stringify(whereBefore)}、後 ${JSON.stringify(await where())}` })
    .toBeLessThan(30);
  // 檔頭的作者（「作者  帳號 (暱稱)」）：關掉後還在同一篇，檔頭還在眼前。
  const header = page.locator('#mainContainer [type="bbsrow"]').filter({ hasText: /^\s*作者\s+e2ebob/ }).first();
  await header.scrollIntoViewIfNeeded();
  await waitScreenIdle(page);
  await seeCard(page, header, 9, 'user-card-header');
  await expect.poll(() => state(page), { timeout: 10000 }).toBe(3);
  await waitEasyReadingComplete(page, { timeout: 20000 });
  await expect(header).toBeInViewport({ timeout: 10000 });
  // 「他在這個板的文章」：退回列表、搜尋作者，停在搜尋結果，每一列都是他寫的。
  const POSTS = /^(他在這個板的文章|Their posts on this board)$/;
  const onlyBob = async () => {
    await expect.poll(() => rowText(page, -1), { timeout: 20000 }).toContain('系列文章');
    await expect.poll(() => listState(page), { timeout: 10000 }).toMatchObject({ mode: 'buffer' });
    await waitScreenIdle(page);
    const authors = await page.locator('#mainContainer [data-list-author]').evaluateAll((els) => els.map((el) => el.getAttribute('data-list-author')));
    expect(authors.length).toBeGreaterThan(0);
    expect(new Set(authors)).toEqual(new Set(['e2ebob']));
  };
  await waitScreenIdle(page);
  await seeCard(page, header, 9, 'user-card-actions', POSTS);
  await onlyBob();
  await shot(page, 'user-card-posts');
  // 在搜尋結果上再按一次：先退到完整列表再搜，條件不會疊上去 ⇒ 一次 ← 就回到完整列表。
  await seeCard(page, page.locator('#mainContainer [type="bbsrow"][data-list-author="e2ebob"]').first(), 19, 'user-card-results', POSTS);
  await onlyBob();
  await pressAndSettle(page, 'ArrowLeft');
  await expect.poll(() => rowText(page, -1), { timeout: 10000 }).toContain('文章列表');
  await expect.poll(() => listState(page), { timeout: 10000 }).toMatchObject({ mode: 'buffer' });
  expect(await state(page)).toBe(2);
  // 文章列表上的作者：列表好讀、原生列表。
  expect(await seeListCard(page, 'user-card-list')).toMatchObject({ mode: 'buffer' });
  await applyPrefs(page, { enableEasyReadingList: false });
  await expect.poll(() => listState(page), { timeout: 10000 }).toMatchObject({ mode: 'native', state: 'idle' });
  await seeListCard(page, 'user-card-native');
  // 線上使用者名單（^U）：點一列＝看名片，不是邀請聊天；關掉還在名單上。
  await page.locator('#t').focus();
  await page.keyboard.press('Control+u');
  await expect.poll(() => rowText(page, -1), { timeout: 10000 }).toMatch(/^\s*休閒聊天/);
  await waitScreenIdle(page);
  await page.waitForFunction(() => !window.__app.dblclickTimer);
  await page.locator('#mainContainer [data-type="bbsline"]').nth(3).click({ position: { x: 300, y: 8 } });
  await expect(cardFields(page)).toContainText('登入次數', { timeout: 20000 });
  await shot(page, 'user-card-users');
  await page.getByRole('button', { name: /^(關閉|Close)$/ }).last().click();
  await expect(cardFields(page)).toHaveCount(0, { timeout: 20000 });
  expect(await rowText(page, -1)).toMatch(/^\s*休閒聊天/);
  await pressAndSettle(page, 'ArrowLeft');
  await expect.poll(() => rowText(page, -1), { timeout: 10000 }).toContain('文章');
  await applyPrefs(page, { enableEasyReadingList: true });
  await expect.poll(() => listState(page), { timeout: 10000 }).toMatchObject({ mode: 'buffer' });
  // PTT 的游標被背景補頁移過 ⇒ 重新接管時不一定停在「留言區」那一篇，走回去。
  await waitScreenIdle(page);
  await pressAndSettle(page, 'Home');
  await pressAndSettle(page, 'ArrowDown');
  await page.setViewportSize({ width: 412, height: 839 });
  await page.waitForFunction(() => window.__app.view.innerBounds.height === 839 && !window.__app.resizeTimeout);
  await applyPrefs(page, { mobileLayout: 'on' });
  await expect(page.locator('body')).toHaveClass(/mobile-layout/);
  // 手機看名片：列表卡片；推文的帳號那一行，從名片寫信給他，不寫了還停在同一則。
  await seeCardOnPhone(page, page.locator('.listCard[data-list-author="e2ebob"]').first(), 'user-card-phone-list');
  await page.getByRole('button', { name: POSTS }).click();
  await expect(cardFields(page)).toHaveCount(0);
  await onlyBob();
  // 手機的搜尋狀態列自己佔一排：結果少到捲不動時，第一篇也看得到。
  const strip = page.locator('.searchStatus--mobile');
  await expect
    .poll(async () => {
      const b = await strip.boundingBox();
      return (await page.locator('.listCard').first().boundingBox()).y - (b.y + b.height);
    }, { timeout: 10000 })
    .toBeGreaterThanOrEqual(0);
  await shot(page, 'user-card-phone-posts');
  await strip.locator('[data-search-status="leave"]').click();
  await expect.poll(() => rowText(page, -1), { timeout: 10000 }).toContain('文章列表');
  await expect(strip).toHaveCount(0);
  await expect.poll(() => listState(page), { timeout: 10000 }).toMatchObject({ mode: 'buffer' });
  await waitScreenIdle(page);
  await pressAndSettle(page, 'Home');
  await pressAndSettle(page, 'ArrowDown');
  await openMine(page, async () => {
    const head = page.locator('.commentCard[data-pusher="e2ebob"][data-pusher-floor="9"] .commentCardHead');
    await head.scrollIntoViewIfNeeded();
    const y = (await head.boundingBox()).y;
    await seeCardOnPhone(page, head, 'user-card-phone');
    await page.getByTestId('userCardActions').getByRole('button', { name: /^(寄信|Send mail)$/ }).click();
    await expect(page.locator('input[name="compose_to"]')).toHaveValue('e2ebob');
    await page.locator('[data-key="__composeClose"]').click();
    await expect(page.locator('.composePage')).toHaveCount(0);
    await expect.poll(async () => Math.abs((await head.boundingBox()).y - y), { timeout: 10000 }).toBeLessThan(12);
  });
  await tapMine(page, 'my-comments-mobile-edit');
  // 放棄之後再點同一則，還是開始改。
  await page.keyboard.press('Control+c');
  await tapMine(page, 'my-comments-mobile-again');
  await page.keyboard.press('Control+c');
});
