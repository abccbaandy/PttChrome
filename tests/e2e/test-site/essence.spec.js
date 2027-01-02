// 試驗：精華區平滑捲動走一遍（不合併）。
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('@playwright/test');
const { autoLoginBoot, applyPrefs, gotoBoard, sendKey, pressAndSettle, attachConsole } = require('../helpers/ptt');

const SITE = process.env.PTT_TEST_HOME || '/tmp/ptt-test-site';
const gem = (args, input) => execFileSync(path.join(SITE, 'bin/gem.ctl'), args, { cwd: SITE, input, encoding: 'utf8', timeout: 30000, env: { ...process.env, LC_ALL: 'C.UTF-8' } });
const R = 'board:Gem';
const big5 = (s) => execFileSync('iconv', ['-f', 'UTF-8', '-t', 'BIG5'], { input: s });
const mkdir = (at, title) => /\d+ (\S+)/.exec(gem(['mkdir', R, at, '◆ ' + title]))[1];
const add = (at, title, body) => gem(['add', '-owner', 'e2ebob', R, at, '◇ ' + title, '-'], big5(body || `作者: e2ebob (鮑伯) 看板: Gem\n標題: ${title}\n時間: Fri Jan  1 12:00:00 2027\n\nbody of ${title}\n\n--\n`));
function seed() {
  const t = Date.now();
  try { console.log('ls', gem(['ls', R])); } catch (e) { console.log('ls failed', e.stderr || e.message); }
  add('', 'top-1');
  const many = mkdir('', 'many'); for (let i = 1; i <= 130; i++) add(many, 'many-' + i);
  const twenty = mkdir('', 'twenty'); for (let i = 1; i <= 20; i++) add(twenty, 'twenty-' + i);
  const one = mkdir('', 'one'); add(one, 'one-1');
  mkdir('', 'empty');
  const mine = mkdir('', 'mine [e2ealice]'); for (let i = 1; i <= 25; i++) add(mine, 'mine-' + i);
  for (let i = 7; i <= 44; i++) add('', 'top-' + i, i === 8 ? `作者: e2ebob (鮑伯) 看板: Gem\n標題: top-8\n時間: Fri Jan  1 12:00:00 2027\n\n${Array.from({ length: 90 }, (_, k) => 'long line ' + (k + 1)).join('\n')}\n\n--\n` : undefined);
  const d = mkdir('', '[文摘]'); gem(['rename', R, d, 'DIGEST']); for (let i = 1; i <= 25; i++) add('DIGEST', 'digest-' + i);
  console.log('seed ms', Date.now() - t);
  // 隱藏項目：匯出、改 .DIR 的 filemode、匯入。
  try {
  const out = path.join(SITE, 'gemout');
  gem(['export', R, out]);
  const f = path.join(out, '.DIR'); const b = fs.readFileSync(f);
  console.log('.DIR', b.length, b.length / 128);
  b.writeUInt16LE(0x20, 8 * 128 + 124); b.writeUInt16LE(0x60, 9 * 128 + 124); fs.writeFileSync(f, b);
  console.log(gem(['import', '-replace', '-dir', out, R])); console.log(gem(['ls', R]).split('\n').slice(0, 12).join('\n'));
  } catch (e) { console.log('HIDE FAILED', e.stderr || e.message); }
}

