// Automation page (managers only): auto-assign and auto-escalate rules,
// plus the canned replies agents can insert into comments.
const express = require('express');
const router = express.Router();
const store = require('../lib/store');
const automation = require('../lib/automation');
const { CATEGORIES } = require('../lib/constants');
const { requireRole, asyncHandler } = require('../middleware/auth');
const { logAction } = require('../lib/activity');

const MAX_TITLE = 80;
const MAX_BODY = 2000;

const flash = (req, message, error = false) => {
  req.session.autoFlash = { message, error };
};

router.get('/', requireRole('manager'), asyncHandler(async (req, res) => {
  const [config, agents, canned, recent] = await Promise.all([
    automation.getConfig(),
    store.listUsers({ role: 'agent' }, { activeOnly: true }),
    store.listCanned(),
    store.listAuditPage(1, 100),
  ]);
  const message = req.session.autoFlash || null;
  delete req.session.autoFlash;
  res.render('automation', {
    config,
    agents,
    canned,
    CATEGORIES,
    message,
    activity: recent.entries.filter((e) => e.action.startsWith('automation.')).slice(0, 10),
  });
}));

router.post('/rules', requireRole('manager'), asyncHandler(async (req, res) => {
  const agents = await store.listUsers({ role: 'agent' }, { activeOnly: true });
  const byCategory = {};
  CATEGORIES.forEach((c) => {
    byCategory[c] = req.body[`cat_${c}`] || '';
  });
  const config = await automation.saveConfig({
    autoAssignEnabled: req.body.autoAssignEnabled === 'on',
    mode: req.body.mode,
    byCategory,
    autoEscalateEnabled: req.body.autoEscalateEnabled === 'on',
  }, agents);
  await logAction(req.session.user, 'automation.update', {
    autoAssign: config.autoAssign.enabled ? config.autoAssign.mode : 'off',
    autoEscalate: config.autoEscalate.enabled ? 'on' : 'off',
  });
  flash(req, 'Rules saved.');
  res.redirect('/automation');
}));

// Runs the escalation check now instead of waiting for the next minute.
router.post('/run', requireRole('manager'), asyncHandler(async (req, res) => {
  const config = await automation.getConfig();
  if (!config.autoEscalate.enabled) {
    flash(req, 'Auto-escalate is off. Turn it on and save first.', true);
    return res.redirect('/automation');
  }
  const done = await automation.escalateOverdue();
  flash(req, done.length ? `Raised the priority of ${done.length} ticket${done.length === 1 ? '' : 's'}: ${done.map((t) => t.ticketId).join(', ')}.` : 'No ticket needs escalating right now.');
  res.redirect('/automation');
}));

function readReply(body) {
  return {
    title: ((body.title || '') + '').trim().slice(0, MAX_TITLE),
    body: ((body.body || '') + '').trim().slice(0, MAX_BODY),
  };
}

router.post('/canned', requireRole('manager'), asyncHandler(async (req, res) => {
  const reply = readReply(req.body);
  if (!reply.title || !reply.body) {
    flash(req, 'A saved reply needs both a title and some text.', true);
    return res.redirect('/automation#canned');
  }
  const created = await store.createCanned({ ...reply, createdByEmail: req.session.user.email });
  await logAction(req.session.user, 'canned.create', { replyId: created.replyId });
  flash(req, `Saved "${created.title}".`);
  res.redirect('/automation#canned');
}));

router.post('/canned/:id', requireRole('manager'), asyncHandler(async (req, res) => {
  const reply = readReply(req.body);
  if (!reply.title || !reply.body) {
    flash(req, 'A saved reply needs both a title and some text.', true);
    return res.redirect('/automation#canned');
  }
  const updated = await store.updateCanned(req.params.id, reply);
  if (!updated) return res.status(404).render('404', { url: req.originalUrl });
  await logAction(req.session.user, 'canned.update', { replyId: updated.replyId });
  flash(req, `Updated "${updated.title}".`);
  res.redirect('/automation#canned');
}));

router.post('/canned/:id/delete', requireRole('manager'), asyncHandler(async (req, res) => {
  const removed = await store.deleteCanned(req.params.id);
  if (!removed) return res.status(404).render('404', { url: req.originalUrl });
  await logAction(req.session.user, 'canned.delete', { replyId: req.params.id });
  flash(req, 'Deleted.');
  res.redirect('/automation#canned');
}));

module.exports = router;
