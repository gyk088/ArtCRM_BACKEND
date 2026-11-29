import MyArtObject from '../models/ArtModel.js';
import MyMedia from '../models/MediaModel.js';
import MySeria from '../models/SeriaModel.js';
import MyStatus from '../models/StatusModel.js';
import MyLocation from '../models/LocationModel.js';
import MyArtist from '../models/ArtistModel.js';
import MyTag from '../models/TagModel.js';
import LinkArtistModel from '../models/LinkArtistModel.js';
import MyArtObjectUser from '../models/ArtUserModel.js';
import ArtImageModel from '../models/ArtImageModel.js';
import ArtLinkModel from '../models/ArtLinkModel.js';
import CollectionWorkModel from '../models/CollectionWorkModel.js';
import ExhibitionWorkModel from '../models/ExhibitionWorkModel.js';
import ContactWorkModel from '../models/ContactWorkModel.js';
import UserModel from '../models/UserModel.js';
import SaleModel from '../models/SaleModel.js';
import AuthorizationService from './AuthorizationService.js';
import QuotaService from './QuotaService.js';
import { PgObject } from 'pgobject';
import { assertCanViewUserData, sharingScopeUserIds, toPerson } from '../utils/userAccess.js';

// Массовое изменение: какие поля можно менять и в каком справочнике их искать
const BULK_REF_FIELDS = {
    artist: MyArtist,
    location: MyLocation,
    seria: MySeria,
    media: MyMedia,
    status: MyStatus,
};
const BULK_UPDATE_LIMIT = 1000;

export default class ArtService {
    // ============= СПРАВОЧНИКИ: ОБЩИЙ ДОСТУП ВНУТРИ ГАЛЕРЕИ =============
    //
    // Справочники (медиа, серии, художники, статусы, локации) живут по тем
    // же правилам, что и работы: внутри галереи (сама Gallery + её Manager'ы,
    // см. AuthorizationService.gallerySharingScope) они общие. Иначе менеджер
    // видит работы галереи, но не видит названий их статусов/серий/... — у
    // работы стоит id записи из справочника галереи, которой нет в его списке.
    // Удалять запись может только её автор или сама галерея (как и работы).

    /**
     * id пользователей, чьи справочники видит userId: он сам, а у Gallery и
     * Manager — ещё галерея и все её менеджеры.
     */
    static async __refScopeUserIds(userId) {
        const actor = await UserModel.getUserById(userId);
        return actor ? sharingScopeUserIds(actor) : [userId];
    }

    /** Может ли userId смотреть/править (или удалить — forDelete) запись справочника */
    static async __canUseRef(entity, userId, { forDelete = false } = {}) {
        if (!entity) return false;
        const ownerId = entity.f.user_id;
        if (ownerId === userId) return true;

        const [actor, owner] = await Promise.all([
            UserModel.getUserById(userId),
            ownerId ? UserModel.getUserById(ownerId) : null,
        ]);
        if (!actor || !owner) return false;

        return forDelete
            ? AuthorizationService.canDeleteWorkOwner(toPerson(actor), toPerson(owner))
            : AuthorizationService.canAccessWorkOwner(toPerson(actor), toPerson(owner));
    }

    static async __getRefList(Model, userId) {
        const ids = await ArtService.__refScopeUserIds(userId);
        return Model.select('WHERE user_id = ANY($1::uuid[])', [ids]);
    }

    // ============= ART OBJECT METHODS =============

    // Доп. изображения приходят с фронта как массив файлов ({id, ...}) либо готовых id
    static __extractImageFileIds(images) {
        return images.map(img => (typeof img === 'string' ? img : img.id));
    }

    /**
     * Проверить, что actorUser имеет доступ к работе (свою — всегда; чужую —
     * только в рамках общей галереи, см. AuthorizationService). Бросает
     * ошибку "не найдено" вместо "нет доступа" — как и везде в проекте,
     * чтобы не подтверждать посторонним само существование записи.
     *
     * @param {object} actorUser - request.user
     * @param {object} artObject - PgObject (.f.user_id) либо resolved-объект (.user_id)
     * @param {object} [options]
     * @param {boolean} [options.forDelete] - более строгая проверка для удаления
     * @static
    */
    static async __assertCanAccessWork(actorUser, artObject, { forDelete = false } = {}) {
        if (!artObject) throw new Error('Art object not found');

        const ownerId = artObject.f ? artObject.f.user_id : artObject.user_id;
        const actor = toPerson(actorUser);
        if (ownerId === actor.id) return;

        const ownerUser = await UserModel.getUserById(ownerId);
        if (!ownerUser) throw new Error('Art object not found');

        const owner = toPerson(ownerUser);
        const allowed = forDelete
            ? AuthorizationService.canDeleteWorkOwner(actor, owner)
            : AuthorizationService.canAccessWorkOwner(actor, owner);

        if (!allowed) throw new Error('Art object not found');
    }

    static async createArtObject(artData, actorUser) {
        const { images, tags, ...artFields } = artData;
        // теги проверяем до создания работы — чтобы при ошибке не осталось половины
        const tagIds = tags !== undefined ? await ArtService.__normalizeTagIds(tags, actorUser.f.id) : null;
        const artObject = new MyArtObject({
            ...artFields,
            user_id: actorUser.f.id,
            updated_by: actorUser.f.id,
            ctime: new Date(),
            utime: new Date()
        });
        if (artObject.f.barcode) await ArtService.__assertBarcodeFree(artObject.f.barcode, actorUser, null);

        await artObject.save();

        if (Array.isArray(images)) {
            await ArtImageModel.setImagesForArt(artObject.f.id, this.__extractImageFileIds(images));
        }
        if (tagIds) await ArtService.__setTagsForArt(artObject.f.id, tagIds);

        return MyArtObject.getByIdWithAvatar(artObject.f.id);
    }

