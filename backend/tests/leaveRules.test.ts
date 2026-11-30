import { describe, it, expect } from 'vitest';
import {
  DEFAULT_RULES,
  LeaveTypeRules,
  carryForwardDays,
  countDays,
  earnedLeaveDue,
  encashableDays,
  expiringCarryForward,
  roundLeave,
  validateApplication,
} from '../src/modules/leave/engine/leaveRules.js';

const rules = (over: Partial<LeaveTypeRules> = {}): LeaveTypeRules => ({ ...DEFAULT_RULES, code: 'XL', name: 'Test Leave', ...over });
// 2026-12-05 and 2026-12-06 are Saturday and Sunday
const weekend = (d: string) => ['2026-12-05', '2026-12-06'].includes(d);

describe('countDays', () => {
  it('skips weekly offs and holidays by default', () => {
    const r = countDays('2026-12-04', '2026-12-07', weekend, { includeHolidays: false, halfDay: false });
    expect(r.days).toBe(2);
    expect(r.skipped).toEqual(['2026-12-05', '2026-12-06']);
  });

  it('sandwich rule counts offs between leave days', () => {
    const r = countDays('2026-12-04', '2026-12-07', weekend, { includeHolidays: true, halfDay: false });
    expect(r.days).toBe(4);
  });

  it('sandwich rule does not count offs at the edges of the leave', () => {
    const r = countDays('2026-12-05', '2026-12-07', weekend, { includeHolidays: true, halfDay: false });
    expect(r.days).toBe(1);
    expect(r.counted).toEqual(['2026-12-07']);
  });

  it('half day on a single working day is 0.5', () => {
    expect(countDays('2026-12-07', '2026-12-07', weekend, { includeHolidays: false, halfDay: true }).days).toBe(0.5);
  });
});

describe('validateApplication', () => {
  const base = {
    start: '2026-12-07', end: '2026-12-09', days: 3, halfDay: false, today: '2026-12-01',
    joiningDate: '2025-01-01', balance: 10, blockedDates: [],
  };

  it('allows a normal application', () => {
    expect(validateApplication(rules(), base)).toBeNull();
  });

  it('enforces max consecutive days', () => {
    expect(validateApplication(rules({ maxConsecutiveDays: 2 }), base)?.code).toBe('MAX_CONSECUTIVE_EXCEEDED');
  });

  it('enforces service eligibility', () => {
    const v = validateApplication(rules({ applicableAfterDays: 90 }), { ...base, joiningDate: '2026-11-01' });
    expect(v?.code).toBe('NOT_YET_ELIGIBLE');
    expect(v?.message).toContain('2027-01-30');
  });

  it('enforces notice period', () => {
    expect(validateApplication(rules({ noticeDays: 7 }), base)?.code).toBe('NOTICE_REQUIRED');
    expect(validateApplication(rules({ noticeDays: 6 }), base)).toBeNull();
  });

  it('rejects half day when not allowed', () => {
    expect(validateApplication(rules({ allowHalfDay: false }), { ...base, halfDay: true, days: 0.5 })?.code).toBe('HALF_DAY_NOT_ALLOWED');
  });

  it('rejects blocked dates', () => {
    const v = validateApplication(rules(), { ...base, blockedDates: [{ date: '2026-12-08', reason: 'Audit week' }] });
    expect(v?.code).toBe('BLOCKED_DATE');
    expect(v?.message).toContain('Audit week');
  });

  it('checks balance unless negative balance is allowed or the type is unpaid', () => {
    expect(validateApplication(rules(), { ...base, balance: 2 })?.code).toBe('INSUFFICIENT_BALANCE');
    expect(validateApplication(rules({ allowNegative: true }), { ...base, balance: 2 })).toBeNull();
    expect(validateApplication(rules({ isLwp: true }), { ...base, balance: 0 })).toBeNull();
  });
});

describe('earnedLeaveDue', () => {
  const el = { annualAllocation: 18, accrualFrequency: 'MONTHLY' as const, rounding: 'HALF' as const };

  it('credits 1.5 days per completed month', () => {
    expect(earnedLeaveDue(el, '2026-04-01', '2026-04-15', null)).toBe(0);
    expect(earnedLeaveDue(el, '2026-04-01', '2026-04-30', null)).toBe(1.5);
    expect(earnedLeaveDue(el, '2026-04-01', '2026-07-10', null)).toBe(4.5);
    expect(earnedLeaveDue(el, '2026-04-01', '2027-03-31', null)).toBe(18);
  });

  it('pro-rates the joining month and skips months before joining', () => {
    // joined 16 June: April & May skipped, June ~half, July full
    expect(earnedLeaveDue(el, '2026-04-01', '2026-07-31', '2026-06-16')).toBe(2.5);
  });

  it('credits quarterly instalments only at quarter end', () => {
    const q = { ...el, accrualFrequency: 'QUARTERLY' as const };
    expect(earnedLeaveDue(q, '2026-04-01', '2026-05-31', null)).toBe(0);
    expect(earnedLeaveDue(q, '2026-04-01', '2026-06-30', null)).toBe(4.5);
  });
});

describe('carry forward, expiry, encashment, rounding', () => {
  it('caps carry forward', () => {
    expect(carryForwardDays({ isCarryForward: true, maxCarryForward: 5 }, 8)).toBe(5);
    expect(carryForwardDays({ isCarryForward: true, maxCarryForward: 0 }, 8)).toBe(8);
    expect(carryForwardDays({ isCarryForward: false, maxCarryForward: 0 }, 8)).toBe(0);
    expect(carryForwardDays({ isCarryForward: true, maxCarryForward: 0 }, -2)).toBe(0);
  });

  it('expires only carried-forward days not used yet', () => {
    expect(expiringCarryForward(5, 2)).toBe(3);
    expect(expiringCarryForward(5, 7)).toBe(0);
  });

  it('encashes only above the threshold, in half days', () => {
    expect(encashableDays({ allowEncashment: true, encashmentThreshold: 10 }, 15.7)).toBe(5.5);
    expect(encashableDays({ allowEncashment: true, encashmentThreshold: 10 }, 8)).toBe(0);
    expect(encashableDays({ allowEncashment: false, encashmentThreshold: 0 }, 8)).toBe(0);
  });

  it('rounds', () => {
    expect(roundLeave(1.26, 'HALF')).toBe(1.5);
    expect(roundLeave(1.24, 'HALF')).toBe(1);
    expect(roundLeave(1.6, 'FULL')).toBe(2);
    expect(roundLeave(1.234, 'NONE')).toBe(1.23);
  });
});
