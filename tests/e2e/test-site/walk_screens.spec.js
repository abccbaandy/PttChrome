// 連自己架的 PTT（docs/ptt-test-site.md「走遍每個畫面」）：從主功能表逐一打開每個選單、列表、文章、詢問框，
// 在每個畫面的一片格點上移動、點擊，對使用者看得到的事：
//   - 看起來不能點的地方，點了不可以送鍵；看起來能點的，點了要有反應；
//   - PTT 在問問題時，點空白只可以取消，不可以替使用者回答。
// 判準在 helpers/walk_rules.js。抓到的每一筆都印畫面與重現步驟；排在留言、發文的 spec 後面（檔名序）。
const { test, expect } = require('@playwright/test');
const { autoLoginBoot, gotoBoard, sendKey, waitScreenIdle, waitEasyReadingComplete } = require('../helpers/ptt');
const { judgeClick, looksClickable } = require('../helpers/walk_rules');

// 一段的時間上限：到了就停在下一個畫面之前，走到的照樣判。分兩段，看板那段走不完也不會擠掉選單。
const PARTS = {
  看板: { minutes: 11, atLeast: 25 }, // atLeast：至少要走到幾個畫面
  選單: { minutes: 6, atLeast: 25 },
};
// 一個畫面裡，看起來能點的最多點幾種（點完要重新走進來）。
const CLICKS_PER_SCREEN = 3;
// 格點：橫的五處、直的十列（80×24 的格子中心）。
const COLS = [3, 14, 34, 54, 76];
const ROWS = [0, 2, 3, 6, 10, 14, 18, 21, 22, 23];
// 詢問框、選單底下的一項：點疏一點，才走得完。
const FEW_COLS = [3, 34, 76];
const FEW_ROWS = [0, 3, 10, 18, 22, 23];
// 主功能表的 (G)oodbye 會離站。
const SKIP_MENU = new Set(['G']);
// 看板文章列表上會開出畫面或詢問框的鍵；文章裡的同理。只看畫面，不把任何一步做完。
const LIST_KEYS = ['Control+p', 'X', 'y', '/', '?', 'a', 'Z', '#', 'z', 'b', 'i', 'h', 'v', 'Q', 'F', 't', 'Tab', 'E', 'd', 'm', 'Control+z', 'u'];
const ARTICLE_KEYS = ['X', 'y', 'h', 'Q', '%', '/', 'o', ':', 'F', 'b', 'Control+z', 'r'];

const snapshot = (page) =>
  page.evaluate(() => {
    const b = window.__app.buf;
    const rows = Array.from({ length: b.rows }, (_, r) => b.getRowText(r, 0, b.cols).replace(/\s+$/, ''));
    // 反白的輸入欄（游標停在白底黑字上）左邊那段＝PTT 在問的話。
    const c = b.lines[b.cur_y] && b.lines[b.cur_y][b.cur_x];
    let question = null;
    if (c && c.getBg() === 7 && c.getFg() === 0) {
      let x = b.cur_x;
      while (x > 0 && b.lines[b.cur_y][x - 1].getBg() === 7) --x;
      const left = b.getRowText(b.cur_y, 0, x).trim();
      if (x > 0 && left) question = left;
    }
    return { rows, ps: b.pageState, question, cursor: [b.cur_y, b.cur_x] };
  });
const sig = (s) => s.rows.join('\n') + s.cursor;
const inEditor = (s) => /^ *編輯文章/.test(s.rows[23]);
const mainMenu = (s) => s.rows[0].includes('主功能表');

