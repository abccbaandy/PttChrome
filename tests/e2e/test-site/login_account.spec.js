// 帳號改存新系統之後，登入時可能多出來的畫面（mbbsd/register.c#check_register、mbbsd.c#user_login）：
//   閒置帳號（很久沒上站）要收信箱驗證碼；沒有聯絡信箱、站方要求重設信箱的要先設定；還沒認證、停權的有一頁說明。
// 自動登入送完密碼看到它們就收手，後面的「按任意鍵」是原因說明，要留給使用者看。
// 一般帳號照常登入到主功能表：這個資料夾其他每一支 spec 都從那裡開始。
const { test, expect } = require('@playwright/test');
const { installAutoLoginPrefs, applyPrefs, waitBbsConnected, readScreen, attachConsole } = require('../helpers/ptt');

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
  await page.setViewportSize({ width: 412, height: 839 });
  await applyPrefs(page, { mobileLayout: 'on' });
  for (const key of ['__more', '__logout', '__logoutOnly']) await page.locator(`[data-key="${key}"]`).tap();
  const back = page.locator('[data-login-as] button', { hasText: 'e2ealice' });
  await expect(back).toBeVisible({ timeout: 20000 });
  // 只剩「已登出」：「登出中…」收掉了，PTT 最後那一頁的「繼續」也不留著（斷線了按了沒用）。
  await expect(page.locator('.ListHint')).toHaveCSS('opacity', '0');
  await expect(page.locator('#mobilePromptChoices')).toHaveCount(0);
  await shot(page, 'switch-account-logged-out');
  await back.tap();
  await atHome('e2ealice');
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
};
test.describe('手指點', () => {
  test.use({ hasTouch: true });
  test('存了兩個帳號：首頁點一下就登出、換另一個登入；登出後的提示也能換回來（手機）', twoAccounts);
});
