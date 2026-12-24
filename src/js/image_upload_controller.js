// 圖片上傳的 DOM／流程層（決策純函式在 image_upload.js，歷史在 upload_history.js）。
//
// 三個入口，最後都匯進同一條 _runQueue：
//   拖放      window 的 drag* 事件（只認 dataTransfer 帶 Files 的拖曳）
//   貼上      App.onDOMPaste 先問 tryClipboardImage（截圖直接 Ctrl+V）
//   右鍵選單  openFilePicker()（動態 <input type=file>）
//
// 插入位置的判斷是**上傳結束當下**才做（decideInsertMode）：上傳要好幾秒，
// 使用者很可能已經離開推文列，用開始拖曳當下的畫面狀態會把網址打到別的地方。

import { createElement } from 'react';
import { renderInto, unmountFrom } from './react_root';
import { readValuesWithDefault } from './pref_storage';
import { decideInsertMode, formatInsertText, isUndelivered, pickUploadFiles, uploadImage } from './image_upload';
import { disconnectedNow } from './serialized_op_gate';
import {
  addHistoryEntry,
  clearHistory,
  readHistory,
  removeHistoryEntry,
  restoreHistoryEntries,
  writeHistory
} from './upload_history';
import { RemovedRows } from './removed_rows';
import { MantineRoot } from '../components/MantineRoot';
import { ImageUploadLayer } from '../components/ImageUploadLayer';

const CONTAINER_ID = 'imageUploadReact';
const NOTICE_MS = 6000;
const CLEARED_KEY = 'all';

// 滑鼠事件落在上傳浮層上時，終端機的滑鼠處理必須整條讓開（否則點「插入」會順便
// 送出一次終端機動作、在面板裡滾動會變成 PTT 翻頁——滾輪是註冊在 window 的
// capture listener，浮層自己 stopPropagation 攔不到）。pttchrome.jsx 的 mouse_*
// 入口都先問這個。
export function isUploadLayerTarget(el) {
  return !!(el && el.closest && el.closest('#' + CONTAINER_ID));
}

export function ImageUploadController(core) {
  this._core = core;
  this._dragDepth = 0;
  this._insertTarget = null;
  this._noticeTimer = null;
  this._busy = false;
  this._state = {
    dragging: false,
    uploading: null, // { index, total, filename, percent }
    notice: null,    // { type:'success'|'error', mode, urls, failures }，NOTICE_MS 自己收
                     // （image_upload.isUndelivered 的 mode ＝網址沒送到，留著等使用者按「點這裡複製」）
    // 有失敗的那張卡：{ mode, urls, failures:[{ name, reason, file? }] }，不自動收。
    // 帶 file 的＝連線或圖床問題，可以重試；沒帶的（type／size）重試也沒用。
    // 檔案只留在這裡，卡片收掉（✕／新的上傳）就放掉。
    failed: null,
    panelOpen: false,
    history: readHistory(),
    removed: [],     // 剛移除、還能復原的（removed_rows.js）
    cleared: []      // 剛「清除全部」的那一批，同上（最多一筆，item＝整份清單）
  };

  const self = this;
  this._removed = new RemovedRows(function(list) { self._setState({ removed: list }); });
  this._cleared = new RemovedRows(function(list) { self._setState({ cleared: list }); });
  // dragover 不 preventDefault 就不會有 drop（瀏覽器預設是「不接受」），
  // 而 drop 的預設行為是「用這個分頁打開這張圖」——那會把整個 BBS session 沖掉。
  window.addEventListener('dragenter', function(e) { self._onDragEnter(e); });
  window.addEventListener('dragover', function(e) { self._onDragOver(e); });
  window.addEventListener('dragleave', function(e) { self._onDragLeave(e); });
  window.addEventListener('drop', function(e) { self._onDrop(e); });
}

// 頁面上的文字輸入框可以把自己註冊成插入目標（長推文輸入框 LongPushModal、「寫文章」頁
// ComposePage）。同時只會開著一個，所以不做註冊表／堆疊。
//   target 形狀：{ insert(text), key? }
//   key：這個目標是哪一份東西（哪一篇草稿）。上傳到一半換成別份或關掉 ⇒ 不插，改放剪貼簿，
//   否則圖會跑進別篇文章。沒給＝照上傳結束當下的目標。
ImageUploadController.prototype.setInsertTarget = function(target) {
  this._insertTarget = target || null;
};

// 傳入自己才清：A 關閉時不可以把後開的 B 清掉。target 不在了（modal 中途被關掉）
// 就乾淨退回既有決策，絕不往一個已卸載的 React state 塞字。
ImageUploadController.prototype.clearInsertTarget = function(target) {
  if (!target || this._insertTarget === target) this._insertTarget = null;
};

ImageUploadController.prototype.enabled = function() {
  return !!readValuesWithDefault().enableImageUpload;
};

