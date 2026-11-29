// getLang：瀏覽器語系標記 → app 的兩個語系（zh_tw／en_us）。
// 繁中不只 zh-TW：港澳（zh-HK／zh-MO）與帶 script 的 zh-Hant-*（Safari／macOS 常回這種）
// 都是繁體使用者，要給中文；en-GB／en-AU… 是英文使用者，要給英文，不能因為認不出就跳到
// 下一個偏好（["en-GB", "zh-TW"] 原本會選到中文）。
// 簡中（zh-CN／zh-Hans／zh-SG）與光禿的 zh 不在這次決定範圍，維持原樣：跳過看下一個偏好。
import { getLang } from "../../src/js/i18n";

const navProto = Object.getPrototypeOf(navigator);

afterEach(() => vi.restoreAllMocks());

function langFor(languages) {
  vi.spyOn(navProto, "languages", "get").mockReturnValue(languages);
  return getLang();
}

test.each([
  [["zh-TW"], "zh_tw"],
  [["zh-tw"], "zh_tw"],
  [["zh-HK"], "zh_tw"],
  [["zh-MO"], "zh_tw"],
  [["zh-Hant"], "zh_tw"],
  [["zh-Hant-TW"], "zh_tw"],
  [["zh-Hant-HK"], "zh_tw"],
  [["en-US"], "en_us"],
  [["en"], "en_us"],
  [["en-GB", "zh-TW"], "en_us"],
  [["fr-FR", "zh-HK"], "zh_tw"],
  [["zh-CN", "en-US"], "en_us"],
  [["zh-Hans-TW", "en-US"], "en_us"],
  [["ja-JP"], "en_us"],
  [[], "en_us"],
])("%j → %s", (languages, want) => {
  expect(langFor(languages)).toBe(want);
});
