import React from "react";
import {
  RE_IMAGE_EXT,
  RE_VIDEO_EXT,
  RE_IMGUR_ALBUM,
  RE_IMGUR_SINGLE,
  RE_TWIMG,
  RE_MEEE,
  RE_TENOR,
  RE_CATBOX,
  flickrBase58Decode,
} from "../js/image_url_detect";
import { isImgurProbeRetryable, probeImgurAsset } from "../js/imgur_probe";
import {
  getImageProxyConfig,
  imgurCandidates,
  twimgCandidates,
  twimgOrigFormat,
  twimgSizedCandidates,
  TWIMG_FIT_SIZES,
  catboxCandidates,
} from "../js/image_proxy";
import {
  isImageFitEnabled,
  isFullResWanted,
  measurePreviewNeededPx,
  pickFitSize,
  subscribeFullRes,
} from "../js/image_fit";
import { tenorResolveUrl, tenorMediaDescriptor } from "../js/tenor";
import {
  needsVideoFacade,
  activateVideo,
  autoplaySrc,
  youtubePoster,
} from "../js/video_facade";
import {
  LINK_CARD_CONCURRENCY,
  LINK_CARD_STALE,
  createLimiter,
  isLinkCardStale,
  linkCardDescriptor,
  linkCardSource,
  linkCardWanted,
  linkPreviewCardOn,
} from "../js/link_card";
import { androidCanFetchOg, androidFetchOg } from "../js/android_bridge";
import { computeCenteredScrollTop, offsetTopWithin } from "../js/scroll_anchor";
import { i18n } from "../js/i18n";

const linkCardLimiter = createLimiter(LINK_CARD_CONCURRENCY);

export const of = (src) => Promise.resolve({ src });

// 暫時性失敗（斷網、逾時、對方 5xx／限流）：跟「確定沒有」分開，不能快取成整頁不再試。
const TRANSIENT = "previewTransient";
const transientError = (message) =>
  Object.assign(new Error(message), { [TRANSIENT]: true });
export const isTransientError = (e) => !!(e && e[TRANSIENT]);
// 解析得出東西、但只是先頂著用的 descriptor（imgur 型別探測沒問到）：照畫，過一陣子重新解析。
const provisionalMedia = new WeakSet();

// 解析網址用的 API 共用：連不上、回應讀不完、404／410 以外的錯誤碼都算暫時性。
const fetchJson = (url, label, init) =>
  fetch(url, { mode: "cors", ...init }).then(
    (r) => {
      if (r.status === 404 || r.status === 410)
        throw new Error(`${label}: not found`);
      if (!r.ok) throw transientError(`${label}: fetch failed`);
      return r.json().catch(() => {
        throw transientError(`${label}: bad response`);
      });
    },
    () => {
      throw transientError(`${label}: offline`);
    },
  );

// 暫時性失敗多久之後才准重新抓。同一條連結會因為重畫、捲遠再捲回來一直來要，
// 這段時間內照給上次的失敗，不重打 API。
export const PREVIEW_RETRY_AFTER_MS = 15000;
const previewRetryAt = new Map();
const previewRequestCache = new Map();
// 同一 href 永遠回傳同一個 Promise 參考，讓 <ImagePreviewer>（PureComponent）
// 在整列重繪（如 pusherHighlight 切換）時 props 穩定、跳過更新，避免 iframe 重掛閃爍。
export const requestPreview = (href) => {
  if (Date.now() >= (previewRetryAt.get(href) ?? Infinity)) {
    previewRetryAt.delete(href);
    previewRequestCache.delete(href);
  }
  let p = previewRequestCache.get(href);
  if (p === undefined) {
    p = of(href).then(resolveSrcToImageUrl);
    // 不可預覽的一般連結（default resolver）在 render 期就 reject，而
    // <ImagePreviewer> 的 rejection handler 要到 useEffect（commit 後）才掛上
    // —— 中間隔著 microtask checkpoint，瀏覽器先射 unhandledrejection
    // （dev overlay 彈「Unimplemented」）。先掛一個 no-op catch 標記 handled；
    // 回傳的仍是原 promise，消費端照常收到 reject（state.error 路徑不變）。
    // 預覽卡排到時已經沒人要（STALE）⇒ 這一格作廢，下次捲回來重新排隊（不是「這頁沒有卡」）。
    const retryLater = () =>
      previewRetryAt.set(href, Date.now() + PREVIEW_RETRY_AFTER_MS);
    p.then(
      (media) => {
        if (previewRequestCache.get(href) === p && provisionalMedia.has(media))
          retryLater();
      },
      (e) => {
        if (previewRequestCache.get(href) !== p) return;
        if (isLinkCardStale(e)) previewRequestCache.delete(href);
        else if (isTransientError(e)) retryLater();
      },
    );
    // 「不可預覽」（落到 Default）不進快取：那是**開關當下**的判斷（預覽卡、圖片代理關著時），
    // 快取起來的話之後打開開關，看過的連結要重整頁面才會出卡。重算只是一次 regex 掃描。
    if (isPreviewableUrl(href)) previewRequestCache.set(href, p);
  }
  return p;
};

// 使用者點了「點擊重試」：忘掉這條連結上次的失敗，下一次 requestPreview 馬上重抓。
export const forgetPreviewFailure = (href) => {
  if (!previewRetryAt.delete(href)) return;
  previewRequestCache.delete(href);
};

// resolveSrcToImageUrl turns a link into a *media descriptor*:
//   { type: "image", src, srcset? } | { type: "video", src }
//   | { type: "iframe", src, aspect? } | { type: "album", images: [descriptor] }
//   iframe 的 aspect：播放器框的寬高比（"16/9"、直式 Shorts "9/16"）；沒給＝舊的固定 450px 高。
// `type` defaults to "image" when omitted (back-compat with bare { src }).
export const resolveSrcToImageUrl = ({ src }) =>
  imageUrlResolvers.find((r) => r.test(src)).request(src);