    static async getArtObjectById(id, actorUser) {
        const artObject = await MyArtObject.getById(id);
        await ArtService.__assertCanAccessWork(actorUser, artObject);
        return artObject;
    }

    static async getArtObjectWithDetails(id, actorUser) {
        const artObject = await MyArtObject.getWithDetails(id);
        await ArtService.__assertCanAccessWork(actorUser, artObject);
        return artObject;
    }

    static async getArtObjectByIdWithAvatar(id, actorUser) {
        const artObject = await MyArtObject.getByIdWithAvatar(id);
        await ArtService.__assertCanAccessWork(actorUser, artObject);
        artObject.images = await ArtImageModel.getResolvedImagesForArt(id);
        return artObject;
    }

    /**
     * Все работы, видимые пользователю: свои + (для Gallery и её
     * Manager'ов) все работы галереи — см. AuthorizationService.
     * gallerySharingScope и MyArtObject.getAllWithAvatar.
     */
    static async getAllArtObjects(actorUser) {
        const scope = AuthorizationService.gallerySharingScope(toPerson(actorUser));
        return MyArtObject.getAllWithAvatar(actorUser.f.id, scope);
    }

    /**
     * Работы конкретного пользователя (роут /art-objects/user/:userId).
     * Чужие — только если actor видит работы этого пользователя по правилам
     * галереи (см. assertCanViewUserData).
     */
    static async getArtObjectsByUserId(targetUserId, actorUser) {
        const userId = await assertCanViewUserData(actorUser, targetUserId);
        const artObjects = await MyArtObject.getByUserId(userId);
        return artObjects;
    }

    /**
     * Фильтрация работ (роут /art-objects/filters). Ищет среди тех же работ,
     * что видны в общем списке (свои + общие работы галереи).
     */
    static async getArtObjectsByFilters(filters, actorUser) {
        const scope = AuthorizationService.gallerySharingScope(toPerson(actorUser));
        return MyArtObject.getByFilters(filters || {}, actorUser.f.id, scope);
    }

    // ===================== Штрихкоды (Code 128) =====================
    // Уникальны в пределах «пула» (галерея + её менеджеры, иначе сам
    // пользователь), см. install/steps/59.sql.

    /** Ключ пула для счётчика номеров: id галереи или самого пользователя */
    static __barcodePoolKey(actorUser) {
        return AuthorizationService.gallerySharingScope(toPerson(actorUser)) || actorUser.f.id;
    }

    static async __assertBarcodeFree(barcode, actorUser, exceptArtId) {
        const scope = await sharingScopeUserIds(actorUser);
        const { rows } = await PgObject.query(
            `SELECT id, name FROM my_art_object
              WHERE user_id = ANY($1::uuid[]) AND lower(barcode) = lower($2) AND ($3::uuid IS NULL OR id <> $3)
              LIMIT 1`,
            [scope, barcode, exceptArtId]
        );
        if (rows[0]) {
            throw Object.assign(new Error(`Штрихкод ${barcode} уже у работы «${rows[0].name || 'без названия'}»`), { statusCode: 409 });
        }
    }

    /** Следующий свободный номер AC-000123 для пула (атомарно, без гонок) */
    static async __nextBarcode(actorUser, scope) {
        const poolKey = ArtService.__barcodePoolKey(actorUser);
        for (let attempt = 0; attempt < 1000; attempt++) {
            const { rows } = await PgObject.query(
                `INSERT INTO my_barcode_counter (scope_id, last) VALUES ($1, 1)
                 ON CONFLICT (scope_id) DO UPDATE SET last = my_barcode_counter.last + 1
                 RETURNING last`,
                [poolKey]
            );
            const code = `AC-${String(rows[0].last).padStart(6, '0')}`;
            // номер могли вписать вручную — тогда берём следующий
            const taken = await PgObject.query(
                'SELECT 1 FROM my_art_object WHERE user_id = ANY($1::uuid[]) AND lower(barcode) = lower($2) LIMIT 1',
                [scope, code]
            );
            if (!taken.rows.length) return code;
        }
        throw new Error('Не удалось подобрать свободный номер');
    }

    /**
     * Выдать штрихкоды работам без кода: выбранным (ids) или всем в пуле
     * (missing_only). Работы, у которых код уже есть, не трогаем.
     * @return {{ codes: Object<string,string> }} id работы → номер
     */
    static async generateBarcodes(actorUser, { ids, missingOnly } = {}) {
        const scope = await sharingScopeUserIds(actorUser);
        let rows;
        if (Array.isArray(ids) && ids.length) {
            const uniq = [...new Set(ids.map(String))].filter(id => /^[0-9a-f-]{36}$/i.test(id));
            if (uniq.length > 5000) throw Object.assign(new Error('Слишком много работ (не больше 5000)'), { statusCode: 400 });
            ({ rows } = await PgObject.query(
                `SELECT id FROM my_art_object WHERE id = ANY($1::uuid[]) AND user_id = ANY($2::uuid[]) AND barcode IS NULL ORDER BY ctime, id`,
                [uniq, scope]
            ));
        } else if (missingOnly) {
            ({ rows } = await PgObject.query(
                `SELECT id FROM my_art_object WHERE user_id = ANY($1::uuid[]) AND barcode IS NULL ORDER BY ctime, id`,
                [scope]
            ));
        } else {
            throw Object.assign(new Error('Укажите работы (ids) или missing_only'), { statusCode: 400 });
        }
        const codes = {};
        for (const { id } of rows) {
            const code = await ArtService.__nextBarcode(actorUser, scope);
            await PgObject.query(
                'UPDATE my_art_object SET barcode = $2, updated_by = $3, utime = now() WHERE id = $1 AND barcode IS NULL',
                [id, code, actorUser.f.id]
            );
            codes[id] = code;
        }
        return { codes };
    }

