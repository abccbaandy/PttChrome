// Android App 的原生選字（docs/mobile.md「App 長按選字」）：長按內文與推文直接選字、選字列上的快速搜尋與
// 「這則推文」、系統複製與分享、列表卡片的「選取文字」。觸控走 OS 的 input injection，選字列是真的系統選字列（SelectionWebView.kt）。
//
// 選字列是另一個視窗，UIAutomator 讀不到 ⇒ debug APK 把上面的項目與位置寫進 logcat（tag PttSelect）：
//   menu  複製|Google 搜尋|分享|…            這條選字列的全部項目，照順序
//   shown 複製@180,300|Google 搜尋@320,300|⋮@…   現在畫面上看得見的（含展開後的「⋮」清單）
//   action google https://…             按了我們的項目、網頁回的網址
//   share "…"                           按了「分享」、交給分享面板的文字（MainActivity.startActivity）
const { test, expect, webviewOrigin, restoreScreenSize } = require('./fixtures');
const { toDevicePoint, parseResumedPackage } = require('./android_env');
const { loadCassette } = require('../helpers/replay');
const {
  byKey,
  keyevent,
  openScreen,
  openListCards,
  recordTouches,
  checkLanding,
  collectSent,
  sentText,
  resumedActivity,
  waitChromeOpened,
} = require('./screen');

const article = loadCassette('stock-huang');
const list = loadCassette('cchat-list-nav');
const CONTEXT_SHEET = '[data-sheet="context"]';
const GOOGLE = 'Google 搜尋';
const COMMENT = '這則推文';
const PREFS = { enableEasyReading: true };
const CUSTOM = ['維基百科', '名字特別長的自訂搜尋網站', '露天市集', '地圖'].map((name, i) => ({
  id: `c${i + 1}`,
  name,
  urlTemplate: `https://c${i + 1}.example/?q=%s`,
  match: 'any',
  enabled: true,
}));

const log = async (device, kind) =>
  String(await device.shell('logcat -d -v raw -s PttSelect:I'))
    .split('\n')
    .filter((l) => l.startsWith(`${kind} `))
    .map((l) => l.slice(kind.length + 1).trim());
const lastMenu = async (device) => ((await log(device, 'menu')).pop() || '').split('|');
// 現在看得見的項目 → 螢幕座標（device px）。
const shownItems = async (device) =>
  Object.fromEntries(
    ((await log(device, 'shown')).pop() || '')
      .split('|')
      .filter(Boolean)
      .map((s) => {
        const at = s.lastIndexOf('@');
        const [x, y] = s.slice(at + 1).split(',').map(Number);
        return [s.slice(0, at), { x, y }];
      })
  );
// 等選字列上看得到某一項，回它的位置。位置要連兩次一樣（選字列打開有動畫）。
async function itemAt(device, label) {
  let last = null;
  await expect
    .poll(
      async () => {
        const at = (await shownItems(device))[label];
        const same = !!at && !!last && at.x === last.x && at.y === last.y;
        last = at;
        return same;
      },
      { timeout: 15000, intervals: [600], message: `選字列上沒有「${label}」` }
    )
    .toBe(true)
    .catch(async (e) => {
      const tail = String(await device.shell('logcat -d -v raw -s PttSelect:I')).trim().split('\n').slice(-8).join('\n');
      throw new Error(`${e.message}\nPttSelect：\n${tail}`);
    });
  return last;
}
async function tapItem(device, label) {
  const p = await itemAt(device, label);
  await device.shell(`input tap ${p.x} ${p.y}`);
}
const openedUrl = async (device) => {
  await expect.poll(async () => (await log(device, 'action')).length, { timeout: 10000 }).toBeGreaterThan(0);
  return (await log(device, 'action')).pop().split(' ');
};
// 按了快速搜尋、外部瀏覽器到前景之後叫回 App（同一個 Activity，頁面還在）。
async function backToApp({ device, activity, pkg }) {
  await waitChromeOpened(device, appTask);
  await device.shell(`am start -n ${activity}`);
  await expect.poll(() => inFront(device), { timeout: 15000 }).toBe(pkg);
}
const inFront = (device) => device.shell('dumpsys activity activities').then((b) => parseResumedPackage(String(b)));

