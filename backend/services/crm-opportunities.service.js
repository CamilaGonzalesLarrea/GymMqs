'use strict';

const { BadRequestException, NotFoundException, HttpError } = require('../middlewares/errors');
const {
  inTransaction,
  releaseConnection,
  withAdvisoryLocks,
} = require('./crm-contact-identity');

const MAX_ID = 2147483647;
const STAGES = new Set(['NEW', 'CONTACTED', 'VISIT_SCHEDULED', 'ENROLLMENT_PENDING', 'WON', 'LOST']);
const NEXT_STAGE = {
  NEW: 'CONTACTED',
  CONTACTED: 'VISIT_SCHEDULED',
  VISIT_SCHEDULED: 'ENROLLMENT_PENDING',
};
const STAGE_LABELS = {
  NEW: 'Nuevo',
  CONTACTED: 'Contactado',
  VISIT_SCHEDULED: 'Visita programada',
  ENROLLMENT_PENDING: 'Inscripcion en tramite',
  WON: 'Ganada',
  LOST: 'Perdida',
};

function positiveId(value, label) {
  const raw = typeof value === 'number' && Number.isSafeInteger(value)
    ? String(value)
    : typeof value === 'string' ? value : '';
  if (!/^[1-9]\d*$/.test(raw)) throw new BadRequestException(`${label} debe ser un entero positivo`);
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id > MAX_ID) throw new BadRequestException(`${label} está fuera de rango`);
  return id;
}

function cleanText(value, label, max, required = false) {
  if (value === undefined || value === null) {
    if (required) throw new BadRequestException(`${label} es obligatorio`);
    return null;
  }
  if (typeof value !== 'string') throw new BadRequestException(`${label} debe ser texto válido`);
  const text = value.replace(/[\t\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (required && !text) throw new BadRequestException(`${label} es obligatorio`);
  if (text.length > max) throw new BadRequestException(`${label} no puede superar ${max} caracteres`);
  return text || null;
}

function onlyFields(body, allowed) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new BadRequestException('El cuerpo de la solicitud no es válido');
  }
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) throw new BadRequestException(`Campo no permitido: ${key}`);
  }
}

function boliviaDate() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/La_Paz',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.filter((part) => part.type !== 'literal').map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function effectiveMembershipStatus(membership) {
  if (!membership.membership_status || membership.membership_status !== 'ACTIVE') {
    return membership.membership_status || null;
  }
  const today = boliviaDate();
  const startDate = membership.membership_start_date
    ? String(membership.membership_start_date).slice(0, 10)
    : null;
  const endDate = membership.membership_end_date
    ? String(membership.membership_end_date).slice(0, 10)
    : null;
  if (endDate && endDate < today) return 'EXPIRED';
  if (startDate && startDate > today) return 'SCHEDULED';
  return 'ACTIVE';
}

class CrmOpportunitiesService {
  constructor(db) {
    if (!db || typeof db.query !== 'function' || typeof db.getConnection !== 'function') {
      throw new TypeError('Se requiere una conexion MySQL transaccional');
    }
    this.db = db;
  }

  async hasPermission(actorId, code) {
    const [rows] = await this.db.query(`
      SELECT 1
      FROM users u
      JOIN roles r ON r.id_role = u.id_role
      JOIN erp_role_permissions rp ON rp.id_role = r.id_role
      JOIN erp_permissions p ON p.permission_code = rp.permission_code
      WHERE u.id_user = ? AND u.status = 'ACTIVE' AND r.status = 'ACTIVE'
        AND p.permission_code = ? AND p.module_name = 'CRM'
      LIMIT 1
    `, [actorId, code]);
    return rows.length === 1;
  }

  async audit(executor, actorId, action, recordId, description) {
    await executor.query(`
      INSERT INTO audit_logs
        (id_user, module, action, table_name, record_id, creationDate, description)
      VALUES (?, 'CRM', ?, 'crm_opportunities', ?, UTC_TIMESTAMP(), ?)
    `, [actorId, action, recordId, description]);
  }

