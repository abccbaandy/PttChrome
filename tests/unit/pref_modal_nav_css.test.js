// 桌機設定頁左欄分類的 CSS 契約（src/components/ContextMenu/PrefModal.css）。
//
// Mantine default variant 的垂直分頁是「文字置中＋右緣 2px 線」：選中標記離文字很遠，
// 右欄內容又全部靠左，一眼看不出目前在哪一類。改成文字靠左、選中整列淡藍底＋左緣藍條。
// 這幾行都是「順手刪掉也不會有任何測試紅」的樣式，靜態鎖住：
//  (1) 分類文字靠左（覆寫 Mantine tabLabel 的 text-align:center）；
//  (2) 選中列有底色、邊框在左緣（不是 Mantine 預設的右緣）；
//  (3) 列表右緣那條 ::before 灰線拿掉；
//  (4) 顏色走 Mantine 變數，不硬編（暗色主題）；
//  (5) 只套桌機兩欄版，窄版（.PrefModal--narrow）不吃。
import fs from "node:fs";
import path from "node:path";

const CSS = fs.readFileSync(
  path.join(
    __dirname,
    "..",
    "..",
    "src",
    "components",
    "ContextMenu",
    "PrefModal.css",
  ),
  "utf8",
);
const STRIPPED = CSS.replace(/\/\*[\s\S]*?\*\//g, "");

const DESKTOP = ".PrefModal:not(.PrefModal--narrow) .PrefModal__Grid__Col--left";

// 取「選擇器完全等於 sel」那條規則的宣告區塊。
const ruleBody = (sel) => {
  for (const m of STRIPPED.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    const sels = m[1].split(",").map((s) => s.trim().replace(/\s+/g, " "));
    if (sels.includes(sel)) return m[2];
  }
  return null;
};

describe("桌機設定頁左欄分類樣式", () => {
  test("分類文字靠左", () => {
    const body = ruleBody(`${DESKTOP} .mantine-Tabs-tabLabel`);
    expect(body).not.toBeNull();
    expect(body).toMatch(/text-align:\s*(start|left)\s*;/);
  });

  test("分頁邊框只留左緣（選中藍條在文字那一側）", () => {
    const body = ruleBody(`${DESKTOP} .mantine-Tabs-tab`);
    expect(body).not.toBeNull();
    const m = body.match(/border-width:\s*([^;]+);/);
    expect(m).not.toBeNull();
    const [top, right, bottom, left] = m[1].trim().split(/\s+/);
    expect([top, right, bottom]).toEqual(["0", "0", "0"]);
    expect(left).not.toBe("0");
  });

  test("選中列有底色＋邊框色，且用 Mantine 變數", () => {
    const body = ruleBody(`${DESKTOP} .mantine-Tabs-tab[data-active]`);
    expect(body).not.toBeNull();
    expect(body).toMatch(/background-color:\s*var\(--mantine-[^)]*\)\s*;/);
    expect(body).toMatch(/border-color:\s*var\(--mantine-[^)]*\)\s*;/);
    expect(body).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
  });

  test("列表右緣的 ::before 分隔線拿掉", () => {
    const body = ruleBody(`${DESKTOP} .mantine-Tabs-list::before`);
    expect(body).not.toBeNull();
    expect(body).toMatch(/display:\s*none\s*;/);
  });

  test("窄版不吃這組樣式（只寫在 :not(.PrefModal--narrow) 底下）", () => {
    const loose = [...STRIPPED.matchAll(/([^{}]+)\{[^}]*\}/g)]
      .flatMap((m) => m[1].split(",").map((s) => s.trim()))
      .filter((s) => /mantine-Tabs-tabLabel|mantine-Tabs-tab\[data-active\]/.test(s))
      .filter((s) => !s.startsWith(".PrefModal:not(.PrefModal--narrow)"));
    expect(loose).toEqual([]);
  });
});
