# Snichat — контракт миграции авторизации и API

Документ основан на текущем `server.js` из `main`. Он фиксирует несовместимости, которые нельзя обходить упрощённой заменой URL.

## Критическая несовместимость авторизации

Текущий Snichat использует собственную авторизацию:
- телефон — ключ пользователя;
- пароль — Node.js `crypto.scrypt` с индивидуальной солью;
- в Upstash лежат `salt`, `passwordHash`, SHA-256-хеши сессионных токенов;
- клиент отправляет `{me,tok,...}` в POST API, а SSE получает `me` и `tok` в query string.

Supabase Auth не принимает текущие scrypt-хеши как готовые пароли. Нельзя просто включить RLS и заменить запросы на Supabase JS.

### Безопасный переход для существующих аккаунтов

Предлагаемая схема для проверки на отдельном тестовом проекте:
1. При экспорте старой базы перенести `phone`, `salt`, `passwordHash` в отдельную закрытую таблицу `legacy_credentials`; не переносить хеши в доступные клиенту таблицы.
2. При первом входе Edge Function принимает телефон и пароль по HTTPS, проверяет старый scrypt-хеш с constant-time сравнением.
3. После успешной проверки Edge Function создаёт или обновляет пользователя Supabase Auth с подтверждённым внутренним email-идентификатором, построенным из нормализованного телефона и отдельного контролируемого домена приложения. Секреты остаются только в Edge Function.
4. Edge Function возвращает обычную Supabase Auth session. Клиент хранит её штатным безопасным способом; дальнейшие запросы и Realtime идут с JWT.
5. Старые токены отзываются после успешной миграции пользователя. Старый сервер продолжает работать независимо, пока тестирование не завершено.

Не использовать номер телефона как публичный email и не включать SMS OTP без отдельного согласования затрат/провайдера. Синтетический email не должен быть доступен для рассылок или восстановления пароля. До разработки надо отдельно решить восстановление доступа: текущий Snichat не имеет подтверждённого email для этих аккаунтов.


## Обязательный сценарий телефона, пароля и одного устройства

Это требование продукта, а не необязательное улучшение:

1. При создании нового аккаунта обязательны номер телефона и пароль. Номер нормализуется до цифр международного формата (7–15 цифр); пароль — 10–128 символов. Имя профиля запрашивается отдельно.
2. Уникальность телефона проверяется сервером атомарно. Повторная регистрация с уже занятым номером запрещена; нельзя создавать второй аккаунт с тем же номером.
3. При первом входе на конкретном устройстве пользователь вводит телефон и пароль. После успешной проверки сервер выдаёт случайный токен сессии; сохраняется только его хеш на сервере.
4. На этом же устройстве приложение сохраняет сессию в защищённом хранилище Android (EncryptedSharedPreferences/Android Keystore в native-слое). Web fallback может использовать локальное хранилище браузера, но не должен сохранять пароль.
5. При следующих запусках приложение автоматически проверяет сохранённую сессию и открывает аккаунт без повторного ввода телефона или пароля. Если сервер временно недоступен, сессию не стирать и показывать повтор подключения.
6. На новом устройстве нет сессии первого устройства: пользователь один раз вводит свой номер и пароль, после чего на новом устройстве также включается автовход.
7. Выход из аккаунта явно удаляет локальную сессию и отзывает соответствующий токен. Неверный пароль, добровольный выход или подтверждённое сервером истечение/отзыв сессии должны возвращать на экран входа.
8. Не запрашивать номер при каждом запуске, при каждом открытии чата или при восстановлении сети. Не просить номер собеседника для повторной авторизации.
9. Не включать SMS-код и платную SMS-верификацию как обязательное условие: пользователь указал телефон и пароль как обязательные данные входа. При этом до появления подтверждения владения номером нельзя заявлять, что сам номер верифицирован.
10. Для миграции старых аккаунтов сохранить текущий формат scrypt и проверить пароль на сервере; не просить пользователя регистрировать аккаунт заново и не сбрасывать существующие пароли без необходимости.

### Проверяемые критерии приёмки

