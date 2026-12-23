// 長推文輸入框 × 圖片上傳：上傳完的圖床網址要插進**那個 Textarea**，不是送給 PTT。
//
// unit 已經把三個缺口各自釘死了（decideInsertMode 的 target 優先權、controller 的
// 分派、modal 的註冊／游標插入）。這裡守的是 unit 碰不到的那半段：
//   - modal 開著時，window 層的拖放事件真的還到得了 ImageUploadController
//     （Mantine Modal 有 focus trap／overlay，攔掉就整條上傳鏈不啟動）
//   - 插進輸入框的那一刻，stub WS **一個 byte 都沒送**——此時底下的畫面是文章，
//     走 send 等於把網址的每個字元當成 pmore 快捷鍵按下去
//   - 點通知卡的「開啟上傳紀錄」不會關掉 modal（那是另一個 React root，對 Modal
//     而言算「點外面」，closeOnClickOutside 沒關掉就整段稿子沒了）
const { test, expect } = require('@playwright/test');
const { installReplay, waitConnected, waitScreenSettled } = require('../helpers/replay');
const { rightClickPlainText, dragFiles } = require('../helpers/real_input');

// 文章畫面（pmore 狀態列）＝右鍵選單出現「長推文一鍵發送」的前提
// （ContextMenu 的 gating：enableLongPush && buf.pageState === 3）。
const ARTICLE_HEADER = '作者  testuser (安安) 看板 Test';
const ARTICLE_TITLE = '標題  [閒聊] 測試文章';
// 系統寫網址列時一定緊接在「※ 發信站」之後（findLocalPostAid 只認這種，內文貼的網址不算）。
const ARTICLE_ORIGIN = '※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 1.2.3.4 (臺灣)';
const ARTICLE_URL =
  '※ 文章網址: https://www.ptt.cc/bbs/Test/M.1756700000.A.ABC.html';
const ARTICLE_FOOTER =
  '  瀏覽 第 1/2 頁 ( 50%)  目前顯示: 第 01~23 行  (y)回應(X%)推文(h)說明(←)離開 ';

const TYPE_MENU = '您覺得這篇文章 1.值得推薦 2.給它噓聲 3.只加→註解 [1]? ';
const PUSH_PROMPT = '推 testuser: ';

const uploadJson = (id) =>
  JSON.stringify({
    status: 'success',
    message: 'uploaded',
    data: {
      id,
      r18: '0',
      filename: id + '.png',
      url_preview: 'https://i.urusai.cc/' + id,
      url_direct: 'https://i.urusai.cc/' + id + '.png',
      url_delete: 'https://urusai.cc/del/' + id,
      mime: 'image/png'
    }
  });

// 圖床 stub。CORS header 要自己補——跨網域 XHR 一樣會做 preflight，缺 header 的話
// fulfill 出來的回應會被擋在 CORS 檢查（抄 image_upload.offline.spec.js）。
async function stubUploadApi(page) {
  let n = 0;
  await page.route('**api-v1-t2-upload.urusai.cc**', async (route) => {
    const cors = {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': '*',
      'access-control-allow-methods': 'POST, OPTIONS'
    };
    if (route.request().method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: cors, body: '' });
      return;
    }
    n += 1;
    await route.fulfill({
      status: 200,
      headers: { ...cors, 'content-type': 'application/json' },
      body: uploadJson('img' + n)
    });
  });
}

// 畫一整幀：rows 是 { 列號: 文字 }。畫面是 Big5，用頁面裡已載入的轉碼表轉成
// server 會送的 bytes 再餵進 App.onData（＝真實的 parser → termBuf 路徑）。
async function drawRows(page, rows) {
  await page.evaluate((map) => {
    const u2b = (str) => {
      let out = '';
      for (const ch of str) {
        const c = ch.charCodeAt(0);
        if (c < 0x80) {
          out += ch;
          continue;
        }
        out +=
          String.fromCharCode(window.lib.u2bArray[2 * c]) +
          String.fromCharCode(window.lib.u2bArray[2 * c + 1]);
      }
      return out;
    };
    let data = '\x1b[2J';
    for (const k of Object.keys(map))
      data += '\x1b[' + (Number(k) + 1) + ';1H' + u2b(map[k]);
    window.__app.onData(data);
  }, rows);
  await waitScreenSettled(page, rows);
}

