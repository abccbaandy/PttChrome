import {
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
} from "react";
import { i18n } from "../../js/i18n";
import { HOME_DASHBOARD_ID } from "../../js/home_dashboard";
import { readEffectivePrefs } from "../../js/pref_storage";
import { recentKey } from "../../js/recent_articles";
import { RemovedRows, mergeRemovedRows } from "../../js/removed_rows";
import { WHATS_NEW_PREVIEW } from "../../js/whats_new";
import { settingKeyFor } from "../../js/whats_new_settings";
import "./HomeDashboard.css";

// 首頁儀表板的外殼（邏輯與送鍵在 js/home_dashboard.js，設計見 docs/home-dashboard.md）。
// 狀態只從 pttchrome.homeDashboard.onChange 來，這裡照畫。
//
// 事件規則同 AidBackButton／MobileToolbar：mousedown preventDefault（不搶 #t 焦點 ⇒
// 打字照常送 PTT）、mousedown／mouseup／click stopPropagation（App 的滑鼠入口在 window）。
// 滾輪由 App._onUploadLayer 放過（它認 #homeDashboard），面板自己捲。
// 捲動位置屬於閱讀紀錄（home 紀錄）：每次畫完交給 applyPendingViewport 套用待還原錨。
const keepFocus = (e) => {
  e.preventDefault();
  e.stopPropagation();
};
const swallow = (e) => {
  e.stopPropagation();
};

const fmt = (key, vars) =>
  String(i18n(key) || "").replace(/\{(\w+)\}/g, (m, k) =>
    vars && vars[k] != null ? String(vars[k]) : m,
  );

const clock = (t) => {
  const d = new Date(t);
  const p = (n) => String(n).padStart(2, "0");
  return p(d.getHours()) + ":" + p(d.getMinutes());
};

function Button({ className, onClick, children, ...rest }) {
  return (
    <button
      type="button"
      className={"homeButton " + (className || "")}
      onMouseDown={keepFocus}
      onMouseUp={swallow}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      {...rest}
    >
      {children}
    </button>
  );
}

// 儀表板的文章三區收起時各列幾篇（超過的按「看全部」原地展開）。
export const HOME_ARTICLE_LIMIT = 8;

// 剛按 ✕ 的那幾筆（js/removed_rows.js）：每一區一份，儀表板卸載就放掉。
function useRemovedRows() {
  const [, bump] = useReducer((n) => n + 1, 0);
  const [rows] = useState(() => new RemovedRows());
  useEffect(() => {
    rows.onChange = bump;
    return () => {
      rows.onChange = () => {};
      rows.clear();
    };
  }, [rows]);
  return rows;
}

// 移除後原地換成這一列（跟文章列同高，下面的列不往上跳）。
function RemovedRow({ id, title, onUndo }) {
  return (
    <div className="homeArticleRow">
      <div className="homeArticleRemoved" data-home-removed={id}>
        <span className="homeArticleRemovedText">
          {fmt("removedRow", { title })}
        </span>
        <Button className="homeArticleUndo" onClick={onUndo}>
          {i18n("undo")}
        </Button>
      </div>
    </div>
  );
}

const titleOf = (e) => e.title || "#" + e.aid;
const NO_ROWS = [];

// 文章三區共用的外框：標題＋總篇數、清單、超過 HOME_ARTICLE_LIMIT 時的「看全部」／「收起」。
// 篇數只算還在的；要不要有那顆按鈕看畫出來的列（含剛移除、等復原的）⇒ 9 篇移除 1 篇時，
// 按鈕跟那一列一起留到收掉，等的期間版面不動。
function ArticleGroup({
  titleKey,
  source,
  rows,
  expanded,
  onToggle,
  renderRow,
  headAction,
}) {
  const headRef = useRef(null);
  const wasExpanded = useRef(expanded);
  // 收起後標題在視窗上面（剛才捲在長清單中段）⇒ 捲回看得到標題；看得到就不動。
  useLayoutEffect(() => {
    if (wasExpanded.current && !expanded)
      headRef.current.scrollIntoView({ block: "nearest" });
    wasExpanded.current = expanded;
  }, [expanded]);
  const total = rows.filter((r) => !r.removed).length;
  return (
    <section className="homeSection">
      <div className="homeSectionHead" ref={headRef}>
        <h3>{i18n(titleKey)}</h3>
        <span className="homeArticleCount" data-home-article-count={source}>
          {fmt("home_articleCount", { n: total })}
        </span>
        {headAction}
      </div>
      <div className="homeArticles" data-home-articles={source}>
        {(expanded ? rows : rows.slice(0, HOME_ARTICLE_LIMIT)).map(renderRow)}
      </div>
      {rows.length > HOME_ARTICLE_LIMIT && (
        <Button
          className="homeShowAll"
          data-home-show-all={source}
          aria-expanded={expanded}
          onClick={() => onToggle(source)}
        >
          {expanded
            ? i18n("home_collapseArticles")
            : fmt("home_showAllArticles", { n: total })}
        </Button>
      )}
    </section>
  );
}

