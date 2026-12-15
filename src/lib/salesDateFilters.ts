export type SalesDatePreset = 'all' | 'today' | 'yesterday' | 'this_week' | 'this_month' | 'custom';

/**
 * Formats a local Date as YYYY-MM-DD using the local calendar (never UTC).
 */
export function formatLocalDateYYYYMMDD(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getLocalTodayYYYYMMDD(now: Date = new Date()): string {
  return formatLocalDateYYYYMMDD(now);
}

/**
 * Computes inclusive { startDate, endDate } in YYYY-MM-DD local calendar format
 * for a given preset.
 *
 * Week convention: Egyptian calendar week starts on Saturday (day 6).
 */
export function getPresetDateRange(
  preset: Exclude<SalesDatePreset, 'custom' | 'all'>,
  now: Date = new Date()
): { startDate: string; endDate: string } {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const todayStr = formatLocalDateYYYYMMDD(today);

  if (preset === 'today') {
    return { startDate: todayStr, endDate: todayStr };
  }

  if (preset === 'yesterday') {
    const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
    const yStr = formatLocalDateYYYYMMDD(yesterday);
    return { startDate: yStr, endDate: yStr };
  }

  if (preset === 'this_week') {
    // Saturday = 6, Sunday = 0, Monday = 1, ..., Friday = 5
    const dayOfWeek = today.getDay();
    const daysSinceSaturday = (dayOfWeek + 1) % 7;
    const weekStart = new Date(today.getFullYear(), today.getMonth(), today.getDate() - daysSinceSaturday);
    return { startDate: formatLocalDateYYYYMMDD(weekStart), endDate: todayStr };
  }

  // this_month
  const monthStart = new Date(today.getFullYear(), today.getMonth(), 1);
  return { startDate: formatLocalDateYYYYMMDD(monthStart), endDate: todayStr };
}

/**
 * Clamps a custom date selection so that:
 * - endDate cannot exceed today
 * - startDate cannot exceed endDate (or today if endDate is empty)
 */
export function clampCustomDateRange(
  startDate: string,
  endDate: string,
  todayStr: string = getLocalTodayYYYYMMDD()
): { startDate: string; endDate: string } {
  let clampedEnd = endDate && endDate > todayStr ? todayStr : endDate;
  const maxStart = clampedEnd || todayStr;
  let clampedStart = startDate && startDate > maxStart ? maxStart : startDate;
  return { startDate: clampedStart, endDate: clampedEnd };
}
