import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import CrmActivityForm from '../components/CrmActivityForm';
import Sidebar from '../components/Sidebar';
import CrmActivityHistory from '../components/CrmActivityHistory';
import { erpRequest } from '../config/erpApi';
import './CrmProspects.css';

const ROOT = '/api/erp/crm/prospects';
const PAGE_SIZE = 15;
const MAX_NAME_LENGTH = 50;
const NAME_PATTERN = /^\p{L}+(?:[ '\u2019-]\p{L}+)*$/u;
const STATUS_LABELS = { NEW: 'Nuevo', IN_PROGRESS: 'En seguimiento', CONVERTED: 'Convertido', DISCARDED: 'Descartado' };
const PROSPECT_ACTIONS = {
  PROSPECT_CREATED: 'Prospecto creado',
  PROSPECT_UPDATED: 'Prospecto actualizado',
  PROSPECT_CONVERTED: 'Prospecto convertido',
};
const SOURCE_LABELS = { IN_PERSON: 'Presencial', PHONE: 'Llamada telefónica', WHATSAPP: 'WhatsApp', SOCIAL_MEDIA: 'Redes sociales', REFERRAL: 'Referencia', OTHER: 'Otros' };
const EMPTY_FORM = { first_name: '', last_name: '', phone: '', email: '', contact_source: 'IN_PERSON', interested_plan_id: '', assigned_user_id: '', status: 'NEW', notes: '', discard_reason: '' };

function normalizedName(value) {
  return value.normalize('NFC').replace(/\p{Zs}+/gu, ' ').trim();
}

function personNameError(value, field) {
  const label = field === 'first_name' ? 'nombre' : 'apellido';
  if (/\p{Cc}/u.test(value)) return `El ${label} solo debe contener letras y separadores válidos.`;
  const name = normalizedName(value);
  if (!name) return `El ${label} es obligatorio.`;
  if ([...name].length > MAX_NAME_LENGTH) return `El ${label} supera la longitud máxima permitida.`;
  if (!NAME_PATTERN.test(name)) return `El ${label} solo debe contener letras y separadores válidos.`;
  return '';
}

function roleInfo() {
  try {
    const user = JSON.parse(localStorage.getItem('user') || 'null');
    const role = String(user?.role || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
    return { canWrite: ['administrador', 'admin', 'recepcionista', 'recepcion'].includes(role), canRead: ['administrador', 'admin', 'recepcionista', 'recepcion', 'director', 'direccion'].includes(role), canConvert: ['administrador', 'admin', 'recepcionista', 'recepcion'].includes(role) };
  } catch { return { canWrite: false, canRead: false, canConvert: false }; }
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

function prospectHistoryDescription(description) {
  const statusChange = /^Prospecto actualizado; estado: (.+)$/.exec(description || '');
  if (statusChange) return `Estado actualizado: ${STATUS_LABELS[statusChange[1]] || 'Estado no disponible'}.`;
  return description || 'Sin detalles adicionales.';
}

function errorMessage(error) {
  return typeof error?.message === 'string' && error.message.trim() ? error.message : 'No fue posible completar la operación.';
}

export default function CrmProspects() {
  const permissions = useMemo(() => roleInfo(), []);
  const [options, setOptions] = useState({ plans: [], responsible_users: [], statuses: [], contact_sources: [] });
  const [filters, setFilters] = useState({ search: '', status: '', interested_plan_id: '', assigned_user_id: '' });
  const [page, setPage] = useState(1);
  const [data, setData] = useState({ items: [], total: 0, pages: 1 });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [formErrors, setFormErrors] = useState({});
  const [modalError, setModalError] = useState('');
  const [modal, setModal] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [matches, setMatches] = useState([]);
  const [history, setHistory] = useState([]);
  const [conversionView, setConversionView] = useState('choose');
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
    setLoading(true); setError('');
    try {
      const params = { page, limit: PAGE_SIZE };
      Object.entries(filters).forEach(([key, value]) => { if (value !== '') params[key] = value; });
      const result = await erpRequest(ROOT, { params, signal });
      setData(result);
    } catch (caught) {
      if (caught?.code !== 'REQUEST_CANCELLED') setError(errorMessage(caught));
    } finally { setLoading(false); }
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
    Promise.resolve().then(() => {
      if (!controller.signal.aborted) load(controller.signal);
    });
    return () => controller.abort();
  }, [load]);

  function openCreate() {
    setForm({ ...EMPTY_FORM, assigned_user_id: String(JSON.parse(localStorage.getItem('user') || '{}')?.id || '') });
    setMatches([]);
    setError('');
    setFormErrors({});
    setModalError('');
    setSuccess('');
    setModal({ type: 'form', title: 'Nuevo prospecto' });
  }

  async function openDetail(item, type = 'detail') {
    setError('');
    setActivitySuccess('');
    setFormErrors({});
    setModalError('');
    try {
      const detail = await erpRequest(`${ROOT}/${item.prospect_id}`);
      setForm({
        first_name: detail.first_name, last_name: detail.last_name, phone: detail.phone,
        email: detail.email || '', contact_source: detail.contact_source,
        interested_plan_id: detail.interested_plan_id ? String(detail.interested_plan_id) : '',
        assigned_user_id: String(detail.assigned_user_id), status: detail.status,
        notes: detail.notes || '', discard_reason: detail.discard_reason || '',
      });
      if (type === 'history') {
        const rows = await erpRequest(`${ROOT}/${item.prospect_id}/history`);
        setHistory(rows);
      } else if (type === 'convert') {
        setMatches(await erpRequest(`${ROOT}/${item.prospect_id}/customer-matches`));
        setConversionView('choose');
      } else if (type === 'detail') {
        setActivityHistory(await erpRequest(`/api/erp/crm/activities/prospect/${item.prospect_id}`));
      }
      setModal({ type, title: type === 'edit' ? 'Editar prospecto' : type === 'history' ? 'Historial del prospecto' : type === 'convert' ? 'Vincular con cliente' : type === 'discard' ? 'Descartar prospecto' : 'Detalle del prospecto', item: detail });
    } catch (caught) { setError(errorMessage(caught)); }
  }

  function validateForm() {
    const errors = {};
    const firstNameError = personNameError(form.first_name, 'first_name');
    const lastNameError = personNameError(form.last_name, 'last_name');
    if (firstNameError) errors.first_name = firstNameError;
    if (lastNameError) errors.last_name = lastNameError;
    if (!form.phone.trim()) errors.phone = 'El teléfono es obligatorio.';
    else if (!/^.{7,20}$/.test(form.phone.trim()) || !/^[0-9+\-() ]+$/.test(form.phone.trim())) {
      errors.phone = 'Ingresa un número de teléfono válido.';
    }
    if (form.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) {
      errors.email = 'Ingresa un correo electrónico válido.';
    }
    if (!validId(form.assigned_user_id)) errors.assigned_user_id = 'Selecciona un responsable.';
    if (modal.item?.status === 'CONVERTED' && form.status === 'DISCARDED') {
      errors.status = 'Un prospecto convertido o vinculado a un cliente no puede descartarse.';
    }
    if (form.status === 'DISCARDED' && !form.discard_reason.trim()) {
      errors.discard_reason = 'El motivo de descarte es obligatorio.';
    }
    return errors;
  }

  function updateForm(field, value) {
    setForm((current) => ({ ...current, [field]: value }));
    setFormErrors((current) => {
      if (field === 'first_name' || field === 'last_name') {
        const error = personNameError(value, field);
        const next = { ...current };
        if (error) next[field] = error;
        else delete next[field];
        return next;
      }
      const clearDiscardReason = field === 'status' && value !== 'DISCARDED' && current.discard_reason;
      if (!current[field] && !clearDiscardReason) return current;
      const next = { ...current };
      delete next[field];
      if (clearDiscardReason) delete next.discard_reason;
      return next;
    });
    setModalError('');
  }

  async function save(event) {
    event.preventDefault();
    if (saving) return;
    const validation = validateForm();
    setFormErrors(validation);
    setModalError('');
    if (Object.keys(validation).length) return;
    setSaving(true);
    const body = {
      first_name: normalizedName(form.first_name), last_name: normalizedName(form.last_name), phone: form.phone.trim(),
      email: form.email.trim() || null, contact_source: form.contact_source,
      interested_plan_id: form.interested_plan_id ? Number(form.interested_plan_id) : null,
      assigned_user_id: Number(form.assigned_user_id), status: form.status,
      notes: form.notes.trim() || null,
      ...(form.status === 'DISCARDED' ? { discard_reason: form.discard_reason.trim() } : {}),
    };
    try {
      if (modal.type === 'edit') {
        await erpRequest(`${ROOT}/${modal.item.prospect_id}`, { method: 'PATCH', body });
        setSuccess('Prospecto actualizado correctamente.');
      } else {
        await erpRequest(ROOT, { method: 'POST', body });
        setSuccess('Prospecto registrado correctamente.');
      }
      setModal(null); setFormErrors({}); setModalError(''); setPage(1); await load();
    } catch (caught) { setModalError(errorMessage(caught)); }
    finally { setSaving(false); }
  }

  async function discardProspect(event) {
    event.preventDefault();
    if (saving) return;
    if (!form.discard_reason.trim()) {
      setFormErrors({ discard_reason: 'El motivo de descarte es obligatorio.' });
      setModalError('');
      return;
    }
    setSaving(true);
    setModalError('');
    try {
      await erpRequest(`${ROOT}/${modal.item.prospect_id}`, {
        method: 'PATCH',
        body: { status: 'DISCARDED', discard_reason: form.discard_reason.trim() },
      });
      setSuccess('Prospecto descartado correctamente.');
      setModal(null);
      setFormErrors({});
      setPage(1);
      await load();
    } catch (caught) {
      setModalError(errorMessage(caught));
    } finally {
      setSaving(false);
    }
  }

  async function convertCustomer(customerId, confirmNameMatch = false) {
    if (saving) return;
    setSaving(true); setModalError('');
    try {
      await erpRequest(`${ROOT}/${modal.item.prospect_id}/convert`, {
        method: 'POST',
        body: { customer_id: customerId, ...(confirmNameMatch ? { confirm_name_match: true } : {}) },
      });
      setSuccess('Prospecto vinculado correctamente con el cliente.');
      setModal(null); await load();
    } catch (caught) { setModalError(errorMessage(caught)); }
    finally { setSaving(false); }
  }

  async function activityCreated() {
    const prospectId = modal.item.prospect_id;
    setModalError('');
    try {
      setActivityHistory(await erpRequest(`/api/erp/crm/activities/prospect/${prospectId}`));
    } catch (caught) {
      setModalError(errorMessage(caught));
    }
    setActivitySuccess('Actividad programada correctamente.');
    setModal({ type: 'detail', title: 'Detalle del prospecto', item: modal.item });
  }

  function scheduleActivity() {
    setModalError('');
    setActivitySuccess('');
    setModal({ type: 'schedule', title: 'Programar actividad', item: modal.item });
  }

  function validateCreateCustomer() {
    const errors = {};
    const firstNameError = personNameError(form.first_name, 'first_name');
    const lastNameError = personNameError(form.last_name, 'last_name');
    if (firstNameError) errors.first_name = firstNameError;
    if (lastNameError) errors.last_name = lastNameError;
    if (!form.phone.trim()) errors.phone = 'El teléfono es obligatorio.';
    else if (!/^.{7,20}$/.test(form.phone.trim()) || !/^[0-9+\-() ]+$/.test(form.phone.trim())) {
      errors.phone = 'Ingresa un número de teléfono válido.';
    }
    if (form.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) {
      errors.email = 'Ingresa un correo electrónico válido.';
    }
    return errors;
  }

  async function createAndConvertCustomer(event) {
    event.preventDefault();
    if (saving) return;
    const validation = validateCreateCustomer();
    setFormErrors(validation);
    setModalError('');
    if (Object.keys(validation).length) return;
    if (!window.confirm('¿Confirmas que deseas crear y vincular este nuevo cliente?')) return;
    setSaving(true);
    try {
      await erpRequest(`${ROOT}/${modal.item.prospect_id}/convert`, {
        method: 'POST',
        body: {
          create_customer: true,
          first_name: normalizedName(form.first_name),
          last_name: normalizedName(form.last_name),
          phone: form.phone.trim(),
          email: form.email.trim() || null,
        },
      });
      setSuccess('Cliente creado y vinculado correctamente.');
      setModal(null);
      setFormErrors({});
      await load();
    } catch (caught) { setModalError(errorMessage(caught)); }
    finally { setSaving(false); }
  }

  function closeModal() { if (!saving) setModal(null); }

  const summary = data.summary || { total: data.total, NEW: 0, IN_PROGRESS: 0, CONVERTED: 0, DISCARDED: 0 };

  return (
    <main className="crm-page"><div className="crm-layout"><Sidebar /><section className="crm-content">
      <header className="crm-header">
        <div>
          <span className="crm-eyebrow">Gimnasio MQS · CRM</span>
          <h1>Gestión de Prospectos</h1>
          <p>Registro y seguimiento de personas interesadas en una membresía.</p>
        </div>
        {permissions.canWrite && <button className="crm-primary" type="button" onClick={openCreate}>+ Nuevo prospecto</button>}
      </header>
      {error && <div className="crm-error" role="alert">{error}</div>}
      {success && <div className="crm-success" role="status">{success}</div>}
      <section className="crm-cards" aria-label="Indicadores de prospectos">
        <article className="crm-card"><span>Total de prospectos</span><strong>{summary.total}</strong></article>
        <article className="crm-card"><span>Nuevos</span><strong>{summary.NEW}</strong></article>
        <article className="crm-card"><span>En seguimiento</span><strong>{summary.IN_PROGRESS}</strong></article>
        <article className="crm-card"><span>Convertidos</span><strong>{summary.CONVERTED}</strong></article>
        <article className="crm-card"><span>Descartados</span><strong>{summary.DISCARDED}</strong></article>
      </section>
      <section className="crm-panel">
        <div className="crm-filters">
          <input aria-label="Buscar prospectos" value={filters.search} onChange={(e) => { setFilters({ ...filters, search: e.target.value }); setPage(1); }} placeholder="Buscar nombre, teléfono o correo" />
          <select aria-label="Filtrar por estado" value={filters.status} onChange={(e) => { setFilters({ ...filters, status: e.target.value }); setPage(1); }}>
            <option value="">Todos los estados</option>{Object.entries(STATUS_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
          <select aria-label="Filtrar por plan" value={filters.interested_plan_id} onChange={(e) => { setFilters({ ...filters, interested_plan_id: e.target.value }); setPage(1); }}>
            <option value="">Todos los planes</option>{options.plans.map((plan) => <option key={plan.id_plan} value={plan.id_plan}>{plan.plan_name}</option>)}
          </select>
          <select aria-label="Filtrar por responsable" value={filters.assigned_user_id} onChange={(e) => { setFilters({ ...filters, assigned_user_id: e.target.value }); setPage(1); }}>
            <option value="">Todos los responsables</option>{options.responsible_users.map((user) => <option key={user.id_user} value={user.id_user}>{user.username}</option>)}
          </select>
          <button className="crm-secondary" type="button" onClick={() => { setFilters({ search: '', status: '', interested_plan_id: '', assigned_user_id: '' }); setPage(1); }}>Limpiar</button>
        </div>
        {loading ? <div className="crm-loading">Cargando prospectos...</div> : (
          <div className="crm-table-wrap"><table className="crm-table">
            <thead><tr><th>Nombre</th><th>Teléfono</th><th>Correo</th><th>Origen</th><th>Plan</th><th>Responsable</th><th>Estado</th><th>Registro</th><th>Acciones</th></tr></thead>
            <tbody>
              {data.items.map((item) => (
                <tr key={item.prospect_id}>
                  <td>{item.first_name} {item.last_name}</td><td>{item.phone}</td><td>{item.email || '-'}</td>
                  <td>{SOURCE_LABELS[item.contact_source] || item.contact_source}</td><td>{item.plan_name || '-'}</td><td>{item.responsible_name}</td>
                  <td><span className={`crm-status crm-status-${item.status === 'IN_PROGRESS' ? 'progress' : item.status.toLowerCase()}`}>{STATUS_LABELS[item.status] || 'Estado no disponible'}</span></td>
                  <td>{dateLabel(item.created_at)}</td>
                  <td><div className="crm-actions">
                    <button className="crm-link" type="button" onClick={() => openDetail(item, 'detail')}>Ver</button>
                    {permissions.canWrite && <button className="crm-link" type="button" onClick={() => openDetail(item, 'edit')}>Editar</button>}
                    {permissions.canWrite && !['CONVERTED', 'DISCARDED'].includes(item.status) && <button className="crm-link" type="button" onClick={() => openDetail(item, 'discard')}>Descartar</button>}
                    {permissions.canConvert && !['CONVERTED', 'DISCARDED'].includes(item.status) && <button className="crm-link" type="button" onClick={() => openDetail(item, 'convert')}>Vincular</button>}
                    <button className="crm-link" type="button" onClick={() => openDetail(item, 'history')}>Historial</button>
                  </div></td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
        {!loading && data.items.length === 0 && <div className="crm-empty">No existen prospectos con los filtros seleccionados.</div>}
        <div className="crm-pager"><span>Página {page} de {Math.max(1, data.pages || 1)} · {data.total} registros</span>
          <div><button className="crm-secondary" type="button" disabled={page <= 1} onClick={() => setPage(page - 1)}>Anterior</button>{' '}<button className="crm-secondary" type="button" disabled={page >= (data.pages || 1)} onClick={() => setPage(page + 1)}>Siguiente</button></div>
        </div>
      </section>

      {modal && <div className="crm-modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) closeModal(); }}>
        <section
          ref={modalRef}
          tabIndex={-1}
          className={`crm-modal ${modal.type === 'history' || modal.type === 'convert' || modal.type === 'discard' ? 'crm-modal-small' : ''}`}
          role="dialog"
          aria-modal="true"
          aria-label={modal.title}
          onKeyDown={(event) => {
            if (event.key !== 'Tab') return;
            const focusable = modalRef.current?.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])');
            if (!focusable?.length) return;
            const first = focusable[0];
            const last = focusable[focusable.length - 1];
            if (event.shiftKey && document.activeElement === first) {
              event.preventDefault();
              last.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
              event.preventDefault();
              first.focus();
            }
          }}
        >
          <header className="crm-modal-header"><h2>{modal.title}</h2><button className="crm-secondary" type="button" onClick={closeModal}>Cerrar</button></header>
          <div className="crm-modal-body">
            {modalError && <div className="crm-form-error crm-modal-error" role="alert">{modalError}</div>}
            {(modal.type === 'form' || modal.type === 'edit') && <form className="crm-form" noValidate onSubmit={save}>
              <div className="crm-field">
                <label htmlFor="crm-first-name">Nombre *</label>
                <input id="crm-first-name" value={form.first_name} aria-invalid={Boolean(formErrors.first_name)} aria-describedby={formErrors.first_name ? 'crm-first-name-error' : undefined} onChange={(e) => updateForm('first_name', e.target.value)} />
                {formErrors.first_name && <span className="crm-field-error" id="crm-first-name-error" role="alert">{formErrors.first_name}</span>}
              </div>
              <div className="crm-field">
                <label htmlFor="crm-last-name">Apellido *</label>
                <input id="crm-last-name" value={form.last_name} aria-invalid={Boolean(formErrors.last_name)} aria-describedby={formErrors.last_name ? 'crm-last-name-error' : undefined} onChange={(e) => updateForm('last_name', e.target.value)} />
                {formErrors.last_name && <span className="crm-field-error" id="crm-last-name-error" role="alert">{formErrors.last_name}</span>}
              </div>
              <div className="crm-field">
                <label htmlFor="crm-phone">Teléfono *</label>
                <input id="crm-phone" value={form.phone} maxLength={20} aria-invalid={Boolean(formErrors.phone)} aria-describedby={formErrors.phone ? 'crm-phone-error' : undefined} onChange={(e) => updateForm('phone', e.target.value)} />
                {formErrors.phone && <span className="crm-field-error" id="crm-phone-error" role="alert">{formErrors.phone}</span>}
              </div>
              <div className="crm-field">
                <label htmlFor="crm-email">Correo electrónico</label>
                <input id="crm-email" type="email" value={form.email} maxLength={100} aria-invalid={Boolean(formErrors.email)} aria-describedby={formErrors.email ? 'crm-email-error' : undefined} onChange={(e) => updateForm('email', e.target.value)} />
                {formErrors.email && <span className="crm-field-error" id="crm-email-error" role="alert">{formErrors.email}</span>}
              </div>
              <div className="crm-field"><label htmlFor="crm-source">Origen del contacto *</label><select id="crm-source" value={form.contact_source} onChange={(e) => updateForm('contact_source', e.target.value)}>{(options.contact_sources.length ? options.contact_sources : Object.entries(SOURCE_LABELS).map(([value,label]) => ({value,label}))).map((source) => <option key={source.value} value={source.value}>{SOURCE_LABELS[source.value] || source.label}</option>)}</select></div>
              <div className="crm-field"><label htmlFor="crm-plan">Plan de interés</label><select id="crm-plan" value={form.interested_plan_id} onChange={(e) => updateForm('interested_plan_id', e.target.value)}><option value="">Sin plan seleccionado</option>{options.plans.map((plan) => <option key={plan.id_plan} value={plan.id_plan}>{plan.plan_name}</option>)}</select></div>
              <div className="crm-field">
                <label htmlFor="crm-responsible">Responsable *</label>
                <select id="crm-responsible" value={form.assigned_user_id} aria-invalid={Boolean(formErrors.assigned_user_id)} aria-describedby={formErrors.assigned_user_id ? 'crm-responsible-error' : undefined} onChange={(e) => updateForm('assigned_user_id', e.target.value)}><option value="">Seleccionar responsable</option>{options.responsible_users.map((user) => <option key={user.id_user} value={user.id_user}>{user.username}</option>)}</select>
                {formErrors.assigned_user_id && <span className="crm-field-error" id="crm-responsible-error" role="alert">{formErrors.assigned_user_id}</span>}
              </div>
              {modal.type === 'edit' && <div className="crm-field"><label htmlFor="crm-status">Estado</label><select id="crm-status" value={form.status} onChange={(e) => updateForm('status', e.target.value)}>{Object.entries(STATUS_LABELS).map(([value,label]) => <option key={value} value={value} disabled={(modal.item.status === 'CONVERTED' && value === 'DISCARDED') || (modal.item.status !== 'CONVERTED' && value === 'CONVERTED')}>{label}</option>)}</select>{formErrors.status && <span className="crm-field-error" role="alert">{formErrors.status}</span>}</div>}
              {form.status === 'DISCARDED' && <div className="crm-field crm-field-full">
                <label htmlFor="crm-discard-reason">Motivo de descarte *</label>
                <textarea id="crm-discard-reason" value={form.discard_reason} maxLength={1000} aria-invalid={Boolean(formErrors.discard_reason)} aria-describedby={formErrors.discard_reason ? 'crm-discard-reason-error' : undefined} onChange={(e) => updateForm('discard_reason', e.target.value)} />
                {formErrors.discard_reason && <span className="crm-field-error" id="crm-discard-reason-error" role="alert">{formErrors.discard_reason}</span>}
              </div>}
              <div className="crm-field crm-field-full"><label htmlFor="crm-notes">Observaciones</label><textarea id="crm-notes" value={form.notes} maxLength={5000} onChange={(e) => updateForm('notes', e.target.value)} /></div>
              <div className="crm-modal-footer crm-field-full"><button className="crm-secondary" type="button" onClick={closeModal} disabled={saving}>Cancelar</button><button className="crm-primary" type="submit" disabled={saving}>{saving ? 'Guardando...' : 'Guardar'}</button></div>
            </form>}
            {modal.type === 'discard' && <form className="crm-form" onSubmit={discardProspect}>
              <div className="crm-field crm-field-full">
                <label htmlFor="crm-discard-reason">Motivo de descarte *</label>
                <textarea id="crm-discard-reason" value={form.discard_reason} maxLength={1000} aria-invalid={Boolean(formErrors.discard_reason)} aria-describedby={formErrors.discard_reason ? 'crm-discard-reason-error' : undefined} onChange={(e) => updateForm('discard_reason', e.target.value)} />
                {formErrors.discard_reason && <span className="crm-field-error" id="crm-discard-reason-error" role="alert">{formErrors.discard_reason}</span>}
              </div>
              <div className="crm-modal-footer crm-field-full"><button className="crm-secondary" type="button" onClick={closeModal} disabled={saving}>Cancelar</button><button className="crm-danger" type="submit" disabled={saving}>{saving ? 'Descartando...' : 'Descartar prospecto'}</button></div>
            </form>}
            {modal.type === 'detail' && <><dl className="crm-detail-grid">
              <div><dt>Nombre completo</dt><dd>{modal.item.first_name} {modal.item.last_name}</dd></div><div><dt>Estado</dt><dd>{STATUS_LABELS[modal.item.status]}</dd></div>
              <div><dt>Teléfono</dt><dd>{modal.item.phone}</dd></div><div><dt>Correo</dt><dd>{modal.item.email || '-'}</dd></div>
              <div><dt>Origen</dt><dd>{SOURCE_LABELS[modal.item.contact_source]}</dd></div><div><dt>Plan</dt><dd>{modal.item.plan_name || '-'}</dd></div>
              <div><dt>Responsable</dt><dd>{modal.item.responsible_name}</dd></div><div><dt>Cliente vinculado</dt><dd>{modal.item.customer_name || '-'}</dd></div>
              <div className="crm-field-full"><dt>Observaciones</dt><dd>{modal.item.notes || '-'}</dd></div>
              {modal.item.discard_reason && <div className="crm-field-full"><dt>Motivo de descarte</dt><dd>{modal.item.discard_reason}</dd></div>}
            </dl><section className="crm-field-full">{activitySuccess && <div className="crm-success" role="status">{activitySuccess}</div>}<h3>Historial comercial</h3><CrmActivityHistory activities={activityHistory} />
              {permissions.canWrite && modal.item.status !== 'DISCARDED' && <button className="crm-primary crm-schedule-activity" type="button" onClick={scheduleActivity}>Programar actividad</button>}
            </section></>}
            {modal.type === 'schedule' && <CrmActivityForm
              initialProspectId={modal.item.prospect_id}
              lockProspect
              onCancel={() => setModal({ type: 'detail', title: 'Detalle del prospecto', item: modal.item })}
              onCreated={activityCreated}
            />}
            {modal.type === 'history' && (history.length ? <ul className="crm-history">{history.map((row, index) => <li key={index}><strong>{PROSPECT_ACTIONS[row.action] || 'Actualización registrada'}</strong><br />{prospectHistoryDescription(row.description)}<br /><small>{row.username || 'Usuario'} · {dateLabel(row.creationDate)}</small></li>)}</ul> : <div className="crm-empty">No hay cambios registrados.</div>)}
            {modal.type === 'convert' && (
              <div>
                {conversionView === 'choose' && (
                  <div className="crm-convert-options">
                    <button type="button" className="crm-convert-option" onClick={() => setConversionView('existing')}>
                      <strong>Vincular cliente existente</strong>
                      <span>Seleccionar un cliente que ya se encuentra registrado en el ERP.</span>
                    </button>
                    {permissions.canConvert && (
                      <button type="button" className="crm-convert-option" onClick={() => setConversionView('create')}>
                        <strong>Crear y vincular nuevo cliente</strong>
                        <span>Registrar un nuevo cliente utilizando la información del prospecto y vincularlo automáticamente.</span>
                      </button>
                    )}
                  </div>
                )}
                {conversionView === 'existing' && (
                  <div>
                    {matches.length ? <>
                      <p>Revisa los datos de contacto y selecciona el cliente correcto.</p>
                      {matches.map((customer) => <div className="crm-match" key={customer.id}>
                        <span><strong>{customer.first_name} {customer.last_name}</strong><br />{customer.phone || 'Sin teléfono'}{customer.email ? ` - ${customer.email}` : ''}<br />
                          {customer.match_type === 'name' && <small>Coincidencia solo por nombre. Confirma la identidad antes de vincular.</small>}
                        </span>
                        <button className="crm-primary" type="button" disabled={saving} onClick={() => {
                          const nameMatch = customer.match_type === 'name';
                          if (nameMatch && !window.confirm(`¿Confirmas que ${customer.first_name} ${customer.last_name} (${customer.phone || 'sin teléfono'}${customer.email ? `, ${customer.email}` : ''}) es la misma persona que el prospecto?`)) return;
                          convertCustomer(customer.id, nameMatch);
                        }}>Vincular</button>
                      </div>)}
                    </> : <div className="crm-empty">No se encontraron clientes con coincidencias de nombre, teléfono o correo.</div>}
                    <div className="crm-modal-footer">
                      <button className="crm-secondary" type="button" onClick={() => setConversionView('choose')}>Volver a las opciones</button>
                    </div>
                  </div>
                )}
                {conversionView === 'create' && (
                  <form className="crm-form" noValidate onSubmit={createAndConvertCustomer}>
                    <div className="crm-field">
                      <label htmlFor="crm-create-first-name">Nombre *</label>
                      <input id="crm-create-first-name" value={form.first_name} aria-invalid={Boolean(formErrors.first_name)} aria-describedby={formErrors.first_name ? 'crm-create-first-name-error' : undefined} onChange={(e) => updateForm('first_name', e.target.value)} />
                      {formErrors.first_name && <span className="crm-field-error" id="crm-create-first-name-error" role="alert">{formErrors.first_name}</span>}
                    </div>
                    <div className="crm-field">
                      <label htmlFor="crm-create-last-name">Apellido *</label>
                      <input id="crm-create-last-name" value={form.last_name} aria-invalid={Boolean(formErrors.last_name)} aria-describedby={formErrors.last_name ? 'crm-create-last-name-error' : undefined} onChange={(e) => updateForm('last_name', e.target.value)} />
                      {formErrors.last_name && <span className="crm-field-error" id="crm-create-last-name-error" role="alert">{formErrors.last_name}</span>}
                    </div>
                    <div className="crm-field">
                      <label htmlFor="crm-create-phone">Teléfono *</label>
                      <input id="crm-create-phone" value={form.phone} maxLength={20} aria-invalid={Boolean(formErrors.phone)} aria-describedby={formErrors.phone ? 'crm-create-phone-error' : undefined} onChange={(e) => updateForm('phone', e.target.value)} />
                      {formErrors.phone && <span className="crm-field-error" id="crm-create-phone-error" role="alert">{formErrors.phone}</span>}
                    </div>
                    <div className="crm-field">
                      <label htmlFor="crm-create-email">Correo electrónico</label>
                      <input id="crm-create-email" type="email" value={form.email} maxLength={100} aria-invalid={Boolean(formErrors.email)} aria-describedby={formErrors.email ? 'crm-create-email-error' : undefined} onChange={(e) => updateForm('email', e.target.value)} />
                      {formErrors.email && <span className="crm-field-error" id="crm-create-email-error" role="alert">{formErrors.email}</span>}
                    </div>
                    <p className="crm-convert-info crm-field-full">Se registrará un nuevo cliente en el ERP utilizando los datos del prospecto y se realizará la vinculación automáticamente.</p>
                    <div className="crm-modal-footer crm-field-full">
                      <button className="crm-secondary" type="button" disabled={saving} onClick={() => { setConversionView('choose'); setFormErrors({}); setModalError(''); }}>Volver</button>
                      <button className="crm-secondary" type="button" disabled={saving} onClick={closeModal}>Cancelar</button>
                      <button className="crm-primary" type="submit" disabled={saving}>{saving ? 'Creando...' : 'Crear y vincular cliente'}</button>
                    </div>
                  </form>
                )}
              </div>
            )}
          </div>
        </section>
      </div>}
    </section></div></main>
  );
}
