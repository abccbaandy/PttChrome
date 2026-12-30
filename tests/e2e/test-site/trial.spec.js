// 試做，不合併：提案 #96（改自己發過的文章）、#97（整理我的最愛）還沒驗證的點，在測試站上看一次。
// 每一步把 80x24 的畫面印出來；答案從 job log 讀，不當測試用（單一步驟失敗只印 FAILED）。
const fs = require('fs');
const path = require('path');
const { test } = require('@playwright/test');
const { autoLoginBoot, waitScreenIdle } = require('../helpers/ptt');
const { E2E_LOCALE } = require('../e2e_locale');

const HOME = process.env.PTT_TEST_HOME || '/tmp/ptt-test-site';
const NATIVE = {
  enableEasyReading: false,
  enableEasyReadingList: false,
  enableBoardListSmoothScroll: false,
  searchKeyOpensModal: false,
  enableEditorInput: false,
  enableHelpMenuPopup: false,
  enableOpenCache: false,
  enableUnknownScreens: false,
};
const K = { up: '\x1b[A', down: '\x1b[B', right: '\x1b[C', left: '\x1b[D', pgdn: '\x1b[6~', bof: '\x1d', eof: '\x14', end: '\x05', home: '\x01', ctrlX: '\x18', ctrlY: '\x19', ctrlK: '\x0b', ctrlV: '\x16', ctrlQ: '\x11', ctrlU: '\x15', ctrlP: '\x10', ctrlC: '\x03' };

const log = (s) => console.log(String(s).split('\n').map((l) => `T| ${l}`).join('\n'));
const screen = (page) =>
  page.evaluate(() => {
    const b = window.__app.buf;
    const rows = [];
    for (let r = 0; r < b.rows; r++) rows.push(b.getRowText(r, 0, b.cols).replace(/ +$/, ''));
    return { rows, y: b.cur_y, x: b.cur_x };
  });
const snap = async (page, label) => {
  const s = await screen(page);
  log(`=== ${label}（游標 列${s.y} 欄${s.x}）\n${s.rows.map((r, i) => `${String(i).padStart(2)}|${r}`).join('\n')}`);
  return s;
};
const bottom = async (page, label, n = 4) => {
  const s = await screen(page);
  log(`--- ${label}（游標 列${s.y} 欄${s.x}）\n${s.rows.slice(-n).map((r, i) => `${24 - n + i}|${r}`).join('\n')}`);
  return s;
};
const shot = (page, name) =>
  page.screenshot({ path: `test-results/test-site-shots/${name}.jpg`, type: 'jpeg', quality: 50 }).catch(() => {});

// 送出後等畫面（含游標）變了、停下來。沒變最多等 ms。
async function send(page, keys, { ms = 3000, conv = false, quiet = 120 } = {}) {
  const sig = async () => JSON.stringify(await screen(page));
  const before = await sig();
  await page.evaluate(([k, c]) => (c ? window.__app.conn.convSend(k) : window.__app.conn.send(k)), [keys, conv]);
  const until = Date.now() + ms;
  let last = before;
  while (Date.now() < until && (last = await sig()) === before) await page.waitForTimeout(20);
  if (last === before) return false;
  let since = Date.now();
  while (Date.now() - since < quiet) {
    await page.waitForTimeout(25);
    const now = await sig();
    if (now !== last) {
      last = now;
      since = Date.now();
    }
  }
  await waitScreenIdle(page).catch(() => {});
  return true;
}
async function until(page, re, what, ms = 15000) {
  const end = Date.now() + ms;
  let s;
  while (Date.now() < end) {
    s = await screen(page);
    if (re.test(s.rows.join('\n'))) return s;
    await page.waitForTimeout(50);
  }
  await snap(page, `等不到 ${what}`);
  throw new Error(`等不到 ${what}`);
}
// 一個步驟失敗不影響後面的。
async function step(name, fn) {
  log(`######## ${name}`);
  try {
    return await fn();
  } catch (e) {
    log(`FAILED ${name}: ${e.message.split('\n')[0]}`);
    return null;
  }
}
const boot = (page, prefs) => autoLoginBoot(page, { prefs: { ...NATIVE, ...prefs } });

