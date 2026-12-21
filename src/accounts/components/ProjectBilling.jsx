import React, { useRef, useState } from 'react';
import { formatMoney } from '../lib/accounting.js';

const billingFields = [
  ['Client / legal billing name', 'client', 'text'],
  ['Billing address', 'address', 'textarea'],
  ['State', 'state', 'text'],
  ['State code', 'stateCode', 'text'],
  ['GSTIN', 'gstin', 'text'],
  ['Contact person', 'contact', 'text'],
  ['Contact email', 'contactEmail', 'email'],
  ['Phone', 'phone', 'tel']
];

function ProjectBillingRow({ project, readOnly, savingId, onSaveProfile }) {
  const [edits, setEdits] = useState({});
  const [error, setError] = useState('');
  const billing = { ...(project.billing || {}), client: project.billing?.client || project.client || '', address: project.billing?.address || project.clientAddress || '' };
  const values = { ...billing, ...edits };
  const changed = billingFields.some(([, key]) => (values[key] || '') !== (billing[key] || ''));

  async function save() {
    if (!changed || readOnly || savingId) return;
    setError('');
    try {
      await onSaveProfile(project, Object.fromEntries(billingFields.map(([, key]) => [key, values[key] || ''])));
      setEdits({});
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <tr>
      <td>{project.projectNo || '—'}</td>
      <th scope="row">{project.name}</th>
      <td>{project.contractNumber || 'Not recorded'}</td>
      <td>{project.contractAmount == null ? 'Not signed' : formatMoney(project.contractAmount)}</td>
      {billingFields.map(([label, key, type]) => {
        const value = values[key] || '';
        return (
          <td key={key}>
            {readOnly ? (
              value || '—'
            ) : type === 'textarea' ? (
              <textarea aria-label={`${label} for ${project.name}`} rows={1} disabled={savingId === project.id} value={value} onChange={e => setEdits({ ...edits, [key]: e.target.value })} />
            ) : (
              <input aria-label={`${label} for ${project.name}`} type={type} disabled={savingId === project.id} value={value} onChange={e => setEdits({ ...edits, [key]: e.target.value })} />
            )}
          </td>
        );
      })}
      {!readOnly && (
        <td>
          <button type="button" disabled={!changed || Boolean(savingId)} onClick={save}>
            {savingId === project.id ? 'Saving...' : 'Save'}
          </button>
          {error && <div className="accounts-error">{error}</div>}
        </td>
      )}
    </tr>
  );
}

export default function ProjectBilling({ bridge, loading = false, onSaveMutation, readOnly }) {
  const saving = useRef(false);
  const [savingId, setSavingId] = useState('');
  const [message, setMessage] = useState('');
  const projects = bridge.projects || [];
  const signedProjects = projects.filter(p => p.contractAmount != null);
  const signedValue = signedProjects.reduce((t, p) => t + Number(p.contractAmount || 0), 0);

  async function saveProfile(project, values) {
    if (saving.current) throw Error('A billing row is already saving.');
    saving.current = true;
    setSavingId(project.id);
    setMessage('');
    try {
      await onSaveMutation({ type: 'saveBillingProfile', projectId: project.id, ...values });
      setMessage(`Billing details saved for ${project.name}.`);
    } finally {
      saving.current = false;
      setSavingId('');
    }
  }

  return (
    <section>
      <dl className="project-billing-summary">
        <div>
          <dt>Total projects</dt>
          <dd>{loading ? '—' : projects.length}</dd>
        </div>
        <div>
          <dt>Signed contracts</dt>
          <dd>{loading ? '—' : signedProjects.length}</dd>
        </div>
        <div>
          <dt>Total signed contract value</dt>
          <dd>{loading ? '—' : formatMoney(signedValue)}</dd>
        </div>
      </dl>
      {message && <p className="accounts-notice">{message}</p>}
      <div className="project-billing-scroll" tabIndex={0} role="region" aria-label="Project billing details">
        <table className="project-billing-table">
          <thead>
            <tr>
              {['Project Number', 'Project Name', 'Signed contract', 'Contract value', ...billingFields.map(([label]) => label), ...(!readOnly ? ['Action'] : [])].map(
                label => (
                  <th key={label} scope="col">
                    {label}
                  </th>
                )
              )}
            </tr>
          </thead>
          <tbody>
            {projects.map(project => (
              <ProjectBillingRow key={project.id} project={project} readOnly={readOnly} savingId={savingId} onSaveProfile={saveProfile} />
            ))}
            {!loading && !projects.length && (
              <tr>
                <td colSpan={billingFields.length + (readOnly ? 4 : 5)}>No projects found in Sales / Estimates yet.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
