// PTT Source Screens 之後的 issue 決策（scripts/ptt-src-screens-report.mjs）＋workflow 的
// 幾個「看起來多餘」的設定（.github/workflows/ptt-src-screens.yml）。
import fs from "node:fs";
import path from "node:path";
import {
  decideReport,
  decideChanged,
  failedStage,
  renderBody,
  renderChangedBody,
  ISSUE_TITLE,
  ISSUE_LABEL,
  CHANGED_TITLE,
  CHANGED_LABEL,
} from "../../scripts/ptt-src-screens-report.mjs";
import { ISSUE_TITLE as FLAKY_TITLE, ISSUE_LABEL as FLAKY_LABEL } from "../../scripts/flaky-hunt-report.mjs";

const open = (number, title = ISSUE_TITLE) => ({ number, title, state: "OPEN" });
const closed = (number, closedAt, title = ISSUE_TITLE) => ({ number, title, state: "CLOSED", closedAt });

describe("decideReport（失敗 issue：新開會觸發 routine）", () => {
  test("schedule、沒有 open issue、跑的是 dev HEAD ⇒ 新開", () => {
    expect(decideReport({ event: "schedule", issues: [], sha: "a", headSha: "a" })).toEqual({ kind: "create" });
  });

  test("已有 open issue ⇒ 只留言（upstream 沒修好前每天紅，不洗出一排 issue／session）", () => {
    for (const event of ["schedule", "workflow_dispatch"]) {
      expect(decideReport({ event, issues: [open(12), open(9)] })).toEqual({ kind: "comment", number: 9 });
    }
  });

  test("別的標題的 open issue 不算", () => {
    expect(decideReport({ event: "schedule", issues: [open(3, FLAKY_TITLE)] })).toEqual({ kind: "create" });
  });

  test("dispatch 不新開：修復 PR 的 Fixes #N 已關 issue、驗證又紅 ⇒ 留言在最近關掉的，不連鎖再起 session", () => {
    const issues = [closed(5, "2026-10-01T00:00:00Z"), closed(8, "2026-10-10T00:00:00Z")];
    expect(decideReport({ event: "workflow_dispatch", issues })).toEqual({ kind: "comment", number: 8 });
    expect(decideReport({ event: "workflow_dispatch", issues: [] })).toEqual({ kind: "none" });
  });

  test("過時紅（跑的 commit 已非 dev HEAD）不新開", () => {
    expect(decideReport({ event: "schedule", issues: [], sha: "old", headSha: "new" })).toEqual({ kind: "none" });
    expect(
      decideReport({ event: "schedule", issues: [closed(4, "2026-10-01T00:00:00Z")], sha: "old", headSha: "new" }),
    ).toEqual({ kind: "comment", number: 4 });
  });
});

describe("decideChanged（畫面有變動：同一份畫面只講一次）", () => {
  const mark = (h) => `<!-- ptt-src-screens-hash: ${h} -->`;
  const ch = (i) => ({ ...i, title: CHANGED_TITLE });

  test("沒有任何 issue ⇒ 新開", () => {
    expect(decideChanged({ issues: [], hash: "h1" })).toEqual({ kind: "create" });
  });

  test("open 的已講過這份畫面 ⇒ 不寫；畫面又變了 ⇒ 留言", () => {
    const issue = ch({ ...open(7), texts: ["body " + mark("h1")] });
    expect(decideChanged({ issues: [issue], hash: "h1" })).toEqual({ kind: "none" });
    expect(decideChanged({ issues: [issue], hash: "h2" })).toEqual({ kind: "comment", number: 7 });
  });

  test("留言裡講過也算", () => {
    const issue = ch({ ...open(7), texts: ["body " + mark("h1"), "comment " + mark("h2")] });
    expect(decideChanged({ issues: [issue], hash: "h2" })).toEqual({ kind: "none" });
  });

  test("最近關掉的講過這份畫面（人看過、決定不更新）⇒ 不再開", () => {
    const issue = ch({ ...closed(3, "2026-10-01T00:00:00Z"), texts: [mark("h1")] });
    expect(decideChanged({ issues: [issue], hash: "h1" })).toEqual({ kind: "none" });
    expect(decideChanged({ issues: [issue], hash: "h2" })).toEqual({ kind: "create" });
  });

  test("失敗 issue 不算", () => {
    expect(decideChanged({ issues: [{ ...open(1), texts: [mark("h1")] }], hash: "h1" })).toEqual({ kind: "create" });
  });

  test("body 帶 marker、變動場景與處置", () => {
    const body = renderChangedBody({ event: "schedule", date: "2026-10-20", runUrl: "u", pttbbsSha: "abc", changed: "help_menu", hash: "h9" });
    expect(body).toContain(mark("h9"));
    expect(body).toContain("help_menu");
    expect(body).toContain("generate.sh");
  });
});

