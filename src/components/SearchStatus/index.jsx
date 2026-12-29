import { useEffect, useState } from "react";
import {
  IconSearch,
  IconPlus,
  IconX,
  IconStar,
  IconHistory,
} from "@tabler/icons-react";
import { i18n } from "../../js/i18n";
import { SEARCH_STATUS_ID } from "../../js/search_status";
import "./SearchStatus.css";

// 搜尋狀態列（邏輯在 js/search_status.js，設計見 docs/article-search.md「搜尋狀態列」）。
// 位置與顯示與否只從 pttchrome.searchStatus.onChange 來。
//
// 事件規則同 AidBackButton：mousedown preventDefault（不搶 #t 焦點）、滑鼠事件一律
// stopPropagation（App 的滑鼠入口在 window），App._onUploadLayer 也認 #searchStatus 放過。
const keepFocus = (e) => {
  e.preventDefault();
  e.stopPropagation();
};
const swallow = (e) => e.stopPropagation();

const KIND_KEY = {
  title: "searchStatus_title",
  author: "searchStatus_author",
  push: "searchStatus_push",
};

const withYear = (key, year) => i18n(key).replace("{year}", String(year));

// archive：{ year, miss, busy, busyYear }，封存文章的某一年才有。
export function searchStatusLabel(conds, archive) {
  const a = archive || {};
  if (a.busy)
    return a.busyYear
      ? withYear("searchStatus_busyYear", a.busyYear)
      : i18n("searchStatus_busyOlder");
  if (!conds || !conds.length) return i18n("searchStatus_unknown");
  const parts = conds.map((c) => i18n(KIND_KEY[c.kind]) + "「" + c.text + "」");
  const head = a.year
    ? withYear(a.miss ? "searchStatus_missYear" : "searchStatus_inYear", a.year)
    : i18n("searchStatus_searching");
  return head + parts.join("・");
}

// 文摘標示（P97）：只在手機列表卡片出現（判斷在 search_status.statusKind），同一個位置與事件規則。
// 「完整列表」＝替使用者按 Tab。
const DigestStatus = ({ ctl, mobile }) => (
  <div
    id={SEARCH_STATUS_ID}
    className={
      "nomouse_command searchStatus searchStatus--digest" +
      (mobile ? " searchStatus--mobile" : "")
    }
    data-search-status-kind="digest"
    role="status"
    onMouseDown={keepFocus}
    onMouseUp={swallow}
    onClick={swallow}
    onContextMenu={swallow}
  >
    <IconStar size={15} stroke={2} aria-hidden="true" />
    <span className="searchStatusLabel">{i18n("digestStatus_label")}</span>
    <button
      type="button"
      className="searchStatusBtn"
      data-search-status="leaveDigest"
      title={i18n("digestStatus_leaveTip")}
      onMouseDown={keepFocus}
      onClick={(e) => {
        e.stopPropagation();
        ctl.leaveDigest();
      }}
    >
      <span>{i18n("digestStatus_leave")}</span>
    </button>
  </div>
);

export const SearchStatus = ({ pttchrome }) => {
  const ctl = pttchrome && pttchrome.searchStatus;
  const [state, setState] = useState(() => (ctl ? ctl.state : null));

  useEffect(() => {
    if (!ctl || typeof ctl.onChange !== "function") return undefined;
    return ctl.onChange((s) => setState(s));
  }, [ctl]);

  if (!state || !state.visible) return null;
  if (state.kind === "digest")
    return <DigestStatus ctl={ctl} mobile={state.mobile} />;
  const label = searchStatusLabel(state.conds, state);
  return (
    <div
      id={SEARCH_STATUS_ID}
      className={
        "nomouse_command searchStatus" +
        (state.mobile ? " searchStatus--mobile" : "")
      }
      style={
        state.mobile
          ? undefined
          : { right: state.right + 8, top: state.top + 1 }
      }
      role="status"
      onMouseDown={keepFocus}
      onMouseUp={swallow}
      onClick={swallow}
      onContextMenu={swallow}
    >
      <IconSearch size={15} stroke={2} aria-hidden="true" />
      <span className="searchStatusLabel" title={label}>
        {label}
      </span>
      {state.older && !state.busy && (
        <button
          type="button"
          className="searchStatusBtn"
          data-search-status="older"
          title={i18n("searchStatus_olderTip")}
          onMouseDown={keepFocus}
          onClick={(e) => {
            e.stopPropagation();
            ctl.searchOlder();
          }}
        >
          <IconHistory size={14} stroke={2.2} aria-hidden="true" />
          <span>
            {state.olderYear
              ? withYear("searchStatus_olderYear", state.olderYear)
              : i18n("searchStatus_older")}
          </span>
        </button>
      )}
      {!state.miss && !state.busy && (
        <button
          type="button"
          className="searchStatusBtn"
          data-search-status="add"
          title={i18n("searchStatus_addTip")}
          onMouseDown={keepFocus}
          onClick={(e) => {
            e.stopPropagation();
            ctl.addCondition();
          }}
        >
          <IconPlus size={14} stroke={2.2} aria-hidden="true" />
          <span>{i18n("searchStatus_add")}</span>
        </button>
      )}
      {!state.busy && (
        <button
          type="button"
          className="searchStatusBtn searchStatusBtn--close"
          data-search-status="leave"
          title={i18n(
            state.miss ? "searchStatus_closeTip" : "searchStatus_leaveTip",
          )}
          aria-label={i18n(
            state.miss ? "searchStatus_closeTip" : "searchStatus_leaveTip",
          )}
          onMouseDown={keepFocus}
          onClick={(e) => {
            e.stopPropagation();
            ctl.leave();
          }}
        >
          <IconX size={15} stroke={2.2} aria-hidden="true" />
        </button>
      )}
    </div>
  );
};

export default SearchStatus;