// 最近讀過／稍後再讀（P34，js/recent_articles.js）的一區。點一列 ＝ deep link 開回那篇；
// 稍後再讀的每一列多一顆 ✕（只移出清單，不送鍵）。
function ArticleSection({
  titleKey,
  list,
  source,
  recent,
  onFail,
  removed,
  expanded,
  onToggle,
  headAction,
}) {
  const keyOf = (e) => recentKey(e.board, e.aid);
  const rows = mergeRemovedRows(
    list,
    removed ? removed.list : NO_ROWS,
    keyOf,
    (e) => e.at,
  );
  if (!rows.length) return null;
  const undo = (key) => {
    const row = removed.pick(key);
    if (!row) return;
    recent.restoreLater(row.item);
    removed.drop(key);
  };
  return (
    <ArticleGroup
      titleKey={titleKey}
      source={source}
      rows={rows}
      expanded={!!expanded[source]}
      onToggle={onToggle}
      headAction={headAction}
      renderRow={({ key, item: e, removed: gone }) => {
        if (gone)
          return (
            <RemovedRow
              key={key}
              id={key}
              title={titleOf(e)}
              onUndo={() => undo(key)}
            />
          );
        return (
          <div key={key} className="homeArticleRow">
            <Button
              className="homeArticle"
              data-home-article={key}
              title={titleOf(e)}
              onClick={() => {
                if (!recent.open(e)) onFail();
              }}
            >
              <span className="homeArticleTitle">{titleOf(e)}</span>
              <span className="homeArticleBoard">{e.board}</span>
            </Button>
            {source === "later" && (
              <Button
                className="homeArticleRemove"
                data-home-article-remove={key}
                aria-label={i18n("recent_remove")}
                title={i18n("recent_remove")}
                onClick={() => {
                  removed.add(key, e);
                  recent.removeLater(key);
                }}
              >
                ✕
              </Button>
            )}
          </div>
        );
      }}
    />
  );
}

// 我發過的文章（js/my_posts.js）的一區：第二行是看板、發文日期、在列表上看到多了幾、上次看到幾則
// （窄螢幕寫不下時先截掉最後的）。發出去之後還沒打開過的不知道文章代碼 ⇒ 點了進看板，第二行寫明。
function MyPostsSection({ list, posts, onFail, removed, expanded, onToggle }) {
  const rows = mergeRemovedRows(
    list,
    removed.list,
    (e) => e.key,
    (e) => e.at,
  );
  if (!rows.length) return null;
  const undo = (key) => {
    const row = removed.pick(key);
    if (!row) return;
    posts.restore(row.item);
    removed.drop(key);
  };
  const metaOf = (e) =>
    [
      e.board,
      e.date,
      !e.aid && i18n("myPosts_pending"),
      e.more > 0 && (
        <span key="more" className="homeArticleNew">
          {fmt("myPosts_more", { n: e.more })}
        </span>
      ),
      e.seen != null && fmt("myPosts_seen", { n: e.seen }),
    ]
      .filter(Boolean)
      .flatMap((part, i) => (i ? [" · ", part] : [part]));
  return (
    <ArticleGroup
      titleKey="myPosts_section"
      source="mine"
      rows={rows}
      expanded={!!expanded.mine}
      onToggle={onToggle}
      renderRow={({ key, item: e, removed: gone }) =>
        gone ? (
          <RemovedRow
            key={key}
            id={key}
            title={e.title}
            onUndo={() => undo(key)}
          />
        ) : (
          <div key={key} className="homeArticleRow">
            <Button
              className="homeArticle"
              data-home-article={key}
              title={e.title}
              onClick={() => {
                if (!posts.open(e)) onFail();
              }}
            >
              <span className="homeArticleTitle">{titleOf(e)}</span>
              <span className="homeArticleMeta">{metaOf(e)}</span>
            </Button>
            <Button
              className="homeArticleRemove"
              data-home-article-remove={key}
              aria-label={i18n("recent_remove")}
              title={i18n("recent_remove")}
              onClick={() => {
                removed.add(key, e);
                posts.remove(key);
              }}
            >
              ✕
            </Button>
          </div>
        )
      }
    />
  );
}

