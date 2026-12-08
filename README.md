# Lemon Clicker

Браузерная кликер-игра: вход через официальный Roblox OAuth, питомцы и яйца, Rebirth, рейтинг, поддержка с перепиской, запросы на возврат, закрытая админ-панель.

Главный разработчик: **borbores11**

## Что внутри

| Файл | Назначение |
|---|---|
| `server.js` | Сервер: Roblox OAuth (PKCE), вся игровая логика, SQLite, тикеты, админ-API |
| `public/index.html` | Игра целиком (интерфейс, анимации, звуки, админ-панель) |
| `package.json` | Зависимости и команда запуска (`npm start`) |
| `railway.json` | Настройки деплоя на Railway |
| `.env.example` | Пример переменных окружения |
| `.nvmrc`, `.gitignore` | Версия Node и список игнорируемых файлов |

Всё важное считает сервер: клики (с лимитом скорости), покупки, Rebirth, яйца (честные шансы), множители питомцев, награды. Браузер только показывает данные и отправляет действия.

## Шаг 1. Приложение Roblox OAuth

1. Откройте https://create.roblox.com/dashboard/credentials и нажмите **Create OAuth 2.0 App**.
2. Запишите **Client ID** и создайте **Client Secret** (показывается один раз).
3. **Redirect URL**: `https://ВАШ-ДОМЕН/auth/callback` (домен появится на шаге 3, потом вернётесь и впишете). Для локальных тестов: `http://localhost:3000/auth/callback`.
4. **Scopes**: `openid` и `profile`.
5. Пока приложение не прошло проверку Roblox, войти могут только владелец приложения и те, кому Roblox разрешил доступ. Для публичного запуска отправьте приложение на проверку в том же разделе.

### Roblox User ID администратора

Админ определяется **по числовому User ID**, не по нику. Откройте профиль borbores11 на roblox.com: в адресе `roblox.com/users/ЧИСЛО/profile`. Это число и есть `ADMIN_ROBLOX_ID`.

## Шаг 2. Загрузка на GitHub

```bash
cd lemon-clicker
git init
git add .
git commit -m "Lemon Clicker"
git branch -M main
git remote add origin https://github.com/ВАШ_НИК/lemon-clicker.git
git push -u origin main
```

Файл `.env` в репозиторий не попадёт (он в `.gitignore`). Секреты хранятся только в переменных Railway.

## Шаг 3. Деплой на Railway

1. На https://railway.com: **New Project → Deploy from GitHub repo**, выберите репозиторий.
2. Откройте сервис → **Variables** и добавьте:

| Переменная | Значение |
|---|---|
| `ROBLOX_CLIENT_ID` | Client ID из шага 1 |
| `ROBLOX_CLIENT_SECRET` | Client Secret из шага 1 |
| `ADMIN_ROBLOX_ID` | числовой User ID borbores11 |
| `BASE_URL` | `https://ВАШ-ДОМЕН.up.railway.app` (без слеша в конце) |
| `DB_PATH` | `/data/lemon.db` |

3. **Settings → Networking → Generate Domain**. Скопируйте домен в `BASE_URL`, затем вставьте `https://домен/auth/callback` в Redirect URL приложения Roblox.
4. **Важно, чтобы прогресс не пропадал:** сервис → **Volumes → New Volume**, Mount Path: `/data`. Без тома SQLite-файл стирается при каждом деплое.
5. Дождитесь деплоя. Откройте домен: должен появиться экран **Continue with Roblox**.

Порт Railway задаёт сам (переменная `PORT` уже учтена).

## Локальный запуск

```bash
npm install
cp .env.example .env      # заполните значения
export $(grep -v '^#' .env | xargs)
npm start                 # http://localhost:3000
```

Для проверки без Roblox-ключей можно временно поставить `DEV_LOGIN=1` и `ADMIN_ROBLOX_ID=dev-1`, затем открыть `/auth/dev?id=1&name=Tester`. **Никогда не включайте `DEV_LOGIN` на Railway.**

## Админ-панель

Кнопка с короной слева вверху видна только владельцу, и каждый запрос проверяется на сервере по Roblox User ID. Разделы: Dashboard, Players (валюта, питомцы, уровни, доступ к Auto Click/Auto Rebirth, бан), Game (цены, яйца, шансы, множители в JSON), Support, Refunds (внутренние заметки не видны игроку), Admin Abuse (события, множители, объявления, эффекты, бонус всем; всё с подтверждением и журналом), Log.

## Game Passes и возвраты

Покупки пока не подключены: кнопки Shop показывают «This will be available for purchase later». Доступ к Auto Click и Auto Rebirth выдаётся из админ-панели (Players → Access). Позже можно подключить официальные Roblox-покупки и выставлять эти флаги после проверки права на пасс. Заявки на возврат это только запросы на рассмотрение; реальные возвраты выполняются через официальные механизмы Roblox.

## Безопасность

- Пароль Roblox на сайте не запрашивается, вход только через официальный OAuth с PKCE.
- Игрок определяется по Roblox User ID, не по нику.
- Сессия в HttpOnly-cookie, POST-запросы требуют служебный заголовок (защита от CSRF).
- Клики ограничены по скорости, баланс и покупки считаются только на сервере.
- Секреты есть только в переменных окружения.