const drawArticle = (page) =>
  drawRows(page, {
    0: ARTICLE_HEADER,
    1: ARTICLE_TITLE,
    19: ARTICLE_ORIGIN,
    20: ARTICLE_URL,
    23: ARTICLE_FOOTER
  });

async function collectSent(page) {
  await page.evaluate(() => {
    window.__sent = [];
    window.__stubWSSent = (s) => window.__sent.push(s);
  });
}

const sentText = (page) => page.evaluate(() => (window.__sent || []).join(''));
const label = (page, key) => page.evaluate((k) => window.__i18n(k), key);

// 在終端機純文字處按真右鍵（helpers/real_input）。
async function openContextMenu(page) {
  await rightClickPlainText(page);
  await expect(page.locator('.DropdownMenu').first()).toBeVisible();
}

// 開啟長推文輸入框。
//
// 輸入框開之前會先跑一次**探路**：狀態機送一個 X 問 PTT 這篇推不推得了，讀完答案
// 再 Ctrl-C 退出、按 ⏎ 回文章（docs/long-push.md「探路（preflight）」）。所以這裡
// 要把那一段往返餵完。
//
// 各 case 的「線路上一個 byte 都沒送」斷言之所以仍然成立，是因為 collectSent 都排
// 在這個函式**之後**——探路那幾個 byte 不在計數窗內。**不要把 collectSent 往前搬。**
async function openLongPushModal(page) {
  await openContextMenu(page);
  const base = await sentText(page);
  await page
    .locator('.DropdownMenu')
    .first()
    .getByText(await label(page, 'cmenu_longPush'), { exact: true })
    .click();
  // 一問一答：每一幀都要等狀態機對上一幀送出回應才畫。搶先畫的話狀態機還沒在等
  // 那一幀（以前靠固定 sleep 錯開，renderer 一忙就對不上）。
  const answered = (bytes) =>
    expect.poll(() => sentText(page).then((s) => s.slice(base.length))).toBe(bytes);
  await answered('X');
  await drawRows(page, { 23: TYPE_MENU }); // 推得了
  await answered('X\x03');
  await drawRows(page, { 23: PUSH_PROMPT }); // 第 1 個 Ctrl-C → 輸入列
  await answered('X\x03\x03');
  await drawRows(page, { 23: ARTICLE_FOOTER }); // 第 2 個 Ctrl-C → 退出
  await answered('X\x03\x03\r');
  await drawArticle(page); // ⏎ 回到文章
  await expect(page.locator('[name="longPushText"]')).toBeVisible();
  // 探路的進度框（LongPushProgressModal）此時還在跑關閉動畫，疊在輸入框**上面**：
  // 拖放的命中元素是它，而 Mantine 在動畫結束才卸載它。卸載若剛好落在 drop 前那次
  // dragover 與 drop 之間，Chromium 會把 drop 派給已脫離文件的節點 ⇒ 事件到不了
  // window 上的 listener、沒人 preventDefault ⇒ 遮罩卡住、瀏覽器改開新分頁載入檔案
  // （CI 偶發紅的現場；本機在 dragover 後把命中元素移除可 100% 重現）。
  // ⇒ 等進度框真的卸載才算「輸入框開好了」。
  await expect(page.getByTestId('longPushProgressStatus')).toHaveCount(0);
}

// 真拖放（CDP Input.dispatchDragEvent，helpers/real_input）：輸入框開著就放在它上面
// —— 使用者「拖圖進輸入框」的落點；Textarea 對檔案拖放的原生預設行為（開檔／插入
// 路徑）若沒被擋下，這裡會看得到。輸入框關著就落在視窗中央。
// 先等遮罩亮起才放開（同 image_upload.offline.spec.js）：遮罩＝app 已經吃下
// dragenter、宣告接受這次拖放；拖進去立刻放開時序沒有任何保證。
async function dropImage(page, name) {
  const box = await page.locator('[name="longPushText"]').boundingBox({ timeout: 1000 })
    .catch(() => null);
  const drag = await dragFiles(
    page,
    [name],
    box
      ? { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) }
      : undefined
  );
  await expect(page.locator('.ImageUploadDropZone')).toBeVisible();
  await drag.drop();
  // drop 有送進 app（_onDrop 收掉遮罩）。沒有這條的話，drop 沒落地只會在後面顯示成
  // 「15 秒內等不到提示卡」，看不出是拖放本身沒到。
  await expect(page.locator('.ImageUploadDropZone')).toHaveCount(0);
}