  async getOptions() {
    const [prospects] = await this.db.query(`
      SELECT prospect_id, first_name, last_name,
             CONCAT(first_name, ' ', last_name) AS prospect_name
      FROM crm_prospects
      WHERE status <> 'DISCARDED'
      ORDER BY last_name ASC, first_name ASC
    `);
    const [plans] = await this.db.query(`
      SELECT id_plan, plan_name, price, duration_days
      FROM membership_plans
      WHERE status = 'ACTIVE'
      ORDER BY plan_name ASC, id_plan ASC
    `);
    const [users] = await this.db.query(`
      SELECT DISTINCT u.id_user, u.username
      FROM users u
      JOIN roles r ON r.id_role = u.id_role
      JOIN erp_role_permissions rp ON rp.id_role = r.id_role
      JOIN erp_permissions p ON p.permission_code = rp.permission_code
      WHERE u.status = 'ACTIVE' AND r.status = 'ACTIVE'
        AND p.module_name = 'CRM'
        AND p.permission_code = 'CRM_OPPORTUNITIES_WRITE'
      ORDER BY u.username ASC
    `);
    return { prospects, plans, responsible_users: users, stages: Object.entries(STAGE_LABELS).map(([value, label]) => ({ value, label })) };
  }

  async list(query = {}) {
    const page = positiveId(query.page || 1, 'La página');
    const limit = positiveId(query.limit || 15, 'El límite');
    if (limit > 100) throw new BadRequestException('El límite no puede superar 100');
    const conditions = [];
    const params = [];
    if (query.search) {
      const search = cleanText(query.search, 'La búsqueda', 100);
      const term = `%${search}%`;
      conditions.push('(p.first_name LIKE ? OR p.last_name LIKE ?)');
      params.push(term, term);
    }
    if (query.plan_id !== undefined && query.plan_id !== '') {
      conditions.push('o.plan_id = ?');
      params.push(positiveId(query.plan_id, 'El plan'));
    }
    if (query.stage !== undefined && query.stage !== '') {
      if (!STAGES.has(query.stage)) throw new BadRequestException('Etapa inválida');
      conditions.push('o.stage = ?');
      params.push(query.stage);
    }
    if (query.assigned_user_id !== undefined && query.assigned_user_id !== '') {
      conditions.push('o.assigned_user_id = ?');
      params.push(positiveId(query.assigned_user_id, 'El responsable'));
    }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const offset = (page - 1) * limit;
    const [[countRow]] = await this.db.query(`SELECT COUNT(*) AS total FROM crm_opportunities o JOIN crm_prospects p ON p.prospect_id = o.prospect_id ${where}`, params);
    const [stageRows] = await this.db.query(`
      SELECT o.stage, COUNT(*) AS total
      FROM crm_opportunities o
      JOIN crm_prospects p ON p.prospect_id = o.prospect_id
      ${where}
      GROUP BY o.stage
    `, params);
    const [rows] = await this.db.query(`
      SELECT o.opportunity_id, o.prospect_id, o.plan_id, o.assigned_user_id,
             o.stage, o.estimated_amount, o.membership_id, o.notes, o.loss_reason,
             o.created_at, o.updated_at, o.closed_at,
             CONCAT(p.first_name, ' ', p.last_name) AS prospect_name,
             p.first_name, p.last_name, mp.plan_name, u.username AS responsible_name,
             m.status AS membership_status,
             DATE_FORMAT(m.start_date, '%Y-%m-%d') AS membership_start_date,
             DATE_FORMAT(m.end_date, '%Y-%m-%d') AS membership_end_date,
             pay.status AS payment_status,
             CASE WHEN pay.status = 'CANCELLED' THEN 1 ELSE 0 END AS sale_reversed
      FROM crm_opportunities o
      JOIN crm_prospects p ON p.prospect_id = o.prospect_id
      JOIN membership_plans mp ON mp.id_plan = o.plan_id
      LEFT JOIN memberships m ON m.id_membership = o.membership_id
      LEFT JOIN payments pay ON pay.id_membership = m.id_membership
      JOIN users u ON u.id_user = o.assigned_user_id
      ${where}
      ORDER BY o.created_at DESC, o.opportunity_id DESC
      LIMIT ? OFFSET ?
    `, [...params, limit, offset]);
    const summary = { total: Number(countRow.total), NEW: 0, CONTACTED: 0, VISIT_SCHEDULED: 0, ENROLLMENT_PENDING: 0, WON: 0, LOST: 0 };
    for (const row of stageRows) summary[row.stage] = Number(row.total);
    const items = rows.map((row) => ({
      ...row,
      membership_effective_status: effectiveMembershipStatus(row),
    }));
    return { items, page, limit, total: summary.total, pages: Math.ceil(summary.total / limit), summary };
  }

