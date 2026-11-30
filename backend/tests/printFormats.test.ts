import { describe, it, expect } from 'vitest';
import { DEFAULT_FORMATS, RECORD_TYPES } from '../src/modules/documentManagement/printFormats.js';
import { renderTemplate, validateTemplate } from '../src/modules/documentManagement/templateEngine.js';

describe('default print formats', () => {
  for (const type of Object.keys(RECORD_TYPES) as (keyof typeof RECORD_TYPES)[]) {
    it(`${type} is valid and renders without data`, () => {
      expect(validateTemplate(DEFAULT_FORMATS[type])).toBeNull();
      expect(() => renderTemplate(DEFAULT_FORMATS[type], {})).not.toThrow();
    });
  }

  it('expense claim lists lines, totals and amount in words', () => {
    const html = renderTemplate(DEFAULT_FORMATS.EXPENSE_CLAIM, {
      employee: { name: 'Asha', code: 'E1' },
      claim: { title: 'Visit', created: '2026-11-28', status: 'APPROVED', total_claimed: 1500, total_sanctioned: 1200, advance_adjusted: 0, payable: 1200,
        lines: [{ date: '2026-11-20', type: 'Food', amount: 1500, sanctioned: 1200 }] },
    });
    expect(html).toContain('₹1,500.00');
    expect(html).toContain('One Thousand Two Hundred Rupees Only');
    expect(html).not.toContain('Settled against advance');
  });

  it('checklist shows done and pending activities', () => {
    const html = renderTemplate(DEFAULT_FORMATS.LIFECYCLE, {
      employee: { name: 'Sneha', code: 'E7' },
      process: { kind: 'SEPARATION', date: '2026-12-31', done: 1, total: 2, tasks: [{ title: 'Return laptop', owner: 'IT', due: '2026-12-31', status: 'DONE' }, { title: 'F&F', owner: 'FINANCE', due: '2027-01-30', status: 'PENDING' }] },
    });
    expect(html).toContain('Exit Checklist');
    expect(html).toContain('✔ Done');
    expect(html).toContain('F&amp;F');
  });
});
