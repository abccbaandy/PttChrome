// 黑名單快速新增、關注與取消關注（右鍵選單）—— 離線重放版。
// 守護：列表作者欄/標題欄、文章推文者 id 的右鍵快速加入黑名單；其他區塊不出現
// 快速新增項目；已在黑名單者反灰不可點。渲染/選單都是真路徑（stub WS 重放 cassette）。
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const {
  findCassettes,
  findCassette,
  bootOffline,
  replayCassette,
  feedScreensUntil,
  LIST_TAKEOVER_OFF,
} = require('../helpers/replay');
// 量座標前一律先等版面停（判準單一來源，靜態掃描守護 tests/unit/e2e_layout_settle.test.js）。
const {
  assertElementUnder,
  scrollIntoViewStable,
} = require('../helpers/layout');

const { startCapture, takeCapture } = require('../helpers/capture');
// upstream pttbbs 產的新格式推文，同一篇用四種留言主題各畫一次。
const modernComments = require('../../unit/fixtures/ptt_src_screens/modern_comments.json');

const articles = findCassettes('article');
const list = findCassette('list');

const label = (page, key) => page.evaluate((k) => window.__i18n(k), key);

// 找第一个带指定 data-*（給了 value 就要等於它）的已渲染列，回传其属性值与「终端 col」对应的 client 座标
// （x = 列左缘 + (col+0.5)*chw；clientToPos 反推回同一 col）。列先 scrollIntoView，
// 好读长页折叠下方的列也可点。
//
// **量測必須等版面靜下來**：好讀的自動開圖是延遲載入的，scrollIntoView 之後附近的圖
// 才開始掛上，內容高度會再長一輪 —— 捲完立刻讀 getBoundingClientRect 會拿到過期座標，
// 右鍵就點在別列上（選單裡沒有「加入黑名單」）。
//
// 2026-08-27 改用 helpers/layout.js。舊版自己在 page.evaluate 裡等「scroller 的
// scrollHeight 連續兩輪不變」，有兩個洞：
//   (a) 穩定的是**整份長頁的總高**，不是目標列的 top —— 目標**上方**的圖長高照樣把它
//       推走，總高卻可能同時因別處卸載而抵銷成不變；
//   (b) `document.querySelector('.main')` 回 null 時 `h` 恆為 0 ⇒ stable 兩輪後就過，
//       整個迴圈退化成一個沒有任何訊號的固定 sleep。
// 現在改成：等整頁終局（含 Node 端在途圖片請求）→ 捲 → 再等終局 → 等**該列自己的
// rect** 連續三次不動。`.main` 不存在就直接丟錯，不再靜默降級。
async function targetAt(page, attr, col, value) {
  const found = await page.evaluate(
    ({ attr, value }) => {
      if (!document.querySelector('.main'))
        throw new Error('找不到捲動容器 .main —— 版面結構變了，不可靜默當成「已穩定」');
      const rows = Array.from(
        document.querySelectorAll('#mainContainer span[type="bbsrow"]')
      );
      const el = rows.find((r) => (value ? r.getAttribute(attr) === value : r.getAttribute(attr)));
      if (!el) return null;
      el.setAttribute('data-e2e-target', '1');
      el.scrollIntoView({ block: 'center' });
      return true;
    },
    { attr, value }
  );
  if (!found) return null;
  // 捲動會把新的佔位盒帶進「接近視野」而觸發載入，載完又把目標推走 ⇒ 要捲到
  //「等完之後它仍在視窗內且不再動」為止（一次捲＋一次等會量到穩定但已捲出視窗的
  // rect，實測 offline-mixed 下量到 y=1090 而視窗只有 720 高）。
  await scrollIntoViewStable(page, '[data-e2e-target]');
  return page.evaluate(
    ({ attr, col }) => {
      const app = window.__app;
      const el = document.querySelector('[data-e2e-target]');
      if (!el) return null;
      const rect = el.getBoundingClientRect();
      return {
        value: el.getAttribute(attr),
        x: rect.left + (col + 0.5) * app.view.chw,
        y: rect.top + rect.height / 2,
        attr: attr,
      };
    },
    { attr, col }
  );
}

