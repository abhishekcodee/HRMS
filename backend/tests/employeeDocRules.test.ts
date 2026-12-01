import { describe, it, expect } from 'vitest';
import {
  DocType,
  cleanUpload,
  expiryState,
  removalOutcome,
  reviewError,
  summarise,
  uploadStatus,
  withMissing,
} from '../src/modules/documents/employeeDocRules.js';
import { sniffMime } from '../src/modules/documents/fileStore.js';

const pan: DocType = { id: 'pan', name: 'PAN Card', isRequired: true, hasNumber: true, hasExpiry: false };
const passport: DocType = { id: 'pp', name: 'Passport', isRequired: false, hasNumber: true, hasExpiry: true };
const today = '2026-06-15';

describe('employee document rules', () => {
  it('adds Missing rows only for required types not given', () => {
    const rows = withMissing([], [pan, passport]);
    expect(rows).toEqual([{ documentTypeId: 'pan', status: 'Missing' }]);
    expect(withMissing([{ documentTypeId: 'pan', status: 'Submitted' }], [pan, passport])).toHaveLength(1);
  });

  it('HR upload for someone else is verified; self upload goes to review', () => {
    expect(uploadStatus(true)).toBe('Verified');
    expect(uploadStatus(false)).toBe('Submitted');
  });

  it('validates number and expiry against the type', () => {
    expect(cleanUpload(pan, { documentNumber: ' ABCDE1234F ', expiryDate: '2030-01-01' }, today)).toEqual({ documentNumber: 'ABCDE1234F', expiryDate: null });
    expect(() => cleanUpload(passport, { expiryDate: '2026-01-01' }, today)).toThrow(/expired/);
    expect(() => cleanUpload(passport, { expiryDate: '15/06/2030' }, today)).toThrow(/not valid/);
  });

  it('review needs a file, a reviewer other than the owner, and remarks to reject', () => {
    const row = { documentTypeId: 'pan', status: 'Submitted' as const, hasFile: true };
    expect(reviewError(row, 'Verified', '', false, 'PAN')).toBeNull();
    expect(reviewError(row, 'Rejected', ' ', false, 'PAN')).toMatch(/what is wrong/);
    expect(reviewError(row, 'Verified', '', true, 'PAN')).toMatch(/own/);
    expect(reviewError({ ...row, hasFile: false }, 'Verified', '', false, 'PAN')).toMatch(/not been uploaded/);
    expect(reviewError(row, 'Pending', '', false, 'PAN')).toMatch(/only be verified or rejected/);
  });

  it('employee removes only unverified uploads; a requested one goes back to Pending', () => {
    expect(removalOutcome({ documentTypeId: 'pan', status: 'Verified', verifiedOn: '2026-01-01' }, false)).toHaveProperty('error');
    expect(removalOutcome({ documentTypeId: 'pan', status: 'Submitted' }, false)).toEqual({ action: 'delete' });
    expect(removalOutcome({ documentTypeId: 'pan', status: 'Rejected', dueDate: '2026-07-01' }, false)).toEqual({ action: 'reset' });
    expect(removalOutcome({ documentTypeId: 'pan', status: 'Verified' }, true)).toEqual({ action: 'delete' });
  });

  it('tracks expiry and summarises what is due', () => {
    expect(expiryState('2026-06-01', today)).toBe('expired');
    expect(expiryState('2026-07-01', today)).toBe('expiring');
    expect(expiryState('2027-07-01', today)).toBe('valid');
    expect(expiryState(null, today)).toBeNull();
    const s = summarise(
      [
        { documentTypeId: 'a', status: 'Missing' },
        { documentTypeId: 'b', status: 'Rejected' },
        { documentTypeId: 'c', status: 'Submitted' },
        { documentTypeId: 'd', status: 'Verified', expiryDate: '2026-06-20' },
        { documentTypeId: 'e', status: 'Verified', expiryDate: '2026-01-20' },
      ],
      today
    );
    expect(s).toMatchObject({ due: 2, inReview: 1, expiring: 1, expired: 1 });
  });

  it('recognises file types by content', () => {
    expect(sniffMime(Buffer.from('%PDF-1.7 ...'))).toBe('application/pdf');
    expect(sniffMime(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d]))).toBe('image/png');
    expect(sniffMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(sniffMime(Buffer.from('<html>hi</html>'))).toBeNull();
  });
});
