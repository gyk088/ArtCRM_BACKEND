-- step 56
-- Настройки сайта (Админ-панель → «Настройки сайта», только супер-админ):
-- цены и тексты лендинга, контакты, режим регистрации, обслуживание,
-- объявление для всех, уведомления о заявках. См. SettingService.
--   key   — имя группы настроек (pricing, texts, registration…)
--   value — значение группы (jsonb). Нет строки — действует значение по умолчанию
--           из кода, поэтому после выкладки сайт выглядит как раньше.
BEGIN;

CREATE TABLE my_setting (
    key        text PRIMARY KEY,
    value      jsonb NOT NULL,
    mtime      timestamp(6) with time zone NOT NULL DEFAULT now(),
    updated_by uuid
);
-- DELETE — для «Вернуть по умолчанию» (строка удаляется, действует значение из кода)
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE my_setting TO @@DBUSER@@;

COMMIT;
