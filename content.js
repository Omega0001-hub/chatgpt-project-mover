/* ChatGPT プロジェクト一括移動 (自分用 / Manifest V3 content script)
 *
 * 通信先は chatgpt.com のみ。トークンはページの /api/auth/session から都度取得し、
 * どこにも保存・送信しない。削除・アーカイブは行わない（PATCH gizmo_id のみ）。
 * 内部 API 仕様と再調査手順は README.md を参照。
 */
(() => {
  'use strict';
  if (window.__cpmLoaded) return;
  window.__cpmLoaded = true;

  // ---- 内部 API（仕様が変わったらここだけ直す） ----
  const EP = {
    session: '/api/auth/session', // -> { accessToken, account }
    conversations: '/backend-api/conversations', // ?offset&limit&order&hide_snorlax=false
    projects: '/backend-api/gizmos/snorlax/sidebar', // ?conversations_per_gizmo=0&owned_only=false
    projectConversations: (id) => `/backend-api/gizmos/${encodeURIComponent(id)}/conversations`,
    createProject: '/backend-api/projects', // POST { name, ... } -> { resource: { gizmo } }
    conversation: (id) => `/backend-api/conversation/${encodeURIComponent(id)}`, // PATCH { gizmo_id }
    deleteProject: (id) => `/backend-api/gizmos/${encodeURIComponent(id)}`, // DELETE（空の重複削除用・未検証）
  };

  const PAGE_SIZE = 100;
  const MAX_PAGES = 20; // 2000 件まで。増やすと初回表示とリクエスト数が増える
  const MAX_PROJECTS = 50;
  const PROMPT_BATCH = 100; // 分別プロンプト 1 回ぶんの件数
  const DELAY_MIN = 300; // 連続移動の間隔(ms)
  const DELAY_MAX = 500;
  const PROJECT_ID = /^g-p-[0-9a-f]{32}/i;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const rand = (min, max) => min + Math.floor(Math.random() * (max - min + 1));
  // update_time（epoch 秒）を見やすい日付に
  const fmtDate = (sec) => {
    const d = new Date(sec * 1000);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())}`;
  };

  // ---------------------------------------------------------------- API
  let auth = null;

  async function getAuth(force) {
    if (auth && !force) return auth;
    const res = await fetch(EP.session, { credentials: 'include', cache: 'no-store' });
    if (!res.ok) {
      throw new Error(`セッション取得に失敗 (HTTP ${res.status})。chatgpt.com にログインしているか確認してください。`);
    }
    const json = await res.json();
    if (!json.accessToken) {
      throw new Error('accessToken が空です（未ログイン）。ログインしてから再読み込みしてください。');
    }
    auth = { token: json.accessToken, accountId: json?.account?.id || null };
    return auth;
  }

  async function api(path, { method = 'GET', body } = {}) {
    for (let attempt = 0; ; attempt++) {
      const { token, accountId } = await getAuth(attempt > 0);
      const headers = { Authorization: `Bearer ${token}` };
      if (accountId) headers['chatgpt-account-id'] = accountId;
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      const res = await fetch(path, {
        method,
        headers,
        credentials: 'include',
        cache: 'no-store',
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      // shortcut: 401 はトークン期限切れとみなし 1 回だけ取り直す。それでも 401 なら呼び出し側で失敗扱い
      if (res.status !== 401 || attempt === 1) return res;
    }
  }

  // サイドバー由来の ID には slug が付くことがあるので g-p-<32hex> までに切る
  function normalizeGizmoId(id) {
    const m = PROJECT_ID.exec(id || '');
    return m ? m[0] : id;
  }

  async function loadConversations() {
    const out = [];
    for (let page = 0; page < MAX_PAGES; page++) {
      const q = new URLSearchParams({
        offset: String(page * PAGE_SIZE),
        limit: String(PAGE_SIZE),
        order: 'updated',
        hide_snorlax: 'false',
      });
      const res = await api(`${EP.conversations}?${q}`);
      if (!res.ok) throw new Error(`チャット一覧の取得に失敗 (HTTP ${res.status})`);
      const json = await res.json();
      const items = json.items || [];
      for (const it of items) {
        if (!it.id) continue;
        out.push({
          id: it.id,
          title: it.title || '(無題)',
          projectId: it.gizmo_id ? normalizeGizmoId(it.gizmo_id) : null,
          templateId: it.conversation_template_id || null,
          archived: !!it.is_archived,
          updatedAt: Number(it.update_time) || 0,
        });
      }
      if (items.length < PAGE_SIZE) break;
      await sleep(200);
    }
    return out;
  }

  async function loadProjects() {
    const out = [];
    let cursor = null;
    for (let page = 0; page < 10; page++) {
      const q = new URLSearchParams({ conversations_per_gizmo: '0', owned_only: 'false' });
      if (cursor) q.set('cursor', cursor);
      const res = await api(`${EP.projects}?${q}`);
      if (!res.ok) throw new Error(`プロジェクト一覧の取得に失敗 (HTTP ${res.status})`);
      const json = await res.json();
      for (const item of json.items || []) {
        const g = item?.gizmo?.gizmo;
        if (!g?.id) continue;
        if (g.gizmo_type && g.gizmo_type !== 'snorlax') continue; // カスタム GPT を除外
        if (!PROJECT_ID.test(g.id)) continue;
        out.push({
          id: normalizeGizmoId(g.id),
          name: g.display?.name || '(無名のプロジェクト)',
          canWrite: g.current_user_permission?.can_write !== false,
        });
        if (out.length >= MAX_PROJECTS) return out;
      }
      cursor = json.cursor || null;
      if (!cursor) break;
      await sleep(200);
    }
    return out;
  }

  // プロジェクト内のチャットも一覧に混ぜる（gizmo_id が一覧に載らない場合の保険）
  async function fillProjectConversations(conversations, projects) {
    const byId = new Map(conversations.map((c) => [c.id, c]));
    for (const p of projects) {
      let cursor = '0';
      for (let page = 0; page < MAX_PAGES && cursor; page++) {
        const q = new URLSearchParams({ cursor: String(cursor), limit: String(PAGE_SIZE) });
        const res = await api(`${EP.projectConversations(p.id)}?${q}`);
        if (!res.ok) break; // 権限なし等。一覧側の情報だけで続行する
        const json = await res.json();
        for (const it of json.items || []) {
          if (!it.id) continue;
          const known = byId.get(it.id);
          if (known) {
            known.projectId = p.id;
          } else {
            byId.set(it.id, {
              id: it.id,
              title: it.title || '(無題)',
              projectId: p.id,
              templateId: it.conversation_template_id || null,
              archived: !!it.is_archived,
              updatedAt: Number(it.update_time) || 0,
            });
          }
        }
        cursor = json.cursor || null;
        if (!cursor) break;
        await sleep(200);
      }
    }
    return [...byId.values()];
  }

  // カスタム GPT のチャット（プロジェクトへ移動不可）
  function isCustomGpt(c) {
    const t = c.templateId || c.projectId || '';
    return /^g-/i.test(t) && !PROJECT_ID.test(t);
  }

  // 同名プロジェクト（大文字小文字は無視）を探す
  function findProjectByName(name) {
    const n = String(name).trim().toLowerCase();
    return state.projects.find((p) => String(p.name).trim().toLowerCase() === n) || null;
  }

  // ---------------------------------------------------------------- UI
  const state = {
    conversations: [],
    projects: [],
    selected: new Set(),
    proposals: [],
    promptChats: [],
    promptText: '',
    copied: false,
    busy: false,
    stop: false,
    reloadTimer: 0,
    unassignedOnly: false, // 未分別チャットだけを表示中か
    unassignedRows: [], // 未分別一覧の行（チェックボックスと移動先）
    batchBase: 0, // 連続分別で既に処理した件数
    batchTotal: 0, // 連続分別の全体件数（最初のプロンプト生成時に固定）
    applyRun: false, // 提案適用の移動中か（完了表示用）
    dupGroups: [], // 同名プロジェクトの組
  };

  const h = (tag, props = {}, ...children) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k === 'on') for (const [ev, fn] of Object.entries(v)) el.addEventListener(ev, fn);
      else el.setAttribute(k, v);
    }
    for (const c of children) if (c != null) el.append(c);
    return el;
  };

  const root = h('div', { id: 'cpm-root' });
  const filterInput = h('input', { id: 'cpm-filter', type: 'search', placeholder: 'タイトルで絞り込み' });
  const projectSelect = h('select', { id: 'cpm-project' }, h('option', { value: '', text: '移動先プロジェクト…' }));
  const statusEl = h('div', { id: 'cpm-status', class: 'cpm-status' });
  const listEl = h('div', { id: 'cpm-list', class: 'cpm-list' });
  const proposalEl = h('div', { id: 'cpm-proposal', class: 'cpm-list', hidden: 'hidden' });
  const doneEl = h('div', { id: 'cpm-done', class: 'cpm-done', hidden: 'hidden' });
  const progressEl = h('span', { id: 'cpm-progress', text: '0/0件' });
  const moveBtn = h('button', { id: 'cpm-move', class: 'cpm-primary', type: 'button', text: '移動する' });
  const applyBtn = h('button', { id: 'cpm-apply', class: 'cpm-primary', type: 'button', text: '提案を適用', hidden: 'hidden' });
  const stopBtn = h('button', { id: 'cpm-stop', type: 'button', text: '止める', disabled: 'disabled' });
  const chatGptBtn = h('button', {
    id: 'cpm-chatgpt',
    class: 'cpm-primary',
    type: 'button',
    text: 'ChatGPTに分別させる',
    title: '分別用プロンプトをコピーします',
  });
  const backBtn = h('button', { id: 'cpm-back', type: 'button', text: '一覧に戻る', hidden: 'hidden' });
  const unassignedCount = h('span', { id: 'cpm-unassigned-count', class: 'cpm-unassigned-count' });
  const unassignedBtn = h('button', {
    id: 'cpm-unassigned-btn',
    class: 'cpm-unassigned-btn',
    type: 'button',
    text: '未分別を見る',
    title: 'プロジェクトに入っていないチャットだけを表示します',
  });
  const undoBtn = h('button', {
    id: 'cpm-undo',
    type: 'button',
    text: '直前の振り分けを取り消す',
    title: '前回の移動を元のプロジェクトへ戻します',
    hidden: 'hidden',
  });
  const resizeHandle = h('div', { id: 'cpm-resize', class: 'cpm-resize', title: 'ドラッグで幅を変更' });
  const dupEl = h('div', { id: 'cpm-dup', class: 'cpm-dup', hidden: 'hidden' });

  // 幅・取り消しログは拡張のローカルストレージのみ（外部送信なし）
  const STORE_KEYS = {
    width: 'cpmPanelWidth',
    undo: 'cpmLastMoveLog',
  };
  const storeGet = (key, cb) =>
    chrome.storage?.local?.get?.(key, (d) => {
      void chrome.runtime.lastError;
      cb(d?.[key]);
    });
  const storeSet = (key, value) =>
    chrome.storage?.local?.set?.({ [key]: value }, () => void chrome.runtime.lastError);
  const storeRemove = (key) => chrome.storage?.local?.remove?.(key, () => void chrome.runtime.lastError);
  const readStore = (key) => new Promise((res) => storeGet(key, res));

  // 1画面で「実行する／やめる」を選ぶ確認ダイアログ（ネイティブ confirm は文言を変えられないため）
  const confirmTitle = h('div', { class: 'cpm-confirm-title' });
  const confirmBody = h('div', { class: 'cpm-confirm-body' });
  const confirmOk = h('button', { id: 'cpm-confirm-ok', class: 'cpm-primary', type: 'button', text: '実行する' });
  const confirmCancel = h('button', { id: 'cpm-confirm-cancel', type: 'button', text: 'やめる' });
  const confirmEl = h(
    'div',
    { id: 'cpm-confirm', class: 'cpm-confirm', hidden: 'hidden' },
    h('div', { class: 'cpm-confirm-card' }, confirmTitle, confirmBody, h('div', { class: 'cpm-confirm-actions' }, confirmCancel, confirmOk)),
  );
  let confirmResolve = null;

  function askConfirm(title, lines, { okText = '実行する', cancelText = 'やめる' } = {}) {
    if (confirmResolve) return Promise.resolve(false);
    confirmTitle.textContent = title;
    confirmBody.replaceChildren(...lines.map((t) => h('div', { text: t })));
    confirmOk.textContent = okText;
    confirmCancel.textContent = cancelText;
    confirmEl.hidden = false;
    return new Promise((resolve) => {
      confirmResolve = (ok) => {
        confirmResolve = null;
        confirmEl.hidden = true;
        resolve(ok);
      };
    });
  }
  confirmOk.addEventListener('click', () => confirmResolve?.(true));
  confirmCancel.addEventListener('click', () => confirmResolve?.(false));

  const reclassBox = h('input', { id: 'cpm-reclass', type: 'checkbox' });
  // input を label の中に入れる（for も付けると 2 回切り替わって動かない環境がある）
  const reclassLabel = h(
    'label',
    { class: 'cpm-reclass' },
    reclassBox,
    h('span', { text: 'すでにプロジェクトに入っているチャットも分類し直す' }),
  );
  const changedOnlyBox = h('input', { id: 'cpm-changed-only', type: 'checkbox' });
  const changedOnlyLabel = h(
    'label',
    { id: 'cpm-changed-only-label', class: 'cpm-reclass', hidden: 'hidden' },
    changedOnlyBox,
    h('span', { text: '変更がある行だけ表示' }),
  );

  const pasteText = h('textarea', {
    id: 'cpm-paste-text',
    rows: '5',
    placeholder: 'ChatGPTの出力（JSON）をここに貼り付け',
  });
  const pasteInfo = h('span', { id: 'cpm-paste-info' });
  const importBtn = h('button', { id: 'cpm-import', type: 'button', text: '結果を取り込む' });
  const copyBanner = h('div', { id: 'cpm-copied', class: 'cpm-banner', role: 'status', hidden: 'hidden' });
  const pasteEl = h(
    'div',
    { id: 'cpm-paste', class: 'cpm-paste', hidden: 'hidden' },
    copyBanner,
    h('div', { class: 'cpm-paste-note', text: 'ChatGPTの返答を下の欄に貼り付けて「結果を取り込む」を押してください（この時点では移動しません）。' }),
    pasteText,
    h('div', { class: 'cpm-paste-foot' }, pasteInfo, importBtn),
  );

  // コピー完了の大きなバナー＋次の手順（コピーできなかったときは注意表示）
  function showCopyBanner(ok, restored) {
    copyBanner.className = `cpm-banner ${ok ? 'cpm-banner--ok' : 'cpm-banner--warn'}`;
    copyBanner.replaceChildren(
      h('div', {
        class: 'cpm-banner-title',
        text: ok
          ? restored
            ? '📋 貼り付け待ちです（プロンプトはコピー済み）'
            : '✅ プロンプトをコピーしました！'
          : '⚠️ 自動コピーできませんでした',
      }),
      h(
        'ol',
        { class: 'cpm-steps' },
        h('li', { text: 'ChatGPTの新規チャットを開く' }),
        h('li', { text: '貼り付けて送信する' }),
        h('li', { text: '返ってきたJSONを下の欄に貼る' }),
      ),
      h('button', {
        id: 'cpm-newchat',
        class: 'cpm-newchat',
        type: 'button',
        text: '新規チャットを開く',
        on: { click: startNewChat },
      }),
    );
    copyBanner.hidden = false;
  }

  // 貼り付け待ちの表示（初回コピー時と、再読み込み後の復元で共用）
  function showPasteView(info, { copied = true, restored = false } = {}) {
    pasteInfo.textContent = info;
    pasteText.value = '';
    panel.hidden = false;
    doneEl.hidden = true;
    pasteEl.hidden = false;
    proposalEl.hidden = true;
    listEl.hidden = true;
    moveBtn.hidden = true;
    applyBtn.hidden = true;
    backBtn.hidden = false;
    chatGptBtn.hidden = true;
    showCopyBanner(copied, restored);
    pasteText.className = copied ? 'cpm-needs-paste' : '';
    setStatus(
      copied ? (restored ? '貼り付け待ちです。ChatGPTの返信（JSON）を下の欄に貼ってください' : '') : '',
      !copied,
    );
  }

  // 貼り付け待ちの状態を拡張のローカルストレージに保存（外部送信なし）
  const PENDING_KEY = 'cpmPendingPaste';
  const PENDING_TTL = 30 * 60 * 1000;

  function savePending() {
    if (!state.promptChats.length) return;
    const value = {
      at: Date.now(),
      info: pasteInfo.textContent,
      copied: state.copied,
      prompt: state.promptText,
      chats: state.promptChats.map((c) => ({ id: c.id, title: c.title, projectId: c.projectId })),
    };
    chrome.storage?.local?.set?.({ [PENDING_KEY]: value }, () => void chrome.runtime.lastError);
  }

  function clearPending() {
    chrome.storage?.local?.remove?.(PENDING_KEY, () => void chrome.runtime.lastError);
  }

  // 再読み込みされても、貼り付け待ちならパネルを開き直して欄を光らせる
  function restorePending() {
    chrome.storage?.local?.get?.(PENDING_KEY, (data) => {
      void chrome.runtime.lastError;
      const v = data?.[PENDING_KEY];
      if (!v || !Array.isArray(v.chats) || !v.chats.length) return;
      if (Date.now() - Number(v.at) > PENDING_TTL) return clearPending();
      state.promptChats = v.chats;
      state.proposals = [];
      showPasteView(v.info || '', { copied: v.copied !== false, restored: true });
      if (v.copied === false) {
        pasteText.value = v.prompt || '';
        setStatus('自動コピーできなかったため、下の欄の文を手動でコピーしてChatGPTに送ってください', true);
      }
      refresh().finally(() => {
        if (pasteEl.hidden) return;
        if (v.copied === false) setStatus('自動コピーできなかったため、下の欄の文を手動でコピーしてChatGPTに送ってください', true);
        else setStatus('貼り付け待ちです。ChatGPTの返信（JSON）を下の欄に貼ってください');
      });
    });
  }

  // 新規チャットへ。まず ChatGPT 自身の「新規チャット」をクリックして
  // ページ再読み込みなしで移動する（パネルが残る）。見つからなければ同じタブで遷移し、
  // 読み込み後に保存した貼り付け待ちを復元する。
  function startNewChat() {
    savePending();
    for (const sel of [
      '[data-testid="create-new-chat-button"]',
      'a[aria-label="新しいチャット"]',
      'a[aria-label="New chat"]',
      'nav a[href="/"]',
    ]) {
      const el = document.querySelector(sel);
      if (el) {
        el.click();
        return;
      }
    }
    location.assign('https://chatgpt.com/');
  }

  const panel = h(
    'div',
    { id: 'cpm-panel', hidden: 'hidden' },
    resizeHandle,
    h(
      'div',
      { class: 'cpm-head' },
      h('span', { class: 'cpm-title', text: 'プロジェクト一括移動' }),
      h('button', { class: 'cpm-x', type: 'button', 'aria-label': '閉じる', text: '×', on: { click: closePanel } }),
    ),
    h('div', { class: 'cpm-unassigned-bar' }, unassignedCount, unassignedBtn),
    dupEl,
    h('div', { class: 'cpm-tools' }, filterInput, projectSelect),
    h('div', { class: 'cpm-tools cpm-tools--actions' }, chatGptBtn, backBtn),
    reclassLabel,
    changedOnlyLabel,
    statusEl,
    pasteEl,
    proposalEl,
    listEl,
    doneEl,
    h('div', { class: 'cpm-foot' }, progressEl, h('span', { class: 'cpm-spacer' }), undoBtn, stopBtn, applyBtn, moveBtn),
    confirmEl,
  );

  root.append(panel);
  document.body.append(root);

  // 拡張アイコン（popup.js）からの開閉メッセージ。応答を返すことで
  // 「chatgpt.com のタブかどうか」をポップアップ側が判定できる。
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type !== 'cpm-toggle') return;
    togglePanel();
    sendResponse({ ok: true });
  });

  let filterTimer = 0;
  filterInput.addEventListener('input', () => {
    clearTimeout(filterTimer);
    filterTimer = setTimeout(renderList, 150);
  });
  moveBtn.addEventListener('click', moveSelected);
  chatGptBtn.addEventListener('click', openChatGptMode);
  importBtn.addEventListener('click', importResult);
  backBtn.addEventListener('click', closeProposal);
  applyBtn.addEventListener('click', applyProposal);
  unassignedBtn.addEventListener('click', toggleUnassigned);
  undoBtn.addEventListener('click', undoLastMove);
  changedOnlyBox.addEventListener('change', renderProposal);
  // 貼り付け欄の「次はここ」の光りを、入力があった時点で消す
  pasteText.addEventListener('input', () => {
    pasteText.className = pasteText.value.trim() ? '' : 'cpm-needs-paste';
  });

  // Esc: 確認ダイアログがあれば閉じる、なければパネルを閉じる（処理中は closePanel が確認する）
  document.addEventListener?.('keydown', (ev) => {
    if (ev.key !== 'Escape') return;
    if (confirmResolve) return confirmResolve(false);
    if (!panel.hidden) closePanel();
  });

  // パネル幅のドラッグ変更（保存して次回も維持）
  resizeHandle.addEventListener('pointerdown', (ev) => {
    ev.preventDefault?.();
    const startX = ev.clientX || 0;
    const startW = panel.getBoundingClientRect?.().width || 420;
    const move = (e) => {
      const w = Math.min(900, Math.max(320, startW + (startX - (e.clientX || 0))));
      panel.style.width = `${w}px`;
    };
    const up = () => {
      document.removeEventListener?.('pointermove', move);
      document.removeEventListener?.('pointerup', up);
      const w = parseInt(panel.style.width, 10);
      if (w) storeSet(STORE_KEYS.width, w);
    };
    document.addEventListener?.('pointermove', move);
    document.addEventListener?.('pointerup', up);
  });
  storeGet(STORE_KEYS.width, (w) => {
    const n = Number(w);
    if (n >= 320 && n <= 900) panel.style.width = `${n}px`;
  });

  restorePending(); // 再読み込み後の貼り付け待ち復元
  renderUndoButton();

  stopBtn.addEventListener('click', () => {
    state.stop = true;
    stopBtn.disabled = true;
    statusEl.textContent = '現在の 1 件が終わり次第停止します…';
  });

  function setStatus(text, isError) {
    statusEl.textContent = text || '';
    statusEl.classList.toggle('cpm-status--error', !!isError);
  }

  // 処理中は関連ボタンを全部止める（連打で重複作成されるのを防ぐ）
  function setBusy(busy) {
    state.busy = busy;
    moveBtn.disabled = busy;
    applyBtn.disabled = busy;
    chatGptBtn.disabled = busy;
    importBtn.disabled = busy;
    backBtn.disabled = busy;
    filterInput.disabled = busy;
    projectSelect.disabled = busy;
    reclassBox.disabled = busy;
    unassignedBtn.disabled = busy;
    undoBtn.disabled = busy;
    changedOnlyBox.disabled = busy;
    for (const r of state.unassignedRows) {
      r.box.disabled = busy;
      r.select.disabled = busy;
    }
    if (!busy) stopBtn.disabled = true;
  }

  function togglePanel() {
    if (panel.hidden) openPanel();
    else closePanel();
  }

  function openPanel() {
    panel.hidden = false;
    if (state.conversations.length) return;
    refresh();
  }

  function closePanel() {
    if (state.busy) {
      if (!confirm('処理中です。閉じると中断されます。よろしいですか？')) return;
      state.stop = true; // 実行中の 1 件が終わってから止まる
    }
    panel.hidden = true;
  }

  async function refresh() {
    setBusy(true);
    setStatus('読み込み中…');
    try {
      const projects = await loadProjects();
      let conversations = await loadConversations();
      conversations = await fillProjectConversations(conversations, projects);
      state.projects = projects;
      state.conversations = conversations;
      state.selected = new Set();
      renderProjects();
      renderList();
      renderDuplicates();
      setStatus(`${conversations.length}件のチャット / ${projects.length}件のプロジェクト`);
    } catch (e) {
      setStatus(e.message || String(e), true);
    } finally {
      setBusy(false);
    }
  }

  function renderProjects() {
    projectSelect.length = 1;
    for (const p of state.projects) {
      projectSelect.append(
        h('option', {
          value: p.id,
          text: p.canWrite ? p.name : `${p.name}（書き込み権限なし）`,
          ...(p.canWrite ? {} : { disabled: 'disabled' }),
        }),
      );
    }
  }

  // プロジェクト未所属かつ移動できるチャット（カスタムGPTは移動不可なので数えない）
  function unassignedChats() {
    return state.conversations.filter((c) => !c.projectId && !isCustomGpt(c));
  }

  function renderUnassignedCount() {
    const n = unassignedChats().length;
    unassignedCount.textContent = n ? `未分別 ${n}件` : '全て分別済み';
    unassignedCount.classList.toggle('cpm-unassigned-count--done', !n);
  }

  // ---- 直前の振り分けを取り消す ----
  function renderUndoButton() {
    storeGet(STORE_KEYS.undo, (log) => {
      const has = Array.isArray(log) && log.length > 0;
      undoBtn.hidden = !has;
      if (has) undoBtn.textContent = `直前の振り分けを取り消す（${log.length}件）`;
    });
  }

  async function undoLastMove() {
    if (state.busy) return;
    const log = await readStore(STORE_KEYS.undo);
    if (!Array.isArray(log) || !log.length) return setStatus('取り消せる移動がありません', true);
    const lines = [
      `${log.length}件を移動前のプロジェクトへ戻します。`,
      ...log.slice(0, 8).map((e) => `・${e.title || e.id}`),
      ...(log.length > 8 ? [`…ほか ${log.length - 8}件`] : []),
      '',
      '元が未所属だったチャットはプロジェクトから外します。',
    ];
    if (!(await askConfirm('直前の振り分けを取り消しますか？', lines, { okText: '取り消す' }))) return;

    setBusy(true);
    state.stop = false;
    clearTimeout(state.reloadTimer);
    doneEl.hidden = true;
    let ok = 0;
    const failed = [];
    try {
      for (const e of log) {
        setStatus(`取り消し中…（${ok + failed.length + 1}/${log.length}件）`);
        try {
          const res = await api(EP.conversation(e.id), { method: 'PATCH', body: { gizmo_id: e.from || null } });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const chat = state.conversations.find((c) => c.id === e.id);
          if (chat) chat.projectId = e.from || null;
          ok++;
        } catch (err) {
          failed.push({ title: e.title || e.id, reason: err.message || String(err) });
        }
        await sleep(rand(DELAY_MIN, DELAY_MAX));
      }
    } finally {
      setBusy(false);
      renderList();
      renderUnassignedCount();
    }
    if (!failed.length) {
      storeRemove(STORE_KEYS.undo);
      renderUndoButton();
    }
    doneEl.replaceChildren(
      h('div', {
        class: `cpm-result${failed.length ? ' cpm-result--warn' : ''}`,
        text: `取り消し: ${ok}件を元に戻しました${failed.length ? ` / 失敗 ${failed.length}件` : ''}`,
      }),
      ...(failed.length
        ? [h('ul', { class: 'cpm-fails' }, ...failed.map((f) => h('li', {}, h('b', { text: f.title }), h('span', { class: 'cpm-reason', text: ` — ${f.reason}` }))))]
        : []),
    );
    doneEl.hidden = false;
    setStatus('');
  }

  // ---- 同名プロジェクトの片付け ----
  function renderDuplicates() {
    const map = new Map();
    for (const p of state.projects) {
      const k = String(p.name).trim().toLowerCase();
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(p);
    }
    state.dupGroups = [...map.values()].filter((g) => g.length > 1);
    if (!state.dupGroups.length) {
      dupEl.replaceChildren();
      dupEl.hidden = true;
      return;
    }

    const count = (id) => state.conversations.filter((c) => c.projectId === id).length;
    const empties = [];
    const lines = [];
    for (const g of state.dupGroups) {
      lines.push(`・${g[0].name} が ${g.length}個: ${g.map((p) => `${count(p.id)}件`).join(' / ')}`);
      // 空の重複だけを候補に。チャット入りは削除しない（1個は必ず残す）
      const ordered = [...g].sort((a, b) => (count(b.id) > 0 ? 1 : 0) - (count(a.id) > 0 ? 1 : 0));
      for (const p of ordered.slice(1)) if (!count(p.id)) empties.push(p);
    }

    dupEl.replaceChildren(
      h('div', { class: 'cpm-dup-title', text: `⚠ 同名プロジェクトが ${state.dupGroups.length}組あります` }),
      ...lines.map((t) => h('div', { class: 'cpm-dup-line', text: t })),
      empties.length
        ? h('button', {
            type: 'button',
            class: 'cpm-dup-btn',
            text: `空の重複 ${empties.length}件を削除`,
            on: { click: () => cleanDuplicates(empties) },
          })
        : h('div', { class: 'cpm-dup-line', text: '空の重複はありません（チャット入りは削除しません）' }),
    );
    dupEl.hidden = false;
  }

  async function cleanDuplicates(cands) {
    if (state.busy || !cands.length) return;
    const lines = ['次のプロジェクトを削除します:', ...cands.map((p) => `・${p.name}`), '', 'チャットが 1 件でも入っていたら削除しません。'];
    if (!(await askConfirm('空の重複を削除しますか？', lines, { okText: '削除する' }))) return;

    setBusy(true);
    let ok = 0;
    const failed = [];
    try {
      for (const p of cands) {
        setStatus(`削除中…（${p.name}）`);
        try {
          // 削除前に本当に空か確認する（消してはいけないデータを守る）
          const q = new URLSearchParams({ cursor: '0', limit: '1' });
          const chk = await api(`${EP.projectConversations(p.id)}?${q}`);
          if (chk.ok) {
            const body = await chk.json().catch(() => ({}));
            if ((body.items || []).length) {
              failed.push({ title: p.name, reason: 'チャットが入っているため中止' });
              continue;
            }
          }
          const res = await api(EP.deleteProject(p.id), { method: 'DELETE' });
          if (!res.ok) {
            failed.push({ title: p.name, reason: `HTTP ${res.status}` });
            continue;
          }
          state.projects = state.projects.filter((x) => x.id !== p.id);
          ok++;
        } catch (e) {
          failed.push({ title: p.name, reason: e.message || String(e) });
        }
        await sleep(rand(DELAY_MIN, DELAY_MAX));
      }
    } finally {
      setBusy(false);
      renderProjects();
      renderDuplicates();
      renderList();
      renderUnassignedCount();
    }
    doneEl.replaceChildren(
      h('div', {
        class: `cpm-result${failed.length ? ' cpm-result--warn' : ''}`,
        text: `空の重複を ${ok}件削除しました${failed.length ? ` / 失敗 ${failed.length}件` : ''}`,
      }),
      ...(failed.length
        ? [h('ul', { class: 'cpm-fails' }, ...failed.map((f) => h('li', {}, h('b', { text: f.title }), h('span', { class: 'cpm-reason', text: ` — ${f.reason}` }))))]
        : []),
    );
    doneEl.hidden = false;
    setStatus('');
  }

  // 「未分別を見る」と全件表示の切り替え
  function toggleUnassigned() {
    if (state.busy) return;
    state.unassignedOnly = !state.unassignedOnly;
    unassignedBtn.textContent = state.unassignedOnly ? '全チャットを見る' : '未分別を見る';
    projectSelect.hidden = state.unassignedOnly; // 未分別一覧は行ごとに移動先を選ぶ
    state.selected = new Set();
    doneEl.hidden = true;
    renderList();
    setStatus(state.unassignedOnly ? '未分別のチャットだけを表示しています（新しい順）' : '');
  }

  function renderList() {
    const q = filterInput.value.trim().toLowerCase();
    const frag = document.createDocumentFragment();
    let shown = 0;
    state.unassignedRows = [];

    // 未分別一覧は更新の新しい順。全件一覧は取得順（更新順）のまま
    const pool = state.unassignedOnly
      ? state.conversations.filter((c) => !c.projectId).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      : state.conversations;

    for (const c of pool) {
      if (q && !c.title.toLowerCase().includes(q)) continue;
      const custom = isCustomGpt(c);
      const project = c.projectId ? state.projects.find((p) => p.id === c.projectId) : null;
      const tags = [];
      if (project) tags.push({ text: `▶ ${project.name}`, cls: 'cpm-tag--proj' });
      if (custom) tags.push({ text: 'カスタムGPT（移動不可）', cls: 'cpm-tag--warn' });
      if (c.archived) tags.push({ text: 'アーカイブ', cls: '' });
      if (state.unassignedOnly && c.updatedAt) tags.push({ text: fmtDate(c.updatedAt), cls: 'cpm-tag--date' });

      const box = h('input', {
        type: 'checkbox',
        'data-id': c.id,
        ...(state.selected.has(c.id) ? { checked: 'checked' } : {}),
        ...(custom ? { disabled: 'disabled' } : {}),
        on: {
          change: (ev) => {
            if (!state.unassignedOnly) {
              if (ev.target.checked) state.selected.add(c.id);
              else state.selected.delete(c.id);
            }
            updateProgress();
          },
        },
      });
      const row = h(
        'label',
        { class: `cpm-row${custom ? ' cpm-row--off' : ''}` },
        box,
        h('span', { class: 'cpm-name', text: c.title }),
        ...tags.map((t) => h('span', { class: `cpm-tag ${t.cls}`, text: t.text })),
      );

      if (!state.unassignedOnly) {
        frag.append(row);
        shown++;
        continue;
      }

      // 未分別一覧: 行ごとに移動先を選んで、その場で移動できる
      const select = h('select', { class: 'cpm-psel' });
      if (custom) {
        select.append(h('option', { value: '', text: '移動できません（カスタムGPT）' }));
        select.disabled = true;
      } else {
        select.append(h('option', { value: '', text: '移動先を選ぶ…' }));
        for (const p of state.projects) {
          select.append(
            h('option', {
              value: p.id,
              text: p.canWrite ? p.name : `${p.name}（書き込み権限なし）`,
              ...(p.canWrite ? {} : { disabled: 'disabled' }),
            }),
          );
        }
        select.addEventListener('change', () => {
          if (select.value) box.checked = true; // 選んだらチェックも入れる（1手で済むように）
          updateProgress();
        });
        state.unassignedRows.push({ chat: c, box, select });
      }
      frag.append(h('div', { class: 'cpm-pitem' }, row, select));
      shown++;
    }
    if (!shown) {
      frag.append(
        h('div', {
          class: 'cpm-empty',
          text: q ? '一致するチャットがありません' : state.unassignedOnly ? '未分別のチャットはありません' : 'チャットがありません',
        }),
      );
    }
    listEl.replaceChildren(frag);
    renderUnassignedCount();
    updateProgress();
  }

  function selectedItems() {
    return [...state.selected].map((id) => state.conversations.find((c) => c.id === id)).filter(Boolean);
  }

  function updateProgress() {
    if (state.unassignedOnly) {
      const n = state.unassignedRows.filter((r) => r.box.checked).length;
      progressEl.textContent = `${n}/${state.unassignedRows.length}件選択`;
      return;
    }
    progressEl.textContent = `${state.selected.size}/${state.conversations.length}件選択`;
  }

  async function moveSelected() {
    if (state.busy) return;

    // 未分別一覧: 行ごとに選んだ移動先へ、チェックした分をまとめて移動
    if (state.unassignedOnly) {
      const items = state.unassignedRows
        .filter((r) => r.box.checked && r.select.value)
        .map((r) => ({ chat: r.chat, targetId: r.select.value }));
      if (!items.length) return setStatus('移動先を選んでから、移動するチャットにチェックを入れてください', true);
      return void (await runMoves(items));
    }

    const target = state.projects.find((p) => p.id === projectSelect.value);
    if (!target) return setStatus('移動先のプロジェクトを選んでください', true);

    const items = selectedItems()
      .filter((c) => c.projectId !== target.id)
      .map((chat) => ({ chat, targetId: target.id }));
    const skipped = state.selected.size - items.length;
    if (!items.length) {
      return setStatus(skipped ? `選択したチャットはすでに「${target.name}」にあります` : '移動するチャットを選んでください', true);
    }
    state.selected = new Set(items.map((i) => i.chat.id));
    await runMoves(items);
  }

  // 移動本体（手動・提案適用の共通処理）。実行したら true
  async function runMoves(items, { force = false, skipConfirm = false } = {}) {
    if ((state.busy && !force) || !items.length) return false;
    const before = unassignedChats().length;
    const brief = new Map();
    for (const { targetId } of items) {
      const name = state.projects.find((p) => p.id === targetId)?.name || targetId;
      brief.set(name, (brief.get(name) || 0) + 1);
    }
    const where =
      brief.size === 1
        ? `「${[...brief.keys()][0]}」へ`
        : `（${[...brief].map(([name, count]) => `「${name}」${count}件`).join('、')}）へ`;
    if (!skipConfirm && !confirm(`${items.length}件を${where}移動します。よろしいですか？`)) return false;

    setBusy(true);
    state.stop = false;
    clearTimeout(state.reloadTimer); // 直前の完了で予約された自動再読み込みを取り消す
    doneEl.hidden = true;
    stopBtn.disabled = false;

    let done = 0;
    const failed = [];
    const undoLog = [];
    try {
      for (const { chat, targetId } of items) {
        if (state.stop) break;
        progressEl.textContent = `${done}/${items.length}件 移動中…`;
        setStatus(`移動中 ${done}/${items.length}件…（${chat.title}）`);
        try {
          const from = chat.projectId || null;
          const res = await api(EP.conversation(chat.id), { method: 'PATCH', body: { gizmo_id: targetId } });
          if (res.ok) {
            chat.projectId = targetId;
            state.selected.delete(chat.id);
            // 取り消し用ログ（成功した分だけ）。自動再読み込み後も使えるよう都度保存する
            undoLog.push({ id: chat.id, title: chat.title, from, to: targetId });
            storeSet(STORE_KEYS.undo, undoLog);
            renderUndoButton();
            renderUnassignedCount(); // 未分別の件数をその場で減らす
          } else {
            const detail = (await res.text().catch(() => '')).slice(0, 160);
            failed.push({ title: chat.title, reason: `HTTP ${res.status}${detail ? `: ${detail}` : ''}` });
          }
        } catch (e) {
          failed.push({ title: chat.title, reason: e.message || String(e) });
        }
        done++;
        progressEl.textContent = `${done}/${items.length}件 完了`;
        await sleep(rand(DELAY_MIN, DELAY_MAX));
      }
    } finally {
      setBusy(false);
      renderList();
      const after = unassignedChats().length;
      const rest = state.applyRun && !reclassBox.checked ? after : 0;
      showResult(done, items.length, failed, { before, after, rest });

      // 全部成功したときだけ、完了表示を 2 秒見せてから自動再読み込み。
      // 続けて分別する残りがあるときは、ボタンを消さないよう読み込まない。
      if (!failed.length && !state.stop && !rest) {
        state.reloadTimer = setTimeout(() => location.reload(), 2000);
      }
      state.applyRun = false;
    }
    return true;
  }

  // ---- ChatGPT に分別させる（プロンプトをコピー → 出力を貼り付け） ----
  async function openChatGptMode({ continuing = false } = {}) {
    if (state.busy) return;
    if (!proposalEl.hidden || !pasteEl.hidden) return;
    if (!state.conversations.length) return setStatus('一覧の読み込みが終わってから押してください', true);

    const includeAssigned = reclassBox.checked;
    const pool = state.conversations.filter((c) => !isCustomGpt(c) && (includeAssigned || !c.projectId));
    if (!pool.length) {
      return setStatus(includeAssigned ? '対象のチャットがありません' : 'プロジェクト未所属のチャットがありません', true);
    }
    // 100 件ずつ。続けて分別するときは全体の進捗を引き継ぐ
    if (!continuing) {
      state.batchBase = 0;
      state.batchTotal = pool.length;
    }
    const chats = pool.slice(0, PROMPT_BATCH);
    state.promptChats = chats;
    state.proposals = [];

    const prompt = buildPrompt(chats, state.projects, includeAssigned);
    const rest = pool.length - chats.length;
    const progress = state.batchTotal > chats.length ? `全体進捗 ${state.batchBase}/${state.batchTotal}件（今回 ${chats.length}件）` : `対象 ${chats.length}件`;
    const info = `${progress}${rest ? ` / 残り ${rest}件` : ''}${includeAssigned ? ' / 所属済みも対象' : ''}`;
    showPasteView(info);

    let copied = false;
    try {
      await navigator.clipboard.writeText(prompt);
      copied = true;
    } catch {
      pasteText.value = prompt; // 自動コピーできない環境向けの保険
    }
    if (!copied) {
      showCopyBanner(false);
      pasteText.className = '';
      setStatus('下の欄の文を手動でコピーしてChatGPTに送り、返ってきたJSONをこの欄に貼り付けてください', true);
    }
    state.copied = copied;
    state.promptText = prompt;
    savePending();
  }

  function buildPrompt(chats, projects, includeAssigned) {
    const titles = chats.map((c, i) => {
      const current = c.projectId ? projects.find((p) => p.id === c.projectId) : null;
      const now = current ? `（現在: ${current.name}）` : '';
      return `${i + 1}. ${String(c.title).replace(/\s+/g, ' ').slice(0, 120)}${now}`;
    });
    return [
      'あなたはChatGPTのチャット履歴をプロジェクトに整理する作業を手伝います。',
      '',
      '# 既存プロジェクト（この名前はそのまま使う）',
      ...(projects.length ? projects.map((p) => `- ${p.name}`) : ['- （なし）']),
      '',
      '# チャットのタイトル一覧',
      ...titles,
      '',
      '# 指示',
      '- 各チャットを内容から推測し、既存プロジェクトのどれかに割り当てる。',
      '- 既存に合うものは既存名をそのまま使う。合わないものだけ新しいプロジェクト名を提案する。',
      '- プロジェクトは全体で最大10個程度にまとめる。',
      '- 判断できないチャットは project を "未分類" にする。',
      '- すべての番号を 1 回ずつ出力する（番号は上の一覧の番号）。',
      ...(includeAssigned
        ? ['- タイトルに「（現在: …）」があるチャットは既にそのプロジェクトに入っているが、現在の所属が正しいとは限らない。タイトルから判断して付け直せ。']
        : []),
      '',
      '# 出力形式',
      '次のJSONだけを返す（説明文は書かない。コードブロックは可）:',
      '{"assignments":[{"chat":1,"project":"プロジェクト名"}]}',
    ].join('\n');
  }

  function importResult() {
    if (state.busy) return;
    const text = pasteText.value.trim();
    if (!text) return setStatus('貼り付け欄が空です', true);
    if (text.includes('# 出力形式') || text.includes('# チャットのタイトル一覧')) {
      return setStatus('これは分別用プロンプトです。ChatGPTの返答（JSON）を貼り付けてください', true);
    }
    const chats = state.promptChats;
    if (!chats.length) return setStatus('先に「ChatGPTに分別させる」を押してください', true);

    let parsed;
    try {
      parsed = parseJsonLoose(text);
    } catch (e) {
      return setStatus(`JSONを読み取れませんでした: ${e.message}`, true);
    }
    const list = Array.isArray(parsed?.assignments) ? parsed.assignments : [];
    if (!list.length) return setStatus('assignments が空です', true);

    const byNo = new Map(); // 番号 -> プロジェクト名。先に書かれたものを優先
    let outOfRange = 0;
    let duplicates = 0;
    for (const a of list) {
      const no = Number(a?.chat);
      if (!Number.isInteger(no) || no < 1 || no > chats.length) {
        outOfRange++;
        continue;
      }
      if (byNo.has(no)) {
        duplicates++;
        continue;
      }
      const project = String(a?.project ?? '').trim();
      byNo.set(no, project || '未分類');
    }
    if (!byNo.size) return setStatus('使える行がありませんでした（番号がすべて範囲外）', true);

    const groups = new Map();
    const unmatched = [];
    chats.forEach((chat, i) => {
      const project = byNo.get(i + 1);
      if (!project) return;
      const entry = { chat, ruleProject: project === '未分類' ? null : project, box: null, select: null };
      if (entry.ruleProject) {
        if (!groups.has(entry.ruleProject)) groups.set(entry.ruleProject, []);
        groups.get(entry.ruleProject).push(entry);
      } else {
        unmatched.push(entry);
      }
    });
    state.proposals = [...[...groups.values()].flat(), ...unmatched];
    changedOnlyBox.checked = false;
    changedOnlyLabel.hidden = false;
    renderProposal();
    clearPending();

    pasteEl.hidden = true;
    proposalEl.hidden = false;
    applyBtn.hidden = false;
    const missing = chats.length - byNo.size;
    const unclear = unmatched.length;
    setStatus(
      `${byNo.size}件を反映（未分類 ${unclear}件${outOfRange ? ` / 範囲外 ${outOfRange}` : ''}${duplicates ? ` / 重複 ${duplicates}` : ''}${missing ? ` / 回答なし ${missing}` : ''}）`,
    );
  }

  // コードブロックや説明文が付いていても JSON 部分だけ取り出す
  function parseJsonLoose(text) {
    const s = String(text).trim();
    const start = s.indexOf('{');
    const end = s.lastIndexOf('}');
    if (start < 0 || end <= start) throw new Error('{ } が見つかりません');
    return JSON.parse(s.slice(start, end + 1));
  }

  function closeProposal() {
    if (state.busy) return;
    proposalEl.hidden = true;
    pasteEl.hidden = true;
    copyBanner.hidden = true;
    pasteText.className = '';
    listEl.hidden = false;
    moveBtn.hidden = false;
    applyBtn.hidden = true;
    backBtn.hidden = true;
    chatGptBtn.hidden = false;
    changedOnlyLabel.hidden = true;
    changedOnlyBox.checked = false;
    state.proposals = [];
    state.promptChats = [];
    clearPending();
    setStatus('');
  }

  function renderProposal() {
    const frag = document.createDocumentFragment();
    const pool = changedOnlyBox.checked
      ? state.proposals.filter((e) => !(e.chat.projectId && e.select && e.select.value === e.chat.projectId))
      : state.proposals;
    let i = 0;
    while (i < pool.length) {
      const group = pool[i].ruleProject || '未分類';
      let j = i + 1;
      while (j < pool.length && (pool[j].ruleProject || '未分類') === group) j++;
      frag.append(proposalGroup(group, pool.slice(i, j)));
      i = j;
    }
    if (!pool.length) {
      frag.append(h('div', { class: 'cpm-empty', text: changedOnlyBox.checked ? '変更がある行はありません' : '未所属のチャットがありません' }));
    }
    proposalEl.replaceChildren(frag);
  }

  // グループ見出し: 折りたたみ＋件数＋全チェック
  function proposalGroup(name, entries) {
    const body = h('div', { class: 'cpm-gbody' }, ...entries.map(proposalItem));
    const arrow = h('span', { class: 'cpm-garrow', text: '▼' });
    const all = h('input', { type: 'checkbox', class: 'cpm-gcheck', title: 'このグループを全てチェック／外す' });
    const head = h(
      'div',
      { class: 'cpm-group' },
      arrow,
      h('span', { class: 'cpm-gname', text: name === '未分類' ? '未分類' : `→ ${name}` }),
      h('span', { class: 'cpm-gcount', text: `（${entries.length}件）` }),
      all,
    );

    // チェックできる行（移動先があり、変更なしでない）だけを対象にする
    const targets = () => entries.filter((e) => !e.box.disabled && e.select.value);
    const sync = () => {
      const list = targets();
      all.checked = list.length > 0 && list.every((e) => e.box.checked);
      all.disabled = !list.length;
    };
    all.addEventListener('change', () => {
      for (const e of targets()) e.box.checked = all.checked;
      sync();
    });
    all.addEventListener('click', (ev) => ev.stopPropagation()); // 折りたたみと分離
    for (const e of entries) {
      e.box.addEventListener('change', sync);
      e.select.addEventListener('change', sync);
    }
    head.addEventListener('click', () => {
      body.hidden = !body.hidden;
      arrow.textContent = body.hidden ? '▶' : '▼';
    });
    sync();
    return h('div', { class: 'cpm-section' }, head, body);
  }

  function proposalItem(entry) {
    const existing = entry.ruleProject ? findProjectByName(entry.ruleProject) : null;
    const fallback = existing ? existing.id : entry.ruleProject ? `new:${entry.ruleProject}` : '';
    const currentId = entry.chat.projectId || '';
    // フィルタで描き直しても、手で変えたチェックと移動先を失わない
    const prevValue = entry.select ? entry.select.value : fallback;
    const prevChecked = entry.box ? entry.box.checked : !!fallback;
    const unchanged = !!currentId && prevValue === currentId;

    const box = h('input', {
      type: 'checkbox',
      ...(prevChecked && !unchanged ? { checked: 'checked' } : {}),
      ...(unchanged ? { disabled: 'disabled' } : {}),
    });
    const select = h('select', { class: 'cpm-psel' });
    select.append(h('option', { value: '', text: '（移動先を選ぶ）' }));
    for (const p of state.projects) select.append(h('option', { value: p.id, text: p.name }));
    if (entry.ruleProject && !existing) {
      select.append(h('option', { value: `new:${entry.ruleProject}`, text: `（新規作成）${entry.ruleProject}` }));
    }
    select.value = prevValue;
    entry.box = box;
    entry.select = select;

    const sameTag = h('span', { class: 'cpm-tag', text: '変更なし', ...(unchanged ? {} : { hidden: 'hidden' }) });
    const row = h(
      'label',
      { class: `cpm-prow${unchanged ? ' cpm-prow--off' : ''}` },
      box,
      h('span', { class: 'cpm-name', text: entry.chat.title }),
      sameTag,
    );

    // 移動先を現在の所属と同じに戻したら「変更なし」に戻す
    select.addEventListener('change', () => {
      const same = !!currentId && select.value === currentId;
      box.checked = !same;
      box.disabled = same;
      row.className = `cpm-prow${same ? ' cpm-prow--off' : ''}`;
      sameTag.hidden = !same;
    });

    return h('div', { class: 'cpm-pitem' }, row, select);
  }

  async function applyProposal() {
    if (state.busy) return;
    const picked = state.proposals.filter((e) => e.box.checked && e.select.value);
    if (!picked.length) return setStatus('適用する提案にチェックを入れてください', true);

    const wanted = [...new Set(picked.filter((e) => e.select.value.startsWith('new:')).map((e) => e.select.value.slice(4)))];
    const toCreate = wanted.filter((name) => !findProjectByName(name)); // 同名が既にあれば作らない

    // 確認は 1 回だけ。作成する名前・移動件数・移動先ごとの件数をまとめて出す
    const brief = new Map();
    for (const e of picked) {
      const v = e.select.value;
      const name = v.startsWith('new:') ? v.slice(4) : state.projects.find((p) => p.id === v)?.name || v;
      brief.set(name, (brief.get(name) || 0) + 1);
    }
    const lines = [
      `移動するチャット: ${picked.length}件`,
      ...(toCreate.length ? ['新規作成するプロジェクト:', ...toCreate.map((n) => `・${n}`)] : []),
      '移動先ごとの件数:',
      ...[...brief].map(([name, n]) => `・${name} … ${n}件`),
    ];
    if (!(await askConfirm('この内容で実行しますか？', lines))) return;

    setBusy(true);
    const created = new Map();
    try {
      for (const name of toCreate) {
        if (findProjectByName(name)) continue; // 作成直後に増えた同名もここで防ぐ
        setStatus(`プロジェクトを作成中…（${name}）`);
        const res = await api(EP.createProject, {
          method: 'POST',
          body: { emoji: null, instructions: '', memory_scope: 'unset', name, theme: null },
        });
        const json = res.ok ? await res.json().catch(() => ({})) : {};
        const gizmo = json?.resource?.gizmo;
        if (!gizmo?.id) {
          setStatus(`プロジェクト「${name}」の作成に失敗しました (HTTP ${res.status})`, true);
          return;
        }
        const id = normalizeGizmoId(gizmo.id);
        const displayName = gizmo.display?.name || name;
        created.set(name, id);
        state.projects.push({ id, name: displayName, canWrite: true });
        renderProjects();
        setStatus(`プロジェクトを作成しました: ${displayName}`);
      }

      // 同名再作成を防ぐため、作成後は一覧を取り直す
      if (toCreate.length) {
        setStatus('プロジェクト一覧を再取得中…');
        const fresh = await loadProjects();
        if (fresh.length) {
          state.projects = fresh;
          renderProjects();
        }
      }

      const idFor = (value) => {
        if (!value.startsWith('new:')) return value;
        const name = value.slice(4);
        return created.get(name) || findProjectByName(name)?.id || '';
      };
      const items = picked
        .map((e) => ({ chat: e.chat, targetId: idFor(e.select.value) }))
        .filter((i) => i.targetId);
      if (!items.length) return setStatus('移動先のプロジェクトがありません', true);
      state.applyRun = true; // 完了表示に「続けて分別」を出すため
      if (await runMoves(items, { force: true, skipConfirm: true })) {
        state.batchBase += items.length;
        closeProposal();
      }
    } catch (e) {
      setStatus(e.message || String(e), true);
    } finally {
      if (state.busy) setBusy(false);
    }
  }

  function showResult(done, total, failed, change = {}) {
    const ok = done - failed.length;
    const big = failed.length ? `完了: 成功 ${ok}件 / 失敗 ${failed.length}件 / 処理 ${done}/${total}件` : `完了: 成功 ${ok}件`;
    const autoReload = !failed.length && !state.stop && !change.rest;
    const shift =
      Number.isFinite(change.before) && Number.isFinite(change.after)
        ? h('div', {
            class: 'cpm-shift',
            text: change.before === change.after ? `未分別 ${change.before}件（変化なし）` : `未分別 ${change.before}件 → ${change.after}件`,
          })
        : null;
    doneEl.replaceChildren(
      ...[
        h('div', { class: `cpm-result${failed.length ? ' cpm-result--warn' : ''}`, text: `${big}${state.stop ? '（途中で停止）' : ''}` }),
        shift,
        failed.length
          ? h(
              'ul',
              { class: 'cpm-fails' },
              ...failed.map((f) => h('li', {}, h('b', { text: f.title }), h('span', { class: 'cpm-reason', text: ` — ${f.reason}` }))),
            )
          : null,
        change.rest
          ? h(
              'div',
              { class: 'cpm-continue' },
              h('span', { text: `残り${change.rest}件。続けて分別しますか？` }),
              h('button', { type: 'button', text: '続けて分別する', on: { click: () => openChatGptMode({ continuing: true }) } }),
            )
          : null,
        h(
          'div',
          { class: 'cpm-reload' },
          h('span', {
            text: autoReload
              ? '2秒後に自動で再読み込みします。'
              : failed.length
                ? '失敗したチャットは上の一覧を確認してください。'
                : change.rest
                  ? '続けて分別すると残りを処理できます。'
                  : '途中で停止しました。',
          }),
          h('button', { type: 'button', text: '再読み込み', on: { click: () => location.reload() } }),
        ),
      ].filter(Boolean),
    );
    doneEl.hidden = false;
    setStatus('');
  }
})();
