import { PgObject } from 'pgobject';
import ReportModel from '../models/ReportModel.js';
import UserModel from '../models/UserModel.js';
import AuthorizationService from './AuthorizationService.js';
import { toPerson } from '../utils/userAccess.js';
import { CURRENCIES, getFileBaseUrl } from '../utils/const.js';
import { thumbUrl } from '../utils/thumbs.js';
import { normalizeTaxPct, normalizeTaxBase, taxHolderId } from '../utils/tax.js';
import { ROLES } from '../utils/const.js';

// sales — продажи по фильтрам; manual — только выбранные вручную работы
// (проданные; список — filters.works)
const REPORT_TYPES = ['sales', 'manual'];
const MAX_MANUAL_WORKS = 2000;
const MAX_EXPENSES = 500;
const MAX_NAME_LENGTH = 200;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DISCOUNT_MODES = ['any', 'none', 'with'];
const ARTIST_PAID_MODES = ['any', 'paid', 'unpaid'];

const round2 = (n) => Math.round(n * 100) / 100;
const toNum = (v) => (v === null || v === undefined ? null : Number(v));

// Условие видимости по владельцу — то же, что у работ (MyArtObject.getAllWithAvatar):
// свои записи + (для Gallery и её Manager'ов) записи всей галереи.
// $1 — id вызывающего, $2 — gallerySharingScope или null.
function visibleOwnerSql(column) {
    return `(${column} = $1
        OR ($2::uuid IS NOT NULL AND (
            ${column} = $2
            OR ${column} IN (SELECT id FROM my_user WHERE managed_by_gallery_id = $2 AND role = 'manager')
        )))`;
}

/**
 * Сохраняемые отчёты (my_report) с собственной таблицей курсов
 * (my_report_rate). Сейчас один тип — отчёт о продажах (my_sale).
 *
 * Пересчёт: сумма в валюте отчёта = сумма × rate(валюта сделки), где rate —
 * сколько единиц валюты отчёта стоит 1 единица валюты сделки. Курс самой
 * валюты отчёта всегда 1. Продажи в валюте без курса не выбрасываются
 * молча: они остаются в таблице без пересчёта и перечислены в
 * summary.missing_rates, но в итоговые суммы не входят.
 *
 * Доступ к отчёту — по тем же правилам, что и к работам: свой; в галерее —
 * общий для галереи и её менеджеров (AuthorizationService.canAccessWorkOwner),
 * удалять — автор или сама галерея (canDeleteWorkOwner).
 */
export default class ReportService {
    // ============= ДОСТУП =============

    static async __getAccessible(id, actorUser, { forDelete = false } = {}) {
        if (!UUID_RE.test(String(id))) throw new Error('Report not found');
        const report = await ReportModel.getById(id);
        if (!report) throw new Error('Report not found');

        if (report.f.user_id !== actorUser.f.id) {
            const owner = await UserModel.getUserById(report.f.user_id);
            const actor = toPerson(actorUser);
            const allowed = owner && (forDelete
                ? AuthorizationService.canDeleteWorkOwner(actor, toPerson(owner))
                : AuthorizationService.canAccessWorkOwner(actor, toPerson(owner)));
            if (!allowed) throw new Error('Report not found');
        }
        return report;
    }

    // ============= НОРМАЛИЗАЦИЯ =============

    static __normalizeName(name) {
        if (typeof name !== 'string' || !name.trim()) throw new Error('Report name is required');
        if (name.length > MAX_NAME_LENGTH) throw new Error(`Report name too long (max ${MAX_NAME_LENGTH})`);
        return name.trim();
    }

    static __normalizeCurrency(currency) {
        if (!CURRENCIES.includes(currency)) {
            throw new Error(`Invalid currency: must be one of ${CURRENCIES.join(', ')}`);
        }
        return currency;
    }

