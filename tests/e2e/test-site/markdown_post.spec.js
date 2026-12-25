// 連自己架的 PTT（docs/ptt-test-site.md）：Markdown 文章用好讀讀得完。
//
// upstream 2026-12-22 起編輯器按 ^G（edit.c#edit_cmd_toggle_format）可以寫 Markdown，存檔時由 nest.svc
// （service/mdansi/mdansi.go）排成 80 欄的 ANSI。這裡只守「不能壞」：開得起來、累積到文末、字都在、
// 連結網址完整、網頁沒有出錯。排得好不好看不在這裡驗。
const { test, expect } = require('@playwright/test');
const {
  autoLoginBoot,
  gotoBoard,
  pressAndSettle,
  readScreen,
  waitEasyReadingComplete,
  waitScreenIdle,
  attachConsole,
} = require('../helpers/ptt');
const { pasteText } = require('../helpers/real_input');

const TITLE = 'Markdown 文章';
// 比一列（80 欄）長：排版時不會被斷開，由 pmore 折到下一列。
const LONG_URL = 'https://example.com/markdown/a-very-long-path-that-does-not-fit/in-one-row-of-the-terminal/index.html?from=ptt&id=20261225';
const IMAGE_URL = 'https://i.imgur.com/mdtest1.png';
const PARAGRAPH =
  '這一段是用來確認長段落的內文，寫的人在編輯器裡一路打下去沒有自己按換行，系統存檔之後會自動排成每列七十八欄，' +
  '讀的人看到的應該還是完整的一段話，中間不可以少字，也不可以多出奇怪的空白。' +
  '好讀模式會把整篇文章接在一起往下捲，所以這裡特別寫得長一點，讓它至少占滿五列以上的畫面，' +
  '順便看看標點符號在行尾的時候會不會被擠到下一列的開頭，還有半形的 English words 夾在中間的時候寬度算得對不對。' +
  '寫到這裡應該已經超過兩百個字了，最後用一句話收尾，這就是長段落的結尾。';
const QUOTE = [
  '引用第一行：這是別人說過的話，寫得比較長一點，好讓排版之後每一行都差不多占滿一整列的寬度。',
  '引用第二行：第二行也是一樣的長度，看看引用在好讀裡面是不是整段都用同一種顏色顯示出來。',
  '引用第三行：第三行繼續寫下去，因為長引言收起的功能要連續五列以上的引言才會把它收起來。',
  '引用第四行：第四行還是要寫滿，不然排版的時候會把好幾行接成一段，列數就會變得比較少了。',
  '引用第五行：第五行快要結束了，後面還有一行，這樣不管怎麼接在一起都會有五列以上的引用。',
  '引用第六行：最後一行，引用到這裡為止。',
];
const BODY = [
  '## 二級標題在這裡',
  '',
  '這一行有**粗體字**，後面接一般的字。',
  '',
  PARAGRAPH,
  '',
  '- 清單第一項',
  '  - 第二層甲',
  '  - 第二層乙',
  '- 清單第二項',
  '',
  '| 品名 | 價格 | 備註 |',
  '| --- | ---: | --- |',
  '| 蘋果 | 30 | 很甜 |',
  '| 香蕉 | 125 | 普通 |',
  '',
  '```',
  'function hello() {',
  '  return "world";',
  '}',
  '```',
  '',
  '看[說明文件](https://example.com/doc)再回來。',
  '',
  `另外還有[很長的連結](${LONG_URL})在這裡。`,
  '',
  IMAGE_URL,
  '',
  ...QUOTE.map((l) => `> ${l}`),
  '',
  '::: spoiler 結局',
  '防雷第一行：兇手是管家',
  '防雷第二行：偵探早就知道了',
  '防雷第三行：全劇終',
  ':::',
  '',
  '文章到此結束',
];

const pageState = (page) => page.evaluate(() => window.__app.buf.pageState);
const bufText = (page) =>
  page.evaluate(() => {
    const b = window.__app.buf;
    return Array.from({ length: b.rows }, (_, r) => b.getRowText(r, 0, b.cols)).join('\n');
  });
const waitText = (page, s) => expect.poll(() => bufText(page), { timeout: 20000 }).toContain(s);
const shot = async (page, name) => {
  await page.screenshot({ path: `test-results/test-site-shots/${name}.jpg`, type: 'jpeg', quality: 60 });
  console.log(`--- ${name} ---\n${await readScreen(page)}\n---`);
};

async function postMarkdown(page) {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.locator('#t').focus();
  await page.keyboard.press('Control+P');
  await waitText(page, '種類：');
  await page.keyboard.press('Enter');
  await waitText(page, '標題：');
  await pasteText(page, TITLE);
  await waitText(page, `標題：${TITLE}`);
  await page.keyboard.press('Enter');
  await waitText(page, '編輯文章');
  await page.keyboard.press('Control+G');
  await waitText(page, '編輯 Markdown');
  await pasteText(page, BODY.join('\n'));
  await waitText(page, BODY.at(-1));
  await waitScreenIdle(page);
  await shot(page, 'markdown-editor');
  await page.keyboard.press('Control+X');
  await waitText(page, '確定要儲存檔案嗎');
  await page.keyboard.press('s');
  await page.keyboard.press('Enter');
  await waitText(page, '順利貼出佈告');
  await page.keyboard.press('Space');
  await expect.poll(() => pageState(page), { timeout: 20000 }).toBe(2);
  await waitScreenIdle(page);
}

test('Markdown 文章：好讀讀得到文末，標題、段落的字都在，連結網址完整', async ({ page }) => {
  test.setTimeout(120000);
  const logs = attachConsole(page);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  // 圖片預覽不連外網：這裡只看連結。
  await page.route((url) => url.hostname !== 'localhost', (r) => r.abort());
  try {
    await autoLoginBoot(page, { prefs: { enableEasyReadingList: false } });
    await gotoBoard(page, 'Test');
    await postMarkdown(page);

    await pressAndSettle(page, 'End');
    await pressAndSettle(page, 'Enter');
    await expect.poll(() => pageState(page)).toBe(3);
    expect((await waitEasyReadingComplete(page, { timeout: 20000 })).reachedEnd).toBe(true);
    await shot(page, 'markdown-reading');
    // 段落排成好幾列 ⇒ 接起來、去掉空白再比。
    const text = await page.evaluate(() => {
      const b = window.__app.buf;
      return b.pageLines.map((_, r) => b.getRowText(r, 0, b.cols, b.pageLines)).join('').replace(/\s+/g, '');
    });
    for (const s of ['二級標題在這裡', '粗體字', PARAGRAPH, BODY.at(-1)]) expect(text).toContain(s.replace(/\s+/g, ''));
    for (const url of ['https://example.com/doc', LONG_URL, IMAGE_URL])
      await expect(page.locator(`#mainContainer a[href="${url}"]`).first()).toBeVisible();
    expect(errors).toEqual([]);
  } catch (e) {
    await shot(page, 'markdown-failed').catch(() => {});
    console.log(logs.slice(-40).join('\n'));
    throw e;
  }
});
