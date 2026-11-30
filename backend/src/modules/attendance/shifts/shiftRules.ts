/**
 * Shift rules (pure functions, no database).
 *
 * Behaviour modelled on Frappe HRMS shift types and auto-attendance (grace for late entry /
 * early exit, half-day and absent thresholds on working hours, check-in window before the shift,
 * check-out window after it, night shifts crossing midnight), implemented independently.
 */

export interface ShiftType {
  id: string;
  name: string;
  /** HH:MM, 24h */
  startTime: string;
  endTime: string;
  lateGraceMinutes: number;
  earlyExitGraceMinutes: number;
  /** Worked less than this many hours = half day */
  halfDayBelowHours: number;
  /** Worked less than this many hours = absent */
  absentBelowHours: number;
  /** Punches this long before the shift start count for this shift */
  checkinBeforeMinutes: number;
  /** Punches this long after the shift end count for this shift */
  checkoutAfterMinutes: number;
  color?: string;
  isDefault?: boolean;
  isActive?: boolean;
}

export interface ShiftDayResult {
  clockIn: string; // HH:MM
  clockOut: string | null;
  workHours: number;
  status: 'PRESENT' | 'LATE' | 'EARLY_LEAVING' | 'HALF_DAY' | 'ABSENT' | 'MISSING_PUNCH';
  lateMinutes: number;
  earlyExitMinutes: number;
  overtimeHours: number;
  punchCount: number;
}

const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function parseClock(v: string): number | null {
  const m = String(v || '').trim().match(CLOCK);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** Accepts "9:30", "09:30", "9:30 AM", "21:00" and returns HH:MM or null. */
export function normaliseClock(v: any): string | null {
  const s = String(v || '').trim().toUpperCase();
  const m = s.match(/^(\d{1,2}):(\d{2})(?:\s*(AM|PM))?$/);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2]);
  if (min > 59) return null;
  if (m[3]) {
    if (h < 1 || h > 12) return null;
    if (m[3] === 'AM') h = h === 12 ? 0 : h;
    else h = h === 12 ? 12 : h + 12;
  }
  if (h > 23) return null;
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

export const crossesMidnight = (s: Pick<ShiftType, 'startTime' | 'endTime'>) => (parseClock(s.endTime) ?? 0) <= (parseClock(s.startTime) ?? 0);

/** Scheduled length of the shift in hours. */
export function shiftHours(s: Pick<ShiftType, 'startTime' | 'endTime'>): number {
  const start = parseClock(s.startTime) ?? 0;
  let end = parseClock(s.endTime) ?? 0;
  if (end <= start) end += 24 * 60;
  return (end - start) / 60;
}

const DAY_MS = 86400000;
const toMs = (dt: string) => Date.parse(dt.replace(' ', 'T') + 'Z');
const fmt = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
const dayStartMs = (date: string) => Date.parse(`${date}T00:00:00Z`);

/** Scheduled start / end and the punch window of a shift on a date (YYYY-MM-DD HH:MM:SS). */
export function shiftWindow(shift: ShiftType, date: string) {
  const base = dayStartMs(date);
  const startMs = base + (parseClock(shift.startTime) ?? 0) * 60000;
  let endMs = base + (parseClock(shift.endTime) ?? 0) * 60000;
  if (endMs <= startMs) endMs += DAY_MS;
  return {
    start: fmt(startMs),
    end: fmt(endMs),
    from: fmt(startMs - shift.checkinBeforeMinutes * 60000),
    to: fmt(endMs + shift.checkoutAfterMinutes * 60000),
  };
}

/**
 * Which shift date a punch belongs to: a punch early on day D can be the check-out of a
 * night shift that started on D-1.
 */
export function attributePunchDate(punch: string, shiftOnPreviousDay: ShiftType | null): string {
  const date = punch.slice(0, 10);
  if (shiftOnPreviousDay && crossesMidnight(shiftOnPreviousDay)) {
    const prev = new Date(dayStartMs(date) - DAY_MS).toISOString().slice(0, 10);
    const w = shiftWindow(shiftOnPreviousDay, prev);
    if (punch >= w.from && punch <= w.to) return prev;
  }
  return date;
}

