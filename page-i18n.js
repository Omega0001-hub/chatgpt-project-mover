// ??????popup / welcome / options / privacy / changelog??????????
// ??????cpmLang: auto/ja/en??????auto ??????????????????
// ??? _locales/<lang>/messages.json ????????HTML?????????????
(() => {
  'use strict';

  async function resolveLang() {
    let stored = null;
    try {
      const d = await chrome.storage.local.get('cpmLang');
      stored = d?.cpmLang;
    } catch {
      /* ?????????????? */
    }
    if (stored === 'ja' || stored === 'en') return stored;
    let ui = '';
    try {
      ui = chrome.i18n?.getUILanguage?.() || '';
    } catch {
      /* ??????????? */
    }
    return /^ja/i.test(ui) ? 'ja' : 'en';
  }

  async function loadDict(lang) {
    try {
      const url = chrome.runtime.getURL(`_locales/${lang}/messages.json`);
      const res = await fetch(url);
      if (!res.ok) return {};
      const json = await res.json();
      const dict = {};
      for (const [k, v] of Object.entries(json || {})) dict[k] = v?.message || '';
      return dict;
    } catch {
      return {};
    }
  }

  window.applyPageI18n = async () => {
    const lang = await resolveLang();
    const dict = await loadDict(lang);
    const root = document;
    root.querySelectorAll?.('[data-i18n]').forEach((el) => {
      const v = dict[el.dataset.i18n];
      if (v) el.textContent = v;
    });
    root.querySelectorAll?.('[data-i18n-ph]').forEach((el) => {
      const v = dict[el.dataset.i18nPh];
      if (v) el.setAttribute('placeholder', v);
    });
    root.querySelectorAll?.('[data-i18n-title]').forEach((el) => {
      const v = dict[el.dataset.i18nTitle];
      if (v) el.setAttribute('title', v);
    });
    if (document.documentElement) document.documentElement.lang = lang;
    return lang;
  };

  window.applyPageI18n?.();
})();
