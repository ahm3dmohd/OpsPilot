const express = require('express');
const router = express.Router();
const store = require('../lib/store');
const { requireLogin, asyncHandler } = require('../middleware/auth');
const { paginate, hrefBuilder } = require('../lib/paginate');

const PAGE_SIZE = 25;

router.get('/', requireLogin, asyncHandler(async (req, res) => {
  const email = req.session.user.email;
  const pg = paginate((await store.listNotificationsPage(email, 1, 1)).total, req.query.page, PAGE_SIZE);
  const { items: notifications } = await store.listNotificationsPage(email, pg.page, PAGE_SIZE);
  res.render('notifications', { notifications, pg, href: hrefBuilder('/notifications') });
}));

// Opening a notification marks it read, then goes to its ticket.
router.post('/:id/open', requireLogin, asyncHandler(async (req, res) => {
  const n = await store.markNotificationRead(req.params.id, req.session.user.email);
  if (!n) return res.status(404).render('404', { url: req.originalUrl });
  res.redirect(n.ticketId ? `/tickets/${n.ticketId}` : '/notifications');
}));

router.post('/read-all', requireLogin, asyncHandler(async (req, res) => {
  await store.markAllNotificationsRead(req.session.user.email);
  res.redirect('/notifications');
}));

module.exports = router;
