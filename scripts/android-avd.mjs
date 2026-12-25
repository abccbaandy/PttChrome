// Android 模擬器的生命週期：建 AVD、開機、關機，以及 CI 的「開完機、已經閒下來」快照。
// 給 scripts/run-android-e2e.mjs 用；CI 另外直接執行：
//
//   node scripts/android-avd.mjs prepare
//
// 為什麼要快照：CI 每片固定要付冷開機約 33 秒、等系統閒下來約 23 秒，跟測什麼無關。把閒下來那一刻存成
// 快照（連同模擬器本體、AVD、adb 金鑰一起打包進 cache），之後每一輪從那裡接著跑。
//   - 模擬器本體一定要跟快照放同一包：版本一變快照就載不起來，而 sdkmanager 每次都抓最新版。
//   - 快照沒中、載不起來、系統映像換版 ⇒ 一律退回從頭開機，測試照跑；不准因為快照讓 CI 變紅。
//   - test.yml／flaky-hunt.yml 的 cache key 是這個檔的雜湊 ⇒ 改了開機參數或建快照的步驟就自動重建。
// 設計與踩坑見 docs/android-e2e.md「CI」。
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const env = require("../tests/e2e/android/android_env.js");

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const BOOT_TIMEOUT_MS = 300000;
// 從快照起來正常只要幾秒；超過就當它壞了，改從頭開機。
const SNAPSHOT_BOOT_TIMEOUT_MS = 60000;
const BOOT_POLL_MS = 1000;
// 模擬器自己的輸出。CI 失敗時整個 ci-diagnostics/ 會上傳，尾段另外直接印在 log。
const EMULATOR_LOG = path.join(ROOT, "ci-diagnostics", "emulator.log");
const EMULATOR_LOG_TAIL = 60;

const SNAPSHOT = "ready";
// 存快照前的「閒」比 fixture 開跑前（50% 連兩次）嚴：這裡只在 cache 沒中時付一次，
// 沒做完的背景工作會跟著快照留下來，每一輪都再跑一遍。
const QUIET_IDLE_PCT = 85;
const QUIET_STREAK = 5;
const QUIET_SAMPLE_MS = 2000;
const QUIET_TIMEOUT_MS = 180000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const since = (t0) => `${((Date.now() - t0) / 1000).toFixed(1)}s`;

// ---- 純函式（unit 守護：tests/unit/android_e2e.test.js）----

// 模擬器的開機參數。CI（headless）那組換掉任何一個，之前量到的穩定度（docs/android-e2e.md）就不算數。
//   start: "cold"＝從頭開機；"wipe"＝清掉資料再從頭開機（快照載不起來時的退路，等於全新的 AVD）；
//          "snapshot"＝從快照開（載不起來就直接結束，由呼叫端退回 wipe；模擬器自己的退路是帶著
//          快照那份磁碟重開，跟平常的起點不一樣）。
// 快照只由 prepare 存一次，關機時一律不存，每輪的起點才一樣。
export function emulatorArgs({ headless, start = "cold" }) {
  if (!headless) return ["-avd", env.AVD_NAME, "-no-snapshot", "-no-audio", "-no-boot-anim", "-gpu", "swiftshader_indirect"];
  const from = {
    cold: ["-no-snapshot"],
    wipe: ["-no-snapshot", "-wipe-data"],
    snapshot: ["-snapshot", SNAPSHOT, "-force-snapshot-load", "-no-snapshot-save"],
  }[start];
  return ["-port", "5554", "-avd", env.AVD_NAME, "-no-window", ...from, "-gpu", "swiftshader_indirect",
    "-noaudio", "-no-boot-anim", "-camera-back", "none"];
}

// 快照是接在當時那份系統映像上的（磁碟是疊在它上面的差異檔）⇒ 映像換版就不能用。
export function snapshotUsable(meta, imageRevision) {
  return !!meta && !!imageRevision && meta.imageRevision === imageRevision;
}

// ---- adb／SDK ----

export function adb(args, opts = {}) {
  return spawnSync(env.sdkTool("adb"), args, { encoding: "utf8", ...opts });
}

export function adbSerials() {
  const r = adb(["devices"]);
  if (r.error || r.status !== 0) return null;
  return env.parseAdbDevices(r.stdout);
}

const systemImageDir = () => path.join(env.sdkRoot(), ...env.SYSTEM_IMAGE.split(";"));

export const systemImageInstalled = () => fs.existsSync(systemImageDir());

export function systemImageRevision() {
  try {
    return env.parseImageRevision(fs.readFileSync(path.join(systemImageDir(), "source.properties"), "utf8"));
  } catch (e) {
    return null;
  }
}

