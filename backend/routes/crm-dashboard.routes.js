'use strict';

const express = require('express');
const CrmDashboardService = require('../services/crm-dashboard.service');
const createController = require('../controllers/crm-dashboard.controller');
const { createErpAuthMiddleware } = require('../middlewares/erp-auth.middleware');
const { createCrmPermissionMiddleware, CRM_PERMISSIONS } = require('../middlewares/crm-auth.middleware');

module.exports = function createCrmDashboardRoutes(db) {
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
      message: 'El dashboard del CRM requiere una conexión MySQL',
      statusCode: 503,
    }));
  }

  const service = new CrmDashboardService(db);
  const controller = createController(service);
  const requireCrm = createCrmPermissionMiddleware(db);

  router.use(createErpAuthMiddleware(db));
  router.get(
    '/',
    requireCrm(CRM_PERMISSIONS.REPORTS_OWN, CRM_PERMISSIONS.REPORTS_ALL),
    controller.getDashboard,
  );
  return router;
};
