// 測試站（docs/ptt-test-site.md）的邊界：平常的 dev server 不會接到它，它也只碰自己這台。
// 整段往返由 test-site e2e 守（要先在 CI 上架站）；這裡只守設定，不開站。
import fs from 'node:fs';
import { testSitePort } from '../../tools/ptt-test-site/ws_bridge.mjs';

const read = (f) => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8');

describe('測試站', () => {
  test('沒設 PTT_TEST_SITE_PORT 或值不對 ⇒ 不掛橋、/bbs 照舊連真 PTT', () => {
    expect(testSitePort({})).toBe(0);
    for (const v of ['', '0', '-1', '65536', '3000x', '30.5']) expect(testSitePort({ PTT_TEST_SITE_PORT: v })).toBe(0);
    expect(testSitePort({ PTT_TEST_SITE_PORT: '3000' })).toBe(3000);
    const cfg = read('vite.config.mjs');
    expect(cfg).toMatch(/if \(TEST_SITE_PORT && server\.httpServer\) attachTestSite/);
    expect(cfg).toMatch(/proxy: TEST_SITE_PORT \? \{\} : \{/);
  });

  test('橋的目的地寫死本機，不從請求拿位址', () => {
    expect(read('tools/ptt-test-site/ws_bridge.mjs')).toMatch(/connect: \(\) => net\.connect\(port, '127\.0\.0\.1'\)/);
  });

  test('站台資料夾沒有標記檔就不刪', () => {
    const sh = read('tools/ptt-test-site/start.sh');
    expect(sh.indexOf('[ -f "$SITE/.ptt-test-site" ] || fail')).toBeGreaterThan(-1);
    expect(sh.indexOf('[ -f "$SITE/.ptt-test-site" ] || fail')).toBeLessThan(sh.indexOf('rm -rf'));
  });
});
