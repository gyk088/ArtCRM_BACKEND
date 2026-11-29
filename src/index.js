import Fastify from 'fastify'
import userRoutes from './routes/v1/users/index.js'
import artRoutes from './routes/v1/art/index.js'
import linkRoutes from './routes/v1/link/index.js'
import authRoutes from './routes/v1/auth/index.js' 
import fileRoutes from './routes/v1/file/index.js'
import collectionRoutes from './routes/v1/collection/index.js'
import exhibitionRoutes from './routes/v1/exhibition/index.js'
import contactRoutes from './routes/v1/contact/index.js'
import adminRoutes from './routes/v1/admin/index.js'
import publicPageRoutes from './routes/public/index.js'
import portfolioRoutes from './routes/v1/portfolio/index.js'
import historyRoutes from './routes/v1/history/index.js'
import leadRoutes from './routes/v1/lead/index.js'
import settingRoutes from './routes/v1/setting/index.js'
import syncRoutes from './routes/v1/sync/index.js'
import inventoryRoutes from './routes/v1/inventory/index.js'
import registerMaintenance from './hooks/maintenance.js'
import ChangeLogService from './bll/services/ChangeLogService.js'
import registerOfflineSync from './hooks/offlineSync.js'
import textDocumentRoutes from './routes/v1/textDocument/index.js'
import saleRoutes from './routes/v1/sale/index.js'
import reportRoutes from './routes/v1/report/index.js'
import noteRoutes from './routes/v1/note/index.js'
import taskRoutes from './routes/v1/task/index.js'
import notificationRoutes from './routes/v1/notification/index.js'
import backupRoutes from './routes/v1/backup/index.js'
import BackupService from './bll/services/BackupService.js'
import { BiographyService, CvService } from './bll/services/TextDocumentService.js'
import AuditLogModel from './bll/models/AuditLogModel.js'

import fastifyMultipart from '@fastify/multipart'
import fastifyStatic from '@fastify/static'
import fastifyView from '@fastify/view'
import ejs from 'ejs'
import cors from '@fastify/cors'  // Добавьте импорт
import { PgObject } from 'pgobject'
import { Pool, types as pgTypes } from 'pg'
import dotenv from 'dotenv';
// Нужно для __dirname в ESM
import { fileURLToPath } from 'url'
import path from 'path'
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config();

const fastify = Fastify({
  logger: true,
  // За nginx-реверс-прокси (см. deploy) — иначе request.protocol всегда 'http'
  // и og:url на странице ссылки рендерился бы с неверной схемой.
  trustProxy: true
})

fastify.register(fastifyMultipart, {
  limits: {
    fileSize: 5 * 1024 * 1024 // 5 МБ
  }
})

await fastify.register(cors, {
  origin: true, // Разрешить все источники (для разработки)
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  // имя скачиваемого файла (бекап, отчёт) — чтобы фронтенд мог его прочитать
  // x-maintenance — режим обслуживания (hooks/maintenance.js)
  exposedHeaders: ['Content-Disposition', 'x-maintenance'],
})

// регистрируем static
await fastify.register(fastifyStatic, {
  root: path.join(__dirname, '..', 'files'), // папка со статикой
})

// статика (css/js) для серверно рендерённых публичных страниц — отдельный
// prefix и decorateReply: false, т.к. @fastify/static уже зарегистрирован выше
await fastify.register(fastifyStatic, {
  root: path.join(__dirname, '..', 'public'),
  prefix: '/static/',
  decorateReply: false,
})

// шаблонизатор для серверно рендерённых публичных страниц (см. src/views)
await fastify.register(fastifyView, {
  engine: { ejs },
  root: path.join(__dirname, 'views'),
})

