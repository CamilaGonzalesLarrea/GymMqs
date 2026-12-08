'use strict';

const { BadRequestException, HttpError } = require('../middlewares/errors');
const { dateOnly, localDateTime } = require('./crm-dashboard.service');

const REPORTS = new Set([
  'prospects',
  'opportunities',
  'activities',
  'conversions',
  'loss-reasons',
  'commercial-cycle',
  'activity-compliance',
]);
const PROSPECT_STATUSES = new Set(['NEW', 'IN_PROGRESS', 'CONVERTED', 'DISCARDED']);
const OPPORTUNITY_STAGES = new Set([
  'NEW',
  'CONTACTED',
  'VISIT_SCHEDULED',
  'ENROLLMENT_PENDING',
  'WON',
  'LOST',
]);
const ACTIVITY_STATUSES = new Set(['PENDING', 'OVERDUE', 'COMPLETED', 'CANCELLED']);
const ACTIVITY_TYPES = new Set([
  'CALL',
  'VISIT',
  'MESSAGE',
  'TASK',
  'WHATSAPP',
  'EMAIL',
  'GYM_VISIT',
  'FOLLOW_UP',
  'OTHER',
]);
const MAX_PAGE = 1000000;
const MAX_LIMIT = 100;
const WON_OPPORTUNITIES_SQL = `
  SELECT won.prospect_id, COUNT(*) AS won_opportunities
  FROM crm_opportunities won
  WHERE won.stage = 'WON'
  GROUP BY won.prospect_id
`;

const DATE_BASES = {
  prospects: 'Fecha de registro',
  opportunities: 'Fecha de creación',
  activities: 'Fecha programada',
  conversions: 'Fecha de registro del prospecto; la fecha de conversión se toma del historial',
  'loss-reasons': 'Fecha de cierre',
  'commercial-cycle': 'Fecha de cierre o conversión',
  'activity-compliance': 'Fecha programada',
};

function assertActor(actorId, reportScope) {
  if (!Number.isSafeInteger(actorId) || actorId <= 0) {
    throw new HttpError(401, 'Debes iniciar sesión nuevamente');
  }
  if (!['OWN', 'ALL'].includes(reportScope)) {
    throw new HttpError(403, 'No tienes permiso para consultar reportes comerciales');
  }
}

function positiveNumber(value, fallback, label, max = MAX_PAGE) {
  if (value === undefined) return fallback;
  const raw = typeof value === 'string' ? value : '';
  if (!/^[1-9]\d*$/.test(raw)) throw new BadRequestException(`${label} no es válido`);
  const number = Number(raw);
  if (!Number.isSafeInteger(number) || number > max) {
    throw new BadRequestException(`${label} está fuera de rango`);
  }
  return number;
}

function parseResponsible(value) {
  if (value === undefined || value === '') return null;
  return positiveNumber(value, null, 'El responsable', 2147483647);
}

function ownerFilter(alias, id) {
  return id === null ? { clause: '', params: [] } : {
    clause: ` AND ${alias}.assigned_user_id = ?`,
    params: [id],
  };
}

