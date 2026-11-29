import SettingModel from '../models/SettingModel.js';
import AuditLogModel from '../models/AuditLogModel.js';
import { ROLES } from '../utils/const.js';

// Настройки сайта (Админ-панель → «Настройки сайта», только супер-админ).
//
// Хранятся группами: одна строка my_setting на группу (key → jsonb). Нет
// строки — действует значение по умолчанию отсюда (DEFAULTS), поэтому до
// первого сохранения сайт ведёт себя ровно как раньше. «Вернуть по
// умолчанию» — удаление строки.
//
// public: true — группа отдаётся всем без входа (GET /api/v1/settings/public):
// лендинг, страница входа, объявление. Секреты (токен Telegram-бота,
// адреса для уведомлений) — только в непубличных группах.

export const CURRENCIES = {
  USD: { symbol: '$', in: 'долларах США' },
  EUR: { symbol: '€', in: 'евро' },
  RUB: { symbol: '₽', in: 'рублях' },
  BYN: { symbol: 'Br', in: 'белорусских рублях' },
  KZT: { symbol: '₸', in: 'тенге' },
};

// роли, которые можно разрешить при самостоятельной регистрации
// (галерею создаёт только супер-админ — у неё квоты и команда)
export const SELF_REGISTER_ROLES = [ROLES.ARTIST, ROLES.MANAGER];

const DEFAULTS = {
  // лендинг: включён ли /landing и что открывается на «/» без входа
  landing: { enabled: true, home: 'auth' },
  // цены тарифов (за месяц)
  pricing: {
    currency: 'USD',
    symbolPosition: 'before', // before: $3 · after: 3 ₽
    artist: 3,
    manager: 15,
    managerUnlimited: 25,
    managerLimit: 50,
    gallery: 30,
    galleryManager: 15,
    galleryManagersDefault: 2,
    // тариф «Коллекционер» — со своей валютой (остальные — в currency)
    collector: 1500,
    collectorCurrency: 'RUB',
  },
  // тексты лендинга: null — тексты из кода фронтенда (src/services/siteTexts.js)
  texts: null,
  // контакты на лендинге (пусто — не показываются)
  contacts: { email: '', telegram: '', phone: '' },
  // регистрация: open — все; invite — только по приглашению галереи; closed — никто
  registration: { mode: 'open', roles: [ROLES.ARTIST] },
  maintenance: { enabled: false, text: 'Ведутся технические работы. Скоро всё заработает — данные в безопасности.' },
  announcement: { enabled: false, text: '', type: 'info' },
  // уведомления о новых заявках с лендинга
  notify: { emailEnabled: false, emails: '', telegramEnabled: false, telegramToken: '', telegramChatId: '' },
  // Позже: значения по умолчанию для новых аккаунтов (лимит места, квоты
  // галереи, пробный период) — отдельной группой 'accountDefaults'.
};

const PUBLIC = ['landing', 'pricing', 'texts', 'contacts', 'registration', 'maintenance', 'announcement'];

const badRequest = (message) => Object.assign(new Error(message), { statusCode: 400 });

const str = (v, max, name) => {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string') throw badRequest(`${name}: ожидается текст`);
  if (v.length > max) throw badRequest(`${name}: не длиннее ${max} символов`);
  return v.trim();
};
const bool = (v) => v === true;
const num = (v, name, min = 0, max = 1000000) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw badRequest(`${name}: число от ${min} до ${max}`);
  return Math.round(n * 100) / 100;
};
const oneOf = (v, list, name) => {
  if (!list.includes(v)) throw badRequest(`${name}: недопустимое значение`);
  return v;
};

// Тексты лендинга — произвольная структура из строк/чисел/флагов/списков
// (её разбирает фронтенд). Ограничиваем глубину и размер; HTML нигде не
// выводится (только интерполяция Vue), поэтому теги просто остаются текстом.
function cleanTree(v, depth = 0) {
  if (depth > 5) throw badRequest('Тексты: слишком глубокая структура');
  if (v === null || typeof v === 'boolean') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  if (typeof v === 'string') {
    if (v.length > 3000) throw badRequest('Тексты: строка не длиннее 3000 символов');
    return v;
  }
  if (Array.isArray(v)) {
    if (v.length > 40) throw badRequest('Тексты: не больше 40 элементов в списке');
    return v.map((x) => cleanTree(x, depth + 1));
  }
  if (typeof v === 'object') {
    const out = {};
    const keys = Object.keys(v);
    if (keys.length > 60) throw badRequest('Тексты: слишком много полей');
    for (const k of keys) {
      if (!/^[A-Za-z0-9_]{1,40}$/.test(k)) throw badRequest('Тексты: недопустимое имя поля');
      out[k] = cleanTree(v[k], depth + 1);
    }
    return out;
  }
  throw badRequest('Тексты: недопустимое значение');
}

