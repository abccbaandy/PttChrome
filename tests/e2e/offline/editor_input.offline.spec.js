// 編輯器輸入框（P27，js/editor_input.js、docs/editor-input.md）—— 真瀏覽器、真滑鼠、真鍵盤。
// 編輯器畫面取自 upstream pttbbs 原始碼實際產生的畫面（tests/unit/fixtures/ptt_src_screens/
// editor.json，tools/ptt-src-screens 的 `editor` 場景：看板列表按 E 進編輯器）。
// unit（editor_input.test.js）釘死出現條件、濾字、不在編輯器不送；這裡守 unit 碰不到的：
//   - 編輯器畫面右下角真的出現「輸入框」鈕，真滑鼠點開 ⇒ 對話框收鍵盤（打字不漏給 PTT）
//   - 打一段（含換行）按「插入」⇒ 整段走貼上漏斗送出（換行＝Enter），框收起
//   - 框開著時斷線再按「插入」⇒ 框與字都留著，寫明連線已中斷
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const { bootOffline, feedScreensUntil, waitConnected, LIST_TAKEOVER_OFF } = require('../helpers/replay');
const { waitRectStable } = require('../helpers/layout');
const { startCapture, peekCapture, takeCapture } = require('../helpers/capture');
const screens = require('../../unit/fixtures/ptt_src_screens/editor.json');

const CHIP = '#editorInputChip';

// 場景在編輯器之後還有 ^X「檔案處理」那一幀：只餵到編輯器畫面為止。
// 素材從 list 幀起跳：先關列表接管，否則它的預取探針 `\f` 會落在 startCapture
// 之後被當成「打字漏給 PTT」（見 feedScreensUntil）。
async function enterEditor(page) {
  await ptt.applyPrefs(page, LIST_TAKEOVER_OFF);
  await feedScreensUntil(page, screens, 'edit');
  await page.waitForFunction(() => window.__app.buf.pageState === 6);
}

test.describe('編輯器輸入框（離線）', () => {
  test('編輯器：右下角「輸入框」→ 打字（不漏給 PTT）→ 插入 ⇒ 整段送進編輯器', async ({ page }) => {
    test.setTimeout(60000);
    await bootOffline(page, ptt);
    await expect(page.locator(CHIP)).toHaveCount(0);
    await enterEditor(page);
    await expect(page.locator(CHIP)).toBeVisible();

    await startCapture(page);
    const r = await waitRectStable(page, CHIP);
    await page.mouse.click(r.left + r.width / 2, r.top + r.height / 2);
    const box = page.locator('textarea[name="editorInputText"]');
    await expect(box).toBeVisible();
    await expect(box).toBeFocused();
    await page.keyboard.type('hello');
    await page.keyboard.press('Enter');
    await page.keyboard.type('world');
    // 打字只進文字框：對話框開著時終端機不收鍵盤（modalShown）
    expect(await peekCapture(page)).toBe('');
    expect(await page.evaluate(() => window.__app.modalShown)).toBe(true);

    const insert = page.getByRole('button', { name: await page.evaluate(() => window.__i18n('editorInput_insert')) });
    const b = await insert.boundingBox();
    await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
    await expect.poll(() => peekCapture(page)).toContain('world');
    expect(await takeCapture(page)).toBe('hello\rworld');
    await expect(box).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => window.__app.modalShown)).toBe(false);
  });

  test('框開著時斷線 ⇒ 按「插入」字不會不見，框裡寫明沒有送出', async ({ page }) => {
    test.setTimeout(60000);
    await bootOffline(page, ptt);
    await enterEditor(page);
    const r = await waitRectStable(page, CHIP);
    await page.mouse.click(r.left + r.width / 2, r.top + r.height / 2);
    const box = page.locator('textarea[name="editorInputText"]');
    await expect(box).toBeFocused();
    await page.keyboard.type('hello');

    await page.evaluate(() => window.__stubWS.close());
    await expect.poll(() => page.evaluate(() => window.__app.isConnected())).toBe(false);
    await expect(box).toHaveValue('hello');
    await box.focus();
    await page.keyboard.press('Control+Enter');
    await expect(
      page.getByText(await page.evaluate(() => window.__i18n('editorInput_disconnected')))
    ).toBeVisible();
    await expect(box).toHaveValue('hello');
  });

  test('打到一半重新整理網頁 ⇒ 再打開框，字還在；插入之後就不再帶回', async ({ page }) => {
    test.setTimeout(60000);
    const openBox = async () => {
      const r = await waitRectStable(page, CHIP);
      await page.mouse.click(r.left + r.width / 2, r.top + r.height / 2);
      const box = page.locator('textarea[name="editorInputText"]');
      await expect(box).toBeFocused();
      return box;
    };
    const note = page.getByTestId('editorInputDraftNote');
    await bootOffline(page, ptt);
    await enterEditor(page);
    await openBox();
    await expect(note).toHaveCount(0);
    await page.keyboard.type('half');
    await page.keyboard.press('Enter');
    await page.keyboard.type('done');

    await page.reload();
    await waitConnected(page);
    await enterEditor(page);
    const box = await openBox();
    await expect(box).toHaveValue('half\ndone');
    await expect(note).toBeVisible();
    await startCapture(page);
    await page.keyboard.press('Control+Enter');
    await expect.poll(() => peekCapture(page)).toBe('half\rdone');

    await expect(box).toHaveCount(0);
    await expect(await openBox()).toHaveValue('');
    await expect(note).toHaveCount(0);
  });

  test('功能開關關掉 ⇒ 編輯器畫面也沒有鈕', async ({ page }) => {
    await bootOffline(page, ptt);
    await ptt.applyPrefs(page, { enableEditorInput: false });
    await enterEditor(page);
    // 柵欄：同一幀的其他浮層判斷都已跑過（screenSettled）再判「沒有」
    await page.waitForFunction(() => !window.__app.buf.timerUpdate && !window.__app.buf._settleTimer);
    await expect(page.locator(CHIP)).toHaveCount(0);
  });
});
