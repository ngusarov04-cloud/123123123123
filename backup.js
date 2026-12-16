'use strict';
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const BACKUP_DIR = path.join(__dirname, 'backups');
const WEBHOOK_URL = process.env.BACKUP_WEBHOOK_URL || ''; // ссылка на вебхук Discord
const DATABASE_URL = process.env.DATABASE_URL || '';

if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, { recursive: true });

(async () => {
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dumpFile = path.join(BACKUP_DIR, `backup-${timestamp}.dump`);

  try {
    if (DATABASE_URL) {
      console.log('Делаю дамп PostgreSQL...');
      execSync(`pg_dump "${DATABASE_URL}" --format=custom --no-owner --file="${dumpFile}"`, { stdio: 'inherit' });
    } else {
      const localFile = path.join(__dirname, 'data', 'forum.json');
      if (!fs.existsSync(localFile)) throw new Error('Нет ни DATABASE_URL, ни data/forum.json');
      fs.copyFileSync(localFile, dumpFile);
      console.log('Скопирован локальный forum.json');
    }

    if (!WEBHOOK_URL) {
      console.log('BACKUP_WEBHOOK_URL не задан — бэкап сохранён локально:', dumpFile);
      return;
    }

    console.log('Отправляю в Discord...');
    const form = new FormData();
    form.append('payload_json', JSON.stringify({ content: `📦 Бэкап базы: ${path.basename(dumpFile)}` }));
    form.append('file', new Blob([fs.readFileSync(dumpFile)], { type: 'application/octet-stream' }), path.basename(dumpFile));

    const res = await fetch(WEBHOOK_URL, { method: 'POST', body: form });
    if (!res.ok) throw new Error(`Discord HTTP ${res.status}`);
    console.log('✅ Бэкап отправлен в Discord');
  } catch (e) {
    console.error('❌ Ошибка бэкапа:', e.message);
    process.exit(1);
  }
})();