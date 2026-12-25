// 換網路（Wi-Fi ⇔ 行動網路）造成的斷線：自動重連一次（docs/android-app.md「換網路」）。
//
// 只有 Android App 會回報換網路（原生 NetworkWatch.kt → 'pttandroid:networkchange'）。兩種順序都要接：
//   - 先斷線、後有新網路：舊網路一消失系統就把連線收掉，新網路過幾秒才來。
//   - 先有新網路、後斷線：舊連線半死不活，由 probe 逾時（keep_alive.js）或系統稍後收掉。
// ⇒ 「斷線」與「換網路」相隔 WINDOW_MS 內就算同一件事。
//
// 收手條件：
//   - 斷線的那條沒登入過、自己登出、被 PTT 擋登入／踢掉、或斷線提示有話要給使用者看
//     （App.onClose 判斷，eligible=false）⇒ 照舊只給斷線提示。
//   - App 在背景：等回到前景才連（口袋裡進出基地台不該一直重新登入 PTT）。
//   - 設定 reconnectOnNetworkChange 關掉 ⇒ 一律照一般斷線提示。
//   - 離上一次自動重連不到 MIN_GAP_MS：訊號不穩時不連續登入，留給使用者按。
import { readEffectivePrefs } from './pref_storage';

export const WINDOW_MS = 60000;
export const MIN_GAP_MS = 60000;

export class NetworkReconnect {
  constructor(opts = {}) {
    this._now = opts.now || (() => Date.now());
    this._visible = opts.visible || (() => document.visibilityState !== 'hidden');
    this._enabled = opts.enabled || (() => !!readEffectivePrefs().reconnectOnNetworkChange);
    this._changedAt = null;
    this._lastAutoAt = null;
    this._pending = null; // { at, reconnect }
  }

  // 新連線開始（使用者自己按了重連，或自動重連）⇒ 舊的待重連作廢。
  noteConnect() {
    this._pending = null;
  }

  noteNetworkChange() {
    this._changedAt = this._now();
    return this._try();
  }

  // 回 true ＝已經呼叫 reconnect()（呼叫端不用畫斷線提示）。
  noteClose({ eligible, reconnect }) {
    this._pending = eligible ? { at: this._now(), reconnect } : null;
    return this._try();
  }

  // 回到前景。
  noteVisible() {
    return this._try();
  }

  _try() {
    const p = this._pending;
    if (!p || this._changedAt == null) return false;
    if (Math.abs(p.at - this._changedAt) > WINDOW_MS) return false;
    if (!this._visible() || !this._enabled()) return false;
    const now = this._now();
    if (this._lastAutoAt != null && now - this._lastAutoAt < MIN_GAP_MS) return false;
    this._pending = null;
    this._lastAutoAt = now;
    p.reconnect();
    return true;
  }
}