for (const [part, { minutes, atLeast }] of Object.entries(PARTS)) test(`走遍每個畫面（${part}）：不偷送鍵、能點的有反應、不替你回答`, async ({ page }) => {
  const BUDGET_MS = minutes * 60 * 1000;
  test.setTimeout(BUDGET_MS + 180000);
  const startedAt = Date.now();
  const timeUp = () => Date.now() - startedAt > BUDGET_MS;

  const boot = async () => {
    await autoLoginBoot(page);
    await page.evaluate(() => {
      const c = window.__app.conn;
      const prev = c.onDataSent;
      window.__walk = { sent: [], dom: 0 };
      c.onDataSent = (s) => {
        window.__walk.sent.push(s);
        if (prev) prev(s);
      };
      new MutationObserver((l) => (window.__walk.dom += l.length)).observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        characterData: true,
      });
    });
  };
  const settle = async () => {
    await waitScreenIdle(page);
    await page
      .waitForFunction(
        () => {
          const w = window.__walk;
          const now = performance.now();
          if (w.n !== w.sent.length || w.d !== w.dom) Object.assign(w, { n: w.sent.length, d: w.dom, at: now });
          return now - w.at > 250;
        },
        null,
        { timeout: 8000 },
      )
      .catch(() => {});
  };
  const press = async (key) => {
    await sendKey(page, key);
    await settle();
  };
  const closeOwnUi = async () => {
    // 我們自己的彈窗、選單開著就先關（Esc 不會送給 PTT 時才按）。
    for (let i = 0; i < 3; i++) {
      const open = await page.evaluate(() => !!document.querySelector('[role="dialog"], .DropdownMenu, .composePage'));
      if (!open) return;
      await page.keyboard.press('Escape');
      await settle();
    }
  };
  // 一路取消、退出，直到 there(畫面) 或主功能表。回那個畫面。
  const backTo = async (there) => {
    for (let i = 0; i < 14; i++) {
      await closeOwnUi();
      const s = await snapshot(page);
      if (s.question == null && (there(s) || mainMenu(s))) return s;
      if (inEditor(s)) {
        // 編輯器：^X → a（放棄）→ Enter。直接斷線的話，下次登入會先問要不要救回這篇。
        await press('Control+x');
        await press('a');
        await press('Enter');
        continue;
      }
      await press(s.question != null ? 'Control+c' : i % 4 === 3 ? 'Space' : i === 6 ? 'Enter' : 'ArrowLeft');
    }
    console.log('### 回不到主功能表，重新連線\n' + (await snapshot(page)).rows.join('\n'));
    await boot();
    await settle();
    return snapshot(page);
  };
  const home = () => backTo(mainMenu);

  const screens = [];
  const problems = [];

  // 在這個畫面上移動、點擊。reopen：重新走進來。
  // few：只點疏的那幾點。
  const probe = async (path, reopen, few) => {
    const first = await snapshot(page);
    const report = { path, ps: first.ps, question: first.question, points: 0, clicked: [] };
    screens.push(report);
    let clicks = 0;
    const seen = new Set();
    const box = await page.evaluate(() => {
      const r = document.querySelector('#mainContainer').getBoundingClientRect();
      const m = document.querySelector('.main').getBoundingClientRect();
      return { left: r.left, width: window.__app.view.chw * window.__app.buf.cols, top: m.top, height: m.height };
    });
    const mark = () => page.evaluate(() => ({ n: window.__walk.sent.length, dom: window.__walk.dom }));
    const since = (b) =>
      page.evaluate((m) => ({ sent: window.__walk.sent.slice(m.n), dom: window.__walk.dom - m.dom }), b);
    // 點一下，照 at（點之前的指標、連結）判。
    const clickAndJudge = async (x, y, at, clickable) => {
      const before = await snapshot(page);
      const base = await mark();
      await page.mouse.click(x, y);
      if (clickable) await settle();
      else await page.waitForTimeout(80); // 只等我們自己的 handler 跑完，沒有要等的事件
      const after = await snapshot(page);
      const w = await since(base);
      const changed = sig(before) !== sig(after);
      const problem = judgeClick({
        cursor: at.cursor,
        link: at.link,
        question: before.question,
        sends: w.sent,
        reacted: w.dom > 0 || changed,
      });
      return { before, after, sent: w.sent.join(''), changed, problem };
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
            return { cursor: getComputedStyle(el).cursor, link: a ? a.textContent.trim() || 'a' : null };
          },
          { x, y },
        );
        if (!at) continue;
        ++report.points;
        const clickable = !!at.link || looksClickable(at.cursor);
        const kind = clickable ? `${at.link || ''}|${at.cursor.slice(0, 60)}` : 'none';
        if (clickable && (seen.has(kind) || clicks >= CLICKS_PER_SCREEN)) continue;
        seen.add(kind);

        const hit = await clickAndJudge(x, y, at, clickable);
        if (clickable) report.clicked.push(`${at.link || at.cursor.slice(0, 7)}→${JSON.stringify(hit.sent)}`);
        if (hit.problem) {
          // 列表會自己在背景抓頁，剛好撞上就不是這一下造成的 ⇒ 重新走進來，先什麼都不點看它會不會自己送，
          // 再點一次；兩次都一樣才算。
          await reopen();
          if (!sameScreen(await snapshot(page))) return;
          await page.mouse.move(x, y);
          const quiet = await mark();
          await page.waitForTimeout(600); // 對照組：等的就是「沒有事情發生」
          const own = (await since(quiet)).sent.join('');
          await settle();
          const again = await clickAndJudge(x, y, at, clickable);
          if (again.problem && !own)
            problems.push({ path, row, col, problem: again.problem, screen: again.before.rows.join('\n'), after: again.after.rows.join('\n') });
          else console.log(`### 沒有重現 ${path} (${row},${col})：${hit.problem}；不點時自己送了 ${JSON.stringify(own)}`);
        }
        if (hit.changed || hit.sent || hit.problem || clickable) {
          if (clickable) ++clicks;
          if (timeUp()) return;
          await reopen();
          if (!sameScreen(await snapshot(page))) return; // 回不到同一個畫面
        }
      }
  };
  const visit = async (path, open, few) => {
    if (timeUp()) return false;
    await open();
    const s = await snapshot(page);
    if (mainMenu(s) && s.question == null && path !== '主功能表') return false; // 沒打開
    await probe(path, open, few);
    return true;
  };
  const menuItems = (s) =>
    s.rows
      .map((t) => /^[ >●]*\(([A-Z0-9])\)(\S+)/.exec(t.trim()))
      .filter(Boolean)
      .map((m) => [m[1], `(${m[1]})${m[2]}`]);
  // 主功能表的一項（再往下一層的一項）。
  const menu = async (k, sk) => {
    await home();
    await enter(k);
    if (sk) await enter(sk);
  };
  const enter = async (k) => {
    await press(k.toLowerCase());
    await press('ArrowRight');
  };

  const walkBoard = async () => {
    const inList = (s) => s.ps === 2 && /《Test》/.test(s.rows[0]);
    const list = async () => {
      if (inList(await backTo(inList))) return;
      await gotoBoard(page, 'Test');
      await settle();
    };
    const article = async () => {
      await list();
      await press('Enter');
      await waitEasyReadingComplete(page, { timeout: 15000 });
      await settle();
    };
    await visit('文章列表', list);
    await visit('文章', article);
    for (const k of LIST_KEYS)
      await visit(`文章列表 按 ${k}`, async () => {
        await list();
        await press(k);
      }, true);
    for (const k of ARTICLE_KEYS)
      await visit(`文章 按 ${k}`, async () => {
        await article();
        await press(k);
      }, true);
  };
  const walkMenus = async () => {
    await visit('主功能表', home);
    await home();
    const top = menuItems(await snapshot(page)).filter(([k]) => !SKIP_MENU.has(k));
    expect(top.length).toBeGreaterThan(4);
    for (const [k, name] of top) {
      if (!(await visit(name, () => menu(k)))) continue;
      await menu(k);
      const s = await snapshot(page);
      if (s.ps !== 1 || mainMenu(s)) continue;
      for (const [sk, sub] of menuItems(s)) await visit(`${name}／${sub}`, () => menu(k, sk), true);
    }
  };

  await boot();
  await settle();
  // 中途走不下去也把走過的印出來，才知道停在哪。
  let stopped = null;
  await (part === '看板' ? walkBoard : walkMenus)().catch((e) => (stopped = e));
  console.log(`### ${part}：走了 ${screens.length} 個畫面，${Math.round((Date.now() - startedAt) / 1000)} 秒${timeUp() ? '（時間到，沒走完）' : ''}`);
  screens.forEach((s) => console.log('SCREEN ' + JSON.stringify(s)));
  problems.forEach((p) =>
    console.log(`PROBLEM ${p.path}（第 ${p.row} 列第 ${p.col} 欄）：${p.problem}\n--- 點之前 ---\n${p.screen}\n--- 點之後 ---\n${p.after}\n---`),
  );
  if (stopped) throw stopped;
  expect(screens.length).toBeGreaterThanOrEqual(atLeast);
  expect(problems.map((p) => `${p.path} (${p.row},${p.col})：${p.problem}`)).toEqual([]);
});
