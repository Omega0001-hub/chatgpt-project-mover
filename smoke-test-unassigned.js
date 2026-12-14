// 未分別一覧（UI改善プロンプト9）のテスト。
// 件数表示・未分別だけの一覧・新しい順・絞り込み・行ごとの手動移動・件数の減少を確認する。
const fs = require('fs');
const path = require('path');
const assert = require('assert');

function makeEl(tag) {
  return {
    tagName: String(tag).toUpperCase(),
    children: [],
    attrs: {},
    listeners: {},
    className: '',
    textContent: '',
    value: '',
    hidden: false,
    disabled: false,
    checked: false,
    classList: { toggle() {} },
    addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); },
    setAttribute(k, v) {
      this.attrs[k] = v;
      if (k === 'value') this.value = v;
      if (k === 'disabled') this.disabled = true;
      if (k === 'checked') this.checked = true;
      if (k === 'hidden') this.hidden = true;
      if (k === 'id') this.id = v;
    },
    append(...n) {
      for (const x of n) {
        if (typeof x === 'string') this.textContent += x;
        else this.children.push(x);
      }
    },
    replaceChildren(...n) { this.children = []; this.append(...n); },
    dispatch(ev, arg) { for (const fn of this.listeners[ev] || []) fn(arg || { target: this }); },
  };
}

const P = 'g-p-' + 'a'.repeat(32);
const calls = [];
const json = (v) => ({ ok: true, status: 200, json: async () => v, text: async () => JSON.stringify(v) });

global.window = globalThis;
global.document = {
  createElement: makeEl,
  createDocumentFragment: () => makeEl('#fragment'),
  body: makeEl('body'),
  querySelector: () => null,
};
global.location = { reload: () => {}, assign: () => {} };
global.confirm = () => true;
let onMessage = null;
global.chrome = { i18n: { getUILanguage: () => 'ja' },
  runtime: { onMessage: { addListener: (fn) => { onMessage = fn; } }, lastError: null },
  storage: { local: { get: (k, cb) => cb({}), set: (o, cb) => cb && cb(), remove: (k, cb) => cb && cb() } },
};
global.fetch = async (url, opts = {}) => {
  const u = String(url);
  calls.push({ u, method: opts.method || 'GET' });
  if (u.includes('/api/auth/session')) return json({ accessToken: 'T', account: { id: 'acc1' } });
  if (u.includes('/gizmos/snorlax/sidebar')) {
    return json({
      items: [
        {
          gizmo: {
            gizmo: { id: P, gizmo_type: 'snorlax', display: { name: 'Proj' }, current_user_permission: { can_write: true } },
          },
        },
      ],
      cursor: null,
    });
  }
  if (u.includes('/gizmos/') && u.includes('/conversations')) return json({ items: [], cursor: null });
  if (u.includes('/backend-api/conversations?')) {
    return json({
      items: [
        { id: 'chat-c', title: 'C gpt chat', gizmo_id: null, conversation_template_id: 'g-xyz', update_time: 1000 },
        { id: 'chat-a', title: 'A proj chat', gizmo_id: P, update_time: 500 },
        { id: 'chat-b', title: 'B free chat', gizmo_id: null, update_time: 400 },
        { id: 'chat-d', title: 'D free chat', gizmo_id: null, update_time: 300 },
        { id: 'chat-e', title: 'E free notes', gizmo_id: null, update_time: 200 },
      ],
    });
  }
  if (opts.method === 'PATCH') return json({ success: true });
  return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
};

eval(fs.readFileSync(path.join(__dirname, 'content.js'), 'utf8'));

