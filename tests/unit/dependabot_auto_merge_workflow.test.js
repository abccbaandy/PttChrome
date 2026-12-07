// Dependabot auto-merge 的觸發事件契約（.github/workflows/dependabot-auto-merge.yml）。
//
// GitHub 對公開 repo 預設擋 pull_request_target（default Actions event policy）：被擋的 run 是
// startup_failure、0 個 job，Dependabot PR 永遠不會被開 auto-merge，而且畫面上不會有任何紅的 step
// 可追。改用 pull_request（不 checkout、不跑 PR code，用不到 pull_request_target 的特權），
// App token 的 secret 放 Dependabot secrets。下面鎖的都是「看起來可以順手改回」的設定。
import fs from "node:fs";
import path from "node:path";

const WORKFLOWS = path.join(__dirname, "..", "..", ".github", "workflows");
const yaml = fs.readFileSync(path.join(WORKFLOWS, "dependabot-auto-merge.yml"), "utf8");
// 去掉註解，只看實際設定（註解裡會提到 pull_request_target 解釋理由）。
const code = yaml
  .split("\n")
  .map((l) => l.replace(/(^|\s)#.*$/, ""))
  .join("\n");

test("任何 workflow 都不准用 pull_request_target 觸發（公開 repo 預設被擋 ⇒ startup_failure）", () => {
  for (const f of fs.readdirSync(WORKFLOWS).filter((n) => /\.ya?ml$/.test(n))) {
    const src = fs
      .readFileSync(path.join(WORKFLOWS, f), "utf8")
      .split("\n")
      .map((l) => l.replace(/(^|\s)#.*$/, ""))
      .join("\n");
    expect(src, f).not.toMatch(/pull_request_target/);
  }
});

test("auto-merge 用 pull_request 觸發", () => {
  expect(code).toMatch(/^on:\s*pull_request\s*$/m);
});

test("只在 Dependabot 自己觸發、自己開的 PR 上跑", () => {
  expect(code).toMatch(/github\.actor == 'dependabot\[bot\]'/);
  expect(code).toMatch(/github\.event\.pull_request\.user\.login == 'dependabot\[bot\]'/);
});

test("merge 用 App token，不准用 GITHUB_TOKEN（GITHUB_TOKEN 的 push 不觸發 deploy）", () => {
  const merge = code.slice(code.indexOf("gh pr merge"));
  expect(merge).toMatch(/GH_TOKEN:\s*\$\{\{\s*steps\.app-token\.outputs\.token\s*\}\}/);
  expect(merge).not.toMatch(/secrets\.GITHUB_TOKEN/);
});