  async getById(id, executor = this.db) {
    const opportunityId = positiveId(id, 'La oportunidad');
    const [rows] = await executor.query(`
      SELECT o.*, CONCAT(p.first_name, ' ', p.last_name) AS prospect_name,
             p.first_name, p.last_name, p.status AS prospect_status, p.customer_id,
             mp.plan_name, mp.price AS plan_price,
             m.status AS membership_status,
             DATE_FORMAT(m.start_date, '%Y-%m-%d') AS membership_start_date,
             DATE_FORMAT(m.end_date, '%Y-%m-%d') AS membership_end_date,
             pay.status AS payment_status,
             CASE WHEN pay.status = 'CANCELLED' THEN 1 ELSE 0 END AS sale_reversed,
             u.username AS responsible_name
      FROM crm_opportunities o
      JOIN crm_prospects p ON p.prospect_id = o.prospect_id
      JOIN membership_plans mp ON mp.id_plan = o.plan_id
      LEFT JOIN memberships m ON m.id_membership = o.membership_id
      LEFT JOIN payments pay ON pay.id_membership = m.id_membership
      JOIN users u ON u.id_user = o.assigned_user_id
      WHERE o.opportunity_id = ?
      LIMIT 1
    `, [opportunityId]);
    if (!rows.length) throw new NotFoundException('Oportunidad no encontrada');
    return {
      ...rows[0],
      membership_effective_status: effectiveMembershipStatus(rows[0]),
    };
  }

  async validateCommercialRelations(prospectId, planId, userId, executor = this.db) {
    const [prospects] = await executor.query(`
      SELECT prospect_id, status FROM crm_prospects WHERE prospect_id = ? LIMIT 1${executor === this.db ? '' : ' FOR UPDATE'}
    `, [prospectId]);
    if (!prospects.length) throw new BadRequestException('El prospecto seleccionado no existe');
    if (prospects[0].status === 'DISCARDED') {
      throw new BadRequestException('No puedes iniciar una oportunidad con un prospecto descartado');
    }
    const [plans] = await executor.query(`
      SELECT id_plan, price FROM membership_plans WHERE id_plan = ? AND status = 'ACTIVE' LIMIT 1
    `, [planId]);
    if (!plans.length) throw new BadRequestException('El plan seleccionado no existe o está inactivo');
    const [users] = await executor.query(`
      SELECT 1
      FROM users u JOIN roles r ON r.id_role = u.id_role
      JOIN erp_role_permissions rp ON rp.id_role = r.id_role
      JOIN erp_permissions p ON p.permission_code = rp.permission_code
      WHERE u.id_user = ? AND u.status = 'ACTIVE' AND r.status = 'ACTIVE'
        AND p.permission_code = 'CRM_OPPORTUNITIES_WRITE'
      LIMIT 1
    `, [userId]);
    if (!users.length) throw new BadRequestException('El responsable no tiene permiso para gestionar oportunidades');
    return plans[0];
  }

