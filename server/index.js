'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { URL } = require('node:url');
const { createDatabase } = require('./db');
const { hashPassword, verifyPassword, signToken, verifyToken } = require('./auth');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const MAX_BODY_BYTES = 15 * 1024 * 1024; // 15 MB for images/sketches

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('Payload too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('Invalid JSON payload'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function rowToNote(row) {
  return {
    id: row.id,
    folderId: row.folder_id,
    type: row.type,
    title: row.title,
    contentHtml: row.content_html,
    plainText: row.plain_text,
    checklist: safeJsonParse(row.checklist_json, []),
    color: row.color,
    paperStyle: row.paper_style,
    pinned: Boolean(row.pinned),
    archived: Boolean(row.archived),
    trashed: Boolean(row.trashed),
    trashedAt: row.trashed_at,
    locked: Boolean(row.locked),
    encryptedPayload: row.encrypted_payload,
    reminderAt: row.reminder_at,
    reminderRepeat: row.reminder_repeat || 'none',
    tags: safeJsonParse(row.tags_json, []),
    attachments: safeJsonParse(row.attachments_json, []),
    version: row.version,
    deleted: Boolean(row.deleted),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function rowToFolder(row) {
  return {
    id: row.id,
    name: row.name,
    icon: row.icon,
    color: row.color,
    sortOrder: row.sort_order,
    deleted: Boolean(row.deleted),
    updatedAt: row.updated_at,
  };
}

function safeJsonParse(raw, fallback) {
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function createDefaultFolders(db, userId, now) {
  const defaults = [
    { id: 'folder-personal', name: '個人筆記', icon: '📝', color: '#E5A900', sortOrder: 0 },
    { id: 'folder-work', name: '工作專案', icon: '💼', color: '#3B82F6', sortOrder: 1 },
    { id: 'folder-shopping', name: '生活清單', icon: '🛒', color: '#10B981', sortOrder: 2 },
    { id: 'folder-ideas', name: '靈感收藏', icon: '💡', color: '#F97316', sortOrder: 3 },
  ];
  const stmt = db.prepare(`
    INSERT OR IGNORE INTO folders (id, user_id, name, icon, color, sort_order, deleted, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 0, ?)
  `);
  for (const f of defaults) {
    stmt.run(f.id, userId, f.name, f.icon, f.color, f.sortOrder, now);
  }
}

function saveNoteVersion(db, userId, noteObj) {
  const snapshotId = `ver-${crypto.randomUUID()}`;
  const now = Date.now();
  db.prepare(`
    INSERT INTO note_versions (id, note_id, user_id, version, title, snapshot_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(snapshotId, noteObj.id, userId, noteObj.version, noteObj.title || '未命名筆記', JSON.stringify(noteObj), now);

  // Keep latest 50 versions per note
  db.prepare(`
    DELETE FROM note_versions
    WHERE user_id = ? AND note_id = ? AND id NOT IN (
      SELECT id FROM note_versions
      WHERE user_id = ? AND note_id = ?
      ORDER BY created_at DESC
      LIMIT 50
    )
  `).run(userId, noteObj.id, userId, noteObj.id);
}

function createAppServer(options = {}) {
  const db = createDatabase(options.dbPath);

  function authenticate(req) {
    const authHeader = req.headers.authorization || '';
    if (!authHeader.startsWith('Bearer ')) return null;
    const token = authHeader.slice(7).trim();
    const payload = verifyToken(token);
    if (!payload || !payload.userId) return null;
    const user = db.prepare('SELECT id, email, name, master_lock_verifier, created_at FROM users WHERE id = ?').get(payload.userId);
    return user || null;
  }

  const server = http.createServer(async (req, res) => {
    try {
      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Headers': 'Content-Type, Authorization',
          'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
        });
        res.end();
        return;
      }

      const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      const pathname = urlObj.pathname;

      // Health check
      if (req.method === 'GET' && pathname === '/api/health') {
        return sendJson(res, 200, { status: 'ok', service: 'LumiNote Pro Cloud Sync', timestamp: Date.now() });
      }

      // Auth: Register
      if (req.method === 'POST' && pathname === '/api/auth/register') {
        const body = await readJsonBody(req);
        const email = String(body.email || '').trim().toLowerCase();
        const password = String(body.password || '');
        const name = String(body.name || email.split('@')[0] || '雲端使用者').trim();

        if (!email || !email.includes('@')) {
          return sendJson(res, 400, { error: '請輸入有效的電子郵件地址' });
        }
        if (password.length < 6) {
          return sendJson(res, 400, { error: '密碼長度至少需要 6 個字元' });
        }

        const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
        if (existing) {
          return sendJson(res, 409, { error: '此電子郵件已註冊，請直接登入' });
        }

        const userId = `usr-${crypto.randomUUID()}`;
        const now = Date.now();
        const { hash, salt } = hashPassword(password);
        db.prepare(`
          INSERT INTO users (id, email, name, password_hash, salt, created_at)
          VALUES (?, ?, ?, ?, ?, ?)
        `).run(userId, email, name, hash, salt, now);

        createDefaultFolders(db, userId, now);

        const token = signToken({ userId, email });
        return sendJson(res, 201, {
          token,
          user: { id: userId, email, name, createdAt: now },
        });
      }

      // Auth: Login
      if (req.method === 'POST' && pathname === '/api/auth/login') {
        const body = await readJsonBody(req);
        const email = String(body.email || '').trim().toLowerCase();
        const password = String(body.password || '');

        const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
        if (!user || !verifyPassword(password, user.salt, user.password_hash)) {
          return sendJson(res, 401, { error: '帳號或密碼錯誤' });
        }

        const token = signToken({ userId: user.id, email: user.email });
        return sendJson(res, 200, {
          token,
          user: {
            id: user.id,
            email: user.email,
            name: user.name,
            masterLockVerifier: user.master_lock_verifier,
            createdAt: user.created_at,
          },
        });
      }

      // Auth: Current user
      if (req.method === 'GET' && pathname === '/api/auth/me') {
        const user = authenticate(req);
        if (!user) return sendJson(res, 401, { error: '未登入或連線階段已過期' });
        return sendJson(res, 200, {
          user: {
            id: user.id,
            email: user.email,
            name: user.name,
            masterLockVerifier: user.master_lock_verifier,
            createdAt: user.created_at,
          },
        });
      }

      // Bidirectional Cloud Delta Sync
      if (req.method === 'POST' && pathname === '/api/sync') {
        const user = authenticate(req);
        if (!user) return sendJson(res, 401, { error: '未授權的同步請求' });

        const body = await readJsonBody(req);
        const lastSyncedAt = Number(body.lastSyncedAt || 0);
        const incomingFolders = Array.isArray(body.folders) ? body.folders : [];
        const incomingNotes = Array.isArray(body.notes) ? body.notes : [];
        const syncTime = Date.now();
        const conflicts = [];

        if (typeof body.masterLockVerifier === 'string' && body.masterLockVerifier) {
          db.prepare('UPDATE users SET master_lock_verifier = ? WHERE id = ?').run(body.masterLockVerifier, user.id);
        }

        const upsertFolderStmt = db.prepare(`
          INSERT INTO folders (id, user_id, name, icon, color, sort_order, deleted, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            name = excluded.name,
            icon = excluded.icon,
            color = excluded.color,
            sort_order = excluded.sort_order,
            deleted = excluded.deleted,
            updated_at = excluded.updated_at
          WHERE excluded.updated_at >= folders.updated_at
        `);

        for (const f of incomingFolders) {
          if (!f || !f.id) continue;
          upsertFolderStmt.run(
            String(f.id),
            user.id,
            String(f.name || '資料夾'),
            String(f.icon || '📁'),
            String(f.color || '#E5A900'),
            Number(f.sortOrder || 0),
            f.deleted ? 1 : 0,
            Math.max(Number(f.updatedAt || syncTime), syncTime)
          );
        }

        const selectNoteStmt = db.prepare('SELECT * FROM notes WHERE id = ? AND user_id = ?');
        const upsertNoteStmt = db.prepare(`
          INSERT INTO notes (
            id, user_id, folder_id, type, title, content_html, plain_text,
            checklist_json, color, paper_style, pinned, archived, trashed, trashed_at,
            locked, encrypted_payload, reminder_at, reminder_repeat,
            tags_json, attachments_json, version, deleted, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            folder_id = excluded.folder_id,
            type = excluded.type,
            title = excluded.title,
            content_html = excluded.content_html,
            plain_text = excluded.plain_text,
            checklist_json = excluded.checklist_json,
            color = excluded.color,
            paper_style = excluded.paper_style,
            pinned = excluded.pinned,
            archived = excluded.archived,
            trashed = excluded.trashed,
            trashed_at = excluded.trashed_at,
            locked = excluded.locked,
            encrypted_payload = excluded.encrypted_payload,
            reminder_at = excluded.reminder_at,
            reminder_repeat = excluded.reminder_repeat,
            tags_json = excluded.tags_json,
            attachments_json = excluded.attachments_json,
            version = excluded.version,
            deleted = excluded.deleted,
            updated_at = excluded.updated_at
        `);

        for (const n of incomingNotes) {
          if (!n || !n.id) continue;
          const existingRow = selectNoteStmt.get(String(n.id), user.id);
          const clientBaseVersion = Number(n.baseVersion ?? n.version ?? 0);

          if (existingRow) {
            const existingNote = rowToNote(existingRow);
            const contentChanged =
              existingNote.title !== (n.title || '') ||
              existingNote.contentHtml !== (n.contentHtml || '') ||
              JSON.stringify(existingNote.checklist) !== JSON.stringify(n.checklist || []) ||
              existingNote.encryptedPayload !== (n.encryptedPayload || null);

            // Detect concurrent edit conflict from another device
            if (existingRow.version > clientBaseVersion && contentChanged) {
              const conflictId = `note-conflict-${crypto.randomUUID().slice(0, 8)}`;
              const conflictTitle = `${existingNote.title || '未命名筆記'} (同步衝突副本)`;
              upsertNoteStmt.run(
                conflictId,
                user.id,
                existingNote.folderId,
                existingNote.type,
                conflictTitle,
                existingNote.contentHtml,
                existingNote.plainText,
                JSON.stringify(existingNote.checklist),
                existingNote.color,
                existingNote.paperStyle,
                0,
                0,
                0,
                null,
                existingNote.locked ? 1 : 0,
                existingNote.encryptedPayload,
                existingNote.reminderAt,
                existingNote.reminderRepeat,
                JSON.stringify(existingNote.tags),
                JSON.stringify(existingNote.attachments),
                1,
                0,
                syncTime,
                syncTime
              );
              conflicts.push({ originalId: existingNote.id, conflictCopyId: conflictId });
            }

            if (contentChanged) {
              saveNoteVersion(db, user.id, existingNote);
            }
          }

          const nextVersion = existingRow ? existingRow.version + 1 : Math.max(1, Number(n.version || 1));
          const updatedAt = Math.max(Number(n.updatedAt || syncTime), syncTime);
          const createdAt = Number(n.createdAt || syncTime);

          upsertNoteStmt.run(
            String(n.id),
            user.id,
            String(n.folderId || 'folder-personal'),
            n.type === 'checklist' ? 'checklist' : 'text',
            String(n.title || ''),
            String(n.contentHtml || ''),
            String(n.plainText || ''),
            JSON.stringify(Array.isArray(n.checklist) ? n.checklist : []),
            String(n.color || 'yellow'),
            String(n.paperStyle || 'plain'),
            n.pinned ? 1 : 0,
            n.archived ? 1 : 0,
            n.trashed ? 1 : 0,
            n.trashedAt ? Number(n.trashedAt) : null,
            n.locked ? 1 : 0,
            n.encryptedPayload ? String(n.encryptedPayload) : null,
            n.reminderAt ? Number(n.reminderAt) : null,
            String(n.reminderRepeat || 'none'),
            JSON.stringify(Array.isArray(n.tags) ? n.tags : []),
            JSON.stringify(Array.isArray(n.attachments) ? n.attachments : []),
            nextVersion,
            n.deleted ? 1 : 0,
            createdAt,
            updatedAt
          );
        }

        // Fetch server updates since lastSyncedAt (or all if first sync)
        const serverFolders = db
          .prepare('SELECT * FROM folders WHERE user_id = ? AND updated_at > ? ORDER BY sort_order ASC')
          .all(user.id, lastSyncedAt)
          .map(rowToFolder);

        const serverNotes = db
          .prepare('SELECT * FROM notes WHERE user_id = ? AND updated_at > ? ORDER BY updated_at DESC')
          .all(user.id, lastSyncedAt)
          .map(rowToNote);

        return sendJson(res, 200, {
          syncedAt: syncTime,
          folders: serverFolders,
          notes: serverNotes,
          conflicts,
          stats: {
            totalNotes: db.prepare('SELECT COUNT(*) AS c FROM notes WHERE user_id = ? AND deleted = 0').get(user.id).c,
          },
        });
      }

      // Note version history list
      const versionsMatch = pathname.match(/^\/api\/notes\/([^/]+)\/versions$/);
      if (req.method === 'GET' && versionsMatch) {
        const user = authenticate(req);
        if (!user) return sendJson(res, 401, { error: '未授權' });
        const noteId = decodeURIComponent(versionsMatch[1]);
        const rows = db
          .prepare('SELECT id, note_id, version, title, snapshot_json, created_at FROM note_versions WHERE user_id = ? AND note_id = ? ORDER BY created_at DESC LIMIT 50')
          .all(user.id, noteId);
        return sendJson(res, 200, {
          versions: rows.map((r) => ({
            id: r.id,
            noteId: r.note_id,
            version: r.version,
            title: r.title,
            snapshot: safeJsonParse(r.snapshot_json, null),
            createdAt: r.created_at,
          })),
        });
      }

      // Restore note version
      const restoreMatch = pathname.match(/^\/api\/notes\/([^/]+)\/restore\/([^/]+)$/);
      if (req.method === 'POST' && restoreMatch) {
        const user = authenticate(req);
        if (!user) return sendJson(res, 401, { error: '未授權' });
        const noteId = decodeURIComponent(restoreMatch[1]);
        const versionId = decodeURIComponent(restoreMatch[2]);

        const verRow = db
          .prepare('SELECT * FROM note_versions WHERE id = ? AND note_id = ? AND user_id = ?')
          .get(versionId, noteId, user.id);
        if (!verRow) return sendJson(res, 404, { error: '找不到指定的歷史版本' });

        const snap = safeJsonParse(verRow.snapshot_json, null);
        if (!snap) return sendJson(res, 500, { error: '歷史版本資料損毀' });

        const currentRow = db.prepare('SELECT * FROM notes WHERE id = ? AND user_id = ?').get(noteId, user.id);
        const now = Date.now();
        if (currentRow) {
          saveNoteVersion(db, user.id, rowToNote(currentRow));
        }

        const nextVer = currentRow ? currentRow.version + 1 : snap.version + 1;
        db.prepare(`
          UPDATE notes SET
            title = ?, content_html = ?, plain_text = ?, checklist_json = ?,
            color = ?, paper_style = ?, tags_json = ?, attachments_json = ?,
            version = ?, updated_at = ?
          WHERE id = ? AND user_id = ?
        `).run(
          snap.title || '',
          snap.contentHtml || '',
          snap.plainText || '',
          JSON.stringify(snap.checklist || []),
          snap.color || 'yellow',
          snap.paperStyle || 'plain',
          JSON.stringify(snap.tags || []),
          JSON.stringify(snap.attachments || []),
          nextVer,
          now,
          noteId,
          user.id
        );

        const updated = db.prepare('SELECT * FROM notes WHERE id = ? AND user_id = ?').get(noteId, user.id);
        return sendJson(res, 200, { note: rowToNote(updated) });
      }

      // Full Cloud Backup Export
      if (req.method === 'GET' && pathname === '/api/backup') {
        const user = authenticate(req);
        if (!user) return sendJson(res, 401, { error: '未授權' });
        const folders = db.prepare('SELECT * FROM folders WHERE user_id = ? AND deleted = 0 ORDER BY sort_order ASC').all(user.id).map(rowToFolder);
        const notes = db.prepare('SELECT * FROM notes WHERE user_id = ? AND deleted = 0 ORDER BY updated_at DESC').all(user.id).map(rowToNote);
        return sendJson(res, 200, {
          schema: 'luminote-backup-v1',
          exportedAt: Date.now(),
          user: { email: user.email, name: user.name },
          folders,
          notes,
        });
      }

      // Full Cloud Backup Import
      if (req.method === 'POST' && pathname === '/api/backup/import') {
        const user = authenticate(req);
        if (!user) return sendJson(res, 401, { error: '未授權' });
        const body = await readJsonBody(req);
        if (!Array.isArray(body.notes)) {
          return sendJson(res, 400, { error: '無效的備份檔格式' });
        }
        const now = Date.now();
        let importedFolders = 0;
        let importedNotes = 0;

        if (Array.isArray(body.folders)) {
          const fStmt = db.prepare(`
            INSERT OR REPLACE INTO folders (id, user_id, name, icon, color, sort_order, deleted, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, 0, ?)
          `);
          for (const f of body.folders) {
            if (!f || !f.id) continue;
            fStmt.run(String(f.id), user.id, String(f.name || '資料夾'), String(f.icon || '📁'), String(f.color || '#E5A900'), Number(f.sortOrder || 0), now);
            importedFolders++;
          }
        }

        const nStmt = db.prepare(`
          INSERT OR REPLACE INTO notes (
            id, user_id, folder_id, type, title, content_html, plain_text,
            checklist_json, color, paper_style, pinned, archived, trashed, trashed_at,
            locked, encrypted_payload, reminder_at, reminder_repeat,
            tags_json, attachments_json, version, deleted, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
        `);
        for (const n of body.notes) {
          if (!n || !n.id) continue;
          nStmt.run(
            String(n.id),
            user.id,
            String(n.folderId || 'folder-personal'),
            n.type === 'checklist' ? 'checklist' : 'text',
            String(n.title || ''),
            String(n.contentHtml || ''),
            String(n.plainText || ''),
            JSON.stringify(Array.isArray(n.checklist) ? n.checklist : []),
            String(n.color || 'yellow'),
            String(n.paperStyle || 'plain'),
            n.pinned ? 1 : 0,
            n.archived ? 1 : 0,
            n.trashed ? 1 : 0,
            n.trashedAt ? Number(n.trashedAt) : null,
            n.locked ? 1 : 0,
            n.encryptedPayload || null,
            n.reminderAt ? Number(n.reminderAt) : null,
            String(n.reminderRepeat || 'none'),
            JSON.stringify(Array.isArray(n.tags) ? n.tags : []),
            JSON.stringify(Array.isArray(n.attachments) ? n.attachments : []),
            Number(n.version || 1),
            Number(n.createdAt || now),
            now
          );
          importedNotes++;
        }

        return sendJson(res, 200, { importedFolders, importedNotes, syncedAt: now });
      }

      // Shareable Note Links: Create or update public link
      const shareMatch = pathname.match(/^\/api\/notes\/([^/]+)\/share$/);
      if (shareMatch && req.method === 'POST') {
        const user = authenticate(req);
        if (!user) return sendJson(res, 401, { error: '未授權' });
        const noteId = decodeURIComponent(shareMatch[1]);
        const body = await readJsonBody(req);
        const noteRow = db.prepare('SELECT * FROM notes WHERE id = ? AND user_id = ? AND deleted = 0').get(noteId, user.id);
        const snapshot = body.snapshot || (noteRow ? rowToNote(noteRow) : null);
        if (!snapshot) return sendJson(res, 404, { error: '找不到要分享的筆記，請先執行同步' });
        if (snapshot.locked) return sendJson(res, 400, { error: '已加密鎖定的筆記無法直接公開分享，請先解鎖' });

        const permission = body.permission === 'copy' ? 'copy' : 'read';
        const expiresInHours = Number(body.expiresInHours || 0);
        const now = Date.now();
        const expiresAt = expiresInHours > 0 ? now + expiresInHours * 3600 * 1000 : null;

        const existing = db.prepare('SELECT token FROM note_shares WHERE user_id = ? AND note_id = ?').get(user.id, noteId);
        const token = existing ? existing.token : crypto.randomBytes(9).toString('base64url');
        const publicSnap = {
          title: snapshot.title || '未命名筆記',
          type: snapshot.type || 'text',
          contentHtml: snapshot.contentHtml || '',
          plainText: snapshot.plainText || '',
          checklist: Array.isArray(snapshot.checklist) ? snapshot.checklist : [],
          color: snapshot.color || 'yellow',
          paperStyle: snapshot.paperStyle || 'plain',
          tags: Array.isArray(snapshot.tags) ? snapshot.tags : [],
          authorName: user.name,
          updatedAt: snapshot.updatedAt || now,
        };

        db.prepare(`
          INSERT OR REPLACE INTO note_shares (token, note_id, user_id, permission, title, snapshot_json, expires_at, views, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, COALESCE((SELECT views FROM note_shares WHERE token = ?), 0), ?)
        `).run(token, noteId, user.id, permission, publicSnap.title, JSON.stringify(publicSnap), expiresAt, token, now);

        return sendJson(res, 200, {
          token,
          sharePath: `/s/${token}`,
          permission,
          expiresAt,
        });
      }

      if (shareMatch && req.method === 'DELETE') {
        const user = authenticate(req);
        if (!user) return sendJson(res, 401, { error: '未授權' });
        const noteId = decodeURIComponent(shareMatch[1]);
        db.prepare('DELETE FROM note_shares WHERE user_id = ? AND note_id = ?').run(user.id, noteId);
        return sendJson(res, 200, { revoked: true });
      }

      // Public Share JSON API
      const publicApiMatch = pathname.match(/^\/api\/share\/([^/]+)$/);
      if (publicApiMatch && req.method === 'GET') {
        const token = decodeURIComponent(publicApiMatch[1]);
        const row = db.prepare('SELECT * FROM note_shares WHERE token = ?').get(token);
        if (!row) return sendJson(res, 404, { error: '找不到此分享連結，或連結已被撤銷' });
        if (row.expires_at && row.expires_at < Date.now()) {
          return sendJson(res, 410, { error: '此分享連結已過期' });
        }
        db.prepare('UPDATE note_shares SET views = views + 1 WHERE token = ?').run(token);
        return sendJson(res, 200, {
          token: row.token,
          permission: row.permission,
          views: row.views + 1,
          expiresAt: row.expires_at,
          note: safeJsonParse(row.snapshot_json, {}),
        });
      }

      // Public Share Pretty HTML Viewer (/s/:token)
      const publicPageMatch = pathname.match(/^\/s\/([^/]+)$/);
      if (publicPageMatch && req.method === 'GET') {
        const token = decodeURIComponent(publicPageMatch[1]);
        const row = db.prepare('SELECT * FROM note_shares WHERE token = ?').get(token);
        if (!row || (row.expires_at && row.expires_at < Date.now())) {
          const msg = !row ? '找不到此分享筆記（可能已被原作者撤銷）' : '此分享連結已過期';
          const errHtml = `<!DOCTYPE html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>LumiNote Pro 分享</title></head><body style="font-family:-apple-system,BlinkMacSystemFont,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;background:#F5F5F7;margin:0"><div style="background:#fff;padding:32px;border-radius:18px;box-shadow:0 8px 30px rgba(0,0,0,0.08);text-align:center;max-width:380px"><div style="font-size:36px">🔗</div><h2 style="margin:12px 0 8px">${msg}</h2><a href="/" style="display:inline-block;margin-top:12px;padding:9px 16px;background:#E5A900;color:#fff;border-radius:10px;text-decoration:none;font-weight:700">開啟 LumiNote Pro</a></div></body></html>`;
          res.writeHead(!row ? 404 : 410, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(errHtml);
          return;
        }
        db.prepare('UPDATE note_shares SET views = views + 1 WHERE token = ?').run(token);
        const note = safeJsonParse(row.snapshot_json, {});
        const esc = (s = '') => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
        const colorBars = { yellow: '#F2BE1A', red: '#EE5253', orange: '#FA8C2F', green: '#2CC26B', blue: '#2E93F3', lavender: '#8B6BE8', pink: '#EC5493', gray: '#7D8597', white: '#C4BCB0' };
        const bar = colorBars[note.color] || '#F2BE1A';
        const bodyHtml = note.type === 'checklist'
          ? `<ul style="list-style:none;padding:0;margin:0;display:flex;flex-direction:column;gap:8px">${(note.checklist || []).map((c) => `<li style="padding:10px 12px;border-radius:10px;background:#F8F8FA;display:flex;gap:10px;align-items:center;${c.done ? 'text-decoration:line-through;opacity:0.6' : ''}"><span>${c.done ? '✅' : '⬜'}</span><span>${esc(c.text)}</span></li>`).join('')}</ul>`
          : (note.contentHtml || `<p>${esc(note.plainText || '')}</p>`);
        const shareHtml = `<!DOCTYPE html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(note.title)} — LumiNote Pro 分享</title><style>body{font-family:-apple-system,BlinkMacSystemFont,"PingFang TC","Noto Sans TC",sans-serif;background:#F5F5F7;color:#1D1D1F;margin:0;padding:24px 16px}.card{max-width:740px;margin:0 auto;background:#fff;border-radius:18px;overflow:hidden;box-shadow:0 12px 40px rgba(0,0,0,0.08);border:1px solid rgba(0,0,0,0.06)}.bar{height:8px;background:${bar}}.inner{padding:28px 32px}.meta{font-size:12.5px;color:#6E6E73;margin-bottom:14px}h1{font-size:26px;margin:0 0 18px;letter-spacing:-0.02em}.content{font-size:15.5px;line-height:1.75}.content table{width:100%;border-collapse:collapse;margin:12px 0}.content th,.content td{border:1px solid #E5E5EA;padding:8px 10px}.foot{padding:14px 32px;background:#FAFAFC;border-top:1px solid #ECECEF;display:flex;justify-content:space-between;align-items:center;font-size:12.5px;color:#6E6E73}.btn{padding:8px 14px;border-radius:9px;background:#E5A900;color:#fff;text-decoration:none;font-weight:700}</style></head><body><article class="card"><div class="bar"></div><div class="inner"><div class="meta">由 ${esc(note.authorName || 'LumiNote 使用者')} 分享 · 瀏覽次數 ${row.views + 1}</div><h1>${esc(note.title)}</h1><div class="content">${bodyHtml}</div></div><footer class="foot"><span>LumiNote Pro 雲端筆記</span><a class="btn" href="/#import-share=${encodeURIComponent(token)}">複製到我的 LumiNote</a></footer></article></body></html>`;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(shareHtml);
        return;
      }

      // =====================================================================
      // Google Drive OAuth 2.0 (Permanent Refresh Token + Continuous Backup)
      // =====================================================================
      const googleClientId = process.env.GOOGLE_CLIENT_ID || '';
      const googleClientSecret = process.env.GOOGLE_CLIENT_SECRET || '';
      const getRedirectUri = () => {
        if (process.env.GOOGLE_REDIRECT_URI) return process.env.GOOGLE_REDIRECT_URI;
        const proto = req.headers['x-forwarded-proto'] || 'http';
        return `${proto}://${req.headers.host}/api/gdrive/callback`;
      };

      if (req.method === 'GET' && pathname === '/api/gdrive/status') {
        const user = authenticate(req);
        const configured = Boolean(googleClientId && googleClientSecret);
        if (!user) {
          return sendJson(res, 200, { serverConfigured: configured, connected: false });
        }
        const row = db.prepare('SELECT email, name, folder_id, file_id, expires_at, updated_at, refresh_token FROM gdrive_tokens WHERE user_id = ?').get(user.id);
        return sendJson(res, 200, {
          serverConfigured: configured,
          connected: Boolean(row),
          hasRefreshToken: Boolean(row && row.refresh_token),
          email: row?.email || '',
          name: row?.name || '',
          folderId: row?.folder_id || '',
          fileId: row?.file_id || '',
          folderUrl: row?.folder_id ? `https://drive.google.com/drive/folders/${row.folder_id}` : '',
          updatedAt: row?.updated_at || 0,
        });
      }

      if (req.method === 'GET' && pathname === '/api/gdrive/auth-url') {
        const user = authenticate(req);
        if (!user) return sendJson(res, 401, { error: '請先登入 LumiNote 帳號' });
        if (!googleClientId || !googleClientSecret) {
          return sendJson(res, 400, { error: '伺服器尚未設定 GOOGLE_CLIENT_ID 與 GOOGLE_CLIENT_SECRET 環境變數' });
        }
        const stateToken = signToken({ userId: user.id, purpose: 'gdrive_oauth' });
        const params = new URLSearchParams({
          client_id: googleClientId,
          redirect_uri: getRedirectUri(),
          response_type: 'code',
          scope: 'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile',
          access_type: 'offline',
          prompt: 'consent',
          include_granted_scopes: 'true',
          state: stateToken,
        });
        return sendJson(res, 200, { authUrl: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}` });
      }

      if (req.method === 'GET' && pathname === '/api/gdrive/callback') {
        const code = urlObj.searchParams.get('code');
        const stateParam = urlObj.searchParams.get('state');
        const errParam = urlObj.searchParams.get('error');
        const renderResultPage = (ok, msg) => {
          const html = `<!DOCTYPE html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Google Drive 連結結果</title></head><body style="font-family:-apple-system,BlinkMacSystemFont,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;background:#F5F5F7;margin:0"><div style="background:#fff;padding:28px 32px;border-radius:18px;box-shadow:0 12px 36px rgba(0,0,0,0.08);text-align:center;max-width:360px"><div style="font-size:38px">${ok ? '✅' : '⚠️'}</div><h2 style="margin:10px 0 8px">${ok ? 'Google Drive 連結成功！' : '授權未完成'}</h2><p style="font-size:13.5px;color:#6E6E73">${msg}</p><script>if(window.opener){window.opener.postMessage({type:'luminote-gdrive-connected',ok:${ok}},'*');setTimeout(()=>window.close(),1200);}</script></div></body></html>`;
          res.writeHead(ok ? 200 : 400, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(html);
        };
        if (errParam || !code || !stateParam) {
          return renderResultPage(false, errParam || '缺少授權參數，請回到 LumiNote Pro 重試。');
        }
        const statePayload = verifyToken(stateParam);
        if (!statePayload || statePayload.purpose !== 'gdrive_oauth' || !statePayload.userId) {
          return renderResultPage(false, '授權狀態已過期，請回到 LumiNote Pro 重新登入。');
        }
        const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            code,
            client_id: googleClientId,
            client_secret: googleClientSecret,
            redirect_uri: getRedirectUri(),
            grant_type: 'authorization_code',
          }),
        });
        const tokenData = await tokenRes.json();
        if (!tokenRes.ok || !tokenData.access_token) {
          return renderResultPage(false, tokenData.error_description || '交換 Google 權杖失敗');
        }

        let gEmail = '';
        let gName = '';
        try {
          const uRes = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
            headers: { Authorization: `Bearer ${tokenData.access_token}` },
          });
          if (uRes.ok) {
            const u = await uRes.json();
            gEmail = u.email || '';
            gName = u.name || '';
          }
        } catch {}

        const existing = db.prepare('SELECT refresh_token, folder_id, file_id FROM gdrive_tokens WHERE user_id = ?').get(statePayload.userId);
        const now = Date.now();
        const expiresAt = now + (Number(tokenData.expires_in || 3600) - 120) * 1000;
        const refreshToken = tokenData.refresh_token || existing?.refresh_token || null;

        db.prepare(`
          INSERT OR REPLACE INTO gdrive_tokens (user_id, email, name, access_token, refresh_token, expires_at, folder_id, file_id, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(statePayload.userId, gEmail, gName, tokenData.access_token, refreshToken, expiresAt, existing?.folder_id || null, existing?.file_id || null, now);

        return renderResultPage(true, `已連結 ${gEmail || 'Google 帳號'}，今後將自動持續備份至 Google 雲端硬碟。`);
      }

      if (req.method === 'POST' && pathname === '/api/gdrive/sync') {
        const user = authenticate(req);
        if (!user) return sendJson(res, 401, { error: '未授權' });
        const row = db.prepare('SELECT * FROM gdrive_tokens WHERE user_id = ?').get(user.id);
        if (!row) return sendJson(res, 400, { error: '尚未連結 Google Drive 帳號' });

        let accessToken = row.access_token;
        const now = Date.now();
        if (row.expires_at <= now + 60000) {
          if (!row.refresh_token || !googleClientId || !googleClientSecret) {
            return sendJson(res, 401, { error: 'Google 登入已過期，請重新登入 Google 帳號' });
          }
          const refRes = await fetch('https://oauth2.googleapis.com/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
              client_id: googleClientId,
              client_secret: googleClientSecret,
              refresh_token: row.refresh_token,
              grant_type: 'refresh_token',
            }),
          });
          const refData = await refRes.json();
          if (!refRes.ok || !refData.access_token) {
            return sendJson(res, 401, { error: '無法自動續期 Google 權杖，請重新登入' });
          }
          accessToken = refData.access_token;
          const nextExp = now + (Number(refData.expires_in || 3600) - 120) * 1000;
          db.prepare('UPDATE gdrive_tokens SET access_token = ?, expires_at = ?, updated_at = ? WHERE user_id = ?').run(accessToken, nextExp, now, user.id);
        }

        const body = await readJsonBody(req);
        const incomingVault = body.vault || {
          schema: 'luminote-backup-v1',
          exportedAt: now,
          folders: db.prepare('SELECT * FROM folders WHERE user_id = ? AND deleted = 0').all(user.id).map(rowToFolder),
          notes: db.prepare('SELECT * FROM notes WHERE user_id = ? AND deleted = 0').all(user.id).map(rowToNote),
        };

        // Ensure dedicated Drive folder "LumiNote Pro 雲端備份"
        let folderId = row.folder_id;
        if (!folderId) {
          const q = encodeURIComponent("name='LumiNote Pro 雲端備份' and mimeType='application/vnd.google-apps.folder' and trashed=false");
          const sRes = await fetch(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id)`, {
            headers: { Authorization: `Bearer ${accessToken}` },
          });
          const sData = await sRes.json();
          folderId = sData.files?.[0]?.id || null;
          if (!folderId) {
            const cRes = await fetch('https://www.googleapis.com/drive/v3/files', {
              method: 'POST',
              headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
              body: JSON.stringify({ name: 'LumiNote Pro 雲端備份', mimeType: 'application/vnd.google-apps.folder' }),
            });
            const cData = await cRes.json();
            folderId = cData.id || null;
          }
        }

        let fileId = row.file_id;
        if (!fileId && folderId) {
          const q = encodeURIComponent(`name='LumiNote-Pro-CloudVault.json' and '${folderId}' in parents and trashed=false`);
          const fRes = await fetch(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id)`, {
            headers: { Authorization: `Bearer ${accessToken}` },
          });
          const fData = await fRes.json();
          fileId = fData.files?.[0]?.id || null;
        }

        let remoteVault = null;
        if (fileId) {
          const dlRes = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`, {
            headers: { Authorization: `Bearer ${accessToken}` },
          });
          if (dlRes.ok) {
            remoteVault = await dlRes.json().catch(() => null);
          }
        }

        // Timestamp-based bidirectional merge
        const merged = { schema: 'luminote-backup-v1', exportedAt: now, folders: incomingVault.folders || [], notes: incomingVault.notes || [] };
        if (remoteVault && Array.isArray(remoteVault.notes)) {
          const nMap = new Map(merged.notes.map((n) => [n.id, n]));
          for (const rn of remoteVault.notes) {
            const ln = nMap.get(rn.id);
            if (!ln || (rn.updatedAt || 0) > (ln.updatedAt || 0)) nMap.set(rn.id, rn);
          }
          merged.notes = [...nMap.values()];
        }

        const boundary = '-------luminote314159265';
        const meta = fileId
          ? { name: 'LumiNote-Pro-CloudVault.json', mimeType: 'application/json' }
          : { name: 'LumiNote-Pro-CloudVault.json', mimeType: 'application/json', ...(folderId ? { parents: [folderId] } : {}) };
        const multipart =
          `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n` +
          `--${boundary}\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(merged, null, 2)}\r\n--${boundary}--`;
        const upUrl = fileId
          ? `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(fileId)}?uploadType=multipart`
          : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart';
        const upRes = await fetch(upUrl, {
          method: fileId ? 'PATCH' : 'POST',
          headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': `multipart/related; boundary=${boundary}` },
          body: multipart,
        });
        const upData = await upRes.json();
        if (!upRes.ok) return sendJson(res, 502, { error: upData.error?.message || 'Google Drive 寫入失敗' });

        fileId = upData.id || fileId;
        db.prepare('UPDATE gdrive_tokens SET folder_id = ?, file_id = ?, updated_at = ? WHERE user_id = ?').run(folderId, fileId, now, user.id);

        return sendJson(res, 200, {
          syncedAt: now,
          email: row.email,
          folderId,
          fileId,
          folderUrl: folderId ? `https://drive.google.com/drive/folders/${folderId}` : '',
          vault: merged,
        });
      }

      if (req.method === 'DELETE' && pathname === '/api/gdrive/disconnect') {
        const user = authenticate(req);
        if (!user) return sendJson(res, 401, { error: '未授權' });
        db.prepare('DELETE FROM gdrive_tokens WHERE user_id = ?').run(user.id);
        return sendJson(res, 200, { disconnected: true });
      }

      // Serve static files from /public
      if (req.method === 'GET' || req.method === 'HEAD') {
        const cleanPath = pathname === '/' ? '/index.html' : pathname;
        const resolvedPath = path.normalize(path.join(PUBLIC_DIR, cleanPath));
        if (!resolvedPath.startsWith(PUBLIC_DIR)) {
          res.writeHead(403);
          res.end('Forbidden');
          return;
        }

        let targetFile = resolvedPath;
        if (!fs.existsSync(targetFile) || fs.statSync(targetFile).isDirectory()) {
          targetFile = path.join(PUBLIC_DIR, 'index.html');
        }

        if (fs.existsSync(targetFile)) {
          const ext = path.extname(targetFile).toLowerCase();
          const contentType = MIME_TYPES[ext] || 'application/octet-stream';
          const content = fs.readFileSync(targetFile);
          res.writeHead(200, {
            'Content-Type': contentType,
            'Content-Length': content.length,
            'Cache-Control': ext === '.html' || ext === '.js' ? 'no-cache' : 'public, max-age=86400',
          });
          res.end(req.method === 'HEAD' ? undefined : content);
          return;
        }
      }

      sendJson(res, 404, { error: 'Not Found' });
    } catch (err) {
      const status = err.status || 500;
      sendJson(res, status, { error: err.message || 'Internal Server Error' });
    }
  });

  server.db = db;
  return server;
}

if (require.main === module) {
  const PORT = Number(process.env.PORT || 3456);
  const HOST = process.env.HOST || '0.0.0.0';
  const server = createAppServer();
  server.listen(PORT, HOST, () => {
    console.log(`✨ LumiNote Pro Cloud Server running at http://${HOST}:${PORT}`);
  });
}

module.exports = { createAppServer };
