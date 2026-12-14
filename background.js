// バックグラウンド（Manifest V3 サービスワーカー）
// 担当: インストール時のウェルカムページ、アンインストールURL、
//       右クリックメニュー、キーボードショートカット。
// 利用データの収集はしない。外部通信もしない（URL登録のみ）。

// GitHub Pages（docsフォルダを公開）上のアンインストール時アンケート。
const UNINSTALL_URL = 'https://omega0001-hub.github.io/chatgpt-project-mover/uninstall.html';
const MENU_ID = 'cpm-open-panel';

function menuTitle() {
  try {
    return chrome.i18n?.getMessage?.('ctxOpenPanel') || 'プロジェクト一括分別を開く';
  } catch {
    return 'プロジェクト一括分別を開く';
  }
}

function ensureContextMenu() {
  try {
    chrome.contextMenus.removeAll(() => {
      void chrome.runtime.lastError;
      chrome.contextMenus.create({
        id: MENU_ID,
        title: menuTitle(),
        contexts: ['page'],
        documentUrlPatterns: ['https://chatgpt.com/*'],
      });
    });
  } catch {
    /* contextMenus が使えない環境では何もしない */
  }
}

function openWelcome() {
  try {
    chrome.tabs.create({ url: chrome.runtime.getURL('welcome.html') });
  } catch {
    /* 無ければ無理に開かない */
  }
}

function registerUninstall() {
  try {
    chrome.runtime.setUninstallURL(UNINSTALL_URL);
  } catch {
    /* 登録できなければアンケートは出ないだけ */
  }
}

chrome.runtime.onInstalled.addListener((details) => {
  registerUninstall();
  ensureContextMenu();
  if (details?.reason === 'install') {
    openWelcome();
    // 初回は「更新のお知らせ」を出さないよう、現行バージョンを表示済みにする
    try {
      const v = chrome.runtime.getManifest?.().version;
      if (v) chrome.storage.local.set({ cpmSeenVersion: v }, () => void chrome.runtime.lastError);
    } catch {
      /* 無視 */
    }
  }
  // update のときはパネル側が cpmSeenVersion との差分で1回だけお知らせを表示する
});

chrome.runtime.onStartup?.addListener?.(() => {
  registerUninstall();
  ensureContextMenu();
});

// 右クリックメニュー: chatgpt.com 上でパネルを開閉する
chrome.contextMenus?.onClicked?.addListener?.((info) => {
  if (info?.menuItemId !== MENU_ID) return;
  const tabId = info.tab?.id;
  if (tabId == null) return;
  chrome.tabs.sendMessage(tabId, { type: 'cpm-toggle' }, () => void chrome.runtime.lastError);
});

// キーボードショートカット（manifest の commands で定義、変更可能）
chrome.commands?.onCommand?.addListener?.((command) => {
  if (command !== 'toggle-panel') return;
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    void chrome.runtime.lastError;
    const tabId = tabs?.[0]?.id;
    if (tabId == null) return;
    chrome.tabs.sendMessage(tabId, { type: 'cpm-toggle' }, () => {
      // chatgpt.com 以外では案内を出すため、新しいタブでChatGPTを開く
      if (chrome.runtime.lastError) chrome.tabs.create({ url: 'https://chatgpt.com/' });
    });
  });
});

// content script?chatgpt.com?????????????????
// content script ?? chrome-extension:// ???????????????????????
// background?service worker?????
chrome.runtime.onMessage?.addListener?.((msg, _sender, sendResponse) => {
  if (msg?.type === 'open-options') {
    try {
      if (chrome.runtime.openOptionsPage) {
        chrome.runtime.openOptionsPage(() => void chrome.runtime.lastError);
      } else {
        chrome.tabs.create({ url: chrome.runtime.getURL('options.html') });
      }
    } catch {
      try { chrome.tabs.create({ url: chrome.runtime.getURL('options.html') }); } catch { /* ignore */ }
    }
    sendResponse?.({ ok: true });
    return;
  }
  if (msg?.type === 'open-ext-page') {
    const allowed = { 'options.html': 1, 'welcome.html': 1, 'changelog.html': 1, 'privacy.html': 1 };
    const path = String(msg.path || '');
    if (!allowed[path]) return;
    const url = chrome.runtime.getURL(path);
    if (path === 'options.html' && chrome.runtime.openOptionsPage) {
      try { chrome.runtime.openOptionsPage(() => void chrome.runtime.lastError); } catch { chrome.tabs.create({ url }); }
    } else {
      try { chrome.tabs.create({ url }); } catch { /* ignore */ }
    }
    sendResponse?.({ ok: true });
  }
});
