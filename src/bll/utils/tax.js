// Налоги в отчётах о продажах (см. install/steps/57.sql).
//   tax_pct  — ставка, %; null — налог не учитывается
//   tax_base — с чего считается:
//     sale       — со всей выручки (УСН «доходы», самозанятый, ИП);
//     commission — только с комиссии галереи (агентская схема);
//     profit     — с дохода после расходов (УСН «доходы минус расходы»).
import { ROLES } from './const.js';

export const TAX_BASES = ['sale', 'commission', 'profit'];

const badRequest = (message) => Object.assign(new Error(message), { statusCode: 400 });

export function normalizeTaxPct(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 100) throw badRequest('Ставка налога — число от 0 до 100');
  return Math.round(n * 100) / 100;
}

export function normalizeTaxBase(value) {
  if (value === undefined || value === null || value === '') return null;
  if (!TAX_BASES.includes(value)) throw badRequest('Неизвестная база налога');
  return value;
}

/**
 * Чьи налоговые настройки действуют для пользователя: у менеджера галереи —
 * настройки галереи (налоги платит она), у остальных — свои.
 */
export function taxHolderId(person) {
  if (!person) return null;
  if (person.role === ROLES.MANAGER && person.managed_by_gallery_id) return person.managed_by_gallery_id;
  return person.id;
}

// Подписи базы налога (Excel, PDF, экран)
export const TAX_BASE_LABELS = {
  sale: 'со всей выручки',
  commission: 'с комиссии галереи',
  profit: 'с дохода после расходов',
};

export const taxTitle = (pct, base) =>
  `Налог ${String(pct).replace('.', ',')}% ${TAX_BASE_LABELS[base] || TAX_BASE_LABELS.sale}`;