// 右鍵之前再確認一次指標底下還是那一列（版面位移的話直接說出來）。
const rightClickTarget = async (page, t) => {
  await assertElementUnder(page, t.x, t.y, t.value, {
    closest: '[' + t.attr + ']',
    attribute: t.attr,
  });
  await page.mouse.click(t.x, t.y, { button: 'right' });
};

const menu = (page) => page.locator('.DropdownMenu').first();
const menuItem = (page, text) =>
  menu(page).getByRole('menuitem').filter({ hasText: text });

const readPref = (page, key) =>
  page.evaluate(
    (k) => JSON.parse(localStorage.getItem('pttchrome.pref.v1')).values[k],
    key
  );

test.describe('黑名單快速新增 · 看板列表（離線重放）', () => {
  test.skip(!list, '尚無 list cassette；先 yarn record:cassette（RECORD_MODE=list）');

  test('作者欄右鍵 → 加入作者黑名單 → 通知列出現且 pref 落地', async ({ page }) => {
    test.setTimeout(90000);
    await bootOffline(page, ptt);
    // 這個 describe 驗的是**原生列表**（通知列而非整列移除）。列表好讀自
    // 2026-09-16 起預設開，會把整份列表重畫成累積長頁 ⇒ 明確關掉，別靠預設。
    await ptt.applyPrefs(page, { enableEasyReadingList: false });
    await replayCassette(page, list, { easyReading: false });

    const t = await targetAt(page, 'data-list-author', 20); // col 20 ∈ 作者欄 [17,29)
    expect(t).not.toBeNull();
    await rightClickTarget(page, t);

    const addLabel = await label(page, 'cmenu_addAuthorBlacklist');
    const item = menuItem(page, addLabel);
    await expect(item).toBeVisible();
    await expect(item).toContainText(t.value, { ignoreCase: true }); // 项目上带该作者 id

    const noticeCnt = () =>
      page.evaluate(
        () =>
          Array.from(
            document.querySelectorAll('#mainContainer > span[type="bbsrow"]')
          ).filter((el) => (el.textContent || '').includes('（本文已被黑名單）')).length
      );
    const before = await noticeCnt();
    await item.click();

    await expect.poll(noticeCnt).toBeGreaterThan(before); // 原生模式 → 通知列
    await expect
      .poll(async () => (await readPref(page, 'blacklist')).toLowerCase())
      .toContain(t.value.toLowerCase());

    // 「復原」卡：寫出帳號；捲動、按鍵不會收掉它；按下去那個人的列回到原處。
    const undoCard = page.locator('#blacklistUndo');
    await expect(undoCard).toContainText(t.value, { ignoreCase: true });
    await undoCard.hover();
    await page.mouse.wheel(0, 200);
    await expect(undoCard).toBeVisible();
    await undoCard.getByRole('button', { name: await label(page, 'undo') }).click();
    await expect(undoCard).toHaveCount(0);
    await expect.poll(noticeCnt).toBe(before);
    expect((await readPref(page, 'blacklist')).toLowerCase()).not.toContain(t.value.toLowerCase());
  });

  test('標題欄右鍵 → Modal 預填標題（不含 □／R:／轉 記號）→ 確認 → 通知列出現且 pref 落地', async ({ page }) => {
    test.setTimeout(90000);
    await bootOffline(page, ptt);
    // 這個 describe 驗的是**原生列表**（通知列而非整列移除）。列表好讀自
    // 2026-09-16 起預設開，會把整份列表重畫成累積長頁 ⇒ 明確關掉，別靠預設。
    await ptt.applyPrefs(page, { enableEasyReadingList: false });
    await replayCassette(page, list, { easyReading: false });

    const t = await targetAt(page, 'data-list-title', 45); // col 45 ∈ 標題區 (≥29)
    expect(t).not.toBeNull();
    await rightClickTarget(page, t);

    const addLabel = await label(page, 'cmenu_addTitleBlacklist');
    const item = menuItem(page, addLabel);
    await expect(item).toBeVisible();
    await item.click();

    // Modal 開啟且預填該列標題（原大小寫），不含開頭的類型記號（帶著就擋不到回文）。
    const title = t.value.replace(/^\S+ +/, '');
    expect(t.value).toMatch(/^(?:R:|[□轉鎖ˇ]) /); // 前提
    const input = page.locator('input[name="titleBlacklistKeyword"]');
    await expect(input).toBeVisible();
    await expect(input).toHaveValue(title);

    const noticeCnt = () =>
      page.evaluate(
        () =>
          Array.from(
            document.querySelectorAll('#mainContainer > span[type="bbsrow"]')
          ).filter((el) => (el.textContent || '').includes('（本文已被黑名單）')).length
      );
    const before = await noticeCnt();
    await page.getByRole('button', { name: await label(page, 'titleBlacklistModal_confirm') }).click();

    await expect(input).toBeHidden();
    await expect.poll(noticeCnt).toBeGreaterThan(before);
    await expect.poll(() => readPref(page, 'titleBlacklist')).toBe(title);
  });

  test('已在黑名單的作者 → 選項反灰不可點', async ({ page }) => {
    test.setTimeout(90000);
    await bootOffline(page, ptt);
    // 這個 describe 驗的是**原生列表**（通知列而非整列移除）。列表好讀自
    // 2026-09-16 起預設開，會把整份列表重畫成累積長頁 ⇒ 明確關掉，別靠預設。
    await ptt.applyPrefs(page, { enableEasyReadingList: false });
    await replayCassette(page, list, { easyReading: false });

    const t = await targetAt(page, 'data-list-author', 20);
    expect(t).not.toBeNull();
    // 只寫 localStorage（不套 runtime）→ 列仍正常渲染，但 exists 檢查命中。
    await page.evaluate((author) => {
      const key = 'pttchrome.pref.v1';
      const cur = JSON.parse(localStorage.getItem(key) || '{}');
      cur.values = { ...(cur.values || {}), blacklist: author };
      localStorage.setItem(key, JSON.stringify(cur));
    }, t.value);

    await rightClickTarget(page, t);
    const existsLabel = await label(page, 'cmenu_authorBlacklistExists');
    const item = menuItem(page, existsLabel);
    await expect(item).toBeVisible();
    await expect(item).toBeDisabled();
  });

  // 關注名單（P33）：同一個右鍵目標，只改顯示（列左緣色條），不藏列。
  test('作者欄右鍵 → 加入關注 → 該作者的列標色、pref 落地；再右鍵 → 取消關注 → 顏色消失，可以復原', async ({ page }) => {
    test.setTimeout(90000);
    await bootOffline(page, ptt);
    await ptt.applyPrefs(page, { enableEasyReadingList: false });
    await replayCassette(page, list, { easyReading: false });

    const t = await targetAt(page, 'data-list-author', 20);
    expect(t).not.toBeNull();
    await rightClickTarget(page, t);

    const item = menuItem(page, await label(page, 'cmenu_addAuthorFollow'));
    await expect(item).toBeVisible();
    await expect(item).toContainText(t.value, { ignoreCase: true });
    await item.click();

    const followed = () =>
      page.evaluate(() =>
        Array.from(document.querySelectorAll('#mainContainer span[type="bbsrow"][data-list-followed]')).map(
          (el) => el.getAttribute('data-list-author')
        )
      );
    await expect.poll(followed).toContain(t.value);
    expect((await followed()).every((a) => a.toLowerCase() === t.value.toLowerCase())).toBe(true);
    await expect
      .poll(async () => (await readPref(page, 'followList')).toLowerCase())
      .toContain(t.value.toLowerCase());
    // 只改顯示：沒有任何列被換成黑名單提示
    const notices = await page.evaluate(
      () =>
        Array.from(document.querySelectorAll('#mainContainer > span[type="bbsrow"]')).filter((el) =>
          (el.textContent || '').includes('（本文已被黑名單）')
        ).length
    );
    expect(notices).toBe(0);
    // 加入也要有回應（從名片加時，這張卡是唯一看得到的變化）。
    const undoCard = page.locator('#blacklistUndo');
    const added = await label(page, 'blacklistUndo_followAuthor');
    await expect(undoCard).toContainText(added.replace('{name}', t.value), { ignoreCase: true });

    // 同一列再按右鍵：同一個位置變成「取消關注」。先等上一個選單的退場動畫跑完（它就疊在這一列上）。
    await expect(page.locator('.DropdownMenu')).toHaveCount(0);
    await rightClickTarget(page, await targetAt(page, 'data-list-author', 20));
    const cancel = menuItem(page, await label(page, 'cmenu_removeAuthorFollow'));
    await expect(cancel).toContainText(t.value, { ignoreCase: true });
    await expect(cancel).toBeEnabled();
    await cancel.click();
    await expect.poll(followed).toEqual([]);
    expect(await readPref(page, 'followList')).toBe('');
    await expect(undoCard).toContainText(t.value, { ignoreCase: true });
    await undoCard.getByRole('button', { name: await label(page, 'undo') }).click();
    await expect(undoCard).toHaveCount(0);
    await expect.poll(followed).toContain(t.value);
  });

  test('標題欄右鍵 → 關注這個標題 → 改成關鍵字加入 → 標色；再右鍵 → 取消關注標題「關鍵字」，不送鍵', async ({ page }) => {
    test.setTimeout(90000);
    await bootOffline(page, ptt);
    await ptt.applyPrefs(page, { enableEasyReadingList: false });
    await replayCassette(page, list, { easyReading: false });

    const t = await targetAt(page, 'data-list-title', 45);
    expect(t).not.toBeNull();
    await startCapture(page);
    await rightClickTarget(page, t);
    await menuItem(page, await label(page, 'cmenu_addTitleFollow')).click();

    // 預填同標題黑名單：去掉開頭的類型記號。
    const title = t.value.replace(/^\S+ +/, '');
    const input = page.locator('input[name="titleBlacklistKeyword"]');
    await expect(input).toHaveValue(title);
    await expect(page.getByRole('dialog')).toContainText(await label(page, 'titleBlacklistModal_followTitle'));
    const kw = title.slice(0, 6).trim();
    await input.fill(kw);
    await page.getByRole('button', { name: await label(page, 'titleBlacklistModal_confirm') }).click();
    // 視窗與遮罩的退場動畫都跑完，下面才按得到列表。
    await expect(input).toHaveCount(0);
    await expect(page.locator('.mantine-Modal-overlay, .DropdownMenu')).toHaveCount(0);
    await expect.poll(() => readPref(page, 'followTitleList')).toBe(kw);
    expect(await readPref(page, 'titleBlacklist')).toBeFalsy();
    // 標色的正好是標題含關鍵字的那幾列。
    const rows = () =>
      page.evaluate(
        (k) =>
          Array.from(document.querySelectorAll('#mainContainer span[type="bbsrow"][data-list-title]')).map((el) => [
            el.getAttribute('data-list-title').toLowerCase().includes(k.toLowerCase()),
            el.hasAttribute('data-list-followed'),
          ]),
        kw
      );
    await expect.poll(async () => (await rows()).every(([hit, on]) => hit === on)).toBe(true);
    expect((await rows()).some(([, on]) => on)).toBe(true);

    await rightClickTarget(page, await targetAt(page, 'data-list-title', 45));
    const cancel = menuItem(page, `「${kw}」`);
    await expect(cancel).toHaveText((await label(page, 'cmenu_removeTitleFollow')).replace('{name}', () => kw));
    await cancel.click();
    await expect.poll(async () => (await rows()).some(([, on]) => on)).toBe(false);
    await expect.poll(() => readPref(page, 'followTitleList')).toBe('');
    await expect(page.locator('#blacklistUndo')).toContainText(`「${kw}」`);
    expect(await takeCapture(page)).toBe('');
  });

  test('非作者/標題區塊（序號欄）右鍵 → 無快速新增項目、一般選單正常', async ({ page }) => {
    test.setTimeout(90000);
    await bootOffline(page, ptt);
    // 這個 describe 驗的是**原生列表**（通知列而非整列移除）。列表好讀自
    // 2026-09-16 起預設開，會把整份列表重畫成累積長頁 ⇒ 明確關掉，別靠預設。
    await ptt.applyPrefs(page, { enableEasyReadingList: false });
    await replayCassette(page, list, { easyReading: false });

    const t = await targetAt(page, 'data-list-author', 5); // col 5 = 序號/推文數區
    expect(t).not.toBeNull();
    await rightClickTarget(page, t);

    await expect(menu(page)).toBeVisible();
    const addAuthor = await label(page, 'cmenu_addAuthorBlacklist');
    const addTitle = await label(page, 'cmenu_addTitleBlacklist');
    await expect(menuItem(page, addAuthor)).toHaveCount(0);
    await expect(menuItem(page, addTitle)).toHaveCount(0);
    // 一般選單項目仍在（設定）。
    const settings = await label(page, 'cmenu_settings');
    await expect(menu(page).getByText(settings, { exact: true })).toBeVisible();
  });
});

