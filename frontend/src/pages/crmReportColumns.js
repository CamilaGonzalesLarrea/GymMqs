const PROSPECT_STATUSES = [
  ['NEW', 'Nuevo'],
  ['IN_PROGRESS', 'En seguimiento'],
  ['CONVERTED', 'Convertido'],
  ['DISCARDED', 'Descartado'],
];

const STAGES = [
  ['NEW', 'Nuevo'],
  ['CONTACTED', 'Contactado'],
  ['VISIT_SCHEDULED', 'Visita programada'],
  ['ENROLLMENT_PENDING', 'Inscripción en trámite'],
  ['WON', 'Ganada'],
  ['LOST', 'Perdida'],
];

const ACTIVITY_STATUSES = [
  ['PENDING', 'Pendiente'],
  ['OVERDUE', 'Vencida'],
  ['COMPLETED', 'Realizada'],
  ['CANCELLED', 'Cancelada'],
];

export const ACTIVITY_TYPES = [
  ['CALL', 'Llamada'],
  ['VISIT', 'Visita'],
  ['MESSAGE', 'Mensaje'],
  ['TASK', 'Tarea'],
  ['WHATSAPP', 'WhatsApp'],
  ['EMAIL', 'Correo electrónico'],
  ['GYM_VISIT', 'Visita al gimnasio'],
  ['FOLLOW_UP', 'Seguimiento'],
  ['OTHER', 'Otro'],
];

export const REPORT_FILTER_OPTIONS = {
  prospects: PROSPECT_STATUSES,
  opportunities: STAGES,
  activities: ACTIVITY_STATUSES,
};

const SOURCES = {
  IN_PERSON: 'Presencial',
  PHONE: 'Llamada telefónica',
  WHATSAPP: 'WhatsApp',
  SOCIAL_MEDIA: 'Redes sociales',
  REFERRAL: 'Referencia',
  OTHER: 'Otro',
};

const RESULTS = {
  INTERESTED: 'Interesado',
  REQUESTS_INFORMATION: 'Solicita información',
  VISIT_COMPLETED: 'Visita realizada',
  NO_RESPONSE: 'Sin respuesta',
  NOT_CONTINUE: 'No continuará',
  ENROLLMENT_PENDING: 'Inscripción en trámite',
  OTHER: 'Otro',
};

