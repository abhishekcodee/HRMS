/**
 * Job offers with terms (modelled on Frappe HRMS Job Offer + Job Offer Term Template; own implementation).
 *
 * HR (mounted at /api/v1/job-offers):
 *   GET|POST /term-templates, PUT|DELETE /term-templates/:id
 *   GET / , POST / , PUT /:id            offers (editable while DRAFT)
 *   POST /:id/send                        mark sent, create the candidate link, e-mail it when SMTP is set up
 *   POST /:id/withdraw
 *   GET  /:id/prefill                     employee form values from an accepted offer
 *   POST /:id/converted { employeeCode }  link the accepted offer to the employee that was created
 *   (printing: GET /api/v1/print/job_offer/:id)
 * Candidate, no login (mounted at /api/v1/public/offers):
 *   GET  /:token                          offer letter + status
 *   POST /:token/respond { decision: accept|decline, reason? }
 */
import crypto from 'crypto';
import { Router, Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { pool } from '../../database/index.js';
import { AuthRequest, requireRole } from '../../middleware/authMiddleware.js';
import { getTenantId } from '../../middleware/tenantMiddleware.js';
import { requireHr } from '../../security/accessControl.js';
import { getMailFrom, getSmtpTransporter, isEmailConfigured, isValidEmail } from '../../services/emailService.js';
import { renderRecordPage } from './printFormats.js';
import { escapeHtml } from './templateEngine.js';

export interface OfferTerm {
  title: string;
  description: string;
}

let ready: Promise<void> | null = null;
function ensureSchema(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      await pool.query(`CREATE TABLE IF NOT EXISTS offer_term_templates (
        id VARCHAR(36) PRIMARY KEY, company_id VARCHAR(36) NULL, name VARCHAR(120) NOT NULL, terms_json TEXT NOT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        UNIQUE KEY uq_offer_term_tpl (company_id, name)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
      await pool.query(`CREATE TABLE IF NOT EXISTS job_offers (
        id VARCHAR(36) PRIMARY KEY, company_id VARCHAR(36) NULL, candidate_name VARCHAR(150) NOT NULL, candidate_email VARCHAR(190) NULL,
        candidate_phone VARCHAR(40) NULL, designation VARCHAR(120) NOT NULL, department VARCHAR(120) NULL, location VARCHAR(120) NULL,
        joining_date VARCHAR(10) NOT NULL, annual_ctc DECIMAL(14,2) NOT NULL, valid_until VARCHAR(10) NULL, signatory VARCHAR(150) NULL,
        terms_json TEXT NULL, status VARCHAR(12) NOT NULL DEFAULT 'DRAFT', response_token VARCHAR(64) NULL, sent_at DATETIME NULL,
        responded_at DATETIME NULL, decline_reason VARCHAR(500) NULL, employee_code VARCHAR(50) NULL, created_by VARCHAR(36) NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        UNIQUE KEY uq_offer_token (response_token), KEY idx_offer_company (company_id, status)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    })().catch((e) => {
      ready = null;
      throw e;
    });
  }
  return ready;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const today = () => new Date().toISOString().slice(0, 10);

export function sanitiseTerms(input: any): OfferTerm[] {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) throw new Error('Terms must be a list.');
  if (input.length > 40) throw new Error('At most 40 terms.');
  return input
    .map((t: any, i: number) => {
      const title = String(t?.title || '').trim();
      const description = String(t?.description || '').trim();
      if (!title && !description) return null;
      if (!title) throw new Error(`Term ${i + 1} needs a title.`);
      return { title: title.slice(0, 150), description: description.slice(0, 2000) };
    })
    .filter(Boolean) as OfferTerm[];
}

