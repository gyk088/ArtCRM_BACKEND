-- step 53
-- Свои папки для чужих ссылок галереи. Ссылки галереи и её менеджеров
-- видны всем им, но папки у каждого свои: галерея может положить ссылку
-- менеджера в свою папку, у менеджера она остаётся там, где лежала.
-- Своя ссылка по-прежнему хранит место в my_collection.folder_id/order_num,
-- чужая — здесь (для каждого смотрящего отдельно).
-- Удалили папку — ссылка возвращается во «Все ссылки» (строка удаляется).
BEGIN;

CREATE TABLE my_collection_place (
    user_id       uuid NOT NULL REFERENCES my_user(id) ON DELETE CASCADE,
    collection_id uuid NOT NULL REFERENCES my_collection(id) ON DELETE CASCADE,
    folder_id     uuid REFERENCES my_collection_folder(id) ON DELETE CASCADE,
    order_num     integer,
    PRIMARY KEY (user_id, collection_id)
);
GRANT SELECT, UPDATE, INSERT, DELETE ON TABLE my_collection_place TO @@DBUSER@@;

COMMIT;