    /**
     * Фильтры приходят с фронта как JSON — приводим к известной форме,
     * неизвестные ключи отбрасываем (в БД и SQL попадает только это).
     */
    static __normalizeFilters(raw) {
        const f = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
        const date = (key) => {
            const v = f[key];
            if (v === undefined || v === null || v === '') return null;
            if (typeof v !== 'string' || !DATE_RE.test(v)) throw new Error(`Invalid filter ${key}: expected YYYY-MM-DD`);
            return v;
        };
        const uuids = (key) => {
            const v = f[key];
            if (v === undefined || v === null) return [];
            if (!Array.isArray(v) || v.some(x => !UUID_RE.test(String(x)))) throw new Error(`Invalid filter ${key}`);
            return [...new Set(v.map(String))];
        };
        const num = (key, { min = -Infinity, max = Infinity } = {}) => {
            const v = f[key];
            if (v === undefined || v === null || v === '') return null;
            const n = Number(v);
            if (!Number.isFinite(n) || n < min || n > max) throw new Error(`Invalid filter ${key}`);
            return n;
        };

        const currencies = f.currencies === undefined || f.currencies === null ? [] : f.currencies;
        if (!Array.isArray(currencies) || currencies.some(c => !CURRENCIES.includes(c))) {
            throw new Error('Invalid filter currencies');
        }
        const discount = f.discount === undefined || f.discount === null || f.discount === '' ? 'any' : f.discount;
        if (!DISCOUNT_MODES.includes(discount)) throw new Error('Invalid filter discount');
        const artistPaid = f.artist_paid === undefined || f.artist_paid === null || f.artist_paid === '' ? 'any' : f.artist_paid;
        if (!ARTIST_PAID_MODES.includes(artistPaid)) throw new Error('Invalid filter artist_paid');

        const out = {
            date_from: date('date_from'),
            date_to: date('date_to'),
            artists: uuids('artists'),
            series: uuids('series'),
            media: uuids('media'),
            contacts: uuids('contacts'),
            sold_by: uuids('sold_by'),
            currencies: [...new Set(currencies)],
            discount,
            discount_min: num('discount_min', { min: -1000, max: 100 }),
            discount_max: num('discount_max', { min: -1000, max: 100 }),
            // расчёт с художником: any | paid | unpaid
            artist_paid: artistPaid,
            price_min: num('price_min', { min: 0 }),
            price_max: num('price_max', { min: 0 }),
            // отчёт «выбранные работы» — id работ (art_id проданных работ)
            works: uuids('works'),
        };
        if (out.works.length > MAX_MANUAL_WORKS) throw new Error(`Too many works (max ${MAX_MANUAL_WORKS})`);
        if (out.date_from && out.date_to && out.date_from > out.date_to) {
            throw new Error('date_from must be before date_to');
        }
        return out;
    }

    /** { USD: 3.25, EUR: 3.55 } — курс самой валюты отчёта не храним (он всегда 1) */
    static __normalizeRates(raw, reportCurrency) {
        if (raw === undefined || raw === null) return {};
        if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('rates must be an object');
        const out = {};
        for (const [currency, value] of Object.entries(raw)) {
            if (!CURRENCIES.includes(currency)) throw new Error(`Invalid rate currency: ${currency}`);
            if (currency === reportCurrency || value === null || value === '') continue;
            const n = Number(value);
            if (!Number.isFinite(n) || n <= 0) throw new Error(`Invalid rate for ${currency}: must be > 0`);
            out[currency] = n;
        }
        return out;
    }

    // ============= КОМИССИЯ =============

    /** Общая комиссия отчёта: null (не задана) или 0..100 */
    static __normalizeCommission(value) {
        if (value === undefined || value === null || value === '') return null;
        const n = Number(value);
        if (!Number.isFinite(n) || n < 0 || n > 100) throw new Error('commission_pct must be between 0 and 100');
        return round2(n);
    }

    /**
     * Изменения индивидуальных комиссий: { [sale_id]: pct | null } —
     * null убирает индивидуальную комиссию (продажа снова считается по общей).
     * Остальные индивидуальные комиссии отчёта не трогаем.
     */
    static async __normalizeCommissionOverrides(raw) {
        if (raw === undefined || raw === null) return {};
        if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('commission_overrides must be an object');
        const out = {};
        for (const [saleId, value] of Object.entries(raw)) {
            if (!UUID_RE.test(saleId)) throw new Error('Invalid sale id in commission_overrides');
            out[saleId] = ReportService.__normalizeCommission(value);
        }
        const ids = Object.keys(out).filter(id => out[id] !== null);
        if (ids.length) {
            const found = await PgObject.query('SELECT id FROM my_sale WHERE id = ANY($1::uuid[])', [ids]);
            if (found.rows.length !== ids.length) throw new Error('Sale not found');
        }
        return out;
    }

    static async __getCommissionOverrides(reportId) {
        const result = await PgObject.query(
            'SELECT sale_id, commission_pct FROM my_report_commission WHERE report_id = $1', [reportId]
        );
        const out = {};
        for (const row of result.rows) out[row.sale_id] = Number(row.commission_pct);
        return out;
    }

    static async __applyCommissionOverrides(reportId, overrides) {
        for (const [saleId, pct] of Object.entries(overrides)) {
            if (pct === null) {
                await PgObject.query('DELETE FROM my_report_commission WHERE report_id = $1 AND sale_id = $2', [reportId, saleId]);
            } else {
                await PgObject.query(`
                    INSERT INTO my_report_commission (report_id, sale_id, commission_pct) VALUES ($1, $2, $3)
                    ON CONFLICT (report_id, sale_id) DO UPDATE SET commission_pct = EXCLUDED.commission_pct
                `, [reportId, saleId, pct]);
            }
        }
    }

    // ============= РАСХОДЫ =============
    // Общие расходы галереи в отчёте (аренда, реклама…): всегда за счёт
    // галереи — уменьшают её доход, сумма художникам не меняется.

