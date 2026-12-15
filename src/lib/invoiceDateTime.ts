const CAIRO_TZ = 'Africa/Cairo';

/**
 * Formats an ISO timestamp into 12-hour Egyptian Arabic time:
 * e.g. "09:15 ص", "12:30 م", "04:45 م", "12:00 ص".
 *
 * Returns null if timestamp is missing, empty, or invalid (never fabricates a time).
 */
export function formatEgyptTime12Hour(timestamp?: string | null): string | null {
  if (!timestamp || !timestamp.trim()) return null;

  // A bare YYYY-MM-DD date has no issuance time
  if (/^\d{4}-\d{2}-\d{2}$/.test(timestamp.trim())) {
    return null;
  }

  const parsed = new Date(timestamp);
  if (Number.isNaN(parsed.getTime())) return null;

  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: CAIRO_TZ,
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).formatToParts(parsed);

  const hour = parts.find(p => p.type === 'hour')?.value ?? '12';
  const minute = parts.find(p => p.type === 'minute')?.value ?? '00';
  const dayPeriod = parts.find(p => p.type === 'dayPeriod')?.value?.toUpperCase() ?? 'AM';
  const marker = dayPeriod === 'PM' ? 'م' : 'ص';

  return `${hour}:${minute} ${marker}`;
}

/**
 * Formats a date string (YYYY-MM-DD or ISO timestamp) into DD/MM/YYYY
 * using Africa/Cairo for timestamps and exact calendar parts for YYYY-MM-DD.
 */
export function formatEgyptDate(dateOrTimestamp?: string | null): string {
  if (!dateOrTimestamp || !dateOrTimestamp.trim()) return '';
  const trimmed = dateOrTimestamp.trim();

  const bareDateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (bareDateMatch) {
    const [, y, m, d] = bareDateMatch;
    return `${d}/${m}/${y}`;
  }

  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return trimmed;

  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: CAIRO_TZ,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).formatToParts(parsed);

  const day = parts.find(p => p.type === 'day')?.value ?? '01';
  const month = parts.find(p => p.type === 'month')?.value ?? '01';
  const year = parts.find(p => p.type === 'year')?.value ?? '2026';

  return `${day}/${month}/${year}`;
}

export function formatEgyptDateTime(timestamp: string): { date: string; time: string } {
  return {
    date: formatEgyptDate(timestamp),
    time: formatEgyptTime12Hour(timestamp) ?? '',
  };
}

/**
 * Builds a dynamic invoice filename using the invoice's actual issue date (YYYY-MM-DD),
 * preserving historical years (e.g. 2026) and automatically using new years (e.g. 2027).
 */
export function buildInvoiceFilename(
  prefix: string,
  invoiceNumber: string,
  issueDate?: string | null,
  ext?: string
): string {
  const datePart =
    issueDate && /^\d{4}-\d{2}-\d{2}/.test(issueDate.trim())
      ? issueDate.trim().slice(0, 10)
      : new Date().toISOString().slice(0, 10);
  const base = `${prefix}_${invoiceNumber}_${datePart}`;
  if (!ext) return base;
  const cleanExt = ext.replace(/^\./, '');
  return `${base}.${cleanExt}`;
}