test("兩種 issue 的標題互不包含、label 不同，也和 flaky hunt 不同（routine 用標題篩，不能誤觸）", () => {
  expect(ISSUE_TITLE.includes(CHANGED_TITLE) || CHANGED_TITLE.includes(ISSUE_TITLE)).toBe(false);
  expect(new Set([ISSUE_LABEL, CHANGED_LABEL, FLAKY_LABEL]).size).toBe(3);
  expect(new Set([ISSUE_TITLE, CHANGED_TITLE, FLAKY_TITLE]).size).toBe(3);
});

describe("failedStage／renderBody：分清楚是環境紅還是解析器紅", () => {
  test("generate 沒成功 ⇒ generate（check 會是 skipped）", () => {
    expect(failedStage({ generate: "failure", check: "skipped" })).toBe("generate");
    expect(failedStage({ generate: "success", check: "failure" })).toBe("check");
    expect(failedStage({ generate: "success", check: "success" })).toBe(null);
  });

  test("body 帶 run、upstream commit、紅在哪一段與變動場景", () => {
    const body = renderBody({
      event: "schedule",
      date: "2026-10-20",
      runUrl: "https://example.test/run/1",
      sha: "abc",
      headSha: "abc",
      pttbbsSha: "3b8596b950c1e0421f24e2e38078837095a9e543",
      generate: "success",
      check: "failure",
      changed: "article help_menu",
    });
    expect(body).toContain("紅在 check");
    expect(body).toContain("https://example.test/run/1");
    expect(body).toContain("https://github.com/ptt/pttbbs/commit/3b8596b950c1e0421f24e2e38078837095a9e543");
    expect(body).toContain("article help_menu");
    expect(body).not.toContain("已非 dev HEAD");
    expect(renderBody({ event: "schedule", generate: "failure", check: "skipped" })).toContain("紅在 generate");
  });

  test("generate 降級（綠，但有相容點認不得／場景產不出來）⇒ degraded，body 逐項列出、不說成紅", () => {
    const degraded = "相容點 WMSG_KIND 認不得（…）|場景 waterball_default 產不出來（沿用 repo 的 fixture）：…";
    expect(failedStage({ generate: "success", check: "success", degraded })).toBe("degraded");
    expect(failedStage({ generate: "success", check: "success", degraded: " " })).toBe(null);
    // 真的紅優先：check 紅就是 check（降級項目另外列）
    expect(failedStage({ generate: "success", check: "failure", degraded })).toBe("check");
    const body = renderBody({ event: "schedule", sha: "a", headSha: "a", generate: "success", check: "success", degraded });
    expect(body).toContain("generate **降級**");
    expect(body).not.toContain("結果紅");
    expect(body).toContain("- 相容點 WMSG_KIND 認不得（…）");
    expect(body).toContain("- 場景 waterball_default 產不出來");
    expect(body).toContain("generate=success（降級 2 項）");
    const red = renderBody({ event: "schedule", generate: "success", check: "failure", degraded });
    expect(red).toContain("紅在 check");
    expect(red).toContain("另外 generate 有降級");
  });

  test("過時紅／手動觸發在 body 寫明為什麼沒開新 issue", () => {
    expect(renderBody({ event: "schedule", sha: "a", headSha: "b", generate: "success", check: "failure" })).toContain(
      "已非 dev HEAD",
    );
    expect(renderBody({ event: "workflow_dispatch", sha: "a", headSha: "a", generate: "success", check: "failure" })).toContain(
      "不開新 issue",
    );
  });
});