    /** Работа пула по штрихкоду (без учёта регистра) */
    static async getByBarcode(code, actorUser) {
        const value = String(code || '').trim();
        if (!value) throw Object.assign(new Error('Работа не найдена'), { statusCode: 404 });
        const scope = await sharingScopeUserIds(actorUser);
        const { rows } = await PgObject.query(
            'SELECT id FROM my_art_object WHERE user_id = ANY($1::uuid[]) AND lower(barcode) = lower($2) LIMIT 1',
            [scope, value]
        );
        if (!rows[0]) throw Object.assign(new Error('Работа с таким штрихкодом не найдена'), { statusCode: 404 });
        return MyArtObject.getByIdWithAvatar(rows[0].id);
    }

    static async updateArtObject(artData, actorUser) {
        const artObject = await MyArtObject.getById(artData.id);
        await ArtService.__assertCanAccessWork(actorUser, artObject);
        const tagIds = artData.tags !== undefined ? await ArtService.__normalizeTagIds(artData.tags, actorUser.f.id) : null;

        // Обновляем только переданные поля
        artObject.f.name = artData.name !== undefined ? artData.name : artObject.f.name;
        artObject.f.technique = artData.technique !== undefined ? artData.technique : artObject.f.technique;
        artObject.f.description = artData.description !== undefined ? artData.description : artObject.f.description;
        artObject.f.media = artData.media !== undefined ? artData.media : artObject.f.media;
        artObject.f.seria = artData.seria !== undefined ? artData.seria : artObject.f.seria;
        artObject.f.status = artData.status !== undefined ? artData.status : artObject.f.status;
        artObject.f.location = artData.location !== undefined ? artData.location : artObject.f.location;
        artObject.f.artist = artData.artist !== undefined ? artData.artist : artObject.f.artist;
        artObject.f.size = artData.size !== undefined ? artData.size : artObject.f.size;
        artObject.f.avatar_id = artData.avatar_id !== undefined ? artData.avatar_id : artObject.f.avatar_id;
        artObject.f.price = artData.price !== undefined ? artData.price : artObject.f.price;
        artObject.f.currency = artData.currency !== undefined ? artData.currency : artObject.f.currency;
        artObject.f.year = artData.year !== undefined ? artData.year : artObject.f.year;
        artObject.f.edition = artData.edition !== undefined ? artData.edition : artObject.f.edition;
        if (artData.barcode !== undefined) {
            artObject.f.barcode = artData.barcode;
            if (artObject.f.barcode) await ArtService.__assertBarcodeFree(artObject.f.barcode, actorUser, artObject.f.id);
        }
        const quantityChanged = artData.quantity !== undefined && (artData.quantity || null) !== (artObject.f.quantity ?? null);
        if (artData.quantity !== undefined) artObject.f.quantity = artData.quantity;
        if (quantityChanged) await ArtService.__assertQuantityCoversSales(artObject);
        artObject.f.updated_by = actorUser.f.id;
        artObject.f.utime = new Date();

        await artObject.save();
        if (quantityChanged) await ArtService.__syncSoldStatus(artObject.f.id, actorUser);

        if (Array.isArray(artData.images)) {
            await ArtImageModel.setImagesForArt(artObject.f.id, this.__extractImageFileIds(artData.images));
        }
        if (tagIds) await ArtService.__setTagsForArt(artObject.f.id, tagIds);

        return MyArtObject.getByIdWithAvatar(artObject.f.id);
    }

    /**
     * Экземпляров не может стать меньше, чем уже продано (тираж): сначала
     * нужно отменить лишние продажи.
     */
    static async __assertQuantityCoversSales(artObject) {
        const res = await PgObject.query('SELECT COALESCE(SUM(quantity), 0)::int AS sold FROM my_sale WHERE art_id = $1', [artObject.f.id]);
        const sold = res.rows[0].sold;
        if (sold > (artObject.f.quantity ?? 1)) {
            throw new Error(`Quantity cannot be less than already sold (${sold})`);
        }
    }

    // Поменяли количество экземпляров — проданы ли теперь все (статус продажи)
    static async __syncSoldStatus(artId, actorUser) {
        const { default: SaleService } = await import('./SaleService.js');
        await SaleService.syncSoldStatus(artId, actorUser);
    }

    // Проданную работу удалить нельзя — она молча пропала бы из отчётов о
    // продажах. Сначала нужно отменить продажу (DELETE /api/v1/sales/:id).
    static async __assertNotSold(artObject) {
        if (await SaleModel.getByArtId(artObject.f.id)) {
            throw new Error(`Art object "${artObject.f.name}" is sold: cancel the sale before deleting`);
        }
    }

    static async deleteArtObject(id, actorUser) {
        const artObject = await MyArtObject.getById(id);
        await ArtService.__assertCanAccessWork(actorUser, artObject, { forDelete: true });
        await ArtService.__assertNotSold(artObject);

        // Сначала удаляем все связи с пользователями
        const users = await MyArtObjectUser.getUsersForArt(id);
        for (const userId of users) {
            await MyArtObjectUser.removeUserFromArt(id, userId);
        }

        // Удаляем связи доп. изображений
        await ArtImageModel.removeAllImagesFromArt(id);

        // Удаляем связи со ссылками (my_art_object_link)
        await ArtLinkModel.removeAllLinksFromArt(id);

        // Удаляем работу из всех ссылок (my_collection_work) и выставок (my_exhibition_work)
        await CollectionWorkModel.removeArtFromAllCollections(id);
        await ExhibitionWorkModel.removeArtFromAllExhibitions(id);

        // Отвязываем работу от контактов (my_contact_work — "куплено"/"интересуется")
        await ContactWorkModel.removeArtFromAllContacts(id);

        // Затем удаляем сам объект
        await artObject.delete();
        return { success: true, message: 'Art object deleted successfully' };
    }
    
