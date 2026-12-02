/* ==========================================================================
   LumiNote Pro — ColorNote Pro × iOS Notes Flagship Application Engine
   ========================================================================== */
'use strict';

(function () {
  const STORAGE_KEY = 'luminote_pro_state_v1';
  const CLOUD_CFG_KEY = 'luminote_pro_cloud_v1';

  const NOTE_COLORS = [
    { id: 'yellow', name: '經典黃', bar: '#F4C419' },
    { id: 'red', name: '珊瑚紅', bar: '#EE5253' },
    { id: 'orange', name: '暖陽橘', bar: '#FA8C2F' },
    { id: 'green', name: '薄荷綠', bar: '#2CC26B' },
    { id: 'blue', name: '天空藍', bar: '#2E93F3' },
    { id: 'lavender', name: '薰衣草', bar: '#8B6BE8' },
    { id: 'pink', name: '玫瑰粉', bar: '#EC5493' },
    { id: 'gray', name: '霧灰', bar: '#7D8597' },
    { id: 'white', name: '純淨白', bar: '#C4BCB0' },
  ];

  const FOLDER_EMOJIS = ['📁', '📝', '💼', '🛒', '💡', '✈️', '📚', '🏠', '🎯', '💰', '🍳', '🎨', '🏋️', '🎵'];

  const SMART_FILTERS = [
    { id: 'all', label: '所有筆記', icon: '🗒️' },
    { id: 'pinned', label: '已釘選', icon: '📌' },
    { id: 'checklist', label: '清單待辦', icon: '☑️' },
    { id: 'reminders', label: '日曆提醒', icon: '📅' },
    { id: 'locked', label: '已加密鎖定', icon: '🔒' },
    { id: 'archived', label: '封存筆記', icon: '📦' },
    { id: 'trash', label: '最近刪除', icon: '🗑️' },
  ];

  // =========================================================================
  // Crypto Helpers (Real Web Crypto PBKDF2 + AES-256-GCM)
  // =========================================================================
  async function deriveAesKey(password, saltBytes) {
    const enc = new TextEncoder();
    const keyMaterial = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt: saltBytes, iterations: 120000, hash: 'SHA-256' },
      keyMaterial,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  }

  function bytesToBase64(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }

  function base64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  async function encryptString(plainText, password) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await deriveAesKey(password, salt);
    const cipherBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(plainText));
    return JSON.stringify({
      alg: 'AES-256-GCM',
      salt: bytesToBase64(salt),
      iv: bytesToBase64(iv),
      data: bytesToBase64(new Uint8Array(cipherBuf)),
    });
  }

  async function decryptString(payloadStr, password) {
    const payload = JSON.parse(payloadStr);
    const salt = base64ToBytes(payload.salt);
    const iv = base64ToBytes(payload.iv);
    const data = base64ToBytes(payload.data);
    const key = await deriveAesKey(password, salt);
    const plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, data);
    return new TextDecoder().decode(plainBuf);
  }

  // =========================================================================
  // Application State
  // =========================================================================
  let state = {
    theme: 'light',
    folders: [],
    notes: [],
    localVersions: {}, // noteId -> array of version snapshots
    activeNav: 'all', // smart filter id OR folder id OR 'tag:xxx'
    activeColorFilter: 'all',
    searchQuery: '',
    sortBy: 'updatedDesc',
    viewMode: 'list', // 'list' | 'grid' | 'calendar'
    activeNoteId: null,
    calendarCursor: { year: new Date().getFullYear(), month: new Date().getMonth() },
    selectedCalDate: toDateKey(new Date()),
    autoSortDone: true,
    focusMode: false,
  };

  let cloudConfig = {
    serverUrl: (window.location.origin.startsWith('http') && !window.location.hostname.endsWith('.luminote.local')) ? window.location.origin : '',
    token: null,
    user: null,
    lastSyncedAt: 0,
    gistToken: '',
    gistId: '',
  };

  // Runtime session cache for temporarily unlocked note contents (never persisted unencrypted!)
  const unlockedSession = new Map(); // noteId -> { password, contentHtml, plainText, checklist, attachments }
  const notifiedReminders = new Set();
  let saveTimer = null;
  let syncTimer = null;
  let selectedNewFolderEmoji = '📁';

  // =========================================================================
  // Utility Helpers
  // =========================================================================
  function uid(prefix = 'id') {
    return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  }

  function escapeHtml(str = '') {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function stripHtml(html = '') {
    const tmp = document.createElement('div');
    tmp.innerHTML = html;
    return (tmp.textContent || tmp.innerText || '').trim();
  }

  function extractTags(text = '') {
    const matches = text.match(/#([\u4e00-\u9fa5A-Za-z0-9_-]{1,24})/g) || [];
    return [...new Set(matches.map((m) => m.slice(1)))];
  }

  function toDateKey(date) {
    const d = new Date(date);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function formatShortDate(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    const now = new Date();
    const sameDay = toDateKey(d) === toDateKey(now);
    if (sameDay) {
      return d.toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false });
    }
    if (d.getFullYear() === now.getFullYear()) {
      return `${d.getMonth() + 1}/${d.getDate()}`;
    }
    return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
  }

  function formatFullDateTime(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    return d.toLocaleString('zh-TW', {
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  }

  function showToast(msg, icon = '✨') {
    const container = document.getElementById('toastContainer');
    const el = document.createElement('div');
    el.className = 'toast';
    el.innerHTML = `<span>${icon}</span><span>${escapeHtml(msg)}</span>`;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transform = 'translateY(8px)';
      el.style.transition = 'all 0.2s ease';
      setTimeout(() => el.remove(), 220);
    }, 2800);
  }

  function persistState(silent = false) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        theme: state.theme,
        folders: state.folders,
        notes: state.notes,
        localVersions: state.localVersions,
        viewMode: state.viewMode,
        sortBy: state.sortBy,
        autoSortDone: state.autoSortDone,
      }));
      if (!silent) {
        window.dispatchEvent(new CustomEvent('luminote:changed'));
      }
    } catch (err) {
      console.warn('LocalStorage quota warning:', err);
    }
  }

  function persistCloudConfig() {
    try {
      localStorage.setItem(CLOUD_CFG_KEY, JSON.stringify(cloudConfig));
    } catch {}
  }

  function recordLocalVersion(note) {
    if (!note || note.locked) return;
    const list = state.localVersions[note.id] || [];
    const last = list[0];
    const sig = `${note.title}|${note.contentHtml}|${JSON.stringify(note.checklist)}`;
    if (last && last.sig === sig) return;
    list.unshift({
      id: uid('lver'),
      version: note.version,
      title: note.title || '未命名筆記',
      createdAt: Date.now(),
      sig,
      snapshot: JSON.parse(JSON.stringify(note)),
    });
    state.localVersions[note.id] = list.slice(0, 30);
  }

  // =========================================================================
  // Seed Rich Starter Data (ColorNote Pro × iOS Notes Showcase)
  // =========================================================================
  async function createStarterData() {
    const now = Date.now();
    const hour = 3600 * 1000;
    const day = 24 * hour;

    const folders = [
      { id: 'folder-personal', name: '個人筆記', icon: '📝', color: '#E5A900', sortOrder: 0, updatedAt: now },
      { id: 'folder-work', name: '工作專案', icon: '💼', color: '#3B82F6', sortOrder: 1, updatedAt: now },
      { id: 'folder-shopping', name: '生活清單', icon: '🛒', color: '#10B981', sortOrder: 2, updatedAt: now },
      { id: 'folder-ideas', name: '靈感收藏', icon: '💡', color: '#F97316', sortOrder: 3, updatedAt: now },
    ];

    const secretContent = {
      contentHtml: `<h2>🔐 我的高機密加密備忘</h2><p>這是一則真正使用 <b>Web Crypto PBKDF2 + AES-256-GCM</b> 加密的私密筆記！</p><ul><li>家中 Wi-Fi 訪客密碼：<code>Lumi-2026-Guest</code></li><li>行李箱海關鎖：<code>804</code></li><li>保險箱備用金鑰位置：書房第二層左側</li></ul><p>#隱私 #加密示範</p>`,
      plainText: '我的高機密加密備忘 這是一則真正使用 AES-256-GCM 加密的私密筆記 #隱私 #加密示範',
      checklist: [],
      attachments: [],
    };
    const encryptedPayload = await encryptString(JSON.stringify(secretContent), '1234');

    const notes = [
      {
        id: 'note-welcome',
        folderId: 'folder-personal',
        type: 'text',
        title: '歡迎使用 LumiNote Pro — ColorNote × iOS 旗艦筆記',
        contentHtml: `<h2>一次擁有兩大經典筆記 App 的極致體驗</h2><p>我們將 <b>ColorNote 付費版</b> 的直覺彩色便條牆、超順手待辦清單與日曆提醒，與 <b>iOS 筆記</b> 的精緻三欄排版、可編輯表格、紙張紋理、#標籤與 Apple Pencil 手繪塗鴉完美融合。</p><blockquote>小秘訣：點擊上方工具列的 <b>「便條 / 日曆」</b> 立即切換 ColorNote 經典視圖，或點左下角 <b>「雲端同步」</b> 開啟跨裝置儲存！</blockquote><h3>核心功能一覽表（可直接點擊表格編輯）</h3><table><thead><tr><th>功能模組</th><th>設計靈感</th><th>亮點特色</th></tr></thead><tbody><tr><td>9 色便利貼 &amp; 便條牆</td><td>ColorNote 付費版</td><td>高對比日夜雙色盤、一鍵顏色篩選</td></tr><tr><td>拖曳清單待辦</td><td>ColorNote 付費版</td><td>進度條、拖曳排序、已完成自動沉底</td></tr><tr><td>豐富排版 &amp; 表格塗鴉</td><td>iOS Notes</td><td>橫線/方格/點陣紙張、手繪畫板、#標籤</td></tr><tr><td>跨裝置雲端同步</td><td>雲端旗艦架構</td><td>雙向增量同步、衝突副本保護、版本時光機</td></tr></tbody></table><p><mark>試試看在文字中輸入 #標籤，左側欄就會自動建立智慧標籤分類！</mark></p><p>#使用指南 #雲端同步 #效率工具</p>`,
        plainText: '歡迎使用 LumiNote Pro 一次擁有 ColorNote 付費版與 iOS 筆記極致體驗 #使用指南 #雲端同步 #效率工具',
        checklist: [],
        color: 'yellow',
        paperStyle: 'plain',
        pinned: true,
        archived: false,
        trashed: false,
        trashedAt: null,
        locked: false,
        encryptedPayload: null,
        reminderAt: null,
        reminderRepeat: 'none',
        tags: ['使用指南', '雲端同步', '效率工具'],
        attachments: [],
        version: 2,
        baseVersion: 2,
        dirty: true,
        createdAt: now - 2 * hour,
        updatedAt: now - 5 * 60 * 1000,
      },
      {
        id: 'note-grocery',
        folderId: 'folder-shopping',
        type: 'checklist',
        title: '週末超市與居家採買清單',
        contentHtml: '<p>記得自備環保袋與保冷袋！ #生活 #採買</p>',
        plainText: '記得自備環保袋與保冷袋！ #生活 #採買',
        checklist: [
          { id: 'chk-1', text: '小農鮮乳 2 瓶（無調整）', done: false },
          { id: 'chk-2', text: '藍莓與奇異果各一盒', done: false },
          { id: 'chk-3', text: '手沖淺焙咖啡豆 250g', done: false },
          { id: 'chk-4', text: '橄欖油與海鹽', done: false },
          { id: 'chk-5', text: '放牧雞蛋 10 入', done: true },
          { id: 'chk-6', text: '全麥吐司一條', done: true },
          { id: 'chk-7', text: '抽取式衛生紙補充包', done: true },
        ],
        color: 'green',
        paperStyle: 'plain',
        pinned: true,
        archived: false,
        trashed: false,
        trashedAt: null,
        locked: false,
        encryptedPayload: null,
        reminderAt: now + 5 * hour,
        reminderRepeat: 'weekly',
        tags: ['生活', '採買'],
        attachments: [],
        version: 1,
        baseVersion: 1,
        dirty: true,
        createdAt: now - 1 * day,
        updatedAt: now - 40 * 60 * 1000,
      },
      {
        id: 'note-tokyo',
        folderId: 'folder-ideas',
        type: 'text',
        title: '東京五日慢旅與咖啡地圖規劃',
        contentHtml: `<h2>Day 1 — 代官山與中目黑散步</h2><ul><li>14:00 飯店 Check-in（澀谷 Stream Hotel）</li><li>15:30 <b>蔦屋書店 T-SITE</b> 逛設計選物</li><li>18:30 目黑川旁炭火燒鳥晚餐</li></ul><h2>Day 2 — 清澄白河咖啡巡禮</h2><ul><li>Blue Bottle 一號店手沖早午餐</li><li>東京都現代美術館當期特展</li><li>傍晚前往銀座步行者天國</li></ul><p>#旅遊 #日本 #美食</p>`,
        plainText: '東京五日慢旅與咖啡地圖規劃 代官山 中目黑 清澄白河 #旅遊 #日本 #美食',
        checklist: [],
        color: 'blue',
        paperStyle: 'lined',
        pinned: false,
        archived: false,
        trashed: false,
        trashedAt: null,
        locked: false,
        encryptedPayload: null,
        reminderAt: now + 2 * day,
        reminderRepeat: 'none',
        tags: ['旅遊', '日本', '美食'],
        attachments: [],
        version: 1,
        baseVersion: 1,
        dirty: true,
        createdAt: now - 3 * day,
        updatedAt: now - 6 * hour,
      },
      {
        id: 'note-work',
        folderId: 'folder-work',
        type: 'text',
        title: 'Q4 產品設計評審會議紀錄',
        contentHtml: `<h3>核心決議</h3><ol><li>優化行動端單手操作體驗，確保編輯器滑動流暢零延遲。</li><li>雲端同步引擎導入 <b>衝突副本保留機制</b>，雙裝置離線編輯絕不遺失任何字句。</li><li>下週五前完成深色模式色彩對比度全面檢核（WCAG AA 以上）。</li></ol><pre><code>POST /api/sync -> Delta Merge + Auto Snapshot (max 50 versions)</code></pre><p>#工作 #產品設計 #會議</p>`,
        plainText: 'Q4 產品設計評審會議紀錄 行動端單手操作 雲端同步引擎 衝突副本 #工作 #產品設計 #會議',
        checklist: [],
        color: 'orange',
        paperStyle: 'grid',
        pinned: false,
        archived: false,
        trashed: false,
        trashedAt: null,
        locked: false,
        encryptedPayload: null,
        reminderAt: now + 1 * day,
        reminderRepeat: 'none',
        tags: ['工作', '產品設計', '會議'],
        attachments: [],
        version: 1,
        baseVersion: 1,
        dirty: true,
        createdAt: now - 5 * day,
        updatedAt: now - 2 * day,
      },
      {
        id: 'note-locked-demo',
        folderId: 'folder-personal',
        type: 'text',
        title: '私人加密保險箱（示範密碼：1234）',
        contentHtml: '',
        plainText: '',
        checklist: [],
        color: 'lavender',
        paperStyle: 'dotted',
        pinned: false,
        archived: false,
        trashed: false,
        trashedAt: null,
        locked: true,
        encryptedPayload,
        reminderAt: null,
        reminderRepeat: 'none',
        tags: ['隱私'],
        attachments: [],
        version: 1,
        baseVersion: 1,
        dirty: true,
        createdAt: now - 10 * day,
        updatedAt: now - 4 * day,
      },
    ];

    state.folders = folders;
    state.notes = notes;
    state.activeNoteId = notes[0].id;
    recordLocalVersion(notes[0]);
    persistState();
  }

  // =========================================================================
  // Filtering & Sorting Logic
  // =========================================================================
  function getFilteredNotes() {
    let list = state.notes.filter((n) => !n.deleted);

    // Filter by navigation item
    if (state.activeNav === 'trash') {
      list = list.filter((n) => n.trashed);
    } else if (state.activeNav === 'archived') {
      list = list.filter((n) => !n.trashed && n.archived);
    } else {
      list = list.filter((n) => !n.trashed && !n.archived);
      if (state.activeNav === 'pinned') list = list.filter((n) => n.pinned);
      else if (state.activeNav === 'checklist') list = list.filter((n) => n.type === 'checklist');
      else if (state.activeNav === 'reminders') list = list.filter((n) => Boolean(n.reminderAt));
      else if (state.activeNav === 'locked') list = list.filter((n) => n.locked);
      else if (state.activeNav.startsWith('tag:')) {
        const tag = state.activeNav.slice(4);
        list = list.filter((n) => (n.tags || []).includes(tag));
      } else if (state.activeNav !== 'all') {
        list = list.filter((n) => n.folderId === state.activeNav);
      }
    }

    // ColorNote Color Filter
    if (state.activeColorFilter !== 'all') {
      list = list.filter((n) => n.color === state.activeColorFilter);
    }

    // Search Filter
    const q = state.searchQuery.trim().toLowerCase();
    if (q) {
      list = list.filter((n) => {
        const title = (n.title || '').toLowerCase();
        const tags = (n.tags || []).map((t) => `#${t.toLowerCase()}`).join(' ');
        if (title.includes(q) || tags.includes(q)) return true;
        if (n.locked) return false;
        const body = (n.plainText || '').toLowerCase();
        const checks = (n.checklist || []).map((c) => c.text.toLowerCase()).join(' ');
        return body.includes(q) || checks.includes(q);
      });
    }

    // Sorting (Pinned always float to top except in colorGroup/reminderAsc)
    const colorOrder = Object.fromEntries(NOTE_COLORS.map((c, idx) => [c.id, idx]));
    list.sort((a, b) => {
      if (state.sortBy !== 'colorGroup' && state.sortBy !== 'reminderAsc') {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      }
      if (state.sortBy === 'createdDesc') return (b.createdAt || 0) - (a.createdAt || 0);
      if (state.sortBy === 'titleAsc') return (a.title || '').localeCompare(b.title || '', 'zh-Hant');
      if (state.sortBy === 'colorGroup') {
        const diff = (colorOrder[a.color] ?? 99) - (colorOrder[b.color] ?? 99);
        if (diff !== 0) return diff;
        return (b.updatedAt || 0) - (a.updatedAt || 0);
      }
      if (state.sortBy === 'reminderAsc') {
        const ra = a.reminderAt || Number.MAX_SAFE_INTEGER;
        const rb = b.reminderAt || Number.MAX_SAFE_INTEGER;
        return ra - rb;
      }
      return (b.updatedAt || 0) - (a.updatedAt || 0);
    });

    return list;
  }

  function getActiveNote() {
    return state.notes.find((n) => n.id === state.activeNoteId && !n.deleted) || null;
  }

  // =========================================================================
  // Render Functions
  // =========================================================================
  function renderAll() {
    applyTheme();
    applyLayoutMode();
    renderSidebar();
    renderColorFilterBar();
    renderNotesPane();
    renderEditor();
    renderCloudStatus();
  }

  function applyTheme() {
    document.documentElement.setAttribute('data-theme', state.theme);
    const icon = document.getElementById('themeIcon');
    if (state.theme === 'dark') {
      icon.innerHTML = '<circle cx="12" cy="12" r="5"/><path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42"/>';
    } else {
      icon.innerHTML = '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>';
    }
  }

  function applyLayoutMode() {
    const shell = document.getElementById('appShell');
    shell.classList.toggle('focus-mode', state.focusMode);
    shell.classList.toggle('view-grid-wide', state.viewMode === 'grid');
    shell.classList.toggle('view-calendar-wide', state.viewMode === 'calendar');
    shell.classList.toggle('has-active-split', Boolean(getActiveNote()));

    document.querySelectorAll('.seg-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.view === state.viewMode);
    });
  }

  function renderSidebar() {
    const activeNotes = state.notes.filter((n) => !n.deleted && !n.trashed && !n.archived);
    const counts = {
      all: activeNotes.length,
      pinned: activeNotes.filter((n) => n.pinned).length,
      checklist: activeNotes.filter((n) => n.type === 'checklist').length,
      reminders: activeNotes.filter((n) => Boolean(n.reminderAt)).length,
      locked: activeNotes.filter((n) => n.locked).length,
      archived: state.notes.filter((n) => !n.deleted && !n.trashed && n.archived).length,
      trash: state.notes.filter((n) => !n.deleted && n.trashed).length,
    };

    const smartEl = document.getElementById('smartNavList');
    smartEl.innerHTML = SMART_FILTERS.map((f) => `
      <button class="nav-item ${state.activeNav === f.id ? 'active' : ''}" data-nav="${f.id}">
        <span class="nav-item-left">
          <span>${f.icon}</span>
          <span class="nav-item-label">${f.label}</span>
        </span>
        <span class="nav-count">${counts[f.id] || 0}</span>
      </button>
    `).join('');

    const folderEl = document.getElementById('folderNavList');
    const folders = state.folders.filter((f) => !f.deleted);
    folderEl.innerHTML = folders.map((f) => {
      const cnt = activeNotes.filter((n) => n.folderId === f.id).length;
      const canDelete = f.id !== 'folder-personal';
      return `
        <div class="nav-item ${state.activeNav === f.id ? 'active' : ''}" data-nav="${f.id}" role="button" tabindex="0">
          <span class="nav-item-left">
            <span>${escapeHtml(f.icon)}</span>
            <span class="nav-item-label">${escapeHtml(f.name)}</span>
          </span>
          <span style="display:flex;align-items:center;gap:4px">
            ${canDelete ? `<button class="folder-delete-btn" data-del-folder="${f.id}" title="刪除資料夾">✕</button>` : ''}
            <span class="nav-count">${cnt}</span>
          </span>
        </div>
      `;
    }).join('');

    // Aggregate #Tags across active notes
    const tagMap = new Map();
    activeNotes.forEach((n) => {
      (n.tags || []).forEach((t) => tagMap.set(t, (tagMap.get(t) || 0) + 1));
    });

    const tagsEl = document.getElementById('tagsNavList');
    if (tagMap.size === 0) {
      tagsEl.innerHTML = '<span style="font-size:12px;color:var(--text-muted);padding:2px 4px">輸入 #標籤 即自動歸類</span>';
    } else {
      tagsEl.innerHTML = [...tagMap.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([tag, cnt]) => `
          <button class="tag-pill ${state.activeNav === 'tag:' + tag ? 'active' : ''}" data-nav="tag:${escapeHtml(tag)}">
            #${escapeHtml(tag)} <span style="opacity:0.65">${cnt}</span>
          </button>
        `).join('');
    }
  }

  function renderColorFilterBar() {
    const strip = document.getElementById('colorFilterStrip');
    strip.innerHTML = `
      <button class="color-filter-dot color-filter-all ${state.activeColorFilter === 'all' ? 'active' : ''}" data-cfilter="all">全部</button>
      ${NOTE_COLORS.map((c) => `
        <button
          class="color-filter-dot ${state.activeColorFilter === c.id ? 'active' : ''}"
          data-cfilter="${c.id}"
          title="篩選：${c.name}"
          style="background:${c.bar}"
        ></button>
      `).join('')}
    `;
  }

  function getNavHeadingTitle() {
    const smart = SMART_FILTERS.find((f) => f.id === state.activeNav);
    if (smart) return `${smart.icon} ${smart.label}`;
    if (state.activeNav.startsWith('tag:')) return `#${state.activeNav.slice(4)}`;
    const folder = state.folders.find((f) => f.id === state.activeNav);
    return folder ? `${folder.icon} ${folder.name}` : '所有筆記';
  }

  function renderNotesPane() {
    document.getElementById('listHeading').innerHTML = `<span>${escapeHtml(getNavHeadingTitle())}</span>`;
    const trashBanner = document.getElementById('trashBanner');
    trashBanner.style.display = state.activeNav === 'trash' ? 'flex' : 'none';

    const container = document.getElementById('notesScroll');
    if (state.viewMode === 'calendar') {
      renderCalendarView(container);
      return;
    }

    const notes = getFilteredNotes();
    if (notes.length === 0) {
      container.innerHTML = `
        <div class="empty-state" style="padding:54px 16px">
          <div style="font-size:32px;opacity:0.7">📝</div>
          <div style="font-size:14px;font-weight:600;color:var(--text-secondary)">目前沒有符合條件的筆記</div>
          <div style="font-size:12.5px">點擊左上角按鈕新增筆記，或清除搜尋與顏色篩選</div>
        </div>
      `;
      return;
    }

    if (state.viewMode === 'grid') {
      container.innerHTML = `<div class="sticky-grid">${notes.map(renderStickyCardHtml).join('')}</div>`;
      return;
    }

    // Authentic iOS Notes Time-Grouped List
    const groups = groupNotesByTime(notes);
    container.innerHTML = groups.map((g) => `
      <div class="group-label">${g.label}</div>
      ${g.items.map(renderListItemHtml).join('')}
    `).join('');
  }

  function groupNotesByTime(notes) {
    if (state.sortBy === 'colorGroup') {
      const byColor = new Map();
      notes.forEach((n) => {
        const meta = NOTE_COLORS.find((c) => c.id === n.color) || NOTE_COLORS[0];
        if (!byColor.has(meta.id)) byColor.set(meta.id, { label: `● ${meta.name}`, items: [] });
        byColor.get(meta.id).items.push(n);
      });
      return [...byColor.values()];
    }

    const now = Date.now();
    const todayKey = toDateKey(now);
    const dayMs = 86400000;
    const buckets = [
      { key: 'pinned', label: '📌 已釘選', items: [] },
      { key: 'today', label: '今天', items: [] },
      { key: 'week', label: '過去 7 天', items: [] },
      { key: 'month', label: '過去 30 天', items: [] },
      { key: 'older', label: '更早之前', items: [] },
    ];

    for (const n of notes) {
      if (n.pinned && state.sortBy !== 'reminderAsc') {
        buckets[0].items.push(n);
      } else if (toDateKey(n.updatedAt) === todayKey) {
        buckets[1].items.push(n);
      } else if (now - n.updatedAt < 7 * dayMs) {
        buckets[2].items.push(n);
      } else if (now - n.updatedAt < 30 * dayMs) {
        buckets[3].items.push(n);
      } else {
        buckets[4].items.push(n);
      }
    }

    return buckets.filter((b) => b.items.length > 0);
  }

  function getPreviewText(note) {
    if (note.locked) return '🔒 已加密內容（點擊輸入主密碼解鎖）';
    if (note.type === 'checklist') {
      const items = note.checklist || [];
      if (items.length === 0) return '尚無待辦項目';
      const done = items.filter((i) => i.done).length;
      const firstOpen = items.find((i) => !i.done) || items[0];
      return `☑ ${done}/${items.length} · ${firstOpen.text}`;
    }
    return note.plainText || '空白筆記';
  }

  function renderListItemHtml(note) {
    const active = note.id === state.activeNoteId;
    const folder = state.folders.find((f) => f.id === note.folderId);
    const isOverdue = note.reminderAt && note.reminderAt < Date.now();
    return `
      <button class="note-list-item cn-${note.color} ${active ? 'active' : ''}" data-note-id="${note.id}">
        <div class="note-item-top">
          <span class="note-item-title">${escapeHtml(note.title || '未命名筆記')}</span>
          <span class="note-item-badges">
            ${note.pinned ? '<span title="已釘選">📌</span>' : ''}
            ${note.locked ? '<span title="已加密">🔒</span>' : ''}
            ${note.type === 'checklist' ? '<span title="清單待辦">☑️</span>' : ''}
          </span>
        </div>
        <div class="note-item-meta">
          <span class="note-item-date">${formatShortDate(note.updatedAt)}</span>
          <span class="note-item-preview">${escapeHtml(getPreviewText(note))}</span>
        </div>
        <div class="note-item-footer">
          ${folder ? `<span class="mini-chip">${escapeHtml(folder.icon)} ${escapeHtml(folder.name)}</span>` : ''}
          ${note.reminderAt ? `<span class="mini-chip ${isOverdue ? 'reminder-overdue' : 'reminder-upcoming'}">🔔 ${formatShortDate(note.reminderAt)}</span>` : ''}
          ${(note.tags || []).slice(0, 2).map((t) => `<span class="mini-chip">#${escapeHtml(t)}</span>`).join('')}
        </div>
      </button>
    `;
  }

  function renderStickyCardHtml(note) {
    const active = note.id === state.activeNoteId;
    let bodyHtml = '';
    if (note.locked) {
      bodyHtml = `<div class="sticky-card-snippet" style="display:flex;align-items:center;justify-content:center;font-weight:600">🔒 AES-256 已加密</div>`;
    } else if (note.type === 'checklist') {
      const items = (note.checklist || []).slice(0, 4);
      bodyHtml = `
        <div class="sticky-check-preview">
          ${items.length === 0 ? '<span style="opacity:0.6">尚無待辦項目</span>' : items.map((c) => `
            <div class="sticky-check-row ${c.done ? 'done' : ''}">
              <span>${c.done ? '●' : '○'}</span>
              <span style="overflow:hidden;text-overflow:ellipsis">${escapeHtml(c.text)}</span>
            </div>
          `).join('')}
        </div>
      `;
    } else {
      bodyHtml = `<div class="sticky-card-snippet">${escapeHtml(note.plainText || '空白筆記')}</div>`;
    }

    return `
      <button class="sticky-card cn-${note.color} ${active ? 'active' : ''}" data-note-id="${note.id}">
        <div class="sticky-card-bar"></div>
        <div class="sticky-card-body">
          <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:4px">
            <div class="sticky-card-title">${escapeHtml(note.title || '未命名筆記')}</div>
            <span style="font-size:11px;flex-shrink:0">${note.pinned ? '📌' : ''}${note.locked ? '🔒' : ''}</span>
          </div>
          ${bodyHtml}
          <div class="sticky-card-foot">
            <span>${formatShortDate(note.updatedAt)}</span>
            <span>${note.reminderAt ? '🔔 ' + formatShortDate(note.reminderAt) : (note.type === 'checklist' ? '☑️ 清單' : '📝 筆記')}</span>
          </div>
        </div>
      </button>
    `;
  }

  function renderCalendarView(container) {
    const { year, month } = state.calendarCursor;
    const firstDay = new Date(year, month, 1);
    const startOffset = firstDay.getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const prevMonthDays = new Date(year, month, 0).getDate();
    const todayKey = toDateKey(new Date());

    // Map active notes by reminder date or created date
    const activeNotes = state.notes.filter((n) => !n.deleted && !n.trashed);
    const notesByDate = new Map();
    activeNotes.forEach((n) => {
      const key = toDateKey(n.reminderAt || n.updatedAt);
      if (!notesByDate.has(key)) notesByDate.set(key, []);
      notesByDate.get(key).push(n);
    });

    const colorBarMap = Object.fromEntries(NOTE_COLORS.map((c) => [c.id, c.bar]));
    const cells = [];
    for (let i = startOffset - 1; i >= 0; i--) {
      const d = new Date(year, month - 1, prevMonthDays - i);
      cells.push({ date: d, other: true });
    }
    for (let d = 1; d <= daysInMonth; d++) {
      cells.push({ date: new Date(year, month, d), other: false });
    }
    while (cells.length % 7 !== 0) {
      const nextIdx = cells.length - (startOffset + daysInMonth) + 1;
      cells.push({ date: new Date(year, month + 1, nextIdx), other: true });
    }

    const selectedNotes = notesByDate.get(state.selectedCalDate) || [];

    container.innerHTML = `
      <div class="calendar-wrap">
        <div class="calendar-nav">
          <button id="calPrevBtn" class="icon-btn" title="上個月">‹</button>
          <span class="calendar-month-label">${year} 年 ${month + 1} 月</span>
          <div style="display:flex;align-items:center;gap:4px">
            <button id="calTodayBtn" class="btn btn-secondary btn-sm">今天</button>
            <button id="calNextBtn" class="icon-btn" title="下個月">›</button>
          </div>
        </div>
        <div class="calendar-weekdays">
          <span>日</span><span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span>
        </div>
        <div class="calendar-grid">
          ${cells.map((cell) => {
            const key = toDateKey(cell.date);
            const dayNotes = notesByDate.get(key) || [];
            return `
              <button class="cal-day ${cell.other ? 'other-month' : ''} ${key === todayKey ? 'today' : ''} ${key === state.selectedCalDate ? 'selected' : ''}" data-cal-date="${key}">
                <span class="cal-day-num">${cell.date.getDate()}</span>
                <span class="cal-dots">
                  ${dayNotes.slice(0, 4).map((n) => `<span class="cal-dot" style="background:${colorBarMap[n.color] || '#E5A900'}"></span>`).join('')}
                </span>
              </button>
            `;
          }).join('')}
        </div>

        <div class="cal-selected-header">
          <strong style="font-size:13.5px">📅 ${state.selectedCalDate} 的筆記與提醒 (${selectedNotes.length})</strong>
          <button id="calCreateNoteBtn" class="btn btn-primary btn-sm">+ 在此日新增</button>
        </div>

        <div>
          ${selectedNotes.length === 0
            ? '<div style="text-align:center;padding:20px;font-size:12.5px;color:var(--text-muted)">這一天尚未排程筆記或提醒</div>'
            : selectedNotes.map(renderListItemHtml).join('')}
        </div>
      </div>
    `;
  }

  // =========================================================================
  // Render Editor Pane
  // =========================================================================
  function renderEditor() {
    const note = getActiveNote();
    const emptyEl = document.getElementById('editorEmptyState');
    const activeWrap = document.getElementById('editorActiveWrap');
    const strip = document.getElementById('editorColorStrip');

    if (!note) {
      emptyEl.style.display = 'flex';
      activeWrap.style.display = 'none';
      strip.style.background = 'var(--cn-yellow-bar)';
      return;
    }

    emptyEl.style.display = 'none';
    activeWrap.style.display = 'flex';

    // Apply ColorNote note color class to editor pane
    const editorPane = document.getElementById('editorPane');
    NOTE_COLORS.forEach((c) => editorPane.classList.remove(`cn-${c.id}`));
    editorPane.classList.add(`cn-${note.color}`);
    strip.style.background = 'var(--note-bar)';

    const colorObj = NOTE_COLORS.find((c) => c.id === note.color) || NOTE_COLORS[0];
    document.getElementById('currentColorDot').style.background = colorObj.bar;

    // Folder select
    const folderSelect = document.getElementById('editorFolderSelect');
    folderSelect.innerHTML = state.folders
      .filter((f) => !f.deleted)
      .map((f) => `<option value="${f.id}" ${f.id === note.folderId ? 'selected' : ''}>${escapeHtml(f.icon)} ${escapeHtml(f.name)}</option>`)
      .join('');

    // Type switch button
    document.getElementById('switchTypeLabel').textContent = note.type === 'checklist' ? '📝 轉為文字筆記' : '☑️ 轉為清單待辦';

    // Action button states
    document.getElementById('pinNoteBtn').classList.toggle('active', Boolean(note.pinned));
    document.getElementById('reminderNoteBtn').classList.toggle('active', Boolean(note.reminderAt));
    document.getElementById('lockNoteBtn').classList.toggle('active', Boolean(note.locked));
    document.getElementById('focusModeBtn').classList.toggle('active', state.focusMode);
    document.getElementById('restoreNoteBtn').style.display = note.trashed ? 'flex' : 'none';
    document.getElementById('trashNoteBtn').textContent = note.trashed ? '🔥 永久刪除' : '🗑️ 移至垃圾桶';
    document.getElementById('archiveNoteBtn').textContent = note.archived ? '📤 取消封存' : '📦 封存筆記';

    // Color palette inside popover
    document.getElementById('colorPaletteGrid').innerHTML = NOTE_COLORS.map((c) => `
      <button class="palette-swatch ${note.color === c.id ? 'active' : ''}" data-set-color="${c.id}">
        <span class="swatch-dot" style="background:${c.bar}"></span>
        <span>${c.name}</span>
      </button>
    `).join('');

    document.querySelectorAll('#paperStyleRow [data-paper]').forEach((btn) => {
      btn.classList.toggle('btn-primary', btn.dataset.paper === (note.paperStyle || 'plain'));
      btn.classList.toggle('btn-secondary', btn.dataset.paper !== (note.paperStyle || 'plain'));
    });

    // Check Lock state
    const isLockedHidden = note.locked && !unlockedSession.has(note.id);
    const shield = document.getElementById('lockedShield');
    const surface = document.getElementById('editorSurface');
    const ribbon = document.getElementById('formatRibbon');

    if (isLockedHidden) {
      shield.style.display = 'flex';
      surface.style.display = 'none';
      ribbon.style.display = 'none';
      document.getElementById('unlockPasswordInput').value = '';
      document.getElementById('editorWordCount').textContent = '🔒 內容已加密保護';
      document.getElementById('editorVersionBadge').textContent = `v${note.version || 1}`;
      return;
    }

    shield.style.display = 'none';
    surface.style.display = 'block';
    ribbon.style.display = note.type === 'text' ? 'flex' : 'none';

    // Paper texture & subtle ColorNote tint
    surface.className = `editor-surface paper-${note.paperStyle || 'plain'}`;
    surface.style.setProperty('--editor-tint', note.color === 'white' ? 'var(--bg-editor)' : 'var(--note-bg)');

    // Meta line
    const metaParts = [`最後編輯：${formatFullDateTime(note.updatedAt)}`];
    if (note.reminderAt) {
      const repMap = { none: '', daily: '（每日）', weekly: '（每週）', monthly: '（每月）' };
      metaParts.push(`🔔 提醒：${formatFullDateTime(note.reminderAt)}${repMap[note.reminderRepeat] || ''}`);
    }
    if (note.locked) metaParts.push('🔓 本次已暫時解鎖');
    document.getElementById('editorMetaLine').innerHTML = metaParts.map((p) => `<span>${escapeHtml(p)}</span>`).join('<span>·</span>');

    // Title
    const titleInput = document.getElementById('noteTitleInput');
    if (document.activeElement !== titleInput) {
      titleInput.value = note.title || '';
    }

    const activeData = note.locked ? unlockedSession.get(note.id) : note;
    const richEl = document.getElementById('noteRichtext');
    const checkPanel = document.getElementById('checklistPanel');

    if (note.type === 'checklist') {
      richEl.style.display = 'none';
      checkPanel.style.display = 'flex';
      renderChecklistUI(activeData);
    } else {
      richEl.style.display = 'block';
      checkPanel.style.display = 'none';
      if (document.activeElement !== richEl) {
        richEl.innerHTML = activeData.contentHtml || '';
      }
    }

    renderAttachmentsUI(activeData.attachments || []);
    renderEditorTags(note.tags || []);
    updateWordCount(note, activeData);
  }

  function renderChecklistUI(data) {
    const items = data.checklist || [];
    const total = items.length;
    const doneCount = items.filter((i) => i.done).length;
    const pct = total === 0 ? 0 : Math.round((doneCount / total) * 100);

    document.getElementById('checkProgressFill').style.width = `${pct}%`;
    document.getElementById('checkProgressLabel').textContent = `${doneCount} / ${total} 已完成 (${pct}%)`;
    document.getElementById('autoSortDoneToggle').checked = state.autoSortDone;

    const sorted = state.autoSortDone
      ? [...items.filter((i) => !i.done), ...items.filter((i) => i.done)]
      : items;

    const listEl = document.getElementById('checklistItems');
    listEl.innerHTML = sorted.map((item) => `
      <div class="check-row ${item.done ? 'done' : ''}" draggable="true" data-check-id="${item.id}">
        <span class="drag-handle" title="拖曳調整順序">⋮⋮</span>
        <button class="check-circle" data-toggle-check="${item.id}" aria-label="切換完成狀態">
          ${item.done ? '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>' : ''}
        </button>
        <input class="check-text-input" type="text" value="${escapeHtml(item.text)}" data-edit-check="${item.id}" />
        <button class="check-del-btn" data-del-check="${item.id}" title="刪除此項目">✕</button>
      </div>
    `).join('');

    const subnote = document.getElementById('checklistSubnote');
    if (document.activeElement !== subnote) {
      subnote.value = stripHtml(data.contentHtml || '');
    }
  }

  function renderAttachmentsUI(attachments) {
    const sec = document.getElementById('attachmentsSection');
    const grid = document.getElementById('attachmentsGrid');
    if (!attachments || attachments.length === 0) {
      sec.style.display = 'none';
      return;
    }
    sec.style.display = 'block';
    grid.innerHTML = attachments.map((att, idx) => {
      const isPdf = att.mime === 'application/pdf' || String(att.dataUrl || '').startsWith('data:application/pdf');
      if (isPdf) {
        return `
          <div class="attachment-card" style="display:flex;flex-direction:column;align-items:center;justify-content:center;padding:12px;gap:6px;text-align:center">
            <span style="font-size:28px">📄</span>
            <span style="font-size:12px;font-weight:700;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(att.name || '文件.pdf')}</span>
            <a href="${att.dataUrl}" download="${escapeHtml(att.name || 'document.pdf')}" class="btn btn-secondary btn-sm" style="text-decoration:none">下載 PDF</a>
            <button class="attachment-remove" data-remove-att="${idx}" title="移除附件">✕</button>
          </div>
        `;
      }
      return `
        <div class="attachment-card">
          <img src="${att.dataUrl}" alt="${escapeHtml(att.name || '附件')}" data-lightbox-src="${att.dataUrl}" />
          <button class="attachment-remove" data-remove-att="${idx}" title="移除附件">✕</button>
        </div>
      `;
    }).join('');
  }

  function renderEditorTags(tags) {
    const row = document.getElementById('editorTagsRow');
    if (!tags || tags.length === 0) {
      row.style.display = 'none';
      return;
    }
    row.style.display = 'flex';
    row.innerHTML = `<span style="font-size:12px;color:var(--text-muted)">標籤：</span>` +
      tags.map((t) => `<button class="tag-pill" data-nav="tag:${escapeHtml(t)}">#${escapeHtml(t)}</button>`).join('');
  }

  function updateWordCount(note, activeData) {
    const text = note.type === 'checklist'
      ? (activeData.checklist || []).map((i) => i.text).join('') + (activeData.plainText || '')
      : (activeData.plainText || '');
    const chars = text.replace(/\s+/g, '').length;
    document.getElementById('editorWordCount').textContent = `${chars} 字元`;
    document.getElementById('editorVersionBadge').textContent = `v${note.version || 1}`;
  }

  function renderCloudStatus() {
    const dot = document.getElementById('cloudStatusDot');
    const title = document.getElementById('cloudStatusTitle');
    const sub = document.getElementById('cloudStatusSub');

    if (cloudConfig.token && cloudConfig.user) {
      dot.className = 'cloud-dot';
      title.textContent = `☁️ ${cloudConfig.user.name || cloudConfig.user.email}`;
      sub.textContent = cloudConfig.lastSyncedAt
        ? `已同步 · ${formatShortDate(cloudConfig.lastSyncedAt)}`
        : '雲端已連線 · 準備同步';
    } else if (cloudConfig.gistToken && cloudConfig.gistId) {
      dot.className = 'cloud-dot';
      title.textContent = '☁️ GitHub Gist 雲端';
      sub.textContent = cloudConfig.lastSyncedAt
        ? `已同步 · ${formatShortDate(cloudConfig.lastSyncedAt)}`
        : '已設定私人 Gist';
    } else {
      dot.className = 'cloud-dot offline';
      title.textContent = '本機保險庫（未連雲端）';
      sub.textContent = '點擊登入雲端同步或匯出備份';
    }

    // Update Cloud Modal views
    const signedIn = Boolean(cloudConfig.token && cloudConfig.user);
    document.getElementById('serverSignedOutView').style.display = signedIn ? 'none' : 'flex';
    document.getElementById('serverSignedInView').style.display = signedIn ? 'flex' : 'none';
    if (signedIn) {
      document.getElementById('signedInUserName').textContent = `☁️ ${cloudConfig.user.name}`;
      document.getElementById('signedInUserEmail').textContent = `${cloudConfig.user.email} · ${cloudConfig.serverUrl}`;
      document.getElementById('signedInLastSync').textContent = cloudConfig.lastSyncedAt
        ? `上次雲端同步：${formatFullDateTime(cloudConfig.lastSyncedAt)}`
        : '尚未執行同步';
    }
    document.getElementById('cloudServerUrlInput').value = cloudConfig.serverUrl || '';
    document.getElementById('gistTokenInput').value = cloudConfig.gistToken || '';
    document.getElementById('gistIdInput').value = cloudConfig.gistId || '';
  }

  // =========================================================================
  // Mutations & Auto-Save / Auto-Sync
  // =========================================================================
  async function markNoteDirty(note, { createVersion = false, reRenderList = true } = {}) {
    note.updatedAt = Date.now();
    note.dirty = true;

    // If note is locked and currently unlocked in session, re-encrypt into encryptedPayload transparently!
    if (note.locked && unlockedSession.has(note.id)) {
      const sess = unlockedSession.get(note.id);
      note.tags = extractTags(`${note.title} ${sess.plainText}`);
      note.encryptedPayload = await encryptString(JSON.stringify({
        contentHtml: sess.contentHtml,
        plainText: sess.plainText,
        checklist: sess.checklist,
        attachments: sess.attachments,
      }), sess.password);
    } else if (!note.locked) {
      const checkText = (note.checklist || []).map((i) => i.text).join(' ');
      note.tags = extractTags(`${note.title} ${note.plainText} ${checkText}`);
    }

    document.getElementById('editorSaveState').textContent = '儲存中…';
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      if (createVersion) {
        note.version = (note.version || 1) + 1;
        recordLocalVersion(note);
      }
      persistState();
      document.getElementById('editorSaveState').textContent = cloudConfig.token ? '✓ 已本機儲存 · 準備雲端同步' : '✓ 已即時儲存';
      if (reRenderList) {
        renderSidebar();
        renderNotesPane();
      }
      scheduleCloudSync();
    }, 320);
  }

  function scheduleCloudSync() {
    if (!cloudConfig.token) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => syncWithCloudServer(true), 2200);
  }

  function createNote(type = 'text', extra = {}) {
    const folderId = (!SMART_FILTERS.some((s) => s.id === state.activeNav) && !state.activeNav.startsWith('tag:'))
      ? state.activeNav
      : 'folder-personal';

    const now = Date.now();
    const defaultColor = state.activeColorFilter !== 'all' ? state.activeColorFilter : (type === 'checklist' ? 'green' : 'yellow');
    const note = {
      id: uid('note'),
      folderId,
      type,
      title: '',
      contentHtml: '',
      plainText: '',
      checklist: type === 'checklist' ? [{ id: uid('chk'), text: '', done: false }] : [],
      color: defaultColor,
      paperStyle: 'plain',
      pinned: state.activeNav === 'pinned',
      archived: false,
      trashed: false,
      trashedAt: null,
      locked: false,
      encryptedPayload: null,
      reminderAt: extra.reminderAt || null,
      reminderRepeat: 'none',
      tags: state.activeNav.startsWith('tag:') ? [state.activeNav.slice(4)] : [],
      attachments: [],
      version: 1,
      baseVersion: 0,
      dirty: true,
      createdAt: now,
      updatedAt: now,
    };

    state.notes.unshift(note);
    state.activeNoteId = note.id;
    if (state.activeNav === 'trash' || state.activeNav === 'archived') {
      state.activeNav = 'all';
    }
    persistState();
    renderAll();
    openMobileEditorIfNeeded();
    setTimeout(() => document.getElementById('noteTitleInput').focus(), 40);
    scheduleCloudSync();
  }

  function openMobileEditorIfNeeded() {
    if (window.innerWidth <= 768) {
      document.getElementById('appShell').classList.add('mobile-editor-open');
    }
  }

  // =========================================================================
  // Cloud Sync Engine (LumiNote Server + GitHub Gist + Backup/Restore)
  // =========================================================================
  async function cloudAuth(endpoint) {
    const serverUrl = (document.getElementById('cloudServerUrlInput').value || window.location.origin).replace(/\/$/, '');
    const email = document.getElementById('cloudEmailInput').value.trim();
    const password = document.getElementById('cloudPasswordInput').value;
    const name = document.getElementById('cloudNameInput').value.trim();

    if (!serverUrl || !email || !password) {
      showToast('請填寫伺服器網址、電子郵件與密碼', '⚠️');
      return;
    }

    try {
      const res = await fetch(`${serverUrl}/api/auth/${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password, name }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '驗證失敗');

      cloudConfig.serverUrl = serverUrl;
      cloudConfig.token = data.token;
      cloudConfig.user = data.user;
      cloudConfig.lastSyncedAt = 0;
      persistCloudConfig();
      renderCloudStatus();
      showToast(endpoint === 'register' ? '雲端帳號建立成功！開始同步…' : '登入成功！開始雲端同步…', '☁️');
      await syncWithCloudServer(false);
    } catch (err) {
      showToast(err.message || '無法連線至雲端伺服器', '❌');
    }
  }

  async function syncWithCloudServer(silent = false) {
    if (!cloudConfig.token || !cloudConfig.serverUrl) return;
    const dot = document.getElementById('cloudStatusDot');
    dot.className = 'cloud-dot syncing';
    document.getElementById('cloudStatusSub').textContent = '正在雙向同步雲端資料…';

    try {
      const dirtyNotes = state.notes.filter((n) => n.dirty || cloudConfig.lastSyncedAt === 0);
      const res = await fetch(`${cloudConfig.serverUrl}/api/sync`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cloudConfig.token}`,
        },
        body: JSON.stringify({
          lastSyncedAt: cloudConfig.lastSyncedAt || 0,
          folders: state.folders,
          notes: dirtyNotes,
        }),
      });

      if (res.status === 401) {
        cloudConfig.token = null;
        persistCloudConfig();
        renderCloudStatus();
        if (!silent) showToast('雲端登入已過期，請重新登入', '⚠️');
        return;
      }

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '同步失敗');

      // Merge server folders
      const folderMap = new Map(state.folders.map((f) => [f.id, f]));
      (data.folders || []).forEach((sf) => {
        const local = folderMap.get(sf.id);
        if (!local || sf.updatedAt >= (local.updatedAt || 0)) {
          folderMap.set(sf.id, sf);
        }
      });
      state.folders = [...folderMap.values()].sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0));

      // Merge server notes
      const noteMap = new Map(state.notes.map((n) => [n.id, n]));
      (data.notes || []).forEach((sn) => {
        noteMap.set(sn.id, { ...sn, baseVersion: sn.version, dirty: false });
      });
      // Mark pushed notes clean
      state.notes = [...noteMap.values()].map((n) => ({ ...n, dirty: false, baseVersion: n.version }));

      cloudConfig.lastSyncedAt = data.syncedAt || Date.now();
      persistState();
      persistCloudConfig();
      renderAll();

      const conflictMsg = data.conflicts && data.conflicts.length > 0
        ? `（已自動保留 ${data.conflicts.length} 份衝突副本）`
        : '';
      document.getElementById('editorSaveState').textContent = '✓ 已與雲端同步';
      if (!silent) showToast(`雲端同步完成！${conflictMsg}`, '☁️');
    } catch (err) {
      dot.className = 'cloud-dot offline';
      if (!silent) showToast(`同步失敗：${err.message}`, '❌');
    }
  }

  // GitHub Gist Personal Cloud Sync
  async function syncGist(direction) {
    const token = document.getElementById('gistTokenInput').value.trim();
    let gistId = document.getElementById('gistIdInput').value.trim();
    if (!token) {
      showToast('請輸入 GitHub Personal Access Token (需勾選 gist 權限)', '⚠️');
      return;
    }

    cloudConfig.gistToken = token;
    cloudConfig.gistId = gistId;
    persistCloudConfig();

    const headers = {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    };

    try {
      if (direction === 'push') {
        const payload = JSON.stringify({
          schema: 'luminote-backup-v1',
          exportedAt: Date.now(),
          folders: state.folders,
          notes: state.notes,
        }, null, 2);

        const url = gistId ? `https://api.github.com/gists/${gistId}` : 'https://api.github.com/gists';
        const method = gistId ? 'PATCH' : 'POST';
        const res = await fetch(url, {
          method,
          headers,
          body: JSON.stringify({
            description: 'LumiNote Pro Cloud Vault Backup',
            public: false,
            files: { 'luminote-cloud-vault.json': { content: payload } },
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.message || 'Gist 上傳失敗');

        cloudConfig.gistId = data.id;
        cloudConfig.lastSyncedAt = Date.now();
        persistCloudConfig();
        renderCloudStatus();
        showToast(`已成功上傳至私人 GitHub Gist (${data.id.slice(0, 8)}…)`, '☁️');
      } else {
        if (!gistId) {
          showToast('請輸入要還原的 Gist ID', '⚠️');
          return;
        }
        const res = await fetch(`https://api.github.com/gists/${gistId}`, { headers });
        const data = await res.json();
        if (!res.ok) throw new Error(data.message || 'Gist 讀取失敗');

        const file = data.files && data.files['luminote-cloud-vault.json'];
        if (!file || !file.content) throw new Error('此 Gist 中找不到 luminote-cloud-vault.json');

        const parsed = JSON.parse(file.content);
        mergeImportedBackup(parsed);
        cloudConfig.lastSyncedAt = Date.now();
        persistCloudConfig();
        renderAll();
        showToast(`已從 GitHub Gist 還原 ${parsed.notes.length} 則筆記！`, '☁️');
      }
    } catch (err) {
      showToast(err.message || 'GitHub Gist 同步失敗', '❌');
    }
  }

  function mergeImportedBackup(parsed) {
    if (!parsed || !Array.isArray(parsed.notes)) throw new Error('無效的備份檔格式');
    if (Array.isArray(parsed.folders)) {
      const fMap = new Map(state.folders.map((f) => [f.id, f]));
      parsed.folders.forEach((f) => fMap.set(f.id, f));
      state.folders = [...fMap.values()];
    }
    const nMap = new Map(state.notes.map((n) => [n.id, n]));
    parsed.notes.forEach((n) => nMap.set(n.id, { ...n, dirty: true }));
    state.notes = [...nMap.values()];
    if (!state.activeNoteId && state.notes.length > 0) state.activeNoteId = state.notes[0].id;
    persistState();
  }

  function downloadBlob(filename, content, mime = 'application/json') {
    if (window.AndroidNative && typeof window.AndroidNative.saveFile === 'function') {
      const bytes = new TextEncoder().encode(content);
      window.AndroidNative.saveFile(filename, bytesToBase64(bytes), mime);
      return;
    }
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // =========================================================================
  // Sketch Canvas (Apple Pencil / Touch / Mouse)
  // =========================================================================
  const sketch = {
    canvas: null,
    ctx: null,
    drawing: false,
    tool: 'pen',
    color: '#1C1C1E',
    size: 4,
    history: [],
    lastX: 0,
    lastY: 0,
  };

  function initSketchPad() {
    sketch.canvas = document.getElementById('sketchCanvas');
    sketch.ctx = sketch.canvas.getContext('2d');
    const colors = ['#1C1C1E', '#E53935', '#FB8C00', '#E5A900', '#2E7D32', '#1E88E5', '#7E57C2'];
    document.getElementById('sketchColors').innerHTML = colors.map((hex, i) => `
      <button class="color-filter-dot ${i === 0 ? 'active' : ''}" data-sketch-color="${hex}" style="background:${hex}"></button>
    `).join('');

    resetSketchCanvas();

    function getPos(e) {
      const rect = sketch.canvas.getBoundingClientRect();
      const scaleX = sketch.canvas.width / rect.width;
      const scaleY = sketch.canvas.height / rect.height;
      return { x: (e.clientX - rect.left) * scaleX, y: (e.clientY - rect.top) * scaleY };
    }

    sketch.canvas.addEventListener('pointerdown', (e) => {
      sketch.drawing = true;
      sketch.canvas.setPointerCapture(e.pointerId);
      const { x, y } = getPos(e);
      sketch.lastX = x;
      sketch.lastY = y;
      sketch.history.push(sketch.canvas.toDataURL());
      if (sketch.history.length > 25) sketch.history.shift();
    });

    sketch.canvas.addEventListener('pointermove', (e) => {
      if (!sketch.drawing) return;
      const { x, y } = getPos(e);
      const ctx = sketch.ctx;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(sketch.lastX, sketch.lastY);
      ctx.lineTo(x, y);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      if (sketch.tool === 'eraser') {
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = sketch.size * 4;
      } else if (sketch.tool === 'highlighter') {
        ctx.globalAlpha = 0.28;
        ctx.strokeStyle = sketch.color;
        ctx.lineWidth = sketch.size * 4.5;
      } else {
        ctx.strokeStyle = sketch.color;
        ctx.lineWidth = sketch.size;
      }
      ctx.stroke();
      ctx.restore();
      sketch.lastX = x;
      sketch.lastY = y;
    });

    sketch.canvas.addEventListener('pointerup', () => { sketch.drawing = false; });
    sketch.canvas.addEventListener('pointercancel', () => { sketch.drawing = false; });
  }

  function resetSketchCanvas() {
    const ctx = sketch.ctx;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, sketch.canvas.width, sketch.canvas.height);
    sketch.history = [];
  }

  // =========================================================================
  // Version History Modal
  // =========================================================================
  async function openVersionHistory() {
    const note = getActiveNote();
    if (!note) return;
    if (note.locked) {
      showToast('加密筆記需先解除鎖定才能檢視版本歷史', '🔒');
      return;
    }

    const body = document.getElementById('historyModalBody');
    body.innerHTML = '<div style="padding:20px;text-align:center;color:var(--text-muted)">載入版本紀錄中…</div>';
    openModal('historyModal');

    let versions = [...(state.localVersions[note.id] || [])];
    if (cloudConfig.token && cloudConfig.serverUrl) {
      try {
        const res = await fetch(`${cloudConfig.serverUrl}/api/notes/${encodeURIComponent(note.id)}/versions`, {
          headers: { Authorization: `Bearer ${cloudConfig.token}` },
        });
        if (res.ok) {
          const data = await res.json();
          const cloudVers = (data.versions || []).map((v) => ({ ...v, source: 'cloud' }));
          versions = [...cloudVers, ...versions];
        }
      } catch {}
    }

    if (versions.length === 0) {
      body.innerHTML = '<div style="padding:24px;text-align:center;color:var(--text-muted)">編輯並儲存筆記後，系統會自動建立雲端與本機版本快照。</div>';
      return;
    }

    body.innerHTML = versions.map((v, idx) => `
      <div class="version-item">
        <div style="min-width:0">
          <div style="font-weight:700;font-size:13.5px">${escapeHtml(v.title || '未命名筆記')} <span class="mini-chip">v${v.version || 1}</span> ${v.source === 'cloud' ? '<span class="mini-chip">☁️ 雲端</span>' : '<span class="mini-chip">本機</span>'}</div>
          <div style="font-size:12px;color:var(--text-muted)">${formatFullDateTime(v.createdAt)}</div>
        </div>
        <button class="btn btn-secondary btn-sm" data-restore-idx="${idx}">還原此版本</button>
      </div>
    `).join('');

    body.querySelectorAll('[data-restore-idx]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const v = versions[Number(btn.dataset.restoreIdx)];
        if (!v || !v.snapshot) return;
        recordLocalVersion(note);
        note.title = v.snapshot.title || '';
        note.contentHtml = v.snapshot.contentHtml || '';
        note.plainText = v.snapshot.plainText || '';
        note.checklist = v.snapshot.checklist || [];
        note.color = v.snapshot.color || note.color;
        note.version = (note.version || 1) + 1;
        await markNoteDirty(note, { createVersion: false });
        renderAll();
        closeModal('historyModal');
        showToast(`已成功還原至版本 v${v.version}`, '🕒');
      });
    });
  }

  // =========================================================================
  // Modal & Popover Helpers
  // =========================================================================
  function openModal(id) {
    document.getElementById(id).classList.add('open');
  }

  function closeModal(id) {
    document.getElementById(id).classList.remove('open');
  }

  function closeAllPopovers() {
    document.querySelectorAll('.popover-menu.open').forEach((el) => el.classList.remove('open'));
  }

  function closeMobileSidebar() {
    document.getElementById('sidebarPane').classList.remove('mobile-open');
    document.getElementById('sidebarScrim').classList.remove('visible');
  }

  // =========================================================================
  // Event Wiring
  // =========================================================================
  function bindEvents() {
    // Theme toggle
    document.getElementById('themeToggleBtn').addEventListener('click', () => {
      state.theme = state.theme === 'light' ? 'dark' : 'light';
      applyTheme();
      persistState();
    });

    // Quick create buttons
    document.getElementById('newTextNoteBtn').addEventListener('click', () => createNote('text'));
    document.getElementById('newChecklistBtn').addEventListener('click', () => createNote('checklist'));
    document.getElementById('emptyNewTextBtn').addEventListener('click', () => createNote('text'));
    document.getElementById('emptyNewCheckBtn').addEventListener('click', () => createNote('checklist'));

    // Sidebar navigation delegation
    document.getElementById('sidebarPane').addEventListener('click', (e) => {
      const delFolderBtn = e.target.closest('[data-del-folder]');
      if (delFolderBtn) {
        e.stopPropagation();
        const fId = delFolderBtn.dataset.delFolder;
        const folder = state.folders.find((f) => f.id === fId);
        if (folder) {
          folder.deleted = true;
          folder.updatedAt = Date.now();
          state.notes.forEach((n) => {
            if (n.folderId === fId) { n.folderId = 'folder-personal'; n.dirty = true; }
          });
          if (state.activeNav === fId) state.activeNav = 'all';
          persistState();
          renderAll();
          showToast(`已刪除資料夾「${folder.name}」，內部筆記已移至個人筆記`, '📁');
        }
        return;
      }

      const navBtn = e.target.closest('[data-nav]');
      if (navBtn) {
        state.activeNav = navBtn.dataset.nav;
        if (state.activeNav === 'reminders') state.viewMode = 'calendar';
        closeMobileSidebar();
        renderAll();
      }
    });

    // Mobile sidebar toggle
    document.getElementById('mobileMenuBtn').addEventListener('click', () => {
      document.getElementById('sidebarPane').classList.add('mobile-open');
      document.getElementById('sidebarScrim').classList.add('visible');
    });
    document.getElementById('sidebarScrim').addEventListener('click', closeMobileSidebar);
    document.getElementById('mobileBackBtn').addEventListener('click', () => {
      document.getElementById('appShell').classList.remove('mobile-editor-open');
    });

    // View mode segmented control
    document.querySelectorAll('.seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.viewMode = btn.dataset.view;
        persistState();
        applyLayoutMode();
        renderNotesPane();
      });
    });

    // Search
    const searchInput = document.getElementById('searchInput');
    const searchClear = document.getElementById('searchClearBtn');
    searchInput.addEventListener('input', () => {
      state.searchQuery = searchInput.value;
      searchClear.classList.toggle('visible', state.searchQuery.length > 0);
      renderNotesPane();
    });
    searchClear.addEventListener('click', () => {
      searchInput.value = '';
      state.searchQuery = '';
      searchClear.classList.remove('visible');
      renderNotesPane();
    });

    // Color filter strip
    document.getElementById('colorFilterStrip').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-cfilter]');
      if (!btn) return;
      state.activeColorFilter = btn.dataset.cfilter;
      renderColorFilterBar();
      renderNotesPane();
    });

    // Sort select
    document.getElementById('sortSelect').addEventListener('change', (e) => {
      state.sortBy = e.target.value;
      persistState();
      renderNotesPane();
    });

    // Empty trash
    document.getElementById('emptyTrashBtn').addEventListener('click', () => {
      state.notes.forEach((n) => {
        if (n.trashed) { n.deleted = true; n.dirty = true; n.updatedAt = Date.now(); }
      });
      if (getActiveNote()?.trashed) state.activeNoteId = null;
      persistState();
      renderAll();
      showToast('已永久清空垃圾桶', '🗑️');
    });

    // Notes list / grid / calendar delegation
    document.getElementById('notesScroll').addEventListener('click', (e) => {
      if (e.target.closest('#calPrevBtn')) {
        state.calendarCursor.month--;
        if (state.calendarCursor.month < 0) { state.calendarCursor.month = 11; state.calendarCursor.year--; }
        renderNotesPane();
        return;
      }
      if (e.target.closest('#calNextBtn')) {
        state.calendarCursor.month++;
        if (state.calendarCursor.month > 11) { state.calendarCursor.month = 0; state.calendarCursor.year++; }
        renderNotesPane();
        return;
      }
      if (e.target.closest('#calTodayBtn')) {
        const now = new Date();
        state.calendarCursor = { year: now.getFullYear(), month: now.getMonth() };
        state.selectedCalDate = toDateKey(now);
        renderNotesPane();
        return;
      }
      if (e.target.closest('#calCreateNoteBtn')) {
        const [y, m, d] = state.selectedCalDate.split('-').map(Number);
        const targetTs = new Date(y, m - 1, d, 9, 0, 0).getTime();
        createNote('text', { reminderAt: targetTs });
        showToast(`已在 ${state.selectedCalDate} 建立排程筆記`, '📅');
        return;
      }
      const calDay = e.target.closest('[data-cal-date]');
      if (calDay) {
        state.selectedCalDate = calDay.dataset.calDate;
        renderNotesPane();
        return;
      }
      const noteBtn = e.target.closest('[data-note-id]');
      if (noteBtn) {
        state.activeNoteId = noteBtn.dataset.noteId;
        applyLayoutMode();
        renderNotesPane();
        renderEditor();
        openMobileEditorIfNeeded();
      }
    });

    // Editor: Folder change
    document.getElementById('editorFolderSelect').addEventListener('change', (e) => {
      const note = getActiveNote();
      if (!note) return;
      note.folderId = e.target.value;
      markNoteDirty(note);
      renderSidebar();
    });

    // Editor: Switch between Text & Checklist (ColorNote killer feature!)
    document.getElementById('switchTypeBtn').addEventListener('click', () => {
      const note = getActiveNote();
      if (!note || (note.locked && !unlockedSession.has(note.id))) return;
      const target = note.locked ? unlockedSession.get(note.id) : note;

      if (note.type === 'text') {
        const lines = stripHtml(target.contentHtml || '').split(/\n+/).map((l) => l.trim()).filter(Boolean);
        target.checklist = lines.length > 0
          ? lines.map((text) => ({ id: uid('chk'), text, done: false }))
          : [{ id: uid('chk'), text: '', done: false }];
        target.contentHtml = '';
        target.plainText = '';
        note.type = 'checklist';
        showToast('已轉換為 ColorNote 清單待辦模式', '☑️');
      } else {
        const html = (target.checklist || []).map((i) => `<p>${i.done ? '✓ ' : '• '}${escapeHtml(i.text)}</p>`).join('') +
          (target.plainText ? `<p>${escapeHtml(target.plainText)}</p>` : '');
        target.contentHtml = html;
        target.plainText = stripHtml(html);
        note.type = 'text';
        showToast('已轉換為 iOS 豐富文字筆記模式', '📝');
      }
      markNoteDirty(note, { createVersion: true });
      renderEditor();
      renderNotesPane();
    });

    // Editor: Title input
    document.getElementById('noteTitleInput').addEventListener('input', (e) => {
      const note = getActiveNote();
      if (!note) return;
      note.title = e.target.value;
      markNoteDirty(note);
    });

    // Editor: Rich text input
    document.getElementById('noteRichtext').addEventListener('input', (e) => {
      const note = getActiveNote();
      if (!note) return;
      const target = note.locked ? unlockedSession.get(note.id) : note;
      target.contentHtml = e.target.innerHTML;
      target.plainText = stripHtml(target.contentHtml);
      markNoteDirty(note, { createVersion: true });
      updateWordCount(note, target);
      renderEditorTags(extractTags(`${note.title} ${target.plainText}`));
    });

    // Editor: Formatting Ribbon
    document.getElementById('formatRibbon').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-cmd]');
      if (!btn) return;
      const cmd = btn.dataset.cmd;
      const val = btn.dataset.val || null;
      document.getElementById('noteRichtext').focus();
      document.execCommand(cmd, false, val);
      document.getElementById('noteRichtext').dispatchEvent(new Event('input'));
    });

    document.getElementById('highlightBtn').addEventListener('click', () => {
      document.getElementById('noteRichtext').focus();
      const sel = window.getSelection();
      if (sel && sel.rangeCount > 0 && !sel.isCollapsed) {
        const text = sel.toString();
        document.execCommand('insertHTML', false, `<mark>${escapeHtml(text)}</mark>`);
        document.getElementById('noteRichtext').dispatchEvent(new Event('input'));
      } else {
        showToast('請先選取要標記螢光筆的文字', '🖍');
      }
    });

    document.getElementById('insertCodeBtn').addEventListener('click', () => {
      document.getElementById('noteRichtext').focus();
      document.execCommand('insertHTML', false, '<pre><code>// 在此輸入程式碼或等寬筆記</code></pre><p><br></p>');
      document.getElementById('noteRichtext').dispatchEvent(new Event('input'));
    });

    document.getElementById('insertTableBtn').addEventListener('click', () => {
      document.getElementById('noteRichtext').focus();
      document.execCommand('insertHTML', false, `
        <table>
          <thead><tr><th>項目</th><th>說明</th><th>狀態</th></tr></thead>
          <tbody><tr><td>範例 1</td><td>點擊即可直接編輯</td><td>進行中</td></tr><tr><td>範例 2</td><td>支援完整 iOS 表格排版</td><td>待辦</td></tr></tbody>
        </table><p><br></p>
      `);
      document.getElementById('noteRichtext').dispatchEvent(new Event('input'));
      showToast('已插入 iOS 可編輯表格', '⊞');
    });

    // Image upload attachment
    document.getElementById('insertImageBtn').addEventListener('click', () => {
      document.getElementById('imageFileInput').click();
    });
    document.getElementById('imageFileInput').addEventListener('change', (e) => {
      const file = e.target.files[0];
      const note = getActiveNote();
      if (!file || !note) return;
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = () => {
          const maxW = 1100;
          const scale = img.width > maxW ? maxW / img.width : 1;
          const c = document.createElement('canvas');
          c.width = img.width * scale;
          c.height = img.height * scale;
          c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
          const compressed = c.toDataURL('image/jpeg', 0.82);
          const target = note.locked ? unlockedSession.get(note.id) : note;
          target.attachments = target.attachments || [];
          target.attachments.push({ id: uid('att'), name: file.name, dataUrl: compressed });
          markNoteDirty(note, { createVersion: true });
          renderAttachmentsUI(target.attachments);
          showToast('圖片已壓縮並附加至筆記', '🖼️');
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
      e.target.value = '';
    });

    // Attachments gallery delegation (Lightbox & Remove)
    document.getElementById('attachmentsGrid').addEventListener('click', (e) => {
      const rmBtn = e.target.closest('[data-remove-att]');
      if (rmBtn) {
        const note = getActiveNote();
        if (!note) return;
        const target = note.locked ? unlockedSession.get(note.id) : note;
        target.attachments.splice(Number(rmBtn.dataset.removeAtt), 1);
        markNoteDirty(note, { createVersion: true });
        renderAttachmentsUI(target.attachments);
        return;
      }
      const img = e.target.closest('[data-lightbox-src]');
      if (img) {
        document.getElementById('lightboxImg').src = img.dataset.lightboxSrc;
        openModal('lightboxModal');
      }
    });

    // Checklist interactions
    function addChecklistItem() {
      const input = document.getElementById('checklistAddInput');
      const text = input.value.trim();
      const note = getActiveNote();
      if (!text || !note) return;
      const target = note.locked ? unlockedSession.get(note.id) : note;
      target.checklist = target.checklist || [];
      target.checklist.unshift({ id: uid('chk'), text, done: false });
      input.value = '';
      markNoteDirty(note, { createVersion: true });
      renderChecklistUI(target);
      input.focus();
    }

    document.getElementById('checklistAddBtn').addEventListener('click', addChecklistItem);
    document.getElementById('checklistAddInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); addChecklistItem(); }
    });

    const checklistItemsEl = document.getElementById('checklistItems');
    let draggedCheckId = null;

    checklistItemsEl.addEventListener('click', (e) => {
      const note = getActiveNote();
      if (!note) return;
      const target = note.locked ? unlockedSession.get(note.id) : note;
      const toggleBtn = e.target.closest('[data-toggle-check]');
      if (toggleBtn) {
        const item = target.checklist.find((i) => i.id === toggleBtn.dataset.toggleCheck);
        if (item) {
          item.done = !item.done;
          markNoteDirty(note);
          renderChecklistUI(target);
        }
        return;
      }
      const delBtn = e.target.closest('[data-del-check]');
      if (delBtn) {
        target.checklist = target.checklist.filter((i) => i.id !== delBtn.dataset.delCheck);
        markNoteDirty(note, { createVersion: true });
        renderChecklistUI(target);
      }
    });

    checklistItemsEl.addEventListener('input', (e) => {
      const inp = e.target.closest('[data-edit-check]');
      if (!inp) return;
      const note = getActiveNote();
      if (!note) return;
      const target = note.locked ? unlockedSession.get(note.id) : note;
      const item = target.checklist.find((i) => i.id === inp.dataset.editCheck);
      if (item) {
        item.text = inp.value;
        markNoteDirty(note, { reRenderList: false });
      }
    });

    // Drag-and-drop checklist reordering
    checklistItemsEl.addEventListener('dragstart', (e) => {
      const row = e.target.closest('.check-row');
      if (!row) return;
      draggedCheckId = row.dataset.checkId;
      row.classList.add('dragging');
    });
    checklistItemsEl.addEventListener('dragover', (e) => {
      e.preventDefault();
      const row = e.target.closest('.check-row');
      checklistItemsEl.querySelectorAll('.drag-over').forEach((r) => r.classList.remove('drag-over'));
      if (row && row.dataset.checkId !== draggedCheckId) row.classList.add('drag-over');
    });
    checklistItemsEl.addEventListener('drop', (e) => {
      e.preventDefault();
      const row = e.target.closest('.check-row');
      const note = getActiveNote();
      if (!row || !note || !draggedCheckId || row.dataset.checkId === draggedCheckId) return;
      const target = note.locked ? unlockedSession.get(note.id) : note;
      const fromIdx = target.checklist.findIndex((i) => i.id === draggedCheckId);
      const toIdx = target.checklist.findIndex((i) => i.id === row.dataset.checkId);
      if (fromIdx !== -1 && toIdx !== -1) {
        const [moved] = target.checklist.splice(fromIdx, 1);
        target.checklist.splice(toIdx, 0, moved);
        markNoteDirty(note);
        renderChecklistUI(target);
      }
    });
    checklistItemsEl.addEventListener('dragend', () => {
      draggedCheckId = null;
      checklistItemsEl.querySelectorAll('.dragging, .drag-over').forEach((r) => r.classList.remove('dragging', 'drag-over'));
    });

    document.getElementById('autoSortDoneToggle').addEventListener('change', (e) => {
      state.autoSortDone = e.target.checked;
      persistState();
      const note = getActiveNote();
      if (note && note.type === 'checklist') {
        renderChecklistUI(note.locked ? unlockedSession.get(note.id) : note);
      }
    });

    document.getElementById('uncheckAllBtn').addEventListener('click', () => {
      const note = getActiveNote();
      if (!note) return;
      const target = note.locked ? unlockedSession.get(note.id) : note;
      target.checklist.forEach((i) => { i.done = false; });
      markNoteDirty(note);
      renderChecklistUI(target);
      showToast('已取消全部勾選', '☑️');
    });

    document.getElementById('clearDoneBtn').addEventListener('click', () => {
      const note = getActiveNote();
      if (!note) return;
      const target = note.locked ? unlockedSession.get(note.id) : note;
      target.checklist = target.checklist.filter((i) => !i.done);
      markNoteDirty(note, { createVersion: true });
      renderChecklistUI(target);
      showToast('已清除所有已完成項目', '🧹');
    });

    document.getElementById('checklistSubnote').addEventListener('input', (e) => {
      const note = getActiveNote();
      if (!note) return;
      const target = note.locked ? unlockedSession.get(note.id) : note;
      target.plainText = e.target.value;
      target.contentHtml = `<p>${escapeHtml(e.target.value).replace(/\n/g, '<br>')}</p>`;
      markNoteDirty(note);
    });

    // Popovers (Color Picker & More Menu)
    document.getElementById('colorPickerBtn').addEventListener('click', (e) => {
      e.stopPropagation();
      const pop = document.getElementById('colorPopover');
      const wasOpen = pop.classList.contains('open');
      closeAllPopovers();
      if (!wasOpen) pop.classList.add('open');
    });

    document.getElementById('colorPopover').addEventListener('click', (e) => {
      const note = getActiveNote();
      if (!note) return;
      const colorBtn = e.target.closest('[data-set-color]');
      if (colorBtn) {
        note.color = colorBtn.dataset.setColor;
        markNoteDirty(note);
        renderEditor();
        renderNotesPane();
        return;
      }
      const paperBtn = e.target.closest('[data-paper]');
      if (paperBtn) {
        note.paperStyle = paperBtn.dataset.paper;
        markNoteDirty(note);
        renderEditor();
      }
    });

    document.getElementById('moreMenuBtn').addEventListener('click', (e) => {
      e.stopPropagation();
      const pop = document.getElementById('morePopover');
      const wasOpen = pop.classList.contains('open');
      closeAllPopovers();
      if (!wasOpen) pop.classList.add('open');
    });

    document.addEventListener('click', (e) => {
      if (!e.target.closest('.popover-anchor')) closeAllPopovers();
    });

    // Editor Toolbar Actions
    document.getElementById('pinNoteBtn').addEventListener('click', () => {
      const note = getActiveNote();
      if (!note) return;
      note.pinned = !note.pinned;
      markNoteDirty(note);
      renderAll();
      showToast(note.pinned ? '已釘選置頂' : '已取消釘選', '📌');
    });

    document.getElementById('focusModeBtn').addEventListener('click', () => {
      state.focusMode = !state.focusMode;
      applyLayoutMode();
      document.getElementById('focusModeBtn').classList.toggle('active', state.focusMode);
    });

    document.getElementById('historyNoteBtn').addEventListener('click', openVersionHistory);

    // Reminder Modal
    document.getElementById('reminderNoteBtn').addEventListener('click', () => {
      const note = getActiveNote();
      if (!note) return;
      const dtInput = document.getElementById('reminderDatetimeInput');
      if (note.reminderAt) {
        const d = new Date(note.reminderAt - new Date().getTimezoneOffset() * 60000);
        dtInput.value = d.toISOString().slice(0, 16);
      } else {
        const d = new Date(Date.now() + 3600000 - new Date().getTimezoneOffset() * 60000);
        dtInput.value = d.toISOString().slice(0, 16);
      }
      document.getElementById('reminderRepeatSelect').value = note.reminderRepeat || 'none';
      openModal('reminderModal');
    });

    document.getElementById('saveReminderBtn').addEventListener('click', () => {
      const note = getActiveNote();
      if (!note) return;
      const val = document.getElementById('reminderDatetimeInput').value;
      if (!val) return;
      note.reminderAt = new Date(val).getTime();
      note.reminderRepeat = document.getElementById('reminderRepeatSelect').value;
      notifiedReminders.delete(note.id);
      markNoteDirty(note);
      renderAll();
      closeModal('reminderModal');
      if ('Notification' in window && Notification.permission === 'default') {
        Notification.requestPermission().catch(() => {});
      }
      showToast(`已設定提醒：${formatFullDateTime(note.reminderAt)}`, '🔔');
    });

    document.getElementById('clearReminderBtn').addEventListener('click', () => {
      const note = getActiveNote();
      if (!note) return;
      note.reminderAt = null;
      note.reminderRepeat = 'none';
      markNoteDirty(note);
      renderAll();
      closeModal('reminderModal');
      showToast('已移除提醒', '🔕');
    });

    // Lock / Unlock AES-256
    document.getElementById('lockNoteBtn').addEventListener('click', () => {
      const note = getActiveNote();
      if (!note) return;
      if (note.locked) {
        if (unlockedSession.has(note.id)) {
          // Option: remove permanent lock or re-lock immediately
          const sess = unlockedSession.get(note.id);
          note.contentHtml = sess.contentHtml;
          note.plainText = sess.plainText;
          note.checklist = sess.checklist;
          note.attachments = sess.attachments;
          note.locked = false;
          note.encryptedPayload = null;
          unlockedSession.delete(note.id);
          markNoteDirty(note, { createVersion: true });
          renderAll();
          showToast('已解除此筆記的加密鎖定', '🔓');
        } else {
          showToast('請先在畫面中央輸入密碼解鎖此筆記', '🔒');
        }
      } else {
        document.getElementById('lockPassInput').value = '';
        openModal('lockModal');
        setTimeout(() => document.getElementById('lockPassInput').focus(), 40);
      }
    });

    document.getElementById('confirmLockBtn').addEventListener('click', async () => {
      const note = getActiveNote();
      const pass = document.getElementById('lockPassInput').value;
      if (!note || !pass) {
        showToast('請輸入加密主密碼', '⚠️');
        return;
      }
      const payload = await encryptString(JSON.stringify({
        contentHtml: note.contentHtml || '',
        plainText: note.plainText || '',
        checklist: note.checklist || [],
        attachments: note.attachments || [],
      }), pass);

      note.locked = true;
      note.encryptedPayload = payload;
      note.contentHtml = '';
      note.plainText = '';
      note.checklist = [];
      note.attachments = [];
      unlockedSession.delete(note.id);
      await markNoteDirty(note, { createVersion: true });
      closeModal('lockModal');
      renderAll();
      showToast('已使用 AES-256-GCM 加密並鎖定筆記', '🔒');
    });

    document.getElementById('unlockNoteForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const note = getActiveNote();
      const pass = document.getElementById('unlockPasswordInput').value;
      if (!note || !note.encryptedPayload) return;
      try {
        const plain = await decryptString(note.encryptedPayload, pass);
        const parsed = JSON.parse(plain);
        unlockedSession.set(note.id, { password: pass, ...parsed });
        renderEditor();
        showToast('AES-256 解密成功！', '🔓');
      } catch {
        showToast('密碼錯誤，無法解密此筆記', '❌');
      }
    });

    // More Menu actions
    document.getElementById('duplicateNoteBtn').addEventListener('click', () => {
      const note = getActiveNote();
      if (!note) return;
      const copy = JSON.parse(JSON.stringify(note));
      copy.id = uid('note');
      copy.title = `${note.title || '未命名筆記'} (副本)`;
      copy.pinned = false;
      copy.createdAt = Date.now();
      copy.updatedAt = Date.now();
      copy.version = 1;
      copy.baseVersion = 0;
      copy.dirty = true;
      state.notes.unshift(copy);
      state.activeNoteId = copy.id;
      persistState();
      closeAllPopovers();
      renderAll();
      showToast('已建立筆記副本', '📄');
    });

    document.getElementById('exportMdBtn').addEventListener('click', () => {
      const note = getActiveNote();
      if (!note) return;
      if (note.locked && !unlockedSession.has(note.id)) {
        showToast('請先解鎖筆記再匯出', '🔒');
        return;
      }
      const data = note.locked ? unlockedSession.get(note.id) : note;
      const body = note.type === 'checklist'
        ? (data.checklist || []).map((i) => `- [${i.done ? 'x' : ' '}] ${i.text}`).join('\n') + `\n\n${data.plainText || ''}`
        : (data.plainText || '');
      const md = `# ${note.title || '未命名筆記'}\n\n${body}\n`;
      downloadBlob(`${(note.title || 'note').replace(/[^\w\u4e00-\u9fa5-]/g, '_')}.md`, md, 'text/markdown;charset=utf-8');
      closeAllPopovers();
      showToast('已匯出 Markdown (.md)', '⬇️');
    });

    document.getElementById('printNoteBtn').addEventListener('click', () => {
      closeAllPopovers();
      window.print();
    });

    document.getElementById('archiveNoteBtn').addEventListener('click', () => {
      const note = getActiveNote();
      if (!note) return;
      note.archived = !note.archived;
      note.pinned = false;
      markNoteDirty(note);
      closeAllPopovers();
      renderAll();
      showToast(note.archived ? '已封存筆記' : '已從封存還原', '📦');
    });

    document.getElementById('restoreNoteBtn').addEventListener('click', () => {
      const note = getActiveNote();
      if (!note) return;
      note.trashed = false;
      note.trashedAt = null;
      markNoteDirty(note);
      closeAllPopovers();
      renderAll();
      showToast('已從垃圾桶還原筆記', '♻️');
    });

    document.getElementById('trashNoteBtn').addEventListener('click', () => {
      const note = getActiveNote();
      if (!note) return;
      if (note.trashed) {
        note.deleted = true;
        note.dirty = true;
        state.activeNoteId = null;
        showToast('已永久刪除筆記', '🔥');
      } else {
        note.trashed = true;
        note.trashedAt = Date.now();
        note.pinned = false;
        showToast('已移至最近刪除（30 天內可還原）', '🗑️');
      }
      markNoteDirty(note);
      closeAllPopovers();
      renderAll();
    });

    // Editor tags click -> filter
    document.getElementById('editorTagsRow').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-nav]');
      if (!btn) return;
      state.activeNav = btn.dataset.nav;
      renderAll();
    });

    // New Folder Modal
    document.getElementById('addFolderBtn').addEventListener('click', () => {
      document.getElementById('folderNameInput').value = '';
      selectedNewFolderEmoji = '📁';
      document.getElementById('folderEmojiPicker').innerHTML = FOLDER_EMOJIS.map((em) => `
        <button class="btn btn-sm ${em === selectedNewFolderEmoji ? 'btn-primary' : 'btn-secondary'}" data-pick-emoji="${em}">${em}</button>
      `).join('');
      openModal('folderModal');
      setTimeout(() => document.getElementById('folderNameInput').focus(), 40);
    });

    document.getElementById('folderEmojiPicker').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-pick-emoji]');
      if (!btn) return;
      selectedNewFolderEmoji = btn.dataset.pickEmoji;
      document.querySelectorAll('[data-pick-emoji]').forEach((b) => {
        b.className = `btn btn-sm ${b.dataset.pickEmoji === selectedNewFolderEmoji ? 'btn-primary' : 'btn-secondary'}`;
      });
    });

    document.getElementById('createFolderConfirmBtn').addEventListener('click', () => {
      const name = document.getElementById('folderNameInput').value.trim();
      if (!name) return;
      const folder = {
        id: uid('folder'),
        name,
        icon: selectedNewFolderEmoji,
        color: '#E5A900',
        sortOrder: state.folders.length,
        updatedAt: Date.now(),
      };
      state.folders.push(folder);
      state.activeNav = folder.id;
      persistState();
      closeModal('folderModal');
      renderAll();
      scheduleCloudSync();
      showToast(`已建立資料夾「${folder.icon} ${folder.name}」`, '📁');
    });

    // Sketch Pad Modal
    document.getElementById('openSketchBtn').addEventListener('click', () => {
      resetSketchCanvas();
      openModal('sketchModal');
    });

    document.querySelectorAll('.sketch-tool').forEach((btn) => {
      btn.addEventListener('click', () => {
        sketch.tool = btn.dataset.tool;
        document.querySelectorAll('.sketch-tool').forEach((b) => b.classList.toggle('btn-primary', b === btn));
      });
    });

    document.getElementById('sketchColors').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-sketch-color]');
      if (!btn) return;
      sketch.color = btn.dataset.sketchColor;
      document.querySelectorAll('[data-sketch-color]').forEach((b) => b.classList.toggle('active', b === btn));
    });

    document.getElementById('sketchSizeRange').addEventListener('input', (e) => {
      sketch.size = Number(e.target.value);
    });

    document.getElementById('sketchUndoBtn').addEventListener('click', () => {
      if (sketch.history.length === 0) return;
      const prev = sketch.history.pop();
      const img = new Image();
      img.onload = () => {
        sketch.ctx.clearRect(0, 0, sketch.canvas.width, sketch.canvas.height);
        sketch.ctx.drawImage(img, 0, 0);
      };
      img.src = prev;
    });

    document.getElementById('sketchClearBtn').addEventListener('click', resetSketchCanvas);

    document.getElementById('sketchSaveBtn').addEventListener('click', () => {
      const note = getActiveNote();
      if (!note) return;
      const dataUrl = sketch.canvas.toDataURL('image/png');
      const target = note.locked ? unlockedSession.get(note.id) : note;
      target.attachments = target.attachments || [];
      target.attachments.push({ id: uid('sketch'), name: '手繪塗鴉.png', dataUrl });
      markNoteDirty(note, { createVersion: true });
      renderAttachmentsUI(target.attachments);
      closeModal('sketchModal');
      showToast('手繪塗鴉已插入筆記！', '✏️');
    });

    // Cloud Modal & Tabs
    document.getElementById('openCloudModalBtn').addEventListener('click', () => {
      renderCloudStatus();
      openModal('cloudModal');
    });

    document.querySelectorAll('[data-cloud-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.cloudTab;
        document.querySelectorAll('[data-cloud-tab]').forEach((b) => b.classList.toggle('active', b === btn));
        document.getElementById('cloudTabServer').style.display = tab === 'server' ? 'flex' : 'none';
        document.getElementById('cloudTabGist').style.display = tab === 'gist' ? 'flex' : 'none';
        document.getElementById('cloudTabBackup').style.display = tab === 'backup' ? 'flex' : 'none';
      });
    });

    document.getElementById('cloudLoginBtn').addEventListener('click', () => cloudAuth('login'));
    document.getElementById('cloudRegisterBtn').addEventListener('click', () => cloudAuth('register'));
    document.getElementById('syncNowBtn').addEventListener('click', () => syncWithCloudServer(false));
    document.getElementById('cloudLogoutBtn').addEventListener('click', () => {
      cloudConfig.token = null;
      cloudConfig.user = null;
      cloudConfig.lastSyncedAt = 0;
      persistCloudConfig();
      renderCloudStatus();
      showToast('已登出雲端帳號（本機資料仍安全保留）', '👋');
    });

    document.getElementById('gistPushBtn').addEventListener('click', () => syncGist('push'));
    document.getElementById('gistPullBtn').addEventListener('click', () => syncGist('pull'));

    // Backup Export & Import
    document.getElementById('exportBackupBtn').addEventListener('click', async () => {
      const pass = document.getElementById('backupEncryptPass').value;
      const payloadObj = {
        schema: 'luminote-backup-v1',
        exportedAt: Date.now(),
        folders: state.folders,
        notes: state.notes.filter((n) => !n.deleted),
      };
      let output;
      if (pass) {
        const encrypted = await encryptString(JSON.stringify(payloadObj), pass);
        output = JSON.stringify({ schema: 'luminote-encrypted-backup-v1', encrypted }, null, 2);
      } else {
        output = JSON.stringify(payloadObj, null, 2);
      }
      downloadBlob(`LumiNote-Backup-${toDateKey(new Date())}.luminote.json`, output);
      showToast(pass ? '已匯出 AES-256 加密備份檔' : '已匯出完整 JSON 備份檔', '⬇️');
    });

    document.getElementById('importBackupTriggerBtn').addEventListener('click', () => {
      document.getElementById('importBackupInput').click();
    });

    document.getElementById('importBackupInput').addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async () => {
        try {
          let parsed = JSON.parse(reader.result);
          if (parsed.schema === 'luminote-encrypted-backup-v1') {
            const pass = document.getElementById('backupEncryptPass').value || window.prompt('此備份檔已加密，請輸入解密密碼：');
            if (!pass) return;
            parsed = JSON.parse(await decryptString(parsed.encrypted, pass));
          }
          mergeImportedBackup(parsed);
          renderAll();
          closeModal('cloudModal');
          showToast(`已成功還原 ${parsed.notes.length} 則筆記！`, '♻️');
        } catch (err) {
          showToast(`還原失敗：${err.message || '檔案格式或密碼錯誤'}`, '❌');
        }
      };
      reader.readAsText(file);
      e.target.value = '';
    });

    document.getElementById('exportAllMdBtn').addEventListener('click', () => {
      const md = state.notes
        .filter((n) => !n.deleted && !n.trashed && !n.locked)
        .map((n) => {
          const body = n.type === 'checklist'
            ? (n.checklist || []).map((i) => `- [${i.done ? 'x' : ' '}] ${i.text}`).join('\n')
            : (n.plainText || '');
          return `# ${n.title || '未命名筆記'}\n> 更新：${formatFullDateTime(n.updatedAt)}\n\n${body}\n\n---\n`;
        })
        .join('\n');
      downloadBlob(`LumiNote-All-${toDateKey(new Date())}.md`, md, 'text/markdown;charset=utf-8');
      showToast('已匯出全部筆記為 Markdown', '📝');
    });

    // Generic modal close buttons & backdrop click
    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
    });
    document.querySelectorAll('.modal-backdrop').forEach((bg) => {
      bg.addEventListener('click', (e) => {
        if (e.target === bg) bg.classList.remove('open');
      });
    });

    // Global Keyboard Shortcuts
    document.addEventListener('keydown', (e) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        document.getElementById('searchInput').focus();
      } else if (mod && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        createNote('text');
      } else if (mod && e.key.toLowerCase() === 's') {
        e.preventDefault();
        persistState();
        if (cloudConfig.token) syncWithCloudServer(false);
        else showToast('已安全儲存至本機保險庫', '✓');
      } else if (e.key === 'Escape') {
        closeAllPopovers();
        document.querySelectorAll('.modal-backdrop.open').forEach((m) => m.classList.remove('open'));
        if (state.focusMode) {
          state.focusMode = false;
          applyLayoutMode();
        }
      }
    });
  }

  // =========================================================================
  // Reminder Watcher (30s interval)
  // =========================================================================
  function startReminderWatcher() {
    setInterval(() => {
      const now = Date.now();
      state.notes.forEach((n) => {
        if (!n.deleted && !n.trashed && n.reminderAt && n.reminderAt <= now && !notifiedReminders.has(n.id)) {
          notifiedReminders.add(n.id);
          showToast(`提醒到期：${n.title || '未命名筆記'}`, '🔔');
          if ('Notification' in window && Notification.permission === 'granted') {
            new Notification('LumiNote Pro 提醒', { body: n.title || '您有一則筆記提醒已到期' });
          }
        }
      });
    }, 30000);
  }

  // =========================================================================
  // Bootstrap
  // =========================================================================
  async function init() {
    try {
      const savedCloud = JSON.parse(localStorage.getItem(CLOUD_CFG_KEY) || 'null');
      if (savedCloud) cloudConfig = { ...cloudConfig, ...savedCloud };
    } catch {}

    let loaded = false;
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (saved && Array.isArray(saved.notes) && saved.notes.length > 0) {
        state = { ...state, ...saved };
        state.activeNoteId = state.notes.find((n) => !n.deleted && !n.trashed)?.id || null;
        loaded = true;
      }
    } catch {}

    if (!loaded) {
      await createStarterData();
    }

    initSketchPad();
    bindEvents();
    renderAll();
    startReminderWatcher();

    // Register Service Worker for PWA offline mode
    if ('serviceWorker' in navigator && window.location.protocol.startsWith('http')) {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    }

    // Auto-sync on startup if logged in
    if (cloudConfig.token) {
      syncWithCloudServer(true);
    }

    window.LumiNoteBridge = {
      getState: () => state,
      getCloudConfig: () => cloudConfig,
      getActiveNote,
      getActiveData: (note) => (note && note.locked ? unlockedSession.get(note.id) : note),
      isLockedHidden: (note) => Boolean(note && note.locked && !unlockedSession.has(note.id)),
      markNoteDirty,
      mergeImportedBackup,
      createNote,
      persistState,
      persistCloudConfig,
      renderAll,
      renderEditor,
      renderAttachmentsUI,
      renderCloudStatus,
      openModal,
      closeModal,
      showToast,
      uid,
      escapeHtml,
      stripHtml,
      formatFullDateTime,
    };
    window.dispatchEvent(new CustomEvent('luminote:ready'));
  }

  init();
})();
