import { API_BASE_URL, getAuthHeaders } from '../config/api';

/** Client for the geo-fenced attendance endpoints under /api/v1/attendance (HR only). */

export interface AttendanceLocation {
  id: string;
  name: string;
  address: string | null;
  latitude: number;
  longitude: number;
  radiusM: number;
  allEmployees: boolean;
  isActive: boolean;
  assignedCount?: number;
}

export interface LocationInput {
  name: string;
  address?: string | null;
  latitude: number;
  longitude: number;
  radiusM: number;
  allEmployees: boolean;
  isActive?: boolean;
}

export interface GeofenceSettings {
  geofenceRequired: boolean;
  geofenceMaxAccuracyM: number;
  geofenceBlockMocked: boolean;
  geofenceCheckOut: boolean;
  timezone?: string;
}

export interface PunchAttempt {
  id: string;
  userId: string;
  employeeCode: string | null;
  employeeName: string;
  punchType: 'IN' | 'OUT';
  workDate: string;
  punchTime: string;
  latitude: number | null;
  longitude: number | null;
  accuracyM: number | null;
  isMocked: boolean;
  result: 'ACCEPTED' | 'REFUSED';
  reasonCode: string | null;
  distanceM: number | null;
  locationName: string | null;
}

export interface AssignedEmployee {
  id: string;
  employeeCode: string | null;
  fullName: string;
}

async function call<T>(path: string, init: RequestInit = {}): Promise<{ data: T; message?: string }> {
  const res = await fetch(`${API_BASE_URL}/attendance${path}`, {
    ...init,
    headers: { ...getAuthHeaders(), ...(init.headers || {}) },
  });
  const json = await res.json().catch(() => null);
  if (!res.ok || !json?.success) throw new Error(json?.error?.message || `Request failed (${res.status})`);
  return { data: json.data as T, message: json.message };
}

export const geofenceApi = {
  listLocations: (includeInactive = false) =>
    call<AttendanceLocation[]>(`/locations${includeInactive ? '?includeInactive=true' : ''}`).then((r) => r.data),
  createLocation: (body: LocationInput) => call<AttendanceLocation>('/locations', { method: 'POST', body: JSON.stringify(body) }),
  updateLocation: (id: string, body: Partial<LocationInput>) =>
    call<AttendanceLocation>(`/locations/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deactivateLocation: (id: string) => call<null>(`/locations/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  getLocationEmployees: (id: string) => call<AssignedEmployee[]>(`/locations/${encodeURIComponent(id)}/employees`).then((r) => r.data),
  setLocationEmployees: (id: string, userIds: string[]) =>
    call<{ count: number }>(`/locations/${encodeURIComponent(id)}/employees`, { method: 'PUT', body: JSON.stringify({ userIds }) }),
  getSettings: () => call<GeofenceSettings>('/geofence-settings').then((r) => r.data),
  saveSettings: (body: Partial<GeofenceSettings>) => call<GeofenceSettings>('/geofence-settings', { method: 'PUT', body: JSON.stringify(body) }),
  listAttempts: (q: { date?: string; result?: string }) => {
    const p = new URLSearchParams();
    if (q.date) p.set('date', q.date);
    if (q.result) p.set('result', q.result);
    return call<PunchAttempt[]>(`/punch-attempts${p.toString() ? `?${p}` : ''}`).then((r) => r.data);
  },
};

/**
 * Read coordinates from what HR pastes: "19.1136, 72.8697", or a Google Maps link
 * (…/@19.1136,72.8697,17z, …?q=19.1136,72.8697, or …!3d19.1136!4d72.8697).
 */
export function parseCoordinates(text: string): { latitude: number; longitude: number } | null {
  const s = String(text || '').trim();
  if (!s) return null;
  const patterns = [
    /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/,
    /@(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/,
    /[?&](?:q|query|ll|destination)=(-?\d+(?:\.\d+)?)(?:,|%2C)\s*(-?\d+(?:\.\d+)?)/i,
    /^(-?\d+(?:\.\d+)?)\s*[,\s]\s*(-?\d+(?:\.\d+)?)$/,
  ];
  for (const re of patterns) {
    const m = s.match(re);
    if (m) {
      const latitude = Number(m[1]);
      const longitude = Number(m[2]);
      if (Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180 && !(latitude === 0 && longitude === 0)) {
        return { latitude, longitude };
      }
    }
  }
  return null;
}

/** Google Maps link for a point, for "View on map". */
export const mapsLink = (lat: number, lng: number) => `https://www.google.com/maps?q=${lat},${lng}`;

/** OpenStreetMap embed URL centred on a point with a marker (no API key needed). */
export function osmEmbedUrl(lat: number, lng: number, radiusM: number): string {
  const pad = Math.max(radiusM * 2.2, 300); // metres around the point
  const dLat = pad / 111195;
  const dLng = pad / (111195 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)));
  const bbox = [lng - dLng, lat - dLat, lng + dLng, lat + dLat].map((n) => n.toFixed(6)).join(',');
  return `https://www.openstreetmap.org/export/embed.html?bbox=${bbox}&layer=mapnik&marker=${lat.toFixed(6)},${lng.toFixed(6)}`;
}

export const REASON_LABELS: Record<string, string> = {
  LOCATION_REQUIRED: 'Location off',
  LOCATION_INVALID: 'Invalid location',
  LOCATION_INACCURATE: 'GPS not precise',
  MOCK_LOCATION: 'Fake GPS app',
  NO_LOCATIONS_CONFIGURED: 'No location assigned',
  OUTSIDE_GEOFENCE: 'Outside location',
};

export const formatDistance = (m: number | null | undefined) =>
  m === null || m === undefined ? '—' : m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`;
