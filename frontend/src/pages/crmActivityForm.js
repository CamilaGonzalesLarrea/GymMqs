export function trimmed(value) {
  return typeof value === 'string' ? value.trim() : '';
}

export function apiDateTime(value) {
  return typeof value === 'string' ? value.replace('T', ' ') : '';
}
