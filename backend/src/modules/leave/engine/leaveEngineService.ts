/**
 * Configurable leave engine (database side).
 *
 * - leave_types: every leave type a company offers, with its rules. CL / PL / SL / LWP are
 *   built-in rows; their balances still come from the existing CL/PL/SL calculation.
 * - leave_allocation_ledger: credits and debits for configurable (non built-in) types:
 *   yearly allocation, earned-leave accrual, carry forward, expiry, encashment, comp-off, adjustments.
 *   Leave taken is read live from leave_requests, so rejecting or cancelling a request restores it.
 * - leave_block_dates, compensatory_leave_requests, leave_encashments.
 */
import { v4 as uuidv4 } from 'uuid';
import { pool } from '../../../database/index.js';
import { logger } from '../../../utils/logger.js';
import { isWeeklyOff } from '../../payroll/payrollCalculator.js';
import { loadPayrollSettings } from '../../payroll/payrollSettings.js';
import { calculateEmployeeLeaveSummary, getFinancialYear } from '../leaveCalculationService.js';
import { payLeaveEncashment } from '../../payroll/additionalSalary.js';
import {
  DEFAULT_RULES,
  LeaveTypeRules,
  addDays,
  carryForwardDays,
  countDays,
  earnedLeaveDue,
  encashableDays,
  expiringCarryForward,
  roundLeave,
  daysBetween,
} from './leaveRules.js';

export const BUILTIN_CODES = ['CL', 'PL', 'SL', 'LWP'] as const;
const ACTIVE_REQUEST_SQL = `UPPER(status) NOT IN ('REJECTED', 'CANCELLED', 'WITHDRAWN')`;

export interface LeaveTypeRow extends LeaveTypeRules {
  id: string;
  companyId: string | null;
  isBuiltin: boolean;
  isActive: boolean;
  color: string;
}

let schemaReady: Promise<void> | null = null;

export function ensureLeaveEngineSchema(): Promise<void> {
  if (!schemaReady) {
    schemaReady = createTables().catch((err) => {
      schemaReady = null;
      throw err;
    });
  }
  return schemaReady;
}

