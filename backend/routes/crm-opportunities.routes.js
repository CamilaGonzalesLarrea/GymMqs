'use strict';

const express = require('express');
const CrmOpportunitiesService = require('../services/crm-opportunities.service');
const createController = require('../controllers/crm-opportunities.controller');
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

module.exports = function createCrmOpportunitiesRoutes(db) {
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
      message: 'El modulo de oportunidades requiere una conexion MySQL transaccional',
      statusCode: 503,
    }));
  }
  const service = new CrmOpportunitiesService(db);
  const controller = createController(service);
  const requireCrm = createCrmPermissionMiddleware(db);
  router.use(createErpAuthMiddleware(db));

  router.get('/options', requireCrm(CRM_PERMISSIONS.OPPORTUNITIES_READ), controller.getOptions);
  router.get('/', requireCrm(CRM_PERMISSIONS.OPPORTUNITIES_READ), controller.list);
  router.post('/', requireJson, requireCrm(CRM_PERMISSIONS.OPPORTUNITIES_WRITE), controller.create);
  router.get('/:id/history', requireCrm(CRM_PERMISSIONS.OPPORTUNITIES_READ), controller.history);
  router.get('/:id/linkable-memberships', requireCrm(CRM_PERMISSIONS.OPPORTUNITIES_READ), controller.linkableMemberships);
  router.patch('/:id/stage', requireJson, requireCrm(CRM_PERMISSIONS.OPPORTUNITIES_WRITE), controller.changeStage);
  router.post('/:id/close-lost', requireJson, requireCrm(CRM_PERMISSIONS.OPPORTUNITIES_WRITE), controller.closeLost);
  router.post('/:id/close-won', requireJson, requireCrm(CRM_PERMISSIONS.OPPORTUNITIES_WRITE), controller.closeWon);
  router.get('/:id', requireCrm(CRM_PERMISSIONS.OPPORTUNITIES_READ), controller.getById);
  router.patch('/:id', requireJson, requireCrm(CRM_PERMISSIONS.OPPORTUNITIES_WRITE), controller.update);
  return router;
};
