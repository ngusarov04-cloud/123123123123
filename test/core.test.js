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

test('leader recruitment is a public section where players can publish topics', () => {
  const { db, player } = demo();
  const section = db.sections.find(item => item.id === 'leader-recruitment');
  assert.ok(section);
  assert.equal(section.private, false);
  assert.equal(section.staffOnly, false);

  const created = Core.handle(db, player, 'POST', '/forum/topics', {
    sectionId: section.id, title: 'Набор лидера полиции', content: '**Критерии**\n- Возраст от 15 лет'
  });
  assert.equal(created.status, 200);
  const visible = Core.handle(db, null, 'GET', `/forum/topics/${created.data.id}`);
  assert.equal(visible.status, 200);
  assert.equal(visible.data.posts[0].content, '**Критерии**\n- Возраст от 15 лет');
});

test('migration adds leader recruitment to existing forum databases', () => {
  const db = Core.seed();
  db.sections = db.sections.filter(section => section.id !== 'leader-recruitment');
  db._mig = 12;

  Core.migrate(db);
  assert.equal(db.sections.filter(section => section.id === 'leader-recruitment').length, 1);
  assert.equal(db.sections.find(section => section.id === 'leader-recruitment').private, false);
});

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
  assert.equal(profile.lastSeenAt, player.lastSeenAt || player.lastLogin || null);
  assert.equal(Core.handle(db, admin, 'GET', '/forum/members').data.members.find(u => u.id === player.id).lastSeenAt, profile.lastSeenAt);
  assert.equal(Core.handle(db, admin, 'POST', `/admin/users/${player.id}/roles`, { roleIds: ['helper'] }).status, 200);
  const changedRoles = Core.handle(db, player, 'GET', '/notifications').data.items;
  assert.ok(changedRoles.some(n => n.type === 'role_changed'));
  assert.ok(!Core.handle(db, helper, 'GET', '/notifications').data.items.some(n => n.type === 'role_changed'));
});

test('closing a topic notifies its author once and does not notify them when it is reopened', () => {
  const { db, admin, player, helper } = demo();
  const created = Core.handle(db, player, 'POST', '/forum/topics', {
    sectionId: 'talk', title: 'Проверка уведомления', content: 'Тема для закрытия.'
  });
  const path = `/forum/topics/${created.data.id}`;

  assert.equal(Core.handle(db, admin, 'PATCH', path, { locked: true }).status, 200);
  const closed = Core.handle(db, player, 'GET', '/notifications').data.items.filter(n => n.type === 'topic_closed');
  assert.equal(closed.length, 1);
  assert.match(closed[0].text, /Проверка уведомления/);
  assert.ok(!Core.handle(db, helper, 'GET', '/notifications').data.items.some(n => n.type === 'topic_closed'));

  assert.equal(Core.handle(db, admin, 'PATCH', path, { locked: true }).status, 200);
  assert.equal(Core.handle(db, admin, 'PATCH', path, { locked: false }).status, 200);
  assert.equal(Core.handle(db, player, 'GET', '/notifications').data.items.filter(n => n.type === 'topic_closed').length, 1);
});

test('system restart notices are visible to all users', () => {
  const { db, player, helper } = demo();
  const notice = Core.createSystemNotification(db, 'Технический рестарт', 'Скоро будет рестарт.');

  for (const user of [player, helper]) {
    const item = Core.handle(db, user, 'GET', '/notifications').data.items.find(n => n.id === notice.id);
    assert.equal(item.title, 'Технический рестарт');
    assert.equal(item.type, 'important');
  }
});

test('scheduled restart notices expose a validated restart time', () => {
  const { db, player } = demo();
  const admin = db.users['demo-webdev'];
  const restartAt = Date.now() + 60_000;
  const created = Core.handle(db, admin, 'POST', '/admin/notifications', {
    type: 'important', title: 'Технический рестарт', text: 'Сохраните важные данные.', restartAt
  });
  assert.equal(created.status, 200);
  assert.equal(created.data.notification.restartAt, restartAt);
  assert.equal(Core.handle(db, player, 'GET', '/notifications').data.items.find(n => n.id === created.data.id).restartAt, restartAt);

  assert.equal(Core.handle(db, admin, 'POST', '/admin/notifications', {
    type: 'important', title: 'Технический рестарт', restartAt: Date.now() - 1
  }).status, 400);
  assert.equal(Core.handle(db, admin, 'POST', '/admin/notifications', {
    type: 'important', title: 'Технический рестарт', restartAt: Date.now() + 8 * 86400000
  }).status, 400);
});

