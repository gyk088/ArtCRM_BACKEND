import { ROLES } from '../bll/utils/const.js';

// Закрыть разделы для ролей — на сервере, а не только в меню.
// Использование в плагине роутов (до объявления роутов):
//   denyRolesOnRoutes(fastify, [ROLES.COLLECTOR])
// Добавляет в конец preHandler каждого роута плагина проверку роли — после
// auth(), когда request.user уже известен.
export function denyRoles(roles, message = 'Раздел недоступен для вашей роли') {
  return async function (request, reply) {
    const role = request.user?.f?.role;
    if (role && roles.includes(role)) {
      return reply.code(403).send({ error: message });
    }
  };
}

export function denyRolesOnRoutes(fastify, roles, message) {
  const check = denyRoles(roles, message);
  fastify.addHook('onRoute', (routeOptions) => {
    const pre = routeOptions.preHandler;
    routeOptions.preHandler = [...(Array.isArray(pre) ? pre : pre ? [pre] : []), check];
  });
}

// Разделы продаж — не для коллекционера (у него нет продаж)
export const NO_SALES_ROLES = [ROLES.COLLECTOR];
