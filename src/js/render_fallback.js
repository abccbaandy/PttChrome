// 核心畫面這一次畫不出來（正式版）時退一級重畫，docs/feature-isolation.md「核心畫面出錯」。
//
// 畫面加工（標註、合併、卡片、好讀累積）遇到沒想到的內容丟例外時，同一次就退：
//   1. 誰在接管畫面（文章好讀／列表好讀／看板列表平滑捲動）就停掉誰，用原生 24 列再畫一次。
//   2. 還是丟 ⇒ 素色畫法：24 列字元照顏色畫，不跑任何標註／卡片／預覽
//      （ScreenController.renderPlain，仍是 #mainContainer 的唯一寫入者）。
// 入口是 TermView.redraw，notify 的每一幀與直接重畫（改設定、改視窗大小…）都經過它。
// 恢復：第 1 級停掉的功能到重新連線（同 event.js 的停用）；素色到換了別的畫面（retryOnNewScreen）
// 或重新連線。dev／測試是 strict：照樣往外丟。
import { reportIsolatedError, runIsolated } from './event';
import { i18n } from './i18n';
import { listRenderOwnerOf, OWNER_BOARD_LIST } from './list_render_owner';
import { PAGE_STATE } from './screen_model';
import { HINT_ERROR } from './status_hint';

// 這一幀是哪個功能在畫（null ＝原生畫面）。條件與 term_view._paint 的分支一致。
export function takeoverOf(view) {
  const buf = view.buf;
  const core = view.bbscore || {};
  const owner = listRenderOwnerOf(buf);
  const reading = buf.pageState === PAGE_STATE.READING;
  if (owner && !reading && !buf.easyReadingFunctionMode)
    return (owner === OWNER_BOARD_LIST ? core.boardListSession : core.listSession) || null;
  if (
    view.useEasyReadingMode &&
    (buf.easyReadingFunctionMode ||
      reading ||
      (buf.settledPageState === PAGE_STATE.READING && !!(buf.pageLines && buf.pageLines.length)))
  )
    return core.easyReading || null;
  return null;
}

function repaint(view) {
  try {
    // 丟例外的那次已經把髒列旗標清掉了 ⇒ 重畫一定要整頁。
    view.buf.lineChangeds.fill(true);
    view._paint(true);
    return true;
  } catch (err) {
    reportIsolatedError('render', err);
    return false;
  }
}

function pause(feature, err) {
  if (feature && feature.pauseAfterError) runIsolated('render:pause', () => feature.pauseAfterError(err));
}

// setPageState 壞掉的那一幀（TermBuf.notify）。
export function releaseTakeover(view, err) {
  pause(takeoverOf(view), err);
}

// 現在是哪個畫面：同一篇文章翻頁、同一個列表移游標都算同一個。列表與選單多看標題列；
// 其他狀態（編輯器、輸入中…）第 0 列是內容，不看。
function screenKey(view) {
  const buf = view.buf;
  switch (buf.pageState) {
    case PAGE_STATE.READING:
      return ['article', view._articleAuthor, view._articleBoard, view._articleTitle].join('|');
    case PAGE_STATE.MENU:
    case PAGE_STATE.LIST:
      return buf.pageState + '|' + buf.getRowText(0, 0, buf.cols).trim();
    default:
      return String(buf.pageState);
  }
}

function enterPlain(view) {
  const core = view.bbscore || {};
  // 先立旗標：下面停用時觸發的重畫就直接走素色。
  view._plainRender = true;
  view._plainScreen = runIsolated('render:screen', () => screenKey(view));
  // 素色只畫 server 的 24 列，三種接管都不能在這時接手（畫面與它們的座標對不起來）。它們自己沒出錯
  // ⇒ 只是暫停，離開素色就恢復；真的出錯的那個已經停用，不在這裡面。
  view._plainPaused = [core.easyReading, core.listSession, core.boardListSession].filter(
    (f) => f && f.pauseForPlain && runIsolated('render:pause', () => f.pauseForPlain())
  );
  repaint(view);
  // 換了畫面還是壞：提示過就不再講。
  if (view._plainHinted) return;
  view._plainHinted = true;
  runIsolated('render:hint', () => view.flashListHint(i18n('renderFallbackPlain'), 6000, HINT_ERROR));
}

// 回到一般畫法（還沒重畫）。
export function leavePlain(view) {
  view._plainRender = false;
  for (const f of view._plainPaused || []) runIsolated('render:resume', () => f.resumeFromPlain());
  view._plainPaused = null;
  view.buf.lineChangeds.fill(true);
}

// 素色中，畫面靜止下來（TermBuf 的 settle）：換到別的畫面了 ⇒ 一般畫法再試一次，還是壞就同一次
// 退回素色、記住這個畫面。同一個畫面不重試（不然每次靜止都整頁重建、選取被清掉）。
export function retryOnNewScreen(view) {
  runIsolated('render:retry', () => {
    if (screenKey(view) === view._plainScreen) return;
    leavePlain(view);
    view.redraw(true);
    if (view._plainRender) return;
    view._plainHinted = false;
    view.updateCursorPos();
  });
}

// TermView.redraw 的本體。停用會自己觸發 notify → 再進來一次：那一次只畫、不再往下退，
// 由外層決定下一步（不遞迴）。
export function redrawWithFallback(view, force) {
  try {
    view._paint(force);
    return;
  } catch (err) {
    reportIsolatedError('render', err); // strict 在這裡丟出去
    if (view._renderRecovering) return;
    if (view._plainRender) {
      // 連素色都畫不出來：下一幀整頁再試。
      view.buf.lineChangeds.fill(true);
      return;
    }
    view._renderRecovering = true;
    try {
      const feature = takeoverOf(view);
      if (feature) {
        pause(feature, err);
        if (repaint(view)) return;
      }
      enterPlain(view);
    } finally {
      view._renderRecovering = false;
    }
  }
}
