/* ============================================================
   PODOLSK RP · ЯДРО ФОРУМА (ЗАЩИЩЁННАЯ ВЕРСИЯ)
   Вся логика (роли, префиксы, права, темы, сообщения) в одном месте.
   Её используют и сервер (server.js), и демо-режим в браузере.
============================================================ */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ForumCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';


  /* ---------- наказания и синхронизация с игрой ---------- */
  const PUNISHMENT_TYPES = new Set(['warn', 'mute', 'kick', 'jail', 'ban']);
  function syncPunishmentExpiry(db) {
    const now = Date.now();
    for (const item of (db.punishments || [])) {
      if (item.status === 'active' && item.expiresAt > 0 && item.expiresAt <= now) {
        item.status = 'expired';
      }
    }
  }
  function findUserForPunishment(db, robloxNick, discordId) {
    if (discordId && db.users && db.users[discordId]) return db.users[discordId];
    const needle = String(robloxNick || '').trim().replace(/^@/, '').toLowerCase();
    if (!needle) return null;
    return Object.values(db.users || {}).find(u =>
      !u.system && (
        String(u.robloxNick || '').trim().toLowerCase() === needle ||
        String(u.username || '').trim().toLowerCase() === needle
      )
    ) || null;
  }
  function queueGameCommand(db, action, item) {
    db.gameCommands = db.gameCommands || [];
    const seq = (db.seq = (db.seq || 1000) + 1);
    db.gameCommands.push({
      id: 'CMD-' + seq,
      action,
      robloxNick: item.robloxNick,
      punishmentId: item.id,
      type: item.type,
      reason: item.reason,
      durationMin: item.durationMin || 0,
      expiresAt: item.expiresAt || 0,
      issuedBy: item.issuedBy || 'Администрация',
      ticketId: item.ticketId || '',
      createdAt: Date.now(),
      ackedAt: 0
    });
    if (db.gameCommands.length > 500) db.gameCommands = db.gameCommands.slice(-500);
  }
  function pubPunishment(item) {
    return {
      id: item.id,
      robloxNick: item.robloxNick,
      userId: item.userId || '',
      type: item.type,
      reason: item.reason,
      durationMin: item.durationMin || 0,
      expiresAt: item.expiresAt || 0,
      issuedById: item.issuedById || '',
      issuedBy: item.issuedBy || 'Администрация',
      source: item.source || 'forum',
      status: item.status || 'active',
      revokedById: item.revokedById || '',
      revokedBy: item.revokedBy || '',
      revokedAt: item.revokedAt || 0,
      revokeReason: item.revokeReason || '',
      createdAt: item.createdAt
    };
  }

  /* ---------- права ---------- */
  const PERMS = {
    close: 'Закрывать и открывать темы',
    pin: 'Закреплять темы',
    prefix: 'Менять префиксы (статусы) тем',
    delete: 'Удалять темы и сообщения, править чужие',
    staffPost: 'Создавать темы в служебных разделах',
    users: 'Назначать роли и блокировать участников',
    settings: 'Настройки форума: роли, префиксы, разделы',
    notify: 'Отправлять уведомления всем (колокольчик)',
    mediaReview: 'Рассматривать заявки в медиа-разделе'
  };
  const ALL = Object.keys(PERMS);
  const OWNER = 'owner';
  const DEFAULT_ROLE = 'player';
  const STAFF_PERMS = ['close', 'pin', 'prefix', 'delete', 'users', 'settings'];

  class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
  const need = (cond, status, msg) => { if (!cond) throw new HttpError(status, msg); };

  /* ---------- XSS: экранирование HTML ---------- */
  const HTML_ESCAPE = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' };
  function escapeHtml(v) {
    return String(v == null ? '' : v).replace(/[&<>"'`]/g, c => HTML_ESCAPE[c]);
  }
  /** Удаляет управляющие символы (кроме \n, \r, \t) и \u0000. */
  function stripControl(v) {
    return String(v == null ? '' : v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  }
  /** Обрезает строку до max символов (не байт), не ломая суррогатные пары. */
  function truncate(v, max) {
    const s = String(v == null ? '' : v);
    if (s.length <= max) return s;
    let out = s.slice(0, max);
    const last = out.charCodeAt(out.length - 1);
    if (last >= 0xD800 && last <= 0xDBFF) out = out.slice(0, -1);
    return out;
  }
  /**
   * Санитизация пользовательского текста: снимает управляющие символы,
   * обрезает по длине, затем экранирует HTML-спецсимволы.
   * Используется при СОХРАНЕНИИ, чтобы stored XSS был невозможен даже при innerHTML на фронте.
   */
  function sanitize(v, max) {
    return escapeHtml(truncate(stripControl(v), max));
  }
  /** Санитизация без экранирования — для полей, которые фронт кладёт в textContent. */
  function cleanText(v, max) {
    return truncate(stripControl(v), max);
  }
  const clamp = (v, max) => cleanText(v, max);
  const isColor = c => /^#[0-9a-f]{6}$/i.test(String(c || ''));
  /** Разрешены только http/https. Никаких javascript:, data:, vbscript:. */
  const isUrl = s => {
    try {
      const x = new URL(String(s || '').trim());
      return x.protocol === 'https:' || x.protocol === 'http:';
    } catch { return false; }
  };
  const isLink = s => /^#\//.test(String(s || '')) || isUrl(s);
  const VIDEO_HOSTS = ['youtube.com', 'youtu.be', 'youtube-nocookie.com', 'vk.com', 'vkvideo.ru', 'rutube.ru', 'tiktok.com', 'twitch.tv', 'dzen.ru', 'ok.ru'];
  const isMediaUrl = s => {
    try {
      const x = new URL(String(s || '').trim());
      const host = x.hostname.toLowerCase().replace(/^www\./, '');
      const supportedHost = VIDEO_HOSTS.some(domain => host === domain || host.endsWith('.' + domain));
      const directVideo = /\.(mp4|webm|mov|m3u8)$/i.test(x.pathname);
      return x.protocol === 'https:' && !x.username && !x.password && (supportedHost || directVideo);
    } catch { return false; }
  };
  /** Проверка Discord ID: 15–22 цифры. */
  const isDiscordId = s => /^\d{15,22}$/.test(String(s || ''));

  /** Роли, которым доступен режим технических работ. */
  const MAINT_ROLES = ['owner', 'webdev'];
  const WEBDEV_ROLE = { id: 'webdev', name: 'Web Developer', emoji: '💻', color: '#22d3ee', rank: 85, perms: ['close', 'pin', 'prefix', 'delete', 'staffPost', 'users', 'settings', 'notify', 'mediaReview'] };
  const DEFAULT_SITE = { maintenance: false, maintenanceMsg: '', maintenanceSince: null, maintenanceBy: '', ny2027Active: false, ny2027StartedAt: null, ny2027By: '', discordUrl: 'https://discord.gg/ZqnjHgFE4A', telegramUrl: 'https://t.me/PodolskRolePlay' };
  const OLD_DISCORD = 'https://discord.gg/9m9kdRJjKe';
  const MAX_ATT = 8;
  const NOTIF_TYPES = ['update', 'news', 'event', 'important', 'info'];
  const MIG = 18;
  const RADIO_HOST_ROLE = { id: 'radiohost', name: 'Ведущий радио', emoji: '🎙️', color: '#bc8cff', rank: 55, perms: [] };
  const MOD_REVIEWER_ROLE = { id: 'mod_reviewer', name: 'Проверяющий', emoji: '📋', color: '#f59e0b', rank: 50, perms: [] };
  const OBZVON_HOST_ROLE = { id: 'obzvon_host', name: 'Проводящий обзвон', emoji: '🎙️', color: '#a855f7', rank: 6, perms: [] };
  const OBZVON_CANDIDATE_ROLE = { id: 'obzvon_candidate', name: 'Обзваниваемый', emoji: '🦕', color: '#22d3ee', rank: 5, perms: [] };
  const LEADER_RECRUITMENT_SECTION = {
    id: 'leader-recruitment', cat: 'Организации', order: 65, icon: '👑', title: 'Набор на лидера',
    desc: 'Открытый набор руководителей фракций и организаций — темы видны всем участникам',
    staffOnly: false, private: false, defaultPrefixId: '',
    template: '## Информация о наборе\n**Организация:**\n**Должность:**\n**Срок подачи заявок:**\n\n## Требования\n- Возраст:\n- Исправный микрофон:\n- Знание правил проекта и организации:\n- Опыт игры на проекте:\n\n## Как подать заявку\nУкажите, куда и в каком формате отправлять заявку.'
  };
  const LEADERS_SECTION = {
    id: 'leaders', cat: 'Организации', order: 62, icon: '🏅', title: 'Лидеры',
    desc: 'Действующие руководители государственных структур и организаций г. о. Подольск',
    staffOnly: true, private: false, defaultPrefixId: '',
    template: '## Руководитель организации\n**Организация:**\n**Должность:**\n**ФИО / Игровой ник:**\n**Discord для связи:** ``\n\n## Официальные ресурсы\n- Официальный Discord-сервер:\n\n## Приём граждан и вступление\nУкажите, по каким вопросам можно обращаться и как подать заявку в организацию.'
  };
  const LEADER_TOPICS = [
    {
      match: 'старозубов',
      title: '🚓 УМВД по г. о. Подольск — Начальник Старозубов В.В.',
      content: '## Руководство УМВД\n**Должность:** Начальник УМВД по г. о. Подольск\n**Руководитель:** Старозубов В.В.\n**Личный Discord:** `consultantplus.ru`\n\n---\n\n## Официальный Discord-канал УМВД\nПрисоединяйтесь к официальному серверу ведомства для связи с руководством, подачи рапортов и отслеживания новостей службы:\nhttps://discord.gg/RNgxqfuSaj\n\n> По вопросам трудоустройства, переводов и приёма граждан обращайтесь через официальный Discord-канал УМВД или в личные сообщения руководителю.'
    },
    {
      match: 'резникова',
      title: '🏛 Администрация г. о. Подольск — Лидер Резникова А.А.',
      content: '## Руководство Администрации\n**Должность:** Лидер Администрации г. о. Подольск\n**Руководитель:** Резникова А.А.\n**Личный Discord:** `pristlii`\n\n---\n\n## Официальный Discord-канал Администрации\nОфициальный сервер городской администрации для обращений, предложений и взаимодействия с ведомствами:\nhttps://discord.gg/Gsb4q7BGbF\n\n> По вопросам записи на приём, инициатив и межведомственного взаимодействия обращайтесь в официальный Discord-канал Администрации или к руководителю.'
    }
  ];
  const LAUNCH_NOTE = { type: 'update', title: 'Форум обновлён: вложения и уведомления', text: 'К темам и ответам теперь можно прикреплять скриншоты, фото и видео (в том числе вставкой Ctrl+V). Здесь, в колокольчике, будут появляться новости и обновления проекта. Статусы обращений стали заметнее.', link: '' };

  /* ---------- миграция ---------- */
  function migrate(db) {
    if (db._mig >= MIG) return db;
    db.site = Object.assign({}, DEFAULT_SITE, db.site || {});
    if (!db.roles.some(r => r.id === 'webdev')) db.roles.push(JSON.parse(JSON.stringify(WEBDEV_ROLE)));
    if (!db.roles.some(r => r.id === RADIO_HOST_ROLE.id)) db.roles.push(JSON.parse(JSON.stringify(RADIO_HOST_ROLE)));
    if (!db.roles.some(r => r.id === MOD_REVIEWER_ROLE.id)) db.roles.push(JSON.parse(JSON.stringify(MOD_REVIEWER_ROLE)));
    if (!db.roles.some(r => r.id === OBZVON_HOST_ROLE.id)) db.roles.push(JSON.parse(JSON.stringify(OBZVON_HOST_ROLE)));
    if (!db.roles.some(r => r.id === OBZVON_CANDIDATE_ROLE.id)) db.roles.push(JSON.parse(JSON.stringify(OBZVON_CANDIDATE_ROLE)));
    const wd = db.roles.find(r => r.id === 'webdev');
    if (wd && !(wd.perms || []).includes('notify')) wd.perms = (wd.perms || []).concat('notify');
    if (wd && !(wd.perms || []).includes('mediaReview')) wd.perms = (wd.perms || []).concat('mediaReview');
    const admin = db.roles.find(r => r.id === 'admin');
    if (admin && !(admin.perms || []).includes('mediaReview')) admin.perms = (admin.perms || []).concat('mediaReview');
    db.sections = (db.sections || []).filter(s => s.id !== 'apps' && !/заявки на модерацию|набор в модерацию/i.test(String(s.title || '')));
    if (!db.sections.some(section => section.id === LEADER_RECRUITMENT_SECTION.id)) {
      db.sections.push(JSON.parse(JSON.stringify(LEADER_RECRUITMENT_SECTION)));
    }
    let leadersSection = db.sections.find(s => s.id === LEADERS_SECTION.id || String(s.title || '').trim().toLowerCase() === 'лидеры');
    if (!leadersSection) {
      leadersSection = JSON.parse(JSON.stringify(LEADERS_SECTION));
      db.sections.push(leadersSection);
    }
    db.topics = db.topics || [];
    db.posts = db.posts || [];
    const nowLeaders = Date.now();
    LEADER_TOPICS.forEach((lt, idx) => {
      const exists = db.topics.some(t => t.sectionId === leadersSection.id && String(t.title || '').toLowerCase().includes(lt.match));
      if (!exists) {
        const tid = 't' + (db.seq = (db.seq || 1000) + 1);
        const pid = 'p' + (db.seq = (db.seq || 1000) + 1);
        const ts = nowLeaders - (LEADER_TOPICS.length - idx) * 1000;
        db.topics.push({ id: tid, sectionId: leadersSection.id, title: lt.title, authorId: '0', createdAt: ts, pinned: false, locked: false, views: 0, prefixId: '', postCount: 1, lastPostAt: ts, lastAuthorId: '0' });
        db.posts.push({ id: pid, topicId: tid, authorId: '0', content: lt.content, createdAt: ts, editedAt: null });
      }
    });
    if (!db.mediaSubmissions) db.mediaSubmissions = [];
    if (!Array.isArray(db.supportTickets)) db.supportTickets = [];
    if (!Array.isArray(db.punishments)) db.punishments = [];
    if (!Array.isArray(db.gameCommands)) db.gameCommands = [];
    if (!Array.isArray(db.radioTracks)) db.radioTracks = [];
    if (!Array.isArray(db.radioRequests)) db.radioRequests = [];
    db.radioRequests.forEach(request => { if (request.status === 'pending') request.status = 'approved'; });
    if (!Array.isArray(db.radioHistory)) db.radioHistory = [];
    if (!Array.isArray(db.radioReports)) db.radioReports = [];
    if (!Array.isArray(db.radioSchedule)) db.radioSchedule = [];
    if (!Array.isArray(db.obzvonSessions)) db.obzvonSessions = [];
    if (!Array.isArray(db.modApplications)) db.modApplications = [];
    if (!db.radioAnnouncement || typeof db.radioAnnouncement !== 'object') db.radioAnnouncement = null;
    if (!db.radioSettings || typeof db.radioSettings !== 'object' || Array.isArray(db.radioSettings)) db.radioSettings = {};
    const radioVolume = Number(db.radioSettings.volume);
    db.radioSettings.volume = Number.isFinite(radioVolume) ? Math.min(1, Math.max(0, radioVolume)) : 0.7;
    if (!db.radioSettings.mood) db.radioSettings.mood = 'auto';
    if (!db.files) db.files = {};
    if (!db.notifications) {
      const now = Date.now();
      db.notifications = [Object.assign({ id: 'n' + (db.seq = (db.seq || 1000) + 1), createdAt: now, authorId: '0' }, LAUNCH_NOTE)];
      Object.values(db.users || {}).forEach(u => { if (!u.notifSeenAt) u.notifSeenAt = now - 1000; });
    }
    if (!db.site.discordUrl || db.site.discordUrl === OLD_DISCORD) db.site.discordUrl = DEFAULT_SITE.discordUrl;
    if (!db.site.telegramUrl) db.site.telegramUrl = DEFAULT_SITE.telegramUrl;
    if (!db.discordRoleMap || typeof db.discordRoleMap !== 'object' || Array.isArray(db.discordRoleMap)) db.discordRoleMap = {};
    db._mig = MIG;
    return db;
  }

  /* ---------- начальные данные ---------- */
  function seed(opts) {
    opts = opts || {};
    const t = Date.now(), H = 3600e3;
    const db = {
      v: 1, _mig: MIG, seq: 1000, users: {}, sessions: {}, topics: [], posts: [], files: {}, notifications: [], mediaSubmissions: [], supportTickets: [], punishments: [], gameCommands: [], radioTracks: [], radioRequests: [], radioHistory: [], radioReports: [], radioSchedule: [], obzvonSessions: [], modApplications: [], radioAnnouncement: null, radioSettings: { volume: 0.7, mood: 'auto' }, discordRoleMap: {},
      site: Object.assign({}, DEFAULT_SITE),
      roles: [
        { id: 'owner', name: 'Владелец', emoji: '👑', color: '#d4af37', rank: 100, perms: ALL.slice(), locked: true },
        JSON.parse(JSON.stringify(WEBDEV_ROLE)),
        { id: 'admin', name: 'Администратор', emoji: '🛡️', color: '#f85149', rank: 80, perms: ['close', 'pin', 'prefix', 'delete', 'staffPost', 'users', 'mediaReview'] },
        { id: 'moderator', name: 'Модератор', emoji: '⚔️', color: '#4a9eff', rank: 60, perms: ['close', 'pin', 'prefix', 'delete', 'staffPost'] },
        JSON.parse(JSON.stringify(RADIO_HOST_ROLE)),
        JSON.parse(JSON.stringify(MOD_REVIEWER_ROLE)),
        { id: 'helper', name: 'Хелпер', emoji: '✨', color: '#3fb950', rank: 40, perms: ['close', 'prefix'] },
        { id: 'leader', name: 'Лидер', emoji: '🏅', color: '#bc8cff', rank: 30, perms: [] },
        { id: 'media', name: 'Создатель медиа', emoji: '🎥', color: '#ff7ab8', rank: 20, perms: [] },
        { id: 'player', name: 'Игрок', emoji: '🎮', color: '#8b98a8', rank: 10, perms: [] },
        JSON.parse(JSON.stringify(OBZVON_HOST_ROLE)),
        JSON.parse(JSON.stringify(OBZVON_CANDIDATE_ROLE))
      ],
      prefixes: [
        { id: 'question', name: 'Вопрос', color: '#4a9eff', staffOnly: false },
        { id: 'idea', name: 'Предложение', color: '#3fb950', staffOnly: false },
        { id: 'complaint', name: 'Жалоба', color: '#f0883e', staffOnly: false },
        { id: 'review', name: 'На рассмотрении', color: '#d29922', staffOnly: true },
        { id: 'approved', name: 'Одобрено', color: '#2ea043', staffOnly: true },
        { id: 'denied', name: 'Отказано', color: '#f85149', staffOnly: true },
        { id: 'resolved', name: 'Решено', color: '#2ea8a0', staffOnly: true },
        { id: 'important', name: 'Важно', color: '#ff7b72', staffOnly: true }
      ],
      sections: [
        { id: 'news', cat: 'Новости сервера', order: 10, icon: '📣', title: 'Объявления', desc: 'Важные новости Podolsk RP, планы команды и события, которые нельзя пропустить', staffOnly: true, private: false, template: '', defaultPrefixId: '' },
        { id: 'rules', cat: 'Новости сервера', order: 20, icon: '📜', title: 'Изменения правил', desc: 'Что изменилось в правилах, почему это важно и с какого момента действует', staffOnly: true, private: false, template: '', defaultPrefixId: '' },
        { id: 'talk', cat: 'Игровой мир', order: 30, icon: '💬', title: 'Общение игроков', desc: 'Знакомьтесь, собирайте компанию, делитесь историями и обсуждайте жизнь проекта', staffOnly: false, private: false, template: '', defaultPrefixId: '' },
        { id: 'bio', cat: 'Игровой мир', order: 34, icon: '🪪', title: 'RP-биографии', desc: 'Истории персонажей: прошлое, характер, цели и место в жизни города', staffOnly: false, private: false, defaultPrefixId: '',
          template: 'Имя и фамилия персонажа:\nВозраст:\nМесто рождения:\nХарактер:\nБиография:' },
        { id: 'events', cat: 'Игровой мир', order: 38, icon: '🎬', title: 'События и сюжеты', desc: 'Сюжетные линии и ролевые события', staffOnly: false, private: false, template: '', defaultPrefixId: '' },
        { id: 'ideas', cat: 'Игровой мир', order: 46, icon: '💡', title: 'Предложения', desc: 'Идеи по развитию проекта', staffOnly: false, private: false, template: '', defaultPrefixId: 'idea' },
        { id: 'help', cat: 'Игровой мир', order: 50, icon: '❓', title: 'Вопросы и помощь', desc: 'Не получается разобраться — спросите здесь', staffOnly: false, private: false, template: '', defaultPrefixId: 'question' },
        { id: 'gov', cat: 'Организации', order: 60, icon: '🏛', title: 'Государственные структуры', desc: 'Набор, отчёты и объявления фракций', staffOnly: false, private: false, template: '', defaultPrefixId: '' },
        JSON.parse(JSON.stringify(LEADERS_SECTION)),
        JSON.parse(JSON.stringify(LEADER_RECRUITMENT_SECTION)),
        { id: 'biz', cat: 'Организации', order: 70, icon: '🏪', title: 'Бизнес и сообщества', desc: 'Магазины, СТО, клубы и банды', staffOnly: false, private: false, template: '', defaultPrefixId: '' },
        { id: 'media', cat: 'Организации', order: 80, icon: '📷', title: 'Медиа и контент', desc: 'Видео, стримы и скриншоты с проекта', staffOnly: false, private: false, template: '', defaultPrefixId: '' },
        { id: 'rep', cat: 'Обращения', order: 90, icon: '🚨', title: 'Жалобы на игроков', desc: 'Нарушения правил со стороны игроков. Видит только автор и команда проекта', staffOnly: false, private: true, defaultPrefixId: 'review',
          template: 'Ваш игровой ник:\nНик нарушителя:\nДата и время нарушения (МСК):\nПункт правил (например, 1.2):\nЧто произошло:\nДоказательства (ссылка на видео или скриншоты):' },
        { id: 'repadm', cat: 'Обращения', order: 100, icon: '🛡', title: 'Жалобы на администрацию', desc: 'Несогласны с действиями администратора. Видит только автор и команда проекта', staffOnly: false, private: true, defaultPrefixId: 'review',
          template: 'Ваш игровой ник:\nНик администратора:\nДата и время (МСК):\nЧто произошло:\nДоказательства (ссылка на видео или скриншоты):' },
        { id: 'appeal', cat: 'Обращения', order: 110, icon: '⚖', title: 'Обжалование наказаний', desc: 'Несогласны с наказанием — напишите здесь', staffOnly: false, private: true, defaultPrefixId: 'review',
          template: 'Ваш игровой ник:\nВыданное наказание и срок:\nАдминистратор, выдавший наказание:\nДата наказания:\nПочему не согласны:\nДоказательства:' }
      ]
    };
    db.notifications.push(Object.assign({ id: 'n' + (db.seq++), createdAt: t - H, authorId: '0' }, LAUNCH_NOTE));
    db.users['0'] = { id: '0', username: 'podolsk', displayName: 'Администрация', avatar: null, roleId: 'owner', system: true, createdAt: t };
    const mk = (sectionId, title, content, extra) => {
      const id = 't' + (db.seq++);
      db.topics.push(Object.assign({ id, sectionId, title, authorId: '0', createdAt: t - 2 * H, pinned: false, locked: false, views: 0, prefixId: '', postCount: 1, lastPostAt: t - 2 * H, lastAuthorId: '0' }, extra || {}));
      db.posts.push({ id: 'p' + (db.seq++), topicId: id, authorId: '0', content, createdAt: t - 2 * H, editedAt: null });
    };
    mk('news', 'Добро пожаловать в Podolsk RP — начни свою историю', 'Рады видеть тебя на форуме Podolsk RP! Здесь рождаются игровые истории, собираются команды, обсуждаются события и публикуются важные новости проекта.\n\nС чего начать: загляни в правила, представься в игровом разделе и найди тех, с кем захочется разделить свою историю.\n\nОфициальные объявления публикует команда проекта. По личным обращениям используй профильные разделы — их содержимое доступно автору и администрации.', { pinned: true, prefixId: 'important' });
    mk('rules', 'Важное обновление правил — ознакомьтесь с актуальной редакцией', 'Мы обновили формулировки и уточнили отдельные положения правил. Перед следующей игровой сессией загляните на страницу «Правила» и проверьте актуальную редакцию.\n\nЕсли заметили противоречие или хотите уточнить пункт — задайте вопрос в соответствующем разделе форума.', { pinned: true });
    LEADER_TOPICS.forEach((lt, idx) => mk(LEADERS_SECTION.id, lt.title, lt.content, { createdAt: t - (2 - idx * 0.1) * H, lastPostAt: t - (2 - idx * 0.1) * H }));
    if (opts.demo) {
      const demo = [['owner', 'Владелец'], ['webdev', 'Web Developer'], ['admin', 'Администратор'], ['moderator', 'Модератор'], ['radiohost', 'Ведущий радио'], ['mod_reviewer', 'Проверяющий'], ['helper', 'Хелпер'], ['leader', 'Лидер'], ['media', 'Создатель медиа'], ['player', 'Игрок'], ['obzvon_host', 'Проводящий обзвон'], ['obzvon_candidate', 'Обзваниваемый']];
      demo.forEach(([r, n]) => { db.users['demo-' + r] = { id: 'demo-' + r, username: 'demo_' + r, displayName: n + ' (демо)', avatar: null, roleId: r, createdAt: t - 5 * 24 * H }; });
    }
    return db;
  }

  /* ---------- вспомогательное ---------- */
  const roleOf = (db, id) => db.roles.find(r => r.id === id) || db.roles.find(r => r.id === DEFAULT_ROLE);
  const manualRoleIdsOf = (db, u) => {
    const extras = Array.isArray(u.extraRoles) ? u.extraRoles : [];
    const ids = [...new Set([roleOf(db, u.roleId).id, ...extras])]
      .filter(id => db.roles.some(r => r.id === id));
    return ids.length > 1 ? ids.filter(id => id !== DEFAULT_ROLE) : ids;
  };
  const discordRoleIdsOf = (db, u) => [...new Set(Array.isArray(u.discordRoleIds) ? u.discordRoleIds : [])]
    .filter(id => id !== OWNER && db.roles.some(r => r.id === id));
  const roleIdsOf = (db, u) => {
    const ids = [...new Set(manualRoleIdsOf(db, u).concat(discordRoleIdsOf(db, u)))];
    return ids.length > 1 ? ids.filter(id => id !== DEFAULT_ROLE) : ids;
  };
  function rolesOf(db, u) {
    return roleIdsOf(db, u).map(id => db.roles.find(r => r.id === id)).filter(Boolean).sort((a, b) => b.rank - a.rank);
  }
  const highestRole = (db, u) => rolesOf(db, u)[0] || roleOf(db, DEFAULT_ROLE);
  function setRoles(u, ids, db) {
    const list = [...new Set(ids)].map(id => db.roles.find(r => r.id === id)).filter(Boolean).sort((a, b) => b.rank - a.rank);
    const clean = list.length > 1 ? list.filter(r => r.id !== DEFAULT_ROLE) : list;
    u.roleId = clean.length ? clean[0].id : DEFAULT_ROLE;
    u.extraRoles = clean.slice(1).map(r => r.id);
  }
  const permsOf = (db, u) => {
    if (!u) return [];
    const rs = rolesOf(db, u);
    if (rs.some(r => r.id === OWNER)) return ALL.slice();
    return ALL.filter(p => rs.some(r => (r.perms || []).includes(p)));
  };
  const can = (db, u, p) => !!u && !u.banned && permsOf(db, u).includes(p);
  const isStaffRole = r => r.id === OWNER || r.id === RADIO_HOST_ROLE.id || r.perms.some(p => STAFF_PERMS.includes(p));
  const isStaffUser = (db, u) => !!u && rolesOf(db, u).some(isStaffRole);
  const pubRole = r => ({ id: r.id, name: r.name, emoji: r.emoji || '', color: r.color, color2: r.color2 || '', anim: !!r.anim, rank: r.rank });
  function styleOf(db, u) {
    if (u.nameColor) return { c: u.nameColor, c2: u.nameColor2 || '', anim: !!(u.nameColor2 && u.nameAnim) };
    const r = highestRole(db, u);
    if (r.id === DEFAULT_ROLE) return null;
    return { c: r.color, c2: r.color2 || '', anim: !!(r.color2 && r.anim) };
  }
  const discordOf = u => ({ deco: u.dDeco || null, banner: u.dBanner || null, bannerColor: u.dAccent || '', badges: u.dBadges || [], nitro: !!u.dNitro, gtag: u.dTag || null, syncedAt: u.dSyncedAt || null });
  const pubPrefix = p => p ? { id: p.id, name: p.name, color: p.color, staffOnly: !!p.staffOnly } : null;
  const prefixOf = (db, id) => pubPrefix(db.prefixes.find(p => p.id === id));
  const nameOf = u => u.forumName || u.displayName || u.username || u.id;
  const canMaint = (db, u) => !!u && !u.banned && roleIdsOf(db, u).some(id => MAINT_ROLES.includes(id));
  const canManageRadio = (db, u) => !!u && !u.banned && roleIdsOf(db, u).includes('webdev');
  const canHostRadio = (db, u) => canManageRadio(db, u) || !!u && !u.banned && roleIdsOf(db, u).includes(RADIO_HOST_ROLE.id);
  const isObzvonHost = (db, u) => !!u && !u.banned && roleIdsOf(db, u).includes(OBZVON_HOST_ROLE.id);
  const isObzvonCandidate = (db, u) => !!u && !u.banned && roleIdsOf(db, u).includes(OBZVON_CANDIDATE_ROLE.id);
  const canReviewModApps = (db, u) => !!u && !u.banned && roleIdsOf(db, u).some(id => id === MOD_REVIEWER_ROLE.id || id === 'owner' || id === 'webdev' || id === 'admin');
  const canManageModApps = (db, u) => !!u && !u.banned && rolesOf(db, u).some(r =>
    r.id === OWNER || r.id === 'webdev' || r.id === 'head_admin' || r.rank >= 85 ||
    /главн[а-яёa-z]*\s+администратор/i.test(String(r.name || '')) ||
    /веб[-\s]*разработчик|web\s*dev/i.test(String(r.name || ''))
  );

  /** Публичные поля пользователя. Имя экранируется (защита в глубину). */
  function pubUser(db, u) {
    refreshMuteExpiry(u);
    const role = highestRole(db, u);
    const hostObzvon = isObzvonHost(db, u);
    const candObzvon = isObzvonCandidate(db, u);
    return {
      id: u.id,
      name: escapeHtml(nameOf(u)),
      username: escapeHtml(u.username || ''),
      avatar: u.avatar || null,
      style: styleOf(db, u),
      deco: u.dDeco || null,
      gtag: u.dTag || null,
      role: pubRole(role),
      roles: rolesOf(db, u).map(pubRole),
      perms: permsOf(db, u),
      banned: !!u.banned,
      forumMuted: !!u.forumMuted,
      forumMutedUntil: u.forumMutedUntil || null,
      forumMuteReason: escapeHtml(u.forumMuteReason || ''),
      postCount: db.posts.filter(p => p.authorId === u.id).length,
      staff: !u.banned && isStaffUser(db, u),
      canMaintenance: canMaint(db, u),
      canManageRadio: canManageRadio(db, u),
      canHostRadio: canHostRadio(db, u),
      canHostObzvon: hostObzvon,
      isObzvonCandidate: candObzvon,
      canAccessObzvon: hostObzvon || candObzvon,
      canReviewModApps: canReviewModApps(db, u),
      canManageModApps: canManageModApps(db, u)
    };
  }
  const pubSite = db => ({ maintenance: !!db.site.maintenance, maintenanceMsg: escapeHtml(db.site.maintenanceMsg || ''), maintenanceSince: db.site.maintenanceSince || null, ny2027Active: !!db.site.ny2027Active, ny2027StartedAt: db.site.ny2027StartedAt || null, modApplicationsOpen: db.site.modApplicationsOpen !== false, discordUrl: db.site.discordUrl || '', telegramUrl: db.site.telegramUrl || '' });
  /** Публичные данные участника (краткая карточка). Имя экранируется. */
  function brief(db, id) {
    const u = db.users[id];
    if (!u) { const r = pubRole(roleOf(db, DEFAULT_ROLE)); return { id, name: 'Удалённый аккаунт', avatar: null, role: r, roles: [r] }; }
    return { id: u.id, name: escapeHtml(nameOf(u)), avatar: u.avatar || null, role: pubRole(highestRole(db, u)), roles: rolesOf(db, u).map(pubRole),
      style: styleOf(db, u), deco: u.dDeco || null, gtag: u.dTag || null };
  }
  const secOf = (db, id) => db.sections.find(s => s.id === id);
  const staffView = (db, me) => can(db, me, 'close') || can(db, me, 'delete');
  const canSee = (db, me, t) => { const s = secOf(db, t.sectionId); if (!s) return false; if (!s.private) return true; return !!me && (t.authorId === me.id || staffView(db, me)); };
  const canCreate = (db, me, s) => !!me && !me.banned && (!s.staffOnly || can(db, me, 'staffPost'));
  const nextId = (db, p) => p + (db.seq++);

  /* ---------- вложения ---------- */
  const pubFile = f => ({ id: f.id, kind: f.kind, mime: f.mime, name: escapeHtml(f.name), size: f.size });
  const filesOfPost = (db, x) => (x.attachments || []).map(id => db.files && db.files[id]).filter(f => f && !f.dead).map(pubFile);
  function pickFiles(db, me, ids) {
    if (ids == null) return [];
    need(Array.isArray(ids) && ids.length <= MAX_ATT, 400, 'Слишком много вложений (максимум ' + MAX_ATT + ')');
    return [...new Set(ids.map(String))].map(id => {
      const f = db.files && db.files[id];
      need(f && !f.dead && !f.postId && f.userId === me.id, 400, 'Вложение не найдено — загрузите файл заново');
      return f;
    });
  }
  function attachFiles(files, post, topic) { files.forEach(f => { f.postId = post.id; f.topicId = topic.id; }); post.attachments = files.map(f => f.id); }
  function uploadGate(db, me) {
    need(me, 401, 'Войдите через Discord, чтобы прикреплять файлы');
    need(!me.banned, 403, 'Доступ к форуму для вашего аккаунта ограничен');
    need(!db.site.maintenance || isStaffUser(db, me), 503, 'На форуме идут технические работы');
    const pending = Object.values(db.files || {}).filter(f => f.userId === me.id && !f.postId && !f.mediaSubmissionId && !f.dead).length;
    need(pending < 24, 429, 'Слишком много неотправленных файлов. Отправьте сообщение или подождите');
  }
  function addFile(db, me, f) {
    db.files = db.files || {};
    const safeName = sanitize(f.name, 80).replace(/[\/\\]/g, '_') || 'file';
    db.files[f.id] = { id: f.id, userId: me.id, kind: f.kind, mime: f.mime, size: f.size, name: safeName, createdAt: Date.now(), postId: null, topicId: null };
    return pubFile(db.files[f.id]);
  }
  function fileAccess(db, me, id) {
    const f = db.files && db.files[id];
    need(f && !f.dead, 404, 'Не найдено');
    need(!db.site.maintenance || (me && !me.banned && isStaffUser(db, me)), 503, 'Технические работы');
    if (f.topicId) {
      const t = db.topics.find(x => x.id === f.topicId);
      need(t && canSee(db, me, t), 404, 'Не найдено');
      const s = secOf(db, t.sectionId);
      return { file: f, private: !!(s && s.private) };
    }
    if (f.mediaSubmissionId) {
      const submission = (db.mediaSubmissions || []).find(x => x.id === f.mediaSubmissionId);
      need(submission && me && (submission.userId === me.id || can(db, me, 'mediaReview')), 404, 'Не найдено');
      return { file: f, private: true };
    }
    need(me && (f.userId === me.id || staffView(db, me)), 404, 'Не найдено');
    return { file: f, private: true };
  }
  function gcFiles(db) {
    const files = db.files || {}, ids = Object.keys(files);
    if (!ids.length) return [];
    const now = Date.now(), live = new Set();
    db.posts.forEach(p => { if (p.attachments && p.attachments.length) live.add(p.id); });
    const liveMedia = new Set((db.mediaSubmissions || []).filter(s => s.status === 'pending' || (s.status === 'approved' && s.deliveryStatus !== 'sent')).map(s => s.fileId));
    const gone = ids.filter(id => {
      const f = files[id];
      if (f.dead) return true;
      if (f.postId) return !live.has(f.postId);
      if (f.mediaSubmissionId) return !liveMedia.has(id) && now - f.createdAt > 30 * 864e5;
      return now - f.createdAt > 6 * 3600e3;
    });
    gone.forEach(id => { delete files[id]; });
    return gone;
  }

  /* ---------- уведомления ---------- */
  const pubNote = (db, n) => {
    const a = db.users[n.authorId];
    return {
      id: n.id,
      type: n.type,
      title: escapeHtml(n.title),
      text: escapeHtml(n.text || ''),
      link: isLink(n.link) ? n.link : '',
      createdAt: n.createdAt,
      restartAt: n.restartAt || null,
      author: a ? escapeHtml(nameOf(a)) : 'Администрация'
    };
  };
  function notifyUser(db, userId, type, title, text, link) {
    const recipient = db.users[userId];
    if (!recipient || recipient.system || recipient.pending || recipient.banned) return;
    const safeLink = isLink(link) ? clamp(link, 300) : '';
    const n = {
      id: nextId(db, 'n'),
      type: NOTIF_TYPES.includes(type) ? type : 'info',
      title: sanitize(title, 80),
      text: sanitize(text, 500),
      link: safeLink,
      createdAt: Date.now(),
      authorId: '0',
      targetUserId: userId
    };
    db.notifications = db.notifications || [];
    db.notifications.push(n);
    if (db.notifications.length > 100) db.notifications = db.notifications.slice(-100);
  }
  const MENTION_COOLDOWN_MS = 60 * 60 * 1000;
  const MENTION_MAX_REGULAR = 2;
  function extractMentionTokens(rawText) {
    const tokens = [];
    const src = String(rawText || '');
    const re = /(?:^|[\s(\[«"'.,:;!?])@([a-zA-Zа-яА-ЯёЁ0-9_.-]{2,32})/g;
    let m;
    while ((m = re.exec(src)) !== null) {
      const tok = m[1].replace(/[.,:;!?]+$/, '').toLowerCase();
      if (tok && !tokens.includes(tok)) tokens.push(tok);
    }
    return tokens;
  }
  function findUserByMentionToken(db, token) {
    if (!token) return null;
    const users = Object.values(db.users || {});
    return users.find(u => {
      if (!u || u.system || u.banned) return false;
      const candidates = [u.id, u.username, u.displayName, u.forumName, u.robloxNick]
        .filter(Boolean).map(v => String(v).trim().toLowerCase());
      return candidates.includes(token);
    }) || null;
  }
  function processMentions(db, me, opts) {
    const content = String(opts && opts.content || '');
    const prevContent = String(opts && opts.prevContent || '');
    const topic = opts && opts.topic;
    if (!me || !topic) return { mentionDispatch: null, mentionInfo: null };
    const prevTokens = prevContent ? new Set(extractMentionTokens(prevContent)) : new Set();
    const tokens = extractMentionTokens(content).filter(t => !prevTokens.has(t));
    if (!tokens.length) return { mentionDispatch: null, mentionInfo: null };
    const matched = [];
    const seenIds = new Set();
    for (const tok of tokens) {
      const u = findUserByMentionToken(db, tok);
      if (!u || u.id === me.id || seenIds.has(u.id)) continue;
      if (!canSee(db, u, topic)) continue;
      seenIds.add(u.id);
      matched.push(u);
    }
    if (!matched.length) return { mentionDispatch: null, mentionInfo: null };
    const now = Date.now();
    const isAdmin = isStaffUser(db, me);
    if (!isAdmin) {
      const lastAt = Number(me.lastMentionAt || 0);
      if (lastAt && (now - lastAt) < MENTION_COOLDOWN_MS) {
        const retryAfterMin = Math.max(1, Math.ceil((MENTION_COOLDOWN_MS - (now - lastAt)) / 60000));
        return { mentionDispatch: null, mentionInfo: { skippedCooldown: true, retryAfterMin, sentCount: 0 } };
      }
    }
    const targets = isAdmin ? matched : matched.slice(0, MENTION_MAX_REGULAR);
    const limitedCount = isAdmin ? 0 : Math.max(0, matched.length - MENTION_MAX_REGULAR);
    if (!isAdmin) me.lastMentionAt = now;
    for (const u of targets) {
      notifyUser(db, u.id, 'info', 'Вас упомянули на форуме', `${nameOf(me)} упомянул(а) вас в теме «${topic.title}».`, '#/topic/' + topic.id);
    }
    const mentionDispatch = {
      topicId: topic.id,
      topicTitle: topic.title,
      authorName: nameOf(me),
      authorId: me.id,
      snippet: content.replace(/\s+/g, ' ').trim().slice(0, 220),
      targets: targets.map(u => ({
        id: u.id,
        name: nameOf(u),
        isDiscordId: /^\d{15,22}$/.test(String(u.id || ''))
      }))
    };
    const mentionInfo = { sentCount: targets.length, limitedCount, skippedCooldown: false };
    return { mentionDispatch, mentionInfo };
  }
  function createSystemNotification(db, title, message) {
    const noticeTitle = text(title, 'Заголовок', 3, 80);
    const noticeText = sanitize(message, 500);
    if (String(message || '').trim().length > 500) throw new HttpError(400, 'Текст: максимум 500 симв.');
    db.notifications = db.notifications || [];
    const n = { id: nextId(db, 'n'), type: 'important', title: noticeTitle, text: noticeText, link: '', createdAt: Date.now(), authorId: '0' };
    db.notifications.push(n);
    if (db.notifications.length > 100) db.notifications = db.notifications.slice(-100);
    return n;
  }
  function syncDiscordRoles(db, userId, ids, managedForumIds = []) {
    const user = db.users[userId];
    if (!user || user.system || user.pending) return false;
    const next = [...new Set((Array.isArray(ids) ? ids : []).map(String))]
      .filter(id => id !== OWNER && db.roles.some(role => role.id === id)).sort();
    const managed = new Set((Array.isArray(managedForumIds) ? managedForumIds : []).map(String));
    const currentManual = manualRoleIdsOf(db, user);
    const nextManual = managed.size
      ? currentManual.filter(r => !managed.has(r) || next.includes(r))
      : currentManual;
    const previous = [...new Set(Array.isArray(user.discordRoleIds) ? user.discordRoleIds : [])].sort();
    const manualChanged = nextManual.slice().sort().join(',') !== currentManual.slice().sort().join(',');
    if (previous.join(',') === next.join(',') && !manualChanged) return false;
    const before = roleIdsOf(db, user).slice().sort().join(',');
    user.discordRoleIds = next;
    if (manualChanged) setRoles(user, nextManual, db);
    const after = roleIdsOf(db, user).slice().sort().join(',');
    if (before !== after) {
      const names = rolesOf(db, user).map(role => role.name).join(', ') || 'без дополнительных ролей';
      notifyUser(db, userId, 'role_changed', 'Роли обновлены из Discord', `Актуальные роли: ${names}.`, '#/player/' + userId);
    }
    return true;
  }
  const pubMedia = (db, s) => {
    const f = db.files && db.files[s.fileId];
    const author = db.users[s.userId];
    return {
      id: s.id,
      title: escapeHtml(s.title),
      author: escapeHtml(s.author),
      type: escapeHtml(s.type),
      org: escapeHtml(s.org || ''),
      description: escapeHtml(s.description || ''),
      url: isMediaUrl(s.url) ? s.url : '',
      file: f && !f.dead ? pubFile(f) : null,
      fileUrl: f && !f.dead ? '/files/' + f.id : '',
      userId: s.userId,
      username: author ? escapeHtml(nameOf(author)) : 'Удалённый аккаунт',
      status: s.status,
      reason: escapeHtml(s.reason || ''),
      createdAt: s.createdAt,
      reviewedAt: s.reviewedAt || null,
      reviewer: s.reviewerId && db.users[s.reviewerId] ? escapeHtml(nameOf(db.users[s.reviewerId])) : '',
      deliveryStatus: s.deliveryStatus || '',
      discordMessageId: s.discordMessageId || ''
    };
  };
  const pubRadioTrack = (db, track) => {
    const uploader = db.users[track.uploaderId];
    return {
      id: track.id,
      title: escapeHtml(track.title),
      artist: escapeHtml(track.artist || ''),
      fileUrl: track.fileId ? '/radio-files/' + track.fileId : '',
      coverUrl: track.coverFileId ? '/radio-covers/' + track.coverFileId : '',
      mime: track.mime,
      size: track.size,
      durationMs: track.durationMs || 0,
      uploadedAt: track.uploadedAt,
      uploader: uploader ? escapeHtml(nameOf(uploader)) : 'Удалённый аккаунт',
      winterVibe: !!track.winterVibe
    };
  };
  const pubRadioSubmission = (db, track) => {
    const reviewer = track.reviewerId && db.users[track.reviewerId];
    return Object.assign(pubRadioTrack(db, track), {
      status: track.status || 'approved',
      reason: escapeHtml(track.reviewReason || ''),
      reviewedAt: track.reviewedAt || null,
      reviewer: reviewer ? escapeHtml(nameOf(reviewer)) : ''
    });
  };
  const pubRadioRequest = (db, request) => {
    const user = db.users[request.userId];
    return {
      id: request.id,
      trackId: request.trackId,
      trackTitle: escapeHtml(request.trackTitle),
      artist: escapeHtml(request.artist || ''),
      userId: request.userId,
      username: user ? escapeHtml(nameOf(user)) : 'Удалённый аккаунт',
      status: request.status,
      createdAt: request.createdAt,
      reviewedAt: request.reviewedAt || null,
      playedAt: request.playedAt || null
    };
  };
  const pubRadioGreeting = (db, g) => {
    const user = db.users[g.userId];
    return {
      id: g.id,
      userId: g.userId,
      authorName: user ? escapeHtml(nameOf(user)) : escapeHtml(g.authorName || 'Игрок'),
      to: escapeHtml(g.to || ''),
      text: escapeHtml(g.text || ''),
      status: g.status || 'pending',
      createdAt: g.createdAt,
      reviewedAt: g.reviewedAt || null
    };
  };
  const pubRadioReport = (db, report) => {
    const user = db.users[report.userId];
    const track = (db.radioTracks || []).find(item => item.id === report.trackId);
    return {
      id: report.id,
      trackId: report.trackId,
      trackTitle: escapeHtml(track ? track.title : report.trackTitle),
      username: user ? escapeHtml(nameOf(user)) : 'Удалённый аккаунт',
      issue: report.issue,
      details: escapeHtml(report.details || ''),
      status: report.status,
      createdAt: report.createdAt,
      resolvedAt: report.resolvedAt || null
    };
  };

  function recalc(db, t) {
    const ps = db.posts.filter(p => p.topicId === t.id);
    t.postCount = ps.length;
    const last = ps[ps.length - 1];
    t.lastPostAt = last ? last.createdAt : t.createdAt;
    t.lastAuthorId = last ? last.authorId : t.authorId;
  }
  function topicRow(db, t) {
    const s = secOf(db, t.sectionId);
    return {
      id: t.id,
      title: escapeHtml(t.title),
      sectionId: t.sectionId,
      sectionTitle: s ? escapeHtml(s.title) : '',
      author: brief(db, t.authorId),
      createdAt: t.createdAt,
      replies: Math.max(0, t.postCount - 1),
      views: t.views || 0,
      pinned: !!t.pinned,
      locked: !!t.locked,
      prefix: prefixOf(db, t.prefixId),
      lastAt: t.lastPostAt,
      lastAuthor: brief(db, t.lastAuthorId).name
    };
  }
  const sortTopics = (a, b) => (b.pinned - a.pinned) || (b.lastAt - a.lastAt);
  function sectionObj(db, me, s) {
    return {
      id: s.id,
      cat: escapeHtml(s.cat),
      order: s.order,
      icon: s.icon,
      title: escapeHtml(s.title),
      desc: escapeHtml(s.desc),
      staffOnly: !!s.staffOnly,
      private: !!s.private,
      template: escapeHtml(s.template || ''),
      defaultPrefixId: s.defaultPrefixId || '',
      canCreate: canCreate(db, me, s)
    };
  }
  function refreshBanExpiry(u) {
    if (u && u.banned && u.bannedUntil && Date.now() >= Number(u.bannedUntil)) {
      u.banned = false;
      delete u.bannedUntil;
      delete u.banReason;
    }
    return u;
  }
  function refreshMuteExpiry(u) {
    if (u && u.forumMuted && u.forumMutedUntil && Date.now() >= Number(u.forumMutedUntil)) {
      u.forumMuted = false;
      delete u.forumMutedUntil;
      delete u.forumMuteReason;
    }
    return u;
  }
  function checkWrite(db, me) {
    need(me, 401, 'Войдите через Discord, чтобы писать на форуме');
    refreshBanExpiry(me);
    refreshMuteExpiry(me);
    if (me.banned && me.bannedUntil && me.bannedUntil > Date.now()) {
      const leftMin = Math.max(1, Math.ceil((me.bannedUntil - Date.now()) / 60000));
      const leftTxt = leftMin >= 60 ? `${Math.ceil(leftMin / 60)} ч.` : `${leftMin} мин.`;
      throw new HttpError(403, `${me.banReason || 'Ваш аккаунт временно заблокирован'} (осталось ~${leftTxt})`);
    }
    need(!me.banned, 403, 'Доступ к форуму для вашего аккаунта ограничен');
    if (me.forumMuted && me.forumMutedUntil && me.forumMutedUntil > Date.now()) {
      const leftMin = Math.max(1, Math.ceil((me.forumMutedUntil - Date.now()) / 60000));
      const leftTxt = leftMin >= 60 ? `${Math.ceil(leftMin / 60)} ч.` : `${leftMin} мин.`;
      throw new HttpError(403, `Вам выдан мут на форуме: ${me.forumMuteReason || 'нарушение правил'} (осталось ~${leftTxt})`);
    }
    need(!me.forumMuted, 403, `Вам выдан мут на форуме: ${me.forumMuteReason || 'нарушение правил'}`);
    if (!can(db, me, 'delete')) {
      need(Date.now() - (me.lastWriteAt || 0) > 3000, 429, 'Слишком часто. Подождите пару секунд');
    }
  }
  const wrote = u => { u.lastWriteAt = Date.now(); };
  /**
   * Валидация и санитизация текста.
   * Возвращает экранированную строку; длина проверяется по СЫРОЙ строке (до экранирования).
   */
  function text(v, field, min, max) {
    const raw = stripControl(v);
    if (raw.length > max) throw new HttpError(400, field + ': максимум ' + max + ' симв.');
    const trimmed = raw.trim();
    need(trimmed.length >= min, 400, field + ': минимум ' + min + ' симв.');
    return escapeHtml(trimmed);
  }

  /* ---------- онлайн ---------- */
  const ONLINE_MS = 5 * 60e3;
  const isOnline = u => !!u.lastSeenAt && Date.now() - u.lastSeenAt < ONLINE_MS;
  const realUsers = db => Object.values(db.users).filter(u => !u.system && !u.pending);
  const byRank = db => (a, b) => highestRole(db, b).rank - highestRole(db, a).rank || nameOf(a).localeCompare(nameOf(b), 'ru');
  const teamList = db => realUsers(db).filter(u => !u.banned && isStaffUser(db, u)).sort(byRank(db));
  function hotTopics(db, me, limit) {
    const since = Date.now() - 7 * 864e5, recent = {};
    db.posts.forEach(x => { if (x.createdAt >= since) recent[x.topicId] = (recent[x.topicId] || 0) + 1; });
    return db.topics.filter(t => recent[t.id] && canSee(db, me, t))
      .sort((a, b) => recent[b.id] - recent[a.id] || b.lastPostAt - a.lastPostAt)
      .slice(0, limit).map(t => Object.assign(topicRow(db, t), { recent: recent[t.id] }));
  }

  /* ---------- маршруты ---------- */
  function handle(db, me, method, url, body) {
    body = body || {};
    const parts = String(url).split('?');
    const q = Object.fromEntries(new URLSearchParams(parts[1] || ''));
    migrate(db);
    if (me) refreshBanExpiry(me);
    if (me && !me.banned) me.lastSeenAt = Date.now();
    if (db.site.maintenance && parts[0] !== '/meta' && parts[0] !== '/me') {
      const staff = !!me && !me.banned && isStaffUser(db, me);
      if (!staff) return { status: 503, data: { error: 'На форуме идут технические работы. Пожалуйста, подождите.', maintenance: true } };
    }
    try { return { status: 200, data: route(db, me, method, parts[0], body, q) }; }
    catch (e) { if (e instanceof HttpError) return { status: e.status, data: e.extra ? Object.assign({ error: e.message }, e.extra) : { error: e.message } }; throw e; }
  }

  function route(db, me, method, p, body, q) {
    let m;
    const GET = method === 'GET';

    if (GET && p === '/meta') return { roles: db.roles.map(pubRole), prefixes: db.prefixes.map(pubPrefix), perms: PERMS, defaultRole: DEFAULT_ROLE, site: pubSite(db) };
    if (GET && p === '/me') return { user: me ? pubUser(db, me) : null };

    /* --- уведомления --- */
    if (GET && p === '/notifications') {
      const items = (db.notifications || []).filter(n => !n.targetUserId || (me && n.targetUserId === me.id)).slice().sort((a, b) => b.createdAt - a.createdAt).slice(0, 30).map(n => pubNote(db, n));
      return { items, seenAt: me ? (me.notifSeenAt || 0) : null, now: Date.now(), canSend: can(db, me, 'notify') };
    }
    if (method === 'POST' && p === '/notifications/read') {
      const now = Date.now();
      if (me && !me.banned) me.notifSeenAt = now;
      return { ok: true, seenAt: now };
    }
    if (method === 'POST' && p === '/admin/notifications') {
      need(can(db, me, 'notify'), 403, 'Нет права отправлять уведомления');
      need(NOTIF_TYPES.includes(body.type), 400, 'Неизвестный тип уведомления');
      const title = text(body.title, 'Заголовок', 3, 80), msg = sanitize(body.text, 500), link = clamp(body.link, 300);
      if (String(body.text || '').trim().length > 500) throw new HttpError(400, 'Текст: максимум 500 симв.');
      need(!link || isLink(link), 400, 'Ссылка должна начинаться с https:// или #/');
      const createdAt = Date.now();
      const restartAt = body.restartAt == null ? null : Number(body.restartAt);
      need(restartAt === null || (Number.isSafeInteger(restartAt) && restartAt > createdAt && restartAt <= createdAt + 7 * 86400000), 400, 'Время рестарта должно быть в будущем, не более чем через 7 дней');
      db.notifications = db.notifications || [];
      const n = { id: nextId(db, 'n'), type: body.type, title, text: msg, link, createdAt, restartAt, authorId: me.id };
      db.notifications.push(n);
      if (db.notifications.length > 100) db.notifications = db.notifications.slice(-100);
      me.notifSeenAt = n.createdAt;
      return { ok: true, id: n.id, notification: pubNote(db, n) };
    }
    if (method === 'DELETE' && (m = p.match(/^\/admin\/notifications\/([\w-]+)$/))) {
      need(can(db, me, 'notify'), 403, 'Нет права управлять уведомлениями');
      need((db.notifications || []).some(n => n.id === m[1]), 404, 'Уведомление не найдено');
      db.notifications = db.notifications.filter(n => n.id !== m[1]);
      return { ok: true };
    }

    /* --- радио --- */
    if (GET && p === '/radio/tracks') {
      return { items: (db.radioTracks || []).filter(track => !track.status || track.status === 'approved')
        .slice().sort((a, b) => b.uploadedAt - a.uploadedAt).map(track => pubRadioTrack(db, track)) };
    }
    if (GET && p === '/radio/submissions') {
      need(me && !me.banned, 401, 'Войдите через Discord, чтобы посмотреть загрузки');
      const canReview = canManageRadio(db, me);
      const own = (db.radioTracks || []).filter(track => track.uploaderId === me.id);
      const visible = canReview ? (db.radioTracks || []).filter(track => track.status === 'pending') : own;
      return {
        canReview,
        items: visible.slice().sort((a, b) => b.uploadedAt - a.uploadedAt).map(track => pubRadioSubmission(db, track)),
        ownItems: own.slice().sort((a, b) => b.uploadedAt - a.uploadedAt).map(track => pubRadioSubmission(db, track))
      };
    }
    if (method === 'POST' && (m = p.match(/^\/radio\/submissions\/([\w-]+)\/review$/))) {
      need(canManageRadio(db, me), 403, 'Рассматривать загрузки может только Web Developer');
      const track = (db.radioTracks || []).find(item => item.id === m[1]);
      need(track, 404, 'Загрузка не найдена');
      need(track.status === 'pending', 409, 'Загрузка уже рассмотрена');
      need(body.status === 'approved' || body.status === 'rejected', 400, 'Выберите одобрение или отказ');
      track.status = body.status;
      track.reviewedAt = Date.now();
      track.reviewerId = me.id;
      track.reviewReason = body.status === 'rejected' ? sanitize(body.reason, 240) : '';
      const fileId = body.status === 'rejected' ? track.fileId : '';
      const coverFileId = body.status === 'rejected' ? (track.coverFileId || '') : '';
      if (body.status === 'rejected') { track.fileId = ''; track.coverFileId = ''; }
      const approved = body.status === 'approved';
      notifyUser(db, track.uploaderId, approved ? 'radio_submission_approved' : 'radio_submission_rejected',
        approved ? 'Трек добавлен в радио' : 'Загрузка трека отклонена',
        approved ? `Трек «${track.title}» одобрен и появился в каталоге радио.`
          : `Загрузка трека «${track.title}» отклонена.${track.reviewReason ? ` Причина: ${track.reviewReason}` : ''}`,
        '#/radio');
      wrote(me);
      return { ok: true, fileId, coverFileId, submission: pubRadioSubmission(db, track) };
    }
    if (GET && p === '/radio/reports') {
      need(me && !me.banned, 401, 'Войдите через Discord, чтобы сообщить о проблеме');
      const canReview = canManageRadio(db, me);
      const reports = (db.radioReports || []).filter(report => canReview ? report.status === 'open' : report.userId === me.id);
      return { canReview, items: reports.slice().sort((a, b) => b.createdAt - a.createdAt).slice(0, 100).map(report => pubRadioReport(db, report)) };
    }
    if (method === 'POST' && p === '/radio/reports') {
      need(me && !me.banned, 401, 'Войдите через Discord, чтобы сообщить о проблеме');
      const track = (db.radioTracks || []).find(item => item.id === String(body.trackId || ''));
      need(track && (!track.status || track.status === 'approved'), 404, 'Композиция не найдена в плейлисте');
      const issue = String(body.issue || '');
      need(['audio', 'title', 'artist', 'other'].includes(issue), 400, 'Выберите тип проблемы');
      const details = sanitize(body.details, 240);
      if (String(body.details || '').trim().length > 240) throw new HttpError(400, 'Описание: максимум 240 символов');
      db.radioReports = db.radioReports || [];
      need(!db.radioReports.some(report => report.userId === me.id && report.trackId === track.id && report.status === 'open'), 409, 'По этому треку уже есть ваша открытая жалоба');
      checkWrite(db, me);
      const report = { id: 'rp' + (db.seq++), trackId: track.id, trackTitle: track.title, userId: me.id, issue, details, status: 'open', createdAt: Date.now() };
      db.radioReports.push(report);
      if (db.radioReports.length > 500) db.radioReports = db.radioReports.slice(-500);
      wrote(me);
      return { ok: true, report: pubRadioReport(db, report) };
    }
    if (method === 'POST' && (m = p.match(/^\/radio\/reports\/([\w-]+)\/resolve$/))) {
      need(canManageRadio(db, me), 403, 'Закрывать жалобы может только Web Developer');
      const report = (db.radioReports || []).find(item => item.id === m[1]);
      need(report, 404, 'Жалоба не найдена');
      need(report.status === 'open', 409, 'Жалоба уже закрыта');
      report.status = 'resolved';
      report.resolvedAt = Date.now();
      wrote(me);
      return { ok: true };
    }
    if (GET && p === '/radio/greetings') {
      const canReview = canManageRadio(db, me);
      const list = db.radioGreetings || [];
      const items = list.filter(g => g.status === 'approved').slice().sort((a, b) => (b.reviewedAt || b.createdAt) - (a.reviewedAt || a.createdAt)).slice(0, 20).map(g => pubRadioGreeting(db, g));
      const ownItems = me ? list.filter(g => g.userId === me.id).slice().sort((a, b) => b.createdAt - a.createdAt).slice(0, 10).map(g => pubRadioGreeting(db, g)) : [];
      const pendingItems = canReview ? list.filter(g => g.status === 'pending').slice().sort((a, b) => a.createdAt - b.createdAt).slice(0, 50).map(g => pubRadioGreeting(db, g)) : [];
      return { canReview, items, ownItems, pendingItems };
    }
    if (method === 'POST' && p === '/radio/greetings') {
      need(me && !me.banned, 401, 'Войдите через Discord, чтобы передать привет в эфир');
      const canReview = canManageRadio(db, me);
      const to = sanitize(body.to, 60);
      const text = sanitize(body.text, 180);
      need(text.length >= 3, 400, 'Напишите текст привета или поздравления (от 3 символов)');
      if (String(body.text || '').trim().length > 180) throw new HttpError(400, 'Текст привета: максимум 180 символов');
      db.radioGreetings = db.radioGreetings || [];
      if (!canReview) {
        const pendingCount = db.radioGreetings.filter(g => g.userId === me.id && g.status === 'pending').length;
        need(pendingCount < 3, 429, 'У вас уже три сообщения на проверке — дождитесь модерации');
        const lastOwn = db.radioGreetings.filter(g => g.userId === me.id).sort((a, b) => b.createdAt - a.createdAt)[0];
        if (lastOwn && Date.now() - lastOwn.createdAt < 120000) {
          const waitSec = Math.ceil((120000 - (Date.now() - lastOwn.createdAt)) / 1000);
          throw new HttpError(429, `Следующий привет можно отправить через ${waitSec} сек`);
        }
      }
      checkWrite(db, me);
      const now = Date.now();
      const greeting = {
        id: 'rg' + (db.seq++),
        userId: me.id,
        authorName: nameOf(me),
        to,
        text,
        status: canReview ? 'approved' : 'pending',
        createdAt: now,
        reviewedAt: canReview ? now : null,
        reviewerId: canReview ? me.id : ''
      };
      db.radioGreetings.push(greeting);
      if (db.radioGreetings.length > 300) db.radioGreetings = db.radioGreetings.slice(-300);
      wrote(me);
      return { ok: true, greeting: pubRadioGreeting(db, greeting) };
    }
    if (method === 'POST' && (m = p.match(/^\/radio\/greetings\/([\w-]+)\/review$/))) {
      need(canManageRadio(db, me), 403, 'Проверять приветы может только Web Developer');
      const greeting = (db.radioGreetings || []).find(item => item.id === m[1]);
      need(greeting, 404, 'Сообщение не найдено');
      const status = body.status === 'approved' || body.status === 'rejected' ? body.status : '';
      need(status, 400, 'Укажите решение: approved или rejected');
      greeting.status = status;
      greeting.reviewedAt = Date.now();
      greeting.reviewerId = me.id;
      wrote(me);
      return { ok: true, greeting: pubRadioGreeting(db, greeting) };
    }
    if (method === 'DELETE' && (m = p.match(/^\/radio\/greetings\/([\w-]+)$/))) {
      need(canManageRadio(db, me), 403, 'Удалять приветы может только Web Developer');
      const idx = (db.radioGreetings || []).findIndex(item => item.id === m[1]);
      need(idx !== -1, 404, 'Сообщение не найдено');
      db.radioGreetings.splice(idx, 1);
      wrote(me);
      return { ok: true };
    }
    if (GET && p === '/radio/requests') {
      need(me && !me.banned, 401, 'Войдите через Discord, чтобы заказывать композиции');
      const canReview = canManageRadio(db, me);
      const all = db.radioRequests || [];
      const requests = all.filter(request => canReview ? ['pending', 'approved'].includes(request.status) : request.userId === me.id);
      const ownRequests = canReview ? all.filter(request => request.userId === me.id) : requests;
      return {
        canReview,
        items: requests.slice().sort((a, b) => b.createdAt - a.createdAt).map(request => pubRadioRequest(db, request)),
        ownItems: ownRequests.slice().sort((a, b) => b.createdAt - a.createdAt).map(request => pubRadioRequest(db, request)),
        cooldownUntil: me.lastRadioRequestAt ? Number(me.lastRadioRequestAt) + 60000 : 0
      };
    }
    if (method === 'POST' && p === '/radio/requests') {
      need(me && !me.banned, 401, 'Войдите через Discord, чтобы заказать композицию');
      const track = (db.radioTracks || []).find(item => item.id === String(body.trackId || ''));
      need(track && (!track.status || track.status === 'approved'), 404, 'Композиция не найдена в плейлисте');
      db.radioRequests = db.radioRequests || [];
      const duplicate = db.radioRequests.some(request => request.userId === me.id && request.trackId === track.id
        && ['pending', 'approved'].includes(request.status));
      need(!duplicate, 409, 'Эта композиция уже в ваших заявках');
      const activeCount = db.radioRequests.filter(request => request.userId === me.id
        && ['pending', 'approved'].includes(request.status)).length;
      need(activeCount < 5, 429, 'Можно отправить не больше пяти треков в очереди одновременно');
      const now = Date.now();
      need(now >= Number(me.lastRadioRequestAt || 0) + 60000, 429, 'Заказывать трек можно раз в минуту');
      const request = { id: nextId(db, 'rr'), trackId: track.id, trackTitle: track.title, artist: track.artist || '', userId: me.id, status: 'approved', createdAt: now };
      db.radioRequests.push(request);
      me.lastRadioRequestAt = now;
      notifyUser(db, me.id, 'radio_request_approved', 'Трек добавлен в очередь',
        `Композиция «${track.title}» автоматически добавлена в очередь и прозвучит после джингла.`, '#/radio');
      wrote(me);
      return { ok: true, request: pubRadioRequest(db, request) };
    }
    if (method === 'POST' && (m = p.match(/^\/radio\/requests\/([\w-]+)\/review$/))) {
      need(canManageRadio(db, me), 403, 'Рассматривать заявки может только Web Developer');
      const request = (db.radioRequests || []).find(item => item.id === m[1]);
      need(request, 404, 'Заявка не найдена');
      need(request.status === 'pending', 409, 'Заявка уже рассмотрена');
      need(body.status === 'approved' || body.status === 'rejected', 400, 'Выберите одобрение или отказ');
      if (body.status === 'approved') {
        need((db.radioTracks || []).some(track => track.id === request.trackId && (!track.status || track.status === 'approved')), 409, 'Трек удалён из плейлиста');
      }
      request.status = body.status;
      request.reviewedAt = Date.now();
      request.reviewerId = me.id;
      const approved = body.status === 'approved';
      notifyUser(db, request.userId, approved ? 'radio_request_approved' : 'radio_request_rejected',
        approved ? 'Заявка на трек одобрена' : 'Заявка на трек отклонена',
        approved
          ? `Композиция «${request.trackTitle}» одобрена и прозвучит после текущего трека и джингла.`
          : `Заявка на композицию «${request.trackTitle}» отклонена.`,
        '#/radio');
      wrote(me);
      return { ok: true, request: pubRadioRequest(db, request) };
    }
    if (method === 'POST' && p === '/radio/tracks') {
      need(me && !me.banned, 401, 'Войдите через Discord, чтобы загрузить трек');
      const title = text(body.title, 'Название трека', 1, 100);
      const artist = sanitize(body.artist, 80);
      need(/^[a-f0-9]{24}$/.test(String(body.fileId || '')), 400, 'Не удалось сохранить аудиофайл');
      need(['audio/mpeg', 'audio/ogg', 'audio/wav', 'audio/flac', 'audio/mp4'].includes(body.mime), 400, 'Неподдерживаемый аудиоформат');
      need(Number.isInteger(body.size) && body.size > 0 && body.size <= 25 * 1048576, 400, 'Недопустимый размер файла');
      const durationMs = body.durationMs == null ? 0 : Number(body.durationMs);
      need(Number.isSafeInteger(durationMs) && durationMs >= 0 && durationMs <= 12 * 60 * 60 * 1000, 400, 'Недопустимая длительность трека');
      db.radioTracks = db.radioTracks || [];
      need(!db.radioTracks.some(track => track.fileId === body.fileId), 409, 'Этот файл уже добавлен');
      const canReview = canManageRadio(db, me);
      const pendingCount = db.radioTracks.filter(track => track.uploaderId === me.id && track.status === 'pending').length;
      need(canReview || pendingCount < 3, 429, 'У вас уже есть три трека на рассмотрении');
      const track = {
        id: nextId(db, 'r'), fileId: body.fileId, title, artist, mime: body.mime, size: body.size,
        durationMs, uploaderId: me.id, uploadedAt: Date.now(),
        status: canReview ? 'approved' : 'pending',
        reviewedAt: canReview ? Date.now() : null,
        reviewerId: canReview ? me.id : '',
        reviewReason: '',
        winterVibe: (canReview || canHostRadio(db, me)) && !!body.winterVibe
      };
      db.radioTracks.push(track);
      wrote(me);
      return { ok: true, track: pubRadioSubmission(db, track) };
    }
    if (method === 'POST' && (m = p.match(/^\/radio\/tracks\/([\w-]+)\/winter$/))) {
      need(canHostRadio(db, me), 403, 'Отмечать новогодние треки может только ведущий радио');
      const track = (db.radioTracks || []).find(item => item.id === m[1] && (!item.status || item.status === 'approved'));
      need(track, 404, 'Трек не найден');
      track.winterVibe = typeof body.winterVibe === 'boolean' ? body.winterVibe : !track.winterVibe;
      wrote(me);
      return { ok: true, track: pubRadioTrack(db, track) };
    }
    if (method === 'POST' && (m = p.match(/^\/radio\/tracks\/([\w-]+)\/cover$/))) {
      const track = (db.radioTracks || []).find(item => item.id === m[1]);
      need(track, 404, 'Трек не найден');
      need(canManageRadio(db, me) || (track.status === 'pending' && track.uploaderId === me.id), 403, 'Добавлять обложку может только автор ожидающей загрузки или Web Developer');
      need(/^[a-f0-9]{24}$/.test(String(body.fileId || '')), 400, 'Не удалось сохранить обложку');
      need(['image/jpeg', 'image/png', 'image/gif', 'image/webp'].includes(body.mime), 400, 'Неподдерживаемый формат обложки');
      need(Number.isInteger(body.size) && body.size > 0 && body.size <= 5 * 1048576, 400, 'Обложка должна быть не больше 5 МБ');
      const previousCoverFileId = track.coverFileId || '';
      track.coverFileId = body.fileId;
      track.coverMime = body.mime;
      track.coverSize = body.size;
      wrote(me);
      return { ok: true, previousCoverFileId, track: pubRadioTrack(db, track) };
    }
    if (method === 'DELETE' && (m = p.match(/^\/radio\/tracks\/([\w-]+)$/))) {
      need(canManageRadio(db, me), 403, 'Удалять треки может только Web Developer');
      const track = (db.radioTracks || []).find(item => item.id === m[1]);
      need(track, 404, 'Трек не найден');
      db.radioTracks = db.radioTracks.filter(item => item.id !== m[1]);
      wrote(me);
      return { ok: true, fileId: track.fileId, coverFileId: track.coverFileId || '' };
    }

    /* --- медиа --- */
    if (GET && p === '/media/submissions') {
      need(me && !me.banned, 401, 'Войдите через Discord, чтобы посмотреть заявки');
      const review = can(db, me, 'mediaReview');
      const archived = review && q.archived === '1';
      const submissions = db.mediaSubmissions || [];
      return {
        canReview: review,
        showArchived: archived,
        archivedCount: review ? submissions.filter(s => s.status !== 'pending' && s.staffArchived).length : 0,
        items: submissions.filter(s => review ? !!s.staffArchived === archived : s.userId === me.id)
          .sort((a, b) => b.createdAt - a.createdAt).slice(0, 100)
          .map(s => Object.assign(pubMedia(db, s), review ? { staffArchived: !!s.staffArchived } : {}))
      };
    }
    if (method === 'POST' && p === '/media/submissions') {
      checkWrite(db, me);
      const title = text(body.title, 'Название видео', 2, 100);
      const author = text(body.author, 'Игровой ник', 2, 50);
      const type = text(body.type, 'Тип публикации', 2, 40);
      const url = text(body.url, 'Ссылка на видео', 1, 1800);
      need(isMediaUrl(url), 400, 'Укажите HTTPS-ссылку на видео: YouTube, VK Видео, RuTube, TikTok, Twitch, Дзен, OK или прямой видеофайл');
      const org = sanitize(body.org, 60), description = sanitize(body.description, 1500);
      const now = Date.now(), id = nextId(db, 'm');
      const submission = { id, userId: me.id, title, author, type, org, description, url, status: 'pending', createdAt: now, reviewedAt: null, reviewerId: '', reason: '', deliveryStatus: '' };
      db.mediaSubmissions = db.mediaSubmissions || [];
      db.mediaSubmissions.push(submission);
      wrote(me);
      Object.values(db.users).forEach(user => {
        if (user.id !== me.id && can(db, user, 'mediaReview')) {
          notifyUser(db, user.id, 'media_submitted', 'Новая медиа-заявка', `${nameOf(me)} отправил(а) ссылку на видео «${submission.title}» на проверку.`, '#/media');
        }
      });
      return { ok: true, submission: pubMedia(db, submission) };
    }
    if (method === 'POST' && (m = p.match(/^\/media\/submissions\/([\w-]+)\/archive$/))) {
      need(can(db, me, 'mediaReview'), 403, 'Нет права убирать медиа-заявки из очереди');
      const submission = (db.mediaSubmissions || []).find(s => s.id === m[1]);
      need(submission, 404, 'Заявка не найдена');
      need(submission.status !== 'pending', 409, 'Сначала рассмотрите заявку');
      need(typeof body.archived === 'boolean', 400, 'Не указан статус архива');
      submission.staffArchived = body.archived;
      return { ok: true, staffArchived: submission.staffArchived };
    }
    if (method === 'POST' && (m = p.match(/^\/media\/submissions\/([\w-]+)\/review$/))) {
      need(can(db, me, 'mediaReview'), 403, 'Нет права рассматривать медиа-заявки');
      const submission = (db.mediaSubmissions || []).find(s => s.id === m[1]);
      need(submission, 404, 'Заявка не найдена');
      need(submission.status === 'pending', 409, 'Эта заявка уже рассмотрена');
      const status = String(body.status || '');
      need(status === 'approved' || status === 'rejected', 400, 'Выберите одобрение или отказ');
      const reason = sanitize(body.reason, 500);
      need(status !== 'rejected' || String(body.reason || '').trim().length >= 3, 400, 'Укажите причину отказа');
      submission.status = status;
      submission.reason = status === 'rejected' ? reason : '';
      submission.reviewedAt = Date.now();
      submission.reviewerId = me.id;
      submission.deliveryStatus = status === 'approved' ? 'pending' : '';
      const actor = nameOf(me);
      notifyUser(db, submission.userId, status === 'approved' ? 'media_approved' : 'media_rejected',
        status === 'approved' ? 'Видео одобрено' : 'Видео отклонено',
        status === 'approved' ? `«${submission.title}» одобрено пользователем ${actor}.` : `«${submission.title}» отклонено. Причина: ${reason}`,
        '#/media');
      return { ok: true, submission: pubMedia(db, submission) };
    }

    /* --- поддержка и тикеты --- */
    const canSupportReview = u => !!u && !u.banned && highestRole(db, u).rank >= 80;
    const pubTicket = t => {
      const assignedUser = t.assignedToId ? db.users[t.assignedToId] : null;
      const authorUser = t.userId ? db.users[t.userId] : null;
      return {
        id: t.id,
        catId: t.catId,
        userId: t.userId,
        discordId: t.discordId || t.userId || '',
        discordTag: t.discordTag || (authorUser && authorUser.username ? '@' + authorUser.username : ''),
        authorName: t.authorName || nameOf(authorUser || { username: 'Игрок' }),
        authorSupportBanned: !!(authorUser && authorUser.supportBanned),
        robloxNick: t.robloxNick,
        target: t.target || '',
        incidentDate: t.incidentDate || '',
        status: t.status,
        verdict: t.verdict || '',
        assignedToId: t.assignedToId || '',
        assignedTo: assignedUser ? nameOf(assignedUser) : (t.assignedTo || ''),
        createdAt: t.createdAt,
        updatedAt: t.updatedAt || t.createdAt,
        messages: (t.messages || []).slice(-100)
      };
    };
    if (GET && p === '/support/tickets') {
      need(me && !me.banned, 401, 'Войдите через Discord, чтобы открыть поддержку');
      const review = canSupportReview(me);
      const list = (db.supportTickets || [])
        .filter(t => review || t.userId === me.id)
        .sort((a, b) => (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt))
        .slice(0, 100)
        .map(pubTicket);
      const blockedUsers = review
        ? Object.values(db.users)
            .filter(u => u && !u.system && u.supportBanned)
            .map(u => ({
              id: u.id,
              name: nameOf(u),
              discordTag: u.username ? '@' + u.username : '',
              reason: u.supportBanReason || '',
              bannedAt: u.supportBannedAt || 0,
              bannedBy: u.supportBannedBy || ''
            }))
        : [];
      return {
        canReview: review,
        meId: me.id,
        supportBanned: !!me.supportBanned,
        supportBanReason: me.supportBanReason || '',
        discordId: me.id,
        discordTag: me.username ? '@' + me.username : nameOf(me),
        savedRobloxNick: me.robloxNick || '',
        blockedUsers,
        items: list
      };
    }
    if (method === 'POST' && p === '/support/tickets') {
      checkWrite(db, me);
      need(!me.supportBanned, 403, me.supportBanReason ? ('Вам ограничен доступ к отправке обращений: ' + me.supportBanReason) : 'Вам ограничен доступ к отправке обращений в поддержку');
      const catId = sanitize(body.catId || 'player_rule', 40) || 'player_rule';
      const robloxNick = text(String(body.robloxNick || '').replace(/^@/, ''), 'Ник в Roblox', 2, 40);
      const target = sanitize(body.target || '', 80);
      const incidentDate = sanitize(body.incidentDate || '', 40);
      const description = text(body.description, 'Описание', 5, 4000);
      const now = Date.now();
      const seq = (db.seq = (db.seq || 1000) + 1);
      const id = 'T-' + seq;
      const timeStr = new Date(now).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
      const discordId = me.id;
      const discordTag = me.username ? '@' + me.username : nameOf(me);
      me.robloxNick = robloxNick;
      const ticket = {
        id,
        catId,
        userId: me.id,
        discordId,
        discordTag,
        authorName: nameOf(me),
        robloxNick,
        target,
        incidentDate,
        status: 'open',
        verdict: '',
        assignedToId: '',
        assignedTo: '',
        createdAt: now,
        updatedAt: now,
        messages: [{ author: '@' + robloxNick, role: 'Игрок · ' + discordTag, isStaff: false, time: timeStr, ts: now, text: description }]
      };
      db.supportTickets = db.supportTickets || [];
      db.supportTickets.push(ticket);
      wrote(me);
      Object.values(db.users).forEach(u => {
        if (u.id !== me.id && canSupportReview(u)) {
          notifyUser(db, u.id, 'support_new', 'Новый тикет #' + id, `${nameOf(me)} (${discordTag}, Roblox: @${robloxNick}) создал(а) обращение в поддержку.`, '#/support');
        }
      });
      return { ok: true, ticket: pubTicket(ticket) };
    }
    if (method === 'POST' && (m = p.match(/^\/support\/tickets\/([\w-]+)\/claim$/))) {
      need(canSupportReview(me), 403, 'Только администрация может брать тикеты в работу');
      const ticket = (db.supportTickets || []).find(t => t.id === m[1]);
      need(ticket, 404, 'Тикет не найден');
      need(ticket.status !== 'closed', 409, 'Тикет уже закрыт');
      const now = Date.now();
      const timeStr = new Date(now).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
      const actor = nameOf(me);
      ticket.status = 'in_progress';
      ticket.assignedToId = me.id;
      ticket.assignedTo = actor;
      ticket.updatedAt = now;
      ticket.messages = ticket.messages || [];
      ticket.messages.push({ author: 'Система', isSystem: true, time: timeStr, ts: now, text: `Ваше обращение принято администратором ${actor}` });
      if (ticket.userId !== me.id) {
        notifyUser(db, ticket.userId, 'support_claimed', 'Обращение #' + ticket.id + ' принято', `Ваше обращение принято администратором ${actor}.`, '#/support');
      }
      return { ok: true, ticket: pubTicket(ticket) };
    }
    if (method === 'POST' && (m = p.match(/^\/support\/tickets\/([\w-]+)\/reply$/))) {
      checkWrite(db, me);
      const ticket = (db.supportTickets || []).find(t => t.id === m[1]);
      need(ticket, 404, 'Тикет не найден');
      const review = canSupportReview(me);
      need(review || ticket.userId === me.id, 403, 'Нет доступа к этому тикету');
      if (!review) {
        need(!me.supportBanned, 403, me.supportBanReason ? ('Вам ограничен доступ к поддержке: ' + me.supportBanReason) : 'Вам ограничен доступ к отправке сообщений в поддержку');
      }
      need(ticket.status !== 'closed', 409, 'Тикет закрыт');
      const msgText = text(body.text, 'Сообщение', 1, 2000);
      const now = Date.now();
      const timeStr = new Date(now).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
      const actor = nameOf(me);
      const asStaff = review && body.asStaff !== false;
      ticket.messages = ticket.messages || [];
      if (asStaff && ticket.status === 'open') {
        ticket.status = 'in_progress';
        ticket.assignedToId = me.id;
        ticket.assignedTo = actor;
        ticket.messages.push({ author: 'Система', isSystem: true, time: timeStr, ts: now, text: `Ваше обращение принято администратором ${actor}` });
      }
      ticket.messages.push({
        author: asStaff ? actor : ('@' + ticket.robloxNick),
        role: asStaff ? (highestRole(db, me).name || 'Администрация') : 'Игрок',
        isStaff: asStaff,
        time: timeStr,
        ts: now,
        text: msgText
      });
      ticket.updatedAt = now;
      wrote(me);
      if (asStaff && ticket.userId !== me.id) {
        notifyUser(db, ticket.userId, 'support_reply', 'Ответ в тикете #' + ticket.id, `Администратор ${actor}: ${msgText.slice(0, 90)}`, '#/support');
      } else if (!asStaff && ticket.assignedToId && ticket.assignedToId !== me.id) {
        notifyUser(db, ticket.assignedToId, 'support_reply', 'Новый ответ в тикете #' + ticket.id, `@${ticket.robloxNick}: ${msgText.slice(0, 90)}`, '#/support');
      }
      return { ok: true, ticket: pubTicket(ticket) };
    }
    if (method === 'POST' && (m = p.match(/^\/support\/tickets\/([\w-]+)\/close$/))) {
      need(canSupportReview(me), 403, 'Только администрация может закрывать тикеты');
      const ticket = (db.supportTickets || []).find(t => t.id === m[1]);
      need(ticket, 404, 'Тикет не найден');
      const verdict = body.verdict === 'rejected' ? 'rejected' : 'approved';
      const now = Date.now();
      const timeStr = new Date(now).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
      const actor = nameOf(me);
      ticket.status = 'closed';
      ticket.verdict = verdict;
      if (!ticket.assignedToId) { ticket.assignedToId = me.id; ticket.assignedTo = actor; }
      ticket.updatedAt = now;
      ticket.messages = ticket.messages || [];
      ticket.messages.push({
        author: 'Система',
        isSystem: true,
        time: timeStr,
        ts: now,
        text: verdict === 'approved' ? `Обращение одобрено и закрыто администратором ${actor}` : `Обращение отклонено и закрыто администратором ${actor}`
      });
      if (ticket.userId !== me.id) {
        notifyUser(db, ticket.userId, 'support_closed', 'Тикет #' + ticket.id + ' закрыт',
          verdict === 'approved' ? `Обращение одобрено администратором ${actor}.` : `Обращение отклонено администратором ${actor}.`, '#/support');
      }
      return { ok: true, ticket: pubTicket(ticket) };
    }
    if (method === 'POST' && (m = p.match(/^\/support\/tickets\/([\w-]+)\/reopen$/))) {
      need(canSupportReview(me), 403, 'Только администрация может переоткрывать тикеты');
      const ticket = (db.supportTickets || []).find(t => t.id === m[1]);
      need(ticket, 404, 'Тикет не найден');
      const now = Date.now();
      const timeStr = new Date(now).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
      const actor = nameOf(me);
      ticket.status = 'in_progress';
      ticket.verdict = '';
      ticket.updatedAt = now;
      ticket.messages = ticket.messages || [];
      ticket.messages.push({ author: 'Система', isSystem: true, time: timeStr, ts: now, text: `Обращение переоткрыто администратором ${actor}` });
      return { ok: true, ticket: pubTicket(ticket) };
    }
    if ((method === 'DELETE' && (m = p.match(/^\/support\/tickets\/([\w-]+)$/))) ||
        (method === 'POST' && (m = p.match(/^\/support\/tickets\/([\w-]+)\/delete$/)))) {
      need(canSupportReview(me), 403, 'Только администрация может удалять тикеты');
      db.supportTickets = db.supportTickets || [];
      const idx = db.supportTickets.findIndex(t => t.id === m[1]);
      need(idx !== -1, 404, 'Тикет не найден');
      const removed = db.supportTickets.splice(idx, 1)[0];
      return { ok: true, deletedId: removed.id };
    }
    if (method === 'POST' && (m = p.match(/^\/support\/users\/([\w-]+)\/block$/))) {
      need(canSupportReview(me), 403, 'Только администрация может блокировать пользователей в поддержке');
      const target = db.users[m[1]];
      need(target && !target.system, 404, 'Пользователь не найден');
      need(target.id !== me.id, 400, 'Нельзя заблокировать самого себя');
      need(highestRole(db, target).rank < highestRole(db, me).rank, 403, 'Нельзя заблокировать сотрудника с равным или более высоким рангом');
      const reason = sanitize(body.reason || '', 240);
      target.supportBanned = true;
      target.supportBanReason = reason;
      target.supportBannedAt = Date.now();
      target.supportBannedBy = nameOf(me);
      notifyUser(db, target.id, 'support_blocked', 'Доступ к поддержке ограничен',
        reason ? `Администратор ${nameOf(me)} ограничил отправку обращений: ${reason}` : `Администратор ${nameOf(me)} ограничил отправку обращений в поддержку.`, '#/support');
      return { ok: true, userId: target.id, supportBanned: true };
    }
    if (GET && p === '/obzvon/sessions') {
      need(isObzvonHost(db, me), 403, 'Доступно только проводящим обзвон');
      const sessions = (db.obzvonSessions || []).slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      return { sessions };
    }
    if (method === 'POST' && p === '/obzvon/sessions') {
      need(isObzvonHost(db, me), 403, 'Доступно только проводящим обзвон');
      db.obzvonSessions = db.obzvonSessions || [];
      const discordNick = sanitize(body.discordNick || '', 80);
      need(discordNick.length >= 2, 400, 'Укажите ник кандидата в Discord');
      const now = Date.now();
      const rawId = typeof body.id === 'string' && /^[\w-]{2,40}$/.test(body.id) ? body.id : '';
      let item = rawId ? db.obzvonSessions.find(s => s.id === rawId) : null;
      const cleanMap = (obj, maxVal) => {
        const out = {};
        if (obj && typeof obj === 'object') {
          Object.keys(obj).forEach(k => {
            if (/^\d{1,2}$/.test(k)) {
              const v = Number(obj[k]);
              if (Number.isFinite(v)) out[k] = Math.max(0, Math.min(maxVal, Math.round(v)));
            }
          });
        }
        return out;
      };
      const cleanNotes = obj => {
        const out = {};
        if (obj && typeof obj === 'object') {
          Object.keys(obj).forEach(k => {
            if (/^\d{1,2}$/.test(k)) {
              const val = sanitize(obj[k] || '', 500);
              if (val) out[k] = val;
            }
          });
        }
        return out;
      };
      const prepChecks = {};
      if (body.prepChecks && typeof body.prepChecks === 'object') {
        Object.keys(body.prepChecks).forEach(k => { if (/^\d{1,2}$/.test(k) && body.prepChecks[k]) prepChecks[k] = true; });
      }
      const theoryScores = cleanMap(body.theoryScores, 1);
      const situationalScores = cleanMap(body.situationalScores, 2);
      const theoryTotal = Object.values(theoryScores).reduce((a, b) => a + b, 0);
      const situationalTotal = Object.values(situationalScores).reduce((a, b) => a + b, 0);
      const totalScore = theoryTotal + situationalTotal;
      const verdict = totalScore >= 60 ? 'passed' : totalScore >= 50 ? 'review' : 'failed';
      const payload = {
        discordNick,
        candidateName: sanitize(body.candidateName || '', 80),
        prepChecks,
        theoryScores,
        theoryNotes: cleanNotes(body.theoryNotes),
        situationalScores,
        situationalNotes: cleanNotes(body.situationalNotes),
        generalNotes: sanitize(body.generalNotes || '', 1500),
        theoryTotal,
        situationalTotal,
        totalScore,
        maxScore: 70,
        verdict,
        status: body.status === 'completed' ? 'completed' : 'in_progress',
        hostId: me.id,
        hostName: nameOf(me),
        updatedAt: now
      };
      if (item) {
        Object.assign(item, payload);
      } else {
        item = Object.assign({ id: nextId(db, 'obz'), createdAt: now }, payload);
        db.obzvonSessions.unshift(item);
        if (db.obzvonSessions.length > 200) db.obzvonSessions.length = 200;
      }
      return { ok: true, session: item };
    }
    if ((method === 'DELETE' && (m = p.match(/^\/obzvon\/sessions\/([\w-]+)$/))) ||
        (method === 'POST' && (m = p.match(/^\/obzvon\/sessions\/([\w-]+)\/delete$/)))) {
      need(isObzvonHost(db, me), 403, 'Доступно только проводящим обзвон');
      db.obzvonSessions = db.obzvonSessions || [];
      const idx = db.obzvonSessions.findIndex(s => s.id === m[1]);
      need(idx !== -1, 404, 'Запись обзвона не найдена');
      const removed = db.obzvonSessions.splice(idx, 1)[0];
      return { ok: true, deletedId: removed.id };
    }

    if (GET && p === '/mod-applications') {
      need(me, 401, 'Войдите через Discord, чтобы открыть набор в модерацию');
      db.modApplications = db.modApplications || [];
      const canReview = canReviewModApps(db, me);
      const canToggleOpen = canManageModApps(db, me);
      const isOpen = db.site.modApplicationsOpen !== false;
      const list = (canReview
        ? db.modApplications.slice()
        : db.modApplications.filter(a => a.authorId === me.id)
      ).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).map(a => {
        const u = db.users[a.authorId];
        if (u) { refreshBanExpiry(u); refreshMuteExpiry(u); }
        return Object.assign({}, a, {
          author: brief(db, a.authorId),
          authorBanned: !!(u && u.banned),
          authorMuted: !!(u && u.forumMuted),
          reviewer: a.reviewedBy ? brief(db, a.reviewedBy) : null
        });
      });
      const myPending = db.modApplications.some(a => a.authorId === me.id && a.status === 'pending');
      return { canReview, canToggleOpen, isOpen, myPending, applications: list };
    }

    if (method === 'POST' && p === '/mod-applications/toggle') {
      need(canManageModApps(db, me), 403, 'Открывать и закрывать набор может только главный администратор и выше');
      const nextOpen = body.open !== undefined ? !!body.open : (db.site.modApplicationsOpen === false);
      db.site.modApplicationsOpen = nextOpen;
      return { ok: true, isOpen: nextOpen };
    }

    if (method === 'POST' && p === '/mod-applications') {
      checkWrite(db, me);
      need(db.site.modApplicationsOpen !== false, 403, 'Набор в модерацию сейчас закрыт');
      db.modApplications = db.modApplications || [];
      const hasPending = db.modApplications.some(a => a.authorId === me.id && a.status === 'pending');
      need(!hasPending, 400, 'У вас уже есть активная анкета на рассмотрении');
      const rawAns = body.answers && typeof body.answers === 'object' ? body.answers : {};
      const KEYS = [
        'robloxUsername', 'discordNick', 'age', 'timezone', 'schedule', 'tenure',
        'modExperience', 'rulesRead', 'motivation', 'qualities',
        'charName', 'charTenure', 'charOrg', 'icVsOoc', 'rpTerms', 'noAbuse', 'fairRp',
        'sitNoProof', 'sitPartialClip', 'sitFriend', 'sitInsult', 'sitMistake',
        'sitReportMod', 'sitConflictInterest', 'sitBugExploit', 'sitManyReports', 'sitDoxLink'
      ];
      const answers = {};
      KEYS.forEach(k => {
        const val = clamp(rawAns[k] || '', 1500);
        need(val.length >= 1, 400, 'Заполните все обязательные поля анкеты');
        answers[k] = val;
      });
      const now = Date.now();
      const item = {
        id: nextId(db, 'modapp'),
        authorId: me.id,
        status: 'pending',
        answers,
        reviewComment: '',
        errorTags: [],
        reviewedBy: null,
        reviewedAt: null,
        createdAt: now,
        updatedAt: now
      };
      db.modApplications.unshift(item);
      if (db.modApplications.length > 500) db.modApplications.length = 500;
      wrote(me);
      realUsers(db).forEach(u => {
        if (u.id !== me.id && canReviewModApps(db, u)) {
          notifyUser(db, u.id, 'mod_app_new', 'Новая анкета на модерацию',
            `${nameOf(me)} (${answers.robloxUsername}) подал(а) анкету на модерацию.`, '#/mod-apply');
        }
      });
      return { ok: true, application: Object.assign({}, item, { author: brief(db, me.id), reviewer: null }) };
    }

    if (method === 'POST' && (m = p.match(/^\/mod-applications\/([\w-]+)\/review$/))) {
      need(canReviewModApps(db, me), 403, 'Доступно только проверяющим анкеты и администрации');
      db.modApplications = db.modApplications || [];
      const idx = db.modApplications.findIndex(a => a.id === m[1]);
      need(idx !== -1, 404, 'Анкета не найдена');
      const item = db.modApplications[idx];
      const action = String(body.action || '').trim();
      need(['approve', 'reject', 'delete', 'troll_mute', 'troll_ban'].includes(action), 400, 'Неизвестное действие');
      const target = db.users[item.authorId];
      const now = Date.now();

      if (action === 'approve') {
        item.status = 'approved';
        item.reviewComment = clamp(body.comment || 'Анкета одобрена! Ожидайте приглашения на следующий этап в Discord.', 1000);
        item.errorTags = [];
        item.reviewedBy = me.id;
        item.reviewedAt = now;
        item.updatedAt = now;
        let grantedObzvon = false;
        if (body.grantObzvonCandidate && target && !target.system && !roleIdsOf(db, target).includes(OBZVON_CANDIDATE_ROLE.id)) {
          const curExtras = Array.isArray(target.extraRoles) ? target.extraRoles.slice() : [];
          if (target.roleId !== OBZVON_CANDIDATE_ROLE.id && !curExtras.includes(OBZVON_CANDIDATE_ROLE.id)) {
            curExtras.push(OBZVON_CANDIDATE_ROLE.id);
            target.extraRoles = curExtras;
            grantedObzvon = true;
          }
        }
        if (target && !target.system) {
          notifyUser(db, target.id, 'mod_app_approved', 'Анкета на модерацию одобрена!',
            `${item.reviewComment}${grantedObzvon ? ' Вам также выдана роль «Обзваниваемый».' : ''}`, '#/mod-apply');
        }
        return {
          ok: true,
          action,
          application: Object.assign({}, item, { author: brief(db, item.authorId), reviewer: brief(db, me.id) })
        };
      }

      if (action === 'reject') {
        const reason = clamp(body.comment || '', 1000);
        const tags = Array.isArray(body.errorTags) ? body.errorTags.map(x => clamp(x, 80)).filter(Boolean).slice(0, 8) : [];
        need(reason.length >= 2 || tags.length > 0, 400, 'Укажите ошибку или причину отказа');
        item.status = 'rejected';
        item.reviewComment = reason;
        item.errorTags = tags;
        item.reviewedBy = me.id;
        item.reviewedAt = now;
        item.updatedAt = now;
        if (target && !target.system) {
          const summary = [tags.join(', '), reason].filter(Boolean).join(' — ');
          notifyUser(db, target.id, 'mod_app_rejected', 'Анкета на модерацию отклонена',
            `Причина / ошибка: ${summary}`, '#/mod-apply');
        }
        return {
          ok: true,
          action,
          application: Object.assign({}, item, { author: brief(db, item.authorId), reviewer: brief(db, me.id) })
        };
      }

      if (action === 'delete') {
        db.modApplications.splice(idx, 1);
        return { ok: true, action, deletedId: item.id };
      }

      // troll_mute или troll_ban: удаляем рофл-анкету и наказываем автора
      need(target && !target.system, 404, 'Автор анкеты не найден');
      need(target.id !== me.id, 400, 'Нельзя наказать самого себя');
      const mr = highestRole(db, me);
      const tr = highestRole(db, target);
      need(mr.id === OWNER || tr.rank < mr.rank, 403, 'Нельзя наказать участника с рангом не ниже вашего');
      const hrs = Number(body.hours || 0);
      const durMs = Number.isFinite(hrs) && hrs > 0 ? Math.min(8760, hrs) * 3600000 : 0;
      if (action === 'troll_mute') {
        target.forumMuted = true;
        if (durMs > 0) target.forumMutedUntil = now + durMs;
        else delete target.forumMutedUntil;
        target.forumMuteReason = clamp(body.reason || 'Рофл-анкета в наборе на модерацию', 200);
        notifyUser(db, target.id, 'forum_muted', 'Вам выдан мут на форуме',
          `Причина: ${target.forumMuteReason}${durMs > 0 ? ` (срок: ${hrs} ч.)` : ' (бессрочно)'}`, '#/mod-apply');
      } else {
        target.banned = true;
        if (durMs > 0) target.bannedUntil = now + durMs;
        else delete target.bannedUntil;
        target.banReason = clamp(body.reason || 'Рофл-анкета / злоупотребление набором в модерацию', 200);
      }
      db.modApplications.splice(idx, 1);
      return {
        ok: true,
        action,
        deletedId: item.id,
        targetId: target.id,
        targetName: nameOf(target),
        forumMuted: !!target.forumMuted,
        banned: !!target.banned
      };
    }
    if (method === 'POST' && (m = p.match(/^\/support\/users\/([\w-]+)\/unblock$/))) {
      need(canSupportReview(me), 403, 'Только администрация может разблокировать пользователей в поддержке');
      const target = db.users[m[1]];
      need(target && !target.system, 404, 'Пользователь не найден');
      delete target.supportBanned;
      delete target.supportBanReason;
      delete target.supportBannedAt;
      delete target.supportBannedBy;
      notifyUser(db, target.id, 'support_unblocked', 'Доступ к поддержке восстановлен',
        `Администратор ${nameOf(me)} снял ограничение на отправку обращений в поддержку.`, '#/support');
      return { ok: true, userId: target.id, supportBanned: false };
    }

    /* --- наказания (Форум <-> Discord <-> Игра) --- */
    if (GET && p === '/punishments') {
      need(me && !me.banned, 401, 'Войдите через Discord, чтобы открыть наказания');
      syncPunishmentExpiry(db);
      const canManage = canSupportReview(me);
      const myNicks = new Set([me.robloxNick, me.username].filter(Boolean).map(v => String(v).trim().toLowerCase()));
      const items = (db.punishments || [])
        .filter(item => canManage || item.userId === me.id || myNicks.has(String(item.robloxNick || '').trim().toLowerCase()))
        .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
        .slice(0, 100)
        .map(pubPunishment);
      return { canManage, items };
    }
    if (method === 'POST' && p === '/punishments') {
      need(canSupportReview(me), 403, 'Только администрация может выдавать наказания');
      const robloxNick = text(String(body.robloxNick || '').replace(/^@/, ''), 'Ник в Roblox', 2, 40);
      const type = String(body.type || 'warn').trim().toLowerCase();
      need(PUNISHMENT_TYPES.has(type), 400, 'Неизвестный тип наказания');
      const reason = text(body.reason, 'Причина', 3, 500);
      const durationMin = Math.max(0, Math.min(525600, Math.floor(Number(body.durationMin) || 0)));
      const ticketId = sanitize(body.ticketId || '', 24);
      const now = Date.now();
      const expiresAt = (type === 'ban' || type === 'mute' || type === 'jail') && durationMin > 0 ? now + durationMin * 60000 : 0;
      const seq = (db.seq = (db.seq || 1000) + 1);
      const targetUser = findUserForPunishment(db, robloxNick, body.discordId);
      const item = {
        id: 'P-' + seq,
        robloxNick,
        userId: targetUser ? targetUser.id : '',
        type,
        reason,
        durationMin,
        expiresAt,
        issuedById: me.id,
        issuedBy: nameOf(me),
        ticketId,
        source: 'forum',
        status: type === 'kick' ? 'expired' : 'active',
        revokedById: '',
        revokedBy: '',
        revokedAt: 0,
        revokeReason: '',
        createdAt: now
      };
      db.punishments = db.punishments || [];
      db.punishments.push(item);
      queueGameCommand(db, type, item);
      wrote(me);
      if (targetUser && targetUser.id !== me.id) {
        const labels = { warn: 'Предупреждение', mute: 'Мут', kick: 'Кик', jail: 'Деморган', ban: 'Бан' };
        notifyUser(db, targetUser.id, 'punishment_issued', `${labels[type]} (#${item.id})`, `Выдано ${nameOf(me)}: ${reason}`, '#/support');
      }
      return { ok: true, punishment: pubPunishment(item) };
    }
    if (method === 'POST' && (m = p.match(/^\/punishments\/([\w-]+)\/revoke$/))) {
      need(canSupportReview(me), 403, 'Только администрация может снимать наказания');
      const item = (db.punishments || []).find(x => x.id === m[1]);
      need(item, 404, 'Наказание не найдено');
      need(item.status === 'active', 409, 'Наказание уже снято или истекло');
      const revokeReason = sanitize(body.reason || 'Снято администрацией', 300);
      item.status = 'revoked';
      item.revokedById = me.id;
      item.revokedBy = nameOf(me);
      item.revokedAt = Date.now();
      item.revokeReason = revokeReason;
      const undoAction = item.type === 'ban' ? 'unban' : item.type === 'mute' ? 'unmute' : item.type === 'jail' ? 'release' : 'unwarn';
      queueGameCommand(db, undoAction, item);
      if (item.userId && item.userId !== me.id) {
        notifyUser(db, item.userId, 'punishment_revoked', `Наказание #${item.id} снято`, `${nameOf(me)} снял(а) наказание: ${revokeReason}`, '#/support');
      }
      return { ok: true, punishment: pubPunishment(item) };
    }

    if (method === 'DELETE' && (m = p.match(/^\/uploads\/([a-f0-9]{24})$/))) {
      need(me, 401, 'Войдите через Discord');
      const f = db.files && db.files[m[1]];
      need(f && f.userId === me.id && !f.postId, 404, 'Файл не найден');
      f.dead = true;
      return { ok: true };
    }

    /* --- обзор --- */
    if (GET && p === '/forum/overview') {
      const vis = db.topics.filter(t => canSee(db, me, t));
      const online = realUsers(db).filter(u => !u.banned && isOnline(u)).sort(byRank(db));
      return {
        online: online.slice(0, 30).map(u => Object.assign(brief(db, u.id), { staff: isStaffUser(db, u) })),
        stats: { online: online.length, topics: vis.length, posts: vis.reduce((n, t) => n + t.postCount, 0), users: Object.values(db.users).filter(u => !u.system && !u.pending).length },
        latest: vis.slice().sort((a, b) => b.lastPostAt - a.lastPostAt).slice(0, 6).map(t => topicRow(db, t)),
        hot: hotTopics(db, me, 6),
        team: teamList(db).slice(0, 8).map(u => Object.assign(brief(db, u.id), { online: isOnline(u) }))
      };
    }
    if (GET && p === '/forum/hot') return { topics: hotTopics(db, me, 30) };
    if (GET && p === '/forum/team') {
      const groups = [];
      teamList(db).forEach(u => {
        rolesOf(db, u).filter(isStaffRole).forEach(r => {
          let g = groups.find(x => x.role.id === r.id);
          if (!g) groups.push(g = { role: pubRole(r), members: [] });
          g.members.push(Object.assign(brief(db, u.id), { online: isOnline(u), since: u.createdAt || null, status: escapeHtml(u.status || '') }));
        });
      });
      return { groups: groups.sort((a, b) => b.role.rank - a.role.rank) };
    }
    if (GET && p === '/forum/members') {
      const count = {};
      db.posts.forEach(x => { count[x.authorId] = (count[x.authorId] || 0) + 1; });
      const s = clamp(q.q, 40).toLowerCase();
      const all = realUsers(db).filter(u => !u.banned);
      const found = all.filter(u => !s || (nameOf(u) + ' ' + (u.username || '') + ' ' + (u.displayName || '') + ' ' + (u.gameNick || '')).toLowerCase().includes(s));
      const members = found.sort(byRank(db)).slice(0, 200)
        .map(u => Object.assign(brief(db, u.id), { posts: count[u.id] || 0, since: u.createdAt || null, online: isOnline(u), lastSeenAt: u.lastSeenAt || u.lastLogin || null, status: escapeHtml(u.status || ''), gameNick: escapeHtml(u.gameNick || '') }));
      return { members, total: all.length, query: escapeHtml(s) };
    }

    /* --- профиль --- */
    if (GET && p === '/forum/profile') {
      need(me, 401, 'Войдите через Discord, чтобы редактировать профиль');
      return {
        profile: {
          forumName: escapeHtml(me.forumName || ''),
          discordName: escapeHtml(me.displayName || me.username || ''),
          status: escapeHtml(me.status || ''),
          about: escapeHtml(me.about || ''),
          gameNick: escapeHtml(me.gameNick || ''),
          accent: me.accent || '',
          avatar: me.avatar || null,
          role: pubRole(highestRole(db, me)),
          roles: rolesOf(db, me).map(pubRole),
          nameColor: me.nameColor || '',
          nameColor2: me.nameColor2 || '',
          nameAnim: !!me.nameAnim,
          roleStyle: styleOf(db, Object.assign({}, me, { nameColor: '' })),
          discord: discordOf(me)
        }
      };
    }
    if (method === 'PATCH' && p === '/forum/profile') {
      checkWrite(db, me);
      const rawName = String(body.forumName || '').trim();
      need(!rawName || rawName.length >= 2, 400, 'Ник на форуме: минимум 2 символа');
      need(!/[<>"'`]/.test(rawName), 400, 'Ник содержит недопустимые символы');
      need(rawName.length <= 32, 400, 'Ник на форуме: максимум 32 символа');
      const forumName = escapeHtml(rawName);
      if (forumName) {
        const low = rawName.toLowerCase();
        need(!Object.values(db.users).some(u => u.id !== me.id && nameOf(u).toLowerCase() === low), 400, 'Такой ник уже занят');
        need(!/администрац|владел|модератор|admin|owner/i.test(rawName) || isStaffUser(db, me), 400, 'Этот ник зарезервирован для команды проекта');
      }
      const accent = String(body.accent || '');
      need(!accent || isColor(accent), 400, 'Цвет должен быть в формате #rrggbb');
      if (String(body.about || '').trim().length > 1000) throw new HttpError(400, 'О себе: максимум 1000 симв.');
      me.forumName = forumName;
      me.status = sanitize(body.status, 80);
      me.about = sanitize(body.about, 1000);
      me.gameNick = sanitize(body.gameNick, 32);
      me.accent = accent;
      const nc = String(body.nameColor || ''), nc2 = String(body.nameColor2 || '');
      need(!nc || isColor(nc), 400, 'Цвет ника должен быть в формате #rrggbb');
      need(!nc2 || isColor(nc2), 400, 'Второй цвет ника должен быть в формате #rrggbb');
      me.nameColor = nc; me.nameColor2 = nc ? nc2 : ''; me.nameAnim = !!(nc && nc2 && body.nameAnim);
      me.profileUpdatedAt = Date.now();
      wrote(me);
      return { ok: true, user: pubUser(db, me) };
    }

    /* --- техработы (только Владелец/WebDev) --- */
    if (method === 'POST' && p === '/admin/maintenance') {
      need(canMaint(db, me), 403, 'Режим технических работ доступен только Владельцу и Web Developer');
      const on = !!body.enabled;
      db.site.maintenance = on;
      db.site.maintenanceMsg = sanitize(body.message, 300);
      db.site.maintenanceSince = on ? Date.now() : null;
      db.site.maintenanceBy = on ? me.id : '';
      return { ok: true, site: pubSite(db) };
    }
    if (method === 'POST' && p === '/admin/site') {
      need(canMaint(db, me), 403, 'Нет доступа');
      const d = clamp(body.discordUrl, 200), t = clamp(body.telegramUrl, 200);
      need(!d || isUrl(d), 400, 'Ссылка Discord должна начинаться с https://');
      need(!t || isUrl(t), 400, 'Ссылка Telegram должна начинаться с https://');
      db.site.discordUrl = d; db.site.telegramUrl = t;
      return { ok: true, site: pubSite(db) };
    }
    if (method === 'POST' && p === '/admin/ny2027') {
      need(canMaint(db, me), 403, 'Только Владелец и Web Developer могут запускать событие 2027');
      const on = body.enabled !== undefined ? !!body.enabled : !db.site.ny2027Active;
      db.site.ny2027Active = on;
      db.site.ny2027StartedAt = on ? Date.now() : null;
      db.site.ny2027By = on ? nameOf(me) : '';
      return { ok: true, site: pubSite(db) };
    }

    if (GET && (m = p.match(/^\/forum\/members\/([\w-]+)$/))) {
      const u = db.users[m[1]];
      need(u && !u.system && !u.pending && !u.banned, 404, 'Игрок не найден');
      const role = highestRole(db, u);
      const userPosts = db.posts.filter(x => x.authorId === u.id && db.topics.some(t => t.id === x.topicId && canSee(db, me, t)));
      const visibleUserTopics = db.topics.filter(t => t.authorId === u.id && canSee(db, me, t));
      const topicIds = new Set(visibleUserTopics.map(t => t.id));
      const recentTopics = db.topics.filter(t => t.authorId === u.id && canSee(db, me, t))
        .sort((a, b) => b.lastPostAt - a.lastPostAt).slice(0, 6).map(t => topicRow(db, t));
      return {
        profile: {
          id: u.id,
          name: escapeHtml(nameOf(u)),
          username: escapeHtml(u.username || ''),
          avatar: u.avatar || null,
          role: pubRole(role),
          roles: rolesOf(db, u).map(pubRole),
          since: u.createdAt || null,
          online: isOnline(u),
          lastSeenAt: u.lastSeenAt || u.lastLogin || null,
          posts: userPosts.length,
          topics: topicIds.size,
          staff: isStaffUser(db, u),
          recentTopics,
          status: escapeHtml(u.status || ''),
          about: escapeHtml(u.about || ''),
          gameNick: escapeHtml(u.gameNick || ''),
          accent: u.accent || '',
          discordName: escapeHtml(u.username || ''),
          isMe: !!me && me.id === u.id,
          canManageRoles: !!me && can(db, me, 'users') && (highestRole(db, me).id === OWNER || u.id === me.id || highestRole(db, u).rank < highestRole(db, me).rank),
          canDeleteTopics: !!me && (can(db, me, 'delete') || can(db, me, 'users')) && me.id !== u.id && (highestRole(db, me).id === OWNER || highestRole(db, u).rank < highestRole(db, me).rank),
          roleIds: roleIdsOf(db, u),
          discordRoleIds: discordRoleIdsOf(db, u),
          style: styleOf(db, u),
          discord: discordOf(u)
        }
      };
    }

    if (GET && p === '/forum/categories') {
      const cats = [];
      db.sections.slice().sort((a, b) => a.order - b.order).forEach(s => {
        let c = cats.find(x => x.title === s.cat);
        if (!c) cats.push(c = { title: escapeHtml(s.cat), sections: [] });
        const ts = db.topics.filter(t => t.sectionId === s.id && canSee(db, me, t));
        const last = ts.slice().sort((a, b) => b.lastPostAt - a.lastPostAt)[0];
        c.sections.push(Object.assign(sectionObj(db, me, s), {
          topics: ts.length, posts: ts.reduce((n, t) => n + t.postCount, 0),
          last: last ? { topicId: last.id, title: escapeHtml(last.title), author: brief(db, last.lastAuthorId).name, at: last.lastPostAt } : null
        }));
      });
      return { categories: cats };
    }

    if (GET && (m = p.match(/^\/forum\/sections\/([\w-]+)$/))) {
      const s = secOf(db, m[1]); need(s, 404, 'Раздел не найден');
      const topics = db.topics.filter(t => t.sectionId === s.id && canSee(db, me, t)).map(t => topicRow(db, t)).sort(sortTopics).slice(0, 300);
      return { section: sectionObj(db, me, s), topics };
    }

    if (GET && p === '/forum/my') {
      need(me, 401, 'Войдите через Discord, чтобы увидеть свои темы');
      return { topics: db.topics.filter(t => t.authorId === me.id).map(t => topicRow(db, t)).sort((a, b) => b.lastAt - a.lastAt) };
    }

    /* --- тема --- */
    if (GET && (m = p.match(/^\/forum\/topics\/([\w-]+)$/))) {
      const t = db.topics.find(x => x.id === m[1]); need(t, 404, 'Тема не найдена');
      if (!canSee(db, me, t)) throw new HttpError(me ? 403 : 401, me ? 'Эта тема доступна только автору и команде проекта' : 'Войдите через Discord, чтобы открыть эту тему');
      if (!q.live && (!me || me.id !== t.authorId)) t.views = (t.views || 0) + 1;
      const s = secOf(db, t.sectionId);
      const isAuthor = !!me && me.id === t.authorId;
      const posts = db.posts.filter(x => x.topicId === t.id);
      return {
        topic: Object.assign(topicRow(db, t), {
          sectionIcon: s.icon,
          can: {
            reply: !!me && !me.banned && (!t.locked || can(db, me, 'close')),
            close: can(db, me, 'close'),
            closeOwn: isAuthor && !t.locked,
            pin: can(db, me, 'pin'),
            prefix: can(db, me, 'prefix'),
            prefixOwn: isAuthor,
            rename: isAuthor || can(db, me, 'delete'),
            delete: can(db, me, 'delete') || (isAuthor && t.postCount === 1)
          }
        }),
        posts: posts.map((x, i) => {
          const a = db.users[x.authorId];
          return {
            id: x.id,
            author: brief(db, x.authorId),
            content: escapeHtml(x.content),
            attachments: filesOfPost(db, x),
            createdAt: x.createdAt,
            editedAt: x.editedAt || null,
            authorPosts: db.posts.filter(y => y.authorId === x.authorId).length,
            authorSince: a ? a.createdAt : null,
            canEdit: !!me && !me.banned && ((x.authorId === me.id && (!t.locked || can(db, me, 'close'))) || can(db, me, 'delete')),
            canDelete: !!me && i > 0 && (can(db, me, 'delete') || (x.authorId === me.id && !t.locked))
          };
        })
      };
    }

    if (method === 'POST' && p === '/forum/topics') {
      need(me, 401, 'Войдите через Discord, чтобы писать на форуме');
      refreshBanExpiry(me);
      const now = Date.now();
      if (!me.banned && !isStaffUser(db, me) && !can(db, me, 'delete')) {
        const TOPIC_COOLDOWN_MS = 60000;
        const recentAttempts = (Array.isArray(me.topicAttemptLog) ? me.topicAttemptLog : []).filter(ts => now - ts <= 300000);
        recentAttempts.push(now);
        me.topicAttemptLog = recentAttempts.slice(-20);
        const burst2m = recentAttempts.filter(ts => now - ts <= 120000).length;
        const created5m = db.topics.filter(t => t.authorId === me.id && now - t.createdAt <= 300000).length;
        if (burst2m >= 6 || created5m >= 5) {
          me.banned = true;
          me.bannedUntil = now + 86400000;
          me.banReason = 'Автоблокировка на 24 часа за подозрительный спам темами';
          const err = new HttpError(403, 'Обнаружен подозрительный спам темами. Ваш аккаунт заблокирован на 24 часа.');
          err.extra = {
            spamAutoBan: {
              userId: me.id,
              name: nameOf(me),
              username: me.username || '',
              sectionTitle: (secOf(db, body.sectionId) || {}).title || '—',
              bannedUntil: me.bannedUntil,
              attemptsIn5m: recentAttempts.length,
              createdIn5m: created5m
            }
          };
          throw err;
        }
        if (now - (me.lastTopicAt || 0) < TOPIC_COOLDOWN_MS) {
          const leftSec = Math.max(1, Math.ceil((TOPIC_COOLDOWN_MS - (now - me.lastTopicAt)) / 1000));
          throw new HttpError(429, `Подождите ${leftSec} сек. перед созданием следующей темы`);
        }
      }
      checkWrite(db, me);
      const s = secOf(db, body.sectionId); need(s, 404, 'Раздел не найден');
      need(canCreate(db, me, s), 403, 'В этом разделе темы создаёт только команда проекта');
      const files = pickFiles(db, me, body.attachments);
      const title = text(body.title, 'Заголовок', 3, 120);
      const content = text(body.content, 'Сообщение', files.length ? 0 : 1, 8000);
      let prefixId = s.defaultPrefixId || '';
      if (body.prefixId) {
        const pr = db.prefixes.find(x => x.id === body.prefixId); need(pr, 400, 'Такого префикса нет');
        need(!pr.staffOnly || can(db, me, 'prefix'), 403, 'Этот префикс ставит только команда проекта');
        prefixId = pr.id;
      }
      const id = nextId(db, 't');
      const topic = { id, sectionId: s.id, title, authorId: me.id, createdAt: now, pinned: false, locked: false, views: 0, prefixId, postCount: 1, lastPostAt: now, lastAuthorId: me.id };
      const post = { id: nextId(db, 'p'), topicId: id, authorId: me.id, content, createdAt: now, editedAt: null };
      attachFiles(files, post, topic);
      db.topics.push(topic); db.posts.push(post);
      me.lastTopicAt = now;
      wrote(me);
      const { mentionDispatch, mentionInfo } = processMentions(db, me, { content, topic });
      return { id, mentionDispatch, mentionInfo };
    }

    if (method === 'POST' && (m = p.match(/^\/forum\/topics\/([\w-]+)\/posts$/))) {
      checkWrite(db, me);
      const t = db.topics.find(x => x.id === m[1]); need(t && canSee(db, me, t), 404, 'Тема не найдена');
      need(!t.locked || can(db, me, 'close'), 403, 'Тема закрыта');
      const files = pickFiles(db, me, body.attachments);
      const content = text(body.content, 'Сообщение', files.length ? 0 : 1, 8000), now = Date.now();
      const id = nextId(db, 'p');
      const post = { id, topicId: t.id, authorId: me.id, content, createdAt: now, editedAt: null };
      attachFiles(files, post, t);
      db.posts.push(post);
      const previous = db.posts[db.posts.length - 2];
      recalc(db, t); wrote(me);
      if (t.authorId !== me.id) notifyUser(db, t.authorId, 'reply_topic', 'Ответили на вашу тему', `${nameOf(me)} ответил(а) в теме «${t.title}».`, '#/topic/' + t.id);
      if (previous && previous.authorId !== me.id && previous.authorId !== t.authorId) notifyUser(db, previous.authorId, 'reply_post', 'Ответили на ваше сообщение', `${nameOf(me)} ответил(а) в теме «${t.title}».`, '#/topic/' + t.id);
      const { mentionDispatch, mentionInfo } = processMentions(db, me, { content, topic: t });
      return { id, mentionDispatch, mentionInfo };
    }

    if (method === 'PATCH' && (m = p.match(/^\/forum\/topics\/([\w-]+)$/))) {
      need(me, 401, 'Войдите через Discord');
      const t = db.topics.find(x => x.id === m[1]); need(t && canSee(db, me, t), 404, 'Тема не найдена');
      const isAuthor = t.authorId === me.id;
      if ('title' in body) { need(isAuthor || can(db, me, 'delete'), 403, 'Нельзя переименовать эту тему'); t.title = text(body.title, 'Заголовок', 3, 120); }
      if ('locked' in body) {
        const lock = !!body.locked;
        need(can(db, me, 'close') || (lock && isAuthor), 403, lock ? 'Нет права закрывать темы' : 'Открыть тему может только команда проекта');
        if (lock && !t.locked && t.authorId !== me.id) {
          notifyUser(db, t.authorId, 'topic_closed', 'Тема закрыта', `Команда проекта закрыла вашу тему «${t.title}». Новые ответы больше не принимаются.`, '#/topic/' + t.id);
        }
        t.locked = lock;
      }
      if ('pinned' in body) { need(can(db, me, 'pin'), 403, 'Нет права закреплять темы'); t.pinned = !!body.pinned; }
      if ('prefixId' in body) {
        const id = body.prefixId || '';
        if (id) {
          const pr = db.prefixes.find(x => x.id === id); need(pr, 400, 'Такого префикса нет');
          need(can(db, me, 'prefix') || (isAuthor && !pr.staffOnly), 403, 'Этот префикс ставит только команда проекта');
        } else need(can(db, me, 'prefix') || isAuthor, 403, 'Нет права менять префикс');
        t.prefixId = id;
      }
      return { ok: true };
    }

    if (method === 'DELETE' && (m = p.match(/^\/forum\/topics\/([\w-]+)$/))) {
      need(me, 401, 'Войдите через Discord');
      const t = db.topics.find(x => x.id === m[1]); need(t && canSee(db, me, t), 404, 'Тема не найдена');
      need(can(db, me, 'delete') || (t.authorId === me.id && t.postCount === 1), 403, 'Нет права удалять эту тему');
      db.topics = db.topics.filter(x => x.id !== t.id); db.posts = db.posts.filter(x => x.topicId !== t.id);
      return { ok: true };
    }

    if (method === 'PATCH' && (m = p.match(/^\/forum\/posts\/([\w-]+)$/))) {
      need(me && !me.banned, 401, 'Войдите через Discord');
      const x = db.posts.find(y => y.id === m[1]); need(x, 404, 'Сообщение не найдено');
      const t = db.topics.find(y => y.id === x.topicId); need(t && canSee(db, me, t), 404, 'Тема не найдена');
      need(can(db, me, 'delete') || (x.authorId === me.id && (!t.locked || can(db, me, 'close'))), 403, 'Нельзя изменить это сообщение');
      const drop = Array.isArray(body.removeAttachments) ? body.removeAttachments.map(String) : [];
      const keep = (x.attachments || []).filter(id => !drop.includes(id));
      const prevContent = x.content || '';
      x.content = text(body.content, 'Сообщение', keep.length ? 0 : 1, 8000);
      x.editedAt = Date.now();
      (x.attachments || []).forEach(id => { if (drop.includes(id) && db.files[id]) db.files[id].dead = true; });
      x.attachments = keep;
      const { mentionDispatch, mentionInfo } = processMentions(db, me, { content: x.content, prevContent, topic: t });
      return { ok: true, mentionDispatch, mentionInfo };
    }

    if (method === 'DELETE' && (m = p.match(/^\/forum\/posts\/([\w-]+)$/))) {
      need(me, 401, 'Войдите через Discord');
      const x = db.posts.find(y => y.id === m[1]); need(x, 404, 'Сообщение не найдено');
      const t = db.topics.find(y => y.id === x.topicId); need(t && canSee(db, me, t), 404, 'Тема не найдена');
      need(db.posts.find(y => y.topicId === t.id) !== x, 400, 'Первое сообщение удаляется вместе с темой');
      need(can(db, me, 'delete') || (x.authorId === me.id && !t.locked), 403, 'Нельзя удалить это сообщение');
      db.posts = db.posts.filter(y => y !== x); recalc(db, t);
      return { ok: true };
    }

    /* --- управление: участники --- */
    if (GET && p === '/admin/users') {
      need(can(db, me, 'users'), 403, 'Нет доступа');
      const s = (q.q || '').toLowerCase();
      const list = Object.values(db.users).filter(u => !u.system && (!s || (nameOf(u) + ' ' + u.username + ' ' + u.id).toLowerCase().includes(s)))
        .sort((a, b) => highestRole(db, b).rank - highestRole(db, a).rank || (b.lastLogin || 0) - (a.lastLogin || 0)).slice(0, 100)
        .map(u => ({ id: u.id, name: escapeHtml(nameOf(u)), username: escapeHtml(u.username || ''), avatar: u.avatar || null, roleId: highestRole(db, u).id, roleIds: roleIdsOf(db, u), discordRoleIds: discordRoleIdsOf(db, u), banned: !!u.banned, pending: !!u.pending, lastLogin: u.lastLogin || null }));
      return { users: list };
    }

    if (method === 'POST' && (p === '/admin/users' || (m = p.match(/^\/admin\/users\/([\w-]+)\/roles?$/)))) {
      need(can(db, me, 'users'), 403, 'Нет доступа');
      const id = m ? m[1] : clamp(body.discordId, 32);
      need(/^[\w-]{3,32}$/.test(id), 400, 'Неверный Discord ID');
      let target = db.users[id];
      if (target) need(!target.system, 403, 'Системный аккаунт');
      const wanted = [...new Set((Array.isArray(body.roleIds) ? body.roleIds : [body.roleId || '']).map(String).filter(Boolean))];
      need(wanted.length <= 20, 400, 'Слишком много ролей');
      const roles = wanted.map(x => db.roles.find(r => r.id === x));
      need(roles.every(Boolean), 400, 'Такой роли нет');
      const mr = highestRole(db, me), isOwner = mr.id === OWNER;
      const manageable = r => isOwner || r.rank < mr.rank;
      const previousRoleIds = target ? roleIdsOf(db, target) : [];
      if (target) {
        need(isOwner || target.id === me.id || highestRole(db, target).rank < mr.rank, 403, 'Нельзя менять роли участника с рангом не ниже вашего');
        if (p === '/admin/users') {
          need(roles.every(manageable), 403, 'Нельзя выдать роль не ниже вашей');
          const currentManual = manualRoleIdsOf(db, target);
          setRoles(target, currentManual.concat(wanted), db);
        } else {
          const changedIds = wanted.filter(x => !previousRoleIds.includes(x)).concat(previousRoleIds.filter(x => !wanted.includes(x)));
          need(changedIds.every(x => manageable(roleOf(db, x))), 403, 'Нельзя менять роль не ниже вашей');
          if (Array.isArray(target.discordRoleIds)) {
            target.discordRoleIds = target.discordRoleIds.filter(x => wanted.includes(x) || !manageable(roleOf(db, x)));
          }
          const currentManual = manualRoleIdsOf(db, target);
          const kept = currentManual.filter(x => !manageable(roleOf(db, x)));
          const next = kept.concat(wanted.filter(x => manageable(roleOf(db, x))));
          if (previousRoleIds.includes(OWNER) && !next.includes(OWNER) && !(target.discordRoleIds || []).includes(OWNER)) {
            need(Object.values(db.users).filter(u => u.roleId === OWNER && !u.system).length > 1, 400, 'Нельзя снять роль с последнего владельца. Сначала назначьте другого');
          }
          setRoles(target, next, db);
        }
        const updated = roleIdsOf(db, target);
        if (previousRoleIds.slice().sort().join(',') !== updated.slice().sort().join(',')) {
          notifyUser(db, target.id, 'role_changed', 'Вам изменили роли', `${nameOf(me)} обновил(а) ваши роли: ${rolesOf(db, target).map(r => r.name).join(', ')}.`, '#/player/' + target.id);
        }
      } else {
        need(roles.every(manageable), 403, 'Нельзя выдать роль не ниже вашей');
        target = db.users[id] = { id, username: id, displayName: 'Ожидает первого входа', avatar: null, roleId: DEFAULT_ROLE, extraRoles: [], pending: true, createdAt: Date.now() };
        setRoles(target, wanted, db);
      }
      return { ok: true, userId: target.id, previousRoleIds, roleIds: roleIdsOf(db, target) };
    }

    if (method === 'POST' && (m = p.match(/^\/admin\/users\/([\w-]+)\/ban$/))) {
      need(can(db, me, 'users'), 403, 'Нет доступа');
      const t = db.users[m[1]]; need(t && !t.system, 404, 'Участник не найден');
      need(t.id !== me.id, 400, 'Нельзя заблокировать себя');
      const mr = highestRole(db, me);
      need(mr.id === OWNER || highestRole(db, t).rank < mr.rank, 403, 'Нельзя заблокировать участника с рангом не ниже вашего');
      t.banned = !!body.banned;
      if (t.banned) {
        const hrs = Number(body.hours || 0);
        if (Number.isFinite(hrs) && hrs > 0) t.bannedUntil = Date.now() + Math.min(8760, hrs) * 3600000;
        else delete t.bannedUntil;
        const rsn = clamp(body.reason || '', 200);
        if (rsn) t.banReason = rsn;
        else delete t.banReason;
      } else {
        delete t.bannedUntil;
        delete t.banReason;
      }
      return {
        ok: true,
        targetId: t.id,
        targetName: nameOf(t),
        targetUsername: t.username || '',
        banned: t.banned,
        bannedUntil: t.bannedUntil || null,
        banReason: t.banReason || ''
      };
    }

    if (method === 'POST' && (m = p.match(/^\/admin\/users\/([\w-]+)\/mute$/))) {
      need(can(db, me, 'users') || canReviewModApps(db, me), 403, 'Нет доступа');
      const t = db.users[m[1]]; need(t && !t.system, 404, 'Участник не найден');
      need(t.id !== me.id, 400, 'Нельзя выдать мут себе');
      const mr = highestRole(db, me);
      need(mr.id === OWNER || highestRole(db, t).rank < mr.rank, 403, 'Нельзя выдать мут участнику с рангом не ниже вашего');
      t.forumMuted = !!body.muted;
      if (t.forumMuted) {
        const hrs = Number(body.hours || 0);
        if (Number.isFinite(hrs) && hrs > 0) t.forumMutedUntil = Date.now() + Math.min(8760, hrs) * 3600000;
        else delete t.forumMutedUntil;
        const rsn = clamp(body.reason || 'Нарушение правил форума', 200);
        t.forumMuteReason = rsn;
      } else {
        delete t.forumMutedUntil;
        delete t.forumMuteReason;
      }
      return {
        ok: true,
        targetId: t.id,
        targetName: nameOf(t),
        forumMuted: t.forumMuted,
        forumMutedUntil: t.forumMutedUntil || null,
        forumMuteReason: t.forumMuteReason || ''
      };
    }

    if (method === 'POST' && (m = p.match(/^\/admin\/users\/([\w-]+)\/delete-topics$/))) {
      need(can(db, me, 'delete') || can(db, me, 'users'), 403, 'Нет доступа');
      const t = db.users[m[1]]; need(t && !t.system, 404, 'Участник не найден');
      const mr = highestRole(db, me);
      if (t.id !== me.id) need(mr.id === OWNER || highestRole(db, t).rank < mr.rank, 403, 'Нельзя удалить темы участника с рангом не ниже вашего');
      const targetTopics = db.topics.filter(x => x.authorId === t.id);
      const topicIds = new Set(targetTopics.map(x => x.id));
      const deletedTopics = targetTopics.length;
      const deletedPosts = db.posts.filter(x => topicIds.has(x.topicId)).length;
      if (deletedTopics) {
        db.topics = db.topics.filter(x => !topicIds.has(x.id));
        db.posts = db.posts.filter(x => !topicIds.has(x.topicId));
        for (const f of Object.values(db.files || {})) {
          if (f && topicIds.has(f.topicId)) f.dead = true;
        }
        if (Array.isArray(db.notifications)) {
          db.notifications = db.notifications.filter(n => !topicIds.has(n.topicId));
        }
      }
      return { ok: true, targetId: t.id, targetName: nameOf(t), targetUsername: t.username || '', deletedTopics, deletedPosts };
    }

    if (method === 'POST' && (m = p.match(/^\/admin\/users\/([\w-]+)\/delete-all$/))) {
      need(can(db, me, 'delete') || can(db, me, 'users'), 403, 'Нет доступа');
      const t = db.users[m[1]]; need(t && !t.system, 404, 'Участник не найден');
      const mr = highestRole(db, me);
      if (t.id !== me.id) need(mr.id === OWNER || highestRole(db, t).rank < mr.rank, 403, 'Нельзя удалить материалы участника с рангом не ниже вашего');

      const targetTopics = (db.topics || []).filter(x => x.authorId === t.id);
      const topicIds = new Set(targetTopics.map(x => x.id));
      const deletedTopics = targetTopics.length;

      const removedPostIds = new Set();
      const touchedTopicIds = new Set();
      let deletedPosts = 0;
      const nextPosts = [];
      for (const x of (db.posts || [])) {
        if (topicIds.has(x.topicId) || x.authorId === t.id) {
          removedPostIds.add(x.id);
          deletedPosts++;
          if (!topicIds.has(x.topicId)) touchedTopicIds.add(x.topicId);
        } else {
          nextPosts.push(x);
        }
      }
      db.posts = nextPosts;

      const emptyTopicIds = new Set();
      if (touchedTopicIds.size) {
        const postsByTopic = new Map();
        for (const x of db.posts) {
          if (!touchedTopicIds.has(x.topicId)) continue;
          let arr = postsByTopic.get(x.topicId);
          if (!arr) { arr = []; postsByTopic.set(x.topicId, arr); }
          arr.push(x);
        }
        for (const topic of (db.topics || [])) {
          if (!touchedTopicIds.has(topic.id)) continue;
          const arr = postsByTopic.get(topic.id) || [];
          if (!arr.length) {
            emptyTopicIds.add(topic.id);
          } else {
            arr.sort((a, b) => a.createdAt - b.createdAt);
            const last = arr[arr.length - 1];
            topic.postCount = arr.length;
            topic.lastPostAt = last.createdAt;
            topic.lastAuthorId = last.authorId;
          }
        }
      }
      const allRemovedTopicIds = new Set([...topicIds, ...emptyTopicIds]);
      const finalDeletedTopics = deletedTopics + emptyTopicIds.size;
      if (allRemovedTopicIds.size) {
        db.topics = (db.topics || []).filter(x => !allRemovedTopicIds.has(x.id));
      }

      for (const f of Object.values(db.files || {})) {
        if (f && (f.userId === t.id || allRemovedTopicIds.has(f.topicId) || removedPostIds.has(f.postId))) {
          f.dead = true;
        }
      }

      const prevTickets = Array.isArray(db.supportTickets) ? db.supportTickets.length : 0;
      if (Array.isArray(db.supportTickets)) {
        db.supportTickets = db.supportTickets.filter(x => x && x.userId !== t.id && x.discordId !== t.id);
      }
      const deletedTickets = prevTickets - (Array.isArray(db.supportTickets) ? db.supportTickets.length : 0);

      let deletedMedia = 0;
      if (Array.isArray(db.mediaSubmissions)) {
        const keepMedia = [];
        for (const s of db.mediaSubmissions) {
          if (s && s.userId === t.id) {
            deletedMedia++;
            if (s.fileId && db.files && db.files[s.fileId]) db.files[s.fileId].dead = true;
          } else {
            keepMedia.push(s);
          }
        }
        db.mediaSubmissions = keepMedia;
      }

      const prevReq = Array.isArray(db.radioRequests) ? db.radioRequests.length : 0;
      if (Array.isArray(db.radioRequests)) {
        db.radioRequests = db.radioRequests.filter(x => x && x.userId !== t.id);
      }
      const deletedRadioRequests = prevReq - (Array.isArray(db.radioRequests) ? db.radioRequests.length : 0);

      const prevGreet = Array.isArray(db.radioGreetings) ? db.radioGreetings.length : 0;
      if (Array.isArray(db.radioGreetings)) {
        db.radioGreetings = db.radioGreetings.filter(x => x && x.userId !== t.id);
      }
      const deletedRadioGreetings = prevGreet - (Array.isArray(db.radioGreetings) ? db.radioGreetings.length : 0);

      const prevRep = Array.isArray(db.radioReports) ? db.radioReports.length : 0;
      if (Array.isArray(db.radioReports)) {
        db.radioReports = db.radioReports.filter(x => x && x.userId !== t.id);
      }
      const deletedRadioReports = prevRep - (Array.isArray(db.radioReports) ? db.radioReports.length : 0);

      if (Array.isArray(db.notifications)) {
        db.notifications = db.notifications.filter(n => n && n.userId !== t.id && n.authorId !== t.id && !allRemovedTopicIds.has(n.topicId));
      }

      const totalDeleted = finalDeletedTopics + deletedPosts + deletedTickets + deletedMedia + deletedRadioRequests + deletedRadioGreetings + deletedRadioReports;
      return {
        ok: true,
        targetId: t.id,
        targetName: nameOf(t),
        targetUsername: t.username || '',
        deletedTopics: finalDeletedTopics,
        deletedPosts,
        deletedTickets,
        deletedMedia,
        deletedRadioRequests,
        deletedRadioGreetings,
        deletedRadioReports,
        totalDeleted
      };
    }

    /* --- управление: настройки --- */
    if (GET && p === '/admin/config') {
      need(can(db, me, 'settings'), 403, 'Нет доступа');
      return { roles: db.roles, prefixes: db.prefixes, sections: db.sections.slice().sort((a, b) => a.order - b.order), perms: PERMS, discordRoleMap: db.discordRoleMap || {} };
    }

    if (method === 'POST' && p === '/admin/roles') {
      need(can(db, me, 'settings'), 403, 'Нет доступа');
      const name = text(body.name, 'Название роли', 2, 30);
      const emoji = sanitize(body.emoji || '', 8);
      need(isColor(body.color), 400, 'Цвет должен быть в формате #rrggbb');
      need(!/[<>"'`]/.test(String(body.emoji || '')), 400, 'Некорректный значок роли');
      const color2 = String(body.color2 || '');
      need(!color2 || isColor(color2), 400, 'Второй цвет должен быть в формате #rrggbb');
      const anim = !!(color2 && body.anim);
      const mr = highestRole(db, me);
      let r = body.id && db.roles.find(x => x.id === body.id);
      if (r && r.id === OWNER) {
        // Роль Владельца можно менять только владельцу.
        need(mr.id === OWNER, 403, 'Менять роль Владельца может только Владелец');
        r.name = name; r.color = body.color; r.color2 = color2; r.anim = anim; r.emoji = emoji;
        return { ok: true };
      }
      const rank = parseInt(body.rank, 10);
      need(rank >= 1 && rank <= 99, 400, 'Ранг роли — число от 1 до 99');
      need(mr.id === OWNER || rank < mr.rank, 403, 'Нельзя создать роль не ниже вашей');
      const perms = (Array.isArray(body.perms) ? body.perms : []).filter(x => PERMS[x]);
      const hasDiscordRoleId = body.discordRoleId !== undefined;
      const discordRoleId = hasDiscordRoleId ? String(body.discordRoleId || '').trim() : '';
      need(!discordRoleId || isDiscordId(discordRoleId), 400, 'Неверный ID роли Discord');
      if (!r) { r = { id: 'r' + (db.seq++), name, emoji, color: body.color, color2, anim, rank, perms }; db.roles.push(r); }
      else { r.name = name; r.emoji = emoji; r.color = body.color; r.color2 = color2; r.anim = anim; r.rank = rank; r.perms = perms; }
      if (hasDiscordRoleId) {
        db.discordRoleMap = db.discordRoleMap || {};
        for (const [dId, fId] of Object.entries(db.discordRoleMap)) {
          if (fId === r.id) delete db.discordRoleMap[dId];
        }
        if (discordRoleId) db.discordRoleMap[discordRoleId] = r.id;
      }
      Object.values(db.users).forEach(u => { if (u.extraRoles && u.extraRoles.length) setRoles(u, manualRoleIdsOf(db, u), db); });
      return { ok: true, id: r.id, discordRoleMap: db.discordRoleMap || {} };
    }
    if (method === 'DELETE' && (m = p.match(/^\/admin\/roles\/([\w-]+)$/))) {
      need(can(db, me, 'settings'), 403, 'Нет доступа');
      need(m[1] !== OWNER && m[1] !== DEFAULT_ROLE && m[1] !== 'webdev', 400, 'Эту роль нельзя удалить');
      need(db.roles.some(r => r.id === m[1]), 404, 'Роль не найдена');
      db.roles = db.roles.filter(r => r.id !== m[1]);
      if (db.discordRoleMap) {
        for (const [dId, fId] of Object.entries(db.discordRoleMap)) {
          if (fId === m[1]) delete db.discordRoleMap[dId];
        }
      }
      Object.values(db.users).forEach(u => {
        if (u.roleId === m[1] || (u.extraRoles || []).includes(m[1])) setRoles(u, manualRoleIdsOf(db, u), db);
        if (Array.isArray(u.discordRoleIds)) u.discordRoleIds = u.discordRoleIds.filter(id => id !== m[1]);
      });
      return { ok: true };
    }

    if (method === 'POST' && p === '/admin/prefixes') {
      need(can(db, me, 'settings'), 403, 'Нет доступа');
      const name = text(body.name, 'Название префикса', 2, 24);
      need(isColor(body.color), 400, 'Цвет должен быть в формате #rrggbb');
      let x = body.id && db.prefixes.find(y => y.id === body.id);
      if (!x) { x = { id: 'x' + (db.seq++) }; db.prefixes.push(x); }
      x.name = name; x.color = body.color; x.staffOnly = !!body.staffOnly;
      return { ok: true, id: x.id };
    }
    if (method === 'DELETE' && (m = p.match(/^\/admin\/prefixes\/([\w-]+)$/))) {
      need(can(db, me, 'settings'), 403, 'Нет доступа');
      need(db.prefixes.some(x => x.id === m[1]), 404, 'Префикс не найден');
      db.prefixes = db.prefixes.filter(x => x.id !== m[1]);
      db.topics.forEach(t => { if (t.prefixId === m[1]) t.prefixId = ''; });
      db.sections.forEach(s => { if (s.defaultPrefixId === m[1]) s.defaultPrefixId = ''; });
      return { ok: true };
    }

    if (method === 'POST' && p === '/admin/sections') {
      need(can(db, me, 'settings'), 403, 'Нет доступа');
      const title = text(body.title, 'Название раздела', 2, 60), cat = text(body.cat, 'Категория', 2, 40);
      const desc = sanitize(body.desc, 200), icon = sanitize(body.icon, 4) || '💬', template = sanitize(body.template, 2000);
      const order = parseInt(body.order, 10); need(order >= 0 && order <= 9999, 400, 'Порядок — число от 0 до 9999');
      const dp = body.defaultPrefixId || ''; need(!dp || db.prefixes.some(x => x.id === dp), 400, 'Такого префикса нет');
      let s = body.id && secOf(db, body.id);
      if (!s) { s = { id: 's' + (db.seq++) }; db.sections.push(s); }
      Object.assign(s, { title, cat, desc, icon, template, order, staffOnly: !!body.staffOnly, private: !!body.private, defaultPrefixId: dp });
      return { ok: true, id: s.id };
    }
    if (method === 'DELETE' && (m = p.match(/^\/admin\/sections\/([\w-]+)$/))) {
      need(can(db, me, 'settings'), 403, 'Нет доступа');
      need(secOf(db, m[1]), 404, 'Раздел не найден');
      const ids = new Set(db.topics.filter(t => t.sectionId === m[1]).map(t => t.id));
      db.topics = db.topics.filter(t => !ids.has(t.id)); db.posts = db.posts.filter(x => !ids.has(x.topicId));
      db.sections = db.sections.filter(s => s.id !== m[1]);
      return { ok: true };
    }

    throw new HttpError(404, 'Не найдено');
  }

  /* ---------- вход через Discord ---------- */
  function upsertDiscordUser(db, profile, ownerId) {
    if (!profile || !isDiscordId(profile.id)) throw new HttpError(400, 'Неверный Discord ID');
    const validOwner = isDiscordId(ownerId);
    let u = db.users[profile.id];
    const now = Date.now();
    if (!u) u = db.users[profile.id] = { id: profile.id, roleId: validOwner && profile.id === ownerId ? OWNER : DEFAULT_ROLE, createdAt: now, notifSeenAt: now };
    u.username = cleanText(profile.username, 40);
    u.displayName = cleanText(profile.displayName || profile.username, 40);
    u.avatar = profile.avatar || null;
    u.pending = false;
    u.lastLogin = now;
    applyDiscord(u, profile);
    if (validOwner && profile.id === ownerId && !Object.values(db.users).some(x => x.roleId === OWNER && !x.system && x.id !== u.id)) u.roleId = OWNER;
    return u;
  }

  /** Применяет данные из Discord. u должен существовать и не быть system. */
  function applyDiscord(u, d) {
    if (!u || u.system || !d) return u;
    const okUrl = s => typeof s === 'string' && /^https:\/\/cdn\.discordapp\.com\//.test(s) ? s : null;
    if ('avatar' in d && d.avatar !== undefined) u.avatar = okUrl(d.avatar) || d.avatar || null;
    if ('username' in d && d.username) u.username = cleanText(d.username, 40);
    if ('displayName' in d && d.displayName) u.displayName = cleanText(d.displayName, 40);
    if ('deco' in d) u.dDeco = okUrl(d.deco);
    if ('banner' in d) u.dBanner = okUrl(d.banner);
    if ('accent' in d) u.dAccent = isColor(d.accent) ? d.accent : '';
    if ('badges' in d) u.dBadges = Array.isArray(d.badges) ? d.badges.filter(b => /^[a-z_]{2,32}$/.test(b)).slice(0, 16) : [];
    if ('nitro' in d) u.dNitro = !!d.nitro;
    if ('gtag' in d) u.dTag = d.gtag && d.gtag.tag ? { tag: cleanText(d.gtag.tag, 8), badge: okUrl(d.gtag.badge) } : null;
    u.dSyncedAt = Date.now();
    return u;
  }

  function registerLocalUser(db, opts) {
    throw new HttpError(410, 'Регистрация по почте отключена. Войдите через Discord.');
    const username = cleanText(opts && opts.username, 32);
    const email = String(opts && opts.email || '').trim().toLowerCase();
    const passwordHash = String(opts && opts.passwordHash || '');
    if (!username || username.length < 3) throw new HttpError(400, 'Логин должен быть не короче 3 символов');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 120) throw new HttpError(400, 'Укажите корректный email');
    if (!passwordHash) throw new HttpError(400, 'Пароль обязателен');
    const unameLow = username.toLowerCase();
    const dup = Object.values(db.users || {}).find(x =>
      (x.email && String(x.email).toLowerCase() === email) ||
      (x.username && String(x.username).toLowerCase() === unameLow)
    );
    if (dup) {
      if (dup.email && String(dup.email).toLowerCase() === email) throw new HttpError(409, 'Этот email уже зарегистрирован');
      throw new HttpError(409, 'Этот логин уже занят');
    }
    const now = Date.now();
    const id = 'loc_' + nextId(db, 'u');
    const u = {
      id,
      username,
      displayName: username,
      email,
      passwordHash,
      avatar: null,
      roleId: DEFAULT_ROLE,
      pending: false,
      createdAt: now,
      lastLogin: now,
      notifSeenAt: now
    };
    db.users[id] = u;
    return u;
  }

  function findLocalUser(db, identifier) {
    const q = String(identifier || '').trim().toLowerCase();
    if (!q) return null;
    return Object.values(db.users || {}).find(u =>
      !u.system && u.passwordHash && (
        (u.email && String(u.email).toLowerCase() === q) ||
        (u.username && String(u.username).toLowerCase() === q)
      )
    ) || null;
  }

  return {
    PERMS,
    seed,
    migrate,
    handle,
    upsertDiscordUser,
    registerLocalUser,
    findLocalUser,
    applyDiscord,
    syncDiscordRoles,
    HttpError,
    uploadGate,
    addFile,
    fileAccess,
    gcFiles,
    canManageRadio,
    canHostRadio,
    isObzvonHost,
    isObzvonCandidate,
    createSystemNotification,
    syncPunishmentExpiry,
    queueGameCommand,
    findUserForPunishment,
    pubPunishment,
    MAX_ATT
  };
});