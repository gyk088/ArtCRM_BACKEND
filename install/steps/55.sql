-- step 55
-- Заявки с лендинга (/landing): форма обратной связи. Видны супер-админу
-- в Админ-панели → «Заявки».
--   plan    — выбранный тариф (artist / manager / manager_unlimited / gallery) или NULL
--   handled — заявка обработана (отметка в админке)
--   ip      — для защиты от спама (не больше N заявок с адреса за час)
BEGIN;

CREATE TABLE my_lead (
    id       uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
    name     text NOT NULL,
    contact  text NOT NULL,
    plan     text,
    message  text,
    handled  boolean NOT NULL DEFAULT false,
    ip       text,
    ctime    timestamp(6) with time zone NOT NULL DEFAULT now()
);
CREATE INDEX my_lead_ctime_idx ON my_lead(ctime DESC);
GRANT SELECT, INSERT, UPDATE ON TABLE my_lead TO @@DBUSER@@;

COMMIT;
