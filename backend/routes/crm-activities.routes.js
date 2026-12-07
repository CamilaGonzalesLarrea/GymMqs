'use strict';

const express = require('express');
const CrmActivitiesService = require('../services/crm-activities.service');
const createController = require('../controllers/crm-activities.controller');
const { createErpAuthMiddleware } = require('../middlewares/erp-auth.middleware');
const { createCrmPermissionMiddleware, CRM_PERMISSIONS } = require('../middlewares/crm-auth.middleware');

function requireJson(req, res, next) {
  const media = typeof req.headers['content-type'] === 'string'
    ? req.headers['content-type'].split(';', 1)[0].trim().toLowerCase()
    : '';
  if (media !== 'application/json') return res.status(415).json({ message: 'Debes enviar Content-Type: application/json', statusCode: 415 });
  return next();
}

module.exports = function createCrmActivitiesRoutes(db) {
  const router = express.Router();
  router.use((req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    res.set('Pragma', 'no-cache');
    res.set('X-Content-Type-Options', 'nosniff');
    res.vary('Authorization');
    next();
  });
  if (!db || typeof db.query !== 'function' || typeof db.getConnection !== 'function') {
    return router.use((req, res) => res.status(503).json({ message: 'El modulo de actividades requiere una conexion MySQL transaccional', statusCode: 503 }));
  }
  const service = new CrmActivitiesService(db);
  const controller = createController(service);
  const requireCrm = createCrmPermissionMiddleware(db);
  router.use(createErpAuthMiddleware(db));

  router.get('/options', requireCrm(CRM_PERMISSIONS.ACTIVITIES_READ), controller.getOptions);
  router.get('/reminders', requireCrm(CRM_PERMISSIONS.ACTIVITIES_READ), controller.reminders);
  router.get('/prospect/:id', requireCrm(CRM_PERMISSIONS.ACTIVITIES_READ), controller.forProspect);
  router.get('/opportunity/:id', requireCrm(CRM_PERMISSIONS.ACTIVITIES_READ), controller.forOpportunity);
  router.get('/customer/:id', requireCrm(CRM_PERMISSIONS.ACTIVITIES_READ), controller.forCustomer);
  router.get('/', requireCrm(CRM_PERMISSIONS.ACTIVITIES_READ), controller.list);
  router.post('/', requireJson, requireCrm(CRM_PERMISSIONS.ACTIVITIES_WRITE), controller.create);
  router.get('/:id/history', requireCrm(CRM_PERMISSIONS.ACTIVITIES_READ), controller.history);
  router.post('/:id/complete', requireJson, requireCrm(CRM_PERMISSIONS.ACTIVITIES_WRITE), controller.complete);
  router.post('/:id/reschedule', requireJson, requireCrm(CRM_PERMISSIONS.ACTIVITIES_WRITE), controller.reschedule);
  router.post('/:id/cancel', requireJson, requireCrm(CRM_PERMISSIONS.ACTIVITIES_WRITE), controller.cancel);
  router.post('/:id/follow-up', requireJson, requireCrm(CRM_PERMISSIONS.ACTIVITIES_WRITE), controller.followUp);
  router.patch('/:id', requireJson, requireCrm(CRM_PERMISSIONS.ACTIVITIES_WRITE), controller.update);
  router.get('/:id', requireCrm(CRM_PERMISSIONS.ACTIVITIES_READ), controller.getById);
  return router;
};
