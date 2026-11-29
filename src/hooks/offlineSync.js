// Синхронизация изменений, сделанных без интернета (PWA, см. src/offline/
// во фронтенде). Два правила для запросов, которые присылает приложение:
//
// 1. Idempotency-Key — одно и то же изменение не выполняется дважды. Если
//    связь оборвалась после того, как сервер уже сохранил изменение,
//    приложение отправит его снова; тогда возвращаем сохранённый ответ
//    (заголовок x-idempotent-replay: 1) и ничего не меняем.
// 2. X-Base-Utime — время изменения записи, которую человек правил офлайн.
//    Если с тех пор запись поменяли на сервере — 409 Conflict (кто-то
//    успел раньше). Приложение покажет конфликт и даст выбрать «оставить
//    моё» (повтор с X-Force: 1) или «взять с сервера».
//
// Хуки глобальные и выполняются ДО авторизации маршрута — поэтому ключ
// привязан к сессии (заголовок Authorization), а при конфликте наружу
// уходит только время изменения, без содержимого записи.
import crypto from 'crypto';
import { PgObject } from 'pgobject';

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const KEY_RE = /^[A-Za-z0-9_-]{8,100}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEEP_DAYS = 30;

// Какую запись меняет запрос — для проверки версии (X-Base-Utime)
const fromParam = ({ params }) => params?.id;
const fromBody = ({ body }) => body?.id;
const CONFLICT_RULES = {
    'PUT /api/v1/art/art-objects/:id': { table: 'my_art_object', id: fromParam },
    'PUT /api/v1/art/art-objects': { table: 'my_art_object', id: fromBody },
    'PUT /api/v1/contacts/:id': { table: 'my_contact', id: fromParam },
    'PUT /api/v1/notes/:id': { table: 'my_note', id: fromParam },
    'PUT /api/v1/collections/:id': { table: 'my_collection', id: fromParam },
    'PUT /api/v1/sales/:id': { table: 'my_sale', id: fromParam },
};

function ruleKey(request) {
    const url = String(request.routeOptions?.url || '').replace(/\/+$/, '');
    return `${request.method} ${url}`;
}

function keyHash(request) {
    const raw = request.headers['idempotency-key'];
    if (!raw || !MUTATING.has(request.method) || !KEY_RE.test(String(raw))) return null;
    const session = String(request.headers.authorization || '');
    return crypto.createHash('sha256').update(`${session}|${raw}`).digest('hex');
}

export default function registerOfflineSync(fastify) {
    fastify.addHook('preHandler', async (request, reply) => {
        // 1. уже выполняли — отдаём сохранённый ответ
        const key = keyHash(request);
        if (key) {
            request.idempotencyKey = key;
            const done = (await PgObject.query('SELECT status, body FROM my_idempotency WHERE key = $1', [key])).rows[0];
            if (done) {
                request.idempotentReplay = true;
                reply.code(done.status).header('x-idempotent-replay', '1')
                    .header('content-type', 'application/json; charset=utf-8');
                return reply.send(done.body ?? '');
            }
        }

        // 2. запись поменяли на сервере после того, как её правили офлайн
        const base = request.headers['x-base-utime'];
        const rule = base && !request.headers['x-force'] ? CONFLICT_RULES[ruleKey(request)] : null;
        if (rule) {
            const id = rule.id(request);
            const baseTime = Date.parse(String(base));
            if (id && UUID_RE.test(String(id)) && !Number.isNaN(baseTime)) {
                const row = (await PgObject.query(`SELECT utime FROM ${rule.table} WHERE id = $1`, [id])).rows[0];
                const serverTime = row?.utime ? new Date(row.utime).getTime() : null;
                // секунда запаса — время в базе с микросекундами, у клиента — с миллисекундами
                if (serverTime && serverTime > baseTime + 1000) {
                    request.offlineConflict = true;
                    return reply.code(409).send({ error: 'Conflict', server_utime: new Date(serverTime).toISOString() });
                }
            }
        }
    });

    // Запоминаем ответ на изменение с ключом. Не запоминаем ошибки сервера
    // (их можно повторить), отказ в доступе и конфликт.
    //
    // ВАЖНО: хук синхронный (callback, не async) и пишет в базу в фоне.
    // Контроллеры проекта отвечают ошибкой через reply.send() без return и
    // рассчитывают, что ответ уходит сразу; лишний асинхронный onSend-хук
    // сдвигает отправку на такт — Fastify пытается ответить второй раз и
    // процесс падает (ERR_HTTP_HEADERS_SENT).
    fastify.addHook('onSend', (request, reply, payload, done) => {
        const key = request.idempotencyKey;
        const status = reply.statusCode;
        const storable = key && !request.idempotentReplay && !request.offlineConflict
            && status < 500 && status !== 401 && status !== 403 && status !== 409
            && (typeof payload === 'string' || payload === null || payload === undefined);
        if (storable) {
            PgObject.query(
                'INSERT INTO my_idempotency (key, status, body) VALUES ($1, $2, $3) ON CONFLICT (key) DO NOTHING',
                [key, status, payload ?? null]
            ).then(() => (Math.random() < 0.02
                ? PgObject.query(`DELETE FROM my_idempotency WHERE ctime < now() - interval '${KEEP_DAYS} days'`)
                : null
            )).catch(e => request.log.error(e, 'offline sync: idempotency store failed'));
        }
        done(null, payload);
    });
}
