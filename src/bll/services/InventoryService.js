import { PgObject } from 'pgobject';
import { sharingScopeUserIds, toPerson } from '../utils/userAccess.js';
import AuthorizationService from './AuthorizationService.js';
import { getFileBaseUrl, ROLES } from '../utils/const.js';
import { thumbUrl } from '../utils/thumbs.js';

// Инвентаризация (install/steps/60.sql). Видимость — как у работ: свои +
// для галереи и её менеджеров вся галерея (sharingScopeUserIds).
//
// Позиции — снимок работ на момент создания проверки. «Найдена в другом
// месте» — только отметка для отчёта: локацию работы не меняем.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ITEM_STATUSES = ['pending', 'found', 'misplaced', 'missing'];
const CONDITIONS = ['ok', 'damaged'];
const FILTER_KEYS = ['locations', 'statuses', 'artists', 'serias', 'tags'];

const err = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });
const text = (v, max, name) => {
    if (v === undefined || v === null || v === '') return null;
    if (typeof v !== 'string') throw err(`${name}: ожидается текст`);
    const t = v.trim();
    if (t.length > max) throw err(`${name}: не длиннее ${max} символов`);
    return t || null;
};
const uuidOrNull = (v, name) => {
    if (v === undefined || v === null || v === '') return null;
    if (!UUID_RE.test(String(v))) throw err(`${name}: неверный id`);
    return String(v);
};

function normalizeFilters(f) {
    const out = {};
    for (const key of FILTER_KEYS) {
        const arr = Array.isArray(f?.[key]) ? f[key].map(String).filter(id => UUID_RE.test(id)) : [];
        if (arr.length) out[key] = [...new Set(arr)].slice(0, 500);
    }
    return out;
}

const fileRef = (id, ext, name) => (id ? { id, ext, name: name ?? null, url: `${getFileBaseUrl()}/${id}.${ext}`, thumb_url: thumbUrl(id, ext) } : null);
const person = (id, name, surname) => (id ? { id, name: name ?? null, surname: surname ?? null } : null);

export default class InventoryService {
    static async __scope(actorUser) {
        return sharingScopeUserIds(actorUser);
    }

    static async __get(id, actorUser) {
        if (!UUID_RE.test(String(id))) throw err('Инвентаризация не найдена', 404);
        const scope = await InventoryService.__scope(actorUser);
        const { rows } = await PgObject.query('SELECT * FROM my_inventory WHERE id = $1 AND user_id = ANY($2::uuid[])', [id, scope]);
        if (!rows[0]) throw err('Инвентаризация не найдена', 404);
        return { inv: rows[0], scope };
    }

    static __assertOpen(inv) {
        if (inv.status !== 'open') throw err('Инвентаризация завершена — изменить отметки нельзя', 409);
    }

    /** Фото-подтверждение — файл из пула пользователя */
    static async __checkPhoto(fileId, scope) {
        const id = uuidOrNull(fileId, 'Фото');
        if (!id) return null;
        const { rows } = await PgObject.query('SELECT 1 FROM my_file WHERE id = $1 AND user_id = ANY($2::uuid[])', [id, scope]);
        if (!rows[0]) throw err('Фото не найдено');
        return id;
    }

    // ===================== Список и создание =====================

    static async list(actorUser) {
        const scope = await InventoryService.__scope(actorUser);
        const { rows } = await PgObject.query(`
            SELECT i.id, i.name, i.filters, i.status, i.ctime, i.utime, i.closed_at,
                   cu.id AS c_id, cu.name AS c_name, cu.surname AS c_surname,
                   COUNT(it.id)::int AS total,
                   COUNT(it.id) FILTER (WHERE it.status <> 'pending')::int AS checked,
                   COUNT(it.id) FILTER (WHERE it.status = 'found')::int AS found,
                   COUNT(it.id) FILTER (WHERE it.status = 'misplaced')::int AS misplaced,
                   COUNT(it.id) FILTER (WHERE it.status = 'missing')::int AS missing,
                   (SELECT COUNT(*)::int FROM my_inventory_extra e WHERE e.inventory_id = i.id) AS extras
            FROM my_inventory i
            LEFT JOIN my_inventory_item it ON it.inventory_id = i.id
            LEFT JOIN my_user cu ON cu.id = i.created_by
            WHERE i.user_id = ANY($1::uuid[])
            GROUP BY i.id, cu.id
            ORDER BY i.ctime DESC
        `, [scope]);
        return rows.map(r => ({
            id: r.id, name: r.name, filters: r.filters || {}, status: r.status,
            ctime: r.ctime, utime: r.utime, closed_at: r.closed_at,
            created_by: person(r.c_id, r.c_name, r.c_surname),
            stats: { total: r.total, checked: r.checked, found: r.found, misplaced: r.misplaced, missing: r.missing, extras: r.extras },
        }));
    }

