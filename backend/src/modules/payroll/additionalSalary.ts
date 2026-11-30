/**
 * Additional Salary: one-off or recurring earnings / deductions added to a payroll month
 * (bonus, incentive, leave encashment payout, recovery, penalty…), modelled on the
 * "Additional Salary" feature of Frappe HRMS and implemented independently.
 *
 * - One-off entries are paid in the first payroll run for their month or later (never lost if a month is skipped).
 * - Recurring entries are paid every month from `payroll_month` to `to_month` (open ended when empty).
 * - What a run included is stored in its payroll item breakdown; approving the run records the payments,
 *   so the same entry is never paid twice for a month.
 *
 * This file must not import the leave engine (the leave engine imports it).
 */
import { v4 as uuidv4 } from 'uuid';
import { pool } from '../../database/index.js';
import { loadPayrollSettings } from './payrollSettings.js';
import { resolveComponents } from './payrollCalculator.js';

export type AdditionalType = 'EARNING' | 'DEDUCTION';

export interface AdditionalSalaryLine {
  id: string;
  component: string;
  type: AdditionalType;
  amount: number;
}

let ready: Promise<void> | null = null;
export function ensureAdditionalSalarySchema(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS additional_salaries (
          id VARCHAR(36) PRIMARY KEY,
          company_id VARCHAR(36) NULL,
          employee_id VARCHAR(36) NOT NULL,
          component VARCHAR(100) NOT NULL,
          type VARCHAR(12) NOT NULL,
          amount DECIMAL(12,2) NOT NULL,
          payroll_month VARCHAR(7) NOT NULL,
          is_recurring TINYINT(1) NOT NULL DEFAULT 0,
          to_month VARCHAR(7) NULL,
          remarks VARCHAR(255) NULL,
          source VARCHAR(30) NOT NULL DEFAULT 'MANUAL',
          reference_id VARCHAR(36) NULL,
          status VARCHAR(12) NOT NULL DEFAULT 'ACTIVE',
          created_by VARCHAR(36) NULL,
          created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          KEY idx_as_company_month (company_id, payroll_month),
          KEY idx_as_employee (employee_id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS additional_salary_payments (
          id VARCHAR(36) PRIMARY KEY,
          additional_salary_id VARCHAR(36) NOT NULL,
          payroll_run_id VARCHAR(36) NOT NULL,
          payroll_month VARCHAR(7) NOT NULL,
          amount DECIMAL(12,2) NOT NULL,
          created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          UNIQUE KEY uq_asp_entry_month (additional_salary_id, payroll_month)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    })().catch((e) => {
      ready = null;
      throw e;
    });
  }
  return ready;
}

export const monthKey = (year: number, month: number) => `${year}-${String(month).padStart(2, '0')}`;

/** Entries due in a payroll month for these employees, grouped by employee. */
export async function dueAdditionalSalaries(companyId: string, year: number, month: number, employeeIds: string[]): Promise<Map<string, AdditionalSalaryLine[]>> {
  const out = new Map<string, AdditionalSalaryLine[]>();
  if (!employeeIds.length) return out;
  await ensureAdditionalSalarySchema();
  const key = monthKey(year, month);
  const [rows]: any = await pool.query(
    `SELECT a.id, a.employee_id, a.component, a.type, a.amount, a.is_recurring, a.payroll_month
     FROM additional_salaries a
     WHERE a.company_id <=> ? AND a.status = 'ACTIVE' AND a.employee_id IN (${employeeIds.map(() => '?').join(',')})
       AND a.payroll_month <= ?
       AND (
         (a.is_recurring = 1 AND (a.to_month IS NULL OR a.to_month = '' OR a.to_month >= ?)
            AND NOT EXISTS (SELECT 1 FROM additional_salary_payments p WHERE p.additional_salary_id = a.id AND p.payroll_month = ?))
         OR
         (a.is_recurring = 0 AND NOT EXISTS (SELECT 1 FROM additional_salary_payments p WHERE p.additional_salary_id = a.id))
       )
     ORDER BY a.payroll_month, a.created_at`,
    [companyId, ...employeeIds, key, key, key]
  );
  for (const r of rows) {
    if (!out.has(r.employee_id)) out.set(r.employee_id, []);
    out.get(r.employee_id)!.push({ id: r.id, component: r.component, type: r.type, amount: Number(r.amount) || 0 });
  }
  return out;
}

export function totals(lines: AdditionalSalaryLine[] = []): { earnings: number; deductions: number } {
  let earnings = 0;
  let deductions = 0;
  for (const l of lines) {
    if (l.type === 'EARNING') earnings += l.amount;
    else deductions += l.amount;
  }
  return { earnings: Math.round(earnings * 100) / 100, deductions: Math.round(deductions * 100) / 100 };
}

/** Called when a payroll run is approved: record the entries each item included. */
export async function recordAdditionalSalaryPayments(runId: string, year: number, month: number, lines: AdditionalSalaryLine[]): Promise<void> {
  await ensureAdditionalSalarySchema();
  for (const l of lines) {
    await pool.query(
      `INSERT IGNORE INTO additional_salary_payments (id, additional_salary_id, payroll_run_id, payroll_month, amount) VALUES (?, ?, ?, ?, ?)`,
      [uuidv4(), l.id, runId, monthKey(year, month), l.amount]
    );
  }
}

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export interface AdditionalSalaryInput {
  employeeId: string;
  component: string;
  type: AdditionalType;
  amount: number;
  payrollMonth: string;
  isRecurring?: boolean;
  toMonth?: string | null;
  remarks?: string;
  source?: string;
  referenceId?: string | null;
}