// 同步判斷「這個連結會不會開出預覽」（有 resolver 接手，不是落到最後的 Default）。
// 不發任何請求；行動網路「點了才開圖」用它決定哪些連結要給按鈕（image_load_gate.js）。
export const isPreviewableUrl = (href) =>
  !!href && !imageUrlResolvers.find((r) => r.test(href)).isDefault;

// 這條連結開出來的會是 P110 網頁預覽卡（不是圖片／影片）。行動網路的按鈕字用它分。
export const isLinkCardUrl = (href) =>
  !!href && !!imageUrlResolvers.find((r) => r.test(href)).isLinkCard;

// Hover preview only deals with still images: measure height for positioning.
// Non-image descriptors (video/iframe/album) pass through unchanged — OnHover
// renders nothing for them.
export const resolveWithImageDOM = (descriptor) => {
  if (descriptor.type && descriptor.type !== "image") {
    return Promise.resolve(descriptor);
  }
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve({ ...descriptor, height: img.height });
    img.onerror = reject;
    img.referrerPolicy = "no-referrer";
    img.src = descriptor.src;
  });
};

// <request> is a Promise (memoized per-href in requestPreview) resolving to a
// media descriptor. React.memo keeps the old PureComponent shallow-compare so a
// stable request prop skips re-render (no iframe/video remount flicker; see
// requestPreview above). On a request change we reset, subscribe, and ignore a
// late resolve from a superseded request via the effect-cleanup `active` flag.
export const ImagePreviewer = React.memo(function ImagePreviewer(props) {
  const { component, request, ...rest } = props;
  const [state, setState] = React.useState({
    value: undefined,
    error: undefined,
  });

  React.useEffect(() => {
    let active = true;
    setState({ value: undefined, error: undefined });
    request.then(
      (value) => {
        if (active) setState({ value, error: undefined });
      },
      (error) => {
        if (active) setState({ value: undefined, error });
      },
    );
    return () => {
      active = false;
    };
  }, [request]);

  return React.createElement(component, {
    ...rest,
    value: state.value,
    error: state.error,
  });
});

const getTop = (top, height) => {
  const pageHeight = window.innerHeight;

  // opening image would pass the bottom of the page
  if (top + height / 2 > pageHeight - 20) {
    if (height / 2 < top) {
      return pageHeight - 20 - height;
    }
  } else if (top - 20 > height / 2) {
    return top - height / 2;
  }
  return 20;
};

ImagePreviewer.OnHover = ({ left, top, value, error }) => {
  // 座標可能還沒定（呼叫端在任何 mousemove 之前就渲染）：退回 0，別讓
  // `undefined + 20` 算成 NaN —— React 會拒畫該屬性並在主控台噴錯。
  const x = Number.isFinite(left) ? left : 0;
  const y = Number.isFinite(top) ? top : 0;
  if (error || (value && value.type && value.type !== "image")) {
    return false;
  } else if (value) {
    return (
      <img
        referrerPolicy="no-referrer"
        src={value.src}
        style={{
          display: "block",
          position: "absolute",
          left: x + 20,
          top: getTop(y, value.height),
          maxHeight: "80%",
          maxWidth: "90%",
          zIndex: 2,
        }}
      />
    );
  } else {
    return (
      <span
        className="previewSpinner"
        style={{
          position: "absolute",
          left: x + 20,
          top: y,
          zIndex: 2,
        }}
      />
    );
  }
};

// 「讀取中」指示器：「URL 解析中」與「媒體下載中」兩階段共用，外觀一致。
// <img>/<video> 無法回報真實下載進度，故用不定式（indeterminate）動畫進度條；
// 樣式定義於 src/css/main.css。
const LoadingOverlay = () => (
  <div className="previewLoading">
    <span className="previewSpinner" />
    <span className="previewLoadingText">讀取中…</span>
    <span className="previewLoadingBar">
      <span className="previewLoadingBarFill" />
    </span>
  </div>
);

// Some hosts only accept requests without a referer (imgur, twitter, …); a few
// require it (verb.tw). Strip the referer everywhere except the latter.
const needsReferer = (src) => {
  try {
    return /(^|\.)verb\.tw$/i.test(new URL(src, location.href).hostname);
  } catch (e) {
    return false;
  }
};

// 暫時性載入失敗（host hotlink/rate-limit/5xx）會讓 <img> onError，舊版單次 error
// 就跳下一候選、候選耗盡即 render false（讀取動畫消失、無圖、無提示）→ 看起來跟
// 「沒在讀取」一模一樣，正是這功能本要防的誤判。故每個候選先 bounded 重試（backoff
// 內維持讀取動畫），全部耗盡才顯示可見的「載入失敗，點擊重試」。
const MAX_RETRIES_PER_CANDIDATE = 2;
const RETRY_BASE_MS = 300; // 退避：300ms, 600ms（每候選 1+2 次嘗試）

