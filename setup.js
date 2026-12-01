'use strict';
/* Мастер настройки входа через Discord:  node setup.js
   Спрашивает данные приложения, проверяет ключи и записывает .env */
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const FILE = path.join(__dirname, '.env');

(async () => {
  const source = fs.existsSync(FILE) ? FILE : path.join(__dirname, '.env.example');
  let text = fs.readFileSync(source, 'utf8');
  const read = k => (text.match(new RegExp('^' + k + '=(.*)$', 'm')) || [, ''])[1].trim();
  const write = (k, v) => {
    const re = new RegExp('^' + k + '=.*$', 'm');
    text = re.test(text) ? text.replace(re, () => k + '=' + v) : text.trimEnd() + '\n' + k + '=' + v + '\n';
  };
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const lines = rl[Symbol.asyncIterator]();
  async function ask(key, label, valid, hint) {
    for (;;) {
      const old = read(key);
      const shown = old && key === 'DISCORD_CLIENT_SECRET' ? 'уже задан' : old;
      process.stdout.write(`${label}${shown ? ` [Enter — ${shown}]` : ''}: `);
      const next = await lines.next();
      if (next.done) { console.log('\nНастройка прервана, .env не изменён.'); process.exit(1); }
      const v = next.value.trim() || old;
      if (valid(v)) { write(key, v); return v; }
      console.log('  ' + hint);
    }
  }
  console.log('\nНастройка входа через Discord');
  console.log('Приложение создаётся здесь: https://discord.com/developers/applications\n');
  const base = await ask('BASE_URL', 'Адрес форума', v => /^https?:\/\/[^\s/]+(:\d+)?\/?$/.test(v), 'Пример: http://localhost:3000 или https://forum.example.ru');
  const url = base.replace(/\/$/, '');
  write('BASE_URL', url);
  const port = new URL(url).port;
  if (/\/\/(localhost|127\.0\.0\.1)/.test(url) && port) write('PORT', port);
  console.log(`\nВ приложении Discord откройте OAuth2 → Redirects, добавьте и сохраните:\n  ${url}/auth/discord/callback\n`);
  const id = await ask('DISCORD_CLIENT_ID', 'Client ID', v => /^\d{15,22}$/.test(v), 'Client ID состоит из 15–22 цифр.');
  const secret = await ask('DISCORD_CLIENT_SECRET', 'Client Secret', v => /^[\w-]{20,}$/.test(v), 'Скопируйте Client Secret целиком (кнопка Reset Secret).');
  await ask('OWNER_DISCORD_ID', 'Ваш Discord ID (владелец форума)', v => /^\d{15,22}$/.test(v), 'Режим разработчика → правой кнопкой по себе → «Копировать ID пользователя».');
  rl.close();
  fs.writeFileSync(FILE, text);
  console.log('\nФайл .env сохранён. Проверяю ключи…');
  try {
    const api = (process.env.DISCORD_API || 'https://discord.com/api/v10').replace(/\/$/, '');
    const r = await fetch(api + '/oauth2/token', {
      method: 'POST', signal: AbortSignal.timeout(10000),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: 'Basic ' + Buffer.from(id + ':' + secret).toString('base64') },
      body: new URLSearchParams({ grant_type: 'client_credentials', scope: 'identify' })
    });
    if (r.ok) console.log('✔ Discord принял Client ID и Client Secret.');
    else if (r.status === 401 || r.status === 400) console.log('✖ Discord не принял ключи (' + r.status + '). Проверьте их и запустите настройку ещё раз.');
    else console.log('⚠ Проверить не удалось: Discord ответил ' + r.status + '.');
  } catch { console.log('⚠ Проверить не удалось: нет связи с Discord.'); }
  console.log(`\nАдрес для Redirects: ${url}/auth/discord/callback\nЗапуск форума: node server.js\n`);
})();
