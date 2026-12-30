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

test('A1 讀回六十行', async ({ page }) => {
  test.setTimeout(240000);
  await boot(page);
  await step('A1', async () => {
    await toBoard(page, 'Test');
    await post(page, '試驗六十行', SIXTY);
    const file = readArticle('試驗六十行');
    log(`發出去之後的文章檔（${file.length} 行）頭 5 行、尾 8 行：\n${[...file.slice(0, 5), '…', ...file.slice(-8)].map(vis).join('\n')}`);
    await openEditor(page);
    await snap(page, 'A1 編輯器第一頁');
    const got = await readEditor(page);
    await snap(page, 'A1 編輯器最後一頁');
    diffLines('打進去的 → 編輯器讀回來的', SIXTY, got);
    await abandon(page);
    await bottom(page, 'A1 放棄之後', 24);
    diffLines('放棄後的文章檔', file, readArticle('試驗六十行'));
  });
});

test('A2 長行', async ({ page }) => {
  test.setTimeout(240000);
  await boot(page);
  await step('A2', async () => {
    const ruler = (n) => Array.from({ length: n }, (_, i) => ((i + 1) % 10 === 0 ? String.fromCharCode(65 + (((i + 1) / 10 - 1) % 26)) : String((i + 1) % 10))).join('');
    const lines = ['短的一行', ruler(78), ruler(79), ruler(80), ruler(81), ruler(100), '字'.repeat(39), `a${'字'.repeat(39)}`, '字'.repeat(40), `a${'字'.repeat(60)}`, ruler(200), ruler(500), '最後一行 '.repeat(3)];
    await toBoard(page, 'Test');
    await post(page, '試驗長行', lines);
    diffLines('打進去的 → 文章檔（扣掉檔頭四行）', lines, readArticle('試驗長行').slice(4));
    await openEditor(page);
    await snap(page, 'A2 剛打開');
    await shot(page, 'a2-open');
    for (let i = 0; i < lines.length; i++) {
      await send(page, K.end, { ms: 600 });
      const s = await screen(page);
      const w = [...lines[i]].reduce((n, c) => n + (c.charCodeAt(0) < 128 ? 1 : 2), 0);
      log(`第 ${i + 1} 行（${w} 欄）按 End：底列 ${JSON.stringify(s.rows[23].slice(-16))} 游標欄 ${s.x}，這列畫面：${JSON.stringify(s.rows[s.y])}`);
      if ([5, 9, 10].includes(i)) await snap(page, `A2 第 ${i + 1} 行按 End 之後整頁`);
      if (i === 10) await shot(page, 'a2-end');
      await send(page, K.home, { ms: 600 });
      await send(page, K.down, { ms: 600 });
    }
    await send(page, K.bof);
    for (let i = 0; i < 5; i++) await send(page, K.down, { ms: 600 });
    // 用 → 一格格走：什麼時候開始捲。
    for (let i = 1; i <= 80; i++) {
      await send(page, K.right, { ms: 600, quiet: 30 });
      if (i >= 77) {
        const s = await screen(page);
        log(`第 6 行按 → 第 ${i} 次：游標欄 ${s.x} 底列 ${JSON.stringify(s.rows[23].slice(-10))} 畫面 ${JSON.stringify(s.rows[s.y].slice(0, 20))}`);
      }
    }
    await abandon(page);
  });
});

test('A3 色碼', async ({ page }) => {
  test.setTimeout(240000);
  await boot(page);
  await step('A3', async () => {
    const U = K.ctrlU;
    const lines = [
      '真的星號：* ** *[1;31m 這是打出來的字，不是色碼',
      `${U}[1;31m紅字${U}[m後面普通`,
      `${U}[1;33;44m黃字藍底*裡面有星號*${U}[0m尾`,
      `${U}[m`,
      `只有開頭沒有關 ${U}[1;32m綠到底`,
      `下一行${U}*s 是 PTT 代換碼`,
      `游離的 ${U} 後面沒有色碼`,
      '最後一行 * 星號',
    ];
    await toBoard(page, 'Test');
    await post(page, '試驗色碼', lines);
    const file = readArticle('試驗色碼');
    log(`文章檔：\n${file.map(vis).join('\n')}`);
    await openEditor(page);
    await snap(page, 'A3 編輯器（預設）');
    for (let y = 0; y < 9; y++) log(`預設 第 ${y + 1} 行顏色：${await attrs(page, y)}`);
    await shot(page, 'a3-plain');
    await send(page, K.ctrlV);
    await snap(page, 'A3 ^V 之後');
    for (let y = 0; y < 9; y++) log(`^V 第 ${y + 1} 行顏色：${await attrs(page, y)}`);
    await shot(page, 'a3-ansi');
    await send(page, K.ctrlV);
    // 換掉沒有色碼的一行、存檔，色碼的行有沒有變。
    for (let i = 0; i < 7; i++) await send(page, K.down, { ms: 800 });
    await send(page, K.ctrlK);
    await send(page, '改過的最後一行', { conv: true });
    await send(page, K.ctrlX);
    await send(page, 's\r', { quiet: 400 });
    await snap(page, 'A3 存檔後');
    diffLines('改一行存檔 前 → 後', file, readArticle('試驗色碼'));
  });
});