    static __normalizeExpenses(raw) {
        if (raw === null) return [];
        if (!Array.isArray(raw)) throw new Error('expenses must be an array');
        if (raw.length > MAX_EXPENSES) throw new Error(`Too many expenses (max ${MAX_EXPENSES})`);
        return raw.map((e) => {
            if (!e || typeof e !== 'object') throw new Error('Invalid expense');
            const title = typeof e.title === 'string' ? e.title.trim() : '';
            if (!title) throw new Error('Expense title is required');
            if (title.length > 300) throw new Error('Expense title too long (max 300)');
            const amount = Number(e.amount);
            if (e.amount === null || e.amount === '' || !Number.isFinite(amount) || amount < 0) {
                throw new Error('Expense amount must be >= 0');
            }
            if (!CURRENCIES.includes(e.currency)) throw new Error('Invalid expense currency');
            const date = e.date === undefined || e.date === null || e.date === '' ? null : e.date;
            if (date !== null && (typeof date !== 'string' || !DATE_RE.test(date))) throw new Error('Invalid expense date');
            const comment = typeof e.comment === 'string' && e.comment.trim() ? e.comment.trim() : null;
            if (comment && comment.length > 1000) throw new Error('Expense comment too long (max 1000)');
            return { date, title, amount: round2(amount), currency: e.currency, comment };
        });
    }

    static async __getExpenses(reportId) {
        const result = await PgObject.query(`
            SELECT id, expense_date, title, amount, currency, comment
            FROM my_report_expense WHERE report_id = $1 ORDER BY order_num, ctime
        `, [reportId]);
        return result.rows.map(r => ({
            id: r.id,
            date: r.expense_date,
            title: r.title,
            amount: toNum(r.amount),
            currency: r.currency,
            comment: r.comment,
        }));
    }

    static async __setExpenses(reportId, expenses) {
        await PgObject.query('DELETE FROM my_report_expense WHERE report_id = $1', [reportId]);
        let i = 0;
        for (const e of expenses) {
            await PgObject.query(`
                INSERT INTO my_report_expense (report_id, expense_date, title, amount, currency, comment, order_num)
                VALUES ($1, $2, $3, $4, $5, $6, $7)
            `, [reportId, e.date, e.title, e.amount, e.currency, e.comment, i++]);
        }
    }

    // ============= КУРСЫ =============

    static async __getRates(reportId) {
        const result = await PgObject.query('SELECT currency, rate FROM my_report_rate WHERE report_id = $1', [reportId]);
        const rates = {};
        for (const row of result.rows) rates[row.currency] = Number(row.rate);
        return rates;
    }

    static async __setRates(reportId, rates) {
        await PgObject.query('DELETE FROM my_report_rate WHERE report_id = $1', [reportId]);
        for (const [currency, rate] of Object.entries(rates)) {
            await PgObject.query(
                'INSERT INTO my_report_rate (report_id, currency, rate) VALUES ($1, $2, $3)',
                [reportId, currency, rate]
            );
        }
    }

    /**
     * Пересчитать таблицу курсов под другую валюту отчёта.
     * rates — курсы к oldCurrency; результат — курсы к newCurrency:
     * rate'(c) = rate(c) / rate(newCurrency), rate'(oldCurrency) = 1 / rate(newCurrency).
     * Если курса новой валюты в старой таблице нет — пересчитать нельзя, {}.
     */
    static convertRates(rates, oldCurrency, newCurrency) {
        if (oldCurrency === newCurrency) return { ...rates };
        const pivot = rates[newCurrency];
        if (!pivot) return {};
        const out = { [oldCurrency]: round6(1 / pivot) };
        for (const [currency, rate] of Object.entries(rates)) {
            if (currency === newCurrency) continue;
            out[currency] = round6(rate / pivot);
        }
        return out;
    }

    /**
     * Курсы-подсказка для нового/пустого отчёта: из последнего изменённого
     * отчёта пользователя, где курсы заданы, пересчитанные к нужной валюте.
     */
    static async getSuggestedRates(currency, actorUser, excludeReportId = null) {
        ReportService.__normalizeCurrency(currency);
        const result = await PgObject.query(`
            SELECT r.id, r.name, r.currency
            FROM my_report r
            WHERE r.user_id = $1
              AND ($2::uuid IS NULL OR r.id <> $2)
              AND EXISTS (SELECT 1 FROM my_report_rate rr WHERE rr.report_id = r.id)
            ORDER BY r.utime DESC
            LIMIT 1
        `, [actorUser.f.id, excludeReportId]);
        const source = result.rows[0];
        if (!source) return { rates: {}, from_report: null };

        const rates = ReportService.convertRates(await ReportService.__getRates(source.id), source.currency, currency);
        return { rates, from_report: { id: source.id, name: source.name } };
    }

    // ============= CRUD =============

    static toDto(report, rates, owner = null, commissionOverrides = {}, expenses = [], taxProfile = null) {
        return {
            id: report.f.id,
            user_id: report.f.user_id,
            owner,
            name: report.f.name,
            type: report.f.type,
            currency: report.f.currency,
            filters: ReportService.__normalizeFilters(report.f.filters || {}),
            rates: rates || {},
            commission_pct: toNum(report.f.commission_pct),
            // индивидуальные комиссии продаж в этом отчёте: { [sale_id]: pct }
            commission_overrides: commissionOverrides,
            // общие расходы галереи в этом отчёте
            expenses,
            // налог отчёта (null — не учитывается) и настройки из профиля владельца
            tax_pct: toNum(report.f.tax_pct),
            tax_base: report.f.tax_base || null,
            tax_profile: taxProfile,
            ctime: report.f.ctime,
            utime: report.f.utime,
        };
    }

