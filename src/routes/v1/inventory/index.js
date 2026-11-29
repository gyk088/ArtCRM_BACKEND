import InventoryController from '../../../controllers/inventory.js'
import auth from '../../../hooks/preHendler.js';

// Инвентаризация (InventoryService) — все роли, включая коллекционера
export default async function inventoryRoutes(fastify) {
    const pre = { preHandler: [auth()] };
    fastify.get('/', pre, InventoryController.list)
    fastify.post('/', pre, InventoryController.create)
    // сколько работ попадёт в новую проверку по фильтру
    fastify.post('/preview', pre, InventoryController.preview)
    // проверки, в которых была работа (карточка работы)
    fastify.get('/by-art/:artId', pre, InventoryController.artHistory)
    fastify.get('/:id', pre, InventoryController.get)
    fastify.get('/:id/export', pre, InventoryController.export)
    fastify.put('/:id/items/:artId', pre, InventoryController.mark)
    fastify.post('/:id/scan', pre, InventoryController.scan)
    fastify.post('/:id/extras', pre, InventoryController.addExtra)
    fastify.post('/:id/close', pre, InventoryController.close)
    fastify.delete('/:id', pre, InventoryController.remove)
}
