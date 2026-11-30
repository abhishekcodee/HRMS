/**
 * Data tables offered to smart document templates (see templateEngine.ts).
 */
import { pool } from '../../database/index.js';
import { resolveComponents } from '../payroll/payrollCalculator.js';
import { loadPayrollSettings } from '../payroll/payrollSettings.js';

export interface BreakupRow {
  component: string;
  monthly: number;
  annual: number;
}

/** Salary breakup rows from the employee's active structure, or the company's Basic / HRA split of the monthly salary. */
export async function salaryBreakup(companyId: string | null, userId: string | null, monthlyGross: number): Promise<BreakupRow[]> {
  let gross = Number(monthlyGross) || 0;
  let explicit: any = null;
  if (userId) {
    try {
      const [s]: any = await pool.query(
        `SELECT monthly_gross, structure_snapshot_json FROM employee_salary_structures WHERE employee_id = ? AND is_active = 1 ORDER BY effective_from DESC LIMIT 1`,
        [userId]
      );
      if (s[0]) {
        gross = Number(s[0].monthly_gross) || gross;
        const snap = s[0].structure_snapshot_json ? JSON.parse(s[0].structure_snapshot_json) : null;
        if (snap) explicit = { basic: snap.basic, hra: snap.hra, conveyance: snap.conveyance, medical: snap.medical, special: snap.specialAllowance ?? snap.special };
      }
    } catch {
      /* structures optional */
    }
  }
  if (gross <= 0) return [];
  const settings = await loadPayrollSettings(companyId);
  const c = resolveComponents(gross, settings, explicit);
  const rows: [string, number][] = [
    ['Basic', c.basic],
    ['House Rent Allowance', c.hra],
    ['Conveyance', c.conveyance],
    ['Medical Allowance', c.medical],
    ['Special Allowance', c.special],
  ];
  return rows.filter(([, m]) => m > 0).map(([component, monthly]) => ({ component, monthly, annual: monthly * 12 }));
}

/** Only plain JSON-like values from a request may reach a template (no functions, bounded size). */
export function sanitiseExtra(input: any): Record<string, any> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  try {
    const json = JSON.stringify(input);
    if (json.length > 100_000) return {};
    return JSON.parse(json);
  } catch {
    return {};
  }
}
