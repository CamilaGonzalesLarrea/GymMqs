'use strict';

const { BadRequestException, HttpError } = require('../middlewares/errors');

const OPPORTUNITY_STAGES = [
  { value: 'NEW', label: 'Nuevo' },
  { value: 'CONTACTED', label: 'Contactado' },
  { value: 'VISIT_SCHEDULED', label: 'Visita programada' },
  { value: 'ENROLLMENT_PENDING', label: 'Inscripción en trámite' },
  { value: 'WON', label: 'Ganada' },
  { value: 'LOST', label: 'Perdida' },
];

const CONTACT_EFFECTIVE_RESULTS = [
  'INTERESTED',
  'REQUESTS_INFORMATION',
  'VISIT_COMPLETED',
  'NOT_CONTINUE',
  'ENROLLMENT_PENDING',
];

const MAX_CUSTOM_RANGE_DAYS = 366;
const UPCOMING_LIMIT = 8;

function localDateTimeParts(timestamp = Date.now()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/La_Paz',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(timestamp));
  return Object.fromEntries(parts.filter((part) => part.type !== 'literal').map((part) => [part.type, part.value]));
}

function todayInBolivia() {
  const { year, month, day } = localDateTimeParts();
  return `${year}-${month}-${day}`;
}

function localNowInBolivia() {
  const { year, month, day, hour, minute, second } = localDateTimeParts();
  return `${year}-${month}-${day} ${hour}:${minute}:${second}`;
}

function dateOnly(value, label) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new BadRequestException(`${label} debe tener formato AAAA-MM-DD`);
  }
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    year < 1000 ||
    year > 9999 ||
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    throw new BadRequestException(`${label} no es una fecha válida`);
  }
  return value;
}