function find(el, pred) {
  if (pred(el)) return el;
  for (const c of el.children) {
    if (c && c.tagName) {
      const hit = find(c, pred);
      if (hit) return hit;
    }
  }
  return null;
}
function collect(el, pred, out = []) {
  if (pred(el)) out.push(el);
  for (const c of el.children) if (c && c.tagName) collect(c, pred, out);
  return out;
}
const byId = (id) => find(document.body, (e) => e.id === id);
const text = (el) => (el.textContent || '') + (el.children || []).map((c) => (c && c.tagName ? text(c) : '')).join('');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  onMessage({ type: 'cpm-toggle' }, {}, () => {}); // パネルを開いて読み込みを開始
  await sleep(100);

  // 起動時: 未分別 3件（カスタムGPTの C は移動できないので数えない）
  assert.strictEqual(text(byId('cpm-unassigned-count')), '未分別 3件', 'unassigned count: ' + text(byId('cpm-unassigned-count')));

  // 「未分別を見る」→ 未所属だけ・新しい順
  byId('cpm-unassigned-btn').dispatch('click');
  assert.strictEqual(byId('cpm-unassigned-btn').textContent, '全チャットを見る', 'button toggles label');
  assert.strictEqual(byId('cpm-project').hidden, true, 'global project select hidden in unassigned view');
  let items = collect(byId('cpm-list'), (e) => String(e.className).includes('cpm-pitem'));
  assert.strictEqual(items.length, 4, '4 unassigned chats listed: ' + items.length);
  const firstRow = collect(items[0], (e) => String(e.className).includes('cpm-row'))[0];
  assert(text(firstRow).includes('C gpt chat'), 'newest first: ' + text(firstRow));
  assert(text(firstRow).includes('カスタムGPT（移動不可）'), 'custom GPT row has the reason');

  const cBox = find(items[0], (e) => e.tagName === 'INPUT');
  const cSel = items[0].children[items[0].children.length - 1];
  assert.strictEqual(cBox.disabled, true, 'custom GPT cannot be checked');
  assert.strictEqual(cSel.disabled, true, 'custom GPT cannot be moved');
  const bItem = items.find((it) => text(it).includes('B free chat'));
  assert(text(bItem).includes('1970/01/01'), 'updated date shown: ' + text(bItem));

  // 絞り込み
  byId('cpm-filter').value = 'B free';
  byId('cpm-filter').dispatch('input');
  await sleep(250);
  items = collect(byId('cpm-list'), (e) => String(e.className).includes('cpm-pitem'));
  assert.strictEqual(items.length, 1, 'filter narrows unassigned list');

  // 行ごとの移動先を選ぶとチェックも入る → まとめて移動
  byId('cpm-filter').value = '';
  byId('cpm-filter').dispatch('input');
  await sleep(250);
  items = collect(byId('cpm-list'), (e) => String(e.className).includes('cpm-pitem'));
  const b = items.find((it) => text(it).includes('B free chat'));
  const bSel = b.children[b.children.length - 1];
  bSel.value = P;
  bSel.dispatch('change');
  assert.strictEqual(find(b, (e) => e.tagName === 'INPUT').checked, true, 'choosing a target checks the row');
  assert.strictEqual(text(byId('cpm-progress')), '1/3件選択', 'progress counts unassigned rows');

  calls.length = 0;
  byId('cpm-move').dispatch('click');
  await sleep(800);
  const patches = calls.filter((c) => c.method === 'PATCH');
  assert.strictEqual(patches.length, 1, 'manual move from unassigned list: ' + patches.length);
  assert.strictEqual(patches[0].u, '/backend-api/conversation/chat-b');
  assert.strictEqual(text(byId('cpm-unassigned-count')), '未分別 2件', 'count decreased after a move');

  // 残りも移動 → 全て分別済み
  items = collect(byId('cpm-list'), (e) => String(e.className).includes('cpm-pitem'));
  for (const it of items) {
    const sel = it.children[it.children.length - 1];
    if (sel.disabled) continue;
    sel.value = P;
    sel.dispatch('change');
  }
  assert.strictEqual(text(byId('cpm-progress')), '2/2件選択', 'both remaining rows selected');
  calls.length = 0;
  byId('cpm-move').dispatch('click');
  await sleep(1600);
  assert.strictEqual(calls.filter((c) => c.method === 'PATCH').length, 2, 'two remaining chats moved');
  assert.strictEqual(text(byId('cpm-unassigned-count')), '全て分別済み', 'all classified');

  // 全件表示に戻す
  byId('cpm-unassigned-btn').dispatch('click');
  assert.strictEqual(byId('cpm-project').hidden, false, 'global project select back');
  items = collect(byId('cpm-list'), (e) => String(e.className).includes('cpm-row'));
  assert.strictEqual(items.length, 5, 'all chats listed again: ' + items.length);

  console.log('UNASSIGNED SMOKE OK');
})().catch((e) => {
  console.error('SMOKE FAIL:', e.stack || e.message);
  process.exit(1);
});