// ---------- 文章 ----------
const BOARD_DIR = path.join(HOME, 'boards/T/Test');
const big5 = (b) => new TextDecoder('big5').decode(b);
// 看板上標題含 title 的那個文章檔（站台自己產生的完整文章）。
function articleFile(title) {
  const hit = fs
    .readdirSync(BOARD_DIR)
    .filter((f) => /^M\.\d+\.A/.test(f))
    .map((f) => path.join(BOARD_DIR, f))
    .filter((f) => big5(fs.readFileSync(f)).split('\n').slice(0, 3).join('\n').includes(title));
  return hit[hit.length - 1];
}
const readArticle = (title) => {
  const f = articleFile(title);
  return f ? big5(fs.readFileSync(f)).split('\n') : null;
};
const vis = (l) => JSON.stringify(l.replace(/\x1b/g, '<ESC>'));
function diffLines(label, a, b) {
  const n = Math.max(a.length, b.length);
  const out = [];
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) out.push(`  第 ${i + 1} 行：${a[i] === undefined ? '（沒有）' : vis(a[i])} → ${b[i] === undefined ? '（沒有）' : vis(b[i])}`);
  log(`${label}：${a.length} 行對 ${b.length} 行，${out.length} 行不同${out.length ? '\n' + out.slice(0, 20).join('\n') : ''}`);
}
async function toBoard(page, name) {
  await send(page, 's');
  await until(page, /請輸入看板名稱|選擇看板/, '看板名稱提示');
  await send(page, `${name}\r`);
  for (let i = 0; i < 4; i++) {
    const s = await screen(page);
    if (/文章選讀|文章列表/.test(s.rows[23]) || /^\s*編號/.test(s.rows[2])) return;
    await send(page, ' ');
  }
}
// raw：內文是位元組字串（含 ^U 開頭的色碼），中文先在頁面裡轉 Big5。
async function post(page, title, lines) {
  await send(page, K.ctrlP);
  let typed = false;
  for (let i = 0; i < 12; i++) {
    const s = await screen(page);
    const all = s.rows.join('\n');
    const at = s.rows[s.y];
    if (/順利貼出佈告/.test(all)) {
      await send(page, ' ');
      return;
    }
    if (/編輯文章/.test(s.rows[23])) {
      if (typed) throw new Error('存檔後又回到編輯器');
      await send(page, lines.join('\r'), { conv: true, quiet: 400 });
      typed = true;
      await send(page, K.ctrlX);
      await bottom(page, '發文 ^X', 24);
      await send(page, 's\r', { quiet: 300 });
    } else if (/^標題：/.test(at)) await send(page, `${title}\r`, { conv: true });
    else await send(page, '\r');
  }
  await snap(page, '發文沒走完');
  throw new Error('發文沒走完');
}
async function openEditor(page) {
  await send(page, '\x1b[4~'); // End：最後一篇
  await send(page, 'E');
  await until(page, /編輯文章/, '編輯器', 8000);
}
const statusPos = (s) => {
  const m = /(\d+):\s*(\d+)\s*$/.exec(s.rows[23]);
  return m ? { line: Number(m[1]), col: Number(m[2]) } : null;
};
// 從編輯器一頁頁讀回原文。
async function readEditor(page) {
  const t0 = Date.now();
  let keys = 0;
  await send(page, K.eof);
  keys++;
  const total = statusPos(await screen(page)).line;
  await send(page, K.bof);
  keys++;
  const out = [];
  for (;;) {
    const s = await screen(page);
    const top = statusPos(s).line - 1 - s.y;
    for (let y = 0; y < 23 && top + y < total; y++) {
      const seen = out[top + y];
      if (seen !== undefined && seen !== s.rows[y]) log(`重疊的第 ${top + y + 1} 行兩次讀到不同`);
      out[top + y] = s.rows[y];
    }
    if (top + 23 >= total) break;
    await send(page, K.pgdn);
    keys++;
  }
  log(`讀回 ${total} 行，送了 ${keys} 個鍵，${Date.now() - t0} ms（含每頁等畫面停 120ms）`);
  return out;
}
async function abandon(page) {
  await send(page, K.ctrlX);
  await send(page, 'a\r');
}
// 一列的顏色分段：[前景/背景]字。
const attrs = (page, y) =>
  page.evaluate((row) => {
    const line = window.__app.buf.lines[row];
    let out = '';
    let last = null;
    for (const c of line) {
      const key = `${c.getFg()}/${c.getBg()}`;
      if (key !== last) out += `[${key}]`;
      last = key;
      out += c.ch;
    }
    return out.replace(/ +$/, '');
  }, y);
// 每一格的寬字第二格 ch 是空的，直接印會少字 ⇒ 只拿來看 * 的顏色。

const SIXTY = (() => {
  const l = Array.from({ length: 60 }, (_, i) => `第 ${i + 1} 行：六十行的內文 abc`);
  l[4] = '';
  l[5] = '';
  l[7] = '行尾有三個空白   ';
  l[8] = '行尾有全形空白\u3000';
  l[9] = '    行首四個空白';
  l[10] = '\u3000\u3000行首兩個全形空白';
  l[11] = '> 行首是大於';
  l[12] = ': 行首是冒號';
  l[13] = '※ 引述《e2ebob (鮑伯)》之銘言：';
  l[14] = '~';
  l[15] = '--';
  l[16] = '上面那行是兩個減號';
  l[17] = 'x'.repeat(78);
  l[18] = '◆ 菱形開頭 https://example.com/a?b=c&d=1';
  l[19] = '   ';
  l[20] = '字'.repeat(39);
  l[56] = '--';
  l[57] = '自己打的簽名第一行';
  l[58] = '※ 發信站: 假的一行';
  return l;
})();

