'use strict';
{
// Requests are no longer offered in the form; their names stay so that earlier ones still read correctly.
const KIND = { change: 'Αλλαγή', problem: 'Πρόβλημα', request: 'Αίτημα' };
const SUB = {
  change: { device: 'Αλλαγή Υλικού', wiring: 'Αλλαγή Καλωδίωσης', layout: 'Αλλαγή Διάταξης Πίνακα', other: 'Άλλη Αλλαγή' },
  request: { material: 'Παραγγελία Υλικού', labels: 'Ταμπελάκια', ask: 'Άλλο Αίτημα' } };
const kindName = r => SUB[r.kind]?.[r.sub] || KIND[r.kind] || SUB.change[r.kind]; // early reports have the kind of change itself as their category
const whatName = r => r.kind === 'problem' ? 'Περιγραφή' : r.kind !== 'request' ? 'Αλλαγή' : r.sub === 'material' ? 'Υλικό' : 'Αίτημα';
const STATUS = { info: 'Ενημέρωση', pending: 'Ανοιχτό πρόβλημα', resolved: 'Λύθηκε', withdrawn: 'Αποσύρθηκε', approved: 'Εγκρίθηκε', rejected: 'Απορρίφθηκε' };
const asksApproval = r => r.stage === 'stopped' && !['problem', 'request'].includes(r.kind) && (!r.reason || ['approved', 'rejected'].includes(r.status)); // the technician stopped until it is approved; with a problem chosen too, it is an open problem instead
const statusName = r => r.status === 'pending' && asksApproval(r) ? 'Θέλει έγκριση' : STATUS[r.status];
let REASONS = ['Λάθος επιλογή υλικού', 'Λάθος στο ηλεκτρολογικό σχέδιο', 'Δεν χωράει', 'Δεν υπάρχει στην αποθήκη', 'Άλλο']; // for the last one the person writes the problem
const ROLES = { technician: 'Τεχνικός', quality: 'Μηχανικός Ελέγχου Ποιότητας', engineer: 'Μελετητής' }; // quality control has the technicians' rights
const as = role => ({ technician: 'τεχνικός', quality: 'μηχανικός ελέγχου ποιότητας' }[role] || 'μελετητής');
const DEMO = window.DEMO_API;
const app = document.getElementById('app');
let fixing = null; // a sent report being corrected by its technician, while its project is not open yet
let me = null, reports = [], filter = 'main', query = '', draft = null, sending = false, note = '', pushOn = false, freshCode = null;

// Everything typed by people goes in as text, never as HTML.
function h(tag, props, ...kids) {
  const [name, ...cls] = tag.split('.'), el = document.createElement(name);
  if (cls.length) el.className = cls.join(' ');
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value' || k === 'checked' || k === 'disabled') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat().filter(x => x != null && x !== false));
  return el;
}
const go = to => { if (location.hash.slice(1) === to) render(); else location.hash = to; };
const time = t => new Date(t).toLocaleString('el-GR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const photo = (r, i) => DEMO ? DEMO.photo(r, i) : `api/photos/${r.number}/${i}${r.edited ? '?v=' + r.edited : ''}`; // the phone keeps photos, so a corrected report needs a new address

async function api(path, body, method) {
  if (DEMO) return DEMO.call(path, body, method);
  let res;
  try {
    res = await fetch('api/' + path, body === undefined && !method ? {} : { method: method || 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
  } catch { throw Object.assign(new Error('Δεν υπάρχει σύνδεση. Δοκίμασε ξανά σε λίγο.'), { offline: true }); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && !['login', 'signup', 'forgot'].includes(path)) { me = null; render(); }
    throw Object.assign(new Error(data.error || 'Ο διακομιστής δεν απαντά. Δοκίμασε ξανά.'), { status: res.status });
  }
  return data;
}

// ---------- unsent report, kept on the phone with its photos ----------
const store = mode => new Promise((ok, no) => {
  const q = indexedDB.open('panel', 1);
  q.onupgradeneeded = () => q.result.createObjectStore('d');
  q.onerror = () => no(q.error);
  q.onsuccess = () => ok(q.result.transaction('d', mode).objectStore('d'));
});
const newDraft = () => ({ clientId: Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join(''),
  kind: 'change', sub: 'device', project: '', panel: '', tag: '', was: '', now: '', why: '', reason: '', other: '', photos: [] });
async function loadDraft() {
  try { const s = await store('readonly'); return await new Promise(ok => { const q = s.get('draft'); q.onsuccess = () => ok(q.result || newDraft()); q.onerror = () => ok(newDraft()); }); }
  catch { return newDraft(); }
}
let saving;
const keep = now => { clearTimeout(saving); saving = setTimeout(async () => { try { const s = await store('readwrite'); if (draft) s.put(draft, 'draft'); } catch {} }, now ? 0 : 400); };

// A person's photo in a circle, or the first letters of the name.
const face = (u, big) => h('span.face' + (big ? '.big' : ''), { 'aria-hidden': 'true' }, u.face ? h('img', { src: `api/faces/${u.id}/${u.face}`, alt: '' }) : u.name.split(' ').slice(0, 2).map(x => x[0]).join('').toLocaleUpperCase('el'));
const who = (u, ...more) => h('div.who', null, face(u), h('div', null, h('h2', null, u.name), more));
async function square(file) { // the middle of the picture, small enough to load quickly
  const url = URL.createObjectURL(file);
  try {
    const img = new Image(); img.src = url; await img.decode();
    const a = Math.min(img.naturalWidth, img.naturalHeight), c = document.createElement('canvas'), size = Math.min(480, a);
    c.width = c.height = size;
    c.getContext('2d').drawImage(img, (img.naturalWidth - a) / 2, (img.naturalHeight - a) / 2, a, a, 0, 0, size, size);
    return c.toDataURL('image/jpeg', .85);
  } finally { URL.revokeObjectURL(url); }
}
const showPhoto = (src, alt) => { const d = h('dialog', { onclose: () => d.remove() }, h('img', { src, alt }), h('button', { onclick: () => d.close() }, 'Κλείσιμο')); document.body.append(d); d.showModal(); };
async function shrink(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image(); img.src = url; await img.decode();
    const k = Math.min(1, 1800 / Math.max(img.naturalWidth, img.naturalHeight)), c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', .8);
  } finally { URL.revokeObjectURL(url); }
}

// ---------- notifications ----------
const iphone = /iPhone|iPad/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const canPush = !DEMO && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const keyBytes = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
async function checkPush() {
  if (!canPush || !me) return;
  const reg = await navigator.serviceWorker.ready, sub = await reg.pushManager.getSubscription();
  pushOn = !!sub && Notification.permission === 'granted';
  if (pushOn) await api('push/subscribe', { sub: sub.toJSON() }); // keeps the server's copy current
}
async function enablePush() {
  note = '';
  try {
    if (await Notification.requestPermission() !== 'granted') throw new Error('Οι ειδοποιήσεις είναι κλειστές. Άνοιξέ τες από τις ρυθμίσεις του κινητού για αυτή την εφαρμογή.');
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription() || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(me.pushKey) });
    await api('push/subscribe', { sub: sub.toJSON() });
    pushOn = true;
    const { sent } = await api('push/test', {});
    if (!sent) note = 'Η δοκιμαστική ειδοποίηση δεν στάλθηκε. Δοκίμασε ξανά αργότερα.';
  } catch (e) { note = e.message; }
  render();
}

// ---------- screens ----------
const lamp = s => h('span.lamp.' + s, { 'aria-hidden': 'true' });
const err = () => h('p.err', { role: 'alert' }, note);
const back = () => h('button.plain.goback.back', { type: 'button', onclick: () => go('') }, '‹ Πίσω');

function installHelp() {
  return h('div.card', null, h('h2', null, 'Βάλε την εφαρμογή στο κινητό'),
    iphone ? h('ol', null, h('li', null, 'Άνοιξε αυτή τη σελίδα στο Safari.'), h('li', null, 'Πάτησε το κουμπί κοινοποίησης (τετράγωνο με βέλος).'), h('li', null, 'Διάλεξε «Προσθήκη στην οθόνη Αφετηρίας».'), h('li', null, 'Άνοιξε την εφαρμογή από το νέο εικονίδιο και συνδέσου από εκεί.'))
      : h('ol', null, h('li', null, 'Άνοιξε αυτή τη σελίδα στο Chrome.'), h('li', null, 'Πάτησε το μενού με τις τρεις τελείες.'), h('li', null, 'Διάλεξε «Προσθήκη στην αρχική οθόνη» ή «Εγκατάσταση».'), h('li', null, 'Άνοιξε την εφαρμογή από το νέο εικονίδιο.')));
}

const newCred = () => ({ name: '', password: '', setup: '', role: '', phone: '', phoneOpen: false, kept: false, pin: '' });
const DOTS = '••••••••••'; // stands for the password of a remembered sign-in, which the device itself never has
const NAME_KEY = 'last-name'; // only the name, for when the sign-in itself is no longer remembered
const keepName = name => { try { if (name) localStorage.setItem(NAME_KEY, name); } catch {} };
const lastName = () => { try { return localStorage.getItem(NAME_KEY) || ''; } catch { return ''; } };
const HERE_KEY = 'signed-in-here'; // how to put the app on the phone is shown only until the first sign-in on it, and during that one
const wasHere = () => { try { return !!localStorage.getItem(HERE_KEY) || !!lastName(); } catch { return false; } };
let firstHere = false;
const keepCred = name => { cred = { ...newCred(), name: name || lastName(), password: name ? DOTS : '', kept: !!name }; };
let auth = 'login', cred = newCred(), welcome = '', needSetup = false, trial = !!DEMO, test = false, showPassword = false;
const passwordField = (id, label, auto) => {
  const input = h('input', { id, type: showPassword ? 'text' : 'password', autocomplete: auto, autocapitalize: 'none', spellcheck: 'false', required: true, maxlength: 200, minlength: auto === 'new-password' ? 8 : null, value: cred.password, oninput: e => { cred.password = e.target.value; cred.kept = false; show.hidden = false; } });
  input.addEventListener('beforeinput', () => { if (cred.kept) { forget(); input.value = ''; } });
  const forget = () => { cred.kept = false; cred.password = ''; show.hidden = false; };
  const show = h('label.show', { for: 'show', hidden: cred.kept }, h('input', { type: 'checkbox', id: 'show', checked: showPassword, onchange: e => { showPassword = e.target.checked; input.type = showPassword ? 'text' : 'password'; } }), 'Εμφάνιση κωδικού');
  return h('div.pass', null, h('label.f', { for: id }, label, input), show);
};
// 4 numbers, for a forgotten password; hidden: when it is used, not when it is chosen
const pinField = (o, id, label, hidden) => h('label.f', { for: id }, label, h('input.pin', { id, type: hidden ? 'password' : 'text', inputmode: 'numeric', autocomplete: 'off', required: true, minlength: 4, maxlength: 4, pattern: '[0-9]{4}', title: '4 αριθμοί', value: o.pin, oninput: e => { o.pin = e.target.value; } }));
const pinHelp = () => h('p.soft', null, 'Με αυτό βάζεις μόνος σου νέο κωδικό, αν τον ξεχάσεις. Μην το πεις σε κανέναν.');
const submit = work => async e => {
  e.preventDefault(); if (sending) return;
  sending = true; note = welcome = '';
  const b = e.target.querySelector('.main'); b.disabled = true;
  try { await work(); } catch (x) { note = x.message; }
  sending = false; render();
};
const enter = async () => { shutLists(); firstHere = !wasHere(); try { localStorage.setItem(HERE_KEY, '1'); } catch {} keepName(cred.name.trim()); cred = newCred(); showPassword = false; await start(); };
const turn = to => { auth = to; note = welcome = ''; cred.password = ''; cred.pin = ''; if (cred.kept) cred = { ...newCred(), name: to === 'forgot' ? cred.name : '' }; render(); };

function loginView() {
  const isNew = auth === 'signup', forgot = auth === 'forgot';
  const name = h('input', { id: 'name', autocomplete: 'username', autocapitalize: 'words', spellcheck: 'false', required: true, maxlength: 60, value: cred.name, oninput: e => { cred.name = e.target.value; if (cred.kept) { const x = document.getElementById('pass'); x.value = ''; x.dispatchEvent(new Event('input')); } } });
  const own = isNew && h('fieldset.own', { hidden: needSetup || cred.role === 'engineer', disabled: needSetup || cred.role === 'engineer' }, pinField(cred, 'new-pin', 'Διάλεξε PIN (4 αριθμοί)'), pinHelp());
  return h('main', null, h('div.narrow', null, h('h1', null, isNew ? 'Νέος χρήστης' : forgot ? 'Νέος κωδικός' : 'SABO Panel Reports System'),
    welcome && h('div.card', { role: 'status' }, h('p', null, welcome)),
    isNew ? h('form.card', { onsubmit: submit(async () => {
      const { phoneOpen, kept, pin, ...rest } = cred, data = needSetup || rest.role === 'engineer' ? rest : { ...rest, pin }, r = await api('signup', data);
      if (r.pending) { welcome = `Το προφίλ σου είναι έτοιμο, ${cred.name}. Μόλις το εγκρίνει ο μελετητής, μπες με το ονοματεπώνυμο και τον κωδικό σου.`; auth = 'login'; cred = { ...newCred(), name: cred.name }; } else await enter();
    }) }, !needSetup && h('fieldset', null, h('legend', null, 'Είμαι'), h('div.opts.roles', null, Object.entries(ROLES).map(([v, t]) =>
      h('label', null, h('input', { type: 'radio', name: 'role', id: 'role-' + v, value: v, required: true, checked: cred.role === v, onchange: () => { cred.role = v; own.hidden = own.disabled = v === 'engineer'; } }), v === 'quality' ? h('span', null, 'Μηχανικός Ελέγχου', h('br'), 'Ποιότητας') : t)))), h('label.f', { for: 'name' }, 'Ονοματεπώνυμο', name), passwordField('new-pass', 'Διάλεξε κωδικό (τουλάχιστον 8 χαρακτήρες)', 'new-password'), own,
      h('details.more', { open: cred.phoneOpen, ontoggle: e => { cred.phoneOpen = e.target.open; } }, h('summary', null, 'Προσθήκη αριθμού τηλεφώνου'),
        h('label.f', { for: 'new-phone' }, 'Κινητό τηλέφωνο (προαιρετικά)', h('input', { id: 'new-phone', type: 'tel', inputmode: 'tel', autocomplete: 'tel', maxlength: 40, placeholder: 'π.χ. 69XXXXXXXX', value: cred.phone, oninput: e => { cred.phone = e.target.value; } })), h('p.soft', null, 'Το βλέπουν όλοι οι χρήστες της εφαρμογής.')),
      needSetup && h('label.f', { for: 'setup' }, 'Κωδικός εγκατάστασης, από το παράθυρο στον υπολογιστή', h('input', { id: 'setup', autocomplete: 'off', required: true, value: cred.setup, oninput: e => { cred.setup = e.target.value; } })),
      note && err(), h('button.main', null, 'Δημιουργία προφίλ'))
      : forgot ? h('form.card', { onsubmit: submit(async () => {
        try { await api('forgot', { name: cred.name, pin: cred.pin, password: cred.password }); } catch (x) { if (x.status === 401) cred.pin = ''; throw x; }
        auth = 'login'; await enter();
      }) }, h('label.f', { for: 'name' }, 'Όνομα χρήστη (ονοματεπώνυμο)', name), pinField(cred, 'pin', 'PIN (4 αριθμοί)', true), passwordField('new-pass', 'Νέος κωδικός (τουλάχιστον 8 χαρακτήρες)', 'new-password'),
        note && err(), h('button.main', null, 'Αλλαγή και σύνδεση'), h('p.soft', null, 'Ξέχασες και το PIN; Ζήτησε προσωρινό κωδικό από τον μελετητή.'))
      : h('form.card', { onsubmit: submit(async () => { try { await api('login', cred.kept ? { name: cred.name, kept: true } : { name: cred.name, password: cred.password }); } catch (x) { if (cred.kept && x.status === 401) { cred.kept = false; cred.password = ''; } throw x; } await enter(); }) },
        h('label.f', { for: 'name' }, 'Όνομα χρήστη (ονοματεπώνυμο)', name), passwordField('pass', 'Κωδικός', 'current-password'), note && err(), h('button.main', null, 'Σύνδεση')),
    h('button.new', { type: 'button', onclick: () => turn(isNew || forgot ? 'login' : 'signup') }, isNew ? 'Έχω ήδη προφίλ' : forgot ? 'Επιστροφή στη σύνδεση' : 'Νέος χρήστης'),
    !isNew && !forgot && h('button.plain', { type: 'button', onclick: () => turn('forgot') }, 'Ξέχασα τον κωδικό'),
    !isNew && !forgot && h('div.soft.purpose', null, h('p', null, 'Σκοπός της εφαρμογής είναι η διευκόλυνση των τεχνικών και μελετητών για την γρηγορότερη και ευκολότερη επίλυση των προβλημάτων.', h('br'), 'Παρακαλώ χρησιμοποιήστε την για κάθε αλλαγή ή πρόβλημα που συναντάτε, όσο μικρό κι αν είναι, ώστε να βρίσκουμε τη λύση μαζί.')),
    trial && !isNew && !forgot && h('div.card', null, h('h2', null, 'Για τη δοκιμή'), h('p.soft', null, test ? 'Μπες χωρίς κωδικό, με δοκιμαστικό λογαριασμό. Όσοι δοκιμάζουν μοιράζονται τον ίδιο και ό,τι αλλάζεις φαίνεται σε όλους.' : 'Μπες κατευθείαν με έτοιμο λογαριασμό. Μη γράψεις εδώ πραγματικό κωδικό σου.'),
      h('div.bar', null, ...(DEMO ? ['g', 'e'] : ['g', 'q', 'e']).map(id => h('button', { type: 'button', onclick: async () => { note = welcome = ''; filter = 'main'; try { if (DEMO) DEMO.enter(id); else await api('trial', { role: { g: 'technician', q: 'quality', e: 'engineer' }[id] }); await enter(); } catch (x) { note = x.message; render(); } } }, { g: 'Ως τεχνικός', q: 'Ως μηχανικός ελέγχου ποιότητας', e: 'Ως μελετητής' }[id])))),
    !installed && !wasHere() && /Android|iPhone|iPad/.test(navigator.userAgent) && !DEMO && installHelp()));
}
function chooseView() {
  return h('main', null, h('div.narrow', null, h('h1', null, 'Διάλεξε νέο κωδικό'), h('p', null, `${me.name}, μπήκες με προσωρινό κωδικό. Διάλεξε τώρα τον δικό σου.`),
    h('form.card', { onsubmit: submit(async () => { await api('password', { password: cred.password, ...(me.role !== 'engineer' && { pin: cred.pin }) }); await enter(); }) }, passwordField('new-pass', 'Νέος κωδικός (τουλάχιστον 8 χαρακτήρες)', 'new-password'), me.role !== 'engineer' && [pinField(cred, 'new-pin', 'Νέο PIN (4 αριθμοί)'), pinHelp()], note && err(), h('button.main', null, 'Αποθήκευση'))));
}

function pushNotice() {
  if (DEMO || pushOn) return null;
  if (canPush) return h('div.notice', null, h('span', null, me.role === 'engineer' ? 'Άνοιξε τις ειδοποιήσεις για να μαθαίνεις αμέσως κάθε αλλαγή.' : 'Άνοιξε τις ειδοποιήσεις για να βλέπεις αμέσως την απάντηση.'),
    h('button', { onclick: enablePush }, 'Άνοιγμα ειδοποιήσεων'));
  if (iphone && !installed && firstHere) return installHelp();
  return null;
}

