// P61 手機提問選項（src/js/prompt_choices.js、components/MobileToolbar，docs/mobile.md「提問選項」）：
// PTT 問「選一個」時底部導覽上方浮出可點選項，tap ＝替使用者打那個字＋Enter。
// 畫面是 upstream pttbbs 產的（tests/unit/fixtures/ptt_src_screens/*.json）。真觸控 tap。
//
// unit（prompt_choices.test.js、mobile_toolbar.test.jsx）守認法與送鍵；這裡守 unit 摸不到的：
// 真 CSS 下選項面板不蓋住提問那一列（終端機排在面板上方）、真 tap 送出的 byte、開關關掉不出現。
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const {
  bootOffline, feedScreensUntil, feedRaw, waitScreenSettled, LIST_TAKEOVER_OFF,
} = require('../helpers/replay');
const { startCapture, peekCapture, takeCapture } = require('../helpers/capture');
const { waitRectStable } = require('../helpers/layout');

const fx = (name) => require(`../../unit/fixtures/ptt_src_screens/${name}.json`);

// 多數素材從 list 幀起跳：先關列表接管，否則它的預取探針（`\f`）可能落在
// startCapture 之後，讓「恰好送出 X」的斷言偶發紅（見 feedScreensUntil）。
async function feedUntil(page, screens, frameName) {
  await ptt.applyPrefs(page, LIST_TAKEOVER_OFF);
  await feedScreensUntil(page, screens, frameName);
}

// 游標那一列（提問）整列在 App Bar 下緣與選項面板上緣之間、看得到。
async function expectPromptRowVisible(page) {
  await waitRectStable(page, '#mobilePromptChoices');
  const r = await page.evaluate(() => {
    const y = window.__app.buf.cur_y;
    const row = document.querySelector(`#mainContainer [data-row="${y}"]`);
    const p = document.getElementById('mobilePromptChoices').getBoundingClientRect();
    const rr = row.getBoundingClientRect();
    const bar = document.getElementById('mobileAppBar');
    const barBottom = bar ? bar.getBoundingClientRect().bottom : 0;
    return { rowTop: rr.top, rowBottom: rr.bottom, panelTop: p.top, barBottom };
  });
  expect(r.rowTop).toBeGreaterThanOrEqual(r.barBottom - 0.5);
  expect(r.rowBottom).toBeLessThanOrEqual(r.panelTop + 0.5);
}

// 回文對象另外兩條（見下方 describe）：它疊在文章畫面上，文章好讀接不接手要釘死。
const SCENES = [
  { name: '發文種類', screens: 'post_flow', frame: 'post', tap: '3', bytes: '3\r', titleRe: /種類/ },
  { name: '回文對象（好讀關）', screens: 'reply_prompt', frame: 'reply', tap: 'm', bytes: 'm\r', titleRe: /回應至/,
    prefs: { enableEasyReading: false } },
  { name: '編輯器檔案處理', screens: 'editor', frame: 'save-menu', tap: 'a', bytes: 'a\r', titleRe: /確定要儲存檔案嗎/ },
  // 主功能表卡片版面比視窗高（390px 視窗裡提問列落在折疊線下）：提問列本身不保證看得到，
  // 但選項面板的標題就是提問全文，使用者不用捲也知道在問什麼。
  { name: '離站確認', screens: 'goodbye', frame: 'confirm', tap: 'n', bytes: 'n\r', titleRe: /^您確定要離開【.*】嗎$/, rowHidden: true },
];

