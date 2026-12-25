// 輕量事件 mixin（TermBuf、連線層共用）。
//
// **監聽者故障隔離**（架構 review A1，docs/feature-isolation.md）：mixin 時帶 `{ isolate: true }`
// 的物件（TermBuf：screenSettled／pageStateSettled 等，二十幾個功能掛在同一條鏈上），派發時
// 每個監聽者各自包起來：一個功能丟例外，排在它後面的照跑，不會讓整條鏈這一幀停擺。
//   - 正式版：例外交給 setListenerErrorPolicy 的 onError（App 記進 debug 錄製）。註冊時帶了
//     `{ feature, disable }` 的監聽者，這次連線停用（呼叫它自己的 disable 收乾淨，之後派發
//     跳過它），enableAllListeners（新連線）恢復；沒帶的照舊每幀再試（不知道怎麼收的功能，
//     半套停用只會更糟）。接管整個畫面的核心功能再帶 `failures: 2`：同一條監聽者連續 2 次派發
//     都丟才停（中間成功一次就歸零）；掛好幾條監聽者的用同一個 `group`，停一條＝整組一起停。
//   - dev build、e2e 打包版（DEVELOPER_MODE）與測試（strict）：照樣往外丟 —— 測試不能因為隔離而變鈍。
//   - 範圍是 TermBuf 的所有事件：settle 之外，change／viewUpdate（好讀的重畫）也包在內。
// 連線層（telnet／websocket／ssh）不隔離：那裡的例外要照原樣冒出去。
var errorPolicy = {
  // CI 的 offline／adverse e2e 跑的是 vite build＋PTTCHROME_E2E_BUNDLE（DEV=false、DEVELOPER_MODE=true）：
  // 只看 DEV 會讓 e2e 走正式版路徑，例外被吞、pageerror 斷言靜默失效。
  strict: !!((import.meta.env && import.meta.env.DEV) || process.env.DEVELOPER_MODE),
  onError: null,
};

// 回傳舊的 policy（測試還原用）。
export function setListenerErrorPolicy(next) {
  var prev = errorPolicy;
  errorPolicy = Object.assign({}, errorPolicy, next);
  return prev;
}

// 不走事件派發的功能入口（App.onPrefChange 逐 key、App.onClose 逐功能重置）用同一套政策：
// strict 照樣丟出；正式版交給 onError（type＝label），呼叫端接著做下一個。
export function reportIsolatedError(label, err) {
  if (errorPolicy.strict) throw err;
  if (typeof errorPolicy.onError === 'function') {
    try {
      errorPolicy.onError({ type: label, feature: null, disabled: false, error: err });
    } catch (e) {}
  }
}

export function runIsolated(label, fn) {
  try {
    return fn();
  } catch (err) {
    reportIsolatedError(label, err);
  }
}

export function Event() {}

Event.mixin = function(obj, opts) {
  for (var key in Event.prototype) {
    obj[key] = Event.prototype[key];
  }
  if (opts && opts.isolate) obj._isolateListeners = true;
};

// opts（只對 isolate 的物件有意義）：{ feature: 設定鍵（提示用名稱）, disable: 出錯時把功能收乾淨,
//   owner: 誰掛的（App 上的屬性名，例 'listSession'）、
//   failures: 連續丟幾次才停用（預設 1）、group: 一起停用的那一組（同一個物件或字串） }。
// owner 只是標籤：給 listenerOwners 讀派發順序（App 建構子裡「順序有意義」的那幾段由
// tests/e2e/offline/listener_order.offline.spec.js 守，架構 review A6）、出錯時一起記進 onError。
Event.prototype.addEventListener = function(type, listener, opts) {
  this._listeners = this._listeners || {};
  (this._listeners[type] = this._listeners[type] || []).push(listener);
  if (opts && (opts.feature || opts.disable || opts.owner)) {
    this._listenerMeta = this._listenerMeta || new Map();
    this._listenerMeta.set(listener, {
      feature: opts.feature || null,
      disable: opts.disable || null,
      owner: opts.owner || null,
      failures: opts.failures || 1,
      group: opts.group || null,
      failed: 0
    });
  }
};

