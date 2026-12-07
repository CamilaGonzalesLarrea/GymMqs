import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Sidebar from '../components/Sidebar';
import { erpRequest } from '../config/erpApi';
import { apiDateTime, trimmed } from './crmActivityForm';
import './CrmActivities.css';

const ROOT = '/api/erp/crm/activities';
const EMPTY_FORM = { prospect_id: '', opportunity_id: '', activity_type: 'CALL', subject: '', scheduled_at: '', assigned_user_id: '', notes: '' };

function roleInfo() {
  try {
    const role = String(JSON.parse(localStorage.getItem('user') || 'null')?.role || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
    return { canWrite: ['administrador', 'admin', 'recepcionista', 'recepcion'].includes(role), canRead: ['administrador', 'admin', 'recepcionista', 'recepcion', 'director', 'direccion'].includes(role) };
  } catch { return { canWrite: false, canRead: false }; }
}

function errorMessage(error) {
  if (error instanceof TypeError) return 'No fue posible procesar los datos de la actividad. Verifica los campos e inténtalo nuevamente.';
  return error?.message || 'No fue posible completar la operación.';
}
function dateLabel(value) {
  if (!value) return '-';
  const date = new Date(String(value).replace(' ', 'T'));
  return Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat('es-BO', { dateStyle: 'short', timeStyle: 'short' }).format(date) : '-';
}

export default function CrmActivities() {
  const permissions = useMemo(roleInfo, []);
  const [options, setOptions] = useState({ prospects: [], opportunities: [], responsible_users: [], types: [], results: [] });
  const [filters, setFilters] = useState({ search: '', assigned_user_id: '', status: '', activity_type: '', from: '', to: '' });
  const [data, setData] = useState({ items: [], summary: {}, total: 0, pages: 1 });
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [modal, setModal] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [formErrors, setFormErrors] = useState({});
  const [modalError, setModalError] = useState('');
  const [saving, setSaving] = useState(false);
  const [history, setHistory] = useState([]);
  const modalRef = useRef(null);

  useEffect(() => {
    if (!modal) return undefined;
    modalRef.current?.focus();
    const escape = (event) => { if (event.key === 'Escape' && !saving) setModal(null); };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [modal, saving]);

  const load = useCallback(async (signal) => {
    setLoading(true); setError('');
    try {
      const params = { page, limit: 15 };
      Object.entries(filters).forEach(([key, value]) => { if (value) params[key] = value; });
      setData(await erpRequest(ROOT, { params, signal }));
    } catch (caught) { if (caught?.code !== 'REQUEST_CANCELLED') setError(errorMessage(caught)); }
    finally { setLoading(false); }
  }, [filters, page]);

  useEffect(() => {
    const controller = new AbortController();
    erpRequest(`${ROOT}/options`, { signal: controller.signal }).then(setOptions).catch((caught) => { if (caught?.code !== 'REQUEST_CANCELLED') setError(errorMessage(caught)); });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    Promise.resolve().then(() => { if (!controller.signal.aborted) load(controller.signal); });
    return () => controller.abort();
  }, [load]);

  function openCreate() {
    setForm({ ...EMPTY_FORM, assigned_user_id: String(JSON.parse(localStorage.getItem('user') || '{}')?.id || '') });
    setFormErrors({}); setModalError(''); setModal({ type: 'form', title: 'Nueva actividad' });
  }

  async function openHistory(activity) {
    setModalError('');
    try { setHistory(await erpRequest(`${ROOT}/${activity.activity_id}/history`)); setModal({ type: 'history', title: 'Historial de la actividad', item: activity }); }
    catch (caught) { setModalError(errorMessage(caught)); }
  }

  function openAction(activity, type) {
    setForm({
      ...EMPTY_FORM,
      prospect_id: String(activity.prospect_id),
      opportunity_id: activity.opportunity_id ? String(activity.opportunity_id) : '',
      activity_type: activity.activity_type,
      subject: activity.subject || '',
      scheduled_at: activity.scheduled_at ? String(activity.scheduled_at).replace(' ', 'T').slice(0, 16) : '',
      assigned_user_id: String(activity.assigned_user_id),
      notes: activity.notes || '',
      result: '',
      result_detail: '',
      completed_at: '',
      reason: '',
    });
    setFormErrors({}); setModalError('');
    setModal({ type, title: type === 'complete' ? 'Completar actividad' : type === 'reschedule' ? 'Reprogramar actividad' : type === 'cancel' ? 'Cancelar actividad' : type === 'follow' ? 'Crear seguimiento' : 'Editar actividad', item: activity });
  }

  function validateBasic() {
    const errors = {};
    if (!form.prospect_id) errors.prospect_id = 'Selecciona un prospecto.';
    if (!form.activity_type) errors.activity_type = 'Selecciona el tipo de actividad.';
    if (!trimmed(form.subject)) errors.subject = 'El asunto es obligatorio.';
    if (!trimmed(form.scheduled_at)) errors.scheduled_at = 'Selecciona fecha y hora.';
    if (!form.assigned_user_id) errors.assigned_user_id = 'Selecciona un responsable.';
    return errors;
  }

  async function submit(event) {
    event.preventDefault();
    if (saving) return;
    const errors = validateBasic(); setFormErrors(errors); setModalError('');
    if (Object.keys(errors).length) return;
    setSaving(true);
    try {
      const body = {
        prospect_id: Number(form.prospect_id),
        opportunity_id: form.opportunity_id ? Number(form.opportunity_id) : null,
        activity_type: form.activity_type,
        subject: trimmed(form.subject),
        scheduled_at: apiDateTime(form.scheduled_at),
        assigned_user_id: Number(form.assigned_user_id),
        notes: trimmed(form.notes) || null,
      };
      if (modal.type === 'form') await erpRequest(ROOT, { method: 'POST', body });
      else await erpRequest(`${ROOT}/${modal.item.activity_id}`, { method: 'PATCH', body });
      setSuccess(modal.type === 'form' ? 'Actividad programada correctamente.' : 'Actividad actualizada correctamente.');
      setModal(null); await load();
    } catch (caught) { setModalError(errorMessage(caught)); }
    finally { setSaving(false); }
  }

  async function actionSubmit(event) {
    event.preventDefault();
    if (saving) return;
    setSaving(true); setModalError(''); setFormErrors({});
    try {
      if (modal.type === 'complete') {
        const errors = {};
        if (typeof form.result !== 'string' || !form.result) errors.result = 'Selecciona un resultado.';
        if (form.result === 'OTHER' && !trimmed(form.result_detail)) errors.result_detail = 'Describe el resultado obtenido.';
        if (Object.keys(errors).length) {
          setFormErrors(errors);
          setSaving(false);
          return;
        }
        await erpRequest(`${ROOT}/${modal.item.activity_id}/complete`, {
          method: 'POST',
          body: {
            result: form.result,
            result_detail: form.result === 'OTHER' ? trimmed(form.result_detail) : null,
            notes: trimmed(form.notes) || null,
            completed_at: trimmed(form.completed_at) || undefined,
          },
        });
        setSuccess('Actividad completada correctamente.');
      } else if (modal.type === 'reschedule') {
        if (!trimmed(form.reason)) {
          setFormErrors({ reason: 'El motivo de reprogramación es obligatorio.' });
          setSaving(false);
          return;
        }
        if (!trimmed(form.scheduled_at)) {
          setFormErrors({ scheduled_at: 'Selecciona la nueva fecha y hora.' });
          setSaving(false);
          return;
        }
        await erpRequest(`${ROOT}/${modal.item.activity_id}/reschedule`, { method: 'POST', body: { scheduled_at: apiDateTime(form.scheduled_at), reason: trimmed(form.reason) } });
        setSuccess('Actividad reprogramada correctamente.');
      } else if (modal.type === 'cancel') {
        if (!trimmed(form.reason)) {
          setFormErrors({ reason: 'El motivo de cancelación es obligatorio.' });
          setSaving(false);
          return;
        }
        await erpRequest(`${ROOT}/${modal.item.activity_id}/cancel`, { method: 'POST', body: { reason: trimmed(form.reason) } });
        setSuccess('Actividad cancelada correctamente.');
      } else if (modal.type === 'follow') {
        const basic = validateBasic(); setFormErrors(basic); if (Object.keys(basic).length) { setSaving(false); return; }
        await erpRequest(`${ROOT}/${modal.item.activity_id}/follow-up`, { method: 'POST', body: { activity_type: form.activity_type, subject: trimmed(form.subject), scheduled_at: apiDateTime(form.scheduled_at), assigned_user_id: Number(form.assigned_user_id), notes: trimmed(form.notes) || null } });
        setSuccess('Seguimiento creado correctamente.');
      }
      setModal(null); await load();
    } catch (caught) { setModalError(errorMessage(caught)); }
    finally { setSaving(false); }
  }

  function closeModal() { if (!saving) setModal(null); }
  const summary = data.summary || {};
  const statusLabel = (row) => row.display_status === 'OVERDUE' ? 'Vencida' : row.status === 'COMPLETED' ? 'Completada' : row.status === 'CANCELLED' ? 'Cancelada' : 'Pendiente';
  const statusClass = (row) => row.display_status?.toLowerCase() || row.status.toLowerCase();

  return (
    <main className="crm-page"><div className="crm-layout"><Sidebar /><section className="crm-content">
      <header className="crm-header"><div><span className="crm-eyebrow">Gimnasio MQS · CRM</span><h1>Agenda de actividades</h1><p>Programación y seguimiento de actividades comerciales.</p></div>{permissions.canWrite && <button className="crm-primary" type="button" onClick={openCreate}>+ Nueva actividad</button>}</header>
      {error && <div className="crm-error" role="alert">{error}</div>}
      {success && <div className="crm-success" role="status">{success}</div>}
      <section className="crm-cards" aria-label="Indicadores de actividades">
        <article className="crm-card"><span>Actividades pendientes</span><strong>{summary.PENDING || 0}</strong></article>
        <article className="crm-card"><span>Actividades completadas</span><strong>{summary.COMPLETED || 0}</strong></article>
        <article className="crm-card"><span>Actividades vencidas</span><strong>{summary.OVERDUE || 0}</strong></article>
        <article className="crm-card"><span>Actividades canceladas</span><strong>{summary.CANCELLED || 0}</strong></article>
      </section>
      <section className="crm-panel">
        <div className="crm-filters crm-activity-filters">
          <input value={filters.search} onChange={(e) => setFilters({ ...filters, search: e.target.value })} placeholder="Buscar prospecto o asunto" />
          <select value={filters.assigned_user_id} onChange={(e) => setFilters({ ...filters, assigned_user_id: e.target.value })}><option value="">Todos los responsables</option>{options.responsible_users.map((u) => <option key={u.id_user} value={u.id_user}>{u.username}</option>)}</select>
          <select value={filters.status} onChange={(e) => setFilters({ ...filters, status: e.target.value })}><option value="">Todos los estados</option><option value="PENDING">Pendiente</option><option value="OVERDUE">Vencida</option><option value="COMPLETED">Completada</option><option value="CANCELLED">Cancelada</option></select>
          <select value={filters.activity_type} onChange={(e) => setFilters({ ...filters, activity_type: e.target.value })}><option value="">Todos los tipos</option>{options.types.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}</select>
          <input type="date" value={filters.from} onChange={(e) => setFilters({ ...filters, from: e.target.value })} aria-label="Fecha inicial" />
          <input type="date" value={filters.to} onChange={(e) => setFilters({ ...filters, to: e.target.value })} aria-label="Fecha final" />
          <button className="crm-secondary" type="button" onClick={() => { setFilters({ search: '', assigned_user_id: '', status: '', activity_type: '', from: '', to: '' }); setPage(1); }}>Limpiar</button>
        </div>
        {loading ? <div className="crm-loading">Cargando actividades...</div> : (
          <div className="crm-table-wrap"><table className="crm-table"><thead><tr><th>Fecha y hora</th><th>Tipo</th><th>Prospecto</th><th>Asunto</th><th>Responsable</th><th>Estado</th><th>Acciones</th></tr></thead><tbody>
            {data.items.map((row) => <tr key={row.activity_id}><td>{dateLabel(row.scheduled_at)}</td><td>{options.types.find((t) => t.value === row.activity_type)?.label || row.activity_type}</td><td>{row.prospect_name}</td><td>{row.subject || '-'}</td><td>{row.responsible_name}</td><td><span className={`crm-status crm-status-${statusClass(row)}`}>{statusLabel(row)}</span></td><td><div className="crm-actions">
              {permissions.canWrite && row.status === 'PENDING' && <><button className="crm-link" type="button" onClick={() => openAction(row, 'complete')}>Completar</button><button className="crm-link" type="button" onClick={() => openAction(row, 'reschedule')}>Reprogramar</button><button className="crm-link" type="button" onClick={() => openAction(row, 'cancel')}>Cancelar</button></>}
              {permissions.canWrite && row.status === 'COMPLETED' && <button className="crm-link" type="button" onClick={() => openAction(row, 'follow')}>Seguimiento</button>}
              <button className="crm-link" type="button" onClick={() => openHistory(row)}>Historial</button>
            </div></td></tr>)}
          </tbody></table></div>
        )}
        {!loading && data.items.length === 0 && <div className="crm-empty">No existen actividades con los filtros seleccionados.</div>}
      </section>

      {modal && <div className="crm-modal-backdrop" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) closeModal(); }}><section ref={modalRef} tabIndex={-1} className="crm-modal crm-modal-small" role="dialog" aria-modal="true" aria-label={modal.title}>
        <header className="crm-modal-header"><h2>{modal.title}</h2><button className="crm-secondary" type="button" onClick={closeModal}>Cerrar</button></header>
        <div className="crm-modal-body">
          {modalError && <div className="crm-form-error crm-modal-error" role="alert">{modalError}</div>}
          {modal.type === 'history' ? (history.length ? <ul className="crm-history">{history.map((row) => <li key={row.activity_history_id}><strong>{row.action_type}</strong><br />{row.reason || '-'}<br /><small>{row.username} · {dateLabel(row.changed_at)}</small></li>)}</ul> : <div className="crm-empty">No hay cambios registrados.</div>) : (
            <form className="crm-form" noValidate onSubmit={['form', 'edit', 'follow'].includes(modal.type) ? (modal.type === 'follow' ? actionSubmit : submit) : actionSubmit}>
              {['form', 'edit', 'follow'].includes(modal.type) && <>
                {modal.type !== 'follow' && <div className="crm-field"><label>Prospecto *</label><select value={form.prospect_id} onChange={(e) => setForm({ ...form, prospect_id: e.target.value, opportunity_id: '' })} disabled={modal.type === 'edit'}><option value="">Seleccionar prospecto</option>{options.prospects.map((p) => <option key={p.prospect_id} value={p.prospect_id}>{p.prospect_name}</option>)}</select>{formErrors.prospect_id && <span className="crm-field-error">{formErrors.prospect_id}</span>}</div>}
                {modal.type !== 'follow' && <div className="crm-field"><label>Oportunidad relacionada</label><select value={form.opportunity_id} onChange={(e) => setForm({ ...form, opportunity_id: e.target.value })}><option value="">Sin oportunidad</option>{options.opportunities.filter((o) => String(o.prospect_id) === String(form.prospect_id)).map((o) => <option key={o.opportunity_id} value={o.opportunity_id}>Oportunidad #{o.opportunity_id}</option>)}</select></div>}
                <div className="crm-field"><label>Tipo de actividad *</label><select value={form.activity_type} onChange={(e) => setForm({ ...form, activity_type: e.target.value })}>{options.types.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}</select></div>
                <div className="crm-field crm-field-full"><label>Asunto *</label><input value={form.subject} maxLength={255} onChange={(e) => setForm({ ...form, subject: e.target.value })} />{formErrors.subject && <span className="crm-field-error">{formErrors.subject}</span>}</div>
                <div className="crm-field"><label>Fecha y hora *</label><input type="datetime-local" value={form.scheduled_at} onChange={(e) => setForm({ ...form, scheduled_at: e.target.value })} />{formErrors.scheduled_at && <span className="crm-field-error">{formErrors.scheduled_at}</span>}</div>
                <div className="crm-field"><label>Responsable *</label><select value={form.assigned_user_id} onChange={(e) => setForm({ ...form, assigned_user_id: e.target.value })}><option value="">Seleccionar responsable</option>{options.responsible_users.map((u) => <option key={u.id_user} value={u.id_user}>{u.username}</option>)}</select>{formErrors.assigned_user_id && <span className="crm-field-error">{formErrors.assigned_user_id}</span>}</div>
                <div className="crm-field crm-field-full"><label>Observaciones</label><textarea value={form.notes} maxLength={5000} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></div>
              </>}
              {modal.type === 'complete' && <>
                <div className="crm-field crm-field-full"><label>Resultado *</label><select value={form.result || ''} onChange={(e) => setForm({ ...form, result: e.target.value })}><option value="">Seleccionar resultado</option>{options.results.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}</select></div>
                {form.result === 'OTHER' && <div className="crm-field crm-field-full"><label>Describe el resultado *</label><input value={form.result_detail || ''} onChange={(e) => setForm({ ...form, result_detail: e.target.value })} /></div>}
                <div className="crm-field crm-field-full"><label>Observaciones del contacto</label><textarea value={form.notes || ''} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></div>
                <div className="crm-field crm-field-full"><label>Fecha y hora de realización</label><input type="datetime-local" value={form.completed_at || ''} onChange={(e) => setForm({ ...form, completed_at: e.target.value })} /></div>
              </>}
              {modal.type === 'reschedule' && <><div className="crm-field"><label>Nueva fecha y hora *</label><input type="datetime-local" value={form.scheduled_at} onChange={(e) => setForm({ ...form, scheduled_at: e.target.value })} /></div><div className="crm-field crm-field-full"><label>Motivo *</label><textarea value={form.reason || ''} onChange={(e) => setForm({ ...form, reason: e.target.value })} /></div></>}
              {modal.type === 'cancel' && <div className="crm-field crm-field-full"><label>Motivo *</label><textarea value={form.reason || ''} onChange={(e) => setForm({ ...form, reason: e.target.value })} /></div>}
              <div className="crm-modal-footer crm-field-full"><button className="crm-secondary" type="button" onClick={closeModal} disabled={saving}>Cancelar</button><button className="crm-primary" type="submit" disabled={saving}>{saving ? 'Guardando...' : modal.type === 'complete' ? 'Completar' : modal.type === 'reschedule' ? 'Reprogramar' : modal.type === 'cancel' ? 'Cancelar actividad' : modal.type === 'follow' ? 'Crear seguimiento' : modal.type === 'edit' ? 'Guardar cambios' : 'Guardar actividad'}</button></div>
            </form>
          )}
        </div>
      </section></div>}
    </section></div></main>
  );
}
