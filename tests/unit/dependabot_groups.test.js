// Dependabot 分組契約（.github/dependabot.yml）。
//
// vitest 與 @vitest/browser-playwright（peer 是精確版本）、playwright 與 @playwright/test（CI image tag
// 取自後者）必須同一支 PR 一起升；拆成兩支 PR ⇒ 各自單升都紅、auto-merge 永遠卡住。
// group pattern 寫 `@scope/*` 實測吃不到 scoped 套件（兩次：漏 @playwright/test、漏
// @vitest/browser-playwright），所以一律明列套件名，且 package.json 新增同家族套件時要補進 group。
import fs from "node:fs";
import path from "node:path";

const ROOT = path.join(__dirname, "..", "..");
const YAML = fs.readFileSync(path.join(ROOT, ".github", "dependabot.yml"), "utf8");
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const DEPS = Object.keys({ ...PKG.dependencies, ...PKG.devDependencies });

// `<group>:` 之後第一個 `patterns: [...]`。
function groupPatterns(name) {
  const m = YAML.match(new RegExp(`^\\s+${name}:\\s*\\n\\s+patterns:\\s*\\[([^\\]]*)\\]`, "m"));
  if (!m) return null;
  return m[1].split(",").map((s) => s.trim().replace(/^"|"$/g, ""));
}

test("group pattern 不准用 @scope/* 萬用字元", () => {
  const all = [...YAML.matchAll(/patterns:\s*\[([^\]]*)\]/g)].map((m) => m[1]);
  expect(all.length).toBeGreaterThan(0);
  for (const list of all) expect(list).not.toMatch(/@[^/"]+\/\*/);
});

test.each([
  ["vitest", (d) => d === "vitest" || d.startsWith("@vitest/")],
  ["playwright", (d) => d === "playwright" || d.startsWith("@playwright/")],
])("package.json 裡 %s 家族的套件全部明列在同名 group", (group, isFamily) => {
  const patterns = groupPatterns(group);
  expect(patterns).not.toBeNull();
  const family = DEPS.filter(isFamily);
  expect(family.length).toBeGreaterThan(1);
  for (const dep of family) expect(patterns).toContain(dep);
});

// yarn.lock 裡某套件解析到的版本（同名多筆時全收）。
function lockedVersions(name, lock = fs.readFileSync(path.join(ROOT, "yarn.lock"), "utf8")) {
  const re = new RegExp(`^"${name.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}@[^\\n]*:\\n  version: (\\S+)`, "gm");
  return [...new Set([...lock.matchAll(re)].map((m) => m[1]))];
}

// 套件名要當字面比對：正規式特殊字元（含反斜線）全部跳脫，否則 `+`／`(` 這類字元會讓比對失準或直接 throw。
test("lockedVersions 把套件名當字面字串比對", () => {
  const lock = '"a+b@npm:^1":\n  version: 1.2.3\n\n"aab@npm:^1":\n  version: 9.9.9\n';
  expect(lockedVersions("a+b", lock)).toEqual(["1.2.3"]);
  expect(lockedVersions("x(y", '"x(y@npm:^1":\n  version: 2.0.0\n')).toEqual(["2.0.0"]);
  expect(lockedVersions("c\\d", '"c\\d@npm:^1":\n  version: 3.0.0\n')).toEqual(["3.0.0"]);
});

// 手動新增同家族套件（`^5.1.1` 會解到最新 patch）也會跟 vitest 錯開：@vitest/* 的 peer 是精確 vitest 版本，
// Yarn 報 YN0060，Dependabot 也可能被拖進「peer dependencies are incorrectly met」。
test("yarn.lock 裡 vitest 家族解析到同一個版本", () => {
  const family = DEPS.filter((d) => d === "vitest" || d.startsWith("@vitest/"));
  const versions = family.map((d) => [d, lockedVersions(d)]);
  for (const [, v] of versions) expect(v).toHaveLength(1);
  expect(new Set(versions.map(([, v]) => v[0])).size, JSON.stringify(versions)).toBe(1);
});

// Yarn 內建的 typescript compat patch 在 4.19.0 之前套不上 TS 7（安裝時 ENOENT typescript/lib/_tsc.js）；
// Dependabot 照 packageManager 的 Yarn 跑，那個失敗會被它標成「peer dependencies are incorrectly met」。
test("typescript ≥7 時 packageManager 的 Yarn ≥4.19", () => {
  const ts = Number(String(PKG.devDependencies.typescript).replace(/^\D*/, "").split(".")[0]);
  const [maj, min] = PKG.packageManager.replace(/^yarn@/, "").split(".").map(Number);
  if (ts >= 7) expect(maj > 4 || (maj === 4 && min >= 19), PKG.packageManager).toBe(true);
});

test("github-actions 也分組（每週一支 PR）", () => {
  const actions = YAML.slice(YAML.indexOf('package-ecosystem: "github-actions"'));
  expect(actions).toMatch(/groups:\s*\n\s+\S+:\s*\n\s+patterns:\s*\["\*"\]/);
});

test("每個 ecosystem 都有 7 天冷卻期（只管版本更新，安全性更新不受影響）", () => {
  const blocks = YAML.split(/\n\s+- package-ecosystem:/).slice(1);
  expect(blocks.length).toBeGreaterThanOrEqual(2);
  for (const b of blocks) expect(b).toMatch(/\n\s+cooldown:\s*\n\s+default-days:\s*7\s*\n/);
});
