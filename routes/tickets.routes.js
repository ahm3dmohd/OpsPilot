const express = require('express');
const router = express.Router();
const store = require('../lib/store');
const { requireLogin, requireRole, asyncHandler } = require('../middleware/auth');
const { STATUSES, PRIORITIES, CATEGORIES, STATUS_TRANSITIONS, canTransition } = require('../lib/constants');
const { detectDuplicates, summarizeForAgent } = require('../lib/duplicates');
const { suggestCategory, suggestAssignee, agentWorkloads } = require('../lib/categorize');
const { slaFor, timeInStatus } = require('../lib/sla');
const assistant = require('../lib/assistant');
const { logAction } = require('../lib/activity');
const notify = require('../lib/notify');
const filtering = require('../lib/ticketFilters');
const { slug } = require('../lib/viewHelpers');
const { paginate, hrefBuilder } = require('../lib/paginate');
const attachments = require('../lib/attachments');
const automation = require('../lib/automation');

const MAX_TITLE = 150;
const MAX_DESCRIPTION = 5000;
const MAX_COMMENT = 5000;
const PAGE_SIZE = 20;

const isStaff = (user) => user.role === 'agent' || user.role === 'manager';

function canView(ticket, user) {
  return isStaff(user) || ticket.requesterEmail === user.email;
}

// Loads :id and checks the current user may see it; renders 404/403 and
// returns null otherwise.
async function loadTicket(req, res) {
  const ticket = await store.getTicketById(req.params.id);
  if (!ticket) {
    res.status(404).render('404', { url: req.originalUrl });
    return null;
  }
  if (!canView(ticket, req.session.user)) {
    res.status(403).render('403', { title: 'Access denied' });
    return null;
  }
  return ticket;
}

function renderNew(res, { status = 200, error = null, form = {}, suggestion = null, help = null } = {}) {
  res.status(status).render('ticket-new', { error, form, suggestion, help, CATEGORIES, PRIORITIES, ACCEPT: attachments.ACCEPT });
}

function readForm(body) {
  return {
    title: (body.title || '').trim().slice(0, MAX_TITLE),
    description: (body.description || '').trim().slice(0, MAX_DESCRIPTION),
    category: CATEGORIES.includes(body.category) ? body.category : '',
    priority: PRIORITIES.includes(body.priority) ? body.priority : 'Medium',
  };
}

// ---- Filtered ticket list (agents + managers) ----
// Every number on the manager dashboard links here with its filters in
// the query string, e.g. /tickets?state=active&sla=breached.
const SORTS = {
  newest: (a, b) => new Date(b.createdAt) - new Date(a.createdAt),
  oldest: (a, b) => new Date(a.createdAt) - new Date(b.createdAt),
  sla: (a, b) => ({ breached: 0, at_risk: 1, ok: 2, met: 3 }[a.sla.overall] - { breached: 0, at_risk: 1, ok: 2, met: 3 }[b.sla.overall]),
  priority: (a, b) => PRIORITIES.indexOf(b.priority) - PRIORITIES.indexOf(a.priority),
};

router.get('/', requireRole('agent', 'manager'), asyncHandler(async (req, res) => {
  const filters = filtering.parseFilters(req.query);
  const sort = SORTS[req.query.sort] ? req.query.sort : 'newest';
  const [all, agents] = await Promise.all([store.listTickets({}), store.listUsers({ role: 'agent' })]);
  const matching = filtering.applyFilters(filtering.withSla(all), filters).sort(SORTS[sort]);
  const pg = paginate(matching.length, req.query.page, PAGE_SIZE);
  const tickets = matching.slice(pg.offset, pg.offset + pg.perPage);
  const href = hrefBuilder('/tickets', { ...filters, sort: sort === 'newest' ? '' : sort });
  const nameOf = (email) => (agents.find((a) => a.email === email) || {}).name || email;
  res.render('tickets-list', {
    tickets,
    matching: matching.length,
    pg,
    href,
    total: all.length,
    filters,
    sort,
    chips: filtering.chips(filters, { nameOf }),
    query: filtering.toQuery(filters),
    agents,
    STATUSES,
    PRIORITIES,
    CATEGORIES,
    SLA_LABELS: filtering.SLA_LABELS,
    DUP_LABELS: filtering.DUP_LABELS,
    SUGGESTION_LABELS: filtering.SUGGESTION_LABELS,
  });
}));