const selection = (page) =>
  page.evaluate(() => {
    const s = getSelection();
    if (!s.rangeCount || s.isCollapsed) return { text: '' };
    const rs = s.getRangeAt(0).getClientRects();
    const z = rs[rs.length - 1];
    return { text: String(s), right: z.right, bottom: z.bottom };
  });

// 清掉選取（選字列跟著收）：下一段從「沒有選取」開始，讀到的字不會是上一段留下的。
async function clearSelection(page) {
  await page.evaluate(() => getSelection().removeAllRanges());
  await expect.poll(() => selection(page).then((s) => s.text)).toBe('');
}

// 畫面上 pattern 第一次出現的那個字（pattern 的第一個字）。先捲到中間（top：不捲），等位置不動了才回。
async function charPoint(page, pattern, { within = '#mainContainer', region = 'body', scroll = true } = {}) {
  const read = (doScroll) =>
    page.evaluate(
      ({ pattern, within, region, doScroll }) => {
        const walker = document.createTreeWalker(document.querySelector(within), NodeFilter.SHOW_TEXT);
        const re = new RegExp(pattern, 'u');
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const el = n.parentElement;
          if (region === 'comment' && !el.closest('.commentCardText')) continue;
          if (region === 'commentHead' && !el.closest('.commentCardHead')) continue;
          if (region === 'body' && el.closest('[data-pusher]')) continue;
          if (region !== 'any' && el.closest('a')) continue;
          const m = re.exec(n.data);
          if (!m) continue;
          if (doScroll) el.scrollIntoView({ block: 'center' });
          const r = document.createRange();
          r.setStart(n, m.index);
          r.setEnd(n, m.index + 1);
          const b = r.getBoundingClientRect();
          return { x: b.left + b.width / 2, y: b.top + b.height / 2, dpr: devicePixelRatio };
        }
        return null;
      },
      { pattern, within, region, doScroll }
    );
  let pt = await read(scroll);
  expect(pt, `找不到文字 ${pattern}`).not.toBeNull();
  await expect
    .poll(async () => {
      const prev = pt;
      pt = await read(false);
      return Math.abs(pt.y - prev.y) < 0.5 && Math.abs(pt.x - prev.x) < 0.5;
    }, { intervals: [400] })
    .toBe(true);
  return pt;
}

// 網址裡的查詢字串：空白（含 &nbsp;、換行）收成一個（quick_search.normalizeQuickSearchQuery）。
const norm = (t) => t.replace(/\s+/g, ' ').trim();

let presses = 0;
let appTask = null; // 這條測試的 App 在哪個 task（open 時記）
// 真長按。drag（CSS px）：按住選到字之後手指不放、直接拖過去再放開。
async function longPress({ device, page }, pt, drag) {
  await device.shell('logcat -c');
  const origin = await webviewOrigin(device);
  const p = toDevicePoint(origin, pt.dpr, pt);
  if (drag) {
    const q = toDevicePoint(origin, pt.dpr, { x: pt.x + drag.x, y: pt.y + drag.y });
    const moves = [1, 2, 3, 4, 5, 6].map(
      (i) => `input motionevent MOVE ${Math.round(p.x + ((q.x - p.x) * i) / 6)} ${Math.round(p.y + ((q.y - p.y) * i) / 6)}`
    );
    await device.shell(
      `input motionevent DOWN ${p.x} ${p.y}; sleep 0.9; ${moves.join('; ')}; sleep 0.2; input motionevent UP ${q.x} ${q.y}`
    );
  } else {
    await device.shell(`input swipe ${p.x} ${p.y} ${p.x} ${p.y} 900`);
  }
  await checkLanding(page, pt, origin, ++presses);
}

