'use strict';
/* ============================================================
   PODOLSK RP · СЕРВЕР ФОРУМА (ЗАЩИЩЁННАЯ ВЕРСИЯ)
   Требуется Node.js 18.17+.
   Запуск: node server.js
   Переменные окружения — см. README в конце файла.
============================================================ */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Core = require('./public/core.js');
const parseByteRange = require('./byte-range.js');
const { Client, GatewayIntentBits } = require('discord.js');

/* ---------- .env ---------- */
(function loadEnv() {
  try {
    fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split(/\r?\n/).forEach(line => {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    });
  } catch { /* .env необязателен */ }
})();

const env = process.env;
const PORT = +env.PORT || 3000;
const BASE_URL = (env.BASE_URL || ((env.RAILWAY_ENVIRONMENT || env.RAILWAY_ENVIRONMENT_NAME || env.RAILWAY_PROJECT_ID) ? 'https://podolskrp.online' : `http://localhost:${PORT}`)).replace(/\/$/, '');
const SECURE = BASE_URL.startsWith('https://');
const CLIENT_ID = env.DISCORD_CLIENT_ID || '';
const CLIENT_SECRET = env.DISCORD_CLIENT_SECRET || '';
const OWNER_ID = env.OWNER_DISCORD_ID || '';
const MEDIA_WEBHOOK_URL = env.MEDIA_WEBHOOK_URL || '';
const PUNISHMENTS_WEBHOOK_URL = String(env.PUNISHMENTS_WEBHOOK_URL || '').trim();
const MENTIONS_WEBHOOK_URL = String(env.DISCORD_MENTIONS_WEBHOOK_URL || env.MENTIONS_WEBHOOK_URL || '').trim();
const MENTIONS_CHANNEL_ID = String(env.DISCORD_MENTIONS_CHANNEL_ID || env.MENTIONS_CHANNEL_ID || '').trim();
const GAME_SYNC_TOKEN = String(env.GAME_SYNC_TOKEN || env.RESTART_NOTICE_TOKEN || '').trim();
const RESTART_NOTICE_TOKEN = String(env.RESTART_NOTICE_TOKEN || '').trim();
const DISCORD_ROLE_MAP = (() => {
  if (!env.DISCORD_ROLE_MAP) return {};
  let map;
  try { map = JSON.parse(env.DISCORD_ROLE_MAP); }
  catch { throw new Error('DISCORD_ROLE_MAP должен быть JSON: {"discord_role_id":"forum_role_id"}'); }
  if (!map || Array.isArray(map) || typeof map !== 'object') throw new Error('DISCORD_ROLE_MAP должен быть JSON-объектом');
  for (const [discordId, forumId] of Object.entries(map)) {
    if (!/^\d{15,22}$/.test(discordId) || typeof forumId !== 'string' || !/^[\w-]{1,40}$/.test(forumId) || forumId === 'owner') {
      throw new Error('DISCORD_ROLE_MAP содержит неверный ID или недопустимую роль форума');
    }
  }
  return map;
})();
const INVITE = env.DISCORD_INVITE || 'https://discord.gg/ZqnjHgFE4A';
const INVITE_CODE = INVITE.split('/').pop().split('?')[0];
const REQUIRE_GUILD = env.REQUIRE_GUILD !== 'false';
const DISCORD_API = (env.DISCORD_API || 'https://discord.com/api/v10').replace(/\/$/, '');
const DISCORD_AUTH_URL = env.DISCORD_AUTH_URL || 'https://discord.com/oauth2/authorize';
const DATA_FILE = path.resolve(__dirname, env.DATA_FILE || 'data/forum.json');
const DATABASE_URL = env.DATABASE_URL || env.POSTGRES_URL || '';
const PUBLIC_DIR = path.join(__dirname, 'public');
const SESSION_DAYS = 30;
const UPLOAD = { imageMax: Math.round((+env.MAX_IMAGE_MB || 10) * 1048576), videoMax: Math.round((+env.MAX_VIDEO_MB || 40) * 1048576), perPost: Core.MAX_ATT };
const UPLOAD_DIR = path.join(path.dirname(DATA_FILE), 'uploads');
const BOOT_ID = crypto.randomBytes(8).toString('hex');
let GUILD_ID = env.GUILD_ID || '';
const ON_RAILWAY = !!(env.RAILWAY_ENVIRONMENT || env.RAILWAY_ENVIRONMENT_NAME || env.RAILWAY_PROJECT_ID);
const TRUST_PROXY = ON_RAILWAY || env.TRUST_PROXY === 'true';

/* ---------- жёсткие лимиты ---------- */
const LIMITS = {
  apiReadPerMin: 600,        // обычные GET /api/*
  apiMutatePerMin: 200,      // POST/DELETE /api/*
  authPerMin: 50,            // OAuth start/callback
  uploadPerMin: 50,         // любые загрузки
  jsonBodyBytes: 64 * 1024, // JSON тело запроса
  textMax: 2000,            // длина сообщения/темы
  urlMax: 2048,
  headerCount: 100,
  headerSize: 16 * 1024,
  ssePerIp: 32,
  rateMapMaxEntries: 50_000
};

/* ---------- база ---------- */
let db;
let pgPool = null;
try { db = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); console.log('Локальная копия базы загружена:', DATA_FILE); }
catch { db = Core.seed(); console.log('Локальная база не найдена; подготовлены начальные данные'); }
db.sessions = db.sessions || {};

const sectionCopy = {
  news: 'Важные новости Podolsk RP, планы команды и события, которые нельзя пропустить',
  rules: 'Что изменилось в правилах, почему это важно и с какого момента действует',
  talk: 'Знакомьтесь, собирайте компанию, делитесь историями и обсуждайте жизнь проекта',
  bio: 'Истории персонажей: прошлое, характер, цели и место в жизни города'
};
for (const section of (db.sections || [])) if (sectionCopy[section.id]) section.desc = sectionCopy[section.id];

const welcome = (db.topics || []).find(t => t.authorId === '0' && t.sectionId === 'news' && t.title === 'Добро пожаловать на форум Podolsk RP');
if (welcome) {
  welcome.title = 'Добро пожаловать в Podolsk RP — начни свою историю';
  const firstPost = (db.posts || []).find(post => post.topicId === welcome.id);
  if (firstPost && firstPost.authorId === '0') firstPost.content = 'Рады видеть тебя на форуме Podolsk RP! Здесь рождаются игровые истории, собираются команды, обсуждаются события и публикуются важные новости проекта.\n\nС чего начать: загляни в правила, представься в игровом разделе и найди тех, с кем захочется разделить свою историю.\n\nОфициальные объявления публикует команда проекта. По личным обращениям используй профильные разделы — их содержимое доступно автору и администрации.';
}
const oldRulesPost = (db.topics || []).find(t => t.authorId === '0' && t.sectionId === 'rules' && t.title === 'Правила обновлены 28.11.2026');
if (oldRulesPost) {
  oldRulesPost.title = 'Важное обновление правил — ознакомьтесь с актуальной редакцией';
  const firstPost = (db.posts || []).find(post => post.topicId === oldRulesPost.id);
  if (firstPost && firstPost.authorId === '0') firstPost.content = 'Мы обновили формулировки и уточнили отдельные положения правил. Перед следующей игровой сессией загляните на страницу «Правила» и проверьте актуальную редакцию.\n\nЕсли заметили противоречие или хотите уточнить пункт — задайте вопрос в соответствующем разделе форума.';
}

/* ---------- сохранение ---------- */
const storage = { kind: 'file', rev: 0, dirty: false, saving: false, lastSaveAt: null, lastError: '', lastErrorAt: null, failures: 0, conflicts: 0, startedAt: Date.now() };
let saveTimer = null, retryTimer = null, savePromise = null;

const noNul = (k, v) => (typeof v === 'string' && v.indexOf('\u0000') !== -1 ? v.replace(/\u0000/g, '') : v);
const serialize = data => JSON.stringify(data, noNul);

async function writeOnce() {
  const snapshot = serialize(db);
  if (!pgPool) {
    fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
    const tmp = DATA_FILE + '.tmp';
    fs.writeFileSync(tmp, snapshot);
    fs.renameSync(tmp, DATA_FILE);
    return;
  }
  const r = await pgPool.query(
    'UPDATE podolsk_forum_state SET data = $1::jsonb, rev = rev + 1, updated_at = NOW() WHERE id = 1 AND rev = $2 RETURNING rev',
    [snapshot, storage.rev]
  );
  if (r.rowCount) { storage.rev = Number(r.rows[0].rev); return; }
  storage.conflicts++;
  const cur = await pgPool.query('SELECT data, rev FROM podolsk_forum_state WHERE id = 1');
  if (!cur.rowCount) {
    await pgPool.query('INSERT INTO podolsk_forum_state (id, data, rev, updated_at) VALUES (1, $1::jsonb, 1, NOW())', [snapshot]);
    storage.rev = 1; return;
  }
  db = Core.migrate(cur.rows[0].data); db.sessions = db.sessions || {};
  storage.rev = Number(cur.rows[0].rev);
  console.error(`⚠ PostgreSQL: данные изменил другой экземпляр сервера (rev ${storage.rev}). Загружено актуальное состояние.`);
}

function saveNow() {
  clearTimeout(saveTimer); saveTimer = null;
  if (savePromise) { storage.dirty = true; return savePromise.then(() => storage.dirty ? saveNow() : undefined); }
  storage.dirty = false; storage.saving = true;
  savePromise = (async () => {
    try {
      await writeOnce();
      storage.lastSaveAt = Date.now(); storage.failures = 0;
      if (storage.lastError) { console.log('Сохранение базы восстановлено'); storage.lastError = ''; }
    } catch (err) {
      storage.dirty = true; storage.failures++;
      storage.lastError = err.message; storage.lastErrorAt = Date.now();
      console.error(`Ошибка сохранения базы (попытка ${storage.failures}):`, err.message);
      clearTimeout(retryTimer);
      retryTimer = setTimeout(() => { saveNow().catch(() => {}); }, Math.min(30000, 5000 * storage.failures));
      throw err;
    } finally { storage.saving = false; savePromise = null; }
  })();
  return savePromise;
}
const scheduleSave = () => {
  storage.dirty = true;
  if (!saveTimer) saveTimer = setTimeout(() => { saveNow().catch(() => {}); }, 400);
};

async function initDatabase() {
  if (!DATABASE_URL) {
    if (ON_RAILWAY) {
      console.error('█████ ВНИМАНИЕ: DATABASE_URL НЕ ЗАДАН НА RAILWAY █████');
      console.error('Добавьте DATABASE_URL = ${{Postgres.DATABASE_URL}} в переменные сервиса.');
    } else console.warn('DATABASE_URL не задан — используется локальный JSON-файл.');
    await saveNow();
    return;
  }
  storage.kind = 'postgres';
  const { Pool } = require('pg');
  pgPool = new Pool({
    connectionString: DATABASE_URL,
    ssl: env.PGSSL === 'disable' ? false : { rejectUnauthorized: false },
    max: 5, idleTimeoutMillis: 30000, connectionTimeoutMillis: 10000
  });
  await pgPool.query(`
    CREATE TABLE IF NOT EXISTS podolsk_forum_state (
      id SMALLINT PRIMARY KEY CHECK (id = 1),
      data JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pgPool.query(`
    CREATE TABLE IF NOT EXISTS podolsk_forum_files (
      id TEXT PRIMARY KEY,
      mime TEXT NOT NULL,
      size INTEGER NOT NULL,
      data BYTEA NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pgPool.query('ALTER TABLE podolsk_forum_state ADD COLUMN IF NOT EXISTS rev BIGINT NOT NULL DEFAULT 0');
  pgPool.on('error', err => console.error('PostgreSQL: ошибка соединения в пуле:', err.message));
  const result = await pgPool.query('SELECT data, rev FROM podolsk_forum_state WHERE id = 1');
  if (result.rowCount) {
    db = result.rows[0].data;
    db.sessions = db.sessions || {};
    storage.rev = Number(result.rows[0].rev);
    console.log(`PostgreSQL: состояние форума загружено (rev ${storage.rev}, участников: ${Object.keys(db.users || {}).length})`);
  } else {
    await pgPool.query('INSERT INTO podolsk_forum_state (id, data, rev, updated_at) VALUES (1, $1::jsonb, 0, NOW())', [serialize(db)]);
    console.log('PostgreSQL: создана таблица состояния; начальные данные импортированы');
  }
}

async function shutdown(signal) {
  console.log(`Получен ${signal}, сохраняю данные…`);
  clearTimeout(retryTimer);
  for (let i = 0; i < 3; i++) {
    try { await saveNow(); break; }
    catch (e) { console.error('Не удалось сохранить базу:', e.message); await new Promise(r => setTimeout(r, 1000)); }
  }
  if (discordRoleClient) discordRoleClient.destroy();
  if (forumAdminBotClient) forumAdminBotClient.destroy();
  try { if (pgPool) await pgPool.end(); } catch {}
  process.exit(0);
}
['SIGINT', 'SIGTERM'].forEach(sig => process.on(sig, () => { shutdown(sig); }));

/* ---------- вложения ---------- */
const FILE_ID = /^[a-f0-9]{24}$/;
async function putBlob(id, mime, buf) {
  if (pgPool) return void await pgPool.query('INSERT INTO podolsk_forum_files (id, mime, size, data) VALUES ($1, $2, $3, $4)', [id, mime, buf.length, buf]);
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  fs.writeFileSync(path.join(UPLOAD_DIR, id), buf);
}
async function getBlob(id) {
  if (!FILE_ID.test(id)) return null;
  if (pgPool) { const r = await pgPool.query('SELECT data FROM podolsk_forum_files WHERE id = $1', [id]); return r.rowCount ? r.rows[0].data : null; }
  try { return fs.readFileSync(path.join(UPLOAD_DIR, id)); } catch { return null; }
}
async function delBlob(id) {
  if (!FILE_ID.test(id)) return;
  if (pgPool) await pgPool.query('DELETE FROM podolsk_forum_files WHERE id = $1', [id]);
  else { try { fs.unlinkSync(path.join(UPLOAD_DIR, id)); } catch {} }
}
async function publishMediaSubmission(submission) {
  const file = submission.url ? null : db.files && db.files[submission.fileId];
  if (!submission.url && (!file || file.dead)) throw new Error('Файл заявки не найден');
  const data = file ? await getBlob(file.id) : null;
  if (file && !data) throw new Error('Файл заявки не найден в хранилище');
  const fields = [
    { name: 'Игровой ник', value: String(submission.author || 'Не указан').slice(0, 1024), inline: false },
    { name: 'Формат', value: String(submission.type || 'Видео').slice(0, 100), inline: false }
  ];
  if (submission.org) fields.push({ name: 'Организация', value: String(submission.org).slice(0, 1024), inline: false });
  const applicant = String(db.users[submission.userId] && (db.users[submission.userId].displayName || db.users[submission.userId].username) || submission.userId).slice(0, 100);
  fields.push({ name: 'Автор заявки', value: applicant, inline: false });
  const payload = {
    username: 'Podolsk RP · Media',
    allowed_mentions: { parse: [] },
    content: submission.url ? '🎬 Новое видео от медиа-партнёра' : undefined,
    embeds: [{
      title: `🎬 ${String(submission.title).slice(0, 256)}`,
      url: submission.url || undefined,
      description: String(submission.description || 'Новый видеоматериал прошёл проверку и опубликован командой проекта.').slice(0, 4096),
      color: 0x5865f2, fields,
      footer: { text: 'Podolsk RP · Медиа-партнёры' },
      timestamp: new Date().toISOString()
    }]
  };
  const url = new URL(MEDIA_WEBHOOK_URL);
  url.searchParams.set('wait', 'true');
  let response;
  if (data) {
    const form = new FormData();
    form.append('payload_json', JSON.stringify(payload));
    form.append('files[0]', new Blob([data], { type: file.mime }), file.name || 'video');
    response = await fetch(url, { method: 'POST', body: form });
  } else {
    response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
  }
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error('Discord вернул HTTP ' + response.status + (result.message ? ': ' + result.message : ''));
  return result;
}

const DISCORD_SPAM_LOG_CHANNEL_ID = (env.DISCORD_SPAM_LOG_CHANNEL_ID || '').trim();
const DISCORD_MOD_LOG_CHANNEL_ID = (env.DISCORD_MOD_LOG_CHANNEL_ID || DISCORD_SPAM_LOG_CHANNEL_ID || '').trim();
const DISCORD_APPEALS_CHANNEL_ID = (env.DISCORD_APPEALS_CHANNEL_ID || DISCORD_SPAM_LOG_CHANNEL_ID || '').trim();
const DISCORD_ACTIVITY_LOG_CHANNEL_ID = (env.DISCORD_ACTIVITY_LOG_CHANNEL_ID || '').trim();
const DISCORD_SPAM_LOG_BOT_TOKEN = (env.DISCORD_SPAM_LOG_BOT_TOKEN || env.DISCORD_BOT_TOKEN || '').replace(/^["']|["']$/g, '').replace(/^Bot\s+/i, '').trim();
const DISCORD_SPAM_LOG_WEBHOOK = (env.DISCORD_SPAM_LOG_WEBHOOK || '').trim();

const activityLogQueue = [];
let activityLogTimer = null;
const forumVisitSeen = new Map();
function shouldLogForumVisit(key) {
  const now = Date.now();
  const prev = forumVisitSeen.get(key) || 0;
  if (now - prev < 10 * 60 * 1000) return false;
  forumVisitSeen.set(key, now);
  if (forumVisitSeen.size > 2000) {
    for (const [k, ts] of forumVisitSeen) {
      if (now - ts > 15 * 60 * 1000) forumVisitSeen.delete(k);
    }
  }
  return true;
}
function formatActorLabel(actor, ip) {
  if (actor && actor.id) {
    const name = actor.displayName || actor.username || actor.id;
    const tag = actor.username ? ` (@${actor.username})` : '';
    return `**${name}**${tag} (<@${actor.id}>)`;
  }
  return `Гость (${ip || 'unknown'})`;
}
function flushActivityLogQueue() {
  if (activityLogTimer || !activityLogQueue.length) return;
  activityLogTimer = setTimeout(async () => {
    activityLogTimer = null;
    const item = activityLogQueue.shift();
    if (item) {
      await sendDiscordSpamLog(item).catch(() => {});
    }
    if (activityLogQueue.length) flushActivityLogQueue();
  }, 260);
  if (activityLogTimer.unref) activityLogTimer.unref();
}
function sendDiscordActivityLog({ title, description = '', color = 0x58a6ff, fields = [], actor = null, ip = '', url = '' }) {
  if (!DISCORD_ACTIVITY_LOG_CHANNEL_ID || !DISCORD_SPAM_LOG_BOT_TOKEN) return;
  if (activityLogQueue.length >= 120) activityLogQueue.shift();
  const extraFields = [];
  if (actor && actor.id) extraFields.push({ name: 'Участник', value: `${actor.displayName || actor.username || actor.id} (<@${actor.id}>)`, inline: true });
  else if (ip) extraFields.push({ name: 'Гость', value: `IP: ${ip}`, inline: true });
  if (ip && actor && actor.id) extraFields.push({ name: 'IP', value: String(ip), inline: true });
  activityLogQueue.push({
    channelId: DISCORD_ACTIVITY_LOG_CHANNEL_ID,
    title: String(title || 'Действие на форуме').slice(0, 256),
    description: String(description || formatActorLabel(actor, ip)).slice(0, 2000),
    color,
    fields: [...extraFields, ...fields].slice(0, 10),
    url
  });
  flushActivityLogQueue();
}
function describeRadioAction(method, p, body = {}, resData = {}, actor = null) {
  const who = formatActorLabel(actor, '');
  if (p === '/api/radio/player/play') return { title: '▶️ Радио: включён трек', description: `${who} запустил в эфир трек **${resData.track || body.trackId || '—'}**.`, color: 0x3fb950 };
  if (p === '/api/radio/player/next') return { title: '⏭ Радио: переключён трек', description: `${who} переключил эфир на **${resData.track || 'следующий трек'}**.`, color: 0x58a6ff };
  if (p === '/api/radio/player/skip') return { title: '⏭ Радио: автопропуск трека', description: `${who} сообщил о пропуске трека.`, color: 0xd29922 };
  if (p === '/api/radio/player/advertisement') return { title: '📢 Радио: запущена реклама', description: `${who} включил рекламную паузу в эфире.`, color: 0xa371f7 };
  if (p === '/api/radio/player/winter-vibe') return { title: resData.winterVibe ? '❄ Радио: включён «Зимний вайб»' : '❄ Радио: выключен «Зимний вайб»', description: `${who} переключил новогодний режим.`, color: 0x7dd3fc };
  if (p === '/api/radio/player/mood') return { title: '🎨 Радио: сменена атмосфера', description: `${who} выбрал настроение волны: **${body.mood || 'auto'}**.`, color: 0x58a6ff };
  if (p === '/api/radio/player/soundboard') return { title: '🔊 Радио: саундборд', description: `${who} нажал эффект **${body.effect || '—'}**.`, color: 0xf59e0b };
  if (p === '/api/radio/player/announcement') return { title: '📣 Радио: объявление в эфир', description: `${who} выпустил баннер: «${String(body.text || '').slice(0, 200)}»`, color: 0xf85149 };
  if (p === '/api/radio/player/volume') return { title: '🔉 Радио: изменена громкость', description: `${who} установил общую громкость **${Math.round((Number(body.volume) || 0) * 100)}%**.`, color: 0x58a6ff };
  if (p === '/api/radio/player/queue/move') return { title: '↕️ Радио: изменена очередь', description: `${who} сдвинул заявку в очереди.`, color: 0x58a6ff };
  if (p === '/api/radio/player/queue/random') return { title: '🎲 Радио: случайный трек', description: `${who} добавил в очередь случайный трек **${resData.title || ''}**.`, color: 0x58a6ff };
  if (p === '/api/radio/live/start') return { title: '🎙 Радио: ведущий вышел в прямой эфир', description: `${who} включил голосовой эфир.`, color: 0x3fb950 };
  if (p === '/api/radio/live/stop') return { title: '🎙 Радио: прямой эфир завершён', description: `${who} выключил голосовой эфир.`, color: 0xf85149 };
  if (p === '/api/radio/schedule' && method === 'POST') return { title: '📅 Радио: бронь эфира', description: `${who} запланировал шоу **«${String(body.title || '').slice(0, 80)}»**.`, color: 0x58a6ff };
  if (p.startsWith('/api/radio/schedule/') && method === 'DELETE') return { title: '📅 Радио: отменена бронь эфира', description: `${who} удалил слот из расписания.`, color: 0xd29922 };
  return null;
}
function describeCoreApiActivity(method, p, body = {}, resData = {}, actor = null) {
  const who = formatActorLabel(actor, '');
  if (p === '/api/forum/topics' && method === 'POST') return { title: '📝 Создана новая тема', description: `${who} создал тему **«${String(body.title || resData.title || resData.id || '—').slice(0, 120)}»**.`, color: 0x3fb950, url: resData.id ? `${BASE_URL}/#/topic/${resData.id}` : '' };
  if (/^\/api\/forum\/topics\/[\w-]+\/posts$/.test(p) && method === 'POST') return { title: '💬 Новый ответ в теме', description: `${who} оставил сообщение в теме \`${p.split('/')[4]}\`.`, color: 0x58a6ff };
  if (/^\/api\/forum\/topics\/[\w-]+$/.test(p) && method === 'DELETE') return { title: '🗑 Удалена тема', description: `${who} удалил тему \`${p.split('/')[4]}\`.`, color: 0xf85149 };
  if (/^\/api\/forum\/topics\/[\w-]+$/.test(p) && method === 'PATCH') return { title: '🛠 Изменена тема', description: `${who} обновил тему \`${p.split('/')[4]}\`.`, color: 0xd29922 };
  if (/^\/api\/forum\/posts\/[\w-]+$/.test(p) && method === 'DELETE') return { title: '🗑 Удалён пост', description: `${who} удалил сообщение \`${p.split('/')[4]}\`.`, color: 0xf85149 };
  if (/^\/api\/forum\/posts\/[\w-]+$/.test(p) && method === 'PATCH') return { title: '✏️ Отредактирован пост', description: `${who} изменил сообщение \`${p.split('/')[4]}\`.`, color: 0xd29922 };
  if (/\/react$/.test(p) && method === 'POST') return { title: '👍 Реакция на сообщение', description: `${who} поставил реакцию **${body.emoji || '👍'}**.`, color: 0x58a6ff };
  if (p === '/api/radio/requests' && method === 'POST') return { title: '🎵 Заказан трек на радио', description: `${who} заказал композицию в эфир.`, color: 0x3fb950 };
  if (p === '/api/radio/greetings' && method === 'POST') return { title: '💌 Отправлен привет на радио', description: `${who} передал привет${body.to ? ` для **${String(body.to).slice(0, 50)}**` : ''}: «${String(body.text || '').slice(0, 140)}»`, color: 0xa371f7 };
  if (/^\/api\/radio\/greetings\/[\w-]+\/review$/.test(p)) return { title: body.status === 'approved' ? '✅ Привет одобрен в эфир' : '❌ Привет отклонён', description: `${who} проверил привет.`, color: body.status === 'approved' ? 0x3fb950 : 0xf85149 };
  if (p === '/api/radio/reports' && method === 'POST') return { title: '⚠️ Жалоба на трек радио', description: `${who} пожаловался на трек (${body.issue || 'other'}).`, color: 0xd29922 };
  if (p === '/api/support/tickets' && method === 'POST') return { title: '🎫 Создан тикет в поддержку', description: `${who} создал тикет **#${resData.ticket ? resData.ticket.id : '—'}** (Roblox: \`@${String(body.robloxNick || '').replace(/^@/, '')}\`).`, color: 0x3fb950, url: `${BASE_URL}/#/support` };
  if (/^\/api\/support\/tickets\/[\w-]+$/.test(p) && method === 'DELETE') return { title: '🗑 Удалён тикет поддержки', description: `${who} удалил тикет **#${resData.deletedId || p.split('/')[4]}**.`, color: 0xf85149 };
  if (/^\/api\/support\/tickets\/[\w-]+\/delete$/.test(p) && method === 'POST') return { title: '🗑 Удалён тикет поддержки', description: `${who} удалил тикет **#${resData.deletedId || p.split('/')[4]}**.`, color: 0xf85149 };
  if (/^\/api\/support\/users\/[\w-]+\/block$/.test(p) && method === 'POST') return { title: '🚫 Блокировка в поддержке', description: `${who} ограничил доступ к поддержке для <@${p.split('/')[4]}>${body.reason ? `: ${String(body.reason).slice(0, 120)}` : ''}.`, color: 0xf85149 };
  if (/^\/api\/support\/users\/[\w-]+\/unblock$/.test(p) && method === 'POST') return { title: '🔓 Разблокировка в поддержке', description: `${who} снял ограничение поддержки для <@${p.split('/')[4]}>.`, color: 0x3fb950 };
  if (p.startsWith('/api/support') && method === 'POST') return { title: '🎫 Действие в поддержке', description: `${who} отправил запрос/сообщение в тикетах.`, color: 0x58a6ff };
  if (/^\/api\/admin\/users\/[\w-]+\/ban$/.test(p)) return { title: resData.banned ? '🔒 Бан участника' : '🔓 Разбан участника', description: `${who} ${resData.banned ? 'заблокировал' : 'разблокировал'} **${resData.targetName || resData.targetId || '—'}**.`, color: resData.banned ? 0xf85149 : 0x3fb950 };
  if (/^\/api\/admin\/users\/[\w-]+\/delete-topics$/.test(p)) return { title: '🧹 Удалены все темы игрока', description: `${who} удалил темы игрока (${resData.deletedTopics || 0} тем).`, color: 0xf85149 };
  if (/^\/api\/admin\/users\/[\w-]+\/delete-all$/.test(p)) return { title: '🧹 Удалено всё от игрока', description: `${who} удалил все материалы игрока **${resData.targetName || resData.targetId || '—'}** (всего: ${resData.totalDeleted || 0}).`, color: 0xf85149 };
  if (p === '/api/profile' && (method === 'POST' || method === 'PATCH')) return { title: '👤 Обновлён профиль', description: `${who} изменил данные своего профиля.`, color: 0x58a6ff };
  if (p === '/api/notifications/read') return null;
  if (p === '/api/radio/player/duration') return null;
  return { title: `⚡ Действие: ${method} ${p}`, description: `${who} выполнил запрос \`${method} ${p}\`.`, color: 0x8b949e };
}

async function sendDiscordSpamLog({ channelId, title, description, color = 0xf85149, fields = [], components = [], url }) {
  const targetChannelId = String(channelId || DISCORD_SPAM_LOG_CHANNEL_ID || '').trim();
  const embed = {
    title: String(title || 'Лог форума').slice(0, 256),
    description: String(description || '').slice(0, 2000),
    color,
    fields: fields.slice(0, 10).map(f => ({
      name: String(f.name || '—').slice(0, 256),
      value: String(f.value || '—').slice(0, 1024),
      inline: !!f.inline
    })),
    timestamp: new Date().toISOString(),
    footer: { text: 'Podolsk RP · Бот форума' }
  };
  if (url) embed.url = String(url);
  const payload = { embeds: [embed] };
  if (Array.isArray(components) && components.length) payload.components = components.slice(0, 5);
  try {
    if (targetChannelId && DISCORD_SPAM_LOG_BOT_TOKEN) {
      const r = await fetch(`https://discord.com/api/v10/channels/${encodeURIComponent(targetChannelId)}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bot ${DISCORD_SPAM_LOG_BOT_TOKEN}` },
        body: JSON.stringify(payload)
      });
      if (!r.ok) {
        const txt = await r.text().catch(() => '');
        console.warn('Ошибка отправки лога в Discord-канал:', r.status, txt);
        return { ok: false, reason: 'HTTP ' + r.status };
      }
      return { ok: true };
    }
    if (DISCORD_SPAM_LOG_WEBHOOK) {
      const r = await fetch(DISCORD_SPAM_LOG_WEBHOOK, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ embeds: [embed] })
      });
      if (!r.ok) {
        console.warn('Ошибка отправки вебхука лога:', r.status);
        return { ok: false, reason: 'HTTP ' + r.status };
      }
      return { ok: true };
    }
    return { ok: false, reason: 'Канал логов Discord не задан' };
  } catch (e) {
    console.warn('Не удалось отправить лог в Discord:', e.message);
    return { ok: false, reason: e.message };
  }
}