test('media submissions accept video links, stay private, and require review permission and a rejection reason', () => {
  const { db, admin, player, helper } = demo();

  for (const url of ['https://example.com/article', 'http://youtu.be/video123', 'https://youtube.com.evil.example/video']) {
    assert.equal(Core.handle(db, player, 'POST', '/media/submissions', {
      title: 'Ссылка', author: 'Игрок', type: 'Видео', url
    }).status, 400);
  }
  const submitted = Core.handle(db, player, 'POST', '/media/submissions', {
    title: 'Погоня', author: 'Игрок', type: 'Видео', description: 'Короткий ролик', url: 'https://youtu.be/video123'
  });
  assert.equal(submitted.status, 200);
  assert.equal(submitted.data.submission.url, 'https://youtu.be/video123');
  assert.equal(Core.gcFiles(db).length, 0);
  assert.equal(Core.handle(db, helper, 'GET', '/media/submissions').data.items.length, 0);
  assert.ok(Core.handle(db, admin, 'GET', '/notifications').data.items.some(n => n.type === 'media_submitted'));
  assert.equal(Core.handle(db, admin, 'GET', '/media/submissions').data.items.length, 1);
  assert.equal(Core.handle(db, admin, 'POST', `/media/submissions/${submitted.data.submission.id}/archive`, { archived: true }).status, 409);
  assert.equal(Core.handle(db, helper, 'POST', `/media/submissions/${submitted.data.submission.id}/review`, { status: 'approved' }).status, 403);
  assert.equal(Core.handle(db, admin, 'POST', `/media/submissions/${submitted.data.submission.id}/review`, { status: 'rejected' }).status, 400);

  const rejected = Core.handle(db, admin, 'POST', `/media/submissions/${submitted.data.submission.id}/review`, {
    status: 'rejected', reason: 'Не соответствует правилам публикации'
  });
  assert.equal(rejected.status, 200);
  assert.equal(rejected.data.submission.status, 'rejected');
  assert.ok(Core.handle(db, player, 'GET', '/notifications').data.items.some(n => n.type === 'media_rejected' && n.text.includes('Не соответствует правилам')));
  const archivePath = `/media/submissions/${submitted.data.submission.id}/archive`;
  assert.equal(Core.handle(db, helper, 'POST', archivePath, { archived: true }).status, 403);
  assert.equal(Core.handle(db, admin, 'POST', archivePath, { archived: true }).status, 200);
  assert.equal(Core.handle(db, admin, 'GET', '/media/submissions').data.items.length, 0);
  assert.equal(Core.handle(db, admin, 'GET', '/media/submissions?archived=1').data.items.length, 1);
  assert.equal(Core.handle(db, player, 'GET', '/media/submissions').data.items.length, 1);
  assert.equal(Core.handle(db, admin, 'POST', archivePath, { archived: false }).status, 200);
  assert.equal(Core.handle(db, admin, 'GET', '/media/submissions').data.items.length, 1);
});

test('legacy databases receive media-review permissions and submission storage', () => {
  const db = Core.seed();
  db._mig = 4;
  db.roles = db.roles.filter(role => role.id !== 'radiohost');
  delete db.mediaSubmissions;
  delete db.radioTracks;
  db.roles.find(role => role.id === 'admin').perms = ['users'];
  Core.migrate(db);
  assert.ok(db.mediaSubmissions);
  assert.deepEqual(db.radioTracks, []);
  assert.equal(db.roles.find(role => role.id === 'radiohost').rank, 55);
  assert.ok(db.roles.find(role => role.id === 'admin').perms.includes('mediaReview'));
  assert.ok(db.roles.find(role => role.id === 'webdev').perms.includes('mediaReview'));
});