/** Attendance for one shift date from the employee's punches (any order, any days). */
export function evaluateShiftDay(shift: ShiftType, date: string, punches: string[]): ShiftDayResult | null {
  const w = shiftWindow(shift, date);
  const inside = punches.filter((p) => p >= w.from && p <= w.to).sort();
  if (!inside.length) return null;
  const first = inside[0];
  const last = inside[inside.length - 1];
  const workedMin = (toMs(last) - toMs(first)) / 60000;
  const clockIn = first.slice(11, 16);
  const single = inside.length < 2 || workedMin < 15;
  const workHours = single ? 0 : Math.round((workedMin / 60) * 100) / 100;

  const lateBy = Math.round((toMs(first) - toMs(w.start)) / 60000);
  const lateMinutes = lateBy > shift.lateGraceMinutes ? lateBy : 0;
  const earlyBy = single ? 0 : Math.round((toMs(w.end) - toMs(last)) / 60000);
  const earlyExitMinutes = earlyBy > shift.earlyExitGraceMinutes ? earlyBy : 0;

  let status: ShiftDayResult['status'];
  if (single) status = 'MISSING_PUNCH';
  else if (workHours < shift.absentBelowHours) status = 'ABSENT';
  else if (workHours < shift.halfDayBelowHours) status = 'HALF_DAY';
  else if (lateMinutes > 0) status = 'LATE';
  else if (earlyExitMinutes > 0) status = 'EARLY_LEAVING';
  else status = 'PRESENT';

  return {
    clockIn,
    clockOut: single ? null : last.slice(11, 16),
    workHours,
    status,
    lateMinutes,
    earlyExitMinutes,
    overtimeHours: Math.max(0, Math.round((workHours - shiftHours(shift)) * 100) / 100),
    punchCount: inside.length,
  };
}

/** Validate shift input from the API. Throws with a readable message. */
export function sanitiseShift(input: any): Omit<ShiftType, 'id'> {
  const name = String(input.name || '').trim();
  if (!name || name.length > 60) throw new Error('Give the shift a name (up to 60 characters).');
  const startTime = normaliseClock(input.startTime);
  const endTime = normaliseClock(input.endTime);
  if (!startTime || !endTime) throw new Error('Start and end time must be valid times, e.g. 09:00 and 18:00.');
  if (startTime === endTime) throw new Error('Start and end time cannot be the same.');
  const num = (v: any, def: number, max: number, label: string) => {
    if (v === undefined || v === null || v === '') return def;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0 || n > max) throw new Error(`${label} must be between 0 and ${max}.`);
    return n;
  };
  const hours = shiftHours({ startTime, endTime });
  const halfDayBelowHours = num(input.halfDayBelowHours, Math.min(6, hours), 24, 'Half-day threshold');
  const absentBelowHours = num(input.absentBelowHours, Math.min(3, hours / 2), 24, 'Absent threshold');
  if (absentBelowHours > halfDayBelowHours) throw new Error('The absent threshold cannot be higher than the half-day threshold.');
  return {
    name,
    startTime,
    endTime,
    lateGraceMinutes: num(input.lateGraceMinutes, 15, 240, 'Late grace'),
    earlyExitGraceMinutes: num(input.earlyExitGraceMinutes, 15, 240, 'Early exit grace'),
    halfDayBelowHours,
    absentBelowHours,
    checkinBeforeMinutes: num(input.checkinBeforeMinutes, 60, 720, 'Check-in window'),
    checkoutAfterMinutes: num(input.checkoutAfterMinutes, 180, 720, 'Check-out window'),
    color: /^#[0-9a-fA-F]{6}$/.test(String(input.color || '')) ? input.color : '#3b82f6',
    isDefault: !!input.isDefault,
    isActive: input.isActive === undefined ? true : !!input.isActive,
  };
}
