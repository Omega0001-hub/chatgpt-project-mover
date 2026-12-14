// background.js の簡易テスト（インストール／更新／メニュー／ショートカット）
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const listeners = {};
const createdMenus = [];
const createdTabs = [];
const sentMessages = [];
const stored = {};
let uninstallUrl = null;
let sendFails = false;

global.chrome = {
  runtime: {
    lastError: null,
    getURL: (p) => 'chrome-extension://testid/' + p,
    getManifest: () => ({ version: '0.4.0' }),
    setUninstallURL: (u) => { uninstallUrl = u; },
    onInstalled: { addListener: (fn) => { listeners.installed = fn; } },
    onStartup: { addListener: (fn) => { listeners.startup = fn; } },
    onMessage: { addListener: (fn) => { listeners.message = fn; } },
    openOptionsPage: (cb) => { global.__optionsOpened = (global.__optionsOpened || 0) + 1; if (cb) cb(); },
  },
  contextMenus: {
    removeAll: (cb) => cb && cb(),
    create: (opts) => createdMenus.push(opts),
    onClicked: { addListener: (fn) => { listeners.menuClicked = fn; } },
  },
  commands: { onCommand: { addListener: (fn) => { listeners.command = fn; } } },
  tabs: {
    create: (opts) => createdTabs.push(opts),
    query: (q, cb) => cb([{ id: 7 }]),
    sendMessage: (id, msg, cb) => {
      sentMessages.push({ id, msg });
      chrome.runtime.lastError = sendFails ? { message: 'no receiving end' } : null;
      if (cb) cb();
    },
  },
  storage: {
    local: {
      set: (obj, cb) => { Object.assign(stored, obj); if (cb) cb(); },
      get: (k, cb) => cb({}),
      remove: (k, cb) => cb && cb(),
    },
  },
  i18n: { getMessage: (k) => (k === 'ctxOpenPanel' ? 'プロジェクト一括分別を開く' : ''), getUILanguage: () => 'ja' },
};

eval(fs.readFileSync(path.join(__dirname, 'background.js'), 'utf8'));

// インストール: ウェルカムを開き、アンインストールURLとメニューを登録する
listeners.installed({ reason: 'install' });
assert(uninstallUrl && uninstallUrl.startsWith('https://') && uninstallUrl.includes('uninstall.html'), 'uninstall URL: ' + uninstallUrl);
assert(createdTabs.some((t) => t.url.includes('welcome.html')), 'welcome opened on install');
assert.strictEqual(createdMenus.length, 1, 'context menu created');
assert(createdMenus[0].documentUrlPatterns.includes('https://chatgpt.com/*'), 'menu only on chatgpt.com');
assert.strictEqual(stored.cpmSeenVersion, '0.4.0', 'seen version stored on install');

// 更新: ウェルカムは再び開かない
const tabsBefore = createdTabs.length;
listeners.installed({ reason: 'update', previousVersion: '0.3.0' });
assert.strictEqual(createdTabs.length, tabsBefore, 'no welcome tab on update');

// 右クリックメニュー → パネル開閉メッセージ
listeners.menuClicked({ menuItemId: 'cpm-open-panel', tab: { id: 42 } });
assert(sentMessages.some((m) => m.id === 42 && m.msg.type === 'cpm-toggle'), 'menu toggles panel');
listeners.menuClicked({ menuItemId: 'other', tab: { id: 42 } });
assert.strictEqual(sentMessages.length, 1, 'other menu items ignored');

// ショートカット → アクティブタブへ開閉メッセージ
listeners.command('toggle-panel');
assert(sentMessages.some((m) => m.id === 7 && m.msg.type === 'cpm-toggle'), 'shortcut toggles panel');
listeners.command('something-else');
assert.strictEqual(sentMessages.length, 2, 'other commands ignored');

// chatgpt.com 以外のタブでは ChatGPT を新しいタブで開く
sendFails = true;
listeners.command('toggle-panel');
assert(createdTabs.some((t) => t.url === 'https://chatgpt.com/'), 'shortcut on other sites opens ChatGPT');


// content script ??? open-options ?????????????
assert(typeof listeners.message === 'function', 'onMessage listener registered');
global.__optionsOpened = 0;
let resp = null;
listeners.message({ type: 'open-options' }, {}, (r) => { resp = r; });
assert.strictEqual(global.__optionsOpened, 1, 'open-options calls openOptionsPage');
assert.deepStrictEqual(resp, { ok: true }, 'open-options responds ok');

// open-ext-page ????????????changelog/privacy ???
const tabsBefore2 = createdTabs.length;
resp = null;
listeners.message({ type: 'open-ext-page', path: 'changelog.html' }, {}, (r) => { resp = r; });
assert.strictEqual(createdTabs.length, tabsBefore2 + 1, 'open-ext-page opens tab');
assert(createdTabs[createdTabs.length - 1].url.includes('changelog.html'), 'opens requested ext page');
assert.deepStrictEqual(resp, { ok: true }, 'open-ext-page responds ok');

// ????????????
const tabsBefore3 = createdTabs.length;
listeners.message({ type: 'open-ext-page', path: 'evil.html' }, {}, () => {});
assert.strictEqual(createdTabs.length, tabsBefore3, 'disallowed ext page ignored');

console.log('BACKGROUND SMOKE OK');
