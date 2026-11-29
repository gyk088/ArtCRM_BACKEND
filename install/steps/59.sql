-- step 59
-- Штрихкоды работ (Code 128): инвентарный номер работы — автоматический
-- вида AC-000123 или вписанный вручную. Уникален в пределах «пула» —
-- галерея и её менеджеры, иначе сам пользователь (проверяет ArtService).
--   my_barcode_counter — последний выданный номер для пула (scope_id — id
--   галереи или пользователя); номер выдаётся атомарно (INSERT … ON CONFLICT
--   DO UPDATE … RETURNING), два менеджера одновременно не получат один номер.
BEGIN;

ALTER TABLE my_art_object ADD COLUMN barcode text;
CREATE INDEX my_art_object_barcode_idx ON my_art_object (lower(barcode)) WHERE barcode IS NOT NULL;

CREATE TABLE my_barcode_counter (
    scope_id uuid PRIMARY KEY,
    last     integer NOT NULL DEFAULT 0
);
GRANT SELECT, INSERT, UPDATE ON TABLE my_barcode_counter TO @@DBUSER@@;

COMMIT;
