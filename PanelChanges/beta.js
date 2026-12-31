'use strict';
// The examples of the beta version, for people trying the app (node server.js --beta). They go in through the app itself, so they follow its rules.
const crypto = require('crypto');
module.exports = async base => {
  const id = () => crypto.randomBytes(16).toString('hex');
  const enter = async role => {
    const res = await fetch(base + '/api/trial', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ role }) });
    if (!res.ok) throw new Error('sign-in: ' + res.status);
    const cookie = res.headers.getSetCookie().map(x => x.split(';')[0]).join('; ');
    const call = async (path, body) => {
      const r = await fetch(base + '/api/' + path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify(body) } : { headers: { cookie } }), data = await r.json();
      if (!r.ok) throw new Error(path + ': ' + data.error);
      return data;
    };
    return { call, me: await call('me') };
  };
  const e = await enter('engineer'), t = await enter('technician'), q = await enter('quality');
  if ((await e.call('projects')).length) return false; // already there
  const pump = { projectId: id() }, hotel = { projectId: id() }, A = 'K04813-0001', B = 'K04813-0002', C = 'K05025-0001';
  await e.call('projects', { id: pump.projectId, name: 'Αντλιοστάσιο (παράδειγμα)', leadIds: [e.me.id], panels: [{ code: A, title: '10BJH81', order: 'Τ12345' }, { code: B, title: '10BJH82', order: 'Τ12346' }] });
  await e.call('projects', { id: hotel.projectId, name: 'Ξενοδοχείο, κτίριο Β (παράδειγμα)', leadIds: [e.me.id], panels: [{ code: C, title: 'Κουζίνα', order: 'Τ12410' }, { code: 'K05025-0002', title: 'Λεβητοστάσιο', order: '' }] });
  for (const [where, panel, text, team] of [[pump, A, 'Σφίξιμο ζυγών με ροπόκλειδο', [t]], [pump, A, 'Ετικέτες στις κλέμες -X1 και -X2', [t, q]], [pump, B, 'Έλεγχος συνέχειας γείωσης στην πόρτα', [q]], [hotel, C, 'Τοποθέτηση καλύμματος στη ράγα 3', [t]]])
    await e.call('tasks', { id: id(), ...where, panel, text, team: team.map(x => x.me.id) });
  for (const [who, where, panel, qty, name] of [[t, pump, B, '12', 'Κλέμα γείωσης 4 mm²'], [t, pump, A, '2', 'Ρελέ ισχύος 3P 25A, πηνίο 230V'], [q, hotel, C, '3', 'Ενδεικτική λυχνία πράσινη 24V']])
    await who.call('materials', { id: id(), ...where, panel, qty, name });
  const report = { clientId: '', kind: 'change', sub: '', tag: '', was: '', now: '', why: '', reason: '', stage: '', photos: [] };
  await t.call('reports', { ...report, clientId: id(), ...pump, panel: A, sub: 'wiring', now: 'Η κλέμα 14 στη -X2 ήταν πιασμένη, σύνδεσα στη 16.' });
  await t.call('reports', { ...report, clientId: id(), ...pump, panel: B, kind: 'problem', reason: 'Δεν χωράει', now: 'Ο διακόπτης -Q3 δεν χωράει στη ράγα μαζί με το θερμικό. Λείπουν περίπου 20 mm.' });
  await q.call('reports', { ...report, clientId: id(), ...hotel, panel: C, sub: 'device', stage: 'stopped', now: 'Ρελέ ισχύος 3P 32A αντί για 25A, άλλος κατασκευαστής.' });
  await t.call('chat/' + e.me.id, { id: id(), text: 'Καλημέρα, ήρθε ο διακόπτης για τον δεύτερο πίνακα;', photos: [] });
  await e.call('chat/' + t.me.id, { id: id(), text: 'Έρχεται αύριο το πρωί.', photos: [] });
  return true;
};
