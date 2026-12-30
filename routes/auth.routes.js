const crypto = require('crypto');
const express = require('express');
const router = express.Router();
const store = require('../lib/store');
const { ROLES } = require('../lib/constants');
const { asyncHandler } = require('../middleware/auth');
const { logAction } = require('../lib/activity');
const mailer = require('../lib/mailer');

const MIN_PASSWORD = 8;
const RESET_MINUTES = 60;
const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex');

// Where people land after logging in or signing up. The dashboard is still
// at /dashboard (sidebar link); change this one line to switch the landing page.
const HOME = '/assistant';

// Public sign-up creates End User accounts only - otherwise anyone could
// make themselves a manager. Set ALLOW_ROLE_SELECT_ON_REGISTER=true to
// bring back the role picker for demos.
function selectableRoles() {
  return process.env.ALLOW_ROLE_SELECT_ON_REGISTER === 'true' ? ROLES : ['end_user'];
}

// Swap in a fresh session ID on login/sign-up, so a session ID planted
// before login (session fixation) can't be used to ride the new login.
function startSession(req, user) {
  return new Promise((resolve, reject) => {
    req.session.regenerate((err) => {
      if (err) return reject(err);
      req.session.user = { name: user.name, email: user.email, role: user.role };
      req.session.save((saveErr) => (saveErr ? reject(saveErr) : resolve()));
    });
  });
}

router.get('/login', (req, res) => {
  if (req.session.user) return res.redirect(HOME);
  const info = req.query.reset ? 'Your password was changed. Log in with the new one.' : null;
  res.render('login', { error: null, info, email: '' });
});

router.post('/login', asyncHandler(async (req, res) => {
  const { email, password } = req.body;
  const user = await store.findUserByEmail(email);
  // Same message whether the email or the password is wrong, so the form
  // can't be used to find out which emails have accounts.
  if (!user || !(await store.checkPassword(user, password))) {
    return res.status(401).render('login', { error: 'Incorrect email or password.', info: null, email: email || '' });
  }
  // Checked after the password, so only someone who knows it learns the
  // account is disabled.
  if (user.active === false) {
    return res.status(403).render('login', { error: 'This account is disabled. Ask a manager to turn it back on.', info: null, email: email || '' });
  }
  await startSession(req, user);
  await logAction(user, 'user.login', {});
  res.redirect(HOME);
}));

router.get('/register', (req, res) => {
  if (req.session.user) return res.redirect(HOME);
  res.render('register', { error: null, roles: selectableRoles() });
});

router.post('/register', asyncHandler(async (req, res) => {
  const { name, email, password } = req.body;
  const roles = selectableRoles();
  const role = roles.includes(req.body.role) ? req.body.role : 'end_user';
  const fail = (error) => res.status(400).render('register', { error, roles });
  if (!name || !name.trim() || !email || !password) return fail('All fields are required.');
  if (password.length < MIN_PASSWORD) return fail(`Password must be at least ${MIN_PASSWORD} characters.`);
  if (await store.findUserByEmail(email)) return fail('An account with that email already exists.');
  const user = await store.createUser({ name: name.trim(), email, password, role });
  await startSession(req, user);
  await logAction(user, 'user.register', { role });
  res.redirect(HOME);
}));

// ---- Forgot / reset password ----
// The reply is the same whether or not the email has an account, so the
// form can't be used to find out who has one. Only a SHA-256 of the emailed
// token is stored, and it works once, for an hour.
const forgotLog = new Map();
function tooManyForgot(key) {
  const now = Date.now();
  const recent = (forgotLog.get(key) || []).filter((t) => now - t < 15 * 60 * 1000);
  if (recent.length >= 5) return true;
  recent.push(now);
  forgotLog.set(key, recent);
  return false;
}

router.get('/forgot', (req, res) => {
  if (req.session.user) return res.redirect('/account');
  res.render('forgot', { sent: false, error: null, email: '' });
});

router.post('/forgot', asyncHandler(async (req, res) => {
  const email = ((req.body.email || '') + '').trim().toLowerCase().slice(0, 200);
  if (!email) return res.status(400).render('forgot', { sent: false, error: 'Enter the email you registered with.', email: '' });
  if (!tooManyForgot(`${req.ip}|${email}`)) {
    const user = await store.findUserByEmail(email);
    if (user && user.active !== false) {
      const token = crypto.randomBytes(32).toString('hex');
      await store.setResetToken(user.email, hashToken(token), new Date(Date.now() + RESET_MINUTES * 60 * 1000));
      const link = `${mailer.appUrl()}/reset/${token}`;
      await logAction(user, 'user.password.forgot', {});
      if (mailer.isConfigured()) {
        await mailer.send({
          to: user.email,
          subject: 'Reset your OpsPilot password',
          text: `Someone asked to reset the password for this OpsPilot account.\n\nChoose a new password here (the link works once, for ${RESET_MINUTES} minutes):\n${link}\n\nIf that was not you, ignore this email and your password stays the same.`,
        });
      } else if (process.env.NODE_ENV !== 'production') {
        console.log(`[dev] Email is off. Password reset link for ${user.email}: ${link}`);
      }
    }
  }
  res.render('forgot', { sent: true, error: null, email });
}));

async function userForToken(token) {
  if (!/^[a-f0-9]{64}$/.test(token || '')) return null;
  return store.findUserByResetToken(hashToken(token));
}

router.get('/reset/:token', asyncHandler(async (req, res) => {
  res.set({ 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' }); // the token is in the URL
  const user = await userForToken(req.params.token);
  res.status(user ? 200 : 400).render('reset', { valid: !!user, error: null, token: req.params.token });
}));

router.post('/reset/:token', asyncHandler(async (req, res) => {
  const user = await userForToken(req.params.token);
  if (!user) return res.status(400).render('reset', { valid: false, error: null, token: req.params.token });
  const { password, confirm } = req.body;
  const fail = (error) => res.status(400).render('reset', { valid: true, error, token: req.params.token });
  if (!password || password.length < MIN_PASSWORD) return fail(`Use at least ${MIN_PASSWORD} characters.`);
  if (password !== confirm) return fail('The two passwords do not match.');
  await store.setPassword(user.email, password);
  await logAction(user, 'user.password.reset', {});
  res.redirect('/login?reset=1');
}));

router.post('/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/login'));
});

module.exports = router;
