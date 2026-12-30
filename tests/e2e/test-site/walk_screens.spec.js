// 連自己架的 PTT（docs/ptt-test-site.md「走遍每個畫面」）：從主功能表逐一打開每個選單、列表、文章、詢問框，
// 在每個畫面的一片格點上移動、點擊，對使用者看得到的事：
//   - 看起來不能點的地方，點了不可以送鍵；看起來能點的，點了要有反應；
//   - PTT 在問問題時，點空白只可以取消，不可以替使用者回答。
// 判準在 helpers/walk_rules.js，走法在 helpers/walk_driver.js。抓到的每一筆都印畫面與重現步驟。
// 手機版面見 walk_mobile.spec.js，逐鍵見 walk_keys.spec.js。
const { test, expect } = require('@playwright/test');
const { judgeClick, looksClickable, screenKey, repeatShare } = require('../helpers/walk_rules');
const { nextSingleClick } = require('../helpers/real_input');
const { createWalk, mainMenu, menuItems } = require('../helpers/walk_driver');

// 一個畫面裡，看起來能點的最多點幾種（點完要重新走進來）。
const CLICKS_PER_SCREEN = 3;
// 格點：橫的五處、直的十列（80×24 的格子中心）。
const COLS = [3, 14, 34, 54, 76];
const ROWS = [0, 2, 3, 6, 10, 14, 18, 21, 22, 23];
// 詢問框、選單：點疏一點，才走得完。
const FEW_COLS = [3, 34, 76];
const FEW_ROWS = [0, 3, 10, 18, 22, 23];
// 主功能表的 (G)oodbye 會離站。
const SKIP_MENU = new Set(['G']);
// 看板文章列表上會開出畫面或詢問框的鍵；文章裡的同理。只看畫面，不把任何一步做完。
const LIST_KEYS = ['Control+p', 'X', 'y', '/', '?', 'a', 'Z', '#', 'z', 'b', 'i', 'h', 'v', 'Q', 'F', 't', 'Tab', 'E', 'd', 'm', 'Control+z', 'u'];
const ARTICLE_KEYS = ['/', 'o', ':', 'F', 'b', 'Control+z', 'r'];
// 同上，放在「選單」那格走：兩格的時間才差不多。
const ARTICLE_ASK_KEYS = ['X', 'y', 'h', 'Q', '%'];

