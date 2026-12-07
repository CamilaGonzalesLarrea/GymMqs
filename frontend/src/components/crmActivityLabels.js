const ACTIONS = {
  CREATED: 'Creada',
  UPDATED: 'Actualizada',
  COMPLETED: 'Completada',
  RESCHEDULED: 'Reprogramada',
  CANCELLED: 'Cancelada',
};

export function activityActionLabel(action) {
  return ACTIONS[action] || 'Actividad actualizada';
}
