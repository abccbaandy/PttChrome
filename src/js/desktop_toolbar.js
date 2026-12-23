// 電腦版工具列（pref enableDesktopToolbar，預設開）：終端機右邊的空白放一欄按鈕，把右鍵選單裡
// 「跟滑鼠點在哪無關、一下就做完」的項目擺出來。設計見 docs/desktop-toolbar.md —— 改這支之前先讀它。
//
// 這支只管三件事：用哪種呈現（toolbarPresentation）、放哪裡（columnGeometry）、什麼時候重算。
// **有哪些項目、按了做什麼不在這裡**：由 ContextMenu 經 setSource 給（與右鍵選單同一份判定與處理
// 函式），這裡只轉手 ⇒ 右側直欄（components/DesktopToolbar）與其他呈現都讀 state、按下都叫 run()。

import { readEffectivePrefs } from './pref_storage';
import { serializedOpHint } from './serialized_op_gate';

export const DESKTOP_TOOLBAR_ID = 'desktopToolbar';
// 右側空白的分級（px）。
export const TOOLBAR_WIDE_PX = 76;
export const TOOLBAR_NARROW_PX = 32;
// 直欄自己的寬度（外框在內）。
export const TOOLBAR_COLUMN_WIDTH = Object.freeze({ wide: 64, narrow: 30 });
// 忙碌中沒換的項目，結束時不一定有下一幀 ⇒ 隔這麼久再看一次。
export const BUSY_RETRY_MS = 500;
const TOP_GAP = 8;
// 水球收件匣的鈴鐺（MessageInbox.css：right 8、top 8、36×36）佔的範圍，外加 4px 間距。
const BELL_SPAN = 8 + 36 + 4;

// 首頁儀表板的捲軸貼視窗右緣，直欄疊在它上面 ⇒ 讓開這麼多（Windows 傳統捲軸 17px，取最寬的）。
const HOME_SCROLLBAR_PX = 17;

// 直欄，或收進「⋯」時的面板（main.css 的 data-toolbar：面板會自己捲，滾輪不可以變成翻頁）。
export function isDesktopToolbarTarget(el) {
  return !!(
    el &&
    typeof el.closest === 'function' &&
    el.closest('#' + DESKTOP_TOOLBAR_ID + ', .floatTools[data-toolbar] .floatTools__panel')
  );
}

// 「分享」展開三種格式時什麼時候收（直欄、「⋯」、側欄同一套）：點外面收起（不吞那一下）；
// Esc 只收這個、不送進 PTT，其他鍵收起並照常送。回傳解除函式。
export function dismissWatch(isInside, close) {
  const onDown = (e) => {
    if (!isInside(e.target)) close();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
    }
    close();
  };
  document.addEventListener('mousedown', onDown, true);
  window.addEventListener('keydown', onKey, true);
  return () => {
    document.removeEventListener('mousedown', onDown, true);
    window.removeEventListener('keydown', onKey, true);
  };
}

// 這一刻用哪種呈現（純函式）：
//   wide   右側直欄，圖示＋短字        narrow 右側直欄，只有圖示
//   dot    空白放不下一欄，收進「⋯」   off    不出現
// sideSpace：終端機右邊的空白（px；null＝量不到）。sidePanel：文章工具側欄展開著，右邊已經有一欄。
export function toolbarPresentation(input) {
  const o = input || {};
  if (!o.enabled || o.mobile || o.sideSpace == null || o.sidePanel) return 'off';
  if (o.sideSpace >= TOOLBAR_WIDE_PX) return 'wide';
  if (o.sideSpace >= TOOLBAR_NARROW_PX) return 'narrow';
  return 'dot';
}

// 直欄的位置（視窗座標）：在空白裡置中、不越過終端機右緣；鈴鐺在而且會疊到就從它下面開始。
// home：首頁儀表板開著（蓋滿視窗，終端機看不到）⇒ 讓開它的捲軸，可以越過終端機右緣。
export function columnGeometry(input) {
  const { mode, termTop, termRight, innerWidth, bell, home } = input;
  const width = TOOLBAR_COLUMN_WIDTH[mode];
  if (!width) return { left: 0, top: 0, width: 0 };
  const centered = Math.max(Math.ceil(termRight), Math.floor(termRight + (innerWidth - termRight - width) / 2));
  const left = home ? Math.min(centered, innerWidth - HOME_SCROLLBAR_PX - width) : centered;
  const top = Math.max(0, Math.round(termTop)) + TOP_GAP;
  const hitsBell = !!bell && left + width > innerWidth - BELL_SPAN;
  return { left: left, top: hitsBell ? Math.max(top, BELL_SPAN) : top, width: width };
}

const HIDDEN = Object.freeze({ mode: 'off', sidePanel: false, left: 0, top: 0, width: 0, groups: [] });

