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
    gdrive: { accessToken: '', fileId: '', lastSync: 0 },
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

    setVal('gdAccessTokenInput', extCloud.gdrive.accessToken);
    setVal('gdFileIdInput', extCloud.gdrive.fileId);
    const gdStat = document.getElementById('gdStatusBox');
    if (gdStat) {
      gdStat.textContent = extCloud.gdrive.fileId
        ? `狀態：已綁定檔案 ID ${extCloud.gdrive.fileId.slice(0, 14)}…${extCloud.gdrive.lastSync ? ' · 上次同步 ' + B.formatFullDateTime(extCloud.gdrive.lastSync) : ''}`
        : '狀態：等待連線';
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
    B.persistState();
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
  // 2C. Google Drive Cloud Sync (Drive REST v3 API)
  // =========================================================================
  function setupGoogleDriveSync(B) {
    const VAULT_FILENAME = 'LumiNote-Pro-CloudVault.json';

    async function findExistingVaultFile(token) {
      const q = encodeURIComponent(`name='${VAULT_FILENAME}' and trashed=false`);
      const res = await fetch(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,modifiedTime)`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error?.message || 'Google Drive 授權無效或已過期');
      return data.files?.[0]?.id || '';
    }

    async function gdPush() {
      const token = (document.getElementById('gdAccessTokenInput')?.value || '').trim();
      let fileId = (document.getElementById('gdFileIdInput')?.value || '').trim();
      if (!token) return B.showToast('請輸入 Google OAuth Access Token', '⚠️');

      try {
        if (!fileId) fileId = await findExistingVaultFile(token);
        const payload = JSON.stringify(buildVaultSnapshot(B), null, 2);
        const metadata = { name: VAULT_FILENAME, mimeType: 'application/json' };
        const boundary = '-------luminote314159265';
        const multipartBody =
          `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n` +
          `--${boundary}\r\nContent-Type: application/json\r\n\r\n${payload}\r\n--${boundary}--`;

        const url = fileId
          ? `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(fileId)}?uploadType=multipart`
          : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart';
        const res = await fetch(url, {
          method: fileId ? 'PATCH' : 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': `multipart/related; boundary=${boundary}`,
          },
          body: multipartBody,
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error?.message || 'Google Drive 上傳失敗');

        extCloud.gdrive = { accessToken: token, fileId: data.id || fileId, lastSync: Date.now() };
        saveExtCloud();
        populateCloudInputs(B);
        updateSidebarCloudBadge('📁 Google Drive 已同步', B.formatFullDateTime(extCloud.gdrive.lastSync));
        B.showToast('已安全上傳至 Google Drive！', '☁️');
      } catch (err) {
        B.showToast(err.message || 'Google Drive 上傳失敗', '❌');
      }
    }

    async function gdPull() {
      const token = (document.getElementById('gdAccessTokenInput')?.value || '').trim();
      let fileId = (document.getElementById('gdFileIdInput')?.value || '').trim();
      if (!token) return B.showToast('請輸入 Google OAuth Access Token', '⚠️');

      try {
        if (!fileId) fileId = await findExistingVaultFile(token);
        if (!fileId) throw new Error(`在 Google Drive 找不到 ${VAULT_FILENAME}`);

        const res = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) throw new Error('無法下載 Google Drive 備份檔案');
        const remote = await res.json();
        smartMergeVault(B, remote);

        extCloud.gdrive = { accessToken: token, fileId, lastSync: Date.now() };
        saveExtCloud();
        populateCloudInputs(B);
        updateSidebarCloudBadge('📁 Google Drive 已同步', B.formatFullDateTime(extCloud.gdrive.lastSync));
        B.showToast(`已從 Google Drive 還原 ${(remote.notes || []).length} 則筆記！`, '☁️');
      } catch (err) {
        B.showToast(err.message || 'Google Drive 還原失敗', '❌');
      }
    }

    document.getElementById('gdPushBtn')?.addEventListener('click', gdPush);
    document.getElementById('gdPullBtn')?.addEventListener('click', gdPull);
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
