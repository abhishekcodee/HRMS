/**
 * Bulk document generation (like Frappe's bulk print / bulk e-mail):
 * one template for many employees, a combined printable page, optional e-mail to each employee.
 *
 * Mounted on the document-management router:
 *   POST /bulk-generate           { documentTypeId, templateId?, employeeIds[], sendEmail?, emailSubject?, emailMessage? }
 *   GET  /bulk                    recent batches
 *   GET  /bulk/:batchId/print     all documents of a batch as one printable page (one per sheet)
 */
import { Router, Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { pool } from '../../database/index.js';
import { AuthRequest } from '../../middleware/authMiddleware.js';
import { getTenantId } from '../../middleware/tenantMiddleware.js';
import { requirePermission } from '../../security/rbacPermissions.js';
import { getMailFrom, getSmtpTransporter, isEmailConfigured, isValidEmail } from '../../services/emailService.js';
import { logger } from '../../utils/logger.js';
import { GenerationError, generateOneDocument } from './documentWorkflowController.js';
import { wrapWithLetterhead } from './printFormats.js';
import { escapeHtml } from './templateEngine.js';

export const bulkRouter = Router();
const MAX_EMPLOYEES = 300;

let ready: Promise<void> | null = null;
function ensureSchema(): Promise<void> {
  if (!ready) {
    ready = pool
      .query(`CREATE TABLE IF NOT EXISTS document_batches (
        id VARCHAR(36) PRIMARY KEY, company_id VARCHAR(36) NULL, document_type_id VARCHAR(36) NOT NULL, document_type_name VARCHAR(150) NULL,
        created_by VARCHAR(36) NULL, total INT NOT NULL DEFAULT 0, generated INT NOT NULL DEFAULT 0, emailed INT NOT NULL DEFAULT 0,
        results_json MEDIUMTEXT NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY idx_db_company (company_id, created_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`)
      .then(() => undefined)
      .catch((e) => {
        ready = null;
        throw e;
      });
  }
  return ready;
}

const bad = (res: Response, msg: string, status = 400) => res.status(status).json({ success: false, error: { code: 'BULK_DOCUMENTS', message: msg } });

interface ResultRow {
  employeeId: string;
  employeeName?: string;
  employeeCode?: string;
  documentId?: string;
  referenceNumber?: string;
  status?: string;
  emailed?: boolean;
  emailNote?: string;
  error?: string;
}

bulkRouter.post('/bulk-generate', requirePermission('document.generate'), async (req: AuthRequest, res) => {
  await ensureSchema();
  const { documentTypeId, templateId } = req.body || {};
  const ids: string[] = Array.isArray(req.body?.employeeIds) ? Array.from(new Set(req.body.employeeIds.map(String))) : [];
  if (!documentTypeId) return bad(res, 'Choose a document type.');
  if (!ids.length) return bad(res, 'Choose at least one employee.');
  if (ids.length > MAX_EMPLOYEES) return bad(res, `At most ${MAX_EMPLOYEES} employees per batch.`);
  const sendEmail = !!req.body?.sendEmail;
  const subjectTpl = String(req.body?.emailSubject || '').trim().slice(0, 200);
  const message = String(req.body?.emailMessage || '').trim().slice(0, 5000);

  const companyId = (req.user as any)?.companyId || getTenantId(req as any);
  const anyCompany = !!req.isSuperAdmin && !(req.user as any)?.companyId;
  const [type]: any = await pool.query('SELECT name FROM document_types WHERE id = ?', [documentTypeId]);
  if (!type.length) return bad(res, 'Document type not found.', 404);

  const transporter = sendEmail ? getSmtpTransporter() : null;
  const results: ResultRow[] = [];
  for (const employeeId of ids) {
    const row: ResultRow = { employeeId };
    try {
      const doc = await generateOneDocument({ companyId, userId: req.user?.id || null, anyCompany, employeeId, documentTypeId, templateId });
      Object.assign(row, { employeeId: doc.employee.id, employeeName: doc.employee.name, employeeCode: doc.employee.code, documentId: doc.docId, referenceNumber: doc.refNumber, status: doc.status });
      if (sendEmail) {
        if (doc.status !== 'FINAL') row.emailNote = 'Not sent: waiting for approval';
        else if (!isValidEmail(doc.employee.email || '')) row.emailNote = 'Not sent: no valid e-mail address';
        else {
          try {
            const page = await wrapWithLetterhead(companyId, doc.title, doc.html);
            const subject = (subjectTpl || `${type[0].name}`).replace(/\{\{\s*employee_name\s*\}\}/g, doc.employee.name);
            await transporter!.sendMail({
              from: getMailFrom(),
              to: doc.employee.email,
              subject,
              html: `<p>Dear ${escapeHtml(doc.employee.name)},</p>${message ? `<p>${escapeHtml(message).replace(/\n/g, '<br>')}</p>` : ''}
                     <p>Your ${escapeHtml(type[0].name)} (ref. ${escapeHtml(doc.refNumber)}) is attached. You can also find it in HRMS under My Documents.</p>`,
              attachments: [{ filename: `${doc.title.replace(/[^\w\- ()]+/g, '').slice(0, 80) || 'document'}.html`, content: page, contentType: 'text/html' }],
            });
            // Without SMTP settings the transporter only logs the message: report it as not sent
            if (isEmailConfigured()) row.emailed = true;
            else row.emailNote = 'Not sent: e-mail is not set up on the server';
          } catch (err: any) {
            row.emailNote = `E-mail failed: ${err.message}`;
          }
        }
      }
    } catch (err: any) {
      row.error = err instanceof GenerationError ? err.message : 'Generation failed';
      if (!(err instanceof GenerationError)) logger.error(`Bulk generation failed for ${employeeId}`, err);
    }
    results.push(row);
  }

  const generated = results.filter((r) => r.documentId).length;
  const emailed = results.filter((r) => r.emailed).length;
  const batchId = uuidv4();
  await pool.query(
    'INSERT INTO document_batches (id, company_id, document_type_id, document_type_name, created_by, total, generated, emailed, results_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [batchId, companyId, documentTypeId, type[0].name, req.user?.id || null, ids.length, generated, emailed, JSON.stringify(results)]
  );
  res.status(201).json({ success: true, data: { batchId, total: ids.length, generated, emailed, emailConfigured: isEmailConfigured(), results } });
});

bulkRouter.get('/bulk', requirePermission('document.generate'), async (req: AuthRequest, res) => {
  await ensureSchema();
  const companyId = (req.user as any)?.companyId || getTenantId(req as any);
  const [rows]: any = await pool.query(
    `SELECT b.id, b.document_type_name AS documentType, b.total, b.generated, b.emailed, b.created_at AS createdAt, u.full_name AS createdBy
     FROM document_batches b LEFT JOIN users u ON u.id = b.created_by WHERE b.company_id <=> ? ORDER BY b.created_at DESC LIMIT 50`,
    [companyId]
  );
  res.json({ success: true, data: rows });
});

bulkRouter.get('/bulk/:batchId/print', requirePermission('document.generate'), async (req: AuthRequest, res) => {
  await ensureSchema();
  const companyId = (req.user as any)?.companyId || getTenantId(req as any);
  const [b]: any = await pool.query('SELECT * FROM document_batches WHERE id = ? AND company_id <=> ?', [req.params.batchId, companyId]);
  if (!b.length) return bad(res, 'Batch not found.', 404);
  const results: ResultRow[] = JSON.parse(b[0].results_json || '[]');
  const ids = results.map((r) => r.documentId).filter(Boolean) as string[];
  if (!ids.length) return bad(res, 'No documents were generated in this batch.', 404);
  const [docs]: any = await pool.query(`SELECT id, html_snapshot FROM documents WHERE id IN (${ids.map(() => '?').join(',')})`, ids);
  const byId = new Map(docs.map((d: any) => [d.id, d.html_snapshot]));
  const body = ids.filter((id) => byId.has(id)).map((id) => String(byId.get(id)));
  const page = await wrapWithLetterhead(companyId, `${b[0].document_type_name} (${ids.length})`, body, { autoPrint: req.query.print === '1' });
  res.type('html').send(page);
});