- Новая регистрация без телефона или без пароля отклоняется сервером.
- Повторная регистрация того же номера отклоняется.
- Первый успешный вход сохраняет сессию на устройстве.
- Закрытие/повторный запуск приложения не показывает форму телефона и пароля, пока сессия действительна.
- Потеря сети не стирает сохранённую сессию.
- На другом устройстве требуется собственный первый вход; после него автовход работает независимо.
- Выход на одном устройстве удаляет локальную сессию этого устройства.
- Пароль никогда не сохраняется в localStorage, SharedPreferences или логах.

## Реализация staging auth-actions

Добавлена Edge Function `auth-actions` с действиями `register`, `login`, `verify`, `logout`. Она использует исходные параметры Node scrypt (`N=16384,r=8,p=1,dkLen=64`) для совместимости с текущими паролями, выдаёт отдельный случайный токен на каждый вход/устройство и сохраняет на сервере только SHA-256-хеш токена. Повторная регистрация существующего номера отклоняется. Для исторических записей, где credential ещё хранится как строковый старый токен, смена пароля разрешена только при передаче совпадающего legacyTok.

Ограничение: это staging-совместимый мост, а не Supabase Auth/JWT. Лимит попыток сейчас хранится в памяти Edge Function и требует усиления до production (общий атомарный лимитер). Функция пока не подключена к Android-клиенту и не развёрнута в проекте. Существующий клиент продолжает работать со старым сервером до отдельной интеграции.

## API, который сейчас обслуживает server.js

| Метод/маршрут | Назначение | Миграционный компонент |
|---|---|---|
| GET `/__snichat_health` | health + конфигурация | Edge Function health |
| GET `/vapid` | публичный VAPID key | public config |
| GET `/stream` | SSE очередь/события | Realtime subscription + catch-up query |
| POST `/auth/register`, `/auth/login`, `/auth/verify`, `/auth/logout` | регистрация и сессия | Edge Function auth bridge |
| POST `/contacts/find`, `/contacts/match` | поиск контактов | ограниченная RPC/Edge Function; не открывать список телефонов |
| POST `/fcm/register`, `/sub` | FCM/Web Push registration | push_devices + Edge Function |
| POST `/backup/export` | экспорт базы | owner-only Edge Function; исключить секреты |
| POST `/photos/prepare`, `complete`, `url`, `delete` | фото | Storage signed upload/download + metadata |
| POST `/videos/prepare`, `complete`, `url` | видео | Storage signed upload/download + metadata |
| POST `/audio/prepare`, `complete`, `url` | аудио | Storage signed upload/download + metadata |
| POST `/groups/media/prepare`, `complete`, `url` | медиа групп | Storage + проверка членства |
| POST `/profile/get`, `/profile/update` | профиль | profiles |
| POST `/presence`, `/presence/list` | онлайн/последняя активность | Realtime Presence + heartbeat/TTL |
| POST `/chat/delete` | скрыть личный чат локально | chat_members.hidden_at |
| POST `/contacts/blocked`, `/contacts/block` | блокировка | user_blocks |
| POST `/groups/create`, `/groups/list`, `/groups/manage` | группы | chats + chat_members |
| POST `/send`, `/groups/send` | отправка | Edge Function/RPC transaction |
| POST `/ack`, `/read` | доставка/прочтение | message_receipts |
| POST `/message/edit`, `/message/delete` | изменение/удаление своего текста | guarded RPC/Edge Function |

## Обязательные свойства реализации

- Любой запрос идентифицирует пользователя по проверенному Supabase JWT, не по присланному полю `me`.
- Service role key никогда не попадает в APK, frontend, публичный GitHub или логи.
- Запись сообщения и fan-out событий должны быть атомарными либо иметь надёжный повторяемый механизм.
- Уникальность `messages.id` и идемпотентность отправки обязательны: мобильная сеть может повторять запрос.
- Получатель видит только чаты, в которых он участник; RLS — последняя линия защиты, Edge Function тоже проверяет права.
- При восстановлении соединения клиент запрашивает пропущенные сообщения из БД, затем включает Realtime. Одного live-события недостаточно.
- Не отправлять приватный текст в push по умолчанию; уведомление должно быть нейтральным или использовать текущую настройку приватности.
- Push отправляется серверной функцией с защищёнными ключами. Старые VAPID/FCM credentials сохраняются до полного теста.
- Медиа URL выдаётся только участникам соответствующего личного чата/группы и только на ограниченное время.
- Путь объекта Storage нельзя считать доказательством доступа. Проверять metadata и membership на сервере.
- Поиск по телефонным номерам должен быть rate-limited и не позволять выгрузить всю базу пользователей.