  async create(body, actorId) {
    onlyFields(body, ['prospect_id', 'plan_id', 'assigned_user_id', 'estimated_amount', 'notes']);
    const prospectId = positiveId(body.prospect_id, 'El prospecto');
    const planId = positiveId(body.plan_id, 'El plan');
    const userId = positiveId(body.assigned_user_id, 'El responsable');
    const notes = cleanText(body.notes, 'Las observaciones comerciales', 2000);
    const conn = await this.db.getConnection();
    try {
      return await withAdvisoryLocks(conn, [`opportunity:${prospectId}:${planId}`], () =>
        inTransaction(conn, async () => {
          const plan = await this.validateCommercialRelations(prospectId, planId, userId, conn);
          const [duplicates] = await conn.query(`
            SELECT opportunity_id
            FROM crm_opportunities
            WHERE prospect_id = ? AND plan_id = ? AND stage NOT IN ('WON', 'LOST')
            LIMIT 1
          `, [prospectId, planId]);
          if (duplicates.length) throw new BadRequestException('Ya existe una oportunidad abierta para este prospecto y plan');
          const [result] = await conn.query(`
            INSERT INTO crm_opportunities
              (prospect_id, plan_id, assigned_user_id, stage, estimated_amount, notes)
            VALUES (?, ?, ?, 'NEW', ?, ?)
          `, [prospectId, planId, userId, plan.price, notes]);
          await conn.query(`
            INSERT INTO crm_opportunity_history
              (opportunity_id, previous_stage, new_stage, changed_by, changed_at, change_reason)
            VALUES (?, NULL, 'NEW', ?, UTC_TIMESTAMP(), 'Oportunidad registrada')
          `, [result.insertId, actorId]);
          await this.audit(conn, actorId, 'OPPORTUNITY_CREATE', result.insertId,
            `Oportunidad registrada para prospecto #${prospectId}, plan #${planId}`);
          return this.getById(result.insertId, conn);
        }));
    } catch (error) {
      if (error.code === 'ER_DUP_ENTRY') throw new HttpError(409, 'Ya existe una oportunidad compatible registrada');
      throw error;
    } finally {
      releaseConnection(conn);
    }
  }

  async update(id, body, actorId) {
    onlyFields(body, ['assigned_user_id', 'notes']);
    const opportunityId = positiveId(id, 'La oportunidad');
    let userId = null;
    let notes;
    if (Object.prototype.hasOwnProperty.call(body, 'assigned_user_id')) userId = positiveId(body.assigned_user_id, 'El responsable');
    if (Object.prototype.hasOwnProperty.call(body, 'notes')) notes = cleanText(body.notes, 'Las observaciones comerciales', 2000);
    if (userId === null && notes === undefined) throw new BadRequestException('No se proporcionaron cambios');
    if (userId !== null) {
      const [users] = await this.db.query(`
        SELECT 1 FROM users u JOIN roles r ON r.id_role = u.id_role
        JOIN erp_role_permissions rp ON rp.id_role = r.id_role
        JOIN erp_permissions p ON p.permission_code = rp.permission_code
        WHERE u.id_user = ? AND u.status = 'ACTIVE' AND r.status = 'ACTIVE'
          AND p.permission_code = 'CRM_OPPORTUNITIES_WRITE'
        LIMIT 1
      `, [userId]);
      if (!users.length) throw new BadRequestException('El responsable no tiene permiso para gestionar oportunidades');
    }
    const conn = await this.db.getConnection();
    try {
      return await inTransaction(conn, async () => {
        const [rows] = await conn.query('SELECT opportunity_id, stage FROM crm_opportunities WHERE opportunity_id = ? LIMIT 1 FOR UPDATE', [opportunityId]);
        if (!rows.length) throw new NotFoundException('Oportunidad no encontrada');
        if (rows[0].stage === 'WON' || rows[0].stage === 'LOST') throw new BadRequestException('Una oportunidad cerrada no puede modificarse');
        const assignments = [];
        const params = [];
        if (userId !== null) { assignments.push('assigned_user_id = ?'); params.push(userId); }
        if (notes !== undefined) { assignments.push('notes = ?'); params.push(notes); }
        params.push(opportunityId);
        await conn.query(`UPDATE crm_opportunities SET ${assignments.join(', ')} WHERE opportunity_id = ?`, params);
        await this.audit(conn, actorId, 'OPPORTUNITY_UPDATE', opportunityId, 'Actualizacion de responsable u observaciones comerciales');
        return this.getById(opportunityId, conn);
      });
    } catch (error) {
      throw error;
    } finally {
      releaseConnection(conn);
    }
  }

