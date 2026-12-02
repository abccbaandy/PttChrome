// 手機底部工具列第 4 格「到底」⇄「到頂」（pref mobileToolbarEndToTop，預設開；docs/mobile.md
// 「底部導覽」）。已經在底部時「到底」按下去沒有任何反應（死鍵），這時同一格換成「到頂」：
// 跟點 App Bar 標題同一條路（app_bar_scroll_top.scrollContentToTop），**一個 byte 都不送**，
// 只在本地捲回已載入部分的頂端；列表捲到頂之後照平常往上捲的規則補頁。
//
// 兩層判準，缺一不可（認不出 ⇒ 照舊「到底」送 End）：
//   1. 內容已經到尾（endReachedFromCore，不讀 DOM，算進工具列 context）：
//        'main'：好讀文章已讀到文末（同「下一篇」卡片的判準 easyArticleReadToEnd）；
//                或存到本機的唯讀頁（內容全在本機）。
//        'list'：列表好讀緩衝已補到板尾（ListSession.tailLoaded）。
//      「到底」在文章裡是 pager End（還沒載完時要讓 PTT 吐出後面幾頁）、在列表是跳到板尾 ⇒
//      只看 scrollTop 不夠，沒讀完／沒補到板尾時「捲到底」不代表 End 沒事做。
//   2. 那個捲動容器真的捲到底、而且離開過頂端（endSlotMode，讀版面）：內容一屏放得下時
//      到頂也沒得捲，維持原樣。
import { screenOf, SCREEN_KIND } from './screen_model';

// 捲動位置的容差（px）：非整數 DPR 下 scrollTop 量化到裝置像素，差一點點也算到底。
export const END_TO_TOP_EPS_PX = 2;

// 好讀文章已讀到文末：文章（不是推文實況：實況的文末一直在長）、好讀開著、不在功能模式、
// 不是反向讀取（End 落地是 100%，但中段還沒讀）、狀態列到過 100%、緩衝有內容。
export function easyArticleReadToEnd(core) {
  const er = core && core.easyReading;
  const buf = core && core.buf;
  return !!(
    buf &&
    screenOf(buf).kind === SCREEN_KIND.ARTICLE &&
    er &&
    er._enabled &&
    !er._functionMode &&
    !er._reverse &&
    er.easyReadingReachedPageEnd &&
    (buf.pageLines || []).length
  );
}

// 工具列 context 的 endReached：null｜'main'｜'list'（哪一個捲動容器的內容已經到尾）。
// ctx：toolbarContextFromFacts 算好的那份（只有 end 格能用時才看）。
export function endReachedFromCore(core, ctx) {
  if (!ctx || !ctx.end || !core) return null;
  if (core.view && core.view._staticRows) return 'main';
  const ls = core.listSession;
  if (ls && typeof ls.tailLoaded === 'function' && ls.tailLoaded()) return 'list';
  if (easyArticleReadToEnd(core)) return 'main';
  return null;
}

// 純函式：這一刻第 4 格是「到底」還是「到頂」。
//   enabled：pref；endReached：context 的 endReached；
//   pos：{ top, bottomGap }｜null —— top＝離頂端多遠、bottomGap＝離底部多遠（px）。
export function endSlotMode(enabled, endReached, pos) {
  if (!enabled || !endReached || !pos) return 'end';
  if (!(pos.top >= 1)) return 'end';
  return pos.bottomGap <= END_TO_TOP_EPS_PX ? 'top' : 'end';
}

// 量 endReached 指的那個捲動容器（不在 DOM 上 ⇒ null）。
export function scrollPosFor(view, endReached) {
  if (!view) return null;
  if (endReached === 'list') {
    const screen = view.componentScreen;
    if (!screen || !screen.hasListViewport || !screen.hasListViewport()) return null;
    return screen.getListScrollPos();
  }
  if (endReached === 'main') {
    const disp = view.mainDisplay;
    if (!disp || !disp.isConnected) return null;
    return { top: disp.scrollTop, bottomGap: disp.scrollHeight - disp.clientHeight - disp.scrollTop };
  }
  return null;
}
