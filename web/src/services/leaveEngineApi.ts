import { safeFetchJson } from '../utils/safeFetch';

export type AccrualFrequency = 'MONTHLY' | 'QUARTERLY' | 'HALF_YEARLY' | 'YEARLY';

export interface LeaveTypeConfig {
  id: string;
  code: string;
  name: string;
  color: string;
  isBuiltin: boolean;
  isActive: boolean;
  annualAllocation: number;
  isLwp: boolean;
  allowHalfDay: boolean;
  maxConsecutiveDays: number;
  applicableAfterDays: number;
  includeHolidays: boolean;
  allowNegative: boolean;
  isCarryForward: boolean;
  maxCarryForward: number;
  carryForwardExpiryDays: number;
  isEarnedLeave: boolean;
  accrualFrequency: AccrualFrequency;
  rounding: 'NONE' | 'HALF' | 'FULL';
  allowEncashment: boolean;
  encashmentThreshold: number;
  isCompensatory: boolean;
  noticeDays: number;
}

export interface LeaveTypeBalance {
  code: string;
  name: string;
  color: string;
  isBuiltin: boolean;
  isLwp: boolean;
  allocated: number;
  used: number;
  pending: number;
  remaining: number;
  encashable: number;
  periodStart: string;
  periodEnd: string;
}

export interface BlockDate {
  id: string;
  date: string;
  reason: string;
  department: string | null;
  leaveType: string | null;
}

export interface CompOffRequest {
  id: string;
  userId: string;
  employeeName: string;
  employeeCode: string;
  workDate: string;
  halfDay: boolean;
  reason: string | null;
  leaveType: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  reviewNote: string | null;
  createdAt: string;
}

export interface EncashmentRequest {
  id: string;
  userId: string;
  employeeName: string;
  employeeCode: string;
  leaveType: string;
  days: number;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  reviewNote: string | null;
  payrollMonth: string | null;
  amount: number | null;
  createdAt: string;
}

export interface LedgerEntry {
  leaveType: string;
  periodStart: string;
  entryType: string;
  days: number;
  expiresOn: string | null;
  remarks: string | null;
  createdAt: string;
}

type Result<T> = { ok: true; data: T } | { ok: false; error: string };

async function call<T>(path: string, method = 'GET', body?: unknown): Promise<Result<T>> {
  const r = await safeFetchJson<{ success: boolean; data: T; error?: { message?: string } }>(`/api/v1/leave${path}`, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (r.ok && r.data?.success) return { ok: true, data: r.data.data };
  return { ok: false, error: r.data?.error?.message || r.error || 'Request failed.' };
}

export const leaveEngineApi = {
  types: () => call<LeaveTypeConfig[]>('/types'),
  createType: (body: Partial<LeaveTypeConfig>) => call<LeaveTypeConfig>('/types', 'POST', body),
  updateType: (code: string, body: Partial<LeaveTypeConfig>) => call<LeaveTypeConfig>(`/types/${encodeURIComponent(code)}`, 'PUT', body),
  myBalances: () => call<LeaveTypeBalance[]>('/my-balances'),
  balancesFor: (userId: string) => call<LeaveTypeBalance[]>(`/balances-all/${encodeURIComponent(userId)}`),
  myLedger: () => call<LedgerEntry[]>('/allocation-ledger'),
  adjust: (body: { userId: string; leaveType: string; days: number; remarks: string }) => call<LeaveTypeBalance[]>('/allocation-adjustments', 'POST', body),
  runAccrual: () => call<{ employees: number; entries: number }>('/accrual/run', 'POST', {}),
  blockDates: () => call<BlockDate[]>('/block-dates'),
  addBlockDates: (body: { from: string; to?: string; reason: string; department?: string; leaveType?: string }) =>
    call<{ added: number }>('/block-dates', 'POST', body),
  removeBlockDate: (id: string) => call<unknown>(`/block-dates/${id}`, 'DELETE'),
  compOffs: (scope?: 'mine') => call<CompOffRequest[]>(`/compensatory${scope ? '?scope=mine' : ''}`),
  requestCompOff: (body: { workDate: string; halfDay: boolean; reason: string }) => call<{ id: string }>('/compensatory', 'POST', body),
  reviewCompOff: (id: string, action: 'approve' | 'reject', note = '') => call<unknown>(`/compensatory/${id}`, 'PATCH', { action, note }),
  encashments: (scope?: 'mine') => call<EncashmentRequest[]>(`/encashments${scope ? '?scope=mine' : ''}`),
  requestEncashment: (body: { leaveType: string; days: number }) => call<{ id: string }>('/encashments', 'POST', body),
  reviewEncashment: (id: string, action: 'approve' | 'reject', note = '') => call<unknown>(`/encashments/${id}`, 'PATCH', { action, note }),
};
