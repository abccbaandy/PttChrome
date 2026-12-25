// Android 模擬器 e2e 的執行器（`yarn test:e2e:android`）。設計見 docs/android-e2e.md。
//
//   1. （--if-changed[=<base>]）沒改到相關檔案 ⇒ 印「略過」exit 0（名單：android-e2e-needed.mjs）
//   2. 建 debug APK（`android/gradlew assembleDebug`，增量建置，沒改動只要幾秒）：apk spec
//      裝的是 android_env.apkPath 那份檔案，不重建就會拿舊 APK 測新 code。env ANDROID_E2E_APK
//      已指定（CI 自己 build 過）或 --no-build ⇒ 跳過。
//   3. 找模擬器：已經有一台在跑就用它；沒有就用 AVD `pttchrome_e2e`（原生 Pixel 6）開一台，
//      沒有 AVD 就建。等開機的同時先裝 driver、（分片時）列出要跑哪些測試
//   4. playwright test --project=android，依 JSON 報告分類結論
//   5. 自己開的模擬器自己關（--keep-emulator 留著，下一輪省開機時間）
//
// exit code（刻意分三種，比照 scripts/run-adverse-e2e.mjs）：
//   0 全綠／略過｜1 有真失敗｜2 環境沒準備好、未取得有效結論（不可以當綠）
// --no-boot：只用已經在跑的模擬器。
// --headless：CI（test.yml／flaky-hunt.yml）用。沒有視窗、固定 port，其餘差別見 emulatorArgs 與 bootEmulator。
// --shard=N/M：只跑第 N 片，照時間分（scripts/android-shards.mjs），不是 Playwright 自己的切法。
// --no-build：不建 APK，直接用現有的那份（只在確定 android/ 沒改動、要省幾秒時用）。
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { androidE2eNeeded } from "./android-e2e-needed.mjs";
import { assignShards, listedTests } from "./android-shards.mjs";

const require = createRequire(import.meta.url);
const env = require("../tests/e2e/android/android_env.js");

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PLAYWRIGHT_CLI = path.join(ROOT, "node_modules", "playwright", "cli.js");
const BOOT_TIMEOUT_MS = 300000;
const BOOT_POLL_MS = 1000;
// 模擬器自己的輸出。CI 失敗時整個 ci-diagnostics/ 會上傳，尾段另外直接印在 log。
const EMULATOR_LOG = path.join(ROOT, "ci-diagnostics", "emulator.log");
const EMULATOR_LOG_TAIL = 60;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- 純函式（unit 守護：tests/unit/android_e2e.test.js）----

export function parseArgs(argv) {
  const opts = { ifChanged: null, keepEmulator: false, boot: true, headless: false, build: true, shard: null, passthrough: [] };
  for (const arg of argv) {
    const m = /^--if-changed(?:=(.+))?$/.exec(arg);
    const shard = /^--shard=(\d+)\/(\d+)$/.exec(arg);
    if (m) opts.ifChanged = m[1] || "origin/dev";
    else if (arg === "--keep-emulator") opts.keepEmulator = true;
    else if (arg === "--no-boot") opts.boot = false;
    else if (arg === "--headless") opts.headless = true;
    else if (arg === "--no-build") opts.build = false;
    else if (shard) opts.shard = { index: Number(shard[1]), total: Number(shard[2]) };
    else opts.passthrough.push(arg);
  }
  return opts;
}

// 模擬器的開機參數。CI（headless）那組換掉任何一個，之前量到的穩定度（docs/android-e2e.md）就不算數。
export function emulatorArgs({ headless }) {
  return headless
    ? ["-port", "5554", "-avd", env.AVD_NAME, "-no-window", "-no-snapshot", "-gpu", "swiftshader_indirect",
       "-noaudio", "-no-boot-anim", "-camera-back", "none"]
    : ["-avd", env.AVD_NAME, "-no-snapshot", "-no-audio", "-no-boot-anim", "-gpu", "swiftshader_indirect"];
}