fastify.register(userRoutes, { prefix: '/api/v1/users' })
fastify.register(artRoutes, { prefix: '/api/v1/art' })
fastify.register(linkRoutes, { prefix: '/api/v1/links' })
fastify.register(authRoutes, { prefix: '/api/v1/auth' })
fastify.register(fileRoutes, { prefix: '/api/v1/file' })
fastify.register(collectionRoutes, { prefix: '/api/v1/collections' })
fastify.register(exhibitionRoutes, { prefix: '/api/v1/exhibitions' })
fastify.register(contactRoutes, { prefix: '/api/v1/contacts' })
fastify.register(adminRoutes, { prefix: '/api/v1/admin' })
fastify.register(textDocumentRoutes, { prefix: '/api/v1/bio', service: BiographyService })
fastify.register(textDocumentRoutes, { prefix: '/api/v1/cv', service: CvService })
fastify.register(saleRoutes, { prefix: '/api/v1/sales' })
fastify.register(reportRoutes, { prefix: '/api/v1/reports' })
fastify.register(noteRoutes, { prefix: '/api/v1/notes' })
fastify.register(taskRoutes, { prefix: '/api/v1/tasks' })
fastify.register(notificationRoutes, { prefix: '/api/v1/notifications' })
fastify.register(backupRoutes, { prefix: '/api/v1/backup' })
fastify.register(portfolioRoutes, { prefix: '/api/v1/portfolios' })
fastify.register(historyRoutes, { prefix: '/api/v1/history' })
fastify.register(leadRoutes, { prefix: '/api/v1/leads' })
fastify.register(settingRoutes, { prefix: '/api/v1/settings' })
fastify.register(syncRoutes, { prefix: '/api/v1/sync' })
fastify.register(inventoryRoutes, { prefix: '/api/v1/inventories' })
fastify.register(publicPageRoutes)

// Режим обслуживания («Настройки сайта») — до всех остальных обработчиков
registerMaintenance(fastify)

// Синхронизация изменений, сделанных без интернета (повторы, конфликты) —
// раньше истории изменений: повторно присланное изменение не попадёт в историю дважды
registerOfflineSync(fastify)

// История изменений («кто и когда») — см. ChangeLogService
ChangeLogService.register(fastify)

// Аудит-лог всех мутирующих запросов, сделанных во время имперсонации —
// покрывает "все действия" из ТЗ без необходимости расставлять логирование
// в каждом отдельном контроллере.
fastify.addHook('onResponse', async (request, reply) => {
  if (!request.impersonatedBy) return
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)) return

  try {
    await AuditLogModel.log(request.impersonatedBy, request.user?.f?.id, 'impersonated_action', {
      method: request.method,
      url: request.url,
      statusCode: reply.statusCode
    })
  } catch (e) {
    request.log.error(e, 'Failed to write impersonation audit log')
  }
})

// DATE (oid 1082) по умолчанию парсится node-postgres в JS Date на полночь
// ПО ЛОКАЛЬНОМУ времени сервера — при сериализации в JSON (.toISOString())
// это превращается в UTC и на серверах с положительным смещением (у нас
// UTC+2) съезжает на день назад (2026-06-15 -> "2026-06-14T22:00:00.000Z").
// Отдаём дату как есть, строкой 'YYYY-MM-DD' — без часового пояса вообще,
// что и ожидают все поля-даты в проекте (birthday, start_date, end_date).
pgTypes.setTypeParser(1082, (value) => value);

function connectToDatabase() {
  console.log('Connecting to database...', process.env.DB_USER);
  const client = new Pool({
    user: process.env.DB_USER,
    host: process.env.DB_HOST,
    database: process.env.DB_NAME,
    password: process.env.DB_PASS,
    port: process.env.DB_PORT,
  });
  console.log('Connecting to database...', client);
  PgObject.setClient(client);
  PgObject.setLog(true);
}

// запуск сервера
const start = async () => {
  try {
    connectToDatabase();
    // Бекапы: прерванные рестартом — пометить неудавшимися, просроченные
    // (старше 24 часов) — удалять раз в час
    BackupService.cleanup({ onStart: true });
    setInterval(() => BackupService.cleanup(), 60 * 60 * 1000).unref();
    // FASTIFY_HOST=127.0.0.1 — принимать соединения только от nginx (с этой же
    // машины), а не напрямую из интернета в обход nginx
    await fastify.listen({ port: process.env.FASTIFY_PORT, host: process.env.FASTIFY_HOST || '0.0.0.0' })
    console.log(`Server is running on http://localhost:${process.env.FASTIFY_PORT}`)
  } catch (err) {
    fastify.log.error(err)
    process.exit(1)
  }
}
start()