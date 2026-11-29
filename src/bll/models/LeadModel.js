import { PgObject } from 'pgobject';

// Заявка с лендинга (форма обратной связи), см. install/steps/55.sql
export default class LeadModel extends PgObject {
    static get schema() {
        return {
            id: { pk: true },
            name: { required: true },
            contact: { required: true },
            plan: {},
            message: {},
            handled: {},
            ip: {},
            ctime: {},
        }
    }

    static get table() {
        return 'my_lead';
    }
}