export function sanitiseOffer(input: any) {
  const candidateName = String(input?.candidateName || '').trim();
  if (!candidateName) throw new Error("Enter the candidate's name.");
  const candidateEmail = String(input?.candidateEmail || '').trim();
  if (candidateEmail && !isValidEmail(candidateEmail)) throw new Error('The e-mail address is not valid.');
  const designation = String(input?.designation || '').trim();
  if (!designation) throw new Error('Enter the designation.');
  const joiningDate = String(input?.joiningDate || '');
  if (!DATE.test(joiningDate)) throw new Error('Choose the joining date.');
  const annualCtc = Number(input?.annualCtc);
  if (!Number.isFinite(annualCtc) || annualCtc <= 0 || annualCtc > 1e9) throw new Error('Annual CTC must be a positive amount.');
  const validUntil = input?.validUntil ? String(input.validUntil) : null;
  if (validUntil && !DATE.test(validUntil)) throw new Error('"Valid until" is not a valid date.');
  return {
    candidateName: candidateName.slice(0, 150),
    candidateEmail: candidateEmail || null,
    candidatePhone: String(input?.candidatePhone || '').trim().slice(0, 40) || null,
    designation: designation.slice(0, 120),
    department: String(input?.department || '').trim().slice(0, 120) || null,
    location: String(input?.location || '').trim().slice(0, 120) || null,
    joiningDate,
    annualCtc: Math.round(annualCtc),
    validUntil,
    signatory: String(input?.signatory || '').trim().slice(0, 150) || null,
    terms: sanitiseTerms(input?.terms),
  };
}

/** Whether a SENT offer can still be answered. */
export function offerOpen(o: { status: string; valid_until?: string | null }, on = today()): { open: boolean; reason?: string } {
  if (o.status !== 'SENT') return { open: false, reason: `This offer is ${String(o.status).toLowerCase()}.` };
  if (o.valid_until && on > o.valid_until) return { open: false, reason: `This offer expired on ${o.valid_until}.` };
  return { open: true };
}

const bad = (res: Response, msg: string, status = 400) => res.status(status).json({ success: false, error: { code: 'JOB_OFFER', message: msg } });

function toDto(o: any) {
  let terms: OfferTerm[] = [];
  try {
    terms = JSON.parse(o.terms_json || '[]');
  } catch {
    terms = [];
  }
  const expired = o.status === 'SENT' && o.valid_until && today() > o.valid_until;
  return {
    id: o.id, candidateName: o.candidate_name, candidateEmail: o.candidate_email, candidatePhone: o.candidate_phone, designation: o.designation,
    department: o.department, location: o.location, joiningDate: o.joining_date, annualCtc: Number(o.annual_ctc), validUntil: o.valid_until,
    signatory: o.signatory, terms, status: expired ? 'EXPIRED' : o.status, sentAt: o.sent_at, respondedAt: o.responded_at,
    declineReason: o.decline_reason, employeeCode: o.employee_code, responseToken: o.status === 'SENT' || o.status === 'ACCEPTED' || o.status === 'DECLINED' ? o.response_token : null,
    createdAt: o.created_at,
  };
}

/* ======================= HR routes ======================= */

export const jobOfferRouter = Router();
jobOfferRouter.use(requireHr, async (_req, _res, next) => {
  try {
    await ensureSchema();
    next();
  } catch (err) {
    next(err);
  }
});

const DEFAULT_TERM_TEMPLATE: OfferTerm[] = [
  { title: 'Probation', description: 'You will be on probation for six months from your joining date.' },
  { title: 'Notice period', description: 'Thirty days during probation and sixty days after confirmation, on either side.' },
  { title: 'Working hours', description: 'Monday to Friday, 9:30 AM to 6:30 PM, at the office location stated above.' },
  { title: 'Documents', description: 'Please bring your ID proof, PAN, Aadhaar, educational certificates, relieving letter and last three payslips on your joining day.' },
  { title: 'Background verification', description: 'This offer is subject to satisfactory background and reference checks.' },
];