    static async list(actorUser) {
        const scope = AuthorizationService.gallerySharingScope(toPerson(actorUser));
        const result = await PgObject.query(`
            SELECT r.id, r.user_id, r.name, r.type, r.currency, r.filters, r.commission_pct, r.tax_pct, r.tax_base, r.ctime, r.utime,
                u.name AS owner_name, u.surname AS owner_surname
            FROM my_report r
            LEFT JOIN my_user u ON u.id = r.user_id
            WHERE ${visibleOwnerSql('r.user_id')}
            ORDER BY r.utime DESC
        `, [actorUser.f.id, scope]);
        return result.rows.map(row => ({
            id: row.id,
            user_id: row.user_id,
            owner: { id: row.user_id, name: row.owner_name, surname: row.owner_surname },
            name: row.name,
            type: row.type,
            currency: row.currency,
            filters: row.filters || {},
            commission_pct: toNum(row.commission_pct),
            tax_pct: toNum(row.tax_pct),
            tax_base: row.tax_base || null,
            ctime: row.ctime,
            utime: row.utime,
        }));
    }

    static async get(id, actorUser) {
        const report = await ReportService.__getAccessible(id, actorUser);
        return ReportService.__fullDto(report);
    }

    static async __fullDto(report) {
        return ReportService.toDto(
            report,
            await ReportService.__getRates(report.f.id),
            null,
            await ReportService.__getCommissionOverrides(report.f.id),
            await ReportService.__getExpenses(report.f.id),
            await ReportService.__taxProfile(report.f.user_id)
        );
    }

    /**
     * Налоговые настройки из «Профиля» для владельца отчёта: у менеджера
     * галереи — настройки галереи. { pct, base, owner_role, from_gallery }
     */
    static async __taxProfile(userId) {
        const { rows } = await PgObject.query(`
            SELECT u.role, u.managed_by_gallery_id, u.tax_pct, u.tax_base,
                   g.tax_pct AS g_tax_pct, g.tax_base AS g_tax_base
            FROM my_user u
            LEFT JOIN my_user g ON g.id = u.managed_by_gallery_id
            WHERE u.id = $1
        `, [userId]);
        const u = rows[0];
        if (!u) return { pct: null, base: null, owner_role: null, from_gallery: false };
        const fromGallery = taxHolderId({ id: userId, role: u.role, managed_by_gallery_id: u.managed_by_gallery_id }) !== userId;
        const pct = toNum(fromGallery ? u.g_tax_pct : u.tax_pct);
        return {
            pct,
            base: pct === null ? null : ((fromGallery ? u.g_tax_base : u.tax_base) || 'sale'),
            owner_role: u.role,
            from_gallery: fromGallery,
        };
    }

    /**
     * Создать отчёт. Если курсы не переданы — подставляем курсы из
     * последнего отчёта пользователя (их потом можно поправить).
     */
    static async create(data, actorUser) {
        const type = data?.type || 'sales';
        if (!REPORT_TYPES.includes(type)) throw new Error('Invalid report type');
        // Всё проверяем ДО сохранения — иначе при ошибке в курсах в базе
        // остался бы отчёт без курсов, хотя клиент получил 400
        const currency = ReportService.__normalizeCurrency(data?.currency);
        const name = ReportService.__normalizeName(data?.name);
        const filters = ReportService.__normalizeFilters(data?.filters);
        const commissionPct = ReportService.__normalizeCommission(data?.commission_pct);
        // Налог: из запроса, иначе — из «Профиля» (у менеджера галереи — галереи).
        // Копируется в отчёт: смена ставки в профиле старые отчёты не пересчитывает.
        let taxPct, taxBase;
        if (data?.tax_pct !== undefined) {
            taxPct = normalizeTaxPct(data.tax_pct);
            taxBase = taxPct === null ? null : (normalizeTaxBase(data.tax_base) || 'sale');
        } else {
            const profile = await ReportService.__taxProfile(actorUser.f.id);
            taxPct = profile.pct;
            taxBase = profile.base;
        }
        const rates = data?.rates !== undefined
            ? ReportService.__normalizeRates(data.rates, currency)
            : (await ReportService.getSuggestedRates(currency, actorUser)).rates;

        const report = new ReportModel({
            user_id: actorUser.f.id,
            name,
            type,
            currency,
            filters,
            commission_pct: commissionPct,
            tax_pct: taxPct,
            tax_base: taxBase,
            ctime: new Date(),
            utime: new Date(),
        });
        await report.save();
        await ReportService.__setRates(report.f.id, rates);

        return ReportService.__fullDto(report);
    }

