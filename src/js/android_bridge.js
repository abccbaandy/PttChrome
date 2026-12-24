// Android APK 殼（android/，見 docs/android-app.md）與網頁之間的 bridge。
//
// 兩個由原生注入的全域（只注入給當前頁面來源的 origin：正式版 https://abccbaandy.github.io，
// 或 APK「App 設定」開了 dev server 模式時的 http://localhost:8080 之類；別的 origin 看不到）：
//   window.__PTT_ANDROID__  document-start script 設的設定：{ version, site }
//                           site ＝本機前景服務的 WebSocket proxy（wstelnet://127.0.0.1:<port>/bbs/<token>）
//   window.PttAndroid       androidx.webkit WebMessageListener 物件：postMessage(string)／onmessage
//
// 訊息合約（JSON 字串）：
//   → { id, op: 'getPassword' }                          ← { id, ok, user, password }
//   → { id, op: 'storePassword', user, password }        ← { id, ok }
//   → { id, op: 'googleSignIn', serverClientId }         ← { id, ok, idToken } | { id, ok:false, error }
//   → { id, op: 'googleSignOut' }                        ← { id, ok }
//   → { id, op: 'openAppSettings' }                      ← { id, ok }   開原生「App 設定」頁
//   → { id, op: 'saveFile', filename, mime, text }       ← { id, ok } | { id, ok:false, error }
//     WebView 不支援 a[download]／blob: 下載（util.js#downloadAsFile 的 APK 分支）。原生跳系統
//     「儲存檔案」對話框（SAF CreateDocument），使用者選位置後寫入 UTF-8。error：'cancelled'／'busy'
//    （上一個還沒選完）／'failed'。舊版 APK 回 'unknown op'。
//   → { id, op: 'notify', title, body, tag }              ← { id, ok }
//     水球的系統通知（WebView 沒有 Web Notification）。網頁每則都送，**前景與否由原生判斷**
//     （App 在前景 ⇒ 不跳、ok:false；回到前景時把跳過的收掉，MessageNotifier.kt）。tag＝寄件人，
//     同一人只留最新一則。舊版 APK 不回覆這個 op ⇒ 呼叫端不等結果。
//   → { id, op: 'quitApp' }                              （不回覆：App 直接結束）
//     「登出並關閉 App」（logout_session 走完、server 關線後由 App.onClose 呼叫）：原生走跟通知列
//     「中斷連線並關閉」同一條 ConnectionService.quit()。網頁與 APK 分開發佈 ⇒ 只在 config.quitApp
//     為 true（認得這個 op 的 APK 才宣告）時才給這個選項（androidCanQuit）。
//   → { id, op: 'setProtocol', protocol }               ← { id, ok, site } | { id, ok:false, error }
//     連線失敗提示的「改用 SSH／改用 WebSocket」（docs/ssh.md「APK」）：原生把協議寫進 App 設定
//    （不經 pref_sync），回傳新協議的本機 proxy 站台，網頁拿它立即重連。protocol：'websocket'｜'ssh'。
//     只在 config.setProtocol 為 true（認得這個 op 的 APK 才宣告）時才給這個選項（androidCanSetProtocol）。
//   → { id, op: 'networkState' }                        ← { id, ok, metered }
//     目前預設網路是否為行動數據／計費網路（NetworkWatch.kt）。之後的變化由原生主動發
//     'pttandroid:network' 事件。只在 config.networkState 為 true（認得這個 op 的 APK 才宣告）時才問。
//     消費端 image_load_gate.js：行動網路時好讀改成「點了才開圖」。
//   → { id, op: 'fetchImage', url }                     ← { id, ok, mime, data, w, h } | { id, ok:false, error }
//     離線文章連圖片一起存（P107，只做 APK；docs/saved-articles.md）：原生抓圖（不受 CORS 限制）、
//     縮成寬 ≤1080 的 WebP，data＝base64（ImageFetch.kt）。只收 https、不收 GIF。error：'url'／'http'／
//     'type'／'tooLarge'／'network'／'decode'／'failed'。只在 config.fetchImage 為 true 時才問（androidCanFetchImage）。
//   → { id, op: 'fetchOg', url }                        ← { id, ok, title, site, image, url } | { id, ok, none:true } | { id, ok:false, error }
//     網頁連結預覽卡（P110）的 APK 版：原生直接抓網頁的分享資訊，不經圖片代理 Worker（OgFetch.kt，解析規則同
//     Worker 的 og.js）。只收 https、解析到內網位址的不連。error：'url'／'address'／'http'／'network'／'failed'。
//     只在 config.fetchOg 為 true 時才問（androidCanFetchOg）。
//   → { id, op: 'selectMenu', items: [{ id, title }] }  ← { id, ok }
//     原生選字列（複製、分享…那一條）要多放的項目，照順序排在「複製」後面（SelectionWebView.kt）。整份取代，
//     空陣列＝不加。只在 config.selectMenu 為 true 時才送（androidCanSelectMenu）。消費端 native_select.js。
// ok:false ＝使用者取消／沒有存任何密碼／原生出錯，一律當「沒有」處理。
// googleSignIn（雲端同步登入，google_sign_in.js）：原生 Credential Manager
//   GetSignInWithGoogleOption 取 Google ID token；serverClientId ＝ Firebase Google provider
//   的 Web OAuth client（firebase_config.js#GOOGLE_WEB_CLIENT_ID），原生只接受
//   `<數字>-<英數>.apps.googleusercontent.com` 形狀。error：'cancelled'（使用者關掉）／
//   'badClientId'／'failed'（其餘，含 Google Cloud 沒註冊 Android OAuth client 的 developer error）。
// googleSignOut：CredentialManager.clearCredentialState，下次登入才會重新讓使用者選帳號。
//
// config.restored：true ＝這一頁是 renderer 被回收（或整個 process 被砍、系統還原）後重建的，
//   reconnect_resume.js 接回背景前存的閱讀位置。
//
// 原生 → 網頁的單向通知（window 上的 CustomEvent，由原生 evaluateJavascript 發出）：
//   'pttandroid:stop'    App 切到背景（onStop）。reconnect_resume.js 趁這時把閱讀位置存進
//                        localStorage（背景裡 renderer 被回收時網頁沒機會收尾）。
//   'pttandroid:ime'  detail: { inset }  軟鍵盤蓋住 WebView 底部的高度（CSS px）。
//   APK 刻意不讓鍵盤把 WebView 縮小（那是 layout resize ⇒ 改列數、重送 NAWS，
//   docs/mobile.md「軟鍵盤蓋住底列」），所以 visualViewport 量不到鍵盤，改由原生告知。
//   'pttandroid:network'  detail: { metered }  預設網路改變（行動數據／計費網路 ⇔ 其他）。
//   'pttandroid:networkchange'  預設網路換成另一個（Wi-Fi ⇔ 行動網路、換 Wi-Fi、斷網後又有網路），
//                        不管計不計費。舊 APK 不發。網頁據此立刻檢查連線（App.onNetworkChange）。
//
// 原生 → 網頁的同步呼叫（evaluateJavascript 取回傳值）：
//   window.pttHostBack()  系統返回鍵且 WebView 不能 goBack（history sentinel 還沒疊）時呼叫；
//                         回 true＝網頁吃下（送 ←／收 sheet／提示），否則 App 退到背景。
//                         定義在 history_back_guard.js；舊版網頁沒有它 ⇒ 原生照舊退到背景。
//   window.pttSelectAction(id)  選字列上我們的項目被按：回要用外部瀏覽器開的網址，或 null（網頁自己處理掉了）。
//                         定義在 native_select.js。
//   location.replace('#…') 外部連結 deep link（App 已開著）：replace 不新增 history entry，
//                         仍會派發 hashchange（deep_link_entry.js）。見 docs/deep-link.md「Android APK」。
//
// 連線位址只在讀取端覆寫（main.jsx 的 connect 優先序），**絕不寫進 prefs**：
// prefs 經 pref_sync 同步到桌機，寫進去桌機就會去連 127.0.0.1。

