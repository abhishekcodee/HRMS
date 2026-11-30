import React, { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';

interface PublicOffer {
  candidateName: string;
  designation: string;
  joiningDate: string;
  validUntil: string | null;
  status: string;
  canRespond: boolean;
  closedReason: string | null;
  company: { name: string; logo: string | null };
  letterHtml: string;
}

/** Public page (no login) where a candidate reads their offer letter and accepts or declines it. */
export const OfferResponsePage: React.FC = () => {
  const { token = '' } = useParams();
  const [offer, setOffer] = useState<PublicOffer | null>(null);
  const [error, setError] = useState('');
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [answered, setAnswered] = useState<'ACCEPTED' | 'DECLINED' | null>(null);

  useEffect(() => {
    fetch(`/api/v1/public/offers/${encodeURIComponent(token)}`)
      .then(async (r) => {
        const j = await r.json().catch(() => null);
        if (r.ok && j?.success) setOffer(j.data);
        else setError(j?.error?.message || 'This offer link is not valid.');
      })
      .catch(() => setError('Could not load the offer. Check your connection and try again.'));
  }, [token]);

  const respond = async (decision: 'accept' | 'decline') => {
    setBusy(true);
    try {
      const r = await fetch(`/api/v1/public/offers/${encodeURIComponent(token)}/respond`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision, reason }),
      });
      const j = await r.json().catch(() => null);
      if (r.ok && j?.success) setAnswered(j.data.status);
      else setError(j?.error?.message || 'Your answer could not be saved.');
    } finally {
      setBusy(false);
    }
  };

  const shell = (children: React.ReactNode) => (
    <div className="auth-shell" style={{ minHeight: '100vh', background: 'var(--bg-subtle)', padding: '2rem 1rem', overflowY: 'auto' }}>
      <div style={{ maxWidth: 860, margin: '0 auto', display: 'grid', gap: '1rem' }}>{children}</div>
    </div>
  );

  if (error && !offer) return shell(<div className="card" style={{ padding: '2rem', textAlign: 'center' }}><h1 className="page-title">Offer unavailable</h1><p className="page-subtitle">{error}</p></div>);
  if (!offer) return shell(<p style={{ textAlign: 'center', color: 'var(--text-muted)' }}>Loading your offer…</p>);

  const status = answered || offer.status;
  return shell(
    <>
      <div className="card" style={{ padding: '1.25rem 1.5rem', display: 'flex', alignItems: 'center', gap: '1rem', flexWrap: 'wrap' }}>
        {offer.company.logo && <img src={offer.company.logo} alt="" style={{ maxHeight: 40 }} />}
        <div style={{ flex: 1, minWidth: 200 }}>
          <h1 className="page-title" style={{ margin: 0 }}>Your offer from {offer.company.name}</h1>
          <p className="page-subtitle" style={{ margin: 0 }}>
            {offer.designation} · joining {offer.joiningDate}
            {offer.validUntil && status === 'SENT' ? ` · please answer by ${offer.validUntil}` : ''}
          </p>
        </div>
      </div>

      <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
        <iframe title="Offer letter" srcDoc={offer.letterHtml} style={{ width: '100%', height: 760, border: 'none', background: '#eee' }} sandbox="allow-same-origin" />
      </div>

      <div className="card" style={{ padding: '1.25rem 1.5rem' }}>
        {status === 'ACCEPTED' && <p style={{ margin: 0, color: 'var(--success-text)', fontWeight: 500 }}>You have accepted this offer. Welcome aboard! HR will be in touch about your first day.</p>}
        {status === 'DECLINED' && <p style={{ margin: 0 }}>You have declined this offer. Thank you for letting us know.</p>}
        {status === 'SENT' && !answered && offer.canRespond && (
          declining ? (
            <div style={{ display: 'grid', gap: '0.75rem' }}>
              <label className="form-label" htmlFor="decline-reason">Would you like to tell us why? (optional)</label>
              <textarea id="decline-reason" className="textarea" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
              <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'flex-end' }}>
                <button type="button" className="btn btn-secondary" onClick={() => setDeclining(false)}>Back</button>
                <button type="button" className="btn btn-danger" disabled={busy} onClick={() => respond('decline')}>Decline offer</button>
              </div>
            </div>
          ) : (
            <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'flex-end', alignItems: 'center', flexWrap: 'wrap' }}>
              <span style={{ marginRight: 'auto', fontSize: '0.875rem', color: 'var(--text-secondary)' }}>Dear {offer.candidateName}, please let us know your decision.</span>
              <button type="button" className="btn btn-secondary" onClick={() => setDeclining(true)}>Decline</button>
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => respond('accept')}>Accept offer</button>
            </div>
          )
        )}
        {status === 'SENT' && !offer.canRespond && <p style={{ margin: 0 }}>{offer.closedReason}</p>}
        {['EXPIRED', 'JOINED'].includes(status) && <p style={{ margin: 0 }}>{offer.closedReason || 'This offer is closed.'}</p>}
        {error && <p style={{ color: 'var(--error-text)', marginBottom: 0 }}>{error}</p>}
      </div>
    </>
  );
};

export default OfferResponsePage;