  async changeStage(id, body, actorId) {
    onlyFields(body, ['stage', 'change_reason']);
    const opportunityId = positiveId(id, 'La oportunidad');
    const newStage = body.stage;
    if (!STAGES.has(newStage)) throw new BadRequestException('Etapa inválida');
    if (newStage === 'WON' || newStage === 'LOST') throw new BadRequestException('Usa la acción correspondiente para cerrar la oportunidad');
    const reason = cleanText(body.change_reason, 'La observación del cambio', 1000);
    const conn = await this.db.getConnection();
    try {
      return await inTransaction(conn, async () => {
        const [rows] = await conn.query('SELECT opportunity_id, stage FROM crm_opportunities WHERE opportunity_id = ? LIMIT 1 FOR UPDATE', [opportunityId]);
        if (!rows.length) throw new NotFoundException('Oportunidad no encontrada');
        const previous = rows[0].stage;
        if (previous === 'WON' || previous === 'LOST') throw new BadRequestException('Una oportunidad cerrada no puede cambiar de etapa');
        if (NEXT_STAGE[previous] !== newStage) throw new BadRequestException(`Transición inválida: ${STAGE_LABELS[previous]} solo puede avanzar a ${STAGE_LABELS[NEXT_STAGE[previous]] || 'una etapa permitida'}`);
        await conn.query('UPDATE crm_opportunities SET stage = ?, closed_at = NULL WHERE opportunity_id = ?', [newStage, opportunityId]);
        await conn.query(`
          INSERT INTO crm_opportunity_history
            (opportunity_id, previous_stage, new_stage, changed_by, changed_at, change_reason)
          VALUES (?, ?, ?, ?, UTC_TIMESTAMP(), ?)
        `, [opportunityId, previous, newStage, actorId, reason]);
        await this.audit(conn, actorId, 'OPPORTUNITY_STAGE_CHANGE', opportunityId,
          `Cambio de etapa ${STAGE_LABELS[previous]} a ${STAGE_LABELS[newStage]}`);
        return this.getById(opportunityId, conn);
      });
    } catch (error) {
      throw error;
    } finally {
      releaseConnection(conn);
    }
  }

  async closeLost(id, body, actorId) {
    onlyFields(body, ['loss_reason', 'change_reason']);
    const opportunityId = positiveId(id, 'La oportunidad');
    const lossReason = cleanText(body.loss_reason, 'El motivo de pérdida', 500, true);
    const changeReason = cleanText(body.change_reason, 'La observación del cambio', 1000) || lossReason;
    const conn = await this.db.getConnection();
    try {
      return await inTransaction(conn, async () => {
        const [rows] = await conn.query('SELECT opportunity_id, stage FROM crm_opportunities WHERE opportunity_id = ? LIMIT 1 FOR UPDATE', [opportunityId]);
        if (!rows.length) throw new NotFoundException('Oportunidad no encontrada');
        const previous = rows[0].stage;
        if (previous === 'WON' || previous === 'LOST') throw new BadRequestException('La oportunidad ya se encuentra cerrada');
        await conn.query(`
          UPDATE crm_opportunities SET stage = 'LOST', loss_reason = ?, closed_at = UTC_TIMESTAMP()
          WHERE opportunity_id = ?
        `, [lossReason, opportunityId]);
        await conn.query(`
          INSERT INTO crm_opportunity_history
            (opportunity_id, previous_stage, new_stage, changed_by, changed_at, change_reason)
          VALUES (?, ?, 'LOST', ?, UTC_TIMESTAMP(), ?)
        `, [opportunityId, previous, actorId, changeReason]);
        await this.audit(conn, actorId, 'OPPORTUNITY_CLOSE_LOST', opportunityId,
          `Oportunidad cerrada como perdida: ${lossReason}`);
        return this.getById(opportunityId, conn);
      });
    } catch (error) {
      throw error;
    } finally {
      releaseConnection(conn);
    }
  }

