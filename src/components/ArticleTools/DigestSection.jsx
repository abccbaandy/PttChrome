import { useEffect, useState } from "react";
import { i18n } from "../../js/i18n";
import { Button, fmt } from "./parts";

// 側欄的「整理留言」（js/comment_digest.js，設計見 docs/comment-digest.md）：一顆按鈕，按了才在原地開框。
// 模型寫的字一律當純文字放（React 的文字節點），不認網址、不認標記。
export function DigestSection({ digest }) {
  const [state, setState] = useState(digest.state);
  useEffect(() => digest.onChange(setState), [digest]);
  if (!state.available) return null;

  if (state.status === "idle") {
    return (
      <section className="toolsSection">
        <Button data-tools-digest-start onClick={() => digest.start()}>
          {i18n("digest_start")}
        </Button>
      </section>
    );
  }

  const running = state.status === "running";
  const done = state.status === "done";
  return (
    <section
      className="toolsSection toolsDigest"
      data-tools-digest={state.status}
    >
      <div className="toolsDigestHead">
        <h3>{i18n("digest_title")}</h3>
        {!running && (
          <Button
            className="toolsDigestClose"
            data-tools-digest-close
            aria-label={i18n("digest_close")}
            title={i18n("digest_close")}
            onClick={() => digest.close()}
          >
            ×
          </Button>
        )}
      </div>
      <div role="status">
        {running && fmt("digest_running", { total: state.total })}
        {state.status === "failed" && i18n("digest_failed_" + state.reason)}
        {done && (
          <>
            {fmt(
              state.used < state.total ? "digest_usedSome" : "digest_usedAll",
              { total: state.total, used: state.used },
            )}
            {!state.complete && <div>{i18n("digest_partial")}</div>}
          </>
        )}
      </div>
      {done && (
        <ul className="toolsDigestPoints">
          {state.points.map((p, i) => (
            <li key={i}>
              {p.text}
              <div className="toolsRow">
                {p.floors.map((f) => (
                  <Button
                    key={f.row}
                    className="toolsDigestFloor"
                    data-tools-digest-row={f.row}
                    onClick={() => digest.jumpTo(f.row)}
                  >
                    {fmt("digest_floor", { n: f.floor })}
                  </Button>
                ))}
              </div>
            </li>
          ))}
        </ul>
      )}
      {done && <p className="toolsDigestNote">{i18n("digest_note")}</p>}
      <Button
        data-tools-digest-action={running ? "stop" : "again"}
        onClick={() => (running ? digest.close() : digest.start(true))}
      >
        {i18n(running ? "digest_stop" : "digest_again")}
      </Button>
    </section>
  );
}
