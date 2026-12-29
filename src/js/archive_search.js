// 在封存文章裡「往前一年找」：同樣的條件，換到更早一年再搜一次（docs/article-search.md「封存文章」）。
//
// upstream mbbsd/bbs.c#enter_archive：看板按 Tab ⇒ 年份清單（新到舊，游標記得剛才那一年）⇒ ⏎ ⇒ 那一年的
// 列表。每一年各自是一份列表，搜尋只找那一年。走法（畫面序列見 tools/ptt-src-screens 場景 archive_search）：
//   ← 離開搜尋 → ← 回年份清單 → ↓ 到更早一年 → ⏎ → 照原本的條件再搜一次。
//
// 規則：
//   - **按一次只換一年**：不自動一年一年找下去（PTT 會把連續搜尋算進限速）。
//   - 每一步都看到預期的畫面才送下一個鍵；不對就停在那裡、說一聲，人留在 PTT 原本的畫面。
//   - 最舊那一年再按 ↓，PTT 一個 byte 都不回 ⇒ 送之前先看下面還有沒有，沒有就不送。
//   - 那一年沒有符合的 ⇒ 關掉 PTT 的訊息、停在那一年的列表，由搜尋狀態列說「那年沒有」。
import { i18n } from './i18n';
import { beginInFlight, buildSearchSteps, endInFlight, submitBlockedHint, submitSerializedSteps } from './article_search';
import { footerCaption, isArchiveListFooter, isArchiveYearsScreen } from './screen_captions';
import { parseVmsgText } from './push_screen';
import { recordFor } from './reading_record';
import { KEY_DISMISS } from './screen_dismiss';
import { HINT_ERROR } from './status_hint';

export const ARCHIVE_SEARCH_FLAG = 'archiveSearchInFlight';

const KEY_LEFT = '\x1b[D';
const KEY_DOWN = '\x1b[B';
const KEY_TAB = '\t';
const YEARS_FIRST_ROW = 3; // 標題、說明、欄位標題各一列（archive_year_header）

const lastRow = (t) => t[t.length - 1] || '';

// 那一年的列表：{ year, searching }；不是 ⇒ null。searching＝停在搜尋結果（標題列右段「系列《板》」）。
export function archiveFrame(rowTexts) {
  const t = rowTexts || [];
  if (!isArchiveListFooter(lastRow(t))) return null;
  const m = /\s(\d{4}) 年的封存文章\s/.exec(t[0] || '');
  if (!m) return null;
  return { year: Number(m[1]), searching: /系列《[^》]*》\s*$/.test(t[0]) };
}

// 年份清單這一頁：{ board, years: [{ row, year }], more }；不是年份清單 ⇒ null。
// 「文摘」那一項沒有年份，不算。more＝這一頁排滿了，後面可能還有。
export function archiveYears(rowTexts) {
  const t = rowTexts || [];
  if (!isArchiveYearsScreen(t[0], lastRow(t))) return null;
  const years = [];
  let more = true;
  for (let r = YEARS_FIRST_ROW; r < t.length - 1; ++r) {
    const m = /^>?\s+(\d{4})\s+\d+\s*$/.exec(t[r] || '');
    if (m) years.push({ row: r, year: Number(m[1]) });
    else if (r < t.length - 2 && !(t[r] || '').trim()) more = false; // 底列上面本來就空一列（footer_lines 2）
  }
  const b = /文摘與已封存文章\s+(\S+)/.exec(t[0]);
  return { board: b ? b[1] : null, years: years, more: more };
}

// 年份清單上，從游標到「比 year 更早的那一年」要按幾次 ↓。
//   { down, year }；year 為 null＝那一年在下一頁，按過去才知道。沒有更早的（或認不出）⇒ null。
export function stepsToOlder(rowTexts, curY, year) {
  const list = archiveYears(rowTexts);
  if (!list || !list.years.length) return null;
  const next = list.years.find((y) => y.year < year);
  if (next) return next.row > curY ? { down: next.row - curY, year: next.year } : null;
  const last = list.years[list.years.length - 1];
  return list.more && last.row >= curY ? { down: last.row - curY + 1, year: null } : null;
}

function isMiss(rowTexts) {
  return /找不到符合條件的文章/.test(parseVmsgText(lastRow(rowTexts || [])) || '');
}