// ---- AVD ----

// headless（CI）：AVD 放哪裡要講明。avdmanager 的預設位置會跟著 XDG_CONFIG_HOME 走（GitHub runner 有設），
// 跟 emulator 找的不一定是同一處。
export function useFixedAvdHome() {
  if (!process.env.ANDROID_AVD_HOME) process.env.ANDROID_AVD_HOME = path.join(os.homedir(), ".android", "avd");
  fs.mkdirSync(process.env.ANDROID_AVD_HOME, { recursive: true });
}

const avdDir = () => path.join(process.env.ANDROID_AVD_HOME, `${env.AVD_NAME}.avd`);
const avdIni = () => path.join(process.env.ANDROID_AVD_HOME, `${env.AVD_NAME}.ini`);
const metaFile = () => path.join(avdDir(), "snapshot-meta.json");

export function avdExists(emulator) {
  const r = spawnSync(emulator, ["-list-avds"], { encoding: "utf8" });
  return r.status === 0 && r.stdout.split(/\r?\n/).includes(env.AVD_NAME);
}

export function createAvd({ headless }) {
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
  if (headless) fs.appendFileSync(path.join(avdDir(), "config.ini"), "hw.cpu.ncore=2\n");
  return true;
}

function removeAvd() {
  fs.rmSync(avdDir(), { recursive: true, force: true });
  fs.rmSync(avdIni(), { force: true });
}

// 可以用的快照的 meta；沒有 ⇒ null。
export function readySnapshot() {
  let meta = null;
  try {
    meta = JSON.parse(fs.readFileSync(metaFile(), "utf8"));
  } catch (e) {
    return null;
  }
  if (snapshotUsable(meta, systemImageRevision())) return meta;
  console.log(`快照不能用：建在系統映像 r${meta.imageRevision}，現在是 r${systemImageRevision()}`);
  return null;
}

// ---- 開機 ----

// 開機成功時也留兩行：版本與 crash 檔寫去哪（ci-emulator-postmortem.mjs 從那裡收）。
function printEmulatorFacts() {
  const lines = fs.readFileSync(EMULATOR_LOG, "utf8").split(/\r?\n/);
  for (const l of lines.filter((x) => /emulator version|Storing crashdata/.test(x))) console.log(l);
}

// 開不了機、或跑到一半整台消失時，原因只在模擬器自己的輸出裡。
export function printEmulatorLog() {
  let text = "";
  try {
    text = fs.readFileSync(EMULATOR_LOG, "utf8");
  } catch (e) {}
  console.error(`---- 模擬器輸出尾段（全文 ${path.relative(ROOT, EMULATOR_LOG)}）----`);
  console.error(text.trimEnd().split(/\r?\n/).slice(-EMULATOR_LOG_TAIL).join("\n") || "（空的）");
  console.error("---- 模擬器輸出結束 ----");
}

// → { serial, stop }；開不了機 ⇒ null（程序已經收掉）。before＝開之前就在線上的裝置。
async function bootEmulator(before, { headless, start }) {
  const t0 = Date.now();
  fs.mkdirSync(path.dirname(EMULATOR_LOG), { recursive: true });
  const log = fs.openSync(EMULATOR_LOG, "w");
  const child = spawn(env.sdkTool("emulator"), emulatorArgs({ headless, start }), { detached: true, stdio: ["ignore", log, log] });
  fs.closeSync(log);
  child.unref();
  let exited = null;
  let stopping = false;
  const onExit = (why) => {
    exited = why;
    if (!stopping) console.error(`${new Date().toISOString()} 模擬器程序結束（${why}）`);
  };
  child.on("error", (e) => onExit(e.message));
  child.on("exit", (code, signal) => onExit(signal || `exit ${code}`));

  let serial = null;
  // 好好關（磁碟寫完），30 秒不走才強制。
  const stop = async () => {
    stopping = true;
    if (serial) adb(["-s", serial, "emu", "kill"], { timeout: 10000 });
    if (!headless) return;
    const until = Date.now() + (serial ? 30000 : 0);
    while (!exited && Date.now() < until) await sleep(200);
    if (!exited) {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch (e) {}
      while (!exited && Date.now() < until + 10000) await sleep(200);
    }
    // 下一次開機用同一個 port：等 adb 也認為它走了，才不會把舊的當成新的。
    for (let i = 0; i < 50 && (adbSerials() || []).includes(serial); i++) await sleep(200);
  };

  const deadline = t0 + (start === "snapshot" ? SNAPSHOT_BOOT_TIMEOUT_MS : BOOT_TIMEOUT_MS);
  // 程序已經沒了就不必等滿。只在 CI 這樣判：Windows 的 emulator.exe 只是啟動器。
  while (Date.now() < deadline && !(headless && exited)) {
    if (!serial) {
      const now = adbSerials() || [];
      serial = now.find((s) => /^emulator-\d+$/.test(s) && !before.includes(s)) || null;
    }
    if (serial && isUp(serial)) {
      if (headless) printEmulatorFacts();
      console.log(`開機完成：${serial}（${{ snapshot: "從快照", wipe: "清空後從頭", cold: "從頭" }[start]}，${since(t0)}）`);
      return { serial, stop };
    }
    await sleep(BOOT_POLL_MS);
  }
  if (headless) printEmulatorLog();
  await stop();
  return null;
}

