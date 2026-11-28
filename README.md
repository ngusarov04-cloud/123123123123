# Форум Podolsk RP

Нужен только Node.js 18 или новее. Устанавливать пакеты не нужно.

## Структура
    server.js         сервер: вход через Discord, API, раздача файлов
    .env.example      образец настроек
    public/index.html страница и стили
    public/app.js     интерфейс
    public/core.js    логика форума (общая для сервера и демо)
    public/rules.js   текст правил
    public/logo.png   значок (аватарка игры)
    public/avatar.jpg картинка экрана входа
    public/cover.jpg  фон и баннер
    setup.js          настройка входа через Discord
    data/forum.json   база, создаётся при первом запуске

## Посмотреть без настройки
Откройте public/index.html в браузере: включится демо-режим с выбором роли.

## Вход через Discord
1. https://discord.com/developers/applications → New Application → OAuth2.
2. Запустите мастер: `node setup.js` (на Windows можно дважды нажать start.bat).
   Он спросит адрес форума, Client ID, Client Secret и ваш Discord ID,
   проверит ключи и создаст файл .env.
3. Добавьте в OAuth2 → Redirects адрес, который покажет мастер
   (для своего компьютера: http://localhost:3000/auth/discord/callback) и сохраните.
4. Запустите `node server.js` и откройте адрес форума.

Свой ID: Discord → Настройки → Расширенные → Режим разработчика, затем правой
кнопкой по себе → «Копировать ID пользователя».

Входить могут только участники Discord-сервера из DISCORD_INVITE
(отключается строкой REQUIRE_GUILD=false в .env).
Client Secret никому не отправляйте.

## На хостинге
- Используйте HTTPS и укажите BASE_URL вида https://ваш-домен.
- За обратным прокси передавайте исходный заголовок Host.
- Регулярно копируйте data/forum.json — это вся база.
- Запускайте только один экземпляр сервера.
