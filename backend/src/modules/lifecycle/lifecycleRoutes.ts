/**
 * /api/v1/lifecycle — expense claims, employee advances, onboarding / separation.
 *
 * Expenses
 *   GET|POST /expense-types, PUT /expense-types/:id           (admin edits)
 *   GET|POST /expense-claims, PATCH /expense-claims/:id        (employee claims, HR approves / sanctions)
 *     approval -> approved reimbursement (paid tax-free by payroll); an advance is settled first
 *   GET|POST /advances, PATCH /advances/:id {action: approve|reject|paid|recover}
 *     recover -> outstanding advance recovered as an Additional Salary deduction next month
 * Lifecycle
 *   GET /templates/:kind, PUT /templates/:kind                 (ONBOARDING | SEPARATION activities)
 *   GET|POST /processes, PATCH /processes/:id {action: accept|reject|cancel}
 *   PATCH /tasks/:id {status, notes}
 *   POST /resignations                                         (employee resigns -> HR accepts)
 *   GET /exit-interview/questions, POST /processes/:id/exit-interview
 */
import { Router, Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { pool } from '../../database/index.js';
import { AuthRequest, requireRole } from '../../middleware/authMiddleware.js';
import { getTenantId } from '../../middleware/tenantMiddleware.js';
import { isHr, requireHr } from '../../security/accessControl.js';
import { parseDateOnly } from '../leave/leaveDays.js';
import { createAdditionalSalary, nextPayrollMonth } from '../payroll/additionalSalary.js';
import {
  DEFAULT_TEMPLATES,
  EXIT_QUESTIONS,
  ExpenseType,
  LifecycleKind,
  buildTasks,
  noticeShortfall,
  progress,
  sanctionTotal,
  sanitiseActivities,
  sanitiseExitInterview,
  settleAgainstAdvance,
  validateClaimLines,
} from './lifecycleRules.js';

export const lifecycleRouter = Router();
const today = () => new Date().toISOString().slice(0, 10);
const bad = (res: Response, msg: string, status = 400) => res.status(status).json({ success: false, error: { code: 'VALIDATION_ERROR', message: msg } });

let ready: Promise<void> | null = null;
function ensureSchema(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      const stmts = [
        `CREATE TABLE IF NOT EXISTS expense_types (
          id VARCHAR(36) PRIMARY KEY, company_id VARCHAR(36) NULL, name VARCHAR(80) NOT NULL,
          max_per_claim DECIMAL(12,2) NOT NULL DEFAULT 0, requires_receipt TINYINT(1) NOT NULL DEFAULT 0,
          is_active TINYINT(1) NOT NULL DEFAULT 1, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          UNIQUE KEY uq_expense_type (company_id, name)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
        `CREATE TABLE IF NOT EXISTS employee_advances (
          id VARCHAR(36) PRIMARY KEY, company_id VARCHAR(36) NULL, user_id VARCHAR(36) NOT NULL, purpose VARCHAR(255) NOT NULL,
          amount DECIMAL(12,2) NOT NULL, status VARCHAR(12) NOT NULL DEFAULT 'PENDING', paid_amount DECIMAL(12,2) NOT NULL DEFAULT 0,
          settled_amount DECIMAL(12,2) NOT NULL DEFAULT 0, recovered_amount DECIMAL(12,2) NOT NULL DEFAULT 0,
          reviewed_by VARCHAR(36) NULL, reviewed_at DATETIME NULL, review_note VARCHAR(255) NULL,
          created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY idx_adv_company (company_id, status)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
        `CREATE TABLE IF NOT EXISTS expense_claims (
          id VARCHAR(36) PRIMARY KEY, company_id VARCHAR(36) NULL, user_id VARCHAR(36) NOT NULL, title VARCHAR(150) NOT NULL,
          total_claimed DECIMAL(12,2) NOT NULL, total_sanctioned DECIMAL(12,2) NULL, advance_id VARCHAR(36) NULL,
          advance_adjusted DECIMAL(12,2) NOT NULL DEFAULT 0, payable DECIMAL(12,2) NULL, reimbursement_id VARCHAR(36) NULL,
          status VARCHAR(12) NOT NULL DEFAULT 'PENDING', reviewed_by VARCHAR(36) NULL, reviewed_at DATETIME NULL,
          review_note VARCHAR(255) NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          KEY idx_ec_company (company_id, status)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
        `CREATE TABLE IF NOT EXISTS expense_claim_lines (
          id VARCHAR(36) PRIMARY KEY, claim_id VARCHAR(36) NOT NULL, line_no INT NOT NULL DEFAULT 0, expense_type VARCHAR(80) NOT NULL, expense_date VARCHAR(10) NOT NULL,
          description VARCHAR(255) NULL, amount DECIMAL(12,2) NOT NULL, sanctioned_amount DECIMAL(12,2) NULL, receipt_url VARCHAR(500) NULL,
          KEY idx_ecl_claim (claim_id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
        `CREATE TABLE IF NOT EXISTS lifecycle_templates (
          id VARCHAR(36) PRIMARY KEY, company_id VARCHAR(36) NULL, kind VARCHAR(12) NOT NULL, activities TEXT NOT NULL,
          updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
          UNIQUE KEY uq_lifecycle_template (company_id, kind)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
        `CREATE TABLE IF NOT EXISTS lifecycle_processes (
          id VARCHAR(36) PRIMARY KEY, company_id VARCHAR(36) NULL, user_id VARCHAR(36) NOT NULL, kind VARCHAR(12) NOT NULL,
          anchor_date VARCHAR(10) NOT NULL, status VARCHAR(20) NOT NULL DEFAULT 'OPEN', resignation_date VARCHAR(10) NULL,
          reason TEXT NULL, exit_interview TEXT NULL, exit_interview_at DATETIME NULL, review_note VARCHAR(255) NULL,
          created_by VARCHAR(36) NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          KEY idx_lp_company (company_id, kind, status)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
        `CREATE TABLE IF NOT EXISTS lifecycle_tasks (
          id VARCHAR(36) PRIMARY KEY, process_id VARCHAR(36) NOT NULL, title VARCHAR(200) NOT NULL, owner_role VARCHAR(12) NOT NULL,
          due_date VARCHAR(10) NOT NULL, status VARCHAR(10) NOT NULL DEFAULT 'PENDING', notes VARCHAR(255) NULL,
          done_by VARCHAR(36) NULL, done_at DATETIME NULL, KEY idx_lt_process (process_id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      ];
      for (const s of stmts) await pool.query(s);
      try {
        await pool.query('ALTER TABLE expense_claim_lines ADD COLUMN line_no INT NOT NULL DEFAULT 0');
      } catch (err: any) {
        if (err?.errno !== 1060) throw err;
      }
    })().catch((e) => {
      ready = null;
      throw e;
    });
  }
  return ready;
}

lifecycleRouter.use(async (_req, _res, next) => {
  try {
    await ensureSchema();
    next();
  } catch (err) {
    next(err);
  }
});

async function companyOf(req: AuthRequest): Promise<string | null> {
  if (isHr(req)) return getTenantId(req as any);
  const [r]: any = await pool.query('SELECT company_id FROM users WHERE id = ?', [req.user!.id]);
  return r[0]?.company_id ?? null;
}

async function companyUser(req: AuthRequest, idOrCode: string): Promise<{ id: string; fullName: string } | null> {
  const [r]: any = await pool.query('SELECT id, full_name AS fullName FROM users WHERE (id = ? OR employee_id = ?) AND company_id <=> ? LIMIT 1', [idOrCode, idOrCode, getTenantId(req as any)]);
  return r[0] || null;
}

/* =============================== Expense types =============================== */

const DEFAULT_EXPENSE_TYPES: [string, number, boolean][] = [
  ['Travel (train / bus / flight)', 0, true],
  ['Local Conveyance', 2000, false],
  ['Food & Meals', 1500, false],
  ['Accommodation', 0, true],
  ['Mobile & Internet', 1000, false],
  ['Client Entertainment', 0, true],
  ['Office Supplies', 0, true],
  ['Other', 0, true],
];

async function expenseTypes(companyId: string | null): Promise<(ExpenseType & { id: string })[]> {
  const [rows]: any = await pool.query('SELECT * FROM expense_types WHERE company_id <=> ? ORDER BY name', [companyId]);
  if (!rows.length) {
    for (const [name, max, receipt] of DEFAULT_EXPENSE_TYPES) {
      await pool.query('INSERT IGNORE INTO expense_types (id, company_id, name, max_per_claim, requires_receipt) VALUES (?, ?, ?, ?, ?)', [uuidv4(), companyId, name, max, receipt ? 1 : 0]);
    }
    return expenseTypes(companyId);
  }
  return rows.map((r: any) => ({ id: r.id, name: r.name, maxPerClaim: Number(r.max_per_claim), requiresReceipt: !!r.requires_receipt, isActive: !!r.is_active }));
}

lifecycleRouter.get('/expense-types', async (req: AuthRequest, res) => {
  res.json({ success: true, data: await expenseTypes(await companyOf(req)) });
});

async function saveExpenseType(req: AuthRequest, res: Response, id?: string) {
  const name = String(req.body?.name || '').trim();
  const max = Number(req.body?.maxPerClaim || 0);
  if (!name || name.length > 80) return bad(res, 'Give the expense type a name.');
  if (!Number.isFinite(max) || max < 0) return bad(res, 'Limit must be zero (no limit) or more.');
  const companyId = getTenantId(req as any);
  try {
    if (id) {
      const [r]: any = await pool.query('UPDATE expense_types SET name = ?, max_per_claim = ?, requires_receipt = ?, is_active = ? WHERE id = ? AND company_id <=> ?', [
        name, max, req.body?.requiresReceipt ? 1 : 0, req.body?.isActive === false ? 0 : 1, id, companyId,
      ]);
      if (!r.affectedRows) return bad(res, 'Expense type not found.', 404);
    } else {
      await pool.query('INSERT INTO expense_types (id, company_id, name, max_per_claim, requires_receipt) VALUES (?, ?, ?, ?, ?)', [uuidv4(), companyId, name, max, req.body?.requiresReceipt ? 1 : 0]);
    }
  } catch (err: any) {
    if (err?.errno === 1062) return bad(res, `"${name}" already exists.`);
    throw err;
  }
  res.json({ success: true, data: await expenseTypes(companyId) });
}
lifecycleRouter.post('/expense-types', requireRole(['admin']), (req: AuthRequest, res) => saveExpenseType(req, res));
lifecycleRouter.put('/expense-types/:id', requireRole(['admin']), (req: AuthRequest, res) => saveExpenseType(req, res, req.params.id));

/* =============================== Advances =============================== */

const outstanding = (a: any) => Math.max(0, Number(a.paid_amount) - Number(a.settled_amount) - Number(a.recovered_amount));

lifecycleRouter.get('/advances', async (req: AuthRequest, res) => {
  const hr = isHr(req) && req.query.scope !== 'mine';
  const [rows]: any = await pool.query(
    `SELECT a.*, u.full_name AS employeeName, u.employee_id AS employeeCode FROM employee_advances a JOIN users u ON u.id = a.user_id
     WHERE ${hr ? 'a.company_id <=> ?' : 'a.user_id = ?'} ORDER BY a.created_at DESC LIMIT 300`,
    [hr ? getTenantId(req as any) : req.user!.id]
  );
  res.json({
    success: true,
    data: rows.map((a: any) => ({
      id: a.id, userId: a.user_id, employeeName: a.employeeName, employeeCode: a.employeeCode, purpose: a.purpose,
      amount: Number(a.amount), paidAmount: Number(a.paid_amount), settledAmount: Number(a.settled_amount),
      recoveredAmount: Number(a.recovered_amount), outstanding: outstanding(a), status: a.status, reviewNote: a.review_note, createdAt: a.created_at,
    })),
  });
});

lifecycleRouter.post('/advances', async (req: AuthRequest, res) => {
  const purpose = String(req.body?.purpose || '').trim();
  const amount = Number(req.body?.amount);
  if (!purpose) return bad(res, 'What is the advance for?');
  if (!Number.isFinite(amount) || amount <= 0 || amount > 10000000) return bad(res, 'Amount must be a positive number.');
  const id = uuidv4();
  await pool.query('INSERT INTO employee_advances (id, company_id, user_id, purpose, amount) VALUES (?, ?, ?, ?, ?)', [id, await companyOf(req), req.user!.id, purpose.slice(0, 255), Math.round(amount * 100) / 100]);
  res.status(201).json({ success: true, data: { id } });
});

lifecycleRouter.patch('/advances/:id', requireHr, async (req: AuthRequest, res) => {
  const companyId = getTenantId(req as any);
  const [rows]: any = await pool.query('SELECT * FROM employee_advances WHERE id = ? AND company_id <=> ?', [req.params.id, companyId]);
  const a = rows[0];
  if (!a) return bad(res, 'Advance not found.', 404);
  if (a.user_id === req.user!.id) return bad(res, 'You cannot act on your own advance.', 403);
  const action = String(req.body?.action || '');
  const note = String(req.body?.note || '').slice(0, 255) || null;
  if (action === 'approve' || action === 'reject') {
    if (a.status !== 'PENDING') return bad(res, `This advance is already ${a.status.toLowerCase()}.`);
    await pool.query('UPDATE employee_advances SET status = ?, reviewed_by = ?, reviewed_at = NOW(), review_note = ? WHERE id = ?', [action === 'approve' ? 'APPROVED' : 'REJECTED', req.user!.id, note, a.id]);
  } else if (action === 'paid') {
    if (a.status !== 'APPROVED') return bad(res, 'Only an approved advance can be marked as paid.');
    await pool.query(`UPDATE employee_advances SET status = 'PAID', paid_amount = amount WHERE id = ?`, [a.id]);
  } else if (action === 'recover') {
    const due = outstanding(a);
    if (a.status !== 'PAID' || due <= 0) return bad(res, 'Nothing is outstanding on this advance.');
    const month = nextPayrollMonth();
    await createAdditionalSalary(companyId, {
      employeeId: a.user_id, component: 'Advance Recovery', type: 'DEDUCTION', amount: due, payrollMonth: month,
      remarks: `Unsettled advance: ${a.purpose}`.slice(0, 255), source: 'ADVANCE_RECOVERY', referenceId: a.id,
    }, req.user!.id);
    await pool.query(`UPDATE employee_advances SET recovered_amount = recovered_amount + ?, status = 'SETTLED' WHERE id = ?`, [due, a.id]);
    return res.json({ success: true, data: { recovered: due, payrollMonth: month } });
  } else {
    return bad(res, 'Unknown action.');
  }
  res.json({ success: true });
});

/* =============================== Expense claims =============================== */

lifecycleRouter.get('/expense-claims', async (req: AuthRequest, res) => {
  const hr = isHr(req) && req.query.scope !== 'mine';
  const [claims]: any = await pool.query(
    `SELECT c.*, u.full_name AS employeeName, u.employee_id AS employeeCode, r.status AS reimbursementStatus
     FROM expense_claims c JOIN users u ON u.id = c.user_id LEFT JOIN reimbursements r ON r.id = c.reimbursement_id
     WHERE ${hr ? 'c.company_id <=> ?' : 'c.user_id = ?'} ORDER BY c.created_at DESC LIMIT 300`,
    [hr ? getTenantId(req as any) : req.user!.id]
  );
  const ids = claims.map((c: any) => c.id);
  const lines = new Map<string, any[]>();
  if (ids.length) {
    const [ls]: any = await pool.query(`SELECT * FROM expense_claim_lines WHERE claim_id IN (${ids.map(() => '?').join(',')}) ORDER BY claim_id, line_no`, ids);
    for (const l of ls) {
      if (!lines.has(l.claim_id)) lines.set(l.claim_id, []);
      lines.get(l.claim_id)!.push({
        id: l.id, expenseType: l.expense_type, expenseDate: l.expense_date, description: l.description,
        amount: Number(l.amount), sanctionedAmount: l.sanctioned_amount === null ? null : Number(l.sanctioned_amount), receiptUrl: l.receipt_url,
      });
    }
  }
  res.json({
    success: true,
    data: claims.map((c: any) => ({
      id: c.id, userId: c.user_id, employeeName: c.employeeName, employeeCode: c.employeeCode, title: c.title,
      totalClaimed: Number(c.total_claimed), totalSanctioned: c.total_sanctioned === null ? null : Number(c.total_sanctioned),
      advanceAdjusted: Number(c.advance_adjusted), payable: c.payable === null ? null : Number(c.payable),
      status: c.status === 'APPROVED' && String(c.reimbursementStatus || '').toUpperCase() === 'PAID' ? 'PAID' : c.status,
      reviewNote: c.review_note, createdAt: c.created_at, lines: lines.get(c.id) || [],
    })),
  });
});

lifecycleRouter.post('/expense-claims', async (req: AuthRequest, res) => {
  try {
    const title = String(req.body?.title || '').trim();
    if (!title) return bad(res, 'Give the claim a title, e.g. "Mumbai client visit".');
    const companyId = await companyOf(req);
    const { lines, total } = validateClaimLines(req.body?.lines, await expenseTypes(companyId), today());
    let advanceId: string | null = null;
    if (req.body?.advanceId) {
      const [a]: any = await pool.query(`SELECT * FROM employee_advances WHERE id = ? AND user_id = ? AND status = 'PAID'`, [req.body.advanceId, req.user!.id]);
      if (!a.length || outstanding(a[0]) <= 0) return bad(res, 'That advance has nothing left to settle.');
      advanceId = a[0].id;
    }
    const id = uuidv4();
    await pool.query('INSERT INTO expense_claims (id, company_id, user_id, title, total_claimed, advance_id) VALUES (?, ?, ?, ?, ?, ?)', [id, companyId, req.user!.id, title.slice(0, 150), total, advanceId]);
    for (const [i, l] of lines.entries()) {
      await pool.query('INSERT INTO expense_claim_lines (id, claim_id, line_no, expense_type, expense_date, description, amount, receipt_url) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [
        uuidv4(), id, i + 1, l.expenseType, l.expenseDate, l.description || null, l.amount, l.receiptUrl || null,
      ]);
    }
    res.status(201).json({ success: true, data: { id, total } });
  } catch (err: any) {
    bad(res, err.message);
  }
});

lifecycleRouter.patch('/expense-claims/:id', requireHr, async (req: AuthRequest, res) => {
  try {
    const companyId = getTenantId(req as any);
    const [rows]: any = await pool.query('SELECT * FROM expense_claims WHERE id = ? AND company_id <=> ?', [req.params.id, companyId]);
    const c = rows[0];
    if (!c) return bad(res, 'Claim not found.', 404);
    if (c.status !== 'PENDING') return bad(res, `This claim is already ${c.status.toLowerCase()}.`);
    if (c.user_id === req.user!.id) return bad(res, 'You cannot approve your own claim.', 403);
    const note = String(req.body?.note || '').slice(0, 255) || null;
    if (req.body?.action !== 'approve') {
      await pool.query(`UPDATE expense_claims SET status = 'REJECTED', reviewed_by = ?, reviewed_at = NOW(), review_note = ? WHERE id = ?`, [req.user!.id, note, c.id]);
      return res.json({ success: true });
    }
    const [lines]: any = await pool.query('SELECT id, amount FROM expense_claim_lines WHERE claim_id = ? ORDER BY line_no', [c.id]);
    const sanctionedInput: any[] = Array.isArray(req.body?.sanctioned) ? req.body.sanctioned : [];
    const { perLine, total } = sanctionTotal(lines.map((l: any) => Number(l.amount)), sanctionedInput);
    let adjusted = 0;
    let payable = total;
    if (c.advance_id) {
      const [a]: any = await pool.query('SELECT * FROM employee_advances WHERE id = ?', [c.advance_id]);
      if (a[0]) {
        ({ adjusted, payable } = settleAgainstAdvance(total, outstanding(a[0])));
        // MySQL applies SET left to right: status sees the new settled_amount
        await pool.query(`UPDATE employee_advances SET settled_amount = settled_amount + ?, status = IF(paid_amount - settled_amount - recovered_amount <= 0, 'SETTLED', status) WHERE id = ?`, [adjusted, a[0].id]);
      }
    }
    for (let i = 0; i < lines.length; i++) await pool.query('UPDATE expense_claim_lines SET sanctioned_amount = ? WHERE id = ?', [perLine[i], lines[i].id]);
    let reimbursementId: string | null = null;
    if (payable > 0) {
      reimbursementId = uuidv4();
      // Paid with the next payroll as a tax-free reimbursement
      await pool.query(
        `INSERT INTO reimbursements (id, company_id, employee_id, category, amount, claim_date, description, status, approved_by) VALUES (?, ?, ?, ?, ?, ?, ?, 'APPROVED', ?)`,
        [reimbursementId, companyId, c.user_id, `Expense claim: ${c.title}`.slice(0, 100), payable, today(), `Expense claim ${c.id}`, req.user!.id]
      );
    }
    await pool.query(
      `UPDATE expense_claims SET status = ?, total_sanctioned = ?, advance_adjusted = ?, payable = ?, reimbursement_id = ?, reviewed_by = ?, reviewed_at = NOW(), review_note = ? WHERE id = ?`,
      [payable > 0 ? 'APPROVED' : 'SETTLED', total, adjusted, payable, reimbursementId, req.user!.id, note, c.id]
    );
    res.json({ success: true, data: { sanctioned: total, advanceAdjusted: adjusted, payable } });
  } catch (err: any) {
    bad(res, err.message);
  }
});

/* =============================== Lifecycle =============================== */

async function template(companyId: string | null, kind: LifecycleKind) {
  const [rows]: any = await pool.query('SELECT activities FROM lifecycle_templates WHERE company_id <=> ? AND kind = ?', [companyId, kind]);
  if (rows.length) {
    try {
      return JSON.parse(rows[0].activities);
    } catch {
      /* fall through to default */
    }
  }
  return DEFAULT_TEMPLATES[kind];
}

const kindOf = (v: any): LifecycleKind | null => {
  const k = String(v || '').toUpperCase();
  return k === 'ONBOARDING' || k === 'SEPARATION' ? k : null;
};

lifecycleRouter.get('/templates/:kind', requireHr, async (req: AuthRequest, res) => {
  const kind = kindOf(req.params.kind);
  if (!kind) return bad(res, 'Kind must be onboarding or separation.');
  res.json({ success: true, data: await template(getTenantId(req as any), kind) });
});

lifecycleRouter.put('/templates/:kind', requireRole(['admin']), async (req: AuthRequest, res) => {
  try {
    const kind = kindOf(req.params.kind);
    if (!kind) return bad(res, 'Kind must be onboarding or separation.');
    const activities = sanitiseActivities(req.body?.activities);
    await pool.query(
      `INSERT INTO lifecycle_templates (id, company_id, kind, activities) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE activities = VALUES(activities)`,
      [uuidv4(), getTenantId(req as any), kind, JSON.stringify(activities)]
    );
    res.json({ success: true, data: activities });
  } catch (err: any) {
    bad(res, err.message);
  }
});

async function createTasks(processId: string, companyId: string | null, kind: LifecycleKind, anchorDate: string) {
  for (const t of buildTasks(await template(companyId, kind), anchorDate)) {
    await pool.query('INSERT INTO lifecycle_tasks (id, process_id, title, owner_role, due_date) VALUES (?, ?, ?, ?, ?)', [uuidv4(), processId, t.title, t.ownerRole, t.dueDate]);
  }
}

/** Separation accepted: record resignation and last working date on the profile (payroll pro-rates the final month). */
async function applySeparationToProfile(userId: string, resignationDate: string | null, lastWorkingDate: string) {
  await pool.query('UPDATE employee_profiles SET resignation_date = COALESCE(?, resignation_date), last_working_date = ? WHERE user_id = ?', [resignationDate, lastWorkingDate, userId]);
}

lifecycleRouter.get('/processes', async (req: AuthRequest, res) => {
  const hr = isHr(req) && req.query.scope !== 'mine';
  const kind = kindOf(req.query.kind);
  const params: any[] = [hr ? getTenantId(req as any) : req.user!.id];
  let where = hr ? 'p.company_id <=> ?' : 'p.user_id = ?';
  if (kind) {
    where += ' AND p.kind = ?';
    params.push(kind);
  }
  const [rows]: any = await pool.query(
    `SELECT p.*, u.full_name AS employeeName, u.employee_id AS employeeCode, ep.department_name AS department, ep.designation
     FROM lifecycle_processes p JOIN users u ON u.id = p.user_id LEFT JOIN employee_profiles ep ON ep.user_id = p.user_id
     WHERE ${where} ORDER BY FIELD(p.status, 'PENDING_APPROVAL', 'OPEN', 'COMPLETED', 'REJECTED', 'CANCELLED'), p.anchor_date LIMIT 300`,
    params
  );
  const ids = rows.map((r: any) => r.id);
  const tasks = new Map<string, any[]>();
  if (ids.length) {
    const [ts]: any = await pool.query(`SELECT * FROM lifecycle_tasks WHERE process_id IN (${ids.map(() => '?').join(',')}) ORDER BY due_date`, ids);
    for (const t of ts) {
      if (!tasks.has(t.process_id)) tasks.set(t.process_id, []);
      tasks.get(t.process_id)!.push({ id: t.id, title: t.title, ownerRole: t.owner_role, dueDate: t.due_date, status: t.status, notes: t.notes, doneAt: t.done_at });
    }
  }
  res.json({
    success: true,
    data: rows.map((p: any) => {
      const t = tasks.get(p.id) || [];
      let exitInterview: any = null;
      try {
        exitInterview = p.exit_interview ? JSON.parse(p.exit_interview) : null;
      } catch {
        exitInterview = null;
      }
      return {
        id: p.id, userId: p.user_id, employeeName: p.employeeName, employeeCode: p.employeeCode, department: p.department, designation: p.designation,
        kind: p.kind, anchorDate: p.anchor_date, status: p.status, resignationDate: p.resignation_date, reason: p.reason,
        exitInterview, exitInterviewAt: p.exit_interview_at, reviewNote: p.review_note, createdAt: p.created_at, tasks: t, progress: progress(t),
      };
    }),
  });
});

lifecycleRouter.post('/processes', requireHr, async (req: AuthRequest, res) => {
  const kind = kindOf(req.body?.kind);
  const anchorDate = parseDateOnly(req.body?.anchorDate);
  if (!kind) return bad(res, 'Choose onboarding or separation.');
  if (!anchorDate) return bad(res, kind === 'ONBOARDING' ? 'Enter the joining date.' : 'Enter the last working day.');
  const emp = await companyUser(req, String(req.body?.userId || ''));
  if (!emp) return bad(res, 'Employee not found in your company.', 404);
  const [open]: any = await pool.query(`SELECT id FROM lifecycle_processes WHERE user_id = ? AND kind = ? AND status IN ('OPEN', 'PENDING_APPROVAL') LIMIT 1`, [emp.id, kind]);
  if (open.length) return bad(res, `${emp.fullName} already has an open ${kind.toLowerCase()}.`);
  const companyId = getTenantId(req as any);
  const id = uuidv4();
  const resignationDate = kind === 'SEPARATION' ? parseDateOnly(req.body?.resignationDate) : null;
  await pool.query('INSERT INTO lifecycle_processes (id, company_id, user_id, kind, anchor_date, resignation_date, reason, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [
    id, companyId, emp.id, kind, anchorDate, resignationDate, String(req.body?.reason || '').slice(0, 2000) || null, req.user!.id,
  ]);
  await createTasks(id, companyId, kind, anchorDate);
  if (kind === 'SEPARATION') await applySeparationToProfile(emp.id, resignationDate, anchorDate);
  res.status(201).json({ success: true, data: { id } });
});

/** Employee resigns: HR then accepts (with the final last working day) or rejects. */
lifecycleRouter.post('/resignations', async (req: AuthRequest, res) => {
  const lastWorkingDate = parseDateOnly(req.body?.lastWorkingDate);
  const reason = String(req.body?.reason || '').trim();
  if (!lastWorkingDate || lastWorkingDate < today()) return bad(res, 'Choose your proposed last working day (today or later).');
  if (!reason) return bad(res, 'Please add a short reason.');
  const [open]: any = await pool.query(`SELECT id FROM lifecycle_processes WHERE user_id = ? AND kind = 'SEPARATION' AND status IN ('OPEN', 'PENDING_APPROVAL') LIMIT 1`, [req.user!.id]);
  if (open.length) return bad(res, 'You already have a resignation in progress.');
  const id = uuidv4();
  await pool.query(`INSERT INTO lifecycle_processes (id, company_id, user_id, kind, anchor_date, status, resignation_date, reason, created_by) VALUES (?, ?, ?, 'SEPARATION', ?, 'PENDING_APPROVAL', ?, ?, ?)`, [
    id, await companyOf(req), req.user!.id, lastWorkingDate, today(), reason.slice(0, 2000), req.user!.id,
  ]);
  res.status(201).json({ success: true, data: { id } });
});

lifecycleRouter.patch('/processes/:id', requireHr, async (req: AuthRequest, res) => {
  const companyId = getTenantId(req as any);
  const [rows]: any = await pool.query('SELECT * FROM lifecycle_processes WHERE id = ? AND company_id <=> ?', [req.params.id, companyId]);
  const p = rows[0];
  if (!p) return bad(res, 'Not found.', 404);
  const action = String(req.body?.action || '');
  const note = String(req.body?.note || '').slice(0, 255) || null;
  if (action === 'accept' || action === 'reject') {
    if (p.status !== 'PENDING_APPROVAL') return bad(res, 'Only a resignation waiting for approval can be accepted or rejected.');
    if (p.user_id === req.user!.id) return bad(res, 'You cannot accept your own resignation.', 403);
    if (action === 'reject') {
      await pool.query(`UPDATE lifecycle_processes SET status = 'REJECTED', review_note = ? WHERE id = ?`, [note, p.id]);
      return res.json({ success: true });
    }
    const lwd = parseDateOnly(req.body?.lastWorkingDate) || p.anchor_date;
    await pool.query(`UPDATE lifecycle_processes SET status = 'OPEN', anchor_date = ?, review_note = ? WHERE id = ?`, [lwd, note, p.id]);
    await createTasks(p.id, companyId, 'SEPARATION', lwd);
    // Accepting is itself the first activity
    await pool.query(`UPDATE lifecycle_tasks SET status = 'DONE', done_by = ?, done_at = NOW() WHERE process_id = ? AND title LIKE 'Accept resignation%'`, [req.user!.id, p.id]);
    await applySeparationToProfile(p.user_id, p.resignation_date, lwd);
    const noticeDays = Number(req.body?.noticeDays ?? 30);
    return res.json({ success: true, data: { lastWorkingDate: lwd, noticeShortfallDays: p.resignation_date ? noticeShortfall(p.resignation_date, lwd, noticeDays) : 0 } });
  }
  if (action === 'cancel') {
    if (!['OPEN', 'PENDING_APPROVAL'].includes(p.status)) return bad(res, 'Already closed.');
    await pool.query(`UPDATE lifecycle_processes SET status = 'CANCELLED', review_note = ? WHERE id = ?`, [note, p.id]);
    if (p.kind === 'SEPARATION') await pool.query('UPDATE employee_profiles SET last_working_date = NULL, resignation_date = NULL WHERE user_id = ? AND last_working_date = ?', [p.user_id, p.anchor_date]);
    return res.json({ success: true });
  }
  bad(res, 'Unknown action.');
});

lifecycleRouter.patch('/tasks/:id', async (req: AuthRequest, res) => {
  const [rows]: any = await pool.query(
    'SELECT t.*, p.user_id, p.company_id, p.id AS pid FROM lifecycle_tasks t JOIN lifecycle_processes p ON p.id = t.process_id WHERE t.id = ?',
    [req.params.id]
  );
  const t = rows[0];
  if (!t) return bad(res, 'Task not found.', 404);
  const hr = isHr(req) && t.company_id === getTenantId(req as any);
  const ownEmployeeTask = t.user_id === req.user!.id && t.owner_role === 'EMPLOYEE';
  if (!hr && !ownEmployeeTask) return bad(res, 'You cannot update this task.', 403);
  const status = String(req.body?.status || '').toUpperCase();
  if (!['PENDING', 'DONE', 'SKIPPED'].includes(status)) return bad(res, 'Status must be pending, done or skipped.');
  await pool.query('UPDATE lifecycle_tasks SET status = ?, notes = COALESCE(?, notes), done_by = ?, done_at = IF(? = \'PENDING\', NULL, NOW()) WHERE id = ?', [
    status, req.body?.notes ? String(req.body.notes).slice(0, 255) : null, status === 'PENDING' ? null : req.user!.id, status, t.id,
  ]);
  const [all]: any = await pool.query('SELECT status FROM lifecycle_tasks WHERE process_id = ?', [t.pid]);
  const pr = progress(all);
  await pool.query(`UPDATE lifecycle_processes SET status = ? WHERE id = ? AND status IN ('OPEN', 'COMPLETED')`, [pr.percent === 100 ? 'COMPLETED' : 'OPEN', t.pid]);
  res.json({ success: true, data: pr });
});

lifecycleRouter.get('/exit-interview/questions', (_req, res) => {
  res.json({ success: true, data: EXIT_QUESTIONS });
});

lifecycleRouter.post('/processes/:id/exit-interview', async (req: AuthRequest, res) => {
  try {
    const [rows]: any = await pool.query(`SELECT * FROM lifecycle_processes WHERE id = ? AND kind = 'SEPARATION'`, [req.params.id]);
    const p = rows[0];
    if (!p) return bad(res, 'Separation not found.', 404);
    const allowed = p.user_id === req.user!.id || (isHr(req) && p.company_id === getTenantId(req as any));
    if (!allowed) return bad(res, 'Not allowed.', 403);
    if (p.status !== 'OPEN') return bad(res, 'The exit interview opens once the resignation is accepted.');
    const answers = sanitiseExitInterview(req.body || {});
    await pool.query('UPDATE lifecycle_processes SET exit_interview = ?, exit_interview_at = NOW() WHERE id = ?', [JSON.stringify(answers), p.id]);
    await pool.query(`UPDATE lifecycle_tasks SET status = 'DONE', done_by = ?, done_at = NOW() WHERE process_id = ? AND title LIKE '%xit interview%' AND status = 'PENDING'`, [req.user!.id, p.id]);
    res.json({ success: true });
  } catch (err: any) {
    bad(res, err.message);
  }
});
