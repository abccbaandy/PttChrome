// 測試站的留言種子：把 comments.json 的每一則送進 nest.svc（docs/ptt-test-site.md「留言」）。
//
//   node seed_comments.mjs <nest.svc.sock> <看板>
//
// 為什麼不用 nest.ctl comment：它的時間一律是現在，而同一個人三分鐘內的下一則會被併進上一則
//（bof/service/nest/storage/engine.go#AddComment），做不出「同一個人連續幾則」，時間也不固定。
// 指令格式同 nest.ctl 送的那一份（bof/service/nest/daemon/server.go 的 CREATE_COMMENT 等）；帶 0 ＝ 不指定帳號編號。
import fs from 'node:fs';
import net from 'node:net';

const [sock, board] = process.argv.slice(2);
const seed = JSON.parse(fs.readFileSync(new URL('./comments.json', import.meta.url), 'utf8'));

// 一條連線一個指令；回 [第一行, 其餘]，不是 OK 就丟錯。
const call = (head, body = '') =>
  new Promise((resolve, reject) => {
    const got = [];
    const s = net.connect(sock, () => s.write(`${head}\n${body}`));
    s.setTimeout(20000, () => s.destroy(new Error(`${head}：20 秒沒有回應`)));
    s.on('data', (d) => got.push(d));
    s.on('error', reject);
    s.on('end', () => {
      const [first, ...rest] = Buffer.concat(got).toString('utf8').split('\n');
      if (first.startsWith('OK')) resolve([first, rest]);
      else reject(new Error(`${head}：${first}`));
    });
  });

const [, posts] = await call(`GET_POSTS ${board} 50 0`);
const post = posts.map((l) => l.split('\t')).find((f) => f[9] === seed.title);
if (!post) throw new Error(`${board} 板上沒有「${seed.title}」：${posts.join(' / ')}`);
const file = post[1];
const first = Date.parse(seed.firstAt) / 1000;

for (const [i, c] of seed.comments.entries()) {
  const at = first + i * seed.everySeconds;
  const [ok] = await call(`CREATE_COMMENT ${board} ${file} ${c.user} 0 127.0.0.1 ${at} ${Buffer.byteLength(c.text)} 3`, c.text);
  // OK <樓號> <時間> <分數> NEW|MERGED <編號>
  const [, floor, , , status] = ok.split(' ');
  if (Number(floor) !== i + 1 || status !== 'NEW') throw new Error(`第 ${i + 1} 則不是新的一樓：${ok}`);
}
for (const [i, c] of seed.comments.entries()) {
  if (c.deleted) await call(`DELETE_COMMENT_FILE ${board} ${file} ${i + 1} ${c.user} 0`);
  if (c.removed) await call(`REMOVE_COMMENT_FILE ${board} ${file} ${i + 1} ${seed.author} 0 ${c.removed}`);
}
console.log(`${board} ${file}：${seed.comments.length} 則留言`);
