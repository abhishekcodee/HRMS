/**
 * Leave rules (pure functions, no database).
 *
 * Behaviour modelled on the leave features of Frappe HRMS (leave types with rules,
 * earned-leave accrual, carry forward with expiry, sandwich rule, encashment),
 * implemented independently for this codebase.
 */

export type AccrualFrequency = 'MONTHLY' | 'QUARTERLY' | 'HALF_YEARLY' | 'YEARLY';
export type RoundingMode = 'NONE' | 'HALF' | 'FULL';

export interface LeaveTypeRules {
  code: string;
  name: string;
  /** Days granted per leave period (financial year). For earned leave this is the yearly total accrued in instalments. */
  annualAllocation: number;
  isLwp: boolean;
  allowHalfDay: boolean;
  /** 0 = no limit */
  maxConsecutiveDays: number;
  /** Days of service needed before the leave can be used. 0 = from joining */
  applicableAfterDays: number;
  /** Sandwich rule: holidays and weekly offs inside the leave are counted as leave */
  includeHolidays: boolean;
  allowNegative: boolean;
  isCarryForward: boolean;
  /** 0 = carry everything forward */
  maxCarryForward: number;
  /** Carried-forward days not used within this many days are lost. 0 = never expire */
  carryForwardExpiryDays: number;
  isEarnedLeave: boolean;
  accrualFrequency: AccrualFrequency;
  rounding: RoundingMode;
  allowEncashment: boolean;
  /** Days that must stay in the balance; only the excess can be encashed */
  encashmentThreshold: number;
  isCompensatory: boolean;
  /** Minimum notice in days before the leave starts. 0 = none */
  noticeDays: number;
}

export const DEFAULT_RULES: Omit<LeaveTypeRules, 'code' | 'name'> = {
  annualAllocation: 0,
  isLwp: false,
  allowHalfDay: true,
  maxConsecutiveDays: 0,
  applicableAfterDays: 0,
  includeHolidays: false,
  allowNegative: false,
  isCarryForward: false,
  maxCarryForward: 0,
  carryForwardExpiryDays: 0,
  isEarnedLeave: false,
  accrualFrequency: 'MONTHLY',
  rounding: 'HALF',
  allowEncashment: false,
  encashmentThreshold: 0,
  isCompensatory: false,
  noticeDays: 0,
};

const DAY = 86400000;
const toUtc = (d: string) => {
  const [y, m, dd] = d.split('-').map(Number);
  return Date.UTC(y, m - 1, dd);
};
const fmt = (t: number) => new Date(t).toISOString().slice(0, 10);
export const addDays = (d: string, n: number) => fmt(toUtc(d) + n * DAY);
export const daysBetween = (a: string, b: string) => Math.round((toUtc(b) - toUtc(a)) / DAY);

export function roundLeave(value: number, mode: RoundingMode): number {
  if (mode === 'FULL') return Math.round(value);
  if (mode === 'HALF') return Math.round(value * 2) / 2;
  return Math.round(value * 100) / 100;
}

/**
 * Leave days between two dates.
 * `isOff(date)` says whether a date is a holiday or weekly off. With the sandwich rule those days count too.
 */
export function countDays(
  start: string,
  end: string,
  isOff: (date: string) => boolean,
  opts: { includeHolidays: boolean; halfDay: boolean }
): { days: number; counted: string[]; skipped: string[] } {
  const counted: string[] = [];
  const skipped: string[] = [];
  for (let d = start, guard = 0; d <= end && guard < 400; d = addDays(d, 1), guard++) {
    if (!opts.includeHolidays && isOff(d)) skipped.push(d);
    else counted.push(d);
  }
  // Sandwich rule (Frappe "include holidays within leaves as leaves"): only offs *between* leave days count.
  if (opts.includeHolidays) {
    while (counted.length && isOff(counted[0])) skipped.push(counted.shift()!);
    while (counted.length && isOff(counted[counted.length - 1])) skipped.push(counted.pop()!);
  }
  const days = opts.halfDay && counted.length === 1 ? 0.5 : counted.length;
  return { days, counted, skipped };
}

export interface ApplicationContext {
  start: string;
  end: string;
  days: number;
  halfDay: boolean;
  today: string;
  joiningDate: string | null;
  /** Remaining balance before this application. Ignored for LWP types. */
  balance: number;
  /** Dates in [start, end] that are blocked for this employee, with the reason */
  blockedDates: { date: string; reason: string }[];
  /** HR applying on someone's behalf may skip the notice check */
  skipNotice?: boolean;
}

