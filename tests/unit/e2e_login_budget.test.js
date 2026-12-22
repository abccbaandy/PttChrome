// live e2e 的「登入預算」守護（2026-08-25）。
//
// 為什麼要有這條：PTT 有一層站方自有的 DDoS/BOT 防護，觸發條件是**短時間內大量登入**，
// 踩到之後帳號被暫時封鎖，整輪 live e2e 每一條都卡在登入閘門，而且每次重試都在延長封鎖。
// 實錄：`easy-reading-list.spec.js` 一支就自己 `page.goto('/') + login()` 九次，整輪十幾次，
// 連跑兩輪就被鎖住（tests/e2e/README.md 有完整處置）。
//
// 修法是「整輪只登入一次」——唯一的登入點是 `helpers/fixtures.js` 的共用 session。
// 這條測試把那個約定變成會紅的規則：**任何 live spec 都不准自己呼叫 login()，
// 也不准自己開站（page.goto）**。
//
// 2026-08-26 收緊到「一輪一次」：在那之前還有兩條 spec 有豁免權（enhance 的自動登入
// 與 deep-link，被測行為本身就是開站），一輪三次登入，連跑五輪照樣被鎖。現在
//   - 共用 session 的開機**就是**產品的自動登入（fixtures.js 的 autoLoginBoot）
//     ⇒ 那條 spec 改成斷言開機留下的證據；
//   - deep link 改走 hashchange（同一個已登入分頁再貼一次連結，deep_link_entry.js
//     明列的第 2 條進入路徑）。
// ⇒ 豁免名單清空，整輪一次登入。
// 純靜態掃描，不連網、不開瀏覽器，所以放 unit（e2e 素材不穩，見 CLAUDE.md 測試段）。
import fs from "fs";
import path from "path";
import { e2eProjectFiles, E2E_DIR } from "../../scripts/e2e-project-files.mjs";

// 範圍取自 playwright.config.js 的 live project（遞迴、含 .test.js／.spec.mjs）：
// 自己 readdirSync 頂層會漏掉子目錄的 spec，而 Playwright 照樣會在 live 跑它。
const liveSpecs = e2eProjectFiles("live");

// 只掃**程式碼**：這些檔案的註解本來就在談 login() 與 page.goto('/')（那正是規範的
// 內容），連註解一起掃會被自己的說明文字誤判。
// 刻意只砍「整行的行註解」而不是任何 '//'：後者會把 'http://localhost:8080' 這種
// 字串攔腰切斷。區塊註解一併移除。
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"))
    .join("\n");
}

const read = (f) =>
  stripComments(fs.readFileSync(path.join(E2E_DIR, f), "utf8"));

describe("live e2e 登入預算", () => {
  test("掃描範圍不是空的（檔名規則改了要在這裡發現，不能靜默通過）", () => {
    expect(liveSpecs.length).toBeGreaterThanOrEqual(1);
  });

  // 2026-10 定案：live 只保證核心（登入、主選單／列表／文章不跑版不亂碼、開圖），
  // 其餘功能一律 offline（scenario 卷，tests/e2e/README.md「live 範圍」）。live 多一支
  // spec ＝多一份「不能反覆跑到綠」的測試；要加必須是有意識的決定，先改這條。
  test("live 只有核心 spec（其餘功能一律 offline）", () => {
    expect(liveSpecs).toEqual(["core.spec.js"]);
  });

  test("沒有任何 live spec 自己呼叫 login()", () => {
    // 也擋改名呼叫（`const { login: doLogin } = …` → `doLogin(`）：任何 *login( 都算。
    const offenders = liveSpecs.filter((f) => /\w*login\s*\(/i.test(read(f)));
    expect(offenders).toEqual([]);
  });

  // 自己開站（`page.goto`）＝多一條連線、多一次登入（dev build 開站即 connect）。
  // 名單現在是**空的**：連「開站自動登入」與 deep link 都改成搭共用 session 的那一次
  // 開機，沒有任何 spec 有資格自己開站。多一個進來就是多一次登入，必須先改這條測試。
  test("沒有任何 live spec 自己開站（page.goto）", () => {
    const booting = liveSpecs.filter((f) => /page\.goto\(/.test(read(f)));
    expect(booting).toEqual([]);
  });

  // 自己開 browser context 同樣等於多一條連線。preflight 不在 liveSpecs 裡（它是
  // 獨立 project，只連線不登入），所以掃得乾淨。
  test("沒有任何 live spec 自己開 browser context", () => {
    const offenders = liveSpecs.filter((f) =>
      /browser\.newContext\(/.test(read(f)),
    );
    expect(offenders).toEqual([]);
  });

  test("唯一的登入點是共用 session fixture", () => {
    const fixtures = fs.readFileSync(
      path.join(E2E_DIR, "helpers", "fixtures.js"),
      "utf8"
    );
    // 只有產品自己的自動登入這一條路（PTT 已沒有 guest，不准再退回手動登入）。
    expect(fixtures).toContain("await autoLoginBoot(page)");
    expect(fixtures).not.toMatch(/\blogin\(page/);
  });

  // 核心 spec 的登入測項斷言的是共用 session 開機留下的證據（shared.boot），而那份證據
  // 只有走 autoLoginBoot 時才會是 auto:true ⇒ fixture 一旦改回手動登入，那條會紅，
  // 而不是靜默失去「開站自動登入」的覆蓋。
  test("核心 spec 的登入測項斷言共用 session 的開機證據", () => {
    const src = read("core.spec.js");
    expect(src).toContain("boot.auto");
  });

  // deep link 的完整落地改由 offline 重放（scenario 卷）守，入口仍是 hashchange
  // （deep_link_entry.js 明列的第 2 條路徑），與 live 時代同一條。
  test("deep link 落地（offline）走 hashchange", () => {
    const src = fs.readFileSync(
      path.join(E2E_DIR, "offline", "deep_link_landing.offline.spec.js"),
      "utf8"
    );
    expect(src).toContain("location.hash");
  });

  test("共用 session 在被封鎖時不會再開連線（閂鎖擋在 newContext 之前）", () => {
    const fixtures = fs.readFileSync(
      path.join(E2E_DIR, "helpers", "fixtures.js"),
      "utf8"
    );
    const guard = fixtures.indexOf("assertNotBotBlocked()");
    const context = fixtures.indexOf("browser.newContext");
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(context);
  });

  test("每輪開跑會清掉閂鎖（否則被鎖一次之後就永遠略過）", () => {
    const cfg = fs.readFileSync(
      path.join(__dirname, "..", "..", "playwright.config.js"),
      "utf8"
    );
    expect(cfg).toContain("globalSetup");
    const setup = fs.readFileSync(path.join(E2E_DIR, "global-setup.js"), "utf8");
    expect(setup).toContain("clearBotBlock()");
  });
});
