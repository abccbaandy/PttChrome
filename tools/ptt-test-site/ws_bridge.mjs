// dev server 的 /bbs 改接本機測試站（tools/ptt-test-site/start.sh）：WebSocket ⇄ TCP 127.0.0.1:<port>。
// 只有設了 env PTT_TEST_SITE_PORT 才掛（vite.config.mjs），平常與正式版都不會用到。
// frame 處理共用 SSH relay 的實作；目的地恆為本機，不收 host ⇒ 不會變成開放代理。
import net from 'node:net';
import { handleUpgrade } from '../ssh-relay/ptt-ssh-relay.mjs';

export function testSitePort(env = process.env) {
  const n = Number(env.PTT_TEST_SITE_PORT || 0);
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : 0;
}

export function attachTestSite(httpServer, port) {
  httpServer.on('upgrade', (req, socket, head) => {
    if (String(req.url || '').split('?')[0] !== '/bbs') return;
    handleUpgrade(req, socket, head, { connect: () => net.connect(port, '127.0.0.1') });
  });
}
