'use strict';
/* ============================================================
   PODOLSK RP · ИНТЕРФЕЙС ФОРУМА
   Работает с сервером (server.js). Без сервера — демо-режим:
   откройте index.html как файл или добавьте к адресу ?demo
============================================================ */
const DEMO = location.protocol === 'file:' || new URLSearchParams(location.search).has('demo');

/* ---------- утилиты ---------- */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
// Автоматически превращаем HTTP(S)-адреса в безопасные кликабельные ссылки.
function formatMessage(value) {
  const text = String(value ?? '');
  const urlPattern = /https?:\/\/[^\s<>"']+/gi;
  let html = '', last = 0, match;
  while ((match = urlPattern.exec(text))) {
    const raw = match[0];
    const trailing = raw.match(/[),.!?:;]+$/)?.[0] || '';
    const url = trailing ? raw.slice(0, -trailing.length) : raw;
    html += esc(text.slice(last, match.index));
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        html += `<a class="message-link" href="${esc(parsed.href)}" target="_blank" rel="noopener noreferrer nofollow">${esc(url)}</a>`;
      } else html += esc(url);
    } catch { html += esc(url); }
    html += esc(trailing);
    last = match.index + raw.length;
  }
  return html + esc(text.slice(last));
}
const enc = encodeURIComponent;
let me = null, meta = { roles: [], prefixes: [], perms: {} };
const can = p => !!me && !me.banned && me.perms.includes(p);

function ago(ts) {
  const d = (Date.now() - ts) / 1000;
  if (d < 60) return 'только что';
  if (d < 3600) return Math.floor(d / 60) + ' мин назад';
  if (d < 86400) return Math.floor(d / 3600) + ' ч назад';
  if (d < 86400 * 7) return Math.floor(d / 86400) + ' дн назад';
  return day(ts);
}
const day = ts => new Date(ts).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', year: 'numeric' });
const fullDate = ts => new Date(ts).toLocaleString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
function avatar(name, url, cls = '') {
  if (url) return `<img class="avatar ${cls}" src="${esc(url)}" alt="" loading="lazy" referrerpolicy="no-referrer">`;
  const hue = [...String(name)].reduce((a, c) => a + c.charCodeAt(0), 0) % 360;
  return `<span class="avatar ${cls}" style="background:hsl(${hue} 45% 38%)">${esc(String(name).trim().charAt(0).toUpperCase() || '?')}</span>`;
}
const ROLE_ICONS = { owner:'👑', admin:'🛡️', moderator:'⚔️', helper:'✨', leader:'🏅', media:'🎥', player:'🎮' };
const colorTag = x => x ? `<span class="tag ${x.emoji || ROLE_ICONS[x.id] ? 'role-tag' : ''}" style="color:${esc(x.color)};border-color:${esc(x.color)}66;background:${esc(x.color)}22">${esc(x.emoji || ROLE_ICONS[x.id] || '')}${(x.emoji || ROLE_ICONS[x.id]) ? ' ' : ''}${esc(x.name)}</span>` : '';
const flags = t => (t.pinned ? '<span class="tag pin">Закреплено</span>' : '') + (t.locked ? '<span class="tag lock">Закрыто</span>' : '') + colorTag(t.prefix);
const options = (list, selected) => list.map(([v, t]) => `<option value="${esc(v)}" ${v === selected ? 'selected' : ''}>${esc(t)}</option>`).join('');
let toastT;
function toast(msg, kind = '') {
  const t = $('#toast'); t.textContent = msg; t.className = 'show ' + kind;
  clearTimeout(toastT); toastT = setTimeout(() => t.className = '', 3200);
}

/* ---------- хранилище браузера (может быть недоступно) ---------- */
const session = {
  set(k, v) { try { sessionStorage.setItem(k, v); } catch {} },
  take(k) { try { const v = sessionStorage.getItem(k); sessionStorage.removeItem(k); return v; } catch { return null; } }
};
let lastPage = '#/';
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
  del(k) { try { localStorage.removeItem(k); } catch {} }
};

/* ---------- API: сервер или то же ядро прямо в браузере ---------- */
let demoDb = null;
if (DEMO) {
  try { demoDb = JSON.parse(store.get('prpDemoDb')); } catch {}
  if (!demoDb || demoDb.v !== 1) demoDb = ForumCore.seed({ demo: true });
}
async function api(method, path, body) {
  let status, data;
  if (DEMO) {
    const user = demoDb.users[store.get('prpDemoUser')] || null;
    const r = ForumCore.handle(demoDb, user, method, path, body);
    status = r.status; data = JSON.parse(JSON.stringify(r.data));
    store.set('prpDemoDb', JSON.stringify(demoDb));
  } else {
    const r = await fetch('/api' + path, {
      method, credentials: 'same-origin',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined
    });
    status = r.status; data = await r.json().catch(() => null);
    if (data === null) throw Object.assign(new Error('Сервер вернул непонятный ответ (' + status + ')'), { status: status === 200 ? 502 : status });
  }
  if (status >= 400) throw Object.assign(new Error(data.error || 'Ошибка ' + status), { status });
  return data;
}
/* действие по кнопке: запрос → сообщение → обновление страницы */
async function act(btn, fn, done) {
  if (btn) btn.disabled = true;
  try { await fn(); if (done) toast(done, 'ok'); return true; }
  catch (e) { toast(e.message, 'err'); return false; }
  finally { if (btn) btn.disabled = false; }
}

