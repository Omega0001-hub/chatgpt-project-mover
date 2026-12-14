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

  // 定番構成（v0.4.0）: バージョン・外部リンク先・多言語。KE が差し替えるURLはここだけ。
  const CPM_VERSION = (() => { try { return chrome.runtime.getManifest?.().version || '0.4.0'; } catch { return '0.4.0'; } })();
  const GITHUB_REPO_URL = 'https://github.com/Omega0001-hub/chatgpt-project-mover';
  const GITHUB_ISSUES_URL = GITHUB_REPO_URL + '/issues/new?title=' + encodeURIComponent('[不具合報告]');
  const DONATE_URL = GITHUB_REPO_URL; // KE が後で寄付ページURLに差し替える
  const WEBSTORE_URL = 'https://chromewebstore.google.com/'; // 公開後に評価ページURLへ差し替える
  const RATING_THRESHOLD = 30; // 分別成功が累計この件数に達したら評価をお願いする（1回だけ）
  const EN_DICT = {
    "appName": "ChatGPT Project Bulk Mover",
    "appDesc": "Move ChatGPT chats into projects in bulk (for personal use).",
    "actionTitle": "Open/close the project bulk mover",
    "cmdTogglePanel": "Toggle the project bulk mover panel",
    "ctxOpenPanel": "Open project bulk sorter",
    "popupGuide": "This extension works on the ChatGPT site.",
    "popupOpenChatgpt": "Open ChatGPT",
    "popupNote": "If nothing happens on the ChatGPT tab, reload the page and try again.",
    "welcomeTitle": "Welcome to ChatGPT Project Bulk Mover",
    "welcomeLead": "Tidy up scattered chats into projects. The basic flow is two copy-pastes.",
    "step1Title": "1. Create the prompt",
    "step1Body": "On a ChatGPT tab, click the extension icon to open the panel and press \"Let ChatGPT sort\". The numbered chat list is copied to your clipboard.",
    "step2Title": "2. Paste it into ChatGPT",
    "step2Body": "Open a new ChatGPT chat, paste and send. Copy the JSON it returns.",
    "step3Title": "3. Paste into the panel and review",
    "step3Body": "Paste the JSON into the panel, press \"Import result\", review the proposal, then press \"Apply proposal\". Nothing moves before that.",
    "pinTitle": "Pin the extension icon",
    "pinStep1": "Click the puzzle-piece icon (Extensions menu) at the top-right of the toolbar",
    "pinStep2": "Click the pin next to \"ChatGPT Project Bulk Mover\"",
    "pinStep3": "Once the icon appears in the toolbar, click it on a chatgpt.com tab to open/close the panel",
    "pinStep4": "You can also toggle the panel with Ctrl+Shift+P (Command+Shift+P on Mac). Change it at chrome://extensions/shortcuts.",
    "welcomeOpenChatgpt": "Open ChatGPT",
    "welcomeOptions": "Open settings",
    "welcomePrivacy": "Privacy policy",
    "welcomeNote": "Note: this extension uses OpenAI's private internal API, which may change without notice. Test with 2-3 chats first.",
    "changelogTitle": "Changelog",
    "optionsTitle": "Settings — ChatGPT Project Bulk Mover",
    "optLanguage": "Language",
    "optLanguageAuto": "Auto (browser language)",
    "optLanguageJa": "Japanese",
    "optLanguageEn": "English",
    "optTheme": "Theme (panel)",
    "optThemeAuto": "Auto (follow ChatGPT)",
    "optThemeDark": "Dark",
    "optThemeLight": "Light",
    "optResetWidth": "Reset panel width",
    "optResetWidthBtn": "Reset",
    "optResetTutorial": "Show the first-run tutorial again",
    "optResetTutorialBtn": "Allow showing it again",
    "optResetRating": "Reset the rating prompt",
    "optResetRatingBtn": "Reset",
    "optSaved": "Saved.",
    "optLinksTitle": "Links",
    "optPrivacy": "Privacy policy",
    "optChangelog": "Changelog",
    "optWelcome": "Welcome page",
    "optDonate": "Donate (optional)",
    "optShare": "Share",
    "optShareX": "Share on X",
    "optGithub": "GitHub repository",
    "optVersion": "Version",
    "optNote": "Settings are stored only in this browser's extension storage. Nothing is sent externally.",
    "privacyTitle": "Privacy Policy — ChatGPT Project Bulk Mover",
    "privacyUpdated": "Last updated: 2026",
    "privacyP1": "This extension is used to move chats into projects on chatgpt.com.",
    "privacyP2": "Information collected: none. No analytics, tracking, advertising, or personal-data collection.",
    "privacyP3": "Communication: only the chatgpt.com internal API. External sites such as GitHub are contacted only when you click a link yourself.",
    "privacyP4": "Local storage: panel width, language/theme settings, tutorial-seen flag, the last move log (for undo), cumulative success count, and seen version are stored in chrome.storage.local. Nothing is sent externally.",
    "privacyP5": "Tokens: access tokens are never stored; they are fetched from the page session each time and kept only in memory. Chat contents are never fetched or sent.",
    "privacyP6": "Deletion: use the resets on the settings page, or uninstall the extension to erase stored data.",
    "panelTitle": "Project Bulk Mover",
    "filterPh": "Filter by title",
    "targetProjectPh": "Target project…",
    "move": "Move",
    "applyProposal": "Apply proposal",
    "stop": "Stop",
    "chatgptSort": "Let ChatGPT sort",
    "chatgptSortTitle": "Copies the sorting prompt",
    "backToList": "Back to list",
    "viewUnassigned": "View unassigned",
    "viewAll": "View all chats",
    "undoMove": "Undo last sort",
    "resizeTitle": "Drag to resize",
    "close": "Close",
    "reclassLabel": "Also re-sort chats already in projects",
    "changedOnlyLabel": "Show changed rows only",
    "pastePh": "Paste ChatGPT's JSON output here",
    "importResult": "Import result",
    "pasteNote": "Paste ChatGPT's reply below and press \"Import result\" (nothing moves yet).",
    "copyOkTitle": "✅ Prompt copied!",
    "copyRestoredTitle": "📋 Waiting for a paste (prompt already copied)",
    "copyWarnTitle": "⚠️ Automatic copy failed",
    "bannerStep1": "Open a new ChatGPT chat",
    "bannerStep2": "Paste and send",
    "bannerStep3": "Paste the returned JSON below",
    "openNewChat": "Open new chat",
    "restoredStatus": "Waiting for a paste. Paste ChatGPT's JSON reply below",
    "manualCopyStatus": "Copy the text below manually, send it to ChatGPT, then paste the returned JSON here",
    "manualCopyRestored": "Automatic copy failed, so copy the text below manually and send it to ChatGPT",
    "sessionFail": "Failed to get the session (HTTP $1). Are you logged in to chatgpt.com?",
    "noToken": "accessToken is empty (not logged in). Log in and reload the page.",
    "chatListFail": "Failed to load chats (HTTP $1)",
    "projectListFail": "Failed to load projects (HTTP $1)",
    "untitled": "(Untitled)",
    "unnamedProject": "(Unnamed project)",
    "noPermissionSuffix": " (no write permission)",
    "unassignedCount": "Unassigned: $1",
    "allSorted": "All sorted",
    "undoBtnLabel": "Undo last sort ($1)",
    "undoNone": "No move to undo",
    "undoConfirmTitle": "Undo the last sort?",
    "undoConfirmLine": "Move $1 chats back to their previous projects.",
    "undoMore": "…and $1 more",
    "undoNote": "Chats that were unassigned will be removed from their projects.",
    "undoOk": "Undo",
    "undoing": "Undoing… ($1/$2)",
    "undoDone": "Undo: moved $1 back",
    "failSuffix": " / $1 failed",
    "dupTitle": "⚠ $1 duplicate project names",
    "dupGroup": "$1 x$2: $3",
    "dupEmptyNone": "No empty duplicates (projects with chats are kept)",
    "deleteDupBtn": "Delete $1 empty duplicates",
    "deleteDupTitle": "Delete the empty duplicates?",
    "deleteDupLine1": "Delete these projects:",
    "deleteDupNote": "Anything containing chats will not be deleted.",
    "deleteOk": "Delete",
    "deleting": "Deleting… ($1)",
    "inProjectAbort": "Aborted: project contains chats",
    "deleteDone": "Deleted $1 empty duplicates",
    "unassignedOnlyStatus": "Showing only unassigned chats (newest first)",
    "customGptTag": "Custom GPT (cannot move)",
    "archivedTag": "Archived",
    "moveTargetPh": "Choose destination…",
    "cannotMoveCustom": "Cannot move (custom GPT)",
    "emptyFilter": "No matching chats",
    "emptyUnassigned": "No unassigned chats",
    "emptyChats": "No chats",
    "progressSelected": "$1/$2 selected",
    "unassignedNeedTarget": "Choose a destination and check the chats to move",
    "chooseTargetProject": "Choose a target project",
    "alreadyInTarget": "Selected chats are already in \"$1\"",
    "chooseChats": "Select chats to move",
    "moveConfirm": "Move $1 chats $2? Are you sure?",
    "moveToOne": "to \"$1\"",
    "moveToManyItem": "\"$1\" x$2",
    "movingStatus": "Moving $1/$2… ($3)",
    "stopWaitStatus": "Will stop after the current chat finishes…",
    "loading": "Loading…",
    "loadSummary": "$1 chats / $2 projects",
    "closeBusyConfirm": "Still processing. Closing will interrupt it. Close anyway?",
    "needLoadFirst": "Wait for the list to load first",
    "noTargetChats": "No chats to sort",
    "noUnassignedChats": "No unassigned chats",
    "batchProgress": "Overall $1/$2 (this batch: $3)",
    "targetCount": "$1 to sort",
    "restSuffix": " / $1 remaining",
    "inclAssignedSuffix": " / includes assigned chats",
    "currentProjectSuffix": " (current: $1)",
    "promptIntro": "Help me organize my ChatGPT chat history into projects.",
    "promptExisting": "# Existing projects (use these names as-is)",
    "promptNone": "- (none)",
    "promptTitles": "# Chat titles",
    "promptInstructions": "# Instructions",
    "promptInst1": "- Guess each chat's topic and assign it to one of the existing projects.",
    "promptInst2": "- Reuse existing names as-is. Propose a new project name only when nothing fits.",
    "promptInst3": "- Keep the total number of projects to about 10 or fewer.",
    "promptInst4": "- If you cannot tell, set project to \"Unclassified\".",
    "promptInst5": "- Output every number exactly once (using the numbers above).",
    "promptInstReclass": "- Chats marked \"(current: …)\" are already in that project, but the current assignment may be wrong. Re-judge from the title.",
    "promptOutput": "# Output format",
    "promptOutputNote": "Return only the following JSON (no explanation; a code block is fine):",
    "pasteEmpty": "The paste box is empty",
    "promptPasteError": "That looks like the sorting prompt itself. Paste ChatGPT's JSON reply instead",
    "importFirst": "Press \"Let ChatGPT sort\" first",
    "jsonFail": "Could not read the JSON: $1",
    "assignmentsEmpty": "assignments is empty",
    "noUsableRows": "No usable rows (all numbers were out of range)",
    "unclassifiedWord": "Unclassified",
    "importSummaryMain": "Imported $1 (unclassified $2",
    "skipOutOfRange": " / out of range $1",
    "skipDup": " / duplicates $1",
    "skipMissing": " / missing $1",
    "summaryClose": ")",
    "groupCount": " ($1)",
    "chooseTargetPh2": "(choose destination)",
    "newProjectOpt": "(new) $1",
    "unchangedTag": "Unchanged",
    "emptyChangedOnly": "No changed rows",
    "emptyNoUnassigned": "No unassigned chats",
    "pickProposalStatus": "Check at least one proposal row to apply",
    "applyConfirmTitle": "Apply this?",
    "applyMoveCount": "Chats to move: $1",
    "applyNewProjects": "Projects to create:",
    "applyPerTarget": "Chats per destination:",
    "creatingProject": "Creating project… ($1)",
    "createFail": "Failed to create project \"$1\" (HTTP $2)",
    "createdProject": "Created project: $1",
    "refetchProjects": "Reloading the project list…",
    "noTargetProject": "No destination project",
    "resultSuccess": "Done: $1 succeeded",
    "resultWithFails": "Done: $1 succeeded / $2 failed / processed $3/$4",
    "stoppedSuffix": " (stopped partway)",
    "shiftNone": "Unassigned: $1 (no change)",
    "shiftChange": "Unassigned: $1 → $2",
    "continueRest": "$1 remaining. Continue sorting?",
    "continueBtn": "Continue sorting",
    "reloadAutoNote": "Reloading automatically in 2 seconds.",
    "reloadFailNote": "Check the failures listed above.",
    "reloadContinueNote": "Continue sorting to process the rest.",
    "reloadStoppedNote": "Stopped partway.",
    "reloadBtn": "Reload",
    "execute": "Run",
    "cancel": "Cancel",
    "linkFeedback": "Feedback / issues",
    "linkPrivacy": "Privacy",
    "linkDonate": "Donate",
    "linkOptions": "Settings",
    "ratingText": "If this helped, please rate it on the Chrome Web Store ★",
    "ratingRate": "Rate",
    "ratingClose": "No thanks",
    "updateText": "Updated to v$1. See what's new.",
    "updateDetails": "What's new",
    "tutTitle": "Quick tour (first run only)",
    "tutSkip": "Skip",
    "tutNext": "Next",
    "tutStep1": "\"Let ChatGPT sort\" copies a prompt; paste ChatGPT's JSON reply back to get a sorting proposal (two copy-pastes).",
    "tutStep2": "Filter by title here, or view only unassigned chats.",
    "tutStep3": "\"View unassigned\" shows only chats without a project, each with its own destination picker.",
    "tutStep4": "\"Move\" moves the checked chats in bulk. The last move can be undone.",
    "unassignedTitle": "Show only chats that are not in a project",
    "undoTitle": "Move the last batch back to its previous projects",
    "movingProgress": "$1/$2 moving…",
    "doneProgress": "$1/$2 done"
  };
  let LANG = (() => { try { return /^ja/i.test(chrome.i18n?.getUILanguage?.() || '') ? 'ja' : 'en'; } catch { return 'en'; } })();
  const t = (key, ja, subs) => {
    let out = LANG === 'en' && EN_DICT[key] ? EN_DICT[key] : ja;
    if (Array.isArray(subs)) subs.forEach((v, i) => { out = String(out).replaceAll('$' + (i + 1), String(v)); });
    return out;
  };
  const extUrl = (path) => { try { return chrome.runtime.getURL?.(path) || path; } catch { return path; } };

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
      throw new Error(t('sessionFail', `セッション取得に失敗 (HTTP ${res.status})。chatgpt.com にログインしているか確認してください。`, [res.status]));
    }
    const json = await res.json();
    if (!json.accessToken) {
      throw new Error(t('noToken', 'accessToken が空です（未ログイン）。ログインしてから再読み込みしてください。'));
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
      if (!res.ok) throw new Error(t('chatListFail', `チャット一覧の取得に失敗 (HTTP ${res.status})`, [res.status]));
      const json = await res.json();
      const items = json.items || [];
      for (const it of items) {
        if (!it.id) continue;
        out.push({
          id: it.id,
          title: it.title || t('untitled', '(無題)'),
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
      if (!res.ok) throw new Error(t('projectListFail', `プロジェクト一覧の取得に失敗 (HTTP ${res.status})`, [res.status]));
      const json = await res.json();
      for (const item of json.items || []) {
        const g = item?.gizmo?.gizmo;
        if (!g?.id) continue;
        if (g.gizmo_type && g.gizmo_type !== 'snorlax') continue; // カスタム GPT を除外
        if (!PROJECT_ID.test(g.id)) continue;
        out.push({
          id: normalizeGizmoId(g.id),
          name: g.display?.name || t('unnamedProject', '(無名のプロジェクト)'),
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
              title: it.title || t('untitled', '(無題)'),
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
  const filterInput = h('input', { id: 'cpm-filter', type: 'search', placeholder: t('filterPh', 'タイトルで絞り込み') });
  const projectPhOption = h('option', { value: '', text: t('targetProjectPh', '移動先プロジェクト…') });
  const projectSelect = h('select', { id: 'cpm-project' }, projectPhOption);
  const statusEl = h('div', { id: 'cpm-status', class: 'cpm-status' });
  const listEl = h('div', { id: 'cpm-list', class: 'cpm-list' });
  const proposalEl = h('div', { id: 'cpm-proposal', class: 'cpm-list', hidden: 'hidden' });
  const doneEl = h('div', { id: 'cpm-done', class: 'cpm-done', hidden: 'hidden' });
  const progressEl = h('span', { id: 'cpm-progress', text: t('progressSelected', '0/0件選択', [0, 0]) });
  const moveBtn = h('button', { id: 'cpm-move', class: 'cpm-primary', type: 'button', text: t('move', '移動する') });
  const applyBtn = h('button', { id: 'cpm-apply', class: 'cpm-primary', type: 'button', text: t('applyProposal', '提案を適用'), hidden: 'hidden' });
  const stopBtn = h('button', { id: 'cpm-stop', type: 'button', text: t('stop', '止める'), disabled: 'disabled' });
  const chatGptBtn = h('button', {
    id: 'cpm-chatgpt',
    class: 'cpm-primary',
    type: 'button',
    text: t('chatgptSort', 'ChatGPTに分別させる'),
    title: t('chatgptSortTitle', '分別用プロンプトをコピーします'),
  });
  const backBtn = h('button', { id: 'cpm-back', type: 'button', text: t('backToList', '一覧に戻る'), hidden: 'hidden' });
  const unassignedCount = h('span', { id: 'cpm-unassigned-count', class: 'cpm-unassigned-count' });
  const unassignedBtn = h('button', {
    id: 'cpm-unassigned-btn',
    class: 'cpm-unassigned-btn',
    type: 'button',
    text: t('viewUnassigned', '未分別を見る'),
    title: t('unassignedTitle', 'プロジェクトに入っていないチャットだけを表示します'),
  });
  const undoBtn = h('button', {
    id: 'cpm-undo',
    type: 'button',
    text: t('undoMove', '直前の振り分けを取り消す'),
    title: t('undoTitle', '前回の移動を元のプロジェクトへ戻します'),
    hidden: 'hidden',
  });
  const resizeHandle = h('div', { id: 'cpm-resize', class: 'cpm-resize', title: t('resizeTitle', 'ドラッグで幅を変更') });
  const dupEl = h('div', { id: 'cpm-dup', class: 'cpm-dup', hidden: 'hidden' });

  // 幅・取り消しログは拡張のローカルストレージのみ（外部送信なし）
  const STORE_KEYS = {
    width: 'cpmPanelWidth',
    undo: 'cpmLastMoveLog',
    lang: 'cpmLang',
    theme: 'cpmTheme',
    tutorial: 'cpmTutorialSeen',
    ratingDone: 'cpmRatingDone',
    successCount: 'cpmSuccessCount',
    seenVersion: 'cpmSeenVersion',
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
  const confirmOk = h('button', { id: 'cpm-confirm-ok', class: 'cpm-primary', type: 'button', text: t('execute', '実行する') });
  const confirmCancel = h('button', { id: 'cpm-confirm-cancel', type: 'button', text: t('cancel', 'やめる') });
  const confirmEl = h(
    'div',
    { id: 'cpm-confirm', class: 'cpm-confirm', hidden: 'hidden' },
    h('div', { class: 'cpm-confirm-card' }, confirmTitle, confirmBody, h('div', { class: 'cpm-confirm-actions' }, confirmCancel, confirmOk)),
  );
  let confirmResolve = null;

  function askConfirm(title, lines, { okText = t('execute', '実行する'), cancelText = t('cancel', 'やめる') } = {}) {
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
  const reclassText = h('span', { text: t('reclassLabel', 'すでにプロジェクトに入っているチャットも分類し直す') });
  const reclassLabel = h('label', { class: 'cpm-reclass' }, reclassBox, reclassText);
  const changedOnlyBox = h('input', { id: 'cpm-changed-only', type: 'checkbox' });
  const changedOnlyText = h('span', { text: t('changedOnlyLabel', '変更がある行だけ表示') });
  const changedOnlyLabel = h('label', { id: 'cpm-changed-only-label', class: 'cpm-reclass', hidden: 'hidden' }, changedOnlyBox, changedOnlyText);

  const pasteText = h('textarea', {
    id: 'cpm-paste-text',
    rows: '5',
    placeholder: t('pastePh', 'ChatGPTの出力（JSON）をここに貼り付け'),
  });
  const pasteInfo = h('span', { id: 'cpm-paste-info' });
  const importBtn = h('button', { id: 'cpm-import', type: 'button', text: t('importResult', '結果を取り込む') });
  const copyBanner = h('div', { id: 'cpm-copied', class: 'cpm-banner', role: 'status', hidden: 'hidden' });
  const pasteNoteEl = h('div', { class: 'cpm-paste-note', text: t('pasteNote', 'ChatGPTの返答を下の欄に貼り付けて「結果を取り込む」を押してください（この時点では移動しません）。') });
  const pasteEl = h(
    'div',
    { id: 'cpm-paste', class: 'cpm-paste', hidden: 'hidden' },
    copyBanner,
    pasteNoteEl,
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
            ? t('copyRestoredTitle', '📋 貼り付け待ちです（プロンプトはコピー済み）')
            : t('copyOkTitle', '✅ プロンプトをコピーしました！')
          : t('copyWarnTitle', '⚠️ 自動コピーできませんでした'),
      }),
      h(
        'ol',
        { class: 'cpm-steps' },
        h('li', { text: t('bannerStep1', 'ChatGPTの新規チャットを開く') }),
        h('li', { text: t('bannerStep2', '貼り付けて送信する') }),
        h('li', { text: t('bannerStep3', '返ってきたJSONを下の欄に貼る') }),
      ),
      h('button', {
        id: 'cpm-newchat',
        class: 'cpm-newchat',
        type: 'button',
        text: t('openNewChat', '新規チャットを開く'),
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
      copied ? (restored ? t('restoredStatus', '貼り付け待ちです。ChatGPTの返信（JSON）を下の欄に貼ってください') : '') : '',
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
        setStatus(t('manualCopyRestored', '自動コピーできなかったため、下の欄の文を手動でコピーしてChatGPTに送ってください'), true);
      }
      refresh().finally(() => {
        if (pasteEl.hidden) return;
        if (v.copied === false) setStatus(t('manualCopyRestored', '自動コピーできなかったため、下の欄の文を手動でコピーしてChatGPTに送ってください'), true);
        else setStatus(t('restoredStatus', '貼り付け待ちです。ChatGPTの返信（JSON）を下の欄に貼ってください'));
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

  const panelTitleEl = h('span', { class: 'cpm-title', text: t('panelTitle', 'プロジェクト一括移動') });
  const closeBtnEl = h('button', { class: 'cpm-x', type: 'button', 'aria-label': t('close', '閉じる'), text: '×', on: { click: closePanel } });
  const versionBtnEl = h('button', {
    id: 'cpm-version',
    class: 'cpm-linkbtn',
    type: 'button',
    text: `v${CPM_VERSION}`,
    title: t('changelogTitle', '更新履歴'),
    on: { click: () => { try { window.open?.(extUrl('changelog.html'), '_blank'); } catch { /* ignore */ } } },
  });
  const feedbackLinkEl = h('a', {
    class: 'cpm-linkbtn',
    href: GITHUB_ISSUES_URL,
    target: '_blank',
    rel: 'noopener noreferrer',
    text: t('linkFeedback', '不具合報告・リクエスト'),
  });
  const privacyLinkEl = h('a', {
    class: 'cpm-linkbtn',
    href: extUrl('privacy.html'),
    target: '_blank',
    rel: 'noopener noreferrer',
    text: t('linkPrivacy', 'プライバシー'),
  });
  const donateLinkEl = h('a', {
    class: 'cpm-linkbtn cpm-linkbtn--donate',
    href: DONATE_URL,
    target: '_blank',
    rel: 'noopener noreferrer',
    text: t('linkDonate', '寄付'),
  });
  const optionsBtnEl = h('button', {
    class: 'cpm-linkbtn',
    type: 'button',
    text: t('linkOptions', '設定'),
    on: {
      click: () => {
        try {
          if (chrome.runtime.openOptionsPage) chrome.runtime.openOptionsPage(() => void chrome.runtime.lastError);
          else window.open?.(extUrl('options.html'), '_blank');
        } catch {
          window.open?.(extUrl('options.html'), '_blank');
        }
      },
    },
  });
  const linksEl = h('div', { id: 'cpm-links', class: 'cpm-links' }, versionBtnEl, feedbackLinkEl, privacyLinkEl, donateLinkEl, optionsBtnEl);
  const updateEl = h('div', { id: 'cpm-update', class: 'cpm-notice', hidden: 'hidden' });
  const ratingEl = h('div', { id: 'cpm-rating', class: 'cpm-notice cpm-notice--rating', hidden: 'hidden' });
  const tutorialEl = h('div', { id: 'cpm-tutorial', class: 'cpm-tutorial', hidden: 'hidden' });

  const panel = h(
    'div',
    { id: 'cpm-panel', hidden: 'hidden' },
    resizeHandle,
    h(
      'div',
      { class: 'cpm-head' },
      panelTitleEl,
      closeBtnEl,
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
    linksEl,
    updateEl,
    ratingEl,
    tutorialEl,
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
    if (tutorialStep >= 0) return endTutorial(true);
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


  // ---- 定番構成（v0.4.0）: 言語・テーマ・チュートリアル・評価依頼・更新お知らせ ----
  function applyLang() {
    panelTitleEl.textContent = t('panelTitle', 'プロジェクト一括移動');
    filterInput.setAttribute('placeholder', t('filterPh', 'タイトルで絞り込み'));
    projectPhOption.textContent = t('targetProjectPh', '移動先プロジェクト…');
    moveBtn.textContent = t('move', '移動する');
    applyBtn.textContent = t('applyProposal', '提案を適用');
    stopBtn.textContent = t('stop', '止める');
    chatGptBtn.textContent = t('chatgptSort', 'ChatGPTに分別させる');
    chatGptBtn.setAttribute('title', t('chatgptSortTitle', '分別用プロンプトをコピーします'));
    backBtn.textContent = t('backToList', '一覧に戻る');
    unassignedBtn.textContent = state.unassignedOnly ? t('viewAll', '全チャットを見る') : t('viewUnassigned', '未分別を見る');
    unassignedBtn.setAttribute('title', t('unassignedTitle', 'プロジェクトに入っていないチャットだけを表示します'));
    undoBtn.setAttribute('title', t('undoTitle', '前回の移動を元のプロジェクトへ戻します'));
    reclassText.textContent = t('reclassLabel', 'すでにプロジェクトに入っているチャットも分類し直す');
    changedOnlyText.textContent = t('changedOnlyLabel', '変更がある行だけ表示');
    pasteText.setAttribute('placeholder', t('pastePh', 'ChatGPTの出力（JSON）をここに貼り付け'));
    pasteNoteEl.textContent = t('pasteNote', 'ChatGPTの返答を下の欄に貼り付けて「結果を取り込む」を押してください（この時点では移動しません）。');
    importBtn.textContent = t('importResult', '結果を取り込む');
    closeBtnEl.setAttribute('aria-label', t('close', '閉じる'));
    versionBtnEl.textContent = `v${CPM_VERSION}`;
    versionBtnEl.setAttribute('title', t('changelogTitle', '更新履歴'));
    feedbackLinkEl.textContent = t('linkFeedback', '不具合報告・リクエスト');
    privacyLinkEl.textContent = t('linkPrivacy', 'プライバシー');
    donateLinkEl.textContent = t('linkDonate', '寄付');
    optionsBtnEl.textContent = t('linkOptions', '設定');
    resizeHandle.setAttribute('title', t('resizeTitle', 'ドラッグで幅を変更'));
    renderUndoButton();
    renderUnassignedCount();
    if (state.conversations.length) renderList();
    if (state.proposals.length) renderProposal();
    if (tutorialStep >= 0) showTutorialStep();
  }

  let themeMode = 'auto';
  function detectDark() {
    try {
      const de = document.documentElement;
      if (de?.classList?.contains?.('dark')) return true;
      if (de?.classList?.contains?.('light')) return false;
      if (typeof getComputedStyle === 'function' && de) {
        const cs = getComputedStyle(de).colorScheme || '';
        if (cs.includes('dark') && !cs.includes('light')) return true;
        if (cs.includes('light') && !cs.includes('dark')) return false;
        const bg = getComputedStyle(document.body).backgroundColor || '';
        const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(bg);
        if (m) {
          const lum = (0.2126 * +m[1] + 0.7152 * +m[2] + 0.0722 * +m[3]) / 255;
          return lum < 0.5;
        }
      }
    } catch { /* 判定できなければOS設定へ */ }
    try {
      return !!window.matchMedia?.('(prefers-color-scheme: dark)')?.matches;
    } catch {
      return true;
    }
  }
  function applyTheme() {
    const dark = themeMode === 'dark' ? true : themeMode === 'light' ? false : detectDark();
    root.classList?.toggle?.('cpm-light', !dark);
    root.classList?.toggle?.('cpm-dark', dark);
  }

  let tutorialStep = -1;
  const tutorialTargets = () => [
    { el: chatGptBtn, key: 'tutStep1', ja: '「ChatGPTに分別させる」でプロンプトをコピーし、ChatGPTの返答JSONを貼り付けて振り分け案を作れます（コピペ2回）。' },
    { el: filterInput, key: 'tutStep2', ja: 'ここでタイトルを絞り込めます。未分別のチャットだけを見ることもできます。' },
    { el: unassignedBtn, key: 'tutStep3', ja: '「未分別を見る」で未所属のチャットだけを表示し、行ごとに移動先を選べます。' },
    { el: moveBtn, key: 'tutStep4', ja: '「移動する」でチェックしたチャットをまとめて移動します。直前の移動は取り消せます。' },
  ];
  function clearTutorialHighlight() {
    for (const { el } of tutorialTargets()) el.classList?.toggle?.('cpm-tutorial-on', false);
  }
  function showTutorialStep() {
    const steps = tutorialTargets();
    const step = steps[tutorialStep];
    if (!step) return endTutorial(true);
    clearTutorialHighlight();
    step.el.classList?.toggle?.('cpm-tutorial-on', true);
    tutorialEl.replaceChildren(
      h('div', { class: 'cpm-tutorial-title', text: t('tutTitle', 'はじめに（初回だけ表示）') }),
      h('div', { class: 'cpm-tutorial-body', text: t(step.key, step.ja) }),
      h(
        'div',
        { class: 'cpm-tutorial-actions' },
        h('button', { type: 'button', text: t('tutSkip', 'スキップ'), on: { click: () => endTutorial(true) } }),
        h('button', {
          type: 'button',
          class: 'cpm-primary',
          text: tutorialStep >= steps.length - 1 ? t('close', '閉じる') : t('tutNext', '次へ'),
          on: {
            click: () => {
              tutorialStep++;
              if (tutorialStep >= steps.length) endTutorial(true);
              else showTutorialStep();
            },
          },
        }),
      ),
    );
    tutorialEl.hidden = false;
  }
  function endTutorial(markSeen = true) {
    tutorialStep = -1;
    clearTutorialHighlight();
    tutorialEl.hidden = true;
    if (markSeen) storeSet(STORE_KEYS.tutorial, true);
  }
  function maybeShowTutorial() {
    if (tutorialStep >= 0) return;
    readStore(STORE_KEYS.tutorial).then((seen) => {
      if (seen || tutorialStep >= 0) return;
      tutorialStep = 0;
      showTutorialStep();
    });
  }

  function showRating() {
    ratingEl.replaceChildren(
      h('span', { text: t('ratingText', '役に立っていれば、Chrome Web Storeで評価をお願いします★') }),
      h('a', {
        class: 'cpm-linkbtn',
        href: WEBSTORE_URL,
        target: '_blank',
        rel: 'noopener noreferrer',
        text: t('ratingRate', '評価する'),
        on: { click: () => { storeSet(STORE_KEYS.ratingDone, true); ratingEl.hidden = true; } },
      }),
      h('button', {
        type: 'button',
        class: 'cpm-linkbtn',
        text: t('ratingClose', '今はしない'),
        on: { click: () => { storeSet(STORE_KEYS.ratingDone, true); ratingEl.hidden = true; } },
      }),
    );
    ratingEl.hidden = false;
  }
  async function maybeShowRating() {
    if (!ratingEl.hidden) return;
    try {
      if (await readStore(STORE_KEYS.ratingDone)) return;
      const count = Number(await readStore(STORE_KEYS.successCount)) || 0;
      if (count >= RATING_THRESHOLD) showRating();
    } catch { /* 無視 */ }
  }
  async function incSuccessCount(n) {
    try {
      const count = (Number(await readStore(STORE_KEYS.successCount)) || 0) + n;
      storeSet(STORE_KEYS.successCount, count);
      if (count >= RATING_THRESHOLD) maybeShowRating();
    } catch { /* 無視 */ }
  }

  function checkUpdateNotice() {
    readStore(STORE_KEYS.seenVersion).then((seen) => {
      if (!seen) {
        storeSet(STORE_KEYS.seenVersion, CPM_VERSION);
        return;
      }
      if (seen === CPM_VERSION) return;
      updateEl.replaceChildren(
        h('span', { text: t('updateText', `v${CPM_VERSION} に更新しました。新機能のお知らせです。`, [CPM_VERSION]) }),
        h('button', {
          type: 'button',
          text: t('updateDetails', '変更点を見る'),
          on: {
            click: () => {
              storeSet(STORE_KEYS.seenVersion, CPM_VERSION);
              try { window.open?.(extUrl('changelog.html'), '_blank'); } catch { /* ignore */ }
            },
          },
        }),
        h('button', {
          type: 'button',
          text: t('close', '閉じる'),
          on: { click: () => { updateEl.hidden = true; storeSet(STORE_KEYS.seenVersion, CPM_VERSION); } },
        }),
      );
      updateEl.hidden = false;
    });
  }

  applyTheme();
  storeGet(STORE_KEYS.theme, (v) => {
    themeMode = v === 'dark' || v === 'light' ? v : 'auto';
    applyTheme();
  });
  storeGet(STORE_KEYS.lang, (v) => {
    if (v === 'en' || v === 'ja') {
      LANG = v;
      applyLang();
    }
  });
  try {
    chrome.storage?.onChanged?.addListener?.((changes, area) => {
      if (area !== 'local') return;
      if (changes[STORE_KEYS.lang]) {
        const v = changes[STORE_KEYS.lang].newValue;
        if (v === 'en' || v === 'ja') LANG = v;
        applyLang();
      }
      if (changes[STORE_KEYS.theme]) {
        const v = changes[STORE_KEYS.theme].newValue;
        themeMode = v === 'dark' || v === 'light' ? v : 'auto';
        applyTheme();
      }
    });
  } catch { /* 無視 */ }
  try {
    if (typeof MutationObserver !== 'undefined' && document.documentElement) {
      new MutationObserver(() => {
        if (themeMode === 'auto') applyTheme();
      }).observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] });
    }
    window.matchMedia?.('(prefers-color-scheme: dark)')?.addEventListener?.('change', () => {
      if (themeMode === 'auto') applyTheme();
    });
  } catch { /* 無視 */ }
  checkUpdateNotice();
  maybeShowRating();

  restorePending(); // 再読み込み後の貼り付け待ち復元
  renderUndoButton();

  stopBtn.addEventListener('click', () => {
    state.stop = true;
    stopBtn.disabled = true;
    statusEl.textContent = t('stopWaitStatus', '現在の 1 件が終わり次第停止します…');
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
    maybeShowRating();
    maybeShowTutorial();
    if (state.conversations.length) return;
    refresh();
  }

  function closePanel() {
    if (state.busy) {
      if (!confirm(t('closeBusyConfirm', '処理中です。閉じると中断されます。よろしいですか？'))) return;
      state.stop = true; // 実行中の 1 件が終わってから止まる
    }
    panel.hidden = true;
  }

  async function refresh() {
    setBusy(true);
    setStatus(t('loading', '読み込み中…'));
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
      setStatus(t('loadSummary', `${conversations.length}件のチャット / ${projects.length}件のプロジェクト`, [conversations.length, projects.length]));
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
          text: p.canWrite ? p.name : `${p.name}${t('noPermissionSuffix', '（書き込み権限なし）')}`,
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
    unassignedCount.textContent = n ? t('unassignedCount', `未分別 ${n}件`, [n]) : t('allSorted', '全て分別済み');
    unassignedCount.classList.toggle('cpm-unassigned-count--done', !n);
  }

  // ---- 直前の振り分けを取り消す ----
  function renderUndoButton() {
    storeGet(STORE_KEYS.undo, (log) => {
      const has = Array.isArray(log) && log.length > 0;
      undoBtn.hidden = !has;
      if (has) undoBtn.textContent = t('undoBtnLabel', `直前の振り分けを取り消す（${log.length}件）`, [log.length]);
    });
  }

  async function undoLastMove() {
    if (state.busy) return;
    const log = await readStore(STORE_KEYS.undo);
    if (!Array.isArray(log) || !log.length) return setStatus(t('undoNone', '取り消せる移動がありません'), true);
    const lines = [
      t('undoConfirmLine', `${log.length}件を移動前のプロジェクトへ戻します。`, [log.length]),
      ...log.slice(0, 8).map((e) => `・${e.title || e.id}`),
      ...(log.length > 8 ? [t('undoMore', `…ほか ${log.length - 8}件`, [log.length - 8])] : []),
      '',
      t('undoNote', '元が未所属だったチャットはプロジェクトから外します。'),
    ];
    if (!(await askConfirm(t('undoConfirmTitle', '直前の振り分けを取り消しますか？'), lines, { okText: t('undoOk', '取り消す') }))) return;

    setBusy(true);
    state.stop = false;
    clearTimeout(state.reloadTimer);
    doneEl.hidden = true;
    let ok = 0;
    const failed = [];
    try {
      for (const e of log) {
        setStatus(t('undoing', `取り消し中…（${ok + failed.length + 1}/${log.length}件）`, [ok + failed.length + 1, log.length]));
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
        text: t('undoDone', `取り消し: ${ok}件を元に戻しました`, [ok]) + (failed.length ? t('failSuffix', ` / 失敗 ${failed.length}件`, [failed.length]) : ''),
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
      const countsText = LANG === 'en' ? g.map((p) => count(p.id)).join(' / ') : g.map((p) => `${count(p.id)}件`).join(' / ');
      lines.push(t('dupGroup', `・${g[0].name} が ${g.length}個: ${countsText}`, [g[0].name, g.length, countsText]));
      // 空の重複だけを候補に。チャット入りは削除しない（1個は必ず残す）
      const ordered = [...g].sort((a, b) => (count(b.id) > 0 ? 1 : 0) - (count(a.id) > 0 ? 1 : 0));
      for (const p of ordered.slice(1)) if (!count(p.id)) empties.push(p);
    }

    dupEl.replaceChildren(
      h('div', { class: 'cpm-dup-title', text: t('dupTitle', `⚠ 同名プロジェクトが ${state.dupGroups.length}組あります`, [state.dupGroups.length]) }),
      ...lines.map((t) => h('div', { class: 'cpm-dup-line', text: t })),
      empties.length
        ? h('button', {
            type: 'button',
            class: 'cpm-dup-btn',
            text: t('deleteDupBtn', `空の重複 ${empties.length}件を削除`, [empties.length]),
            on: { click: () => cleanDuplicates(empties) },
          })
        : h('div', { class: 'cpm-dup-line', text: t('dupEmptyNone', '空の重複はありません（チャット入りは削除しません）') }),
    );
    dupEl.hidden = false;
  }

  async function cleanDuplicates(cands) {
    if (state.busy || !cands.length) return;
    const lines = [t('deleteDupLine1', '次のプロジェクトを削除します:'), ...cands.map((p) => `・${p.name}`), '', t('deleteDupNote', 'チャットが 1 件でも入っていたら削除しません。')];
    if (!(await askConfirm(t('deleteDupTitle', '空の重複を削除しますか？'), lines, { okText: t('deleteOk', '削除する') }))) return;

    setBusy(true);
    let ok = 0;
    const failed = [];
    try {
      for (const p of cands) {
        setStatus(t('deleting', `削除中…（${p.name}）`, [p.name]));
        try {
          // 削除前に本当に空か確認する（消してはいけないデータを守る）
          const q = new URLSearchParams({ cursor: '0', limit: '1' });
          const chk = await api(`${EP.projectConversations(p.id)}?${q}`);
          if (chk.ok) {
            const body = await chk.json().catch(() => ({}));
            if ((body.items || []).length) {
              failed.push({ title: p.name, reason: t('inProjectAbort', 'チャットが入っているため中止') });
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
        text: t('deleteDone', `空の重複を ${ok}件削除しました`, [ok]) + (failed.length ? t('failSuffix', ` / 失敗 ${failed.length}件`, [failed.length]) : ''),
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
    unassignedBtn.textContent = state.unassignedOnly ? t('viewAll', '全チャットを見る') : t('viewUnassigned', '未分別を見る');
    projectSelect.hidden = state.unassignedOnly; // 未分別一覧は行ごとに移動先を選ぶ
    state.selected = new Set();
    doneEl.hidden = true;
    renderList();
    setStatus(state.unassignedOnly ? t('unassignedOnlyStatus', '未分別のチャットだけを表示しています（新しい順）') : '');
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
      if (custom) tags.push({ text: t('customGptTag', 'カスタムGPT（移動不可）'), cls: 'cpm-tag--warn' });
      if (c.archived) tags.push({ text: t('archivedTag', 'アーカイブ'), cls: '' });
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
        select.append(h('option', { value: '', text: t('cannotMoveCustom', '移動できません（カスタムGPT）') }));
        select.disabled = true;
      } else {
        select.append(h('option', { value: '', text: t('moveTargetPh', '移動先を選ぶ…') }));
        for (const p of state.projects) {
          select.append(
            h('option', {
              value: p.id,
              text: p.canWrite ? p.name : `${p.name}${t('noPermissionSuffix', '（書き込み権限なし）')}`,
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
          text: q ? t('emptyFilter', '一致するチャットがありません') : state.unassignedOnly ? t('emptyUnassigned', '未分別のチャットはありません') : t('emptyChats', 'チャットがありません'),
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
      progressEl.textContent = t('progressSelected', `${n}/${state.unassignedRows.length}件選択`, [n, state.unassignedRows.length]);
      return;
    }
    progressEl.textContent = t('progressSelected', `${state.selected.size}/${state.conversations.length}件選択`, [state.selected.size, state.conversations.length]);
  }

  async function moveSelected() {
    if (state.busy) return;

    // 未分別一覧: 行ごとに選んだ移動先へ、チェックした分をまとめて移動
    if (state.unassignedOnly) {
      const items = state.unassignedRows
        .filter((r) => r.box.checked && r.select.value)
        .map((r) => ({ chat: r.chat, targetId: r.select.value }));
      if (!items.length) return setStatus(t('unassignedNeedTarget', '移動先を選んでから、移動するチャットにチェックを入れてください'), true);
      return void (await runMoves(items));
    }

    const target = state.projects.find((p) => p.id === projectSelect.value);
    if (!target) return setStatus(t('chooseTargetProject', '移動先のプロジェクトを選んでください'), true);

    const items = selectedItems()
      .filter((c) => c.projectId !== target.id)
      .map((chat) => ({ chat, targetId: target.id }));
    const skipped = state.selected.size - items.length;
    if (!items.length) {
      return setStatus(skipped ? t('alreadyInTarget', `選択したチャットはすでに「${target.name}」にあります`, [target.name]) : t('chooseChats', '移動するチャットを選んでください'), true);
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
        ? t('moveToOne', `「${[...brief.keys()][0]}」へ`, [[...brief.keys()][0]])
        : LANG === 'en'
          ? `(${[...brief].map(([name, count]) => t('moveToManyItem', `「${name}」${count}件`, [name, count])).join(', ')})`
          : `（${[...brief].map(([name, count]) => t('moveToManyItem', `「${name}」${count}件`, [name, count])).join('、')}）へ`;
    if (!skipConfirm && !confirm(t('moveConfirm', `${items.length}件を${where}移動します。よろしいですか？`, [items.length, where]))) return false;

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
        progressEl.textContent = t('movingProgress', `${done}/${items.length}件 移動中…`, [done, items.length]);
        setStatus(t('movingStatus', `移動中 ${done}/${items.length}件…（${chat.title}）`, [done, items.length, chat.title]));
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
        progressEl.textContent = t('doneProgress', `${done}/${items.length}件 完了`, [done, items.length]);
        await sleep(rand(DELAY_MIN, DELAY_MAX));
      }
    } finally {
      setBusy(false);
      renderList();
      const after = unassignedChats().length;
      const rest = state.applyRun && !reclassBox.checked ? after : 0;
      if (done - failed.length > 0) incSuccessCount(done - failed.length);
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
    if (!state.conversations.length) return setStatus(t('needLoadFirst', '一覧の読み込みが終わってから押してください'), true);

    const includeAssigned = reclassBox.checked;
    const pool = state.conversations.filter((c) => !isCustomGpt(c) && (includeAssigned || !c.projectId));
    if (!pool.length) {
      return setStatus(includeAssigned ? t('noTargetChats', '対象のチャットがありません') : t('noUnassignedChats', 'プロジェクト未所属のチャットがありません'), true);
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
    const progress = state.batchTotal > chats.length ? t('batchProgress', `全体進捗 ${state.batchBase}/${state.batchTotal}件（今回 ${chats.length}件）`, [state.batchBase, state.batchTotal, chats.length]) : t('targetCount', `対象 ${chats.length}件`, [chats.length]);
    const info = `${progress}${rest ? t('restSuffix', ` / 残り ${rest}件`, [rest]) : ''}${includeAssigned ? t('inclAssignedSuffix', ' / 所属済みも対象') : ''}`;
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
      setStatus(t('manualCopyStatus', '下の欄の文を手動でコピーしてChatGPTに送り、返ってきたJSONをこの欄に貼り付けてください'), true);
    }
    state.copied = copied;
    state.promptText = prompt;
    savePending();
  }

  function buildPrompt(chats, projects, includeAssigned) {
    const titles = chats.map((c, i) => {
      const current = c.projectId ? projects.find((p) => p.id === c.projectId) : null;
      const now = current ? t('currentProjectSuffix', `（現在: ${current.name}）`, [current.name]) : '';
      return `${i + 1}. ${String(c.title).replace(/\s+/g, ' ').slice(0, 120)}${now}`;
    });
    return [
      t('promptIntro', 'あなたはChatGPTのチャット履歴をプロジェクトに整理する作業を手伝います。'),
      '',
      t('promptExisting', '# 既存プロジェクト（この名前はそのまま使う）'),
      ...(projects.length ? projects.map((p) => `- ${p.name}`) : [t('promptNone', '- （なし）')]),
      '',
      t('promptTitles', '# チャットのタイトル一覧'),
      ...titles,
      '',
      t('promptInstructions', '# 指示'),
      t('promptInst1', '- 各チャットを内容から推測し、既存プロジェクトのどれかに割り当てる。'),
      t('promptInst2', '- 既存に合うものは既存名をそのまま使う。合わないものだけ新しいプロジェクト名を提案する。'),
      t('promptInst3', '- プロジェクトは全体で最大10個程度にまとめる。'),
      t('promptInst4', '- 判断できないチャットは project を "未分類" にする。'),
      t('promptInst5', '- すべての番号を 1 回ずつ出力する（番号は上の一覧の番号）。'),
      ...(includeAssigned
        ? [t('promptInstReclass', '- タイトルに「（現在: …）」があるチャットは既にそのプロジェクトに入っているが、現在の所属が正しいとは限らない。タイトルから判断して付け直せ。')]
        : []),
      '',
      t('promptOutput', '# 出力形式'),
      t('promptOutputNote', '次のJSONだけを返す（説明文は書かない。コードブロックは可）:'),
      LANG === 'en' ? '{"assignments":[{"chat":1,"project":"Project name"}]}' : '{"assignments":[{"chat":1,"project":"プロジェクト名"}]}',
    ].join('\n');
  }

  function importResult() {
    if (state.busy) return;
    const text = pasteText.value.trim();
    if (!text) return setStatus(t('pasteEmpty', '貼り付け欄が空です'), true);
    if (text.includes('# 出力形式') || text.includes('# チャットのタイトル一覧') || text.includes('# Output format') || text.includes('# Chat titles')) {
      return setStatus(t('promptPasteError', 'これは分別用プロンプトです。ChatGPTの返答（JSON）を貼り付けてください'), true);
    }
    const chats = state.promptChats;
    if (!chats.length) return setStatus(t('importFirst', '先に「ChatGPTに分別させる」を押してください'), true);

    let parsed;
    try {
      parsed = parseJsonLoose(text);
    } catch (e) {
      return setStatus(t('jsonFail', `JSONを読み取れませんでした: ${e.message}`, [e.message]), true);
    }
    const list = Array.isArray(parsed?.assignments) ? parsed.assignments : [];
    if (!list.length) return setStatus(t('assignmentsEmpty', 'assignments が空です'), true);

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
      byNo.set(no, project || t('unclassifiedWord', '未分類'));
    }
    if (!byNo.size) return setStatus(t('noUsableRows', '使える行がありませんでした（番号がすべて範囲外）'), true);

    const groups = new Map();
    const unmatched = [];
    chats.forEach((chat, i) => {
      const project = byNo.get(i + 1);
      if (!project) return;
      const entry = { chat, ruleProject: project === t('unclassifiedWord', '未分類') ? null : project, box: null, select: null };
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
      `${t('importSummaryMain', `${byNo.size}件を反映（未分類 ${unclear}件`, [byNo.size, unclear])}${outOfRange ? t('skipOutOfRange', ` / 範囲外 ${outOfRange}`, [outOfRange]) : ''}${duplicates ? t('skipDup', ` / 重複 ${duplicates}`, [duplicates]) : ''}${missing ? t('skipMissing', ` / 回答なし ${missing}`, [missing]) : ''}${t('summaryClose', '）')}`,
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
      const group = pool[i].ruleProject || t('unclassifiedWord', '未分類');
      let j = i + 1;
      while (j < pool.length && (pool[j].ruleProject || t('unclassifiedWord', '未分類')) === group) j++;
      frag.append(proposalGroup(group, pool.slice(i, j)));
      i = j;
    }
    if (!pool.length) {
      frag.append(h('div', { class: 'cpm-empty', text: changedOnlyBox.checked ? t('emptyChangedOnly', '変更がある行はありません') : t('emptyNoUnassigned', '未所属のチャットがありません') }));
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
      h('span', { class: 'cpm-gname', text: name === t('unclassifiedWord', '未分類') ? t('unclassifiedWord', '未分類') : `→ ${name}` }),
      h('span', { class: 'cpm-gcount', text: t('groupCount', `（${entries.length}件）`, [entries.length]) }),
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
    select.append(h('option', { value: '', text: t('chooseTargetPh2', '（移動先を選ぶ）') }));
    for (const p of state.projects) select.append(h('option', { value: p.id, text: p.name }));
    if (entry.ruleProject && !existing) {
      select.append(h('option', { value: `new:${entry.ruleProject}`, text: t('newProjectOpt', `（新規作成）${entry.ruleProject}`, [entry.ruleProject]) }));
    }
    select.value = prevValue;
    entry.box = box;
    entry.select = select;

    const sameTag = h('span', { class: 'cpm-tag', text: t('unchangedTag', '変更なし'), ...(unchanged ? {} : { hidden: 'hidden' }) });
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
    if (!picked.length) return setStatus(t('pickProposalStatus', '適用する提案にチェックを入れてください'), true);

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
      t('applyMoveCount', `移動するチャット: ${picked.length}件`, [picked.length]),
      ...(toCreate.length ? [t('applyNewProjects', '新規作成するプロジェクト:'), ...toCreate.map((n) => `・${n}`)] : []),
      t('applyPerTarget', '移動先ごとの件数:'),
      ...[...brief].map(([name, n]) => `・${name} … ${n}件`),
    ];
    if (!(await askConfirm(t('applyConfirmTitle', 'この内容で実行しますか？'), lines))) return;

    setBusy(true);
    const created = new Map();
    try {
      for (const name of toCreate) {
        if (findProjectByName(name)) continue; // 作成直後に増えた同名もここで防ぐ
        setStatus(t('creatingProject', `プロジェクトを作成中…（${name}）`, [name]));
        const res = await api(EP.createProject, {
          method: 'POST',
          body: { emoji: null, instructions: '', memory_scope: 'unset', name, theme: null },
        });
        const json = res.ok ? await res.json().catch(() => ({})) : {};
        const gizmo = json?.resource?.gizmo;
        if (!gizmo?.id) {
          setStatus(t('createFail', `プロジェクト「${name}」の作成に失敗しました (HTTP ${res.status})`, [name, res.status]), true);
          return;
        }
        const id = normalizeGizmoId(gizmo.id);
        const displayName = gizmo.display?.name || name;
        created.set(name, id);
        state.projects.push({ id, name: displayName, canWrite: true });
        renderProjects();
        setStatus(t('createdProject', `プロジェクトを作成しました: ${displayName}`, [displayName]));
      }

      // 同名再作成を防ぐため、作成後は一覧を取り直す
      if (toCreate.length) {
        setStatus(t('refetchProjects', 'プロジェクト一覧を再取得中…'));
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
      if (!items.length) return setStatus(t('noTargetProject', '移動先のプロジェクトがありません'), true);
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
    const big = failed.length ? t('resultWithFails', `完了: 成功 ${ok}件 / 失敗 ${failed.length}件 / 処理 ${done}/${total}件`, [ok, failed.length, done, total]) : t('resultSuccess', `完了: 成功 ${ok}件`, [ok]);
    const autoReload = !failed.length && !state.stop && !change.rest;
    const shift =
      Number.isFinite(change.before) && Number.isFinite(change.after)
        ? h('div', {
            class: 'cpm-shift',
            text: change.before === change.after ? t('shiftNone', `未分別 ${change.before}件（変化なし）`, [change.before]) : t('shiftChange', `未分別 ${change.before}件 → ${change.after}件`, [change.before, change.after]),
          })
        : null;
    doneEl.replaceChildren(
      ...[
        h('div', { class: `cpm-result${failed.length ? ' cpm-result--warn' : ''}`, text: `${big}${state.stop ? t('stoppedSuffix', '（途中で停止）') : ''}` }),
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
              h('span', { text: t('continueRest', `残り${change.rest}件。続けて分別しますか？`, [change.rest]) }),
              h('button', { type: 'button', text: t('continueBtn', '続けて分別する'), on: { click: () => openChatGptMode({ continuing: true }) } }),
            )
          : null,
        h(
          'div',
          { class: 'cpm-reload' },
          h('span', {
            text: autoReload
              ? t('reloadAutoNote', '2秒後に自動で再読み込みします。')
              : failed.length
                ? t('reloadFailNote', '失敗したチャットは上の一覧を確認してください。')
                : change.rest
                  ? t('reloadContinueNote', '続けて分別すると残りを処理できます。')
                  : t('reloadStoppedNote', '途中で停止しました。'),
          }),
          h('button', { type: 'button', text: t('reloadBtn', '再読み込み'), on: { click: () => location.reload() } }),
        ),
      ].filter(Boolean),
    );
    doneEl.hidden = false;
    setStatus('');
  }
})();
