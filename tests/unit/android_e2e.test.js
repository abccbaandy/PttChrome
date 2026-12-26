// Android 模擬器 e2e 設施的純函式守護（不碰 adb、不開模擬器）。設計見 docs/android-e2e.md。
//
// 要鎖住的幾件事：
//   - 只會選到模擬器：開發機常同時連著實機（無線 adb），測試會斷網、清 Chrome 資料；
//   - 環境問題 → exit 2、真失敗 → exit 1，兩者混在一起時以真失敗為準（不可被蓋掉）；
//   - `--if-changed` 名單裡的路徑都還存在（改名不得讓它靜默變成「永遠略過」）；
//   - live project 不會順手把 android spec 抓去跑。
import fs from "fs";
import path from "path";
import config from "../../playwright.config.js";
import androidEnv from "../e2e/android/android_env.js";
import { ANDROID_E2E_GLOBS, globToRegExp, matchAndroidE2e } from "../../scripts/android-e2e-needed.mjs";
import { ARCHIVE_NAME, emulatorArgs, snapshotUsable } from "../../scripts/android-avd.mjs";
import { apkBuildPlan, classifyReport, parseArgs } from "../../scripts/run-android-e2e.mjs";
import { assignShards, GROUP_SECONDS, KEEP_TOGETHER, listedTests, secondsOf, TEST_SECONDS } from "../../scripts/android-shards.mjs";

const { ENV_ERROR_TAG, pickEmulatorSerial, toDevicePoint, parseAdbDevices } = androidEnv;
const ROOT = path.resolve(__dirname, "../..");

describe("pickEmulatorSerial：只碰模擬器", () => {
  const phone = "adb-XXXX._adb-tls-connect._tcp";
  test("實機＋一台模擬器 ⇒ 選模擬器", () => {
    expect(pickEmulatorSerial([phone, "emulator-5554"], {})).toBe("emulator-5554");
  });
  test("只有實機 ⇒ 不選", () => {
    expect(pickEmulatorSerial([phone], {})).toBeNull();
    expect(pickEmulatorSerial(["R5CT1234567"], {})).toBeNull();
  });
  test("兩台模擬器 ⇒ 不猜（要 ANDROID_SERIAL）", () => {
    expect(pickEmulatorSerial(["emulator-5554", "emulator-5556"], {})).toBeNull();
    expect(pickEmulatorSerial(["emulator-5554", "emulator-5556"], { ANDROID_SERIAL: "emulator-5556" })).toBe("emulator-5556");
  });
  test("ANDROID_SERIAL 指定但不在線上 ⇒ 不退回自動挑", () => {
    expect(pickEmulatorSerial(["emulator-5554"], { ANDROID_SERIAL: "emulator-5556" })).toBeNull();
  });
});

describe("座標與 adb 輸出", () => {
  test("toDevicePoint：CSS px × DPR ＋ WebView 原點", () => {
    expect(toDevicePoint({ x: 0, y: 330 }, 2.625, { x: 160, y: 44 })).toEqual({ x: 420, y: 446 });
  });
  test("parseAdbDevices 只收 state=device", () => {
    const out = "List of devices attached\nemulator-5554\tdevice product:sdk\nemulator-5556\toffline\nabc\tunauthorized\n\n";
    expect(parseAdbDevices(out)).toEqual(["emulator-5554"]);
  });
});

describe("dumpsys 解析", () => {
  test("activeNotificationTexts：只收該套件現在掛著的，歷史紀錄不算", () => {
    const dump = [
      "  Notification List:",
      "    NotificationRecord(0x0a1: pkg=a.b.debug user=UserHandle{0} id=1 tag=null importance=2 key=0|a.b.debug|1|null|10192: Notification(...))",
      "      extras={",
      "        android.title=String (PttChrome)",
      "        android.text=String (未連線)",
      "    NotificationRecord(0x0a2: pkg=a.b.debug.other user=UserHandle{0} id=1 tag=null)",
      "        android.text=String (別的 App)",
      "  mArchive=Archive (1 notification)",
      "    StatusBarNotification(pkg=a.b.debug user=UserHandle{0} id=1)",
    ].join("\n");
    expect(androidEnv.activeNotificationTexts(dump, "a.b.debug")).toEqual(["未連線"]);
    expect(androidEnv.activeNotificationTexts("", "a.b.debug")).toEqual([]);
  });
  test("imeShowRequests：只收叫出鍵盤的那幾筆", () => {
    const dump = [
      "    SoftInputShowHideHistory #0:",
      "      time=2026-12-23 17:37:48.884 (timestamp=82604)",
      "      reason=SHOW_AUTO_EDITOR_FORWARD_NAV inFullscreenMode=false",
      "    SoftInputShowHideHistory #1:",
      "      time=2026-12-23 17:37:50.101 (timestamp=83822)",
      "      reason=HIDE_SOFT_INPUT inFullscreenMode=false",
    ].join("\n");
    expect(androidEnv.imeShowRequests(dump)).toEqual(["2026-12-23 17:37:48.884 SHOW_AUTO_EDITOR_FORWARD_NAV"]);
  });
});