test('radio hosts can control broadcasts and appear below moderators without developer permissions', () => {
  const db = Core.seed({ demo: true });
  const host = db.users['demo-player'];
  const admin = db.users['demo-admin'];
  assert.equal(Core.handle(db, admin, 'POST', `/admin/users/${host.id}/roles`, { roleIds: ['radiohost'] }).status, 200);

  assert.equal(Core.canHostRadio(db, host), true);
  assert.equal(Core.canManageRadio(db, host), false);
  const profile = Core.handle(db, host, 'GET', '/me').data.user;
  assert.equal(profile.canHostRadio, true);
  assert.equal(profile.canManageRadio, false);
  assert.equal(profile.staff, true);
  assert.deepEqual(profile.perms, []);

  const groups = Core.handle(db, host, 'GET', '/forum/team').data.groups;
  const moderatorIndex = groups.findIndex(group => group.role.id === 'moderator');
  const radioHostIndex = groups.findIndex(group => group.role.id === 'radiohost');
  assert.ok(moderatorIndex >= 0);
  assert.ok(radioHostIndex > moderatorIndex);
  assert.ok(groups[radioHostIndex].members.some(member => member.id === host.id));
});

test('players can submit radio tracks privately, while removal and library management stay restricted to Web Developer', () => {
  const { db, admin, helper } = demo();
  const owner = db.users['demo-owner'];
  assert.deepEqual(Core.handle(db, null, 'GET', '/radio/tracks').data.items, []);
  assert.equal(Core.canManageRadio(db, owner), false);
  const submitted = Core.handle(db, helper, 'POST', '/radio/tracks', {
    title: 'Заявка игрока', fileId: '4123456789abcdef01234567', mime: 'audio/mpeg', size: 1024
  });
  assert.equal(submitted.status, 200);
  assert.equal(submitted.data.track.status, 'pending');
  assert.deepEqual(Core.handle(db, null, 'GET', '/radio/tracks').data.items, []);
  assert.equal(Core.handle(db, owner, 'POST', `/admin/users/${admin.id}/roles`, { roleIds: ['webdev'] }).status, 200);
  assert.equal(Core.canManageRadio(db, admin), true);

  const added = Core.handle(db, admin, 'POST', '/radio/tracks', {
    title: 'Ночной город', fileId: '0123456789abcdef01234567', mime: 'audio/mpeg', size: 1024, durationMs: 180000
  });
  assert.equal(added.status, 200);
  assert.equal(added.data.track.title, 'Ночной город');
  assert.equal(added.data.track.uploader, admin.displayName);
  assert.equal(added.data.track.fileUrl, '/radio-files/0123456789abcdef01234567');
  assert.equal(added.data.track.durationMs, 180000);
  const coverId = '2123456789abcdef01234567';
  const coverPath = `/radio/tracks/${added.data.track.id}/cover`;
  assert.equal(Core.handle(db, helper, 'POST', coverPath, {
    fileId: coverId, mime: 'image/png', size: 2048
  }).status, 403);
  const cover = Core.handle(db, admin, 'POST', coverPath, {
    fileId: coverId, mime: 'image/png', size: 2048
  });
  assert.equal(cover.status, 200);
  assert.equal(cover.data.track.coverUrl, '/radio-covers/' + coverId);
  assert.equal(Core.handle(db, null, 'GET', '/radio/tracks').data.items[0].coverUrl, '/radio-covers/' + coverId);
  assert.equal(Core.handle(db, admin, 'POST', coverPath, {
    fileId: '3123456789abcdef01234567', mime: 'text/html', size: 2048
  }).status, 400);
  assert.equal(Core.handle(db, admin, 'POST', '/radio/tracks', {
    title: 'Неверная длительность', fileId: '1123456789abcdef01234567', mime: 'audio/mpeg', size: 1024, durationMs: -1
  }).status, 400);
  assert.equal(Core.handle(db, helper, 'DELETE', `/radio/tracks/${added.data.track.id}`).status, 403);
  const removed = Core.handle(db, admin, 'DELETE', `/radio/tracks/${added.data.track.id}`);
  assert.equal(removed.status, 200);
  assert.equal(removed.data.fileId, '0123456789abcdef01234567');
  assert.equal(removed.data.coverFileId, coverId);
  assert.deepEqual(Core.handle(db, null, 'GET', '/radio/tracks').data.items, []);
});

