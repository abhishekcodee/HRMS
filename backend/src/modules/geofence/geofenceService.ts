import { pool } from '../../database/index.js';
import { logger } from '../../utils/logger.js';
import { readSettings } from '../settings/companySettings.js';
import { GeoLocation, GeoMatch, formatDistance, isValidLatitude, isValidLongitude, matchLocation, toNumberOrNull } from './geoMath.js';

type Db = { query: (sql: string, params?: any[]) => Promise<any> };

/* ---------------------------------------------------------------------------
 * Schema (idempotent, runs once per process, same pattern as payrollSchemaSetup)
 * ------------------------------------------------------------------------- */

const STATEMENTS: string[] = [
  `CREATE TABLE IF NOT EXISTS attendance_locations (
    id VARCHAR(36) PRIMARY KEY,
    company_id VARCHAR(36) NOT NULL,
    name VARCHAR(120) NOT NULL,
    address VARCHAR(255) NULL,
    latitude DECIMAL(10,7) NOT NULL,
    longitude DECIMAL(10,7) NOT NULL,
    radius_m INT NOT NULL DEFAULT 200,
    all_employees TINYINT(1) NOT NULL DEFAULT 1,
    is_active TINYINT(1) NOT NULL DEFAULT 1,
    created_by VARCHAR(36) NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_attendance_locations_company (company_id, is_active)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS employee_attendance_locations (
    user_id VARCHAR(36) NOT NULL,
    location_id VARCHAR(36) NOT NULL,
    company_id VARCHAR(36) NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, location_id),
    INDEX idx_eal_location (location_id),
    INDEX idx_eal_company (company_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS attendance_punch_attempts (
    id VARCHAR(36) PRIMARY KEY,
    company_id VARCHAR(36) NULL,
    user_id VARCHAR(36) NOT NULL,
    punch_type VARCHAR(3) NOT NULL,
    work_date VARCHAR(10) NOT NULL,
    punch_time VARCHAR(8) NOT NULL,
    latitude DECIMAL(10,7) NULL,
    longitude DECIMAL(10,7) NULL,
    accuracy_m DECIMAL(8,1) NULL,
    is_mocked TINYINT(1) NOT NULL DEFAULT 0,
    result VARCHAR(10) NOT NULL,
    reason_code VARCHAR(40) NULL,
    location_id VARCHAR(36) NULL,
    distance_m INT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_punch_attempts_company (company_id, work_date, result),
    INDEX idx_punch_attempts_user (user_id, work_date)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  'ALTER TABLE attendance ADD COLUMN source VARCHAR(20) NULL',
  'ALTER TABLE attendance ADD COLUMN late_minutes INT NULL',
  'ALTER TABLE attendance ADD COLUMN check_in_lat DECIMAL(10,7) NULL',
  'ALTER TABLE attendance ADD COLUMN check_in_lng DECIMAL(10,7) NULL',
  'ALTER TABLE attendance ADD COLUMN check_in_accuracy_m DECIMAL(8,1) NULL',
  'ALTER TABLE attendance ADD COLUMN check_in_location_id VARCHAR(36) NULL',
  'ALTER TABLE attendance ADD COLUMN check_out_lat DECIMAL(10,7) NULL',
  'ALTER TABLE attendance ADD COLUMN check_out_lng DECIMAL(10,7) NULL',
  'ALTER TABLE attendance ADD COLUMN check_out_accuracy_m DECIMAL(8,1) NULL',
  'ALTER TABLE attendance ADD COLUMN check_out_location_id VARCHAR(36) NULL',
];

// 1050 table exists, 1060 duplicate column, 1061 duplicate key name
const IGNORABLE = new Set([1050, 1060, 1061]);

async function runGeofenceSchemaUpgrade(): Promise<void> {
  for (const sql of STATEMENTS) {
    try {
      await pool.query(sql);
    } catch (err: any) {
      if (!IGNORABLE.has(err?.errno)) {
        logger.warn(`Geofence schema statement skipped (${err?.code || err?.errno}): ${sql.slice(0, 80)}`);
      }
    }
  }
}

let ensured: Promise<void> | null = null;
export function ensureGeofenceSchema(): Promise<void> {
  if (!ensured) {
    ensured = runGeofenceSchemaUpgrade().catch((err) => {
      ensured = null;
      throw err;
    });
  }
  return ensured;
}

/* ---------------------------------------------------------------------------
 * Settings
 * ------------------------------------------------------------------------- */

export interface GeofenceSettings {
  /** When on, mobile punches outside an allowed location are refused. */
  geofenceRequired: boolean;
  /** Readings less accurate than this (metres) are refused when geofencing is on. */
  geofenceMaxAccuracyM: number;
  /** Refuse punches from phones that report a fake (mock) location. */
  geofenceBlockMocked: boolean;
  /** Also check the location on check-out (off = only check-in is fenced, for field staff who end the day elsewhere). */
  geofenceCheckOut: boolean;
  /** Company time zone used for the work date and punch time. */
  timezone: string;
}

export const GEOFENCE_DEFAULTS: GeofenceSettings = {
  geofenceRequired: false,
  geofenceMaxAccuracyM: 100,
  geofenceBlockMocked: true,
  geofenceCheckOut: true,
  timezone: 'Asia/Kolkata',
};

const asBool = (v: any, d: boolean) => (v === undefined || v === null || v === '' ? d : v === true || v === 'true' || v === 1 || v === '1');

export async function loadGeofenceSettings(companyId: string | null, db: Db = pool): Promise<GeofenceSettings> {
  try {
    const v = await readSettings(['geofenceRequired', 'geofenceMaxAccuracyM', 'geofenceBlockMocked', 'geofenceCheckOut', 'timezone'], companyId, db as any);
    const acc = toNumberOrNull(v.geofenceMaxAccuracyM);
    return {
      geofenceRequired: asBool(v.geofenceRequired, GEOFENCE_DEFAULTS.geofenceRequired),
      geofenceMaxAccuracyM: acc && acc >= 10 && acc <= 1000 ? acc : GEOFENCE_DEFAULTS.geofenceMaxAccuracyM,
      geofenceBlockMocked: asBool(v.geofenceBlockMocked, GEOFENCE_DEFAULTS.geofenceBlockMocked),
      geofenceCheckOut: asBool(v.geofenceCheckOut, GEOFENCE_DEFAULTS.geofenceCheckOut),
      timezone: typeof v.timezone === 'string' && v.timezone ? v.timezone : GEOFENCE_DEFAULTS.timezone,
    };
  } catch {
    return { ...GEOFENCE_DEFAULTS };
  }
}

/* ---------------------------------------------------------------------------
 * Allowed locations
 * ------------------------------------------------------------------------- */

/** Active locations this employee may punch at: company-wide locations plus ones assigned to them. */
export async function loadAllowedLocations(companyId: string, userId: string, db: Db = pool): Promise<GeoLocation[]> {
  await ensureGeofenceSchema();
  const [rows]: any = await db.query(
    `SELECT l.id, l.name, l.latitude, l.longitude, l.radius_m
     FROM attendance_locations l
     WHERE l.company_id = ? AND l.is_active = 1
       AND (l.all_employees = 1 OR EXISTS (
         SELECT 1 FROM employee_attendance_locations e WHERE e.location_id = l.id AND e.user_id = ?))`,
    [companyId, userId]
  );
  return rows.map((r: any) => ({
    id: r.id,
    name: r.name,
    latitude: Number(r.latitude),
    longitude: Number(r.longitude),
    radiusM: Number(r.radius_m),
  }));
}

/* ---------------------------------------------------------------------------
 * Punch evaluation
 * ------------------------------------------------------------------------- */

export interface PunchInput {
  latitude: number | null;
  longitude: number | null;
  accuracyM: number | null;
  isMocked: boolean;
}

export type PunchRefusalCode =
  | 'LOCATION_REQUIRED'
  | 'LOCATION_INVALID'
  | 'LOCATION_INACCURATE'
  | 'MOCK_LOCATION'
  | 'NO_LOCATIONS_CONFIGURED'
  | 'OUTSIDE_GEOFENCE';

export interface PunchDecision {
  allowed: boolean;
  code?: PunchRefusalCode;
  message?: string;
  /** HTTP status to send when refused */
  httpStatus?: number;
  match: GeoMatch | null;
  /** Coordinates to store (only when valid) */
  latitude: number | null;
  longitude: number | null;
  accuracyM: number | null;
}

/** Read latitude, longitude, accuracy and isMocked from a request body. */
export function readPunchInput(body: any): PunchInput {
  return {
    latitude: toNumberOrNull(body?.latitude),
    longitude: toNumberOrNull(body?.longitude),
    accuracyM: toNumberOrNull(body?.accuracy ?? body?.accuracyM),
    isMocked: body?.isMocked === true || body?.isMocked === 'true',
  };
}

/**
 * Decide whether a mobile punch is allowed. Pure apart from its inputs, so it is unit-tested directly.
 * With geofencing off, every punch is allowed and the location is only recorded (and matched, if possible).
 */
export function evaluatePunch(input: PunchInput, locations: GeoLocation[], settings: GeofenceSettings): PunchDecision {
  const hasCoords = input.latitude !== null && input.longitude !== null;
  const validCoords = hasCoords && isValidLatitude(input.latitude) && isValidLongitude(input.longitude)
    && !(input.latitude === 0 && input.longitude === 0);
  const latitude = validCoords ? input.latitude : null;
  const longitude = validCoords ? input.longitude : null;
  const accuracyM = input.accuracyM !== null && input.accuracyM >= 0 ? input.accuracyM : null;
  const match = validCoords && locations.length ? matchLocation(latitude!, longitude!, locations) : null;
  const base = { match, latitude, longitude, accuracyM };
  const refuse = (code: PunchRefusalCode, message: string, httpStatus = 400): PunchDecision => ({ allowed: false, code, message, httpStatus, ...base });

  if (!settings.geofenceRequired) return { allowed: true, ...base };

  if (!hasCoords) return refuse('LOCATION_REQUIRED', 'Turn on location for the Wokhman app and try again. Your company requires your location to mark attendance.');
  if (!validCoords) return refuse('LOCATION_INVALID', 'Your phone sent an invalid location. Turn location off and on again, then retry.');
  if (settings.geofenceBlockMocked && input.isMocked) return refuse('MOCK_LOCATION', 'A fake-location app is active on this phone. Turn it off to mark attendance.', 403);
  if (accuracyM === null || accuracyM > settings.geofenceMaxAccuracyM) {
    return refuse('LOCATION_INACCURATE', `Your location isn't precise enough${accuracyM !== null ? ` (about ${formatDistance(accuracyM)})` : ''}. Move near a window or outdoors and try again.`);
  }
  if (!locations.length) return refuse('NO_LOCATIONS_CONFIGURED', 'No attendance location is set up for you yet. Please contact HR.', 403);
  if (!match?.location) {
    const near = match?.nearest && match.nearestDistanceM !== null
      ? ` You are ${formatDistance(match.nearestDistanceM)} from ${match.nearest.name} (allowed within ${formatDistance(match.nearest.radiusM)}).`
      : '';
    return refuse('OUTSIDE_GEOFENCE', `You're outside your allowed work location.${near} If you are on duty elsewhere, raise an attendance correction.`, 403);
  }
  return { allowed: true, ...base };
}

/** Record every mobile punch attempt (accepted or refused) for HR's report and audits. */
export async function logPunchAttempt(params: {
  id: string;
  companyId: string | null;
  userId: string;
  punchType: 'IN' | 'OUT';
  workDate: string;
  punchTime: string;
  input: PunchInput;
  decision: PunchDecision;
}, db: Db = pool): Promise<void> {
  const { decision: d } = params;
  try {
    await db.query(
      `INSERT INTO attendance_punch_attempts
         (id, company_id, user_id, punch_type, work_date, punch_time, latitude, longitude, accuracy_m, is_mocked, result, reason_code, location_id, distance_m)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        params.id, params.companyId, params.userId, params.punchType, params.workDate, params.punchTime,
        d.latitude, d.longitude, d.accuracyM, params.input.isMocked ? 1 : 0,
        d.allowed ? 'ACCEPTED' : 'REFUSED', d.code || null,
        d.match?.location?.id || d.match?.nearest?.id || null,
        d.match?.distanceM ?? d.match?.nearestDistanceM ?? null,
      ]
    );
  } catch (err: any) {
    // Never block attendance because the attempt log failed
    logger.warn(`Could not log punch attempt: ${err?.message || err}`);
  }
}
