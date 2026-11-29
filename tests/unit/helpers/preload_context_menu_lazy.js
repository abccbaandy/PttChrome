// components/ContextMenu/index.jsx 以 React.lazy 載的對話框，在檔案層級先全部載好。
//
// 沒預載時，第一條打開某個 lazy 對話框的 case 要在 waitFor／findBy 預設的 1000ms 內付
// 冷載入（整批 unit 吃滿 CPU 時量過 >1s ⇒ 偶發紅，單獨重跑又綠）。檔案層級的 import
// 發生在 vitest 收集階段，不佔任何一條 case 的預算。
//
// 凡是 import ContextMenu 的測試檔都要 import 這支；清單與 index.jsx 的 lazy() 目標
// 是否一致由 tests/unit/module_load_cost.test.js 守護（新增 lazy 對話框要補在這）。
import "../../../src/components/ContextMenu/PrefModal";
import "../../../src/components/ContextMenu/CommandPalette";
import "../../../src/components/ContextMenu/SearchModal";
import "../../../src/components/ContextMenu/InputHelperModal";
import "../../../src/components/ContextMenu/LiveHelperModal";
import "../../../src/components/ContextMenu/LongPushModal";