function binIcon() {
  const icon = h('span.bin', { 'aria-hidden': 'true' });
  icon.innerHTML = '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5"/></svg>';
  return icon;
}
function camIcon() {
  const icon = h('span.bin', { 'aria-hidden': 'true' });
  icon.innerHTML = '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13.5" r="3.7"/></svg>';
  return icon;
}
function penIcon() {
  const icon = h('span.bin', { 'aria-hidden': 'true' });
  icon.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20l1-4.5L16.5 4a2 2 0 0 1 2.8 0l.7.7a2 2 0 0 1 0 2.8L8.500 19 4 20zM14.500 6l3.500 3.500"/></svg>';
  return icon;
}
// the problems a report can choose from: one list for everybody, changed only by the admin engineer (me.admin, from the server); the last one, "other", always stays
function editReasons() {
  let rows = REASONS.slice(0, -1).map(t => ({ was: t, text: t }));
  const list = h('div.list'), fail = h('p.err', { role: 'alert' });
  const draw = at => {
    list.replaceChildren(...rows.map((o, i) => h('div.reason', null,
      h('input', { id: 'reason-' + i, 'aria-label': 'Επιλογή ' + (i + 1), autocomplete: 'off', maxlength: 60, value: o.text, oninput: e => { o.text = e.target.value; } }),
      h('button.trash', { type: 'button', title: 'Αφαίρεση', 'aria-label': 'Αφαίρεση: ' + (o.text || 'επιλογή ' + (i + 1)), onclick: () => { rows = rows.filter(x => x !== o); draw(Math.min(i, rows.length - 1)); } }, binIcon()))));
    if (at != null) document.getElementById('reason-' + at)?.focus();
  };
  const save = async e => {
    e.preventDefault(); const btn = e.currentTarget.querySelector('.good'); btn.disabled = true; fail.textContent = '';
    try {
      REASONS = [...await api('reasons', { reasons: rows.map(o => o.text.trim()).filter(Boolean) }), 'Άλλο'];
      for (const x of [draft, fixing]) { const o = x?.reason && rows.find(y => y.was === x.reason); if (o) x.reason = o.text.trim(); } // a chosen one keeps its place under the new name
      keep(true); d.close(); render('edit-reasons');
    } catch (x) { btn.disabled = false; fail.textContent = x.message; }
  };
  const d = h('dialog.ask', { onclose: () => d.remove(), 'aria-labelledby': 'ask-title' }, h('h2', { id: 'ask-title' }, 'Επιλογές προβλήματος'),
    h('p.soft', null, 'Αλλάζουν για όλους. Οι αναφορές που έχουν σταλεί μένουν όπως είναι και το «Άλλο» υπάρχει πάντα.'),
    h('form', { onsubmit: save }, list, h('button', { type: 'button', onclick: () => { rows.push({ was: null, text: '' }); draw(rows.length - 1); } }, 'Προσθήκη επιλογής'), fail,
      h('div.bar', null, h('button.good', null, 'Αποθήκευση'), h('button', { type: 'button', autofocus: true, onclick: () => d.close() }, 'Άκυρο'))));
  draw(); document.body.append(d); d.showModal();
}
function trashButton(r, current) {
  const ask = () => {
    const fail = h('p.err', { role: 'alert' });
    const d = h('dialog.ask', { onclose: () => d.remove(), 'aria-labelledby': 'ask-title' }, h('h2', { id: 'ask-title' }, `Διαγραφή αναφοράς #${r.number};`), h('p', null, h('b', null, panelName(r)), h('br'), h('span.clip', null, r.now)), h('p.soft', null, 'Θα φύγει από την εφαρμογή για όλους.'), fail,
      h('div.bar', null, h('button.bad', { onclick: async e => {
        const btn = e.currentTarget; btn.disabled = true;
        try { await api('reports/' + r.number, {}, 'DELETE'); } catch (x) { if (x.status !== 404) { btn.disabled = false; fail.textContent = x.message; return; } }
        reports = reports.filter(x => x.number !== r.number); delete replies[r.number]; d.close(); if (r.number === current) go(''); else render();
      } }, 'Διαγραφή'), h('button', { autofocus: true, onclick: () => d.close() }, 'Άκυρο')));
    document.body.append(d); d.showModal();
  };
  return h('button.trash', { 'aria-label': `Διαγραφή αναφοράς #${r.number}, ${panelName(r)}`, title: 'Διαγραφή', onclick: ask }, binIcon());
}
// the pencil on a report: for its sender and for every engineer, until it is answered
function fixButton(r) {
  if (!(me.role === 'engineer' || r.by.id === me.id) || !['info', 'pending'].includes(r.status) || projectOf(r)?.done) return null;
  return h('button.pen', { type: 'button', 'aria-label': `Επεξεργασία αναφοράς #${r.number}, ${panelName(r)}`, title: 'Επεξεργασία', onclick: () => openFix(r.number, null, 'list') }, penIcon());
}
// a report sent only to inform stays in the engineers' own tab until one of them ticks it
const toNote = r => r.status === 'info' && !r.noted;
async function noteReport(r, done, el, fail) {
  el.disabled = true; note = '';
  try { const n = await api(`reports/${r.number}/noted`, { done }); reports = reports.map(x => x.number === n.number ? n : x); }
  catch (x) { if (fail) { el.disabled = false; fail.textContent = x.message; return; } note = x.message; }
  render();
}
function noteCard(r) {
  if (me.role !== 'engineer' || r.status !== 'info') return null;
  const fail = h('p.err', { role: 'alert' });
  return h('div.card', null, h('h2', null, 'Ενημέρωση'), h('p', null, r.noted ? `Τικαρίστηκε από ${r.noted.name}, ${time(r.noted.at)}` : 'Μένει στην καρτέλα «Ενημέρωση» μέχρι να την τικάρει ένας μελετητής.'), fail,
    h('button' + (r.noted ? '' : '.good'), { type: 'button', onclick: e => noteReport(r, !r.noted, e.currentTarget, fail) }, r.noted ? 'Επιστροφή στην «Ενημέρωση»' : 'Έγινε'));
}
function listView(current) {
  if (filter === 'info' && me.role !== 'engineer') filter = 'main';
  const eng = me.role === 'engineer', q = query.toLocaleLowerCase('el');
  const main = r => r.status === 'pending' && (eng || r.by.id === me.id); // the yellow ones, the rest are under all
  const shown = reports.filter(r => (filter === 'all' || (filter === 'info' ? toNote(r) : main(r))) && [projectName(r), panelName(r), panelName(r).replace(/Τ(?=\d{5}$)/, 'T'), r.tag, r.now, r.was, r.by.name, r.assigned?.name, '#' + r.number].join(' ').toLocaleLowerCase('el').includes(q));
  if (eng && filter === 'main') shown.sort((a, b) => (b.stage === 'stopped') - (a.stage === 'stopped') || b.number - a.number);
  const chip = (id, t) => h('button.chip', { 'aria-pressed': String(filter === id), onclick: () => { filter = id; render(); } }, t);
  const waiting = reports.filter(r => r.status === 'pending').length;
  const grouped = filter === 'all';
  const row = r => h('li', null, filter === 'info' && h('label.notetick', { title: 'Έγινε' }, h('input', { type: 'checkbox', 'aria-label': `Έγινε: αναφορά #${r.number}, ${panelName(r)}`, onchange: e => noteReport(r, true, e.currentTarget) })),
    h('button.row', { 'aria-current': String(r.number === current), onclick: () => go('r-' + r.number) }, filter !== 'info' && lamp(r.status),
    h('span', null, h('b', null, (grouped ? kindName(r) : panelName(r)) + (r.tag ? '  ' + r.tag : '')), h('span.clip', null, r.now),
      h('small.soft', null, r.stage === 'stopped' && r.status === 'pending' && h('span.urgent', null, 'Σταμάτησε η δουλειά. '), [filter !== 'info' && statusName(r), filter === 'main' && projectName(r), r.by.name, time(r.at), r.status === 'pending' && r.assigned && 'Ανάθεση: ' + r.assigned.name].filter(Boolean).join(', ')), gone(r))), fixButton(r), trashButton(r, current));
  return h('section.narrow' + (current ? '.hide' : ''), null, !current && pushNotice(), note && !current && err(),
    h('div.bar', null, chip('main', eng ? `Σε αναμονή (${waiting})` : `Δικές μου (${reports.filter(main).length})`), eng && chip('info', `Ενημέρωση (${reports.filter(toNote).length})`), chip('all', eng ? 'Όλες' : `Όλες (${waiting})`),
      h('input', { id: 'q', type: 'search', value: query, placeholder: 'Αναζήτηση', 'aria-label': 'Αναζήτηση', oninput: e => { query = e.target.value; render('q'); } })),
    filter === 'info' ? shown.length > 0 && h('div.panels', null, split(shown, workOf).map(([work, all]) => // one panel for each project, open until it is closed by hand
      fold('.panel', JSON.stringify(['rinfo', work]), true, { open: list => !!q || list.some(r => r.number === current), brief: !!q }, all, h('span', null, h('b', null, `${work} (${all.length})`), all.every(gone) && gone(all[0])), () => [h('ul.list', null, all.map(row))]))) :
    !grouped ? h('ul.list', null, shown.slice(0, 200).map(row)) : shown.length > 0 && h('div.panels', null, [['rwait', true, 'Σε αναμονή', 'Δεν περιμένει κάτι απάντηση.'], ['rdone', false, 'Ολοκληρώθηκε', 'Εδώ πάνε όσες απαντήθηκαν ή ήταν μόνο για ενημέρωση.']].map(([kind, first, title, none]) =>
      part(kind, first, title, shown.filter(r => (r.status === 'pending') === first), none, list => h('ul.list', null, list.map(row)), { open: list => list.length > 0 && (!!q || list.some(r => r.number === current)), brief: !!q }))),
    !shown.length && h('div.card', null, h('h2', null, q ? 'Δεν βρέθηκε κάτι' : filter === 'info' ? 'Δεν υπάρχει νέα ενημέρωση' : filter === 'main' && (eng || reports.length) ? 'Δεν περιμένει κάτι απάντηση' : 'Δεν υπάρχουν αναφορές ακόμα'),
      h('p.soft', null, q ? 'Δοκίμασε άλλη λέξη.' : eng ? filter === 'info' ? 'Εδώ μένουν οι αναφορές που στάλθηκαν μόνο για ενημέρωση, μέχρι να τις τικάρεις. Μετά τις βρίσκεις στο «Όλες».' : filter === 'main' ? 'Εδώ μένουν τα προβλήματα και οι αλλαγές που θέλουν έγκριση. Οι υπόλοιπες είναι στο «Όλες».' : 'Οι νέες αναφορές των τεχνικών εμφανίζονται εδώ.' : filter === 'main' && reports.length ? !eng ? 'Στο «Όλες» είναι οι υπόλοιπες δικές σου και όσες αφορούν τα έργα σου.' : 'Οι υπόλοιπες αναφορές είναι στο «Όλες».' : 'Πάτησε «Νέα αναφορά» όταν κάτι διαφέρει από το σχέδιο.')),
    eng && me.admin && h('button.new.withpen', { type: 'button', id: 'edit-reasons', onclick: editReasons }, penIcon(), 'Επιλογές προβλήματος'),
    !eng && h('button.main.fab', { onclick: () => go('new') }, 'Νέα αναφορά'));
}

const replies = {}; // message being typed, per report
function detailView(r) {
  const item = (t, d) => d ? h('div', null, h('dt', null, t), h('dd', null, d)) : null;
  const comment = h('textarea', { id: 'comment', value: replies[r.number] || '', maxlength: 1000, 'aria-describedby': 'cm', oninput: e => { replies[r.number] = e.target.value; } }), msg = h('p.err', { id: 'cm', role: 'alert' });
  const act = async (path, body, btn) => {
    if (path === 'message' && !comment.value.trim()) { msg.textContent = 'Γράψε ένα μήνυμα.'; comment.focus(); return; }
    if (path === 'reject' && !comment.value.trim()) { msg.textContent = 'Γράψε τι πρέπει να κάνει ο τεχνικός.'; comment.focus(); return; }
    btn.disabled = true;
    try { const n = await api(`reports/${r.number}/${path}`, { ...body, comment: path === 'withdraw' ? '' : comment.value }); delete replies[r.number]; reports = reports.map(x => x.number === n.number ? n : x); note = ''; render(); }
    catch (e) { btn.disabled = false; msg.textContent = e.message; }
  };
  const problem = r.kind === 'problem', eng = me.role === 'engineer', own = r.by.id === me.id, open = r.status === 'pending', approval = asksApproval(r), closed = r.status === 'resolved' || (approval && ['approved', 'rejected'].includes(r.status));
  const step = x => x.status && (x.status === 'pending' ? (approval ? 'Άνοιξε ξανά' : 'Δεν λύθηκε, άνοιξε ξανά') : STATUS[x.status]);
  const talk = ((open && eng) || r.history.length > 0) && h('div.card', null, h('h2', null, approval ? 'Έγκριση αλλαγής' : open || closed ? 'Επίλυση προβλήματος' : 'Ιστορικό'),
    r.history.length > 0 && h('ul.log', null, r.history.map(x => h('li', null, h('small.soft', null, x.name + ', ' + time(x.at)), step(x) && h('b', null, step(x)), x.comment && h('span', null, x.comment)))),
    open && (eng || own) && [h('label.f', { for: 'comment' }, own ? 'Μήνυμα στον μελετητή' : 'Μήνυμα στον τεχνικό', comment), msg,
      h('div.bar', null, !(eng && approval) && h('button.main', { onclick: e => act('message', {}, e.currentTarget) }, 'Αποστολή μηνύματος'), eng && !approval && h('button.good', { onclick: e => act('resolve', {}, e.currentTarget) }, 'Το πρόβλημα λύθηκε'),
        eng && approval && h('button.good', { onclick: e => act('approve', {}, e.currentTarget) }, 'Έγκριση'), eng && approval && h('button.bad', { onclick: e => act('reject', {}, e.currentTarget) }, 'Απόρριψη'))],
    closed && (eng || own) && h('details.more', null, h('summary', null, approval ? 'Χρειάζεται αλλαγή;' : 'Δεν λύθηκε;'), h('label.f', { for: 'comment' }, 'Τι συμβαίνει ακόμα; (προαιρετικά)', comment), msg, h('button', { onclick: e => act('reopen', {}, e.currentTarget) }, 'Άνοιγμα ξανά')));
  const others = leads.filter(u => u.id !== (r.assigned ? r.assigned.id : me.id));
  let assign = null;
  if (me.role === 'engineer' && r.status === 'pending' && others.length) {
    const to = h('select', { id: 'assign-to', required: true }, h('option', { value: '' }, 'Διάλεξε μελετητή'), others.map(u => h('option', { value: u.id }, u.name))), fail = h('p.err', { role: 'alert' });
    assign = h('form.card', { onsubmit: async e => {
      e.preventDefault(); const btn = e.currentTarget.querySelector('button'); btn.disabled = true;
      try {
        const n = await api(`reports/${r.number}/assign`, { to: to.value });
        reports = reports.map(x => x.number === n.number ? n : x); note = ''; render();
      } catch (x) { btn.disabled = false; fail.textContent = x.message; }
    } }, h('label.f', { for: 'assign-to' }, 'Ανάθεση σε άλλον μελετητή', to), fail, h('button', null, 'Αποστολή στον μελετητή'));
  }
  const zoom = i => showPhoto(photo(r, i), `Φωτογραφία ${i}`);
  return h('section.narrow', null, h('div', null, h('button.plain.goback', { type: 'button', onclick: () => go('') }, '‹ Πίσω')),
    h('div.card', null, h('div.head', null, lamp(r.status), h('div', null, h('h1', null, panelName(r)), h('p', null, `${statusName(r)}, αναφορά #${r.number}`))),
      r.stage === 'stopped' && r.status === 'pending' && h('p.urgent', null, asksApproval(r) ? 'Σταμάτησε η δουλειά. Περιμένει έγκριση.' : 'Σταμάτησε η δουλειά. Περιμένει απάντηση.'),
      h('dl', null, item('Έργο', gone(r) ? h('span', null, projectName(r), ' ', gone(r)) : requests.some(q => q.reports.includes(r.number)) ? h('span', null, projectName(r), h('small.gone', null, ' Περιμένει να ανοίξει το έργο')) : projectName(r)), item(leadsLabel(projectOf(r)), leadNames(projectOf(r))), item('Ανατέθηκε σε', r.assigned && `${r.assigned.name}, από ${r.assigned.by}`), item('Υπεύθυνοι τεχνικοί', projectOf(r)?.techs.map(crewName).join(', ')), item('Είδος', kindName(r)), item('Στοιχείο', r.tag),
        !problem && r.was ? h('div.swap', null, item('Στο σχέδιο', r.was), h('i', { 'aria-hidden': 'true' }, '→'), item('Αλλαγή', r.now)) : item(whatName(r), r.now),
        item('Πρόβλημα που υπήρξε', r.reason), item('Περιγραφή αλλαγής', r.why), !problem && r.kind !== 'request' && r.stage && r.stage !== 'stopped' && item('Στάδιο', r.stage === 'done' ? 'Έγινε ήδη' : 'Δεν έχει γίνει ακόμα'), item('Από', `${r.by.name}, ${time(r.at)}`)),
      r.photos > 0 && h('div.photos', null, Array.from({ length: r.photos }, (_, i) => h('button', { onclick: () => zoom(i + 1), 'aria-label': `Άνοιγμα φωτογραφίας ${i + 1}` }, h('img', { src: photo(r, i + 1), alt: '', loading: 'lazy' }))))),
    noteCard(r), talk, assign,
    own && h('div', null, ['info', 'pending'].includes(r.status) && h('div.bar', null, !projectOf(r)?.done && h('button.fix', { onclick: () => openFix(r.number, msg) }, 'Επεξεργασία'), h('button.bad', { onclick: e => act('withdraw', {}, e.currentTarget) }, 'Απόσυρση αναφοράς')), !(talk && (open || closed)) && msg));
}

// msg: where the report's own screen shows an error; from there the project and panel stay filled in, from a request they are typed again
async function openFix(n, msg, here = !!msg) { // here: 'list' when opened from the pencil in the list, where it also returns
  const r = reports.find(x => x.number === n); if (!r) return;
  try {
    const photos = [];
    for (let i = 1; i <= r.photos; i++) {
      if (DEMO) { photos.push(photo(r, i)); continue; }
      const res = await fetch(photo(r, i)); if (!res.ok) throw 0;
      const blob = await res.blob();
      photos.push(await new Promise((ok, no) => { const f = new FileReader(); f.onload = () => ok(f.result); f.onerror = no; f.readAsDataURL(blob); }));
    }
    const had = r.kind === 'problem' && r.reason !== 'Άλλο' && !REASONS.includes(r.reason) ? r.reason : ''; // chosen before it left the list
    const listed = !r.reason || !!had || (r.reason !== 'Άλλο' && REASONS.includes(r.reason));
    fixing = { ...newDraft(), edit: r.number, had, before: whereText(r), pick: 'other', ...(here && { here, pick: r.projectId || 'other', project: r.projectId ? '' : r.project || '', panel: r.panel }), kind: r.kind, sub: r.sub, now: r.now, why: r.why || '', reason: listed ? r.reason || '' : 'Άλλο', other: listed ? '' : r.reason, approval: r.stage === 'stopped' ? 'yes' : 'no', photos };
    go('edit');
  } catch { const text = 'Η αναφορά δεν άνοιξε για επεξεργασία. Δοκίμασε ξανά.'; if (msg) msg.textContent = text; else { note = text; render(); } }
}
function formView(d = draft) {
  d.ask = me.role !== 'engineer';
  if (d.kind === 'request') d.kind = 'change'; // an unsent request keeps its text and photos
  if (!KIND[d.kind]) { d.sub = d.kind; d.kind = 'change'; } // kept on the phone from an earlier version
  if (!SUB[d.kind]?.[d.sub]) d.sub = Object.keys(SUB[d.kind] || {})[0] || '';
  if (d.approval !== 'yes') d.approval = 'no';
  const choices = d.had && !REASONS.includes(d.had) ? [d.had, ...REASONS] : REASONS;
  if (!choices.includes(d.reason)) d.reason = '';
  d.other ??= '';
  const problem = d.kind === 'problem';
  const field = (k, label, props = {}, area) => h('label.f', { for: 'f-' + k }, label, h(area ? 'textarea' : 'input', { id: 'f-' + k, value: d[k], autocomplete: 'off', maxlength: area ? 1000 : 80, oninput: e => { d[k] = e.target.value; keep(); }, ...props }));
  const radio = (k, v, t) => h('label', null, h('input', { type: 'radio', name: k, id: `f-${k}-${v}`, value: v, checked: d[k] === v, onchange: () => { d[k] = v; keep(); if (k === 'kind' || k === 'sub') render(`f-${k}-${v}`); } }), t);
  const add = async e => {
    note = '';
    for (const f of [...e.target.files]) {
      if (d.photos.length >= 10) { note = 'Έως 10 φωτογραφίες.'; break; }
      try { d.photos.push(await shrink(f)); (d.shots ||= [])[d.photos.length - 1] = e.target === cam ? Date.now() : f.lastModified || Date.now(); } catch { note = 'Μια φωτογραφία δεν άνοιξε. Δοκίμασε να τη βγάλεις ξανά.'; }
    }
    keep(true); if (d.edit ? fixing === d && location.hash === '#edit' : draft === d && location.hash === '#new') render();
  };
  const cam = h('input', { id: 'f-cam', type: 'file', accept: 'image/*', capture: 'environment', hidden: true, onchange: add });
  const pick = h('input', { id: 'f-pick', type: 'file', accept: 'image/*', multiple: true, hidden: true, onchange: add });
  const send = async e => {
    e.preventDefault(); if (sending) return;
    sending = true; note = ''; render();
    try {
      const r = await api(d.edit ? `reports/${d.edit}/edit` : 'reports', { ...d, shots: undefined, shotAt: d.shots?.[0] || 0, ...placeOf(d), stage: !problem && d.approval === 'yes' ? 'stopped' : '', tag: '', was: '', reason: d.reason === 'Άλλο' ? d.other : d.reason, other: undefined, had: undefined, ...(problem && { why: '', reason: d.reason }) }); // fields hidden for this category are not sent
      await loadLists().catch(() => {});
      reports = [r, ...reports.filter(x => x.number !== r.number)];
      if (d.edit) { fixing = null; sending = false; go(d.here === 'list' ? '' : 'r-' + r.number); return; }
      const next = newDraft(); next.pick = d.pick; next.project = d.project; next.panel = d.panel; draft = next; keep(true);
      sending = false; go('r-' + r.number);
    } catch (x) { sending = false; note = x.offline && !d.edit ? 'Δεν υπάρχει σύνδεση. Η αναφορά κρατήθηκε στο κινητό, πάτησε «Αποστολή» όταν έχεις σήμα.' : x.message; render(); }
  };
  // on a problem the description below says the rest, so "other" asks for nothing more
  const reasons = h('fieldset', null, h('legend.withpen', null, h('span', null, 'Ποιο από τα παρακάτω προβλήματα υπήρξε; (προαιρετικά)'), me.admin && h('button.pen', { type: 'button', id: 'edit-reasons', title: 'Επεξεργασία επιλογών', 'aria-label': 'Επεξεργασία επιλογών', onclick: editReasons }, penIcon())), h('div.chips', null, choices.map((t, i) =>
      h('button.chip', { type: 'button', id: 'f-reason-' + i, 'aria-pressed': String(d.reason === t), onclick: () => { d.reason = d.reason === t ? '' : t; keep(); render(d.reason === 'Άλλο' ? problem ? 'f-now' : 'f-other' : 'f-reason-' + i); } }, t))),
      !problem && d.reason === 'Άλλο' && field('other', 'Ποιο ήταν το πρόβλημα;', { required: true, maxlength: 100, pattern: '.*\\S.*', title: 'Γράψε το πρόβλημα' }), !problem && h('p.soft', null, 'Αν διαλέξεις κάποιο και πατήσεις «Ναι» στην έγκριση, γίνεται ανοιχτό πρόβλημα μέχρι να λυθεί. Με «Όχι» πάει μόνο για ενημέρωση.'));
  const what = field('now', problem ? 'Περιέγραψε το πρόβλημα' : 'Τι βάζεις ή αλλάζεις', { required: true, class: problem ? null : 'low' }, true);
  return h('section.narrow', null, h('div', null, h('button.plain.goback.big', { type: 'button', onclick: () => go(!d.edit || d.here === 'list' ? '' : d.here ? 'r-' + d.edit : 'projects') }, d.edit && !d.here ? '‹ Έργα' : '‹ Πίσω')), h('h1', null, d.edit ? `Επεξεργασία αναφοράς #${d.edit}` : 'Νέα αναφορά'), h('form', { onsubmit: send },
    h('fieldset', null, h('legend', null, 'Τι συνέβη;'), h('div.opts', null, ['change', 'problem'].map(v => radio('kind', v, KIND[v])))),
    SUB[d.kind] && h('fieldset', null, h('legend', null, 'Τι είδους αλλαγή;'), h('div.opts', null, Object.entries(SUB[d.kind]).map(([v, t]) => radio('sub', v, t)))),
    d.edit && !d.here && h('p.soft', null, `Γράψε ξανά το έργο και τον πίνακα. Πριν: ${d.before}`),
    placeFields(d, 'f', { freePanel: true, saved: keep }),
    problem && reasons,
    what,
    !problem && field('why', 'Περιγραφή αλλαγής (προαιρετικά)', {}, true),
    h('fieldset', null, h('legend', null, 'Φωτογραφίες'), h('div.shoot', null, h('button', { type: 'button', onclick: () => cam.click() }, 'Βγάλε φωτογραφία'), h('button', { type: 'button', onclick: () => pick.click() }, 'Από τη Συλλογή')), cam, pick,
      d.photos.length > 0 && h('div.photos', null, d.photos.map((src, i) => h('div', null, h('img', { src, alt: `Φωτογραφία ${i + 1}` }), h('button.x', { type: 'button', 'aria-label': `Αφαίρεση φωτογραφίας ${i + 1}`, onclick: () => { d.photos.splice(i, 1); d.shots?.splice(i, 1); keep(true); render(); } }, '×'))))),
    !problem && reasons,
    !problem && h('fieldset', null, h('legend', null, 'Θέλει έγκριση από τον μελετητή;'), h('div.opts', null, radio('approval', 'no', 'Όχι'), radio('approval', 'yes', 'Ναι')), h('p.soft', null, 'Με «Ναι» φαίνεται «Σταμάτησε η δουλειά» μέχρι να απαντήσει.')),
    note && err(), h('button.main', { disabled: sending }, d.edit ? sending ? 'Αποθήκευση…' : 'Αποθήκευση αλλαγών' : sending ? 'Αποστολή…' : 'Αποστολή στον μελετητή')));
}