function dateFromParts(year, month, day) {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function addDays(value, days) {
  const [year, month, day] = value.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

function subtractMonths(value, months) {
  const [year, month, day] = value.split('-').map(Number);
  const monthIndex = year * 12 + month - 1 - months;
  const targetYear = Math.floor(monthIndex / 12);
  const targetMonth = (monthIndex % 12) + 1;
  const lastDay = new Date(Date.UTC(targetYear, targetMonth, 0)).getUTCDate();
  return dateFromParts(targetYear, targetMonth, Math.min(day, lastDay));
}

function dateRangeForPeriod(period, today, query) {
  if (period === 'custom') {
    if (query.from === undefined || query.to === undefined) {
      throw new BadRequestException('Selecciona las fechas inicial y final del rango personalizado');
    }
    const from = dateOnly(query.from, 'La fecha inicial');
    const to = dateOnly(query.to, 'La fecha final');
    if (from > to) throw new BadRequestException('La fecha inicial no puede ser posterior a la fecha final');
    if (to > today) throw new BadRequestException('La fecha final no puede ser posterior a hoy en Bolivia');
    const [fromYear, fromMonth, fromDay] = from.split('-').map(Number);
    const [toYear, toMonth, toDay] = to.split('-').map(Number);
    const days = (Date.UTC(toYear, toMonth - 1, toDay) - Date.UTC(fromYear, fromMonth - 1, fromDay)) / 86400000;
    if (days > MAX_CUSTOM_RANGE_DAYS) {
      throw new BadRequestException('El rango personalizado no puede superar 367 días inclusivos');
    }
    return { from, to };
  }

  if (query.from !== undefined || query.to !== undefined) {
    throw new BadRequestException('Las fechas manuales solo se utilizan con el rango personalizado');
  }

  if (period === 'today') return { from: today, to: today };
  if (period === 'week') {
    const [year, month, day] = today.split('-').map(Number);
    const dayOfWeek = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
    return { from: addDays(today, -((dayOfWeek + 6) % 7)), to: today };
  }
  if (period === 'month') return { from: `${today.slice(0, 7)}-01`, to: today };
  if (period === 'three_months') return { from: subtractMonths(today, 3), to: today };
  if (period === 'all') return null;
  throw new BadRequestException('El periodo seleccionado no es válido');
}

function parseResponsibleId(value) {
  if (value === undefined || value === '') return null;
  const raw = typeof value === 'string' ? value : '';
  if (!/^[1-9]\d*$/.test(raw)) throw new BadRequestException('El responsable seleccionado no es válido');
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id > 2147483647) {
    throw new BadRequestException('El responsable seleccionado está fuera de rango');
  }
  return id;
}

function ownerFilter(alias, responsibleId) {
  return responsibleId === null
    ? { sql: '', params: [] }
    : { sql: ` AND ${alias}.assigned_user_id = ?`, params: [responsibleId] };
}

function localDateTime(value, hour, minute, second) {
  const [year, month, day] = value.split('-').map(Number);
  const utc = new Date(Date.UTC(year, month - 1, day, hour + 4, minute, second));
  return utc.toISOString().slice(0, 19).replace('T', ' ');
}

function utcDayNumber(value) {
  const [year, month, day] = value.split('-').map(Number);
  return Date.UTC(year, month - 1, day);
}

function numberOrZero(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function money(value) {
  return Math.round((numberOrZero(value) + Number.EPSILON) * 100) / 100;
}

function rate(numerator, denominator) {
  return denominator ? Math.round((numerator / denominator) * 1000) / 10 : 0;
}

function trendRows(rows, from, to, granularity) {
  const counts = new Map(rows.map((row) => [String(row.period), numberOrZero(row.total)]));
  let cursor = granularity === 'month' ? `${from.slice(0, 7)}-01` : from;
  const end = granularity === 'month' ? `${to.slice(0, 7)}-01` : to;
  const result = [];

  while (cursor <= end) {
    const key = granularity === 'month' ? cursor.slice(0, 7) : cursor;
    let label;
    if (granularity === 'month') {
      label = new Intl.DateTimeFormat('es-BO', {
        month: 'short',
        year: 'numeric',
        timeZone: 'UTC',
      }).format(new Date(`${key}-01T00:00:00Z`));
    } else {
      label = `${cursor.slice(8, 10)}/${cursor.slice(5, 7)}`;
    }
    result.push({ period: key, label, total: counts.get(key) || 0 });
    if (granularity === 'month') {
      const [year, month] = cursor.split('-').map(Number);
      cursor = dateFromParts(year + Math.floor(month / 12), (month % 12) + 1, 1);
    } else {
      cursor = addDays(cursor, 1);
    }
  }
  return result;
}

function allowedQueryFields(query) {
  if (!query || typeof query !== 'object' || Array.isArray(query)) {
    throw new BadRequestException('Los filtros del dashboard no son válidos');
  }
  const allowed = new Set(['period', 'from', 'to', 'assigned_user_id']);
  if (Object.keys(query).some((key) => !allowed.has(key))) {
    throw new BadRequestException('Se recibió un filtro de dashboard no permitido');
  }
}

class CrmDashboardService {
  constructor(db) {
    if (!db || typeof db.query !== 'function') throw new TypeError('Se requiere una conexión MySQL');
    this.db = db;
  }

  async getDashboard(query, actorId, reportScope) {
    allowedQueryFields(query);
    if (!Number.isSafeInteger(actorId) || actorId <= 0) {
      throw new HttpError(401, 'Debes iniciar sesión nuevamente');
    }
    if (!['OWN', 'ALL'].includes(reportScope)) {
      throw new HttpError(403, 'No tienes permiso para consultar el dashboard comercial');
    }

    const period = query.period === undefined ? 'month' : query.period;
    const today = todayInBolivia();
    const selectedResponsible = parseResponsibleId(query.assigned_user_id);
    if (reportScope === 'OWN' && selectedResponsible !== null && selectedResponsible !== actorId) {
      throw new HttpError(403, 'Solo puedes consultar tus propios indicadores comerciales');
    }
    const responsibleId = reportScope === 'OWN' ? actorId : selectedResponsible;
    const prospectOwner = ownerFilter('p', responsibleId);
    const opportunityOwner = ownerFilter('o', responsibleId);
    const activityOwner = ownerFilter('a', responsibleId);

    let range = dateRangeForPeriod(period, today, query);
    if (period === 'all') {
      const [earliestRows] = await this.db.query(`
        SELECT DATE_FORMAT(MIN(p.created_at), '%Y-%m-%d') AS first_date
        FROM crm_prospects p
        WHERE 1 = 1${prospectOwner.sql}
      `, prospectOwner.params);
      const firstDate = earliestRows[0]?.first_date;
      range = { from: firstDate ? dateOnly(String(firstDate).slice(0, 10), 'La primera fecha') : today, to: today };
    }

    const fromLocal = `${range.from} 00:00:00`;
    const toLocal = `${range.to} 23:59:59`;
    const fromUtc = localDateTime(range.from, 0, 0, 0);
    const toUtc = localDateTime(range.to, 23, 59, 59);
    const asOf = localNowInBolivia();
    const fromUtcDate = utcDayNumber(range.from);
    const toUtcDate = utcDayNumber(range.to);
    const dayCount = Math.floor((toUtcDate - fromUtcDate) / 86400000) + 1;
    const granularity = dayCount <= 31 ? 'day' : 'month';

    const [prospectRows] = await this.db.query(`
      SELECT COUNT(*) AS registered,
             COALESCE(SUM(p.status = 'CONVERTED'), 0) AS converted,
             COALESCE(SUM(EXISTS (
               SELECT 1
               FROM crm_activities a
               WHERE a.prospect_id = p.prospect_id
                 AND a.status = 'COMPLETED'
                 AND a.completed_at IS NOT NULL
                 AND a.result IN (${CONTACT_EFFECTIVE_RESULTS.map(() => '?').join(', ')})
             )), 0) AS contacted
      FROM crm_prospects p
      WHERE p.created_at >= ? AND p.created_at <= ?${prospectOwner.sql}
    `, [...CONTACT_EFFECTIVE_RESULTS, fromLocal, toLocal, ...prospectOwner.params]);

    const [stageRows] = await this.db.query(`
      SELECT o.stage, COUNT(*) AS total,
             COALESCE(SUM(o.stage NOT IN ('WON', 'LOST')), 0) AS open_count,
             COALESCE(SUM(CASE WHEN o.stage NOT IN ('WON', 'LOST') THEN o.estimated_amount ELSE 0 END), 0) AS estimated_open_amount
      FROM crm_opportunities o
      WHERE 1 = 1${opportunityOwner.sql}
      GROUP BY o.stage
    `, opportunityOwner.params);

    const [closedRows] = await this.db.query(`
      SELECT COALESCE(SUM(o.stage = 'WON'), 0) AS won,
             COALESCE(SUM(o.stage = 'LOST'), 0) AS lost
      FROM crm_opportunities o
      WHERE o.stage IN ('WON', 'LOST')
        AND o.closed_at >= ? AND o.closed_at <= ?${opportunityOwner.sql}
    `, [fromUtc, toUtc, ...opportunityOwner.params]);

    // One row per opportunity prevents repeated payment relationships from multiplying a sale.
    const [salesRows] = await this.db.query(`
      SELECT COALESCE(SUM(sales.payment_amount), 0) AS valid_sales_amount
      FROM (
        SELECT o.opportunity_id, MAX(pay.amount) AS payment_amount
        FROM crm_opportunities o
        JOIN crm_prospects p ON p.prospect_id = o.prospect_id
        JOIN memberships m ON m.id_membership = o.membership_id
        JOIN payments pay
          ON pay.id_membership = m.id_membership
         AND pay.status = 'REGISTERED'
        WHERE o.stage = 'WON'
          AND m.id_customer = p.customer_id
          AND m.id_plan = o.plan_id
          AND o.closed_at >= ? AND o.closed_at <= ?${opportunityOwner.sql}
        GROUP BY o.opportunity_id
      ) AS sales
    `, [fromUtc, toUtc, ...opportunityOwner.params]);

    const [activityRows] = await this.db.query(`
      SELECT COALESCE(SUM(a.status = 'PENDING'), 0) AS pending,
             COALESCE(SUM(a.status = 'PENDING' AND a.scheduled_at < ?), 0) AS overdue,
             COALESCE(SUM(a.status = 'COMPLETED' AND a.completed_at >= ? AND a.completed_at <= ?), 0) AS completed
      FROM crm_activities a
      WHERE 1 = 1${activityOwner.sql}
    `, [asOf, fromLocal, toLocal, ...activityOwner.params]);

    const dateFormat = granularity === 'day' ? '%Y-%m-%d' : '%Y-%m';
    const [trendData] = await this.db.query(`
      SELECT DATE_FORMAT(p.created_at, '${dateFormat}') AS period, COUNT(*) AS total
      FROM crm_prospects p
      WHERE p.created_at >= ? AND p.created_at <= ?${prospectOwner.sql}
      GROUP BY DATE_FORMAT(p.created_at, '${dateFormat}')
      ORDER BY period ASC
    `, [fromLocal, toLocal, ...prospectOwner.params]);

    const [upcomingActivities] = await this.db.query(`
      SELECT a.activity_id, a.prospect_id,
             CONCAT(p.first_name, ' ', p.last_name) AS prospect_name,
             a.subject, a.activity_type,
             DATE_FORMAT(a.scheduled_at, '%Y-%m-%d %H:%i:%s') AS scheduled_at,
             a.assigned_user_id, u.username AS responsible_name,
             o.opportunity_id, o.stage AS opportunity_stage
      FROM crm_activities a
      JOIN crm_prospects p ON p.prospect_id = a.prospect_id
      JOIN users u ON u.id_user = a.assigned_user_id
      LEFT JOIN crm_opportunities o ON o.opportunity_id = a.opportunity_id
      WHERE a.status = 'PENDING' AND a.scheduled_at > ?${activityOwner.sql}
      ORDER BY a.scheduled_at ASC, a.activity_id ASC
      LIMIT ${UPCOMING_LIMIT}
    `, [asOf, ...activityOwner.params]);

    let responsibleUsers = [];
    if (reportScope === 'ALL') {
      const [userRows] = await this.db.query(`
        SELECT u.id_user, u.username, u.status
        FROM users u
        WHERE EXISTS (SELECT 1 FROM crm_prospects p WHERE p.assigned_user_id = u.id_user)
           OR EXISTS (SELECT 1 FROM crm_opportunities o WHERE o.assigned_user_id = u.id_user)
           OR EXISTS (SELECT 1 FROM crm_activities a WHERE a.assigned_user_id = u.id_user)
        ORDER BY (u.status = 'ACTIVE') DESC, u.username ASC
      `);
      responsibleUsers = userRows.map((user) => ({
        id: Number(user.id_user),
        username: user.username,
        active: user.status === 'ACTIVE',
      }));
    }

    const prospectMetrics = prospectRows[0] || {};
    const registeredProspects = numberOrZero(prospectMetrics.registered);
    const convertedProspects = numberOrZero(prospectMetrics.converted);
    const contactedProspects = numberOrZero(prospectMetrics.contacted);
    const stages = new Map(stageRows.map((row) => [row.stage, row]));
    const totalOpen = stageRows.reduce((total, row) => total + numberOrZero(row.open_count), 0);
    const estimatedOpenAmount = stageRows.reduce((total, row) => total + numberOrZero(row.estimated_open_amount), 0);
    const closed = closedRows[0] || {};
    const activityMetrics = activityRows[0] || {};
    const fromParts = range.from.split('-').map(Number);
    const toParts = range.to.split('-').map(Number);

    return {
      period: {
        key: period,
        from: range.from,
        to: range.to,
        granularity,
        timezone: 'America/La_Paz',
        asOf,
      },
      responsible: {
        scope: reportScope,
        selectedId: responsibleId,
        canFilter: reportScope === 'ALL',
        users: responsibleUsers,
      },
      metrics: {
        prospectsRegistered: registeredProspects,
        prospectsConverted: convertedProspects,
        conversionRate: rate(convertedProspects, registeredProspects),
        contactRate: rate(contactedProspects, registeredProspects),
        contactedProspects,
        openOpportunities: totalOpen,
        wonOpportunities: numberOrZero(closed.won),
        lostOpportunities: numberOrZero(closed.lost),
        pendingActivities: numberOrZero(activityMetrics.pending),
        overdueActivities: numberOrZero(activityMetrics.overdue),
        completedActivities: numberOrZero(activityMetrics.completed),
        estimatedOpenAmount: money(estimatedOpenAmount),
        validSalesAmount: money(salesRows[0]?.valid_sales_amount),
      },
      opportunitiesByStage: OPPORTUNITY_STAGES.map((stage) => ({
        stage: stage.value,
        label: stage.label,
        total: numberOrZero(stages.get(stage.value)?.total),
      })),
      prospectsTrend: trendRows(trendData, range.from, range.to, granularity),
      upcomingActivities: upcomingActivities.map((activity) => ({
        ...activity,
        activity_id: Number(activity.activity_id),
        prospect_id: Number(activity.prospect_id),
        assigned_user_id: Number(activity.assigned_user_id),
        opportunity_id: activity.opportunity_id == null ? null : Number(activity.opportunity_id),
      })),
      definitions: {
        period: 'El periodo seleccionado define la cohorte por created_at de prospectos; cierres y ventas por closed_at (almacenado en UTC); y actividades realizadas por completed_at. Los indicadores de estado actual no se limitan al periodo.',
        prospects: 'Prospectos creados dentro del periodo. Conversión y contacto representan el estado acumulado de esa cohorte hasta la fecha de referencia.',
        conversion: 'Tasa de conversión = prospectos de la cohorte actualmente CONVERTED / prospectos registrados en la cohorte x 100. No existe una fecha de conversión independiente en el esquema CRM; no equivale a oportunidades ganadas.',
        contact: `Contacto efectivo: al menos una actividad completada con resultado ${CONTACT_EFFECTIVE_RESULTS.join(', ')}. Se excluyen NO_RESPONSE y OTHER.`,
        contactRate: 'Tasa de contacto = prospectos distintos de la cohorte con al menos un contacto efectivo / prospectos registrados en la cohorte x 100.',
        responsible: 'El filtro por responsable usa assigned_user_id del prospecto para prospectos y contacto, de la oportunidad para sus etapas, cierres e importes, y de la actividad para pendientes, vencidas, realizadas y próximas.',
        opportunities: 'Etapas, oportunidades abiertas e importe estimado (estimated_amount histórico) son el estado actual, independiente del periodo.',
        closures: 'Oportunidades que actualmente están WON o LOST se cuentan según closed_at dentro del periodo.',
        sales: 'Importe de oportunidades actualmente WON, cerradas en el periodo, cuyo cliente y plan coinciden con la membresía y conservan un pago REGISTERED. Se agrega una vez por oportunidad y no se invalida por vencimiento normal de la membresía.',
        activities: 'Pendientes y vencidas son un corte al momento de la consulta en Bolivia; vencidas son el subconjunto pendiente cuya fecha programada ya pasó. Realizadas se filtran por completed_at dentro del periodo.',
      },
    };
  }
}

module.exports = CrmDashboardService;
module.exports.dateOnly = dateOnly;
module.exports.dateRangeForPeriod = dateRangeForPeriod;
module.exports.localDateTime = localDateTime;
module.exports.todayInBolivia = todayInBolivia;
