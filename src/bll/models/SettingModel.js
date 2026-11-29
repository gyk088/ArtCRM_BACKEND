import { PgObject } from 'pgobject';

// Настройка сайта (группа значений по ключу), см. install/steps/56.sql и SettingService
export default class SettingModel extends PgObject {
    static get schema() {
        return {
            key: { pk: true },
            value: {},
            mtime: {},
            updated_by: {},
        }
    }

    static get table() {
        return 'my_setting';
    }
}
