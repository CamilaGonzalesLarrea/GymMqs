'use strict';

const express = require('express');
const CrmReportsService = require('../services/crm-reports.service');
const createController = require('../controllers/crm-reports.controller');
const { createErpAuthMiddleware } = require('../middlewares/erp-auth.middleware');
const { createCrmPermissionMiddleware, CRM_PERMISSIONS } = require('../middlewares/crm-auth.middleware');

module.exports = function createCrmReportsRoutes(db) {
  const router = express.Router();
  router.use((req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    res.set('Pragma', 'no-cache');
    res.set('X-Content-Type-Options', 'nosniff');
    res.vary('Authorization');
    next();
  });

  if (!db || typeof db.query !== 'function') {
    return router.use((req, res) => res.status(503).json({
      message: 'Los reportes del CRM requieren una conexión MySQL',
      statusCode: 503,
    }));
  }

  const service = new CrmReportsService(db);
  const controller = createController(service);
  const requireCrm = createCrmPermissionMiddleware(db);

  router.use(createErpAuthMiddleware(db));
  router.get(
    '/options',
    requireCrm(CRM_PERMISSIONS.REPORTS_OWN, CRM_PERMISSIONS.REPORTS_ALL),
    controller.options,
  );
  router.get(
    '/:reportType',
    requireCrm(CRM_PERMISSIONS.REPORTS_OWN, CRM_PERMISSIONS.REPORTS_ALL),
    controller.getReport,
  );
  return router;
};
