// 拡張ページ（welcome/options）と manifest・_locales の簡易テスト
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const root = __dirname;

// manifest の定番構成
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
assert.strictEqual(manifest.default_locale, 'ja', 'default_locale ja');
assert.strictEqual(manifest.version, '0.4.0', 'version 0.4.0');
assert(manifest.permissions.includes('contextMenus'), 'contextMenus permission');
assert.strictEqual(manifest.background.service_worker, 'background.js', 'service worker');
assert.strictEqual(manifest.options_ui.page, 'options.html', 'options page');
assert.strictEqual(manifest.commands['toggle-panel'].suggested_key.default, 'Ctrl+Shift+P', 'shortcut');
assert.strictEqual(manifest.commands['toggle-panel'].suggested_key.mac, 'Command+Shift+P', 'shortcut mac');
assert.strictEqual(manifest.name, '__MSG_appName__', 'localized name');

// _locales のキー一致
const ja = JSON.parse(fs.readFileSync(path.join(root, '_locales/ja/messages.json'), 'utf8'));
const en = JSON.parse(fs.readFileSync(path.join(root, '_locales/en/messages.json'), 'utf8'));
assert.deepStrictEqual(Object.keys(en).sort(), Object.keys(ja).sort(), 'locale keys match');
for (const k of ['appName', 'ctxOpenPanel', 'cmdTogglePanel', 'welcomeTitle', 'panelTitle']) {
  assert(ja[k]?.message && en[k]?.message, 'locale has ' + k);
}
assert.notStrictEqual(ja.panelTitle.message, en.panelTitle.message, 'translations differ');

// 必要なページが揃っている
for (const f of ['welcome.html', 'options.html', 'privacy.html', 'changelog.html', 'page-i18n.js', 'pages.css', 'background.js', 'docs/uninstall.html', 'docs/privacy.html', 'CHANGELOG.md']) {
  assert(fs.existsSync(path.join(root, f)), 'exists: ' + f);
}
assert(fs.readFileSync(path.join(root, 'docs/uninstall.html'), 'utf8').includes('github.com/Omega0001-hub/chatgpt-project-mover/issues/new'), 'uninstall page posts to GitHub Issue');
assert(fs.readFileSync(path.join(root, 'welcome.html'), 'utf8').includes('pinStep2'), 'welcome has pin instructions');

// ---- page-i18n.js: 英語設定で data-i18n が置き換わる ----
function makeFakeEl(dataset) {
  return { dataset, textContent: 'JP', attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } };
}
const i18nEls = [makeFakeEl({ i18n: 'welcomeTitle' }), makeFakeEl({ i18nPh: 'filterPh' })];
global.window = globalThis;
global.document = {
  documentElement: { lang: '' },
  querySelectorAll: (sel) => (sel === '[data-i18n]' ? [i18nEls[0]] : sel === '[data-i18n-ph]' ? [i18nEls[1]] : []),
};
const storageCalls = [];
global.chrome = {
  storage: {
    local: {
      get: async () => ({ cpmLang: 'en' }),
      set: (obj, cb) => { storageCalls.push(['set', obj]); cb && cb(); },
      remove: (k, cb) => { storageCalls.push(['remove', k]); cb && cb(); },
    },
  },
  runtime: {
    getURL: (p) => p,
    getManifest: () => ({ version: '0.4.0' }),
    lastError: null,
  },
  i18n: { getUILanguage: () => 'ja-JP' },
};
global.fetch = async (url) => {
  const rel = String(url).replace(/^chrome-extension:\/\/[^/]+\//, '');
  const file = path.join(root, rel);
  return { ok: true, json: async () => JSON.parse(fs.readFileSync(file, 'utf8')) };
};

(async () => {
  eval(fs.readFileSync(path.join(root, 'page-i18n.js'), 'utf8'));
  const lang = await window.applyPageI18n();
  assert.strictEqual(lang, 'en', 'stored en wins over UI ja');
  assert.strictEqual(i18nEls[0].textContent, en.welcomeTitle.message, 'welcomeTitle translated');
  assert.strictEqual(i18nEls[1].attrs.placeholder, en.filterPh.message, 'placeholder translated');
  assert.strictEqual(global.document.documentElement.lang, 'en', 'html lang updated');

  // ---- options.js: 保存とリセット ----
  const els = {};
  const getEl = (id) => (els[id] ||= { id, value: '', hidden: false, href: '', textContent: '', listeners: {}, addEventListener(ev, fn) { this.listeners[ev] = fn; } });
  global.document = {
    documentElement: { lang: '' },
    getElementById: getEl,
    querySelectorAll: () => [],
  };
  globeStorageInit();
  function globeStorageInit() {
    chrome.storage.local.get = (keys, cb) => cb({ cpmLang: 'ja', cpmTheme: 'dark' });
  }
  eval(fs.readFileSync(path.join(root, 'options.js'), 'utf8'));
  assert.strictEqual(getEl('version').textContent, '0.4.0', 'options shows version');
  assert(getEl('donate-link').href.includes('github.com'), 'donate link set');
  assert(getEl('share-x').href.includes('twitter.com/intent/tweet'), 'X share link set');
  assert.strictEqual(getEl('lang').value, 'ja', 'stored language restored');
  assert.strictEqual(getEl('theme').value, 'dark', 'stored theme restored');

  getEl('lang').value = 'en';
  getEl('lang').listeners.change();
  assert(storageCalls.some((c) => c[0] === 'set' && c[1].cpmLang === 'en'), 'language saved');

  getEl('reset-rating').listeners.click();
  assert(storageCalls.some((c) => c[0] === 'remove' && Array.isArray(c[1]) && c[1].includes('cpmRatingDone')), 'rating reset clears done flag + count');
  getEl('reset-width').listeners.click();
  assert(storageCalls.some((c) => c[0] === 'remove' && c[1] === 'cpmPanelWidth'), 'width reset');
  getEl('reset-tutorial').listeners.click();
  assert(storageCalls.some((c) => c[0] === 'remove' && c[1] === 'cpmTutorialSeen'), 'tutorial reset');

  console.log('PAGES SMOKE OK');
})().catch((e) => {
  console.error('PAGES SMOKE FAIL:', e.stack || e.message);
  process.exit(1);
});