// boot_completed 在快照裡本來就是 1 ⇒ 另外問一次 system server，確定還原後真的會動。
function isUp(serial) {
  const ask = (cmd) => adb(["-s", serial, "shell", cmd], { timeout: 10000 });
  const boot = ask("getprop sys.boot_completed");
  if (boot.status !== 0 || boot.stdout.trim() !== "1") return false;
  const pm = ask("cmd package path android");
  return pm.status === 0 && /^package:/m.test(pm.stdout);
}

function shellAll(serial, cmds) {
  for (const cmd of cmds) {
    const r = adb(["-s", serial, "shell", cmd], { timeout: 60000 });
    if (r.status !== 0) throw new Error(`[環境] 開機後的 ${cmd} 失敗：${r.stderr || r.error || r.status}`);
  }
}

// CI 從頭開完機的設定：解鎖、關掉系統動畫。快照裡已經做過。
const SETUP_CMDS = [
  "input keyevent 82",
  "settings put global window_animation_scale 0.0",
  "settings put global transition_animation_scale 0.0",
  "settings put global animator_duration_scale 0.0",
];

// 測試用的那台 → { serial, stop }；開不了機 ⇒ null。
export async function startEmulator(before, { headless }) {
  if (!headless) return bootEmulator(before, { headless, start: "cold" });
  const meta = readySnapshot();
  if (meta) {
    const emu = await bootEmulator(before, { headless, start: "snapshot" });
    if (emu) {
      const drift = Number(adb(["-s", emu.serial, "shell", "date +%s"]).stdout) - Math.round(Date.now() / 1000);
      console.log(`模擬器起點：快照（建於 ${meta.cpu}，這台 ${os.cpus()[0].model}；手機時鐘差 ${drift}s）`);
      return emu;
    }
    console.log("::warning::Android 快照載不起來，這一片改從頭開機（原因看上面的模擬器輸出）");
  }
  const emu = await bootEmulator(before, { headless, start: meta ? "wipe" : "cold" });
  if (!emu) return null;
  shellAll(emu.serial, SETUP_CMDS);
  console.log("模擬器起點：從頭開機");
  return emu;
}

// ---- CI：prepare ----

// cache 裡的那一包；路徑要跟 workflow 的 path 一致（守護 tests/unit/android_e2e.test.js）。
export const ARCHIVE_NAME = "android-avd.tar.zst";
const archive = () => path.join(os.homedir(), ARCHIVE_NAME);

function installEmulator() {
  const r = spawnSync("sh", ["-c", 'yes | "$1" --install emulator > /dev/null', "sh", env.sdkTool("sdkmanager")], { stdio: "inherit" });
  // sdkmanager 下載到壞檔時只印 Warning，不保證 exit 非 0 ⇒ 看檔案在不在。
  if (!env.sdkTool("emulator")) throw new Error(`[環境] 模擬器裝不起來（sdkmanager exit ${r.status}）`);
}

async function waitQuiet(serial) {
  const stat = () => adb(["-s", serial, "shell", "cat /proc/stat"], { timeout: 10000 }).stdout;
  const t0 = Date.now();
  let prev = stat();
  let streak = 0;
  while (Date.now() - t0 < QUIET_TIMEOUT_MS) {
    await sleep(QUIET_SAMPLE_MS);
    const cur = stat();
    const idle = env.cpuIdlePercent(prev, cur);
    prev = cur;
    streak = idle != null && idle >= QUIET_IDLE_PCT ? streak + 1 : 0;
    if (streak >= QUIET_STREAK) {
      console.log(`系統閒下來了（CPU 閒置 ${idle}%，等了 ${since(t0)}）`);
      return true;
    }
  }
  return false;
}