const state = (page) => page.evaluate(() => {
  const a = window.__app, b = a.buf, s = a.boardListSession;
  const view = document.querySelector('#mainContainer .listBodyView');
  const rows = []; for (let r = 0; r < b.rows; r++) rows.push(b.getRowText(r, 0, b.cols).trimEnd());
  const dom = view ? [...view.querySelectorAll('[data-type="bbsline"]')].map((e) => e.textContent.trimEnd()).filter(Boolean) : [];
  const seen = []; if (view) { const box = view.getBoundingClientRect(); for (const e of view.querySelectorAll('[data-type="bbsline"]')) { const q = e.getBoundingClientRect(); if (q.bottom > box.top + 2 && q.top < box.bottom - 2) { const m = /(\d+)[.X)]/.exec(e.textContent); if (m) seen.push(+m[1]); } } }
  return { st: s.state, hold: s._holdReason, mode: b.listRenderMode, owner: b.listRenderOwner, ls: a.listSession.state, ps: b.pageState, er: !!b.startedEasyReading, idle: a.commandQueue.idle, sel: s._selectedNum, srv: s._serverNum, nums: (b.brdListLineNums || []).slice(), cur: [b.cur_y, b.cur_x], view: !!view, sh: view && [view.scrollTop, view.scrollHeight, view.clientHeight], seen, dom, rows, hint: [...document.querySelectorAll('[id*="int"],[class*="oast"],[class*="int"]')].filter((e) => e.offsetParent && /操作|逾時|回到|處理|原生|項|不能/.test(e.textContent)).map((e) => e.textContent.slice(0, 80)).slice(0, 2), main: document.querySelector('#mainContainer').innerText.split('\n').slice(0, 30) };
});
const brief = (s) => { const n = s.nums; let gap = ''; for (let i = 1; i < n.length; i++) if (n[i] !== n[i - 1] + 1) gap += `${n[i - 1]}→${n[i]} `; return `${s.st}/${s.mode}/ls=${s.ls}/ps=${s.ps}/er=${s.er}/idle=${s.idle} sel=${s.sel} srv=${s.srv} nums=${n[0]}..${n[n.length - 1]}(${n.length})${gap ? ' GAP ' + gap : ''} seen=${s.seen[0]}..${s.seen[s.seen.length - 1]}(${s.seen.length}) view=${s.view} sc=${s.sh && s.sh.map(Math.round)} cur=${s.cur} hint=${JSON.stringify(s.hint)}`; };

