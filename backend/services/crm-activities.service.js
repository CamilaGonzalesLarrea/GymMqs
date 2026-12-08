'use strict';

const { BadRequestException, HttpError, NotFoundException } = require('../middlewares/errors');
const { CRM_PERMISSIONS } = require('../middlewares/crm-auth.middleware');
const {
  inTransaction,
  releaseConnection,
  withAdvisoryLocks,
} = require('./crm-contact-identity');

const MAX_ID = 2147483647;
const TYPES = new Set(['CALL', 'VISIT', 'MESSAGE', 'TASK', 'WHATSAPP', 'EMAIL', 'GYM_VISIT', 'FOLLOW_UP', 'OTHER']);
const STATUS = new Set(['PENDING', 'COMPLETED', 'CANCELLED']);
const RESULTS = new Set(['INTERESTED', 'REQUESTS_INFORMATION', 'VISIT_COMPLETED', 'NO_RESPONSE', 'NOT_CONTINUE', 'ENROLLMENT_PENDING', 'OTHER']);

function positiveId(value, label) {
  const raw = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : typeof value === 'string' ? value : '';
  if (!/^[1-9]\d*$/.test(raw)) throw new BadRequestException(`${label} debe ser un entero positivo`);
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id > MAX_ID) throw new BadRequestException(`${label} esta fuera de rango`);
  return id;
}

function text(value, label, max, required = false) {
  if (value === undefined || value === null) {
    if (required) throw new BadRequestException(`${label} es obligatorio`);
    return null;
  }
  if (typeof value !== 'string') throw new BadRequestException(`${label} debe ser texto válido`);
  const clean = value.replace(/[\t\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (required && !clean) throw new BadRequestException(`${label} es obligatorio`);
  if (clean.length > max) throw new BadRequestException(`${label} no puede superar ${max} caracteres`);
  return clean || null;
}

function onlyFields(body, allowed) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BadRequestException('El cuerpo de la solicitud no es válido');
  for (const key of Object.keys(body)) if (!allowed.includes(key)) throw new BadRequestException(`Campo no permitido: ${key}`);
}

function boliviaNowParts() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/La_Paz',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.filter((p) => p.type !== 'literal').map((p) => [p.type, p.value]));
  return `${values.year}-${values.month}-${values.day} ${values.hour}:${values.minute}:${values.second}`;
}

function boliviaPartsAt(timestamp) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/La_Paz',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(timestamp));
  const values = Object.fromEntries(parts.filter((p) => p.type !== 'literal').map((p) => [p.type, p.value]));
  return `${values.year}-${values.month}-${values.day} ${values.hour}:${values.minute}:${values.second}`;
}

function boliviaTomorrowStart(now) {
  const [year, month, day] = now.slice(0, 10).split('-').map(Number);
  const tomorrow = new Date(Date.UTC(year, month - 1, day + 1));
  return `${tomorrow.toISOString().slice(0, 10)} 00:00:00`;
}

function parseBoliviaDate(value, label) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}([T ])\d{2}:\d{2}$/.test(value)) {
    throw new BadRequestException(`${label} debe usar una fecha y hora válidas`);
  }
  const normalized = value.replace('T', ' ');
  const [date, time] = normalized.split(' ');
  const [y, m, d] = date.split('-').map(Number);
  const [hour, minute] = time.split(':').map(Number);
  const localDate = new Date(Date.UTC(y, m - 1, d));
  if (
    y < 1000 ||
    y > 9999 ||
    localDate.getUTCFullYear() !== y ||
    localDate.getUTCMonth() !== m - 1 ||
    localDate.getUTCDate() !== d ||
    hour > 23 ||
    minute > 59
  ) {
    throw new BadRequestException(`${label} debe usar una fecha y hora válidas`);
  }
  const utcTimestamp = Date.UTC(y, m - 1, d, hour + 4, minute, 0);
  if (boliviaPartsAt(utcTimestamp) !== `${date} ${time}:00`) {
    throw new BadRequestException(`${label} debe usar una fecha y hora válidas`);
  }
  return `${date} ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00`;
}

function isPast(value) {
  return value < boliviaNowParts();
}

