-- step 54
-- Синхронизация изменений, сделанных без интернета (PWA). Приложение
-- отправляет каждое изменение с ключом Idempotency-Key; если связь
-- оборвалась и изменение отправлено повторно, сервер не выполняет его
-- второй раз, а возвращает сохранённый ответ (см. src/hooks/offlineSync.js).
--   key    — хеш (сессия + ключ из запроса)
--   status — код ответа, body — тело ответа
-- Записи старше 30 дней удаляются сами при новых вставках.
BEGIN;

CREATE TABLE my_idempotency (
    key    text PRIMARY KEY,
    status integer NOT NULL,
    body   text,
    ctime  timestamp(6) with time zone NOT NULL DEFAULT now()
);
CREATE INDEX my_idempotency_ctime_idx ON my_idempotency(ctime);
GRANT SELECT, INSERT, DELETE ON TABLE my_idempotency TO @@DBUSER@@;

COMMIT;
