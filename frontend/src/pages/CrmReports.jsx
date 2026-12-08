import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import Sidebar from '../components/Sidebar';
import { erpRequest } from '../config/erpApi';
import {
  ACTIVITY_TYPES,
  REPORT_COLUMNS,
  REPORT_FILE_NAMES,
  REPORT_FILTER_OPTIONS,
} from './crmReportColumns';
import './CrmReports.css';

const ROOT = '/api/erp/crm/reports';
const PAGE_SIZE = 25;
const EXPORT_PAGE_SIZE = 100;
const REPORTS = [
  { key: 'prospects', label: 'Prospectos' },
  { key: 'opportunities', label: 'Oportunidades' },
  { key: 'activities', label: 'Actividades' },
  { key: 'conversions', label: 'Conversiones' },
  { key: 'loss-reasons', label: 'Motivos de pérdida' },
  { key: 'activity-compliance', label: 'Cumplimiento de actividades' },
];
const ROW_KEY = {
  prospects: 'prospect_id',
  opportunities: 'opportunity_id',
  activities: 'activity_id',
  conversions: 'prospect_id',
  'loss-reasons': 'reason',
  'activity-compliance': 'metric',
};

function emptyFilters() {
  return { from: '', to: '', assigned_user_id: '', status: '', stage: '', activity_type: '' };
}

function queryParams(filters, page = 1, limit = PAGE_SIZE) {
  const params = { page, limit };
  for (const key of ['from', 'to', 'assigned_user_id', 'status', 'stage', 'activity_type']) {
    if (filters[key]) params[key] = filters[key];
  }
  return params;
}

function reportTitle(reportType) {
  return REPORTS.find((report) => report.key === reportType)?.label || 'Reporte';
}

function formatExportDate(value) {
  if (!value) return '';
  const [year, month, day] = value.split('-');
  return `${day}/${month}/${year}`;
}

function exportFilterSummary(reportType, filters, responsibleUsers) {
  const selected = [];
  if (filters.assigned_user_id) {
    const user = responsibleUsers.find((item) => String(item.id) === filters.assigned_user_id);
    selected.push(`Responsable: ${user?.username || 'seleccionado'}`);
  }
  if (filters.status) {
    const label = REPORT_FILTER_OPTIONS[reportType]?.find(([value]) => value === filters.status)?.[1];
    if (label) selected.push(`Estado: ${label}`);
  }
  if (filters.stage) {
    const label = REPORT_FILTER_OPTIONS.opportunities.find(([value]) => value === filters.stage)?.[1];
    if (label) selected.push(`Etapa: ${label}`);
  }
  if (filters.activity_type) {
    const label = ACTIVITY_TYPES.find(([value]) => value === filters.activity_type)?.[1];
    if (label) selected.push(`Tipo: ${label}`);
  }
  return selected.join(' · ') || 'Sin filtros adicionales';
}