function addDisplayStatus(rows) {
  const now = boliviaNowParts();
  return rows.map((row) => ({
    ...row,
    display_status: row.status === 'PENDING' && row.scheduled_at < now ? 'OVERDUE' : row.status,
  }));
}

class CrmActivitiesService {
  constructor(db) {
    if (!db || typeof db.query !== 'function' || typeof db.getConnection !== 'function') throw new TypeError('Se requiere una conexion MySQL transaccional');
    this.db = db;
  }

  async hasPermission(actorId, code) {
    const [rows] = await this.db.query(`
      SELECT 1 FROM users u
      JOIN roles r ON r.id_role = u.id_role
      JOIN erp_role_permissions rp ON rp.id_role = r.id_role
      JOIN erp_permissions p ON p.permission_code = rp.permission_code
      WHERE u.id_user = ? AND u.status = 'ACTIVE' AND r.status = 'ACTIVE'
        AND p.permission_code = ? AND p.module_name = 'CRM' LIMIT 1
    `, [actorId, code]);
    return rows.length === 1;
  }

  async getOptions() {
    const [prospects] = await this.db.query(`
      SELECT prospect_id, first_name, last_name, CONCAT(first_name, ' ', last_name) AS prospect_name
      FROM crm_prospects WHERE status <> 'DISCARDED' ORDER BY last_name, first_name
    `);
    const [opportunities] = await this.db.query(`
      SELECT o.opportunity_id, o.prospect_id, o.stage, CONCAT(p.first_name, ' ', p.last_name) AS prospect_name
      FROM crm_opportunities o JOIN crm_prospects p ON p.prospect_id = o.prospect_id
      WHERE o.stage <> 'LOST' AND p.status <> 'DISCARDED' ORDER BY o.opportunity_id DESC
    `);
    const [users] = await this.db.query(`
      SELECT DISTINCT u.id_user, u.username
      FROM users u JOIN roles r ON r.id_role = u.id_role
      JOIN erp_role_permissions rp ON rp.id_role = r.id_role
      JOIN erp_permissions p ON p.permission_code = rp.permission_code
      WHERE u.status = 'ACTIVE' AND r.status = 'ACTIVE'
        AND p.module_name = 'CRM' AND p.permission_code IN ('CRM_ACTIVITIES_WRITE', 'CRM_PROSPECTS_WRITE')
      ORDER BY u.username
    `);
    return {
      prospects,
      opportunities,
      responsible_users: users,
      types: [
        ['CALL', 'Llamada telefónica'], ['WHATSAPP', 'Mensaje de WhatsApp'], ['EMAIL', 'Correo electrónico'],
        ['GYM_VISIT', 'Visita al gimnasio'], ['FOLLOW_UP', 'Seguimiento comercial'], ['OTHER', 'Otra actividad'],
      ].map(([value, label]) => ({ value, label })),
      results: [
        ['INTERESTED', 'Interesado'], ['REQUESTS_INFORMATION', 'Solicita más información'], ['VISIT_COMPLETED', 'Visita realizada'],
        ['NO_RESPONSE', 'No responde'], ['NOT_CONTINUE', 'No continúa'], ['ENROLLMENT_PENDING', 'Inscripción en trámite'], ['OTHER', 'Otro'],
      ].map(([value, label]) => ({ value, label })),
    };
  }

  async validateRelations(prospectId, opportunityId, userId, executor = this.db) {
    const [prospects] = await executor.query(`SELECT prospect_id, status FROM crm_prospects WHERE prospect_id = ? LIMIT 1${executor === this.db ? '' : ' FOR UPDATE'}`, [prospectId]);
    if (!prospects.length) throw new BadRequestException('El prospecto seleccionado no existe');
    if (prospects[0].status === 'DISCARDED') throw new BadRequestException('No puedes programar una actividad para un prospecto descartado');
    if (opportunityId) {
      const [opportunities] = await executor.query(`
        SELECT opportunity_id, stage FROM crm_opportunities
        WHERE opportunity_id = ? AND prospect_id = ? LIMIT 1${executor === this.db ? '' : ' FOR UPDATE'}
      `, [opportunityId, prospectId]);
      if (!opportunities.length) throw new BadRequestException('La oportunidad seleccionada no pertenece al prospecto');
      if (opportunities[0].stage === 'LOST') throw new BadRequestException('No se pueden programar actividades en una oportunidad perdida');
    }
    const [users] = await executor.query(`
      SELECT 1 FROM users u JOIN roles r ON r.id_role = u.id_role
      JOIN erp_role_permissions rp ON rp.id_role = r.id_role
      JOIN erp_permissions p ON p.permission_code = rp.permission_code
      WHERE u.id_user = ? AND u.status = 'ACTIVE' AND r.status = 'ACTIVE'
        AND p.module_name = 'CRM' AND p.permission_code = 'CRM_ACTIVITIES_WRITE' LIMIT 1
    `, [userId]);
    if (!users.length) throw new BadRequestException('El responsable no existe, está inactivo o no tiene permisos');
  }

