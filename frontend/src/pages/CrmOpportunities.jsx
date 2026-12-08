import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import CrmActivityForm from '../components/CrmActivityForm';
import CrmActivityHistory from '../components/CrmActivityHistory';
import Sidebar from '../components/Sidebar';
import { erpRequest } from '../config/erpApi';
import { trapModalTab } from '../components/crmModalKeyboard';
import './CrmOpportunities.css';

const ROOT = '/api/erp/crm/opportunities';
const PAGE_SIZE = 15;
const STAGES = [
  ['NEW', 'Nuevo'],
  ['CONTACTED', 'Contactado'],
  ['VISIT_SCHEDULED', 'Visita programada'],
  ['ENROLLMENT_PENDING', 'Inscripción en trámite'],
  ['WON', 'Ganada'],
  ['LOST', 'Perdida'],
];
const MEMBERSHIP_STATUSES = { PENDING: 'Pendiente de pago', ACTIVE: 'Activa', SCHEDULED: 'Programada', EXPIRED: 'Vencida', CANCELLED: 'Cancelada' };
const PAYMENT_STATUSES = { REGISTERED: 'Registrado', CANCELLED: 'Cancelado' };
const EMPTY_FORM = { prospect_id: '', plan_id: '', assigned_user_id: '', notes: '' };

function stageLabel(stage) {
  return STAGES.find(([value]) => value === stage)?.[1] || 'Etapa no disponible';
}