// 離線文章（P64，js/saved_articles.js）的一區。點一列＝在這一頁疊唯讀頁（不連線）；✕＝刪掉這台的存檔。
function SavedSection({ list, saved, removed, expanded, onToggle }) {
  const rows = mergeRemovedRows(
    list || NO_ROWS,
    removed.list,
    (e) => e.key,
    (e) => e.savedAt,
  );
  if (!rows.length) return null;
  // 整篇先讀出來留著，復原才寫得回去。讀不出來（壞掉）的存檔照刪，沒有復原。
  const remove = async (e) => {
    const rec = await saved.load(e.key);
    if (rec) removed.add(e.key, e, rec);
    const res = await saved.remove(e.key);
    if (!res.ok) removed.drop(e.key);
  };
  const undo = async (key) => {
    const row = removed.pick(key);
    if (!row) return;
    const res = await saved.restore(row.data);
    // 寫不回去（空間不夠…）：留著那一列、重新計時，讓使用者再試一次。
    if (res.ok) removed.drop(key);
    else removed.add(key, row.item, row.data);
  };
  return (
    <ArticleGroup
      titleKey="saved_section"
      source="saved"
      rows={rows}
      expanded={!!expanded.saved}
      onToggle={onToggle}
      renderRow={({ key, item: e, removed: gone }) =>
        gone ? (
          <RemovedRow
            key={key}
            id={key}
            title={titleOf(e)}
            onUndo={() => undo(key)}
          />
        ) : (
          <div key={e.key} className="homeArticleRow">
            <Button
              className="homeArticle"
              data-home-saved={e.key}
              title={titleOf(e)}
              onClick={() => saved.open(e.key)}
            >
              <span className="homeArticleTitle">{titleOf(e)}</span>
              <span className="homeArticleBoard">{e.board}</span>
            </Button>
            <Button
              className="homeArticleRemove"
              data-home-saved-remove={e.key}
              aria-label={i18n("saved_remove")}
              title={i18n("saved_remove")}
              onClick={() => remove(e)}
            >
              ✕
            </Button>
          </div>
        )
      }
    />
  );
}