  async list(query = {}) {
    const page = positiveId(query.page || 1, 'La página');
    const limit = positiveId(query.limit || 15, 'El límite');
    if (limit > 100) throw new BadRequestException('El límite no puede superar 100');
    const conditions = [];
    const params = [];
    if (query.search) {
      const term = `%${text(query.search, 'La búsqueda', 100)}%`;
      conditions.push('(p.first_name LIKE ? OR p.last_name LIKE ? OR a.subject LIKE ?)');
      params.push(term, term, term);
    }
    if (query.assigned_user_id) { conditions.push('a.assigned_user_id = ?'); params.push(positiveId(query.assigned_user_id, 'El responsable')); }
    if (query.status) {
      if (!['PENDING', 'COMPLETED', 'CANCELLED', 'OVERDUE'].includes(query.status)) throw new BadRequestException('Estado inválido');
      if (query.status === 'OVERDUE') conditions.push("a.status = 'PENDING' AND a.scheduled_at < ?");
      else conditions.push('a.status = ?');
      if (query.status === 'OVERDUE') params.push(boliviaNowParts());
      else params.push(query.status);
    }
    if (query.reminder) {
      const now = boliviaNowParts();
      const tomorrow = boliviaTomorrowStart(now);
      if (query.reminder === 'today') {
        conditions.push("a.status = 'PENDING' AND a.scheduled_at >= ? AND a.scheduled_at < ?");
        params.push(now, tomorrow);
      } else if (query.reminder === 'next24h') {
        conditions.push("a.status = 'PENDING' AND a.scheduled_at >= ? AND a.scheduled_at <= ?");
        params.push(now, boliviaPartsAt(Date.now() + 24 * 60 * 60 * 1000));
      } else if (query.reminder === 'overdue') {
        conditions.push("a.status = 'PENDING' AND a.scheduled_at < ?");
        params.push(now);
      } else {
        throw new BadRequestException('Recordatorio inválido');
      }
    }
    if (query.activity_type) { if (!TYPES.has(query.activity_type)) throw new BadRequestException('Tipo de actividad inválido'); conditions.push('a.activity_type = ?'); params.push(query.activity_type); }
    if (query.from) { parseBoliviaDate(`${query.from}T00:00`, 'La fecha inicial'); conditions.push('a.scheduled_at >= ?'); params.push(`${query.from} 00:00:00`); }
    if (query.to) { parseBoliviaDate(`${query.to}T23:59`, 'La fecha final'); conditions.push('a.scheduled_at <= ?'); params.push(`${query.to} 23:59:59`); }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const offset = (page - 1) * limit;
    const [[countRow]] = await this.db.query(`SELECT COUNT(*) AS total FROM crm_activities a JOIN crm_prospects p ON p.prospect_id = a.prospect_id ${where}`, params);
    const [rows] = await this.db.query(`
      SELECT a.*, CONCAT(p.first_name, ' ', p.last_name) AS prospect_name,
             u.username AS responsible_name, cu.username AS completed_by_name,
             o.stage AS opportunity_stage
      FROM crm_activities a
      JOIN crm_prospects p ON p.prospect_id = a.prospect_id
      JOIN users u ON u.id_user = a.assigned_user_id
      LEFT JOIN users cu ON cu.id_user = a.completed_by
      LEFT JOIN crm_opportunities o ON o.opportunity_id = a.opportunity_id
      ${where}
      ORDER BY (a.status = 'PENDING' AND a.scheduled_at < ?) DESC,
               CASE WHEN a.status = 'PENDING' THEN 0 ELSE 1 END,
               a.scheduled_at ASC, a.activity_id DESC
      LIMIT ? OFFSET ?
    `, [...params, boliviaNowParts(), limit, offset]);
    const now = boliviaNowParts();
    const items = rows.map((row) => ({ ...row, display_status: row.status === 'PENDING' && row.scheduled_at < now ? 'OVERDUE' : row.status }));
    const [summaryRows] = await this.db.query(`
      SELECT status, COUNT(*) total FROM crm_activities GROUP BY status
    `);
    const summary = { PENDING: 0, COMPLETED: 0, CANCELLED: 0, OVERDUE: 0, total: 0 };
    for (const row of summaryRows) summary[row.status] = Number(row.total);
    const [overdueRows] = await this.db.query("SELECT COUNT(*) total FROM crm_activities WHERE status = 'PENDING' AND scheduled_at < ?", [now]);
    summary.OVERDUE = Number(overdueRows[0].total);
    summary.PENDING = Number(summary.PENDING) - summary.OVERDUE;
    summary.total = Number(countRow.total);
    return { items, page, limit, total: summary.total, pages: Math.ceil(summary.total / limit), summary };
  }

