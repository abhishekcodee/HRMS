import { Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { pool } from '../../database/index.js';
import { AuthRequest } from '../../middleware/authMiddleware.js';
import { getTenantId } from '../../middleware/tenantMiddleware.js';
import { companySettingKey } from '../settings/companySettings.js';
import { isValidLatitude, isValidLongitude, toNumberOrNull } from './geoMath.js';
import { GEOFENCE_DEFAULTS, ensureGeofenceSchema, loadGeofenceSettings } from './geofenceService.js';

/**
 * HR endpoints for geo-fenced mobile attendance (mounted under /api/v1/attendance, HR only):
 *   GET    /locations                      list work locations (with assigned-employee counts)
 *   POST   /locations                      create
 *   PATCH  /locations/:id                  update (name, address, coordinates, radius, all_employees, is_active)
 *   DELETE /locations/:id                  deactivate (kept for history of past punches)
 *   GET    /locations/:id/employees        employees assigned to a location
 *   PUT    /locations/:id/employees        replace the assigned employees { userIds: [] }
 *   GET    /geofence-settings              company geofence rules
 *   PUT    /geofence-settings              update rules
 *   GET    /punch-attempts                 mobile punch attempts (?date=YYYY-MM-DD&result=REFUSED)
 */

const MIN_RADIUS_M = 25;
const MAX_RADIUS_M = 5000;

const fail = (res: Response, status: number, code: string, message: string) =>
  res.status(status).json({ success: false, error: { code, message } });

function mapLocation(r: any) {
  return {
    id: r.id,
    name: r.name,
    address: r.address,
    latitude: Number(r.latitude),
    longitude: Number(r.longitude),
    radiusM: Number(r.radius_m),
    allEmployees: Boolean(Number(r.all_employees)),
    isActive: Boolean(Number(r.is_active)),
    assignedCount: r.assigned_count !== undefined ? Number(r.assigned_count) : undefined,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

/** Validate a create/update body. `partial` allows missing fields (PATCH). */
function readLocationBody(body: any, partial: boolean): { error?: string; values: Record<string, any> } {
  const values: Record<string, any> = {};
  if (!partial || body?.name !== undefined) {
    const name = String(body?.name ?? '').trim();
    if (name.length < 2 || name.length > 120) return { error: 'Enter a location name (2–120 characters).', values };
    values.name = name;
  }
  if (body?.address !== undefined) values.address = String(body.address || '').trim().slice(0, 255) || null;
  if (!partial || body?.latitude !== undefined || body?.longitude !== undefined) {
    const lat = toNumberOrNull(body?.latitude);
    const lng = toNumberOrNull(body?.longitude);
    if (!isValidLatitude(lat) || !isValidLongitude(lng) || (lat === 0 && lng === 0)) {
      return { error: 'Pick the location on the map (valid latitude and longitude are required).', values };
    }
    values.latitude = lat;
    values.longitude = lng;
  }
  if (!partial || body?.radiusM !== undefined) {
    const r = toNumberOrNull(body?.radiusM ?? 200);
    if (r === null || r < MIN_RADIUS_M || r > MAX_RADIUS_M) return { error: `Radius must be between ${MIN_RADIUS_M} m and ${MAX_RADIUS_M} m.`, values };
    values.radius_m = Math.round(r);
  }
  if (body?.allEmployees !== undefined) values.all_employees = body.allEmployees ? 1 : 0;
  if (body?.isActive !== undefined) values.is_active = body.isActive ? 1 : 0;
  return { values };
}

export async function listLocations(req: AuthRequest, res: Response): Promise<void> {
  try {
    await ensureGeofenceSchema();
    const includeInactive = req.query.includeInactive === 'true';
    const [rows]: any = await pool.query(
      `SELECT l.*, (SELECT COUNT(*) FROM employee_attendance_locations e WHERE e.location_id = l.id) AS assigned_count
       FROM attendance_locations l WHERE l.company_id = ? ${includeInactive ? '' : 'AND l.is_active = 1'}
       ORDER BY l.name`,
      [getTenantId(req)]
    );
    res.json({ success: true, data: rows.map(mapLocation) });
  } catch (err: any) {
    fail(res, 500, 'SERVER_ERROR', err.message || 'Failed to load locations');
  }
}

export async function createLocation(req: AuthRequest, res: Response): Promise<void> {
  try {
    await ensureGeofenceSchema();
    const { error, values } = readLocationBody(req.body, false);
    if (error) return void fail(res, 400, 'VALIDATION_ERROR', error);
    const id = uuidv4();
    await pool.query(
      `INSERT INTO attendance_locations (id, company_id, name, address, latitude, longitude, radius_m, all_employees, is_active, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      [id, getTenantId(req), values.name, values.address ?? null, values.latitude, values.longitude, values.radius_m, values.all_employees ?? 1, req.user!.id]
    );
    const [rows]: any = await pool.query('SELECT * FROM attendance_locations WHERE id = ?', [id]);
    res.status(201).json({ success: true, message: 'Location added.', data: mapLocation(rows[0]) });
  } catch (err: any) {
    fail(res, 500, 'SERVER_ERROR', err.message || 'Failed to add location');
  }
}

export async function updateLocation(req: AuthRequest, res: Response): Promise<void> {
  try {
    await ensureGeofenceSchema();
    const companyId = getTenantId(req);
    const [found]: any = await pool.query('SELECT id FROM attendance_locations WHERE id = ? AND company_id = ?', [req.params.id, companyId]);
    if (!found.length) return void fail(res, 404, 'NOT_FOUND', 'Location not found.');
    const { error, values } = readLocationBody(req.body, true);
    if (error) return void fail(res, 400, 'VALIDATION_ERROR', error);
    const keys = Object.keys(values);
    if (keys.length) {
      await pool.query(
        `UPDATE attendance_locations SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ? AND company_id = ?`,
        [...keys.map((k) => values[k]), req.params.id, companyId]
      );
    }
    const [rows]: any = await pool.query('SELECT * FROM attendance_locations WHERE id = ?', [req.params.id]);
    res.json({ success: true, message: 'Location updated.', data: mapLocation(rows[0]) });
  } catch (err: any) {
    fail(res, 500, 'SERVER_ERROR', err.message || 'Failed to update location');
  }
}

/** Locations are deactivated, not deleted, so past punches keep pointing at a real record. */
export async function deactivateLocation(req: AuthRequest, res: Response): Promise<void> {
  try {
    await ensureGeofenceSchema();
    const [result]: any = await pool.query(
      'UPDATE attendance_locations SET is_active = 0 WHERE id = ? AND company_id = ?',
      [req.params.id, getTenantId(req)]
    );
    if (!result.affectedRows) return void fail(res, 404, 'NOT_FOUND', 'Location not found.');
    res.json({ success: true, message: 'Location turned off. Employees can no longer punch there.' });
  } catch (err: any) {
    fail(res, 500, 'SERVER_ERROR', err.message || 'Failed to remove location');
  }
}

export async function getLocationEmployees(req: AuthRequest, res: Response): Promise<void> {
  try {
    await ensureGeofenceSchema();
    const companyId = getTenantId(req);
    const [found]: any = await pool.query('SELECT id FROM attendance_locations WHERE id = ? AND company_id = ?', [req.params.id, companyId]);
    if (!found.length) return void fail(res, 404, 'NOT_FOUND', 'Location not found.');
    const [rows]: any = await pool.query(
      `SELECT u.id, u.employee_id AS employeeCode, u.full_name AS fullName
       FROM employee_attendance_locations e JOIN users u ON u.id = e.user_id
       WHERE e.location_id = ? AND u.company_id = ? ORDER BY u.full_name`,
      [req.params.id, companyId]
    );
    res.json({ success: true, data: rows });
  } catch (err: any) {
    fail(res, 500, 'SERVER_ERROR', err.message || 'Failed to load assigned employees');
  }
}

/** Replace the employees assigned to a location. Only employees of the same company are accepted. */
export async function setLocationEmployees(req: AuthRequest, res: Response): Promise<void> {
  const conn = await pool.getConnection();
  try {
    await ensureGeofenceSchema();
    const companyId = getTenantId(req);
    const userIds: string[] = Array.isArray(req.body?.userIds) ? [...new Set<string>(req.body.userIds.map((x: any) => String(x)))] : [];
    if (userIds.length > 5000) return void fail(res, 400, 'VALIDATION_ERROR', 'Too many employees in one request.');
    const [found]: any = await conn.query('SELECT id FROM attendance_locations WHERE id = ? AND company_id = ?', [req.params.id, companyId]);
    if (!found.length) return void fail(res, 404, 'NOT_FOUND', 'Location not found.');

    let valid: string[] = [];
    if (userIds.length) {
      const [users]: any = await conn.query(
        `SELECT id FROM users WHERE company_id = ? AND id IN (${userIds.map(() => '?').join(',')})`,
        [companyId, ...userIds]
      );
      valid = users.map((u: any) => u.id);
      if (valid.length !== userIds.length) return void fail(res, 400, 'VALIDATION_ERROR', 'Some employees were not found in this company.');
    }

    await conn.beginTransaction();
    await conn.query('DELETE FROM employee_attendance_locations WHERE location_id = ? AND company_id = ?', [req.params.id, companyId]);
    for (const uid of valid) {
      await conn.query('INSERT INTO employee_attendance_locations (user_id, location_id, company_id) VALUES (?, ?, ?)', [uid, req.params.id, companyId]);
    }
    await conn.commit();
    res.json({ success: true, message: `${valid.length} employee${valid.length === 1 ? '' : 's'} assigned.`, data: { count: valid.length } });
  } catch (err: any) {
    try { await conn.rollback(); } catch { /* not in a transaction */ }
    fail(res, 500, 'SERVER_ERROR', err.message || 'Failed to assign employees');
  } finally {
    conn.release();
  }
}

export async function getGeofenceSettingsHandler(req: AuthRequest, res: Response): Promise<void> {
  try {
    res.json({ success: true, data: await loadGeofenceSettings(getTenantId(req)) });
  } catch (err: any) {
    fail(res, 500, 'SERVER_ERROR', err.message || 'Failed to load settings');
  }
}

export async function updateGeofenceSettingsHandler(req: AuthRequest, res: Response): Promise<void> {
  try {
    const companyId = getTenantId(req);
    const body = req.body || {};
    const updates: Record<string, any> = {};
    for (const k of ['geofenceRequired', 'geofenceBlockMocked', 'geofenceCheckOut'] as const) {
      if (body[k] !== undefined) {
        if (typeof body[k] !== 'boolean') return void fail(res, 400, 'VALIDATION_ERROR', `${k} must be true or false.`);
        updates[k] = body[k];
      }
    }
    if (body.geofenceMaxAccuracyM !== undefined) {
      const n = toNumberOrNull(body.geofenceMaxAccuracyM);
      if (n === null || n < 10 || n > 1000) return void fail(res, 400, 'VALIDATION_ERROR', 'Maximum GPS inaccuracy must be between 10 m and 1000 m.');
      updates.geofenceMaxAccuracyM = Math.round(n);
    }
    if (updates.geofenceRequired === true) {
      await ensureGeofenceSchema();
      const [locs]: any = await pool.query('SELECT COUNT(*) AS n FROM attendance_locations WHERE company_id = ? AND is_active = 1', [companyId]);
      if (!Number(locs[0].n)) return void fail(res, 400, 'NO_LOCATIONS', 'Add at least one attendance location before turning on geo-fencing.');
    }
    for (const [k, v] of Object.entries(updates)) {
      await pool.query(
        `INSERT INTO system_settings (setting_key, setting_value) VALUES (?, ?)
         ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)`,
        [companySettingKey(companyId, k), JSON.stringify(v)]
      );
    }
    res.json({ success: true, message: 'Geo-fencing settings saved.', data: await loadGeofenceSettings(companyId) });
  } catch (err: any) {
    fail(res, 500, 'SERVER_ERROR', err.message || 'Failed to save settings');
  }
}

export async function listPunchAttempts(req: AuthRequest, res: Response): Promise<void> {
  try {
    await ensureGeofenceSchema();
    const params: any[] = [getTenantId(req)];
    let sql = `SELECT a.id, a.user_id AS userId, u.employee_id AS employeeCode, u.full_name AS employeeName,
                      a.punch_type AS punchType, a.work_date AS workDate, a.punch_time AS punchTime,
                      a.latitude, a.longitude, a.accuracy_m AS accuracyM, a.is_mocked AS isMocked,
                      a.result, a.reason_code AS reasonCode, a.distance_m AS distanceM,
                      l.name AS locationName
               FROM attendance_punch_attempts a
               JOIN users u ON u.id = a.user_id
               LEFT JOIN attendance_locations l ON l.id = a.location_id
               WHERE a.company_id = ?`;
    const date = String(req.query.date || '');
    if (/^\d{4}-\d{2}-\d{2}$/.test(date)) { sql += ' AND a.work_date = ?'; params.push(date); }
    const result = String(req.query.result || '').toUpperCase();
    if (['ACCEPTED', 'REFUSED'].includes(result)) { sql += ' AND a.result = ?'; params.push(result); }
    if (req.query.userId) { sql += ' AND a.user_id = ?'; params.push(String(req.query.userId)); }
    sql += ' ORDER BY a.created_at DESC LIMIT 500';
    const [rows]: any = await pool.query(sql, params);
    res.json({
      success: true,
      data: rows.map((r: any) => ({
        ...r,
        latitude: r.latitude === null ? null : Number(r.latitude),
        longitude: r.longitude === null ? null : Number(r.longitude),
        accuracyM: r.accuracyM === null ? null : Number(r.accuracyM),
        isMocked: Boolean(Number(r.isMocked)),
      })),
    });
  } catch (err: any) {
    fail(res, 500, 'SERVER_ERROR', err.message || 'Failed to load punch attempts');
  }
}

export { GEOFENCE_DEFAULTS };