async function buildSnapshot() {
  removeAvd();
  if (!createAvd({ headless: true })) throw new Error("建不起 AVD");
  const emu = await bootEmulator([], { headless: true, start: "cold" });
  if (!emu) throw new Error("開不了機");
  try {
    shellAll(emu.serial, [
      ...SETUP_CMDS,
      // 斷網：fixture 每輪本來就會斷；快照裡就斷好，還原後系統才不會連出去更新東西。
      "svc wifi disable; svc data disable",
      // 開機忙碌期桌面常 ANR，對話框會跟著存進快照（順序的理由見 fixtures.js）。
      "settings put global hide_error_dialogs 1; am broadcast -a android.intent.action.CLOSE_SYSTEM_DIALOGS",
      "am start -W -a android.intent.action.MAIN -c android.intent.category.HOME",
    ]);
    if (!(await waitQuiet(emu.serial))) throw new Error(`${QUIET_TIMEOUT_MS / 1000}s 內沒閒下來`);
    const t0 = Date.now();
    const r = adb(["-s", emu.serial, "emu", "avd", "snapshot", "save", SNAPSHOT], { timeout: 180000 });
    if (r.status !== 0 || !/^OK/m.test(r.stdout)) throw new Error(`存快照失敗：${r.stdout}${r.stderr || r.error || ""}`);
    console.log(`存好快照（${since(t0)}）`);
  } finally {
    await emu.stop();
  }
  for (const f of fs.readdirSync(avdDir())) {
    if (f.endsWith(".lock")) fs.rmSync(path.join(avdDir(), f), { recursive: true, force: true });
  }
  fs.writeFileSync(
    metaFile(),
    JSON.stringify({ imageRevision: systemImageRevision(), cpu: os.cpus()[0].model, builtAt: new Date().toISOString() })
  );
}

// 自己打包而不是把目錄直接交給 actions/cache：磁碟檔是幾 GB 的稀疏檔，它不帶 --sparse，還原時會真的寫滿。
function pack() {
  const t0 = Date.now();
  const home = os.homedir();
  const rel = [
    path.join(env.sdkRoot(), "emulator"),
    avdIni(),
    avdDir(),
    // 快照裡的手機只認當時那把 adb 金鑰（每台 runner 自己產的，只開得了這種測試用模擬器）。
    path.join(home, ".android", "adbkey"),
    path.join(home, ".android", "adbkey.pub"),
  ]
    // .pub 有時候沒寫出來（量到過）；adb 會自己從私鑰算，少了它不影響。
    .filter((p) => fs.existsSync(p))
    .map((p) => path.relative("/", p));
  spawnSync("du", ["-ah", "--threshold=20M", "--max-depth=3", ...rel], { cwd: "/", stdio: "inherit" });
  const r = spawnSync("tar", ["--sparse", "-C", "/", "-I", "zstd -T0 -3", "-cf", archive(), ...rel], { stdio: "inherit" });
  if (r.status !== 0) {
    fs.rmSync(archive(), { force: true });
    throw new Error(`打包失敗（tar exit ${r.status}）`);
  }
  console.log(`打包完成：${Math.round(fs.statSync(archive()).size / 1e6)} MB（${since(t0)}）`);
}

// 背景解壓（workflow 的「Unpack …」）的結果。沒有那個 step（cache 沒中）⇒ false。
async function waitUnpacked() {
  const dir = path.join(process.env.RUNNER_TEMP || os.tmpdir(), "avd");
  if (!fs.existsSync(dir)) return false;
  const t0 = Date.now();
  while (!fs.existsSync(path.join(dir, "exit")) && Date.now() - t0 < 120000) await sleep(200);
  const read = (f) => (fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), "utf8").trim() : "");
  console.log(`解開快照：exit ${read("exit") || "?"}（到這裡還等了 ${since(t0)}）${read("log")}`);
  return read("exit") === "0";
}

// 結束後保證：模擬器本體裝好了。快照能用就用；不能就現建一份。建不成只印警告，測試會自己從頭開機。
async function prepare() {
  useFixedAvdHome();
  if ((await waitUnpacked()) && env.sdkTool("emulator") && readySnapshot()) {
    console.log("快照就緒，不用重建");
    return;
  }
  installEmulator();
  try {
    await buildSnapshot();
    pack();
    if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, "built=true\n");
  } catch (e) {
    console.log(`::warning::Android 快照沒建成，這一輪從頭開機：${e.message}`);
    removeAvd();
  }
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  if (process.argv[2] !== "prepare") {
    console.error("用法：node scripts/android-avd.mjs prepare");
    process.exitCode = 2;
  } else {
    prepare().catch((e) => {
      console.error(e.message);
      process.exitCode = 2;
    });
  }
}
