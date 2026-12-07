import { useEffect, useState } from 'react';
import { erpRequest } from '../config/erpApi';
import './CrmActivityForm.css';

const ROOT = '/api/erp/crm/activities';

function trimmed(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function currentUserId() {
  try {
    const user = JSON.parse(localStorage.getItem('user') || 'null');
    return user?.id ? String(user.id) : '';
  } catch {
    return '';
  }
}

function errorMessage(error, fallback) {
  if (error instanceof TypeError) return fallback;
  return typeof error?.message === 'string' && error.message.trim() ? error.message : fallback;
}

export default function CrmActivityForm({
  initialProspectId = '',
  initialOpportunityId = '',
  lockProspect = false,
  lockOpportunity = false,
  options: providedOptions,
  onCancel,
  onCreated,
}) {
  const [loadedOptions, setLoadedOptions] = useState({ prospects: [], opportunities: [], responsible_users: [], types: [] });
  const [loadingFetchedOptions, setLoadingFetchedOptions] = useState(true);
  const [optionsError, setOptionsError] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [errors, setErrors] = useState({});
  const [form, setForm] = useState({
    prospect_id: String(initialProspectId || ''),
    opportunity_id: String(initialOpportunityId || ''),
    activity_type: 'CALL',
    subject: '',
    scheduled_at: '',
    assigned_user_id: currentUserId(),
    notes: '',
  });
  const options = providedOptions || loadedOptions;
  const loadingOptions = providedOptions ? false : loadingFetchedOptions;

  useEffect(() => {
    if (providedOptions) return undefined;
    const controller = new AbortController();
    erpRequest(`${ROOT}/options`, { signal: controller.signal })
      .then(setLoadedOptions)
      .catch((caught) => {
        if (caught?.code !== 'REQUEST_CANCELLED') setOptionsError(errorMessage(caught, 'No se pudieron cargar las opciones de actividades.'));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingFetchedOptions(false);
      });
    return () => controller.abort();
  }, [providedOptions]);

  function update(field, value) {
    setForm((current) => ({ ...current, [field]: value }));
    setErrors((current) => {
      if (!current[field]) return current;
      const next = { ...current };
      delete next[field];
      return next;
    });
    setError('');
  }

  async function submit(event) {
    event.preventDefault();
    if (saving) return;
    const nextErrors = {};
    if (!trimmed(form.prospect_id)) nextErrors.prospect_id = 'Selecciona un prospecto.';
    if (!trimmed(form.activity_type)) nextErrors.activity_type = 'Selecciona un tipo de actividad.';
    if (!trimmed(form.subject)) nextErrors.subject = 'El asunto es obligatorio.';
    if (!trimmed(form.scheduled_at)) nextErrors.scheduled_at = 'Selecciona fecha y hora.';
    if (!trimmed(form.assigned_user_id)) nextErrors.assigned_user_id = 'Selecciona un responsable.';
    setErrors(nextErrors);
    setError('');
    if (Object.keys(nextErrors).length) return;

    setSaving(true);
    try {
      await erpRequest(ROOT, {
        method: 'POST',
        body: {
          prospect_id: Number(form.prospect_id),
          opportunity_id: form.opportunity_id ? Number(form.opportunity_id) : null,
          activity_type: form.activity_type,
          subject: trimmed(form.subject),
          scheduled_at: form.scheduled_at.replace('T', ' '),
          assigned_user_id: Number(form.assigned_user_id),
          notes: trimmed(form.notes) || null,
        },
      });
      await onCreated?.();
    } catch (caught) {
      setError(errorMessage(caught, 'No se pudo programar la actividad. Verifica los datos e inténtalo nuevamente.'));
    } finally {
      setSaving(false);
    }
  }

  const selectedOpportunities = options.opportunities.filter(
    (opportunity) => String(opportunity.prospect_id) === String(form.prospect_id),
  );
  return (
    <form className="crm-form crm-activity-form" noValidate onSubmit={submit}>
      {optionsError && <p className="crm-form-error crm-field-full" role="alert">{optionsError}</p>}
      {error && <p className="crm-form-error crm-field-full" role="alert">{error}</p>}
      {loadingOptions && <p className="crm-field-full crm-activity-form-loading" role="status">Cargando opciones...</p>}
      <div className="crm-field">
        <label htmlFor="crm-activity-prospect">Prospecto *</label>
        <select
          id="crm-activity-prospect"
          value={form.prospect_id}
          disabled={loadingOptions || lockProspect}
          aria-invalid={Boolean(errors.prospect_id)}
          onChange={(event) => setForm((current) => ({ ...current, prospect_id: event.target.value, opportunity_id: '' }))}
        >
          <option value="">Seleccionar prospecto</option>
          {options.prospects.map((prospect) => <option key={prospect.prospect_id} value={prospect.prospect_id}>{prospect.prospect_name}</option>)}
        </select>
        {errors.prospect_id && <span className="crm-field-error" role="alert">{errors.prospect_id}</span>}
      </div>
      <div className="crm-field">
        <label htmlFor="crm-activity-opportunity">Oportunidad relacionada</label>
        <select id="crm-activity-opportunity" value={form.opportunity_id} disabled={loadingOptions || lockOpportunity} onChange={(event) => update('opportunity_id', event.target.value)}>
          <option value="">Sin oportunidad</option>
          {selectedOpportunities.map((opportunity) => <option key={opportunity.opportunity_id} value={opportunity.opportunity_id}>Oportunidad #{opportunity.opportunity_id}</option>)}
        </select>
      </div>
      <div className="crm-field">
        <label htmlFor="crm-activity-type">Tipo de actividad *</label>
        <select id="crm-activity-type" value={form.activity_type} disabled={loadingOptions} aria-invalid={Boolean(errors.activity_type)} onChange={(event) => update('activity_type', event.target.value)}>
          {options.types.map((type) => <option key={type.value} value={type.value}>{type.label}</option>)}
        </select>
        {errors.activity_type && <span className="crm-field-error" role="alert">{errors.activity_type}</span>}
      </div>
      <div className="crm-field">
        <label htmlFor="crm-activity-subject">Asunto *</label>
        <input id="crm-activity-subject" value={form.subject} maxLength={255} aria-invalid={Boolean(errors.subject)} onChange={(event) => update('subject', event.target.value)} />
        {errors.subject && <span className="crm-field-error" role="alert">{errors.subject}</span>}
      </div>
      <div className="crm-field">
        <label htmlFor="crm-activity-scheduled">Fecha y hora *</label>
        <input id="crm-activity-scheduled" type="datetime-local" value={form.scheduled_at} aria-invalid={Boolean(errors.scheduled_at)} onChange={(event) => update('scheduled_at', event.target.value)} />
        {errors.scheduled_at && <span className="crm-field-error" role="alert">{errors.scheduled_at}</span>}
      </div>
      <div className="crm-field">
        <label htmlFor="crm-activity-assigned">Responsable *</label>
        <select id="crm-activity-assigned" value={form.assigned_user_id} disabled={loadingOptions} aria-invalid={Boolean(errors.assigned_user_id)} onChange={(event) => update('assigned_user_id', event.target.value)}>
          <option value="">Seleccionar responsable</option>
          {options.responsible_users.map((user) => <option key={user.id_user} value={user.id_user}>{user.username}</option>)}
        </select>
        {errors.assigned_user_id && <span className="crm-field-error" role="alert">{errors.assigned_user_id}</span>}
      </div>
      <div className="crm-field crm-field-full">
        <label htmlFor="crm-activity-notes">Observaciones</label>
        <textarea id="crm-activity-notes" value={form.notes} maxLength={5000} onChange={(event) => update('notes', event.target.value)} />
      </div>
      <div className="crm-modal-footer crm-field-full">
        <button className="crm-secondary" type="button" disabled={saving} onClick={onCancel}>Cancelar</button>
        <button className="crm-primary" type="submit" disabled={saving || loadingOptions}>{saving ? 'Programando...' : 'Programar actividad'}</button>
      </div>
    </form>
  );
}