// 縮圖 → 原圖（image_fit.js）：已經顯示縮圖、且使用者放大（點圖放大／倍率 > 100%）時，
// 在背景依序試 fullCandidates，第一個載好的才換上去 —— 同一個 <img> 換 src、而且已在快取，
// 畫面不會先變空白（不重設 loaded，讀取動畫也不會再出現）。換上之後就不再換回縮圖。
// 全部載不到就留在縮圖。換上的原圖之後若出錯（極少見）就退回縮圖，不再試。
const useFullResUpgrade = (fullCandidates, ready) => {
  const wantFull = React.useSyncExternalStore(
    subscribeFullRes,
    isFullResWanted,
    isFullResWanted,
  );
  const [full, setFull] = React.useState({ src: null, gaveUp: false });
  const active =
    !!fullCandidates && ready && wantFull && !full.src && !full.gaveUp;
  React.useEffect(() => {
    if (!active) return undefined;
    let cancelled = false;
    let probe = null;
    let i = 0;
    const tryNext = () => {
      if (cancelled) return;
      const url = fullCandidates[i++];
      if (url == null) {
        setFull((f) => ({ ...f, gaveUp: true }));
        return;
      }
      probe = new Image();
      if (!needsReferer(url)) probe.referrerPolicy = "no-referrer";
      probe.onload = () => {
        if (!cancelled) setFull({ src: url, gaveUp: false });
      };
      probe.onerror = tryNext;
      probe.src = url;
    };
    tryNext();
    return () => {
      cancelled = true;
      if (probe) probe.onload = probe.onerror = null;
    };
  }, [active, fullCandidates]);
  const drop = React.useCallback(
    () => setFull({ src: null, gaveUp: true }),
    [],
  );
  return [full.src, drop];
};

// 掛載當下量顯示框、挑一次候選清單（之後不再換，避免 FallbackImage 的 index 套到別串）。
// descriptor 沒帶 fit（功能關、或不是 twimg）＝原本的 srcset。
const pickInlineCandidates = (descriptor) => {
  const full = descriptor.srcset || [descriptor.src];
  if (!descriptor.fit) return { candidates: full, fullCandidates: null };
  const name = pickFitSize(
    measurePreviewNeededPx(),
    descriptor.fit.map(([n, box]) => [n, box]),
  );
  const hit = name && descriptor.fit.find(([n]) => n === name);
  return hit
    ? { candidates: hit[2], fullCandidates: full }
    : { candidates: full, fullCandidates: null };
};

// 載不到時留在原地的提示，點了重新載入。
const PreviewError = ({ label, onRetry }) => (
  <div className="previewError" onClick={onRetry} title="點擊重試">
    {label}載入失敗，點擊重試
  </div>
);

const InlineImage = function InlineImage({ descriptor }) {
  const [pick] = React.useState(() => pickInlineCandidates(descriptor));
  return (
    <FallbackImage
      className="easyReadingImg hyperLinkPreview"
      candidates={pick.candidates}
      fullCandidates={pick.fullCandidates}
    />
  );
};

// <img> that walks a list of candidate URLs. Each candidate is retried a few
// times with backoff before advancing; one candidate (the resolved src) is the
// common case, twitter/meee supply fallbacks (:orig → .png:orig → :large → plain).
const FallbackImage = React.memo(function FallbackImage({
  candidates,
  fullCandidates,
  ...rest
}) {
  // attempt 只用來換 <img> 的 key 觸發重掛（瀏覽器重發請求），不竄改 URL，
  // 避免破壞帶簽章的網址（如 twitter :orig）。
  const [state, setState] = React.useState({
    index: 0,
    loaded: false,
    retries: 0,
    attempt: 0,
    failed: false,
  });
  // 讀最新 state（避免同一 render 多次 onError 讀到 stale 閉包），比照 class this.state。
  const stateRef = React.useRef(state);
  stateRef.current = state;
  const retryTimerRef = React.useRef(null);

  React.useEffect(
    () => () => {
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
    },
    [],
  );

  const handleError = React.useCallback(() => {
    const { retries } = stateRef.current;
    if (retries < MAX_RETRIES_PER_CANDIDATE) {
      // 退避後重掛同一候選；等待期間維持 loaded:false → 讀取動畫不閃掉。
      const delay = RETRY_BASE_MS * Math.pow(2, retries);
      retryTimerRef.current = setTimeout(() => {
        retryTimerRef.current = null;
        setState((s) => ({
          ...s,
          retries: s.retries + 1,
          attempt: s.attempt + 1,
          loaded: false,
        }));
      }, delay);
      return;
    }
    // 此候選重試用罄 → 換下一候選；沒有下一個就進可見的失敗態。
    setState((s) => {
      const nextIndex = s.index + 1;
      if (candidates[nextIndex] == null) {
        return { ...s, failed: true };
      }
      return {
        ...s,
        index: nextIndex,
        retries: 0,
        attempt: s.attempt + 1,
        loaded: false,
      };
    });
  }, [candidates]);

  // 換下一個候選網址時 loaded 一併重設，避免沿用上一張的已載入狀態。
  // 原尺寸一併記下：好讀「整頁圖片倍率」的寬度公式（main.css `.imagesZoomed`）以
  // --nat-w/--nat-h 算出「小圖模式寬 × 倍率」，純 CSS 拿不到 intrinsic size。
  const handleLoad = React.useCallback((e) => {
    const img = e && e.currentTarget;
    const nat =
      img && img.naturalWidth > 0 && img.naturalHeight > 0
        ? { w: img.naturalWidth, h: img.naturalHeight }
        : null;
    setState((s) => ({ ...s, loaded: true, nat }));
  }, []);

  // 點擊失敗提示 → 從頭重跑整串候選。
  const handleRetry = React.useCallback(() => {
    if (retryTimerRef.current) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    setState((s) => ({
      ...s,
      index: 0,
      retries: 0,
      attempt: s.attempt + 1,
      loaded: false,
      failed: false,
    }));
  }, []);

  const { index, loaded, attempt, failed, nat } = state;
  const [fullSrc, dropFull] = useFullResUpgrade(
    fullCandidates,
    loaded && !failed,
  );
  const src = fullSrc || candidates[index];
  if (failed || src == null) {
    return <PreviewError label="圖片" onRetry={handleRetry} />;
  }
  return (
    <React.Fragment>
      {!loaded && <LoadingOverlay />}
      <img
        key={`${index}-${attempt}`}
        {...rest}
        {...(needsReferer(src) ? {} : { referrerPolicy: "no-referrer" })}
        // 解碼丟去別的執行緒：好讀長文一次可能有幾十張圖同時到齊，同步解碼會把
        // 主執行緒卡住，而自動翻頁的下一個 PageDown 正是在 render 之後才送出。
        // （刻意**不加** loading="lazy"：未載入完成時這個 <img> 是 display:none，
        //  瀏覽器對 display:none 的元素不會觸發 lazy；延遲由 LazyInlinePreview 做。）
        decoding="async"
        src={src}
        onLoad={handleLoad}
        onError={fullSrc ? dropFull : handleError}
        style={
          loaded
            ? nat
              ? { "--nat-w": String(nat.w), "--nat-h": String(nat.h) }
              : null
            : { display: "none" }
        }
      />
    </React.Fragment>
  );
});