  async reminders() {
    const now = boliviaNowParts();
    const tomorrow = boliviaTomorrowStart(now);
    const next24Hours = boliviaPartsAt(Date.now() + 24 * 60 * 60 * 1000);
    const select = `
      SELECT a.activity_id, a.prospect_id, a.opportunity_id, a.subject, a.activity_type,
             a.scheduled_at, a.assigned_user_id, a.status, a.result, a.result_detail, a.notes,
             CONCAT(p.first_name, ' ', p.last_name) AS prospect_name,
             u.username AS responsible_name
      FROM crm_activities a
      JOIN crm_prospects p ON p.prospect_id = a.prospect_id
      JOIN users u ON u.id_user = a.assigned_user_id
      WHERE a.status = 'PENDING' AND
    `;
    const loadGroup = async (condition, params) => {
      const [[count]] = await this.db.query(
        `SELECT COUNT(*) AS total FROM crm_activities a WHERE a.status = 'PENDING' AND ${condition}`,
        params,
      );
      const [items] = await this.db.query(
        `${select} ${condition} ORDER BY a.scheduled_at ASC, a.activity_id ASC LIMIT 8`,
        params,
      );
      return {
        count: Number(count.total),
        items: addDisplayStatus(items),
      };
    };

    const [today, next24h, overdue] = await Promise.all([
      loadGroup('a.scheduled_at >= ? AND a.scheduled_at < ?', [now, tomorrow]),
      loadGroup('a.scheduled_at >= ? AND a.scheduled_at <= ?', [now, next24Hours]),
      loadGroup('a.scheduled_at < ?', [now]),
    ]);
    return { today, next24h, overdue };
  }

  async getById(id, executor = this.db) {
    const [rows] = await executor.query(`
      SELECT a.*, CONCAT(p.first_name, ' ', p.last_name) AS prospect_name,
             u.username AS responsible_name, cu.username AS completed_by_name
      FROM crm_activities a
      JOIN crm_prospects p ON p.prospect_id = a.prospect_id
      JOIN users u ON u.id_user = a.assigned_user_id
      LEFT JOIN users cu ON cu.id_user = a.completed_by
      WHERE a.activity_id = ? LIMIT 1
    `, [positiveId(id, 'La actividad')]);
    if (!rows.length) throw new NotFoundException('Actividad no encontrada');
    return rows[0];
  }

  async assertNoPendingDuplicate(executor, prospectId, activityType, scheduledAt, userId, excludedActivityId = null) {
    const [duplicates] = await executor.query(`
      SELECT activity_id FROM crm_activities
      WHERE prospect_id = ? AND activity_type = ? AND scheduled_at = ?
        AND assigned_user_id = ? AND status = 'PENDING'
        AND (? IS NULL OR activity_id <> ?)
      LIMIT 1
    `, [prospectId, activityType, scheduledAt, userId, excludedActivityId, excludedActivityId]);
    if (duplicates.length) throw new HttpError(409, 'Ya existe una actividad pendiente programada con esos datos');
  }