test('A4 改一行', async ({ page }) => {
  test.setTimeout(240000);
  await boot(page);
  await step('A4', async () => {
    const T = '試驗改一行';
    const lines = SIXTY.slice(0, 30);
    await toBoard(page, 'Test');
    await post(page, T, lines);
    const f0 = readArticle(T);
    const name0 = articleFile(T);
    await openEditor(page);
    for (let i = 0; i < 14; i++) await send(page, K.down, { ms: 800, quiet: 30 });
    await bottom(page, '走到第 15 行', 10);
    await send(page, `${K.ctrlY}`);
    await bottom(page, '^Y 之後', 24);
    await send(page, '新的第十五行（^Y 再打字再 Enter）\r', { conv: true });
    await snap(page, '打完新的一行');
    await send(page, K.ctrlX);
    await snap(page, 'A4 ^X 之後問什麼');
    await send(page, 's');
    await send(page, '\r', { quiet: 500 });
    await snap(page, 'A4 存檔之後');
    const f1 = readArticle(T);
    diffLines('^Y 換一行存檔 前 → 後', f0, f1);
    log(`檔名 ${path.basename(name0)} → ${path.basename(articleFile(T))}`);

    await step('A4 ^K 換一行', async () => {
      await openEditor(page);
      for (let i = 0; i < 20; i++) await send(page, K.down, { ms: 800, quiet: 30 });
      await send(page, K.ctrlK);
      await send(page, '新的第二十一行（^K 再打字）', { conv: true });
      await send(page, K.ctrlX);
      await send(page, 's\r', { quiet: 500 });
      await bottom(page, '存檔之後', 24);
      diffLines('^K 換一行存檔 前 → 後', f1, readArticle(T));
    });
    const f2 = readArticle(T);
    await step('A4 改了之後 ^X a', async () => {
      await openEditor(page);
      await send(page, `${K.ctrlY}${K.ctrlY}`);
      await send(page, '不要存的字', { conv: true });
      await send(page, K.ctrlX);
      await send(page, 'a\r', { quiet: 400 });
      await bottom(page, '^X a 之後', 24);
      diffLines('^X a 放棄 前 → 後', f2, readArticle(T));
    });
    await step('A4 改了之後 ^Q', async () => {
      await openEditor(page);
      await send(page, `${K.ctrlY}不要存`, { conv: true });
      await send(page, K.ctrlQ);
      await bottom(page, '^Q 問什麼', 24);
      await send(page, 'y', { quiet: 400 });
      await bottom(page, '^Q y 之後', 24);
      diffLines('^Q y 放棄 前 → 後', f2, readArticle(T));
    });
    await step('A4 什麼都沒改就存', async () => {
      await openEditor(page);
      await send(page, K.ctrlX);
      await send(page, 's\r', { quiet: 500 });
      diffLines('沒改就存 前 → 後', f2, readArticle(T));
    });
    await step('A4 編輯到一半斷線', async () => {
      await openEditor(page);
      await send(page, `${K.ctrlY}斷線前打的字`, { conv: true });
      await page.evaluate(() => window.__app.conn.abort());
      await page.waitForTimeout(2000);
      diffLines('編輯中斷線 前 → 後', f2, readArticle(T).map((l) => l));
      const h = path.join(HOME, 'home/e/e2ealice');
      log(`家目錄：${fs.readdirSync(h).join(' ')}`);
      // 收掉備份，免得下一個 test 登入被問「有一篇文章尚未完成」。
      for (const f of ['bak']) if (fs.existsSync(path.join(h, f))) {
        log(`bak 開頭：${vis(big5(fs.readFileSync(path.join(h, f))).slice(0, 60))}`);
        fs.unlinkSync(path.join(h, f));
      }
    });
  });
});

