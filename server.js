'use strict';
/* ============================================================
   PODOLSK RP · СЕРВЕР ФОРУМА
   Без зависимостей: нужен только Node.js 18+.   Запуск: node server.js
============================================================ */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Core = require('./public/core.js');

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
const BASE_URL = (env.BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
const SECURE = BASE_URL.startsWith('https://');
const CLIENT_ID = env.DISCORD_CLIENT_ID || '';
const CLIENT_SECRET = env.DISCORD_CLIENT_SECRET || '';
const OWNER_ID = env.OWNER_DISCORD_ID || '';
const INVITE = env.DISCORD_INVITE || 'https://discord.gg/ZqnjHgFE4A';
const INVITE_CODE = INVITE.split('/').pop().split('?')[0];
const REQUIRE_GUILD = env.REQUIRE_GUILD !== 'false';
const DISCORD_API = (env.DISCORD_API || 'https://discord.com/api/v10').replace(/\/$/, '');
const DISCORD_AUTH_URL = env.DISCORD_AUTH_URL || 'https://discord.com/oauth2/authorize';
const DATA_FILE = path.resolve(__dirname, env.DATA_FILE || 'data/forum.json');
const DATABASE_URL = env.DATABASE_URL || env.POSTGRES_URL || '';
const PUBLIC_DIR = path.join(__dirname, 'public');
const SESSION_DAYS = 30;
/** Уникальный ID запуска — клиент по нему понимает, что сервер перезапустили. */
const BOOT_ID = crypto.randomBytes(8).toString('hex');
let GUILD_ID = env.GUILD_ID || '';

/* ---------- база ---------- */
let db;
let pgPool = null;
try { db = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); console.log('Локальная копия базы загружена:', DATA_FILE); }
catch { db = Core.seed(); console.log('Локальная база не найдена; подготовлены начальные данные'); }
db.sessions = db.sessions || {};
// Небольшая миграция текстов стандартных разделов для уже существующих баз.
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


/* ---------- сохранение ----------
   Раньше: saveChain = saveChain.then(query). Если хоть один запрос к PostgreSQL падал
   (обрыв соединения, символ \u0000 в тексте), цепочка оставалась «отклонённой» навсегда —
   все следующие сохранения молча пропускались до перезапуска, а после перезапуска
   загружалось старое состояние. Отсюда «слетающие» роли и правки.
   Теперь: каждое сохранение изолировано, при ошибке — повтор через 5 секунд,
   а версия строки (rev) не даёт устаревшему экземпляру сервера затереть новые данные. */
const ON_RAILWAY = !!(env.RAILWAY_ENVIRONMENT || env.RAILWAY_ENVIRONMENT_NAME || env.RAILWAY_PROJECT_ID);
const storage = { kind: 'file', rev: 0, dirty: false, saving: false, lastSaveAt: null, lastError: '', lastErrorAt: null, failures: 0, conflicts: 0, startedAt: Date.now() };
let saveTimer = null, retryTimer = null, savePromise = null;

/** PostgreSQL JSONB не принимает символ \u0000 — вырезаем его из всех строк при сериализации. */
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
  // Строку уже изменил другой экземпляр сервера (например, во время деплоя Railway).
  // Не затираем чужие свежие данные: перечитываем актуальное состояние из базы.
  storage.conflicts++;
  const cur = await pgPool.query('SELECT data, rev FROM podolsk_forum_state WHERE id = 1');
  if (!cur.rowCount) {   // строки нет — создаём заново
    await pgPool.query('INSERT INTO podolsk_forum_state (id, data, rev, updated_at) VALUES (1, $1::jsonb, 1, NOW())', [snapshot]);
    storage.rev = 1; return;
  }
  db = Core.migrate(cur.rows[0].data); db.sessions = db.sessions || {};
  storage.rev = Number(cur.rows[0].rev);
  console.error(`⚠ PostgreSQL: данные изменил другой экземпляр сервера (rev ${storage.rev}). Загружено актуальное состояние. Убедитесь, что в Railway запущена только 1 реплика.`);
}