const CLEAN = {
  landing: (v) => ({
    enabled: v.enabled !== false,
    home: oneOf(v.home ?? 'auth', ['auth', 'landing'], 'Главная страница'),
  }),
  pricing: (v) => ({
    currency: oneOf(v.currency, Object.keys(CURRENCIES), 'Валюта'),
    symbolPosition: oneOf(v.symbolPosition ?? 'before', ['before', 'after'], 'Положение знака валюты'),
    artist: num(v.artist, 'Цена «Художник»'),
    manager: num(v.manager, 'Цена «Менеджер»'),
    managerUnlimited: num(v.managerUnlimited, 'Цена «Менеджер без ограничений»'),
    managerLimit: Math.round(num(v.managerLimit, 'Лимит художников', 1, 100000)),
    gallery: num(v.gallery, 'Цена «Галерея»'),
    galleryManager: num(v.galleryManager, 'Цена менеджера в галерее'),
    galleryManagersDefault: Math.round(num(v.galleryManagersDefault, 'Менеджеров в калькуляторе', 0, 99)),
    collector: num(v.collector, 'Цена «Коллекционер»'),
    collectorCurrency: oneOf(v.collectorCurrency ?? 'RUB', Object.keys(CURRENCIES), 'Валюта тарифа «Коллекционер»'),
  }),
  texts: (v) => {
    const tree = cleanTree(v);
    if (JSON.stringify(tree).length > 100000) throw badRequest('Тексты: слишком большой объём');
    return tree;
  },
  contacts: (v) => {
    const email = str(v.email, 200, 'Email');
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw badRequest('Email: некорректный адрес');
    let telegram = str(v.telegram, 100, 'Telegram').replace(/^https?:\/\/t\.me\//i, '').replace(/^@/, '');
    if (telegram && !/^[A-Za-z0-9_]{4,64}$/.test(telegram)) throw badRequest('Telegram: укажите имя пользователя, например @artcrm');
    return { email, telegram: telegram ? `@${telegram}` : '', phone: str(v.phone, 40, 'Телефон') };
  },
  registration: (v) => {
    const roles = Array.isArray(v.roles) ? [...new Set(v.roles.filter((r) => SELF_REGISTER_ROLES.includes(r)))] : [];
    return {
      mode: oneOf(v.mode, ['open', 'invite', 'closed'], 'Режим регистрации'),
      roles: roles.length ? roles : [ROLES.ARTIST],
    };
  },
  maintenance: (v) => ({ enabled: bool(v.enabled), text: str(v.text, 1000, 'Текст обслуживания') || DEFAULTS.maintenance.text }),
  announcement: (v) => {
    const text = str(v.text, 500, 'Текст объявления');
    if (bool(v.enabled) && !text) throw badRequest('Объявление: введите текст');
    return { enabled: bool(v.enabled), text, type: oneOf(v.type ?? 'info', ['info', 'warning'], 'Тип объявления') };
  },
  notify: (v) => {
    const emails = str(v.emails, 1000, 'Email для уведомлений');
    const list = emails.split(/[\s,;]+/).filter(Boolean);
    if (list.some((e) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e))) throw badRequest('Email для уведомлений: некорректный адрес');
    const telegramToken = str(v.telegramToken, 200, 'Токен бота');
    if (telegramToken && !/^\d{5,}:[A-Za-z0-9_-]{20,}$/.test(telegramToken)) throw badRequest('Токен бота: формат 123456:ABC… (выдаёт @BotFather)');
    const telegramChatId = str(v.telegramChatId, 64, 'Chat ID');
    if (telegramChatId && !/^(-?\d{3,20}|@[A-Za-z0-9_]{4,64})$/.test(telegramChatId)) throw badRequest('Chat ID: число (например -100123…) или @канал');
    return {
      emailEnabled: bool(v.emailEnabled),
      emails: list.join(', '),
      telegramEnabled: bool(v.telegramEnabled),
      telegramToken,
      telegramChatId,
    };
  },
};

const clone = (v) => (v === null || v === undefined ? v : JSON.parse(JSON.stringify(v)));

export default class SettingService {
  static __cache = null; // { key: { value, mtime } }