// ---- Create (end users only - managers have no creation UI by design) ----
router.get('/new', requireRole('end_user'), (req, res) => renderNew(res));

// "Suggest category" button: re-renders the form with the AI suggestion
// pre-selected (still editable) and any knowledge-base articles that might
// solve the problem without a ticket.
router.post('/new/suggest', requireRole('end_user'), attachments.parse, asyncHandler(async (req, res) => {
  const form = readForm(req.body);
  if (!form.title && !form.description) {
    return renderNew(res, { status: 400, error: 'Type a title or description first.', form });
  }
  const suggestion = await suggestCategory(form);
  if (suggestion) form.category = suggestion.category;
  const help = await assistant.ask(`${form.title}\n${form.description}`, req.session.user);
  renderNew(res, { form, suggestion, help });
}));

// Same suggestion as JSON, for the new-ticket form's live check. The form
// stays put, so chosen files aren't lost the way a page reload loses them.
router.post('/new/suggest.json', requireRole('end_user'), asyncHandler(async (req, res) => {
  const form = readForm(req.body);
  if ((form.title + form.description).length < 10) return res.json({ suggestion: null, articles: [], ownTickets: [] });
  const [suggestion, help] = await Promise.all([
    suggestCategory(form),
    assistant.ask(`${form.title}\n${form.description}`, req.session.user),
  ]);
  res.json({
    suggestion: suggestion ? { category: suggestion.category, method: suggestion.method } : null,
    articles: help.articles.map((a) => ({ articleId: a.articleId, title: a.title, body: a.body })),
    ownTickets: help.ownTickets.map((t) => ({ ticketId: t.ticketId, title: t.title, status: t.status })),
  });
}));

router.post('/', requireRole('end_user'), attachments.parse,asyncHandler(async (req, res) => {
  const form = readForm(req.body);
  if (req.uploadError) return renderNew(res, { status: 400, error: req.uploadError, form });
  if (!form.title || !form.description) {
    return renderNew(res, { status: 400, error: 'Title and description are required.', form });
  }
  const fileErrors = attachments.validate(req.files);
  if (fileErrors.length) return renderNew(res, { status: 400, error: fileErrors.join(' '), form });
  const user = req.session.user;
  // Record what the suggester proposed (if it was used), so the report can
  // measure how often people kept or changed the suggestion.
  let categorySuggestion = null;
  if (req.body.suggestedCategory && CATEGORIES.includes(req.body.suggestedCategory)) {
    categorySuggestion = {
      suggested: req.body.suggestedCategory,
      method: req.body.suggestionMethod === 'ai' ? 'ai' : 'keyword',
      accepted: req.body.suggestedCategory === (form.category || 'General'),
    };
  }
  const ticket = await store.createTicket({
    title: form.title,
    description: form.description,
    category: form.category || 'General',
    priority: form.priority,
    requesterEmail: user.email,
    requesterName: user.name,
    categorySuggestion,
  });
  await logAction(user, 'ticket.create', { ticketId: ticket.ticketId, category: ticket.category, priority: ticket.priority });
  if (req.files.length) {
    const saved = await attachments.save(req.files, user);
    await store.addAttachments(ticket.ticketId, saved);
    await logAction(user, 'ticket.attachment.add', { ticketId: ticket.ticketId, files: saved.map((a) => a.name) });
  }
  await notify.ticketCreated(ticket, user);
  await automation.applyOnCreate(ticket);

  // Duplicate detection runs before redirecting so staff see results on
  // the first page load. It never throws, and its embeddings call has a
  // 10s timeout, so it can't block or break ticket creation.
  try {
    const dup = await detectDuplicates(ticket.ticketId);
    if (dup) {
      await logAction(user, 'ticket.duplicates', {
        ticketId: ticket.ticketId,
        ai: dup.ai.status === 'ok' ? dup.ai.matches.map((m) => m.ticketId) : dup.ai.status,
        baseline: dup.baseline.matches.map((m) => m.ticketId),
      });
    }
  } catch (err) {
    console.error('Duplicate detection failed:', err.message);
  }
  res.redirect(`/tickets/${ticket.ticketId}`);
}));

