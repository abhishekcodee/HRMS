/**
 * /api/v1/payroll/additional-salaries (HR only)
 *   GET    ?month=YYYY-MM&status=ACTIVE|CANCELLED   list (with paid months)
 *   POST   { employeeId, component, type, amount, payrollMonth, isRecurring, toMonth, remarks }
 *   PATCH  /:id/cancel                             stop an entry (paid months are kept)
 */
import { Router } from 'express';
import { pool } from '../../database/index.js';
import { AuthRequest, requireRole } from '../../middleware/authMiddleware.js';
import { getTenantId } from '../../middleware/tenantMiddleware.js';
import { requireHr } from '../../security/accessControl.js';
import { createAdditionalSalary, ensureAdditionalSalarySchema, validateAdditionalSalary } from './additionalSalary.js';

export const additionalSalaryRouter = Router();

additionalSalaryRouter.use(requireHr, async (_req, _res, next) => {
  try {
    await ensureAdditionalSalarySchema();
    next();
  } catch (err) {
    next(err);
  }
});

additionalSalaryRouter.get('/', async (req: AuthRequest, res) => {
  try {
    const companyId = getTenantId(req as any);
    const month = /^\d{4}-\d{2}$/.test(String(req.query.month || '')) ? String(req.query.month) : null;
    const status = String(req.query.status || '').toUpperCase();
    const params: any[] = [companyId];
    let where = 'a.company_id <=> ?';
    if (month) {
      where += ` AND a.payroll_month <= ? AND (a.payroll_month = ? OR (a.is_recurring = 1 AND (a.to_month IS NULL OR a.to_month = '' OR a.to_month >= ?)))`;
      params.push(month, month, month);
    }
    if (status === 'ACTIVE' || status === 'CANCELLED') {
      where += ' AND a.status = ?';
      params.push(status);
    }
    const [rows]: any = await pool.query(
      `SELECT a.id, a.employee_id AS employeeId, u.full_name AS employeeName, u.employee_id AS employeeCode,
              a.component, a.type, a.amount, a.payroll_month AS payrollMonth, a.is_recurring AS isRecurring,
              a.to_month AS toMonth, a.remarks, a.source, a.status, a.created_at AS createdAt,
              (SELECT GROUP_CONCAT(p.payroll_month ORDER BY p.payroll_month) FROM additional_salary_payments p WHERE p.additional_salary_id = a.id) AS paidMonths
       FROM additional_salaries a JOIN users u ON u.id = a.employee_id
       WHERE ${where} ORDER BY a.payroll_month DESC, a.created_at DESC LIMIT 500`,
      params
    );
    res.json({
      success: true,
      data: rows.map((r: any) => ({
        ...r,
        amount: Number(r.amount),
        isRecurring: !!r.isRecurring,
        paidMonths: r.paidMonths ? String(r.paidMonths).split(',') : [],
      })),
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: err.message } });
  }
});

additionalSalaryRouter.post('/', requireRole(['admin', 'employer']), async (req: AuthRequest, res) => {
  try {
    const input = validateAdditionalSalary(req.body || {});
    const companyId = getTenantId(req as any);
    const [emp]: any = await pool.query('SELECT id FROM users WHERE (id = ? OR employee_id = ?) AND company_id <=> ? LIMIT 1', [input.employeeId, input.employeeId, companyId]);
    if (!emp.length) {
      res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Employee not found in your company.' } });
      return;
    }
    const id = await createAdditionalSalary(companyId, { ...input, employeeId: emp[0].id, source: 'MANUAL' }, req.user?.id || null);
    res.status(201).json({ success: true, data: { id } });
  } catch (err: any) {
    res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: err.message } });
  }
});

additionalSalaryRouter.patch('/:id/cancel', requireRole(['admin', 'employer']), async (req: AuthRequest, res) => {
  try {
    const [r]: any = await pool.query(`UPDATE additional_salaries SET status = 'CANCELLED' WHERE id = ? AND company_id <=> ? AND status = 'ACTIVE'`, [req.params.id, getTenantId(req as any)]);
    if (!r.affectedRows) {
      res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Active entry not found.' } });
      return;
    }
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: err.message } });
  }
});
