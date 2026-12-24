// Android 模擬器 e2e 的環境層：純函式（unit 守護 tests/unit/android_e2e.test.js）＋
// 給 fixture／scripts/run-android-e2e.mjs 共用的 adb 定位。設計見 docs/android-e2e.md。
const fs = require('fs');
const os = require('os');
const path = require('path');

// 環境問題（沒有模擬器、座標換算對不上）一律帶這個前綴丟出，
// run-android-e2e.mjs 據此把整輪判成 exit 2，而不是測試紅。
const ENV_ERROR_TAG = '[android-env]';

// 原生 Pixel 6（1080x2400 @420dpi ⇒ 412 CSS px 寬、DPR 2.625），跟真手機同比例。
const AVD_NAME = 'pttchrome_e2e';
const AVD_DEVICE = 'pixel_6';
const SYSTEM_IMAGE = 'system-images;android-34;google_apis;x86_64';

// 只碰模擬器：開發機上常同時連著實機（無線 adb），測試會斷網、清 Chrome 資料，
// 絕不能落到使用者的手機上。ANDROID_SERIAL 明確指定時照用（使用者自己負責）。
function pickEmulatorSerial(serials, env = {}) {
  if (env.ANDROID_SERIAL) return serials.includes(env.ANDROID_SERIAL) ? env.ANDROID_SERIAL : null;
  const emus = serials.filter((s) => /^emulator-\d+$/.test(s));
  return emus.length === 1 ? emus[0] : null;
}

// 頁面 CSS px → 螢幕 device px。origin ＝ WebView 在螢幕上的 bounds（UIAutomator），
// **不可寫死網址列高度**：斷網後系統會在狀態列下插一條「No internet connection」，
// 整個內容區往下推 55px，而且是幾秒後才出現。
function toDevicePoint(origin, dpr, { x, y }) {
  return { x: Math.round(origin.x + x * dpr), y: Math.round(origin.y + y * dpr) };
}

