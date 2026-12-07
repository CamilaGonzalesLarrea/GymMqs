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
  const date = new Date(String(value).replace(' ', 'T'));
  return Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat('es-BO', { dateStyle: 'short', timeStyle: 'short' }).format(date)
    : '-';
}

function activityStatus(activity) {
  const status = activity.display_status || activity.status;
  return STATUSES[status] || ['Pendiente', 'pending'];
}

export default function CrmActivityHistory({ activities = [], emptyMessage = 'No existen actividades comerciales.' }) {
  if (!activities.length) return <p className="crm-activity-history-empty">{emptyMessage}</p>;

  return (
    <ul className="crm-activity-history">
      {activities.map((activity) => {
        const [label, className] = activityStatus(activity);
        const resultLabel = RESULTS[activity.result] || activity.result;
        return (
          <li className="crm-activity-history-item" key={activity.activity_id}>
            <div className="crm-activity-history-heading">
              <strong>{activity.subject || 'Actividad comercial'}</strong>
              <span className={`crm-activity-history-status crm-activity-history-status-${className}`}>{label}</span>
            </div>
            <dl className="crm-activity-history-details">
              <div><dt>Tipo</dt><dd>{TYPES[activity.activity_type] || activity.activity_type}</dd></div>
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
