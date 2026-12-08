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
  getDashboard: async (req, res) => res.json(
    await service.getDashboard(req.query, actorId(req), req.crmAccess?.reportScope),
  ),
});