    /** SQL-условие отбора работ по фильтру (параметры добавляются в params) */
    static __worksWhere(filters, params) {
        const add = (v) => { params.push(v); return `$${params.length}`; };
        const where = [];
        if (filters.locations) where.push(`a.location = ANY(${add(filters.locations)}::uuid[])`);
        if (filters.statuses) where.push(`a.status = ANY(${add(filters.statuses)}::uuid[])`);
        if (filters.artists) where.push(`a.artist = ANY(${add(filters.artists)}::uuid[])`);
        if (filters.serias) where.push(`a.seria = ANY(${add(filters.serias)}::uuid[])`);
        if (filters.tags) where.push(`EXISTS (SELECT 1 FROM my_art_object_tag t WHERE t.art_id = a.id AND t.tag_id = ANY(${add(filters.tags)}::uuid[]))`);
        return where;
    }

    /** Сколько работ попадёт в проверку с таким фильтром (окно «Новая инвентаризация») */
    static async preview(actorUser, filters) {
        const scope = await InventoryService.__scope(actorUser);
        const params = [scope];
        const where = ['a.user_id = ANY($1::uuid[])', ...InventoryService.__worksWhere(normalizeFilters(filters), params)];
        const { rows } = await PgObject.query(`SELECT COUNT(*)::int AS n FROM my_art_object a WHERE ${where.join(' AND ')}`, params);
        return { count: rows[0].n };
    }

    static async create(actorUser, data) {
        const name = text(data?.name, 200, 'Название') || `Инвентаризация ${new Date().toLocaleDateString('ru-RU')}`;
        const filters = normalizeFilters(data?.filters);
        const scope = await InventoryService.__scope(actorUser);
        // владелец — галерея (если пользователь в галерее), иначе сам: так
        // проверку видят и проводят все менеджеры галереи
        const owner = AuthorizationService.gallerySharingScope(toPerson(actorUser)) || actorUser.f.id;

        const params = [scope];
        const where = ['a.user_id = ANY($1::uuid[])', ...InventoryService.__worksWhere(filters, params)];
        const count = (await PgObject.query(`SELECT COUNT(*)::int AS n FROM my_art_object a WHERE ${where.join(' AND ')}`, params)).rows[0].n;
        if (!count) throw err('По этому фильтру нет работ — измените условия');

        return PgObject.createTransaction(async () => {
            const { rows } = await PgObject.query(
                `INSERT INTO my_inventory (user_id, name, filters, created_by) VALUES ($1, $2, $3::jsonb, $4) RETURNING id`,
                [owner, name, JSON.stringify(filters), actorUser.f.id]
            );
            const id = rows[0].id;
            await PgObject.query(
                `INSERT INTO my_inventory_item (inventory_id, art_id)
                 SELECT ${'$' + (params.length + 1)}::uuid, a.id FROM my_art_object a WHERE ${where.join(' AND ')}`,
                [...params, id]
            );
            return { id, count };
        });
    }

    // ===================== Проверка =====================

