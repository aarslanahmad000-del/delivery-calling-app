// Pure helpers. No Firebase here, so they can be tested with Node.
export const REMARKS = [
  'Rider did not call', 'Customer was out of city', 'Wants "allow to open" parcel',
  'Deliver on a later date', 'Wrong or incomplete address', 'Gave another phone number',
  'Cash not ready, deliver tomorrow'
];

export const COURIERS = ['Trax', 'TCS', 'Post Office'];
// Older caller records have a single "courier".
export const couriersOf = c => c.couriers || (c.courier ? [c.courier] : []);

export const cleanTracking = v => String(v ?? '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');

export function dayKey(d = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export const lastDays = (n, now = new Date()) =>
  Array.from({ length: n }, (_, i) => dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - i)));

// "Return - Delivered to Shipper" is a return, so returns are checked first.
export function outcomeOf(status) {
  const s = String(status ?? '').toLowerCase();
  if (/return|rto/.test(s)) return 'returned';
  if (/undeliver|not deliver|out for delivery/.test(s)) return '';
  return /delivered/.test(s) ? 'delivered' : '';
}

export function parseCsv(text) {
  const rows = []; let row = [], cell = '', q = false;
  const delim = text.split('\n')[0].includes('\t') ? '\t' : ',';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"' && cell === '') q = true;
    else if (c === delim) { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  row.push(cell); rows.push(row);
  return rows.filter(r => r.some(x => String(x).trim() !== ''));
}

const COLUMNS = {
  tracking: [/consignment\s*(#|no|number)/, /tracking/, /article\s*(#|no|number|id)/, /^cn\b/, /^cn\s*#/, /consignment$/],
  phone: [/phone/, /mobile/, /contact\s*(no|number|#)/],
  city: [/destination/, /consignee\s*city/, /city/],
  amount: [/cod/, /collection\s*amount/, /amount/],
  name: [/consignee\s*name/, /customer\s*name/, /^consignee$/, /^name$/],
  status: [/delivery\s*status/, /status/]
};

// Turns a courier report (rows of cells) into parcels. Returns [] when there is no tracking column.
export function parseRows(rows) {
  if (!rows.length) return [];
  let head = -1, map = {};
  for (let i = 0; i < Math.min(rows.length, 15) && head < 0; i++) {
    const cells = rows[i].map(c => String(c ?? '').trim().toLowerCase());
    const found = {};
    for (const [key, patterns] of Object.entries(COLUMNS)) {
      for (const re of patterns) {
        const at = cells.findIndex(c => re.test(c));
        if (at >= 0) { found[key] = at; break; }
      }
    }
    if (found.tracking !== undefined) { head = i; map = found; }
  }
  // A plain pasted list of tracking numbers has no header.
  const body = head < 0 ? rows.filter(r => r.length === 1) : rows.slice(head + 1);
  if (head < 0) map = { tracking: 0 };
  const seen = new Set(), out = [];
  for (const r of body) {
    const get = k => map[k] === undefined ? '' : String(r[map[k]] ?? '').trim();
    const tracking = cleanTracking(get('tracking'));
    if (tracking.length < 6 || !/\d{4}/.test(tracking) || seen.has(tracking)) continue;
    seen.add(tracking);
    out.push({
      tracking, name: get('name'), phone: get('phone').replace(/[^0-9+]/g, ''), city: get('city'),
      amount: Number(get('amount').replace(/[^0-9.]/g, '')) || 0, status: get('status')
    });
  }
  return out;
}

// Gives each new parcel to the caller of that courier who has the fewest pending.
export function assign(parcels, callers, pending = {}) {
  if (!callers.length) return [];
  const load = Object.fromEntries(callers.map(c => [c.id, pending[c.id] || 0]));
  return parcels.map(p => {
    const id = Object.keys(load).reduce((a, b) => load[b] < load[a] ? b : a);
    load[id]++;
    return { ...p, assignedTo: id };
  });
}

export function stats(parcels, callerId, today) {
  const mine = parcels.filter(p => p.assignedTo === callerId);
  const done = mine.filter(p => p.status === 'done' && p.calledDay === today);
  const left = mine.filter(p => p.status === 'pending').length;
  const n = r => done.filter(p => p.result === r).length;
  return { done: done.length, left, total: done.length + left, np: n('np'), yes: n('yes'), no: n('no') };
}

// A finished parcel that shows up in a later failed report needs a new call.
export const reopens = (old, today) => !old.outcome && old.status === 'done' && old.calledDay < today;

export function warnings(parcels, callers, today) {
  const out = [];
  for (const c of callers) {
    const s = stats(parcels, c.id, today);
    if (c.active && s.left && s.left >= s.total / 2) out.push({ id: c.id, text: `${s.left} of ${s.total} parcels are still not called.` });
    if (s.done >= 5 && s.np / s.done >= 0.6) out.push({ id: c.id, text: `${s.np} of ${s.done} calls are "not picked". Check the phone call log.` });
    const fixes = parcels.flatMap(p => p.history || []).filter(h => h.by === c.id && h.type === 'fix' && h.day === today).length;
    if (fixes >= 3) out.push({ id: c.id, text: `${fixes} saved answers were changed today.` });
    for (const p of parcels.filter(p => p.calledBy === c.id)) {
      if (p.result === 'yes' && p.outcome === 'returned') out.push({ id: c.id, text: `${p.tracking} was marked "wants parcel" but came back.` });
      if (p.check === 'not-called') out.push({ id: c.id, text: `${p.tracking}: the customer says nobody called.` });
      if (p.calledDay === today && !p.tapped && !p.extra && p.phone) out.push({ id: c.id, text: `${p.tracking} was saved without pressing Call.` });
    }
  }
  return out;
}

export const summary = p =>
  p.result === 'np' ? 'Call not picked' : p.result === 'no' ? 'Does not want parcel' : `Wants parcel: ${p.remark}`;
