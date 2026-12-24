// 手機：點推文卡片裡的 >>12 → 捲到那一樓；「回到剛才的位置」→ 回來。桌機：floor_jump.offline.spec.js。
const { test } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const { openLongArticle } = require('../helpers/pmore_long_article');
const { FLOOR_JUMP_ARTICLE, checkJumpAndBack } = require('../helpers/floor_jump');

test('手機推文卡片：點 >>12 捲過去、再點按鈕回到原位', async ({ page }) => {
  await openLongArticle(page, ptt, { ...FLOOR_JUMP_ARTICLE, read: 'forward' });
  await checkJumpAndBack(page, () => page.locator('.floorRef', { hasText: '>>12' }).tap());
});