function roleInfo() {
  try {
    const user = JSON.parse(localStorage.getItem('user') || 'null');
    const role = String(user?.role || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
    return {
      canWrite: ['administrador', 'admin', 'recepcionista', 'recepcion'].includes(role),
      canRead: ['administrador', 'admin', 'recepcionista', 'recepcion', 'director', 'direccion'].includes(role),
    };
  } catch { return { canWrite: false, canRead: false }; }
}

function validId(value) {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 && id <= 2147483647;
}

function dateLabel(value) {
  if (!value) return '-';
  const date = new Date(String(value).replace(' ', 'T'));
  return Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat('es-BO', { dateStyle: 'short', timeStyle: 'short' }).format(date) : '-';
}

function moneyLabel(value) {
  const amount = Number(value);
  return Number.isFinite(amount)
    ? new Intl.NumberFormat('es-BO', { style: 'currency', currency: 'BOB', minimumFractionDigits: 2 }).format(amount)
    : 'Bs 0.00';
}

function errorMessage(error) {
  return typeof error?.message === 'string' && error.message.trim() ? error.message : 'No fue posible completar la operación.';
}

export default function CrmOpportunities() {
  const permissions = useMemo(() => roleInfo(), []);
  const [options, setOptions] = useState({ prospects: [], plans: [], responsible_users: [] });
  const [filters, setFilters] = useState({ search: '', plan_id: '', stage: '', assigned_user_id: '' });
  const [page, setPage] = useState(1);
  const [data, setData] = useState({ items: [], total: 0, pages: 1, summary: {} });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [modal, setModal] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [formErrors, setFormErrors] = useState({});
  const [modalError, setModalError] = useState('');
  const [saving, setSaving] = useState(false);
  const [history, setHistory] = useState([]);
  const [linkableMemberships, setLinkableMemberships] = useState([]);
  const [stageValue, setStageValue] = useState('');
  const [stageReason, setStageReason] = useState('');
  const [lossReason, setLossReason] = useState('');
  const [membershipId, setMembershipId] = useState('');
  const [activityHistory, setActivityHistory] = useState([]);
  const [activitySuccess, setActivitySuccess] = useState('');
  const modalRef = useRef(null);

  useEffect(() => {
    if (!modal) return undefined;
    modalRef.current?.focus();
    const handleKeyDown = (event) => {
      if (event.key === 'Escape' && !saving) setModal(null);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [modal, saving]);

  const load = useCallback(async (signal) => {
    setLoading(true);
    setError('');
    try {
      const params = { page, limit: PAGE_SIZE };
      Object.entries(filters).forEach(([key, value]) => { if (value !== '') params[key] = value; });
      setData(await erpRequest(ROOT, { params, signal }));
    } catch (caught) {
      if (caught?.code !== 'REQUEST_CANCELLED') setError(errorMessage(caught));
    } finally {
      setLoading(false);
    }
  }, [filters, page]);

  useEffect(() => {
    const controller = new AbortController();
    erpRequest(`${ROOT}/options`, { signal: controller.signal })
      .then(setOptions)
      .catch((caught) => { if (caught?.code !== 'REQUEST_CANCELLED') setError(errorMessage(caught)); });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    Promise.resolve().then(() => { if (!controller.signal.aborted) load(controller.signal); });
    return () => controller.abort();
  }, [load]);

  function openCreate() {
    setForm({ ...EMPTY_FORM, assigned_user_id: String(JSON.parse(localStorage.getItem('user') || '{}')?.id || '') });
    setFormErrors({});
    setModalError('');
    setModal({ type: 'form', title: 'Nueva oportunidad' });
  }

  function validateCreate() {
    const errors = {};
    if (!validId(form.prospect_id)) errors.prospect_id = 'Selecciona un prospecto.';
    if (!validId(form.plan_id)) errors.plan_id = 'Selecciona un plan.';
    if (!validId(form.assigned_user_id)) errors.assigned_user_id = 'Selecciona un responsable.';
    return errors;
  }

  function updateForm(field, value) {
    setForm((current) => ({ ...current, [field]: value }));
    setFormErrors((current) => {
      if (!current[field]) return current;
      const next = { ...current };
      delete next[field];
      return next;
    });
    setModalError('');
  }

  async function openDetail(item) {
    setModalError('');
    setActivitySuccess('');
    setError('');
    try {
      const detail = await erpRequest(`${ROOT}/${item.opportunity_id}`);
      setStageValue({
        NEW: 'CONTACTED',
        CONTACTED: 'VISIT_SCHEDULED',
        VISIT_SCHEDULED: 'ENROLLMENT_PENDING',
      }[detail.stage] || '');
      setStageReason('');
      setLossReason(detail.loss_reason || '');
      setMembershipId(detail.membership_id ? String(detail.membership_id) : '');
      setActivityHistory(await erpRequest(`/api/erp/crm/activities/opportunity/${item.opportunity_id}`));
      setModal({ type: 'detail', title: 'Detalle de oportunidad', item: detail });
    } catch (caught) { setError(errorMessage(caught)); }
  }

  function openActivitySchedule() {
    setModalError('');
    setActivitySuccess('');
    setModal({ type: 'schedule', title: 'Programar actividad', item: modal.item });
  }

  async function activityCreated() {
    const opportunityId = modal.item.opportunity_id;
    setModalError('');
    try {
      setActivityHistory(await erpRequest(`/api/erp/crm/activities/opportunity/${opportunityId}`));
    } catch (caught) {
      setModalError(errorMessage(caught));
    }
    setActivitySuccess('Actividad programada correctamente.');
    setModal({ type: 'detail', title: 'Detalle de oportunidad', item: modal.item });
  }

  async function openEdit(item) {
    try {
      const detail = await erpRequest(`${ROOT}/${item.opportunity_id}`);
      setForm({ prospect_id: String(detail.prospect_id), plan_id: String(detail.plan_id), assigned_user_id: String(detail.assigned_user_id), notes: detail.notes || '' });
      setFormErrors({});
      setModalError('');
      setModal({ type: 'edit', title: 'Editar oportunidad', item: detail });
    } catch (caught) { setError(errorMessage(caught)); }
  }

  async function openHistory(item) {
    try {
      const detail = await erpRequest(`${ROOT}/${item.opportunity_id}`);
      setHistory(await erpRequest(`${ROOT}/${item.opportunity_id}/history`));
      setModal({ type: 'history', title: 'Historial de la oportunidad', item: detail });
    } catch (caught) { setError(errorMessage(caught)); }
  }

  async function openWon(item) {
    setModalError('');
    setMembershipId('');
    setLinkableMemberships([]);
    try {
      const detail = await erpRequest(`${ROOT}/${item.opportunity_id}`);
      setModal({ type: 'won', title: 'Cerrar oportunidad como ganada', item: detail });
      const memberships = await erpRequest(`${ROOT}/${item.opportunity_id}/linkable-memberships`);
      setLinkableMemberships(memberships);
    } catch (caught) { setModalError(errorMessage(caught)); }
  }

  function openLost(item) {
    setLossReason('');
    setModalError('');
    setModal({ type: 'lost', title: 'Cerrar oportunidad como perdida', item });
  }

  async function saveCreate(event) {
    event.preventDefault();
    if (saving) return;
    const errors = validateCreate();
    setFormErrors(errors);
    setModalError('');
    if (Object.keys(errors).length) return;
    setSaving(true);
    try {
      await erpRequest(ROOT, {
        method: 'POST',
        body: {
          prospect_id: Number(form.prospect_id),
          plan_id: Number(form.plan_id),
          assigned_user_id: Number(form.assigned_user_id),
          notes: form.notes.trim() || null,
        },
      });
      setSuccess('Oportunidad registrada correctamente.');
      setModal(null);
      setPage(1);
      await load();
    } catch (caught) { setModalError(errorMessage(caught)); }
    finally { setSaving(false); }
  }

  async function saveEdit(event) {
    event.preventDefault();
    if (saving) return;
    const assigned = Number(form.assigned_user_id);
    if (!validId(assigned)) {
      setFormErrors({ assigned_user_id: 'Selecciona un responsable.' });
      return;
    }
    setSaving(true);
    setModalError('');
    try {
      await erpRequest(`${ROOT}/${modal.item.opportunity_id}`, {
        method: 'PATCH',
        body: { assigned_user_id: assigned, notes: form.notes.trim() || null },
      });
      setSuccess('Oportunidad actualizada correctamente.');
      setModal(null);
      await load();
    } catch (caught) { setModalError(errorMessage(caught)); }
    finally { setSaving(false); }
  }

  async function changeStage(event) {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setModalError('');
    try {
      await erpRequest(`${ROOT}/${modal.item.opportunity_id}/stage`, {
        method: 'PATCH',
        body: { stage: stageValue, change_reason: stageReason.trim() || null },
      });
      setSuccess('Etapa actualizada correctamente.');
      setModal(null);
      await load();
    } catch (caught) { setModalError(errorMessage(caught)); }
    finally { setSaving(false); }
  }

  async function closeLost(event) {
    event.preventDefault();
    if (saving) return;
    if (!lossReason.trim()) {
      setFormErrors({ loss_reason: 'El motivo de la pérdida es obligatorio.' });
      setModalError('');
      return;
    }
    setSaving(true);
    setModalError('');
    try {
      await erpRequest(`${ROOT}/${modal.item.opportunity_id}/close-lost`, {
        method: 'POST',
        body: { loss_reason: lossReason.trim(), change_reason: lossReason.trim() },
      });
      setSuccess('Oportunidad cerrada como perdida.');
      setModal(null);
      await load();
    } catch (caught) { setModalError(errorMessage(caught)); }
    finally { setSaving(false); }
  }

  async function closeWon(event) {
    event.preventDefault();
    if (saving) return;
    if (!validId(membershipId)) {
      setFormErrors({ membership_id: 'Selecciona una membresía vinculable.' });
      return;
    }
    setSaving(true);
    setModalError('');
    try {
      await erpRequest(`${ROOT}/${modal.item.opportunity_id}/close-won`, {
        method: 'POST',
        body: { membership_id: Number(membershipId), change_reason: 'Cierre ganado con membresía y pago válidos' },
      });
      setSuccess('Oportunidad cerrada como ganada.');
      setModal(null);
      await load();
    } catch (caught) { setModalError(errorMessage(caught)); }
    finally { setSaving(false); }
  }

  function closeModal() { if (!saving) setModal(null); }

  const summary = data.summary || {};
  return (
    <main className="crm-op-page">
      <div className="crm-op-layout">
        <Sidebar />
        <section className="crm-op-content">
          <header className="crm-op-header">
            <div>
              <span className="crm-op-eyebrow">Gimnasio MQS · CRM</span>
              <h1>Oportunidades comerciales</h1>
              <p>Seguimiento comercial de prospectos por etapa.</p>
            </div>
            {permissions.canWrite && (
              <button className="crm-op-primary" type="button" onClick={openCreate}>+ Nueva oportunidad</button>
            )}
          </header>

          {success && <div className="crm-op-success" role="status">{success}</div>}
          {error && <div className="crm-op-error" role="alert">{error}</div>}

          <div className="crm-op-panel">
            <div className="crm-op-filters">
              <input value={filters.search} onChange={(event) => { setFilters((current) => ({ ...current, search: event.target.value })); setPage(1); }} placeholder="Buscar por nombre o apellido" aria-label="Buscar prospecto" />
              <select value={filters.plan_id} onChange={(event) => { setFilters((current) => ({ ...current, plan_id: event.target.value })); setPage(1); }} aria-label="Filtrar por plan">
                <option value="">Todos los planes</option>
                {options.plans.map((plan) => <option key={plan.id_plan} value={plan.id_plan}>{plan.plan_name}</option>)}
              </select>
              <select value={filters.stage} onChange={(event) => { setFilters((current) => ({ ...current, stage: event.target.value })); setPage(1); }} aria-label="Filtrar por etapa">
                <option value="">Todas las etapas</option>
                {STAGES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
              <select value={filters.assigned_user_id} onChange={(event) => { setFilters((current) => ({ ...current, assigned_user_id: event.target.value })); setPage(1); }} aria-label="Filtrar por responsable">
                <option value="">Todos los responsables</option>
                {options.responsible_users.map((user) => <option key={user.id_user} value={user.id_user}>{user.username}</option>)}
              </select>
              <button className="crm-op-secondary" type="button" onClick={() => { setFilters({ search: '', plan_id: '', stage: '', assigned_user_id: '' }); setPage(1); }}>Limpiar filtros</button>
            </div>

            {loading ? <div className="crm-op-empty">Cargando oportunidades...</div> : (
              <div className="crm-op-board" aria-label="Tablero de oportunidades comerciales">
                {STAGES.map(([stage, label]) => {
                  const items = data.items.filter((item) => item.stage === stage);
                  return (
                    <section className={`crm-op-column crm-op-${stage.toLowerCase()}`} key={stage}>
                      <header>
                        <h2>{label}</h2>
                        <span>{summary[stage] || items.length}</span>
                      </header>
                      <div className="crm-op-cards">
                        {items.length === 0 ? <div className="crm-op-no-cards">Sin oportunidades</div> : items.map((item) => (
                          <article className="crm-op-card" key={item.opportunity_id}>
                            <button type="button" className="crm-op-card-main" onClick={() => openDetail(item)}>
                              <h3>{item.prospect_name}</h3>
                              <p className="crm-op-plan">{item.plan_name}</p>
                              <strong>{moneyLabel(item.estimated_amount)}</strong>
                              <dl>
                                <div><dt>Responsable</dt><dd>{item.responsible_name}</dd></div>
                                <div><dt>Registro</dt><dd>{dateLabel(item.created_at)}</dd></div>
                              </dl>
                              <p className="crm-op-note">{item.notes || 'Sin observaciones comerciales.'}</p>
                              <span className="crm-op-action">Sin actividad programada</span>
                            </button>
                            {permissions.canWrite && (
                              <div className="crm-op-card-actions">
                                <button type="button" onClick={() => openEdit(item)}>Editar</button>
                                <button type="button" onClick={() => openHistory(item)}>Historial</button>
                              </div>
                            )}
                          </article>
                        ))}
                      </div>
                    </section>
                  );
                })}
              </div>
            )}
            {data.pages > 1 && (
              <div className="crm-op-pagination">
                <button className="crm-op-secondary" type="button" disabled={page <= 1} onClick={() => setPage((current) => current - 1)}>Anterior</button>
                <span>Pagina {page} de {data.pages}</span>
                <button className="crm-op-secondary" type="button" disabled={page >= data.pages} onClick={() => setPage((current) => current + 1)}>Siguiente</button>
              </div>
            )}
          </div>
        </section>
      </div>

      {modal && (
        <div className="crm-op-modal-bg" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) closeModal(); }}>
          <div className="crm-op-modal" role="dialog" aria-modal="true" aria-label={modal.title} tabIndex="-1" ref={modalRef} onKeyDown={(event) => trapModalTab(event, modalRef.current)}>
            <div className="crm-op-modal-header"><h2>{modal.title}</h2><button type="button" onClick={closeModal} disabled={saving} aria-label="Cerrar">×</button></div>
            {modalError && <div className="crm-op-modal-error" role="alert">{modalError}</div>}

            {modal.type === 'form' && (
              <form className="crm-op-form" onSubmit={saveCreate} noValidate>
                <label>Prospecto<select value={form.prospect_id} onChange={(event) => updateForm('prospect_id', event.target.value)} className={formErrors.prospect_id ? 'invalid' : ''}><option value="">Seleccionar prospecto</option>{options.prospects.map((item) => <option key={item.prospect_id} value={item.prospect_id}>{item.prospect_name}</option>)}</select>{formErrors.prospect_id && <small>{formErrors.prospect_id}</small>}</label>
                <label>Plan de membresía<select value={form.plan_id} onChange={(event) => updateForm('plan_id', event.target.value)} className={formErrors.plan_id ? 'invalid' : ''}><option value="">Seleccionar plan</option>{options.plans.map((plan) => <option key={plan.id_plan} value={plan.id_plan}>{plan.plan_name} · {moneyLabel(plan.price)}</option>)}</select>{formErrors.plan_id && <small>{formErrors.plan_id}</small>}</label>
                <label>Responsable<select value={form.assigned_user_id} onChange={(event) => updateForm('assigned_user_id', event.target.value)} className={formErrors.assigned_user_id ? 'invalid' : ''}><option value="">Seleccionar responsable</option>{options.responsible_users.map((user) => <option key={user.id_user} value={user.id_user}>{user.username}</option>)}</select>{formErrors.assigned_user_id && <small>{formErrors.assigned_user_id}</small>}</label>
                <label>Observaciones comerciales<textarea rows="4" value={form.notes} onChange={(event) => updateForm('notes', event.target.value)} placeholder="Observación breve..." /></label>
                <p className="crm-op-hint">El importe estimado se calculará con el precio vigente del plan seleccionado.</p>
                <div className="crm-op-modal-actions"><button type="button" className="crm-op-secondary" onClick={closeModal} disabled={saving}>Cancelar</button><button type="submit" className="crm-op-primary" disabled={saving}>{saving ? 'Guardando...' : 'Registrar oportunidad'}</button></div>
              </form>
            )}

            {modal.type === 'edit' && (
              <form className="crm-op-form" onSubmit={saveEdit} noValidate>
                <label>Responsable<select value={form.assigned_user_id} onChange={(event) => updateForm('assigned_user_id', event.target.value)} className={formErrors.assigned_user_id ? 'invalid' : ''}><option value="">Seleccionar responsable</option>{options.responsible_users.map((user) => <option key={user.id_user} value={user.id_user}>{user.username}</option>)}</select>{formErrors.assigned_user_id && <small>{formErrors.assigned_user_id}</small>}</label>
                <label>Observaciones comerciales<textarea rows="5" value={form.notes} onChange={(event) => updateForm('notes', event.target.value)} /></label>
                <div className="crm-op-modal-actions"><button type="button" className="crm-op-secondary" onClick={closeModal} disabled={saving}>Cancelar</button><button type="submit" className="crm-op-primary" disabled={saving}>{saving ? 'Guardando...' : 'Guardar cambios'}</button></div>
              </form>
            )}

            {modal.type === 'detail' && (
              <div className="crm-op-detail">
                <dl>
                  <div><dt>Prospecto</dt><dd>{modal.item.prospect_name}</dd></div>
                  <div><dt>Plan</dt><dd>{modal.item.plan_name}</dd></div>
                  <div><dt>Importe estimado</dt><dd>{moneyLabel(modal.item.estimated_amount)}</dd></div>
                  <div><dt>Responsable</dt><dd>{modal.item.responsible_name}</dd></div>
                  <div><dt>Etapa</dt><dd>{stageLabel(modal.item.stage)}</dd></div>
                  {modal.item.stage === 'WON' && (
                    <>
                      <div><dt>Pago actual</dt><dd>{PAYMENT_STATUSES[modal.item.payment_status] || 'Sin registro válido'}</dd></div>
                      <div><dt>Vigencia actual</dt><dd>{MEMBERSHIP_STATUSES[modal.item.membership_effective_status || modal.item.membership_status] || 'No disponible'}</dd></div>
                    </>
                  )}
                </dl>
                <section className="crm-op-detail-activities">
                  {activitySuccess && <div className="crm-op-success" role="status">{activitySuccess}</div>}
                  {modal.item.stage === 'WON' && modal.item.payment_status && (
                    <p className={modal.item.payment_status === 'CANCELLED' ? 'crm-op-warning' : 'crm-op-success'} role={modal.item.payment_status === 'CANCELLED' ? 'alert' : 'status'}>
                      {modal.item.payment_status === 'CANCELLED'
                        ? 'La oportunidad conserva su cierre histórico como ganada, pero el pago asociado fue anulado y la venta está revertida financieramente.'
                        : 'Cierre comercial histórico como ganado con pago registrado.'}
                    </p>
                  )}
                  <h3>Historial comercial</h3>
                  <CrmActivityHistory activities={activityHistory} emptyMessage="No existen actividades relacionadas." />
                  {permissions.canWrite && modal.item.prospect_status !== 'DISCARDED' && modal.item.stage !== 'LOST' && (
                    <button type="button" className="crm-op-primary crm-op-schedule-activity" onClick={openActivitySchedule}>Programar actividad</button>
                  )}
                </section>
                {permissions.canWrite && modal.item.stage !== 'WON' && modal.item.stage !== 'LOST' && (
                  <form className="crm-op-form" onSubmit={changeStage}>
                    {stageValue && (
                      <label>Cambiar etapa
                        <select value={stageValue} onChange={(event) => setStageValue(event.target.value)}>
                          {STAGES.filter(([value]) => value === stageValue).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                        </select>
                      </label>
                    )}
                    <label>Observación del cambio<textarea rows="3" value={stageReason} onChange={(event) => setStageReason(event.target.value)} /></label>
                    <div className="crm-op-modal-actions">
                      {modal.item.stage !== 'LOST' && <button type="button" className="crm-op-danger" onClick={() => openLost(modal.item)} disabled={saving}>Cerrar como perdida</button>}
                      {modal.item.stage === 'ENROLLMENT_PENDING' && <button type="button" className="crm-op-success-btn" onClick={() => openWon(modal.item)} disabled={saving}>Cerrar como ganada</button>}
                      {stageValue && <button type="submit" className="crm-op-primary" disabled={saving}>{saving ? 'Guardando...' : 'Cambiar etapa'}</button>}
                    </div>
                  </form>
                )}
              </div>
            )}

            {modal.type === 'schedule' && (
              <CrmActivityForm
                initialProspectId={modal.item.prospect_id}
                initialOpportunityId={modal.item.opportunity_id}
                lockProspect
                lockOpportunity
                onCancel={() => setModal({ type: 'detail', title: 'Detalle de oportunidad', item: modal.item })}
                onCreated={activityCreated}
              />
            )}

            {modal.type === 'lost' && (
              <form className="crm-op-form" onSubmit={closeLost} noValidate>
                <label>Motivo de la pérdida<textarea rows="4" value={lossReason} onChange={(event) => { setLossReason(event.target.value); setFormErrors({}); }} className={formErrors.loss_reason ? 'invalid' : ''} />{formErrors.loss_reason && <small>{formErrors.loss_reason}</small>}</label>
                <p className="crm-op-hint">El prospecto no será descartado automáticamente.</p>
                <div className="crm-op-modal-actions"><button type="button" className="crm-op-secondary" onClick={() => openDetail(modal.item)} disabled={saving}>Cancelar</button><button type="submit" className="crm-op-danger" disabled={saving}>{saving ? 'Cerrando...' : 'Confirmar cierre como perdida'}</button></div>
              </form>
            )}

            {modal.type === 'won' && (
              <form className="crm-op-form" onSubmit={closeWon} noValidate>
                <label>Membresía vinculable
                  <select value={membershipId} onChange={(event) => { setMembershipId(event.target.value); setFormErrors({}); }} className={formErrors.membership_id ? 'invalid' : ''}>
                    <option value="">Seleccionar membresía</option>
                    {linkableMemberships.map((membership) => <option key={membership.id_membership} value={membership.id_membership}>Membresía #{membership.id_membership} · {MEMBERSHIP_STATUSES[membership.status] || 'Estado no disponible'} · Pago: {PAYMENT_STATUSES[membership.payment_status] || (membership.payment_status ? 'Estado no disponible' : 'Sin registro')}</option>)}
                  </select>
                  {formErrors.membership_id && <small>{formErrors.membership_id}</small>}
                </label>
                <p className="crm-op-hint">El cierre solo será válido si existe un cliente, una membresía activa del plan y un pago registrado.</p>
                <div className="crm-op-modal-actions"><button type="button" className="crm-op-secondary" onClick={() => openDetail(modal.item)} disabled={saving}>Cancelar</button><button type="submit" className="crm-op-success-btn" disabled={saving || linkableMemberships.length === 0}>{saving ? 'Cerrando...' : 'Confirmar cierre como ganada'}</button></div>
              </form>
            )}

            {modal.type === 'history' && (
              <div className="crm-op-history">
                {history.length === 0 ? <p>Sin cambios registrados.</p> : (
                  <ol>{history.map((row) => <li key={row.history_id}><strong>{stageLabel(row.new_stage)}</strong><span>{dateLabel(row.changed_at)} · {row.changed_by_name}</span>{row.change_reason && <p>{row.change_reason}</p>}</li>)}</ol>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </main>
  );
}
