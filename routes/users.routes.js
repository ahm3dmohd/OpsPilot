// User management (managers only): add people, change roles, switch accounts
// off and on, set a temporary password. Every change is audit-logged.
const crypto = require('crypto');
const express = require('express');
const router = express.Router();
const store = require('../lib/store');
const { ROLES } = require('../lib/constants');
const { requireRole, asyncHandler } = require('../middleware/auth');
const { logAction } = require('../lib/activity');

const MIN_PASSWORD = 8;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ROLE_LABELS = { end_user: 'End user', agent: 'Agent', manager: 'Manager' };

// No look-alike characters (0/O, 1/l), so a password read out loud survives.
function tempPassword() {
  const alphabet = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from(crypto.randomBytes(12), (b) => alphabet[b % alphabet.length]).join('');
}

// One-time message kept in the session, so a temporary password never
// appears in a URL or the browser history.
function flash(req, message, extra = {}) {
  req.session.userFlash = { message, ...extra };
}

async function buildRows() {
  const [users, tickets] = await Promise.all([store.listUsers({}), store.listTickets({})]);
  return users.map((u) => ({
    ...u,
    active: u.active !== false,
    openAssigned: tickets.filter((t) => t.assigneeEmail === u.email && (t.status === 'Open' || t.status === 'In Progress')).length,
    reported: tickets.filter((t) => t.requesterEmail === u.email).length,
  }));
}

router.get('/', requireRole('manager'), asyncHandler(async (req, res) => {
  const rows = await buildRows();
  const message = req.session.userFlash || null;
  delete req.session.userFlash;
  res.render('users', { rows, ROLES, ROLE_LABELS, message, formError: null, form: {} });
}));

async function renderWithError(req, res, error, form) {
  const rows = await buildRows();
  res.status(400).render('users', { rows, ROLES, ROLE_LABELS, message: null, formError: error, form });
}

router.post('/', requireRole('manager'), asyncHandler(async (req, res) => {
  const name = ((req.body.name || '') + '').trim().slice(0, 100);
  const email = ((req.body.email || '') + '').trim().toLowerCase().slice(0, 200);
  const role = ROLES.includes(req.body.role) ? req.body.role : 'end_user';
  const typed = ((req.body.password || '') + '').trim();
  const form = { name, email, role };
  if (!name || !email) return renderWithError(req, res, 'Name and email are required.', form);
  if (!EMAIL_RE.test(email)) return renderWithError(req, res, 'That does not look like an email address.', form);
  if (typed && typed.length < MIN_PASSWORD) return renderWithError(req, res, `A password needs at least ${MIN_PASSWORD} characters, or leave it empty to generate one.`, form);
  if (await store.findUserByEmail(email)) return renderWithError(req, res, 'An account with that email already exists.', form);
  const password = typed || tempPassword();
  await store.createUser({ name, email, password, role });
  await logAction(req.session.user, 'user.create', { email, role });
  flash(req, `Created ${name} (${ROLE_LABELS[role]}).`, { email, password });
  res.redirect('/users');
}));

// Looks up the target of an action. Managers can't change their own
// account here: it stops the last manager locking everyone out.
async function target(req, res) {
  const user = await store.findUserByEmail(((req.body.email || '') + '').toLowerCase());
  if (!user) {
    res.status(404).render('404', { url: req.originalUrl });
    return null;
  }
  if (user.email === req.session.user.email) {
    flash(req, 'You cannot change your own role or status here, so a manager can never lock themselves out. Ask another manager.');
    res.redirect('/users');
    return null;
  }
  return user;
}

router.post('/role', requireRole('manager'), asyncHandler(async (req, res) => {
  const user = await target(req, res);
  if (!user) return;
  if (!ROLES.includes(req.body.role)) return res.status(400).render('400', { message: 'That is not a valid role.' });
  if (user.role !== req.body.role) {
    await store.updateUser(user.email, { role: req.body.role });
    await logAction(req.session.user, 'user.role', { email: user.email, from: user.role, to: req.body.role });
    flash(req, `${user.name} is now ${ROLE_LABELS[req.body.role].toLowerCase()}.`);
  }
  res.redirect('/users');
}));

router.post('/active', requireRole('manager'), asyncHandler(async (req, res) => {
  const user = await target(req, res);
  if (!user) return;
  const active = req.body.active === 'true';
  await store.updateUser(user.email, { active });
  await logAction(req.session.user, active ? 'user.enable' : 'user.disable', { email: user.email });
  flash(req, active ? `${user.name} can log in again.` : `${user.name} is switched off and was logged out. Their tickets stay as they are.`);
  res.redirect('/users');
}));

router.post('/reset', requireRole('manager'), asyncHandler(async (req, res) => {
  const user = await target(req, res);
  if (!user) return;
  const password = tempPassword();
  await store.setPassword(user.email, password);
  await logAction(req.session.user, 'user.password.set', { email: user.email });
  flash(req, `Temporary password set for ${user.name}.`, { email: user.email, password });
  res.redirect('/users');
}));

module.exports = router;