test('radio volume setting is migrated, persisted in range, and defaults for older databases', () => {
  const db = Core.seed({ demo: true });
  db._mig = 6;
  delete db.radioSettings;
  Core.migrate(db);
  assert.equal(db.radioSettings.volume, 0.7);

  db._mig = 6;
  db.radioSettings.volume = 1.4;
  Core.migrate(db);
  assert.equal(db.radioSettings.volume, 1);

  db._mig = 6;
  db.radioSettings.volume = -0.2;
  Core.migrate(db);
  assert.equal(db.radioSettings.volume, 0);
});

test('radio request storage is added when migrating an older database', () => {
  const db = Core.seed({ demo: true });
  db._mig = 7;
  delete db.radioRequests;
  delete db.radioHistory;
  delete db.radioReports;
  Core.migrate(db);
  assert.deepEqual(db.radioRequests, []);
  assert.deepEqual(db.radioHistory, []);
  assert.deepEqual(db.radioReports, []);
});

test('legacy pending radio requests are approved automatically during migration', () => {
  const db = Core.seed({ demo: true });
  db._mig = 8;
  db.radioRequests = [{ id: 'legacy-request', status: 'pending' }];
  Core.migrate(db);
  assert.equal(db.radioRequests[0].status, 'approved');
});

test('radio track reports are private to the reporter and closable only by Web Developer', () => {
  const { db, admin, helper, player } = demo();
  const owner = db.users['demo-owner'];
  assert.equal(Core.handle(db, owner, 'POST', `/admin/users/${admin.id}/roles`, { roleIds: ['webdev'] }).status, 200);
  const track = Core.handle(db, admin, 'POST', '/radio/tracks', {
    title: 'Ночной город', fileId: '0123456789abcdef01234567', mime: 'audio/mpeg', size: 1024
  }).data.track;

  assert.equal(Core.handle(db, null, 'POST', '/radio/reports', { trackId: track.id, issue: 'audio' }).status, 401);
  const created = Core.handle(db, player, 'POST', '/radio/reports', {
    trackId: track.id, issue: 'audio', details: 'Не запускается'
  });
  assert.equal(created.status, 200);
  assert.equal(created.data.report.trackTitle, track.title);
  assert.equal(Core.handle(db, player, 'POST', '/radio/reports', { trackId: track.id, issue: 'audio' }).status, 409);
  assert.deepEqual(Core.handle(db, player, 'GET', '/radio/reports').data.items.map(report => report.id), [created.data.report.id]);
  assert.equal(Core.handle(db, helper, 'GET', '/radio/reports').data.items.length, 0);
  assert.equal(Core.handle(db, helper, 'POST', `/radio/reports/${created.data.report.id}/resolve`).status, 403);
  assert.equal(Core.handle(db, admin, 'GET', '/radio/reports').data.items.length, 1);
  assert.equal(Core.handle(db, admin, 'POST', `/radio/reports/${created.data.report.id}/resolve`).status, 200);
  assert.equal(Core.handle(db, admin, 'GET', '/radio/reports').data.items.length, 0);
});

test('players can request playlist tracks, which are queued automatically without duplicate requests', () => {
  const { db, admin, player } = demo();
  const owner = db.users['demo-owner'];
  assert.equal(Core.handle(db, owner, 'POST', `/admin/users/${admin.id}/roles`, { roleIds: ['webdev'] }).status, 200);
  const added = Core.handle(db, admin, 'POST', '/radio/tracks', {
    title: 'Ночной город', artist: 'Исполнитель', fileId: '0123456789abcdef01234567', mime: 'audio/mpeg', size: 1024
  });
  const trackId = added.data.track.id;
  assert.equal(Core.handle(db, null, 'POST', '/radio/requests', { trackId }).status, 401);
  const requested = Core.handle(db, player, 'POST', '/radio/requests', { trackId });
  assert.equal(requested.status, 200);
  assert.equal(requested.data.request.status, 'approved');
  assert.equal(Core.handle(db, player, 'POST', '/radio/requests', { trackId }).status, 409);
  const secondTrack = Core.handle(db, admin, 'POST', '/radio/tracks', {
    title: 'Утренний город', fileId: '1123456789abcdef01234567', mime: 'audio/mpeg', size: 1024
  }).data.track;
  assert.equal(Core.handle(db, player, 'POST', '/radio/requests', { trackId: secondTrack.id }).status, 429);
  assert.ok(Core.handle(db, player, 'GET', '/radio/requests').data.cooldownUntil > Date.now());
  player.lastRadioRequestAt = Date.now() - 60000;
  const secondRequest = Core.handle(db, player, 'POST', '/radio/requests', { trackId: secondTrack.id });
  assert.equal(secondRequest.status, 200);
  assert.equal(Core.handle(db, admin, 'GET', '/radio/requests').data.items[0].status, 'approved');
  assert.deepEqual(Core.handle(db, player, 'GET', '/radio/requests').data.items.map(item => item.id).sort(),
    [requested.data.request.id, secondRequest.data.request.id].sort());
  assert.ok(Core.handle(db, player, 'GET', '/notifications').data.items.some(note => note.type === 'radio_request_approved'));
});

