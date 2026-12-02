/* ==========================================================================
   LumiNote Pro — v2.0 Extensions Module
   1. Multi-Cloud Sync (Supabase, Firebase, Google Drive REST v3)
   2. Voice-to-Text Dictation (Web Speech API, Text & Checklist Smart Mode)
   3. iOS Document Scanner (Canvas B&W/Grayscale/Whiteboard) & PDF/MD/TXT Import
   4. Shareable Links (Cloud Server /s/:token + Serverless Compressed #share=...)
   ========================================================================== */
'use strict';

(function () {
  const EXT_CLOUD_KEY = 'luminote_pro_ext_cloud_v2';

  let extCloud = {
    supabase: { url: '', anonKey: '', email: '', accessToken: '', userId: '', lastSync: 0 },
    firebase: { apiKey: '', dbUrl: '', email: '', idToken: '', localId: '', lastSync: 0 },
    gdrive: {
      connected: false,
      mode: '',
      email: '',
      name: '',
      clientId: '',
      clientSecret: '',
      accessToken: '',
      expiresAt: 0,
      folderId: '',
      fileId: '',
      autoBackup: true,
      lastSync: 0,
    },
  };

  function loadExtCloud() {
    try {
      const saved = JSON.parse(localStorage.getItem(EXT_CLOUD_KEY) || 'null');
      if (saved) {
        extCloud.supabase = { ...extCloud.supabase, ...(saved.supabase || {}) };
        extCloud.firebase = { ...extCloud.firebase, ...(saved.firebase || {}) };
        extCloud.gdrive = { ...extCloud.gdrive, ...(saved.gdrive || {}) };
      }
    } catch {}
  }

  function saveExtCloud() {
    try {
      localStorage.setItem(EXT_CLOUD_KEY, JSON.stringify(extCloud));
    } catch {}
  }

  function initExtensions() {
    const B = window.LumiNoteBridge;
    if (!B) return;

    loadExtCloud();
    setupCloudTabs(B);
    setupSupabaseSync(B);
    setupFirebaseSync(B);
    setupGoogleDriveSync(B);
    setupVoiceDictation(B);
    setupDocumentScanner(B);
    setupDocAndPdfImporter(B);
    setupShareableLinks(B);
    checkIncomingShareHash(B);
  }

  // =========================================================================
  // 1. Unified Multi-Cloud Tab Switcher (All 6 Tabs)
  // =========================================================================
  function setupCloudTabs(B) {
    const tabMap = {
      server: 'cloudTabServer',
      supabase: 'cloudTabSupabase',
      firebase: 'cloudTabFirebase',
      gdrive: 'cloudTabGdrive',
      gist: 'cloudTabGist',
      backup: 'cloudTabBackup',
    };

    document.querySelectorAll('[data-cloud-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const active = btn.dataset.cloudTab;
        document.querySelectorAll('[data-cloud-tab]').forEach((b) => {
          b.classList.toggle('active', b === btn);
        });
        Object.entries(tabMap).forEach(([key, elId]) => {
          const el = document.getElementById(elId);
          if (el) el.style.display = key === active ? 'flex' : 'none';
        });
        populateCloudInputs(B);
      });
    });

    const openBtn = document.getElementById('openCloudModalBtn');
    if (openBtn) {
      openBtn.addEventListener('click', () => populateCloudInputs(B));
    }
  }

  function populateCloudInputs(B) {
    const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v || ''; };
    setVal('sbUrlInput', extCloud.supabase.url);
    setVal('sbAnonKeyInput', extCloud.supabase.anonKey);
    setVal('sbEmailInput', extCloud.supabase.email);
    const sbStat = document.getElementById('sbStatusBox');
    if (sbStat) {
      sbStat.textContent = extCloud.supabase.accessToken
        ? `狀態：已登入 (${extCloud.supabase.email})${extCloud.supabase.lastSync ? ' · 上次同步 ' + B.formatFullDateTime(extCloud.supabase.lastSync) : ''}`
        : '狀態：尚未連線';
    }

    setVal('fbApiKeyInput', extCloud.firebase.apiKey);
    setVal('fbDbUrlInput', extCloud.firebase.dbUrl);
    setVal('fbEmailInput', extCloud.firebase.email);
    const fbStat = document.getElementById('fbStatusBox');
    if (fbStat) {
      fbStat.textContent = extCloud.firebase.idToken
        ? `狀態：已登入 (${extCloud.firebase.email})${extCloud.firebase.lastSync ? ' · 上次同步 ' + B.formatFullDateTime(extCloud.firebase.lastSync) : ''}`
        : '狀態：尚未連線';
    }

    setVal('gdClientIdInput', extCloud.gdrive.clientId);
    setVal('gdClientSecretInput', extCloud.gdrive.clientSecret);
    setVal('gdAccessTokenInput', extCloud.gdrive.accessToken);
    if (typeof window.__refreshGDriveUI === 'function') {
      window.__refreshGDriveUI();
    }
  }

  function buildVaultSnapshot(B) {
    const st = B.getState();
    return {
      schema: 'luminote-backup-v1',
      exportedAt: Date.now(),
      folders: st.folders,
      notes: st.notes.filter((n) => !n.deleted),
    };
  }

  function smartMergeVault(B, remoteVault) {
    if (!remoteVault || !Array.isArray(remoteVault.notes)) return 0;
    const st = B.getState();

    if (Array.isArray(remoteVault.folders)) {
      const fMap = new Map(st.folders.map((f) => [f.id, f]));
      remoteVault.folders.forEach((rf) => {
        const lf = fMap.get(rf.id);
        if (!lf || (rf.updatedAt || 0) >= (lf.updatedAt || 0)) fMap.set(rf.id, rf);
      });
      st.folders = [...fMap.values()];
    }

    const nMap = new Map(st.notes.map((n) => [n.id, n]));
    let updatedCount = 0;
    remoteVault.notes.forEach((rn) => {
      const ln = nMap.get(rn.id);
      if (!ln || (rn.updatedAt || 0) > (ln.updatedAt || 0)) {
        nMap.set(rn.id, rn);
        updatedCount++;
      }
    });
    st.notes = [...nMap.values()];
    if (!st.activeNoteId && st.notes.length > 0) st.activeNoteId = st.notes[0].id;
    B.persistState(true);
    B.renderAll();
    return updatedCount;
  }

  // =========================================================================
  // 2A. Supabase Cloud Sync (GoTrue Auth + PostgREST Vault Upsert)
  // =========================================================================
  function setupSupabaseSync(B) {
    async function sbAuth(mode) {
      const url = (document.getElementById('sbUrlInput')?.value || '').trim().replace(/\/$/, '');
      const anonKey = (document.getElementById('sbAnonKeyInput')?.value || '').trim();
      const email = (document.getElementById('sbEmailInput')?.value || '').trim();
      const password = document.getElementById('sbPassInput')?.value || '';
      if (!url || !anonKey || !email || !password) {
        return B.showToast('請完整填寫 Supabase URL、Anon Key、信箱與密碼', '⚠️');
      }

      try {
        const endpoint = mode === 'signup'
          ? `${url}/auth/v1/signup`
          : `${url}/auth/v1/token?grant_type=password`;
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { apikey: anonKey, 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.msg || data.error_description || data.error || 'Supabase 驗證失敗');

        const token = data.access_token || data.session?.access_token;
        const userId = data.user?.id || data.session?.user?.id;
        extCloud.supabase = { url, anonKey, email, accessToken: token || '', userId: userId || '', lastSync: extCloud.supabase.lastSync };
        saveExtCloud();
        populateCloudInputs(B);

        if (!token) {
          B.showToast('註冊成功！請先至信箱完成驗證後再登入', '✉️');
          return;
        }
        B.showToast('Supabase 登入成功！開始雙向同步…', '☁️');
        await sbSync();
      } catch (err) {
        B.showToast(err.message || 'Supabase 連線失敗', '❌');
      }
    }

    async function sbSync() {
      const sb = extCloud.supabase;
      if (!sb.url || !sb.anonKey || !sb.accessToken || !sb.userId) {
        return B.showToast('請先登入 Supabase 帳號', '⚠️');
      }
      const headers = {
        apikey: sb.anonKey,
        Authorization: `Bearer ${sb.accessToken}`,
        'Content-Type': 'application/json',
      };
      try {
        // 1. Pull remote vault
        const getRes = await fetch(`${sb.url}/rest/v1/luminote_vaults?user_id=eq.${encodeURIComponent(sb.userId)}&select=vault_json`, { headers });
        if (!getRes.ok) throw new Error('讀取 Supabase 資料表失敗（請確認已執行 deploy/supabase-schema.sql）');
        const rows = await getRes.json();
        if (Array.isArray(rows) && rows[0]?.vault_json) {
          smartMergeVault(B, rows[0].vault_json);
        }

        // 2. Push merged vault
        const merged = buildVaultSnapshot(B);
        const upsertRes = await fetch(`${sb.url}/rest/v1/luminote_vaults?on_conflict=user_id`, {
          method: 'POST',
          headers: { ...headers, Prefer: 'resolution=merge-duplicates' },
          body: JSON.stringify({ user_id: sb.userId, vault_json: merged }),
        });
        if (!upsertRes.ok) throw new Error('寫入 Supabase 雲端保險庫失敗');

        sb.lastSync = Date.now();
        saveExtCloud();
        populateCloudInputs(B);
        updateSidebarCloudBadge('☁️ Supabase 雲端已同步', B.formatFullDateTime(sb.lastSync));
        B.showToast('Supabase 雙向同步完成！', '☁️');
      } catch (err) {
        B.showToast(err.message || 'Supabase 同步失敗', '❌');
      }
    }

    document.getElementById('sbLoginBtn')?.addEventListener('click', () => sbAuth('login'));
    document.getElementById('sbSignupBtn')?.addEventListener('click', () => sbAuth('signup'));
    document.getElementById('sbSyncNowBtn')?.addEventListener('click', sbSync);
  }

  // =========================================================================
  // 2B. Firebase Cloud Sync (Identity Toolkit + Realtime Database REST)
  // =========================================================================
  function setupFirebaseSync(B) {
    async function fbAuth(mode) {
      const apiKey = (document.getElementById('fbApiKeyInput')?.value || '').trim();
      const dbUrl = (document.getElementById('fbDbUrlInput')?.value || '').trim().replace(/\/$/, '');
      const email = (document.getElementById('fbEmailInput')?.value || '').trim();
      const password = document.getElementById('fbPassInput')?.value || '';
      if (!apiKey || !dbUrl || !email || !password) {
        return B.showToast('請完整填寫 Firebase API Key、Database URL、信箱與密碼', '⚠️');
      }

      try {
        const action = mode === 'signup' ? 'accounts:signUp' : 'accounts:signInWithPassword';
        const res = await fetch(`https://identitytoolkit.googleapis.com/v1/${action}?key=${encodeURIComponent(apiKey)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password, returnSecureToken: true }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error?.message || 'Firebase 驗證失敗');

        extCloud.firebase = { apiKey, dbUrl, email, idToken: data.idToken, localId: data.localId, lastSync: extCloud.firebase.lastSync };
        saveExtCloud();
        populateCloudInputs(B);
        B.showToast('Firebase 登入成功！開始同步…', '🔥');
        await fbSync();
      } catch (err) {
        B.showToast(err.message || 'Firebase 連線失敗', '❌');
      }
    }

    async function fbSync() {
      const fb = extCloud.firebase;
      if (!fb.dbUrl || !fb.idToken || !fb.localId) {
        return B.showToast('請先登入 Firebase 帳號', '⚠️');
      }
      const targetUrl = `${fb.dbUrl}/users/${encodeURIComponent(fb.localId)}/luminote_vault.json?auth=${encodeURIComponent(fb.idToken)}`;
      try {
        const getRes = await fetch(targetUrl);
        if (!getRes.ok) throw new Error('讀取 Firebase 資料庫失敗（請檢查安全規則）');
        const remote = await getRes.json();
        if (remote && Array.isArray(remote.notes)) {
          smartMergeVault(B, remote);
        }

        const merged = buildVaultSnapshot(B);
        const putRes = await fetch(targetUrl, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(merged),
        });
        if (!putRes.ok) throw new Error('寫入 Firebase 資料庫失敗');

        fb.lastSync = Date.now();
        saveExtCloud();
        populateCloudInputs(B);
        updateSidebarCloudBadge('🔥 Firebase 雲端已同步', B.formatFullDateTime(fb.lastSync));
        B.showToast('Firebase 雙向同步完成！', '🔥');
      } catch (err) {
        B.showToast(err.message || 'Firebase 同步失敗', '❌');
      }
    }

    document.getElementById('fbLoginBtn')?.addEventListener('click', () => fbAuth('login'));
    document.getElementById('fbSignupBtn')?.addEventListener('click', () => fbAuth('signup'));
    document.getElementById('fbSyncNowBtn')?.addEventListener('click', fbSync);
  }

  // =========================================================================
  // 2C. Google Drive One-Click Login & Continuous Background Auto-Backup
  // Supports:
  //   1) Server OAuth 2.0 (permanent refresh_token stored in SQLite)
  //   2) Android APK Native PKCE OAuth (permanent refresh_token in Android)
  //   3) Web Google Identity Services (GIS popup + silent prompt:'' refresh)
  // =========================================================================
  function setupGoogleDriveSync(B) {
    const VAULT_FOLDER_NAME = 'LumiNote Pro 雲端備份';
    const VAULT_FILENAME = 'LumiNote-Pro-CloudVault.json';
    const GDRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile';

    let gisTokenClient = null;
    let gisLoadedClientId = '';
    let autoBackupTimer = null;
    let isSyncing = false;
    let serverOAuthReady = false;

    const isAndroidNativeOAuth = () =>
      Boolean(window.AndroidNative && typeof window.AndroidNative.startGoogleLogin === 'function');

    function refreshUI() {
      const gd = extCloud.gdrive;
      const signedOut = document.getElementById('gdSignedOutView');
      const signedIn = document.getElementById('gdSignedInView');
      if (signedOut) signedOut.style.display = gd.connected ? 'none' : 'flex';
      if (signedIn) signedIn.style.display = gd.connected ? 'flex' : 'none';

      const hint = document.getElementById('gdModeHint');
      if (hint) {
        if (serverOAuthReady) {
          hint.textContent = '✨ 雲端伺服器已啟用 Google 永久自動續期，直接點擊登入即可！';
        } else if (isAndroidNativeOAuth()) {
          hint.textContent = '📱 Android 原生安全瀏覽器登入模式（永久保存續期權杖，登入一次即可持續備份）';
        } else {
          hint.textContent = '🌐 瀏覽器直連模式（支援靜默自動續期與背景持續備份）';
        }
      }

      const emailEl = document.getElementById('gdSignedInEmail');
      if (emailEl) emailEl.textContent = `☁️ ${gd.email || 'Google 帳號已連結'}`;

      const badge = document.getElementById('gdLiveBadge');
      if (badge) {
        badge.textContent = isSyncing ? '同步中…' : (gd.autoBackup ? '持續備份中' : '手動備份');
      }

      const statusEl = document.getElementById('gdStatusBox');
      if (statusEl) {
        const modeLabel = { server: '永久續期伺服器', android: 'Android 永久續期', gis: '自動靜默續期', manual: '手動權杖' }[gd.mode] || '自動備份';
        statusEl.textContent = gd.lastSync
          ? `上次備份：${B.formatFullDateTime(gd.lastSync)}（${modeLabel}）`
          : `已連結（${modeLabel}）· 準備首次備份`;
      }

      const linkEl = document.getElementById('gdOpenFolderLink');
      if (linkEl) {
        if (gd.folderId) {
          linkEl.href = `https://drive.google.com/drive/folders/${gd.folderId}`;
          linkEl.style.display = 'inline-block';
        } else {
          linkEl.style.display = 'none';
        }
      }

      const toggle = document.getElementById('gdAutoBackupToggle');
      if (toggle) toggle.checked = gd.autoBackup !== false;

      if (gd.connected) {
        updateSidebarCloudBadge(
          gd.email ? `☁️ ${gd.email}` : '☁️ Google Drive 已連結',
          isSyncing
            ? '正在背景備份至 Google Drive…'
            : (gd.lastSync ? `持續備份 · ${B.formatFullDateTime(gd.lastSync)}` : 'Google Drive 持續備份已啟用')
        );
      }
    }
    window.__refreshGDriveUI = refreshUI;

    // Load Google Identity Services script dynamically for Web Direct Login
    function loadGisScript() {
      return new Promise((resolve, reject) => {
        if (window.google?.accounts?.oauth2) return resolve();
        const existing = document.querySelector('script[src="https://accounts.google.com/gsi/client"]');
        if (existing) {
          existing.addEventListener('load', () => resolve());
          existing.addEventListener('error', () => reject(new Error('無法載入 Google 登入元件')));
          return;
        }
        const s = document.createElement('script');
        s.src = 'https://accounts.google.com/gsi/client';
        s.async = true;
        s.defer = true;
        s.onload = () => resolve();
        s.onerror = () => reject(new Error('無法載入 Google 登入元件，請檢查網路連線'));
        document.head.appendChild(s);
      });
    }

    function requestGisToken(clientId, { silent = false, hintEmail = '' } = {}) {
      return new Promise(async (resolve, reject) => {
        try {
          await loadGisScript();
          if (!gisTokenClient || gisLoadedClientId !== clientId) {
            gisTokenClient = window.google.accounts.oauth2.initTokenClient({
              client_id: clientId,
              scope: GDRIVE_SCOPE,
              callback: () => {},
            });
            gisLoadedClientId = clientId;
          }
          gisTokenClient.callback = (resp) => {
            if (resp && resp.access_token) resolve(resp);
            else reject(new Error(resp?.error_description || resp?.error || 'Google 授權已取消'));
          };
          gisTokenClient.error_callback = (err) => {
            reject(new Error(err?.message || '無法開啟 Google 登入視窗'));
          };
          const opts = silent ? { prompt: '' } : { prompt: 'select_account' };
          if (hintEmail) opts.hint = hintEmail;
          gisTokenClient.requestAccessToken(opts);
        } catch (err) {
          reject(err);
        }
      });
    }

    async function fetchGoogleUserInfo(token) {
      try {
        const res = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.ok) return await res.json();
      } catch {}
      return {};
    }

    async function ensureDriveFolder(token) {
      if (extCloud.gdrive.folderId) return extCloud.gdrive.folderId;
      const q = encodeURIComponent(`name='${VAULT_FOLDER_NAME}' and mimeType='application/vnd.google-apps.folder' and trashed=false`);
      const sRes = await fetch(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const sData = await sRes.json();
      if (!sRes.ok) throw new Error(sData.error?.message || 'Google Drive 授權失效');
      let folderId = sData.files?.[0]?.id || '';
      if (!folderId) {
        const cRes = await fetch('https://www.googleapis.com/drive/v3/files', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: VAULT_FOLDER_NAME, mimeType: 'application/vnd.google-apps.folder' }),
        });
        const cData = await cRes.json();
        if (!cRes.ok) throw new Error(cData.error?.message || '建立備份資料夾失敗');
        folderId = cData.id || '';
      }
      extCloud.gdrive.folderId = folderId;
      saveExtCloud();
      return folderId;
    }

    async function findVaultFile(token, folderId) {
      if (extCloud.gdrive.fileId) return extCloud.gdrive.fileId;
      const parentClause = folderId ? ` and '${folderId}' in parents` : '';
      const q = encodeURIComponent(`name='${VAULT_FILENAME}'${parentClause} and trashed=false`);
      const res = await fetch(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,modifiedTime)`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error?.message || '查詢 Google Drive 檔案失敗');
      return data.files?.[0]?.id || '';
    }

    async function getValidAccessToken({ allowInteractive = false } = {}) {
      const gd = extCloud.gdrive;
      const now = Date.now();

      // Mode 2: Android Native PKCE Permanent Refresh Token
      if (gd.mode === 'android' && isAndroidNativeOAuth()) {
        const raw = window.AndroidNative.getFreshGoogleToken();
        const parsed = JSON.parse(raw || '{}');
        if (parsed.accessToken) {
          gd.accessToken = parsed.accessToken;
          gd.expiresAt = parsed.expiresAt || (now + 3000 * 1000);
          if (parsed.email) gd.email = parsed.email;
          saveExtCloud();
          return parsed.accessToken;
        }
        throw new Error(parsed.error || 'Android Google 權杖續期失敗，請重新登入');
      }

      // Return cached token if still fresh (> 3 min remaining)
      if (gd.accessToken && gd.expiresAt > now + 180000) {
        return gd.accessToken;
      }

      // Mode 3: Web GIS Silent Auto-Refresh
      if (gd.mode === 'gis' && gd.clientId) {
        try {
          const resp = await requestGisToken(gd.clientId, { silent: true, hintEmail: gd.email });
          gd.accessToken = resp.access_token;
          gd.expiresAt = now + (Number(resp.expires_in || 3600) - 120) * 1000;
          saveExtCloud();
          return gd.accessToken;
        } catch (silentErr) {
          if (allowInteractive) {
            const resp = await requestGisToken(gd.clientId, { silent: false, hintEmail: gd.email });
            gd.accessToken = resp.access_token;
            gd.expiresAt = now + (Number(resp.expires_in || 3600) - 120) * 1000;
            saveExtCloud();
            return gd.accessToken;
          }
          throw silentErr;
        }
      }

      if (gd.accessToken) return gd.accessToken;
      throw new Error('尚未取得有效的 Google Drive 權杖');
    }

    async function performGoogleDriveSync({ silent = false } = {}) {
      const gd = extCloud.gdrive;
      if (!gd.connected || isSyncing) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

      isSyncing = true;
      refreshUI();

      try {
        // Mode 1: Server-Managed Permanent OAuth Sync
        if (gd.mode === 'server') {
          const cfg = B.getCloudConfig();
          if (!cfg.token || !cfg.serverUrl) throw new Error('請先登入 LumiNote 雲端伺服器');
          const res = await fetch(`${cfg.serverUrl}/api/gdrive/sync`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.token}` },
            body: JSON.stringify({ vault: buildVaultSnapshot(B) }),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || 'Google Drive 伺服器同步失敗');
          if (data.vault) smartMergeVault(B, data.vault);
          gd.email = data.email || gd.email;
          gd.folderId = data.folderId || gd.folderId;
          gd.fileId = data.fileId || gd.fileId;
          gd.lastSync = data.syncedAt || Date.now();
          saveExtCloud();
          if (!silent) B.showToast('已完成 Google Drive 雲端雙向備份！', '☁️');
          return;
        }

        // Mode 2 / 3 / Manual: Direct Google Drive REST v3 Bidirectional Merge + Upload
        const token = await getValidAccessToken({ allowInteractive: !silent });
        const folderId = await ensureDriveFolder(token);
        let fileId = await findVaultFile(token, folderId);

        // Pull remote first and merge newer notes so multi-device edits never clobber
        if (fileId) {
          const dlRes = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`, {
            headers: { Authorization: `Bearer ${token}` },
          });
          if (dlRes.ok) {
            const remoteVault = await dlRes.json().catch(() => null);
            if (remoteVault && Array.isArray(remoteVault.notes)) {
              smartMergeVault(B, remoteVault);
            }
          } else if (dlRes.status === 404) {
            fileId = '';
            gd.fileId = '';
          }
        }

        // Push merged snapshot into dedicated folder
        const payload = JSON.stringify(buildVaultSnapshot(B), null, 2);
        const metadata = fileId
          ? { name: VAULT_FILENAME, mimeType: 'application/json' }
          : { name: VAULT_FILENAME, mimeType: 'application/json', ...(folderId ? { parents: [folderId] } : {}) };
        const boundary = '-------luminote314159265';
        const multipartBody =
          `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n` +
          `--${boundary}\r\nContent-Type: application/json\r\n\r\n${payload}\r\n--${boundary}--`;

        const upUrl = fileId
          ? `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(fileId)}?uploadType=multipart`
          : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart';
        const upRes = await fetch(upUrl, {
          method: fileId ? 'PATCH' : 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': `multipart/related; boundary=${boundary}`,
          },
          body: multipartBody,
        });
        const upData = await upRes.json();
        if (!upRes.ok) throw new Error(upData.error?.message || 'Google Drive 上傳失敗');

        gd.fileId = upData.id || fileId;
        gd.lastSync = Date.now();
        saveExtCloud();
        if (!silent) B.showToast('已完成 Google Drive 雲端雙向備份！', '☁️');
      } catch (err) {
        if (!silent) B.showToast(err.message || 'Google Drive 備份失敗', '❌');
      } finally {
        isSyncing = false;
        refreshUI();
      }
    }

    function scheduleAutoBackup() {
      const gd = extCloud.gdrive;
      if (!gd.connected || gd.autoBackup === false) return;
      clearTimeout(autoBackupTimer);
      autoBackupTimer = setTimeout(() => {
        performGoogleDriveSync({ silent: true });
      }, 4000);
    }

    // One-Click Google Sign-In Dispatcher
    async function handleOneClickGoogleSignIn() {
      const cfg = B.getCloudConfig();

      // Priority 1: Server-side Permanent OAuth (zero Client ID needed on client!)
      if (serverOAuthReady && cfg.token && cfg.serverUrl) {
        try {
          const res = await fetch(`${cfg.serverUrl}/api/gdrive/auth-url`, {
            headers: { Authorization: `Bearer ${cfg.token}` },
          });
          const data = await res.json();
          if (!res.ok || !data.authUrl) throw new Error(data.error || '無法取得 Google 授權網址');
          window.open(data.authUrl, 'luminote_gdrive_oauth', 'width=520,height=640');
          B.showToast('請在新視窗完成 Google 登入授權…', '☁️');
          return;
        } catch (err) {
          return B.showToast(err.message, '❌');
        }
      }

      const clientId = (document.getElementById('gdClientIdInput')?.value || extCloud.gdrive.clientId || '').trim();
      const clientSecret = (document.getElementById('gdClientSecretInput')?.value || extCloud.gdrive.clientSecret || '').trim();

      if (!clientId) {
        const details = document.getElementById('gdClientConfigDetails');
        if (details) details.open = true;
        document.getElementById('gdClientIdInput')?.focus();
        return B.showToast('免伺服器模式首次使用，請先貼上一次 Google OAuth Client ID', '⚙️');
      }

      extCloud.gdrive.clientId = clientId;
      extCloud.gdrive.clientSecret = clientSecret;
      saveExtCloud();

      // Priority 2: Android APK Native PKCE Loopback OAuth (Permanent refresh_token!)
      if (isAndroidNativeOAuth()) {
        window.AndroidNative.startGoogleLogin(clientId, clientSecret);
        B.showToast('已開啟安全瀏覽器登入 Google，完成後將自動返回…', '📱');
        return;
      }

      // Priority 3: Web Google Identity Services Popup + Silent Auto-Refresh
      try {
        const resp = await requestGisToken(clientId, { silent: false });
        const info = await fetchGoogleUserInfo(resp.access_token);
        extCloud.gdrive = {
          ...extCloud.gdrive,
          connected: true,
          mode: 'gis',
          email: info.email || '',
          name: info.name || '',
          accessToken: resp.access_token,
          expiresAt: Date.now() + (Number(resp.expires_in || 3600) - 120) * 1000,
          autoBackup: true,
        };
        saveExtCloud();
        refreshUI();
        B.showToast(`已登入 ${info.email || 'Google 帳號'}！開始首次備份…`, '☁️');
        await performGoogleDriveSync({ silent: false });
      } catch (err) {
        B.showToast(err.message || 'Google 登入失敗', '❌');
      }
    }

    // Callback invoked by Android MainActivity after native PKCE OAuth completes
    window.__onAndroidGoogleAuth = async (rawJson) => {
      try {
        const res = typeof rawJson === 'string' ? JSON.parse(rawJson) : rawJson;
        if (!res.ok) {
          B.showToast(res.error || 'Google 登入未完成', '⚠️');
          return;
        }
        extCloud.gdrive = {
          ...extCloud.gdrive,
          connected: true,
          mode: 'android',
          email: res.email || '',
          name: res.name || '',
          accessToken: res.accessToken || '',
          expiresAt: res.expiresAt || (Date.now() + 3000 * 1000),
          autoBackup: true,
        };
        saveExtCloud();
        refreshUI();
        B.showToast(`已登入 ${res.email || 'Google'}，永久自動持續備份已啟動！`, '☁️');
        await performGoogleDriveSync({ silent: false });
      } catch (err) {
        B.showToast(`Google 登入回傳解析失敗：${err.message}`, '❌');
      }
    };

    // Callback from Server OAuth Popup
    window.addEventListener('message', async (ev) => {
      if (ev.data?.type === 'luminote-gdrive-connected' && ev.data.ok) {
        await checkServerGDriveStatus();
        if (extCloud.gdrive.connected) {
          B.showToast('Google Drive 永久自動備份已啟用！', '☁️');
          await performGoogleDriveSync({ silent: false });
        }
      }
    });

    async function checkServerGDriveStatus() {
      const cfg = B.getCloudConfig();
      if (!cfg.serverUrl) return;
      try {
        const headers = cfg.token ? { Authorization: `Bearer ${cfg.token}` } : {};
        const res = await fetch(`${cfg.serverUrl}/api/gdrive/status`, { headers });
        if (!res.ok) return;
        const data = await res.json();
        serverOAuthReady = Boolean(data.serverConfigured);
        if (data.connected) {
          extCloud.gdrive = {
            ...extCloud.gdrive,
            connected: true,
            mode: 'server',
            email: data.email || extCloud.gdrive.email,
            name: data.name || extCloud.gdrive.name,
            folderId: data.folderId || extCloud.gdrive.folderId,
            fileId: data.fileId || extCloud.gdrive.fileId,
            lastSync: data.updatedAt || extCloud.gdrive.lastSync,
          };
          saveExtCloud();
        }
        refreshUI();
      } catch {}
    }

    // Restore Android native persisted Google session on app startup
    if (isAndroidNativeOAuth()) {
      try {
        const st = JSON.parse(window.AndroidNative.getGoogleAuthStatus() || '{}');
        if (st.connected) {
          extCloud.gdrive = {
            ...extCloud.gdrive,
            connected: true,
            mode: 'android',
            email: st.email || extCloud.gdrive.email,
            name: st.name || extCloud.gdrive.name,
          };
          saveExtCloud();
        }
      } catch {}
    }

    // Bind UI Controls
    document.getElementById('gdGoogleSignInBtn')?.addEventListener('click', handleOneClickGoogleSignIn);
    document.getElementById('gdSaveClientBtn')?.addEventListener('click', () => {
      extCloud.gdrive.clientId = (document.getElementById('gdClientIdInput')?.value || '').trim();
      extCloud.gdrive.clientSecret = (document.getElementById('gdClientSecretInput')?.value || '').trim();
      saveExtCloud();
      B.showToast('已儲存 Google OAuth 設定，現在點擊上方登入即可！', '💾');
    });
    document.getElementById('gdSyncNowBtn')?.addEventListener('click', () => performGoogleDriveSync({ silent: false }));
    document.getElementById('gdAutoBackupToggle')?.addEventListener('change', (e) => {
      extCloud.gdrive.autoBackup = e.target.checked;
      saveExtCloud();
      refreshUI();
      B.showToast(e.target.checked ? '已開啟 Google Drive 持續自動備份' : '已暫停自動備份（仍可手動同步）', '☁️');
    });
    document.getElementById('gdDisconnectBtn')?.addEventListener('click', async () => {
      if (extCloud.gdrive.mode === 'server') {
        const cfg = B.getCloudConfig();
        if (cfg.token && cfg.serverUrl) {
          await fetch(`${cfg.serverUrl}/api/gdrive/disconnect`, { method: 'DELETE', headers: { Authorization: `Bearer ${cfg.token}` } }).catch(() => {});
        }
      } else if (extCloud.gdrive.mode === 'android' && isAndroidNativeOAuth()) {
        window.AndroidNative.signOutGoogle();
      }
      extCloud.gdrive = {
        ...extCloud.gdrive,
        connected: false,
        mode: '',
        email: '',
        name: '',
        accessToken: '',
        expiresAt: 0,
      };
      saveExtCloud();
      refreshUI();
      B.renderCloudStatus();
      B.showToast('已中斷 Google Drive 連結（本機與雲端已有筆記皆安全保留）', '👋');
    });

    // Legacy Advanced Manual Token Fallback
    document.getElementById('gdPushBtn')?.addEventListener('click', async () => {
      const tk = (document.getElementById('gdAccessTokenInput')?.value || '').trim();
      if (!tk) return B.showToast('請輸入 Access Token', '⚠️');
      extCloud.gdrive = { ...extCloud.gdrive, connected: true, mode: 'manual', accessToken: tk, expiresAt: Date.now() + 3300 * 1000 };
      saveExtCloud();
      await performGoogleDriveSync({ silent: false });
    });
    document.getElementById('gdPullBtn')?.addEventListener('click', async () => {
      const tk = (document.getElementById('gdAccessTokenInput')?.value || '').trim();
      if (!tk) return B.showToast('請輸入 Access Token', '⚠️');
      extCloud.gdrive = { ...extCloud.gdrive, connected: true, mode: 'manual', accessToken: tk, expiresAt: Date.now() + 3300 * 1000 };
      saveExtCloud();
      await performGoogleDriveSync({ silent: false });
    });

    // Continuous Background Auto-Backup Event Listeners
    window.addEventListener('luminote:changed', scheduleAutoBackup);
    window.addEventListener('online', () => {
      if (extCloud.gdrive.connected && extCloud.gdrive.autoBackup !== false) {
        performGoogleDriveSync({ silent: true });
      }
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && extCloud.gdrive.connected && extCloud.gdrive.autoBackup !== false) {
        if (Date.now() - (extCloud.gdrive.lastSync || 0) > 60000) {
          performGoogleDriveSync({ silent: true });
        }
      }
    });
    setInterval(() => {
      if (extCloud.gdrive.connected && extCloud.gdrive.autoBackup !== false) {
        performGoogleDriveSync({ silent: true });
      }
    }, 5 * 60 * 1000);

    // Initial check & startup background sync
    checkServerGDriveStatus().then(() => {
      refreshUI();
      if (extCloud.gdrive.connected && extCloud.gdrive.autoBackup !== false) {
        setTimeout(() => performGoogleDriveSync({ silent: true }), 1500);
      }
    });
  }

  function updateSidebarCloudBadge(title, sub) {
    const t = document.getElementById('cloudStatusTitle');
    const s = document.getElementById('cloudStatusSub');
    const d = document.getElementById('cloudStatusDot');
    if (t) t.textContent = title;
    if (s) s.textContent = sub;
    if (d) d.className = 'cloud-dot';
  }

  // =========================================================================
  // 3. Voice-to-Text Dictation (Web Speech API)
  // =========================================================================
  function setupVoiceDictation(B) {
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    const voiceBtn = document.getElementById('voiceNoteBtn');
    const banner = document.getElementById('voiceBanner');
    const interimEl = document.getElementById('voiceInterimText');
    const langSel = document.getElementById('voiceLangSelect');
    const stopBtn = document.getElementById('voiceStopBtn');
    if (!voiceBtn || !banner) return;

    let recognition = null;
    let isListening = false;

    function stopListening() {
      isListening = false;
      if (recognition) {
        try { recognition.stop(); } catch {}
        recognition = null;
      }
      banner.style.display = 'none';
      voiceBtn.classList.remove('active');
    }

    function startListening() {
      const note = B.getActiveNote();
      if (!note) return B.showToast('請先選擇或建立一則筆記', '🎙️');
      if (B.isLockedHidden(note)) return B.showToast('請先解鎖筆記再使用語音輸入', '🔒');
      if (!SpeechRec) {
        return B.showToast('目前瀏覽器不支援 Web Speech 語音辨識，建議使用 Chrome / Safari / Edge', '⚠️');
      }

      recognition = new SpeechRec();
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.lang = langSel ? langSel.value : 'zh-TW';

      recognition.onstart = () => {
        isListening = true;
        banner.style.display = 'flex';
        voiceBtn.classList.add('active');
        interimEl.textContent = '請開始說話…';
      };

      recognition.onresult = (event) => {
        const curNote = B.getActiveNote();
        if (!curNote) return;
        const target = B.getActiveData(curNote);
        let interim = '';
        let finalStr = '';

        for (let i = event.resultIndex; i < event.results.length; i++) {
          const t = event.results[i][0].transcript;
          if (event.results[i].isFinal) finalStr += t;
          else interim += t;
        }

        if (interim) interimEl.textContent = `即時辨識：${interim}`;

        if (finalStr.trim()) {
          interimEl.textContent = `已輸入：${finalStr.trim()}`;
          if (curNote.type === 'checklist') {
            const parts = finalStr.split(/[、，,。\n]+/).map((s) => s.trim()).filter(Boolean);
            target.checklist = target.checklist || [];
            parts.forEach((txt) => target.checklist.unshift({ id: B.uid('chk'), text: txt, done: false }));
            B.markNoteDirty(curNote, { createVersion: true });
            B.renderEditor();
          } else {
            const rich = document.getElementById('noteRichtext');
            const p = document.createElement('p');
            p.textContent = finalStr.trim();
            rich.appendChild(p);
            target.contentHtml = rich.innerHTML;
            target.plainText = B.stripHtml(target.contentHtml);
            B.markNoteDirty(curNote, { createVersion: true });
          }
        }
      };

      recognition.onerror = (e) => {
        if (e.error !== 'no-speech') {
          B.showToast(`語音辨識中斷：${e.error}`, '⚠️');
          stopListening();
        }
      };

      recognition.onend = () => {
        if (isListening) {
          try { recognition.start(); } catch { stopListening(); }
        }
      };

      try {
        recognition.start();
      } catch {
        B.showToast('無法啟動麥克風，請確認瀏覽器麥克風權限', '⚠️');
      }
    }

    voiceBtn.addEventListener('click', () => (isListening ? stopListening() : startListening()));
    stopBtn?.addEventListener('click', stopListening);
    langSel?.addEventListener('change', () => {
      if (isListening) { stopListening(); startListening(); }
    });
  }

  // =========================================================================
  // 4. iOS Document Scanner (Real-time Canvas Filter Engine)
  // =========================================================================
  function setupDocumentScanner(B) {
    const openBtns = [document.getElementById('openScannerBtn'), document.getElementById('openScannerMenuBtn')];
    const pickBtn = document.getElementById('scanPickFileBtn');
    const fileInput = document.getElementById('scanFileInput');
    const canvas = document.getElementById('scanCanvas');
    const emptyHint = document.getElementById('scanEmptyHint');
    const insertBtn = document.getElementById('scanInsertBtn');
    const contrastInput = document.getElementById('scanContrastRange');
    const brightInput = document.getElementById('scanBrightnessRange');
    const rotateBtn = document.getElementById('scanRotateBtn');
    if (!canvas) return;

    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    let loadedImg = null;
    let filterMode = 'bw';
    let rotation = 0;

    function renderScan() {
      if (!loadedImg) return;
      const maxDim = 1200;
      const scale = Math.min(1, maxDim / Math.max(loadedImg.width, loadedImg.height));
      const w = Math.round(loadedImg.width * scale);
      const h = Math.round(loadedImg.height * scale);
      const swap = rotation % 180 !== 0;
      canvas.width = swap ? h : w;
      canvas.height = swap ? w : h;

      ctx.save();
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.translate(canvas.width / 2, canvas.height / 2);
      ctx.rotate((rotation * Math.PI) / 180);
      ctx.drawImage(loadedImg, -w / 2, -h / 2, w, h);
      ctx.restore();

      const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const d = imgData.data;
      const contrast = Number(contrastInput?.value || 145) / 100;
      const bright = Number(brightInput?.value || 12);

      for (let i = 0; i < d.length; i += 4) {
        let r = d[i], g = d[i + 1], b = d[i + 2];
        r = (r - 128) * contrast + 128 + bright;
        g = (g - 128) * contrast + 128 + bright;
        b = (b - 128) * contrast + 128 + bright;

        if (filterMode === 'bw') {
          const lum = 0.299 * r + 0.587 * g + 0.114 * b;
          const v = lum > 152 ? 255 : lum < 92 ? 15 : (lum - 92) * 4;
          r = g = b = v;
        } else if (filterMode === 'gray') {
          const lum = 0.299 * r + 0.587 * g + 0.114 * b;
          r = g = b = lum > 225 ? 255 : lum;
        } else if (filterMode === 'whiteboard') {
          const lum = 0.299 * r + 0.587 * g + 0.114 * b;
          if (lum > 185) { r = 255; g = 255; b = 255; }
        }

        d[i] = Math.max(0, Math.min(255, r));
        d[i + 1] = Math.max(0, Math.min(255, g));
        d[i + 2] = Math.max(0, Math.min(255, b));
      }
      ctx.putImageData(imgData, 0, 0);
      canvas.style.display = 'block';
      emptyHint.style.display = 'none';
      insertBtn.disabled = false;
    }

    openBtns.forEach((btn) => btn?.addEventListener('click', () => {
      document.querySelectorAll('.popover-menu.open').forEach((p) => p.classList.remove('open'));
      B.openModal('scannerModal');
    }));

    pickBtn?.addEventListener('click', () => fileInput.click());
    fileInput?.addEventListener('change', (e) => {
      const f = e.target.files[0];
      if (!f) return;
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = () => { loadedImg = img; rotation = 0; renderScan(); };
        img.src = reader.result;
      };
      reader.readAsDataURL(f);
      e.target.value = '';
    });

    document.querySelectorAll('.scan-filter-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        filterMode = btn.dataset.scanFilter;
        document.querySelectorAll('.scan-filter-btn').forEach((b) => {
          b.classList.toggle('btn-primary', b === btn);
          b.classList.toggle('btn-secondary', b !== btn);
        });
        renderScan();
      });
    });

    contrastInput?.addEventListener('input', renderScan);
    brightInput?.addEventListener('input', renderScan);
    rotateBtn?.addEventListener('click', () => { rotation = (rotation + 90) % 360; renderScan(); });

    insertBtn?.addEventListener('click', () => {
      const note = B.getActiveNote();
      if (!note || !loadedImg) return;
      const target = B.getActiveData(note);
      target.attachments = target.attachments || [];
      target.attachments.push({
        id: B.uid('scan'),
        name: `文件掃描_${new Date().toISOString().slice(11, 19).replace(/:/g, '')}.jpg`,
        dataUrl: canvas.toDataURL('image/jpeg', 0.86),
      });
      B.markNoteDirty(note, { createVersion: true });
      B.renderAttachmentsUI(target.attachments);
      B.closeModal('scannerModal');
      B.showToast('掃描文件已完成增強並插入筆記！', '📷');
    });
  }

  // =========================================================================
  // 5. PDF / Markdown / TXT Smart Importer
  // =========================================================================
  function extractReadablePdfText(arrayBuffer) {
    // Pure-JS PDF text stream extractor for uncompressed/ASCII/UTF-16BE Tj & TJ operators
    const bytes = new Uint8Array(arrayBuffer);
    let raw = '';
    for (let i = 0; i < bytes.length; i++) raw += String.fromCharCode(bytes[i]);

    const chunks = [];
    const literalRegex = /\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*Tj/g;
    let m;
    while ((m = literalRegex.exec(raw)) !== null) {
      const cleaned = m[1].replace(/\\n/g, '\n').replace(/\\r/g, '').replace(/\\([()\\])/g, '$1').trim();
      if (cleaned && /[A-Za-z0-9\u4e00-\u9fa5]/.test(cleaned)) chunks.push(cleaned);
    }
    const arrayRegex = /\[([^\]]+)\]\s*TJ/g;
    while ((m = arrayRegex.exec(raw)) !== null) {
      const inner = [];
      const partRe = /\(([^()\\]*(?:\\.[^()\\]*)*)\)/g;
      let pm;
      while ((pm = partRe.exec(m[1])) !== null) {
        inner.push(pm[1].replace(/\\([()\\])/g, '$1'));
      }
      const line = inner.join('').trim();
      if (line && /[A-Za-z0-9\u4e00-\u9fa5]/.test(line)) chunks.push(line);
    }
    return chunks.join('\n').slice(0, 12000);
  }

  function markdownToHtml(md, esc) {
    return md
      .split(/\r?\n/)
      .map((line) => {
        if (/^###\s+/.test(line)) return `<h3>${esc(line.replace(/^###\s+/, ''))}</h3>`;
        if (/^##\s+/.test(line)) return `<h2>${esc(line.replace(/^##\s+/, ''))}</h2>`;
        if (/^#\s+/.test(line)) return `<h1>${esc(line.replace(/^#\s+/, ''))}</h1>`;
        if (/^>\s+/.test(line)) return `<blockquote>${esc(line.replace(/^>\s+/, ''))}</blockquote>`;
        const formatted = esc(line)
          .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
          .replace(/`([^`]+)`/g, '<code>$1</code>');
        return formatted ? `<p>${formatted}</p>` : '';
      })
      .join('');
  }

  function setupDocAndPdfImporter(B) {
    const triggers = [document.getElementById('importDocBtn'), document.getElementById('importDocMenuBtn')];
    const input = document.getElementById('docFileInput');
    if (!input) return;

    triggers.forEach((btn) => btn?.addEventListener('click', () => {
      document.querySelectorAll('.popover-menu.open').forEach((p) => p.classList.remove('open'));
      input.click();
    }));

    input.addEventListener('change', async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const ext = file.name.split('.').pop().toLowerCase();

      try {
        if (ext === 'pdf' || file.type === 'application/pdf') {
          const buf = await file.arrayBuffer();
          const extracted = extractReadablePdfText(buf);
          B.createNote('text');
          const note = B.getActiveNote();
          note.title = `📄 ${file.name.replace(/\.pdf$/i, '')}`;
          note.color = 'blue';
          note.contentHtml = extracted
            ? `<h3>從 PDF 擷取的文字內容</h3><p>${B.escapeHtml(extracted).replace(/\n/g, '<br>')}</p><p>#PDF匯入</p>`
            : `<p>已匯入 PDF 文件 <b>${B.escapeHtml(file.name)}</b>（掃描型或壓縮型 PDF 已完整保存於下方附件區供下載檢視）。</p><p>#PDF匯入</p>`;
          note.plainText = B.stripHtml(note.contentHtml);

          if (file.size <= 3.5 * 1024 * 1024) {
            const dataUrl = await new Promise((resolve) => {
              const fr = new FileReader();
              fr.onload = () => resolve(fr.result);
              fr.readAsDataURL(file);
            });
            note.attachments = [{ id: B.uid('pdf'), name: file.name, mime: 'application/pdf', dataUrl }];
          }
          await B.markNoteDirty(note, { createVersion: true });
          B.renderAll();
          B.showToast(`已匯入 PDF「${file.name}」`, '📄');
        } else {
          const text = await file.text();
          const lines = text.split(/\r?\n/);
          const checkLines = lines.filter((l) => /^\s*-\s*\[([ xX])\]\s+/.test(l));
          if (checkLines.length >= 2 && checkLines.length >= lines.filter(Boolean).length / 2) {
            B.createNote('checklist');
            const note = B.getActiveNote();
            note.title = file.name.replace(/\.[^.]+$/, '');
            note.checklist = checkLines.map((l) => {
              const m = l.match(/^\s*-\s*\[([ xX])\]\s+(.*)$/);
              return { id: B.uid('chk'), text: m[2].trim(), done: m[1].toLowerCase() === 'x' };
            });
            await B.markNoteDirty(note, { createVersion: true });
          } else {
            B.createNote('text');
            const note = B.getActiveNote();
            note.title = file.name.replace(/\.[^.]+$/, '');
            note.contentHtml = ext === 'html' ? text : markdownToHtml(text, B.escapeHtml);
            note.plainText = B.stripHtml(note.contentHtml);
            await B.markNoteDirty(note, { createVersion: true });
          }
          B.renderAll();
          B.showToast(`已匯入文件「${file.name}」`, '📥');
        }
      } catch (err) {
        B.showToast(`文件匯入失敗：${err.message}`, '❌');
      }
      e.target.value = '';
    });
  }

  // =========================================================================
  // 6. Shareable Links (Server /s/:token + Serverless Deflate #share=...)
  // =========================================================================
  async function encodeSharePayload(obj) {
    const json = JSON.stringify(obj);
    const bytes = new TextEncoder().encode(json);
    if (typeof CompressionStream !== 'undefined') {
      const cs = new CompressionStream('deflate-raw');
      const writer = cs.writable.getWriter();
      writer.write(bytes);
      writer.close();
      const compressed = new Uint8Array(await new Response(cs.readable).arrayBuffer());
      return 'z.' + bytesToUrlB64(compressed);
    }
    return 'u.' + bytesToUrlB64(bytes);
  }

  async function decodeSharePayload(encoded) {
    const mode = encoded.slice(0, 2);
    const body = encoded.slice(2);
    const bytes = urlB64ToBytes(body);
    if (mode === 'z.' && typeof DecompressionStream !== 'undefined') {
      const ds = new DecompressionStream('deflate-raw');
      const writer = ds.writable.getWriter();
      writer.write(bytes);
      writer.close();
      const plain = await new Response(ds.readable).text();
      return JSON.parse(plain);
    }
    return JSON.parse(new TextDecoder().decode(bytes));
  }

  function bytesToUrlB64(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function urlB64ToBytes(b64) {
    const padded = b64.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64.length + 3) % 4);
    const bin = atob(padded);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function setupShareableLinks(B) {
    const shareBtn = document.getElementById('shareNoteBtn');
    const serverlessInput = document.getElementById('serverlessShareUrl');
    const copyServerlessBtn = document.getElementById('copyServerlessShareBtn');
    const serverInput = document.getElementById('serverShareUrl');
    const createServerBtn = document.getElementById('createServerShareBtn');
    const revokeServerBtn = document.getElementById('revokeServerShareBtn');
    if (!shareBtn) return;

    shareBtn.addEventListener('click', async () => {
      const note = B.getActiveNote();
      if (!note) return B.showToast('請先選擇要分享的筆記', '🔗');
      if (note.locked) return B.showToast('已加密鎖定的筆記無法公開分享，請先解除鎖定', '🔒');

      const slim = {
        title: note.title || '未命名筆記',
        type: note.type,
        color: note.color,
        paperStyle: note.paperStyle,
        contentHtml: note.contentHtml || '',
        plainText: note.plainText || '',
        checklist: note.checklist || [],
        tags: note.tags || [],
      };
      const code = await encodeSharePayload(slim);
      const base = window.location.href.split('#')[0];
      serverlessInput.value = `${base}#share=${code}`;
      serverInput.value = '';
      B.openModal('shareModal');
    });

    copyServerlessBtn?.addEventListener('click', async () => {
      if (!serverlessInput.value) return;
      try {
        await navigator.clipboard.writeText(serverlessInput.value);
        B.showToast('已複製免伺服器壓縮分享連結！', '🔗');
      } catch {
        serverlessInput.select();
        document.execCommand('copy');
        B.showToast('已複製分享連結！', '🔗');
      }
    });

    createServerBtn?.addEventListener('click', async () => {
      const note = B.getActiveNote();
      const cfg = B.getCloudConfig();
      if (!note) return;
      if (!cfg.token || !cfg.serverUrl) {
        return B.showToast('請先在左下角「雲端中心」登入 LumiNote 雲端伺服器', '☁️');
      }
      try {
        const res = await fetch(`${cfg.serverUrl}/api/notes/${encodeURIComponent(note.id)}/share`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.token}` },
          body: JSON.stringify({
            expiresInHours: Number(document.getElementById('shareExpirySelect').value || 0),
            permission: document.getElementById('sharePermSelect').value,
            snapshot: note,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || '建立分享連結失敗');
        const fullUrl = `${cfg.serverUrl}${data.sharePath}`;
        serverInput.value = fullUrl;
        try { await navigator.clipboard.writeText(fullUrl); } catch {}
        B.showToast('雲端公開分享連結已建立並複製！', '☁️');
      } catch (err) {
        B.showToast(err.message || '建立分享連結失敗', '❌');
      }
    });

    revokeServerBtn?.addEventListener('click', async () => {
      const note = B.getActiveNote();
      const cfg = B.getCloudConfig();
      if (!note || !cfg.token || !cfg.serverUrl) return B.showToast('尚未登入雲端伺服器', '⚠️');
      try {
        const res = await fetch(`${cfg.serverUrl}/api/notes/${encodeURIComponent(note.id)}/share`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${cfg.token}` },
        });
        if (!res.ok) throw new Error('撤銷失敗');
        serverInput.value = '';
        B.showToast('已撤銷雲端分享連結', '🚫');
      } catch (err) {
        B.showToast(err.message, '❌');
      }
    });
  }

  async function checkIncomingShareHash(B) {
    const hash = window.location.hash || '';
    let incoming = null;

    try {
      if (hash.startsWith('#share=')) {
        incoming = await decodeSharePayload(hash.slice('#share='.length));
      } else if (hash.startsWith('#import-share=')) {
        const token = decodeURIComponent(hash.slice('#import-share='.length));
        const res = await fetch(`/api/share/${encodeURIComponent(token)}`);
        if (res.ok) {
          const data = await res.json();
          incoming = data.note;
        }
      }
    } catch {}

    if (!incoming) return;

    const preview = document.getElementById('sharedImportPreview');
    const confirmBtn = document.getElementById('confirmSharedImportBtn');
    if (!preview || !confirmBtn) return;

    const bodyPreview = incoming.type === 'checklist'
      ? (incoming.checklist || []).map((c) => `${c.done ? '☑' : '☐'} ${c.text}`).join('\n')
      : (incoming.plainText || B.stripHtml(incoming.contentHtml || ''));

    preview.innerHTML = `
      <div style="font-size:16px;font-weight:700">${B.escapeHtml(incoming.title || '分享筆記')}</div>
      <div style="font-size:13px;color:var(--text-secondary);white-space:pre-wrap;max-height:240px;overflow-y:auto;padding:12px;border-radius:10px;background:var(--bg-app);border:1px solid var(--border-subtle)">${B.escapeHtml(bodyPreview || '（空白內容）')}</div>
    `;

    confirmBtn.onclick = async () => {
      B.createNote(incoming.type === 'checklist' ? 'checklist' : 'text');
      const note = B.getActiveNote();
      note.title = incoming.title || '分享筆記';
      note.color = incoming.color || 'yellow';
      note.paperStyle = incoming.paperStyle || 'plain';
      note.contentHtml = incoming.contentHtml || '';
      note.plainText = incoming.plainText || '';
      note.checklist = Array.isArray(incoming.checklist) ? incoming.checklist : [];
      note.tags = Array.isArray(incoming.tags) ? incoming.tags : [];
      await B.markNoteDirty(note, { createVersion: true });
      B.renderAll();
      B.closeModal('sharedImportModal');
      history.replaceState(null, '', window.location.pathname + window.location.search);
      B.showToast('已成功匯入分享筆記到你的筆記本！', '📩');
    };

    B.openModal('sharedImportModal');
  }

  if (window.LumiNoteBridge) initExtensions();
  else window.addEventListener('luminote:ready', initExtensions);
})();