async function sendPunishmentWebhook(item, action) {
  if (!item) return { ok: false, reason: 'Нет данных' };
  if (!PUNISHMENTS_WEBHOOK_URL) {
    console.warn('PUNISHMENTS_WEBHOOK_URL не задан — вебхук наказаний не отправлен');
    return { ok: false, reason: 'Не задана переменная PUNISHMENTS_WEBHOOK_URL' };
  }
  const labels = { warn: 'Предупреждение', mute: 'Мут', kick: 'Кик', jail: 'Деморган', ban: 'Бан' };
  const isRevoke = action === 'revoked';
  const dur = item.durationMin > 0 ? `${item.durationMin} мин.` : (item.type === 'ban' || item.type === 'mute' || item.type === 'jail' ? 'Навсегда' : '—');
  const nick = String(item.robloxNick || '').replace(/^@/, '').trim();
  const actor = String(isRevoke ? item.revokedBy : item.issuedBy).slice(0, 80);
  const cleanTicket = String(item.ticketId || '').trim().replace(/^#/, '');
  const ticketUrl = `${BASE_URL}/#/support`;
  const ticketPart = cleanTicket ? ` · [${cleanTicket}](<${ticketUrl}>)` : '';
  const durCmd = item.durationMin > 0 ? `${item.durationMin}м` : 'навсегда';
  const reasonText = String(isRevoke ? (item.revokeReason || 'Снято администрацией') : item.reason).slice(0, 400);
  let cmdLine = '';
  if (isRevoke) {
    if (item.type === 'ban') cmdLine = `p!разбан ${nick} Снято с форума (${actor})${ticketPart}: ${reasonText}`;
    else if (item.type === 'mute') cmdLine = `p!размут ${nick} Снято с форума (${actor})${ticketPart}`;
    else if (item.type === 'jail') cmdLine = `p!выпустить ${nick} Снято с форума (${actor})${ticketPart}: ${reasonText}`;
    else cmdLine = `p!снятьварны ${nick} Снято с форума (${actor})${ticketPart}`;
  } else {
    if (item.type === 'ban') cmdLine = `p!бан ${nick} ${durCmd} Выдача с форума (${actor})${ticketPart}: ${reasonText}`;
    else if (item.type === 'mute') cmdLine = `p!мут ${nick} ${durCmd} Выдача с форума (${actor})${ticketPart}: ${reasonText}`;
    else if (item.type === 'kick') cmdLine = `p!кик ${nick} Выдача с форума (${actor})${ticketPart}: ${reasonText}`;
    else if (item.type === 'jail') cmdLine = `p!деморган ${nick} ${durCmd} Выдача с форума (${actor})${ticketPart}: ${reasonText}`;
    else cmdLine = `p!варн ${nick} Выдача с форума (${actor})${ticketPart}: ${reasonText}`;
  }
  const payload = { content: cmdLine };
  try {
    const res = await fetch(PUNISHMENTS_WEBHOOK_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) {
      const errTxt = await res.text().catch(() => '');
      console.error('Punishments webhook HTTP', res.status, errTxt);
      return { ok: false, reason: 'Discord HTTP ' + res.status };
    }
    return { ok: true };
  } catch (e) {
    console.error('Punishments webhook error:', e.message);
    return { ok: false, reason: e.message };
  }
}

async function sendMentionDiscord(dispatch) {
  if (!dispatch || !Array.isArray(dispatch.targets) || !dispatch.targets.length) return { ok: false, reason: 'no_targets' };
  const topicUrl = `${BASE_URL}/#/topic/${encodeURIComponent(dispatch.topicId)}`;
  const discordIds = dispatch.targets.filter(t => t.isDiscordId).map(t => String(t.id));
  const pings = dispatch.targets.map(t => t.isDiscordId ? `<@${t.id}>` : `**@${t.name}**`).join(' ');
  const payload = {
    content: `${pings} — вас упомянули на форуме: ${topicUrl}`,
    allowed_mentions: { parse: [], users: discordIds },
    embeds: [{
      color: 0x3b82f6,
      title: String(dispatch.topicTitle || 'Сообщение на форуме').slice(0, 200),
      url: topicUrl,
      description: dispatch.snippet ? `${dispatch.snippet}${dispatch.snippet.length >= 220 ? '…' : ''}` : 'Перейдите по ссылке, чтобы прочитать сообщение.',
      footer: { text: `Упомянул: ${dispatch.authorName || 'Участник'}` },
      timestamp: new Date().toISOString()
    }]
  };
  if (MENTIONS_WEBHOOK_URL) {
    try {
      const res = await fetch(MENTIONS_WEBHOOK_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (!res.ok) {
        const errTxt = await res.text().catch(() => '');
        console.error('Mentions webhook HTTP', res.status, errTxt);
        return { ok: false, reason: 'Discord HTTP ' + res.status };
      }
      return { ok: true };
    } catch (e) {
      console.error('Mentions webhook error:', e.message);
      return { ok: false, reason: e.message };
    }
  }
  if (MENTIONS_CHANNEL_ID && BOT_TOKEN) {
    try {
      await discord(`/channels/${encodeURIComponent(MENTIONS_CHANNEL_ID)}/messages`, {
        method: 'POST',
        headers: { Authorization: 'Bot ' + BOT_TOKEN, 'content-type': 'application/json' },
        body: JSON.stringify(payload)
      });
      return { ok: true };
    } catch (e) {
      console.error('Mentions channel error:', e.message);
      return { ok: false, reason: e.message };
    }
  }
  return { ok: false, reason: 'Не задан DISCORD_MENTIONS_WEBHOOK_URL или DISCORD_MENTIONS_CHANNEL_ID' };
}

function collectFiles() {
  const ids = Core.gcFiles(db);
  if (ids.length) { scheduleSave(); ids.forEach(id => delBlob(id).catch(e => console.error('Не удалось удалить файл', id, e.message))); }
}
async function sweepBlobs() {
  try {
    const known = new Set(Object.keys(db.files || {}));
    for (const track of db.radioTracks || []) {
      known.add(track.fileId);
      if (track.coverFileId) known.add(track.coverFileId);
    }
    let ids;
    if (pgPool) ids = (await pgPool.query("SELECT id FROM podolsk_forum_files WHERE created_at < NOW() - INTERVAL '1 day'")).rows.map(r => r.id);
    else {
      ids = [];
      if (fs.existsSync(UPLOAD_DIR)) for (const n of fs.readdirSync(UPLOAD_DIR)) { try { if (Date.now() - fs.statSync(path.join(UPLOAD_DIR, n)).mtimeMs > 864e5) ids.push(n); } catch {} }
    }
    for (const id of ids) if (FILE_ID.test(id) && !known.has(id)) await delBlob(id);
  } catch (e) { console.error('Очистка файлов:', e.message); }
}
setInterval(() => { collectFiles(); sweepBlobs(); }, 3600e3).unref();

const HEIF_BRANDS = ['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1', 'avif', 'avis'];
function sniff(b) {
  if (b.length < 16) return null;
  const at = (o, n) => b.toString('latin1', o, o + n);
  if (b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) return { mime: 'image/jpeg', kind: 'image' };
  if (b[0] === 0x89 && at(1, 3) === 'PNG') return { mime: 'image/png', kind: 'image' };
  if (at(0, 4) === 'GIF8') return { mime: 'image/gif', kind: 'image' };
  if (at(0, 4) === 'RIFF' && at(8, 4) === 'WEBP') return { mime: 'image/webp', kind: 'image' };
  if (b[0] === 0x1A && b[1] === 0x45 && b[2] === 0xDF && b[3] === 0xA3) return { mime: 'video/webm', kind: 'video' };
  if (at(4, 4) === 'ftyp') {
    const brand = at(8, 4);
    if (HEIF_BRANDS.includes(brand)) return null;
    return { mime: brand === 'qt  ' ? 'video/quicktime' : 'video/mp4', kind: 'video' };
  }
  return null;
}
function sniffAudio(b) {
  if (b.length < 16) return null;
  const at = (o, n) => b.toString('latin1', o, o + n);
  if (at(0, 3) === 'ID3' || (b[0] === 0xFF && (b[1] & 0xE0) === 0xE0)) return 'audio/mpeg';
  if (at(0, 4) === 'OggS') return 'audio/ogg';
  if (at(0, 4) === 'RIFF' && at(8, 4) === 'WAVE') return 'audio/wav';
  if (at(0, 4) === 'fLaC') return 'audio/flac';
  if (at(4, 4) === 'ftyp' && ['M4A ', 'M4B '].includes(at(8, 4))) return 'audio/mp4';
  return null;
}
function readRaw(req, max) {
  return new Promise((resolve, reject) => {
    const declared = +req.headers['content-length'] || 0;
    if (declared > max) return reject(Object.assign(new Error('too large'), { code: 413 }));
    let size = 0; const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > max) { reject(Object.assign(new Error('too large'), { code: 413 })); req.destroy(); }
      else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/* ---------- rate limiting (по IP, с защитой от роста Map) ---------- */
const rateBuckets = new Map(); // key -> { count, resetAt }
function rateLimit(ip, bucket, max, windowMs = 60_000) {
  const key = bucket + '|' + ip;
  const now = Date.now();
  let b = rateBuckets.get(key);
  if (!b || b.resetAt <= now) { b = { count: 0, resetAt: now + windowMs }; rateBuckets.set(key, b); }
  b.count++;
  // защита от роста Map при уникальных IP
  if (rateBuckets.size > LIMITS.rateMapMaxEntries) {
    const cutoff = now;
    for (const [k, v] of rateBuckets) if (v.resetAt < cutoff) rateBuckets.delete(k);
  }
  return b.count > max;
}
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of rateBuckets) if (v.resetAt < now) rateBuckets.delete(k);
}, 60_000).unref();

/* ---------- заголовки безопасности ---------- */
function securityHeaders(res, { html = false, api = false } = {}) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
  if (SECURE) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  if (html) {
    res.setHeader('Content-Security-Policy',
      "default-src 'self'; " +
      "script-src 'self' 'unsafe-inline'; " + // 'unsafe-inline' нужен из-за инлайн-инициализации темы; после выноса — убрать
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
      "font-src 'self' https://fonts.gstatic.com data:; " +
      "img-src 'self' data: https://cdn.discordapp.com; " +
      "media-src 'self' blob:; " +
      "connect-src 'self'; " +
      "frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
    );
  } else if (api) {
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
  }
}

/* ---------- ответы ---------- */
function send(res, status, data, extraHeaders) {
  const isString = typeof data === 'string';
  const body = isString ? data : JSON.stringify(data);
  securityHeaders(res, { api: !isString });
  const headers = Object.assign({
    'Content-Type': isString ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  }, extraHeaders);
  res.writeHead(status, headers);
  res.end(body);
}
const redirect = (res, to) => {
  securityHeaders(res);
  res.writeHead(302, { Location: to, 'Cache-Control': 'no-store' });
  res.end();
};

/* ---------- безопасное чтение тела с проверкой Content-Length ---------- */
function readBody(req, max = LIMITS.jsonBodyBytes) {
  return new Promise((resolve, reject) => {
    const declared = +req.headers['content-length'] || 0;
    if (declared > max) { req.destroy(); return reject(Object.assign(new Error('too large'), { code: 413 })); }
    let size = 0; const chunks = [];
    const timer = setTimeout(() => { req.destroy(); reject(Object.assign(new Error('timeout'), { code: 408 })); }, 15_000);
    req.on('data', c => {
      size += c.length;
      if (size > max) { clearTimeout(timer); req.destroy(); reject(Object.assign(new Error('too large'), { code: 413 })); }
      else chunks.push(c);
    });
    req.on('end', () => {
      clearTimeout(timer);
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        const obj = raw ? JSON.parse(raw) : {};
        if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) return reject(Object.assign(new Error('bad json'), { code: 400 }));
        resolve(obj);
      } catch { reject(Object.assign(new Error('bad json'), { code: 400 })); }
    });
    req.on('error', e => { clearTimeout(timer); reject(e); });
  });
}

/* ---------- сессии ---------- */
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
function cookies(req) {
  const out = {};
  String(req.headers.cookie || '').split(';').forEach(p => {
    const i = p.indexOf('='); if (i <= 0) return;
    try { out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); } catch {}
  });
  return out;
}
function setCookie(res, name, value, maxAgeSec) {
  const c = `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${SECURE ? '; Secure' : ''}`;
  const prev = res.getHeader('Set-Cookie');
  res.setHeader('Set-Cookie', prev ? [].concat(prev, c) : c);
}
function sessionUser(req) {
  const sid = cookies(req).sid; if (!sid) return null;
  const s = db.sessions[sha(sid)];
  if (!s || s.exp < Date.now()) return null;
  return db.users[s.userId] || null;
}
function createSession(res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  db.sessions[sha(token)] = { userId, exp: Date.now() + SESSION_DAYS * 864e5 };
  setCookie(res, 'sid', token, SESSION_DAYS * 86400);
  scheduleSave();
}
setInterval(() => { const n = Date.now(); Object.keys(db.sessions).forEach(k => { if (db.sessions[k].exp < n) delete db.sessions[k]; }); scheduleSave(); }, 3600e3).unref();

/* ---------- Discord ---------- */
async function discord(pathname, opts) {
  const r = await fetch(DISCORD_API + pathname, opts);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error('Discord ' + r.status); e.data = data; throw e; }
  return data;
}
async function resolveGuild() {
  if (GUILD_ID) return GUILD_ID;
  try {
    const inv = await discord('/invites/' + encodeURIComponent(INVITE_CODE));
    GUILD_ID = (inv.guild && inv.guild.id) || inv.guild_id || '';
    if (GUILD_ID) console.log(`Discord-сервер найден: ${(inv.guild && inv.guild.name) || ''} (${GUILD_ID})`);
  } catch (e) { console.error('Не удалось определить Discord-сервер. Укажите GUILD_ID в .env.', e.message); }
  return GUILD_ID;
}
function avatarUrl(u) {
  if (u.avatar) return `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.${u.avatar.startsWith('a_') ? 'gif' : 'png'}?size=128`;
  try { return `https://cdn.discordapp.com/embed/avatars/${Number((BigInt(u.id) >> 22n) % 6n)}.png`; } catch { return null; }
}
const CDN = 'https://cdn.discordapp.com';
const FLAG_BADGES = [[1, 'staff'], [2, 'partner'], [4, 'hypesquad'], [8, 'bug_hunter'], [64, 'hs_bravery'], [128, 'hs_brilliance'],
  [256, 'hs_balance'], [512, 'early_supporter'], [16384, 'bug_hunter_2'], [131072, 'verified_dev'], [262144, 'certified_mod'], [4194304, 'active_dev']];
const okHash = h => typeof h === 'string' && /^(a_)?[0-9a-f]{6,64}$/i.test(h);
function discordProfile(du) {
  const out = { id: du.id, username: du.username, displayName: du.global_name || du.username, avatar: avatarUrl(du) };
  const dec = du.avatar_decoration_data;
  out.deco = dec && /^(a_)?[0-9a-f_]{6,80}$/i.test(String(dec.asset || '')) ? `${CDN}/avatar-decoration-presets/${dec.asset}.png?size=240&passthrough=true` : null;
  out.banner = okHash(du.banner) ? `${CDN}/banners/${du.id}/${du.banner}.${du.banner.startsWith('a_') ? 'gif' : 'png'}?size=1024` : null;
  out.accent = Number.isInteger(du.accent_color) ? '#' + du.accent_color.toString(16).padStart(6, '0') : '';
  const flags = du.public_flags || 0;
  out.badges = FLAG_BADGES.filter(([bit]) => flags & bit).map(([, k]) => k);
  if ('premium_type' in du) out.nitro = du.premium_type > 0;
  const pg = du.primary_guild || du.clan;
  out.gtag = pg && pg.identity_enabled !== false && pg.tag
    ? { tag: String(pg.tag).slice(0, 16), badge: okHash(pg.badge) && /^\d+$/.test(String(pg.identity_guild_id || '')) ? `${CDN}/guild-tag-badges/${pg.identity_guild_id}/${pg.badge}.png?size=32` : null }
    : null;
  return out;
}

