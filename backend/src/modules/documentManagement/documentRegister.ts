/**
 * Document register: every letter and certificate the company has issued, from the template
 * workflow (documents table: wizard, bulk, smart templates) and the Document Generator
 * (generated_hr_documents), in one company-scoped list with a timeline per document.
 *   GET /document-management/register?q=&type=&status=&source=&from=&to=
 *   GET /document-management/register/:source/:id
 */
import { Response } from 'express';
import { pool } from '../../database/index.js';
import { AuthRequest } from '../../middleware/authMiddleware.js';
import { getTenantId } from '../../middleware/tenantMiddleware.js';

export type Source = 'template' | 'generator';

const GENERATOR_NAMES: Record<string, string> = {
  APPOINTMENT_LETTER: 'Appointment Letter',
  OFFER_LETTER: 'Offer Letter',
  LEAVING_CERTIFICATE: 'Leaving Certificate',
  EXPERIENCE_CERTIFICATE: 'Experience Certificate',
  RELIEVING_LETTER: 'Relieving Letter',
  SALARY_CERTIFICATE: 'Salary Certificate',
  PAYSLIP: 'Pay Slip',
  WARNING_LETTER: 'Warning Letter',
};

/** One status vocabulary for both sources (Frappe-style indicator words). */
export function normaliseStatus(source: Source, raw: string | null | undefined): 'Draft' | 'Pending approval' | 'Issued' | 'Rejected' | 'Cancelled' {
  const s = String(raw || '').toUpperCase();
  if (s === 'SUBMITTED' || s === 'PENDING_APPROVAL') return 'Pending approval';
  if (s === 'REJECTED') return 'Rejected';
  if (s === 'CANCELLED' || s === 'REVOKED') return 'Cancelled';
  if (s === 'DRAFT') return 'Draft';
  return 'Issued'; // FINAL, SIGNED, GENERATED, ...
}

const scope = (req: AuthRequest) => {
  const superGlobal = !!req.isSuperAdmin && !(req as any).tenantId;
  return { superGlobal, companyId: getTenantId(req as any) };
};

async function rows(sql: string, params: any[]) {
  try {
    const [r]: any = await pool.query(sql, params);
    return r as any[];
  } catch {
    return []; // a source table may not exist on an older database
  }
}

export async function listRegister(req: AuthRequest, res: Response) {
  const { superGlobal, companyId } = scope(req);
  const where = superGlobal ? '1=1' : 'x.company_id <=> ?';
  const p = superGlobal ? [] : [companyId];
  const template = await rows(
    `SELECT x.id, 'template' AS source, x.title, COALESCE(t.name, 'Document') AS typeName, COALESCE(t.code, '') AS typeCode,
            x.status, x.reference_number AS reference, u.id AS employeeUserId, u.full_name AS employeeName, u.employee_id AS employeeCode,
            x.created_at AS createdAt, g.full_name AS createdBy,
            (x.html_snapshot IS NOT NULL OR x.pdf_path IS NOT NULL) AS hasFile
     FROM documents x LEFT JOIN document_types t ON t.id = x.document_type_id
     LEFT JOIN users u ON u.id = x.employee_id LEFT JOIN users g ON g.id = x.generated_by
     WHERE ${where} ORDER BY x.created_at DESC LIMIT 2000`,
    p
  );
  const generator = await rows(
    `SELECT x.id, 'generator' AS source, x.document_type AS typeCode, x.status, x.template_version AS version,
            x.user_id AS employeeUserId, x.employee_name AS employeeName, x.employee_code AS employeeCode,
            x.created_at AS createdAt, g.full_name AS createdBy, (x.file_path LIKE 'db:%') AS hasFile
     FROM generated_hr_documents x LEFT JOIN users g ON g.id = x.generated_by
     WHERE ${where} ORDER BY x.created_at DESC LIMIT 2000`,
    p
  );
  let all = [
    ...template.map((r) => ({ ...r, hasFile: !!Number(r.hasFile), status: normaliseStatus('template', r.status), rawStatus: r.status })),
    ...generator.map((r) => {
      const typeName = GENERATOR_NAMES[r.typeCode] || String(r.typeCode).replace(/_/g, ' ');
      return {
        ...r,
        typeName,
        title: `${typeName}${r.version > 1 ? ` (v${r.version})` : ''}`,
        reference: null,
        hasFile: !!Number(r.hasFile),
        status: normaliseStatus('generator', r.status),
        rawStatus: r.status,
      };
    }),
  ].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  const types = Array.from(new Set(all.map((r) => r.typeName))).sort();
  const monthStart = new Date();
  monthStart.setDate(1);
  monthStart.setHours(0, 0, 0, 0);
  const summary = {
    total: all.length,
    thisMonth: all.filter((r) => new Date(r.createdAt) >= monthStart).length,
    pending: all.filter((r) => r.status === 'Pending approval').length,
    employees: new Set(all.map((r) => r.employeeUserId || r.employeeCode).filter(Boolean)).size,
  };

  const q = String(req.query.q || '').trim().toLowerCase();
  const { type, status, source, from, to } = req.query as Record<string, string>;
  all = all.filter(
    (r) =>
      (!q || `${r.title} ${r.employeeName} ${r.employeeCode} ${r.reference || ''}`.toLowerCase().includes(q)) &&
      (!type || r.typeName === type) &&
      (!status || r.status === status) &&
      (!source || r.source === source) &&
      (!from || new Date(r.createdAt) >= new Date(`${from}T00:00:00`)) &&
      (!to || new Date(r.createdAt) <= new Date(`${to}T23:59:59`))
  );
  res.json({ success: true, data: { rows: all.slice(0, 500), matched: all.length, summary, types } });
}

