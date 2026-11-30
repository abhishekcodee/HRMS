/**
 * Expense claim and employee lifecycle rules (pure functions, no database).
 * Behaviour modelled on Frappe HRMS expense claims / employee advances and
 * onboarding / separation activities; implemented independently.
 */

export interface ExpenseType {
  name: string;
  /** 0 = no limit per line */
  maxPerClaim: number;
  requiresReceipt: boolean;
  isActive: boolean;
}

export interface ClaimLineInput {
  expenseType: string;
  expenseDate: string;
  description?: string;
  amount: number;
  receiptUrl?: string | null;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const round2 = (n: number) => Math.round(n * 100) / 100;

/** Validate claim lines against the company's expense types. Throws with a readable message. */
export function validateClaimLines(lines: any[], types: ExpenseType[], today: string): { lines: ClaimLineInput[]; total: number } {
  if (!Array.isArray(lines) || lines.length === 0) throw new Error('Add at least one expense.');
  if (lines.length > 50) throw new Error('A claim can have at most 50 expenses.');
  const out: ClaimLineInput[] = [];
  lines.forEach((l, i) => {
    const n = i + 1;
    const type = types.find((t) => t.isActive && t.name.toLowerCase() === String(l?.expenseType || '').trim().toLowerCase());
    if (!type) throw new Error(`Expense ${n}: choose an expense type.`);
    const date = String(l?.expenseDate || '');
    if (!DATE.test(date)) throw new Error(`Expense ${n}: enter the date of the expense.`);
    if (date > today) throw new Error(`Expense ${n}: the date cannot be in the future.`);
    const amount = Number(l?.amount);
    if (!Number.isFinite(amount) || amount <= 0) throw new Error(`Expense ${n}: amount must be more than zero.`);
    if (type.maxPerClaim > 0 && amount > type.maxPerClaim) {
      throw new Error(`Expense ${n}: ${type.name} is limited to ₹${type.maxPerClaim.toLocaleString('en-IN')} per expense.`);
    }
    const receiptUrl = l?.receiptUrl ? String(l.receiptUrl).trim().slice(0, 500) : null;
    if (type.requiresReceipt && !receiptUrl) throw new Error(`Expense ${n}: ${type.name} needs a receipt.`);
    out.push({ expenseType: type.name, expenseDate: date, description: String(l?.description || '').trim().slice(0, 255), amount: round2(amount), receiptUrl });
  });
  return { lines: out, total: round2(out.reduce((a, l) => a + l.amount, 0)) };
}

/**
 * Sanctioned amounts must be between 0 and the claimed amount per line.
 * Returns the sanctioned total.
 */
export function sanctionTotal(claimed: number[], sanctioned: (number | null | undefined)[]): { perLine: number[]; total: number } {
  const perLine = claimed.map((c, i) => {
    const s = sanctioned[i];
    if (s === null || s === undefined || (s as any) === '') return c;
    const n = Number(s);
    if (!Number.isFinite(n) || n < 0) throw new Error(`Sanctioned amount on line ${i + 1} is not valid.`);
    if (n > c) throw new Error(`Line ${i + 1}: sanctioned amount cannot be more than the ₹${c} claimed.`);
    return round2(n);
  });
  return { perLine, total: round2(perLine.reduce((a, b) => a + b, 0)) };
}

/** An outstanding advance is settled first; only the rest of the claim is paid out. */
export function settleAgainstAdvance(sanctioned: number, advanceOutstanding: number): { adjusted: number; payable: number } {
  const adjusted = round2(Math.max(0, Math.min(sanctioned, advanceOutstanding)));
  return { adjusted, payable: round2(sanctioned - adjusted) };
}

/* ---------------- Lifecycle ---------------- */

export type LifecycleKind = 'ONBOARDING' | 'SEPARATION';
export type OwnerRole = 'HR' | 'MANAGER' | 'EMPLOYEE' | 'IT' | 'FINANCE';

export interface ActivityTemplate {
  title: string;
  ownerRole: OwnerRole;
  /** Days relative to the joining date (onboarding) or the last working date (separation) */
  offsetDays: number;
}

export const DEFAULT_TEMPLATES: Record<LifecycleKind, ActivityTemplate[]> = {
  ONBOARDING: [
    { title: 'Send offer and appointment letter', ownerRole: 'HR', offsetDays: -7 },
    { title: 'Collect documents (ID, PAN, Aadhaar, bank details, photo)', ownerRole: 'HR', offsetDays: 0 },
    { title: 'Create e-mail and system accounts', ownerRole: 'IT', offsetDays: 0 },
    { title: 'Hand over laptop, ID card and access card', ownerRole: 'IT', offsetDays: 0 },
    { title: 'Add to payroll, PF and ESIC', ownerRole: 'FINANCE', offsetDays: 3 },
    { title: 'Introduce to the team and assign a buddy', ownerRole: 'MANAGER', offsetDays: 1 },
    { title: 'Complete profile and upload documents', ownerRole: 'EMPLOYEE', offsetDays: 3 },
    { title: '30-day check-in', ownerRole: 'MANAGER', offsetDays: 30 },
  ],
  SEPARATION: [
    { title: 'Accept resignation and confirm last working day', ownerRole: 'HR', offsetDays: -30 },
    { title: 'Knowledge transfer and handover notes', ownerRole: 'MANAGER', offsetDays: -7 },
    { title: 'Exit interview', ownerRole: 'HR', offsetDays: -2 },
    { title: 'Return laptop, ID card and company assets', ownerRole: 'IT', offsetDays: 0 },
    { title: 'Revoke e-mail and system access', ownerRole: 'IT', offsetDays: 0 },
    { title: 'Full & final settlement', ownerRole: 'FINANCE', offsetDays: 30 },
    { title: 'Issue relieving and experience letter', ownerRole: 'HR', offsetDays: 0 },
  ],
};

export function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Tasks for a process starting on `anchorDate`, sorted by due date. */
export function buildTasks(activities: ActivityTemplate[], anchorDate: string): { title: string; ownerRole: OwnerRole; dueDate: string }[] {
  return activities
    .map((a) => ({ title: a.title, ownerRole: a.ownerRole, dueDate: addDays(anchorDate, a.offsetDays) }))
    .sort((a, b) => (a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : 0));
}

export function sanitiseActivities(input: any): ActivityTemplate[] {
  if (!Array.isArray(input) || input.length === 0) throw new Error('Add at least one activity.');
  if (input.length > 40) throw new Error('A template can have at most 40 activities.');
  const roles: OwnerRole[] = ['HR', 'MANAGER', 'EMPLOYEE', 'IT', 'FINANCE'];
  return input.map((a: any, i: number) => {
    const title = String(a?.title || '').trim();
    if (!title) throw new Error(`Activity ${i + 1} needs a title.`);
    const ownerRole = String(a?.ownerRole || 'HR').toUpperCase() as OwnerRole;
    if (!roles.includes(ownerRole)) throw new Error(`Activity ${i + 1}: owner must be HR, Manager, Employee, IT or Finance.`);
    const offsetDays = Math.round(Number(a?.offsetDays) || 0);
    if (Math.abs(offsetDays) > 365) throw new Error(`Activity ${i + 1}: due date must be within a year.`);
    return { title: title.slice(0, 200), ownerRole, offsetDays };
  });
}

export function progress(tasks: { status: string }[]): { done: number; total: number; percent: number } {
  const total = tasks.length;
  const done = tasks.filter((t) => t.status === 'DONE' || t.status === 'SKIPPED').length;
  return { done, total, percent: total ? Math.round((done / total) * 100) : 0 };
}

/** Notice period check for a resignation: days between resignation and last working day. */
export function noticeShortfall(resignationDate: string, lastWorkingDate: string, noticeDays: number): number {
  const served = Math.round((Date.parse(`${lastWorkingDate}T00:00:00Z`) - Date.parse(`${resignationDate}T00:00:00Z`)) / 86400000);
  return Math.max(0, noticeDays - served);
}

export const EXIT_QUESTIONS = [
  { key: 'reason', label: 'Main reason for leaving', type: 'choice', options: ['Better opportunity', 'Compensation', 'Career growth', 'Work-life balance', 'Manager / team', 'Relocation', 'Higher studies', 'Personal reasons', 'Other'] },
  { key: 'rating', label: 'Overall experience (1 = poor, 5 = excellent)', type: 'rating' },
  { key: 'managerRating', label: 'Support from your manager (1-5)', type: 'rating' },
  { key: 'recommend', label: 'Would you recommend us as an employer?', type: 'choice', options: ['Yes', 'Maybe', 'No'] },
  { key: 'rejoin', label: 'Would you consider rejoining in future?', type: 'choice', options: ['Yes', 'Maybe', 'No'] },
  { key: 'liked', label: 'What did you like most?', type: 'text' },
  { key: 'improve', label: 'What should we improve?', type: 'text' },
] as const;

export function sanitiseExitInterview(input: any): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const q of EXIT_QUESTIONS) {
    const v = input?.[q.key];
    if (v === undefined || v === null || v === '') continue;
    if (q.type === 'rating') {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1 || n > 5) throw new Error(`${q.label}: choose 1 to 5.`);
      out[q.key] = n;
    } else if (q.type === 'choice') {
      if (!(q.options as readonly string[]).includes(String(v))) throw new Error(`${q.label}: choose one of the options.`);
      out[q.key] = String(v);
    } else {
      out[q.key] = String(v).trim().slice(0, 2000);
    }
  }
  if (!out.reason) throw new Error('Tell us the main reason for leaving.');
  return out;
}
