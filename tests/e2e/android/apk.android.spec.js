// Android APK（WebView 殼，docs/android-app.md）在模擬器上的真觸控／真按鍵。
// 守的是只有殼才有、手機 Chrome 那組（mobile_input）測不到的原生那層：
//   1. 系統返回鍵走 MainActivity 的 OnBackPressedCallback：WebView 能 goBack 就交給網頁
//      （history sentinel → guard → 送鍵出口）；不能 goBack（還沒疊 sentinel）就問網頁
//      pttHostBack()，網頁放行才把 App 丟到背景、不結束（結束＝斷線）；
//   2. 文章裡的網址（target=_blank）走 onCreateWindow 交給外部瀏覽器，BBS 畫面不被換掉；
//   3. 軟鍵盤疊在 WebView 上、不縮 WebView（縮了＝改列數、重送 NAWS），高度由原生
//      'pttandroid:ime' 告訴網頁 ⇒ 工具列與終端機底列浮在鍵盤上；鍵盤開著按返回只收鍵盤。
// 網頁是 host 的 dev server（APK 的 dev server 模式，fixtures.js#apk），PTT 連線是離線重放
// （stub 攔 APK 本機 proxy 那條 ws://127.0.0.1:<port>/bbs/<token>）。
// 密碼管理員／Google 登入 bridge 沒有測：模擬器上沒有 Google 帳號與已存密碼。
const { test, expect, envError } = require('./fixtures');
const { parseResumedPackage, parseResumedActivity, activeNotificationTexts } = require('./android_env');
const {
  article,
  byKey,
  rectOf,
  lastRowBottom,
  waitOnSentinel,
  recordBackGuard,
  backGuardDiag,
  openScreen,
  recordTouches,
  tap,
  keyevent,
  collectSent,
  sentText,
  imeShown,
  leaveAndReturn,
  recordKeyboard,
  keyboardLog,
  keyboardLogcat,
  imeHistory,
  imeShows,
  appLog,
} = require('./screen');

// 左鍵關掉：真 tap 落在終端機上時不可以自己送鍵（左側退出帶、邊緣翻頁）。
const PREFS = { mouseLeftClick: false };
const CHROME = 'com.android.chrome';

const resumedPackage = (device) => device.shell('dumpsys activity activities').then((b) => parseResumedPackage(String(b)));
const resumedActivity = (device) => device.shell('dumpsys activity activities').then((b) => parseResumedActivity(String(b)));
// 同一份文件、同一條連線：Activity／WebView 被重建的話，舊的 page 會關掉（evaluate 丟錯）或旗標不見。
const sameDocument = (page) =>
  page.evaluate(() => !!window.__sameDocument && window.__app.isConnected()).catch(() => false);
// 原生回報、網頁套上的鍵盤高度（CSS px）。
const kbInset = (page) =>
  page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--kb-inset')) || 0);

async function bringBack(apk) {
  // singleTask ⇒ 叫回既有的那個 Activity（不新建、不重載）。
  const started = String(await apk.device.shell(`am start -n ${apk.activity}`));
  await expect
    .poll(() => resumedPackage(apk.device), { timeout: 15000 })
    .toBe(apk.pkg)
    .catch(async (e) => {
      throw new Error(`${e.message}\nam start：${started.trim()}\n${await taskStack(apk.device)}`);
    });
}

