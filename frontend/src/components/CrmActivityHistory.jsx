import './CrmActivityHistory.css';

const TYPES = {
  CALL: 'Llamada telefónica',
  VISIT: 'Visita',
  MESSAGE: 'Mensaje',
  TASK: 'Tarea',
  WHATSAPP: 'Mensaje de WhatsApp',
  EMAIL: 'Correo electrónico',
  GYM_VISIT: 'Visita al gimnasio',
  FOLLOW_UP: 'Seguimiento comercial',
  OTHER: 'Otra actividad',
};

const RESULTS = {
  INTERESTED: 'Interesado',
  REQUESTS_INFORMATION: 'Solicita más información',
  VISIT_COMPLETED: 'Visita realizada',
  NO_RESPONSE: 'No responde',
  NOT_CONTINUE: 'No continúa',
  ENROLLMENT_PENDING: 'Inscripción en trámite',
  OTHER: 'Otro',
};

const STATUSES = {
  PENDING: ['Pendiente', 'pending'],
  COMPLETED: ['Completada', 'completed'],
  OVERDUE: ['Vencida', 'overdue'],
  CANCELLED: ['Cancelada', 'cancelled'],
};

function dateLabel(value) {
  if (!value) return '-';
  const raw = String(value).replace(' ', 'T');
  const date = new Date(/[zZ]|[+-]\d{2}:\d{2}$/.test(raw) ? raw : `${raw}-04:00`);
  return Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat('es-BO', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/La_Paz' }).format(date)
    : '-';
}

function activityStatus(activity) {
  const status = activity.display_status || activity.status;
  return STATUSES[status] || ['Estado no disponible', 'pending'];
}

export default function CrmActivityHistory({ activities = [], emptyMessage = 'No existen actividades comerciales.' }) {
  if (!activities.length) return <p className="crm-activity-history-empty">{emptyMessage}</p>;

  return (
    <ul className="crm-activity-history">
      {activities.map((activity) => {
        const [label, className] = activityStatus(activity);
        const resultLabel = activity.result ? RESULTS[activity.result] || 'Resultado no disponible' : '';
        return (
          <li className="crm-activity-history-item" key={activity.activity_id}>
            <div className="crm-activity-history-heading">
              <strong>{activity.subject || 'Actividad comercial'}</strong>
              <span className={`crm-activity-history-status crm-activity-history-status-${className}`}>{label}</span>
            </div>
            <dl className="crm-activity-history-details">
              <div><dt>Tipo</dt><dd>{TYPES[activity.activity_type] || 'Tipo no disponible'}</dd></div>
              <div><dt>Fecha programada</dt><dd>{dateLabel(activity.scheduled_at)}</dd></div>
              <div><dt>Responsable</dt><dd>{activity.responsible_name || '-'}</dd></div>
              {resultLabel && <div><dt>Resultado</dt><dd>{resultLabel}{activity.result_detail ? `: ${activity.result_detail}` : ''}</dd></div>}
              {activity.notes && <div className="crm-activity-history-notes"><dt>Observaciones</dt><dd>{activity.notes}</dd></div>}
            </dl>
          </li>
        );
      })}
    </ul>
  );
}
