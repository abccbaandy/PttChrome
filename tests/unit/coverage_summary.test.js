// CI 的 unit coverage 契約：每天的 unit-coverage.yml 跑 coverage 版、把摘要寫進 Job Summary、上傳報告；
// 擋合併的 test-unit 不開 coverage（插樁讓它多五成以上），coverage 只供觀察、不設門檻。
// 平常的 `yarn test:unit` 也不開（不拖慢本機）。說明見 docs/ci-troubleshooting.md「unit coverage」。
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { formatCoverageSummary, METRICS } from "../../scripts/coverage-summary.mjs";

const ROOT = path.join(__dirname, "..", "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const YAML = read(".github/workflows/test.yml");
const COVERAGE_YAML = read(".github/workflows/unit-coverage.yml");
const PKG = JSON.parse(read("package.json"));
const VITEST_CONFIG = read("vitest.config.mjs");

// 取某個 step（`- name: X` 起到下一個 `- ` step 前）。
const step = (body, name) => {
  const re = new RegExp(`^ {6}- name: ${name}\\s*$([\\s\\S]*?)(?=^ {6}- |(?![\\s\\S]))`, "m");
  const m = re.exec(body);
  return m ? m[1] : null;
};

describe("CI unit coverage", () => {
  test("test:unit 不開 coverage，test:unit:coverage 跑同樣兩個 project 加 --coverage", () => {
    expect(PKG.scripts["test:unit"]).not.toMatch(/coverage/);
    expect(PKG.scripts["test:unit:coverage"]).toBe(`${PKG.scripts["test:unit"]} --coverage`);
  });

  test("coverage 設定：v8、只算 src 原始碼、出 json-summary（摘要腳本讀它）、無門檻", () => {
    expect(VITEST_CONFIG).toMatch(/provider: 'v8'/);
    expect(VITEST_CONFIG).toMatch(/include: \['src\/\*\*\/\*\.\{js,jsx\}'\]/);
    expect(VITEST_CONFIG).toMatch(/reporter: \[[^\]]*'json-summary'[^\]]*\]/);
    expect(VITEST_CONFIG).toMatch(/reporter: \[[^\]]*'lcov'[^\]]*\]/);
    expect(VITEST_CONFIG).not.toMatch(/thresholds/);
    expect(PKG.devDependencies["@vitest/coverage-v8"]).toBe(PKG.devDependencies.vitest);
  });

  test("擋合併的 test.yml 不開 coverage", () => {
    expect(YAML).not.toMatch(/test:unit:coverage|--coverage/);
  });

  test("unit-coverage.yml：定時跑（不跟 push／PR 綁），摘要與上傳步驟 always 且不會讓 job 紅", () => {
    const on = /^on:\n([\s\S]*?)^\S/m.exec(COVERAGE_YAML)[1];
    expect(on).toMatch(/^ {2}schedule:/m);
    expect(on).not.toMatch(/^ {2}(push|pull_request)/m);
    const job = COVERAGE_YAML.slice(COVERAGE_YAML.indexOf("  unit-coverage:"));
    expect(job).toMatch(/run: yarn test:unit:coverage\s*$/m);
    expect(job).toMatch(/image: mcr\.microsoft\.com\/playwright:v\$\{\{ needs\.playwright-version\.outputs\.version \}\}-noble/);

    const summary = step(job, "Coverage summary");
    expect(summary).not.toBeNull();
    expect(summary).toMatch(/^\s*if: always\(\)\s*$/m);
    expect(summary).toMatch(/^\s*continue-on-error: true\s*$/m);
    expect(summary).toMatch(/node scripts\/coverage-summary\.mjs coverage\/coverage-summary\.json/);

    const upload = step(job, "Upload coverage report");
    expect(upload).not.toBeNull();
    expect(upload).toMatch(/^\s*if: always\(\)\s*$/m);
    expect(upload).toMatch(/^\s*continue-on-error: true\s*$/m);
    expect(upload).toMatch(/uses: actions\/upload-artifact@/);
    expect(upload).toMatch(/path: coverage\//);
  });

  test("摘要是四個指標的 Markdown 表", () => {
    const m = (pct, covered, total) => ({ pct, covered, total });
    const md = formatCoverageSummary({
      total: {
        statements: m(61.234, 612, 1000),
        branches: m(50, 1, 2),
        functions: m(70.5, 141, 200),
        lines: m(62, 620, 1000),
      },
    });
    expect(METRICS.map(([, label]) => label)).toEqual(["Statements", "Branches", "Functions", "Lines"]);
    expect(md).toContain("| Metric | % | Covered / Total |");
    expect(md).toContain("| Statements | 61.23% | 612 / 1000 |");
    expect(md).toContain("| Branches | 50.00% | 1 / 2 |");
    expect(md).toContain("| Functions | 70.50% | 141 / 200 |");
    expect(md).toContain("| Lines | 62.00% | 620 / 1000 |");
  });

  test("報告讀不到也 exit 0（coverage 不准讓 CI 變紅），並寫一行說明", () => {
    const out = execFileSync(
      process.execPath,
      [path.join(ROOT, "scripts/coverage-summary.mjs"), path.join(ROOT, "no-such-dir/coverage-summary.json")],
      { encoding: "utf8", env: { ...process.env, GITHUB_STEP_SUMMARY: "" } },
    );
    expect(out).toMatch(/讀不到/);
    expect(formatCoverageSummary({})).toMatch(/找不到 coverage 摘要/);
  });
});