// 播放器內建全螢幕進出後把影片捲回視野。
//
// 進全螢幕時 <video> 被提到全螢幕層、原位高度塌陷 → 內容總高驟減，捲動容器
// （.main）的 scrollTop 被夾到新的 maxScroll；退出後高度回來，捲動位置卻停在被夾
// 過的值 → 文章跳到很後面（與點圖放大/縮小同一類，見 16c5398）。
// 退出當下已拿不到「進場前的相對位置」（進場那刻 layout 就變了，且原生全螢幕鈕
// 攔不到 before），故不套 computeAnchoredScrollTop，改用可預期的還原：置中。
// 量測一律 offsetTop/offsetHeight，不可用 getBoundingClientRect（座標系規則見
// scroll_anchor.js 開頭）。
const useFullscreenScrollRestore = (videoRef) => {
  React.useEffect(() => {
    const wasFullscreen = { current: false };
    const onChange = () => {
      const v = videoRef.current;
      if (!v) return;
      if (document.fullscreenElement === v) {
        wasFullscreen.current = true;
        return;
      }
      // 別支影片/別的元素進出全螢幕時不得亂動捲動位置。
      if (wasFullscreen.current !== true || document.fullscreenElement) return;
      wasFullscreen.current = false;
      const container = v.closest("#mainContainer");
      const scroller = v.closest(".main");
      if (!container || !scroller) return;
      // 退出全螢幕的 layout 回復可能落在事件之後，下一幀再量才是還原後的值。
      requestAnimationFrame(() => {
        if (!v.isConnected) return;
        scroller.scrollTop = computeCenteredScrollTop({
          top: offsetTopWithin(v, container),
          height: v.offsetHeight,
          viewportHeight: scroller.clientHeight,
          maxScroll: scroller.scrollHeight - scroller.clientHeight,
        });
      });
    };
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, [videoRef]);
};

// <video>/<iframe> 內嵌：載入完成前疊 LoadingOverlay，避免網路慢時空白像壞掉。
//
// `gif` 模式（目前只有 tenor）：來源本質是動圖，使用者期待「一到畫面就自己動」，
// 故自動循環播放、靜音、不給控制列。一般影片（imgur mp4 等）維持有控制列、不自動播。
// 載不到（<video> 只發 error，loadeddata 永遠不來）⇒ 同圖片的失敗提示，點了重掛。
// 已經載好、播到一半才出錯的不換掉：畫面留著，由播放器自己處理。
const InlineVideo = React.memo(function InlineVideo({ src, gif }) {
  const [loaded, setLoaded] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  const videoRef = React.useRef(null);
  useFullscreenScrollRestore(videoRef);
  // muted 必須是 **property** 為真，瀏覽器才不擋自動播放；只寫 JSX 上的 muted
  // 屬性在部分情境不會反映到 property（React 的既知落差），故補這一手。
  React.useEffect(() => {
    if (gif && videoRef.current) videoRef.current.muted = true;
  }, [gif, failed]);
  if (failed)
    return <PreviewError label="影片" onRetry={() => setFailed(false)} />;
  return (
    <React.Fragment>
      {!loaded && <LoadingOverlay />}
      <video
        ref={videoRef}
        className="easyReadingVideo"
        src={src}
        controls={!gif}
        autoPlay={!!gif}
        loop={!!gif}
        muted={!!gif}
        playsInline={!!gif}
        onLoadedData={() => setLoaded(true)}
        onError={() => !loaded && setFailed(true)}
        style={loaded ? null : { display: "none" }}
      />
    </React.Fragment>
  );
});

// 播放器框照影片比例（aspect-ratio）：固定 450px 高在手機寬度下，16:9 影片只佔 232px、上下各一條黑邊。
// 橫式：寬撐滿、封頂 800px（桌機仍是 800×450）。直式（Shorts）：高度封頂、寬度跟著比例縮。
// 播放器絕對定位填滿框：「讀取中」指示器在框裡排版，不能把框撐得比比例高。
const IFRAME_BOX = { position: "relative", margin: "0.5em auto" };
const iframeBoxStyle = (aspect) => {
  if (aspect === "9/16")
    return {
      ...IFRAME_BOX,
      height: "min(80vh, 640px)",
      aspectRatio: aspect,
      maxWidth: "100%",
    };
  if (aspect) return { ...IFRAME_BOX, maxWidth: "800px", aspectRatio: aspect };
  return { ...IFRAME_BOX, maxWidth: "800px", height: "450px" };
};

// P109：先放縮圖＋播放鈕，點了才載播放器（js/video_facade.js）。框跟播放器同一個，版面不跳。
// 縮圖載不到（Twitch clip 本來就沒有、或圖被擋）就是深色底＋播放鈕。
// 唯讀頁（離線文章）不一定跑過 setupI18n ⇒ 拿不到字就用中文。
const playLabel = () => i18n("videoFacade_play") || "播放影片";

const VideoFacade = ({ poster, onPlay }) => {
  const [posterOk, setPosterOk] = React.useState(!!poster);
  return (
    <button
      type="button"
      className="videoFacade"
      aria-label={playLabel()}
      data-video-facade=""
      onClick={onPlay}
    >
      {posterOk && (
        <img
          className="videoFacadePoster"
          src={poster}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setPosterOk(false)}
        />
      )}
      <span className="videoFacadePlay" aria-hidden="true">
        <svg viewBox="0 0 68 48" width="68" height="48">
          <path
            d="M66.5 7.7a8.5 8.5 0 0 0-6-6C55.3.3 34 .3 34 .3s-21.3 0-26.5 1.4a8.5 8.5 0 0 0-6 6C.1 13 .1 24 .1 24s0 11 1.4 16.3a8.5 8.5 0 0 0 6 6C12.7 47.7 34 47.7 34 47.7s21.3 0 26.5-1.4a8.5 8.5 0 0 0 6-6C67.9 35 67.9 24 67.9 24s0-11-1.4-16.3z"
            fill="rgba(20,20,20,.8)"
          />
          <path d="M27 14v20l18-10z" fill="#fff" />
        </svg>
      </span>
    </button>
  );
};