ImageUploadController.prototype._token = function() {
  return readValuesWithDefault().imageUploadToken || '';
};

// dataTransfer 只在真的拖「檔案」時才含 'Files'；終端機文字拖曳只有 text/plain，
// 不該亮出上傳遮罩。
function hasFiles(e) {
  const dt = e && e.dataTransfer;
  if (!dt || !dt.types) return false;
  return Array.prototype.indexOf.call(dt.types, 'Files') >= 0;
}

ImageUploadController.prototype._onDragEnter = function(e) {
  if (!this.enabled() || !hasFiles(e)) return;
  e.preventDefault();
  // 進出子元素會連發 dragleave/dragenter，用深度計數才不會讓遮罩閃爍。
  this._dragDepth++;
  if (!this._state.dragging) this._setState({ dragging: true });
};

ImageUploadController.prototype._onDragOver = function(e) {
  if (!this.enabled() || !hasFiles(e)) return;
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
};

ImageUploadController.prototype._onDragLeave = function(e) {
  if (!this._state.dragging) return;
  e.preventDefault();
  this._dragDepth--;
  if (this._dragDepth <= 0) {
    this._dragDepth = 0;
    this._setState({ dragging: false });
  }
};

ImageUploadController.prototype._onDrop = function(e) {
  if (!this.enabled() || !hasFiles(e)) return;
  e.preventDefault();
  this._dragDepth = 0;
  this._setState({ dragging: false });
  this.uploadFiles(e.dataTransfer.files);
};

