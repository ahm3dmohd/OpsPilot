const express = require('express');
const router = express.Router();
const store = require('../lib/store');
const { requireRole, asyncHandler } = require('../middleware/auth');
const { runEvaluation } = require('../lib/evaluation');
const { toCsv } = require('../lib/csv');
const { logAction } = require('../lib/activity');
const filtering = require('../lib/ticketFilters');
const { paginate, hrefBuilder } = require('../lib/paginate');
const { buildAgentReport } = require('../lib/agentReport');

// ---- Audit log (managers only) ----
const AUDIT_PAGE_SIZE = 50;

router.get('/audit', requireRole('manager'), asyncHandler(async (req, res) => {
  const first = paginate((await store.listAuditPage(1, 1)).total, req.query.page, AUDIT_PAGE_SIZE);
  const [{ entries }, integrity] = await Promise.all([store.listAuditPage(first.page, AUDIT_PAGE_SIZE), store.verifyAudit()]);
  res.render('audit', { entries, integrity, pg: first, href: hrefBuilder('/audit') });
}));

// ---- AI-vs-baseline evaluation (managers only) ----
// Same computation as `npm run evaluate`, on the fixed seed + held-out
// sets, so supervisors can see the measured result without a terminal.
router.get('/evaluation', requireRole('manager'), asyncHandler(async (req, res) => {
  res.render('evaluation', { r: await runEvaluation() });
}));

// ---- CSV export (managers only) ----
// Takes the same filters as the /tickets list, so "Export these" on a
// filtered list downloads exactly those rows. No filters = all tickets.
const hoursBetween = (a, b) => (a && b ? Math.round(((new Date(b) - new Date(a)) / 3600000) * 10) / 10 : '');

router.get('/reports/tickets.csv', requireRole('manager'), asyncHandler(async (req, res) => {
  const now = new Date();
  const filters = filtering.parseFilters(req.query);
  const tickets = filtering.applyFilters(filtering.withSla(await store.listTickets({}), now), filters);
  const headers = [
    'ticketId', 'title', 'description', 'category', 'priority', 'status',
    'requesterName', 'requesterEmail', 'assigneeName', 'assigneeEmail',
    'createdAt', 'updatedAt', 'firstResponseAt', 'resolvedAt',
    'hoursToFirstResponse', 'hoursToResolve', 'slaFirstResponse', 'slaResolution', 'slaOverall',
    'comments', 'aiStatus', 'aiMatches', 'baselineMatches',
    'categorySuggested', 'categorySuggestionMethod', 'categorySuggestionAccepted',
  ];
  const rows = tickets.map((t) => {
    const { sla } = t;
    const d = t.duplicates;
    const s = t.categorySuggestion;
    const list = (r) => (r && r.status === 'ok' ? r.matches.map((m) => `${m.ticketId} (${m.score})`).join('; ') : '');
    return [
      t.ticketId, t.title, t.description, t.category, t.priority, t.status,
      t.requesterName, t.requesterEmail, t.assigneeName, t.assigneeEmail,
      t.createdAt, t.updatedAt, t.firstResponseAt, t.resolvedAt,
      hoursBetween(t.createdAt, t.firstResponseAt), hoursBetween(t.createdAt, t.resolvedAt),
      sla.firstResponse.state, sla.resolution.state, sla.overall,
      (t.comments || []).length, d ? d.ai.status : 'not checked', list(d && d.ai), list(d && d.baseline),
      s ? s.suggested : '', s ? s.method : '', s ? s.accepted : '',
    ];
  });
  const stamp = now.toISOString().slice(0, 10);
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="opspilot-tickets-${stamp}.csv"`);
  await logAction(req.session.user, 'report.export', { rows: rows.length, filters });
  res.send(toCsv(headers, rows));
}));

// ---- Monthly agent report (managers only) ----
// Compares agents on weighted workload (priority-weighted), results and SLA,
// so a manager can judge whether work is spread fairly. See lib/agentReport.js.
async function agentReportFor(req) {
  const [tickets, users] = await Promise.all([store.listTickets({}), store.listUsers({})]);
  return buildAgentReport(tickets, users, req.query.month);
}

router.get('/reports', requireRole('manager'), asyncHandler(async (req, res) => {
  const report = await agentReportFor(req);
  const current = buildAgentReport([], [], undefined).month.key;
  res.render('reports', { r: report, isCurrentMonth: report.month.key >= current });
}));

router.get('/reports/agents.csv', requireRole('manager'), asyncHandler(async (req, res) => {
  const r = await agentReportFor(req);
  const headers = [
    'month', 'agent', 'email', 'status', 'ticketsReceived', 'urgent', 'high', 'medium', 'low',
    'workloadPoints', 'shareOfTeamPoints%', 'vsTeamAverage%', 'ticketsResolved', 'resolvedPoints',
    'avgHoursToFirstResponse', 'avgHoursToResolve', 'slaBreached', 'openNow', 'workloadFlag',
  ];
  const rows = r.rows.map((a) => [
    r.month.key, a.name, a.email, a.active ? 'active' : 'switched off', a.received,
    a.byPriority.Urgent, a.byPriority.High, a.byPriority.Medium, a.byPriority.Low,
    a.points, a.share, a.vsAverage, a.resolved, a.resolvedPoints,
    a.avgFirstResponse === null ? '' : a.avgFirstResponse, a.avgResolution === null ? '' : a.avgResolution,
    a.slaBreached, a.openNow, a.flag,
  ]);
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="opspilot-agents-${r.month.key}.csv"`);
  await logAction(req.session.user, 'report.agents', { month: r.month.key, agents: rows.length });
  res.send(toCsv(headers, rows));
}));

module.exports = router;
