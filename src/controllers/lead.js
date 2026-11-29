import LeadService from '../bll/services/LeadService.js';

const fail = (reply, error) => reply.code(error.statusCode || 400).send({ error: error.message });

export default class LeadController {
    // POST /api/v1/leads — форма обратной связи на лендинге (без входа)
    static async create(request, reply) {
        try {
            return await LeadService.create(request.body, request.ip, request.log);
        } catch (error) {
            return fail(reply, error);
        }
    }

    // GET /api/v1/admin/leads — список заявок (супер-админ)
    static async list(request, reply) {
        try {
            return await LeadService.list();
        } catch (error) {
            return fail(reply, error);
        }
    }

    // PATCH /api/v1/admin/leads/:id — { handled: true|false }
    static async setHandled(request, reply) {
        try {
            return await LeadService.setHandled(request.params.id, request.body?.handled);
        } catch (error) {
            return fail(reply, error);
        }
    }
}