    static async get(id, actorUser) {
        const { inv } = await InventoryService.__get(id, actorUser);
        const items = (await PgObject.query(`
            SELECT it.*, a.name AS art_name, a.barcode, a.size, a.year, a.technique,
                   ar.id AS artist_id, ar.name AS artist_name,
                   l.id AS loc_id, l.name AS loc_name,
                   st.id AS st_id, st.name AS st_name, st.color AS st_color,
                   f.id AS f_id, f.ext AS f_ext,
                   pf.id AS pf_id, pf.ext AS pf_ext, pf.name AS pf_name,
                   cu.name AS cu_name, cu.surname AS cu_surname
            FROM my_inventory_item it
            JOIN my_art_object a ON a.id = it.art_id
            LEFT JOIN my_artist ar ON ar.id::text = a.artist::text
            LEFT JOIN my_location l ON l.id::text = a.location::text
            LEFT JOIN my_status st ON st.id::text = a.status::text
            LEFT JOIN my_file f ON f.id = a.avatar_id
            LEFT JOIN my_file pf ON pf.id = it.photo_file_id
            LEFT JOIN my_user cu ON cu.id = it.checked_by
            WHERE it.inventory_id = $1
            ORDER BY l.name NULLS LAST, a.name
        `, [inv.id])).rows.map(InventoryService.__itemDto);
        const extras = (await PgObject.query(`
            SELECT e.*, a.name AS art_name, a.barcode, pf.ext AS pf_ext, pf.name AS pf_name,
                   cu.name AS cu_name, cu.surname AS cu_surname
            FROM my_inventory_extra e
            LEFT JOIN my_art_object a ON a.id = e.art_id
            LEFT JOIN my_file pf ON pf.id = e.photo_file_id
            LEFT JOIN my_user cu ON cu.id = e.scanned_by
            WHERE e.inventory_id = $1
            ORDER BY e.scanned_at DESC
        `, [inv.id])).rows.map(InventoryService.__extraDto);
        const [created, closed] = await Promise.all([inv.created_by, inv.closed_by].map(async (uid) => {
            if (!uid) return null;
            const r = (await PgObject.query('SELECT id, name, surname FROM my_user WHERE id = $1', [uid])).rows[0];
            return r ? person(r.id, r.name, r.surname) : null;
        }));
        return {
            id: inv.id, name: inv.name, filters: inv.filters || {}, status: inv.status,
            ctime: inv.ctime, utime: inv.utime, closed_at: inv.closed_at,
            created_by: created, closed_by: closed,
            items, extras,
        };
    }

    static __itemDto(r) {
        return {
            id: r.id,
            art_id: r.art_id,
            status: r.status,
            found_location: r.found_location,
            condition: r.condition,
            comment: r.comment,
            photo: r.pf_id ? fileRef(r.pf_id, r.pf_ext, r.pf_name) : null,
            photo_file_id: r.photo_file_id,
            checked_at: r.checked_at,
            checked_by: r.checked_by ? person(r.checked_by, r.cu_name, r.cu_surname) : null,
            utime: r.utime,
            work: {
                id: r.art_id, name: r.art_name, barcode: r.barcode, size: r.size, year: r.year, technique: r.technique,
                artist: r.artist_id ? { id: r.artist_id, name: r.artist_name } : null,
                location: r.loc_id ? { id: r.loc_id, name: r.loc_name } : null,
                status: r.st_id ? { id: r.st_id, name: r.st_name, color: r.st_color } : null,
                avatar: r.f_id ? fileRef(r.f_id, r.f_ext) : null,
            },
        };
    }

    static __extraDto(r) {
        return {
            id: r.id, code: r.code, art_id: r.art_id, comment: r.comment,
            work: r.art_id ? { id: r.art_id, name: r.art_name, barcode: r.barcode } : null,
            photo: r.photo_file_id ? fileRef(r.photo_file_id, r.pf_ext, r.pf_name) : null,
            photo_file_id: r.photo_file_id,
            scanned_at: r.scanned_at,
            scanned_by: r.scanned_by ? person(r.scanned_by, r.cu_name, r.cu_surname) : null,
        };
    }

    /** Отметка по работе: статус, где найдена (только для отчёта), состояние, комментарий, фото */
    static async mark(id, artId, data, actorUser) {
        const { inv, scope } = await InventoryService.__get(id, actorUser);
        InventoryService.__assertOpen(inv);
        if (!UUID_RE.test(String(artId))) throw err('Работа не найдена', 404);
        const sets = [];
        const params = [inv.id, artId];
        const add = (col, v) => { params.push(v); sets.push(`${col} = $${params.length}`); };
        if (data.status !== undefined) {
            if (!ITEM_STATUSES.includes(data.status)) throw err('Неизвестный статус');
            add('status', data.status);
        }
        if (data.found_location !== undefined) add('found_location', text(data.found_location, 200, 'Где найдена'));
        if (data.condition !== undefined) {
            if (data.condition !== null && !CONDITIONS.includes(data.condition)) throw err('Неизвестное состояние');
            add('condition', data.condition);
        }
        if (data.comment !== undefined) add('comment', text(data.comment, 1000, 'Комментарий'));
        if (data.photo_file_id !== undefined) add('photo_file_id', await InventoryService.__checkPhoto(data.photo_file_id, scope));
        if (!sets.length) throw err('Нечего сохранять');
        const pending = data.status === 'pending';
        params.push(pending ? null : actorUser.f.id);
        sets.push(`checked_by = $${params.length}`, `checked_at = ${pending ? 'NULL' : 'now()'}`, 'utime = now()');
        const { rows } = await PgObject.query(
            `UPDATE my_inventory_item SET ${sets.join(', ')} WHERE inventory_id = $1 AND art_id = $2 RETURNING id`,
            params
        );
        if (!rows[0]) throw err('Этой работы нет в проверке', 404);
        await PgObject.query('UPDATE my_inventory SET utime = now() WHERE id = $1', [inv.id]);
        return InventoryService.__item(inv.id, artId);
    }