  async getLinkableMemberships(id) {
    const opportunityId = positiveId(id, 'La oportunidad');
    const opportunity = await this.getById(opportunityId);
    if (opportunity.prospect_status === 'DISCARDED') throw new BadRequestException('El prospecto se encuentra descartado');
    if (!opportunity.customer_id) throw new BadRequestException('El prospecto no tiene un cliente asociado');
    const [rows] = await this.db.query(`
      SELECT m.id_membership, m.id_customer, m.id_plan, m.start_date, m.end_date,
             m.applied_price, m.status,
             p.id_payment, p.amount, p.status AS payment_status
      FROM memberships m
      JOIN customers c ON c.id_customer = m.id_customer
      JOIN membership_plans mp ON mp.id_plan = m.id_plan
      LEFT JOIN payments p ON p.id_membership = m.id_membership
      WHERE m.id_customer = ? AND m.id_plan = ?
        AND m.status <> 'CANCELLED'
      ORDER BY m.start_date DESC, m.id_membership DESC
    `, [opportunity.customer_id, opportunity.plan_id]);
    return rows.map((row) => ({
      id_membership: row.id_membership,
      id_customer: row.id_customer,
      id_plan: row.id_plan,
      start_date: row.start_date,
      end_date: row.end_date,
      applied_price: row.applied_price,
      status: row.status,
      payment_status: row.payment_status,
      payment_id: row.id_payment,
    }));
  }