// 剪貼簿裡有圖就吃掉這次貼上（回 true 讓 App.onDOMPaste 不要再走文字路徑）。
ImageUploadController.prototype.tryClipboardImage = function(e) {
  if (!this.enabled()) return false;
  const data = e && e.clipboardData;
  if (!data) return false;
  const files = [];
  // clipboardData.files 對某些來源的截圖是空的，items 才拿得到 → 兩邊都看。
  if (data.files && data.files.length) {
    Array.prototype.push.apply(files, Array.prototype.slice.call(data.files));
  } else if (data.items) {
    for (const item of Array.prototype.slice.call(data.items)) {
      if (item.kind === 'file') {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
  }
  const images = files.filter(
    f => f && typeof f.type === 'string' && f.type.indexOf('image/') === 0
  );
  if (!images.length) return false;
  e.preventDefault();
  this.uploadFiles(images);
  return true;
};

ImageUploadController.prototype.openFilePicker = function() {
  if (!this.enabled()) return;
  const self = this;
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/*';
  input.multiple = true;
  input.style.display = 'none';
  // 檔案對話框期間必須擋住終端機的焦點搶回（keyup/mouseover 會把焦點拉回隱藏
  // 的 #t）。**禁止直接寫 modalShown**，一律走具名來源集合。
  this._core.setModalOpen('imageUploadPicker', true);
  let settled = false;
  const done = function() {
    if (settled) return;
    settled = true;
    self._core.setModalOpen('imageUploadPicker', false);
    if (input.parentNode) input.parentNode.removeChild(input);
  };
  input.addEventListener('change', function() {
    const files = input.files;
    done();
    self.uploadFiles(files);
  });
  // 取消（Esc／關掉對話框）在支援的瀏覽器會發 cancel；沒發的話由回到視窗的
  // focus 兜底，否則 modal 旗標會永遠卡著（終端機再也收不到鍵盤）。
  input.addEventListener('cancel', done);
  window.addEventListener('focus', function onFocus() {
    window.removeEventListener('focus', onFocus);
    window.setTimeout(function() {
      if (!input.files || !input.files.length) done();
    }, 300);
  });
  document.body.appendChild(input);
  input.click();
};

ImageUploadController.prototype.openPanel = function() {
  this._setState({ panelOpen: true, history: readHistory() });
};

ImageUploadController.prototype.closePanel = function() {
  this._setState({ panelOpen: false });
};

// 一批檔案：依序上傳（不並行——50MB × N 併發會把上傳頻寬吃光、進度也讀不出來），
// 每成功一筆立刻進歷史，整批結束才插入一次。
ImageUploadController.prototype.uploadFiles = function(fileList) {
  if (!this.enabled()) return Promise.resolve();
  const picked = pickUploadFiles(fileList);
  if (!picked.accepted.length) {
    // 不是新的上傳：併進現有的失敗卡，不把還能重試的檔案蓋掉。
    if (picked.rejected.length) this._addFailures(picked.rejected);
    return Promise.resolve();
  }
  if (this._busy) {
    // 上一批還在跑：不排隊，直接說明（排隊會讓「插到哪裡」變得無法預期）。
    this._notify({ type: 'error', urls: [], failures: [{ name: '', reason: 'busy' }] });
    return Promise.resolve();
  }
  this._setState({ failed: null });
  return this._start(picked.accepted, picked.rejected);
};

// 失敗卡的「重試」：只重傳帶 file 的那幾張；其他原因留在卡片上繼續看得到。
ImageUploadController.prototype.retryFailed = function() {
  const failed = this._state.failed;
  if (!failed || this._busy || !this.enabled()) return Promise.resolve();
  const files = failed.failures.filter(function(f) { return f.file; }).map(function(f) { return f.file; });
  if (!files.length) return Promise.resolve();
  const rest = failed.failures.filter(function(f) { return !f.file; });
  this._setState({ failed: rest.length ? { mode: null, urls: [], failures: rest } : null });
  return this._start(files, []);
};

ImageUploadController.prototype._start = function(files, rejected) {
  this._busy = true;
  const self = this;
  return this._runQueue(files, rejected).then(
    function() { self._busy = false; },
    function() { self._busy = false; }
  );
};

ImageUploadController.prototype._runQueue = async function(files, rejected) {
  const token = this._token();
  const targetKey = (this._insertTarget && this._insertTarget.key) || null;
  const urls = [];
  const failures = rejected.slice();
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    this._setState({
      uploading: { index: i + 1, total: files.length, filename: file.name || '', percent: 0 }
    });
    const result = await uploadImage(file, {
      token,
      onProgress: ratio => {
        const cur = this._state.uploading;
        if (cur && cur.index === i + 1)
          this._setState({ uploading: { ...cur, percent: Math.round(ratio * 100) } });
      }
    });
    if (result.ok) {
      urls.push(result.url);
      // 每成功一筆立刻落地：後面的檔失敗不該把已經傳好的網址一起弄丟。
      this._pushHistory({
        url: result.url,
        previewUrl: result.previewUrl,
        deleteUrl: result.deleteUrl,
        filename: result.filename || file.name || '',
        mime: result.mime || file.type || '',
        at: Date.now()
      });
    } else {
      failures.push({ name: file.name || '', reason: result.message || 'invalid_response', file });
    }
  }
  this._setState({ uploading: null });
  const mode = urls.length ? await this.insertUrls(urls, targetKey) : null;
  if (failures.length || this._state.failed) {
    this.dismissNotice(); // 「上一批還在上傳」已經過時
    this._addFailures(failures, { mode, urls });
  } else {
    this._notify({ type: 'success', mode, urls, failures });
  }
};

// 新的失敗排在前面，還沒按 ✕ 的舊原因接在後面。batch＝這一批的結果（沒給就沿用卡片上的）。
ImageUploadController.prototype._addFailures = function(failures, batch) {
  const prev = this._state.failed || { mode: null, urls: [], failures: [] };
  this._setState({ failed: { ...prev, ...batch, failures: failures.concat(prev.failures) } });
};

// 插入的唯一入口（批次結束與面板的「插入」鈕共用）。插入本身是同步的，回傳 promise＝實際
// 採用的模式：剪貼簿要等寫完才知道成不成（切到別的分頁／App 時瀏覽器會拒絕）。
// targetKey：開始上傳時的目標（setInsertTarget 的 key），現在不是它了就只複製。
ImageUploadController.prototype.insertUrls = async function(urls, targetKey) {
  const text = formatInsertText(urls);
  if (!text) return null;
  if (targetKey && (!this._insertTarget || this._insertTarget.key !== targetKey))
    return this._copyUrls(urls);
  const buf = this._core.buf;
  const mode = decideInsertMode({
    pageState: buf.pageState,
    lastRowText: buf.getRowText(buf.rows - 1, 0, buf.cols),
    promptRowText: buf.getRowText(buf.rows - 2, 0, buf.cols),
    cursorOnInputField: typeof buf.isCursorOnInputField === 'function' && buf.isCursorOnInputField(),
    hasTextTarget: !!this._insertTarget
  });
  if (mode === 'target') {
    // 頁面上的輸入框（長推文）開著：插進它的游標處。此時底下的畫面是文章／文章
    // 列表，走 send 等於把網址當成列表快捷鍵一個一個按下去。
    this._insertTarget.insert(text);
  } else if (mode === 'send') {
    // 既有的貼上漏斗：列表好讀接管、文章好讀 functionMode 都在裡面處理過了，
    // 不可以繞過去直接 view.conn.send。**不補 Enter**，送不送由使用者決定。
    if (this._core.onPasteDone(text) === false) return disconnectedNow(this._core) ? 'offline' : 'busy';
  } else {
    return this._copyUrls(urls);
  }
  return mode;
};

ImageUploadController.prototype._copyUrls = async function(urls) {
  const ok = await this._core.doCopy(formatInsertText(urls));
  return ok === true ? 'clipboard' : 'copyFailed';
};

// 面板的「插入」鈕：單筆，順便讓使用者知道結果落在哪裡。
ImageUploadController.prototype.insertOne = async function(url) {
  const mode = await this.insertUrls([url]);
  if (mode) this._notify({ type: 'success', mode, urls: [url], failures: [] });
};

ImageUploadController.prototype.copyUrl = function(url) {
  return this._copyAndNotify([url]);
};

ImageUploadController.prototype._copyAndNotify = async function(urls) {
  const mode = await this._copyUrls(urls);
  this._notify({ type: 'success', mode, urls, failures: [] });
};

// 卡片上的「點這裡複製」。結果寫回原來那張卡；失敗卡還留著沒傳成功的，不可以換成提示。
ImageUploadController.prototype.copyNoticeAgain = function() {
  const notice = this._state.notice;
  return notice ? this._copyAndNotify(notice.urls) : Promise.resolve();
};

ImageUploadController.prototype.copyFailedAgain = async function() {
  const card = this._state.failed;
  if (!card) return;
  const mode = await this._copyUrls(card.urls);
  if (this._state.failed === card) this._setState({ failed: { ...card, mode } });
};

// 寫回前一律以 storage 現值為準（readHistory），不拿記憶體裡的快照：_state.history 只在
// 建構與開面板時讀，別的分頁在那之後上傳／刪除的紀錄會被舊快照整份蓋掉。
// 守護 tests/unit/upload_history_cross_tab.test.js。
ImageUploadController.prototype._pushHistory = function(entry) {
  const next = addHistoryEntry(readHistory(), entry);
  writeHistory(next);
  this._setState({ history: next });
};

ImageUploadController.prototype.removeHistory = function(url) {
  const current = readHistory();
  const entry = current.find(function(it) { return it.url === url; });
  const next = removeHistoryEntry(current, url);
  writeHistory(next);
  // 圖床給的刪除連結只存在這份紀錄裡，按錯就拿不回來 ⇒ 留一下可以復原。
  if (entry) this._removed.add(url, entry);
  this._setState({ history: next });
};

ImageUploadController.prototype.clearHistoryAll = function() {
  const current = readHistory();
  clearHistory();
  this._removed.clear();
  // 「復原」只有一個：上一批還能復原時再清一次，兩批併在一起，不然上一批（連同刪除連結）就沒了。
  const prev = this._cleared.list.find(function(r) { return r.key === CLEARED_KEY; });
  if (current.length)
    this._cleared.add(CLEARED_KEY, prev ? restoreHistoryEntries(current, prev.item) : current);
  this._setState({ history: [] });
};

ImageUploadController.prototype.undoRemoveHistory = function(url) {
  const row = this._removed.pick(url);
  if (!row) return;
  this._restoreHistory([row.item]);
  this._removed.drop(url);
};

ImageUploadController.prototype.undoClearHistory = function() {
  const row = this._cleared.pick(CLEARED_KEY);
  if (!row) return;
  this._restoreHistory(row.item);
  this._cleared.drop(CLEARED_KEY);
};

ImageUploadController.prototype._restoreHistory = function(entries) {
  const next = restoreHistoryEntries(readHistory(), entries);
  writeHistory(next);
  this._setState({ history: next });
};

ImageUploadController.prototype._notify = function(notice) {
  if (this._noticeTimer) window.clearTimeout(this._noticeTimer);
  this._noticeTimer = null;
  this._setState({ notice });
  if (isUndelivered(notice.mode)) return;
  const self = this;
  this._noticeTimer = window.setTimeout(function() {
    self._noticeTimer = null;
    self._setState({ notice: null });
  }, NOTICE_MS);
};

ImageUploadController.prototype.dismissNotice = function() {
  if (this._noticeTimer) window.clearTimeout(this._noticeTimer);
  this._noticeTimer = null;
  this._setState({ notice: null });
};

ImageUploadController.prototype.dismissFailed = function() {
  this._setState({ failed: null });
};

ImageUploadController.prototype._setState = function(patch) {
  this._state = { ...this._state, ...patch };
  this._render();
};

// imperative render（與 App.showPasteUnimplemented 同一套）：這層不屬於任何既有的
// React 樹，且由非 React 的 DOM 事件驅動。容器獨立於 #reactAlert——那個被
// ConnectionAlert／PasteShortcutAlert／DeepLinkHandoffAlert 輪流獨占（同一個
// react root cache，互相覆蓋）。
ImageUploadController.prototype._render = function() {
  const container = document.getElementById(CONTAINER_ID);
  if (!container) return;
  const s = this._state;
  if (!s.dragging && !s.uploading && !s.notice && !s.failed && !s.panelOpen) {
    unmountFrom(container);
    return;
  }
  renderInto(
    container,
    createElement(
      MantineRoot,
      null,
      createElement(ImageUploadLayer, { controller: this, state: s })
    )
  );
};
