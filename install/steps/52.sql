-- step 52
-- Тираж и количество экземпляров.
--   my_art_object.edition  — тираж, подпись («3/30», «AP», «тираж 30»)
--   my_art_object.quantity — сколько экземпляров есть на продажу
--                            (NULL — уникальная работа, считается как 1)
--   my_sale.quantity       — сколько экземпляров продано в этой продаже
-- У работы теперь может быть несколько продаж (разным покупателям), но
-- в сумме не больше quantity — это проверяет SaleService. Уникальность
-- «одна продажа на работу» заменяем обычным индексом.
BEGIN;

ALTER TABLE my_art_object ADD COLUMN edition text;
ALTER TABLE my_art_object ADD COLUMN quantity integer CHECK (quantity IS NULL OR quantity >= 1);

ALTER TABLE my_sale ADD COLUMN quantity integer NOT NULL DEFAULT 1 CHECK (quantity >= 1);

ALTER TABLE my_sale DROP CONSTRAINT my_sale_art_unique;
CREATE INDEX my_sale_art_id_idx ON my_sale(art_id);

COMMIT;
