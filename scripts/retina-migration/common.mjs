import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

export const schema = 'retina_inventory';
export const text = value => value == null ? '' : String(value).trim();
export const list = value => Array.isArray(value) ? value : [];
export const present = value => value !== '' && value != null;
export const key = (...pieces) => JSON.stringify(pieces.map(text));
export const sha = data => createHash('sha256').update(data).digest('hex');
export function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().filter(k => value[k] !== undefined)
      .map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
  }
  return JSON.stringify(value ?? null);
}

export const hash = value => sha(canonical(value));
export const generatedId = (namespace, ...parts) => namespace + ':' + sha(key(...parts)).slice(0, 32);
export const clean = value => text(value) || null;
export const readJson = async path => JSON.parse(await readFile(path, 'utf8'));
export async function saveJson(path, value) {
  await mkdir(dirname(resolve(path)), { recursive: true });
  await writeFile(path, JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
}

export function decimal(value, scale = 6) {
  const input = text(value);
  if (!input) return null;
  const match = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(input);
  if (!match || (match[3] || '').replace(/0+$/, '').length > scale) {
    throw Error('Invalid decimal or excess precision');
  }
  const unsigned = match[2].replace(/^0+(?=\d)/, '');
  const fraction = (match[3] || '').replace(/0+$/, '');
  const sign = match[1] === '-' && (unsigned !== '0' || fraction) ? '-' : '';
  return sign + unsigned + (fraction ? '.' + fraction : '');
}

export function minor(value) {
  const amount = decimal(value, 2);
  if (amount === null) return null;
  const negative = amount.startsWith('-');
  const [whole, fraction = ''] = amount.replace('-', '').split('.');
  const integer = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
  return (negative ? -integer : integer).toString();
}

export const integer = value => decimal(value, 0);
export function date(value) {
  if (!present(value)) return null;
  const result = typeof value === 'number'
    ? new Date(Date.UTC(1899, 11, 30) + Math.floor(value) * 86400000).toISOString().slice(0, 10)
    : text(value).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(result) || Number.isNaN(Date.parse(result))
      || new Date(result).toISOString().slice(0, 10) !== result) {
    throw Error('Requires an unambiguous source date or Sheets serial');
  }
  return result;
}

export function instant(value) {
  if (!present(value)) return null;
  const input = text(value);
  if (!/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(input) || Number.isNaN(Date.parse(input))) {
    throw Error('Requires an ISO timestamp with a timezone');
  }
  date(input);
  return new Date(input).toISOString();
}

export function sheetTimestamp(value, zone) {
  if (typeof value !== 'number') return text(value).includes('T') ? instant(value) : null;
  const wall = Date.UTC(1899,11,30) + Math.round(value*86400000);
  const formatter = new Intl.DateTimeFormat('en-US',{
    timeZone:zone || 'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit',
    hour:'2-digit',hourCycle:'h23',minute:'2-digit',second:'2-digit',fractionalSecondDigits:3,
  });
  const asLocal = candidate => {
    const p = Object.fromEntries(formatter.formatToParts(candidate).filter(x=>x.type!=='literal').map(part=>[part.type,Number(part.value)]));
    return Date.UTC(p.year,p.month-1,p.day,p.hour,p.minute,p.second,p.fractionalSecond);
  };
  const near = [wall-86400000,wall,wall+86400000];
  const solutions = new Set(near.map(t=>wall-(asLocal(t)-t)).filter(t=>asLocal(t)===wall));
  if (solutions.size!==1) throw Error('Ambiguous Sheets timestamp during local clock transition');
  return new Date([...solutions][0]).toISOString();
}

export function exactSum(values) {
  let total = 0n;
  for (const value of values) {
    const amount = decimal(value) || '0';
    const [whole, fraction = ''] = amount.replace('-', '').split('.');
    const scaled = BigInt(whole) * 1000000n + BigInt(fraction.padEnd(6, '0'));
    total += amount.startsWith('-') ? -scaled : scaled;
  }
  const abs = total < 0 ? -total : total;
  return decimal((total < 0 ? '-' : '') + abs / 1000000n + '.' + String(abs % 1000000n).padStart(6, '0'));
}

export function main(run) {
  run(process.argv.slice(2)).catch(error => {
    console.error(error.safeMessage || 'Retina migration failed. Check the inputs, access and staging configuration.');
    process.exitCode = 1;
  });
}

export function stop(message) {
  throw Object.assign(new Error(message), { safeMessage: message });
}