    // ============= MEDIA METHODS =============

    static async createMedia(mediaData, userId) {
        const media = new MyMedia({
            ...mediaData,
            user_id: userId
        });

        await media.save();
        return media;
    }

    static async getMediaById(id, userId) {
        const media = await MyMedia.getById(id);
        if (!(await ArtService.__canUseRef(media, userId))) {
            throw new Error('Media not found');
        }
        return media;
    }

    static async getAllMedia(userId) {
        const mediaList = await ArtService.__getRefList(MyMedia, userId);
        return mediaList;
    }

    static async getMediaByUserId(targetUserId, actorUser) {
        const userId = await assertCanViewUserData(actorUser, targetUserId);
        const mediaList = await MyMedia.getByUserId(userId);
        return mediaList;
    }

    static async updateMedia(mediaData, userId) {
        const media = await MyMedia.getById(mediaData.id);
        if (!(await ArtService.__canUseRef(media, userId))) {
            throw new Error('Media not found');
        }

        media.f.name = mediaData.name !== undefined ? mediaData.name : media.f.name;

        await media.save();
        return media;
    }

    static async deleteMedia(id, userId) {
        const media = await MyMedia.getById(id);
        if (!(await ArtService.__canUseRef(media, userId, { forDelete: true }))) {
            throw new Error('Media not found');
        }

        // Проверяем, есть ли объекты искусства с этим media
        const artObjects = await MyArtObject.select('WHERE media = $1', [id]);
        if (artObjects.length > 0) {
            throw new Error(`Cannot delete media: it is used by ${artObjects.length} art object(s)`);
        }

        await media.delete();
        return { success: true, message: 'Media deleted successfully' };
    }

    // ============= SERIA METHODS =============

    static async createSeria(seriaData, userId) {
        const seria = new MySeria({
            ...seriaData,
            user_id: userId
        });

        await seria.save();
        return seria;
    }

    static async getSeriaById(id, userId) {
        const seria = await MySeria.getById(id);
        if (!(await ArtService.__canUseRef(seria, userId))) {
            throw new Error('Seria not found');
        }
        return seria;
    }

    static async getAllSerias(userId) {
        const seriaList = await ArtService.__getRefList(MySeria, userId);
        return seriaList;
    }

    static async getSeriaByUserId(targetUserId, actorUser) {
        const userId = await assertCanViewUserData(actorUser, targetUserId);
        const seriaList = await MySeria.getByUserId(userId);
        return seriaList;
    }

    static async updateSeria(seriaData, userId) {
        const seria = await MySeria.getById(seriaData.id);
        if (!(await ArtService.__canUseRef(seria, userId))) {
            throw new Error('Seria not found');
        }

        seria.f.name = seriaData.name !== undefined ? seriaData.name : seria.f.name;

        await seria.save();
        return seria;
    }

    static async deleteSeria(id, userId) {
        const seria = await MySeria.getById(id);
        if (!(await ArtService.__canUseRef(seria, userId, { forDelete: true }))) {
            throw new Error('Seria not found');
        }

        // Проверяем, есть ли объекты искусства с этой серией
        const artObjects = await MyArtObject.select('WHERE seria = $1', [id]);
        if (artObjects.length > 0) {
            throw new Error(`Cannot delete seria: it is used by ${artObjects.length} art object(s)`);
        }

        await seria.delete();
        return { success: true, message: 'Seria deleted successfully' };
    }

    // ============= ARTIST METHODS =============

    static async createArtist(artistData, actorUser) {
        // Пул справочника художников — общий на галерею (см. QuotaService),
        // но только если actor вообще внутри такого пула (gallery/manager);
        // у обычного пользователя без галереи квоты нет — не ограничиваем.
        const poolGalleryId = QuotaService.poolGalleryId(toPerson(actorUser));
        if (poolGalleryId) {
            await QuotaService.assertCanAddCatalogArtist(poolGalleryId);
        }

        const profile = await ArtService.__normalizeArtistProfile(artistData || {}, actorUser.f.id);
        const name = ArtService.__artistText(artistData?.name, 'name', 300);
        if (!name) throw new Error('Artist name is required');
        const artist = new MyArtist({
            ...profile,
            name,
            user_id: actorUser.f.id
        });

        await artist.save();
        return artist;
    }

    static async getArtistById(id, userId) {
        const artist = await MyArtist.getById(id);
        if (!(await ArtService.__canUseRef(artist, userId))) {
            throw new Error('Artist not found');
        }
        return artist;
    }

    static async getAllArtists(userId) {
        const artistList = await ArtService.__getRefList(MyArtist, userId);
        return artistList;
    }

    static async getArtistByUserId(targetUserId, actorUser) {
        const userId = await assertCanViewUserData(actorUser, targetUserId);
        const artistList = await MyArtist.getByUserId(userId);
        return artistList;
    }

    static async updateArtist(artistData, userId) {
        const artist = await MyArtist.getById(artistData.id);
        if (!(await ArtService.__canUseRef(artist, userId))) {
            throw new Error('Artist not found');
        }

        if (artistData.name !== undefined) {
            const name = ArtService.__artistText(artistData.name, 'name', 300);
            if (!name) throw new Error('Artist name is required');
            artist.f.name = name;
        }
        Object.assign(artist.f, await ArtService.__normalizeArtistProfile(artistData, userId));

        await artist.save();
        return artist;
    }

