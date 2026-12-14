import { Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { pool } from '../../database/index.js';
import { AuthRequest } from '../../middleware/authMiddleware.js';
import { getTenantId } from '../../middleware/tenantMiddleware.js';
import { nowInZone, previousDate } from '../geofence/geoMath.js';
import {
  PunchDecision,
  ensureGeofenceSchema,
  evaluatePunch,
  loadAllowedLocations,
  loadGeofenceSettings,
  logPunchAttempt,
  readPunchInput,
} from '../geofence/geofenceService.js';
import { loadGlobalRules, loadShiftStartForUser } from '../zkteco/zktecoController.js';

/**
 * GET /api/v1/mobile/config
 * Returns company branding, user role, permissions, and feature flags.
 */
export async function getMobileConfig(req: AuthRequest, res: Response): Promise<void> {
  try {
    const companyId = getTenantId(req);
    const userId = req.user?.id;

    // Fetch company branding
    const [companies]: any = await pool.query(
      'SELECT id, name, code, logo_url, favicon_url, brand_color, secondary_brand_color, custom_domain FROM companies WHERE id = ?',
      [companyId]
    );

    const branding = companies.length > 0 ? companies[0] : {
      id: companyId,
      name: 'HRMS Platform',
      code: 'HRMS',
      brand_color: '#1e293b',
      secondary_brand_color: '#0f172a',
    };

    // Feature Flags (configurable per company)
    const geo = await loadGeofenceSettings(companyId);
    const featureFlags = {
      attendance_enabled: true,
      leave_enabled: true,
      payroll_enabled: true,
      location_attendance_enabled: true,
      location_attendance_required: geo.geofenceRequired,
      biometric_login_enabled: true,
      documents_enabled: true,
      chat_enabled: true,
    };

    res.json({
      success: true,
      data: {
        branding: {
          id: branding.id,
          name: branding.name,
          code: branding.code,
          logoUrl: branding.logo_url,
          faviconUrl: branding.favicon_url,
          brandColor: branding.brand_color || '#1e293b',
          secondaryBrandColor: branding.secondary_brand_color || '#0f172a',
          customDomain: branding.custom_domain,
        },
        user: {
          id: req.user?.id,
          employeeId: req.user?.employeeId,
          fullName: req.user?.fullName,
          email: req.user?.email,
          role: req.user?.role,
          isSuperAdmin: req.user?.isSuperAdmin || false,
        },
        featureFlags,
      },
    });
  } catch (error) {
    console.error('getMobileConfig error:', error);
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Failed to fetch mobile config.' } });
  }
}

/**
 * GET /api/v1/mobile/dashboard
 * Dual-Mode Dashboard Telemetry (Employee vs Employer)
 */
export async function getMobileDashboard(req: AuthRequest, res: Response): Promise<void> {
  try {
    const companyId = getTenantId(req);
    const userId = req.user?.id;
    const isEmployerOrAdmin = req.user?.role === 'admin' || req.user?.role === 'employer' || req.user?.role === 'super_admin';

    const todayStr = nowInZone((await loadGeofenceSettings(companyId)).timezone).date;

    if (isEmployerOrAdmin && req.query.mode !== 'employee') {
      // EMPLOYER / COMPANY ADMIN MOBILE DASHBOARD METRICS
      const [empStats]: any = await pool.query(
        'SELECT COUNT(*) as total FROM users WHERE company_id = ? AND status = "active"',
        [companyId]
      );

      const [todayAtt]: any = await pool.query(
        `SELECT status, COUNT(*) as count 
         FROM attendance 
         WHERE company_id = ? AND work_date = ? 
         GROUP BY status`,
        [companyId, todayStr]
      );

      let presentCount = 0;
      let lateCount = 0;
      let absentCount = 0;

      for (const row of todayAtt) {
        if (row.status === 'PRESENT') presentCount += row.count;
        if (row.status === 'LATE') lateCount += row.count;
        if (row.status === 'ABSENT') absentCount += row.count;
      }

      const totalActiveEmployees = empStats[0]?.total || 0;
      const totalPresentToday = presentCount + lateCount;
      const attendancePercentage = totalActiveEmployees > 0 
        ? ((totalPresentToday / totalActiveEmployees) * 100).toFixed(1) 
        : '0.0';

      const [pendingLeaves]: any = await pool.query(
        `SELECT l.id, l.user_id, l.leave_type, l.start_date, l.end_date, l.reason, l.created_at,
                u.full_name as employee_name, u.employee_id
         FROM leave_requests l
         JOIN users u ON l.user_id = u.id
         WHERE l.company_id = ? AND l.status = 'PENDING'
         ORDER BY l.created_at DESC LIMIT 5`,
        [companyId]
      );

      res.json({
        success: true,
        data: {
          roleMode: 'EMPLOYER',
          summary: {
            totalEmployees: totalActiveEmployees,
            presentToday: totalPresentToday,
            absentToday: Math.max(0, totalActiveEmployees - totalPresentToday),
            lateToday: lateCount,
            attendancePercentage: `${attendancePercentage}%`,
            pendingLeaveRequests: pendingLeaves.length,
          },
          pendingApprovals: pendingLeaves.map((l: any) => ({
            id: l.id,
            employeeName: l.employee_name,
            employeeId: l.employee_id,
            leaveType: l.leave_type,
            startDate: l.start_date,
            endDate: l.end_date,
            reason: l.reason,
          })),
        },
      });
      return;
    }

    // EMPLOYEE MOBILE DASHBOARD METRICS
    const [todayLog]: any = await pool.query(
      `SELECT clock_in, clock_out, work_hours, status, notes
       FROM attendance
       WHERE user_id = ? AND work_date = ?`,
      [userId, todayStr]
    );

    const todayRecord = todayLog.length > 0 ? todayLog[0] : null;

    // Monthly attendance summary
    const [monthlyLogs]: any = await pool.query(
      `SELECT status, work_hours 
       FROM attendance 
       WHERE user_id = ? AND work_date >= DATE_SUB(CURDATE(), INTERVAL 30 DAY)`,
      [userId]
    );

    const totalDays = monthlyLogs.length;
    const presentDays = monthlyLogs.filter((r: any) => r.status === 'PRESENT' || r.status === 'LATE').length;
    const lateDays = monthlyLogs.filter((r: any) => r.status === 'LATE').length;
    const totalHours = monthlyLogs.reduce((acc: number, r: any) => acc + (parseFloat(r.work_hours) || 0), 0);

    // Leave balances
    let balances: any[] = [];
    try {
      const [leaveBalances]: any = await pool.query(
        `SELECT leave_type, allocated_days as total_allocated, used_days as used, (allocated_days - used_days) as remaining
         FROM leave_balances
         WHERE user_id = ?`,
        [userId]
      );
      balances = leaveBalances;
    } catch (e) {
      console.warn('leave_balances query fallback:', e);
    }

    if (balances.length === 0) {
      balances = [
        { leave_type: 'Casual Leave', total_allocated: 12, used: 2, remaining: 10 },
        { leave_type: 'Sick Leave', total_allocated: 10, used: 1, remaining: 9 },
        { leave_type: 'Earned Leave', total_allocated: 15, used: 3, remaining: 12 },
      ];
    }

    res.json({
      success: true,
      data: {
        roleMode: 'EMPLOYEE',
        today: {
          workDate: todayStr,
          status: todayRecord ? todayRecord.status : 'NOT_CLOCKED_IN',
          clockIn: todayRecord ? todayRecord.clock_in : null,
          clockOut: todayRecord ? todayRecord.clock_out : null,
          workHours: todayRecord ? (parseFloat(todayRecord.work_hours) || 0).toFixed(1) : '0.0',
        },
        monthlySummary: {
          totalDays,
          presentDays,
          lateDays,
          totalWorkHours: totalHours.toFixed(1),
          attendancePercentage: totalDays > 0 ? ((presentDays / totalDays) * 100).toFixed(1) + '%' : '100%',
        },
        leaveBalances: balances.map((b: any) => ({
          type: b.leave_type,
          allocated: parseFloat(b.total_allocated) || 0,
          used: parseFloat(b.used) || 0,
          remaining: parseFloat(b.remaining) || 0,
        })),
        announcements: [
          { id: '1', title: 'Company Townhall & Q3 Strategy Review', date: todayStr, priority: 'HIGH' },
          { id: '2', title: 'Updated Health Insurance Policy Document Uploaded', date: todayStr, priority: 'NORMAL' },
        ],
      },
    });
  } catch (error) {
    console.error('getMobileDashboard error:', error);
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Failed to fetch mobile dashboard.' } });
  }
}

const fail = (res: Response, status: number, code: string, message: string, extra: Record<string, any> = {}) =>
  res.status(status).json({ success: false, error: { code, message, ...extra } });

async function writeAudit(req: AuthRequest, companyId: string | null, action: string, details: string) {
  await pool.query(
    `INSERT INTO audit_logs (id, company_id, user_id, user_email, role, action, details, ip_address)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [uuidv4(), companyId, req.user?.id, req.user?.email, req.user?.role, action, details.slice(0, 1000), req.ip || '127.0.0.1']
  );
}

function locationNote(kind: 'Check-in' | 'Check-out', decision: PunchDecision, address?: string): string {
  if (decision.latitude === null || decision.longitude === null) return `Mobile app ${kind.toLowerCase()} (no location)`;
  const where = decision.match?.location ? ` at ${decision.match.location.name}` : '';
  const acc = decision.accuracyM !== null ? ` ±${Math.round(decision.accuracyM)} m` : '';
  return `Mobile ${kind}${where} · GPS (${decision.latitude.toFixed(6)}, ${decision.longitude.toFixed(6)})${acc}${address ? ` · ${String(address).slice(0, 200)}` : ''}`;
}

/**
 * GET /api/v1/mobile/attendance/locations
 * The employee's allowed punch locations and the company's geofence rules, so the app can show
 * "You are 300 m from Head Office" before the employee taps Punch In.
 */
export async function getMobileAttendanceLocations(req: AuthRequest, res: Response): Promise<void> {
  try {
    const companyId = getTenantId(req);
    const settings = await loadGeofenceSettings(companyId);
    const locations = await loadAllowedLocations(companyId, req.user!.id);
    res.json({
      success: true,
      data: {
        geofenceRequired: settings.geofenceRequired,
        geofenceCheckOut: settings.geofenceCheckOut,
        maxAccuracyM: settings.geofenceMaxAccuracyM,
        locations: locations.map((l) => ({ id: l.id, name: l.name, latitude: l.latitude, longitude: l.longitude, radiusM: l.radiusM })),
      },
    });
  } catch (error) {
    console.error('getMobileAttendanceLocations error:', error);
    fail(res, 500, 'SERVER_ERROR', 'Failed to load attendance locations.');
  }
}

/**
 * POST /api/v1/mobile/attendance/check-in
 * Body: { latitude, longitude, accuracy, isMocked, address?, notes? }
 * When the company has geofencing on, the punch is refused unless the phone is inside one of the
 * employee's allowed locations. Every attempt is logged in attendance_punch_attempts.
 */
export async function mobileCheckIn(req: AuthRequest, res: Response): Promise<void> {
  try {
    await ensureGeofenceSchema();
    const userId = req.user!.id;
    const companyId = getTenantId(req);
    const settings = await loadGeofenceSettings(companyId);
    const now = nowInZone(settings.timezone);

    const [existing]: any = await pool.query(
      'SELECT id, clock_in, clock_out, source FROM attendance WHERE user_id = ? AND work_date = ? LIMIT 1',
      [userId, now.date]
    );
    if (existing.length > 0 && existing[0].clock_in) {
      return void fail(res, 400, 'ALREADY_CLOCKED_IN', `You have already checked in today at ${String(existing[0].clock_in).slice(0, 5)}.`);
    }
    if (existing.length > 0 && ['MANUAL', 'REGULARIZED'].includes(String(existing[0].source || '').toUpperCase())) {
      return void fail(res, 409, 'ATTENDANCE_LOCKED', 'HR has already set your attendance for today.');
    }

    const input = readPunchInput(req.body);
    const locations = await loadAllowedLocations(companyId, userId);
    const decision = evaluatePunch(input, locations, settings);
    await logPunchAttempt({ id: uuidv4(), companyId, userId, punchType: 'IN', workDate: now.date, punchTime: now.time, input, decision });

    if (!decision.allowed) {
      await writeAudit(req, companyId, 'MOBILE_CHECK_IN_REFUSED', `Mobile check-in refused (${decision.code}) at ${now.time}`);
      return void fail(res, decision.httpStatus || 400, decision.code!, decision.message!, {
        nearestLocation: decision.match?.nearest?.name ?? null,
        distanceM: decision.match?.nearestDistanceM ?? null,
      });
    }

    // Late from the employee's shift (or the company's default shift start) plus grace time
    const rules = await loadGlobalRules(pool as any, companyId);
    const userShiftStart = await loadShiftStartForUser(pool as any, userId);
    const shiftStart = userShiftStart !== null && !isNaN(userShiftStart) ? userShiftStart : rules.startMinutes;
    const lateBy = now.minutes - shiftStart;
    const isLate = lateBy > rules.graceMinutes;
    const status = isLate ? 'LATE' : 'PRESENT';
    const lateMinutes = isLate ? lateBy : 0;
    const note = locationNote('Check-in', decision, req.body?.address) + (req.body?.notes ? ` · ${String(req.body.notes).slice(0, 200)}` : '');
    const locId = decision.match?.location?.id || null;

    const attendanceId = existing.length > 0 ? existing[0].id : uuidv4();
    if (existing.length > 0) {
      await pool.query(
        `UPDATE attendance
         SET clock_in = ?, status = ?, late_minutes = ?, source = 'MOBILE', notes = ?,
             check_in_lat = ?, check_in_lng = ?, check_in_accuracy_m = ?, check_in_location_id = ?,
             company_id = COALESCE(company_id, ?)
         WHERE id = ?`,
        [now.time, status, lateMinutes, note, decision.latitude, decision.longitude, decision.accuracyM, locId, companyId, attendanceId]
      );
    } else {
      await pool.query(
        `INSERT INTO attendance (id, company_id, user_id, work_date, clock_in, status, late_minutes, source, notes,
                                 check_in_lat, check_in_lng, check_in_accuracy_m, check_in_location_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'MOBILE', ?, ?, ?, ?, ?)`,
        [attendanceId, companyId, userId, now.date, now.time, status, lateMinutes, note, decision.latitude, decision.longitude, decision.accuracyM, locId]
      );
    }

    await writeAudit(req, companyId, 'MOBILE_CHECK_IN', `Mobile check-in at ${now.time} (${status})${decision.match?.location ? ` at ${decision.match.location.name}` : ''}`);

    res.json({
      success: true,
      message: `Checked in at ${now.time.slice(0, 5)}${decision.match?.location ? ` at ${decision.match.location.name}` : ''}. Status: ${status}`,
      data: {
        attendanceId,
        clockIn: now.time,
        status,
        lateMinutes,
        workDate: now.date,
        location: decision.match?.location ? { id: decision.match.location.id, name: decision.match.location.name, distanceM: decision.match.distanceM } : null,
      },
    });
  } catch (error) {
    console.error('mobileCheckIn error:', error);
    fail(res, 500, 'SERVER_ERROR', 'Failed to record mobile check-in.');
  }
}

/**
 * POST /api/v1/mobile/attendance/check-out
 * Body: { latitude, longitude, accuracy, isMocked, address? }
 * Closes today's open punch, or yesterday's when a night shift crosses midnight.
 */
export async function mobileCheckOut(req: AuthRequest, res: Response): Promise<void> {
  try {
    await ensureGeofenceSchema();
    const userId = req.user!.id;
    const companyId = getTenantId(req);
    const settings = await loadGeofenceSettings(companyId);
    const now = nowInZone(settings.timezone);

    const [rows]: any = await pool.query(
      `SELECT id, work_date, clock_in, clock_out FROM attendance
       WHERE user_id = ? AND work_date IN (?, ?) ORDER BY work_date DESC`,
      [userId, now.date, previousDate(now.date)]
    );
    // work_date is VARCHAR in the base schema, but normalise in case a database stores it as DATE
    for (const r of rows) r.work_date = r.work_date instanceof Date ? nowInZone(settings.timezone, r.work_date).date : String(r.work_date).slice(0, 10);
    const today = rows.find((r: any) => r.work_date === now.date);
    const yesterdayOpen = rows.find((r: any) => r.work_date !== now.date && r.clock_in && !r.clock_out);
    let open: any = null;
    let crossesMidnight = false;
    if (today?.clock_in && !today.clock_out) open = today;
    else if (!today?.clock_in && yesterdayOpen) { open = yesterdayOpen; crossesMidnight = true; }

    if (!open) {
      if (today?.clock_out) return void fail(res, 400, 'ALREADY_CLOCKED_OUT', `You have already checked out today at ${String(today.clock_out).slice(0, 5)}.`);
      return void fail(res, 400, 'NOT_CLOCKED_IN', 'You must check in first before checking out.');
    }

    const [ih, im] = String(open.clock_in).split(':').map(Number);
    const workMinutes = now.minutes + (crossesMidnight ? 24 * 60 : 0) - (ih * 60 + im);
    if (crossesMidnight && workMinutes > 20 * 60) {
      return void fail(res, 400, 'NOT_CLOCKED_IN', 'You must check in first before checking out.');
    }
    const workHours = Math.max(0, Math.round((workMinutes / 60) * 100) / 100);

    const input = readPunchInput(req.body);
    const locations = await loadAllowedLocations(companyId, userId);
    const decision = evaluatePunch(input, locations, settings.geofenceCheckOut ? settings : { ...settings, geofenceRequired: false });
    await logPunchAttempt({ id: uuidv4(), companyId, userId, punchType: 'OUT', workDate: open.work_date, punchTime: now.time, input, decision });

    if (!decision.allowed) {
      await writeAudit(req, companyId, 'MOBILE_CHECK_OUT_REFUSED', `Mobile check-out refused (${decision.code}) at ${now.time}`);
      return void fail(res, decision.httpStatus || 400, decision.code!, decision.message!, {
        nearestLocation: decision.match?.nearest?.name ?? null,
        distanceM: decision.match?.nearestDistanceM ?? null,
      });
    }

    await pool.query(
      `UPDATE attendance
       SET clock_out = ?, work_hours = ?, check_out_lat = ?, check_out_lng = ?, check_out_accuracy_m = ?, check_out_location_id = ?
       WHERE id = ?`,
      [now.time, workHours, decision.latitude, decision.longitude, decision.accuracyM, decision.match?.location?.id || null, open.id]
    );

    await writeAudit(req, companyId, 'MOBILE_CHECK_OUT', `Mobile check-out at ${now.time} (${workHours} hrs)${decision.match?.location ? ` at ${decision.match.location.name}` : ''}`);

    res.json({
      success: true,
      message: `Checked out at ${now.time.slice(0, 5)}. Total work time: ${workHours} hrs.`,
      data: {
        clockOut: now.time,
        workHours: workHours.toFixed(2),
        workDate: open.work_date,
        location: decision.match?.location ? { id: decision.match.location.id, name: decision.match.location.name, distanceM: decision.match.distanceM } : null,
      },
    });
  } catch (error) {
    console.error('mobileCheckOut error:', error);
    fail(res, 500, 'SERVER_ERROR', 'Failed to record mobile check-out.');
  }
}

/**
 * GET /api/v1/mobile/leave/my-requests
 */
export async function getMobileLeaveRequests(req: AuthRequest, res: Response): Promise<void> {
  try {
    const userId = req.user?.id;

    const [rows]: any = await pool.query(
      `SELECT id, leave_type as leaveType, start_date as startDate, end_date as endDate,
              days_count as totalDays, reason, status, created_at as createdAt
       FROM leave_requests
       WHERE user_id = ?
       ORDER BY created_at DESC`,
      [userId]
    );

    res.json({ success: true, data: rows });
  } catch (error) {
    console.error('getMobileLeaveRequests error:', error);
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Failed to fetch leave requests.' } });
  }
}

/**
 * POST /api/v1/mobile/leave/apply
 */
export async function applyMobileLeave(req: AuthRequest, res: Response): Promise<void> {
  try {
    const userId = req.user?.id;
    const companyId = getTenantId(req);
    const { leaveType, startDate, endDate, reason } = req.body;

    if (!leaveType || !startDate || !endDate) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Leave type, start date, and end date are required.' },
      });
      return;
    }

    const start = new Date(startDate);
    const end = new Date(endDate);
    const diffTime = Math.abs(end.getTime() - start.getTime());
    const totalDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24)) + 1;

    const leaveId = uuidv4();
    await pool.query(
      `INSERT INTO leave_requests (id, user_id, leave_type, start_date, end_date, days_count, reason, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING')`,
      [leaveId, userId, leaveType, startDate, endDate, totalDays, reason || 'Mobile App Leave Application']
    );

    res.status(201).json({
      success: true,
      message: `Leave request for ${totalDays} day(s) submitted for approval.`,
      data: { id: leaveId, leaveType, startDate, endDate, totalDays, status: 'PENDING' },
    });
  } catch (error) {
    console.error('applyMobileLeave error:', error);
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Failed to submit leave request.' } });
  }
}

/**
 * GET /api/v1/mobile/payroll/my-payslips
 */
export async function getMobilePayslips(req: AuthRequest, res: Response): Promise<void> {
  try {
    const userId = req.user?.id;

    let rows: any[] = [];
    try {
      const [dbRows]: any = await pool.query(
        `SELECT p.id, CONCAT(p.payroll_year, '-', LPAD(p.payroll_month, 2, '0')) as payPeriod,
                pi.gross_earnings as grossSalary, pi.total_deductions as totalDeductions,
                pi.net_salary as netSalary, 'PAID' as paymentStatus, p.pdf_path as pdfUrl,
                p.generated_at as createdAt
         FROM payslips p
         JOIN payroll_items pi ON p.payroll_item_id = pi.id
         WHERE pi.employee_id = ? OR p.employee_id = ?
         ORDER BY p.generated_at DESC`,
        [userId, userId]
      );
      rows = dbRows;
    } catch (e) {
      console.warn('payslips join query fallback:', e);
    }

    res.json({ success: true, data: rows });
  } catch (error) {
    console.error('getMobilePayslips error:', error);
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Failed to fetch payslips.' } });
  }
}

