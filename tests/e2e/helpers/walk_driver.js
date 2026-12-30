// 測試站「走遍」共用的走法（tests/e2e/test-site/walk_*.spec.js）：開站、送鍵、回到某個畫面、記下送了什麼、印結果。
// 判準在 walk_rules.js；這裡只負責把畫面走到。
const { expect } = require('@playwright/test');
const { autoLoginBoot, gotoBoard, sendKey, waitScreenIdle, waitEasyReadingComplete } = require('./ptt');
const { limitsOf, defaultYes } = require('./walk_rules');
const { nextFrames } = require('./real_input');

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
const lastRow = (s) => s.rows[s.rows.length - 1];
const inEditor = (s) => /^ *編輯文章/.test(lastRow(s));
const mainMenu = (s) => s.rows[0].includes('主功能表');
const inList = (s) => s.ps === 2 && /《Test》/.test(s.rows[0]);
const bufText = async (page) =>
  (await page.evaluate(() => !!(window.__app && window.__app.buf && window.__app.buf.lines))) ? (await snapshot(page)).rows.join('\n') : '';

const OWN_UI = '[role="dialog"], .DropdownMenu, .composePage';

// 選單畫面上的項目：[[鍵, 「(鍵)名稱」], …]
const menuItems = (s) =>
  s.rows
    .map((t) => /^[ >●]*\(([A-Z0-9])\)(\S+)/.exec(t.trim()))
    .filter(Boolean)
    .map((m) => [m[1], `(${m[1]})${m[2]}`]);

