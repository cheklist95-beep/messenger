# Snichat — миграция на Supabase

Статус: подготовка миграции. Эта ветка изолирована от production; ветка `main`, текущий Render и Upstash не изменяются.

## Цель

Убрать обязательный постоянно работающий Node.js-сервер и перейти на Supabase:
- PostgreSQL — аккаунты, профили, сообщения, группы, блокировки, подписки и очередь доставки;
- Supabase Realtime — новые сообщения, статусы и события вместо собственного SSE;
- Edge Functions — проверяемые серверные операции и отправка push;
- Storage — существующий bucket `chat-photos` сохраняется, пока не проверены пути и права доступа;
- статический frontend — публикация отдельно от серверной логики.

Звонки не добавлять. Существующую пару VAPID и действующую конфигурацию Firebase не менять без отдельного теста.

## Важное ограничение

Это не простая замена URL. Текущий `server.js` хранит почти всю модель приложения в одном JSON-объекте Upstash (`mmdb`) и обслуживает авторизацию, личные/групповые чаты, доставку, файлы и SSE. Supabase Realtime не является прозрачной заменой SSE: клиент и серверную модель нужно изменить согласованно.

## Инвентаризация действующего API

| Область | Текущие маршруты | Целевая реализация |
|---|---|---|
| Состояние/конфигурация | `/__snichat_health`, `/vapid` | health Edge Function; VAPID public config |
| Сессии | `/auth/register`, `/auth/login`, `/auth/verify`, `/auth/logout` | Supabase Auth либо совместимый слой миграции токенов; не смешивать оба механизма |
| Контакты | `/contacts/find`, `/contacts/match`, `/contacts/blocked`, `/contacts/block` | таблицы профилей/блокировок + RLS |
| Профили | `/profile/get`, `/profile/update` | profiles + ограниченные обновления через RPC/Edge Function |
| Переписка | `/send`, `/ack`, `/read`, `/message/edit`, `/message/delete`, `/chat/delete` | messages, receipts, chat membership, серверные проверки |
| Группы | `/groups/create`, `/groups/list`, `/groups/manage`, `/groups/send` | groups, members, messages + RLS |
| Присутствие | `/presence`, `/presence/list` | presence/heartbeat с TTL; не считать Realtime presence постоянным хранилищем |
| Медиа | `/photos/*`, `/videos/*`, `/audio/*`, `/groups/media/*` | Storage signed URLs + метаданные в PostgreSQL |
| Уведомления | `/sub`, `/fcm/register` | таблицы push subscriptions и защищённая серверная отправка |
| Экспорт | `/backup/export` | защищённая Edge Function, только владелец данных |

## Предлагаемая схема PostgreSQL

- `profiles(user_id, phone, display_name, avatar_path, created_at, updated_at)`
- `devices(id, user_id, platform, fcm_token, push_subscription, updated_at)`
- `chats(id, kind, created_at)`
- `chat_members(chat_id, user_id, role, joined_at, last_read_at, deleted_at)`
- `messages(id, chat_id, sender_id, body, media_type, media_path, reply_to, created_at, edited_at, deleted_at)`
- `message_receipts(message_id, user_id, delivered_at, read_at)`
- `groups(chat_id, title, avatar_path, created_by)` и роли участников в `chat_members`
- `user_blocks(blocker_id, blocked_id, created_at)`
- `push_subscriptions(id, user_id, endpoint, p256dh, auth, updated_at)`

Имена и типы колонок окончательно сверить по фактическим объектам, которые сейчас создаёт frontend. До этого схему нельзя применять к production.

## Порядок реализации

1. **Контракт и тесты.** Зафиксировать все запросы frontend, формы данных, ошибки, авторизацию, очереди offline-доставки и push payload.
2. **Схема и RLS.** Создать миграции SQL и политики: участник читает только свои чаты; отправка от имени другого пользователя невозможна; доступ к Storage ограничен участниками.
3. **Серверные операции.** Реализовать Edge Functions/RPC для регистрации/входа (если сохраняется старый auth — безопасный совместимый слой), отправки/редактирования/удаления сообщений, групп и медиа.
4. **Realtime.** Подписки только на разрешённые строки; восстановление после разрыва через запрос непрочитанных/последних сообщений, а не только через live-события.
5. **Push.** Сохранить VAPID/FCM токены. Отправлять push из доверенной функции; не помещать service-role key или Firebase private key во frontend.
6. **Миграция данных.** Экспортировать Upstash `mmdb`, преобразовать и импортировать в тестовый Supabase-проект. Проверить количество пользователей, сообщений, групп, медиа и связей.
7. **Тестирование.** Два Android-устройства: регистрация, вход, личные и групповые сообщения, offline-доставка, push, фото/видео/аудио, блокировка, редактирование/удаление, выход/повторный вход, разрыв и восстановление сети.
8. **Публикация.** Только после успешных тестов выдать отдельный HTTPS-домен и собрать APK. Проверить домен на мобильном интернете без VPN.
9. **Переключение.** Старый Render/Upstash оставить нетронутыми до успешной проверки новой системы и подтверждения резервной копии.

