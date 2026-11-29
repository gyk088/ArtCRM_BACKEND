import NotificationController from '../../../controllers/notification.js'
import auth from '../../../hooks/preHendler.js';

// Уведомления текущего пользователя (см. NotificationService)
export default async function notificationRoutes(fastify) {
    const pre = { preHandler: [auth()] };
    fastify.get('/', pre, NotificationController.list)
    // счётчик непрочитанных опрашивается раз в минуту — без обновления
    // сессии (записи в my_session), как проверка версий /sync/state
    fastify.get('/unread', { preHandler: [auth(null, { touchSession: false })] }, NotificationController.unread)
    fastify.post('/read', pre, NotificationController.markRead)
    fastify.delete('/:id', pre, NotificationController.remove)
}