test.describe('手機提問選項（離線）', () => {
  for (const s of SCENES) {
    test(`${s.name}：選項浮在工具列上方、不蓋提問；tap 送「字＋Enter」`, async ({ page }) => {
      test.setTimeout(60000);
      await bootOffline(page, ptt);
      if (s.prefs) await ptt.applyPrefs(page, s.prefs);
      await feedUntil(page, fx(s.screens), s.frame);
      expect(await page.evaluate(() => !!window.__app.buf.startedEasyReading)).toBe(false);
      const panel = page.locator('#mobilePromptChoices');
      await expect(panel).toBeVisible();
      await expect(panel.locator('.mobilePromptChoicesTitle')).toHaveText(s.titleRe);
      if (!s.rowHidden) await expectPromptRowVisible(page);

      await startCapture(page);
      await panel.locator(`[data-choice="${s.tap}"]`).tap();
      await expect.poll(() => peekCapture(page)).toBe(s.bytes);
      expect(await takeCapture(page)).toBe(s.bytes);
    });
  }

  // 回文提問是 bbs.c#do_generalboardreply 的 getdata(b_lines - 1)：不清屏、直接疊在 pmore
  // 文章畫面上（狀態列也還是「瀏覽 第 1/1 頁」）。文章好讀接手時畫面是累積長頁，那一列
  // 不在裡面 —— 真實操作裡提問一定是使用者按 y／工具列「回文」叫出來的，那一下經
  // onKeyDown 進 functionMode（原生鏡像），提問列才畫得出來。所以這裡照真實順序：
  // 文章幀 settle、確定好讀接手 → 真 tap「回文」→ 才餵提問幀。不按鍵直接餵提問幀
  // 是到不了的狀態（好讀長頁上看不到提問列），不測它。
  test('回文對象（文章好讀已接手）：tap「回文」切原生鏡像，選項不蓋提問；tap 送「字＋Enter」', async ({ page }) => {
    test.setTimeout(60000);
    await bootOffline(page, ptt);
    await ptt.applyPrefs(page, { enableEasyReading: true });
    const screens = fx('reply_prompt');
    const frame = (name) => screens.frames.find((f) => f.name === name).bytes;
    // 好讀只在 settle 的「列表 → 文章」邊界接手（easy_reading.js#_onPageStateSettled）：
    // 列表幀要先自己 settle，不然 prevSettledPageState 不是列表、好讀不開。
    await feedUntil(page, screens, 'list');
    const listIdx = screens.frames.findIndex((f) => f.name === 'list');
    const articleIdx = screens.frames.findIndex((f) => f.name === 'article');
    for (const f of screens.frames.slice(listIdx + 1, articleIdx + 1)) await feedRaw(page, f.bytes);
    await waitScreenSettled(page);
    await expect.poll(() => page.evaluate(() => !!window.__app.buf.startedEasyReading)).toBe(true);

    await startCapture(page);
    await page.locator('[data-key="__reply"]').tap();
    await expect.poll(() => peekCapture(page)).toBe('y');
    expect(await takeCapture(page)).toBe('y');
    expect(await page.evaluate(() => !!window.__app.buf.easyReadingFunctionMode)).toBe(true);

    await feedRaw(page, frame('reply'));
    await waitScreenSettled(page);
    const panel = page.locator('#mobilePromptChoices');
    await expect(panel.locator('.mobilePromptChoicesTitle')).toHaveText(/回應至/);
    await expectPromptRowVisible(page);

    await startCapture(page);
    await panel.locator('[data-choice="m"]').tap();
    await expect.poll(() => peekCapture(page)).toBe('m\r');
    expect(await takeCapture(page)).toBe('m\r');
  });

  // mbbsd/poll.c#b_notes_poll（upstream 26cf84ab）：進板畫面之後問要不要投票。位元組照真 PTT 的畫法
  // （poll_list 清單、getdata(b_lines - 1) 的 4 格反白欄、游標停在欄首），列數跟著終端機。
  // 不讓位（anchor top）：要投什麼寫在最上面的清單，讓位會把它推進 App Bar 後面；面板標題就是提問。
  test('看板投票：投票清單不被推進 App Bar；tap「不要再問」送「s＋Enter」', async ({ page }) => {
    test.setTimeout(60000);
    await bootOffline(page, ptt);
    await ptt.applyPrefs(page, LIST_TAKEOVER_OFF);
    const prompt = '現在可以投票嗎？ (y)投票 (s)不要再問 [N]晚點再說 : ';
    await page.evaluate((p) => {
      const u2b = (str) => {
        let out = '';
        for (const ch of str) {
          const c = ch.charCodeAt(0);
          out += c < 0x80 ? ch
            : String.fromCharCode(window.lib.u2bArray[2 * c]) + String.fromCharCode(window.lib.u2bArray[2 * c + 1]);
        }
        return out;
      };
      const rows = window.__app.buf.rows;
      const promptCols = [...p].reduce((w, ch) => w + (ch.charCodeAt(0) > 0x7f ? 2 : 1), 0);
      window.__app.onData(
        '\x1b[H\x1b[2J' + u2b('本看板正在進行以下投票：') + '\r\n\n' + u2b('(1) Test 板主徵選') + '\r\n' +
        `\x1b[${rows - 1};1H` + u2b(p) + '\x1b[30;47m    \r\n\x1b[m\x1b[K' +
        `\x1b[${rows - 1};${promptCols + 1}H`
      );
    }, prompt);
    await waitScreenSettled(page, { 0: '本看板正在進行以下投票：' });
    const panel = page.locator('#mobilePromptChoices');
    await expect(panel).toBeVisible();
    await expect(panel.locator('.mobilePromptChoicesTitle')).toHaveText('現在可以投票嗎？');
    await expect(panel.locator('.mobilePromptChoice')).toHaveText([/投票/, /不要再問/, /晚點再說/]);
    await waitRectStable(page, '#mobilePromptChoices');
    const r = await page.evaluate(() => {
      const top = (y) => document.querySelector(`#mainContainer [data-row="${y}"]`).getBoundingClientRect();
      const bar = document.getElementById('mobileAppBar');
      return {
        head: top(0).top,
        pollBottom: top(2).bottom,
        barBottom: bar ? bar.getBoundingClientRect().bottom : 0,
        panelTop: document.getElementById('mobilePromptChoices').getBoundingClientRect().top,
      };
    });
    expect(r.head).toBeGreaterThanOrEqual(r.barBottom - 0.5);
    expect(r.pollBottom).toBeLessThanOrEqual(r.panelTop + 0.5);

    await startCapture(page);
    await panel.locator('[data-choice="s"]').tap();
    await expect.poll(() => peekCapture(page)).toBe('s\r');
    expect(await takeCapture(page)).toBe('s\r');
  });

  test('不是選擇題（列表、文章）不出現；開關關掉也不出現', async ({ page }) => {
    test.setTimeout(60000);
    await bootOffline(page, ptt);
    await feedUntil(page, fx('reply_prompt'), 'article');
    await expect(page.locator('#mobileToolbar')).toBeVisible();
    await expect(page.locator('#mobilePromptChoices')).toHaveCount(0);
    // P61 關掉時這題退成 P62 的「開鍵盤輸入」，三個都關才完全不出現。
    await ptt.applyPrefs(page, { mobilePromptChoices: false, mobilePromptKeyboard: false });
    await feedUntil(page, fx('goodbye'), 'confirm');
    await expect(page.locator('#mobilePromptChoices')).toHaveCount(0);
  });
});