jobOfferRouter.get('/term-templates', async (req: AuthRequest, res) => {
  const companyId = getTenantId(req as any);
  let [rows]: any = await pool.query('SELECT * FROM offer_term_templates WHERE company_id <=> ? ORDER BY name', [companyId]);
  if (!rows.length) {
    await pool.query('INSERT IGNORE INTO offer_term_templates (id, company_id, name, terms_json) VALUES (?, ?, ?, ?)', [uuidv4(), companyId, 'Standard full-time offer', JSON.stringify(DEFAULT_TERM_TEMPLATE)]);
    [rows] = await pool.query('SELECT * FROM offer_term_templates WHERE company_id <=> ? ORDER BY name', [companyId]);
  }
  res.json({ success: true, data: rows.map((r: any) => ({ id: r.id, name: r.name, terms: JSON.parse(r.terms_json || '[]') })) });
});

async function saveTermTemplate(req: AuthRequest, res: Response, id?: string) {
  try {
    const name = String(req.body?.name || '').trim();
    if (!name) return bad(res, 'Give the template a name.');
    const terms = sanitiseTerms(req.body?.terms);
    if (!terms.length) return bad(res, 'Add at least one term.');
    const companyId = getTenantId(req as any);
    if (id) {
      const [r]: any = await pool.query('UPDATE offer_term_templates SET name = ?, terms_json = ? WHERE id = ? AND company_id <=> ?', [name.slice(0, 120), JSON.stringify(terms), id, companyId]);
      if (!r.affectedRows) return bad(res, 'Template not found.', 404);
    } else {
      await pool.query('INSERT INTO offer_term_templates (id, company_id, name, terms_json) VALUES (?, ?, ?, ?)', [uuidv4(), companyId, name.slice(0, 120), JSON.stringify(terms)]);
    }
    res.json({ success: true });
  } catch (err: any) {
    bad(res, err?.errno === 1062 ? 'A template with this name already exists.' : err.message);
  }
}
jobOfferRouter.post('/term-templates', requireRole(['admin', 'employer']), (req: AuthRequest, res) => saveTermTemplate(req, res));
jobOfferRouter.put('/term-templates/:id', requireRole(['admin', 'employer']), (req: AuthRequest, res) => saveTermTemplate(req, res, req.params.id));
jobOfferRouter.delete('/term-templates/:id', requireRole(['admin', 'employer']), async (req: AuthRequest, res) => {
  const [r]: any = await pool.query('DELETE FROM offer_term_templates WHERE id = ? AND company_id <=> ?', [req.params.id, getTenantId(req as any)]);
  if (!r.affectedRows) return bad(res, 'Template not found.', 404);
  res.json({ success: true });
});

jobOfferRouter.get('/', async (req: AuthRequest, res) => {
  const [rows]: any = await pool.query('SELECT * FROM job_offers WHERE company_id <=> ? ORDER BY created_at DESC LIMIT 500', [getTenantId(req as any)]);
  res.json({ success: true, data: rows.map(toDto) });
});

async function loadOffer(req: AuthRequest, id: string) {
  const [r]: any = await pool.query('SELECT * FROM job_offers WHERE id = ? AND company_id <=> ?', [id, getTenantId(req as any)]);
  return r[0] || null;
}