    static async __item(invId, artId) {
        const full = (await PgObject.query(`
            SELECT it.*, a.name AS art_name, a.barcode, a.size, a.year, a.technique,
                   ar.id AS artist_id, ar.name AS artist_name, l.id AS loc_id, l.name AS loc_name,
                   st.id AS st_id, st.name AS st_name, st.color AS st_color, f.id AS f_id, f.ext AS f_ext,
                   pf.id AS pf_id, pf.ext AS pf_ext, pf.name AS pf_name, cu.name AS cu_name, cu.surname AS cu_surname
            FROM my_inventory_item it
            JOIN my_art_object a ON a.id = it.art_id
            LEFT JOIN my_artist ar ON ar.id::text = a.artist::text
            LEFT JOIN my_location l ON l.id::text = a.location::text
            LEFT JOIN my_status st ON st.id::text = a.status::text
            LEFT JOIN my_file f ON f.id = a.avatar_id
            LEFT JOIN my_file pf ON pf.id = it.photo_file_id
            LEFT JOIN my_user cu ON cu.id = it.checked_by
            WHERE it.inventory_id = $1 AND it.art_id = $2
        `, [invId, artId])).rows[0];
        return full ? InventoryService.__itemDto(full) : null;
    }

    /**
     * Скан кода: работа из проверки → её позиция; работа пула не из проверки
     * или неизвестный код → «лишние» (повторный скан того же — без дубля).
     */
    static async scan(id, data, actorUser) {
        const { inv, scope } = await InventoryService.__get(id, actorUser);
        const code = text(data?.code, 100, 'Код');
        if (!code) throw err('Пустой код');
        const work = (await PgObject.query(
            'SELECT id, name, barcode FROM my_art_object WHERE user_id = ANY($1::uuid[]) AND lower(barcode) = lower($2) LIMIT 1',
            [scope, code]
        )).rows[0];
        if (work) {
            const item = await InventoryService.__item(inv.id, work.id);
            if (item) return { kind: 'item', item };
        }
        InventoryService.__assertOpen(inv);
        const extra = await InventoryService.__addExtra(inv, { code, art_id: work?.id || null }, scope, actorUser);
        return { kind: work ? 'extra' : 'unknown', extra };
    }

    static async addExtra(id, data, actorUser) {
        const { inv, scope } = await InventoryService.__get(id, actorUser);
        InventoryService.__assertOpen(inv);
        const code = text(data?.code, 100, 'Код');
        let artId = uuidOrNull(data?.art_id, 'Работа');
        if (!artId && code) {
            const w = (await PgObject.query('SELECT id FROM my_art_object WHERE user_id = ANY($1::uuid[]) AND lower(barcode) = lower($2) LIMIT 1', [scope, code])).rows[0];
            artId = w?.id || null;
        }
        return InventoryService.__addExtra(inv, {
            code, art_id: artId,
            comment: text(data?.comment, 1000, 'Комментарий'),
            photo_file_id: await InventoryService.__checkPhoto(data?.photo_file_id, scope),
        }, scope, actorUser);
    }