test('player radio uploads stay private until Web Developer approval and rejected files are detached', () => {
  const { db, admin, helper, player } = demo();
  const owner = db.users['demo-owner'];
  assert.equal(Core.handle(db, owner, 'POST', `/admin/users/${admin.id}/roles`, { roleIds: ['webdev'] }).status, 200);
  const fileId = '2123456789abcdef01234567';
  const created = Core.handle(db, player, 'POST', '/radio/tracks', {
    title: 'Мой трек', artist: 'Игрок', fileId, mime: 'audio/mpeg', size: 1024, durationMs: 120000
  });
  assert.equal(created.status, 200);
  assert.equal(created.data.track.status, 'pending');
  assert.equal(Core.handle(db, null, 'GET', '/radio/submissions').status, 401);
  assert.deepEqual(Core.handle(db, null, 'GET', '/radio/tracks').data.items, []);
  assert.deepEqual(Core.handle(db, helper, 'GET', '/radio/submissions').data.items, []);
  assert.equal(Core.handle(db, helper, 'POST', `/radio/submissions/${created.data.track.id}/review`, { status: 'approved' }).status, 403);
  assert.equal(Core.handle(db, admin, 'GET', '/radio/submissions').data.items[0].id, created.data.track.id);
  assert.equal(Core.handle(db, player, 'GET', '/radio/submissions').data.ownItems[0].status, 'pending');
  assert.equal(Core.handle(db, player, 'POST', '/radio/requests', { trackId: created.data.track.id }).status, 404);
  assert.equal(Core.handle(db, player, 'POST', '/radio/reports', { trackId: created.data.track.id, issue: 'audio' }).status, 404);
  const coverId = '5123456789abcdef01234567';
  assert.equal(Core.handle(db, player, 'POST', `/radio/tracks/${created.data.track.id}/cover`, {
    fileId: coverId, mime: 'image/png', size: 1024
  }).status, 200);
  const approved = Core.handle(db, admin, 'POST', `/radio/submissions/${created.data.track.id}/review`, { status: 'approved' });
  assert.equal(approved.status, 200);
  const publishedTrack = Core.handle(db, null, 'GET', '/radio/tracks').data.items[0];
  assert.equal(publishedTrack.id, created.data.track.id);
  assert.equal(publishedTrack.coverUrl, '/radio-covers/' + coverId);
  assert.ok(Core.handle(db, player, 'GET', '/notifications').data.items.some(note => note.type === 'radio_submission_approved'));

  const rejectedFileId = '3123456789abcdef01234567';
  const rejected = Core.handle(db, player, 'POST', '/radio/tracks', {
    title: 'Другой трек', fileId: rejectedFileId, mime: 'audio/mpeg', size: 1024
  }).data.track;
  const decision = Core.handle(db, admin, 'POST', `/radio/submissions/${rejected.id}/review`, {
    status: 'rejected', reason: 'Не подходит для эфира'
  });
  assert.equal(decision.status, 200);
  assert.equal(decision.data.fileId, rejectedFileId);
  assert.equal(decision.data.submission.fileUrl, '');
  assert.equal(Core.handle(db, player, 'GET', '/radio/submissions').data.ownItems.find(item => item.id === rejected.id).status, 'rejected');
  assert.ok(Core.handle(db, player, 'GET', '/notifications').data.items.some(note => note.type === 'radio_submission_rejected' && /Не подходит/.test(note.text)));
});

