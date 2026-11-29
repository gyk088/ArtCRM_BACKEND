import LeadModel from '../models/LeadModel.js';
import SettingService from './SettingService.js';
import Mailer from '../utils/Mailer.js';

// Заявки с лендинга: приём (публично, без входа) и просмотр супер-админом.

// Подписи тарифов по умолчанию (цены — как в коде до «Настроек сайта»).
// Актуальные подписи с текущими ценами и валютой — planLabels().
export const PLANS = {
  artist: 'Художник — $3/мес',
  manager: 'Менеджер — $15/мес (до 50 художников)',
  manager_unlimited: 'Менеджер безлимит — $25/мес',
  gallery: 'Галерея — $30/мес + $15 за менеджера',
  collector: 'Коллекционер — 1 500 ₽/мес',
};

// не больше стольких заявок с одного адреса за час (защита от спама)
const MAX_PER_HOUR = 5;

/** Подписи тарифов с текущими ценами и валютой из «Настроек сайта» */
export async function planLabels() {
  const p = await SettingService.get('pricing');
  const f = (n) => SettingService.formatPrice(n, p);
  return {
    artist: `Художник — ${f(p.artist)}/мес`,
    manager: `Менеджер — ${f(p.manager)}/мес (до ${p.managerLimit} художников)`,
    manager_unlimited: `Менеджер безлимит — ${f(p.managerUnlimited)}/мес`,
    gallery: `Галерея — ${f(p.gallery)}/мес + ${f(p.galleryManager)} за менеджера`,
    collector: `Коллекционер — ${SettingService.formatPrice(p.collector, p, p.collectorCurrency)}/мес`,
  };
}

const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Отправка в Telegram-бот (Bot API sendMessage) */
export async function sendTelegram(token, chatId, text) {
  const resp = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
    signal: AbortSignal.timeout(10000),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || data.ok === false) throw new Error(data.description || `Telegram: ошибка ${resp.status}`);
}

/**
 * Уведомить о новой заявке (email и/или Telegram — см. «Настройки сайта» →
 * «Уведомления о заявках»). Ошибки только пишутся в лог: заявка уже сохранена.
 */
export async function notifyLead(lead, log = console) {
  let cfg;
  try { cfg = await SettingService.get('notify'); } catch (e) { log.error?.(e, 'lead notify: settings'); return; }
  const labels = await planLabels().catch(() => PLANS);
  const plan = lead.plan ? labels[lead.plan] || lead.plan : 'не выбран';
  const lines = [
    'Новая заявка с лендинга ArtCRM',
    `Имя: ${lead.name}`,
    `Контакт: ${lead.contact}`,
    `Тариф: ${plan}`,
    lead.message ? `Сообщение: ${lead.message}` : null,
  ].filter(Boolean);

  const jobs = [];
  if (cfg.emailEnabled && cfg.emails) {
    jobs.push(Mailer.send({
      to: cfg.emails,
      subject: `Новая заявка ArtCRM: ${lead.name}`.slice(0, 150),
      text: lines.join('\n'),
      html: `<div style="font-family: Arial, sans-serif; font-size: 15px; color: #2c2a25;">${lines.map((l) => `<p style="margin:0 0 6px">${escapeHtml(l)}</p>`).join('')}</div>`,
    }).catch((e) => log.error?.(e, 'lead notify: email')));
  }
  if (cfg.telegramEnabled && cfg.telegramToken && cfg.telegramChatId) {
    jobs.push(sendTelegram(cfg.telegramToken, cfg.telegramChatId, lines.join('\n'))
      .catch((e) => log.error?.(e, 'lead notify: telegram')));
  }
  await Promise.all(jobs);
}

const clean = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

const badRequest = (message) => Object.assign(new Error(message), { statusCode: 400 });

export default class LeadService {
  /**
   * Новая заявка с лендинга
   * @param {object} body - { name, contact, plan?, message?, website? }
   * @param {string} ip
   */
  static async create(body, ip, log) {
    // website — невидимое поле-ловушка: человек его не заполняет, бот — да.
    // Боту отвечаем «успешно», но ничего не сохраняем.
    if (clean(body?.website, 200)) return { ok: true };

    const name = clean(body?.name, 200);
    const contact = clean(body?.contact, 200);
    const message = clean(body?.message, 3000) || null;
    const plan = PLANS[body?.plan] ? body.plan : null; // ключи тарифов не меняются, меняются только цены
    if (!name) throw badRequest('Укажите имя');
    if (!contact) throw badRequest('Укажите телефон, email или Telegram');

    const { rows } = await LeadModel.query(
      "SELECT count(*)::int AS n FROM my_lead WHERE ip = $1 AND ctime > now() - interval '1 hour'",
      [ip || '']
    );
    if (rows[0].n >= MAX_PER_HOUR) throw Object.assign(new Error('Слишком много заявок. Попробуйте позже.'), { statusCode: 429 });

    await LeadModel.query(
      'INSERT INTO my_lead (name, contact, plan, message, ip) VALUES ($1, $2, $3, $4, $5)',
      [name, contact, plan, message, ip || null]
    );
    // уведомление — в фоне: ответ посетителю не ждёт почту/Telegram
    notifyLead({ name, contact, plan, message }, log).catch(() => {});
    return { ok: true };
  }

  /** Все заявки, новые сверху (только супер-админ) */
  static async list() {
    const { rows } = await LeadModel.query(
      'SELECT id, name, contact, plan, message, handled, ctime FROM my_lead ORDER BY ctime DESC LIMIT 1000'
    );
    const labels = await planLabels().catch(() => PLANS);
    return rows.map((r) => ({ ...r, plan_label: r.plan ? labels[r.plan] || r.plan : null }));
  }

  /** Отметить заявку обработанной / необработанной */
  static async setHandled(id, handled) {
    if (!/^[0-9a-f-]{36}$/i.test(String(id))) throw badRequest('Bad id');
    const { rows } = await LeadModel.query(
      'UPDATE my_lead SET handled = $2 WHERE id = $1 RETURNING id, handled',
      [id, !!handled]
    );
    if (!rows.length) throw Object.assign(new Error('Lead not found'), { statusCode: 404 });
    return rows[0];
  }
}