describe("classifyReport：0／1／2 的依據", () => {
  const report = (results, extra = {}) => ({
    suites: [{ specs: [{ tests: [{ results }] }] }],
    errors: [],
    stats: { expected: results.filter((r) => r.status === "passed").length },
    ...extra,
  });
  const envErr = { message: `Error: ${ENV_ERROR_TAG} 觸控落點偏移` };
  const realErr = { message: "Error: expect(received).toBe(expected)" };

  test("全過 ⇒ pass", () => {
    expect(classifyReport(report([{ status: "passed" }]))).toBe("pass");
  });
  test("失敗全是環境錯誤 ⇒ env", () => {
    expect(classifyReport(report([{ status: "failed", errors: [envErr] }]))).toBe("env");
  });
  test("REGRESSION 防線：環境錯誤混真失敗 ⇒ fail（不可被蓋掉）", () => {
    expect(
      classifyReport(report([{ status: "failed", errors: [envErr] }, { status: "failed", errors: [realErr] }]))
    ).toBe("fail");
    expect(classifyReport(report([{ status: "timedOut", errors: [realErr] }]))).toBe("fail");
  });
  // 模擬器程序中途整台消失：當下那條拿到 Playwright 的 `androidDevice.*: Device is closed`
  // （不帶標記），之後每條都是 fixture 的「找不到唯一的模擬器」。那不是斷言紅，原本卻被判成
  // 「有真失敗」（exit 1），叫人往被測 code 查。
  // 模擬器在 launchBrowser 途中消失時，Playwright 拋的是 `androidDevice.launchBrowser: FAIL`
  // （不是 Device is closed）⇒ 原本被判「有真失敗」。fixture 失敗當下問一次 adb：裝置不在了
  // 就改拋環境錯誤；裝置還在（Chrome 自己起不來）照原樣算真失敗。
  test("launchBrowser 失敗時裝置已不在 adb ⇒ 環境錯誤訊息；還在 ⇒ null", () => {
    const err = new Error("androidDevice.launchBrowser: FAIL");
    const gone = androidEnv.vanishedDeviceError(err, "List of devices attached\n\n", "emulator-5554");
    expect(gone).toContain(androidEnv.ENV_ERROR_TAG);
    expect(gone).toContain("launchBrowser: FAIL");
    expect(androidEnv.vanishedDeviceError(err, "List of devices attached\nemulator-5554\tdevice\n", "emulator-5554")).toBeNull();
    // adb 本身跑不起來（null）＝不知道 ⇒ 不改判。
    expect(androidEnv.vanishedDeviceError(err, null, "emulator-5554")).toBeNull();
  });
  test("模擬器中途消失（Device is closed＋之後找不到模擬器）⇒ env", () => {
    const closed = { message: "Error: androidDevice.launchBrowser: Device is closed" };
    expect(
      classifyReport(report([{ status: "failed", errors: [closed] }, { status: "failed", errors: [envErr] }]))
    ).toBe("env");
    const closedMidTest = { message: "Error: androidDevice.shell: Device is closed\n    at fixtures.js:200" };
    expect(classifyReport(report([{ status: "failed", errors: [closedMidTest] }]))).toBe("env");
    // 真斷言紅混在裡面照樣是 fail。
    expect(
      classifyReport(report([{ status: "failed", errors: [closed] }, { status: "failed", errors: [realErr] }]))
    ).toBe("fail");
  });
  test("worker fixture 掛掉（頂層 errors）帶標記 ⇒ env；不帶 ⇒ fail", () => {
    expect(classifyReport(report([], { errors: [envErr] }))).toBe("env");
    expect(classifyReport(report([], { errors: [realErr] }))).toBe("fail");
  });
  test("沒有報告、一條都沒跑 ⇒ env（不可以當綠）", () => {
    expect(classifyReport(null)).toBe("env");
    expect(classifyReport(report([]))).toBe("env");
  });
});

describe("裝置資訊 log 的解析", () => {
  test("parseImageRevision 取 Pkg.Revision；沒有 ⇒ null", () => {
    expect(androidEnv.parseImageRevision("Pkg.Desc=Google APIs\r\nPkg.Revision=14\r\n")).toBe("14");
    expect(androidEnv.parseImageRevision("Pkg.Desc=x")).toBe(null);
  });
  test("parseVersionName 取第一個 versionName；沒有 ⇒ null", () => {
    const dump = "Packages:\n  Package [com.android.chrome]\n    versionCode=567 minSdk=29\n    versionName=113.0.5672.136\n    versionName=110.0.1\n";
    expect(androidEnv.parseVersionName(dump)).toBe("113.0.5672.136");
    expect(androidEnv.parseVersionName("")).toBe(null);
  });
});

