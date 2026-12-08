'use strict';

const { HttpError } = require('../middlewares/errors');

function actorId(req) {
  const id = req.auth?.id_user;
  if (req.auth?.verified !== true || !Number.isSafeInteger(id) || id <= 0) {
    throw new HttpError(401, 'Debes iniciar sesión nuevamente');
  }
  return id;
}

module.exports = (service) => ({
  options: async (req, res) => res.json(
    await service.getOptions(actorId(req), req.crmAccess?.reportScope),
  ),
  getReport: async (req, res) => res.json(
    await service.getReport(
      req.params.reportType,
      req.query,
      actorId(req),
      req.crmAccess?.reportScope,
    ),
  ),
});
