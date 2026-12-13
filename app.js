import { initializeApp, deleteApp } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import { getAuth, signInWithEmailAndPassword, createUserWithEmailAndPassword, signOut, onAuthStateChanged }
  from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import { getFirestore, collection, doc, getDoc, getDocs, setDoc, updateDoc, writeBatch, query, where, onSnapshot, serverTimestamp, arrayUnion }
  from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';
import { firebaseConfig, ADMIN_EMAIL } from './config.js';
import { REMARKS, COURIERS, couriersOf, cleanTracking, dayKey, lastDays, outcomeOf, parseCsv, parseRows, assign, stats, warnings, summary, reopens } from './logic.js';

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const root = document.getElementById('app');
const emailFor = u => u.includes('@') ? u : `${u.toLowerCase()}@calling.app`;
const esc = t => String(t ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const timeOf = p => p.calledAt?.toDate ? p.calledAt.toDate().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';

let S, unsubs = [];
const reset = () => {
  unsubs.forEach(u => u()); unsubs = [];
  S = { me: null, parcels: new Map(), callers: [], cur: null, view: null, step: 0, custom: false, note: '', tab: 'team', open: '', preview: null, saved: null, error: '' };
};
reset();

const list = () => [...S.parcels.values()];
const fail = e => { S.error = e.code === 'permission-denied' ? 'You do not have permission for this.' : e.message; draw(); };

function listen(q, key) {
  let ids = new Set();
  unsubs.push(onSnapshot(q, snap => {
    if (key === 'callers') S.callers = snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(u => u.role === 'caller');
    else {
      const next = new Set(snap.docs.map(d => d.id));
      // A parcel can move between queries (pending → done), so drop it only if this query still owns it.
      ids.forEach(id => { if (!next.has(id) && S.parcels.get(id)?._q === key) S.parcels.delete(id); });
      snap.docs.forEach(d => S.parcels.set(d.id, { ...d.data(), _q: key }));
      ids = next;
    }
    draw();
  }, fail));
}

onAuthStateChanged(auth, async user => {
  reset();
  if (!user) return draw();
  try {
    const snap = await getDoc(doc(db, 'users', user.uid));
    if (user.email === ADMIN_EMAIL) S.me = { id: user.uid, role: 'admin', name: 'Admin' };
    else if (snap.exists() && snap.data().active) S.me = { id: user.uid, ...snap.data() };
    else { await signOut(auth); S.error = 'This account is not active.'; return draw(); }
    const parcels = collection(db, 'parcels');
    if (S.me.role === 'admin') {
      listen(collection(db, 'users'), 'callers');
      listen(query(parcels, where('status', '==', 'pending')), 'pending');
      listen(query(parcels, where('calledDay', 'in', lastDays(7))), 'recent');
    } else {
      listen(query(parcels, where('assignedTo', '==', user.uid), where('status', '==', 'pending')), 'pending');
      listen(query(parcels, where('assignedTo', '==', user.uid), where('calledDay', '==', dayKey())), 'today');
    }
    draw();
  } catch (e) { fail(e); }
});

/* ---------- screens ---------- */
const historyLines = p => (p.history || []).map(h => `<div class="line"><span class="mute">${esc(h.day)} ${new Date(h.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}${h.type === 'fix' ? ' · corrected' : ''}</span><br>${esc(summary(h))}</div>`).join('');
const header = t => `<div class="top"><b>${esc(t)}</b><button data-a="logout">Log out</button></div>`;
const bar = (a, b) => `<div class="bar"><i style="width:${b ? a / b * 100 : 0}%"></i></div>`;

const loginScreen = () => `<h1>Calling Team Monitor</h1>
<form id="login" class="card"><label for="u">Username</label><input id="u" autocomplete="username" required>
<label for="p">Password</label><input id="p" type="password" autocomplete="current-password" required>
<button class="primary">Log in</button></form>`;

function callerHome() {
  const s = stats(list(), S.me.id, dayKey());
  const todo = list().filter(p => p.status === 'pending');
  const done = list().filter(p => p.status === 'done' && p.calledDay === dayKey())
    .sort((a, b) => (b.calledAt?.seconds || 0) - (a.calledAt?.seconds || 0));
  return header(`${S.me.name} · ${couriersOf(S.me).join(', ')}`) + `
<div class="card"><h2>${s.left ? s.left + ' parcels to call' : 'No parcels waiting'}</h2>${bar(s.done, s.total)}<p class="mute">${s.done} of ${s.total} done</p></div>
${S.note ? `<div class="card"><b class="warn">${esc(S.note)}</b></div>` : ''}
${S.saved ? `<div class="card"><b class="ok">Saved ${esc(S.saved.tracking)}</b>${S.saved.result === 'yes'
    ? `<p>${S.saved.courier === 'Post Office' ? 'Follow up with the Post Office' : `Now give this advice in the ${esc(S.saved.courier)} portal`}: <b>${esc(S.saved.remark)}</b></p><button data-copy="${esc(S.saved.tracking)}">Copy tracking number</button>` : ''}</div>` : ''}
<form id="paste" class="card"><label for="trk"><b>Paste tracking number</b></label><input id="trk" autocomplete="off" placeholder="Paste here">${couriersOf(S.me).length > 1 ? `<select id="pcourier" aria-label="Courier, for a number that is not in your list">${couriersOf(S.me).map(x => `<option>${x}</option>`).join('')}</select>` : ''}<button class="primary">Open parcel</button></form>
<h3>Waiting for your call</h3>${todo.map(p => `<button class="left" data-tr="${esc(p.tracking)}">${esc(p.tracking)}<br><span class="mute">${esc(p.courier)} · ${esc(p.city)}${p.amount ? ' · Rs ' + p.amount : ''}</span></button>`).join('') || '<p class="mute">Nothing left.</p>'}
<h3>Done today</h3><p class="mute">Tap a parcel to correct it or to call again. For an older parcel, paste its number above.</p>${done.map(p => `<button class="left" data-tr="${esc(p.tracking)}">${esc(p.tracking)} <span class="mute">${esc(p.courier)} ${timeOf(p)}</span><br>${esc(summary(p))}</button>`).join('') || '<p class="mute">Nothing yet.</p>'}`;
}

function viewScreen() {
  const p = S.view;
  return `<div class="top"><button data-a="back">← Back</button></div>
<div class="card"><b>${esc(p.courier)} · ${esc(p.tracking)}</b><p class="mute">${[p.name, p.city, p.amount ? 'Rs ' + p.amount : ''].filter(Boolean).map(esc).join(' · ')}</p>${historyLines(p)}</div>` +
    (p.outcome || p.status !== 'done' ? '<div class="card"><b class="warn">This parcel is already delivered or returned. It cannot be changed.</b></div>'
      : '<button class="primary big" data-a="again">Failed again: new call</button><button data-a="fix">Correct my last answer</button>');
}

function question() {
  const p = S.cur;
  const head = `<div class="top"><button data-a="back">← Back</button><span class="mute">Question ${S.step} of 3</span></div>${bar(S.step, 3)}
<div class="card"><b>${esc(p.courier)} · ${esc(p.tracking)}</b><p class="mute">${p.fix ? 'You are correcting your last answer' : p.isNew ? 'This number was not in your list' : [p.name, p.city, p.amount ? 'Rs ' + p.amount : ''].filter(Boolean).map(esc).join(' · ')}</p>
${p.phone ? `<a class="btn primary" data-a="call" href="tel:${esc(p.phone)}">📞 Call ${esc(p.phone)}</a>` : ''}${historyLines(p)}</div>`;
  if (S.step === 1) return head + `<h2>Did the customer pick up the call?</h2><div class="two"><button class="big yes" data-a="py">Yes</button><button class="big no" data-a="pn">No</button></div>`;
  if (S.step === 2) return head + `<h2>Does the customer want the parcel?</h2><div class="two"><button class="big yes" data-a="wy">Yes</button><button class="big no" data-a="wn">No</button></div>`;
  return head + `<h2>What did the customer say?</h2>${REMARKS.map((r, i) => `<button class="left" data-rem="${i}">${esc(r)}</button>`).join('')}
${S.custom ? '<textarea id="txt" rows="3" maxlength="300" aria-label="Your remark" placeholder="Write the remark"></textarea><button class="primary" data-a="cs">Save remark</button>' : '<button class="left" data-a="cu">+ Write my own remark</button>'}`;
}

function admin() {
  const today = dayKey(), all = list(), flags = warnings(all, S.callers, today);
  const nameOf = id => S.callers.find(c => c.id === id)?.name || 'Unknown';
  const tabs = `<div class="tabs" style="display:grid;grid-template-columns:repeat(5,1fr);gap:6px">${[['team', 'Team'], ['warn', `Alerts (${flags.length})`], ['check', 'Check'], ['import', 'Upload'], ['callers', 'Callers']]
    .map(t => `<button class="${S.tab === t[0] ? 'on' : ''}" data-tab="${t[0]}">${t[1]}</button>`).join('')}</div>`;
  let body = '';
  if (S.tab === 'team') {
    const sts = S.callers.map(c => ({ c, s: stats(all, c.id, today) })).filter(x => x.c.active || x.s.total);
    const sum = k => sts.reduce((a, x) => a + x.s[k], 0);
    body = `<div class="two"><div class="card num"><b>${sum('total')}</b>Total today</div><div class="card num"><b>${sum('done')}</b>Called</div><div class="card num"><b class="bad">${sum('left')}</b>Not called</div><div class="card num"><b class="ok">${sum('yes')}</b>Want parcel</div></div>` +
      (sts.map(({ c, s }) => {
        const mine = all.filter(p => p.assignedTo === c.id && (p.status === 'pending' || p.calledDay === today));
        const week = all.filter(p => p.calledBy === c.id && p.outcome);
        const del = week.filter(p => p.outcome === 'delivered').length;
        // Only the pending parcels of a courier that the other caller handles can move to her.
        const movable = o => mine.filter(p => p.status === 'pending' && couriersOf(o).includes(p.courier)).length;
        const others = S.callers.filter(o => o.id !== c.id && o.active && movable(o));
        return `<div class="card"><div class="top"><b>${esc(c.name)} · ${esc(couriersOf(c).join(', '))}</b><b class="${s.left ? 'warn' : 'ok'}">${s.left ? s.left + ' left' : s.total ? 'Complete' : 'No parcels'}</b></div>
${bar(s.done, s.total)}<p class="mute">${s.done} of ${s.total} called${week.length ? ` · last 7 days: ${del} of ${week.length} delivered` : ''}</p>
<div class="three"><div class="num"><b>${s.np}</b>Not picked</div><div class="num"><b>${s.yes}</b>Want</div><div class="num"><b>${s.no}</b>Do not want</div></div>
<button data-card="${c.id}">${S.open === c.id ? 'Hide parcels' : 'See parcels'}</button>
${S.open === c.id ? mine.map(p => `<div class="line"><b>${esc(p.tracking)}</b> <span class="mute">${esc(p.courier)} ${timeOf(p)}</span><br>${p.status === 'done' ? esc(summary(p)) : '<span class="warn">Not called yet</span>'}${(p.history || []).length > (p.status === 'done' ? 1 : 0) ? historyLines(p) : ''}</div>`).join('') +
          (s.left ? others.map(o => `<button data-move="${c.id}" data-to="${o.id}">Give ${movable(o)} pending to ${esc(o.name)}</button>`).join('') : '') : ''}</div>`;
      }).join('') || '<div class="card">Add your callers in the Callers tab, then upload parcels.</div>');
  }
  if (S.tab === 'warn') body = flags.map(f => `<div class="card"><b class="bad">${esc(nameOf(f.id))}</b><p>${esc(f.text)}</p></div>`).join('') || '<div class="card ok">No alerts.</div>';
  if (S.tab === 'check') {
    // A stable pick: five of today's calls, chosen by tracking number so the list does not jump around.
    const key = p => [...p.tracking].reverse().join('');
    const sample = S.callers.flatMap(c => all.filter(p => p.calledBy === c.id && p.calledDay === today && !p.extra).sort((a, b) => key(a).localeCompare(key(b))).slice(0, 5));
    body = `<p class="mute">Call these customers yourself and ask if your team called them.</p>` + (sample.map(p => `<div class="card"><b>${esc(p.tracking)} · ${esc(p.city)}</b>${p.phone ? `<a class="btn" href="tel:${esc(p.phone)}">📞 ${esc(p.phone)}</a>` : ''}<p>${esc(nameOf(p.calledBy))} saved: ${esc(summary(p))}</p>
${p.check ? `<p class="${p.check === 'ok' ? 'ok' : 'bad'}">${p.check === 'ok' ? 'Confirmed' : 'Customer says nobody called'}</p>` : `<div class="two"><button class="yes" data-check="ok" data-id="${esc(p.tracking)}">Was called</button><button class="no" data-check="not-called" data-id="${esc(p.tracking)}">Not called</button></div>`}</div>`).join('') || '<div class="card">No calls yet today.</div>');
  }
  if (S.tab === 'import') {
    const pv = S.preview;
    body = `<div class="card"><h2>Upload courier report</h2><p class="mute">Choose the Excel or CSV file from the courier, or paste tracking numbers, one per line. New failed parcels are shared between callers. A parcel called on an earlier day that is in the report again comes back for a new call. Delivered and returned results are updated.</p>
<label for="courier">Courier</label><select id="courier">${COURIERS.map(x => `<option ${S.courier === x ? 'selected' : ''}>${x}</option>`).join('')}</select>
<input id="file" type="file" accept=".csv,.xlsx,.xls,.txt" aria-label="Report file">
<textarea id="pasted" rows="4" aria-label="Tracking numbers" placeholder="Or paste here"></textarea><button data-a="read">Read</button></div>
${pv ? `<div class="card"><b>${pv.rows.length} parcels found</b><p class="mute">${pv.rows.filter(r => r.phone).length} with phone number · ${pv.rows.filter(r => outcomeOf(r.status)).length} already delivered or returned</p><button class="primary" data-a="import">Add to app</button></div>` : ''}`;
  }
  if (S.tab === 'callers') body = `<form id="addcaller" class="card"><h2>Add a caller</h2><label for="cname">Name</label><input id="cname" required>
<label for="cuser">Username (small letters, no spaces)</label><input id="cuser" pattern="[a-z0-9._]{3,30}" required autocomplete="off">
<label for="cpass">Password (at least 6)</label><input id="cpass" type="password" minlength="6" required autocomplete="new-password">
<p>Couriers (tick one or more)</p>${COURIERS.map(x => `<label><input type="checkbox" name="cc" value="${x}" style="width:auto;margin-right:10px">${x}</label>`).join('')}<button class="primary">Create login</button></form>
${S.callers.map(c => `<div class="card"><div class="top"><b>${esc(c.name)}</b><button data-toggle="${c.id}">${c.active ? 'Stop access' : 'Allow access'}</button></div><p class="mute">Username: ${esc(c.username)}${c.active ? '' : ' · stopped'}</p><div class="three">${COURIERS.map(x => `<button class="${couriersOf(c).includes(x) ? 'primary' : ''}" data-cour="${c.id}" data-name="${x}">${couriersOf(c).includes(x) ? '✓ ' : ''}${x}</button>`).join('')}</div></div>`).join('')}`;
  return header('Admin') + tabs + (S.note ? `<div class="card"><b class="ok">${esc(S.note)}</b></div>` : '') + body;
}

function draw() {
  // Do not wipe what someone is typing when live data arrives.
  const keep = ['trk', 'txt', 'pasted', 'cname', 'cuser', 'cpass', 'u', 'p', 'pcourier']
    .map(id => [id, document.getElementById(id)]).filter(x => x[1]).map(([id, el]) => [id, el.value, el === document.activeElement]);
  const ticked = [...document.querySelectorAll('input[name="cc"]:checked')].map(x => x.value);
  const file = document.getElementById('file');
  const screen = !S.me ? loginScreen() : S.me.role === 'admin' ? admin() : S.cur ? question() : S.view ? viewScreen() : callerHome();
  root.innerHTML = (S.error ? `<div class="card"><b class="bad">${esc(S.error)}</b></div>` : '') + screen;
  keep.forEach(([id, value, focused]) => { const el = document.getElementById(id); if (el) { el.value = value; if (focused) el.focus(); } });
  document.querySelectorAll('input[name="cc"]').forEach(x => { x.checked = ticked.includes(x.value); });
  if (file?.files.length) document.getElementById('file')?.replaceWith(file);
}

/* ---------- actions ---------- */
function start(p, fix) {
  S.cur = { ...p, fix, tapped: fix ? !!p.tapped : false };
  S.view = null; S.step = 1; S.custom = false;
}

async function openParcel(value) {
  const t = cleanTracking(value);
  const courier = document.getElementById('pcourier')?.value || couriersOf(S.me)[0];
  S.note = ''; S.saved = null;
  if (t.length < 6) { S.note = 'Paste a full tracking number first.'; return; }
  let p = S.parcels.get(t);
  // Older finished parcels are not loaded. The rules refuse this read for a number that is not hers.
  if (!p) try { const snap = await getDoc(doc(db, 'parcels', t)); if (snap.exists()) p = snap.data(); } catch { }
  if (p && p.status !== 'pending') S.view = p;
  else start(p || { tracking: t, extra: true, isNew: true, courier }, false);
}

async function finish(result, remark = '') {
  const p = S.cur;
  // Every save is added to the history, so a corrected answer stays visible to the admin.
  const entry = { result, remark, by: S.me.id, day: dayKey(), at: Date.now(), type: p.fix ? 'fix' : 'call' };
  const data = { status: 'done', result, remark, calledBy: S.me.id, tapped: !!p.tapped };
  if (!p.fix) Object.assign(data, { calledAt: serverTimestamp(), calledDay: dayKey() });
  S.cur = null; S.saved = { tracking: p.tracking, courier: p.courier, result, remark }; draw();
  const ref = doc(db, 'parcels', p.tracking);
  try {
    if (p.isNew) await setDoc(ref, { ...data, history: [entry], tracking: p.tracking, courier: p.courier, assignedTo: S.me.id, extra: true });
    else await updateDoc(ref, { ...data, history: arrayUnion(entry) });
  } catch (e) {
    S.saved = null;
    S.note = e.code === 'permission-denied' ? `${p.tracking} was not saved. It belongs to another caller or is already done.` : `Not saved: ${e.message}`;
  }
  draw();
}

async function readReport() {
  const courier = document.getElementById('courier').value;
  const file = document.getElementById('file').files[0];
  let rows;
  if (file && /\.xlsx?$/i.test(file.name)) {
    const wb = XLSX.read(await file.arrayBuffer());
    rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: false, defval: '' });
  } else rows = parseCsv(file ? await file.text() : document.getElementById('pasted').value);
  const parcels = parseRows(rows);
  S.courier = courier;
  S.preview = parcels.length ? { courier, rows: parcels } : null;
  S.note = parcels.length ? '' : 'No tracking numbers found. Check the file has a tracking or consignment column.';
  draw();
}

