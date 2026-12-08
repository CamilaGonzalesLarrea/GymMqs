import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import Sidebar from '../components/Sidebar';
import { erpRequest } from '../config/erpApi';
import './CrmDashboard.css';

const ROOT = '/api/erp/crm/dashboard';
const PERIODS = [
  ['today', 'Hoy'],
  ['week', 'Esta semana'],
  ['month', 'Este mes'],
  ['three_months', 'Últimos tres meses'],
  ['all', 'Todo el periodo'],
  ['custom', 'Rango personalizado'],
];
const ACTIVITY_TYPES = {
  CALL: 'Llamada',
  WHATSAPP: 'WhatsApp',
  EMAIL: 'Correo electrónico',
  MESSAGE: 'Mensaje',
  TASK: 'Tarea',
  VISIT: 'Visita',
  GYM_VISIT: 'Visita al gimnasio',
  FOLLOW_UP: 'Seguimiento',
  OTHER: 'Otro',
};
const STAGE_LABELS = {
  NEW: 'Nuevo',
  CONTACTED: 'Contactado',
  VISIT_SCHEDULED: 'Visita programada',
  ENROLLMENT_PENDING: 'Inscripción en trámite',
  WON: 'Ganada',
  LOST: 'Perdida',
};
const NUMBER_FORMAT = new Intl.NumberFormat('es-BO');
const CURRENCY_FORMAT = new Intl.NumberFormat('es-BO', {
  style: 'currency',
  currency: 'BOB',
  maximumFractionDigits: 2,
});
const DATE_TIME_FORMAT = new Intl.DateTimeFormat('es-BO', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'America/La_Paz',
});

function todayInBolivia() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/La_Paz',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.filter(({ type }) => type !== 'literal').map(({ type, value }) => [type, value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function firstDayOfMonth(value) {
  return `${value.slice(0, 7)}-01`;
}

function formatActivityDate(value) {
  if (typeof value !== 'string') return 'Fecha no disponible';
  const date = new Date(`${value.replace(' ', 'T')}-04:00`);
  return Number.isNaN(date.getTime()) ? 'Fecha no disponible' : DATE_TIME_FORMAT.format(date);
}

