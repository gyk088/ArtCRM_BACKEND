-- step 57
-- Налоги в отчётах о продажах.
--   my_user.tax_pct / tax_base — налоговые настройки в «Профиле» (галерея,
--     менеджер без галереи, художник). Подставляются в новые отчёты.
--     У менеджера галереи действуют настройки галереи.
--   my_report.tax_pct / tax_base — налог конкретного отчёта (копия из профиля
--     при создании, можно поменять в отчёте). NULL — налог не учитывается:
--     все отчёты, созданные до этого шага, считаются как раньше.
--   tax_base: sale       — со всей выручки (УСН «доходы», самозанятый, ИП);
--             commission — только с комиссии галереи (агентская схема);
--             profit     — с дохода после расходов (УСН «доходы минус расходы»).
BEGIN;

ALTER TABLE my_user ADD COLUMN tax_pct numeric(5,2);
ALTER TABLE my_user ADD COLUMN tax_base text;
ALTER TABLE my_user ADD CONSTRAINT my_user_tax_check
    CHECK ((tax_pct IS NULL OR (tax_pct >= 0 AND tax_pct <= 100))
       AND (tax_base IS NULL OR tax_base IN ('sale', 'commission', 'profit')));

ALTER TABLE my_report ADD COLUMN tax_pct numeric(5,2);
ALTER TABLE my_report ADD COLUMN tax_base text;
ALTER TABLE my_report ADD CONSTRAINT my_report_tax_check
    CHECK ((tax_pct IS NULL OR (tax_pct >= 0 AND tax_pct <= 100))
       AND (tax_base IS NULL OR tax_base IN ('sale', 'commission', 'profit')));

COMMIT;