export default function CrmReports() {
  const [reportType, setReportType] = useState('prospects');
  const [filters, setFilters] = useState(emptyFilters);
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [responsibleUsers, setResponsibleUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);
  const incompleteRange = Boolean(filters.from) !== Boolean(filters.to);
  const columns = REPORT_COLUMNS[reportType];

  useEffect(() => {
    const controller = new AbortController();
    erpRequest(`${ROOT}/options`, { signal: controller.signal })
      .then((result) => setResponsibleUsers(result.responsibleUsers || []))
      .catch((caught) => {
        if (caught?.code !== 'REQUEST_CANCELLED') setError(caught?.message || 'No se pudieron cargar los responsables.');
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (incompleteRange) return undefined;
    const controller = new AbortController();
    const params = queryParams(filters, page);
    erpRequest(`${ROOT}/${reportType}`, { params, signal: controller.signal })
      .then(setData)
      .catch((caught) => {
        if (caught?.code !== 'REQUEST_CANCELLED') {
          setError(caught?.message || 'No fue posible cargar el reporte.');
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [filters, incompleteRange, page, refreshKey, reportType]);

  const updateFilters = useCallback((update) => {
    setLoading(true);
    setError('');
    setPage(1);
    setData(null);
    setFilters(update);
  }, []);

  function changeReport(nextReport) {
    setLoading(true);
    setError('');
    setPage(1);
    setData(null);
    setFilters(emptyFilters());
    setReportType(nextReport);
  }

  function clearFilters() {
    updateFilters(emptyFilters());
  }

  function refresh() {
    setLoading(true);
    setError('');
    setData(null);
    setRefreshKey((key) => key + 1);
  }

  function changePage(nextPage) {
    setLoading(true);
    setData(null);
    setPage(nextPage);
  }

  async function exportExcel() {
    setExporting(true);
    setError('');
    try {
      const requestParams = queryParams(filters, 1, EXPORT_PAGE_SIZE);
      let firstPage = await erpRequest(`${ROOT}/${reportType}`, { params: requestParams });
      const rows = [...firstPage.rows];
      for (let currentPage = 2; currentPage <= firstPage.pages; currentPage += 1) {
        const nextPage = await erpRequest(`${ROOT}/${reportType}`, {
          params: queryParams(filters, currentPage, EXPORT_PAGE_SIZE),
        });
        rows.push(...nextPage.rows);
      }
      const { buildCrmReportWorkbook } = await import('./crmReportExcel');
      const workbook = await buildCrmReportWorkbook({
        title: reportTitle(reportType),
        columns,
        rows,
        period: filters.from && filters.to
          ? `Del ${formatExportDate(filters.from)} al ${formatExportDate(filters.to)}`
          : 'Todo el periodo',
        filters: exportFilterSummary(reportType, filters, responsibleUsers),
      });
      const blob = new Blob([workbook], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = REPORT_FILE_NAMES[reportType];
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => window.URL.revokeObjectURL(url), 0);
    } catch (caught) {
      setError(caught?.message || 'No fue posible generar el archivo de Excel.');
    } finally {
      setExporting(false);
    }
  }

  const summaries = useMemo(() => {
    if (!data?.summary) return [];
    if (reportType === 'conversions') {
      return [
        ['Prospectos convertidos', data.summary.convertedProspects],
        ['Clientes vinculados', data.summary.linkedCustomers],
        ['Oportunidades ganadas', data.summary.wonOpportunities],
      ];
    }
    if (reportType === 'loss-reasons') return [['Oportunidades perdidas', data.summary.totalLost]];
    if (reportType === 'activity-compliance') {
      return [
        ['Realizadas', data.summary.completed],
        ['Pendientes', data.summary.pending],
        ['Vencidas', data.summary.overdue],
        ['Canceladas', data.summary.cancelled],
        ['Cumplimiento', `${data.summary.complianceRate}%`],
      ];
    }
    return [];
  }, [data, reportType]);

  const isAggregated = reportType === 'activity-compliance';
  const displayRows = data?.rows || [];

  return (
    <div className="crm-page">
      <div className="crm-layout">
        <Sidebar />
        <main className="crm-content crm-reports-content">
          <header className="crm-header">
            <div>
              <span className="crm-eyebrow">Gestión comercial</span>
              <h1>Reportes CRM</h1>
              <p>Consulta y exporta información comercial según el periodo y responsable.</p>
            </div>
            <div className="crm-report-header-actions">
              <button type="button" className="crm-secondary" onClick={refresh} disabled={loading}>
                {loading ? 'Actualizando…' : 'Actualizar'}
              </button>
              <button type="button" className="crm-primary" onClick={exportExcel} disabled={exporting || loading || incompleteRange}>
                {exporting ? 'Preparando Excel…' : 'Exportar Excel'}
              </button>
            </div>
          </header>

          <nav className="crm-report-tabs" role="tablist" aria-label="Reportes comerciales">
            {REPORTS.map((report) => (
              <button
                type="button"
                role="tab"
                aria-selected={reportType === report.key}
                aria-controls="crm-report-content"
                id={`crm-report-tab-${report.key}`}
                className={reportType === report.key ? 'active' : ''}
                key={report.key}
                onClick={() => changeReport(report.key)}
              >
                {report.label}
              </button>
            ))}
          </nav>

          <section className="crm-report-filters" aria-label="Filtros de reportes">
            <label>
              Desde
              <input
                type="date"
                value={filters.from}
                max={filters.to || undefined}
                onChange={(event) => updateFilters((previous) => ({ ...previous, from: event.target.value }))}
              />
            </label>
            <label>
              Hasta
              <input
                type="date"
                value={filters.to}
                min={filters.from || undefined}
                onChange={(event) => updateFilters((previous) => ({ ...previous, to: event.target.value }))}
              />
            </label>
            {responsibleUsers.length > 0 && (
              <label>
                Responsable
                <select
                  value={filters.assigned_user_id}
                  onChange={(event) => updateFilters((previous) => ({ ...previous, assigned_user_id: event.target.value }))}
                >
                  <option value="">Todos</option>
                  {responsibleUsers.map((user) => (
                    <option key={user.id} value={user.id}>
                      {user.username}{user.active ? '' : ' (inactivo)'}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {reportType === 'prospects' && (
              <label>
                Estado
                <select value={filters.status} onChange={(event) => updateFilters((previous) => ({ ...previous, status: event.target.value }))}>
                  <option value="">Todos los estados</option>
                  {REPORT_FILTER_OPTIONS.prospects.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
            )}
            {reportType === 'opportunities' && (
              <label>
                Etapa
                <select value={filters.stage} onChange={(event) => updateFilters((previous) => ({ ...previous, stage: event.target.value }))}>
                  <option value="">Todas las etapas</option>
                  {REPORT_FILTER_OPTIONS.opportunities.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
            )}
            {reportType === 'activities' && (
              <>
                <label>
                  Estado
                  <select value={filters.status} onChange={(event) => updateFilters((previous) => ({ ...previous, status: event.target.value }))}>
                    <option value="">Todos los estados</option>
                    {REPORT_FILTER_OPTIONS.activities.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </select>
                </label>
                <label>
                  Tipo
                  <select value={filters.activity_type} onChange={(event) => updateFilters((previous) => ({ ...previous, activity_type: event.target.value }))}>
                    <option value="">Todos los tipos</option>
                    {ACTIVITY_TYPES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </select>
                </label>
              </>
            )}
            <div className="crm-report-filter-actions">
              <button type="button" className="crm-secondary" onClick={clearFilters}>Limpiar filtros</button>
            </div>
          </section>

          {incompleteRange && (
            <p className="crm-form-error" role="alert">Completa las dos fechas para aplicar el rango o elimina ambas.</p>
          )}
          {error && <div className="crm-error" role="alert">{error}</div>}

          {summaries.length > 0 && (
            <section className="crm-report-summary" aria-label={`Resumen: ${reportTitle(reportType)}`}>
              {summaries.map(([label, value, note]) => (
                <article className="crm-report-summary-card" key={label}>
                  <span>{label}</span>
                  <strong>{value}</strong>
                  {note && <small>{note}</small>}
                </article>
              ))}
            </section>
          )}

          <section
            id="crm-report-content"
            className="crm-panel crm-report-panel"
            role="tabpanel"
            aria-labelledby={`crm-report-tab-${reportType}`}
          >
            <div className="crm-report-panel-heading">
              <div>
                <h2>{reportTitle(reportType)}</h2>
                {data && !isAggregated && (
                  <span>{data.total} {reportType === 'loss-reasons' ? 'motivos' : 'registros'}</span>
                )}
              </div>
              <Link className="crm-link" to="/erp/crm">Volver al dashboard</Link>
            </div>
            {incompleteRange ? (
              <div className="crm-empty">Completa el rango de fechas para consultar el reporte.</div>
            ) : loading && !data ? (
              <div className="crm-loading" role="status">Cargando reporte…</div>
            ) : !data || displayRows.length === 0 ? (
              <div className="crm-empty">No hay registros para los filtros seleccionados.</div>
            ) : (
              <>
                {isAggregated ? (
                  <div className="crm-report-metric-rows">
                    {displayRows.map((row) => (
                      <article key={row.metric}>
                        <span>{row.metric}</span>
                        <strong>{columns.find((column) => column.label === 'Cantidad')?.value(row) || '—'}</strong>
                      </article>
                    ))}
                  </div>
                ) : (
                  <div className="crm-table-wrap">
                    <table className="crm-table crm-report-table">
                      <thead>
                        <tr>{columns.map((column) => <th key={column.label}>{column.label}</th>)}</tr>
                      </thead>
                      <tbody>
                        {displayRows.map((row) => (
                          <tr key={row[ROW_KEY[reportType]]}>
                            {columns.map((column) => <td key={column.label}>{column.value(row)}</td>)}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                {!isAggregated && (
                  <div className="crm-pager">
                    <span>Página {data.page} de {data.pages}</span>
                    <div className="crm-report-pager-actions">
                      <button type="button" className="crm-secondary" onClick={() => changePage(Math.max(1, data.page - 1))} disabled={loading || data.page <= 1}>Anterior</button>
                      <button type="button" className="crm-secondary" onClick={() => changePage(Math.min(data.pages, data.page + 1))} disabled={loading || data.page >= data.pages}>Siguiente</button>
                    </div>
                  </div>
                )}
              </>
            )}
          </section>
        </main>
      </div>
    </div>
  );
}
