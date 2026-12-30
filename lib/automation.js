// Automation rules, set by managers on /automation. All off by default.
//
//   Auto-assign    a new ticket goes to an agent straight away: the agent
//                  mapped to its category if there is one, otherwise the
//                  agent with the fewest open tickets. It stays "Open", and
//                  the first-response clock keeps running until the agent
//                  actually does something.
//   Auto-escalate  an unresolved ticket whose response or resolution time
//                  has run out is raised one priority level, once, with a
//                  note on the ticket and a notification to managers.
//
// Everything is written to the audit log under the actor "system".
const store = require('./store');
const notify = require('./notify');
const { PRIORITIES, CATEGORIES } = require('./constants');
const { slaFor } = require('./sla');

const SETTING_KEY = 'automation';
const SYSTEM = { email: 'system', name: 'OpsPilot automation', role: 'system' };
const DEFAULTS = {
  autoAssign: { enabled: false, mode: 'least_loaded', byCategory: {} },
  autoEscalate: { enabled: false },
};

async function getConfig() {
  const saved = (await store.getSetting(SETTING_KEY, {})) || {};
  return {
    autoAssign: { ...DEFAULTS.autoAssign, ...(saved.autoAssign || {}), byCategory: { ...((saved.autoAssign || {}).byCategory || {}) } },
    autoEscalate: { ...DEFAULTS.autoEscalate, ...(saved.autoEscalate || {}) },
  };
}

// Cleans what the form sent: only known categories, only real active agents.
async function saveConfig(input, agents) {
  const emails = new Set(agents.map((a) => a.email));
  const byCategory = {};
  CATEGORIES.forEach((c) => {
    const email = (input.byCategory || {})[c];
    if (email && emails.has(email)) byCategory[c] = email;
  });
  const config = {
    autoAssign: {
      enabled: !!input.autoAssignEnabled,
      mode: input.mode === 'category' ? 'category' : 'least_loaded',
      byCategory,
    },
    autoEscalate: { enabled: !!input.autoEscalateEnabled },
  };
  await store.saveSetting(SETTING_KEY, config);
  return config;
}

async function pickAgent(ticket, config) {
  const agents = await store.listUsers({ role: 'agent' }, { activeOnly: true });
  if (agents.length === 0) return null;
  if (config.autoAssign.mode === 'category') {
    const mapped = agents.find((a) => a.email === config.autoAssign.byCategory[ticket.category]);
    if (mapped) return mapped;
  }
  const open = await store.listTickets({ status: { $in: ['Open', 'In Progress'] } });
  const load = (a) => open.filter((t) => t.assigneeEmail === a.email).length;
  return agents.slice().sort((a, b) => load(a) - load(b) || a.name.localeCompare(b.name))[0];
}

// Called right after a ticket is created. Returns the updated ticket or null.
async function applyOnCreate(ticket) {
  try {
    const config = await getConfig();
    if (!config.autoAssign.enabled) return null;
    const agent = await pickAgent(ticket, config);
    if (!agent) return null;
    const updated = await store.updateTicket(ticket.ticketId, {
      set: { assigneeEmail: agent.email, assigneeName: agent.name, autoAssigned: true },
      where: { assigneeEmail: null },
    });
    if (!updated) return null;
    await store.appendAudit(SYSTEM.email, 'automation.assign', { ticketId: ticket.ticketId, agentEmail: agent.email, rule: config.autoAssign.mode });
    await notify.autoAssigned(updated);
    return updated;
  } catch (err) {
    console.error('Auto-assign failed:', err.message);
    return null;
  }
}

// One pass over the open tickets. Returns the tickets it escalated.
async function escalateOverdue(now = new Date()) {
  const done = [];
  try {
    const config = await getConfig();
    if (!config.autoEscalate.enabled) return done;
    const open = await store.listTickets({ status: { $in: ['Open', 'In Progress'] } });
    for (const t of open) {
      if (t.escalatedAt || t.priority === 'Urgent') continue;
      const sla = slaFor(t, now);
      const overdue = (sla.firstResponse.running && sla.firstResponse.state === 'breached')
        || (sla.resolution.running && sla.resolution.state === 'breached');
      if (!overdue) continue;
      const to = PRIORITIES[PRIORITIES.indexOf(t.priority) + 1];
      if (!to) continue;
      const reason = sla.firstResponse.running && sla.firstResponse.state === 'breached' ? 'first response' : 'resolution';
      const updated = await store.updateTicket(t.ticketId, {
        set: { priority: to, escalatedAt: now },
        push: {
          comments: {
            authorEmail: SYSTEM.email,
            authorName: SYSTEM.name,
            authorRole: SYSTEM.role,
            body: `Priority raised from ${t.priority} to ${to}: the ${reason} time target was missed.`,
            createdAt: now,
          },
        },
        where: { escalatedAt: null },
      });
      if (!updated) continue;
      await store.appendAudit(SYSTEM.email, 'automation.escalate', { ticketId: t.ticketId, from: t.priority, to, reason });
      await notify.escalated(updated, t.priority);
      done.push(updated);
    }
  } catch (err) {
    console.error('Auto-escalate failed:', err.message);
  }
  return done;
}

// Checks every minute. unref() so the timer never keeps the process alive.
function startScheduler(intervalMs = 60 * 1000) {
  const timer = setInterval(() => escalateOverdue(), intervalMs);
  timer.unref();
  setTimeout(() => escalateOverdue(), 10 * 1000).unref();
  return timer;
}

module.exports = { getConfig, saveConfig, applyOnCreate, escalateOverdue, startScheduler, pickAgent };
