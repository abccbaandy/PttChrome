// 防閒置（keep-alive）與半開斷線偵測的決策——純函式，App.antiIdle 每秒呼叫一次。
//
// 規格：PTT 站方公告（PttCurrent 2026-09-23「連線保持與防閒置實作建議」）
// - 送 IAC DO TIMING-MARK（TelnetConnection.sendTimingMark），server 回 IAC WONT TM。
// - 使用者有正常輸入就重置計時 ⇒ 計時基準是「最後一次送出」（任何送出都算，
//   probe 本身也是）。
// - 沒收到回應可判定半開斷線 ⇒ probe 後 timeoutMs 內沒收到任何 bytes 就 'dead'。
//
// 回應判定用「probe 之後有收到任何東西」而非比對 WONT TM：畫面資料同樣證明
// 對方活著，而且 server 要是沒吃 TM 也不會誤判。lastRecvAt 必須嚴格大於 probeAt。
//
// 逾時 30 秒：行動網路 RTT 偶爾到秒級、背景分頁的 timer 也會被瀏覽器節流到
// 每秒一次以上，留足餘裕避免把慢網路誤判成斷線（誤判的代價是整條連線被收掉）。
export const KEEP_ALIVE_TIMEOUT_MS = 30000;

// 按了鍵、過這麼久 PTT 一個 byte 都沒回 ⇒ 不等防閒置的間隔，直接 probe 一次。
// 一直打字會不斷重置「最後一次送出」，只看間隔的話半開斷線永遠等不到 probe（SSH 沒有
// WebSocket ping 兜底，實際就是打了好幾分鐘的字都沒進去）。
// 有些鍵 PTT 本來就不回東西 ⇒ 這裡只觸發 probe，不能直接判斷線。
export const KEY_UNANSWERED_MS = 30000;

// Android App 回報換了網路（network_reconnect.js）⇒ 立刻 probe，只等這麼久。
export const NETWORK_PROBE_TIMEOUT_MS = 6000;
// 換網路後系統會讓舊網路（與綁在上面的連線）多活約 30 秒：第一次 probe 可能還會通，
// 過了這段再查一次。
export const NETWORK_RECHECK_MS = 35000;

// probe 之後至少要輪到這麼多次每秒的檢查才准判斷線：App 被系統凍結／分頁在背景時 timer 會
// 停擺，醒來那一刻「距 probe 很久」但回應可能還排在事件佇列裡沒處理。
export const PROBE_MIN_TICKS = 3;

export function decideKeepAlive(s) {
  if (!(s.intervalMs > 0)) return { action: null };
  if (s.probeAt != null && !(s.lastRecvAt > s.probeAt)) {
    if (s.probeTicks < PROBE_MIN_TICKS) return { action: null };
    return { action: s.now - s.probeAt >= s.timeoutMs ? 'dead' : null };
  }
  if (s.recheckAt != null && s.now >= s.recheckAt) return { action: 'probe', recheck: true };
  if (s.unansweredSince != null && s.now - s.unansweredSince >= KEY_UNANSWERED_MS) {
    return { action: 'probe' };
  }
  return { action: s.now - s.lastSendAt >= s.intervalMs ? 'probe' : null };
}
