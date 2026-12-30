// 裝置端 AI（Chrome Prompt API，`window.LanguageModel`）的**共用瀏覽器層**。
// 三個功能建在它上面：
//   - caption_ai.js  好讀圖文並排的說明段配對（單向擴張）
//   - url_ai.js      裸網域自動連結的複核（單向收縮）
//   - comment_digest.js  文章工具的「整理留言」（按了才跑）
// 各功能自己的純函式（prompt 組裝／schema／解析／fallback 語意）留在各自的
// *_logic.js，這裡只管 session 生命週期、逾時與 clone 推論的樣板。
//
// 平台事實（developer.chrome.com/docs/ai/prompt-api，2026-08 查證）：
//   - 官方支援語言只有 en/ja/es/de/fr，**中文不在清單內**；`expectedInputs` 傳
//     不支援的語言可能丟 NotSupportedError → 這裡一律**不傳語言**，指令用英文、
//     內容維持原文中文。
//   - 模型 per-origin 首次使用才下載（數 GB）→ availability() 非 'available' 時
//     **絕不自動觸發**，下載只在設定頁按鈕（有 user activation）發生。
//   - 只有 Chrome 有。其他瀏覽器 promptApiAvailability() 回 'unsupported'，
//     呼叫端不顯示 UI，行為與沒有這個功能時完全相同。
//
// WHY 依 key 分別快取 session：system prompt 決定模型的任務框架，兩個功能的框架
// 完全不同，共用一個 base session 會互相帶偏。

const DEFAULT_TIMEOUT_MS = 20000;

// 總開關暖機用的 system prompt。內容不重要（session 建完即丟），但 create() 需要
// 一個 initialPrompts；刻意保持中性，不帶任何功能的任務框架。
const WARMUP_SYSTEM_PROMPT = "You are a helpful assistant.";

const api = () =>
  typeof window !== "undefined" && window.LanguageModel
    ? window.LanguageModel
    : null;

// 'unsupported'（無 API）| 'unavailable'（裝置不符）| 'downloadable' |
// 'downloading' | 'available'
export async function promptApiAvailability() {
  const lm = api();
  if (!lm || typeof lm.availability !== "function") return "unsupported";
  try {
    const v = await lm.availability();
    return typeof v === "string" ? v : "unsupported";
  } catch (e) {
    return "unsupported";
  }
}

// key → Promise<session>
const sessions = new Map();

function createSession(systemPrompt, onProgress) {
  const lm = api();
  if (!lm) return Promise.reject(new Error("LanguageModel unavailable"));
  const opts = { initialPrompts: [{ role: "system", content: systemPrompt }] };
  if (onProgress) {
    opts.monitor = (m) => {
      m.addEventListener("downloadprogress", (e) => {
        onProgress(typeof e.loaded === "number" ? e.loaded : 0);
      });
    };
  }
  return lm.create(opts);
}

function baseSession(key, systemPrompt) {
  let p = sessions.get(key);
  if (!p) {
    p = createSession(systemPrompt, null).catch((e) => {
      sessions.delete(key);
      throw e;
    });
    sessions.set(key, p);
  }
  return p;
}

// 設定頁「啟用裝置端 AI」按鈕用：帶著 user activation 建 session（needed 時會
// 觸發模型下載並回報進度）。回傳最終 availability 字串。
export async function ensurePromptApiReady(key, systemPrompt, onProgress) {
  const before = await promptApiAvailability();
  if (before === "unsupported" || before === "unavailable") return before;
  try {
    const session = await createSession(systemPrompt, onProgress);
    destroyPromptApi(key);
    sessions.set(key, Promise.resolve(session));
    return "available";
  } catch (e) {
    return await promptApiAvailability();
  }
}

