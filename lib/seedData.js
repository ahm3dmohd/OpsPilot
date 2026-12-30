// Demo users and the synthetic ticket set, shared by mock mode
// (lib/store.js) and real-DB seeding (scripts/seed.js) so both start from
// exactly the same data.
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');

const DEMO_PASSWORD = 'password123';

const DEMO_USERS = [
  { key: 'enduser', name: 'Erin Carter', email: 'enduser@opspilot.test', role: 'end_user' },
  { key: 'agent', name: 'Adel Haddad', email: 'agent@opspilot.test', role: 'agent' },
  { key: 'agent2', name: 'Sara Ali', email: 'agent2@opspilot.test', role: 'agent' },
  { key: 'manager', name: 'Mona Saleh', email: 'manager@opspilot.test', role: 'manager' },
];

function demoUsers() {
  const passwordHash = bcrypt.hashSync(DEMO_PASSWORD, 10);
  return DEMO_USERS.map(({ name, email, role }) => ({ name, email, role, passwordHash }));
}

// Turns data/tickets.json into full ticket records. Ages are stored as
// "createdHoursAgo" so SLA timers look realistic whenever the app starts.
function seedTickets(now = Date.now()) {
  const raw = JSON.parse(fs.readFileSync(path.join(__dirname, '../data/tickets.json'), 'utf8'));
  return raw.map((t) => {
    const createdAt = new Date(now - t.createdHoursAgo * 3600 * 1000);
    const assignee = t.assignee ? DEMO_USERS.find((u) => u.key === t.assignee) : null;
    // Rebuild a plausible status history: picked up an hour after creation,
    // resolved/closed later on, so time-in-status has something to show.
    const statusHistory = [{ status: 'Open', at: createdAt }];
    const step = (h) => new Date(createdAt.getTime() + h * 3600 * 1000);
    if (t.status !== 'Open') statusHistory.push({ status: 'In Progress', at: step(1) });
    if (t.status === 'Resolved' || t.status === 'Closed') statusHistory.push({ status: 'Resolved', at: step(t.createdHoursAgo * 0.6) });
    if (t.status === 'Closed') statusHistory.push({ status: 'Closed', at: step(t.createdHoursAgo * 0.8) });
    const resolved = statusHistory.find((h) => h.status === 'Resolved');
    return {
      ticketId: t.ticketId,
      title: t.title,
      description: t.description,
      category: t.category,
      priority: t.priority,
      status: t.status,
      requesterEmail: t.requesterEmail,
      requesterName: t.requesterName,
      assigneeEmail: assignee ? assignee.email : null,
      assigneeName: assignee ? assignee.name : null,
      comments: [],
      attachments: [],
      autoAssigned: false,
      escalatedAt: null,
      statusHistory,
      firstResponseAt: t.status === 'Open' ? null : step(1),
      resolvedAt: resolved ? resolved.at : null,
      embedding: [],
      embeddingModel: null,
      duplicates: null,
      createdAt,
      updatedAt: statusHistory[statusHistory.length - 1].at,
    };
  });
}

// Knowledge-base articles from data/kb.json, as full Article records.
function seedArticles(now = new Date()) {
  const raw = JSON.parse(fs.readFileSync(path.join(__dirname, '../data/kb.json'), 'utf8'));
  return raw.map((a) => ({
    articleId: a.id,
    title: a.title,
    body: a.body,
    category: a.category,
    views: 0,
    helpful: 0,
    notHelpful: 0,
    authorEmail: null,
    createdAt: now,
    updatedAt: now,
  }));
}

