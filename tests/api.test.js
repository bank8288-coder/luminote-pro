'use strict';

const assert = require('node:assert/strict');
const { createAppServer } = require('../server/index');

async function runTests() {
  const server = createAppServer({ dbPath: ':memory:' });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    // 1. Health check
    let res = await fetch(`${base}/api/health`);
    assert.equal(res.status, 200);
    let data = await res.json();
    assert.equal(data.status, 'ok');

    // 2. Register user
    res = await fetch(`${base}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'alex@luminote.app', password: 'secretpassword', name: 'Alex' }),
    });
    assert.equal(res.status, 201);
    const reg = await res.json();
    assert.ok(reg.token);
    assert.equal(reg.user.email, 'alex@luminote.app');

    // 3. Login user
    res = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'alex@luminote.app', password: 'secretpassword' }),
    });
    assert.equal(res.status, 200);
    const { token } = await res.json();
    const authHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };

    // 4. First sync — push a note & pull default folders
    const now = Date.now();
    res = await fetch(`${base}/api/sync`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        lastSyncedAt: 0,
        folders: [],
        notes: [
          {
            id: 'note-1',
            folderId: 'folder-personal',
            type: 'checklist',
            title: '週末採買清單',
            plainText: '牛奶 雞蛋 藍莓 #生活',
            checklist: [
              { id: 'c1', text: '有機鮮奶', done: false },
              { id: 'c2', text: '放牧雞蛋', done: true },
            ],
            color: 'yellow',
            paperStyle: 'lined',
            pinned: true,
            tags: ['生活'],
            version: 1,
            baseVersion: 0,
            createdAt: now,
            updatedAt: now,
          },
        ],
      }),
    });
    assert.equal(res.status, 200);
    const sync1 = await res.json();
    assert.ok(sync1.folders.length >= 4);
    assert.equal(sync1.notes.length, 1);
    assert.equal(sync1.notes[0].title, '週末採買清單');
    assert.equal(sync1.notes[0].version, 1);

    // 5. Update note -> should record version history snapshot
    res = await fetch(`${base}/api/sync`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        lastSyncedAt: sync1.syncedAt,
        notes: [
          {
            ...sync1.notes[0],
            title: '週末採買清單 (已更新)',
            baseVersion: 1,
            updatedAt: Date.now() + 10,
          },
        ],
      }),
    });
    assert.equal(res.status, 200);
    const sync2 = await res.json();
    assert.equal(sync2.notes[0].version, 2);

    // 6. Conflict detection when another device pushes stale baseVersion
    res = await fetch(`${base}/api/sync`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        lastSyncedAt: sync1.syncedAt,
        notes: [
          {
            ...sync1.notes[0],
            title: '另一個裝置的離線編輯',
            baseVersion: 1,
            updatedAt: Date.now() + 20,
          },
        ],
      }),
    });
    assert.equal(res.status, 200);
    const sync3 = await res.json();
    assert.equal(sync3.conflicts.length, 1);

    // 7. Fetch version history & restore v1
    res = await fetch(`${base}/api/notes/note-1/versions`, { headers: authHeaders });
    assert.equal(res.status, 200);
    const verData = await res.json();
    assert.ok(verData.versions.length >= 2);
    const oldest = verData.versions[verData.versions.length - 1];

    res = await fetch(`${base}/api/notes/note-1/restore/${oldest.id}`, {
      method: 'POST',
      headers: authHeaders,
    });
    assert.equal(res.status, 200);
    const restored = await res.json();
    assert.equal(restored.note.title, '週末採買清單');

    // 8. Backup export & import
    res = await fetch(`${base}/api/backup`, { headers: authHeaders });
    assert.equal(res.status, 200);
    const backup = await res.json();
    assert.equal(backup.schema, 'luminote-backup-v1');
    assert.ok(backup.notes.length >= 2); // original + conflict copy

    // 9. Shareable Note Link: Create
    res = await fetch(`${base}/api/notes/note-1/share`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ expiresInHours: 24, permission: 'copy' }),
    });
    assert.equal(res.status, 200);
    const shareInfo = await res.json();
    assert.ok(shareInfo.token);
    assert.equal(shareInfo.sharePath, `/s/${shareInfo.token}`);

    // 10. Public Share JSON + Pretty HTML Viewer (/s/:token)
    res = await fetch(`${base}/api/share/${shareInfo.token}`);
    assert.equal(res.status, 200);
    const sharedJson = await res.json();
    assert.equal(sharedJson.note.title, '週末採買清單');
    assert.equal(sharedJson.views, 1);

    res = await fetch(`${base}/s/${shareInfo.token}`);
    assert.equal(res.status, 200);
    const sharedHtml = await res.text();
    assert.ok(sharedHtml.includes('週末採買清單'));
    assert.ok(sharedHtml.includes('複製到我的 LumiNote'));

    // 11. Revoke Share Link -> 404
    res = await fetch(`${base}/api/notes/note-1/share`, {
      method: 'DELETE',
      headers: authHeaders,
    });
    assert.equal(res.status, 200);
    res = await fetch(`${base}/api/share/${shareInfo.token}`);
    assert.equal(res.status, 404);

    // 12. Google Drive OAuth status & disconnect endpoints
    res = await fetch(`${base}/api/gdrive/status`, { headers: authHeaders });
    assert.equal(res.status, 200);
    const gdStatus = await res.json();
    assert.equal(gdStatus.connected, false);
    res = await fetch(`${base}/api/gdrive/disconnect`, { method: 'DELETE', headers: authHeaders });
    assert.equal(res.status, 200);

    console.log('✅ All 12 Cloud Sync, Share Link & Google Drive OAuth API tests passed!');
  } finally {
    server.close();
    server.db.close();
  }
}

runTests().catch((err) => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});
