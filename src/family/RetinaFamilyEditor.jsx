import React, { useState } from 'react';
import './retina-family.css';
import {
  familyModelProduct,
  parseCatalogueSpreadsheetFile,
  syncModelVariants
} from './manufacturer-family.mjs';

const axes = [
  ['led', 'LED type'],
  ['cct', 'Colour temperature'],
  ['beam', 'Beam angle'],
  ['reflector', 'Reflector finish'],
  ['trim', 'Trim finish'],
  ['control', 'Control']
];

const modelFields = [
  ['imageUrl', 'Product image'],
  ['article', 'Article number'],
  ['power', 'Wattage (W)'],
  ['size', 'Construction size (mm)'],
  ['recess', 'Cut-out (mm)'],
  ['height', 'Height (mm)'],
  ['flux', 'Luminous flux (lm)'],
  ['diagramUrl', 'Dimensional drawing URL']
];

const blankModel = () => ({
  id: 'model-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7),
  options: {},
  variants: []
});

const hints = {
  family: 'e.g. Lightcast',
  model: 'e.g. Mini recessed downlight',
  fittingCode: 'e.g. D1CR.3S',
  shape: 'e.g. Round, square',
  ip: 'e.g. IP44',
  warranty: 'e.g. 5',
  mounting: 'e.g. Recessed ceiling',
  imageUrl: 'Paste image URL',
  datasheet: 'Paste catalogue or datasheet URL',
  article: 'e.g. LC-07',
  power: 'e.g. 7',
  size: 'e.g. Ø75',
  recess: 'e.g. Ø65 or 55 × 55',
  height: 'e.g. 80',
  flux: 'e.g. 650',
  diagramUrl: 'Paste drawing URL',
  sku: 'e.g. LC-07-3000-24',
  price: 'e.g. 2500',
  ies: 'Paste photometric file URL'
};

const emptyModel = m =>
  !(m.variants || []).length &&
  !Object.values(m.options || {}).some(v => v.length) &&
  !modelFields.some(([key]) => String(m[key] ?? '').trim());

