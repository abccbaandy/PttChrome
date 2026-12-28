import { useState } from "react";
import { Button, Group, Text } from "@mantine/core";
import { i18n } from "../../js/i18n";
import { downloadAsFile } from "../../js/util";
import { unknownScreenFileName } from "../../js/unknown_screens";
import "./UnknownScreensList.css";

const pad2 = (n) => String(n).padStart(2, "0");
const when = (at) => {
  const d = new Date(at);
  return `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
};

// 設定 → 關於 的偵錯區：記下來的「認不出的畫面」（js/unknown_screens.js），一筆一顆存檔，全部清掉要按兩下。
// 馬上生效，跟設定的「儲存」無關。
export const UnknownScreensList = ({ unknownScreens }) => {
  const [list, setList] = useState(() => (unknownScreens ? unknownScreens.list() : []));
  const [asking, setAsking] = useState(false);
  if (!unknownScreens) return null;
  if (!list.length)
    return (
      <Text size="sm" c="dimmed" mb="xs" data-unknown-screens="0">
        {i18n("unknownScreens_empty")}
      </Text>
    );
  const onClear = () => {
    if (!asking) {
      setAsking(true);
      return;
    }
    unknownScreens.clear();
    setAsking(false);
    setList([]);
  };
  return (
    <div className="UnknownScreens" data-unknown-screens={list.length}>
      <Text size="sm">{i18n("unknownScreens_title")}</Text>
      <ul>
        {list.map((e) => (
          <li key={e.at}>
            <span>
              <time dateTime={new Date(e.at).toISOString()}>{when(e.at)}</time>{" "}
              {i18n("unknownScreens_row")
                .replace("{0}", () => e.board)
                .replace("{1}", String(e.rows))}
              {e.title && <small>{e.title}</small>}
            </span>
            <Button
              size="compact-sm"
              variant="default"
              aria-label={`${i18n("unknownScreens_save")} ${when(e.at)}`}
              onClick={() => downloadAsFile(unknownScreenFileName(e), unknownScreens.serialize(e))}
            >
              {i18n("unknownScreens_save")}
            </Button>
          </li>
        ))}
      </ul>
      <Text size="xs" c="dimmed">
        {i18n("unknownScreens_note")}
      </Text>
      <Group justify="flex-end" mt={4} mb="xs">
        <Button
          size="compact-sm"
          variant={asking ? "filled" : "default"}
          color={asking ? "red" : undefined}
          data-unknown-screens-clear
          onClick={onClear}
        >
          {i18n(asking ? "unknownScreens_clearConfirm" : "unknownScreens_clear")}
        </Button>
      </Group>
    </div>
  );
};

export default UnknownScreensList;