export function DesktopToolbar(core) {
  this._core = core;
  this._listeners = new Set();
  this._source = null;
  this._state = HIDDEN;
  this._sig = '';
  this._retry = null;
  const self = this;
  const refresh = () => self.refresh();
  // 故障停用（docs/feature-isolation.md）：收起工具列；其他入口都經 refresh，那裡再擋一次。
  this._onSettle = refresh;
  if (core.buf && core.buf.addEventListener)
    core.buf.addEventListener('screenSettled', this._onSettle, {
      feature: 'enableDesktopToolbar',
      disable: () => self._set(HIDDEN)
    });
  if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('resize', refresh);
  // 改字級、改終端機大小不經 resize ⇒ 直接看終端機的框。
  const main = core.view && core.view.mainDisplay;
  if (typeof ResizeObserver === 'function' && typeof Element !== 'undefined' && main instanceof Element)
    new ResizeObserver(refresh).observe(main);
  // 側欄展開／收起、收進或移出稍後閱讀、鈴鐺出現、首頁收起都不伴隨新的一幀。
  [core.articleTools, core.recentArticles, core.messageInbox, core.homeDashboard].forEach(function(f) {
    if (f && typeof f.onChange === 'function') f.onChange(refresh);
  });
}

DesktopToolbar.prototype = {
  // { mode, sidePanel, left, top, width, groups }；groups＝[畫面項目[], 共用組[]]（空的組不列，
  // 形狀見 components/DesktopToolbar/toolbar_items.js）。sidePanel＝mode 是 off 只因為側欄展開著
  // （項目照給）。
  get state() {
    return this._state;
  },

  onChange: function(fn) {
    this._listeners.add(fn);
    fn(this._state);
    return () => this._listeners.delete(fn);
  },

  // source：{ query(): groups, run(key, sub) }（ContextMenu 給）。回傳解除函式。
  // 手機模式的切換在這裡才訂：App 建構子建週邊功能時，那份訂閱清單還不存在。
  setSource: function(source) {
    this._source = source;
    const off = typeof this._core.onMobileChange === 'function' ? this._core.onMobileChange(() => this.refresh()) : null;
    this.refresh();
    return () => {
      if (off) off();
      if (this._source === source) this._source = null;
    };
  },

  // 按下一項。sub＝小選單裡選的那個（「分享」的格式）。
  run: function(key, sub) {
    if (this._source) this._source.run(key, sub);
  },

  _set: function(patch) {
    const next = Object.assign({}, this._state, patch);
    const sig = JSON.stringify(next);
    if (sig === this._sig) return;
    this._sig = sig;
    this._state = next;
    this._listeners.forEach((fn) => fn(next));
  },

  _disabled: function() {
    const buf = this._core.buf;
    return !!(buf && buf.isListenerDisabled && buf.isListenerDisabled(this._onSettle));
  },

  // 替使用者送多步序列的途中（稍後閱讀按 Q、設為全部已讀、開文…）畫面會短暫變成別的樣子：項目
  // 先不換，不然按鈕在滑鼠底下往上遞補，第二下就按到別顆。
  _busy: function() {
    const core = this._core;
    if (!core.conn || !core.conn.isConnected) return false;
    return !!serializedOpHint(core) || !!(core.buf && core.buf.listRenderMode === 'frozen');
  },

  _groups: function() {
    if (!this._state.groups.length || !this._busy()) return this._source.query();
    this._retry = setTimeout(() => this.refresh(), BUSY_RETRY_MS);
    return this._state.groups;
  },

  refresh: function() {
    clearTimeout(this._retry);
    if (this._disabled()) return this._set(HIDDEN);
    const core = this._core;
    const main = core.view && core.view.mainDisplay;
    const rect = main && typeof main.getBoundingClientRect === 'function' ? main.getBoundingClientRect() : null;
    const measured = !!rect && rect.width > 0;
    const enabled = !!readEffectivePrefs().enableDesktopToolbar;
    const tools = core.articleTools && core.articleTools.state;
    const facts = {
      enabled: enabled,
      mobile: !!core.mobile,
      sideSpace: measured ? window.innerWidth - rect.right : null,
      sidePanel: !!(tools && tools.visible && !tools.collapsed)
    };
    const mode = toolbarPresentation(facts);
    const sidePanel = facts.sidePanel && enabled && !facts.mobile;
    if (!this._source || (mode === 'off' && !sidePanel)) return this._set(HIDDEN);
    const inbox = core.messageInbox && core.messageInbox.state;
    this._set(
      Object.assign(
        {
          mode: mode,
          sidePanel: sidePanel,
          groups: this._groups()
        },
        columnGeometry({
          mode: mode,
          termTop: measured ? rect.top : 0,
          termRight: measured ? rect.right : 0,
          innerWidth: window.innerWidth,
          bell: !!(inbox && inbox.items && inbox.items.length),
          home: !!(core.homeDashboard && core.homeDashboard.state && core.homeDashboard.state.visible)
        })
      )
    );
  }
};

export default DesktopToolbar;
