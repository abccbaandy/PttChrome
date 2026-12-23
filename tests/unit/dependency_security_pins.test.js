// 遞移依賴的安全性下限，與 root `resolutions` pin 的存續契約。
//
// pin 只為「上游最新版仍把遞移依賴鎖在有 CVE 的範圍」而設；上游一放寬就該拆掉
// （`resolutions` 曾整塊變成零 consumer 的舊鏈殘渣）。所以：
//   - 目前沒有任何 pin。要加就在 PINNED 記「哪個上游、宣告什麼範圍」的快照：
//     上游改了範圍 ⇒ 紅，新範圍已涵蓋修補版就刪 pin 和這一列，沒涵蓋就更新快照。
//   - 曾經有 CVE 的遞移依賴記在 FLOORS，守 yarn.lock 實際裝到的版本不會退回修補版以下。
// 判定與理由見 docs/build-modernization.md 套件選型表。
import fs from "node:fs";
import path from "node:path";

const ROOT = path.join(__dirname, "..", "..");
const PACKAGE = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const YARN_LOCK = fs.readFileSync(path.join(ROOT, "yarn.lock"), "utf8");

// { 套件: { via: 上游套件, declares: 上游在 yarn.lock 條目裡宣告的整行，例 '"@scope/x": "npm:~1.0.0"' } }
const PINNED = {};

const FLOORS = {
  "@grpc/grpc-js": "1.13.6", // GHSA-m9gg-hp2v-232j、GHSA-f596-whhp-79r4
  tar: "8.0.2", // GHSA-7c32-79xj-j3jp 等 node-tar 系列
};

// 只比 major.minor.patch（修補版門檻都是正式版）。
function gte(version, min) {
  const a = version.split(/[.-]/).map(Number);
  const b = min.split(".").map(Number);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return true;
}

// yarn.lock 裡某個套件所有條目的內文（標頭行之後的縮排區塊）。條目之間以空行分隔。
function yarnEntries(name) {
  return YARN_LOCK.split("\n\n")
    .filter((block) => block.startsWith(`"${name}@npm:`))
    .map((block) => block.slice(block.indexOf("\n") + 1));
}

test("resolutions 的每個 pin 都有上游範圍快照，且快照仍成立", () => {
  expect(Object.keys(PACKAGE.resolutions ?? {}).sort()).toEqual(Object.keys(PINNED).sort());
  for (const { via, declares } of Object.values(PINNED)) {
    const entries = yarnEntries(via);
    expect(entries.length).toBeGreaterThan(0);
    for (const e of entries) expect(e).toContain(declares);
  }
});

test.each(Object.entries(FLOORS))("%s 實際裝到的版本 ≥ 修補版 %s", (name, patched) => {
  const versions = yarnEntries(name).map((e) => e.match(/^  version: (\S+)/m)[1]);
  expect(versions.length).toBeGreaterThan(0);
  for (const v of versions) expect(gte(v, patched)).toBe(true);
});
