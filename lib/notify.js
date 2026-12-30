// In-app notifications for ticket events. Who hears about what:
//
//   created (Urgent only) -> every agent
//   claimed               -> requester
//   assigned by manager   -> requester + the assigned agent
//   status changed        -> requester + assignee
//   commented             -> requester + assignee
//
//   auto-assigned        -> the agent it went to
//   auto-escalated       -> every manager + the assignee
//
// Each in-app notification is also emailed when email is configured (see
// lib/mailer.js), unless that person turned emails off on their account.
// The person who did the action is never notified about it. Like the
// audit log, this never throws: a failed notification must not undo or
// break the action that triggered it.
const store = require('./store');
const mailer = require('./mailer');

function unique(emails) {
  return [...new Set(emails.filter(Boolean))];
}

// Emails each recipient who hasn't opted out. Runs in the background.
async function emailAll(to, ticket, message) {
  if (!mailer.isConfigured()) return;
  for (const email of to) {
    try {
      const user = await store.findUserByEmail(email);
      if (!user || user.active === false || user.emailNotifications === false) continue;
      await mailer.send({
        to: email,
        subject: `[${ticket.ticketId}] ${message}`.slice(0, 150),
        text: `${message}\n\nOpen the ticket: ${mailer.appUrl()}/tickets/${ticket.ticketId}\n\nYou get this email because of your OpsPilot notification settings. You can turn it off on your Account page.`,
      });
    } catch (err) {
      console.error('Notification email failed:', err.message);
    }
  }
}

async function send(recipients, actor, ticket, message) {
  const to = unique(recipients).filter((email) => email !== actor.email);
  if (to.length === 0) return;
  try {
    await store.createNotifications(to.map((userEmail) => ({ userEmail, ticketId: ticket.ticketId, message })));
  } catch (err) {
    console.error('Notification write failed:', err.message);
  }
  emailAll(to, ticket, message); // not awaited: a slow mail server must not slow the request
}

const ref = (t) => `${t.ticketId} "${t.title}"`;

async function ticketCreated(ticket, actor) {
  if (ticket.priority !== 'Urgent') return;
  try {
    const agents = await store.listUsers({ role: 'agent' }, { activeOnly: true });
    await send(agents.map((a) => a.email), actor, ticket, `New Urgent ticket ${ref(ticket)} from ${actor.name}`);
  } catch (err) {
    console.error('Notification failed:', err.message);
  }
}

const ticketClaimed = (ticket, actor) =>
  send([ticket.requesterEmail], actor, ticket, `${actor.name} is now working on your ticket ${ref(ticket)}`);

const ticketAssigned = (ticket, actor) =>
  send([ticket.requesterEmail, ticket.assigneeEmail], actor, ticket, `${actor.name} assigned ${ref(ticket)} to ${ticket.assigneeName}`);

const statusChanged = (ticket, actor, from) =>
  send([ticket.requesterEmail, ticket.assigneeEmail], actor, ticket, `${actor.name} moved ${ref(ticket)} from ${from} to ${ticket.status}`);

const commented = (ticket, actor) =>
  send([ticket.requesterEmail, ticket.assigneeEmail], actor, ticket, `${actor.name} commented on ${ref(ticket)}`);

const attached = (ticket, actor, count) =>
  send([ticket.requesterEmail, ticket.assigneeEmail], actor, ticket, `${actor.name} added ${count} file${count === 1 ? '' : 's'} to ${ref(ticket)}`);

const AUTOMATION = { email: 'system', name: 'OpsPilot automation' };

const autoAssigned = (ticket) =>
  send([ticket.assigneeEmail], AUTOMATION, ticket, `Automation assigned ${ref(ticket)} to you (${ticket.priority}, ${ticket.category})`);

async function escalated(ticket, from) {
  try {
    const managers = await store.listUsers({ role: 'manager' }, { activeOnly: true });
    await send([...managers.map((m) => m.email), ticket.assigneeEmail], AUTOMATION, ticket,
      `Automation raised ${ref(ticket)} from ${from} to ${ticket.priority} priority because its response or resolution time ran out`);
  } catch (err) {
    console.error('Notification failed:', err.message);
  }
}

module.exports = { ticketCreated, ticketClaimed, ticketAssigned, statusChanged, commented, attached, autoAssigned, escalated };
