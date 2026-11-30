/**
 * Mounted under /api/v1/attendance (see ../index.ts)
 *
 *   GET  /shift-types                 list (everyone in the company)
 *   POST /shift-types, PUT /shift-types/:id          admin
 *   GET  /shift-assignments?userId=   HR: all; employee: own
 *   POST /shift-assignments           HR (bulk: userIds[])
 *   PATCH /shift-assignments/:id/cancel  HR
 *   GET  /my-shift?date=              effective shift for the signed-in user
 *   GET|POST /shift-requests, PATCH /shift-requests/:id   (employee asks, HR approves -> assignment)
 *   GET|POST /attendance-requests, PATCH /attendance-requests/:id   (on duty / WFH)
 *   POST /recompute                   HR: recompute attendance from punches for a date range
 */
import { Router, Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { pool } from '../../../database/index.js';
import { AuthRequest, requireRole } from '../../../middleware/authMiddleware.js';
import { getTenantId } from '../../../middleware/tenantMiddleware.js';
import { isHr, requireHr } from '../../../security/accessControl.js';
import { parseDateOnly } from '../../leave/leaveDays.js';
import { offDayChecker } from '../../leave/engine/leaveEngineService.js';
import { recomputeAttendanceDay } from '../../zkteco/zktecoController.js';
import {
  REQUEST_TYPES,
  applyAttendanceRequest,
  assignShift,
  dateRange,
  effectiveShift,
  ensureShiftSchema,
  listShiftTypes,
  saveShiftType,
} from './shiftService.js';

export const shiftRouter = Router();

const bad = (res: Response, msg: string, status = 400) => res.status(status).json({ success: false, error: { code: 'VALIDATION_ERROR', message: msg } });

async function companyOf(req: AuthRequest): Promise<string | null> {
  if (isHr(req)) return getTenantId(req as any);
  const [r]: any = await pool.query('SELECT company_id FROM users WHERE id = ?', [req.user!.id]);
  return r[0]?.company_id ?? null;
}

async function sameCompanyUser(req: AuthRequest, idOrCode: string): Promise<string | null> {
  const [r]: any = await pool.query('SELECT id FROM users WHERE (id = ? OR employee_id = ?) AND company_id <=> ? LIMIT 1', [idOrCode, idOrCode, getTenantId(req as any)]);
  return r[0]?.id || null;
}

shiftRouter.use(async (_req, _res, next) => {
  try {
    await ensureShiftSchema();
    next();
  } catch (err) {
    next(err);
  }
});

/* ---------- Shift types ---------- */
shiftRouter.get('/shift-types', async (req: AuthRequest, res) => {
  res.json({ success: true, data: await listShiftTypes(await companyOf(req)) });
});

shiftRouter.post('/shift-types', requireRole(['admin']), async (req: AuthRequest, res) => {
  try {
    res.status(201).json({ success: true, data: await saveShiftType(getTenantId(req as any), req.body || {}) });
  } catch (err: any) {
    bad(res, err.message);
  }
});

shiftRouter.put('/shift-types/:id', requireRole(['admin']), async (req: AuthRequest, res) => {
  try {
    res.json({ success: true, data: await saveShiftType(getTenantId(req as any), req.body || {}, req.params.id) });
  } catch (err: any) {
    bad(res, err.message);
  }
});

shiftRouter.get('/my-shift', async (req: AuthRequest, res) => {
  const date = parseDateOnly(req.query.date) || new Date().toISOString().slice(0, 10);
  res.json({ success: true, data: await effectiveShift(req.user!.id, await companyOf(req), date) });
});

/* ---------- Assignments ---------- */
shiftRouter.get('/shift-assignments', async (req: AuthRequest, res) => {
  const hr = isHr(req);
  const params: any[] = [hr ? getTenantId(req as any) : req.user!.id];
  let where = hr ? 'sa.company_id <=> ?' : 'sa.user_id = ?';
  if (hr && req.query.userId) {
    where += ' AND sa.user_id = ?';
    params.push(String(req.query.userId));
  }
  const [rows]: any = await pool.query(
    `SELECT sa.id, sa.user_id AS userId, u.full_name AS employeeName, u.employee_id AS employeeCode, sa.shift_type_id AS shiftTypeId,
            st.name AS shiftName, st.start_time AS startTime, st.end_time AS endTime, sa.start_date AS startDate, sa.end_date AS endDate,
            sa.status, sa.source, sa.created_at AS createdAt
     FROM shift_assignments sa JOIN users u ON u.id = sa.user_id JOIN shift_types st ON st.id = sa.shift_type_id
     WHERE ${where} ORDER BY sa.status, sa.start_date DESC LIMIT 500`,
    params
  );
  res.json({ success: true, data: rows });
});

shiftRouter.post('/shift-assignments', requireRole(['admin', 'employer']), async (req: AuthRequest, res) => {
  try {
    const startDate = parseDateOnly(req.body?.startDate);
    const endDate = req.body?.endDate ? parseDateOnly(req.body.endDate) : null;
    if (!startDate) return bad(res, 'Choose a start date.');
    if (req.body?.endDate && !endDate) return bad(res, 'End date is not valid.');
    const ids: string[] = Array.isArray(req.body?.userIds) ? req.body.userIds : [req.body?.userId];
    if (!ids.filter(Boolean).length) return bad(res, 'Choose at least one employee.');
    let created = 0;
    for (const raw of ids.slice(0, 500)) {
      const userId = await sameCompanyUser(req, String(raw || ''));
      if (!userId) continue;
      await assignShift(getTenantId(req as any), { userId, shiftTypeId: String(req.body.shiftTypeId || ''), startDate, endDate }, req.user!.id);
      created++;
    }
    if (!created) return bad(res, 'None of the chosen employees belong to your company.', 404);
    res.status(201).json({ success: true, data: { created } });
  } catch (err: any) {
    bad(res, err.message);
  }
});

shiftRouter.patch('/shift-assignments/:id/cancel', requireRole(['admin', 'employer']), async (req: AuthRequest, res) => {
  const [r]: any = await pool.query(`UPDATE shift_assignments SET status = 'CANCELLED' WHERE id = ? AND company_id <=> ? AND status = 'ACTIVE'`, [req.params.id, getTenantId(req as any)]);
  if (!r.affectedRows) return bad(res, 'Active assignment not found.', 404);
  res.json({ success: true });
});

/* ---------- Shift requests ---------- */
shiftRouter.get('/shift-requests', async (req: AuthRequest, res) => {
  const hr = isHr(req) && req.query.scope !== 'mine';
  const [rows]: any = await pool.query(
    `SELECT r.id, r.user_id AS userId, u.full_name AS employeeName, u.employee_id AS employeeCode, r.shift_type_id AS shiftTypeId, st.name AS shiftName,
            st.start_time AS startTime, st.end_time AS endTime, r.from_date AS fromDate, r.to_date AS toDate, r.reason, r.status,
            r.review_note AS reviewNote, r.created_at AS createdAt
     FROM shift_requests r JOIN users u ON u.id = r.user_id JOIN shift_types st ON st.id = r.shift_type_id
     WHERE ${hr ? 'r.company_id <=> ?' : 'r.user_id = ?'} ORDER BY r.created_at DESC LIMIT 300`,
    [hr ? getTenantId(req as any) : req.user!.id]
  );
  res.json({ success: true, data: rows });
});

shiftRouter.post('/shift-requests', async (req: AuthRequest, res) => {
  const fromDate = parseDateOnly(req.body?.fromDate);
  const toDate = parseDateOnly(req.body?.toDate || req.body?.fromDate);
  if (!fromDate || !toDate || toDate < fromDate) return bad(res, 'Choose valid From / To dates.');
  const companyId = await companyOf(req);
  const [st]: any = await pool.query('SELECT id FROM shift_types WHERE id = ? AND company_id <=> ? AND is_active = 1', [req.body?.shiftTypeId, companyId]);
  if (!st.length) return bad(res, 'Choose a shift.');
  const id = uuidv4();
  await pool.query('INSERT INTO shift_requests (id, company_id, user_id, shift_type_id, from_date, to_date, reason) VALUES (?, ?, ?, ?, ?, ?, ?)', [
    id, companyId, req.user!.id, st[0].id, fromDate, toDate, String(req.body?.reason || '').slice(0, 1000) || null,
  ]);
  res.status(201).json({ success: true, data: { id } });
});

shiftRouter.patch('/shift-requests/:id', requireHr, async (req: AuthRequest, res) => {
  const companyId = getTenantId(req as any);
  const [rows]: any = await pool.query('SELECT * FROM shift_requests WHERE id = ? AND company_id <=> ?', [req.params.id, companyId]);
  const r = rows[0];
  if (!r) return bad(res, 'Request not found.', 404);
  if (r.status !== 'PENDING') return bad(res, `This request is already ${r.status.toLowerCase()}.`);
  if (r.user_id === req.user!.id) return bad(res, 'You cannot approve your own request.', 403);
  const approve = req.body?.action === 'approve';
  if (approve) await assignShift(companyId, { userId: r.user_id, shiftTypeId: r.shift_type_id, startDate: r.from_date, endDate: r.to_date }, req.user!.id, 'REQUEST');
  await pool.query(`UPDATE shift_requests SET status = ?, reviewed_by = ?, reviewed_at = NOW(), review_note = ? WHERE id = ?`, [
    approve ? 'APPROVED' : 'REJECTED', req.user!.id, String(req.body?.note || '').slice(0, 255) || null, r.id,
  ]);
  res.json({ success: true });
});

/* ---------- Attendance requests (on duty / WFH) ---------- */
shiftRouter.get('/attendance-requests', async (req: AuthRequest, res) => {
  const hr = isHr(req) && req.query.scope !== 'mine';
  const [rows]: any = await pool.query(
    `SELECT r.id, r.user_id AS userId, u.full_name AS employeeName, u.employee_id AS employeeCode, r.request_type AS requestType,
            r.from_date AS fromDate, r.to_date AS toDate, r.reason, r.status, r.review_note AS reviewNote, r.created_at AS createdAt
     FROM attendance_requests r JOIN users u ON u.id = r.user_id
     WHERE ${hr ? 'r.company_id <=> ?' : 'r.user_id = ?'} ORDER BY r.created_at DESC LIMIT 300`,
    [hr ? getTenantId(req as any) : req.user!.id]
  );
  res.json({ success: true, data: rows });
});

shiftRouter.post('/attendance-requests', async (req: AuthRequest, res) => {
  const type = String(req.body?.requestType || '').toUpperCase();
  if (!(type in REQUEST_TYPES)) return bad(res, 'Choose On Duty or Work From Home.');
  const fromDate = parseDateOnly(req.body?.fromDate);
  const toDate = parseDateOnly(req.body?.toDate || req.body?.fromDate);
  if (!fromDate || !toDate || toDate < fromDate) return bad(res, 'Choose valid From / To dates.');
  if (dateRange(fromDate, toDate).length > 31 || dateRange(fromDate, toDate).slice(-1)[0] !== toDate) return bad(res, 'A request can cover at most 31 days.');
  const reason = String(req.body?.reason || '').trim();
  if (!reason) return bad(res, 'Tell HR why (client visit, travel, working from home…).');
  const [dup]: any = await pool.query(
    `SELECT id FROM attendance_requests WHERE user_id = ? AND status <> 'REJECTED' AND from_date <= ? AND to_date >= ? LIMIT 1`,
    [req.user!.id, toDate, fromDate]
  );
  if (dup.length) return bad(res, 'You already have a request covering some of these dates.');
  const id = uuidv4();
  await pool.query('INSERT INTO attendance_requests (id, company_id, user_id, request_type, from_date, to_date, reason) VALUES (?, ?, ?, ?, ?, ?, ?)', [
    id, await companyOf(req), req.user!.id, type, fromDate, toDate, reason.slice(0, 1000),
  ]);
  res.status(201).json({ success: true, data: { id } });
});

shiftRouter.patch('/attendance-requests/:id', requireHr, async (req: AuthRequest, res) => {
  const companyId = getTenantId(req as any);
  const [rows]: any = await pool.query('SELECT * FROM attendance_requests WHERE id = ? AND company_id <=> ?', [req.params.id, companyId]);
  const r = rows[0];
  if (!r) return bad(res, 'Request not found.', 404);
  if (r.status !== 'PENDING') return bad(res, `This request is already ${r.status.toLowerCase()}.`);
  if (r.user_id === req.user!.id) return bad(res, 'You cannot approve your own request.', 403);
  const approve = req.body?.action === 'approve';
  let marked = 0;
  if (approve) marked = await applyAttendanceRequest(r, await offDayChecker(companyId, r.from_date, r.to_date));
  await pool.query(`UPDATE attendance_requests SET status = ?, reviewed_by = ?, reviewed_at = NOW(), review_note = ? WHERE id = ?`, [
    approve ? 'APPROVED' : 'REJECTED', req.user!.id, String(req.body?.note || '').slice(0, 255) || null, r.id,
  ]);
  res.json({ success: true, data: { marked } });
});

/* ---------- Recompute ---------- */
shiftRouter.post('/recompute', requireRole(['admin', 'employer']), async (req: AuthRequest, res) => {
  const from = parseDateOnly(req.body?.from);
  const to = parseDateOnly(req.body?.to || req.body?.from);
  if (!from || !to || to < from || dateRange(from, to).slice(-1)[0] !== to) return bad(res, 'Choose a range of up to 62 days.');
  const companyId = getTenantId(req as any);
  const [days]: any = await pool.query(
    `SELECT DISTINCT p.user_id AS userId, DATE_FORMAT(p.punch_time, '%Y-%m-%d') AS d FROM biometric_punch_logs p JOIN users u ON u.id = p.user_id
     WHERE u.company_id <=> ? AND p.punch_time >= ? AND p.punch_time < DATE_ADD(?, INTERVAL 1 DAY) ${req.body?.userId ? 'AND p.user_id = ?' : ''}`,
    req.body?.userId ? [companyId, `${from} 00:00:00`, to, req.body.userId] : [companyId, `${from} 00:00:00`, to]
  );
  for (const d of days) await recomputeAttendanceDay(pool, d.userId, companyId, d.d);
  res.json({ success: true, data: { days: days.length } });
});
