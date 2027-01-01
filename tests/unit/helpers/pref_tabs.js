import { fireEvent } from '@testing-library/react';

// 設定頁只畫打開過的分頁（PrefModal.jsx#LazyPanel）。要一次看好幾頁的測試先每一頁都點過，再回到第一頁；
// 只看一頁的自己點那一頁就好，不要用這支（每多畫一頁就多一份時間）。
export const openAllPrefTabs = () => {
  const tabs = [...document.querySelectorAll('.PrefModal [role="tab"]')];
  for (const tab of [...tabs.slice(1), tabs[0]]) fireEvent.click(tab);
};
