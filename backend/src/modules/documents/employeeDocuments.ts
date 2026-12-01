/**
 * Employee documents with verification, mounted at /api/v1/employee-documents.
 * Modelled on Frappe HRMS Employee Document / Employee Document Type and the Employee Profile
 * documents workflow (own implementation). Rules live in employeeDocRules.ts.
 *
 *   GET    /types                         document types of the company (everyone)
 *   POST   /types, PUT /types/:id, DELETE /types/:id      (HR)
 *   GET    /mine                          the signed-in employee's checklist
 *   GET    /employee/:userId              one employee's checklist (HR, or the employee)
 *   POST   /upload   (multipart file, documentTypeId, documentNumber?, expiryDate?, employeeId?)
 *   POST   /review   { employeeId, documentTypeId, status: Verified|Rejected, remarks? }   (HR)
 *   POST   /request  { employeeId, documentTypeId, dueDate? }                            (HR)
 *   POST   /remove   { documentTypeId, employeeId? }
 *   GET    /register?q=&department=       compliance per employee (HR)
 *   GET    /review-queue                  uploads waiting for HR (HR)
 *   GET    /expiring?days=30              verified documents expired or expiring soon (HR)
 * Files are downloaded through GET /api/v1/documents/:rowId/download (owner or HR of the company).
 */
import { Router, Response } from 'express';
import multer from 'multer';
import { v4 as uuidv4 } from 'uuid';
import { pool } from '../../database/index.js';
import { AuthRequest } from '../../middleware/authMiddleware.js';
import { getTenantId } from '../../middleware/tenantMiddleware.js';
import { isHr, requireHr } from '../../security/accessControl.js';
import { logger } from '../../utils/logger.js';
import { insertInAppNotification } from '../notifications/notificationsController.js';
import { MAX_DB_FILE_BYTES, deleteDbFile, formatBytes, saveDbFile } from './fileStore.js';
import {
  DocRow,
  DocType,
  cleanUpload,
  expiryState,
  removalOutcome,
  reviewError,
  summarise,
  uploadStatus,
  withMissing,
} from './employeeDocRules.js';

export const employeeDocumentsRouter = Router();
// Express 4 does not catch rejected promises: route errors become a 500 instead of a hanging request.
for (const m of ['get', 'post', 'put', 'delete'] as const) {
  const original = (employeeDocumentsRouter as any)[m].bind(employeeDocumentsRouter);
  (employeeDocumentsRouter as any)[m] = (path: string, ...handlers: any[]) =>
    original(
      path,
      ...handlers.map((h) => (req: any, res: any, next: any) => {
        try {
          const out = h(req, res, next);
          if (out && typeof out.catch === 'function') out.catch((err: any) => fail(res, err));
        } catch (err) {
          fail(res, err);
        }
      })
    );
}
function fail(res: Response, err: any) {
  logger.error(`Employee documents: ${err?.message || err}`);
  if (!res.headersSent) res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Something went wrong. Please try again.' } });
}
const today = () => new Date().toISOString().slice(0, 10);
const bad = (res: Response, msg: string, status = 400) => res.status(status).json({ success: false, error: { code: 'EMPLOYEE_DOCUMENTS', message: msg } });