// 這輪要不要建 APK、怎麼建。null ＝ 不建。
// Windows 的 .bat 只能經 shell 執行：給**絕對路徑**（cmd.exe 不保證在 cwd 找執行檔，實測
// 'gradlew.bat' 不是內部或外部命令）、整條組成一個字串（args 陣列＋shell 會觸發 DEP0190）。
export function apkBuildPlan(opts, processEnv = process.env, platform = process.platform) {
  if (!opts.build || processEnv.ANDROID_E2E_APK) return null;
  const cwd = path.join(ROOT, "android");
  if (platform === "win32") {
    return { cmd: `"${path.join(cwd, "gradlew.bat")}" assembleDebug`, args: [], cwd, shell: true };
  }
  return { cmd: path.join(cwd, "gradlew"), args: ["assembleDebug"], cwd, shell: false };
}

// playwright JSON 報告 → 'pass' | 'fail' | 'env'。
// 失敗的測試**全部**都是環境錯誤（ENV_ERROR_TAG）才算 env；混到任何一條真斷言紅就是 fail，
// 不能讓環境問題把真失敗蓋掉。沒有報告（playwright 本身起不來）＝ env。
export function classifyReport(report) {
  if (!report || !Array.isArray(report.suites)) return "env";
  const failed = [];
  const walk = (suite) => {
    for (const s of suite.suites || []) walk(s);
    for (const spec of suite.specs || []) {
      for (const t of spec.tests || []) {
        for (const r of t.results || []) {
          if (r.status === "failed" || r.status === "timedOut") failed.push(r);
        }
      }
    }
  };
  report.suites.forEach(walk);
  const errors = report.errors || [];
  if (!failed.length && !errors.length) return report.stats && report.stats.expected > 0 ? "pass" : "env";
  // 模擬器程序中途整台消失：Playwright 的 androidDevice.* 拋 `Device is closed`（不帶標記，
  // 之後每條才是 fixture 的「找不到唯一的模擬器」），一樣是環境。
  const isEnv = (e) => {
    const msg = String((e && e.message) || "");
    return msg.includes(env.ENV_ERROR_TAG) || /androidDevice\.\w+: Device is closed/.test(msg);
  };
  const allEnv =
    failed.every((r) => (r.errors || [r.error]).some(isEnv)) && errors.every(isEnv);
  return allEnv ? "env" : "fail";
}

// ---- 環境 ----

function adb(args, opts = {}) {
  return spawnSync(env.sdkTool("adb"), args, { encoding: "utf8", ...opts });
}

function adbSerials() {
  const r = adb(["devices"]);
  if (r.error || r.status !== 0) return null;
  return env.parseAdbDevices(r.stdout);
}

function avdExists(emulator) {
  const r = spawnSync(emulator, ["-list-avds"], { encoding: "utf8" });
  return r.status === 0 && r.stdout.split(/\r?\n/).includes(env.AVD_NAME);
}

function systemImageInstalled() {
  const dir = path.join(env.sdkRoot(), ...env.SYSTEM_IMAGE.split(";"));
  return fs.existsSync(dir);
}

// 一行版本資訊：Chrome／映像不同版時行為可能不同（GPU 當機、選取把手），CI 出事先對這行。
// host 端映像 revision 只代表 SDK 裝的那份；已在跑的模擬器以 fingerprint 為準。查不到印「?」，不擋測試。
function logDeviceInfo(serial) {
  const sh = (...args) => {
    const r = adb(["-s", serial, "shell", ...args]);
    return r.status === 0 ? r.stdout.trim() : "";
  };
  let revision = null;
  try {
    revision = env.parseImageRevision(
      fs.readFileSync(path.join(env.sdkRoot(), ...env.SYSTEM_IMAGE.split(";"), "source.properties"), "utf8")
    );
  } catch (e) {}
  const chrome = env.parseVersionName(sh("dumpsys", "package", "com.android.chrome"));
  console.log(
    `裝置：${serial}｜${sh("getprop", "ro.build.fingerprint") || "?"}｜` +
      `映像 ${env.SYSTEM_IMAGE} r${revision || "?"}｜Chrome ${chrome || "?"}`
  );
}

