/**
 * Turns rendered A4 pages (elements with class "a4-page") into a real PDF in the browser, so the
 * PDF is exactly what the preview shows. Libraries load only when a PDF is made.
 */
export async function pagesToPdf(root: HTMLElement): Promise<Blob> {
  const [{ jsPDF }, html2canvas] = await Promise.all([import('jspdf'), import('html2canvas').then((m) => m.default)]);
  const found = Array.from(root.querySelectorAll<HTMLElement>('.a4-page'));
  const pages = found.length ? found : [root];
  const pdf = new jsPDF({ unit: 'mm', format: 'a4', compress: true });
  for (let i = 0; i < pages.length; i++) {
    const canvas = await html2canvas(pages[i], { scale: 1.6, useCORS: true, backgroundColor: '#ffffff', logging: false });
    if (i > 0) pdf.addPage();
    // keep the page's proportions inside A4 (210 x 297 mm)
    const ratio = canvas.height / canvas.width;
    const h = Math.min(297, 210 * ratio);
    pdf.addImage(canvas.toDataURL('image/jpeg', 0.9), 'JPEG', 0, 0, 210, h, undefined, 'FAST');
  }
  return pdf.output('blob');
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

export function saveBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/** Wait until React has painted (two animation frames) and web fonts are ready. */
export async function afterPaint() {
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  try {
    await (document as any).fonts?.ready;
  } catch {
    /* ignore */
  }
}
