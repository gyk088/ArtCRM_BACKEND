import LeadController from '../../../controllers/lead.js'

// Заявки с лендинга — публично, без входа (защита от спама — в LeadService)
export default async function leadRoutes(fastify, _options) {
    fastify.post('/', { bodyLimit: 16 * 1024 }, LeadController.create)
}