// 某個事件目前的派發順序，每個監聽者回它的 owner（沒標的是 null）。
Event.prototype.listenerOwners = function(type) {
  var fns = (this._listeners && this._listeners[type]) || [];
  var meta = this._listenerMeta;
  return fns.map(function(fn) {
    var m = meta && meta.get(fn);
    return (m && m.owner) || null;
  });
};

Event.prototype.dispatchEvent = function(e) {
  this._listeners = this._listeners || {};
  var fns = this._listeners[e.type];
  if (fns) {
    fns = fns.slice(0);
    for (var i in fns) {
      if (!this._isolateListeners) {
        fns[i](e);
        continue;
      }
      if (this._disabledListeners && this._disabledListeners.has(fns[i])) continue;
      try {
        fns[i](e);
      } catch (err) {
        this._onListenerError(e.type, fns[i], err);
        continue;
      }
      var meta = this._listenerMeta && this._listenerMeta.get(fns[i]);
      if (meta) meta.failed = 0;
    }
  }
};

// 停用一條登記了 disable 的監聽者（同組一起停）並收乾淨。出錯停用走這裡；直接呼叫的是「沒出錯、
// 但現在不能讓它接手」的情形（render_fallback.js 的素色畫面），之後用 resumeListener 恢復。
Event.prototype.pauseListener = function(fn) {
  this._disabledListeners = this._disabledListeners || new Set();
  this._listenerGroup(fn).forEach((other) => this._disabledListeners.add(other));
  try {
    this._listenerMeta.get(fn).disable();
  } catch (e) {
    // 收不乾淨也已經不再派發給它；不能讓收尾的例外再打斷這一幀。
  }
};

Event.prototype.resumeListener = function(fn) {
  if (!this._disabledListeners) return;
  this._listenerGroup(fn).forEach((other) => {
    this._disabledListeners.delete(other);
    this._listenerMeta.get(other).failed = 0;
  });
};

// fn 自己＋同一個 group 的其他監聽者。
Event.prototype._listenerGroup = function(fn) {
  var group = this._listenerMeta.get(fn).group;
  var fns = [fn];
  if (group) this._listenerMeta.forEach(function(m, other) {
    if (m.group === group && other !== fn) fns.push(other);
  });
  return fns;
};

Event.prototype._onListenerError = function(type, fn, err, now) {
  if (errorPolicy.strict) throw err;
  var meta = (this._listenerMeta && this._listenerMeta.get(fn)) || null;
  var disabled = false;
  if (meta && meta.disable && (++meta.failed >= meta.failures || now)) {
    this.pauseListener(fn);
    disabled = true;
  }
  if (typeof errorPolicy.onError === 'function') {
    try {
      errorPolicy.onError({ type: type, feature: meta ? meta.feature : null, disabled: disabled, error: err });
    } catch (e3) {}
  }
};

// 功能的其他入口（resize、推文列…）用它判斷自己是否已被停用，免得停用後又被叫回來。
Event.prototype.isListenerDisabled = function(listener) {
  return !!(this._disabledListeners && this._disabledListeners.has(listener));
};

// 同一個功能不走事件派發的入口（例：收件匣在 App.onData 每包解析）出錯時，交給同一套政策：
// 當作那條監聽者出錯 ⇒ 登記了的功能一起停用、提示一次。沒隔離的物件照樣往外丟。
// now：不等 failures 的次數，這一次就停（核心畫面畫不出來，render_fallback.js）。
Event.prototype.reportListenerError = function(type, listener, err, now) {
  if (!this._isolateListeners) throw err;
  this._onListenerError(type, listener, err, now);
};

// 新連線：出錯停用的功能恢復（下一次派發照常收到）。
Event.prototype.enableAllListeners = function() {
  this._disabledListeners = null;
  if (this._listenerMeta) this._listenerMeta.forEach(function(m) { m.failed = 0; });
};

Event.prototype.removeEventListener = function(type, listener) {
  this._listeners = this._listeners || {};
  var fns = this._listeners[type];
  if (fns) {
    for (var i in fns) {
      if (fns[i] === listener) {
        fns.splice(i, 1);
        break;
      }
    }
  }
  if (this._listenerMeta) this._listenerMeta.delete(listener);
};