/** Сохраняет текущее состояние. Никогда не «застревает»: ошибка одной записи не блокирует следующие. */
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
      console.error('Форум пишет данные в файл внутри контейнера. Railway удаляет его при каждом деплое и перезапуске —');
      console.error('роли, темы и правки будут пропадать. Добавьте в сервис форума переменную DATABASE_URL = ${{Postgres.DATABASE_URL}}.');
    } else console.warn('DATABASE_URL не задан — используется локальный JSON-файл.');
    await saveNow();
    return;
  }
  storage.kind = 'postgres';
  const { Pool } = require('pg');
  pgPool = new Pool({
    connectionString: DATABASE_URL,
    ssl: env.PGSSL === 'disable' ? false : { rejectUnauthorized: false },
    max: 5,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000
  });
  await pgPool.query(`
    CREATE TABLE IF NOT EXISTS podolsk_forum_state (
      id SMALLINT PRIMARY KEY CHECK (id = 1),
      data JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  // Номер версии строки — защита от перезаписи данных устаревшим экземпляром сервера.
  await pgPool.query('ALTER TABLE podolsk_forum_state ADD COLUMN IF NOT EXISTS rev BIGINT NOT NULL DEFAULT 0');
  pgPool.on('error', err => console.error('PostgreSQL: ошибка соединения в пуле:', err.message));
  const result = await pgPool.query('SELECT data, rev FROM podolsk_forum_state WHERE id = 1');
  if (result.rowCount) {
    db = result.rows[0].data;
    db.sessions = db.sessions || {};
    storage.rev = Number(result.rows[0].rev);
    console.log(`PostgreSQL: состояние форума загружено (rev ${storage.rev}, участников: ${Object.keys(db.users || {}).length})`);
  } else {
    await pgPool.query(
      'INSERT INTO podolsk_forum_state (id, data, rev, updated_at) VALUES (1, $1::jsonb, 0, NOW())',
      [serialize(db)]
    );
    console.log('PostgreSQL: создана таблица состояния; начальные данные импортированы');
  }
  // После переключения на PostgreSQL локальный файл больше не является источником истины.
}
async function shutdown(signal) {
  console.log(`Получен ${signal}, сохраняю данные…`);
  clearTimeout(retryTimer);
  // Перед выходом пытаемся сохраниться до 3 раз — ошибка не должна стоить последних изменений.
  for (let i = 0; i < 3; i++) {
    try { await saveNow(); break; }
    catch (e) { console.error('Не удалось сохранить базу:', e.message); await new Promise(r => setTimeout(r, 1000)); }
  }
  try { if (pgPool) await pgPool.end(); } catch {}
  process.exit(0);
}
['SIGINT', 'SIGTERM'].forEach(sig => process.on(sig, () => { shutdown(sig); }));

/* ---------- сессии ---------- */
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
function cookies(req) {
  const out = {};
  String(req.headers.cookie || '').split(';').forEach(p => { const i = p.indexOf('='); if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); });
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

/* ---------- ограничение частоты ---------- */
const hits = new Map();
function limited(ip, key, max) {
  const k = key + ip, n = Date.now(), a = (hits.get(k) || []).filter(t => n - t < 60e3);
  a.push(n); hits.set(k, a);
  return a.length > max;
}
setInterval(() => hits.clear(), 600e3).unref();

/* ---------- ответы ---------- */
function send(res, status, data, headers) {
  const body = typeof data === 'string' ? data : JSON.stringify(data);
  res.writeHead(status, Object.assign({ 'Content-Type': typeof data === 'string' ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, headers));
  res.end(body);
}
const redirect = (res, to) => { res.writeHead(302, { Location: to, 'Cache-Control': 'no-store' }); res.end(); };
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > 100e3) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(new Error('bad json')); } });
    req.on('error', reject);
  });
}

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
    if (GUILD_ID) console.log(`Discord-сервер найден по приглашению: ${(inv.guild && inv.guild.name) || ''} (${GUILD_ID})`);
  } catch (e) { console.error('Не удалось определить Discord-сервер по приглашению. Укажите GUILD_ID в .env.', e.message); }
  return GUILD_ID;
}
function avatarUrl(u) {
  if (u.avatar) return `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.${u.avatar.startsWith('a_') ? 'gif' : 'png'}?size=128`;
  try { return `https://cdn.discordapp.com/embed/avatars/${Number((BigInt(u.id) >> 22n) % 6n)}.png`; } catch { return null; }
}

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
    const user = Core.upsertDiscordUser(db, { id: me.id, username: me.username, displayName: me.global_name || me.username, avatar: avatarUrl(me) }, OWNER_ID);
    if (user.banned) return fail('banned');
    createSession(res, user.id);
    scheduleSave();
    redirect(res, '/#/');
  } catch (e) { console.error('Ошибка входа через Discord:', e.message, e.data || ''); fail('failed'); }
}