// APK spec 用它判「App 在前景／被丟到背景／外部瀏覽器起來了」。
describe("parseResumedPackage：前景 App", () => {
  test("Android 14 的 topResumedActivity", () => {
    const dump =
      "  Task display areas in top down Z order:\n" +
      "    topResumedActivity=ActivityRecord{3d2a1b u0 com.android.chrome/org.chromium.chrome.browser.ChromeTabbedActivity t15}\n" +
      "    mResumedActivity: ActivityRecord{3d2a1b u0 com.android.chrome/org.chromium.chrome.browser.ChromeTabbedActivity t15}\n";
    expect(androidEnv.parseResumedPackage(dump)).toBe("com.android.chrome");
  });
  test("舊格式 mResumedActivity: 也認；debug APK 的套件名帶 .debug", () => {
    const dump = "  mResumedActivity: ActivityRecord{9f u0 io.github.abccbaandy.pttchrome.debug/io.github.abccbaandy.pttchrome.MainActivity t3}";
    expect(androidEnv.parseResumedPackage(dump)).toBe(androidEnv.APK_PKG);
  });
  test("沒有前景 Activity ⇒ null", () => {
    expect(androidEnv.parseResumedPackage("topResumedActivity=null")).toBe(null);
    expect(androidEnv.parseResumedPackage("")).toBe(null);
    expect(androidEnv.parseResumedActivity("")).toBe(null);
  });
  // 回歸：外部連結那條只等「前景是 Chrome」，Chrome 的跳板（疊在 App 的 task 裡）一出現就
  // 成立 ⇒ 立刻叫回 App，0.2s 後 Chrome 才在自己的 task 開分頁把 App 蓋掉。要能分 task。
  test("parseResumedActivity 帶 task 編號：分得出跳板與 Chrome 自己的 task", () => {
    const trampoline =
      "    topResumedActivity=ActivityRecord{6a u0 com.android.chrome/com.google.android.apps.chrome.IntentDispatcher t144}";
    const tab = "    topResumedActivity=ActivityRecord{3d u0 com.android.chrome/org.chromium.chrome.browser.ChromeTabbedActivity t145}";
    expect(androidEnv.parseResumedActivity(trampoline)).toEqual({ pkg: "com.android.chrome", task: 144 });
    expect(androidEnv.parseResumedActivity(tab)).toEqual({ pkg: "com.android.chrome", task: 145 });
  });
});

// debug APK 的 dev server 設定要對上 AppSettings.kt 的檔名與 key（改名＝APK 靜默載正式站）。
describe("APK dev server 設定", () => {
  const kt = fs.readFileSync(path.join(ROOT, "android/app/src/main/java/io/github/abccbaandy/pttchrome/AppSettings.kt"), "utf8");
  test("檔名 app_settings、key dev_server_enabled 與 AppSettings.kt 一致", () => {
    expect(kt).toMatch(/FILE = "app_settings"/);
    expect(kt).toMatch(/KEY_DEV_ENABLED = "dev_server_enabled"/);
    expect(androidEnv.APK_DEV_PREFS_XML).toContain("name='dev_server_enabled' value='true'");
    expect(fs.readFileSync(path.join(ROOT, "tests/e2e/android/fixtures.js"), "utf8")).toMatch(/shared_prefs\/app_settings\.xml/);
  });
  test("預設 dev 網址就是 localhost:8080（adb reverse 接的那個埠）", () => {
    const ps = fs.readFileSync(path.join(ROOT, "android/app/src/main/java/io/github/abccbaandy/pttchrome/PageSource.kt"), "utf8");
    expect(ps).toMatch(/DEFAULT_DEV_URL = "http:\/\/localhost:8080\/"/);
  });
  test("applicationIdSuffix .debug ⇒ APK_PKG", () => {
    const gradle = fs.readFileSync(path.join(ROOT, "android/app/build.gradle.kts"), "utf8");
    expect(gradle).toMatch(/applicationIdSuffix = "\.debug"/);
    expect(androidEnv.APK_PKG).toBe("io.github.abccbaandy.pttchrome.debug");
  });
});

// 回歸：CI 冷開機後桌面 ANR，返回鍵把 App 丟到背景時桌面接不回前景。開跑前等系統穩定、
// 失敗時附 ANR 段落；這三個解析錯了，等待會白等或永遠不停、診斷會是空的。
describe("系統穩定等待與 ANR 診斷的解析", () => {
  test("cpuIdlePercent：idle＋iowait 算閒，取兩次差值", () => {
    const a = "cpu  100 0 100 700 100 0 0 0 0 0\n";
    const b = "cpu  150 0 150 750 150 0 0 0 0 0\n"; // 差：busy 100、idle+iowait 100
    expect(androidEnv.cpuIdlePercent(a, b)).toBe(50);
  });
  test("cpuIdlePercent：讀不到或沒前進 ⇒ null（不准當成 0% 閒而白等，也不准當成閒）", () => {
    expect(androidEnv.cpuIdlePercent("", "cpu 1 1 1 1\n")).toBeNull();
    expect(androidEnv.cpuIdlePercent("cpu 1 1 1 1\n", "cpu 1 1 1 1\n")).toBeNull();
  });
  test("parseHomePackage：取最後一行的 pkg", () => {
    const out = "priority=0 preferredOrder=0 match=0x108000 specificIndex=-1 isDefault=false\n" +
      "com.google.android.apps.nexuslauncher/.NexusLauncherActivity\n";
    expect(androidEnv.parseHomePackage(out)).toBe("com.google.android.apps.nexuslauncher");
    expect(androidEnv.parseHomePackage("No activity found")).toBeNull();
  });
  test("anrExcerpt：從「ANR in」切段，多則分開；沒有 ⇒ 空字串", () => {
    const log = [
      "E ActivityManager: something else",
      "E ActivityManager: ANR in com.google.android.apps.nexuslauncher",
      "E ActivityManager: Reason: Input dispatching timed out",
      "E ActivityManager: Load: 8.1 / 6.0 / 3.2",
      "E ActivityManager: ANR in com.android.systemui",
      "E ActivityManager: Reason: Broadcast",
    ].join("\n");
    const out = androidEnv.anrExcerpt(log);
    expect(out.split("\n\n")).toHaveLength(2);
    expect(out).toContain("Load: 8.1");
    expect(out).not.toContain("something else");
    expect(androidEnv.anrExcerpt("E ActivityManager: fine")).toBe("");
  });
});