test('only Web Developers can review legacy pending radio requests', () => {
  const { db, admin, helper, player } = demo();
  const owner = db.users['demo-owner'];
  assert.equal(Core.handle(db, owner, 'POST', `/admin/users/${admin.id}/roles`, { roleIds: ['webdev'] }).status, 200);
  const requestTrack = title => Core.handle(db, admin, 'POST', '/radio/tracks', {
    title, fileId: title === 'Первый' ? '0123456789abcdef01234567' : '1123456789abcdef01234567', mime: 'audio/mpeg', size: 1024
  }).data.track.id;
  const first = Core.handle(db, player, 'POST', '/radio/requests', { trackId: requestTrack('Первый') }).data.request;
  player.lastRadioRequestAt = Date.now() - 60000;
  const second = Core.handle(db, player, 'POST', '/radio/requests', { trackId: requestTrack('Второй') }).data.request;
  db.radioRequests.find(request => request.id === first.id).status = 'pending';
  db.radioRequests.find(request => request.id === second.id).status = 'pending';
  db.notifications = [];
  assert.equal(Core.handle(db, helper, 'POST', `/radio/requests/${first.id}/review`, { status: 'approved' }).status, 403);
  assert.equal(Core.handle(db, admin, 'POST', `/radio/requests/${first.id}/review`, { status: 'approved' }).data.request.status, 'approved');
  const approvalNote = Core.handle(db, player, 'GET', '/notifications').data.items.find(note => note.type === 'radio_request_approved');
  assert.ok(approvalNote);
  assert.match(approvalNote.text, /Первый/);
  assert.ok(!Core.handle(db, helper, 'GET', '/notifications').data.items.some(note => note.type === 'radio_request_approved'));
  assert.equal(Core.handle(db, admin, 'POST', `/radio/requests/${second.id}/review`, { status: 'rejected' }).data.request.status, 'rejected');
  const rejectionNote = Core.handle(db, player, 'GET', '/notifications').data.items.find(note => note.type === 'radio_request_rejected');
  assert.ok(rejectionNote);
  assert.match(rejectionNote.text, /Второй/);
  assert.equal(Core.handle(db, admin, 'POST', `/radio/requests/${first.id}/review`, { status: 'rejected' }).status, 409);
});

test('Discord role sync changes effective permissions without overwriting manual roles', () => {
  const { db, player } = demo();
  const owner = db.users['demo-owner'];
  assert.equal(Core.handle(db, owner, 'POST', `/admin/users/${player.id}/roles`, { roleIds: ['admin', 'helper'] }).status, 200);
  db.notifications = [];

  assert.equal(Core.syncDiscordRoles(db, player.id, ['admin', 'media', 'owner']), true);
  assert.deepEqual(db.users[player.id].discordRoleIds, ['admin', 'media']);
  const combined = Core.handle(db, player, 'GET', '/me').data.user;
  assert.ok(combined.roles.some(role => role.id === 'admin'));
  assert.ok(combined.roles.some(role => role.id === 'helper'));
  assert.ok(combined.roles.some(role => role.id === 'media'));
  assert.ok(combined.perms.includes('mediaReview'));
  assert.ok(Core.handle(db, player, 'GET', '/notifications').data.items.some(note => note.type === 'role_changed'));

  assert.equal(Core.handle(db, owner, 'POST', `/admin/users/${player.id}/roles`, { roleIds: ['helper'] }).status, 200);
  assert.equal(Core.syncDiscordRoles(db, player.id, []), true);
  assert.deepEqual(db.users[player.id].discordRoleIds, []);
  const afterRemoval = Core.handle(db, player, 'GET', '/me').data.user.roles.map(role => role.id);
  assert.ok(afterRemoval.includes('admin'));
  assert.ok(afterRemoval.includes('helper'));
  assert.ok(!afterRemoval.includes('media'));
  assert.equal(Core.syncDiscordRoles(db, player.id, []), false);
});