    static __artistText(value, field, max) {
        if (value === undefined || value === null) return null;
        if (typeof value !== 'string' && typeof value !== 'number') throw new Error(`Artist ${field} must be a string`);
        const v = String(value).trim();
        if (v.length > max) throw new Error(`Artist ${field} too long (max ${max})`);
        return v || null;
    }

    /**
     * Поля анкеты художника (step 46) — только переданные. Пустая строка/null
     * очищает поле. Фото — файл, доступный пользователю (свой или галереи).
     */
    static async __normalizeArtistProfile(data, userId) {
        const out = {};
        const has = (k) => data[k] !== undefined;
        for (const [field, max] of [['phone', 100], ['email', 200], ['messenger', 200], ['city', 200], ['bio', 5000]]) {
            if (has(field)) out[field] = ArtService.__artistText(data[field], field, max);
        }
        if (has('birth_year')) {
            if (data.birth_year === null || data.birth_year === '') out.birth_year = null;
            else {
                const y = Number(data.birth_year);
                if (!Number.isInteger(y) || y < 1000 || y > 2100) throw new Error('Artist birth_year must be a year');
                out.birth_year = y;
            }
        }
        if (has('commission_pct')) {
            if (data.commission_pct === null || data.commission_pct === '') out.commission_pct = null;
            else {
                const n = Number(data.commission_pct);
                if (!Number.isFinite(n) || n < 0 || n > 100) throw new Error('commission_pct must be between 0 and 100');
                out.commission_pct = Math.round(n * 100) / 100;
            }
        }
        if (has('avatar_id')) {
            if (data.avatar_id === null || data.avatar_id === '') out.avatar_id = null;
            else {
                const scope = await ArtService.__refScopeUserIds(userId);
                const rows = (await PgObject.query(
                    'SELECT id FROM my_file WHERE id = $1::uuid AND user_id = ANY($2::uuid[])', [String(data.avatar_id), scope]
                ).catch(() => ({ rows: [] }))).rows;
                if (!rows.length) throw new Error('File not found');
                out.avatar_id = rows[0].id;
            }
        }
        return out;
    }

    static async deleteArtist(id, userId) {
        const artist = await MyArtist.getById(id);
        if (!(await ArtService.__canUseRef(artist, userId, { forDelete: true }))) {
            throw new Error('Artist not found');
        }

        // Проверяем, есть ли объекты искусства с этим художником
        const artObjects = await MyArtObject.select('WHERE artist = $1', [id]);
        if (artObjects.length > 0) {
            throw new Error(`Cannot delete artist: it is used by ${artObjects.length} art object(s)`);
        }

        // Удаляем связи художника со ссылками
        await LinkArtistModel.removeAllLinksFromArtist(id);

        await artist.delete();
        return { success: true, message: 'Artist deleted successfully' };
    }

    // ============= STATUS METHODS =============

    // is_sold из запроса: undefined — не менять, иначе строго true/false
    static __parseIsSold(value) {
        if (value === undefined) return undefined;
        if (typeof value !== 'boolean') throw new Error('is_sold must be true or false');
        return value;
    }

    /**
     * Статус продажи может быть только один: снять отметку с остальных
     * статусов, которые видит userId (у галереи — общие статусы галереи и
     * её менеджеров).
     */
    static async __clearOtherSoldStatuses(statusId, userId) {
        const ids = await ArtService.__refScopeUserIds(userId);
        await PgObject.query(
            'UPDATE my_status SET is_sold = false WHERE is_sold AND user_id = ANY($1::uuid[]) AND id <> $2',
            [ids, statusId]
        );
    }

    /** id статуса продажи, который видит userId, или null, если такой не отмечен */
    static async getSoldStatusId(userId) {
        const ids = await ArtService.__refScopeUserIds(userId);
        const result = await PgObject.query(
            'SELECT id FROM my_status WHERE is_sold AND user_id = ANY($1::uuid[]) ORDER BY (user_id = $2) DESC LIMIT 1',
            [ids, userId]
        );
        return result.rows[0]?.id ?? null;
    }

    static async createStatus(statusData, userId) {
        const isSold = ArtService.__parseIsSold(statusData?.is_sold);
        const status = new MyStatus({
            ...statusData,
            is_sold: isSold ?? false,
            user_id: userId
        });

        await status.save();
        if (isSold) await ArtService.__clearOtherSoldStatuses(status.f.id, userId);
        return status;
    }

    static async getStatusById(id, userId) {
        const status = await MyStatus.getById(id);
        if (!(await ArtService.__canUseRef(status, userId))) {
            throw new Error('Status not found');
        }
        return status;
    }

    static async getAllStatuses(userId) {
        const statusList = await ArtService.__getRefList(MyStatus, userId);
        return statusList;
    }

    static async getStatusByUserId(targetUserId, actorUser) {
        const userId = await assertCanViewUserData(actorUser, targetUserId);
        const statusList = await MyStatus.getByUserId(userId);
        return statusList;
    }

    static async updateStatus(statusData, userId) {
        const status = await MyStatus.getById(statusData.id);
        if (!(await ArtService.__canUseRef(status, userId))) {
            throw new Error('Status not found');
        }

        status.f.name = statusData.name !== undefined ? statusData.name : status.f.name;
        status.f.color = statusData.color !== undefined ? statusData.color : status.f.color;
        const isSold = ArtService.__parseIsSold(statusData.is_sold);
        if (isSold !== undefined) status.f.is_sold = isSold;

        await status.save();
        if (isSold) await ArtService.__clearOtherSoldStatuses(status.f.id, userId);
        return status;
    }