// ---------- checklist and missing materials ----------
const MATERIAL = { open: 'Λείπει', replace: 'Αντικατάσταση, για παραγγελία', order: 'Για παραγγελία', ordered: 'Παραγγέλθηκε', arrived: 'Ήρθε' }; // replace, order: only on materials from before, a new one goes straight to ordered
const MLAMP = { open: 'rejected', order: 'pending', ordered: 'pending', replace: 'pending', arrived: 'approved' };
const newId = () => newDraft().clientId;
let tasks = [], materials = [], showDone = false, busy = false, confirmDelete = null;
// the general categories of a task, in the order a panel is made; the person writes the rest, with an example for each and whose work it usually is. Only the short key is saved.
const CATS = [
  ['draw', 'Έκδοση σχεδίων τελευταίας έκδοσης', 'μονογραμμικό και σχέδιο διάταξης', 'engineer'],
  ['order', 'Παραγγελία υλικών', 'διακόπτες και ρελέ ισχύος', 'engineer'],
  ['mech', 'Μηχανολογική συναρμολόγηση', 'πόρτες, πλαϊνά και βάση', 'technician'],
  ['wire', 'Καλωδίωση πίνακα', 'όργανα και λυχνίες της πόρτας', 'technician'],
  ['mark', 'Σήμανση σε υλικά, καλώδια, μετώπες, ετικέτα CE', 'ετικέτες στις κλέμες -X1 και -X2', 'technician'],
  ['pending', 'Εκκρεμότητες πίνακα (εργασία, υλικά κ.λπ.)', 'λείπει το κάλυμμα στη ράγα 3', 'technician'],
  ['clean', 'Καθαρισμός πίνακα', 'υπολείμματα καλωδίων και σκόνη', 'technician'],
  ['test', 'Ποιοτικός έλεγχος, δοκιμές και πιστοποιητικά έγγραφα', 'συνέχεια γείωσης και πρωτόκολλο δοκιμών', 'quality'],
  ['asmade', 'Ενημέρωση σχεδίων με τις αλλαγές που έγιναν', 'η κλέμα 14 της -X2 έγινε 16', 'engineer'],
  ['print', 'Εκτύπωση σχεδίων', 'ένα αντίτυπο για τη θήκη της πόρτας', 'engineer'],
  ['ship', 'Συσκευασία και έγγραφα παράδοσης', 'ξύλινη βάση και δελτίο αποστολής', 'technician']];
const catAt = k => CATS.findIndex(c => c[0] === k), GENERAL = 'Γενική εργασία', needsText = k => ['general', 'other'].includes(k), catName = k => k === 'general' ? GENERAL : CATS[catAt(k)]?.[1] || '', taskName = t => [catName(t.cat), t.text].filter(Boolean).join(': ');
const catRank = t => t.cat === 'general' ? 0 : catAt(t.cat) + 1 || 99, inOrder = list => [...list].sort((a, b) => catRank(a) - catRank(b)); // general ones first, those without a category stay last
const catField = (id, o, draw) => h('label.f', { for: id }, 'Κατηγορία', h('select', { id, required: true, onchange: e => { o.cat = e.target.value; draw(id); } }, [['general', GENERAL], ...CATS.map(([k, t], i) => [k, `${i + 1}. ${t}`]), ['other', 'Άλλο']].map(([k, t]) => h('option', { value: k, selected: (o.cat || 'general') === k }, t))));
const catHint = o => { const x = CATS[catAt(o.cat)]?.[2]; return x ? 'π.χ. ' + x : ''; }; // general and other have no example
let addedNote = 0; // how many tasks went in together just now
const newTask = () => ({ id: newId(), many: false, skip: [], by: {}, cat: 'general', panel: '', panels: [], ids: {}, text: '', team: [] }), newMaterial = () => ({ id: newId(), name: '', qty: '', panel: '', panels: [], ids: {} });
let task = newTask(), material = newMaterial();
const answers = {}; // replacement being typed, per material
async function loadLists() { const eng = me.role === 'engineer'; [tasks, materials, projects, techs, doers, leads, chats, requests] = await Promise.all([api('tasks'), api('materials'), api('projects'), api('technicians'), api('crew'), eng ? api('leads') : [], api('chat'), api('requests')]); const list = await api('reasons').catch(() => null); if (list) REASONS = [...list, 'Άλλο']; feedbacks = me?.admin ? await api('feedback').catch(() => feedbacks) : []; if (eng) people = await api('users').catch(() => people); }
let queue = Promise.resolve(), waiting = 0; // quick taps are sent one after the other, none is dropped
function change(path, body, method, after) {
  busy = true; waiting++; note = '';
  return queue = queue.then(async () => {
    try { await api(path, body, method); after?.(); if (waiting === 1) await loadLists(); }
    catch (e) { note = e.message; await loadLists().catch(() => {}); }
    if (--waiting) return;
    busy = false; render();
  });
}
// ---------- projects ----------
let projects = [], requests = [], leads = [], plan = null, editing = { id: '' };
const newPanel = () => ({ code: '', title: '', order: '' });
const leadNames = p => p?.leads.map(u => u.name).join(', '), leadsLabel = p => p?.leads.length > 1 ? 'Υπεύθυνοι μελετητές' : 'Υπεύθυνος μελετητής';
const newPlan = () => ({ id: newId(), name: '', found: [], leads: [me.id], rows: [newPanel()], open: false });
// one box for each engineer; on: the chosen ones
function leadBoxes(id, all, on, pick) {
  return h('fieldset', null, h('legend', null, 'Υπεύθυνοι μελετητές'), h('p.soft', null, 'Τσέκαρε όσους συμμετέχουν. Όλοι παίρνουν τις ειδοποιήσεις του έργου.'),
    h('div.opts', null, all.map(u => h('label', null, h('input', { type: 'checkbox', id: `${id}-${u.id}`, checked: on.includes(u.id), onchange: e => pick(u.id, e.target.checked) }), h('span', null, u.name)))));
}
// code, name and technical order of a panel
function panelFields(o, id, { required, paste } = {}) {
  const field = (key, label, props) => h('label.f', { for: `${id}-${key}` }, label, h('input', { id: `${id}-${key}`, autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', value: o[key], oninput: e => { o[key] = e.target.value; }, ...props }));
  return h('div.trio', null, field('code', 'Κωδικός', { maxlength: 80, required, placeholder: 'ex. K04959-0001', onpaste: paste }),
    field('title', 'Όνομα πίνακα', { maxlength: 60, placeholder: 'ex. 10BLA10' }), field('order', 'Τεχνική εντολή', { maxlength: 7, placeholder: 'ex. T12345', pattern: '[TΤtτ]?\\s?[0-9]{5}', title: 'Τ και 5 ψηφία, π.χ. Τ12345' }));
}
// panels read from an order in PDF. They wait in o.found, each one until its own "save" is pressed. there: the codes the project already has
const sameCode = s => s.toLocaleUpperCase('el').replace(/Κ/g, 'K').replace(/\s/g, '');
function fileBox(o, id, there, save) {
  const read = async files => {
    if (o.reading || !files.length) return;
    o.reading = true; o.fail = ''; render();
    try {
      for (const f of files) {
        if (f.size > 15e6) throw new Error('Το αρχείο είναι πολύ μεγάλο. Έως 15 MB.');
        const url = await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => no(new Error('Το αρχείο δεν διαβάστηκε')); r.readAsDataURL(f); });
        for (const x of await api('projects/read', { file: url.slice(url.indexOf(',') + 1) })) if (!o.found.some(y => sameCode(y.code) === sameCode(x.code))) o.found.push(x);
      }
    } catch (e) { o.fail = e.message; }
    o.reading = false; render();
  };
  const pick = h('input', { id: id + '-file', type: 'file', accept: '.pdf,application/pdf', multiple: true, hidden: true, onchange: e => read([...e.target.files]) }), over = on => e => { e.preventDefault(); zone.classList.toggle('over', on); };
  const zone = h('div.drop', { ondragover: over(true), ondragleave: over(false), ondrop: e => { over(false)(e); read([...e.dataTransfer.files]); } }, pick,
    h('button', { type: 'button', disabled: !!o.reading, onclick: () => pick.click() }, o.reading ? 'Διαβάζεται...' : 'Πίνακες από αρχείο PDF'), h('p.soft', null, 'Διάλεξε την παραγγελία ή ρίξε την εδώ. Τίποτα δεν αποθηκεύεται πριν το πατήσεις.'));
  const wait = o.found.filter(x => !x.saved).length, row = (x, i) => {
    const drop = h('button.plain.bad', { type: 'button', 'aria-label': 'Αφαίρεση: ' + x.code, onclick: () => { o.found.splice(o.found.indexOf(x), 1); render(); } }, 'Αφαίρεση');
    if (x.saved) return h('div.prow.kept', null, h('span', null, '✓ ' + x.code, h('small.soft', null, [x.title, x.order].filter(Boolean).join(' / '))), h('button.plain', { type: 'button', 'aria-label': 'Αλλαγή: ' + x.code, onclick: () => { x.saved = false; render(`${id}-f${i}-code`); } }, 'Αλλαγή'), drop);
    const keep = () => {
      if (![...box.querySelectorAll('input')].every(y => y.reportValidity())) return;
      x.fail = there.concat(o.found.filter(y => y.saved).map(y => y.code)).some(c => sameCode(c) === sameCode(x.code)) ? 'Υπάρχει ήδη πίνακας με αυτόν τον κωδικό' : '';
      if (x.fail) render(); else save(x);
    };
    const box = h('div.prow', { onkeydown: e => { if (e.key === 'Enter' && e.target.matches('input')) { e.preventDefault(); keep(); } } }, h('b', null, x.about || x.code), there.some(c => sameCode(c) === sameCode(x.code)) && h('p.soft', null, 'Υπάρχει ήδη στο έργο.'),
      panelFields(x, `${id}-f${i}`, { required: true }), x.fail && h('p.err', { role: 'alert' }, x.fail), h('div.bar', null, h('button.good', { type: 'button', 'aria-label': 'Αποθήκευση: ' + x.code, onclick: keep }, 'Αποθήκευση'), drop));
    return box;
  };
  return h('div.found', null, zone, o.fail && h('p.err', { role: 'alert' }, o.fail),
    wait > 0 && h('p', { role: 'status' }, h('b', null, wait === 1 ? '1 πίνακας περιμένει' : wait + ' πίνακες περιμένουν'), '. Πάτησε «Αποθήκευση» σε όσους θέλεις.'), o.found.map(row));
}
// several panels pasted at once, one on each line, also straight from Excel
const pastedPanels = text => text.split(/\r?\n/).filter(x => x.trim()).map(line => {
  const c = line.includes('\t') ? line.split('\t').map(x => x.trim()) : (/^\s*(\S+)(?:\s+(.*?))??(?:\s+([TΤtτ]?\d{5}))?\s*$/.exec(line) || []).slice(1);
  return { code: c[0] || '', title: c[1] || '', order: c[2] || '' };
});
const running = () => projects.filter(p => !p.done);
const projectOf = x => projects.find(p => p.id === x.projectId);
const projectName = x => projectOf(x)?.name || x.project || '';
const panelInfo = x => x.projectId && projects.find(p => p.id === x.projectId)?.details?.find(y => y.code === x.panel);
const shortPanel = x => { const d = panelInfo(x); return d?.title ? `${x.panel} (${d.title})` : x.panel; }; // K04813-0001 (10BJH81)
const panelName = x => [shortPanel(x), panelInfo(x)?.order].filter(Boolean).join(' / ');
const gone = x => projectOf(x)?.deleted && h('small.gone', null, 'Διαγραμμένο έργο'); // a quiet note on what is left of a deleted project
const whereText = x => [projectName(x), panelName(x)].filter(Boolean).join(', ');
const pickOf = o => { // o.ask: a technician's report, where a project that is not listed becomes a request to open it
  if (!running().length && !o.ask) return 'other';
  const v = o.pick ?? (o.project || o.panel ? 'other' : '');
  return v === 'other' || running().some(p => p.id === v) ? v : '';
};
function placeOf(o) {
  const v = pickOf(o), p = running().find(x => x.id === v), panel = o.panel || '';
  if (p) return { projectId: p.id, project: p.name, panel: p.panels.length && !p.panels.includes(panel) ? '' : panel };
  return v === 'other' ? { projectId: '', project: o.project || '', panel } : { projectId: '', project: '', panel: '' };
}
const chosenPanels = o => { const p = running().find(x => x.id === pickOf(o)); return p ? (o.panels || []).filter(x => p.panels.includes(x)) : []; };
let dropped = ''; // the list of panels that is open, by the id of its button; it stays open while panels are ticked and closes with a press outside it
function shutDrop() {
  dropped = ''; for (const x of document.querySelectorAll('.droplist')) x.remove();
  for (const x of document.querySelectorAll('.dropbtn')) x.setAttribute('aria-expanded', 'false');
}
for (const t of ['pointerdown', 'focusin']) document.addEventListener(t, e => { if (dropped && !e.target.closest?.('.pickbox')) shutDrop(); });
// project and panel: chosen from the running projects, or typed when it is not listed
function placeFields(o, id, { optional, freePanel, saved = () => {} } = {}) {
  const v = pickOf(o), p = running().find(x => x.id === v), some = running().length > 0 || o.ask;
  const list = (sid, label, options, value, required, pick) => {
    const el = h('select', { id: sid, required, disabled: !pick, onchange: e => pick(e.target.value) }, options.map(([k, t]) => h('option', { value: k }, t)));
    el.value = value; return h('label.f', { for: sid }, label, el);
  };
  const manyPanels = () => { // o.panels: a new task or missing material can go to several panels; the chosen ones stand ticked under the list
    const on = chosenPanels(o), name = x => panelName({ projectId: p.id, panel: x }), bid = id + '-panel', open = dropped === bid;
    const label = 'Πίνακες (ένας ή περισσότεροι)', many = p.panels.length > 1, all = many && on.length === p.panels.length, text = all ? 'Όλο το έργο' : on.length ? on.length === 1 ? '1 πίνακας' : on.length + ' πίνακες' : 'Διάλεξε πίνακες'; // the whole project: every panel ticked
    const tick = (x, yes, cid) => {
      o.panels = x === null ? (yes ? [...p.panels] : []) : p.panels.filter(y => y === x ? yes : on.includes(y));
      const top = document.getElementById(bid + '-list')?.scrollTop || 0; render(cid);
      const now = document.getElementById(bid + '-list'); if (now) now.scrollTop = top;
    };
    const need = !on.length && h('input.needs', { tabindex: '-1', 'aria-hidden': 'true', inputmode: 'none', autocomplete: 'off', required: true, onbeforeinput: e => e.preventDefault() });
    if (need) need.setCustomValidity('Διάλεξε τουλάχιστον έναν πίνακα');
    return [h('div.pickbox', { onkeydown: e => { if (e.key === 'Escape' && dropped) { e.preventDefault(); shutDrop(); document.getElementById(bid)?.focus(); } } },
        h('label.f', { for: bid }, label, h('button.dropbtn', { type: 'button', id: bid, 'aria-expanded': String(open), 'aria-label': `${label}: ${text}`, onclick: () => { dropped = dropped === bid ? '' : bid; render(bid); } }, text)), need,
        open && h('div.droplist', { id: bid + '-list', role: 'group', 'aria-label': label }, many && h('label', null, h('input', { type: 'checkbox', id: bid + '-whole', checked: all, onchange: e => tick(null, e.target.checked, bid + '-whole'), onkeydown: e => { if (e.key === 'Enter') e.preventDefault(); } }), h('span', null, h('b', null, 'Όλο το έργο'))), p.panels.map((x, i) => h('label', null, h('input', { type: 'checkbox', id: `${bid}-${i}`, checked: on.includes(x), onchange: e => tick(x, e.target.checked, `${bid}-${i}`), onkeydown: e => { if (e.key === 'Enter') e.preventDefault(); } }), h('span', null, name(x)))))),
      on.length > 0 && h('div.opts.all', { role: 'group', 'aria-label': 'Επιλεγμένοι πίνακες' }, on.map(x => h('label', null, h('input', { type: 'checkbox', checked: true, onchange: () => { o.panels = on.filter(y => y !== x); render(id + '-panel'); } }), h('span', null, name(x))))),
      on.length > 1 && h('p.soft.all', null, 'qty' in o ? `Το υλικό θα μπει ξεχωριστά σε καθέναν από τους ${on.length} πίνακες. Η ποσότητα είναι για κάθε πίνακα.` : `Θα μπει μία ξεχωριστή εργασία σε καθέναν από τους ${on.length} πίνακες.`)];
  };
  const text = (key, label, props) => entry(o, key, `${id}-${key}`, label, { maxlength: 80, oninput: e => { o[key] = e.target.value; saved(); }, ...props });
  return h('div.two', null,
    some && list(id + '-work', 'Έργο', [['', optional ? 'Γενικά, χωρίς έργο' : 'Διάλεξε έργο'], ...running().map(x => [x.id, x.name]), ['other', o.ask ? 'Δεν υπάρχει το έργο μου' : 'Άλλο, δεν είναι στη λίστα']], v, !optional, k => { o.pick = k; o.panel = o.project = ''; if (o.panels) o.panels = []; saved(); render(id + '-work'); }),
    v === 'other' && text('project', some ? 'Όνομα έργου' : 'Έργο', { required: !!o.ask, placeholder: o.ask ? 'ex. K04959' : null }),
    some && !v && list(id + '-panel', 'Πίνακας', [['', 'Διάλεξε πρώτα έργο']], ''), // in its place from the start
    p?.panels.length > 0 && o.panels && manyPanels(),
    p?.panels.length > 0 && !o.panels && list(id + '-panel', 'Πίνακας', [['', optional ? 'Όλο το έργο' : 'Διάλεξε πίνακα'], ...p.panels.map(x => [x, panelName({ projectId: p.id, panel: x })])], placeOf(o).panel, !optional, k => { o.panel = k; saved(); }),
    (v === 'other' || (p && !p.panels.length)) && text('panel', 'Πίνακας', { required: p ? !optional : freePanel, placeholder: 'ex. K04959-0001 (10BLA10)' }),
    o.ask && !running().length && !v && h('p.soft.all', null, 'Δεν τρέχει κάποιο έργο αυτή τη στιγμή.'),
    o.ask && v === 'other' && h('p.soft.all', null, 'Μαζί με την αναφορά στέλνεται αίτημα στους μελετητές να ανοίξουν το έργο.'));
}

// projects that technicians asked for, on top of the projects
function openRequest(q) {
  const typed = plan.request ? [] : plan.rows.filter(x => x.code || x.title || x.order), has = c => typed.some(x => sameCode(x.code) === sameCode(c)); // what was being typed is not lost
  const asked = q.panels.map(x => { const [, code, title] = x.match(/^(.*?)\s*\(([^()]*)\)\s*$/) || [0, x, '']; return { ...newPanel(), code: code || x, title }; });
  Object.assign(plan, { name: q.name, request: q.id, open: true, rows: [...typed, ...asked.filter(x => !has(x.code))] });
  render('pr-name'); document.getElementById('pr-name')?.scrollIntoView({ block: 'center' });
}
// engineers read the latest report of a request; a technician corrects each of his own until it is answered
function requestReports(q, eng) {
  const list = reports.filter(x => q.reports.includes(x.number)).sort((a, b) => a.number - b.number);
  return (eng ? list.slice(-1) : list).map(r => {
    const edit = !eng && r.by.id === me.id && ['info', 'pending'].includes(r.status);
    return h('button', { onclick: () => edit ? openFix(r.number) : go('r-' + r.number) }, (edit ? 'Επεξεργασία' : 'Δες την αναφορά') + (!eng && list.length > 1 ? ' #' + r.number : ''));
  });
}
function requestCards(eng) {
  return requests.length > 0 && h('div.card', null, eng && h('h2', null, `Αιτήματα για νέο έργο (${requests.length})`), h('ul.lines.asks', null, requests.map(q => h('li.pline', null,
    h('span', null, h('b', null, q.name), h('small.soft', null, eng ? `Πίνακας: ${q.panels.join(', ')}` : 'Περιμένει να το ανοίξει μελετητής'), h('small.soft', null, (eng ? 'Από ' + q.from.map(crewName).join(', ') + ', ' : '') + time(q.at))),
    h('div.bar', null, eng && h('button.main', { onclick: () => openRequest(q) }, 'Αποδοχή'), requestReports(q, eng), remove('requests/' + q.id, 'αίτημα ' + q.name))))));
}
// projects whose panels were opened by hand; they all start closed. Kept on the device for each user until signing out
const unfolded = new Set(), openKey = id => 'panel-open-' + id;
let unfoldedOf = '';
function openWorks() {
  if (unfoldedOf !== me.id) {
    unfoldedOf = me.id; unfolded.clear();
    try { for (const x of JSON.parse(localStorage.getItem(openKey(me.id)) || '[]')) unfolded.add(x); } catch {}
  }
  return unfolded;
}
function turnWork(id) {
  const all = openWorks(); if (!all.delete(id)) all.add(id);
  try { localStorage.setItem(openKey(me.id), JSON.stringify([...all])); } catch {}
}
// pressing the project itself opens and closes its panels; the pencil beside it, only for engineers, opens the project to change it
const foldProps = p => ({ id: 'wp-' + p.id, 'aria-expanded': String(openWorks().has(p.id)), onclick: () => { turnWork(p.id); render('wp-' + p.id); } });
function workRow(p, row, acts) { // acts: finish and delete, only for engineers
  if (!acts && p.panels.length < 2) return h('li', null, row);
  return h('li.work', null, row,
    acts && h('button.pen', { type: 'button', 'aria-label': 'Επεξεργασία έργου: ' + p.name, title: 'Επεξεργασία', onclick: () => go('p-' + p.id) }, penIcon()), acts,
    openWorks().has(p.id) && h('ul.lines', null, !p.panels.length && h('li.pline', null, h('span.soft', null, 'Δεν έχει πίνακες ακόμα.')), p.panels.map(x => { const d = p.details?.find(y => y.code === x), more = [d?.title, d?.order].filter(Boolean).join(' / '); return h('li.pline', null, h('span', null, x, more && h('small.soft', null, more))); })));
}
function workActs(p) {
  const path = 'projects/' + p.id, text = p.done ? 'Τρέχει ξανά' : 'Ολοκλήρωση έργου';
  return h('div.bar.acts', null, h('button.end' + (p.done ? '' : '.good'), { type: 'button', 'aria-label': text + ': ' + p.name, onclick: () => p.done ? change(path, { done: false }) : askFinish(p, path) }, text),
    h('button.plain.bad', { type: 'button', 'aria-label': 'Διαγραφή: ' + p.name, onclick: () => askDelete(p, path) }, 'Διαγραφή'));
}
// what technicians and quality control read about a project, right in the list; only engineers open it, to change it
function projectFacts(p) {
  const item = (t, ...d) => h('div', null, h('dt', null, t), h('dd', null, ...d));
  const folds = p.panels.length > 1 && { ...foldProps(p), role: 'button', tabindex: '0', onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.currentTarget.click(); } } };
  return h('div.facts', folds || null, h('h2', null, p.name), h('dl', null, p.done && item('Ολοκληρώθηκε', time(p.done)), item(leadsLabel(p), leadNames(p)),
    item('Υπεύθυνοι τεχνικοί', p.techs.length ? p.techs.map(t => h('div', null, crewName(t), h('small.soft', null, ' από ' + time(t.at)))) : 'Κανένας ακόμα'),
    p.panels.length === 1 ? item('Πίνακας', panelName({ projectId: p.id, panel: p.panels[0] })) : item('Πίνακες', p.panels.length ? String(p.panels.length) : 'Κανένας ακόμα')));
}
let allProjects = false; // only engineers can turn to all the projects; everybody starts with their own: engineers those they lead, the others those they are in or have a task for
function projectsView() {
  plan ||= newPlan();
  const eng = me.role === 'engineer', kept = projects.filter(p => !p.deleted), isMe = u => u.id === me.id, own = kept.filter(p => eng ? p.leads.some(isMe) : p.techs.some(isMe) || tasks.some(t => t.projectId === p.id && taskCrew(t).some(isMe))), mine = !eng || !allProjects, list = mine ? own : kept;
  const shown = list.filter(p => !p.done), done = list.filter(p => p.done).sort((a, b) => b.done - a.done);
  const chip = (all, text, of) => h('button.chip', { 'aria-pressed': String(mine !== all), onclick: () => { allProjects = all; render(); } }, `${text} (${of.filter(p => !p.done).length})`);
  return h('section.narrow', null, h('h1', null, 'Έργα που τρέχουν'), note && err(), !eng && requests.length > 0 && h('h2.asktitle', null, `Αιτήματα (${requests.length})`), requestCards(eng),
    h('div.bar', null, chip(false, 'Έργα μου', own), eng && chip(true, 'Συνολικά Έργα', kept)),
    eng && h('details.card', { open: plan.open || !kept.length, ontoggle: e => { plan.open = e.target.open; } }, h('summary', null, 'Νέο έργο'),
      h('form', { onsubmit: e => { e.preventDefault(); const left = plan.found.filter(x => !x.saved).length; if (left) askLeft(left, makeProject); else makeProject(); } },
        entry(plan, 'name', 'pr-name', 'Όνομα έργου', { required: true, maxlength: 80 }), leadBoxes('pr-lead', leads, plan.leads, (id, yes) => { plan.leads = yes ? [...plan.leads, id] : plan.leads.filter(x => x !== id); }),
        h('fieldset', null, h('legend', null, 'Πίνακες'), plan.rows.map((o, i) => h('div.prow', null, panelFields(o, 'pr-' + i, { paste: e => {
          const text = e.clipboardData.getData('text'); if (!/[\t\n]/.test(text.trim())) return;
          e.preventDefault(); plan.rows.splice(i, 1, ...pastedPanels(text)); render();
        } }), plan.rows.length > 1 && h('button.plain.bad', { type: 'button', 'aria-label': 'Αφαίρεση πίνακα ' + (o.code || i + 1), onclick: () => { plan.rows.splice(i, 1); render(); } }, 'Αφαίρεση'))),
          h('button', { type: 'button', onclick: () => { plan.rows.push(newPanel()); render(`pr-${plan.rows.length - 1}-code`); } }, 'Προσθήκη κι άλλου πίνακα'),
          h('p.soft', null, 'Μπορείς να επικολλήσεις πολλούς μαζί από Excel, στο πεδίο «Κωδικός».'),
          fileBox(plan, 'pr', plan.rows.map(x => x.code).filter(Boolean), x => { x.saved = true; render(); })), h('button.main', null, 'Δημιουργία έργου'))),
    ...[shown, done].map(some => h('ul.list', null, some.map(p => workRow(p, !eng ? projectFacts(p) : h('button.row', foldProps(p), h('span', null, h('b', null, p.name), h('span', null, leadsLabel(p) + ': ' + leadNames(p)),
      h('small.soft', null, [p.done && 'Ολοκληρώθηκε', p.panels.length === 1 ? '1 πίνακας' : `${p.panels.length} πίνακες`, p.techs.length ? 'Τεχνικοί: ' + p.techs.map(crewName).join(', ') : 'Κανένας τεχνικός ακόμα'].filter(Boolean).join('. ')))), eng && workActs(p))))).flatMap((ul, i) => i ? h('details.panel', { open: showDone, ontoggle: e => { showDone = e.target.open; } }, h('summary', null, h('span', null, h('b', null, `Ολοκληρωμένα Έργα (${done.length})`))), done.length ? ul : h('p.soft.none', null, 'Δεν έχει ολοκληρωθεί κάποιο έργο ακόμα.')) : [shown.length > 0 && ul,
    !shown.length && h('div.card', null, h('h2', null, mine ? 'Δεν έχεις έργο που τρέχει' : 'Δεν τρέχει κάποιο έργο'), h('p.soft', null, mine && kept.length ? 'Εδώ εμφανίζονται τα έργα που συμμετέχεις.' + (eng ? ' Όλα του τμήματος είναι στα «Συνολικά Έργα».' : '') : eng ? 'Φτιάξε το πρώτο έργο πιο πάνω.' : 'Τα έργα που ανοίγει ο μελετητής εμφανίζονται εδώ.'))]));
}