async function importParcels() {
  const { courier, rows } = S.preview;
  S.preview = null; S.note = 'Adding parcels…';
  document.getElementById('pasted').value = ''; document.getElementById('file').value = ''; draw();
  const known = new Map();
  for (const r of rows) {
    const snap = await getDoc(doc(db, 'parcels', r.tracking));
    if (snap.exists()) known.set(r.tracking, snap.data());
  }
  const callers = S.callers.filter(c => c.active && couriersOf(c).includes(courier));
  const fresh = rows.filter(r => !known.has(r.tracking) && !outcomeOf(r.status));
  if (fresh.length && !callers.length) { S.note = `Add a ${courier} caller first.`; return draw(); }
  const pending = {};
  list().filter(p => p.status === 'pending').forEach(p => pending[p.assignedTo] = (pending[p.assignedTo] || 0) + 1);
  const writes = assign(fresh, callers, pending).map(({ status, ...p }) => [p.tracking, { ...p, courier, status: 'pending', addedDay: dayKey() }]);
  let updated = 0, again = 0;
  for (const r of rows) {
    const old = known.get(r.tracking), outcome = outcomeOf(r.status);
    if (old && outcome && old.outcome !== outcome) {
      updated++;
      // A parcel that is finished no longer needs a call.
      writes.push([r.tracking, old.status === 'pending' ? { outcome, status: 'closed' } : { outcome }]);
    } else if (old && !outcome && reopens(old, dayKey())) {
      // Same caller if she still handles this courier, otherwise another one.
      const to = (callers.find(c => c.id === old.assignedTo) || callers[0])?.id;
      if (to) { again++; writes.push([r.tracking, { status: 'pending', assignedTo: to, tapped: false }]); }
    }
  }
  for (let i = 0; i < writes.length; i += 400) {
    const batch = writeBatch(db);
    writes.slice(i, i + 400).forEach(([id, data]) => batch.set(doc(db, 'parcels', id), data, { merge: true }));
    await batch.commit();
  }
  S.note = `${fresh.length} new parcels shared. ${updated} results updated. ${again} failed again and need a new call.`;
  draw();
}