/** title：walk_rules.LIMITS 的 key；prefs：開站時多設的偏好。 */
function createWalk(page, title, { prefs } = {}) {
  const { minutes, atLeast } = limitsOf(title, process.env);
  const budgetMs = minutes * 60 * 1000;
  const startedAt = Date.now();
  const screens = [];
  const problems = [];
  const w = {
    screens,
    problems,
    full: process.env.PTT_TEST_WALK === 'full',
    timeoutMs: budgetMs + 180000,
    reconnects: 0,
    timeUp: () => Date.now() - startedAt > budgetMs,
    snapshot: () => snapshot(page),
  };

  w.boot = async () => {
    await autoLoginBoot(page, { prefs, readScreen: bufText });
    await page.evaluate(() => {
      const c = window.__app.conn;
      const prev = c.onDataSent;
      const walk = (window.__walk = { sent: [], dom: 0, clicks: 0 });
      c.onDataSent = (s) => {
        walk.sent.push(s);
        if (prev) prev(s);
      };
      // 按鈕的點擊波紋（js/ripple.js）按什麼都會有，不算反應。
      const wave = (n) => n.nodeType === 1 && n.classList.contains('pttRippleWave');
      // 寫回一樣的值，畫面沒有變。
      const same = (m) => m.type === 'attributes' && m.target.getAttribute(m.attributeName) === m.oldValue;
      const counts = (m) => !wave(m.target) && !same(m) && !(m.type === 'childList' && [...m.addedNodes, ...m.removedNodes].every(wave));
      new MutationObserver((l) => {
        const real = l.filter(counts);
        walk.dom += real.length;
        for (const { type, target: t, attributeName } of real.slice(-1))
          walk.last = `${type} ${attributeName || ''} ${(t.nodeType === 1 ? t : t.parentElement || document.body).outerHTML.slice(0, 160)}`;
      }).observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeOldValue: true,
        characterData: true,
      });
      document.addEventListener('scroll', () => ++walk.dom, { capture: true, passive: true });
      window.addEventListener('click', () => ++walk.clicks, { capture: true });
    });
    await w.settle();
  };
  // 送出的東西、畫面都停下來 150ms（站就在同一台機器上，回應很快）。列表要 400ms：它安靜 250ms 之後才繼續在背景抓頁
  // （list_session.js#RESUME_QUIET_MS），等得比那短，下一下就會撞上它送的鍵。
  w.settle = async () => {
    await waitScreenIdle(page);
    await page.evaluate(() => (window.__walk.n = -1));
    await page
      .waitForFunction(
        () => {
          const w = window.__walk;
          const now = performance.now();
          if (w.n !== w.sent.length || w.d !== w.dom) Object.assign(w, { n: w.sent.length, d: w.dom, at: now });
          return now - w.at > (window.__app.buf.pageState === 2 ? 400 : 150);
        },
        null,
        { timeout: 8000 },
      )
      .catch(async () => console.log('### 8 秒都沒停下來，最後變的是 ' + (await page.evaluate(() => window.__walk.last))));
  };
  // 點了空白處：click 送到、再過兩幀就看得到有沒有送鍵（handler 是同步送的）。被吃掉的 click 等不到，最多等 120ms。
  w.clicks = () => page.evaluate(() => window.__walk.clicks);
  w.clicked = async (before) => {
    await page.waitForFunction((n) => window.__walk.clicks > n, before, { timeout: 120 }).catch(() => {});
    await nextFrames(page);
  };
  w.elapsed = () => Math.round((Date.now() - startedAt) / 1000);
  w.press = async (key) => {
    await sendKey(page, key);
    await w.settle();
  };
  w.type = async (text) => {
    await page.locator('#t').focus();
    await page.keyboard.type(text);
    await w.press('Enter');
  };
  // 記號 → 從那之後送了什麼、網頁變了幾次。
  w.mark = () => page.evaluate(() => ({ n: window.__walk.sent.length, dom: window.__walk.dom }));
  w.since = (m) => page.evaluate((b) => ({ sent: window.__walk.sent.slice(b.n), dom: window.__walk.dom - b.dom }), m);
  // 做一件事，回做之前、之後的畫面與中間送了什麼。
  w.act = async (run) => {
    const before = await snapshot(page);
    const m = await w.mark();
    await run();
    const after = await snapshot(page);
    const { sent, dom } = await w.since(m);
    return { before, after, sent, dom, changed: sig(before) !== sig(after) };
  };
  // 對照組：什麼都不做，看它自己會不會送（列表會在背景抓頁）。
  w.quiet = async () => {
    const m = await w.mark();
    await page.waitForTimeout(600); // 等的就是「沒有事情發生」
    const { sent } = await w.since(m);
    await w.settle();
    return sent.join('');
  };

  w.closeOwnUi = async () => {
    // 我們自己的彈窗、選單開著就先關（Esc 不會送給 PTT 時才按）。
    for (let i = 0; i < 3; i++) {
      const count = () => page.locator(OWN_UI).count();
      const open = await count();
      if (!open) return;
      await page.keyboard.press('Escape');
      // 收合動畫跑完才從頁面拿掉；太早再按一次 Esc 就送給 PTT 了。
      await expect.poll(count, { timeout: 2000 }).toBeLessThan(open).catch(() => {});
      await w.settle();
    }
  };
  // 一路取消、退出，直到 there(畫面) 或主功能表。回那個畫面。
  w.backTo = async (there) => {
    for (let i = 0; i < 14; i++) {
      await w.closeOwnUi();
      const s = await snapshot(page);
      if (s.question == null && (there(s) || mainMenu(s))) return s;
      if (inEditor(s)) {
        // 編輯器：^X → a（放棄）→ Enter。直接斷線的話，下次登入會先問要不要救回這篇。
        await w.press('Control+x');
        await w.press('a');
        await w.press('Enter');
        continue;
      }
      if (/^ *聊天大廳/.test(lastRow(s))) {
        await w.type('/b'); // 聊天室：^C 會再問一次要不要離開
        continue;
      }
      if (s.question != null) {
        // 有「取消」可以選就選它，預設是「是」的答 n；其餘 ^C。先 ^Y 清掉欄位裡打到一半的字。
        const answer = /[(/]Q\)/.test(s.question) ? 'q' : defaultYes(s.question) ? 'n' : null;
        if (answer) {
          await sendKey(page, 'Control+y');
          await w.type(answer);
        } else await w.press('Control+c');
        continue;
      }
      await w.press(i % 4 === 3 ? 'Space' : i === 6 ? 'Enter' : 'ArrowLeft');
    }
    console.log('### 回不到主功能表，重新連線\n' + (await snapshot(page)).rows.join('\n'));
    ++w.reconnects;
    await w.boot();
    return snapshot(page);
  };

  w.home = () => w.backTo(mainMenu);
  w.enter = async (k) => {
    await w.press(k.toLowerCase());
    await w.press('ArrowRight');
  };
  // 主功能表的一項（再往下一層的一項）。
  w.menu = async (k, sk) => {
    await w.home();
    await w.enter(k);
    if (sk) await w.enter(sk);
  };
  w.list = async () => {
    if (inList(await w.backTo(inList))) return;
    await gotoBoard(page, 'Test');
    await w.settle();
  };
  // first＝板上第一篇（種子資料裡最長的那篇，捲得動），不給＝游標停著的那篇。
  w.article = async ({ first } = {}) => {
    // 列表自己的對帳還在飛的時候會吞掉 Home 並提示（serialized_op_gate）⇒ 開到的不是長的那篇就再來一次。
    for (let i = 0; i < 3; i++) {
      await w.list();
      if (first) await w.press('Home');
      await w.press('Enter');
      await waitEasyReadingComplete(page, { timeout: 15000, interval: 200, quiet: 3 });
      await w.settle();
      if (!first || !/第 1\/1 頁/.test(lastRow(await snapshot(page)))) return;
    }
  };
  // 留言區那篇（板上第二篇，種子在 tools/ptt-test-site/comments.json），捲到第 floor 樓在最上面。
  w.comments = async (floor = 7) => {
    for (let i = 0; i < 3; i++) {
      await w.list();
      await w.press('Home');
      await w.press('ArrowDown');
      await w.press('Enter');
      await waitEasyReadingComplete(page, { timeout: 15000, interval: 200, quiet: 3 });
      await w.settle();
      const found = await page.evaluate((n) => {
        const el = document.querySelector(`#mainContainer [data-pusher-floor="${n}"]`);
        if (el) el.scrollIntoView({ block: 'start' });
        return !!el;
      }, floor);
      if (!found) continue;
      await w.settle();
      return;
    }
    throw new Error('開不到留言區那篇');
  };

  w.notReproduced = (path, at, hit, own) =>
    console.log(`### 沒有重現 ${path}（${at}）：${hit.problem}；自己送了 ${JSON.stringify(own)}；那時底列：${lastRow(hit.before).trim()}`);

  // 走完：印出走過的畫面與抓到的，再判。walk 中途丟的錯最後才丟，走過的才看得到。
  w.finish = (stopped) => {
    console.log(`### ${title}：走了 ${screens.length} 個畫面，${w.elapsed()} 秒${w.timeUp() ? '（時間到，沒走完）' : ''}`);
    screens.forEach((s) => console.log('SCREEN ' + JSON.stringify(s)));
    problems.forEach((p) =>
      console.log(`PROBLEM ${p.path}（${p.at}）：${p.problem}\n--- 之前 ---\n${p.before.rows.join('\n')}\n--- 之後 ---\n${p.after.rows.join('\n')}\n---`),
    );
    if (stopped) throw stopped;
    expect(screens.length).toBeGreaterThanOrEqual(atLeast);
    expect(problems.map((p) => `${p.path}（${p.at}）：${p.problem}`)).toEqual([]);
  };
  // 跑一段走法；中途走不下去也把走過的印出來，才知道停在哪。
  w.run = async (walk) => {
    let stopped = null;
    try {
      await w.boot();
      await walk();
    } catch (e) {
      stopped = e;
    }
    w.finish(stopped);
  };
  return w;
}

module.exports = { createWalk, sig, mainMenu, inList, lastRow, menuItems };
