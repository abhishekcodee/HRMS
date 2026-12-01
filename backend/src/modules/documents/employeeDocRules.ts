/**
 * Employee documents (pure rules, no database).
 *
 * Behaviour follows Frappe HRMS "Employee Document" / "Employee Document Type" and the Employee
 * Profile documents workflow (own implementation):
 *  - document types say whether every employee must give one, and whether it has a number / expiry date
 *  - an upload by the employee is Submitted (in review) until HR verifies or rejects it with remarks
 *  - a document HR uploads for someone else is Verified at once
 *  - HR can ask for a document, optionally by a date (Pending)
 *  - required types nobody has given yet show as Missing
 *  - the employee may take back their own upload only until HR verifies it
 */

export type DocStatus = 'Missing' | 'Pending' | 'Submitted' | 'Verified' | 'Rejected';
export const STATUSES: DocStatus[] = ['Missing', 'Pending', 'Submitted', 'Verified', 'Rejected'];
/** Statuses that need the employee's attention */
export const DUE: DocStatus[] = ['Missing', 'Pending', 'Rejected'];

export interface DocType {
  id: string;
  name: string;
  isRequired: boolean;
  hasNumber: boolean;
  hasExpiry: boolean;
}

export interface DocRow {
  id?: string;
  documentTypeId: string | null;
  status: DocStatus;
  documentNumber?: string | null;
  expiryDate?: string | null;
  dueDate?: string | null;
  verifiedOn?: string | null;
  hasFile?: boolean;
}

export type ExpiryState = 'expired' | 'expiring' | 'valid' | null;

const DAY = 86400000;
const toMs = (d: string) => Date.parse(`${d}T00:00:00Z`);

/** Expired, expiring within `withinDays`, or valid; null when the document has no expiry date. */
export function expiryState(expiryDate: string | null | undefined, today: string, withinDays = 30): ExpiryState {
  if (!expiryDate) return null;
  const days = Math.round((toMs(expiryDate) - toMs(today)) / DAY);
  if (days < 0) return 'expired';
  if (days <= withinDays) return 'expiring';
  return 'valid';
}

export function daysUntil(date: string, today: string): number {
  return Math.round((toMs(date) - toMs(today)) / DAY);
}

/** The employee's document rows plus a Missing row for each required type they have not given. */
export function withMissing<T extends DocRow>(rows: T[], types: DocType[]): (T | DocRow)[] {
  const given = new Set(rows.map((r) => r.documentTypeId).filter(Boolean));
  const missing: DocRow[] = types
    .filter((t) => t.isRequired && !given.has(t.id))
    .map((t) => ({ documentTypeId: t.id, status: 'Missing' as DocStatus }));
  return [...rows, ...missing];
}

/** Status of a new upload: HR uploading for someone else verifies it; anyone else's upload is in review. */
export function uploadStatus(isHrActingOnOthers: boolean): DocStatus {
  return isHrActingOnOthers ? 'Verified' : 'Submitted';
}

/** Validate the optional fields of an upload against the document type. Throws with a readable message. */
export function cleanUpload(type: DocType, input: { documentNumber?: any; expiryDate?: any }, today: string) {
  const number = type.hasNumber ? String(input.documentNumber ?? '').trim().slice(0, 100) || null : null;
  let expiry: string | null = null;
  if (type.hasExpiry && input.expiryDate) {
    expiry = String(input.expiryDate);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(expiry)) throw new Error('Expiry date is not valid.');
    if (expiry < today) throw new Error(`${type.name} has already expired. Upload a valid one.`);
  }
  return { documentNumber: number, expiryDate: expiry };
}

/** Whether HR may verify or reject the row. */
export function reviewError(row: DocRow | undefined, status: string, remarks: string, isOwn: boolean, typeName: string): string | null {
  if (status !== 'Verified' && status !== 'Rejected') return 'A document can only be verified or rejected.';
  if (isOwn) return 'You cannot verify your own documents.';
  if (!row || !row.hasFile) return `${typeName} has not been uploaded yet.`;
  if (status === 'Rejected' && !remarks.trim()) return 'Say what is wrong, so they can fix it.';
  return null;
}

/**
 * What removing a row does. HR removes any row. The employee takes back their own upload only
 * until HR verifies it: one HR asked for by a date goes back to Pending, otherwise the row goes.
 */
export function removalOutcome(row: DocRow, byHrForOthers: boolean): { action: 'delete' | 'reset' } | { error: string } {
  if (byHrForOthers) return { action: 'delete' };
  if (!['Submitted', 'Rejected'].includes(row.status) || row.verifiedOn) {
    return { error: 'HR has verified this document. Ask HR to remove it.' };
  }
  return { action: row.dueDate ? 'reset' : 'delete' };
}

/** Counts per status for a set of rows (Missing included), and how many need the employee's attention. */
export function summarise(rows: DocRow[], today: string, withinDays = 30) {
  const counts: Record<DocStatus, number> = { Missing: 0, Pending: 0, Submitted: 0, Verified: 0, Rejected: 0 };
  let expired = 0;
  let expiring = 0;
  for (const r of rows) {
    counts[r.status] = (counts[r.status] || 0) + 1;
    const e = r.status === 'Verified' ? expiryState(r.expiryDate, today, withinDays) : null;
    if (e === 'expired') expired++;
    if (e === 'expiring') expiring++;
  }
  const due = counts.Missing + counts.Pending + counts.Rejected;
  return { counts, due, inReview: counts.Submitted, expired, expiring };
}
