-- step 58
-- Версии данных для работы с данными на устройстве (см. SyncService,
-- GET /api/v1/sync/state).
--
-- my_sync_version — счётчик изменений по разделу (works, tasks, …) для
-- каждого владельца данных (owner_id = user_id записи). Счётчик
-- увеличивают триггеры базы при ЛЮБОМ INSERT/UPDATE/DELETE — в том числе
-- удаления, вложенные таблицы (фото работы, работы в подборке…) и массовые
-- правки прямым SQL; код приложения для этого ничего делать не должен.
--
-- Проверка «были ли изменения» — чтение нескольких строк по ключу, без
-- сканирования таблиц данных: вся работа делается в момент записи.
-- Триггеры уровня оператора (FOR EACH STATEMENT) с таблицами переходов:
-- массовое изменение 1000 работ — одно обновление счётчика на владельца.
BEGIN;

CREATE TABLE my_sync_version (
    owner_id uuid NOT NULL,
    section  text NOT NULL,
    version  bigint NOT NULL DEFAULT 1,
    utime    timestamp(6) with time zone NOT NULL DEFAULT now(),
    PRIMARY KEY (owner_id, section)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE my_sync_version TO @@DBUSER@@;

-- TG_ARGV[0] — раздел; TG_ARGV[1] — SQL, выбирающий владельцев из строк
-- изменения: «{rows}» заменяется на new_rows / old_rows.
CREATE OR REPLACE FUNCTION my_sync_bump() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    q text := TG_ARGV[1];
BEGIN
    IF TG_OP IN ('INSERT', 'UPDATE') THEN
        EXECUTE format(
            'INSERT INTO my_sync_version (owner_id, section)
             SELECT DISTINCT o, %L FROM (%s) x(o) WHERE o IS NOT NULL
             ON CONFLICT (owner_id, section) DO UPDATE
                SET version = my_sync_version.version + 1, utime = now()',
            TG_ARGV[0], replace(q, '{rows}', 'new_rows'));
    END IF;
    IF TG_OP IN ('UPDATE', 'DELETE') THEN
        EXECUTE format(
            'INSERT INTO my_sync_version (owner_id, section)
             SELECT DISTINCT o, %L FROM (%s) x(o) WHERE o IS NOT NULL
             ON CONFLICT (owner_id, section) DO UPDATE
                SET version = my_sync_version.version + 1, utime = now()',
            TG_ARGV[0], replace(q, '{rows}', 'old_rows'));
    END IF;
    RETURN NULL;
END;
$$;

-- Три триггера на таблицу (таблицы переходов — по одному событию на триггер)
CREATE OR REPLACE FUNCTION my_sync_attach(tbl text, section text, owner_sql text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
    EXECUTE format('CREATE TRIGGER %I AFTER INSERT ON %I REFERENCING NEW TABLE AS new_rows
                    FOR EACH STATEMENT EXECUTE FUNCTION my_sync_bump(%L, %L)',
                   tbl || '_sync_ins', tbl, section, owner_sql);
    EXECUTE format('CREATE TRIGGER %I AFTER UPDATE ON %I REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
                    FOR EACH STATEMENT EXECUTE FUNCTION my_sync_bump(%L, %L)',
                   tbl || '_sync_upd', tbl, section, owner_sql);
    EXECUTE format('CREATE TRIGGER %I AFTER DELETE ON %I REFERENCING OLD TABLE AS old_rows
                    FOR EACH STATEMENT EXECUTE FUNCTION my_sync_bump(%L, %L)',
                   tbl || '_sync_del', tbl, section, owner_sql);
END;
$$;

-- владелец — своя колонка user_id
SELECT my_sync_attach(t, s, 'SELECT user_id FROM {rows}') FROM (VALUES
    ('my_art_object', 'works'),
    ('my_artist', 'artists'),
    ('my_sale', 'sales'),
    ('my_collection', 'collections'),
    ('my_collection_folder', 'collections'),
    ('my_collection_place', 'collections'),
    ('my_link', 'links'),
    ('my_exhibition', 'exhibitions'),
    ('my_contact', 'contacts'),
    ('my_contact_category', 'contacts'),
    ('my_contact_source', 'contacts'),
    ('my_note', 'notes'),
    ('my_task_board', 'tasks'),
    ('my_task', 'tasks'),
    ('my_task_status', 'tasks'),
    ('my_task_file', 'tasks'),
    ('my_report', 'reports'),
    ('my_file', 'files'),
    ('my_file_folder', 'files'),
    ('my_status', 'dicts'),
    ('my_seria', 'dicts'),
    ('my_media', 'dicts'),
    ('my_location', 'dicts'),
    ('my_tag', 'dicts'),
    ('my_portfolio', 'portfolios'),
    ('my_biography', 'texts'),
    ('my_cv', 'texts'),
    ('my_notification', 'notifications')
) v(t, s);

-- вложенные таблицы — владелец родительской записи
SELECT my_sync_attach(t, s, q) FROM (VALUES
    ('my_art_object_image', 'works', 'SELECT p.user_id FROM {rows} r JOIN my_art_object p ON p.id = r.art_id'),
    ('my_art_object_tag', 'works', 'SELECT p.user_id FROM {rows} r JOIN my_art_object p ON p.id = r.art_id'),
    ('my_art_object_user', 'works', 'SELECT p.user_id FROM {rows} r JOIN my_art_object p ON p.id = r.art_id'),
    ('my_art_object_link', 'links', 'SELECT p.user_id FROM {rows} r JOIN my_link p ON p.id = r.link_id'),
    ('my_link_artist', 'links', 'SELECT p.user_id FROM {rows} r JOIN my_link p ON p.id = r.link_id'),
    ('my_collection_work', 'collections', 'SELECT p.user_id FROM {rows} r JOIN my_collection p ON p.id = r.collection_id'),
    ('my_collection_view', 'collections', 'SELECT p.user_id FROM {rows} r JOIN my_collection p ON p.id = r.collection_id'),
    ('my_exhibition_work', 'exhibitions', 'SELECT p.user_id FROM {rows} r JOIN my_exhibition p ON p.id = r.exhibition_id'),
    ('my_exhibition_photo', 'exhibitions', 'SELECT p.user_id FROM {rows} r JOIN my_exhibition p ON p.id = r.exhibition_id'),
    ('my_contact_work', 'contacts', 'SELECT p.user_id FROM {rows} r JOIN my_contact p ON p.id = r.contact_id'),
    ('my_task_board_status', 'tasks', 'SELECT p.user_id FROM {rows} r JOIN my_task_board p ON p.id = r.board_id'),
    ('my_report_rate', 'reports', 'SELECT p.user_id FROM {rows} r JOIN my_report p ON p.id = r.report_id'),
    ('my_report_commission', 'reports', 'SELECT p.user_id FROM {rows} r JOIN my_report p ON p.id = r.report_id'),
    ('my_report_expense', 'reports', 'SELECT p.user_id FROM {rows} r JOIN my_report p ON p.id = r.report_id')
) v(t, s, q);

-- пользователи (команда галереи: имена, роли, квоты, налоги, профиль) —
-- сам пользователь и его галерея
SELECT my_sync_attach('my_user', 'team',
    'SELECT id FROM {rows} UNION SELECT managed_by_gallery_id FROM {rows}');

COMMIT;