    /**
     * Изменить отчёт: name, currency, filters, rates, commission_pct,
     * commission_overrides — любые из них.
     * При смене валюты без явно переданных курсов курсы пересчитываются
     * под новую валюту (convertRates).
     */
    static async update(id, data, actorUser) {
        const report = await ReportService.__getAccessible(id, actorUser);
        const oldCurrency = report.f.currency;

        // Сначала проверяем всё, потом сохраняем — без частичных обновлений
        const name = data.name !== undefined ? ReportService.__normalizeName(data.name) : report.f.name;
        const currency = data.currency !== undefined ? ReportService.__normalizeCurrency(data.currency) : oldCurrency;
        const filters = data.filters !== undefined ? ReportService.__normalizeFilters(data.filters) : report.f.filters;
        const commissionPct = data.commission_pct !== undefined
            ? ReportService.__normalizeCommission(data.commission_pct)
            : toNum(report.f.commission_pct);
        const overrides = await ReportService.__normalizeCommissionOverrides(data.commission_overrides);
        const expenses = data.expenses !== undefined ? ReportService.__normalizeExpenses(data.expenses) : null;
        const taxPct = data.tax_pct !== undefined ? normalizeTaxPct(data.tax_pct) : toNum(report.f.tax_pct);
        const taxBase = taxPct === null ? null
            : (data.tax_base !== undefined ? normalizeTaxBase(data.tax_base) : report.f.tax_base) || 'sale';
        let rates = null;
        if (data.rates !== undefined) {
            rates = ReportService.__normalizeRates(data.rates, currency);
        } else if (currency !== oldCurrency) {
            const converted = ReportService.convertRates(await ReportService.__getRates(report.f.id), oldCurrency, currency);
            rates = ReportService.__normalizeRates(converted, currency);
        }

        report.f.name = name;
        report.f.currency = currency;
        report.f.filters = filters;
        report.f.commission_pct = commissionPct;
        report.f.tax_pct = taxPct;
        report.f.tax_base = taxBase;
        report.f.utime = new Date();
        await report.save();
        if (rates !== null) await ReportService.__setRates(report.f.id, rates);
        await ReportService.__applyCommissionOverrides(report.f.id, overrides);
        if (expenses !== null) await ReportService.__setExpenses(report.f.id, expenses);

        return ReportService.__fullDto(report);
    }

    static async delete(id, actorUser) {
        const report = await ReportService.__getAccessible(id, actorUser, { forDelete: true });
        await PgObject.query('DELETE FROM my_report_rate WHERE report_id = $1', [report.f.id]);
        await report.delete();
        return { success: true };
    }

    // ============= РАСЧЁТ =============

    /**
     * Продажи под фильтры отчёта (то, что можно отфильтровать в SQL).
     * Скидка и цена фильтруются уже после пересчёта валют — в compute().
     */
    static async __querySales(filters, actorUser) {
        const scope = AuthorizationService.gallerySharingScope(toPerson(actorUser));
        const params = [actorUser.f.id, scope];
        const where = [visibleOwnerSql('s.user_id')];
        const add = (value) => {
            params.push(value);
            return `$${params.length}`;
        };

        if (filters.date_from) where.push(`s.sale_date >= ${add(filters.date_from)}::date`);
        if (filters.date_to) where.push(`s.sale_date <= ${add(filters.date_to)}::date`);
        if (filters.artists.length) where.push(`ao.artist = ANY(${add(filters.artists)}::uuid[])`);
        if (filters.series.length) where.push(`ao.seria = ANY(${add(filters.series)}::uuid[])`);
        if (filters.media.length) where.push(`ao.media = ANY(${add(filters.media)}::uuid[])`);
        if (filters.contacts.length) where.push(`s.contact_id = ANY(${add(filters.contacts)}::uuid[])`);
        if (filters.sold_by.length) where.push(`s.sold_by = ANY(${add(filters.sold_by)}::uuid[])`);
        if (filters.currencies.length) where.push(`s.currency = ANY(${add(filters.currencies)}::text[])`);
        if (filters.works?.length) where.push(`s.art_id = ANY(${add(filters.works)}::uuid[])`);

        const result = await PgObject.query(`
            SELECT s.id, s.art_id, s.sale_date, s.list_price, s.sale_price, s.currency, s.quantity,
                s.discount_type, s.discount_value, s.comment, s.contact_id, s.sold_by,
                s.artist_paid, s.artist_paid_at, s.commission_pct AS sale_commission_pct,
                ao.name AS art_name, ao.year AS art_year, ao.technique AS art_technique, ao.size AS art_size,
                ao.artist AS artist_id, a.name AS artist_name, a.commission_pct AS artist_commission_pct,
                ao.seria AS seria_id, se.name AS seria_name,
                ao.media AS media_id, m.name AS media_name,
                f.id AS f_id, f.ext AS f_ext,
                c.name AS contact_name,
                u.name AS sold_by_name, u.surname AS sold_by_surname
            FROM my_sale s
            JOIN my_art_object ao ON ao.id = s.art_id
            LEFT JOIN my_artist a ON a.id = ao.artist
            LEFT JOIN my_seria se ON se.id = ao.seria
            LEFT JOIN my_media m ON m.id = ao.media
            LEFT JOIN my_file f ON f.id = ao.avatar_id
            LEFT JOIN my_contact c ON c.id = s.contact_id
            LEFT JOIN my_user u ON u.id = s.sold_by
            WHERE ${where.join(' AND ')}
            ORDER BY s.sale_date DESC, s.ctime DESC
        `, params);
        return result.rows;
    }

