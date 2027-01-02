// 帳號改存新系統之後，登入時可能多出來的畫面（mbbsd/register.c#check_register、mbbsd.c#user_login）：
//   閒置帳號（很久沒上站）要收信箱驗證碼；沒有聯絡信箱、站方要求重設信箱的要先設定；還沒認證、停權的有一頁說明。
// 自動登入送完密碼看到它們就收手，後面的「按任意鍵」是原因說明，要留給使用者看。
// 一般帳號照常登入到主功能表：這個資料夾其他每一支 spec 都從那裡開始。
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { test, expect } = require('@playwright/test');
const {
  installAutoLoginPrefs, applyPrefs, waitBbsConnected, readScreen, attachConsole, pressAndSettle, waitScreenIdle, waitEasyReadingComplete,
} = require('../helpers/ptt');
const { waitRectStable } = require('../helpers/layout');

const SITE = process.env.PTT_TEST_HOME || '/tmp/ptt-test-site';
const shot = (page, name) =>
  page.screenshot({ path: `test-results/test-site-shots/${name}.jpg`, type: 'jpeg', quality: 60 });

async function autoLoginAs(page, user) {
  await installAutoLoginPrefs(page, { autoLoginUser: user, autoLoginSkipWelcome: true });
  await page.goto('/');
  await waitBbsConnected(page);
}
const WHY = /請聯絡站長解除閒置|請稍後再試/;
const done = (page) => page.evaluate(() => window.__app.autoLogin._done);

// 這幾秒內畫面都沒被按掉（自動登入每 POLL_MS 看一次、兩次送鍵至少隔 ACTION_COOLDOWN_MS）。
async function staysFor(page, text, ms) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    expect(await readScreen(page)).toMatch(text);
    await page.evaluate(() => new Promise((r) => setTimeout(r, 250)));
  }
}

test('閒置帳號：停在說明畫面，寄不出驗證碼的原因也看得到', async ({ page }) => {
  attachConsole(page);
  await autoLoginAs(page, 'e2eidle');
  await expect.poll(() => readScreen(page), { timeout: 60000 }).toContain('要寄送驗證碼嗎');
  expect(await readScreen(page)).toContain('閒置帳號');
  await expect.poll(() => done(page)).toBe(true);
  await shot(page, 'login-idle');
  // 種子帳號的信箱收不到信（example.com），PTT 說完原因就等按鍵，按下去直接斷線。
  await page.keyboard.press('y');
  await page.keyboard.press('Enter');
  await expect.poll(() => readScreen(page), { timeout: 20000 }).toMatch(WHY);
  await staysFor(page, WHY, 4000);
  await shot(page, 'login-idle-why');
});

test('沒有聯絡信箱：停在填信箱的畫面，可以自己填', async ({ page }) => {
  attachConsole(page);
  await autoLoginAs(page, 'e2enomail');
  // PTT 先說明原因（etc/ensurevalidcontactemail）再問信箱。
  await expect.poll(() => readScreen(page), { timeout: 60000 }).toContain('您的聯絡信箱不是有效的信箱');
  await expect.poll(() => done(page)).toBe(true);
  await staysFor(page, /您的聯絡信箱不是有效的信箱/, 3000);
  await page.keyboard.press('Space');
  await expect.poll(() => readScreen(page), { timeout: 10000 }).toContain('驗證聯絡信箱');
  await expect.poll(() => readScreen(page), { timeout: 10000 }).toContain('E-Mail Address');
  await page.keyboard.type('nobody@example.com');
  await expect.poll(() => readScreen(page), { timeout: 10000 }).toContain('nobody@example.com');
  await shot(page, 'login-nomail');
});

test('站方要求重設聯絡信箱：說明留著，按任意鍵才到填信箱的畫面', async ({ page }) => {
  attachConsole(page);
  await autoLoginAs(page, 'e2eforced');
  await expect.poll(() => readScreen(page), { timeout: 60000 }).toContain('請重新設定您的聯絡信箱');
  await expect.poll(() => done(page)).toBe(true);
  await staysFor(page, /請重新設定您的聯絡信箱/, 3000);
  await shot(page, 'login-forced');
  await page.keyboard.press('Space');
  await expect.poll(() => readScreen(page), { timeout: 10000 }).toMatch(/驗證聯絡信箱[\s\S]*原先設定：e2eforced@/);
  await shot(page, 'login-forced-2');
});

