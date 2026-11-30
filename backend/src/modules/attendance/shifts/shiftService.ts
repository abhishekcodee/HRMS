/**
 * Shift types, shift assignments, shift requests and attendance requests (on duty / work from home).
 *
 * Which shift applies to an employee on a date:
 *   1. an active shift assignment covering the date (latest wins)
 *   2. the shift type named in the employee profile (employee_profiles.shift_name)
 *   3. the company's default shift type
 *   4. none: attendance falls back to the company-wide rules in Settings (previous behaviour)
 */
import { v4 as uuidv4 } from 'uuid';
import { pool } from '../../../database/index.js';
import { logger } from '../../../utils/logger.js';
import { ShiftType, sanitiseShift } from './shiftRules.js';

let ready: Promise<void> | null = null;

export function ensureShiftSchema(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS shift_types (
          id VARCHAR(36) PRIMARY KEY,
          company_id VARCHAR(36) NULL,
          name VARCHAR(60) NOT NULL,
          start_time VARCHAR(5) NOT NULL,
          end_time VARCHAR(5) NOT NULL,
          config TEXT NOT NULL,
          is_default TINYINT(1) NOT NULL DEFAULT 0,
          is_active TINYINT(1) NOT NULL DEFAULT 1,
          created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
          UNIQUE KEY uq_shift_company_name (company_id, name)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS shift_assignments (
          id VARCHAR(36) PRIMARY KEY,
          company_id VARCHAR(36) NULL,
          user_id VARCHAR(36) NOT NULL,
          shift_type_id VARCHAR(36) NOT NULL,
          start_date VARCHAR(10) NOT NULL,
          end_date VARCHAR(10) NULL,
          status VARCHAR(12) NOT NULL DEFAULT 'ACTIVE',
          source VARCHAR(20) NOT NULL DEFAULT 'MANUAL',
          created_by VARCHAR(36) NULL,
          created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          KEY idx_sa_user_dates (user_id, start_date)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS shift_requests (
          id VARCHAR(36) PRIMARY KEY,
          company_id VARCHAR(36) NULL,
          user_id VARCHAR(36) NOT NULL,
          shift_type_id VARCHAR(36) NOT NULL,
          from_date VARCHAR(10) NOT NULL,
          to_date VARCHAR(10) NOT NULL,
          reason TEXT NULL,
          status VARCHAR(12) NOT NULL DEFAULT 'PENDING',
          reviewed_by VARCHAR(36) NULL,
          reviewed_at DATETIME NULL,
          review_note VARCHAR(255) NULL,
          created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          KEY idx_sr_company (company_id, status)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS attendance_requests (
          id VARCHAR(36) PRIMARY KEY,
          company_id VARCHAR(36) NULL,
          user_id VARCHAR(36) NOT NULL,
          request_type VARCHAR(20) NOT NULL,
          from_date VARCHAR(10) NOT NULL,
          to_date VARCHAR(10) NOT NULL,
          reason TEXT NULL,
          status VARCHAR(12) NOT NULL DEFAULT 'PENDING',
          reviewed_by VARCHAR(36) NULL,
          reviewed_at DATETIME NULL,
          review_note VARCHAR(255) NULL,
          created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          KEY idx_ar_company (company_id, status)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
      for (const sql of [
        'ALTER TABLE attendance ADD COLUMN early_exit_minutes INT NULL',
        'ALTER TABLE attendance ADD COLUMN shift_name VARCHAR(60) NULL',
      ]) {
        try {
          await pool.query(sql);
        } catch (err: any) {
          if (err?.errno !== 1060) logger.warn(`Shift schema: ${err.message}`);
        }
      }
    })().catch((e) => {
      ready = null;
      throw e;
    });
  }
  return ready;
}

function rowToShift(r: any): ShiftType {
  let cfg: any = {};
  try {
    cfg = JSON.parse(r.config || '{}');
  } catch {
    cfg = {};
  }
  return {
    lateGraceMinutes: 15,
    earlyExitGraceMinutes: 15,
    halfDayBelowHours: 6,
    absentBelowHours: 3,
    checkinBeforeMinutes: 60,
    checkoutAfterMinutes: 180,
    color: '#3b82f6',
    ...cfg,
    id: r.id,
    name: r.name,
    startTime: r.start_time,
    endTime: r.end_time,
    isDefault: !!r.is_default,
    isActive: !!r.is_active,
  };
}

export async function listShiftTypes(companyId: string | null): Promise<ShiftType[]> {
  await ensureShiftSchema();
  const [rows]: any = await pool.query('SELECT * FROM shift_types WHERE company_id <=> ? ORDER BY is_default DESC, start_time', [companyId]);
  return rows.map(rowToShift);
}

export async function saveShiftType(companyId: string | null, input: any, id?: string): Promise<ShiftType> {
  await ensureShiftSchema();
  const s = sanitiseShift(input);
  const { name, startTime, endTime, isDefault, isActive, ...config } = s;
  if (id) {
    const [r]: any = await pool.query(
      'UPDATE shift_types SET name = ?, start_time = ?, end_time = ?, config = ?, is_default = ?, is_active = ? WHERE id = ? AND company_id <=> ?',
      [name, startTime, endTime, JSON.stringify(config), isDefault ? 1 : 0, isActive ? 1 : 0, id, companyId]
    );
    if (!r.affectedRows) throw new Error('Shift not found.');
  } else {
    const [dup]: any = await pool.query('SELECT id FROM shift_types WHERE company_id <=> ? AND name = ?', [companyId, name]);
    if (dup.length) throw new Error(`A shift called "${name}" already exists.`);
    id = uuidv4();
    await pool.query(
      'INSERT INTO shift_types (id, company_id, name, start_time, end_time, config, is_default, is_active) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [id, companyId, name, startTime, endTime, JSON.stringify(config), isDefault ? 1 : 0, isActive ? 1 : 0]
    );
  }
  if (isDefault) await pool.query('UPDATE shift_types SET is_default = 0 WHERE company_id <=> ? AND id <> ?', [companyId, id]);
  // Keep the legacy master_shifts list (used by the employee form) in sync
  try {
    const [m]: any = await pool.query('SELECT id FROM master_shifts WHERE name = ? AND (company_id <=> ? OR company_id IS NULL) LIMIT 1', [name, companyId]);
    if (m.length) await pool.query('UPDATE master_shifts SET start_time = ?, end_time = ? WHERE id = ?', [startTime, endTime, m[0].id]);
    else await pool.query('INSERT INTO master_shifts (id, name, start_time, end_time, company_id) VALUES (?, ?, ?, ?, ?)', [uuidv4(), name, startTime, endTime, companyId]);
  } catch {
    /* master_shifts optional */
  }
  return (await listShiftTypes(companyId)).find((t) => t.id === id)!;
}

/** Effective shift for an employee on a date (see file header), or null. */
export async function effectiveShift(userId: string, companyId: string | null, date: string): Promise<ShiftType | null> {
  try {
    await ensureShiftSchema();
    const [a]: any = await pool.query(
      `SELECT st.* FROM shift_assignments sa JOIN shift_types st ON st.id = sa.shift_type_id
       WHERE sa.user_id = ? AND sa.status = 'ACTIVE' AND st.is_active = 1 AND sa.start_date <= ? AND (sa.end_date IS NULL OR sa.end_date = '' OR sa.end_date >= ?)
       ORDER BY sa.start_date DESC, sa.created_at DESC LIMIT 1`,
      [userId, date, date]
    );
    if (a.length) return rowToShift(a[0]);
    const [p]: any = await pool.query(
      `SELECT st.* FROM employee_profiles ep JOIN shift_types st ON st.name = ep.shift_name AND st.company_id <=> ?
       WHERE ep.user_id = ? AND st.is_active = 1 LIMIT 1`,
      [companyId, userId]
    );
    if (p.length) return rowToShift(p[0]);
    const [d]: any = await pool.query('SELECT * FROM shift_types WHERE company_id <=> ? AND is_default = 1 AND is_active = 1 LIMIT 1', [companyId]);
    return d.length ? rowToShift(d[0]) : null;
  } catch (err: any) {
    logger.warn(`Effective shift lookup failed: ${err.message}`);
    return null;
  }
}

export async function assignShift(companyId: string | null, input: { userId: string; shiftTypeId: string; startDate: string; endDate?: string | null }, by: string | null, source = 'MANUAL'): Promise<string> {
  await ensureShiftSchema();
  const [st]: any = await pool.query('SELECT id FROM shift_types WHERE id = ? AND company_id <=> ? AND is_active = 1', [input.shiftTypeId, companyId]);
  if (!st.length) throw new Error('Shift not found or disabled.');
  if (input.endDate && input.endDate < input.startDate) throw new Error('End date cannot be before the start date.');
  const id = uuidv4();
  await pool.query(
    'INSERT INTO shift_assignments (id, company_id, user_id, shift_type_id, start_date, end_date, source, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [id, companyId, input.userId, input.shiftTypeId, input.startDate, input.endDate || null, source, by]
  );
  return id;
}

export const REQUEST_TYPES = { ON_DUTY: 'On Duty', WORK_FROM_HOME: 'Work From Home' } as const;

const dateRange = (from: string, to: string): string[] => {
  const out: string[] = [];
  const d = new Date(`${from}T00:00:00Z`);
  for (let i = 0; i < 62; i++) {
    const s = d.toISOString().slice(0, 10);
    if (s > to) break;
    out.push(s);
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
};

/**
 * Approved on-duty / WFH request: mark each working day of the range with that status.
 * Days already marked by HR or covered by approved leave are left alone.
 */
export async function applyAttendanceRequest(r: any, isOff: (d: string) => boolean): Promise<number> {
  let marked = 0;
  for (const date of dateRange(r.from_date, r.to_date)) {
    if (isOff(date)) continue;
    const [lv]: any = await pool.query(
      `SELECT id FROM leave_requests WHERE user_id = ? AND start_date <= ? AND end_date >= ? AND UPPER(status) = 'APPROVED' LIMIT 1`,
      [r.user_id, date, date]
    );
    if (lv.length) continue;
    const [ex]: any = await pool.query('SELECT id, source FROM attendance WHERE user_id = ? AND work_date = ? LIMIT 1', [r.user_id, date]);
    const note = `${REQUEST_TYPES[r.request_type as keyof typeof REQUEST_TYPES] || r.request_type} request approved`;
    if (ex.length) {
      if (String(ex[0].source || '').toUpperCase() === 'MANUAL') continue;
      await pool.query(`UPDATE attendance SET status = ?, source = 'REQUEST', notes = ? WHERE id = ?`, [r.request_type, note, ex[0].id]);
    } else {
      await pool.query(
        `INSERT INTO attendance (id, company_id, user_id, work_date, status, work_hours, source, notes) VALUES (?, ?, ?, ?, ?, 0, 'REQUEST', ?)`,
        [uuidv4(), r.company_id, r.user_id, date, r.request_type, note]
      );
    }
    marked++;
  }
  return marked;
}

export { dateRange };