    static async __addExtra(inv, e, scope, actorUser) {
        if (e.art_id) {
            const own = (await PgObject.query('SELECT 1 FROM my_art_object WHERE id = $1 AND user_id = ANY($2::uuid[])', [e.art_id, scope])).rows[0];
            if (!own) e.art_id = null;
        }
        // уже есть такая «лишняя» (тот же код или та же работа) — дополняем её
        const dup = (await PgObject.query(
            `SELECT id FROM my_inventory_extra WHERE inventory_id = $1
               AND (($2::uuid IS NOT NULL AND art_id = $2) OR ($3::text IS NOT NULL AND lower(code) = lower($3))) LIMIT 1`,
            [inv.id, e.art_id, e.code]
        )).rows[0];
        let extraId;
        if (dup) {
            extraId = dup.id;
            if (e.comment !== undefined || e.photo_file_id !== undefined) {
                await PgObject.query(
                    'UPDATE my_inventory_extra SET comment = COALESCE($2, comment), photo_file_id = COALESCE($3, photo_file_id) WHERE id = $1',
                    [dup.id, e.comment ?? null, e.photo_file_id ?? null]
                );
            }
        } else {
            extraId = (await PgObject.query(
                `INSERT INTO my_inventory_extra (inventory_id, code, art_id, comment, photo_file_id, scanned_by)
                 VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
                [inv.id, e.code, e.art_id, e.comment ?? null, e.photo_file_id ?? null, actorUser.f.id]
            )).rows[0].id;
        }
        await PgObject.query('UPDATE my_inventory SET utime = now() WHERE id = $1', [inv.id]);
        const r = (await PgObject.query(`
            SELECT e.*, a.name AS art_name, a.barcode, pf.ext AS pf_ext, pf.name AS pf_name, cu.name AS cu_name, cu.surname AS cu_surname
            FROM my_inventory_extra e LEFT JOIN my_art_object a ON a.id = e.art_id
            LEFT JOIN my_file pf ON pf.id = e.photo_file_id LEFT JOIN my_user cu ON cu.id = e.scanned_by
            WHERE e.id = $1`, [extraId])).rows[0];
        return InventoryService.__extraDto(r);
    }

    /** Завершить: непроверенные → «не найдена» */
    static async close(id, actorUser) {
        const { inv } = await InventoryService.__get(id, actorUser);
        InventoryService.__assertOpen(inv);
        await PgObject.query(
            `UPDATE my_inventory_item SET status = 'missing', checked_at = now(), checked_by = $2, utime = now()
              WHERE inventory_id = $1 AND status = 'pending'`,
            [inv.id, actorUser.f.id]
        );
        await PgObject.query(
            `UPDATE my_inventory SET status = 'closed', closed_by = $2, closed_at = now(), utime = now() WHERE id = $1`,
            [inv.id, actorUser.f.id]
        );
        return InventoryService.get(inv.id, actorUser);
    }

    /** Удалить — создатель или сама галерея */
    static async remove(id, actorUser) {
        const { inv } = await InventoryService.__get(id, actorUser);
        const isOwnerGallery = actorUser.f.role === ROLES.GALLERY && inv.user_id === actorUser.f.id;
        if (inv.created_by !== actorUser.f.id && !isOwnerGallery && actorUser.f.id !== inv.user_id) {
            throw err('Удалить может создатель проверки или галерея', 403);
        }
        await PgObject.query('DELETE FROM my_inventory WHERE id = $1', [inv.id]);
        return { success: true };
    }

    /** Проверки, в которых была работа (карточка работы) */
    static async artHistory(artId, actorUser) {
        if (!UUID_RE.test(String(artId))) throw err('Работа не найдена', 404);
        const scope = await InventoryService.__scope(actorUser);
        const { rows } = await PgObject.query(`
            SELECT i.id AS inventory_id, i.name AS inventory_name, i.status AS inventory_status, i.ctime AS inventory_ctime,
                   it.status, it.found_location, it.condition, it.comment, it.checked_at,
                   pf.id AS pf_id, pf.ext AS pf_ext, pf.name AS pf_name,
                   cu.id AS cu_id, cu.name AS cu_name, cu.surname AS cu_surname
            FROM my_inventory_item it
            JOIN my_inventory i ON i.id = it.inventory_id
            JOIN my_art_object a ON a.id = it.art_id
            LEFT JOIN my_file pf ON pf.id = it.photo_file_id
            LEFT JOIN my_user cu ON cu.id = it.checked_by
            WHERE it.art_id = $1 AND a.user_id = ANY($2::uuid[]) AND i.user_id = ANY($2::uuid[])
            ORDER BY COALESCE(it.checked_at, i.ctime) DESC
        `, [artId, scope]);
        return rows.map(r => ({
            inventory: { id: r.inventory_id, name: r.inventory_name, status: r.inventory_status, ctime: r.inventory_ctime },
            status: r.status, found_location: r.found_location, condition: r.condition, comment: r.comment,
            checked_at: r.checked_at,
            checked_by: r.cu_id ? person(r.cu_id, r.cu_name, r.cu_surname) : null,
            photo: r.pf_id ? fileRef(r.pf_id, r.pf_ext, r.pf_name) : null,
        }));
    }
}