async function addCaller() {
  const v = id => document.getElementById(id).value.trim();
  const name = v('cname'), username = v('cuser'), password = document.getElementById('cpass').value;
  const couriers = [...document.querySelectorAll('input[name="cc"]:checked')].map(x => x.value);
  if (!couriers.length) { S.note = 'Tick at least one courier.'; return draw(); }
  // A second app instance keeps the admin logged in while the new login is created.
  const temp = initializeApp(firebaseConfig, 'temp' + Date.now());
  try {
    const cred = await createUserWithEmailAndPassword(getAuth(temp), emailFor(username), password);
    await setDoc(doc(db, 'users', cred.user.uid), { name, username, couriers, role: 'caller', active: true });
    await signOut(getAuth(temp));
    document.getElementById('addcaller')?.reset();
    S.note = `${name} can now log in with username "${username}".`;
  } catch (e) {
    S.note = e.code === 'auth/email-already-in-use' ? 'That username is already used.' : e.message;
  } finally { await deleteApp(temp); draw(); }
}

root.addEventListener('submit', async e => {
  e.preventDefault(); S.error = '';
  if (e.target.id === 'login') {
    try { await signInWithEmailAndPassword(auth, emailFor(document.getElementById('u').value.trim()), document.getElementById('p').value); }
    catch { S.error = 'Wrong username or password.'; draw(); }
  }
  if (e.target.id === 'paste') { const el = document.getElementById('trk'), v = el.value; el.value = ''; await openParcel(v); draw(); }
  if (e.target.id === 'addcaller') addCaller();
});

