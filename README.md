# Форум Podolsk RP

Нужен только Node.js 18 или новее. Устанавливать пакеты не нужно.

## Структура
    server.js         сервер: вход через Discord, API, раздача файлов
    .env.example      образец настроек
    public/index.html страница и стили
    public/app.js     интерфейс
    public/core.js    логика форума (общая для сервера и демо)
    public/rules.js   текст правил
    public/logo.png   логотип (добавьте свой файл)
    public/cover.jpg  фон экрана входа (добавьте свой файл)
    data/forum.json   база, создаётся при первом запуске

## Посмотреть без настройки
Откройте public/index.html в браузере: включится демо-режим с выбором роли.

## Запуск с входом через Discord
1. https://discord.com/developers/applications → New Application → OAuth2.
2. Скопируйте Client ID и Client Secret.
3. В Redirects добавьте: http://localhost:3000/auth/discord/callback
   (на хостинге — ваш BASE_URL + /auth/discord/callback).
4. Скопируйте .env.example в .env и заполните. Свой ID: Discord → Настройки →
   Расширенные → Режим разработчика, затем правой кнопкой по себе → Копировать ID.
5. Запустите: node server.js
6. Откройте адрес из BASE_URL и войдите.

## На хостинге
- Используйте HTTPS и укажите BASE_URL вида https://ваш-домен.
- За обратным прокси передавайте исходный заголовок Host.
- Регулярно копируйте data/forum.json — это вся база.
- Запускайте только один экземпляр сервера.