    static async deleteStatus(id, userId) {
        const status = await MyStatus.getById(id);
        if (!(await ArtService.__canUseRef(status, userId, { forDelete: true }))) {
            throw new Error('Status not found');
        }

        // Проверяем, есть ли объекты искусства с этим статусом
        const artObjects = await MyArtObject.select('WHERE status = $1', [id]);
        if (artObjects.length > 0) {
            throw new Error(`Cannot delete status: it is used by ${artObjects.length} art object(s)`);
        }

        await status.delete();
        return { success: true, message: 'Status deleted successfully' };
    }

    // ============= TAG METHODS =============
    // Теги — справочник как статусы (название + цвет), но у работы их может
    // быть сколько угодно. Внутри галереи общие (__getRefList/__canUseRef).
    // Удалить тег можно даже если он используется — он просто снимется со
    // всех работ (ON DELETE CASCADE в my_art_object_tag).

    static async createTag(tagData, userId) {
        const tag = new MyTag({
            name: tagData?.name,
            color: tagData?.color ?? null,
            user_id: userId,
            ctime: new Date(),
        });
        await tag.save();
        return tag;
    }

    static async getTagById(id, userId) {
        let tag = null;
        try {
            tag = await MyTag.getById(id);
        } catch {
            // невалидный uuid
        }
        if (!(await ArtService.__canUseRef(tag, userId))) {
            throw new Error('Tag not found');
        }
        return tag;
    }

    static async getAllTags(userId) {
        const tags = await ArtService.__getRefList(MyTag, userId);
        return tags.sort((a, b) => String(a.f.name).localeCompare(String(b.f.name), 'ru'));
    }

    static async getTagByUserId(targetUserId, actorUser) {
        const userId = await assertCanViewUserData(actorUser, targetUserId);
        return MyTag.getByUserId(userId);
    }

    static async updateTag(tagData, userId) {
        const tag = await ArtService.getTagById(tagData?.id, userId);
        if (tagData.name !== undefined) tag.f.name = tagData.name;
        if (tagData.color !== undefined) tag.f.color = tagData.color;
        await tag.save();
        return tag;
    }

    static async deleteTag(id, userId) {
        let tag = null;
        try {
            tag = await MyTag.getById(id);
        } catch {
            // невалидный uuid
        }
        if (!(await ArtService.__canUseRef(tag, userId, { forDelete: true }))) {
            throw new Error('Tag not found');
        }
        const used = await PgObject.query('SELECT COUNT(*)::int AS n FROM my_art_object_tag WHERE tag_id = $1', [id]);
        await tag.delete();
        return { success: true, message: 'Tag deleted successfully', removedFromWorks: used.rows[0].n };
    }

    /**
     * Теги из запроса -> массив id. Принимаем id или объекты {id}; все теги
     * должны быть видны пользователю (свои или общие теги галереи).
     */
    static async __normalizeTagIds(tags, userId) {
        if (tags === null) return [];
        if (!Array.isArray(tags)) throw new Error('tags must be an array');
        const ids = [...new Set(tags.map(t => (t && typeof t === 'object' ? t.id : t)).map(String))];
        if (!ids.length) return [];
        if (ids.some(id => !/^[0-9a-f-]{36}$/i.test(id))) throw new Error('Tag not found');

        const scope = await ArtService.__refScopeUserIds(userId);
        const found = await PgObject.query(
            'SELECT id FROM my_tag WHERE id = ANY($1::uuid[]) AND user_id = ANY($2::uuid[])', [ids, scope]
        );
        if (found.rows.length !== ids.length) throw new Error('Tag not found');
        return ids;
    }

    static async __setTagsForArt(artId, tagIds) {
        await PgObject.query('DELETE FROM my_art_object_tag WHERE art_id = $1', [artId]);
        for (const tagId of tagIds) {
            await PgObject.query('INSERT INTO my_art_object_tag (art_id, tag_id) VALUES ($1, $2)', [artId, tagId]);
        }
    }

    // ============= LOCATION METHODS =============

    static async createLocation(locationData, userId) {
        const location = new MyLocation({
            ...locationData,
            user_id: userId
        });

        await location.save();
        return location;
    }

    static async getLocationById(id, userId) {
        const location = await MyLocation.getById(id);
        if (!(await ArtService.__canUseRef(location, userId))) {
            throw new Error('Location not found');
        }
        return location;
    }

    static async getAllLocations(userId) {
        const locationList = await ArtService.__getRefList(MyLocation, userId);
        return locationList;
    }

    static async getLocationByUserId(targetUserId, actorUser) {
        const userId = await assertCanViewUserData(actorUser, targetUserId);
        const locationList = await MyLocation.getByUserId(userId);
        return locationList;
    }

    static async updateLocation(locationData, userId) {
        const location = await MyLocation.getById(locationData.id);
        if (!(await ArtService.__canUseRef(location, userId))) {
            throw new Error('Location not found');
        }

        location.f.name = locationData.name !== undefined ? locationData.name : location.f.name;

        await location.save();
        return location;
    }

    static async deleteLocation(id, userId) {
        const location = await MyLocation.getById(id);
        if (!(await ArtService.__canUseRef(location, userId, { forDelete: true }))) {
            throw new Error('Location not found');
        }

        // Проверяем, есть ли объекты искусства с этой локацией
        const artObjects = await MyArtObject.select('WHERE location = $1', [id]);
        if (artObjects.length > 0) {
            throw new Error(`Cannot delete location: it is used by ${artObjects.length} art object(s)`);
        }

        await location.delete();
        return { success: true, message: 'Location deleted successfully' };
    }
    
    // ============= ART OBJECT USER RELATIONS METHODS =============
    
