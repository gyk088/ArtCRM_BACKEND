import SyncController from '../../../controllers/sync.js'
import auth from '../../../hooks/preHendler.js';

// Работа с данными на устройстве: «изменилось ли что-то на сервере»
export default async function syncRoutes(fastify, _options) {
    // без обновления сессии — запрос частый (раз в минуту у каждого
    // пользователя), а запись в my_session на каждый стоила дороже самой проверки
    fastify.get('/state', {preHandler: [auth(null, { touchSession: false })]}, SyncController.state)
}