// 設定頁的 AI **總開關**用（功能中性）：帶著 user activation 把 per-origin 模型拉
// 下來（needed 時回報進度），成功後**立刻 destroy**、不寫進 sessions 快取——總開關
// 不知道使用者接下來要用哪個功能，預先常駐某個功能的 base session 只是白佔記憶體。
// 各功能的 base session 照舊由 promptOnce → baseSession lazy 建立（那時已 available，
// create() 不需 user activation）。
//
// 守門與 ensurePromptApiReady 相同：'unsupported'/'unavailable' 直接回傳，**絕不**
// 呼叫 create()（模型數 GB，只在使用者明確要求時才下載）。
export async function ensurePromptApiModel(onProgress) {
  const before = await promptApiAvailability();
  if (before === "unsupported" || before === "unavailable") return before;
  try {
    const session = await createSession(WARMUP_SYSTEM_PROMPT, onProgress);
    if (session && typeof session.destroy === "function") session.destroy();
    return "available";
  } catch (e) {
    return await promptApiAvailability();
  }
}

// key 省略 → 全部關掉（模型常駐佔記憶體）。
export function destroyPromptApi(key) {
  const keys = key === undefined ? [...sessions.keys()] : [key];
  for (const k of keys) {
    const p = sessions.get(k);
    sessions.delete(k);
    if (p) {
      Promise.resolve(p)
        .then((s) => s && typeof s.destroy === "function" && s.destroy())
        .catch(() => {});
    }
  }
}

function withTimeout(promise, ms, onTimeout) {
  if (!ms) return promise;
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      if (onTimeout) onTimeout();
      reject(new Error("prompt api timeout"));
    }, ms);
    promise.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

// 這個 session 還放得下幾個 token、一段 prompt 要用掉幾個：{ room, measure(text) }；
// 量不到 ⇒ { room: null, measure: null }。contextWindow／measureContextUsage 是
// 官方文件現在的名稱，inputQuota／measureInputUsage 是舊名，兩個都吃。
export function promptRoom(session, promptOpts) {
  const limit = session.contextWindow ?? session.inputQuota;
  const used = session.contextUsage ?? session.inputUsage ?? 0;
  const fn = session.measureContextUsage || session.measureInputUsage;
  if (!(limit > 0) || typeof fn !== "function")
    return { room: null, measure: null };
  return {
    room: limit - used,
    measure: (text) => fn.call(session, text, promptOpts),
  };
}

// 單次推論，回傳模型的原始回覆字串；任何失敗（session 建不起來／逾時／例外／
// opts.signal 中止）一律 throw，由呼叫端決定 fallback。
// text 可以是函式 (session) => string：要先看放得下多少才組得出 prompt 的功能用。
//
// 每次都用 clone 推論：base session 的 context 不被前一次的問答污染（同一篇文章
// 的相鄰候選內容相似，累積 context 會讓答案互相帶偏）。
export async function promptOnce(key, systemPrompt, text, opts = {}) {
  let clone = null;
  let isClone = false;
  let onAbort = null;
  try {
    const session = await baseSession(key, systemPrompt);
    isClone = typeof session.clone === "function";
    clone = isClone ? await session.clone({ signal: opts.signal }) : session;
    const controller =
      typeof AbortController === "function" ? new AbortController() : null;
    const promptOpts = {};
    if (opts.responseConstraint)
      promptOpts.responseConstraint = opts.responseConstraint;
    if (controller) promptOpts.signal = controller.signal;
    if (controller && opts.signal) {
      onAbort = () => controller.abort();
      opts.signal.addEventListener("abort", onAbort);
    }
    const input = typeof text === "function" ? await text(clone) : text;
    if (opts.signal && opts.signal.aborted) throw new Error("aborted");
    return await withTimeout(
      clone.prompt(input, promptOpts),
      opts.timeoutMs === undefined ? DEFAULT_TIMEOUT_MS : opts.timeoutMs,
      () => controller && controller.abort(),
    );
  } finally {
    if (onAbort) opts.signal.removeEventListener("abort", onAbort);
    if (isClone && clone && typeof clone.destroy === "function") {
      try {
        clone.destroy();
      } catch (e) {
        /* ignore */
      }
    }
  }
}
