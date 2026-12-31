'use strict';
/* Panel changes: technicians report changes and problems, engineers approve or reject.
   Reports and photos are plain files in the data folder (OneDrive if this PC has it).
   Sign-ins and notification keys stay in ./private and are never put in OneDrive. */
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const webpush = require('web-push'), { panelsOf } = require('./pdf.js');

// ---------- settings ----------
const settings = {};
try {
  for (const line of fs.readFileSync(path.join(__dirname, 'settings.txt'), 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const m = /^\s*([a-z_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m) settings[m[1]] = m[2];
  }
} catch {}
const expand = s => s.replace(/%([^%]+)%/g, (all, n) => process.env[n] || all);
const oneDrive = process.env.OneDriveCommercial || process.env.OneDrive;
// --trial, for the developer: sign-in without a password, for this PC only and with its own data, never the real reports
const TRIAL = process.argv.includes('--trial'), trialDir = path.join(__dirname, 'trial');
if (TRIAL) fs.mkdirSync(trialDir, { recursive: true });
// buttons that let anyone in the real app without a password, as one of the three test accounts: by themselves only in GitHub Codespaces, elsewhere only with test_buttons = yes in settings.txt
const TEST = !TRIAL && (settings.test_buttons ? /^(yes|ναι)$/i.test(settings.test_buttons) : process.env.CODESPACES === 'true');
const DATA = path.resolve(expand(process.env.DATA_FOLDER || (TRIAL ? path.join(trialDir, 'data') : settings.data_folder) ||
  (oneDrive ? path.join(oneDrive, 'SABO Panel Reports System') : path.join(__dirname, 'data'))));
const PRIVATE = path.resolve(process.env.PRIVATE_FOLDER || (TRIAL ? path.join(trialDir, 'private') : path.join(__dirname, 'private')));
const PORT = Number(process.env.PORT || Number(settings.port || 3000) + (TRIAL ? 1 : 0));
const HOST = TRIAL ? '127.0.0.1' : process.env.HOST || (process.env.PORT ? '0.0.0.0' : '127.0.0.1');
const CONTACT = process.env.CONTACT_EMAIL || settings.contact_email || '';

if (!fs.existsSync(path.dirname(DATA))) {
  console.error('\nThe folder does not exist: ' + path.dirname(DATA) + '\nCorrect data_folder in settings.txt and start again.\n');
  process.exit(1);
}
fs.mkdirSync(DATA, { recursive: true });
fs.mkdirSync(PRIVATE, { recursive: true });

// ---------- files ----------
const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function save(file, content) { // write beside, then swap; OneDrive can hold a file for a moment
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, content);
  for (let i = 0; ; i++) {
    try { return fs.renameSync(tmp, file); }
    catch (e) { if (i >= 8 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e; sleep(60); }
  }
}
function loadPrivate(name, empty) {
  const f = path.join(PRIVATE, name);
  return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : empty;
}
const savePrivate = (name, v) => save(path.join(PRIVATE, name), JSON.stringify(v, null, 1));

let users = loadPrivate('users.json', []);       // {id,name,role,code?:{hash,until}}
if (TRIAL && !users.length) savePrivate('users.json', users = [['Μελετητής Δοκιμής', 'engineer'], ['Δεύτερος Μελετητής', 'engineer'], ['Τεχνικός Δοκιμής', 'technician']].map(([name, role]) => ({ id: crypto.randomUUID(), name, role })));
if (TRIAL && !users.some(u => u.role === 'quality')) savePrivate('users.json', users = [...users, { id: crypto.randomUUID(), name: 'Ποιοτικός Έλεγχος Δοκιμής', role: 'quality' }]);
// quality control engineers are treated exactly as technicians everywhere: ask for 'engineer' or not, never for 'technician'
const ROLES = { technician: 'τεχνικός', quality: 'μηχανικός ελέγχου ποιότητας', engineer: 'μελετητής' };
for (const u of users) delete u.ask; // the personal question, replaced by the PIN
const goodRole = v => typeof v === 'string' && Object.hasOwn(ROLES, v) ? v : 'technician';
let sessions = loadPrivate('sessions.json', []); // {hash,userId,at}
// the test accounts have tester: true; they have no password, never become the admin and change no other account
const TESTERS = { technician: 'Τεχνικός Beta', quality: 'Ποιοτικός Έλεγχος Beta', engineer: 'Μελετητής Beta' };
if (!TEST && sessions.some(s => users.find(u => u.id === s.userId)?.tester)) savePrivate('sessions.json', sessions = sessions.filter(s => !users.find(u => u.id === s.userId)?.tester)); // switched off: they are signed out too
// a device that signed in with the password may sign the same person in again after signing out, without the password being stored on it
const KEEP = 400 * 864e5; // renewed at every sign-in and sign-out; browsers keep a cookie no longer than this
let kept = loadPrivate('kept.json', []); // {hash,userId,at}, at: when the password was last typed
let subs = loadPrivate('subscriptions.json', []); // {userId,session,sub}
// the chat, kept in ./private because the OneDrive folder may be shared
let chat = loadPrivate('chat.json', { last: 0, rooms: {}, read: {} }); // rooms: {key:[{n,id,by:{id,name},text,photos?,at,gone?}]}, read: {userId:{key:n}}, cleared: {userId:{key:n}}; gone: when its sender deleted it
const saveChat = next => { savePrivate('chat.json', next); chat = next; };
const CHAT_PICS = path.join(PRIVATE, 'chat-photos'), chatPic = (n, i) => path.join(CHAT_PICS, `${n}-${i}.jpg`); // n: the number of the message
fs.mkdirSync(CHAT_PICS, { recursive: true });
const says = m => m.text || (m.photos > 1 ? m.photos + ' φωτογραφίες' : 'Φωτογραφία'); // in the list and the notification
const roomKey = (me, other) => other === 'all' ? 'all' : [me, other].sort().join('~');
let keys = loadPrivate('push-keys.json', null);
if (!keys) savePrivate('push-keys.json', keys = webpush.generateVAPIDKeys());
webpush.setVapidDetails(CONTACT.includes('@') ? 'mailto:' + CONTACT : 'mailto:panel-changes@example.com', keys.publicKey, keys.privateKey);

// a report only informs the engineer, unless there is a problem to solve together or the technician stopped and asks for approval;
// a change with a problem chosen too is an open problem when it asks for approval, otherwise it only informs
function asksApproval(r) { return r.stage === 'stopped' && r.kind !== 'problem' && r.kind !== 'request' && (!r.reason || ['approved', 'rejected'].includes(r.status)); }
function needsHelp(r) { return r.kind === 'problem' || r.kind === 'request' || r.stage === 'stopped'; }
const TRASH = 'Διαγραμμένες'; // deleted reports are moved here with their photos, so a slip can be put right
const reports = new Map();
let lastNumber = loadPrivate('last-number.json', { n: 0 }).n; // a number is not given again when a folder is deleted
// Reports are in project / panel / Change_panel_date. Early ones are directly in the data folder.
try { // the name this folder had at first
  const old = path.join(DATA, 'Διαγραμμένες αναφορές');
  if (fs.existsSync(old) && !fs.existsSync(path.join(DATA, TRASH))) fs.renameSync(old, path.join(DATA, TRASH));
} catch (e) { console.error('Folder of deleted reports not renamed: ' + e.message); }
(function find(dir, depth) {
  const f = path.join(DATA, dir, 'report.json');
  if (dir && fs.existsSync(f)) {
    try {
      const r = JSON.parse(fs.readFileSync(f, 'utf8'));
      if (!Number.isInteger(r.number)) throw new Error('no report number');
      if (reports.has(r.number)) throw new Error('report ' + r.number + ' is also in ' + reports.get(r.number).dir + ', this copy is left out');
      if (r.status === 'pending' && !r.reason && !needsHelp(r)) r.status = 'info'; // from when every report waited for approval; those with a problem stay open until solved
      delete r.deleted; // put back by hand
      r.dir = dir; reports.set(r.number, r); lastNumber = Math.max(lastNumber, r.number);
    } catch (e) { console.error('Could not read ' + f + ': ' + e.message); }
  } else if (depth < 3) for (const x of fs.readdirSync(path.join(DATA, dir), { withFileTypes: true })) if (x.isDirectory() && (dir || x.name !== TRASH)) find(path.join(dir, x.name), depth + 1);
})('', 0);
// what everyone did, one line each, in one text file per month beside the reports; chats and sign-ins are never written here
const HISTORY = 'Ιστορικό', FEEDBACK = 'Feedback';
function log(user, what, x, text) { // x: what it is about, with its project and panel
  const at = Date.now(), [y, m] = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Athens', year: 'numeric', month: '2-digit' }).format(at).split('-'), file = path.join(DATA, HISTORY, y + '-' + m + '.txt');
  const project = x && (x.projectId && projects.find(p => p.id === x.projectId)?.name || x.project), said = String(text || '').replace(/\s+/g, ' ').trim();
  const line = when(at) + '  ' + user.name + ': ' + what + (project || x?.panel ? ' (' + [project, x.panel && panelName(x)].filter(Boolean).join(', ') + ')' : '') + (said ? ': ' + said : '') + '\r\n';
  for (let i = 0; ; i++) {
    try { fs.mkdirSync(path.dirname(file), { recursive: true }); return fs.appendFileSync(file, (fs.existsSync(file) ? '' : '\uFEFF') + line); }
    catch (e) { if (i >= 8 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) return console.error('History not saved: ' + e.message + '\n' + line); sleep(60); } // the work itself is saved
  }
}

// a name as Windows and OneDrive accept it
function folderName(text, max, empty) {
  const s = text.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').replace(/\s+/g, ' ').replace(/^[ .~]+/, '').slice(0, max).replace(/[ .]+$/, '');
  return !s ? empty : /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s) ? '_' + s : s;
}
function reportFolder(r, day) {
  const panel = folderName(r.panel, 40, 'Χωρίς πίνακα'), project = folderName(r.project, 50, 'Χωρίς έργο'), parent = path.join([TRASH, HISTORY, FEEDBACK].some(x => nameKey(x) === nameKey(project)) ? project + '_' : project, panel);
  const [d, m, y] = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Athens', day: '2-digit', month: '2-digit', year: 'numeric' }).format(day).split('/');
  const name = (r.kind === 'problem' ? 'Problem_' : 'Change_') + panel + '_' + d + m + y;
  fs.mkdirSync(path.join(DATA, parent), { recursive: true });
  for (let i = 1; ; i++) { // a second report for the same panel on the same day gets _2
    const dir = path.join(parent, i > 1 ? name + '_' + i : name);
    try { fs.mkdirSync(path.join(DATA, dir)); return dir; } catch (e) { if (e.code !== 'EEXIST' || i > 999) throw e; }
  }
}

// checklist and missing materials: one file each, beside the reports
function loadList(name) {
  const f = path.join(DATA, name);
  if (!fs.existsSync(f)) return [];
  try { const v = JSON.parse(fs.readFileSync(f, 'utf8')); if (Array.isArray(v)) return v; throw new Error('not a list'); }
  catch (e) { console.error('\nCould not read ' + f + ': ' + e.message + '\nRestore an older version of this file from OneDrive and start again.\n'); process.exit(1); }
}
const saveList = (name, v) => save(path.join(DATA, name), JSON.stringify(v, null, 1));
let tasks = loadList('checklist.json');       // {id,panel,cat?,text,by,at,done?:{name,at}}
// the general categories of a task, by the key saved with it; the same list, in order, is in public/app.js (CATS)
const TASK_CATS = { general: 'Γενική εργασία', draw: 'Έκδοση σχεδίων τελευταίας έκδοσης', order: 'Παραγγελία υλικών', mech: 'Μηχανολογική συναρμολόγηση', wire: 'Καλωδίωση πίνακα', mark: 'Σήμανση σε υλικά, καλώδια, μετώπες, ετικέτα CE',
  pending: 'Εκκρεμότητες πίνακα (εργασία, υλικά κ.λπ.)', clean: 'Καθαρισμός πίνακα', test: 'Ποιοτικός έλεγχος, δοκιμές και πιστοποιητικά έγγραφα', asmade: 'Ενημέρωση σχεδίων με τις αλλαγές που έγιναν', print: 'Εκτύπωση σχεδίων', ship: 'Συσκευασία και έγγραφα παράδοσης', other: '' };
const taskName = t => [Object.hasOwn(TASK_CATS, t.cat || '') && TASK_CATS[t.cat], t.text].filter(Boolean).join(': ');
let materials = loadList('materials.json');   // {id,name,qty,panel,by,at,status,replacement,history}
let projects = loadList('projects.json')      // earlier projects had one engineer, in lead
  .map(({ lead, ...p }) => ({ ...p, leads: p.leads || [lead] })); // {id,name,panels:[code],details:[{code,title,order}],leads:[{id,name}],techs:[{id,name,at}],at,done?}
let requests = loadList('project-requests.json'); // projects a technician did not find: {id,name,panels:[code],from:[{id,name}],reports:[number],at}
// the problems a report can choose from; "other" is not in the list, the app always adds it
let reasons = fs.existsSync(path.join(DATA, 'reasons.json')) ? loadList('reasons.json') : ['Λάθος επιλογή υλικού', 'Λάθος στο ηλεκτρολογικό σχέδιο', 'Δεν χωράει', 'Δεν υπάρχει στην αποθήκη'];
const isAdmin = u => u.id === users.find(x => x.role === 'engineer' && !x.pending && !x.tester)?.id; // the oldest engineer account, the one made with the setup code
const saveRequests = next => { saveList('project-requests.json', next); requests = next; };
// a panel is kept by its code; its name and technical order are looked up in the project, so they can be filled in later
function panelName(x) {
  const d = x.projectId && projects.find(p => p.id === x.projectId)?.details?.find(y => y.code === x.panel);
  return [x.panel, d?.title, d?.order].filter(Boolean).join(' / ');
}
const saveProject = (p, next) => { const all = projects.map(x => x === p ? next : x); saveList('projects.json', all); projects = all; };
// where a report, task or material belongs: a running project and one of its panels, or free text
function place(b, panelNeeded) {
  const id = str(b.projectId, 40), panel = str(b.panel, 80);
  if (!id) return { project: str(b.project, 80), panel };
  const p = projects.find(x => x.id === id);
  if (!p || p.done || (panel && p.panels.length && !p.panels.includes(panel)) || (panelNeeded && !panel)) throw new Stop(400, 'Διάλεξε ξανά έργο και πίνακα');
  return { projectId: p.id, project: p.name, panel };
}
// a technician or quality control engineer who works on a project is listed there by himself
function present(user, projectId) {
  const p = projectId && projects.find(x => x.id === projectId);
  if (!p || user.role === 'engineer' || p.techs.some(t => t.id === user.id)) return;
  try { saveProject(p, { ...p, techs: [...p.techs, { id: user.id, name: user.name, at: Date.now() }] }); }
  catch (e) { console.error('Technician not added to project: ' + e.message); } // the work itself is saved
}
// a report for a project that is not in the list also asks the engineers to open it; true: the first one to ask
function askProject(user, r) {
  const q = requests.find(x => nameKey(x.name) === nameKey(r.project)), add = (list, v, same) => list.some(same) ? list : [...list, v];
  const next = { ...(q || { id: crypto.randomBytes(16).toString('hex'), name: r.project, panels: [], from: [], reports: [], at: Date.now() }) };
  next.panels = add(next.panels, r.panel, y => nameKey(y) === nameKey(r.panel)); next.from = add(next.from, { id: user.id, name: user.name }, y => y.id === user.id); next.reports = [...next.reports, r.number];
  try { saveRequests(q ? requests.map(x => x === q ? next : x) : [next, ...requests]); return !q; }
  catch (e) { console.error('Request for a project not saved: ' + e.message); return false; } // the report itself is saved
}
// a corrected report leaves the request it was sent with; the rest of the request stays
function leaveRequest(r) {
  if (!requests.some(q => q.reports.includes(r.number))) return;
  const next = requests.flatMap(q => {
    if (!q.reports.includes(r.number)) return [q];
    const left = q.reports.filter(n => n !== r.number).map(n => reports.get(n)).filter(Boolean), seen = new Set();
    const from = q.from.filter(y => y.id !== r.by.id || left.some(x => x.by.id === y.id));
    return left.length && from.length ? [{ ...q, from, reports: left.map(x => x.number), panels: left.map(x => x.panel).filter(x => !seen.has(nameKey(x)) && seen.add(nameKey(x))) }] : [];
  });
  try { saveRequests(next); } catch (e) { console.error('Request for a project not changed: ' + e.message); } // the report itself is saved
}
// the project was opened: the reports sent for it move into it, and those who asked are told
function answerRequests(p, id, by) {
  const mine = requests.filter(x => x.id === id || nameKey(x.name) === nameKey(p.name));
  if (!mine.length) return;
  for (const n of mine.flatMap(x => x.reports)) {
    const r = reports.get(n); if (!r || r.projectId) continue;
    const code = nameKey(r.panel.replace(/\s*\([^()]*\)\s*$/, '')), panel = p.panels.includes(r.panel) ? r.panel : p.panels.find(y => nameKey(y) === code) || r.panel; // typed as code (name)
    const next = { ...r, projectId: p.id, project: p.name, panel };
    try { saveReport(next); reports.set(n, next); } catch (e) { console.error('Report ' + n + ' not moved to the project: ' + e.message); continue; }
    const u = users.find(y => y.id === r.by.id); if (u) present(u, p.id);
  }
  saveRequests(requests.filter(x => !mine.includes(x)));
  log(by, 'Άνοιξε το έργο που ζητήθηκε με αναφορά', { project: p.name });
  notify([...new Set(mine.flatMap(x => x.from.map(y => y.id)))].filter(y => y !== by.id), { title: 'Άνοιξε το έργο: ' + p.name, body: 'Το ζήτησες με αναφορά. Τώρα υπάρχει στη λίστα.', to: 'p-' + p.id });
}
// a person's new name on everything already saved; where there is an id it decides, elsewhere the old name
function renamePerson(user, was, name) {
  const swap = (x, top) => { // true: something changed; top: a project, a request or a material, whose own name is not a person's
    let changed = false;
    for (const [k, v] of Object.entries(x)) {
      if (v && typeof v === 'object') changed = swap(v) || changed;
      else if (typeof v === 'string' && ['name', 'by', 'to', 'from'].includes(k) && !(top && k === 'name') && !(k === 'from' && x.what === 'edit')) { // edit: from is the earlier text
        const id = k === 'name' ? x.id : k === 'by' ? x.byId : undefined;
        const now = id ? (id === user.id ? name : v) : v.split(', ').map(y => y === was ? name : y).join(', ');
        if (now !== v) { x[k] = now; changed = true; }
      }
    }
    return changed;
  };
  const renewed = list => { const next = structuredClone(list); return next.map(x => swap(x, true)).some(Boolean) ? next : null; };
  let next;
  for (const r of [...reports.values()]) if (next = renewed([r])) { saveReport(next[0]); reports.set(r.number, next[0]); }
  if (next = renewed(tasks)) { saveList('checklist.json', next); tasks = next; }
  if (next = renewed(materials)) { saveList('materials.json', next); materials = next; }
  if (next = renewed(projects)) { saveList('projects.json', next); projects = next; }
  if (next = renewed(requests)) saveRequests(next);
  if (next = renewed(feedback)) { savePrivate('feedback.json', next); feedback = next; }
  const rooms = structuredClone(chat.rooms);
  if (Object.values(rooms).flat().map(m => swap(m, true)).some(Boolean)) saveChat({ ...chat, rooms });
}
// engineers see all reports, the others their own and those of the projects they work on
const crewOf = t => t.team || (t.to ? [t.to] : []); // the technicians of a task: team when there are several, otherwise the one in to
const seesReport = (user, r) => user.role === 'engineer' || r.by.id === user.id || (!!r.projectId
  && (!!projects.find(p => p.id === r.projectId)?.techs.some(t => t.id === user.id) || tasks.some(t => t.projectId === r.projectId && crewOf(t).some(x => x.id === user.id))));
const MATERIAL = { open: 'Λείπει', replace: 'Αντικατάσταση', order: 'Για παραγγελία', ordered: 'Παραγγέλθηκε', arrived: 'Ήρθε' };

const KIND = { change: 'Αλλαγή', problem: 'Πρόβλημα', request: 'Αίτημα' };
const SUB = {
  change: { device: 'Αλλαγή Υλικού', wiring: 'Αλλαγή Καλωδίωσης', layout: 'Αλλαγή Διάταξης Πίνακα', other: 'Άλλη Αλλαγή' },
  request: { material: 'Παραγγελία Υλικού', labels: 'Ταμπελάκια', ask: 'Άλλο Αίτημα' } };
const kindName = r => SUB[r.kind]?.[r.sub] || KIND[r.kind] || SUB.change[r.kind]; // early reports have the kind of change itself as their category
const whatName = r => r.kind === 'problem' ? 'Περιγραφή' : r.kind !== 'request' ? 'Αλλαγή' : r.sub === 'material' ? 'Υλικό' : 'Αίτημα';
const STATUS = { info: 'Ενημέρωση', pending: 'Ανοιχτό πρόβλημα', resolved: 'Λύθηκε', withdrawn: 'Αποσύρθηκε', approved: 'Εγκρίθηκε', rejected: 'Απορρίφθηκε' };
// no longer asked in the form, reports from before still have it
const STAGE = { wait: 'Περιμένει απάντηση', done: 'Έγινε ήδη', stopped: 'Η δουλειά σταμάτησε' };
const when = t => new Date(t).toLocaleString('el-GR', { timeZone: 'Europe/Athens', dateStyle: 'short', timeStyle: 'short' });

function saveReport(r) {
  const { dir, ...clean } = r;
  save(path.join(DATA, dir, 'report.json'), JSON.stringify(clean, null, 1));
  const row = (a, b) => b ? a + ': ' + b : null;
  const text = ['ΑΝΑΦΟΡΑ ' + r.number, row('Κατάσταση', r.status === 'pending' && asksApproval(r) ? 'Θέλει έγκριση' : STATUS[r.status]), '', row('Είδος', kindName(r)), row('Έργο', r.project),
    row('Πίνακας', panelName(r)), row('Στοιχείο', r.tag), row('Στο σχέδιο', r.was), row(whatName(r), r.now),
    row('Πρόβλημα που υπήρξε', r.reason), row('Περιγραφή αλλαγής', r.why), row('Στάδιο', STAGE[r.stage]), row('Τεχνικός', r.by.name), row('Ανατέθηκε σε', r.assigned?.name), row('Ημερομηνία', when(r.at)),
    row('Φωτογραφίες', String(r.photos)), row('Διαγράφηκε από', r.deleted && r.deleted.name + ', ' + when(r.deleted.at)), '', ...r.history.map(h => when(h.at) + '  ' + h.name + ': ' + (h.status ? (h.status === 'pending' ? (asksApproval(r) ? 'Άνοιξε ξανά' : 'Δεν λύθηκε, άνοιξε ξανά') : STATUS[h.status]) + (h.comment ? ' (' + h.comment + ')' : '') : h.comment))];
  try { save(path.join(DATA, dir, 'anafora.txt'), '\uFEFF' + text.filter(x => x !== null).join('\r\n')); }
  catch (e) { console.error('Text copy not saved: ' + e.message); } // report.json is the record
}

// what was typed in the form, for a new report and for a corrected one
function goodReport(b, engineer) {
  const r = { kind: str(b.kind, 20), sub: str(b.sub, 20), ...place(b, true), tag: str(b.tag, 80), was: str(b.was, 500),
    now: str(b.now, 2000), why: str(b.why, 1000), reason: str(b.reason, 100), stage: str(b.stage, 20) };
  if (Object.hasOwn(SUB.change, r.kind)) { r.sub = r.kind; r.kind = 'change'; } // a phone that has not updated yet
  if (!Object.hasOwn(KIND, r.kind) || (r.stage && !Object.hasOwn(STAGE, r.stage)) || (r.sub && !Object.hasOwn(SUB[r.kind] || {}, r.sub))) throw new Stop(400, 'Λάθος δεδομένα');
  if (r.sub === 'labels' && !r.now) r.now = SUB.request.labels; // the details are optional
  if (!r.panel || !r.now) throw new Stop(400, 'Συμπλήρωσε πίνακα και περιγραφή');
  const known = !engineer && !r.projectId && r.project && projects.find(x => !x.done && nameKey(x.name) === nameKey(r.project)); // typed, but it does run
  if (known) Object.assign(r, { projectId: known.id, project: known.name });
  return r;
}

function trashReport(r, name) {
  fs.mkdirSync(path.join(DATA, TRASH), { recursive: true });
  const base = r.number + '_' + path.basename(r.dir);
  let dir = path.join(TRASH, base);
  for (let i = 2; fs.existsSync(path.join(DATA, dir)); i++) dir = path.join(TRASH, base + '_' + i);
  for (let i = 0; ; i++) { // OneDrive can hold a folder for a moment
    try { fs.renameSync(path.join(DATA, r.dir), path.join(DATA, dir)); break; }
    catch (e) { if (!['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e; if (i >= 8) throw new Stop(503, 'Ο φάκελος χρησιμοποιείται αυτή τη στιγμή. Δοκίμασε ξανά.'); sleep(60); }
  }
  reports.delete(r.number);
  const at = Date.now(), list = path.join(DATA, TRASH, TRASH + '.txt'), said = r.now.replace(/\s+/g, ' ').slice(0, 100);
  const line = when(at) + '  ' + ['Αναφορά ' + r.number, r.project, panelName(r), 'από ' + r.by.name, 'διαγράφηκε από ' + name].filter(Boolean).join(', ') + ': ' + said + '\r\n';
  try { saveReport({ ...r, dir, deleted: { name, at } }); } catch (e) { console.error('Who deleted report ' + r.number + ' not saved: ' + e.message); }
  try { fs.appendFileSync(list, (fs.existsSync(list) ? '' : '\uFEFF') + line); } catch (e) { console.error('List of deleted reports not saved: ' + e.message + '\n' + line); }
  for (let up = path.dirname(r.dir); up !== '.'; up = path.dirname(up)) try { fs.rmdirSync(path.join(DATA, up)); } catch { break; } // only folders left empty
}

// ---------- sign-in ----------
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32, no 0 O 1 I
function newCode(user) {
  const c = [...crypto.randomBytes(8)].map(b => LETTERS[b & 31]).join('');
  user.code = { hash: sha(c), until: Date.now() + 7 * 864e5 };
  savePrivate('users.json', users);
  return c.slice(0, 4) + '-' + c.slice(4);
}
// People sign in with their full name; accents, capitals and extra spaces don't matter.
const nameKey = s => s.normalize('NFD').replace(/\p{M}/gu, '').toLocaleUpperCase('el').replace(/\s+/g, ' ').trim();
const byName = name => users.find(u => nameKey(u.name) === nameKey(name));
const scrypt = (password, salt) => new Promise((ok, no) => crypto.scrypt(password.normalize('NFC'), salt, 32, (e, k) => e ? no(e) : ok(k)));
async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  return { salt: salt.toString('hex'), hash: (await scrypt(password, salt)).toString('hex') };
}
const NOBODY = { salt: '00'.repeat(16), hash: '00'.repeat(32) };
async function rightPassword(password, stored) { // unknown names take as long as known ones
  const s = stored || NOBODY, k = await scrypt(password, Buffer.from(s.salt, 'hex'));
  return crypto.timingSafeEqual(k, Buffer.from(s.hash, 'hex')) && !!stored;
}
const goodPassword = v => {
  if (typeof v !== 'string' || v.length < 8) throw new Stop(400, 'Ο κωδικός θέλει τουλάχιστον 8 χαρακτήρες');
  if (v.length > 200) throw new Stop(400, 'Ο κωδικός είναι πολύ μεγάλος');
  return v;
};
// profile photos are in the data folder: Users / full name.jpg
const FACES = path.join(DATA, 'Users');
const faceFile = u => path.join(FACES, u.faceFile);
function saveFace(u, data) {
  fs.mkdirSync(FACES, { recursive: true });
  if (!u.faceFile) { // never over another person's photo or a file someone else put there
    const name = folderName(u.name, 60, 'Χωρίς όνομα'), taken = f => fs.existsSync(path.join(FACES, f)) || users.some(x => x.faceFile?.toLowerCase() === f.toLowerCase());
    let f = name + '.jpg';
    for (let i = 2; taken(f); i++) f = name + '_' + i + '.jpg';
    u.faceFile = f;
  }
  save(faceFile(u), data);
}
function removeFace(u) { if (u.faceFile) fs.rmSync(faceFile(u), { force: true }); delete u.faceFile; delete u.face; }
for (const u of users) { // photos from an earlier version were beside the sign-ins
  const old = path.join(PRIVATE, 'faces', u.id + '.jpg');
  if (!u.face || u.faceFile || !fs.existsSync(old)) continue;
  try { saveFace(u, fs.readFileSync(old)); savePrivate('users.json', users); fs.rmSync(old, { force: true }); }
  catch (e) { console.error('Profile photo not moved: ' + e.message); }
}
// the PIN for a forgotten password, stored like a password; after a few wrong tries only an engineer's temporary password helps
const MAX_WRONG = 5;
async function goodPin(v) {
  if (typeof v !== 'string' || !/^\d{4}$/.test(v)) throw new Stop(400, 'Το PIN θέλει 4 αριθμούς');
  if (/^(\d)\1{3}$/.test(v) || v === '1234' || v === '4321') throw new Stop(400, 'Το PIN είναι πολύ εύκολο. Διάλεξε άλλους 4 αριθμούς.');
  return { ...await hashPassword(v), wrong: 0 };
}
const goodPhone = v => {
  const phone = str(v, 40).replace(/\s+/g, ' '), digits = phone.replace(/\D/g, '').length;
  if (phone && (!/^\+?[\d ().-]+$/.test(phone) || digits < 8 || digits > 15)) throw new Stop(400, 'Γράψε ένα σωστό τηλέφωνο, π.χ. 69XXXXXXXX');
  return phone;
};
let attempts = []; // {key, at}, wrong sign-ins of the last 10 minutes
let setupCode = null; // printed at the first start, makes the first account an engineer

const PUSH_HOSTS = /^(fcm\.googleapis\.com|([a-z0-9-]+\.)*push\.apple\.com|([a-z0-9-]+\.)*push\.services\.mozilla\.com|([a-z0-9-]+\.)*notify\.windows\.com)$/;
async function notify(userIds, message) {
  const targets = subs.filter(s => userIds.includes(s.userId));
  let sent = 0;
  await Promise.all(targets.map(async s => {
    try { await webpush.sendNotification(s.sub, JSON.stringify(message), { TTL: 86400, urgency: 'high', timeout: 15000 }); sent++; }
    catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) { subs = subs.filter(x => x !== s); savePrivate('subscriptions.json', subs); }
      else console.error('Notification failed: ' + (e.statusCode || '') + ' ' + (e.body || e.message));
    }
  }));
  return sent;
}
// what people want improved: one text file each in the data folder, and the list the admin reads in the app in ./private
let feedback = loadPrivate('feedback.json', []); // {id,text,by:{id,name},at,read:[admin id]}, newest first
function feedbackFile(f) {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Athens', year: 'numeric', month: '2-digit', day: '2-digit' }).format(f.at), base = day + '_' + folderName(f.by.name, 60, 'Χρήστης');
  const text = '\uFEFF' + ['FEEDBACK', 'Από: ' + f.by.name + ', ' + ROLES[f.by.role], 'Ημερομηνία: ' + when(f.at), '', f.text.replace(/\r?\n/g, '\r\n'), ''].join('\r\n');
  fs.mkdirSync(path.join(DATA, FEEDBACK), { recursive: true });
  for (let i = 1; ; i++) { // a second one by the same person on the same day gets _2
    try { return fs.writeFileSync(path.join(DATA, FEEDBACK, base + (i > 1 ? '_' + i : '') + '.txt'), text, { flag: 'wx' }); } catch (e) { if (e.code !== 'EEXIST' || i > 999) throw e; }
  }
}
const engineers = () => users.filter(u => u.role === 'engineer' && !u.pending).map(u => u.id);
// who hears about something new: the project's engineers; everyone when there is no project or they have all left
function responsible(projectId) {
  const all = engineers(), leads = ((projectId && projects.find(p => p.id === projectId)?.leads) || []).map(u => u.id).filter(id => all.includes(id));
  return leads.length ? leads : all;
}

// ---------- http ----------
class Stop extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const readBody = (req, max) => new Promise((ok, no) => {
  const parts = []; let n = 0;
  req.on('data', c => { n += c.length; if (n > max) { no(new Stop(413, 'Πολύ μεγάλες φωτογραφίες')); req.pause(); } else parts.push(c); });
  req.on('end', () => { try { const v = JSON.parse(Buffer.concat(parts).toString('utf8') || '{}'); if (!v || typeof v !== 'object') throw 0; ok(v); } catch { no(new Stop(400, 'Λάθος δεδομένα')); } });
  req.on('error', no);
});
const str = (v, max) => typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim().slice(0, max) : '';
const jpegs = list => { // the photos of a report or a message
  const photos = (Array.isArray(list) ? list : []).map(x => Buffer.from(String(x).replace(/^data:image\/jpeg;base64,/, ''), 'base64'));
  if (photos.length > 10) throw new Stop(400, 'Έως 10 φωτογραφίες');
  if (photos.some(x => x.length < 100 || x[0] !== 0xff || x[1] !== 0xd8 || x[2] !== 0xff)) throw new Stop(400, 'Μια φωτογραφία δεν διαβάζεται');
  return photos;
};
const pub = r => { const { dir, clientId, ...x } = r; return x; };
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };
const PUBLIC = path.join(__dirname, 'public');
const publicFiles = new Set(fs.readdirSync(PUBLIC));