export default function RetinaFamilyEditor({
  existing = null,
  prefillCode = '',
  fittingOpts = [],
  housingOpts = [],
  bomOpts = [],
  ingredientOpts = [],
  onSaveFamily,
  onCancel
}) {
  const initialModels = existing?.models?.length
    ? existing.models.map(m => ({ ...blankModel(), ...m }))
    : [blankModel(), blankModel(), blankModel()];

  const [level, setLevel] = useState(existing?.level || 'family');
  const [draft, setDraft] = useState(() => ({
    id: existing?.id || '',
    brand: 'Retina',
    family: existing?.family || '',
    model: existing?.model || '',
    fittingCode: existing?.fittingCode || prefillCode || '',
    price: existing?.price || '',
    notes: existing?.notes || '',
    imageUrl: existing?.imageUrl || '',
    multiBomMenuId: existing?.multiBomMenuId || '',
    housingSerials: existing?.housingSerials ? [...existing.housingSerials] : [],
    accessories: existing?.accessories ? structuredClone(existing.accessories) : [],
    specs: {
      shape: existing?.specs?.shape || '',
      ip: existing?.specs?.ip || '',
      warranty: existing?.specs?.warranty || '',
      datasheet: existing?.datasheetUrl || existing?.specs?.datasheet || '',
      certificate: existing?.specs?.certificate || '',
      lm80: existing?.specs?.lm80 || '',
      tm30: existing?.specs?.tm30 || '',
      ies: existing?.specs?.ies || '',
      specSheet: {
        mounting: existing?.specs?.specSheet?.mounting || ''
      }
    }
  }));

  const [models, setModels] = useState(initialModels);
  const [chosen, setChosen] = useState('');
  const [variantId, setVariantId] = useState('');
  const [selection, setSelection] = useState({});
  const [preview, setPreview] = useState(false);
  const [modelOptions, setModelOptions] = useState(false);
  const [optionInputs, setOptionInputs] = useState({});
  const [variantNotice, setVariantNotice] = useState('');
  const [housingPick, setHousingPick] = useState('');

  const [catalogueFile, setCatalogueFile] = useState(null);
  const [reading, setReading] = useState(false);
  const [importDraft, setImportDraft] = useState(null);
  const [importSelected, setImportSelected] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const update = (key, value) => setDraft(p => ({ ...p, [key]: value }));
  const common = (key, value) => setDraft(p => ({ ...p, specs: { ...p.specs, [key]: value } }));
  const detail = (key, value) => setDraft(p => ({ ...p, specs: { ...p.specs, specSheet: { ...p.specs.specSheet, [key]: value } } }));
  const patch = (id, key, value) => setModels(old => old.map(m => (m.id === id ? { ...m, [key]: value } : m)));

  const model = models.find(m => m.id === chosen) || models[0];
  const variant = model?.variants?.find(v => v.id === variantId) || model?.variants?.[0];

  const choices = {
    led: ['Static', 'Tunable White', 'Dim to Warm', 'RGBW'],
    cct: ['2200K', '2700K', '3000K', '4000K'],
    beam: ['10', '15', '24', '36', '60', '90'],
    reflector: ['Black', 'White', 'Gold', 'Chrome', 'Not Applicable'],
    trim: ['Black', 'White', 'Not Applicable'],
    control: ['On/Off', 'DALI', 'Phase dimming', '0–10V']
  };
  const options = key => [...new Set([...choices[key], ...models.flatMap(m => m.options?.[key] || [])])];

  const withSyncedVariants = (list, baseName) => {
    let cappedTotal = 0;
    const next = list.map(m => {
      const res = syncModelVariants(m, { baseName });
      if (res.capped) cappedTotal = Math.max(cappedTotal, res.total);
      return { ...m, variants: res.variants };
    });
    setVariantNotice(
      cappedTotal
        ? `Showing existing variants because ${cappedTotal} combinations exceed the 200-variant auto-generate limit. Narrow options or add variants manually.`
        : ''
    );
    return next;
  };

  const applyFamily = (key, value) => {
    const baseName = draft.family || draft.model || '';
    const all = models.every(m => (m.options?.[key] || []).includes(value));
    setModels(old =>
      withSyncedVariants(
        old.map(m => ({
          ...m,
          options: {
            ...m.options,
            [key]: all ? (m.options?.[key] || []).filter(v => v !== value) : [...new Set([...(m.options?.[key] || []), value])]
          }
        })),
        baseName
      )
    );
  };

  const addOptions = key => {
    const baseName = draft.family || draft.model || '';
    const values = (optionInputs[key] || '')
      .split(',')
      .map(v => v.trim())
      .filter(Boolean);
    if (!values.length) return;
    setModels(old =>
      withSyncedVariants(
        old.map(m => ({
          ...m,
          options: { ...m.options, [key]: [...new Set([...(m.options?.[key] || []), ...values])] }
        })),
        baseName
      )
    );
    setOptionInputs(old => ({ ...old, [key]: '' }));
  };

  const toggle = (id, key, value) => {
    const baseName = draft.family || draft.model || '';
    setModels(old =>
      withSyncedVariants(
        old.map(m => {
          if (m.id !== id) return m;
          const current = m.options?.[key] || [];
          return {
            ...m,
            options: {
              ...m.options,
              [key]: current.includes(value) ? current.filter(v => v !== value) : [...current, value]
            }
          };
        }),
        baseName
      )
    );
  };

  const generateVariants = targetModel => {
    const res = syncModelVariants(targetModel, { baseName: draft.family || draft.model || '' });
    if (res.capped) {
      setVariantNotice(`Too many combinations (${res.total}) to auto-generate (limit 200). Narrow options or add variants manually.`);
      return;
    }
    setVariantNotice('');
    patch(targetModel.id, 'variants', res.variants);
  };

  async function readCatalogue() {
    if (!catalogueFile || reading) return;
    setReading(true);
    setError('');
    setImportDraft(null);
    try {
      if (catalogueFile.size > 3 * 1024 * 1024) throw Error('Choose a catalogue excerpt smaller than 3 MB.');
      let result;
      if (/\.(xlsx?|csv|tsv)$/i.test(catalogueFile.name)) {
        result = await parseCatalogueSpreadsheetFile(catalogueFile);
      } else {
        const base64 = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result).split(',')[1]);
          reader.onerror = reject;
          reader.readAsDataURL(catalogueFile);
        });
        const res = await fetch('/api/inventory', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({
            action: 'familyCatalogueAi',
            name: catalogueFile.name,
            base64,
            fittingCode: draft.fittingCode,
            familyImport: true
          })
        });
        result = await res.json();
        if (!res.ok) throw Error(result.error || 'Unable to read catalogue datasheet.');
      }
      setImportDraft(result);
      setImportSelected((result.products || []).map((_, i) => i));
    } catch (err) {
      setError(err.message || 'Unable to read catalogue.');
    } finally {
      setReading(false);
    }
  }

  function applyCatalogue() {
    const candidates = importSelected.map(i => importDraft.products[i]).filter(Boolean);
    if (!candidates.length) return;
    const first = candidates[0];
    const commonVal = getter => {
      const vals = candidates.map(getter);
      return vals[0] && vals.every(v => v === vals[0]) ? vals[0] : '';
    };
    setDraft(old => ({
      ...old,
      family: old.family || first.family || first.model || '',
      model: old.model || (level === 'product' ? first.model : ''),
      specs: {
        ...old.specs,
        shape: old.specs.shape || commonVal(p => p.specs?.shape),
        ip: old.specs.ip || commonVal(p => p.specs?.ip),
        warranty: old.specs.warranty || commonVal(p => p.specs?.warranty),
        specSheet: {
          ...old.specs.specSheet,
          mounting: old.specs.specSheet?.mounting || commonVal(p => p.specs?.specSheet?.mounting)
        }
      }
    }));
    setModels(old => {
      const next = old.filter(m => !emptyModel(m));
      for (const p of candidates) {
        const spec = p.specs || {};
        const article = spec.article || p.model;
        const mapping = {
          led: (spec.spectra || []).map(x => ({ 'Static white': 'Static', 'Tunable white': 'Tunable White', 'Dim to warm': 'Dim to Warm' }[x] || x)),
          cct: spec.colour || [],
          beam: (spec.specSheet?.optics || '').match(/\d+(?:\.\d+)?/g) || [],
          reflector: spec.specSheet?.reflectorColor ? [spec.specSheet.reflectorColor] : [],
          trim: spec.specSheet?.trimColor ? [spec.specSheet.trimColor] : [],
          control: spec.control || []
        };
        const incoming = {
          ...blankModel(),
          article,
          imageUrl: p.imageUrl || '',
          power: spec.power || '',
          size: spec.size || '',
          recess: spec.recess || '',
          height: spec.height || '',
          flux: spec.flux || '',
          diagramUrl: spec.diagramUrl || '',
          options: mapping
        };
        const idx = article ? next.findIndex(m => m.article === article) : -1;
        if (idx < 0) next.push(incoming);
        else {
          const ex = next[idx];
          next[idx] = {
            ...incoming,
            ...Object.fromEntries(Object.entries(ex).filter(([, v]) => v !== '' && v != null)),
            options: Object.fromEntries(axes.map(([k]) => [k, [...new Set([...(ex.options?.[k] || []), ...(mapping[k] || [])])]]))
          };
        }
      }
      while (next.length < 3 && level === 'family') next.push(blankModel());
      return withSyncedVariants(next, first.family || draft.family || '');
    });
    setImportDraft(null);
    setError('');
  }

  function handleLocalImageUpload(file, cb) {
    if (!file) return;
    if (file.size > 400 * 1024) {
      setError('Image must be under 400 KB (or paste an https:// image URL).');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => cb(String(reader.result));
    reader.readAsDataURL(file);
  }

  async function save() {
    setError('');
    const filled = models.filter(m => !emptyModel(m));
    const savedModels = filled.length ? filled : [models[0]];
    const famName = (level === 'family' ? draft.family : draft.model || draft.family).trim();
    if (!famName) {
      setError(level === 'family' ? 'Enter a Product family name.' : 'Enter a Product name.');
      return;
    }
    if (savedModels.some(m => (m.variants || []).some(v => !v.sku?.trim()))) {
      setError('Enter a SKU or article number for each saved variant.');
      return;
    }
    setBusy(true);
    try {
      const firstImage = draft.imageUrl || savedModels.find(m => m?.imageUrl)?.imageUrl || '';
      const firstDiagram = savedModels.find(m => m?.diagramUrl)?.diagramUrl || '';
      const cleanAcc = (draft.accessories || [])
        .filter(a => a.name?.trim())
        .map(a => ({ name: a.name.trim(), sku: (a.sku || '').trim().toUpperCase(), qty: Number(a.qty) || 1, unit: (a.unit || '').trim() || 'pc', note: (a.note || '').trim() }));

      await onSaveFamily({
        id: draft.id,
        brand: 'Retina',
        level,
        fittingCode: draft.fittingCode,
        family: draft.family.trim() || famName,
        model: famName,
        price: draft.price,
        notes: draft.notes,
        imageUrl: firstImage,
        datasheetUrl: draft.specs.datasheet,
        multiBomMenuId: draft.multiBomMenuId,
        housingSerials: [...new Set(draft.housingSerials || [])],
        accessories: cleanAcc,
        specs: {
          ...draft.specs,
          ...(firstDiagram ? { diagramUrl: firstDiagram } : {}),
          article: famName
        },
        models: savedModels
      });
    } catch (err) {
      setError(err.message || 'Unable to save product catalogue.');
      setBusy(false);
    }
  }

  const selected = Object.fromEntries(axes.map(([key]) => [key, (model?.options?.[key] || []).includes(selection[key]) ? selection[key] : '']));
  const previewProduct = model ? familyModelProduct(draft, model, variant?.configuration || selected, variant) : null;

  return (
    <section className="retina-family-editor">
      <header>
        <h2>Retina product catalogue</h2>
        <div className="family-level-strip">
          {[
            ['family', 'Family'],
            ['product', 'Product'],
            ['variant', 'Variant']
          ].map(([id, label]) => (
            <button
              type="button"
              key={id}
              aria-pressed={level === id}
              onClick={() => {
                if (id !== 'variant') setLevel(id);
                else {
                  setPreview(false);
                  document.getElementById('retina-manufacturer-variants')?.scrollIntoView({ block: 'start' });
                }
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </header>

      <section className="family-sheet-section">
        <h3>{level === 'family' ? 'Family information' : 'Product information'}</h3>
        <div className="manufacturer-family-fields">
          {level === 'product' && (
            <label>
              Product name
              <input placeholder={hints.model} value={draft.model} onChange={e => update('model', e.target.value)} />
            </label>
          )}
          <label>
            {level === 'family' ? 'Product family' : 'Family name (optional)'}
            <input placeholder={hints.family} value={draft.family} onChange={e => update('family', e.target.value)} />
          </label>
          <label>
            Fitting / Application Code
            <input list="retina-fam-fitting-codes" placeholder={hints.fittingCode} value={draft.fittingCode} onChange={e => update('fittingCode', e.target.value)} />
            <datalist id="retina-fam-fitting-codes">
              {fittingOpts.map(c => (
                <option key={c} value={c} />
              ))}
            </datalist>
          </label>
          <label>
            Unit price (INR, optional)
            <input placeholder={hints.price} value={draft.price} onChange={e => update('price', e.target.value)} />
          </label>
          <label>
            Delivery lead time / notes
            <input placeholder="e.g. 4 weeks" value={draft.notes} onChange={e => update('notes', e.target.value)} />
          </label>
        </div>

        <details className="family-common-details">
          <summary>Common specifications (optional)</summary>
          <div className="manufacturer-family-fields">
            <label>
              Shape <input placeholder={hints.shape} value={draft.specs.shape} onChange={e => common('shape', e.target.value)} />
            </label>
            <label>
              IP rating <input placeholder={hints.ip} value={draft.specs.ip} onChange={e => common('ip', e.target.value)} />
            </label>
            <label>
              Warranty (years) <input placeholder={hints.warranty} value={draft.specs.warranty} onChange={e => common('warranty', e.target.value)} />
            </label>
            <label>
              Mounting <input placeholder={hints.mounting} value={draft.specs.specSheet.mounting} onChange={e => detail('mounting', e.target.value)} />
            </label>
          </div>
        </details>

        <div className="manufacturer-family-fields" style={{ marginTop: 12 }}>
          <label>
            Family image
            <input placeholder={hints.imageUrl} value={draft.imageUrl} onChange={e => update('imageUrl', e.target.value)} />
            <input type="file" accept="image/png,image/jpeg,image/webp" onChange={e => handleLocalImageUpload(e.target.files?.[0], url => update('imageUrl', url))} />
          </label>
          <label>
            Catalogue / datasheet
            <input placeholder={hints.datasheet} value={draft.specs.datasheet} onChange={e => common('datasheet', e.target.value)} />
            <input
              type="file"
              accept=".pdf,.png,.jpg,.jpeg,.webp,.xlsx,.xls,.csv,.tsv"
              onChange={e => setCatalogueFile(e.target.files?.[0] || null)}
            />
            <button type="button" disabled={!catalogueFile || reading || busy} onClick={readCatalogue}>
              {reading ? 'Reading catalogue…' : 'Read catalogue and fill fields'}
            </button>
          </label>
          {[
            ['certificate', 'Test certificate'],
            ['lm80', 'LM-80 report'],
            ['tm30', 'TM-30 report'],
            ['ies', 'Photometric file (IES/LDT)']
          ].map(([key, label]) => (
            <label key={key}>
              {label}
              <input value={draft.specs[key]} placeholder="Paste document URL" onChange={e => common(key, e.target.value)} />
            </label>
          ))}
        </div>

        {importDraft && (
          <section className="family-sheet-section">
            <h3>Review extracted products</h3>
            {(importDraft.warnings || []).map((w, i) => (
              <p key={i} style={{ color: '#813521', fontSize: 12 }}>
                {w}
              </p>
            ))}
            {!(importDraft.products || []).length && <p>No products detected.</p>}
            <div className="manufacturer-family-table">
              <table>
                <thead>
                  <tr>
                    <th>Include</th>
                    <th>Family</th>
                    <th>Article / model</th>
                    <th>Power</th>
                    <th>Flux</th>
                    <th>Source</th>
                  </tr>
                </thead>
                <tbody>
                  {(importDraft.products || []).map((p, i) => (
                    <tr key={i}>
                      <td>
                        <input
                          type="checkbox"
                          checked={importSelected.includes(i)}
                          onChange={e => setImportSelected(old => (e.target.checked ? [...old, i] : old.filter(n => n !== i)))}
                        />
                      </td>
                      <td>{p.family || '—'}</td>
                      <td>{p.specs?.article || p.model}</td>
                      <td>{p.specs?.power || '—'}</td>
                      <td>{p.specs?.flux || '—'}</td>
                      <td>{p.source || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="primary" disabled={!importSelected.length} onClick={applyCatalogue}>
                Fill selected products
              </button>
              <button type="button" onClick={() => setImportDraft(null)}>
                Cancel review
              </button>
            </div>
          </section>
        )}
      </section>

      <section className="family-sheet-section">
        <div className="family-section-heading">
          <h3>Products · housing and dimensions</h3>
          <button
            type="button"
            onClick={() => {
              setLevel('family');
              setModels(old => [...old, blankModel()]);
            }}
          >
            + Add product
          </button>
        </div>
        <div className="manufacturer-family-table family-product-columns">
          <table>
            <thead>
              <tr>
                <th>Specification</th>
                {models.map((m, i) => (
                  <th key={m.id}>
                    Product {i + 1}
                    {models.length > 1 && (
                      <button
                        type="button"
                        aria-label={`Remove product ${i + 1}`}
                        onClick={() => {
                          if (!emptyModel(m) && !window.confirm('Remove this product and its variants?')) return;
                          setModels(old => old.filter(x => x.id !== m.id));
                        }}
                      >
                        ×
                      </button>
                    )}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {modelFields.map(([key, label]) => (
                <tr key={key}>
                  <th>{label}</th>
                  {models.map(m => (
                    <td key={m.id}>
                      {(key === 'imageUrl' || key === 'diagramUrl') && m[key] && <img className="family-model-image" src={m[key]} alt={label} />}
                      <input aria-label={label} placeholder={hints[key]} value={m[key] || ''} onChange={e => patch(m.id, key, e.target.value)} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="family-sheet-section">
        <div className="family-section-heading">
          <h3>Available product options</h3>
          <button type="button" aria-expanded={modelOptions} onClick={() => setModelOptions(v => !v)}>
            {modelOptions ? 'Hide model-specific options' : 'Model-specific options'}
          </button>
        </div>
        <div className="manufacturer-family-table">
          <table className="family-option-table">
            <tbody>
              {axes.map(([key, label]) => (
                <tr key={key}>
                  <th>{label}</th>
                  <td>
                    <div className="family-option-buttons">
                      {options(key).map(value => {
                        const count = models.filter(m => (m.options?.[key] || []).includes(value)).length;
                        return (
                          <button
                            type="button"
                            key={value}
                            aria-pressed={count === models.length ? 'true' : count ? 'mixed' : 'false'}
                            onClick={() => applyFamily(key, value)}
                          >
                            {value}
                            {key === 'beam' ? '°' : ''}
                            {count > 0 && count < models.length ? ` · ${count}/${models.length}` : ''}
                          </button>
                        );
                      })}
                      <div className="family-option-add">
                        <input
                          aria-label={`Add ${label}`}
                          placeholder="Add option"
                          value={optionInputs[key] || ''}
                          onChange={e => setOptionInputs(old => ({ ...old, [key]: e.target.value }))}
                          onKeyDown={e => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              addOptions(key);
                            }
                          }}
                        />
                        <button type="button" disabled={!optionInputs[key]?.trim()} onClick={() => addOptions(key)}>
                          +
                        </button>
                      </div>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {modelOptions && (
          <div className="manufacturer-family-table">
            <table>
              <thead>
                <tr>
                  <th>Parameter</th>
                  <th>Option</th>
                  {models.map((m, i) => (
                    <th key={m.id}>{m.power ? m.power + 'W' : 'Model ' + (i + 1)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {axes.flatMap(([key, label]) =>
                  options(key).map(value => (
                    <tr key={key + value}>
                      <th>{label}</th>
                      <td>{value}</td>
                      {models.map(m => (
                        <td key={m.id}>
                          <input type="checkbox" aria-label={`${label} ${value}`} checked={(m.options?.[key] || []).includes(value)} onChange={() => toggle(m.id, key, value)} />
                        </td>
                      ))}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="family-sheet-section" id="retina-manufacturer-variants">
        <div className="family-section-heading">
          <h3>Product variants · SKU register</h3>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" onClick={() => generateVariants(model)}>
              Generate all combinations
            </button>
            <button
              type="button"
              onClick={() => {
                const id = blankModel().id;
                patch(model.id, 'variants', [...(model.variants || []), { id, sku: '', configuration: {}, manual: true }]);
                setVariantId(id);
              }}
            >
              + Add variant
            </button>
          </div>
        </div>
        {variantNotice && <p role="status">{variantNotice}</p>}
        <label style={{ display: 'grid', gap: 4, maxWidth: 300, marginBottom: 12 }}>
          Select product
          <select
            value={model.id}
            onChange={e => {
              setChosen(e.target.value);
              setVariantId('');
            }}
          >
            {models.map((m, i) => (
              <option key={m.id} value={m.id}>
                {m.article || (m.power ? m.power + 'W' : `Product ${i + 1}`)}
              </option>
            ))}
          </select>
        </label>
        <div className="manufacturer-family-table">
          <table>
            <thead>
              <tr>
                <th>SKU / article</th>
                {axes.map(([key, label]) => (
                  <th key={key}>{label}</th>
                ))}
                <th>Power (W)</th>
                <th>Flux (lm)</th>
                <th>Price</th>
                <th>IES / LDT URL</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {(model.variants || []).map(v => (
                <tr key={v.id} onClick={() => setVariantId(v.id)}>
                  <td>
                    <input
                      placeholder={hints.sku}
                      value={v.sku || ''}
                      onChange={e =>
                        patch(
                          model.id,
                          'variants',
                          model.variants.map(x => (x.id === v.id ? { ...x, sku: e.target.value } : x))
                        )
                      }
                    />
                  </td>
                  {axes.map(([key, label]) => (
                    <td key={key}>
                      <select
                        aria-label={label}
                        value={v.configuration?.[key] || ''}
                        onChange={e =>
                          patch(
                            model.id,
                            'variants',
                            model.variants.map(x => (x.id === v.id ? { ...x, configuration: { ...x.configuration, [key]: e.target.value } } : x))
                          )
                        }
                      >
                        <option value="">—</option>
                        {[...new Set([...(model.options?.[key] || []), ...(v.configuration?.[key] ? [v.configuration[key]] : [])])].map(value => (
                          <option key={value}>{value}</option>
                        ))}
                      </select>
                    </td>
                  ))}
                  {['power', 'flux', 'price', 'ies'].map(key => (
                    <td key={key}>
                      <input
                        placeholder={hints[key]}
                        value={v[key] || ''}
                        onChange={e =>
                          patch(
                            model.id,
                            'variants',
                            model.variants.map(x => (x.id === v.id ? { ...x, [key]: e.target.value } : x))
                          )
                        }
                      />
                    </td>
                  ))}
                  <td>
                    <button type="button" onClick={() => patch(model.id, 'variants', model.variants.filter(x => x.id !== v.id))}>
                      Delete
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="family-sheet-section">
        <div className="family-section-heading">
          <h3>Accessories &amp; Linked Manufacturing BOM</h3>
          <button type="button" onClick={() => update('accessories', [...draft.accessories, { name: '', sku: '', qty: 1, unit: 'pc', note: '' }])}>
            + Add Accessory
          </button>
        </div>
        {draft.accessories.length > 0 && (
          <div className="manufacturer-family-table">
            <table>
              <thead>
                <tr>
                  <th>Accessory Name</th>
                  <th>Stock SKU</th>
                  <th>Qty</th>
                  <th>Unit</th>
                  <th>Notes</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {draft.accessories.map((a, idx) => (
                  <tr key={idx}>
                    <td>
                      <input
                        value={a.name}
                        onChange={e => update('accessories', draft.accessories.map((x, j) => (j === idx ? { ...x, name: e.target.value } : x)))}
                      />
                    </td>
                    <td>
                      <input
                        list="retina-acc-skus"
                        value={a.sku}
                        onChange={e => update('accessories', draft.accessories.map((x, j) => (j === idx ? { ...x, sku: e.target.value } : x)))}
                      />
                    </td>
                    <td>
                      <input
                        type="number"
                        step="0.01"
                        min="0.01"
                        value={a.qty}
                        onChange={e => update('accessories', draft.accessories.map((x, j) => (j === idx ? { ...x, qty: e.target.value } : x)))}
                      />
                    </td>
                    <td>
                      <input
                        value={a.unit}
                        onChange={e => update('accessories', draft.accessories.map((x, j) => (j === idx ? { ...x, unit: e.target.value } : x)))}
                      />
                    </td>
                    <td>
                      <input
                        value={a.note}
                        onChange={e => update('accessories', draft.accessories.map((x, j) => (j === idx ? { ...x, note: e.target.value } : x)))}
                      />
                    </td>
                    <td>
                      <button type="button" onClick={() => update('accessories', draft.accessories.filter((_, j) => j !== idx))}>
                        ×
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <datalist id="retina-acc-skus">
          {ingredientOpts.map(i => (
            <option key={i.id} value={i.id}>
              {i.name}
            </option>
          ))}
        </datalist>

        <div className="manufacturer-family-fields" style={{ marginTop: 10 }}>
          <label>
            Connected Multi-Level BOM (db.menu)
            <select value={draft.multiBomMenuId} onChange={e => update('multiBomMenuId', e.target.value)}>
              {bomOpts.map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Attach Housing Serial
            <div style={{ display: 'flex', gap: 6 }}>
              <select value={housingPick} onChange={e => setHousingPick(e.target.value)}>
                <option value="">Choose Housing…</option>
                {housingOpts.map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => {
                  if (!housingPick) return;
                  if (!draft.housingSerials.includes(housingPick)) update('housingSerials', [...draft.housingSerials, housingPick]);
                  setHousingPick('');
                }}
              >
                Add
              </button>
            </div>
          </label>
        </div>
        {draft.housingSerials.length > 0 && (
          <div className="family-badge-strip">
            {draft.housingSerials.map(s => (
              <button
                type="button"
                key={s}
                onClick={() => update('housingSerials', draft.housingSerials.filter(x => x !== s))}
              >
                D.{s} ×
              </button>
            ))}
          </div>
        )}
      </section>

      {preview && previewProduct && (
        <section className="family-sheet-section">
          <h3>Specification preview · {previewProduct.model || previewProduct.family}</h3>
          <div className="manufacturer-family-fields" style={{ marginBottom: 10 }}>
            <label>
              Product
              <select
                value={model.id}
                onChange={e => {
                  setChosen(e.target.value);
                  setSelection({});
                  setVariantId('');
                }}
              >
                {models.map((m, i) => (
                  <option key={m.id} value={m.id}>
                    {m.article || (m.power ? m.power + 'W' : `Product ${i + 1}`)}
                  </option>
                ))}
              </select>
            </label>
            {axes
              .filter(([key]) => model.options?.[key]?.length)
              .map(([key, label]) => (
                <label key={key}>
                  {label}
                  <select value={selected[key]} onChange={e => setSelection(old => ({ ...old, [key]: e.target.value }))}>
                    <option value="">Select</option>
                    {model.options[key].map(v => (
                      <option key={v}>{v}</option>
                    ))}
                  </select>
                </label>
              ))}
          </div>
          <div className="manufacturer-family-table">
            <table>
              <tbody>
                <tr>
                  <th>Brand / Family</th>
                  <td>Retina · {previewProduct.family}</td>
                </tr>
                <tr>
                  <th>Model / SKU</th>
                  <td>{previewProduct.model || '—'}</td>
                </tr>
                <tr>
                  <th>Power / Flux</th>
                  <td>
                    {previewProduct.specs.power || '—'} W · {previewProduct.specs.flux || '—'} lm
                  </td>
                </tr>
                <tr>
                  <th>Dimensions / Cut-out / Height</th>
                  <td>
                    {previewProduct.specs.size || '—'} / {previewProduct.specs.recess || '—'} / {previewProduct.specs.height || '—'} mm
                  </td>
                </tr>
                <tr>
                  <th>Shape / IP / Mounting</th>
                  <td>
                    {[previewProduct.specs.shape, previewProduct.specs.ip, previewProduct.specs.specSheet?.mounting].filter(Boolean).join(' · ') || '—'}
                  </td>
                </tr>
                <tr>
                  <th>Optics / CCT / Control</th>
                  <td>
                    {[...(previewProduct.specs.distribution || []), ...(previewProduct.specs.colour || []), ...(previewProduct.specs.control || [])].join(' · ') || '—'}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
      )}

      <footer>
        {error && (
          <p role="alert" style={{ color: '#a33b23', margin: 0, flex: '1 1 100%' }}>
            {error}
          </p>
        )}
        <button type="button" onClick={onCancel} disabled={busy || reading}>
          Cancel
        </button>
        <button type="button" aria-expanded={preview} onClick={() => setPreview(v => !v)}>
          {preview ? 'Hide preview' : 'Preview specification'}
        </button>
        <button type="button" className="primary" onClick={save} disabled={busy || reading}>
          {busy ? 'Saving…' : 'Save catalogue'}
        </button>
      </footer>
    </section>
  );
}