let ready: Promise<void> | null = null;
export function ensureSchema(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      await pool.query(`CREATE TABLE IF NOT EXISTS employee_document_types (
        id VARCHAR(36) PRIMARY KEY, company_id VARCHAR(36) NULL, name VARCHAR(100) NOT NULL, description VARCHAR(500) NULL,
        is_required TINYINT(1) NOT NULL DEFAULT 0, has_number TINYINT(1) NOT NULL DEFAULT 0, has_expiry TINYINT(1) NOT NULL DEFAULT 0,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        UNIQUE KEY uq_edt_company_name (company_id, name)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
      // Existing uploads keep their data; the new columns describe typed, reviewable documents.
      // Older uploads had no review step, so they count as on file.
      for (const sql of [
        'ALTER TABLE employee_documents ADD COLUMN document_type_id VARCHAR(36) NULL',
        "ALTER TABLE employee_documents ADD COLUMN status VARCHAR(12) NOT NULL DEFAULT 'Verified'",
        'ALTER TABLE employee_documents ADD COLUMN document_number VARCHAR(100) NULL',
        'ALTER TABLE employee_documents ADD COLUMN expiry_date VARCHAR(10) NULL',
        'ALTER TABLE employee_documents ADD COLUMN due_date VARCHAR(10) NULL',
        'ALTER TABLE employee_documents ADD COLUMN remarks VARCHAR(500) NULL',
        'ALTER TABLE employee_documents ADD COLUMN verified_on VARCHAR(10) NULL',
        'ALTER TABLE employee_documents ADD COLUMN verified_by VARCHAR(36) NULL',
        'ALTER TABLE employee_documents ADD COLUMN updated_at DATETIME NULL',
        'ALTER TABLE employee_documents MODIFY file_url TEXT NULL',
      ]) {
        try {
          await pool.query(sql);
        } catch (err: any) {
          if (err?.errno !== 1060) logger.warn(`Employee documents schema: ${err.message}`);
        }
      }
    })().catch((e) => {
      ready = null;
      throw e;
    });
  }
  return ready;
}

employeeDocumentsRouter.use(async (_req, _res, next) => {
  try {
    await ensureSchema();
    next();
  } catch (err) {
    next(err);
  }
});

/* ---------------- Types ---------------- */

const DEFAULT_TYPES: [string, boolean, boolean, boolean, string][] = [
  ['Aadhaar Card', true, true, false, 'Proof of identity and address'],
  ['PAN Card', true, true, false, 'Needed for income tax (TDS)'],
  ['Bank Proof (Cancelled Cheque / Passbook)', true, false, false, 'For salary credit'],
  ['Photograph', true, false, false, 'Recent passport-size photo'],
  ['Educational Certificates', false, false, false, 'Highest qualification'],
  ['Previous Employment Relieving Letter', false, false, false, 'From the last employer'],
  ['Passport', false, true, true, ''],
  ['Driving Licence', false, true, true, ''],
];

async function companyOf(req: AuthRequest): Promise<string | null> {
  if (isHr(req)) return getTenantId(req as any);
  const [r]: any = await pool.query('SELECT company_id FROM users WHERE id = ?', [req.user!.id]);
  return r[0]?.company_id ?? null;
}

async function listTypes(companyId: string | null): Promise<(DocType & { description: string | null; inUse: number })[]> {
  let [rows]: any = await pool.query('SELECT * FROM employee_document_types WHERE company_id <=> ? ORDER BY is_required DESC, name', [companyId]);
  if (!rows.length) {
    for (const [name, req, num, exp, desc] of DEFAULT_TYPES) {
      await pool.query(
        'INSERT IGNORE INTO employee_document_types (id, company_id, name, description, is_required, has_number, has_expiry) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [uuidv4(), companyId, name, desc || null, req ? 1 : 0, num ? 1 : 0, exp ? 1 : 0]
      );
    }
    [rows] = await pool.query('SELECT * FROM employee_document_types WHERE company_id <=> ? ORDER BY is_required DESC, name', [companyId]);
  }
  const [use]: any = await pool.query(
    'SELECT document_type_id, COUNT(*) AS n FROM employee_documents WHERE company_id <=> ? AND document_type_id IS NOT NULL GROUP BY document_type_id',
    [companyId]
  );
  const inUse = new Map(use.map((u: any) => [u.document_type_id, Number(u.n)]));
  return rows.map((r: any) => ({
    id: r.id, name: r.name, description: r.description, isRequired: !!r.is_required, hasNumber: !!r.has_number, hasExpiry: !!r.has_expiry,
    inUse: inUse.get(r.id) || 0,
  }));
}

employeeDocumentsRouter.get('/types', async (req: AuthRequest, res) => {
  res.json({ success: true, data: await listTypes(await companyOf(req)) });
});

async function saveType(req: AuthRequest, res: Response, id?: string) {
  const name = String(req.body?.name || '').trim();
  if (!name || name.length > 100) return bad(res, 'Give the document type a name (up to 100 characters).');
  const values = [
    name, String(req.body?.description || '').trim().slice(0, 500) || null,
    req.body?.isRequired ? 1 : 0, req.body?.hasNumber ? 1 : 0, req.body?.hasExpiry ? 1 : 0,
  ];
  const companyId = getTenantId(req as any);
  try {
    if (id) {
      const [r]: any = await pool.query(
        'UPDATE employee_document_types SET name = ?, description = ?, is_required = ?, has_number = ?, has_expiry = ? WHERE id = ? AND company_id <=> ?',
        [...values, id, companyId]
      );
      if (!r.affectedRows) return bad(res, 'Document type not found.', 404);
    } else {
      await pool.query(
        'INSERT INTO employee_document_types (id, company_id, name, description, is_required, has_number, has_expiry) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [uuidv4(), companyId, ...values]
      );
    }
  } catch (err: any) {
    if (err?.errno === 1062) return bad(res, `"${name}" already exists.`);
    throw err;
  }
  res.json({ success: true, data: await listTypes(companyId) });
}
employeeDocumentsRouter.post('/types', requireHr, (req: AuthRequest, res) => saveType(req, res));
employeeDocumentsRouter.put('/types/:id', requireHr, (req: AuthRequest, res) => saveType(req, res, req.params.id));
employeeDocumentsRouter.delete('/types/:id', requireHr, async (req: AuthRequest, res) => {
  const companyId = getTenantId(req as any);
  const [used]: any = await pool.query('SELECT COUNT(*) AS n FROM employee_documents WHERE document_type_id = ?', [req.params.id]);
  if (Number(used[0].n) > 0) return bad(res, 'Employees already have documents of this type. Make it optional instead of deleting it.');
  const [r]: any = await pool.query('DELETE FROM employee_document_types WHERE id = ? AND company_id <=> ?', [req.params.id, companyId]);
  if (!r.affectedRows) return bad(res, 'Document type not found.', 404);
  res.json({ success: true, data: await listTypes(companyId) });
});

/* ---------------- Checklists ---------------- */

interface Person {
  id: string;
  name: string;
  code: string;
  companyId: string | null;
}

async function person(id: string): Promise<Person | null> {
  const [r]: any = await pool.query('SELECT id, full_name AS name, employee_id AS code, company_id AS companyId FROM users WHERE id = ? OR employee_id = ? LIMIT 1', [id, id]);
  return r[0] || null;
}

/** The target employee, if the caller may act on them: themselves, or HR of their company. */
async function target(req: AuthRequest, idOrCode?: string | null): Promise<{ p: Person; asHr: boolean } | { error: string; status: number }> {
  const own = req.user!.id;
  const p = await person(String(idOrCode || own));
  if (!p) return { error: 'Employee not found.', status: 404 };
  if (p.id === own) return { p, asHr: false };
  if (!isHr(req)) return { error: 'You can only manage your own documents.', status: 403 };
  const superGlobal = !!req.isSuperAdmin && !(req as any).tenantId;
  if (!superGlobal && p.companyId !== getTenantId(req as any)) return { error: 'Employee not found in your company.', status: 404 };
  return { p, asHr: true };
}

async function rowsFor(userId: string) {
  const [rows]: any = await pool.query(
    `SELECT id, document_type_id, title, document_type, status, document_number, expiry_date, due_date, remarks, verified_on,
            file_url, file_size, uploaded_at, updated_at
     FROM employee_documents WHERE user_id = ? ORDER BY uploaded_at`,
    [userId]
  );
  return rows;
}


async function checklist(p: Person, viewerIsHr: boolean) {
  const types = await listTypes(p.companyId);
  const typeById = new Map(types.map((t) => [t.id, t]));
  const raw = await rowsFor(p.id);
  const typed: DocRow[] = [];
  const other: any[] = [];
  for (const r of raw) {
    const base = {
      id: r.id,
      documentTypeId: r.document_type_id,
      status: r.status,
      documentNumber: r.document_number,
      expiryDate: r.expiry_date,
      dueDate: r.due_date,
      verifiedOn: r.verified_on,
      hasFile: !!r.file_url,
    };
    if (r.document_type_id && typeById.has(r.document_type_id)) typed.push({ ...base, remarks: r.remarks, fileSize: r.file_size, updatedAt: r.updated_at || r.uploaded_at } as any);
    else other.push({ id: r.id, title: r.title, category: r.document_type, fileSize: r.file_size, uploadedAt: r.uploaded_at, hasFile: !!r.file_url });
  }
  const t = today();
  const documents = withMissing(typed, types).map((d: any) => {
    const type = typeById.get(d.documentTypeId)!;
    return {
      ...d,
      documentType: type.name,
      isRequired: type.isRequired,
      hasNumber: type.hasNumber,
      hasExpiry: type.hasExpiry,
      documentNumber: d.documentNumber ?? null,
      expiry: d.status === 'Verified' ? expiryState(d.expiryDate, t) : null,
    };
  });
  return { employee: { id: p.id, name: p.name, code: p.code }, documents, other, summary: summarise(documents as DocRow[], t), types };
}

employeeDocumentsRouter.get('/mine', async (req: AuthRequest, res) => {
  const p = await person(req.user!.id);
  if (!p) return bad(res, 'Employee not found.', 404);
  res.json({ success: true, data: { ...(await checklist(p, false)), canManage: false } });
});

employeeDocumentsRouter.get('/employee/:userId', async (req: AuthRequest, res) => {
  const t = await target(req, req.params.userId);
  if ('error' in t) return bad(res, t.error, t.status);
  res.json({ success: true, data: { ...(await checklist(t.p, t.asHr)), canManage: t.asHr } });
});

/* ---------------- Upload / review / request / remove ---------------- */

const memoryUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_DB_FILE_BYTES, files: 1 } });
function receiveFile(req: AuthRequest, res: Response, next: () => void) {
  memoryUpload.single('file')(req as any, res as any, (err: any) => {
    if (!err) return next();
    bad(res, err?.code === 'LIMIT_FILE_SIZE' ? 'The file is larger than 5 MB.' : 'The file could not be received. Please try again.');
  });
}

async function typeFor(companyId: string | null, id: string) {
  return (await listTypes(companyId)).find((x) => x.id === id) || null;
}

async function rowOf(userId: string, typeId: string) {
  const [r]: any = await pool.query('SELECT * FROM employee_documents WHERE user_id = ? AND document_type_id = ? LIMIT 1', [userId, typeId]);
  return r[0] || null;
}

async function notify(userId: string, title: string, message: string, link: string) {
  try {
    await insertInAppNotification({ userId, type: 'DOCUMENT', title, message, link });
  } catch {
    /* notifications are best effort */
  }
}

employeeDocumentsRouter.post('/upload', receiveFile, async (req: AuthRequest, res) => {
  const file = (req as any).file as Express.Multer.File | undefined;
  if (!file) return bad(res, 'Choose a file to upload.');
  const t = await target(req, req.body?.employeeId);
  if ('error' in t) return bad(res, t.error, t.status);
  const type = await typeFor(t.p.companyId, String(req.body?.documentTypeId || ''));
  if (!type) return bad(res, 'Choose a document type.');
  let fields;
  try {
    fields = cleanUpload(type, req.body || {}, today());
  } catch (err: any) {
    return bad(res, err.message);
  }
  let ref: string;
  try {
    ref = await saveDbFile({ companyId: t.p.companyId, ownerUserId: t.p.id, fileName: file.originalname, data: file.buffer, createdBy: req.user!.id });
  } catch (err: any) {
    return bad(res, err.message);
  }
  const status = uploadStatus(t.asHr);
  const verifiedOn = status === 'Verified' ? today() : null;
  const existing = await rowOf(t.p.id, type.id);
  if (existing) {
    await pool.query(
      `UPDATE employee_documents SET file_url = ?, file_size = ?, document_number = ?, expiry_date = ?, status = ?, verified_on = ?, verified_by = ?,
         remarks = NULL, title = ?, updated_at = NOW() WHERE id = ?`,
      [ref, formatBytes(file.size), fields.documentNumber, fields.expiryDate, status, verifiedOn, verifiedOn ? req.user!.id : null, type.name, existing.id]
    );
    if (existing.file_url && existing.file_url !== ref) await deleteDbFile(existing.file_url);
  } else {
    await pool.query(
      `INSERT INTO employee_documents (id, user_id, company_id, title, document_type, document_type_id, file_url, file_size, document_number, expiry_date, status, verified_on, verified_by, updated_at)
       VALUES (?, ?, ?, ?, 'Employee Document', ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
      [uuidv4(), t.p.id, t.p.companyId, type.name, type.id, ref, formatBytes(file.size), fields.documentNumber, fields.expiryDate, status, verifiedOn, verifiedOn ? req.user!.id : null]
    );
  }
  if (!t.asHr) {
    // let HR know something is waiting for review
    const [hr]: any = await pool.query(`SELECT id FROM users WHERE company_id <=> ? AND role IN ('admin', 'employer') AND LOWER(status) = 'active' LIMIT 5`, [t.p.companyId]);
    for (const h of hr) await notify(h.id, 'Document to review', `${t.p.name} uploaded ${type.name}.`, '/document-management/employee-documents');
  }
  res.status(201).json({ success: true, data: await checklist(t.p, t.asHr) });
});