test('精華區走一遍', async ({ page }) => {
  test.setTimeout(900000);
  const logs = attachConsole(page);
  let sent = '';
  page.on('websocket', (ws) => ws.on('framesent', (f) => (sent += Buffer.from(f.payload).toString('latin1'))));
  seed();
  await autoLoginBoot(page);
  const quiet = async (ms = 500) => { // 畫面與佇列連續 ms 沒動
    const t0 = Date.now(); let last = '', since = Date.now();
    while (Date.now() - t0 < 9000) { const s = await state(page); const k = JSON.stringify([s.st, s.mode, s.sel, s.srv, s.nums.length, s.sh, s.rows, s.idle, s.seen]); if (k !== last) { last = k; since = Date.now(); } else if (Date.now() - since >= ms && s.idle) break; await new Promise((r) => setTimeout(r, 40)); }
    return Math.max(0, since - t0);
  };
  let n = 0;
  const step = async (name, fn, { full = false, pic = false, ms } = {}) => {
    sent = ''; const t = Date.now();
    try { await fn(); } catch (e) { console.log(`STEP ${name} THREW ${String(e.message).slice(0, 400)}`); }
    const done = Date.now() - t; const took = await quiet(ms); const s = await state(page);
    console.log(`STEP ${++n} ${name} act=${done} took=${took} sent=${JSON.stringify(sent)}\n     ${brief(s)}`);
    if (s.view) { const bad = s.dom.filter((l) => { const m = /(\d+)[.X)]\S?\s+\S\s*(\S+)-(\d+)/.exec(l); return m && m[1] !== m[3]; }); if (bad.length) console.log('     MISMATCH ' + bad.slice(0, 3).join(' | ')); const names = new Set(s.dom.map((l) => (/\d+[.X)]\S?\s+\S\s*(\w+)-\d+/.exec(l) || [])[1]).filter(Boolean)); if (names.size > 1) console.log('     MIXED ' + [...names]); }
    if (full) console.log('     PTT\n' + s.rows.filter(Boolean).map((l) => '     |' + l).join('\n') + '\n     OURS\n' + s.main.filter((l) => l.trim()).map((l) => '     :' + l).join('\n'));
    if (pic) await page.screenshot({ path: `test-results/test-site-shots/${String(n).padStart(3, '0')}.jpg`, type: 'jpeg', quality: 40, scale: 'css' });
    return s;
  };
  const key = (k) => () => sendKey(page, k);
  const jump = (num) => async () => { for (const c of String(num)) { await sendKeyRaw(c); } await page.keyboard.press('Enter'); };
  const sendKeyRaw = async (c) => page.keyboard.press(c);
  const sweep = async (name, dy, max = 120) => step(name, async () => {
    const box = await page.locator('#mainContainer .listBodyView').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    const all = []; let same = 0;
    for (let i = 0; i < max && same < 8; i++) { const b = await state(page); await page.mouse.wheel(0, dy); await new Promise((r) => setTimeout(r, 60)); const s = await state(page); if (s.sh && b.sh && s.sh[0] === b.sh[0] && s.nums.length === b.nums.length) same++; else same = 0; for (const x of s.seen) if (!all.includes(x)) all.push(x); const c = s.seen.every((x, k) => !k || x === s.seen[k - 1] + 1); if (!c) console.log('     SEENGAP ' + s.seen); }
    all.sort((x, y) => x - y); console.log(`     swept ${all.length}: ${all[0]}..${all[all.length - 1]}`);
  }, { pic: true });
  try {
    // 文章列表要有一篇
    execFileSync(path.join(SITE, 'bin/post'), ['Gem', '[test] post 6', 'e2ebob', 'next.6'], { cwd: SITE });
    execFileSync(path.join(SITE, 'bin/post'), ['Gem', '[test] post 6', 'e2ebob', 'next.6'], { cwd: SITE });
    await gotoBoard(page, 'Gem');
    await step('board', async () => {}, { full: true, pic: true });
    await step('z', key('z'), { full: true, pic: true });
    await sweep('wheel-down', 240); await sweep('wheel-up', -240);
    for (const k of ['ArrowDown', 'ArrowDown', 'ArrowUp', 'PageDown', 'PageDown', 'PageDown', 'PageUp', 'End', 'Home', 'ArrowUp', 'End', 'ArrowDown', 'PageUp', 'Home']) await step(k, key(k), { pic: k === 'End' });
    await step('jump30', jump(30), { pic: true }); await step('jump999', jump(999)); await step('jump2', jump(2));
    await step('enter-many', key('Enter'), { full: true, pic: true });
    await sweep('many-down', 300); await step('many-Home', key('Home')); await step('many-End', key('End')); await sweep('many-up', -300);
    await step('many-jump100', jump(100)); await step('many-PgUp', key('PageUp')); await step('many-left', key('ArrowLeft'), { full: true });
    for (const [d, nm] of [[3, 'twenty'], [4, 'one'], [5, 'empty']]) { await step('goto ' + nm, jump(d)); await step('enter ' + nm, key('Enter'), { full: true, pic: true }); if (d === 3) { await sweep('twenty-down', 200, 20); await step('twenty End', key('End')); await step('twenty Home', key('Home')); } await step('left ' + nm, key('ArrowLeft')); }
    await step('goto mine', jump(6)); await step('enter mine', key('Enter'), { full: true, pic: true }); await step('mine down', key('ArrowDown')); await step('mine pgdn', key('PageDown')); await step('mine left', key('ArrowLeft'));
    // 沒有接管：連按進空的、滑鼠點
    await step('click twenty', async () => { const r = page.locator('#mainContainer .listBodyView [data-type="bbsline"]', { hasText: 'twenty' }).first(); const b = await r.boundingBox(); await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2); }, { ms: 900 });
    await step('left', key('ArrowLeft'));
    // 讀文章
    await step('jump8', jump(8)); await step('open 8', key('Enter'), { full: true, pic: true, ms: 1200 }); await step('End in article', key('End')); await step('back 8', key('ArrowLeft'), { full: true, pic: true });
    await sweep('wheel-down2', 240, 8); await step('jump25', jump(25)); await step('open 25', key('Enter'), { ms: 900 }); await step('f next', key('f'), { full: true, ms: 1200 }); await step('back after f', key('ArrowLeft'), { ms: 900 });
    await step('if still reading, left', async () => { if ((await state(page)).ps === 3) await sendKey(page, 'ArrowLeft'); });
    // 隱藏項目
    await step('jump9', jump(9), { full: true }); await step('open hidden 9', key('Enter'), { ms: 3500, full: true, pic: true }); await step('jump10', jump(10)); await step('open bm 10', key('Enter'), { ms: 3500, pic: true });
    await step('dir in hidden done', key('ArrowDown'));
    // 沒接管的鍵
    for (const k of ['b', 'e', 'l', 'v', 'V']) await step('key ' + k, key(k), { ms: 900 });
    await step('key t', key('t'), { ms: 900, full: true, pic: true }); await step('space', key('Space'), { ms: 900, full: true });
    await step('down native', key('ArrowDown')); await step('enter with tag', key('ArrowUp')); await step('key t again', key('ArrowUp')); await step('t off', key('t'), { ms: 900, full: true });
    await step('recover space', async () => { const s = await state(page); if (/按任意鍵|請按/.test(s.rows[s.rows.length - 1])) await sendKey(page, 'Space'); }, { ms: 900 });
    await step('/', key('/'), { full: true, pic: true }); await step('type', async () => { await page.keyboard.type('top-33'); await page.keyboard.press('Enter'); }, { full: true, ms: 900 });
    await step('?', key('?'), { full: true }); await step('type2', async () => { await page.keyboard.press('Enter'); }, { ms: 900 });
    await step('h', key('h'), { full: true, ms: 900 }); await step('h q', key('q'), { ms: 900, full: true }); await step('h again left?', async () => { const s = await state(page); if (!/精華列表/.test(s.rows[s.rows.length - 1])) await sendKey(page, 'ArrowLeft'); }, { ms: 900 });
    await step('i', key('i'), { full: true, ms: 1200 }); await step('i left', key('ArrowLeft'), { ms: 900 });
    await step('ctrl-y', key('Control+y'), { full: true, ms: 900 }); await step('sp', key('Space'), { ms: 900 });
    await step('z2', key('z'), { full: true }); await step('z 2.55', async () => { await page.keyboard.type('2.55'); await page.keyboard.press('Enter'); }, { full: true, ms: 1200 }); await step('z left', key('ArrowLeft'), { ms: 900 }); await step('z left2', async () => { if ((await state(page)).ps === 3 || !/many/.test((await state(page)).rows.join())) await sendKey(page, 'ArrowLeft'); }, { ms: 900, full: true });
    // 很快
    await step('home', key('Home')); await step('jump2b', jump(2)); await step('enter many', key('Enter'));
    await step('fast pgdn x8 enter', async () => { for (let i = 0; i < 8; i++) await page.keyboard.press('PageDown'); const want = (await state(page)).sel; await page.keyboard.press('Enter'); console.log('     want many-' + want); }, { full: true, ms: 1500 }); await step('back', key('ArrowLeft'), { ms: 900 });
    await step('fast End Enter', async () => { await page.keyboard.press('End'); await page.keyboard.press('Enter'); }, { ms: 1500, full: true }); await step('back', key('ArrowLeft'), { ms: 900 });
    await step('fast Home Enter', async () => { await page.keyboard.press('Home'); await page.keyboard.press('Enter'); }, { ms: 1500, full: true }); await step('back', key('ArrowLeft'), { ms: 900 });
    await step('wheel then enter', async () => { const box = await page.locator('#mainContainer .listBodyView').boundingBox(); await page.mouse.move(box.x + 300, box.y + 200); for (let i = 0; i < 6; i++) await page.mouse.wheel(0, 500); await page.keyboard.press('PageDown'); const want = (await state(page)).sel; await page.keyboard.press('Enter'); console.log('     want many-' + want); }, { ms: 1500, full: true }); await step('back', key('ArrowLeft'), { ms: 900 });
    await step('enter-left-enter-left', async () => { for (const k of ['Enter', 'ArrowLeft', 'Enter', 'ArrowLeft']) { await page.keyboard.press(k); await new Promise((r) => setTimeout(r, 250)); } }, { ms: 1500, full: true });
    await step('to top', async () => { for (let i = 0; i < 3; i++) { const s = await state(page); if (/《Gem》/.test(s.rows[0]) && /top-1 /.test(s.rows.join('\n'))) break; if (!/many/.test(s.rows.join())) break; await sendKey(page, 'ArrowLeft'); await new Promise((r) => setTimeout(r, 900)); } }, { full: true });
    // 退到列表，進文摘
    await step('leave z', key('ArrowLeft'), { full: true, pic: true, ms: 900 });
    await step('article list ok', key('ArrowUp'));
    await step('Tab', key('Tab'), { full: true, pic: true, ms: 900 }); await sweep('digest-down', 240); await step('digest jump 21', jump(21)); await step('digest open', key('Enter'), { full: true, ms: 1200 }); await step('digest back', key('ArrowLeft'), { ms: 900, full: true }); await step('digest leave', key('ArrowLeft'), { full: true, ms: 900, pic: true });
    await step('open article in list', key('Enter'), { ms: 1200 }); await step('back to list', key('ArrowLeft'), { ms: 900 });
    await step('z again', key('z'), { ms: 900 }); await step('digest via End', async () => { await pressAndSettle(page, 'End'); }); await step('enter digest', key('Enter'), { ms: 900, full: true }); await step('left', key('ArrowLeft'), { ms: 900 }); await step('left', key('ArrowLeft'), { ms: 900, full: true });
    // 手機
    await page.setViewportSize({ width: 412, height: 839 }); await applyPrefs(page, { mobileLayout: 'on' }); await new Promise((r) => setTimeout(r, 1500));
    await step('m list', async () => {}, { full: true, pic: true }); await step('m z', key('z'), { ms: 900, full: true, pic: true });
    const tap = (txt) => async () => { await page.locator('#mainContainer .essenceCard', { hasText: txt }).first().click(); };
    const cards = async () => console.log('     CARDS ' + JSON.stringify(await page.locator('#mainContainer .essenceCard').allInnerTexts()).slice(0, 900) + ' CRUMB ' + JSON.stringify(await page.locator('#mainContainer .essenceCrumb').allInnerTexts()));
    await cards(); await step('m tap many', tap('many'), { ms: 900, pic: true }); await cards(); await step('m tap many-3', tap('many-3'), { ms: 1200, full: true, pic: true }); await step('m back', key('ArrowLeft'), { ms: 900 }); await cards(); await step('m pgdn', key('PageDown'), { ms: 900, pic: true }); await cards(); await step('m left', key('ArrowLeft'), { ms: 900 }); await cards();
    await step('m tap one', tap('one'), { ms: 900 }); await cards(); await step('m left', key('ArrowLeft'), { ms: 900 }); await step('m tap empty', tap('empty'), { ms: 900, pic: true, full: true }); await step('m left', key('ArrowLeft'), { ms: 900 });
    await step('m hidden', tap('top-9'), { ms: 900, pic: true }); await step('m left', key('ArrowLeft'), { ms: 900, full: true, pic: true });
    // 手機 → 桌機之間切換
    await step('m z2', key('z'), { ms: 900 }); await step('to desktop in essence', async () => { await applyPrefs(page, { mobileLayout: 'off' }); await page.setViewportSize({ width: 1280, height: 720 }); }, { ms: 1500, pic: true, full: true }); await step('d End', key('End'), { ms: 900 }); await step('to mobile in essence', async () => { await page.setViewportSize({ width: 412, height: 839 }); await applyPrefs(page, { mobileLayout: 'on' }); }, { ms: 1500, pic: true, full: true });
  } finally { console.log('LOGS ' + logs.slice(-60).join('\n')); }
});
