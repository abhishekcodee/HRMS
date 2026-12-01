import React, { useState, useEffect } from 'react';
import { Badge, Button } from '../../components/ui';
import { Download } from 'lucide-react';
import { DocumentsChecklist } from '../../components/documents/DocumentsChecklist';

function getAuthHeaders() {
  const token = localStorage.getItem('hrms_token') || localStorage.getItem('token');
  return {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

export const EmployeeLockerPage: React.FC = () => {
  const [documents, setDocuments] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedCategory, setSelectedCategory] = useState('ALL');

  useEffect(() => {
    loadLocker();
  }, []);

  const [downloadError, setDownloadError] = useState<string | null>(null);

  /** Fetches the letter with the login token and opens it in a new tab (where it can be printed or saved as PDF). */
  const openDocument = async (doc: any) => {
    setDownloadError(null);
    // Open the tab right away (inside the click) so pop-up blockers allow it, then load the letter into it
    const tab = window.open('', '_blank');
    try {
      const res = await fetch(`/api/v1/document-management/${doc.id}/download`, { headers: getAuthHeaders() });
      if (!res.ok) {
        const json = await res.json().catch(() => null);
        throw new Error(json?.error?.message || 'The document could not be opened.');
      }
      const type = res.headers.get('Content-Type') || '';
      if (!/text\/html|application\/pdf/.test(type)) throw new Error('This document has no printable file yet.');
      const url = URL.createObjectURL(await res.blob());
      if (tab) tab.location.href = url;
      else window.location.href = url;
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (err: any) {
      tab?.close();
      setDownloadError(err.message || 'The document could not be opened.');
    }
  };

  const loadLocker = async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/v1/document-management/locker', { headers: getAuthHeaders() });
      const json = await res.json();
      if (json.success && Array.isArray(json.data)) {
        setDocuments(json.data);
      }
    } catch (err) {
      console.error('Failed to load employee locker:', err);
    } finally {
      setLoading(false);
    }
  };

  const categories = ['ALL', 'Joining & Recruitment', 'Employee Certificates', 'Performance & Growth', 'Transfer & Movements', 'Exit & Offboarding'];

  const filteredDocs = selectedCategory === 'ALL'
    ? documents
    : documents.filter((d) => d.categoryName === selectedCategory);

  return (
    <div className="dc-page">
      <div className="page-header">
        <div>
          <h1 className="page-title">My Documents</h1>
          <p className="page-subtitle">Documents HR needs from you, and the letters HR has issued to you.</p>
        </div>
      </div>

      <div className="dc-card">
        <div className="dc-card__head"><h3>Documents I give HR</h3></div>
        <div className="dc-card__body"><DocumentsChecklist /></div>
      </div>

      <div className="dc-card">
        <div className="dc-card__head">
          <h3>Letters from HR</h3>
          <select className="dc-input" value={selectedCategory} onChange={(e) => setSelectedCategory(e.target.value)} aria-label="Category">
            {categories.map((cat) => (
              <option key={cat} value={cat}>{cat === 'ALL' ? 'All categories' : cat}</option>
            ))}
          </select>
        </div>
        {downloadError && (
          <div role="alert" style={{ margin: '12px 14px 0', padding: '10px 14px', borderRadius: '8px', background: 'var(--error-bg)', color: 'var(--error-text)', fontSize: '13px' }}>
            {downloadError}
          </div>
        )}
        <div className="dc-scroll">
          <table className="dc-list">
            <thead>
              <tr><th>Document</th><th>Category</th><th>Reference</th><th>Issued</th><th /></tr>
            </thead>
            <tbody>
              {filteredDocs.map((doc) => (
                <tr key={doc.id}>
                  <td style={{ fontWeight: 500 }}>{doc.title}</td>
                  <td><Badge variant="neutral">{doc.categoryName}</Badge></td>
                  <td><code style={{ fontSize: '11px' }}>{doc.referenceNumber}</code></td>
                  <td>{doc.createdAt ? new Date(doc.createdAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '–'}</td>
                  <td className="dc-num">
                    <Button variant="secondary" size="sm" onClick={() => openDocument(doc)} icon={<Download size={14} />}>
                      View / Print
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {loading ? <div className="dc-empty">Loading…</div> : !filteredDocs.length && <div className="dc-empty">No letters in this category yet.</div>}
        </div>
      </div>
    </div>
  );
};

export default EmployeeLockerPage;