// `dumpsys activity top` 的 View 樹裡 APK 的 WebView（SelectionWebView）；沒有 ⇒ null。
function webViewBounds(text) {
  const m = /SelectionWebView\{\S+ \S+ \S+ (\d+),(\d+)-(\d+),(\d+)/.exec(text);
  if (!m) return null;
  const [x, y, r, b] = m.slice(1).map(Number);
  return { x, y, width: r - x, height: b - y };
}

// `adb devices` 輸出 → 已就緒（state=device）的 serial。
function parseAdbDevices(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map((l) => /^(\S+)\s+device\b/.exec(l))
    .filter(Boolean)
    .map((m) => m[1]);
}

// launchBrowser 之類失敗的當下，模擬器是不是已經整台不見了（adb devices 輸出裡沒有它）。
// 是 ⇒ 回帶 ENV_ERROR_TAG 的訊息（呼叫端改拋這個，run-android-e2e 才判成環境）；裝置還在、
// 或 adb 本身跑不出結果（devicesText 為 null）⇒ null（照原錯誤算）。
function vanishedDeviceError(err, devicesText, serial) {
  if (devicesText == null || !serial) return null;
  if (parseAdbDevices(devicesText).includes(serial)) return null;
  const msg = String((err && err.message) || err || '').split('\n')[0];
  return `${ENV_ERROR_TAG} 模擬器 ${serial} 在這一步整台消失（${msg}）；看 Emulator post-mortem 與 docs/android-e2e.md 踩坑表`;
}

// 裝置資訊 log 用（CI 與本機各裝哪一版，出事時對照 docs/android-e2e.md 的 CONFIRMED 版本）。
// 系統映像 source.properties 的 Pkg.Revision；沒有 ⇒ null。
function parseImageRevision(text) {
  const m = /^Pkg\.Revision\s*=\s*(\S+)/m.exec(String(text || ''));
  return m ? m[1] : null;
}

// `dumpsys package <pkg>` 的第一個 versionName；沒有 ⇒ null。
function parseVersionName(text) {
  const m = /versionName=(\S+)/.exec(String(text || ''));
  return m ? m[1] : null;
}

// `dumpsys activity activities` → 現在在前景（resumed）的 Activity：{ pkg, task }；讀不到 ⇒ null。
// 例：`topResumedActivity=ActivityRecord{3d2a1b u0 com.android.chrome/org.chromium...Activity t15}`。
// task 用來分辨「Chrome 的跳板（IntentDispatcher）還疊在呼叫端的 task 裡」與「Chrome 已在
// 自己的 task 開好分頁」：只看套件名的話跳板一出現就成立，之後真分頁才把呼叫端蓋掉。
function parseResumedActivity(text) {
  const m = /(?:topResumedActivity|mResumedActivity)[:=]\s*ActivityRecord\{\S+ u\d+ ([\w.]+)\/\S+ t(\d+)\}/.exec(
    String(text || '')
  );
  return m ? { pkg: m[1], task: Number(m[2]) } : null;
}

// 模擬器兩次 `cat /proc/stat` 之間的 CPU 閒置比例（%，idle＋iowait 都算閒）；讀不到或差值為 0 ⇒ null。
// 開跑前用它等冷開機的背景忙碌期過去（fixtures.js#waitSystemSettled）。
function cpuIdlePercent(prevText, curText) {
  const parse = (t) => {
    const line = String(t || '').split('\n').find((l) => /^cpu\s/.test(l));
    if (!line) return null;
    const v = line.trim().split(/\s+/).slice(1, 9).map(Number);
    return { total: v.reduce((a, b) => a + (b || 0), 0), idle: (v[3] || 0) + (v[4] || 0) };
  };
  const a = parse(prevText);
  const b = parse(curText);
  if (!a || !b || b.total <= a.total) return null;
  return Math.round(((b.idle - a.idle) / (b.total - a.total)) * 100);
}

// `cmd package resolve-activity --brief -a MAIN -c HOME` → 桌面 App 套件名（最後一行 pkg/activity）。
function parseHomePackage(text) {
  const lines = String(text || '').trim().split(/\r?\n/);
  const m = /^([\w.]+)\//.exec((lines[lines.length - 1] || '').trim());
  return m ? m[1] : null;
}

// logcat（ActivityManager:E）→ 每一則「ANR in」起算的段落（到下一則 ANR 或 60 行為止）；沒有 ⇒ ''。
function anrExcerpt(text) {
  const lines = String(text || '').split(/\r?\n/);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/ANR in /.test(lines[i])) continue;
    let j = i + 1;
    while (j < lines.length && j < i + 60 && !/ANR in /.test(lines[j])) j++;
    out.push(lines.slice(i, j).join('\n'));
    i = j - 1;
  }
  return out.join('\n\n');
}

// 前景 App 的套件名；讀不到 ⇒ null。
function parseResumedPackage(text) {
  const r = parseResumedActivity(text);
  return r ? r.pkg : null;
}