// Bulk synthetic tickets for trying pagination (MOCK_EXTRA_TICKETS=300).
// Deterministic, so a run is repeatable. Numbered after the `existing` ones.
const EXTRA_TOPICS = [
  ['Network', 'VPN drops every few minutes', 'The VPN connects and then disconnects after a few minutes.'],
  ['Hardware', 'Monitor flickers on startup', 'My second monitor flickers for about a minute after I turn it on.'],
  ['Software', 'Excel crashes when opening a large file', 'Excel closes without a message when I open the monthly report.'],
  ['Account', 'Password expired and reset link fails', 'The self-service reset page shows an error after I enter my email.'],
  ['Email', 'Calendar invites not arriving', 'Meeting invites from other teams never show up in my inbox.'],
  ['Hardware', 'Keyboard keys sticking', 'Several keys on my laptop keyboard do not register every time.'],
  ['Network', 'Wi-Fi slow in meeting room 2', 'Video calls freeze in meeting room 2 but are fine at my desk.'],
  ['Software', 'Need a PDF editor installed', 'I need to sign and annotate PDFs for a contract.'],
  ['General', 'Request for a second monitor', 'My manager approved a second monitor for my desk.'],
  ['Account', 'Locked out after too many attempts', 'I typed the wrong password and now my account is locked.'],
];
const EXTRA_STATUSES = ['Open', 'Open', 'In Progress', 'In Progress', 'Resolved', 'Closed'];
const EXTRA_PRIORITIES = ['Low', 'Medium', 'Medium', 'High', 'Urgent', 'Low'];

function extraTickets(count, existing = 0, now = Date.now()) {
  const requester = DEMO_USERS.find((u) => u.key === 'enduser');
  const agents = DEMO_USERS.filter((u) => u.role === 'agent');
  const out = [];
  for (let i = 0; i < count; i += 1) {
    const [category, title, description] = EXTRA_TOPICS[i % EXTRA_TOPICS.length];
    const status = EXTRA_STATUSES[(i * 7) % EXTRA_STATUSES.length];
    const hoursAgo = 2 + ((i * 37) % 600);
    const createdAt = new Date(now - hoursAgo * 3600 * 1000);
    const step = (h) => new Date(createdAt.getTime() + h * 3600 * 1000);
    const assignee = status === 'Open' ? null : agents[i % agents.length];
    const statusHistory = [{ status: 'Open', at: createdAt }];
    if (status !== 'Open') statusHistory.push({ status: 'In Progress', at: step(1) });
    if (status === 'Resolved' || status === 'Closed') statusHistory.push({ status: 'Resolved', at: step(hoursAgo * 0.6) });
    if (status === 'Closed') statusHistory.push({ status: 'Closed', at: step(hoursAgo * 0.8) });
    const resolved = statusHistory.find((h) => h.status === 'Resolved');
    out.push({
      ticketId: `T-${1001 + existing + i}`,
      title: `${title} (#${i + 1})`,
      description,
      category,
      priority: EXTRA_PRIORITIES[(i * 3) % EXTRA_PRIORITIES.length],
      status,
      requesterEmail: requester.email,
      requesterName: requester.name,
      assigneeEmail: assignee ? assignee.email : null,
      assigneeName: assignee ? assignee.name : null,
      comments: [],
      attachments: [],
      autoAssigned: false,
      escalatedAt: null,
      statusHistory,
      firstResponseAt: status === 'Open' ? null : step(1),
      resolvedAt: resolved ? resolved.at : null,
      embedding: [],
      embeddingModel: null,
      duplicates: null,
      createdAt,
      updatedAt: statusHistory[statusHistory.length - 1].at,
    });
  }
  return out;
}

// Starting set of canned replies (managers can edit them on /automation).
const DEFAULT_CANNED_REPLIES = [
  { title: 'Ask for more details', body: 'Thanks for reporting this. Could you tell us when it started, what you were doing at the time, and any error message you saw? A screenshot helps.' },
  { title: 'Restart and retry', body: 'Please restart the device, wait two minutes, and try again. If it still happens, reply here and we will look at it directly.' },
  { title: 'Password reset steps', body: 'You can reset your password yourself with the "Forgot your password?" link on the log-in page. If that does not work, tell us and a manager can set a temporary one.' },
  { title: 'Resolved, please confirm', body: 'We believe this is fixed. Please check on your side and reply if anything is still wrong. If we do not hear back, we will close the ticket.' },
];

module.exports = { DEMO_PASSWORD, DEMO_USERS, demoUsers, seedTickets, seedArticles, extraTickets, DEFAULT_CANNED_REPLIES };
