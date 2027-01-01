// 臨時：手機大小走一遍，截圖看。不合併。
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { test, expect } = require('@playwright/test');
const { installAutoLoginPrefs, applyPrefs, waitBbsConnected, readScreen, attachConsole, pressAndSettle, waitScreenIdle } = require('../helpers/ptt');
const { touchDrag } = require('../helpers/real_input');

const SITE = process.env.PTT_TEST_HOME || '/tmp/ptt-test-site';
test.use({ hasTouch: true, isMobile: true, deviceScaleFactor: 2, viewport: { width: 360, height: 740 }, locale: 'zh-TW' });
const BOARDS = ['Test', 'Gossiping', 'C_Chat', 'MobileComm', 'HardwareSale', 'Movie', 'TaiwanDrama', 'WomenTalk', 'Stock', 'Baseball', 'Tech_Job', 'Japan_Travel', 'Rated', 'NextRead'];
const LONG = '平常上班通勤的時候會看的那幾個看板放這裡面喔';

test('走一遍', async ({ page }) => {
  test.setTimeout(900000);
  attachConsole(page);
  page.setDefaultTimeout(8000);
  let n = 0;
  const shot = async (name, opts = {}) => {
    await page.evaluate(() => new Promise((r) => setTimeout(r, 350)));
    await page.screenshot({ path: `test-results/test-site-shots/w${String(++n).padStart(2, '0')}-${name}.jpg`, type: 'jpeg', quality: 55, scale: 'css', ...opts });
  };
  // 一段壞掉不擋後面的：印出來、截圖、繼續。
  const step = async (name, fn) => {
    try { await fn(); console.log('STEP ok ' + name); } catch (e) {
      console.log('STEP BAD ' + name + ': ' + String(e.message).slice(0, 900));
      await shot('BAD-' + name).catch(() => {});
      await page.keyboard.press('Escape').catch(() => {});
      if (name === '加看板') throw e;
    }
  };
  // 看得到的按鈕：名字、大小；小於 44 的、超出畫面的印出來。
  const sizes = async (name) => {
    const bad = await page.evaluate(() => {
      const root = document.querySelector('.composePage') || document.querySelector('.homeDashboard') || document.body;
      const out = [];
      for (const el of root.querySelectorAll('button, a, input, textarea')) {
        const r = el.getBoundingClientRect();
        if (!r.width || r.bottom < 0 || r.top > innerHeight) continue;
        if (r.height < 43.5 || r.width < 43.5 || r.left < -1 || r.right > innerWidth + 1)
          out.push(`${(el.getAttribute('aria-label') || el.textContent || el.name || '').slice(0, 16)} ${Math.round(r.width)}x${Math.round(r.height)}@${Math.round(r.left)},${Math.round(r.top)}`);
      }
      return { over: document.documentElement.scrollWidth - innerWidth, inner: root.scrollWidth - root.clientWidth, out: [...new Set(out)].slice(0, 30) };
    });
    console.log(`SIZES ${name} ${JSON.stringify(bad)}`);
  };
  const key = (k) => page.locator(`[data-key="__${k}"]`);
  const row = (name) => page.locator(`[data-fav-item="${name}"]`);
  const act = async (name, id, pic) => {
    await row(name).locator('[data-fav-actions]').tap();
    if (pic) await shot(pic);
    await page.locator(`[data-fav-action="${id}"]`).tap();
  };
  const atHome = (user) => expect.poll(() => page.evaluate(() => {
    const { homeDashboard: h, view } = window.__app; const s = h.state;
    return s.visible && !s.fetching && s.fetchedAt && !s.failedAt ? view._selfId : '-';
  }), { timeout: 60000 }).toBe(user);
  const keyboard = (on) => page.evaluate((on) => {
    document.documentElement.style.setProperty('--vv-kb-inset', on ? '300px' : '0px');
    document.getElementById('fakeKb')?.remove();
    if (!on) return;
    const d = document.createElement('div'); d.id = 'fakeKb'; d.textContent = '（假鍵盤）';
    d.style.cssText = 'position:fixed;left:0;right:0;bottom:0;height:300px;background:#555;z-index:99999;pointer-events:none';
    document.body.append(d);
  }, on);
  const phase = (p) => page.locator(`[data-fav-phase="${p}"]`);
  const closed = () => expect(key('favOrder')).toHaveCount(0, { timeout: 60000 });

  await page.addInitScript((pass) => {
    const cred = { id: 'e2ealice', password: 'pttchrome:v2:' + JSON.stringify([['e2ealice', pass], ['e2ebob', pass]]) };
    navigator.credentials.get = async () => cred;
    navigator.credentials.store = async () => {};
  }, process.env.PTT_PASS);
  await installAutoLoginPrefs(page, {
    autoLoginUser: '', autoLoginPassword: '', enableHomeDashboard: true, mobileLayout: 'on',
    enableCommentBar: true, enableNextArticleCard: true, enableAi: true, enableCommentDigest: true,
  });
  await page.goto('/');
  await waitBbsConnected(page);
  await atHome('e2ealice');
  await shot('home-first');
  await sizes('home-first');

  await step('加看板', async () => {
    await page.evaluate(() => window.__app.homeDashboard.dismiss());
    await pressAndSettle(page, 'f');
    await pressAndSettle(page, 'ArrowRight');
    for (const b of BOARDS) {
      await pressAndSettle(page, 'a');
      await page.keyboard.type(b, { delay: 80 });
      if (await page.locator('[data-search-modal]').count()) { console.log('SEARCH-MODAL 打字時跳出來：' + b); await shot('BAD-modal'); throw new Error('modal'); }
      await pressAndSettle(page, 'Enter');
    }
    console.log(await readScreen(page));
    await shot('fav-list-native');
    await pressAndSettle(page, 'ArrowLeft');
    await atHome('e2ealice');
    await page.locator('[data-home-refresh]').tap();
    await shot('home-updating');
    await expect(page.locator('[data-home-board]')).toHaveCount(BOARDS.length, { timeout: 30000 });
    await atHome('e2ealice');
    await shot('home-full');
  });

  await step('整理-打開', async () => {
    await page.locator('[data-home-fav-order]').tap();
    await shot('fav-opening');
    await expect(page.locator('[data-fav-item]')).toHaveCount(BOARDS.length, { timeout: 30000 });
    await shot('fav-top');
    await sizes('fav-top');
  });
  await step('加目錄', async () => {
    await key('favOrderAddFolder').tap();
    await keyboard(true);
    await shot('fav-naming-empty');
    await page.keyboard.type(LONG + '真的太長了哦');
    await shot('fav-naming-toolong');
    for (let i = 0; i < 6; i++) await page.keyboard.press('Backspace');
    await shot('fav-naming-ok');
    await page.keyboard.press('Enter');
    await keyboard(false);
    await key('favOrderAddFolder').tap();
    await page.keyboard.type('工作');
    await key('favOrderNameOk').tap();
    await key('favOrderAddLine').tap();
    await shot('fav-added');
    await sizes('fav-added');
  });
  await step('新目錄點開', async () => {
    await row('工作').locator('[data-fav-open]').tap();
    await shot('fav-open-unsaved');
  });
  await step('搬進目錄', async () => {
    await row('Rated').locator('[data-fav-into]').tap();
    await shot('fav-picking');
    await page.locator(`[data-fav-folder="${LONG}"]`).tap();
    await row('NextRead').locator('[data-fav-into]').tap();
    await page.locator(`[data-fav-folder="${LONG}"]`).tap();
    await shot('fav-into');
  });
  await step('拖', async () => {
    const h = row(LONG).locator('[data-fav-handle]');
    const b = await h.boundingBox();
    const s = await page.context().newCDPSession(page);
    const x = b.x + b.width / 2, y = b.y + b.height / 2;
    await s.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (let i = 1; i <= 6; i++) await s.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - i * 30 }] });
    await shot('fav-dragging');
    await s.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await act('工作', 'top', 'fav-actions-folder');
    await shot('fav-dragged');
    await key('favOrderSave').tap();
    await shot('fav-saving');
    await closed();
    await shot('home-after-save');
    await atHome('e2ealice');
    await page.locator('.homeDashboard').evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await shot('home-after-save-bottom');
    await sizes('home');
  });
  await step('目錄裡', async () => {
    await page.locator('[data-home-fav-order]').tap();
    await expect(row(LONG)).toHaveCount(1, { timeout: 30000 });
    await shot('fav-again');
    await act(LONG, 'rename', 'fav-actions-long');
    await keyboard(true);
    await shot('fav-rename');
    await keyboard(false);
    await key('favOrderNameNo').tap();
    await row(LONG).locator('[data-fav-open]').tap();
    await shot('fav-opening-folder');
    await expect(row('NextRead')).toHaveCount(1, { timeout: 30000 });
    await shot('fav-inside');
    await act('NextRead', 'remove', 'fav-actions-board');
    await row('Rated').locator('[data-fav-into]').tap();
    await shot('fav-inside-pick');
    await page.locator('[data-fav-up]').tap();
    await shot('fav-inside-changed');
    await page.evaluate(() => history.back()).catch(() => {});
    await shot('fav-inside-system-back');
    if (!(await phase('leaving').count())) await key('composeBack').tap();
    await shot('fav-leave');
    await key('favOrderSaveFirst').tap();
    await shot('fav-leave-confirm');
    await key('favOrderConfirmYes').tap();
    await shot('fav-leave-saving');
    await expect(row('工作')).toHaveCount(1, { timeout: 60000 });
    await shot('fav-back-top');
  });
  await step('刪目錄', async () => {
    await act('工作', 'remove');
    await act('Stock', 'remove');
    await key('favOrderSave').tap();
    await shot('fav-confirm');
    await key('favOrderConfirmNo').tap();
    await key('composeClose').tap();
    await shot('fav-close-dirty');
    await key('favOrderDiscard').tap();
    await closed();
    await atHome('e2ealice');
  });

  await step('寫文章', async () => {
    await page.evaluate(() => window.__app.composePage.open());
    if (await key('composeNew').count()) await key('composeNew').tap();
    await page.locator('input[name="compose_board"]').fill('Test');
    await page.locator('input[name="compose_kind"]').fill('心得');
    await page.locator('input[name="compose_title"]').fill('手機寫的一篇比較長的文章');
    await page.locator('textarea[name="compose_body"]').fill(Array.from({ length: 60 }, (_, i) => `第 ${i + 1} 行：今天去了河邊散步，天氣很好。`).join('\n'));
    await shot('compose');
    await key('composePost').tap();
    await key('composePostYes').tap();
    await expect(page.locator('[data-post-phase="done"]')).toBeVisible({ timeout: 60000 });
    await shot('compose-done');
    await page.keyboard.press('Escape');
  });
  const openLast = async () => {
    await pressAndSettle(page, 'End');
    await pressAndSettle(page, 'Enter');
    await expect.poll(() => page.evaluate(() => window.__app.buf.pageState), { timeout: 15000 }).toBe(3);
    await waitScreenIdle(page);
  };
  const toHome = async () => {
    for (let i = 0; i < 5 && !(await page.evaluate(() => window.__app.homeDashboard.state.visible)); i++) await pressAndSettle(page, 'ArrowLeft');
  };
  const openMore = async (k) => {
    await key('more').tap();
    await expect(key(k)).toBeInViewport({ ratio: 1 });
  };
  const body = page.locator('textarea[name="postEdit_body"]');
  await step('進板', async () => {
    await toHome();
    await atHome('e2ealice');
    await page.locator('[data-home-board="Test"]').tap();
    await expect.poll(() => page.evaluate(() => window.__app.buf.pageState), { timeout: 15000 }).toBe(2);
    await waitScreenIdle(page);
    await shot('list');
    await openLast();
    await shot('article');
  });
  await step('改文章', async () => {
    await openMore('editPost');
    await shot('more');
    await key('editPost').tap();
    await shot('edit-opening');
    await expect(body.first()).toBeVisible({ timeout: 30000 });
    await shot('edit');
    await sizes('edit');
    await body.first().tap();
    await keyboard(true);
    await shot('edit-keyboard');
    await keyboard(false);
    const v = (await body.first().inputValue()).split('\n');
    v[1] = '第 2 行：改成去了海邊散步，順便在旁邊的小店吃了東西，晚上才慢慢走回家，很累。';
    v.splice(5, 2);
    v.push('最後再補一行');
    await body.first().fill(v.join('\n'));
    await page.locator('input[name="postEdit_title"]').fill('[心得] 手機改過標題的一篇');
    await body.first().evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await shot('edit-bottom');
    await key('composeClose').tap();
    await shot('edit-leave');
    await key('postEditStay').tap();
    await key('postEditSave').tap();
    await shot('edit-confirm');
    await page.locator('.postEditDiff').evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await shot('edit-confirm-bottom');
    await key('postEditYes').tap();
    await shot('edit-saving');
    await expect(key('postEdit')).toHaveCount(0, { timeout: 60000 });
    await shot('edit-saved');
  });
  await step('鎖住的行', async () => {
    execFileSync(path.join(SITE, 'bin/post'), ['Test', '[test] color', 'e2ealice', 'post.color'], { cwd: SITE, timeout: 30000 });
    await toHome();
    await atHome('e2ealice');
    await shot('home-my-posts');
    await page.locator('[data-home-board="Test"]').tap();
    await expect.poll(() => page.evaluate(() => window.__app.buf.pageState), { timeout: 15000 }).toBe(2);
    await waitScreenIdle(page);
    await openLast();
    await openMore('editPost');
    await key('editPost').tap();
    await expect(body.first()).toBeVisible({ timeout: 30000 });
    await shot('edit-locked');
    await sizes('edit-locked');
    await body.first().fill('一般的一行改了\n再加一行');
    await key('postEditNative').tap();
    await shot('edit-native-ask');
    await key('postEditStay').tap();
    await key('composeClose').tap();
    await key('postEditDiscard').tap();
    await expect(key('postEdit')).toHaveCount(0, { timeout: 30000 });
    await shot('edit-discarded');
  });
  await step('整理留言-手機', async () => {
    await key('more').tap();
    await page.evaluate(() => new Promise((r) => setTimeout(r, 500)));
    await shot('article-more-digest');
    console.log('整理留言在更多裡：' + (await page.getByText('整理留言').count()));
    await key('settings').tap();
    await page.evaluate(() => new Promise((r) => setTimeout(r, 800)));
    await shot('settings');
    await page.getByText('裝置端 AI 輔助').tap();
    await page.evaluate(() => new Promise((r) => setTimeout(r, 900)));
    await shot('settings-ai');
    for (let i = 0; i < 4 && (await page.locator('.PrefModal').count()); i++) { await page.keyboard.press('Escape'); await page.evaluate(() => new Promise((r) => setTimeout(r, 400))); }
  });
  await step('黑名單', async () => {
    await toHome();
    await atHome('e2ealice');
    await applyPrefs(page, { blacklist: 'e2ebob' });
    await page.locator('[data-home-recent="NextRead"], [data-home-board="NextRead"], [data-home-board="Rated"]').first().tap();
    await expect.poll(() => page.evaluate(() => window.__app.buf.pageState), { timeout: 15000 }).toBe(2);
    await waitScreenIdle(page);
    await page.evaluate(() => new Promise((r) => setTimeout(r, 1500)));
    await shot('blacklist-empty');
    await sizes('blacklist');
    if (await page.locator('#listHiddenNote button').count()) {
      await page.locator('#listHiddenNote button').tap();
      await page.evaluate(() => new Promise((r) => setTimeout(r, 1200)));
      await shot('blacklist-settings');
      for (let i = 0; i < 4 && (await page.locator('.PrefModal').count()); i++) { await page.keyboard.press('Escape'); await page.evaluate(() => new Promise((r) => setTimeout(r, 400))); }
    }
    await page.setViewportSize({ width: 1280, height: 800 });
    await applyPrefs(page, { mobileLayout: 'off' });
    await page.evaluate(() => new Promise((r) => setTimeout(r, 1500)));
    await shot('blacklist-desktop');
    await page.setViewportSize({ width: 360, height: 740 });
    await applyPrefs(page, { mobileLayout: 'on' });
    await page.evaluate(() => new Promise((r) => setTimeout(r, 1500)));
    await applyPrefs(page, { blacklist: '' });
    await waitScreenIdle(page);
    await shot('blacklist-off');
  });
  await step('切帳號', async () => {
    await toHome();
    await atHome('e2ealice');
    await shot('home-alice');
    await page.locator('.homeDashboard').evaluate((el) => el.scrollTo(0, 0));
    await page.locator('[data-home-switch]').tap();
    await shot('switch-open');
    await sizes('switch');
    await page.locator('[data-home-account="e2ebob"]').tap();
    for (let i = 0; i < 4; i++) { await shot('switching-' + i); await page.evaluate(() => new Promise((r) => setTimeout(r, 400))); }
    await atHome('e2ebob');
    await shot('home-bob', { fullPage: true });
    await page.locator('.homeDashboard').evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await shot('home-bob-bottom');
  });
  await step('寬 412', async () => {
    await page.locator('.homeDashboard').evaluate((el) => el.scrollTo(0, 0));
    await page.locator('[data-home-switch]').tap();
    await page.locator('[data-home-account="e2ealice"]').tap();
    await atHome('e2ealice');
    await page.setViewportSize({ width: 412, height: 839 });
    await page.waitForFunction(() => window.__app.view.innerBounds.height === 839 && !window.__app.resizeTimeout);
    await waitScreenIdle(page);
    await shot('412-home');
    await page.locator('[data-home-fav-order]').tap();
    await expect(row(LONG)).toHaveCount(1, { timeout: 30000 });
    await shot('412-fav');
    await key('composeClose').tap();
  });
});