function currentSession(req) {
  const m = /(?:^|;\s*)sid=([A-Za-z0-9_-]{43})/.exec(req.headers.cookie || '');
  if (!m) return null;
  const s = sessions.find(x => x.hash === sha(m[1]));
  const user = s && users.find(u => u.id === s.userId);
  return user && !user.pending ? { s, user } : null;
}

function keptSignIn(req) {
  const m = /(?:^|;\s*)kept=([A-Za-z0-9_-]{43})/.exec(req.headers.cookie || ''), k = m && kept.find(x => x.hash === sha(m[1]));
  const user = k && k.at > Date.now() - KEEP && users.find(u => u.id === k.userId && !u.pending);
  return user ? { k, user } : null;
}

async function api(req, res, url) {
  const p = url.pathname.slice(5).split('/'), GET = req.method === 'GET', POST = req.method === 'POST';
  if (!GET) {
    const site = req.headers['sec-fetch-site'];
    if (site && site !== 'same-origin') throw new Stop(403, 'Δεν επιτρέπεται');
    if (!/^application\/json/.test(req.headers['content-type'] || '')) throw new Stop(415, 'Λάθος δεδομένα');
  }
  const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';

  const signIn = (user, extra, keep) => {
    const token = crypto.randomBytes(32).toString('base64url');
    sessions.push({ hash: sha(token), userId: user.id, at: Date.now(), ...extra });
    savePrivate('sessions.json', sessions);
    const cookies = [`sid=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=34560000${secure}`];
    if (keep) cookies.push(keepDevice(user));
    res.setHeader('Set-Cookie', cookies);
    return { ok: true };
  };
  const keepDevice = user => {
    const token = crypto.randomBytes(32).toString('base64url'), old = keptSignIn(req)?.k;
    kept = [...kept.filter(x => x !== old && x.at > Date.now() - KEEP), { hash: sha(token), userId: user.id, at: Date.now() }];
    savePrivate('kept.json', kept);
    return `kept=${token}; Path=/api; HttpOnly; SameSite=Strict; Max-Age=${KEEP / 1000}${secure}`;
  };
  const attempt = key => { // counted before the check, so parallel tries count too
    attempts = attempts.filter(t => t.at > Date.now() - 6e5);
    if (attempts.length > 300 || attempts.filter(t => t.key === key).length >= 10) throw new Stop(429, 'Πολλές προσπάθειες. Δοκίμασε σε 10 λεπτά.');
    const t = { key, at: Date.now() }; attempts.push(t);
    return () => { attempts = attempts.filter(x => x !== t); };
  };
  if (p[0] === 'setup' && GET) return { setup: !!setupCode, trial: TRIAL || TEST, test: TEST, kept: keptSignIn(req)?.user.name || '' };
  if (TRIAL && p[0] === 'trial' && POST) {
    const role = (await readBody(req, 1000)).role, u = users.find(x => x.role === role && !x.pending);
    if (!u) throw new Stop(404, 'Δεν βρέθηκε');
    return signIn(u);
  }
  if (TEST && p[0] === 'trial' && POST) {
    const role = (await readBody(req, 1000)).role;
    if (setupCode) throw new Stop(409, 'Φτιάξε πρώτα τον λογαριασμό σου');
    if (!Object.hasOwn(TESTERS, role)) throw new Stop(404, 'Δεν βρέθηκε');
    let u = users.find(x => x.tester && x.role === role);
    if (!u) { users.push(u = { id: crypto.randomUUID(), name: TESTERS[role], role, tester: true }); savePrivate('users.json', users); } // the first time, or after it was removed
    return signIn(u);
  }
  if (p[0] === 'login' && POST) {
    const b = await readBody(req, 2000), name = str(b.name, 60), password = typeof b.password === 'string' ? b.password.slice(0, 200) : '';
    if (b.kept === true) {
      const k = keptSignIn(req);
      if (!k || nameKey(k.user.name) !== nameKey(name)) throw new Stop(401, 'Η συσκευή δεν σε θυμάται πια ή άλλαξε ο κωδικός. Γράψε ξανά τον κωδικό σου.');
      return signIn(k.user, {}, true);
    }
    const ok = attempt(nameKey(name)), user = byName(name);
    const right = await rightPassword(password, user?.password);
    if (!user || !users.includes(user)) throw new Stop(401, 'Λάθος όνομα χρήστη ή κωδικός');
    if (right) {
      ok();
      if (user.pending) throw new Stop(403, 'Το προφίλ σου περιμένει έγκριση από τον μελετητή.');
      if (user.pin?.wrong) { user.pin.wrong = 0; savePrivate('users.json', users); }
      return signIn(user, {}, true);
    }
    // a temporary password from the engineer works once, then the person chooses their own
    if (user.code && user.code.until > Date.now() && user.code.hash === sha(password.toUpperCase().replace(/[^A-Z0-9]/g, ''))) {
      ok(); delete user.code; savePrivate('users.json', users);
      return signIn(user, { choose: true });
    }
    throw new Stop(401, 'Λάθος όνομα χρήστη ή κωδικός');
  }
  // forgotten password: the person proves who they are with their PIN; engineers are left out, they approve people and changes
  if (p[0] === 'forgot' && POST) {
    const b = await readBody(req, 3000), name = str(b.name, 60), password = goodPassword(b.password);
    if (!/^\d{4}$/.test(b.pin)) throw new Stop(400, 'Το PIN θέλει 4 αριθμούς');
    attempt('*forgot ' + nameKey(name)); // every try counts, also the ones that work
    const allowed = () => {
      const u = byName(name);
      if (!u) throw new Stop(404, 'Δεν υπάρχει χρήστης με αυτό το όνομα');
      if (u.pending) throw new Stop(403, 'Το προφίλ σου περιμένει έγκριση από τον μελετητή.');
      if (u.role === 'engineer') throw new Stop(403, 'Οι μελετητές ζητούν προσωρινό κωδικό από άλλον μελετητή.');
      if (!u.pin) throw new Stop(403, 'Δεν έχεις βάλει PIN. Ζήτησε προσωρινό κωδικό από τον μελετητή.');
      return u;
    };
    const user = allowed(), pin = user.pin, locked = () => new Stop(403, 'Έγιναν πολλές λάθος προσπάθειες. Ζήτησε προσωρινό κωδικό από τον μελετητή.');
    if (pin.wrong >= MAX_WRONG) throw locked();
    pin.wrong++; savePrivate('users.json', users); // before the check, so parallel tries count too
    const right = await rightPassword(b.pin, pin), left = MAX_WRONG - pin.wrong;
    if (!right) throw left <= 0 ? locked() : new Stop(401, 'Λάθος PIN. ' + (left === 1 ? 'Έχεις ακόμα 1 προσπάθεια.' : `Έχεις ακόμα ${left} προσπάθειες.`));
    const hashed = await hashPassword(password);
    if (allowed() !== user || user.pin !== pin) throw new Stop(409, 'Κάτι άλλαξε στο προφίλ. Δοκίμασε ξανά.');
    user.password = hashed; delete user.code; pin.wrong = 0;
    sessions = sessions.filter(x => x.userId !== user.id); subs = subs.filter(x => x.userId !== user.id); kept = kept.filter(x => x.userId !== user.id);
    savePrivate('users.json', users); savePrivate('subscriptions.json', subs);
    return signIn(user, {}, true);
  }
  if (p[0] === 'signup' && POST) {
    const b = await readBody(req, 2000), name = str(b.name, 60).replace(/\s+/g, ' ');
    if (!/^\S+ \S+/.test(name)) throw new Stop(400, 'Γράψε όνομα και επώνυμο');
    const password = goodPassword(b.password), phone = goodPhone(b.phone);
    const role = goodRole(b.role); // only a wish: an engineer confirms or changes it when approving
    const first = !!setupCode;
    if (first) {
      const ok = attempt('*setup');
      if (str(b.setup, 40).toUpperCase().replace(/[^A-Z0-9]/g, '') !== setupCode) throw new Stop(401, 'Λάθος κωδικός εγκατάστασης. Είναι στο παράθυρο της εφαρμογής στον υπολογιστή.');
      ok();
    }
    const free = () => {
      if (byName(name)) throw new Stop(409, 'Υπάρχει ήδη χρήστης με αυτό το όνομα');
      if (users.filter(u => u.pending).length >= 50) throw new Stop(429, 'Περιμένουν ήδη πολλοί έγκριση. Μίλησε με τον μελετητή.');
      if (first && !setupCode) throw new Stop(409, 'Ο πρώτος λογαριασμός έγινε ήδη. Δοκίμασε ξανά.');
    };
    free();
    const pin = !first && role !== 'engineer' && b.pin !== undefined ? await goodPin(b.pin) : null;
    const hashed = await hashPassword(password);
    free();
    const user = { id: crypto.randomUUID(), name, role: first ? 'engineer' : role, password: hashed, ...(phone && { phone }), ...(pin && { pin }), ...(first ? {} : { pending: true }) };
    users.push(user); savePrivate('users.json', users);
    if (first) { setupCode = null; return signIn(user, {}, true); }
    notify(engineers(), { title: 'Νέος χρήστης περιμένει έγκριση', body: name + ', ως ' + ROLES[role], to: 'people' });
    return { pending: true };
  }

  const cur = currentSession(req);
  if (!cur) throw new Stop(401, 'Χρειάζεται σύνδεση');
  const { user, s } = cur, engineer = user.role === 'engineer';
  const onlyEngineer = () => { if (!engineer) throw new Stop(403, 'Μόνο για μελετητές'); };

  if (p[0] === 'me' && GET) return { id: user.id, name: user.name, role: user.role, phone: user.phone || '', face: user.face || 0, choose: !!s.choose, pin: !!user.pin, admin: isAdmin(user), trial: TRIAL || TEST, test: TEST, pushKey: keys.publicKey };
  if (p[0] === 'logout' && POST) {
    sessions = sessions.filter(x => x !== s); subs = subs.filter(x => x.session !== s.hash);
    savePrivate('sessions.json', sessions); savePrivate('subscriptions.json', subs);
    const keep = !TRIAL && !s.choose && !user.tester, cookies = ['sid=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0' + secure];
    if (keep) cookies.push(keepDevice(user));
    res.setHeader('Set-Cookie', cookies);
    return { ok: true, kept: keep ? user.name : keptSignIn(req)?.user.name || '' };
  }

  if (p[0] === 'password' && POST) { // after a temporary password, or from the profile with the current one
    const b = await readBody(req, 3000), password = goodPassword(b.password);
    if (!s.choose) {
      const ok = attempt('*password ' + user.id);
      if (!await rightPassword(typeof b.current === 'string' ? b.current.slice(0, 200) : '', user.password)) throw new Stop(400, 'Ο τωρινός κωδικός δεν είναι σωστός');
      ok();
      if (b.current === password) throw new Stop(400, 'Ο νέος κωδικός είναι ίδιος με τον τωρινό');
    }
    const pin = s.choose && user.role !== 'engineer' && b.pin !== undefined ? await goodPin(b.pin) : null; // whoever needed a temporary password has forgotten the PIN too
    const hashed = await hashPassword(password);
    if (!users.includes(user) || !sessions.includes(s)) throw new Stop(401, 'Χρειάζεται σύνδεση');
    user.password = hashed; delete user.code; delete s.choose; if (pin) user.pin = pin; else if (user.pin) user.pin.wrong = 0;
    sessions = sessions.filter(x => x.userId !== user.id || x === s); // signs out this person's other devices
    subs = subs.filter(x => x.userId !== user.id || x.session === s.hash);
    savePrivate('users.json', users); savePrivate('sessions.json', sessions); savePrivate('subscriptions.json', subs);
    kept = kept.filter(x => x.userId !== user.id); res.setHeader('Set-Cookie', keepDevice(user)); // the old password no longer opens any device
    return { ok: true };
  }
  if (s.choose) throw new Stop(403, 'Διάλεξε πρώτα τον κωδικό σου');
  if (p[0] === 'profile' && p[1] === 'photo' && POST) { // own photo; an empty one removes it
    const { photo } = await readBody(req, 800000);
    if (photo) {
      const x = Buffer.from(String(photo).replace(/^data:image\/jpeg;base64,/, ''), 'base64');
      if (x.length < 100 || x[0] !== 0xff || x[1] !== 0xd8 || x[2] !== 0xff) throw new Stop(400, 'Η φωτογραφία δεν διαβάζεται');
      saveFace(user, x);
      user.face = Math.max(Date.now(), (user.face || 0) + 1); // part of the address, so phones fetch the new photo
    } else removeFace(user);
    savePrivate('users.json', users);
    return { face: user.face || 0 };
  }
  if (p[0] === 'faces' && GET) { // the same people as in "Atoma": everyone approved; those still waiting only for engineers
    const u = users.find(x => x.id === p[1]);
    if (!u?.face || !u.faceFile || (u.pending && !engineer)) throw new Stop(404, 'Δεν βρέθηκε');
    const data = await fs.promises.readFile(faceFile(u)).catch(() => { throw new Stop(404, 'Δεν βρέθηκε'); });
    res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=31536000, immutable' });
    res.end(data); return undefined;
  }
  if (p[0] === 'profile' && p[1] === 'pin' && POST) { // with the password, so that nobody sets it from someone else's open phone
    if (user.role === 'engineer') throw new Stop(403, 'Οι μελετητές ζητούν προσωρινό κωδικό από άλλον μελετητή.');
    const b = await readBody(req, 3000), ok = attempt('*password ' + user.id);
    if (!await rightPassword(typeof b.current === 'string' ? b.current.slice(0, 200) : '', user.password)) throw new Stop(400, 'Ο κωδικός δεν είναι σωστός');
    ok();
    const pin = await goodPin(b.pin);
    if (!users.includes(user) || !sessions.includes(s)) throw new Stop(401, 'Χρειάζεται σύνδεση');
    user.pin = pin; savePrivate('users.json', users);
    return { ok: true };
  }
  if (p[0] === 'profile' && p[1] === 'name' && POST) { // the new name also goes on what this person has already sent
    if (user.tester) throw new Stop(403, 'Ο δοκιμαστικός λογαριασμός κρατάει το όνομά του');
    const name = str((await readBody(req, 1000)).name, 60).replace(/\s+/g, ' '), was = user.name, other = byName(name);
    if (!/^\S+ \S+/.test(name)) throw new Stop(400, 'Γράψε όνομα και επώνυμο');
    if (other && other !== user) throw new Stop(409, 'Υπάρχει ήδη χρήστης με αυτό το όνομα');
    if (!users.includes(user)) throw new Stop(401, 'Χρειάζεται σύνδεση');
    if (name === was) return { name };
    renamePerson(user, was, name);
    log(user, 'Άλλαξε το ονοματεπώνυμό του/της', null, name);
    user.name = name; savePrivate('users.json', users); // last: if a file above could not be written, saving again finishes the rest
    return { name };
  }
  if (p[0] === 'profile' && !p[1] && POST) { // each person changes only their own
    const phone = goodPhone((await readBody(req, 1000)).phone);
    if (phone) user.phone = phone; else delete user.phone;
    savePrivate('users.json', users);
    return { phone };
  }

  if (p[0] === 'reports' && !p[1]) {
    if (GET) return [...reports.values()].filter(r => seesReport(user, r)).sort((a, b) => b.number - a.number).map(pub);
    if (POST) {
      const b = await readBody(req, 30e6);
      const clientId = str(b.clientId, 60);
      if (clientId.length < 16) throw new Stop(400, 'Λάθος δεδομένα');
      // a retry after a lost connection must not make a second report
      const same = () => [...reports.values()].find(r => r.clientId === clientId && r.by.id === user.id);
      if (same()) return pub(same());
      const r = goodReport(b, engineer);
      const photos = jpegs(b.photos);
      const number = ++lastNumber;
      savePrivate('last-number.json', { n: number });
      const shot = Number(b.shotAt), day = photos.length && shot > Date.UTC(2020, 0) && shot < Date.now() ? shot : Date.now(); // the day of the first photo
      const full = { number, clientId, ...r, photos: photos.length, by: { id: user.id, name: user.name }, at: Date.now(), status: needsHelp(r) ? 'pending' : 'info', history: [],
        dir: reportFolder(r, day) };
      photos.forEach((x, i) => save(path.join(DATA, full.dir, `photo-${i + 1}.jpg`), x));
      saveReport(full);
      reports.set(number, full);
      present(user, full.projectId);
      const asks = !engineer && !full.projectId && full.project && askProject(user, full);
      log(user, 'Νέα αναφορά ' + number + ', ' + kindName(full) + ', ' + (full.status === 'pending' && asksApproval(full) ? 'Θέλει έγκριση' : STATUS[full.status]), full, [full.reason, full.now].filter(Boolean).join('. '));
      notify(responsible(full.projectId).filter(id => id !== user.id), {
        title: (asksApproval(r) ? 'Θέλει έγκριση, ' : (r.stage === 'stopped' ? 'ΕΠΕΙΓΟΝ, ' : '') + (r.reason && full.status === 'pending' ? 'Πρόβλημα, ' : '')) + kindName(r) + ': ' + panelName(r),
        body: user.name + ': ' + (asks ? 'Ζητάει να ανοίξει το έργο «' + r.project + '». ' : '') + (asksApproval(r) ? 'Σταμάτησε η δουλειά. ' : '') + (r.reason ? r.reason + '. ' : '') + (r.tag ? r.tag + ' ' : '') + r.now.slice(0, 140), to: 'r-' + number });
      return pub(full);
    }
  }
  if (p[0] === 'reports' && p[1] && !p[2] && req.method === 'DELETE') { // anyone may delete any report he sees
    const r = reports.get(Number(p[1]));
    if (!r || !seesReport(user, r)) throw new Stop(404, 'Δεν βρέθηκε. Ίσως έχει διαγραφεί.');
    trashReport(r, user.name); log(user, 'Διέγραψε την αναφορά ' + r.number + ' του/της ' + r.by.name, r, r.now);
    return { ok: true };
  }
  if (p[0] === 'reports' && p[1] && POST) {
    const b = await readBody(req, p[2] === 'edit' ? 30e6 : 10000), r = reports.get(Number(p[1])); // read after the wait, so two messages at once are both kept
    if (!r) throw new Stop(404, 'Δεν βρέθηκε');
    const comment = str(b.comment, 1000);
    if (p[2] === 'assign') { // hand an open problem to another engineer; the project's engineers stay the same
      onlyEngineer();
      if (r.status !== 'pending') throw new Stop(409, 'Δεν περιμένει απάντηση');
      const to = users.find(u => u.id === b.to && u.role === 'engineer' && !u.pending);
      if (!to) throw new Stop(400, 'Διάλεξε μελετητή');
      if (r.assigned?.id === to.id) return pub(r);
      const next = { ...r, assigned: { id: to.id, name: to.name, by: user.name, at: Date.now() } };
      saveReport(next); reports.set(r.number, next);
      log(user, 'Ανέθεσε την αναφορά ' + r.number + ' σε ' + to.name, r);
      notify([to.id].filter(id => id !== user.id), { title: (r.stage === 'stopped' ? 'ΕΠΕΙΓΟΝ, ' : '') + 'Σου ανατέθηκε: ' + panelName(r), body: 'Από ' + user.name + ': ' + (r.tag ? r.tag + ' ' : '') + r.now.slice(0, 140), to: 'r-' + r.number });
      return pub(next);
    }
    if (p[2] === 'noted') { // an engineer ticks a report that was only to inform; it leaves the tab of every engineer
      onlyEngineer();
      if (r.status !== 'info') throw new Stop(409, 'Η αναφορά δεν είναι πια για ενημέρωση');
      if (!!b.done === !!r.noted) return pub(r); // two engineers at once: the first one stays
      const { noted, ...next } = r; if (b.done) next.noted = { id: user.id, name: user.name, at: Date.now() };
      saveReport(next); reports.set(r.number, next);
      log(user, (b.done ? 'Τίκαρε την ενημέρωση ' : 'Επέστρεψε στην «Ενημέρωση» την αναφορά ') + r.number, r, r.now);
      return pub(next);
    }
    const own = r.by.id === user.id;
    if (p[2] === 'edit') { // its sender or any engineer corrects a report until it is answered; it stays in the sender's name and in the folder it was first saved in
      const author = users.find(u => u.id === r.by.id) || user, asker = author.role !== 'engineer';
      if (!own && !engineer) throw new Stop(403, 'Δεν είναι δική σου αναφορά');
      if (!['info', 'pending'].includes(r.status)) throw new Stop(409, 'Η αναφορά έχει ήδη απαντηθεί');
      const { projectId, noted, ...rest } = r, n = goodReport(b, !asker), photos = jpegs(b.photos), at = Date.now();
      // without noted: a corrected report is news again
      const next = { ...rest, ...n, tag: r.tag, was: r.was, photos: photos.length, edited: at, status: needsHelp(n) ? 'pending' : 'info', history: [...r.history, { comment: 'Διόρθωσε την αναφορά.', name: user.name, at }] };
      photos.forEach((x, i) => save(path.join(DATA, r.dir, `photo-${i + 1}.jpg`), x));
      saveReport(next); reports.set(r.number, next);
      for (let i = photos.length + 1; i <= r.photos; i++) try { fs.rmSync(path.join(DATA, r.dir, `photo-${i}.jpg`), { force: true }); } catch (e) { console.error('Photo not removed: ' + e.message); }
      present(author, next.projectId);
      let asks = false;
      if (next.projectId || nameKey(next.project) !== nameKey(r.project) || nameKey(next.panel) !== nameKey(r.panel)) { // otherwise its request is still right
        leaveRequest(r); asks = asker && !next.projectId && next.project && askProject(author, next);
      }
      const handles = engineers().includes(r.assigned?.id) ? [r.assigned.id] : responsible(next.projectId);
      log(user, 'Διόρθωσε την αναφορά ' + r.number, next, next.now + (next.now !== r.now ? ' (πριν: ' + r.now + ')' : ''));
      notify([...new Set([...handles, r.by.id])].filter(id => id !== user.id), { title: 'Διορθώθηκε: ' + panelName(next), body: user.name + ': ' + (asks ? 'Ζητάει να ανοίξει το έργο «' + next.project + '». ' : '') + (next.stage === 'stopped' ? 'Σταμάτησε η δουλειά. ' : '') + next.now.slice(0, 140), to: 'r-' + r.number, tag: 'r-' + r.number });
      return pub(next);
    }
    let status; // stays empty for a message
    if (p[2] === 'withdraw') {
      if (!own) throw new Stop(403, 'Δεν είναι δική σου αναφορά');
      if (!['info', 'pending'].includes(r.status)) throw new Stop(409, 'Δεν μπορεί πια να αποσυρθεί');
      status = 'withdrawn';
    } else if (p[2] === 'message') {
      if (!engineer && !own) throw new Stop(403, 'Δεν επιτρέπεται');
      if (r.status !== 'pending') throw new Stop(409, 'Δεν περιμένει απάντηση');
      if (!comment) throw new Stop(400, 'Γράψε ένα μήνυμα');
    } else if (p[2] === 'resolve') {
      onlyEngineer();
      if (r.status !== 'pending') throw new Stop(409, 'Δεν περιμένει απάντηση');
      if (asksApproval(r)) throw new Stop(409, 'Θέλει έγκριση ή απόρριψη');
      status = 'resolved';
    } else if (p[2] === 'approve' || p[2] === 'reject') {
      onlyEngineer();
      if (r.status !== 'pending' || !asksApproval(r)) throw new Stop(409, 'Δεν περιμένει έγκριση');
      if (p[2] === 'reject' && !comment) throw new Stop(400, 'Γράψε τι πρέπει να κάνει ο τεχνικός');
      status = p[2] === 'approve' ? 'approved' : 'rejected';
    } else if (p[2] === 'reopen') {
      if (!engineer && !own) throw new Stop(403, 'Δεν επιτρέπεται');
      if (r.status !== 'resolved' && !(asksApproval(r) && ['approved', 'rejected'].includes(r.status))) throw new Stop(409, 'Δεν μπορεί να ανοίξει ξανά');
      status = 'pending';
    } else throw new Stop(404, 'Δεν βρέθηκε');
    const next = { ...r, ...(status && { status }), history: [...r.history, { ...(status && { status }), comment, name: user.name, at: Date.now() }] };
    saveReport(next); reports.set(r.number, next);
    log(user, 'Αναφορά ' + r.number + ', ' + (status === 'pending' ? 'Άνοιξε ξανά' : STATUS[status] || 'Μήνυμα'), r, comment);
    if (p[2] !== 'withdraw') { // the technician and whoever handles it: the engineer it was handed to, or those of the project
      const handles = engineers().includes(r.assigned?.id) ? [r.assigned.id] : responsible(r.projectId);
      notify((engineer && !own ? [r.by.id] : handles).filter(id => id !== user.id), { title: (status === 'pending' ? (asksApproval(r) ? 'Άνοιξε ξανά' : 'Δεν λύθηκε') : STATUS[status] || 'Μήνυμα') + ': ' + panelName(r), body: user.name + ': ' + (comment || r.now).slice(0, 160), to: 'r-' + r.number, tag: 'r-' + r.number });
    }
    return pub(next);
  }
  if (p[0] === 'photos' && GET) {
    const r = reports.get(Number(p[1])), i = Number(p[2]);
    if (!r || !seesReport(user, r) || !Number.isInteger(i) || i < 1 || i > r.photos) throw new Stop(404, 'Δεν βρέθηκε');
    const data = await fs.promises.readFile(path.join(DATA, r.dir, `photo-${i}.jpg`)).catch(() => { throw new Stop(404, 'Δεν βρέθηκε'); });
    res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=31536000, immutable' });
    res.end(data); return undefined;
  }

  if (p[0] === 'tasks') {
    // engineers see everything and the history; the others what they added or were given, and for a few minutes what they just ticked, to undo a slip
    const mine = t => engineer || t.byId === user.id || crewOf(t).some(x => x.id === user.id), slip = t => t.done.id === user.id && Date.now() - t.done.at < 10 * 60e3;
    if (GET) return engineer ? tasks : tasks.filter(t => t.done ? slip(t) : mine(t)).map(({ history, ...t }) => t);
    const technician = id => { const u = users.find(x => x.id === id && !x.pending); if (!u) throw new Stop(400, 'Διάλεξε κάποιον από τη λίστα'); return { id: u.id, name: u.name }; };
    const tell = (t, before = []) => notify(crewOf(t).map(x => x.id).filter(i => i !== user.id && !before.includes(i)), { // only those it was given to just now
      title: 'Σου ανατέθηκε εργασία' + (t.panel ? ': ' + panelName(t) : ''), body: user.name + ': ' + taskName(t).slice(0, 140), to: 'tasks', tag: 'task-' + t.id });
    const event = (what, more) => ({ what, name: user.name, at: Date.now(), ...more }), names = list => list.map(x => x.name).join(', ');
    const b = await readBody(req, 300000), t = p[1] && tasks.find(x => x.id === p[1]);
    const goodCat = (cat, text) => { // a category says enough by itself, except the general one and "other"
      if (cat && !Object.hasOwn(TASK_CATS, cat)) throw new Stop(400, 'Διάλεξε κατηγορία');
      if (!text && ['', 'general', 'other'].includes(cat)) throw new Stop(400, 'Γράψε τι πρέπει να γίνει');
      return cat;
    };
    const fresh = b => { // a new task from what was sent
      const id = str(b.id, 40), text = str(b.text, 300), cat = goodCat(str(b.cat, 20), text);
      if (!/^[0-9a-f]{32}$/.test(id)) throw new Stop(400, 'Λάθος δεδομένα');
      const crew = [...new Set(Array.isArray(b.team) ? b.team : b.to ? [b.to] : [])].map(technician); // to: a phone that has not updated yet
      if (!crew.length && !engineer) crew.push({ id: user.id, name: user.name });
      return { id, ...place(b), ...(cat && { cat }), text, by: user.name, byId: user.id, at: Date.now(), ...(crew.length && { to: crew[0] }), ...(crew.length > 1 && { team: crew }),
        history: [event('add'), ...(crew.some(x => x.id !== user.id) ? [event('assign', { to: names(crew) })] : [])] };
    };
    if (POST && p[1] === 'many') { // the whole list of one or more panels, all or none; each person is told once
      onlyEngineer();
      const list = (Array.isArray(b.tasks) ? b.tasks : []).slice(0, 500).map(fresh).filter((x, i, all) => !tasks.some(y => y.id === x.id) && all.findIndex(y => y.id === x.id) === i);
      if (!list.length) return { ok: true };
      const next = [...tasks, ...list]; saveList('checklist.json', next); tasks = next;
      for (const u of new Map(list.flatMap(crewOf).map(x => [x.id, x])).values()) {
        const his = list.filter(x => crewOf(x).some(y => y.id === u.id)), person = users.find(x => x.id === u.id);
        for (const id of new Set(his.map(x => x.projectId))) if (person) present(person, id);
        if (u.id !== user.id) notify([u.id], { title: his.length === 1 ? 'Σου ανατέθηκε εργασία' : `Σου ανατέθηκαν ${his.length} εργασίες`, body: user.name + ': ' + [...new Set(his.map(panelName))].join(', ').slice(0, 140), to: 'tasks', tag: 'tasks-' + his[0].id });
      }
      for (const x of list) log(user, 'Νέα εργασία' + (crewOf(x).length ? ' για ' + names(crewOf(x)) : ''), x, taskName(x));
      return { ok: true };
    }
    if (POST && !p[1]) {
      const t = fresh(b), crew = crewOf(t);
      if (!tasks.some(x => x.id === t.id)) { // a retry must not add it twice
        const next = [...tasks, t];
        saveList('checklist.json', next); tasks = next; present(user, t.projectId); tell(t); log(user, 'Νέα εργασία' + (crew.length ? ' για ' + names(crew) : ''), t, taskName(t));
      }
      return { ok: true };
    }
    if (!t) throw new Stop(404, 'Δεν βρέθηκε. Ίσως έχει διαγραφεί.');
    let next;
    if (POST && p[2] === 'done') {
      if (!mine(t) || (!engineer && t.done && !slip(t))) throw new Stop(403, 'Δεν επιτρέπεται');
      if (!!b.done === !!t.done) return { ok: true };
      const { done, ...rest } = t;
      next = tasks.map(x => x === t ? { ...rest, ...(b.done && { done: { id: user.id, name: user.name, at: Date.now() } }), history: [...(t.history || [{ what: 'add', name: t.by, at: t.at }]), event(b.done ? 'done' : 'undo')] } : x);
    } else if (POST && p[2] === 'assign') { // to a technician, or from one to another
      if (!mine(t)) throw new Stop(403, 'Δεν επιτρέπεται');
      if (t.done) throw new Stop(400, 'Η εργασία έχει ήδη γίνει');
      const to = technician(b.to);
      if (!t.team && t.to?.id === to.id) return { ok: true };
      const { team, ...rest } = t, had = crewOf(t);
      const given = { ...rest, to, history: [...(t.history || [{ what: 'add', name: t.by, at: t.at }]), event('assign', { ...(t.to && { from: had.map(x => x.name).join(', ') }), to: to.name })] };
      next = tasks.map(x => x === t ? given : x); saveList('checklist.json', next); tasks = next; tell(given, had.map(x => x.id)); log(user, 'Ανέθεσε εργασία σε ' + to.name, t, taskName(t));
      return { ok: true };
    } else if (POST && p[2] === 'edit') { // the text and the technicians, by anyone who sees the task
      if (!mine(t)) throw new Stop(403, 'Δεν επιτρέπεται');
      if (t.done) throw new Stop(400, 'Η εργασία έχει ήδη γίνει');
      const text = str(b.text, 300), had = crewOf(t), cat = goodCat(b.cat === undefined ? t.cat || '' : str(b.cat, 20), text); // without cat: a phone that has not updated yet
      const changed = text !== t.text || (cat || 'other') !== (t.cat || 'other');
      const crew = [...new Set(Array.isArray(b.team) ? b.team : [])].map(i => had.find(x => x.id === i) || technician(i));
      const other = crew.length !== had.length || crew.some(x => !had.some(y => y.id === x.id));
      if (!changed && !other) return { ok: true };
      const { to, team, ...rest } = t;
      const fixed = { ...rest, ...(cat && { cat }), text, ...(crew.length && { to: crew[0] }), ...(crew.length > 1 && { team: crew }), history: [...(t.history || [{ what: 'add', name: t.by, at: t.at }]),
        ...(changed ? [event('edit', { from: t.text, ...(t.cat && { cat: t.cat }) })] : []), ...(other ? [event('team', { to: crew.map(x => x.name).join(', ') })] : [])] };
      next = tasks.map(x => x === t ? fixed : x); saveList('checklist.json', next); tasks = next; tell(fixed, had.map(x => x.id));
      log(user, 'Άλλαξε εργασία' + (other ? ', υπεύθυνοι: ' + (names(crew) || 'κανένας') : ''), t, taskName(fixed) + (changed ? ' (πριν: ' + taskName(t) + ')' : ''));
      return { ok: true };
    } else if (req.method === 'DELETE') { // anyone who sees an open task removes it; what is done stays in the history
      if (t.done) throw new Stop(403, 'Έχει γίνει και μένει στο ιστορικό');
      if (!mine(t)) throw new Stop(403, 'Δεν επιτρέπεται');
      next = tasks.filter(x => x !== t);
    }
    else throw new Stop(404, 'Δεν βρέθηκε');
    saveList('checklist.json', next); tasks = next;
    log(user, p[2] !== 'done' ? 'Διέγραψε εργασία' : b.done ? 'Έγινε η εργασία' : 'Η εργασία δεν έγινε τελικά', t, taskName(t));
    if (p[2] === 'done' && b.done) {
      present(user, t.projectId);
      notify([...new Set([...responsible(t.projectId), t.byId, ...crewOf(t).map(x => x.id)])].filter(id => id && id !== user.id), { // its engineers, who added it and the others it was given to
        title: 'Ολοκληρώθηκε εργασία' + (t.panel ? ': ' + panelName(t) : ''), body: user.name + ': ' + taskName(t).slice(0, 140), to: 'tasks', tag: 'task-' + t.id });
    }
    return { ok: true };
  }

  if (p[0] === 'materials') {
    if (GET) return engineer ? materials : materials.filter(m => m.by.id === user.id); // the others see only what they added themselves
    const b = await readBody(req, 5000), m = p[1] && materials.find(x => x.id === p[1]);
    if (POST && !p[1]) {
      const id = str(b.id, 40), name = str(b.name, 200), qty = str(b.qty, 30);
      if (qty && !/^\d{1,7}(,\d{1,3})?$/.test(qty)) throw new Stop(400, 'Στην ποσότητα γράψε μόνο αριθμό');
      if (!/^[0-9a-f]{32}$/.test(id)) throw new Stop(400, 'Λάθος δεδομένα');
      if (!name) throw new Stop(400, 'Γράψε ποιο υλικό λείπει');
      if (!materials.some(x => x.id === id)) {
        const where = place(b, true), { panel } = where;
        const next = [{ id, name, qty, ...where, by: { id: user.id, name: user.name }, at: Date.now(), status: 'open', replacement: '', history: [] }, ...materials];
        saveList('materials.json', next); materials = next;
        present(user, where.projectId); log(user, 'Λείπει υλικό', where, (qty ? qty + ' x ' : '') + name);
        notify(responsible(where.projectId).filter(x => x !== user.id), { title: 'Λείπει υλικό' + (panel ? ': ' + panelName(where) : ''), body: user.name + ': ' + (qty ? qty + ' x ' : '') + name.slice(0, 140), to: 'materials' });
      }
      return { ok: true };
    }
    if (!m) throw new Stop(404, 'Δεν βρέθηκε. Ίσως έχει διαγραφεί.');
    const full = x => (x.qty ? x.qty + ' x ' : '') + x.name;
    let next, did;
    if (POST && p[2] === 'status') {
      onlyEngineer();
      const status = str(b.status, 20), swap = status === 'replace' || (status === 'ordered' && b.replacement !== undefined); // swap: a replacement is approved and, from the app, ordered at once
      const replacement = swap ? str(b.replacement, 200) : status === 'open' ? '' : m.replacement;
      if (!Object.hasOwn(MATERIAL, status)) throw new Stop(400, 'Λάθος δεδομένα');
      if (swap && !replacement) throw new Stop(400, 'Γράψε με τι αντικαθίσταται');
      next = materials.map(x => x === m ? { ...m, status, replacement, history: [...m.history, { status, replacement, name: user.name, at: Date.now() }] } : x);
      did = ['Υλικό, ' + MATERIAL[status], full(m) + (replacement ? ' (βάλε: ' + replacement + ')' : '')];
      if (status !== 'open' && m.by.id !== user.id) notify([m.by.id], { title: MATERIAL[status] + ': ' + m.name.slice(0, 80), body: replacement ? 'Βάλε: ' + replacement : panelName(m), to: 'materials' });
    } else if (POST && p[2] === 'edit') { // the name and the quantity, by an engineer or by the one who asked for it, until it arrives
      if (!engineer && m.by.id !== user.id) throw new Stop(403, 'Δεν επιτρέπεται');
      if (m.status === 'arrived') throw new Stop(409, 'Το υλικό έχει ήδη έρθει');
      const name = str(b.name, 200), qty = str(b.qty, 30);
      if (!name) throw new Stop(400, 'Γράψε ποιο υλικό λείπει');
      if (qty && !/^\d{1,7}(,\d{1,3})?$/.test(qty)) throw new Stop(400, 'Στην ποσότητα γράψε μόνο αριθμό');
      if (name === m.name && qty === (m.qty || '')) return { ok: true };
      next = materials.map(x => x === m ? { ...m, name, qty, history: [...m.history, { what: 'edit', from: full(m), name: user.name, at: Date.now() }] } : x);
      did = ['Άλλαξε υλικό', full({ name, qty }) + ' (πριν: ' + full(m) + ')'];
    } else if (req.method === 'DELETE') {
      if (!engineer && !(m.by.id === user.id && m.status !== 'arrived')) throw new Stop(403, 'Δεν επιτρέπεται');
      next = materials.filter(x => x !== m); did = ['Διέγραψε υλικό', full(m)];
    } else throw new Stop(404, 'Δεν βρέθηκε');
    saveList('materials.json', next); materials = next; log(user, did[0], m, did[1]);
    return { ok: true };
  }

  if (p[0] === 'feedback') { // everybody writes, only the admin engineer reads
    const onlyAdmin = () => { if (!isAdmin(user)) throw new Stop(403, 'Μόνο για τον admin'); };
    if (GET) { onlyAdmin(); return feedback.map(({ read, ...f }) => ({ ...f, fresh: !read.includes(user.id) })); }
    const b = await readBody(req, 20000);
    if (p[1]) { // feedback/<id>/read marks one as read, DELETE feedback/<id> takes it off the list; its text file stays
      onlyAdmin();
      const f = feedback.find(x => x.id === p[1]), DELETE = req.method === 'DELETE' && !p[2];
      if (!f) throw new Stop(404, 'Δεν βρέθηκε. Ίσως έχει διαγραφεί.');
      if (!DELETE && !(POST && p[2] === 'read')) throw new Stop(404, 'Δεν βρέθηκε');
      const next = DELETE ? feedback.filter(x => x !== f) : feedback.map(x => x === f && !f.read.includes(user.id) ? { ...f, read: [...f.read, user.id] } : x);
      savePrivate('feedback.json', next); feedback = next;
      return { ok: true };
    }
    if (!POST) throw new Stop(404, 'Δεν βρέθηκε');
    const id = str(b.id, 40), text = str(b.text, 2000);
    if (!/^[0-9a-f]{32}$/.test(id)) throw new Stop(400, 'Λάθος δεδομένα');
    if (!text) throw new Stop(400, 'Γράψε το feedback σου');
    if (!feedback.some(f => f.id === id)) { // a retry must not add it twice
      const f = { id, text, by: { id: user.id, name: user.name, role: user.role }, at: Date.now(), read: [] }, next = [f, ...feedback];
      feedbackFile(f); savePrivate('feedback.json', next); feedback = next;
      notify(users.filter(isAdmin).map(u => u.id).filter(x => x !== user.id), { title: 'Νέο feedback', body: user.name + ': ' + text.slice(0, 160), to: 'feedback' });
    }
    return { ok: true };
  }
  if (p[0] === 'reasons') { // everybody reads them, only the admin engineer changes them
    if (GET) return reasons;
    if (!POST) throw new Stop(404, 'Δεν βρέθηκε');
    if (!isAdmin(user)) throw new Stop(403, 'Μόνο για τον admin μελετητή');
    const b = await readBody(req, 20000), next = (Array.isArray(b.reasons) ? b.reasons : []).map(v => str(v, 60)).filter(Boolean).slice(0, 30);
    if (new Set([...next, 'Άλλο'].map(nameKey)).size <= next.length) throw new Stop(400, 'Κάποια επιλογή υπάρχει δύο φορές');
    saveList('reasons.json', next); reasons = next;
    return reasons;
  }
  if (p[0] === 'crew' && GET) return users.filter(u => !u.pending).map(u => ({ id: u.id, name: u.name, role: u.role })); // whom a task can be given to
  if (p[0] === 'technicians' && GET) return users.filter(u => u.role !== 'engineer' && !u.pending).map(u => ({ id: u.id, name: u.name, role: u.role })); // who can be put in a project
  if (p[0] === 'leads' && GET) { onlyEngineer(); return users.filter(u => u.role === 'engineer' && !u.pending).map(u => ({ id: u.id, name: u.name })); }
  if (p[0] === 'chat') { // one room for all engineers, and one for each pair of people; engineers and technicians write to everyone, quality control to everyone except each other
    const others = users.filter(u => !u.pending && u.id !== user.id && (user.role !== 'quality' || u.role !== 'quality'));
    const seen = key => chat.read[user.id]?.[key] || 0;
    const shown = key => { const from = chat.cleared?.[user.id]?.[key] || 0; return (chat.rooms[key] || []).filter(m => m.n > from); }; // without what this person has deleted from his own list
    const dropPics = m => { for (let i = 1; i <= (m.photos || 0); i++) fs.rmSync(chatPic(m.n, i), { force: true }); };
    if (GET && !p[1]) return [...(engineer ? [{ id: 'all', name: 'Power Distribution Team' }] : []), ...others.map(u => ({ id: u.id, name: u.name, role: u.role, face: u.face || 0 }))].map(x => {
      const key = roomKey(user.id, x.id), list = shown(key).filter(m => !m.gone), last = list.at(-1);
      return { ...x, unread: list.filter(m => m.n > seen(key) && m.by.id !== user.id).length, last: last && { n: last.n, by: last.by, text: says(last).slice(0, 120), at: last.at } };
    });
    if (p[1] === 'all') onlyEngineer(); else if (!others.some(u => u.id === p[1])) throw new Stop(404, 'Δεν βρέθηκε');
    const key = roomKey(user.id, p[1]), list = shown(key);
    if (req.method === 'DELETE' && p[2]) { // a message, by its sender: it goes for everyone; only its number stays here, so that open conversations learn of it
      const m = list.find(x => x.n === Number(p[2])); if (!m) throw new Stop(404, 'Δεν βρέθηκε');
      if (m.by.id !== user.id) throw new Stop(403, 'Διαγράφεις μόνο τα δικά σου μηνύματα');
      if (m.gone) return { ok: true };
      saveChat({ ...chat, rooms: { ...chat.rooms, [key]: chat.rooms[key].map(x => x === m ? { n: m.n, id: m.id, by: m.by, text: '', at: m.at, gone: Date.now() } : x) } });
      dropPics(m); return { ok: true };
    }
    if (req.method === 'DELETE') { // a conversation, only from this person's own list; what both have deleted leaves the disk too
      if (p[1] === 'all') throw new Stop(403, 'Η ομαδική συνομιλία δεν διαγράφεται');
      const b = await readBody(req, 1000), room = chat.rooms[key] || [], last = room.at(-1)?.n || 0, upTo = Number.isInteger(b.upTo) && b.upTo > 0 ? Math.min(b.upTo, last) : last; // upTo: the newest one he saw, so that one arriving meanwhile is not lost
      const cleared = { ...chat.cleared, [user.id]: { ...chat.cleared?.[user.id], [key]: Math.max(upTo, chat.cleared?.[user.id]?.[key] || 0) } };
      const both = Math.min(cleared[user.id][key], cleared[p[1]]?.[key] || 0), old = room.filter(m => m.n <= both);
      saveChat({ ...chat, cleared, rooms: { ...chat.rooms, [key]: room.filter(m => m.n > both) } });
      old.forEach(dropPics); return { ok: true };
    }
    if (GET && p[2]) { // a photo, only for those in the conversation
      const m = list.find(x => x.n === Number(p[2])), i = Number(p[3]);
      if (!m || !Number.isInteger(i) || i < 1 || i > (m.photos || 0)) throw new Stop(404, 'Δεν βρέθηκε');
      const data = await fs.promises.readFile(chatPic(m.n, i)).catch(() => { throw new Stop(404, 'Δεν βρέθηκε'); });
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=31536000, immutable' });
      res.end(data); return undefined;
    }
    if (GET) { // the app asks only while the conversation is on screen, so this also marks it as read
      const last = list.at(-1)?.n || 0;
      if (last > seen(key)) saveChat({ ...chat, read: { ...chat.read, [user.id]: { ...chat.read[user.id], [key]: last } } });
      const after = Number(url.searchParams.get('after')) || 0;
      const since = url.searchParams.has('since') ? Number(url.searchParams.get('since')) || 0 : Infinity; // with it also those deleted since, among the ones the app has, to take them away
      return list.filter(m => m.gone ? m.gone > since && m.n <= after : m.n > after).slice(-300);
    }
    if (POST) {
      const b = await readBody(req, 30e6), id = str(b.id, 40), text = str(b.text, 2000), photos = jpegs(b.photos);
      if (!/^[0-9a-f]{32}$/.test(id)) throw new Stop(400, 'Λάθος δεδομένα');
      if (!text && !photos.length) throw new Stop(400, 'Γράψε ένα μήνυμα ή βάλε φωτογραφία');
      const now = chat.rooms[key] || []; // read again: another message may have arrived meanwhile
      if (now.some(m => m.id === id && m.by.id === user.id)) return { ok: true };
      const n = chat.last + 1, m = { n, id, by: { id: user.id, name: user.name }, text, ...(photos.length && { photos: photos.length }), at: Date.now() }, full = [...now, m];
      photos.forEach((x, i) => save(chatPic(n, i + 1), x)); // the photos first, so a message never points at one that is missing
      saveChat({ ...chat, last: n, rooms: { ...chat.rooms, [key]: full.slice(-2000) } });
      full.slice(0, -2000).forEach(dropPics);
      const all = p[1] === 'all';
      notify(all ? others.filter(u => u.role === 'engineer').map(u => u.id) : [p[1]], { title: all ? user.name + ', σε όλους' : user.name, body: says(m).slice(0, 160), to: 'c-' + (all ? 'all' : user.id) });
      return { ok: true };
    }
    throw new Stop(404, 'Δεν βρέθηκε');
  }

  if (p[0] === 'requests') { // engineers see all of them, the others what they asked for
    if (GET) return engineer ? requests : requests.filter(x => x.from.some(y => y.id === user.id)).map(({ from, reports: all, panels, ...x }) => ({ ...x, from: from.filter(y => y.id === user.id), reports: all.filter(n => reports.get(n)?.by.id === user.id) }));
    const q = requests.find(x => x.id === p[1]);
    if (!q || req.method !== 'DELETE' || (!engineer && !q.from.some(y => y.id === user.id))) throw new Stop(404, 'Δεν βρέθηκε. Ίσως το έργο άνοιξε ήδη.');
    const from = engineer ? [] : q.from.filter(y => y.id !== user.id); // a technician takes back only his own
    saveRequests(from.length ? requests.map(x => x === q ? { ...q, from } : x) : requests.filter(x => x !== q));
    if (engineer) notify(q.from.map(y => y.id), { title: 'Δεν άνοιξε το έργο: ' + q.name, body: 'Από ' + user.name + '. Η αναφορά σου μένει κανονικά.', to: 'r-' + q.reports.at(-1) });
    return { ok: true };
  }

  if (p[0] === 'projects') {
    if (GET) return projects;
    onlyEngineer();
    if (POST && p[1] === 'read') { // the panels written in an order; only shown, the engineer saves the ones they want
      const { file } = await readBody(req, 21e6), data = Buffer.from(typeof file === 'string' ? file : '', 'base64');
      if (!data.subarray(0, 1024).includes('%PDF-')) throw new Stop(400, 'Αυτό το αρχείο δεν είναι PDF');
      if (data.includes('/Encrypt')) throw new Stop(400, 'Το PDF είναι κλειδωμένο με κωδικό και δεν διαβάζεται');
      let found = [];
      try { found = panelsOf(data).slice(0, 200); } catch (e) { console.error('PDF not read: ' + e.message); }
      if (!found.length) throw new Stop(400, 'Δεν βρέθηκαν πίνακες σε αυτό το αρχείο. Αν είναι σκαναρισμένο, δεν διαβάζεται.');
      return found;
    }
    const b = await readBody(req, 80000), x = p[1] && projects.find(y => y.id === p[1]);
    const goodName = v => {
      const name = str(v, 80);
      if (!name) throw new Stop(400, 'Γράψε το όνομα του έργου');
      if (projects.some(y => y !== x && !y.done && nameKey(y.name) === nameKey(name))) throw new Stop(409, 'Τρέχει ήδη έργο με αυτό το όνομα');
      return name;
    };
    const goodLead = id => {
      const u = users.find(y => y.id === id && y.role === 'engineer' && !y.pending);
      if (!u) throw new Stop(400, 'Διάλεξε υπεύθυνο μελετητή');
      return { id: u.id, name: u.name };
    };
    const goodLeads = ids => {
      const list = [...new Set((Array.isArray(ids) ? ids : []).slice(0, 100))].map(goodLead);
      if (!list.length) throw new Stop(400, 'Διάλεξε τουλάχιστον έναν μελετητή');
      return list;
    };
    const goodPanel = v => { // only the code, or {code,title,order}
      const o = v && typeof v === 'object' ? v : { code: v }, code = str(o.code, 80), title = str(o.title, 60), raw = str(o.order, 20).replace(/\s+/g, '');
      if (!code && (title || raw)) throw new Stop(400, 'Γράψε τον κωδικό του πίνακα');
      if (raw && !/^[TΤtτ]?\d{5}$/.test(raw)) throw new Stop(400, 'Η τεχνική εντολή γράφεται με Τ και 5 ψηφία, π.χ. Τ12345');
      return { code, title, order: raw && 'Τ' + raw.slice(-5) };
    };
    const goodPanels = list => { // the codes, and what else is known about each
      const out = [];
      for (const v of (Array.isArray(list) ? list : []).slice(0, 1000)) { const n = goodPanel(v); if (n.code && !out.some(y => nameKey(y.code) === nameKey(n.code))) out.push(n); }
      if (out.length > 200) throw new Stop(400, 'Έως 200 πίνακες');
      return { panels: out.map(y => y.code), details: out.filter(y => y.title || y.order) };
    };
    if (POST && !p[1]) {
      const id = str(b.id, 40);
      if (!/^[0-9a-f]{32}$/.test(id)) throw new Stop(400, 'Λάθος δεδομένα');
      if (!projects.some(y => y.id === id)) {
        const next = [{ id, name: goodName(b.name), ...goodPanels(b.panels), leads: goodLeads(b.leadIds), techs: [], at: Date.now() }, ...projects];
        saveList('projects.json', next); projects = next;
        log(user, 'Νέο έργο', { project: next[0].name }, 'πίνακες: ' + (next[0].panels.join(', ') || 'κανένας') + '. Μελετητές: ' + next[0].leads.map(u => u.name).join(', '));
        answerRequests(next[0], str(b.request, 40), user);
      }
      return { ok: true };
    }
    if (!x || x.deleted) throw new Stop(404, 'Δεν βρέθηκε. Ίσως έχει διαγραφεί.');
    if (POST) {
      const next = { ...x };
      let from = x;
      if ('name' in b) next.name = goodName(b.name);
      if ('addLead' in b && !x.leads.some(u => u.id === b.addLead)) next.leads = [...x.leads, goodLead(b.addLead)];
      if ('removeLead' in b) {
        next.leads = x.leads.filter(u => u.id !== b.removeLead);
        if (!next.leads.length) throw new Stop(400, 'Το έργο χρειάζεται τουλάχιστον έναν μελετητή. Τσέκαρε πρώτα κάποιον άλλον.');
      }
      if ('addPanel' in b) {
        const n = goodPanel(b.addPanel);
        if (!n.code) throw new Stop(400, 'Γράψε τον κωδικό του πίνακα');
        next.panels = goodPanels([...x.panels, n.code]).panels;
        if (n.title || n.order) next.details = [...(x.details || []), n];
        if (next.panels.length === x.panels.length) throw new Stop(409, 'Ο πίνακας υπάρχει ήδη στο έργο');
      }
      if ('setPanel' in b) { // code, name and technical order of a panel already there; was: the code it had
        const n = goodPanel(b.setPanel), was = str(b.setPanel?.was, 80) || n.code, known = n.title || n.order ? [n] : [];
        if (!x.panels.includes(was)) throw new Stop(404, 'Δεν βρέθηκε ο πίνακας');
        if (!n.code) throw new Stop(400, 'Γράψε τον κωδικό του πίνακα');
        next.panels = x.panels.map(y => y === was ? n.code : y);
        next.details = [...(x.details || []).filter(y => y.code !== was && y.code !== n.code), ...known];
        if (n.code !== was) { // what was sent under the old code follows; the project comes last, so if a file cannot be written, saving again finishes the rest
          if (x.panels.some(y => y !== was && nameKey(y) === nameKey(n.code))) throw new Stop(409, 'Υπάρχει ήδη πίνακας με αυτόν τον κωδικό');
          const here = y => y.projectId === x.id && y.panel === was, move = y => here(y) ? { ...y, panel: n.code } : y;
          from = { ...x, details: [...(x.details || []).filter(y => y.code !== n.code), ...known] }; saveProject(x, from); // the text copies look the name up here
          for (const r of [...reports.values()].filter(here)) { const moved = move(r); saveReport(moved); reports.set(r.number, moved); }
          if (tasks.some(here)) { const all = tasks.map(move); saveList('checklist.json', all); tasks = all; }
          if (materials.some(here)) { const all = materials.map(move); saveList('materials.json', all); materials = all; }
        }
      }
      if ('removePanel' in b) { next.panels = x.panels.filter(y => y !== b.removePanel); next.details = (x.details || []).filter(y => y.code !== b.removePanel); }
      if ('addTech' in b) {
        const t = users.find(u => u.id === b.addTech && u.role !== 'engineer' && !u.pending);
        if (!t) throw new Stop(400, 'Διάλεξε τεχνικό');
        if (!x.techs.some(y => y.id === t.id)) next.techs = [...x.techs, { id: t.id, name: t.name, at: Date.now() }];
      }
      if ('removeTech' in b) next.techs = x.techs.filter(y => y.id !== b.removeTech);
      if ('done' in b) { if (b.done) next.done = Date.now(); else { goodName(x.name); delete next.done; } }
      saveProject(from, next);
      const seen = { 'όνομα': y => y.name, 'μελετητές': y => y.leads.map(u => u.name).join(', '), 'τεχνικοί': y => y.techs.map(u => u.name).join(', '),
        'πίνακες': y => y.panels.map(c => { const d = y.details?.find(z => z.code === c); return [c, d?.title, d?.order].filter(Boolean).join(' / '); }).join(', ') };
      const changed = Object.entries(seen).filter(([, of]) => of(x) !== of(next)).map(([k, of]) => k + ': ' + (of(next) || 'κανένας') + ' (πριν: ' + (of(x) || 'κανένας') + ')').join('. ');
      if (!!x.done !== !!next.done) log(user, next.done ? 'Ολοκλήρωσε το έργο' : 'Άνοιξε ξανά το έργο', { project: next.name });
      if (changed) log(user, 'Άλλαξε το έργο', { project: next.name }, changed);
      return { ok: true };
    }
    if (req.method === 'DELETE') {
      const gone = () => log(user, 'Διέγραψε το έργο', { project: x.name });
      if ([...reports.values(), ...tasks, ...materials].some(y => y.projectId === x.id)) {
        saveProject(x, { ...x, done: x.done || Date.now(), deleted: { name: user.name, at: Date.now() } }); // only hidden: what was sent for it still needs its name, panels and people
        gone(); return { ok: true };
      }
      const next = projects.filter(y => y !== x);
      saveList('projects.json', next); projects = next; gone();
      return { ok: true };
    }
    throw new Stop(404, 'Δεν βρέθηκε');
  }

  if (p[0] === 'colleagues' && GET) { // what technicians and quality control see in "Atoma": everyone's profile and running projects, engineers first
    const order = ['engineer', 'quality', 'technician'];
    return users.filter(u => !u.pending && u.id !== user.id).sort((a, b) => order.indexOf(a.role) - order.indexOf(b.role))
      .map(u => ({ id: u.id, name: u.name, role: u.role, phone: u.phone || '', face: u.face || 0, projects: projects.filter(x => !x.done && (u.role === 'engineer' ? x.leads.some(l => l.id === u.id) : x.techs.some(t => t.id === u.id))).map(x => x.name) }));
  }
  if (p[0] === 'users') {
    onlyEngineer();
    if (GET) return users.map(u => ({ id: u.id, name: u.name, role: u.role, phone: u.phone || '', face: u.face || 0, pending: !!u.pending, active: sessions.some(x => x.userId === u.id), alerts: subs.some(x => x.userId === u.id) }));
    const u = users.find(x => x.id === p[1]);
    if (!u) throw new Stop(404, 'Δεν βρέθηκε');
    if (user.tester) throw new Stop(403, 'Ο δοκιμαστικός λογαριασμός δεν αλλάζει άλλους χρήστες');
    if (POST && p[2] === 'approve') {
      const b = await readBody(req, 1000);
      if (!u.pending) return { ok: true };
      u.role = goodRole(b.role); delete u.pending;
      savePrivate('users.json', users);
      return { ok: true };
    }
    if (POST && p[2] === 'code' && u.tester) throw new Stop(400, 'Ο δοκιμαστικός λογαριασμός μπαίνει μόνο με το κουμπί του');
    if (POST && p[2] === 'code') return { code: newCode(u), name: u.name };
    if (req.method === 'DELETE') {
      if (u.id === user.id) throw new Stop(400, 'Δεν μπορείς να αφαιρέσεις τον εαυτό σου');
      users = users.filter(x => x !== u); sessions = sessions.filter(x => x.userId !== u.id); subs = subs.filter(x => x.userId !== u.id);
      savePrivate('users.json', users); savePrivate('sessions.json', sessions); savePrivate('subscriptions.json', subs);
      kept = kept.filter(x => x.userId !== u.id); savePrivate('kept.json', kept);
      removeFace(u);
      return { ok: true };
    }
  }

  if (p[0] === 'push' && POST) {
    if (p[1] === 'test') return { sent: await notify([user.id], { title: 'Οι ειδοποιήσεις λειτουργούν', body: 'Θα σε ειδοποιούμε εδώ.', to: '' }) };
    if (p[1] === 'subscribe') {
      const { sub } = await readBody(req, 5000);
      let host = ''; try { const u = new URL(sub.endpoint); if (u.protocol === 'https:' && !u.port) host = u.hostname; } catch {}
      if (!PUSH_HOSTS.test(host) || typeof sub.keys?.p256dh !== 'string' || typeof sub.keys?.auth !== 'string') throw new Stop(400, 'Η συσκευή δεν υποστηρίζεται');
      subs = subs.filter(x => x.sub.endpoint !== sub.endpoint && x.session !== s.hash);
      subs.push({ userId: user.id, session: s.hash, sub: { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } } });
      savePrivate('subscriptions.json', subs);
      return { ok: true };
    }
  }
  throw new Stop(404, 'Δεν βρέθηκε');
}

