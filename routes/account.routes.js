// "My account": change your own password, choose whether to get email.
const express = require('express');
const router = express.Router();
const store = require('../lib/store');
const mailer = require('../lib/mailer');
const { requireLogin, asyncHandler } = require('../middleware/auth');
const { logAction } = require('../lib/activity');

const MIN_PASSWORD = 8;

async function render(req, res, { status = 200, error = null } = {}) {
  const user = await store.findUserByEmail(req.session.user.email);
  res.status(status).render('account', {
    user,
    error,
    done: req.query.done || null,
    mailOn: mailer.isConfigured(),
  });
}

router.get('/', requireLogin, asyncHandler((req, res) => render(req, res)));

router.post('/password', requireLogin, asyncHandler(async (req, res) => {
  const user = await store.findUserByEmail(req.session.user.email);
  const { current, password, confirm } = req.body;
  if (!(await store.checkPassword(user, current))) return render(req, res, { status: 400, error: 'Your current password is not right.' });
  if (!password || password.length < MIN_PASSWORD) return render(req, res, { status: 400, error: `The new password needs at least ${MIN_PASSWORD} characters.` });
  if (password !== confirm) return render(req, res, { status: 400, error: 'The two new passwords do not match.' });
  if (password === current) return render(req, res, { status: 400, error: 'Pick a password you have not used just now.' });
  await store.setPassword(user.email, password);
  await logAction(user, 'user.password.change', {});
  res.redirect('/account?done=password');
}));

router.post('/notifications', requireLogin, asyncHandler(async (req, res) => {
  const on = req.body.emailNotifications === 'on';
  await store.updateUser(req.session.user.email, { emailNotifications: on });
  res.redirect('/account?done=notifications');
}));

module.exports = router;
