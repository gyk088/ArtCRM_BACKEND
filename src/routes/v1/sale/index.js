import SaleController from '../../../controllers/sale.js'
import auth from '../../../hooks/preHendler.js';
import { denyRolesOnRoutes, NO_SALES_ROLES } from '../../../hooks/denyRoles.js';

export default async function saleRoutes(fastify) {
    // продажи — не для коллекционера
    denyRolesOnRoutes(fastify, NO_SALES_ROLES)
    // Продажа конкретной работы (null, если не продана)
    fastify.get('/art/:artId', {preHandler: [auth()]}, SaleController.getByArtId)
    // Все продажи работы + экземпляры: сколько всего, продано, осталось (тираж)
    fastify.get('/art/:artId/list', {preHandler: [auth()]}, SaleController.listByArtId)
    // Кого можно указать «кто продал»: галерея и её менеджеры (иначе — сам)
    fastify.get('/sellers', {preHandler: [auth()]}, SaleController.sellers)
    fastify.post('/', {preHandler: [auth()]}, SaleController.create)
    fastify.put('/:id', {preHandler: [auth()]}, SaleController.update)
    // Отмена продажи — работа снова считается непроданной
    fastify.delete('/:id', {preHandler: [auth()]}, SaleController.cancel)
}
