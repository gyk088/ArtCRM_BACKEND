import AuthService from '../bll/services/AuthService.js';

// options.touchSession: false — не обновлять сессию (IP, время) на этом
// запросе: для частых служебных запросов вроде проверки версий /sync/state
export default function auth (rolesArray, { touchSession = true } = {}) {
  return async function(request, reply) {
    try {
      const token = request.headers?.authorization?.replace('Bearer ', '');
      if (!token) {
        throw new Error('No token was sent');
      }

      const result = await AuthService.loginByToken(
        token,
        request.ip,
        request.headers['user-agent'],
        request.headers['x-fcm'],
        { touch: touchSession }
      );

      if (!result) {
        throw new Error('Authentication failed! No such user');
      }

      const { user, impersonatedBy } = result;

      if (rolesArray &&rolesArray?.length && !rolesArray.includes(user.f.role)) {
        // Аутентификация прошла успешно, но роли не хватает для этого роута —
        // это 403 (Forbidden), а не 401 (Unauthorized).
        return reply.code(403).send(new Error(`No access! User: ${user.f.name}, ${user.f.role}`));
      }
      request.user = user;
      request.impersonatedBy = impersonatedBy;
    } catch (error) {
      // return reply — Fastify дождётся отправки ответа и не пойдёт дальше в
      // маршрут (без return это держалось только на порядке микрозадач)
      return reply.code(401).send(error);
    }
  }
}