employeeDocumentsRouter.post('/review', requireHr, async (req: AuthRequest, res) => {
  const t = await target(req, req.body?.employeeId);
  if ('error' in t) return bad(res, t.error, t.status);
  const type = await typeFor(t.p.companyId, String(req.body?.documentTypeId || ''));
  if (!type) return bad(res, 'Document type not found.', 404);
  const row = await rowOf(t.p.id, type.id);
  const status = String(req.body?.status || '');
  const remarks = String(req.body?.remarks || '').slice(0, 500);
  const err = reviewError(row ? { documentTypeId: type.id, status: row.status, hasFile: !!row.file_url } : undefined, status, remarks, !t.asHr, type.name);
  if (err) return bad(res, err, err.startsWith('You cannot') ? 403 : 400);
  await pool.query(
    'UPDATE employee_documents SET status = ?, verified_on = ?, verified_by = ?, remarks = ?, updated_at = NOW() WHERE id = ?',
    [status, status === 'Verified' ? today() : null, status === 'Verified' ? req.user!.id : null, remarks.trim() || null, row.id]
  );
  await notify(
    t.p.id,
    status === 'Verified' ? `${type.name} verified` : `${type.name} needs a fix`,
    status === 'Verified' ? `HR verified your ${type.name}.` : `HR sent back your ${type.name}: ${remarks.trim()}`,
    '/my-documents'
  );
  res.json({ success: true, data: await checklist(t.p, true) });
});

