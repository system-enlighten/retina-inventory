import React, { useRef, useState } from 'react';
import { Search, Upload } from 'lucide-react';
import retinaChart from '../retina-chart.csv?raw';
import { readChartOfAccountsFile } from '../lib/kotakStatement.js';

export default function ChartOfAccounts({ data, onSaveMutation, readOnly, busy }) {
  const [query, setQuery] = useState('');
  const [headDraft, setHeadDraft] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const fileRef = useRef(null);
  const heads = data?.heads || [];

  async function saveHead(remove = false) {
    setError('');
    setNotice('');
    try {
      await onSaveMutation({
        type: 'saveHead',
        head: headDraft.head,
        headType: headDraft.type,
        subhead: headDraft.subhead,
        previous: headDraft.previous,
        remove
      });
      setHeadDraft(null);
      setNotice(remove ? 'Account head deleted.' : 'Account head saved.');
    } catch (err) {
      if (err.code === 'HEAD_CHANGED') setHeadDraft(null);
      setError(err.message);
    }
  }

  function importCoaFile(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) importChart(file);
  }

  async function importChart(file) {
    setError('');
    setNotice('');
    try {
      const parsed = await readChartOfAccountsFile(file);
      if (!parsed.length) throw Error('No valid account heads found in file.');
      await onSaveMutation({ type: 'importHeads', heads: parsed });
      setNotice(`Chart of Accounts imported (${parsed.length} rows reviewed).`);
    } catch (err) {
      setError(err.message);
    }
  }

  const q = query.trim().toLowerCase();
  const categories = new Map(['Income', 'Expense', 'Asset', 'Liability', 'Equity'].map(label => [label, []]));
  for (const row of heads) {
    const type = row[1];
    const category = type === 'Revenue' ? 'Income' : type === 'Direct expense' ? 'Expense' : type;
    if (![category, ...row].join(' ').toLowerCase().includes(q)) continue;
    if (!categories.has(category)) categories.set(category, []);
    categories.get(category).push(row);
  }
  const visible = [...categories].filter(([, rows]) => !q || rows.length);

  return (
    <div>
      {error && <p className="accounts-error">{error}</p>}
      {notice && <p className="accounts-notice">{notice}</p>}
      <div className="accounts-toolbar accounts-chart-toolbar">
        <Search size={15} aria-hidden="true" />
        <input type="search" aria-label="Search accounts" placeholder="Search type, head or sub-head" value={query} onChange={e => setQuery(e.target.value)} />
        {!readOnly && (
          <>
            <button type="button" disabled={busy} onClick={() => setHeadDraft({ head: '', type: '', subhead: '' })}>
              Add Head
            </button>
            <button type="button" disabled={busy} onClick={() => fileRef.current?.click()}>
              <Upload size={14} /> Import CoA CSV/XLSX
            </button>
            <button type="button" disabled={busy} onClick={() => importChart(new File([retinaChart], 'Retina_Chart_of_Accounts.csv'))}>
              Add Missing Heads from Retina Chart
            </button>
            <input ref={fileRef} hidden type="file" accept=".csv,.xls,.xlsx" onChange={importCoaFile} />
          </>
        )}
      </div>

      {headDraft && (
        <form
          className="accounts-preview"
          onSubmit={e => {
            e.preventDefault();
            saveHead(false);
          }}
        >
          <h2>{headDraft.previous ? 'Edit Head' : 'Add Head'}</h2>
          <div className="accounts-toolbar">
            <label>
              Type{' '}
              <select required value={headDraft.type} onChange={e => setHeadDraft({ ...headDraft, type: e.target.value })}>
                <option value="">Select type</option>
                {['Asset', 'Liability', 'Equity', 'Revenue', 'Direct expense', 'Expense'].map(type => (
                  <option key={type}>{type}</option>
                ))}
              </select>
            </label>
            <label>
              Head <input required maxLength={120} value={headDraft.head} onChange={e => setHeadDraft({ ...headDraft, head: e.target.value })} />
            </label>
            <label>
              Sub-head <input maxLength={120} value={headDraft.subhead} onChange={e => setHeadDraft({ ...headDraft, subhead: e.target.value })} />
            </label>
            <button type="submit" disabled={busy}>
              Save Head
            </button>
            <button type="button" disabled={busy} onClick={() => setHeadDraft(null)}>
              Cancel
            </button>
            {headDraft.previous && (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  if (window.confirm(`Delete the account head “${headDraft.previous}”?`)) saveHead(true);
                }}
              >
                Delete Head
              </button>
            )}
          </div>
        </form>
      )}

      {visible.length ? (
        <div className="accounts-chart-groups" key={q}>
          {visible.map(([label, rows]) => (
            <details key={label} open className={label === 'Equity' ? 'accounts-chart-equity' : undefined}>
              <summary>{{ Asset: 'Assets', Liability: 'Liabilities', Expense: 'Expenses', Equity: 'Equity (Proprietorship Capital & Drawings)' }[label] || label}</summary>
              <div className="accounts-chart-children">
                <div className="accounts-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>Type</th>
                        <th>Head</th>
                        <th>Sub-head</th>
                        {!readOnly && <th>Action</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map(([head, type, subhead = '']) => (
                        <tr key={head}>
                          <td>{type}</td>
                          <td>
                            <strong>{head}</strong>
                          </td>
                          <td>{subhead || '—'}</td>
                          {!readOnly && (
                            <td>
                              <button type="button" disabled={busy} onClick={() => setHeadDraft({ previous: head, head, type, subhead })}>
                                Edit
                              </button>
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </details>
          ))}
        </div>
      ) : (
        <p>No account heads match your search.</p>
      )}
    </div>
  );
}
