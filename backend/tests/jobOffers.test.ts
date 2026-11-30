import { describe, it, expect } from 'vitest';
import { offerOpen, sanitiseOffer, sanitiseTerms } from '../src/modules/documentManagement/jobOffers.js';

describe('job offers', () => {
  const ok = { candidateName: ' Kavya Nair ', candidateEmail: 'kavya@example.com', designation: 'Designer', joiningDate: '2027-01-04', annualCtc: '960000.4' };

  it('normalises a valid offer', () => {
    expect(sanitiseOffer(ok)).toMatchObject({ candidateName: 'Kavya Nair', annualCtc: 960000, terms: [], validUntil: null, department: null });
  });

  it('rejects incomplete offers', () => {
    expect(() => sanitiseOffer({ ...ok, candidateName: '' })).toThrow(/name/);
    expect(() => sanitiseOffer({ ...ok, candidateEmail: 'not-an-email' })).toThrow(/e-mail/);
    expect(() => sanitiseOffer({ ...ok, joiningDate: '04/01/2027' })).toThrow(/joining date/);
    expect(() => sanitiseOffer({ ...ok, annualCtc: 0 })).toThrow(/CTC/);
    expect(() => sanitiseOffer({ ...ok, validUntil: 'soon' })).toThrow(/Valid until/);
  });

  it('cleans terms: drops empty rows, needs titles', () => {
    expect(sanitiseTerms([{ title: 'Probation', description: '6 months' }, { title: '', description: '' }])).toEqual([{ title: 'Probation', description: '6 months' }]);
    expect(() => sanitiseTerms([{ title: '', description: 'orphan' }])).toThrow(/title/);
    expect(() => sanitiseTerms('nope')).toThrow(/list/);
  });

  it('only a sent, unexpired offer can be answered', () => {
    expect(offerOpen({ status: 'SENT', valid_until: '2026-12-10' }, '2026-12-10').open).toBe(true);
    expect(offerOpen({ status: 'SENT', valid_until: '2026-12-10' }, '2026-12-11')).toMatchObject({ open: false, reason: expect.stringMatching(/expired/) });
    expect(offerOpen({ status: 'ACCEPTED' }).open).toBe(false);
    expect(offerOpen({ status: 'SENT', valid_until: null }).open).toBe(true);
  });
});