// 「這次更新」（P71，js/whats_new.js）：換新版後列出新功能，放在儀表板最上面。按「知道了」才算看過
// （在那之前每次回首頁都在）；超過 WHATS_NEW_PREVIEW 條收在「看全部」。每條右邊「⚙ 設定」＝打開設定頁
// 停在那個功能的開關（whats_new_settings.js 的對應表；沒有開關的條目不放按鈕）。
// mobile＝手機版面：設定頁不畫的格子（desktopOnly）不放「⚙ 設定」，按了會撲空。
export function WhatsNewSection({ whatsNew, onOpenSetting, mobile = false }) {
  const [state, setState] = useState(() => (whatsNew ? whatsNew.state : null));
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    if (!whatsNew || typeof whatsNew.onChange !== "function") return undefined;
    return whatsNew.onChange((s) => setState(s));
  }, [whatsNew]);
  const items = (state && state.items) || [];
  if (!items.length) return null;
  const shown = expanded ? items : items.slice(0, WHATS_NEW_PREVIEW);
  return (
    <section className="homeSection homeWhatsNew" data-home-whats-new>
      <div className="homeSectionHead">
        <h3>{i18n("whatsNew_title")}</h3>
        <span className="homeWhatsNewCount">
          {fmt("whatsNew_count", { n: items.length })}
        </span>
        <span className="homeSpacer" />
        <Button data-home-whats-new-ack onClick={() => whatsNew.acknowledge()}>
          {i18n("whatsNew_ack")}
        </Button>
      </div>
      <ul className="homeWhatsNewList">
        {shown.map((f) => {
          const key = onOpenSetting ? settingKeyFor(f.name, { mobile }) : null;
          return (
            <li key={f.name} className="homeWhatsNewItem">
              <div className="homeWhatsNewText">
                <b>{f.name}</b>
                <span>{f.desc}</span>
              </div>
              {key && (
                <Button
                  className="homeWhatsNewSetting"
                  data-home-whats-new-setting={key}
                  title={i18n("whatsNew_settingsTitle")}
                  onClick={() => onOpenSetting(key)}
                >
                  {i18n("whatsNew_settings")}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      {!expanded && items.length > WHATS_NEW_PREVIEW && (
        <Button
          className="homeWhatsNewAll"
          data-home-whats-new-all
          onClick={() => setExpanded(true)}
        >
          {i18n("whatsNew_showAll")}
        </Button>
      )}
    </section>
  );
}

export const HomeDashboard = ({ pttchrome, onOpenSetting }) => {
  const home = pttchrome && pttchrome.homeDashboard;
  const [state, setState] = useState(() => (home ? home.state : null));
  const [mobile, setMobile] = useState(() => !!(pttchrome && pttchrome.mobile));
  const recent = pttchrome && pttchrome.recentArticles;
  const myPosts = pttchrome && pttchrome.myPosts;
  const [, redrawMyPosts] = useReducer((n) => n + 1, 0);
  const [articles, setArticles] = useState(() =>
    recent ? recent.state : null,
  );
  const readArticles = pttchrome && pttchrome.readArticles;
  const saved = pttchrome && pttchrome.savedArticles;
  const [savedList, setSavedList] = useState(() =>
    saved ? saved.state : null,
  );
  const rootRef = useRef(null);
  const laterRemoved = useRemovedRows();
  const mineRemoved = useRemovedRows();
  const savedRemoved = useRemovedRows();
  // 哪幾區按了「看全部」。放在這裡而不是各區：離開首頁時各區會卸載，回來要仍是展開的。
  const [expanded, setExpanded] = useState({});
  const [switching, setSwitching] = useState(false);
  const toggleExpanded = (source) =>
    setExpanded((s) => ({ ...s, [source]: !s[source] }));

  useEffect(() => {
    if (!home || typeof home.onChange !== "function") return undefined;
    return home.onChange((s) => setState(s));
  }, [home]);
  useEffect(() => {
    if (!recent || typeof recent.onChange !== "function") return undefined;
    return recent.onChange((s) => setArticles(s));
  }, [recent]);
  useEffect(() => myPosts?.onChange(redrawMyPosts), [myPosts]);
  // 離線文章：面板出現時重讀一次（IndexedDB 是非同步的，別的分頁存的也跟得上）。
  const visible = !!(state && state.visible);
  useEffect(() => {
    if (!saved || typeof saved.onChange !== "function") return undefined;
    const off = saved.onChange((l) => setSavedList(l));
    if (visible && saved.enabled()) saved.refresh();
    return off;
  }, [saved, visible]);
  useEffect(() => {
    if (!pttchrome || typeof pttchrome.onMobileChange !== "function")
      return undefined;
    return pttchrome.onMobileChange((m) => setMobile(!!m));
  }, [pttchrome]);

  useLayoutEffect(() => {
    if (
      rootRef.current &&
      home &&
      typeof home.applyPendingViewport === "function"
    )
      home.applyPendingViewport(rootRef.current);
  }, [home, state]);

  if (!state || !state.visible) return null;
  // 每次畫都重讀一次（storage 原文沒變就是同一份）：別的分頁寫的、這一頁讀過的都跟得上。
  const showArticles = !!recent && recent.enabled();
  const articleData = showArticles ? recent.state : articles;
  const onArticleFail = () =>
    pttchrome.view?.flashListHint?.(i18n("recent_failed"), 3000);
  // 自動登入存了好幾個帳號才有「切換帳號」。
  const me = pttchrome.view?._selfId;
  const others = pttchrome.autoLogin?.switchTargets?.(me) || [];
  const boards = state.boards;
  const status = state.fetching
    ? i18n("home_updating")
    : state.savedAt
      ? fmt("home_updatedAt", { time: clock(state.savedAt) })
      : "";

  let favBody;
  if (boards && boards.length) {
    favBody = (
      <div className="homeBoardGrid" data-home-favorites>
        {boards.map((b) => (
          <Button
            key={b.name}
            className="homeBoardCard"
            data-home-board={b.name}
            data-unread={b.unread ? "" : undefined}
            title={b.desc || b.name}
            onClick={() => home.openBoard(b.name)}
          >
            <span className="homeBoardName">
              {b.name}
              {b.unread && (
                <span className="homeUnread">{i18n("home_unread")}</span>
              )}
            </span>
            {b.desc && <span className="homeBoardDesc">{b.desc}</span>}
          </Button>
        ))}
      </div>
    );
  } else if (boards) {
    favBody = <p className="homeEmpty">{i18n("home_noFavorites")}</p>;
  } else {
    favBody = (
      <p className="homeEmpty" data-home-not-loaded>
        {i18n("home_notLoaded")}
      </p>
    );
  }

  return (
    <div
      id={HOME_DASHBOARD_ID}
      ref={rootRef}
      className="homeDashboard"
      data-mobile={mobile ? "" : undefined}
      onMouseDown={keepFocus}
      onMouseUp={swallow}
      onClick={swallow}
    >
      <div className="homeInner">
        {/* 手機：標題「首頁」與「原生主選單」都在 App Bar（MobileAppBar），這一行只在有新信（「開信箱」鈕）
          或存了好幾個帳號（「切換帳號」鈕）時出現。桌機照舊。 */}
        {(!mobile || state.newMail || others.length > 0) && (
          <div className="homeHeader">
            {!mobile && <h2 className="homeTitle">{i18n("home_title")}</h2>}
            {state.newMail && (
              <Button
                className="homeMail"
                data-home-mail
                onClick={() => home.openMail()}
              >
                {i18n("home_newMail")} · {i18n("home_openMail")}
              </Button>
            )}
            <span className="homeSpacer" />
            {others.length > 0 && (
              <Button
                data-home-switch
                aria-expanded={switching}
                onClick={() => setSwitching(!switching)}
              >
                {me
                  ? fmt("switchAccount_from", { name: me })
                  : i18n("switchAccount_open")}
              </Button>
            )}
            {!mobile && (
              <Button data-home-native onClick={() => home.dismiss()}>
                {i18n("home_native")}
              </Button>
            )}
          </div>
        )}
        {switching && others.length > 0 && (
          <div className="homeChips homeAccounts" data-home-accounts>
            {others.map((name) => (
              <Button
                key={name}
                className="homeChip"
                data-home-account={name}
                onClick={() => {
                  setSwitching(false);
                  pttchrome.switchAccount(name);
                }}
              >
                {fmt("switchAccount_loginAs", { name })}
              </Button>
            ))}
            <span className="homeStatus">{i18n("switchAccount_hint")}</span>
          </div>
        )}
        {pttchrome.whatsNew && (
          <WhatsNewSection
            whatsNew={pttchrome.whatsNew}
            onOpenSetting={onOpenSetting}
            mobile={mobile}
          />
        )}
        <section className="homeSection">
          <div className="homeSectionHead">
            <h3>{i18n("home_favorites")}</h3>
            <span className="homeStatus" data-home-status>
              {status}
            </span>
            <Button
              data-home-refresh
              disabled={state.fetching}
              onClick={() => home.refresh("button")}
            >
              {boards ? i18n("home_refresh") : i18n("home_load")}
            </Button>
            {boards && pttchrome.favOrder?.available() && (
              <Button
                data-home-fav-order
                disabled={state.fetching}
                onClick={() => pttchrome.favOrder.open()}
              >
                {i18n("favOrder_open")}
              </Button>
            )}
          </div>
          {favBody}
        </section>
        {state.recents && state.recents.length > 0 && (
          <section className="homeSection">
            <div className="homeSectionHead">
              <h3>{i18n("home_recents")}</h3>
            </div>
            <div className="homeChips" data-home-recents>
              {state.recents.map((name) => (
                <Button
                  key={name}
                  className="homeChip"
                  data-home-recent={name}
                  onClick={() => home.openBoard(name)}
                >
                  {name}
                </Button>
              ))}
            </div>
          </section>
        )}
        {showArticles && (
          <ArticleSection
            titleKey="recent_later"
            list={articleData.later}
            source="later"
            recent={recent}
            onFail={onArticleFail}
            removed={laterRemoved}
            expanded={expanded}
            onToggle={toggleExpanded}
          />
        )}
        {myPosts?.enabled() && (
          <MyPostsSection
            list={myPosts.list()}
            posts={myPosts}
            onFail={onArticleFail}
            removed={mineRemoved}
            expanded={expanded}
            onToggle={toggleExpanded}
          />
        )}
        {saved && saved.enabled() && (
          <SavedSection
            list={savedList}
            saved={saved}
            removed={savedRemoved}
            expanded={expanded}
            onToggle={toggleExpanded}
          />
        )}
        {showArticles && (
          <ArticleSection
            titleKey="recent_recent"
            list={articleData.recent}
            source="recent"
            recent={recent}
            onFail={onArticleFail}
            expanded={expanded}
            onToggle={toggleExpanded}
            headAction={
              // 搜尋讀過的文章：開指令面板打字（同一個框、同一份結果）。
              readArticles?.enabled() &&
              readEffectivePrefs().enableCommandPalette ? (
                <Button
                  className="homeSearchRead"
                  data-home-search-read
                  onClick={() => pttchrome.openCommandPalette()}
                >
                  {i18n("readSearch_open")}
                </Button>
              ) : null
            }
          />
        )}
        {!mobile && <p className="homeHint">{i18n("home_hint")}</p>}
      </div>
    </div>
  );
};

export default HomeDashboard;