/* ---------- статика ---------- */
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname); if (rel === '/') rel = '/index.html';
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep) || path.basename(file).startsWith('.')) return send(res, 404, 'Not found');
  fs.readFile(file, (err, buf) => {
    if (err) return send(res, 404, 'Not found');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin' });
    res.end(buf);
  });
}

/* ---------- сервер ---------- */
const server = http.createServer(async (req, res) => {
  try {
    const ip = req.socket.remoteAddress || '';
    const u = new URL(req.url, BASE_URL);
    const p = u.pathname;

    if (p === '/auth/discord' && req.method === 'GET') { if (limited(ip, 'a', 20)) return send(res, 429, 'Слишком много попыток'); return authStart(req, res); }
    if (p === '/auth/discord/callback' && req.method === 'GET') { if (limited(ip, 'a', 20)) return send(res, 429, 'Слишком много попыток'); return authCallback(req, res, u); }
    if (p === '/auth/logout' && req.method === 'POST') {
      const sid = cookies(req).sid; const u0 = sessionUser(req); if (u0) u0.lastSeenAt = 0;
      if (sid) { delete db.sessions[sha(sid)]; scheduleSave(); }
      setCookie(res, 'sid', '', 0); return send(res, 200, { ok: true });
    }

    if (p.startsWith('/api/')) {
      /* ── health: сообщает клиенту уникальный ID запуска ── */
      if (p === '/api/health') return send(res, 200, { bootId: BOOT_ID, time: Date.now(), maintenance: !!(db.site && db.site.maintenance) });

      if (limited(ip, 'r', 240)) return send(res, 429, { error: 'Слишком много запросов' });
      if (req.method !== 'GET') {
        const origin = req.headers.origin;
        if (origin && new URL(origin).host !== req.headers.host) return send(res, 403, { error: 'Запрещено' });
      }
      let body = {};
      if (req.method !== 'GET' && req.method !== 'DELETE') { try { body = await readBody(req); } catch { return send(res, 400, { error: 'Неверный запрос' }); } }
      const me = sessionUser(req);
      /* ── состояние хранилища (только Владелец и Web Developer) ── */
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
      const r = Core.handle(db, me, req.method, p.slice(4) + u.search, body);
      if (req.method !== 'GET' || p.includes('/topics/')) scheduleSave();
      return send(res, r.status, r.data);
    }

    if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res, p);
    send(res, 405, 'Method not allowed');
  } catch (e) { console.error(e); try { send(res, 500, { error: 'Внутренняя ошибка сервера' }); } catch {} }
});

(async () => {
  try {
    await initDatabase();
    // Новые поля (режим техработ, ссылки сообщества, роль Web Developer) для уже существующих баз.
    Core.migrate(db);
    if (env.TELEGRAM_URL && !db.site.telegramUrl) db.site.telegramUrl = env.TELEGRAM_URL;
    if (db.site.maintenance) console.log('⚙ Включён режим технических работ — посетители видят страницу ожидания');
    await saveNow();
    server.listen(PORT, async () => {
      console.log(`Форум Podolsk RP: ${BASE_URL}  (порт ${PORT})`);
      if (pgPool) console.log('Хранилище: Railway PostgreSQL');
      if (!CLIENT_ID || !CLIENT_SECRET) console.warn('⚠ DISCORD_CLIENT_ID / DISCORD_CLIENT_SECRET не заданы — вход через Discord не заработает (см. README).');
      if (!OWNER_ID) console.warn('⚠ OWNER_DISCORD_ID не задан — никто не станет владельцем при первом входе.');
      if (REQUIRE_GUILD) await resolveGuild();
    });
  } catch (err) {
    console.error('Не удалось инициализировать базу данных:', err.message);
    process.exit(1);
  }
})();