/**
 * Document files kept in the database. A cloud host's disk is often wiped on redeploy, so files that
 * must survive (employee documents, generated PDFs) are stored as rows. Referenced as "db:<id>".
 */
import { v4 as uuidv4 } from 'uuid';
import { pool } from '../../database/index.js';

/** Kept under common database row-size limits (e.g. TiDB's default 6 MB per entry). */
export const MAX_DB_FILE_BYTES = 5 * 1024 * 1024;

export const ALLOWED_UPLOADS: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};

let ready: Promise<void> | null = null;
export function ensureFileStore(): Promise<void> {
  if (!ready) {
    ready = pool
      .query(`CREATE TABLE IF NOT EXISTS document_files (
        id VARCHAR(36) PRIMARY KEY, company_id VARCHAR(36) NULL, owner_user_id VARCHAR(36) NULL,
        file_name VARCHAR(255) NOT NULL, mime_type VARCHAR(100) NOT NULL, size_bytes INT NOT NULL,
        data LONGBLOB NOT NULL, created_by VARCHAR(36) NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        KEY idx_df_company (company_id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`)
      .then(() => undefined)
      .catch((e) => {
        ready = null;
        throw e;
      });
  }
  return ready;
}

/** PDF and images are recognised by their content, not only by the name the browser sent. */
export function sniffMime(buf: Buffer): string | null {
  if (buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (buf[0] === 0x89 && buf.subarray(1, 4).toString('latin1') === 'PNG') return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

export async function saveDbFile(f: { companyId: string | null; ownerUserId: string | null; fileName: string; data: Buffer; createdBy: string | null }): Promise<string> {
  await ensureFileStore();
  const mime = sniffMime(f.data);
  if (!mime) throw new Error('Only PDF, PNG, JPG and WEBP files can be uploaded.');
  if (f.data.length > MAX_DB_FILE_BYTES) throw new Error('The file is larger than 5 MB.');
  const id = uuidv4();
  const safeName = f.fileName.replace(/[\\/\r\n"]+/g, '_').slice(0, 200) || 'document';
  await pool.query(
    'INSERT INTO document_files (id, company_id, owner_user_id, file_name, mime_type, size_bytes, data, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [id, f.companyId, f.ownerUserId, safeName, mime, f.data.length, f.data, f.createdBy]
  );
  return `db:${id}`;
}

export async function readDbFile(ref: string | null | undefined): Promise<{ fileName: string; mime: string; data: Buffer } | null> {
  if (!ref || !ref.startsWith('db:')) return null;
  await ensureFileStore();
  const [r]: any = await pool.query('SELECT file_name, mime_type, data FROM document_files WHERE id = ?', [ref.slice(3)]);
  return r[0] ? { fileName: r[0].file_name, mime: r[0].mime_type, data: r[0].data } : null;
}

export async function deleteDbFile(ref: string | null | undefined): Promise<void> {
  if (!ref || !ref.startsWith('db:')) return;
  await ensureFileStore();
  await pool.query('DELETE FROM document_files WHERE id = ?', [ref.slice(3)]);
}

export const formatBytes = (bytes: number) =>
  bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