describe("parseArgs", () => {
  test("--if-changed 預設 base 為 origin/dev；其餘透傳", () => {
    expect(parseArgs(["--if-changed", "--grep", "x"])).toMatchObject({ ifChanged: "origin/dev", passthrough: ["--grep", "x"] });
    expect(parseArgs(["--if-changed=HEAD~3", "--no-boot", "--keep-emulator"])).toMatchObject({
      ifChanged: "HEAD~3",
      boot: false,
      keepEmulator: true,
    });
  });
  test("--shard=N/M 自己處理（照時間分），不透傳給 playwright", () => {
    expect(parseArgs(["--no-boot", "--shard=2/3", "--grep", "x"])).toMatchObject({
      shard: { index: 2, total: 3 },
      passthrough: ["--grep", "x"],
    });
    expect(parseArgs([]).shard).toBeNull();
  });
  test("--headless 自己處理，不透傳；預設關", () => {
    expect(parseArgs(["--headless", "--repeat-each=5"])).toMatchObject({ headless: true, boot: true, passthrough: ["--repeat-each=5"] });
    expect(parseArgs([]).headless).toBe(false);
  });
  test("--no-build；預設要建", () => {
    expect(parseArgs([]).build).toBe(true);
    expect(parseArgs(["--no-build"])).toMatchObject({ build: false, passthrough: [] });
  });
});

// CI 的穩定度（docs/android-e2e.md 的 spike、每週 flaky-hunt）是在這組參數上量的，少一個就是另一台機器：
// 沒有 -no-window 在 runner 上開不起來。
describe("emulatorArgs", () => {
  const args = (start) => emulatorArgs({ headless: true, start }).join(" ");
  const around = (from) =>
    `-port 5554 -avd pttchrome_e2e -no-window ${from} -gpu swiftshader_indirect -noaudio -no-boot-anim -camera-back none`;
  test("--headless（CI）從頭開機；快照壞掉的退路要清資料，不然是接著快照那份磁碟開", () => {
    expect(args("cold")).toBe(around("-no-snapshot"));
    expect(args("wipe")).toBe(around("-no-snapshot -wipe-data"));
  });
  // 少了 -no-snapshot-save：關機時把測試弄髒的狀態存回去。少了 -force-snapshot-load：載不起來時模擬器
  // 自己悄悄重開，log 看起來像是用了快照。其餘參數要跟存快照那次一樣，不然載不起來。
  test("從快照開：載不起來就結束、關機不回存", () => {
    expect(args("snapshot")).toBe(around("-snapshot ready -force-snapshot-load -no-snapshot-save"));
  });
  test("本機：有視窗、不佔固定 port", () => {
    const args = emulatorArgs({ headless: false });
    expect(args).not.toContain("-no-window");
    expect(args).not.toContain("-port");
    expect(args).toContain("-no-snapshot");
  });
});

describe("快照能不能用", () => {
  test("系統映像要跟建快照時同一版（磁碟是疊在它上面的差異檔）；讀不到就不用", () => {
    expect(snapshotUsable({ imageRevision: "14" }, "14")).toBe(true);
    expect(snapshotUsable({ imageRevision: "14" }, "15")).toBe(false);
    expect(snapshotUsable({ imageRevision: "14" }, null)).toBe(false);
    expect(snapshotUsable(null, "14")).toBe(false);
    expect(snapshotUsable({}, undefined)).toBe(false);
  });
});

