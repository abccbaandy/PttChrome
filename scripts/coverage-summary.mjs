// 把 Vitest coverage 的 json-summary（coverage/coverage-summary.json）轉成 Markdown 表，
// 附加到 GitHub Actions 的 Job Summary（$GITHUB_STEP_SUMMARY）；本機沒有該 env 就印到 stdout。
//
// 刻意永遠 exit 0：coverage 只供觀察、不設門檻，不准因為讀不到報告或格式變動讓 CI 變紅
// （讀不到就在摘要寫一行說明）。說明見 docs/ci-troubleshooting.md「unit coverage」。
// 守護 tests/unit/coverage_summary.test.js。
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export const METRICS = [
  ['statements', 'Statements'],
  ['branches', 'Branches'],
  ['functions', 'Functions'],
  ['lines', 'Lines'],
];

/**
 * @param {any} summary coverage-summary.json 的內容（只用 `total`）
 * @returns {string} Markdown
 */
export function formatCoverageSummary(summary) {
  const total = summary && summary.total;
  if (!total) return '### Unit test coverage\n\n_找不到 coverage 摘要（coverage-summary.json 缺 `total`）。_\n';
  const rows = METRICS.map(([key, label]) => {
    const m = total[key] || {};
    const pct = typeof m.pct === 'number' ? `${m.pct.toFixed(2)}%` : 'n/a';
    return `| ${label} | ${pct} | ${m.covered ?? '?'} / ${m.total ?? '?'} |`;
  });
  return [
    '### Unit test coverage',
    '',
    '| Metric | % | Covered / Total |',
    '| --- | ---: | ---: |',
    ...rows,
    '',
    '範圍：`src/**/*.{js,jsx}`（unit＋unit-browser 合併）。完整 HTML／lcov 報告見本 run 的 artifact `unit-coverage-attempt-*`（`lcov-report/index.html`）。',
    '',
  ].join('\n');
}

function main() {
  const file = process.argv[2] || 'coverage/coverage-summary.json';
  let md;
  try {
    md = formatCoverageSummary(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch (e) {
    md = `### Unit test coverage\n\n_讀不到 \`${file}\`：${e && e.message}_\n`;
  }
  const out = process.env.GITHUB_STEP_SUMMARY;
  if (out) fs.appendFileSync(out, md + '\n');
  else process.stdout.write(md);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
