// 測試站的留言種子：把 comments.json 的每一則送進 nest.svc（docs/ptt-test-site.md「留言」）。
//
//   node seed_comments.mjs <nest.svc.sock> <看板>
//
// 為什麼不用 nest.ctl comment：它的時間一律是現在，而同一個人三分鐘內的下一則會被併進上一則
//（bof/service/nest/storage/engine.go#AddComment），做不出「同一個人連續幾則」，時間也不固定。
// 指令與欄位見 upstream bof/service/nest/README.md「Protocol」，線上格式見 bof/lib/svcmsg/svcmsg.go：
//   <指令> <後面共幾 bytes>\n，接著每個欄位 <名稱> <值的 bytes>\n<值>\n；回應的第一行是 OK 或 ERR。
import fs from 'node:fs';
import net from 'node:net';

const [sock, board] = process.argv.slice(2);
const seed = JSON.parse(fs.readFileSync(new URL('./comments.json', import.meta.url), 'utf8'));

const encode = (cmd, fields) => {
  const body = Buffer.concat(
    Object.entries(fields).map(([k, v]) => {
      const value = Buffer.from(String(v), 'utf8');
      return Buffer.concat([Buffer.from(`${k} ${value.length}\n`), value, Buffer.from('\n')]);
    })
  );
  return Buffer.concat([Buffer.from(`${cmd} ${body.length}\n`), body]);
};
// 回 [第一行的字, [[名稱, 值], …]]；同一個名稱可以重複（清單）。
const decode = (buf) => {
  let at = 0;
  const head = () => {
    const end = buf.indexOf(10, at);
    if (end < 0) throw new Error(`看不懂的回應：${buf.subarray(at, at + 80)}`);
    const [name, size] = buf.toString('utf8', at, end).split(' ');
    at = end + 1;
    return [name, Number(size)];
  };
  const [status] = head();
  const fields = [];
  while (at < buf.length) {
    const [key, size] = head();
    fields.push([key, buf.toString('utf8', at, at + size)]);
    at += size + 1;
  }
  return [status, fields];
};

// 一條連線一個指令；回欄位，不是 OK 就丟錯。
const call = (cmd, args) =>
  new Promise((resolve, reject) => {
    const got = [];
    const s = net.connect(sock, () => s.write(encode(cmd, args)));
    s.setTimeout(20000, () => s.destroy(new Error(`${cmd}：20 秒沒有回應`)));
    s.on('error', reject);
    const finish = () => {
      try {
        const [status, fields] = decode(Buffer.concat(got));
        if (status === 'OK') resolve(fields);
        else reject(new Error(`${cmd}：${JSON.stringify(fields)}`));
      } catch (e) {
        reject(e);
      }
    };
    // 服務答完不關連線（同一條可以接著問）⇒ 收滿第一行寫的長度就收工。
    s.on('data', (d) => {
      got.push(d);
      const buf = Buffer.concat(got);
      const end = buf.indexOf(10);
      if (end >= 0 && buf.length >= end + 1 + Number(buf.toString('utf8', 0, end).split(' ')[1])) s.end();
    });
    s.on('close', (failed) => failed || finish());
  });
const get = (fields, key) => (fields.find(([k]) => k === key) || [])[1];

// 清單是每一篇的欄位接在一起，每一篇從 post_id 開始。
const posts = [];
for (const [k, v] of await call('GET_POSTS', { community_name: board, limit: 50, bbs_all: 1 })) {
  if (k === 'post_id') posts.push({});
  posts[posts.length - 1][k] = v;
}
const post = posts.find((p) => p.name === seed.title);
if (!post) throw new Error(`${board} 板上沒有「${seed.title}」：${posts.map((p) => p.name).join(' / ')}`);
const post_id = post.post_id;
const first = Date.parse(seed.firstAt) / 1000;

for (const [i, c] of seed.comments.entries()) {
  const ok = await call('CREATE_COMMENT', {
    post_id,
    creator_name: c.user,
    bbs_ip: '127.0.0.1',
    published_at: first + i * seed.everySeconds,
    content: c.text,
  });
  if (Number(get(ok, 'bbs_floor')) !== i + 1 || get(ok, 'bbs_merged') === '1')
    throw new Error(`第 ${i + 1} 則不是新的一樓：${JSON.stringify(ok)}`);
}
for (const [i, c] of seed.comments.entries()) {
  const comment = { post_id, bbs_floor: i + 1 };
  if (c.deleted) await call('DELETE_COMMENT', { ...comment, person_name: c.user });
  if (c.removed) await call('REMOVE_COMMENT', { ...comment, person_name: seed.author, reason: c.removed });
}
console.log(`${board} ${post_id}：${seed.comments.length} 則留言`);