const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data: blob:; style-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
  try {
    const url = new URL(req.url, 'http://x');
    if (url.pathname.startsWith('/api/')) {
      const out = await api(req, res, url);
      if (out !== undefined) { res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(out)); }
      return;
    }
    const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    if (!['GET', 'HEAD'].includes(req.method) || !publicFiles.has(name)) throw new Stop(404, 'Δεν βρέθηκε');
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(name)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(fs.readFileSync(path.join(PUBLIC, name)));
  } catch (e) {
    if (!(e instanceof Stop)) console.error(e);
    if (res.headersSent) return res.end();
    res.writeHead(e instanceof Stop ? e.code : 500, { 'Content-Type': 'application/json', ...(e.code === 413 ? { Connection: 'close' } : {}) });
    res.end(JSON.stringify({ error: e instanceof Stop ? e.message : 'Κάτι πήγε στραβά. Δοκίμασε ξανά.' }));
  }
});
server.on('error', e => {
  console.error(e.code === 'EADDRINUSE' ? `\nPort ${PORT} is in use. The app is probably already running in another window.\n` : e);
  process.exit(1);
});
server.listen(PORT, HOST, () => {
  console.log('\nPanel changes is running. Keep this window open.\n');
  console.log('  On this PC:       http://localhost:' + PORT);
  console.log('  Reports saved in: ' + DATA);
  if (!CONTACT.includes('@')) console.log('  Note: put your email in settings.txt (contact_email), Apple and Google ask for a contact for notifications.');
  const first = users.find(u => u.role === 'engineer' && !u.pending && !u.tester);
  if (TRIAL) console.log('\n  TRIAL: sign in with the buttons under the sign-in form. Nothing here touches the real app.');
  else if (!first) {
    setupCode = [...crypto.randomBytes(8)].map(b => LETTERS[b & 31]).join('');
    console.log(`\n  First start: open the app, press "Neos xristis" (new user) and enter`);
    console.log(`  this setup code: ${setupCode.slice(0, 4)}-${setupCode.slice(4)}   (it makes you the engineer)`);
  } else if (process.argv.includes('--code') || !first.password) {
    console.log(`\n  Sign in as:         ${first.name}\n  Temporary password: ${newCode(first)}   (works once, then you choose your own)`);
  }
  if (TEST) console.log('\n  TEST BUTTONS ARE ON: anyone who opens the app gets in without a password.');
  console.log('');
});