async function createTables(): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS leave_types (
      id VARCHAR(36) PRIMARY KEY,
      company_id VARCHAR(36) NULL,
      code VARCHAR(20) NOT NULL,
      name VARCHAR(100) NOT NULL,
      is_builtin TINYINT(1) NOT NULL DEFAULT 0,
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      color VARCHAR(20) NOT NULL DEFAULT '#6366f1',
      rules TEXT NOT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_leave_type_company_code (company_id, code)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS leave_allocation_ledger (
      id VARCHAR(36) PRIMARY KEY,
      company_id VARCHAR(36) NULL,
      user_id VARCHAR(36) NOT NULL,
      leave_type VARCHAR(20) NOT NULL,
      period_start VARCHAR(10) NOT NULL,
      period_end VARCHAR(10) NOT NULL,
      entry_type VARCHAR(20) NOT NULL,
      days DECIMAL(6,2) NOT NULL,
      expires_on VARCHAR(10) NULL,
      reference_id VARCHAR(36) NULL,
      remarks VARCHAR(255) NULL,
      created_by VARCHAR(36) NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      KEY idx_lal_user_type_period (user_id, leave_type, period_start)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS leave_block_dates (
      id VARCHAR(36) PRIMARY KEY,
      company_id VARCHAR(36) NULL,
      block_date VARCHAR(10) NOT NULL,
      reason VARCHAR(255) NOT NULL,
      department_name VARCHAR(100) NULL,
      leave_type VARCHAR(20) NULL,
      created_by VARCHAR(36) NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      KEY idx_lbd_company_date (company_id, block_date)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS compensatory_leave_requests (
      id VARCHAR(36) PRIMARY KEY,
      company_id VARCHAR(36) NULL,
      user_id VARCHAR(36) NOT NULL,
      work_date VARCHAR(10) NOT NULL,
      half_day TINYINT(1) NOT NULL DEFAULT 0,
      reason TEXT NULL,
      leave_type VARCHAR(20) NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'PENDING',
      reviewed_by VARCHAR(36) NULL,
      reviewed_at DATETIME NULL,
      review_note VARCHAR(255) NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      KEY idx_clr_company (company_id, status)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS leave_encashments (
      id VARCHAR(36) PRIMARY KEY,
      company_id VARCHAR(36) NULL,
      user_id VARCHAR(36) NOT NULL,
      leave_type VARCHAR(20) NOT NULL,
      period_start VARCHAR(10) NOT NULL,
      days DECIMAL(6,2) NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'PENDING',
      reviewed_by VARCHAR(36) NULL,
      reviewed_at DATETIME NULL,
      review_note VARCHAR(255) NULL,
      payroll_month VARCHAR(7) NULL,
      amount DECIMAL(12,2) NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      KEY idx_le_company (company_id, status)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
}

const BUILTIN_DEFAULTS: Record<string, { name: string; color: string; rules: Partial<LeaveTypeRules> }> = {
  CL: { name: 'Casual Leave', color: '#3b82f6', rules: { annualAllocation: 0 } },
  PL: { name: 'Privilege Leave', color: '#10b981', rules: { annualAllocation: 0 } },
  SL: { name: 'Sick Leave', color: '#f59e0b', rules: { annualAllocation: 0 } },
  LWP: { name: 'Leave Without Pay', color: '#ef4444', rules: { isLwp: true } },
};
/** Created once per company so comp-off works out of the box; HR can edit or disable it. */
const STARTER_TYPES: Record<string, { name: string; color: string; rules: Partial<LeaveTypeRules> }> = {
  CO: {
    name: 'Compensatory Off',
    color: '#8b5cf6',
    rules: { isCompensatory: true, carryForwardExpiryDays: 0, allowHalfDay: true },
  },
};

function parseRules(raw: any): Partial<LeaveTypeRules> {
  try {
    return typeof raw === 'string' ? JSON.parse(raw) : raw || {};
  } catch {
    return {};
  }
}

function rowToType(r: any): LeaveTypeRow {
  const rules = { ...DEFAULT_RULES, ...parseRules(r.rules) };
  return {
    ...rules,
    id: r.id,
    companyId: r.company_id,
    code: r.code,
    name: r.name,
    isBuiltin: !!r.is_builtin,
    isActive: !!r.is_active,
    color: r.color,
  };
}

/** Make sure the company has its built-in and starter leave types. */
async function seedCompanyTypes(companyId: string | null): Promise<void> {
  const [rows]: any = await pool.query('SELECT code FROM leave_types WHERE company_id <=> ?', [companyId]);
  const have = new Set(rows.map((r: any) => r.code));
  const toAdd = [
    ...Object.entries(BUILTIN_DEFAULTS).map(([code, d]) => ({ code, ...d, builtin: 1 })),
    ...Object.entries(STARTER_TYPES).map(([code, d]) => ({ code, ...d, builtin: 0 })),
  ].filter((t) => !have.has(t.code));
  for (const t of toAdd) {
    await pool.query(
      `INSERT IGNORE INTO leave_types (id, company_id, code, name, is_builtin, color, rules) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [uuidv4(), companyId, t.code, t.name, t.builtin, t.color, JSON.stringify({ ...DEFAULT_RULES, ...t.rules })]
    );
  }
}

export async function listLeaveTypes(companyId: string | null, includeInactive = true): Promise<LeaveTypeRow[]> {
  await ensureLeaveEngineSchema();
  await seedCompanyTypes(companyId);
  const [rows]: any = await pool.query(
    `SELECT * FROM leave_types WHERE company_id <=> ? ${includeInactive ? '' : 'AND is_active = 1'} ORDER BY is_builtin DESC, name`,
    [companyId]
  );
  return rows.map(rowToType);
}

export async function getLeaveType(companyId: string | null, code: string): Promise<LeaveTypeRow | null> {
  const types = await listLeaveTypes(companyId);
  const c = String(code || '').trim().toUpperCase();
  return types.find((t) => t.code === c) || types.find((t) => t.name.toUpperCase() === c) || null;
}

const NUM_FIELDS: (keyof LeaveTypeRules)[] = [
  'annualAllocation', 'maxConsecutiveDays', 'applicableAfterDays', 'maxCarryForward',
  'carryForwardExpiryDays', 'encashmentThreshold', 'noticeDays',
];
const BOOL_FIELDS: (keyof LeaveTypeRules)[] = [
  'isLwp', 'allowHalfDay', 'includeHolidays', 'allowNegative', 'isCarryForward', 'isEarnedLeave',
  'allowEncashment', 'isCompensatory',
];

/** Validate and normalise rule input coming from the API. Throws Error with a readable message. */
export function sanitiseRules(input: any, base: Partial<LeaveTypeRules> = {}): Partial<LeaveTypeRules> {
  const out: any = { ...base };
  for (const f of NUM_FIELDS) {
    if (input[f] === undefined || input[f] === null || input[f] === '') continue;
    const n = Number(input[f]);
    if (!Number.isFinite(n) || n < 0 || n > 3660) throw new Error(`${String(f)} must be a number between 0 and 3660.`);
    out[f] = n;
  }
  for (const f of BOOL_FIELDS) if (input[f] !== undefined) out[f] = input[f] === true || input[f] === 'true' || input[f] === 1;
  if (input.accrualFrequency !== undefined) {
    const v = String(input.accrualFrequency).toUpperCase();
    if (!['MONTHLY', 'QUARTERLY', 'HALF_YEARLY', 'YEARLY'].includes(v)) throw new Error('Accrual frequency must be Monthly, Quarterly, Half-yearly or Yearly.');
    out.accrualFrequency = v;
  }
  if (input.rounding !== undefined) {
    const v = String(input.rounding).toUpperCase();
    if (!['NONE', 'HALF', 'FULL'].includes(v)) throw new Error('Rounding must be None, Half or Full.');
    out.rounding = v;
  }
  if (out.isLwp) {
    out.isEarnedLeave = false;
    out.isCarryForward = false;
    out.allowEncashment = false;
    out.annualAllocation = 0;
  }
  return out;
}

export async function createLeaveType(companyId: string | null, body: any): Promise<LeaveTypeRow> {
  await ensureLeaveEngineSchema();
  const code = String(body.code || '').trim().toUpperCase();
  const name = String(body.name || '').trim();
  if (!/^[A-Z][A-Z0-9_-]{1,19}$/.test(code)) throw new Error('Code must be 2-20 letters/numbers, starting with a letter (e.g. ML, BEREAVEMENT).');
  if (!name || name.length > 100) throw new Error('Give the leave type a name (up to 100 characters).');
  if ((BUILTIN_CODES as readonly string[]).includes(code)) throw new Error(`${code} is a built-in leave type.`);
  const existing = await getLeaveType(companyId, code);
  if (existing) throw new Error(`A leave type with code ${code} already exists.`);
  const rules = { ...DEFAULT_RULES, ...sanitiseRules(body) };
  const color = /^#[0-9a-fA-F]{6}$/.test(String(body.color || '')) ? body.color : '#6366f1';
  const id = uuidv4();
  await pool.query(
    'INSERT INTO leave_types (id, company_id, code, name, is_builtin, color, rules) VALUES (?, ?, ?, ?, 0, ?, ?)',
    [id, companyId, code, name, color, JSON.stringify(rules)]
  );
  return (await getLeaveType(companyId, code))!;
}

export async function updateLeaveType(companyId: string | null, code: string, body: any): Promise<LeaveTypeRow> {
  const current = await getLeaveType(companyId, code);
  if (!current) throw new Error('Leave type not found.');
  const { id, companyId: _c, isBuiltin, isActive, color, name, code: _code, ...currentRules } = current;
  let rules = { ...currentRules, ...sanitiseRules(body, {}) };
  if (isBuiltin) {
    // Built-in balances come from the CL/PL/SL calculation; only the usage rules are editable here.
    rules = { ...rules, annualAllocation: 0, isEarnedLeave: false, isCarryForward: false, isLwp: current.isLwp, isCompensatory: false, allowEncashment: false };
  }
  const newName = !isBuiltin && body.name ? String(body.name).trim().slice(0, 100) : name;
  const newColor = /^#[0-9a-fA-F]{6}$/.test(String(body.color || '')) ? body.color : color;
  const active = body.isActive === undefined ? isActive : !!body.isActive;
  if (isBuiltin && current.code !== 'LWP' && !active) throw new Error('Built-in leave types cannot be disabled.');
  await pool.query('UPDATE leave_types SET name = ?, color = ?, is_active = ?, rules = ? WHERE id = ?', [
    newName, newColor, active ? 1 : 0, JSON.stringify(rules), id,
  ]);
  return (await getLeaveType(companyId, current.code))!;
}

/** Leave period = the company financial year containing `date`. */
export function periodFor(date: string): { start: string; end: string } {
  const fy = getFinancialYear(new Date(`${date}T12:00:00Z`));
  return { start: fy.fyStartDate, end: fy.fyEndDate };
}

export const todayIso = () => new Date().toISOString().slice(0, 10);

/** Holiday / weekly-off checker for a company and date range. */
export async function offDayChecker(companyId: string | null, start: string, end: string): Promise<(d: string) => boolean> {
  const settings = await loadPayrollSettings(companyId);
  const holidays = new Set<string>();
  try {
    const [rows]: any = await pool.query(
      `SELECT event_date FROM company_events
       WHERE UPPER(event_type) IN ('FESTIVAL', 'HOLIDAY', 'PUBLIC_HOLIDAY') AND (company_id = ? OR company_id IS NULL)
         AND event_date >= ? AND event_date <= ?`,
      [companyId, start, end]
    );
    for (const r of rows) holidays.add(String(r.event_date).slice(0, 10));
  } catch {
    /* calendar optional */
  }
  return (d: string) => holidays.has(d) || isWeeklyOff(d, settings);
}

interface EmployeeRow {
  id: string;
  companyId: string | null;
  joiningDate: string | null;
  department: string | null;
  status: string;
}

export async function loadEmployee(userId: string): Promise<EmployeeRow | null> {
  const [rows]: any = await pool.query(
    `SELECT u.id, u.company_id AS companyId, u.status, ep.joining_date AS joiningDate, ep.department_name AS department
     FROM users u LEFT JOIN employee_profiles ep ON ep.user_id = u.id WHERE u.id = ?`,
    [userId]
  );
  if (!rows.length) return null;
  const r = rows[0];
  const jd = r.joiningDate ? String(r.joiningDate instanceof Date ? r.joiningDate.toISOString() : r.joiningDate).slice(0, 10) : null;
  return { id: r.id, companyId: r.companyId, joiningDate: /^\d{4}-\d{2}-\d{2}$/.test(jd || '') ? jd : null, department: r.department, status: r.status };
}

async function ledgerSum(userId: string, code: string, periodStart: string, entryType?: string): Promise<number> {
  const [rows]: any = await pool.query(
    `SELECT COALESCE(SUM(days), 0) AS total FROM leave_allocation_ledger
     WHERE user_id = ? AND leave_type = ? AND period_start = ? ${entryType ? 'AND entry_type = ?' : ''}`,
    entryType ? [userId, code, periodStart, entryType] : [userId, code, periodStart]
  );
  return Number(rows[0]?.total) || 0;
}

async function usedDays(userId: string, code: string, from: string, to: string, onlyPending = false): Promise<number> {
  const [rows]: any = await pool.query(
    `SELECT COALESCE(SUM(days_count), 0) AS total FROM leave_requests
     WHERE user_id = ? AND UPPER(leave_type) = ? AND start_date >= ? AND start_date <= ?
       AND ${onlyPending ? `UPPER(status) = 'PENDING'` : ACTIVE_REQUEST_SQL}`,
    [userId, code, from, to]
  );
  return Number(rows[0]?.total) || 0;
}

async function addLedger(entry: {
  companyId: string | null; userId: string; code: string; period: { start: string; end: string };
  type: string; days: number; expiresOn?: string | null; referenceId?: string | null; remarks?: string; createdBy?: string | null;
}): Promise<void> {
  if (!entry.days) return;
  await pool.query(
    `INSERT INTO leave_allocation_ledger (id, company_id, user_id, leave_type, period_start, period_end, entry_type, days, expires_on, reference_id, remarks, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [uuidv4(), entry.companyId, entry.userId, entry.code, entry.period.start, entry.period.end, entry.type,
      Math.round(entry.days * 100) / 100, entry.expiresOn || null, entry.referenceId || null, entry.remarks || null, entry.createdBy || null]
  );
}

/**
 * Bring a configurable leave type up to date for one employee and period (idempotent):
 * carry forward from the previous period, yearly allocation or earned-leave accrual so far,
 * and expiry of unused carried-forward days.
 */
export async function syncAllocation(emp: EmployeeRow, type: LeaveTypeRow, asOf = todayIso()): Promise<void> {
  if (type.isBuiltin || type.isLwp || !type.isActive) return;
  const period = periodFor(asOf);
  if (emp.joiningDate && emp.joiningDate > period.end) return;

  // 1. Carry forward (once per period)
  if (type.isCarryForward) {
    const [cf]: any = await pool.query(
      `SELECT id FROM leave_allocation_ledger WHERE user_id = ? AND leave_type = ? AND period_start = ? AND entry_type = 'CARRY_FORWARD' LIMIT 1`,
      [emp.id, type.code, period.start]
    );
    const [marker]: any = await pool.query(
      `SELECT id FROM leave_allocation_ledger WHERE user_id = ? AND leave_type = ? AND period_start = ? AND entry_type = 'CF_CHECKED' LIMIT 1`,
      [emp.id, type.code, period.start]
    );
    if (!cf.length && !marker.length) {
      const prev = periodFor(addDays(period.start, -1));
      const prevBalance = (await ledgerSum(emp.id, type.code, prev.start)) - (await usedDays(emp.id, type.code, prev.start, prev.end));
      const carry = carryForwardDays(type, prevBalance);
      const expiresOn = type.carryForwardExpiryDays > 0 ? addDays(period.start, type.carryForwardExpiryDays - 1) : null;
      if (carry > 0) {
        await addLedger({ companyId: emp.companyId, userId: emp.id, code: type.code, period, type: 'CARRY_FORWARD', days: carry, expiresOn, remarks: `Carried forward from ${prev.start.slice(0, 4)}-${prev.end.slice(0, 4)}` });
      } else {
        // remember that the check ran so a later allocation in the old period is not carried twice
        await pool.query(
          `INSERT INTO leave_allocation_ledger (id, company_id, user_id, leave_type, period_start, period_end, entry_type, days) VALUES (?, ?, ?, ?, ?, ?, 'CF_CHECKED', 0)`,
          [uuidv4(), emp.companyId, emp.id, type.code, period.start, period.end]
        );
      }
    }
  }

  // 2. Allocation for the period
  if (type.annualAllocation > 0) {
    if (type.isEarnedLeave) {
      const due = earnedLeaveDue(type, period.start, asOf, emp.joiningDate);
      const credited = await ledgerSum(emp.id, type.code, period.start, 'ACCRUAL');
      if (due - credited >= 0.01) {
        await addLedger({ companyId: emp.companyId, userId: emp.id, code: type.code, period, type: 'ACCRUAL', days: due - credited, remarks: `Earned leave accrual up to ${asOf}` });
      }
    } else {
      const credited = await ledgerSum(emp.id, type.code, period.start, 'ALLOCATION');
      const [any]: any = await pool.query(
        `SELECT id FROM leave_allocation_ledger WHERE user_id = ? AND leave_type = ? AND period_start = ? AND entry_type = 'ALLOCATION' LIMIT 1`,
        [emp.id, type.code, period.start]
      );
      if (!any.length && credited === 0) {
        let days = type.annualAllocation;
        if (emp.joiningDate && emp.joiningDate > period.start) {
          const span = daysBetween(period.start, period.end) + 1;
          days = roundLeave((type.annualAllocation * (daysBetween(emp.joiningDate, period.end) + 1)) / span, type.rounding);
        }
        await addLedger({ companyId: emp.companyId, userId: emp.id, code: type.code, period, type: 'ALLOCATION', days, remarks: `Allocation for ${period.start.slice(0, 4)}-${period.end.slice(0, 4)}` });
      }
    }
  }

  // 3. Expire carried-forward days not used in time
  if (type.isCarryForward && type.carryForwardExpiryDays > 0) {
    const [cfRows]: any = await pool.query(
      `SELECT days, expires_on FROM leave_allocation_ledger WHERE user_id = ? AND leave_type = ? AND period_start = ? AND entry_type = 'CARRY_FORWARD' LIMIT 1`,
      [emp.id, type.code, period.start]
    );
    const cf = cfRows[0];
    if (cf?.expires_on && asOf > cf.expires_on) {
      const expired = await ledgerSum(emp.id, type.code, period.start, 'EXPIRY');
      if (expired === 0) {
        const used = await usedDays(emp.id, type.code, period.start, cf.expires_on);
        const lapse = expiringCarryForward(Number(cf.days), used);
        if (lapse > 0) {
          await addLedger({ companyId: emp.companyId, userId: emp.id, code: type.code, period, type: 'EXPIRY', days: -lapse, remarks: `Unused carried-forward leave expired on ${cf.expires_on}` });
        }
      }
    }
  }
}

export interface TypeBalance {
  code: string;
  name: string;
  color: string;
  isBuiltin: boolean;
  isLwp: boolean;
  allocated: number;
  used: number;
  pending: number;
  remaining: number;
  encashable: number;
  periodStart: string;
  periodEnd: string;
}

/** Balance of every active leave type for an employee in the current period. */
export async function getBalances(userId: string, asOf = todayIso()): Promise<TypeBalance[]> {
  const emp = await loadEmployee(userId);
  if (!emp) throw new Error('Employee not found.');
  const types = await listLeaveTypes(emp.companyId, false);
  const period = periodFor(asOf);
  let builtin: any = null;
  const out: TypeBalance[] = [];
  for (const t of types) {
    const base = { code: t.code, name: t.name, color: t.color, isBuiltin: t.isBuiltin, isLwp: t.isLwp, periodStart: period.start, periodEnd: period.end };
    if (t.isLwp) {
      const used = await usedDays(userId, t.code, period.start, period.end);
      out.push({ ...base, allocated: 0, used, pending: await usedDays(userId, t.code, period.start, period.end, true), remaining: 0, encashable: 0 });
      continue;
    }
    if (t.isBuiltin) {
      if (!builtin) builtin = await calculateEmployeeLeaveSummary(userId);
      const b = t.code === 'CL' ? builtin.cl : t.code === 'PL' ? builtin.pl : builtin.sl;
      out.push({ ...base, allocated: b.allocated, used: b.used, pending: b.pending, remaining: b.remaining, encashable: 0 });
      continue;
    }
    await syncAllocation(emp, t, asOf);
    const allocated = await ledgerSum(userId, t.code, period.start);
    const used = await usedDays(userId, t.code, period.start, period.end);
    const pending = await usedDays(userId, t.code, period.start, period.end, true);
    const remaining = Math.round((allocated - used) * 100) / 100;
    out.push({ ...base, allocated, used, pending, remaining, encashable: encashableDays(t, remaining) });
  }
  return out;
}

export async function getTypeBalance(userId: string, code: string): Promise<TypeBalance | null> {
  return (await getBalances(userId)).find((b) => b.code === code) || null;
}

/** Run allocation/accrual/carry-forward/expiry for every active employee of a company. */
export async function runAccrual(companyId: string | null, asOf = todayIso()): Promise<{ employees: number; entries: number }> {
  const types = (await listLeaveTypes(companyId, false)).filter((t) => !t.isBuiltin && !t.isLwp);
  const [before]: any = await pool.query('SELECT COUNT(*) AS n FROM leave_allocation_ledger WHERE company_id <=> ?', [companyId]);
  const [users]: any = await pool.query(
    `SELECT id FROM users WHERE company_id <=> ? AND LOWER(status) = 'active' AND role NOT IN ('super_admin')`,
    [companyId]
  );
  for (const u of users) {
    const emp = await loadEmployee(u.id);
    if (!emp) continue;
    for (const t of types) {
      try {
        await syncAllocation(emp, t, asOf);
      } catch (err) {
        logger.error(`Leave accrual failed for ${u.id} / ${t.code}`, err);
      }
    }
  }
  const [after]: any = await pool.query('SELECT COUNT(*) AS n FROM leave_allocation_ledger WHERE company_id <=> ?', [companyId]);
  return { employees: users.length, entries: Number(after[0].n) - Number(before[0].n) };
}

export async function addAdjustment(companyId: string | null, userId: string, code: string, days: number, remarks: string, by: string | null): Promise<void> {
  const type = await getLeaveType(companyId, code);
  if (!type) throw new Error('Leave type not found.');
  if (type.isBuiltin) throw new Error('Adjust CL / PL / SL from the existing "Allocate leave" screen.');
  if (type.isLwp) throw new Error('Leave Without Pay has no balance to adjust.');
  if (!Number.isFinite(days) || days === 0 || Math.abs(days) > 365) throw new Error('Days must be a non-zero number up to 365.');
  if (!remarks.trim()) throw new Error('Give a reason for the adjustment.');
  await addLedger({ companyId, userId, code: type.code, period: periodFor(todayIso()), type: 'ADJUSTMENT', days, remarks: remarks.trim().slice(0, 255), createdBy: by });
}

export async function ledgerFor(userId: string, code?: string): Promise<any[]> {
  await ensureLeaveEngineSchema();
  const [rows]: any = await pool.query(
    `SELECT leave_type AS leaveType, period_start AS periodStart, period_end AS periodEnd, entry_type AS entryType,
            days, expires_on AS expiresOn, remarks, created_at AS createdAt
     FROM leave_allocation_ledger WHERE user_id = ? AND entry_type <> 'CF_CHECKED' ${code ? 'AND leave_type = ?' : ''}
     ORDER BY created_at DESC LIMIT 500`,
    code ? [userId, code] : [userId]
  );
  return rows.map((r: any) => ({ ...r, days: Number(r.days) }));
}

/* ---------------- Block dates ---------------- */

export async function blockedDatesFor(emp: EmployeeRow, code: string, dates: string[]): Promise<{ date: string; reason: string }[]> {
  if (!dates.length) return [];
  await ensureLeaveEngineSchema();
  const [rows]: any = await pool.query(
    `SELECT block_date, reason FROM leave_block_dates
     WHERE company_id <=> ? AND block_date IN (${dates.map(() => '?').join(',')})
       AND (department_name IS NULL OR department_name = '' OR department_name = ?)
       AND (leave_type IS NULL OR leave_type = '' OR leave_type = ?)
     ORDER BY block_date`,
    [emp.companyId, ...dates, emp.department || '', code]
  );
  return rows.map((r: any) => ({ date: r.block_date, reason: r.reason }));
}

/* ---------------- Compensatory off ---------------- */

export async function requestCompensatory(userId: string, workDate: string, halfDay: boolean, reason: string): Promise<string> {
  const emp = await loadEmployee(userId);
  if (!emp) throw new Error('Employee not found.');
  if (workDate > todayIso()) throw new Error('You can only claim comp-off for a day you have already worked.');
  if (daysBetween(workDate, todayIso()) > 90) throw new Error('Comp-off must be claimed within 90 days of the day worked.');
  const coType = (await listLeaveTypes(emp.companyId, false)).find((t) => t.isCompensatory);
  if (!coType) throw new Error('Your company has no active compensatory leave type.');
  const isOff = await offDayChecker(emp.companyId, workDate, workDate);
  if (!isOff(workDate)) throw new Error(`${workDate} is a working day. Comp-off is only for work done on a holiday or weekly off.`);
  const [att]: any = await pool.query(
    `SELECT status FROM attendance WHERE user_id = ? AND LEFT(work_date, 10) = ? LIMIT 1`,
    [userId, workDate]
  );
  if (!att.length || ['ABSENT', 'LWP', 'LOP'].includes(String(att[0].status).toUpperCase())) {
    throw new Error(`No attendance is recorded for you on ${workDate}. Ask HR to mark it first.`);
  }
  const [dup]: any = await pool.query(
    `SELECT id FROM compensatory_leave_requests WHERE user_id = ? AND work_date = ? AND status <> 'REJECTED' LIMIT 1`,
    [userId, workDate]
  );
  if (dup.length) throw new Error(`You already claimed comp-off for ${workDate}.`);
  const id = uuidv4();
  await pool.query(
    `INSERT INTO compensatory_leave_requests (id, company_id, user_id, work_date, half_day, reason, leave_type) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [id, emp.companyId, userId, workDate, halfDay ? 1 : 0, reason?.trim().slice(0, 1000) || null, coType.code]
  );
  return id;
}

export async function reviewCompensatory(companyId: string | null, id: string, approve: boolean, by: string, note: string): Promise<void> {
  await ensureLeaveEngineSchema();
  const [rows]: any = await pool.query('SELECT * FROM compensatory_leave_requests WHERE id = ? AND company_id <=> ?', [id, companyId]);
  const r = rows[0];
  if (!r) throw new Error('Comp-off request not found.');
  if (r.status !== 'PENDING') throw new Error(`This request is already ${r.status.toLowerCase()}.`);
  if (r.user_id === by) throw new Error('You cannot approve your own comp-off request.');
  await pool.query(
    `UPDATE compensatory_leave_requests SET status = ?, reviewed_by = ?, reviewed_at = NOW(), review_note = ? WHERE id = ? AND status = 'PENDING'`,
    [approve ? 'APPROVED' : 'REJECTED', by, note?.slice(0, 255) || null, id]
  );
  if (approve) {
    const type = await getLeaveType(companyId, r.leave_type);
    const period = periodFor(todayIso());
    await addLedger({
      companyId, userId: r.user_id, code: r.leave_type, period, type: 'COMP_OFF', days: r.half_day ? 0.5 : 1,
      expiresOn: type?.carryForwardExpiryDays ? addDays(r.work_date, type.carryForwardExpiryDays) : null,
      referenceId: id, remarks: `Worked on ${r.work_date}`, createdBy: by,
    });
  }
}

/* ---------------- Encashment ---------------- */

export async function requestEncashment(userId: string, code: string, days: number): Promise<string> {
  const emp = await loadEmployee(userId);
  if (!emp) throw new Error('Employee not found.');
  const type = await getLeaveType(emp.companyId, code);
  if (!type || !type.isActive) throw new Error('Leave type not found.');
  if (type.isBuiltin || !type.allowEncashment) throw new Error(`${type.name} cannot be encashed.`);
  const bal = await getTypeBalance(userId, type.code);
  const [pend]: any = await pool.query(
    `SELECT COALESCE(SUM(days), 0) AS d FROM leave_encashments WHERE user_id = ? AND leave_type = ? AND status = 'PENDING'`,
    [userId, type.code]
  );
  const available = Math.max(0, (bal?.encashable || 0) - Number(pend[0].d));
  if (!Number.isFinite(days) || days <= 0 || days * 2 !== Math.round(days * 2)) throw new Error('Days must be a positive number in steps of 0.5.');
  if (days > available) throw new Error(`You can encash at most ${available} day(s) of ${type.name} right now.`);
  const id = uuidv4();
  await pool.query(
    `INSERT INTO leave_encashments (id, company_id, user_id, leave_type, period_start, days) VALUES (?, ?, ?, ?, ?, ?)`,
    [id, emp.companyId, userId, type.code, periodFor(todayIso()).start, days]
  );
  return id;
}

export async function reviewEncashment(companyId: string | null, id: string, approve: boolean, by: string, note: string): Promise<void> {
  await ensureLeaveEngineSchema();
  const [rows]: any = await pool.query('SELECT * FROM leave_encashments WHERE id = ? AND company_id <=> ?', [id, companyId]);
  const r = rows[0];
  if (!r) throw new Error('Encashment request not found.');
  if (r.status !== 'PENDING') throw new Error(`This request is already ${r.status.toLowerCase()}.`);
  if (r.user_id === by) throw new Error('You cannot approve your own encashment.');
  if (approve) {
    const type = await getLeaveType(companyId, r.leave_type);
    if (!type || type.isBuiltin) throw new Error('This leave type cannot be encashed.');
    {
      const bal = await getTypeBalance(r.user_id, r.leave_type);
      if ((bal?.remaining || 0) < Number(r.days)) throw new Error('The employee no longer has enough balance for this encashment.');
      await addLedger({ companyId, userId: r.user_id, code: r.leave_type, period: { start: r.period_start, end: periodFor(r.period_start).end }, type: 'ENCASHMENT', days: -Number(r.days), referenceId: id, remarks: 'Leave encashment', createdBy: by });
    }
  }
  await pool.query(
    `UPDATE leave_encashments SET status = ?, reviewed_by = ?, reviewed_at = NOW(), review_note = ? WHERE id = ? AND status = 'PENDING'`,
    [approve ? 'APPROVED' : 'REJECTED', by, note?.slice(0, 255) || null, id]
  );
  if (approve) {
    // Paid with the next payroll as an Additional Salary earning
    const type = await getLeaveType(companyId, r.leave_type);
    const payout = await payLeaveEncashment(companyId, id, r.user_id, type?.name || r.leave_type, Number(r.days), by);
    await pool.query('UPDATE leave_encashments SET amount = ?, payroll_month = ? WHERE id = ?', [payout.amount, payout.payrollMonth, id]);
  }
}

/** Codes of a company's unpaid (LWP-like) leave types, for payroll. */
export async function unpaidLeaveCodes(companyId: string | null): Promise<Set<string>> {
  try {
    const types = await listLeaveTypes(companyId);
    return new Set(types.filter((t) => t.isLwp).map((t) => t.code));
  } catch {
    return new Set(['LWP']);
  }
}

export { countDays };