// 失敗現場：各 task 裡疊了哪些 Activity（fixture 收尾會 force-stop，事後看不到）。
const taskStack = (device) =>
  device
    .shell('dumpsys activity activities')
    .then((b) =>
      String(b)
        .split('\n')
        .filter((l) => /^\s*\* Task\{/.test(l) || /Hist\s+#|ResumedActivity/.test(l))
        .join('\n')
    )
    .then(async (s) => {
      const ev = String(await device.shell('logcat -d -b events'))
        .split('\n')
        .filter((l) => /wm_set_resumed_activity|wm_create_activity|wm_task_to_front/.test(l))
        .slice(-12)
        .join('\n');
      return `${s}\n${ev}`;
    })
    .catch((e) => String(e));

test.describe('Android APK：返回鍵、外部連結、軟鍵盤（真觸控／真按鍵）', () => {
  test.skip(!article, '尚無 article cassette');

  test('返回鍵：沒有 sentinel 也先問網頁，連按兩下才丟到背景、不斷線；疊了 sentinel 之後交給網頁的 guard', async ({ apk }) => {
    test.setTimeout(150000);
    const { device, page } = apk;
    await openScreen(page, PREFS, { reload: true });
    await recordTouches(page);
    await page.evaluate(() => {
      window.__sameDocument = true;
    });
    expect(await resumedPackage(device)).toBe(apk.pkg);

    // 還沒有任何 user activation ⇒ 沒有 sentinel ⇒ WebView 不能 goBack ⇒ 原生改問網頁 pttHostBack()。
    // 從外部連結開 App、自動登入＋跳文全程沒碰畫面就是這個狀態（修之前左滑直接退回 LINE）。
    // cassette 畫面是 pageState 0 ⇒ ← 照實被擋 ⇒ 第一下只提示怎麼離開，App 留在前景。
    expect(await page.evaluate(() => !!(history.state && history.state.pttchromeBackGuard))).toBe(false);
    await recordBackGuard(page);
    await keyevent(device, 'KEYCODE_BACK');
    await expect
      .poll(() => page.evaluate(() => window.__diag.hints.length), { message: '沒有 sentinel 時返回沒有交給網頁' })
      .toBe(1)
      .catch(async (e) => {
        throw new Error(`${e.message}\n現場：${await backGuardDiag(page)}，前景：${await resumedPackage(device)}`);
      });
    expect(await page.evaluate(() => window.__diag.navs)).toEqual(['ArrowLeft']);
    expect(await resumedPackage(device)).toBe(apk.pkg);

    // 送不出去的 back 在 800ms 內連兩下＝逃生：網頁放行 ⇒ moveTaskToBack（不結束、不斷線）。
    // 兩下放在同一個 `input keyevent` 裡：分兩次 adb shell，在 CI 的負載下間隔會超過 800ms。
    await keyevent(device, 'KEYCODE_BACK KEYCODE_BACK');
    await expect.poll(() => resumedPackage(device), { timeout: 15000 }).not.toBe(apk.pkg);
    await bringBack(apk);
    expect(await sameDocument(page)).toBe(true);

    // 疊了 sentinel ⇒ 返回交給網頁：guard 接住、交給送鍵出口、補回 sentinel，App 留在前景。
    // （原生 Pixel 6 尺寸下 cassette 畫面是 pageState 0，← 照實被擋，見 mobile_input 的說明。）
    await tap(page, device, 'blank-terminal');
    await waitOnSentinel(page);
    await recordBackGuard(page);
    await keyevent(device, 'KEYCODE_BACK');
    await expect
      .poll(() => page.evaluate(() => window.__diag.navs.length), { message: '返回沒有交給網頁的 guard' })
      .toBe(1)
      .catch(async (e) => {
        throw new Error(`${e.message}\n現場：${await backGuardDiag(page)}，前景：${await resumedPackage(device)}`);
      });
    await waitOnSentinel(page, { timeout: 10000 });
    expect(await page.evaluate(() => window.__diag.navs)).toEqual(['ArrowLeft']);
    expect(await resumedPackage(device)).toBe(apk.pkg);
    expect(await sameDocument(page)).toBe(true);
  });

  test('文章裡的網址：交給外部瀏覽器，BBS 畫面留著', async ({ apk }) => {
    test.setTimeout(150000);
    const { device, page } = apk;
    await openScreen(page, PREFS, { reload: true });
    await recordTouches(page);
    const href = await page.evaluate(() => {
      window.__sameDocument = true;
      const vh = innerHeight;
      for (const a of document.querySelectorAll('#mainContainer a[href^="http"]')) {
        const r = a.getBoundingClientRect();
        if (a.querySelector('img') || !r.width || r.top < 0 || r.bottom > vh) continue;
        a.setAttribute('data-e2e-link', '');
        return a.href;
      }
      return null;
    });
    expect(href, 'cassette 畫面上沒有可點的網址').not.toBeNull();
    const before = page.url();
    const appTask = (await resumedActivity(device)).task;

    await tap(page, device, '[data-e2e-link]');
    // 等 Chrome 在**自己的 task** 開好分頁。只看套件名不夠：Chrome 的跳板 IntentDispatcher 先疊在
    // App 的 task 裡（那一刻前景已是 Chrome），約 0.2s 後才開真分頁 ⇒ 太早叫回 App 會被它蓋掉（wm 事件實測）。
    await expect
      .poll(
        async () => {
          const r = await resumedActivity(device);
          return !!r && r.pkg === CHROME && r.task !== appTask;
        },
        { timeout: 20000, message: '外部連結沒有在 Chrome 自己的 task 開起來' }
      )
      .toBe(true);
    expect(page.url()).toBe(before);

    await bringBack(apk);
    expect(await sameDocument(page)).toBe(true);
    expect(page.url()).toBe(before);
  });

  test('⌨ 軟鍵盤：WebView 不縮、原生回報高度、工具列與底列在鍵盤上；返回只收鍵盤', async ({ apk }) => {
    test.setTimeout(150000);
    const { device, page } = apk;
    await openScreen(page, PREFS, { reload: true });
    await recordTouches(page);
    const size0 = await page.evaluate(() => ({ h: innerHeight, rows: window.__app.buf.rows }));

    await tap(page, device, byKey('__keys'));
    await expect(page.locator('#mobileKeypad')).toBeVisible();
    await tap(page, device, byKey('__keyboard'));
    await expect.poll(() => kbInset(page), { timeout: 10000 }).toBeGreaterThan(100);
    expect(await page.evaluate(() => window.__app.softKeyboard)).toBe(true);

    // 鍵盤疊在上面、WebView 沒被縮（縮了就是 layout resize ⇒ 改列數）。
    expect(await page.evaluate(() => ({ h: innerHeight, rows: window.__app.buf.rows }))).toEqual(size0);
    // 工具列下緣貼齊鍵盤上緣、面板在工具列上、終端機底列在面板上。
    await expect
      .poll(async () => Math.abs((await rectOf(page, '.mobileToolbarBar')).bottom - (size0.h - (await kbInset(page)))))
      .toBeLessThanOrEqual(1);
    const bar = await rectOf(page, '.mobileToolbarBar');
    const panel = await rectOf(page, '#mobileKeypad');
    expect(panel.bottom).toBeLessThanOrEqual(bar.top + 0.5);
    await expect.poll(() => lastRowBottom(page)).toBeLessThanOrEqual(panel.top + 0.5);

    // 返回鍵：IME 吃掉、只收鍵盤（原生回報 0 ⇒ softKeyboard 歸零），不送 ←、App 留在前景。
    await collectSent(page);
    await keyevent(device, 'KEYCODE_BACK');
    await expect.poll(() => kbInset(page), { timeout: 10000 }).toBe(0);
    await expect.poll(() => page.evaluate(() => window.__app.softKeyboard)).toBe(false);
    expect(await resumedPackage(device)).toBe(apk.pkg);
    // 柵欄：送出的 bytes 依序，返回鍵若被當成 ← 送了會排在 Escape 前面。
    await tap(page, device, byKey('Escape'));
    await expect.poll(() => sentText(page)).toContain('\x1b');
    expect(await sentText(page)).toBe('\x1b');
  });

  // 殼的視窗是 adjustResize：Android 在「往前進到這個視窗」時，只要有焦點的 View 說自己是
  // 文字輸入（WebView 不看 inputmode="none"），就會自己把鍵盤叫出來（docs/mobile.md「切出去再回來」）。
  // 判準：每 0.4 秒取樣一次，不可以連三次都開著、最後三次一定要是關的——系統真的叫了鍵盤、網頁馬上
  // 收掉的那一瞬間可以被拍到，停在畫面上不行。
  const stuck = (seen) => seen.slice(-3).includes(true) || /true,true,true/.test(seen.join());
  const inFrontOf = (apk) => () => resumedPackage(apk.device).then((p) => p === apk.pkg);
  const goAndReturn = (apk, opts) => {
    const back = inFrontOf(apk);
    return leaveAndReturn(apk.device, { component: apk.activity, away: () => back().then((x) => !x), back, ...opts });
  };

  // 真手機的情形：Playwright 接著網頁時會讓它「永遠看得見」，網頁收不到 visibilitychange
  // （docs/mobile.md）⇒ 先斷開，之後只靠 adb：鍵盤開沒開問系統，網頁的事件從 logcat 讀。
  // 判準比上面嚴：一次都不可以閃。取樣（mInputShown）、網頁收到的鍵盤高度、系統叫出鍵盤的紀錄三個都看。
  test('鍵盤沒開著時切出 App 再回來，連做八次：鍵盤一次都不會出現，實體鍵盤照樣打得了字', async ({ apk }) => {
    test.setTimeout(240000);
    const { device, page } = apk;
    await openScreen(page, PREFS, { reload: true });
    await recordTouches(page);
    await tap(page, device, 'blank-terminal');
    await expect.poll(() => page.evaluate(() => document.activeElement.id)).toBe('t');
    expect(await imeShown(device)).toBe(false);
    await recordKeyboard(page, { toLogcat: true });
    await tap(page, device, byKey('__keys'));
    await expect(page.locator('#mobileKeypad')).toBeVisible();
    await tap(page, device, byKey('__keyboard'));
    await expect.poll(() => imeShown(device), { timeout: 10000 }).toBe(true);
    await page.context().close(); // 只斷線，WebView 照跑

    const typing = await goAndReturn(apk);
    console.log(`[android] 鍵盤開著時切出再回來：${JSON.stringify(typing)}\n    ${(await keyboardLogcat(device)).join('\n    ')}`);
    if (await imeShown(device)) await keyevent(device, 'KEYCODE_BACK');
    await expect.poll(() => imeShown(device), { timeout: 10000 }).toBe(false);

    const bad = [];
    for (let i = 1; i <= 8; ++i) {
      const from = (await keyboardLogcat(device)).length;
      const showsBefore = await imeShows(device);
      const newLog = async () => (await keyboardLogcat(device)).slice(from);
      // 單數次等網頁真的收到「看不見」才回來（沒收到＝又測到假的情形了）；雙數次一離開就回來；
      // 第 4、8 次連離開都不等。
      const quick = i % 4 === 0;
      const beforeReturn = i % 2 && (() =>
        expect
          .poll(async () => (await newLog()).some((l) => / visibility el=\S+ hidden/.test(l)), {
            timeout: 15000,
            message: '網頁應該收到 visibilitychange（hidden）',
          })
          .toBe(true));
      const seen = await goAndReturn(apk, { quick, beforeReturn });
      const log = await newLog();
      const shows = (await imeShows(device)).filter((s) => !showsBefore.includes(s));
      console.log(
        `[android] 第 ${i} 次切出再回來${quick ? '（馬上切回）' : ''}：${JSON.stringify(seen)} 系統叫出鍵盤：${JSON.stringify(shows)}\n    ${log.join('\n    ')}`
      );
      if (seen.includes(true) || shows.length || log.some((l) => / ime=[1-9]/.test(l))) {
        bad.push(`第 ${i} 次 ${JSON.stringify(seen)}\n網頁：\n${log.join('\n')}\n系統：\n${await imeHistory(device)}`);
      }
      // 下一輪從鍵盤關著開始（這一輪紅了也一樣，後面幾輪才各自作數）。
      if (await imeShown(device)) await keyevent(device, 'KEYCODE_BACK');
      await expect.poll(() => imeShown(device), { timeout: 10000 }).toBe(false);
    }
    console.log(`[android] App log：\n    ${(await appLog(device)).join('\n    ')}`);
    expect(bad.join('\n\n'), '回來之後鍵盤自己跳出來').toBe('');

    // 焦點真的還回去了：實體鍵盤按一下，字要進得了 PTT。
    const from = (await keyboardLogcat(device)).length;
    await keyevent(device, 'KEYCODE_X');
    await expect
      .poll(async () => (await keyboardLogcat(device)).slice(from).some((l) => l.includes(' sent="x"')), {
        timeout: 10000,
        message: '回來之後按實體鍵盤，字沒有送出去',
      })
      .toBe(true)
      .catch(async (e) => {
        throw new Error(`${e.message}\n${(await keyboardLogcat(device)).slice(-20).join('\n')}\n${(await appLog(device)).slice(-10).join('\n')}`);
      });
  });

  test('鍵盤沒開著時切出 App 再回來：鍵盤不會自己跳出來；接著按 ⌨ 一次就叫得出來', async ({ apk }) => {
    test.setTimeout(240000);
    const { device, page } = apk;
    await openScreen(page, PREFS, { reload: true });
    await recordTouches(page);
    await tap(page, device, 'blank-terminal');
    await expect.poll(() => page.evaluate(() => document.activeElement.id)).toBe('t');
    expect(await imeShown(device)).toBe(false);

    // 這裡 Playwright 還接著，網頁不知道自己離開過 ⇒ 驗的是最後一道（鍵盤一出現就收）。
    for (let i = 1; i <= 3; ++i) {
      await recordKeyboard(page);
      const seen = await goAndReturn(apk);
      const log = await keyboardLog(page);
      console.log(`[android] 網頁不知道自己離開過，第 ${i} 次：${JSON.stringify(seen)}\n${log.replace(/^/gm, '    ')}`);
      expect(stuck(seen), `回來之後鍵盤自己跳出來 ${JSON.stringify(seen)}\n${log}\n${await imeHistory(device)}`).toBe(false);
    }

    // 焦點回到 #t（實體鍵盤打得了字），鍵盤鈕照常。
    await expect.poll(() => page.evaluate(() => document.activeElement.id)).toBe('t');
    await tap(page, device, byKey('__keys'));
    await expect(page.locator('#mobileKeypad')).toBeVisible();
    await tap(page, device, byKey('__keyboard'));
    await expect.poll(() => imeShown(device), { timeout: 10000 }).toBe(true);
    await expect.poll(() => kbInset(page), { timeout: 10000 }).toBeGreaterThan(100);

    // 鍵盤開著時離開再回來：還不還原由系統決定，但網頁的狀態要跟系統一致
    // （不一致＝鍵盤蓋住底列，或鍵盤鈕要按兩下）。
    await recordKeyboard(page);
    const again = await goAndReturn(apk);
    console.log(`[android] 鍵盤開著時切出再回來：${JSON.stringify(again)}`);
    console.log((await keyboardLog(page)).replace(/^/gm, '    '));
    await expect
      .poll(async () => {
        const shown = await imeShown(device);
        const soft = await page.evaluate(() => window.__app.softKeyboard);
        const inset = await kbInset(page);
        return shown === soft && shown === inset > 100;
      })
      .toBe(true);
  });

  // 收掉 App 時連線也跟著斷，「連線數變了」的通知更新排在收尾之後才跑的話，會再貼一張「未連線」。
  // 要有一條真的接通的連線才測得到：讓模擬器裡的 ptt.cc 指到本機的一個 TCP 埠，走本機 proxy 的 /ssh 那條。
  // proxy 在連上游**之前**就完成握手 ⇒ onopen 不代表接通，要送一個 byte 等對面（cat）回一樣的。
  const HOLD_CONNECTION = ({ page, device }) =>
    page
      .evaluate(
        () =>
          new Promise((resolve, reject) => {
            const m = /:(\d+)\/bbs\/(\w+)$/.exec(window.__PTT_ANDROID__.site);
            const ws = (window.__held = new WebSocket(`ws://127.0.0.1:${m[1]}/ssh/${m[2]}`));
            ws.onopen = () => ws.send(new Uint8Array([65]));
            ws.onmessage = () => resolve();
            ws.onclose = (e) => reject(new Error(`本機 proxy 關線 ${e.code} ${e.reason}`));
          })
      )
      .catch(async (e) => {
        throw envError(`假 PTT 沒接通：${e.message}\n${(await appLog(device)).slice(-8).join('\n')}`);
      });
  const root = (device, cmd) => device.shell(`su 0 sh -c '${cmd}'`).then(String);
  const fakePtt = {
    async start(device) {
      await root(
        device,
        'cp /system/etc/hosts /data/local/tmp/e2e-hosts; echo "127.0.0.1 ptt.cc" >> /data/local/tmp/e2e-hosts; ' +
          'chcon u:object_r:system_file:s0 /data/local/tmp/e2e-hosts; chmod 644 /data/local/tmp/e2e-hosts; ' +
          'mount -o bind /data/local/tmp/e2e-hosts /system/etc/hosts; ' +
          'nohup nc -s 127.0.0.1 -p 22 -L cat >/dev/null 2>/data/local/tmp/e2e-nc.log & ' +
          // 同一個 shell 等到 22 埠（0016）真的在聽（0A）才結束：太早結束，nc 可能還沒開始聽，
          // 或還沒擋掉 SIGHUP 就跟著 shell 一起被收走。
          'i=0; until grep -qE ":0016 [0-9A-F]+:0000 0A" /proc/net/tcp /proc/net/tcp6 || [ $i -ge 50 ]; do i=$((i+1)); sleep 0.1; done'
      );
      const state = await root(
        device,
        'cat /system/etc/hosts /data/local/tmp/e2e-nc.log; id; grep -qE ":0016 [0-9A-F]+:0000 0A" /proc/net/tcp /proc/net/tcp6 && echo LISTENING'
      );
      if (!/ptt\.cc/.test(state) || !/LISTENING/.test(state)) throw envError(`架不起假 PTT（要 userdebug 映像）：${state}`);
    },
    stop: (device) =>
      root(device, 'umount /system/etc/hosts; rm -f /data/local/tmp/e2e-hosts /data/local/tmp/e2e-nc.log; pkill -f "[n]c -s 127.0.0.1 -p 22"').catch(() => {}),
  };
  const notifications = (apk) =>
    apk.device.shell('dumpsys notification --noredact').then((b) => activeNotificationTexts(String(b), apk.pkg));

  const QUITS = {
    '按通知的「中斷連線並關閉」': (apk) =>
      root(
        apk.device,
        `am startservice -a io.github.abccbaandy.pttchrome.QUIT -n ${apk.pkg}/io.github.abccbaandy.pttchrome.ConnectionService`
      ),
    從最近使用滑掉: async (apk) => root(apk.device, `am stack remove ${(await resumedActivity(apk.device)).task}`),
  };
  for (const [name, quit] of Object.entries(QUITS)) {
    test(`連線中${name}：App 收掉之後不會留下通知`, async ({ apk }) => {
      test.setTimeout(150000);
      const { device } = apk;
      await fakePtt.start(device);
      try {
        await HOLD_CONNECTION(apk);
        await expect.poll(() => notifications(apk).then(String), { timeout: 15000 }).toContain('已連線');
        console.log(`[android] ${name}：${(await quit(apk)).trim()}`);
        await expect.poll(() => resumedPackage(device), { timeout: 15000 }).not.toBe(apk.pkg);
        const seen = [];
        for (let i = 0; i < 6; ++i) {
          // sleep-ok: 要證明的是「收掉之後沒有再貼一張」，沒有事件可等；取樣間隔。
          await new Promise((r) => setTimeout(r, 700));
          seen.push(await notifications(apk));
        }
        console.log(`[android] ${name} 之後的通知：${JSON.stringify(seen)}`);
        expect(seen.at(-1), 'App 收掉之後還留著通知').toEqual([]);
      } finally {
        await fakePtt.stop(device);
      }
    });
  }
});
