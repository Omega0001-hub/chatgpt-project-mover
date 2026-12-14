// content.js の簡易スモークテスト（DOM と fetch をスタブ）
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const SRC = path.join(__dirname, 'content.js');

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
const store = {};
let newChatLink = null;

global.window = globalThis;
global.document = {
  createElement: makeEl,
  createDocumentFragment: () => makeEl('#fragment'),
  body: makeEl('body'),
  querySelector: (sel) => (newChatLink && sel === '[data-testid="create-new-chat-button"]' ? newChatLink : null),
};
global.location = {
  reload: () => { global.__reloads = (global.__reloads || 0) + 1; },
  assign: (u) => { global.__assigns = (global.__assigns || 0) + 1; global.__assignUrl = u; },
};
global.confirm = () => true;
let onMessage = null;
global.chrome = { i18n: { getUILanguage: () => 'ja' },
  runtime: {
    onMessage: { addListener: (fn) => { onMessage = fn; } },
  },
  storage: {
    local: {
      get: (k, cb) => cb({ [k]: store[k] }),
      set: (obj, cb) => { Object.assign(store, obj); if (cb) cb(); },
      remove: (k, cb) => { delete store[k]; if (cb) cb(); },
    },
  },
};
const projectList = [{ id: P, name: 'Proj', canWrite: true }];
global.fetch = async (url, opts = {}) => {
  const u = String(url);
  calls.push({ u, method: opts.method || 'GET', body: opts.body });
  console.log('FETCH', opts.method || 'GET', u);
  if (u.includes('/api/auth/session')) return json({ accessToken: 'T', account: { id: 'acc1' } });
  if (opts.method === 'POST' && u === '/backend-api/projects') {
    const name = JSON.parse(opts.body).name;
    const id = 'g-p-' + (name === 'SchoolX' ? 'c' : 'b').repeat(32);
    projectList.push({ id, name, canWrite: true });
    return json({ resource: { gizmo: { id, display: { name } } } });
  }
  if (u.includes('/gizmos/snorlax/sidebar')) {
    return json({
      items: projectList.map((p) => ({
        gizmo: { gizmo: { id: p.id, gizmo_type: 'snorlax', display: { name: p.name }, current_user_permission: { can_write: true } } },
      })),
      cursor: null,
    });
  }
  if (u.includes('/gizmos/') && u.includes('/conversations')) return json({ items: [{ id: 'chat-a', title: 'A' }], cursor: null });
  if (u.includes('/backend-api/conversations?')) {
    return json({
      items: [
        { id: 'chat-a', title: 'A proj chat', gizmo_id: P },
        { id: 'chat-b', title: 'B free chat', gizmo_id: null },
        { id: 'chat-c', title: 'C gpt chat', gizmo_id: null, conversation_template_id: 'g-xyz' },
        { id: 'chat-d', title: 'D failing chat', gizmo_id: null },
        { id: 'chat-e', title: 'E free notes', gizmo_id: null },
      ],
    });
  }
  if (opts.method === 'PATCH') {
    // chat-d は「移動に失敗する例」。取り消し（gizmo_id: null）は成功させる
    if (u.includes('chat-d') && JSON.parse(opts.body || '{}').gizmo_id === P) {
      return { ok: false, status: 500, json: async () => ({}), text: async () => '{"detail":"boom"}' };
    }
    return json({ success: true });
  }
  return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
};