// headless（CI）：AVD 放哪裡要講明。avdmanager 的預設位置會跟著 XDG_CONFIG_HOME 走（GitHub runner 有設），
// 跟 emulator 找的不一定是同一處。
function useFixedAvdHome() {
  if (!process.env.ANDROID_AVD_HOME) process.env.ANDROID_AVD_HOME = path.join(os.homedir(), ".android", "avd");
  fs.mkdirSync(process.env.ANDROID_AVD_HOME, { recursive: true });
}

function createAvd({ headless }) {
  const avdmanager = env.sdkTool("avdmanager");
  if (!avdmanager) return false;
  // .bat 會把 `;` 當參數分隔 ⇒ Windows 上整串要加引號，並走 shell（其他平台不能加，會變字面引號）
  const win = process.platform === "win32";
  const image = win ? `"${env.SYSTEM_IMAGE}"` : env.SYSTEM_IMAGE;
  const r = spawnSync(
    win ? `"${avdmanager}"` : avdmanager,
    ["create", "avd", "-n", env.AVD_NAME, "-k", image, "-d", env.AVD_DEVICE],
    { encoding: "utf8", input: "no\n", shell: win }
  );
  if (r.status !== 0) {
    console.error(`avdmanager create avd 失敗（exit ${r.status}）：\n${r.stdout || ""}${r.stderr || ""}`);
    return false;
  }
  if (headless) {
    fs.appendFileSync(path.join(process.env.ANDROID_AVD_HOME, `${env.AVD_NAME}.avd`, "config.ini"), "hw.cpu.ncore=2\n");
  }
  return true;
}

// 開機成功時也留兩行：版本（CI 每次裝最新的）與 crash 檔寫去哪（ci-emulator-postmortem.mjs 從那裡收）。
function printEmulatorFacts() {
  const lines = fs.readFileSync(EMULATOR_LOG, "utf8").split(/\r?\n/);
  for (const l of lines.filter((x) => /emulator version|Storing crashdata/.test(x))) console.log(l);
}

// 開不了機、或跑到一半整台消失時，原因只在模擬器自己的輸出裡。
function printEmulatorLog() {
  let text = "";
  try {
    text = fs.readFileSync(EMULATOR_LOG, "utf8");
  } catch (e) {}
  console.error(`---- 模擬器輸出尾段（全文 ${path.relative(ROOT, EMULATOR_LOG)}）----`);
  console.error(text.trimEnd().split(/\r?\n/).slice(-EMULATOR_LOG_TAIL).join("\n") || "（空的）");
  console.error("---- 模擬器輸出結束 ----");
}

// → 模擬器的 serial；開不了機 ⇒ null。
async function bootEmulator(before, opts) {
  const emulator = env.sdkTool("emulator");
  fs.mkdirSync(path.dirname(EMULATOR_LOG), { recursive: true });
  const log = fs.openSync(EMULATOR_LOG, "w");
  const child = spawn(emulator, emulatorArgs(opts), { detached: true, stdio: ["ignore", log, log] });
  fs.closeSync(log);
  child.unref();
  let exited = null;
  const onExit = (why) => {
    exited = why;
    console.error(`${new Date().toISOString()} 模擬器程序結束（${why}）`);
  };
  child.on("error", (e) => onExit(e.message));
  child.on("exit", (code, signal) => onExit(signal || `exit ${code}`));
  const deadline = Date.now() + BOOT_TIMEOUT_MS;
  let serial = null;
  // 程序已經沒了就不必等滿。只在 CI 這樣判：Windows 的 emulator.exe 只是啟動器。
  while (Date.now() < deadline && !(opts.headless && exited)) {
    if (!serial) {
      const now = adbSerials() || [];
      serial = now.find((s) => /^emulator-\d+$/.test(s) && !before.includes(s)) || null;
    }
    if (serial) {
      const r = adb(["-s", serial, "shell", "getprop", "sys.boot_completed"], { timeout: 10000 });
      if (r.status === 0 && r.stdout.trim() === "1") return serial;
    }
    await sleep(BOOT_POLL_MS);
  }
  if (serial) adb(["-s", serial, "emu", "kill"]);
  return null;
}

