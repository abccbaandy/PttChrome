// 新功能介紹每條的「⚙ 設定」對應表（src/js/whats_new_settings.js，P71）。
//
// 鎖的症狀：README 加了新功能卻忘了補對應 ⇒ 那條沒有設定按鈕（靜默）；對應到不存在的設定 ⇒
// 按下去開了設定頁卻停在別處（靜默）。所以：真的 README 每一條都要有一列（key 或明確 null），
// 每個 key 都要真的在設定搜尋索引裡（也就是設定頁上的 data-pref-anchor）。
import fs from "fs";
import path from "path";
import { parseReadmeFeatures } from "../../src/js/whats_new";
import { FEATURE_SETTING, settingKeyFor } from "../../src/js/whats_new_settings";
import { PREF_SEARCH_ITEMS } from "../../src/js/pref_search";

const readme = fs.readFileSync(path.join(__dirname, "../../README.md"), "utf8");
const names = parseReadmeFeatures(readme).map((f) => f.name);
const indexKeys = new Set(PREF_SEARCH_ITEMS.map((it) => it.key));

test("README 每條功能都在對應表裡（沒有開關就寫 null）", () => {
  const missing = names.filter(
    (n) => !Object.prototype.hasOwnProperty.call(FEATURE_SETTING, n),
  );
  expect(missing).toEqual([]);
});

test("對應表沒有 README 已經沒有的名稱（改名、刪功能要跟著改）", () => {
  const known = new Set(names);
  expect(Object.keys(FEATURE_SETTING).filter((n) => !known.has(n))).toEqual([]);
});

test("每個 key 都在設定搜尋索引裡（設定頁跳得到）", () => {
  const bad = Object.entries(FEATURE_SETTING).filter(
    ([, key]) => key !== null && !indexKeys.has(key),
  );
  expect(bad).toEqual([]);
});

test("大部分功能都有開關（防整張表被寫成 null 了事）", () => {
  const withKey = names.filter((n) => FEATURE_SETTING[n]);
  expect(withKey.length / names.length).toBeGreaterThan(0.7);
});

test("settingKeyFor：沒有開關、不認得的名稱 ⇒ null", () => {
  expect(settingKeyFor("好讀模式")).toBe("enableEasyReading");
  expect(settingKeyFor("設為全部已讀")).toBeNull();
  expect(settingKeyFor("沒有這個功能")).toBeNull();
  expect(settingKeyFor("toString")).toBeNull();
});

test("設定頁依平台不畫的項目不放按鈕（按了找不到那一項）", () => {
  const web = { android: false, ssh: true };
  const app = { android: true, ssh: true };
  expect(settingKeyFor("內建 Proxy 連線", web)).toBe("useProxy");
  expect(settingKeyFor("內建 Proxy 連線", app)).toBeNull();
  expect(settingKeyFor("SSH 連線", web)).toBe("connectionProtocol");
  expect(settingKeyFor("SSH 連線", app)).toBeNull();
  expect(settingKeyFor("SSH 連線", { android: false, ssh: false })).toBeNull();
  expect(settingKeyFor("好讀模式", app)).toBe("enableEasyReading");
});

// 只對 Android App 有用的格子（pref_schema appOnly）：網頁版設定頁不畫 ⇒ 不放按鈕；App 照舊。
test("網頁版：設定頁不畫的 appOnly 項目不放按鈕", () => {
  const name = "行動網路省流量開圖";
  expect(settingKeyFor(name, { android: false, ssh: true })).toBeNull();
  expect(
    settingKeyFor(name, { android: false, ssh: true, mobile: true }),
  ).toBeNull();
  expect(settingKeyFor(name, { android: true, ssh: true })).toBe(
    "tapToLoadImagesOnMobileData",
  );
  expect(settingKeyFor(name, { android: true, ssh: true, mobile: true })).toBe(
    "tapToLoadImagesOnMobileData",
  );
});

// 手機版面收起的格子（pref_schema desktopOnly：雙欄、側欄、熱鍵、F5、滑鼠滾輪…）：
// 設定頁上沒有那一格 ⇒ 不放按鈕；桌機照舊。
test("手機版面：設定頁不畫的 desktopOnly 項目不放按鈕", () => {
  const web = { android: false, ssh: true };
  const phone = { android: true, ssh: true, mobile: true };
  for (const name of [
    "寬螢幕雙欄閱讀",
    "文章工具側欄",
    "跳到第一篇未讀",
    "重新整理",
    "文章代碼（AID）一鍵跳文",
    "列表原生捲動",
  ]) {
    expect(settingKeyFor(name, web), name).not.toBeNull();
    expect(settingKeyFor(name, phone), name).toBeNull();
  }
  expect(settingKeyFor("自動開圖／影片預覽", phone)).toBe("autoLoadArticleImages");
  expect(settingKeyFor("手機文章資訊", phone)).toBe("mobileArticleInfo");
});
