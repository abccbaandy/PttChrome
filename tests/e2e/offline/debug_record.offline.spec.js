// Debug 錄製模式 offline e2e：不連真實 PTT（stub WebSocket），驗
//   1) 設定→關於 開啟「錄製鈕」 → 「⋯」浮動工具出現（非文章畫面也要有），面板裡有錄製鈕
//   2) 開始錄製 → 「⋯」標示錄製中 → feedRaw 餵 bytes → 停止 → 觸發下載，檔案 JSON
//      可解析、events 含 recv/send、cassette 為既有 schema（on/recv base64）
//   3) 錄製中關掉它 ⇒ 自動停止並下載、「⋯」消失
//   4) 出廠值：錄製鈕與背景自動錄製都開著，不必進設定；「⋯」裡的「存下最近 3 分鐘」下載的檔
//      從整頁畫面（關鍵幀）開始、含存檔前的收發；存完照樣繼續錄
//   5) 登入畫面打的帳號密碼不在存下來的檔裡
//   6) 關掉會記住：重新整理後仍關著
//   7) 認不出來的留言留一份，在設定裡存檔、清掉
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const { hoverFloatTools } = require('../helpers/real_input');
const {
  installReplay,
  waitConnected,
  feedRaw,
  findCassette,
  bootOffline,
  replayCassette,
  waitScreenSettled,
} = require('../helpers/replay');
const { waitPreviewsSettled, waitScrollStable } = require('../helpers/layout');

const article = findCassette('article');

const label = (page, key) => page.evaluate((k) => window.__i18n(k), key);

async function openAboutTab(page) {
  await feedRaw(page, '\x1b[2J\x1b[H  DEBUG RECORD TEST LINE  ');
  await waitScreenSettled(page);
  await page.locator('#BBSWindow').click({ button: 'right', position: { x: 40, y: 20 } });
  const menu = page.locator('.DropdownMenu').first();
  await expect(menu).toBeVisible();
  await menu.getByText(await label(page, 'cmenu_settings'), { exact: true }).click();
  await expect(page.locator('.PrefModal')).toBeVisible();
  await page
    .locator('.PrefModal__Grid__Col--left')
    .getByText(await label(page, 'options_about'), { exact: true })
    .click();
  await expect(page.locator('#pref-check-enableRecordButton')).toBeAttached();
}

