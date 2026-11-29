import { PgObject } from 'pgobject';
import SettingService from '../bll/services/SettingService.js';
import { ROLES } from '../bll/utils/const.js';

// Режим обслуживания («Настройки сайта» → «Регистрация и доступ»).
//
// Пока включён, запросы к API от вошедших пользователей получают 503 с
// текстом из настроек и заголовком x-maintenance: 1 — фронтенд показывает
// экран «Ведутся работы», а изменения, сделанные в это время, остаются в
// очереди на устройстве и отправятся после (как без интернета).
//
// Работают как обычно:
//   - супер-админ (в том числе когда он вошёл под другим пользователем);
//   - запросы без входа: публичные страницы и ссылки для клиентов, лендинг
//     и заявки, настройки для лендинга, вход (чтобы супер-админ мог войти);
//   - выход из аккаунта.
// Регистрация во время обслуживания закрыта.
const ALWAYS = new Set(['/api/v1/settings/public', '/api/v1/auth/login', '/api/v1/auth/logout']);
const CLOSED_WITHOUT_LOGIN = new Set(['/api/v1/auth/register', '/api/v1/auth/register-invite']);

async function isSuperAdminToken(token) {
  const { rows } = await PgObject.query(
    `SELECT u.role, iu.role AS by_role
       FROM my_session s
       JOIN my_user u ON u.id = s.user_id
       LEFT JOIN my_user iu ON iu.id = s.impersonated_by
      WHERE s.token = $1
      LIMIT 1`,
    [token]
  );
  return !!rows[0] && (rows[0].role === ROLES.SUPER_ADMIN || rows[0].by_role === ROLES.SUPER_ADMIN);
}

export default function registerMaintenance(fastify) {
  fastify.addHook('onRequest', async (request, reply) => {
    const path = request.url.split('?')[0];
    if (!path.startsWith('/api/') || ALWAYS.has(path)) return;

    let m;
    try {
      m = await SettingService.get('maintenance');
    } catch (e) {
      request.log.error(e, 'maintenance: settings');
      return;
    }
    if (!m?.enabled) return;

    const token = request.headers?.authorization?.replace('Bearer ', '');
    if (!token && !CLOSED_WITHOUT_LOGIN.has(path)) return;
    if (token && await isSuperAdminToken(token).catch(() => false)) return;

    return reply
      .code(503)
      .header('x-maintenance', '1')
      .header('Retry-After', '120')
      .send({ error: m.text, message: m.text, maintenance: true });
  });
}
