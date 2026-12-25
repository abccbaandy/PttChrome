// 核心畫面這一幀畫不出來（正式版）時退一級重畫，docs/feature-isolation.md「核心畫面出錯」。
//
// TermBuf.notify 先 view.update() 再把 changed 歸零、派發 viewUpdate、更新游標。畫面加工（標註、
// 合併、卡片、好讀累積）遇到沒想到的內容丟例外時，以前整串中斷：畫面凍在上一幀，之後每一幀照樣丟。
// 現在同一幀就退：
//   1. 誰在接管這一幀（文章好讀／列表好讀／看板列表平滑捲動）就停掉誰，用原生 24 列再畫一次。
//   2. 還是丟 ⇒ 素色畫法：24 列字元照顏色畫，不跑任何標註／卡片／預覽
//      （ScreenController.renderPlain，仍是 #mainContainer 的唯一寫入者）。
// 停掉的功能與素色畫法都維持到重新連線（App.onConnect）。dev／測試是 strict：照樣往外丟。
import { reportIsolatedError, runIsolated } from './event';
import { i18n } from './i18n';
import { listRenderOwnerOf, OWNER_BOARD_LIST } from './list_render_owner';
import { PAGE_STATE } from './screen_model';
import { HINT_ERROR } from './status_hint';

// 這一幀是哪個功能在畫（null ＝原生畫面）。條件與 term_view.redraw 的分支一致。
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
    // 丟例外的那次 redraw 已經把髒列旗標清掉了 ⇒ 重畫一定要整頁。
    view.buf.lineChangeds.fill(true);
    view.redraw(true);
    return true;
  } catch (err) {
    reportIsolatedError('render', err);
    return false;
  }
}

function pause(feature, err) {
  if (feature && feature.pauseAfterError) runIsolated('render:pause', () => feature.pauseAfterError(err));
}

function enterPlain(view, err) {
  const core = view.bbscore || {};
  // 先立旗標：下面停用時觸發的重畫就直接走素色。
  view._plainRender = true;
  // 素色只畫 server 的 24 列，三種接管在這條連線上都不能再接手（畫面與它們的座標對不起來）。
  pause(core.easyReading, err);
  pause(core.listSession, err);
  pause(core.boardListSession, err);
  repaint(view);
  view.flashListHint(i18n('renderFallbackPlain'), 6000, HINT_ERROR);
}

// TermView.update 的本體。停用會自己觸發 notify → 再進來一次：那一次只畫、不再往下退，
// 由外層決定下一步（不遞迴）。
export function updateWithFallback(view) {
  try {
    view.redraw(false);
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
      enterPlain(view, err);
    } finally {
      view._renderRecovering = false;
    }
  }
}