/* ---------- каркас и роутер ---------- */
const content = $('#content');
let nav = 0;
const STALE = Symbol('stale');
async function get(path) { const n = nav; const d = await api('GET', path); if (n !== nav) throw STALE; return d; }
function setTitle(t) {
  const title = $('#pageTitle');
  if (title) title.textContent = t;
  document.title = t + ' · Podolsk RP';
}
function setActive(key) {
  const top = key === 'rules' || key === 'members' ? key : 'home';
  $$('.mainnav a').forEach(a => a.classList.toggle('active', a.dataset.nav === top));
}
function render(html, keepScroll) {
  const y = window.scrollY;
  content.style.animation = 'none';
  if (!keepScroll) { void content.offsetWidth; content.style.animation = ''; }
  content.innerHTML = html;
  window.scrollTo(0, keepScroll ? y : 0);
}
const crumbs = list => `<nav class="crumbs">${list.map(c => c.href ? `<a href="${esc(c.href)}">${esc(c.t)}</a>` : `<span>${esc(c.t)}</span>`).join('<i>/</i>')}</nav>`;
const emptyBox = (title, text) => `<div class="empty"><b>${esc(title)}</b>${text}</div>`;

function drawShell() {
  const links = [me && ['my', 'Мои темы'], can('users') && ['admin/users', 'Участники'], can('settings') && ['admin/roles', 'Роли'],
    can('settings') && ['admin/prefixes', 'Префиксы'], can('settings') && ['admin/sections', 'Разделы']].filter(Boolean);
  $('#userbar').innerHTML = me
    ? `<details class="menu"><summary aria-label="Меню аккаунта">${avatar(me.name, me.avatar, 'sm')}<span>${esc(me.name)}</span></summary>
        <div class="menu-list"><div class="menu-head"><b>${esc(me.name)}</b>${colorTag(me.role)}</div>
        ${links.map(([k, t]) => `<a href="#/${k}">${t}</a>`).join('')}<button type="button" class="ghost" id="logoutBtn">Выход</button></div></details>`
    : `<a class="btn discord" href="#/login">${$('#discordIcon').innerHTML}<span>Войти</span></a>`;
  const out = $('#logoutBtn'); if (out) out.onclick = logout;
  $('#createBtn').onclick = () => {
    const [page, id] = location.hash.replace(/^#\/?/, '').split('/');
    if (!me) location.hash = '#/login';
    else location.hash = page === 'section' && id ? '#/new/' + id : '#/new';
  };
}
function showAuth(on) {
  document.body.classList.toggle('auth-mode', on);
  const auth = $('#auth');
  const app = $('#app');
  if (auth) auth.classList.toggle('hidden', !on);
  if (app) app.classList.toggle('hidden', on);
}

async function route(keepScroll) {
  keepScroll = keepScroll === true;
  const n = ++nav;
  const [page, id] = location.hash.replace(/^#\/?/, '').split('/');
  if (page !== 'login') lastPage = location.hash || '#/';
  try {
    const [m, u] = await Promise.all([api('GET', '/meta'), api('GET', '/me')]);
    if (n !== nav) return;
    meta = m; me = u.user; drawShell();
    if (page === 'login') {
      if (me) return location.replace('#/');
      setTitle('Вход'); return showAuth(true);
    }
    if (me && !DEMO) {   // после входа возвращаем туда, откуда нажали «Войти»
      const back = session.take('prpBack');
      if (back && back !== location.hash) return location.replace(back);
    }
    showAuth(false);
    if (page === 'section' && id) await viewSection(id);
    else if (page === 'topic' && id) await viewTopic(id, keepScroll);
    else if (page === 'new' && id) await viewNew(id);
    else if (page === 'new') await viewPick();
    else if (page === 'members') await viewMembers();
    else if (page === 'player' && id) await viewPlayer(id);
    else if (page === 'my') await viewMy();
    else if (page === 'rules') viewRules();
    else if (page === 'admin' && id === 'users') await viewUsers();
    else if (page === 'admin' && ['roles', 'prefixes', 'sections'].includes(id)) await viewConfig(id, keepScroll);
    else await viewHome();
  } catch (e) {
    if (e === STALE || n !== nav) return;
    showAuth(false); setTitle('Ошибка'); setActive('');
    render(`<div class="panel">${emptyBox(e.message || 'Сервер недоступен', e.status === 401 ? '<a href="#/login">Войти через Discord</a>' : 'Проверьте ссылку или вернитесь на <a href="#/">главную</a>.')}</div>`);
  }
}
const reload = () => route(true);

/* ---------- главная ---------- */
const when = ts => new Date(ts).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
async function viewHome() {
  const [{ categories }, o] = await Promise.all([get('/forum/categories'), get('/forum/overview')]);
  setTitle('Форум'); setActive('home');
  const stat = (n, label) => `<div><b>${n}</b><span>${label}</span></div>`;
  render(`
    <div class="hero">
      <h2>Добро пожаловать на форум Podolsk RP</h2>
      <p>Создайте персонажа, найдите работу, вступите в организацию и проживите свою историю в подмосковном городе.</p>
      <div class="hero-stats">${stat(o.stats.topics, 'тем')}${stat(o.stats.posts, 'сообщений')}${stat(o.stats.online, 'сейчас на форуме')}</div>
    </div>
    <div class="columns">
      <div>${categories.map(c => `
        <section class="board">
          <h2>${esc(c.title)}</h2>
          ${c.sections.map(s => `
            <a class="forum" href="#/section/${esc(s.id)}">
              <span class="ico" aria-hidden="true">${esc(s.icon)}</span>
              <div><h3>${esc(s.title)} ${s.private ? '<span class="tag lock">Приватный</span>' : ''}</h3><p>${esc(s.desc)}</p></div>
              <div class="count"><b>${s.topics}</b><span>тем</span></div>
            </a>`).join('')}
        </section>`).join('')}
      </div>
      <aside>
        <div class="panel">
          <h2>Сейчас на форуме</h2>
          ${o.online.length ? `<div class="chips">${o.online.map(u => `<a class="chip player-chip ${u.staff ? 'staff' : ''}" href="#/player/${esc(u.id)}" title="Открыть профиль · ${esc(u.role.name)}">${esc(u.name)}</a>`).join('')}</div>` : '<div class="muted small">Из участников сейчас никого нет.</div>'}
        </div>
        <div class="panel">
          <h2>Последние темы</h2>
          ${o.latest.length ? o.latest.map(t => `<div class="recent"><a href="#/topic/${esc(t.id)}"><b>${esc(t.title)}</b></a><span><a class="ulink" href="#/player/${esc(t.author.id)}">${esc(t.author.name)}</a> · ${when(t.createdAt)}</span></div>`).join('') : '<div class="muted small">Тем пока нет.</div>'}
        </div>
      </aside>
    </div>`);
}

/* ---------- игроки ---------- */
async function viewMembers() {
  const { members } = await get('/forum/members');
  setTitle('Игроки'); setActive('members');
  render(`<div class="panel"><h1>Игроки</h1><div class="muted small">Участники форума: ${members.length}</div>
    ${members.length ? `<div class="members">${members.map(u => `<a href="#/player/${esc(u.id)}" class="card user-row member-link">${avatar(u.name, u.avatar)}<div class="grow"><b>${esc(u.name)}</b> ${u.online ? '<i class="dot" title="На форуме"></i>' : ''}<div class="small muted">Сообщений: ${u.posts}${u.since ? ' · с ' + day(u.since) : ''}</div></div>${colorTag(u.role)}</a>`).join('')}</div>` : emptyBox('Пока никого', 'Участники появятся после первого входа.')}</div>`);
}

/* ---------- профиль игрока ---------- */
async function viewPlayer(id) {
  const { profile: u } = await get('/forum/members/' + enc(id));
  setTitle('Профиль · ' + u.name); setActive('members');
  const roleIcons = { owner: '👑', admin: '🛡️', moderator: '⚔️', helper: '✨', leader: '🏅', media: '🎥', player: '🎮' };
  const roleNames = { owner: 'Команда проекта', admin: 'Администрация', moderator: 'Модерация', helper: 'Поддержка', leader: 'Лидер организации', media: 'Медиа-команда', player: 'Игрок проекта' };
  render(`
    ${crumbs([{ t: 'Игроки', href: '#/members' }, { t: u.name }])}
    <section class="panel profile-head profile-hero">
      <div class="profile-avatar">${avatar(u.name, u.avatar, 'xl')}</div>
      <div class="profile-info">
        <div class="profile-kicker">ЛИЧНОЕ ДЕЛО ИГРОКА</div>
        <h1>${esc(u.name)} ${u.online ? '<i class="dot" title="Сейчас на форуме"></i>' : ''}</h1>
        <div class="profile-role" style="--role-color:${esc(u.role.color)}"><span>${esc(u.role.emoji || roleIcons[u.role.id] || '🎮')}</span><div><b>${esc(u.role.name)}</b><small>${roleNames[u.role.id] || 'Участник сообщества'}</small></div></div>
        <div class="profile-stats">
          <div><b>${u.posts}</b><span>сообщений</span></div>
          <div><b>${u.topics}</b><span>создано тем</span></div>
          <div><b>${u.since ? day(u.since) : '—'}</b><span>на форуме с</span></div>
          <div><b>${u.online ? 'В сети' : 'Не в сети'}</b><span>статус</span></div>
        </div>
      </div>
    </section>
    <section class="panel profile-activity"><div class="toolbar"><h2>Последние темы игрока</h2><span class="tag">${u.topics} всего</span></div>
      ${u.recentTopics.length ? u.recentTopics.map(t => `<a class="recent profile-topic" href="#/topic/${esc(t.id)}"><b>${esc(t.title)}</b><span>${esc(t.sectionTitle)} · ${ago(t.createdAt)} · ${t.replies} ответов</span></a>`).join('') : emptyBox('Пока без тем', 'Когда игрок создаст свою первую тему, она появится здесь.')}
    </section>`);
}

/* ---------- выбор раздела для новой темы ---------- */
async function viewPick() {
  const { categories } = await get('/forum/categories');
  setTitle('Новая тема'); setActive('home');
  const open = categories.map(c => ({ ...c, sections: c.sections.filter(s => s.canCreate) })).filter(c => c.sections.length);
  render(`${crumbs([{ t: 'Форум', href: '#/' }, { t: 'Новая тема' }])}
    <div class="panel"><h1>Где создать тему?</h1></div>
    ${open.length ? open.map(c => `<section class="board"><h2>${esc(c.title)}</h2>${c.sections.map(s => `<a class="forum" href="#/new/${esc(s.id)}"><span class="ico" aria-hidden="true">${esc(s.icon)}</span><div><h3>${esc(s.title)}</h3><p>${esc(s.desc)}</p></div></a>`).join('')}</section>`).join('')
      : `<div class="panel">${emptyBox('Нет доступных разделов', me ? 'Вы не можете создавать темы.' : '<a href="#/login">Войдите через Discord</a>.')}</div>`}`);
}

/* ---------- списки тем ---------- */
function topicRows(topics, showSection) {
  if (!topics.length) return emptyBox('Здесь пока нет тем', 'Новые темы появятся в этом списке.');
  return topics.map(t => `
    <a class="row topic ${t.pinned ? 'pinned' : ''}" href="#/topic/${esc(t.id)}">
      <div>
        <div class="title">${flags(t)}<h3 style="margin:0">${esc(t.title)}</h3></div>
        <p>${esc(t.author.name)} · ${ago(t.createdAt)}${showSection ? ' · ' + esc(t.sectionTitle) : ''}</p>
      </div>
      <div class="num"><b>${t.replies}</b><span>ответов</span></div>
      <div class="num views"><b>${t.views}</b><span>просмотров</span></div>
      <div class="last"><b>${esc(t.lastAuthor)}</b>${ago(t.lastAt)}</div>
    </a>`).join('');
}

async function viewSection(id) {
  const { section: s, topics } = await get('/forum/sections/' + enc(id));
  setTitle(s.title); setActive('section/' + id);
  const button = s.canCreate ? `<a href="#/new/${esc(s.id)}"><button type="button" class="primary">Создать тему</button></a>`
    : !me ? '<a href="#/login"><button type="button">Войти, чтобы писать</button></a>'
    : '<span class="tag lock">Создание тем недоступно</span>';
  render(`
    ${crumbs([{ t: 'Форум', href: '#/' }, { t: s.title }])}
    <div class="panel">
      <div class="toolbar"><div><h1>${esc(s.icon)} ${esc(s.title)}</h1><div class="muted small">${esc(s.desc)}</div></div>${button}</div>
      ${s.private ? '<div class="notice">Темы этого раздела видят только автор и команда проекта.</div>' : ''}
      ${topicRows(topics)}
    </div>`);
}

async function viewMy() {
  const { topics } = await get('/forum/my');
  setTitle('Мои темы'); setActive('my');
  render(`<div class="panel"><div class="toolbar"><h1>Мои темы</h1></div>${topicRows(topics, true)}</div>`);
}

/* ---------- новая тема ---------- */
async function viewNew(sectionId) {
  const { section: s } = await get('/forum/sections/' + enc(sectionId));
  setTitle('Новая тема'); setActive('section/' + sectionId);
  if (!s.canCreate) return render(`<div class="panel">${emptyBox('Нет доступа', me ? 'Вы не можете создавать темы в этом разделе.' : '<a href="#/login">Войдите через Discord</a>, чтобы создать тему.')}</div>`);
  const def = meta.prefixes.find(p => p.id === s.defaultPrefixId);
  const list = [['', def ? 'По умолчанию: ' + def.name : 'Без префикса'], ...meta.prefixes.filter(p => !p.staffOnly || can('prefix')).map(p => [p.id, p.name])];
  render(`
    ${crumbs([{ t: 'Форум', href: '#/' }, { t: s.title, href: '#/section/' + s.id }, { t: 'Новая тема' }])}
    <div class="panel">
      <h1>Новая тема</h1>
      <div class="muted small">Раздел: ${esc(s.title)}</div>
      <form id="newForm">
        <div class="field"><label for="np">Префикс</label><select id="np">${options(list, '')}</select></div>
        <div class="field"><label for="nt">Заголовок</label><input id="nt" minlength="3" maxlength="120" required placeholder="Коротко о сути темы"></div>
        <div class="field"><label for="nc">Сообщение</label><textarea id="nc" maxlength="8000" required placeholder="Опишите подробно" rows="${s.template ? 12 : 6}">${esc(s.template)}</textarea><div class="counter"><span id="ncc">${s.template.length}</span> / 8000</div></div>
        <div class="btnrow"><button type="submit" class="primary">Опубликовать тему</button><button type="button" class="ghost" id="cancel">Отмена</button></div>
      </form>
    </div>`);
  $('#cancel').onclick = () => { location.hash = '#/section/' + s.id; };
  $('#nc').oninput = e => $('#ncc').textContent = e.target.value.length;
  $('#newForm').onsubmit = e => {
    e.preventDefault();
    const text = $('#nc').value.trim();
    if (s.template && text === s.template.trim()) return toast('Заполните шаблон перед отправкой', 'err');
    act(e.submitter, async () => {
      const r = await api('POST', '/forum/topics', { sectionId: s.id, prefixId: $('#np').value, title: $('#nt').value, content: text });
      location.hash = '#/topic/' + r.id; toast('Тема опубликована', 'ok');
    });
  };
}

/* ---------- тема ---------- */
async function viewTopic(id, keepScroll) {
  const { topic: t, posts } = await get('/forum/topics/' + enc(id));
  setTitle(t.title); setActive('section/' + t.sectionId);
  const banned = !!me && me.banned, c = t.can, url = '/forum/topics/' + enc(id);
  const ownPrefix = c.prefixOwn && !(t.prefix && t.prefix.staffOnly);
  const showPrefix = !banned && (c.prefix || ownPrefix);
  const prefixList = [['', 'Без префикса'], ...meta.prefixes.filter(p => c.prefix || !p.staffOnly).map(p => [p.id, p.name])];
  const buttons = banned ? '' : [
    c.pin && `<button class="warning sm" data-act="pin">${t.pinned ? 'Открепить' : 'Закрепить'}</button>`,
    (c.close || c.closeOwn) && `<button class="warning sm" data-act="lock">${t.locked ? 'Открыть тему' : 'Закрыть тему'}</button>`,
    c.rename && '<button class="sm" data-act="rename">Переименовать</button>',
    c.delete && '<button class="danger sm" data-act="deltopic">Удалить тему</button>',
    showPrefix && `<select class="inline-select" id="tp" aria-label="Префикс темы">${options(prefixList, t.prefix ? t.prefix.id : '')}</select>`
  ].filter(Boolean).join('');
  render(`
    ${crumbs([{ t: 'Форум', href: '#/' }, { t: t.sectionTitle, href: '#/section/' + t.sectionId }, { t: t.title }])}
    <div class="panel">
      <div class="toolbar">
        <div><h1>${esc(t.title)}</h1><div class="tags">${flags(t)}</div></div>
        ${buttons ? `<div class="btnrow flush">${buttons}</div>` : ''}
      </div>
      ${posts.map((p, i) => `
        <article class="post ${i === 0 ? 'first' : ''}" data-id="${esc(p.id)}">
          <div class="author"><a class="profile-author" href="#/player/${esc(p.author.id)}">${avatar(p.author.name, p.author.avatar, 'lg')}<b>${esc(p.author.name)}</b></a>${colorTag(p.author.role)}<span class="small muted">Сообщений: ${p.authorPosts}${p.authorSince ? `<br>С нами с ${day(p.authorSince)}` : ''}</span></div>
          <div class="body">
            <div class="meta"><span>${i === 0 ? 'Автор темы' : 'Ответ #' + i}</span><span title="${esc(fullDate(p.createdAt))}">${ago(p.createdAt)}${p.editedAt ? ' · изменено ' + ago(p.editedAt) : ''}</span></div>
            <div class="text">${formatMessage(p.content)}</div>
            ${!banned && (p.canEdit || p.canDelete) ? `<div class="acts">${p.canEdit ? '<button class="ghost sm" data-act="edit">Изменить</button>' : ''}${p.canDelete ? '<button class="ghost sm danger" data-act="delpost">Удалить</button>' : ''}</div>` : ''}
          </div>
        </article>`).join('')}
    </div>
    <div class="panel composer">
      ${c.reply ? `
        <h2>Ваш ответ</h2>
        <form id="replyForm">
          <textarea id="rc" maxlength="8000" required placeholder="Напишите ответ…" aria-label="Ваш ответ"></textarea>
          <div class="counter"><span id="rcc">0</span> / 8000</div>
          <div class="btnrow"><button type="submit" class="primary">Ответить</button></div>
        </form>`
      : !me ? emptyBox('Хотите ответить?', '<a href="#/login">Войдите через Discord</a>.')
      : emptyBox(banned ? 'Доступ ограничен' : 'Тема закрыта', 'Новые ответы не принимаются.')}
    </div>`, keepScroll);

  const rf = $('#replyForm');
  if (rf) {
    $('#rc').oninput = e => $('#rcc').textContent = e.target.value.length;
    rf.onsubmit = async e => {
      e.preventDefault();
      if (await act(e.submitter, () => api('POST', url + '/posts', { content: $('#rc').value }), 'Ответ опубликован')) { await reload(); window.scrollTo(0, document.body.scrollHeight); }
    };
  }
  const patch = async (btn, body) => { await act(btn, () => api('PATCH', url, body), 'Сохранено'); reload(); };
  const tp = $('#tp'); if (tp) tp.onchange = () => patch(tp, { prefixId: tp.value });
  $$('button[data-act]', content).forEach(b => b.onclick = async () => {
    const a = b.dataset.act, post = b.closest('.post');
    if (a === 'pin') return patch(b, { pinned: !t.pinned });
    if (a === 'lock') {
      if (!t.locked && !c.close && !confirm('Закрыть тему? Открыть её сможет только команда проекта.')) return;
      return patch(b, { locked: !t.locked });
    }
    if (a === 'rename') { const v = prompt('Новый заголовок', t.title); if (v !== null) patch(b, { title: v }); return; }
    if (a === 'deltopic' && confirm('Удалить тему целиком вместе со всеми ответами?')) {
      if (await act(b, () => api('DELETE', url), 'Тема удалена')) location.hash = '#/section/' + t.sectionId;
    }
    if (a === 'delpost' && confirm('Удалить это сообщение?')) { if (await act(b, () => api('DELETE', '/forum/posts/' + enc(post.dataset.id)), 'Сообщение удалено')) reload(); }
    if (a === 'edit') {
      const p = posts.find(x => x.id === post.dataset.id), body = $('.body', post);
      $('.acts', body).remove();
      $('.text', body).outerHTML = `<form><textarea maxlength="8000" required aria-label="Текст сообщения">${esc(p.content)}</textarea><div class="btnrow"><button type="submit" class="primary sm">Сохранить</button><button type="button" class="ghost sm">Отмена</button></div></form>`;
      const f = $('form', body);
      $('button[type=button]', f).onclick = reload;
      f.onsubmit = async e => { e.preventDefault(); if (await act(e.submitter, () => api('PATCH', '/forum/posts/' + enc(p.id), { content: $('textarea', f).value }), 'Сообщение изменено')) reload(); };
    }
  });
}

/* ---------- управление: участники ---------- */
async function viewUsers(query = '') {
  const { users } = await get('/admin/users?q=' + enc(query));
  setTitle('Участники'); setActive('admin/users');
  const mine = me.role, isOwner = mine.id === 'owner';
  const grant = meta.roles.filter(r => isOwner || r.rank < mine.rank);
  const roleList = grant.map(r => [r.id, r.name]);
  const rankOf = id => (meta.roles.find(r => r.id === id) || { rank: 0 }).rank;
  render(`
    <div class="panel">
      <h1>Участники</h1>
      <form id="search" class="grid-form field"><div class="wide"><label for="uq">Поиск по имени или Discord ID (Enter)</label><input id="uq" type="search" value="${esc(query)}"></div></form>
      ${users.length ? users.map(u => {
        const editable = isOwner || rankOf(u.roleId) < mine.rank;
        return `<div class="card user-row" data-id="${esc(u.id)}">
          ${avatar(u.name, u.avatar)}
          <div class="grow"><b>${esc(u.name)}</b> ${u.banned ? '<span class="tag p-ban">Заблокирован</span>' : ''} ${u.pending ? '<span class="tag pin">Ждёт входа</span>' : ''}<div class="small muted">${esc(u.username)} · ${esc(u.id)}${u.lastLogin ? ' · вход ' + ago(u.lastLogin) : ''}</div></div>
          ${editable ? `<select aria-label="Роль">${options(roleList, u.roleId)}</select>` : colorTag(meta.roles.find(r => r.id === u.roleId))}
          ${editable && u.id !== me.id ? `<button class="sm ${u.banned ? '' : 'danger'}" data-ban="${u.banned ? '' : '1'}">${u.banned ? 'Разблокировать' : 'Заблокировать'}</button>` : ''}
        </div>`; }).join('') : emptyBox('Никого не нашлось', 'Измените запрос.')}
    </div>
    <div class="panel">
      <h2>Выдать роль по Discord ID</h2>
      <form id="addUser" class="grid-form">
        <div><label for="aid">Discord ID</label><input id="aid" required pattern="\\d{15,22}" inputmode="numeric" placeholder="Например, 123456789012345678"></div>
        <div><label for="arole">Роль</label><select id="arole">${options(roleList, 'player')}</select></div>
        <div class="wide"><button type="submit" class="primary">Назначить</button></div>
      </form>
    </div>`);
  const again = () => viewUsers(query).catch(() => {});
  $('#search').onsubmit = e => { e.preventDefault(); viewUsers($('#uq').value.trim()).catch(err => { if (err !== STALE) toast(err.message, 'err'); }); };
  $('#addUser').onsubmit = async e => { e.preventDefault(); if (await act(e.submitter, () => api('POST', '/admin/users', { discordId: $('#aid').value.trim(), roleId: $('#arole').value }), 'Роль назначена')) again(); };
  $$('.user-row', content).forEach(row => {
    const url = '/admin/users/' + enc(row.dataset.id);
    const sel = $('select', row), ban = $('[data-ban]', row);
    if (sel) sel.onchange = async () => { await act(sel, () => api('POST', url + '/role', { roleId: sel.value }), 'Роль изменена'); route(true); };
    if (ban) ban.onclick = async () => { if (await act(ban, () => api('POST', url + '/ban', { banned: !!ban.dataset.ban }), 'Сохранено')) again(); };
  });
}

/* ---------- управление: роли, префиксы, разделы ---------- */
const field = (label, name, value, attrs = '') => `<div><label>${label}<input name="${name}" value="${esc(value)}" ${attrs}></label></div>`;
const check = (name, label, on, value = '') => `<label><input type="checkbox" name="${name}" value="${esc(value)}" ${on ? 'checked' : ''}>${esc(label)}</label>`;

async function viewConfig(kind, keepScroll) {
  const cfg = await get('/admin/config');
  setActive('admin/' + kind);
  const prefixList = [['', 'Без префикса'], ...cfg.prefixes.map(p => [p.id, p.name])];
  const K = {
    roles: {
      title: 'Роли', add: 'Новая роль', list: cfg.roles.slice().sort((a, b) => b.rank - a.rank),
      blank: { name: '', emoji: '✨', color: '#8b98a8', rank: 15, perms: [] },
      head: r => `${colorTag(r)}<span class="small muted">ранг ${r.rank}</span>`,
      form: r => r.id === 'owner' ? field('Название', 'name', r.name, 'required minlength="2" maxlength="30"') + field('Эмодзи роли', 'emoji', r.emoji || ROLE_ICONS[r.id] || '', 'maxlength="8" placeholder="Например 👑"') + `<div class="wide emoji-picks"><span class="small muted">Быстрый выбор:</span> ${['👑','🛡️','⚔️','✨','🏅','🎥','🎮','💎','🔥','🚀','💠','⭐'].map(e => `<button type="button" class="emoji-pick" data-emoji="${e}" aria-label="Выбрать ${e}">${e}</button>`).join('')}</div>` + field('Цвет', 'color', r.color, 'type="color"') :
        field('Название', 'name', r.name, 'required minlength="2" maxlength="30"') + field('Эмодзи роли', 'emoji', r.emoji || ROLE_ICONS[r.id] || '', 'maxlength="8" placeholder="Например 👑"') + `<div class="wide emoji-picks"><span class="small muted">Быстрый выбор:</span> ${['👑','🛡️','⚔️','✨','🏅','🎥','🎮','💎','🔥','🚀','💠','⭐'].map(e => `<button type="button" class="emoji-pick" data-emoji="${e}" aria-label="Выбрать ${e}">${e}</button>`).join('')}</div>` + field('Цвет', 'color', r.color, 'type="color"') + field('Ранг (1–99)', 'rank', r.rank, 'type="number" min="1" max="99" required') +
        `<div class="wide checks">${Object.entries(cfg.perms).map(([k, v]) => check('perms', v, r.perms.includes(k), k)).join('')}</div>`,
      read: f => ({ name: f.get('name'), emoji: f.get('emoji'), color: f.get('color'), rank: f.get('rank'), perms: f.getAll('perms') }),
      canDelete: r => r.id !== 'owner' && r.id !== 'player', warn: 'Участники с этой ролью станут игроками.'
    },
    prefixes: {
      title: 'Префиксы', add: 'Новый префикс', list: cfg.prefixes,
      blank: { name: '', color: '#4a9eff', staffOnly: false },
      head: p => colorTag(p) + (p.staffOnly ? '<span class="small muted">только команда</span>' : ''),
      form: p => field('Название', 'name', p.name, 'required minlength="2" maxlength="24"') + field('Цвет', 'color', p.color, 'type="color"') + `<div class="wide checks">${check('staffOnly', 'Ставит только команда проекта', p.staffOnly)}</div>`,
      read: f => ({ name: f.get('name'), color: f.get('color'), staffOnly: f.has('staffOnly') }),
      canDelete: () => true, warn: 'Префикс будет снят со всех тем.'
    },
    sections: {
      title: 'Разделы', add: 'Новый раздел', list: cfg.sections,
      blank: { title: '', cat: '', desc: '', icon: '💬', order: 200, template: '', defaultPrefixId: '' },
      head: s => `<b>${esc(s.icon)} ${esc(s.title)}</b><span class="small muted">${esc(s.cat)} · порядок ${s.order}</span>`,
      form: s => field('Название', 'title', s.title, 'required minlength="2" maxlength="60"') + field('Категория', 'cat', s.cat, 'required minlength="2" maxlength="40"') + field('Значок', 'icon', s.icon, 'maxlength="4"') + field('Порядок', 'order', s.order, 'type="number" min="0" max="9999" required') +
        `<div class="wide"><label>Описание<input name="desc" maxlength="200" value="${esc(s.desc)}"></label></div>
         <div class="wide"><label>Префикс по умолчанию<select name="defaultPrefixId">${options(prefixList, s.defaultPrefixId || '')}</select></label></div>
         <div class="wide"><label>Шаблон сообщения<textarea name="template" maxlength="2000">${esc(s.template)}</textarea></label></div>
         <div class="wide checks">${check('staffOnly', 'Темы создаёт только команда', s.staffOnly)}${check('private', 'Приватный: видят автор и команда', s.private)}</div>`,
      read: f => ({ ...Object.fromEntries(['title', 'cat', 'icon', 'order', 'desc', 'defaultPrefixId', 'template'].map(k => [k, f.get(k)])), staffOnly: f.has('staffOnly'), private: f.has('private') }),
      canDelete: () => true, warn: 'ВСЕ темы и сообщения этого раздела будут удалены без возможности восстановления.'
    }
  }[kind];
  setTitle(K.title);
  const card = x => `<details class="card" data-id="${esc(x.id || '')}"><summary>${x.id ? K.head(x) : `<b>＋ ${K.add}</b>`}</summary>
    <form class="grid-form">${K.form(x)}<div class="wide btnrow flush"><button type="submit" class="primary sm">Сохранить</button>${x.id && K.canDelete(x) ? '<button type="button" class="danger sm" data-del>Удалить</button>' : ''}</div></form></details>`;
  render(`<div class="panel"><h1>${K.title}</h1>${card(K.blank)}${K.list.map(card).join('')}</div>`, keepScroll);
  $$('details', content).forEach(d => {
    const id = d.dataset.id;
    $$('.emoji-pick', d).forEach(b => b.onclick = () => { const input = $('[name="emoji"]', d); if (input) { input.value = b.dataset.emoji; input.focus(); } });
    $('form', d).onsubmit = async e => {
      e.preventDefault();
      const body = K.read(new FormData(e.target)); if (id) body.id = id;
      if (await act(e.submitter, () => api('POST', '/admin/' + kind, body), 'Сохранено')) reload();
    };
    const del = $('[data-del]', d);
    if (del) del.onclick = async () => { if (confirm('Удалить? ' + K.warn) && await act(del, () => api('DELETE', `/admin/${kind}/${enc(id)}`), 'Удалено')) reload(); };
  });
}

/* ---------- правила сервера ---------- */
function punClass(p) {
  if (/Бан|Кик/.test(p)) return 'p-ban';
  if (/Увал|Снятие/.test(p)) return 'p-fire';
  if (/КПЗ/.test(p)) return 'p-kpz';
  if (/Мут/.test(p)) return 'p-mute';
  return 'p-warn';
}
function hl(text, q) {
  if (!q) return esc(text);
  const low = text.toLowerCase(); let out = '', i = 0, j;
  while ((j = low.indexOf(q, i)) !== -1) { out += esc(text.slice(i, j)) + '<mark>' + esc(text.slice(j, j + q.length)) + '</mark>'; i = j + q.length; }
  return out + esc(text.slice(i));
}
function viewRules() {
  setTitle('Правила сервера'); setActive('rules');
  const R = window.RULES;
  if (!R) return render(`<div class="panel"><div class="empty"><b>Правила не загружены</b>Проверьте, что файл rules.js лежит рядом с index.html.</div></div>`);
  render(`
    <div class="panel">
      <div class="rules-head">
        <div><h1>${esc(R.title)}</h1><div class="muted small">${esc(R.ingame)}</div></div>
        <span class="tag ok">Обновлены ${esc(R.updated)}</span>
      </div>
      <p>${esc(R.intro)}</p>
      <div class="rules-search"><input id="rq" type="search" placeholder="Поиск по правилам: DM, наручники, /bc…" autocomplete="off" aria-label="Поиск по правилам"></div>
      <div class="toc" id="toc"></div>
    </div>
    <div id="rbody"></div>`);
  const body = $('#rbody');
  const draw = (raw) => {
    const q = raw.trim().toLowerCase();
    const terms = R.terms.filter(t => !q || (t.t + ' ' + t.d).toLowerCase().includes(q));
    const secs = R.sections.map(sec => ({ sec, items: sec.items.filter(it => !q || (it.n + ' ' + it.text + ' ' + (it.pun || '') + ' ' + sec.title).toLowerCase().includes(q)) })).filter(x => x.items.length);
    const pun = R.punishments.filter(t => !q || (t.t + ' ' + t.d).toLowerCase().includes(q));
    const total = terms.length + secs.reduce((n, x) => n + x.items.length, 0) + pun.length;
    $('#toc').innerHTML = (R.terms.length ? '<button type="button" data-go="terms">Термины</button>' : '') +
      R.sections.map(s => `<button type="button" data-go="${esc(s.id)}">${s.n}. ${esc(s.title)}</button>`).join('') +
      '<button type="button" data-go="pun">Наказания</button>';
    if (!total) { body.innerHTML = `<div class="panel"><div class="empty"><b>Ничего не найдено</b>Попробуйте другое слово или аббревиатуру: DM, MG, /me…</div></div>`; return; }
    body.innerHTML =
      (terms.length ? `<div class="panel rsec" id="r-terms"><h2>Термины</h2><div class="terms">${terms.map(t => `<div class="term"><b>${hl(t.t, q)}</b><span>${hl(t.d, q)}</span></div>`).join('')}</div></div>` : '') +
      secs.map(({ sec, items }) => `
        <div class="panel rsec" id="r-${esc(sec.id)}">
          <h2><em>${sec.n}.</em> ${esc(sec.title)}</h2>
          ${sec.sub ? `<p class="sub">${esc(sec.sub)}</p>` : ''}
          ${items.map(it => `<div class="rule"><span class="rn">${esc(it.n)}</span><span class="rt">${hl(it.text, q)}</span>${it.pun ? `<span class="tag ${punClass(it.pun)}">${hl(it.pun, q)}</span>` : ''}</div>`).join('')}
        </div>`).join('') +
      (pun.length ? `<div class="panel rsec" id="r-pun"><h2>Наказания</h2><div class="legend">${pun.map(t => `<div><span class="tag ${punClass(t.t)}">${hl(t.t, q)}</span>${hl(t.d, q)}</div>`).join('')}</div></div>` : '') +
      `<p class="muted small" style="text-align:center;margin:18px 0 0">${esc(R.footer)}</p>`;
  };
  draw('');
  $('#rq').addEventListener('input', e => draw(e.target.value));
  $('#toc').addEventListener('click', e => {
    const b = e.target.closest('[data-go]'); if (!b) return;
    const t = document.getElementById('r-' + b.dataset.go);
    if (t) t.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  });
}

/* ============================================================
   ВХОД И СТАРТ
============================================================ */
const AUTH_ERRORS = {
  config: 'Вход через Discord ещё не настроен на сервере.',
  not_in_guild: 'Вы не состоите на Discord-сервере Podolsk RP. Зайдите на сервер и попробуйте снова.',
  denied: 'Вы отменили вход в Discord.',
  banned: 'Доступ к форуму для этого аккаунта закрыт.',
  failed: 'Не удалось войти через Discord. Попробуйте ещё раз.'
};
async function logout() {
  if (DEMO) store.del('prpDemoUser');
  else {
    try { const r = await fetch('/auth/logout', { method: 'POST', credentials: 'same-origin' }); if (!r.ok) throw 0; }
    catch { return toast('Не удалось выйти. Попробуйте ещё раз', 'err'); }
  }
  toast('Вы вышли из аккаунта');
  if (location.hash === '#/' || !location.hash) route(); else location.hash = '#/';
}
function setStatus(kind, text) { const st = $('#authStatus'); st.className = 'auth-status ' + kind; $('span', st).textContent = text; }
function setupDemo() {
  setStatus('on', 'Демо-режим: данные хранятся только в этом браузере');
  $('#discordLogin').classList.add('hidden');
  $('.auth-card > p').textContent = 'Демо-режим: выберите роль, чтобы посмотреть форум её глазами.';
  const box = $('#demoRoles'); box.classList.remove('hidden');
  box.innerHTML = `<div class="btnrow">${Object.values(demoDb.users).filter(u => u.id.startsWith('demo-')).map(u => `<button type="button" class="sm" data-user="${esc(u.id)}">${esc(u.displayName.replace(' (демо)', ''))}</button>`).join('')}<button type="button" class="sm ghost" id="demoReset">Сбросить демо-данные</button></div>`;
  $$('[data-user]', box).forEach(b => b.onclick = () => { store.set('prpDemoUser', b.dataset.user); location.hash = '#/'; });
  $('#demoReset').onclick = () => { store.del('prpDemoDb'); store.del('prpDemoUser'); location.reload(); };
}
/* ---------- лёгкий снег: canvas, ограничение частоты и пауза в фоне ---------- */
function startSnow() {
  const canvas = $('#snow'); if (!canvas || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const ctx = canvas.getContext('2d', { alpha: true }); if (!ctx) return;
  let w = 0, h = 0, flakes = [], raf = 0, last = 0;
  const resize = () => {
    const dpr = Math.min(devicePixelRatio || 1, 1.5);
    w = innerWidth; h = innerHeight; canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    canvas.style.width = w + 'px'; canvas.style.height = h + 'px'; ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const count = Math.min(64, Math.max(18, Math.round(w * h / 26000)));
    flakes = Array.from({ length: count }, () => ({ x: Math.random()*w, y: Math.random()*h, r: .7+Math.random()*1.7, v: .25+Math.random()*.55, drift: -.22+Math.random()*.44, a: .22+Math.random()*.42 }));
  };
  const draw = now => {
    raf = 0; if (document.hidden) return;
    if (now - last < 32) { raf = requestAnimationFrame(draw); return; } last = now;
    ctx.clearRect(0,0,w,h);
    for (const f of flakes) { f.y += f.v; f.x += f.drift + Math.sin((now/1800)+f.y/90)*.12; if (f.y > h+4) { f.y=-4; f.x=Math.random()*w; } if (f.x < -5) f.x=w+5; if (f.x>w+5) f.x=-5; ctx.beginPath(); ctx.arc(f.x,f.y,f.r,0,Math.PI*2); ctx.fillStyle=`rgba(225,237,255,${f.a})`; ctx.fill(); }
    raf = requestAnimationFrame(draw);
  };
  const resume = () => { if (!document.hidden && !raf) raf = requestAnimationFrame(draw); };
  addEventListener('resize', resize, { passive:true }); document.addEventListener('visibilitychange', () => { if (document.hidden) { cancelAnimationFrame(raf); raf=0; } else resume(); });
  resize(); resume();
}

/* ---------- обнаружение смены процесса после рестарта/deploy ---------- */
async function watchServerBoot() {
  if (DEMO) return;
  const key = 'prpServerBootId';
  const banner = $('#restartBanner');
  const check = async () => {
    try {
      const r = await fetch('/api/health', { cache:'no-store', credentials:'same-origin' }); if (!r.ok) return;
      const data = await r.json(); if (!data.bootId) return;
      const previous = store.get(key);
      if (previous && previous !== data.bootId) {
        banner.textContent = '⚙️ Технический рестарт завершён · форум снова в сети';
        banner.classList.remove('hidden'); requestAnimationFrame(() => banner.classList.add('show'));
        setTimeout(() => { banner.classList.remove('show'); setTimeout(() => banner.classList.add('hidden'), 350); }, 6500);
      }
      store.set(key, data.bootId);
    } catch { /* временная недоступность во время деплоя */ }
  };
  await check(); setInterval(check, 12000);
}

(function boot() {
  $('#discordLogin').onclick = () => { session.set('prpBack', lastPage); location.href = '/auth/discord'; };
  const root = document.documentElement;
  $('#themeBtn').onclick = () => {
    const next = root.dataset.theme === 'light' ? 'dark' : 'light';
    root.dataset.theme = next; store.set('prpTheme', next);
  };
  document.addEventListener('click', e => { const m = $('.menu[open]'); if (m && (!m.contains(e.target) || e.target.closest('a'))) m.open = false; });
  const q = new URLSearchParams(location.search), err = q.get('auth_error');
  if (err) {
    const box = $('#authError'); box.textContent = AUTH_ERRORS[err] || AUTH_ERRORS.failed; box.classList.remove('hidden');
    q.delete('auth_error');
    history.replaceState(null, '', location.pathname + (q.toString() ? '?' + q : '') + location.hash);
  }
  if (DEMO) setupDemo();
  else { api('GET', '/me').then(() => setStatus('on', 'Сервер доступен'), () => setStatus('off', 'Сервер недоступен')); watchServerBoot(); }
  addEventListener('hashchange', () => route());
  startSnow();
  route();
})();