const REQUEST_TIMEOUT_MS = 120000; // 密碼選單等使用者點選，給寬一點

let nextId = 1;
const pending = new Map();
let listeningOn = null; // 原生重建 WebView 時物件會換，綁在哪個上要記著

function config() {
  return (typeof window !== 'undefined' && window.__PTT_ANDROID__) || null;
}

export function isAndroidApp() {
  return !!config();
}

// setProtocol 換過協議之後的站台（原生注入的 config 是 Object.freeze 的，不能改它）。
let switchedSite = '';

export function androidSite() {
  const c = config();
  if (!c) return '';
  return switchedSite || (typeof c.site === 'string' && c.site) || '';
}

function channel() {
  return (typeof window !== 'undefined' && window.PttAndroid) || null;
}

export function androidBridgeAvailable() {
  const ch = channel();
  return !!(isAndroidApp() && ch && typeof ch.postMessage === 'function');
}

function onMessage(event) {
  let msg;
  try {
    msg = JSON.parse(typeof event === 'string' ? event : event && event.data);
  } catch (e) {
    return;
  }
  if (!msg || !pending.has(msg.id)) return;
  const { resolve, timer } = pending.get(msg.id);
  pending.delete(msg.id);
  clearTimeout(timer);
  resolve(msg);
}