const makeProject = () => change('projects', { id: plan.id, request: plan.request, name: plan.name, leadIds: plan.leads, panels: [...plan.rows, ...plan.found.filter(x => x.saved)] }, 'POST', () => { if (!plan.leads.includes(me.id)) allProjects = true; plan = newPlan(); });
function askLeft(n, then) { // panels from the file that were not saved
  const d = h('dialog.ask', { onclose: () => d.remove(), 'aria-labelledby': 'ask-title' }, h('h2', { id: 'ask-title' }, 'Είσαι σίγουρος;'),
    h('p', null, n === 1 ? '1 πίνακας από το αρχείο δεν έχει αποθηκευτεί και δεν θα μπει στο έργο.' : n + ' πίνακες από το αρχείο δεν έχουν αποθηκευτεί και δεν θα μπουν στο έργο.'),
    h('div.bar', null, h('button.good', { onclick: () => { d.close(); then(); } }, 'Δημιουργία χωρίς αυτούς'), h('button', { autofocus: true, onclick: () => d.close() }, 'Άκυρο')));
  document.body.append(d); d.showModal();
}
function askFinish(p, path) {
  const d = h('dialog.ask', { onclose: () => d.remove(), 'aria-labelledby': 'ask-title' }, h('h2', { id: 'ask-title' }, 'Είσαι σίγουρος;'),
    h('p', null, 'Θα ολοκληρωθεί το έργο ', h('b', null, p.name), '.'), h('p.soft', null, 'Δεν θα εμφανίζεται πια σε νέες αναφορές, εργασίες και υλικά. Μπορείς να το ανοίξεις ξανά με το «Τρέχει ξανά».'),
    h('div.bar', null, h('button.good', { onclick: () => { d.close(); change(path, { done: true }); } }, 'Ναι, ολοκλήρωση'), h('button', { autofocus: true, onclick: () => d.close() }, 'Άκυρο')));
  document.body.append(d); d.showModal();
}
function askDelete(p, path) {
  const used = [...reports, ...tasks, ...materials].some(x => x.projectId === p.id);
  const d = h('dialog.ask', { onclose: () => d.remove(), 'aria-labelledby': 'ask-title' }, h('h2', { id: 'ask-title' }, 'Είσαι σίγουρος;'),
    h('p', null, 'Θα διαγραφεί το έργο ', h('b', null, p.name), '.'),
    h('p.soft', null, (used ? 'Οι αναφορές, οι εργασίες και τα υλικά του μένουν, με τη σημείωση «Διαγραμμένο έργο». ' : '') + 'Δεν θα μπορείς να το ανοίξεις ξανά.'),
    h('div.bar', null, h('button.bad', { onclick: () => { d.close(); change(path, {}, 'DELETE', () => go('projects')); } }, 'Ναι, διαγραφή'), h('button', { autofocus: true, onclick: () => d.close() }, 'Άκυρο')));
  document.body.append(d); d.showModal();
}
// changes to a project wait here, per project, until "save changes" is pressed
const edits = new Map();
const newEdit = p => ({ id: p.id, name: p.name, was: p.name, leads: {}, techs: {}, sets: {}, cuts: [], news: [], add: newPanel(), found: [], panel: null, fail: '', saved: false }); // leads, techs: true to add, false to remove; sets: panels being changed, by their code until now; panel: the open one
const flip = (o, id, yes, there) => { if (yes === there) delete o[id]; else o[id] = yes; };
const leftPanels = (p, e) => p.panels.filter(x => !e.cuts.includes(x));
const panelCodes = (p, e) => [...leftPanels(p, e).map(x => e.sets[x]?.code || x), ...e.news.map(x => x.code)];
// what has to be sent, each with what to forget once it is kept; what fails stays on the screen
function projectJobs(p, e) {
  const jobs = [], has = (list, id) => list.some(u => u.id === id);
  if (e.name !== e.was) jobs.push([{ name: e.name }, () => { e.was = e.name; }]);
  for (const yes of [true, false]) { // add first, a project always keeps one engineer
    for (const id in e.leads) if (e.leads[id] === yes && has(p.leads, id) !== yes) jobs.push([yes ? { addLead: id } : { removeLead: id }, () => { delete e.leads[id]; }]);
    for (const id in e.techs) if (e.techs[id] === yes && has(p.techs, id) !== yes) jobs.push([yes ? { addTech: id } : { removeTech: id }, () => { delete e.techs[id]; }]);
  }
  for (const x of e.cuts) if (p.panels.includes(x)) jobs.push([{ removePanel: x }, () => { e.cuts = e.cuts.filter(y => y !== x); }]);
  for (const x of leftPanels(p, e)) {
    const s = e.sets[x], d = p.details?.find(y => y.code === x);
    if (s && (s.code !== x || s.title !== (d?.title || '') || s.order !== (d?.order || ''))) jobs.push([{ setPanel: { ...s, was: x } }, () => { delete e.sets[x]; if (e.panel === x) e.panel = null; }]);
  }
  for (const x of [...e.news, ...e.found.filter(y => y.saved)]) jobs.push([{ addPanel: { code: x.code, title: x.title, order: x.order } }, () => { e.news = e.news.filter(y => y !== x); e.found = e.found.filter(y => y !== x); }]);
  return jobs;
}
function stagePanel(p, e) { // the new panel being typed joins the list
  if (![...document.querySelectorAll('[id^=pe-add-]')].every(y => y.reportValidity())) return false;
  const taken = [...panelCodes(p, e), ...e.found.filter(y => y.saved).map(y => y.code)].some(c => sameCode(c) === sameCode(e.add.code));
  e.fail = taken ? 'Υπάρχει ήδη πίνακας με αυτόν τον κωδικό' : '';
  if (!taken) { e.news.push(e.add); e.add = newPanel(); }
  render('pe-add-code'); return !taken;
}
async function saveProject(p, path) {
  const e = editing; if (busy) return;
  if (![...document.querySelectorAll('#pe-name,.pline .prow input')].every(y => y.reportValidity())) return;
  if ((e.add.code || e.add.title || e.add.order) && !stagePanel(p, e)) return;
  const jobs = projectJobs(p, e); note = ''; e.saved = false;
  await Promise.all(jobs.map(([body, after]) => change(path, body, 'POST', after)));
  if (note) document.querySelector('.narrow>.err')?.scrollIntoView({ block: 'center' }); else { e.saved = jobs.length > 0; render(); }
}
function saveBar(p, path) {
  const dirty = projectJobs(p, editing).length > 0;
  return [h('div.bar', null, h('button.main', { type: 'button', onclick: () => saveProject(p, path) }, 'Αποθήκευση αλλαγών'), dirty && h('button.plain', { type: 'button', onclick: () => { edits.delete(p.id); editing = { id: '' }; note = ''; render(); } }, 'Ακύρωση αλλαγών')),
    h('p.soft', { role: 'status' }, dirty ? 'Έχεις αλλαγές που δεν αποθηκεύτηκαν ακόμα.' : editing.saved ? 'Οι αλλαγές αποθηκεύτηκαν.' : 'Αποθηκεύει το όνομα, τους μελετητές, τους τεχνικούς και τους πίνακες.')];
}
// a list that looks like a button: the chosen technician joins the project when the changes are saved
function addTech(p) {
  const e = editing, there = id => p.techs.some(t => t.id === id), free = techs.filter(u => !(e.techs[u.id] ?? there(u.id)));
  return h('select.addtech', { id: 'pe-tech', 'aria-label': 'Προσθήκη τεχνικού στο έργο', disabled: !free.length, onchange: ev => { const id = ev.target.value; if (!id) return; flip(e.techs, id, true, there(id)); render('pe-tech'); } },
    h('option', { value: '' }, free.length ? 'Προσθήκη τεχνικού' : 'Έχουν μπει όλοι'), free.map(u => h('option', { value: u.id }, crewName(u))));
}
function projectView(p) {
  const eng = me.role === 'engineer', path = 'projects/' + p.id;
  if (editing.id !== p.id) { editing = edits.get(p.id) || newEdit(p); edits.set(p.id, editing); }
  const e = editing; if (e.name === e.was) e.name = e.was = p.name;
  const cross = (label, drop) => eng && h('button.plain.bad', { type: 'button', 'aria-label': 'Αφαίρεση: ' + label, onclick: () => { drop(); render(); } }, 'Αφαίρεση');
  const crew = [...p.techs.filter(t => e.techs[t.id] !== false), ...techs.filter(u => e.techs[u.id] && !p.techs.some(t => t.id === u.id))];
  const leadsOn = [...p.leads.map(u => u.id).filter(id => e.leads[id] !== false), ...Object.keys(e.leads).filter(id => e.leads[id])];
  const panels = leftPanels(p, e);
  return h('section.narrow', null, h('div', null, h('button.plain', { onclick: () => go('projects') }, '‹ Έργα')), h('h1', null, p.name), p.done && h('p.soft', null, 'Ολοκληρώθηκε ' + time(p.done)), note && err(),
    eng && h('form.card', { onsubmit: ev => { ev.preventDefault(); saveProject(p, path); } }, entry(e, 'name', 'pe-name', 'Όνομα έργου', { required: true, maxlength: 80 }), saveBar(p, path)),
    h('div.card', null, h('h2', null, 'Υπεύθυνοι'),
      eng ? leadBoxes('pe-lead', [...leads, ...p.leads.filter(u => !leads.some(l => l.id === u.id))], leadsOn, (id, yes) => { flip(e.leads, id, yes, p.leads.some(u => u.id === id)); render('pe-lead-' + id); }) : h('dl', null, h('div', null, h('dt', null, leadsLabel(p)), h('dd', null, leadNames(p)))),
      h('div', null, h('div.bar', null, h('b', null, 'Υπεύθυνοι τεχνικοί'), eng && addTech(p)), crew.length ? h('ul.lines', null, crew.map(t => h('li', null, h('span', null, crewName(t), h('small.soft', null, t.at ? ' από ' + time(t.at) : ' δεν έχει αποθηκευτεί ακόμα')), cross(t.name, () => flip(e.techs, t.id, false, p.techs.some(u => u.id === t.id)))))) : null,
        h('p.soft', null, 'Κάθε τεχνικός μπαίνει εδώ αυτόματα μόλις κάνει κάτι στο έργο.' + (eng ? ' Μπορείς και να τον προσθέσεις εσύ.' : '')))),
    h('div.card', null, h('h2', null, `Πίνακες (${panels.length + e.news.length})`), panels.length + e.news.length > 0 && h('ul.lines', null, panels.map((x, i) => {
      const was = p.details?.find(y => y.code === x), d = e.sets[x] || was, open = eng && e.panel === x;
      return h('li.pline', null, h('span', null, e.sets[x]?.code || x, h('small.soft', null, [d?.title, d?.order].filter(Boolean).join(' / ') || (eng ? 'Χωρίς όνομα και τεχνική εντολή' : ''))),
        eng && h('button.plain', { 'aria-expanded': String(open), 'aria-label': 'Αλλαγή: ' + x, onclick: () => { e.panel = open ? null : x; if (!open) e.sets[x] ||= { code: x, title: was?.title || '', order: was?.order || '' }; render(open ? null : `ps-${i}-code`); } }, 'Αλλαγή'), cross(x, () => { e.cuts.push(x); delete e.sets[x]; if (open) e.panel = null; }),
        open && h('form.prow', { onsubmit: ev => { ev.preventDefault(); e.panel = null; render(); } }, panelFields(e.sets[x], 'ps-' + i, { required: true }), h('p.soft', null, 'Ο νέος κωδικός μπαίνει και στις αναφορές, τις εργασίες και τα υλικά του πίνακα.'), h('button', null, 'Εντάξει')));
    }), e.news.map(x => h('li.pline', null, h('span', null, x.code, h('small.soft', null, [x.title, x.order, 'δεν έχει αποθηκευτεί ακόμα'].filter(Boolean).join(' / '))), cross(x.code, () => { e.news = e.news.filter(y => y !== x); })))),
      eng && h('form.prow', { onsubmit: ev => { ev.preventDefault(); stagePanel(p, e); } }, h('b', null, 'Νέος πίνακας'), panelFields(e.add, 'pe-add', { required: true }), e.fail && h('p.err', { role: 'alert' }, e.fail), h('button', null, 'Προσθήκη')),
      eng && fileBox(e, 'pe', panelCodes(p, e), x => { x.saved = true; render(); })));
}