  async create(body, actorId) {
    if (!await this.hasPermission(actorId, CRM_PERMISSIONS.ACTIVITIES_WRITE)) throw new HttpError(403, 'No tienes permiso para gestionar actividades');
    onlyFields(body, ['prospect_id', 'opportunity_id', 'activity_type', 'subject', 'scheduled_at', 'assigned_user_id', 'notes']);
    const prospectId = positiveId(body.prospect_id, 'El prospecto');
    const opportunityId = body.opportunity_id == null || body.opportunity_id === '' ? null : positiveId(body.opportunity_id, 'La oportunidad');
    const userId = positiveId(body.assigned_user_id, 'El responsable');
    if (!TYPES.has(body.activity_type)) throw new BadRequestException('Tipo de actividad inválido');
    const subject = text(body.subject, 'El asunto', 255, true);
    const scheduledAt = parseBoliviaDate(body.scheduled_at, 'La fecha y hora');
    if (isPast(scheduledAt)) throw new BadRequestException('No puedes programar una actividad con fecha y hora pasadas');
    const notes = text(body.notes, 'Las observaciones', 5000);
    const conn = await this.db.getConnection();
    try {
      return await withAdvisoryLocks(conn, [
        `activity:${prospectId}:${body.activity_type}:${scheduledAt}:${userId}`,
      ], () => inTransaction(conn, async () => {
        await this.validateRelations(prospectId, opportunityId, userId, conn);
        await this.assertNoPendingDuplicate(conn, prospectId, body.activity_type, scheduledAt, userId);
        const [result] = await conn.query(`
          INSERT INTO crm_activities
            (prospect_id, opportunity_id, subject, activity_type, scheduled_at, assigned_user_id, status, notes)
          VALUES (?, ?, ?, ?, ?, ?, 'PENDING', ?)
        `, [prospectId, opportunityId, subject, body.activity_type, scheduledAt, userId, notes]);
        await conn.query(`
          INSERT INTO crm_activity_history
            (activity_id, action_type, new_date, previous_status, new_status,
             previous_assigned_user_id, new_assigned_user_id, new_subject, reason, changed_by)
          VALUES (?, 'CREATED', ?, NULL, 'PENDING', NULL, ?, ?, 'Actividad creada', ?)
        `, [result.insertId, scheduledAt, userId, subject, actorId]);
        return this.getById(result.insertId, conn);
      }));
    } catch (error) {
      throw error;
    } finally {
      releaseConnection(conn);
    }
  }

  async complete(id, body, actorId) {
    if (!await this.hasPermission(actorId, CRM_PERMISSIONS.ACTIVITIES_WRITE)) throw new HttpError(403, 'No tienes permiso para gestionar actividades');
    onlyFields(body, ['result', 'result_detail', 'notes', 'completed_at']);
    if (!RESULTS.has(body.result)) throw new BadRequestException('Resultado inválido');
    const detail = body.result === 'OTHER' ? text(body.result_detail, 'La descripción del resultado', 1000, true) : text(body.result_detail, 'La descripción del resultado', 1000);
    const notes = text(body.notes, 'Las observaciones del contacto', 5000);
    const hasCompletedAt = body.completed_at !== undefined && body.completed_at !== null && body.completed_at !== '';
    const completedAt = hasCompletedAt
      ? parseBoliviaDate(body.completed_at, 'La fecha y hora de realizacion')
      : boliviaNowParts();
    if (completedAt > boliviaNowParts()) throw new BadRequestException('La fecha y hora de realización no puede estar en el futuro');
    const conn = await this.db.getConnection();
    try {
      return await inTransaction(conn, async () => {
        const [rows] = await conn.query('SELECT * FROM crm_activities WHERE activity_id = ? LIMIT 1 FOR UPDATE', [positiveId(id, 'La actividad')]);
        if (!rows.length) throw new NotFoundException('Actividad no encontrada');
        const activity = rows[0];
        if (activity.status !== 'PENDING') throw new HttpError(409, 'Solo se puede completar una actividad pendiente o vencida');
        await conn.query(`
          UPDATE crm_activities
          SET status = 'COMPLETED', result = ?, result_detail = ?, notes = ?, completed_at = ?, completed_by = ?, updated_at = NOW()
          WHERE activity_id = ?
        `, [body.result, detail, notes, completedAt, actorId, activity.activity_id]);
        await conn.query(`
          INSERT INTO crm_activity_history
            (activity_id, action_type, previous_status, new_status, previous_result, new_result, reason, changed_by)
          VALUES (?, 'COMPLETED', 'PENDING', 'COMPLETED', ?, ?, 'Finalización registrada', ?)
        `, [activity.activity_id, activity.result, body.result, actorId]);
        return this.getById(activity.activity_id, conn);
      });
    } catch (error) {
      throw error;
    } finally {
      releaseConnection(conn);
    }
  }

