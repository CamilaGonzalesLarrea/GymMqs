'use strict';

const { HttpError, BadRequestException } = require('../middlewares/errors');

function positiveId(value, label) {
  const raw = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : typeof value === 'string' ? value : '';
  if (!/^[1-9]\d*$/.test(raw)) throw new BadRequestException(`${label} debe ser un entero positivo`);
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id <= 0 || id > 2147483647) throw new BadRequestException(`${label} esta fuera de rango`);
  return id;
}

function actor(req) {
  if (!req.auth || req.auth.verified !== true) throw new HttpError(401, 'Debes iniciar sesion');
  return positiveId(req.auth.id_user, 'El usuario autenticado');
}

module.exports = (service) => ({
  getOptions: async (req, res) => res.json(await service.getOptions()),
  list: async (req, res) => res.json(await service.list(req.query)),
  getById: async (req, res) => res.json(await service.getById(req.params.id)),
  create: async (req, res) => res.status(201).json(await service.create(req.body, actor(req))),
  update: async (req, res) => res.json(await service.update(req.params.id, req.body, actor(req))),
  history: async (req, res) => res.json(await service.history(req.params.id)),
  customerMatches: async (req, res) => res.json(await service.customerMatches(req.params.id)),
  convert: async (req, res) => res.status(200).json(await service.convert(req.params.id, req.body, actor(req))),
});