    /**
     * Рассчитать отчёт: строки с пересчётом в валюту отчёта, сводка,
     * разбивки по валютам, художникам и месяцам.
     */
    static async compute(id, actorUser) {
        const report = await ReportService.__getAccessible(id, actorUser);
        const dto = await ReportService.__fullDto(report);
        const { currency: reportCurrency, rates } = dto;
        // Отчёт «выбранные работы»: только отмеченные работы, остальные
        // фильтры не применяются (их и нет в интерфейсе такого отчёта)
        const isManual = dto.type === 'manual';
        const filters = isManual
            ? { ...ReportService.__normalizeFilters({}), works: dto.filters?.works || [] }
            : dto.filters;
        // Комиссия продажи: индивидуальная в этом отчёте, иначе комиссия
        // художника по умолчанию (анкета в «Мои художники»), иначе общая отчёта
        // Порядок: индивидуальная в этом отчёте → своя у продажи (задаётся в
        // карточке художника) → комиссия художника из анкеты → общая отчёта
        const commissionFor = (saleId, artistPct, salePct) => {
            if (dto.commission_overrides[saleId] !== undefined) {
                return { pct: dto.commission_overrides[saleId], source: 'individual' };
            }
            if (salePct !== null && salePct !== undefined) return { pct: Number(salePct), source: 'sale' };
            if (artistPct !== null && artistPct !== undefined) return { pct: Number(artistPct), source: 'artist' };
            return dto.commission_pct !== null ? { pct: dto.commission_pct, source: 'report' } : { pct: null, source: null };
        };
        const rateFor = (cur) => (cur === reportCurrency ? 1 : rates[cur] ?? null);

        const salesRows = isManual && !filters.works.length
            ? []
            : await ReportService.__querySales(filters, actorUser);
        // валюты, для которых нужен курс: продажи и расходы отчёта
        const currenciesInData = [...new Set([
            ...salesRows.map(r => r.currency),
            ...(dto.expenses || []).map(e => e.currency),
        ])].sort();

        let rows = salesRows.map(r => {
            const listPrice = toNum(r.list_price);
            const salePrice = toNum(r.sale_price);
            const rate = rateFor(r.currency);
            const discountPct = listPrice && listPrice > 0 ? round2(((listPrice - salePrice) / listPrice) * 100) : null;
            const converted = rate === null ? null : round2(salePrice * rate);
            // Комиссия — от цены продажи (после скидки)
            const commission = commissionFor(r.id, r.artist_commission_pct, r.sale_commission_pct);
            const commissionAmount = commission.pct === null ? null : round2(salePrice * commission.pct / 100);
            const commissionConverted = converted === null || commission.pct === null
                ? null : round2(converted * commission.pct / 100);
            return {
                sale_id: r.id,
                art_id: r.art_id,
                art_name: r.art_name,
                // экземпляров в продаже (тираж); цены — за все экземпляры
                quantity: r.quantity ?? 1,
                art_year: r.art_year,
                art_technique: r.art_technique,
                art_size: r.art_size,
                avatar_url: r.f_id ? `${getFileBaseUrl()}/${r.f_id}.${r.f_ext}` : null,
                avatar_thumb_url: thumbUrl(r.f_id, r.f_ext),
                artist: r.artist_id ? { id: r.artist_id, name: r.artist_name } : null,
                seria: r.seria_id ? { id: r.seria_id, name: r.seria_name } : null,
                media: r.media_id ? { id: r.media_id, name: r.media_name } : null,
                sale_date: r.sale_date,
                currency: r.currency,
                list_price: listPrice,
                sale_price: salePrice,
                discount_pct: discountPct,
                discount_amount: listPrice === null ? null : round2(listPrice - salePrice),
                discount_type: r.discount_type ?? null,
                discount_value: toNum(r.discount_value),
                rate,
                list_price_converted: rate === null || listPrice === null ? null : round2(listPrice * rate),
                sale_price_converted: converted,
                artist_paid: !!r.artist_paid,
                artist_paid_at: r.artist_paid_at ?? null,
                commission_pct: commission.pct,
                commission_source: commission.source,
                commission_amount: commissionAmount,
                commission_converted: commissionConverted,
                // художнику = продажа − комиссия (без комиссии — вся сумма)
                net_amount: round2(salePrice - (commissionAmount || 0)),
                net_converted: converted === null ? null : round2(converted - (commissionConverted || 0)),
                contact: r.contact_id ? { id: r.contact_id, name: r.contact_name } : null,
                sold_by: r.sold_by ? { id: r.sold_by, name: r.sold_by_name, surname: r.sold_by_surname } : null,
                comment: r.comment,
            };
        });

        // Фильтры по скидке и цене (цена — в валюте отчёта)
        if (filters.artist_paid === 'paid') rows = rows.filter(r => r.artist_paid);
        if (filters.artist_paid === 'unpaid') rows = rows.filter(r => !r.artist_paid);
        if (filters.discount === 'none') rows = rows.filter(r => !(r.discount_pct > 0));
        if (filters.discount === 'with') rows = rows.filter(r => r.discount_pct > 0);
        if (filters.discount_min !== null) rows = rows.filter(r => r.discount_pct !== null && r.discount_pct >= filters.discount_min);
        if (filters.discount_max !== null) rows = rows.filter(r => r.discount_pct !== null && r.discount_pct <= filters.discount_max);
        const priceFilterActive = filters.price_min !== null || filters.price_max !== null;
        // Без курса цену в валюте отчёта не сравнить — такие строки при
        // фильтре по цене не показываем, но учитываем в missing_rates
        const excludedByPriceNoRate = priceFilterActive ? rows.filter(r => r.sale_price_converted === null) : [];
        if (filters.price_min !== null) rows = rows.filter(r => r.sale_price_converted !== null && r.sale_price_converted >= filters.price_min);
        if (filters.price_max !== null) rows = rows.filter(r => r.sale_price_converted !== null && r.sale_price_converted <= filters.price_max);

        const summary = ReportService.__summarize(rows, excludedByPriceNoRate, rateFor);

        // Расходы галереи: в валюту отчёта по его курсам; без курса — в итог не входят
        const expenses = (dto.expenses || []).map(e => {
            const rate = rateFor(e.currency);
            return { ...e, rate, amount_converted: rate === null ? null : round2(e.amount * rate) };
        });
        const expensesMissing = new Map();
        for (const e of expenses) {
            if (e.amount_converted === null) expensesMissing.set(e.currency, (expensesMissing.get(e.currency) || 0) + 1);
        }
        summary.expenses_count = expenses.length;
        summary.expenses_total = round2(expenses.reduce((acc, e) => acc + (e.amount_converted || 0), 0));
        summary.expenses_missing_rates = [...expensesMissing.entries()].map(([currency, count]) => ({ currency, count }));
        // доход галереи = комиссия − расходы (сумма художникам не меняется)
        summary.gallery_after_expenses = round2(summary.commission_total - summary.expenses_total);

        // === Налог (ставка и база — в отчёте, см. utils/tax.js) ===
        // Доход владельца отчёта: у галереи и менеджера — комиссия, у
        // художника (продаёт свои работы) — вся выручка.
        const ownerIsArtist = dto.tax_profile?.owner_role === ROLES.ARTIST;
        const income = ownerIsArtist ? summary.total : summary.commission_total;
        summary.owner_is_artist = ownerIsArtist;
        summary.income_total = income;
        summary.income_after_expenses = round2(income - summary.expenses_total);
        summary.tax_pct = dto.tax_pct;
        summary.tax_base = dto.tax_pct === null ? null : (dto.tax_base || 'sale');
        if (dto.tax_pct === null) {
            summary.tax_base_amount = null;
            summary.tax_total = null;
            summary.income_after_tax = null;
        } else {
            const base = summary.tax_base === 'sale' ? summary.total
                : summary.tax_base === 'commission' ? (ownerIsArtist ? summary.total : summary.commission_total)
                    : Math.max(summary.income_after_expenses, 0);
            summary.tax_base_amount = round2(base);
            summary.tax_total = round2(base * dto.tax_pct / 100);
            // остаётся владельцу отчёта: доход − расходы − налог
            summary.income_after_tax = round2(summary.income_after_expenses - summary.tax_total);
        }

        return {
            report: dto,
            currencies_in_data: currenciesInData,
            rows,
            expenses,
            summary,
        };
    }

