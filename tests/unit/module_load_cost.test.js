// 「模組載入成本不得算進單一 case 的 timeout」的靜態守護。
//
// 病例（2026-08-29 實錄）：tests/unit/bell.test.js 有一條 case 在 test body 裡
// `await import("../../src/js/pttchrome")`。那一句會拖進整條主程式依賴鏈，冷載入在
// 機器忙的時候超過 vitest 預設的 5000ms testTimeout ⇒ 整批 `yarn test:unit` 偶發紅
// （`Error: Test timed out in 5000ms`），單獨重跑該檔又全綠。這種紅最難處理的地方是
// 它指向一支跟載入完全無關的測試名稱，看起來像產品壞掉。
//
// 規則：**test/it 的 body 裡不准動態 import `src/` 的模組**。放檔案層級即可——那段
// 載入發生在 vitest 收集階段，不佔任何一條 case 的預算。
//
// 唯一豁免：檔案裡有 `vi.resetModules()`（模組有 page-lifetime 快取，每條 case 必須
// 拿到全新實例）。那種情況是刻意重載，不是順手寫的。只適用 node 的 unit project：
// unit-browser 裡 resetModules 無效（原生 ESM 不重跑模組），改由模組 export 測試用
// reset 函式（例：auto_login.js#_resetSessionCredentialForTest）。
import fs from "fs";
import path from "path";

const UNIT_DIR = path.join(__dirname);

// 只掃程式碼：本檔與其他檔的註解本來就在談 `await import(`。
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"))
    .join("\n");
}

const files = fs
  .readdirSync(UNIT_DIR, { recursive: true })
  .filter((f) => /\.test\.jsx?$/.test(f))
  // 本檔的守護自證裡就寫著這些樣本。
  .filter((f) => f !== path.basename(__filename))
  .sort();

