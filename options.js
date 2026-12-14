// 設定ページ。言語・テーマの保存と、各種リセットだけを行う（外部送信なし）。
'use strict';

// KE が後で差し替える場所: 寄付リンクとシェア用URL。
const DONATE_URL = 'https://github.com/Omega0001-hub/chatgpt-project-mover';
const REPO_URL = 'https://github.com/Omega0001-hub/chatgpt-project-mover';

const langSelect = document.getElementById('lang');
const themeSelect = document.getElementById('theme');
const savedEl = document.getElementById('saved');
let savedTimer = 0;

function showSaved() {
  if (!savedEl) return;
  savedEl.hidden = false;
  clearTimeout(savedTimer);
  savedTimer = setTimeout(() => {
    savedEl.hidden = true;
  }, 1600);
}

function storeSet(obj) {
  chrome.storage.local.set(obj, () => {
    void chrome.runtime.lastError;
    showSaved();
  });
}

function storeRemove(keys) {
  chrome.storage.local.remove(keys, () => {
    void chrome.runtime.lastError;
    showSaved();
  });
}

chrome.storage.local.get(['cpmLang', 'cpmTheme'], (d) => {
  void chrome.runtime.lastError;
  if (langSelect) langSelect.value = d?.cpmLang === 'en' || d?.cpmLang === 'ja' ? d.cpmLang : 'auto';
  if (themeSelect) themeSelect.value = ['dark', 'light'].includes(d?.cpmTheme) ? d.cpmTheme : 'auto';
});

langSelect?.addEventListener('change', () => {
  const v = langSelect.value;
  if (v === 'auto') chrome.storage.local.remove('cpmLang', () => void chrome.runtime.lastError);
  else storeSet({ cpmLang: v });
  window.applyPageI18n?.();
});

themeSelect?.addEventListener('change', () => {
  const v = themeSelect.value;
  if (v === 'auto') chrome.storage.local.remove('cpmTheme', () => void chrome.runtime.lastError);
  else storeSet({ cpmTheme: v });
});

document.getElementById('reset-width')?.addEventListener('click', () => storeRemove('cpmPanelWidth'));
document.getElementById('reset-tutorial')?.addEventListener('click', () => storeRemove('cpmTutorialSeen'));
document.getElementById('reset-rating')?.addEventListener('click', () => storeRemove(['cpmRatingDone', 'cpmSuccessCount']));

const donateLink = document.getElementById('donate-link');
if (donateLink) donateLink.href = DONATE_URL;

const shareX = document.getElementById('share-x');
if (shareX) {
  const text = encodeURIComponent('ChatGPTのチャットをプロジェクトにまとめて移動できる拡張です');
  shareX.href = `https://twitter.com/intent/tweet?text=${text}&url=${encodeURIComponent(REPO_URL)}`;
}

const versionEl = document.getElementById('version');
try {
  const v = chrome.runtime.getManifest?.().version;
  if (v && versionEl) versionEl.textContent = v;
} catch {
  /* 表示済みの既定値を使う */
}

window.applyPageI18n?.();