    static async addUserToArtObject(artId, userId, requesterId) {
        // Проверяем, существует ли объект искусства и принадлежит ли он запрашивающему
        const artObject = await MyArtObject.getById(artId);
        if (!artObject || artObject.f.user_id !== requesterId) {
            throw new Error('Art object not found');
        }

        // Проверяем, не существует ли уже такая связь
        const existingRelations = await MyArtObjectUser.select('WHERE art_id = $1 AND user_id = $2', [artId, userId]);
        if (existingRelations.length > 0) {
            throw new Error('User already linked to this art object');
        }

        const relation = await MyArtObjectUser.addUserToArt(artId, userId);
        return relation;
    }

    static async removeUserFromArtObject(artId, userId, requesterId) {
        const artObject = await MyArtObject.getById(artId);
        if (!artObject || artObject.f.user_id !== requesterId) {
            throw new Error('Art object not found');
        }

        const result = await MyArtObjectUser.removeUserFromArt(artId, userId);
        if (!result) {
            throw new Error('Relation not found');
        }
        return { success: true, message: 'User removed from art object successfully' };
    }

    static async getUsersByArtObjectId(artId, requesterId) {
        const artObject = await MyArtObject.getById(artId);
        if (!artObject || artObject.f.user_id !== requesterId) {
            throw new Error('Art object not found');
        }

        const userIds = await MyArtObjectUser.getUsersForArt(artId);
        return userIds;
    }
    
    static async getArtObjectsByUserIdForRelation(targetUserId, actorUser) {
        const userId = await assertCanViewUserData(actorUser, targetUserId);
        const artIds = await MyArtObjectUser.getArtsForUser(userId);
        const artObjects = [];

        for (const artId of artIds) {
            const artObject = await MyArtObject.getById(artId);
            if (artObject) {
                artObjects.push(artObject);
            }
        }

        return artObjects;
    }

    // ============= ADVANCED QUERIES =============

    static async getCompleteArtObjectInfo(artId, userId) {
        // Получаем объект искусства со всеми связанными данными
        const artObject = await MyArtObject.getWithDetails(artId);
        if (!artObject || artObject.f.user_id !== userId) {
            throw new Error('Art object not found');
        }

        // Получаем связанных пользователей
        const userIds = await MyArtObjectUser.getUsersForArt(artId);

        return {
            ...artObject.f,
            linked_users: userIds
        };
    }

    static async searchArtObjects(searchTerm, userId) {
        const query = `
            SELECT * FROM my_art_object
            WHERE user_id = $1
              AND (name ILIKE $2 OR technique ILIKE $2)
            ORDER BY name
        `;
        const artObjects = await PgObject.query(query, [userId, `%${searchTerm}%`], MyArtObject);
        return artObjects;
    }

    static async getArtObjectsStatistics(userId) {
        const query = `
            SELECT
                COUNT(*) as total_objects,
                AVG(price) as avg_price,
                MIN(price) as min_price,
                MAX(price) as max_price,
                MIN(year) as oldest_year,
                MAX(year) as newest_year,
                COUNT(DISTINCT media) as unique_media,
                COUNT(DISTINCT seria) as unique_seria,
                COUNT(DISTINCT status) as unique_status,
                COUNT(DISTINCT location) as unique_location
            FROM my_art_object
            WHERE user_id = $1
        `;
        const result = await PgObject.query(query, [userId]);
        return result.rows[0];
    }

    /**
     * Массовое создание работ. Сначала валидируем все записи (сеттеры схемы
     * проверяют цену/год/валюту при создании объекта), и только потом
     * сохраняем — чтобы ошибка в одной записи не оставила половину созданных.
     * Само сохранение — в транзакции (pgobject 3: своё соединение из Pool,
     * ошибка откатывает всё и пробрасывается дальше).
     */
    static async bulkCreateArtObjects(artObjectsData, actorUser) {
        artObjectsData.forEach((artData, index) => {
            if (!artData || typeof artData !== 'object') {
                throw new Error(`Item ${index}: art object must be an object`);
            }
            if (!artData.name) {
                throw new Error(`Item ${index}: name is required`);
            }
            try {
                const artFields = { ...artData };
                delete artFields.images;
                delete artFields.tags;
                new MyArtObject({ ...artFields, user_id: actorUser.f.id });
            } catch (e) {
                throw new Error(`Item ${index}: ${e.message}`);
            }
        });

        return PgObject.createTransaction(async () => {
            const createdObjects = [];
            for (const artData of artObjectsData) {
                createdObjects.push(await this.createArtObject(artData, actorUser));
            }
            return createdObjects;
        });
    }

