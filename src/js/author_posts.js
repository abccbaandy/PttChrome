// 「他在這個板的文章」（看名片的框，docs/user-card.md）：用 PTT 自己的搜尋作者（文章列表按 a），結果就停在搜尋結果，按 ← 回完整列表。
// 使用者按了才搜：PTT 把搜尋算進限速。
import { i18n } from './i18n';
import { PAGE_STATE } from './screen_model';
import { HINT_ERROR } from './status_hint';
import { archiveFrame } from './archive_search';
import { submitBlockedHint, submitSearch, submitSerializedSteps } from './article_search';
import { isArticleListLanding } from './list_session';
import { recordFor } from './reading_record';
import { searchListMode } from './search_status';

const KEY_LEFT = '\x1b[D';

const inArticle = (core) => core.buf.pageState === PAGE_STATE.READING;

// 停在搜尋結果（看板的、封存那一年的）。在這裡按 a 是「增加條件」，只會在結果裡再篩。
function isFiltered(rowTexts) {
  return searchListMode(rowTexts) === 'select' || !!(archiveFrame(rowTexts) || {}).searching;
}

// 看得到這顆鈕嗎。文章：站內信、精華區退出去的不是看板的文章列表。
export function canSearchAuthorPosts(core) {
  if (!inArticle(core)) return isArticleListLanding(core.listSession.currentFacts());
  return !!core.view._articleBoard && !core.buf.pagerFromEssence;
}

// 一步一步來，每一步看到預期的列表才往下：文章 ⇒ ← 回列表；停在搜尋結果 ⇒ 再 ← 回完整列表；完整列表 ⇒ 搜尋。
// 回 false＝沒送（已經給過提示）。
export function searchAuthorPosts(core, id) {
  const hint = (text, level) => core.view.flashListHint(text, 5000, level);
  const failed = () => hint(i18n('userCard_postsFailed'), HINT_ERROR);
  const fromArticle = inArticle(core);

  if (!fromArticle && !isFiltered(core.listSession.currentFacts().rowTexts)) {
    const noted = core.searchStatus?.beginSearch('author', id);
    const sent = submitSearch(core, 'author', id, { onDone: () => noted && noted(), onFail: failed });
    if (!sent) hint(submitBlockedHint(core));
    return sent;
  }

  if (fromArticle) {
    if (core.easyReading) core.easyReading._enterFunctionMode();
    for (const s of [core.listSession, core.boardListSession]) if (s) s.beginExternalNavigation();
  }
  const release = () => fromArticle && recordFor(core).releaseExternal();
  const stop = function() {
    release();
    failed();
  };
  const leave = {
    keys: KEY_LEFT,
    kind: 'author-posts-leave',
    fullRepaint: true,
    trustLanding: false,
    expect: (snapshot, facts) => isArticleListLanding(facts) && (fromArticle || !isFiltered(facts.rowTexts)),
    onDone: function() {
      release();
      // 這一步的收尾（放掉線路）做完才接著走。
      setTimeout(() => searchAuthorPosts(core, id), 0);
    },
    onFail: stop,
    onFlushed: stop
  };
  const opts = { kind: 'author-posts', hint: i18n('userCard_postsSearching'), resumeOnLanding: true };
  if (submitSerializedSteps(core, [leave], opts)) return true;
  release();
  hint(submitBlockedHint(core));
  return false;
}