// P62／P63：同一個面板（prompt_choices.js#promptPanelFromBuf）。
test.describe('手機開鍵盤輸入／繼續（離線）', () => {
  test('打字欄（搜尋標題）：「開鍵盤輸入」只叫鍵盤、一個 byte 都不送，鍵盤開著面板收起；「取消」送 ^C', async ({ page }) => {
    test.setTimeout(60000);
    await bootOffline(page, ptt);
    await feedUntil(page, fx('search_prompts'), 'title');
    const panel = page.locator('#mobilePromptChoices');
    await expect(panel.locator('.mobilePromptChoicesTitle')).toHaveText('搜尋標題:');
    await expectPromptRowVisible(page);

    await startCapture(page);
    await panel.locator('[data-choice="keyboard"]').tap();
    await expect.poll(() => page.evaluate(() => !!window.__app.softKeyboard)).toBe(true);
    await expect(panel).toHaveCount(0);
    expect(await takeCapture(page)).toBe('');

    // 收起鍵盤（按鍵面板裡的鍵盤鈕，再收起按鍵面板）⇒ 面板回來；取消送 ^C、不補 Enter。
    await page.locator('[data-key="__keys"]').tap();
    await page.locator('[data-key="__keyboard"]').tap();
    await expect.poll(() => page.evaluate(() => !!window.__app.softKeyboard)).toBe(false);
    await page.locator('[data-key="__keys"]').tap();
    await expect(panel).toBeVisible();
    await startCapture(page);
    await panel.locator('[data-choice="Ctrl-C"]').tap();
    await expect.poll(() => peekCapture(page)).toBe('\x03');
    expect(await takeCapture(page)).toBe('\x03');
  });

  test('請按任意鍵繼續：「繼續」浮在工具列上方、不蓋橫幅；tap 送空白、不補 Enter', async ({ page }) => {
    test.setTimeout(60000);
    await bootOffline(page, ptt);
    await feedUntil(page, fx('aid_miss'), 'not-found');
    const panel = page.locator('#mobilePromptChoices');
    await expect(panel.locator('.mobilePromptChoicesTitle')).toHaveText('請按任意鍵繼續');
    await expectPromptRowVisible(page);
    await startCapture(page);
    await panel.locator('[data-choice="Space"]').tap();
    await expect.poll(() => peekCapture(page)).toBe(' ');
    expect(await takeCapture(page)).toBe(' ');
  });

  test('整頁通知（限速中）：「繼續」不讓位，通知的標題與理由不被推進 App Bar 後面', async ({ page }) => {
    test.setTimeout(60000);
    await bootOffline(page, ptt);
    await feedUntil(page, fx('activity_slow'), 'read-slow');
    const panel = page.locator('#mobilePromptChoices');
    await expect(panel.locator('[data-choice="Space"]')).toBeVisible();
    await waitRectStable(page, '#mobilePromptChoices');
    await waitRectStable(page, '#mainContainer [data-row="0"]');
    const r = await page.evaluate(() => {
      const top = (y) => document.querySelector(`#mainContainer [data-row="${y}"]`).getBoundingClientRect();
      return {
        row0: top(0).top,
        row1Bottom: top(1).bottom,
        barBottom: document.getElementById('mobileAppBar').getBoundingClientRect().bottom,
        panelTop: document.getElementById('mobilePromptChoices').getBoundingClientRect().top,
        text: window.__app.buf.getRowText(0, 0, 80),
      };
    });
    expect(r.text).toContain('限速中');
    expect(r.row0).toBeGreaterThanOrEqual(r.barBottom - 0.5);
    expect(r.row1Bottom).toBeLessThanOrEqual(r.panelTop + 0.5);
    // 「限速中」標在 App Bar 裡、標題左邊（docs/activity-slow.md）：不壓標題、不佔終端機；點開看得到理由。
    const chip = page.locator('#mobileAppBar .activitySlowChip');
    await expect(chip).toHaveText('限速中');
    const bar = await page.locator('#mobileAppBar').boundingBox();
    const box = await chip.boundingBox();
    const title = await page.locator('.mobileAppBarText').boundingBox();
    expect(box.y).toBeGreaterThanOrEqual(bar.y);
    expect(box.y + box.height).toBeLessThanOrEqual(bar.y + bar.height);
    expect(box.x + box.width).toBeLessThanOrEqual(title.x);
    await chip.tap();
    const card = page.locator('.activitySlowCard');
    await expect(card).toContainText('placeholder slow reason from activity.svc');
    await card.locator('[data-slow-clear]').tap();
    await expect(chip).toHaveCount(0);
  });

  test('開關關掉不出現', async ({ page }) => {
    test.setTimeout(60000);
    await bootOffline(page, ptt);
    await ptt.applyPrefs(page, { mobilePromptKeyboard: false, mobileAnyKeyContinue: false });
    await feedUntil(page, fx('search_prompts'), 'title');
    await expect(page.locator('#mobileToolbar')).toBeVisible();
    await expect(page.locator('#mobilePromptChoices')).toHaveCount(0);
    await feedUntil(page, fx('aid_miss'), 'not-found');
    await expect(page.locator('#mobilePromptChoices')).toHaveCount(0);
  });
});