function parseFilters(reportType, query, actorId, reportScope) {
  if (!query || typeof query !== 'object' || Array.isArray(query)) {
    throw new BadRequestException('Los filtros del reporte no son válidos');
  }
  const allowed = new Set([
    'from',
    'to',
    'assigned_user_id',
    'status',
    'stage',
    'activity_type',
    'page',
    'limit',
  ]);
  if (Object.keys(query).some((key) => !allowed.has(key))) {
    throw new BadRequestException('Se recibió un filtro de reporte no permitido');
  }

  const hasFrom = query.from !== undefined && query.from !== '';
  const hasTo = query.to !== undefined && query.to !== '';
  if (hasFrom !== hasTo) {
    throw new BadRequestException('Selecciona ambas fechas o limpia el rango');
  }

  let from = null;
  let to = null;
  if (hasFrom) {
    from = dateOnly(query.from, 'La fecha inicial');
    to = dateOnly(query.to, 'La fecha final');
    if (from > to) throw new BadRequestException('La fecha inicial no puede ser posterior a la fecha final');
  }

  const requestedResponsible = parseResponsible(query.assigned_user_id);
  if (reportScope === 'OWN' && requestedResponsible !== null && requestedResponsible !== actorId) {
    throw new HttpError(403, 'Solo puedes consultar tus propios reportes comerciales');
  }
  const responsibleId = reportScope === 'OWN' ? actorId : requestedResponsible;

  const statusAllowed = reportType === 'prospects'
    ? PROSPECT_STATUSES
    : reportType === 'activities' ? ACTIVITY_STATUSES : null;
  if (query.status !== undefined && !statusAllowed) {
    throw new BadRequestException('El filtro de estado no aplica a este reporte');
  }
  if (query.status !== undefined && !statusAllowed.has(query.status)) {
    throw new BadRequestException('El estado seleccionado no es válido');
  }
  if (query.stage !== undefined && reportType !== 'opportunities') {
    throw new BadRequestException('El filtro de etapa no aplica a este reporte');
  }
  if (query.stage !== undefined && !OPPORTUNITY_STAGES.has(query.stage)) {
    throw new BadRequestException('La etapa seleccionada no es válida');
  }
  if (query.activity_type !== undefined && reportType !== 'activities') {
    throw new BadRequestException('El filtro de tipo no aplica a este reporte');
  }
  if (query.activity_type !== undefined && !ACTIVITY_TYPES.has(query.activity_type)) {
    throw new BadRequestException('El tipo de actividad seleccionado no es válido');
  }

  const page = positiveNumber(query.page, 1, 'La página');
  const limit = positiveNumber(query.limit, 15, 'El límite', MAX_LIMIT);
  const fromLocal = from ? `${from} 00:00:00` : null;
  const toLocal = to ? `${to} 23:59:59` : null;
  const fromUtc = from ? localDateTime(from, 0, 0, 0) : null;
  const toUtc = to ? localDateTime(to, 23, 59, 59) : null;

  return {
    from,
    to,
    fromLocal,
    toLocal,
    fromUtc,
    toUtc,
    responsibleId,
    status: query.status,
    stage: query.stage,
    activityType: query.activity_type,
    page,
    limit,
  };
}

function dateFilter(alias, filters, column, utc = false) {
  const conditions = [];
  const params = [];
  if (filters.from) {
    conditions.push(`${alias}.${column} >= ?`);
    params.push(utc ? filters.fromUtc : filters.fromLocal);
  }
  if (filters.to) {
    conditions.push(`${alias}.${column} <= ?`);
    params.push(utc ? filters.toUtc : filters.toLocal);
  }
  return { conditions, params };
}

function whereClause(conditions) {
  return conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
}