## Требования к бесплатному режиму

- Не обещать 24/7: бесплатный Supabase может приостанавливать проекты при длительном бездействии и имеет лимиты.
- Использование несколько раз в неделю снижает вероятность паузы из-за отсутствия активности, но не является гарантией.
- Не полагаться на искусственный ping как на гарантированный обход политики паузы.
- Установить уведомление о состоянии проекта и проверку health endpoint; мониторинг не должен выдавать себя за гарантию непрерывной работы.
- Проверить актуальные тарифные лимиты перед созданием production-проекта.

## Запреты на этой ветке

- Не менять `main` и текущий production.
- Не удалять Upstash, Render или Supabase Storage.
- Не коммитить реальные ключи, пароли, токены или экспорт базы.
- Не менять существующие VAPID keys.
- Не выпускать APK до готовности нового backend и успешного VPN-free теста.
- Не добавлять голосовые/видеозвонки.

## Definition of Done

Миграция готова только когда все перечисленные функции проходят автоматические проверки и тесты на двух устройствах, сообщения сохраняются после перезапуска, push доставляется, Storage закрыт от посторонних, а новый HTTPS-домен доступен без VPN. До этого текущая версия остаётся основной.

## Что уже подготовлено в этой ветке

- `supabase/migrations/0001_snichat_staging.sql` — изолированная схема staging для пользователей, профилей, групп, сообщений, очереди, блокировок, медиа, push и presence. RLS включён, прямой доступ anon/authenticated закрыт; доступ предполагается только через доверенные Edge Functions.
- `scripts/import-legacy-to-supabase.js` — импортёр резервной копии формата `/backup/export` в новый staging-проект. Он сохраняет legacy credential JSON, очередь, историю, группы, блокировки, метаданные медиа и push-токены. Импортёр не переносит сами бинарные файлы из Storage.
- `supabase/functions/health/index.ts` — безопасная проверка конфигурации staging без раскрытия секретов.
- `supabase/functions/send-message/index.ts` — staging Edge Function для отправки личных и групповых сообщений с проверкой импортированного legacy-токена, членства, блокировок и принадлежности медиа.
- `supabase/functions/sync-inbox/index.ts` — staging endpoint для получения очереди входящих сообщений с проверкой legacy-токена.
- `supabase/functions/chat-actions/index.ts` — staging endpoint для подтверждения доставки и редактирования/удаления собственных текстовых сообщений.
- `supabase/functions/contacts-profile/index.ts` — staging endpoint для поиска контактов, блокировок и чтения/обновления профиля.
- `supabase/functions/group-actions/index.ts` — staging endpoint для создания, просмотра, изменения состава, переименования, выхода и удаления групп.
- `supabase/functions/media-actions/index.ts` — staging endpoint для подготовки загрузки, подтверждения и выдачи временных ссылок на фото/видео/аудио в приватном Storage bucket.
- Android WebView теперь использует нативный мост Android Keystore + AES-GCM для хранения полей сессии (телефон, имя, токен, флаг автовхода); браузерный fallback остаётся в localStorage. Пароль не сохраняется.
- CI выполняет `deno check` для Edge Functions и статические проверки native session bridge; это не интеграционный тест с Supabase. Android debug APK успешно собран в GitHub Actions (run 50622412976), но не выдаётся как новая production-сборка.
- `.github/workflows/supabase-migration-check.yml` — базовая проверка синтаксиса импортёра и наличия миграционных файлов.

## Что пока НЕ готово

В staging-ветке добавлен opt-in транспорт совместимости в `index.html`: маршруты авторизации, отправки/синхронизации сообщений, групп, контактов, профилей, presence, редактирования/удаления сообщений, медиа и регистрации push перенаправляются в соответствующие Supabase Edge Functions, если в `snichat-config.js` задан `window.SNICHAT_EDGE_BASE`. По умолчанию значение пустое, поэтому действующий endpoint не переключается. Вместо SSE клиент использует опрос inbox каждые 4 секунды; сообщения подтверждаются через `chat-actions`. Добавлены presence set/list и удаление входящих сообщений для скрытия чата. Это совместимость для основного текстового/медиа потока, но не полноценная замена старого SSE: события read receipts и live edit/delete не передаются отдельным realtime-каналом, а read action пока подтверждает запрос без сохранения receipt.