// 送出。from：{ year, searching }（archiveFrame）；conds：[{ kind, text }]，照原本加的順序。
// cb.onTarget(year)：知道要去哪一年了。cb.onEnd({ outcome, year })，一定會叫一次：
//   'hits' 停在那一年的搜尋結果、'miss' 那一年沒有（停在那一年的列表）、
//   'none' 沒有更早的（停在年份清單）、'fail' 中途停手。
// 回 false＝沒送（已經給過提示，onEnd 不會叫）。
export function searchOlderYear(core, from, conds, cb) {
  const c = cb || {};
  const hint = i18n('archiveSearch_busy');
  const steps = [];
  let target = null;
  let bm = null;
  let ended = false;
  const finish = function(outcome) {
    if (ended) return;
    ended = true;
    endInFlight(core, ARCHIVE_SEARCH_FLAG);
    if (bm) recordFor(core).end(bm, outcome === 'fail' ? 'fail' : 'done');
    if (c.onEnd) c.onEnd({ outcome: outcome, year: target });
  };
  const onFail = function() {
    const view = core.view;
    if (view && view.flashListHint) view.flashListHint(i18n('archiveSearch_failed'), 5000, HINT_ERROR);
    finish('fail');
  };
  // 序列邊走邊長（同 unread_jump）：下一步在前一步的 onDone 裡才排。第一步的 onDone 會先放掉線路 ⇒ 接續時重新拿。
  const push = function(step, next) {
    if (steps.length) beginInFlight(core, ARCHIVE_SEARCH_FLAG, hint);
    let seen = null;
    const expect = step.expect;
    const own = step.onDone;
    steps.push(
      Object.assign({}, step, {
        expect: function(snap, facts) {
          if (!expect(snap, facts)) return false;
          seen = facts;
          return true;
        },
        onDone: function() {
          if (own) own();
          next(seen);
        },
        onFail: onFail,
        onFlushed: function() {
          finish('fail');
        }
      })
    );
  };
  const go = function(keys, accept, next) {
    push({ keys: keys, kind: 'archive-year', fullRepaint: true, trustLanding: false, expect: (snap, f) => accept(f) }, next);
  };

  const onTargetList = (f) => {
    const a = archiveFrame(f.rowTexts);
    return !!a && !a.searching && a.year === target;
  };
  // 這一年的列表已經開好：第 i 個條件。步驟表會自己增減（推噓數要不要先換）⇒ 一步一步拿。
  const search = function(i) {
    const built = buildSearchSteps(conds[i].kind, conds[i].text);
    if (!built) return onFail();
    const feed = function(j) {
      const step = built[j];
      const submit = step.kind === 'search-submit';
      push(
        submit
          ? Object.assign({}, step, {
              // 結果或「找不到」整個畫出來才算數。
              expect: function(snap, f) {
                const a = archiveFrame(f.rowTexts);
                return step.expect(snap, f) && (isMiss(f.rowTexts) || !!(a && a.searching && a.year === target));
              }
            })
          : step,
        function(f) {
          if (!submit) return feed(j + 1);
          if (isMiss(f.rowTexts)) return missed();
          if (i + 1 < conds.length) return search(i + 1);
          finish('hits');
        }
      );
    };
    feed(0);
  };
  // 第一個條件就沒有 ⇒ 關掉訊息就是那一年的列表；加到後面的條件才沒有 ⇒ 還停在前一次的結果，再離開一次。
  const missed = function() {
    go(
      KEY_DISMISS,
      (f) => (archiveFrame(f.rowTexts) || {}).year === target,
      function(f) {
        if (!archiveFrame(f.rowTexts).searching) return finish('miss');
        go(KEY_LEFT, onTargetList, () => finish('miss'));
      }
    );
  };
  const onYears = function(f) {
    const to = stepsToOlder(f.rowTexts, f.curY, from.year);
    if (!to) {
      if (core.view && core.view.flashListHint)
        core.view.flashListHint(i18n('archiveSearch_none').replace('{year}', String(from.year)), 5000);
      return finish('none');
    }
    const yearAtCursor = (g) => {
      const list = archiveYears(g.rowTexts);
      const at = list && list.years.find((y) => y.row === g.curY);
      return at ? at.year : null;
    };
    go(
      KEY_DOWN.repeat(to.down),
      function(g) {
        const y = yearAtCursor(g);
        return y != null && (to.year == null ? y < from.year : y === to.year);
      },
      function(g) {
        target = yearAtCursor(g);
        if (c.onTarget) c.onTarget(target);
        go('\r', onTargetList, () => search(0));
      }
    );
  };
  const isYears = (f) => !!archiveYears(f.rowTexts);
  // 從文章代碼直接開到那一年的（bbs.c#enter_archive_at）：← 回的是看板的列表，再按 Tab 才是年份清單。
  const isBoardList = (f) => footerCaption(lastRow(f.rowTexts)) === '文章列表';
  const toYears = function() {
    go(KEY_LEFT, (f) => isYears(f) || isBoardList(f), function(f) {
      if (isYears(f)) onYears(f);
      else go(KEY_TAB, isYears, onYears);
    });
  };
  if (from.searching) go(KEY_LEFT, (f) => {
    const a = archiveFrame(f.rowTexts);
    return !!a && !a.searching && a.year === from.year;
  }, toYears);
  else toYears();

  bm = recordFor(core).begin('archive-search');
  if (submitSerializedSteps(core, steps, { kind: 'archive-search', flag: ARCHIVE_SEARCH_FLAG, hint: hint, resumeOnLanding: true }))
    return true;
  if (bm) recordFor(core).end(bm, 'fail');
  if (core.view && core.view.flashListHint) core.view.flashListHint(submitBlockedHint(core), 3000);
  return false;
}