  async reschedule(id, body, actorId) {
    if (!await this.hasPermission(actorId, CRM_PERMISSIONS.ACTIVITIES_WRITE)) throw new HttpError(403, 'No tienes permiso para gestionar actividades');
    onlyFields(body, ['scheduled_at', 'reason']);
    const reason = text(body.reason, 'El motivo', 1000, true);
    const scheduledAt = parseBoliviaDate(body.scheduled_at, 'La nueva fecha y hora');
    if (isPast(scheduledAt)) throw new BadRequestException('No puedes reprogramar una actividad con fecha y hora pasadas');
    const conn = await this.db.getConnection();
    try {
      return await inTransaction(conn, async () => {
        const [rows] = await conn.query('SELECT * FROM crm_activities WHERE activity_id = ? LIMIT 1 FOR UPDATE', [positiveId(id, 'La actividad')]);
        if (!rows.length) throw new NotFoundException('Actividad no encontrada');
        const activity = rows[0];
        if (['COMPLETED', 'CANCELLED'].includes(activity.status)) throw new HttpError(409, 'No se puede reprogramar una actividad completada o cancelada');
        await conn.query("UPDATE crm_activities SET scheduled_at = ?, status = 'PENDING', updated_at = NOW() WHERE activity_id = ?", [scheduledAt, activity.activity_id]);
        await conn.query(`
          INSERT INTO crm_activity_history
            (activity_id, action_type, previous_date, new_date, previous_status, new_status, reason, changed_by)
          VALUES (?, 'RESCHEDULED', ?, ?, 'PENDING', 'PENDING', ?, ?)
        `, [activity.activity_id, activity.scheduled_at, scheduledAt, reason, actorId]);
        return this.getById(activity.activity_id, conn);
      });
    } catch (error) {
      throw error;
    } finally {
      releaseConnection(conn);
    }
  }

  async cancel(id, body, actorId) {
    if (!await this.hasPermission(actorId, CRM_PERMISSIONS.ACTIVITIES_WRITE)) throw new HttpError(403, 'No tienes permiso para gestionar actividades');
    onlyFields(body, ['reason']);
    const reason = text(body.reason, 'El motivo', 1000, true);
    const conn = await this.db.getConnection();
    try {
      return await inTransaction(conn, async () => {
        const [rows] = await conn.query('SELECT * FROM crm_activities WHERE activity_id = ? LIMIT 1 FOR UPDATE', [positiveId(id, 'La actividad')]);
        if (!rows.length) throw new NotFoundException('Actividad no encontrada');
        const activity = rows[0];
        if (['COMPLETED', 'CANCELLED'].includes(activity.status)) throw new HttpError(409, 'No se puede cancelar una actividad completada o cancelada');
        await conn.query("UPDATE crm_activities SET status = 'CANCELLED', cancellation_reason = ?, updated_at = NOW() WHERE activity_id = ?", [reason, activity.activity_id]);
        await conn.query(`
          INSERT INTO crm_activity_history
            (activity_id, action_type, previous_status, new_status, reason, changed_by)
          VALUES (?, 'CANCELLED', 'PENDING', 'CANCELLED', ?, ?)
        `, [activity.activity_id, reason, actorId]);
        return this.getById(activity.activity_id, conn);
      });
    } catch (error) {
      throw error;
    } finally {
      releaseConnection(conn);
    }
  }

