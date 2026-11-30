import { describe, it, expect } from 'vitest';
import { nextPayrollMonth, totals, validateAdditionalSalary } from '../src/modules/payroll/additionalSalary.js';
import { namedAdditionalLines, payslipLines } from '../src/modules/payroll/payslipPdf.js';

describe('additional salary validation', () => {
  const ok = { employeeId: 'e1', component: 'Performance Bonus', type: 'earning', amount: '5000', payrollMonth: '2026-11' };

  it('normalises a valid entry', () => {
    expect(validateAdditionalSalary(ok)).toMatchObject({ type: 'EARNING', amount: 5000, payrollMonth: '2026-11', isRecurring: false, toMonth: null });
  });

  it('rejects bad input', () => {
    expect(() => validateAdditionalSalary({ ...ok, type: 'GIFT' })).toThrow(/Earning or Deduction/);
    expect(() => validateAdditionalSalary({ ...ok, amount: -1 })).toThrow(/positive/);
    expect(() => validateAdditionalSalary({ ...ok, payrollMonth: '2026-13' })).toThrow(/YYYY-MM/);
    expect(() => validateAdditionalSalary({ ...ok, component: '' })).toThrow(/name/);
    expect(() => validateAdditionalSalary({ ...ok, isRecurring: true, toMonth: '2026-10' })).toThrow(/before/);
  });

  it('keeps the end month only for recurring entries', () => {
    expect(validateAdditionalSalary({ ...ok, toMonth: '2027-03' }).toMonth).toBeNull();
    expect(validateAdditionalSalary({ ...ok, isRecurring: true, toMonth: '2027-03' }).toMonth).toBe('2027-03');
  });
});

describe('totals and months', () => {
  it('sums earnings and deductions separately', () => {
    expect(
      totals([
        { id: '1', component: 'Bonus', type: 'EARNING', amount: 5000 },
        { id: '2', component: 'Incentive', type: 'EARNING', amount: 1250.5 },
        { id: '3', component: 'Recovery', type: 'DEDUCTION', amount: 700 },
      ])
    ).toEqual({ earnings: 6250.5, deductions: 700 });
    expect(totals(undefined)).toEqual({ earnings: 0, deductions: 0 });
  });

  it('next payroll month rolls over the year', () => {
    expect(nextPayrollMonth(new Date(Date.UTC(2026, 10, 30)))).toBe('2026-12');
    expect(nextPayrollMonth(new Date(Date.UTC(2026, 11, 15)))).toBe('2027-01');
  });
});

describe('payslip lines', () => {
  const breakdown = {
    additionalSalary: [
      { id: '1', component: 'Performance Bonus', type: 'EARNING', amount: 5000 },
      { id: '2', component: 'Leave Encashment (Earned Leave)', type: 'EARNING', amount: 2000 },
      { id: '3', component: 'Laptop Damage Recovery', type: 'DEDUCTION', amount: 1500 },
    ],
  };

  it('shows named lines instead of the aggregate', () => {
    const item = { basic_salary: 20000, bonus_incentive: 7000, other_deductions: 1500, calculation_breakdown_json: JSON.stringify(breakdown) };
    const { earnings, deductions } = payslipLines(item);
    expect(earnings.map((e) => e[0])).toEqual(['Basic', 'Performance Bonus', 'Leave Encashment (Earned Leave)']);
    expect(deductions.map((d) => d[0])).toEqual(['Laptop Damage Recovery']);
  });

  it('falls back to the aggregate line when a deduction was capped', () => {
    const item = { bonus_incentive: 7000, other_deductions: 900, calculation_breakdown_json: JSON.stringify(breakdown) };
    expect(namedAdditionalLines(item).deductions).toBeNull();
    expect(payslipLines(item).deductions).toEqual([['Other Deductions', 900]]);
  });
});