/* ---------- Discord-бот ---------- */
const BOT_TOKEN = env.DISCORD_BOT_TOKEN || '';
const SYNC_MINUTES = Math.max(2, +env.DISCORD_SYNC_MINUTES || 5);
const sleep = ms => new Promise(r => setTimeout(r, ms));
function getDiscordRoleMap() {
  const raw = Object.assign({}, DISCORD_ROLE_MAP, (typeof db !== 'undefined' && db && db.discordRoleMap) ? db.discordRoleMap : {});
  const clean = {};
  for (const [dId, fId] of Object.entries(raw)) {
    if (dId && fId) clean[dId] = fId;
  }
  return clean;
}
function getForumToDiscordRoles() {
  const rev = {};
  for (const [dId, fId] of Object.entries(getDiscordRoleMap())) {
    if (!rev[fId]) rev[fId] = [];
    rev[fId].push(dId);
  }
  return rev;
}
function getManagedForumRoles() {
  return Object.keys(getForumToDiscordRoles());
}
const discordRolePushMuteUntil = new Map();
function mapDiscordRoles(roleIds) {
  const roleMap = getDiscordRoleMap();
  return [...new Set((Array.isArray(roleIds) ? roleIds : [])
    .map(id => String(id) === GUILD_ID ? null : roleMap[String(id)])
    .filter(id => id && id !== 'owner' && db.roles.some(role => role.id === id)))];
}
function applyDiscordMemberRoles(userId, roleIds) {
  return Core.syncDiscordRoles(db, userId, mapDiscordRoles(roleIds), getManagedForumRoles());
}
async function botFetchGuildRoles() {
  if (!BOT_TOKEN) throw new Error('Бот Discord не подключён (DISCORD_BOT_TOKEN)');
  const guildId = await resolveGuild();
  if (!guildId) throw new Error('Не задан GUILD_ID');
  const raw = await discord(`/guilds/${encodeURIComponent(guildId)}/roles`, { headers: { Authorization: 'Bot ' + BOT_TOKEN } });
  return (Array.isArray(raw) ? raw : [])
    .filter(r => r && String(r.id) !== String(guildId) && !r.managed)
    .sort((a, b) => (b.position || 0) - (a.position || 0))
    .map(r => ({
      id: String(r.id),
      name: String(r.name || ''),
      color: r.color ? '#' + Number(r.color).toString(16).padStart(6, '0') : '#99aab5',
      position: Number(r.position || 0)
    }));
}
async function botFetchGuildMember(id) {
  const guildId = await resolveGuild();
  if (!guildId) throw new Error('Не задан GUILD_ID');
  for (let attempt = 0; attempt < 3; attempt++) {
    try { return await discord(`/guilds/${encodeURIComponent(guildId)}/members/${encodeURIComponent(id)}`, { headers: { Authorization: 'Bot ' + BOT_TOKEN } }); }
    catch (e) {
      if (e.message === 'Discord 404') {
        if (e.data && e.data.code === 10004) throw new Error('Бот не найден на Discord-сервере (проверьте GUILD_ID и приглашён ли бот на нужный сервер)');
        return null;
      }
      if (e.message === 'Discord 429' && e.data && e.data.retry_after) { await sleep(Math.ceil(e.data.retry_after * 1000) + 250); continue; }
      throw e;
    }
  }
  throw new Error('Discord: превышен лимит запросов');
}
async function botSetMemberRole(guildId, userId, discordRoleId, add) {
  const pathUrl = `/guilds/${encodeURIComponent(guildId)}/members/${encodeURIComponent(userId)}/roles/${encodeURIComponent(discordRoleId)}`;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await discord(pathUrl, {
        method: add ? 'PUT' : 'DELETE',
        headers: {
          Authorization: 'Bot ' + BOT_TOKEN,
          'X-Audit-Log-Reason': encodeURIComponent('Podolsk RP Forum: role sync')
        }
      });
      return true;
    } catch (e) {
      if (e.message === 'Discord 429' && e.data && e.data.retry_after) {
        await sleep(Math.ceil(e.data.retry_after * 1000) + 250);
        continue;
      }
      if (e.message === 'Discord 403') {
        throw new Error('У бота нет прав на эту роль — поднимите роль бота выше неё в настройках Discord-сервера и проверьте право «Управлять ролями»');
      }
      if (e.message === 'Discord 401') {
        throw new Error('Неверный токен бота (DISCORD_BOT_TOKEN)');
      }
      if (e.message === 'Discord 404') {
        throw new Error('Привязанная роль или участник не найдены на сервере Discord');
      }
      throw e;
    }
  }
  throw new Error('Discord: превышен лимит запросов');
}
async function pushForumRolesToDiscord(userId, prevRoleIds, nextRoleIds) {
  if (!/^\d{15,22}$/.test(String(userId || ''))) {
    return { ok: false, skipped: true, reason: 'Некорректный Discord ID участника' };
  }
  const prev = new Set(Array.isArray(prevRoleIds) ? prevRoleIds : []);
  const next = new Set(Array.isArray(nextRoleIds) ? nextRoleIds : []);
  const anyChanged = [...next].some(r => !prev.has(r)) || [...prev].some(r => !next.has(r));
  if (!anyChanged) return { ok: true, changed: false };
  if (!BOT_TOKEN) return { ok: false, skipped: true, reason: 'Не задан DISCORD_BOT_TOKEN на сервере' };
  const forumToDiscord = getForumToDiscordRoles();
  if (!Object.keys(forumToDiscord).length) {
    return { ok: false, skipped: true, reason: 'Роли ещё не привязаны к Discord в «Настройки → Роли»' };
  }
  const addedForum = [...next].filter(r => !prev.has(r) && forumToDiscord[r]);
  const removedForum = [...prev].filter(r => !next.has(r) && forumToDiscord[r]);
  if (!addedForum.length && !removedForum.length) {
    return { ok: false, skipped: true, reason: 'Изменённые роли не привязаны к Discord в «Настройки → Роли»' };
  }
  const guildId = await resolveGuild();
  if (!guildId) return { ok: false, reason: 'Не задан GUILD_ID' };
  const member = await botFetchGuildMember(userId);
  if (!member) return { ok: false, reason: 'Участник не найден на Discord-сервере' };
  const memberRoles = new Set((member.roles || []).map(String));
  discordRolePushMuteUntil.set(userId, Date.now() + 7000);
  let pushed = 0;
  for (const fId of addedForum) {
    const dIds = forumToDiscord[fId] || [];
    if (!dIds.length || dIds.some(dId => memberRoles.has(dId))) continue;
    await botSetMemberRole(guildId, userId, dIds[0], true);
    memberRoles.add(dIds[0]);
    pushed++;
  }
  for (const fId of removedForum) {
    for (const dId of (forumToDiscord[fId] || [])) {
      if (!memberRoles.has(dId)) continue;
      await botSetMemberRole(guildId, userId, dId, false);
      memberRoles.delete(dId);
      pushed++;
    }
  }
  const u = db.users[userId];
  if (u) u.discordRoleIds = mapDiscordRoles([...memberRoles]);
  return { ok: true, changed: pushed > 0, pushed };
}
async function syncDiscordRolesFromApi(userId) {
  if (!Object.keys(getDiscordRoleMap()).length || !BOT_TOKEN) return false;
  const member = await botFetchGuildMember(userId);
  return applyDiscordMemberRoles(userId, member ? member.roles : []);
}
async function syncAllDiscordRolesNow() {
  if (!BOT_TOKEN) throw new Error('Бот Discord не подключён (DISCORD_BOT_TOKEN)');
  if (!Object.keys(getDiscordRoleMap()).length) throw new Error('Сначала привяжите хотя бы одну роль Discord в разделе «Настройки → Роли»');
  const users = Object.values(db.users).filter(u => !u.system && !u.pending && /^\d{15,22}$/.test(u.id) && !u.banned);
  let changed = 0, failed = 0, firstError = '';
  for (const u of users) {
    try {
      if (await syncDiscordRolesFromApi(u.id)) changed++;
    } catch (e) {
      if (e.message === 'Discord 401' || e.message === 'Discord 403') throw new Error('Проверьте права бота и Server Members Intent (' + e.message + ')');
      failed++;
      if (!firstError) firstError = e.message;
    }
    await sleep(300);
  }
  return { total: users.length, changed, failed, firstError };
}
let discordRoleClient = null;
function startDiscordRoleGateway() {
  if (!BOT_TOKEN || !GUILD_ID) return;
  for (const forumId of new Set(Object.values(getDiscordRoleMap()))) {
    if (!db.roles.some(role => role.id === forumId)) console.warn(`Discord role sync: роль форума "${forumId}" не найдена.`);
  }
  const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers] });
  const syncMember = async member => {
    if (!member || !member.guild || member.guild.id !== GUILD_ID) return;
    if (member.partial) {
      member = await member.fetch().catch(() => null);
      if (!member) return;
    }
    if (Date.now() < (discordRolePushMuteUntil.get(member.id) || 0)) return;
    if (!applyDiscordMemberRoles(member.id, [...member.roles.cache.keys()])) return;
    scheduleSave(); broadcast('change'); broadcast('notify');
  };
  client.once('ready', () => console.log('Discord: включена мгновенная синхронизация ролей.'));
  client.on('guildMemberAdd', syncMember);
  client.on('guildMemberUpdate', (_b, m) => syncMember(m));
  client.on('guildMemberRemove', member => {
    if (member.guild.id === GUILD_ID && applyDiscordMemberRoles(member.id, [])) {
      scheduleSave(); broadcast('change'); broadcast('notify');
    }
  });
  client.on('shardDisconnect', event => { if (event.code === 4014) console.error('Discord role sync: включите Server Members Intent.'); });
  client.on('error', error => console.error('Discord role gateway:', error.message));
  discordRoleClient = client;
  client.login(BOT_TOKEN).catch(error => console.error('Discord role gateway login:', error.message));
}

