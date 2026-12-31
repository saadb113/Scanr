// Chart timezone + time-format helpers (pure, DOM-free).
//
// Timezone values: 'utc', 'local', or any IANA name (e.g. 'Asia/Karachi').
// Time formats: 'HH:mm' (24h), 'HH:mm:ss', 'hh:mm A' (12h AM/PM),
// 'hh:mm:ss A'. Every chart surface (time axis ticks, crosshair label,
// bottom-bar clock, status line) formats through here so the settings
// apply everywhere consistently.

const FALLBACK_ZONES = [
  'UTC', 'Europe/London', 'Europe/Paris', 'Europe/Berlin', 'Europe/Moscow',
  'Asia/Dubai', 'Asia/Karachi', 'Asia/Kolkata', 'Asia/Dhaka', 'Asia/Bangkok',
  'Asia/Singapore', 'Asia/Shanghai', 'Asia/Tokyo', 'Australia/Sydney',
  'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles',
  'America/Sao_Paulo', 'Africa/Cairo', 'Africa/Lagos', 'Pacific/Auckland',
];

export function allTimezones() {
  try {
    const zones = Intl.supportedValuesOf('timeZone');
    if (Array.isArray(zones) && zones.length > 50) return zones;
  } catch { /* older runtime */ }
  return FALLBACK_ZONES;
}

export function isValidTimezone(tz) {
  if (tz === 'utc' || tz === 'local') return true;
  if (typeof tz !== 'string' || !tz) return false;
  try {
    Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch { return false; }
}

export function normalizeTimezone(tz) {
  if (tz === 'local') return 'local';
  if (!tz || tz === 'utc' || tz === 'UTC') return 'utc';
  return isValidTimezone(tz) ? tz : 'utc';
}

// Intl timeZone option for a stored value (undefined = browser local).
export function resolveTimeZone(tz) {
  const n = normalizeTimezone(tz);
  if (n === 'local') return undefined;
  if (n === 'utc') return 'UTC';
  return n;
}

export function timezoneLabel(tz) {
  const n = normalizeTimezone(tz);
  if (n === 'utc') return 'UTC';
  if (n === 'local') return 'Local time';
  return n.replace(/_/g, ' ');
}

export function timezoneShortLabel(tz) {
  const n = normalizeTimezone(tz);
  if (n === 'utc') return 'UTC';
  if (n === 'local') return 'Local';
  const city = n.split('/').pop().replace(/_/g, ' ');
  return city;
}

// Options for the settings dropdown: UTC + Local first, then every IANA
// zone. `query` filters by name/city for the searchable picker.
export function timezoneOptions(query = '') {
  const q = String(query || '').trim().toLowerCase();
  const zones = allTimezones().filter((z) => z !== 'UTC');
  const opts = [
    { value: 'utc', label: 'UTC' },
    { value: 'local', label: 'Local time' },
    ...zones.map((z) => ({ value: z, label: z.replace(/_/g, ' ') })),
  ];
  if (!q) return opts;
  return opts.filter((o) => o.label.toLowerCase().includes(q) || o.value.toLowerCase().includes(q));
}

export const TIME_FORMATS = ['HH:mm', 'HH:mm:ss', 'hh:mm A', 'hh:mm:ss A'];
export function normalizeTimeFormat(fmt) {
  return TIME_FORMATS.includes(fmt) ? fmt : 'HH:mm';
}
export const is12Hour = (fmt) => normalizeTimeFormat(fmt).startsWith('hh');

// Format unix seconds as a clock time in the chosen zone/format.
// 12h renders like "02:20 PM"; 24h like "14:20" / "14:20:09".
export function formatChartTime(unixSeconds, { timezone = 'utc', timeFormat = 'HH:mm' } = {}) {
  const fmt = normalizeTimeFormat(timeFormat);
  const d = new Date(Number(unixSeconds) * 1000);
  if (Number.isNaN(d.getTime())) return '';
  const withSeconds = fmt.includes(':ss');
  try {
    return d.toLocaleTimeString('en-US', {
      timeZone: resolveTimeZone(timezone),
      hour12: is12Hour(fmt),
      hour: '2-digit',
      minute: '2-digit',
      ...(withSeconds ? { second: '2-digit' } : {}),
    });
  } catch {
    return d.toISOString().slice(11, withSeconds ? 19 : 16);
  }
}

export const DATE_FORMATS = ['yyyy-MM-dd', 'dd MMM yyyy', 'MM/dd/yyyy', 'dd/MM/yyyy'];
export function formatChartDate(unixSeconds, { timezone = 'utc', dateFormat = 'yyyy-MM-dd' } = {}) {
  const d = new Date(Number(unixSeconds) * 1000);
  if (Number.isNaN(d.getTime())) return '';
  const tz = resolveTimeZone(timezone);
  try {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(d).map((x) => [x.type, x.value]));
    const mon = d.toLocaleDateString('en-US', { timeZone: tz, month: 'short' });
    switch (dateFormat) {
      case 'dd MMM yyyy': return `${parts.day} ${mon} ${parts.year}`;
      case 'MM/dd/yyyy': return `${parts.month}/${parts.day}/${parts.year}`;
      case 'dd/MM/yyyy': return `${parts.day}/${parts.month}/${parts.year}`;
      default: return `${parts.year}-${parts.month}-${parts.day}`;
    }
  } catch {
    return d.toISOString().slice(0, 10);
  }
}

export function formatChartDateTime(unixSeconds, opts = {}) {
  return `${formatChartDate(unixSeconds, opts)} ${formatChartTime(unixSeconds, opts)}`;
}

// Time-axis tick label. tickMarkType follows lightweight-charts:
// 0 Year, 1 Month, 2 DayOfMonth, 3 Time, 4 TimeWithSeconds.
export function formatTickMark(unixSeconds, tickMarkType, { timezone = 'utc', timeFormat = 'HH:mm', dateFormat = 'yyyy-MM-dd' } = {}) {
  const d = new Date(Number(unixSeconds) * 1000);
  if (Number.isNaN(d.getTime())) return '';
  const tz = resolveTimeZone(timezone);
  try {
    if (tickMarkType === 0) return d.toLocaleDateString('en-US', { timeZone: tz, year: 'numeric' });
    if (tickMarkType === 1) return d.toLocaleDateString('en-US', { timeZone: tz, month: 'short', year: '2-digit' });
    if (tickMarkType === 2) {
      // Day ticks honour the date-format setting's ordering.
      if (dateFormat === 'MM/dd/yyyy') return d.toLocaleDateString('en-US', { timeZone: tz, month: 'numeric', day: 'numeric' });
      if (dateFormat === 'yyyy-MM-dd') return formatChartDate(unixSeconds, { timezone, dateFormat }).slice(5);
      return d.toLocaleDateString('en-US', { timeZone: tz, day: 'numeric', month: 'short' });
    }
    return formatChartTime(unixSeconds, {
      timezone,
      timeFormat: tickMarkType === 4 && !normalizeTimeFormat(timeFormat).includes(':ss')
        ? (is12Hour(timeFormat) ? 'hh:mm:ss A' : 'HH:mm:ss')
        : timeFormat,
    });
  } catch {
    return d.toISOString().slice(11, 16);
  }
}
