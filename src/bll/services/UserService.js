import  UserModel from '../models/UserModel.js'
import { ROLES } from '../utils/const.js'
import { getRandomPassword } from '../utils/helpers.js'
import { normalizeTaxPct, normalizeTaxBase } from '../utils/tax.js'


export default class UserService {
    static async createUser (userData) {
        const password = getRandomPassword();
        const user = new UserModel({
            ...userData,
            password,
        });

        await user.save();
        return user;
    }

    static async getUserById (id, requesterId) {
        if (id !== requesterId) {
            throw new Error('User not found');
        }
        const user = await UserModel.getUserById(id);
        return user;
    }

    static async getAllUsers(requesterId) {
        const user = await UserModel.getUserById(requesterId);
        return user ? [user] : [];
    }

    // Поля, которые пользователь может менять сам себе через профиль.
    // role/pin/email/password/active/client и прочие системные поля сюда
    // намеренно не входят — их подмена через этот эндпоинт была бы повышением прав.
    static get SELF_EDITABLE_FIELDS() {
        return ['name', 'surname', 'bdate', 'country', 'city', 'sex', 'phone', 'certificate_header_text'];
    }

    static async updateUser(userData, requesterId) {
        const user = await UserModel.getUserById(requesterId);
        if (!user) {
            throw new Error('User not found');
        }

        UserService.SELF_EDITABLE_FIELDS.forEach(key => {
            if (userData[key] !== undefined) {
                user.f[key] = userData[key];
            }
        });

        // Налоговые настройки («Профиль» → «Налоги») — подставляются в новые
        // отчёты о продажах. У менеджера галереи налоги задаёт галерея.
        if (userData.tax_pct !== undefined || userData.tax_base !== undefined) {
            if (user.f.role === ROLES.MANAGER && user.f.managed_by_gallery_id) {
                throw Object.assign(new Error('Налоги задаёт галерея'), { statusCode: 403 });
            }
            if (user.f.role === ROLES.COLLECTOR) {
                throw Object.assign(new Error('Налоги недоступны для коллекционера'), { statusCode: 403 });
            }
            if (userData.tax_pct !== undefined) user.f.tax_pct = normalizeTaxPct(userData.tax_pct);
            if (userData.tax_base !== undefined) user.f.tax_base = normalizeTaxBase(userData.tax_base);
            if (user.f.tax_pct !== null && user.f.tax_pct !== undefined && !user.f.tax_base) user.f.tax_base = 'sale';
        }

        await user.save();
        return user;
    }
}