let forumAdminBotClient = null;
function findForumUserForBot(raw) {
  const q = String(raw || '').trim();
  if (!q) return null;
  const m = q.match(/^<@!?(\d{15,25})>$/);
  const id = m ? m[1] : q;
  if (db.users[id] && !db.users[id].system) return db.users[id];
  const low = id.toLowerCase();
  const list = Object.values(db.users || {}).filter(u => u && !u.system);
  return list.find(u => String(u.username || '').toLowerCase() === low || String(u.displayName || '').toLowerCase() === low)
    || list.find(u => (String(u.username || '') + ' ' + String(u.displayName || '')).toLowerCase().includes(low))
    || null;
}
function parseTopicIdForBot(raw) {
  const s = String(raw || '').trim();
  const m = s.match(/(?:topic\/|^)([\w-]{2,32})(?:[/?#].*)?$/i);
  return m ? m[1] : s;
}
function actorForBotInteraction(interaction) {
  const uid = interaction.user && interaction.user.id;
  if (!uid) return null;
  if (db.users[uid]) return db.users[uid];
  if (OWNER_ID && uid === OWNER_ID) {
    return { id: OWNER_ID, roleId: 'owner', extraRoles: [], username: interaction.user.username || 'owner', displayName: interaction.user.globalName || interaction.user.username || 'Владелец' };
  }
  return null;
}
const FORUM_BOT_COMMANDS = [
  {
    name: 'ban',
    description: 'Заблокировать пользователя на форуме',
    options: [
      { name: 'user', description: 'Упоминание (@игрок), Discord ID или ник', type: 3, required: true },
      { name: 'reason', description: 'Причина блокировки', type: 3, required: false },
      { name: 'hours', description: 'Срок в часах (если не указать — бессрочно)', type: 4, required: false, min_value: 1, max_value: 8760 }
    ]
  },
  {
    name: 'unban',
    description: 'Снять блокировку с пользователя на форуме',
    options: [
      { name: 'user', description: 'Упоминание (@игрок), Discord ID или ник', type: 3, required: true }
    ]
  },
  {
    name: 'clear-topics',
    description: 'Удалить все темы выбранного игрока на форуме',
    options: [
      { name: 'user', description: 'Упоминание (@игрок), Discord ID или ник', type: 3, required: true }
    ]
  },
  {
    name: 'topic',
    description: 'Управление темой форума',
    options: [
      {
        name: 'action', description: 'Действие с темой', type: 3, required: true,
        choices: [
          { name: 'Закрыть тему', value: 'close' },
          { name: 'Открыть тему', value: 'open' },
          { name: 'Закрепить тему', value: 'pin' },
          { name: 'Открепить тему', value: 'unpin' },
          { name: 'Удалить тему', value: 'delete' }
        ]
      },
      { name: 'topic', description: 'ID темы (например, t12) или ссылка на тему', type: 3, required: true }
    ]
  },
  {
    name: 'user',
    description: 'Досье игрока на форуме и его роли',
    options: [
      { name: 'user', description: 'Упоминание (@игрок), Discord ID или ник', type: 3, required: true }
    ]
  },
  {
    name: 'sync',
    description: 'Синхронизировать роли игрока с Discord на форум',
    options: [
      { name: 'user', description: 'Упоминание (@игрок), Discord ID или ник', type: 3, required: true }
    ]
  },
  {
    name: 'warn',
    description: 'Выдать предупреждение игроку на весь экран форума',
    options: [
      { name: 'user', description: 'Упоминание (@игрок), Discord ID или ник', type: 3, required: true },
      { name: 'reason', description: 'Причина предупреждения', type: 3, required: true }
    ]
  },
  {
    name: 'status',
    description: 'Сводка по форуму и радио в реальном времени'
  }
];
async function registerForumBotCommands(client, targetGuild = null) {
  if (!client.application) return;
  if (targetGuild) {
    try {
      await client.application.commands.set(FORUM_BOT_COMMANDS, targetGuild.id);
      console.log(`Discord-бот форума: slash-команды зарегистрированы на сервере ${targetGuild.name || targetGuild.id} (${targetGuild.id}).`);
    } catch (e) {
      console.warn(`Не удалось зарегистрировать slash-команды на сервере ${targetGuild.id}:`, e.message);
    }
    return;
  }
  const guilds = client.guilds && client.guilds.cache ? Array.from(client.guilds.cache.values()) : [];
  for (const g of guilds) {
    try {
      await client.application.commands.set(FORUM_BOT_COMMANDS, g.id);
      console.log(`Discord-бот форума: slash-команды зарегистрированы на сервере ${g.name || g.id} (${g.id}).`);
    } catch (e) {
      console.warn(`Не удалось зарегистрировать slash-команды на сервере ${g.id}:`, e.message);
    }
  }
  try {
    await client.application.commands.set(FORUM_BOT_COMMANDS);
    console.log('Discord-бот форума: slash-команды также зарегистрированы глобально.');
  } catch (e) {
    console.warn('Не удалось зарегистрировать глобальные slash-команды бота форума:', e.message);
  }
}
function attachForumBotHandlers(client) {
  if (client.__forumHandlersAttached) return;
  client.__forumHandlersAttached = true;
  client.once('ready', () => {
    console.log(`Discord-бот форума запущен: ${client.user ? client.user.tag : 'OK'}`);
    registerForumBotCommands(client);
  });
  client.on('guildCreate', guild => {
    registerForumBotCommands(client, guild);
  });
  client.on('interactionCreate', async interaction => {
    try {
      const actor = actorForBotInteraction(interaction);
      if (interaction.isButton()) {
        const parts = String(interaction.customId || '').split(':');
        if (parts[0] !== 'fbot') return;
        if (!actor || actor.banned) return interaction.reply({ content: 'У вас нет активного профиля команды на форуме.', ephemeral: true });
        const [, action, targetId] = parts;
        if (action === 'unban' || action === 'ban24') {
          const isBan = action === 'ban24';
          const r = Core.handle(db, actor, 'POST', `/admin/users/${targetId}/ban`, isBan ? { banned: true, hours: 24, reason: 'Блокировка из Discord-лога' } : { banned: false });
          if (r.status >= 400) return interaction.reply({ content: r.data.error || 'Нет прав', ephemeral: true });
          scheduleSave(); broadcast('change'); broadcast('notify');
          sendDiscordSpamLog({
            channelId: DISCORD_MOD_LOG_CHANNEL_ID,
            title: isBan ? '🔒 Бан из Discord (24ч)' : '🔓 Разбан из Discord',
            description: `Модератор **${actor.displayName || actor.username}** (<@${actor.id}>) ${isBan ? 'заблокировал на 24 часа' : 'разблокировал'} **${r.data.targetName}** (<@${targetId}>).`,
            color: isBan ? 0xf85149 : 0x3fb950
          }).catch(() => {});
          return interaction.reply({ content: isBan ? `✅ **${r.data.targetName}** заблокирован на 24 часа.` : `✅ **${r.data.targetName}** разблокирован.`, ephemeral: true });
        }
        if (action === 'cleartopics') {
          const r = Core.handle(db, actor, 'POST', `/admin/users/${targetId}/delete-topics`, {});
          if (r.status >= 400) return interaction.reply({ content: r.data.error || 'Нет прав', ephemeral: true });
          scheduleSave(); broadcast('change'); broadcast('notify');
          sendDiscordSpamLog({
            channelId: DISCORD_MOD_LOG_CHANNEL_ID,
            title: '🗑 Массовое удаление тем (через Discord)',
            description: `Модератор **${actor.displayName || actor.username}** (<@${actor.id}>) удалил все темы игрока **${r.data.targetName}** (<@${targetId}>).`,
            color: 0xd29922,
            fields: [
              { name: 'Удалено тем', value: String(r.data.deletedTopics || 0), inline: true },
              { name: 'Удалено сообщений', value: String(r.data.deletedPosts || 0), inline: true }
            ]
          }).catch(() => {});
          return interaction.reply({ content: `✅ Удалено тем: **${r.data.deletedTopics}**, сообщений: **${r.data.deletedPosts}**.`, ephemeral: true });
        }
        if (action === 'topic_lock' || action === 'topic_open' || action === 'topic_del') {
          const topic = (db.topics || []).find(t => t.id === targetId);
          if (!topic) return interaction.reply({ content: 'Тема уже удалена или не найдена.', ephemeral: true });
          if (action === 'topic_del') {
            const title = topic.title;
            const r = Core.handle(db, actor, 'DELETE', `/forum/topics/${targetId}`, {});
            if (r.status >= 400) return interaction.reply({ content: r.data.error || 'Нет прав', ephemeral: true });
            scheduleSave(); broadcast('change'); broadcast('notify');
            sendDiscordSpamLog({
              channelId: DISCORD_MOD_LOG_CHANNEL_ID,
              title: '🗑 Тема удалена (через Discord)',
              description: `Модератор **${actor.displayName || actor.username}** (<@${actor.id}>) удалил тему **«${title}»**.`,
              color: 0xf85149
            }).catch(() => {});
            return interaction.reply({ content: `✅ Тема **«${title}»** удалена.`, ephemeral: true });
          }
          const locked = action === 'topic_lock';
          const r = Core.handle(db, actor, 'PATCH', `/forum/topics/${targetId}`, { locked });
          if (r.status >= 400) return interaction.reply({ content: r.data.error || 'Нет прав', ephemeral: true });
          scheduleSave(); broadcast('change'); broadcast('notify');
          sendDiscordSpamLog({
            channelId: DISCORD_MOD_LOG_CHANNEL_ID,
            title: locked ? '🔒 Тема закрыта (через Discord)' : '🔓 Тема открыта (через Discord)',
            description: `Модератор **${actor.displayName || actor.username}** (<@${actor.id}>) ${locked ? 'закрыл' : 'открыл'} тему **«${topic.title}»**.`,
            color: locked ? 0xd29922 : 0x3fb950,
            url: `${BASE_URL}/#/topic/${topic.id}`
          }).catch(() => {});
          return interaction.reply({ content: locked ? `🔒 Тема **«${topic.title}»** закрыта.` : `🔓 Тема **«${topic.title}»** открыта.`, ephemeral: true });
        }
        return;
      }
      if (!interaction.isChatInputCommand()) return;
      const cmd = interaction.commandName;
      if (cmd === 'status') {
        const now = Date.now();
        const users = Object.values(db.users || {}).filter(u => u && !u.system);
        const onlineUsers = users.filter(u => u.lastSeenAt && now - u.lastSeenAt <= 5 * 60 * 1000).length;
        const bannedUsers = users.filter(u => u.banned && (!u.bannedUntil || u.bannedUntil > now)).length;
        const listeners = activeRadioListenerCount(now);
        const track = (db.radioTracks || []).find(t => t.id === radioPlayerState.trackId) || RADIO_ALL_JINGLES.find(j => j.id === radioPlayerState.trackId);
        const trackTitle = track ? `${track.title}${track.artist ? ' — ' + track.artist : ''}` : 'Автоэфир';
        return interaction.reply({
          embeds: [{
            title: '📊 Сводка Podolsk RP',
            color: 0x58a6ff,
            fields: [
              { name: '👥 Онлайн на форуме (5 мин)', value: `${onlineUsers} (подключений: ${eventClients.size})`, inline: true },
              { name: '👤 Всего участников', value: String(users.length), inline: true },
              { name: '🚫 В бане', value: String(bannedUsers), inline: true },
              { name: '💬 Тем / сообщений', value: `${(db.topics || []).length} / ${(db.posts || []).length}`, inline: true },
              { name: '⚙ Техработы', value: db.site && db.site.maintenance ? 'Включены' : 'Выключены', inline: true },
              { name: '📻 Слушателей радио', value: String(listeners), inline: true },
              { name: '🎵 Сейчас в эфире', value: trackTitle, inline: false }
            ],
            timestamp: new Date().toISOString(),
            footer: { text: 'Podolsk RP · Мониторинг' }
          }],
          ephemeral: true
        });
      }
      if (!actor || actor.banned) {
        return interaction.reply({ content: '⛔ Эта команда доступна только команде проекта на форуме.', ephemeral: true });
      }
      if (cmd === 'user') {
        const q = interaction.options.getString('user', true);
        const target = findForumUserForBot(q);
        if (!target) return interaction.reply({ content: 'Участник не найден на форуме.', ephemeral: true });
        const roleMap = new Map((db.roles || []).map(r => [r.id, r]));
        const roleIds = [...new Set([target.roleId, ...(target.extraRoles || []), ...(target.discordRoleIds || [])].filter(Boolean))];
        const roleNames = roleIds.map(id => {
          const r = roleMap.get(id);
          return r ? `${r.emoji ? r.emoji + ' ' : ''}${r.name}` : id;
        }).join(', ') || 'Игрок';
        const topics = (db.topics || []).filter(t => t.authorId === target.id);
        const postsCount = (db.posts || []).filter(p => p.authorId === target.id).length;
        const recent = topics.slice(-3).reverse().map(t => `• [${t.title}](${BASE_URL}/#/topic/${t.id})`).join('\n') || 'Нет тем';
        const banTxt = target.banned
          ? (target.bannedUntil ? `Заблокирован до <t:${Math.floor(target.bannedUntil / 1000)}:F>` : 'Заблокирован бессрочно') + (target.banReason ? `\nПричина: ${target.banReason}` : '')
          : 'Активен';
        return interaction.reply({
          embeds: [{
            title: `🪪 Досье: ${target.displayName || target.username || target.id}`,
            color: target.banned ? 0xf85149 : 0x3fb950,
            fields: [
              { name: 'Discord', value: `<@${target.id}> (\`${target.id}\`)`, inline: true },
              { name: 'Ник на форуме', value: `@${target.username || '—'}`, inline: true },
              { name: 'Статус', value: banTxt, inline: false },
              { name: 'Роли', value: roleNames, inline: false },
              { name: 'Активность', value: `Тем: **${topics.length}** · Сообщений: **${postsCount}**`, inline: true },
              { name: 'Последний визит', value: target.lastSeenAt ? `<t:${Math.floor(target.lastSeenAt / 1000)}:R>` : 'Неизвестно', inline: true },
              { name: 'Последние темы', value: recent, inline: false }
            ],
            timestamp: new Date().toISOString()
          }],
          ephemeral: true
        });
      }
      if (cmd === 'ban' || cmd === 'unban') {
        const q = interaction.options.getString('user', true);
        const target = findForumUserForBot(q);
        if (!target) return interaction.reply({ content: 'Участник не найден на форуме.', ephemeral: true });
        const isBan = cmd === 'ban';
        const reason = isBan ? (interaction.options.getString('reason') || 'Выдана через Discord-бота') : '';
        const hours = isBan ? (interaction.options.getInteger('hours') || 0) : 0;
        const r = Core.handle(db, actor, 'POST', `/admin/users/${target.id}/ban`, { banned: isBan, reason, hours });
        if (r.status >= 400) return interaction.reply({ content: r.data.error || 'Нет прав', ephemeral: true });
        scheduleSave(); broadcast('change'); broadcast('notify');
        sendDiscordSpamLog({
          channelId: DISCORD_MOD_LOG_CHANNEL_ID,
          title: isBan ? '🔒 Блокировка на форуме (команда)' : '🔓 Разблокировка на форуме (команда)',
          description: `Модератор **${actor.displayName || actor.username}** (<@${actor.id}>) ${isBan ? 'заблокировал' : 'разблокировал'} **${r.data.targetName}** (<@${target.id}>).`,
          color: isBan ? 0xf85149 : 0x3fb950,
          fields: isBan ? [
            { name: 'Срок', value: hours > 0 ? `${hours} ч.` : 'Бессрочно', inline: true },
            { name: 'Причина', value: reason || '—', inline: true }
          ] : []
        }).catch(() => {});
        return interaction.reply({ content: isBan ? `✅ **${r.data.targetName}** заблокирован${hours > 0 ? ` на ${hours} ч.` : ' бессрочно'}.` : `✅ **${r.data.targetName}** разблокирован.`, ephemeral: true });
      }
      if (cmd === 'warn') {
        const actorRole = (db.roles || []).find(x => x.id === actor.roleId);
        const perms = new Set([...(actorRole && actorRole.perms || [])]);
        for (const rid of (actor.extraRoles || [])) {
          const er = (db.roles || []).find(x => x.id === rid);
          if (er && Array.isArray(er.perms)) er.perms.forEach(p => perms.add(p));
        }
        const discordAdmin = !!(interaction.memberPermissions && (interaction.memberPermissions.has('Administrator') || interaction.memberPermissions.has('ModerateMembers')));
        const canWarn = actor.roleId === 'owner' || discordAdmin || perms.has('*') || perms.has('users') || perms.has('delete') || perms.has('close') || perms.has('settings');
        if (!canWarn) return interaction.reply({ content: '⛔ У вас нет прав на выдачу предупреждений.', ephemeral: true });
        const q = interaction.options.getString('user', true);
        const reason = String(interaction.options.getString('reason', true) || '').trim().slice(0, 300);
        if (!reason) return interaction.reply({ content: 'Укажите причину предупреждения.', ephemeral: true });
        const target = findForumUserForBot(q);
        if (!target || target.system) return interaction.reply({ content: 'Участник не найден на форуме.', ephemeral: true });
        const byName = actor.displayName || actor.username || 'Модератор';
        const warning = { id: 'w_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6), by: byName, byId: actor.id, reason, createdAt: Date.now() };
        target.activeWarning = warning;
        if (!Array.isArray(target.warnings)) target.warnings = [];
        target.warnings.push(warning);
        if (target.warnings.length > 20) target.warnings = target.warnings.slice(-20);
        scheduleSave();
        broadcast('warn');
        broadcast('notify');
        sendDiscordSpamLog({
          channelId: DISCORD_MOD_LOG_CHANNEL_ID,
          title: '⚠️ Предупреждение игроку (команда /warn)',
          description: `Модератор **${byName}** (<@${actor.id}>) выдал предупреждение **${target.displayName || target.username}** (<@${target.id}>).`,
          color: 0xf59e0b,
          fields: [{ name: 'Причина', value: reason, inline: false }]
        }).catch(() => {});
        sendDiscordActivityLog({
          title: '⚠️ Предупреждение (/warn)',
          description: `Модератор **${byName}** (<@${actor.id}>) предупредил **${target.displayName || target.username}** (<@${target.id}>).`,
          color: 0xf59e0b,
          actor,
          fields: [{ name: 'Причина', value: reason, inline: false }]
        });
        return interaction.reply({ content: `⚠️ Предупреждение отправлено игроку **${target.displayName || target.username}** (<@${target.id}>).\nПричина: ${reason}`, ephemeral: true });
      }
      if (cmd === 'clear-topics') {
        const q = interaction.options.getString('user', true);
        const target = findForumUserForBot(q);
        if (!target) return interaction.reply({ content: 'Участник не найден на форуме.', ephemeral: true });
        const r = Core.handle(db, actor, 'POST', `/admin/users/${target.id}/delete-topics`, {});
        if (r.status >= 400) return interaction.reply({ content: r.data.error || 'Нет прав', ephemeral: true });
        scheduleSave(); broadcast('change'); broadcast('notify');
        sendDiscordSpamLog({
          channelId: DISCORD_MOD_LOG_CHANNEL_ID,
          title: '🗑 Массовое удаление тем (команда)',
          description: `Модератор **${actor.displayName || actor.username}** (<@${actor.id}>) удалил все темы **${r.data.targetName}** (<@${target.id}>).`,
          color: 0xd29922,
          fields: [
            { name: 'Удалено тем', value: String(r.data.deletedTopics || 0), inline: true },
            { name: 'Удалено сообщений', value: String(r.data.deletedPosts || 0), inline: true }
          ]
        }).catch(() => {});
        return interaction.reply({ content: `✅ Удалено тем: **${r.data.deletedTopics}**, сообщений: **${r.data.deletedPosts}**.`, ephemeral: true });
      }
      if (cmd === 'topic') {
        const action = interaction.options.getString('action', true);
        const topicId = parseTopicIdForBot(interaction.options.getString('topic', true));
        const topic = (db.topics || []).find(t => t.id === topicId);
        if (!topic) return interaction.reply({ content: `Тема \`${topicId}\` не найдена.`, ephemeral: true });
        let r;
        if (action === 'delete') r = Core.handle(db, actor, 'DELETE', `/forum/topics/${topicId}`, {});
        else if (action === 'close' || action === 'open') r = Core.handle(db, actor, 'PATCH', `/forum/topics/${topicId}`, { locked: action === 'close' });
        else if (action === 'pin' || action === 'unpin') r = Core.handle(db, actor, 'PATCH', `/forum/topics/${topicId}`, { pinned: action === 'pin' });
        else return interaction.reply({ content: 'Неизвестное действие.', ephemeral: true });
        if (r.status >= 400) return interaction.reply({ content: r.data.error || 'Нет прав', ephemeral: true });
        scheduleSave(); broadcast('change'); broadcast('notify');
        const labels = { close: '🔒 Тема закрыта', open: '🔓 Тема открыта', pin: '📌 Тема закреплена', unpin: '📍 Тема откреплена', delete: '🗑 Тема удалена' };
        sendDiscordSpamLog({
          channelId: DISCORD_MOD_LOG_CHANNEL_ID,
          title: `${labels[action]} (команда)`,
          description: `Модератор **${actor.displayName || actor.username}** (<@${actor.id}>) выполнил действие с темой **«${topic.title}»** (\`${topic.id}\`).`,
          color: action === 'delete' ? 0xf85149 : 0x58a6ff,
          url: action === 'delete' ? undefined : `${BASE_URL}/#/topic/${topic.id}`
        }).catch(() => {});
        return interaction.reply({ content: `✅ ${labels[action]}: **«${topic.title}»**`, ephemeral: true });
      }
      if (cmd === 'sync') {
        const chk = Core.handle(db, actor, 'GET', '/admin/users');
        if (chk.status >= 400) return interaction.reply({ content: chk.data.error || 'Нет прав', ephemeral: true });
        const q = interaction.options.getString('user', true);
        const target = findForumUserForBot(q);
        if (!target) return interaction.reply({ content: 'Участник не найден на форуме.', ephemeral: true });
        if (!BOT_TOKEN) return interaction.reply({ content: 'Основной бот синхронизации ролей не подключён.', ephemeral: true });
        await interaction.deferReply({ ephemeral: true });
        const changed = await syncFromDiscord(target);
        if (changed) { scheduleSave(); broadcast('change'); broadcast('notify'); }
        return interaction.editReply({ content: changed ? `✅ Роли **${target.displayName || target.username}** обновлены с Discord.` : `ℹ️ Роли **${target.displayName || target.username}** уже актуальны.` });
      }
    } catch (e) {
      console.error('Ошибка в Discord-боте форума:', e.message);
      if (interaction.isRepliable() && !interaction.replied && !interaction.deferred) {
        interaction.reply({ content: 'Произошла ошибка: ' + e.message, ephemeral: true }).catch(() => {});
      }
    }
  });
}
function startForumAdminBot() {
  if (!DISCORD_SPAM_LOG_BOT_TOKEN) return;
  if (DISCORD_SPAM_LOG_BOT_TOKEN === BOT_TOKEN && discordRoleClient) {
    attachForumBotHandlers(discordRoleClient);
    return;
  }
  const client = new Client({ intents: [GatewayIntentBits.Guilds] });
  attachForumBotHandlers(client);
  client.on('error', error => console.error('Discord-бот форума:', error.message));
  forumAdminBotClient = client;
  client.login(DISCORD_SPAM_LOG_BOT_TOKEN).catch(error => console.error('Ошибка входа Discord-бота форума:', error.message));
}
async function botFetchUser(id) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try { return await discord('/users/' + encodeURIComponent(id), { headers: { Authorization: 'Bot ' + BOT_TOKEN } }); }
    catch (e) {
      if (e.message === 'Discord 429' && e.data && e.data.retry_after) { await sleep(Math.ceil(e.data.retry_after * 1000) + 250); continue; }
      throw e;
    }
  }
  throw new Error('Discord: превышен лимит запросов');
}
async function syncFromDiscord(u) {
  const before = JSON.stringify([u.avatar, u.dDeco, u.dBanner, u.dAccent, u.dBadges, u.dTag, u.displayName]);
  const du = await botFetchUser(u.id);
  Core.applyDiscord(u, discordProfile(du));
  const profileChanged = before !== JSON.stringify([u.avatar, u.dDeco, u.dBanner, u.dAccent, u.dBadges, u.dTag, u.displayName]);
  const rolesChanged = await syncDiscordRolesFromApi(u.id);
  return profileChanged || rolesChanged;
}
let botSyncRunning = false;
async function botSyncRound() {
  if (!BOT_TOKEN || botSyncRunning) return;
  botSyncRunning = true;
  try {
    const now = Date.now();
    const users = Object.values(db.users).filter(u => !u.system && /^\d{15,22}$/.test(u.id) && !u.banned);
    const online = users.filter(u => u.lastSeenAt && now - u.lastSeenAt < 10 * 60e3);
    const stale = users.filter(u => !online.includes(u) && (!u.dSyncedAt || now - u.dSyncedAt > 6 * 3600e3))
      .sort((a, b) => (a.dSyncedAt || 0) - (b.dSyncedAt || 0)).slice(0, 40);
    let changed = 0, failed = 0, firstError = '';
    for (const u of online.concat(stale)) {
      try { if (await syncFromDiscord(u)) changed++; }
      catch (e) {
        if (e.message === 'Discord 401' || e.message === 'Discord 403') { console.error('Discord-бот: проверьте токен и интенты.', e.message); break; }
        failed++; if (!firstError) firstError = e.message;
      }
      await sleep(1100);
    }
    if (changed) { scheduleSave(); broadcast('change'); broadcast('notify'); console.log(`Discord-бот: обновлено профилей/ролей — ${changed}`); }
    if (failed) console.warn(`Discord-бот: не удалось ${failed}. Первая ошибка: ${firstError}`);
  } finally { botSyncRunning = false; }
}
const syncAsked = new Map();

async function authStart(req, res) {
  if (!CLIENT_ID || !CLIENT_SECRET) return redirect(res, '/?auth_error=config#/login');
  const state = crypto.randomBytes(16).toString('hex');
  setCookie(res, 'oauth_state', state, 600);
  const url = new URL(DISCORD_AUTH_URL);
  url.search = new URLSearchParams({ client_id: CLIENT_ID, redirect_uri: BASE_URL + '/auth/discord/callback', response_type: 'code', scope: 'identify guilds', state, prompt: 'none' }).toString();
  redirect(res, url.toString());
}

async function authCallback(req, res, u) {
  const fail = code => redirect(res, `/?auth_error=${code}#/login`);
  const state = u.searchParams.get('state'), code = u.searchParams.get('code');
  if (u.searchParams.get('error')) return fail('denied');
  if (!code || !state || state !== cookies(req).oauth_state) return fail('failed');
  setCookie(res, 'oauth_state', '', 0);
  try {
    const tok = await discord('/oauth2/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, grant_type: 'authorization_code', code, redirect_uri: BASE_URL + '/auth/discord/callback' })
    });
    const auth = { headers: { Authorization: 'Bearer ' + tok.access_token } };
    const me = await discord('/users/@me', auth);
    if (REQUIRE_GUILD) {
      const gid = await resolveGuild();
      if (!gid) return fail('failed');
      const guilds = await discord('/users/@me/guilds', auth);
      if (!guilds.some(g => g.id === gid)) return fail('not_in_guild');
    }
    const user = Core.upsertDiscordUser(db, discordProfile(me), OWNER_ID);
    if (user.banned) return fail('banned');
    let rolesChanged = false;
    if (BOT_TOKEN && Object.keys(getDiscordRoleMap()).length) {
      try { rolesChanged = await syncDiscordRolesFromApi(user.id); }
      catch (e) { console.error('Не удалось синхронизировать роли Discord при входе:', e.message); }
    }
    createSession(res, user.id);
    scheduleSave(); broadcast('change');
    if (rolesChanged) broadcast('notify');
    sendDiscordActivityLog({
      title: '🟢 Вход на форум через Discord',
      description: `${formatActorLabel(user, '')} авторизовался на форуме.`,
      color: 0x3fb950,
      actor: user,
      ip: clientIp(req)
    });
    redirect(res, '/#/');
  } catch (e) { console.error('Ошибка входа через Discord:', e.message, e.data || ''); fail('failed'); }
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const key = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${key}`;
}

function verifyPassword(password, stored) {
  const parts = String(stored || '').split(':');
  if (parts.length !== 2) return false;
  const [salt, hex] = parts;
  try {
    const derived = crypto.scryptSync(String(password), salt, 64);
    const expected = Buffer.from(hex, 'hex');
    return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
  } catch { return false; }
}

/* ---------- SSE ---------- */
const eventClients = new Set();
const perIpSse = new Map();
function openEvents(req, res, ip) {
  if ((perIpSse.get(ip) || 0) >= LIMITS.ssePerIp) return send(res, 429, 'Слишком много подключений');
  perIpSse.set(ip, (perIpSse.get(ip) || 0) + 1);
  securityHeaders(res);
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  res.write('retry: 3000\n\n');
  eventClients.add(res);
  res.on('close', () => {
    eventClients.delete(res);
    const n = (perIpSse.get(ip) || 1) - 1;
    if (n > 0) perIpSse.set(ip, n); else perIpSse.delete(ip);
  });
}
let broadcastTimer = null;
const pendingTypes = new Set();
function broadcast(type) {
  pendingTypes.add(type);
  if (broadcastTimer) return;
  broadcastTimer = setTimeout(() => {
    broadcastTimer = null;
    const types = [...pendingTypes]; pendingTypes.clear();
    for (const t of types) {
      const msg = `data: ${JSON.stringify({ type: t, at: Date.now() })}\n\n`;
      for (const c of eventClients) { try { c.write(msg); } catch { eventClients.delete(c); } }
    }
  }, 150);
}
setInterval(() => { for (const c of eventClients) { try { c.write(': ping\n\n'); } catch { eventClients.delete(c); } } }, 25e3).unref();

/* ---------- статика ---------- */
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.flac': 'audio/flac', '.m4a': 'audio/mp4' };
function serveStatic(req, res, pathname) {
  let rel = pathname;
  try { rel = decodeURIComponent(pathname); } catch { return send(res, 400, 'Bad request'); }
  if (rel === '/') rel = '/index.html';
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep) || path.basename(file).startsWith('.')) return send(res, 404, 'Not found');
  fs.stat(file, (err, stats) => {
    if (err || !stats.isFile()) return send(res, 404, 'Not found');
    const range = parseByteRange(req.headers.range, stats.size);
    if (!range) { res.writeHead(416, { 'Content-Range': `bytes */${stats.size}` }); return res.end(); }
    const ext = path.extname(file).toLowerCase();
    const isHtml = ext === '.html';
    securityHeaders(res, { html: isHtml });
    const headers = {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
      'Accept-Ranges': 'bytes',
      'Content-Length': range.end - range.start + 1
    };
    if (range.status === 206) headers['Content-Range'] = `bytes ${range.start}-${range.end}/${stats.size}`;
    res.writeHead(range.status, headers);
    if (req.method === 'HEAD' || stats.size === 0) return res.end();
    const stream = fs.createReadStream(file, { start: range.start, end: range.end });
    stream.on('error', error => {
      console.error('Не удалось отдать статический файл:', error.message);
      if (!res.headersSent) send(res, 500, 'Internal server error');
      else res.destroy(error);
    });
    stream.pipe(res);
  });
}

/* ---------- файлы ---------- */
async function handleUpload(req, res, ip, u) {
  const me = sessionUser(req);
  try { Core.uploadGate(db, me); }
  catch (e) { if (e instanceof Core.HttpError) { res.setHeader('Connection', 'close'); return send(res, e.status, { error: e.message }); } throw e; }
  if (rateLimit(ip, 'upload', LIMITS.uploadPerMin)) return send(res, 429, { error: 'Слишком много загрузок. Подождите минуту' });
  let buf;
  try { buf = await readRaw(req, Math.max(UPLOAD.imageMax, UPLOAD.videoMax)); }
  catch (e) { res.setHeader('Connection', 'close'); return send(res, e.code === 413 ? 413 : 400, { error: e.code === 413 ? 'Файл слишком большой' : 'Не удалось получить файл' }); }
  const t = sniff(buf);
  if (!t) return send(res, 415, { error: 'Поддерживаются фото (JPG, PNG, GIF, WebP) и видео (MP4, WebM, MOV)' });
  const max = t.kind === 'image' ? UPLOAD.imageMax : UPLOAD.videoMax;
  if (buf.length > max) return send(res, 413, { error: (t.kind === 'image' ? 'Фото' : 'Видео') + ' больше ' + Math.round(max / 1048576) + ' МБ' });
  const id = crypto.randomBytes(12).toString('hex');
  let name = u.searchParams.get('name') || 'file';
  try { name = decodeURIComponent(name); } catch {}
  name = name.replace(/[^\w.\- а-яА-Я]/g, '').slice(0, 120) || 'file';
  try { await putBlob(id, t.mime, buf); }
  catch (e) { console.error('Не удалось сохранить файл:', e.message); return send(res, 500, { error: 'Не удалось сохранить файл' }); }
  const file = Core.addFile(db, me, { id, kind: t.kind, mime: t.mime, size: buf.length, name });
  scheduleSave();
  send(res, 200, { file });
}
const RADIO_MAX = 25 * 1048576;
const RADIO_COVER_MAX = 5 * 1048576;
async function handleRadioUpload(req, res, ip) {
  const me = sessionUser(req);
  if (!me || me.banned) return send(res, 401, { error: 'Войдите через Discord, чтобы загрузить трек' });
  if (rateLimit(ip, 'radio-upload', 3)) return send(res, 429, { error: 'Слишком много загрузок радио. Подождите минуту' });
  let buf;
  try { buf = await readRaw(req, RADIO_MAX); }
  catch (e) { res.setHeader('Connection', 'close'); return send(res, e.code === 413 ? 413 : 400, { error: e.code === 413 ? 'Аудиофайл больше 25 МБ' : 'Не удалось получить аудиофайл' }); }
  const mime = sniffAudio(buf);
  if (!mime) return send(res, 415, { error: 'Поддерживаются MP3, OGG, WAV, FLAC и M4A' });
  const id = crypto.randomBytes(12).toString('hex');
  const search = req.url ? new URL(req.url, 'http://localhost').searchParams : new URLSearchParams();
  const title = String(search.get('name') || '').slice(0, 200);
  const artist = String(search.get('artist') || '').slice(0, 200);
  const durationText = search.get('durationMs');
  const durationMs = durationText == null ? 0 : Number(durationText);
  if (!Number.isSafeInteger(durationMs) || durationMs < 0 || durationMs > 12 * 60 * 60 * 1000) {
    return send(res, 400, { error: 'Не удалось определить длительность трека' });
  }
  const winterVibe = search.get('winterVibe') === '1' && Core.canHostRadio(db, me);
  try { await putBlob(id, mime, buf); }
  catch (e) { console.error('Не удалось сохранить аудиофайл:', e.message); return send(res, 500, { error: 'Не удалось сохранить аудиофайл' }); }
  const result = Core.handle(db, me, 'POST', '/radio/tracks', { fileId: id, title, artist, mime, size: buf.length, durationMs, winterVibe });
  if (result.status >= 400) {
    try { await delBlob(id); } catch (e) { console.error('Не удалось удалить несохранённый аудиофайл:', e.message); }
    return send(res, result.status, result.data);
  }
  if (winterVibe && radioWinterState.active && result.data && result.data.track) {
    const uploadedTrack = findRadioTrack(result.data.track.id);
    const current = findRadioTrack(radioPlayerState.trackId);
    radioPlayerState.afterIdentTrackId = '';
    if (uploadedTrack && (!current || (!isRadioIdent(current) && !isRadioAdvertisement(current) && !current.winterVibe))) {
      setRadioPlayerTrack(uploadedTrack, 'auto', Date.now());
    } else if (uploadedTrack && isRadioIdent(current)) {
      radioPlayerState.nextTrackId = uploadedTrack.id;
      broadcast('radio');
    }
  }
  ensureRadioPlayer();
  scheduleSave(); broadcast('change');
  return send(res, 200, result.data);
}
async function handleRadioCoverUpload(req, res, ip, url) {
  const me = sessionUser(req);
  if (rateLimit(ip, 'radio-cover-upload', 20)) return send(res, 429, { error: 'Слишком много загрузок обложек. Подождите минуту' });
  const trackId = url.searchParams.get('trackId') || '';
  const track = (db.radioTracks || []).find(item => item.id === trackId);
  if (!track) return send(res, 404, { error: 'Трек не найден' });
  if (!Core.canManageRadio(db, me) && !(me && !me.banned && track.status === 'pending' && track.uploaderId === me.id)) {
    return send(res, 403, { error: 'Добавлять обложку может только автор ожидающей загрузки или Web Developer' });
  }
  let buf;
  try { buf = await readRaw(req, RADIO_COVER_MAX); }
  catch (e) {
    res.setHeader('Connection', 'close');
    return send(res, e.code === 413 ? 413 : 400, { error: e.code === 413 ? 'Обложка больше 5 МБ' : 'Не удалось получить изображение' });
  }
  const image = sniff(buf);
  if (!image || image.kind !== 'image') return send(res, 415, { error: 'Поддерживаются изображения JPG, PNG, GIF и WebP' });
  const id = crypto.randomBytes(12).toString('hex');
  try { await putBlob(id, image.mime, buf); }
  catch (e) { console.error('Не удалось сохранить обложку радио:', e.message); return send(res, 500, { error: 'Не удалось сохранить обложку' }); }
  const result = Core.handle(db, me, 'POST', `/radio/tracks/${trackId}/cover`, { fileId: id, mime: image.mime, size: buf.length });
  if (result.status >= 400) {
    try { await delBlob(id); } catch (e) { console.error('Не удалось удалить несохранённую обложку:', e.message); }
    return send(res, result.status, result.data);
  }
  if (result.data.previousCoverFileId) {
    try { await delBlob(result.data.previousCoverFileId); }
    catch (e) { console.error('Не удалось удалить предыдущую обложку радио:', e.message); }
  }
  scheduleSave(); broadcast('change');
  return send(res, 200, { ok: true, track: result.data.track });
}
async function serveFile(req, res, ip, id) {
  let info;
  try { info = Core.fileAccess(db, sessionUser(req), id); }
  catch (e) { if (e instanceof Core.HttpError) return send(res, e.status === 503 ? 503 : 404, 'Not found'); throw e; }
  const buf = await getBlob(id);
  if (!buf) return send(res, 404, 'Not found');
  const f = info.file, total = buf.length;
  const headers = {
    'Content-Type': f.mime, 'Accept-Ranges': 'bytes', 'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; media-src 'self'; img-src 'self'; sandbox",
    'Cache-Control': info.private ? 'private, max-age=3600' : 'public, max-age=86400',
    'Content-Disposition': 'inline'
  };
  const range = parseByteRange(req.headers.range, total);
  if (!range) { res.writeHead(416, { 'Content-Range': 'bytes */' + total }); return res.end(); }
  if (range.status === 206) headers['Content-Range'] = `bytes ${range.start}-${range.end}/${total}`;
  headers['Content-Length'] = range.end - range.start + 1;
  res.writeHead(range.status, headers);
  res.end(req.method === 'HEAD' ? undefined : buf.subarray(range.start, range.end + 1));
}
async function serveRadioFile(req, res, id) {
  const me = sessionUser(req);
  const track = (db.radioTracks || []).find(item => item.fileId === id);
  if (!track) return send(res, 404, 'Not found');
  if (track.status === 'rejected' || track.status === 'pending'
    && !(me && !me.banned && (track.uploaderId === me.id || Core.canManageRadio(db, me)))) return send(res, 404, 'Not found');
  const buf = await getBlob(id);
  if (!buf) return send(res, 404, 'Not found');
  const total = buf.length, headers = {
    'Content-Type': track.mime, 'Accept-Ranges': 'bytes', 'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; media-src 'self'; sandbox",
    'Cache-Control': track.status === 'pending' ? 'private, no-store' : 'public, max-age=86400',
    'Content-Disposition': 'inline'
  };
  const range = parseByteRange(req.headers.range, total);
  if (!range) { res.writeHead(416, { 'Content-Range': 'bytes */' + total }); return res.end(); }
  if (range.status === 206) headers['Content-Range'] = `bytes ${range.start}-${range.end}/${total}`;
  headers['Content-Length'] = range.end - range.start + 1;
  res.writeHead(range.status, headers);
  res.end(req.method === 'HEAD' ? undefined : buf.subarray(range.start, range.end + 1));
}
async function serveRadioCover(req, res, id) {
  const track = (db.radioTracks || []).find(item => item.coverFileId === id);
  if (!track) return send(res, 404, 'Not found');
  const me = sessionUser(req);
  if (track.status === 'rejected' || track.status === 'pending'
    && !(me && !me.banned && (track.uploaderId === me.id || Core.canManageRadio(db, me)))) return send(res, 404, 'Not found');
  const buf = await getBlob(id);
  if (!buf) return send(res, 404, 'Not found');
  res.writeHead(200, {
    'Content-Type': track.coverMime || 'image/jpeg', 'Content-Length': buf.length,
    'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; img-src 'self'; sandbox",
    'Cache-Control': track.status === 'pending' ? 'private, no-store' : 'public, max-age=86400'
  });
  res.end(req.method === 'HEAD' ? undefined : buf);
}

/* ---------- радио: плеер и эфир (без изменений логики, добавлена валидация длины строк) ---------- */
const RADIO_PEER_ID = /^[a-f0-9]{24}$/;
const radioSignalQueues = new Map();
let radioBroadcast = null;
let radioPlayerState = { trackId: '', startedAt: 0, mode: 'auto', nextTrackId: '', nextRequestId: '',
  nextManualTrackId: '', afterIdentTrackId: '', afterIdentRequestId: '', advertisementResume: null };
let radioLastSkip = null, radioAutoSkipAt = 0, radioLastSoundboard = null;
const RADIO_MOODS = new Set(['auto', 'ny2027', 'holiday', 'victory', 'halloween', 'love', 'drive', 'lofi', 'party', 'chill']);
const radioAutoSkipListeners = new Map();
const radioListeners = new Map();
const radioRecentListeners = new Map();
const RADIO_LISTENER_TTL_MS = 60000;
const RADIO_TRACK_CROSSFADE_MS = 1500;
const RADIO_ADVERTISEMENT = {
  id: 'podolsk-radio-advertisement', title: 'Рекламная пауза · Радио Подольска',
  artist: 'Podolsk RP', fileUrl: '/radio-advertisement.mp3', durationMs: 24138
};
const RADIO_HOUR_MS = 60 * 60 * 1000;
const RADIO_IDENT_TRACKS = [
  { id: 'podolsk-radio-ident-1', title: 'Это Радио Подольск — не переключайся', fileUrl: '/radio-jingle-1.mp3', coverUrl: '/radio-jingle-night-city.webp', durationMs: 4441 },
  { id: 'podolsk-radio-ident-2', title: 'Слушайте на Радио Подольска', fileUrl: '/radio-jingle-2.mp3', coverUrl: '/radio-jingle-night-city.webp', durationMs: 9169 },
  { id: 'podolsk-radio-ident-3', title: 'Вы слушаете Радио Подольска', fileUrl: '/radio-jingle-3.mp3', coverUrl: '/radio-jingle-night-city.webp', durationMs: 5721 }
];
const RADIO_WINTER_START_JINGLE = {
  id: 'podolsk-radio-winter-start', title: 'Зимний вайб · Радио Подольска',
  fileUrl: '/radio-jingle-winter-start.mp3', coverUrl: '/radio-jingle-night-city.webp', durationMs: 13479
};
const RADIO_WINTER_END_JINGLE = {
  id: 'podolsk-radio-winter-end', title: 'Завершение новогоднего эфира · Радио Подольска',
  fileUrl: '/radio-jingle-winter-end.mp3', coverUrl: '/radio-jingle-night-city.webp', durationMs: 11807
};
const RADIO_ALL_JINGLES = [...RADIO_IDENT_TRACKS, RADIO_WINTER_START_JINGLE, RADIO_WINTER_END_JINGLE];
const radioWinterState = { active: false, manual: false, autoDate: '' };
const moscowClockFmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hour12: false
});
function moscowClockParts(ts = Date.now()) {
  const parts = {};
  for (const part of moscowClockFmt.formatToParts(new Date(ts))) {
    if (part.type !== 'literal') parts[part.type] = part.value;
  }
  const hour = Number(parts.hour) % 24;
  const minute = Number(parts.minute) || 0;
  return { dateKey: `${parts.year}-${parts.month}-${parts.day}`, minutesOfDay: hour * 60 + minute };
}
function setWinterVibe(enable, { manual = false, now = Date.now() } = {}) {
  const nextActive = !!enable;
  if (radioWinterState.active === nextActive && radioWinterState.manual === (nextActive && manual)) return false;
  radioWinterState.active = nextActive;
  radioWinterState.manual = nextActive && manual;
  const jingle = nextActive ? RADIO_WINTER_START_JINGLE : RADIO_WINTER_END_JINGLE;
  const nextTrack = chooseRadioTrack(radioPlayerState.lastTrackId || '');
  radioPlayerState.afterIdentTrackId = nextTrack ? nextTrack.id : '';
  radioPlayerState.afterIdentRequestId = '';
  setRadioPlayerTrack(jingle, 'ident', now);
  if (nextTrack) radioPlayerState.nextTrackId = nextTrack.id;
  broadcast('radio');
  return true;
}
function syncWinterVibeSchedule(now = Date.now()) {
  const { dateKey, minutesOfDay } = moscowClockParts(now);
  const inWindow = minutesOfDay >= 18 * 60 && minutesOfDay < 18 * 60 + 30;
  if (inWindow && radioWinterState.autoDate !== dateKey) {
    radioWinterState.autoDate = dateKey;
    if (!radioWinterState.active) setWinterVibe(true, { manual: false, now });
  } else if (!inWindow && radioWinterState.autoDate === dateKey) {
    radioWinterState.autoDate = '';
    if (radioWinterState.active && !radioWinterState.manual) setWinterVibe(false, { manual: false, now });
  }
}
function scheduleWinterVibeTimer() {
  syncWinterVibeSchedule(Date.now());
  const timer = setInterval(() => syncWinterVibeSchedule(Date.now()), 10000);
  timer.unref();
}
function nextRadioIdent() {
  const index = Number.isInteger(radioPlayerState.identIndex)
    ? (radioPlayerState.identIndex + 1) % RADIO_IDENT_TRACKS.length : 0;
  radioPlayerState.identIndex = index;
  return RADIO_IDENT_TRACKS[index];
}
function peekNextRadioIdent() {
  const index = Number.isInteger(radioPlayerState.identIndex)
    ? (radioPlayerState.identIndex + 1) % RADIO_IDENT_TRACKS.length : 0;
  return RADIO_IDENT_TRACKS[index];
}
function findRadioTrack(id) {
  return id === RADIO_ADVERTISEMENT.id ? RADIO_ADVERTISEMENT
    : RADIO_ALL_JINGLES.find(track => track.id === id)
      || (db.radioTracks || []).find(track => track.id === id && (!track.status || track.status === 'approved')) || null;
}
function isRadioIdent(track) { return !!track && RADIO_ALL_JINGLES.some(item => item.id === track.id); }
function isRadioAdvertisement(track) { return !!track && track.id === RADIO_ADVERTISEMENT.id; }
function radioCrossfadeDuration(track, nextTrack) {
  if (isRadioIdent(track) || isRadioAdvertisement(track) || isRadioIdent(nextTrack) || isRadioAdvertisement(nextTrack)) return 0;
  const durationMs = Number(track && track.durationMs) || 0;
  return durationMs > 0 ? Math.min(RADIO_TRACK_CROSSFADE_MS, Math.floor(durationMs / 4)) : 0;
}
function firstQueuedRadioRequest(excludeId) {
  if (radioWinterState.active) return null;
  return (db.radioRequests || []).find(item => item.status === 'approved' && item.trackId !== excludeId && findRadioTrack(item.trackId));
}
function chooseNextRadioTrack(excludeId) {
  const request = firstQueuedRadioRequest(excludeId);
  if (request) return { track: findRadioTrack(request.trackId), requestId: request.id };
  return { track: chooseRadioTrack(excludeId), requestId: '' };
}
function syncApprovedRadioRequest() {
  if (radioPlayerState.nextManualTrackId) return;
  const request = firstQueuedRadioRequest(radioPlayerState.lastTrackId);
  if (request && radioPlayerState.nextRequestId !== request.id) {
    radioPlayerState.nextTrackId = request.trackId;
    radioPlayerState.nextRequestId = request.id;
  }
}
function chooseRadioTrack(excludeId) {
  const allTracks = (db.radioTracks || []).filter(track => !track.status || track.status === 'approved');
  if (!allTracks.length) return null;
  const pool = radioWinterState.active
    ? allTracks.filter(track => track.winterVibe)
    : allTracks.filter(track => !track.winterVibe);
  const tracks = pool.length ? pool : allTracks;
  const recentCount = Math.min(5, Math.max(0, tracks.length - 1));
  const recentIds = new Set((db.radioHistory || []).slice(0, recentCount).map(item => item.trackId));
  const preferred = tracks.filter(track => track.id !== excludeId && !recentIds.has(track.id));
  const fallback = tracks.filter(track => track.id !== excludeId);
  const choices = preferred.length ? preferred : fallback.length ? fallback : tracks;
  return choices[Math.floor(Math.random() * choices.length)] || null;
}
function syncRadioNextPreview(currentTrack) {
  const request = firstQueuedRadioRequest(currentTrack.id);
  if (request) { radioPlayerState.afterIdentTrackId = request.trackId; radioPlayerState.afterIdentRequestId = request.id; return; }
  const previewRequest = (db.radioRequests || []).find(item => item.id === radioPlayerState.afterIdentRequestId);
  const preview = findRadioTrack(radioPlayerState.afterIdentTrackId);
  const allTracks = (db.radioTracks || []).filter(track => !track.status || track.status === 'approved');
  const hasWinterTracks = allTracks.some(track => track.winterVibe);
  const wrongPool = preview && (radioWinterState.active ? (hasWinterTracks && !preview.winterVibe) : false);
  if ((previewRequest && previewRequest.status !== 'approved') || !preview || preview.id === currentTrack.id || wrongPool) {
    const next = chooseRadioTrack(currentTrack.id);
    radioPlayerState.afterIdentTrackId = next ? next.id : '';
    radioPlayerState.afterIdentRequestId = '';
  }
}
function setRadioPlayerTrack(track, mode, now) {
  const afterIdentTrackId = radioPlayerState.afterIdentTrackId;
  const afterIdentRequestId = radioPlayerState.afterIdentRequestId;
  radioPlayerState = { ...radioPlayerState, trackId: track.id, startedAt: now, mode,
    nextTrackId: '', nextRequestId: '', nextManualTrackId: '', afterIdentTrackId: '', afterIdentRequestId: '', advertisementResume: null };
  const ident = RADIO_ALL_JINGLES.find(item => item.id === track.id);
  if (ident) {
    const rotatingIdx = RADIO_IDENT_TRACKS.indexOf(ident);
    if (rotatingIdx !== -1) radioPlayerState.identIndex = rotatingIdx;
    const queued = firstQueuedRadioRequest(radioPlayerState.lastTrackId);
    const preview = findRadioTrack(afterIdentTrackId);
    const previewRequest = (db.radioRequests || []).find(item => item.id === afterIdentRequestId && item.status === 'approved');
    const next = queued ? { track: findRadioTrack(queued.trackId), requestId: queued.id }
      : preview && preview.id !== radioPlayerState.lastTrackId
        ? { track: preview, requestId: previewRequest ? previewRequest.id : '' }
        : chooseNextRadioTrack(radioPlayerState.lastTrackId);
    radioPlayerState.nextTrackId = next.track ? next.track.id : '';
    radioPlayerState.nextRequestId = next.requestId;
    broadcast('radio');
    return;
  }
  radioPlayerState.nextTrackId = nextRadioIdent().id;
  const request = (db.radioRequests || []).find(item => item.status === 'approved' && item.trackId === track.id);
  if (request) { request.status = 'played'; request.playedAt = now; }
  db.radioHistory = db.radioHistory || [];
  db.radioHistory.unshift({ id: crypto.randomBytes(8).toString('hex'), trackId: track.id, title: track.title, artist: track.artist || '', playedAt: now });
  db.radioHistory = db.radioHistory.slice(0, 30);
  syncRadioNextPreview(track);
  scheduleSave();
  broadcast('radio');
}
function ensureRadioPlayer(now = Date.now()) {
  const tracks = (db.radioTracks || []).filter(track => !track.status || track.status === 'approved');
  if (radioPlayerState.trackId === RADIO_ADVERTISEMENT.id) {
    const advertisementEnd = radioPlayerState.startedAt + RADIO_ADVERTISEMENT.durationMs;
    if (now < advertisementEnd) return RADIO_ADVERTISEMENT;
    const resume = radioPlayerState.advertisementResume;
    if (resume && findRadioTrack(resume.trackId)) {
      const { positionMs, ...playback } = resume;
      radioPlayerState = { ...playback, startedAt: advertisementEnd - positionMs, advertisementResume: null };
    } else {
      radioPlayerState = { trackId: '', startedAt: 0, mode: 'auto', nextTrackId: '', nextRequestId: '',
        nextManualTrackId: '', afterIdentTrackId: '', afterIdentRequestId: '', advertisementResume: null,
        lastTrackId: radioPlayerState.lastTrackId || '', identIndex: radioPlayerState.identIndex };
    }
    broadcast('radio');
  }
  if (!tracks.length) {
    radioPlayerState = { trackId: '', startedAt: 0, mode: 'auto', nextTrackId: '', nextRequestId: '',
      nextManualTrackId: '', afterIdentTrackId: '', afterIdentRequestId: '', advertisementResume: null };
    return null;
  }
  let current = findRadioTrack(radioPlayerState.trackId);
  if (!current) { current = chooseRadioTrack(radioPlayerState.lastTrackId || ''); setRadioPlayerTrack(current, 'auto', now); return current; }
  if (radioWinterState.active && !isRadioIdent(current) && !isRadioAdvertisement(current) && !current.winterVibe && tracks.some(t => t.winterVibe)) {
    const winterTrack = chooseRadioTrack(current.id);
    if (winterTrack && winterTrack.winterVibe) { setRadioPlayerTrack(winterTrack, 'auto', now); return winterTrack; }
  }
  if (isRadioIdent(current)) {
    syncApprovedRadioRequest();
    if (radioWinterState.active && !radioPlayerState.nextManualTrackId && tracks.some(t => t.winterVibe)) {
      const queuedNext = findRadioTrack(radioPlayerState.nextTrackId);
      if (!queuedNext || !queuedNext.winterVibe) {
        const winterNext = chooseRadioTrack(radioPlayerState.lastTrackId || '');
        if (winterNext && winterNext.winterVibe) {
          radioPlayerState.nextTrackId = winterNext.id;
          radioPlayerState.nextRequestId = '';
        }
      }
    }
  } else {
    syncRadioNextPreview(current);
  }
  const durationMs = isRadioIdent(current) ? current.durationMs + 1200 : Number(current.durationMs) || 0;
  const next = findRadioTrack(radioPlayerState.nextTrackId)
    || (isRadioIdent(current) ? chooseNextRadioTrack(radioPlayerState.lastTrackId).track : peekNextRadioIdent());
  const crossfadeMs = radioCrossfadeDuration(current, next);
  const transitionAt = radioPlayerState.startedAt + durationMs - crossfadeMs;
  if (durationMs > 0 && now >= transitionAt) {
    if (!isRadioIdent(current)) radioPlayerState.lastTrackId = current.id;
    const transitionTrack = next || (isRadioIdent(current) ? chooseNextRadioTrack(radioPlayerState.lastTrackId).track : nextRadioIdent());
    if (transitionTrack) { setRadioPlayerTrack(transitionTrack, isRadioIdent(transitionTrack) ? 'ident' : 'auto', transitionAt); current = transitionTrack; }
  }
  return current;
}
function startRadioAdvertisement(now = Date.now()) {
  if (radioPlayerState.trackId === RADIO_ADVERTISEMENT.id) return false;
  ensureRadioPlayer(now);
  const current = findRadioTrack(radioPlayerState.trackId);
  const resume = current ? { ...radioPlayerState, positionMs: Math.max(0, now - radioPlayerState.startedAt) } : null;
  radioPlayerState = { ...radioPlayerState, trackId: RADIO_ADVERTISEMENT.id, startedAt: now,
    mode: 'advertisement', nextTrackId: '', nextRequestId: '', nextManualTrackId: '', advertisementResume: resume };
  broadcast('radio');
  return true;
}
let lastScheduledRadioAdvertisementSlot = -1;
function scheduleNextRadioAdvertisement() {
  const now = Date.now();
  const scheduledAt = (Math.floor(now / RADIO_HOUR_MS) + 1) * RADIO_HOUR_MS;
  const slot = Math.floor(scheduledAt / RADIO_HOUR_MS);
  const timer = setTimeout(() => {
    if (Math.floor(Date.now() / RADIO_HOUR_MS) === slot && lastScheduledRadioAdvertisementSlot !== slot) {
      lastScheduledRadioAdvertisementSlot = slot;
      startRadioAdvertisement(scheduledAt);
    }
    scheduleNextRadioAdvertisement();
  }, Math.max(0, scheduledAt - now));
  timer.unref();
}
function activeRadioListenerCount(now = Date.now()) {
  for (const [id, lastSeenAt] of radioListeners) if (now - lastSeenAt > RADIO_LISTENER_TTL_MS) radioListeners.delete(id);
  return radioListeners.size;
}
function radioListenerRoute(method, pathname, body) {
  if (method !== 'POST' || pathname !== '/api/radio/listeners') return { status: 404, data: { error: 'Не найдено' } };
  const listenerId = String(body && body.listenerId || '');
  if (!body || typeof body !== 'object' || Array.isArray(body)
    || !/^[a-f0-9]{24}$/.test(listenerId) || typeof body.listening !== 'boolean') {
    return { status: 400, data: { error: 'Неверное состояние прослушивания' } };
  }
  if (body.listening) { radioListeners.set(listenerId, Date.now()); radioRecentListeners.set(listenerId, Date.now()); }
  else radioListeners.delete(listenerId);
  return { status: 200, data: { listenerCount: activeRadioListenerCount() } };
}
function radioQueue(peerId, message) {
  const queue = radioSignalQueues.get(peerId) || [];
  if (queue.length < 100) queue.push(message);
  radioSignalQueues.set(peerId, queue);
}
function endRadioBroadcast() {
  if (!radioBroadcast) return;
  for (const peerId of radioBroadcast.listeners.keys()) radioSignalQueues.delete(peerId);
  radioSignalQueues.delete('host');
  radioBroadcast = null;
}
function radioPlayerRoute(method, pathname, me, body) {
  const fail = (status, error) => ({ status, data: { error } });
  const allowed = Core.handle(db, me, 'GET', '/radio/tracks');
  if (allowed.status >= 400) return { status: allowed.status, data: allowed.data };
  if (method === 'GET' && pathname === '/api/radio/player') {
    const now = Date.now(), current = ensureRadioPlayer(now);
    const track = current && (isRadioAdvertisement(current) ? RADIO_ADVERTISEMENT : RADIO_ALL_JINGLES.find(item => item.id === current.id)
      || allowed.data.items.find(item => item.id === current.id));
    const resume = isRadioAdvertisement(current) ? radioPlayerState.advertisementResume : null;
    const nextTrack = current && (resume ? findRadioTrack(resume.trackId) : findRadioTrack(radioPlayerState.nextTrackId));
    const resumeTrack = isRadioAdvertisement(current) && radioPlayerState.advertisementResume ? findRadioTrack(radioPlayerState.advertisementResume.trackId) : null;
    const upNextTrack = isRadioAdvertisement(current)
      ? resumeTrack && (isRadioIdent(resumeTrack) ? findRadioTrack(radioPlayerState.advertisementResume.nextTrackId) : resumeTrack)
      : current && (isRadioIdent(current) ? nextTrack : findRadioTrack(radioPlayerState.afterIdentTrackId));
    const upNextRequestId = isRadioAdvertisement(current)
      ? resumeTrack && isRadioIdent(resumeTrack) ? radioPlayerState.advertisementResume.nextRequestId : ''
      : current && (isRadioIdent(current) ? radioPlayerState.nextRequestId : radioPlayerState.afterIdentRequestId);
    const upNextRequest = (db.radioRequests || []).find(item => item.id === upNextRequestId && item.status === 'approved');
    const upNextUser = upNextRequest && db.users[upNextRequest.userId];
    const durationMs = current && (isRadioIdent(current) ? current.durationMs + 1200 : Number(current.durationMs) || 0);
    const nextForCrossfade = nextTrack || (current && !isRadioIdent(current) && !isRadioAdvertisement(current) ? peekNextRadioIdent() : null);
    const crossfadeMs = current ? radioCrossfadeDuration(current, nextForCrossfade) : 0;
    const transitionAt = durationMs > 0 ? radioPlayerState.startedAt + durationMs - crossfadeMs : 0;
    const nextTrackPositionMs = resume && nextTrack ? Math.max(0, Number(resume.positionMs) - crossfadeMs) : 0;
    const requestQueue = (db.radioRequests || []).filter(item => item.status === 'approved' && findRadioTrack(item.trackId))
      .sort((a, b) => a.createdAt - b.createdAt);
    const averageIdentDurationMs = RADIO_IDENT_TRACKS.reduce((t, i) => t + i.durationMs, 0) / RADIO_IDENT_TRACKS.length;
    let firstRequestEtaMs = 0;
    if (current && isRadioAdvertisement(current)) {
      const resumeState = radioPlayerState.advertisementResume;
      const resumeTrack = resumeState && findRadioTrack(resumeState.trackId);
      const resumeDuration = resumeTrack && (isRadioIdent(resumeTrack) ? resumeTrack.durationMs : Number(resumeTrack.durationMs) || 0);
      const resumeNextTrack = resumeState && findRadioTrack(resumeState.nextTrackId);
      const resumeCrossfade = resumeTrack ? radioCrossfadeDuration(resumeTrack, resumeNextTrack) : 0;
      const resumePositionMs = Math.max(0, Number(resumeState && resumeState.positionMs) || 0);
      firstRequestEtaMs = Math.max(0, RADIO_ADVERTISEMENT.durationMs - Math.max(0, now - radioPlayerState.startedAt));
      if (resumeTrack) firstRequestEtaMs += resumeDuration ? Math.max(0, resumeDuration - resumeCrossfade - resumePositionMs) : 180000;
      if (resumeTrack && !isRadioIdent(resumeTrack)) firstRequestEtaMs += averageIdentDurationMs;
    } else if (current) {
      firstRequestEtaMs = transitionAt ? Math.max(0, transitionAt - now) : 180000;
      if (!isRadioIdent(current)) firstRequestEtaMs += averageIdentDurationMs;
    }
    if (radioPlayerState.nextManualTrackId && current && isRadioIdent(current)) {
      const manual = findRadioTrack(radioPlayerState.nextManualTrackId);
      if (manual) firstRequestEtaMs += (Number(manual.durationMs) || 180000) + averageIdentDurationMs;
    }
    let etaMs = firstRequestEtaMs;
    const queue = requestQueue.map((request, index) => {
      const queuedTrack = findRadioTrack(request.trackId);
      const item = { id: request.id, trackId: request.trackId, title: queuedTrack.title, artist: queuedTrack.artist || '',
        coverUrl: queuedTrack.coverFileId ? '/radio-covers/' + queuedTrack.coverFileId : '',
        position: index + 1, etaMs: Math.round(etaMs), durationMs: Number(queuedTrack.durationMs) || 0 };
      etaMs += (Number(queuedTrack.durationMs) || 180000) + averageIdentDurationMs;
      return item;
    });
    const latestGreetingRaw = (db.radioGreetings || []).filter(g => g && g.status === 'approved').sort((a, b) => (b.reviewedAt || b.createdAt || 0) - (a.reviewedAt || a.createdAt || 0))[0] || null;
    const latestGreeting = latestGreetingRaw && (now - (latestGreetingRaw.reviewedAt || latestGreetingRaw.createdAt || 0) < 300000) ? pubRadioGreeting(latestGreetingRaw) : null;
    const allSchedule = (db.radioSchedule || []).filter(s => s && (s.startAt + (Number(s.durationMin) || 60) * 60000) > now - 300000).sort((a, b) => a.startAt - b.startAt);
    const activeShow = allSchedule.find(s => now >= s.startAt && now < s.startAt + (Number(s.durationMin) || 60) * 60000) || null;
    const activeMood = radioWinterState.active ? 'holiday' : (activeShow && activeShow.mood) || (db.radioSettings && db.radioSettings.mood) || 'auto';
    const latestAnnouncement = db.radioAnnouncement && (now - (db.radioAnnouncement.createdAt || 0) < 20000) ? db.radioAnnouncement : null;
    const latestSoundboard = radioLastSoundboard && (now - (radioLastSoundboard.at || 0) < 8000) ? radioLastSoundboard : null;
    return { status: 200, data: { active: !!track, track: track || null,
      winterVibe: radioWinterState.active,
      mood: activeMood,
      activeShow,
      schedule: allSchedule.slice(0, 12),
      latestGreeting,
      latestAnnouncement,
      latestSoundboard,
      mode: current ? radioPlayerState.mode : 'auto', startedAt: current ? radioPlayerState.startedAt : 0,
      serverTime: now, positionMs: current ? Math.max(0, now - radioPlayerState.startedAt) : 0,
      nextTrack: nextTrack && (RADIO_ALL_JINGLES.find(item => item.id === nextTrack.id) || allowed.data.items.find(item => item.id === nextTrack.id)) || null,
      upNextTrack: upNextTrack && allowed.data.items.find(item => item.id === upNextTrack.id) || null,
      upNextSource: isRadioAdvertisement(current) ? 'resume'
        : radioPlayerState.nextManualTrackId && isRadioIdent(current) ? 'manual' : upNextRequest ? 'request' : 'auto',
      upNextRequestedBy: upNextUser && (upNextUser.forumName || upNextUser.displayName || upNextUser.username) || '',
      transitionAt, nextTrackPositionMs,
      nextTrackStartedAt: resume && nextTrack ? transitionAt - nextTrackPositionMs : transitionAt,
      crossfadeMs, history: (db.radioHistory || []).slice(0, 20).map(item => {
        const historyTrack = findRadioTrack(item.trackId);
        return { ...item, coverUrl: historyTrack && historyTrack.coverFileId ? '/radio-covers/' + historyTrack.coverFileId : '' };
      }), queue, lastSkip: radioLastSkip && now - radioLastSkip.at < 180000 ? radioLastSkip : null,
      listenerCount: activeRadioListenerCount(now), volume: db.radioSettings.volume } };
  }
  if (method === 'POST' && pathname === '/api/radio/player/skip') {
    const now = Date.now();
    const current = findRadioTrack(radioPlayerState.trackId);
    const listenerId = String(body.listenerId || '');
    if (!current || String(body.trackId || '') !== radioPlayerState.trackId
      || Number(body.startedAt) !== radioPlayerState.startedAt) return fail(409, 'Текущий трек уже изменился');
    for (const [id, seenAt] of radioRecentListeners) if (now - seenAt > RADIO_LISTENER_TTL_MS) radioRecentListeners.delete(id);
    if (!/^[a-f0-9]{24}$/.test(listenerId) || !radioRecentListeners.has(listenerId)
      || now - radioRecentListeners.get(listenerId) > RADIO_LISTENER_TTL_MS) return fail(403, 'Нужно слушать радио, чтобы сообщить о проблеме воспроизведения');
    if (now - radioPlayerState.startedAt < 12000) return fail(429, 'Проверяем, удастся ли запустить трек');
    if (now - radioAutoSkipAt < 20000) return fail(429, 'Автопропуск недавно сработал, проверяем эфир');
    for (const [id, skippedAt] of radioAutoSkipListeners) if (now - skippedAt > 10 * 60 * 1000) radioAutoSkipListeners.delete(id);
    if (now - (radioAutoSkipListeners.get(listenerId) || 0) < 60000) return fail(429, 'Автопропуск для этого слушателя недавно срабатывал');
    const reason = body.reason === 'error' ? 'не удалось загрузить аудио' : 'воспроизведение зависло';
    radioLastSkip = { title: current.title, reason, at: now };
    radioAutoSkipAt = now;
    radioAutoSkipListeners.set(listenerId, now);
    if (isRadioAdvertisement(current)) {
      const resume = radioPlayerState.advertisementResume;
      if (resume && findRadioTrack(resume.trackId)) {
        const { positionMs, ...playback } = resume;
        radioPlayerState = { ...playback, startedAt: now - Math.max(0, Number(positionMs) || 0), advertisementResume: null };
      } else {
        radioPlayerState = { ...radioPlayerState, trackId: '', startedAt: 0, advertisementResume: null };
        ensureRadioPlayer(now);
      }
    } else if (isRadioIdent(current)) {
      const next = findRadioTrack(radioPlayerState.nextTrackId) || chooseNextRadioTrack(radioPlayerState.lastTrackId).track;
      if (next) setRadioPlayerTrack(next, 'auto', now);
      else { radioPlayerState = { ...radioPlayerState, trackId: '', startedAt: 0 }; ensureRadioPlayer(now); }
    } else {
      radioPlayerState.lastTrackId = current.id;
      const ident = nextRadioIdent();
      setRadioPlayerTrack(ident, 'ident', now);
    }
    scheduleSave(); broadcast('radio');
    return { status: 200, data: { ok: true, skipped: current.title, reason } };
  }
  if (method === 'POST' && pathname === '/api/radio/player/advertisement') {
    if (!Core.canHostRadio(db, me)) return fail(403, 'Запускать рекламу может только ведущий радио');
    const now = Date.now(); ensureRadioPlayer(now);
    if (radioPlayerState.trackId === RADIO_ADVERTISEMENT.id) return fail(409, 'Реклама уже звучит в эфире');
    startRadioAdvertisement(now);
    return { status: 200, data: { ok: true } };
  }
  if (method === 'POST' && pathname === '/api/radio/player/play') {
    if (!Core.canHostRadio(db, me)) return fail(403, 'Запускать треки может только ведущий радио');
    const track = (db.radioTracks || []).find(item => item.id === String(body.trackId || '')
      && (!item.status || item.status === 'approved'));
    if (!track) return fail(404, 'Трек не найден');
    const now = Date.now();
    const ident = nextRadioIdent();
    setRadioPlayerTrack(ident, 'manual-ident', now);
    radioPlayerState.nextTrackId = track.id;
    radioPlayerState.nextRequestId = '';
    radioPlayerState.nextManualTrackId = track.id;
    broadcast('radio');
    return { status: 200, data: { ok: true } };
  }
  if (method === 'POST' && pathname === '/api/radio/player/duration') {
    if (!Core.canManageRadio(db, me)) return fail(403, 'Обновлять длительность трека может только Web Developer');
    const track = (db.radioTracks || []).find(item => item.id === String(body.trackId || ''));
    const durationMs = Number(body.durationMs);
    if (!track) return fail(404, 'Трек не найден');
    if (!Number.isSafeInteger(durationMs) || durationMs < 1000 || durationMs > 12 * 60 * 60 * 1000) return fail(400, 'Недопустимая длительность трека');
    track.durationMs = durationMs; scheduleSave();
    return { status: 200, data: { ok: true } };
  }
  if (method === 'POST' && pathname === '/api/radio/player/volume') {
    if (!Core.canManageRadio(db, me)) return fail(403, 'Менять громкость радио может только Web Developer');
    const volume = Number(body.volume);
    if (!Number.isFinite(volume) || volume < 0 || volume > 1) return fail(400, 'Громкость должна быть от 0 до 100%');
    db.radioSettings.volume = volume; scheduleSave(); broadcast('radio');
    return { status: 200, data: { ok: true, volume } };
  }
  if (method === 'POST' && pathname === '/api/radio/player/winter-vibe') {
    if (!Core.canHostRadio(db, me)) return fail(403, 'Управлять режимом «Зимний вайб» может только ведущий радио');
    const nextActive = typeof (body && body.active) === 'boolean' ? body.active : !radioWinterState.active;
    setWinterVibe(nextActive, { manual: nextActive, now: Date.now() });
    return { status: 200, data: { ok: true, winterVibe: radioWinterState.active } };
  }
  if (method === 'POST' && pathname === '/api/radio/player/next') {
    if (!Core.canHostRadio(db, me)) return fail(403, 'Переключать треки может только ведущий радио');
    const now = Date.now();
    const current = findRadioTrack(radioPlayerState.trackId);
    if (current && !isRadioIdent(current) && !isRadioAdvertisement(current)) radioPlayerState.lastTrackId = current.id;
    const picked = chooseNextRadioTrack(radioPlayerState.lastTrackId);
    if (!picked || !picked.track) return fail(404, 'В библиотеке нет доступных треков');
    setRadioPlayerTrack(picked.track, picked.request ? 'request' : 'auto', now);
    scheduleSave(); broadcast('radio');
    return { status: 200, data: { ok: true, track: picked.track.title } };
  }
  if (method === 'POST' && pathname === '/api/radio/player/queue/move') {
    if (!Core.canHostRadio(db, me)) return fail(403, 'Управлять очередью может только ведущий радио');
    const reqId = String(body.requestId || '');
    const dir = Number(body.dir) < 0 ? -1 : 1;
    const queue = (db.radioRequests || []).filter(item => item.status === 'approved' && findRadioTrack(item.trackId))
      .sort((a, b) => a.createdAt - b.createdAt);
    const idx = queue.findIndex(item => item.id === reqId);
    const swapIdx = idx + dir;
    if (idx < 0) return fail(404, 'Заявка не найдена в очереди');
    if (swapIdx < 0 || swapIdx >= queue.length) return { status: 200, data: { ok: true } };
    const a = queue[idx], b = queue[swapIdx];
    const tmp = a.createdAt;
    a.createdAt = b.createdAt;
    b.createdAt = tmp === b.createdAt ? tmp + dir : tmp;
    scheduleSave(); broadcast('radio');
    return { status: 200, data: { ok: true } };
  }
  if (method === 'POST' && pathname === '/api/radio/player/queue/random') {
    if (!Core.canHostRadio(db, me)) return fail(403, 'Управлять очередью может только ведущий радио');
    const approvedTracks = (db.radioTracks || []).filter(t => !t.status || t.status === 'approved');
    if (!approvedTracks.length) return fail(404, 'Нет доступных треков');
    const queuedIds = new Set((db.radioRequests || []).filter(r => r.status === 'approved').map(r => r.trackId));
    const pool = approvedTracks.filter(t => t.id !== radioPlayerState.trackId && !queuedIds.has(t.id));
    const pickFrom = pool.length ? pool : approvedTracks;
    const track = pickFrom[Math.floor(Math.random() * pickFrom.length)];
    const now = Date.now();
    db.radioRequests = db.radioRequests || [];
    db.radioRequests.push({
      id: 'rr' + (db.seq = (db.seq || 1000) + 1),
      trackId: track.id,
      userId: me.id,
      status: 'approved',
      createdAt: now,
      reviewedAt: now,
      reviewedBy: me.id
    });
    scheduleSave(); broadcast('radio');
    return { status: 200, data: { ok: true, title: track.title } };
  }
  if (method === 'POST' && pathname === '/api/radio/player/mood') {
    if (!Core.canHostRadio(db, me)) return fail(403, 'Менять атмосферу плеера может только ведущий радио');
    const mood = String(body.mood || 'auto').trim();
    if (!RADIO_MOODS.has(mood)) return fail(400, 'Неизвестный режим атмосферы');
    db.radioSettings = db.radioSettings || {};
    db.radioSettings.mood = mood;
    scheduleSave(); broadcast('radio');
    return { status: 200, data: { ok: true, mood } };
  }
  if (method === 'POST' && pathname === '/api/radio/player/announcement') {
    if (!Core.canHostRadio(db, me)) return fail(403, 'Выпускать важные объявления может только ведущий радио');
    const text = String(body.text || '').replace(/\s+/g, ' ').trim().slice(0, 180);
    if (!text) return fail(400, 'Введите текст объявления');
    const now = Date.now();
    db.radioAnnouncement = {
      id: 'ra' + (db.seq = (db.seq || 1000) + 1),
      text,
      authorName: me.forumName || me.displayName || me.username || 'Ведущий',
      createdAt: now
    };
    scheduleSave(); broadcast('radio');
    return { status: 200, data: { ok: true, announcement: db.radioAnnouncement } };
  }
  if (method === 'POST' && pathname === '/api/radio/player/soundboard') {
    if (!Core.canHostRadio(db, me)) return fail(403, 'Использовать саундборд может только ведущий радио');
    const effect = String(body.effect || '').trim().slice(0, 40);
    if (!effect) return fail(400, 'Выберите эффект');
    radioLastSoundboard = {
      id: 'sb' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      effect,
      by: me.forumName || me.displayName || me.username || 'Ведущий',
      at: Date.now()
    };
    broadcast('radio');
    return { status: 200, data: { ok: true, soundboard: radioLastSoundboard } };
  }
  return fail(404, 'Не найдено');
}
function radioScheduleRoute(method, pathname, me, body) {
  body = body || {};
  const fail = (status, error) => ({ status, data: { error } });
  const allowed = Core.handle(db, me, 'GET', '/radio/tracks');
  if (allowed.status >= 400) return { status: allowed.status, data: allowed.data };
  const now = Date.now();
  db.radioSchedule = (db.radioSchedule || []).filter(s => s && (s.startAt + (Number(s.durationMin) || 60) * 60000) > now - 3600000);
  if (method === 'GET' && pathname === '/api/radio/schedule') {
    return { status: 200, data: { items: db.radioSchedule.slice().sort((a, b) => a.startAt - b.startAt) } };
  }
  if (method === 'POST' && pathname === '/api/radio/schedule') {
    if (!Core.canHostRadio(db, me)) return fail(403, 'Бронировать эфиры может только ведущий радио');
    const title = String(body.title || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    const startAt = Number(body.startAt);
    const durationMin = Math.max(15, Math.min(240, Number(body.durationMin) || 60));
    const mood = RADIO_MOODS.has(String(body.mood || '')) ? String(body.mood) : 'auto';
    if (!title) return fail(400, 'Укажите название эфира');
    if (!Number.isFinite(startAt) || startAt < now - 10 * 60000 || startAt > now + 14 * 86400000) {
      return fail(400, 'Выберите корректную дату и время в ближайшие 14 дней');
    }
    const endAt = startAt + durationMin * 60000;
    const conflict = db.radioSchedule.find(s => startAt < (s.startAt + (Number(s.durationMin) || 60) * 60000) && endAt > s.startAt);
    if (conflict) return fail(409, `Это время уже забронировал ${conflict.hostName} («${conflict.title}»)`);
    const slot = {
      id: 'rs' + (db.seq = (db.seq || 1000) + 1),
      hostId: me.id,
      hostName: me.forumName || me.displayName || me.username || 'Ведущий',
      title,
      startAt,
      durationMin,
      mood,
      createdAt: now
    };
    db.radioSchedule.push(slot);
    db.radioSchedule.sort((a, b) => a.startAt - b.startAt);
    scheduleSave(); broadcast('radio');
    return { status: 200, data: { ok: true, slot } };
  }
  const delMatch = pathname.match(/^\/api\/radio\/schedule\/([\w-]+)$/);
  if (method === 'DELETE' && delMatch) {
    if (!Core.canHostRadio(db, me)) return fail(403, 'Удалять бронь может только ведущий радио');
    const idx = db.radioSchedule.findIndex(s => s.id === delMatch[1]);
    if (idx < 0) return fail(404, 'Бронь не найдена');
    if (db.radioSchedule[idx].hostId !== me.id && !Core.canManageRadio(db, me)) return fail(403, 'Можно отменять только свою бронь');
    db.radioSchedule.splice(idx, 1);
    scheduleSave(); broadcast('radio');
    return { status: 200, data: { ok: true } };
  }
  return fail(404, 'Не найдено');
}
function radioLiveRoute(method, pathname, search, me, body) {
  body = body || {};
  const fail = (status, error) => ({ status, data: { error } });
  const allowed = Core.handle(db, me, 'GET', '/radio/tracks');
  if (allowed.status >= 400) return { status: allowed.status, data: allowed.data };
  const now = Date.now();
  if (radioBroadcast && now - radioBroadcast.lastSeenAt > 30000) endRadioBroadcast();
  if (method === 'GET' && pathname === '/api/radio/live') {
    const isBroadcaster = !!(radioBroadcast && me && me.id === radioBroadcast.userId && Core.canHostRadio(db, me));
    return { status: 200, data: { active: !!radioBroadcast, speaker: radioBroadcast ? radioBroadcast.speaker : '',
      voiceActive: !!(radioBroadcast && radioBroadcast.voiceActive),
      startedAt: radioBroadcast ? radioBroadcast.startedAt : 0, listenerCount: radioBroadcast ? radioBroadcast.listeners.size : 0,
      sessionId: radioBroadcast ? radioBroadcast.sessionId : '', isBroadcaster,
      broadcasterSessionId: isBroadcaster ? radioBroadcast.sessionId : '' } };
  }
  if (method === 'POST' && pathname === '/api/radio/live/start') {
    if (!Core.canHostRadio(db, me)) return fail(403, 'Выходить в эфир может только ведущий радио');
    if (radioBroadcast) return fail(409, 'В эфире уже говорит ' + radioBroadcast.speaker);
    const sessionId = crypto.randomBytes(16).toString('hex');
    radioBroadcast = { userId: me.id, speaker: String(me.forumName || me.displayName || me.username || 'Ведущий').slice(0, 100),
      sessionId, startedAt: now, lastSeenAt: now, voiceActive: false, listeners: new Map() };
    radioSignalQueues.set('host', []);
    return { status: 200, data: { ok: true, sessionId } };
  }
  if (method === 'POST' && pathname === '/api/radio/live/stop') {
    if (!radioBroadcast || !me || me.id !== radioBroadcast.userId || !Core.canHostRadio(db, me)) return fail(403, 'Нет активного эфира для остановки');
    if (body.sessionId !== radioBroadcast.sessionId) return fail(409, 'Эфир уже завершён');
    endRadioBroadcast();
    return { status: 200, data: { ok: true } };
  }
  if (method === 'POST' && pathname === '/api/radio/live/join') {
    if (!radioBroadcast || body.sessionId !== radioBroadcast.sessionId) return fail(409, 'Эфир уже завершён');
    if (!RADIO_PEER_ID.test(String(body.peerId || ''))) return fail(400, 'Неверный идентификатор слушателя');
    if (me && me.id === radioBroadcast.userId) return fail(409, 'Ведущий не может подключиться к собственному эфиру');
    if (radioBroadcast.listeners.size >= 12) return fail(503, 'В эфире уже максимальное число слушателей');
    if (radioBroadcast.listeners.has(body.peerId)) return fail(409, 'Вы уже подключены к эфиру');
    radioBroadcast.listeners.set(body.peerId, { lastSeenAt: now });
    radioQueue('host', { type: 'join', peerId: body.peerId });
    return { status: 200, data: { ok: true, speaker: radioBroadcast.speaker } };
  }
  if (method === 'POST' && pathname === '/api/radio/live/heartbeat') {
    if (!radioBroadcast || body.sessionId !== radioBroadcast.sessionId) return fail(409, 'Эфир уже завершён');
    if (body.peerId === 'host' && me && me.id === radioBroadcast.userId && Core.canHostRadio(db, me)) radioBroadcast.lastSeenAt = now;
    else {
      const listener = RADIO_PEER_ID.test(String(body.peerId || '')) && radioBroadcast.listeners.get(body.peerId);
      if (!listener) return fail(409, 'Подключение к эфиру завершено');
      listener.lastSeenAt = now;
    }
    return { status: 200, data: { ok: true } };
  }
  if (method === 'POST' && pathname === '/api/radio/live/leave') {
    if (radioBroadcast && body.sessionId === radioBroadcast.sessionId && RADIO_PEER_ID.test(String(body.peerId || ''))) {
      if (radioBroadcast.listeners.delete(body.peerId)) radioQueue('host', { type: 'leave', peerId: body.peerId });
      radioSignalQueues.delete(body.peerId);
    }
    return { status: 200, data: { ok: true } };
  }
  if (method === 'POST' && pathname === '/api/radio/live/signal') {
    if (!radioBroadcast || body.sessionId !== radioBroadcast.sessionId) return fail(409, 'Эфир уже завершён');
    if (!body.data || typeof body.data !== 'object' || Array.isArray(body.data)) return fail(400, 'Неверный сигнал');
    let data; try { data = JSON.stringify(body.data); } catch { return fail(400, 'Неверный сигнал'); }
    if (!data || data.length > 32000) return fail(400, 'Сигнал слишком большой');
    if (body.peerId === 'host' && me && me.id === radioBroadcast.userId && Core.canHostRadio(db, me)) {
      if (!radioBroadcast.listeners.has(body.to) || !['offer', 'candidate', 'end', 'voice'].includes(body.type)) return fail(400, 'Неверный адрес или тип сигнала');
      if (body.type === 'voice' && typeof body.data.active !== 'boolean') return fail(400, 'Неверное состояние голоса');
      radioBroadcast.lastSeenAt = now;
      if (body.type === 'voice') radioBroadcast.voiceActive = body.data.active;
      if (body.type === 'end') { radioBroadcast.listeners.delete(body.to); radioSignalQueues.delete(body.to); return { status: 200, data: { ok: true } }; }
      radioQueue(body.to, { type: body.type, peerId: 'host', data: body.data });
    } else {
      const listener = RADIO_PEER_ID.test(String(body.peerId || '')) && radioBroadcast.listeners.get(body.peerId);
      if (!listener || body.to !== 'host' || !['answer', 'candidate'].includes(body.type)) return fail(403, 'Нет доступа к этому эфиру');
      listener.lastSeenAt = now;
      radioQueue('host', { type: body.type, peerId: body.peerId, data: body.data });
    }
    return { status: 200, data: { ok: true } };
  }
  if (method === 'GET' && pathname === '/api/radio/live/signals') {
    if (!radioBroadcast || search.get('sessionId') !== radioBroadcast.sessionId) return fail(409, 'Эфир уже завершён');
    const peerId = search.get('peerId');
    if (peerId === 'host' && me && me.id === radioBroadcast.userId && Core.canHostRadio(db, me)) radioBroadcast.lastSeenAt = now;
    else {
      const listener = RADIO_PEER_ID.test(String(peerId || '')) && radioBroadcast.listeners.get(peerId);
      if (!listener) return fail(403, 'Нет доступа к этому эфиру');
      listener.lastSeenAt = now;
    }
    const messages = radioSignalQueues.get(peerId) || [];
    radioSignalQueues.set(peerId, []);
    return { status: 200, data: { messages } };
  }
  return fail(404, 'Не найдено');
}
setInterval(() => {
  if (!radioBroadcast) return;
  const now = Date.now();
  if (now - radioBroadcast.lastSeenAt > 30000) return endRadioBroadcast();
  for (const [peerId, listener] of radioBroadcast.listeners) {
    if (now - listener.lastSeenAt > 30000) {
      radioBroadcast.listeners.delete(peerId);
      radioSignalQueues.delete(peerId);
      radioQueue('host', { type: 'leave', peerId });
    }
  }
}, 10000).unref();

/* ---------- главный сервер ---------- */
const server = http.createServer(async (req, res) => {
  try {
    // Защита от гигантских заголовков
    if ((req.rawHeaders || []).length / 2 > LIMITS.headerCount) return send(res, 431, { error: 'Слишком много заголовков' });
    const headerSize = (req.rawHeaders || []).reduce((s, h) => s + h.length, 0);
    if (headerSize > LIMITS.headerSize) return send(res, 431, { error: 'Заголовки слишком большие' });

    const fwd = TRUST_PROXY ? String(req.headers['x-real-ip'] || req.headers['x-forwarded-for'] || '').split(',')[0].trim() : '';
    const ip = fwd || req.socket.remoteAddress || '';
    const u = new URL(req.url, BASE_URL);
    const p = u.pathname;

    /* ── аутентификация: жёсткий лимит ── */
    if (p === '/auth/discord' && req.method === 'GET') {
      if (rateLimit(ip, 'auth', LIMITS.authPerMin)) return send(res, 429, 'Слишком много попыток');
      return authStart(req, res);
    }
    if (p === '/auth/discord/callback' && req.method === 'GET') {
      if (rateLimit(ip, 'auth', LIMITS.authPerMin)) return send(res, 429, 'Слишком много попыток');
      return authCallback(req, res, u);
    }
    if (p === '/auth/logout' && req.method === 'POST') {
      if (rateLimit(ip, 'auth', LIMITS.authPerMin)) return send(res, 429, 'Слишком много попыток');
      const sid = cookies(req).sid; const u0 = sessionUser(req); if (u0) u0.lastSeenAt = 0;
      if (sid) { delete db.sessions[sha(sid)]; scheduleSave(); }
      setCookie(res, 'sid', '', 0);
      if (u0) {
        sendDiscordActivityLog({
          title: '🔴 Выход с форума',
          description: `${formatActorLabel(u0, ip)} вышел из аккаунта.`,
          color: 0xf85149,
          actor: u0,
          ip
        });
      }
      return send(res, 200, { ok: true });
    }
    if ((p === '/auth/register' || p === '/auth/login') && req.method === 'POST') {
      return send(res, 410, { error: 'Регистрация и вход по почте отключены. Используйте вход через Discord.' });
    }

    /* ── API ── */
    if (p.startsWith('/api/')) {
      if (p === '/api/health') return send(res, 200, { bootId: BOOT_ID, time: Date.now(), maintenance: !!(db.site && db.site.maintenance) });
      if (p === '/api/events' && req.method === 'GET') return openEvents(req, res, ip);

      // Раздельные лимиты: чтение vs мутации vs авторизация
      const isMutate = req.method !== 'GET' && req.method !== 'HEAD';
      if (isMutate) {
        if (rateLimit(ip, 'mutate', LIMITS.apiMutatePerMin)) return send(res, 429, { error: 'Синхронизация с сервером... Обновите страницу...' });
      } else {
        if (rateLimit(ip, 'read', LIMITS.apiReadPerMin)) return send(res, 429, { error: 'Синхронизация с сервером... Обновите страницу...' });
      }

      // CSRF: для мутаций требуем совпадения Origin/Host (если Origin есть)
      if (isMutate) {
        const origin = req.headers.origin;
        if (origin) {
          try {
            if (new URL(origin).host !== req.headers.host) return send(res, 403, { error: 'Запрещено' });
          } catch { return send(res, 403, { error: 'Запрещено' }); }
        }
        // Если Origin нет, но есть Sec-Fetch-Site — тоже проверяем
        const sfs = req.headers['sec-fetch-site'];
        if (sfs && sfs !== 'same-origin' && sfs !== 'none') return send(res, 403, { error: 'Запрещено' });
      }

      /* ── сигнал деплоя ── */
      if (p === '/api/deploy/restart-notice') {
        if (req.method !== 'POST') return send(res, 405, { error: 'Используйте POST' });
        if (RESTART_NOTICE_TOKEN.length < 32) return send(res, 503, { error: 'Сигнал деплоя не настроен' });
        const match = /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization || ''));
        const supplied = Buffer.from(match ? match[1] : '', 'utf8');
        const expected = Buffer.from(RESTART_NOTICE_TOKEN, 'utf8');
        if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) {
          req.resume();
          return send(res, 401, { error: 'Неверный токен сигнала деплоя' });
        }
        req.resume();
        const notice = Core.createSystemNotification(db, 'Технический рестарт', 'Начинается техническое обновление. Форум и игровые сервисы могут быть временно недоступны.');
        scheduleSave(); broadcast('notify');
        return send(res, 200, { ok: true, notificationId: notice.id });
      }

      /* ── загрузки ── */
      if (p === '/api/upload' && req.method === 'POST') return handleUpload(req, res, ip, u);
      if (p === '/api/radio/upload' && req.method === 'POST') return handleRadioUpload(req, res, ip);
      if (p === '/api/radio/cover' && req.method === 'POST') return handleRadioCoverUpload(req, res, ip, u);
      if (p === '/api/radio/tracks' && req.method === 'POST') return send(res, 405, { error: 'Используйте загрузку аудиофайла' });

      /* ── тело запроса ── */
      let body = {};
      if (isMutate && p !== '/api/deploy/restart-notice') {
        try { body = await readBody(req, LIMITS.jsonBodyBytes); }
        catch (e) { return send(res, e.code || 400, { error: e.code === 413 ? 'Тело запроса слишком большое' : 'Неверный запрос' }); }
      }
      const me = sessionUser(req);


      /* ── интеграция с игрой (Roblox) и Discord-ботом ── */
      if (p.startsWith('/api/game/')) {
        const gameToken = String(req.headers['x-game-token'] || (req.headers.authorization || '').replace(/^Bearer\s+/i, '')).trim();
        if (!GAME_SYNC_TOKEN || gameToken !== GAME_SYNC_TOKEN) {
          return send(res, 401, { error: 'Неверный ключ синхронизации игры' });
        }
        if (p === '/api/game/punishments/check' && req.method === 'GET') {
          Core.syncPunishmentExpiry(db);
          const nick = String(u.searchParams.get('nick') || '').trim().replace(/^@/, '').toLowerCase();
          if (!nick) return send(res, 400, { error: 'Укажите nick' });
          const active = (db.punishments || [])
            .filter(x => x.status === 'active' && String(x.robloxNick || '').trim().toLowerCase() === nick);
          const activeBan = active.find(x => x.type === 'ban') || null;
          return send(res, 200, { ok: true, banned: !!activeBan, ban: activeBan, active });
        }
        if (p === '/api/game/commands' && req.method === 'GET') {
          const items = (db.gameCommands || []).filter(c => !c.ackedAt).slice(0, 100);
          return send(res, 200, { ok: true, items });
        }
        if (p === '/api/game/commands/ack' && req.method === 'POST') {
          const ids = new Set(Array.isArray(body.ids) ? body.ids.map(String) : []);
          const now = Date.now();
          let count = 0;
          for (const cmd of (db.gameCommands || [])) {
            if (ids.has(cmd.id) && !cmd.ackedAt) { cmd.ackedAt = now; count++; }
          }
          if (count) scheduleSave();
          return send(res, 200, { ok: true, acked: count });
        }
        if (p === '/api/game/punishments/ingest' && req.method === 'POST') {
          const robloxNick = String(body.robloxNick || '').trim().replace(/^@/, '').slice(0, 40);
          const type = String(body.type || 'warn').trim().toLowerCase();
          const reason = String(body.reason || '').trim().slice(0, 500);
          if (robloxNick.length < 2 || !['warn', 'mute', 'kick', 'jail', 'ban'].includes(type) || reason.length < 2) {
            return send(res, 400, { error: 'Неверные параметры наказания' });
          }
          const durationMin = Math.max(0, Math.min(525600, Math.floor(Number(body.durationMin) || 0)));
          const now = Date.now();
          const seq = (db.seq = (db.seq || 1000) + 1);
          const targetUser = Core.findUserForPunishment(db, robloxNick, body.discordId);
          const item = {
            id: 'P-' + seq,
            robloxNick,
            userId: targetUser ? targetUser.id : '',
            type,
            reason,
            durationMin,
            expiresAt: (type === 'ban' || type === 'mute' || type === 'jail') && durationMin > 0 ? now + durationMin * 60000 : 0,
            issuedById: '',
            issuedBy: String(body.issuedBy || 'Сервер').slice(0, 60),
            source: body.source === 'discord' ? 'discord' : 'game',
            status: type === 'kick' ? 'expired' : 'active',
            revokedById: '',
            revokedBy: '',
            revokedAt: 0,
            revokeReason: '',
            createdAt: now
          };
          db.punishments = db.punishments || [];
          db.punishments.push(item);
          if (targetUser) {
            db.notifications = db.notifications || [];
            db.notifications.push({
              id: 'N-' + (db.seq = (db.seq || 1000) + 1),
              userId: targetUser.id,
              type: 'punishment_issued',
              title: `Наказание #${item.id}`,
              body: `${item.issuedBy}: ${reason}`,
              href: '#/support',
              createdAt: now
            });
          }
          scheduleSave(); broadcast('change'); broadcast('notify');
          if (body.notifyDiscord) sendPunishmentWebhook(item, 'issued').catch(() => {});
          return send(res, 200, { ok: true, punishment: item });
        }
        return send(res, 404, { error: 'Неизвестный маршрут игры' });
      }

      /* ── радио ── */
      if (p === '/api/radio/listeners') {
        const lid = String(body && body.listenerId || '');
        const wasListening = lid ? radioListeners.has(lid) : false;
        const result = radioListenerRoute(req.method, p, body);
        if (result.status < 400 && typeof body.listening === 'boolean') {
          if (!wasListening && body.listening) {
            sendDiscordActivityLog({ title: '🎧 Включил радио', description: `${formatActorLabel(me, ip)} включил прослушивание радио.`, color: 0x3fb950, actor: me, ip });
          } else if (wasListening && !body.listening) {
            sendDiscordActivityLog({ title: '🔇 Выключил радио', description: `${formatActorLabel(me, ip)} выключил радио.`, color: 0x8b949e, actor: me, ip });
          }
        }
        return send(res, result.status, result.data);
      }
      if (p === '/api/radio/player' || p.startsWith('/api/radio/player/')) {
        const result = radioPlayerRoute(req.method, p, me, body);
        if (req.method !== 'GET' && result.status < 400) {
          const info = describeRadioAction(req.method, p, body, result.data, me);
          if (info) sendDiscordActivityLog({ ...info, actor: me, ip });
        }
        return send(res, result.status, result.data);
      }
      if (p === '/api/radio/live' || p.startsWith('/api/radio/live/')) {
        const result = radioLiveRoute(req.method, p, u.searchParams, me, body);
        if (req.method !== 'GET' && result.status < 400) {
          const info = describeRadioAction(req.method, p, body, result.data, me);
          if (info) sendDiscordActivityLog({ ...info, actor: me, ip });
        }
        return send(res, result.status, result.data);
      }
      if (p === '/api/radio/schedule' || p.startsWith('/api/radio/schedule/')) {
        const result = radioScheduleRoute(req.method, p, me, body);
        if (req.method !== 'GET' && result.status < 400) {
          const info = describeRadioAction(req.method, p, body, result.data, me);
          if (info) sendDiscordActivityLog({ ...info, actor: me, ip });
        }
        return send(res, result.status, result.data);
      }
      if (p === '/api/radio/requests' && req.method === 'POST' && radioWinterState.active) {
        return send(res, 409, { error: 'Сейчас идёт эфир «Зимний вайб» — заказ песен временно закрыт' });
      }
      const radioDelete = p.match(/^\/api\/radio\/tracks\/([\w-]+)$/);
      if (radioDelete && req.method === 'DELETE') {
        const result = Core.handle(db, me, 'DELETE', '/radio/tracks/' + radioDelete[1], {});
        if (result.status >= 400) return send(res, result.status, result.data);
        try { await delBlob(result.data.fileId); } catch (e) { console.error('Не удалось удалить аудиофайл радио:', e.message); }
        if (result.data.coverFileId) { try { await delBlob(result.data.coverFileId); } catch (e) { console.error('Не удалось удалить обложку радио:', e.message); } }
        scheduleSave(); broadcast('change');
        sendDiscordActivityLog({ title: '🗑 Удалён трек с радио', description: `${formatActorLabel(me, ip)} удалил трек \`${radioDelete[1]}\`.`, color: 0xf85149, actor: me, ip });
        return send(res, 200, { ok: true });
      }
      const radioWinterToggle = p.match(/^\/api\/radio\/tracks\/([\w-]+)\/winter$/);
      if (radioWinterToggle && req.method === 'POST') {
        const result = Core.handle(db, me, 'POST', '/radio/tracks/' + radioWinterToggle[1] + '/winter', body);
        if (result.status >= 400) return send(res, result.status, result.data);
        ensureRadioPlayer();
        scheduleSave(); broadcast('change'); broadcast('radio');
        sendDiscordActivityLog({ title: '❄ Метка «Зимний вайб» у трека', description: `${formatActorLabel(me, ip)} обновил новогоднюю метку трека \`${radioWinterToggle[1]}\`.`, color: 0x7dd3fc, actor: me, ip });
        return send(res, 200, result.data);
      }
      const radioSubmissionReview = p.match(/^\/api\/radio\/submissions\/([\w-]+)\/review$/);
      if (radioSubmissionReview && req.method === 'POST') {
        const result = Core.handle(db, me, 'POST', '/radio/submissions/' + radioSubmissionReview[1] + '/review', body);
        if (result.status >= 400) return send(res, result.status, result.data);
        for (const id of [result.data.fileId, result.data.coverFileId].filter(Boolean)) {
          try { await delBlob(id); } catch (e) { console.error('Не удалось удалить отклонённый трек радио:', e.message); }
        }
        ensureRadioPlayer(); scheduleSave(); broadcast('change'); broadcast('radio'); broadcast('notify');
        sendDiscordActivityLog({ title: body.status === 'approved' ? '✅ Одобрена заявка трека' : '❌ Отклонена заявка трека', description: `${formatActorLabel(me, ip)} проверил загруженный трек \`${radioSubmissionReview[1]}\`.`, color: body.status === 'approved' ? 0x3fb950 : 0xf85149, actor: me, ip });
        return send(res, 200, { ok: true, submission: result.data.submission });
      }

      /* ── медиа ── */
      const mediaReview = p.match(/^\/api\/media\/submissions\/([\w-]+)\/review$/);
      if (mediaReview && req.method === 'POST') {
        const access = Core.handle(db, me, 'GET', '/media/submissions');
        if (access.status >= 400) return send(res, access.status, access.data);
        if (!access.data.canReview) return send(res, 403, { error: 'Нет права рассматривать медиа-заявки' });
        if (body.status === 'approved' && !MEDIA_WEBHOOK_URL) return send(res, 503, { error: 'Медиа-канал не подключён: задайте MEDIA_WEBHOOK_URL.' });
        const r = Core.handle(db, me, 'POST', '/media/submissions/' + mediaReview[1] + '/review', body);
        if (r.status >= 400) return send(res, r.status, r.data);
        const submission = db.mediaSubmissions.find(x => x.id === mediaReview[1]);
        if (body.status === 'approved') submission.deliveryStatus = 'sending';
        scheduleSave(); broadcast('change'); broadcast('notify');
        if (body.status === 'approved') {
          try {
            const posted = await publishMediaSubmission(submission);
            submission.deliveryStatus = 'sent'; submission.discordMessageId = posted.id || '';
            scheduleSave();
            return send(res, 200, { ok: true, submission: r.data.submission, delivered: true });
          } catch (e) {
            submission.deliveryStatus = 'failed'; scheduleSave(); broadcast('change');
            console.error('Media webhook:', e.message);
            return send(res, 502, { error: 'Заявка одобрена, но Discord не принял ссылку. Используйте повторную отправку.', deliveryFailed: true });
          }
        }
        return send(res, 200, r.data);
      }
      const mediaPublish = p.match(/^\/api\/media\/submissions\/([\w-]+)\/publish$/);
      if (mediaPublish && req.method === 'POST') {
        const submission = db.mediaSubmissions.find(x => x.id === mediaPublish[1]);
        if (!submission || submission.status !== 'approved') return send(res, 404, { error: 'Одобренная заявка не найдена' });
        const who = Core.handle(db, me, 'GET', '/media/submissions').data;
        if (!who.canReview) return send(res, 403, { error: 'Нет права повторно отправлять видео' });
        if (submission.deliveryStatus !== 'failed') return send(res, 409, { error: submission.deliveryStatus === 'sent' ? 'Видео уже отправлено в Discord' : 'Отправка уже выполняется или ещё не началась' });
        if (!MEDIA_WEBHOOK_URL) return send(res, 503, { error: 'Медиа-канал не подключён: задайте MEDIA_WEBHOOK_URL.' });
        submission.deliveryStatus = 'sending'; scheduleSave(); broadcast('change');
        try {
          const posted = await publishMediaSubmission(submission);
          submission.deliveryStatus = 'sent'; submission.discordMessageId = posted.id || '';
          scheduleSave(); broadcast('change');
          return send(res, 200, { ok: true });
        } catch (e) {
          submission.deliveryStatus = 'failed'; scheduleSave(); broadcast('change');
          console.error('Media webhook retry:', e.message);
          return send(res, 502, { error: 'Discord не принял ссылку. Попробуйте повторить отправку.' });
        }
      }

      /* ── админ-хранилище ── */
      if (p === '/api/admin/storage' && req.method === 'GET') {
        const who = Core.handle(db, me, 'GET', '/me').data.user;
        if (!who || !who.canMaintenance) return send(res, 403, { error: 'Нет доступа' });
        return send(res, 200, { storage: {
          kind: storage.kind, onRailway: ON_RAILWAY, rev: storage.rev, pending: storage.dirty || storage.saving,
          lastSaveAt: storage.lastSaveAt, lastError: storage.lastError, lastErrorAt: storage.lastErrorAt,
          failures: storage.failures, conflicts: storage.conflicts, startedAt: storage.startedAt,
          users: Object.keys(db.users || {}).length, topics: (db.topics || []).length, posts: (db.posts || []).length
        }});
      }
      if (p === '/api/admin/storage/save' && req.method === 'POST') {
        const who = Core.handle(db, me, 'GET', '/me').data.user;
        if (!who || !who.canMaintenance) return send(res, 403, { error: 'Нет доступа' });
        try { await saveNow(); return send(res, 200, { ok: true, lastSaveAt: storage.lastSaveAt }); }
        catch (e) { return send(res, 500, { error: 'Не удалось сохранить: ' + e.message }); }
      }

      /* ── синхронизация профиля и ролей Discord ── */
      if (p === '/api/forum/profile/sync' && req.method === 'POST') {
        if (!me || me.banned) return send(res, 401, { error: 'Войдите через Discord' });
        if (!BOT_TOKEN) return send(res, 400, { error: 'Бот Discord не подключён.' });
        const last = syncAsked.get(me.id) || 0;
        if (Date.now() - last < 30e3) return send(res, 429, { error: 'Подождите полминуты перед следующим обновлением' });
        syncAsked.set(me.id, Date.now());
        try { await syncFromDiscord(me); scheduleSave(); broadcast('change'); broadcast('notify'); return send(res, 200, { ok: true }); }
        catch (e) { return send(res, 502, { error: 'Discord не ответил: ' + e.message }); }
      }
      if (p === '/api/admin/discord/roles' && req.method === 'GET') {
        if (!me || me.banned) return send(res, 401, { error: 'Войдите через Discord' });
        const chk = Core.handle(db, me, 'GET', '/admin/config');
        if (chk.status >= 400) return send(res, chk.status, chk.data);
        try {
          const roles = await botFetchGuildRoles();
          return send(res, 200, { ok: true, roles });
        } catch (e) {
          return send(res, 200, { ok: false, roles: [], error: e.message });
        }
      }
      if (p === '/api/admin/discord/sync' && req.method === 'POST') {
        if (!me || me.banned) return send(res, 401, { error: 'Войдите через Discord' });
        const chk = Core.handle(db, me, 'GET', '/admin/users');
        if (chk.status >= 400) return send(res, chk.status, chk.data);
        try {
          const stats = await syncAllDiscordRolesNow();
          if (stats.changed) { scheduleSave(); broadcast('change'); broadcast('notify'); }
          return send(res, 200, { ok: true, ...stats });
        } catch (e) {
          return send(res, 400, { error: e.message });
        }
      }
      const userSyncMatch = p.match(/^\/api\/admin\/users\/([\w-]+)\/sync-discord$/);
      if (userSyncMatch && req.method === 'POST') {
        if (!me || me.banned) return send(res, 401, { error: 'Войдите через Discord' });
        const chk = Core.handle(db, me, 'GET', '/admin/users');
        if (chk.status >= 400) return send(res, chk.status, chk.data);
        const target = db.users[userSyncMatch[1]];
        if (!target || target.system) return send(res, 404, { error: 'Участник не найден' });
        if (!BOT_TOKEN) return send(res, 400, { error: 'Бот Discord не подключён.' });
        if (!Object.keys(getDiscordRoleMap()).length) return send(res, 400, { error: 'Сначала привяжите хотя бы одну роль Discord в разделе «Настройки → Роли»' });
        try {
          const changed = await syncFromDiscord(target);
          if (changed) { scheduleSave(); broadcast('change'); broadcast('notify'); }
          return send(res, 200, { ok: true, changed });
        } catch (e) {
          return send(res, 502, { error: 'Discord не ответил: ' + e.message });
        }
      }

      /* ── тест вебхука наказаний ── */
      if (p === '/api/punishments/test-webhook' && req.method === 'POST') {
        if (!me || me.banned) return send(res, 401, { error: 'Войдите через Discord' });
        const chk = Core.handle(db, me, 'GET', '/punishments');
        if (chk.status >= 400) return send(res, chk.status, chk.data);
        if (!chk.data.canManage) return send(res, 403, { error: 'Только администрация может проверять вебхук' });
        if (!PUNISHMENTS_WEBHOOK_URL) return send(res, 400, { error: 'На сервере не задана переменная PUNISHMENTS_WEBHOOK_URL' });
        const wh = await sendPunishmentWebhook({
          id: 'TEST',
          robloxNick: me.username || 'Test_Player',
          type: 'warn',
          reason: 'Проверка связи форума с Discord',
          durationMin: 0,
          issuedBy: me.displayName || me.username || 'Админ',
          source: 'forum',
          ticketId: ''
        }, 'issued');
        if (!wh || !wh.ok) return send(res, 502, { error: (wh && wh.reason) || 'Discord не принял вебхук' });
        return send(res, 200, { ok: true });
      }

      if (p === '/api/me/warning/ack' && req.method === 'POST') {
        if (!me) return send(res, 401, { error: 'Требуется авторизация' });
        if (me.activeWarning) {
          me.activeWarning = null;
          scheduleSave();
        }
        return send(res, 200, { ok: true });
      }

      /* ── основная бизнес-логика (валидация внутри Core.handle) ── */
      const topicModMatch = p.match(/^\/api\/forum\/topics\/([\w-]+)$/);
      const topicBefore = (topicModMatch && (req.method === 'PATCH' || req.method === 'DELETE'))
        ? (() => {
            const t = (db.topics || []).find(x => x.id === topicModMatch[1]);
            if (!t) return null;
            const s = (db.sections || []).find(x => x.id === t.sectionId);
            return { id: t.id, title: t.title, authorId: t.authorId, locked: !!t.locked, pinned: !!t.pinned, sectionTitle: s ? s.title : '—' };
          })()
        : null;
      const r = Core.handle(db, me, req.method, p.slice(4) + u.search, body);
      if (req.method === 'GET' && p === '/api/meta' && r.status === 200) r.data.upload = UPLOAD;
      if (req.method === 'GET' && p === '/api/admin/config' && r.status === 200) r.data.discordRoleMap = getDiscordRoleMap();
      if (req.method === 'POST' && p === '/api/admin/roles' && r.status === 200 && body && body.discordRoleId !== undefined) {
        const forumRoleId = r.data && r.data.id;
        if (forumRoleId) {
          db.discordRoleMap = db.discordRoleMap || {};
          for (const [dId, fId] of Object.entries(DISCORD_ROLE_MAP)) {
            if (fId === forumRoleId && dId !== String(body.discordRoleId || '').trim()) {
              db.discordRoleMap[dId] = '';
            }
          }
          r.data.discordRoleMap = getDiscordRoleMap();
        }
        if (BOT_TOKEN && Object.keys(getDiscordRoleMap()).length) {
          syncAllDiscordRolesNow().then(st => { if (st && st.changed) { scheduleSave(); broadcast('change'); broadcast('notify'); } }).catch(() => {});
        }
      }
      if (req.method !== 'GET' || p.includes('/topics/')) scheduleSave();
      if (req.method === 'POST' && r.status < 400 && r.data && r.data.userId && Array.isArray(r.data.previousRoleIds) && (p === '/api/admin/users' || /^\/api\/admin\/users\/[\w-]+\/roles?$/.test(p))) {
        const prevRolesCopy = r.data.previousRoleIds.slice();
        try {
          r.data.discordSync = await pushForumRolesToDiscord(r.data.userId, r.data.previousRoleIds, r.data.roleIds);
          scheduleSave();
        } catch (e) {
          r.data.discordSync = { ok: false, reason: e.message };
        }
        if (prevRolesCopy.slice().sort().join(',') !== (r.data.roleIds || []).slice().sort().join(',')) {
          const targetUser = db.users[r.data.userId];
          const roleName = id => { const found = (db.roles || []).find(x => x.id === id); return found ? found.name : id; };
          sendDiscordSpamLog({
            channelId: DISCORD_MOD_LOG_CHANNEL_ID,
            title: '🪪 Изменены роли на форуме',
            description: `Модератор **${me ? (me.displayName || me.username || me.id) : 'Система'}** обновил роли участника **${targetUser ? (targetUser.displayName || targetUser.username || targetUser.id) : r.data.userId}** (<@${r.data.userId}>).`,
            color: 0x58a6ff,
            fields: [
              { name: 'Было', value: prevRolesCopy.map(roleName).join(', ') || '—', inline: true },
              { name: 'Стало', value: (r.data.roleIds || []).map(roleName).join(', ') || '—', inline: true }
            ]
          }).catch(() => {});
        }
        delete r.data.previousRoleIds;
      }
      if (req.method === 'POST' && r.status < 400 && p === '/api/admin/ny2027') {
        broadcast('ny2027');
      }
      if (req.method === 'POST' && r.status < 400 && r.data && r.data.punishment && (p === '/api/punishments' || p.endsWith('/revoke'))) {
        const wh = await sendPunishmentWebhook(r.data.punishment, p.endsWith('/revoke') ? 'revoked' : 'issued');
        r.data.webhookSent = !!(wh && wh.ok);
        if (wh && !wh.ok) r.data.webhookError = wh.reason || '';
      }
      if (r.status < 400 && r.data && r.data.mentionDispatch) {
        const md = r.data.mentionDispatch;
        delete r.data.mentionDispatch;
        const mRes = await sendMentionDiscord(md);
        if (r.data.mentionInfo) r.data.mentionInfo.discordSent = !!(mRes && mRes.ok);
      }
      if (r.data && r.data.spamAutoBan) {
        const sb = r.data.spamAutoBan;
        delete r.data.spamAutoBan;
        scheduleSave();
        broadcast('change');
        sendDiscordSpamLog({
          channelId: DISCORD_SPAM_LOG_CHANNEL_ID,
          title: '🚨 Автоблокировка на 24 часа за спам темами',
          description: `Игрок **${sb.name}** (<@${sb.userId}>) заблокирован системой антиспама на 1 день.`,
          color: 0xf85149,
          fields: [
            { name: 'Игрок', value: `${sb.name}${sb.username ? ` (@${sb.username})` : ''}`, inline: true },
            { name: 'Discord ID', value: sb.userId, inline: true },
            { name: 'Раздел', value: sb.sectionTitle || '—', inline: true },
            { name: 'Попыток / тем за 5 мин', value: `${sb.attemptsIn5m || 0} / ${sb.createdIn5m || 0}`, inline: true },
            { name: 'Разбан', value: `<t:${Math.floor((sb.bannedUntil || Date.now() + 86400000) / 1000)}:F>`, inline: true }
          ],
          components: [{
            type: 1,
            components: [
              { type: 2, style: 3, label: 'Разбанить', custom_id: `fbot:unban:${sb.userId}` },
              { type: 2, style: 4, label: 'Удалить все темы', custom_id: `fbot:cleartopics:${sb.userId}` }
            ]
          }]
        }).catch(() => {});
      }
      if (req.method === 'POST' && r.status < 400 && /^\/api\/admin\/users\/[\w-]+\/ban$/.test(p)) {
        const d = r.data || {};
        const isBan = !!d.banned;
        sendDiscordSpamLog({
          channelId: DISCORD_SPAM_LOG_CHANNEL_ID,
          title: isBan ? '🔒 Блокировка участника на форуме' : '🔓 Разблокировка участника на форуме',
          description: `Модератор **${me ? (me.displayName || me.username || me.id) : 'Система'}** ${isBan ? 'заблокировал' : 'разблокировал'} **${d.targetName || d.targetId}** (<@${d.targetId || ''}>).`,
          color: isBan ? 0xf85149 : 0x3fb950,
          fields: isBan ? [
            { name: 'Срок', value: d.bannedUntil ? `До <t:${Math.floor(d.bannedUntil / 1000)}:F>` : 'Бессрочно', inline: true },
            { name: 'Причина', value: d.banReason || '—', inline: true }
          ] : [],
          components: d.targetId ? [{
            type: 1,
            components: [
              isBan
                ? { type: 2, style: 3, label: 'Разбанить', custom_id: `fbot:unban:${d.targetId}` }
                : { type: 2, style: 4, label: 'Бан 24ч', custom_id: `fbot:ban24:${d.targetId}` }
            ]
          }] : []
        }).catch(() => {});
      }
      if (req.method === 'POST' && r.status < 400 && /^\/api\/admin\/users\/[\w-]+\/delete-topics$/.test(p)) {
        const d = r.data || {};
        sendDiscordSpamLog({
          channelId: DISCORD_MOD_LOG_CHANNEL_ID,
          title: '🗑 Массовое удаление тем игрока',
          description: `Модератор **${me ? (me.displayName || me.username || me.id) : 'Система'}** удалил все темы игрока **${d.targetName || d.targetId}**.`,
          color: 0xd29922,
          fields: [
            { name: 'Нарушитель', value: `${d.targetName || '—'} (<@${d.targetId || ''}>)`, inline: true },
            { name: 'Удалено тем', value: String(d.deletedTopics || 0), inline: true },
            { name: 'Удалено сообщений', value: String(d.deletedPosts || 0), inline: true }
          ]
        }).catch(() => {});
      }
      if (req.method === 'POST' && r.status < 400 && /^\/api\/admin\/users\/[\w-]+\/delete-all$/.test(p)) {
        const d = r.data || {};
        sendDiscordSpamLog({
          channelId: DISCORD_MOD_LOG_CHANNEL_ID,
          title: '🧹 Полная очистка материалов игрока',
          description: `Модератор **${me ? (me.displayName || me.username || me.id) : 'Система'}** удалил всё от игрока **${d.targetName || d.targetId}**.`,
          color: 0xf85149,
          fields: [
            { name: 'Игрок', value: `${d.targetName || '—'} (<@${d.targetId || ''}>)`, inline: true },
            { name: 'Темы / Посты', value: `${d.deletedTopics || 0} / ${d.deletedPosts || 0}`, inline: true },
            { name: 'Тикеты / Медиа / Радио', value: `${d.deletedTickets || 0} / ${d.deletedMedia || 0} / ${(d.deletedRadioRequests || 0) + (d.deletedRadioGreetings || 0) + (d.deletedRadioReports || 0)}`, inline: true }
          ]
        }).catch(() => {});
      }
      if (topicBefore && r.status < 400) {
        if (req.method === 'DELETE') {
          sendDiscordSpamLog({
            channelId: DISCORD_MOD_LOG_CHANNEL_ID,
            title: '🗑 Удалена тема на форуме',
            description: `Модератор **${me ? (me.displayName || me.username || me.id) : 'Система'}** удалил тему **«${topicBefore.title}»**.`,
            color: 0xf85149,
            fields: [
              { name: 'Раздел', value: topicBefore.sectionTitle, inline: true },
              { name: 'Автор темы', value: `<@${topicBefore.authorId}>`, inline: true }
            ]
          }).catch(() => {});
        } else if (req.method === 'PATCH') {
          const tNow = (db.topics || []).find(x => x.id === topicBefore.id);
          if (tNow) {
            const changes = [];
            if (!!tNow.locked !== topicBefore.locked) changes.push(tNow.locked ? '🔒 Тема закрыта' : '🔓 Тема открыта');
            if (!!tNow.pinned !== topicBefore.pinned) changes.push(tNow.pinned ? '📌 Тема закреплена' : '📍 Тема откреплена');
            if (changes.length) {
              sendDiscordSpamLog({
                channelId: DISCORD_MOD_LOG_CHANNEL_ID,
                title: changes.join(' · '),
                description: `Модератор **${me ? (me.displayName || me.username || me.id) : 'Система'}** изменил статус темы **«${tNow.title}»**.`,
                color: 0x58a6ff,
                url: `${BASE_URL}/#/topic/${tNow.id}`,
                fields: [{ name: 'Раздел', value: topicBefore.sectionTitle, inline: true }]
              }).catch(() => {});
            }
          }
        }
      }
      if (req.method === 'POST' && p === '/api/forum/topics' && r.status < 400 && r.data && r.data.id) {
        const createdTopic = (db.topics || []).find(x => x.id === r.data.id);
        const createdSec = createdTopic && (db.sections || []).find(x => x.id === createdTopic.sectionId);
        const isAppeal = createdSec && (createdSec.private || ['rep', 'repadm', 'appeal', 'apps', 'leader-recruitment'].includes(createdSec.id));
        if (createdTopic && isAppeal) {
          const firstPost = (db.posts || []).find(x => x.topicId === createdTopic.id);
          const snippet = firstPost ? String(firstPost.content || '').slice(0, 500) : '';
          sendDiscordSpamLog({
            channelId: DISCORD_APPEALS_CHANNEL_ID,
            title: `📩 Новое обращение: ${createdTopic.title}`,
            url: `${BASE_URL}/#/topic/${createdTopic.id}`,
            description: snippet || 'Без текста',
            color: 0x58a6ff,
            fields: [
              { name: 'Раздел', value: `${createdSec.icon ? createdSec.icon + ' ' : ''}${createdSec.title}`, inline: true },
              { name: 'Автор', value: `${me ? (me.displayName || me.username || me.id) : '—'} (<@${createdTopic.authorId}>)`, inline: true },
              { name: 'ID темы', value: `\`${createdTopic.id}\``, inline: true }
            ],
            components: [{
              type: 1,
              components: [
                { type: 2, style: 2, label: 'Закрыть тему', custom_id: `fbot:topic_lock:${createdTopic.id}` },
                { type: 2, style: 3, label: 'Открыть тему', custom_id: `fbot:topic_open:${createdTopic.id}` },
                { type: 2, style: 4, label: 'Удалить', custom_id: `fbot:topic_del:${createdTopic.id}` }
              ]
            }]
          }).catch(() => {});
        }
      }
      if (req.method === 'GET' && p === '/api/me' && r.status === 200) {
        if (r.data && r.data.user && me) r.data.user.activeWarning = me.activeWarning || null;
        const visitKey = (me && me.id) ? `u:${me.id}` : `ip:${ip}`;
        if (shouldLogForumVisit(visitKey)) {
          sendDiscordActivityLog({
            title: '🌐 Зашёл на форум',
            description: `${formatActorLabel(me, ip)} открыл форум.`,
            color: 0x58a6ff,
            actor: me,
            ip
          });
        }
      }
      if (req.method !== 'GET' && r.status < 400) {
        const info = describeCoreApiActivity(req.method, p, body, r.data, me);
        if (info) sendDiscordActivityLog({ ...info, actor: me, ip });
        collectFiles();
        if (p.startsWith('/api/admin/notifications')) broadcast('notify');
        else if (p.startsWith('/api/radio/requests') || p.startsWith('/api/radio/reports') || p.startsWith('/api/radio/greetings')) broadcast('radio');
        else if (/^\/api\/admin\/users\/[\w-]+\/delete-all$/.test(p)) { broadcast('change'); broadcast('notify'); broadcast('radio'); broadcast('support'); }
        else if (p !== '/api/notifications/read') { broadcast('change'); broadcast('notify'); }
      }
      return send(res, r.status, r.data);
    }

    /* ── файлы ── */
    const fm = p.match(/^\/files\/([a-f0-9]{24})$/);
    if (fm && (req.method === 'GET' || req.method === 'HEAD')) return serveFile(req, res, ip, fm[1]);
    const rfm = p.match(/^\/radio-files\/([a-f0-9]{24})$/);
    if (rfm && (req.method === 'GET' || req.method === 'HEAD')) return serveRadioFile(req, res, rfm[1]);
    const rcm = p.match(/^\/radio-covers\/([a-f0-9]{24})$/);
    if (rcm && (req.method === 'GET' || req.method === 'HEAD')) return serveRadioCover(req, res, rcm[1]);

    /* ── статика ── */
    if (req.method === 'GET' || req.method === 'HEAD') {
      if (rateLimit(ip, 'static', 240)) return send(res, 429, 'Слишком много запросов');
      return serveStatic(req, res, p);
    }
    send(res, 405, 'Method not allowed');
  } catch (e) {
    console.error(e);
    try { send(res, 500, { error: 'Внутренняя ошибка сервера' }); } catch {}
  }
});

