// 自動開圖最常打 i.imgur.com：開站先做完 DNS＋TLS（實測約 150ms），第一張圖少等一段。
// 關掉自動載圖、或行動網路點了才開時不連（關掉的承諾是「文章的圖零請求」，docs/android-app.md）⇒ 不能寫死在 index.html，
// 要等偏好套用完才問。圖片本身不帶 credentials，故不加 crossorigin。
import { imageLoadGateActive } from './image_load_gate';

export function preconnectImageHost() {
  if (imageLoadGateActive()) return;
  const link = document.createElement('link');
  link.rel = 'preconnect';
  link.href = 'https://i.imgur.com';
  document.head.appendChild(link);
}
