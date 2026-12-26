// 連自己架的 PTT（docs/ptt-test-site.md「走遍常用按鍵」）：電腦版面，在選單、列表、文章、詢問框、「按任意鍵」
// 各按一組常用鍵：
//   - PTT 在問問題時，方向鍵、Esc 這類鍵不可以替使用者回答；
//   - 一次按鍵要送出東西或看得到反應，不然就要是文件寫明這裡不作用的鍵（walk_rules.DEAD_KEYS，附出處）；
//   - 按完看得出自己在哪裡，也回得去。
const { test } = require('@playwright/test');
const { judgeKey, stepBackKey, recognizeScreen, waitsAnyKey } = require('../helpers/walk_rules');
const { createWalk, mainMenu, inList, lastRow } = require('../helpers/walk_driver');
const { walkComments } = require('../helpers/walk_comments');

const TITLE = '走遍常用按鍵';
const NAV = ['PageDown', 'PageUp', 'End', 'Home', 'ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft', 'Tab', 'Escape'];
const F_KEYS = ['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12'];
const REST = [...F_KEYS, 'Space', 'Enter', 'h', 'n', 'q'];
// 排法讓每個移動鍵都有事可做：文章從最上面開始 ⇒ 先往下；列表的游標停在最後一篇 ⇒ 先往上。
const FROM_TOP = ['j', 'k', ...NAV, ...REST];
const FROM_BOTTOM = ['k', 'j', 'PageUp', ...NAV, ...REST];

test(`${TITLE}：不替你回答、按了有反應、回得去`, async ({ page }) => {
  const w = createWalk(page, TITLE);
  test.setTimeout(w.timeoutMs);

  // 按一個鍵並判；最後畫面停在按完之後（我們自己開的面板收掉）。
  const pressAndJudge = async (place, key) => {
    const r = await w.act(() => w.press(key));
    let problem = judgeKey({ key, place, question: r.before.question, sends: r.sent, reacted: r.changed || r.dom > 0 });
    await w.closeOwnUi();
    // PTT 收到單獨的 Esc 會等下一個鍵湊成組合鍵（vtkbd.c 的 VKSTATE_ESC）：再按一次讓它結束，下一個鍵才不會被吃掉。
    if (key === 'Escape') await w.press('Escape');
    const now = await w.snapshot();
    if (!problem && !recognizeScreen(now)) problem = `按 ${key} 之後的畫面看不出是哪裡`;
    return { before: r.before, after: now, sent: r.sent, problem };
  };

  /** open：走進這個畫面；here：還在這個畫面上（不用重新走）。 */
  const visit = async (path, place, open, here, keys) => {
    if (w.timeUp()) return;
    const report = { path, at: w.elapsed(), place, keys: [] };
    w.screens.push(report);
    let ready = false;
    for (const key of keys) {
      if (w.timeUp()) return;
      // 列表自己的對帳還在飛的時候會吞鍵並提示，走不進來就再走一次。
      for (let i = 0; !ready && i < 3; i++) {
        await open();
        ready = here(await w.snapshot());
      }
      const start = await w.snapshot();
      if (!here(start)) {
        // 走不進來就沒有東西可測，這是走法壞了，不可以默默略過。
        w.problems.push({ path, at: `準備按 ${key}`, problem: '走不進這個畫面', before: start, after: start });
        return;
      }
      if (!report.question && start.question != null) report.question = start.question;
      const hit = await pressAndJudge(place, key);
      report.keys.push(`${key}→${JSON.stringify(hit.sent.join(''))}@${w.elapsed()}`);
      if (hit.problem) {
        // 重新走進來，什麼都不按看它會不會自己送，再按一次；兩次都一樣才算。
        await open();
        const back = !hit.sent.length && stepBackKey(key, place);
        if (back) await w.press(back);
        const own = await w.quiet();
        const again = await pressAndJudge(place, key);
        if (again.problem && !own) w.problems.push({ path, at: `按 ${key}`, ...again });
        else w.notReproduced(path, `按 ${key}`, hit, own);
      }
      const s = await w.snapshot();
      // 輸入欄打過字、回答過就重新走進來；其他還在原畫面上就接著按。
      ready = here(s) && (place !== 'question' || s.rows.join('\n') === start.rows.join('\n'));
      // 重新走進來；要靠重新連線才回得去就是卡住了（同樣再做一次才算）。
      const stuck = async () => {
        const n = w.reconnects;
        await open();
        return w.reconnects > n;
      };
      if (!ready && (await stuck())) {
        const again = await pressAndJudge(place, key);
        if (await stuck()) w.problems.push({ path, at: `按 ${key}`, ...again, problem: '按完之後回不到主功能表' });
        else w.notReproduced(path, `按 ${key}`, { ...hit, problem: '按完之後回不到主功能表' }, '');
      }
      if (!ready) ready = here(await w.snapshot());
    }
  };

  const asks = (s) => s.question != null;
  const anyKey = (s) => s.question == null && waitsAnyKey(lastRow(s));
  // 主功能表按 ← 會把游標移到 (G)oodbye（menu.c#menu_cmd_left）⇒ 每次先移到 (U)ser，Enter 才不會離站。
  const homeAtUser = async () => {
    await w.home();
    await w.press('u');
  };
  const key = (open, k) => async () => {
    await open();
    await w.press(k);
  };

  await w.run(async () => {
    // 不是按鍵，是電腦版面的留言操作：這一格時間最寬。放最前面：後面的 F 鍵會換掉好讀。
    await walkComments(w, page);
    await visit('文章列表', 'list', w.list, (s) => inList(s) && s.question == null, FROM_BOTTOM);
    await visit(
      '文章',
      'article',
      () => w.article({ first: true }),
      (s) => s.ps === 3 && s.question == null && !/第 1\/1 頁/.test(lastRow(s)), // 翻到別篇短的也重新走進來
      FROM_TOP,
    );
    await visit('(G)oodbye 的 [N]', 'question', () => w.menu('G'), asks, FROM_TOP);
    await visit('文章列表 按 b', 'anyKey', key(w.list, 'b'), anyKey, ['ArrowLeft', 'ArrowDown', 'PageDown', 'Home', 'Escape', 'F4', 'Space', 'Enter', 'q']);
    await visit('主功能表', 'menu', homeAtUser, (s) => mainMenu(s) && s.question == null, FROM_TOP);
    // 預設是「照做」的題目：只按不該回答的鍵（Enter 會真的做下去）。
    await visit('文章列表 按 y', 'question', key(w.list, 'y'), asks, [...NAV, ...F_KEYS]);
    await visit('文章列表 按 F', 'question', key(w.list, 'F'), asks, [...NAV, ...F_KEYS]);
    const inUser = (s) => s.ps === 1 && s.question == null && /【.*】/.test(s.rows[0]) && !mainMenu(s);
    await visit('(U)ser', 'menu', () => w.menu('U'), inUser, FROM_TOP);
    await visit('(F)avorite', 'list', () => w.menu('F'), (s) => s.question == null && !mainMenu(s), NAV);
  });
});
