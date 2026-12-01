import React, { useEffect, useState } from 'react';
import { Copy, FileSignature, Pencil, Plus, Printer, Send, Trash2, UserPlus, X } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { Badge, Button, Input, Modal, Select, Table, TableContainer, Tabs, Tbody, Td, Th, Thead, Tr, useToast } from '../../components/ui';
import { AddEditEmployeeModal } from '../../components/AddEditEmployeeModal';
import { createEmployeeInDb } from '../../services/employeeApi';
import { safeFetchJson } from '../../utils/safeFetch';
import { openPrintable } from '../../utils/print';

interface Term { title: string; description: string }
interface TermTemplate { id: string; name: string; terms: Term[] }
interface Offer {
  id: string; candidateName: string; candidateEmail: string | null; candidatePhone: string | null; designation: string; department: string | null;
  location: string | null; joiningDate: string; annualCtc: number; validUntil: string | null; signatory: string | null; terms: Term[];
  status: 'DRAFT' | 'SENT' | 'ACCEPTED' | 'DECLINED' | 'WITHDRAWN' | 'EXPIRED' | 'JOINED'; sentAt: string | null; respondedAt: string | null;
  declineReason: string | null; employeeCode: string | null; responseToken: string | null; createdAt: string;
}

async function api<T>(path: string, method = 'GET', body?: unknown): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  const r = await safeFetchJson<{ success: boolean; data: T; error?: { message?: string } }>(`/api/v1/job-offers${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  if (r.ok && r.data?.success) return { ok: true, data: r.data.data };
  return { ok: false, error: r.data?.error?.message || r.error || 'Request failed.' };
}

const inr = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;
const STATUS: Record<Offer['status'], { label: string; variant: string }> = {
  DRAFT: { label: 'Draft', variant: 'neutral' },
  SENT: { label: 'Awaiting response', variant: 'warning' },
  ACCEPTED: { label: 'Accepted', variant: 'success' },
  DECLINED: { label: 'Declined', variant: 'error' },
  WITHDRAWN: { label: 'Withdrawn', variant: 'neutral' },
  EXPIRED: { label: 'Expired', variant: 'neutral' },
  JOINED: { label: 'Joined', variant: 'info' },
};
const EMPTY = { candidateName: '', candidateEmail: '', candidatePhone: '', designation: '', department: '', location: '', joiningDate: '', annualCtc: '', validUntil: '', signatory: '', terms: [] as Term[] };
const linkFor = (token: string) => `${window.location.origin}/offer/${token}`;

/** Frappe-style job offers: offer letter with terms, candidate accepts or declines online, accepted offers become employees. */
export const JobOffersPage: React.FC = () => {
  const { showToast } = useToast();
  const navigate = useNavigate();
  const [tab, setTab] = useState('offers');
  const [offers, setOffers] = useState<Offer[]>([]);
  const [templates, setTemplates] = useState<TermTemplate[]>([]);
  const [editing, setEditing] = useState<(typeof EMPTY & { id?: string }) | null>(null);
  const [tplEditing, setTplEditing] = useState<{ id?: string; name: string; terms: Term[] } | null>(null);
  const [sentLink, setSentLink] = useState<{ link: string; note?: string; emailed: boolean } | null>(null);
  const [converting, setConverting] = useState<{ offer: Offer; prefill: Record<string, any> } | null>(null);

  const load = async () => {
    const [o, t] = await Promise.all([api<Offer[]>(''), api<TermTemplate[]>('/term-templates')]);
    if (o.ok) setOffers(o.data);
    else showToast(o.error, 'error');
    if (t.ok) setTemplates(t.data);
  };
  useEffect(() => {
    load();
  }, []);

  const done = (r: { ok: boolean }, msg: string) => {
    if (!r.ok) {
      showToast((r as any).error, 'error');
      return false;
    }
    showToast(msg, 'success');
    load();
    return true;
  };

  const saveOffer = async () => {
    if (!editing) return;
    const body = { ...editing, annualCtc: Number(editing.annualCtc), validUntil: editing.validUntil || null };
    const r = editing.id ? await api(`/${editing.id}`, 'PUT', body) : await api('', 'POST', body);
    if (done(r, 'Offer saved as draft.')) setEditing(null);
  };

  const send = async (o: Offer) => {
    const r = await api<{ link: string; emailed: boolean; emailNote?: string }>(`/${o.id}/send`, 'POST', { appOrigin: window.location.origin });
    if (!r.ok) return showToast(r.error, 'error');
    setSentLink({ link: r.data.link, note: r.data.emailNote, emailed: r.data.emailed });
    load();
  };

  const print = async (o: Offer) => {
    const err = await openPrintable(`/api/v1/print/job_offer/${o.id}?print=1`);
    if (err) showToast(err, 'error');
  };

  const startConversion = async (o: Offer) => {
    const r = await api<Record<string, any>>(`/${o.id}/prefill`);
    if (!r.ok) return showToast(r.error, 'error');
    setConverting({ offer: o, prefill: r.data });
  };

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      showToast('Link copied.', 'success');
    } catch {
      showToast('Copy the link from the box.', 'info');
    }
  };

  const e = editing;
  const t = tplEditing;

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Job Offers</h1>
          <p className="page-subtitle">Offer letters with terms. Candidates accept or decline online; accepted offers become employees.</p>
        </div>
        <div className="page-actions">
          <Button icon={<Plus size={15} />} onClick={() => setEditing({ ...EMPTY, terms: templates[0]?.terms || [] })}>New offer</Button>
        </div>
      </div>

      <Tabs
        tabs={[
          { id: 'offers', label: 'Offers', count: offers.filter((o) => o.status === 'SENT').length },
          { id: 'templates', label: 'Term templates', count: templates.length },
        ]}
        activeTab={tab}
        onChange={setTab}
      />

      <div style={{ marginTop: '1rem' }}>
        {tab === 'offers' && (
          <TableContainer>
            <Table>
              <Thead><Tr><Th>Candidate</Th><Th>Position</Th><Th>Joining</Th><Th style={{ textAlign: 'right' }}>CTC / year</Th><Th>Status</Th><Th style={{ textAlign: 'right' }}> </Th></Tr></Thead>
              <Tbody>
                {offers.length === 0 && <Tr><Td colSpan={6} style={{ textAlign: 'center', color: 'var(--text-muted)' }}>No offers yet.</Td></Tr>}
                {offers.map((o) => (
                  <Tr key={o.id}>
                    <Td><div style={{ fontWeight: 500 }}>{o.candidateName}</div><div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{o.candidateEmail || 'No e-mail'}</div></Td>
                    <Td>{o.designation}{o.department ? <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{o.department}{o.location ? ` · ${o.location}` : ''}</div> : null}</Td>
                    <Td>{o.joiningDate}</Td>
                    <Td style={{ textAlign: 'right' }}>{inr(o.annualCtc)}</Td>
                    <Td>
                      <Badge variant={STATUS[o.status].variant as any}>{STATUS[o.status].label}</Badge>
                      {o.status === 'DECLINED' && o.declineReason && <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', maxWidth: 220 }}>{o.declineReason}</div>}
                      {o.status === 'JOINED' && <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{o.employeeCode}</div>}
                    </Td>
                    <Td style={{ textAlign: 'right' }}>
                      <div style={{ display: 'flex', gap: '0.3rem', justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                        {o.status === 'DRAFT' && <Button size="sm" variant="ghost" icon={<Pencil size={14} />} onClick={() => setEditing({ ...EMPTY, ...o, candidateEmail: o.candidateEmail || '', candidatePhone: o.candidatePhone || '', department: o.department || '', location: o.location || '', validUntil: o.validUntil || '', signatory: o.signatory || '', annualCtc: String(o.annualCtc) })}>Edit</Button>}
                        <Button size="sm" variant="ghost" icon={<Printer size={14} />} onClick={() => print(o)}>Print</Button>
                        {o.status === 'DRAFT' && <Button size="sm" variant="secondary" icon={<Send size={14} />} onClick={() => send(o)}>Send</Button>}
                        {o.status === 'SENT' && o.responseToken && <Button size="sm" variant="ghost" icon={<Copy size={14} />} onClick={() => copy(linkFor(o.responseToken!))}>Link</Button>}
                        {o.status === 'ACCEPTED' && <Button size="sm" variant="secondary" icon={<UserPlus size={14} />} onClick={() => startConversion(o)}>Create employee</Button>}
                        {(o.status === 'ACCEPTED' || o.status === 'JOINED') && (
                          <Button size="sm" variant="ghost" icon={<FileSignature size={14} />} onClick={() => navigate(`/document-management/generate?offer=${o.id}`)}>
                            Appointment letter
                          </Button>
                        )}
                        {['DRAFT', 'SENT'].includes(o.status) && <Button size="sm" variant="ghost" icon={<X size={14} />} onClick={async () => done(await api(`/${o.id}/withdraw`, 'POST'), 'Offer withdrawn.')}>Withdraw</Button>}
                      </div>
                    </Td>
                  </Tr>
                ))}
              </Tbody>
            </Table>
          </TableContainer>
        )}

        {tab === 'templates' && (
          <>
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: '0.75rem' }}>
              <Button variant="secondary" icon={<Plus size={15} />} onClick={() => setTplEditing({ name: '', terms: [{ title: '', description: '' }] })}>New template</Button>
            </div>
            <TableContainer>
              <Table>
                <Thead><Tr><Th>Template</Th><Th>Terms</Th><Th style={{ textAlign: 'right' }}> </Th></Tr></Thead>
                <Tbody>
                  {templates.map((tp) => (
                    <Tr key={tp.id}>
                      <Td style={{ fontWeight: 500 }}>{tp.name}</Td>
                      <Td style={{ color: 'var(--text-secondary)' }}>{tp.terms.map((x) => x.title).join(' · ')}</Td>
                      <Td style={{ textAlign: 'right' }}>
                        <Button size="sm" variant="ghost" icon={<Pencil size={14} />} onClick={() => setTplEditing({ id: tp.id, name: tp.name, terms: tp.terms })}>Edit</Button>
                        <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} onClick={async () => done(await api(`/term-templates/${tp.id}`, 'DELETE'), 'Template deleted.')}>Delete</Button>
                      </Td>
                    </Tr>
                  ))}
                </Tbody>
              </Table>
            </TableContainer>
          </>
        )}
      </div>

      <Modal isOpen={!!e} onClose={() => setEditing(null)} title={e?.id ? 'Edit offer' : 'New offer'} maxWidth="820px"
        footer={<><Button variant="secondary" onClick={() => setEditing(null)}>Cancel</Button><Button onClick={saveOffer}>Save draft</Button></>}>
        {e && (
          <>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '0 0.75rem' }}>
              <Input label="Candidate name" required value={e.candidateName} onChange={(ev) => setEditing({ ...e, candidateName: ev.target.value })} />
              <Input label="Candidate e-mail" type="email" value={e.candidateEmail} onChange={(ev) => setEditing({ ...e, candidateEmail: ev.target.value })} />
              <Input label="Phone" value={e.candidatePhone} onChange={(ev) => setEditing({ ...e, candidatePhone: ev.target.value })} />
              <Input label="Designation" required value={e.designation} onChange={(ev) => setEditing({ ...e, designation: ev.target.value })} />
              <Input label="Department" value={e.department} onChange={(ev) => setEditing({ ...e, department: ev.target.value })} />
              <Input label="Location" value={e.location} onChange={(ev) => setEditing({ ...e, location: ev.target.value })} />
              <Input label="Joining date" type="date" required value={e.joiningDate} onChange={(ev) => setEditing({ ...e, joiningDate: ev.target.value })} />
              <Input label="Annual CTC (₹)" type="number" min={1} required value={e.annualCtc} onChange={(ev) => setEditing({ ...e, annualCtc: ev.target.value })} helperText={Number(e.annualCtc) > 0 ? `${inr(Number(e.annualCtc) / 12)} a month` : undefined} />
              <Input label="Offer valid until" type="date" value={e.validUntil} onChange={(ev) => setEditing({ ...e, validUntil: ev.target.value })} />
            </div>
            <Input label="Signed by" placeholder="e.g. Priya Sharma, Head of HR" value={e.signatory} onChange={(ev) => setEditing({ ...e, signatory: ev.target.value })} />
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'end', gap: '0.75rem' }}>
              <h4 style={{ margin: '0.25rem 0', fontSize: '0.875rem' }}>Terms</h4>
              {templates.length > 0 && (
                <Select options={[{ value: '', label: 'Load terms from template…' }, ...templates.map((tp) => ({ value: tp.id, label: tp.name }))]} value=""
                  onChange={(ev) => { const tp = templates.find((x) => x.id === ev.target.value); if (tp) setEditing({ ...e, terms: tp.terms.map((x) => ({ ...x })) }); }} />
              )}
            </div>
            {e.terms.map((term, i) => (
              <div key={i} style={{ display: 'grid', gridTemplateColumns: '1fr 2.4fr auto', gap: '0.5rem', alignItems: 'start' }}>
                <Input placeholder="Title" value={term.title} onChange={(ev) => setEditing({ ...e, terms: e.terms.map((x, j) => (j === i ? { ...x, title: ev.target.value } : x)) })} />
                <textarea className="textarea" rows={2} placeholder="Description" value={term.description} onChange={(ev) => setEditing({ ...e, terms: e.terms.map((x, j) => (j === i ? { ...x, description: ev.target.value } : x)) })} />
                <Button variant="ghost" size="sm" icon={<Trash2 size={14} />} aria-label="Remove term" onClick={() => setEditing({ ...e, terms: e.terms.filter((_, j) => j !== i) })} />
              </div>
            ))}
            <Button variant="ghost" size="sm" icon={<Plus size={14} />} onClick={() => setEditing({ ...e, terms: [...e.terms, { title: '', description: '' }] })}>Add term</Button>
          </>
        )}
      </Modal>

      <Modal isOpen={!!t} onClose={() => setTplEditing(null)} title={t?.id ? 'Edit term template' : 'New term template'} maxWidth="760px"
        footer={<><Button variant="secondary" onClick={() => setTplEditing(null)}>Cancel</Button><Button onClick={async () => { if (t && done(t.id ? await api(`/term-templates/${t.id}`, 'PUT', t) : await api('/term-templates', 'POST', t), 'Template saved.')) setTplEditing(null); }}>Save</Button></>}>
        {t && (
          <>
            <Input label="Template name" required value={t.name} onChange={(ev) => setTplEditing({ ...t, name: ev.target.value })} />
            {t.terms.map((term, i) => (
              <div key={i} style={{ display: 'grid', gridTemplateColumns: '1fr 2.4fr auto', gap: '0.5rem', alignItems: 'start' }}>
                <Input placeholder="Title" value={term.title} onChange={(ev) => setTplEditing({ ...t, terms: t.terms.map((x, j) => (j === i ? { ...x, title: ev.target.value } : x)) })} />
                <textarea className="textarea" rows={2} placeholder="Description" value={term.description} onChange={(ev) => setTplEditing({ ...t, terms: t.terms.map((x, j) => (j === i ? { ...x, description: ev.target.value } : x)) })} />
                <Button variant="ghost" size="sm" icon={<Trash2 size={14} />} aria-label="Remove term" onClick={() => setTplEditing({ ...t, terms: t.terms.filter((_, j) => j !== i) })} />
              </div>
            ))}
            <Button variant="ghost" size="sm" icon={<Plus size={14} />} onClick={() => setTplEditing({ ...t, terms: [...t.terms, { title: '', description: '' }] })}>Add term</Button>
          </>
        )}
      </Modal>

      <Modal isOpen={!!sentLink} onClose={() => setSentLink(null)} title="Offer sent" footer={<Button onClick={() => setSentLink(null)}>Done</Button>}>
        {sentLink && (
          <>
            <p style={{ marginTop: 0, fontSize: '0.875rem' }}>{sentLink.emailed ? 'The candidate has been e-mailed this link.' : sentLink.note || 'Share this link with the candidate.'}</p>
            <div style={{ display: 'flex', gap: '0.5rem' }}>
              <input className="input" readOnly value={sentLink.link} style={{ flex: 1 }} onFocus={(ev) => ev.target.select()} />
              <Button variant="secondary" icon={<Copy size={14} />} onClick={() => copy(sentLink.link)}>Copy</Button>
            </div>
            <p style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>The candidate opens it without logging in, reads the letter and accepts or declines.</p>
          </>
        )}
      </Modal>

      <AddEditEmployeeModal
        isOpen={!!converting}
        onClose={() => setConverting(null)}
        prefill={converting?.prefill || null}
        onSave={async (data) => {
          const res = await createEmployeeInDb(data);
          if (!res.success) throw new Error(res.error);
          if (converting) await api(`/${converting.offer.id}/converted`, 'POST', { employeeCode: data.employeeId });
          setConverting(null);
          showToast(`${data.fullName} added as an employee.`, 'success');
          load();
        }}
      />
    </div>
  );
};

export default JobOffersPage;