function RoleInfo() {
  try {
    const user = JSON.parse(localStorage.getItem('user') || 'null');
    const role = String(user?.role || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
    return { canRead: ['administrador', 'admin', 'recepcionista', 'recepcion', 'director', 'direccion'].includes(role) };
  } catch {
    return { canRead: false };
  }
}

function StageChart({ stages }) {
  const width = 720;
  const bottom = 194;
  const max = Math.max(1, ...stages.map(({ total }) => Number(total) || 0));
  const barHeight = 142;
  const gap = width / stages.length;

  return (
    <figure className="crm-dashboard-chart">
      <figcaption className="crm-dashboard-chart-caption">
        <h2>Oportunidades por etapa</h2>
        <span>Estado actual · todos los periodos</span>
      </figcaption>
      {stages.length === 0 ? (
        <p className="crm-dashboard-empty">No hay etapas comerciales disponibles.</p>
      ) : (
        <svg className="crm-stage-chart" viewBox={`0 0 ${width} 250`} role="img" aria-label="Gráfico de barras con la cantidad actual de oportunidades por etapa comercial">
          <line x1="20" y1={bottom} x2={width - 10} y2={bottom} className="crm-chart-axis" />
          {stages.map((stage, index) => {
            const value = Number(stage.total) || 0;
            const height = (value / max) * barHeight;
            const x = gap * index + gap / 2 - 20;
            return (
              <g key={stage.stage}>
                <rect
                  x={x}
                  y={bottom - height}
                  width="40"
                  height={height}
                  rx="5"
                  className={`crm-stage-bar crm-stage-${stage.stage.toLowerCase()}`}
                />
                <text x={x + 20} y={bottom - height - 8} textAnchor="middle" className="crm-chart-value">
                  {NUMBER_FORMAT.format(value)}
                </text>
                <text x={gap * index + gap / 2} y="222" textAnchor="middle" className="crm-chart-label">
                  {stage.label}
                </text>
              </g>
            );
          })}
        </svg>
      )}
    </figure>
  );
}

function TrendChart({ series, granularity }) {
  const width = 720;
  const height = 250;
  const left = 38;
  const right = 18;
  const top = 25;
  const bottom = 192;
  const max = Math.max(1, ...series.map(({ total }) => Number(total) || 0));
  const points = series.map((item, index) => ({
    ...item,
    x: series.length <= 1 ? width / 2 : left + (index * (width - left - right)) / (series.length - 1),
    y: bottom - ((Number(item.total) || 0) / max) * (bottom - top),
  }));
  const line = points.map(({ x, y }, index) => `${index ? 'L' : 'M'} ${x} ${y}`).join(' ');
  const area = points.length ? `${line} L ${points[points.length - 1].x} ${bottom} L ${points[0].x} ${bottom} Z` : '';
  const labelIndexes = [...new Set([0, Math.floor((points.length - 1) / 2), points.length - 1])];

  return (
    <figure className="crm-dashboard-chart">
      <figcaption className="crm-dashboard-chart-caption">
        <h2>Evolución de prospectos</h2>
        <span>{granularity === 'day' ? 'Por día' : 'Por mes'} · según fecha de registro</span>
      </figcaption>
      {points.length === 0 ? (
        <p className="crm-dashboard-empty">No hay datos para el periodo seleccionado.</p>
      ) : (
        <svg className="crm-trend-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Gráfico temporal de prospectos registrados, ordenado cronológicamente">
          {[0, 0.5, 1].map((fraction) => {
            const y = top + fraction * (bottom - top);
            return (
              <g key={fraction}>
                <line x1={left} y1={y} x2={width - right} y2={y} className="crm-chart-grid" />
                <text x={left - 8} y={y + 4} textAnchor="end" className="crm-chart-axis-label">
                  {NUMBER_FORMAT.format(Math.round(max * (1 - fraction)))}
                </text>
              </g>
            );
          })}
          <path d={area} className="crm-trend-area" />
          <path d={line} className="crm-trend-line" />
          {points.map((point) => (
            <circle key={point.period} cx={point.x} cy={point.y} r="3" className="crm-trend-point">
              <title>{`${point.label}: ${NUMBER_FORMAT.format(point.total)} prospectos`}</title>
            </circle>
          ))}
          {labelIndexes.map((index) => points[index] && (
            <text key={points[index].period} x={points[index].x} y="225" textAnchor="middle" className="crm-chart-label">
              {points[index].label}
            </text>
          ))}
        </svg>
      )}
    </figure>
  );
}

export default function CrmDashboard() {
  const permissions = useMemo(() => RoleInfo(), []);
  const today = useMemo(() => todayInBolivia(), []);
  const [filters, setFilters] = useState({
    period: 'month',
    from: firstDayOfMonth(today),
    to: today,
    assigned_user_id: '',
  });
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const params = { period: filters.period };
    if (filters.period === 'custom') {
      params.from = filters.from;
      params.to = filters.to;
    }
    if (filters.assigned_user_id) params.assigned_user_id = filters.assigned_user_id;

    erpRequest(ROOT, { params, signal: controller.signal })
      .then(setData)
      .catch((caught) => {
        if (caught?.code !== 'REQUEST_CANCELLED') {
          setError(caught?.message || 'No fue posible cargar el dashboard del CRM.');
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, [filters, refreshKey]);

  function updatePeriod(period) {
    const currentDay = todayInBolivia();
    setLoading(true);
    setError('');
    setFilters((previous) => ({
      ...previous,
      period,
      from: period === 'custom' ? firstDayOfMonth(currentDay) : previous.from,
      to: period === 'custom' ? currentDay : previous.to,
    }));
  }

  function updateFilters(update) {
    setLoading(true);
    setError('');
    setFilters(update);
  }

  function refresh() {
    setLoading(true);
    setError('');
    setRefreshKey((key) => key + 1);
  }

  const metrics = data?.metrics;
  const cards = metrics ? [
    ['Prospectos registrados', metrics.prospectsRegistered, 'Cohorte del periodo seleccionado'],
    ['Prospectos convertidos', metrics.prospectsConverted, `${metrics.conversionRate}% de la cohorte`],
    ['Tasa de contacto', `${metrics.contactRate}%`, `${NUMBER_FORMAT.format(metrics.contactedProspects)} prospectos contactados`],
    ['Oportunidades abiertas', metrics.openOpportunities, 'Estado actual'],
    ['Oportunidades ganadas', metrics.wonOpportunities, 'Cierres en el periodo'],
    ['Oportunidades perdidas', metrics.lostOpportunities, 'Cierres en el periodo'],
    ['Actividades pendientes', metrics.pendingActivities, `${NUMBER_FORMAT.format(metrics.overdueActivities)} vencidas · corte actual`],
    ['Actividades realizadas', metrics.completedActivities, 'Realizadas en el periodo'],
    ['Importe estimado abierto', CURRENCY_FORMAT.format(metrics.estimatedOpenAmount), 'Precios históricos · estado actual'],
    ['Ventas comerciales válidas', CURRENCY_FORMAT.format(metrics.validSalesAmount), 'Pagos vigentes · cierres del periodo'],
  ] : [];
  const asOf = data?.period?.asOf
    ? DATE_TIME_FORMAT.format(new Date(`${data.period.asOf.replace(' ', 'T')}-04:00`))
    : '';

  return (
    <div className="crm-page">
      <div className="crm-layout">
        <Sidebar />
        <main className="crm-content crm-dashboard-content">
          <header className="crm-header">
            <div>
              <span className="crm-eyebrow">Gestión comercial</span>
              <h1>Dashboard CRM</h1>
              <p>Indicadores basados en la información real del sistema.</p>
            </div>
            <button type="button" className="crm-primary" onClick={refresh} disabled={loading}>
              {loading ? 'Actualizando…' : 'Actualizar información'}
            </button>
          </header>

          {!permissions.canRead && (
            <div className="crm-error" role="alert">Tu rol no tiene acceso al dashboard comercial.</div>
          )}

          <section className="crm-dashboard-filters" aria-label="Filtros del dashboard">
            <label>
              Periodo
              <select value={filters.period} onChange={(event) => updatePeriod(event.target.value)}>
                {PERIODS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            {filters.period === 'custom' && (
              <>
                <label>
                  Desde
                  <input
                    type="date"
                    value={filters.from}
                    max={today}
                    onChange={(event) => updateFilters((previous) => ({ ...previous, from: event.target.value }))}
                  />
                </label>
                <label>
                  Hasta
                  <input
                    type="date"
                    value={filters.to}
                    min={filters.from}
                    max={today}
                    onChange={(event) => updateFilters((previous) => ({ ...previous, to: event.target.value }))}
                  />
                </label>
              </>
            )}
            {data?.responsible?.canFilter && (
              <label>
                Responsable comercial
                <select
                  value={filters.assigned_user_id}
                  onChange={(event) => updateFilters((previous) => ({ ...previous, assigned_user_id: event.target.value }))}
                >
                  <option value="">Todos los responsables</option>
                  {data.responsible.users.map((user) => (
                    <option key={user.id} value={user.id}>
                      {user.username}{user.active ? '' : ' (inactivo)'}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {data?.period && (
              <p className="crm-dashboard-reference">
                Zona horaria: Bolivia (America/La_Paz). Actividades pendientes y vencidas al {asOf}.
              </p>
            )}
          </section>

          {error && (
            <div className="crm-error" role="alert">
              {error}
              <button type="button" className="crm-link" onClick={refresh}>Reintentar</button>
            </div>
          )}

          {loading && !data && <div className="crm-loading" role="status">Cargando indicadores comerciales…</div>}
          {data && (
            <>
              {loading && <p className="crm-dashboard-refreshing" role="status">Actualizando información…</p>}
              <section className="crm-dashboard-cards" aria-label="Indicadores del CRM">
                {cards.map(([label, value, note]) => (
                  <article className="crm-dashboard-card" key={label}>
                    <span>{label}</span>
                    <strong>{value}</strong>
                    <small>{note}</small>
                  </article>
                ))}
              </section>

              <section className="crm-dashboard-charts">
                <div className="crm-panel crm-dashboard-panel"><StageChart stages={data.opportunitiesByStage} /></div>
                <div className="crm-panel crm-dashboard-panel"><TrendChart series={data.prospectsTrend} granularity={data.period.granularity} /></div>
              </section>

              <section className="crm-panel crm-dashboard-upcoming">
                <div className="crm-dashboard-section-heading">
                  <div>
                    <h2>Próximas actividades</h2>
                    <p>Pendientes futuras, ordenadas por fecha y hora · corte al {asOf}.</p>
                  </div>
                  <Link className="crm-secondary" to="/erp/crm/activities">Abrir agenda</Link>
                </div>
                {data.upcomingActivities.length === 0 ? (
                  <p className="crm-dashboard-empty">No hay actividades pendientes próximas.</p>
                ) : (
                  <div className="crm-dashboard-activity-list">
                    {data.upcomingActivities.map((activity) => (
                      <article key={activity.activity_id} className="crm-dashboard-activity">
                        <div className="crm-dashboard-activity-date">{formatActivityDate(activity.scheduled_at)}</div>
                        <div>
                          <Link to="/erp/crm/prospects" className="crm-dashboard-person">{activity.prospect_name}</Link>
                          <h3>{activity.subject}</h3>
                          <p>
                            {ACTIVITY_TYPES[activity.activity_type] || activity.activity_type}
                            {' · Responsable: '}{activity.responsible_name}
                            {activity.opportunity_id ? ` · Oportunidad #${activity.opportunity_id} (${STAGE_LABELS[activity.opportunity_stage] || activity.opportunity_stage})` : ''}
                          </p>
                        </div>
                      </article>
                    ))}
                  </div>
                )}
              </section>

            </>
          )}

          {!loading && !error && data && data.metrics.prospectsRegistered === 0 && data.metrics.openOpportunities === 0 && data.metrics.pendingActivities === 0 && (
            <p className="crm-dashboard-empty crm-dashboard-no-data">No hay registros comerciales para los filtros seleccionados.</p>
          )}
        </main>
      </div>
    </div>
  );
}
