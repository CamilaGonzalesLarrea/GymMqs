'use strict';

const express = require('express');
const CrmProspectsService = require('../services/crm-prospects.service');
const createController = require('../controllers/crm-prospects.controller');
const { createErpAuthMiddleware } = require('../middlewares/erp-auth.middleware');
const { createCrmPermissionMiddleware, CRM_PERMISSIONS } = require('../middlewares/crm-auth.middleware');

function requireJson(req, res, next) {
  const media = typeof req.headers['content-type'] === 'string'
    ? req.headers['content-type'].split(';', 1)[0].trim().toLowerCase()
    : '';
  if (media !== 'application/json') {
    return res.status(415).json({ message: 'Debes enviar Content-Type: application/json', statusCode: 415 });
  }
  return next();
}

module.exports = function createCrmProspectsRoutes(db) {
  const router = express.Router();
  router.use((req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    res.set('Pragma', 'no-cache');
    res.set('X-Content-Type-Options', 'nosniff');
    res.vary('Authorization');
    next();
  });
  if (!db || typeof db.query !== 'function' || typeof db.getConnection !== 'function') {
    return router.use((req, res) => res.status(503).json({
      message: 'El modulo de prospectos requiere una conexion MySQL transaccional',
      statusCode: 503,
    }));
  }
  const service = new CrmProspectsService(db);
  const controller = createController(service);
  const requireCrm = createCrmPermissionMiddleware(db);

  router.use(createErpAuthMiddleware(db));
  router.get('/options', requireCrm(CRM_PERMISSIONS.PROSPECTS_READ), controller.getOptions);
  router.get('/', requireCrm(CRM_PERMISSIONS.PROSPECTS_READ), controller.list);
  router.post('/', requireJson, requireCrm(CRM_PERMISSIONS.PROSPECTS_WRITE), controller.create);
  router.get('/:id/history', requireCrm(CRM_PERMISSIONS.PROSPECTS_READ), controller.history);
  router.get('/:id/customer-matches', requireCrm(CRM_PERMISSIONS.PROSPECTS_READ), controller.customerMatches);
  router.post('/:id/convert', requireJson, requireCrm(CRM_PERMISSIONS.PROSPECTS_CONVERT), controller.convert);
  router.get('/:id', requireCrm(CRM_PERMISSIONS.PROSPECTS_READ), controller.getById);
  router.patch('/:id', requireJson, requireCrm(CRM_PERMISSIONS.PROSPECTS_WRITE), controller.update);
  return router;
};
