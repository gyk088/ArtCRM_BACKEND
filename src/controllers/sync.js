import SyncService from '../bll/services/SyncService.js';

export default class SyncController {
    // GET /api/v1/sync/state — версии разделов данных (см. SyncService)
    static async state(request, reply) {
        try {
            reply.header('Cache-Control', 'no-store');
            return await SyncService.state(request.user);
        } catch (error) {
            return reply.code(400).send({ error: error.message });
        }
    }
}