async function open(apk, prefs = {}) {
  const { page } = apk;
  await openScreen(page, { ...PREFS, ...prefs }, { reload: true, cassette: article });
  await expect.poll(() => page.evaluate(() => window.__app.view.reflow), { timeout: 20000 }).toBe(true);
  appTask = (await resumedActivity(apk.device)).task;
  await watch(page);
}
// 開始記：觸控落點、送出去的鍵、下拉重整／下一篇有沒有被觸發。
async function watch(page) {
  presses = 0;
  await recordTouches(page);
  await collectSent(page);
  await page.evaluate(() => {
    const app = window.__app;
    window.__did = [];
    const spy = (o, k) => {
      const f = o[k];
      o[k] = function (...a) {
        window.__did.push(k);
        return f.apply(this, a);
      };
    };
    spy(app.screenRefresh, 'refresh');
    spy(app.nextArticle, 'open');
    document.addEventListener('touchcancel', () => window.__did.push('touchcancel'), true);
    // 掛在 window ⇒ 在產品的 listener（document）之後，讀到的是最後要進剪貼簿的字。
    window.addEventListener('copy', (e) => (window.__copied = e.clipboardData.getData('text/plain')));
  });
}
// 使用者看得到的副作用：沒有我們的選單、沒有下拉重整／下一篇、沒有送任何按鍵。
// （閒置時的 telnet 連線檢查 IAC DO TIMING-MARK 不是按鍵。）
async function expectNothingElse(page) {
  await expect(page.locator(CONTEXT_SHEET)).toHaveCount(0);
  await expectNoKeys(page);
}
// 手指下是推文時，選字列第一次打開就要有「這則推文」，而且緊接在「複製」後面、不在「⋮」裡。
async function expectCommentItem(device) {
  await itemAt(device, COMMENT);
  const first = (await log(device, 'menu'))[0].split('|');
  // 系統可能在「複製」前面自己放一顆（英文系統選到中文：Translate）。
  expect(first.slice(first.indexOf('複製')).slice(0, 2)).toEqual(['複製', COMMENT]);
}
const sheetItem = (page, key) => page.locator(`${CONTEXT_SHEET} [data-cmenu="${key}"]`);
async function closeSheet(page) {
  await page.keyboard.press('Escape');
  await expect(page.locator(CONTEXT_SHEET)).toHaveCount(0);
}
// 「更多」裡有沒有選取模式。
async function selectModeListed(page) {
  await page.locator(byKey('__more')).click();
  await expect(page.locator(byKey('__settings'))).toBeVisible();
  const n = await page.locator(byKey('__select')).count();
  await page.keyboard.press('Escape');
  await expect(page.locator(byKey('__settings'))).toHaveCount(0);
  return n > 0;
}
async function expectNoKeys(page) {
  expect(await page.evaluate(() => window.__did.filter((x) => x !== 'touchcancel'))).toEqual([]);
  expect((await sentText(page)).replace(/\xff\xfd\x06/g, '')).toBe('');
}

