// 帳號改存新系統之後，登入時多出來的兩種畫面（mbbsd/register.c#check_register）：
//   閒置帳號（很久沒上站）要收信箱驗證碼；沒有聯絡信箱的要先設定。
// 自動登入送完密碼看到它們就收手，後面的「按任意鍵」是原因說明，要留給使用者看。
// 一般帳號照常登入到主功能表：這個資料夾其他每一支 spec 都從那裡開始。
const { test, expect } = require('@playwright/test');
const { installAutoLoginPrefs, waitBbsConnected, readScreen, attachConsole } = require('../helpers/ptt');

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
  await expect.poll(() => readScreen(page), { timeout: 60000 }).toContain('驗證聯絡信箱');
  await expect.poll(() => done(page)).toBe(true);
  await expect.poll(() => readScreen(page), { timeout: 10000 }).toContain('E-Mail Address');
  await page.keyboard.type('nobody@example.com');
  await expect.poll(() => readScreen(page), { timeout: 10000 }).toContain('nobody@example.com');
  await shot(page, 'login-nomail');
});
