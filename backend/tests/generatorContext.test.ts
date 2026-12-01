import { describe, it, expect } from 'vitest';
import { clock, shiftHours, workingDaysText } from '../src/modules/documents/generatorContext.js';
import { cleanTemplateContent } from '../src/modules/documents/generatorTemplates.js';

describe('document generator helpers', () => {
  it('formats shift times and hours, across midnight too', () => {
    expect(clock('09:00')).toBe('9:00 AM');
    expect(clock('18:30')).toBe('6:30 PM');
    expect(clock('00:15')).toBe('12:15 AM');
    expect(shiftHours('09:00', '18:00')).toBe(9);
    expect(shiftHours('22:00', '06:00')).toBe(8);
  });

  it('describes working days from weekly offs', () => {
    expect(workingDaysText([0])).toBe('Monday to Saturday');
    expect(workingDaysText([0, 6])).toBe('Monday to Friday');
    expect(workingDaysText([0], true)).toBe('Monday to Saturday (second and fourth Saturdays off)');
    expect(workingDaysText([3])).toBe('Monday, Tuesday, Thursday, Friday, Saturday, Sunday');
  });

  it('keeps only wording fields in a template', () => {
    const c = cleanTemplateContent({ letterTitle: 'X', employeeName: 'leak', customClauses: [{ title: 'T', text: 'B', extra: 1 }], includeSalaryAnnexure: 'yes' });
    expect(c).toEqual({ letterTitle: 'X', customClauses: [{ title: 'T', text: 'B', enabled: true }] });
  });
});