export async function getRegisterEntry(req: AuthRequest, res: Response) {
  const { superGlobal, companyId } = scope(req);
  const source = req.params.source as Source;
  const id = req.params.id;
  const companyCheck = superGlobal ? '' : 'AND x.company_id <=> ?';
  const params = superGlobal ? [id] : [id, companyId];
  const timeline: { at: string; label: string; by?: string | null; note?: string | null }[] = [];

  if (source === 'template') {
    const [d] = await rows(
      `SELECT x.id, x.title, x.status, x.reference_number AS reference, x.template_version_number AS templateVersion, x.created_at AS createdAt,
              x.approved_at AS approvedAt, x.signed_at AS signedAt, x.document_hash AS hash, x.metadata_json AS metadata,
              t.name AS typeName, t.requires_approval AS requiresApproval, u.full_name AS employeeName, u.employee_id AS employeeCode,
              g.full_name AS createdBy, (x.html_snapshot IS NOT NULL OR x.pdf_path IS NOT NULL) AS hasFile
       FROM documents x LEFT JOIN document_types t ON t.id = x.document_type_id LEFT JOIN users u ON u.id = x.employee_id
       LEFT JOIN users g ON g.id = x.generated_by WHERE x.id = ? ${companyCheck}`,
      params
    );
    if (!d) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Document not found.' } });
    timeline.push({ at: d.createdAt, label: 'Created', by: d.createdBy });
    const approvals = await rows(
      `SELECT a.status, a.comments, a.action_at AS actionAt, a.created_at AS createdAt, u.full_name AS approver
       FROM document_approvals a LEFT JOIN users u ON u.id = a.approver_user_id WHERE a.document_id = ? ORDER BY a.step_order, a.created_at`,
      [id]
    );
    for (const a of approvals) {
      if (a.status === 'PENDING') timeline.push({ at: a.createdAt, label: 'Sent for approval' });
      else timeline.push({ at: a.actionAt || a.createdAt, label: a.status === 'APPROVED' ? 'Approved' : 'Rejected', by: a.approver, note: a.comments });
    }
    if (d.signedAt) timeline.push({ at: d.signedAt, label: 'Signed' });
    return res.json({
      success: true,
      data: {
        source, id: d.id, title: d.title, typeName: d.typeName || 'Document', status: normaliseStatus('template', d.status), rawStatus: d.status,
        reference: d.reference, employeeName: d.employeeName, employeeCode: d.employeeCode, createdAt: d.createdAt, createdBy: d.createdBy,
        hasFile: !!Number(d.hasFile), canApprove: normaliseStatus('template', d.status) === 'Pending approval',
        fields: [
          ['Reference', d.reference],
          ['Template version', d.templateVersion ? `v${d.templateVersion}` : null],
          ['Fingerprint', d.hash ? String(d.hash).slice(0, 16) : null],
        ].filter(([, v]) => v),
        timeline: timeline.sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime()),
      },
    });
  }

  if (source === 'generator') {
    const [d] = await rows(
      `SELECT x.*, g.full_name AS createdByName FROM generated_hr_documents x LEFT JOIN users g ON g.id = x.generated_by WHERE x.id = ? ${companyCheck}`,
      params
    );
    if (!d) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Document not found.' } });
    const typeName = GENERATOR_NAMES[d.document_type] || d.document_type;
    // every version issued to this employee for this document type
    const versions = await rows(
      `SELECT x.id, x.template_version AS version, x.created_at AS createdAt, g.full_name AS createdBy, (x.file_path LIKE 'db:%') AS hasFile
       FROM generated_hr_documents x LEFT JOIN users g ON g.id = x.generated_by
       WHERE x.document_type = ? AND (x.user_id = ? OR x.employee_code = ?) ${superGlobal ? '' : 'AND x.company_id <=> ?'} ORDER BY x.created_at`,
      superGlobal ? [d.document_type, d.user_id, d.employee_code] : [d.document_type, d.user_id, d.employee_code, companyId]
    );
    for (const v of versions) timeline.push({ at: v.createdAt, label: `Version ${v.version || 1} issued${v.id === d.id ? ' (this one)' : ''}`, by: v.createdBy });
    let salary: any = null;
    try {
      salary = d.salary_details_json ? JSON.parse(d.salary_details_json) : null;
    } catch {
      salary = null;
    }
    return res.json({
      success: true,
      data: {
        source, id: d.id, title: `${typeName}${d.template_version > 1 ? ` (v${d.template_version})` : ''}`, typeName,
        status: normaliseStatus('generator', d.status), rawStatus: d.status, reference: null,
        employeeName: d.employee_name, employeeCode: d.employee_code, createdAt: d.created_at, createdBy: d.createdByName,
        hasFile: String(d.file_path || '').startsWith('db:'), canApprove: false,
        fields: [
          ['Designation', d.designation],
          ['Department', d.department],
          ['Letter date', d.document_date],
          ['Joining date', d.joining_date],
          ['Leaving date', d.leaving_date],
          ['Relieving date', d.relieving_date],
          ['Monthly gross', salary?.monthlyGross ? `₹${Number(salary.monthlyGross).toLocaleString('en-IN')}` : null],
          ['Signed by', [d.hr_name, d.hr_designation].filter(Boolean).join(', ') || null],
          ['Version', `v${d.template_version || 1}`],
        ].filter(([, v]) => v),
        timeline,
      },
    });
  }
  res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Unknown document source.' } });
}
