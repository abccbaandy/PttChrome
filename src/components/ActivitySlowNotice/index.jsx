import { useCallback, useEffect, useState } from "react";
import { i18n } from "../../js/i18n";
import {
  ACTIVITY_SLOW_ID,
  isActivitySlowTarget,
  slowNoticeSlot,
} from "../../js/activity_slow";
import "./ActivitySlowNotice.css";

// 「PTT 限速中」的小提示＋點開的說明（邏輯在 js/activity_slow.js，設計見 docs/activity-slow.md）。
// 桌機放在終端機以外的空白（slowNoticeSlot），手機由 MobileAppBar 以 inline 渲染在標題左邊。
//
// 不是 modal；事件規則同水球收件匣：mousedown preventDefault（不搶 #t 焦點）、滑鼠事件
// stopPropagation，滾輪由 App._onUploadLayer 放過（它認 #activitySlowNotice）。
const keepFocus = (e) => {
  e.preventDefault();
  e.stopPropagation();
};
const swallow = (e) => e.stopPropagation();

const withTime = (key, time) => String(i18n(key)).replace("{time}", time);

// 終端機的框、左欄、首頁儀表板任何一個變了就重算位置。沒在限速（active false）什麼都不量。
function useSlot(pttchrome, active) {
  const [place, setPlace] = useState(null);
  const measure = useCallback(() => {
    const main = pttchrome.view && pttchrome.view.mainDisplay;
    if (!main) return;
    const split = pttchrome.splitReader && pttchrome.splitReader.state;
    const home = pttchrome.homeDashboard && pttchrome.homeDashboard.state;
    const next = slowNoticeSlot({
      main: main.getBoundingClientRect(),
      pane: !!(split && split.visible && !split.collapsed),
      home: !!(home && home.visible),
    });
    setPlace((cur) =>
      JSON.stringify(cur) === JSON.stringify(next) ? cur : next,
    );
  }, [pttchrome]);
  useEffect(() => {
    if (!active) return undefined;
    measure();
    window.addEventListener("resize", measure);
    const offs = [pttchrome.splitReader, pttchrome.homeDashboard].map((f) =>
      f && typeof f.onChange === "function" ? f.onChange(measure) : null,
    );
    const main = pttchrome.view && pttchrome.view.mainDisplay;
    const ro = main ? new ResizeObserver(measure) : null;
    if (ro) ro.observe(main);
    return () => {
      window.removeEventListener("resize", measure);
      offs.forEach((off) => off && off());
      if (ro) ro.disconnect();
    };
  }, [pttchrome, active, measure]);
  return place;
}

export const ActivitySlowNotice = ({ pttchrome, inline = false }) => {
  const ctl = pttchrome && pttchrome.activitySlow;
  const [slow, setSlow] = useState(() => (ctl ? ctl.current() : null));
  const [mobile, setMobile] = useState(() => !!(pttchrome && pttchrome.mobile));
  const [open, setOpen] = useState(false);

  useEffect(() => (ctl ? ctl.onChange(setSlow) : undefined), [ctl]);
  useEffect(() => {
    if (!pttchrome || typeof pttchrome.onMobileChange !== "function")
      return undefined;
    setMobile(!!pttchrome.mobile);
    return pttchrome.onMobileChange((m) => setMobile(!!m));
  }, [pttchrome]);

  const shown = !!slow && inline === mobile;
  const place = useSlot(pttchrome, shown && !inline);
  useEffect(() => {
    if (!shown) setOpen(false);
  }, [shown]);
  // 點外面收起（不吞那一下）。
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => {
      if (!isActivitySlowTarget(e.target)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown, true);
    document.addEventListener("touchstart", onDown, true);
    return () => {
      document.removeEventListener("mousedown", onDown, true);
      document.removeEventListener("touchstart", onDown, true);
    };
  }, [open]);

  if (!shown || (!inline && !place)) return null;

  const time = slow.time;
  const full = time
    ? withTime("activitySlow_titleUntil", time)
    : i18n("activitySlow_title");
  const slot = inline ? "bar" : place.slot;
  return (
    <div
      id={ACTIVITY_SLOW_ID}
      className="nomouse_command activitySlow"
      data-slot={slot}
      style={inline ? undefined : place.style}
      onMouseDown={keepFocus}
      onMouseUp={swallow}
      onClick={swallow}
    >
      <button
        type="button"
        className="activitySlowChip"
        aria-label={full}
        aria-expanded={open}
        title={full}
        onClick={() => setOpen((v) => !v)}
      >
        {slot === "top" ? (
          <span className="activitySlowFull">{full}</span>
        ) : (
          <>
            <span className="activitySlowWord">
              {i18n("activitySlow_short")}
            </span>
            {time && slot !== "edge" ? (
              <span className="activitySlowTime">{time}</span>
            ) : null}
          </>
        )}
      </button>
      {open ? (
        <section className="activitySlowCard" role="dialog" aria-label={full}>
          <strong>{full}</strong>
          <p>{i18n("activitySlow_what")}</p>
          <p>{i18n("activitySlow_paused")}</p>
          {slow.reason ? (
            <p className="activitySlowReason">
              {i18n("activitySlow_reason")}
              {slow.reason}
            </p>
          ) : null}
          <p className="activitySlowNote">
            {i18n(time ? "activitySlow_noteUntil" : "activitySlow_noteUnknown")}
          </p>
          <div className="activitySlowActions">
            <button
              type="button"
              data-slow-clear=""
              onClick={() => ctl.clear("user")}
            >
              {i18n("activitySlow_clear")}
            </button>
            <button
              type="button"
              data-slow-close=""
              onClick={() => setOpen(false)}
            >
              {i18n("activitySlow_close")}
            </button>
          </div>
        </section>
      ) : null}
    </div>
  );
};

export default ActivitySlowNotice;
