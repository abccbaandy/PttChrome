// 測試站（docs/ptt-test-site.md）的邊界：平常的 dev server 不會接到它，它也只碰自己這台。
// 整段往返由 test-site e2e 守（要先在 CI 上架站）；這裡只守設定，不開站。
import fs from 'node:fs';
import { testSitePort } from '../../tools/ptt-test-site/ws_bridge.mjs';
import walkRules from '../e2e/helpers/walk_rules';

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

  // 新的一段「走遍」忘了排進 workflow，或改了標題，就永遠不會跑。
  test('每一段「走遍」都有自己的一格，其餘的 spec 都在「功能」那格（評分在「按鍵」）', () => {
    const args = [...read('.github/workflows/ptt-test-site.yml').matchAll(/args: (.*?) \}/g)].map((m) => m[1]);
    const titles = Object.keys(walkRules.LIMITS);
    const keys = '走遍常用按鍵';
    expect(titles).toContain(keys);
    // 「評分」從「功能」拿走、給「按鍵」：兩邊要用同一個字，不然那兩條會跑兩次或都不跑。
    expect(args).toEqual([
      `"--grep-invert '走遍|評分'"`,
      ...titles.map((t) => (t === keys ? `"--grep '${keys}|評分'"` : `--grep ${t}`))
    ]);
    const rated = fs.readdirSync(new URL('../e2e/test-site/', import.meta.url)).filter((f) => /^test\('[^']*評分/m.test(read(`tests/e2e/test-site/${f}`)));
    expect(rated).toEqual(['rate_post.spec.js']);
    const specs = fs.readdirSync(new URL('../e2e/test-site/', import.meta.url));
    for (const f of specs.filter((n) => !n.startsWith('walk_'))) expect(read(`tests/e2e/test-site/${f}`)).not.toMatch(/走遍/);
    for (const t of titles) {
      const { pr, full } = walkRules.LIMITS[t];
      expect(pr.minutes).toBeLessThan(full.minutes);
      expect(pr.atLeast).toBeLessThan(full.atLeast);
    }
  });

  test('站台資料夾沒有標記檔就不刪', () => {
    const sh = read('tools/ptt-test-site/build.sh');
    expect(sh.indexOf('[ -f "$SITE/.ptt-test-site" ] || fail')).toBeGreaterThan(-1);
    expect(sh.indexOf('[ -f "$SITE/.ptt-test-site" ] || fail')).toBeLessThan(sh.indexOf('rm -rf'));
    expect(read('tools/ptt-test-site/start.sh')).not.toContain('rm -rf');
  });

  // 編好的站是整個存成快取給別的 run 用的：建過站（有密碼、有資料）才存就會外流，也會讓下一輪接著舊資料跑。
  test('編好的站在建站之前存，鍵含 upstream 版本與編譯用的檔', () => {
    const yml = read('.github/workflows/ptt-test-site.yml');
    const at = (s) => (expect(yml).toContain(s), yml.indexOf(s));
    expect(at('actions/cache/save@')).toBeLessThan(at('name: Start the test site'));
    expect(yml).toContain("key: ptt-test-site-built-${{ hashFiles('tools/ptt-test-site/build.sh', 'tools/ptt-test-site/seed.c') }}-${{ env.UPSTREAM }}");
    // 退而求其次只給 PR：每天那輪要是拿了舊版，就沒有人在測 upstream 最新版了。鍵的前半照樣是編譯用的檔。
    expect(yml).toMatch(/restore-keys: \$\{\{ github\.event_name == 'pull_request' && format\('ptt-test-site-built-\{0\}-', hashFiles\('tools\/ptt-test-site\/build\.sh', 'tools\/ptt-test-site\/seed\.c'\)\) \|\| '' \}\}/);
    expect(read('tools/ptt-test-site/build.sh')).not.toContain('PTT_TEST_PASS');
  });
});
