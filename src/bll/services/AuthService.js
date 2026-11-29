import UserModel from '../models/UserModel.js'
import SessionModel from '../models/SessionModel.js';
import QuotaService from './QuotaService.js';
import SettingService from './SettingService.js';
import { getRandomInt, validateEmail } from '../utils/helpers.js'
import Mailer from '../utils/Mailer.js'
import bcrypt from 'bcrypt';
import crypto from 'crypto';
import { ROLES } from '../utils/const.js'

export default class AuthService {
  /**
   * Авторизация по email и паролю в админ панель
   *
   * @param {string} email - login
   * @param {string} password - password
   * @param {string} ip - см schema в UserModel
   * @param {string} user_agent - см schema в UserModel
   * @return { User, Session } user, session  - UserModel и Session
   * @static
  */
  static async loginByPassword(email, password, ip, user_agent) {
    email = email?.toLowerCase();
    let user = await UserModel.getUserByEmail(email);

    if (!user) throw new Error('email is invalid');
    if (user.f.active === false) throw new Error('user is blocked');

    if (!user.f.password) throw new Error('password is null');
    if (!bcrypt.compareSync(password, user.f.password)) throw new Error('password is invalid');

    const session = new SessionModel({
      user_id: user.f.id,
      ip,
      user_agent
    });
    await session.generateToken();
    await session.save();

    return {
      session,
      user
    }
  } 

  /**
   * Регистрация нового пользователя с автоматическим входом
   *
   * @param {object} userData - {name, surname, email, password}
   * @param {string} ip - см schema в UserModel
   * @param {string} user_agent - см schema в UserModel
   * @return { User, Session } user, session
   * @static
  */
  static async register(userData, ip, user_agent) {
    // «Настройки сайта» → «Регистрация»: open — все; invite — только по
    // пригласительной ссылке галереи; closed — новые аккаунты не создаются
    const reg = await SettingService.get('registration');
    if (reg.mode === 'invite') throw new Error('Регистрация только по приглашению галереи. Попросите у галереи пригласительную ссылку.');
    if (reg.mode === 'closed') throw new Error('Регистрация новых аккаунтов временно закрыта.');

    const email = userData.email?.toLowerCase();

    if (!email || !validateEmail(email)) throw new Error('email is invalid');
    if (!userData.password || userData.password.length < 6) throw new Error('password must be at least 6 characters');

    const existingUser = await UserModel.getUserByEmail(email);
    if (existingUser) throw new Error('email is already registered');

    // Публичная само-регистрация: роль — только из списка, разрешённого
    // супер-админом в «Настройках сайта» (artist и/или manager, см.
    // SELF_REGISTER_ROLES); всё прочее (в том числе role: "super_admin") —
    // игнорируется, по умолчанию artist. Без владеющей Галереи — такой
    // пользователь управляется напрямую Super Admin'ом.
    const allowedRoles = reg.roles?.length ? reg.roles : [ROLES.ARTIST];
    const role = allowedRoles.includes(userData.role) ? userData.role : allowedRoles[0];
    const user = new UserModel({
      name: userData.name,
      surname: userData.surname,
      email,
      password: userData.password,
      role,
      managed_by_gallery_id: null
    });
    await user.save();

    const session = new SessionModel({
      user_id: user.f.id,
      ip,
      user_agent
    });
    await session.generateToken();
    await session.save();

    return {
      session,
      user
    }
  }