(async () => {
  try {
    await initDatabase();
    Core.migrate(db);
    let interruptedMediaSends = false;
    for (const submission of db.mediaSubmissions || []) {
      if (submission.deliveryStatus === 'sending') { submission.deliveryStatus = 'failed'; interruptedMediaSends = true; }
    }
    if (interruptedMediaSends) console.warn('Некоторые медиа-файлы не подтвердили отправку в Discord; их можно повторить.');
    if (env.TELEGRAM_URL && !db.site.telegramUrl) db.site.telegramUrl = env.TELEGRAM_URL;
    if (db.site.maintenance) console.log('⚙ Включён режим технических работ');
    collectFiles();
    await saveNow();
    setTimeout(sweepBlobs, 30e3).unref();
    server.listen(PORT, '0.0.0.0', async () => {
      console.log(`Форум Podolsk RP: ${BASE_URL}  (порт ${PORT})`);
      scheduleNextRadioAdvertisement();
      scheduleWinterVibeTimer();
      console.log('Рекламная пауза радио запланирована на начало каждого часа.');
      if (pgPool) console.log('Хранилище: Railway PostgreSQL');
      if (!CLIENT_ID || !CLIENT_SECRET) console.warn('⚠ DISCORD_CLIENT_ID / DISCORD_CLIENT_SECRET не заданы — вход через Discord не заработает.');
      if (!OWNER_ID) console.warn('⚠ OWNER_DISCORD_ID не задан — никто не станет владельцем при первом входе.');
      if (REQUIRE_GUILD || BOT_TOKEN || Object.keys(getDiscordRoleMap()).length) await resolveGuild();
      if (BOT_TOKEN) {
        if (GUILD_ID) startDiscordRoleGateway();
        else console.error('Discord role sync: задайте GUILD_ID.');
        console.log(`Discord-бот: синхронизация профилей каждые ${SYNC_MINUTES} мин`);
        setTimeout(() => botSyncRound().catch(e => console.error('Discord-бот:', e.message)), 15e3);
        setInterval(() => botSyncRound().catch(e => console.error('Discord-бот:', e.message)), SYNC_MINUTES * 60e3).unref();
      } else {
        console.log('Discord-бот не подключён (DISCORD_BOT_TOKEN)');
      }
      startForumAdminBot();
    });
  } catch (err) {
    console.error('Не удалось инициализировать базу данных:', err.message);
    process.exit(1);
  }
})();