for (const part of ['看板', '選單'])
  test(`走遍每個畫面（${part}）：不偷送鍵、能點的有反應、不替你回答`, async ({ page }) => {
    const w = createWalk(page, `走遍每個畫面（${part}）`);
    test.setTimeout(w.timeoutMs);

    const walked = new Map(); // screenKey → { clicks: 點過幾種, times: 走到幾次 }，只記點得比較疏的那些
    // 在這個畫面上移動、點擊。reopen：重新走進來。
    // few：只點疏的那幾點。
    const probe = async (path, reopen, few) => {
      const first = await w.snapshot();
      const report = { path, at: w.elapsed(), ps: first.ps, question: first.question, points: 0, clicked: [] };
      w.screens.push(report);
      let clicks = 0;
      const key = screenKey(first, await page.evaluate(() => window.__app.buf.listRenderMode));
      const before = few && !w.full && walked.get(key);
      const share = before && repeatShare(before.times++, before.clicks, FEW_ROWS.length);
      if (share) report.repeat = before.times;
      const seen = new Set();
      const box = await page.evaluate(() => {
        const r = document.querySelector('#mainContainer').getBoundingClientRect();
        const m = document.querySelector('.main').getBoundingClientRect();
        return { left: r.left, width: window.__app.view.chw * window.__app.buf.cols, top: m.top, height: m.height };
      });
      // 點一下，照 at（點之前的指標、連結）判。
      const clickAndJudge = async (x, y, at, clickable) => {
        await nextSingleClick(page); // 350ms 內的第二下 app 當成雙擊、不送鍵，連著點就測不到東西
        const r = await w.act(async () => {
          const clicks = await w.clicks();
          await page.mouse.click(x, y);
          if (clickable) await w.settle();
          else await w.clicked(clicks);
        });
        const problem = judgeClick({
          cursor: at.cursor,
          link: at.link,
          question: r.before.question,
          sends: r.sent,
          reacted: r.dom > 0 || r.changed,
          atEdge: at.atEdge,
        });
        return { ...r, sent: r.sent.join(''), problem };
      };
      const sameScreen = (s) => s.ps === first.ps && (s.question == null) === (first.question == null);
      for (const row of few ? FEW_ROWS : ROWS)
        for (const col of few ? FEW_COLS : COLS) {
          const x = box.left + (box.width * (col + 0.5)) / 80;
          const y = box.top + (box.height * (row + 0.5)) / 24;
          await page.mouse.move(x, y);
          const at = await page.evaluate(
            ({ x, y }) => {
              const el = document.elementFromPoint(x, y);
              if (!el || !el.closest('.main')) return null;
              if (el.closest('button, input, textarea, select')) return null;
              const a = el.closest('a');
              if (a && /^https?:/.test(a.getAttribute('href') || '')) return null; // 外部連結會開新分頁
              // 手指底下捲得動的那一層已經在頭／尾（整頁都看得到＝both）。
              let atEdge = 'both';
              for (let n = el; n; n = n.classList.contains('main') ? null : n.parentElement) {
                if (n.scrollHeight <= n.clientHeight + 1 || !/auto|scroll/.test(getComputedStyle(n).overflowY)) continue;
                atEdge = n.scrollTop <= 1 ? 'top' : n.scrollTop + n.clientHeight >= n.scrollHeight - 1 ? 'bottom' : null;
                break;
              }
              return { cursor: getComputedStyle(el).cursor, link: a ? a.textContent.trim() || 'a' : null, atEdge };
            },
            { x, y },
          );
          if (!at) continue;
          ++report.points;
          const clickable = !!at.link || looksClickable(at.cursor);
          const kind = clickable ? `${at.link || ''}|${at.cursor.slice(0, 60)}` : 'none';
          if (clickable && (seen.has(kind) || clicks >= CLICKS_PER_SCREEN)) continue;
          if (clickable) seen.add(kind);
          if (share && (clickable ? seen.size - 1 !== share.kind : row !== FEW_ROWS[share.row])) continue;

          const hit = await clickAndJudge(x, y, at, clickable);
          if (clickable) report.clicked.push(`${at.link || at.cursor.slice(0, 7)}→${JSON.stringify(hit.sent)}`);
          if (hit.problem) {
            // 列表會自己在背景抓頁，剛好撞上就不是這一下造成的 ⇒ 重新走進來，先什麼都不點看它會不會自己送，
            // 再點一次；兩次都一樣才算。
            await reopen();
            if (!sameScreen(await w.snapshot())) return;
            await page.mouse.move(x, y);
            const own = await w.quiet();
            const again = await clickAndJudge(x, y, at, clickable);
            if (again.problem && !own)
              w.problems.push({ path, at: `第 ${row} 列第 ${col} 欄`, problem: again.problem, before: again.before, after: again.after });
            else w.notReproduced(path, `第 ${row} 列第 ${col} 欄`, hit, own);
          }
          if (hit.changed || hit.sent || hit.problem || clickable) {
            if (clickable) ++clicks;
            if (w.timeUp()) return;
            await reopen();
            if (!sameScreen(await w.snapshot())) return; // 回不到同一個畫面
          }
        }
    };
    const visit = async (path, open, few) => {
      const count = w.screens.length;
      if (w.timeUp()) return false;
      await open();
      const s = await w.snapshot();
      if (mainMenu(s) && s.question == null && path !== '主功能表') return false; // 沒打開
      const key = screenKey(s, await page.evaluate(() => window.__app.buf.listRenderMode));
      await probe(path, open, few);
      const { points, clicked } = w.screens[count];
      if (few && points && !walked.has(key)) walked.set(key, { clicks: clicked.length, times: 1 });
      return true;
    };

    const walkArticleKeys = async (keys) => {
      for (const k of keys)
        await visit(
          `文章 按 ${k}`,
          async () => {
            await w.article();
            await w.press(k);
          },
          true,
        );
    };
    const walkBoard = async () => {
      await visit('文章列表', w.list);
      await visit('文章（留言區）', () => w.comments());
      // 後面的按鍵照舊用最後一篇（短的）：每按一個都要重新走進來。
      await w.list();
      await w.press('End');
      for (const k of LIST_KEYS)
        await visit(
          `文章列表 按 ${k}`,
          async () => {
            await w.list();
            await w.press(k);
          },
          true,
        );
      await walkArticleKeys(ARTICLE_KEYS);
      // 上面幾個按鍵之後停著的就是這篇，也點過疏的格點 ⇒ 放最後，PR 上時間不夠就留給每天那輪。
      await visit('文章', w.article);
    };
    const walkMenus = async () => {
      await visit('主功能表', w.home);
      await w.home();
      const top = menuItems(await w.snapshot()).filter(([k]) => !SKIP_MENU.has(k));
      expect(top.length).toBeGreaterThan(4);
      for (const [k, name] of top) {
        if (!(await visit(name, () => w.menu(k), true))) continue;
        await w.menu(k);
        const s = await w.snapshot();
        if (s.ps !== 1 || mainMenu(s)) continue;
        for (const [sk, sub] of menuItems(s)) await visit(`${name}／${sub}`, () => w.menu(k, sk), true);
      }
      await w.list();
      await w.press('End'); // 最後一篇（短的），同看板那格
      await walkArticleKeys(ARTICLE_ASK_KEYS);
    };
    await w.run(part === '看板' ? walkBoard : walkMenus);
  });