  async update(id, body, actorId) {
    if (!await this.hasPermission(actorId, CRM_PERMISSIONS.ACTIVITIES_WRITE)) throw new HttpError(403, 'No tienes permiso para gestionar actividades');
    onlyFields(body, ['activity_type', 'subject', 'scheduled_at', 'assigned_user_id', 'notes', 'opportunity_id']);
    const activityId = positiveId(id, 'La actividad');
    const conn = await this.db.getConnection();
    try {
      return await inTransaction(conn, async () => {
        const [rows] = await conn.query('SELECT * FROM crm_activities WHERE activity_id = ? LIMIT 1 FOR UPDATE', [activityId]);
        if (!rows.length) throw new NotFoundException('Actividad no encontrada');
        const current = rows[0];
        if (current.status !== 'PENDING') throw new HttpError(409, 'Solo se pueden editar actividades pendientes');
        const activityType = body.activity_type !== undefined ? body.activity_type : current.activity_type;
        if (!TYPES.has(activityType)) throw new BadRequestException('Tipo de actividad inválido');
        const subject = body.subject !== undefined ? text(body.subject, 'El asunto', 255, true) : current.subject;
        const scheduledAt = body.scheduled_at !== undefined ? parseBoliviaDate(body.scheduled_at, 'La fecha y hora') : current.scheduled_at;
        if (isPast(scheduledAt)) throw new BadRequestException('No puedes programar una actividad con fecha y hora pasadas');
        const userId = body.assigned_user_id !== undefined ? positiveId(body.assigned_user_id, 'El responsable') : current.assigned_user_id;
        const opportunityId = body.opportunity_id !== undefined
          ? (body.opportunity_id == null || body.opportunity_id === '' ? null : positiveId(body.opportunity_id, 'La oportunidad'))
          : current.opportunity_id;
        const notes = body.notes !== undefined ? text(body.notes, 'Las observaciones', 5000) : current.notes;
        return withAdvisoryLocks(conn, [
          `activity:${current.prospect_id}:${activityType}:${scheduledAt}:${userId}`,
        ], async () => {
          await this.validateRelations(current.prospect_id, opportunityId, userId, conn);
          await this.assertNoPendingDuplicate(conn, current.prospect_id, activityType, scheduledAt, userId, activityId);
          await conn.query(`
            UPDATE crm_activities
            SET activity_type = ?, subject = ?, scheduled_at = ?, assigned_user_id = ?, opportunity_id = ?, notes = ?, updated_at = NOW()
            WHERE activity_id = ?
          `, [activityType, subject, scheduledAt, userId, opportunityId, notes, activityId]);
          await conn.query(`
            INSERT INTO crm_activity_history
              (activity_id, action_type, previous_date, new_date, previous_assigned_user_id, new_assigned_user_id,
               previous_subject, new_subject, reason, changed_by)
            VALUES (?, 'UPDATED', ?, ?, ?, ?, ?, ?, 'Edición de campos permitidos', ?)
          `, [activityId, current.scheduled_at, scheduledAt, current.assigned_user_id, userId, current.subject, subject, actorId]);
          return this.getById(activityId, conn);
        });
      });
    } catch (error) {
      throw error;
    } finally {
      releaseConnection(conn);
    }
  }

