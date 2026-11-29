import PortfolioController from '../../../controllers/portfolio.js'
import auth from '../../../hooks/preHendler.js';
import { denyRolesOnRoutes, NO_SALES_ROLES } from '../../../hooks/denyRoles.js';

export default async function portfolioRoutes(fastify, _options) {
    // портфолио художника — не для коллекционера (публичная страница без входа работает)
    denyRolesOnRoutes(fastify, NO_SALES_ROLES)
    // Публичные данные портфолио — без авторизации (только открытые по ссылке)
    fastify.get('/public/:id', PortfolioController.getPublic)

    fastify.get('/', {preHandler: [auth()]}, PortfolioController.list)
    fastify.post('/', {preHandler: [auth()]}, PortfolioController.create)
    fastify.get('/:id', {preHandler: [auth()]}, PortfolioController.get)
    fastify.put('/:id', {preHandler: [auth()]}, PortfolioController.update)
    fastify.delete('/:id', {preHandler: [auth()]}, PortfolioController.remove)
}