// `dumpsys notification --noredact` → 某套件現在掛著的通知內文（沒有 ⇒ []）。dump 後半還有歷史紀錄，
// 那裡印的是 StatusBarNotification，只認 NotificationRecord。
function activeNotificationTexts(text, pkg) {
  return String(text || '')
    .split(/^\s*NotificationRecord\(/m)
    .slice(1)
    .filter((r) => (/\bpkg=([\w.]+)/.exec(r.split('\n')[0]) || [])[1] === pkg)
    .map((r) => (/android\.text=\w+ \((.*)\)/.exec(r) || [])[1] || '');
}

// `dumpsys input_method` 的 SoftInputShowHideHistory → 系統每一次「叫出鍵盤」（時間＋理由）。
// 輸入法還沒畫出來就被收掉的那種，mInputShown 取樣拍不到，這裡有。
function imeShowRequests(text) {
  return [...String(text || '').matchAll(/time=([\d-]+ [\d:.]+)[^\n]*\n\s*reason=(SHOW_\w+)/g)].map((m) => `${m[1]} ${m[2]}`);
}

// debug APK（`android/` 的 assembleDebug）：applicationId 多 `.debug`，Activity 類別名不變。
const APK_PKG = 'io.github.abccbaandy.pttchrome.debug';
const APK_ACTIVITY = `${APK_PKG}/io.github.abccbaandy.pttchrome.MainActivity`;

// 要裝的 APK：env ANDROID_E2E_APK（CI）或本機 gradle 的預設輸出位置。
function apkPath(env = process.env, root = path.resolve(__dirname, '../../..')) {
  return env.ANDROID_E2E_APK || path.join(root, 'android/app/build/outputs/apk/debug/app-debug.apk');
}

// APK 的 SharedPreferences（AppSettings.kt）：開 dev server 模式。網址不給 ⇒ 預設
// http://localhost:8080/（PageSource.DEFAULT_DEV_URL），adb reverse 正好接到 host 的 dev server。
// 屬性值用單引號：整段要包在 `sh -c "…echo \"…\"…"` 裡。
const APK_DEV_PREFS_XML =
  "<?xml version='1.0' encoding='utf-8' standalone='yes' ?>" +
  "<map><boolean name='dev_server_enabled' value='true' /></map>";

function sdkRoot(env = process.env, platform = process.platform) {
  if (env.ANDROID_HOME) return env.ANDROID_HOME;
  if (env.ANDROID_SDK_ROOT) return env.ANDROID_SDK_ROOT;
  if (platform === 'win32' && env.LOCALAPPDATA) return path.join(env.LOCALAPPDATA, 'Android', 'Sdk');
  if (platform === 'darwin') return path.join(os.homedir(), 'Library', 'Android', 'sdk');
  return path.join(os.homedir(), 'Android', 'Sdk');
}

// 縮螢幕（`wm size`）復原完成了沒：`wm size` 不再列 Override size，而且 `dumpsys window` 沒在凍結
// （WindowManager 換顯示設定時會先凍住畫面，換完才解凍）。dumpsysWindow 是
// `dumpsys window | grep -E "mDisplayFrozen|mLastDisplayFreeze"` 的輸出：CI 的 android-34 映像有的 run
// 印 mDisplayFrozen=false，有的 run 整個沒有這一欄、只有 mLastDisplayFreezeDuration ⇒ 兩種都算沒凍結，
// 只有 mDisplayFrozen=true 才算還在換。兩欄都讀不到（dumpsys 失敗、空字串）不算完成。
function screenSizeRestored(wmSize, dumpsysWindow) {
  const size = String(wmSize || '');
  if (!/Physical size:/.test(size) || /Override size:/.test(size)) return false;
  const win = String(dumpsysWindow || '');
  if (/mDisplayFrozen=true/.test(win)) return false;
  return /mDisplayFrozen=false|mLastDisplayFreeze/.test(win);
}

// SDK 裡的工具；找不到回 null（交給呼叫端判 exit 2）。adb 另外退回 PATH（CI 的 runner）。
function sdkTool(name, env = process.env, platform = process.platform) {
  const exe = platform === 'win32' ? (name === 'avdmanager' || name === 'sdkmanager' ? '.bat' : '.exe') : '';
  const dir = { adb: 'platform-tools', emulator: 'emulator', avdmanager: 'cmdline-tools/latest/bin', sdkmanager: 'cmdline-tools/latest/bin' }[name];
  const p = path.join(sdkRoot(env, platform), dir, name + exe);
  if (fs.existsSync(p)) return p;
  return name === 'adb' ? 'adb' : null;
}

module.exports = {
  activeNotificationTexts,
  imeShowRequests,
  ENV_ERROR_TAG,
  AVD_NAME,
  AVD_DEVICE,
  SYSTEM_IMAGE,
  pickEmulatorSerial,
  toDevicePoint,
  parseAdbDevices,
  vanishedDeviceError,
  parseImageRevision,
  parseVersionName,
  parseResumedPackage,
  parseResumedActivity,
  cpuIdlePercent,
  parseHomePackage,
  anrExcerpt,
  screenSizeRestored,
  webViewBounds,
  APK_PKG,
  APK_ACTIVITY,
  APK_DEV_PREFS_XML,
  apkPath,
  sdkRoot,
  sdkTool,
};