const InlineIframe = React.memo(function InlineIframe({
  src,
  aspect,
  poster,
  facade,
}) {
  const [loaded, setLoaded] = React.useState(false);
  // 只在掛載時決定一次：開關切換對之後新掛的播放器生效，不把播到一半的收回成縮圖。
  const [showFacade, setShowFacade] = React.useState(
    () => !!facade && needsVideoFacade(src),
  );
  const [playSrc, setPlaySrc] = React.useState(src);
  if (showFacade)
    return (
      <div style={iframeBoxStyle(aspect)} data-video-box="">
        <VideoFacade
          poster={poster}
          onPlay={() => {
            activateVideo(src);
            setPlaySrc(autoplaySrc(src));
            setShowFacade(false);
          }}
        />
      </div>
    );
  return (
    <div style={iframeBoxStyle(aspect)} data-video-box="">
      {!loaded && <LoadingOverlay />}
      <iframe
        type="text/html"
        src={playSrc}
        allow="autoplay; encrypted-media; fullscreen; picture-in-picture"
        allowFullScreen
        referrerPolicy="origin-when-cross-origin"
        onLoad={() => setLoaded(true)}
        style={{
          position: "absolute",
          inset: 0,
          border: "none",
          width: "100%",
          height: "100%",
        }}
      />
    </div>
  );
});

const inlineImage = (descriptor, key) => (
  <InlineImage key={key} descriptor={descriptor} />
);

const inlineVideo = (descriptor, key) => (
  <InlineVideo key={key} src={descriptor.src} gif={descriptor.gif} />
);

const inlineIframe = (descriptor, key) => (
  <InlineIframe
    key={key}
    src={descriptor.src}
    aspect={descriptor.aspect}
    poster={descriptor.poster}
    facade={!!descriptor.facade}
  />
);

// 單一 descriptor → 元素。相簿展開的每一項也走這裡，所以相簿內的圖自動吃到
// srcset 候選鏈（如 imgur 的 webp 優先），不必在 album 分支複製一份判斷。
// P110 網頁連結預覽卡：整張是一條連結（點卡片＝點文章裡那條原始連結，不是 Worker 回的 url）。
// 標題／網站名是外部資料，只能當文字放（React 的文字節點＝textContent，不解析 HTML）。
// 縮圖由瀏覽器直接向對方網站載入（同文章裡的圖片）；載不到就收起縮圖、只留文字。
// 固定高度：佔位盒量到的高度跨重建沿用（lazy_media），卡片高度不能隨標題長短變。
const LinkCard = ({ descriptor }) => {
  const [thumbOk, setThumbOk] = React.useState(!!descriptor.image);
  return (
    <a
      className="linkCard"
      href={descriptor.href}
      target="_blank"
      rel="noreferrer noopener"
      title={descriptor.href}
    >
      {thumbOk ? (
        <img
          className="linkCardThumb"
          src={descriptor.image}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          draggable={false}
          onError={() => setThumbOk(false)}
        />
      ) : null}
      <span className="linkCardText">
        <span className="linkCardTitle">{descriptor.title}</span>
        <span className="linkCardSite">{descriptor.site}</span>
      </span>
    </a>
  );
};

const renderMedia = (descriptor, key) => {
  switch (descriptor.type) {
    case "card":
      return <LinkCard key={key} descriptor={descriptor} />;
    case "video":
      return inlineVideo(descriptor, key);
    case "iframe":
      return inlineIframe(descriptor, key);
    default:
      return inlineImage(descriptor, key);
  }
};

// onRetry 有給、而且是暫時抓不到（相簿、flickr、tenor 解析網址時斷網／逾時／對方忙線）⇒ 跟單張圖
// 載不到同一款提示。確定沒有的（刪掉的、私人相簿）照舊什麼都不畫。
ImagePreviewer.Inline = ({ value, error, onRetry }) => {
  if (error) {
    return onRetry && isTransientError(error) ? (
      <PreviewError label="圖片" onRetry={onRetry} />
    ) : (
      false
    );
  } else if (value) {
    return value.type === "album"
      ? value.images.map(renderMedia)
      : renderMedia(value, undefined);
  } else {
    return <LoadingOverlay />;
  }
};

// RE_IMAGE_EXT / RE_VIDEO_EXT 及各 host regex 移至 src/js/image_url_detect.js
// （與圖文合併分組共用，見該檔說明）。