const entry = (obj, key, id, label, props) => h('label.f', { for: id }, label, h('input', { id, value: obj[key], autocomplete: 'off', oninput: e => { obj[key] = e.target.value; }, ...props }));
const remove = (path, label) => h('button.plain.bad', { type: 'button', onclick: () => {
  if (confirmDelete !== path) { confirmDelete = path; return render(); }
  confirmDelete = null; change(path, {}, 'DELETE');
}, 'aria-label': (confirmDelete === path ? 'Σίγουρα διαγραφή: ' : 'Διαγραφή: ') + label }, confirmDelete === path ? 'Σίγουρα;' : 'Διαγραφή');

const crewName = t => t.name + (techs.find(u => u.id === t.id)?.role === 'quality' ? ' (Έλεγχος Ποιότητας)' : '');
const taskCrew = t => t.team || (t.to ? [t.to] : []); // the technicians of a task: team when there are several, otherwise the one in to
const DOER_ROLES = [['engineer', 'Μελετητής'], ['technician', 'Τεχνικός'], ['quality', 'Ποιοτικός έλεγχος']];
// people for a task: one dropdown for each role with those not in it yet, and under them a ticked box for each one that is; unticking puts them back in their list
function crewPick(id, all, get, set, name = doerName) {
  const box = h('div.crewpick');
  const roleOf = u => { const r = (doers.find(x => x.id === u.id) || u).role; return DOER_ROLES.some(([k]) => k === r) ? r : 'technician'; };
  const draw = focus => { // focus: the role whose list was just used
    const on = get(), chosen = on.map(i => all.find(u => u.id === i)).filter(Boolean);
    const lists = DOER_ROLES.map(([role, t]) => {
      const same = all.filter(u => roleOf(u) === role), free = same.filter(u => !on.includes(u.id));
      return h('label.f', { for: `${id}-add-${role}` }, t, h('select', { id: `${id}-add-${role}`, disabled: !free.length, onchange: e => { if (e.target.value) { set([...get(), e.target.value]); draw(role); } } },
        h('option', { value: '' }, free.length ? 'Προσθήκη ατόμου' : same.length ? 'Έχουν μπει όλοι' : 'Δεν υπάρχει κανείς'), free.map(u => h('option', { value: u.id }, u.name + (u.id === me.id ? ' (εγώ)' : '')))));
    });
    box.replaceChildren(h('div.two.doers', null, lists), ...(chosen.length ? [h('div.opts', null, chosen.map(u => h('label', null, h('input', { type: 'checkbox', id: `${id}-${u.id}`, checked: true, onchange: () => { set(get().filter(x => x !== u.id)); draw(roleOf(u)); } }), h('span', null, name(u)))))] : []));
    if (focus) (box.querySelector(`select[id$="-add-${focus}"]:not(:disabled)`) || box.querySelector('.opts label:last-child input'))?.focus();
  };
  draw(); return box;
}
// the pencil on a task: its text is changed in its own place, with its technicians under it, for engineers and for the technicians who see the task
let retask = {}; // tasks being changed, by id: the text, the ticked technicians and what went wrong
function turnTask(t) {
  if (retask[t.id]) { delete retask[t.id]; return render('ed-' + t.id); }
  delete moving[t.id]; retask[t.id] = { cat: t.cat || 'other', text: t.text, on: new Set(taskCrew(t).map(u => u.id)), fail: '' }; render('te-' + t.id);
  const el = document.getElementById('te-' + t.id); el?.setSelectionRange(el.value.length, el.value.length);
}
const taskText = (t, o) => h('textarea.edtext', { id: 'te-' + t.id, form: 'tf-' + t.id, rows: 1, 'aria-label': 'Περιγραφή', placeholder: catHint(o), required: needsText(o.cat), maxlength: 300, value: o.text, oninput: e => { o.text = e.target.value; },
  onkeydown: e => { if (e.key === 'Escape') turnTask(t); else if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); e.target.form.requestSubmit(); } } });
function taskForm(t, o) {
  const crew = taskCrew(t), on = o.on;
  const all = [...doers, ...crew.filter(u => !doers.some(x => x.id === u.id))];
  const save = async e => {
    e.preventDefault(); const btn = e.currentTarget.querySelector('.good'); if (btn.disabled) return; btn.disabled = true;
    try { await api(`tasks/${t.id}/edit`, { cat: o.cat, text: o.text.trim(), team: [...on] }); } catch (x) { o.fail = x.message; render('te-' + t.id); return; }
    await loadLists().catch(() => {}); note = ''; delete retask[t.id]; render('ed-' + t.id);
  };
  return h('form.taskform', { id: 'tf-' + t.id, onsubmit: save }, o.fail && h('p.err', { role: 'alert' }, o.fail), catField('tc-' + t.id, o, render),
      h('fieldset', null, h('legend', null, 'Υπεύθυνοι'), h('p.soft', null, 'Διάλεξε έναν ή περισσότερους από κάθε ρόλο. Για να βγει κάποιος, ξετσέκαρέ τον.'),
        crewPick('te-' + t.id, all, () => [...on], ids => { on.clear(); ids.forEach(x => on.add(x)); })),
      h('div.bar', null, h('button.good', null, 'Αποθήκευση'), h('button', { type: 'button', onclick: () => turnTask(t) }, 'Άκυρο')));
}
let techs = [], doers = [], moving = {}; // doers: everybody a task can be given to, engineers too
const doerName = u => u.name + ({ engineer: ' (Μελετητής)', quality: ' (Έλεγχος Ποιότητας)' }[(doers.find(x => x.id === u.id) || u).role] || '') + (u.id === me.id ? ' (εγώ)' : ''); // moving: the technicians ticked for a task while its checklist is open, by task id
function techSelect(id, value, first, skip, pick) {
  const el = h('select', { id, required: !first, 'aria-label': first ? null : 'Τεχνικός', onchange: e => pick(e.target.value) }, h('option', { value: '' }, first || 'Διάλεξε τεχνικό'), techs.filter(u => u.id !== skip).map(u => h('option', { value: u.id }, crewName(u))));
  el.value = techs.some(u => u.id === value && u.id !== skip) ? value : ''; return el;
}
// reports, tasks and materials: two lists, waiting and finished, each with its projects and their panels
const turned = new Set(); // lists that are not as they start, see fold()
const NO_WORK = 'Γενικά, χωρίς έργο', workOf = x => projectName(x) || NO_WORK, panelOf = x => shortPanel(x) || 'Χωρίς πίνακα';
// first: open at the start; o.open: lists to show open anyway, for a search or the report being read; o.brief: do not remember it. What is closed is filled in when it opens.
const fold = (cls, key, first, o, list, head, fill) => {
  const open = first !== turned.has(key) || !!o.open?.(list), inside = () => fill().filter(Boolean);
  const d = h('details' + cls, { open, ontoggle: () => { if (!o.brief) turned[d.open === first ? 'delete' : 'add'](key); if (d.open && d.children.length === 1) d.append(...inside()); } }, h('summary', null, head), ...(open ? inside() : []));
  return d;
};
const split = (list, name) => { const by = new Map(); for (const x of list) by.set(name(x), [...(by.get(name(x)) || []), x]); return [...by].sort(([a], [b]) => (b === NO_WORK) - (a === NO_WORK) || a.localeCompare(b, 'el', { numeric: true })); };
const shutWorks = kind => ['left', 'past', 'wait', 'done'].includes(kind); // the projects of the tasks and of the materials, and their panels, start closed
const shutLists = () => { for (const k of [...turned]) if (/^\["(left|past|wait|done)"/.test(k)) turned.delete(k); }; // what was opened stays open until the next sign-in or until the page is closed
const part = (kind, first, title, list, none, body, o = {}) => fold('.panel', kind, first, o, list, h('span', null, h('b', null, `${title} (${list.length})`)), () => [
  ...split(list, workOf).map(([work, all]) => fold('.sub', JSON.stringify([kind, work]), !shutWorks(kind), o, all, [`${work} (${all.length})`, all.every(gone) && gone(all[0])], () =>
    all.some(x => x.panel) ? split(all, panelOf).map(([panel, some]) => fold('.sub.deep', JSON.stringify([kind, work, panel]), false, o, some, `${panel} (${some.length})`, () => [body(some)])) : [body(all)])),
  !list.length && h('p.soft.none', null, none)]);
const adder = (key, title, form) => fold('.panel', key, false, {}, null, h('span', null, h('b', null, title)), () => [form()]); // the form for a new one, closed until it is needed
const unfold = (kind, x) => { turned.delete(kind); turned[shutWorks(kind) ? 'add' : 'delete'](JSON.stringify([kind, workOf(x)])); turned.add(JSON.stringify([kind, workOf(x), panelOf(x)])); }; // shows where a new one went
function tasksView() {
  const eng = me.role === 'engineer', left = tasks.filter(t => !t.done), past = tasks.filter(t => t.done).sort((a, b) => b.done.at - a.done.at); // the others get only what they ticked in the last minutes
  const who = t => t.done ? 'Έγινε. Αν πατήθηκε κατά λάθος, ξετίκαρέ το.' : !t.to ? '' : [taskCrew(t).some(u => u.id !== me.id) ? 'Ανάθεση: ' + taskCrew(t).map(u => u.name).join(', ') : eng && 'Ανάθεση σε εσένα', t.byId !== me.id && t.by && 'Από ' + t.by].filter(Boolean).join('. ');
  const step = s => ({ add: 'Την έβαλε: ' + s.name, assign: (s.from ? `Μετάθεση από ${s.from} σε ${s.to}` : 'Ανάθεση σε ' + s.to) + ', από ' + s.name, done: 'Έγινε από: ' + s.name, undo: 'Αναίρεση από: ' + s.name, edit: `Διόρθωση από: ${s.name}. Πριν: «${taskName({ cat: s.cat, text: s.from }) || 'χωρίς περιγραφή'}»`, team: `Υπεύθυνοι: ${s.to || 'κανένας'}, από ${s.name}` })[s.what] + ', ' + time(s.at);
  const item = t => {
    const path = 'tasks/' + t.id, sure = confirmDelete === path, ed = !t.done && retask[t.id];
    return h(ed ? 'li.editing' : 'li', null,
      h('div.tick', null, h('input', { type: 'checkbox', id: 't-' + t.id, 'aria-label': taskName(t), checked: !!t.done, disabled: !!ed, onchange: e => change(path + '/done', { done: e.target.checked }) }),
        h('span', null, ed ? taskText(t, ed) : h('span.what2' + (t.done ? '.done' : ''), null, catName(t.cat) && h('b', null, catName(t.cat)), t.text && h('span', null, t.text)), who(t) && h('small.soft', null, who(t)), gone(t))),
      !t.done && h('button.pen', { type: 'button', id: 'ed-' + t.id, title: 'Επεξεργασία', 'aria-expanded': String(!!ed), 'aria-label': 'Επεξεργασία: ' + taskName(t), onclick: () => turnTask(t) }, penIcon()),
      !t.done && h('button.trash' + (sure ? '.sure' : ''), { type: 'button', title: 'Διαγραφή', 'aria-label': (sure ? 'Σίγουρα διαγραφή: ' : 'Διαγραφή: ') + taskName(t), onclick: () => {
        if (!sure) { confirmDelete = path; return render(); }
        confirmDelete = null; change(path, {}, 'DELETE');
      } }, sure ? 'Σίγουρα;' : binIcon()),
      ed && taskForm(t, ed));
  };
  const log = t => h('li', null, h('b', null, catName(t.cat) || t.text), catName(t.cat) && t.text && h('span', null, t.text), h('span', null, `Έγινε από: ${t.done.name}, ${time(t.done.at)}`), gone(t),
    (t.history || [{ what: 'add', name: t.by, at: t.at }]).slice(0, t.history?.at(-1).what === 'done' ? -1 : undefined).map(s => h('small.soft', null, step(s))),
    h('div', null, h('button.plain', { 'aria-label': 'Δεν έγινε: ' + taskName(t), onclick: () => change(`tasks/${t.id}/done`, { done: false }) }, 'Δεν έγινε, επιστροφή στη λίστα')));
  // the whole list of a panel at once, for engineers: a box for each category and one or more people for each role; what a panel already has is left out
  const has = (panel, k) => tasks.some(t => t.cat === k && t.projectId === placeOf(task).projectId && t.panel === panel);
  const setOf = () => chosenPanels(task).flatMap(panel => CATS.filter(([k]) => !task.skip.includes(k) && !has(panel, k)).map(([cat, , , role]) => ({ panel, cat, role })));
  const addSet = e => {
    e.preventDefault(); const at = placeOf(task), list = setOf(); if (!list.length) return;
    change('tasks/many', { tasks: list.map(({ panel, cat, role }) => ({ id: newId(), ...at, panel, cat, text: '', team: task.by[role] || [] })) }, 'POST', () => {
      for (const panel of new Set(list.map(x => x.panel))) unfold('left', { ...at, panel });
      task = { ...newTask(), many: true, pick: task.pick, by: task.by }; addedNote = list.length;
    });
  };
  const kinds = () => h('div.opts.kinds', { role: 'group', 'aria-label': 'Τι θέλεις να βάλεις' }, [[false, 'Μία εργασία'], [true, 'Όλη η λίστα του πίνακα']].map(([v, t]) =>
    h('label', null, h('input', { type: 'radio', name: 't-kind', id: 't-kind-' + v, checked: task.many === v, onchange: () => { task.many = v; addedNote = 0; render('t-kind-' + v); } }), t)));
  const setForm = () => {
    const n = setOf().length, on = chosenPanels(task), all = !task.skip.length, there = CATS.filter(([k]) => on.length && on.every(p => has(p, k))).map(c => c[0]);
    return [placeFields(task, 't', {}),
      h('fieldset', null, h('legend', null, 'Εργασίες'), h('div.bar', null, h('button.chip', { type: 'button', id: 't-all', onclick: () => { task.skip = all ? CATS.map(c => c[0]) : []; render('t-all'); } }, all ? 'Καμία' : 'Όλες')),
        h('div.setlist', null, CATS.map(([k, t], i) => h('label', null, h('input', { type: 'checkbox', id: 't-set-' + k, checked: !task.skip.includes(k) && !there.includes(k), disabled: there.includes(k), onchange: ev => { task.skip = ev.target.checked ? task.skip.filter(x => x !== k) : [...task.skip, k]; render('t-set-' + k); } }),
          h('span', null, `${i + 1}. ${t}`, there.includes(k) && h('small.soft', null, 'Υπάρχει ήδη')))))),
      h('fieldset', null, h('legend', null, 'Ανάθεση'), h('p.soft', null, 'Διάλεξε έναν ή περισσότερους από κάθε ρόλο, ή άφησέ το χωρίς ανάθεση. Κάθε εργασία πάει σε όσους διάλεξες από τον ρόλο της. Για να βγει κάποιος, ξετσέκαρέ τον.'),
        crewPick('t-by', doers, () => DOER_ROLES.flatMap(([role]) => task.by[role] || []), ids => { task.by = Object.fromEntries(DOER_ROLES.map(([role]) => [role, ids.filter(i => doers.find(u => u.id === i)?.role === role)])); })),
      h('button.main', { disabled: !n }, n ? `Προσθήκη ${n} ${n === 1 ? 'εργασίας' : 'εργασιών'}` : on.length ? 'Δεν υπάρχει κάτι να μπει' : 'Διάλεξε πρώτα πίνακα')];
  };
  const addTask = e => { // the same task once for each chosen panel; those that fail stay ticked in the form
    e.preventDefault();
    const at = placeOf(task), on = chosenPanels(task), left = new Set(on.length ? on : [at.panel]), { panels, ids, many, skip, by, ...rest } = task;
    Promise.all([...left].map(panel => {
      const place = { ...at, panel };
      return change('tasks', { ...rest, id: on.length ? ids[panel] ||= newId() : rest.id, to: rest.team[0] || '', ...place }, 'POST', () => {
        unfold('left', place); left.delete(panel);
        if (left.size) task.panels = [...left]; else task = { ...task, id: newId(), ids: {}, panels: on, cat: 'general', text: '', team: [] };
      });
    })).then(() => document.getElementById('t-cat')?.focus());
  };
  return h('section.narrow', null, h('h1', null, 'Εργασίες'), note && err(),
    adder('new-task', 'Νέα εργασία', () => h('form.card', { onsubmit: task.many ? addSet : addTask }, eng && kinds(), addedNote > 0 && h('p', { role: 'status' }, addedNote === 1 ? 'Μπήκε 1 εργασία.' : `Μπήκαν ${addedNote} εργασίες.`), ...(task.many ? setForm() : [
      catField('t-cat', task, render),
      h('label.f', { for: 't-text' }, 'Περιγραφή', h('textarea.low', { id: 't-text', rows: 2, required: needsText(task.cat), maxlength: 300, placeholder: catHint(task), value: task.text, oninput: e => { task.text = e.target.value; } })), placeFields(task, 't', { optional: true }),
      h('fieldset', null, h('legend', null, 'Ανάθεση'), h('p.soft', null, eng ? 'Διάλεξε έναν ή περισσότερους από κάθε ρόλο, ή άφησέ το χωρίς ανάθεση. Για να βγει κάποιος, ξετσέκαρέ τον.' : 'Διάλεξε έναν ή περισσότερους από κάθε ρόλο. Αν δεν διαλέξεις κανέναν, μένει σε εσένα.'),
        crewPick('t-to', doers, () => task.team, ids => { task.team = ids; })), h('button.main', null, 'Προσθήκη')]))),
    tasks.length > 0 && h('div.panels', null, part('left', true, 'Σε αναμονή', left, 'Όλα έγιναν.', list => h('ul.checks', null, inOrder(list).map(item))),
      part('past', false, 'Ολοκληρώθηκε', past, eng ? 'Όσες εργασίες γίνονται θα μένουν εδώ, με το ποιος τις έκανε και πότε.' : 'Ό,τι τικάρεις μένει εδώ για 10 λεπτά, μήπως πατήθηκε κατά λάθος.', list => eng ? h('ul.log', null, list.map(log)) : h('ul.checks', null, list.map(item)))),
    !tasks.length && h('div.card', null, h('h2', null, 'Δεν υπάρχουν εργασίες ακόμα'), h('p.soft', null, eng ? 'Πάτα πιο πάνω «Νέα εργασία» για να βάλεις την πρώτη.' : 'Εδώ βλέπεις όσες βάζεις εσύ και όσες σου αναθέτουν.')));
}

const swapping = new Set(); // materials whose replacement field is open
// the pencil on a material: its name is changed in its own place, with the quantity under it, for engineers and for the technician who asked for it
let rematerial = {}; // materials being changed, by id: the name, the quantity and what went wrong
function turnMaterial(m) {
  if (rematerial[m.id]) { delete rematerial[m.id]; return render('em-' + m.id); }
  rematerial[m.id] = { name: m.name, qty: m.qty || '', fail: '' }; render('me-' + m.id);
  const el = document.getElementById('me-' + m.id); el?.setSelectionRange(el.value.length, el.value.length);
}
const materialText = (m, o) => h('textarea.edtext', { id: 'me-' + m.id, form: 'mf-' + m.id, rows: 1, 'aria-label': 'Ποιο υλικό λείπει', required: true, maxlength: 200, value: o.name, oninput: e => { o.name = e.target.value; },
  onkeydown: e => { if (e.key === 'Escape') turnMaterial(m); else if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); e.target.form.requestSubmit(); } } });