// ---- View ----
router.get('/:id', requireLogin, asyncHandler(async (req, res) => {
  const ticket = await loadTicket(req, res);
  if (!ticket) return;
  const user = req.session.user;
  const staff = isStaff(user);
  const uploadErrors = req.session.uploadErrors || [];
  delete req.session.uploadErrors;
  res.render('ticket-show', {
    ticket,
    STATUSES,
    nextStatuses: STATUS_TRANSITIONS[ticket.status] || [],
    sla: slaFor(ticket),
    timeInStatus: timeInStatus(ticket),
    // Duplicate results, assignee suggestion and workloads are staff-only:
    // they reveal other people's tickets.
    showDuplicates: staff,
    dupSummary: staff ? await summarizeForAgent(ticket.duplicates, store.getTicketById) : null,
    suggestedAssignee: staff && !ticket.assigneeEmail ? await suggestAssignee() : null,
    agents: user.role === 'manager' && !ticket.assigneeEmail ? await agentWorkloads() : [],
    flash: req.query.msg || null,
    done: req.query.done || null,
    uploadErrors,
    canned: staff ? await store.listCanned() : [],
    ACCEPT: attachments.ACCEPT,
    INLINE: attachments.INLINE,
    MAX_FILES: attachments.MAX_FILES_PER_TICKET,
  });
}));

// ---- Agent / manager actions ----
router.post('/:id/claim', requireRole('agent'), asyncHandler(async (req, res) => {
  const user = req.session.user;
  const { ticket, reason } = await store.claimTicket(req.params.id, user);
  if (reason === 'not_found') return res.status(404).render('404', { url: req.originalUrl });
  if (reason === 'already_claimed') {
    return res.redirect(`/tickets/${req.params.id}?msg=already_claimed`);
  }
  await logAction(user, 'ticket.claim', { ticketId: ticket.ticketId });
  await notify.ticketClaimed(ticket, user);
  res.redirect(`/tickets/${ticket.ticketId}?done=claimed`);
}));

// Managers can hand an unassigned ticket to a specific agent (e.g. the
// lowest-workload suggestion).
router.post('/:id/assign', requireRole('manager'), asyncHandler(async (req, res) => {
  const user = req.session.user;
  const agent = await store.findUserByEmail(req.body.agentEmail);
  if (!agent || agent.role !== 'agent' || agent.active === false) return res.status(400).render('400', { message: 'That agent does not exist. Pick someone from the list and try again.' });
  const { ticket, reason } = await store.claimTicket(req.params.id, agent);
  if (reason === 'not_found') return res.status(404).render('404', { url: req.originalUrl });
  if (reason === 'already_claimed') {
    return res.redirect(`/tickets/${req.params.id}?msg=already_claimed`);
  }
  await logAction(user, 'ticket.assign', { ticketId: ticket.ticketId, agentEmail: agent.email });
  await notify.ticketAssigned(ticket, user);
  res.redirect(`/tickets/${ticket.ticketId}?done=assigned`);
}));

