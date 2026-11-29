import SyncController from '../../../controllers/sync.js'
import auth from '../../../hooks/preHendler.js';

// Работа с данными на устройстве: «изменилось ли что-то на сервере»
export default async function syncRoutes(fastify, _options) {
    fastify.get('/state', {preHandler: [auth()]}, SyncController.state)
}