function materialForm(m, o) {
  const save = async e => {
    e.preventDefault(); const btn = e.currentTarget.querySelector('.good'); if (btn.disabled) return; btn.disabled = true;
    try { await api(`materials/${m.id}/edit`, { name: o.name.trim(), qty: o.qty }); } catch (x) { o.fail = x.message; render('me-' + m.id); return; }
    await loadLists().catch(() => {}); note = ''; delete rematerial[m.id]; render('em-' + m.id);
  };
  return h('form.matform', { id: 'mf-' + m.id, onsubmit: save }, o.fail && h('p.err', { role: 'alert' }, o.fail), qtyField(o, 'mq-' + m.id),
    h('div.bar', null, h('button.good', null, 'Αποθήκευση'), h('button', { type: 'button', onclick: () => turnMaterial(m) }, 'Άκυρο')));
}
const qtyField = (o, id) => entry(o, 'qty', id, 'Ποσότητα', { maxlength: 11, inputmode: 'decimal', pattern: '[0-9]{1,7}(,[0-9]{1,3})?', title: 'Μόνο αριθμός, για παράδειγμα 5 ή 2,5', oninput: e => {
  const v = e.target.value.replace(/\./g, ',').replace(/[^\d,]/g, '').replace(/^,+/, '').replace(/(,.*?),/g, '$1'); // letters never get in
  if (v !== e.target.value) e.target.value = v; o.qty = v;
} });
const waits = m => m.status !== 'arrived';
function materialsView() {
  const eng = me.role === 'engineer';
  const shown = [...materials].sort((a, b) => b.at - a.at); // newest first; an answer does not move a material inside its list
  const set = (m, status, cls, text) => h('button' + cls, { onclick: () => change(`materials/${m.id}/status`, { status }) }, text);
  const item = m => {
    const path = 'materials/' + m.id, sure = confirmDelete === path, may = eng || (m.by.id === me.id && waits(m)), ed = may && waits(m) && rematerial[m.id];
    return h(ed ? 'li.card.editing' : 'li.card', null,
      h('div.head.mathead', null, lamp(MLAMP[m.status]), h('div', null, ed ? materialText(m, ed) : h('h2', null, (m.qty ? m.qty + ' x ' : '') + m.name), h('p.soft', null, [MATERIAL[m.status], m.by.name, time(m.at)].filter(Boolean).join(', ')), gone(m)),
        may && waits(m) && h('button.pen', { type: 'button', id: 'em-' + m.id, title: 'Επεξεργασία', 'aria-expanded': String(!!ed), 'aria-label': 'Επεξεργασία: ' + m.name, onclick: () => turnMaterial(m) }, penIcon()),
        may && h('button.trash' + (sure ? '.sure' : ''), { type: 'button', title: 'Διαγραφή', 'aria-label': (sure ? 'Σίγουρα διαγραφή: ' : 'Διαγραφή: ') + m.name, onclick: () => {
          if (!sure) { confirmDelete = path; return render(); }
          confirmDelete = null; change(path, {}, 'DELETE');
        } }, sure ? 'Σίγουρα;' : binIcon())),
      ed && materialForm(m, ed),
      m.replacement && h('dl', null, h('div', null, h('dt', null, 'Βάλε στη θέση του'), h('dd', null, h('b', null, m.replacement)))),
      eng && !ed && h('div.bar', null, ['open', 'order', 'replace'].includes(m.status) && set(m, 'ordered', '.main', 'Παραγγέλθηκε'), eng && ['order', 'replace', 'ordered'].includes(m.status) && set(m, 'arrived', '.good', 'Ήρθε'),
        eng && m.status !== 'open' && set(m, 'open', '.plain', 'Αλλαγή απάντησης'),
        eng && m.status === 'open' && h('button', { type: 'button', id: 'sw-' + m.id, 'aria-expanded': String(swapping.has(m.id)), onclick: () => { const open = !swapping.has(m.id); swapping[open ? 'add' : 'delete'](m.id); render(open ? 'a-' + m.id : 'sw-' + m.id); } }, 'Εγκεκριμένη αντικατάσταση')),
      eng && !ed && m.status === 'open' && swapping.has(m.id) &&
        h('form.reply', { onsubmit: e => { e.preventDefault(); change(`materials/${m.id}/status`, { status: 'ordered', replacement: answers[m.id] || '' }, 'POST', () => { delete answers[m.id]; swapping.delete(m.id); }); } },
          entry(answers, m.id, 'a-' + m.id, 'Ποιο υλικό να μπει στη θέση του;', { required: true, maxlength: 200, value: answers[m.id] || '' }), h('button.good', null, 'Παραγγελία')));
  };
  const rows = list => h('ul.list', null, list.map(item));
  const addMaterial = e => { // the same material once for each chosen panel; those that fail stay ticked in the form
    e.preventDefault();
    const at = placeOf(material), on = chosenPanels(material), left = new Set(on.length ? on : [at.panel]), { panels, ids, ...rest } = material;
    for (const panel of [...left]) {
      const place = { ...at, panel };
      change('materials', { ...rest, id: on.length ? ids[panel] ||= newId() : rest.id, ...place }, 'POST', () => {
        unfold('wait', place); left.delete(panel);
        if (left.size) material.panels = [...left]; else material = { ...material, id: newId(), ids: {}, panels: on, name: '', qty: '' };
      });
    }
  };
  return h('section.narrow', null, h('h1', null, 'Υλικά που λείπουν'), note && err(),
    adder('new-material', 'Νέο υλικό που λείπει', () => h('form.card', { onsubmit: addMaterial },
      h('div.what', null, entry(material, 'name', 'm-name', 'Ποιο υλικό λείπει', { required: true, maxlength: 200, placeholder: 'Τύπος ή κωδικός' }),
      qtyField(material, 'm-qty')), placeFields(material, 'm'), h('button.main', null, 'Προσθήκη'))),
    shown.length > 0 && h('div.panels', null, part('wait', true, 'Σε αναμονή', shown.filter(waits), 'Δεν περιμένει κάτι.', rows), part('done', false, 'Ολοκληρώθηκε', shown.filter(m => !waits(m)), 'Εδώ πάνε όσα ήρθαν.', rows)),
    !shown.length && h('div.card', null, h('h2', null, eng ? 'Δεν λείπει κάτι' : 'Δεν έχεις βάλει κάτι που λείπει'), h('p.soft', null, 'Όταν λείπει ένα υλικό, πάτα πιο πάνω «Νέο υλικό που λείπει».')));
}

let people = [];
// the header button, for engineers with how many wait for approval; kept current also while the page itself is not drawn again
const waitingPeople = () => me?.role === 'engineer' ? people.filter(u => u.pending).length : 0;
const peopleButton = () => h('button', { id: 'to-people', onclick: () => go('people') }, 'Άτομα' + (waitingPeople() ? ` (${waitingPeople()})` : ''));
function showWaiting() {
  const old = document.getElementById('to-people'), now = peopleButton(), count = el => /\((\d+)\)$/.exec(el.textContent)?.[1];
  if (!old || count(old) === count(now)) return;
  const focused = document.activeElement === old; old.replaceWith(now); if (focused) now.focus();
}
async function loadPeople() { try { people = await api(me.role === 'engineer' ? 'users' : 'colleagues'); } catch (e) { note = e.message; } if (location.hash === '#people') render(); }
let group = ''; // the role chosen at the top of "Atoma", empty = everyone
const inGroup = u => !group || u.role === group;
function groupBar(list) {
  return h('div.bar', { role: 'group', 'aria-label': 'Ποιους θέλεις να δεις' }, [['', 'Όλοι'], ['technician', 'Τεχνικοί'], ['quality', 'Μηχανικοί Ελέγχου Ποιότητας'], ['engineer', 'Μελετητές']].map(([v, t]) =>
    h('button.chip', { 'aria-pressed': String(group === v), onclick: () => { group = v; render(); } }, `${t} (${list.filter(u => !v || u.role === v).length})`)));
}
const personFacts = u => h('dl', null, // the same facts on every card in "Atoma", whoever is looking
  h('div', null, h('dt', null, 'Ρόλος'), h('dd', null, ROLES[u.role])),
  h('div', null, h('dt', null, 'Κινητό τηλέφωνο'), h('dd', null, u.phone ? h('a.tel', { href: 'tel:' + u.phone.replace(/[^+\d]/g, '') }, u.phone) : 'Δεν έχει προστεθεί')));
function colleaguesView() {
  const order = ['engineer', 'quality', 'technician'];
  const all = [...people.filter(u => u.id !== me.id), me].sort((a, b) => order.indexOf(a.role) - order.indexOf(b.role)), shown = all.filter(inGroup); // with the user too, among those of the same role
  return h('section.narrow', null, h('div', null, back()), h('h1', null, 'Άτομα'), groupBar(all), note && err(),
    h('ul.list', null, shown.map(u => h('li.card', null, who(u), personFacts(u)))),
    !shown.length && h('div.card', null, h('p.soft', null, 'Κανείς σε αυτή την κατηγορία ακόμα.')));
}
function peopleView() {
  const make = async (path, body, method) => { note = ''; freshCode = null; try { const r = await api(path, body, method); if (r.code) freshCode = r; } catch (e) { note = e.message; } await loadPeople(); };
  const ask = u => h('button.bad', { onclick: () => {
    const fail = h('p.err', { role: 'alert' });
    const d = h('dialog.ask', { onclose: () => d.remove(), 'aria-labelledby': 'ask-title' }, h('h2', { id: 'ask-title' }, 'Σίγουρα;'),
      h('p', null, u.pending ? 'Απορρίπτεις το αίτημα εγγραφής:' : 'Διαγράφεις το προφίλ:', h('br'), h('b', null, u.name), ', ' + as(u.role)),
      h('p.soft', null, (u.pending ? 'Για να μπει, θα πρέπει να κάνει ξανά εγγραφή.' : 'Θα αποσυνδεθεί και δεν θα μπορεί να ξαναμπεί. Οι αναφορές του μένουν.') + ' Δεν αναιρείται.'), fail,
      h('div.bar', null, h('button.bad', { onclick: async e => {
        const btn = e.currentTarget; btn.disabled = true; fail.textContent = '';
        try { await api('users/' + u.id, {}, 'DELETE'); } catch (x) { if (x.status !== 404) { btn.disabled = false; fail.textContent = x.message; return; } }
        note = ''; freshCode = null; d.close(); await loadPeople();
      } }, u.pending ? 'Απόρριψη' : 'Διαγραφή'), h('button', { autofocus: true, onclick: () => d.close() }, 'Άκυρο')));
    document.body.append(d); d.showModal();
  } }, u.pending ? 'Απόρριψη' : 'Αφαίρεση');
  const wait = people.filter(u => u.pending), active = people.filter(u => !u.pending), shown = active.filter(inGroup); // those waiting always show
  return h('section.narrow', null, h('div', null, back()), h('h1', null, 'Άτομα'), groupBar(active), note && err(),
    freshCode && h('div.card', { role: 'status' }, h('p', null, `Προσωρινός κωδικός για ${freshCode.name}`), h('p.code', null, freshCode.code), h('p.soft', null, 'Ισχύει για μία σύνδεση, έως 7 ημέρες. Μετά διαλέγει δικό του κωδικό.')),
    wait.length > 0 && h('h2', null, 'Περιμένουν έγκριση'),
    wait.length > 0 && h('ul.list', null, wait.map(u => h('li.card', null, who(u, h('p.soft', null, 'Ζήτησε να μπει ως ' + as(u.role)), u.phone && h('a.tel', { href: 'tel:' + u.phone.replace(/[^+\d]/g, '') }, u.phone)), h('div.bar', null, 
      h('button.good', { onclick: () => make(`users/${u.id}/approve`, { role: u.role }) }, 'Έγκριση ως ' + as(u.role)), ask(u))))),
    wait.length > 0 && h('h2', null, 'Χρήστες'),
    !shown.length && h('div.card', null, h('p.soft', null, 'Κανείς σε αυτή την κατηγορία ακόμα.')),
    h('ul.list', null, shown.map(u => h('li.card', null, who(u, h('p.soft', null, !u.active ? 'Δεν είναι συνδεδεμένος' : u.alerts ? 'Ειδοποιήσεις ανοιχτές' : 'Χωρίς ειδοποιήσεις')), personFacts(u),
      h('div.bar', null, u.id !== me.id && h('button', { onclick: () => make(`users/${u.id}/code`, {}) }, 'Ξέχασε τον κωδικό'), u.id !== me.id && ask(u))))));
}

// ---------- chat: engineers and technicians with everyone, quality control with everyone except each other; the team conversation is only for engineers ----------
let chats = [], conv = null, typed = {}; // conv: the open conversation; typed: unsent text and photos per conversation
let mini = null, miniAt = ''; // the small chat window beside the round button, and the conversation open in it (empty: the list)
const inChat = () => (location.hash.startsWith('#c-') || (mini && miniAt)) && me && !me.choose;
function miniIcon(d) {
  const icon = h('span.bin', { 'aria-hidden': 'true' });
  icon.innerHTML = `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`;
  return icon;
}
function drawMini() {
  const c = miniAt && chats.find(x => x.id === miniAt), top = mini.querySelector('.minilist')?.scrollTop || 0, focused = mini.contains(document.activeElement) && document.activeElement.dataset.chat;
  if (!c) miniAt = '';
  const tool = (label, d, onclick) => h('button', { type: 'button', 'aria-label': label, title: label, onclick }, miniIcon(d));
  mini.replaceChildren(h('div.minibar', null, c && tool('Πίσω στις συνομιλίες', 'M15 5l-7 7 7 7', () => { openMini(''); refresh(); }), h('b', null, c ? crewName(c) : 'Συνομιλίες'),
    tool('Άνοιγμα στην καρτέλα Συνομιλίες', 'M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7', () => go(miniAt ? 'c-' + miniAt : 'chat')), tool('Κλείσιμο', 'M6 6l12 12M18 6L6 18', () => closeMini(true))),
    c ? chatView(c, true) : chatsView(true));
  if (!c) { mini.querySelector('.minilist').scrollTop = top; if (focused) [...mini.querySelectorAll('[data-chat]')].find(x => x.dataset.chat === focused)?.focus(); }
}
function openMini(id) {
  miniAt = id; conv = null;
  if (!mini) {
    mini = h('section.mini', { role: 'dialog', 'aria-label': 'Συνομιλίες', tabindex: '-1', onkeydown: e => { if (e.key === 'Escape') closeMini(true); } });
    document.body.append(mini); // outside the app's own element, so that redrawing a screen never touches what is being typed
  }
  drawMini(); syncBubble();
  if (miniAt && matchMedia('(pointer:fine)').matches) document.getElementById('say')?.focus(); else mini.focus();
}
function closeMini(focus) {
  if (!mini) return;
  mini.remove(); mini = conv = null; miniAt = ''; syncBubble();
  if (focus) document.querySelector('.bubble')?.focus();
}
function syncBubble() {
  const old = document.querySelector('.bubble'), now = me && bubble();
  if (!old || !now || ['aria-label', 'aria-expanded'].every(k => old.getAttribute(k) === now.getAttribute(k))) return;
  const focused = document.activeElement === old; old.replaceWith(now); if (focused) now.focus();
}
function bubble() {
  const n = chats.reduce((sum, c) => sum + c.unread, 0);
  return h('button.bubble', { 'aria-label': 'Συνομιλίες' + (n ? `, ${n} αδιάβαστα` : ''), 'aria-expanded': String(!!mini), onclick: () => { if (mini) closeMini(); else { openMini(''); refresh(); } } }, h('span.balloon', { 'aria-hidden': 'true' }), n > 0 && h('span.count', { 'aria-hidden': 'true' }, n > 99 ? '99+' : n));
}
// the same count on the tab, which is also kept current while a conversation is open or something is being typed
function chatTab() {
  const n = chats.reduce((sum, c) => sum + c.unread, 0), route = location.hash.slice(1);
  return h('button', { id: 'tab-chat', 'aria-current': (route === 'chat' || route.startsWith('c-')) && 'page', onclick: () => go('chat') }, 'Συνομιλίες' + (n ? ` (${n})` : ''));
}
function showUnread() {
  syncBubble(); if (mini && !miniAt && document.activeElement?.id !== 'mini-to') drawMini(); // not while someone is being chosen
  const old = document.getElementById('tab-chat'), now = chatTab(), count = el => /\((\d+)\)$/.exec(el.textContent)?.[1];
  if (!old || count(old) === count(now)) return;
  const focused = document.activeElement === old; old.replaceWith(now); if (focused) now.focus();
}
// asks once more before something in the chat is deleted; stays open and says why if it fails
function askChat(title, lines, work) {
  const fail = h('p.err', { role: 'alert' });
  const d = h('dialog.ask', { onclose: () => d.remove(), 'aria-labelledby': 'ask-title' }, h('h2', { id: 'ask-title' }, title), lines, fail,
    h('div.bar', null, h('button.bad', { type: 'button', onclick: async e => { const btn = e.currentTarget; btn.disabled = true; fail.textContent = ''; try { await work(); d.close(); } catch (x) { btn.disabled = false; fail.textContent = x.message; } } }, 'Διαγραφή'), h('button', { type: 'button', autofocus: true, onclick: () => d.close() }, 'Άκυρο')));
  document.body.append(d); d.showModal();
}
const dropChat = c => askChat('Διαγραφή συνομιλίας;', [h('p', null, h('b', null, crewName(c))), h('p.soft', null, 'Θα φύγει μόνο από τη δική σου λίστα. Ο συνομιλητής σου θα τη βλέπει ακόμα.')], async () => {
  await api('chat/' + c.id, { upTo: c.last.n }, 'DELETE');
  delete typed[c.id]; if (conv?.id === c.id) conv = null; await loadLists().catch(() => {});
  if (location.hash === '#chat') render(); else showUnread();
});
const dropMessage = m => { const c = conv; askChat('Διαγραφή μηνύματος;', [m.text && h('p.clip', null, m.text), h('p.soft', null, 'Θα σβηστεί για όλους στη συνομιλία. Αν κάποιος το διάβασε ή το είδε σε ειδοποίηση, αυτό δεν αλλάζει.')], async () => {
  try { await api(`chat/${c.id}/${m.n}`, {}, 'DELETE'); } catch (x) { if (x.status !== 404) throw x; }
  await pull(); refresh();
}); };
function chatsView(small) { // small: inside the small window
  const row = c => h('li', null, h('button.row', { 'data-chat': c.id, onclick: () => small ? openMini(c.id) : go('c-' + c.id) }, c.id !== 'all' && face(c), h('span.grow', null, h('b', null, c.unread > 0 ? crewName(c) : c.name),
    h('span.clip', null, c.last ? (c.last.by.id === me.id ? 'Εσύ: ' : c.id === 'all' ? c.last.by.name + ': ' : '') + c.last.text : 'Κανένα μήνυμα ακόμα'), c.last && h('small.soft', null, time(c.last.at))), c.unread > 0 && h('span.count', null, c.unread > 99 ? '99+' : c.unread)),
    c.id !== 'all' && c.last && h('button.trash', { type: 'button', title: 'Διαγραφή', 'aria-label': 'Διαγραφή συνομιλίας: ' + c.name, onclick: () => dropChat(c) }, binIcon())); // the group chat always stays
  const eng = me.role === 'engineer', groups = [['Μελετητές', 'engineer'], ['Τεχνικοί', 'technician'], ['Μηχανικοί Ελέγχου Ποιότητας', 'quality']];
  const started = c => c.last || typed[c.id]?.text.trim() || typed[c.id]?.photos.length; // someone just chosen joins the list with the first message, or with one left unsent
  const talks = role => chats.filter(c => c.id !== 'all' && c.role === role && started(c)).sort((a, b) => (b.unread > 0) - (a.unread > 0) || (b.last?.at || 0) - (a.last?.at || 0) || a.name.localeCompare(b.name, 'el')); // unread ones first in their own group
  const everyone = role => chats.filter(c => c.id !== 'all' && c.role === role).sort((a, b) => a.name.localeCompare(b.name, 'el'));
  const toId = small ? 'mini-to' : 'chat-to', compose = h('div.card', null, h('h2', null, 'Νέο μήνυμα'), h('label.f', { for: toId }, 'Προς',
    h('select', { id: toId, onchange: e => { const id = e.target.value; if (id) small ? openMini(id) : go('c-' + id); } }, h('option', { value: '' }, 'Διάλεξε άτομο'),
      groups.map(([title, role]) => [title, everyone(role)]).filter(([, list]) => list.length).map(([title, list]) => h('optgroup', { label: title }, list.map(c => h('option', { value: c.id }, c.name)))))));
  return h(small ? 'div.minilist' : 'section.narrow', null, !small && h('h1', null, 'Συνομιλίες'), !small && note && err(),
    compose, eng && h('ul.list', null, chats.filter(c => c.id === 'all').map(row)),
    !eng && !chats.some(started) && h('p.soft', null, 'Δεν έχεις συνομιλίες ακόμα.'),
    groups.map(([title, role]) => [title, talks(role)]).flatMap(([title, list]) => list.length > 0 && [h('h2', null, title), h('ul.list', null, list.map(row))]));
}
const message = m => h('li' + (m.by.id === me.id ? '.mine' : ''), { 'data-n': m.n }, conv.id === 'all' && m.by.id !== me.id && h('b', null, m.by.name), m.photos > 0 && h('div.photos' + (m.photos > 1 ? '' : '.one'), null, Array.from({ length: m.photos }, (_, i) => {
  const src = `api/chat/${conv.id}/${m.n}/${i + 1}`, alt = `Φωτογραφία ${i + 1}, ${m.by.name}`;
  return h('button', { type: 'button', 'aria-label': 'Άνοιγμα: ' + alt, onclick: () => showPhoto(src, alt) }, h('img', { src, alt: '', loading: 'lazy' }));
})), m.text && h('span', null, m.text), m.by.id === me.id
  ? h('div.msgfoot', null, h('small', null, time(m.at)), h('button.msgbin', { type: 'button', title: 'Διαγραφή', 'aria-label': 'Διαγραφή μηνύματος: ' + (m.text || 'φωτογραφία').slice(0, 60), onclick: () => dropMessage(m) }, binIcon())) : h('small', null, time(m.at)));