function ensureListening(ch) {
  if (listeningOn === ch) return;
  listeningOn = ch;
  if (typeof ch.addEventListener === 'function') {
    ch.addEventListener('message', onMessage);
  } else {
    ch.onmessage = onMessage;
  }
}

// 回傳原生的回覆物件；bridge 不存在／逾時 → reject。
export function requestAndroid(op, payload = {}) {
  const ch = channel();
  if (!androidBridgeAvailable()) {
    return Promise.reject(new Error('android bridge unavailable'));
  }
  ensureListening(ch);
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error('android bridge timeout: ' + op));
    }, REQUEST_TIMEOUT_MS);
    pending.set(id, { resolve, timer });
    try {
      ch.postMessage(JSON.stringify({ ...payload, id, op }));
    } catch (e) {
      pending.delete(id);
      clearTimeout(timer);
      reject(e);
    }
  });
}

// 原生「App 設定」頁（dev server 模式等 APK 自己的設定）。失敗（舊版 APK 不認得這個 op 不會回覆）
// 不影響網頁，呼叫端不必處理。
export function openAppSettings() {
  return requestAndroid('openAppSettings').catch(() => null);
}

// 水球系統通知（見檔頭 'notify'）。不等回覆：舊版 APK 不認得就靜默沒效果。
export function androidNotify({ title, body, tag }) {
  if (!androidBridgeAvailable()) return false;
  requestAndroid('notify', { title, body, tag }).catch(() => null);
  return true;
}

// 這個 APK 認得 'quitApp'（見檔頭）。
export function androidCanQuit() {
  const c = config();
  return !!(c && c.quitApp === true) && androidBridgeAvailable();
}

// 關掉 App（見檔頭 'quitApp'）。不等回覆；回 false ＝這個環境關不了。
export function quitAndroidApp() {
  if (!androidCanQuit()) return false;
  requestAndroid('quitApp').catch(() => null);
  return true;
}

// 這個 APK 認得 'setProtocol'（見檔頭）。舊 APK 沒有這個旗標 ⇒ 失敗提示不出現「改用另一個協議」。
export function androidCanSetProtocol() {
  const c = config();
  return !!(c && c.setProtocol === true) && androidBridgeAvailable();
}

// 測試用：page-lifetime 的 switchedSite 歸零（browser 模式 vi.resetModules 無效）。
export function _resetSwitchedSiteForTest() {
  switchedSite = '';
}

// 請原生改協議；回新的站台（之後的重連也用它），失敗回 ''。
export async function androidSetProtocol(protocol) {
  if (!androidCanSetProtocol()) return '';
  try {
    const r = await requestAndroid('setProtocol', { protocol });
    if (!r || !r.ok || typeof r.site !== 'string' || !r.site) return '';
    switchedSite = r.site;
    return r.site;
  } catch (e) {
    return '';
  }
}

// 這個頁面是 renderer 被回收／process 被砍之後換上的（原生注入 config.restored）。
export function androidRestored() {
  const c = config();
  return !!(c && c.restored);
}

// App 切到背景（原生 onStop 發）：renderer 隨時可能被回收，該存的先存。
export const STOP_EVENT = 'pttandroid:stop';

export const IME_EVENT = 'pttandroid:ime';
let imeInset = 0;

export function androidImeInset() {
  return imeInset;
}

// 訂閱原生回報的鍵盤高度；回傳取消訂閱。非 APK 環境永遠不會觸發。
export function onAndroidIme(fn) {
  const handler = e => {
    const v = Number(e && e.detail && e.detail.inset);
    imeInset = v > 0 ? v : 0;
    fn(imeInset);
  };
  window.addEventListener(IME_EVENT, handler);
  return () => window.removeEventListener(IME_EVENT, handler);
}

