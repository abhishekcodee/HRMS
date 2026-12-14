import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Crosshair, ExternalLink, MapPin, Pencil, Plus, RefreshCw, ShieldCheck, Users, X } from 'lucide-react';
import '../styles/payroll.css';
import { API_BASE_URL, getAuthHeaders } from '../config/api';
import {
  AttendanceLocation,
  GeofenceSettings,
  PunchAttempt,
  REASON_LABELS,
  formatDistance,
  geofenceApi,
  mapsLink,
  osmEmbedUrl,
  parseCoordinates,
} from '../services/geofenceApi';

type Msg = { ok: boolean; text: string } | null;

/** Readable link colour on both light and dark themes. */
const linkStyle: React.CSSProperties = { color: 'var(--primary-400)', fontWeight: 600, whiteSpace: 'nowrap' };

/** Close a dialog with the Escape key. */
function useEscape(onClose: () => void) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [onClose]);
}

const todayLocal = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/**
 * HR screen for geo-fenced mobile attendance:
 * company rules, work locations (pin + radius), who may punch where, and the punch-attempts report.
 */
export const GeoAttendancePage: React.FC = () => {
  const [settings, setSettings] = useState<GeofenceSettings | null>(null);
  const [locations, setLocations] = useState<AttendanceLocation[]>([]);
  const [showInactive, setShowInactive] = useState(false);
  const [editing, setEditing] = useState<AttendanceLocation | 'new' | null>(null);
  const [assigning, setAssigning] = useState<AttendanceLocation | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [s, l] = await Promise.all([geofenceApi.getSettings(), geofenceApi.listLocations(showInactive)]);
      setSettings(s);
      setLocations(l);
    } catch (e: any) {
      setMsg({ ok: false, text: e.message });
    } finally {
      setLoading(false);
    }
  }, [showInactive]);
  useEffect(() => { load(); }, [load]);

  const activeCount = locations.filter((l) => l.isActive).length;

  const toggleActive = async (loc: AttendanceLocation) => {
    try {
      if (loc.isActive) {
        if (!window.confirm(`Turn off "${loc.name}"? Employees will no longer be able to punch there.`)) return;
        const r = await geofenceApi.deactivateLocation(loc.id);
        setMsg({ ok: true, text: r.message || 'Location turned off.' });
      } else {
        await geofenceApi.updateLocation(loc.id, { isActive: true });
        setMsg({ ok: true, text: `"${loc.name}" turned back on.` });
      }
      load();
    } catch (e: any) {
      setMsg({ ok: false, text: e.message });
    }
  };

  return (
    <div className="pp-page">
      <div className="pp-head">
        <div>
          <h1 className="pp-title"><MapPin size={22} color="var(--primary-400)" /> Mobile &amp; GPS punches</h1>
          <p className="pp-sub">Choose where employees may clock in from the mobile app. Punches outside these locations are refused when geo-fencing is on.</p>
        </div>
        <div className="pp-row">
          <button className="pp-btn" onClick={load} disabled={loading}><RefreshCw size={16} /> Refresh</button>
          <button className="pp-btn pp-btn-primary" onClick={() => setEditing('new')}><Plus size={16} /> Add location</button>
        </div>
      </div>

      {msg && (
        <div className={`pp-banner ${msg.ok ? 'pp-banner-ok' : 'pp-banner-err'}`} role="status">
          {msg.text}
          <button className="pp-btn pp-btn-ghost pp-btn-sm" style={{ marginLeft: 8 }} onClick={() => setMsg(null)} aria-label="Dismiss"><X size={14} /></button>
        </div>
      )}

      {settings && (
        <SettingsCard settings={settings} activeCount={activeCount} onSaved={(s, text) => { setSettings(s); setMsg({ ok: true, text }); }} onError={(text) => setMsg({ ok: false, text })} />
      )}

      <div className="pp-card">
        <div className="pp-row" style={{ marginBottom: 12 }}>
          <div style={{ fontWeight: 700, color: 'var(--text-primary)' }}>Work locations</div>
          <span className="pp-badge pp-badge-blue">{activeCount} active</span>
          <span className="pp-spacer" />
          <label className="pp-check" style={{ fontSize: 13 }}>
            <input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} /> Show turned-off locations
          </label>
        </div>
        {locations.length === 0 ? (
          <div className="pp-small" style={{ padding: '12px 0' }}>
            {loading ? 'Loading…' : 'No locations yet. Add your office, plant, store or client site, then turn on geo-fencing above.'}
          </div>
        ) : (
          <div className="pp-cards" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(300px, 100%), 1fr))', gap: 12 }}>
            {locations.map((loc) => (
              <div key={loc.id} className="pp-card" style={{ padding: 14, opacity: loc.isActive ? 1 : 0.6 }}>
                <div className="pp-row" style={{ alignItems: 'flex-start' }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 700, color: 'var(--text-primary)' }}>{loc.name}</div>
                    {loc.address && <div className="pp-small" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{loc.address}</div>}
                  </div>
                  {loc.isActive ? <span className="pp-badge pp-badge-green">On</span> : <span className="pp-badge pp-badge-grey">Off</span>}
                </div>
                <div className="pp-small" style={{ margin: '8px 0' }}>
                  Radius <b>{formatDistance(loc.radiusM)}</b> ·{' '}
                  {loc.allEmployees ? 'All employees' : `${loc.assignedCount ?? 0} assigned employee${loc.assignedCount === 1 ? '' : 's'}`} ·{' '}
                  <a href={mapsLink(loc.latitude, loc.longitude)} target="_blank" rel="noopener noreferrer" style={linkStyle}>View on map <ExternalLink size={11} /></a>
                </div>
                <div className="pp-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                  <button className="pp-btn pp-btn-sm" onClick={() => setEditing(loc)}><Pencil size={14} /> Edit</button>
                  {!loc.allEmployees && <button className="pp-btn pp-btn-sm" onClick={() => setAssigning(loc)}><Users size={14} /> Employees</button>}
                  <button className="pp-btn pp-btn-sm pp-btn-ghost" onClick={() => toggleActive(loc)}>{loc.isActive ? 'Turn off' : 'Turn on'}</button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <PunchAttemptsCard />

      {editing && (
        <LocationModal
          location={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={(text, created) => {
            setEditing(null);
            setMsg({ ok: true, text });
            load();
            if (created && !created.allEmployees) setAssigning(created);
          }}
        />
      )}
      {assigning && (
        <AssignModal location={assigning} onClose={() => setAssigning(null)} onSaved={(text) => { setAssigning(null); setMsg({ ok: true, text }); load(); }} />
      )}
    </div>
  );
};

/* ------------------------------------------------------------------------ */

const SettingsCard: React.FC<{
  settings: GeofenceSettings;
  activeCount: number;
  onSaved: (s: GeofenceSettings, text: string) => void;
  onError: (text: string) => void;
}> = ({ settings, activeCount, onSaved, onError }) => {
  const [form, setForm] = useState(settings);
  const [busy, setBusy] = useState(false);
  useEffect(() => setForm(settings), [settings]);
  const dirty = JSON.stringify(form) !== JSON.stringify(settings);

  const save = async () => {
    if (form.geofenceRequired && !settings.geofenceRequired &&
      !window.confirm('Turn on geo-fencing? From now on, mobile punches outside your locations will be refused. Make sure employees have the latest Wokhman app.')) return;
    setBusy(true);
    try {
      const r = await geofenceApi.saveSettings({
        geofenceRequired: form.geofenceRequired,
        geofenceBlockMocked: form.geofenceBlockMocked,
        geofenceCheckOut: form.geofenceCheckOut,
        geofenceMaxAccuracyM: Number(form.geofenceMaxAccuracyM),
      });
      onSaved(r.data, r.message || 'Saved.');
    } catch (e: any) {
      onError(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="pp-card">
      <div className="pp-row" style={{ marginBottom: 12 }}>
        <ShieldCheck size={20} color="var(--primary-400)" />
        <div style={{ fontWeight: 700, color: 'var(--text-primary)' }}>Geo-fencing rules</div>
        {settings.geofenceRequired
          ? <span className="pp-badge pp-badge-green">On</span>
          : <span className="pp-badge pp-badge-grey">Off — location is recorded but not checked</span>}
      </div>
      <div style={{ display: 'grid', gap: 12 }}>
        <label className="pp-check">
          <input type="checkbox" checked={form.geofenceRequired} onChange={(e) => setForm({ ...form, geofenceRequired: e.target.checked })} />
          <span><b>Only allow mobile punches inside a work location</b><br /><span className="pp-small">{activeCount === 0 ? 'Add at least one location first.' : 'Employees outside every allowed location are refused and told how far away they are.'}</span></span>
        </label>
        <label className="pp-check">
          <input type="checkbox" checked={form.geofenceCheckOut} onChange={(e) => setForm({ ...form, geofenceCheckOut: e.target.checked })} />
          <span><b>Check location on clock-out too</b><br /><span className="pp-small">Turn off for field staff who end the day somewhere else.</span></span>
        </label>
        <label className="pp-check">
          <input type="checkbox" checked={form.geofenceBlockMocked} onChange={(e) => setForm({ ...form, geofenceBlockMocked: e.target.checked })} />
          <span><b>Block fake-GPS apps</b><br /><span className="pp-small">Refuse punches when the phone reports a mock location (Android).</span></span>
        </label>
        <div className="pp-field" style={{ maxWidth: 320 }}>
          <label htmlFor="geo-acc">Refuse readings less precise than (metres)</label>
          <input id="geo-acc" type="number" min={10} max={1000} value={form.geofenceMaxAccuracyM}
            onChange={(e) => setForm({ ...form, geofenceMaxAccuracyM: Number(e.target.value) })} />
          <small>100 m suits most offices. Raise it for basements or dense city blocks.</small>
        </div>
      </div>
      <div className="pp-row" style={{ marginTop: 12 }}>
        <span className="pp-spacer" />
        <button className="pp-btn" disabled={!dirty || busy} onClick={() => setForm(settings)}>Reset</button>
        <button className="pp-btn pp-btn-primary" disabled={!dirty || busy} onClick={save}>{busy ? 'Saving…' : 'Save rules'}</button>
      </div>
    </div>
  );
};

/* ------------------------------------------------------------------------ */

const LocationModal: React.FC<{
  location: AttendanceLocation | null;
  onClose: () => void;
  onSaved: (text: string, created?: AttendanceLocation) => void;
}> = ({ location, onClose, onSaved }) => {
  const [name, setName] = useState(location?.name || '');
  const [address, setAddress] = useState(location?.address || '');
  const [coords, setCoords] = useState(location ? `${location.latitude}, ${location.longitude}` : '');
  const [radius, setRadius] = useState(location?.radiusM || 200);
  const [allEmployees, setAllEmployees] = useState(location ? location.allEmployees : true);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [locating, setLocating] = useState(false);
  const point = useMemo(() => parseCoordinates(coords), [coords]);
  useEscape(onClose);

  const useMyLocation = () => {
    if (!navigator.geolocation) return setErr('This browser cannot share its location.');
    setLocating(true);
    setErr(null);
    navigator.geolocation.getCurrentPosition(
      (p) => {
        setCoords(`${p.coords.latitude.toFixed(6)}, ${p.coords.longitude.toFixed(6)}`);
        setLocating(false);
        if (p.coords.accuracy > 100) setErr(`Your browser's location is only accurate to about ${Math.round(p.coords.accuracy)} m. Check the pin on the map.`);
      },
      (e) => { setLocating(false); setErr(e.code === 1 ? 'Location permission was denied in the browser.' : 'Could not get your location.'); },
      { enableHighAccuracy: true, timeout: 15000 },
    );
  };

  const save = async () => {
    setErr(null);
    if (name.trim().length < 2) return setErr('Enter a location name.');
    if (!point) return setErr('Enter coordinates like "19.1136, 72.8697" or paste a Google Maps link.');
    setBusy(true);
    try {
      const body = { name: name.trim(), address: address.trim() || null, latitude: point.latitude, longitude: point.longitude, radiusM: Number(radius), allEmployees };
      if (location) {
        const r = await geofenceApi.updateLocation(location.id, body);
        onSaved(r.message || 'Location updated.');
      } else {
        const r = await geofenceApi.createLocation(body);
        onSaved(allEmployees ? r.message || 'Location added.' : 'Location added. Now choose who may punch here.', r.data);
      }
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="pp-overlay" onClick={onClose}>
      <div className="pp-modal" style={{ maxWidth: 640 }} onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-labelledby="loc-title">
        <div className="pp-modal-head">
          <h3 id="loc-title">{location ? `Edit ${location.name}` : 'Add work location'}</h3>
          <button className="pp-btn pp-btn-ghost pp-btn-sm" onClick={onClose} aria-label="Close"><X size={18} /></button>
        </div>
        <div className="pp-modal-body">
          <div className="pp-form">
            <div className="pp-field"><label htmlFor="loc-name">Name</label><input id="loc-name" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} placeholder="e.g. Andheri office" /></div>
            <div className="pp-field"><label htmlFor="loc-addr">Address (optional)</label><input id="loc-addr" value={address} maxLength={255} onChange={(e) => setAddress(e.target.value)} /></div>
          </div>
          <div className="pp-field" style={{ marginTop: 12 }}>
            <label htmlFor="loc-coords">Coordinates</label>
            <div className="pp-row" style={{ gap: 8 }}>
              <input id="loc-coords" style={{ flex: 1, minWidth: 0 }} value={coords} onChange={(e) => setCoords(e.target.value)} placeholder="19.1136, 72.8697 or a Google Maps link" />
              <button type="button" className="pp-btn" onClick={useMyLocation} disabled={locating}><Crosshair size={16} /> {locating ? 'Locating…' : 'Use my location'}</button>
            </div>
            <small>
              {point
                ? <>Pin at {point.latitude.toFixed(6)}, {point.longitude.toFixed(6)} · <a href={mapsLink(point.latitude, point.longitude)} target="_blank" rel="noopener noreferrer" style={linkStyle}>check in Google Maps</a></>
                : 'In Google Maps, right-click the building and click the coordinates to copy them, then paste here.'}
            </small>
          </div>
          <div className="pp-field" style={{ marginTop: 12 }}>
            <label htmlFor="loc-radius">Allowed radius: {formatDistance(Number(radius))}</label>
            <input id="loc-radius" type="range" min={25} max={2000} step={25} value={radius} onChange={(e) => setRadius(Number(e.target.value))} style={{ padding: 0, minHeight: 'auto' }} />
            <small>100–200 m covers most office buildings. Use more for large plants or campuses.</small>
          </div>
          {point && (
            <iframe
              title="Location preview"
              src={osmEmbedUrl(point.latitude, point.longitude, Number(radius))}
              style={{ width: '100%', height: 220, border: '1px solid var(--border-color)', borderRadius: 12, marginTop: 12 }}
              loading="lazy"
            />
          )}
          <div style={{ display: 'grid', gap: 8, marginTop: 12 }}>
            <label className="pp-check"><input type="radio" name="who" checked={allEmployees} onChange={() => setAllEmployees(true)} /> All employees may punch here</label>
            <label className="pp-check"><input type="radio" name="who" checked={!allEmployees} onChange={() => setAllEmployees(false)} /> Only employees I choose</label>
          </div>
          {err && <div className="pp-banner pp-banner-err" style={{ marginTop: 12 }}>{err}</div>}
        </div>
        <div className="pp-modal-foot">
          <button className="pp-btn" onClick={onClose}>Cancel</button>
          <button className="pp-btn pp-btn-primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : location ? 'Save changes' : 'Add location'}</button>
        </div>
      </div>
    </div>
  );
};

/* ------------------------------------------------------------------------ */

const AssignModal: React.FC<{ location: AttendanceLocation; onClose: () => void; onSaved: (text: string) => void }> = ({ location, onClose, onSaved }) => {
  const [employees, setEmployees] = useState<any[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [q, setQ] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  useEscape(onClose);

  useEffect(() => {
    (async () => {
      try {
        const [empRes, assigned] = await Promise.all([
          fetch(`${API_BASE_URL}/employees?status=active`, { headers: getAuthHeaders() }).then((r) => r.json()),
          geofenceApi.getLocationEmployees(location.id),
        ]);
        setEmployees((empRes?.data || []).filter((e: any) => String(e.status || 'active').toLowerCase() === 'active'));
        setSelected(new Set(assigned.map((a) => a.id)));
      } catch (e: any) {
        setErr(e.message);
      } finally {
        setReady(true);
      }
    })();
  }, [location.id]);

  const visible = employees.filter((e) => !q || `${e.fullName} ${e.employeeId} ${e.departmentName || ''}`.toLowerCase().includes(q.toLowerCase()));
  const toggle = (id: string) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      const r = await geofenceApi.setLocationEmployees(location.id, [...selected]);
      onSaved(r.message || 'Saved.');
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="pp-overlay" onClick={onClose}>
      <div className="pp-modal" style={{ maxWidth: 520 }} onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-labelledby="assign-title">
        <div className="pp-modal-head">
          <h3 id="assign-title">Who may punch at {location.name}</h3>
          <button className="pp-btn pp-btn-ghost pp-btn-sm" onClick={onClose} aria-label="Close"><X size={18} /></button>
        </div>
        <div className="pp-modal-body">
          <div className="pp-row" style={{ gap: 8 }}>
            <input className="pp-search" placeholder="Search name, code or department" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search employees" />
            <span className="pp-small">{selected.size} selected</span>
          </div>
          <div className="pp-row" style={{ gap: 6, margin: '8px 0' }}>
            <button className="pp-btn pp-btn-sm" onClick={() => setSelected((s) => new Set([...s, ...visible.map((e) => e.id)]))}>Select shown</button>
            <button className="pp-btn pp-btn-sm" onClick={() => setSelected((s) => { const n = new Set(s); visible.forEach((e) => n.delete(e.id)); return n; })}>Clear shown</button>
          </div>
          <div style={{ maxHeight: 340, overflowY: 'auto', border: '1px solid var(--border-color)', borderRadius: 10 }}>
            {!ready ? <div className="pp-small" style={{ padding: 12 }}>Loading…</div>
              : visible.length === 0 ? <div className="pp-small" style={{ padding: 12 }}>No employees match.</div>
              : visible.map((e) => (
                <label key={e.id} className="pp-check" style={{ padding: '10px 12px', borderBottom: '1px solid var(--border-color)' }}>
                  <input type="checkbox" checked={selected.has(e.id)} onChange={() => toggle(e.id)} />
                  <span>{e.fullName} <span className="pp-small">{e.employeeId}{e.departmentName ? ` · ${e.departmentName}` : ''}</span></span>
                </label>
              ))}
          </div>
          {err && <div className="pp-banner pp-banner-err" style={{ marginTop: 12 }}>{err}</div>}
        </div>
        <div className="pp-modal-foot">
          <button className="pp-btn" onClick={onClose}>Cancel</button>
          <button className="pp-btn pp-btn-primary" disabled={busy || !ready} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </div>
    </div>
  );
};

/* ------------------------------------------------------------------------ */

const PunchAttemptsCard: React.FC = () => {
  const [date, setDate] = useState(todayLocal());
  const [result, setResult] = useState('');
  const [rows, setRows] = useState<PunchAttempt[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setErr(null);
    try {
      setRows(await geofenceApi.listAttempts({ date, result }));
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setLoading(false);
    }
  }, [date, result]);
  useEffect(() => { load(); }, [load]);

  const refused = rows.filter((r) => r.result === 'REFUSED').length;

  return (
    <div className="pp-card">
      <div className="pp-row" style={{ marginBottom: 12, flexWrap: 'wrap' }}>
        <div style={{ fontWeight: 700, color: 'var(--text-primary)' }}>Mobile punch log</div>
        {refused > 0 && <span className="pp-badge pp-badge-red">{refused} refused</span>}
        <span className="pp-spacer" />
        <input type="date" className="pp-search" style={{ maxWidth: 170 }} value={date} onChange={(e) => setDate(e.target.value)} aria-label="Date" />
        <div className="pp-chips" role="group" aria-label="Filter by result">
          {[['', 'All'], ['ACCEPTED', 'Accepted'], ['REFUSED', 'Refused']].map(([v, l]) => (
            <button key={v} className={`pp-chip ${result === v ? 'on' : ''}`} onClick={() => setResult(v)}>{l}</button>
          ))}
        </div>
      </div>
      {err && <div className="pp-banner pp-banner-err">{err}</div>}
      <div style={{ overflowX: 'auto' }}>
        <table className="pp-table">
          <thead>
            <tr><th>Employee</th><th>Punch</th><th>Time</th><th>Result</th><th>Location</th><th className="num">Distance</th><th className="num">GPS accuracy</th><th>Map</th></tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr><td colSpan={8} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 24 }}>{loading ? 'Loading…' : 'No mobile punches on this day.'}</td></tr>
            ) : rows.map((r) => (
              <tr key={r.id}>
                <td className="emp"><b>{r.employeeName}</b> <span className="pp-small">{r.employeeCode}</span></td>
                <td>{r.punchType === 'IN' ? 'Clock in' : 'Clock out'}</td>
                <td>{String(r.punchTime).slice(0, 5)}</td>
                <td>
                  {r.result === 'ACCEPTED'
                    ? <span className="pp-badge pp-badge-green">Accepted</span>
                    : <span className="pp-badge pp-badge-red">{REASON_LABELS[r.reasonCode || ''] || 'Refused'}</span>}
                  {r.isMocked && <span className="pp-badge pp-badge-amber" style={{ marginLeft: 4 }}>Mock GPS</span>}
                </td>
                <td>{r.locationName || '—'}</td>
                <td className="num">{formatDistance(r.distanceM)}</td>
                <td className="num">{r.accuracyM === null ? '—' : `±${Math.round(r.accuracyM)} m`}</td>
                <td>{r.latitude !== null && r.longitude !== null
                  ? <a href={mapsLink(r.latitude, r.longitude)} target="_blank" rel="noopener noreferrer" style={linkStyle}>Open <ExternalLink size={11} /></a>
                  : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};

export default GeoAttendancePage;
