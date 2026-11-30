import { describe, it, expect } from 'vitest';
import {
  DEFAULT_TEMPLATES,
  buildTasks,
  noticeShortfall,
  progress,
  sanctionTotal,
  sanitiseActivities,
  sanitiseExitInterview,
  settleAgainstAdvance,
  validateClaimLines,
} from '../src/modules/lifecycle/lifecycleRules.js';

const types = [
  { name: 'Food & Meals', maxPerClaim: 1500, requiresReceipt: false, isActive: true },
  { name: 'Travel', maxPerClaim: 0, requiresReceipt: true, isActive: true },
  { name: 'Old Type', maxPerClaim: 0, requiresReceipt: false, isActive: false },
];

describe('expense claims', () => {
  it('totals valid lines', () => {
    const r = validateClaimLines(
      [
        { expenseType: 'food & meals', expenseDate: '2026-11-20', amount: 640.5 },
        { expenseType: 'Travel', expenseDate: '2026-11-20', amount: 3200, receiptUrl: '/uploads/ticket.pdf' },
      ],
      types,
      '2026-11-30'
    );
    expect(r.total).toBe(3840.5);
    expect(r.lines[0].expenseType).toBe('Food & Meals');
  });

  it('enforces limits, receipts, dates and active types', () => {
    const t = '2026-11-30';
    expect(() => validateClaimLines([], types, t)).toThrow(/at least one/);
    expect(() => validateClaimLines([{ expenseType: 'Food & Meals', expenseDate: '2026-11-20', amount: 2000 }], types, t)).toThrow(/limited to ₹1,500/);
    expect(() => validateClaimLines([{ expenseType: 'Travel', expenseDate: '2026-11-20', amount: 100 }], types, t)).toThrow(/needs a receipt/);
    expect(() => validateClaimLines([{ expenseType: 'Food & Meals', expenseDate: '2026-12-05', amount: 100 }], types, t)).toThrow(/future/);
    expect(() => validateClaimLines([{ expenseType: 'Old Type', expenseDate: '2026-11-20', amount: 100 }], types, t)).toThrow(/expense type/);
    expect(() => validateClaimLines([{ expenseType: 'Food & Meals', expenseDate: '2026-11-20', amount: 0 }], types, t)).toThrow(/more than zero/);
  });

  it('sanctions partially, defaulting to the claimed amount', () => {
    expect(sanctionTotal([1000, 500], [800, null])).toEqual({ perLine: [800, 500], total: 1300 });
    expect(() => sanctionTotal([1000], [1200])).toThrow(/cannot be more/);
    expect(() => sanctionTotal([1000], [-1])).toThrow(/not valid/);
  });

  it('settles against an advance first', () => {
    expect(settleAgainstAdvance(3000, 5000)).toEqual({ adjusted: 3000, payable: 0 });
    expect(settleAgainstAdvance(7000, 5000)).toEqual({ adjusted: 5000, payable: 2000 });
    expect(settleAgainstAdvance(7000, 0)).toEqual({ adjusted: 0, payable: 7000 });
  });
});

describe('lifecycle', () => {
  it('builds dated tasks from a template', () => {
    const tasks = buildTasks(DEFAULT_TEMPLATES.SEPARATION, '2026-12-31');
    expect(tasks[0]).toMatchObject({ title: 'Accept resignation and confirm last working day', dueDate: '2026-12-01' });
    expect(tasks.find((t) => t.title === 'Exit interview')?.dueDate).toBe('2026-12-29');
    expect(tasks[tasks.length - 1]).toMatchObject({ title: 'Full & final settlement', dueDate: '2027-01-30' });
  });

  it('validates template activities', () => {
    expect(sanitiseActivities([{ title: 'Laptop', ownerRole: 'it', offsetDays: '2' }])).toEqual([{ title: 'Laptop', ownerRole: 'IT', offsetDays: 2 }]);
    expect(() => sanitiseActivities([])).toThrow(/at least one/);
    expect(() => sanitiseActivities([{ title: 'x', ownerRole: 'CEO' }])).toThrow(/owner/);
  });

  it('measures progress', () => {
    expect(progress([{ status: 'DONE' }, { status: 'SKIPPED' }, { status: 'PENDING' }, { status: 'PENDING' }])).toEqual({ done: 2, total: 4, percent: 50 });
    expect(progress([])).toEqual({ done: 0, total: 0, percent: 0 });
  });

  it('computes notice shortfall', () => {
    expect(noticeShortfall('2026-12-01', '2026-12-21', 30)).toBe(10);
    expect(noticeShortfall('2026-12-01', '2027-01-15', 30)).toBe(0);
  });

  it('validates exit interview answers', () => {
    expect(sanitiseExitInterview({ reason: 'Career growth', rating: '4', recommend: 'Yes', improve: '  more training ' })).toEqual({
      reason: 'Career growth', rating: 4, recommend: 'Yes', improve: 'more training',
    });
    expect(() => sanitiseExitInterview({ rating: 4 })).toThrow(/main reason/);
    expect(() => sanitiseExitInterview({ reason: 'Career growth', rating: 9 })).toThrow(/1 to 5/);
    expect(() => sanitiseExitInterview({ reason: 'Bored' })).toThrow(/options/);
  });
});
