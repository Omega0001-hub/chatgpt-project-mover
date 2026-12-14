// content.js の英語表示・チュートリアル・評価依頼・更新お知らせ・ライトテーマのテスト
const fs = require('fs');
const path = require('path');
const assert = require('assert');

function makeEl(tag) {
  const classes = new Set();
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
    _classes: classes,
    classList: {
      toggle(c, force) { if (force === undefined ? !classes.has(c) : force) classes.add(c); else classes.delete(c); },
      contains(c) { return classes.has(c); },
    },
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

const store = {
  cpmTheme: 'light',
  cpmSeenVersion: '0.3.0', // 更新お知らせが出る状態
  cpmSuccessCount: 30, // 評価依頼のしきい値到達
};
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
global.chrome = {
  runtime: {
    onMessage: { addListener: (fn) => { onMessage = fn; } },
    lastError: null,
    getManifest: () => ({ version: '0.4.0' }),
    getURL: (p) => 'chrome-extension://testid/' + p,
  },
  i18n: { getUILanguage: () => 'en-US', getMessage: () => '' },
  storage: {
    local: {
      get: (k, cb) => cb({ [k]: store[k] }),
      set: (obj, cb) => { Object.assign(store, obj); if (cb) cb(); },
      remove: (k, cb) => { for (const key of [].concat(k)) delete store[key]; if (cb) cb(); },
    },
  },
};
const json = (v) => ({ ok: true, status: 200, json: async () => v, text: async () => JSON.stringify(v) });
global.fetch = async (url) => {
  const u = String(url);
  if (u.includes('/api/auth/session')) return json({ accessToken: 'T', account: { id: 'acc1' } });
  if (u.includes('/gizmos/snorlax/sidebar')) return json({ items: [], cursor: null });
  if (u.includes('/backend-api/conversations?')) return json({ items: [] });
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
const byId = (id) => find(document.body, (e) => e.id === id);
const text = (el) => (el.textContent || '') + (el.children || []).map((c) => (c && c.tagName ? text(c) : '')).join('');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  // 英語UI（ブラウザ言語 en）
  const titleEl = find(document.body, (e) => String(e.className).includes('cpm-title'));
  assert.strictEqual(text(titleEl), 'Project Bulk Mover', 'panel title in English: ' + text(titleEl));
  assert.strictEqual(byId('cpm-move').textContent, 'Move', 'move button in English');
  assert.strictEqual(byId('cpm-chatgpt').textContent, 'Let ChatGPT sort', 'sort button in English');
  assert.strictEqual(byId('cpm-version').textContent, 'v0.4.0', 'version shown in panel footer');
  assert(text(byId('cpm-links')).includes('Feedback / issues'), 'feedback link in footer');
  assert(text(byId('cpm-links')).includes('Donate'), 'donate link in footer');
  assert(text(byId('cpm-links')).includes('Privacy'), 'privacy link in footer');

  // ライトテーマ（設定 light）
  const rootEl = byId('cpm-root');
  assert(rootEl._classes.has('cpm-light'), 'light theme applied from settings');

  // 更新お知らせ（0.3.0 → 0.4.0）と評価依頼（累計30件）
  await sleep(50);
  const updateEl = byId('cpm-update');
  assert.strictEqual(updateEl.hidden, false, 'update notice shown once');
  assert(text(updateEl).includes('Updated to v0.4.0'), 'update notice text: ' + text(updateEl));
  updateEl.children[updateEl.children.length - 1].dispatch('click');
  assert.strictEqual(updateEl.hidden, true, 'update notice closed');
  assert.strictEqual(store.cpmSeenVersion, '0.4.0', 'seen version updated after closing');

  const ratingEl = byId('cpm-rating');
  assert.strictEqual(ratingEl.hidden, false, 'rating prompt shown at threshold');
  assert(text(ratingEl).includes('Rate'), 'rating buttons shown');
  ratingEl.children[ratingEl.children.length - 1].dispatch('click');
  assert.strictEqual(ratingEl.hidden, true, 'rating prompt closed');
  assert.strictEqual(store.cpmRatingDone, true, 'rating done flag stored (never shown again)');

  // パネルを開く → 初回チュートリアル
  onMessage({ type: 'cpm-toggle' }, {}, () => {});
  await sleep(80);
  assert(byId('cpm-status') && byId('cpm-list'), 'panel elements present after open');
  const tutorial = byId('cpm-tutorial');
  assert(tutorial, 'tutorial element exists');
  assert.strictEqual(tutorial.hidden, false, 'tutorial shown on first open');
  assert(text(tutorial).includes('Quick tour'), 'tutorial title in English: ' + text(tutorial));
  assert(text(tutorial).includes('Let ChatGPT sort'), 'tutorial step 1 explains sorting');
  assert.strictEqual(byId('cpm-chatgpt')._classes.has('cpm-tutorial-on'), true, 'chatgpt button highlighted');

  // スキップ → 二度と出ない
  const actions = tutorial.children[tutorial.children.length - 1];
  actions.children[0].dispatch('click'); // スキップ
  assert.strictEqual(tutorial.hidden, true, 'tutorial skipped/closed');
  assert.strictEqual(store.cpmTutorialSeen, true, 'tutorial seen flag stored');
  assert.strictEqual(byId('cpm-chatgpt')._classes.has('cpm-tutorial-on'), false, 'highlight cleared');

  // 読み込み状態の表示も英語
  await sleep(50);
  const status = byId('cpm-status').textContent;
  assert(!/件の/.test(status), 'status not Japanese: ' + status);

  

// Referenced i18n keys (content.js t('key') + page data-i18n attrs) must exist in both locales.
const ja = JSON.parse(fs.readFileSync(path.join(__dirname, '_locales/ja/messages.json'), 'utf8'));
const en = JSON.parse(fs.readFileSync(path.join(__dirname, '_locales/en/messages.json'), 'utf8'));
const js = fs.readFileSync(path.join(__dirname, 'content.js'), 'utf8');
const re = /\bt\(\s*'([^']+)'/g;
let m;
const keys = new Set();
while ((m = re.exec(js))) keys.add(m[1]);
for (const f of ['popup.html', 'welcome.html', 'options.html', 'changelog.html', 'privacy.html']) {
  const html = fs.readFileSync(path.join(__dirname, f), 'utf8');
  const r = /data-i18n(?:-ph|-title)?="([^"]+)"/g;
  let mm;
  while ((mm = r.exec(html))) keys.add(mm[1]);
}
const all = [...keys].sort();
const missingJa = all.filter((k) => !ja[k]);
const missingEn = all.filter((k) => !en[k]);
console.log('REF_TOTAL=' + all.length);
console.log('MISSING_JA=' + missingJa.length);
console.log('MISSING_EN=' + missingEn.length);
assert.deepStrictEqual(missingJa, [], 'missing JA keys: ' + missingJa.join(', '));
assert.deepStrictEqual(missingEn, [], 'missing EN keys: ' + missingEn.join(', '));
console.log('I18N SMOKE OK');

})().catch((e) => {
  console.error('I18N SMOKE FAIL:', e.stack || e.message);
  process.exit(1);
});
