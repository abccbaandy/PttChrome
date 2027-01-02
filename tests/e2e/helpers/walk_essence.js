// 測試站上的精華區與文摘（docs/board-list-smooth-scroll.md §1「精華區」）：真的 mbbsd 與 gem.svc 畫的目錄。
// offline 的假精華區守捲動本身；這裡守的是它編不出來的：PTT 的分頁、進出目錄與讀完文章之後游標停在哪。
// 從文章列表開始（電腦版面），走完停回文章列表。
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { expect } = require('@playwright/test');
const { sendKey } = require('./ptt');

const SITE = process.env.PTT_TEST_HOME || '/tmp/ptt-test-site';
const TOP = 41; // 第 2 項是 25 項的目錄、第 3 項是空目錄、最後一項是文摘，其餘是文章
const DIGEST = 'DIGEST'; // include/common.h#GEM_DIGEST_DIR

// 用站台自己的工具收錄；標題都是 <哪一層>-<第幾項>，看得出列跟編號對不對得上。
function seedEssence(board) {
  const gem = (args, input) =>
    execFileSync(path.join(SITE, 'bin/gem.ctl'), args, {
      cwd: SITE, input, encoding: 'utf8', timeout: 30000, env: { ...process.env, LC_ALL: 'C.UTF-8' },
    });
  const root = `board:${board}`;
  const file = (dir, name) => gem(['add', root, dir, `◇ ${name}`, '-'], `body of ${name}\n`);
  const dir = (title) => /^\d+ (\S+)/.exec(gem(['mkdir', root, '', `◆ ${title}`]))[1];
  for (let i = 1; i <= TOP; i++) {
    if (i === 2) {
      const sub = dir('sub');
      for (let k = 1; k <= 25; k++) file(sub, `sub-${k}`);
    } else if (i === 3) dir('empty');
    else if (i === TOP) {
      gem(['rename', root, dir('[文摘]'), DIGEST]);
      for (let k = 1; k <= 3; k++) file(DIGEST, `digest-${k}`);
    } else file('', `top-${i}`);
  }
}

// 平滑捲動接手了沒、游標在第幾項、看得到哪幾項、是哪一層、編號跟標題對不上的列。
// 哪一層看項目，不看標題列：有新信時 PTT 把那裡換成「你有新信件」（前面的 spec 會寄信）。
const look = (page) =>
  page.evaluate(() => {
    const { buf, boardListSession: s, commandQueue } = window.__app;
    const view = document.querySelector('#mainContainer .listBodyView');
    const out = { smooth: false, selected: s._selectedNum, level: '', seen: [], wrong: [], top: view && view.scrollTop };
    const levels = new Set();
    out.smooth = !!view && s.state === 'active' && buf.listRenderMode === 'buffer' && commandQueue.idle;
    const box = view && view.getBoundingClientRect();
    for (const el of view ? view.querySelectorAll('[data-type="bbsline"]') : []) {
      const r = el.getBoundingClientRect();
      if (r.bottom < box.top + 2 || r.top > box.bottom - 2) continue;
      const num = Number((/^[>\s]*(\d+)\./.exec(el.textContent) || [])[1]);
      if (!num) continue;
      out.seen.push(num);
      const named = /([a-z]+)-(\d+)/.exec(el.textContent);
      if (!named) continue;
      levels.add(named[1]);
      if (Number(named[2]) !== num) out.wrong.push(el.textContent.trim());
    }
    out.level = [...levels].join(' ');
    return out;
  });
const expectList = (page, want) =>
  expect.poll(() => look(page), { timeout: 10000 }).toMatchObject({ smooth: true, wrong: [], ...want });

async function jumpTo(page, num) {
  await page.keyboard.type(String(num));
  await page.keyboard.press('Enter');
  await expectList(page, { selected: num });
}

async function readAndBack(page, body) {
  await page.keyboard.press('Enter');
  await expect(page.locator('#mainContainer')).toContainText(`body of ${body}`, { timeout: 10000 });
  // 開文落地之前按的鍵會被吞掉 ⇒ 等畫面交出去。
  await page.waitForFunction(() => window.__app.buf.settledPageState === 3 && window.__app.boardListSession.state === 'suspended');
  await page.keyboard.press('ArrowLeft');
}

const expectArticleList = (page) =>
  page.waitForFunction(
    () => window.__app.buf.pageState === 2 && window.__app.listSession.state === 'active' && window.__app.buf.listRenderMode === 'buffer',
    null,
    { timeout: 10000 }
  );

async function walkEssence(page, board) {
  seedEssence(board);
  await expectArticleList(page);
  await sendKey(page, 'z');
  await expectList(page, { selected: 1, level: 'top' });

  // 滾到底再滾回頂：每一幀編號都連著，全部看過一次。
  const box = await page.locator('#mainContainer .listBodyView').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (const [dy, edge] of [[200, TOP], [-200, 1]]) {
    const all = new Set();
    const look1 = async () => {
      const { seen, wrong } = await look(page);
      expect(wrong).toEqual([]);
      expect(seen).toEqual(seen.map((_, i) => seen[0] + i));
      seen.forEach((n) => all.add(n));
      return dy > 0 ? seen[seen.length - 1] : seen[0];
    };
    await look1();
    await expect
      .poll(async () => (await page.mouse.wheel(0, dy), look1()), { intervals: [40], timeout: 15000 })
      .toBe(edge);
    expect(all.size).toBe(TOP);
  }

  // 點目錄進去（超過一頁），回來停在那個目錄上；空的目錄也一樣。
  await page.locator('#mainContainer .listBodyView [data-type="bbsline"]', { hasText: '◆ sub' }).click({ position: { x: 300, y: 12 } });
  await expectList(page, { selected: 1, level: 'sub' });
  await page.keyboard.press('End');
  await expectList(page, { selected: 25 });
  await page.keyboard.press('ArrowLeft');
  await expectList(page, { selected: 2, level: 'top' });
  await jumpTo(page, 3);
  await page.keyboard.press('Enter');
  await expect(page.locator('#mainContainer')).toContainText('日月精華', { timeout: 10000 });
  await page.waitForFunction(() => window.__app.boardListSession.state === 'idle');
  await page.keyboard.press('ArrowLeft');
  await expectList(page, { selected: 3 });

  // 讀一篇退回來：同一列、同一個捲動位置。
  await jumpTo(page, 30);
  const { top } = await look(page);
  await readAndBack(page, 'top-30');
  await expectList(page, { selected: 30, top });

  // 回文章列表，按 Tab 進文摘、讀一篇、再一路退回來。
  await page.keyboard.press('ArrowLeft');
  await expectArticleList(page);
  await page.keyboard.press('Tab');
  await expectList(page, { selected: 1, level: 'digest' });
  await page.keyboard.press('ArrowDown');
  await expectList(page, { selected: 2 });
  await readAndBack(page, 'digest-2');
  await expectList(page, { selected: 2 });
  await page.keyboard.press('ArrowLeft');
  await expectArticleList(page);
}

module.exports = { walkEssence };