// 這個 APK 認得 'networkState' 並會發 'pttandroid:network'（見檔頭）。舊 APK ⇒ 一律當不是行動網路。
export function androidCanReportNetwork() {
  const c = config();
  return !!(c && c.networkState === true) && androidBridgeAvailable();
}

export const NETWORK_EVENT = 'pttandroid:network';

// 訂閱「是否為行動數據／計費網路」：先綁事件再問一次現況（綁在前面，問的途中切換也不會漏）。
// fn(metered: boolean)。回傳取消訂閱；這個環境回報不了就什麼都不做。
export function watchAndroidMeteredNetwork(fn) {
  if (!androidCanReportNetwork()) return () => {};
  let changed = false;
  const handler = e => {
    changed = true;
    fn(!!(e && e.detail && e.detail.metered));
  };
  window.addEventListener(NETWORK_EVENT, handler);
  requestAndroid('networkState')
    .then(r => {
      // 回覆路上已經收到較新的事件 ⇒ 以事件為準。
      if (!changed && r && r.ok) fn(!!r.metered);
    })
    .catch(() => null);
  return () => window.removeEventListener(NETWORK_EVENT, handler);
}

// 換了網路（見檔頭）。回傳取消訂閱；不在 App 裡就什麼都不做。
export const NETWORK_CHANGE_EVENT = 'pttandroid:networkchange';
export function onAndroidNetworkChange(fn) {
  if (!isAndroidApp()) return () => {};
  const handler = () => fn();
  window.addEventListener(NETWORK_CHANGE_EVENT, handler);
  return () => window.removeEventListener(NETWORK_CHANGE_EVENT, handler);
}

// 這個 APK 認得 'fetchImage'（見檔頭）。舊 APK ⇒ 離線文章照舊只存圖片連結。
export function androidCanFetchImage() {
  const c = config();
  return !!(c && c.fetchImage === true) && androidBridgeAvailable();
}

/**
 * 請原生抓一張圖（見檔頭 'fetchImage'）。成功回 { mime, data(base64), w, h }，其餘（舊 APK、失敗、逾時）回 null。
 * @param {string} url
 * @returns {Promise<{ mime: string, data: string, w: number, h: number } | null>}
 */
export async function androidFetchImage(url) {
  if (!androidCanFetchImage() || typeof url !== 'string' || !url) return null;
  try {
    const r = await requestAndroid('fetchImage', { url });
    if (!r || r.ok !== true || typeof r.data !== 'string' || !r.data || typeof r.mime !== 'string') return null;
    return { mime: r.mime, data: r.data, w: Number(r.w) || 0, h: Number(r.h) || 0 };
  } catch (e) {
    return null;
  }
}

// 這個 APK 認得 'fetchOg'（見檔頭）。舊 APK ⇒ 預覽卡照舊經圖片代理 Worker。
export function androidCanFetchOg() {
  const c = config();
  return !!(c && c.fetchOg === true) && androidBridgeAvailable();
}

/**
 * 請原生抓網頁的分享資訊（見檔頭 'fetchOg'）。回原生給的 JSON（{ title, site, image, url } 或 { none:true }，
 * 呼叫端再用 link_card.linkCardDescriptor 驗）；舊 APK、失敗、逾時回 null。
 * @param {string} url
 * @returns {Promise<Record<string, unknown> | null>}
 */
export async function androidFetchOg(url) {
  if (!androidCanFetchOg() || typeof url !== 'string' || !url) return null;
  try {
    const r = await requestAndroid('fetchOg', { url });
    if (!r || r.ok !== true) return null;
    return r;
  } catch (e) {
    return null;
  }
}

// 這個 APK 認得 'selectMenu'（見檔頭）。舊 APK／瀏覽器 ⇒ 選字列照系統原樣、長按內文照舊開我們的選單。
export function androidCanSelectMenu() {
  const c = config();
  return !!(c && c.selectMenu === true) && androidBridgeAvailable();
}

/**
 * 告訴原生選字列要多放哪些項目（見檔頭 'selectMenu'）。
 * @param {Array<{ id: string, title: string }>} items
 */
export function androidSetSelectMenu(items) {
  if (!androidCanSelectMenu()) return false;
  requestAndroid('selectMenu', { items }).catch(() => null);
  return true;
}

export const _REQUEST_TIMEOUT_MS = REQUEST_TIMEOUT_MS;
