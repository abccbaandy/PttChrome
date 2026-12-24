import { useState, useEffect } from "react";
import { IconArrowBackUp } from "@tabler/icons-react";
import { i18n } from "../../js/i18n";
import "../AidBackButton/AidBackButton.css";
import "./FloorBackButton.css";

// 點 >>12 跳過去之後的「回到剛才的位置（#31）」（js/floor_jump.js）。外觀與位置同「返回原文」
// （AidBackButton）；兩顆同時在時排在它下面。滑鼠事件規則也同它（不搶 #t 焦點、不外洩到 window）。
const keepFocus = (e) => {
  e.preventDefault();
  e.stopPropagation();
};
const swallow = (e) => {
  e.stopPropagation();
};

export const FloorBackButton = ({ pttchrome }) => {
  const ctl = pttchrome && pttchrome.floorJump;
  const [state, setState] = useState(() => (ctl && ctl.state) || null);
  useEffect(() => (ctl ? ctl.onChange(setState) : undefined), [ctl]);

  if (!state || !state.visible) return null;
  return (
    <button
      type="button"
      id="floorBackButton"
      className="nomouse_command aidBackButton floorBackButton"
      onMouseDown={keepFocus}
      onMouseUp={swallow}
      onClick={(e) => {
        e.stopPropagation();
        ctl.back();
      }}
    >
      <IconArrowBackUp size={18} stroke={2} aria-hidden="true" />
      <span className="aidBackButtonLabel">
        {i18n("floorJump_back").replace("#floor#", String(state.floor))}
      </span>
    </button>
  );
};

export default FloorBackButton;
