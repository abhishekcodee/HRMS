export type PrintRecordType = 'leave_application' | 'expense_claim' | 'full_and_final' | 'lifecycle';

/**
 * Open a record's print format (company letterhead + editable template) in a new tab
 * and show the browser's print dialog, where it can also be saved as PDF.
 */
export function openPrint(recordType: PrintRecordType, id: string): Promise<string | null> {
  return openPrintable(`/api/v1/print/${recordType}/${encodeURIComponent(id)}?print=1`);
}

/** Open any printable page served by the API (authenticated) in a new tab with the print dialog. */
export async function openPrintable(path: string): Promise<string | null> {
  // Open the tab synchronously (inside the click) so pop-up blockers allow it
  const win = window.open('', '_blank');
  if (!win) return 'Allow pop-ups for this site to print.';
  win.document.write('<p style="font-family:sans-serif;padding:24px;color:#666">Preparing document…</p>');
  try {
    const token = localStorage.getItem('hrms_token') || localStorage.getItem('token');
    const tenant = localStorage.getItem('hrms_active_tenant_id');
    const res = await fetch(path, {
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(tenant ? { 'x-tenant-id': tenant } : {}) },
    });
    if (!res.ok) {
      let msg = `Could not prepare the document (${res.status}).`;
      try {
        msg = (await res.json())?.error?.message || msg;
      } catch {
        /* not JSON */
      }
      win.close();
      return msg;
    }
    const html = await res.text();
    win.document.open();
    win.document.write(html);
    win.document.close();
    return null;
  } catch {
    win.close();
    return 'Could not reach the server.';
  }
}