test.describe('黑名單快速新增 · 文章推文列（離線重放）', () => {
  if (!articles.length) {
    test.skip('尚無 article cassette；先 yarn record:cassette', () => {});
  }
  const article = articles[0];

  test(`推文者 id 右鍵 → 加入 → 該 pusher 推文消失 [${article && article.__file}]`, async ({ page }) => {
    test.setTimeout(90000);
    await bootOffline(page, ptt);
    await ptt.applyPrefs(page, { enableEasyReading: true, showFloorNumbers: false });
    await replayCassette(page, article, { easyReading: true });

    const t = await targetAt(page, 'data-pusher', 4); // col 4 ∈ id 欄 [3, 3+len)
    expect(t).not.toBeNull();
    const pusherRows = () =>
      page.evaluate(
        (p) => document.querySelectorAll(`#mainContainer span[type="bbsrow"][data-pusher="${p}"]`).length,
        t.value
      );
    const rowsBefore = await pusherRows();
    await rightClickTarget(page, t);

    const addLabel = await label(page, 'cmenu_addAuthorBlacklist');
    const item = menuItem(page, addLabel);
    await expect(item).toBeVisible();
    await expect(item).toContainText(t.value, { ignoreCase: true });
    await item.click();

    // 好讀模式 → 該 pusher 的推文整列移除。
    await expect.poll(pusherRows).toBe(0);
    await expect
      .poll(async () => (await readPref(page, 'blacklist')).toLowerCase())
      .toContain(t.value.toLowerCase());

    // 復原 → 同樣多則推文回來。
    await page.locator('#blacklistUndo').getByRole('button', { name: await label(page, 'undo') }).click();
    await expect.poll(pusherRows).toBe(rowsBefore);
  });

  test(`推文者 id 右鍵 → 加入關注 → 該 pusher 的 id 上色、推文照常顯示；取消關注 → 顏色消失 [${article && article.__file}]`, async ({ page }) => {
    test.setTimeout(90000);
    await bootOffline(page, ptt);
    await ptt.applyPrefs(page, { enableEasyReading: true, showFloorNumbers: false });
    await replayCassette(page, article, { easyReading: true });

    const t = await targetAt(page, 'data-pusher', 4);
    expect(t).not.toBeNull();
    await rightClickTarget(page, t);

    const item = menuItem(page, await label(page, 'cmenu_addAuthorFollow'));
    await expect(item).toBeVisible();
    await item.click();

    const marked = () =>
      page.evaluate(
        (p) =>
          Array.from(document.querySelectorAll(`#mainContainer span[type="bbsrow"][data-pusher="${p}"]`)).map(
            (el) => !!el.querySelector('.commentByFollow, .commentByAuthor, .commentBySelf')
          ),
        t.value
      );
    // 每一則都還在，而且 id 格有標示（原PO 本身維持原PO 樣式）。
    await expect.poll(async () => (await marked()).length).toBeGreaterThan(0);
    await expect.poll(async () => (await marked()).every(Boolean)).toBe(true);
    await expect
      .poll(async () => (await readPref(page, 'followList')).toLowerCase())
      .toContain(t.value.toLowerCase());

    const byFollow = page.locator('#mainContainer .commentByFollow');
    const followedCount = await byFollow.count();
    await expect(page.locator('.DropdownMenu')).toHaveCount(0);
    await rightClickTarget(page, await targetAt(page, 'data-pusher', 4));
    await menuItem(page, await label(page, 'cmenu_removeAuthorFollow')).click();
    await expect(byFollow).toHaveCount(0);
    expect(await readPref(page, 'followList')).toBe('');
    await page.locator('#blacklistUndo').getByRole('button', { name: await label(page, 'undo') }).click();
    await expect(byFollow).toHaveCount(followedCount);
  });
});