export function validateAdditionalSalary(input: any): AdditionalSalaryInput {
  const type = String(input.type || '').toUpperCase();
  if (type !== 'EARNING' && type !== 'DEDUCTION') throw new Error('Type must be Earning or Deduction.');
  const component = String(input.component || '').trim();
  if (!component || component.length > 100) throw new Error('Give the component a name, e.g. Performance Bonus.');
  const amount = Number(input.amount);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 100000000) throw new Error('Amount must be a positive number.');
  const payrollMonth = String(input.payrollMonth || '');
  if (!MONTH_RE.test(payrollMonth)) throw new Error('Choose the payroll month (YYYY-MM).');
  const isRecurring = !!input.isRecurring;
  const toMonth = input.toMonth ? String(input.toMonth) : null;
  if (toMonth && !MONTH_RE.test(toMonth)) throw new Error('"Until" month must be YYYY-MM.');
  if (isRecurring && toMonth && toMonth < payrollMonth) throw new Error('"Until" month cannot be before the start month.');
  return {
    employeeId: String(input.employeeId || ''),
    component,
    type,
    amount: Math.round(amount * 100) / 100,
    payrollMonth,
    isRecurring,
    toMonth: isRecurring ? toMonth : null,
    remarks: input.remarks ? String(input.remarks).slice(0, 255) : '',
    source: input.source || 'MANUAL',
    referenceId: input.referenceId || null,
  };
}

export async function createAdditionalSalary(companyId: string | null, input: AdditionalSalaryInput, by: string | null): Promise<string> {
  await ensureAdditionalSalarySchema();
  const id = uuidv4();
  await pool.query(
    `INSERT INTO additional_salaries (id, company_id, employee_id, component, type, amount, payroll_month, is_recurring, to_month, remarks, source, reference_id, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, companyId, input.employeeId, input.component, input.type, input.amount, input.payrollMonth, input.isRecurring ? 1 : 0,
      input.toMonth || null, input.remarks || null, input.source || 'MANUAL', input.referenceId || null, by]
  );
  return id;
}

/** Next calendar month as YYYY-MM (encashments are paid in the next payroll). */
export function nextPayrollMonth(today = new Date()): string {
  const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 1));
  return monthKey(d.getUTCFullYear(), d.getUTCMonth() + 1);
}

/**
 * Leave encashment payout: days × (fixed monthly Basic ÷ 30), using the employee's active salary
 * structure or the company Basic % of their monthly salary.
 */
export async function leaveEncashmentAmount(employeeId: string, companyId: string | null, days: number): Promise<{ amount: number; perDay: number; basic: number }> {
  const [emp]: any = await pool.query('SELECT salary FROM employee_profiles WHERE user_id = ? LIMIT 1', [employeeId]);
  let monthlyGross = Number(emp[0]?.salary) || 0;
  let components: any = null;
  try {
    const [s]: any = await pool.query(
      `SELECT monthly_gross, structure_snapshot_json FROM employee_salary_structures WHERE employee_id = ? AND is_active = 1 ORDER BY effective_from DESC LIMIT 1`,
      [employeeId]
    );
    if (s[0]) {
      monthlyGross = Number(s[0].monthly_gross) || monthlyGross;
      const snap = s[0].structure_snapshot_json ? JSON.parse(s[0].structure_snapshot_json) : null;
      if (snap) components = { basic: snap.basic, hra: snap.hra, conveyance: snap.conveyance, medical: snap.medical, special: snap.specialAllowance ?? snap.special };
    }
  } catch {
    /* no structure table yet */
  }
  const settings = await loadPayrollSettings(companyId);
  const basic = resolveComponents(monthlyGross, settings, components).basic;
  const perDay = Math.round((basic / 30) * 100) / 100;
  return { amount: Math.round(perDay * days), perDay, basic };
}

/** Create the payout for an approved leave encashment (idempotent per encashment). */
export async function payLeaveEncashment(companyId: string | null, encashmentId: string, employeeId: string, leaveName: string, days: number, by: string): Promise<{ amount: number; payrollMonth: string }> {
  await ensureAdditionalSalarySchema();
  const [dup]: any = await pool.query(`SELECT amount, payroll_month FROM additional_salaries WHERE source = 'LEAVE_ENCASHMENT' AND reference_id = ? LIMIT 1`, [encashmentId]);
  if (dup.length) return { amount: Number(dup[0].amount), payrollMonth: dup[0].payroll_month };
  const { amount, perDay } = await leaveEncashmentAmount(employeeId, companyId, days);
  const payrollMonth = nextPayrollMonth();
  if (amount > 0) {
    await createAdditionalSalary(companyId, {
      employeeId, component: `Leave Encashment (${leaveName})`, type: 'EARNING', amount, payrollMonth,
      remarks: `${days} day(s) × ₹${perDay}/day`, source: 'LEAVE_ENCASHMENT', referenceId: encashmentId,
    }, by);
  }
  return { amount, payrollMonth };
}
