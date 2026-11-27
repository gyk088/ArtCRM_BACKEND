import { PgObject } from 'pgobject';

export default class SaleModel extends PgObject {
  static get schema() {
    return {
      id: {
        pk: true
      },
      art_id: {
        required: true
      },
      user_id: {
        required: true
      },
      sale_date: {
        required: true
      },
      list_price: {},
      sale_price: {
        required: true
      },
      currency: {
        required: true
      },
      contact_id: {},
      sold_by: {},
      comment: {},
      commission_pct: {},
      discount_type: {},
      discount_value: {},
      // расчёт с художником: выплачена ли его часть, когда и кто отметил
      artist_paid: { default: false },
      artist_paid_at: {},
      artist_paid_by: {},
      // статус работы до продажи и статус, поставленный при продаже (см. step 51)
      prev_status: {},
      // сколько экземпляров продано (тираж); у уникальной работы — 1
      quantity: { default: 1 },
      auto_status: {},
      ctime: {
        default: new Date()
      },
      utime: {
        default: new Date()
      }
    }
  }

  static get table() {
    return 'my_sale';
  }

  static async getById(id) {
    const rows = await SaleModel.select('WHERE id = $1 LIMIT 1', [id]);
    return rows[0];
  }

  // последняя продажа работы (у тиража их может быть несколько)
  static async getByArtId(artId) {
    const rows = await SaleModel.select('WHERE art_id = $1 ORDER BY sale_date DESC, ctime DESC LIMIT 1', [artId]);
    return rows[0];
  }
}