// CI 開完機的設定：解鎖、關掉系統動畫。
function setupBootedDevice(serial) {
  for (const cmd of [
    "input keyevent 82",
    "settings put global window_animation_scale 0.0",
    "settings put global transition_animation_scale 0.0",
    "settings put global animator_duration_scale 0.0",
  ]) {
    const r = adb(["-s", serial, "shell", cmd], { timeout: 30000 });
    if (r.status !== 0) throw new Error(`[環境] 開機後的 ${cmd} 失敗：${r.stderr || r.error || r.status}`);
  }
}

// playwright 的子命令，不擋住開機輪詢。→ exit code。
function runCli(args, extraEnv = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [PLAYWRIGHT_CLI, ...args], {
      cwd: ROOT,
      stdio: ["ignore", "inherit", "inherit"],
      env: { ...process.env, ...extraEnv },
    });
    child.on("error", reject);
    child.on("close", resolve);
  });
}

async function installDriver() {
  const code = await runCli(["install", "android"]);
  if (code !== 0) throw new Error(`[環境] playwright install android 失敗（exit ${code}）`);
}

// 這一片要跑哪些：先問 playwright 會跑哪些（同樣的 --grep 等參數），再照時間分。
async function shardTargets({ index, total }, passthrough) {
  const listFile = path.join(os.tmpdir(), `android-e2e-list-${process.pid}.json`);
  const code = await runCli(["test", "--project=android", "--list", "--reporter=json", ...passthrough], {
    PLAYWRIGHT_JSON_OUTPUT_NAME: listFile,
  });
  if (code !== 0) throw new Error(`[環境] playwright --list 失敗（exit ${code}）`);
  const tests = listedTests(JSON.parse(fs.readFileSync(listFile, "utf8")));
  fs.unlinkSync(listFile);
  const shard = assignShards(tests, total)[index - 1];
  if (!shard || !shard.targets.length) throw new Error(`[環境] 第 ${index}/${total} 片沒有分到測試`);
  console.log(`第 ${index}/${total} 片（估 ${shard.seconds}s）：${shard.targets.join(" ")}`);
  return shard.targets;
}