// Multiple client ids, picked at random, to spread imgur API quota.
const IMGUR_CLIENT_IDS = [
  "a023b4e4a5324bc",
  "ca7108e04622b7a",
  "e83ef0f75467fbf",
  "8683d4c3edf9f8f",
  "88f07b92270c5f2",
];

// imgur 對同一 hash 另外提供 `.webp` 衍生檔：解析度與原圖完全相同、體積約 1/5，
// 而且不像原圖那樣有 per-request 長尾（真 Chromium、獨立快取、同瞬間同 URL 實測
// 0.8s / 2.5s / 8.8s；webp 則穩定 ~0.58s）。故靜態圖優先要 webp，原副檔名留作候選，
// webp 不存在時由 FallbackImage 自動退回。數據與驗證方式見
// docs/media-preview-addons.md。
//
// **動圖必須排除**：imgur 的 webp 衍生對 gif 只回**靜態單幀**（實測 auVUJzV：
// gif 10.85 MB／完整動畫 → webp 27950 B／VP8 static、零 ANMF frame），而且 <img>
// 會 onload 成功 → FallbackImage 不會退回，動圖直接被靜音成一張圖。
//
// 而且 **imgur 對圖片原檔忽略 URL 副檔名**，一律回儲存的原始格式（實測
// `auVUJzV.jpg` 與 `.png` 都回 image/gif 完整動畫；`ofT90A6.png`/`.gif` 都回
// image/jpeg）。所以 URL 副檔名**不是**可靠的動圖判準——只有它明確寫著靜態格式時
// 才敢直接要 webp；未知（無副檔名，imgur 分享連結的預設形式）與 gif 系副檔名改走
// HEAD 探測（src/js/imgur_probe.js）判定真實型別。
// gif→mp4（ptt-media-preview term.js 的做法）不採用：動畫與尺寸雖然都保住，但
// imgur 的 mp4 衍生有嚴重長尾（真瀏覽器實測 1.1 MB 花 65～67s），比直接載 10 MB
// 的 gif（4/4 穩定 2.3s）更差。數據見 docs/media-preview-addons.md。
const STATIC_IMGUR_EXT = new Set(["jpg", "jpeg", "png"]);

// 探測結果 → descriptor。「原始檔就是影片」的資產（現代 imgur 把上傳的動畫存成
// video/mp4）只有 .mp4 會動，任何圖片副檔名都只回單幀靜態縮圖，且 <img> 會 onload
// 成功 → FallbackImage 不會退回 ⇒ 動圖被靜音（回報案例 imgur.com/lP0NHpE）。
//
// 圖片候選一律經 imgurCandidates()：代理位置放第一順位、i.imgur.com 原址墊在後面，
// Worker 掛掉／額度用盡時由 FallbackImage 自動退回現況（代理關閉時輸出與整合前逐字
// 相同）。**影片分支絕不能碰**——代理白名單擋影片會回 404，見 image_proxy.js。
// 只有一個候選時不放 srcset：descriptor 形狀與整合代理前逐字相同（代理關閉時
// 整條路徑的輸出完全不變），FallbackImage 的 `descriptor.srcset || [descriptor.src]`
// 本來就等價。
const imgurImage = (id, exts) => {
  const candidates = imgurCandidates(id, exts, getImageProxyConfig());
  return candidates.length > 1
    ? { type: "image", src: candidates[0], srcset: candidates }
    : { type: "image", src: candidates[0] };
};

const imgurMediaFromProbe = (id, kind) => {
  switch (kind) {
    case "video":
      return { type: "video", src: `https://i.imgur.com/${id}.mp4` };
    case "gif":
      return imgurImage(id, ["gif"]);
    case "static":
    case "maybeStatic":
      // 探測確認是真靜態圖，才敢吃 webp 優化（未探測前一律不敢碰）。
      return imgurImage(id, ["webp", "jpg"]);
    default:
      // 沒問到（unreachable）／非圖片回應：維持舊行為（.jpg 對圖片原檔仍拿得到原檔）。
      return imgurImage(id, ["jpg"]);
  }
};

// ext 可為 undefined（無副檔名）——那正是最危險的一類，必須與「明確寫著 .jpg」
// 區分開來，不可在呼叫端先補預設值。
const imgurMedia = (id, ext) => {
  // imgur 也託管影片直連（.mp4）。必須先於「圖片」判斷分流，否則會被塞進 <img>，
  // 永遠 decode 失敗 → 顯示「圖片載入失敗，點擊重試」。相簿路徑本來就有這個分流，
  // 單一連結漏掉（實例 i.imgur.com/8MYpXhr.mp4）。webm/ogg 衍生 imgur 不產（實測
  // 同 hash .webm 回 404），故不改寫副檔名，原樣交給 <video>。
  if (ext && RE_VIDEO_EXT.test(`.${ext}`)) {
    return { type: "video", src: `https://i.imgur.com/${id}.${ext}` };
  }
  if (!ext || !STATIC_IMGUR_EXT.has(ext)) {
    return imgurImage(id, [ext || "jpg"]);
  }
  return imgurImage(id, ["webp", ext]);
};

// 相簿 API 回傳的 link 是原副檔名直連；轉成 descriptor 讓相簿內的圖也吃到 webp
// 優先（相簿一次展開多張，最吃這個優化）。
const imgurAlbumMedia = (link) => {
  if (RE_VIDEO_EXT.test(link)) {
    return { type: "video", src: link };
  }
  const m = RE_IMGUR_SINGLE.exec(link);
  if (!m) {
    return { type: "image", src: link };
  }
  const [, id, ext] = m;
  return imgurMedia(id, ext && ext.toLowerCase());
};

