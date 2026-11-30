/**
 * Routes for the configurable leave engine, mounted under /api/v1/leave (see ../index.ts).
 *
 *   GET    /types                       leave types + rules (everyone in the company)
 *   POST   /types                       create leave type (admin)
 *   PUT    /types/:code                 update rules (admin)
 *   GET    /my-balances                 balances of every leave type for the signed-in user
 *   GET    /balances-all/:userId        same for one employee (HR)
 *   GET    /allocation-ledger[/:userId] credits/debits of configurable types
 *   POST   /allocation-adjustments      manual credit/debit (HR)
 *   POST   /accrual/run                 allocation + accrual + carry forward + expiry for the company (HR)
 *   GET|POST|DELETE /block-dates        leave block list (HR edits, everyone reads)
 *   GET|POST /compensatory, PATCH /compensatory/:id
 *   GET|POST /encashments,  PATCH /encashments/:id
 */
import { Router, Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { pool } from '../../../database/index.js';
import { AuthRequest, requireRole } from '../../../middleware/authMiddleware.js';
import { getTenantId } from '../../../middleware/tenantMiddleware.js';
import { isHr, requireHr } from '../../../security/accessControl.js';
import { parseDateOnly } from '../leaveDays.js';
import {
  addAdjustment,
  createLeaveType,
  ensureLeaveEngineSchema,
  getBalances,
  ledgerFor,
  listLeaveTypes,
  loadEmployee,
  requestCompensatory,
  requestEncashment,
  reviewCompensatory,
  reviewEncashment,
  runAccrual,
  updateLeaveType,
} from './leaveEngineService.js';

export const leaveEngineRouter = Router();

const fail = (res: Response, err: any, status = 400) =>
  res.status(status).json({ success: false, error: { code: 'LEAVE_RULE', message: err?.message || String(err) } });

/** Company of the request: HR acts within its tenant, employees within their own company. */
async function companyOf(req: AuthRequest): Promise<string | null> {
  if (isHr(req)) return getTenantId(req as any);
  const emp = req.user?.id ? await loadEmployee(req.user.id) : null;
  return emp?.companyId ?? null;
}

/** HR may only act on employees of its own company. */
async function assertSameCompany(req: AuthRequest, userId: string): Promise<string> {
  const emp = await loadEmployee(userId);
  if (!emp) throw Object.assign(new Error('Employee not found.'), { status: 404 });
  if (req.isSuperAdmin && !(req as any).tenantId) return emp.id;
  if (emp.companyId !== getTenantId(req as any)) throw Object.assign(new Error('Employee not found in your company.'), { status: 404 });
  return emp.id;
}

leaveEngineRouter.use(async (_req, _res, next) => {
  try {
    await ensureLeaveEngineSchema();
    next();
  } catch (err) {
    next(err);
  }
});

/* ---------- Leave types ---------- */
leaveEngineRouter.get('/types', async (req: AuthRequest, res) => {
  try {
    const types = await listLeaveTypes(await companyOf(req), isHr(req));
    res.json({ success: true, data: types });
  } catch (err) {
    fail(res, err, 500);
  }
});

leaveEngineRouter.post('/types', requireRole(['admin']), async (req: AuthRequest, res) => {
  try {
    res.status(201).json({ success: true, data: await createLeaveType(getTenantId(req as any), req.body || {}) });
  } catch (err) {
    fail(res, err);
  }
});

leaveEngineRouter.put('/types/:code', requireRole(['admin']), async (req: AuthRequest, res) => {
  try {
    res.json({ success: true, data: await updateLeaveType(getTenantId(req as any), req.params.code, req.body || {}) });
  } catch (err) {
    fail(res, err);
  }
});

/* ---------- Balances & ledger ---------- */
leaveEngineRouter.get('/my-balances', async (req: AuthRequest, res) => {
  try {
    res.json({ success: true, data: await getBalances(req.user!.id) });
  } catch (err) {
    fail(res, err, 500);
  }
});

leaveEngineRouter.get('/balances-all/:userId', requireHr, async (req: AuthRequest, res) => {
  try {
    const id = await assertSameCompany(req, req.params.userId);
    res.json({ success: true, data: await getBalances(id) });
  } catch (err: any) {
    fail(res, err, err.status || 500);
  }
});

leaveEngineRouter.get('/allocation-ledger', async (req: AuthRequest, res) => {
  try {
    res.json({ success: true, data: await ledgerFor(req.user!.id, req.query.leaveType ? String(req.query.leaveType).toUpperCase() : undefined) });
  } catch (err) {
    fail(res, err, 500);
  }
});

leaveEngineRouter.get('/allocation-ledger/:userId', requireHr, async (req: AuthRequest, res) => {
  try {
    const id = await assertSameCompany(req, req.params.userId);
    res.json({ success: true, data: await ledgerFor(id, req.query.leaveType ? String(req.query.leaveType).toUpperCase() : undefined) });
  } catch (err: any) {
    fail(res, err, err.status || 500);
  }
});

leaveEngineRouter.post('/allocation-adjustments', requireHr, async (req: AuthRequest, res) => {
  try {
    const id = await assertSameCompany(req, String(req.body?.userId || ''));
    await addAdjustment(getTenantId(req as any), id, String(req.body?.leaveType || '').toUpperCase(), Number(req.body?.days), String(req.body?.remarks || ''), req.user!.id);
    res.status(201).json({ success: true, data: await getBalances(id) });
  } catch (err: any) {
    fail(res, err, err.status || 400);
  }
});

leaveEngineRouter.post('/accrual/run', requireHr, async (req: AuthRequest, res) => {
  try {
    const asOf = parseDateOnly(req.body?.asOf) || undefined;
    res.json({ success: true, data: await runAccrual(getTenantId(req as any), asOf) });
  } catch (err) {
    fail(res, err, 500);
  }
});

/* ---------- Block dates ---------- */
leaveEngineRouter.get('/block-dates', async (req: AuthRequest, res) => {
  try {
    const [rows]: any = await pool.query(
      `SELECT id, block_date AS date, reason, department_name AS department, leave_type AS leaveType
       FROM leave_block_dates WHERE company_id <=> ? AND block_date >= ? ORDER BY block_date LIMIT 500`,
      [await companyOf(req), String(req.query.from || new Date().toISOString().slice(0, 10))]
    );
    res.json({ success: true, data: rows });
  } catch (err) {
    fail(res, err, 500);
  }
});

leaveEngineRouter.post('/block-dates', requireHr, async (req: AuthRequest, res) => {
  try {
    const from = parseDateOnly(req.body?.date || req.body?.from);
    const to = parseDateOnly(req.body?.to || req.body?.date || req.body?.from);
    const reason = String(req.body?.reason || '').trim();
    if (!from || !to || to < from) return fail(res, new Error('Choose a valid date (or From / To range).'));
    if (!reason) return fail(res, new Error('Give a reason, e.g. "Year-end closing".'));
    const department = String(req.body?.department || '').trim() || null;
    const leaveType = String(req.body?.leaveType || '').trim().toUpperCase() || null;
    const companyId = getTenantId(req as any);
    let added = 0;
    for (let d = from, n = 0; d <= to && n < 366; n++) {
      await pool.query(
        `INSERT INTO leave_block_dates (id, company_id, block_date, reason, department_name, leave_type, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [uuidv4(), companyId, d, reason.slice(0, 255), department, leaveType, req.user!.id]
      );
      added++;
      const next = new Date(`${d}T00:00:00Z`);
      next.setUTCDate(next.getUTCDate() + 1);
      d = next.toISOString().slice(0, 10);
    }
    res.status(201).json({ success: true, data: { added } });
  } catch (err) {
    fail(res, err, 500);
  }
});

leaveEngineRouter.delete('/block-dates/:id', requireHr, async (req: AuthRequest, res) => {
  try {
    const [r]: any = await pool.query('DELETE FROM leave_block_dates WHERE id = ? AND company_id <=> ?', [req.params.id, getTenantId(req as any)]);
    if (!r.affectedRows) return fail(res, new Error('Block date not found.'), 404);
    res.json({ success: true });
  } catch (err) {
    fail(res, err, 500);
  }
});

/* ---------- Compensatory off ---------- */
leaveEngineRouter.get('/compensatory', async (req: AuthRequest, res) => {
  try {
    const hrView = isHr(req) && req.query.scope !== 'mine';
    const [rows]: any = await pool.query(
      `SELECT c.id, c.user_id AS userId, u.full_name AS employeeName, u.employee_id AS employeeCode, c.work_date AS workDate,
              c.half_day AS halfDay, c.reason, c.leave_type AS leaveType, c.status, c.review_note AS reviewNote, c.created_at AS createdAt
       FROM compensatory_leave_requests c JOIN users u ON u.id = c.user_id
       WHERE ${hrView ? 'c.company_id <=> ?' : 'c.user_id = ?'} ORDER BY c.created_at DESC LIMIT 300`,
      [hrView ? getTenantId(req as any) : req.user!.id]
    );
    res.json({ success: true, data: rows.map((r: any) => ({ ...r, halfDay: !!r.halfDay })) });
  } catch (err) {
    fail(res, err, 500);
  }
});

leaveEngineRouter.post('/compensatory', async (req: AuthRequest, res) => {
  try {
    const workDate = parseDateOnly(req.body?.workDate);
    if (!workDate) return fail(res, new Error('Choose the date you worked.'));
    const id = await requestCompensatory(req.user!.id, workDate, !!req.body?.halfDay, String(req.body?.reason || ''));
    res.status(201).json({ success: true, data: { id } });
  } catch (err) {
    fail(res, err);
  }
});

leaveEngineRouter.patch('/compensatory/:id', requireHr, async (req: AuthRequest, res) => {
  try {
    await reviewCompensatory(getTenantId(req as any), req.params.id, req.body?.action === 'approve', req.user!.id, String(req.body?.note || ''));
    res.json({ success: true });
  } catch (err) {
    fail(res, err);
  }
});

/* ---------- Encashment ---------- */
leaveEngineRouter.get('/encashments', async (req: AuthRequest, res) => {
  try {
    const hrView = isHr(req) && req.query.scope !== 'mine';
    const [rows]: any = await pool.query(
      `SELECT e.id, e.user_id AS userId, u.full_name AS employeeName, u.employee_id AS employeeCode, e.leave_type AS leaveType,
              e.days, e.status, e.review_note AS reviewNote, e.payroll_month AS payrollMonth, e.amount, e.created_at AS createdAt
       FROM leave_encashments e JOIN users u ON u.id = e.user_id
       WHERE ${hrView ? 'e.company_id <=> ?' : 'e.user_id = ?'} ORDER BY e.created_at DESC LIMIT 300`,
      [hrView ? getTenantId(req as any) : req.user!.id]
    );
    res.json({ success: true, data: rows.map((r: any) => ({ ...r, days: Number(r.days), amount: r.amount === null ? null : Number(r.amount) })) });
  } catch (err) {
    fail(res, err, 500);
  }
});

leaveEngineRouter.post('/encashments', async (req: AuthRequest, res) => {
  try {
    const id = await requestEncashment(req.user!.id, String(req.body?.leaveType || '').toUpperCase(), Number(req.body?.days));
    res.status(201).json({ success: true, data: { id } });
  } catch (err) {
    fail(res, err);
  }
});

leaveEngineRouter.patch('/encashments/:id', requireHr, async (req: AuthRequest, res) => {
  try {
    await reviewEncashment(getTenantId(req as any), req.params.id, req.body?.action === 'approve', req.user!.id, String(req.body?.note || ''));
    res.json({ success: true });
  } catch (err) {
    fail(res, err);
  }
});
