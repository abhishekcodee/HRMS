/**
 * Reusable wording for the Document Generator (title, subject, opening, clauses, closing and
 * options), saved per company and document type. Employee data is never stored in a template.
 *   GET    /document-management/generator/templates?type=APPOINTMENT_LETTER
 *   POST   /document-management/generator/templates   { documentType, name, content, isDefault? }
 *   PUT    /document-management/generator/templates/:id
 *   DELETE /document-management/generator/templates/:id
 */
import { Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { pool } from '../../database/index.js';
import { AuthRequest } from '../../middleware/authMiddleware.js';
import { getTenantId } from '../../middleware/tenantMiddleware.js';

let ready: Promise<void> | null = null;
function ensure() {
  if (!ready) {
    ready = pool
      .query(`CREATE TABLE IF NOT EXISTS generator_templates (
        id VARCHAR(36) PRIMARY KEY, company_id VARCHAR(36) NULL, document_type VARCHAR(50) NOT NULL, name VARCHAR(120) NOT NULL,
        content_json MEDIUMTEXT NOT NULL, is_default TINYINT(1) NOT NULL DEFAULT 0, created_by VARCHAR(36) NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        KEY idx_gt_company_type (company_id, document_type)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`)
      .then(() => undefined)
      .catch((e) => {
        ready = null;
        throw e;
      });
  }
  return ready;
}

const bad = (res: Response, message: string, status = 400) => res.status(status).json({ success: false, error: { code: 'TEMPLATE', message } });

/** Only the wording fields are kept, as plain strings / booleans / clause lists, with size limits. */
export function cleanTemplateContent(raw: any) {
  const c = raw && typeof raw === 'object' ? raw : {};
  const str = (v: any, max = 5000) => (typeof v === 'string' ? v.slice(0, max) : undefined);
  const clauses = Array.isArray(c.customClauses)
    ? c.customClauses.slice(0, 60).map((x: any) => ({ title: String(x?.title ?? '').slice(0, 200), text: String(x?.text ?? '').slice(0, 8000), enabled: x?.enabled !== false }))
    : undefined;
  const out: Record<string, any> = {
    letterTitle: str(c.letterTitle, 200),
    customSubject: str(c.customSubject, 500),
    customOpeningText: str(c.customOpeningText),
    customClosingText: str(c.customClosingText),
    probationPeriod: str(c.probationPeriod, 100),
    mainTasks: str(c.mainTasks),
    conductRating: str(c.conductRating, 200),
    purposeText: str(c.purposeText, 500),
    includeSalaryAnnexure: typeof c.includeSalaryAnnexure === 'boolean' ? c.includeSalaryAnnexure : undefined,
    customClauses: clauses,
  };
  Object.keys(out).forEach((k) => out[k] === undefined && delete out[k]);
  return out;
}

const rowOut = (r: any) => ({ id: r.id, documentType: r.document_type, name: r.name, isDefault: !!r.is_default, content: JSON.parse(r.content_json), updatedAt: r.updated_at });

export async function listGeneratorTemplates(req: AuthRequest, res: Response) {
  await ensure();
  const params: any[] = [getTenantId(req as any)];
  let sql = 'SELECT * FROM generator_templates WHERE company_id <=> ?';
  if (req.query.type) {
    sql += ' AND document_type = ?';
    params.push(String(req.query.type));
  }
  const [rows]: any = await pool.query(`${sql} ORDER BY is_default DESC, name`, params);
  res.json({ success: true, data: rows.map(rowOut) });
}

export async function saveGeneratorTemplate(req: AuthRequest, res: Response) {
  await ensure();
  const companyId = getTenantId(req as any);
  const name = String(req.body?.name || '').trim().slice(0, 120);
  const documentType = String(req.body?.documentType || '').trim().slice(0, 50);
  if (!name) return bad(res, 'Give the template a name.');
  if (!/^[A-Z_]+$/.test(documentType)) return bad(res, 'Choose a document type.');
  const content = JSON.stringify(cleanTemplateContent(req.body?.content));
  if (content.length > 200_000) return bad(res, 'The template is too long.');
  const isDefault = req.body?.isDefault ? 1 : 0;
  const id = req.params.id || uuidv4();
  if (req.params.id) {
    const [r]: any = await pool.query('UPDATE generator_templates SET name = ?, content_json = ?, is_default = ? WHERE id = ? AND company_id <=> ?', [name, content, isDefault, id, companyId]);
    if (!r.affectedRows) return bad(res, 'Template not found.', 404);
  } else {
    await pool.query('INSERT INTO generator_templates (id, company_id, document_type, name, content_json, is_default, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)', [
      id, companyId, documentType, name, content, isDefault, req.user!.id,
    ]);
  }
  // one default per company and document type (Frappe's is_default on Appointment Letter Template)
  if (isDefault) await pool.query('UPDATE generator_templates SET is_default = 0 WHERE company_id <=> ? AND document_type = ? AND id <> ?', [companyId, documentType, id]);
  const [rows]: any = await pool.query('SELECT * FROM generator_templates WHERE id = ?', [id]);
  res.status(req.params.id ? 200 : 201).json({ success: true, data: rowOut(rows[0]) });
}

export async function deleteGeneratorTemplate(req: AuthRequest, res: Response) {
  await ensure();
  const [r]: any = await pool.query('DELETE FROM generator_templates WHERE id = ? AND company_id <=> ?', [req.params.id, getTenantId(req as any)]);
  if (!r.affectedRows) return bad(res, 'Template not found.', 404);
  res.json({ success: true });
}
