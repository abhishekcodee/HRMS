/**
 * Pure helpers for geo-fenced attendance. No database access, so they are easy to unit-test.
 */

export interface GeoLocation {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
  radiusM: number;
}

export interface GeoMatch {
  /** The allowed location the punch fell inside, or null when outside all of them. */
  location: GeoLocation | null;
  /** The closest allowed location and its distance (useful for the refusal message). */
  nearest: GeoLocation | null;
  nearestDistanceM: number | null;
  /** Distance to the matched location (when matched). */
  distanceM: number | null;
}

const EARTH_RADIUS_M = 6371000;
const rad = (deg: number) => (deg * Math.PI) / 180;

/** Great-circle (haversine) distance between two coordinates, in metres. */
export function distanceMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const dLat = rad(lat2 - lat1);
  const dLng = rad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function isValidLatitude(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= -90 && v <= 90;
}

export function isValidLongitude(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= -180 && v <= 180;
}

/** Parse a number sent as JSON number or numeric string; anything else becomes null. */
export function toNumberOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * Find the allowed location a point falls inside. A punch counts only when its distance to the
 * location's centre is within the location's radius (no tolerance is added for GPS accuracy;
 * poor readings are refused separately).
 */
export function matchLocation(lat: number, lng: number, locations: GeoLocation[]): GeoMatch {
  let nearest: GeoLocation | null = null;
  let nearestDistanceM: number | null = null;
  let best: GeoLocation | null = null;
  let bestDistance: number | null = null;

  for (const loc of locations) {
    const d = distanceMeters(lat, lng, loc.latitude, loc.longitude);
    if (nearestDistanceM === null || d < nearestDistanceM) {
      nearest = loc;
      nearestDistanceM = d;
    }
    if (d <= loc.radiusM && (bestDistance === null || d < bestDistance)) {
      best = loc;
      bestDistance = d;
    }
  }
  return {
    location: best,
    nearest,
    nearestDistanceM: nearestDistanceM === null ? null : Math.round(nearestDistanceM),
    distanceM: bestDistance === null ? null : Math.round(bestDistance),
  };
}

/** "1.2 km" / "350 m" for messages shown to employees. */
export function formatDistance(m: number): string {
  return m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`;
}

export interface ZonedNow {
  /** YYYY-MM-DD in the zone */
  date: string;
  /** HH:MM:SS in the zone */
  time: string;
  /** Minutes since midnight in the zone */
  minutes: number;
}

/**
 * Current date and time in a time zone (default India). The server itself may run in UTC
 * (for example on Vercel), so `new Date().toTimeString()` cannot be used for attendance.
 */
export function nowInZone(timeZone = 'Asia/Kolkata', at: Date = new Date()): ZonedNow {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-CA', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }).formatToParts(at);
  } catch {
    return nowInZone('Asia/Kolkata', at);
  }
  const get = (t: string) => parts.find((p) => p.type === t)?.value || '00';
  const hour = get('hour') === '24' ? '00' : get('hour');
  const date = `${get('year')}-${get('month')}-${get('day')}`;
  const time = `${hour}:${get('minute')}:${get('second')}`;
  return { date, time, minutes: Number(hour) * 60 + Number(get('minute')) };
}

/** The calendar day before a YYYY-MM-DD date. */
export function previousDate(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}
