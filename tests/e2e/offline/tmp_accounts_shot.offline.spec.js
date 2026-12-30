const { test, expect } = require('@playwright/test');
const { installReplay, waitConnected, feedRaw } = require('../helpers/replay');
const label = (page, key) => page.evaluate((k) => window.__i18n(k), key);
for (const [name, vp] of [['desk', { width: 1100, height: 900 }], ['narrow', { width: 412, height: 900 }]])
  test(`shot ${name}`, async ({ page }) => {
    await page.setViewportSize(vp);
    await page.addInitScript(() => {
      window.__pm = 'pttchrome:v2:[["demoOne","x"],["demoTwo","y"]]';
      const c = { get: async () => ({ id: 'demoOne', password: window.__pm }), store: async (o) => void (window.__pm = o.password) };
      Object.defineProperty(navigator, 'credentials', { value: c, configurable: true });
    });
    await installReplay(page);
    await page.goto('/');
    await waitConnected(page);
    await feedRaw(page, '\x1b[2J\x1b[H  LINE  ');
    await page.evaluate(async () => { await window.__app.autoLogin.loadAccounts(); });
    await page.locator('#BBSWindow').click({ button: 'right', position: { x: 40, y: 20 } });
    await page.locator('.DropdownMenu').first().getByText(await label(page, 'cmenu_settings'), { exact: true }).click();
    await expect(page.locator('.PrefModal')).toBeVisible();
    const t = await label(page, 'options_autoLoginTab');
    await page.locator('.PrefModal').getByText(t, { exact: true }).first().click();
    await expect(page.locator('[data-login-account]')).toHaveCount(2);
    await page.locator('[data-login-account="demoOne"] [data-login-account-remove]').click();
    await page.locator('[data-login-accounts]').scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
    const b = await page.screenshot({ type: 'jpeg', quality: 60 });
    console.log(`SHOT acc-${name}.jpg ${b.toString('base64')}`);
    await page.locator('[data-login-accounts-add]').scrollIntoViewIfNeeded();
    const b2 = await page.screenshot({ type: 'jpeg', quality: 60 });
    console.log(`SHOT acc-${name}-2.jpg ${b2.toString('base64')}`);
  });
