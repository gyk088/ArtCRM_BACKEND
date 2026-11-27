-- step 51
-- «Статус продажи»: статус работы, который ставится автоматически, когда
-- работу отмечают проданной. В пределах пользователя (у галереи — галереи
-- и её менеджеров) отмечен может быть только один статус.
--   my_status.is_sold   — это статус продажи
--   my_sale.prev_status — статус работы до продажи (вернём при отмене)
--   my_sale.auto_status — статус, который поставили при продаже; при отмене
--     возвращаем прежний, только если статус с тех пор не меняли вручную
BEGIN;

ALTER TABLE my_status ADD COLUMN is_sold boolean NOT NULL DEFAULT false;

ALTER TABLE my_sale ADD COLUMN prev_status uuid REFERENCES my_status(id) ON DELETE SET NULL;
ALTER TABLE my_sale ADD COLUMN auto_status uuid REFERENCES my_status(id) ON DELETE SET NULL;

COMMIT;