jobOfferRouter.post('/', requireRole(['admin', 'employer']), async (req: AuthRequest, res) => {
  try {
    const o = sanitiseOffer(req.body);
    const id = uuidv4();
    await pool.query(
      `INSERT INTO job_offers (id, company_id, candidate_name, candidate_email, candidate_phone, designation, department, location, joining_date, annual_ctc, valid_until, signatory, terms_json, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, getTenantId(req as any), o.candidateName, o.candidateEmail, o.candidatePhone, o.designation, o.department, o.location, o.joiningDate, o.annualCtc, o.validUntil, o.signatory, JSON.stringify(o.terms), req.user!.id]
    );
    res.status(201).json({ success: true, data: { id } });
  } catch (err: any) {
    bad(res, err.message);
  }
});

jobOfferRouter.put('/:id', requireRole(['admin', 'employer']), async (req: AuthRequest, res) => {
  try {
    const cur = await loadOffer(req, req.params.id);
    if (!cur) return bad(res, 'Offer not found.', 404);
    if (cur.status !== 'DRAFT') return bad(res, 'Only a draft offer can be edited. Withdraw it and create a new one.');
    const o = sanitiseOffer(req.body);
    await pool.query(
      `UPDATE job_offers SET candidate_name = ?, candidate_email = ?, candidate_phone = ?, designation = ?, department = ?, location = ?, joining_date = ?,
         annual_ctc = ?, valid_until = ?, signatory = ?, terms_json = ? WHERE id = ?`,
      [o.candidateName, o.candidateEmail, o.candidatePhone, o.designation, o.department, o.location, o.joiningDate, o.annualCtc, o.validUntil, o.signatory, JSON.stringify(o.terms), cur.id]
    );
    res.json({ success: true });
  } catch (err: any) {
    bad(res, err.message);
  }
});

jobOfferRouter.post('/:id/send', requireRole(['admin', 'employer']), async (req: AuthRequest, res) => {
  const o = await loadOffer(req, req.params.id);
  if (!o) return bad(res, 'Offer not found.', 404);
  if (o.status !== 'DRAFT' && o.status !== 'SENT') return bad(res, `This offer is already ${o.status.toLowerCase()}.`);
  if (o.valid_until && o.valid_until < today()) return bad(res, 'The "valid until" date has passed. Edit the offer first.');
  const token = o.response_token || crypto.randomBytes(24).toString('hex');
  await pool.query(`UPDATE job_offers SET status = 'SENT', response_token = ?, sent_at = COALESCE(sent_at, NOW()) WHERE id = ?`, [token, o.id]);
  const origin = String(req.body?.appOrigin || process.env.FRONTEND_URL || '').replace(/\/+$/, '');
  const link = origin ? `${origin}/offer/${token}` : `/offer/${token}`;
  let emailed = false;
  let emailNote: string | undefined;
  if (!o.candidate_email) emailNote = 'No candidate e-mail: share the link yourself.';
  else if (!isEmailConfigured()) emailNote = 'E-mail is not set up on the server: share the link yourself.';
  else if (!/^https?:\/\//.test(link)) emailNote = 'App address unknown: share the link yourself.';
  else {
    try {
      const [c]: any = await pool.query('SELECT name FROM companies WHERE id <=> ? LIMIT 1', [o.company_id]);
      const company = c[0]?.name || 'our company';
      await getSmtpTransporter().sendMail({
        from: getMailFrom(),
        to: o.candidate_email,
        subject: `Offer of employment: ${o.designation} at ${company}`,
        html: `<p>Dear ${escapeHtml(o.candidate_name)},</p><p>We are delighted to offer you the position of <strong>${escapeHtml(o.designation)}</strong> at ${escapeHtml(company)}.</p>
               <p>Please read your offer letter and accept or decline it here:<br><a href="${escapeHtml(link)}">${escapeHtml(link)}</a></p>
               ${o.valid_until ? `<p>The offer is valid until ${escapeHtml(o.valid_until)}.</p>` : ''}`,
      });
      emailed = true;
    } catch (err: any) {
      emailNote = `E-mail failed: ${err.message}`;
    }
  }
  res.json({ success: true, data: { link, token, emailed, emailNote } });
});

jobOfferRouter.post('/:id/withdraw', requireRole(['admin', 'employer']), async (req: AuthRequest, res) => {
  const o = await loadOffer(req, req.params.id);
  if (!o) return bad(res, 'Offer not found.', 404);
  if (!['DRAFT', 'SENT'].includes(o.status)) return bad(res, `This offer is already ${o.status.toLowerCase()}.`);
  await pool.query(`UPDATE job_offers SET status = 'WITHDRAWN' WHERE id = ?`, [o.id]);
  res.json({ success: true });
});

jobOfferRouter.get('/:id/prefill', async (req: AuthRequest, res) => {
  const o = await loadOffer(req, req.params.id);
  if (!o) return bad(res, 'Offer not found.', 404);
  if (o.status !== 'ACCEPTED') return bad(res, 'Only an accepted offer can be turned into an employee.');
  res.json({
    success: true,
    data: {
      fullName: o.candidate_name, email: o.candidate_email || '', phone: o.candidate_phone || '', designation: o.designation,
      departmentName: o.department || '', joiningDate: o.joining_date, salary: Math.round(Number(o.annual_ctc) / 12), branchName: o.location || '',
    },
  });
});

jobOfferRouter.post('/:id/converted', requireRole(['admin', 'employer']), async (req: AuthRequest, res) => {
  const o = await loadOffer(req, req.params.id);
  if (!o) return bad(res, 'Offer not found.', 404);
  if (o.status !== 'ACCEPTED') return bad(res, 'Only an accepted offer can be linked to an employee.');
  const code = String(req.body?.employeeCode || '').trim();
  const [u]: any = await pool.query('SELECT employee_id FROM users WHERE employee_id = ? AND company_id <=> ? LIMIT 1', [code, o.company_id]);
  if (!u.length) return bad(res, 'Employee not found in your company.', 404);
  await pool.query(`UPDATE job_offers SET status = 'JOINED', employee_code = ? WHERE id = ?`, [code, o.id]);
  res.json({ success: true });
});

/* ======================= Candidate (public) routes ======================= */

export const publicOfferRouter = Router();
const TOKEN = /^[a-f0-9]{48}$/;

async function offerByToken(token: string) {
  if (!TOKEN.test(token)) return null;
  await ensureSchema();
  const [r]: any = await pool.query('SELECT * FROM job_offers WHERE response_token = ? LIMIT 1', [token]);
  return r[0] || null;
}

publicOfferRouter.get('/:token', async (req, res) => {
  const o = await offerByToken(req.params.token);
  if (!o || ['DRAFT', 'WITHDRAWN'].includes(o.status)) return bad(res, 'This offer link is not valid.', 404);
  const rendered = await renderRecordPage('JOB_OFFER', o.id);
  const [c]: any = await pool.query('SELECT name, logo_url, logo_path FROM companies WHERE id <=> ? LIMIT 1', [o.company_id]);
  const state = offerOpen(o);
  res.json({
    success: true,
    data: {
      candidateName: o.candidate_name, designation: o.designation, joiningDate: o.joining_date, validUntil: o.valid_until,
      status: o.status, canRespond: state.open, closedReason: state.reason || null, respondedAt: o.responded_at,
      company: { name: c[0]?.name || '', logo: c[0]?.logo_url || c[0]?.logo_path || null },
      letterHtml: rendered?.page || '',
    },
  });
});

publicOfferRouter.post('/:token/respond', async (req, res) => {
  const o = await offerByToken(req.params.token);
  if (!o || ['DRAFT', 'WITHDRAWN'].includes(o.status)) return bad(res, 'This offer link is not valid.', 404);
  const state = offerOpen(o);
  if (!state.open) return bad(res, state.reason || 'This offer can no longer be answered.');
  const decision = String(req.body?.decision || '');
  if (decision !== 'accept' && decision !== 'decline') return bad(res, 'Choose accept or decline.');
  const reason = decision === 'decline' ? String(req.body?.reason || '').trim().slice(0, 500) || null : null;
  const [r]: any = await pool.query(
    `UPDATE job_offers SET status = ?, responded_at = NOW(), decline_reason = ? WHERE id = ? AND status = 'SENT'`,
    [decision === 'accept' ? 'ACCEPTED' : 'DECLINED', reason, o.id]
  );
  if (!r.affectedRows) return bad(res, 'This offer was already answered.');
  res.json({ success: true, data: { status: decision === 'accept' ? 'ACCEPTED' : 'DECLINED' } });
});