employeeDocumentsRouter.post('/request', requireHr, async (req: AuthRequest, res) => {
  const t = await target(req, req.body?.employeeId);
  if ('error' in t) return bad(res, t.error, t.status);
  if (!t.asHr) return bad(res, 'You cannot ask yourself for documents.', 403);
  const type = await typeFor(t.p.companyId, String(req.body?.documentTypeId || ''));
  if (!type) return bad(res, 'Document type not found.', 404);
  const due = req.body?.dueDate ? String(req.body.dueDate) : null;
  if (due && !/^\d{4}-\d{2}-\d{2}$/.test(due)) return bad(res, 'Due date is not valid.');
  const row = await rowOf(t.p.id, type.id);
  if (row) {
    await pool.query("UPDATE employee_documents SET status = 'Pending', due_date = ?, remarks = NULL, updated_at = NOW() WHERE id = ?", [due, row.id]);
  } else {
    await pool.query(
      `INSERT INTO employee_documents (id, user_id, company_id, title, document_type, document_type_id, file_url, file_size, status, due_date, updated_at)
       VALUES (?, ?, ?, ?, 'Employee Document', ?, NULL, NULL, 'Pending', ?, NOW())`,
      [uuidv4(), t.p.id, t.p.companyId, type.name, type.id, due]
    );
  }
  await notify(t.p.id, `${type.name} requested`, `HR asked you to upload ${type.name}${due ? ` by ${due}` : ''}.`, '/my-documents');
  res.json({ success: true, data: await checklist(t.p, true) });
});

