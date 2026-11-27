-- step 50
-- Дополнительные (общие) расходы галереи, внесённые в отчёт о продажах:
-- аренда стенда, реклама, доставка и т.п. Всегда за счёт галереи —
-- уменьшают доход галереи (комиссию), сумма к выплате художникам не меняется.
-- Пересчитываются в валюту отчёта по курсам этого отчёта.
BEGIN;

CREATE TABLE my_report_expense (
    id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
    report_id uuid NOT NULL REFERENCES my_report(id) ON DELETE CASCADE,
    expense_date date,
    title text NOT NULL,
    amount numeric(14,2) NOT NULL CHECK (amount >= 0),
    currency text NOT NULL,
    comment text,
    order_num integer NOT NULL DEFAULT 0,
    ctime timestamp(6) with time zone DEFAULT now()
);
CREATE INDEX my_report_expense_report_idx ON my_report_expense(report_id, order_num);

COMMIT;
