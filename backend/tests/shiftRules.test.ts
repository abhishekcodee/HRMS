import { describe, it, expect } from 'vitest';
import {
  ShiftType,
  attributePunchDate,
  crossesMidnight,
  evaluateShiftDay,
  normaliseClock,
  sanitiseShift,
  shiftHours,
  shiftWindow,
} from '../src/modules/attendance/shifts/shiftRules.js';

const base = {
  lateGraceMinutes: 15,
  earlyExitGraceMinutes: 15,
  halfDayBelowHours: 6,
  absentBelowHours: 3,
  checkinBeforeMinutes: 60,
  checkoutAfterMinutes: 180,
};
const day: ShiftType = { id: 'd', name: 'General', startTime: '09:00', endTime: '18:00', ...base };
const night: ShiftType = { id: 'n', name: 'Night', startTime: '22:00', endTime: '06:00', ...base, halfDayBelowHours: 5 };

describe('clock and window helpers', () => {
  it('normalises 12h and 24h clocks', () => {
    expect(normaliseClock('9:30')).toBe('09:30');
    expect(normaliseClock('9:30 pm')).toBe('21:30');
    expect(normaliseClock('12:00 AM')).toBe('00:00');
    expect(normaliseClock('25:00')).toBeNull();
  });

  it('knows night shifts', () => {
    expect(crossesMidnight(night)).toBe(true);
    expect(crossesMidnight(day)).toBe(false);
    expect(shiftHours(night)).toBe(8);
    expect(shiftWindow(night, '2026-12-01')).toEqual({
      start: '2026-12-01 22:00:00',
      end: '2026-12-02 06:00:00',
      from: '2026-12-01 21:00:00',
      to: '2026-12-02 09:00:00',
    });
  });
});

describe('evaluateShiftDay', () => {
  it('marks on-time present with overtime', () => {
    const r = evaluateShiftDay(day, '2026-12-01', ['2026-12-01 08:55:00', '2026-12-01 19:00:00']);
    expect(r).toMatchObject({ status: 'PRESENT', clockIn: '08:55', clockOut: '19:00', lateMinutes: 0, earlyExitMinutes: 0, overtimeHours: 1.08 });
  });

  it('respects the late grace period', () => {
    expect(evaluateShiftDay(day, '2026-12-01', ['2026-12-01 09:14:00', '2026-12-01 18:05:00'])!.status).toBe('PRESENT');
    expect(evaluateShiftDay(day, '2026-12-01', ['2026-12-01 09:40:00', '2026-12-01 18:05:00'])).toMatchObject({ status: 'LATE', lateMinutes: 40 });
  });

  it('detects early exit', () => {
    expect(evaluateShiftDay(day, '2026-12-01', ['2026-12-01 09:00:00', '2026-12-01 17:20:00'])).toMatchObject({ status: 'EARLY_LEAVING', earlyExitMinutes: 40 });
  });

  it('applies half-day and absent thresholds on hours worked', () => {
    expect(evaluateShiftDay(day, '2026-12-01', ['2026-12-01 09:00:00', '2026-12-01 13:00:00'])!.status).toBe('HALF_DAY');
    expect(evaluateShiftDay(day, '2026-12-01', ['2026-12-01 09:00:00', '2026-12-01 10:30:00'])!.status).toBe('ABSENT');
  });

  it('flags a single punch as missing punch', () => {
    expect(evaluateShiftDay(day, '2026-12-01', ['2026-12-01 09:00:00'])).toMatchObject({ status: 'MISSING_PUNCH', clockOut: null, workHours: 0 });
  });

  it('ignores punches outside the shift window', () => {
    expect(evaluateShiftDay(day, '2026-12-01', ['2026-12-01 06:00:00', '2026-12-01 23:30:00'])).toBeNull();
  });

  it('handles a night shift across midnight', () => {
    const punches = ['2026-12-01 21:55:00', '2026-12-02 06:10:00', '2026-12-02 21:58:00'];
    const r = evaluateShiftDay(night, '2026-12-01', punches);
    expect(r).toMatchObject({ status: 'PRESENT', clockIn: '21:55', clockOut: '06:10', workHours: 8.25, punchCount: 2 });
  });
});

describe('attributePunchDate', () => {
  it('gives an early-morning punch to last night\'s shift', () => {
    expect(attributePunchDate('2026-12-02 06:10:00', night)).toBe('2026-12-01');
    expect(attributePunchDate('2026-12-02 21:58:00', night)).toBe('2026-12-02');
    expect(attributePunchDate('2026-12-02 06:10:00', day)).toBe('2026-12-02');
    expect(attributePunchDate('2026-12-02 06:10:00', null)).toBe('2026-12-02');
  });
});

describe('sanitiseShift', () => {
  it('fills defaults and validates', () => {
    expect(sanitiseShift({ name: 'Morning', startTime: '7:00 AM', endTime: '3:00 PM' })).toMatchObject({
      startTime: '07:00', endTime: '15:00', lateGraceMinutes: 15, halfDayBelowHours: 6, absentBelowHours: 3, checkinBeforeMinutes: 60,
    });
    expect(() => sanitiseShift({ name: 'X', startTime: '09:00', endTime: '09:00' })).toThrow(/same/);
    expect(() => sanitiseShift({ name: 'X', startTime: '09:00', endTime: '18:00', halfDayBelowHours: 2, absentBelowHours: 4 })).toThrow(/absent threshold/);
    expect(() => sanitiseShift({ name: '', startTime: '09:00', endTime: '18:00' })).toThrow(/name/);
  });
});
