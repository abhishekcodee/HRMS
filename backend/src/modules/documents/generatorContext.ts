/**
 * Real data for the Document Generator: the employee record, salary from payroll, the caller's own
 * company, the HR signatory, shift hours, working days and leave entitlement (the details Frappe
 * HRMS fills into an Appointment Letter from the Job Offer and shift assignment).
 */
import { Response } from 'express';
import { pool } from '../../database/index.js';
import { AuthRequest } from '../../middleware/authMiddleware.js';
import { getTenantId } from '../../middleware/tenantMiddleware.js';
import { isHr } from '../../security/accessControl.js';
import { salaryBreakup } from '../documentManagement/documentData.js';
import { loadPayrollSettings } from '../payroll/payrollSettings.js';
import { readDbFile } from './fileStore.js';

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** "09:00" → "9:00 AM" */
export function clock(t: string | null | undefined): string {
  if (!t) return '';
  const [h, m] = String(t).split(':').map(Number);
  if (!Number.isFinite(h)) return '';
  return `${((h + 11) % 12) + 1}:${String(m || 0).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

/** Hours between two clock times, across midnight when needed (e.g. 22:00–06:00 is 8). */
export function shiftHours(start: string | null | undefined, end: string | null | undefined): number {
  if (!start || !end) return 0;
  const toMin = (t: string) => {
    const [h, m] = t.split(':').map(Number);
    return h * 60 + (m || 0);
  };
  let d = toMin(end) - toMin(start);
  if (d <= 0) d += 24 * 60;
  return Math.round((d / 60) * 10) / 10;
}

/** "Monday to Saturday" style text from the weekly offs. */
export function workingDaysText(weeklyOffs: number[], secondFourthSaturdayOff = false): string {
  const work = [1, 2, 3, 4, 5, 6, 0].filter((d) => !weeklyOffs.includes(d));
  if (!work.length) return '';
  // a continuous run in Monday-first order reads as "Monday to Friday"
  const order = [1, 2, 3, 4, 5, 6, 0];
  const idx = work.map((d) => order.indexOf(d));
  const continuous = idx.every((v, i) => i === 0 || v === idx[i - 1] + 1);
  let text = continuous && work.length > 2 ? `${DAYS[work[0]]} to ${DAYS[work[work.length - 1]]}` : work.map((d) => DAYS[d]).join(', ');
  if (secondFourthSaturdayOff && work.includes(6)) text += ' (second and fourth Saturdays off)';
  return text;
}

async function q(sql: string, params: any[]): Promise<any[]> {
  try {
    const [rows]: any = await pool.query(sql, params);
    return rows;
  } catch {
    return []; // optional tables (shifts, leave) may not exist on older databases
  }
}

/** The employee if they belong to the company (by user id or employee code). */
export async function employeeInCompany(companyId: string | null, idOrCode: string) {
  const rows = await q(
    `SELECT u.id, u.employee_id AS code, u.full_name AS name, u.email, u.phone, u.company_id AS companyId,
            ep.department_name AS department, ep.designation, ep.branch_name AS branch, ep.shift_name AS shiftName,
            ep.employment_type AS employmentType, ep.joining_date AS joiningDate, ep.salary, ep.gender,
            ep.residential_address AS address, ep.residential_city AS city, ep.residential_state AS state, ep.residential_pincode AS pincode,
            ep.confirmation_date AS confirmationDate, ep.resignation_date AS resignationDate, ep.last_working_date AS lastWorkingDate,
            ep.manager_name AS managerName
     FROM users u LEFT JOIN employee_profiles ep ON ep.user_id = u.id
     WHERE (u.id = ? OR u.employee_id = ?) AND u.company_id <=> ? LIMIT 1`,
    [idOrCode, idOrCode, companyId]
  );
  return rows[0] || null;
}

const ymd = (d: any) => (d ? (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10)) : '');

export async function generatorContext(companyId: string | null, employee: any, signatoryUserId: string) {
  const today = new Date().toISOString().slice(0, 10);
  const [company] = await q('SELECT * FROM companies WHERE id = ? LIMIT 1', [companyId]);
  const [signer] = await q(
    `SELECT u.full_name AS name, ep.designation FROM users u LEFT JOIN employee_profiles ep ON ep.user_id = u.id WHERE u.id = ?`,
    [signatoryUserId]
  );

  // salary from payroll (active structure, else the profile salary split by the company's payroll settings)
  const [structure] = await q(
    'SELECT ctc, monthly_gross FROM employee_salary_structures WHERE employee_id = ? AND is_active = 1 ORDER BY effective_from DESC LIMIT 1',
    [employee.id]
  );
  const profileMonthly = Number(employee.salary) || 0;
  const monthlyGross = Number(structure?.monthly_gross) || profileMonthly;
  const breakup = await salaryBreakup(companyId, employee.id, monthlyGross);
  const settings = await loadPayrollSettings(companyId);

  // shift: active assignment, then the profile's shift name, then the company default
  const [assigned] = await q(
    `SELECT st.name, st.start_time, st.end_time FROM shift_assignments sa JOIN shift_types st ON st.id = sa.shift_type_id
     WHERE sa.user_id = ? AND sa.start_date <= ? AND (sa.end_date IS NULL OR sa.end_date >= ?) AND (sa.status IS NULL OR sa.status <> 'Cancelled')
     ORDER BY sa.start_date DESC LIMIT 1`,
    [employee.id, today, today]
  );
  const [named] = assigned
    ? [null]
    : await q('SELECT name, start_time, end_time FROM shift_types WHERE company_id <=> ? AND name = ? LIMIT 1', [companyId, employee.shiftName || '']);
  const [fallback] = assigned || named ? [null] : await q('SELECT name, start_time, end_time FROM shift_types WHERE company_id <=> ? AND is_default = 1 LIMIT 1', [companyId]);
  const shift = assigned || named || fallback;

  const leaves = await q(
    `SELECT lb.leave_type AS code, COALESCE(lt.name, lb.leave_type) AS name, lb.allocated_days AS days
     FROM leave_balances lb LEFT JOIN leave_types lt ON lt.code = lb.leave_type AND lt.company_id <=> lb.company_id
     WHERE lb.user_id = ? ORDER BY lb.leave_type`,
    [employee.id]
  );

  const address = [company?.registered_address || company?.address, company?.city, company?.state, company?.zip_code].filter(Boolean).join(', ');
  return {
    employee: {
      id: employee.id,
      code: employee.code || '',
      name: employee.name || '',
      salutation: /^f/i.test(employee.gender || '') ? 'Ms.' : /^m/i.test(employee.gender || '') ? 'Mr.' : '',
      email: employee.email || '',
      phone: employee.phone || '',
      designation: employee.designation || '',
      department: employee.department || '',
      branch: employee.branch || '',
      employmentType: employee.employmentType || '',
      joiningDate: ymd(employee.joiningDate),
      confirmationDate: ymd(employee.confirmationDate),
      lastWorkingDate: ymd(employee.lastWorkingDate || employee.resignationDate),
      reportingTo: employee.managerName || '',
      address: employee.address || '',
      city: employee.city || '',
      state: employee.state || '',
      pincode: employee.pincode || '',
    },
    salary: {
      source: structure ? 'Salary structure' : profileMonthly ? 'Employee profile salary' : 'Not set',
      monthlyGross,
      annualCtc: Number(structure?.ctc) || monthlyGross * 12,
      breakup,
      // components the generator's salary table uses
      basic: breakup.find((b) => b.component === 'Basic')?.monthly || 0,
      hra: breakup.find((b) => b.component === 'House Rent Allowance')?.monthly || 0,
      conveyance: breakup.find((b) => b.component === 'Conveyance')?.monthly || 0,
      special: breakup.find((b) => b.component === 'Special Allowance')?.monthly || 0,
      other: breakup.find((b) => b.component === 'Medical Allowance')?.monthly || 0,
    },
    company: {
      id: company?.id || companyId,
      name: [company?.name, company?.legal_suffix].filter(Boolean).join(' ') || '',
      address,
      phone: company?.phone || '',
      email: company?.email || '',
      website: company?.website || '',
      gstin: company?.gstin || '',
      cin: company?.cin || '',
      logoUrl: company?.logo_url || '',
    },
    signatory: { name: signer?.name || '', designation: signer?.designation || 'HR Manager' },
    work: {
      shiftName: shift?.name || '',
      shiftStart: clock(shift?.start_time),
      shiftEnd: clock(shift?.end_time),
      hoursPerDay: shiftHours(shift?.start_time, shift?.end_time),
      workingDays: workingDaysText(settings.weeklyOffs || [0], !!settings.secondFourthSaturdayOff),
      placeOfPosting: employee.branch || company?.city || '',
    },
    leave: leaves.map((l: any) => ({ code: l.code, name: l.name, days: Number(l.days) || 0 })),
  };
}

/** GET /document-management/generator/context/:employeeId (HR) */
export async function getGeneratorContext(req: AuthRequest, res: Response): Promise<void> {
  try {
    const companyId = getTenantId(req as any);
    const employee = await employeeInCompany(companyId, String(req.params.employeeId || ''));
    if (!employee) {
      res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Employee not found in your company.' } });
      return;
    }
    res.json({ success: true, data: await generatorContext(companyId, employee, req.user!.id) });
  } catch (err: any) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Could not load the employee details.' } });
  }
}

/** GET /document-management/generator/employees?q= (HR) — employees of the caller's company for the picker */
export async function listGeneratorEmployees(req: AuthRequest, res: Response): Promise<void> {
  const companyId = getTenantId(req as any);
  const term = `%${String(req.query.q || '').trim()}%`;
  const rows = await q(
    `SELECT u.id, u.employee_id AS code, u.full_name AS name, ep.designation, ep.department_name AS department
     FROM users u LEFT JOIN employee_profiles ep ON ep.user_id = u.id
     WHERE u.company_id <=> ? AND u.role <> 'super_admin' AND (u.full_name LIKE ? OR u.employee_id LIKE ?)
     ORDER BY u.full_name LIMIT 200`,
    [companyId, term, term]
  );
  res.json({ success: true, data: rows });
}

/** GET /document-management/generator/:id/pdf — the stored PDF (HR of the company, or the employee it was issued to) */
export async function getGeneratedPdf(req: AuthRequest, res: Response): Promise<void> {
  const [doc] = await q('SELECT id, company_id, user_id, file_path, document_type, employee_name, template_version FROM generated_hr_documents WHERE id = ?', [req.params.id]);
  const allowed = doc && (isHr(req) ? (req.isSuperAdmin && !(req as any).tenantId) || doc.company_id === getTenantId(req as any) : doc.user_id === req.user!.id);
  if (!allowed) {
    res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Document not found.' } });
    return;
  }
  const file = await readDbFile(doc.file_path);
  if (!file) {
    res.status(404).json({ success: false, error: { code: 'FILE_MISSING', message: 'No PDF was saved for this document. Generate it again.' } });
    return;
  }
  const name = `${String(doc.document_type).toLowerCase().replace(/_/g, '-')}-${String(doc.employee_name).replace(/[^\w]+/g, '-')}-v${doc.template_version || 1}.pdf`;
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Content-Disposition', `${req.query.inline === '1' ? 'inline' : 'attachment'}; filename="${name}"`);
  res.end(file.data);
}

/** GET /document-management/generator/company — the caller's own company and default signatory (HR) */
export async function getGeneratorCompany(req: AuthRequest, res: Response): Promise<void> {
  const companyId = getTenantId(req as any);
  const [c] = await q('SELECT * FROM companies WHERE id = ? LIMIT 1', [companyId]);
  const [signer] = await q(
    'SELECT u.full_name AS name, ep.designation FROM users u LEFT JOIN employee_profiles ep ON ep.user_id = u.id WHERE u.id = ?',
    [req.user!.id]
  );
  const address = [c?.works_address || c?.address, c?.city, c?.state, c?.zip_code].filter(Boolean).join(', ');
  res.json({
    success: true,
    data: {
      id: c?.id || companyId,
      name: c?.name || '',
      legalSuffix: c?.legal_suffix || '',
      tagline: c?.tagline || '',
      address,
      registeredAddress: c?.registered_address || '',
      cin: c?.cin || '',
      gstin: c?.gstin || '',
      pan: c?.pan || '',
      phone: c?.phone || '',
      email: c?.email || '',
      website: c?.website || '',
      logoPath: c?.logo_url || c?.logo_path || '',
      signatory: { name: signer?.name || '', designation: signer?.designation || 'HR Manager' },
    },
  });
}

/**
 * GET /document-management/generator/offer/:offerId (HR) — an Appointment Letter from an accepted
 * Job Offer (as in Frappe HRMS): the candidate, position, joining date and CTC from the offer,
 * the offer terms as clauses, and the employee record when the candidate has already joined.
 */
export async function getOfferContext(req: AuthRequest, res: Response): Promise<void> {
  const companyId = getTenantId(req as any);
  const [o] = await q('SELECT * FROM job_offers WHERE id = ? AND company_id <=> ?', [req.params.offerId, companyId]);
  if (!o) {
    res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Job offer not found.' } });
    return;
  }
  if (!['ACCEPTED', 'JOINED'].includes(o.status)) {
    res.status(409).json({ success: false, error: { code: 'OFFER_NOT_ACCEPTED', message: 'An appointment letter can be made once the candidate has accepted the offer.' } });
    return;
  }
  const ctc = Number(o.annual_ctc) || 0;
  const joined = o.employee_code ? await employeeInCompany(companyId, o.employee_code) : null;
  const person = joined || {
    id: null, code: '', name: o.candidate_name, email: o.candidate_email, phone: o.candidate_phone,
    designation: o.designation, department: o.department, branch: o.location, joiningDate: o.joining_date, salary: ctc / 12,
  };
  const ctx: any = await generatorContext(companyId, person, req.user!.id);
  // the offer is the source of the terms of appointment
  ctx.employee.designation = o.designation || ctx.employee.designation;
  ctx.employee.department = o.department || ctx.employee.department;
  ctx.employee.joiningDate = ymd(o.joining_date) || ctx.employee.joiningDate;
  if (o.location) ctx.work.placeOfPosting = o.location;
  if (ctc > 0 && ctx.salary.source !== 'Salary structure') {
    const breakup = await salaryBreakup(companyId, null, ctc / 12);
    const pick = (n: string) => breakup.find((b) => b.component === n)?.monthly || 0;
    ctx.salary = {
      source: 'Job offer', monthlyGross: ctc / 12, annualCtc: ctc, breakup,
      basic: pick('Basic'), hra: pick('House Rent Allowance'), conveyance: pick('Conveyance'), special: pick('Special Allowance'), other: pick('Medical Allowance'),
    };
  }
  if (o.signatory) ctx.signatory = { ...ctx.signatory, name: o.signatory };
  let terms: any[] = [];
  try {
    terms = JSON.parse(o.terms_json || '[]');
  } catch {
    terms = [];
  }
  ctx.offer = {
    id: o.id, status: o.status, candidateName: o.candidate_name, employeeId: joined?.id || null,
    clauses: terms.filter((t) => t && (t.title || t.description)).map((t) => ({ title: String(t.title || ''), text: String(t.description || ''), enabled: true })),
  };
  res.json({ success: true, data: ctx });
}