// CI 等的是最慢那片。漏分一條＝那條靜默不跑、CI 照樣全綠。
describe("分片照時間分", () => {
  const spec = (file, line, title) => ({ file: `android/${file}.android.spec.js`, line, title });
  const tests = [
    ...TEST_SECONDS.map(([file, title], i) => spec(file, 100 + i, title)),
    spec("apk", 105, "另一條：App 收掉之後不會留下通知"), // 同一行產生的第二條
    spec("brand_new", 1, "表裡沒有的測試"),
  ];
  test("每一條剛好在一片裡（表裡沒列的也在），同一行的不拆", () => {
    for (const total of [1, 2, 3, 4, 5]) {
      const all = assignShards(tests, total).flatMap((s) => s.targets);
      expect([...all].sort()).toEqual([...new Set(tests.map((t) => `${t.file}:${t.line}`))].sort());
    }
  });
  test("四片差不多重；跟清單順序無關（各片在不同機器上各算一次）", () => {
    const shards = assignShards(tests, 4);
    const seconds = shards.map((s) => s.seconds);
    expect(Math.max(...seconds) - Math.min(...seconds)).toBeLessThanOrEqual(25);
    expect(assignShards([...tests].reverse(), 4)).toEqual(shards);
  });
  test("縮一次螢幕跑完整個檔的 spec 盡量留在同一片：只切成 GROUP_SECONDS 放不下的那幾段", () => {
    for (const f of KEEP_TOGETHER) {
      const total = TEST_SECONDS.filter(([file]) => file === f).reduce((n, [, , s]) => n + s, 0);
      const holding = assignShards(tests, 4).filter((s) => s.targets.some((t) => t.includes(`/${f}.android`)));
      expect(holding.length, f).toBeLessThanOrEqual(Math.ceil(total / GROUP_SECONDS));
    }
  });
  test("listedTests：讀 playwright --list 的 JSON（巢狀 suite）", () => {
    const t = spec("apk", 5, "a");
    expect(listedTests({ suites: [{ specs: [], suites: [{ specs: [{ ...t, tests: [] }] }] }] })).toEqual([t]);
    expect(listedTests(null)).toEqual([]);
  });
  test("表裡每一列都對得到現有的測試（改名不得讓它默默失效）", () => {
    for (const [file, title, seconds] of TEST_SECONDS) {
      const src = fs.readFileSync(path.join(ROOT, `tests/e2e/android/${file}.android.spec.js`), "utf8");
      expect(src, `${file}：${title}`).toContain(title);
      expect(secondsOf(`android/${file}.android.spec.js`, title)).toBe(seconds);
    }
  });
});

// 回歸：本機原本不建 APK，直接裝 build 輸出目錄裡的舊檔 ⇒ apk spec 測的是舊 code。
describe("apkBuildPlan：每輪先建 APK", () => {
  test("本機預設要建；Windows 走 shell＋絕對路徑的 gradlew.bat（整條一個字串）", () => {
    const android = path.join(ROOT, "android");
    expect(apkBuildPlan(parseArgs([]), {}, "win32")).toEqual({
      cmd: `"${path.join(android, "gradlew.bat")}" assembleDebug`,
      args: [],
      cwd: android,
      shell: true,
    });
    expect(apkBuildPlan(parseArgs([]), {}, "linux")).toEqual({
      cmd: path.join(android, "gradlew"),
      args: ["assembleDebug"],
      cwd: android,
      shell: false,
    });
  });
  test("CI 已指定 ANDROID_E2E_APK 或 --no-build ⇒ 不建", () => {
    expect(apkBuildPlan(parseArgs([]), { ANDROID_E2E_APK: "/x/app-debug.apk" }, "linux")).toBeNull();
    expect(apkBuildPlan(parseArgs(["--no-build"]), {}, "win32")).toBeNull();
  });
});

describe("--if-changed 名單", () => {
  test("glob 語意：** 跨目錄、* 不跨 /", () => {
    expect(globToRegExp("src/components/ContextMenu/**").test("src/components/ContextMenu/a/b.jsx")).toBe(true);
    expect(globToRegExp("src/*.js").test("src/a/b.js")).toBe(false);
    expect(globToRegExp("src/css/main.css").test("src/css/mainXcss")).toBe(false);
  });
  test("相關檔案命中、無關檔案不命中、Windows 路徑正規化", () => {
    expect(
      matchAndroidE2e([
        "src/js/context_menu_items.js",
        "src\\components\\ContextMenu\\index.jsx",
        "src/components/MobileToolbar/index.jsx",
        "tests/e2e/android/fixtures.js",
        "src/js/term_view.js",
        "docs/mobile.md",
      ])
    ).toEqual([
      "src/js/context_menu_items.js",
      "src/components/ContextMenu/index.jsx",
      "src/components/MobileToolbar/index.jsx",
      "tests/e2e/android/fixtures.js",
    ]);
  });
  test("名單裡的每個路徑都還存在（改名不得讓它靜默變成永遠略過）", () => {
    for (const g of ANDROID_E2E_GLOBS) {
      const p = g.endsWith("/**") ? g.slice(0, -3) : g;
      expect(fs.existsSync(path.join(ROOT, p)), g).toBe(true);
    }
  });
});

describe("playwright.config：android project", () => {
  const android = config.projects.find((p) => p.name === "android");
  test("存在、只收 android/ 底下的 spec、worker 不會被放大（名稱不得以 offline 開頭）", () => {
    expect(android).toBeTruthy();
    expect(android.testMatch).toBe("android/**/*.android.spec.js");
  });
  test("live project 排除 android/（否則 yarn test:e2e 會去找模擬器）", () => {
    const live = config.projects.find((p) => p.name === "live");
    expect(live.testIgnore).toContain("android/**");
  });
});