  /**
   * Регистрация по пригласительной ссылке галереи — отдельная для
   * менеджеров и для художников (роль берётся из того, какой токен
   * совпал, см. UserModel.getGalleryByInviteToken), а не из userData,
   * по той же причине, что и в обычной register(). Учитывает купленную
   * галереей квоту (см. QuotaService) — превышение блокирует регистрацию.
   *
   * @param {string} inviteToken
   * @param {object} userData - {name, surname, email, password}
   * @param {string} ip
   * @param {string} user_agent
   * @return { User, Session } user, session
   * @static
  */
  static async registerViaInvite(inviteToken, userData, ip, user_agent) {
    const reg = await SettingService.get('registration');
    if (reg.mode === 'closed') throw new Error('Регистрация новых аккаунтов временно закрыта.');
    if (!inviteToken) throw new Error('invite token is required');

    const email = userData.email?.toLowerCase();
    if (!email || !validateEmail(email)) throw new Error('email is invalid');
    if (!userData.password || userData.password.length < 6) throw new Error('password must be at least 6 characters');

    const invite = await UserModel.getGalleryByInviteToken(inviteToken);
    if (!invite) throw new Error('invite link is invalid');

    const existingUser = await UserModel.getUserByEmail(email);
    if (existingUser) throw new Error('email is already registered');

    const role = invite.role === 'manager' ? ROLES.MANAGER : ROLES.ARTIST;
    if (role === ROLES.MANAGER) {
      await QuotaService.assertCanAddManager(invite.gallery.f.id);
    } else {
      await QuotaService.assertCanAddArtistCabinet(invite.gallery.f.id);
    }

    const user = new UserModel({
      name: userData.name,
      surname: userData.surname,
      email,
      password: userData.password,
      role,
      managed_by_gallery_id: invite.gallery.f.id
    });
    await user.save();

    const session = new SessionModel({
      user_id: user.f.id,
      ip,
      user_agent
    });
    await session.generateToken();
    await session.save();

    return {
      session,
      user
    }
  }

  /**
   * Предпросмотр пригласительной ссылки до регистрации — чтобы страница
   * регистрации могла показать "Вы регистрируетесь как Менеджер галереи
   * X", не спрашивая роль у самого регистрирующегося.
   *
   * @param {string} inviteToken
   * @return {{ role: 'manager'|'artist', galleryName: string }}
   * @static
  */
  static async getInvitePreview(inviteToken) {
    const invite = await UserModel.getGalleryByInviteToken(inviteToken);
    if (!invite) throw new Error('invite link is invalid');

    return {
      role: invite.role,
      galleryName: [invite.gallery.f.name, invite.gallery.f.surname].filter(Boolean).join(' ') || invite.gallery.f.email,
    };
  }

  /**
   * Запросить восстановление пароля — генерирует токен и отправляет письмо со ссылкой
   * Ответ одинаковый независимо от того, существует ли email — чтобы не раскрывать базу пользователей
   *
   * @param {string} email
   * @return {object} { success, message }
   * @static
  */
  static async requestPasswordReset(email) {
    email = email?.toLowerCase();
    if (!email || !validateEmail(email)) throw new Error('email is invalid');

    const user = await UserModel.getUserByEmail(email);

    if (user) {
      const token = crypto.randomBytes(32).toString('hex');
      const expires = new Date(Date.now() + 60 * 60 * 1000); // 1 час

      user.f.reset_token = token;
      user.f.reset_token_expires = expires;
      await user.save();

      const resetLink = `${process.env.FRONTEND_URL}/auth?token=${token}`;
      await Mailer.sendPasswordReset(email, resetLink);
    }

    return { success: true, message: 'Если такой email зарегистрирован, на него отправлена ссылка для восстановления' };
  }

  /**
   * Установить новый пароль по токену восстановления
   *
   * @param {string} token
   * @param {string} password - новый пароль
   * @return {object} { success, message }
   * @static
  */
  static async resetPassword(token, password) {
    if (!token) throw new Error('token is required');
    if (!password || password.length < 6) throw new Error('password must be at least 6 characters');

    const user = await UserModel.getUserByResetToken(token);
    if (!user) throw new Error('invalid or expired token');

    if (!user.f.reset_token_expires || new Date(user.f.reset_token_expires) < new Date()) {
      throw new Error('invalid or expired token');
    }

    user.f.password = password;
    user.f.reset_token = null;
    user.f.reset_token_expires = null;
    await user.save();

    return { success: true, message: 'Password updated successfully' };
  }