router.post('/:id/status', requireRole('agent', 'manager'), asyncHandler(async (req, res) => {
  const { status } = req.body;
  if (!STATUSES.includes(status)) return res.status(400).render('400', { message: 'That is not a valid status. Pick one from the list and try again.' });
  const existing = await store.getTicketById(req.params.id);
  if (!existing) return res.status(404).render('404', { url: req.originalUrl });
  if (!canTransition(existing.status, status)) {
    return res.redirect(`/tickets/${existing.ticketId}?msg=bad_transition`);
  }
  const user = req.session.user;
  const now = new Date();
  const set = { status };
  if (!existing.firstResponseAt) set.firstResponseAt = now;
  if (status === 'Resolved') set.resolvedAt = now;
  if (status === 'In Progress' && existing.status === 'Resolved') set.resolvedAt = null; // re-opened
  // Conditional on the status we checked, so two people changing it at
  // once can't skip a step.
  const ticket = await store.updateTicket(existing.ticketId, {
    set,
    push: { statusHistory: { status, at: now, byEmail: user.email } },
    where: { status: existing.status },
  });
  if (!ticket) return res.redirect(`/tickets/${existing.ticketId}?msg=changed`);
  await logAction(user, 'ticket.status', { ticketId: ticket.ticketId, from: existing.status, to: status });
  await notify.statusChanged(ticket, user, existing.status);
  // ?done= (not ?msg=, which is for problems) lets the page celebrate.
  res.redirect(`/tickets/${ticket.ticketId}?done=${encodeURIComponent(slug(status))}`);
}));

// Re-runs both duplicate methods (e.g. for seed tickets, which have no
// stored results, or after the threshold changed).
router.post('/:id/duplicates', requireRole('agent', 'manager'), asyncHandler(async (req, res) => {
  const existing = await store.getTicketById(req.params.id);
  if (!existing) return res.status(404).render('404', { url: req.originalUrl });
  await detectDuplicates(existing.ticketId);
  await logAction(req.session.user, 'ticket.duplicates.rerun', { ticketId: existing.ticketId });
  res.redirect(`/tickets/${existing.ticketId}#duplicates`);
}));

// ---- Attachments ----
// Anyone who can see the ticket can add files to it and download them.
router.post('/:id/attachments', requireLogin, attachments.parse, asyncHandler(async (req, res) => {
  const existing = await loadTicket(req, res);
  if (!existing) return;
  const back = (msg) => res.redirect(`/tickets/${existing.ticketId}?msg=${msg}#files`);
  if (req.uploadError) return back('upload_failed');
  if (existing.status === 'Closed') return back('closed');
  if (req.files.length === 0) return back('no_file');
  const errors = attachments.validate(req.files, (existing.attachments || []).length);
  if (errors.length) {
    req.session.uploadErrors = errors;
    return back('upload_rejected');
  }
  const user = req.session.user;
  const saved = await attachments.save(req.files, user);
  await store.addAttachments(existing.ticketId, saved);
  await logAction(user, 'ticket.attachment.add', { ticketId: existing.ticketId, files: saved.map((a) => a.name) });
  await notify.attached(existing, user, saved.length);
  res.redirect(`/tickets/${existing.ticketId}?done=attached#files`);
}));

router.get('/:id/attachments/:attId', requireLogin, asyncHandler(async (req, res) => {
  const ticket = await loadTicket(req, res);
  if (!ticket) return;
  const meta = (ticket.attachments || []).find((a) => a.id === req.params.attId);
  if (!meta || !attachments.send(res, meta)) return res.status(404).render('404', { url: req.originalUrl });
}));

// ---- Comments (requester, any agent, any manager) ----
router.post('/:id/comment', requireLogin, asyncHandler(async (req, res) => {
  const existing = await loadTicket(req, res);
  if (!existing) return;
  const body = (req.body.body || '').trim().slice(0, MAX_COMMENT);
  if (!body) return res.redirect(`/tickets/${existing.ticketId}`);
  const user = req.session.user;
  const now = new Date();
  const set = {};
  if (isStaff(user) && !existing.firstResponseAt) set.firstResponseAt = now;
  const ticket = await store.updateTicket(existing.ticketId, {
    set,
    push: { comments: { authorEmail: user.email, authorName: user.name, authorRole: user.role, body, createdAt: now } },
  });
  await logAction(user, 'ticket.comment', { ticketId: ticket.ticketId });
  await notify.commented(ticket, user);
  res.redirect(`/tickets/${ticket.ticketId}?done=commented#activity`);
}));

module.exports = router;