// 這兩行刪掉不會讓任何東西編譯失敗，只會讓整輪變成偶發 exit 2（畫面被系統對話框蓋住、
// UIAutomator 讀不到 WebView），而且要冷開機才比較容易遇到。理由見 fixtures.js 註解。
describe("android fixture：擋畫面的對話框", () => {
  const src = fs.readFileSync(path.join(ROOT, "tests/e2e/android/fixtures.js"), "utf8");
  test("pm clear 之後預先授權通知（否則 Android 13+ 跳權限推廣對話框）", () => {
    expect(src).toMatch(/pm clear \$\{CHROME\}; pm grant \$\{CHROME\} android\.permission\.POST_NOTIFICATIONS/);
  });
  test("關掉系統錯誤對話框（模擬器軟體 GPU 上 Chrome 的 GPU 程序會當，跳「keeps stopping」）", () => {
    expect(src).toMatch(/settings put global hide_error_dialogs 1/);
  });
  // CI spike 20 輪有 3 輪：開機後、fixture 設 hide_error_dialogs 之前 Pixel Launcher 就 ANR，
  // 對話框已經掛在畫面上 —— 這個設定只擋之後的，不收已顯示的。順序要先設再關：反過來
  // 的話，兩步之間冒出的 ANR 照樣會顯示。
  test("設完 hide_error_dialogs 再廣播 CLOSE_SYSTEM_DIALOGS，收掉設定前就跳出來的 ANR 對話框", () => {
    const hide = src.indexOf("settings put global hide_error_dialogs 1");
    const close = src.indexOf("am broadcast -a android.intent.action.CLOSE_SYSTEM_DIALOGS");
    expect(close).toBeGreaterThan(-1);
    expect(close).toBeGreaterThan(hide);
  });
  test("launchBrowser 有自己的逾時，卡住時歸類為環境問題", () => {
    expect(src).toMatch(/LAUNCH_TIMEOUT_MS/);
    expect(src).toMatch(/Promise\.race\(\[\s*android\.device\.launchBrowser/);
  });
});

// issue #287：模擬器整台消失的現場都在 wm size／wm size reset 之後、下一條 launchBrowser 途中。
// 縮螢幕的測試收尾一律走 restoreScreenSize（等顯示設定換完、CPU 閒），不准只送 reset 就交棒。
describe("android spec：縮螢幕收尾", () => {
  const { screenSizeRestored } = androidEnv;
  test("顯示設定換完才算復原", () => {
    const physical = "Physical size: 1080x2400\n";
    expect(screenSizeRestored(physical, "    mDisplayFrozen=false mWindowsFreezingScreen=WINDOWS_FREEZING_SCREENS_NONE")).toBe(true);
    expect(screenSizeRestored(physical + "Override size: 1080x1400\n", "mDisplayFrozen=false")).toBe(false);
    expect(screenSizeRestored(physical, "mDisplayFrozen=true")).toBe(false);
    expect(screenSizeRestored("", "")).toBe(false);
  });
  // CI 實際讀到的（android-34 google_apis）：有些 run 的 dumpsys window 根本沒有 mDisplayFrozen 這一欄，
  // 只有 mLastDisplayFreezeDuration。舊判準只認 mDisplayFrozen=false ⇒ 這種 run 每次都空等滿 15s。
  test("dumpsys 沒有 mDisplayFrozen 欄位、只有上次凍結紀錄 ⇒ 沒在凍結，算復原", () => {
    const physical = "Physical size: 1080x2400\n";
    expect(screenSizeRestored(physical, "    mLastDisplayFreezeDuration=0 due to new-config")).toBe(true);
    expect(screenSizeRestored(physical + "Override size: 1080x1400\n", "mLastDisplayFreezeDuration=0 due to new-config")).toBe(false);
    expect(screenSizeRestored(physical, "mDisplayFrozen=true\nmLastDisplayFreezeDuration=0 due to new-config")).toBe(false);
  });
  const dir = path.join(ROOT, "tests/e2e/android");
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith(".spec.js"))) {
    test(f, () => {
      const code = fs.readFileSync(path.join(dir, f), "utf8");
      expect(code).not.toMatch(/shell\(\s*['"`]wm size reset/);
      if (/wm size \d/.test(code)) expect(code).toMatch(/restoreScreenSize\(device\)/);
    });
  }
});

// APK 的 WebView 是子類別，UIAutomator 用類別名稱找不到 ⇒ 位置從 View 樹讀（fixtures.js#webviewOrigin）。
describe("webViewBounds", () => {
  test("讀得到 SelectionWebView 的位置；沒有（前景是 Chrome）⇒ null", () => {
    const tree =
      "      android.widget.FrameLayout{1a2b3c V.E...... ........ 0,0-1080,1400}\n" +
      "        io.github.abccbaandy.pttchrome.SelectionWebView{d4e5f6 VFEDHVCL. ........ 0,136-1080,1337}\n";
    expect(androidEnv.webViewBounds(tree)).toEqual({ x: 0, y: 136, width: 1080, height: 1201 });
    expect(androidEnv.webViewBounds("  ContentView{1 V.E...... ........ 0,0-1080,1400}")).toBeNull();
  });
});

// UIAutomator 的 device.wait 等的是「UI 變化」：目標在 wait 開始前就已經出現、之後畫面
// 不再變時，畫面上明明有它也會等滿逾時（實測 Copy 工具列）。一律 expect.poll(device.info)。
describe("android spec：不准用 device.wait", () => {
  const dir = path.join(ROOT, "tests/e2e/android");
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith(".js"))) {
    test(f, () => {
      const code = fs
        .readFileSync(path.join(dir, f), "utf8")
        .split("\n")
        .filter((l) => !/^\s*\/\//.test(l))
        .join("\n");
      expect(code).not.toMatch(/\bdevice\s*\.\s*wait\s*\(/);
    });
  }
});

// CI job：exit code 必須直接決定紅綠。spike 用的 continue-on-error＋把 exit 寫檔分類那套
// 一旦被抄進來，job 永遠綠、斷言紅也被吞掉；沒開 KVM 則開機 13–20 分鐘、adb 常 offline。
describe("test.yml：test-e2e-android-shard job", () => {
  const yaml = fs.readFileSync(path.join(ROOT, ".github/workflows/test.yml"), "utf8");
  const m = /\n {2}test-e2e-android-shard:\n([\s\S]*?)(?=\n {2}[A-Za-z][\w-]*:\n)/.exec(yaml);
  const body = m ? m[1] : "";
  test("存在，step 直接跑 run-android-e2e --headless，不吞 exit code", () => {
    expect(body).toMatch(/run: node scripts\/run-android-e2e\.mjs --headless --shard=\$\{\{ matrix\.shard \}\}\/(\d+)\s*$/m);
    expect(body).not.toMatch(/continue-on-error/);
    expect(body).not.toMatch(/e2e\.exit|\|\| true/);
  });
  test("開模擬器前先開 KVM 權限", () => {
    const kvm = body.indexOf("udevadm trigger --name-match=kvm");
    const emu = body.indexOf("run: node scripts/run-android-e2e.mjs");
    expect(kvm).toBeGreaterThan(-1);
    expect(emu).toBeGreaterThan(kvm);
  });
  // 系統映像每輪現抓偶爾拿到壞 zip（模擬器沒開機就紅）⇒ 開模擬器前先從 cache 還原，
  // 且 cache 的路徑／key 要跟腳本開機用的映像（SYSTEM_IMAGE）一致，不然還原了也白還原。
  test("開模擬器前先從 cache 還原同一個系統映像", () => {
    const cache = body.indexOf("name: Cache Android system image");
    const emu = body.indexOf("run: node scripts/run-android-e2e.mjs");
    expect(cache).toBeGreaterThan(-1);
    expect(emu).toBeGreaterThan(cache);
    const [, api, target, arch] = /^system-images;android-(\d+);([^;]+);([^;]+)$/.exec(androidEnv.SYSTEM_IMAGE);
    expect(body).toContain(`path: /usr/local/lib/android/sdk/system-images/android-${api}/${target}/${arch}\n`);
    expect(body).toMatch(new RegExp(`key: android-sysimg-${api}-${target}-${arch}-`));
  });
  // cache 沒中（清掉、過期）時腳本自己不下載 ⇒ 少了這步就是每片「建不起 AVD」。
  test("cache 沒中才另外裝同一個映像，且驗過真的裝好", () => {
    const at = body.indexOf("name: Install Android system image (cache miss)");
    expect(at).toBeGreaterThan(body.indexOf("name: Cache Android system image"));
    expect(body.indexOf("run: node scripts/run-android-e2e.mjs")).toBeGreaterThan(at);
    const step = body.slice(at, body.indexOf("\n\n", at));
    expect(body).toMatch(/name: Cache Android system image\n\s*id: sysimg\n/);
    expect(step).toContain("if: steps.sysimg.outputs.cache-hit != 'true'");
    expect(step).toContain(`--install '${androidEnv.SYSTEM_IMAGE}'`);
    expect(step).toMatch(/test -f .*package\.xml/);
  });
  // key 沒跟著腳本變：改了開機參數，CI 還在用舊快照。加 restore-keys 也一樣。
  // 測試要接在 prepare 後面：模擬器本體只有它會準備。
  test("快照：還原與存的是同一個檔、key 是腳本的雜湊；還原 → prepare → 測試", () => {
    const at = (name) => {
      const i = body.indexOf(`- name: ${name}\n`);
      expect(i, name).toBeGreaterThan(-1);
      return i;
    };
    const step = (name) => body.slice(at(name), body.indexOf("\n\n", at(name)));
    const restore = step("Restore ready emulator");
    const save = step("Save ready emulator");
    expect(restore).toContain("uses: actions/cache/restore@");
    expect(restore).toMatch(/key: android-avd-\S+-\$\{\{ hashFiles\('scripts\/android-avd\.mjs'\) \}\}-v\d+$/m);
    expect(save).toContain("uses: actions/cache/save@");
    expect(save).toContain("key: ${{ steps.avd.outputs.cache-primary-key }}");
    expect(save).toContain("if: steps.prepare.outputs.built == 'true'");
    for (const s of [restore, save]) expect(s).toContain(`path: ~/${ARCHIVE_NAME}\n`);
    const unpack = step("Unpack ready emulator (background)");
    expect(unpack).toContain(`"$HOME/${ARCHIVE_NAME}"`);
    expect(unpack).toContain("if: steps.avd.outputs.cache-hit == 'true'");
    expect(at("Unpack ready emulator (background)")).toBeGreaterThan(at("Restore ready emulator"));
    expect(at("Prepare emulator")).toBeGreaterThan(at("Install Android system image (cache miss)"));
    expect(at("Prepare emulator")).toBeGreaterThan(at("Wait for dependencies"));
    expect(at("Save ready emulator")).toBeGreaterThan(at("Prepare emulator"));
    expect(at("Android e2e (emulator)")).toBeGreaterThan(at("Save ready emulator"));
  });
  // 漏一片＝那片的測試靜默不跑、CI 照樣全綠。
  test("分片：matrix 恰好是 1..N 各一格，--shard 的分母就是 N，失敗產物名帶片號", () => {
    const n = Number(/--shard=\$\{\{ matrix\.shard \}\}\/(\d+)/.exec(body)[1]);
    const shards = /shard: \[([\d, ]+)\]/.exec(body)[1].split(",").map((x) => Number(x.trim()));
    expect(shards).toEqual(Array.from({ length: n }, (_, i) => i + 1));
    expect(body).toMatch(/fail-fast: false/);
    expect(body).toMatch(/name: e2e-android-shard-\$\{\{ matrix\.shard \}\}-attempt-/);
  });
  // 少了這步，apk.android.spec.js 在 CI 會以「找不到 debug APK」整輪 exit 2。
  test("開模擬器前先建 debug APK，並把路徑交給 e2e", () => {
    const build = body.indexOf("assembleDebug");
    const emu = body.indexOf("run: node scripts/run-android-e2e.mjs");
    expect(build).toBeGreaterThan(-1);
    expect(emu).toBeGreaterThan(build);
    expect(body).toMatch(/ANDROID_E2E_APK: .*app-debug\.apk/);
  });
  // APK 在背景建（跟 cache 還原重疊）：開模擬器之前一定要等它建完，且 gradle 的 exit code 要原樣傳出，
  // 不然 gradle 紅了會變成 apk.android.spec.js 的「找不到 debug APK」，或模擬器開機時跟 gradle 搶 CPU。
  test("背景建的 APK 在開模擬器前等完，exit code 原樣傳出", () => {
    const bg = body.indexOf('echo $? > "$RUNNER_TEMP/apk/exit"');
    const wait = body.indexOf("name: Wait for debug APK");
    const cache = body.indexOf("name: Cache Android system image");
    const emu = body.indexOf("run: node scripts/run-android-e2e.mjs");
    expect(bg).toBeGreaterThan(-1);
    expect(cache).toBeGreaterThan(bg);
    expect(wait).toBeGreaterThan(cache);
    expect(emu).toBeGreaterThan(wait);
    expect(body).toContain('exit "$(cat "$RUNNER_TEMP/apk/exit")"');
  });
  // key 少算一個檔、或加了 restore-keys，就會裝到舊 APK：測的是舊 code，還是綠的。
  test("快取的 APK：key 是整個 android/ 的雜湊、沒有 restore-keys；沒命中才建", () => {
    const step = /- name: Cache debug APK\n([\s\S]*?)\n\n/.exec(body)[1];
    expect(step).toMatch(/path: android\/app\/build\/outputs\/apk\/debug\/app-debug\.apk/);
    expect(step).toMatch(/key: android-debug-apk-\$\{\{ hashFiles\('android\/\*\*'\) \}\}-v\d+$/m);
    expect(body).not.toMatch(/^\s*restore-keys:/m);
    for (const name of ["Build debug APK (background)", "Wait for debug APK"]) {
      const at = body.indexOf(`name: ${name}`);
      expect(body.slice(at, at + 200), name).toMatch(/if: steps\.apk\.outputs\.cache-hit != 'true'/);
    }
  });
  test("背景的 yarn install 在開模擬器前等完，exit code 原樣傳出", () => {
    const bg = body.indexOf('echo $? > "$RUNNER_TEMP/deps/exit"');
    const wait = body.indexOf('exit "$(cat "$RUNNER_TEMP/deps/exit")"');
    expect(bg).toBeGreaterThan(-1);
    expect(wait).toBeGreaterThan(bg);
    expect(body.indexOf("run: node scripts/run-android-e2e.mjs")).toBeGreaterThan(wait);
  });
});
