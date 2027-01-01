// 精華區（含搬進精華區的文摘）平滑捲動：跟看板列表同一支 session（docs/board-list-smooth-scroll.md §1）。
// server 是頁面裡的假精華區（helpers/fake_board.js#installFakeEssence，資料是編的）。
// unit（board_list_parse／board_list_session）守判定與按鍵；這裡守真瀏覽器裡：視口真的建起來、
// 補頁真的接上、進子目錄換成另一份、讀完文章回到原來那一項。
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const { bootOffline } = require('../helpers/replay');
const { installFakeEssence } = require('../helpers/fake_board');

const look = (page) =>
  page.evaluate(() => {
    const app = window.__app;
    const view = document.querySelector('#mainContainer .listBodyView');
    const nums = app.buf.brdListLineNums || [];
    return {
      state: [app.boardListSession.state, app.buf.listRenderMode, app.buf.pageState, app.buf.startedEasyReading].join(' '),
      smooth: app.boardListSession.state === 'active' && app.buf.listRenderMode === 'buffer' && app.commandQueue.idle && !!view,
      selected: app.boardListSession._selectedNum,
      count: nums.length,
      scrolls: !!view && view.scrollHeight > view.clientHeight + 1,
      title: document.querySelector('#mainContainer').children[0].textContent.replace(/\s+/g, ' '),
      body: view ? view.textContent : '',
    };
  });
const expectList = (page, want) => expect.poll(async () => look(page)).toMatchObject(want);

test('精華區：平滑捲動、進文摘、讀文章退回原處', async ({ page }) => {
  await bootOffline(page, ptt);
  await installFakeEssence(page, { top: 50, digest: 45, cursor: 1 });
  await expectList(page, { smooth: true, selected: 1, scrolls: true });
  expect((await look(page)).title).toContain('測試板');

  // End：最後一項（文摘目錄）接進同一段，前面的項目都還在。
  await ptt.sendKey(page, 'End');
  await expectList(page, { smooth: true, selected: 50 });
  expect((await look(page)).body).toContain('[文摘]');

  // 進文摘＝另一份清單：標題換掉，捲動裡沒有上一層的項目。
  await ptt.sendKey(page, 'Enter');
  await expectList(page, { smooth: true, selected: 1, scrolls: true, title: expect.stringContaining('文摘') });
  const digest = await look(page);
  expect(digest.body).toContain('文摘第1篇');
  expect(digest.body).not.toContain('精華第');

  // 讀一篇再退回來：停在原來那一項，還是平滑捲動。
  await ptt.sendKey(page, 'ArrowDown');
  await expectList(page, { smooth: true, selected: 2 });
  await ptt.sendKey(page, 'Enter');
  // 開文落地之前按的鍵會被吞掉（opening）⇒ 等交出畫面才按。
  await page.waitForFunction(() => window.__app.buf.settledPageState === 3 && window.__app.boardListSession.state === 'suspended');
  await ptt.sendKey(page, 'ArrowLeft');
  await expectList(page, { smooth: true, selected: 2 });

  // 回上一層：又是原來那份，停在文摘目錄上。
  await ptt.sendKey(page, 'ArrowLeft');
  await expectList(page, { smooth: true, selected: 50, title: expect.stringContaining('測試板') });
  expect((await look(page)).body).not.toContain('文摘第');
});
