// 連自己架的 PTT（docs/ptt-test-site.md「走遍手機畫面」）：手機版面（Pixel 7 的視窗與觸控，同 offline-mobile，
// 高度用原生的）從主功能表走過選單、看板列表、文章、詢問框，在每個畫面：
//   - 輕點一片格點：空白處不可以偷送鍵，PTT 在問時只可以取消；看起來能點的（按鈕、卡片、列）要有反應；
//   - 底部工具列與上方列的按鈕不互相蓋住、不超出畫面，按了有反應。會離站、發文、刪除的只走到詢問框，不按完。
// 判準在 helpers/walk_rules.js；沒有滑鼠指標可看，「能不能點」從看得到的東西判斷。
const { test, devices } = require('@playwright/test');
const { tapTarget, judgeTap, edgePagingTap, judgeButtonLayout, waitsAnyKey } = require('../helpers/walk_rules');
const { tapAt, nextSingleClick } = require('../helpers/real_input');
const { bottomOverlayViolations } = require('../helpers/overlay_guard');
const { createWalk, mainMenu, lastRow } = require('../helpers/walk_driver');
const { walkComments } = require('../helpers/walk_comments');

test.use({ ...devices['Pixel 7'] });

const TITLE = '走遍手機畫面';
// 格點：終端機看得到的範圍裡，橫的三處、直的七處。
const XS = [0.06, 0.5, 0.94];
const YS = [0.02, 0.18, 0.34, 0.5, 0.66, 0.82, 0.98];
// 一個畫面裡，看起來能點的最多點幾種。
const TARGETS_PER_SCREEN = 2;