async function readDownload(download) {
  const chunks = [];
  for await (const c of await download.createReadStream()) chunks.push(c);
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function boot(page, opts) {
  await installReplay(page, opts);
  await page.goto('/');
  await waitConnected(page);
}

test.describe('Debug 錄製模式（offline）', () => {
  test('開啟錄製鈕 → 錄製 → 停止下載 JSON → 錄製中關掉也會下載', async ({ page }) => {
    await boot(page);

    // 關著（測試開機的預設）：無錄製按鈕
    await expect(page.locator('#debugRecordBtn')).toHaveCount(0);

    await openAboutTab(page);
    await page.locator('#pref-check-enableRecordButton').check();
    // 關掉設定 modal（Mantine close button）
    await page.locator('.PrefModal [aria-label="Close"]').click();
    await expect(page.locator('.PrefModal')).toBeHidden();

    // 非文章畫面也出現「⋯」；錄製鈕收在面板裡 → 開始錄製
    const tools = page.locator('#floatTools');
    await expect(tools).toBeVisible();
    const btn = page.locator('#floatTools .floatTools__panel #debugRecordBtn');
    await expect(btn).toBeHidden();
    await hoverFloatTools(page);
    await btn.click();
    await expect(btn).toContainText(await label(page, 'debugRecord_stop'));
    await expect(tools).toHaveAttribute('data-recording', '');

    // 餵 server bytes（走真 App.onData → 被 recorder 記到）＋ 模擬 client 送鍵
    await feedRaw(page, '\x1b[2J\x1b[Hhello from server');
    await page.evaluate(() => window.__app.conn.send('\x1b[6~'));
    await feedRaw(page, 'page two bytes');

    // 停止 → 攔下載
    await hoverFloatTools(page);
    const [download] = await Promise.all([page.waitForEvent('download'), btn.click()]);
    expect(download.suggestedFilename()).toMatch(/^ptt-debug-.*\.json$/);
    const stream = await download.createReadStream();
    const chunks = [];
    for await (const c of stream) chunks.push(c);
    const json = JSON.parse(Buffer.concat(chunks).toString('utf8'));

    expect(json.meta.mode).toBe('debug');
    expect(json.meta.warning).toBeTruthy();
    const dirs = json.events.map((e) => e.dir);
    expect(dirs).toContain('recv');
    expect(dirs).toContain('send');
    // recv 內容 round-trip（base64 latin1）
    const recvAll = json.events
      .filter((e) => e.dir === 'recv')
      .map((e) => Buffer.from(e.data, 'base64').toString('latin1'))
      .join('');
    expect(recvAll).toContain('hello from server');
    // cassette 為既有 schema：steps[].on/recv，且 pagedown 分界成立
    expect(json.cassette.meta.mode).toBe('debug-derived');
    expect(json.cassette.steps.map((s) => s.on)).toContain('pagedown');
    for (const s of json.cassette.steps) {
      expect(typeof s.on).toBe('string');
      expect(() => Buffer.from(s.recv, 'base64')).not.toThrow();
    }

    // 停止後按鈕回到「錄製」且 patch 已還原（再餵 bytes 不會炸）
    await expect(btn).toContainText(await label(page, 'debugRecord_start'));
    await expect(tools).not.toHaveAttribute('data-recording', '');

    // 警告訊息出現，且可用 X 關閉
    const warning = page.getByText(await label(page, 'debugRecord_downloaded_warning'));
    await expect(warning).toBeVisible();
    await page.locator('#debugRecordNotice [aria-label="Close"]').click();
    await expect(warning).toHaveCount(0);
    await feedRaw(page, 'after stop');

    // 錄製中關掉 debug 模式 ⇒ 自動停止並下載（不丟資料），「⋯」跟著消失
    await hoverFloatTools(page);
    await btn.click();
    await expect(tools).toHaveAttribute('data-recording', '');
    await openAboutTab(page);
    await page.locator('#pref-check-enableRecordButton').uncheck();
    const [autoDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('.PrefModal [aria-label="Close"]').click(),
    ]);
    expect(autoDownload.suggestedFilename()).toMatch(/^ptt-debug-.*\.json$/);
    await expect(page.locator('.PrefModal')).toBeHidden();
    await expect(page.locator('#floatTools')).toHaveCount(0);
    expect(await page.evaluate(() => window.__app.debugRecorder)).toBe(null);
  });

  // 好讀長頁的捲動軌跡（main.wheel／main.scroll）：真滾輪捲過去，錄製檔要記到
  // 「輸入」與「實際位置」兩筆。listener 的掛拆（分支邏輯）在
  // tests/unit/debug_recorder.test.js；這裡守真瀏覽器下 wheel 真的到得了捲動容器
  //（原生 24 列模式下 window capture 的滾輪 handler 會 stopPropagation，到不了 ——
  // 所以這條必須在好讀裡跑）。
  test('錄製期間：好讀長頁的真滾輪與捲動位置寫進錄製檔', async ({ page }) => {
    test.skip(!article, '尚無 article cassette；先 yarn record:cassette');
    test.setTimeout(90000);
    await bootOffline(page, ptt);
    await openAboutTab(page);
    await page.locator('#pref-check-enableRecordButton').check();
    await page.locator('.PrefModal [aria-label="Close"]').click();
    await expect(page.locator('.PrefModal')).toBeHidden();
    await ptt.applyPrefs(page, { enableEasyReading: true });
    await replayCassette(page, article, { easyReading: true });
    await waitPreviewsSettled(page);

    const btn = page.locator('#debugRecordBtn');
    await hoverFloatTools(page);
    await btn.click();
    await expect(btn).toContainText(await label(page, 'debugRecord_stop'));

    const main = await page.locator('.main').boundingBox();
    const topBefore = await page.evaluate(() => document.querySelector('.main').scrollTop);
    await page.mouse.move(main.x + main.width / 2, main.y + main.height / 2);
    await page.mouse.wheel(0, 300);
    await waitScrollStable(page, '.main');

    await hoverFloatTools(page);
    const [download] = await Promise.all([page.waitForEvent('download'), btn.click()]);
    const chunks = [];
    for await (const c of await download.createReadStream()) chunks.push(c);
    const json = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const logs = json.events.filter((e) => e.dir === 'log');
    const wheel = logs.find((e) => e.tag === 'main.wheel');
    expect(wheel, '錄製檔裡沒有 main.wheel').toBeTruthy();
    expect(wheel.info.dy).toBe(300);
    const scrolls = logs.filter((e) => e.tag === 'main.scroll');
    expect(scrolls.length).toBeGreaterThan(0);
    // wheel 那筆的 top 不能拿來比：passive listener 跑的時候合成器可能已經捲完了。
    expect(scrolls[scrolls.length - 1].info.top).toBeGreaterThan(topBefore);
  });

  test('出廠值就在背景錄：事後按「存下最近 3 分鐘」⇒ 下載剛剛的經過，錄製不中斷；關掉會記住', async ({ page }) => {
    await boot(page, { debugRecord: true });
    await expect(page.locator('#debugRecordBtn')).toHaveCount(1);
    expect(await page.evaluate(() => !!window.__app.debugRecorder?.background)).toBe(true);

    // bug「已經發生」：錄製開著時的收發，事後才去按存檔
    await feedRaw(page, '\x1b[2J\x1b[H\x1b[1;33mBEFORE THE BUG\x1b[m');
    await page.evaluate(() => window.__app.conn.send('\x1b[6~'));
    await feedRaw(page, '\x1b[3;1Hsecond packet');
    await waitScreenSettled(page);

    const save = page.locator('#floatTools .floatTools__panel #debugSaveBtn');
    await hoverFloatTools(page);
    await expect(save).toContainText(await label(page, 'debugRecord_save'));
    const [download] = await Promise.all([page.waitForEvent('download'), save.click()]);
    expect(download.suggestedFilename()).toMatch(/^ptt-debug-.*\.json$/);
    const json = await readDownload(download);
    expect(json.meta).toMatchObject({ mode: 'debug', background: true });
    const recvs = json.events.filter((e) => e.dir === 'recv');
    // 第一筆 recv 是開錄時拍的整頁畫面（合成），之後才是 server 送的
    expect(recvs[0].key).toBe(true);
    const recvAll = recvs.map((e) => Buffer.from(e.data, 'base64').toString('latin1')).join('');
    expect(recvAll).toContain('BEFORE THE BUG');
    expect(recvAll).toContain('second packet');
    expect(json.events.some((e) => e.dir === 'send')).toBe(true);
    expect(json.events.some((e) => e.tag === 'record.save')).toBe(true);
    await expect(page.getByText(await label(page, 'debugRecord_downloaded_warning'))).toBeVisible();

    // 存完照樣錄：再存一次也拿得到存檔之後的收發
    await feedRaw(page, '\x1b[5;1Hafter the first save');
    await hoverFloatTools(page);
    const [again] = await Promise.all([page.waitForEvent('download'), save.click()]);
    const json2 = await readDownload(again);
    const recvAll2 = json2.events
      .filter((e) => e.dir === 'recv')
      .map((e) => Buffer.from(e.data, 'base64').toString('latin1'))
      .join('');
    expect(recvAll2).toContain('after the first save');

    // 指令面板也找得到（F4 → 打「錄製」）
    await page.keyboard.press('F4');
    // 面板的輸入框拿到焦點才打字：Modal 掛上去、focus 移過去之前打的字落在終端機的 #t
    // （CI 忙時看得到），查詢變空白，Enter 跑的是空白清單的第一項（打開設定頁）。
    await expect(page.locator('input[name="commandPaletteQuery"]')).toBeFocused();
    const paletteItem = page.locator('[data-palette-item="action:saveDebugRecord"]');
    await page.keyboard.type('錄製');
    await expect(page.locator('input[name="commandPaletteQuery"]')).toHaveValue('錄製');
    await expect(paletteItem).toHaveAttribute('aria-selected', 'true');
    await expect(paletteItem).toContainText(await label(page, 'palette_saveDebugRecord'));
    const [fromPalette] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Enter')]);
    expect(fromPalette.suggestedFilename()).toMatch(/^ptt-debug-.*\.json$/);

    // 兩個都關掉 ⇒ 「⋯」消失、不再錄；重新整理後仍關著（預設開不會把它打開）
    await openAboutTab(page);
    await expect(page.locator('#pref-check-enableBgRecord')).toBeChecked();
    await page.locator('#pref-check-enableBgRecord').uncheck();
    await page.locator('#pref-check-enableRecordButton').uncheck();
    await page.locator('.PrefModal [aria-label="Close"]').click();
    await expect(page.locator('.PrefModal')).toBeHidden();
    await expect(page.locator('#floatTools')).toHaveCount(0);
    await page.reload();
    await waitConnected(page);
    expect(await page.evaluate(() => window.__app.debugRecorder)).toBe(null);
    await expect(page.locator('#debugRecordBtn')).toHaveCount(0);
  });

  test('登入畫面打的帳號密碼不在存下來的檔裡，登入後的按鍵照錄', async ({ page }) => {
    await boot(page, { debugRecord: true });
    // 「請輸入代號：」「請輸入您的密碼：」（Big5），游標停在密碼欄
    await feedRaw(
      page,
      '\x1b[2J\x1b[H\x1b[21;1H\xbd\xd0\xbf\xe9\xa4\x4a\xa5\x4e\xb8\xb9: tester\x1b[22;1H\xbd\xd0\xbf\xe9\xa4\x4a\xb1\x7a\xaa\xba\xb1\x4b\xbd\x58: '
    );
    await waitScreenSettled(page);
    await page.locator('#t').focus();
    await page.keyboard.type('hunter2');
    await page.keyboard.press('Enter');
    await feedRaw(page, '\x1b[2J\x1b[Hlogged in');
    await waitScreenSettled(page);
    await page.keyboard.type('after');

    const save = page.locator('#debugSaveBtn');
    await hoverFloatTools(page);
    const [download] = await Promise.all([page.waitForEvent('download'), save.click()]);
    const json = await readDownload(download);
    const sent = json.events
      .filter((e) => e.dir === 'send')
      .map((e) => Buffer.from(e.data, 'base64').toString('latin1'))
      .join('');
    expect(sent).toContain('xxxxxxx\r');
    expect(sent).toContain('after');
    expect(sent).not.toContain('hunter2');
  });

  // 留言換了樣子（帳號後面不再是冒號）認不出來 ⇒ 記下那一頁；在設定裡存檔、清掉（docs/unknown-screens.md）。
  test('文章裡認不出來的留言留一份：設定裡存檔、按兩下全部清掉', async ({ page }) => {
    await boot(page);
    const comments = [1, 2, 3, 4].map((n) => `reader${n}| hi`.padEnd(66) + `01/09 10:0${n} #${n}`);
    // 「作者 op 看板 Test」「標題 [公告] 改版」「時間 …」「瀏覽 第 1/1 頁 (100%) 目前顯示: 第 01~22 行」（Big5）
    const rows = {
      1: ' \xa7@\xaa\xcc  op (op)                                    \xac\xdd\xaaO  Test',
      2: ' \xbc\xd0\xc3D  [\xa4\xbd\xa7i] \xa7\xef\xaa\xa9',
      3: ' \xae\xc9\xb6\xa1  Fri Jan  8 10:00:00 2027',
      24: '  \xc2s\xc4\xfd \xb2\xc4 1/1 \xad\xb6 (100%)  \xa5\xd8\xabe\xc5\xe3\xa5\xdc: \xb2\xc4 01~22 \xa6\xe6',
    };
    comments.forEach((c, i) => (rows[8 + i] = c));
    await feedRaw(page, '\x1b[H\x1b[2J' + Object.entries(rows).map(([r, s]) => `\x1b[${r};1H${s}`).join(''));
    await waitScreenSettled(page);
    await expect.poll(() => page.evaluate(() => window.__app.unknownScreens.list().length)).toBe(1);

    await openAboutTab(page);
    const list = page.locator('[data-unknown-screens]');
    await expect(list.locator('li')).toHaveCount(1);
    await expect(list.locator('li')).toContainText('Test');
    await list.scrollIntoViewIfNeeded(); // TMP-SHOT
    console.log('SHOT us.jpg ' + (await page.screenshot({ type: 'jpeg', quality: 60 })).toString('base64')); // TMP-SHOT
    const [download] = await Promise.all([page.waitForEvent('download'), list.locator('li button').click()]);
    expect(download.suggestedFilename()).toMatch(/^ptt-unknown-.*\.json$/);
    const json = await readDownload(download);
    expect(json.meta.unknownScreen).toMatchObject({ board: 'Test', rows: 4 });
    expect(Buffer.from(json.events[0].data, 'base64').toString('latin1')).toContain('reader4| hi');

    const clear = page.locator('[data-unknown-screens-clear]');
    await clear.click();
    await expect(clear).toHaveText(await label(page, 'unknownScreens_clearConfirm'));
    await clear.click();
    await expect(list).toHaveAttribute('data-unknown-screens', '0');
    expect(await page.evaluate(() => window.__app.unknownScreens.list())).toEqual([]);
  });
});
