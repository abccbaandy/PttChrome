import { i18n } from "../../js/i18n";

// 側欄各區共用的小零件。
export const keepFocus = (e) => {
  e.preventDefault();
  e.stopPropagation();
};
export const swallow = (e) => {
  e.stopPropagation();
};

export const fmt = (key, vars) =>
  String(i18n(key) || "").replace(/\{(\w+)\}/g, (m, k) =>
    vars && vars[k] != null ? String(vars[k]) : m,
  );

export function Button({ className, onClick, children, ...rest }) {
  return (
    <button
      type="button"
      className={"toolsButton " + (className || "")}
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
