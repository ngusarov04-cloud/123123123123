'use strict';
const fs = require('fs');
const path = require('path');

// Загружаем настройки
try {
  fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split(/\r?\n/).forEach(line => {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  });
} catch {}

const DATABASE_URL = process.env.DATABASE_URL || process.env.POSTGRES_URL || '';
const { Pool } = require('pg');

const escapeHtml = v => String(v == null ? '' : v).replace(/[&<>"'`]/g, c => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;'
}[c]));

const isEscaped = s => /&(amp|lt|gt|quot|#39|#96);/.test(String(s || ''));

async function run() {
  if (!DATABASE_URL) {
    console.log('Нет DATABASE_URL. Пропускаем.');
    return;
  }
  
  console.log('Подключаюсь к базе данных...');
  const pool = new Pool({ connectionString: DATABASE_URL, ssl: { rejectUnauthorized: false } });
  
  const r = await pool.query('SELECT data, rev FROM podolsk_forum_state WHERE id = 1');
  if (!r.rowCount) {
    console.log('База пуста.');
    await pool.end();
    return;
  }
  
  const db = r.rows[0].data;
  const rev = Number(r.rows[0].rev);
  let changes = 0;
  
  const fix = (obj, key) => {
    if (obj && typeof obj[key] === 'string' && obj[key] && !isEscaped(obj[key])) {
      obj[key] = escapeHtml(obj[key]);
      changes++;
    }
  };

  (db.posts || []).forEach(p => fix(p, 'content'));
  (db.topics || []).forEach(t => fix(t, 'title'));
  Object.values(db.users || {}).forEach(u => ['forumName', 'status', 'about', 'gameNick'].forEach(k => fix(u, k)));
  (db.mediaSubmissions || []).forEach(m => ['title', 'author', 'type', 'org', 'description', 'reason'].forEach(k => fix(m, k)));
  (db.radioTracks || []).forEach(t => ['title', 'artist', 'reviewReason'].forEach(k => fix(t, k)));
  (db.radioRequests || []).forEach(r => ['trackTitle', 'artist'].forEach(k => fix(r, k)));
  (db.radioReports || []).forEach(r => fix(r, 'details'));
  (db.notifications || []).forEach(n => ['title', 'text'].forEach(k => fix(n, k)));
  (db.sections || []).forEach(s => ['title', 'cat', 'desc', 'template'].forEach(k => fix(s, k)));
  (db.prefixes || []).forEach(p => fix(p, 'name'));

  if (changes > 0) {
    console.log(`Найдено опасных тегов: ${changes}. Экранирую...`);
    await pool.query('UPDATE podolsk_forum_state SET data = $1::jsonb, rev = rev + 1, updated_at = NOW() WHERE id = 1', [JSON.stringify(db)]);
    console.log('✅ Готово! Все старые сообщения обезврежены.');
  } else {
    console.log('✅ Всё уже чисто, миграция не требуется.');
  }
  await pool.end();
}

run().catch(err => console.error('Ошибка:', err.message));