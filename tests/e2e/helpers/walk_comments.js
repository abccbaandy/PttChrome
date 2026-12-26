// 測試站「走遍」裡的留言操作（docs/ptt-test-site.md「留言」），電腦與手機共用。
// 除了「下一篇」，這些都只動網頁自己的畫面：每一步都要有反應，而且一個 byte 都不可以送給 PTT。
const { expect } = require('@playwright/test');
const { judgeCommentRows } = require('./walk_rules');
const { SEED, readCommentRows, countBy, menuItem } = require('./site_comments');
const { rightClickElement } = require('./real_input');
const { waitDialogSettled } = require('./layout');

const row = (floor, more = '') => `#mainContainer [type="bbsrow"][data-pusher-floor="${floor}"]${more}`;
const chip = (key) => `#commentFilterBar [data-filter="${key}"]`;
const floorOf = (user, text) => SEED.comments.findIndex((c) => c.user === user && c.text.includes(text)) + 1;

async function walkComments(w, page, { mobile = false } = {}) {
  if (w.timeUp()) return;
  const path = '留言區';
  const report = { path, at: w.elapsed(), steps: [] };
  w.screens.push(report);
  const press = (target) => {
    const at = (typeof target === 'string' ? page.locator(target) : target).first();
    return mobile ? at.tap({ timeout: 5000 }) : at.click({ timeout: 5000 });
  };

  // 看得到的留言列的版面，加上整頁有沒有變成要左右捲。
  const layout = async (opts) => {
    const wide = await page.evaluate(() => {
      const m = document.querySelector('.main');
      return m.scrollWidth - m.clientWidth;
    });
    const problems = judgeCommentRows(await readCommentRows(page, { inView: true }), page.viewportSize(), opts);
    return wide > 1 ? [`內容比畫面寬 ${wide}px`, ...problems] : problems;
  };

  // 做一步。run 丟的錯（該出現的沒出現）也算問題，接著走下一步。
  const step = async (at, run, { sends = /^$/, whole = true } = {}) => {
    if (w.timeUp()) return;
    let error = null;
    const r = await w.act(async () => {
      try {
        await run();
      } catch (e) {
        error = String(e.message || e).split('\n').slice(0, 6).join(' ');
      }
      await w.settle();
    });
    const sent = r.sent.join('').replace(/\f/g, ''); // 重畫不算動作
    const found = [];
    if (error) found.push(error);
    if (!sends.test(sent)) found.push(`送出了 ${JSON.stringify(sent)}`);
    if (!r.changed && !r.dom) found.push('沒有反應');
    if (whole != null) found.push(...(await layout({ whole })));
    found.forEach((problem) => w.problems.push({ path, at, problem, before: r.before, after: r.after }));
    report.steps.push(`${at}@${w.elapsed()}`);
  };
  const shot = (name) =>
    page.screenshot({ path: `test-results/test-site-shots/comments-${mobile ? 'mobile' : 'desktop'}${name}.jpg`, type: 'jpeg', quality: 55, scale: 'css' });

  await w.comments();
  await shot('');
  await step('往下翻完', async () => {
    for (let i = 0; i < 12; i++) {
      const at = await page.evaluate(() => document.querySelector('.main').scrollTop);
      await w.press('PageDown');
      const problems = await layout();
      if (problems.length) throw new Error(problems.join('；'));
      if ((await page.evaluate(() => document.querySelector('.main').scrollTop)) === at) return;
    }
  });

  // 選單開在多行留言的第二行（那一列上沒有帳號）。
  const many = floorOf('dave', '第八項');
  const openMenu = async () => {
    await rightClickElement(page, row(many, '[data-pusher-cont]'));
    await expect(await menuItem(page, 'filterCommentOp')).toBeVisible({ timeout: 5000 });
    const outside = await page.evaluate(() =>
      [...document.querySelectorAll('.DropdownMenu, [data-cmenu]')]
        .map((el) => [el.getAttribute('data-cmenu') || '整張', el.getBoundingClientRect()])
        .filter(([, r]) => r.left < -1 || r.right > innerWidth + 1 || r.top < -1 || r.bottom > innerHeight + 1)
        .map(([key, r]) => `${key} ${[r.left, r.top, r.right, r.bottom].map(Math.round)}`),
    );
    if (outside.length) throw new Error(`選單超出畫面：${outside}`);
  };
  await step('留言選單', openMenu);
  await shot('-menu');
  await step('只看原 PO', async () => {
    await press(await menuItem(page, 'filterCommentOp'));
    const n = countBy(SEED.author);
    await expect(page.locator(`${chip('op')} .commentFilterChipCount`)).toHaveText(String(n), { timeout: 5000 });
    const heads = (await readCommentRows(page)).filter((r) => !r.cont);
    if (heads.length !== n || heads.some((r) => r.pusher !== SEED.author))
      throw new Error(`鈕上寫 ${n} 則，看得到的是 ${heads.map((r) => `#${r.floor} ${r.pusher}`)}`);
  }, { whole: false });
  const SKIP = '#mainContainer .commentFilterSkip';
  await step('展開「略過 N 則」', async () => {
    await press(SKIP);
    await expect(page.locator(SKIP).first()).toHaveAttribute('aria-expanded', 'true', { timeout: 5000 });
  }, { whole: false });
  await step('收起「略過 N 則」', async () => {
    await press(SKIP);
    await expect(page.locator(SKIP).first()).toHaveAttribute('aria-expanded', 'false', { timeout: 5000 });
  }, { whole: false });
  await step('全部', async () => {
    await press(chip('all'));
    await expect(page.locator('#commentFilterBar')).toHaveCount(0, { timeout: 5000 });
  });

  const from = floorOf('amy', '>>1 ');
  await step('點 >>1', async () => {
    await press(`${row(from)} .floorRef`);
    await expect(page.locator('#floorBackButton')).toContainText(`#${from}`, { timeout: 5000 });
    await expect(page.locator(row(1))).toBeInViewport();
  });
  await step('回到剛才的位置', async () => {
    await press('#floorBackButton');
    await expect(page.locator('#floorBackButton')).toHaveCount(0, { timeout: 5000 });
    await expect(page.locator(row(from))).toBeInViewport();
  });

  if (!mobile) return;
  const PAGE = '[data-key="__selectTextPage"]';
  await step('選取文字頁', async () => {
    await openMenu();
    await press(page.locator('[data-cmenu="selectText"]'));
    await waitDialogSettled(page, PAGE);
    await expect(page.locator(PAGE)).toContainText('戴夫的清單第八項');
    await press('[data-key="__selectTextClose"]');
    await expect(page.locator(PAGE)).toHaveCount(0, { timeout: 5000 });
  });
  await step('下一篇', async () => {
    await press('#nextArticleCard');
    await expect(page.locator('#mainContainer')).toContainText('這是第 2 篇測試文章的內文', { timeout: 15000 });
  }, { sends: /^\x1b\[D3\r\r/, whole: null });
}

module.exports = { walkComments };
