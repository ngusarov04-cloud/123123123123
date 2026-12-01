'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Core = require('../public/core.js');

function demo() {
  const db = Core.seed({ demo: true });
  return {
    db,
    admin: db.users['demo-admin'],
    helper: db.users['demo-helper'],
    player: db.users['demo-player']
  };
}

test('reply and role notifications are visible only to their recipient', () => {
  const { db, admin, helper, player } = demo();
  const created = Core.handle(db, player, 'POST', '/forum/topics', {
    sectionId: 'talk', title: 'Встреча в городе', content: 'Кто сегодня играет?'
  });
  assert.equal(created.status, 200);
  const topicId = created.data.id;

  assert.equal(Core.handle(db, admin, 'POST', `/forum/topics/${topicId}/posts`, { content: 'Я буду.' }).status, 200);
  assert.equal(Core.handle(db, helper, 'POST', `/forum/topics/${topicId}/posts`, { content: 'Тоже присоединюсь.' }).status, 200);
  const playerNotes = Core.handle(db, player, 'GET', '/notifications').data.items;
  assert.ok(playerNotes.some(n => n.type === 'reply_topic'));
  const adminNotes = Core.handle(db, admin, 'GET', '/notifications').data.items;
  assert.ok(adminNotes.some(n => n.type === 'reply_post'));
  assert.ok(!adminNotes.some(n => n.type === 'reply_topic'));

  const profile = Core.handle(db, admin, 'GET', `/forum/members/${player.id}`).data.profile;
  assert.equal(profile.canManageRoles, true);
  assert.deepEqual(profile.roleIds, ['player']);
  assert.equal(Core.handle(db, admin, 'POST', `/admin/users/${player.id}/roles`, { roleIds: ['helper'] }).status, 200);
  const changedRoles = Core.handle(db, player, 'GET', '/notifications').data.items;
  assert.ok(changedRoles.some(n => n.type === 'role_changed'));
  assert.ok(!Core.handle(db, helper, 'GET', '/notifications').data.items.some(n => n.type === 'role_changed'));
});

test('media submissions are private and require review permission and a rejection reason', () => {
  const { db, admin, player, helper } = demo();
  const fileId = 'a'.repeat(24);
  Core.addFile(db, player, { id: fileId, kind: 'video', mime: 'video/mp4', size: 1024, name: 'clip.mp4' });

  const submitted = Core.handle(db, player, 'POST', '/media/submissions', {
    title: 'Погоня', author: 'Игрок', type: 'Видео', description: 'Короткий ролик', fileId
  });
  assert.equal(submitted.status, 200);
  assert.equal(Core.gcFiles(db).length, 0);
  assert.equal(Core.handle(db, helper, 'GET', '/media/submissions').data.items.length, 0);
  assert.ok(Core.handle(db, admin, 'GET', '/notifications').data.items.some(n => n.type === 'media_submitted'));
  assert.equal(Core.handle(db, admin, 'GET', '/media/submissions').data.items.length, 1);
  assert.equal(Core.handle(db, helper, 'POST', `/media/submissions/${submitted.data.submission.id}/review`, { status: 'approved' }).status, 403);
  assert.equal(Core.handle(db, admin, 'POST', `/media/submissions/${submitted.data.submission.id}/review`, { status: 'rejected' }).status, 400);

  const rejected = Core.handle(db, admin, 'POST', `/media/submissions/${submitted.data.submission.id}/review`, {
    status: 'rejected', reason: 'Не соответствует правилам публикации'
  });
  assert.equal(rejected.status, 200);
  assert.equal(rejected.data.submission.status, 'rejected');
  assert.ok(Core.handle(db, player, 'GET', '/notifications').data.items.some(n => n.type === 'media_rejected' && n.text.includes('Не соответствует правилам')));
  assert.throws(() => Core.fileAccess(db, helper, fileId), { status: 404 });
});

test('legacy databases receive media-review permissions and submission storage', () => {
  const db = Core.seed();
  db._mig = 4;
  delete db.mediaSubmissions;
  db.roles.find(role => role.id === 'admin').perms = ['users'];
  Core.migrate(db);
  assert.ok(db.mediaSubmissions);
  assert.ok(db.roles.find(role => role.id === 'admin').perms.includes('mediaReview'));
  assert.ok(db.roles.find(role => role.id === 'webdev').perms.includes('mediaReview'));
});