  async closeWon(id, body, actorId) {
    onlyFields(body, ['membership_id', 'change_reason']);
    const opportunityId = positiveId(id, 'La oportunidad');
    const membershipId = positiveId(body.membership_id, 'La membresía');
    const changeReason = cleanText(body.change_reason, 'La observación del cambio', 1000) || 'Cierre ganado con membresía y pago válidos';
    const conn = await this.db.getConnection();
    try {
      return await withAdvisoryLocks(conn, [`membership:${membershipId}`], () =>
        inTransaction(conn, async () => {
          const [opportunities] = await conn.query(`
            SELECT o.*, p.customer_id, p.status AS prospect_status
            FROM crm_opportunities o
            JOIN crm_prospects p ON p.prospect_id = o.prospect_id
            WHERE o.opportunity_id = ? LIMIT 1 FOR UPDATE
          `, [opportunityId]);
          if (!opportunities.length) throw new NotFoundException('Oportunidad no encontrada');
          const opportunity = opportunities[0];
          if (opportunity.stage === 'WON' || opportunity.stage === 'LOST') throw new BadRequestException('La oportunidad ya se encuentra cerrada');
          if (opportunity.stage !== 'ENROLLMENT_PENDING') throw new BadRequestException('La oportunidad debe estar en Inscripción en trámite para cerrarla como ganada');
          if (opportunity.prospect_status === 'DISCARDED') throw new BadRequestException('No se puede cerrar como ganada una oportunidad de un prospecto descartado');
          if (!opportunity.customer_id) throw new BadRequestException('El prospecto no tiene un cliente asociado. Continúa el registro desde Operaciones');

          const [memberships] = await conn.query(`
            SELECT m.id_membership, m.id_customer, m.id_plan, m.status,
                   DATE_FORMAT(m.start_date, '%Y-%m-%d') AS start_date,
                   DATE_FORMAT(m.end_date, '%Y-%m-%d') AS end_date
            FROM memberships m
            WHERE m.id_membership = ? LIMIT 1 FOR UPDATE
          `, [membershipId]);
          if (!memberships.length) throw new BadRequestException('La membresía seleccionada no existe');
          const membership = memberships[0];
          if (Number(membership.id_customer) !== Number(opportunity.customer_id)) throw new BadRequestException('La membresía pertenece a otro cliente');
          if (Number(membership.id_plan) !== Number(opportunity.plan_id)) throw new BadRequestException('La membresía corresponde a otro plan');
          if (membership.status === 'CANCELLED' || membership.status === 'EXPIRED') throw new BadRequestException('La membresía está anulada, cancelada o vencida');
          if (membership.status !== 'ACTIVE') throw new BadRequestException('La membresía sigue pendiente de pago y activación. Continúa desde Finanzas / Pagos');
          if (!membership.start_date || membership.start_date > boliviaDate()) {
            throw new BadRequestException('La membresía todavía no está vigente según su fecha de inicio');
          }
          if (!membership.end_date || membership.end_date < boliviaDate()) {
            throw new BadRequestException('La membresía se encuentra vencida según su fecha de vigencia');
          }

          const [customers] = await conn.query('SELECT id_customer, status FROM customers WHERE id_customer = ? LIMIT 1', [membership.id_customer]);
          if (!customers.length || customers[0].status !== 'ACTIVE') throw new BadRequestException('El cliente de la membresía no está activo');
          const [plans] = await conn.query('SELECT id_plan FROM membership_plans WHERE id_plan = ? LIMIT 1', [membership.id_plan]);
          if (!plans.length) throw new BadRequestException('El plan asociado a la membresía no existe');

          const [payments] = await conn.query(`
            SELECT id_payment, status FROM payments
            WHERE id_membership = ? LIMIT 1 FOR UPDATE
          `, [membershipId]);
          if (!payments.length) throw new BadRequestException('La membresía no tiene un pago registrado');
          if (payments[0].status !== 'REGISTERED') throw new BadRequestException('El pago registrado se encuentra anulado o no es válido');

          const [linked] = await conn.query(`
            SELECT opportunity_id FROM crm_opportunities
            WHERE membership_id = ? AND opportunity_id <> ? LIMIT 1
          `, [membershipId, opportunityId]);
          if (linked.length) throw new BadRequestException('La membresía ya está vinculada a otra oportunidad');

          await conn.query(`
            UPDATE crm_opportunities
            SET stage = 'WON', membership_id = ?, loss_reason = NULL,
                closed_at = UTC_TIMESTAMP()
            WHERE opportunity_id = ?
          `, [membershipId, opportunityId]);
          await conn.query(`
            INSERT INTO crm_opportunity_history
              (opportunity_id, previous_stage, new_stage, changed_by, changed_at, change_reason)
            VALUES (?, 'ENROLLMENT_PENDING', 'WON', ?, UTC_TIMESTAMP(), ?)
          `, [opportunityId, actorId, changeReason]);
          await this.audit(conn, actorId, 'OPPORTUNITY_CLOSE_WON', opportunityId,
            `Oportunidad ganada y vinculada a membresía #${membershipId}`);
          return this.getById(opportunityId, conn);
        }));
    } catch (error) {
      throw error;
    } finally {
      releaseConnection(conn);
    }
  }

  async history(id) {
    const opportunityId = positiveId(id, 'La oportunidad');
    await this.getById(opportunityId);
    const [rows] = await this.db.query(`
      SELECT h.history_id, h.opportunity_id, h.previous_stage, h.new_stage,
             h.changed_by, h.changed_at, h.change_reason,
             u.username AS changed_by_name
      FROM crm_opportunity_history h
      JOIN users u ON u.id_user = h.changed_by
      WHERE h.opportunity_id = ?
      ORDER BY h.changed_at ASC, h.history_id ASC
    `, [opportunityId]);
    return rows;
  }
}

module.exports = CrmOpportunitiesService;
