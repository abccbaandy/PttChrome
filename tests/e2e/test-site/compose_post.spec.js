// 連自己架的 PTT（docs/ptt-test-site.md）：在「寫文章」頁寫好一篇 → 發到看板 → 重新開那一篇，
// 看板上真的有、內文一字不差（js/compose_post.js、docs/compose-page.md「發到看板」）。
//
// unit（compose_post.test）的對面是照原始碼寫的假 PTT；這裡是真的 mbbsd：鍵序、等待時機、
// PTT 真的收下。兩種出發點：主功能表、看板列表裡（列表好讀接管中）。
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
const shot = async (page, name) => {
  await page.screenshot({ path: `test-results/test-site-shots/${name}.jpg`, type: 'jpeg', quality: 60 });
  console.log(`--- ${name} ---\n${await readScreen(page)}\n---`);
};

async function writeAndPost(page, { kind, title, body, tag }) {
  await page.evaluate(() => window.__app.composePage.open());
  const list = page.locator('[data-key="__composeNew"]');
  if (await list.count()) await list.click();
  await page.locator('input[name="compose_board"]').fill('Test');
  await page.locator('input[name="compose_kind"]').fill(kind);
  await page.locator('input[name="compose_title"]').fill(title);
  await page.locator('textarea[name="compose_body"]').fill(body);
  // 預覽跟真的送出去的是同一份字；切回來內文還在。
  await page.locator('[data-key="__composePreviewToggle"]').click();
  await expect(page.locator('.composePreviewTitle')).toContainText(`[${kind}] ${title}`);
  await expect(page.locator('.composePreviewLine')).toHaveText(body.split('\n'));
  await shot(page, `${tag}-preview`);
  await page.locator('[data-key="__composePreviewToggle"]').click();
  await expect(page.locator('textarea[name="compose_body"]')).toHaveValue(body);
  await page.locator('[data-key="__composePost"]').click();
  await shot(page, `${tag}-confirm`);
  await page.locator('[data-key="__composePostYes"]').click();
  await expect(page.locator('[data-post-phase="done"], [data-post-phase="failed"]')).toBeVisible({ timeout: 60000 });
  await shot(page, `${tag}-result`);
  await expect(page.locator('[data-post-phase="done"]')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.composePage')).toHaveCount(0);
}

async function reopenLatest(page) {
  for (let i = 0; i < 4 && (await pageState(page)) !== 2; i++) await pressAndSettle(page, 'ArrowLeft');
  await waitScreenIdle(page);
  await pressAndSettle(page, 'End');
  await pressAndSettle(page, 'Enter');
  await expect.poll(() => pageState(page)).toBe(3);
  await waitEasyReadingComplete(page, { timeout: 20000 });
  return readScreen(page);
}

// 首頁「我發過的文章」（docs/my-posts.md）：發文當下記一筆沒有代碼的，打開那篇之後補上、還是一筆。
const myPosts = (page) =>
  page.evaluate(() => window.__app.myPosts.list().map((e) => [e.board, e.title, e.aid ? '有代碼' : '沒有代碼']));

test('寫文章頁發得出去：從主功能表、從看板裡各發一篇，重開看得到完整內文', async ({ page }) => {
  test.setTimeout(180000);
  const logs = attachConsole(page);
  try {
    await autoLoginBoot(page);
    await writeAndPost(page, {
      kind: '心得',
      title: '寫文章頁第一篇',
      // 結尾那行夾的是不換行空白：PTT 收到的要是一般空白，不可以黏成「結尾END」。
      body: '第一行：從主功能表發的\n\n第三行：中間空一行\n結尾\u00a0END',
      tag: 'compose-menu',
    });
    expect(await myPosts(page)).toEqual([['Test', '[心得] 寫文章頁第一篇', '沒有代碼']]);
    let text = await reopenLatest(page);
    await shot(page, 'compose-menu-reopened');
    for (const s of ['[心得] 寫文章頁第一篇', '第一行：從主功能表發的', '第三行：中間空一行', '結尾 END'])
      expect(text).toContain(s);
    await expect.poll(() => myPosts(page)).toEqual([['Test', '[心得] 寫文章頁第一篇', '有代碼']]);

    // 看板裡、60 行，種類不在 PTT 的清單裡。
    await gotoBoard(page, 'Test');
    const lines = Array.from({ length: 60 }, (_, i) => `第 ${i + 1} 行：一次送進編輯器的內文`);
    await writeAndPost(page, { kind: '開箱', title: '第二篇', body: lines.join('\n'), tag: 'compose-list' });
    text = await reopenLatest(page);
    await shot(page, 'compose-list-reopened');
    expect(text).toContain('[開箱] 第二篇');
    const all = await page.evaluate(() => {
      const b = window.__app.buf;
      return b.pageLines.map((_, r) => b.getRowText(r, 0, b.cols, b.pageLines).trimEnd());
    });
    for (const l of lines) expect(all).toContain(l);

    // 接著回剛剛那一篇（還開在畫面上）：引言先帶進來、刪到剩一行，走 PTT 自己的回文。
    await page.evaluate(() => window.__app.composePage.open());
    await page.locator('[data-key="__composeReply"]').click();
    const text0 = page.locator('textarea[name="compose_body"]');
    const quoted = (await text0.inputValue()).trim().split('\n');
    expect(quoted[0]).toMatch(/^※ 引述《e2ealice .*》之銘言：$/);
    expect(quoted.slice(1)).toEqual(lines.map((l) => `: ${l}`));
    await expect(page.locator('input[name="compose_title"]')).toHaveValue('Re: [開箱] 第二篇');
    await text0.fill([...quoted.slice(0, 2), '', '這是回文的內容'].join('\n'));
    await shot(page, 'compose-reply-page');
    await page.locator('[data-key="__composePost"]').click();
    await page.locator('[data-key="__composePostYes"]').click();
    await expect(page.locator('[data-post-phase="done"], [data-post-phase="failed"]')).toBeVisible({ timeout: 60000 });
    await shot(page, 'compose-reply-result');
    await expect(page.locator('[data-post-phase="done"]')).toBeVisible();
    await page.keyboard.press('Escape');
    text = await reopenLatest(page);
    await shot(page, 'compose-reply-reopened');
    for (const s of ['Re: [開箱] 第二篇', quoted[0], ': 第 1 行：一次送進編輯器的內文', '這是回文的內容']) expect(text).toContain(s);
    expect(text).not.toContain(': 第 2 行');

    // 從這一篇寄一封新的信：寄完回到同一篇。信箱還是空的（^Z m 進不去）⇒ 走「私人信件區」的「站內寄信」。
    await page.evaluate(() => window.__app.composePage.openNewMail('e2ealice'));
    await page.locator('input[name="compose_title"]').fill('從文章寄的信');
    await page.locator('textarea[name="compose_body"]').fill('寄完要回到文章');
    await page.locator('[data-key="__composePost"]').click();
    await page.locator('[data-key="__composePostYes"]').click();
    await expect(page.locator('[data-post-phase="done"], [data-post-phase="failed"]')).toBeVisible({ timeout: 60000 });
    await shot(page, 'compose-mail-result');
    await expect(page.locator('[data-post-phase="done"]')).toContainText('已經寄給 e2ealice');
    await page.keyboard.press('Escape');
    await expect.poll(() => page.evaluate(() => !window.__app.aidNavigation.active), { timeout: 20000 }).toBe(true);
    await expect.poll(() => pageState(page), { timeout: 20000 }).toBe(3);
    await waitEasyReadingComplete(page, { timeout: 20000 });
    await shot(page, 'compose-mail-back');
    text = await readScreen(page);
    for (const s of ['Re: [開箱] 第二篇', '這是回文的內容']) expect(text).toContain(s);
  } catch (e) {
    await shot(page, 'compose-failed').catch(() => {});
    console.log(logs.slice(-40).join('\n'));
    throw e;
  }
});
