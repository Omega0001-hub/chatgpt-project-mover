// popup.js の簡易テスト（chrome / DOM をスタブ）
// 判定は「content script が応答するか」だけ。URL は見ない。
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const code = fs.readFileSync(path.join(__dirname, 'popup.js'), 'utf8');

function run({ tabId = 1, contentScriptAnswers = true } = {}) {
  const guide = { hidden: true };
  const open = { listeners: {}, addEventListener: (type, fn) => { open.listeners[type] = fn; } };
  const created = [];
  let closed = 0;

  global.document = { getElementById: (id) => (id === 'guide' ? guide : id === 'open' ? open : null) };
  global.window = { close: () => { closed++; } };
  global.chrome = { i18n: { getUILanguage: () => 'ja' },
    runtime: { lastError: null },
    tabs: {
      query: (q, cb) => cb(tabId ? [{ id: tabId }] : []),
      sendMessage: (id, msg, cb) => {
        assert.strictEqual(id, tabId, 'toggles the active tab');
        assert.strictEqual(msg.type, 'cpm-toggle');
        chrome.runtime.lastError = contentScriptAnswers ? null : { message: 'Receiving end does not exist.' };
        cb();
      },
      create: (opts) => created.push(opts),
    },
  };

  eval(code);
  return { guide, open, created, closed: () => closed };
}

// chatgpt.com（content script が応答）: パネルを開閉してポップアップは閉じる
const onChatGpt = run();
assert.strictEqual(onChatGpt.guide.hidden, true, 'no guide on chatgpt.com');
assert.strictEqual(onChatGpt.closed(), 1, 'popup closes after toggling the panel');

// 別サイト（応答なし）: 案内を表示したまま閉じない
const elsewhere = run({ contentScriptAnswers: false });
assert.strictEqual(elsewhere.guide.hidden, false, 'guide shown on other sites');
assert.strictEqual(elsewhere.closed(), 0, 'popup stays open for the guide');

// 「ChatGPTを開く」
elsewhere.open.listeners.click();
assert.deepStrictEqual(elsewhere.created, [{ url: 'https://chatgpt.com/' }], 'opens chatgpt.com');
assert.strictEqual(elsewhere.closed(), 1, 'popup closes after opening ChatGPT');

// タブが取れないときも案内を出す
const noTab = run({ tabId: 0 });
assert.strictEqual(noTab.guide.hidden, false, 'guide shown when the tab is unknown');

console.log('POPUP SMOKE OK');