    /**
     * Проданные работы для выбора в отчёт «выбранные работы» — те же
     * продажи, что видны в отчётах (права галереи), с полями для фильтров.
     */
    static async soldWorks(actorUser) {
        const rows = await ReportService.__querySales(ReportService.__normalizeFilters({}), actorUser);
        // У тиража несколько продаж одной работы — в списке одна строка на
        // работу (данные последней продажи; сумма — по всем, если валюта одна).
        // В отчёт «выбранные работы» попадут все продажи выбранной работы.
        const byArt = new Map();
        for (const r of rows) {
            const agg = byArt.get(r.art_id);
            if (!agg) {
                byArt.set(r.art_id, { row: r, sales_count: 1, quantity: r.quantity ?? 1, total: toNum(r.sale_price), currencies: new Set([r.currency]), all_paid: !!r.artist_paid });
                continue;
            }
            agg.sales_count += 1;
            agg.quantity += r.quantity ?? 1;
            agg.total = (agg.total ?? 0) + (toNum(r.sale_price) ?? 0);
            agg.currencies.add(r.currency);
            agg.all_paid = agg.all_paid && !!r.artist_paid;
        }
        return [...byArt.values()].map(({ row: r, sales_count, quantity, total, currencies, all_paid }) => ({
            id: r.art_id,
            sale_id: r.id,
            name: r.art_name,
            year: r.art_year ?? null,
            technique: r.art_technique ?? null,
            size: r.art_size ?? null,
            avatar: r.f_id ? { id: r.f_id, ext: r.f_ext, url: `${getFileBaseUrl()}/${r.f_id}.${r.f_ext}`, thumb_url: thumbUrl(r.f_id, r.f_ext) } : null,
            artist: r.artist_id ? { id: r.artist_id, name: r.artist_name } : null,
            seria: r.seria_id ? { id: r.seria_id, name: r.seria_name } : null,
            media: r.media_id ? { id: r.media_id, name: r.media_name } : null,
            sale_date: r.sale_date,
            sale_price: currencies.size === 1 ? Math.round(total * 100) / 100 : toNum(r.sale_price),
            currency: r.currency,
            sales_count,
            quantity,
            contact: r.contact_id ? { id: r.contact_id, name: r.contact_name } : null,
            sold_by: r.sold_by ? { id: r.sold_by, name: r.sold_by_name, surname: r.sold_by_surname } : null,
            artist_paid: all_paid,
        }));
    }

