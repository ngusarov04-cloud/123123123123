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
  const inline = value => {
    const text = String(value ?? '');
    const tokens = /https?:\/\/[^\s<>"']+|\*\*[^*\n]+\*\*|__[^_\n]+__|~~[^~\n]+~~|\*[^*\n]+\*|_[^_\n]+_|`[^`\n]+`/gi;
    let html = '', last = 0, match;
    while ((match = tokens.exec(text))) {
      html += esc(text.slice(last, match.index));
      const token = match[0];
      if (/^https?:\/\//i.test(token)) {
        const trailing = token.match(/[),.!?:;]+$/)?.[0] || '';
        const url = trailing ? token.slice(0, -trailing.length) : token;
        try {
          const parsed = new URL(url);
          html += parsed.protocol === 'http:' || parsed.protocol === 'https:'
            ? `<a class="message-link" href="${esc(parsed.href)}" target="_blank" rel="noopener noreferrer nofollow">${esc(url)}</a>`
            : esc(url);
        } catch { html += esc(url); }
        html += esc(trailing);
      } else if (token.startsWith('**') || token.startsWith('__')) html += `<strong>${esc(token.slice(2, -2))}</strong>`;
      else if (token.startsWith('~~')) html += `<del>${esc(token.slice(2, -2))}</del>`;
      else if (token.startsWith('`')) html += `<code>${esc(token.slice(1, -1))}</code>`;
      else html += `<em>${esc(token.slice(1, -1))}</em>`;
      last = match.index + token.length;
    }
    return html + esc(text.slice(last));
  };
  const lines = String(value ?? '').split(/\r?\n/);
  const html = [];
  let listType = '';
  const closeList = () => { if (listType) html.push(`</${listType}>`); listType = ''; };
  lines.forEach(line => {
    const heading = line.match(/^(#{1,3})\s+(.+)$/);
    const bullet = line.match(/^\s*[-*]\s+(.+)$/);
    const numbered = line.match(/^\s*\d+[.)]\s+(.+)$/);
    if (bullet || numbered) {
      const type = bullet ? 'ul' : 'ol';
      if (type !== listType) { closeList(); html.push(`<${type}>`); listType = type; }
      html.push(`<li>${inline((bullet || numbered)[1])}</li>`);
      return;
    }
    closeList();
    if (heading) html.push(`<h${heading[1].length}>${inline(heading[2])}</h${heading[1].length}>`);
    else if (/^\s*---+\s*$/.test(line)) html.push('<hr>');
    else if (/^>\s?/.test(line)) html.push(`<blockquote>${inline(line.replace(/^>\s?/, ''))}</blockquote>`);
    else html.push(inline(line) || '<br>');
  });
  closeList();
  return html.join('\n');
}
const enc = encodeURIComponent;
let me = null, meta = { roles: [], prefixes: [], perms: {}, site: {} };
const radioVoice = { mode: 'idle', sessionId: '', peerId: '', stream: null, rawStream: null, micCtx: null, voiceOutCtx: null, voiceOutGain: null, peers: new Map(),
  pollTimer: 0, heartbeatTimer: 0, pollBusy: false, joining: false, joinRetryAt: 0,
  remoteStream: null, pendingCandidates: [], voiceActive: false };
const radioLiveUi = { timer: 0, busy: false, advertisementBusy: false };
const radioListeningUi = { timer: 0, busy: false, pending: false, listenerId: '' };
const radioOrderUi = { cooldownTimer: 0, etaTimer: 0 };
let radioIdentityLoaded = false, radioPlaybackEnabled = false, radioHostSubTab = 'deck';
const radioPlayerUi = { busy: false, pendingRefresh: false, trackId: '', unlocked: false, playbackBlocked: false, live: null, state: null, syncedAt: 0, progressTimer: 0, volume: 0.7,
  volumeEditing: false, volumeSaving: 0, volumeSave: Promise.resolve(), volumeEditRevision: 0,
  localVolume: 1, crossfadeTimer: 0, crossfadeFrame: 0, fade: null, historyKey: '', resumeTimer: 0,
  switchSeq: 0, endRetryTimer: 0, trackEndTimer: 0,
  watchdogKey: '', watchdogLastTime: 0, watchdogLastProgressAt: 0, watchdogWaitingAt: 0, skipRequestedKey: '' };
const ICON_DS = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.3 4.4A19 19 0 0 0 15.5 3l-.3.6a14 14 0 0 1 4.4 1.4 15 15 0 0 0-3.3-1 15.6 15.6 0 0 0-4.6 0 15 15 0 0 0-3.3 1A14 14 0 0 1 8.8 3.6L8.5 3A19 19 0 0 0 3.7 4.4 19.5 19.5 0 0 0 .1 19a19.3 19.3 0 0 0 5.9 3l.7-1.4a12 12 0 0 1-1.9-.9l.5-.4a13.5 13.5 0 0 0 13.4 0l.5.4a12 12 0 0 1-1.9.9l.7 1.4a19.3 19.3 0 0 0 5.9-3 19.5 19.5 0 0 0-3.6-14.6ZM8 16c-.8 0-1.5-.7-1.5-1.6S7.2 12.8 8 12.8s1.5.7 1.5 1.6S8.8 16 8 16Zm8 0c-.8 0-1.5-.7-1.5-1.6s.7-1.6 1.5-1.6 1.5.7 1.5 1.6S16.8 16 16 16Z"/></svg>';
const ICON_TG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21.9 4.3 18.7 19.5c-.2 1-.9 1.3-1.8.8l-4.9-3.6-2.4 2.3c-.3.3-.5.5-1 .5l.3-5 9.1-8.2c.4-.4-.1-.6-.6-.2L6.2 13.2l-4.8-1.5c-1-.3-1.1-1 .2-1.5L20.5 2.9c.9-.3 1.7.2 1.4 1.4Z"/></svg>';
const RADIO_ICONS = {
  signal: '<path d="M3 9a13 13 0 0 1 18 0M6.5 12.5a8 8 0 0 1 11 0M10 16a3 3 0 0 1 4 0M12 19h.01"/>',
  queue: '<path d="M4 6h11M4 11h11M4 16h7"/><path d="M18 14v7m-3.5-3.5h7"/>',
  history: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  volume: '<path d="M4 10v4h4l5 4V6l-5 4H4Z"/><path d="M17 9a5 5 0 0 1 0 6m2.5-9a9 9 0 0 1 0 12"/>',
  mic: '<rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0m-7 7v3m-4 0h8"/>',
  megaphone: '<path d="m3 11 18-6v14L3 13v-2Z"/><path d="m7 14 2 6h4l-2.5-4.5M21 10v4"/>',
  upload: '<path d="M12 16V4m-5 5 5-5 5 5"/><path d="M5 15v5h14v-5"/>',
  playlist: '<path d="M4 6h11M4 11h11M4 16h7"/><path d="m17 14 5 3-5 3z"/>',
  play: '<path d="m9 6 10 6-10 6z"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  heart: '<path d="M20.8 8.8c0 5.1-8.8 10.1-8.8 10.1S3.2 13.9 3.2 8.8a4.4 4.4 0 0 1 8.8-1.1 4.4 4.4 0 0 1 8.8 1.1Z"/>',
  search: '<circle cx="10.8" cy="10.8" r="6.8"/><path d="m16 16 5 5"/>',
  spark: '<path d="m12 3 1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3Zm7 12 .9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15Z"/>'
};
const radioIcon = (name, cls = '') => `<svg class="radio-icon-svg ${cls}" viewBox="0 0 24 24" aria-hidden="true">${RADIO_ICONS[name] || RADIO_ICONS.signal}</svg>`;
/** Кнопки Discord и Telegram: ссылки берутся из настроек сайта (Панель управления). */
function socialButtons() {
  const s = meta.site || {};
  const b = (url, cls, icon, label) => url
    ? `<a class="${cls}" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${icon}<span>${label}</span></a>`
    : `<a class="${cls} off" aria-disabled="true" title="Ссылка ещё не указана">${icon}<span>${label}</span></a>`;
  return b(s.discordUrl, 'ds', ICON_DS, 'Discord') + b(s.telegramUrl, 'tg', ICON_TG, 'Telegram');
}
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
function avatar(name, url, cls = '', deco = null) {
  const hue = [...String(name)].reduce((a, c) => a + c.charCodeAt(0), 0) % 360;
  const img = url
    ? `<img class="avatar ${cls}" src="${esc(url)}" alt="" loading="lazy" referrerpolicy="no-referrer">`
    : `<span class="avatar ${cls}" style="background:hsl(${hue} 45% 38%)">${esc(String(name).trim().charAt(0).toUpperCase() || '?')}</span>`;
  // Украшение аватара из Discord — рамка поверх аватара, как в самом Discord.
  return deco ? `<span class="av-deco ${cls}">${img}<img class="deco" src="${esc(deco)}" alt="" loading="lazy" referrerpolicy="no-referrer"></span>` : img;
}
const isHex = c => /^#[0-9a-f]{6}$/i.test(String(c || ''));
/** Текст одним цветом, градиентом или с переливанием (как градиентные роли в Discord). */
function paint(text, s, tag = 'span', extra = '') {
  if (!s || !isHex(s.c)) return `<${tag} class="${extra}">${esc(text)}</${tag}>`;
  if (!isHex(s.c2)) return `<${tag} class="${extra}" style="color:${s.c}">${esc(text)}</${tag}>`;
  return `<${tag} class="grad ${s.anim ? 'anim' : ''} ${extra}" style="--g1:${s.c};--g2:${s.c2}">${esc(text)}</${tag}>`;
}
/** Ник участника в его цвете. */
const nick = (u, tag = 'span', extra = '') => paint(u.name, u.style, tag, 'nick ' + extra);
/** Тег сервера из Discord (Server Tag) рядом с ником. */
const tagBadge = u => u && u.gtag && u.gtag.tag ? `<span class="gtag" title="Тег сервера в Discord">${u.gtag.badge ? `<img src="${esc(u.gtag.badge)}" alt="" referrerpolicy="no-referrer">` : ''}${esc(u.gtag.tag)}</span>` : '';
const ROLE_ICONS = { owner:'👑', webdev:'💻', admin:'🛡️', moderator:'⚔️', radiohost:'🎙️', mod_reviewer:'📋', helper:'✨', leader:'🏅', media:'🎥', player:'🎮', obzvon_host:'🎙️', obzvon_candidate:'🦕' };
const colorTag = x => {
  if (!x) return '';
  const icon = x.emoji || ROLE_ICONS[x.id] || '';
  const label = isHex(x.color2)
    ? paint(x.name, { c: x.color, c2: x.color2, anim: x.anim })
    : esc(x.name);
  const bg = isHex(x.color2) ? `background:linear-gradient(90deg,${x.color}22,${x.color2}22)` : `background:${esc(x.color)}22`;
  return `<span class="tag ${icon ? 'role-tag' : ''}" style="color:${esc(x.color)};border-color:${esc(x.color)}66;${bg}">${esc(icon)}${icon ? ' ' : ''}${label}</span>`;
};
/** Все роли участника (основная первой). */
const roleTags = x => (x && x.roles && x.roles.length ? x.roles : [x && x.role]).filter(Boolean).map(colorTag).join(' ');
/* Префиксы (статусы тем): значок + градиентная «таблетка», у важных статусов — лёгкая анимация. */
const PFX_SVG = {
  review: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  approved: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  denied: '<path d="M6 6l12 12M18 6L6 18"/>',
  resolved: '<path d="M2.5 12.8l4.2 4.2L13 10.7M10.4 16.9l.3.3L21 7.2"/>',
  important: '<path d="M12 5v9M12 18.6v.1"/>',
  question: '<path d="M9 9.2a3 3 0 1 1 4.4 2.6c-.9.5-1.4 1-1.4 2M12 18.2v.1"/>',
  idea: '<path d="M9.5 17.5h5M10 20.5h4M12 3.5a5.5 5.5 0 0 0-3.3 9.9c.5.4.8 1 .8 1.6h5c0-.6.3-1.2.8-1.6A5.5 5.5 0 0 0 12 3.5Z"/>',
  complaint: '<path d="M6 21V4M6 5h11l-2.5 4L17 13H6"/>'
};
const PFX_FX = { review: 'pulse', approved: 'shine', resolved: 'shine', important: 'pulse shine' };
const PFX_NONE = '<path d="M6 6l12 12M18 6L6 18"/>';
const PFX_TAG = '<path d="M4 4h8l8 8-8 8-8-8V4Z"/><circle cx="8.5" cy="8.5" r="1"/>';
function prefixTag(x, label) {
  if (!x) return '';
  const svg = PFX_SVG[x.id] || PFX_TAG;
  return `<span class="pfx ${PFX_FX[x.id] || ''}" style="--pc:${isHex(x.color) ? x.color : '#8b98a8'}"><i class="pfx-i"><svg viewBox="0 0 24 24" aria-hidden="true">${svg}</svg></i>${esc(label || x.name)}</span>`;
}
/** Ряд кликабельных префиксов (вместо выпадающего списка). */
function pfxPicker(list, selected, noneLabel, attrs = '') {
  const none = `<button type="button" class="pfx-pick none" data-pfx="" aria-pressed="${!selected}">${prefixTag({ id: 'none', name: '', color: '#8b98a8' }, noneLabel).replace(PFX_TAG, PFX_NONE)}</button>`;
  return `<div class="pfx-picks" role="group" aria-label="Префикс" ${attrs}>${none}${list.map(x => `<button type="button" class="pfx-pick" style="--pc:${isHex(x.color) ? x.color : '#8b98a8'}" data-pfx="${esc(x.id)}" aria-pressed="${x.id === selected}">${prefixTag(x)}</button>`).join('')}</div>`;
}
const VERDICT = {
  review: ['На рассмотрении', 'Команда проекта изучает обращение. Ответ появится в этой теме.'],
  approved: ['Одобрено', 'Решение положительное. Подробности — в ответах команды ниже.'],
  denied: ['Отказано', 'Обращение отклонено. Причина — в ответах команды ниже.'],
  resolved: ['Решено', 'Вопрос закрыт. Если проблема осталась — напишите ответ в теме.']
};
const verdictHtml = x => {
  const v = x && VERDICT[x.id]; if (!v) return '';
  return `<div class="verdict" style="--pc:${isHex(x.color) ? x.color : '#d29922'}"><span class="v-ico"><svg viewBox="0 0 24 24" aria-hidden="true">${PFX_SVG[x.id]}</svg></span><div><b>${v[0]}</b><span>${v[1]}</span></div></div>`;
};
const flags = t => (t.pinned ? '<span class="tag pin">📌 Закреплено</span>' : '') + (t.locked ? '<span class="tag lock">🔒 Закрыто</span>' : '') + prefixTag(t.prefix);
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
function radioPreferenceKey(name) {
  return `podolsk.radio.${me && me.id ? me.id : 'guest'}.${name}`;
}
function hasRadioPlaybackControls() {
  return !!(me && (me.canManageRadio || me.canMaintenance));
}
function getRadioPlaybackEnabled() {
  const saved = store.get(radioPreferenceKey('playback'));
  return saved === '1';
}
function getRadioFavorites() {
  return new Set((store.get(radioPreferenceKey('favorites')) || '').split(',').filter(Boolean));
}
function getRadioLocalVolume() {
  const saved = store.get(radioPreferenceKey('volume'));
  const volume = saved == null ? 1 : Number(saved);
  return Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : 1;
}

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
  if (status >= 400) throw Object.assign(new Error(data.error || 'Ошибка ' + status), { status, maintenance: !!data.maintenance });
  return data;
}
function newRadioPeerId() {
  const bytes = new Uint8Array(12); crypto.getRandomValues(bytes);
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}
function setRadioMusicDucked(duck) {
  const active = !!duck, changed = radioVoice.voiceActive !== active;
  radioVoice.voiceActive = active;
  applyRadioMusicVolume();
  if (changed && radioVoice.mode === 'host') {
    for (const peerId of radioVoice.peers.keys()) sendRadioSignal(peerId, 'voice', { active }, 'host');
  }
}
function setRadioTalkActive(active) {
  if (radioVoice.mode !== 'host' || !radioVoice.stream) return;
  const tracks = radioVoice.stream.getAudioTracks().filter(track => track.readyState === 'live');
  if (!tracks.length) return toast('Микрофон недоступен. Перезапустите эфир.', 'err');
  for (const track of tracks) track.enabled = !!active;
  setRadioMusicDucked(active);
  const button = $('[data-radio-talk]', content);
  if (button) {
    button.textContent = active ? 'Закончить говорить' : 'Говорить';
    button.setAttribute('aria-pressed', String(!!active));
  }
  const status = $('#radioLiveStatus');
  if (status) status.textContent = active
    ? 'Вы говорите в эфире. Нажмите «Закончить говорить», чтобы выключить микрофон.'
    : 'Эфир идёт. Микрофон выключен, музыка играет на обычной громкости.';
}
function radioMusicVolume() {
  const global = Math.max(0, Math.min(1, Number(radioPlayerUi.volume) || 0));
  const local = Math.max(0, Math.min(1, Number(radioPlayerUi.localVolume) || 0));
  return radioIdentityLoaded && radioPlaybackEnabled
    ? global * local * (radioVoice.voiceActive ? .5 : 1)
    : 0;
}
function applyRadioMusicVolume() {
  const base = radioMusicVolume();
  const remote = $('#radioRemoteAudio audio');
  if (remote) remote.volume = base;
  if (radioPlayerUi.fade) {
    if (radioPlayerUi.fade.single) {
      radioPlayerUi.fade.incoming.volume = base * radioPlayerUi.fade.progress;
      return;
    }
    radioPlayerUi.fade.outgoing.volume = base * (1 - radioPlayerUi.fade.progress);
    radioPlayerUi.fade.incoming.volume = base * radioPlayerUi.fade.progress;
    return;
  }
  const audio = $('#radioSharedAudio'), next = $('#radioNextAudio');
  if (audio) audio.volume = base;
  if (next) next.volume = 0;
}
function radioAutoPlayAllowed() {
  return radioIdentityLoaded && radioPlaybackEnabled;
}
function isRadioAnnouncementTrack(track) {
  const id = String(track && track.id || '');
  return id === 'podolsk-radio-advertisement' || id.startsWith('podolsk-radio-ident-') || id.startsWith('podolsk-radio-winter-');
}
function clearRadioNextAudio() {
  const audio = $('#radioNextAudio');
  if (!audio) return;
  audio.pause();
  audio.removeAttribute('src');
  delete audio.dataset.trackId;
  delete audio.dataset.radioStartedAt;
  audio.load();
}
function stopLocalRadioPlayback() {
  clearTimeout(radioPlayerUi.crossfadeTimer);
  radioPlayerUi.crossfadeTimer = 0;
  if (radioPlayerUi.crossfadeFrame) cancelAnimationFrame(radioPlayerUi.crossfadeFrame);
  radioPlayerUi.crossfadeFrame = 0;
  radioPlayerUi.fade = null;
  radioPlayerUi.trackId = '';
  for (const audio of new Set([$('#radioSharedAudio'), $('#radioNextAudio')])) {
    if (!audio) continue;
    audio.pause();
    audio.volume = 0;
    audio.removeAttribute('src');
    delete audio.dataset.trackId;
    delete audio.dataset.radioStartedAt;
    audio.load();
  }
  const remote = $('#radioRemoteAudio audio');
  if (remote) {
    remote.pause();
    remote.volume = 0;
  }
  $('#radioEnableSound')?.classList.add('hidden');
}
function scheduleRadioCrossfade(state) {
  clearTimeout(radioPlayerUi.crossfadeTimer);
  radioPlayerUi.crossfadeTimer = 0;
  if (radioPlayerUi.fade || !state.nextTrack || !state.transitionAt || !state.crossfadeMs) return;
  const next = $('#radioNextAudio');
  if (!next) return;
  const nextStartedAt = Number(state.nextTrackStartedAt) || Number(state.transitionAt);
  if (next.dataset.trackId !== state.nextTrack.id || Number(next.dataset.radioStartedAt) !== nextStartedAt) {
    next.pause();
    next.src = state.nextTrack.fileUrl;
    next.dataset.trackId = state.nextTrack.id;
    next.dataset.radioStartedAt = String(nextStartedAt);
    next.load();
  }
  const delay = Math.max(0, Number(state.transitionAt) - Number(state.serverTime || Date.now()));
  radioPlayerUi.crossfadeTimer = setTimeout(() => startRadioCrossfade(state), delay);
}
function finishRadioCrossfade(fade) {
  if (radioPlayerUi.fade !== fade) return;
  if (!fade.single) {
    fade.outgoing.pause();
    fade.outgoing.removeAttribute('src');
    delete fade.outgoing.dataset.trackId;
    delete fade.outgoing.dataset.radioStartedAt;
    fade.outgoing.load();
  }
  radioPlayerUi.fade = null;
  radioPlayerUi.crossfadeFrame = 0;
  applyRadioMusicVolume();
}
function updateRadioFooterVisibility(page = parseHash().page) {
  const footer = $('#radioFooterInfo');
  if (!footer) return;
  const state = radioPlayerUi.state, live = radioPlayerUi.live;
  const active = !!(state && state.active && state.track) || !!(live && live.active);
  footer.classList.toggle('hidden', page !== 'radio' || !active);
}
function animateRadioCrossfade(fade) {
  const animate = now => {
    if (radioPlayerUi.fade !== fade) return;
    fade.progress = Math.min(1, (now - fade.startedAt) / fade.durationMs);
    applyRadioMusicVolume();
    if (fade.progress < 1) {
      radioPlayerUi.crossfadeFrame = requestAnimationFrame(animate);
      return;
    }
    if (fade.waitForTrackId && (!radioPlayerUi.state || !radioPlayerUi.state.track
      || radioPlayerUi.state.track.id !== fade.waitForTrackId)) {
      setTimeout(() => {
        if (radioPlayerUi.fade === fade) refreshRadioPlayer();
      }, 250);
      return;
    }
    finishRadioCrossfade(fade);
    refreshRadioPlayer();
  };
  radioPlayerUi.crossfadeFrame = requestAnimationFrame(animate);
}
function setRadioStageCover(track) {
  const cover = $('#radioVinylCover');
  if (!cover) return;
  if (track && track.coverUrl) {
    if (cover.getAttribute('src') !== track.coverUrl) cover.src = track.coverUrl;
    cover.classList.remove('hidden');
    cover.onerror = () => cover.classList.add('hidden');
  } else {
    cover.removeAttribute('src');
    cover.classList.add('hidden');
    cover.onerror = null;
  }
}
function beginRadioCrossfade(outgoing, incoming, track, startedAt, positionMs, waitForTrackId = '', durationMs = 1500) {
  const sameTrackSource = incoming.dataset.trackId === track.id && incoming.getAttribute('src') === track.fileUrl;
  if (!sameTrackSource) {
    incoming.pause();
    incoming.src = track.fileUrl;
    incoming.dataset.trackId = track.id;
    incoming.load();
  }
  incoming.dataset.radioStartedAt = String(startedAt);
  const begin = () => {
    if (incoming.dataset.trackId !== track.id) return;
    if (Number.isFinite(incoming.duration)) {
      try { incoming.currentTime = Math.min(Math.max(0, Number(positionMs) / 1000), Math.max(0, incoming.duration - .25)); } catch {}
    }
    const single = outgoing === incoming;
    incoming.volume = single ? radioMusicVolume() : 0;
    incoming.play().then(() => {
      radioPlayerUi.playbackBlocked = false;
      if (outgoing !== incoming) {
        incoming.id = 'radioSharedAudio';
        outgoing.id = 'radioNextAudio';
      }
      radioPlayerUi.trackId = track.id;
      radioPlayerUi.fade = single ? null : { incoming, outgoing, progress: 0,
        startedAt: performance.now(), durationMs: Math.max(100, Number(durationMs) || 1500), waitForTrackId };
      const title = $('#radioNowPlaying');
      if (title) title.textContent = track.title;
      setRadioStageCover(track);
      const cover = $('#radioNowPlayingCover');
      if (cover) {
        if (track.coverUrl) { cover.src = track.coverUrl; cover.classList.remove('hidden'); }
        else { cover.removeAttribute('src'); cover.classList.add('hidden'); }
      }
      applyRadioMusicVolume();
      if (radioPlayerUi.fade) animateRadioCrossfade(radioPlayerUi.fade);
    }).catch(() => {
      radioPlayerUi.playbackBlocked = true;
      const enable = $('#radioEnableSound');
      if (enable) enable.classList.remove('hidden');
    });
  };
  if (incoming.readyState >= 1) begin();
  else incoming.addEventListener('loadedmetadata', begin, { once: true });
}
function startRadioCrossfade(state) {
  radioPlayerUi.crossfadeTimer = 0;
  const outgoing = $('#radioSharedAudio'), incoming = $('#radioNextAudio');
  const current = radioPlayerUi.state;
  if (!outgoing || !incoming || !current || !current.track || !state.nextTrack
    || current.track.id !== state.track.id || Number(current.startedAt) !== Number(state.startedAt)
    || isRadioAnnouncementTrack(current.track) || isRadioAnnouncementTrack(state.nextTrack)
    || outgoing.dataset.trackId !== state.track.id
    || !radioAutoPlayAllowed()) return;
  const begin = () => {
    const latest = radioPlayerUi.state;
    if (outgoing.dataset.trackId !== state.track.id
      || !latest || !latest.track || latest.track.id !== state.track.id
      || Number(latest.startedAt) !== Number(state.startedAt)
      || !latest.nextTrack || latest.nextTrack.id !== state.nextTrack.id
      || !radioAutoPlayAllowed()) return;
    const positionMs = Number(state.nextTrackPositionMs) || 0;
    const startedAt = Number(state.nextTrackStartedAt) || Number(state.transitionAt);
    beginRadioCrossfade(outgoing, incoming, state.nextTrack, startedAt, positionMs, state.nextTrack.id, state.crossfadeMs);
  };
  if (incoming.readyState >= 1) begin();
  else incoming.addEventListener('loadedmetadata', begin, { once: true });
}
function radioSignal(to, type, data, peerId) {
  return api('POST', '/radio/live/signal', { sessionId: radioVoice.sessionId, peerId: peerId || (radioVoice.mode === 'host' ? 'host' : radioVoice.peerId), to, type, data });
}
function closeRadioPeer(peerId) {
  const record = radioVoice.peers.get(peerId);
  if (!record) return;
  record.closing = true;
  clearTimeout(record.recoveryTimer);
  record.pc.close();
  radioVoice.peers.delete(peerId);
}
function showRadioRemoteAudio() {
  const target = $('#radioRemoteAudio');
  if (!target || !radioVoice.remoteStream) return;
  const voiceVol = radioVoiceVolume();
  const existing = $('audio', target);
  if (existing && existing.srcObject === radioVoice.remoteStream) {
    if (!radioAutoPlayAllowed()) {
      existing.pause();
      existing.volume = 0;
    } else {
      existing.volume = voiceVol;
      if (existing.paused) existing.play().catch(() => $('#radioEnableSound')?.classList.remove('hidden'));
    }
    return;
  }
  target.innerHTML = '';
  const audio = document.createElement('audio');
  audio.className = 'radio-voice-player'; audio.controls = false;
  audio.setAttribute('aria-label', 'Голос ведущего'); audio.srcObject = radioVoice.remoteStream;
  target.appendChild(audio);
  if (radioVoice.voiceOutCtx) {
    try { radioVoice.voiceOutCtx.close(); } catch {}
    radioVoice.voiceOutCtx = null;
    radioVoice.voiceOutGain = null;
  }
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (Ctx) {
      const ctx = new Ctx();
      const src = ctx.createMediaStreamSource(radioVoice.remoteStream);
      const gain = ctx.createGain();
      gain.gain.value = voiceVol > 0 ? 1.85 : 0;
      src.connect(gain);
      gain.connect(ctx.destination);
      radioVoice.voiceOutCtx = ctx;
      radioVoice.voiceOutGain = gain;
      audio.muted = true;
    }
  } catch {
    audio.muted = false;
  }
  if (!radioAutoPlayAllowed()) {
    audio.pause();
    audio.volume = 0;
    return;
  }
  audio.volume = voiceVol;
  audio.play().catch(() => {
    const status = $('#radioLiveStatus');
    const enable = $('#radioEnableSound');
    if (enable) enable.classList.remove('hidden');
    if (status) status.textContent = 'Эфир подключён. Нажмите «Включить звук», если браузер заблокировал автовоспроизведение.';
  });
}
function radioListenerLabel(count) {
  const n = Math.max(0, Number(count) || 0), lastTwo = n % 100, last = n % 10;
  const word = lastTwo >= 11 && lastTwo <= 14 ? 'слушателей' : last === 1 ? 'слушатель' : last >= 2 && last <= 4 ? 'слушателя' : 'слушателей';
  return `${n} ${word}`;
}
function updateRadioListenerCount(count) {
  const label = radioListenerLabel(count);
  const footerCount = $('#radioFooterListeners');
  const homeCount = $('#radioListenerCountHome');
  const hostCount = $('#radioHostMusicListeners');
  if (footerCount) footerCount.textContent = label;
  if (homeCount) homeCount.textContent = label;
  if (hostCount) hostCount.textContent = label;
}
function getRadioListenerId() {
  if (radioListeningUi.listenerId) return radioListeningUi.listenerId;
  try { radioListeningUi.listenerId = sessionStorage.getItem('podolsk.radio.listenerId') || ''; } catch {}
  if (!radioListeningUi.listenerId) {
    radioListeningUi.listenerId = newRadioPeerId();
    try { sessionStorage.setItem('podolsk.radio.listenerId', radioListeningUi.listenerId); } catch {}
  }
  return radioListeningUi.listenerId;
}
async function reportRadioListening() {
  if (DEMO) return;
  if (radioListeningUi.busy) { radioListeningUi.pending = true; return; }
  radioListeningUi.busy = true;
  const audio = $('#radioSharedAudio');
  const voice = $('#radioRemoteAudio audio');
  const next = $('#radioNextAudio');
  const listening = [audio, next, voice].some(player => player && !player.paused && !player.ended && player.volume > 0);
  try {
    const result = await api('POST', '/radio/listeners', { listenerId: getRadioListenerId(), listening });
    updateRadioListenerCount(result.listenerCount);
  } catch (error) {
    console.warn('Не удалось обновить число слушателей радио:', error.message);
  } finally {
    radioListeningUi.busy = false;
    if (radioListeningUi.pending) {
      radioListeningUi.pending = false;
      setTimeout(reportRadioListening, 0);
    }
  }
}
function radioLiveButtonHtml(live) {
  if (radioVoice.mode === 'host') return `<button type="button" class="primary" data-radio-talk aria-pressed="${radioVoice.voiceActive}">${radioVoice.voiceActive ? 'Закончить говорить' : 'Говорить'}</button><button type="button" class="danger" data-radio-stop>Завершить эфир</button>`;
  if (live.isBroadcaster) return `<button type="button" class="danger" data-radio-stop data-session="${esc(live.broadcasterSessionId)}">Завершить эфир</button>`;
  if (live.active) return '';
  return me && me.canHostRadio && !DEMO ? '<button type="button" class="primary" id="radioStartLive">Начать эфир</button>' : '';
}
function bindRadioLiveControls(live) {
  const controls = $('.radio-live-controls', content);
  if (!controls) return;
  const html = radioLiveButtonHtml(live);
  if (controls.innerHTML !== html) controls.innerHTML = html;
  const start = $('#radioStartLive', controls);
  if (start) start.onclick = startRadioVoice;
  const talk = $('[data-radio-talk]', controls);
  if (talk) talk.onclick = () => setRadioTalkActive(!radioVoice.voiceActive);
  $$('[data-radio-stop]', controls).forEach(button => button.onclick = async () => {
    button.disabled = true;
    if (radioVoice.mode !== 'idle') {
      if (await stopRadioVoice(true)) toast('Эфир завершён', 'ok');
    } else {
      try { await api('POST', '/radio/live/stop', { sessionId: button.dataset.session }); toast('Эфир завершён', 'ok'); }
      catch (error) { toast(error.message, 'err'); }
    }
    await viewRadio();
  });
}
function updateRadioLiveCard(live) {
  radioPlayerUi.live = live;
  updateRadioOnAirBadge();
  const indicator = $('.radio-live-indicator', content);
  const stateText = $('#radioLiveStatus'), count = $('#radioListenerCount');
  if (indicator && stateText) {
    indicator.classList.toggle('on', !!live.active);
    $('span', indicator).textContent = live.active ? 'В ЭФИРЕ' : 'ЭФИР ОФЛАЙН';
    stateText.textContent = radioVoice.mode === 'host'
      ? radioVoice.voiceActive ? 'Вы говорите в эфире. Нажмите «Закончить говорить», чтобы выключить микрофон.' : 'Эфир идёт. Микрофон выключен, музыка играет на обычной громкости.'
      : radioVoice.mode === 'listener' ? (radioVoice.remoteStream ? `Слушаете ведущего ${live.speaker}.` : 'Подключаем ведущего автоматически…')
        : live.active ? `Подключаем ведущего ${live.speaker} автоматически…` : 'Голосовой эфир сейчас не идёт';
    if (count) count.textContent = radioListenerLabel(live.listenerCount);
    bindRadioLiveControls(live);
  }
  if (radioVoice.mode === 'host' && !live.isBroadcaster || radioVoice.mode === 'listener' && !live.active) {
    stopRadioVoice(false).then(() => { toast('Эфир завершён', 'info'); if (parseHash().page === 'radio') viewRadio(); });
  } else if (live.active && !live.isBroadcaster && radioVoice.mode === 'idle' && !radioVoice.joining && Date.now() >= radioVoice.joinRetryAt) {
    joinRadioVoice(live.sessionId);
  }
}
async function refreshRadioLiveCard() {
  if (DEMO || radioLiveUi.busy) return;
  radioLiveUi.busy = true;
  try {
    const live = await api('GET', '/radio/live');
    updateRadioLiveCard(live);
  } catch {} finally { radioLiveUi.busy = false; }
}
function updateRadioOnAirBadge() {
  const badge = $('#radioOnAirBadge');
  if (!badge) return;
  const live = radioPlayerUi.live;
  const state = radioPlayerUi.state;
  badge.textContent = state && state.mode === 'advertisement' ? 'Рекламная пауза'
    : live && live.active && live.voiceActive
    ? `В эфире: ${live.speaker || 'ведущий'}` : 'Авто-Диджей';
  badge.classList.toggle('speaking', !!(live && live.active && live.voiceActive));
  updateRadioFooterVisibility();
}
function setRadioTrackAtmosphere(track, state) {
  const page = $('.radio-page');
  if (!page) return;
  const key = track ? `${track.id}:${state && state.startedAt || 0}` : 'idle';
  if (page.dataset.radioAtmosphereKey === key) return;
  page.dataset.radioAtmosphereKey = key;
  page.dataset.radioMode = state && state.mode || 'auto';
  const backdrop = $('#radioCoverBackdrop'), backdropImage = $('#radioCoverBackdropImage');
  if (backdrop && backdropImage) {
    if (track && track.coverUrl) {
      if (backdropImage.getAttribute('src') !== track.coverUrl) backdropImage.src = track.coverUrl;
      backdrop.classList.add('is-visible');
      backdropImage.onerror = () => {
        if (page.dataset.radioAtmosphereKey === key) backdrop.classList.remove('is-visible');
      };
    } else {
      backdropImage.removeAttribute('src');
      backdrop.classList.remove('is-visible');
      backdropImage.onerror = null;
    }
  }
  let hash = 0;
  for (const char of key) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  const fallback = `hsl(${hash % 360} 74% 66%)`;
  page.style.setProperty('--radio-track-tint', fallback);
  page.style.setProperty('--radio-spin-duration', `${10 + hash % 11}s`);
  if (!track || !track.coverUrl) return;
  const image = new Image();
  image.onload = () => {
    if (page.dataset.radioAtmosphereKey !== key) return;
    try {
      const canvas = document.createElement('canvas'), context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context) return;
      canvas.width = canvas.height = 12;
      context.drawImage(image, 0, 0, 12, 12);
      const pixels = context.getImageData(0, 0, 12, 12).data;
      let red = 0, green = 0, blue = 0, count = 0;
      for (let index = 0; index < pixels.length; index += 4) {
        const brightness = (pixels[index] + pixels[index + 1] + pixels[index + 2]) / 3;
        if (pixels[index + 3] < 96 || brightness < 30 || brightness > 235) continue;
        red += pixels[index]; green += pixels[index + 1]; blue += pixels[index + 2]; count++;
      }
      if (count) page.style.setProperty('--radio-track-tint',
        `rgb(${Math.round(red / count)} ${Math.round(green / count)} ${Math.round(blue / count)})`);
    } catch { /* Cross-origin or unreadable covers keep the deterministic fallback tint. */ }
  };
  image.src = track.coverUrl;
}
const radioAtmoFx = { raf: 0, mood: '', resizeBound: false };
function initRadioAtmosphereFx(mood) {
  if (radioAtmoFx.raf) { cancelAnimationFrame(radioAtmoFx.raf); radioAtmoFx.raf = 0; }
  const canvas = document.getElementById('radioAtmosphereCanvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const m = String(mood || 'auto');
  radioAtmoFx.mood = m;
  if (m === 'auto') {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    return;
  }
  const resize = () => {
    const rect = canvas.parentElement ? canvas.parentElement.getBoundingClientRect() : { width: window.innerWidth, height: 600 };
    const w = Math.max(320, Math.round(rect.width || window.innerWidth));
    const h = Math.max(420, Math.min(920, Math.round(window.innerHeight * 0.85)));
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
  };
  resize();
  if (!radioAtmoFx.resizeBound) {
    radioAtmoFx.resizeBound = true;
    addEventListener('resize', () => { if (document.getElementById('radioAtmosphereCanvas')) resize(); }, { passive: true });
  }
  const hasFireworks = m === 'ny2027' || m === 'victory';
  const palettes = {
    ny2027: ['#fbbf24', '#38bdf8', '#f472b6', '#34d399', '#fde68a', '#ffffff'],
    victory: ['#ef4444', '#fbbf24', '#f97316', '#fde047', '#ffffff'],
    holiday: ['#bae6fd', '#e0f2fe', '#ffffff', '#7dd3fc'],
    halloween: ['#f97316', '#a855f7', '#fbbf24', '#c084fc'],
    love: ['#fb7185', '#f472b6', '#fda4af', '#fef08a'],
    party: ['#22d3ee', '#e879f9', '#818cf8', '#f43f5e'],
    lofi: ['#a78bfa', '#818cf8', '#fde68a', '#c4b5fd'],
    drive: ['#fbbf24', '#38bdf8', '#fb923c', '#ffffff'],
    chill: ['#2dd4bf', '#38bdf8', '#a5f3fc', '#99f6e4']
  };
  const colors = palettes[m] || palettes.holiday;
  const pick = () => colors[Math.floor(Math.random() * colors.length)];
  const particles = [];
  const rockets = [];
  const ambientCount = m === 'holiday' ? 75 : m === 'ny2027' ? 45 : 38;
  const ambient = Array.from({ length: ambientCount }, () => ({
    x: Math.random() * canvas.width,
    y: Math.random() * canvas.height,
    r: 1.2 + Math.random() * (m === 'love' || m === 'chill' ? 3.2 : 2.2),
    vx: (Math.random() - 0.5) * (m === 'drive' ? 1.8 : 0.6),
    vy: (m === 'holiday' || m === 'ny2027') ? (0.45 + Math.random() * 1.1) : (-0.25 - Math.random() * 0.65),
    a: 0.25 + Math.random() * 0.6,
    c: pick(),
    ph: Math.random() * Math.PI * 2
  }));
  let nextRocketAt = 0;
  const burst = (x, y, col) => {
    const count = 34 + Math.floor(Math.random() * 22);
    for (let i = 0; i < count; i++) {
      const ang = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.18;
      const spd = 1.4 + Math.random() * 3.8;
      particles.push({
        x, y, vx: Math.cos(ang) * spd, vy: Math.sin(ang) * spd,
        life: 1, decay: 0.012 + Math.random() * 0.012,
        c: Math.random() < 0.3 ? pick() : col, r: 1.6 + Math.random() * 2.1
      });
    }
  };
  const step = now => {
    if (!canvas.isConnected || radioAtmoFx.mood !== m) { radioAtmoFx.raf = 0; return; }
    if (document.hidden) { radioAtmoFx.raf = requestAnimationFrame(step); return; }
    const w = canvas.width, h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    for (const p of ambient) {
      p.ph += 0.03;
      p.x += p.vx + Math.sin(p.ph) * 0.35;
      p.y += p.vy;
      if (p.y > h + 10) { p.y = -8; p.x = Math.random() * w; }
      if (p.y < -10) { p.y = h + 8; p.x = Math.random() * w; }
      if (p.x > w + 10) p.x = -8;
      if (p.x < -10) p.x = w + 8;
      ctx.save();
      ctx.globalAlpha = p.a * (0.65 + 0.35 * Math.sin(p.ph));
      ctx.fillStyle = p.c;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    if (hasFireworks) {
      if (now >= nextRocketAt && rockets.length < 4) {
        nextRocketAt = now + 700 + Math.random() * 1100;
        rockets.push({
          x: w * (0.14 + Math.random() * 0.72),
          y: h * 0.88,
          vx: (Math.random() - 0.5) * 1.4,
          vy: -(5.6 + Math.random() * 3.2),
          targetY: h * (0.14 + Math.random() * 0.34),
          c: pick()
        });
      }
      for (let i = rockets.length - 1; i >= 0; i--) {
        const rk = rockets[i];
        rk.x += rk.vx; rk.y += rk.vy; rk.vy += 0.06;
        ctx.save();
        ctx.fillStyle = rk.c;
        ctx.shadowBlur = 10; ctx.shadowColor = rk.c;
        ctx.beginPath(); ctx.arc(rk.x, rk.y, 2.4, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
        if (rk.y <= rk.targetY || rk.vy >= -0.4) {
          burst(rk.x, rk.y, rk.c);
          rockets.splice(i, 1);
        }
      }
      for (let i = particles.length - 1; i >= 0; i--) {
        const pt = particles[i];
        pt.x += pt.vx; pt.y += pt.vy; pt.vy += 0.045; pt.vx *= 0.986;
        pt.life -= pt.decay;
        if (pt.life <= 0) { particles.splice(i, 1); continue; }
        ctx.save();
        ctx.globalAlpha = pt.life;
        ctx.fillStyle = pt.c;
        ctx.shadowBlur = 8; ctx.shadowColor = pt.c;
        ctx.beginPath(); ctx.arc(pt.x, pt.y, pt.r * pt.life, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
      }
    }
    radioAtmoFx.raf = requestAnimationFrame(step);
  };
  radioAtmoFx.raf = requestAnimationFrame(step);
}
function updateRadioHeroState(state) {
  const track = state && state.active ? state.track : null;
  const advertisement = !!(track && state.mode === 'advertisement');
  setRadioTrackAtmosphere(track, state);
  const pageEl = $('.radio-page');
  if (pageEl && state) {
    const nextMood = state.mood || (state.winterVibe ? 'holiday' : 'auto');
    if (pageEl.dataset.radioMood !== nextMood) {
      pageEl.dataset.radioMood = nextMood;
      initRadioAtmosphereFx(nextMood);
    }
  }
  const ident = !!(track && (String(track.id).startsWith('podolsk-radio-ident-') || String(track.id).startsWith('podolsk-radio-winter-')));
  const currentLabel = $('#radioCurrentLabel');
  const currentTitle = $('#radioCurrentTitle');
  const currentDetail = $('#radioCurrentDetail');
  const currentSymbol = $('#radioCurrentSymbol');
  const currentDot = $('#radioCurrentDot');
  const currentCard = $('#radioCurrentCard');
  const nextLabel = $('#radioNextLabel');
  const nextTitle = $('#radioNextTitle');
  const nextDetail = $('#radioNextDetail');
  const nextSymbol = $('#radioNextSymbol');
  const livePill = $('#radioLivePill');
  const stage = $('#radioStage');
  if (currentCard) {
    currentCard.classList.toggle('is-playing', !!track);
    currentCard.classList.toggle('is-advertisement', advertisement);
    currentCard.classList.toggle('is-jingle', ident);
  }
  if (currentLabel) currentLabel.textContent = advertisement ? 'РЕКЛАМА В ЭФИРЕ'
    : track ? ident ? 'СЕЙЧАС ДЖИНГЛ' : 'СЕЙЧАС В ЭФИРЕ' : 'ЭФИР ГОТОВИТСЯ';
  if (currentTitle) {
    const trackKey = track ? `${track.id}:${state.startedAt}` : 'idle';
    if (currentTitle.dataset.radioTrackKey !== trackKey) {
      currentTitle.dataset.radioTrackKey = trackKey;
      currentTitle.classList.remove('radio-track-reveal');
      currentTitle.offsetWidth;
      currentTitle.classList.add('radio-track-reveal');
    }
    currentTitle.textContent = track ? track.title : 'Ожидаем трек';
  }
  if (currentDetail) currentDetail.textContent = advertisement ? 'Рекламный ролик · тихая музыкальная подложка'
    : ident ? 'Заставка перед композицией' : track ? track.artist || 'Авто-Диджей' : 'Авто-Диджей';
  if (currentSymbol) currentSymbol.innerHTML = radioIcon(advertisement ? 'megaphone' : ident ? 'spark' : 'signal');
  if (currentDot) currentDot.classList.toggle('is-live', !!track);
  if (nextLabel) nextLabel.textContent = advertisement ? 'ПОСЛЕ РЕКЛАМЫ' : 'ПОСЛЕ ДЖИНГЛА';
  if (nextTitle) nextTitle.textContent = state && state.upNextTrack ? state.upNextTrack.title
    : advertisement ? 'Очередь продолжится после ролика' : 'Пока нет трека в очереди';
  if (nextDetail) nextDetail.textContent = state && state.upNextTrack
    ? state.upNextSource === 'resume' ? 'Трек продолжится с места остановки'
      : state.upNextSource === 'request' ? `Заявка от ${state.upNextRequestedBy || 'игрока'}`
        : state.upNextSource === 'manual' ? 'Выбран ведущим радио' : 'Выбран авто-диджеем'
    : advertisement ? 'Эфир автоматически вернётся к музыке' : 'Следующая композиция появится здесь';
  if (nextSymbol) nextSymbol.innerHTML = radioIcon(advertisement ? 'history' : 'playlist');
  const winterActive = !!(state && state.winterVibe);
  const radioPage = $('.radio-page', content);
  if (radioPage) radioPage.classList.toggle('is-winter-vibe', winterActive);
  const heroEyebrow = $('#radioHeroEyebrow');
  if (heroEyebrow) heroEyebrow.innerHTML = `${radioIcon('signal')} ${winterActive ? 'PODOLSK RP <i></i> ❄ ЗИМНИЙ ВАЙБ' : 'PODOLSK RP <i></i> RADIO'}`;
  const heroTitle = $('#radioHeroTitle');
  if (heroTitle) heroTitle.innerHTML = winterActive ? 'Зимний вайб.<br><em>Новогодний эфир.</em>' : 'Твоя волна.<br><em>Твой Подольск.</em>';
  const heroSubtitle = $('#radioHeroSubtitle');
  if (heroSubtitle) heroSubtitle.textContent = winterActive
    ? 'Праздничный музыкальный блок с особыми джинглами и зимней атмосферой города.'
    : 'Выбирай трек, добавляй в избранное и лови настроение города — музыка сама попадёт в эфир.';
  const stageCaption = $('#radioStageCaption');
  if (stageCaption) stageCaption.innerHTML = winterActive
    ? '<b>ЗИМНИЙ ВАЙБ</b><small>PODOLSK · NEW YEAR</small>'
    : '<b>PODOLSK</b><small>RADIO · ON AIR</small>';
  if (livePill) {
    livePill.classList.toggle('is-live', !!track);
    livePill.lastChild.textContent = advertisement ? 'РЕКЛАМА В ЭФИРЕ' : winterActive && track ? '❄ ЗИМНИЙ ВАЙБ В ЭФИРЕ' : track ? 'СЕЙЧАС В ЭФИРЕ' : 'ЭФИР ГОТОВИТСЯ';
  }
  if (stage) stage.classList.toggle('is-playing', !!track);
  const adButton = $('[data-radio-ad-play]', content);
  if (adButton) {
    adButton.disabled = DEMO || advertisement || radioLiveUi.advertisementBusy;
    adButton.innerHTML = `${radioIcon(advertisement ? 'signal' : 'megaphone')} ${advertisement ? 'Реклама звучит в эфире' : 'Включить сейчас'}`;
  }
  const winterCard = $('.radio-winter-card', content);
  if (winterCard) winterCard.classList.toggle('is-active', winterActive);
  const winterBadge = $('#radioWinterBadge');
  if (winterBadge) winterBadge.textContent = winterActive ? 'В ЭФИРЕ' : 'ВЫКЛЮЧЕН';
  const winterBtn = $('[data-radio-winter-toggle]', content);
  if (winterBtn) {
    winterBtn.disabled = DEMO || !!radioLiveUi.winterBusy;
    winterBtn.innerHTML = `${radioIcon('spark')} ${winterActive ? 'Завершить «Зимний вайб»' : 'Включить «Зимний вайб»'}`;
  }
  const orderPanel = $('.radio-order-panel', content);
  if (orderPanel) orderPanel.classList.toggle('is-winter-locked', winterActive);
  const orderLock = $('#radioWinterOrderLock');
  if (orderLock) orderLock.classList.toggle('hidden', !winterActive);
  if (orderPanel) {
    const hint = $('#radioRequestCooldownHint');
    const inCooldown = !!(hint && hint.dataset.radioCooldownUntil && Number(hint.dataset.radioCooldownUntil) > Date.now());
    $$('[data-radio-request]', orderPanel).forEach(btn => {
      const queued = !!btn.closest('.radio-order-row')?.classList.contains('is-queued');
      btn.disabled = winterActive || queued || inCooldown;
    });
  }
}
function requestRadioAutoSkip(reason, key) {
  if (DEMO || radioPlayerUi.skipRequestedKey === key) return;
  const state = radioPlayerUi.state;
  if (!state || !state.track) return;
  radioPlayerUi.skipRequestedKey = key;
  api('POST', '/radio/player/skip', { trackId: state.track.id, startedAt: state.startedAt,
    reason, listenerId: getRadioListenerId() }).then(result => {
      toast(`«${result.skipped}» пропущен: ${result.reason}`, 'info');
      refreshRadioPlayer();
    }).catch(error => {
      if (error.status !== 429 && error.status !== 409 && error.status !== 403) {
        console.warn('Не удалось проверить проблему воспроизведения:', error.message);
      }
      if (error.status === 409) refreshRadioPlayer();
    });
}
function monitorRadioPlayback(audio, eventType = 'check') {
  const state = radioPlayerUi.state, track = state && state.active && state.track;
  if (!track || !audio || audio.dataset.trackId !== track.id
    || Number(audio.dataset.radioStartedAt) !== Number(state.startedAt)
    || !radioPlaybackEnabled || !radioAutoPlayAllowed() || radioPlayerUi.playbackBlocked || audio.ended) return;
  const key = `${track.id}:${state.startedAt}`;
  const now = Date.now();
  if (radioPlayerUi.watchdogKey !== key) {
    radioPlayerUi.watchdogKey = key;
    radioPlayerUi.watchdogLastTime = Number(audio.currentTime) || 0;
    radioPlayerUi.watchdogLastProgressAt = now;
    radioPlayerUi.watchdogWaitingAt = 0;
  }
  const hasError = eventType === 'error' || !!audio.error;
  if (hasError) {
    const trackAgeMs = Number(state.positionMs || 0) + Math.max(0, now - Number(state.serverTime || now));
    if (trackAgeMs >= 12000) requestRadioAutoSkip('error', key);
    return;
  }
  if (audio.paused) return;
  if (eventType === 'playing') {
    radioPlayerUi.watchdogLastProgressAt = now;
    radioPlayerUi.watchdogWaitingAt = 0;
  } else if (eventType === 'waiting' || eventType === 'stalled') {
    if (!radioPlayerUi.watchdogWaitingAt) radioPlayerUi.watchdogWaitingAt = now;
  }
  const currentTime = Number(audio.currentTime) || 0;
  if (currentTime > radioPlayerUi.watchdogLastTime + .2) {
    radioPlayerUi.watchdogLastProgressAt = now;
    radioPlayerUi.watchdogWaitingAt = 0;
    radioPlayerUi.watchdogLastTime = currentTime;
  }
  const stalledSince = radioPlayerUi.watchdogWaitingAt || radioPlayerUi.watchdogLastProgressAt;
  if (now - stalledSince >= 15000) requestRadioAutoSkip('stalled', key);
}
function renderRadioHistory(history) {
  const list = $('#radioHistoryList');
  if (!list) return;
  const items = Array.isArray(history) ? history : [];
  const key = items.map(item => item.id).join(',');
  if (key === radioPlayerUi.historyKey) return;
  radioPlayerUi.historyKey = key;
  list.innerHTML = items.length ? items.map(item => {
    const playedAt = Number(item.playedAt), date = new Date(playedAt);
    const time = Number.isFinite(playedAt) ? date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '';
    const datetime = Number.isFinite(playedAt) ? date.toISOString() : '';
    return `<article class="radio-history-row">
      <div class="radio-history-art" aria-hidden="true">${item.coverUrl ? `<img src="${esc(item.coverUrl)}" alt="" loading="lazy">` : '<svg viewBox="0 0 24 24"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>'}</div>
      <div class="radio-history-info"><strong>${esc(item.title)}</strong><span>${esc(item.artist || 'Радио Подольска')}</span></div>
      <time ${datetime ? `datetime="${datetime}"` : ''}>${time}</time>
    </article>`;
  }).join('') : emptyBox('Эфир только начинается', 'Здесь появятся уже прозвучавшие композиции.');
}
let radioGreetingToastTimer = 0, lastSeenGreetingId = '';
try { lastSeenGreetingId = sessionStorage.getItem('prpLastGreetingId') || ''; } catch {}
function showRadioGreetingToast(g) {
  if (!g || !g.id) return;
  lastSeenGreetingId = g.id;
  try { sessionStorage.setItem('prpLastGreetingId', g.id); } catch {}
  let box = document.getElementById('radioGreetingToast');
  if (!box) {
    box = document.createElement('div');
    box.id = 'radioGreetingToast';
    box.className = 'radio-greeting-toast hidden';
    box.setAttribute('role', 'status');
    box.setAttribute('aria-live', 'polite');
    document.body.appendChild(box);
  }
  const toHtml = g.to ? ` <span class="rgt-arrow">→</span> <span class="rgt-to">${esc(g.to)}</span>` : '';
  box.innerHTML = `<div class="rgt-glow" aria-hidden="true"></div>
    <div class="rgt-ico" aria-hidden="true"><span class="material-symbols-outlined">celebration</span></div>
    <div class="rgt-body">
      <div class="rgt-top"><span class="rgt-badge">ПРИВЕТ В ЭФИРЕ</span><span class="rgt-who"><b>${esc(g.authorName || 'Слушатель')}</b>${toHtml}</span></div>
      <p class="rgt-text">${esc(g.text || '')}</p>
    </div>
    <button type="button" class="rgt-close" aria-label="Закрыть">×</button>
    <div class="rgt-bar" aria-hidden="true"></div>`;
  const closeBtn = box.querySelector('.rgt-close');
  const hide = () => {
    clearTimeout(radioGreetingToastTimer);
    box.classList.remove('show');
    setTimeout(() => { if (!box.classList.contains('show')) box.classList.add('hidden'); }, 260);
  };
  if (closeBtn) closeBtn.onclick = hide;
  box.classList.remove('hidden', 'show');
  void box.offsetWidth;
  box.classList.add('show');
  clearTimeout(radioGreetingToastTimer);
  radioGreetingToastTimer = setTimeout(hide, 3500);
}
let radioAnnounceToastTimer = 0, lastSeenAnnounceId = '', lastSeenSoundboardId = '';
try {
  lastSeenAnnounceId = sessionStorage.getItem('prpLastAnnounceId') || '';
  lastSeenSoundboardId = sessionStorage.getItem('prpLastSoundboardId') || '';
} catch {}
function showRadioAnnouncementToast(a) {
  if (!a || !a.id) return;
  lastSeenAnnounceId = a.id;
  try { sessionStorage.setItem('prpLastAnnounceId', a.id); } catch {}
  let box = document.getElementById('radioAnnounceToast');
  if (!box) {
    box = document.createElement('div');
    box.id = 'radioAnnounceToast';
    box.className = 'radio-announce-toast hidden';
    box.setAttribute('role', 'alert');
    document.body.appendChild(box);
  }
  box.innerHTML = `<div class="rat-ico" aria-hidden="true">${radioIcon('megaphone')}</div>
    <div class="rat-body">
      <div class="rat-top"><span class="rat-badge">ВАЖНОЕ ОБЪЯВЛЕНИЕ</span><span class="rat-by">${esc(a.authorName || 'Ведущий')}</span></div>
      <p class="rat-text">${esc(a.text || '')}</p>
    </div>
    <button type="button" class="rat-close" aria-label="Закрыть">×</button>`;
  const hide = () => {
    clearTimeout(radioAnnounceToastTimer);
    box.classList.remove('show');
    setTimeout(() => { if (!box.classList.contains('show')) box.classList.add('hidden'); }, 260);
  };
  const closeBtn = box.querySelector('.rat-close');
  if (closeBtn) closeBtn.onclick = hide;
  box.classList.remove('hidden', 'show');
  void box.offsetWidth;
  box.classList.add('show');
  clearTimeout(radioAnnounceToastTimer);
  radioAnnounceToastTimer = setTimeout(hide, 6500);
}
const radioAudioFx = { ctx: null, analyser: null, source: null, raf: 0 };
function ensureRadioAudioCtx() {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  if (!radioAudioFx.ctx) radioAudioFx.ctx = new Ctx();
  if (radioAudioFx.ctx.state === 'suspended') radioAudioFx.ctx.resume().catch(() => {});
  return radioAudioFx.ctx;
}
function playRadioSoundboardEffect(effect) {
  const ctx = ensureRadioAudioCtx();
  if (!ctx) return;
  const now = ctx.currentTime;
  const vol = Math.max(0.08, Math.min(0.6, (Number(radioPlayerUi.localVolume) || 0.7) * 0.45));
  const tone = (freq, start, dur, type = 'sine', gainVal = vol) => {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, start);
    g.gain.setValueAtTime(0.001, start);
    g.gain.exponentialRampToValueAtTime(gainVal, start + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0008, start + dur);
    osc.connect(g); g.connect(ctx.destination);
    osc.start(start); osc.stop(start + dur + 0.02);
  };
  if (effect === 'jingle') {
    [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => tone(f, now + i * 0.09, 0.36, 'triangle', vol));
  } else if (effect === 'transition') {
    const osc = ctx.createOscillator(), g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(220, now);
    osc.frequency.exponentialRampToValueAtTime(880, now + 0.35);
    g.gain.setValueAtTime(0.001, now);
    g.gain.exponentialRampToValueAtTime(vol, now + 0.06);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.42);
    osc.connect(g); g.connect(ctx.destination);
    osc.start(now); osc.stop(now + 0.45);
  } else if (effect === 'drum') {
    [130, 110, 95, 160].forEach((f, i) => tone(f, now + i * 0.11, 0.14, 'square', vol * 0.55));
  } else if (effect === 'alert') {
    tone(880, now, 0.18, 'triangle', vol);
    tone(1174.66, now + 0.18, 0.32, 'triangle', vol);
  } else if (effect === 'applause') {
    const len = Math.floor(ctx.sampleRate * 0.75);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * Math.sin((i / len) * Math.PI);
    const src = ctx.createBufferSource();
    const filter = ctx.createBiquadFilter();
    const g = ctx.createGain();
    filter.type = 'bandpass'; filter.frequency.value = 1400;
    g.gain.setValueAtTime(vol * 0.65, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.75);
    src.buffer = buf; src.connect(filter); filter.connect(g); g.connect(ctx.destination);
    src.start(now);
  }
}
function formatRadioClock(ms) {
  const totalSec = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
}
function updateRadioTrackProgress() {
  const state = radioPlayerUi.state;
  const track = state && state.active ? state.track : null;
  const shared = document.getElementById('radioSharedAudio');
  const next = document.getElementById('radioNextAudio');
  const fade = radioPlayerUi.fade;
  const candidates = [fade && fade.outgoing, fade && fade.incoming, shared, next].filter(Boolean);
  const audio = track ? (candidates.find(el => el.dataset && el.dataset.trackId === track.id) || shared) : shared;
  const fill = document.getElementById('radioProgressFill');
  const thumb = document.getElementById('radioProgressThumb');
  const elapsedEl = document.getElementById('radioTimeElapsed');
  const totalEl = document.getElementById('radioTimeTotal');
  const footerFill = document.getElementById('radioFooterProgressFill');
  if (!track) {
    if (fill) fill.style.width = '0%';
    if (thumb) thumb.style.left = '0%';
    if (footerFill) footerFill.style.width = '0%';
    if (elapsedEl) elapsedEl.textContent = '0:00';
    if (totalEl) totalEl.textContent = '--:--';
    return;
  }
  const audioDurMs = audio && audio.dataset && audio.dataset.trackId === track.id && Number.isFinite(audio.duration) && audio.duration > 0
    ? Math.round(audio.duration * 1000) : 0;
  const durationMs = Math.max(Number(track.durationMs) || 0, audioDurMs);
  const transitionSpanMs = state.nextTrack && state.transitionAt && state.startedAt && Number(state.transitionAt) > Number(state.startedAt)
    ? Math.max(1000, Number(state.transitionAt) - Number(state.startedAt))
    : (state.nextTrack && Number(state.crossfadeMs) > 0 && durationMs > Number(state.crossfadeMs)
      ? Math.max(1000, durationMs - Number(state.crossfadeMs))
      : durationMs);
  const effectiveDurationMs = durationMs > 0 ? Math.min(durationMs, transitionSpanMs || durationMs) : 0;
  let elapsedMs = 0;
  const isTrackEnded = !!(audio && audio.dataset && audio.dataset.trackId === track.id && audio.ended);
  if (isTrackEnded && durationMs > 0) {
    elapsedMs = durationMs;
  } else if (audio && !audio.paused && !audio.ended && Number.isFinite(audio.currentTime) && audio.currentTime > 0 && audio.dataset.trackId === track.id) {
    elapsedMs = Math.round(audio.currentTime * 1000);
  } else {
    const basePos = Math.max(0, Number(state.positionMs) || 0);
    const drift = radioPlayerUi.syncedAt ? Math.max(0, Date.now() - radioPlayerUi.syncedAt) : 0;
    elapsedMs = basePos + drift;
  }
  if (durationMs > 0) elapsedMs = Math.min(durationMs, Math.max(0, elapsedMs));
  const pct = effectiveDurationMs > 0 ? Math.min(100, Math.max(0, (elapsedMs / effectiveDurationMs) * 100)) : 0;
  const shownElapsedMs = (pct >= 99.8 || isTrackEnded) && durationMs > 0 ? durationMs : elapsedMs;
  if (fill) fill.style.width = pct.toFixed(2) + '%';
  if (thumb) thumb.style.left = pct.toFixed(2) + '%';
  if (footerFill) footerFill.style.width = pct.toFixed(2) + '%';
  if (elapsedEl) elapsedEl.textContent = formatRadioClock(shownElapsedMs);
  if (totalEl) totalEl.textContent = durationMs > 0 ? formatRadioClock(durationMs) : 'LIVE';
}
function startRadioProgressLoop() {
  if (radioPlayerUi.progressTimer) clearInterval(radioPlayerUi.progressTimer);
  updateRadioTrackProgress();
  radioPlayerUi.progressTimer = setInterval(() => {
    if (!document.hidden) updateRadioTrackProgress();
  }, 250);
}
function initRadioVisualizer() {
  const canvas = document.getElementById('radioVisualizerCanvas');
  const audio = document.getElementById('radioSharedAudio');
  if (!canvas || !audio) return;
  if (radioAudioFx.raf) cancelAnimationFrame(radioAudioFx.raf);
  const ctx2d = canvas.getContext('2d');
  if (!ctx2d) return;
  if (!radioAudioFx.analyser && !audio.crossOrigin) {
    try {
      const actx = ensureRadioAudioCtx();
      if (actx && !radioAudioFx.source) {
        radioAudioFx.source = actx.createMediaElementSource(audio);
        radioAudioFx.analyser = actx.createAnalyser();
        radioAudioFx.analyser.fftSize = 128;
        radioAudioFx.analyser.smoothingTimeConstant = 0.78;
        radioAudioFx.source.connect(radioAudioFx.analyser);
        radioAudioFx.analyser.connect(actx.destination);
      }
    } catch {}
  }
  const bins = new Uint8Array(radioAudioFx.analyser ? radioAudioFx.analyser.frequencyBinCount : 64);
  let phase = 0;
  const draw = () => {
    const c = document.getElementById('radioVisualizerCanvas');
    if (!c) { radioAudioFx.raf = 0; return; }
    radioAudioFx.raf = requestAnimationFrame(draw);
    if (document.hidden) return;
    const rectW = Math.max(240, Math.round(c.clientWidth || 420));
    if (c.width !== rectW) c.width = rectW;
    const w = c.width, h = c.height;
    ctx2d.clearRect(0, 0, w, h);
    const playing = !audio.paused && !audio.ended && !!(radioPlayerUi.state && radioPlayerUi.state.active);
    let hasData = false;
    if (playing && radioAudioFx.analyser) {
      radioAudioFx.analyser.getByteFrequencyData(bins);
      for (let i = 0; i < bins.length; i++) if (bins[i] > 2) { hasData = true; break; }
    }
    phase += playing ? 0.085 : 0.028;
    const count = Math.max(30, Math.min(54, Math.floor(w / 10)));
    const gap = 3.5;
    const barW = Math.max(3, (w - gap * (count - 1)) / count);
    const activeBins = Math.min(18, bins.length);
    const mid = (count - 1) / 2;
    for (let i = 0; i < count; i++) {
      const dist = Math.abs(i - mid) / Math.max(1, mid);
      const env = 1 - dist * 0.42;
      let norm = (0.14 + 0.1 * Math.sin(phase + i * 0.38)) * env;
      if (hasData) {
        const binIdx = Math.min(activeBins - 1, Math.floor(Math.pow(dist, 0.85) * (activeBins - 1)));
        const raw = (bins[binIdx] / 255) * (0.75 + 0.35 * (1 - dist));
        const floorWave = (0.12 + 0.07 * Math.abs(Math.sin(phase * 1.2 + i * 0.34))) * env;
        norm = Math.max(floorWave, Math.min(1, raw));
      } else if (playing) {
        norm = Math.max(0.15, (0.34 + 0.56 * Math.abs(Math.sin(phase * 1.35 + i * 0.44) * Math.cos(phase * 0.68 + dist * 2.2))) * env);
      }
      const bh = Math.max(4, Math.round(norm * (h - 6)));
      const x = i * (barW + gap);
      const y = h - bh;
      const pageStyle = getComputedStyle(document.querySelector('.radio-page') || document.documentElement);
      const eqA = pageStyle.getPropertyValue('--eq-a').trim() || '#38bdf8';
      const eqB = pageStyle.getPropertyValue('--eq-b').trim() || '#818cf8';
      const eqC = pageStyle.getPropertyValue('--eq-c').trim() || 'rgba(192,132,252,.55)';
      const grad = ctx2d.createLinearGradient(0, y, 0, h);
      grad.addColorStop(0, eqA);
      grad.addColorStop(0.55, eqB);
      grad.addColorStop(1, eqC);
      ctx2d.fillStyle = grad;
      ctx2d.beginPath();
      if (ctx2d.roundRect) ctx2d.roundRect(x, y, barW, bh, 3);
      else ctx2d.rect(x, y, barW, bh);
      ctx2d.fill();
    }
  };
  draw();
  startRadioProgressLoop();
}
function applyRadioPlayerState(state) {
  const audio = $('#radioSharedAudio');
  const title = $('#radioNowPlaying');
  const cover = $('#radioNowPlayingCover');
  const enable = $('#radioEnableSound');
  if (state && state.latestGreeting && state.latestGreeting.id && state.latestGreeting.id !== lastSeenGreetingId) {
    const ts = Number(state.latestGreeting.reviewedAt || state.latestGreeting.createdAt || 0);
    if (!ts || Date.now() - ts < 180000) showRadioGreetingToast(state.latestGreeting);
  }
  if (state && state.latestAnnouncement && state.latestAnnouncement.id && state.latestAnnouncement.id !== lastSeenAnnounceId) {
    lastSeenAnnounceId = state.latestAnnouncement.id;
    showRadioAnnouncementToast(state.latestAnnouncement);
  }
  if (state && state.latestSoundboard && state.latestSoundboard.id && state.latestSoundboard.id !== lastSeenSoundboardId) {
    lastSeenSoundboardId = state.latestSoundboard.id;
    try { sessionStorage.setItem('prpLastSoundboardId', state.latestSoundboard.id); } catch {}
    if (radioPlaybackEnabled) playRadioSoundboardEffect(state.latestSoundboard.effect);
  }
  const page = $('.radio-page');
  if (page && state && state.mood) {
    if (page.dataset.radioMood !== state.mood) {
      page.dataset.radioMood = state.mood;
      initRadioAtmosphereFx(state.mood);
    }
    const heroMoodBadge = $('#radioHeroMoodBadge');
    if (heroMoodBadge) {
      const mLabels = {
        auto: '✨ Авто-режим', ny2027: '🎆 Новый год 2027', holiday: '❄ Зимний вайб',
        victory: '🎖 9 Мая · Салют', halloween: '🎃 Хэллоуин', love: '💖 Романтика',
        party: '🔥 Клубный сет', lofi: '🌙 Ночной лоу-фай', drive: '⚡ Утренний драйв', chill: '🎧 Спокойный вечер'
      };
      heroMoodBadge.textContent = mLabels[state.mood] || mLabels.auto;
    }
  }
  if (!audio || !title) return;
  const previousTrack = radioPlayerUi.state && radioPlayerUi.state.track;
  radioPlayerUi.state = state;
  radioPlayerUi.syncedAt = Date.now();
  updateRadioTrackProgress();
  const volume = Number(state.volume);
  if (Number.isFinite(volume)) {
    const slider = $('#radioGlobalVolume');
    if (!radioPlayerUi.volumeEditing && !radioPlayerUi.volumeSaving) {
      radioPlayerUi.volume = Math.max(0, Math.min(1, volume));
    }
    if (slider && !radioPlayerUi.volumeEditing && !radioPlayerUi.volumeSaving) {
      slider.value = String(Math.round(radioPlayerUi.volume * 100));
    }
    const value = $('#radioVolumeValue');
    if (value) value.textContent = Math.round(radioPlayerUi.volume * 100) + '%';
    applyRadioMusicVolume();
  }
  const localSlider = $('#radioLocalVolume');
  if (localSlider && document.activeElement !== localSlider) localSlider.value = String(Math.round(radioPlayerUi.localVolume * 100));
  const localValue = $('#radioLocalVolumeValue');
  if (localValue) localValue.textContent = Math.round(radioPlayerUi.localVolume * 100) + '%';
  updateRadioListenerCount(state.listenerCount);
  const footer = $('#radioFooterInfo');
  if (footer) footer.classList.toggle('is-playing', !!state.active);
  updateRadioOnAirBadge();
  updateRadioHeroState(state);
  if (!state.active || !state.track) {
    title.textContent = 'Ожидаем следующий трек';
    setRadioStageCover(null);
    if (cover) { cover.removeAttribute('src'); cover.classList.add('hidden'); }
    clearTimeout(radioPlayerUi.crossfadeTimer);
    radioPlayerUi.crossfadeTimer = 0;
    clearTimeout(radioPlayerUi.trackEndTimer);
    radioPlayerUi.trackEndTimer = 0;
    if (radioPlayerUi.crossfadeFrame) cancelAnimationFrame(radioPlayerUi.crossfadeFrame);
    if (radioPlayerUi.fade) {
      radioPlayerUi.fade.outgoing.pause();
      radioPlayerUi.fade.incoming.pause();
      radioPlayerUi.fade = null;
      radioPlayerUi.crossfadeFrame = 0;
    }
    audio.pause();
    audio.removeAttribute('src');
    radioPlayerUi.trackId = '';
    delete audio.dataset.trackId;
    delete audio.dataset.radioStartedAt;
    clearRadioNextAudio();
    renderRadioHistory(state.history || []);
    if (enable) enable.classList.add('hidden');
    return;
  }
  const track = state.track;
  const announcementTransition = isRadioAnnouncementTrack(previousTrack) || isRadioAnnouncementTrack(track);
  if (announcementTransition) {
    if (radioPlayerUi.crossfadeFrame) cancelAnimationFrame(radioPlayerUi.crossfadeFrame);
    radioPlayerUi.crossfadeFrame = 0;
    if (radioPlayerUi.fade) {
      radioPlayerUi.fade.outgoing.pause();
      radioPlayerUi.fade.incoming.pause();
      radioPlayerUi.fade = null;
    }
    clearRadioNextAudio();
  }
  title.textContent = track.title;
  setRadioStageCover(track);
  if (cover) {
    if (track.coverUrl) { cover.src = track.coverUrl; cover.classList.remove('hidden'); }
    else { cover.removeAttribute('src'); cover.classList.add('hidden'); }
  }
  if (!radioAutoPlayAllowed()) {
    stopLocalRadioPlayback();
    if (enable) enable.classList.add('hidden');
    renderRadioHistory(state.history || []);
    return;
  }
  const activeFade = radioPlayerUi.fade;
  if (activeFade) {
    if (activeFade.incoming.dataset.trackId === track.id) {
      if (activeFade.progress >= 1) finishRadioCrossfade(activeFade);
      else {
        renderRadioHistory(state.history || []);
        updateRadioOnAirBadge();
        updateRadioHeroState(state);
        return;
      }
    } else if (!activeFade.single && activeFade.outgoing.dataset.trackId === track.id) {
      renderRadioHistory(state.history || []);
      updateRadioOnAirBadge();
      updateRadioHeroState(state);
      return;
    }
  }
  const isNewPlayback = audio.dataset.trackId !== track.id || Number(audio.dataset.radioStartedAt) !== Number(state.startedAt);
  if (isNewPlayback) {
    clearTimeout(radioPlayerUi.endRetryTimer);
    radioPlayerUi.endRetryTimer = 0;
    clearTimeout(radioPlayerUi.crossfadeTimer);
    radioPlayerUi.crossfadeTimer = 0;
    if (radioPlayerUi.crossfadeFrame) cancelAnimationFrame(radioPlayerUi.crossfadeFrame);
    if (radioPlayerUi.fade) {
      radioPlayerUi.fade.outgoing.pause();
      radioPlayerUi.fade.incoming.pause();
      radioPlayerUi.fade = null;
      radioPlayerUi.crossfadeFrame = 0;
    }
    if (radioAutoPlayAllowed()) {
      const playing = !audio.paused && !audio.ended && !!audio.dataset.trackId;
      const incoming = announcementTransition || !playing ? audio : $('#radioNextAudio');
      beginRadioCrossfade(audio, incoming, track, state.startedAt, state.positionMs, track.id,
        announcementTransition ? 0 : 1500);
      renderRadioHistory(state.history || []);
      scheduleRadioCrossfade(state);
      if (enable) enable.classList.add('hidden');
      return;
    }
    clearRadioNextAudio();
    radioPlayerUi.trackId = track.id;
    audio.dataset.trackId = track.id;
    audio.dataset.radioStartedAt = String(state.startedAt);
    audio.src = track.fileUrl;
    audio.load();
    applyRadioMusicVolume();
    const seek = () => {
      if (audio.dataset.trackId !== track.id || !Number.isFinite(audio.duration)) return;
      const target = Math.max(0, Number(state.positionMs || 0) / 1000);
      try { audio.currentTime = Math.min(target, Math.max(0, audio.duration - .25)); } catch {}
      const durationMs = Math.round(audio.duration * 1000);
      if (!track.durationMs && me && me.canManageRadio && Number.isSafeInteger(durationMs) && durationMs >= 1000 && durationMs <= 12 * 60 * 60 * 1000) {
        api('POST', '/radio/player/duration', { trackId: track.id, durationMs }).catch(error => toast('Не удалось сохранить длительность трека: ' + error.message, 'err'));
      }
    };
    audio.addEventListener('loadedmetadata', seek, { once: true });
    if (radioAutoPlayAllowed()) {
      audio.play().then(() => {
        radioPlayerUi.playbackBlocked = false;
        if (enable) enable.classList.add('hidden');
      }).catch(() => {
        radioPlayerUi.playbackBlocked = true;
        if (enable) enable.classList.remove('hidden');
      });
    } else if (enable) enable.classList.remove('hidden');
  } else if (audio.ended && radioAutoPlayAllowed()) {
    clearTimeout(radioPlayerUi.endRetryTimer);
    radioPlayerUi.endRetryTimer = setTimeout(refreshRadioPlayer, 450);
  } else if (audio.paused && !audio.ended && !radioPlayerUi.playbackBlocked && radioAutoPlayAllowed()) {
    audio.play().then(() => {
      radioPlayerUi.playbackBlocked = false;
      if (enable) enable.classList.add('hidden');
    }).catch(() => {
      radioPlayerUi.playbackBlocked = true;
      if (enable) enable.classList.remove('hidden');
    });
  } else if (!audio.paused && Number.isFinite(audio.duration)) {
    const target = Math.max(0, Number(state.positionMs || 0) / 1000);
    if (Math.abs(audio.currentTime - target) > 1.5) {
      try { audio.currentTime = Math.min(target, Math.max(0, audio.duration - .25)); } catch {}
    }
  }
  if (enable && radioPlayerUi.unlocked) enable.classList.add('hidden');
  renderRadioHistory(state.history || []);
  scheduleRadioCrossfade(state);
}
async function refreshRadioPlayer() {
  if (DEMO) return;
  if (radioPlayerUi.busy) { radioPlayerUi.pendingRefresh = true; return; }
  radioPlayerUi.busy = true;
  try {
    const state = await api('GET', '/radio/player');
    applyRadioPlayerState(state);
  } catch (error) {
    console.warn('Не удалось получить состояние радио:', error.message);
  } finally {
    radioPlayerUi.busy = false;
    if (radioPlayerUi.pendingRefresh) {
      radioPlayerUi.pendingRefresh = false;
      setTimeout(refreshRadioPlayer, 0);
    }
  }
}
function resumeRadioAfterVisibility() {
  if (document.visibilityState === 'hidden' || !radioAutoPlayAllowed()) return;
  radioPlayerUi.playbackBlocked = false;
  refreshRadioLiveCard();
  refreshRadioPlayer().then(() => {
    if (!radioAutoPlayAllowed()) return;
    const fade = radioPlayerUi.fade;
    if (fade) {
      if (radioPlayerUi.crossfadeFrame) cancelAnimationFrame(radioPlayerUi.crossfadeFrame);
      radioPlayerUi.crossfadeFrame = 0;
      animateRadioCrossfade(fade);
    }
    applyRadioMusicVolume();
    const players = fade ? [fade.outgoing, fade.incoming] : [$('#radioSharedAudio')];
    const remote = $('#radioRemoteAudio audio');
    if (remote && remote.srcObject) players.push(remote);
    for (const audio of players) {
      if (!audio || (!audio.src && !audio.srcObject) || !audio.paused) continue;
      audio.play().then(() => {
        radioPlayerUi.playbackBlocked = false;
        $('#radioEnableSound')?.classList.add('hidden');
      }).catch(() => {
        radioPlayerUi.playbackBlocked = true;
        $('#radioEnableSound')?.classList.remove('hidden');
      });
    }
    reportRadioListening();
  });
}
function startRadioBackgroundSync() {
  if (DEMO) return;
  const players = [$('#radioSharedAudio'), $('#radioNextAudio')].filter(Boolean);
  players.forEach(audio => {
    audio.addEventListener('play', () => {
      radioPlayerUi.unlocked = true;
      radioPlayerUi.playbackBlocked = false;
      $('#radioEnableSound')?.classList.add('hidden');
      reportRadioListening();
    });
    audio.addEventListener('playing', () => monitorRadioPlayback(audio, 'playing'));
    audio.addEventListener('timeupdate', () => monitorRadioPlayback(audio, 'timeupdate'));
    audio.addEventListener('waiting', () => monitorRadioPlayback(audio, 'waiting'));
    audio.addEventListener('stalled', () => monitorRadioPlayback(audio, 'stalled'));
    audio.addEventListener('error', () => monitorRadioPlayback(audio, 'error'));
    audio.addEventListener('ended', () => {
      const finishedId = audio.dataset.trackId;
      refreshRadioPlayer();
      clearTimeout(radioPlayerUi.endRetryTimer);
      radioPlayerUi.endRetryTimer = setTimeout(() => {
        if (radioPlayerUi.trackId === finishedId) refreshRadioPlayer();
      }, 450);
    });
    audio.addEventListener('pause', reportRadioListening);
  });
  const enable = $('#radioEnableSound');
  if (enable) enable.onclick = enableRadioSound;
  const scheduleResume = () => {
    if (document.visibilityState === 'hidden') return;
    clearTimeout(radioPlayerUi.resumeTimer);
    radioPlayerUi.resumeTimer = setTimeout(resumeRadioAfterVisibility, 120);
  };
  document.addEventListener('visibilitychange', scheduleResume);
  window.addEventListener('pageshow', scheduleResume);
  window.addEventListener('focus', scheduleResume);
  refreshRadioLiveCard();
  refreshRadioPlayer();
  reportRadioListening();
  radioLiveUi.timer = setInterval(() => {
    const onRadioPage = parseHash().page === 'radio';
    if (document.hidden && !radioPlaybackEnabled) return;
    if (!onRadioPage && !radioPlaybackEnabled) return;
    if (liveConnected && !radioPlaybackEnabled) return;
    refreshRadioLiveCard();
    refreshRadioPlayer();
    monitorRadioPlayback($('#radioSharedAudio'));
    monitorRadioPlayback($('#radioNextAudio'));
  }, 15000);
  radioListeningUi.timer = setInterval(reportRadioListening, 15000);
  window.addEventListener('pagehide', () => {
    if (DEMO || !radioListeningUi.listenerId) return;
    fetch('/api/radio/listeners', {
      method: 'POST', credentials: 'same-origin', keepalive: true,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ listenerId: radioListeningUi.listenerId, listening: false })
    }).catch(error => console.warn('Не удалось завершить учёт слушателя радио:', error.message));
  }, { once: true });
}
function enableRadioSound() {
  const audio = $('#radioSharedAudio');
  const state = radioPlayerUi.state;
  const current = state && state.track;
  if (radioPlaybackEnabled && current && audio
    && (audio.dataset.trackId !== current.id || audio.getAttribute('src') !== current.fileUrl)) {
    audio.src = current.fileUrl;
    audio.dataset.trackId = current.id;
    audio.dataset.radioStartedAt = String(radioPlayerUi.state.startedAt);
    audio.load();
    audio.addEventListener('loadedmetadata', () => {
      if (audio.dataset.trackId !== current.id || !Number.isFinite(audio.duration)) return;
      const target = Math.max(0, Number(state.positionMs || 0) / 1000);
      try { audio.currentTime = Math.min(target, Math.max(0, audio.duration - .25)); } catch {}
    }, { once: true });
  }
  const players = [audio, $('#radioRemoteAudio audio')];
  const next = $('#radioNextAudio');
  if (radioPlayerUi.fade || current && next && next.dataset.trackId === current.id) players.push(next);
  const activePlayers = players.filter(audio => audio && (audio.src || audio.srcObject));
  radioPlayerUi.unlocked = true;
  radioPlayerUi.playbackBlocked = false;
  applyRadioMusicVolume();
  if (!activePlayers.length) { refreshRadioPlayer(); return; }
  Promise.all(activePlayers.map(audio => audio.play())).then(() => {
    const button = $('#radioEnableSound');
    if (button) button.classList.add('hidden');
    refreshRadioPlayer();
  }).catch(error => {
    radioPlayerUi.playbackBlocked = true;
    $('#radioEnableSound')?.classList.remove('hidden');
    toast('Не удалось включить звук: ' + error.message, 'err');
  });
}
let radioActiveTab = 'air';
function updateRadioPlaybackToggle() {
  const button = $('#radioLocalPlaybackToggle');
  if (button) {
    button.textContent = radioPlaybackEnabled ? 'Выключить радио у меня' : 'Включить радио';
    button.setAttribute('aria-pressed', String(radioPlaybackEnabled));
  }
  const heroBtn = $('#radioHeroPlayBtn');
  if (heroBtn) {
    heroBtn.classList.toggle('is-playing', radioPlaybackEnabled);
    heroBtn.setAttribute('aria-pressed', String(radioPlaybackEnabled));
    heroBtn.innerHTML = radioPlaybackEnabled
      ? `${radioIcon('signal')} <span>Эфир играет · Пауза</span>`
      : `${radioIcon('play')} <span>Включить эфир</span>`;
  }
}
function toggleRadioLocalPlayback() {
  radioPlaybackEnabled = !radioPlaybackEnabled;
  store.set(radioPreferenceKey('playback'), radioPlaybackEnabled ? '1' : '0');
  updateRadioPlaybackToggle();
  if (radioPlaybackEnabled) {
    enableRadioSound();
    return;
  }
  radioPlayerUi.unlocked = false;
  stopLocalRadioPlayback();
  $('#radioEnableSound')?.classList.add('hidden');
  reportRadioListening();
}
async function playRadioTrackForAll(track, button) {
  if (radioPlaybackEnabled) {
    radioPlayerUi.unlocked = true;
    radioPlayerUi.playbackBlocked = false;
    primeRadioPlaybackFromGesture(track);
  }
  button.disabled = true;
  try {
    await api('POST', '/radio/player/play', { trackId: track.id });
    await refreshRadioPlayer();
    toast('Сначала прозвучит джингл, затем выбранный трек', 'ok');
  } catch (error) {
    toast(error.message, 'err');
    await refreshRadioPlayer();
  } finally {
    button.disabled = false;
  }
}
function primeRadioPlaybackFromGesture(track) {
  const incoming = $('#radioNextAudio');
  if (!incoming || !track || !track.fileUrl) return;
  incoming.pause();
  if (incoming.dataset.trackId !== track.id || incoming.getAttribute('src') !== track.fileUrl) {
    incoming.src = track.fileUrl;
    incoming.dataset.trackId = track.id;
    delete incoming.dataset.radioStartedAt;
    incoming.load();
  }
  incoming.volume = 0;
  incoming.play().catch(() => {
    radioPlayerUi.playbackBlocked = true;
    $('#radioEnableSound')?.classList.remove('hidden');
  });
}
async function playRadioAdvertisement(button) {
  if (radioLiveUi.advertisementBusy) return;
  radioLiveUi.advertisementBusy = true;
  if (radioPlaybackEnabled) {
    radioPlayerUi.unlocked = true;
    radioPlayerUi.playbackBlocked = false;
    primeRadioPlaybackFromGesture({ id: 'podolsk-radio-advertisement', fileUrl: '/radio-advertisement.mp3' });
  }
  button.disabled = true;
  try {
    await api('POST', '/radio/player/advertisement', {});
    await refreshRadioPlayer();
    toast('Рекламная пауза запущена', 'ok');
  } catch (error) {
    toast(error.message, 'err');
    await refreshRadioPlayer();
  } finally {
    radioLiveUi.advertisementBusy = false;
    button.disabled = DEMO || !!(radioPlayerUi.state && radioPlayerUi.state.mode === 'advertisement');
  }
}
function sendRadioSignal(to, type, data, peerId) {
  radioSignal(to, type, data, peerId).catch(error => {
    if (radioVoice.mode !== 'idle' && !radioVoice.signalErrorShown) {
      radioVoice.signalErrorShown = true; toast('Не удалось установить аудиосвязь: ' + error.message, 'err');
    }
  });
}
async function createRadioPeer(peerId) {
  const old = radioVoice.peers.get(peerId);
  if (old) closeRadioPeer(peerId);
  const pc = new RTCPeerConnection({ iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' }
  ] });
  const record = { pc, pendingCandidates: [], closing: false, recoveryTimer: 0 };
  radioVoice.peers.set(peerId, record);
  pc.onicecandidate = event => {
    if (event.candidate) sendRadioSignal(peerId === 'host' ? 'host' : peerId, 'candidate', event.candidate.toJSON(), peerId === 'host' ? radioVoice.peerId : 'host');
  };
  pc.onconnectionstatechange = () => {
    if (record.closing) return;
    if (pc.connectionState === 'connected') {
      clearTimeout(record.recoveryTimer);
      record.recoveryTimer = 0;
      return;
    }
    if (pc.connectionState === 'disconnected') {
      clearTimeout(record.recoveryTimer);
      record.recoveryTimer = setTimeout(() => {
        if (record.closing || !['disconnected', 'failed'].includes(pc.connectionState)) return;
        recoverRadioPeer(peerId, record);
      }, 7000);
      return;
    }
    if (pc.connectionState !== 'failed' && pc.connectionState !== 'closed') return;
    recoverRadioPeer(peerId, record);
  };
  if (radioVoice.mode === 'host') {
    for (const track of radioVoice.stream.getAudioTracks()) pc.addTrack(track, radioVoice.stream);
  } else {
    pc.ontrack = event => {
      radioVoice.remoteStream = event.streams[0] || new MediaStream([event.track]);
      showRadioRemoteAudio();
    };
  }
  return record;
}
function recoverRadioPeer(peerId, record) {
  if (record.closing) return;
  const mode = radioVoice.mode;
  closeRadioPeer(peerId);
  if (mode === 'host') {
    sendRadioSignal(peerId, 'end', {}, 'host');
    return;
  }
  if (mode === 'listener') {
    radioVoice.remoteStream = null;
    const status = $('#radioLiveStatus');
    if (status) status.textContent = 'Связь с ведущим прервалась. Переподключаемся…';
    stopRadioVoice(true).then(() => {
      radioVoice.joinRetryAt = Date.now() + 1000;
    });
  }
}
async function handleRadioSignals(messages) {
  for (const message of messages) {
    if (radioVoice.mode === 'host') {
      if (message.type === 'join') {
        const record = await createRadioPeer(message.peerId);
        const offer = await record.pc.createOffer();
        await record.pc.setLocalDescription(offer);
        await radioSignal(message.peerId, 'offer', record.pc.localDescription.toJSON(), 'host');
        await radioSignal(message.peerId, 'voice', { active: radioVoice.voiceActive }, 'host');
      } else if (message.type === 'leave') closeRadioPeer(message.peerId);
      else if (message.type === 'answer' || message.type === 'candidate') {
        const record = radioVoice.peers.get(message.peerId);
        if (!record) continue;
        if (message.type === 'answer') {
          await record.pc.setRemoteDescription(message.data);
          for (const candidate of record.pendingCandidates.splice(0)) await record.pc.addIceCandidate(candidate);
        } else if (record.pc.remoteDescription) await record.pc.addIceCandidate(message.data);
        else record.pendingCandidates.push(message.data);
      }
    } else if (radioVoice.mode === 'listener') {
      if (message.type === 'offer') {
        let record = radioVoice.peers.get('host');
        if (!record) record = await createRadioPeer('host');
        record.pendingCandidates.push(...radioVoice.pendingCandidates.splice(0));
        await record.pc.setRemoteDescription(message.data);
        for (const candidate of record.pendingCandidates.splice(0)) await record.pc.addIceCandidate(candidate);
        const answer = await record.pc.createAnswer();
        await record.pc.setLocalDescription(answer);
        await radioSignal('host', 'answer', record.pc.localDescription.toJSON(), radioVoice.peerId);
      } else if (message.type === 'candidate') {
        const record = radioVoice.peers.get('host');
        if (!record) { radioVoice.pendingCandidates.push(message.data); continue; }
        if (record.pc.remoteDescription) await record.pc.addIceCandidate(message.data);
        else record.pendingCandidates.push(message.data);
      } else if (message.type === 'voice') {
        setRadioMusicDucked(!!message.data.active);
      }
    }
  }
}
async function pollRadioSignals() {
  if (radioVoice.mode === 'idle' || radioVoice.pollBusy) return;
  radioVoice.pollBusy = true;
  const peerId = radioVoice.mode === 'host' ? 'host' : radioVoice.peerId;
  try {
    const { messages } = await api('GET', `/radio/live/signals?peerId=${enc(peerId)}&sessionId=${enc(radioVoice.sessionId)}`);
    await handleRadioSignals(messages);
  } catch (error) {
    if (error.status === 403 || error.status === 409) {
      await stopRadioVoice(false);
      toast('Эфир завершён или соединение прервано', 'err');
      if (parseHash().page === 'radio') viewRadio();
    } else if (error.status !== 429 && !radioVoice.signalErrorShown) {
      radioVoice.signalErrorShown = true; toast('Проблема со связью эфира: ' + error.message, 'err');
    }
  } finally { radioVoice.pollBusy = false; }
}
function startRadioTimers() {
  clearInterval(radioVoice.pollTimer); clearInterval(radioVoice.heartbeatTimer);
  radioVoice.pollTimer = setInterval(pollRadioSignals, 700);
  radioVoice.heartbeatTimer = setInterval(async () => {
    if (radioVoice.mode === 'idle') return;
    const peerId = radioVoice.mode === 'host' ? 'host' : radioVoice.peerId;
    try { await api('POST', '/radio/live/heartbeat', { sessionId: radioVoice.sessionId, peerId }); }
    catch { await stopRadioVoice(false); toast('Соединение с эфиром потеряно', 'err'); if (parseHash().page === 'radio') viewRadio(); }
  }, 10000);
}
async function startRadioVoice() {
  if (!window.isSecureContext) {
    toast('Для доступа к микрофону сайт должен быть открыт через HTTPS.', 'err'); return;
  }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.RTCPeerConnection) {
    toast('Браузер не поддерживает голосовой эфир', 'err'); return;
  }
  const button = $('#radioStartLive'); if (button) { button.disabled = true; button.textContent = 'Запрашиваем микрофон…'; }
  let rawStream, stream, micCtx = null;
  try {
    rawStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: { ideal: 1 }, latency: { ideal: 0.02 } },
      video: false
    });
    stream = rawStream;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (Ctx) {
        micCtx = new Ctx();
        const src = micCtx.createMediaStreamSource(rawStream);
        const comp = micCtx.createDynamicsCompressor();
        comp.threshold.value = -24;
        comp.knee.value = 18;
        comp.ratio.value = 4;
        comp.attack.value = 0.005;
        comp.release.value = 0.15;
        const gain = micCtx.createGain();
        gain.gain.value = 2.2;
        const dest = micCtx.createMediaStreamDestination();
        src.connect(comp);
        comp.connect(gain);
        gain.connect(dest);
        stream = dest.stream;
      }
    } catch {
      if (micCtx) { try { micCtx.close(); } catch {} micCtx = null; }
      stream = rawStream;
    }
    for (const track of [...rawStream.getAudioTracks(), ...stream.getAudioTracks()]) {
      track.enabled = false;
      track.addEventListener('ended', () => {
        if (radioVoice.mode !== 'host' || radioVoice.stream !== stream) return;
        toast('Микрофон отключился. Проверьте устройство и запустите эфир снова.', 'err');
        stopRadioVoice(true).then(() => { if (parseHash().page === 'radio') viewRadio(); });
      });
    }
    const result = await api('POST', '/radio/live/start', {});
    radioVoice.mode = 'host'; radioVoice.sessionId = result.sessionId; radioVoice.stream = stream; radioVoice.rawStream = rawStream; radioVoice.micCtx = micCtx; radioVoice.signalErrorShown = false;
    startRadioTimers(); await viewRadio();
  } catch (error) {
    if (radioVoice.mode !== 'idle') await stopRadioVoice(true);
    else {
      if (micCtx) { try { micCtx.close(); } catch {} }
      if (rawStream) rawStream.getTracks().forEach(track => track.stop());
      if (stream && stream !== rawStream) stream.getTracks().forEach(track => track.stop());
    }
    if (button) { button.disabled = false; button.textContent = 'Начать эфир'; }
    const messages = {
      NotAllowedError: 'Разрешите сайту доступ к микрофону в настройках браузера.',
      NotFoundError: 'Микрофон не найден. Подключите устройство и попробуйте снова.',
      NotReadableError: 'Микрофон занят другим приложением или недоступен системе.',
      SecurityError: 'Для микрофона откройте сайт через HTTPS и разрешите доступ к устройству.',
      AbortError: 'Не удалось открыть микрофон. Проверьте устройство и попробуйте снова.'
    };
    toast(messages[error.name] || error.message || 'Не удалось включить микрофон', 'err');
  }
}
async function joinRadioVoice(sessionId) {
  if (!window.RTCPeerConnection) { toast('Браузер не поддерживает голосовой эфир', 'err'); return; }
  if (radioVoice.joining || radioVoice.mode !== 'idle') return;
  radioVoice.joining = true;
  const peerId = newRadioPeerId();
  try {
    await api('POST', '/radio/live/join', { sessionId, peerId });
    radioVoice.mode = 'listener'; radioVoice.sessionId = sessionId; radioVoice.peerId = peerId; radioVoice.signalErrorShown = false;
    radioVoice.joinRetryAt = 0; radioVoice.joining = false;
    startRadioTimers();
    if (parseHash().page === 'radio') await viewRadio();
  } catch (error) {
    if (radioVoice.mode !== 'idle') await stopRadioVoice(true);
    radioVoice.joinRetryAt = Date.now() + 15000;
    toast(error.message, 'err');
  } finally {
    radioVoice.joining = false;
  }
}
async function stopRadioVoice(notifyServer = true) {
  const mode = radioVoice.mode, sessionId = radioVoice.sessionId, peerId = radioVoice.peerId;
  let stopped = true;
  clearInterval(radioVoice.pollTimer); clearInterval(radioVoice.heartbeatTimer);
  radioVoice.pollTimer = radioVoice.heartbeatTimer = 0;
  if (notifyServer && sessionId) {
    try {
      if (mode === 'host') await api('POST', '/radio/live/stop', { sessionId });
      else if (mode === 'listener') await api('POST', '/radio/live/leave', { sessionId, peerId });
    } catch (error) { stopped = false; toast('Не удалось завершить подключение: ' + error.message, 'err'); }
  }
  for (const id of radioVoice.peers.keys()) closeRadioPeer(id);
  if (radioVoice.stream) radioVoice.stream.getTracks().forEach(track => track.stop());
  if (radioVoice.rawStream) radioVoice.rawStream.getTracks().forEach(track => track.stop());
  if (radioVoice.micCtx) { try { radioVoice.micCtx.close(); } catch {} }
  if (radioVoice.voiceOutCtx) { try { radioVoice.voiceOutCtx.close(); } catch {} }
  radioVoice.remoteStream = null; radioVoice.mode = 'idle'; radioVoice.voiceActive = false;
  radioVoice.micCtx = null; radioVoice.voiceOutCtx = null; radioVoice.voiceOutGain = null;
  applyRadioMusicVolume();
  radioVoice.sessionId = ''; radioVoice.peerId = ''; radioVoice.stream = null; radioVoice.rawStream = null; radioVoice.signalErrorShown = false; radioVoice.pendingCandidates = [];
  radioVoice.joining = false;
  const target = $('#radioRemoteAudio'); if (target) target.innerHTML = '';
  return stopped;
}
function radioPageLeave() {
  clearInterval(radioLiveUi.timer); radioLiveUi.timer = 0;
  if (radioVoice.mode === 'idle') return;
  const url = radioVoice.mode === 'host' ? '/api/radio/live/stop' : '/api/radio/live/leave';
  const body = radioVoice.mode === 'host' ? { sessionId: radioVoice.sessionId } : { sessionId: radioVoice.sessionId, peerId: radioVoice.peerId };
  try { navigator.sendBeacon(url, new Blob([JSON.stringify(body)], { type: 'application/json' })); } catch {}
  stopRadioVoice(false);
}
/* действие по кнопке: запрос → сообщение → обновление страницы */
async function act(btn, fn, done) {
  if (btn) btn.disabled = true;
  try { await fn(); if (done) toast(done, 'ok'); return true; }
  catch (e) { toast(e.message, 'err'); return false; }
  finally { if (btn) btn.disabled = false; }
}

/* ---------- уведомления (колокольчик) ---------- */
const NOTE_TYPES = {
  update: { ico: '🚀', label: 'Обновление', c: '#6ea8ff' },
  news: { ico: '📣', label: 'Новость', c: '#c4b5fd' },
  event: { ico: '🎉', label: 'Событие', c: '#ff7ab8' },
  important: { ico: '⚠️', label: 'Важно', c: '#f0883e' },
  topic_closed: { ico: '🔒', label: 'Тема закрыта', c: '#f0883e' },
  info: { ico: '💬', label: 'Информация', c: '#2ea8a0' },
  reply_topic: { ico: '🗨️', label: 'Ответ в теме', c: '#6ea8ff' },
  reply_post: { ico: '💬', label: 'Ответ на сообщение', c: '#22d3ee' },
  media_submitted: { ico: '🎬', label: 'Новая медиа-заявка', c: '#ff7ab8' },
  media_approved: { ico: '✅', label: 'Видео одобрено', c: '#3fb950' },
  media_rejected: { ico: '❌', label: 'Видео отклонено', c: '#f85149' },
  radio_request_approved: { ico: '✅', label: 'Трек добавлен в очередь', c: '#3fb950' },
  radio_request_rejected: { ico: '❌', label: 'Заявка на трек отклонена', c: '#f85149' },
  role_changed: { ico: '👤', label: 'Изменение ролей', c: '#bc8cff' }
};
const notif = { items: [], seenAt: 0, ready: false, canSend: false, forUser: null, shown: new Set(), open: false };
const isTechnicalRestartNotice = n => n.type === 'important' && n.title === 'Технический рестарт';
const unreadCount = () => notif.items.filter(n => n.createdAt > notif.seenAt).length;
function noteHtml(n, isNew) {
  const t = NOTE_TYPES[n.type] || NOTE_TYPES.info;
  const ext = /^https?:/i.test(n.link || '');
  const body = `<span class="np-ico" aria-hidden="true">${t.ico}</span><div>
      <div class="np-top"><span class="np-kind">${t.label}</span><span class="np-time" title="${esc(fullDate(n.createdAt))}">${ago(n.createdAt)}</span></div>
      <b class="np-title">${esc(n.title)}</b>${n.text ? `<p class="np-text">${esc(n.text)}</p>` : ''}${n.link ? `<span class="np-go">Подробнее →</span>` : ''}</div>`;
  const cls = `np-item ${isNew ? 'new' : ''}`, st = `style="--nc:${t.c}"`;
  return n.link ? `<a class="${cls}" ${st} href="${esc(n.link)}" ${ext ? 'target="_blank" rel="noopener noreferrer"' : ''}>${body}</a>` : `<div class="${cls}" ${st}>${body}</div>`;
}
function drawBell() {
  const n = unreadCount(), badge = $('#bellBadge');
  badge.textContent = n > 9 ? '9+' : String(n);
  badge.classList.toggle('hidden', !n);
  $('#bell').classList.toggle('has-new', n > 0);
  $('#bellBtn').setAttribute('aria-label', n ? `Уведомления, непрочитанных: ${n}` : 'Уведомления');
  if (notif.open) renderPop();
}
function renderPop() {
  const pop = $('#notifPop'), fresh = notif.shown.size;
  pop.innerHTML = `<div class="np-head"><h3>🔔 Уведомления ${fresh ? `<em>${fresh} нов.</em>` : ''}</h3></div>
    <div class="np-list">${notif.items.length ? notif.items.map(n => noteHtml(n, notif.shown.has(n.id))).join('') : '<div class="np-empty"><span>🔕</span>Пока уведомлений нет.<br>Новости и обновления проекта появятся здесь.</div>'}</div>
    ${notif.canSend ? '<div class="np-foot"><span>Рассылка уведомлений</span><a class="btn sm" href="#/admin/panel">＋ Создать</a></div>' : ''}`;
}
async function markNotifsRead() {
  const top = notif.items.reduce((m, n) => Math.max(m, n.createdAt), 0);
  if (me && !me.banned) { try { const d = await api('POST', '/notifications/read'); notif.seenAt = d.seenAt; } catch { return; } }
  else { notif.seenAt = Math.max(notif.seenAt, top); store.set('prpNotifSeen', String(notif.seenAt)); }
  drawBell();
}
function setBell(open) {
  notif.open = open;
  const pop = $('#notifPop');
  $('#bellBtn').setAttribute('aria-expanded', open ? 'true' : 'false');
  pop.classList.toggle('hidden', !open);
  if (open) {
    notif.shown = new Set(notif.items.filter(n => n.createdAt > notif.seenAt).map(n => n.id));
    renderPop();
    if (notif.shown.size) markNotifsRead();
  } else notif.shown = new Set();
}
async function loadNotifs() {
  let d;
  try { d = await api('GET', '/notifications'); } catch { return; }
  const prevTop = notif.items.length ? notif.items[0].createdAt : 0, wasReady = notif.ready;
  notif.items = d.items; notif.canSend = !!d.canSend;
  if (d.seenAt != null) notif.seenAt = d.seenAt;
  else {
    const v = +store.get('prpNotifSeen');
    if (v) notif.seenAt = v; else { notif.seenAt = d.now; store.set('prpNotifSeen', String(d.now)); }
  }
  const fresh = d.items.filter(n => n.createdAt > prevTop && n.createdAt > notif.seenAt);
  const restartNotice = d.items.find(n => isTechnicalRestartNotice(n) && (n.restartAt ? n.restartAt > Date.now() - 10 * 60 * 1000 : n.createdAt > Date.now() - 60 * 60 * 1000));
  if (restartNotice) showTechnicalRestartBanner(restartNotice);
  if (notif.open && fresh.length) { fresh.forEach(n => notif.shown.add(n.id)); markNotifsRead(); }
  drawBell();
  if (wasReady && fresh.length && !notif.open) {
    const n = fresh[0], t = NOTE_TYPES[n.type] || NOTE_TYPES.info;
    if (!fresh.some(isTechnicalRestartNotice)) toast(`🔔 ${t.label}: ${n.title}`, 'ok');
    const b = $('#bell'); b.classList.add('shake'); setTimeout(() => b.classList.remove('shake'), 2000);
  }
  notif.ready = true;
}

/* ---------- вложения: фото и видео ---------- */
const ATT_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'video/mp4', 'video/webm', 'video/quicktime'];
const canAttach = () => !!meta.upload && !!me && !me.banned;
const mb = n => Math.round(n / 1048576);
/** Большие фото уменьшаем прямо в браузере: быстрее грузится и меньше места на сервере. */
async function shrinkImage(file) {
  if (file.size <= 2.5 * 1048576) return file;
  try {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, 2560 / Math.max(bmp.width, bmp.height)), w = Math.round(bmp.width * k), h = Math.round(bmp.height * k);
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, w, h); g.drawImage(bmp, 0, 0, w, h);
    if (bmp.close) bmp.close();
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', .88));
    return blob && blob.size < file.size ? blob : file;
  } catch { return file; }
}
function xhrUpload(item, blob) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest(); item.xhr = x;
    x.open('POST', '/api/upload?name=' + enc(item.name));
    x.setRequestHeader('Content-Type', blob.type || 'application/octet-stream');
    x.upload.onprogress = e => { if (e.lengthComputable) { item.pct = Math.round(e.loaded / e.total * 100); item.onprogress && item.onprogress(); } };
    x.onload = () => {
      let d = null; try { d = JSON.parse(x.responseText); } catch {}
      if (x.status === 200 && d && d.file) resolve(d.file); else reject(new Error((d && d.error) || 'Ошибка загрузки (' + x.status + ')'));
    };
    x.onerror = () => reject(new Error('Нет связи с сервером'));
    x.onabort = () => reject(Object.assign(new Error('abort'), { aborted: true }));
    x.send(blob);
  });
}
const attachHtml = () => `<div class="attach">
  <div class="attach-bar"><button type="button" class="sm attach-add">📎 Фото или видео</button>
    <span class="muted small">до ${meta.upload.perPost} файлов · перетащите сюда или вставьте скриншот (Ctrl+V)</span></div>
  <input type="file" class="attach-file" multiple hidden accept="${ATT_TYPES.join(',')}">
  <div class="attach-list"></div></div>`;
/** Контроллер вложений формы. Живёт отдельно от разметки, поэтому загрузка не прерывается при перерисовке страницы. */
function createAttach() {
  const ctl = { items: [], root: null, seq: 0, queue: Promise.resolve() };
  ctl.ids = () => ctl.items.filter(i => i.status === 'done').map(i => i.id);
  ctl.busy = () => ctl.items.some(i => i.status === 'up');
  const el = sel => ctl.root && $(sel, ctl.root);
  ctl.sync = () => { const ta = el('textarea'); if (ta && ta.dataset.optional !== '1') ta.required = !ctl.items.length; };
  ctl.render = () => {
    const box = el('.attach-list'); if (!box) return;
    box.innerHTML = ctl.items.map(i => `<div class="att ${i.status}" data-k="${i.key}">
      ${i.kind === 'image' ? `<img src="${i.url}" alt="">` : `<video src="${i.url}#t=0.1" muted preload="metadata" playsinline></video>`}
      <span class="att-kind">${i.kind === 'image' ? 'ФОТО' : 'ВИДЕО'} · ${fmtSize(i.size)}</span>
      ${i.status === 'up' ? `<span class="att-pct">${i.pct}%</span><span class="att-prog" style="--p:${i.pct}%"><i></i></span>` : ''}
      ${i.status === 'err' ? `<span class="att-err">${esc(i.error)}</span>` : ''}
      <button type="button" class="att-x" aria-label="Убрать файл">✕</button></div>`).join('');
    ctl.sync();
  };
  ctl.remove = key => {
    const i = ctl.items.find(x => x.key === key); if (!i) return;
    if (i.status === 'up' && i.xhr) i.xhr.abort();
    if (i.status === 'done') api('DELETE', '/uploads/' + enc(i.id)).catch(() => {});
    if (i.url) URL.revokeObjectURL(i.url);
    ctl.items = ctl.items.filter(x => x !== i); ctl.render();
  };
  ctl.reset = () => { ctl.items.forEach(i => i.url && URL.revokeObjectURL(i.url)); ctl.items = []; ctl.render(); };
  ctl.add = files => {
    const lim = meta.upload, added = [];
    for (const f of files) {
      const type = String(f.type || '').toLowerCase();
      if (ctl.items.length >= lim.perPost) { toast('Можно прикрепить не больше ' + lim.perPost + ' файлов', 'err'); break; }
      if (!ATT_TYPES.includes(type)) { toast(`«${f.name || 'файл'}»: поддерживаются фото (JPG, PNG, GIF, WebP) и видео (MP4, WebM, MOV)`, 'err'); continue; }
      const kind = type.startsWith('image/') ? 'image' : 'video';
      const item = { key: ++ctl.seq, kind, status: 'up', pct: 0, size: f.size, name: f.name || (kind === 'image' ? 'screenshot.png' : 'video.mp4'), url: URL.createObjectURL(f), id: '', file: f, error: '' };
      item.onprogress = () => {
        const n = ctl.root && $(`.att[data-k="${item.key}"]`, ctl.root); if (!n) return;
        const pct = $('.att-pct', n), prog = $('.att-prog', n); if (pct) pct.textContent = item.pct + '%'; if (prog) prog.style.setProperty('--p', item.pct + '%');
      };
      ctl.items.push(item); added.push(item);
    }
    ctl.render();
    // Загружаем по очереди, чтобы не перегружать канал и сервер.
    added.forEach(item => { ctl.queue = ctl.queue.then(() => upload(item)); });
  };
  async function upload(item) {
    if (!ctl.items.includes(item)) return;
    const lim = meta.upload;
    try {
      let blob = item.file;
      if (item.kind === 'image' && blob.type !== 'image/gif') blob = await shrinkImage(blob);
      const max = item.kind === 'image' ? lim.imageMax : lim.videoMax;
      if (blob.size > max) throw new Error((item.kind === 'image' ? 'Фото' : 'Видео') + ' больше ' + mb(max) + ' МБ');
      item.size = blob.size;
      const f = await xhrUpload(item, blob);
      item.id = f.id; item.status = 'done';
    } catch (e) {
      if (e.aborted) return;
      item.status = 'err'; item.error = e.message; toast(e.message, 'err');
    }
    item.file = null; item.xhr = null;
    if (ctl.items.includes(item)) ctl.render();
  }
  ctl.mount = root => {
    ctl.root = root;
    const add = $('.attach-add', root), input = $('.attach-file', root), ta = $('textarea', root);
    add.onclick = () => input.click();
    input.onchange = () => { ctl.add([...input.files]); input.value = ''; };
    $('.attach-list', root).onclick = e => { const b = e.target.closest('.att-x'); if (b) ctl.remove(+b.closest('.att').dataset.k); };
    if (ta) ta.onpaste = e => { const fs = [...((e.clipboardData && e.clipboardData.files) || [])]; if (fs.length) { e.preventDefault(); ctl.add(fs); } };
    const hasFiles = e => e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files');
    let depth = 0;
    root.ondragenter = e => { if (hasFiles(e)) { e.preventDefault(); depth++; root.classList.add('dragging'); } };
    root.ondragover = e => { if (hasFiles(e)) e.preventDefault(); };
    root.ondragleave = e => { if (hasFiles(e) && --depth <= 0) { depth = 0; root.classList.remove('dragging'); } };
    root.ondrop = e => { if (!hasFiles(e)) return; e.preventDefault(); depth = 0; root.classList.remove('dragging'); ctl.add([...e.dataTransfer.files]); };
    ctl.render();
  };
  return ctl;
}
const fmtSize = n => n < 1048576 ? Math.max(1, Math.round(n / 1024)) + ' КБ' : (n / 1048576).toFixed(1).replace('.0', '') + ' МБ';
/** Фото и видео внутри сообщения. */
function mediaHtml(list) {
  if (!list || !list.length) return '';
  const imgs = list.filter(a => a.kind === 'image'), vids = list.filter(a => a.kind === 'video');
  const u = a => '/files/' + esc(a.id);
  return `<div class="media">
    ${imgs.length ? `<div class="media-imgs ${imgs.length === 1 ? 'one' : ''}">${imgs.map(a => `<button type="button" class="media-img" data-src="${u(a)}" aria-label="Открыть фото"><img src="${u(a)}" alt="${esc(a.name)}" loading="lazy"></button>`).join('')}</div>` : ''}
    ${vids.map(a => `<div class="media-vid"><video src="${u(a)}" controls preload="metadata" playsinline></video><a class="small" href="${u(a)}" download="${esc(a.name)}">Не воспроизводится? Скачать (${fmtSize(a.size)})</a></div>`).join('')}</div>`;
}
/** Просмотр фото на весь экран: стрелки и Esc, соседние фото из того же сообщения. */
function openLightbox(srcs, idx, alts = []) {
  const prevFocus = document.activeElement;
  const lb = document.createElement('div'); lb.className = 'lb'; lb.setAttribute('role', 'dialog'); lb.setAttribute('aria-modal', 'true'); lb.setAttribute('aria-label', 'Просмотр фото');
  lb.innerHTML = `<img alt=""><button type="button" class="lb-btn lb-close" aria-label="Закрыть">✕</button>
    ${srcs.length > 1 ? '<button type="button" class="lb-btn lb-prev" aria-label="Назад">‹</button><button type="button" class="lb-btn lb-next" aria-label="Вперёд">›</button>' : ''}
    <div class="lb-cap"><span></span><a target="_blank" rel="noopener">Открыть оригинал</a></div>`;
  const img = $('img', lb), cap = $('.lb-cap span', lb), orig = $('.lb-cap a', lb);
  const show = i => { idx = (i + srcs.length) % srcs.length; img.src = srcs[idx]; img.alt = alts[idx] || 'Фото'; orig.href = srcs[idx]; cap.textContent = srcs.length > 1 ? `${idx + 1} из ${srcs.length}` : ''; };
  const close = () => { lb.remove(); document.removeEventListener('keydown', key); document.body.style.overflow = ''; if (prevFocus && prevFocus.focus) prevFocus.focus(); };
  const key = e => { if (e.key === 'Escape') close(); else if (e.key === 'ArrowLeft' && srcs.length > 1) show(idx - 1); else if (e.key === 'ArrowRight' && srcs.length > 1) show(idx + 1); };
  lb.onclick = e => { if (e.target === lb || e.target.closest('.lb-close')) close(); else if (e.target.closest('.lb-prev')) show(idx - 1); else if (e.target.closest('.lb-next')) show(idx + 1); };
  document.addEventListener('keydown', key); document.body.style.overflow = 'hidden';
  document.body.appendChild(lb); show(idx); $('.lb-close', lb).focus();
}
function openTermModal(term) {
  const summary = $('.term-detail summary', term);
  const content = $('.term-expanded', term);
  if (!summary || !content) return;
  const title = $('b', summary)?.childNodes[0]?.textContent?.trim() || 'RP-термин';
  const modal = document.createElement('div');
  modal.className = 'term-modal';
  modal.setAttribute('role', 'dialog'); modal.setAttribute('aria-modal', 'true'); modal.setAttribute('aria-label', title);
  modal.innerHTML = `<section class="term-modal-card"><div class="term-modal-kicker">Podolsk RP · Словарь терминов</div><h2 class="term-modal-title"></h2><div class="term-modal-body"></div><button class="term-modal-close" type="button" aria-label="Закрыть" title="Закрыть · Esc">×</button></section>`;
  $('.term-modal-title', modal).textContent = title;
  $('.term-modal-body', modal).innerHTML = content.innerHTML;
  const previous = document.activeElement;
  const close = () => { modal.classList.add('is-closing'); modal.remove(); document.removeEventListener('keydown', onKey); document.body.style.overflow = ''; if (previous?.focus) previous.focus(); };
  const onKey = ev => { if (ev.key === 'Escape') close(); };
  modal.addEventListener('click', ev => { if (ev.target === modal || ev.target.closest('.term-modal-close')) close(); });
  document.addEventListener('keydown', onKey); document.body.style.overflow = 'hidden';
  document.body.appendChild(modal); $('.term-modal-close', modal).focus();
}
document.addEventListener('click', e => {
  const termSummary = e.target.closest('.term-detail summary');
  if (termSummary) {
    e.preventDefault();
    const term = termSummary.closest('.term-detail');
    if (term) openTermModal(term);
    try { const C = window.AudioContext || window.webkitAudioContext; if (C) { const c = new C(), o = c.createOscillator(), g = c.createGain(); o.type = 'sine'; o.frequency.setValueAtTime(720, c.currentTime); o.frequency.exponentialRampToValueAtTime(460, c.currentTime + .045); g.gain.setValueAtTime(.035, c.currentTime); g.gain.exponentialRampToValueAtTime(.001, c.currentTime + .055); o.connect(g); g.connect(c.destination); o.start(); o.stop(c.currentTime + .06); o.onended = () => c.close(); } } catch {}
  }
  const b = e.target.closest('.media-img'); if (!b) return;
  const all = $$('.media-img', b.closest('.media-imgs'));
  openLightbox(all.map(x => x.dataset.src), all.indexOf(b), all.map(x => x.dataset.alt || $('img', x)?.alt || 'Фото'));
});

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
  const top = ['rules', 'members', 'team', 'hot', 'media', 'radio', 'obzvon', 'mod-apply'].includes(key) ? key
    : key === 'home' || key === 'my' || key.startsWith('section/') ? 'home' : '';
  $$('.mainnav a, .sidebar a, .tw-nav a[data-nav]').forEach(a => {
    const active = a.dataset.nav === top;
    a.classList.toggle('active', active);
    if (active) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  $$('#mobTabbar .mob-tab').forEach(a => {
    a.classList.toggle('active', a.dataset.tab === top);
  });
}
function render(html, keepScroll) {
  const y = window.scrollY;
  content.style.animation = 'none';
  // При тихом обновлении (живая синхронизация, сохранение) карточки не «прыгают» анимацией появления.
  content.classList.toggle('quiet', !!keepScroll);
  if (!keepScroll) { void content.offsetWidth; content.style.animation = ''; }
  content.innerHTML = html;
  window.scrollTo(0, keepScroll ? y : 0);
}
const crumbs = list => `<nav class="crumbs">${list.map(c => c.href ? `<a href="${esc(c.href)}">${esc(c.t)}</a>` : `<span>${esc(c.t)}</span>`).join('<i>/</i>')}</nav>`;
const emptyBox = (title, text) => `<div class="empty"><b>${esc(title)}</b>${text}</div>`;

const hasPanel = () => !!me && !me.banned && (me.canMaintenance || can('users') || can('settings') || can('notify'));
const hasRoleId = id => !!me && !me.banned && ((me.roles || []).some(r => r.id === id) || (me.role && me.role.id === id));
const canHostObzvon = () => !!me && !me.banned && (!!me.canHostObzvon || hasRoleId('obzvon_host'));
const isObzvonCandidate = () => !!me && !me.banned && !canHostObzvon() && (!!me.isObzvonCandidate || hasRoleId('obzvon_candidate'));
const canAccessObzvon = () => canHostObzvon() || isObzvonCandidate();
const canReviewModApps = () => !!me && !me.banned && (!!me.canReviewModApps || hasRoleId('mod_reviewer') || hasRoleId('owner') || hasRoleId('webdev') || hasRoleId('admin'));
function drawShell() {
  const userLinks = [me && ['player/' + enc(me.id), '👤 Мой профиль'], me && !me.banned && ['settings/profile', '✏️ Редактировать профиль'], me && ['my', '🗂 Мои темы']].filter(Boolean);
  const adminLinks = [
    hasPanel() && ['admin/panel', '🧭 Панель управления'],
    can('users') && ['admin/users', 'Участники'], can('settings') && ['admin/roles', 'Роли'],
    can('settings') && ['admin/prefixes', 'Префиксы'], can('settings') && ['admin/sections', 'Разделы']
  ].filter(Boolean);
  $('#socialLinks').innerHTML = socialButtons();
  $('#maintBar').classList.toggle('hidden', !(meta.site && meta.site.maintenance && me && me.staff));
  const showObzvon = canAccessObzvon();
  const navObz = $('#navObzvon'), mobObz = $('#mobTabObzvon');
  if (navObz) navObz.classList.toggle('hidden', !showObzvon);
  if (mobObz) mobObz.classList.toggle('hidden', !showObzvon);
  if (typeof syncNy2027Event === 'function') syncNy2027Event();
  $('#userbar').innerHTML = me
    ? `<details class="menu"><summary aria-label="Меню аккаунта">${avatar(me.name, me.avatar, 'sm', me.deco)}${nick(me)}<span class="menu-caret material-symbols-outlined" aria-hidden="true">expand_more</span></summary>
        <div class="menu-list"><div class="menu-head">${nick(me, 'b')}<span class="tags" style="margin:0">${roleTags(me)}</span></div>
        ${userLinks.map(([k, t]) => `<a href="#/${k}">${t}</a>`).join('')}
        ${adminLinks.length ? `<hr class="menu-sep">${adminLinks.map(([k, t]) => `<a href="#/${k}">${t}</a>`).join('')}` : ''}
        <button type="button" class="ghost" id="logoutBtn">Выход</button></div></details>`
    : `<a class="btn discord" href="#/login">${$('#discordIcon').innerHTML}<span>Войти</span></a>`;
  const menuEl = $('#userbar details.menu');
  if (menuEl) {
    menuEl.querySelectorAll('.menu-list a, .menu-list button').forEach(el => {
      el.addEventListener('click', () => { menuEl.open = false; });
    });
  }
  if (!window.__prpMenuCloseBound) {
    window.__prpMenuCloseBound = true;
    document.addEventListener('click', e => {
      const openMenu = document.querySelector('#userbar details.menu[open]');
      if (openMenu && !openMenu.contains(e.target)) openMenu.open = false;
    });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        const openMenu = document.querySelector('#userbar details.menu[open]');
        if (openMenu) openMenu.open = false;
      }
    });
    window.addEventListener('hashchange', () => {
      const openMenu = document.querySelector('#userbar details.menu[open]');
      if (openMenu) openMenu.open = false;
    });
  }
  const out = $('#logoutBtn'); if (out) out.onclick = logout;
  const who = me ? me.id : '';
  if (notif.forUser !== who) { notif.forUser = who; notif.ready = false; loadNotifs(); }
  $('#createBtn').onclick = () => {
    const [page, id] = location.hash.replace(/^#\/?/, '').split('/');
    if (!me) location.hash = '#/login';
    else location.hash = page === 'section' && id ? '#/new/' + id : '#/new';
  };
}
/** Разбор адреса вида #/page/id?q=... */
function parseHash() {
  const raw = location.hash.replace(/^#\/?/, '');
  const [path, qs] = raw.split('?');
  const [page, id] = path.split('/');
  return { page, id: id ? decodeURIComponent(id) : id, query: Object.fromEntries(new URLSearchParams(qs || '')) };
}
function showMaintenance(on) {
  document.body.classList.toggle('maint-mode', on);
  $('#maint').classList.toggle('hidden', !on);
  if (!on) return;
  const s = meta.site || {};
  setTitle('Технические работы');
  const msg = $('#maintMsg'); msg.textContent = s.maintenanceMsg || ''; msg.classList.toggle('hidden', !s.maintenanceMsg);
  $('#maintSince').textContent = s.maintenanceSince ? 'Работы начаты ' + fullDate(s.maintenanceSince) + '.' : '';
  $('#maintLinks').innerHTML = socialButtons();
  $('#maintLogin').classList.toggle('hidden', !!me);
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
  const { page, id, query } = parseHash();
  updateRadioFooterVisibility(page);
  if (page !== 'login') lastPage = location.hash || '#/';
  try {
    const [m, u] = await Promise.all([api('GET', '/meta'), api('GET', '/me')]);
    if (n !== nav) return;
    meta = m; me = u.user;
    radioIdentityLoaded = true;
    radioPlaybackEnabled = getRadioPlaybackEnabled();
    radioPlayerUi.localVolume = getRadioLocalVolume();
    if (!radioPlaybackEnabled) stopLocalRadioPlayback();
    applyRadioMusicVolume();
    updateRadioPlaybackToggle();
    if (radioPlaybackEnabled && radioPlayerUi.state) applyRadioPlayerState(radioPlayerUi.state);
    drawShell();
    if (me && me.activeWarning) showFullscreenWarning(me.activeWarning);
    if (page === 'login') {
      showMaintenance(false);
      if (me) return location.replace('#/');
      setTitle('Вход'); return showAuth(true);
    }
    // Технические работы: персонал работает как обычно, остальные видят страницу ожидания.
    if (meta.site && meta.site.maintenance && !(me && me.staff)) { showAuth(false); return showMaintenance(true); }
    showMaintenance(false);
    if (me && !DEMO) {   // после входа возвращаем туда, откуда нажали «Войти»
      const back = session.take('prpBack');
      if (back && back !== location.hash) return location.replace(back);
    }
    showAuth(false);
    if (page === 'members') await viewMembers(query.q || '');
    else if (page === 'hot') await viewHot();
    else if (page === 'team') await viewTeam();
    else if (page === 'legal') viewLegal(id);
    else if (page === 'settings' && id === 'profile') await viewEditProfile();
    else if (page === 'admin' && id === 'panel') await viewPanel();
    else if (page === 'section' && id) await viewSection(id);
    else if (page === 'topic' && id) await viewTopic(id, keepScroll, query);
    else if (page === 'new' && id) await viewNew(id);
    else if (page === 'new') await viewPick();
    else if (page === 'player' && id) await viewPlayer(id);
    else if (page === 'my') await viewMy();
    else if (page === 'rules') viewRules();
    else if (page === 'media') viewMedia();
    else if (page === 'radio') await viewRadio();
    else if (page === 'obzvon') await viewObzvon();
    else if (page === 'mod-apply') await viewModApply();
    else if (page === 'admin' && id === 'users') await viewUsers();
    else if (page === 'admin' && ['roles', 'prefixes', 'sections'].includes(id)) await viewConfig(id, keepScroll);
    else await viewHome();
  } catch (e) {
    if (e === STALE || n !== nav) return;
    if (e.maintenance) { meta.site = Object.assign({}, meta.site, { maintenance: true }); showAuth(false); return showMaintenance(true); }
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
  const galleryShots = [
    { src: 'podolsk-game-police.webp', title: 'Отдел полиции', alt: 'Здание отдела полиции в Подольске' },
    { src: 'podolsk-game-winter-houses.webp', title: 'Зимний район', alt: 'Заснеженные жилые многоэтажки Подольска' },
    { src: 'podolsk-game-bus-stop.webp', title: 'Доска объявлений', alt: 'Доска объявлений в зимнем районе Подольска' },
    { src: 'podolsk-game-sports-ground.webp', title: 'Спортплощадка зимой', alt: 'Спортивная площадка во дворе зимой' }
  ];
  render(`
    <div class="hero">
      <h2>Добро пожаловать на форум Podolsk RP</h2>
      <p>Создайте персонажа, найдите работу, вступите в организацию и проживите свою историю в подмосковном городе.</p>
      <div class="hero-stats">${stat(o.stats.topics, 'тем')}${stat(o.stats.posts, 'сообщений')}${stat(o.stats.online, 'сейчас на форуме')}</div>
    </div>
    <section class="panel home-gallery">
      <div class="home-gallery-head"><div><span class="media-kicker">PODOLSK RP · В ГОРОДЕ</span><h2>Кадры из игры</h2><p class="muted small">Скриншоты улиц, районов и повседневной жизни города. Нажмите на снимок, чтобы рассмотреть его.</p></div><span class="gallery-count">${galleryShots.length} СКРИНШОТА</span></div>
      <div class="media-imgs home-gallery-grid">
        ${galleryShots.map(shot => `<button type="button" class="media-img home-gallery-shot" data-src="${esc(shot.src)}" data-alt="${esc(shot.alt)}" aria-label="Открыть скриншот: ${esc(shot.title)}"><img src="${esc(shot.src)}" alt="${esc(shot.alt)}" loading="lazy" decoding="async"><span>${esc(shot.title)}</span></button>`).join('')}
      </div>
    </section>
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
          ${o.online.length ? `<div class="chips">${o.online.map(u => `<a class="chip player-chip ${u.staff ? 'staff' : ''}" href="#/player/${esc(u.id)}" title="Открыть профиль · ${esc(u.role.name)}">${nick(u)}</a>`).join('')}</div>` : '<div class="muted small">Из участников сейчас никого нет.</div>'}
        </div>
        <div class="panel">
          <h2>🔥 Обсуждают сейчас</h2>
          ${o.hot && o.hot.length ? o.hot.map((t, i) => `<a class="hot-row" href="#/topic/${esc(t.id)}"><span class="hot-rank">${i + 1}</span><div class="grow"><b>${esc(t.title)}</b><span class="small">${esc(t.sectionTitle)} · <span class="hot-n">💬 ${t.recent} за неделю</span></span></div></a>`).join('') + '<a class="panel-link" href="#/hot">Все обсуждаемые темы →</a>' : '<div class="muted small">За последнюю неделю обсуждений не было.</div>'}
        </div>
        <div class="panel">
          <h2>Последние темы</h2>
          ${o.latest.length ? o.latest.map(t => `<div class="recent"><a href="#/topic/${esc(t.id)}"><b>${esc(t.title)}</b></a><span><a class="ulink" href="#/player/${esc(t.author.id)}">${nick(t.author)}</a> · ${when(t.lastAt)}</span></div>`).join('') : '<div class="muted small">Тем пока нет.</div>'}
        </div>
        <div class="panel">
          <h2>🛡 Команда проекта</h2>
          ${o.team && o.team.length ? o.team.map(u => `<a class="team-mini" href="#/player/${esc(u.id)}"><span class="av-wrap">${avatar(u.name, u.avatar, 'sm', u.deco)}${u.online ? '<i class="dot" title="На форуме"></i>' : ''}</span><div class="grow">${nick(u, 'b')}</div>${colorTag(u.role)}${u.roles && u.roles.length > 1 ? `<span class="small muted" title="${esc(u.roles.slice(1).map(r => r.name).join(', '))}">+${u.roles.length - 1}</span>` : ''}</a>`).join('') + '<a class="panel-link" href="#/team">Вся команда →</a>' : '<div class="muted small">Состав команды появится после первого входа персонала.</div>'}
        </div>
      </aside>
    </div>`);
}

/* ---------- игроки ---------- */
const memberCards = members => members.map(u => `<a href="#/player/${esc(u.id)}" class="card user-row member-link">${avatar(u.name, u.avatar, '', u.deco)}<div class="grow">${nick(u, 'b')} ${tagBadge(u)} ${u.online ? '<i class="dot" title="На форуме"></i>' : ''}${u.status ? `<span class="member-status">«${esc(u.status)}»</span>` : ''}<div class="small muted">Сообщений: ${u.posts}${u.since ? ' · с ' + day(u.since) : ''}${u.online ? ' · сейчас в сети' : u.lastSeenAt ? ' · был(а) ' + ago(u.lastSeenAt) : ''}${u.gameNick ? ' · в игре: ' + esc(u.gameNick) : ''}</div></div><span class="tags" style="margin:0;justify-content:flex-end">${roleTags(u)}</span></a>`).join('');
async function viewMembers(query = '') {
  const first = await get('/forum/members?q=' + enc(query));
  setTitle('Игроки'); setActive('members');
  render(`<div class="panel"><div class="toolbar"><div><h1>Игроки</h1><div class="muted small">Участники форума: ${first.total}</div></div><a href="#/team" class="btn">🛡 Команда проекта</a></div>
    <div class="search-box"><input id="mq" type="search" value="${esc(query)}" placeholder="Поиск по нику на форуме, Discord или игровому нику…" maxlength="40" autocomplete="off" aria-label="Поиск пользователей"></div>
    <div id="mres" class="members"></div></div>`);
  const box = $('#mres'), input = $('#mq');
  const draw = (r, q) => {
    box.innerHTML = (q ? `<div class="muted small" style="margin-bottom:6px">Найдено: ${r.members.length}</div>` : '') +
      (r.members.length ? memberCards(r.members) : q ? emptyBox('Никого не нашлось', `По запросу «${esc(q)}» участников нет. Проверьте написание ника.`) : emptyBox('Пока никого', 'Участники появятся после первого входа.'));
  };
  draw(first, query);
  let t, seq = 0;
  input.oninput = () => {
    clearTimeout(t);
    t = setTimeout(async () => {
      const q = input.value.trim(), mine = ++seq;
      history.replaceState(null, '', '#/members' + (q ? '?q=' + enc(q) : ''));
      try { const r = await api('GET', '/forum/members?q=' + enc(q)); if (mine === seq) draw(r, q); } catch (e) { toast(e.message, 'err'); }
    }, 220);
  };
  if (query) { input.focus(); input.setSelectionRange(query.length, query.length); }
}

/* ---------- обсуждаемые темы ---------- */
async function viewHot() {
  const { topics } = await get('/forum/hot');
  setTitle('Обсуждаемые темы'); setActive('hot');
  render(`${crumbs([{ t: 'Форум', href: '#/' }, { t: 'Обсуждаемое' }])}
    <div class="panel"><div class="toolbar"><div><h1>🔥 Обсуждаемые темы</h1><div class="muted small">Темы с наибольшим числом сообщений за последние 7 дней</div></div></div>
    ${topics.length ? topics.map((t, i) => `
      <a class="row topic" href="#/topic/${esc(t.id)}">
        <div><div class="title"><span class="hot-rank">${i + 1}</span>${flags(t)}<h3 style="margin:0">${esc(t.title)}</h3></div>
        <p>${nick(t.author)} · ${esc(t.sectionTitle)} · <span class="hot-n">💬 ${t.recent} за неделю</span></p></div>
        <div class="num"><b>${t.replies}</b><span>ответов</span></div>
        <div class="num views"><b>${t.views}</b><span>просмотров</span></div>
        <div class="last"><b>${esc(t.lastAuthor)}</b>${ago(t.lastAt)}</div>
      </a>`).join('') : emptyBox('Пока тихо', 'За последнюю неделю обсуждений не было — начните первым!')}
    </div>`);
}

/* ---------- команда проекта ---------- */
const ROLE_DESC = { owner: 'Руководство проекта', webdev: 'Разработка и поддержка сайта', admin: 'Администрация сервера', moderator: 'Модерация форума и игры', radiohost: 'Ведущие радио', helper: 'Помощь новичкам', mod_reviewer: 'Проверяющие анкет', obzvon_host: 'Проводящие обзвон' };
async function viewTeam() {
  const { groups = [] } = await get('/forum/team');
  setTitle('Команда проекта'); setActive('team');

  const uniqMap = new Map();
  groups.forEach(g => (g.members || []).forEach(u => {
    if (!uniqMap.has(u.id)) uniqMap.set(u.id, u);
  }));
  const totalUnique = uniqMap.size;
  const onlineUnique = Array.from(uniqMap.values()).filter(u => u.online).length;

  let activeRole = 'all';
  let onlyOnline = false;
  let searchQuery = '';

  const renderCard = (u, roleColor) => {
    const extraRoles = Array.isArray(u.roles) ? u.roles.slice(1, 3) : [];
    const moreRoles = Array.isArray(u.roles) && u.roles.length > 3 ? u.roles.length - 3 : 0;
    const gtagHtml = u.gtag && u.gtag.tag ? `<span class="team-gtag">${esc(u.gtag.tag)}</span>` : '';
    return `
      <a class="team-card" href="#/player/${esc(u.id)}" style="--role-color:${esc(roleColor)}">
        <div class="team-card-top">
          <span class="av-wrap">${avatar(u.name, u.avatar, 'lg', u.deco)}${u.online ? '<i class="dot" title="На форуме"></i>' : ''}</span>
          <div class="grow">
            <div class="team-card-name-row">
              ${nick(u, 'b')}
              ${gtagHtml}
            </div>
            ${u.status
              ? `<span class="member-status" title="${esc(u.status)}">«${esc(u.status)}»</span>`
              : `<span class="member-status muted">Участник команды Podolsk RP</span>`}
          </div>
          <span class="team-card-arrow material-symbols-outlined" aria-hidden="true">arrow_forward</span>
        </div>
        <div class="team-card-foot">
          <div class="team-card-tags">
            ${u.online
              ? '<span class="team-online-pill"><i></i> В сети</span>'
              : `<span class="team-since-pill">${u.since ? 'С нами с ' + day(u.since) : 'В команде'}</span>`}
            ${extraRoles.map(r => `<span class="team-extra-role" style="--rc:${esc(r.color)}">${esc(r.name)}</span>`).join('')}
            ${moreRoles ? `<span class="team-extra-role">+${moreRoles}</span>` : ''}
          </div>
        </div>
      </a>`;
  };

  render(`
    <div class="team-page" id="teamPage">
      <div class="panel team-hero">
        <div class="team-hero-main">
          ${crumbs([{ t: 'Форум', href: '#/' }, { t: 'Команда проекта' }])}
          <span class="team-kicker">PODOLSK RP · СОСТАВ ПРОЕКТА</span>
          <h1>🛡 Команда проекта</h1>
          <p class="muted small">Владельцы, разработчики, администрация, модерация и ведущие радио, которые поддерживают порядок и развивают проект.</p>
        </div>
        <div class="team-hero-stats">
          <div class="team-stat">
            <b>${totalUnique}</b>
            <span>В команде</span>
          </div>
          <div class="team-stat online">
            <b><i class="team-stat-dot"></i>${onlineUnique}</b>
            <span>Сейчас онлайн</span>
          </div>
          <div class="team-stat">
            <b>${groups.length}</b>
            <span>Отделов</span>
          </div>
        </div>
        <div class="team-safety-note">
          <span class="material-symbols-outlined" aria-hidden="true">verified_user</span>
          <span>Команда проекта никогда не просит пароли, коды подтверждения и данные от аккаунтов. По вопросам наказаний обращайтесь в поддержку.</span>
        </div>
      </div>

      ${groups.length ? `
        <div class="panel team-controls">
          <div class="team-pills" id="teamRolePills">
            <button type="button" class="team-pill active" data-role="all">Все <span>${totalUnique}</span></button>
            ${groups.map(g => `
              <button type="button" class="team-pill" data-role="${esc(g.role.id)}" style="--rc:${esc(g.role.color)}">
                <i class="team-pill-dot"></i>${esc(g.role.name)} <span>${g.members.length}</span>
              </button>
            `).join('')}
          </div>
          <div class="team-controls-right">
            <button type="button" class="team-online-toggle" id="teamOnlineToggle" aria-pressed="false">
              <i class="team-stat-dot"></i> Только онлайн
            </button>
            <div class="team-search-wrap">
              <span class="material-symbols-outlined" aria-hidden="true">search</span>
              <input type="search" id="teamSearch" class="team-search" placeholder="Поиск по нику…">
            </div>
          </div>
        </div>
        <div id="teamGroupsHost" class="team-groups-host"></div>
      ` : `<div class="panel">${emptyBox('Состав пока не указан', 'Участники команды появятся после первого входа.')}</div>`}
    </div>
  `);

  const host = $('#teamGroupsHost');
  if (!host) return;

  const paintGroups = () => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = groups
      .filter(g => activeRole === 'all' || g.role.id === activeRole)
      .map(g => {
        const members = (g.members || []).filter(u => {
          if (onlyOnline && !u.online) return false;
          if (!q) return true;
          const hay = `${u.name || ''} ${u.status || ''} ${g.role.name || ''}`.toLowerCase();
          return hay.includes(q);
        });
        return { role: g.role, members };
      })
      .filter(g => g.members.length > 0);

    if (!filtered.length) {
      host.innerHTML = `<div class="panel">${emptyBox('Никого не найдено', 'Попробуйте сбросить фильтр или изменить поисковый запрос.')}</div>`;
      return;
    }

    host.innerHTML = filtered.map(g => {
      const onlineCnt = g.members.filter(m => m.online).length;
      return `
        <section class="panel team-group" style="--role-color:${esc(g.role.color)}">
          <div class="team-group-head">
            <div class="team-group-title">
              ${colorTag(g.role)}
              <div>
                <h2>${esc(ROLE_DESC[g.role.id] || g.role.name)}</h2>
              </div>
            </div>
            <div class="team-group-meta">
              ${onlineCnt ? `<span class="team-group-online"><i></i>${onlineCnt} в сети</span>` : ''}
              <span class="team-group-count">${g.members.length} чел.</span>
            </div>
          </div>
          <div class="team-grid">
            ${g.members.map(u => renderCard(u, g.role.color)).join('')}
          </div>
        </section>`;
    }).join('');
  };

  paintGroups();

  $$('#teamRolePills .team-pill').forEach(btn => {
    btn.onclick = () => {
      activeRole = btn.dataset.role || 'all';
      $$('#teamRolePills .team-pill').forEach(b => b.classList.toggle('active', b === btn));
      paintGroups();
    };
  });

  const onlineBtn = $('#teamOnlineToggle');
  if (onlineBtn) {
    onlineBtn.onclick = () => {
      onlyOnline = !onlyOnline;
      onlineBtn.classList.toggle('active', onlyOnline);
      onlineBtn.setAttribute('aria-pressed', onlyOnline ? 'true' : 'false');
      paintGroups();
    };
  }

  const searchInp = $('#teamSearch');
  if (searchInp) {
    searchInp.oninput = () => {
      searchQuery = searchInp.value || '';
      paintGroups();
    };
  }
}

/* ---------- профиль игрока ---------- */
async function viewPlayer(id, keepScroll = false) {
  const { profile: u } = await get('/forum/members/' + enc(id));
  setTitle('Профиль · ' + u.name); setActive('members');
  const roleIcons = ROLE_ICONS;
  const canGrant = r => me && (me.role.id === 'owner' || r.rank < me.role.rank);
  const roleEditor = u.canManageRoles ? `<section class="panel profile-activity role-editor">
      <div class="toolbar"><div><h2>Роли участника</h2><div class="muted small">Изменения синхронизируются с Discord в обе стороны. Роли с пометкой Discord ↔ сейчас привязаны к серверу.</div></div></div>
      <form id="profileRolesForm"><div class="role-checks">${meta.roles.slice().sort((a, b) => b.rank - a.rank).map(r => {
        const synced = (u.discordRoleIds || []).includes(r.id);
        return `<label class="role-check ${canGrant(r) ? '' : 'locked'}" style="--rc:${esc(r.color)}" ${synced ? 'title="Синхронизировано с Discord (можно менять)"' : ''}>
        <input type="checkbox" name="roleIds" value="${esc(r.id)}" ${u.roleIds.includes(r.id) ? 'checked' : ''} ${canGrant(r) ? '' : 'disabled'}>
        <span>${esc(r.emoji || ROLE_ICONS[r.id] || '')} ${esc(r.name)}${synced ? '<small class="role-sync-source">Discord ↔</small>' : ''}</span></label>`;
      }).join('')}</div>
        <div class="btnrow"><button type="submit" class="primary sm">Сохранить роли</button>${DEMO ? '' : '<button type="button" class="sm" id="syncUserDiscordRoles">🔄 Синхронизировать с Discord</button>'}</div></form>
    </section>` : '';
  const roleNames = { owner: 'Команда проекта', webdev: 'Разработка сайта', admin: 'Администрация', moderator: 'Модерация', helper: 'Поддержка', leader: 'Лидер организации', media: 'Медиа-команда', player: 'Игрок проекта' };
  const d = u.discord || {};
  // Цвет профиля: свой цвет на форуме, иначе — цвет баннера из Discord.
  const accent = isHex(u.accent) ? u.accent : isHex(d.bannerColor) ? d.bannerColor : '';
  const badges = (d.badges || []).map(b => DISCORD_BADGES[b]).filter(Boolean);
  if (d.nitro) badges.unshift(['💎', 'Discord Nitro']);
  render(`
    ${crumbs([{ t: 'Игроки', href: '#/members' }, { t: u.name }])}
    ${d.banner ? `<div class="profile-banner" style="background-image:url('${esc(d.banner)}')" role="img" aria-label="Баннер из Discord"></div>` : ''}
    <section class="panel profile-head profile-hero ${accent ? 'accented' : ''} ${d.banner ? 'has-banner' : ''}" ${accent ? `style="--accent-c:${accent}"` : ''}>
      <div class="profile-avatar">${avatar(u.name, u.avatar, 'xl', d.deco)}</div>
      <div class="profile-info">
        <div class="profile-kicker">ЛИЧНОЕ ДЕЛО ИГРОКА</div>
        <h1>${nick(u)} ${tagBadge({ gtag: d.gtag })} ${u.online ? '<i class="dot" title="Сейчас на форуме"></i>' : ''}</h1>
        ${u.status ? `<p class="profile-status">«${esc(u.status)}»</p>` : ''}
        ${badges.length ? `<div class="dbadges" aria-label="Значки Discord">${badges.map(([i, t]) => `<span class="dbadge" title="${esc(t)}">${i}<em>${esc(t)}</em></span>`).join('')}</div>` : ''}
        <div class="profile-facts">${u.gameNick ? `<span class="tag">🎮 Игровой ник: ${esc(u.gameNick)}</span>` : ''}${u.discordName ? `<span class="tag">Discord: @${esc(u.discordName)}</span>` : ''}${d.syncedAt ? `<span class="tag" title="Аватар, украшение, баннер и значки берутся из Discord">🔄 Синхронизировано с Discord ${ago(d.syncedAt)}</span>` : ''}</div>
        <div class="profile-role" style="--role-color:${esc(u.role.color)}"><span>${esc(u.role.emoji || roleIcons[u.role.id] || '🎮')}</span><div><b>${esc(u.role.name)}</b><small>${roleNames[u.role.id] || 'Участник сообщества'}</small></div></div>
        ${u.roles && u.roles.length > 1 ? `<div class="tags" style="margin-top:8px"><span class="small muted" style="align-self:center">Также:</span>${u.roles.slice(1).map(colorTag).join('')}</div>` : ''}
        <div class="profile-stats">
          <div><b>${u.posts}</b><span>сообщений</span></div>
          <div><b>${u.topics}</b><span>создано тем</span></div>
          <div><b>${u.since ? day(u.since) : '—'}</b><span>на форуме с</span></div>
          <div><b>${u.online ? 'В сети' : 'Не в сети'}</b><span>статус</span></div>
          <div><b title="${u.lastSeenAt ? esc(fullDate(u.lastSeenAt)) : ''}">${u.lastSeenAt ? ago(u.lastSeenAt) : '—'}</b><span>последний визит</span></div>
        </div>
      </div>
      ${u.isMe && !me.banned ? `<div class="profile-actions btnrow flush" style="flex-direction:column;align-items:stretch"><a class="btn" href="#/settings/profile">✏️ Редактировать профиль</a>${DEMO ? '' : '<button type="button" class="sm" id="dSync">🔄 Обновить из Discord</button>'}</div>` : ''}
    </section>
    ${roleEditor}
    ${u.about ? `<section class="panel profile-activity"><h2>О себе</h2><p class="profile-about">${formatMessage(u.about)}</p></section>` : u.isMe ? `<section class="panel profile-activity">${emptyBox('Расскажите о себе', '<a href="#/settings/profile">Заполните профиль</a> — добавьте статус, игровой ник и пару слов о себе.')}</section>` : ''}
    <section class="panel profile-activity"><div class="toolbar"><h2>Последние темы игрока</h2><div class="btnrow flush"><span class="tag">${u.topics} всего</span>${u.canDeleteTopics && u.topics > 0 ? `<button type="button" class="sm danger" id="deleteAllUserTopics">🗑 Удалить все темы</button>` : ''}${u.canDeleteTopics && u.id !== me.id ? `<button type="button" class="sm danger" id="deleteAllFromUser" title="Удалить темы, сообщения, тикеты, медиа-заявки и активность на радио">🧹 Удалить всё от игрока</button>` : ''}</div></div>
      ${u.recentTopics.length ? u.recentTopics.map(t => `<a class="recent profile-topic" href="#/topic/${esc(t.id)}"><b>${esc(t.title)}</b><span>${esc(t.sectionTitle)} · ${ago(t.createdAt)} · ${t.replies} ответов</span></a>`).join('') : emptyBox('Пока без тем', 'Когда игрок создаст свою первую тему, она появится здесь.')}
    </section>`, keepScroll);
  const roleForm = $('#profileRolesForm');
  if (roleForm) roleForm.onsubmit = async e => {
    e.preventDefault();
    const roleIds = $$('input[name="roleIds"]:checked', roleForm).map(input => input.value);
    let res = null;
    if (await act(e.submitter, async () => { res = await api('POST', '/admin/users/' + enc(u.id) + '/roles', { roleIds }); }, '')) {
      if (res && res.discordSync && !res.discordSync.ok && res.discordSync.reason) {
        toast('На форуме сохранено, но в Discord не выдано: ' + res.discordSync.reason, 'err');
      } else if (res && res.discordSync && res.discordSync.pushed > 0) {
        toast('Роли обновлены на форуме и в Discord', 'ok');
      } else {
        toast('Роли обновлены', 'ok');
      }
      await viewPlayer(id, true);
    }
  };
  const syncUserBtn = $('#syncUserDiscordRoles');
  if (syncUserBtn) syncUserBtn.onclick = async () => {
    let res = null;
    if (await act(syncUserBtn, async () => { res = await api('POST', '/admin/users/' + enc(u.id) + '/sync-discord', {}); }, '')) {
      toast(res && res.changed ? 'Роли и профиль обновлены из Discord' : 'Роли уже актуальны', 'ok');
      await viewPlayer(id, true);
    }
  };
  const delTopicsBtn = $('#deleteAllUserTopics');
  if (delTopicsBtn) delTopicsBtn.onclick = async () => {
    if (!confirm(`Удалить ВСЕ темы игрока ${u.name} (${u.topics} шт.)? Это действие нельзя отменить.`)) return;
    let res = null;
    if (await act(delTopicsBtn, async () => { res = await api('POST', '/admin/users/' + enc(u.id) + '/delete-topics', {}); }, '')) {
      toast(`Удалено тем: ${res ? res.deletedTopics : 0}`, 'ok');
      await viewPlayer(id, true);
    }
  };
  const delAllBtn = $('#deleteAllFromUser');
  if (delAllBtn) delAllBtn.onclick = async () => {
    if (!confirm(`Удалить ВСЁ от игрока ${u.name}?\nБудут удалены: темы, сообщения, тикеты поддержки, медиа-заявки, заказы/приветы/жалобы на радио и файлы. Это действие нельзя отменить.`)) return;
    let res = null;
    if (await act(delAllBtn, async () => { res = await api('POST', '/admin/users/' + enc(u.id) + '/delete-all', {}); }, '')) {
      const r = res || {};
      toast(`Удалено: ${r.totalDeleted || 0} (тем: ${r.deletedTopics || 0}, сообщений: ${r.deletedPosts || 0}, тикетов: ${r.deletedTickets || 0})`, 'ok');
      await viewPlayer(id, true);
    }
  };
  const sync = $('#dSync');
  if (sync) sync.onclick = async () => {
    if (await act(sync, async () => {
      const r = await fetch('/api/forum/profile/sync', { method: 'POST', credentials: 'same-origin' });
      const x = await r.json().catch(() => ({})); if (!r.ok) throw new Error(x.error || 'Ошибка ' + r.status);
    }, 'Профиль обновлён из Discord')) route(true);
  };
}
/** Значки Discord (public_flags). Иконки — эмодзи, официальные картинки Discord не используем. */
const DISCORD_BADGES = {
  staff: ['🛠️', 'Сотрудник Discord'], partner: ['🤝', 'Партнёр Discord'], hypesquad: ['🎉', 'HypeSquad Events'],
  bug_hunter: ['🐛', 'Охотник за багами'], bug_hunter_2: ['🐞', 'Охотник за багами (золото)'],
  hs_bravery: ['🟣', 'HypeSquad Bravery'], hs_brilliance: ['🟠', 'HypeSquad Brilliance'], hs_balance: ['🟢', 'HypeSquad Balance'],
  early_supporter: ['⭐', 'Ранний сторонник'], verified_dev: ['🧩', 'Ранний верифицированный разработчик'],
  certified_mod: ['🛡️', 'Выпускник программы модераторов'], active_dev: ['⚙️', 'Активный разработчик']
};

/* ---------- редактирование своего профиля ---------- */
/** Готовые градиенты для ников (в духе градиентных ролей Discord). */
const NAME_PRESETS = [['#6ea8ff', '#c084fc'], ['#f472b6', '#facc15'], ['#22d3ee', '#34d399'], ['#f97316', '#ef4444'], ['#a78bfa', '#38bdf8'], ['#fde68a', '#d4af37'], ['#ff7ab8', '#7c3aed'], ['#e2e8f0', '#64748b']];
const ACCENTS = ['#6ea8ff', '#22d3ee', '#3fb950', '#d4af37', '#f0883e', '#f85149', '#ff7ab8', '#bc8cff'];
async function viewEditProfile() {
  if (!me) { session.set('prpBack', '#/settings/profile'); return location.replace('#/login'); }
  const { profile: p } = await get('/forum/profile');
  setTitle('Редактировать профиль'); setActive('members');
  render(`${crumbs([{ t: 'Игроки', href: '#/members' }, { t: me.name, href: '#/player/' + me.id }, { t: 'Редактирование' }])}
    <div class="edit-grid">
      <div class="panel">
        <h1>✏️ Редактировать профиль</h1>
        <div class="muted small">Аватар и имя Discord обновляются автоматически при каждом входе. Остальное — на ваше усмотрение.</div>
        <form id="profForm">
          <div class="field"><label for="pfName">Ник на форуме</label><input id="pfName" name="forumName" maxlength="32" value="${esc(p.forumName)}" placeholder="${esc(p.discordName)}"><div class="hint">Пусто — будет использоваться имя из Discord (${esc(p.discordName)}). 2–32 символа.</div></div>
          <div class="field"><label for="pfStatus">Статус</label><input id="pfStatus" name="status" maxlength="80" value="${esc(p.status)}" placeholder="Например: Ищу напарника для работы такси"><div class="counter"><span id="pfStatusC">${p.status.length}</span> / 80</div></div>
          <div class="field"><label for="pfGame">Игровой ник</label><input id="pfGame" name="gameNick" maxlength="32" value="${esc(p.gameNick)}" placeholder="Имя_Фамилия"></div>
          <div class="field"><label for="pfAbout">О себе</label><textarea id="pfAbout" name="about" maxlength="1000" rows="6" placeholder="Пара слов о себе, своём персонаже или организации">${esc(p.about)}</textarea><div class="counter"><span id="pfAboutC">${p.about.length}</span> / 1000</div></div>
          <div class="field"><label>Цвет ника</label>
            <div class="nc-modes" role="radiogroup" aria-label="Вид ника">
              ${[['role', 'Как у роли'], ['solid', 'Один цвет'], ['grad', 'Градиент'], ['anim', '✨ Переливание']].map(([v, t]) => `<button type="button" class="nc-mode" data-mode="${v}" role="radio">${t}</button>`).join('')}
            </div>
            <div class="nc-colors">
              <label class="nc-pick">Цвет 1<input type="color" id="nc1" value="${esc(p.nameColor || '#6ea8ff')}"></label>
              <label class="nc-pick" id="nc2wrap">Цвет 2<input type="color" id="nc2" value="${esc(p.nameColor2 || '#c084fc')}"></label>
              <div class="nc-presets">${NAME_PRESETS.map(([a, b]) => `<button type="button" class="nc-preset" data-a="${a}" data-b="${b}" style="background:linear-gradient(90deg,${a},${b})" aria-label="Градиент ${a} → ${b}"></button>`).join('')}</div>
            </div>
            <div class="hint">«Как у роли» — ник окрашивается цветом вашей основной роли, как в Discord.</div>
          </div>
          <div class="field"><label>Цвет оформления профиля</label>
            <div class="color-row" id="pfColors">
              <button type="button" class="swatch" data-c="" aria-label="Без цвета" aria-pressed="${!p.accent}" style="background:var(--surface-3)"></button>
              ${ACCENTS.map(c => `<button type="button" class="swatch" data-c="${c}" aria-label="Цвет ${c}" aria-pressed="${p.accent === c}" style="background:${c}"></button>`).join('')}
              <input type="color" id="pfColor" value="${esc(p.accent || '#6ea8ff')}" aria-label="Свой цвет" style="width:54px">
            </div>
          </div>
          <div class="btnrow"><button type="submit" class="primary">Сохранить изменения</button><a class="btn" href="#/player/${esc(me.id)}">Отмена</a></div>
        </form>
      </div>
      <aside class="edit-preview">
        <div class="panel"><h2>Предпросмотр</h2><div id="pfPreview"></div></div>
      </aside>
    </div>`);
  let accent = p.accent || '';
  let mode = !p.nameColor ? 'role' : !p.nameColor2 ? 'solid' : p.nameAnim ? 'anim' : 'grad';
  const f = $('#profForm');
  const nameStyle = () => mode === 'role' ? p.roleStyle
    : { c: $('#nc1').value, c2: mode === 'solid' ? '' : $('#nc2').value, anim: mode === 'anim' };
  const setMode = m => {
    mode = m;
    $$('.nc-mode', f).forEach(b => b.setAttribute('aria-checked', String(b.dataset.mode === m)));
    $('.nc-colors', f).classList.toggle('hidden', m === 'role');
    $('#nc2wrap').classList.toggle('hidden', m === 'solid');
    $('.nc-presets', f).classList.toggle('hidden', m === 'solid');
    preview();
  };
  const preview = () => {
    const name = $('#pfName').value.trim() || p.discordName, status = $('#pfStatus').value.trim(), game = $('#pfGame').value.trim();
    const d = p.discord || {};
    $('#pfPreview').innerHTML = `<div class="preview-card" style="--accent-c:${accent || d.bannerColor || '#6ea8ff'}"><div class="pc-top" ${d.banner ? `style="background:url('${esc(d.banner)}') center/cover"` : ''}></div><div class="pc-body">${avatar(name, p.avatar, 'lg', d.deco)}
      ${paint(name, nameStyle(), 'b', 'nick pv-name')}${status ? `<span class="member-status">«${esc(status)}»</span>` : ''}
      <div class="tags">${roleTags(p)}${game ? `<span class="tag">🎮 ${esc(game)}</span>` : ''}</div></div></div>`;
    $('#pfStatusC').textContent = $('#pfStatus').value.length; $('#pfAboutC').textContent = $('#pfAbout').value.length;
  };
  const pick = c => { accent = c; $$('.swatch', f).forEach(b => b.setAttribute('aria-pressed', String(b.dataset.c === c))); preview(); };
  $$('.swatch', f).forEach(b => b.onclick = () => pick(b.dataset.c));
  $('#pfColor').oninput = e => pick(e.target.value);
  $$('.nc-mode', f).forEach(b => b.onclick = () => setMode(b.dataset.mode));
  $$('.nc-preset', f).forEach(b => b.onclick = () => { $('#nc1').value = b.dataset.a; $('#nc2').value = b.dataset.b; if (mode === 'role' || mode === 'solid') setMode('anim'); else preview(); });
  f.oninput = preview; setMode(mode);
  f.onsubmit = e => {
    e.preventDefault();
    const ns = mode === 'role' ? { nameColor: '', nameColor2: '', nameAnim: false } : { nameColor: $('#nc1').value, nameColor2: mode === 'solid' ? '' : $('#nc2').value, nameAnim: mode === 'anim' };
    act(e.submitter, async () => {
      await api('PATCH', '/forum/profile', Object.assign({ forumName: $('#pfName').value, status: $('#pfStatus').value, gameNick: $('#pfGame').value, about: $('#pfAbout').value, accent }, ns));
      location.hash = '#/player/' + enc(me.id);
    }, 'Профиль сохранён');
  };
}

/* ---------- панель управления ---------- */
async function viewPanel() {
  if (!hasPanel()) return render(`<div class="panel">${emptyBox('Нет доступа', 'Панель управления доступна только команде проекта.')}</div>`);
  const s = meta.site || {};
  const restartDefault = new Date(Date.now() + 15 * 60 * 1000);
  const restartDefaultValue = new Date(restartDefault.getTime() - restartDefault.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  setTitle('Панель управления'); setActive('none');
  if (can('notify')) await loadNotifs();
  const tiles = [
    can('users') && ['admin/users', '👥', 'Участники', 'Роли и блокировки'],
    can('settings') && ['admin/roles', '🎖', 'Роли', 'Названия, цвета, права'],
    can('settings') && ['admin/prefixes', '🏷', 'Префиксы', 'Статусы тем'],
    can('settings') && ['admin/sections', '🗂', 'Разделы', 'Структура форума'],
    ['team', '🛡', 'Команда', 'Публичный список персонала']
  ].filter(Boolean);
  render(`${crumbs([{ t: 'Форум', href: '#/' }, { t: 'Панель управления' }])}
    <div class="panel"><h1>🧭 Панель управления</h1><div class="muted small">Вы вошли как ${esc(me.name)} · <span class="tags" style="margin:0">${roleTags(me)}</span></div>
      <div class="cp-grid">${tiles.map(([h, i, t, d]) => `<a class="cp-tile" href="#/${h}"><span>${i}</span><b>${t}</b><small>${d}</small></a>`).join('')}</div>
    </div>
    ${can('notify') ? `
    <div class="panel" id="notifPanel">
      <h2>🔔 Уведомления для всех</h2>
      <div class="muted small">Появятся в колокольчике у всех участников и гостей. Тем, кто сейчас на форуме, придёт всплывающее оповещение.</div>
      <form id="ntForm">
        <div class="field"><label>Тип уведомления</label>
          <div class="nt-types" role="group" aria-label="Тип уведомления">${Object.entries(NOTE_TYPES).map(([k, t], i) => `<button type="button" class="nt-type" style="--nc:${t.c}" data-t="${k}" aria-pressed="${i === 0}">${t.ico} ${t.label}</button>`).join('')}</div>
          <div class="hint">«Обновление» — для выхода новой версии, остальные типы — для всего прочего.</div></div>
        <div class="grid-form field">
          <div class="wide"><label for="ntTitle">Заголовок</label><input id="ntTitle" maxlength="80" minlength="3" required placeholder="Например: Вышло обновление форума"></div>
          <div class="wide"><label for="ntText">Текст (необязательно)</label><textarea id="ntText" maxlength="500" rows="3" placeholder="Коротко, что изменилось или что нужно знать"></textarea></div>
          <div class="wide"><label for="ntLink">Ссылка (необязательно)</label><input id="ntLink" maxlength="300" placeholder="#/rules или https://…"><div class="hint">Внутри форума: #/rules, #/team, #/topic/t1002. Внешняя ссылка — полностью, с https://</div></div>
        </div>
        <label>Так увидят участники</label>
        <div class="nt-prev" id="ntPrev"></div>
        <div class="btnrow"><button type="submit" class="primary">🔔 Отправить всем</button></div>
      </form>
      <h2 style="margin-top:22px">Отправленные</h2>
      <div id="ntSent"></div>
    </div>` : ''}
    ${me.canMaintenance ? `
    <div class="panel">
      <h2>⚙️ Технические работы</h2>
      <div class="maint-ctl ${s.maintenance ? 'on' : ''}">
        <div class="toolbar"><span class="state-pill"><i></i>${s.maintenance ? 'Режим технических работ ВКЛЮЧЁН' : 'Форум работает в обычном режиме'}</span>
          ${s.maintenance && s.maintenanceSince ? `<span class="small muted">с ${fullDate(s.maintenanceSince)}</span>` : ''}</div>
        <p class="muted small" style="margin:0 0 12px">${s.maintenance
          ? 'Обычные посетители видят страницу «Технические работы. Пожалуйста, подождите». Персонал проекта продолжает пользоваться форумом.'
          : 'После включения все обычные посетители увидят страницу ожидания. У персонала останется полный доступ. Состояние сохраняется в базе и переживает перезапуск сервера.'}</p>
        <div class="field"><label for="mMsg">Сообщение для посетителей (необязательно)</label><textarea id="mMsg" maxlength="300" rows="3" placeholder="Например: Обновляем систему жалоб. Ориентировочно до 18:00 МСК.">${esc(s.maintenanceMsg)}</textarea></div>
        <div class="field"><label for="restartAt">Время технического рестарта</label><input id="restartAt" type="datetime-local" value="${restartDefaultValue}" required><div class="hint">Время отображается в вашем часовом поясе. После отправки участники увидят обратный отсчёт.</div></div>
        <div class="btnrow">${s.maintenance
          ? '<button type="button" class="big maint-off" id="mToggle" data-on="">✅ Отключить технические работы</button><button type="button" class="sm" id="mSave">Обновить сообщение</button>'
          : '<button type="button" class="big maint-on" id="mToggle" data-on="1">🛠 Включить технические работы</button>'}
          <button type="button" class="warning sm" id="restartNotice">📣 Предупредить о техническом рестарте</button></div>
      </div>
      <div class="muted small" style="margin-top:10px">Доступно только ролям «Владелец» и «Web Developer».</div>
    </div>
    <div class="panel">
      <h2>🎆 Секретный запуск: 2027 год</h2>
      <div class="muted small" style="margin-bottom:10px">При нажатии у всех посетителей форума экран мгновенно преобразится в праздничное шоу «2027», запустятся фейерверки и заиграет новогодняя музыка.</div>
      <div class="btnrow">
        <button type="button" class="big ${s.ny2027Active ? 'maint-off' : 'primary'}" id="ny2027PanelToggle" data-on="${s.ny2027Active ? '' : '1'}">${s.ny2027Active ? '⏹ Завершить событие 2027' : '🎆 Запустить 2027 год для всех'}</button>
      </div>
      <div class="muted small" style="margin-top:8px">Скрытая горячая клавиша: тройной клик по плашке «2027 · Зима» в шапке сайта.</div>
    </div>
    <div class="panel">
      <h2>💾 Хранилище данных</h2>
      <div id="storageBox" class="muted small">${DEMO ? 'В демо-режиме данные хранятся только в этом браузере.' : 'Проверяем…'}</div>
    </div>
    <div class="panel">
      <h2>🔗 Ссылки сообщества</h2>
      <div class="muted small">Используются в кнопках внизу сайта и на странице технических работ.</div>
      <form id="siteForm" class="grid-form field">
        <div><label for="sDs">Discord</label><input id="sDs" type="url" maxlength="200" value="${esc(s.discordUrl)}" placeholder="https://discord.gg/..."></div>
        <div><label for="sTg">Telegram</label><input id="sTg" type="url" maxlength="200" value="${esc(s.telegramUrl)}" placeholder="https://t.me/..."></div>
        <div class="wide"><button type="submit" class="primary">Сохранить ссылки</button></div>
      </form>
    </div>` : ''}`);
  if (me.canMaintenance && !DEMO) loadStorage();
  if (can('notify')) mountNotifForm();
  const nyBtn = $('#ny2027PanelToggle');
  if (nyBtn) nyBtn.onclick = async () => {
    const on = !!nyBtn.dataset.on;
    await toggleNy2027Global(on, nyBtn);
    reload();
  };
  const tg = $('#mToggle');
  if (tg) tg.onclick = async () => {
    const on = !!tg.dataset.on;
    if (on && !confirm('Включить технические работы? Все обычные посетители увидят страницу ожидания.')) return;
    if (await act(tg, () => api('POST', '/admin/maintenance', { enabled: on, message: $('#mMsg').value }), on ? 'Технические работы включены' : 'Технические работы отключены')) reload();
  };
  const ms = $('#mSave');
  if (ms) ms.onclick = async () => { if (await act(ms, () => api('POST', '/admin/maintenance', { enabled: true, message: $('#mMsg').value }), 'Сообщение обновлено')) reload(); };
  const rn = $('#restartNotice');
  if (rn) rn.onclick = async () => {
    const restartAt = new Date($('#restartAt').value).getTime();
    if (!Number.isSafeInteger(restartAt) || restartAt <= Date.now()) return toast('Укажите будущее время рестарта', 'err');
    if (!confirm(`Предупредить всех о техническом рестарте ${fullDate(restartAt)}?`)) return;
    const notice = { type: 'important', title: 'Технический рестарт', text: 'Запланирован технический рестарт. Сохраните важные данные: форум и игровые сервисы могут ненадолго стать недоступными.', restartAt };
    if (await act(rn, () => api('POST', '/admin/notifications', notice), 'Игроки предупреждены о техническом рестарте')) reload();
  };
  const sf = $('#siteForm');
  if (sf) sf.onsubmit = async e => { e.preventDefault(); if (await act(e.submitter, () => api('POST', '/admin/site', { discordUrl: $('#sDs').value.trim(), telegramUrl: $('#sTg').value.trim() }), 'Ссылки сохранены')) reload(); };
}

/* Форма отправки уведомления в панели управления. */
function mountNotifForm() {
  const form = $('#ntForm'); if (!form) return;
  let type = 'update';
  const prev = () => {
    const t = $('#ntTitle').value.trim() || 'Заголовок уведомления';
    $('#ntPrev').innerHTML = noteHtml({ type, title: t, text: $('#ntText').value.trim(), link: '', createdAt: Date.now() }, true).replace(/^<a /, '<div ').replace(/<\/a>$/, '</div>');
  };
  const drawSent = () => {
    $('#ntSent').innerHTML = notif.items.length ? notif.items.map(n => `<div class="nt-sent">${noteHtml(n, false).replace(/^<a /, '<div ').replace(/<\/a>$/, '</div>')}<button type="button" class="danger sm" data-del="${esc(n.id)}" style="margin-right:12px">Удалить</button></div>`).join('') : '<div class="muted small">Вы ещё ничего не отправляли.</div>';
  };
  $('.nt-types', form).onclick = e => {
    const b = e.target.closest('.nt-type'); if (!b) return;
    type = b.dataset.t; $$('.nt-type', form).forEach(x => x.setAttribute('aria-pressed', String(x === b))); prev();
  };
  $('#ntTitle').oninput = prev; $('#ntText').oninput = prev;
  form.onsubmit = async e => {
    e.preventDefault();
    if (await act(e.submitter, () => api('POST', '/admin/notifications', { type, title: $('#ntTitle').value, text: $('#ntText').value, link: $('#ntLink').value.trim() }), 'Уведомление отправлено всем')) {
      $('#ntTitle').value = ''; $('#ntText').value = ''; $('#ntLink').value = '';
      await loadNotifs(); prev(); drawSent();
    }
  };
  $('#ntSent').onclick = async e => {
    const b = e.target.closest('[data-del]'); if (!b || !confirm('Удалить это уведомление у всех?')) return;
    if (await act(b, () => api('DELETE', '/admin/notifications/' + enc(b.dataset.del)), 'Уведомление удалено')) { await loadNotifs(); drawSent(); }
  };
  prev(); drawSent();
}

/* Состояние базы: куда пишутся данные, когда было последнее сохранение, были ли ошибки. */
async function loadStorage() {
  const box = $('#storageBox'); if (!box) return;
  let s;
  try {
    const r = await fetch('/api/admin/storage', { credentials: 'same-origin', cache: 'no-store' });
    const d = await r.json(); if (!r.ok) throw new Error(d.error || 'Ошибка ' + r.status); s = d.storage;
  } catch (e) { box.innerHTML = `<div class="notice err">Не удалось получить состояние хранилища: ${esc(e.message)}</div>`; return; }
  if (!$('#storageBox')) return;
  const pg = s.kind === 'postgres';
  const danger = !pg && s.onRailway;
  const verdict = danger
    ? `<div class="notice err"><b>Данные НЕ сохраняются надёжно.</b> На Railway не подключён PostgreSQL (нет переменной <code>DATABASE_URL</code>), поэтому форум пишет в файл внутри контейнера — Railway стирает его при каждом деплое и перезапуске. Отсюда пропадающие роли и правки.<br>Исправление: Railway → сервис форума → Variables → <b>New Variable</b> → <code>DATABASE_URL</code> = <code>\${{Postgres.DATABASE_URL}}</code> → Redeploy.</div>`
    : s.lastError
    ? `<div class="notice err"><b>Последнее сохранение не удалось</b> (${s.failures} попыт.): ${esc(s.lastError)}. Сервер повторяет попытки автоматически.</div>`
    : `<div class="notice" style="border-left-color:var(--success);background:rgba(63,185,80,.1)">✅ ${pg ? 'Данные хранятся в PostgreSQL и сохраняются нормально.' : 'Данные сохраняются в локальный файл.'}</div>`;
  box.className = '';
  box.innerHTML = `${verdict}
    <div class="profile-stats" style="margin-top:4px">
      <div><b>${pg ? 'PostgreSQL' : 'Файл'}</b><span>хранилище</span></div>
      <div><b>${s.lastSaveAt ? ago(s.lastSaveAt) : '—'}</b><span>последнее сохранение</span></div>
      <div><b>${s.pending ? 'Да' : 'Нет'}</b><span>есть несохранённое</span></div>
      <div><b>${s.users} / ${s.topics} / ${s.posts}</b><span>участники / темы / сообщения</span></div>
      <div><b>${ago(s.startedAt)}</b><span>сервер запущен</span></div>
      ${pg ? `<div><b>${s.rev}</b><span>версия данных</span></div>` : ''}
    </div>
    ${s.conflicts ? `<div class="notice">Обнаружено конфликтов записи: ${s.conflicts}. Скорее всего, в Railway запущено больше одной реплики сервиса форума — оставьте 1 (Settings → Deploy → Replicas).</div>` : ''}
    <div class="btnrow"><button type="button" class="sm" id="stSave">💾 Сохранить сейчас</button><button type="button" class="sm ghost" id="stRefresh">Обновить</button></div>`;
  $('#stRefresh').onclick = loadStorage;
  $('#stSave').onclick = async e => {
    if (await act(e.currentTarget, async () => {
      const r = await fetch('/api/admin/storage/save', { method: 'POST', credentials: 'same-origin' });
      const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || 'Ошибка ' + r.status);
    }, 'Данные сохранены')) loadStorage();
  };
}

/* ---------- юридические документы ---------- */
function viewLegal(kind) {
  const L = window.LEGAL;
  if (!L) return render(`<div class="panel">${emptyBox('Документ не загружен', 'Проверьте, что файл legal.js лежит рядом с index.html.')}</div>`);
  const key = L.docs[kind] ? kind : 'terms', d = L.docs[key];
  setTitle(d.title); setActive('none');
  render(`${crumbs([{ t: 'Форум', href: '#/' }, { t: 'Документы' }, { t: d.title }])}
    <div class="panel">
      <div class="rules-head"><div><h1>${esc(d.title)}</h1><div class="muted small">${esc(L.project)} · ${esc(L.owner)}</div></div><span class="legal-stamp">📄 Редакция от ${esc(L.updated)}</span></div>
      <p class="muted" style="max-width:78ch">${esc(d.intro)}</p>
      <nav class="legal-tabs">${Object.entries(L.docs).map(([k, x]) => `<a href="#/legal/${k}" class="${k === key ? 'active' : ''}">${esc(x.title)}</a>`).join('')}</nav>
    </div>
    <div class="panel legal-doc">${d.sections.map(s => `<section><h2>${esc(s.h)}</h2>${s.p.map(t => `<p>${esc(t)}</p>`).join('')}</section>`).join('')}</div>
    <p class="muted small" style="text-align:center;margin-top:16px">© 2026 ${esc(L.owner)}. Все права защищены.</p>`);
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
        <p>${nick(t.author)} · ${ago(t.createdAt)}${showSection ? ' · ' + esc(t.sectionTitle) : ''}</p>
      </div>
      <div class="num"><b>${t.replies}</b><span>ответов</span></div>
      <div class="num views"><b>${t.views}</b><span>просмотров</span></div>
      <div class="last"><b>${esc(t.lastAuthor)}</b>${ago(t.lastAt)}</div>
    </a>`).join('');
}

async function viewSection(id) {
  const { section: s, topics } = await get('/forum/sections/' + enc(id));
  setTitle(s.title); setActive('section/' + id);
  const privacyKey = 'prpPrivateSectionNotice:' + s.id;
  const showPrivacyNote = s.private && store.get(privacyKey) !== '1';
  const button = s.canCreate ? `<a href="#/new/${esc(s.id)}"><button type="button" class="primary">Создать тему</button></a>`
    : !me ? '<a href="#/login"><button type="button">Войти, чтобы писать</button></a>'
    : '<span class="tag lock">Создание тем недоступно</span>';
  render(`
    ${crumbs([{ t: 'Форум', href: '#/' }, { t: s.title }])}
    <div class="panel">
      <div class="toolbar"><div><h1>${esc(s.icon)} ${esc(s.title)}</h1><div class="muted small">${esc(s.desc)}</div></div>${button}</div>
      ${showPrivacyNote ? '<div class="section-privacy-note" role="note"><span class="privacy-note-mark" aria-hidden="true">i</span><span class="privacy-note-text">Темы этого раздела видят только автор и команда проекта.</span><button class="privacy-note-dismiss" type="button" data-dismiss-privacy aria-label="Скрыть подсказку" title="Скрыть">×</button></div>' : ''}
      ${topicRows(topics)}
    </div>`);
  const dismissPrivacy = $('[data-dismiss-privacy]', content);
  if (dismissPrivacy) dismissPrivacy.onclick = () => { store.set(privacyKey, '1'); $('.section-privacy-note', content)?.remove(); };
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
  const pfxList = meta.prefixes.filter(p => !p.staffOnly || can('prefix'));
  const att = canAttach() ? createAttach() : null;
  render(`
    ${crumbs([{ t: 'Форум', href: '#/' }, { t: s.title, href: '#/section/' + s.id }, { t: 'Новая тема' }])}
    <div class="panel">
      <h1>Новая тема</h1>
      <div class="muted small">Раздел: ${esc(s.title)}</div>
      <form id="newForm">
        <div class="field"><label>Префикс</label><div id="np">${pfxPicker(pfxList, '', def ? 'По умолчанию: ' + def.name : 'Без префикса')}</div></div>
        <div class="field"><label for="nt">Заголовок</label><input id="nt" minlength="3" maxlength="120" required placeholder="Коротко о сути темы"></div>
        <div class="field"><label for="nc">Сообщение</label><div class="composer-tools" role="toolbar" aria-label="Форматирование сообщения">
          <button type="button" class="sm" data-format="bold" title="Жирный">Жирный</button>
          <button type="button" class="sm" data-format="italic" title="Курсив">Курсив</button>
          <button type="button" class="sm" data-format="strike" title="Зачёркнутый">Зачёркнутый</button>
          <button type="button" class="sm" data-format="heading" title="Заголовок">Заголовок</button>
          <button type="button" class="sm" data-format="bullet" title="Маркированный список">• Список</button>
          <button type="button" class="sm" data-format="numbered" title="Нумерованный список">1. Список</button>
          <button type="button" class="sm" data-format="quote" title="Цитата">Цитата</button>
          <button type="button" class="sm" data-format="divider" title="Разделитель">Разделитель</button>
        </div><textarea id="nc" maxlength="8000" required placeholder="Опишите подробно" rows="${s.template ? 12 : 6}">${esc(s.template)}</textarea><div class="format-hint">Выделите текст и нажмите нужный стиль. Форматирование увидят все.</div><div class="counter"><span id="ncc">${s.template.length}</span> / 8000</div>${att ? attachHtml() : ''}</div>
        <div class="btnrow"><button type="submit" class="primary">Опубликовать тему</button><button type="button" class="ghost" id="cancel">Отмена</button></div>
      </form>
    </div>`);
  $('#cancel').onclick = () => { location.hash = '#/section/' + s.id; };
  $('#nc').oninput = e => $('#ncc').textContent = e.target.value.length;
  $$('.composer-tools [data-format]').forEach(button => button.onclick = () => {
    const textarea = $('#nc'), start = textarea.selectionStart, end = textarea.selectionEnd;
    const selected = textarea.value.slice(start, end);
    const formats = {
      bold: ['**', '**', 'жирный текст'],
      italic: ['*', '*', 'курсив'],
      strike: ['~~', '~~', 'зачёркнутый текст'],
      heading: ['## ', '', 'Заголовок'],
      bullet: ['- ', '', 'пункт списка'],
      numbered: ['1. ', '', 'пункт списка'],
      quote: ['> ', '', 'Цитата'],
      divider: ['', '', '']
    };
    const [before, after, fallback] = formats[button.dataset.format];
    let insertion;
    if (button.dataset.format === 'divider') insertion = '\n---\n';
    else if (['bullet', 'numbered', 'quote'].includes(button.dataset.format)) {
      const lines = (selected || fallback).split('\n');
      insertion = lines.map(line => before + line).join('\n');
    } else insertion = before + (selected || fallback) + after;
    textarea.setRangeText(insertion, start, end, 'select');
    textarea.focus();
    $('#ncc').textContent = textarea.value.length;
  });
  let chosen = '';
  $('#np').onclick = e => {
    const b = e.target.closest('.pfx-pick'); if (!b) return;
    chosen = b.dataset.pfx; $$('.pfx-pick', $('#np')).forEach(x => x.setAttribute('aria-pressed', String(x === b)));
  };
  if (att) { att.mount($('#newForm')); $('#nc').dataset.optional = '0'; }
  $('#newForm').onsubmit = e => {
    e.preventDefault();
    const text = $('#nc').value.trim();
    if (s.template && text === s.template.trim()) return toast('Заполните шаблон перед отправкой', 'err');
    if (att && att.busy()) return toast('Дождитесь окончания загрузки файлов', 'err');
    act(e.submitter, async () => {
      const r = await api('POST', '/forum/topics', { sectionId: s.id, prefixId: chosen, title: $('#nt').value, content: text, attachments: att ? att.ids() : [] });
      location.hash = '#/topic/' + r.id; toast('Тема опубликована', 'ok'); notifyMentionResult(r);
    });
  };
}

function notifyMentionResult(res) {
  const info = res && res.mentionInfo;
  if (!info) return;
  if (info.skippedCooldown) {
    toast(`Пинг в Discord не отправлен: КД 1 час (осталось ~${info.retryAfterMin || 1} мин.)`, 'info');
  } else if (info.limitedCount > 0) {
    toast('В Discord отправлены пинги только для первых 2 человек (лимит)', 'info');
  }
}

/* ---------- тема ---------- */
async function viewTopic(id, keepScroll, query = {}) {
  const { topic: t, posts } = await get('/forum/topics/' + enc(id));
  setTitle(t.title); setActive('section/' + t.sectionId);
  const banned = !!me && me.banned, c = t.can, url = '/forum/topics/' + enc(id);
  const ownPrefix = c.prefixOwn && !(t.prefix && t.prefix.staffOnly);
  const showPrefix = !banned && (c.prefix || ownPrefix);
  const prefixList = meta.prefixes.filter(p => c.prefix || !p.staffOnly);
  const buttons = banned ? '' : [
    c.pin && `<button class="warning sm" data-act="pin">${t.pinned ? 'Открепить' : 'Закрепить'}</button>`,
    (c.close || c.closeOwn) && `<button class="warning sm" data-act="lock">${t.locked ? 'Открыть тему' : 'Закрыть тему'}</button>`,
    c.rename && '<button class="sm" data-act="rename">Переименовать</button>',
    c.delete && '<button class="danger sm" data-act="deltopic">Удалить тему</button>'
  ].filter(Boolean).join('');
  // Черновик ответа переживает перерисовку темы.
  const draft = topicState && topicState.id === id && $('#rc') ? $('#rc').value : '';
  const prevAtt = topicState && topicState.id === id ? topicState.att : null;
  const att = canAttach() && c.reply ? (prevAtt || createAttach()) : null;
  topicState = { id, t, posts, headKey: topicHeadKey(t), att };
  render(`
    ${crumbs([{ t: 'Форум', href: '#/' }, { t: t.sectionTitle, href: '#/section/' + t.sectionId }, { t: t.title }])}
    <div class="panel">
      <div class="toolbar">
        <div><h1>${esc(t.title)}</h1><div class="tags">${flags(t)}<span class="tag live-tag" title="Новые сообщения появляются автоматически"><i></i>В реальном времени</span></div></div>
        ${buttons ? `<div class="btnrow flush">${buttons}</div>` : ''}
      </div>
      ${showPrefix ? `<div class="pfx-bar"><div class="pfx-bar-h">Статус темы</div>${pfxPicker(prefixList, t.prefix ? t.prefix.id : '', 'Без статуса')}</div>` : ''}
      ${verdictHtml(t.prefix)}
      <div id="posts">${posts.map((p, i) => postHtml(p, i)).join('')}</div>
    </div>
    <div class="panel composer">
      ${c.reply ? `
        <h2>Ваш ответ</h2>
        <form id="replyForm">
          <textarea id="rc" maxlength="8000" required placeholder="Напишите ответ… (Ctrl+Enter — отправить)" aria-label="Ваш ответ">${esc(draft)}</textarea>
          <div class="counter"><span id="rcc">${draft.length}</span> / 8000</div>
          ${att ? attachHtml() : ''}
          <div class="btnrow"><button type="submit" class="primary">Ответить</button></div>
        </form>`
      : !me ? emptyBox('Хотите ответить?', '<a href="#/login">Войдите через Discord</a>.')
      : emptyBox(banned ? 'Доступ ограничен' : 'Тема закрыта', 'Новые ответы не принимаются.')}
    </div>
    <button type="button" id="newPostsBtn" class="primary new-posts hidden">↓ Новые сообщения</button>`, keepScroll);

  if (query.post) {
    const target = document.getElementById('post-' + query.post);
    if (target) {
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    target.classList.add('post-target');
    setTimeout(() => target.classList.remove('post-target'), 2400);
    }
  }

  const rf = $('#replyForm');
  if (rf) {
    $('#rc').oninput = e => $('#rcc').textContent = e.target.value.length;
    $('#rc').onkeydown = e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); rf.requestSubmit(); } };
    if (att) att.mount(rf);
    rf.onsubmit = async e => {
      e.preventDefault();
      const btn = e.submitter || $('button[type=submit]', rf);
      if (att && att.busy()) return toast('Дождитесь окончания загрузки файлов', 'err');
      const res = await act(btn, () => api('POST', url + '/posts', { content: $('#rc').value, attachments: att ? att.ids() : [] }), 'Ответ опубликован');
      if (res) {
        notifyMentionResult(res);
        $('#rc').value = ''; $('#rcc').textContent = '0'; if (att) att.reset();
        await syncTopic(true);
      }
    };
  }
  $('#newPostsBtn').onclick = () => { const last = $('#posts .post:last-child'); if (last) last.scrollIntoView({ behavior: 'smooth', block: 'center' }); $('#newPostsBtn').classList.add('hidden'); };
  const patch = async (btn, body) => {
    const lockChange = Object.prototype.hasOwnProperty.call(body, 'locked');
    const saved = await act(btn, () => api('PATCH', url, body), lockChange ? (body.locked ? 'Тема закрыта' : 'Тема открыта') : 'Сохранено');
    if (!saved) return;
    if (lockChange && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      btn.disabled = true;
      btn.classList.add('topic-lock-pulse');
      setTimeout(() => { if (location.hash === '#/topic/' + enc(id)) reload(); }, 420);
      return;
    }
    reload();
  };
  // Делегирование: кнопки работают и у сообщений, пришедших позже по живой синхронизации.
  $('.panel', content).onclick = async ev => {
    const pk = ev.target.closest('.pfx-pick');
    if (pk) { if (pk.getAttribute('aria-pressed') !== 'true') patch(pk, { prefixId: pk.dataset.pfx }); return; }
    const b = ev.target.closest('button[data-act]'); if (!b) return;
    const a = b.dataset.act, post = b.closest('.post'), T = topicState.t;
    if (a === 'quote') {
      const p = topicState.posts.find(x => x.id === post.dataset.id);
      if (!p) return;
      const textNode = $('.text', post);
      const selection = window.getSelection();
      const selectedText = selection && textNode && textNode.contains(selection.anchorNode) ? selection.toString().trim() : '';
      const quotedText = selectedText || p.content;
      const source = `${location.origin}/#/topic/${enc(topicState.id)}?post=${enc(p.id)}`;
      const quote = `Цитата — ${p.author.name}:\n${quotedText}\n\nИсточник: ${source}\n\n`;
      const editor = $('#rc');
      if (!editor) return toast('Ответ в этой теме недоступен', 'err');
      editor.value = editor.value ? `${editor.value}\n\n${quote}` : quote;
      editor.dispatchEvent(new Event('input', { bubbles: true }));
      editor.focus();
      editor.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    if (a === 'pin') return patch(b, { pinned: !T.pinned });
    if (a === 'lock') {
      if (!T.locked && !T.can.close && !confirm('Закрыть тему? Открыть её сможет только команда проекта.')) return;
      return patch(b, { locked: !T.locked });
    }
    if (a === 'rename') { const v = prompt('Новый заголовок', T.title); if (v !== null) patch(b, { title: v }); return; }
    if (a === 'deltopic' && confirm('Удалить тему целиком вместе со всеми ответами?')) {
      if (await act(b, () => api('DELETE', url), 'Тема удалена')) location.hash = '#/section/' + T.sectionId;
    }
    if (a === 'delpost' && confirm('Удалить это сообщение?')) { if (await act(b, () => api('DELETE', '/forum/posts/' + enc(post.dataset.id)), 'Сообщение удалено')) syncTopic(); }
    if (a === 'edit') {
      const p = topicState.posts.find(x => x.id === post.dataset.id), body = $('.body', post);
      post.classList.add('editing');
      $('.acts', body).remove();
      const oldMedia = $('.media', body); if (oldMedia) oldMedia.remove();
      const editMedia = p.attachments && p.attachments.length
        ? `<div class="edit-media">${p.attachments.map(a => `<label title="${esc(a.name)}">${a.kind === 'image' ? `<img src="/files/${esc(a.id)}" alt="">` : `<video src="/files/${esc(a.id)}#t=0.1" muted preload="metadata"></video>`}<input type="checkbox" value="${esc(a.id)}" aria-label="Убрать файл ${esc(a.name)}"></label>`).join('')}</div><div class="hint">Отметьте файлы, которые нужно убрать из сообщения.</div>` : '';
      $('.text', body).outerHTML = `<form><textarea maxlength="8000" aria-label="Текст сообщения">${esc(p.content)}</textarea>${editMedia}<div class="btnrow"><button type="submit" class="primary sm">Сохранить</button><button type="button" class="ghost sm">Отмена</button></div></form>`;
      const f = $('form', body);
      const restore = () => { const cur = topicState.posts.find(x => x.id === p.id), i = topicState.posts.indexOf(cur); if (cur) post.outerHTML = postHtml(cur, i); else post.remove(); };
      $('button[type=button]', f).onclick = () => { restore(); syncTopic(); };
      f.onsubmit = async e => { e.preventDefault(); const res = await act(e.submitter, () => api('PATCH', '/forum/posts/' + enc(p.id), { content: $('textarea', f).value, removeAttachments: $$('.edit-media input:checked', f).map(i => i.value) }), 'Сообщение изменено'); if (res) { notifyMentionResult(res); post.classList.remove('editing'); await syncTopic(); if (post.isConnected) restore(); } };
    }
  };
}

/* ---------- живая синхронизация темы ---------- */
let topicState = null;
const topicHeadKey = t => JSON.stringify([t.title, t.locked, t.pinned, t.prefix && t.prefix.id, t.can]);
function postHtml(p, i) {
  const banned = !!me && me.banned;
  const canReply = !!(topicState && topicState.t && topicState.t.can.reply);
  return `<article class="post ${i === 0 ? 'first' : ''}" id="post-${esc(p.id)}" data-id="${esc(p.id)}" data-ed="${p.editedAt || 0}">
    <div class="author"><a class="profile-author" href="#/player/${esc(p.author.id)}">${avatar(p.author.name, p.author.avatar, 'lg', p.author.deco)}${nick(p.author, 'b')}</a>${tagBadge(p.author)}<span class="tags" style="justify-content:center;margin:0">${roleTags(p.author)}</span><span class="small muted">Сообщений: ${p.authorPosts}${p.authorSince ? `<br>С нами с ${day(p.authorSince)}` : ''}</span></div>
    <div class="body">
      <div class="meta"><span>${i === 0 ? 'Автор темы' : 'Ответ #' + i}</span><span title="${esc(fullDate(p.createdAt))}">${ago(p.createdAt)}${p.editedAt ? ' · изменено ' + ago(p.editedAt) : ''}</span></div>
      <div class="text">${formatMessage(p.content)}</div>
      ${mediaHtml(p.attachments)}
      ${!banned && (canReply || p.canEdit || p.canDelete) ? `<div class="acts">${canReply ? '<button class="ghost sm" data-act="quote">Цитировать</button>' : ''}${p.canEdit ? '<button class="ghost sm" data-act="edit">Изменить</button>' : ''}${p.canDelete ? '<button class="ghost sm danger" data-act="delpost">Удалить</button>' : ''}</div>` : ''}
    </div>
  </article>`;
}
/** Подтягивает свежее состояние темы и точечно обновляет страницу, ничего не перезагружая. */
async function syncTopic(scrollToEnd) {
  const st = topicState; if (!st) return;
  let data;
  try { data = await api('GET', '/forum/topics/' + enc(st.id) + '?live=1'); }
  catch (e) { if (e.maintenance || e.status === 404 || e.status === 403 || e.status === 401) route(true); return; }
  if (topicState !== st || parseHash().id !== st.id) return;
  const box = $('#posts'); if (!box) return;
  // Сменились заголовок/статус/права — перерисовываем тему целиком (черновик сохранится), если никто не редактирует.
  if (topicHeadKey(data.topic) !== st.headKey) { if (!$('.post.editing', box)) return reload(); }
  const nearBottom = innerHeight + scrollY > document.body.scrollHeight - 260;
  const ids = new Set(data.posts.map(p => p.id));
  let added = 0, fromOthers = 0;
  $$('.post', box).forEach(el => { if (!ids.has(el.dataset.id) && !el.classList.contains('editing')) el.remove(); });
  data.posts.forEach((p, i) => {
    const el = box.querySelector(`.post[data-id="${CSS.escape(p.id)}"]`);
    if (!el) {
      box.insertAdjacentHTML('beforeend', postHtml(p, i));
      const fresh = box.lastElementChild;
      if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
        fresh.classList.add('fresh');
        fresh.addEventListener('animationend', () => fresh.classList.remove('fresh'), { once: true });
      }
      added++; if (!me || p.author.id !== me.id) fromOthers++;
    } else if (!el.classList.contains('editing') && String(p.editedAt || 0) !== el.dataset.ed) {
      el.outerHTML = postHtml(p, i);
    }
  });
  topicState = Object.assign({}, st, { t: data.topic, posts: data.posts });
  if (scrollToEnd || (added && nearBottom)) { const last = $('#posts .post:last-child'); if (last) last.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' }); }
  else if (fromOthers) { const nb = $('#newPostsBtn'); if (nb) { nb.textContent = `↓ Новые сообщения: ${fromOthers}`; nb.classList.remove('hidden'); } }
}

/* ---------- живые обновления: сервер присылает событие, страница обновляется сама ---------- */
let liveTimer = 0, liveConnected = false, livePending = false;
function isUserComposing() {
  const ae = document.activeElement;
  if (ae && (/^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName) || ae.isContentEditable)) return true;
  if ($('details[open]') || $('.lb:not(.hidden)') || $('.term-modal:not(.hidden)')) return true;
  const view = $('#view');
  if (!view) return false;
  for (const el of $$('textarea, input[type="text"], input[type="url"], input[type="email"], [contenteditable="true"]', view)) {
    const val = el.isContentEditable ? (el.textContent || '') : (el.value || '');
    if (val.trim().length > 0) return true;
  }
  return false;
}
function liveRefresh() { clearTimeout(liveTimer); liveTimer = setTimeout(doLiveRefresh, 1200); }
async function doLiveRefresh() {
  if (document.hidden) { livePending = true; return; }
  const { page, id } = parseHash();
  if (page === 'topic' && id && topicState && topicState.id === id) {
    livePending = false;
    return syncTopic();
  }
  if (isUserComposing() || window.scrollY > 180) { livePending = true; return; }
  livePending = false;
  if (['', 'section', 'hot', 'my', 'members', 'team', 'player', 'media'].includes(page || '')) route(true);
}
function showFullscreenWarning(warn) {
  if (!warn || !warn.reason) return;
  const existing = $('#prpWarnOverlay');
  if (existing && existing.dataset.warnId === String(warn.id || '')) return;
  if (existing) existing.remove();
  const ov = document.createElement('div');
  ov.id = 'prpWarnOverlay';
  ov.className = 'warn-fullscreen-overlay';
  ov.dataset.warnId = String(warn.id || '');
  ov.setAttribute('role', 'alertdialog');
  ov.setAttribute('aria-modal', 'true');
  ov.innerHTML = `<div class="warn-fullscreen-card">
    <div class="warn-fs-icon" aria-hidden="true">⚠️</div>
    <span class="warn-fs-badge">ОФИЦИАЛЬНОЕ ПРЕДУПРЕЖДЕНИЕ</span>
    <h2>Внимание!</h2>
    <p class="warn-fs-msg">Предупреждение от <b>${esc(warn.by || 'модератора')}</b> за «<b>${esc(warn.reason)}</b>» — не нарушайте!<br>В случае повторного нарушения будет выдана блокировка!</p>
    <button type="button" class="primary warn-fs-btn" id="prpWarnAckBtn">Понятно, больше не нарушаю</button>
  </div>`;
  document.body.appendChild(ov);
  const btn = $('#prpWarnAckBtn', ov);
  if (btn) btn.onclick = async () => {
    btn.disabled = true;
    try { await api('POST', '/me/warning/ack', {}); } catch {}
    if (me) me.activeWarning = null;
    ov.remove();
  };
}
function startLive() {
  if (DEMO) {
    // Демо: синхронизация между вкладками одного браузера.
    addEventListener('storage', e => { if (e.key === 'prpDemoDb' && e.newValue) { try { demoDb = JSON.parse(e.newValue); } catch {} liveRefresh(); loadNotifs(); } });
  } else if ('EventSource' in window) {
    const es = new EventSource('/api/events');
    es.onopen = () => {
      liveConnected = true;
      if (radioPlaybackEnabled || parseHash().page === 'radio') {
        refreshRadioPlayer();
        refreshRadioLiveCard();
      }
    };
    es.onmessage = e => {
      let type = 'change'; try { type = JSON.parse(e.data).type; } catch {}
      if (type === 'notify') loadNotifs();
      else if (type === 'warn') {
        api('GET', '/me').then(r => {
          if (r && r.user) {
            me = r.user;
            if (me.activeWarning) showFullscreenWarning(me.activeWarning);
          }
        }).catch(() => {});
      }
      else if (type === 'radio') {
        refreshRadioPlayer();
        refreshRadioLiveCard();
      }
      else if (type === 'ny2027') {
        api('GET', '/meta').then(m => { if (m) { meta = m; syncNy2027Event(); } }).catch(() => {});
      }
      else liveRefresh();
    };
    es.onerror = () => { liveConnected = false; };   // браузер переподключится сам
  }
  // Запасной вариант, если соединение с сервером событий недоступно.
  setInterval(() => {
    if (DEMO || liveConnected || document.hidden) return;
    if (parseHash().page === 'radio') { refreshRadioPlayer(); refreshRadioLiveCard(); return; }
    liveRefresh();
  }, 30000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && livePending && !isUserComposing()) {
      if (parseHash().page === 'radio') { livePending = false; refreshRadioPlayer(); }
      else liveRefresh();
    }
    if (!document.hidden) loadNotifs();
  });
  setInterval(() => { if (!document.hidden) loadNotifs(); }, 60000);   // запасной вариант, если живое соединение оборвалось
}

/* ---------- управление: участники ---------- */
async function viewUsers(query = '') {
  const { users } = await get('/admin/users?q=' + enc(query));
  setTitle('Участники'); setActive('admin/users');
  const mine = me.role, isOwner = mine.id === 'owner';
  const byRankDesc = meta.roles.slice().sort((a, b) => b.rank - a.rank);
  const grantable = r => isOwner || r.rank < mine.rank;
  const rankOf = id => (meta.roles.find(r => r.id === id) || { rank: 0 }).rank;
  const roleById = id => meta.roles.find(r => r.id === id);
  // Галочки ролей: роли выше вашего ранга видны, но недоступны для изменения.
  const roleChecks = (selected, name, syncedIds = []) => `<div class="role-checks">${byRankDesc.map(r => {
    const synced = syncedIds.includes(r.id);
    return `<label class="role-check ${grantable(r) ? '' : 'locked'}" style="--rc:${esc(r.color)}" ${synced ? 'title="Синхронизировано с Discord (можно менять)"' : ''}>
      <input type="checkbox" name="${name}" value="${esc(r.id)}" ${selected.includes(r.id) ? 'checked' : ''} ${grantable(r) ? '' : 'disabled'}>
      <span>${esc(r.emoji || ROLE_ICONS[r.id] || '')} ${esc(r.name)}${synced ? '<small class="role-sync-source">Discord ↔</small>' : ''}</span></label>`;
  }).join('')}</div>`;
  render(`
    <div class="panel">
      <div class="toolbar">
        <div>
          <h1>Участники</h1>
          <div class="muted small">Одному участнику можно выдать несколько ролей — права складываются. Связанные роли синхронизируются с Discord в обе стороны.</div>
        </div>
        ${DEMO ? '' : '<button type="button" class="sm" id="syncAllDiscordRoles">🔄 Синхронизировать роли с Discord</button>'}
      </div>
      <form id="search" class="grid-form field"><div class="wide"><label for="uq">Поиск по имени или Discord ID (Enter)</label><input id="uq" type="search" value="${esc(query)}"></div></form>
      ${users.length ? users.map(u => {
        const ids = u.roleIds || [u.roleId];
        const editable = isOwner || u.id === me.id || rankOf(u.roleId) < mine.rank;
        return `<div class="card user-row" data-id="${esc(u.id)}">
          ${avatar(u.name, u.avatar, '', u.deco)}
          <div class="grow">${nick(u, 'b')} ${u.banned ? '<span class="tag p-ban">Заблокирован</span>' : ''} ${u.pending ? '<span class="tag pin">Ждёт входа</span>' : ''}<div class="small muted">${esc(u.username)} · ${esc(u.id)}${u.lastLogin ? ' · вход ' + ago(u.lastLogin) : ''}</div>
            <div class="tags">${ids.map(id => colorTag(roleById(id))).join('')}</div></div>
          ${editable ? `<details class="role-pop"><summary class="btn sm">🎖 Роли</summary><form class="role-pop-body">${roleChecks(ids, 'r', u.discordRoleIds || [])}<div class="btnrow flush"><button type="submit" class="primary sm">Сохранить роли</button></div></form></details>` : ''}
          ${editable && u.id !== me.id ? `<button class="sm danger" data-delete-topics="${esc(u.id)}" title="Удалить все темы игрока">🗑 Темы</button><button class="sm danger" data-delete-all="${esc(u.id)}" title="Удалить всё от игрока (темы, сообщения, тикеты, медиа, радио)">🧹 Удалить всё</button><button class="sm ${u.banned ? '' : 'danger'}" data-ban="${u.banned ? '' : '1'}">${u.banned ? 'Разблокировать' : 'Заблокировать'}</button>` : ''}
        </div>`; }).join('') : emptyBox('Никого не нашлось', 'Измените запрос.')}
    </div>
    <div class="panel">
      <h2>Выдать роли по Discord ID</h2>
      <div class="muted small">Если участник уже есть на форуме, выбранные роли добавятся к его текущим и отправятся в Discord.</div>
      <form id="addUser" class="grid-form field">
        <div class="wide"><label for="aid">Discord ID</label><input id="aid" required pattern="\\d{15,22}" inputmode="numeric" placeholder="Например, 123456789012345678"></div>
        <div class="wide"><label>Роли</label>${roleChecks([], 'ar')}</div>
        <div class="wide"><button type="submit" class="primary">Назначить</button></div>
      </form>
    </div>`);
  const again = () => viewUsers(query).catch(() => {});
  const checked = (form, name) => $$(`input[name="${name}"]:checked`, form).map(i => i.value);
  const syncAllBtn = $('#syncAllDiscordRoles');
  if (syncAllBtn) syncAllBtn.onclick = async () => {
    let res = null;
    if (await act(syncAllBtn, async () => { res = await api('POST', '/admin/discord/sync', {}); }, '')) {
      const errDetail = res && res.failed && res.firstError ? ` (${res.firstError})` : '';
      const msg = res ? `Проверено: ${res.total || 0}, обновлено: ${res.changed || 0}${res.failed ? `, ошибок: ${res.failed}${errDetail}` : ''}` : 'Синхронизация завершена';
      toast(msg, res && res.failed ? 'info' : 'ok');
      again();
    }
  };
  $('#search').onsubmit = e => { e.preventDefault(); viewUsers($('#uq').value.trim()).catch(err => { if (err !== STALE) toast(err.message, 'err'); }); };
  $('#addUser').onsubmit = async e => {
    e.preventDefault();
    const roleIds = checked(e.target, 'ar').filter(id => grantable(roleById(id)));
    if (!roleIds.length) return toast('Отметьте хотя бы одну роль', 'err');
    let res = null;
    if (await act(e.submitter, async () => { res = await api('POST', '/admin/users', { discordId: $('#aid').value.trim(), roleIds }); }, '')) {
      if (res && res.discordSync && !res.discordSync.ok && res.discordSync.reason) {
        toast('На форуме назначено, но в Discord не выдано: ' + res.discordSync.reason, 'err');
      } else if (res && res.discordSync && res.discordSync.pushed > 0) {
        toast('Роли назначены на форуме и в Discord', 'ok');
      } else {
        toast('Роли назначены', 'ok');
      }
      again();
    }
  };
  $$('.user-row', content).forEach(row => {
    const url = '/admin/users/' + enc(row.dataset.id);
    const pop = $('.role-pop form', row), ban = $('[data-ban]', row), delTopics = $('[data-delete-topics]', row), delAll = $('[data-delete-all]', row);
    if (pop) pop.onsubmit = async e => {
      e.preventDefault();
      const roleIds = checked(pop, 'r');
      let res = null;
      if (await act(e.submitter, async () => { res = await api('POST', url + '/roles', { roleIds }); }, '')) {
        if (res && res.discordSync && !res.discordSync.ok && res.discordSync.reason) {
          toast('На форуме сохранено, но в Discord не выдано: ' + res.discordSync.reason, 'err');
        } else if (res && res.discordSync && res.discordSync.pushed > 0) {
          toast('Роли обновлены на форуме и в Discord', 'ok');
        } else {
          toast('Роли обновлены', 'ok');
        }
        route(true);
      }
    };
    if (delTopics) delTopics.onclick = async () => {
      if (!confirm('Удалить ВСЕ темы этого игрока? Это действие нельзя отменить.')) return;
      let res = null;
      if (await act(delTopics, async () => { res = await api('POST', url + '/delete-topics', {}); }, '')) {
        toast(`Удалено тем: ${res ? res.deletedTopics : 0}`, 'ok');
        again();
      }
    };
    if (delAll) delAll.onclick = async () => {
      if (!confirm('Удалить ВСЁ от этого игрока?\nБудут удалены: темы, сообщения, тикеты поддержки, медиа-заявки, заказы/приветы/жалобы на радио и файлы. Это действие нельзя отменить.')) return;
      let res = null;
      if (await act(delAll, async () => { res = await api('POST', url + '/delete-all', {}); }, '')) {
        const r = res || {};
        toast(`Удалено: ${r.totalDeleted || 0} (тем: ${r.deletedTopics || 0}, сообщений: ${r.deletedPosts || 0}, тикетов: ${r.deletedTickets || 0})`, 'ok');
        again();
      }
    };
    if (ban) ban.onclick = async () => { if (await act(ban, () => api('POST', url + '/ban', { banned: !!ban.dataset.ban }), 'Сохранено')) again(); };
  });
}

/* ---------- управление: роли, префиксы, разделы ---------- */
const field = (label, name, value, attrs = '') => `<div><label>${label}<input name="${name}" value="${esc(value)}" ${attrs}></label></div>`;
/** Градиент роли: второй цвет и переливание, как у градиентных ролей Discord. */
const roleGradFields = r => `${field('Второй цвет (градиент)', 'color2', r.color2 || '#c084fc', 'type="color"')}
  <div class="wide checks">
    <label><input type="checkbox" name="grad" ${r.color2 ? 'checked' : ''}>Градиент из двух цветов</label>
    <label><input type="checkbox" name="anim" ${r.anim ? 'checked' : ''}>✨ Переливание</label>
    <span class="small muted">Пример: ${colorTag({ id: r.id, name: r.name || 'Роль', emoji: r.emoji, color: r.color, color2: r.color2 || '#c084fc', anim: true })}</span>
  </div>`;
const check = (name, label, on, value = '') => `<label><input type="checkbox" name="${name}" value="${esc(value)}" ${on ? 'checked' : ''}>${esc(label)}</label>`;

async function viewConfig(kind, keepScroll) {
  const [cfg, discordRolesRes] = await Promise.all([
    get('/admin/config'),
    kind === 'roles' && !DEMO ? get('/admin/discord/roles').catch(() => ({ ok: false, roles: [], error: 'Не удалось загрузить роли Discord' })) : Promise.resolve({ ok: false, roles: [] })
  ]);
  setActive('admin/' + kind);
  const prefixList = [['', 'Без префикса'], ...cfg.prefixes.map(p => [p.id, p.name])];
  const discordRoleMap = cfg.discordRoleMap || {};
  const discordRoles = Array.isArray(discordRolesRes && discordRolesRes.roles) ? discordRolesRes.roles : [];
  const discordRoleNameById = Object.fromEntries(discordRoles.map(dr => [dr.id, dr.name]));
  const discordIdForForum = forumId => Object.keys(discordRoleMap).find(dId => discordRoleMap[dId] === forumId) || '';
  const discordRoleField = r => {
    const curId = r.id ? discordIdForForum(r.id) : '';
    if (discordRoles.length) {
      const opts = [['', 'Без привязки к Discord'], ...discordRoles.map(dr => [dr.id, `@${dr.name}`])];
      if (curId && !discordRoleNameById[curId]) opts.push([curId, `ID: ${curId}`]);
      return `<div class="wide"><label>Синхронизация с ролью Discord<select name="discordRoleId">${options(opts, curId)}</select></label></div>`;
    }
    return `<div class="wide"><label>ID роли Discord (необязательно)<input name="discordRoleId" value="${esc(curId)}" pattern="(\\d{15,22})?" inputmode="numeric" placeholder="Например, 123456789012345678"></label>${discordRolesRes && discordRolesRes.error ? `<div class="small muted">${esc(discordRolesRes.error)}</div>` : ''}</div>`;
  };
  const K = {
    roles: {
      title: 'Роли', add: 'Новая роль', list: cfg.roles.slice().sort((a, b) => b.rank - a.rank),
      blank: { name: '', emoji: '✨', color: '#8b98a8', rank: 15, perms: [] },
      head: r => {
        const dId = discordIdForForum(r.id);
        const dName = dId ? (discordRoleNameById[dId] ? '@' + discordRoleNameById[dId] : dId) : '';
        return `${colorTag(r)}<span class="small muted">ранг ${r.rank}</span>${dId ? `<span class="tag" title="Синхронизировано с Discord">Discord ↔ ${esc(dName)}</span>` : ''}`;
      },
      form: r => r.id === 'owner' ? field('Название', 'name', r.name, 'required minlength="2" maxlength="30"') + field('Эмодзи роли', 'emoji', r.emoji || ROLE_ICONS[r.id] || '', 'maxlength="8" placeholder="Например 👑"') + `<div class="wide emoji-picks"><span class="small muted">Быстрый выбор:</span> ${['👑','🛡️','⚔️','✨','🏅','🎥','🎮','💎','🔥','🚀','💠','⭐'].map(e => `<button type="button" class="emoji-pick" data-emoji="${e}" aria-label="Выбрать ${e}">${e}</button>`).join('')}</div>` + field('Цвет', 'color', r.color, 'type="color"') + roleGradFields(r) :
        field('Название', 'name', r.name, 'required minlength="2" maxlength="30"') + field('Эмодзи роли', 'emoji', r.emoji || ROLE_ICONS[r.id] || '', 'maxlength="8" placeholder="Например 👑"') + `<div class="wide emoji-picks"><span class="small muted">Быстрый выбор:</span> ${['👑','🛡️','⚔️','✨','🏅','🎥','🎮','💎','🔥','🚀','💠','⭐'].map(e => `<button type="button" class="emoji-pick" data-emoji="${e}" aria-label="Выбрать ${e}">${e}</button>`).join('')}</div>` + field('Цвет', 'color', r.color, 'type="color"') + roleGradFields(r) + field('Ранг (1–99)', 'rank', r.rank, 'type="number" min="1" max="99" required') +
        discordRoleField(r) +
        `<div class="wide checks">${Object.entries(cfg.perms).map(([k, v]) => check('perms', v, r.perms.includes(k), k)).join('')}</div>`,
      read: f => ({ name: f.get('name'), emoji: f.get('emoji'), color: f.get('color'), color2: f.has('grad') ? f.get('color2') : '', anim: f.has('grad') && f.has('anim'), rank: f.get('rank'), perms: f.getAll('perms'), ...(f.has('discordRoleId') ? { discordRoleId: String(f.get('discordRoleId') || '').trim() } : {}) }),
      canDelete: r => r.id !== 'owner' && r.id !== 'player', warn: 'Участники с этой ролью станут игроками.'
    },
    prefixes: {
      title: 'Префиксы', add: 'Новый префикс', list: cfg.prefixes,
      blank: { name: '', color: '#4a9eff', staffOnly: false },
      head: p => prefixTag(p) + (p.staffOnly ? '<span class="small muted">только команда</span>' : ''),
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

/* ---------- отправка материалов и проверка медиа-заявок ---------- */
async function viewMedia(showArchived = false) {
  setTitle('Медиа-раздел'); setActive('media');
  const stepsHtml = `
    <div class="media-steps">
      <div class="media-step"><span class="media-step-num">01</span><div><b>Прикрепите ссылку</b><small>YouTube, VK, RuTube, TikTok или MP4</small></div></div>
      <div class="media-step"><span class="media-step-num">02</span><div><b>Проверка командой</b><small>Быстрая модерация прямо на форуме</small></div></div>
      <div class="media-step"><span class="media-step-num">03</span><div><b>Публикация в Discord</b><small>Одобренные ролики уходят в канал</small></div></div>
    </div>`;
  if (!me) {
    render(`
      <div class="media-page">
        <div class="panel media-hero">
          <div class="media-hero-main">
            ${crumbs([{ t: 'Форум', href: '#/' }, { t: 'Медиа-раздел' }])}
            <span class="media-kicker">PODOLSK RP · MEDIA HUB</span>
            <h1>🎬 Медиа-раздел</h1>
            <p class="muted small">Делитесь роликами, клипами и трансляциями по Podolsk RP. После одобрения командой ваше видео автоматически появится в Discord-канале проекта.</p>
            <div class="btnrow" style="margin-top:14px;"><a class="btn discord" href="#/login">Войти через Discord</a></div>
          </div>
          ${stepsHtml}
        </div>
      </div>`);
    return;
  }

  const response = await get('/media/submissions' + (showArchived ? '?archived=1' : ''));
  const items = Array.isArray(response.items) ? response.items : [];
  const pendingCnt = items.filter(i => i.status === 'pending').length;
  const approvedCnt = items.filter(i => i.status === 'approved').length;
  const statusLabel = { pending: 'На рассмотрении', approved: 'Одобрено', rejected: 'Отклонено' };

  const renderMediaCard = item => `
    <article class="card media-request is-${esc(item.status || 'pending')}" data-media-id="${esc(item.id)}" data-media-status="${esc(item.status || 'pending')}">
      <div class="media-request-head">
        <div class="media-request-title-wrap">
          <div class="media-request-badges">
            <span class="media-type-chip">${esc(item.type)}</span>
            ${item.org ? `<span class="media-org-chip">${esc(item.org)}</span>` : ''}
          </div>
          <h3>${esc(item.title)}</h3>
          <span class="small muted">${esc(item.author)} · ${esc(item.username)} · ${ago(item.createdAt)}</span>
        </div>
        <div class="media-request-tools">
          <span class="tag media-status-pill ${item.status === 'approved' ? 'ok' : item.status === 'rejected' ? 'p-ban' : 'pin'}">${statusLabel[item.status] || 'На рассмотрении'}</span>
          ${response.canReview && item.status !== 'pending' ? `<button type="button" class="media-archive-btn" data-archive="${item.staffArchived ? '0' : '1'}" aria-label="${item.staffArchived ? 'Вернуть заявку в очередь' : 'Скрыть заявку из очереди'}" title="${item.staffArchived ? 'Вернуть в очередь' : 'Скрыть из очереди'}">${item.staffArchived ? '↶' : '×'}</button>` : ''}
        </div>
      </div>
      ${item.url
        ? `<a class="media-video-link" href="${esc(item.url)}" target="_blank" rel="noopener noreferrer"><span class="media-play-ico material-symbols-outlined" aria-hidden="true">play_arrow</span><span class="media-link-text"><b>Открыть видео</b><small>${esc(item.url.replace(/^https?:\/\//, '').slice(0, 56))}${item.url.length > 64 ? '…' : ''}</small></span><span class="material-symbols-outlined media-ext-ico" aria-hidden="true">open_in_new</span></a>`
        : item.fileUrl
          ? `<video class="media-preview" src="${esc(item.fileUrl)}" controls preload="metadata"></video>`
          : '<div class="notice err">Ссылка на видео недоступна.</div>'}
      ${item.description ? `<p class="media-request-desc">${esc(item.description)}</p>` : ''}
      ${item.status === 'rejected' ? `<div class="notice err"><b>Причина:</b> ${esc(item.reason)}</div>` : ''}
      ${item.status === 'approved' ? `<div class="media-delivery-pill ${item.deliveryStatus === 'sent' ? 'is-sent' : 'is-warn'}">${item.deliveryStatus === 'sent' ? '✓ Отправлено в Discord' : item.deliveryStatus === 'sending' ? '⏳ Отправляем в Discord…' : item.deliveryStatus === 'pending' ? '⏳ Ожидает отправки в Discord' : '⚠ Не отправлено в Discord'}</div>` : ''}
      ${response.canReview && item.status === 'pending' ? `<form class="media-review-form"><label>Причина отказа (нужна только при отклонении)<textarea name="reason" rows="2" maxlength="500" placeholder="Например: видео не соответствует правилам публикации"></textarea></label><div class="btnrow"><button type="button" class="primary sm" data-review="approved">✓ Одобрить и в Discord</button><button type="button" class="danger sm" data-review="rejected">Отклонить</button></div></form>` : ''}
      ${response.canReview && item.status === 'approved' && item.deliveryStatus === 'failed' ? `<button type="button" class="sm" data-publish>Повторить отправку ссылки в Discord</button>` : ''}
    </article>`;

  const cards = items.map(renderMediaCard).join('');
  const archiveToggle = response.canReview && (response.archivedCount || showArchived)
    ? `<button type="button" class="sm media-archive-toggle" data-toggle-archive>${showArchived ? '← К очереди' : `Скрытые · ${response.archivedCount}`}</button>` : '';
  const filterBar = items.length ? `
    <div class="media-filter-pills" id="mediaFilterPills">
      <button type="button" class="media-filter-pill active" data-media-filter="all">Все <span>${items.length}</span></button>
      <button type="button" class="media-filter-pill" data-media-filter="pending">На проверке <span>${pendingCnt}</span></button>
      <button type="button" class="media-filter-pill" data-media-filter="approved">Одобрено <span>${approvedCnt}</span></button>
    </div>` : '';

  const queue = `
    <section class="panel media-queue" id="mediaQueue">
      <div class="media-queue-head">
        <div>
          <h2>${response.canReview ? showArchived ? 'Скрытые медиа-заявки' : 'Очередь медиа-заявок' : 'Мои заявки'}</h2>
          <div class="small muted">${response.canReview ? 'Рассмотренные заявки можно скрыть, не удаляя историю.' : 'Здесь появляются статусы ваших видео.'}</div>
        </div>
        ${archiveToggle}
      </div>
      ${filterBar}
      <div class="media-queue-list" id="mediaQueueList">
        ${cards || emptyBox(showArchived ? 'Скрытых заявок нет' : 'Заявок пока нет', response.canReview ? showArchived ? 'Все рассмотренные заявки уже возвращены в очередь.' : 'Новые ссылки появятся здесь после отправки.' : 'Отправьте ссылку на видео в форме рядом.')}
      </div>
    </section>`;

  const formPanel = `
    <div class="panel media-form-panel">
      <div class="media-form-head">
        <h2>Отправить видео</h2>
        <div class="media-platforms"><span>YouTube</span><span>VK Видео</span><span>RuTube</span><span>TikTok</span><span>Twitch</span><span>MP4</span></div>
      </div>
      <form id="mediaSubmitForm" class="form-grid">
        <div><label for="mediaTitle">Название видео *</label><input id="mediaTitle" name="title" required maxlength="100" placeholder="Например: Погоня за нарушителем"></div>
        <div><label for="mediaAuthor">Ваш игровой ник *</label><input id="mediaAuthor" name="author" required maxlength="50" value="${esc(me.gameName || me.name || '')}" placeholder="Имя Фамилия"></div>
        <div class="wide"><label for="mediaVideo">Ссылка на видео *</label><input id="mediaVideo" name="url" type="url" required maxlength="1800" inputmode="url" autocomplete="url" placeholder="https://youtu.be/…"><div class="hint">Поддерживаются ссылки на популярные видеохостинги и прямые ссылки на MP4 / WebM / MOV.</div></div>
        <div><label for="mediaType">Тип публикации *</label><select id="mediaType" name="type" required><option value="Видео">Видео</option><option value="Клип / Shorts">Клип / Shorts</option><option value="Трансляция">Трансляция</option></select></div>
        <div><label for="mediaOrg">Организация / фракция</label><input id="mediaOrg" name="org" maxlength="60" placeholder="Необязательно"></div>
        <div class="wide"><label for="mediaDesc">Описание</label><textarea id="mediaDesc" name="description" rows="3" maxlength="1500" placeholder="Кратко расскажите, что происходит в видео…"></textarea></div>
        <div class="wide media-consent"><label><input type="checkbox" id="mediaConfirm" required> Подтверждаю, что материал можно публиковать на площадках проекта.</label></div>
        <div class="wide media-submit-row"><button class="primary media-send" type="submit">Отправить на проверку</button><span class="hint">После проверки видео появится в Discord</span></div>
      </form>
    </div>`;

  render(`
    <div class="media-page">
      <div class="panel media-hero">
        <div class="media-hero-main">
          ${crumbs([{ t: 'Форум', href: '#/' }, { t: 'Медиа-раздел' }])}
          <span class="media-kicker">PODOLSK RP · MEDIA HUB</span>
          <h1>🎬 Медиа-раздел</h1>
          <p class="muted small">Прикрепите ссылку на видео или клип. Команда проверит материал на форуме, и после одобрения он автоматически уйдёт в Discord.</p>
          ${response.canReview && !showArchived ? `<button class="sm primary media-review-jump" type="button" style="margin-top:10px;">Перейти к очереди · ${pendingCnt}</button>` : ''}
        </div>
        <div class="media-hero-stats">
          <div class="media-stat pending"><b>${pendingCnt}</b><span>На проверке</span></div>
          <div class="media-stat approved"><b>${approvedCnt}</b><span>Одобрено</span></div>
          <div class="media-stat"><b>${items.length}</b><span>Всего</span></div>
        </div>
        ${stepsHtml}
      </div>
      <div class="media-layout ${response.canReview ? 'is-reviewer' : ''}">
        ${response.canReview ? `${queue}${formPanel}` : `${formPanel}${queue}`}
      </div>
    </div>`);

  const queueJump = $('.media-review-jump', content);
  if (queueJump) queueJump.onclick = () => $('#mediaQueue').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });

  $$('#mediaFilterPills .media-filter-pill', content).forEach(btn => {
    btn.onclick = () => {
      const f = btn.dataset.mediaFilter || 'all';
      $$('#mediaFilterPills .media-filter-pill', content).forEach(b => b.classList.toggle('active', b === btn));
      $$('#mediaQueueList .media-request', content).forEach(card => {
        card.classList.toggle('hidden', f !== 'all' && card.dataset.mediaStatus !== f);
      });
    };
  });

  const archiveToggleButton = $('[data-toggle-archive]', content);
  if (archiveToggleButton) archiveToggleButton.onclick = () => viewMedia(!showArchived);
  $$('[data-archive]', content).forEach(button => button.onclick = async () => {
    const id = button.closest('[data-media-id]').dataset.mediaId, archived = button.dataset.archive === '1';
    const message = archived ? 'Заявка скрыта из очереди' : 'Заявка возвращена в очередь';
    if (await act(button, () => api('POST', `/media/submissions/${enc(id)}/archive`, { archived }), message)) await viewMedia(showArchived);
  });
  const form = $('#mediaSubmitForm');
  if (!form) return;
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const btn = $('button[type="submit"]', form), data = Object.fromEntries(new FormData(form));
    btn.disabled = true; btn.textContent = 'Отправляем ссылку…';
    try {
      await api('POST', '/media/submissions', { title: data.title, author: data.author, type: data.type, org: data.org, description: data.description, url: data.url });
      form.reset(); toast('Ссылка на видео отправлена на проверку', 'ok'); await viewMedia();
    } catch (err) { toast(err.message, 'err'); }
    finally { btn.disabled = false; btn.textContent = 'Отправить на проверку'; }
  });
  $$('.media-review-form', content).forEach(formEl => {
    formEl.querySelectorAll('[data-review]').forEach(button => button.onclick = async () => {
      const status = button.dataset.review, reason = $('textarea[name="reason"]', formEl).value.trim();
      if (status === 'rejected' && reason.length < 3) return toast('Укажите причину отказа', 'err');
      const id = formEl.closest('[data-media-id]').dataset.mediaId;
      if (await act(button, () => api('POST', `/media/submissions/${enc(id)}/review`, { status, reason }), status === 'approved' ? 'Ссылка одобрена и отправлена в Discord' : 'Заявка отклонена')) await viewMedia();
    });
  });
  $$('[data-publish]', content).forEach(button => button.onclick = async () => {
    const id = button.closest('[data-media-id]').dataset.mediaId;
    if (await act(button, () => api('POST', `/media/submissions/${enc(id)}/publish`, {}), 'Ссылка отправлена в Discord')) await viewMedia();
  });
}

/* ---------- радио ---------- */
function readRadioDuration(file) {
  return new Promise((resolve, reject) => {
    const probe = document.createElement('audio');
    const objectUrl = URL.createObjectURL(file);
    const timeout = setTimeout(() => finish(new Error('Не удалось определить длительность аудиофайла')), 15000);
    function finish(error, duration) {
      clearTimeout(timeout);
      probe.removeAttribute('src'); probe.load(); URL.revokeObjectURL(objectUrl);
      if (error) reject(error); else resolve(duration);
    }
    probe.preload = 'metadata';
    probe.onloadedmetadata = () => {
      const durationMs = Math.round(probe.duration * 1000);
      if (!Number.isSafeInteger(durationMs) || durationMs < 1000 || durationMs > 12 * 60 * 60 * 1000) {
        finish(new Error('Не удалось определить длительность трека'));
      } else finish(null, durationMs);
    };
    probe.onerror = () => finish(new Error('Не удалось прочитать аудиофайл'));
    probe.src = objectUrl;
  });
}
function radioFilenameMetadata(file) {
  const base = file.name.replace(/\.[^.]+$/, '').replace(/_/g, ' ')
    .replace(/^\s*\d{1,3}\s*[.)_-]\s*/, '').trim();
  const parts = base.split(/\s+[-–—]\s+/);
  return parts.length > 1
    ? { artist: parts.shift().trim().slice(0, 80), title: parts.join(' - ').trim().slice(0, 100) }
    : { artist: '', title: base.slice(0, 100) };
}
function decodeRadioTagText(bytes) {
  if (!bytes.length) return '';
  const encoding = bytes[0];
  const decoder = encoding === 1 ? 'utf-16' : encoding === 2 ? 'utf-16be' : encoding === 3 ? 'utf-8' : 'iso-8859-1';
  return new TextDecoder(decoder).decode(bytes.subarray(1)).replace(/\0.*$/s, '').trim();
}
function readSyncSafeInteger(view, offset) {
  return (view.getUint8(offset) << 21) | (view.getUint8(offset + 1) << 14)
    | (view.getUint8(offset + 2) << 7) | view.getUint8(offset + 3);
}
async function readRadioMetadata(file) {
  const metadata = radioFilenameMetadata(file);
  if (!/\.mp3$/i.test(file.name) || file.size < 10) return metadata;
  const buffer = await file.slice(0, Math.min(file.size, 8 * 1048576)).arrayBuffer();
  const bytes = new Uint8Array(buffer), view = new DataView(buffer);
  if (String.fromCharCode(bytes[0], bytes[1], bytes[2]) !== 'ID3') return metadata;
  const version = bytes[3], tagSize = readSyncSafeInteger(view, 6);
  if (![3, 4].includes(version) || tagSize < 1) return metadata;
  const end = Math.min(10 + tagSize, bytes.length);
  let offset = 10;
  while (offset + 10 <= end) {
    const id = String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
    if (!/^[A-Z0-9]{4}$/.test(id)) break;
    const frameSize = version === 4 ? readSyncSafeInteger(view, offset + 4) : view.getUint32(offset + 4);
    const start = offset + 10, frameEnd = Math.min(start + frameSize, end);
    if (!frameSize || frameEnd <= start) break;
    if (['TIT2', 'TPE1'].includes(id)) {
      const text = decodeRadioTagText(bytes.subarray(start, frameEnd)).split(/\0/).filter(Boolean)[0];
      if (text) metadata[id === 'TIT2' ? 'title' : 'artist'] = text.trim().slice(0, id === 'TIT2' ? 100 : 80);
    } else if (id === 'APIC' && !metadata.cover) {
      const encoding = bytes[start], mimeStart = start + 1;
      let mimeEnd = mimeStart;
      while (mimeEnd < frameEnd && bytes[mimeEnd] !== 0) mimeEnd++;
      const mime = new TextDecoder('ascii').decode(bytes.subarray(mimeStart, mimeEnd)).toLowerCase();
      const descriptionStart = Math.min(mimeEnd + 2, frameEnd);
      let imageStart = descriptionStart;
      if (encoding === 1 || encoding === 2) {
        while (imageStart + 1 < frameEnd && !(bytes[imageStart] === 0 && bytes[imageStart + 1] === 0)) imageStart += 2;
        imageStart += 2;
      } else {
        while (imageStart < frameEnd && bytes[imageStart] !== 0) imageStart++;
        imageStart++;
      }
      const image = bytes.subarray(imageStart, frameEnd);
      const type = mime === 'image/jpg' ? 'image/jpeg' : mime;
      if (image.length && image.length <= 5 * 1048576 && /^image\/(jpeg|png|gif|webp)$/.test(type)) {
        metadata.cover = new Blob([image], { type });
        metadata.coverName = 'Обложка из аудиофайла';
      }
    }
    offset = frameEnd;
  }
  return metadata;
}
function uploadRadioAudio(file, title, artist, durationMs, onProgress, winterVibe = false) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/radio/upload?name=' + enc(title) + '&artist=' + enc(artist) + '&durationMs=' + durationMs + (winterVibe ? '&winterVibe=1' : ''));
    xhr.withCredentials = true;
    xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
    xhr.upload.onprogress = event => {
      if (event.lengthComputable) onProgress(Math.round(event.loaded / event.total * 100));
    };
    xhr.onerror = () => reject(new Error('Не удалось соединиться с сервером при загрузке'));
    xhr.onabort = () => reject(new Error('Загрузка отменена'));
    xhr.onload = () => {
      let result = {};
      try { result = JSON.parse(xhr.responseText || '{}'); } catch {}
      if (xhr.status < 200 || xhr.status >= 300) return reject(new Error(result.error || `Не удалось загрузить трек (${xhr.status})`));
      resolve(result);
    };
    xhr.send(file);
  });
}
async function uploadRadioCover(trackId, file) {
  if (!file) return;
  if (file.size > 5 * 1048576) throw new Error('Обложка больше 5 МБ');
  const response = await fetch('/api/radio/cover?trackId=' + enc(trackId), {
    method: 'POST', headers: { 'Content-Type': file.type || 'application/octet-stream' }, body: file
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || 'Не удалось загрузить обложку');
  return result.track;
}
async function viewRadio() {
  clearTimeout(radioOrderUi.cooldownTimer);
  clearInterval(radioOrderUi.etaTimer);
  setTitle('Радио'); setActive('radio');
  const canManageRadio = !!(me && me.canManageRadio);
  const canHostRadio = !!(me && me.canHostRadio);
  const canRequestRadio = !!(me && !me.banned);
  const [trackData, live, player, requestData, reportData, submissionData, greetingsData] = await Promise.all([
    api('GET', '/radio/tracks'),
    DEMO ? Promise.resolve({ active: false, speaker: '', listenerCount: 0, isBroadcaster: false, broadcasterSessionId: '' }) : api('GET', '/radio/live'),
    DEMO ? Promise.resolve({ active: false, track: null, nextTrack: null, history: [], mode: 'auto', startedAt: 0, serverTime: Date.now(), positionMs: 0 }) : api('GET', '/radio/player'),
    canRequestRadio ? api('GET', '/radio/requests') : Promise.resolve({ items: [], ownItems: [], canReview: false }),
    canRequestRadio ? api('GET', '/radio/reports') : Promise.resolve({ items: [], canReview: false }),
    canRequestRadio ? api('GET', '/radio/submissions') : Promise.resolve({ items: [], ownItems: [], canReview: false }),
    DEMO ? Promise.resolve({ canReview: false, items: [], ownItems: [], pendingItems: [] }) : api('GET', '/radio/greetings').catch(() => ({ canReview: false, items: [], ownItems: [], pendingItems: [] }))
  ]);
  const { items } = trackData;
  const favorites = getRadioFavorites();
  const mineByTrack = new Map();
  (requestData.ownItems || requestData.items || []).slice().sort((a, b) => a.createdAt - b.createdAt).forEach(request => {
    if (['pending', 'approved'].includes(request.status)) mineByTrack.set(request.trackId, request);
  });
  const openReportsByTrack = new Set((reportData.items || []).filter(report => report.status === 'open').map(report => report.trackId));
  const issueLabels = { audio: 'Аудио не запускается', title: 'Неверное название', artist: 'Неверный исполнитель', other: 'Другое' };
  const formatRadioEta = milliseconds => {
    const remaining = Math.max(0, Number(milliseconds) || 0);
    if (remaining < 60000) return remaining < 1000 ? 'Уже скоро' : `≈ ${Math.ceil(remaining / 1000)} сек`;
    const minutes = Math.ceil(remaining / 60000);
    return minutes < 60 ? `≈ ${minutes} мин` : `≈ ${Math.floor(minutes / 60)} ч ${minutes % 60 ? `${minutes % 60} мин` : ''}`.trim();
  };
  const radioQueue = Array.isArray(player.queue) ? player.queue : [];
  const requestCooldownUntil = Number(requestData.cooldownUntil) || 0;
  const requestCooldownSeconds = Math.max(0, Math.ceil((requestCooldownUntil - Date.now()) / 1000));
  const requestCooldownLabel = requestCooldownSeconds
    ? `Следующий трек можно заказать через ${Math.floor(requestCooldownSeconds / 60) ? `${Math.floor(requestCooldownSeconds / 60)} мин ` : ''}${requestCooldownSeconds % 60} сек`
    : '';
  const winterActive = !!player.winterVibe;
  const trackRows = items.map(track => {
    const request = mineByTrack.get(track.id);
    const locked = !!request;
    const cooldown = requestCooldownUntil > Date.now();
    const queuedRequest = request && radioQueue.find(item => item.id === request.id);
    const button = canRequestRadio
      ? `<button type="button" class="radio-request-button" data-radio-request="${esc(track.id)}" ${locked || cooldown || winterActive ? 'disabled' : ''} aria-label="${winterActive ? 'Заказ песен временно закрыт' : locked ? 'Заявка уже отправлена' : cooldown ? requestCooldownLabel : 'Заказать композицию'}" title="${winterActive ? 'Сейчас идёт эфир «Зимний вайб»' : cooldown && !locked ? esc(requestCooldownLabel) : ''}">${radioIcon(locked ? 'check' : 'play')}</button>`
      : `<a class="radio-request-button" href="#/login" aria-label="Войдите, чтобы заказать композицию">${radioIcon('play')}</a>`;
    const status = request ? `<span class="radio-request-state" ${queuedRequest ? `data-radio-eta-until="${Date.now() + Math.max(0, Number(queuedRequest.etaMs) || 0)}" data-radio-eta-prefix="В очереди · место ${queuedRequest.position} · "` : ''}>${queuedRequest ? `В очереди · место ${queuedRequest.position} · ${formatRadioEta(queuedRequest.etaMs)}` : request.status === 'approved' ? 'В очереди · прозвучит автоматически' : 'Заявка отправлена'}</span>` : '';
    const reported = openReportsByTrack.has(track.id);
    const reportButton = canRequestRadio
      ? `<button type="button" class="radio-report-button ${reported ? 'is-reported' : ''}" data-radio-report="${esc(track.id)}" ${reported ? 'disabled' : ''} aria-label="${reported ? 'Жалоба уже отправлена' : 'Сообщить о проблеме с треком'}" title="${reported ? 'Жалоба уже отправлена' : 'Сообщить о проблеме с треком'}"><span class="radio-report-icon">${reported ? '✓' : '⚠️'}</span></button>` : '';
    const favorite = favorites.has(track.id);
    const durBadge = track.durationMs ? ` · ${formatRadioClock(track.durationMs)}` : '';
    return `<article class="radio-order-row ${locked ? 'is-queued' : ''}" data-radio-track-id="${esc(track.id)}" data-radio-winter="${track.winterVibe ? '1' : '0'}" data-radio-search="${esc((track.title + ' ' + track.artist + ' ' + track.uploader).toLowerCase())}">
      <div class="radio-order-art" aria-hidden="true">${track.coverUrl ? `<img src="${esc(track.coverUrl)}" alt="" loading="lazy">` : '<svg viewBox="0 0 24 24"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>'}</div>
      <div class="radio-order-info"><strong>${esc(track.title)}${track.winterVibe ? ' <span class="radio-winter-pill-sm">❄</span>' : ''}</strong><span>${esc(track.artist || 'Добавил ' + track.uploader)}${durBadge}</span>${status}</div>
      <div class="radio-order-actions" role="group" aria-label="Действия с треком">${reportButton}
        <button type="button" class="radio-favorite-button ${favorite ? 'active' : ''}" data-radio-favorite-toggle="${esc(track.id)}" aria-pressed="${favorite}" aria-label="${favorite ? 'Убрать из избранного' : 'В избранное'}" title="${favorite ? 'Убрать из избранного' : 'В избранное'}">${radioIcon('heart')}</button>${button}
      </div>
    </article>`;
  }).join('');
  const libraryTracks = items.map(track => `<article class="card radio-track ${track.winterVibe ? 'is-winter-track' : ''}" data-radio-track="${esc(track.id)}" data-radio-lib-search="${esc((track.title + ' ' + track.artist + ' ' + track.uploader).toLowerCase())}">
    <div class="radio-track-head"><div class="radio-track-art" aria-hidden="true">${track.coverUrl ? `<img src="${esc(track.coverUrl)}" alt="" loading="lazy">` : '<svg viewBox="0 0 24 24"><path d="M4 10v4m4-8v12m4-15v18m4-13v8m4-6v4"/></svg>'}</div>
      <div class="radio-track-info"><h3>${esc(track.title)}${track.winterVibe ? ' <span class="radio-winter-tag">❄ Зимний вайб</span>' : ''}</h3><div class="small muted">${track.artist ? esc(track.artist) + ' · ' : ''}${track.durationMs ? formatRadioClock(track.durationMs) + ' · ' : ''}Добавил ${esc(track.uploader)} · ${ago(track.uploadedAt)} · ${fmtSize(track.size)}</div></div>
      ${canHostRadio ? `<label class="radio-winter-check ${track.winterVibe ? 'is-checked' : ''}" title="Отметить трек как новогодний (для режима «Зимний вайб»)"><input type="checkbox" data-radio-winter-track="${esc(track.id)}" ${track.winterVibe ? 'checked' : ''}><span>❄ Новогодний</span></label>` : ''}
      ${me && me.canManageRadio ? `<button type="button" class="sm radio-cover-select" data-radio-cover-select="${esc(track.id)}">${radioIcon('spark')}${track.coverUrl ? 'Сменить обложку' : 'Добавить обложку'}</button><input type="file" class="hidden" accept="image/jpeg,image/png,image/gif,image/webp" data-radio-cover-input="${esc(track.id)}">` : ''}
      ${canHostRadio ? `<button type="button" class="primary radio-play-all" data-radio-play="${esc(track.id)}" title="Сначала прозвучит джингл, затем выбранный трек">${radioIcon('play')} ${canManageRadio ? 'Джингл → трек' : 'В эфир через джингл'}</button>` : '<span class="radio-access">В плейлисте</span>'}
      ${me && me.canManageRadio ? `<button type="button" class="radio-delete" data-radio-delete aria-label="Удалить трек" title="Удалить трек">×</button>` : ''}</div>
  </article>`).join('');
  const historyRows = (player.history || []).map(item => `<article class="radio-history-row">
    <div class="radio-history-art" aria-hidden="true">${item.coverUrl ? `<img src="${esc(item.coverUrl)}" alt="" loading="lazy">` : '<svg viewBox="0 0 24 24"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>'}</div>
    <div class="radio-history-info"><strong>${esc(item.title)}</strong><span>${esc(item.artist || 'Радио Подольска')}</span></div>
    <time datetime="${new Date(item.playedAt).toISOString()}">${new Date(item.playedAt).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</time>
  </article>`).join('');
  const queueRows = radioQueue.map((item, qIdx) => `<article class="radio-queue-row">
    <span class="radio-queue-position">${item.position}</span>
    <div class="radio-queue-art" aria-hidden="true">${item.coverUrl ? `<img src="${esc(item.coverUrl)}" alt="" loading="lazy">` : radioIcon('playlist')}</div>
    <div class="radio-queue-info"><strong>${esc(item.title)}</strong><span>${esc(item.artist || 'Радио Подольска')}</span></div>
    ${canHostRadio && !DEMO ? `<div class="radio-queue-host-btns">
      <button type="button" class="sm" data-radio-queue-move="${esc(item.id)}" data-dir="-1" ${qIdx === 0 ? 'disabled' : ''} title="Поднять выше" aria-label="Поднять выше">▲</button>
      <button type="button" class="sm" data-radio-queue-move="${esc(item.id)}" data-dir="1" ${qIdx === radioQueue.length - 1 ? 'disabled' : ''} title="Опустить ниже" aria-label="Опустить ниже">▼</button>
    </div>` : ''}
    <span class="radio-queue-eta" data-radio-eta-until="${Date.now() + Math.max(0, Number(item.etaMs) || 0)}">${formatRadioEta(item.etaMs)}</span>
  </article>`).join('');
  const queuePanel = `<section class="panel radio-queue-panel">
    <div class="radio-section-title"><div class="radio-heading-lockup">${radioIcon('queue')}<div><span class="radio-mini-label">ЭФИРНАЯ ОЧЕРЕДЬ</span><h2>Что прозвучит дальше</h2><span class="small muted">Время примерное и зависит от длительности композиций</span></div></div>
      <div class="radio-queue-header-actions">
        ${canHostRadio && !DEMO ? `<button type="button" class="sm" id="radioQueueRandomBtn" title="Добавить случайный трек в очередь">🎲 Случайный</button><button type="button" class="sm primary" id="radioSkipNextBtn" title="Переключить на следующий трек">⏭ Следующий</button>` : ''}
        <span class="radio-access" id="radioQueueCount">${radioQueue.length} ${radioQueue.length === 1 ? 'ЗАЯВКА' : 'ЗАЯВОК'}</span>
      </div>
    </div>
    ${player.lastSkip ? `<div class="radio-skip-notice" role="status"><b>Автопропуск:</b> «${esc(player.lastSkip.title)}» — ${esc(player.lastSkip.reason)}.</div>` : ''}
    <div class="radio-queue-list" id="radioQueueList">${queueRows || emptyBox('Очередь свободна', 'Закажи композицию в каталоге — она автоматически попадёт в эфир.')}</div>
  </section>`;
  const ownSubmissions = submissionData.ownItems || [];
  const ownSubmissionRows = ownSubmissions.map(submission => `<article class="radio-submission-row">
    <div><strong>${esc(submission.title)}</strong><span>${esc(submission.artist || 'Исполнитель не указан')} · ${ago(submission.uploadedAt)}</span>
      <small class="radio-submission-status ${submission.status === 'approved' ? 'is-approved' : submission.status === 'rejected' ? 'is-rejected' : ''}">${submission.status === 'approved' ? 'Добавлен в каталог' : submission.status === 'rejected' ? 'Отклонён' : 'Ожидает проверки'}</small>
      ${submission.status === 'rejected' && submission.reason ? `<small class="radio-submission-reason">Причина: ${esc(submission.reason)}</small>` : ''}
    </div>${submission.status === 'pending' && submission.fileUrl ? `<audio controls preload="none" src="${esc(submission.fileUrl)}" aria-label="Прослушать ${esc(submission.title)}"></audio>` : ''}
  </article>`).join('');
  const upload = canRequestRadio ? `<section class="panel radio-upload-panel"><div class="radio-section-title"><div class="radio-heading-lockup">${radioIcon('upload')}<div><span class="radio-mini-label">${canManageRadio ? 'УПРАВЛЕНИЕ ЭФИРОМ' : 'ПРЕДЛОЖИТЬ МУЗЫКУ'}</span><h2>${canManageRadio ? 'Добавить трек' : 'Загрузить свой трек'}</h2><span class="small muted" id="radioUploadSubtitle">${canManageRadio ? 'Трек сразу появится в каталоге' : 'После проверки Web Developer трек появится в общем каталоге'}</span></div></div><span class="radio-access">${canManageRadio ? 'WEB DEVELOPER' : 'НА МОДЕРАЦИИ'}</span></div>
    ${canManageRadio ? `<div class="radio-upload-tabs" role="tablist" aria-label="Категория загрузки"><button type="button" class="active" data-radio-upload-tab="regular" role="tab" aria-selected="true">Обычный эфир</button><button type="button" data-radio-upload-tab="winter" role="tab" aria-selected="false">❄ Зимний вайб</button></div>` : ''}
    <form id="radioUploadForm" class="form-grid radio-upload-form">
      <div class="wide radio-upload-drop" data-radio-audio-drop tabindex="0" role="group" aria-label="Выбрать или перетащить аудиофайл">
        <span class="radio-upload-drop-icon">${radioIcon('upload')}</span>
        <span class="radio-upload-drop-copy"><b>Перетащи аудиофайл сюда</b><small>MP3, OGG, WAV, FLAC или M4A · до 25 МБ</small><strong id="radioAudioFileName">Аудиофайл не выбран</strong></span>
        <button type="button" class="radio-upload-pick" data-radio-audio-select>Выбрать файл</button>
        <input id="radioFile" class="radio-upload-file-input" name="file" type="file" accept=".mp3,.ogg,.wav,.flac,.m4a,audio/mpeg,audio/ogg,audio/wav,audio/flac,audio/mp4" aria-required="true" aria-label="Аудиофайл трека">
      </div>
      <div class="wide radio-upload-grid">
        <div class="radio-upload-field"><label for="radioTitle">Название трека *</label><input id="radioTitle" name="title" maxlength="100" required placeholder="Название композиции"></div>
        <div class="radio-upload-field"><label for="radioArtist">Исполнитель</label><input id="radioArtist" name="artist" maxlength="80" placeholder="Название группы или артиста"></div>
      </div>
      <div class="wide radio-upload-field">
        <label for="radioCoverFile">Обложка трека <span class="muted">(необязательно)</span></label>
        <div class="radio-upload-drop radio-cover-drop">
          <span class="radio-upload-drop-icon">${radioIcon('spark')}</span>
          <span class="radio-upload-drop-copy"><b>Обложка появится автоматически, если встроена в MP3</b><small>Можно заменить своей картинкой · JPG, PNG, GIF или WebP · до 5 МБ</small></span>
          <button type="button" class="radio-upload-pick" data-radio-cover-select-button>Выбрать обложку</button>
          <input id="radioCoverFile" class="radio-upload-file-input" name="cover" type="file" accept="image/jpeg,image/png,image/gif,image/webp" aria-label="Файл обложки">
        </div>
        <div id="radioCoverPreview" class="radio-cover-preview hidden"></div>
      </div>
      <div id="radioUploadProgress" class="wide radio-upload-progress hidden" role="status" aria-live="polite">
        <div class="radio-upload-progress-copy"><span id="radioUploadStatus">Подготовка файла…</span><b id="radioUploadPercent">0%</b></div>
        <div class="radio-upload-progress-track"><i></i></div>
      </div>
      ${canHostRadio && !canManageRadio ? `<div class="wide"><label class="radio-winter-check radio-upload-winter-check"><input type="checkbox" id="radioUploadWinterCheck"><span>❄ Новогодний трек (для режима «Зимний вайб»)</span></label></div>` : ''}
      <div class="wide radio-upload-submit"><span class="radio-upload-note" id="radioUploadNote">${canManageRadio ? 'Название и исполнитель можно поправить до загрузки.' : 'Можно держать до трёх треков одновременно на рассмотрении.'}</span><button class="primary" type="submit" id="radioUploadSubmitBtn">${canManageRadio ? 'Добавить в библиотеку' : 'Отправить на проверку'}</button></div>
    </form>${ownSubmissionRows ? `<div class="radio-submission-list">${ownSubmissionRows}</div>` : ''}</section>` : '';
  const pendingSubmissionRows = (submissionData.items || []).map(submission => `<article class="radio-review-submission">
    <div class="radio-review-submission-info"><strong>${esc(submission.title)}</strong><span>${esc(submission.artist || 'Исполнитель не указан')} · ${esc(submission.uploader)} · ${ago(submission.uploadedAt)} · ${fmtSize(submission.size)}</span></div>
    ${submission.fileUrl ? `<audio controls preload="none" src="${esc(submission.fileUrl)}" aria-label="Прослушать ${esc(submission.title)}"></audio>` : ''}
    ${submission.coverUrl ? `<img class="radio-review-cover" src="${esc(submission.coverUrl)}" alt="Обложка ${esc(submission.title)}" loading="lazy">` : ''}
    <label class="radio-review-reason">Причина отказа (необязательно)<input type="text" maxlength="240" data-radio-submission-reason="${esc(submission.id)}" placeholder="Например: трек не подходит радио"></label>
    <div class="radio-review-actions"><button type="button" class="sm primary" data-radio-submission-review="approved" data-submission-id="${esc(submission.id)}">Одобрить</button><button type="button" class="sm" data-radio-submission-review="rejected" data-submission-id="${esc(submission.id)}">Отклонить</button></div>
  </article>`).join('');
  const submissionReviewPanel = submissionData.canReview ? `<section class="panel radio-submission-review-panel">
    <div class="radio-section-title"><div class="radio-heading-lockup">${radioIcon('upload')}<div><span class="radio-mini-label">МОДЕРАЦИЯ</span><h2>Загрузки игроков</h2><span class="small muted">Треки станут доступны после одобрения</span></div></div><span class="radio-access">WEB DEVELOPER</span></div>
    <div class="radio-submission-review-list">${pendingSubmissionRows || emptyBox('Новых загрузок нет', 'Заявки игроков появятся здесь.')}</div>
  </section>` : '';
  const liveButton = radioLiveButtonHtml(live);
  const advertisementActive = player.mode === 'advertisement';
  const liveMessage = radioVoice.mode === 'host'
    ? radioVoice.voiceActive ? 'Вы говорите в эфире. Нажмите «Закончить говорить», чтобы выключить микрофон.' : 'Эфир идёт. Микрофон выключен, музыка играет на обычной громкости.'
    : radioVoice.mode === 'listener' ? `Ведущий ${esc(live.speaker)} подключён автоматически.`
      : live.active ? `Подключаем ведущего ${esc(live.speaker)} автоматически…`
        : 'Голосовой эфир сейчас не идёт';
  const moodMeta = {
    auto: { label: 'Авто-режим', icon: '✨' },
    ny2027: { label: 'Новый год 2027', icon: '🎆' },
    holiday: { label: 'Зимний вайб', icon: '❄' },
    victory: { label: '9 Мая · Салют', icon: '🎖' },
    halloween: { label: 'Хэллоуин', icon: '🎃' },
    love: { label: 'Романтика', icon: '💖' },
    party: { label: 'Клубный сет', icon: '🔥' },
    lofi: { label: 'Ночной лоу-фай', icon: '🌙' },
    drive: { label: 'Утренний драйв', icon: '⚡' },
    chill: { label: 'Спокойный вечер', icon: '🎧' }
  };
  const activeMood = player.mood || (winterActive ? 'holiday' : 'auto');
  const hostPendingGreetings = (greetingsData.pendingItems || []).slice(0, 6);
  const hostLiveFeedRows = [
    ...hostPendingGreetings.map(g => `<div class="radio-studio-feed-row is-greeting">
      <div class="rsf-main"><span class="rsf-tag">ПРИВЕТ</span><strong>${esc(g.authorName)}${g.to ? ` → ${esc(g.to)}` : ''}</strong><small>${esc(g.text)}</small></div>
      <div class="rsf-acts">
        ${greetingsData.canReview ? `<button type="button" class="sm primary" data-radio-greeting-review="approved" data-greeting-id="${esc(g.id)}">В эфир</button><button type="button" class="sm" data-radio-greeting-review="rejected" data-greeting-id="${esc(g.id)}">✕</button>` : '<span class="small muted">На проверке</span>'}
      </div>
    </div>`),
    ...radioQueue.slice(0, 6).map((q, qi) => `<div class="radio-studio-feed-row is-order">
      <div class="rsf-main"><span class="rsf-tag order">#${q.position}</span><strong>${esc(q.title)}</strong><small>${esc(q.artist || 'Радио Подольска')} · ${formatRadioEta(q.etaMs)}</small></div>
      <div class="rsf-acts">
        <button type="button" class="sm" data-radio-queue-move="${esc(q.id)}" data-dir="-1" ${qi === 0 || DEMO ? 'disabled' : ''} title="Выше">▲</button>
        <button type="button" class="sm" data-radio-queue-move="${esc(q.id)}" data-dir="1" ${qi === radioQueue.length - 1 || DEMO ? 'disabled' : ''} title="Ниже">▼</button>
      </div>
    </div>`)
  ].join('');
  const pendingModCount = (greetingsData.pendingItems ? greetingsData.pendingItems.length : 0) + (submissionData.items ? submissionData.items.length : 0) + (reportData.items ? reportData.items.length : 0);
  const studioBar = canHostRadio ? `<section class="panel radio-studio-bar">
      <div class="radio-studio-bar-left">
        <div class="radio-live-indicator ${live.active ? 'on' : ''}"><i></i><span>${live.active ? 'В ЭФИРЕ' : 'ОФЛАЙН'}</span></div>
        <div class="radio-studio-bar-meta">
          <strong>Пульт ведущего</strong>
          <small id="radioLiveStatus">${liveMessage}</small>
        </div>
      </div>
      <div class="radio-studio-bar-stats">
        <span id="radioListenerCount">${live.listenerCount} ${live.listenerCount === 1 ? 'слушатель' : 'слушателей'} голосом</span>
        <span>На сайте: <b id="radioHostMusicListeners">0 слушателей</b></span>
      </div>
      <div class="radio-studio-bar-actions">
        <div class="radio-live-controls">${liveButton}</div>
        <button type="button" class="sm primary" id="radioStudioSkipBtn" data-radio-skip-next ${DEMO ? 'disabled' : ''} title="Переключить на следующий трек">⏭ Следующий</button>
        <button type="button" class="sm" id="radioStudioRandomBtn" data-radio-queue-random ${DEMO ? 'disabled' : ''} title="Добавить случайный трек в очередь">🎲 Случайный</button>
        <button type="button" class="sm radio-ad-play" data-radio-ad-play ${advertisementActive || DEMO ? 'disabled' : ''}>${radioIcon(advertisementActive ? 'signal' : 'megaphone')} ${advertisementActive ? 'Реклама в эфире' : 'Реклама'}</button>
        <button type="button" class="sm radio-winter-toggle ${winterActive ? 'is-active' : ''}" data-radio-winter-toggle ${DEMO ? 'disabled' : ''}>❄ ${winterActive ? 'Выкл. зиму' : 'Зимний вайб'}</button>
      </div>
    </section>` : '';
  const livePanel = canHostRadio ? `<section class="panel radio-live-panel radio-host-console">
      <div class="radio-studio-tools">
        <article class="radio-host-card radio-soundboard-card">
          <div class="radio-host-card-top"><span class="radio-host-card-label">САУНДБОРД</span><span class="small muted">Звучит у всех</span></div>
          <h3>Быстрые эффекты</h3>
          <div class="radio-soundboard-grid">
            <button type="button" class="sm radio-sb-btn" data-radio-sb="jingle">🔔 Джингл</button>
            <button type="button" class="sm radio-sb-btn" data-radio-sb="applause">👏 Аплодисменты</button>
            <button type="button" class="sm radio-sb-btn" data-radio-sb="drum">🥁 Отбивка</button>
            <button type="button" class="sm radio-sb-btn" data-radio-sb="transition">✨ Переход</button>
            <button type="button" class="sm radio-sb-btn" data-radio-sb="alert">📢 Сигнал</button>
          </div>
        </article>
        <article class="radio-host-card radio-mood-card">
          <div class="radio-host-card-top"><span class="radio-host-card-label">АТМОСФЕРА ПЛЕЕРА</span><span class="small muted">${esc((moodMeta[activeMood] || moodMeta.auto).label)}</span></div>
          <h3>Настроение волны</h3>
          <div class="radio-mood-pills">
            ${Object.entries(moodMeta).map(([key, info]) => `<button type="button" class="sm radio-mood-btn ${activeMood === key ? 'active' : ''}" data-radio-mood="${key}" ${DEMO ? 'disabled' : ''}>${info.icon} ${info.label}</button>`).join('')}
          </div>
        </article>
        <article class="radio-host-card radio-announce-card">
          <div class="radio-host-card-top"><span class="radio-host-card-label">ЭКСТРЕННО В ЭФИР</span><span class="small muted">Баннер поверх экрана</span></div>
          <h3>Важное объявление</h3>
          <form id="radioAnnounceForm" class="radio-announce-form">
            <input type="text" id="radioAnnounceInput" maxlength="180" required placeholder="Например: В 20:00 розыгрыш призов в эфире!">
            <button type="submit" class="primary sm" id="radioAnnounceBtn" ${DEMO ? 'disabled' : ''}>📢 Выпустить</button>
          </form>
        </article>
      </div>
      <div class="radio-studio-feed-box">
        <div class="radio-studio-feed-head"><strong>Лента заказов и приветов</strong><span class="small muted">В очереди: ${radioQueue.length} · Приветов на проверке: ${hostPendingGreetings.length}</span></div>
        <div class="radio-studio-feed-list">${hostLiveFeedRows || '<div class="small muted">Новых заказов и приветов пока нет.</div>'}</div>
      </div>
    </section>` : '';
  const scheduleItems = Array.isArray(player.schedule) ? player.schedule : [];
  const scheduleRows = scheduleItems.map(slot => {
    const startDt = new Date(slot.startAt);
    const endDt = new Date(slot.startAt + (Number(slot.durationMin) || 60) * 60000);
    const isNow = Date.now() >= slot.startAt && Date.now() < endDt.getTime();
    const moodInfo = moodMeta[slot.mood] || moodMeta.auto;
    const canDel = canHostRadio && !DEMO && (me && (slot.hostId === me.id || canManageRadio));
    return `<article class="radio-schedule-row ${isNow ? 'is-live' : ''}">
      <div class="rsh-time"><b>${startDt.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' })}</b><span>${startDt.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })} – ${endDt.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}</span></div>
      <div class="rsh-info"><strong>${isNow ? '<span class="rsh-live-badge">В ЭФИРЕ</span> ' : ''}${esc(slot.title)}</strong><span>Ведущий: ${esc(slot.hostName)} · ${moodInfo.icon} ${moodInfo.label}</span></div>
      ${canDel ? `<button type="button" class="sm radio-schedule-del" data-radio-schedule-del="${esc(slot.id)}" title="Отменить бронь">✕</button>` : ''}
    </article>`;
  }).join('');
  const defaultSlotIso = new Date(Date.now() + 3600000 - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  const schedulePanel = `<section class="panel radio-schedule-panel">
    <div class="radio-section-title"><div class="radio-heading-lockup">${radioIcon('history')}<div><span class="radio-mini-label">РАСПИСАНИЕ ЭФИРОВ</span><h2>Ближайшие шоу ведущих</h2><span class="small muted">Во время эфира атмосфера плеера меняется автоматически</span></div></div><span class="radio-access">${scheduleItems.length ? `${scheduleItems.length} В СЕТКЕ` : 'СЕТКА'}</span></div>
    <div class="radio-schedule-list">${scheduleRows || emptyBox('Сетка свободна', 'Ближайшие авторские эфиры ведущих появятся здесь.')}</div>
    ${canHostRadio && !DEMO ? `<form id="radioScheduleForm" class="radio-schedule-form">
      <input type="text" id="radioSchedTitle" maxlength="80" required placeholder="Название эфира (например: Ночной чат)">
      <input type="datetime-local" id="radioSchedStart" required value="${defaultSlotIso}">
      <select id="radioSchedDur"><option value="30">30 мин</option><option value="60" selected>1 час</option><option value="90">1.5 часа</option><option value="120">2 часа</option></select>
      <select id="radioSchedMood">${Object.entries(moodMeta).map(([k, v]) => `<option value="${k}">${v.icon} ${v.label}</option>`).join('')}</select>
      <button type="submit" class="primary sm" id="radioSchedBtn">Забронировать слот</button>
    </form>` : ''}
  </section>`;
  const playlist = canManageRadio || canHostRadio ? `<section class="panel radio-library"><div class="radio-section-title"><div class="radio-heading-lockup">${radioIcon('playlist')}<div><span class="radio-mini-label">${canHostRadio ? 'УПРАВЛЕНИЕ ЭФИРОМ' : 'БИБЛИОТЕКА'}</span><h2>${canHostRadio ? 'Выбрать трек для эфира' : 'Плейлист'}</h2><span class="small muted">${items.length ? `${items.length} ${items.length === 1 ? 'трек' : items.length < 5 ? 'трека' : 'треков'}` : 'Плейлист пока пуст'}</span></div></div>
      <label class="radio-search"><span class="sr-only">Поиск в библиотеке</span><input id="radioLibrarySearch" type="search" placeholder="Найти в библиотеке..." autocomplete="off"><button type="button" aria-label="Поиск">${radioIcon('search')}</button></label>
      </div>
      ${libraryTracks || emptyBox('Пока тихо', 'Загрузите первый трек — он появится здесь и станет доступен всем посетителям.')}</section>` : '';
  const reportRows = (reportData.items || []).map(report => `<article class="radio-report-row">
    <div class="radio-report-info"><strong>${esc(report.trackTitle)}</strong><span>${esc(issueLabels[report.issue] || issueLabels.other)} · ${esc(report.username)} · ${ago(report.createdAt)}</span>${report.details ? `<p>${esc(report.details)}</p>` : ''}</div>
    <button type="button" class="sm" data-radio-report-resolve="${esc(report.id)}">Закрыть</button>
  </article>`).join('');
  const reportPanel = reportData.canReview ? `<section class="panel radio-reports-panel">
    <div class="radio-section-title"><div class="radio-heading-lockup">${radioIcon('signal')}<div><span class="radio-mini-label">ОБРАТНАЯ СВЯЯЗЬ</span><h2>Проблемы с треками</h2><span class="small muted">Жалобы слушателей из каталога</span></div></div><span class="radio-access">WEB DEVELOPER</span></div>
    <div class="radio-report-list">${reportRows || emptyBox('Ошибок нет', 'Новые сообщений о проблемах появятся здесь.')}</div>
  </section>` : '';
  const approvedGreetings = greetingsData.items || [];
  const pendingGreetings = greetingsData.pendingItems || [];
  const ownGreetings = greetingsData.ownItems || [];
  const greetingRows = approvedGreetings.map(g => `<article class="radio-greeting-card" data-radio-greeting-id="${esc(g.id)}">
    <div class="radio-greeting-head">
      <div class="radio-greeting-who"><strong>${esc(g.authorName)}</strong>${g.to ? `<span class="radio-greeting-arrow">→</span><span class="radio-greeting-to">${esc(g.to)}</span>` : ''}</div>
      <div class="radio-greeting-meta"><span>${ago(g.reviewedAt || g.createdAt)}</span>${greetingsData.canReview ? `<button type="button" class="radio-greeting-del" data-radio-greeting-delete="${esc(g.id)}" title="Убрать из эфира" aria-label="Убрать из эфира">×</button>` : ''}</div>
    </div>
    <p class="radio-greeting-text">${esc(g.text)}</p>
  </article>`).join('');
  const ownGreetingRows = ownGreetings.slice(0, 4).map(g => `<div class="radio-greeting-own-row">
    <span class="radio-greeting-own-msg">${g.to ? `<b>${esc(g.to)}:</b> ` : ''}${esc(g.text)}</span>
    <span class="radio-submission-status ${g.status === 'approved' ? 'is-approved' : g.status === 'rejected' ? 'is-rejected' : ''}">${g.status === 'approved' ? 'В эфире' : g.status === 'rejected' ? 'Отклонено' : 'На проверке'}</span>
  </div>`).join('');
  const greetingsPanel = `<section class="panel radio-greetings-panel">
    <div class="radio-section-title"><div class="radio-heading-lockup">${radioIcon('spark')}<div><span class="radio-mini-label">ПРИВЕТЫ И ПОЗДРАВЛЕНИЯ</span><h2>Передать привет в эфир</h2><span class="small muted">${greetingsData.canReview ? 'Одобренные сообщения видны всем слушателям радио' : 'Перед публикацией в эфире сообщение проверяет Web Developer'}</span></div></div><span class="radio-access">${approvedGreetings.length ? `${approvedGreetings.length} В ЭФИРЕ` : 'ЭФИР'}</span></div>
    <div class="radio-greetings-feed" id="radioGreetingsFeed">${greetingRows || emptyBox('Пока тихо', 'Стань первым, кто передаст привет или поздравление игрокам в эфир.')}</div>
    ${canRequestRadio ? `<form id="radioGreetingForm" class="radio-greeting-form">
      <div class="radio-greeting-fields">
        <input type="text" name="to" maxlength="60" placeholder="Кому (необязательно, например: всем или ник друга)">
        <input type="text" name="text" maxlength="180" required placeholder="Текст привета или поздравления (до 180 символов)…">
      </div>
      <div class="radio-greeting-actions">
        <span class="small muted">${greetingsData.canReview ? 'Как Web Developer вы публикуете без очереди' : 'Лимит: 1 сообщение в 2 минуты · проверяется модератором'}</span>
        <button type="submit" class="primary" id="radioGreetingSubmitBtn">${greetingsData.canReview ? 'Опубликовать в эфир' : 'Отправить на проверку'}</button>
      </div>
    </form>${ownGreetingRows ? `<div class="radio-greeting-own">${ownGreetingRows}</div>` : ''}` : `<div class="radio-greeting-login"><a class="btn sm" href="#/login">Войдите через Discord</a><span class="small muted">чтобы передать привет или поздравление в эфир</span></div>`}
  </section>`;
  const pendingGreetingRows = pendingGreetings.map(g => `<article class="radio-review-submission" data-radio-pending-greeting="${esc(g.id)}">
    <div class="radio-review-head">
      <div><strong>${esc(g.authorName)}${g.to ? ` → ${esc(g.to)}` : ''}</strong><span>Отправлено ${ago(g.createdAt)}</span></div>
      <span class="radio-access">НА ПРОВЕРКЕ</span>
    </div>
    <p class="radio-greeting-text">${esc(g.text)}</p>
    <div class="radio-review-actions">
      <button type="button" class="primary" data-radio-greeting-review="approved" data-greeting-id="${esc(g.id)}">В эфир</button>
      <button type="button" class="sm" data-radio-greeting-review="rejected" data-greeting-id="${esc(g.id)}">Отклонить</button>
    </div>
  </article>`).join('');
  const greetingsReviewPanel = greetingsData.canReview ? `<section class="panel radio-greetings-review-panel">
    <div class="radio-section-title"><div class="radio-heading-lockup">${radioIcon('spark')}<div><span class="radio-mini-label">МОДЕРАЦИЯ ПРИВЕТОВ</span><h2>Проверка поздравлений в эфир</h2><span class="small muted">Одобренные сообщения сразу появятся на странице радио</span></div></div><span class="radio-access">${pendingGreetings.length} НА ПРОВЕРКЕ</span></div>
    <div class="radio-review-list">${pendingGreetingRows || emptyBox('Очередь пуста', 'Новых приветов на проверку пока нет.')}</div>
  </section>` : '';
  radioPlayerUi.live = live;
  radioPlayerUi.state = player;
  radioPlayerUi.syncedAt = Date.now();
  radioPlayerUi.volume = Number.isFinite(Number(player.volume)) ? Math.max(0, Math.min(1, Number(player.volume))) : 0.7;
  radioPlayerUi.localVolume = getRadioLocalVolume();
  const favoriteCount = items.filter(track => favorites.has(track.id)).length;
  const winterCount = items.filter(track => track.winterVibe).length;
  const currentIsJingle = !!(player.track && (String(player.track.id).startsWith('podolsk-radio-ident-') || String(player.track.id).startsWith('podolsk-radio-winter-')));
  const currentIsAdvertisement = player.mode === 'advertisement';
  const upNextTrack = player.upNextTrack;
  const upNextBy = player.upNextSource === 'request'
    ? `Заявка от ${player.upNextRequestedBy || 'игрока'}`
    : player.upNextSource === 'manual' ? 'Выбран ведущим радио'
      : player.upNextSource === 'resume' ? 'Трек продолжится с места остановки' : 'Выбран авто-диджеем';
  const volumeControl = `<section class="panel radio-volume-panel">
    <div class="radio-section-title"><div class="radio-heading-lockup">${radioIcon('volume')}<div><span class="radio-mini-label">АУДИО</span><h2>Настрой звук под себя</h2></div></div><span class="radio-access">Только у меня</span></div>
    <div class="radio-local-playback-control"><span><b>Воспроизведение на этом устройстве</b><small>Включается только по вашему нажатию и не влияет на других слушателей</small></span><button type="button" class="radio-local-playback-toggle" id="radioLocalPlaybackToggle" aria-pressed="${radioPlaybackEnabled}">${radioPlaybackEnabled ? 'Выключить радио у меня' : 'Включить радио'}</button></div>
    <label class="radio-volume-control" for="radioLocalVolume"><span class="radio-volume-description"><b>Личная громкость</b><small>Изменения слышишь только ты</small></span><span class="radio-volume-input"><input id="radioLocalVolume" type="range" min="0" max="100" step="1" value="${Math.round(radioPlayerUi.localVolume * 100)}" aria-label="Моя громкость радио"><b id="radioLocalVolumeValue">${Math.round(radioPlayerUi.localVolume * 100)}%</b></span></label>
    ${canManageRadio ? `<label class="radio-volume-control" for="radioGlobalVolume"><span class="radio-volume-description"><b>Общая громкость</b><small>Уровень для всех слушателей</small></span><span class="radio-volume-input"><input id="radioGlobalVolume" type="range" min="0" max="100" step="1" value="${Math.round(radioPlayerUi.volume * 100)}" aria-label="Общая громкость радио"><b id="radioVolumeValue">${Math.round(radioPlayerUi.volume * 100)}%</b></span></label>` : ''}
  </section>`;
  const requestPanel = `<section class="panel radio-order-panel ${winterActive ? 'is-winter-locked' : ''}">
    <div class="radio-discovery-heading"><div class="radio-heading-lockup">${radioIcon('queue')}<div><span class="radio-mini-label">ТВОЯ МУЗЫКА В ЭФИРЕ</span><h2>Заказать трек</h2><span class="small muted" id="radioRequestCooldownHint" ${requestCooldownUntil > Date.now() ? `data-radio-cooldown-until="${requestCooldownUntil}"` : ''}>${requestCooldownLabel || 'Попадёт в очередь автоматически · один заказ в минуту'}</span></div></div>
      <label class="radio-search"><span class="sr-only">Поиск по трекам</span><input id="radioTrackSearch" type="search" placeholder="Найти трек..." autocomplete="off"><button type="button" aria-label="Поиск">${radioIcon('search')}</button></label>
    </div>
    <div id="radioWinterOrderLock" class="radio-order-locked ${winterActive ? '' : 'hidden'}" role="status">${radioIcon('spark')}<div><b>Сейчас идёт эфир «Зимний вайб»</b><span>Во время этого блока заказ песен временно недоступен.</span></div></div>
    <div class="radio-order-toolbar"><div class="radio-order-filters" role="group" aria-label="Фильтр каталога">
      <button type="button" class="active" data-radio-order-filter="all" aria-pressed="true">Все <span>${items.length}</span></button>
      <button type="button" data-radio-order-filter="favorites" aria-pressed="false">Избранное <span data-radio-favorites-count>${favoriteCount}</span></button>
      ${winterCount ? `<button type="button" data-radio-order-filter="winter" aria-pressed="false">❄ Новогодние <span>${winterCount}</span></button>` : ''}
    </div><span class="radio-order-hint">${radioIcon('heart')} — быстрый доступ</span></div>
    <div class="radio-order-list" id="radioOrderList">${trackRows}</div>
    <div id="radioOrderEmpty" class="empty ${items.length ? 'hidden' : ''}">${items.length ? 'В этой подборке пока нет треков.' : 'Плейлист пока пуст.'}</div>
  </section>`;
  const historyPanel = `<section class="panel radio-history-panel">
    <div class="radio-section-title"><div class="radio-heading-lockup">${radioIcon('history')}<div><span class="radio-mini-label">ПРОЗВУЧАЛО</span><h2>Недавно в эфире</h2><span class="small muted">Треки, которые уже играли</span></div></div><span class="radio-access">ПОСЛЕДНИЕ 20</span></div>
    <div class="radio-history-list" id="radioHistoryList">${historyRows || emptyBox('Эфир только начинается', 'Здесь появятся уже прозвучавшие композиции.')}</div>
  </section>`;
  const hasStudioTab = canHostRadio || canManageRadio || reportData.canReview || submissionData.canReview || greetingsData.canReview;
  if (radioActiveTab === 'studio' && !hasStudioTab) radioActiveTab = 'air';
  const localVolPct = Math.round(radioPlayerUi.localVolume * 100);
  const nyNow = new Date();
  const nyYear = nyNow.getFullYear();
  const nyNext = new Date(nyYear + 1, 0, 1, 0, 0, 0, 0);
  const nyDiff = Math.max(0, nyNext.getTime() - nyNow.getTime());
  const nySecTotal = Math.floor(nyDiff / 1000);
  const nyDays = Math.floor(nySecTotal / 86400);
  const nyHours = Math.floor((nySecTotal % 86400) / 3600);
  const nyMins = Math.floor((nySecTotal % 3600) / 60);
  const nySecs = nySecTotal % 60;
  const nyPad = n => (n < 10 ? '0' + n : String(n));
  const nyYearStart = new Date(nyYear, 0, 1, 0, 0, 0, 0).getTime();
  const nyYearPct = Math.min(100, Math.max(0, ((nyNow.getTime() - nyYearStart) / (nyNext.getTime() - nyYearStart)) * 100)).toFixed(1);
  render(`<div class="radio-page radio-page-v2 radio-page-v3 ${winterActive ? 'is-winter-vibe' : ''}" data-radio-mood="${esc(activeMood)}">
    <canvas id="radioAtmosphereCanvas" class="radio-atmo-canvas" aria-hidden="true"></canvas>

    <section class="panel radio-intro radio-console">
      <div class="radio-cover-backdrop" id="radioCoverBackdrop" aria-hidden="true"><img id="radioCoverBackdropImage" alt=""></div>
      <div class="radio-winter-snow" aria-hidden="true"></div>
      <div class="radio-vibe-float-layer" id="radioVibeFloatLayer" aria-hidden="true"></div>

      <div class="radio-console-top">
        <div class="radio-console-brand">
          <span class="radio-fm-badge"><span class="radio-eq-mini" aria-hidden="true"><i></i><i></i><i></i></span> 104.7 FM · ПОДОЛЬСК</span>
          <span class="radio-eyebrow" id="radioHeroEyebrow">${radioIcon('signal')} ${winterActive ? 'PODOLSK RP <i></i> ❄ ЗИМНИЙ ВАЙБ' : player.activeShow ? `PODOLSK RP <i></i> ${esc(player.activeShow.title)}` : 'PODOLSK RP <i></i> RADIO'}</span>
          <span id="radioLivePill" class="radio-live-pill ${player.track ? 'is-live' : ''}"><i></i>${currentIsAdvertisement ? 'РЕКЛАМА В ЭФИРЕ' : winterActive && player.track ? '❄ ЗИМНИЙ ВАЙБ' : player.track ? 'В ЭФИРЕ' : 'ОЖИДАНИЕ'}</span>
          <span class="radio-console-stat">${items.length} треков</span>
          <span class="radio-listener-stat"><i></i><b id="radioListenerCountHome">${radioListenerLabel(player.listenerCount)}</b></span>
        </div>
        <div id="radioNyCountdown" class="radio-ny-cd radio-ny-cd-compact" title="До Нового ${nyYear + 1} года">
          <span class="material-symbols-outlined" aria-hidden="true">ac_unit</span>
          <span id="radioNyCdTitle" class="sr-only">До Нового ${nyYear + 1} года</span>
          <div class="radio-ny-cd-units" id="radioNyCdUnits">
            <span class="radio-ny-cd-box is-days"><b id="nyCdDays">${nyDays}</b><span id="nyCdDaysLbl">д</span></span>
            <span class="radio-ny-cd-box"><b id="nyCdHours">${nyPad(nyHours)}</b><span>ч</span></span>
            <span class="radio-ny-cd-box"><b id="nyCdMins">${nyPad(nyMins)}</b><span>м</span></span>
            <span class="radio-ny-cd-box"><b id="nyCdSecs">${nyPad(nySecs)}</b><span>с</span></span>
          </div>
        </div>
      </div>

      <div class="radio-console-stage">
        <div id="radioStage" class="radio-stage ${player.track ? 'is-playing' : ''}" aria-hidden="true">
          <div class="radio-stage-orbit orbit-one"></div><div class="radio-stage-orbit orbit-two"></div>
          <div class="radio-vinyl-wrap">
            <div class="radio-vinyl-ring"></div>
            <div class="radio-vinyl"><span class="radio-vinyl-groove"></span><img id="radioVinylCover" class="radio-vinyl-cover hidden" alt=""></div>
          </div>
          <svg class="radio-tonearm" viewBox="0 0 80 120" fill="none">
            <circle cx="58" cy="18" r="12" fill="#1e293b" stroke="rgba(148,163,184,.5)" stroke-width="2"/>
            <circle cx="58" cy="18" r="4.5" fill="#7dd3fc"/>
            <path d="M58 18 L48 76 L32 96" stroke="#cbd5e1" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>
            <rect x="24" y="92" width="14" height="20" rx="3" transform="rotate(28 31 102)" fill="#38bdf8"/>
          </svg>
          <span class="radio-stage-caption" id="radioStageCaption">${winterActive ? '<b>ЗИМНИЙ ВАЙБ</b><small>104.7 FM</small>' : '<b>PODOLSK</b><small>104.7 FM</small>'}</span>
        </div>

        <div class="radio-console-player">
          <div class="radio-console-kicker">
            <span id="radioHeroTitle" class="radio-console-tagline">${winterActive ? 'Зимний вайб · Новогодний эфир' : 'Твоя волна · Твой Подольск'}</span>
            <p id="radioHeroSubtitle" class="sr-only">${winterActive ? 'Праздничный музыкальный блок с особыми джинглами и зимней атмосферой города.' : 'Выбирай трек, передавай приветы и лови настроение города — музыка звучит без перезагрузок.'}</p>
          </div>

          <div class="radio-now-playing" id="radioCurrentCard">
            <div class="radio-now-label">
              <span class="radio-onair-symbol" id="radioCurrentSymbol">${radioIcon(currentIsAdvertisement ? 'megaphone' : currentIsJingle ? 'spark' : 'signal')}</span>
              <span class="radio-onair-label" id="radioCurrentLabel">${currentIsAdvertisement ? 'РЕКЛАМА В ЭФИРЕ' : player.track ? currentIsJingle ? 'СЕЙЧАС ДЖИНГЛ' : 'СЕЙЧАС ИГРАЕТ' : 'ЭФИР ГОТОВИТСЯ'}</span>
              <i class="radio-onair-dot ${player.track ? 'is-live' : ''}" id="radioCurrentDot"></i>
            </div>
            <h1 class="radio-current-title" id="radioCurrentTitle">${esc(player.track ? player.track.title : 'Ожидаем трек')}</h1>
            <div class="radio-onair-detail" id="radioCurrentDetail">${esc(currentIsAdvertisement ? 'Рекламный ролик · тихая музыкальная подложка' : currentIsJingle ? 'Заставка перед композицией' : player.track && player.track.artist || 'Авто-Диджей Podolsk RP')}</div>
          </div>

          <div class="radio-hero-controls">
            <button type="button" class="primary radio-hero-play-btn ${radioPlaybackEnabled ? 'is-playing' : ''}" id="radioHeroPlayBtn" aria-pressed="${radioPlaybackEnabled}">${radioPlaybackEnabled ? `${radioIcon('signal')} <span>Эфир играет · Пауза</span>` : `${radioIcon('play')} <span>Включить эфир</span>`}</button>
            <label class="radio-hero-vol" for="radioHeroLocalVolume" title="Личная громкость">
              <button type="button" class="radio-hero-mute-btn" id="radioHeroMuteBtn" title="Выключить / включить звук">${radioIcon('volume')}</button>
              <input id="radioHeroLocalVolume" type="range" min="0" max="100" step="1" value="${localVolPct}" aria-label="Громкость радио">
              <b id="radioHeroLocalVolumeValue">${localVolPct}%</b>
            </label>
            <button type="button" class="sm radio-hero-greet-btn" id="radioHeroGreetBtn">${radioIcon('spark')} <span>Привет в эфир</span></button>
          </div>

          <div class="radio-progress-wrap" id="radioProgressWrap">
            <span class="radio-progress-time" id="radioTimeElapsed">0:00</span>
            <div class="radio-progress-track" aria-label="Прогресс композиции"><div class="radio-progress-fill" id="radioProgressFill"></div><span class="radio-progress-thumb" id="radioProgressThumb"></span></div>
            <span class="radio-progress-time" id="radioTimeTotal">${player.track && player.track.durationMs ? formatRadioClock(player.track.durationMs) : '--:--'}</span>
          </div>
          <canvas id="radioVisualizerCanvas" width="540" height="44" class="radio-visualizer" aria-hidden="true"></canvas>
        </div>
      </div>

      <div class="radio-console-footer">
        <div class="radio-console-reactions">
          <div class="radio-vibe-bar" aria-label="Реакции на эфир">
            <button type="button" class="radio-vibe-btn" data-radio-vibe="🔥">🔥 <span>Огонь</span> <b data-vibe-cnt>0</b></button>
            <button type="button" class="radio-vibe-btn" data-radio-vibe="❤️">❤️ <span>Любовь</span> <b data-vibe-cnt>0</b></button>
            <button type="button" class="radio-vibe-btn" data-radio-vibe="❄️">❄️ <span>Зима</span> <b data-vibe-cnt>0</b></button>
            <button type="button" class="radio-vibe-btn" data-radio-vibe="🎉">🎉 <span>Топ</span> <b data-vibe-cnt>0</b></button>
          </div>
          <div class="radio-hero-moods" aria-label="Атмосфера волны">
            ${canHostRadio
              ? ['auto', 'ny2027', 'holiday', 'victory', 'halloween', 'love', 'party'].map(key => {
                  const info = moodMeta[key];
                  return info ? `<button type="button" class="radio-hero-mood-pill ${activeMood === key ? 'is-active' : ''}" data-hero-mood="${key}">${info.icon} ${info.label}</button>` : '';
                }).join('')
              : `<span class="radio-hero-mood-readonly" id="radioHeroMoodBadge">${(moodMeta[activeMood] || moodMeta.auto).icon} ${(moodMeta[activeMood] || moodMeta.auto).label}</span>`}
          </div>
        </div>
        <article class="radio-onair-item radio-onair-next">
          <div class="radio-onair-top">
            <span class="radio-onair-symbol" id="radioNextSymbol">${radioIcon(currentIsAdvertisement ? 'history' : 'playlist')}</span>
            <span class="radio-onair-label" id="radioNextLabel">${currentIsAdvertisement ? 'ПОСЛЕ РЕКЛАМЫ' : 'ДАЛЕЕ В ЭФИРЕ'}</span>
          </div>
          <strong id="radioNextTitle">${esc(upNextTrack ? upNextTrack.title : currentIsAdvertisement ? 'Очередь продолжится после ролика' : 'Пока нет трека в очереди')}</strong>
          <span class="radio-onair-detail" id="radioNextDetail">${esc(upNextTrack ? upNextBy : currentIsAdvertisement ? 'Эфир автоматически вернётся к музыке' : 'Закажите композицию в каталоге ниже')}</span>
        </article>
      </div>
    </section>

    <nav class="radio-tabs" role="tablist" aria-label="Разделы радио">
      <button type="button" role="tab" class="radio-tab-btn ${radioActiveTab === 'air' ? 'active' : ''}" data-radio-tab="air" aria-selected="${radioActiveTab === 'air'}">${radioIcon('queue')} <span>Эфир и заказы</span><em class="radio-tab-badge">${radioQueue.length}</em></button>
      <button type="button" role="tab" class="radio-tab-btn ${radioActiveTab === 'community' ? 'active' : ''}" data-radio-tab="community" aria-selected="${radioActiveTab === 'community'}">${radioIcon('spark')} <span>Приветы и сетка</span><em class="radio-tab-badge">${approvedGreetings.length + scheduleItems.length}</em></button>
      ${hasStudioTab ? `<button type="button" role="tab" class="radio-tab-btn ${radioActiveTab === 'studio' ? 'active' : ''}" data-radio-tab="studio" aria-selected="${radioActiveTab === 'studio'}">${radioIcon('signal')} <span>Студия ведущего</span>${pendingModCount ? `<em class="radio-tab-badge">${pendingModCount}</em>` : ''}${live.active ? '<i class="radio-tab-live-dot" title="Ведущий в эфире"></i>' : ''}</button>` : ''}
    </nav>
    <div class="radio-tab-panel ${radioActiveTab === 'air' ? '' : 'hidden'}" data-radio-panel="air">
      <div class="radio-air-workspace">
        <div class="radio-air-main">${requestPanel}</div>
        <div class="radio-air-side">${queuePanel}${historyPanel}</div>
      </div>
    </div>
    <div class="radio-tab-panel ${radioActiveTab === 'community' ? '' : 'hidden'}" data-radio-panel="community">
      <div class="radio-community-grid">${greetingsPanel}${schedulePanel}</div>
      ${!hasStudioTab ? upload : ''}
    </div>
    ${hasStudioTab ? `<div class="radio-tab-panel ${radioActiveTab === 'studio' ? '' : 'hidden'}" data-radio-panel="studio">
      ${studioBar}
      <div class="radio-studio-subtabs" role="tablist" aria-label="Инструменты студии">
        <button type="button" role="tab" class="radio-studio-subtab ${radioHostSubTab === 'deck' ? 'active' : ''}" data-radio-host-subtab="deck">🎛 Пульт и лента</button>
        <button type="button" role="tab" class="radio-studio-subtab ${radioHostSubTab === 'library' ? 'active' : ''}" data-radio-host-subtab="library">🎵 Плейлист и загрузка <em class="radio-tab-badge">${items.length}</em></button>
        <button type="button" role="tab" class="radio-studio-subtab ${radioHostSubTab === 'moderation' ? 'active' : ''}" data-radio-host-subtab="moderation">🛡 Модерация ${pendingModCount ? `<em class="radio-tab-badge">${pendingModCount}</em>` : ''}</button>
      </div>
      <div class="radio-studio-subpanel ${radioHostSubTab === 'deck' ? '' : 'hidden'}" data-radio-host-panel="deck">${livePanel}</div>
      <div class="radio-studio-subpanel ${radioHostSubTab === 'library' ? '' : 'hidden'}" data-radio-host-panel="library">${playlist}${upload}</div>
      <div class="radio-studio-subpanel ${radioHostSubTab === 'moderation' ? '' : 'hidden'}" data-radio-host-panel="moderation">${greetingsReviewPanel}${submissionReviewPanel}${reportPanel}</div>
    </div>` : ''}
  </div>`);
  const defaultOrderHint = 'Попадёт в очередь автоматически · один заказ в минуту';
  const scheduleRequestCooldown = until => {
    clearTimeout(radioOrderUi.cooldownTimer);
    if (until <= Date.now()) return;
    radioOrderUi.cooldownTimer = setTimeout(() => {
      if (location.hash !== '#/radio') return;
      $$('[data-radio-request]', content).forEach(button => {
        button.disabled = !!button.closest('.radio-order-row')?.classList.contains('is-queued');
        button.removeAttribute('title');
      });
      const hint = $('#radioRequestCooldownHint');
      if (hint) {
        hint.removeAttribute('data-radio-cooldown-until');
        hint.textContent = defaultOrderHint;
      }
    }, until - Date.now() + 50);
  };
  const updateRadioRequestState = (nextRequests, nextPlayer, newRequestId = '') => {
    const queue = Array.isArray(nextPlayer.queue) ? nextPlayer.queue : [];
    const ownRequests = (nextRequests.ownItems || nextRequests.items || [])
      .filter(request => ['pending', 'approved'].includes(request.status));
    const requestsByTrack = new Map(ownRequests.map(request => [request.trackId, request]));
    const queuedById = new Map(queue.map(item => [item.id, item]));
    const cooldownUntil = Number(nextRequests.cooldownUntil) || 0;
    $$('.radio-order-row', content).forEach(row => {
      const request = requestsByTrack.get(row.dataset.radioTrackId);
      row.classList.toggle('is-queued', !!request);
      const button = $('[data-radio-request]', row);
      if (button) {
        button.disabled = !!request || cooldownUntil > Date.now();
        button.innerHTML = radioIcon(request ? 'check' : 'play');
        button.setAttribute('aria-label', request ? 'Заявка уже отправлена'
          : cooldownUntil > Date.now() ? 'Заказывать трек можно раз в минуту' : 'Заказать композицию');
        if (cooldownUntil > Date.now() && !request) button.title = 'Заказывать трек можно раз в минуту';
        else button.removeAttribute('title');
      }
      let status = $('.radio-request-state', row);
      if (!request) { if (status) status.remove(); return; }
      if (!status) {
        status = document.createElement('span');
        status.className = 'radio-request-state';
        $('.radio-order-info', row).appendChild(status);
      }
      const queued = queuedById.get(request.id);
      if (queued) {
        status.textContent = `В очереди · место ${queued.position} · ${formatRadioEta(queued.etaMs)}`;
        status.dataset.radioEtaUntil = String(Date.now() + Math.max(0, Number(queued.etaMs) || 0));
        status.dataset.radioEtaPrefix = `В очереди · место ${queued.position} · `;
      } else {
        status.textContent = 'Заявка принята · рассчитываем место';
        status.removeAttribute('data-radio-eta-until');
        delete status.dataset.radioEtaPrefix;
      }
    });
    const queueList = $('#radioQueueList');
    if (queueList) {
      queueList.innerHTML = queue.length ? queue.map((item, qIdx) => `<article class="radio-queue-row ${item.id === newRequestId ? 'is-new' : ''}">
      <span class="radio-queue-position">${item.position}</span>
      <div class="radio-queue-art" aria-hidden="true">${item.coverUrl ? `<img src="${esc(item.coverUrl)}" alt="" loading="lazy">` : radioIcon('playlist')}</div>
      <div class="radio-queue-info"><strong>${esc(item.title)}</strong><span>${esc(item.artist || 'Радио Подольска')}</span></div>
      ${canHostRadio && !DEMO ? `<div class="radio-queue-host-btns">
        <button type="button" class="sm" data-radio-queue-move="${esc(item.id)}" data-dir="-1" ${qIdx === 0 ? 'disabled' : ''} title="Поднять выше" aria-label="Поднять выше">▲</button>
        <button type="button" class="sm" data-radio-queue-move="${esc(item.id)}" data-dir="1" ${qIdx === queue.length - 1 ? 'disabled' : ''} title="Опустить ниже" aria-label="Опустить ниже">▼</button>
      </div>` : ''}
      <span class="radio-queue-eta" data-radio-eta-until="${Date.now() + Math.max(0, Number(item.etaMs) || 0)}">${formatRadioEta(item.etaMs)}</span>
    </article>`).join('') : emptyBox('Очередь свободна', 'Закажи композицию в каталоге — она автоматически попадёт в эфир.');
      $$('[data-radio-queue-move]', queueList).forEach(btn => btn.onclick = async () => {
        if (DEMO) return;
        btn.disabled = true;
        try {
          await api('POST', '/radio/player/queue/move', { requestId: btn.dataset.radioQueueMove, dir: Number(btn.dataset.dir) || 1 });
          await viewRadio();
        } catch (err) {
          toast(err.message || 'Не удалось изменить порядок', 'err');
          btn.disabled = false;
        }
      });
    }
    const count = $('#radioQueueCount');
    if (count) count.textContent = `${queue.length} ${queue.length === 1 ? 'ЗАЯВКА' : 'ЗАЯВОК'}`;
    const hint = $('#radioRequestCooldownHint');
    if (hint) {
      if (cooldownUntil > Date.now()) {
        hint.dataset.radioCooldownUntil = String(cooldownUntil);
        const seconds = Math.ceil((cooldownUntil - Date.now()) / 1000);
        hint.textContent = `Следующий трек можно заказать через ${Math.floor(seconds / 60) ? `${Math.floor(seconds / 60)} мин ` : ''}${seconds % 60} сек`;
      } else {
        hint.removeAttribute('data-radio-cooldown-until');
        hint.textContent = defaultOrderHint;
      }
    }
    scheduleRequestCooldown(cooldownUntil);
  };
  const updateRadioEtas = () => {
    $$('[data-radio-eta-until]', content).forEach(element => {
      const eta = formatRadioEta(Number(element.dataset.radioEtaUntil) - Date.now());
      element.textContent = element.dataset.radioEtaPrefix ? `${element.dataset.radioEtaPrefix}${eta}` : eta;
    });
    const hint = $('#radioRequestCooldownHint');
    if (hint && hint.dataset.radioCooldownUntil) {
      const seconds = Math.max(0, Math.ceil((Number(hint.dataset.radioCooldownUntil) - Date.now()) / 1000));
      if (!seconds) {
        hint.removeAttribute('data-radio-cooldown-until');
        hint.textContent = defaultOrderHint;
        $$('[data-radio-request]', content).forEach(button => {
          button.disabled = !!button.closest('.radio-order-row')?.classList.contains('is-queued');
          button.removeAttribute('title');
        });
      } else {
        hint.textContent = `Следующий трек можно заказать через ${Math.floor(seconds / 60) ? `${Math.floor(seconds / 60)} мин ` : ''}${seconds % 60} сек`;
      }
    }
  };
  scheduleRequestCooldown(requestCooldownUntil);
  radioOrderUi.etaTimer = setInterval(() => {
    if (location.hash !== '#/radio') { clearInterval(radioOrderUi.etaTimer); return; }
    updateRadioEtas();
  }, 1000);
  showRadioSoundBanner();
  setRadioMusicDucked(radioVoice.voiceActive);
  showRadioRemoteAudio();
  applyRadioPlayerState(player);
  const search = $('#radioTrackSearch');
  let orderFilter = 'all';
  const applyTrackFilters = () => {
    const query = search ? search.value.trim().toLocaleLowerCase('ru-RU') : '';
    let visible = 0;
    $$('.radio-order-row', $('#radioOrderList')).forEach(row => {
      const matchesSearch = row.dataset.radioSearch.includes(query);
      const matchesFilter = orderFilter === 'favorites'
        ? favorites.has(row.dataset.radioTrackId)
        : orderFilter === 'winter'
          ? row.dataset.radioWinter === '1'
          : true;
      row.hidden = !(matchesSearch && matchesFilter);
      if (!row.hidden) visible++;
    });
    const empty = $('#radioOrderEmpty');
    if (empty) {
      empty.classList.toggle('hidden', visible > 0);
      const activeFavoriteCount = items.filter(track => favorites.has(track.id)).length;
      empty.textContent = !items.length ? 'Плейлист пока пуст.'
        : orderFilter === 'favorites' && !activeFavoriteCount ? 'Добавь треки в избранное кнопкой ♥.'
          : orderFilter === 'winter' ? 'Зимних треков по этому запросу не найдено.'
            : query ? 'По этому запросу ничего не найдено.' : 'В этой подборке пока нет треков.';
    }
  };
  if (search) search.oninput = applyTrackFilters;
  const libSearch = $('#radioLibrarySearch');
  if (libSearch) libSearch.oninput = () => {
    const q = libSearch.value.trim().toLocaleLowerCase('ru-RU');
    $$('.radio-library .radio-track', content).forEach(card => {
      card.hidden = !String(card.dataset.radioLibSearch || '').includes(q);
    });
  };
  $$('[data-radio-order-filter]', content).forEach(button => button.onclick = () => {
    orderFilter = button.dataset.radioOrderFilter;
    $$('[data-radio-order-filter]', content).forEach(item => {
      const active = item === button;
      item.classList.toggle('active', active);
      item.setAttribute('aria-pressed', String(active));
    });
    applyTrackFilters();
  });
  $$('[data-radio-favorite-toggle]', content).forEach(button => button.onclick = () => {
    const trackId = button.dataset.radioFavoriteToggle;
    if (favorites.has(trackId)) favorites.delete(trackId);
    else favorites.add(trackId);
    store.set(radioPreferenceKey('favorites'), [...favorites].join(','));
    const favorite = favorites.has(trackId);
    button.classList.toggle('active', favorite);
    button.innerHTML = radioIcon('heart');
    button.setAttribute('aria-pressed', String(favorite));
    button.setAttribute('aria-label', favorite ? 'Убрать из избранного' : 'В избранное');
    button.title = favorite ? 'Убрать из избранного' : 'В избранное';
    const count = $('[data-radio-favorites-count]', content);
    if (count) count.textContent = String(items.filter(track => favorites.has(track.id)).length);
    applyTrackFilters();
  });
  applyTrackFilters();
  $$('[data-radio-request]', content).forEach(button => button.onclick = async () => {
    button.disabled = true;
    let result;
    try { result = await api('POST', '/radio/requests', { trackId: button.dataset.radioRequest }); }
    catch (error) { toast(error.message, 'err'); button.disabled = false; return; }
    const submittedAt = Date.now();
    const optimisticRequests = {
      ownItems: [...(requestData.ownItems || requestData.items || []), result.request],
      cooldownUntil: submittedAt + 60000
    };
    const row = button.closest('.radio-order-row');
    if (row) row.classList.add('is-queued', 'is-just-queued');
    updateRadioRequestState(optimisticRequests, radioPlayerUi.state || player);
    toast('Заявка добавлена в очередь', 'ok');
    try {
      const [nextRequests, nextPlayer] = await Promise.all([api('GET', '/radio/requests'), api('GET', '/radio/player')]);
      if (location.hash === '#/radio' && row && row.isConnected) updateRadioRequestState(nextRequests, nextPlayer, result.request.id);
    } catch (error) {
      console.warn('Заявка принята, но очередь не удалось обновить:', error.message);
      if (location.hash === '#/radio' && row && row.isConnected) toast('Заявка принята, но очередь пока не обновилась', 'err');
    }
  });
  $$('[data-radio-report]', content).forEach(button => button.onclick = async () => {
    const selection = prompt('Что не так с треком?\n1 — аудио не запускается\n2 — неверное название\n3 — неверный исполнитель\n4 — другое', '1');
    if (selection === null) return;
    const issue = ({ '1': 'audio', '2': 'title', '3': 'artist', '4': 'other' })[selection.trim()];
    if (!issue) { toast('Выберите вариант от 1 до 4', 'err'); return; }
    const details = prompt('Дополнение (необязательно, до 240 символов):', '');
    if (details === null) return;
    button.disabled = true;
    try {
      await api('POST', '/radio/reports', { trackId: button.dataset.radioReport, issue, details });
      toast('Спасибо, сообщение отправлено Web Developer', 'ok');
      await viewRadio();
    } catch (error) { toast(error.message, 'err'); button.disabled = false; }
  });
  $$('[data-radio-report-resolve]', content).forEach(button => button.onclick = async () => {
    button.disabled = true;
    try {
      await api('POST', `/radio/reports/${enc(button.dataset.radioReportResolve)}/resolve`);
      toast('Жалоба закрыта', 'ok');
      await viewRadio();
    } catch (error) { toast(error.message, 'err'); button.disabled = false; }
  });
  const greetingForm = $('#radioGreetingForm');
  if (greetingForm) {
    greetingForm.onsubmit = async e => {
      e.preventDefault();
      if (DEMO) return toast('В демо-режиме приветы недоступны', 'err');
      const toInput = $('input[name="to"]', greetingForm);
      const textInput = $('input[name="text"]', greetingForm);
      const btn = $('#radioGreetingSubmitBtn');
      const to = toInput ? toInput.value.trim() : '';
      const text = textInput ? textInput.value.trim() : '';
      if (text.length < 3) return toast('Напишите текст привета (от 3 символов)', 'err');
      if (btn) btn.disabled = true;
      try {
        const res = await api('POST', '/radio/greetings', { to, text });
        const autoApproved = res && res.greeting && res.greeting.status === 'approved';
        if (autoApproved) showRadioGreetingToast(res.greeting);
        toast(autoApproved ? 'Привет опубликован в эфире' : 'Отправлено на проверку Web Developer', 'ok');
        await viewRadio();
      } catch (err) {
        toast(err.message || 'Не удалось отправить привет', 'err');
        if (btn) btn.disabled = false;
      }
    };
  }
  $$('[data-radio-greeting-review]', content).forEach(button => button.onclick = async () => {
    const id = button.dataset.greetingId;
    const status = button.dataset.radioGreetingReview;
    const actions = $$(`[data-greeting-id="${id}"]`, content);
    actions.forEach(a => { a.disabled = true; });
    try {
      const res = await api('POST', `/radio/greetings/${enc(id)}/review`, { status });
      if (status === 'approved' && res && res.greeting) showRadioGreetingToast(res.greeting);
      toast(status === 'approved' ? 'Привет опубликован в эфире' : 'Сообщение отклонено', 'ok');
      await viewRadio();
    } catch (err) {
      toast(err.message || 'Не удалось обработать сообщение', 'err');
      actions.forEach(a => { a.disabled = false; });
    }
  });
  $$('[data-radio-greeting-delete]', content).forEach(button => button.onclick = async () => {
    const id = button.dataset.radioGreetingDelete;
    button.disabled = true;
    try {
      await api('DELETE', `/radio/greetings/${enc(id)}`);
      toast('Привет убран из эфира', 'ok');
      await viewRadio();
    } catch (err) {
      toast(err.message || 'Не удалось удалить привет', 'err');
      button.disabled = false;
    }
  });
  $$('[data-radio-submission-review]', content).forEach(button => button.onclick = async () => {
    const submissionId = button.dataset.submissionId;
    const status = button.dataset.radioSubmissionReview;
    const reasonInput = $$('[data-radio-submission-reason]', content).find(input => input.dataset.radioSubmissionReason === submissionId);
    const actions = $$('[data-submission-id="' + submissionId + '"]', content);
    actions.forEach(action => { action.disabled = true; });
    try {
      await api('POST', `/radio/submissions/${enc(submissionId)}/review`, {
        status, reason: status === 'rejected' && reasonInput ? reasonInput.value.trim() : ''
      });
      toast(status === 'approved' ? 'Трек опубликован в каталоге' : 'Загрузка отклонена', 'ok');
      await viewRadio();
    } catch (error) {
      toast(error.message, 'err');
      actions.forEach(action => { action.disabled = false; });
    }
  });
  const volumeSlider = $('#radioGlobalVolume');
  if (volumeSlider) {
    volumeSlider.oninput = () => {
      radioPlayerUi.volumeEditing = true;
      radioPlayerUi.volumeEditRevision++;
      radioPlayerUi.volume = Number(volumeSlider.value) / 100;
      $('#radioVolumeValue').textContent = volumeSlider.value + '%';
      applyRadioMusicVolume();
    };
    volumeSlider.onchange = async () => {
      const revision = radioPlayerUi.volumeEditRevision;
      const volume = Number(volumeSlider.value) / 100;
      radioPlayerUi.volumeSaving++;
      const save = radioPlayerUi.volumeSave.catch(() => {}).then(() => api('POST', '/radio/player/volume', { volume }));
      radioPlayerUi.volumeSave = save;
      try {
        await save;
        if (revision === radioPlayerUi.volumeEditRevision) radioPlayerUi.volume = volume;
      } catch (error) {
        toast(error.message, 'err');
        if (revision === radioPlayerUi.volumeEditRevision) await refreshRadioPlayer();
      } finally {
        radioPlayerUi.volumeSaving--;
        if (revision === radioPlayerUi.volumeEditRevision) radioPlayerUi.volumeEditing = false;
      }
    };
    volumeSlider.onblur = () => {
      if (radioPlayerUi.volumeSaving) return;
      radioPlayerUi.volumeEditing = false;
      refreshRadioPlayer();
    };
  }
  const syncLocalVolumeUi = val => {
    const pct = Math.max(0, Math.min(100, Number(val) || 0));
    radioPlayerUi.localVolume = pct / 100;
    store.set(radioPreferenceKey('volume'), String(radioPlayerUi.localVolume));
    const s1 = $('#radioLocalVolume'), v1 = $('#radioLocalVolumeValue');
    const s2 = $('#radioHeroLocalVolume'), v2 = $('#radioHeroLocalVolumeValue');
    if (s1 && Number(s1.value) !== pct) s1.value = String(pct);
    if (v1) v1.textContent = pct + '%';
    if (s2 && Number(s2.value) !== pct) s2.value = String(pct);
    if (v2) v2.textContent = pct + '%';
    applyRadioMusicVolume();
  };
  for (const slider of [$('#radioLocalVolume'), $('#radioHeroLocalVolume')].filter(Boolean)) {
    slider.oninput = () => syncLocalVolumeUi(slider.value);
    slider.onchange = () => syncLocalVolumeUi(slider.value);
  }
  const playbackToggle = $('#radioLocalPlaybackToggle');
  if (playbackToggle) playbackToggle.onclick = toggleRadioLocalPlayback;
  const heroPlayBtn = $('#radioHeroPlayBtn');
  if (heroPlayBtn) heroPlayBtn.onclick = toggleRadioLocalPlayback;
  let lastNonZeroLocalVol = Math.round(radioPlayerUi.localVolume * 100) || 100;
  const heroMuteBtn = $('#radioHeroMuteBtn');
  if (heroMuteBtn) heroMuteBtn.onclick = e => {
    e.preventDefault();
    const curPct = Math.round(radioPlayerUi.localVolume * 100);
    if (curPct > 0) {
      lastNonZeroLocalVol = curPct;
      syncLocalVolumeUi(0);
    } else {
      syncLocalVolumeUi(lastNonZeroLocalVol || 100);
    }
  };
  const heroGreetBtn = $('#radioHeroGreetBtn');
  if (heroGreetBtn) heroGreetBtn.onclick = () => {
    const commTab = $('[data-radio-tab="community"]', content);
    if (commTab) commTab.click();
    const inp = $('#radioGreetingForm input[name="text"]');
    if (inp) {
      inp.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setTimeout(() => inp.focus(), 220);
    }
  };
  $$('[data-radio-tab]', content).forEach(tabBtn => {
    tabBtn.onclick = () => {
      const nextTab = tabBtn.dataset.radioTab;
      if (!nextTab) return;
      radioActiveTab = nextTab;
      $$('[data-radio-tab]', content).forEach(b => {
        const active = b.dataset.radioTab === nextTab;
        b.classList.toggle('active', active);
        b.setAttribute('aria-selected', String(active));
      });
      $$('[data-radio-panel]', content).forEach(panel => {
        panel.classList.toggle('hidden', panel.dataset.radioPanel !== nextTab);
      });
    };
  });
  $$('[data-radio-host-subtab]', content).forEach(subBtn => {
    subBtn.onclick = () => {
      const nextSub = subBtn.dataset.radioHostSubtab;
      if (!nextSub) return;
      radioHostSubTab = nextSub;
      $$('[data-radio-host-subtab]', content).forEach(b => b.classList.toggle('active', b.dataset.radioHostSubtab === nextSub));
      $$('[data-radio-host-panel]', content).forEach(p => p.classList.toggle('hidden', p.dataset.radioHostPanel !== nextSub));
    };
  });
  bindRadioLiveControls(live);
  $$('[data-radio-play]', content).forEach(button => button.onclick = () => {
    const track = items.find(item => item.id === button.dataset.radioPlay);
    if (track) playRadioTrackForAll(track, button);
  });
  const advertisementButton = $('[data-radio-ad-play]', content);
  if (advertisementButton) advertisementButton.onclick = () => playRadioAdvertisement(advertisementButton);
  const winterButton = $('[data-radio-winter-toggle]', content);
  if (winterButton) winterButton.onclick = async () => {
    if (DEMO || radioLiveUi.winterBusy) return;
    const nextActive = !(radioPlayerUi.state && radioPlayerUi.state.winterVibe);
    radioLiveUi.winterBusy = true;
    winterButton.disabled = true;
    try {
      const res = await api('POST', '/radio/player/winter-vibe', { active: nextActive });
      toast(res.winterVibe ? 'Режим «Зимний вайб» включён' : 'Режим «Зимний вайб» завершён', 'ok');
      await refreshRadioPlayer();
    } catch (err) {
      toast(err.message || 'Не удалось переключить режим', 'err');
    } finally {
      radioLiveUi.winterBusy = false;
      if (winterButton.isConnected) winterButton.disabled = DEMO;
    }
  };
  initRadioVisualizer();
  initRadioAtmosphereFx(activeMood);
  for (const skipBtn of [$('#radioSkipNextBtn'), ...$$('[data-radio-skip-next]', content)].filter(Boolean)) {
    skipBtn.onclick = async () => {
      if (DEMO) return;
      skipBtn.disabled = true;
      try {
        const res = await api('POST', '/radio/player/next', {});
        toast(`Переключено на: ${res.track || 'следующий трек'}`, 'ok');
        await viewRadio();
      } catch (err) {
        toast(err.message || 'Не удалось переключить трек', 'err');
        skipBtn.disabled = false;
      }
    };
  }
  for (const randBtn of [$('#radioQueueRandomBtn'), ...$$('[data-radio-queue-random]', content)].filter(Boolean)) {
    randBtn.onclick = async () => {
      if (DEMO) return;
      randBtn.disabled = true;
      try {
        const res = await api('POST', '/radio/player/queue/random', {});
        toast(`В очередь добавлен трек «${res.title || 'Случайный'}»`, 'ok');
        await viewRadio();
      } catch (err) {
        toast(err.message || 'Не удалось добавить трек', 'err');
        randBtn.disabled = false;
      }
    };
  }
  $$('[data-radio-queue-move]', content).forEach(btn => btn.onclick = async () => {
    if (DEMO) return;
    btn.disabled = true;
    try {
      await api('POST', '/radio/player/queue/move', { requestId: btn.dataset.radioQueueMove, dir: Number(btn.dataset.dir) || 1 });
      await viewRadio();
    } catch (err) {
      toast(err.message || 'Не удалось изменить порядок', 'err');
      btn.disabled = false;
    }
  });
  $$('[data-radio-sb]', content).forEach(btn => btn.onclick = async () => {
    const effect = btn.dataset.radioSb;
    playRadioSoundboardEffect(effect);
    if (DEMO) return;
    btn.disabled = true;
    try {
      await api('POST', '/radio/player/soundboard', { effect });
    } catch (err) {
      toast(err.message || 'Ошибка саундборда', 'err');
    } finally {
      setTimeout(() => { if (btn.isConnected) btn.disabled = false; }, 500);
    }
  });
  $$('.radio-mood-btn[data-radio-mood]', content).forEach(btn => btn.onclick = async () => {
    if (DEMO) return;
    const mood = btn.dataset.radioMood || 'auto';
    btn.disabled = true;
    try {
      await api('POST', '/radio/player/mood', { mood });
      const page = $('.radio-page');
      if (page) page.dataset.radioMood = mood;
      initRadioAtmosphereFx(mood);
      $$('.radio-mood-btn[data-radio-mood]', content).forEach(b => b.classList.toggle('active', b === btn));
      $$('.radio-hero-mood-pill[data-hero-mood]', content).forEach(b => b.classList.toggle('is-active', b.dataset.heroMood === mood));
      toast('Атмосфера плеера обновлена', 'ok');
    } catch (err) {
      toast(err.message || 'Не удалось сменить атмосферу', 'err');
    } finally {
      if (btn.isConnected) btn.disabled = false;
    }
  });
  $$('.radio-vibe-btn[data-radio-vibe]', content).forEach(btn => btn.onclick = () => {
    const emoji = btn.dataset.radioVibe || '🔥';
    const cntEl = btn.querySelector('[data-vibe-cnt]');
    if (cntEl) cntEl.textContent = String((Number(cntEl.textContent) || 0) + 1);
    const layer = $('#radioVibeFloatLayer');
    if (layer) {
      for (let i = 0; i < 3; i++) {
        const p = document.createElement('span');
        p.className = 'radio-vibe-float';
        p.textContent = emoji;
        p.style.left = (16 + Math.random() * 68).toFixed(1) + '%';
        p.style.setProperty('--dx', ((Math.random() - 0.5) * 60).toFixed(0) + 'px');
        p.style.animationDelay = (i * 75) + 'ms';
        layer.appendChild(p);
        setTimeout(() => { if (p.parentNode) p.remove(); }, 1800);
      }
    }
  });
  $$('.radio-hero-mood-pill[data-hero-mood]', content).forEach(btn => btn.onclick = async () => {
    if (!canHostRadio) return;
    const mood = btn.dataset.heroMood || 'auto';
    const page = $('.radio-page');
    if (page) page.dataset.radioMood = mood;
    initRadioAtmosphereFx(mood);
    $$('.radio-hero-mood-pill[data-hero-mood]', content).forEach(b => b.classList.toggle('is-active', b === btn));
    $$('.radio-mood-btn[data-radio-mood]', content).forEach(b => b.classList.toggle('active', b.dataset.radioMood === mood));
    if (!DEMO) {
      try { await api('POST', '/radio/player/mood', { mood }); toast('Атмосфера эфира обновлена', 'ok'); }
      catch (err) { toast(err.message || 'Не удалось сменить атмосферу', 'err'); }
    }
  });
  const announceForm = $('#radioAnnounceForm');
  if (announceForm) announceForm.onsubmit = async e => {
    e.preventDefault();
    if (DEMO) return;
    const inp = $('#radioAnnounceInput');
    const btn = $('#radioAnnounceBtn');
    const text = (inp && inp.value || '').trim();
    if (!text) return;
    if (btn) btn.disabled = true;
    try {
      const res = await api('POST', '/radio/player/announcement', { text });
      if (res && res.announcement) showRadioAnnouncementToast(res.announcement);
      if (inp) inp.value = '';
      toast('Важное объявление отправлено в эфир', 'ok');
    } catch (err) {
      toast(err.message || 'Не удалось выпустить объявление', 'err');
    } finally {
      if (btn && btn.isConnected) btn.disabled = false;
    }
  };
  const schedForm = $('#radioScheduleForm');
  if (schedForm) schedForm.onsubmit = async e => {
    e.preventDefault();
    if (DEMO) return;
    const btn = $('#radioSchedBtn');
    const title = ($('#radioSchedTitle')?.value || '').trim();
    const startVal = $('#radioSchedStart')?.value || '';
    const startAt = startVal ? new Date(startVal).getTime() : 0;
    const durationMin = Number($('#radioSchedDur')?.value) || 60;
    const mood = $('#radioSchedMood')?.value || 'auto';
    if (!title || !startAt) return toast('Заполните название и время эфира', 'err');
    if (btn) btn.disabled = true;
    try {
      await api('POST', '/radio/schedule', { title, startAt, durationMin, mood });
      toast('Слот в расписании забронирован', 'ok');
      await viewRadio();
    } catch (err) {
      toast(err.message || 'Не удалось забронировать время', 'err');
      if (btn && btn.isConnected) btn.disabled = false;
    }
  };
  $$('[data-radio-schedule-del]', content).forEach(btn => btn.onclick = async () => {
    if (DEMO) return;
    btn.disabled = true;
    try {
      await api('DELETE', '/radio/schedule/' + enc(btn.dataset.radioScheduleDel));
      toast('Бронь отменена', 'ok');
      await viewRadio();
    } catch (err) {
      toast(err.message || 'Не удалось отменить бронь', 'err');
      btn.disabled = false;
    }
  });
  let uploadTargetMode = 'regular';
  $$('[data-radio-upload-tab]', content).forEach(tab => tab.onclick = () => {
    uploadTargetMode = tab.dataset.radioUploadTab === 'winter' ? 'winter' : 'regular';
    $$('[data-radio-upload-tab]', content).forEach(btn => {
      const active = btn === tab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    const submitBtn = $('#radioUploadSubmitBtn');
    const sub = $('#radioUploadSubtitle');
    const note = $('#radioUploadNote');
    if (submitBtn && !submitBtn.disabled) {
      submitBtn.textContent = uploadTargetMode === 'winter' ? 'Добавить в «Зимний вайб»' : 'Добавить в библиотеку';
    }
    if (sub && canManageRadio) {
      sub.textContent = uploadTargetMode === 'winter' ? 'Трек попадёт в плейлист «Зимний вайб»' : 'Трек сразу появится в каталоге';
    }
    if (note && canManageRadio) {
      note.textContent = uploadTargetMode === 'winter'
        ? 'Трек будет звучать во время эфира «Зимний вайб».'
        : 'Название и исполнитель можно поправить до загрузки.';
    }
  });
  $$('[data-radio-winter-track]', content).forEach(checkbox => checkbox.onchange = async () => {
    const trackId = checkbox.dataset.radioWinterTrack;
    const nextWinter = checkbox.checked;
    const label = checkbox.closest('.radio-winter-check');
    const card = checkbox.closest('[data-radio-track]');
    checkbox.disabled = true;
    try {
      const res = await api('POST', `/radio/tracks/${enc(trackId)}/winter`, { winterVibe: nextWinter });
      const actual = !!(res && res.track ? res.track.winterVibe : nextWinter);
      checkbox.checked = actual;
      if (label) label.classList.toggle('is-checked', actual);
      if (card) {
        card.classList.toggle('is-winter-track', actual);
        const h3 = $('h3', card);
        if (h3) {
          const existingTag = h3.querySelector('.radio-winter-tag');
          if (actual && !existingTag) {
            const tag = document.createElement('span');
            tag.className = 'radio-winter-tag';
            tag.textContent = '❄ Зимний вайб';
            h3.appendChild(document.createTextNode(' '));
            h3.appendChild(tag);
          } else if (!actual && existingTag) {
            existingTag.remove();
          }
        }
      }
      const track = items.find(item => item.id === trackId);
      if (track) track.winterVibe = actual;
      toast(actual ? 'Трек отмечен как новогодний' : 'Снята отметка «Новогодний»', 'ok');
    } catch (err) {
      checkbox.checked = !nextWinter;
      toast(err.message || 'Не удалось обновить статус трека', 'err');
    } finally {
      if (checkbox.isConnected) checkbox.disabled = false;
    }
  });
  $$('[data-radio-delete]', content).forEach(button => button.onclick = async () => {
    const card = button.closest('[data-radio-track]'), id = card.dataset.radioTrack;
    if (!confirm(`Удалить трек «${$('h3', card).textContent}»?`)) return;
    button.disabled = true;
    try { await api('DELETE', `/radio/tracks/${enc(id)}`); toast('Трек удалён', 'ok'); await viewRadio(); }
    catch (err) { toast(err.message, 'err'); button.disabled = false; }
  });
  $$('[data-radio-cover-select]', content).forEach(button => button.onclick = () => {
    const input = $(`[data-radio-cover-input="${button.dataset.radioCoverSelect}"]`, content);
    if (input) input.click();
  });
  $$('[data-radio-cover-input]', content).forEach(input => input.onchange = async () => {
    const file = input.files[0];
    if (!file) return;
    try {
      await uploadRadioCover(input.dataset.radioCoverInput, file);
      toast('Обложка трека обновлена', 'ok');
      await viewRadio();
    } catch (error) { toast(error.message, 'err'); input.value = ''; }
  });
  const form = $('#radioUploadForm');
  let coverPreviewUrl = '', embeddedCoverFile = null, inspectedFile = null, inspectedDuration = 0;
  let setUploadProgress = () => {};
  if (form) {
    const title = $('input[name="title"]', form), artist = $('input[name="artist"]', form);
    const fileInput = $('input[name="file"]', form), coverInput = $('input[name="cover"]', form);
    const coverPreview = $('#radioCoverPreview'), audioDrop = $('[data-radio-audio-drop]', form);
    const audioFileName = $('#radioAudioFileName'), progressPanel = $('#radioUploadProgress');
    setUploadProgress = (message, percent = null) => {
      progressPanel.classList.remove('hidden');
      progressPanel.classList.toggle('is-indeterminate', percent === null);
      $('#radioUploadStatus').textContent = message;
      $('#radioUploadPercent').textContent = percent === null ? '' : `${percent}%`;
      $('.radio-upload-progress-track i', progressPanel).style.setProperty('--progress', `${percent || 0}%`);
    };
    const fillAutoValue = (input, value) => {
      if (!value) return;
      if (!input.value.trim() || input.value === input.dataset.radioAutoValue) input.value = value;
      input.dataset.radioAutoValue = value;
    };
    const clearCoverPreview = () => {
      if (coverPreviewUrl) URL.revokeObjectURL(coverPreviewUrl);
      coverPreviewUrl = '';
      coverPreview.classList.add('hidden');
      coverPreview.replaceChildren();
    };
    const showCoverPreview = (file, label) => {
      clearCoverPreview();
      if (!file) return;
      coverPreviewUrl = URL.createObjectURL(file);
      coverPreview.innerHTML = `<img src="${coverPreviewUrl}" alt="Предпросмотр обложки"><span><b>${esc(label)}</b><small>Обложка будет добавлена вместе с треком</small></span>`;
      coverPreview.classList.remove('hidden');
    };
    const inspectAudioFile = async () => {
      const file = fileInput.files[0];
      if (!file) {
        audioFileName.textContent = 'Аудиофайл не выбран';
        inspectedFile = null;
        inspectedDuration = 0;
        return;
      }
      if (file.size > 25 * 1048576) {
        fileInput.value = '';
        audioFileName.textContent = 'Аудиофайл не выбран';
        toast('Аудиофайл больше 25 МБ', 'err');
        return;
      }
      const suggestions = radioFilenameMetadata(file);
      fillAutoValue(title, suggestions.title);
      fillAutoValue(artist, suggestions.artist);
      audioFileName.textContent = file.name;
      coverInput.value = '';
      embeddedCoverFile = null;
      clearCoverPreview();
      inspectedFile = null;
      inspectedDuration = 0;
      setUploadProgress('Читаем теги и ищем обложку…');
      try {
        const [metadata, durationMs] = await Promise.all([readRadioMetadata(file), readRadioDuration(file)]);
        if (fileInput.files[0] !== file) return;
        fillAutoValue(title, metadata.title);
        fillAutoValue(artist, metadata.artist);
        inspectedFile = file;
        inspectedDuration = durationMs;
        if (metadata.cover) {
          embeddedCoverFile = metadata.cover;
          showCoverPreview(metadata.cover, metadata.coverName || 'Обложка из аудиофайла');
        }
        progressPanel.classList.add('hidden');
      } catch (error) {
        if (fileInput.files[0] !== file) return;
        setUploadProgress('Не удалось прочитать аудиофайл', null);
        toast(error.message, 'err');
      }
    };
    $('[data-radio-audio-select]', form).onclick = () => fileInput.click();
    audioDrop.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); fileInput.click(); }
    });
    audioDrop.addEventListener('dragover', event => { event.preventDefault(); audioDrop.classList.add('is-dragging'); });
    audioDrop.addEventListener('dragleave', () => audioDrop.classList.remove('is-dragging'));
    audioDrop.addEventListener('drop', event => {
      event.preventDefault();
      audioDrop.classList.remove('is-dragging');
      const file = event.dataTransfer && event.dataTransfer.files[0];
      if (!file) return;
      try {
        const transfer = new DataTransfer();
        transfer.items.add(file);
        fileInput.files = transfer.files;
        inspectAudioFile();
      } catch { toast('Не удалось открыть перетащенный файл. Выберите его кнопкой.', 'err'); }
    });
    fileInput.onchange = inspectAudioFile;
    $('[data-radio-cover-select-button]', form).onclick = () => coverInput.click();
    coverInput.onchange = () => {
      const file = coverInput.files[0];
      if (file) {
        embeddedCoverFile = null;
        showCoverPreview(file, file.name);
      } else if (embeddedCoverFile) showCoverPreview(embeddedCoverFile, 'Обложка из аудиофайла');
      else clearCoverPreview();
    };
  }
  if (form) form.addEventListener('submit', async e => {
    e.preventDefault();
    const button = $('button[type="submit"]', form), file = $('input[name="file"]', form).files[0];
    const coverFile = $('input[name="cover"]', form).files[0] || embeddedCoverFile;
    if (!file) return toast('Выберите аудиофайл', 'err');
    if (file.size > 25 * 1048576) return toast('Аудиофайл больше 25 МБ', 'err');
    if (coverFile && coverFile.size > 5 * 1048576) return toast('Обложка больше 5 МБ', 'err');
    if (coverFile && coverFile.type && !['image/jpeg', 'image/png', 'image/gif', 'image/webp'].includes(coverFile.type)) return toast('Поддерживаются JPG, PNG, GIF и WebP', 'err');
    button.disabled = true;
    try {
      const title = $('input[name="title"]', form).value.trim();
      const artist = $('input[name="artist"]', form).value.trim();
      if (!title) throw new Error('Укажите название трека');
      const durationMs = inspectedFile === file && inspectedDuration ? inspectedDuration : await readRadioDuration(file);
      setUploadProgress('Загружаем аудио на сервер…', 0);
      const uploadWinter = (canManageRadio && uploadTargetMode === 'winter') || !!(canHostRadio && $('#radioUploadWinterCheck')?.checked);
      const result = await uploadRadioAudio(file, title, artist, durationMs, percent => {
        setUploadProgress('Загружаем аудио на сервер…', percent);
      }, uploadWinter);
      if (coverFile && result.track) {
        try {
          setUploadProgress('Добавляем обложку…');
          await uploadRadioCover(result.track.id, coverFile);
        }
        catch (error) {
          if (coverPreviewUrl) URL.revokeObjectURL(coverPreviewUrl);
          coverPreviewUrl = '';
          toast(`Трек ${result.track.status === 'pending' ? 'отправлен на проверку' : 'добавлен'}, но обложка не загрузилась: ${error.message}`, 'err');
          await viewRadio();
          return;
        }
      }
      const submittedForReview = result.track && result.track.status === 'pending';
      setUploadProgress(submittedForReview ? 'Готово — трек отправлен на проверку' : 'Готово — трек добавлен в библиотеку', 100);
      if (coverPreviewUrl) URL.revokeObjectURL(coverPreviewUrl);
      coverPreviewUrl = '';
      toast(submittedForReview ? 'Трек отправлен Web Developer на проверку' : (canManageRadio && uploadTargetMode === 'winter' ? 'Трек добавлен в «Зимний вайб»' : 'Трек добавлен в радио'), 'ok'); await viewRadio();
    } catch (err) {
      setUploadProgress(err.message, null);
      toast(err.message, 'err');
    }
    finally { button.disabled = false; button.textContent = canManageRadio ? (uploadTargetMode === 'winter' ? 'Добавить в «Зимний вайб»' : 'Добавить в библиотеку') : 'Отправить на проверку'; }
  });
  if (live.active && !live.isBroadcaster && radioVoice.mode === 'idle' && !radioVoice.joining && Date.now() >= radioVoice.joinRetryAt && !DEMO) joinRadioVoice(live.sessionId);
}

/* ---------- правила сервера ---------- */
function punClass(p) {
  if (/PermBan|\bBan\b|\bKick\b|Бан|Кик/i.test(p)) return 'p-ban';
  if (/Увал|Снятие/i.test(p)) return 'p-fire';
  if (/Demorgan|Деморган|КПЗ/i.test(p)) return 'p-kpz';
  if (/\bMute\b|Мут/i.test(p)) return 'p-mute';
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
      (terms.length ? `<div class="panel rsec" id="r-terms"><h2>Термины</h2><div class="terms">${terms.map(t => `<details class="term term-detail"><summary><b>${hl(t.t, q)} <i>＋</i></b><span>Нажмите, чтобы раскрыть определение</span></summary><div class="term-expanded">${hl(t.d, q)}</div></details>`).join('')}</div></div>` : '') +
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
let rbTimer = 0;
function hideRestartBanner() {
  const b = $('#restartBanner'); clearTimeout(rbTimer);
  b.classList.remove('show'); rbTimer = setTimeout(() => b.classList.add('hidden'), 450);
}
function showRestartBanner() {
  const b = $('#restartBanner'); clearTimeout(rbTimer);
  b.classList.remove('hidden', 'show'); void b.offsetWidth;   // перезапуск анимации галочки и полоски
  requestAnimationFrame(() => b.classList.add('show'));
  rbTimer = setTimeout(hideRestartBanner, 7400);
}
let technicalRestartBannerTimer = 0, technicalRestartBannerCountdown = 0, technicalRestartBannerId = '';
function hideTechnicalRestartBanner() {
  const banner = $('#technicalRestartBanner');
  if (!banner) return;
  clearTimeout(technicalRestartBannerTimer);
  clearInterval(technicalRestartBannerCountdown);
  banner.classList.remove('has-countdown');
  banner.classList.remove('show');
  technicalRestartBannerTimer = setTimeout(() => banner.classList.add('hidden'), 450);
}
function showTechnicalRestartBanner(notice) {
  const banner = $('#technicalRestartBanner');
  if (!banner || notice.id === technicalRestartBannerId) return;
  technicalRestartBannerId = notice.id;
  clearTimeout(technicalRestartBannerTimer);
  clearInterval(technicalRestartBannerCountdown);
  $('#technicalRestartTitle').textContent = notice.title;
  $('#technicalRestartText').textContent = notice.text || 'Скоро будет технический рестарт. Сохраните важные данные.';
  const countdown = $('#technicalRestartCountdown');
  const restartAt = Number(notice.restartAt);
  if (Number.isSafeInteger(restartAt) && restartAt > 0) {
    banner.classList.add('has-countdown');
    const updateCountdown = () => {
      const secondsLeft = Math.max(0, Math.ceil((restartAt - Date.now()) / 1000));
      const days = Math.floor(secondsLeft / 86400);
      const hours = Math.floor((secondsLeft % 86400) / 3600);
      const minutes = Math.floor((secondsLeft % 3600) / 60);
      const seconds = secondsLeft % 60;
      const parts = [];
      if (days) parts.push(days + ' д');
      if (hours || days) parts.push(hours + ' ч');
      if (minutes || hours || days) parts.push(minutes + ' мин');
      parts.push(seconds + ' сек');
      countdown.textContent = `${secondsLeft ? 'До рестарта' : 'Время рестарта наступило'} · ${fullDate(restartAt)}${secondsLeft ? ' · ' + parts.join(' ') : ''}`;
    };
    updateCountdown();
    technicalRestartBannerCountdown = setInterval(updateCountdown, 1000);
  } else {
    banner.classList.remove('has-countdown');
    countdown.textContent = '';
  }
  $('#technicalRestartClose').onclick = hideTechnicalRestartBanner;
  banner.classList.remove('hidden', 'show');
  void banner.offsetWidth;
  requestAnimationFrame(() => banner.classList.add('show'));
  if (!Number.isSafeInteger(restartAt) || restartAt <= 0) technicalRestartBannerTimer = setTimeout(hideTechnicalRestartBanner, 10000);
}
let radioSoundBannerTimer = 0;
function hideRadioSoundBanner() {
  const banner = $('#radioSoundBanner');
  if (!banner) return;
  clearTimeout(radioSoundBannerTimer);
  banner.classList.remove('show');
  radioSoundBannerTimer = setTimeout(() => banner.classList.add('hidden'), 450);
}
function showRadioSoundBanner() {
  const banner = $('#radioSoundBanner');
  if (!banner) return;
  if (radioPlaybackEnabled) { hideRadioSoundBanner(); return; }
  clearTimeout(radioSoundBannerTimer);
  const close = $('#radioSoundBannerClose');
  if (close) close.onclick = hideRadioSoundBanner;
  const enable = $('#radioSoundBannerEnable');
  if (enable) enable.onclick = () => { toggleRadioLocalPlayback(); hideRadioSoundBanner(); };
  banner.classList.remove('hidden', 'show');
  void banner.offsetWidth;
  requestAnimationFrame(() => banner.classList.add('show'));
  radioSoundBannerTimer = setTimeout(hideRadioSoundBanner, 3000);
}
async function watchServerBoot() {
  if (DEMO) return;
  const key = 'prpServerBootId';
  $('#rbClose').onclick = hideRestartBanner;
  const check = async () => {
    try {
      const r = await fetch('/api/health', { cache:'no-store', credentials:'same-origin' }); if (!r.ok) return;
      const data = await r.json(); if (!data.bootId) return;
      // Включили или выключили технические работы — перерисовываем страницу.
      if (typeof data.maintenance === 'boolean' && meta.site && data.maintenance !== !!meta.site.maintenance) route(true);
      const previous = store.get(key);
      if (previous && previous !== data.bootId) {
        showRestartBanner();
      }
      store.set(key, data.bootId);
    } catch { /* временная недоступность во время деплоя */ }
  };
  await check(); setInterval(check, 12000);
}

/* ---------- Обзвон (кандидат: динозаврик, проводящий: регламент и оценка) ---------- */
const OBZVON_DATA = {
  title: 'РЕГЛАМЕНТ ПРОВЕДЕНИЯ ОБЗВОНА Podolsk RP | Набор на должность хелпера',
  prepSteps: [
    'Проверить, что кандидат находится в голосовом канале.',
    'Убедиться, что у кандидата работает микрофон.',
    'Попросить кандидата включить демонстрацию всего экрана, а не отдельного окна.',
    'Попросить закрыть посторонние программы и вкладки, которые не относятся к обзвону.',
    'Попросить открыть браузер Google Chrome.',
    'Попросить кандидата открыть игру Google Dinosaur (динозаврик Chrome) и начать играть. Во время всего обзвона кандидат должен самостоятельно управлять динозавриком с помощью клавиатуры, одновременно отвечая на вопросы проводящего.',
    'Проверить, что демонстрация экрана видна и не зависает.',
    'После проверки перейти непосредственно к вопросам.'
  ],
  startNotice: [
    'обзвон состоит из теоретической и ситуационной частей;',
    'отвечать нужно самостоятельно, без помощи посторонних;',
    'во время всего обзвона необходимо продолжать играть в Google Dinosaur;',
    'демонстрация экрана должна оставаться включённой;',
    'при возникновении технических проблем нужно сразу сообщить проводящему.'
  ],
  hostDuties: [
    'Задавать вопросы по очереди.',
    'Давать кандидату достаточно времени для ответа.',
    'Не подсказывать правильные ответы.',
    'Не перебивать кандидата без необходимости.',
    'Следить за демонстрацией экрана и самостоятельной игрой кандидата.',
    'Фиксировать правильность и полноту ответов.',
    'При необходимости задавать дополнительные вопросы.'
  ],
  candidateBans: [
    'пользоваться подсказками и помощью других участников;',
    'передавать управление игрой другому человеку;',
    'отключать демонстрацию экрана без разрешения;',
    'намеренно скрывать происходящее на экране.'
  ],
  greeting: '«Здравствуйте! Вы находитесь на обзвоне на должность хелпера проекта Podolsk RP.\nДля начала расскажите немного о себе: как вас зовут, сколько вам лет и чем занимаетесь в свободное время?»\n\n«Хорошо, спасибо. Тогда перейдём к самому обзвону. Я буду задавать вам вопросы по правилам проекта и различные ситуации. Постарайтесь отвечать подробно. Если вопрос будет непонятен, можете попросить меня повторить его».',
  theoryBlocks: [
    {
      id: 'b1', title: 'Блок 1. Общие обязанности хелпера',
      questions: [
        [1, 'Кто такой хелпер и в чём заключается его основная задача?'],
        [2, 'Чем обязанности хелпера отличаются от обязанностей администратора?'],
        [3, 'Какие качества должны быть у хорошего хелпера?'],
        [4, 'Как хелпер должен общаться с игроками?'],
        [5, 'Может ли хелпер использовать свои полномочия в личных целях?'],
        [6, 'Должен ли хелпер помогать игроку, если тот обращается с простым вопросом?'],
        [7, 'Что должен сделать хелпер, если не знает ответа на вопрос игрока?'],
        [8, 'Может ли хелпер самостоятельно изменять правила сервера?'],
        [9, 'Почему важно сохранять нейтралитет при рассмотрении конфликтов?'],
        [10, 'Что должен делать хелпер, если заметил нарушение со стороны другого сотрудника?']
      ]
    },
    {
      id: 'b2', title: 'Блок 2. Правила сервера и нарушения',
      questions: [
        [11, 'Что такое NonRP?'],
        [12, 'Что такое PowerGaming (PG)?'],
        [13, 'Что такое MetaGaming (MG)?'],
        [14, 'Что такое DeathMatch (DM)?'],
        [15, 'Что такое DriveBy (DB)?'],
        [16, 'Что такое Revenge Kill (RK)?'],
        [17, 'Что такое Spawn Kill (SK)?'],
        [18, 'Что такое TeamKill (TK)?'],
        [19, 'Что такое уход от RP-ситуации?'],
        [20, 'Что такое OOC-общение и чем оно отличается от IC-общения?']
      ]
    },
    {
      id: 'b3', title: 'Блок 3. Наказания и разбор нарушений',
      questions: [
        [21, 'Какие виды наказаний существуют на сервере?'],
        [22, 'Чем мут отличается от бана?'],
        [23, 'Что такое Demorgan?'],
        [24, 'Что необходимо установить перед выдачей наказания?'],
        [25, 'Можно ли выдавать наказание без доказательств, если нарушение кажется очевидным?'],
        [26, 'Что делать, если нарушение невозможно однозначно определить?'],
        [27, 'Почему важно правильно выбирать пункт правил?'],
        [28, 'Можно ли выдавать наказание строже установленной нормы?'],
        [29, 'Что делать, если после выдачи наказания выяснилось, что оно было ошибочным?'],
        [30, 'Как следует объяснять игроку причину выданного наказания?']
      ]
    },
    {
      id: 'b4', title: 'Блок 4. Общение с игроками и работа с обращениями',
      questions: [
        [31, 'Как нужно реагировать на жалобу игрока?'],
        [32, 'Что делать, если игрок оскорбляет хелпера?'],
        [33, 'Как поступить, если игрок не согласен с решением хелпера?'],
        [34, 'Может ли хелпер вступать в конфликт с игроком?'],
        [35, 'Что делать, если игрок обращается за помощью во время активной RP-ситуации?'],
        [36, 'Как правильно отвечать на повторяющиеся вопросы игроков?'],
        [37, 'Что делать, если обращение игрока не относится к компетенции хелпера?'],
        [38, 'Как поступить, если игрок пытается спровоцировать сотрудника?'],
        [39, 'Почему нельзя игнорировать обращения игроков?'],
        [40, 'В каких случаях необходимо передать обращение старшей администрации?']
      ]
    },
    {
      id: 'b5', title: 'Блок 5. Ответственность и работа в команде',
      questions: [
        [41, 'Что делать, если хелпер случайно нарушил правило сервера?'],
        [42, 'Можно ли покрывать нарушения друзей или знакомых?'],
        [43, 'Как поступить, если друг просит не выдавать ему наказание?'],
        [44, 'Что делать, если два сотрудника по-разному трактуют одно и то же правило?'],
        [45, 'Можно ли разглашать внутреннюю информацию администрации?'],
        [46, 'Что делать, если сотрудник использует полномочия для личной выгоды?'],
        [47, 'Как следует реагировать на замечания от старшей администрации?'],
        [48, 'Почему важно соблюдать субординацию?'],
        [49, 'Что делать, если хелпер временно не может выполнять свои обязанности?'],
        [50, 'Почему хелпер должен знать правила сервера и регулярно следить за их обновлениями?']
      ]
    }
  ],
  situations: [
    [1, 'Игрок обращается к тебе с вопросом, ответ на который ты не знаешь. Как поступишь?'],
    [2, 'Два игрока начали оскорблять друг друга в общем чате. Как будешь действовать?'],
    [3, 'Твой друг нарушил правила сервера. Он просит тебя не выдавать ему наказание. Что сделаешь?'],
    [4, 'Игрок утверждает, что ты выдал ему наказание неправильно, и начинает спорить. Как поступишь?'],
    [5, 'Ты заметил, что другой сотрудник нарушает правила сервера. Как будешь действовать?'],
    [6, 'Игрок сообщает о нарушении, но у него нет доказательств. Как поступишь?'],
    [7, 'Игрок постоянно отправляет обращения с вопросами, на которые уже получал ответы. Как будешь действовать?'],
    [8, 'Во время помощи игроку ты замечаешь другое нарушение, которое не относится к твоим непосредственным обязанностям. Что сделаешь?'],
    [9, 'Игрок начинает провоцировать тебя, оскорблять и угрожать жалобой. Как поступишь?'],
    [10, 'Ты выдал игроку наказание, но позже понял, что неправильно определил пункт правил. Что будешь делать?']
  ],
  finishSteps: [
    'Поблагодарить кандидата за участие.',
    'Сообщить, что результаты будут рассмотрены администрацией.',
    'Не обещать принятие на должность до вынесения окончательного решения.',
    'Завершить обзвон и зафиксировать результаты.'
  ],
  criteria: [
    'правильность ответов;',
    'знание правил сервера;',
    'умение разбираться в ситуациях;',
    'грамотность и адекватность общения;',
    'самостоятельность;',
    'способность сохранять концентрацию во время игры и ответов на вопросы.'
  ]
};

const obzvonUi = {
  subTab: 'prep',
  draft: null,
  sessions: [],
  loaded: false,
  dinoCleanup: null
};

function obzvonBlankDraft() {
  return {
    id: '',
    discordNick: '',
    candidateName: '',
    prepChecks: {},
    theoryScores: {},
    theoryNotes: {},
    situationalScores: {},
    situationalNotes: {},
    generalNotes: '',
    status: 'in_progress'
  };
}

function obzvonLoadDraft() {
  if (obzvonUi.draft) return obzvonUi.draft;
  try {
    const raw = store.get('prp.obzvon.draft.' + (me ? me.id : 'host'));
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        obzvonUi.draft = Object.assign(obzvonBlankDraft(), parsed);
        return obzvonUi.draft;
      }
    }
  } catch {}
  obzvonUi.draft = obzvonBlankDraft();
  return obzvonUi.draft;
}

function obzvonSaveDraftLocal() {
  try {
    store.set('prp.obzvon.draft.' + (me ? me.id : 'host'), JSON.stringify(obzvonLoadDraft()));
  } catch {}
}

function obzvonCalcScores(d) {
  const theory = Object.values(d.theoryScores || {}).reduce((s, v) => s + (Number(v) || 0), 0);
  const sit = Object.values(d.situationalScores || {}).reduce((s, v) => s + (Number(v) || 0), 0);
  const total = theory + sit;
  const verdict = total >= 60
    ? { key: 'passed', label: 'Кандидат подходит (60–70)' }
    : total >= 50
      ? { key: 'review', label: 'Требуется доп. рассмотрение (50–59)' }
      : { key: 'failed', label: 'Не проходит обзвон (< 50)' };
  return { theory, sit, total, verdict };
}

function initObzvonDino(rootEl) {
  if (obzvonUi.dinoCleanup) { obzvonUi.dinoCleanup(); obzvonUi.dinoCleanup = null; }
  const canvas = $('#obzDinoCanvas', rootEl);
  const overlay = $('#obzDinoOverlay', rootEl);
  const ovTitle = $('#obzDinoOvTitle', rootEl);
  const ovSub = $('#obzDinoOvSub', rootEl);
  const scoreEl = $('#obzDinoScore', rootEl);
  const hiEl = $('#obzDinoHi', rootEl);
  const jumpBtn = $('#obzDinoJumpBtn', rootEl);
  const duckBtn = $('#obzDinoDuckBtn', rootEl);
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const W = 720, H = 260, GROUND_Y = 216;
  canvas.width = W; canvas.height = H;

  const hiKey = 'prp.obzvon.dinoHi.' + (me ? me.id : 'guest');
  let hiScore = Number(store.get(hiKey) || 0) || 0;
  if (hiEl) hiEl.textContent = String(hiScore).padStart(5, '0');

  let state = 'idle'; // idle | running | over
  let score = 0, speed = 6.2, frame = 0, raf = 0, lastTs = 0;
  let obstacles = [], clouds = [{ x: 140, y: 52, w: 46 }, { x: 420, y: 38, w: 58 }, { x: 630, y: 68, w: 40 }];
  let groundOffset = 0, spawnTimer = 55;
  const dino = { x: 64, y: GROUND_Y - 44, vy: 0, w: 40, h: 44, duck: false, onGround: true };

  const setOverlay = (show, title, sub) => {
    if (!overlay) return;
    overlay.classList.toggle('hidden', !show);
    if (ovTitle && title) ovTitle.textContent = title;
    if (ovSub && sub) ovSub.textContent = sub;
  };

  const resetGame = () => {
    score = 0; speed = 6.2; frame = 0; obstacles = []; spawnTimer = 48;
    dino.y = GROUND_Y - 44; dino.vy = 0; dino.h = 44; dino.duck = false; dino.onGround = true;
    if (scoreEl) scoreEl.textContent = '00000';
  };

  const jump = () => {
    if (state === 'idle' || state === 'over') {
      resetGame();
      state = 'running';
      setOverlay(false);
    }
    if (dino.onGround) {
      dino.vy = -12.6;
      dino.onGround = false;
      dino.duck = false;
    }
  };

  const setDuck = on => {
    if (state !== 'running') return;
    dino.duck = !!on;
    if (on && !dino.onGround && dino.vy < 6) dino.vy = 6;
  };

  const spawnObstacle = () => {
    const canFly = score > 220 && Math.random() < 0.28;
    if (canFly) {
      const high = Math.random() < 0.5;
      obstacles.push({ type: 'bird', x: W + 20, y: high ? GROUND_Y - 68 : GROUND_Y - 42, w: 42, h: 26 });
    } else {
      const tall = Math.random() < 0.45;
      const group = Math.random() < 0.35 ? 2 : 1;
      const w = (tall ? 24 : 20) * group + (group > 1 ? 4 : 0);
      const h = tall ? 48 : 34;
      obstacles.push({ type: 'cactus', x: W + 20, y: GROUND_Y - h, w, h, group });
    }
  };

  const drawDino = (fg, accent) => {
    const dh = dino.duck && dino.onGround ? 26 : 44;
    const dw = dino.duck && dino.onGround ? 52 : 38;
    const dy = dino.onGround ? GROUND_Y - dh : dino.y;
    ctx.fillStyle = accent;
    if (dino.duck && dino.onGround) {
      ctx.fillRect(dino.x, dy + 4, dw - 8, dh - 8);
      ctx.fillRect(dino.x + dw - 18, dy, 18, 16);
      ctx.fillStyle = '#0b1020';
      ctx.fillRect(dino.x + dw - 8, dy + 4, 4, 4);
    } else {
      // Body & head
      ctx.fillRect(dino.x + 8, dy + 14, 22, 20);
      ctx.fillRect(dino.x + 16, dy, 22, 18);
      // Tail
      ctx.fillRect(dino.x, dy + 18, 10, 10);
      // Eye
      ctx.fillStyle = '#0b1020';
      ctx.fillRect(dino.x + 28, dy + 4, 4, 4);
      // Legs
      ctx.fillStyle = accent;
      const legSwap = state === 'running' && dino.onGround && Math.floor(frame / 6) % 2 === 0;
      ctx.fillRect(dino.x + 11, dy + 34, 6, legSwap ? 10 : 6);
      ctx.fillRect(dino.x + 21, dy + 34, 6, legSwap ? 6 : 10);
    }
    return { x: dino.x + 4, y: dy + 3, w: dw - 10, h: dh - 6 };
  };

  const step = ts => {
    if (!document.body.contains(canvas)) return;
    const dt = lastTs ? Math.min(2.2, (ts - lastTs) / 16.667) : 1;
    lastTs = ts;

    const cs = getComputedStyle(document.documentElement);
    const fg = cs.getPropertyValue('--text').trim() || '#e6edf3';
    const muted = cs.getPropertyValue('--text-muted').trim() || '#8b949e';
    const accent = cs.getPropertyValue('--accent').trim() || '#38bdf8';

    ctx.clearRect(0, 0, W, H);

    // Clouds
    ctx.fillStyle = muted;
    ctx.globalAlpha = 0.25;
    clouds.forEach(c => {
      if (state === 'running') c.x -= speed * 0.22 * dt;
      if (c.x + c.w < 0) { c.x = W + 30; c.y = 28 + Math.random() * 55; }
      ctx.fillRect(c.x, c.y, c.w, 12);
      ctx.fillRect(c.x + 10, c.y - 7, c.w * 0.55, 9);
    });
    ctx.globalAlpha = 1;

    // Ground
    if (state === 'running') groundOffset = (groundOffset + speed * dt) % 36;
    ctx.strokeStyle = muted;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, GROUND_Y);
    ctx.lineTo(W, GROUND_Y);
    ctx.stroke();
    ctx.fillStyle = muted;
    for (let gx = -groundOffset; gx < W; gx += 36) {
      ctx.fillRect(gx, GROUND_Y + 6, 14, 2);
      ctx.fillRect(gx + 20, GROUND_Y + 11, 6, 2);
    }

    if (state === 'running') {
      frame += dt;
      speed = Math.min(13.5, 6.2 + score / 280);
      score += 0.22 * dt * (speed / 6.2);
      const disp = Math.floor(score);
      if (scoreEl) scoreEl.textContent = String(disp).padStart(5, '0');
      if (disp > hiScore) {
        hiScore = disp;
        if (hiEl) hiEl.textContent = String(hiScore).padStart(5, '0');
      }

      // Physics
      const targetH = dino.duck && dino.onGround ? 26 : 44;
      dino.h = targetH;
      dino.vy += 0.68 * dt;
      dino.y += dino.vy * dt;
      if (dino.y >= GROUND_Y - dino.h) {
        dino.y = GROUND_Y - dino.h;
        dino.vy = 0;
        dino.onGround = true;
      }

      spawnTimer -= dt;
      if (spawnTimer <= 0) {
        spawnObstacle();
        spawnTimer = Math.max(36, 78 - speed * 2.5) + Math.random() * 42;
      }
    }

    const hitbox = drawDino(fg, accent);

    // Obstacles
    for (let i = obstacles.length - 1; i >= 0; i--) {
      const o = obstacles[i];
      if (state === 'running') o.x -= speed * dt;
      if (o.type === 'bird') {
        ctx.fillStyle = '#f59e0b';
        const wingUp = Math.floor(frame / 8) % 2 === 0;
        ctx.fillRect(o.x + 8, o.y + 8, 26, 10);
        ctx.fillRect(o.x, o.y + 10, 10, 6);
        ctx.fillRect(o.x + 14, wingUp ? o.y : o.y + 16, 12, 10);
      } else {
        ctx.fillStyle = '#3fb950';
        ctx.fillRect(o.x + 4, o.y, o.w - 8, o.h);
        ctx.fillRect(o.x, o.y + 10, 5, 14);
        ctx.fillRect(o.x + o.w - 5, o.y + 6, 5, 14);
      }
      if (
        state === 'running' &&
        hitbox.x < o.x + o.w - 5 &&
        hitbox.x + hitbox.w > o.x + 5 &&
        hitbox.y < o.y + o.h - 4 &&
        hitbox.y + hitbox.h > o.y + 4
      ) {
        state = 'over';
        try { store.set(hiKey, String(hiScore)); } catch {}
        setOverlay(true, 'Игра окончена · ' + Math.floor(score), 'Нажмите Пробел или коснитесь экрана, чтобы начать заново');
      }
      if (o.x + o.w < -30) obstacles.splice(i, 1);
    }

    raf = requestAnimationFrame(step);
  };

  const onKeyDown = e => {
    if (['Space', 'ArrowUp', 'KeyW'].includes(e.code)) {
      if (document.activeElement && ['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)) return;
      e.preventDefault();
      jump();
    } else if (['ArrowDown', 'KeyS'].includes(e.code)) {
      if (document.activeElement && ['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)) return;
      e.preventDefault();
      setDuck(true);
    }
  };
  const onKeyUp = e => {
    if (['ArrowDown', 'KeyS'].includes(e.code)) setDuck(false);
  };

  const onPointerDown = e => { e.preventDefault(); jump(); };
  canvas.addEventListener('pointerdown', onPointerDown);
  if (jumpBtn) jumpBtn.addEventListener('pointerdown', onPointerDown);
  if (duckBtn) {
    duckBtn.addEventListener('pointerdown', e => { e.preventDefault(); setDuck(true); });
    duckBtn.addEventListener('pointerup', () => setDuck(false));
    duckBtn.addEventListener('pointercancel', () => setDuck(false));
    duckBtn.addEventListener('pointerleave', () => setDuck(false));
  }
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);

  setOverlay(true, 'Google Dinosaur · Podolsk RP', 'Нажмите Пробел, ↑ или коснитесь экрана для старта');
  raf = requestAnimationFrame(step);

  obzvonUi.dinoCleanup = () => {
    cancelAnimationFrame(raf);
    canvas.removeEventListener('pointerdown', onPointerDown);
    if (jumpBtn) jumpBtn.removeEventListener('pointerdown', onPointerDown);
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
  };
}

function obzvonRenderDinoCard(isPreview = false) {
  return `
    <div class="panel obz-dino-card">
      <div class="obz-dino-top">
        <div>
          <h3 style="margin:0;">🦕 Google Dinosaur${isPreview ? ' (предпросмотр для ведущего)' : ''}</h3>
          <p class="muted" style="margin:3px 0 0;font-size:12.5px;">Управление: <b>Пробел / ↑</b> — прыжок, <b>↓</b> — пригнуться, на телефоне — касание экрана или кнопки ниже.</p>
        </div>
        <div class="obz-dino-scores">
          <span>HI <b id="obzDinoHi">00000</b></span>
          <span>СЧЁТ <b id="obzDinoScore">00000</b></span>
        </div>
      </div>
      <div class="obz-dino-stage">
        <canvas id="obzDinoCanvas" class="obz-dino-canvas"></canvas>
        <div id="obzDinoOverlay" class="obz-dino-overlay">
          <div class="obz-dino-overlay-box">
            <strong id="obzDinoOvTitle">Google Dinosaur</strong>
            <span id="obzDinoOvSub">Нажмите Пробел или коснитесь экрана</span>
          </div>
        </div>
      </div>
      <div class="obz-dino-controls">
        <button type="button" class="obz-dino-btn jump" id="obzDinoJumpBtn">⬆ Прыжок</button>
        <button type="button" class="obz-dino-btn" id="obzDinoDuckBtn">⬇ Пригнуться</button>
      </div>
    </div>
  `;
}

async function obzvonLoadSessions() {
  if (!canHostObzvon()) return [];
  if (DEMO) {
    try { obzvonUi.sessions = JSON.parse(store.get('prp.obzvon.sessions') || '[]') || []; } catch { obzvonUi.sessions = []; }
    obzvonUi.loaded = true;
    return obzvonUi.sessions;
  }
  try {
    const res = await api('GET', '/obzvon/sessions');
    obzvonUi.sessions = Array.isArray(res.sessions) ? res.sessions : [];
    obzvonUi.loaded = true;
  } catch (e) {
    obzvonUi.sessions = [];
  }
  return obzvonUi.sessions;
}

function obzvonFormatReport(d) {
  const sc = obzvonCalcScores(d);
  const lines = [
    '📋 ОТЧЁТ ПО ОБЗВОНУ | Podolsk RP (Хелпер)',
    `Кандидат (Discord): ${d.discordNick || '—'}`,
    d.candidateName ? `Имя / ник на форуме: ${d.candidateName}` : '',
    `Теория: ${sc.theory} / 50`,
    `Ситуации: ${sc.sit} / 20`,
    `Итого: ${sc.total} / 70 — ${sc.verdict.label}`,
    d.generalNotes ? `\nКомментарий проводящего:\n${d.generalNotes}` : ''
  ].filter(Boolean);
  return lines.join('\n');
}

async function viewObzvon() {
  setTitle('Обзвон'); setActive('obzvon');
  if (obzvonUi.dinoCleanup) { obzvonUi.dinoCleanup(); obzvonUi.dinoCleanup = null; }

  if (!canAccessObzvon()) {
    render(`
      <div class="panel obz-page">
        ${crumbs([{ href: '#/', t: 'Форум' }, { t: 'Обзвон' }])}
        ${emptyBox('Доступ ограничен', 'Вкладка «Обзвон» доступна только участникам с ролью <b>Обзваниваемый</b> или <b>Проводящий обзвон</b>. <a href="#/">Вернуться на форум</a>.')}
      </div>
    `);
    return;
  }

  // Кандидат (Обзваниваемый): только динозаврик и памятка, никаких вопросов и ответов!
  if (isObzvonCandidate()) {
    render(`
      <div class="obz-page" id="obzvonPage">
        <div class="panel obz-head">
          <div>
            ${crumbs([{ href: '#/', t: 'Форум' }, { t: 'Обзвон' }])}
            <h2 style="margin:6px 0 2px;">Обзвон на должность хелпера</h2>
            <p class="muted" style="margin:0;font-size:13px;">Во время обзвона играйте в динозаврика и отвечайте на вопросы проводящего.</p>
          </div>
          <span class="obz-role-badge cand">🦕 Обзваниваемый</span>
        </div>
        ${obzvonRenderDinoCard(false)}
        <div class="panel">
          <h3 style="margin:0 0 8px;">Памятка участнику обзвона</h3>
          <ul class="obz-cand-rules">
            <li>Включите демонстрацию <b>всего экрана</b> в Discord (не отдельного окна) и закройте лишние вкладки.</li>
            <li>Отвечайте <b>самостоятельно</b>, без подсказок и помощи других участников.</li>
            <li>Во время всего обзвона продолжайте управлять динозавриком и не отключайте демонстрацию экрана.</li>
            <li>При любых технических проблемах сразу сообщите проводящему.</li>
          </ul>
        </div>
      </div>
    `);
    initObzvonDino(content);
    return;
  }

  // Проводящий обзвон
  if (!obzvonUi.loaded) await obzvonLoadSessions();
  const d = obzvonLoadDraft();
  const sc = obzvonCalcScores(d);
  const tab = obzvonUi.subTab || 'prep';

  const blockHtml = b => {
    const bScore = b.questions.reduce((s, [num]) => s + (Number(d.theoryScores[num]) || 0), 0);
    const answered = b.questions.filter(([num]) => d.theoryScores[num] === 0 || d.theoryScores[num] === 1).length;
    return `
      <details class="obz-block" open>
        <summary class="obz-block-head">
          <span>${esc(b.title)}</span>
          <span class="obz-pill">${bScore} / ${b.questions.length} · отм. ${answered}/${b.questions.length}</span>
        </summary>
        <div class="obz-block-body">
          ${b.questions.map(([num, qText]) => {
            const val = d.theoryScores[num];
            const cls = val === 1 ? 'scored-ok' : val === 0 ? 'scored-zero' : '';
            const note = d.theoryNotes[num] || '';
            return `
              <div class="obz-q-card ${cls}" data-tq-card="${num}">
                <div class="obz-q-top">
                  <div class="obz-q-text"><span class="obz-q-num">${num}.</span>${esc(qText)}</div>
                  <div class="obz-q-btns">
                    <button type="button" class="obz-sbtn ${val === 1 ? 'active-ok' : ''}" data-tscore="${num}:1">✓ 1</button>
                    <button type="button" class="obz-sbtn ${val === 0 ? 'active-zero' : ''}" data-tscore="${num}:0">✕ 0</button>
                  </div>
                </div>
                <input type="text" class="obz-q-note" data-tnote="${num}" value="${esc(note)}" placeholder="Ответ / заметка по вопросу ${num}...">
              </div>
            `;
          }).join('')}
        </div>
      </details>
    `;
  };

  let tabBody = '';
  if (tab === 'prep') {
    tabBody = `
      <div class="panel">
        <h3 style="margin:0 0 10px;">1. Подготовка к обзвону</h3>
        <div class="obz-checklist">
          ${OBZVON_DATA.prepSteps.map((st, idx) => {
            const k = String(idx + 1);
            const done = !!d.prepChecks[k];
            return `
              <label class="obz-check-item ${done ? 'done' : ''}">
                <input type="checkbox" data-prep="${k}" ${done ? 'checked' : ''}>
                <span><b>${idx + 1}.</b> ${esc(st)}</span>
              </label>
            `;
          }).join('')}
        </div>
      </div>
      <div class="panel">
        <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px;">
          <h3 style="margin:0;">Приветственное сообщение</h3>
          <button type="button" class="btn ghost" id="obzCopyGreeting">📋 Копировать приветствие</button>
        </div>
        <div class="obz-quote">${esc(OBZVON_DATA.greeting)}</div>
      </div>
      <div class="panel">
        <h3 style="margin:0 0 8px;">9. Начало обзвона — что сообщить кандидату</h3>
        <ul class="obz-cand-rules">${OBZVON_DATA.startNotice.map(x => `<li>${esc(x)}</li>`).join('')}</ul>
        <h3 style="margin:14px 0 8px;">3. Правила проведения (проводящий обязан)</h3>
        <ul class="obz-cand-rules">${OBZVON_DATA.hostDuties.map((x, i) => `<li><b>${i + 1}.</b> ${esc(x)}</li>`).join('')}</ul>
        <h3 style="margin:14px 0 8px;">Кандидату запрещается</h3>
        <ul class="obz-cand-rules">${OBZVON_DATA.candidateBans.map(x => `<li>${esc(x)}</li>`).join('')}</ul>
      </div>
    `;
  } else if (tab === 'theory') {
    tabBody = `
      <div class="panel" style="padding:12px 14px;">
        <b>4. Теоретические вопросы</b> — 50 вопросов, по <b>1 баллу</b> за каждый правильный ответ (максимум 50).
      </div>
      ${OBZVON_DATA.theoryBlocks.map(blockHtml).join('')}
    `;
  } else if (tab === 'situations') {
    tabBody = `
      <div class="panel" style="padding:12px 14px;">
        <b>5. Ситуационные задания</b> — 10 заданий, по <b>2 балла</b> за каждое обоснованное решение (максимум 20).
      </div>
      <div class="panel obz-block-body">
        ${OBZVON_DATA.situations.map(([num, text]) => {
          const val = d.situationalScores[num];
          const cls = val === 2 ? 'scored-ok' : val === 1 ? 'scored-mid' : val === 0 ? 'scored-zero' : '';
          const note = d.situationalNotes[num] || '';
          return `
            <div class="obz-q-card ${cls}" data-sq-card="${num}">
              <div class="obz-q-top">
                <div class="obz-q-text"><span class="obz-q-num">${num}.</span>${esc(text)}</div>
                <div class="obz-q-btns">
                  <button type="button" class="obz-sbtn ${val === 2 ? 'active-ok' : ''}" data-sscore="${num}:2">2</button>
                  <button type="button" class="obz-sbtn ${val === 1 ? 'active-mid' : ''}" data-sscore="${num}:1">1</button>
                  <button type="button" class="obz-sbtn ${val === 0 ? 'active-zero' : ''}" data-sscore="${num}:0">0</button>
                </div>
              </div>
              <input type="text" class="obz-q-note" data-snote="${num}" value="${esc(note)}" placeholder="Ответ / разбор ситуации ${num}...">
            </div>
          `;
        }).join('')}
      </div>
    `;
  } else if (tab === 'finish') {
    tabBody = `
      <div class="panel">
        <h3 style="margin:0 0 8px;">6. Завершение обзвона</h3>
        <ul class="obz-cand-rules">${OBZVON_DATA.finishSteps.map((x, i) => `<li><b>${i + 1}.</b> ${esc(x)}</li>`).join('')}</ul>
        <h3 style="margin:14px 0 8px;">Оценивание кандидата</h3>
        <ul class="obz-cand-rules">${OBZVON_DATA.criteria.map(x => `<li>${esc(x)}</li>`).join('')}</ul>
        <h3 style="margin:14px 0 8px;">Система оценки и результаты</h3>
        <ul class="obz-cand-rules">
          <li><b>60–70 баллов</b> — кандидат подходит.</li>
          <li><b>50–59 баллов</b> — требуется дополнительное рассмотрение.</li>
          <li><b>Менее 50 баллов</b> — кандидат не проходит обзвон.</li>
          <li>Окончательное решение о принятии кандидата принимает ответственная администрация.</li>
        </ul>
      </div>
      <div class="panel">
        <h3 style="margin:0 0 8px;">Общий комментарий проводящего</h3>
        <textarea id="obzGeneralNotes" rows="3" placeholder="Впечатление, замечания по демонстрации экрана, динозаврику и ответам...">${esc(d.generalNotes || '')}</textarea>
      </div>
      <div class="panel">
        <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px;">
          <h3 style="margin:0;">Сохранённые обзвоны (${obzvonUi.sessions.length})</h3>
          <button type="button" class="btn ghost" id="obzReloadSessions">↻ Обновить</button>
        </div>
        ${obzvonUi.sessions.length ? `
          <div class="obz-history-list">
            ${obzvonUi.sessions.map(s => {
              const vCls = s.verdict === 'passed' ? 'passed' : s.verdict === 'review' ? 'review' : 'failed';
              const vTxt = s.verdict === 'passed' ? 'Подходит' : s.verdict === 'review' ? 'Доп. рассмотрение' : 'Не проходит';
              return `
                <div class="obz-history-item">
                  <div class="obz-history-meta">
                    <strong>${esc(s.discordNick || 'Без ника')}${s.candidateName ? ' · ' + esc(s.candidateName) : ''}</strong>
                    <span>Теория: ${s.theoryTotal || 0}/50 · Ситуации: ${s.situationalTotal || 0}/20 · Итого: <b>${s.totalScore || 0}/70</b></span>
                    <span>Проводил: ${esc(s.hostName || '—')} · ${s.updatedAt ? when(s.updatedAt) : ''}</span>
                  </div>
                  <div style="display:flex;flex-wrap:wrap;align-items:center;gap:6px;">
                    <span class="obz-verdict ${vCls}">${vTxt}</span>
                    <button type="button" class="btn ghost" data-obz-load="${esc(s.id)}">Открыть</button>
                    <button type="button" class="btn ghost" data-obz-del="${esc(s.id)}">Удалить</button>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        ` : '<p class="muted" style="margin:0;">Пока нет сохранённых результатов обзвона.</p>'}
      </div>
    `;
  } else if (tab === 'dino') {
    tabBody = obzvonRenderDinoCard(true);
  }

  render(`
    <div class="obz-page" id="obzvonPage">
      <div class="panel obz-head">
        <div>
          ${crumbs([{ href: '#/', t: 'Форум' }, { t: 'Обзвон' }])}
          <h2 style="margin:6px 0 2px;">Панель проведения обзвона</h2>
          <p class="muted" style="margin:0;font-size:12.5px;">${esc(OBZVON_DATA.title)}</p>
        </div>
        <span class="obz-role-badge host">🎙️ Проводящий обзвон</span>
      </div>

      <div class="obz-host-bar">
        <div class="obz-host-inputs">
          <input type="text" id="obzDiscordNick" value="${esc(d.discordNick || '')}" placeholder="Ник кандидата в Discord (обязательно)...">
          <input type="text" id="obzCandidateName" value="${esc(d.candidateName || '')}" placeholder="Ник на форуме / имя (необязательно)...">
        </div>
        <div class="obz-score-strip">
          <div class="obz-score-pills">
            <span class="obz-pill">Теория: <b id="obzTheoryVal">${sc.theory}</b>/50</span>
            <span class="obz-pill">Ситуации: <b id="obzSitVal">${sc.sit}</b>/20</span>
            <span class="obz-pill total">Итого: <b id="obzTotalVal">${sc.total}</b>/70</span>
            <span class="obz-verdict ${sc.verdict.key}" id="obzVerdictBadge">${sc.verdict.label}</span>
          </div>
          <div class="obz-host-actions">
            <button type="button" class="btn primary" id="obzSaveBtn">💾 Сохранить</button>
            <button type="button" class="btn ghost" id="obzCopyReportBtn">📋 Отчёт</button>
            <button type="button" class="btn ghost" id="obzResetBtn">↺ Новый</button>
          </div>
        </div>
      </div>

      <div class="obz-tabs" role="tablist">
        <button type="button" class="obz-tab ${tab === 'prep' ? 'active' : ''}" data-obz-tab="prep">1. Подготовка</button>
        <button type="button" class="obz-tab ${tab === 'theory' ? 'active' : ''}" data-obz-tab="theory">2. Теория (${sc.theory}/50)</button>
        <button type="button" class="obz-tab ${tab === 'situations' ? 'active' : ''}" data-obz-tab="situations">3. Ситуации (${sc.sit}/20)</button>
        <button type="button" class="obz-tab ${tab === 'finish' ? 'active' : ''}" data-obz-tab="finish">4. Итоги и история</button>
        <button type="button" class="obz-tab ${tab === 'dino' ? 'active' : ''}" data-obz-tab="dino">🦕 Динозаврик</button>
      </div>

      ${tabBody}
    </div>
  `);

  if (tab === 'dino') initObzvonDino(content);

  const updateScoreBar = () => {
    const s = obzvonCalcScores(d);
    const tv = $('#obzTheoryVal'), sv = $('#obzSitVal'), tot = $('#obzTotalVal'), vb = $('#obzVerdictBadge');
    if (tv) tv.textContent = String(s.theory);
    if (sv) sv.textContent = String(s.sit);
    if (tot) tot.textContent = String(s.total);
    if (vb) { vb.className = 'obz-verdict ' + s.verdict.key; vb.textContent = s.verdict.label; }
    const tTab = $('[data-obz-tab="theory"]'), sTab = $('[data-obz-tab="situations"]');
    if (tTab) tTab.textContent = `2. Теория (${s.theory}/50)`;
    if (sTab) sTab.textContent = `3. Ситуации (${s.sit}/20)`;
  };

  $$('[data-obz-tab]', content).forEach(b => b.onclick = () => {
    obzvonUi.subTab = b.dataset.obzTab;
    viewObzvon();
  });

  const dn = $('#obzDiscordNick'), cn = $('#obzCandidateName'), gn = $('#obzGeneralNotes');
  if (dn) dn.oninput = () => { d.discordNick = dn.value; obzvonSaveDraftLocal(); };
  if (cn) cn.oninput = () => { d.candidateName = cn.value; obzvonSaveDraftLocal(); };
  if (gn) gn.oninput = () => { d.generalNotes = gn.value; obzvonSaveDraftLocal(); };

  $$('[data-prep]', content).forEach(cb => cb.onchange = () => {
    d.prepChecks[cb.dataset.prep] = cb.checked;
    cb.closest('.obz-check-item')?.classList.toggle('done', cb.checked);
    obzvonSaveDraftLocal();
  });

  $$('[data-tscore]', content).forEach(btn => btn.onclick = () => {
    const [num, valStr] = btn.dataset.tscore.split(':');
    const val = Number(valStr);
    if (d.theoryScores[num] === val) delete d.theoryScores[num];
    else d.theoryScores[num] = val;
    obzvonSaveDraftLocal();
    const card = $(`[data-tq-card="${num}"]`, content);
    if (card) {
      card.classList.remove('scored-ok', 'scored-zero');
      if (d.theoryScores[num] === 1) card.classList.add('scored-ok');
      else if (d.theoryScores[num] === 0) card.classList.add('scored-zero');
      $$(`[data-tscore^="${num}:"]`, card).forEach(b => {
        const bv = Number(b.dataset.tscore.split(':')[1]);
        b.classList.toggle('active-ok', d.theoryScores[num] === 1 && bv === 1);
        b.classList.toggle('active-zero', d.theoryScores[num] === 0 && bv === 0);
      });
    }
    updateScoreBar();
  });

  $$('[data-tnote]', content).forEach(inp => inp.oninput = () => {
    d.theoryNotes[inp.dataset.tnote] = inp.value;
    obzvonSaveDraftLocal();
  });

  $$('[data-sscore]', content).forEach(btn => btn.onclick = () => {
    const [num, valStr] = btn.dataset.sscore.split(':');
    const val = Number(valStr);
    if (d.situationalScores[num] === val) delete d.situationalScores[num];
    else d.situationalScores[num] = val;
    obzvonSaveDraftLocal();
    const card = $(`[data-sq-card="${num}"]`, content);
    if (card) {
      card.classList.remove('scored-ok', 'scored-mid', 'scored-zero');
      if (d.situationalScores[num] === 2) card.classList.add('scored-ok');
      else if (d.situationalScores[num] === 1) card.classList.add('scored-mid');
      else if (d.situationalScores[num] === 0) card.classList.add('scored-zero');
      $$(`[data-sscore^="${num}:"]`, card).forEach(b => {
        const bv = Number(b.dataset.sscore.split(':')[1]);
        b.classList.toggle('active-ok', d.situationalScores[num] === 2 && bv === 2);
        b.classList.toggle('active-mid', d.situationalScores[num] === 1 && bv === 1);
        b.classList.toggle('active-zero', d.situationalScores[num] === 0 && bv === 0);
      });
    }
    updateScoreBar();
  });

  $$('[data-snote]', content).forEach(inp => inp.oninput = () => {
    d.situationalNotes[inp.dataset.snote] = inp.value;
    obzvonSaveDraftLocal();
  });

  const copyGreet = $('#obzCopyGreeting');
  if (copyGreet) copyGreet.onclick = async () => {
    try { await navigator.clipboard.writeText(OBZVON_DATA.greeting); toast('Приветствие скопировано', 'ok'); }
    catch { toast('Не удалось скопировать', 'err'); }
  };

  const copyRep = $('#obzCopyReportBtn');
  if (copyRep) copyRep.onclick = async () => {
    try { await navigator.clipboard.writeText(obzvonFormatReport(d)); toast('Отчёт скопирован', 'ok'); }
    catch { toast('Не удалось скопировать', 'err'); }
  };

  const resetBtn = $('#obzResetBtn');
  if (resetBtn) resetBtn.onclick = () => {
    if (!confirm('Очистить текущую форму обзвона и начать новый?')) return;
    obzvonUi.draft = obzvonBlankDraft();
    obzvonSaveDraftLocal();
    viewObzvon();
  };

  const saveBtn = $('#obzSaveBtn');
  if (saveBtn) saveBtn.onclick = async () => {
    if (!String(d.discordNick || '').trim()) { toast('Укажите ник кандидата в Discord', 'err'); if (dn) dn.focus(); return; }
    if (DEMO) {
      const s = obzvonCalcScores(d);
      const item = Object.assign({}, d, {
        id: d.id || ('obz_' + Date.now()),
        theoryTotal: s.theory, situationalTotal: s.sit, totalScore: s.total,
        verdict: s.verdict.key, hostName: me ? me.name : 'Ведущий', updatedAt: Date.now()
      });
      d.id = item.id;
      const idx = obzvonUi.sessions.findIndex(x => x.id === item.id);
      if (idx >= 0) obzvonUi.sessions[idx] = item; else obzvonUi.sessions.unshift(item);
      try { store.set('prp.obzvon.sessions', JSON.stringify(obzvonUi.sessions)); } catch {}
      obzvonSaveDraftLocal();
      toast('Результат обзвона сохранён', 'ok');
      if (obzvonUi.subTab === 'finish') viewObzvon();
      return;
    }
    let res = null;
    if (await act(saveBtn, async () => { res = await api('POST', '/obzvon/sessions', Object.assign({}, d, { status: 'completed' })); }, 'Результат обзвона сохранён')) {
      if (res && res.session) {
        d.id = res.session.id;
        const idx = obzvonUi.sessions.findIndex(x => x.id === res.session.id);
        if (idx >= 0) obzvonUi.sessions[idx] = res.session; else obzvonUi.sessions.unshift(res.session);
        obzvonSaveDraftLocal();
        if (obzvonUi.subTab === 'finish') viewObzvon();
      }
    }
  };

  const reloadBtn = $('#obzReloadSessions');
  if (reloadBtn) reloadBtn.onclick = async () => { await obzvonLoadSessions(); viewObzvon(); };

  $$('[data-obz-load]', content).forEach(btn => btn.onclick = () => {
    const item = obzvonUi.sessions.find(x => x.id === btn.dataset.obzLoad);
    if (!item) return;
    obzvonUi.draft = Object.assign(obzvonBlankDraft(), JSON.parse(JSON.stringify(item)));
    obzvonSaveDraftLocal();
    obzvonUi.subTab = 'theory';
    toast('Запись загружена', 'info');
    viewObzvon();
  });

  $$('[data-obz-del]', content).forEach(btn => btn.onclick = async () => {
    if (!confirm('Удалить эту запись обзвона?')) return;
    const id = btn.dataset.obzDel;
    if (DEMO) {
      obzvonUi.sessions = obzvonUi.sessions.filter(x => x.id !== id);
      try { store.set('prp.obzvon.sessions', JSON.stringify(obzvonUi.sessions)); } catch {}
      toast('Удалено', 'ok');
      viewObzvon();
      return;
    }
    if (await act(btn, () => api('DELETE', '/obzvon/sessions/' + enc(id)), 'Удалено')) {
      obzvonUi.sessions = obzvonUi.sessions.filter(x => x.id !== id);
      viewObzvon();
    }
  });
}

/* ---------- Эксклюзивное событие: 2027 год ---------- */
const ny2027Event = {
  active: false,
  startedAt: 0,
  minimized: false,
  audio: null,
  playing: false,
  wantPlay: false,
  srcIdx: 0,
  failedAll: false,
  raf: 0,
  bound: false,
  sources: ['/ny2027-song.mp3', '/file-40bf05.mp3', '/uploads/file-40bf05.mp3', '../../uploads/file-40bf05.mp3']
};

function ny2027UpdateAudioUi() {
  const eq = $('#ny2027Eq'), meq = $('#ny2027MiniEq');
  const st = $('#ny2027MusicStatus'), mst = $('#ny2027MiniStatus');
  const btn = $('#ny2027AudioBtn'), mbtn = $('#ny2027MiniMuteBtn');
  const playing = ny2027Event.playing && ny2027Event.audio && !ny2027Event.audio.paused && !ny2027Event.audio.muted;
  if (eq) eq.classList.toggle('paused', !playing);
  if (meq) meq.classList.toggle('paused', !playing);
  if (st) st.textContent = playing ? 'Играет новогодний хит!' : ny2027Event.failedAll ? 'Трек не найден (проверьте ny2027-song.mp3)' : 'Нажмите, чтобы включить звук';
  if (mst) mst.textContent = playing ? 'Музыка играет' : ny2027Event.failedAll ? 'Трек не найден' : 'Звук выключен';
  if (btn) btn.textContent = playing ? '🔇 Выключить звук' : '🔊 Включить звук';
  if (mbtn) mbtn.textContent = playing ? '🔊' : '🔇';
}

function playNy2027Music(fromGesture = false) {
  ny2027Event.wantPlay = true;
  if (!ny2027Event.audio) {
    const a = new Audio();
    a.loop = true;
    a.volume = 0.15;
    a.preload = 'auto';
    const tryNext = () => {
      if (ny2027Event.srcIdx < ny2027Event.sources.length) {
        ny2027Event.failedAll = false;
        a.src = ny2027Event.sources[ny2027Event.srcIdx++];
        a.load();
      } else {
        ny2027Event.failedAll = true;
        ny2027Event.playing = false;
        ny2027UpdateAudioUi();
      }
    };
    a.addEventListener('error', tryNext);
    a.addEventListener('canplay', () => {
      if (ny2027Event.wantPlay && a.paused && ny2027Event.active) {
        a.play().catch(() => {});
      }
    });
    a.addEventListener('play', () => { ny2027Event.playing = true; ny2027Event.failedAll = false; ny2027UpdateAudioUi(); });
    a.addEventListener('pause', () => { ny2027Event.playing = false; ny2027UpdateAudioUi(); });
    ny2027Event.audio = a;
    ny2027Event.srcIdx = 0;
    tryNext();
  } else if (fromGesture && (ny2027Event.failedAll || ny2027Event.audio.error)) {
    ny2027Event.failedAll = false;
    ny2027Event.srcIdx = 0;
    ny2027Event.audio.src = ny2027Event.sources[ny2027Event.srcIdx++];
    ny2027Event.audio.load();
  }
  const a = ny2027Event.audio;
  a.muted = false;
  if (fromGesture && a.paused) {
    a.play().catch(() => {});
  } else if (a.paused) {
    a.play().then(() => {
      ny2027Event.playing = true;
      ny2027UpdateAudioUi();
    }).catch(() => {
      ny2027Event.playing = false;
      ny2027UpdateAudioUi();
    });
  }
}

function stopNy2027Music() {
  ny2027Event.wantPlay = false;
  if (ny2027Event.audio) {
    try { ny2027Event.audio.pause(); ny2027Event.audio.currentTime = 0; } catch {}
  }
  ny2027Event.playing = false;
  ny2027UpdateAudioUi();
}

function startNy2027Fireworks() {
  const canvas = $('#ny2027FwCanvas');
  if (!canvas) return;
  cancelAnimationFrame(ny2027Event.raf);
  const ctx = canvas.getContext('2d');
  const resize = () => {
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
  };
  resize();
  const colors = ['#fbbf24', '#fde68a', '#f472b6', '#38bdf8', '#34d399', '#c084fc', '#ffffff'];
  const particles = [];
  let burstTimer = 0;

  const spawnBurst = (x, y) => {
    const c1 = colors[Math.floor(Math.random() * colors.length)];
    const c2 = colors[Math.floor(Math.random() * colors.length)];
    const count = 42 + Math.floor(Math.random() * 24);
    for (let i = 0; i < count; i++) {
      const ang = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.2;
      const spd = 2.2 + Math.random() * 5.2;
      particles.push({
        x, y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        life: 1,
        decay: 0.012 + Math.random() * 0.014,
        color: i % 2 === 0 ? c1 : c2,
        size: 2 + Math.random() * 2.2
      });
    }
  };

  spawnBurst(canvas.width * 0.3, canvas.height * 0.32);
  spawnBurst(canvas.width * 0.7, canvas.height * 0.28);

  const tick = () => {
    if (!ny2027Event.active) return;
    if (canvas.width !== window.innerWidth || canvas.height !== window.innerHeight) resize();
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = 'rgba(0,0,0,0.18)';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.globalCompositeOperation = 'lighter';

    burstTimer++;
    if (burstTimer % 28 === 0) {
      spawnBurst(
        canvas.width * (0.15 + Math.random() * 0.7),
        canvas.height * (0.14 + Math.random() * 0.45)
      );
    }

    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.x += p.vx;
      p.y += p.vy;
      p.vy += 0.055;
      p.vx *= 0.985;
      p.life -= p.decay;
      if (p.life <= 0) { particles.splice(i, 1); continue; }
      ctx.globalAlpha = Math.max(0, p.life);
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    ny2027Event.raf = requestAnimationFrame(tick);
  };
  ny2027Event.raf = requestAnimationFrame(tick);
}

function bindNy2027Ui() {
  if (ny2027Event.bound) return;
  ny2027Event.bound = true;
  const overlay = $('#ny2027Takeover');
  const audioBtn = $('#ny2027AudioBtn');
  const minBtn = $('#ny2027MinBtn');
  const expandBtn = $('#ny2027ExpandBtn');
  const miniMuteBtn = $('#ny2027MiniMuteBtn');

  const toggleSound = e => {
    if (e) e.stopPropagation();
    if (ny2027Event.playing && ny2027Event.audio && !ny2027Event.audio.paused) {
      ny2027Event.audio.pause();
    } else {
      playNy2027Music(true);
    }
  };
  if (audioBtn) audioBtn.onclick = toggleSound;
  if (miniMuteBtn) miniMuteBtn.onclick = toggleSound;
  if (minBtn) minBtn.onclick = e => {
    e.stopPropagation();
    ny2027Event.minimized = true;
    try { store.set('prp.ny2027.minFor', String(ny2027Event.startedAt || '1')); } catch {}
    if (overlay) overlay.classList.add('minimized');
  };
  if (expandBtn) expandBtn.onclick = e => {
    e.stopPropagation();
    ny2027Event.minimized = false;
    try { store.set('prp.ny2027.minFor', ''); } catch {}
    if (overlay) overlay.classList.remove('minimized');
    playNy2027Music(true);
  };
  if (overlay) {
    overlay.addEventListener('click', () => {
      if (!ny2027Event.playing) playNy2027Music(true);
    });
  }
}

function syncNy2027Event() {
  bindNy2027Ui();
  const s = (meta && meta.site) || {};
  let active = !!s.ny2027Active;
  let startedAt = Number(s.ny2027StartedAt || 0);
  if (DEMO) {
    try {
      const demoOn = store.get('prp.ny2027.active') === '1';
      active = demoOn;
      startedAt = Number(store.get('prp.ny2027.startedAt') || 0);
    } catch {}
  }
  const overlay = $('#ny2027Takeover');
  document.body.classList.toggle('ny2027-event-active', active);
  if (overlay) {
    overlay.classList.add('hidden');
    overlay.classList.remove('minimized');
  }
  cancelAnimationFrame(ny2027Event.raf);
  if (active) {
    const justStarted = !ny2027Event.active || ny2027Event.startedAt !== startedAt;
    ny2027Event.active = true;
    ny2027Event.startedAt = startedAt;
    if (justStarted) {
      playNy2027Music(false);
      if (!ny2027Event.gestureBound) {
        ny2027Event.gestureBound = true;
        document.addEventListener('pointerdown', () => {
          if (ny2027Event.active && ny2027Event.wantPlay && ny2027Event.audio && ny2027Event.audio.paused) {
            playNy2027Music(true);
          }
        }, { passive: true });
      }
    }
  } else {
    ny2027Event.active = false;
    ny2027Event.startedAt = 0;
    ny2027Event.minimized = false;
    stopNy2027Music();
  }
}

async function toggleNy2027Global(on, btnEl) {
  if (!me || !me.canMaintenance) return;
  if (DEMO) {
    store.set('prp.ny2027.active', on ? '1' : '0');
    store.set('prp.ny2027.startedAt', on ? String(Date.now()) : '0');
    syncNy2027Event();
    if (on) playNy2027Music(true);
    toast(on ? '🎆 Событие 2027 запущено!' : 'Событие 2027 завершено', 'ok');
    return;
  }
  let res = null;
  const ok = await act(btnEl || document.body, async () => {
    res = await api('POST', '/admin/ny2027', { enabled: on });
  }, on ? '🎆 Событие 2027 запущено для всех!' : 'Событие 2027 завершено');
  if (ok && res && res.site) {
    meta.site = res.site;
    syncNy2027Event();
    if (on) playNy2027Music(true);
  }
}

const MOD_APP_SECTIONS = [
  {
    id: 'ooc',
    num: '1',
    title: 'OOC-информация',
    fields: [
      { key: 'robloxUsername', label: 'Какой у тебя Roblox username?', type: 'input', ph: 'Например: PodolskPlayer_2026' },
      { key: 'discordNick', label: 'Какой у тебя Discord-ник?', type: 'input', ph: 'Например: username' },
      { key: 'age', label: 'Сколько тебе лет? Укажи только возраст, без даты рождения.', type: 'input', ph: 'Например: 16' },
      { key: 'timezone', label: 'В каком часовом поясе ты находишься?', type: 'input', ph: 'Например: МСК (UTC+3)' },
      { key: 'schedule', label: 'В какие дни и часы ты обычно играешь? Сколько времени в неделю сможешь уделять модерации?', type: 'textarea', full: true },
      { key: 'tenure', label: 'Как давно ты играешь на Подольск РП?', type: 'input', ph: 'Например: 4 месяца' },
      { key: 'rulesRead', label: 'Ознакомился ли ты с правилами проекта?', type: 'input', ph: 'Да / полностью ознакомлен' },
      { key: 'modExperience', label: 'Есть ли у тебя опыт модерации? Если да, расскажи, где ты работал и какие обязанности выполнял.', type: 'textarea', full: true },
      { key: 'motivation', label: 'Почему ты хочешь стать модератором?', type: 'textarea', full: true },
      { key: 'qualities', label: 'Какие твои качества помогут в работе? Над чем тебе хотелось бы поработать?', type: 'textarea', full: true }
    ]
  },
  {
    id: 'ic',
    num: '2',
    title: 'IC и игровой опыт',
    fields: [
      { key: 'charName', label: 'Как зовут твоего основного персонажа в игре?', type: 'input', ph: 'Имя и фамилия персонажа' },
      { key: 'charTenure', label: 'Как давно ты играешь за этого персонажа?', type: 'input', ph: 'Например: 2 месяца' },
      { key: 'charOrg', label: 'В какой организации, фракции или на какой работе состоит твой персонаж? Если это не применимо, укажи «нет».', type: 'input', full: true, ph: 'Например: УМВД / нет' },
      { key: 'icVsOoc', label: 'В чём разница между IC и OOC?', type: 'textarea', full: true },
      { key: 'rpTerms', label: 'Объясни основные термины из правил проекта, например MG, PG или DM, если они используются на сервере.', type: 'textarea', full: true },
      { key: 'noAbuse', label: 'Почему нельзя использовать OOC-информацию или полномочия модератора в пользу своего персонажа?', type: 'textarea', full: true },
      { key: 'fairRp', label: 'Что, по-твоему, делает РП-ситуацию честной и интересной для всех участников?', type: 'textarea', full: true }
    ]
  },
  {
    id: 'situations',
    num: '3',
    title: 'Ситуационные вопросы',
    fields: [
      { key: 'sitNoProof', label: 'Игрок подал жалобу, но не приложил доказательств. Что будешь делать?', type: 'textarea', full: true },
      { key: 'sitPartialClip', label: 'У участников разные версии ситуации, а запись показывает только её часть. Как поступишь?', type: 'textarea', full: true },
      { key: 'sitFriend', label: 'Твой друг нарушил правила и просит не выдавать ему наказание. Что будешь делать?', type: 'textarea', full: true },
      { key: 'sitInsult', label: 'Игрок оскорбляет тебя во время разбирательства. Как отреагируешь?', type: 'textarea', full: true },
      { key: 'sitMistake', label: 'Ты выдал наказание и позже понял, что ошибся. Твои действия?', type: 'textarea', full: true },
      { key: 'sitReportMod', label: 'Игрок подал жалобу на другого модератора. Как будешь разбирать ситуацию?', type: 'textarea', full: true },
      { key: 'sitConflictInterest', label: 'Жалоба касается ситуации, в которой участвовал ты сам. Как поступишь, чтобы решение было беспристрастным?', type: 'textarea', full: true },
      { key: 'sitBugExploit', label: 'Ты заметил, что игрок использует баг или эксплойт. Что будешь делать?', type: 'textarea', full: true },
      { key: 'sitManyReports', label: 'Одновременно поступило много жалоб. Как расставишь приоритеты?', type: 'textarea', full: true },
      { key: 'sitDoxLink', label: 'Игрок публикует в чате чужие личные данные или подозрительную ссылку. Как поступишь?', type: 'textarea', full: true }
    ]
  }
];

const MOD_APP_ERR_PRESETS = [
  'Неверные РП-термины (IC/OOC/MG/PG/DM)',
  'Слабые ситуационные ответы',
  'Мало подробностей в ответах',
  'Неподходящий возраст',
  'Мало времени на модерацию',
  'Нарушения правил в истории'
];

const MOD_APP_APPROVE_TEMPLATES = [
  'Анкета одобрена! Ждём вас на следующем этапе — обзвоне в Discord.',
  'Отличные ответы! Свяжемся с вами в Discord для проведения обзвона.',
  'Заявка принята. Подготовьтесь к обзвону по правилам проекта.'
];

const modAppUi = {
  tab: '',
  filter: 'all',
  search: '',
  selectedId: '',
  actionMode: '',
  selectedErrors: [],
  draftKey: 'prpModAppDraft_v1'
};

function modAppLoadDraft() {
  try { return JSON.parse(localStorage.getItem(modAppUi.draftKey) || '{}') || {}; } catch { return {}; }
}
function modAppSaveDraft(obj) {
  try { localStorage.setItem(modAppUi.draftKey, JSON.stringify(obj)); } catch {}
}

async function viewModApply() {
  setTitle('Набор в модерацию');
  setActive('mod-apply');

  if (!me) {
    render(`
      <div class="modapp-page">
        <div class="panel modapp-hero">
          <div>
            ${crumbs([{ href: '#/', t: 'Форум' }, { t: 'Набор в модерацию' }])}
            <span class="modapp-kicker">PODOLSK RP · МОДЕРАЦИЯ</span>
            <h1 style="margin:2px 0 4px;">Набор в модерацию проекта</h1>
            <p class="muted small" style="margin:0;">Войдите через Discord, чтобы заполнить анкету кандидата или отслеживать статус своей заявки.</p>
          </div>
          <a class="btn discord" href="#/login">Войти через Discord</a>
        </div>
      </div>
    `);
    return;
  }

  let data;
  try {
    data = await api('GET', '/mod-applications');
  } catch (e) {
    render(`<div class="panel">${emptyBox('Не удалось загрузить раздел', esc(e.message || 'Попробуйте обновить страницу.'))}</div>`);
    return;
  }

  const canReview = !!data.canReview;
  const isModAppManager = u => !!u && !u.banned && (
    !!u.canManageModApps ||
    ['owner', 'webdev', 'head_admin'].includes(u.role && u.role.id) ||
    (Array.isArray(u.roles) && u.roles.some(r =>
      r.id === 'owner' || r.id === 'webdev' || r.id === 'head_admin' ||
      Number(r.rank || 0) >= 85 ||
      /главн[а-яёa-z]*\s+администратор/i.test(String(r.name || '')) ||
      /веб[-\s]*разработчик|web\s*dev/i.test(String(r.name || ''))
    ))
  );
  const canToggleOpen = !!(data.canToggleOpen || isModAppManager(me));
  const isOpen = data.isOpen !== false;
  const apps = Array.isArray(data.applications) ? data.applications : [];
  const pendingCount = apps.filter(a => a.status === 'pending').length;
  if (!modAppUi.tab) modAppUi.tab = canReview ? 'review' : 'apply';
  if (!canReview && modAppUi.tab === 'review') modAppUi.tab = 'apply';

  const statusBadge = st => st === 'approved'
    ? '<span class="modapp-status approved">✅ Одобрено</span>'
    : st === 'rejected'
      ? '<span class="modapp-status rejected">❌ Отклонено</span>'
      : '<span class="modapp-status pending">⏳ На рассмотрении</span>';

  const renderQaGroups = (ans, openAll) => MOD_APP_SECTIONS.map(sec => `
    <details class="modapp-qa-group" ${openAll ? 'open' : ''}>
      <summary><span>${sec.num}. ${esc(sec.title)}</span><span class="small muted">${sec.fields.length} вопр.</span></summary>
      <div class="modapp-qa-list">
        ${sec.fields.map(f => `
          <div class="modapp-qa-row">
            <div class="modapp-qa-q">${esc(f.label)}</div>
            <div class="modapp-qa-a">${esc((ans && ans[f.key]) || '—')}</div>
          </div>
        `).join('')}
      </div>
    </details>
  `).join('');

  const myApps = apps.filter(a => a.authorId === me.id);
  const myPending = !!data.myPending;

  const renderApplyTab = () => {
    const draft = modAppLoadDraft();
    const myAppsHtml = myApps.length ? `
      <div class="panel" style="display:flex;flex-direction:column;gap:12px;">
        <div class="toolbar">
          <div>
            <h2 style="margin:0;">Мои анкеты</h2>
            <div class="muted small">История ваших заявок на должность модератора</div>
          </div>
        </div>
        ${myApps.map(a => `
          <div style="border:1px solid rgba(255,255,255,.1);border-radius:12px;padding:14px;background:rgba(255,255,255,.02);display:flex;flex-direction:column;gap:10px;">
            <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;">
              <div><b>Анкета от ${when(a.createdAt)}</b> <span class="muted small">· Roblox: ${esc((a.answers && a.answers.robloxUsername) || '—')}</span></div>
              ${statusBadge(a.status)}
            </div>
            ${a.status === 'approved' ? `
              <div class="modapp-panel-box approve-box">
                <b style="color:#34d399;">🎉 Ваша анкета одобрена!</b>
                <div>${esc(a.reviewComment || 'Ожидайте приглашения на обзвон в Discord.')}</div>
                ${a.reviewer ? `<div class="small muted">Проверил(а): ${nick(a.reviewer)} · ${when(a.reviewedAt)}</div>` : ''}
              </div>
            ` : a.status === 'rejected' ? `
              <div class="modapp-panel-box reject-box">
                <b style="color:#fbbf24;">Анкета отклонена — указанные ошибки:</b>
                ${a.errorTags && a.errorTags.length ? `<div class="modapp-err-chips">${a.errorTags.map(t => `<span class="modapp-err-chip selected">${esc(t)}</span>`).join('')}</div>` : ''}
                ${a.reviewComment ? `<div>${esc(a.reviewComment)}</div>` : ''}
                ${a.reviewer ? `<div class="small muted">Проверил(а): ${nick(a.reviewer)} · ${when(a.reviewedAt)}</div>` : ''}
              </div>
            ` : `<div class="muted small">Анкета находится в очереди на проверку. Вы получите уведомление сразу после решения проверяющего.</div>`}
            <details class="modapp-qa-group">
              <summary><span>Посмотреть отправленные ответы</span><span class="small muted">27 вопросов</span></summary>
              <div style="padding:10px;display:flex;flex-direction:column;gap:8px;">${renderQaGroups(a.answers, false)}</div>
            </details>
          </div>
        `).join('')}
      </div>
    ` : '';

    if (me.forumMuted) {
      return `${myAppsHtml}
        <div class="panel">${emptyBox('Подача анкеты недоступна', `Вам выдан мут на форуме: ${esc(me.forumMuteReason || 'нарушение правил')}.`)}</div>`;
    }
    if (myPending) {
      return `${myAppsHtml}
        <div class="panel">${emptyBox('Анкета уже на рассмотрении', 'Вы уже подали заявку на модерацию. Дождитесь решения проверяющего — повторно отправлять анкету пока не нужно.')}</div>`;
    }
    if (!isOpen) {
      return `${myAppsHtml}
        <div class="panel">${emptyBox('Набор в модерацию закрыт', 'Сейчас приём новых анкет временно приостановлен. Вы по-прежнему можете просмотреть свои ранее отправленные заявки.')}</div>`;
    }

    return `
      ${myAppsHtml}
      <form class="panel" id="modAppForm" style="display:flex;flex-direction:column;gap:16px;">
        <div class="toolbar">
          <div>
            <h2 style="margin:0;">Анкета кандидата в модерацию</h2>
            <div class="muted small">Ответьте подробно и честно на все 27 вопросов. Черновик сохраняется автоматически.</div>
          </div>
          <button type="button" class="sm ghost" id="modAppClearDraft">Очистить черновик</button>
        </div>
        ${MOD_APP_SECTIONS.map(sec => `
          <div class="modapp-form-sec">
            <div class="modapp-sec-head">
              <h3><span class="modapp-sec-num">${sec.num}</span>${esc(sec.title)}</h3>
              <span class="small muted">${sec.fields.length} вопросов</span>
            </div>
            <div class="modapp-grid-2">
              ${sec.fields.map(f => `
                <div class="modapp-field ${f.full ? 'full' : ''}">
                  <label for="ma_${f.key}">${esc(f.label)}<span class="req">*</span></label>
                  ${f.type === 'textarea'
                    ? `<textarea id="ma_${f.key}" name="${f.key}" required maxlength="1500" placeholder="Ваш развёрнутый ответ…">${esc(draft[f.key] || '')}</textarea>`
                    : `<input id="ma_${f.key}" name="${f.key}" type="text" required maxlength="1500" placeholder="${esc(f.ph || '')}" value="${esc(draft[f.key] || '')}">`
                  }
                </div>
              `).join('')}
            </div>
          </div>
        `).join('')}
        <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;">
          <span class="small muted">За рофл-анкеты и спам предусмотрено удаление заявки и мут/блокировка на форуме.</span>
          <button type="submit" class="primary" id="modAppSubmit">📨 Отправить анкету</button>
        </div>
      </form>
    `;
  };

  const renderReviewTab = () => {
    const cntApproved = apps.filter(a => a.status === 'approved').length;
    const cntRejected = apps.filter(a => a.status === 'rejected').length;
    const q = modAppUi.search.trim().toLowerCase();
    const filtered = apps.filter(a => {
      if (modAppUi.filter !== 'all' && a.status !== modAppUi.filter) return false;
      if (!q) return true;
      const hay = [
        a.author && a.author.name,
        a.author && a.author.username,
        a.answers && a.answers.robloxUsername,
        a.answers && a.answers.discordNick,
        a.answers && a.answers.charName
      ].join(' ').toLowerCase();
      return hay.includes(q);
    });

    let selected = filtered.find(a => a.id === modAppUi.selectedId) || filtered[0] || null;
    if (selected) modAppUi.selectedId = selected.id;

    return `
      <div class="modapp-stats">
        <div class="modapp-stat pending"><b>${pendingCount}</b><span>На рассмотрении</span></div>
        <div class="modapp-stat approved"><b>${cntApproved}</b><span>Одобрено</span></div>
        <div class="modapp-stat rejected"><b>${cntRejected}</b><span>Отклонено</span></div>
        <div class="modapp-stat"><b>${apps.length}</b><span>Всего анкет</span></div>
      </div>

      <div class="panel modapp-filters">
        <div class="modapp-filter-pills">
          ${[
            ['all', 'Все (' + apps.length + ')'],
            ['pending', '⏳ На рассмотрении (' + pendingCount + ')'],
            ['approved', '✅ Одобренные (' + cntApproved + ')'],
            ['rejected', '❌ Отклонённые (' + cntRejected + ')']
          ].map(([k, lbl]) => `<button type="button" class="modapp-pill ${modAppUi.filter === k ? 'active' : ''}" data-ma-filter="${k}">${lbl}</button>`).join('')}
        </div>
        <input type="search" class="modapp-search" id="modAppSearch" placeholder="Поиск по нику, Roblox, Discord…" value="${esc(modAppUi.search)}">
      </div>

      ${!filtered.length ? `<div class="panel">${emptyBox('Анкет не найдено', 'По выбранному фильтру или поисковому запросу анкет пока нет.')}</div>` : `
        <div class="modapp-split">
          <div class="modapp-list">
            ${filtered.map(a => `
              <button type="button" class="modapp-item ${selected && selected.id === a.id ? 'active' : ''}" data-ma-select="${esc(a.id)}">
                <div class="modapp-item-top">
                  ${avatar(a.author.name, a.author.avatar, 'sm', a.author.deco)}
                  <div class="grow" style="min-width:0;">
                    <div style="font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(a.author.name)}</div>
                    <div class="small muted" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">Roblox: ${esc((a.answers && a.answers.robloxUsername) || '—')}</div>
                  </div>
                  ${statusBadge(a.status)}
                </div>
                <div class="modapp-item-meta">
                  <span>💬 ${esc((a.answers && a.answers.discordNick) || '—')}</span>
                  <span>🎂 ${esc((a.answers && a.answers.age) || '—')}</span>
                  <span>🕒 ${ago(a.createdAt)}</span>
                </div>
              </button>
            `).join('')}
          </div>

          <div class="modapp-detail">
            ${selected ? (() => {
              const ans = selected.answers || {};
              return `
                <div class="modapp-applicant-bar">
                  <div style="display:flex;align-items:center;gap:12px;">
                    ${avatar(selected.author.name, selected.author.avatar, '', selected.author.deco)}
                    <div>
                      <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;">
                        <a href="#/player/${esc(selected.author.id)}" style="font-size:17px;font-weight:800;">${nick(selected.author)}</a>
                        ${roleTags(selected.author)}
                        ${statusBadge(selected.status)}
                        ${selected.authorMuted ? '<span class="modapp-status rejected">🔇 В муте</span>' : ''}
                        ${selected.authorBanned ? '<span class="modapp-status rejected">⛔ Заблокирован</span>' : ''}
                      </div>
                      <div class="small muted" style="margin-top:3px;">Подана: ${when(selected.createdAt)}</div>
                    </div>
                  </div>
                  <div class="modapp-quick-chips">
                    <span class="modapp-qchip" title="Roblox">🎮 ${esc(ans.robloxUsername || '—')}</span>
                    <span class="modapp-qchip" title="Discord">💬 ${esc(ans.discordNick || '—')}</span>
                    <span class="modapp-qchip" title="Возраст">🎂 ${esc(ans.age || '—')}</span>
                    <span class="modapp-qchip" title="Часовой пояс">🌍 ${esc(ans.timezone || '—')}</span>
                    <span class="modapp-qchip" title="Стаж на проекте">⏱ ${esc(ans.tenure || '—')}</span>
                  </div>
                </div>

                ${selected.status === 'approved' ? `
                  <div class="modapp-panel-box approve-box">
                    <b style="color:#34d399;">✅ Анкета одобрена</b>
                    <div>${esc(selected.reviewComment || '')}</div>
                    ${selected.reviewer ? `<div class="small muted">Проверил(а): ${nick(selected.reviewer)} · ${when(selected.reviewedAt)}</div>` : ''}
                  </div>
                ` : selected.status === 'rejected' ? `
                  <div class="modapp-panel-box reject-box">
                    <b style="color:#fbbf24;">❌ Анкета отклонена</b>
                    ${selected.errorTags && selected.errorTags.length ? `<div class="modapp-err-chips">${selected.errorTags.map(t => `<span class="modapp-err-chip selected">${esc(t)}</span>`).join('')}</div>` : ''}
                    ${selected.reviewComment ? `<div>${esc(selected.reviewComment)}</div>` : ''}
                    ${selected.reviewer ? `<div class="small muted">Проверил(а): ${nick(selected.reviewer)} · ${when(selected.reviewedAt)}</div>` : ''}
                  </div>
                ` : ''}

                ${renderQaGroups(ans, true)}

                <div class="modapp-decision-bar">
                  <div style="display:flex;flex-wrap:wrap;gap:8px;">
                    <button type="button" class="modapp-act-btn approve" id="maOpenApprove">✅ Одобрить</button>
                    <button type="button" class="modapp-act-btn reject" id="maOpenReject">❌ Отказать (указать ошибку)</button>
                    <button type="button" class="modapp-act-btn troll" id="maOpenTroll">🤡 Рофл-анкета / Удалить</button>
                  </div>
                  <span class="small muted">ID: ${esc(selected.id)}</span>
                </div>

                ${modAppUi.actionMode === 'approve' ? `
                  <div class="modapp-panel-box approve-box" id="maActionBox">
                    <div class="toolbar">
                      <b style="font-size:15px;color:#34d399;">✨ Одобрение анкеты — ${esc(selected.author.name)}</b>
                      <button type="button" class="sm ghost" data-ma-close-act>✕</button>
                    </div>
                    <div class="modapp-err-chips">
                      ${MOD_APP_APPROVE_TEMPLATES.map(t => `<button type="button" class="modapp-tpl-chip" data-ma-tpl="${esc(t)}">${esc(t)}</button>`).join('')}
                    </div>
                    <div class="modapp-field">
                      <label for="maApproveComment">Сообщение кандидату (необязательно)</label>
                      <textarea id="maApproveComment" placeholder="Например: Анкета одобрена! Ждём вас на обзвоне в Discord.">${esc(MOD_APP_APPROVE_TEMPLATES[0])}</textarea>
                    </div>
                    <label style="display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer;">
                      <input type="checkbox" id="maGrantObzvon" checked>
                      <span>Сразу выдать роль <b>🦕 Обзваниваемый</b> для доступа к вкладке «Обзвон»</span>
                    </label>
                    <div style="display:flex;gap:8px;justify-content:flex-end;">
                      <button type="button" class="modapp-act-btn neutral" data-ma-close-act>Отмена</button>
                      <button type="button" class="modapp-act-btn approve" id="maConfirmApprove">Подтвердить одобрение</button>
                    </div>
                  </div>
                ` : modAppUi.actionMode === 'reject' ? `
                  <div class="modapp-panel-box reject-box" id="maActionBox">
                    <div class="toolbar">
                      <b style="font-size:15px;color:#fbbf24;">❌ Отказ — укажите ошибку в анкете</b>
                      <button type="button" class="sm ghost" data-ma-close-act>✕</button>
                    </div>
                    <div class="small muted">Выберите готовые теги ошибок или напишите подробный комментарий ниже:</div>
                    <div class="modapp-err-chips">
                      ${MOD_APP_ERR_PRESETS.map(tag => `<button type="button" class="modapp-err-chip ${modAppUi.selectedErrors.includes(tag) ? 'selected' : ''}" data-ma-err="${esc(tag)}">${esc(tag)}</button>`).join('')}
                    </div>
                    <div class="modapp-field">
                      <label for="maRejectComment">Подробно об ошибке / причине отказа</label>
                      <textarea id="maRejectComment" placeholder="Например: Неверно объяснены термины MG и PG, а также в вопросе про друга выбран неверный порядок действий."></textarea>
                    </div>
                    <div style="display:flex;gap:8px;justify-content:flex-end;">
                      <button type="button" class="modapp-act-btn neutral" data-ma-close-act>Отмена</button>
                      <button type="button" class="modapp-act-btn reject" id="maConfirmReject">Отклонить и отправить ошибку</button>
                    </div>
                  </div>
                ` : modAppUi.actionMode === 'troll' ? `
                  <div class="modapp-panel-box troll-box" id="maActionBox">
                    <div class="toolbar">
                      <b style="font-size:15px;color:#fca5a5;">🤡 Рофл-анкета — удаление и наказание</b>
                      <button type="button" class="sm ghost" data-ma-close-act>✕</button>
                    </div>
                    <div class="modapp-grid-2">
                      <div class="modapp-field">
                        <label for="maPunishDuration">Срок наказания (для мута / бана)</label>
                        <select id="maPunishDuration">
                          <option value="1">1 час</option>
                          <option value="6">6 часов</option>
                          <option value="24" selected>24 часа (1 день)</option>
                          <option value="72">72 часа (3 дня)</option>
                          <option value="168">7 дней</option>
                          <option value="0">Бессрочно</option>
                        </select>
                      </div>
                      <div class="modapp-field">
                        <label for="maPunishReason">Причина наказания</label>
                        <input id="maPunishReason" type="text" value="Рофл-анкета в наборе на модерацию" maxlength="200">
                      </div>
                    </div>
                    <div style="display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end;">
                      <button type="button" class="modapp-act-btn neutral" id="maConfirmDeleteOnly">🗑 Просто удалить анкету</button>
                      <button type="button" class="modapp-act-btn reject" id="maConfirmTrollMute">🔇 Удалить + Мут на форуме</button>
                      <button type="button" class="modapp-act-btn troll" id="maConfirmTrollBan">⛔ Удалить + Бан на форуме</button>
                    </div>
                  </div>
                ` : ''}
              `;
            })() : ''}
          </div>
        </div>
      `}
    `;
  };

  render(`
    <div class="modapp-page" id="modApplyPage">
      <div class="panel modapp-hero">
        <div>
          ${crumbs([{ href: '#/', t: 'Форум' }, { t: 'Набор в модерацию' }])}
          <span class="modapp-kicker">PODOLSK RP · НАБОР КОМАНДЫ</span>
          <div style="display:flex;flex-wrap:wrap;align-items:center;gap:10px;margin:2px 0 4px;">
            <h1 style="margin:0;">Набор в модерацию</h1>
            <span class="modapp-status ${isOpen ? 'approved' : 'rejected'}">${isOpen ? '🟢 Заявки открыты' : '🔒 Заявки закрыты'}</span>
          </div>
          <p class="muted small" style="margin:0;">Подача анкет на должность модератора и удобная панель проверки для проверяющих.</p>
        </div>
        ${(canReview || canToggleOpen) ? `
          <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;justify-content:flex-end;">
            ${canToggleOpen ? `
              <button type="button" class="modapp-act-btn ${isOpen ? 'reject' : 'approve'}" id="maToggleOpen">
                ${isOpen ? '🔒 Закрыть заявки' : '🔓 Открыть заявки'}
              </button>
            ` : ''}
            ${canReview ? `
              <div class="modapp-tabs">
                <button type="button" class="modapp-tab ${modAppUi.tab === 'review' ? 'active' : ''}" data-ma-tab="review">
                  📋 Проверка анкет ${pendingCount ? `<span class="modapp-badge-cnt">${pendingCount}</span>` : ''}
                </button>
                <button type="button" class="modapp-tab ${modAppUi.tab === 'apply' ? 'active' : ''}" data-ma-tab="apply">
                  📝 Подать / Моя анкета
                </button>
              </div>
            ` : ''}
          </div>
        ` : ''}
      </div>
      ${modAppUi.tab === 'review' && canReview ? renderReviewTab() : renderApplyTab()}
    </div>
  `);

  const toggleOpenBtn = $('#maToggleOpen');
  if (toggleOpenBtn) {
    toggleOpenBtn.onclick = async () => {
      let res = null;
      if (await act(toggleOpenBtn, async () => {
        res = await api('POST', '/mod-applications/toggle', { open: !isOpen });
      }, '')) {
        toast(res && res.isOpen ? 'Набор в модерацию открыт' : 'Набор в модерацию закрыт', 'ok');
        await viewModApply();
      }
    };
  }

  // Tab switching
  $$('[data-ma-tab]').forEach(btn => {
    btn.onclick = () => { modAppUi.tab = btn.dataset.maTab; modAppUi.actionMode = ''; viewModApply(); };
  });

  // Form events
  const form = $('#modAppForm');
  if (form) {
    form.addEventListener('input', () => {
      const cur = {};
      MOD_APP_SECTIONS.forEach(s => s.fields.forEach(f => {
        const el = form.elements[f.key];
        if (el) cur[f.key] = el.value;
      }));
      modAppSaveDraft(cur);
    });
    const clr = $('#modAppClearDraft');
    if (clr) clr.onclick = () => {
      modAppSaveDraft({});
      MOD_APP_SECTIONS.forEach(s => s.fields.forEach(f => { if (form.elements[f.key]) form.elements[f.key].value = ''; }));
      toast('Черновик очищен', 'ok');
    };
    form.onsubmit = async e => {
      e.preventDefault();
      const answers = {};
      MOD_APP_SECTIONS.forEach(s => s.fields.forEach(f => {
        const el = form.elements[f.key];
        answers[f.key] = el ? el.value.trim() : '';
      }));
      const btn = $('#modAppSubmit');
      if (btn) { btn.disabled = true; btn.textContent = 'Отправляем…'; }
      try {
        await api('POST', '/mod-applications', { answers });
        modAppSaveDraft({});
        toast('Анкета успешно отправлена на проверку!', 'ok');
        await viewModApply();
      } catch (err) {
        toast(err.message || 'Не удалось отправить анкету', 'err');
        if (btn) { btn.disabled = false; btn.textContent = '📨 Отправить анкету'; }
      }
    };
  }

  // Reviewer events
  $$('[data-ma-filter]').forEach(btn => {
    btn.onclick = () => { modAppUi.filter = btn.dataset.maFilter; modAppUi.actionMode = ''; viewModApply(); };
  });
  const searchEl = $('#modAppSearch');
  if (searchEl) {
    searchEl.oninput = () => {
      modAppUi.search = searchEl.value;
      modAppUi.actionMode = '';
      viewModApply();
      const nxt = $('#modAppSearch');
      if (nxt) { nxt.focus(); nxt.setSelectionRange(nxt.value.length, nxt.value.length); }
    };
  }
  $$('[data-ma-select]').forEach(btn => {
    btn.onclick = () => { modAppUi.selectedId = btn.dataset.maSelect; modAppUi.actionMode = ''; modAppUi.selectedErrors = []; viewModApply(); };
  });

  const openApprove = $('#maOpenApprove');
  if (openApprove) openApprove.onclick = () => { modAppUi.actionMode = 'approve'; viewModApply(); };
  const openReject = $('#maOpenReject');
  if (openReject) openReject.onclick = () => { modAppUi.actionMode = 'reject'; modAppUi.selectedErrors = []; viewModApply(); };
  const openTroll = $('#maOpenTroll');
  if (openTroll) openTroll.onclick = () => { modAppUi.actionMode = 'troll'; viewModApply(); };

  $$('[data-ma-close-act]').forEach(btn => {
    btn.onclick = () => { modAppUi.actionMode = ''; viewModApply(); };
  });
  $$('[data-ma-tpl]').forEach(btn => {
    btn.onclick = () => { const ta = $('#maApproveComment'); if (ta) ta.value = btn.dataset.maTpl; };
  });
  $$('[data-ma-err]').forEach(btn => {
    btn.onclick = () => {
      const tag = btn.dataset.maErr;
      const i = modAppUi.selectedErrors.indexOf(tag);
      if (i === -1) modAppUi.selectedErrors.push(tag);
      else modAppUi.selectedErrors.splice(i, 1);
      btn.classList.toggle('selected', i === -1);
    };
  });

  const runReview = async (payload, okMsg) => {
    try {
      await api('POST', '/mod-applications/' + enc(modAppUi.selectedId) + '/review', payload);
      modAppUi.actionMode = '';
      modAppUi.selectedErrors = [];
      toast(okMsg, 'ok');
      await viewModApply();
    } catch (err) {
      toast(err.message || 'Ошибка при обработке анкеты', 'err');
    }
  };

  const confirmApprove = $('#maConfirmApprove');
  if (confirmApprove) confirmApprove.onclick = () => runReview({
    action: 'approve',
    comment: ($('#maApproveComment') && $('#maApproveComment').value.trim()) || '',
    grantObzvonCandidate: !!($('#maGrantObzvon') && $('#maGrantObzvon').checked)
  }, 'Анкета одобрена!');

  const confirmReject = $('#maConfirmReject');
  if (confirmReject) confirmReject.onclick = () => runReview({
    action: 'reject',
    errorTags: modAppUi.selectedErrors,
    comment: ($('#maRejectComment') && $('#maRejectComment').value.trim()) || ''
  }, 'Анкета отклонена, ошибка отправлена кандидату');

  const confirmDel = $('#maConfirmDeleteOnly');
  if (confirmDel) confirmDel.onclick = () => runReview({ action: 'delete' }, 'Анкета удалена');

  const confirmMute = $('#maConfirmTrollMute');
  if (confirmMute) confirmMute.onclick = () => runReview({
    action: 'troll_mute',
    hours: Number(($('#maPunishDuration') && $('#maPunishDuration').value) || 24),
    reason: ($('#maPunishReason') && $('#maPunishReason').value.trim()) || 'Рофл-анкета в наборе на модерацию'
  }, 'Анкета удалена, автору выдан мут на форуме');

  const confirmBan = $('#maConfirmTrollBan');
  if (confirmBan) confirmBan.onclick = () => runReview({
    action: 'troll_ban',
    hours: Number(($('#maPunishDuration') && $('#maPunishDuration').value) || 24),
    reason: ($('#maPunishReason') && $('#maPunishReason').value.trim()) || 'Рофл-анкета в наборе на модерацию'
  }, 'Анкета удалена, автор заблокирован на форуме');
}

(function boot() {
  $('#discordLogin').onclick = () => { session.set('prpBack', lastPage); location.href = '/auth/discord'; };
  // Скрытый тройной клик по плашке «2027 · Зима» в шапке для Владельца и Web Developer
  const nyPill = $('.ny-pill');
  if (nyPill) {
    let clicks = 0, timer = 0;
    nyPill.addEventListener('click', e => {
      if (!me || !me.canMaintenance) return;
      e.preventDefault();
      e.stopPropagation();
      clicks++;
      clearTimeout(timer);
      timer = setTimeout(() => { clicks = 0; }, 1100);
      if (clicks >= 3) {
        clicks = 0;
        clearTimeout(timer);
        toggleNy2027Global(!ny2027Event.active, nyPill);
      }
    });
  }
  const root = document.documentElement;
  const backToTop = $('#backToTop');
  const updateBackToTop = () => backToTop.classList.toggle('visible', window.scrollY > 420);
  backToTop.onclick = () => window.scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  addEventListener('scroll', updateBackToTop, { passive: true });
  updateBackToTop();
  $('#themeBtn').onclick = () => {
    const next = root.dataset.theme === 'light' ? 'dark' : 'light';
    root.dataset.theme = next; store.set('prpTheme', next);
  };
  $('#bellBtn').onclick = e => { e.stopPropagation(); setBell(!notif.open); };
  document.addEventListener('click', e => { if (notif.open && (!$('#bell').contains(e.target) || e.target.closest('a'))) setBell(false); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && notif.open) { setBell(false); $('#bellBtn').focus(); } });
  $('#topSearch').onsubmit = e => {
    e.preventDefault();
    const q = $('#topSearchQ').value.trim();
    $('#topSearchQ').value = ''; $('#topSearchQ').blur();
    location.hash = '#/members' + (q ? '?q=' + enc(q) : '');
  };
  if (!store.get('prpCookieOk')) {
    $('#cookieBar').classList.remove('hidden');
    $('#cookieOk').onclick = () => { store.set('prpCookieOk', '1'); $('#cookieBar').classList.add('hidden'); };
  }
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
  addEventListener('pagehide', radioPageLeave);
  startLive();
  startSnow();
  startRadioBackgroundSync();
  route();
})();