employeeDocumentsRouter.post('/remove', async (req: AuthRequest, res) => {
  const t = await target(req, req.body?.employeeId);
  if ('error' in t) return bad(res, t.error, t.status);
  const type = await typeFor(t.p.companyId, String(req.body?.documentTypeId || ''));
  if (!type) return bad(res, 'Document type not found.', 404);
  const row = await rowOf(t.p.id, type.id);
  if (!row) return bad(res, `${type.name} is not on the record.`, 404);
  const outcome = removalOutcome({ documentTypeId: type.id, status: row.status, dueDate: row.due_date, verifiedOn: row.verified_on }, t.asHr);
  if ('error' in outcome) return bad(res, outcome.error, 403);
  if (outcome.action === 'delete') await pool.query('DELETE FROM employee_documents WHERE id = ?', [row.id]);
  else {
    await pool.query(
      "UPDATE employee_documents SET file_url = NULL, file_size = NULL, document_number = NULL, expiry_date = NULL, status = 'Pending', remarks = NULL, updated_at = NOW() WHERE id = ?",
      [row.id]
    );
  }
  await deleteDbFile(row.file_url);
  res.json({ success: true, data: await checklist(t.p, t.asHr) });
});

/* ---------------- HR overviews ---------------- */

employeeDocumentsRouter.get('/register', requireHr, async (req: AuthRequest, res) => {
  const companyId = getTenantId(req as any);
  const types = await listTypes(companyId);
  const q = String(req.query.q || '').trim().toLowerCase();
  const dept = String(req.query.department || '');
  const [people]: any = await pool.query(
    `SELECT u.id, u.full_name AS name, u.employee_id AS code, ep.department_name AS department, ep.designation
     FROM users u LEFT JOIN employee_profiles ep ON ep.user_id = u.id
     WHERE u.company_id <=> ? AND LOWER(u.status) = 'active' AND u.role <> 'super_admin' ORDER BY u.full_name LIMIT 2000`,
    [companyId]
  );
  const [rows]: any = await pool.query(
    `SELECT user_id, document_type_id, status, expiry_date, due_date FROM employee_documents WHERE company_id <=> ? AND document_type_id IS NOT NULL`,
    [companyId]
  );
  const byUser = new Map<string, DocRow[]>();
  for (const r of rows) {
    if (!byUser.has(r.user_id)) byUser.set(r.user_id, []);
    byUser.get(r.user_id)!.push({ documentTypeId: r.document_type_id, status: r.status, expiryDate: r.expiry_date, dueDate: r.due_date });
  }
  const t = today();
  const data = people
    .filter((p: any) => (!q || `${p.name} ${p.code}`.toLowerCase().includes(q)) && (!dept || p.department === dept))
    .map((p: any) => {
      const all = withMissing(byUser.get(p.id) || [], types) as DocRow[];
      const s = summarise(all, t);
      return { userId: p.id, name: p.name, code: p.code, department: p.department, designation: p.designation, ...s, total: all.length };
    });
  const totals = data.reduce(
    (a: any, r: any) => ({
      employees: a.employees + 1,
      complete: a.complete + (r.due === 0 && r.inReview === 0 ? 1 : 0),
      due: a.due + r.due,
      inReview: a.inReview + r.inReview,
      expiring: a.expiring + r.expiring,
      expired: a.expired + r.expired,
    }),
    { employees: 0, complete: 0, due: 0, inReview: 0, expiring: 0, expired: 0 }
  );
  res.json({ success: true, data: { rows: data, totals, requiredTypes: types.filter((x) => x.isRequired).length } });
});