  async followUp(id, body, actorId) {
    if (!await this.hasPermission(actorId, CRM_PERMISSIONS.ACTIVITIES_WRITE)) throw new HttpError(403, 'No tienes permiso para gestionar actividades');
    onlyFields(body, ['activity_type', 'subject', 'scheduled_at', 'assigned_user_id', 'notes']);
    const activityId = positiveId(id, 'La actividad');
    const conn = await this.db.getConnection();
    try {
      return await inTransaction(conn, async () => {
        const [rows] = await conn.query('SELECT * FROM crm_activities WHERE activity_id = ? LIMIT 1 FOR UPDATE', [activityId]);
        if (!rows.length) throw new NotFoundException('Actividad no encontrada');
        const previous = rows[0];
        if (previous.status !== 'COMPLETED') throw new HttpError(409, 'Solo se puede crear seguimiento después de completar una actividad');
        if (!TYPES.has(body.activity_type)) throw new BadRequestException('Tipo de actividad inválido');
        const subject = text(body.subject, 'El asunto', 255, true);
        const scheduledAt = parseBoliviaDate(body.scheduled_at, 'La fecha y hora');
        if (isPast(scheduledAt)) throw new BadRequestException('No puedes programar una actividad con fecha y hora pasadas');
        const userId = positiveId(body.assigned_user_id, 'El responsable');
        const notes = text(body.notes, 'Las observaciones', 5000);
        return withAdvisoryLocks(conn, [
          `activity:${previous.prospect_id}:${body.activity_type}:${scheduledAt}:${userId}`,
        ], async () => {
          await this.validateRelations(previous.prospect_id, previous.opportunity_id, userId, conn);
          await this.assertNoPendingDuplicate(conn, previous.prospect_id, body.activity_type, scheduledAt, userId);
          const [result] = await conn.query(`
            INSERT INTO crm_activities
              (prospect_id, opportunity_id, subject, activity_type, scheduled_at, assigned_user_id, status, notes, previous_activity_id)
            VALUES (?, ?, ?, ?, ?, ?, 'PENDING', ?, ?)
          `, [previous.prospect_id, previous.opportunity_id, subject, body.activity_type, scheduledAt, userId, notes, activityId]);
          await conn.query(`
            INSERT INTO crm_activity_history
              (activity_id, action_type, new_date, new_status, new_assigned_user_id, new_subject,
               reason, changed_by, follow_up_activity_id)
            VALUES (?, 'CREATED', ?, 'PENDING', ?, ?, 'Actividad de seguimiento creada', ?, ?)
          `, [result.insertId, scheduledAt, userId, subject, actorId, result.insertId]);
          return this.getById(result.insertId, conn);
        });
      });
    } catch (error) {
      throw error;
    } finally {
      releaseConnection(conn);
    }
  }

  async history(id) {
    positiveId(id, 'La actividad');
    await this.getById(id);
    const [rows] = await this.db.query(`
      SELECT h.*, u.username
      FROM crm_activity_history h JOIN users u ON u.id_user = h.changed_by
      WHERE h.activity_id = ? ORDER BY h.changed_at DESC, h.activity_history_id DESC
    `, [Number(id)]);
    return rows;
  }

  async forProspect(id) {
    const prospectId = positiveId(id, 'El prospecto');
    const [rows] = await this.db.query(`
      SELECT a.*, CONCAT(p.first_name, ' ', p.last_name) AS prospect_name, u.username AS responsible_name
      FROM crm_activities a JOIN crm_prospects p ON p.prospect_id = a.prospect_id
      JOIN users u ON u.id_user = a.assigned_user_id
      WHERE a.prospect_id = ? ORDER BY a.scheduled_at DESC
    `, [prospectId]);
    return addDisplayStatus(rows);
  }

  async forOpportunity(id) {
    const opportunityId = positiveId(id, 'La oportunidad');
    const [rows] = await this.db.query(`
      SELECT a.*, CONCAT(p.first_name, ' ', p.last_name) AS prospect_name, u.username AS responsible_name
      FROM crm_activities a JOIN crm_prospects p ON p.prospect_id = a.prospect_id
      JOIN users u ON u.id_user = a.assigned_user_id
      WHERE a.opportunity_id = ? ORDER BY a.scheduled_at DESC
    `, [opportunityId]);
    return addDisplayStatus(rows);
  }

  async forCustomer(id) {
    const customerId = positiveId(id, 'El cliente');
    const [rows] = await this.db.query(`
      SELECT a.*, CONCAT(p.first_name, ' ', p.last_name) AS prospect_name, u.username AS responsible_name
      FROM crm_prospects p
      JOIN crm_activities a ON a.prospect_id = p.prospect_id
      JOIN users u ON u.id_user = a.assigned_user_id
      WHERE p.customer_id = ? ORDER BY a.scheduled_at DESC
    `, [customerId]);
    return addDisplayStatus(rows);
  }
}

module.exports = CrmActivitiesService;
module.exports.parseBoliviaDate = parseBoliviaDate;