    static __summarize(rows, excludedNoRate, rateFor) {
        const converted = rows.filter(r => r.sale_price_converted !== null);
        const total = round2(converted.reduce((acc, r) => acc + r.sale_price_converted, 0));
        const withList = converted.filter(r => r.list_price_converted !== null);
        const totalList = round2(withList.reduce((acc, r) => acc + r.list_price_converted, 0));
        const totalListedSales = round2(withList.reduce((acc, r) => acc + r.sale_price_converted, 0));
        const withDiscount = rows.filter(r => r.discount_pct !== null);
        const commissionTotal = round2(converted.reduce((acc, r) => acc + (r.commission_converted || 0), 0));
        const paidTotal = round2(converted.filter(r => r.artist_paid).reduce((acc, r) => acc + r.net_converted, 0));

        const group = (keyFn, labelFn) => {
            const map = new Map();
            for (const r of rows) {
                const key = keyFn(r);
                if (!map.has(key)) {
                    map.set(key, { ...labelFn(r), count: 0, count_without_rate: 0, total: 0, commission: 0, net: 0, paid: 0 });
                }
                const g = map.get(key);
                g.count++;
                if (r.sale_price_converted === null) {
                    g.count_without_rate++;
                } else {
                    g.total = round2(g.total + r.sale_price_converted);
                    g.commission = round2(g.commission + (r.commission_converted || 0));
                    g.net = round2(g.net + r.net_converted);
                    if (r.artist_paid) g.paid = round2(g.paid + r.net_converted);
                }
            }
            return [...map.values()];
        };

        const missing = new Map();
        for (const r of [...rows, ...excludedNoRate]) {
            if (r.rate === null) missing.set(r.currency, (missing.get(r.currency) || 0) + 1);
        }

        return {
            count: rows.length,
            converted_count: converted.length,
            total,
            avg_check: converted.length ? round2(total / converted.length) : null,
            // Средняя скидка — по строкам, где известна цена работы
            avg_discount_pct: withDiscount.length
                ? round2(withDiscount.reduce((acc, r) => acc + r.discount_pct, 0) / withDiscount.length)
                : null,
            // Сколько "отдали" скидками в деньгах (цена работы − продажа) по строкам с ценой работы
            discount_amount: round2(totalList - totalListedSales),
            // Комиссия галереи и выплаты художникам — по строкам с курсом
            commission_total: commissionTotal,
            net_total: round2(total - commissionTotal),
            // выплачено художникам — их часть по продажам с отметкой «расчёт»
            paid_total: paidTotal,
            unpaid_total: round2(round2(total - commissionTotal) - paidTotal),
            paid_count: rows.filter(r => r.artist_paid).length,
            individual_commission_count: rows.filter(r => r.commission_source === 'individual').length,
            missing_rates: [...missing.entries()].map(([currency, count]) => ({ currency, count })),
            by_currency: group(r => r.currency, r => ({ currency: r.currency, rate: rateFor(r.currency) }))
                .map(g => ({
                    ...g,
                    total_original: round2(rows.filter(r => r.currency === g.currency).reduce((acc, r) => acc + r.sale_price, 0)),
                }))
                .sort((a, b) => a.currency.localeCompare(b.currency)),
            by_artist: group(r => r.artist?.id || '', r => ({ artist: r.artist }))
                .sort((a, b) => b.total - a.total || b.count - a.count),
            by_month: group(r => r.sale_date.slice(0, 7), r => ({ month: r.sale_date.slice(0, 7) }))
                .sort((a, b) => a.month.localeCompare(b.month)),
        };
    }
}

function round6(n) {
    return Math.round(n * 1e6) / 1e6;
}
