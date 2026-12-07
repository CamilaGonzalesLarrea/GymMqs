export function activityListParams(page, filters, reminderFilter) {
  const params = { page, limit: 15 };
  if (reminderFilter) {
    params.reminder = reminderFilter;
  } else {
    Object.entries(filters).forEach(([key, value]) => {
      if (value) params[key] = value;
    });
  }
  return params;
}