// 新格式推文的帳號位置依留言主題不同（單純易讀從第 0 欄起），右鍵要點在帳號上才有這幾項。
test.describe('黑名單快速新增 · 新格式推文（離線重放）', () => {
  async function openArticle(page, theme, screens = modernComments) {
    await bootOffline(page, ptt);
    await ptt.applyPrefs(page, { ...LIST_TAKEOVER_OFF, enableEasyReading: false });
    await feedScreensUntil(page, screens, theme);
  }

  // 經典醒目主題不印原PO 的帳號（「原PO回覆 … #3」），選單上的帳號取檔頭的寫法。
  test('經典醒目主題：右鍵點原PO 的推文 ⇒ 帳號照檔頭的大小寫', async ({ page }) => {
    // 素材的原PO 全小寫，換成有大寫的才看得出來（同長度，版面不動）。
    const frames = modernComments.frames.map((f) => ({ ...f, bytes: f.bytes.replaceAll('nina', 'Nina') }));
    await openArticle(page, 'classic', { ...modernComments, frames });
    const t = await targetAt(page, 'data-pusher', 4, 'nina');
    expect(t).not.toBeNull();
    await rightClickTarget(page, t);
    const item = menuItem(page, await label(page, 'cmenu_addAuthorBlacklist'));
    await expect(item).toContainText('Nina');
    await item.click();
    await expect.poll(async () => String(await readPref(page, 'blacklist')).trim()).toBe('Nina');
  });

  // 一則多行推文的第二行以後：那一列上沒有帳號，選單跟第一行一樣。
  test('單純易讀主題：多行推文的第二行也點得到那個人', async ({ page }) => {
    await openArticle(page, 'simple');
    const cont = '#mainContainer span[type="bbsrow"][data-pusher-cont]';
    await expect(page.locator(cont).first()).toBeVisible();
    const name = await page.locator(cont).first().getAttribute('data-pusher-cont');
    const t = await targetAt(page, 'data-pusher-cont', 0, name);
    await rightClickTarget(page, t);
    const item = menuItem(page, await label(page, 'cmenu_addAuthorBlacklist'));
    await expect(item).toContainText(name);
    await item.click();
    await expect.poll(async () => String(await readPref(page, 'blacklist')).trim()).toBe(name);
  });

  for (const [where, col, hit] of [
    ['帳號第一個字', 0, true],
    ['帳號最後一個字', 4, true],
    ['帳號後面的內文', 7, false],
  ])
    test(`單純易讀主題：右鍵點${where} ⇒ ${hit ? '有' : '沒有'}加入黑名單`, async ({ page }) => {
      await openArticle(page, 'simple');
      const t = await targetAt(page, 'data-pusher', col, 'alice'); // 「alice: 第一則推文 …」
      expect(t).not.toBeNull();
      await rightClickTarget(page, t);
      await expect(menu(page)).toBeVisible();
      const item = menuItem(page, await label(page, 'cmenu_addAuthorBlacklist'));
      if (!hit) {
        await expect(item).toHaveCount(0);
        return;
      }
      await expect(item).toContainText('alice');
      await item.click();
      await expect.poll(async () => String(await readPref(page, 'blacklist')).trim()).toBe('alice');
    });
});