// 不經編輯器，直接用站台工具放一篇（一字雙色、Tab、行尾空白、超過 511 位元組的行，自己打不出來）。
function seedPost(title, body) {
  const { execFileSync } = require('child_process');
  const enc = (t) => execFileSync('iconv', ['-f', 'UTF-8', '-t', 'BIG5'], { input: t });
  const f = path.join(HOME, 'trial.txt');
  fs.writeFileSync(f, Buffer.concat([enc(`作者: e2ealice (愛麗絲) 看板: Test\n標題: ${title}\n時間: Wed Dec 30 10:00:00 2026\n\n`), ...body.map((x) => (Buffer.isBuffer(x) ? x : enc(x))), enc('\n--\n※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 127.0.0.1\n')]));
  // 標題用英數字，不必轉碼。
  log(execFileSync('bin/post', ['Test', title, 'e2ealice', f], { cwd: HOME, env: { ...process.env, TZ: 'Asia/Taipei' } }).toString('latin1'));
}
const rawLines = (title) => {
  const b = fs.readFileSync(articleFile(title)).toString('latin1');
  return b.split('\n');
};

test('E 特殊內容', async ({ page }) => {
  test.setTimeout(240000);
  const T = 'trial special';
  await step('放文章', async () => {
    const half = Buffer.from('\xa4\x1b[1;33m\xa4\x1b[m tail\n', 'latin1');
    seedPost(T, ['第一行\n', half, '有\tTab 的一行\n', '行尾三個空白   \n', `${'長'.repeat(300)}尾\n`, '後面一行\n', '最後一行內文\n']);
  });
  await boot(page);
  await step('E', async () => {
    await toBoard(page, 'Test');
    const f0 = rawLines(T);
    log(`原檔：\n${f0.map((l) => vis(l).slice(0, 120) + ` (${l.length} bytes)`).join('\n')}`);
    await openEditor(page);
    const s = await snap(page, 'E 打開');
    for (let y = 4; y < 14; y++) log(`第 ${y + 1} 行顏色：${await attrs(page, y)}`);
    await shot(page, 'e-open');
    const at = s.rows.findIndex((r) => r.startsWith('最後一行內文'));
    for (let i = 0; i < at; i++) await send(page, K.down, { ms: 800, quiet: 30 });
    await send(page, K.ctrlK);
    await send(page, '只改這一行', { conv: true });
    await send(page, K.ctrlX);
    await send(page, 's\r', { quiet: 500 });
    const f1 = rawLines(T);
    log(`存檔後：\n${f1.map((l) => vis(l).slice(0, 120) + ` (${l.length} bytes)`).join('\n')}`);
  });
});

// ---------- 我的最愛 ----------
const FAV = path.join(HOME, 'home/e/e2ealice/.fav');
const favState = () => {
  if (!fs.existsSync(FAV)) return '沒有 .fav';
  const b = fs.readFileSync(FAV);
  return `${b.length} bytes 時間 ${fs.statSync(FAV).mtimeMs.toFixed(0)} 內容 ${b.toString('hex').slice(0, 200)}`;
};
async function favWritten(before, ms = 6000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (favState() !== before) return `斷線後 ${Date.now() - t0} ms 寫了檔：${favState()}`;
    await new Promise((r) => setTimeout(r, 30));
  }
  return `等了 ${ms} ms 沒有寫檔`;
}
const order = async (page, label) => {
  const s = await screen(page);
  const rows = s.rows.slice(3, 23).filter((r) => /^[>●\s]*\d+/.test(r));
  log(`順序（${label}，游標在列 ${s.y - 2}）：\n${rows.join('\n')}`);
  return s;
};
async function toFav(page) {
  await send(page, 'f');
  await send(page, '\r');
  await until(page, /我的最愛|看板列表/, '我的最愛');
}
// 有備用的 context：同一個帳號再登入一次。
async function another(browser, prefs) {
  const context = await browser.newContext({ baseURL: 'http://localhost:8080', locale: E2E_LOCALE });
  const page = await context.newPage();
  await boot(page, prefs);
  return page;
}
const drop = async (page) => {
  await page.evaluate(() => window.__app.conn.abort());
};
const move = async (page, from, to) => {
  await send(page, `${from}\r`, { ms: 1000 });
  await send(page, 'M');
  await send(page, `${to}\r`);
};

test('F 正常離站', async ({ page }) => {
  test.setTimeout(120000);
  await boot(page);
  await step('F', async () => {
    await toFav(page);
    for (const b of ['Test', 'SYSOP']) {
      await send(page, 'a');
      await send(page, `${b}\r`);
    }
    await send(page, K.left);
    await send(page, 'g');
    await send(page, '\r');
    await send(page, 'y\r', { quiet: 600 });
    const f = favState();
    log(`離站畫面還在時：${f}`);
    await page.evaluate(() => window.__app.conn.send(' '));
    log(await favWritten(f));
  });
});
