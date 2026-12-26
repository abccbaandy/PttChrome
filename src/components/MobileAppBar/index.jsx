import { useState, useEffect, useRef } from "react";
import { i18n } from "../../js/i18n";
import { EMPTY_APP_BAR } from "../../js/mobile_app_bar";
import { scrollContentToTop } from "../../js/app_bar_scroll_top";
import { readEffectivePrefs } from "../../js/pref_storage";
import {
  articleHeaderVisible,
  articleBarText,
} from "../../js/app_bar_article_header";
import MessageInbox from "../MessageInbox";
import ActivitySlowNotice from "../ActivitySlowNotice";
import "./MobileAppBar.css";

// 手機頂部 App Bar（docs/mobile.md「App Bar」）。只在 pttchrome.mobile 時渲染。
// 標題來自 App.onScreenContextChange（mobile_toolbar.js → mobile_app_bar.js），
// 與底部工具列同一次計算。**沒有返回鍵**：返回交給系統邊緣滑動／返回鍵
// （history_back_guard.js 把瀏覽器返回轉成 ←），不在頁面裡再模擬一顆。
//
// 跟工具列同一組事件規則：mousedown preventDefault（不搶 #t 焦點）、
// mousedown／mouseup／click stopPropagation（App 的滑鼠入口在 window，放過去會
// 把點 App Bar 當成點終端機）。
const keepFocus = (e) => {
  e.preventDefault();
  e.stopPropagation();
};
const swallow = (e) => {
  e.stopPropagation();
};

export const MobileAppBar = ({ pttchrome }) => {
  const [mobile, setMobile] = useState(() => !!pttchrome.mobile);
  const [appBar, setAppBar] = useState(EMPTY_APP_BAR);

  useEffect(() => {
    setMobile(!!pttchrome.mobile);
    if (typeof pttchrome.onMobileChange !== "function") return undefined;
    return pttchrome.onMobileChange((m) => setMobile(!!m));
  }, [pttchrome]);

  useEffect(() => {
    if (typeof pttchrome.onScreenContextChange !== "function") return undefined;
    return pttchrome.onScreenContextChange((c) =>
      setAppBar((c && c.appBar) || EMPTY_APP_BAR),
    );
  }, [pttchrome]);

  // 首頁儀表板開著 ⇒ 標題＝「首頁」，「原生主選單」放在 App Bar 右邊（面板自己就不再畫
  // 一行大標題，docs/home-dashboard.md「手機」）。
  const home = pttchrome.homeDashboard;
  const [homeVisible, setHomeVisible] = useState(false);
  useEffect(() => {
    if (!home || typeof home.onChange !== "function") return undefined;
    return home.onChange((s) => setHomeVisible(!!(s && s.visible)));
  }, [home]);

  // 等待 PTT 回應的進度條（App._busyEvent ← mobile_busy.js）。
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (typeof pttchrome.onBusyChange !== "function") return undefined;
    return pttchrome.onBusyChange((b) => setBusy(!!b));
  }, [pttchrome]);

  // 好讀文章：檔頭卡片（標題）看不看得到（P58，js/app_bar_article_header.js）。
  // 捲動（.main＝view.mainDisplay）與換畫面時重算，一幀最多一次；只讀版面。
  const barRef = useRef(null);
  const [headerVisible, setHeaderVisible] = useState(null);
  const isArticle = mobile && appBar.kind === "article";
  useEffect(() => {
    if (!isArticle) {
      setHeaderVisible(null);
      return undefined;
    }
    let raf = 0;
    const measure = () => {
      raf = 0;
      const bar = barRef.current;
      const bottom = bar ? bar.getBoundingClientRect().bottom : 0;
      setHeaderVisible(articleHeaderVisible(document, bottom));
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(measure);
    };
    schedule();
    const scroller = pttchrome.view && pttchrome.view.mainDisplay;
    if (scroller)
      scroller.addEventListener("scroll", schedule, { passive: true });
    return () => {
      if (raf) cancelAnimationFrame(raf);
      if (scroller) scroller.removeEventListener("scroll", schedule);
    };
  }, [isArticle, appBar, pttchrome]);
  const text = articleBarText(
    appBar,
    headerVisible,
    !!readEffectivePrefs().mobileAppBarArticleDetail,
  );

  // 點標題捲回頂端（app_bar_scroll_top.js）。新信徽章、收件匣不在這塊裡，點它們不捲。
  const onTitleClick = () => {
    if (!readEffectivePrefs().mobileAppBarScrollTop) return;
    const reduced =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    scrollContentToTop({
      doc: document,
      view: pttchrome.view,
      reducedMotion: reduced,
    });
  };

  if (!mobile) return null;

  return (
    <header
      id="mobileAppBar"
      ref={barRef}
      className="nomouse_command mobileAppBar"
      data-kind={homeVisible ? "home" : appBar.kind}
      onMouseDown={keepFocus}
      onMouseUp={swallow}
      onClick={swallow}
    >
      <ActivitySlowNotice pttchrome={pttchrome} inline />
      <div className="mobileAppBarText" onClick={onTitleClick}>
        <div className="mobileAppBarTitle" data-key="__title">
          {homeVisible
            ? i18n("home_title")
            : appBar.kind === "editor"
              ? i18n("mobileAppBar_editor")
              : text.title || i18n("mobileAppBar_defaultTitle")}
        </div>
        {!homeVisible && text.subtitle ? (
          <div className="mobileAppBarSubtitle" data-key="__subtitle">
            {text.subtitle}
          </div>
        ) : null}
      </div>
      {appBar.newMail ? (
        <span className="mobileAppBarBadge" data-key="__newMail" role="status">
          {i18n("mobileAppBar_newMail")}
        </span>
      ) : null}
      {homeVisible ? (
        <button
          type="button"
          className="mobileAppBarAction"
          data-key="__homeNative"
          onClick={(e) => {
            e.stopPropagation();
            home.dismiss();
          }}
        >
          {i18n("home_native")}
        </button>
      ) : null}
      <MessageInbox pttchrome={pttchrome} inline />
      {busy ? (
        <div
          className="mobileAppBarProgress"
          data-key="__busy"
          role="progressbar"
          aria-label={i18n("mobileAppBar_busy")}
        />
      ) : null}
    </header>
  );
};

export default MobileAppBar;