describe("ptt-src-screens.yml", () => {
  const yml = fs.readFileSync(path.join(__dirname, "../../.github/workflows/ptt-src-screens.yml"), "utf8");

  test("有排程與手動觸發", () => {
    expect(yml).toMatch(/^\s+schedule:\s*\n\s+- cron: "\d+ \d+ \* \* \*"/m);
    expect(yml).toMatch(/^\s+workflow_dispatch:/m);
  });

  test("report／changed job 只 sparse-checkout 自己那支，所以它不准 import 任何本地檔案（否則只在真的觸發時才炸）", () => {
    const src = fs.readFileSync(path.join(__dirname, "../../scripts/ptt-src-screens-report.mjs"), "utf8");
    expect(src).not.toMatch(/^\s*import\b[^;]*from\s+["']\.{1,2}\//m);
    expect(yml.match(/sparse-checkout: scripts\/ptt-src-screens-report\.mjs\s*$/gm)).toHaveLength(2);
  });

  test("report 只在 dev 上的紅或降級執行（PR 驗證不開 issue），changed 只在 dev 上全綠、沒降級且有變動時執行", () => {
    expect(yml).toContain(
      "if: ${{ !cancelled() && github.ref == 'refs/heads/dev' && (needs.generate.result != 'success' || needs.check.result != 'success' || needs.generate.outputs.degraded != '') }}",
    );
    expect(yml).toContain("node scripts/ptt-src-screens-report.mjs failure");
    expect(yml).toMatch(/DEGRADED: \$\{\{ needs\.generate\.outputs\.degraded \}\}/);
    // 降級時 changed 的變動可能只是降級造成的，交給 report 一起講
    expect(yml).toMatch(
      /if: success\(\) && needs\.generate\.outputs\.changed != '' && needs\.generate\.outputs\.degraded == '' && github\.ref == 'refs\/heads\/dev'/,
    );
    expect(yml).toContain("node scripts/ptt-src-screens-report.mjs changed");
  });

  test("generate 把降級清單交給 workflow（generate.sh 寫 PTT_SRC_DEGRADED，diff step 輸出 degraded）", () => {
    expect(yml).toMatch(/PTT_SRC_DEGRADED: \$\{\{ runner\.temp \}\}\/ptt-src-degraded\.txt/);
    expect(yml).toMatch(/echo "degraded=.*ptt-src-degraded|f="\$RUNNER_TEMP\/ptt-src-degraded\.txt"/);
    expect(yml).toMatch(/degraded: \$\{\{ steps\.diff\.outputs\.degraded \}\}/);
  });

  test("Go 的版本檔用找的（upstream 搬目錄不該讓 job 紅在 setup-go）", () => {
    expect(yml).not.toMatch(/go-version-file: 3rd_script\//);
    expect(yml).toContain("go-version-file: ${{ steps.gomod.outputs.file }}");
  });

  // 只跑 ptt_src_screens.test.js 時，upstream be3ce30 的「[S/V]儲存」讓 prompt_choices 的
  // editorSave 認不出，nightly 卻是綠的（要等有人重產 fixture 才在一般 CI 紅）。
  test("check 跑每一支吃 fixtures/ptt_src_screens/ 的測試（upstream 畫面變了，哪一支判錯都要紅）", () => {
    const dir = path.join(__dirname);
    const consumers = fs
      .readdirSync(dir)
      .filter((f) => /\.test\.jsx?$/.test(f))
      .filter((f) =>
        /from\s+["'][^"']*fixtures\/ptt_src_screens\//.test(fs.readFileSync(path.join(dir, f), "utf8")),
      );
    expect(consumers).toContain("ptt_src_screens.test.js");
    const check = yml.match(/name: Check parsers against upstream screens[\s\S]*?yarn vitest run ([^\n]+)/);
    expect(check).toBeTruthy();
    for (const f of consumers) expect(check[1].split(/\s+/)).toContain(`tests/unit/${f}`);
  });

  test("變動偵測把新產生（未追蹤）的 fixture 也算進去", () => {
    expect(yml).toContain('git add -N "$d"');
  });

  // 編不了 gem.svc、又下載不到 artifact 的環境只能從 job log 拿回新 fixture；取回指令寫在 docs。
  test("fixture 的 diff 印進 log，且在 add -N 之後（新場景也在內）；docs 的取回指令對得上前綴", () => {
    const print = yml.indexOf(`git diff --binary -- "$d" | gzip -9n | base64 -w 200 | sed 's/^/FIXTURE-DIFF /'`);
    expect(print).toBeGreaterThan(yml.indexOf('git add -N "$d"'));
    const doc = fs.readFileSync(path.join(__dirname, "../../docs/ptt-src-screens.md"), "utf8");
    expect(doc).toContain("sed -n 's/^.*Z FIXTURE-DIFF //p' job.log | base64 -d | gunzip | git apply");
  });

  test("PR 的 paths 涵蓋這套東西的每個檔案（改它的 PR 一定會自動驗到）", () => {
    for (const p of [
      ".github/workflows/ptt-src-screens.yml",
      "tools/ptt-src-screens/**",
      "scripts/ptt-src-screens-report.mjs",
      "tests/unit/ptt_src_screens.test.js",
    ]) {
      expect(yml).toContain(`"${p}"`);
    }
  });
});

describe("tools/ptt-src-screens", () => {
  const dir = path.join(__dirname, "../../tools/ptt-src-screens");
  const gen = fs.readFileSync(path.join(dir, "generate.sh"), "utf8");

  test("conf 補上 PTT 實跑的 pfterm 與 pmore（少了 pmore，文章狀態列是 minimore 的「瀏覽 P.1」）", () => {
    expect(gen).toMatch(/#define USE_PFTERM\\n#define USE_PMORE/);
  });

  // upstream a9cb22a6 把物件檔搬進 .obj/ ⇒ 寫死「mbbsd.o」「*.o」「-I../include」的舊 generate.sh 整個紅在
  // objcopy（還沒檢查到任何畫面）。build／link／include 一律借 upstream 自己的 makefile，不准再寫死它的檔案配置。
  describe("重構無感知：不寫死 upstream 的檔案配置", () => {
    const code = gen.replace(/^\s*#.*$/gm, ""); // 註解不算

    test("不自己湊物件檔、不改名 main：link 用 upstream 連 mbbsd 的那條指令，driver 從 __wrap_main 進", () => {
      expect(code).not.toMatch(/\bobjcopy\b/);
      expect(code).not.toMatch(/\bmbbsd\.o\b|for o in \*\.o|\*\.o\b/);
      expect(code).toMatch(/make -C "\$MB" --no-print-directory -n mbbsd/);
      expect(code).toMatch(/-o \$OUT\/driver \$OUT\/driver\.o/);
      // --wrap 清單取自 driver.o 定義的 __wrap_*（新增假服務不用改這裡），而且一定有 main
      expect(code).toMatch(/nm "\$OUT\/driver\.o".*__wrap_/);
      expect(code).toMatch(/--wrap=main/);
      const c = fs.readFileSync(path.join(dir, "driver.c"), "utf8");
      expect(c).toMatch(/^int __wrap_main\(int argc, char \*argv\[\]\)$/m);
      expect(c).not.toMatch(/^int main\(/m);
    });

    test("build 交給 upstream 頂層 make（它自己的依賴順序），編譯旗標經環境變數接上、不蓋掉它的", () => {
      expect(code).toMatch(/make -C "\$P" -j8 mbbsd/);
      expect(code).toMatch(/export EXT_CFLAGS/);
      expect(code).not.toMatch(/make[^\n]*"\$X"|EXT_CFLAGS=[^\n]*make/);
      // 不各自 make 子目錄（common／bof／mbbsd 的順序與存在與否是 upstream 的事）
      expect(code).not.toMatch(/make[^\n]*\$P\/(common|bof|mbbsd)\b/);
    });

    test("include／define 取 upstream mbbsd 的 CFLAGS，不寫死 -I 路徑", () => {
      expect(code).toMatch(/--eval 'ptt-src-cflags: ; @echo \$\(CFLAGS\)'/);
      expect(code).not.toMatch(/-I\.\.\/|-I"?\$P\//);
    });

    test("相容點不 grep 特定 header：試編 driver.c 從 FEATURES 挑；認不得＝降級（PTT_SRC_DEGRADED），不是 exit 2", () => {
      expect(code).not.toMatch(/grep[^\n]*include\/[a-z_]+\.h/);
      expect(code).not.toMatch(/grep[^\n]*pttstruct\.h|grep[^\n]*proto\.h/);
      expect(gen).toMatch(/^FEATURES='$/m);
      expect(code).toMatch(/try_driver \$CHOSEN "-D\$name=\$v"/);
      expect(code).toMatch(/degrade "相容點 \$name 認不得/);
      expect(code).toMatch(/DEGRADED=\$\{PTT_SRC_DEGRADED:-/);
      expect(code).toMatch(/capture\.mjs" "\$OUT\/driver" "\$OUT\/seed\.big5" "[^"]+" "\$DEGRADED"/);
    });
  });

  test("按鍵等 driver 回到等鍵才送（不准固定睡）", () => {
    expect(gen).not.toMatch(/\bsleep\b/);
    expect(gen).toContain("capture.mjs");
  });
});
