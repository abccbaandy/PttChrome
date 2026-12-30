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
  test('每一段「走遍」都有自己的一格，其餘的 spec 剛好在「留言」或「功能」其中一格', () => {
    const args = [...read('.github/workflows/ptt-test-site.yml').matchAll(/args: (.*?) \}/g)].map((m) => m[1]);
    const titles = Object.keys(walkRules.LIMITS);
    expect(args.slice(2)).toEqual(titles.map((t) => `--grep ${t}`));
    // 前兩格照檔名分：每一支都要有人跑，也不可以跑兩次（Playwright 拿完整路徑比對）。
    const byFile = args.slice(0, 2).map((a) => new RegExp(/^"'(.*)'"$/.exec(a)[1]));
    const specs = fs.readdirSync(new URL('../e2e/test-site/', import.meta.url));
    for (const f of specs) {
      const hits = byFile.filter((re) => re.test(`/repo/tests/e2e/test-site/${f}`)).length;
      expect(`${f} ${hits}`).toBe(`${f} ${f.startsWith('walk_') ? 0 : 1}`);
      if (hits) expect(read(`tests/e2e/test-site/${f}`)).not.toMatch(/走遍/);
    }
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