  /**
   * Сменить пароль авторизованного пользователя — требует текущий пароль
   *
   * @param {string} userId
   * @param {string} currentPassword
   * @param {string} newPassword
   * @return {object} { success, message }
   * @static
  */
  static async changePassword(userId, currentPassword, newPassword) {
    if (!newPassword || newPassword.length < 6) throw new Error('password must be at least 6 characters');

    const user = await UserModel.getUserById(userId);
    if (!user) throw new Error('User not found');

    if (!user.f.password) throw new Error('password is null');
    if (!bcrypt.compareSync(currentPassword || '', user.f.password)) throw new Error('password is invalid');

    user.f.password = newPassword;
    await user.save();

    return { success: true, message: 'Password updated successfully' };
  }

  /**
   * Получить список активных сессий пользователя
   *
   * @param {string} userId
   * @return {SessionModel[]} sessions
   * @static
  */
  static async getSessions(userId) {
    const sessions = await SessionModel.getSessionsByUserId(userId);
    // Входы администратора/галереи «под пользователем» (impersonated_by) —
    // служебные: клиенту в «Активных сессиях» не показываем, чтобы не
    // возникало вопросов. Они видны в журнале аудита администратора.
    return sessions.filter(s => !s.f.impersonated_by);
  }

  /**
   * Завершить одну сессию пользователя (выйти на конкретном устройстве)
   *
   * @param {string} userId
   * @param {string} token - токен завершаемой сессии
   * @return {object} { success, message }
   * @static
  */
  static async revokeSession(userId, token) {
    if (!token) throw new Error('token is required');

    const session = await SessionModel.getSessionByUserIdAndToken(userId, token);
    // служебный вход администратора клиенту не виден — и завершить его нельзя
    if (!session || session.f.impersonated_by) throw new Error('Session not found');

    await session.delete();
    return { success: true, message: 'Session revoked' };
  }

  /**
   * Завершить все сессии пользователя, кроме текущей
   *
   * @param {string} userId
   * @param {string} currentToken - токен сессии, которую нужно оставить
   * @return {object} { success, revoked }
   * @static
  */
  static async revokeOtherSessions(userId, currentToken) {
    const sessions = await SessionModel.getSessionsByUserId(userId);
    let revoked = 0;

    for (const session of sessions) {
      // служебные входы администратора («под пользователем») не трогаем —
      // клиент их не видит
      if (session.f.token !== currentToken && !session.f.impersonated_by) {
        await session.delete();
        revoked++;
      }
    }

    return { success: true, revoked };
  }

  /**
   *  Получить пользователя по сессии. Заблокированный пользователь (active
   *  === false) считается неавторизованным — все его существующие токены
   *  сразу перестают работать без отдельного отзыва каждого из них.
   *
   * @param {string} token - см schema в SessionModel
   * @param {string} ip - см schema в UserModel
   * @param {string} user_agent - см schema в UserModel
   * @return {{ user: UserModel, impersonatedBy: string|null }|null}
   * @static
  */
  static async loginByToken(token, ip, user_agent, fcm_token, { touch = true } = {}) {
    const session = await SessionModel.getSessionByToken(token);
    if (!session) return null;
    // touch: false — частые служебные запросы (проверка версий /sync/state)
    // не обновляют сессию: без записи в базу на каждый запрос. «Последняя
    // активность» в сессиях обновляется обычными запросами.
    if (touch) {
      session.f.ip = ip;
      session.f.fcm_token = fcm_token;
      session.f.user_agent = user_agent;
      session.f.utime = new Date();
      await session.save();
    }

    const user = await UserModel.getUserById(session.f.user_id);
    if (!user || user.f.active === false) return null;

    return { user, impersonatedBy: session.f.impersonated_by || null };
  }
}