## Непереносимые детали, требующие адаптации

- Текущий `db.inbox` хранит очередь на пользователя, а `db.messageHistory` — авторские сообщения для редактирования. В PostgreSQL это одна запись сообщения + receipts; нельзя механически преобразовать очередь без проверки дубликатов и статусов.
- В текущем сервере отправка личного сообщения кладёт копии в inbox отправителя и получателя. В новой схеме хранится одна строка messages и receipts отдельно.
- Группы используют строковые ID и массив `members`; целевая схема нормализует участников в `chat_members`.
- `chat/delete` сейчас удаляет только входящие сообщения собеседника из локальной inbox текущего пользователя, а не глобально удаляет переписку. В новой схеме это должно стать per-user hide/archive.
- Фото/видео/аудио имеют отдельные metadata maps и expiry. Перед переносом нужно сохранить retention semantics и проверить все форматы/лимиты.
- `profile.avatar` сейчас может быть data URL. Целевая схема должна перенести его в Storage; нельзя сохранять крупный base64 в PostgreSQL.
- `presence` в текущем сервере зависит от памяти процесса. Realtime Presence — временное состояние; last_seen нужно сохранять отдельно.
- Текущий backup export отдаёт всю базу. Новая версия должна ограничить экспорт текущим пользователем и не включать credentials/device tokens.

## Тесты, обязательные до релиза

1. Первый вход существующего пользователя с текущим паролем; повторный вход после закрытия приложения.
2. Регистрация нового пользователя; повторная регистрация с тем же номером должна отказать.
3. Неверный пароль, заблокированный пользователь, rate limit.
4. Личная переписка, reply, edit/delete, delivered/read, удаление/скрытие чата.
5. Группы: создание, приглашение/удаление участника, выход, запрет доступа бывшему участнику.
6. Блокировка в обе стороны.
7. Фото, видео, аудио: upload, signed download, expiry, удаление.
8. Push при закрытом приложении и после потери сети; VAPID/FCM subscriptions переживают перезапуск.
9. Realtime reconnect: пропущенные сообщения догружаются без дубликатов.
10. Проверка RLS с двумя пользователями: попытки читать чужой чат, писать от чужого имени, получать чужое медиа должны завершаться отказом.
11. Android APK на мобильном интернете без VPN и отдельно по Wi-Fi.


### Дополнение 20.12.2026: атомарные auth-операции

Миграция `20261220000200_auth_atomicity.sql` добавляет RPC `snichat_auth_session` (атомарное добавление/отзыв конкретного device token hash) и `snichat_auth_rate_limit` (общий лимитер 8 попыток за 15 минут). Edge Function `auth-actions` использует RPC вместо PATCH всего JSON credential и локальной Map. RPC доступны только service_role. Миграция обязательна до развёртывания auth-actions; без неё endpoint должен оставаться выключенным.


## Frontend staging transport adapter (20.12.2026)

The existing client API calls now have an opt-in transport adapter. `snichat-config.js` exposes `window.SNICHAT_EDGE_BASE`, default empty. When set to `https://PROJECT_REF.supabase.co/functions/v1`, requests map to the corresponding Edge Functions; when empty, the current relative backend remains in use. This prevents an accidental production cutover before staging is verified.

Supported mappings:
- Auth: `auth-actions`.
- Direct/group send: `send-message`.
- Inbox sync: `sync-inbox`, polled every 4 seconds; received messages are acknowledged via `chat-actions`.
- Ack/read/edit/delete/chat-hide: `chat-actions`.
- Groups: `group-actions`.
- Contacts/profile/presence: `contacts-profile`.
- Photo/video/audio prepare/complete/url: `media-actions`.
- FCM token and Web Push subscription registration: `push-actions`.
- VAPID public key: GET `push-actions`.
- FCM notification delivery: internal `push-delivery`, called by `send-message` after message persistence and protected by `SNICHAT_INTERNAL_PUSH_SECRET`.

Limitations: polling is not a full replacement for SSE. Live read receipts and separate realtime edit/delete events are not yet implemented; read requests currently return success without durable receipt storage. Web Push subscriptions are saved but Web Push delivery is not implemented. Android FCM delivery requires valid Firebase service-account credentials in Supabase Function Secrets and has not been tested against a real device.