test(`${TITLE}：輕點空白不偷送鍵、按鈕點得到有反應、不替你回答`, async ({ page }) => {
  const w = createWalk(page, TITLE, {
    // 使用者平常看到的樣子：autoLoginBoot 關掉的浮層開回來。
    prefs: { enableCommentBar: true, enableNextArticleCard: true },
  });
  test.setTimeout(w.timeoutMs);

  const shot = (name) =>
    page.screenshot({ path: `test-results/test-site-shots/mobile-${name}.jpg`, type: 'jpeg', quality: 50, scale: 'css' });
  const sameScreen = (first, s) => s.ps === first.ps && (s.question == null) === (first.question == null);

  // 手指底下是什麼（終端機以外的東西回 null）。
  const underFinger = (x, y) =>
    page.evaluate(
      ({ x, y }) => {
        const el = document.elementFromPoint(x, y);
        if (!el || !el.closest('.main')) return null;
        const link = el.closest('a');
        if (link && /^https?:/.test(link.getAttribute('href') || '')) return null; // 外部連結會開新分頁
        // 手指比滑鼠粗：旁邊 12px 內就有連結或按鈕的地方，瀏覽器會把這一下算給它，不拿來當空白處。
        const CONTROL = 'a, button, input, textarea, select, [role="button"]';
        const near = [-12, 0, 12].some((dx) =>
          [-12, 0, 12].some((dy) => {
            const n = document.elementFromPoint(x + dx, y + dy);
            return n && n.closest('.main') && n.closest(CONTROL);
          }),
        );
        if (near && !el.closest(CONTROL)) return null;
        const text = (n) => (n ? (n.getAttribute('aria-label') || n.textContent).trim().slice(0, 20) || n.tagName : null);
        const card = el.closest('.listCard, [data-menu-row]');
        return {
          control: text(el.closest(CONTROL)),
          card: text(card),
          blankCard: !!card && (card.hasAttribute('data-list-blank') || !/\S/.test(card.textContent)),
          rowText: el.closest('.mobileReflow') ? null : (el.closest('[type="bbsrow"]') || el).textContent,
          grid: !el.closest('.mobileReflow, .mobileMenu, .listBodyView'),
        };
      },
      { x, y },
    );

  const tapAndJudge = async (x, y, target) => {
    const r = await w.act(async () => {
      await tapAt(page, x, y, { settled: nextSingleClick });
      if (target) await w.settle();
      else await page.waitForTimeout(120); // 只等 click 送到、我們自己的 handler 跑完，沒有要等的事件
    });
    const problem = judgeTap({
      target,
      question: r.before.question,
      anyKey: waitsAnyKey(lastRow(r.before)),
      sends: r.sent,
      // 卡片點了要打開：只有底色移過去不算。
      reacted: r.changed || (r.dom > 0 && !/^卡片/.test(target || '')),
    });
    return { ...r, problem };
  };
  // 抓到的先重新走進來，看它會不會自己送，再做一次；兩次都一樣才算。
  const retry = async (path, at, first, reopen, again, hit) => {
    await reopen();
    if (!sameScreen(first, await w.snapshot())) return;
    const own = await w.quiet();
    const r = await again();
    if (r && r.problem && !own) w.problems.push({ path, at, ...r });
    else w.notReproduced(path, at, hit, own);
  };

  const probeTaps = async (path, reopen, first, report) => {
    const area = await page.evaluate(() => {
      const box = (sel) => document.querySelector(sel).getBoundingClientRect();
      const top = Math.max(box('.main').top, box('#mobileAppBar').bottom);
      const bottom = Math.min(box('.main').bottom, box('#mobileToolbar').top);
      return { top, height: bottom - top, width: innerWidth };
    });
    const seen = new Set();
    // 點空白就會取消的畫面，每點一下都要重新走進來 ⇒ 只點七處（每列一處，左中右輪流）。
    const few = first.question != null || waitsAnyKey(lastRow(first));
    for (const [j, fy] of YS.entries())
      for (const [i, fx] of XS.entries()) {
        if (few && i !== j % XS.length) continue;
        const x = area.width * fx;
        const y = area.top + area.height * fy;
        const under = await underFinger(x, y);
        if (!under) continue;
        const now = await w.snapshot();
        const target = tapTarget({ ...under, question: now.question, pager: /瀏覽 +第/.test(lastRow(now)) });
        const kind = target && (/^(按鈕|卡片)/.exec(target) || ['列'])[0];
        if (target && (seen.has(kind) || seen.size >= TARGETS_PER_SCREEN)) continue;
        if (target) seen.add(kind);
        ++report.points;
        const at = `輕點 ${Math.round(x)},${Math.round(y)}${target ? ` ${target}` : ''}`;
        const hit = await tapAndJudge(x, y, target);
        if (target || hit.sent.length) report.tapped.push(`${target || '空白'}→${JSON.stringify(hit.sent.join(''))}`);
        const paging = hit.problem && !target && edgePagingTap({ grid: under.grid, question: now.question, sends: hit.sent });
        if (hit.problem && !paging) await retry(path, at, first, reopen, () => tapAndJudge(x, y, target), hit);
        if (hit.changed || hit.sent.length || hit.problem || target) {
          if (w.timeUp()) return;
          await reopen();
          if (!sameScreen(first, await w.snapshot())) return; // 回不到同一個畫面
        }
      }
  };

  // 看得到的按鈕。
  const BARS = '#mobileToolbar .mobileToolbarBar button, #mobileAppBar button';
  const PANELS = '#mobileKeypad button, #mobilePromptChoices button';
  const buttons = (sel) =>
    page.evaluate((sel) => {
      return [...document.querySelectorAll(sel)]
        .filter((b) => b.getClientRects().length)
        .map((b) => {
          const r = b.getBoundingClientRect();
          const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return {
            key: b.getAttribute('data-key'),
            label: b.getAttribute('aria-label') || b.textContent.trim(),
            disabled: b.disabled,
            rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom },
            hit: !!top && b.contains(top),
          };
        });
    }, sel);
  // 量兩次，兩次都有的才算（面板的收合動畫剛好還沒跑完就只會有一次）。
  const checkTwice = async (path, at, look) => {
    const first = await look();
    if (!first.length) return;
    await w.quiet();
    const again = await look();
    const s = await w.snapshot();
    for (const problem of first)
      if (again.includes(problem)) w.problems.push({ path, at, problem, before: s, after: s });
      else w.notReproduced(path, at, { problem, before: s }, '');
  };
  const checkLayout = (path, at) =>
    checkTwice(path, at, async () => judgeButtonLayout(await buttons(`${BARS}, ${PANELS}`), page.viewportSize()));
  const pressButton = async (key) => {
    const b = (await buttons(BARS)).find((o) => o.key === key);
    if (!b || b.disabled) return null;
    const r = await w.act(async () => {
      await tapAt(page, (b.rect.left + b.rect.right) / 2, (b.rect.top + b.rect.bottom) / 2, { settled: nextSingleClick });
      await w.settle();
    });
    return { ...r, problem: judgeTap({ target: `按鈕「${b.label}」`, sends: r.sent, reacted: r.changed || r.dom > 0 }) };
  };
  const probeBars = async (path, reopen, first, report) => {
    for (const b of (await buttons(BARS)).filter((o) => !o.disabled)) {
      if (w.timeUp()) return;
      const hit = await pressButton(b.key);
      if (!hit) continue; // 這時停用了（例：重整剛按過在倒數）
      report.pressed.push(`${b.label}→${JSON.stringify(hit.sent.join(''))}@${w.elapsed()}`);
      if (b.key === '__keys') {
        await checkLayout(path, '按鍵面板開著');
        await pressButton(b.key); // 收起來
      }
      if (hit.problem) await retry(path, `按「${b.label}」`, first, reopen, () => pressButton(b.key), hit);
      await reopen();
      if (!sameScreen(first, await w.snapshot())) return;
    }
  };

  const visit = async (path, open, { bars, name } = {}) => {
    if (w.timeUp()) return;
    await open();
    const first = await w.snapshot();
    if (mainMenu(first) && first.question == null && path !== '主功能表') return; // 沒打開
    const report = { path, at: w.elapsed(), ps: first.ps, question: first.question, points: 0, tapped: [], pressed: [] };
    w.screens.push(report);
    if (name) await shot(name);
    await checkLayout(path, '打開時');
    if (bars) await probeBars(path, open, first, report);
    await probeTaps(path, open, first, report);
  };
  const key = (open, k) => async () => {
    await open();
    await w.press(k);
  };

  await w.run(async () => {
    const article = () => w.article({ first: true });
    await visit('主功能表', w.home, { bars: true, name: '1-menu' });
    await visit('文章列表', w.list, { bars: true, name: '2-list' });
    await visit('文章', article, { bars: true, name: '3-article' });
    if (!w.timeUp()) {
      await article();
      await checkTwice('文章', '捲到底', () => bottomOverlayViolations(page));
    }
    await visit('文章（留言區）', () => w.comments());
    await walkComments(w, page, { mobile: true });
    await visit('文章列表 按 Control+p', key(w.list, 'Control+p'), { name: '4-ask' });
    await visit('文章列表 按 b', key(w.list, 'b'));
    await visit('文章列表 按 y', key(w.list, 'y'));
    await visit('(G)oodbye', () => w.menu('G'));
    await visit('(F)avorite', () => w.menu('F'), { bars: true });
    await visit('(U)ser', () => w.menu('U'), { bars: true });
    await visit('(M)ail', () => w.menu('M'));
    await visit('(M)ail／(S)end', () => w.menu('M', 'S'));
    await visit('文章 按 y', key(article, 'y'));
    await visit('文章 按 :', key(article, ':'));
    await visit('文章列表 按 v', key(w.list, 'v'));
  });
});
