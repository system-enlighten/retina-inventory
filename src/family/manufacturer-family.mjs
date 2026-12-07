import * as XLSX from 'xlsx';

export const VARIANT_AXES = ['led', 'cct', 'beam', 'reflector', 'trim', 'control'];

export function variantSignature(configuration = {}) {
  return VARIANT_AXES.map(k => String(configuration?.[k] ?? '').trim()).join('\u0000');
}

export function defaultVariantSku(prefix, configuration = {}) {
  const base = String(prefix || '').trim();
  const parts = VARIANT_AXES.map(k => {
    const val = String(configuration?.[k] ?? '').trim();
    if (!val) return '';
    return k === 'beam' && !/°$/.test(val) ? `${val}°` : val;
  }).filter(Boolean);
  return [base, ...parts].filter(Boolean).join(' · ');
}

export function syncModelVariants(model, { baseName = '', maxVariants = 200 } = {}) {
  const options = model?.options || {};
  const active = VARIANT_AXES.map(k => [k, (options[k] || []).map(v => String(v ?? '').trim()).filter(Boolean)]).filter(([, vals]) => vals.length > 0);
  const existing = Array.isArray(model?.variants) ? model.variants : [];
  const manual = existing.filter(v => v?.manual);
  if (!active.length) return { variants: manual, total: 0, capped: false };
  const total = active.reduce((acc, [, vals]) => acc * vals.length, 1);
  if (total > maxVariants) return { variants: existing, total, capped: true };
  let combos = [{}];
  for (const [key, vals] of active) {
    combos = combos.flatMap(prev => vals.map(v => ({ ...prev, [key]: v })));
  }
  const bySig = new Map();
  for (const v of existing) {
    const sig = variantSignature(v?.configuration);
    if (!bySig.has(sig)) bySig.set(sig, v);
  }
  const prefix = model?.article || baseName || 'RET';
  const generated = combos.map((configuration, idx) => {
    const match = bySig.get(variantSignature(configuration));
    if (match) return match;
    return {
      id: 'var-' + Date.now().toString(36) + '-' + idx + '-' + Math.random().toString(36).slice(2, 6),
      sku: defaultVariantSku(prefix, configuration),
      configuration
    };
  });
  const generatedSigs = new Set(generated.map(v => variantSignature(v.configuration)));
  const extraManual = manual.filter(v => !generatedSigs.has(variantSignature(v.configuration)));
  return { variants: [...generated, ...extraManual], total, capped: false };
}

export function familyModelProduct(product, model, selection = {}, variant = null) {
  const s = product.specs || {};
  const d = s.specSheet || {};
  return {
    ...product,
    brand: 'Retina',
    imageUrl: model?.imageUrl || product.imageUrl || '',
    model: variant?.sku || model?.article || product.model || '',
    specs: {
      ...s,
      article: variant?.sku || model?.article || '',
      power: variant?.power || model?.power || '',
      size: model?.size || '',
      recess: model?.recess || '',
      height: model?.height || '',
      flux: variant?.flux || model?.flux || '',
      price: variant?.price || s.price || '',
      ies: variant?.ies || s.ies || '',
      diagramUrl: model?.diagramUrl || s.diagramUrl || '',
      colour: [selection.led, selection.cct].filter(Boolean),
      distribution: selection.beam ? [selection.beam + '°'] : [],
      control: selection.control ? [selection.control] : [],
      specSheet: {
        ...d,
        optics: selection.beam ? selection.beam + '°' : '',
        reflectorColor: selection.reflector || '',
        trimColor: selection.trim || ''
      }
    }
  };
}

export async function parseCatalogueSpreadsheetFile(file) {
  const book = XLSX.read(await file.arrayBuffer(), { type: 'array' });
  const sheet = book.Sheets[book.SheetNames[0]];
  if (!sheet) throw Error('Spreadsheet is empty.');
  const raw = XLSX.utils.sheet_to_json(sheet, { defval: '' });
  if (!raw.length) throw Error('No data rows found in spreadsheet.');
  const pick = (row, patterns) => {
    for (const key of Object.keys(row)) {
      if (patterns.some(p => p.test(key.trim()))) return String(row[key] ?? '').trim();
    }
    return '';
  };
  const products = raw.slice(0, 50).map((r, idx) => {
    const family = pick(r, [/family|series|product name|title|name/i]);
    const article = pick(r, [/article|sku|code|model|cat\.?\s*no/i]) || `RET-${idx + 1}`;
    const power = pick(r, [/watt|power|\bw\b/i]);
    const flux = pick(r, [/flux|lumen|lm/i]);
    const cct = pick(r, [/cct|colour|color|kelvin/i]);
    const beam = pick(r, [/beam|angle|optic/i]);
    const control = pick(r, [/control|dimm/i]);
    const size = pick(r, [/size|dimension/i]);
    const recess = pick(r, [/cut.?out|recess|opening/i]);
    const height = pick(r, [/height|depth/i]);
    const price = pick(r, [/price|rate|mrp|cost/i]);
    const ip = pick(r, [/^ip/i]);
    const shape = pick(r, [/shape/i]);
    const mounting = pick(r, [/mount/i]);
    const imageUrl = pick(r, [/image|photo|thumb/i]);
    return {
      brand: 'Retina',
      family,
      model: article,
      imageUrl,
      source: `${file.name} · Row ${idx + 2}`,
      specs: {
        article,
        power,
        flux,
        size,
        recess,
        height,
        price,
        ip,
        shape,
        colour: cct ? cct.split(/[,/|]+/).map(s => s.trim()).filter(Boolean) : [],
        control: control ? control.split(/[,/|]+/).map(s => s.trim()).filter(Boolean) : [],
        spectra: [],
        specSheet: {
          optics: beam,
          mounting
        }
      }
    };
  });
  return { products, warnings: [], requiresReview: true };
}