root.addEventListener('click', async e => {
  const b = e.target.closest('button,a[data-a]');
  if (!b || (b.tagName === 'BUTTON' && b.closest('form'))) return;
  const d = b.dataset, a = d.a;
  try {
    if (a === 'call') { S.cur.tapped = true; return; }
    if (a === 'logout') return signOut(auth);
    if (a === 'back') { if (S.view) S.view = null; else if (S.step > 1) { S.step--; S.custom = false; } else S.cur = null; }
    else if (a === 'again') start(S.view, false);
    else if (a === 'fix') start(S.view, true);
    else if (a === 'py') S.step = 2;
    else if (a === 'wy') S.step = 3;
    else if (a === 'pn') return finish('np');
    else if (a === 'wn') return finish('no');
    else if (d.rem !== undefined) return finish('yes', REMARKS[d.rem]);
    else if (a === 'cu') S.custom = true;
    else if (a === 'cs') { const t = document.getElementById('txt').value.trim(); return t ? finish('yes', t) : undefined; }
    else if (d.tr) await openParcel(d.tr);
    else if (d.copy) { await navigator.clipboard.writeText(d.copy); b.textContent = 'Copied'; return; }
    else if (d.tab) { S.tab = d.tab; S.note = ''; }
    else if (d.card) S.open = S.open === d.card ? '' : d.card;
    else if (d.check) await updateDoc(doc(db, 'parcels', d.id), { check: d.check });
    else if (d.toggle) await updateDoc(doc(db, 'users', d.toggle), { active: !S.callers.find(c => c.id === d.toggle).active });
    else if (d.cour) {
      const has = couriersOf(S.callers.find(c => c.id === d.cour));
      const couriers = has.includes(d.name) ? has.filter(x => x !== d.name) : [...has, d.name];
      if (couriers.length) await updateDoc(doc(db, 'users', d.cour), { couriers });
    }
    else if (d.move) {
      const batch = writeBatch(db);
      const theirs = couriersOf(S.callers.find(c => c.id === d.to));
      list().filter(p => p.assignedTo === d.move && p.status === 'pending' && theirs.includes(p.courier)).slice(0, 400)
        .forEach(p => batch.update(doc(db, 'parcels', p.tracking), { assignedTo: d.to }));
      await batch.commit();
    }
    else if (a === 'read') return await readReport();
    else if (a === 'import') return await importParcels();
    draw();
  } catch (err) { fail(err); }
});