  static async __load() {
    if (SettingService.__cache) return SettingService.__cache;
    const { rows } = await SettingModel.query('SELECT key, value, mtime FROM my_setting');
    const cache = {};
    for (const r of rows) if (r.key in DEFAULTS) cache[r.key] = { value: r.value, mtime: r.mtime };
    SettingService.__cache = cache;
    return cache;
  }

  /** Значение группы: сохранённое, дополненное значениями по умолчанию */
  static async get(key) {
    const cache = await SettingService.__load();
    const def = DEFAULTS[key];
    const saved = cache[key]?.value;
    if (saved === undefined) return clone(def);
    if (def && typeof def === 'object' && !Array.isArray(def) && saved && typeof saved === 'object') {
      return { ...clone(def), ...clone(saved) };
    }
    return clone(saved);
  }

  /** Все группы (для супер-админа): значения, значения по умолчанию, что изменено */
  static async all() {
    const cache = await SettingService.__load();
    const values = {};
    for (const key of Object.keys(DEFAULTS)) values[key] = await SettingService.get(key);
    return {
      values,
      defaults: clone(DEFAULTS),
      custom: Object.fromEntries(Object.keys(DEFAULTS).map((k) => [k, k in cache])),
      currencies: CURRENCIES,
    };
  }

  /** Публичные группы — лендинг, вход, объявление (без входа) */
  static async publicSettings() {
    const cache = await SettingService.__load();
    const out = {};
    for (const key of PUBLIC) out[key] = await SettingService.get(key);
    // объявление: метка версии — по ней фронтенд помнит, что его закрыли
    out.announcement.version = cache.announcement?.mtime ? new Date(cache.announcement.mtime).getTime() : 0;
    out.currency = { code: out.pricing.currency, ...CURRENCIES[out.pricing.currency] };
    return out;
  }

  /**
   * Частичное обновление: { pricing: {...}, texts: {...} | null, ... }.
   * null у группы — «Вернуть по умолчанию».
   */
  static async update(body, actor) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw badRequest('Пустой запрос');
    const keys = Object.keys(body);
    if (!keys.length) throw badRequest('Пустой запрос');
    const unknown = keys.filter((k) => !(k in DEFAULTS));
    if (unknown.length) throw badRequest(`Неизвестные настройки: ${unknown.join(', ')}`);

    // сначала проверить всё, потом сохранять — чтобы не сохранить половину
    const prepared = [];
    for (const key of keys) {
      const v = body[key];
      if (v === null) { prepared.push({ key, reset: true }); continue; }
      if (typeof v !== 'object' || Array.isArray(v)) throw badRequest(`${key}: ожидается объект`);
      // группа присылается целиком или частично — недостающее берём из текущих
      const merged = key === 'texts' ? v : { ...(await SettingService.get(key)), ...v };
      prepared.push({ key, value: CLEAN[key](merged) });
    }

    for (const p of prepared) {
      if (p.reset) {
        await SettingModel.query('DELETE FROM my_setting WHERE key = $1', [p.key]);
      } else {
        await SettingModel.query(
          `INSERT INTO my_setting (key, value, mtime, updated_by) VALUES ($1, $2::jsonb, now(), $3)
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, mtime = now(), updated_by = EXCLUDED.updated_by`,
          [p.key, JSON.stringify(p.value), actor?.id || null]
        );
      }
    }
    SettingService.__cache = null;

    try {
      await AuditLogModel.log(actor?.id || null, null, 'site_settings_update', {
        keys: prepared.map((p) => (p.reset ? `${p.key}:reset` : p.key)),
      });
    } catch { /* журнал не должен мешать сохранению */ }

    return SettingService.all();
  }

  // === Форматирование цен (для подписей тарифов в заявках) ===
  static formatPrice(amount, pricing, currency = pricing.currency) {
    const cur = CURRENCIES[currency] || CURRENCIES.USD;
    // другая валюта, чем основная (тариф «Коллекционер»): знак — как принято для неё
    if (currency !== pricing.currency) pricing = { ...pricing, symbolPosition: ['RUB', 'BYN', 'KZT'].includes(currency) ? 'after' : 'before' };
    // 1 200 ₽, 2,5 € — с разделителем тысяч (неразрывный пробел)
    const n = Number(amount || 0).toLocaleString('ru-RU', { maximumFractionDigits: 2 }).replace(/\s/g, '\u00a0');
    return pricing.symbolPosition === 'after' ? `${n} ${cur.symbol}` : `${cur.symbol}${n}`;
  }
}