const resolveImgurAlbum = (hash) => {
  const clientId =
    IMGUR_CLIENT_IDS[Math.floor(Math.random() * IMGUR_CLIENT_IDS.length)];
  return fetchJson(
    `https://api.imgur.com/3/album/${hash}?client_id=${clientId}`,
    "imgur album",
    { referrerPolicy: "no-referrer" },
  ).then((j) =>
    j.data && j.data.images ? j.data.images.map((i) => i.link) : [],
  );
};

// YouTube 的 t：秒數（90、90s）或 1h2m3s／1m30s／2m；認不出或 0 ⇒ 0（從頭播）。
const youtubeStartSeconds = (t) => {
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/i.exec(t || "");
  return m ? (m[1] || 0) * 3600 + (m[2] || 0) * 60 + Number(m[3] || 0) : 0;
};

// Ordered most-specific → most-generic. `.find` returns the first matching
// resolver, so the generic extension resolvers sit just above the default.
// Adding a new host = one entry here; no per-host rendering logic.
const imageUrlResolvers = [
  {
    /* imgur album / gallery */
    regex: RE_IMGUR_ALBUM,
    test(src) {
      return this.regex.test(src);
    },
    request(src) {
      const hash = src.match(this.regex)[1];
      return resolveImgurAlbum(hash).then((links) => ({
        type: "album",
        images: links.map(imgurAlbumMedia),
      }));
    },
  },
  {
    /* imgur single image (i.imgur.com/<id>.<ext> or imgur.com/<id>) */
    regex: RE_IMGUR_SINGLE,
    test(src) {
      return this.regex.test(src) && !/\/(?:a|gallery)\//i.test(src);
    },
    request(src) {
      const [, id, ext] = this.regex.exec(src);
      const e = ext && ext.toLowerCase();
      // 明確寫著影片或靜態圖副檔名 → 直接出，不多發探測請求（imgur 為影片型資產
      // 產的直連本來就是 .mp4，明寫 jpg/jpeg/png/webp 視為可信）。
      if (
        e &&
        (RE_VIDEO_EXT.test(`.${e}`) || STATIC_IMGUR_EXT.has(e) || e === "webp")
      ) {
        return Promise.resolve(imgurMedia(id, e));
      }
      // 無副檔名（imgur 分享連結的預設形式）／gif／gifv／未知 → HEAD 探測真實型別。
      return probeImgurAsset(id).then((kind) => {
        const media = imgurMediaFromProbe(id, kind);
        if (isImgurProbeRetryable(kind)) provisionalMedia.add(media);
        return media;
      });
    },
  },
  {
    /* twitter / X — request :orig with png/large/plain fallbacks.
       代理開啟時代理的 orig 排第一（twimg 對台灣吞吐 24–70 KB/s，:orig 直連常 30 s+），
       直連四候選原樣墊後，見 image_proxy.js#twimgCandidates。 */
    regex: RE_TWIMG,
    test(src) {
      return this.regex.test(src);
    },
    request(src) {
      const [, id, dotExt, queryExt] = this.regex.exec(src);
      const ext = twimgOrigFormat(dotExt || queryExt);
      const cfg = getImageProxyConfig();
      const srcset = twimgCandidates(id, ext, cfg);
      const out = { type: "image", src: srcset[0], srcset };
      // 預覽載剛好夠用的縮圖（image_fit.js）：各尺寸的候選先備好，掛載時量顯示框挑一個。
      // src／srcset 仍是原圖（hover 預覽、放大後換原圖都用它）；關掉時 descriptor 與以前逐字相同。
      if (isImageFitEnabled()) {
        out.fit = TWIMG_FIT_SIZES.map(([name, box]) => [
          name,
          box,
          twimgSizedCandidates(id, ext, name, cfg),
        ]);
      }
      return Promise.resolve(out);
    },
  },
  {
    /* meee.com.tw — real extension is unknown, try common ones */
    regex: RE_MEEE,
    test(src) {
      return this.regex.test(src);
    },
    request(src) {
      const [, id, ext] = this.regex.exec(src);
      const exts = [
        ...new Set(
          [ext, "jpg", "jpeg", "png", "gif"]
            .filter(Boolean)
            .map((e) => e.toLowerCase()),
        ),
      ];
      return Promise.resolve({
        type: "image",
        src: `https://i.meee.com.tw/${id}.${exts[0]}`,
        srcset: exts.map((e) => `https://i.meee.com.tw/${id}.${e}`),
      });
    },
  },
  {
    /* youtube (watch / youtu.be / embed / shorts / live) */
    regex:
      /(?:youtube\.com\/watch\?[^#]*[?&]?v=|youtu\.be\/|youtube\.com\/(?:embed|shorts|live)\/)([\w-]{9,12})/i,
    test(src) {
      return this.regex.test(src);
    },
    request(src) {
      const id = src.match(this.regex)[1];
      let embed = `https://www.youtube.com/embed/${id}`;
      // 直式 Shorts（/shorts/<id>）框要 9:16；其他一律 16:9（只決定框的比例）。
      let aspect = "16/9";
      try {
        const u = new URL(src, location.href);
        const start = youtubeStartSeconds(u.searchParams.get("t"));
        if (start) embed += `?start=${start}`;
        if (u.pathname.toLowerCase().startsWith("/shorts/")) aspect = "9/16";
      } catch (e) {
        // ignore malformed url
      }
      return Promise.resolve({
        type: "iframe",
        src: embed,
        aspect,
        poster: youtubePoster(id),
        facade: true,
      });
    },
  },
  {
    /* twitch clips */
    regex: /^https?:\/\/clips\.twitch\.tv\/([\w-]+)/i,
    test(src) {
      return this.regex.test(src);
    },
    request(src) {
      const id = src.match(this.regex)[1];
      return Promise.resolve({
        type: "iframe",
        src: `https://clips.twitch.tv/embed?clip=${id}&parent=${location.hostname}`,
        aspect: "16/9",
        // 沒有不用 API 就拿得到的縮圖 ⇒ 深色底＋播放鈕。
        facade: true,
      });
    },
  },
  {
    /* flickr */
    regex: /flic\.kr\/p\/(\w+)|flickr\.com\/photos\/[\w@]+\/(\d+)/,
    test(src) {
      return this.regex.test(src);
    },
    request(src) {
      const [, flickrBase58Id, flickrPhotoId] = src.match(this.regex);
      const photoId = flickrBase58Id
        ? flickrBase58Decode(flickrBase58Id)
        : flickrPhotoId;

      const apiURL = `https://api.flickr.com/services/rest/?${new URLSearchParams(
        {
          method: "flickr.photos.getInfo",
          api_key: "c8c95356e465b8d7398ff2847152740e",
          photo_id: photoId,
          format: "json",
          nojsoncallback: 1,
        },
      )}`;
      return fetchJson(apiURL, "flickr").then((data) => {
        if (!data.photo) {
          throw new Error("Not found");
        }
        const { farm, server: svr, id, secret } = data.photo;
        return {
          type: "image",
          src: `https://farm${farm}.staticflickr.com/${svr}/${id}_${secret}.jpg`,
        };
      });
    },
  },
  {
    /* tenor 分享頁（tenor.com/<code>.gif、tenor.com/view/<slug>-<id>）
       **必須排在下面兩條泛用副檔名 resolver 之前**：短連結雖以 .gif 結尾卻是 HTML
       頁（301 → /view/…），被「任意直連圖片」吃掉就會塞進 <img> 永遠載入失敗
       ——這正是本功能修的原始 bug。真實媒體位址只能由 Worker 解（tenor 頁面無 CORS、
       /view/ 又是 x-frame-options: DENY），見 src/js/tenor.js。 */
    regex: RE_TENOR,
    test(src) {
      return this.regex.test(src);
    },
    request(src) {
      const endpoint = tenorResolveUrl(src, getImageProxyConfig());
      // 代理關閉 → 不預覽（reject），**不可**掉回泛用規則，否則又變回破圖。
      if (!endpoint)
        return Promise.reject(new Error("tenor: resolver disabled"));
      return fetchJson(endpoint, "tenor").then((json) => {
        const descriptor = tenorMediaDescriptor(json);
        if (!descriptor) throw new Error("tenor: no media");
        return descriptor;
      });
    },
  },
  {
    /* catbox 直連圖（files.catbox.moe/<name>.<圖片副檔名>）：代理第一、原址墊底。
       影片副檔名 RE_CATBOX 不收，照舊落到下面的泛用影片 resolver 直連（Worker 不代理影片）。
       只有一個候選（代理關閉／不可代理）時不放 srcset：descriptor 與泛用圖片 resolver 逐字相同。 */
    regex: RE_CATBOX,
    test(src) {
      return this.regex.test(src);
    },
    request(src) {
      const [, name, ext] = this.regex.exec(src);
      const candidates = catboxCandidates(name, ext, getImageProxyConfig());
      return Promise.resolve(
        candidates.length > 1
          ? { type: "image", src: candidates[0], srcset: candidates }
          : { type: "image", src },
      );
    },
  },
  {
    /* any direct video link */
    test(src) {
      return RE_VIDEO_EXT.test(src);
    },
    request(src) {
      return Promise.resolve({ type: "video", src });
    },
  },
  {
    /* any direct image link — the generic catch-all that covers every host
       that serves a real image URL, with zero per-host code */
    test(src) {
      return RE_IMAGE_EXT.test(src);
    },
    request(src) {
      return Promise.resolve({ type: "image", src });
    },
  },
  {
    /* P110 一般網頁連結的預覽卡（標題＋縮圖＋網站名，取自對方網頁的分享資訊）。排在所有
       圖片／影片 resolver 之後、Default 之前：能開圖的照舊開圖，其餘合格的網頁才要卡。
       網頁讀不到別站 ⇒ 由圖片代理 Worker `/og` 代抓（src/js/link_card.js）；代理總開關或
       卡片開關關著 ⇒ test 不成立 ⇒ 落到 Default（跟以前一樣什麼都不畫）。
       同時最多 LINK_CARD_CONCURRENCY 個請求；排到時已經沒人要（捲過去了）就不打，見 link_card.js。 */
    isLinkCard: true,
    test(src) {
      return !!linkCardSource(
        src,
        getImageProxyConfig(),
        linkPreviewCardOn(),
        androidCanFetchOg(),
      );
    },
    request(src) {
      return linkCardLimiter(() => {
        if (!linkCardWanted(src)) throw new Error(LINK_CARD_STALE);
        // APK 認得 'fetchOg' ⇒ https 連結由原生直接抓（不經 Worker），見 link_card.linkCardSource。
        const source = linkCardSource(
          src,
          getImageProxyConfig(),
          linkPreviewCardOn(),
          androidCanFetchOg(),
        );
        if (!source) throw new Error("link-card: disabled");
        const loaded =
          source.kind === "native"
            ? androidFetchOg(src).then((json) => {
                if (!json) throw transientError("link-card: native failed");
                return json;
              })
            : fetchJson(source.url, "link-card", {
                referrerPolicy: "no-referrer",
              });
        return loaded.then((json) => {
          const descriptor = linkCardDescriptor(json, src);
          if (!descriptor) throw new Error("link-card: none");
          return descriptor;
        });
      });
    },
  },
  {
    /* Default: not previewable */
    isDefault: true,
    test() {
      return true;
    },
    request() {
      return Promise.reject(new Error("Unimplemented"));
    },
  },
];

export default ImagePreviewer;
