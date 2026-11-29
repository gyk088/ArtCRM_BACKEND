-- step 60
-- Инвентаризация: проверка, что работы на месте (раздел «Инвентаризация»).
--   my_inventory        — проверка: название, фильтр работ (локации, статусы,
--                         художники, серии, теги), открыта / завершена.
--                         Видна галерее и её менеджерам (как работы).
--   my_inventory_item   — снимок работ на момент создания и отметка по каждой:
--                         pending (не проверена) / found (на месте) /
--                         misplaced (найдена в другом месте — только в отчёте,
--                         локацию работы не меняем) / missing (не найдена);
--                         состояние, комментарий, фото-подтверждение.
--   my_inventory_extra  — «лишние»: отсканирован код не из этой проверки
--                         (работа из другого зала) или неизвестный код.
-- Триггеры версий (шаг 58) — раздел inventory.
BEGIN;

CREATE TABLE my_inventory (
    id         uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id    uuid NOT NULL REFERENCES my_user(id) ON DELETE CASCADE,
    name       text NOT NULL,
    filters    jsonb NOT NULL DEFAULT '{}'::jsonb,
    status     text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
    created_by uuid REFERENCES my_user(id) ON DELETE SET NULL,
    closed_by  uuid REFERENCES my_user(id) ON DELETE SET NULL,
    closed_at  timestamp(6) with time zone,
    ctime      timestamp(6) with time zone NOT NULL DEFAULT now(),
    utime      timestamp(6) with time zone NOT NULL DEFAULT now()
);
CREATE INDEX my_inventory_user_idx ON my_inventory(user_id, ctime DESC);

CREATE TABLE my_inventory_item (
    id             uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
    inventory_id   uuid NOT NULL REFERENCES my_inventory(id) ON DELETE CASCADE,
    art_id         uuid NOT NULL REFERENCES my_art_object(id) ON DELETE CASCADE,
    status         text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'found', 'misplaced', 'missing')),
    found_location text,
    condition      text CHECK (condition IS NULL OR condition IN ('ok', 'damaged')),
    comment        text,
    photo_file_id  uuid REFERENCES my_file(id) ON DELETE SET NULL,
    checked_at     timestamp(6) with time zone,
    checked_by     uuid REFERENCES my_user(id) ON DELETE SET NULL,
    utime          timestamp(6) with time zone NOT NULL DEFAULT now(),
    UNIQUE (inventory_id, art_id)
);
CREATE INDEX my_inventory_item_art_idx ON my_inventory_item(art_id);

CREATE TABLE my_inventory_extra (
    id            uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
    inventory_id  uuid NOT NULL REFERENCES my_inventory(id) ON DELETE CASCADE,
    code          text,
    art_id        uuid REFERENCES my_art_object(id) ON DELETE SET NULL,
    comment       text,
    photo_file_id uuid REFERENCES my_file(id) ON DELETE SET NULL,
    scanned_by    uuid REFERENCES my_user(id) ON DELETE SET NULL,
    scanned_at    timestamp(6) with time zone NOT NULL DEFAULT now()
);
CREATE INDEX my_inventory_extra_inv_idx ON my_inventory_extra(inventory_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE my_inventory, my_inventory_item, my_inventory_extra TO @@DBUSER@@;

SELECT my_sync_attach('my_inventory', 'inventory', 'SELECT user_id FROM {rows}');
SELECT my_sync_attach('my_inventory_item', 'inventory', 'SELECT p.user_id FROM {rows} r JOIN my_inventory p ON p.id = r.inventory_id');
SELECT my_sync_attach('my_inventory_extra', 'inventory', 'SELECT p.user_id FROM {rows} r JOIN my_inventory p ON p.id = r.inventory_id');

COMMIT;