eval(fs.readFileSync(SRC, 'utf8'));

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
const byId = (id) => find(document.body, (e) => e.id === id);
const text = (el) => (el.textContent || '') + (el.children || []).map((c) => (c && c.tagName ? text(c) : '')).join('');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  // 拡張アイコン → popup.js → content.js のトグル
  assert(typeof onMessage === 'function', 'message listener registered');
  assert.strictEqual(byId('cpm-open'), null, 'floating open button removed');
  assert.strictEqual(byId('cpm-panel').hidden, true, 'panel starts hidden');

  // 応答を返す = ポップアップが「chatgpt.com のタブ」と判定できる
  const toggle = () => {
    let resp;
    onMessage({ type: 'cpm-toggle' }, {}, (r) => { resp = r; });
    return resp;
  };
  assert.deepStrictEqual(toggle(), { ok: true }, 'toggle answers the popup');
  await sleep(50);
  assert.strictEqual(byId('cpm-panel').hidden, false, 'panel opened by icon message');
  toggle();
  assert.strictEqual(byId('cpm-panel').hidden, true, 'panel closed by icon message');
  toggle();
  await sleep(50);
  assert.strictEqual(byId('cpm-panel').hidden, false, 'panel reopened');
  assert.strictEqual(onMessage({ type: 'cpm-other' }, {}, () => {}), undefined, 'other messages ignored');

  const list = byId('cpm-list');
  assert(list, 'list');
  console.log('status:', byId('cpm-status').textContent);
  console.log('list children:', list.children.length, list.children.map((c) => c.tagName + ':' + c.className).join(' | '));
  const all = [];
  (function walk(e) { if (String(e.className).includes('cpm-row')) all.push(e); (e.children || []).forEach(walk); })(list);
  assert.strictEqual(all.length, 5, '5 rows rendered');

  const projTag = find(list, (e) => String(e.className).includes('cpm-tag--proj'));
  assert(projTag && text(projTag).includes('Proj'), 'already-in-project badge');

  const rowsOff = all.filter((r) => String(r.className).includes('cpm-row--off'));
  assert.strictEqual(rowsOff.length, 1, 'custom GPT row disabled');
  const cBox = find(rowsOff[0], (e) => e.tagName === 'INPUT');
  assert.strictEqual(cBox.disabled, true, 'custom GPT checkbox disabled');

  const rowFor = (id) => all.find((r) => find(r, (e) => e.attrs['data-id'] === id));
  rowFor('chat-b').children[0].dispatch('change', { target: { checked: true } });
  rowFor('chat-d').children[0].dispatch('change', { target: { checked: true } });
  assert.strictEqual(byId('cpm-progress').textContent, '2/5件選択');

  byId('cpm-project').value = P;
  calls.length = 0;
  byId('cpm-move').dispatch('click');
  await sleep(1600);

  const patches = calls.filter((c) => c.method === 'PATCH');
  assert.strictEqual(patches.length, 2, '2 PATCH sent');
  assert.strictEqual(patches[0].u, '/backend-api/conversation/chat-b');
  assert.deepStrictEqual(JSON.parse(patches[0].body), { gizmo_id: P });

  const done = byId('cpm-done');
  assert.strictEqual(done.hidden, false, 'result shown');
  const result = find(done, (e) => String(e.className).includes('cpm-result'));
  assert(text(result).includes('成功 1'), 'result text: ' + text(result));
  assert(text(result).includes('失敗 1'), 'result text: ' + text(result));
  assert(text(result).includes('処理 2/2件'), 'result text: ' + text(result));
  const fails = find(done, (e) => String(e.className).includes('cpm-fails'));
  assert(text(fails).includes('D failing chat'), 'failure title listed');
  assert(text(fails).includes('HTTP 500'), 'failure reason listed');
  assert.strictEqual(global.__reloads || 0, 0, 'no auto reload when a move failed');
  assert(!text(done).includes('null'), 'no "null" in the result box');
  rowFor('chat-d').children[0].dispatch('change', { target: { checked: false } });

  // ---- ChatGPT に分別させる（プロンプト生成 → 貼り付け取り込み） ----
  let clipboardText = '';
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { clipboard: { writeText: async (t) => { clipboardText = t; } } },
  });

  const paste = byId('cpm-paste');
  const proposal = byId('cpm-proposal');
  byId('cpm-chatgpt').dispatch('click');
  await sleep(50);

  assert.strictEqual(paste.hidden, false, 'paste block shown');
  assert.strictEqual(list.hidden, true, 'list hidden in paste mode');
  assert(clipboardText.includes('1. '), 'prompt has numbered titles');
  assert(clipboardText.includes('- Proj'), 'prompt includes existing project');
  assert(clipboardText.includes('{"assignments":[{"chat":1,"project":"プロジェクト名"}]}'), 'prompt has output format');
  assert.strictEqual((clipboardText.match(/^\d+\. /gm) || []).length, 2, 'two free chats in prompt');
  assert(byId('cpm-paste-info').textContent.includes('対象 2件'), 'target count shown');

  // コピー完了が一目で分かるバナー＋手順＋新規チャットボタン
  const banner = byId('cpm-copied');
  assert(banner, 'copy banner exists');
  assert.strictEqual(banner.hidden, false, 'copy banner shown');
  assert(text(banner).includes('✅ プロンプトをコピーしました！'), 'big copy message: ' + text(banner));
  const steps = find(banner, (e) => String(e.className).includes('cpm-steps'));
  assert(steps && steps.children.length === 3, '3 numbered steps');
  assert(text(steps).includes('ChatGPTの新規チャットを開く'), 'step 1 text');
  assert(text(steps).includes('貼り付けて送信する'), 'step 2 text');
  assert(text(steps).includes('返ってきたJSONを下の欄に貼る'), 'step 3 text');
  const newChat = byId('cpm-newchat');
  assert(newChat && newChat.tagName === 'BUTTON', 'new chat is a button');
  assert.strictEqual(byId('cpm-paste-text').className, 'cpm-needs-paste', 'paste box highlighted until JSON is pasted');
  assert(store.cpmPendingPaste && store.cpmPendingPaste.chats.length === 2, 'paste-wait state saved on copy');

  // 新規チャット: ChatGPT自身のリンクをクリックして同じタブ内で移動（パネルが残る）
  let linkClicks = 0;
  newChatLink = { click() { linkClicks++; } };
  global.__assigns = 0;
  byId('cpm-newchat').dispatch('click');
  assert.strictEqual(linkClicks, 1, 'in-app new chat link clicked');
  assert.strictEqual(global.__assigns, 0, 'no page navigation for new chat');
  assert.strictEqual(byId('cpm-panel').hidden, false, 'panel stays open');
  assert.strictEqual(byId('cpm-paste').hidden, false, 'paste view stays');
  assert.strictEqual(byId('cpm-paste-text').className, 'cpm-needs-paste', 'paste box still glowing');

  // リンクが見つからない環境では同じタブで遷移し、保存済み状態から復元する
  newChatLink = null;
  byId('cpm-newchat').dispatch('click');
  assert.strictEqual(global.__assigns, 1, 'fallback navigates in the same tab');
  assert.strictEqual(global.__assignUrl, 'https://chatgpt.com/', 'fallback target');

  byId('cpm-paste-text').value =
    'かしこまりました。\n```json\n{"assignments":[{"chat":2,"project":"Proj"},{"chat":1,"project":"未分類"},{"chat":9,"project":"X"},{"chat":2,"project":"Y"}]}\n```\n以上です。';
  byId('cpm-paste-text').dispatch('input');
  assert.strictEqual(byId('cpm-paste-text').className, '', 'highlight cleared once text is pasted');
  byId('cpm-import').dispatch('click');
  await sleep(50);
  assert(!store.cpmPendingPaste, 'pending state cleared after import');

  assert.strictEqual(paste.hidden, true, 'paste block hidden after import');
  assert.strictEqual(proposal.hidden, false, 'proposal shown after import');
  assert(byId('cpm-status').textContent.includes('範囲外 1'), 'out-of-range counted: ' + byId('cpm-status').textContent);
  assert(byId('cpm-status').textContent.includes('重複 1'), 'duplicate counted');

  const items = [];
  (function walk(e) { if (String(e.className).includes('cpm-pitem')) items.push(e); (e.children || []).forEach(walk); })(proposal);
  assert.strictEqual(items.length, 2, '2 imported proposals: ' + items.length);

  const groups = [];
  (function walk(e) { if (String(e.className).includes('cpm-group')) groups.push(text(e)); (e.children || []).forEach(walk); })(proposal);
  assert(groups.some((g) => g.includes('→ Proj')), 'imported group: ' + groups.join(','));
  assert(groups.some((g) => g.includes('未分類')), 'unclassified group last: ' + groups.join(','));
  assert(groups.some((g) => g.includes('（1件）')), 'group count shown: ' + groups.join(','));

  // 折りたたみと全チェック
  const heads = [];
  (function walk(e) { if (String(e.className) === 'cpm-group') heads.push(e); (e.children || []).forEach(walk); })(proposal);
  const head = heads.find((hd) => text(hd).includes('→ Proj'));
  const section = find(proposal, (e) => String(e.className) === 'cpm-section' && text(e).includes('→ Proj'));
  const gbody = section.children[1];
  head.dispatch('click');
  assert.strictEqual(gbody.hidden, true, 'group collapsed');
  assert(find(head, (e) => String(e.className).includes('cpm-garrow')).textContent === '▶', 'arrow ▶ when collapsed');
  head.dispatch('click');
  assert.strictEqual(gbody.hidden, false, 'group expanded');
  assert(find(head, (e) => String(e.className).includes('cpm-garrow')).textContent === '▼', 'arrow ▼ when expanded');

  const selOf = (it) => it.children[it.children.length - 1];
  const boxOf = (it) => find(it, (e) => e.tagName === 'INPUT');
  const projRow = items.find((it) => selOf(it).value === P);
  const miscRow = items.find((it) => selOf(it).value === '');
  assert(projRow && boxOf(projRow).checked === true, 'existing project matched and checked');
  assert(miscRow && boxOf(miscRow).checked === false, '未分類 unchecked');

  const gcheck = find(head, (e) => String(e.className).includes('cpm-gcheck'));
  gcheck.checked = false;
  gcheck.dispatch('change');
  assert.strictEqual(boxOf(projRow).checked, false, 'group uncheck clears rows');
  gcheck.checked = true;
  gcheck.dispatch('change');
  assert.strictEqual(boxOf(projRow).checked, true, 'group check checks rows');

  calls.length = 0;
  byId('cpm-apply').dispatch('click');
  await sleep(30);
  // 確認は 1 回だけ（作成・件数・移動先ごとの件数をまとめて表示）
  assert.strictEqual(byId('cpm-confirm').hidden, false, 'single confirm dialog shown');
  const confirmBody = text(byId('cpm-confirm'));
  assert(confirmBody.includes('移動するチャット: 1件'), 'confirm shows move count: ' + confirmBody);
  assert(confirmBody.includes('移動先ごとの件数'), 'confirm shows per-target counts');
  byId('cpm-confirm-ok').dispatch('click');
  await sleep(900);
  const importedPatch = calls.filter((c) => c.method === 'PATCH');
  assert.strictEqual(importedPatch.length, 1, 'only approved chat moved');
  assert.strictEqual(importedPatch[0].u, '/backend-api/conversation/chat-e');
  assert(!calls.some((c) => c.method === 'POST'), 'no project created for import');
  assert.strictEqual(proposal.hidden, true, 'proposal closed after import apply');

  // ---- 分類し直しモード（所属済みも含める） ----
  const reclass = byId('cpm-reclass');
  reclass.checked = true; // デフォルト OFF の確認は下で行う
  calls.length = 0;
  byId('cpm-chatgpt').dispatch('click');
  await sleep(50);

  assert.strictEqual(paste.hidden, false, 'paste block shown (reclass)');
  assert(clipboardText.includes('（現在: Proj）'), 'current project shown in prompt');
  assert.strictEqual((clipboardText.match(/^\d+\. .*（現在: /gm) || []).length, 3, '3 assigned chats listed');
  assert(clipboardText.includes('現在の所属が正しいとは限らない'), 'reclass instruction in prompt');
  assert(byId('cpm-paste-info').textContent.includes('所属済みも対象'), 'info says reclass on');

  byId('cpm-paste-text').value =
    '{"assignments":[{"chat":1,"project":"Proj"},{"chat":2,"project":"SchoolX"},{"chat":3,"project":"未分類"},{"chat":4,"project":"Proj"}]}';
  byId('cpm-import').dispatch('click');
  await sleep(50);

  const reItems = [];
  (function walk(e) { if (String(e.className).includes('cpm-pitem')) reItems.push(e); (e.children || []).forEach(walk); })(proposal);
  assert.strictEqual(reItems.length, 4, '4 reclass proposals: ' + reItems.length);
  const boxes = reItems.map((it) => find(it, (e) => e.tagName === 'INPUT'));
  assert.strictEqual(boxes.filter((b) => b.checked).length, 1, 'only changed rows checked');
  assert.strictEqual(boxes.filter((b) => b.disabled).length, 2, 'unchanged rows disabled');
  const offRows = reItems.filter((it) => find(it, (e) => String(e.className).includes('cpm-prow--off')));
  assert.strictEqual(offRows.length, 2, 'unchanged rows greyed');
  const sameTags = [];
  (function walk(e) { if (text(e) === '変更なし' && e.hidden !== true) sameTags.push(e); (e.children || []).forEach(walk); })(proposal);
  assert.strictEqual(sameTags.length, 2, '「変更なし」shown on 2 rows');

  // 変更がある行だけ表示（表示だけの絞り込み）
  assert.strictEqual(byId('cpm-changed-only-label').hidden, false, 'changed-only filter available');
  byId('cpm-changed-only').checked = true;
  byId('cpm-changed-only').dispatch('change');
  const shownChanged = [];
  (function walk(e) { if (String(e.className).includes('cpm-pitem')) shownChanged.push(e); (e.children || []).forEach(walk); })(proposal);
  assert.strictEqual(shownChanged.length, 2, 'changed-only filter hides unchanged rows: ' + shownChanged.length);
  assert(shownChanged.some((it) => text(it).includes('B free chat')), 'changed row stays visible');
  byId('cpm-changed-only').checked = false;
  byId('cpm-changed-only').dispatch('change');

  calls.length = 0;
  byId('cpm-apply').dispatch('click');
  byId('cpm-apply').dispatch('click'); // 連打しても重複作成しない
  await sleep(30);
  const reConfirm = text(byId('cpm-confirm'));
  assert(reConfirm.includes('SchoolX'), 'confirm lists the project to create: ' + reConfirm);
  assert(reConfirm.includes('移動先ごとの件数'), 'confirm shows per-target counts');
  byId('cpm-confirm-ok').dispatch('click');
  await sleep(1000);

  const posts = calls.filter((c) => c.method === 'POST');
  assert.strictEqual(posts.length, 1, 'double click creates the project once: ' + posts.length);
  assert.strictEqual(JSON.parse(posts[0].body).name, 'SchoolX');
  assert(calls.some((c) => c.u.includes('/gizmos/snorlax/sidebar')), 'project list refetched after create');
  const patches3 = calls.filter((c) => c.method === 'PATCH');
  assert.strictEqual(patches3.length, 1, 'only the reclassified chat moved: ' + patches3.length);
  assert.strictEqual(patches3[0].u, '/backend-api/conversation/chat-b');
  assert.deepStrictEqual(JSON.parse(patches3[0].body), { gizmo_id: 'g-p-' + 'c'.repeat(32) });

  // ---- 同名プロジェクトが既にあれば作成せず既存を使う ----
  byId('cpm-chatgpt').dispatch('click');
  await sleep(50);
  byId('cpm-paste-text').value =
    '{"assignments":[{"chat":1,"project":"Proj"},{"chat":2,"project":"SchoolX"},{"chat":3,"project":"SchoolX"},{"chat":4,"project":"Proj"}]}';
  byId('cpm-import').dispatch('click');
  await sleep(50);
  calls.length = 0;
  byId('cpm-apply').dispatch('click');
  await sleep(30);
  byId('cpm-confirm-ok').dispatch('click');
  await sleep(1000);
  assert(!calls.some((c) => c.method === 'POST'), 'existing SchoolX reused (no POST)');
  const dupPatch = calls.filter((c) => c.method === 'PATCH');
  assert.strictEqual(dupPatch.length, 1, 'only the changed row moved: ' + dupPatch.length);
  assert.strictEqual(dupPatch[0].u, '/backend-api/conversation/chat-d');
  assert.deepStrictEqual(JSON.parse(dupPatch[0].body), { gizmo_id: 'g-p-' + 'c'.repeat(32) });

  // ---- 取り消し（直前の振り分けを元に戻す） ----
  assert.strictEqual(byId('cpm-undo').hidden, false, 'undo button visible after a move');
  assert(Array.isArray(store.cpmLastMoveLog) && store.cpmLastMoveLog.length === 1, 'move log saved to storage');
  assert.strictEqual(store.cpmLastMoveLog[0].from, null, 'log keeps the previous project id');
  calls.length = 0;
  byId('cpm-undo').dispatch('click');
  await sleep(50);
  assert.strictEqual(byId('cpm-confirm').hidden, false, 'undo asks before moving back');
  assert(text(byId('cpm-confirm')).includes('取り消し'), 'undo dialog text');
  byId('cpm-confirm-ok').dispatch('click');
  await sleep(900);
  const undoPatch = calls.filter((c) => c.method === 'PATCH');
  assert.strictEqual(undoPatch.length, 1, 'undo patches once: ' + undoPatch.length);
  assert.strictEqual(undoPatch[0].u, '/backend-api/conversation/chat-d');
  assert.deepStrictEqual(JSON.parse(undoPatch[0].body), { gizmo_id: null }, 'unassigned chat goes back to unassigned');
  assert.strictEqual(byId('cpm-undo').hidden, true, 'undo button hidden after undo');
  // ---- 絞り込み → 手動移動 → 全件成功で自動再読み込み ----
  byId('cpm-filter').value = 'B free';
  byId('cpm-filter').dispatch('input');
  await sleep(250);
  const filtered = [];
  (function walk(e) { if (String(e.className).includes('cpm-row')) filtered.push(e); (e.children || []).forEach(walk); })(byId('cpm-list'));
  assert.strictEqual(filtered.length, 1, 'filter narrows to 1 row: ' + filtered.length);
  assert(text(filtered[0]).includes('B free chat'), 'filtered row is chat-b');

  find(filtered[0], (e) => e.tagName === 'INPUT').dispatch('change', { target: { checked: true } });
  byId('cpm-project').value = P;
  await sleep(300); // 前のテストの自動再読み込みタイマーを消化してから数える
  global.__reloads = 0;
  calls.length = 0;
  byId('cpm-move').dispatch('click');
  await sleep(600);
  assert.strictEqual(global.__reloads, 0, 'reload waits ~2s (not immediate)');
  await sleep(2400);
  assert((global.__reloads || 0) >= 1, 'auto reload after all-success move');
  const finalPatch = calls.filter((c) => c.method === 'PATCH');
  assert.strictEqual(finalPatch.length, 1, 'manual move patched chat-b');
  assert.strictEqual(finalPatch[0].u, '/backend-api/conversation/chat-b');
  const result2 = find(byId('cpm-done'), (e) => String(e.className).includes('cpm-result'));
  assert(text(result2).includes('完了: 成功 1件'), 'big success text: ' + text(result2));
  assert(text(byId('cpm-done')).includes('2秒後に自動で再読み込み'), 'reload notice shown');

  // ---- 再読み込み後の復元（拡張のローカルストレージ） ----
  store.cpmPendingPaste = {
    at: Date.now(),
    info: '対象 2件',
    chats: [
      { id: 'chat-b', title: 'B free chat', projectId: null },
      { id: 'chat-e', title: 'E free notes', projectId: null },
    ],
  };
  delete global.__cpmLoaded;
  const freshBody = makeEl('body');
  global.document = {
    createElement: makeEl,
    createDocumentFragment: () => makeEl('#fragment'),
    body: freshBody,
    querySelector: () => null,
  };
  eval(fs.readFileSync(SRC, 'utf8'));
  await sleep(300);

  const freshId = (id) => find(freshBody, (e) => e.id === id);
  assert(freshId('cpm-panel') && freshId('cpm-panel').hidden === false, 'panel restored after reload');
  assert.strictEqual(freshId('cpm-paste').hidden, false, 'paste view restored');
  assert.strictEqual(freshId('cpm-paste-text').className, 'cpm-needs-paste', 'paste box glowing after restore');
  assert(text(freshId('cpm-copied')).includes('貼り付け待ちです'), 'restore banner: ' + text(freshId('cpm-copied')));
  assert(text(freshId('cpm-status')).includes('貼り付け待ち'), 'restore status: ' + text(freshId('cpm-status')));
  assert(!freshId('cpm-auto'), 'auto toggle removed');

  console.log('SMOKE OK');
  console.log('result:', text(result));
})().catch((e) => {
  console.error('SMOKE FAIL:', e.message);
  process.exit(1);
});
