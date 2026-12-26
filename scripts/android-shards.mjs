// Android e2e 的分片：照**時間**分，不照檔案或條數（scripts/run-android-e2e.mjs 收到 --shard=N/M 時用）。
//
// Playwright 自己的 --shard 是把測試照順序切成條數差不多的連續幾段；這裡一條從 9 秒到 70 秒都有，
// 切出來會有一片是別片的兩倍，而整輪 CI 等的就是最慢那片。
//
// 清單來自 `playwright test --list`（真的會跑的那些），不是這張表：表只給秒數，沒列到的測試照樣會分到
// （用 DEFAULT_SECONDS），所以忘了更新只會變得不平均，不會漏跑。守護 tests/unit/android_e2e.test.js。

// [檔名, 標題裡的一段字, 秒數]。CI 上量的中位數（2026-12-26，12 輪；含開 App／Chrome），差幾秒不必改。
export const TEST_SECONDS = [
  ["apk", "返回鍵：沒有 sentinel 也先問網頁", 16],
  ["apk", "文章裡的網址：交給外部瀏覽器", 11],
  ["apk", "⌨ 軟鍵盤：WebView 不縮", 17],
  ["apk", "連做八次：鍵盤一次都不會出現", 70],
  ["apk", "鍵盤不會自己跳出來", 38],
  ["apk", "App 收掉之後不會留下通知", 9],
  ["list_card_blacklist", "長按卡片的序號・日期／作者／標題", 25],
  ["mobile_chrome", "更多 sheet：真 tap 打開", 10],
  ["mobile_chrome", "好讀文章換行版面", 14],
  ["mobile_input", "工具列：真 tap 終端機與按鍵面板", 14],
  ["mobile_input", "⌨ 叫出軟鍵盤", 20],
  ["mobile_input", "系統返回鍵", 12],
  ["native_select", "內文：長按不放直接拖出範圍", 48],
  ["native_select", "推文：選字列多「這則推文」", 38],
  ["native_select", "列表卡片長按 →「選取文字」", 23],
  ["native_select", "開關關掉 ⇒", 22],
  ["select_mode", "選取模式開：拖結尾把手放手", 16],
  ["select_mode", "對照組：選取模式關", 10],
];
export const DEFAULT_SECONDS = 20;
// 同一個檔案盡量留在同一片：beforeAll 縮一次螢幕、afterAll 復原一次，拆開就每片各付一次（換螢幕尺寸越少越好，
// docs/android-e2e.md 踩坑表的 issue #287）。整份超過 GROUP_SECONDS 才照順序切成幾段，不然它自己就是最慢的那片。
export const KEEP_TOGETHER = ["native_select"];
export const GROUP_SECONDS = 90;

const baseName = (file) => file.split("/").pop().replace(/\.android\.spec\.js$/, "");

export function secondsOf(file, title) {
  const hit = TEST_SECONDS.find(([f, t]) => f === baseName(file) && title.includes(t));
  return hit ? hit[2] : DEFAULT_SECONDS;
}

// playwright --list --reporter=json 的報告 → [{ file, line, title }]
export function listedTests(report) {
  const out = [];
  const walk = (suite) => {
    for (const s of suite.specs || []) out.push({ file: s.file, line: s.line, title: s.title });
    for (const s of suite.suites || []) walk(s);
  };
  ((report && report.suites) || []).forEach(walk);
  return out;
}

// 每片要跑的 `檔案:行號`（同一行產生的多條測試分不開，算同一份），與估計秒數。
// 重的先放、放進目前最輕的那片；同樣的輸入每片算出來都一樣（各片在不同機器上各算一次）。
export function assignShards(tests, total) {
  const units = new Map();
  const part = new Map(); // KEEP_TOGETHER 的檔案 → 正在裝的是第幾段
  const inOrder = [...tests].sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line));
  for (const t of inOrder) {
    const target = `${t.file}:${t.line}`;
    let key = target;
    if (KEEP_TOGETHER.includes(baseName(t.file))) {
      const n = part.get(t.file) || 0;
      const cur = units.get(`${t.file}#${n}`);
      const full = cur && !cur.targets.has(target) && cur.seconds + secondsOf(t.file, t.title) > GROUP_SECONDS;
      part.set(t.file, full ? n + 1 : n);
      key = `${t.file}#${part.get(t.file)}`;
    }
    const u = units.get(key) || { key, targets: new Set(), seconds: 0 };
    u.targets.add(target);
    u.seconds += secondsOf(t.file, t.title);
    units.set(key, u);
  }
  const sorted = [...units.values()].sort((a, b) => b.seconds - a.seconds || (a.key < b.key ? -1 : 1));
  const shards = Array.from({ length: total }, () => ({ targets: [], seconds: 0 }));
  for (const u of sorted) {
    const lightest = shards.reduce((m, s) => (s.seconds < m.seconds ? s : m));
    lightest.targets.push(...u.targets);
    lightest.seconds += u.seconds;
  }
  for (const s of shards) s.targets.sort();
  return shards;
}
