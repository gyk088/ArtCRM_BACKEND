'use strict'
import FileController from '../../../controllers/file.js'
import auth from '../../../hooks/preHendler.js'; 

export default async function fileRoutes(fastify) {
  fastify.post('/upload', {preHandler: [auth()]}, FileController.upload)
  fastify.get('/storage', {preHandler: [auth()]}, FileController.getStorageInfo)
  // размеры файлов для загрузки на устройство (синхронизация без интернета)
  fastify.post('/sizes', {preHandler: [auth()]}, FileController.offlineSizes)
  fastify.post('/:fileId/copy', {preHandler: [auth()]}, FileController.copyFile)
  fastify.get('/:fileId', FileController.getFile)
  fastify.put('/:fileId', {preHandler: [auth()]}, FileController.updateFile)
  fastify.get('/list', {preHandler: [auth()]}, FileController.getAllByUser)
  fastify.delete('/:fileId', {preHandler: [auth()]}, FileController.deleteFile)
  fastify.post('/folder', {preHandler: [auth()]}, FileController.createFolder)
  fastify.get('/folder', {preHandler: [auth()]}, FileController.getFolders)
  fastify.put('/folder/:folderId', {preHandler: [auth()]}, FileController.updateFolder)
  fastify.get('/folder/:folderId', {preHandler: [auth()]}, FileController.getFilesInFolder)
  fastify.patch('/:fileId/folder', {preHandler: [auth()]}, FileController.moveFileToFolder)
  fastify.delete('/folder/:folderId', {preHandler: [auth()]}, FileController.deleteFolder)
  fastify.patch('/reorder', {preHandler: [auth()]}, FileController.reorderFiles)
  fastify.patch('/folder/reorder', {preHandler: [auth()]}, FileController.reorderFolders)
}