/** Returns the first rule the application breaks, or null when it is allowed. */
export function validateApplication(rules: LeaveTypeRules, ctx: ApplicationContext): { code: string; message: string } | null {
  if (ctx.halfDay && !rules.allowHalfDay) {
    return { code: 'HALF_DAY_NOT_ALLOWED', message: `${rules.name} cannot be taken as a half day.` };
  }
  if (rules.maxConsecutiveDays > 0 && ctx.days > rules.maxConsecutiveDays) {
    return {
      code: 'MAX_CONSECUTIVE_EXCEEDED',
      message: `${rules.name} can be taken for at most ${rules.maxConsecutiveDays} day(s) in a row; you asked for ${ctx.days}.`,
    };
  }
  if (rules.applicableAfterDays > 0 && ctx.joiningDate) {
    const eligibleFrom = addDays(ctx.joiningDate, rules.applicableAfterDays);
    if (ctx.start < eligibleFrom) {
      return {
        code: 'NOT_YET_ELIGIBLE',
        message: `${rules.name} can be used after ${rules.applicableAfterDays} days of service, from ${eligibleFrom}.`,
      };
    }
  }
  if (!ctx.skipNotice && rules.noticeDays > 0 && daysBetween(ctx.today, ctx.start) < rules.noticeDays) {
    return {
      code: 'NOTICE_REQUIRED',
      message: `${rules.name} must be applied at least ${rules.noticeDays} day(s) in advance.`,
    };
  }
  if (ctx.blockedDates.length) {
    const b = ctx.blockedDates[0];
    return { code: 'BLOCKED_DATE', message: `Leave is not allowed on ${b.date}: ${b.reason}.` };
  }
  if (!rules.isLwp && !rules.allowNegative && ctx.days > ctx.balance) {
    return {
      code: 'INSUFFICIENT_BALANCE',
      message: `Not enough ${rules.name} balance: you asked for ${ctx.days} day(s) and have ${Math.max(0, ctx.balance)} left.`,
    };
  }
  return null;
}

const PERIOD_MONTHS: Record<AccrualFrequency, number> = { MONTHLY: 1, QUARTERLY: 3, HALF_YEARLY: 6, YEARLY: 12 };

/**
 * Earned leave: how many days should have been credited by `asOf` within a leave period
 * starting `periodStart`. Instalments are credited at the end of each completed accrual period,
 * pro-rated by months worked for an employee who joined mid-period.
 */
export function earnedLeaveDue(
  rules: Pick<LeaveTypeRules, 'annualAllocation' | 'accrualFrequency' | 'rounding'>,
  periodStart: string,
  asOf: string,
  joiningDate: string | null
): number {
  const step = PERIOD_MONTHS[rules.accrualFrequency] || 1;
  const perInstalment = (rules.annualAllocation * step) / 12;
  const [py, pm] = periodStart.split('-').map(Number);
  const [ay, am, ad] = asOf.split('-').map(Number);
  // whole months completed in the period by asOf (a month counts once its last day has passed)
  const lastDayOfAsOfMonth = new Date(Date.UTC(ay, am, 0)).getUTCDate();
  let monthsDone = (ay - py) * 12 + (am - pm) + (ad >= lastDayOfAsOfMonth ? 1 : 0);
  monthsDone = Math.max(0, Math.min(12, monthsDone));
  const instalments = Math.floor(monthsDone / step);

  let total = 0;
  for (let i = 0; i < instalments; i++) {
    const instStartMonth = i * step; // months from period start
    const instStart = new Date(Date.UTC(py, pm - 1 + instStartMonth, 1)).toISOString().slice(0, 10);
    const instEnd = new Date(Date.UTC(py, pm - 1 + instStartMonth + step, 0)).toISOString().slice(0, 10);
    if (joiningDate && joiningDate > instEnd) continue;
    if (joiningDate && joiningDate > instStart) {
      const span = daysBetween(instStart, instEnd) + 1;
      const worked = daysBetween(joiningDate, instEnd) + 1;
      total += perInstalment * (worked / span);
    } else {
      total += perInstalment;
    }
  }
  return roundLeave(total, rules.rounding);
}

/** Days moved into the next period at year end. */
export function carryForwardDays(rules: Pick<LeaveTypeRules, 'isCarryForward' | 'maxCarryForward'>, unusedBalance: number): number {
  if (!rules.isCarryForward || unusedBalance <= 0) return 0;
  return rules.maxCarryForward > 0 ? Math.min(unusedBalance, rules.maxCarryForward) : unusedBalance;
}

/**
 * Carried-forward days still unused when they expire. Leave taken in the new period uses the
 * carried-forward days first (as Frappe does), so only what is left of them lapses.
 */
export function expiringCarryForward(carried: number, usedSincePeriodStart: number): number {
  return Math.max(0, Math.round((carried - usedSincePeriodStart) * 100) / 100);
}

export function encashableDays(rules: Pick<LeaveTypeRules, 'allowEncashment' | 'encashmentThreshold'>, balance: number): number {
  if (!rules.allowEncashment) return 0;
  return Math.max(0, Math.floor((balance - rules.encashmentThreshold) * 2) / 2);
}