    /**
     * Массовое изменение работ (POST /art-objects/bulk-update).
     *
     * changes:
     *   fields   — { artist, location, seria, media, status }: id записи
     *              справочника или null (очистить). Отсутствующий ключ — не трогать.
     *   tags     — { mode: 'add' | 'remove' | 'set', ids: [...] }
     *   price_pct — изменить цену на N% (например 10 или -15); работы без
     *              цены не трогаем, результат округляем до целого
     *
     * Всё проверяем ДО первого изменения (доступ к каждой работе, что записи
     * справочников и теги свои или общие галереи) — либо меняются все
     * работы, либо (при ошибке) ни одной.
     */
    static async bulkUpdateArtObjects(ids, changes, actorUser) {
        if (!Array.isArray(ids) || !ids.length) throw new Error('ids array is required');
        const uniqueIds = [...new Set(ids.map(String))];
        if (uniqueIds.length > BULK_UPDATE_LIMIT) throw new Error(`Too many art objects (max ${BULK_UPDATE_LIMIT})`);
        if (!changes || typeof changes !== 'object') throw new Error('changes are required');

        // --- поля-справочники
        const fields = {};
        const rawFields = changes.fields && typeof changes.fields === 'object' ? changes.fields : {};
        for (const [key, value] of Object.entries(rawFields)) {
            const Model = BULK_REF_FIELDS[key];
            if (!Model) throw new Error(`Field ${key} cannot be changed in bulk`);
            if (value === null || value === '') {
                fields[key] = null;
                continue;
            }
            let entity = null;
            try {
                entity = await Model.getById(String(value));
            } catch {
                // невалидный uuid
            }
            if (!(await ArtService.__canUseRef(entity, actorUser.f.id))) throw new Error(`Invalid ${key}`);
            fields[key] = entity.f.id;
        }

        // --- теги
        let tags = null;
        if (changes.tags !== undefined && changes.tags !== null) {
            const { mode } = changes.tags;
            if (!['add', 'remove', 'set'].includes(mode)) throw new Error('tags.mode must be add, remove or set');
            tags = { mode, ids: await ArtService.__normalizeTagIds(changes.tags.ids || [], actorUser.f.id) };
            if (mode !== 'set' && !tags.ids.length) tags = null;
        }

        // --- цена
        let pricePct = null;
        if (changes.price_pct !== undefined && changes.price_pct !== null && changes.price_pct !== '') {
            pricePct = Number(changes.price_pct);
            if (!Number.isFinite(pricePct) || pricePct <= -100 || pricePct > 1000) {
                throw new Error('price_pct must be greater than -100 and at most 1000');
            }
            if (pricePct === 0) pricePct = null;
        }

        if (!Object.keys(fields).length && !tags && pricePct === null) throw new Error('Nothing to change');

        // --- доступ ко всем работам
        const works = [];
        for (const id of uniqueIds) {
            let artObject = null;
            try {
                artObject = await MyArtObject.getById(id);
            } catch {
                // невалидный uuid
            }
            await ArtService.__assertCanAccessWork(actorUser, artObject);
            works.push(artObject);
        }

        // --- применяем: всё в одной транзакции — меняются все работы или ни одной
        await PgObject.createTransaction(async () => {
            const now = new Date();
            for (const artObject of works) {
                Object.assign(artObject.f, fields);
                if (pricePct !== null && artObject.f.price !== null && artObject.f.price !== undefined && artObject.f.price !== '') {
                    artObject.f.price = Math.round(Number(artObject.f.price) * (100 + pricePct) / 100);
                }
                artObject.f.updated_by = actorUser.f.id;
                artObject.f.utime = now;
            }
            // поля работ — одним UPDATE на каждый набор изменённых полей
            await MyArtObject.updateMany(works);

            if (tags) {
                for (const artObject of works) {
                    const current = (await PgObject.query(
                        'SELECT tag_id::text AS id FROM my_art_object_tag WHERE art_id = $1', [artObject.f.id]
                    )).rows.map(r => r.id);
                    let next = tags.ids;
                    if (tags.mode === 'add') next = [...new Set([...current, ...tags.ids])];
                    if (tags.mode === 'remove') next = current.filter(id => !tags.ids.includes(id));
                    await ArtService.__setTagsForArt(artObject.f.id, next);
                }
            }
        });

        const updated = [];
        for (const artObject of works) updated.push(await MyArtObject.getByIdWithAvatar(artObject.f.id));
        return { updated: updated.length, objects: updated };
    }

    /**
     * Массовое удаление работ. Права проверяются для всех работ ДО удаления
     * первой — либо удаляются все, либо (при чужой/несуществующей) ни одной.
     */
    static async bulkDeleteArtObjects(ids, actorUser) {
        const uniqueIds = [...new Set(ids)];
        for (const id of uniqueIds) {
            const artObject = await MyArtObject.getById(id);
            await ArtService.__assertCanAccessWork(actorUser, artObject, { forDelete: true });
            await ArtService.__assertNotSold(artObject);
        }
        await PgObject.createTransaction(async () => {
            for (const id of uniqueIds) {
                await ArtService.deleteArtObject(id, actorUser);
            }
        });
        return { success: true, deleted: uniqueIds.length };
    }

    static async updateArtObjectPartial(id, updates, actorUser) {
        const artObject = await MyArtObject.getById(id);
        await ArtService.__assertCanAccessWork(actorUser, artObject);
        // теги — не колонка работы, а связь (my_art_object_tag); проверяем до сохранения
        const tagIds = updates.tags !== undefined ? await ArtService.__normalizeTagIds(updates.tags, actorUser.f.id) : null;

        // Обновляем только те поля, которые есть в схеме
        // (artObject.f — Proxy поверх схемы, hasOwnProperty через него не работает,
        // поэтому проверяем на самой схеме класса). user_id/updated_by —
        // служебные, задаются сервером, а не клиентом.
        Object.keys(updates).forEach(key => {
            if (key === 'id' || key === 'user_id' || key === 'updated_by') return;
            if (Object.prototype.hasOwnProperty.call(MyArtObject.schema, key)) {
                artObject.f[key] = updates[key];
            }
        });

        if (updates.barcode !== undefined && artObject.f.barcode) {
            await ArtService.__assertBarcodeFree(artObject.f.barcode, actorUser, artObject.f.id);
        }
        const quantityChanged = updates.quantity !== undefined;
        if (quantityChanged) await ArtService.__assertQuantityCoversSales(artObject);
        artObject.f.updated_by = actorUser.f.id;
        artObject.f.utime = new Date();
        await artObject.save();
        if (tagIds) await ArtService.__setTagsForArt(id, tagIds);
        if (quantityChanged) await ArtService.__syncSoldStatus(id, actorUser);

        return MyArtObject.getByIdWithAvatar(id);
    }
}