function numberOrZero(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function numberOrNull(value) {
  if (value === null || value === undefined) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function pageData(reportType, filters, total, rows, summary = {}) {
  return {
    reportType,
    dateBasis: DATE_BASES[reportType],
    from: filters.from,
    to: filters.to,
    responsibleId: filters.responsibleId,
    page: filters.page,
    limit: filters.limit,
    total,
    pages: Math.max(1, Math.ceil(total / filters.limit)),
    rows,
    summary,
  };
}

class CrmReportsService {
  constructor(db) {
    if (!db || typeof db.query !== 'function') throw new TypeError('Se requiere una conexión MySQL');
    this.db = db;
  }

  async getOptions(actorId, reportScope) {
    assertActor(actorId, reportScope);
    if (reportScope === 'OWN') return { responsibleUsers: [] };
    const [rows] = await this.db.query(`
      SELECT DISTINCT u.id_user, u.username, u.status
      FROM users u
      WHERE EXISTS (SELECT 1 FROM crm_prospects p WHERE p.assigned_user_id = u.id_user)
         OR EXISTS (SELECT 1 FROM crm_opportunities o WHERE o.assigned_user_id = u.id_user)
         OR EXISTS (SELECT 1 FROM crm_activities a WHERE a.assigned_user_id = u.id_user)
      ORDER BY (u.status = 'ACTIVE') DESC, u.username ASC
    `);
    return {
      responsibleUsers: rows.map((row) => ({
        id: Number(row.id_user),
        username: row.username,
        active: row.status === 'ACTIVE',
      })),
    };
  }

  async getReport(reportType, query, actorId, reportScope) {
    assertActor(actorId, reportScope);
    if (!REPORTS.has(reportType)) throw new BadRequestException('El reporte seleccionado no existe');
    const filters = parseFilters(reportType, query, actorId, reportScope);
    if (reportType === 'prospects') return this.prospects(filters);
    if (reportType === 'opportunities') return this.opportunities(filters);
    if (reportType === 'activities') return this.activities(filters);
    if (reportType === 'conversions') return this.conversions(filters);
    if (reportType === 'loss-reasons') return this.lossReasons(filters);
    if (reportType === 'commercial-cycle') return this.commercialCycle(filters);
    return this.activityCompliance(filters);
  }

  async prospects(filters) {
    const { conditions, params } = dateFilter('p', filters, 'created_at');
    if (filters.status) {
      conditions.push('p.status = ?');
      params.push(filters.status);
    }
    if (filters.responsibleId !== null) {
      conditions.push('p.assigned_user_id = ?');
      params.push(filters.responsibleId);
    }
    const where = whereClause(conditions);
    const base = `
      FROM crm_prospects p
      JOIN users u ON u.id_user = p.assigned_user_id
      ${where}
    `;
    const [[count]] = await this.db.query(`SELECT COUNT(*) AS total ${base}`, params);
    const [rows] = await this.db.query(`
      SELECT p.prospect_id,
             CONCAT(p.first_name, ' ', p.last_name) AS prospect_name,
             p.contact_source, p.status, p.assigned_user_id,
             u.username AS responsible_name,
             DATE_FORMAT(p.created_at, '%Y-%m-%d %H:%i:%s') AS created_at
      ${base}
      ORDER BY p.created_at DESC, p.prospect_id DESC
      LIMIT ? OFFSET ?
    `, [...params, filters.limit, (filters.page - 1) * filters.limit]);
    return pageData('prospects', filters, numberOrZero(count.total), rows);
  }

  async opportunities(filters) {
    const { conditions, params } = dateFilter('o', filters, 'created_at');
    if (filters.stage) {
      conditions.push('o.stage = ?');
      params.push(filters.stage);
    }
    const owner = ownerFilter('o', filters.responsibleId);
    if (filters.responsibleId !== null) {
      conditions.push('o.assigned_user_id = ?');
      params.push(...owner.params);
    }
    const where = whereClause(conditions);
    const base = `
      FROM crm_opportunities o
      JOIN crm_prospects p ON p.prospect_id = o.prospect_id
      JOIN membership_plans plan ON plan.id_plan = o.plan_id
      JOIN users u ON u.id_user = o.assigned_user_id
      ${where}
    `;
    const [[count]] = await this.db.query(`SELECT COUNT(*) AS total ${base}`, params);
    const [rows] = await this.db.query(`
      SELECT o.opportunity_id,
             CONCAT(p.first_name, ' ', p.last_name) AS prospect_name,
             plan.plan_name, o.stage, o.assigned_user_id,
             u.username AS responsible_name, o.estimated_amount,
             DATE_FORMAT(o.created_at, '%Y-%m-%d %H:%i:%s') AS created_at,
             DATE_FORMAT(o.closed_at, '%Y-%m-%d %H:%i:%s') AS closed_at
      ${base}
      ORDER BY o.created_at DESC, o.opportunity_id DESC
      LIMIT ? OFFSET ?
    `, [...params, filters.limit, (filters.page - 1) * filters.limit]);
    return pageData('opportunities', filters, numberOrZero(count.total), rows);
  }

  async activities(filters) {
    const { conditions, params } = dateFilter('a', filters, 'scheduled_at');
    const asOf = this.nowParam()[0];
    if (filters.status === 'OVERDUE') {
      conditions.push("a.status = 'PENDING' AND a.scheduled_at < ?");
      params.push(asOf);
    } else if (filters.status === 'PENDING') {
      conditions.push("a.status = 'PENDING' AND a.scheduled_at >= ?");
      params.push(asOf);
    } else if (filters.status) {
      conditions.push('a.status = ?');
      params.push(filters.status);
    }
    if (filters.activityType) {
      conditions.push('a.activity_type = ?');
      params.push(filters.activityType);
    }
    if (filters.responsibleId !== null) {
      conditions.push('a.assigned_user_id = ?');
      params.push(filters.responsibleId);
    }
    const where = whereClause(conditions);
    const base = `
      FROM crm_activities a
      JOIN crm_prospects p ON p.prospect_id = a.prospect_id
      JOIN users u ON u.id_user = a.assigned_user_id
      LEFT JOIN crm_opportunities o ON o.opportunity_id = a.opportunity_id
      ${where}
    `;
    const [[count]] = await this.db.query(`SELECT COUNT(*) AS total ${base}`, params);
    const [rows] = await this.db.query(`
      SELECT a.activity_id,
             CONCAT(p.first_name, ' ', p.last_name) AS prospect_name,
             a.subject, a.activity_type, a.assigned_user_id,
             u.username AS responsible_name,
             DATE_FORMAT(a.scheduled_at, '%Y-%m-%d %H:%i:%s') AS scheduled_at,
             a.status,
             CASE WHEN a.status = 'PENDING' AND a.scheduled_at < ? THEN 'OVERDUE' ELSE a.status END AS display_status,
             a.result,
             DATE_FORMAT(a.completed_at, '%Y-%m-%d %H:%i:%s') AS completed_at,
             o.opportunity_id
      ${base}
      ORDER BY a.scheduled_at DESC, a.activity_id DESC
      LIMIT ? OFFSET ?
    `, [asOf, ...params, filters.limit, (filters.page - 1) * filters.limit]);
    return pageData('activities', filters, numberOrZero(count.total), rows);
  }

  nowParam() {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/La_Paz',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(new Date());
    const values = Object.fromEntries(parts.filter(({ type }) => type !== 'literal').map(({ type, value }) => [type, value]));
    return [`${values.year}-${values.month}-${values.day} ${values.hour}:${values.minute}:${values.second}`];
  }

  conversionAuditSql() {
    return `
      SELECT record_id, MIN(creationDate) AS conversion_date
      FROM audit_logs
      WHERE module = 'CRM'
        AND table_name = 'crm_prospects'
        AND action = 'PROSPECT_CONVERTED'
      GROUP BY record_id
    `;
  }

  async conversions(filters) {
    const { conditions, params } = dateFilter('p', filters, 'created_at');
    conditions.push("p.status = 'CONVERTED'");
    if (filters.responsibleId !== null) {
      conditions.push('p.assigned_user_id = ?');
      params.push(filters.responsibleId);
    }
    const where = whereClause(conditions);
    const base = `
      FROM crm_prospects p
      LEFT JOIN (${WON_OPPORTUNITIES_SQL}) won
        ON won.prospect_id = p.prospect_id
      ${where}
    `;
    const [[summary]] = await this.db.query(`
      SELECT COUNT(*) AS converted,
             COUNT(DISTINCT p.customer_id) AS linked_customers,
             COALESCE(SUM(won.won_opportunities), 0) AS won_opportunities
      ${base}
    `, params);
    const [rows] = await this.db.query(`
      SELECT p.prospect_id,
             CONCAT(p.first_name, ' ', p.last_name) AS prospect_name,
             CONCAT(c.first_name, ' ', c.last_name) AS customer_name,
             DATE_FORMAT(conversion.conversion_date, '%Y-%m-%d %H:%i:%s') AS conversion_date,
             COALESCE(won.won_opportunities, 0) AS won_opportunities
      FROM crm_prospects p
      LEFT JOIN customers c ON c.id_customer = p.customer_id
      LEFT JOIN (${WON_OPPORTUNITIES_SQL}) won
        ON won.prospect_id = p.prospect_id
      LEFT JOIN (${this.conversionAuditSql()}) conversion
        ON conversion.record_id = p.prospect_id
      ${where}
      ORDER BY p.created_at DESC, p.prospect_id DESC
      LIMIT ? OFFSET ?
    `, [...params, filters.limit, (filters.page - 1) * filters.limit]);
    return pageData('conversions', filters, numberOrZero(summary.converted), rows, {
      convertedProspects: numberOrZero(summary.converted),
      linkedCustomers: numberOrZero(summary.linked_customers),
      wonOpportunities: numberOrZero(summary.won_opportunities),
    });
  }

  async lossReasons(filters) {
    const date = dateFilter('o', filters, 'closed_at', true);
    const conditions = ["o.stage = 'LOST'", ...date.conditions];
    const params = [...date.params];
    if (filters.responsibleId !== null) {
      conditions.push('o.assigned_user_id = ?');
      params.push(filters.responsibleId);
    }
    const where = whereClause(conditions);
    const from = `FROM crm_opportunities o ${where}`;
    const reason = "COALESCE(NULLIF(TRIM(o.loss_reason), ''), 'Sin motivo registrado')";
    const [[summary]] = await this.db.query(`SELECT COUNT(*) AS total ${from}`, params);
    const [[groups]] = await this.db.query(`
      SELECT COUNT(*) AS total
      FROM (
        SELECT ${reason} AS reason
        ${from}
        GROUP BY ${reason}
      ) grouped_reasons
    `, params);
    const [rows] = await this.db.query(`
      SELECT ${reason} AS reason, COUNT(*) AS quantity
      ${from}
      GROUP BY ${reason}
      ORDER BY quantity DESC, reason ASC
      LIMIT ? OFFSET ?
    `, [...params, filters.limit, (filters.page - 1) * filters.limit]);
    const totalLost = numberOrZero(summary.total);
    return pageData('loss-reasons', filters, numberOrZero(groups.total), rows.map((row) => {
      const quantity = numberOrZero(row.quantity);
      return {
        ...row,
        quantity,
        percentage: totalLost ? Math.round((quantity / totalLost) * 1000) / 10 : 0,
      };
    }), { totalLost });
  }

  async commercialCycle(filters) {
    const closedDate = dateFilter('o', filters, 'closed_at', true);
    const opportunityConditions = ["o.stage IN ('WON', 'LOST')", ...closedDate.conditions];
    const opportunityParams = [...closedDate.params];
    if (filters.responsibleId !== null) {
      opportunityConditions.push('o.assigned_user_id = ?');
      opportunityParams.push(filters.responsibleId);
    }
    const opportunityWhere = whereClause(opportunityConditions);
    // Both endpoints come from UTC opportunity-history/closure timestamps.
    const [[cycle]] = await this.db.query(`
      SELECT COUNT(*) AS sample_count,
             AVG(TIMESTAMPDIFF(SECOND, created.started_at, o.closed_at) / 86400) AS average_days
      FROM crm_opportunities o
      JOIN (
        SELECT opportunity_id, MIN(changed_at) AS started_at
        FROM crm_opportunity_history
        WHERE new_stage = 'NEW'
        GROUP BY opportunity_id
      ) created ON created.opportunity_id = o.opportunity_id
      ${opportunityWhere}
        AND o.closed_at >= created.started_at
    `, opportunityParams);

    const conversionDateConditions = [];
    const conversionParams = [];
    if (filters.from) {
      conversionDateConditions.push('audit.creationDate >= ?');
      conversionParams.push(filters.fromUtc);
    }
    if (filters.to) {
      conversionDateConditions.push('audit.creationDate <= ?');
      conversionParams.push(filters.toUtc);
    }
    const conversionOwner = filters.responsibleId === null
      ? { clause: '', params: [] }
      : { clause: ' AND p.assigned_user_id = ?', params: [filters.responsibleId] };
    const conversionWhere = whereClause([
      "p.status = 'CONVERTED'",
      'p.customer_id IS NOT NULL',
      'DATE_ADD(p.created_at, INTERVAL 4 HOUR) <= audit.creationDate',
      ...conversionDateConditions,
    ]);
    // Conversion time is measured only from explicit audit events, never inferred.
    const [[conversion]] = await this.db.query(`
      SELECT COUNT(*) AS sample_count,
             AVG(TIMESTAMPDIFF(SECOND, DATE_ADD(p.created_at, INTERVAL 4 HOUR), audit.creationDate) / 86400) AS average_days
      FROM crm_prospects p
      JOIN (
        SELECT record_id, MIN(creationDate) AS creationDate
        FROM audit_logs
        WHERE module = 'CRM'
          AND table_name = 'crm_prospects'
          AND action = 'PROSPECT_CONVERTED'
        GROUP BY record_id
      ) audit ON audit.record_id = p.prospect_id
      ${conversionWhere}${conversionOwner.clause}
    `, [...conversionParams, ...conversionOwner.params]);

    const rows = [
      {
        metric: 'Ciclo de oportunidades cerradas',
        average_days: numberOrNull(cycle.average_days),
        sample_count: numberOrZero(cycle.sample_count),
      },
      {
        metric: 'Tiempo hasta la conversión del prospecto',
        average_days: numberOrNull(conversion.average_days),
        sample_count: numberOrZero(conversion.sample_count),
      },
    ];
    return {
      ...pageData('commercial-cycle', filters, rows.length, rows),
      dateBasis: DATE_BASES['commercial-cycle'],
    };
  }

  async activityCompliance(filters) {
    const { conditions, params } = dateFilter('a', filters, 'scheduled_at');
    if (filters.responsibleId !== null) {
      conditions.push('a.assigned_user_id = ?');
      params.push(filters.responsibleId);
    }
    const where = whereClause(conditions);
    const [[row]] = await this.db.query(`
      SELECT COUNT(*) AS scheduled_total,
             COALESCE(SUM(a.status = 'COMPLETED'), 0) AS completed,
             COALESCE(SUM(a.status = 'PENDING'), 0) AS pending,
             COALESCE(SUM(a.status = 'PENDING' AND a.scheduled_at < ?), 0) AS overdue,
             COALESCE(SUM(a.status = 'CANCELLED'), 0) AS cancelled
      FROM crm_activities a
      ${where}
    `, [...this.nowParam(), ...params]);
    const completed = numberOrZero(row.completed);
    const pending = numberOrZero(row.pending);
    const denominator = completed + pending;
    const summary = {
      scheduledTotal: numberOrZero(row.scheduled_total),
      completed,
      pending,
      overdue: numberOrZero(row.overdue),
      cancelled: numberOrZero(row.cancelled),
      complianceRate: denominator ? Math.round((completed / denominator) * 1000) / 10 : 0,
      complianceDenominator: denominator,
    };
    const rows = [
      { metric: 'Realizadas', quantity: summary.completed },
      { metric: 'Pendientes', quantity: summary.pending },
      { metric: 'Vencidas', quantity: summary.overdue },
      { metric: 'Canceladas', quantity: summary.cancelled },
      { metric: 'Cumplimiento', quantity: summary.complianceRate, unit: '%' },
    ];
    return {
      ...pageData('activity-compliance', filters, rows.length, rows, summary),
      dateBasis: DATE_BASES['activity-compliance'],
    };
  }
}

module.exports = CrmReportsService;
