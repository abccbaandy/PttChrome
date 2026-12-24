// 只給 unit-browser project（vitest.config.mjs），接在 setup.js 後面。node 的 unit 不載：
// jest-dom 的 matcher 要 DOM 才有意義，而它的載入成本每個測試檔都要付一次。
// jest-dom adds DOM matchers; testing-library sets IS_REACT_ACT_ENVIRONMENT and
// wraps render in act() itself, so no global React or test-renderer shim is needed.
import "@testing-library/jest-dom";
