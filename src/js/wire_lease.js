// @ts-check
// 線路使用權（架構 review A2 步驟 b，docs/wire-send.md「線路使用權」）。
//
// 替使用者送多步序列的功能（搜尋、重新整理、跳到第一篇未讀、設為已讀、稍後再讀、首頁抓
// 我的最愛…）在序列跑完前要佔住線路：期間使用者的鍵一律吞掉＋提示（serialized_op_gate），
// 不然中間插進來的 byte 會被 PTT 的 typeahead 吃掉或打進 prompt。
//
// 以前每個功能各自在 core 上掛一個 `xxxInFlight` 旗標，serialized_op_gate 再逐一列舉、
// 提示字也寫在閘門裡 ⇒ 每加一個送鍵功能就要記得回去改閘門。現在改成**向線路取得使用權**：
// 功能帶著自己的提示字與逾時來拿，閘門只問「現在有沒有人拿著」，不用認識任何一個功能。
//
// 相容：`core[owner]` 仍鏡像成 true／false（owner 就是舊的旗標欄位名），給只讀它的人用
// （search_status、e2e 的 `__app.searchInFlight === false`）。**寫它只准經這裡**，
// 守護 tests/unit/wire_lease.test.js（靜態掃 src）。
//
// 多人同時拿著 ⇒ 提示給最早拿的那個（搬家前是固定優先序，搜尋最前）。多步序列的送出口
// （article_search.submitSerializedSteps）在別人拿著時不送，正常不會並存；保底照順序給。

/** 沒給提示字時的保底（不准無聲吞鍵）。 */
export const LEASE_FALLBACK_HINT = '指令處理中，請稍候…';

/**
 * @typedef {{ hint: string, timer: ReturnType<typeof setTimeout> | null }} WireLease
 * @typedef {Record<string, any> & { _wireLeases?: Map<string, WireLease> }} LeaseCore
 */

/**
 * @param {LeaseCore} core
 * @returns {Map<string, WireLease>}
 */
function leasesOf(core) {
  if (!core._wireLeases) core._wireLeases = new Map();
  return core._wireLeases;
}

/**
 * 取得（或續約）線路使用權。同一個 owner 再拿一次＝續約：換提示字、逾時重算，
 * 排隊順序不變。maxMs 到了自動放掉，防任何一條收尾漏掉造成永久吞鍵。
 * @param {LeaseCore} core
 * @param {string} owner 舊旗標欄位名（例 'unreadJumpInFlight'），也是鏡像欄位
 * @param {string} hint 被擋下時給使用者看的提示
 * @param {number} maxMs
 */
export function acquireWire(core, owner, hint, maxMs) {
  if (!core || !owner) return;
  const leases = leasesOf(core);
  const prev = leases.get(owner);
  if (prev && prev.timer) clearTimeout(prev.timer);
  /** @type {WireLease} */
  const lease = { hint: hint || LEASE_FALLBACK_HINT, timer: null };
  if (maxMs > 0) {
    lease.timer = setTimeout(function() {
      if (leases.get(owner) === lease) releaseWire(core, owner);
    }, maxMs);
  }
  leases.set(owner, lease);
  core[owner] = true;
}

/**
 * 放掉使用權（沒拿著也可以叫）。
 * @param {LeaseCore} core
 * @param {string} owner
 */
export function releaseWire(core, owner) {
  if (!core || !owner) return;
  const leases = core._wireLeases;
  const lease = leases && leases.get(owner);
  if (lease) {
    if (lease.timer) clearTimeout(lease.timer);
    leases.delete(owner);
  }
  core[owner] = false;
}

// --- session 型持有者（A2 步驟 c） -------------------------------------------
//
// AID 跳文、長推文、登出、略過進板畫面自己有 session 物件，「線路是不是被它佔著」由 session
// 自己的狀態（active／busy）決定，而且狀態轉換散在十幾條收尾路徑上。這類不走 acquire／release
// （漏一條就永久吞鍵），而是**建構時登記一次「怎麼問我」**：閘門每次問的時候現算，
// session 狀態就是唯一真相，不可能跟使用權不同步。
//
// 排序是搬家前閘門寫死的順序（AID 最前），排在 acquireWire 拿的使用權前面。
// 新的 session 型功能要在這裡加一個名次；一般多步序列用 acquireWire 就好，不必來這裡。

/** session 型持有者的名次（小的先給提示）。 */
export const SESSION_WIRE_RANK = Object.freeze({
  aidNavigation: 10,
  longPush: 20,
  commentEdit: 22,
  userCard: 23,
  composePost: 25,
  postEdit: 26,
  favOrder: 27,
  logout: 30,
  boardNoteSkip: 40,
  listSession: 100,
  boardListSession: 110
});

// 名次從這裡起＝列表好讀／看板列表平滑捲動的凍結交易：排在 acquireWire 的使用權**後面**
// （搜尋、重新整理、前已讀後未讀在列表上就是交給凍結交易跑，提示要說使用者按的那件事），
// 而且鍵盤分派可以略過它們（exceptLists）。
const LIST_RANK = 100;

/**
 * @typedef {{ owner: string, rank: number, hintOf: () => (string | null | undefined) }} WireHolder
 */

/**
 * session 建構時登記：hintOf() 回非空字串＝現在佔著線路（字串就是提示），回 null／空＝沒佔著。
 * 同一個 owner 再登記一次＝換成新的（session 重建時舊的不會殘留）。
 * @param {LeaseCore | null | undefined} core
 * @param {keyof typeof SESSION_WIRE_RANK} owner
 * @param {() => (string | null | undefined)} hintOf
 */
export function holdWireWhile(core, owner, hintOf) {
  if (!core || typeof hintOf !== 'function') return;
  const rank = SESSION_WIRE_RANK[owner];
  if (rank === undefined) throw new Error('wire_lease: 沒有名次的 session 持有者 ' + owner);
  /** @type {WireHolder[]} */
  const prev = core._wireHolders || [];
  const holders = prev.filter(function(h) {
    return h.owner !== owner;
  });
  holders.push({ owner: owner, rank: rank, hintOf: hintOf });
  holders.sort(function(a, b) {
    return a.rank - b.rank;
  });
  core._wireHolders = holders;
}

/**
 * 現在拿著線路的人的提示字；沒人拿著回 null。session 型持有者先問（照名次），再來是使用權
 * （照先來後到），最後是列表的凍結交易。
 * @param {(LeaseCore & { _wireHolders?: WireHolder[] }) | null | undefined} core
 * @param {{ exceptLists?: boolean, exceptOwner?: string }} [opts] exceptLists＝不問列表的凍結交易
 *   （只給鍵盤分派用：列表自己的 onKeyDown 會吞鍵＋提示，還要放行複製這類瀏覽器快捷鍵、作廢忙時點的
 *   那一下）；exceptOwner＝不問這個 session 型持有者（它自己問「除了我還有沒有別人」）
 * @returns {string | null}
 */
export function wireLeaseHint(core, opts) {
  if (!core) return null;
  const except = opts && opts.exceptOwner;
  /** @type {WireHolder[]} */
  const holders = (core._wireHolders || []).filter((h) => h.owner !== except);
  for (const h of holders) {
    const hint = h.rank < LIST_RANK && h.hintOf();
    if (hint) return hint;
  }
  const leases = core._wireLeases;
  const first = leases && leases.values().next();
  if (first && !first.done) return first.value.hint;
  if (opts && opts.exceptLists) return null;
  for (const h of holders) {
    const hint = h.rank >= LIST_RANK && h.hintOf();
    if (hint) return hint;
  }
  return null;
}
