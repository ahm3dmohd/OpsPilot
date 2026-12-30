// Monthly agent report: how much work each agent got, how hard it was, and
// how they handled it, so a manager can compare agents fairly.
//
// Workload is weighted by priority, because ten Low tickets are not the same
// load as two Urgent ones. The weights are shown on the page and are easy to
// change here.
//
// Month rules (all UTC):
//  - "Received" = tickets assigned to the agent that were CREATED in the
//    month. The app does not store when a ticket was assigned, only who has
//    it now, so creation date is the closest honest month for a ticket.
//    Tickets reassigned later count for the current assignee.
//  - "Resolved" = tickets assigned to the agent whose resolvedAt is in the
//    month (they may have been received in an earlier month).
const { PRIORITIES } = require('./constants');
const { slaFor } = require('./sla');

const WEIGHTS = { Urgent: 4, High: 3, Medium: 2, Low: 1 };
// An agent is flagged when their weighted workload is this far from the team average.
const FAIRNESS_BAND = 0.25;
const HOUR = 3600 * 1000;

function parseMonth(value, now = new Date()) {
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(typeof value === 'string' ? value : '');
  const year = m ? Number(m[1]) : now.getUTCFullYear();
  const month = m ? Number(m[2]) - 1 : now.getUTCMonth();
  return monthInfo(year, month);
}

function monthInfo(year, month) {
  const start = new Date(Date.UTC(year, month, 1));
  const end = new Date(Date.UTC(year, month + 1, 1));
  const key = (d) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  return {
    start,
    end,
    key: key(start),
    prev: key(new Date(Date.UTC(year, month - 1, 1))),
    next: key(end),
    label: start.toLocaleString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }),
  };
}

const inMonth = (date, m) => !!date && new Date(date) >= m.start && new Date(date) < m.end;
const avg = (list) => (list.length ? Math.round((list.reduce((a, b) => a + b, 0) / list.length) * 10) / 10 : null);
const emptyByPriority = () => Object.fromEntries(PRIORITIES.map((p) => [p, 0]));

function buildAgentReport(tickets, users, monthKey, now = new Date()) {
  const m = parseMonth(monthKey, now);
  const agents = users.filter((u) => u.role === 'agent');
  const rows = new Map(
    agents.map((u) => [u.email, {
      email: u.email, name: u.name, active: u.active !== false,
      received: 0, byPriority: emptyByPriority(), points: 0,
      resolved: 0, resolvedPoints: 0,
      firstResponseHours: [], resolutionHours: [],
      slaBreached: 0, openNow: 0,
    }])
  );

  let unassigned = 0;
  tickets.forEach((t) => {
    const row = t.assigneeEmail ? rows.get(t.assigneeEmail) : null;
    if (inMonth(t.createdAt, m)) {
      if (!t.assigneeEmail) unassigned += 1;
      else if (row) {
        row.received += 1;
        row.byPriority[t.priority] += 1;
        row.points += WEIGHTS[t.priority] || WEIGHTS.Medium;
        if (t.firstResponseAt) row.firstResponseHours.push((new Date(t.firstResponseAt) - new Date(t.createdAt)) / HOUR);
        if (slaFor(t, now).overall === 'breached') row.slaBreached += 1;
      }
    }
    if (row && inMonth(t.resolvedAt, m)) {
      row.resolved += 1;
      row.resolvedPoints += WEIGHTS[t.priority] || WEIGHTS.Medium;
      row.resolutionHours.push((new Date(t.resolvedAt) - new Date(t.createdAt)) / HOUR);
    }
    if (row && (t.status === 'Open' || t.status === 'In Progress')) row.openNow += 1;
  });

  // Inactive agents only appear if they handled something that month.
  const list = [...rows.values()].filter((r) => r.active || r.received > 0 || r.resolved > 0);
  const totalPoints = list.reduce((a, r) => a + r.points, 0);
  const teamAvgPoints = list.length ? totalPoints / list.length : 0;
  const canCompare = list.filter((r) => r.active).length >= 2 && totalPoints > 0;

  list.forEach((r) => {
    r.avgFirstResponse = avg(r.firstResponseHours);
    r.avgResolution = avg(r.resolutionHours);
    r.share = totalPoints ? Math.round((r.points / totalPoints) * 100) : 0;
    r.vsAverage = teamAvgPoints ? Math.round((r.points / teamAvgPoints - 1) * 100) : 0;
    r.resolvedShare = r.points ? Math.round((r.resolvedPoints / r.points) * 100) : null;
    r.breachRate = r.received ? Math.round((r.slaBreached / r.received) * 100) : null;
    r.flag = !canCompare || !r.active ? 'none' : r.vsAverage > FAIRNESS_BAND * 100 ? 'heavy' : r.vsAverage < -FAIRNESS_BAND * 100 ? 'light' : 'even';
    delete r.firstResponseHours;
    delete r.resolutionHours;
  });
  list.sort((a, b) => b.points - a.points || a.name.localeCompare(b.name));

  return {
    month: m,
    rows: list,
    weights: WEIGHTS,
    band: FAIRNESS_BAND * 100,
    canCompare,
    unassigned,
    team: {
      agents: list.length,
      received: list.reduce((a, r) => a + r.received, 0),
      points: totalPoints,
      avgPoints: Math.round(teamAvgPoints * 10) / 10,
      resolved: list.reduce((a, r) => a + r.resolved, 0),
      slaBreached: list.reduce((a, r) => a + r.slaBreached, 0),
    },
  };
}

module.exports = { buildAgentReport, parseMonth, WEIGHTS, FAIRNESS_BAND };