test.describe('Android App：長按文章的字直接選字（真觸控）', () => {
  test.skip(!article, '尚無 stock-huang cassette');
  test.use({ apkLocale: 'zh-TW' });

  // 好讀需要一屏＝cassette 的 24 列 ⇒ 縮螢幕高（同 mobile_chrome）。要在 App 啟動前。
  // 整個 describe 只縮、只復原一次：每條之間尺寸一樣，不必每條都等 restoreScreenSize；而且模擬器整台消失的
  // 現場都在換尺寸之後（issue #287），換得越少越好。afterAll 在 apk fixture 收掉 App 與 Chrome 之後才跑
  // ⇒ 不會等一個前景還在吃 CPU 的 Chrome（每條復原時會等滿 60 秒）。
  test.beforeAll(async ({ android }) => {
    await android.device.shell('wm size 1080x1400');
  });
  test.afterAll(async ({ android }) => {
    const { device } = android;
    await restoreScreenSize(device);
  });

  // 同一份文章、同一組設定的幾件事放在同一條（每開一次 App 要 8 秒左右）；哪一段壞了看 test.step。
  test('內文：長按不放直接拖出範圍；系統分享與複製的字不帶補位空白；連結照舊開我們的選單；選一段按 Google 開外部瀏覽器；「選取文字」頁也有快速搜尋', async ({ apk }) => {
    test.setTimeout(240000);
    const { device, page } = apk;
    await open(apk);
    // 文章最上面往下拖：網頁若還收得到觸控，就會變成下拉重整。
    const dragFromTop = async () =>
      longPress(apk, await charPoint(page, '(?<=：黃仁勳)喊話增產成功', { scroll: false }), { x: 60, y: 150 });

    await test.step('長按不放直接拖：選到好幾行，沒有下拉重整、沒有我們的選單、沒有送鍵', async () => {
      await dragFromTop();
      await expect.poll(() => selection(page).then((s) => s.text.split('\n').length)).toBeGreaterThan(2);
      expect(await page.evaluate(() => window.__did)).toContain('touchcancel');
      await itemAt(device, GOOGLE);
      expect(await page.evaluate(() => document.querySelectorAll('.pullRefreshIndicator.visible').length)).toBe(0);
      await expectNothingElse(page);
    });

    await test.step('系統的「分享」：分享出去的字一樣，每行後面不帶空白', async () => {
      await itemAt(device, '分享');
      const raw = (await selection(page)).text;
      expect(raw).toMatch(/[ \u00a0]{4,}\n/);
      await tapItem(device, '分享');
      await expect.poll(async () => (await log(device, 'share')).length, { timeout: 15000 }).toBe(1);
      const [shared] = await log(device, 'share');
      expect(JSON.parse(shared)).toBe(raw.replace(/\u00a0/g, ' ').replace(/ +$/gm, ''));
      // 收掉分享面板，回到 App。
      await expect.poll(() => inFront(device), { timeout: 15000 }).not.toBe(apk.pkg);
      // 面板還在滑上來時按返回會被系統丟掉 ⇒ 還在就再按；已經回到 App 就不按（多按會離開 App）。
      await expect.poll(async () => {
        const front = await inFront(device);
        if (front !== apk.pkg) await keyevent(device, 'KEYCODE_BACK');
        return front;
      }, { timeout: 15000, intervals: [100, 2000] }).toBe(apk.pkg);
      await expectNoKeys(page);
    });

    await test.step('系統的「複製」會發 copy 事件，每行後面的補位空白收乾淨', async () => {
      await dragFromTop();
      await itemAt(device, '複製');
      const raw = (await selection(page)).text;
      expect(raw).toMatch(/[ \u00a0]{4,}\n/);
      await tapItem(device, '複製');
      await expect.poll(() => page.evaluate(() => window.__copied || '')).toContain('原文標題');
      const copied = await page.evaluate(() => window.__copied);
      expect(copied).not.toMatch(/[ \u00a0]\n/);
      expect(copied).toBe(raw.replace(/\u00a0/g, ' ').replace(/ +$/gm, ''));
    });

    await test.step('連結的長按照舊開我們的選單、不留選取；「更多」沒有選取模式', async () => {
      await longPress(apk, await charPoint(page, 'reurl\\.cc', { region: 'any' }));
      await expect(page.locator(CONTEXT_SHEET)).toBeVisible();
      expect((await selection(page)).text).toBe('');
      await closeSheet(page);
      expect(await selectModeListed(page)).toBe(false);
    });

    await test.step('一行裡的一段：選字列有 Google，按了用外部瀏覽器查那段字', async () => {
      await longPress(apk, await charPoint(page, '執行長黃仁勳'), { x: 120, y: 0 });
      await expect.poll(() => selection(page).then((s) => s.text.length)).toBeGreaterThan(2);
      const picked = norm((await selection(page)).text);
      await itemAt(device, GOOGLE);
      expect(await lastMenu(device)).toEqual(expect.arrayContaining(['複製', GOOGLE, '分享']));
      await tapItem(device, GOOGLE);
      expect(await openedUrl(device)).toEqual([
        'google',
        'https://www.google.com/search?q=' + encodeURIComponent(picked),
      ]);
      await backToApp(apk);
      await expectNothingElse(page);
      await clearSelection(page);
    });

    await test.step('「更多」的「選取文字」頁：選字列也有快速搜尋', async () => {
      await page.locator(byKey('__more')).click();
      await page.locator(byKey('__selectText')).click();
      await expect(page.locator('[data-select-text-body]')).toBeVisible();
      await longPress(apk, await charPoint(page, '輝達執行長', { within: '[data-select-text-body]' }));
      const picked = norm((await selection(page)).text);
      expect(picked).not.toBe('');
      await tapItem(device, GOOGLE);
      expect((await openedUrl(device))[1]).toBe('https://www.google.com/search?q=' + encodeURIComponent(picked));
    });
  });

  test('推文：選字列多「這則推文」開那個人的選單；多個快速搜尋照設定順序排在「複製」後面，放不下的在「⋮」裡一樣會開；拖把手不開我們的選單；選到數字才有 pixiv', async ({ apk }) => {
    test.setTimeout(240000);
    const { device, page } = apk;
    await open(apk, { quickSearchCustom: CUSTOM });

    await test.step('推文的字也是長按選字，「這則推文」開那個人的選單', async () => {
      await longPress(apk, await charPoint(page, '拜託不要', { region: 'comment' }));
      await expectCommentItem(device);
      expect((await selection(page)).text).not.toBe('');
      await expectNothingElse(page);

      await tapItem(device, COMMENT);
      await expect(sheetItem(page, 'addAuthorBlacklist')).toHaveAttribute('aria-label', /'sunbox'/);
      await expect(sheetItem(page, 'copyComment')).toBeVisible();
      expect((await selection(page)).text).toBe('');
      // 選單在那一則旁邊，不蓋住它。
      const gap = () =>
        page.evaluate((sel) => {
          const card = [...document.querySelectorAll('.commentCard')].find((c) => /拜託不要/.test(c.textContent));
          const c = card.getBoundingClientRect();
          const s = document.querySelector(sel).getBoundingClientRect();
          return Math.round(Math.max(s.top - c.bottom, c.top - s.bottom));
        }, CONTEXT_SHEET);
      await expect.poll(gap).toBe(8); // sheet_placement.SHEET_ANCHOR_GAP_PX
      await closeSheet(page);
    });

    await test.step('合併塊的第二則：複製的是那一則，不是第一則', async () => {
      await longPress(apk, await charPoint(page, '如果需求有到', { region: 'comment' }));
      await expectCommentItem(device);
      await tapItem(device, COMMENT);
      await expect(sheetItem(page, 'addAuthorBlacklist')).toHaveAttribute('aria-label', /'omanorboyo'/);
      await expect(sheetItem(page, 'copyCommentAll')).toBeVisible();
      await page.evaluate(() => {
        const app = window.__app;
        app.doCopy = (t) => ((window.__menuCopied = t), Promise.resolve(true));
      });
      await sheetItem(page, 'copyComment').click();
      expect(await page.evaluate(() => window.__menuCopied)).toMatch(/^如果需求有到/);
      await expect(page.locator(CONTEXT_SHEET)).toHaveCount(0);
    });

    await test.step('長按帳號那一行直接開選單', async () => {
      await longPress(apk, await charPoint(page, 'sunbox', { region: 'commentHead' }));
      await expect(sheetItem(page, 'addAuthorBlacklist')).toHaveAttribute('aria-label', /'sunbox'/);
      expect((await selection(page)).text).toBe('');
      await closeSheet(page);
    });

    const names = [GOOGLE, ...CUSTOM.map((c) => c.name)];
    const pt = await charPoint(page, '輝達執行長');
    await test.step('選的是內文：沒有「這則推文」，快速搜尋照設定順序排在「複製」後面', async () => {
      await longPress(apk, pt);
      await itemAt(device, GOOGLE);
      expect(await lastMenu(device)).not.toContain(COMMENT);
      await expectNothingElse(page);
      const menu = await lastMenu(device);
      const from = menu.indexOf('複製') + 1;
      expect(menu.slice(from, from + names.length)).toEqual(names);
      expect(menu.length, '同一項出現兩次').toBe(new Set(menu).size);
    });

    await test.step('拖結尾把手：放開後系統補發一次不是觸控的 contextmenu，不可以變成我們的選單', async () => {
      const before = await selection(page);
      const origin = await webviewOrigin(device);
      const a = toDevicePoint(origin, pt.dpr, { x: before.right + 4, y: before.bottom + 10 });
      const b = toDevicePoint(origin, pt.dpr, { x: before.right + 90, y: before.bottom + 10 });
      await device.shell(`input swipe ${a.x} ${a.y} ${b.x} ${b.y} 800`);
      await expect.poll(() => selection(page).then((s) => s.text.length)).toBeGreaterThan(before.text.length);
      await expectNothingElse(page);
    });

    await test.step('「⋮」：這一排放不下的那幾個（我們的在前、分享與全部選取在後），按了一樣會開', async () => {
      await itemAt(device, '⋮');
      const onBar = Object.keys(await shownItems(device));
      const hidden = names.filter((n) => !onBar.includes(n));
      expect(hidden.length, `選字列上看得到：${onBar.join('、')}`).toBeGreaterThan(0);
      await tapItem(device, '⋮');
      await itemAt(device, hidden[0]);
      const picked = norm((await selection(page)).text);
      await tapItem(device, hidden[0]);
      const id = CUSTOM.find((c) => c.name === hidden[0]).id;
      expect(await openedUrl(device)).toEqual([id, `https://${id}.example/?q=${encodeURIComponent(picked)}`]);
      await backToApp(apk);
    });

    await test.step('只收數字的：選到數字才出現', async () => {
      await longPress(apk, await charPoint(page, '2030(?=\\s至)'));
      await expect.poll(() => selection(page).then((s) => s.text.trim())).toBe('2030');
      await expect.poll(async () => (await lastMenu(device)).filter((x) => /pixiv/i.test(x)).length).toBe(2);
      await expectNothingElse(page);
    });
  });

  test('列表卡片長按 →「選取文字」選得到標題，選字列有快速搜尋；「更多」沒有選取模式', async ({ apk }) => {
    test.skip(!list, '缺 cchat-list-nav cassette');
    test.setTimeout(180000);
    const { device, page } = apk;
    await openListCards(page, list, { reload: true });
    await watch(page);
    expect(await selectModeListed(page)).toBe(false);
    // 視口中間那張卡片的標題中央。
    const read = () =>
      page.evaluate(() => {
        const v = document.querySelector('#mainContainer .listBodyView').getBoundingClientRect();
        const y = v.top + v.height * 0.4;
        const title = [...document.querySelectorAll('.listCard[data-list-title] .listCardTitleText')].find(
          (el) => el.getBoundingClientRect().top > y
        );
        const r = title.getBoundingClientRect();
        return { x: r.left + 60, y: r.top + r.height / 2, dpr: devicePixelRatio, title: title.textContent.replace(/\u00a0/g, ' ').trim() };
      });
    let pt = await read();
    await expect
      .poll(async () => {
        const prev = pt;
        pt = await read();
        return pt.y === prev.y && pt.title === prev.title;
      }, { intervals: [400] })
      .toBe(true);
    await longPress(apk, pt);
    await expect(sheetItem(page, 'selectText')).toBeVisible();
    await sheetItem(page, 'selectText').scrollIntoViewIfNeeded();
    await sheetItem(page, 'selectText').click();
    const lines = page.locator('[data-select-text-body] [data-line]');
    await expect(lines).toHaveCount(2);
    await expect(lines.first()).toHaveText(pt.title);
    // 標題的第三個中文字（避開開頭的「[分類]」）。
    await longPress(apk, await charPoint(page, '(?<=\\p{Script=Han}\\p{Script=Han})\\p{Script=Han}', { within: '[data-select-text-body]' }));
    const picked = norm((await selection(page)).text);
    expect(pt.title).toContain(picked);
    await tapItem(device, GOOGLE);
    expect((await openedUrl(device))[1]).toBe('https://www.google.com/search?q=' + encodeURIComponent(picked));
    await expectNoKeys(page);
  });

  test('開關關掉 ⇒ 長按內文、推文照舊開我們的選單、不留選取；「更多」的選取模式又回來，開了可以選字', async ({ apk }) => {
    test.setTimeout(120000);
    const { device, page } = apk;
    await open(apk, { appLongPressSelect: false });
    await longPress(apk, await charPoint(page, '輝達執行長'));
    await expect(page.locator(CONTEXT_SHEET)).toBeVisible();
    expect((await selection(page)).text).toBe('');
    expect(await shownItems(device)).toEqual({});
    await closeSheet(page);
    await longPress(apk, await charPoint(page, '拜託不要', { region: 'comment' }));
    await expect(sheetItem(page, 'copyComment')).toBeVisible();
    expect((await selection(page)).text).toBe('');
    await closeSheet(page);

    expect(await selectModeListed(page)).toBe(true);
    await page.locator(byKey('__more')).click();
    await page.locator(byKey('__select')).click();
    await expect(page.locator(byKey('__settings'))).toHaveCount(0);
    await longPress(apk, await charPoint(page, '輝達執行長'));
    await itemAt(device, GOOGLE);
    expect((await selection(page)).text).not.toBe('');
    await expectNothingElse(page);
  });
});
