import SettingController from '../../../controllers/setting.js'

// Публичные настройки сайта (лендинг, вход, объявление) — без входа.
// Изменение — только супер-админ, см. routes/v1/admin.
export default async function settingRoutes(fastify, _options) {
    fastify.get('/public', SettingController.publicSettings)
}