// 兩種都進得去，只是先看一頁說明。
for (const [user, why, name] of [
  ['e2enew', '帳號尚未認證', '還沒通過認證'],
  ['e2ebanned', '停權通知', '停權中'],
]) {
  test(`${name}：說明留著，按任意鍵照樣進到主功能表`, async ({ page }) => {
    attachConsole(page);
    await autoLoginAs(page, user);
    await expect.poll(() => readScreen(page), { timeout: 60000 }).toContain(why);
    await expect.poll(() => done(page)).toBe(true);
    await staysFor(page, new RegExp(why), 3000);
    await shot(page, `login-${user}`);
    await page.keyboard.press('Space');
    await expect.poll(() => readScreen(page), { timeout: 20000 }).toContain('主功能表');
  });
}

// 自動登入存了兩組帳號（密碼管理員用替身，內容同 src/js/credential_pack.js 的 v2）：首頁直接換、登出後也能換。
// 第一次換是電腦版面，之後改成手機版面用手指點（要 hasTouch；有觸控時 App 自己會進手機版面 ⇒ 先關著）。
const twoAccounts = async ({ page }) => {
  attachConsole(page);
  await page.addInitScript((pass) => {
    const cred = { id: 'e2ealice', password: 'pttchrome:v2:' + JSON.stringify([['e2ealice', pass], ['e2ebob', pass], ['e2ewrong', 'no-such-pass']]) };
    navigator.credentials.get = async () => cred;
    navigator.credentials.store = async () => {};
  }, process.env.PTT_PASS);
  await installAutoLoginPrefs(page, { autoLoginUser: '', autoLoginPassword: '', autoLoginSkipWelcome: true, enableHomeDashboard: true, mobileLayout: 'off' });
  await page.goto('/');
  // 首頁出來、自動抓完我的最愛（這裡的帳號一個都沒加，也要抓得完；抓的時候線路有人用，換帳號會請使用者等一下）。
  const atHome = (user) =>
    expect
      .poll(
        () =>
          page.evaluate(() => {
            const { homeDashboard: h, view } = window.__app;
            const s = h.state;
            return s.visible && !s.fetching && s.fetchedAt && !s.failedAt
              ? view._selfId
              : JSON.stringify({ visible: s.visible, fetching: s.fetching, fetchedAt: s.fetchedAt, failedAt: s.failedAt });
          }),
        { timeout: 60000 }
      )
      .toBe(user);
  await atHome('e2ealice');
  await page.locator('[data-home-switch]').click();
  await shot(page, 'switch-account-home');
  await page.locator('[data-home-account="e2ebob"]').click();
  await atHome('e2ebob');
  // 換好了：「正在改用 e2ebob 登入…」不留在首頁上（本來要 5 秒才自己收掉）。
  await expect
    .poll(() => page.locator('.ListHint').evaluate((el) => getComputedStyle(el).opacity === '0' || !el.textContent.includes('正在改用')), { timeout: 1500 })
    .toBe(true);
  // 首頁的我的最愛：先用 PTT 自己的「a」加三個板，更新後照順序列出來，點了進得去；看完最新一篇回來，那個板不再標新文章。
  const cards = page.locator('[data-home-board]');
  const names = () => cards.evaluateAll((els) => els.map((el) => el.dataset.homeBoard + (el.dataset.unread === undefined ? '' : ' 新')));
  const inBoard = (name) =>
    expect
      .poll(() => page.evaluate(() => { const b = window.__app.buf; return `${b.pageState} ${b.getRowText(0, 0, b.cols)}`; }), { timeout: 20000 })
      .toMatch(new RegExp(`^2 .*《${name}》`));
  await expect(cards).toHaveCount(0);
  // 有一篇登入之後才發的（同一支 upstream 工具；內文借用 start.sh 寫好的一份），才有「有新文章」可以看。
  execFileSync(path.join(SITE, 'bin/post'), ['Test', '[test] home', 'e2ebob', 'next.6'], { cwd: SITE, timeout: 30000 });
  await page.locator('[data-home-native]').click();
  await pressAndSettle(page, 'f');
  await pressAndSettle(page, 'ArrowRight');
  // 不等提問出來、一口氣打完：Test 的 s 到的時候畫面還是看板列表，不可以被當成「找看板」（列表裡已經有一個板才會遇到）。
  for (const name of ['Rated', 'Test', 'NextRead']) {
    // 加在游標那一列後面還是前面由 PTT 決定，下面只比有哪些。
    await page.keyboard.type('a' + name);
    await expect.poll(() => readScreen(page), { timeout: 10000 }).toMatch(new RegExp(`欲加入的看板名稱.*${name}`));
    await expect(page.locator('input[name="searchKeyword"]')).toHaveCount(0);
    await pressAndSettle(page, 'Enter');
    await expect.poll(() => readScreen(page), { timeout: 10000 }).toMatch(new RegExp(`\\d+\\s+ˇ?\\s*${name}\\s`));
    await page.waitForFunction(() => window.__app.boardListSession.state === 'active', null, { timeout: 10000 });
  }
  // 目錄、分隔線也排得動（首頁不列）。
  await pressAndSettle(page, 'g');
  await expect.poll(() => readScreen(page), { timeout: 10000 }).toContain('MyFavFolder');
  await pressAndSettle(page, 'L');
  await expect.poll(() => readScreen(page), { timeout: 10000 }).toMatch(/\d+\s+-{12}/);
  const favOrder = (await readScreen(page)).split('\n').map((t) => (/^[>●\s]*\d+\s+ˇ?\s*(?!MyFavFolder)([A-Za-z]\S+)\s/.exec(t) || [])[1]).filter(Boolean);
  await pressAndSettle(page, 'ArrowLeft');
  await atHome('e2ebob');
  await page.locator('[data-home-refresh]').click();
  await expect.poll(async () => (await names()).map((n) => n.split(' ')[0]), { timeout: 20000 }).toEqual(favOrder);
  await atHome('e2ebob');
  console.log('### 首頁的最愛：' + (await names()).join('、'));
  await shot(page, 'home-favorites');
  // 整理：用拖的把第一項放到最後，存回 PTT；首頁的順序跟著變。
  const favItems = page.locator('[data-fav-item]');
  // 「⋯」→ 選一項。
  const favAct = async (row, action) => {
    await page.locator(`${row} > [data-fav-actions]`).tap();
    await page.locator(`[data-fav-action="${action}"]`).tap();
  };
  const listed = () => favItems.evaluateAll((els) => els.map((el) => (el.dataset.kind === 'line' ? '--' : el.dataset.favItem)));
  const saved = async () => {
    await page.locator('[data-key="__favOrderSave"]').click();
    await expect(page.locator('[data-key="__favOrder"]')).toHaveCount(0, { timeout: 30000 });
    await atHome('e2ebob');
  };
  await page.locator('[data-home-fav-order]').click();
  await expect(favItems).toHaveCount(5, { timeout: 20000 });
  const before = await listed();
  expect(before.filter((n) => favOrder.includes(n))).toEqual(favOrder);
  expect(before).toEqual(expect.arrayContaining(['--', '新的目錄']));
  await page.locator('[data-fav-item="Test"] [data-fav-into]').click();
  await page.locator('[data-fav-folder="新的目錄"]').click();
  await expect(page.locator('[data-fav-item="Test"]')).toHaveAttribute('data-into', '新的目錄');
  await shot(page, 'fav-order');
  await page.locator('[data-fav-item="Test"] > [data-fav-undo]').click();
  const grip = (r) => [r.left + r.width / 2, r.top + r.height / 2];
  const first = grip(await waitRectStable(page, 'li:first-child > [data-fav-handle]'));
  const last = grip(await waitRectStable(page, 'li:last-child > [data-fav-handle]'));
  await page.mouse.move(...first);
  await page.mouse.down();
  await page.mouse.move(first[0], first[1] + 130, { steps: 5 });
  await shot(page, 'fav-order-dragging');
  expect(await listed()).toEqual(before);
  await page.mouse.move(last[0], last[1] + 10, { steps: 5 });
  await page.mouse.up();
  const dragged = [...before.slice(1), before[0]];
  await expect.poll(listed).toEqual(dragged);
  await saved();
  expect((await names()).map((n) => n.split(' ')[0])).toEqual(dragged.filter((n) => favOrder.includes(n)));
  await expect(page.locator('[data-home-board="Test"]')).toHaveAttribute('data-unread', '');
  await page.locator('[data-home-board="Test"]').click();
  await inBoard('Test');
  await waitScreenIdle(page);
  await pressAndSettle(page, 'End');
  await pressAndSettle(page, 'Enter');
  await waitEasyReadingComplete(page, { timeout: 20000 });
  for (let i = 0; i < 4 && !(await page.evaluate(() => window.__app.homeDashboard.state.visible)); i++) await pressAndSettle(page, 'ArrowLeft');
  await atHome('e2ebob');
  await expect(page.locator('[data-home-board="Test"]')).not.toHaveAttribute('data-unread', '');
  await expect(page.locator('[data-home-recent="Test"]')).toBeVisible();
  await page.setViewportSize({ width: 412, height: 839 });
  // 列數改完、PTT 照新的列數重畫好才往下（中途改列數，PTT 要等下一個鍵才重畫）。
  await page.waitForFunction(() => window.__app.view.innerBounds.height === 839 && !window.__app.resizeTimeout);
  await applyPrefs(page, { mobileLayout: 'on' });
  await waitScreenIdle(page);
  // 手機：同一份最愛，點了一樣進得去、退回來。
  await expect(cards).toHaveCount(3);
  await shot(page, 'home-favorites-mobile');
  // 手機：讀到的就是剛才存的；最後一項按「移到最上面」，再在把手上按 End 把一項移到最後；刪一個板、改目錄名、加目錄
  // 與分隔線、把一個板搬進剛加的目錄，存第二次。
  await page.locator('[data-home-fav-order]').tap();
  await expect.poll(listed, { timeout: 20000 }).toEqual(dragged);
  await favAct('li:last-child', 'top');
  await page.locator('li:nth-child(3) > [data-fav-handle]').press('End');
  const moved = [dragged[4], dragged[0], dragged[2], dragged[3], dragged[1]];
  await expect.poll(listed).toEqual(moved);
  await page.locator('[data-fav-item="NextRead"] > [data-fav-actions]').tap();
  await shot(page, 'fav-order-actions');
  await page.locator('[data-fav-action="remove"]').tap();
  const folderName = async (name) => {
    await page.keyboard.type(name);
    await page.keyboard.press('Enter');
    await expect(page.locator('[data-fav-phase="naming"]')).toHaveCount(0);
  };
  await favAct('[data-fav-item="新的目錄"]', 'rename');
  await folderName('常看的 board');
  await page.locator('[data-key="__favOrderAddFolder"]').tap();
  await folderName('工作');
  await page.locator('[data-key="__favOrderAddLine"]').tap();
  await expect(favItems).toHaveCount(7);
  await page.locator('[data-fav-item="Test"] [data-fav-into]').tap();
  await shot(page, 'fav-order-into');
  await page.locator('[data-fav-folder="工作"]').tap();
  await expect(page.locator('[data-fav-item="Test"]')).toHaveAttribute('data-into', '工作');
  await shot(page, 'fav-order-mobile');
  await page.locator('[data-key="__favOrderSave"]').tap();
  await expect(page.locator('[data-fav-phase="confirm"]')).toContainText('NextRead');
  await shot(page, 'fav-order-confirm');
  await page.locator('[data-key="__favOrderConfirmYes"]').tap();
  await expect(page.locator('[data-key="__favOrder"]')).toHaveCount(0, { timeout: 30000 });
  await atHome('e2ebob');
  await expect(cards).toHaveCount(1);
  const finalOrder = [...moved.filter((n) => n !== 'NextRead' && n !== 'Test').map((n) => (n === '新的目錄' ? '常看的 board' : n)), '工作', '--'];
  await page.locator('[data-home-board="Rated"]').tap();
  await inBoard('Rated');
  await waitScreenIdle(page);
  await pressAndSettle(page, 'ArrowLeft');
  await atHome('e2ebob');
  for (const key of ['__more', '__logout', '__logoutOnly']) await page.locator(`[data-key="${key}"]`).tap();
  const back = page.locator('[data-login-as] button', { hasText: 'e2ealice' });
  await expect(back).toBeVisible({ timeout: 20000 });
  // 只剩「已登出」：「登出中…」收掉了，PTT 最後那一頁的「繼續」也不留著（斷線了按了沒用）。
  await expect(page.locator('.ListHint')).toHaveCSS('opacity', '0');
  await expect(page.locator('#mobilePromptChoices')).toHaveCount(0);
  await shot(page, 'switch-account-logged-out');
  await back.tap();
  await atHome('e2ealice');
  // 最近看板、最近讀過只列自己的。
  await expect(page.locator('[data-home-recent]')).toHaveCount(0);
  await expect(page.locator('[data-home-articles="recent"]')).toHaveCount(0);
  // 換到登不進去的：停在 PTT 說的原因，下次連線用回原本那一個。
  await page.locator('[data-home-switch]').tap();
  await page.locator('[data-home-account="e2ewrong"]').tap();
  const rejected = page.locator('[data-account-rejected]');
  await expect(rejected).toContainText('e2ewrong 登不進去', { timeout: 30000 });
  await expect(page.locator('.ListHint')).toHaveCSS('opacity', '0');
  expect(await readScreen(page)).toContain('密碼不對');
  expect(await page.evaluate(() => window.__app.autoLogin.accounts().active)).toBe('e2ealice');
  await expect(page.locator('#mobileAppBar')).not.toContainText('主功能表');
  await shot(page, 'switch-account-rejected');
  await rejected.getByRole('button', { name: '用 e2ealice 重新連線' }).tap();
  await expect(rejected).toHaveCount(0);
  await atHome('e2ealice');
  // 離線時 PTT 才寫檔 ⇒ 重新登入再讀一次，還是剛才存的。
  await page.locator('[data-home-switch]').tap();
  await page.locator('[data-home-account="e2ebob"]').tap();
  await atHome('e2ebob');
  await expect(page.locator('[data-home-recent="Test"]')).toBeVisible();
  await page.locator('[data-home-fav-order]').tap();
  await expect.poll(listed, { timeout: 20000 }).toEqual(finalOrder);
  // 搬進去的在目錄裡：點開看得到；再把它搬到上一層，回去時先存，最上層就有它，接在最後。
  const title = page.locator('.composePageTitle');
  const topTitle = await title.textContent();
  await page.locator('[data-fav-item="工作"] [data-fav-open]').tap();
  await expect(title).toHaveText('工作', { timeout: 20000 });
  expect(await listed()).toEqual(['Test']);
  await page.locator('[data-fav-item="Test"] [data-fav-into]').tap();
  await page.locator('[data-fav-up]').tap();
  await expect(page.locator('[data-fav-item="Test"]')).toHaveAttribute('data-up', '');
  await page.locator('[data-key="__composeBack"]').tap();
  await shot(page, 'fav-order-leave-folder');
  await page.locator('[data-key="__favOrderSaveFirst"]').tap();
  await expect(title).toHaveText(topTitle, { timeout: 30000 });
  expect(await listed()).toEqual([...finalOrder, 'Test']);
  await page.locator('[data-key="__composeClose"]').tap();
  await atHome('e2ebob');
  await expect(page.locator('[data-home-board="Test"]')).toBeVisible();
};
test.describe('手指點', () => {
  test.use({ hasTouch: true });
  test('存了兩個帳號：首頁點一下就登出、換另一個登入；登出後的提示也能換回來（手機）', twoAccounts);
});