employeeDocumentsRouter.get('/review-queue', requireHr, async (req: AuthRequest, res) => {
  const [rows]: any = await pool.query(
    `SELECT d.id, d.user_id AS userId, u.full_name AS name, u.employee_id AS code, d.document_type_id AS documentTypeId, d.title AS documentType,
            d.document_number AS documentNumber, d.expiry_date AS expiryDate, d.file_size AS fileSize, COALESCE(d.updated_at, d.uploaded_at) AS uploadedAt
     FROM employee_documents d JOIN users u ON u.id = d.user_id
     WHERE d.company_id <=> ? AND d.status = 'Submitted' AND d.document_type_id IS NOT NULL AND d.user_id <> ?
     ORDER BY uploadedAt LIMIT 500`,
    [getTenantId(req as any), req.user!.id]
  );
  res.json({ success: true, data: rows });
});

employeeDocumentsRouter.get('/expiring', requireHr, async (req: AuthRequest, res) => {
  const days = Math.min(365, Math.max(1, Number(req.query.days) || 30));
  const limit = new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
  const [rows]: any = await pool.query(
    `SELECT d.id, d.user_id AS userId, u.full_name AS name, u.employee_id AS code, d.document_type_id AS documentTypeId, d.title AS documentType,
            d.document_number AS documentNumber, d.expiry_date AS expiryDate
     FROM employee_documents d JOIN users u ON u.id = d.user_id
     WHERE d.company_id <=> ? AND d.status = 'Verified' AND d.expiry_date IS NOT NULL AND d.expiry_date <> '' AND d.expiry_date <= ?
     ORDER BY d.expiry_date LIMIT 500`,
    [getTenantId(req as any), limit]
  );
  const t = today();
  res.json({ success: true, data: rows.map((r: any) => ({ ...r, state: expiryState(r.expiryDate, t, days) })) });
});
