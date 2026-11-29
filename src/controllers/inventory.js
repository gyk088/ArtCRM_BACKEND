import ExcelJS from 'exceljs';
import { Buffer } from 'node:buffer';
import InventoryService from '../bll/services/InventoryService.js';

const fail = (reply, error) => reply.code(error.statusCode || 400).send({ error: error.message });
const wrap = (fn) => async (request, reply) => {
    try {
        return await fn(request, reply);
    } catch (error) {
        return fail(reply, error);
    }
};

const STATUS_LABELS = { pending: 'Не проверена', found: 'На месте', misplaced: 'В другом месте', missing: 'Не найдена' };
const CONDITION_LABELS = { ok: 'Хорошее', damaged: 'Есть повреждения' };
const who = (p) => (p ? [p.name, p.surname].filter(Boolean).join(' ') : '');

export default class InventoryController {
    static list = wrap((request) => InventoryService.list(request.user));
    static preview = wrap((request) => InventoryService.preview(request.user, request.body?.filters));
    static create = wrap((request) => InventoryService.create(request.user, request.body));
    static get = wrap((request) => InventoryService.get(request.params.id, request.user));
    static mark = wrap((request) => InventoryService.mark(request.params.id, request.params.artId, request.body || {}, request.user));
    static scan = wrap((request) => InventoryService.scan(request.params.id, request.body, request.user));
    static addExtra = wrap((request) => InventoryService.addExtra(request.params.id, request.body, request.user));
    static close = wrap((request) => InventoryService.close(request.params.id, request.user));
    static remove = wrap((request) => InventoryService.remove(request.params.id, request.user));
    static artHistory = wrap((request) => InventoryService.artHistory(request.params.artId, request.user));

    // GET /api/v1/inventories/:id/export — Excel: позиции и «лишние»
    static export = wrap(async (request, reply) => {
        const inv = await InventoryService.get(request.params.id, request.user);
        const wb = new ExcelJS.Workbook();
        const ws = wb.addWorksheet('Работы');
        ws.columns = [
            { header: 'Статус', key: 'status', width: 16 },
            { header: 'Работа', key: 'name', width: 32 },
            { header: 'Художник', key: 'artist', width: 22 },
            { header: 'Штрихкод', key: 'barcode', width: 14 },
            { header: 'Ожидаемая локация', key: 'location', width: 20 },
            { header: 'Где найдена', key: 'found', width: 20 },
            { header: 'Состояние', key: 'condition', width: 16 },
            { header: 'Комментарий', key: 'comment', width: 36 },
            { header: 'Проверил', key: 'who', width: 20 },
            { header: 'Когда', key: 'at', width: 18, style: { numFmt: 'dd.mm.yyyy hh:mm' } },
            { header: 'Фото', key: 'photo', width: 40 },
        ];
        ws.getRow(1).font = { bold: true };
        for (const it of inv.items) {
            ws.addRow({
                status: STATUS_LABELS[it.status] || it.status,
                name: it.work.name || '',
                artist: it.work.artist?.name || '',
                barcode: it.work.barcode || '',
                location: it.work.location?.name || '',
                found: it.found_location || '',
                condition: CONDITION_LABELS[it.condition] || '',
                comment: it.comment || '',
                who: who(it.checked_by),
                at: it.checked_at ? new Date(it.checked_at) : null,
                photo: it.photo?.url || '',
            });
        }
        ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: ws.columns.length } };
        const ex = wb.addWorksheet('Лишние');
        ex.columns = [
            { header: 'Код', key: 'code', width: 16 },
            { header: 'Работа', key: 'name', width: 32 },
            { header: 'Комментарий', key: 'comment', width: 36 },
            { header: 'Отсканировал', key: 'who', width: 20 },
            { header: 'Когда', key: 'at', width: 18, style: { numFmt: 'dd.mm.yyyy hh:mm' } },
            { header: 'Фото', key: 'photo', width: 40 },
        ];
        ex.getRow(1).font = { bold: true };
        for (const e of inv.extras) {
            ex.addRow({ code: e.code || '', name: e.work?.name || 'Неизвестный код', comment: e.comment || '', who: who(e.scanned_by), at: e.scanned_at ? new Date(e.scanned_at) : null, photo: e.photo?.url || '' });
        }
        const buffer = Buffer.from(await wb.xlsx.writeBuffer());
        const filename = `${inv.name}.xlsx`.replace(/[\\/:*?"<>|]+/g, ' ');
        return reply
            .header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
            .header('Content-Disposition', `attachment; filename="inventory.xlsx"; filename*=UTF-8''${encodeURIComponent(filename)}`)
            .send(buffer);
    });
}
