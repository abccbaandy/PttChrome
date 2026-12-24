import { useMemo } from "react";
import ImagePreviewer, {
  isLinkCardUrl,
  isPreviewableUrl,
  requestPreview,
} from "../ImagePreviewer";
import { i18n } from "../../js/i18n";
import { preparePost } from "../../js/compose_post";

// 「寫文章」頁的預覽：真的會送出去的字（compose_post.preparePost），照 PTT 的 80 格寬折行，
// 圖片網址下面放圖。一般網頁不畫預覽卡：那是看文章時才抓的。
const URL_RE = /(https?:\/\/[^\s]+)/;

const Line = ({ text }) => {
  const parts = text.split(URL_RE);
  return (
    <>
      <div className="composePreviewLine">
        {parts.map((s, i) =>
          i % 2 ? (
            <span key={i} className="composePreviewUrl">
              {s}
            </span>
          ) : (
            s
          ),
        )}
      </div>
      {parts
        .filter((s, i) => i % 2 && isPreviewableUrl(s) && !isLinkCardUrl(s))
        .map((s, i) => (
          <div key={i} className="composePreviewMedia">
            <ImagePreviewer
              request={requestPreview(s)}
              component={ImagePreviewer.Inline}
            />
          </div>
        ))}
    </>
  );
};

export const ComposePreview = ({ draft }) => {
  const post = useMemo(() => preparePost(draft), [draft]);
  return (
    <div
      className="composePreview"
      data-key="__composePreview"
      role="region"
      aria-label={i18n("compose_preview")}
    >
      <div className="composePreviewPage">
        <div className="composePreviewTitle">
          {i18n("compose_title")}
          {"  "}
          {post.kind ? `[${post.kind}] ` : ""}
          {post.title}
        </div>
        {post.lines.length ? (
          post.lines.map((l, i) => <Line key={i} text={l} />)
        ) : (
          <div className="composePreviewLine">
            {i18n("compose_previewEmpty")}
          </div>
        )}
      </div>
    </div>
  );
};

export default ComposePreview;