Добавлена регистрация FCM-токенов и Web Push subscription в `push-actions`. Для Android `send-message` вызывает защищённую `push-delivery` функцию, которая отправляет FCM HTTP v1 уведомления; доставка best-effort и пропускается, пока не настроены секреты. Web Push subscription пока только сохраняется, отправка Web Push ещё не реализована. Никакой новый endpoint не развёрнут и клиент не переключён: до создания Supabase-проекта, применения миграций, настройки секретов и тестов на телефонах не направлять production APK на Supabase.

Импортёр запускать только на тестовом экспорте и отдельном Supabase-проекте. Перед запуском сделать резервную копию. Сервисный ключ передавать только через переменные окружения в доверенной среде; не вставлять его в GitHub-файлы, чат, frontend или APK.


## Дополнительная защита auth bridge (20.12.2026)

Добавлена миграция `20261220000200_auth_atomicity.sql` для staging:

- Добавляет общий PostgreSQL rate limiter на номер телефона: 8 попыток за 15 минут, общий для всех экземпляров Edge Function.
- Добавляет атомарные RPC для добавления и отзыва хеша сессии устройства. Параллельные входы/выходы больше не перезаписывают друг другу JSON credential из-за конкурирующих PATCH.
- Список активных токенов ограничен последними 20; каждый токен независим, logout отзывает только переданный токен.
- Таблица попыток закрыта RLS; выполнение RPC разрешено только `service_role`.

Функции Edge Function `auth-actions` переведены на эти RPC. В CI добавлены статические проверки вызова RPC и наличия миграции. Это закрывает известные проблемы конкурентной записи и локального rate limit на уровне кода, но SQL ещё не применён к реальному Supabase и не прошёл интеграционный тест. До применения обеих миграций auth bridge не запустится корректно.


## Android device session storage (20.12.2026)

В `MainActivity.java` добавлены методы native bridge `getSecureSession`, `saveSecureSession`, `clearSecureSession`. Секрет сессии шифруется AES-GCM, ключ создаётся и хранится Android Keystore; в обычных SharedPreferences лежит только зашифрованный blob и IV. В `index.html` ключи `me`, `nm`, `tok`, `auto` на Android WebView перенаправлены в этот bridge; при первом запуске после обновления старые значения из localStorage однократно переносятся в Keystore и удаляются из localStorage; обычный браузер сохраняет прежний fallback. Пароль в хранилище не записывается. В WebView разрешён только текущий HTTPS origin приложения, остальные HTTPS-ссылки открываются внешним приложением.

Проверка: Android debug APK собран успешно в GitHub Actions run `50622412976`. Это подтверждает компиляцию/сборку, но не заменяет тест на реальном телефоне и проверку восстановления сессии после перезапуска. Release APK не подписан и не выдаётся до проверки нового backend.


## Supabase client transport and push (20.12.2026)

### Opt-in endpoint

`snichat-config.js` contains an intentionally empty setting:

```js
window.SNICHAT_EDGE_BASE = "";
```

For a separate staging build, set it to the exact base `https://PROJECT_REF.supabase.co/functions/v1`. Do not change the production/main branch setting before VPN-free mobile-network testing. The browser falls back to the existing relative API routes while this value is empty.

### Client route mapping

- `auth-actions`: register/login/verify/logout.
- `send-message`: direct and group message send.
- `sync-inbox`: new-message polling; the client polls every 4 seconds and acknowledges received messages.
- `chat-actions`: ack, read compatibility, edit/delete, hide direct chat.
- `group-actions`: list/create/manage.
- `contacts-profile`: contacts, blocks, profiles, presence.
- `media-actions`: prepare/complete/signed URL for photo/video/audio.
- `push-actions`: FCM token and Web Push subscription registration; VAPID public key response.
- `push-delivery`: internal-only FCM HTTP v1 delivery after message persistence.

### Required staging secrets

Keep all values in Supabase Function Secrets, never in the app or repository:
- `SNICHAT_INTERNAL_PUSH_SECRET`: long random shared secret; same value is required by `send-message` and `push-delivery`.
- `FCM_SERVICE_ACCOUNT_JSON`: full Firebase service-account JSON for the Firebase project used by the Android app.
- `VAPID_PUBLIC`: public VAPID key used by browser subscription. Web Push sending is not yet implemented.
- Supabase supplies `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` to deployed functions; never expose service-role key to client code.

FCM delivery is best-effort, with an 8-second timeout; message persistence succeeds even if push delivery fails. The Android service displays the FCM notification title/body. This code has passed static Deno checks, but no real Firebase credentials or device delivery test has been performed.
