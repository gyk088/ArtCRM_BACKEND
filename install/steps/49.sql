-- step 49
-- Заметки и файлы задачи:
--   my_note.task_id — заметка (из раздела «Заметки») привязана к задаче;
--     к одной задаче — сколько угодно заметок; задачу удалили — заметка остаётся
--   my_task_file — файлы из «Файлов», прикреплённые к задаче
BEGIN;

ALTER TABLE my_note ADD COLUMN task_id uuid REFERENCES my_task(id) ON DELETE SET NULL;
CREATE INDEX my_note_task_id_idx ON my_note(task_id);

CREATE TABLE my_task_file (
    task_id uuid NOT NULL REFERENCES my_task(id) ON DELETE CASCADE,
    file_id uuid NOT NULL REFERENCES my_file(id) ON DELETE CASCADE,
    user_id uuid REFERENCES my_user(id) ON DELETE SET NULL,
    ctime timestamp(6) with time zone NOT NULL DEFAULT now(),
    PRIMARY KEY (task_id, file_id)
);
CREATE INDEX my_task_file_file_id_idx ON my_task_file(file_id);

COMMIT;