const DATE_TIME = new Intl.DateTimeFormat('es-BO', {
  dateStyle: 'short',
  timeStyle: 'short',
  timeZone: 'America/La_Paz',
});
const MONEY = new Intl.NumberFormat('es-BO', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function formatLocalDateTime(value) {
  if (!value) return '—';
  const date = new Date(`${String(value).replace(' ', 'T')}-04:00`);
  return Number.isNaN(date.getTime()) ? '—' : DATE_TIME.format(date);
}

function formatUtcDateTime(value) {
  if (!value) return 'No disponible';
  const date = new Date(`${String(value).replace(' ', 'T')}Z`);
  return Number.isNaN(date.getTime()) ? '—' : DATE_TIME.format(date);
}

function formatMoney(value) {
  const number = Number(value);
  return Number.isFinite(number) ? `Bs ${MONEY.format(number)}` : '—';
}

function finiteNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function labelOf(options, key, fallback = '—') {
  return options[key] || fallback;
}

export const REPORT_COLUMNS = {
  prospects: [
    { label: 'Prospecto', value: (row) => row.prospect_name || '—' },
    { label: 'Origen', value: (row) => labelOf(SOURCES, row.contact_source) },
    {
      label: 'Estado',
      value: (row) => labelOf(Object.fromEntries(PROSPECT_STATUSES), row.status),
      type: 'status',
    },
    { label: 'Responsable', value: (row) => row.responsible_name || '—' },
    {
      label: 'Fecha de registro',
      value: (row) => formatLocalDateTime(row.created_at),
      excelValue: (row) => row.created_at,
      type: 'date-local',
    },
  ],
  opportunities: [
    { label: 'Prospecto', value: (row) => row.prospect_name || '—' },
    { label: 'Plan', value: (row) => row.plan_name || '—' },
    { label: 'Etapa', value: (row) => labelOf(Object.fromEntries(STAGES), row.stage), type: 'status' },
    { label: 'Responsable', value: (row) => row.responsible_name || '—' },
    {
      label: 'Importe estimado',
      value: (row) => formatMoney(row.estimated_amount),
      excelValue: (row) => finiteNumber(row.estimated_amount),
      type: 'money',
    },
    {
      label: 'Fecha de creación',
      value: (row) => formatLocalDateTime(row.created_at),
      excelValue: (row) => row.created_at,
      type: 'date-local',
    },
    {
      label: 'Fecha de cierre',
      value: (row) => formatUtcDateTime(row.closed_at),
      excelValue: (row) => row.closed_at,
      type: 'date-utc',
    },
  ],
  activities: [
    { label: 'Prospecto', value: (row) => row.prospect_name || '—' },
    { label: 'Asunto', value: (row) => row.subject || '—' },
    {
      label: 'Tipo',
      value: (row) => labelOf(Object.fromEntries(ACTIVITY_TYPES), row.activity_type),
    },
    { label: 'Responsable', value: (row) => row.responsible_name || '—' },
    {
      label: 'Fecha programada',
      value: (row) => formatLocalDateTime(row.scheduled_at),
      excelValue: (row) => row.scheduled_at,
      type: 'date-local',
    },
    {
      label: 'Estado',
      value: (row) => labelOf(Object.fromEntries(ACTIVITY_STATUSES), row.display_status),
      type: 'status',
    },
    {
      label: 'Resultado',
      value: (row) => row.result
        ? `${labelOf(RESULTS, row.result)}${row.result_detail ? `: ${row.result_detail}` : ''}`
        : '—',
    },
  ],
  conversions: [
    { label: 'Prospecto', value: (row) => row.prospect_name || '—' },
    { label: 'Cliente vinculado', value: (row) => row.customer_name || 'No disponible' },
    {
      label: 'Fecha de registro',
      value: (row) => formatLocalDateTime(row.created_at),
      excelValue: (row) => row.created_at,
      type: 'date-local',
    },
    {
      label: 'Fecha de conversión',
      value: (row) => formatUtcDateTime(row.conversion_date),
      excelValue: (row) => row.conversion_date,
      type: 'date-utc',
    },
    {
      label: 'Oportunidades ganadas',
      value: (row) => String(finiteNumber(row.won_opportunities) || 0),
      excelValue: (row) => finiteNumber(row.won_opportunities) || 0,
      type: 'number',
    },
  ],
  'loss-reasons': [
    { label: 'Motivo', value: (row) => row.reason || 'Sin motivo registrado' },
    {
      label: 'Cantidad',
      value: (row) => String(finiteNumber(row.quantity) || 0),
      excelValue: (row) => finiteNumber(row.quantity) || 0,
      type: 'number',
    },
    {
      label: 'Porcentaje',
      value: (row) => `${finiteNumber(row.percentage) || 0}%`,
      excelValue: (row) => (finiteNumber(row.percentage) || 0) / 100,
      type: 'percentage',
    },
  ],
  'activity-compliance': [
    { label: 'Indicador', value: (row) => row.metric },
    {
      label: 'Cantidad',
      value: (row) => `${row.quantity}${row.unit ? row.unit : ''}`,
      excelValue: (row) => (row.unit === '%' ? finiteNumber(row.quantity) / 100 : finiteNumber(row.quantity)),
      type: (row) => (row.unit === '%' ? 'percentage' : 'number'),
    },
  ],
};

export const REPORT_FILE_NAMES = {
  prospects: 'MQS_Reporte_Prospectos.xlsx',
  opportunities: 'MQS_Reporte_Oportunidades.xlsx',
  activities: 'MQS_Reporte_Actividades.xlsx',
  conversions: 'MQS_Reporte_Conversiones.xlsx',
  'loss-reasons': 'MQS_Reporte_Motivos_Perdida.xlsx',
  'activity-compliance': 'MQS_Reporte_Cumplimiento.xlsx',
};
