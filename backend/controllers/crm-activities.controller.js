'use strict';

const { HttpError, BadRequestException } = require('../middlewares/errors');

function positiveId(value, label) {
  const raw = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : typeof value === 'string' ? value : '';
  if (!/^[1-9]\d*$/.test(raw)) throw new BadRequestException(`${label} debe ser un entero positivo`);
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id > 2147483647) throw new BadRequestException(`${label} esta fuera de rango`);
  return id;
}

function actor(req) {
  if (!req.auth || req.auth.verified !== true) throw new HttpError(401, 'Debes iniciar sesion');
  return positiveId(req.auth.id_user, 'El usuario autenticado');
}

module.exports = (service) => ({
  getOptions: async (req, res) => res.json(await service.getOptions()),
  list: async (req, res) => res.json(await service.list(req.query)),
  reminders: async (req, res) => res.json(await service.reminders()),
  getById: async (req, res) => res.json(await service.getById(req.params.id)),
  create: async (req, res) => res.status(201).json(await service.create(req.body, actor(req))),
  update: async (req, res) => res.json(await service.update(req.params.id, req.body, actor(req))),
  complete: async (req, res) => res.json(await service.complete(req.params.id, req.body, actor(req))),
  reschedule: async (req, res) => res.json(await service.reschedule(req.params.id, req.body, actor(req))),
  cancel: async (req, res) => res.json(await service.cancel(req.params.id, req.body, actor(req))),
  followUp: async (req, res) => res.status(201).json(await service.followUp(req.params.id, req.body, actor(req))),
  history: async (req, res) => res.json(await service.history(req.params.id)),
  forProspect: async (req, res) => res.json(await service.forProspect(req.params.id)),
  forOpportunity: async (req, res) => res.json(await service.forOpportunity(req.params.id)),
  forCustomer: async (req, res) => res.json(await service.forCustomer(req.params.id)),
});