test('A5 自己也留過言', async ({ page }) => {
  test.setTimeout(240000);
  await boot(page);
  await step('A5', async () => {
    const T = '試驗自己留言';
    await toBoard(page, 'Test');
    await post(page, T, ['第一行', '第二行', '第三行']);
    await send(page, '\x1b[4~');
    await send(page, 'X');
    for (let i = 0; i < 6; i++) {
      const s = await bottom(page, `A5 留言第 ${i + 1} 步`, 6);
      const near = s.rows.slice(-5).join('\n');
      if (/文章列表|文章選讀/.test(s.rows[23]) && i > 0) break;
      if (/確定|\[y\/N\]|\[Y\/n\]/i.test(near)) await send(page, 'y\r', { quiet: 400 });
      else if (/任意鍵/.test(near)) await send(page, ' ');
      else if (s.rows[s.y].slice(0, 40).includes('e2ealice') || /留言/.test(near)) await send(page, '自己的留言\r', { conv: true, quiet: 300 });
      else await send(page, '\r');
    }
    const f0 = readArticle(T);
    log(`留言後的文章檔：\n${f0.map(vis).join('\n')}`);
    await send(page, '\x1b[4~');
    await send(page, 'E');
    await snap(page, 'A5 列表上按 E');
    await send(page, '\r');
    await bottom(page, 'A5 直接按 Enter', 24);
    await send(page, 'E');
    await send(page, '1');
    await bottom(page, 'A5 按 1（還沒 Enter）', 3);
    if (!/編輯文章/.test((await screen(page)).rows[23])) await send(page, '\r');
    await snap(page, 'A5 選 1 之後');
    await send(page, K.ctrlK);
    await send(page, '改過的第一行', { conv: true });
    await send(page, K.ctrlX);
    await send(page, 's\r', { quiet: 500 });
    await bottom(page, 'A5 存檔後', 24);
    diffLines('有留言的文章改一行 前 → 後', f0, readArticle(T));
    await send(page, '\r');
    await snap(page, 'A5 打開文章');
    await send(page, 'E');
    await bottom(page, 'A5 在文章裡按 E', 24);
    await send(page, 'q\r');
    await bottom(page, 'A5 答 q 之後', 24);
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

test('B1 加四個、搬兩個、直接斷線', async ({ page, browser }) => {
  test.setTimeout(300000);
  await boot(page);
  await step('B1a 加看板與 M 的畫面', async () => {
    log(`一開始：${favState()}`);
    await toFav(page);
    await snap(page, '一開始的我的最愛');
    for (const b of ['Test', 'Rated', 'NextRead', 'SYSOP']) {
      await send(page, 'a');
      if (b === 'Test') await snap(page, '按 a');
      await send(page, `${b}\r`);
    }
    await snap(page, '加了四個');
    log(`加完（還沒離開）：${favState()}`);
    await send(page, '3\r', { ms: 1000 });
    await bottom(page, '3 Enter 跳到第 3 個', 24);
    await send(page, 'M');
    await snap(page, '第 3 個按 M');
    await send(page, '1\r');
    await snap(page, '輸入 1 之後');
    await move(page, 4, 2);
    await order(page, '再把第 4 個搬到第 2 個');
  });
  await step('B1b 直接斷線', async () => {
    const before = favState();
    log(`斷線前：${before}`);
    await drop(page);
    log(await favWritten(before));
    const p2 = await another(browser);
    await toFav(p2);
    await order(p2, '直接斷線、重新登入');
    await move(p2, 1, 4);
    await order(p2, '第 1 個搬到第 4 個');
    const b2 = favState();
    await send(p2, K.left);
    await bottom(p2, '← 之後', 24);
    log(`← 回主選單之後：${favState() === b2 ? '沒有寫檔' : '寫檔了 ' + favState()}`);
    await drop(p2);
    log(await favWritten(b2));
    await p2.context().close();
    const p3 = await another(browser);
    await toFav(p3);
    await order(p3, '← 到主選單後斷線、重新登入');
    await p3.context().close();
    await new Promise((r) => setTimeout(r, 1500));
  });
});

test('B2 舊連線還在時重新登入', async ({ page, browser }) => {
  test.setTimeout(300000);
  await boot(page);
  await step('B2a 踢掉舊的（Y）', async () => {
    await toFav(page);
    await order(page, 'A 登入');
    await move(page, 4, 1);
    await order(page, 'A 把第 4 個搬到第 1 個，不離開');
    const before = favState();
    const p2 = await another(browser, { autoLoginDupConn: 'Y' });
    log(`B 登入（答 Y）之後：${favState() === before ? '沒有寫檔' : '寫檔了'}`);
    await toFav(p2);
    await order(p2, 'B 看到的');
    // 不踢（N）：C 進來看到舊的；兩邊各改各的，後斷的蓋掉先斷的。
    await step('B2b 不踢（N）', async () => {
      await move(p2, 1, 3);
      await order(p2, 'B 把第 1 個搬到第 3 個，不離開');
      const p3 = await another(browser, { autoLoginDupConn: 'N' });
      await toFav(p3);
      await order(p3, 'C 登入（答 N）看到的');
      await move(p3, 4, 1);
      await order(p3, 'C 把第 4 個搬到第 1 個');
      let f = favState();
      await drop(p2);
      log(`B 斷線：${await favWritten(f)}`);
      f = favState();
      await drop(p3);
      log(`C 斷線：${await favWritten(f)}`);
      await p2.context().close();
      await p3.context().close();
      const p4 = await another(browser);
      await toFav(p4);
      await order(p4, '最後留下來的');
      await p4.context().close();
      await new Promise((r) => setTimeout(r, 1500));
    });
  });
});

test('B3 編號、範圍、新文章模式、關鍵字、目錄', async ({ page }) => {
  test.setTimeout(300000);
  await boot(page);
  await toFav(page);
  await step('B3a 超出範圍', async () => {
    await order(page, '開始');
    await send(page, '2\r', { ms: 1000 });
    for (const v of ['0', '5', '99', 'abc', '', '-1']) {
      await send(page, 'M');
      await send(page, `${v}\r`);
      await bottom(page, `M 輸入 ${JSON.stringify(v)}`, 3);
      if (/任意鍵/.test((await screen(page)).rows[23])) await send(page, ' ');
    }
    await send(page, 'M');
    await send(page, K.ctrlC);
    await bottom(page, 'M 之後按 ^C', 3);
    if (/任意鍵/.test((await screen(page)).rows[23])) await send(page, ' ');
    await order(page, '都不成立之後');
    await send(page, 'M');
    await send(page, '12345');
    await bottom(page, 'M 連打 12345', 3);
    await send(page, '\r');
    if (/任意鍵/.test((await screen(page)).rows[23])) await send(page, ' ');
  });
  await step('B3b 分隔線與目錄', async () => {
    await send(page, '3\r', { ms: 1000 });
    await send(page, 'L');
    await snap(page, '第 3 個按 L');
    await send(page, '5\r', { ms: 1000 });
    await send(page, 'g');
    await snap(page, '第 5 個按 g');
    await send(page, 'T');
    await bottom(page, 'T 改名', 3);
    await send(page, `${K.ctrlY}`);
    await send(page, '我的目錄\r', { conv: true });
    await order(page, 'T 改名後');
    await move(page, 1, 4);
    await order(page, '有分隔線：第 1 個搬到第 4 個');
    await send(page, 'd');
    await bottom(page, 'd 問什麼', 3);
    await send(page, 'n\r');
  });
  await step('B3c 新文章模式', async () => {
    await send(page, 'c');
    await snap(page, '按 c');
    await send(page, '\x1b[1~', { ms: 1000 });
    const s = await screen(page);
    log(`Home 後游標列 ${s.y - 2}`);
    await send(page, 'M');
    await bottom(page, 'c 模式按 M', 24);
    await send(page, '3\r');
    await snap(page, 'c 模式：第 1 個搬到 3');
    await send(page, 'c');
    await order(page, '再按 c 切回來');
  });
  await step('B3d 關鍵字', async () => {
    await send(page, '/');
    await bottom(page, '按 /', 24);
    await send(page, '測試\r', { conv: true });
    await snap(page, '關鍵字結果');
    await send(page, 'M');
    await snap(page, '關鍵字時按 M');
    if (/任意鍵|←/.test((await screen(page)).rows[23])) await send(page, ' ');
    await send(page, 'd');
    await bottom(page, '關鍵字時按 d', 3);
    await send(page, 'n\r');
    await send(page, K.left);
    await order(page, '← 之後');
  });
});