test.describe('長推文輸入框的圖片上傳（離線）', () => {
  test.beforeEach(async ({ page, context }) => {
    // doCopy 走 navigator.clipboard.writeText，沒授權會 reject（退回剪貼簿那條
    // 路若被誤觸，至少不要炸在權限上，紅的才會是真正的斷言）。
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await installReplay(page);
    await stubUploadApi(page);
    await page.goto('/');
    await waitConnected(page);
    await drawArticle(page);
    expect(await page.evaluate(() => window.__app.buf.pageState)).toBe(3);
    await collectSent(page);
  });

  test('拖圖進輸入框 → 網址插進 Textarea，線路上一個 byte 都沒送', async ({
    page
  }) => {
    await openLongPushModal(page);
    const box = page.locator('[name="longPushText"]');
    await box.fill('先打一段話');
    await collectSent(page);

    await dropImage(page, 'a.png');

    await expect(box).toHaveValue(/https:\/\/i\.urusai\.cc\/img1\.png/, {
      timeout: 15000
    });
    // 原本打的字還在，網址接在後面（插入是插進游標處，不是整段覆蓋）。
    await expect(box).toHaveValue(/^先打一段話 /);
    // 底下的畫面是文章：走 send 的話網址每個字元都會變成 pmore 快捷鍵。
    expect(await sentText(page)).toBe('');
  });

  // 截圖直接 Ctrl+V：真的把一張 PNG 寫進系統剪貼簿，再在輸入框裡按 Ctrl/Cmd+V，
  // paste 事件（含 clipboardData.files）由瀏覽器生成。Textarea → tryClipboardImage
  // 的接線（分支邏輯）在 tests/unit/long_push_modal.test.jsx。
  test('截圖 Ctrl+V 貼進輸入框 → 上傳並把網址插進 Textarea', async ({ page }) => {
    await openLongPushModal(page);
    const box = page.locator('[name="longPushText"]');
    await box.fill('先打一段話');
    await collectSent(page);

    await page.evaluate(async () => {
      const c = document.createElement('canvas');
      c.width = c.height = 4;
      const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    });
    await box.focus();
    await page.keyboard.press('ControlOrMeta+V');

    await expect(box).toHaveValue(/https:\/\/i\.urusai\.cc\/img1\.png/, {
      timeout: 15000
    });
    await expect(box).toHaveValue(/^先打一段話 /);
    expect(await sentText(page)).toBe('');
  });

  test('提示卡說的是「已插入輸入框」，點「開啟上傳紀錄」不會關掉輸入框', async ({
    page
  }) => {
    await openLongPushModal(page);
    const box = page.locator('[name="longPushText"]');
    await box.fill('稿子不可以被弄丟');

    await dropImage(page, 'a.png');
    await expect(page.locator('.ImageUploadCard--notice')).toBeVisible({
      timeout: 15000
    });
    await expect(page.locator('.ImageUploadCard--notice')).toContainText(
      await label(page, 'imageUpload_insertedTarget')
    );

    // 通知卡／紀錄面板是另一個 React root（#imageUploadReact，portal 在 body 上）
    // ⇒ 對 Mantine Modal 而言是「點外面」。closeOnClickOutside 沒關掉的話，這一點
    //   就把整段稿子連同 modal 一起收掉。
    await page
      .locator('.ImageUploadCard--notice')
      .getByText(await label(page, 'imageUpload_openHistory'))
      .click();
    await expect(page.locator('.ImageUploadPanel')).toBeVisible();
    await expect(box).toBeVisible();
    await expect(box).toHaveValue(/稿子不可以被弄丟/);
  });

  test('關掉輸入框後恢復原本的決策（不再插進已卸載的輸入框）', async ({
    page,
    context
  }) => {
    // 沒授權 writeText 會 reject ⇒ 卡片會照實說沒複製到。
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await openLongPushModal(page);
    await page.keyboard.press('Escape');
    await expect(page.locator('[name="longPushText"]')).toHaveCount(0);
    await collectSent(page);

    await dropImage(page, 'a.png');

    // 文章畫面既不是編輯器也不是推文列 ⇒ 走剪貼簿，線路上仍然什麼都沒有。
    await expect(page.locator('.ImageUploadCard--notice')).toBeVisible({
      timeout: 15000
    });
    await expect(page.locator('.ImageUploadCard--notice')).toContainText(
      await label(page, 'imageUpload_insertedClipboard')
    );
    expect(await sentText(page)).toBe('');
  });
});