// 縮排 > 0 ＝ 在某個 callback 裡；頂層 `await import(...)` 不受限（它跟一般 import
// 一樣在收集階段就跑完了）。引號與樣板字串都算，有沒有 await 都算（`.then` 一樣在
// case 裡載入），`vi.importActual` 同理。
const IN_BODY_IMPORT = /^\s+.*\b(import|vi\.importActual)\(\s*['"`]\.\.\/\.\.\/src\//;

test("test body 裡不得動態 import src/ 模組（載入成本會吃掉 case 的 timeout）", () => {
  const offenders = [];
  for (const file of files) {
    const src = stripComments(fs.readFileSync(path.join(UNIT_DIR, file), "utf8"));
    if (/vi\.resetModules\(\)/.test(src)) continue; // 刻意重載，見上方豁免說明
    for (const line of src.split("\n")) {
      if (IN_BODY_IMPORT.test(line)) {
        offenders.push(`${file}: ${line.trim()}`);
      }
    }
  }
  expect(offenders, `把這些 import 提到檔案層級：\n${offenders.join("\n")}`).toEqual([]);
});

// ── 同一類病的第二種形狀：React.lazy ──────────────────────────────────────────
// 病例：command_palette_ui.test.jsx 打開指令面板後 `waitFor(() => 輸入框出現)`；面板是
// ContextMenu 裡的 `lazy(() => import("./CommandPalette"))`，第一條 case 要在 waitFor
// 預設的 1000ms 內付冷載入 ⇒ 整批跑偶發紅。test body 裡沒有任何 import，上面那條規則
// 抓不到。
//
// 規則：測試檔 import 了一個含 `lazy(() => import(...))` 的 src 模組，就必須在檔案層級
// 也 import 每一個 lazy 目標（直接寫，或經 tests/unit/helpers/ 的預載 helper）。
// 只 import 具名純函式（`import { a } from ...`，例：recent_articles 拿 readLaterTargetOf）
// 不算：沒拿到元件就 render 不出 lazy 子元件。
const SRC_DIR = path.join(__dirname, "../../src");
const LAZY_IMPORT = /\blazy\(\s*\(\)\s*=>\s*import\(\s*['"`]([^'"`]+)['"`]\s*\)/g;
// m[1]＝import 子句（side-effect import 時 undefined）、m[2]＝模組字串。
const STATIC_IMPORT = /^\s*import\s+(?:([^'"`;]*?)\s+from\s+)?['"]([^'"]+)['"]/gm;
const NAMED_ONLY = /^\{[^}]*\}$/;
const EXTS = [".js", ".jsx", ".mjs"];

// 規範化成「不帶副檔名的絕對路徑」；目錄 ⇒ 它的 index。
function resolveModule(fromFile, spec) {
  if (!spec.startsWith(".")) return null;
  const base = path.resolve(path.dirname(fromFile), spec.replace(/\?.*$/, ""));
  if (fs.existsSync(base) && fs.statSync(base).isDirectory()) return path.join(base, "index");
  const ext = path.extname(base);
  return EXTS.includes(ext) ? base.slice(0, -ext.length) : base;
}

function existingFile(noExt) {
  for (const ext of EXTS) if (fs.existsSync(noExt + ext)) return noExt + ext;
  return null;
}

// 測試檔（含它 import 的 tests/unit/helpers/*，遞迴）在檔案層級載入的模組：
// loaded＝全部；used＝不是「只拿具名匯出」的那些（可能 render 出 lazy 子元件）。
function fileLevelImports(file, acc = { loaded: new Set(), used: new Set() }) {
  if (acc.loaded.has(file)) return acc;
  acc.loaded.add(file);
  const src = stripComments(fs.readFileSync(file, "utf8"));
  for (const m of src.matchAll(STATIC_IMPORT)) {
    const mod = resolveModule(file, m[2]);
    if (!mod) continue;
    acc.loaded.add(mod);
    if (!(m[1] && NAMED_ONLY.test(m[1].trim()))) acc.used.add(mod);
    const real = existingFile(mod);
    if (real && real.startsWith(path.join(UNIT_DIR, "helpers") + path.sep)) {
      fileLevelImports(real, acc);
    }
  }
  return acc;
}

function lazyOwners() {
  const owners = new Map(); // 模組（無副檔名）→ lazy 目標（無副檔名）[]
  for (const f of fs.readdirSync(SRC_DIR, { recursive: true })) {
    if (!/\.(jsx?|mjs)$/.test(f)) continue;
    const full = path.join(SRC_DIR, f);
    const src = stripComments(fs.readFileSync(full, "utf8"));
    const targets = [...src.matchAll(LAZY_IMPORT)].map((m) => resolveModule(full, m[1]));
    if (targets.length) owners.set(full.slice(0, -path.extname(full).length), targets);
  }
  return owners;
}

test("import 含 React.lazy 的模組 ⇒ 檔案層級預載每個 lazy 目標（冷載入不得吃 waitFor 的 1s）", () => {
  const owners = lazyOwners();
  expect(owners.size, "掃不到任何 lazy()：正則或目錄失效").toBeGreaterThan(0);
  const offenders = [];
  for (const file of files) {
    const full = path.join(UNIT_DIR, file);
    const { loaded, used } = fileLevelImports(full);
    for (const [owner, targets] of owners) {
      if (!used.has(owner)) continue;
      for (const t of targets) {
        if (!loaded.has(t)) {
          offenders.push(`${file}: 缺 ${path.relative(SRC_DIR, t)}（${path.relative(SRC_DIR, owner)} 的 lazy 目標）`);
        }
      }
    }
  }
  expect(
    offenders,
    `在檔案層級 import 這些模組（ContextMenu 用 ./helpers/preload_context_menu_lazy.js）：\n${offenders.join("\n")}`,
  ).toEqual([]);
});

test("lazy 規則的解析抓得到各種寫法（守護自證）", () => {
  const lazies = [
    'const A = lazy(() => import("./A"));',
    "const B = lazy(() => import('./B'));",
    "const C = lazy(\n  () => import(`./C`)\n);",
  ].map((s) => [...s.matchAll(LAZY_IMPORT)].map((m) => m[1]));
  expect(lazies).toEqual([["./A"], ["./B"], ["./C"]]);
  const imports = [
    'import "./x";',
    'import X from "./x";',
    'import { a, b } from "./x";',
    'import {\n  a,\n  b,\n} from "./x";',
  ].map((s) => [...s.matchAll(STATIC_IMPORT)].map((m) => [m[2], !!(m[1] && NAMED_ONLY.test(m[1].trim()))]));
  expect(imports).toEqual([[["./x", false]], [["./x", false]], [["./x", true]], [["./x", true]]]);
  expect(NAMED_ONLY.test("X, { a }")).toBe(false); // 有 default 就算拿到元件
  // ContextMenu 目錄 import ⇒ 規範化成 index
  expect(resolveModule(path.join(UNIT_DIR, "a.test.jsx"), "../../src/components/ContextMenu")).toBe(
    path.join(SRC_DIR, "components/ContextMenu/index"),
  );
});

test("規則抓得到各種寫法（守護自證）", () => {
  for (const line of [
    "    await import('../../src/js/a.js');",
    "    await import(`../../src/js/a.js`);",
    "    import('../../src/js/a.js').then((m) => m);",
    "    await vi.importActual('../../src/js/a.js');",
  ]) {
    expect(IN_BODY_IMPORT.test(line), line).toBe(true);
  }
  expect(IN_BODY_IMPORT.test("const m = await import('../../src/js/a.js');")).toBe(false);
});
