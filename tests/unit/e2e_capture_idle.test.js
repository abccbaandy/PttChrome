// offline e2e：「這個動作送了哪些鍵」一律用 helpers/capture.js 的 startCapture 開始記。
//
// 截斷的卷放完後，好讀約 620ms 會自己補送一次 PageDown。測試在那之前自己掛 window.__stubWSSent 開始記，
// 記錄裡就會多一個 ESC[6~，紅綠看機器快慢（2026-12-28 nightly；試驗又找到 5 條同樣的）。startCapture 會先等它送完。
// 會照著送出的鍵回畫面的假 PTT（callback 裡不只 push）不在此限。
import { readFileSync } from "node:fs";
import path from "node:path";
import { offlineSpecFiles } from "../../scripts/e2e-project-files.mjs";

const OFFLINE_DIR = path.join(__dirname, "..", "e2e", "offline");
const PLAIN_RECORDER = /__stubWSSent\s*=\s*\((\w+)\)\s*=>\s*window\.\w+\.push\(\1\)/;
// 檔名 → 為什麼可以自己掛。
const ALLOWED = {
  "easy-reading.offline.spec.js": "數的就是好讀自己送的 PageDown，不可以等它停",
  "wheel_stuck_button.offline.spec.js": "量一格滾輪的前後，量完就拆；畫面不是好讀文章",
};

test("只記錄送出的鍵就用 startCapture，不自己掛 __stubWSSent", () => {
  const bad = offlineSpecFiles()
    .map((f) => [f.split("/").pop(), readFileSync(path.join(OFFLINE_DIR, f), "utf8")])
    .filter(([, src]) => PLAIN_RECORDER.test(src))
    .map(([name]) => name);
  expect(bad.sort()).toEqual(Object.keys(ALLOWED).sort());
});