function runPlaywright(serial, passthrough) {
  const reportFile = path.join(os.tmpdir(), `android-e2e-${process.pid}.json`);
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [PLAYWRIGHT_CLI, "test", "--project=android", "--reporter=list,json", ...passthrough],
      {
        cwd: ROOT,
        stdio: "inherit",
        env: { ...process.env, ANDROID_SERIAL: serial, PLAYWRIGHT_JSON_OUTPUT_NAME: reportFile },
      }
    );
    child.on("close", (code) => {
      let report = null;
      try {
        report = JSON.parse(fs.readFileSync(reportFile, "utf8"));
        fs.unlinkSync(reportFile);
      } catch (e) {}
      resolve({ code, report });
    });
  });
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));

  if (opts.ifChanged) {
    const r = androidE2eNeeded(opts.ifChanged);
    if (!r.needed) {
      console.log(`略過：相對 ${opts.ifChanged} 沒有改到 Android e2e 相關檔案（scripts/android-e2e-needed.mjs）`);
      return 0;
    }
    console.log(r.reason ? `無法判斷改動（${r.reason}）⇒ 照跑` : `命中：${r.matched.join(", ")}`);
  }

  // 先建 APK 再開機：編不過就不必白開一台模擬器。
  const build = apkBuildPlan(opts);
  if (build) {
    console.log("建置 debug APK（gradlew assembleDebug）…");
    const r = spawnSync(build.cmd, build.args, { cwd: build.cwd, shell: build.shell, stdio: "inherit" });
    if (r.status !== 0) {
      console.error(
        `[環境] assembleDebug 失敗（exit ${r.status}${r.error ? `，${r.error.message}` : ""}）：` +
          "android/ 編不過或 JDK／SDK 沒設好，見 docs/android-app.md。未取得測試結論。"
      );
      return 2;
    }
  }

  const before = adbSerials();
  if (!before) {
    console.error(`[環境] 找不到 adb（${env.sdkTool("adb")}）。安裝 Android SDK platform-tools，見 docs/android-e2e.md`);
    return 2;
  }

  // 不需要模擬器的準備工作：跟開機同時跑。錯誤留到下面 await 時才丟（先掛 catch，免得變成未處理的 rejection）。
  const startPrep = () => {
    const p = Promise.all([opts.shard ? shardTargets(opts.shard, opts.passthrough) : [], installDriver()]);
    p.catch(() => {});
    return p;
  };
  let prep = null;

  let serial = env.pickEmulatorSerial(before, process.env);
  let booted = false;
  if (!serial) {
    const emus = before.filter((s) => /^emulator-\d+$/.test(s));
    if (process.env.ANDROID_SERIAL || emus.length > 1) {
      console.error(`[環境] 無法決定用哪台模擬器（adb：${before.join(", ")}；ANDROID_SERIAL=${process.env.ANDROID_SERIAL || "未設"}）`);
      return 2;
    }
    if (!opts.boot) {
      console.error("[環境] 沒有在跑的模擬器（--no-boot）");
      return 2;
    }
    const emulator = env.sdkTool("emulator");
    if (!emulator) {
      console.error("[環境] 找不到 emulator。`sdkmanager emulator` 後重試，見 docs/android-e2e.md");
      return 2;
    }
    prep = startPrep();
    if (opts.headless) useFixedAvdHome();
    if (!avdExists(emulator)) {
      if (!systemImageInstalled() || !createAvd(opts)) {
        console.error(`[環境] 沒有 AVD ${env.AVD_NAME}，也建不起來。先 \`sdkmanager "${env.SYSTEM_IMAGE}"\`，見 docs/android-e2e.md`);
        return 2;
      }
      console.log(`已建立 AVD ${env.AVD_NAME}`);
    }
    console.log(`開機中（${env.AVD_NAME}）…`);
    const t0 = Date.now();
    serial = await bootEmulator(before, opts);
    if (!serial) {
      printEmulatorLog();
      console.error(`[環境] 模擬器 ${Math.round((Date.now() - t0) / 1000)}s 沒開完機（Windows 要開 WHPX，見 docs/android-e2e.md）`);
      return 2;
    }
    booted = true;
    printEmulatorFacts();
    console.log(`開機完成：${serial}（${Math.round((Date.now() - t0) / 1000)}s）`);
  }

  try {
    if (booted && opts.headless) setupBootedDevice(serial);
    logDeviceInfo(serial);
    const [targets] = await (prep || startPrep());
    const { code, report } = await runPlaywright(serial, [...opts.passthrough, ...targets]);
    const verdict = code === 0 ? "pass" : classifyReport(report);
    if (booted && verdict !== "pass") printEmulatorLog();
    if (verdict === "pass") {
      console.log("結論：全綠。");
      return 0;
    }
    if (verdict === "env") {
      console.error(`結論：環境問題（失敗全帶 ${env.ENV_ERROR_TAG}），未取得有效結論。`);
      return 2;
    }
    console.error("結論：有真失敗。");
    return 1;
  } finally {
    if (booted && !opts.keepEmulator) adb(["-s", serial, "emu", "kill"]);
  }
}

// 只有「直接執行」才跑 main——unit test import 純函式時不可碰 adb 或 exit。
// 收尾用 process.exitCode 而非 process.exit()（見 scripts/ci-status.mjs 的 libuv 註解）。
const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (e) => {
      console.error(e.message);
      process.exitCode = 2;
    }
  );
}