// a drawing on top of a photo, before it is sent: by hand, or a line, a circle or a square that is moved and made bigger or smaller
// done gets the new picture and what is needed to go on changing it; again, for a photo just taken: back to the camera
const INKS = [['#ff2d20', 'Κόκκινο'], ['#ffd400', 'Κίτρινο'], ['#19c2ff', 'Γαλάζιο'], ['#ffffff', 'Λευκό'], ['#111111', 'Μαύρο']];
const SHAPES = [['line', 'Γραμμή', '<path d="M5 19L19 5"/>'], ['circle', 'Κύκλος', '<circle cx="12" cy="12" r="8"/>'], ['square', 'Τετράγωνο', '<rect x="4.5" y="4.5" width="15" height="15"/>']];
async function sketch(src, was, done, again) {
  const base = was?.base || src, img = new Image(); img.src = base; await img.decode();
  const c = h('canvas', { 'aria-label': 'Η φωτογραφία. Σύρε το δάχτυλο ή το ποντίκι για να σχεδιάσεις.', role: 'img' }), g = c.getContext('2d');
  const W = c.width = img.naturalWidth, H = c.height = img.naturalHeight, unit = Math.max(W, H), most = Math.min(W, H) / 2, least = unit / 50;
  const marks = structuredClone(was?.marks || []); // {ink,pts} by hand, {ink,shape:'line',a,b}, {ink,shape:'circle' or 'square',at,r}
  let ink = INKS[0][0], picked = null, shaping = false, drag = null, last = null, frame = 0; // picked: the shape being changed; drag: what the finger is doing
  const px = () => W / (c.getBoundingClientRect().width || W); // one pixel of the screen, in pixels of the photo
  const grips = m => m.shape === 'line' ? [m.a, m.b] : [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => [m.at[0] + x * m.r, m.at[1] + y * m.r]);
  const far = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]), inside = p => [Math.min(Math.max(p[0], 0), W), Math.min(Math.max(p[1], 0), H)];
  const on = (m, p) => { // a finger on the shape, or inside it
    if (!m.shape) return false;
    const near = 20 * px();
    if (m.shape !== 'line') return Math.max(Math.abs(p[0] - m.at[0]), Math.abs(p[1] - m.at[1])) <= m.r + near;
    const d = [m.b[0] - m.a[0], m.b[1] - m.a[1]], t = Math.min(1, Math.max(0, ((p[0] - m.a[0]) * d[0] + (p[1] - m.a[1]) * d[1]) / (d[0] ** 2 + d[1] ** 2 || 1)));
    return far(p, [m.a[0] + t * d[0], m.a[1] + t * d[1]]) <= near;
  };
  const shapeAt = p => picked && on(picked, p) ? picked : [...marks].reverse().find(m => on(m, p));
  const paint = final => {
    frame = 0; g.drawImage(img, 0, 0, W, H); g.lineCap = g.lineJoin = 'round';
    for (const m of marks) {
      g.strokeStyle = m.ink; g.lineWidth = unit / 130; g.beginPath();
      if (m.shape === 'line') { g.moveTo(...m.a); g.lineTo(...m.b); }
      else if (m.shape === 'circle') g.arc(...m.at, m.r, 0, Math.PI * 2);
      else if (m.shape) g.rect(m.at[0] - m.r, m.at[1] - m.r, m.r * 2, m.r * 2);
      else {
        g.moveTo(...m.pts[0]); if (m.pts.length < 2) g.lineTo(m.pts[0][0] + .1, m.pts[0][1]);
        for (let i = 1; i < m.pts.length - 1; i++) g.quadraticCurveTo(...m.pts[i], (m.pts[i][0] + m.pts[i + 1][0]) / 2, (m.pts[i][1] + m.pts[i + 1][1]) / 2);
        if (m.pts.length > 1) g.lineTo(...m.pts.at(-1));
      }
      g.stroke();
    }
    if (picked && final !== true) for (const p of grips(picked)) { g.beginPath(); g.arc(...p, 9 * px(), 0, Math.PI * 2); g.fillStyle = '#fff'; g.fill(); g.strokeStyle = '#00696f'; g.lineWidth = 3 * px(); g.stroke(); }
  };
  const later = () => { frame ||= requestAnimationFrame(paint); };
  const at = e => { const r = c.getBoundingClientRect(); return [(e.clientX - r.left) * W / r.width, (e.clientY - r.top) * H / r.height]; };
  const pick = m => { picked = m; shaping = true; ink = m.ink; show(); };
  const icon = path => { const s = h('span.bin', { 'aria-hidden': 'true' }); s.innerHTML = `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round">${path}</svg>`; return s; };
  const pen = h('button', { type: 'button', onclick: () => { shaping = false; picked = null; show(); } }, 'Σχέδιο');
  const shapes = SHAPES.map(([shape, name, path]) => h('button.shape', { type: 'button', title: name, 'aria-label': 'Προσθήκη: ' + name, onclick: () => {
    const r = most * .4, step = marks.filter(m => m.shape).length % 4 * r * .3, x = W / 2 + step, y = H / 2 + step; // one after the other do not hide each other
    const m = shape === 'line' ? { ink, shape, a: [x - r, y], b: [x + r, y] } : { ink, shape, at: [x, y], r }; marks.push(m); pick(m);
  } }, icon(path)));
  const undo = h('button', { type: 'button', onclick: () => { marks.pop(); picked = null; show(); } }, 'Αναίρεση');
  const drop = h('button.shape', { type: 'button', title: 'Σβήσιμο σχήματος', 'aria-label': 'Σβήσιμο σχήματος', onclick: () => { marks.splice(marks.indexOf(picked), 1); picked = null; show(); } }, binIcon());
  const inks = INKS.map(([value, name]) => { const b = h('button.ink', { type: 'button', title: name, 'aria-label': name, onclick: () => { ink = value; if (picked) picked.ink = value; show(); } }); b.style.background = value; return b; }), hint = h('small');
  function show() {
    pen.setAttribute('aria-pressed', String(!shaping)); undo.disabled = !marks.length; drop.hidden = !picked;
    inks.forEach((b, i) => b.setAttribute('aria-pressed', String(INKS[i][0] === ink)));
    hint.textContent = picked ? 'Σύρε το σχήμα εκεί που το θέλεις. Από τις άσπρες βούλες αλλάζεις το μέγεθος.' : shaping ? 'Πάτα ένα σχήμα για να το αλλάξεις, ή «Σχέδιο» για να ζωγραφίσεις.' : 'Σχεδίασε με το δάχτυλο ή το ποντίκι, ή βάλε ένα σχήμα.'; later();
  }
  c.onpointerdown = e => {
    if (last !== null || e.button) return;
    e.preventDefault(); last = e.pointerId; c.setPointerCapture(e.pointerId); const p = at(e);
    if (!shaping) { const m = { ink, pts: [p] }; marks.push(m); drag = { m, from: p, tap: true }; return show(); }
    const all = picked ? grips(picked) : [], i = all.reduce((b, q, k) => far(p, q) < 26 * px() && (b < 0 || far(p, q) < far(p, all[b])) ? k : b, -1);
    if (i >= 0) { drag = { m: picked, grip: i }; return; }
    const m = shapeAt(p); if (!m) { picked = null; return show(); }
    pick(m); drag = { m, start: structuredClone(m), from: p };
  };
  c.onpointermove = e => {
    if (e.pointerId !== last || !drag) return;
    const { m, grip, start, from } = drag, p = at(e);
    if (m.pts) { if (far(p, from) > 6 * px()) drag.tap = false; const more = e.getCoalescedEvents?.() || []; for (const x of more.length ? more : [e]) m.pts.push(at(x)); }
    else if (grip !== undefined) { if (m.shape === 'line') { const q = inside(p); if (far(q, grip ? m.a : m.b) > least) m[grip ? 'b' : 'a'] = q; } else m.r = Math.min(most, Math.max(least, Math.abs(p[0] - m.at[0]), Math.abs(p[1] - m.at[1]))); }
    else if (m.shape === 'line') { // moved whole, both ends stay on the photo
      const move = [0, 1].map(k => Math.min([W, H][k] - Math.max(start.a[k], start.b[k]), Math.max(-Math.min(start.a[k], start.b[k]), p[k] - from[k])));
      m.a = [start.a[0] + move[0], start.a[1] + move[1]]; m.b = [start.b[0] + move[0], start.b[1] + move[1]];
    } else m.at = inside([start.at[0] + p[0] - from[0], start.at[1] + p[1] - from[1]]);
    later();
  };
  c.onpointerup = c.onpointercancel = e => {
    if (e.pointerId !== last) return;
    last = null; const { m, tap, from } = drag || {}; drag = null;
    if (tap) { const s = [...marks].reverse().find(x => on(x, from)); if (s) { marks.splice(marks.indexOf(m), 1); pick(s); } } // a tap on a shape while drawing goes back to changing it
  };
  const d = h('dialog.sketch', { 'aria-label': 'Σχέδιο στη φωτογραφία', onclose: () => { cancelAnimationFrame(frame); d.remove(); } },
    h('div.skbar', null, h('button', { type: 'button', onclick: () => { d.close(); again?.(); } }, again ? 'Ξανά' : 'Άκυρο'), undo, drop, h('button.good', { type: 'button', onclick: () => {
      cancelAnimationFrame(frame); paint(true); done(marks.length ? c.toDataURL('image/jpeg', .85) : base, { base, marks }); d.close();
    } }, 'Έτοιμο')),
    h('div.skbar', null, pen, shapes, h('span.inks', null, inks)), hint, h('div.skphoto', null, c));
  document.body.append(d); d.showModal(); show();
}
// the camera inside the app, so that a photo can be drawn on the moment it is taken; own: opens the phone's own camera, where this one is not allowed
let noCamera = false;
function takePhoto(taken, own) {
  if (noCamera || !navigator.mediaDevices?.getUserMedia) return own();
  let stream; const video = h('video', { autoplay: true, playsinline: true, 'aria-label': 'Κάμερα' }); video.muted = true;
  const wait = h('p', { role: 'status' }, 'Ανοίγει η κάμερα…'), snap = h('button.snap', { type: 'button', 'aria-label': 'Λήψη φωτογραφίας', disabled: true, onclick: async () => {
    snap.disabled = true;
    const k = Math.min(1, 1800 / Math.max(video.videoWidth, video.videoHeight)), c = document.createElement('canvas'); c.width = Math.round(video.videoWidth * k); c.height = Math.round(video.videoHeight * k);
    c.getContext('2d').drawImage(video, 0, 0, c.width, c.height); video.pause();
    try { await taken(c.toDataURL('image/jpeg', .85)); } finally { d.close(); } // the drawing opens on top first, so the page behind never flashes
  } });
  const d = h('dialog.sketch.camera', { 'aria-label': 'Κάμερα', onclose: () => { stream?.getTracks().forEach(t => t.stop()); d.remove(); } },
    h('div.skbar', null, h('button', { type: 'button', onclick: () => d.close() }, 'Άκυρο')), wait, h('div.skphoto', null, video), snap);
  video.onloadedmetadata = () => { wait.hidden = true; snap.disabled = false; };
  document.body.append(d); d.showModal();
  navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1440 } } }).then(s => {
    stream = s; if (!d.open) return s.getTracks().forEach(t => t.stop()); // closed while it was asking
    video.srcObject = s; video.play().catch(() => {});
  }).catch(() => {
    noCamera = true; if (!d.open) return;
    wait.textContent = 'Η κάμερα δεν επιτρέπεται εδώ. Άνοιξε την κάμερα του κινητού. Μόλις διαλέξεις τη φωτογραφία, ανοίγει το σχέδιο.';
    snap.replaceWith(h('button.good', { type: 'button', onclick: () => { d.close(); own(); } }, 'Κάμερα του κινητού'));
  });
}
function chatView(c, small) {
  if (conv?.id !== c.id) conv = { id: c.id, list: [], loaded: false };
  const mine = conv, draftOf = typed[c.id] ||= { id: newId(), text: '', photos: [] };
  const box = h('textarea', { id: 'say', rows: 1, maxlength: 2000, 'aria-label': 'Μήνυμα', placeholder: 'Μήνυμα', value: draftOf.text, oninput: e => { draftOf.text = e.target.value; },
    onkeydown: e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(pointer:fine)').matches) { e.preventDefault(); e.target.form.requestSubmit(); } } });
  const fail = h('p.err', { id: 'say-err', role: 'alert' });
  const strip = h('div.photos', { id: 'say-photos' }), draw = () => { strip.hidden = !draftOf.photos.length; strip.replaceChildren(...draftOf.photos.map((src, i) => h('div', null, h('img', { src, alt: `Φωτογραφία ${i + 1}`, onclick: () => mark(src) }),
    h('button.mark', { type: 'button', title: 'Σχέδιο', 'aria-label': `Σχέδιο στη φωτογραφία ${i + 1}`, onclick: () => mark(src) }, penIcon()),
    h('button.x', { type: 'button', 'aria-label': `Αφαίρεση φωτογραφίας ${i + 1}`, onclick: () => { draftOf.photos = draftOf.photos.filter(x => x !== src); draw(); } }, '×')))); };
  const mark = src => sketch(src, draftOf.drawn?.[src], (now, marks) => {
    draftOf.photos = draftOf.photos.map(x => x === src ? now : x); delete draftOf.drawn?.[src]; (draftOf.drawn ||= {})[now] = marks;
    if (strip.isConnected) draw(); else if (inChat() && conv === mine) render();
  }).catch(() => { fail.textContent = 'Η φωτογραφία δεν άνοιξε. Δοκίμασε ξανά.'; });
  draw();
  const full = () => draftOf.photos.length >= 10 && (fail.textContent = 'Έως 10 φωτογραφίες.');
  const shoot = () => { ways.hidden = true; fail.textContent = ''; if (!full()) takePhoto(src => sketch(src, null, (now, marks) => {
    if (!draftOf.photos.includes(now)) draftOf.photos = [...draftOf.photos, now]; (draftOf.drawn ||= {})[now] = marks;
    if (strip.isConnected) draw(); else if (inChat() && conv === mine) render();
  }, shoot).catch(() => { fail.textContent = 'Η φωτογραφία δεν άνοιξε. Δοκίμασε ξανά.'; }), () => cam.click()); };
  const add = async e => {
    let shot = ''; const input = e.target, btn = document.getElementById('say-send'); fail.textContent = ''; ways.hidden = true; if (btn) btn.disabled = true;
    for (const f of [...input.files]) {
      if (full()) break;
      try { const src = await shrink(f); if (!draftOf.photos.includes(src)) draftOf.photos = [...draftOf.photos, src]; shot = src; } catch { fail.textContent = 'Μια φωτογραφία δεν άνοιξε. Δοκίμασε άλλη.'; }
    }
    input.value = ''; if (btn) btn.disabled = false; // the same photo can be chosen again
    if (strip.isConnected) draw(); else if (inChat() && conv === mine) render(); // the page was drawn again while the camera was open
    if (shot && input === cam) mark(shot); // from the phone's own camera: straight to the drawing
  };
  const cam = h('input', { id: 'say-cam', type: 'file', accept: 'image/*', capture: 'environment', hidden: true, onchange: add }), pick = h('input', { id: 'say-pick', type: 'file', accept: 'image/*', multiple: true, hidden: true, onchange: add });
  const ways = h('div.ways', { hidden: true }, h('button', { type: 'button', onclick: shoot }, 'Βγάλε φωτογραφία'), h('button', { type: 'button', onclick: () => pick.click() }, 'Από τη Συλλογή'));
  setTimeout(pull);
  return h(small ? 'div.minitalk' : 'section.narrow.talk', null, !small && h('div', null, h('button.plain.goback', { onclick: () => go('chat') }, '‹ Συνομιλίες')), !small && h('h1', null, crewName(c)),
    h('ul.msgs', { id: 'msgs', 'aria-live': 'polite' }, mine.list.map(message)),
    h('form.say', { onsubmit: async e => {
      e.preventDefault(); const btn = document.getElementById('say-send');
      if (btn.disabled || (!draftOf.text.trim() && !draftOf.photos.length)) return;
      btn.disabled = true; ways.hidden = true; fail.textContent = ''; const { text, photos } = draftOf;
      try {
        await api('chat/' + c.id, { id: draftOf.id, text, photos });
        draftOf.id = newId(); draftOf.text = draftOf.text === text ? '' : draftOf.text; box.value = draftOf.text; draftOf.photos = draftOf.photos.filter(x => !photos.includes(x)); for (const x of photos) delete draftOf.drawn?.[x]; draw();
        await pull(true);
      } catch (x) { fail.textContent = x.message; }
      btn.disabled = false; if (box.isConnected) box.focus();
    } }, fail, strip, ways, cam, pick, h('div.sayrow', null,
      box, h('button.shot', { type: 'button', 'aria-label': 'Φωτογραφία', title: 'Φωτογραφία', onclick: () => { if (matchMedia('(pointer:fine)').matches) pick.click(); else ways.hidden = !ways.hidden; } }, camIcon()), h('button.main', { id: 'say-send' }, 'Αποστολή'))));
}
let pulling = Promise.resolve();
function pull(own) { // fetches only what is new and adds it, so the text being typed is never touched
  return pulling = pulling.then(async () => {
    const c = conv;
    if (!c || !inChat() || document.hidden) return;
    const upTo = c.list.at(-1)?.n || 0, got = await api(`chat/${c.id}?after=${upTo}&since=${c.since || 0}`);
    const fresh = got.filter(m => !m.gone), gone = got.filter(m => m.gone); // gone: deleted by their sender, they leave the screen too
    c.since = Math.max(c.since || 0, ...gone.map(m => m.gone));
    const first = !c.loaded; c.loaded = true; c.list = [...c.list.filter(m => !gone.some(x => x.n === m.n)), ...fresh];
    const info = chats.find(x => x.id === c.id); if (info) info.unread = 0; showUnread();
    const ul = document.getElementById('msgs');
    if (c !== conv || !ul) return;
    for (const m of gone) ul.querySelector(`[data-n="${m.n}"]`)?.remove();
    if (gone.length && !c.list.length) ul.replaceChildren(h('li.none', null, 'Κανένα μήνυμα ακόμα'));
    const end = ul, low = end.scrollHeight - end.scrollTop - end.clientHeight < 160; // only the messages scroll, never the page
    if (first && !c.list.length) ul.replaceChildren(h('li.none', null, 'Κανένα μήνυμα ακόμα'));
    else if (fresh.length) { ul.querySelector('.none')?.remove(); ul.append(...fresh.map(message)); }
    if (first || (fresh.length && (low || own === true))) end.scrollTop = end.scrollHeight;
  }).catch(() => {});
}
setInterval(() => { if (inChat() && conv) pull(); }, 3000);

// ---------- own profile ----------
const newPass = () => ({ open: false, current: '', password: '', show: false, error: '', saved: false });
let pass = newPass();
const newOwn = () => ({ open: false, current: '', pin: '', error: '', saved: false });
let own = newOwn(); // the PIN being typed in the profile
function pinCard() {
  return h('details.card', { open: own.open, ontoggle: e => { own.open = e.target.open; } }, h('summary', null, me.pin ? 'Αλλαγή PIN' : 'Δημιουργία PIN'),
    h('form', { onsubmit: submit(async () => {
      own.error = ''; own.saved = false;
      try { await api('profile/pin', { current: own.current, pin: own.pin }); me.pin = true; own = { ...newOwn(), open: true, saved: true }; } catch (x) { own.error = x.message; }
    }) }, pinField(own, 'own-pin', 'Νέο PIN (4 αριθμοί)'), pinHelp(),
      h('label.f', { for: 'own-current' }, 'Ο κωδικός σου, για επιβεβαίωση', h('input', { id: 'own-current', type: 'password', autocomplete: 'current-password', autocapitalize: 'none', required: true, maxlength: 200, value: own.current, oninput: e => { own.current = e.target.value; } })),
      own.error && h('p.err', { role: 'alert' }, own.error), own.saved && h('p', { role: 'status' }, 'Το PIN αποθηκεύτηκε.'), h('button.main', null, 'Αποθήκευση PIN')));
}
function passwordCard() {
  const field = (key, id, label, props) => h('label.f', { for: id }, label, h('input', { id, type: pass.show ? 'text' : 'password', autocapitalize: 'none', spellcheck: 'false', required: true, maxlength: 200, value: pass[key], oninput: e => { pass[key] = e.target.value; pass.saved = false; }, ...props }));
  return h('details.card', { open: pass.open, ontoggle: e => { pass.open = e.target.open; } }, h('summary', null, 'Αλλαγή κωδικού'),
    h('form', { onsubmit: submit(async () => {
      pass.error = ''; pass.saved = false;
      try { await api('password', { current: pass.current, password: pass.password }); pass = { ...newPass(), open: true, saved: true }; } catch (x) { pass.error = x.message; }
    }) }, field('current', 'pw-current', 'Τωρινός κωδικός', { autocomplete: 'current-password' }), field('password', 'pw-new', 'Νέος κωδικός (τουλάχιστον 8 χαρακτήρες)', { autocomplete: 'new-password', minlength: 8 }),
      h('label.show', { for: 'show' }, h('input', { type: 'checkbox', id: 'show', checked: pass.show, onchange: e => { pass.show = e.target.checked; for (const id of ['pw-current', 'pw-new']) document.getElementById(id).type = pass.show ? 'text' : 'password'; } }), 'Εμφάνιση κωδικών'),
      h('p.soft', null, 'Θα χρειαστεί να ξανασυνδεθείς στις άλλες συσκευές σου. Αν δεν θυμάσαι τον τωρινό κωδικό, ' + (me.role === 'engineer' ? 'ζήτησε προσωρινό από άλλον μελετητή.' : 'πάτησε «Έξοδος» και μετά «Ξέχασα τον κωδικό».')),
      pass.error && h('p.err', { role: 'alert' }, pass.error), pass.saved && h('p', { role: 'status' }, 'Ο κωδικός άλλαξε.'), h('button.main', null, 'Αλλαγή κωδικού')));
}
let faceBusy = false;
async function setFace(file) {
  faceBusy = true; note = ''; render();
  try {
    let photo = '';
    if (file) try { photo = await square(file); } catch { throw new Error('Η φωτογραφία δεν άνοιξε. Δοκίμασε άλλη.'); }
    me.face = (await api('profile/photo', { photo })).face;
  } catch (e) { note = e.message; }
  faceBusy = false; render();
}
function faceCard() {
  const add = e => { const f = e.target.files[0]; if (f) setFace(f); };
  const cam = h('input', { id: 'face-cam', type: 'file', accept: 'image/*', capture: 'user', hidden: true, onchange: add }), pick = h('input', { id: 'face-pick', type: 'file', accept: 'image/*', hidden: true, onchange: add });
  return h('div.card', null, h('div.who', null, h('span.facebox', null, face(me, true), me.face ? h('button.x', { type: 'button', title: 'Αφαίρεση φωτογραφίας', 'aria-label': 'Αφαίρεση φωτογραφίας προφίλ', disabled: faceBusy, onclick: () => setFace(null) }, '×') : null), h('div', null, h('h2', null, 'Φωτογραφία προφίλ'))), cam, pick,
    h('div.bar', null, h('button', { type: 'button', disabled: faceBusy, onclick: () => cam.click() }, 'Βγάλε φωτογραφία'), h('button', { type: 'button', disabled: faceBusy, onclick: () => pick.click() }, 'Από τη Συλλογή'),
      me.face ? h('button.bad', { type: 'button', disabled: faceBusy, onclick: () => setFace(null) }, 'Αφαίρεση') : null),
    faceBusy && h('p.soft', { role: 'status' }, 'Αποθήκευση...'));
}
let naming = null, nameSaved = false; // naming: the name being changed, null while it is only shown
function nameCard() {
  const role = h('div', null, h('dt', null, 'Ρόλος'), h('dd', null, ROLES[me.role]));
  if (!naming) return h('div.card', null, h('dl', null, h('div', null, h('dt', null, 'Ονοματεπώνυμο'), h('dd.withpen', null, h('span', null, me.name),
    h('button.pen', { type: 'button', id: 'name-pen', title: 'Αλλαγή ονοματεπώνυμου', 'aria-label': 'Αλλαγή ονοματεπώνυμου', onclick: () => { naming = { text: me.name, error: '' }; nameSaved = false; render('own-name'); } }, penIcon()))), role),
    nameSaved && h('p', { role: 'status' }, 'Το ονοματεπώνυμο άλλαξε.'));
  return h('div.card', null, h('form', { onsubmit: submit(async () => {
    naming.error = '';
    try { me.name = (await api('profile/name', { name: naming.text })).name; } catch (x) { naming.error = x.message; return; }
    naming = null; nameSaved = true; keepName(me.name);
    try { await loadLists(); reports = await api('reports'); } catch {} // the new name everywhere at once
  }) }, h('label.f', { for: 'own-name' }, 'Ονοματεπώνυμο', h('input', { id: 'own-name', autocomplete: 'name', autocapitalize: 'words', spellcheck: 'false', required: true, maxlength: 60, value: naming.text, oninput: e => { naming.text = e.target.value; } })),
    h('p.soft', null, 'Με αυτό συνδέεσαι. Την επόμενη φορά γράψε το νέο.'), naming.error && h('p.err', { role: 'alert' }, naming.error),
    h('div.bar', null, h('button.main', null, 'Αποθήκευση'), h('button', { type: 'button', onclick: () => { naming = null; render('name-pen'); } }, 'Άκυρο'))), h('dl', null, role));
}
let phone = null, phoneSaved = false; // phone: the number being typed, null when untouched
function profileView() {
  return h('section.narrow', null, h('div', null, back()), h('h1', null, 'Το προφίλ μου'), faceCard(),
    nameCard(),
    h('form.card', { onsubmit: submit(async () => { me.phone = (await api('profile', { phone: phone ?? me.phone })).phone; phone = null; phoneSaved = true; }) },
      h('label.f', { for: 'phone' }, 'Κινητό τηλέφωνο (προαιρετικά)', h('input', { id: 'phone', type: 'tel', inputmode: 'tel', autocomplete: 'tel', maxlength: 40, placeholder: 'π.χ. 69XXXXXXXX', value: phone ?? me.phone ?? '', oninput: e => { phone = e.target.value; phoneSaved = false; } })),
      h('p.soft', null, 'Το βλέπουν όλοι οι χρήστες στα «Άτομα». Άφησέ το κενό για να το σβήσεις.'), note && err(), phoneSaved && h('p', { role: 'status' }, 'Αποθηκεύτηκε.'), h('button.main', null, 'Αποθήκευση')), passwordCard(), me.role !== 'engineer' && pinCard(), feedbackButton());
}
// feedback: anyone writes it at the end of the profile page, only the admin engineer reads it
let feedbacks = [], fb = { id: newId(), text: '', open: false, sent: false };
const freshFeedback = () => feedbacks.filter(f => f.fresh).length;
function feedbackButton() {
  const fail = h('p.err', { role: 'alert', hidden: true });
  const send = async e => {
    e.preventDefault(); const btn = e.currentTarget.querySelector('.main'); if (btn.disabled) return; btn.disabled = true; fail.hidden = true;
    try { await api('feedback', { id: fb.id, text: fb.text.trim() }); } catch (x) { fail.textContent = x.message; fail.hidden = false; btn.disabled = false; return; }
    fb = { id: newId(), text: '', open: false, sent: true }; if (me.admin) await loadLists().catch(() => {}); render('feedback');
  };
  return h('div.feedback', null, me.admin && h('button.new', { type: 'button', onclick: () => go('feedback') }, 'Τα Feedback των χρηστών' + (freshFeedback() ? ` (${freshFeedback()})` : '')),
    h('button.new', { type: 'button', id: 'feedback', 'aria-expanded': String(fb.open), onclick: () => { fb.open = !fb.open; fb.sent = false; render(fb.open ? 'fb-text' : 'feedback'); } }, 'Δώσε Feedback. Τι να βελτιώσουμε;'),
    fb.sent && h('p.card', { role: 'status' }, 'Ευχαριστούμε! Το feedback σου στάλθηκε.'),
    fb.open && h('form.card', { onsubmit: send }, h('label.f', { for: 'fb-text' }, 'Γράψε εδώ.', h('textarea', { id: 'fb-text', rows: 4, required: true, maxlength: 2000, value: fb.text, oninput: e => { fb.text = e.target.value; } })),
      fail, h('button.main', null, 'Αποστολή')));
}
function feedbackView() {
  const item = f => { // it stays new until "read" is pressed; the bin asks once more, as on a task
    const path = 'feedback/' + f.id, sure = confirmDelete === path;
    return h('li.card.fbitem', null,
      h('div.head', null, h('b', null, f.by.name, f.fresh && h('span.count', null, 'Νέο')),
        h('button.trash' + (sure ? '.sure' : ''), { type: 'button', title: 'Διαγραφή', 'aria-label': (sure ? 'Σίγουρα διαγραφή: ' : 'Διαγραφή: ') + 'feedback από ' + f.by.name, onclick: () => {
          if (!sure) { confirmDelete = path; return render(); }
          confirmDelete = null; change(path, {}, 'DELETE');
        } }, sure ? 'Σίγουρα;' : binIcon())),
      h('p', null, f.text), h('small.soft', null, time(f.at) + (f.fresh ? '' : ', διαβάστηκε')),
      f.fresh && h('div.bar', null, h('button.good', { type: 'button', 'aria-label': 'Διαβάστηκε: feedback από ' + f.by.name, onclick: e => { e.currentTarget.disabled = true; change(path + '/read', {}); } }, 'Διαβάστηκε')));
  };
  return h('section.narrow', null, h('div', null, h('button.plain.goback.back', { type: 'button', onclick: () => go('profile') }, '‹ Πίσω')), h('h1', null, 'Feedback των χρηστών'), note && err(),
    feedbacks.length ? h('ul.list', null, feedbacks.map(item))
      : h('div.card', null, h('h2', null, 'Δεν υπάρχει feedback ακόμα'), h('p.soft', null, 'Ό,τι γράφουν οι χρήστες στο Προφίλ τους εμφανίζεται εδώ.')));
}

// The copyright line: the last thing on every page, it does not follow the scrolling.
const legal = () => h('footer', null, '© 2026 Panagiotis Samaras, Power Distribution Department. All rights reserved.');
// signing out leaves nothing half-done behind: no unsent report, task, material, project or message, and no open lists or searches
async function forgetAll(id) {
  loaded = localKept = false; told = null; toldOf = ''; notices.replaceChildren();
  unfoldedOf = ''; try { localStorage.removeItem(openKey(id)); } catch {}
  clearTimeout(saving); draft = fixing = null; task = newTask(); material = newMaterial(); plan = null; editing = { id: '' }; edits.clear(); moving = {}; retask = {}; typed = {}; conv = null;
  for (const k in replies) delete replies[k];
  for (const k in answers) delete answers[k];
  phone = null; phoneSaved = false; pass = newPass(); own = newOwn(); naming = null; nameSaved = false; note = welcome = query = ''; filter = 'main'; freshCode = confirmDelete = null;
  allProjects = showDone = false; group = ''; for (const x of [turned, swapping, unfolded]) x.clear();
  feedbacks = []; fb = { id: newId(), text: '', open: false, sent: false }; reports = []; tasks = []; materials = []; projects = []; requests = []; leads = []; techs = []; doers = []; people = []; chats = [];
  try { const s = await store('readwrite'); await new Promise(ok => { const q = s.delete('draft'); q.onsuccess = q.onerror = ok; }); } catch {} // the report kept on the phone, with its photos
}
// ---------- notices inside the open app, and the sound of a finished task ----------
// Everything that has happened, taken from the lists the app already has. What this person has not been told yet shows as a notice.
const opened = Date.now(), toldHere = {}; // toldHere: the demo keeps no data after a reload, so neither what was told
let told = null, toldOf = '', loaded = false; // loaded: the lists are complete, so what is missing from told is really new
function happened() {
  const eng = me.role === 'engineer', out = [], cut = s => s && s.length > 90 ? s.slice(0, 88) + '…' : s || '';
  const add = (key, at, title, text, to, own, ring) => out.push({ key, at, title, text: cut(text), to, own, ring });
  for (const r of reports) {
    const mine = r.by.id === me.id, to = 'r-' + r.number, no = `#${r.number}`, what = [r.panel, r.now].filter(Boolean).join(': ');
    if (mine) add('r' + r.number, r.at, `Η αναφορά ${no} στάλθηκε`, what, to, true);
    else if (eng) add('r' + r.number, r.at, `Νέα αναφορά ${no} από ${r.by.name}`, what, to);
    if (!eng && !mine) continue;
    if (r.assigned?.id === me.id) add(`ra${r.number}.${r.assigned.at}`, r.assigned.at, `Σου ανατέθηκε η αναφορά ${no}`, 'Από ' + r.assigned.by, to, r.assigned.by === me.name);
    for (const x of r.history) {
      const own = x.name === me.name, key = `rh${r.number}.${x.at}`;
      const title = { resolved: `Η αναφορά ${no} λύθηκε`, approved: `Η αναφορά ${no} εγκρίθηκε`, rejected: `Η αναφορά ${no} απορρίφθηκε`, withdrawn: `Η αναφορά ${no} αποσύρθηκε`, pending: `Η αναφορά ${no} άνοιξε ξανά` }[x.status];
      if (title) add(key, x.at, title, x.name + (x.comment ? ': ' + x.comment : ''), to, own);
      else add(key, x.at, `Νέο σχόλιο στην αναφορά ${no}`, `${x.name}: ${x.comment}`, to, own && 'quiet');
    }
  }
  for (const t of tasks) {
    const where = [t.panel, taskName(t)].filter(Boolean).join(': ');
    if (t.done) add(`td${t.id}.${t.done.at}`, t.done.at, 'Η εργασία ολοκληρώθηκε', `${t.done.id === me.id ? '' : t.done.name + ', '}${where}`, 'tasks', t.done.id === me.id, true);
    else if ((t.team || (t.to ? [t.to] : [])).some(x => x.id === me.id)) add('ta' + t.id, t.at, 'Νέα εργασία για σένα', where, 'tasks', t.byId === me.id && 'quiet');
  }
  for (const m of materials) {
    const name = (m.qty ? m.qty + ' x ' : '') + m.name;
    if (eng) add('m' + m.id, m.at, `Λείπει υλικό, από ${m.by.name}`, name, 'materials', m.by.id === me.id && 'quiet');
    for (const x of m.history) {
      const title = { ordered: 'Το υλικό παραγγέλθηκε', replace: 'Το υλικό αντικαθίσταται', arrived: 'Το υλικό ήρθε' }[x.status];
      if (title) add(`mh${m.id}.${x.at}`, x.at, title, name + (x.replacement ? ', με ' + x.replacement : ''), 'materials', x.name === me.name);
    }
  }
  for (const c of chats) if (c.unread > 0 && c.last && c.last.by.id !== me.id) // the one being read now needs no notice
    add(`c${c.id}.${c.last.at}`, c.last.at, (c.unread > 1 ? `${c.unread} νέα μηνύματα από ` : 'Νέο μήνυμα από ') + (c.id === 'all' ? `${c.last.by.name} (${c.name})` : c.name), c.last.text, 'c-' + c.id, inChat() && conv?.id === c.id && 'quiet');
  return out;
}
const toldKey = id => 'told-' + id;
function tellNew() {
  if (!me || me.choose || !loaded) return;
  const all = happened(); let fresh;
  if (toldOf !== me.id || !told) {
    toldOf = me.id; let kept = DEMO ? toldHere[me.id] : null;
    if (!DEMO) try { kept = JSON.parse(localStorage.getItem(toldKey(me.id))); } catch {}
    told = new Set(kept || all.filter(x => !DEMO || x.at < opened).map(x => x.key)); // the first time on a device, older things are not news
  }
  fresh = all.filter(x => !told.has(x.key)).sort((a, b) => b.at - a.at);
  for (const x of fresh) told.add(x.key);
  if (DEMO) toldHere[me.id] = [...told];
  else if (fresh.length || !localKept) { localKept = true; try { localStorage.setItem(toldKey(me.id), JSON.stringify(all.map(x => x.key))); } catch {} }
  let show = fresh.filter(x => x.own !== 'quiet');
  const given = show.filter(x => x.key.startsWith('ta')), where = [...new Set(given.map(x => x.text.split(': ')[0]))]; // tasks given together are told together
  if (given.length > 1) show = [...show.filter(x => !given.includes(x)), { ...given[0], title: `${given.length} νέες εργασίες για σένα`, text: where.length < 4 ? where.join(', ') : where.length + ' πίνακες' }];
  if (!show.length) return;
  if (show.some(x => x.ring)) chime();
  show.sort((a, b) => !!b.ring - !!a.ring); // a finished task is never among the ones only counted
  const few = show.length > 4 ? 3 : 4; // up to four fit; with more, three and how many are left
  if (show.length > few) notice({ title: `Και άλλες ${show.length - few} ειδοποιήσεις`, text: 'Θα τις βρεις στις ενότητες επάνω.' });
  show.slice(0, few).reverse().forEach(notice);
}
let localKept = false;
const notices = h('div.notes', { role: 'status', 'aria-live': 'polite' });
document.body.append(notices);
function notice(x) {
  const shut = () => el.remove();
  const el = h('div.note' + (x.ring ? '.done-note' : ''), null, h('button.notego', { type: 'button', onclick: () => { shut(); if (x.to) go(x.to); } }, h('b', null, x.title), x.text && h('span.clip', null, x.text)),
    h('button.noteshut', { type: 'button', 'aria-label': 'Κλείσιμο ειδοποίησης', onclick: shut }, '×'));
  notices.prepend(el); while (notices.children.length > 4) notices.lastChild.remove();
  let t = setTimeout(shut, 7000); // it waits while a finger, the mouse or the keyboard is on it
  for (const e of ['pointerenter', 'focusin']) el.addEventListener(e, () => clearTimeout(t));
  for (const e of ['pointerleave', 'focusout']) el.addEventListener(e, () => { clearTimeout(t); t = setTimeout(shut, 4000); });
}
// two short rising notes, made here so that no sound file is needed; phones allow sound only after the first touch
let sound = null;
const wake = () => { try { sound ||= new (window.AudioContext || window.webkitAudioContext)(); if (sound.state !== 'running') sound.resume().catch(() => {}); } catch {} };
for (const e of ['pointerup', 'touchend', 'click', 'keydown']) document.addEventListener(e, wake, { capture: true, passive: true });
async function chime() {
  wake(); if (!sound) return;
  try { if (sound.state !== 'running') await Promise.race([sound.resume(), new Promise(ok => setTimeout(ok, 600))]); } catch {}
  if (sound.state !== 'running') return;
  [[659.25, 0], [987.77, .14]].forEach(([hz, after]) => {
    const at = sound.currentTime + .02 + after, o = sound.createOscillator(), g = sound.createGain();
    o.type = 'triangle'; o.frequency.value = hz;
    g.gain.setValueAtTime(.0001, at); g.gain.exponentialRampToValueAtTime(.35, at + .015); g.gain.exponentialRampToValueAtTime(.0001, at + .5);
    o.connect(g).connect(sound.destination); o.start(at); o.stop(at + .55);
  });
}

let lastRoute;
function render(focusId) {
  const route = location.hash.slice(1), caret = focusId && document.getElementById(focusId)?.selectionStart;
  document.body.dataset.view = !me || me.choose ? 'login' : /^(projects|people|p-)/.test(route) ? 'projects' : ['tasks', 'materials'].includes(route) ? route : 'reports'; // the photo behind the page
  if (!me || me.choose || /^(chat$|c-)/.test(route)) closeMini(); // the full page takes over from the small window
  if (!me) { app.replaceChildren(loginView(), legal()); return; }
  if (me.choose) { app.replaceChildren(chooseView(), legal()); return; }
  const eng = me.role === 'engineer', num = /^r-(\d+)$/.exec(route)?.[1], r = num && reports.find(x => x.number === +num);
  const project = route.startsWith('p-') && projects.find(p => p.id === route.slice(2) && !p.deleted);
  const talk = route.startsWith('c-') && chats.find(c => c.id === route.slice(2));
  if (!talk && !miniAt) conv = null;
  let body;
  if (talk) body = h('main.chat', null, chatView(talk));
  else if (route === 'chat' || route.startsWith('c-')) body = h('main', null, chatsView());
  else if (route === 'new' && draft) body = h('main', null, formView());
  else if (route === 'edit' && fixing) body = h('main', null, formView(fixing));
  else if (route === 'tasks') body = h('main', null, tasksView());
  else if (route === 'materials') body = h('main', null, materialsView());
  else if (project) body = h('main', null, projectView(project));
  else if (route === 'projects' || route.startsWith('p-')) body = h('main', null, projectsView());
  else if (route === 'profile') body = h('main', null, profileView());
  else if (route === 'feedback' && me.admin) body = h('main', null, feedbackView());
  else if (route === 'people') body = h('main', null, eng ? peopleView() : colleaguesView());
  else if (r) body = h('main.split', null, listView(r.number), detailView(r));
  else body = h('main', null, listView());
  const tab = (to, text, n) => h('button', { 'aria-current': (to ? route === to || (to === 'projects' && route.startsWith('p-')) : !/^(tasks|materials|people|profile|feedback|projects|chat|p-.*|c-.*)$/.test(route)) && 'page', onclick: () => go(to) }, text + (n ? ` (${n})` : ''));
  const nav = h('nav', { 'aria-label': 'Ενότητες' }, tab('', 'Αναφορές', reports.filter(r => r.status === 'pending' && (eng || r.by.id === me.id)).length), tab('tasks', 'Εργασίες', tasks.filter(t => !t.done).length), tab('materials', 'Υλικά', materials.filter(waits).length), tab('projects', 'Έργα', me.role === 'engineer' && requests.length), chatTab()); // the last header button, sign out, is red: .out
  app.replaceChildren(h('header', null, h('b', null, h('button.tohome', { type: 'button', title: 'Στις αναφορές', onclick: () => go('') }, h('img', { src: 'app-192.png', alt: '', width: 48, height: 48 }), 'SABO Panel Reports System')), peopleButton(),
    h('button', { onclick: () => go('profile') }, 'Προφίλ' + (freshFeedback() ? ` (${freshFeedback()})` : '')),
    h('button.out', { onclick: async () => { try { const out = await api('logout', {}); const id = me.id; keepCred(out?.kept); me = null; await forgetAll(id); auth = 'login'; history.replaceState(null, '', location.pathname); } catch (e) { note = e.message; } render(); } }, 'Έξοδος')), nav, body, legal(), ...(!talk && route !== 'chat' ? [bubble()] : []));
  if (route !== lastRoute) { scrollTo(0, 0); lastRoute = route; }
  if (talk) { const ul = document.getElementById('msgs'); ul.scrollTop = ul.scrollHeight; } // the newest message, while the top bar stays where it is
  tellNew();
  if (focusId) { const el = document.getElementById(focusId); el?.focus(); if (caret != null && el?.type !== 'radio') try { el.setSelectionRange(caret, caret); } catch {} }
}
document.addEventListener('touchstart', () => {}, { passive: true }); // lets iPhones show a button being pressed
addEventListener('hashchange', () => { note = ''; editing.saved = false; confirmDelete = null; showDone = false; phone = null; phoneSaved = false; pass = newPass(); own = newOwn(); naming = null; nameSaved = false; fb.sent = false; if (location.hash !== '#people') freshCode = null; else if (me) loadPeople(); if (me && location.hash !== '#new') refresh(); render(); });

async function refresh() {
  if (!me || me.choose || document.hidden) return;
  try {
    const all = () => JSON.stringify([reports, tasks, materials, projects, leads, chats, requests, feedbacks.map(f => [f.id, f.fresh]), people.filter(u => u.pending).map(u => u.id)]), was = all();
    if (!busy) await loadLists();
    reports = await api('reports'); loaded = true;
    tellNew();
    if (all() === was) return;
    showUnread(); showWaiting();
    if (location.hash.startsWith('#c-') && conv) return; // an open conversation updates itself
    if (/^#(tasks|materials|projects|p-|chat$)/.test(location.hash) && document.activeElement?.matches('input:not([type=checkbox]),textarea,select')) return; // not while typing
    const typing = document.getElementById('comment')?.value || document.getElementById('assign-to')?.value || ['new', 'edit', 'profile'].includes(location.hash.slice(1));
    if (!typing) render(document.activeElement?.id === 'q' ? 'q' : undefined);
  } catch {}
}
async function start() {
  loaded = false;
  try { me = await api('me'); note = ''; }
  catch (e) { if (e.status !== 401) { app.replaceChildren(h('main', null, h('div.narrow', null, h('h1', null, 'SABO Panel Reports System'), h('p', null, e.message), h('button.main', { onclick: start }, 'Δοκίμασε ξανά'))), legal()); return; } me = null; }
  if (!me) { try { const s = await api('setup'); needSetup = s.setup; if (!DEMO) { trial = !!s.trial; test = !!s.test; } if (needSetup) auth = 'signup'; else if (!cred.name && !cred.password) keepCred(s.kept); } catch {} }
  if (me && !DEMO) { trial = !!me.trial; test = !!me.test; }
  if (me && !me.choose) { draft ||= await loadDraft(); try { reports = await api('reports'); await loadLists(); loaded = true; } catch (e) { note = e.message; } if (location.hash === '#people') loadPeople(); checkPush().then(() => { if (pushOn && !location.hash) render(); }).catch(() => {}); }
  render();
}
if (!DEMO && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
  navigator.serviceWorker.addEventListener('message', e => { if (typeof e.data?.go === 'string') { refresh().then(() => go(e.data.go)); } });
}
for (const t of ['dragover', 'drop']) addEventListener(t, e => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); }); // a file dropped beside the box must not replace the app
setInterval(refresh, 20000);
document.addEventListener('visibilitychange', refresh);
start();
}
