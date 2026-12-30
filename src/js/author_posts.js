// 「他在這個板的文章」（看名片的框，docs/user-card.md）：用 PTT 自己的搜尋作者（文章列表按 a），結果就停在搜尋結果，按 ← 回完整列表。
// 使用者按了才搜：PTT 把搜尋算進限速。
import { i18n } from './i18n';
import { PAGE_STATE } from './screen_model';
import { HINT_ERROR } from './status_hint';
import { submitBlockedHint, submitSearch, submitSerializedSteps } from './article_search';
import { isArticleListLanding } from './list_session';
import { recordFor } from './reading_record';
import { searchListMode } from './search_status';

const KEY_LEFT = '\x1b[D';

const inArticle = (core) => core.buf.pageState === PAGE_STATE.READING;

// 停在完整列表的子模式（搜尋結果、文摘）嗎：在搜尋結果按 a 是「增加條件」，只會在結果裡再篩；← 只離開子模式。
// 封存那一年的列表本身就是完整列表，在裡面搜尋過才算。
function isSubList(rowTexts, mode) {
  const row0 = (rowTexts || [])[0] || '';
  if (/\s\d{4} 年的封存文章\s/.test(row0)) return /系列《[^》]*》\s*$/.test(row0);
  return /^(select|digest)$/.test(mode || searchListMode(rowTexts) || '');
}

// 列表好讀在背景補頁時，PTT 那邊的底列可能正開著「跳至第幾項」⇒ 模式問列表 session，不看底列。
function onSubList(ls) {
  return isSubList(ls.currentFacts().rowTexts, ls.overlayTripReady() ? ls.readingPosition().mode : null);
}

// 從這篇文章退得到看板的文章列表嗎：站內信、精華區不行。
export function articleHasBoardList(core) {
  return !!core.view._articleBoard && !core.buf.pagerFromEssence;
}

// 一步一步來，每一步看到預期的列表才往下：文章 ⇒ ← 回列表；停在搜尋結果或文摘 ⇒ 再 ← 回完整列表；完整列表 ⇒ 搜尋。
// 回 false＝沒送（已經給過提示）。
export function searchAuthorPosts(core, id) {
  const hint = (text, level) => core.view.flashListHint(text, 5000, level);
  const failed = () => hint(i18n('userCard_postsFailed'), HINT_ERROR);
  const fromArticle = inArticle(core);

  if (!fromArticle && !onSubList(core.listSession)) {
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
    expect: (snapshot, facts) => isArticleListLanding(facts) && (fromArticle || !isSubList(facts.rowTexts)),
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
