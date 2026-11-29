import { PgObject } from 'pgobject';
import AuthorizationService from './AuthorizationService.js';
import { toPerson } from '../utils/userAccess.js';

// Версии данных для работы с данными на устройстве (install/steps/58.sql).
//
// Счётчики my_sync_version увеличивают триггеры базы при любом изменении.
// Здесь — только чтение нескольких строк по ключу: по каждому разделу
// отпечаток версий всех владельцев, чьи данные видит пользователь (сам он +
// для галереи и её менеджеров — вся галерея, как в списках работ/отчётов,
// см. sharingScopeUserIds). Отпечаток меняется при любом изменении у любого
// из них — приложение сравнивает его с запомненным и перезагружает только
// изменившиеся разделы.
export default class SyncService {
  static async state(actorUser) {
    const person = toPerson(actorUser);
    const scope = AuthorizationService.gallerySharingScope(person);
    const { rows } = await PgObject.query(`
      WITH owners AS (
        SELECT $1::uuid AS id
        UNION SELECT $2::uuid WHERE $2::uuid IS NOT NULL
        UNION SELECT id FROM my_user WHERE $2::uuid IS NOT NULL AND managed_by_gallery_id = $2 AND role = 'manager'
      )
      -- отпечаток раздела — по каждому участнику «id:версия»: меняется при
      -- любом изменении у любого участника и при смене состава галереи
      -- (сумма версий могла бы случайно совпасть)
      SELECT v.section,
             left(md5(string_agg(v.owner_id::text || ':' || v.version, ',' ORDER BY v.owner_id)), 16) AS version,
             max(v.utime) AS utime
      FROM my_sync_version v
      JOIN owners o ON o.id = v.owner_id
      -- уведомления — только свои (у коллег свои уведомления)
      WHERE v.section <> 'notifications' OR v.owner_id = $1
      GROUP BY v.section
    `, [person.id, scope]);
    const sections = {};
    for (const r of rows) sections[r.section] = r.version;
    return { server_time: new Date().toISOString(), sections };
  }
}
