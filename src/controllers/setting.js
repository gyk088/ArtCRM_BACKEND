import SettingService from '../bll/services/SettingService.js';
import Mailer from '../bll/utils/Mailer.js';
import { sendTelegram } from '../bll/services/LeadService.js';

const fail = (reply, error) => reply.code(error.statusCode || 400).send({ error: error.message });

export default class SettingController {
    // GET /api/v1/settings/public — лендинг, вход, объявление (без входа)
    static async publicSettings(request, reply) {
        try {
            reply.header('Cache-Control', 'no-store');
            return await SettingService.publicSettings();
        } catch (error) {
            return fail(reply, error);
        }
    }

    // GET /api/v1/admin/settings — все настройки (супер-админ)
    static async all(request, reply) {
        try {
            return await SettingService.all();
        } catch (error) {
            return fail(reply, error);
        }
    }

    // PUT /api/v1/admin/settings — { группа: {...} | null (по умолчанию) }
    static async update(request, reply) {
        try {
            return await SettingService.update(request.body, request.user?.f);
        } catch (error) {
            return fail(reply, error);
        }
    }

    // POST /api/v1/admin/settings/test-email — { to? } тестовое письмо
    // (по умолчанию — на адреса уведомлений, иначе на email супер-админа)
    static async testEmail(request, reply) {
        try {
            const notify = await SettingService.get('notify');
            const to = String(request.body?.to || notify.emails || request.user?.f?.email || '').trim();
            if (!to) throw Object.assign(new Error('Укажите адрес'), { statusCode: 400 });
            await Mailer.send({
                to,
                subject: 'Проверка почты — ArtCRM',
                text: 'Это тестовое письмо из «Настроек сайта» ArtCRM. Почта настроена правильно.',
                html: '<div style="font-family: Arial, sans-serif; font-size: 15px; color: #2c2a25;"><p>Это тестовое письмо из «Настроек сайта» ArtCRM.</p><p>Почта настроена правильно.</p></div>',
            });
            return { ok: true, to };
        } catch (error) {
            return reply.code(error.statusCode || 502).send({ error: `Не удалось отправить: ${error.message}` });
        }
    }

    // POST /api/v1/admin/settings/test-telegram — проверка бота (по сохранённым
    // или присланным токену и chat id)
    static async testTelegram(request, reply) {
        try {
            const notify = await SettingService.get('notify');
            const token = String(request.body?.telegramToken || notify.telegramToken || '').trim();
            const chatId = String(request.body?.telegramChatId || notify.telegramChatId || '').trim();
            if (!token || !chatId) throw Object.assign(new Error('Укажите токен бота и chat id'), { statusCode: 400 });
            await sendTelegram(token, chatId, 'Проверка уведомлений ArtCRM: бот настроен правильно.');
            return { ok: true };
        } catch (error) {
            return reply.code(error.statusCode || 502).send({ error: `Не удалось отправить: ${error.message}` });
        }
    }
}
