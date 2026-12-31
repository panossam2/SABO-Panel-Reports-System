'use strict';
// The beta version, for others to try the app (node server.js --beta), starts with a copy of what the real app has now.
// It is copied once, and again with --reset; nothing goes back to the real app. Chats, feedback, history, deleted reports,
// passwords, PINs and phone numbers are not copied, because anyone with the beta's address can get in.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const read = (file, empty) => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : empty;
const write = (file, v) => fs.writeFileSync(file, JSON.stringify(v, null, 1));
module.exports = (from, to, leaveOut) => { // from, to: { data, private }
  if (fs.existsSync(from.data)) for (const x of fs.readdirSync(from.data)) if (!leaveOut.includes(x) && !/^desktop\.ini$|\.tmp$/i.test(x)) fs.cpSync(path.join(from.data, x), path.join(to.data, x), { recursive: true });
  const ready = [['Μελετητής Beta', 'engineer'], ['Τεχνικός Beta', 'technician'], ['Ποιοτικός Έλεγχος Beta', 'quality']].map(([name, role]) => ({ id: crypto.randomUUID(), name, role })); // the accounts behind the sign-in buttons
  const people = read(path.join(from.private, 'users.json'), []).filter(u => !u.pending).map(({ id, name, role, face, faceFile }) => ({ id, name, role, ...(faceFile && { face, faceFile }) }));
  write(path.join(to.private, 'last-number.json'), read(path.join(from.private, 'last-number.json'), { n: 0 }));
  const list = path.join(to.data, 'projects.json'), [engineer, ...others] = ready, name = u => ({ id: u.id, name: u.name }), at = Date.now();
  const projects = read(list, []).map(({ lead, ...p }) => ({ ...p, leads: p.leads || [lead] }));
  // in every running project, so that they see its reports as the people of the project do
  if (projects.length) write(list, projects.map(p => p.done ? p : { ...p, leads: [...p.leads, name(engineer)], techs: [...(p.techs || []), ...others.map(u => ({ ...name(u), at }))] }));
  write(path.join(to.private, 'users.json'), [...ready, ...people]); // last: with it the copy is complete
  return projects.length;
};
