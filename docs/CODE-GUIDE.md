# OpsPilot code guide

A short explanation of every file, in the order a request meets them. Read
"The big picture" first, then jump to whichever file you need.

## The big picture

OpsPilot is a Node.js + Express web app. The browser asks for a page, and the
request passes through these layers:

1. **`server.js`** receives it, loads the session and checks who you are.
2. A **route** file (`routes/*.js`) decides what to do: check the role, read
   the form, call the library code.
3. **`lib/*.js`** holds the real logic (duplicate detection, SLA clocks,
   automation, email). Routes stay thin.
4. **`lib/store.js`** reads and writes data. It is the only file that knows
   whether data lives in memory (demo mode) or MongoDB.
5. A **view** (`views/*.ejs`) turns the data into HTML. Tailwind styles it.

Rule of thumb: routes say *what happens*, lib says *how*, store says *where
data lives*, views say *how it looks*.

---

## Root files

**`server.js`** The entry point. It sets up the session cookie (8 hours,
httpOnly), body parsing and static files. A small middleware runs on every
request: it re-reads the logged-in user from the store, so a disabled account
or a role change takes effect immediately, and it counts unread notifications
for the nav badge. It then picks MongoDB or demo mode, mounts all the route
files, adds the 404 and 500 handlers, and only starts listening once the data
mode is decided. After startup it fills in missing duplicate-check results
(`warmUp`) and starts the automation timer.

**`package.json`** Lists dependencies and the npm scripts: `npm run dev`
(auto-restart), `npm test` (both test files), `npm run build:css` (compile
Tailwind), `npm run seed`, `npm run evaluate`.

**`.env.example`** Every setting the app reads, with comments. Copy it to
`.env`. The app runs with no `.env` at all.

**`.gitignore`** Keeps `node_modules`, `.env`, logs, the embedding cache and
`uploads/` out of git.

**`README.md`** Features, roles table, how to run, known limitations.

---

## `middleware/`

**`auth.js`** Three small helpers. `requireLogin` redirects to `/login` if
nobody is signed in. `requireRole('manager')` also returns a 403 page when
the role is wrong. `asyncHandler` wraps async routes, because Express 4
doesn't catch errors from them: without it a failed database call would hang
the request.

---

## `models/` (Mongoose schemas, used only in database mode)

**`User.js`** Name, email, bcrypt password hash, role, `active` flag
(disabled accounts can't log in), email opt-out, and the hashed password
reset token with its expiry.

**`Ticket.js`** The main record: title, description, category, priority,
status, requester, assignee, comments, attachments (metadata only),
`statusHistory` (every status change with a timestamp, which drives SLA and
time-in-status), first-response and resolved timestamps, the embedding
vector, the duplicate-detection results, and the category suggestion. Also
`autoAssigned` and `escalatedAt` for automation.

**`Article.js`** A knowledge-base article, plus view and "was this helpful?"
counters.

**`Notification.js`** One in-app notification: who, message, ticket, read or
not.

**`AuditLog.js`** One audit entry with its hash and the previous entry's
hash (see `lib/audit.js`).

**`Counter.js`** An atomic counter used to hand out ticket IDs (T-1001,
T-1002...). Counting documents instead could give two tickets the same ID.

**`Setting.js`** A tiny key/value store. Holds the automation rules.

**`CannedReply.js`** A saved reply: a title and text.

---

## `lib/` (the logic)

### Data

**`store.js`** The data access layer, the biggest file. Every route calls
functions like `listTickets`, `createTicket`, `updateTicket`, `findUserByEmail`
instead of touching Mongoose. Each function has two branches: mock (in-memory
arrays, deep-copied so callers can't change the "database" by accident) and
database (`.lean()` queries returning plain objects). The mode is decided once
at startup. This is why the whole app works with no database.

**`seedData.js`** The demo users and the 20 synthetic tickets, shared by
demo mode and `npm run seed` so both start identically. Also generates bulk
tickets when `MOCK_EXTRA_TICKETS` is set, for testing pagination.

**`constants.js`** The shared lists: roles, statuses, priorities, categories,
and which status moves are allowed (Open to In Progress to Resolved to Closed,
or back from Resolved to In Progress).

### AI features

**`similarity.js`** Hand-written maths with no libraries: cosine similarity
for embedding vectors, and tokenising (lowercase, stop-words removed, light
stemming) plus Jaccard similarity for the keyword method.

**`embeddings.js`** Talks to Gemini or OpenAI to turn text into vectors. It
never throws: no key returns `skipped`, an API failure returns `error`, so the
AI side can't break creating a ticket. Results are cached on disk so
restarting doesn't re-spend quota.

**`duplicates.js`** The core feature. Two independent methods run on every
new ticket: AI (embeddings + cosine) and a keyword baseline (Jaccard). Each has
its own threshold, and both results are stored side by side. `summarizeForAgent`
merges them for the ticket page: both agree = "likely duplicate", one only =
"possibly related".

**`evaluation.js`** Measures AI against the baseline on tickets with known
answers (precision, recall, F1), using a tuning set and a held-out set. Feeds
`/evaluation` and `npm run evaluate`.

**`categorize.js`** Suggests a category by letting the five most similar
existing tickets vote, and suggests the agent with the lightest workload.

**`assistant.js`** Self-service help on the new-ticket form: finds the best
matching knowledge-base articles and the user's own related tickets. It returns
written articles word for word and generates nothing.

**`gemini.js`** Streams text answers from Gemini for the chat page. The API
key stays on the server and is sent in a header, not the URL.

**`chatContext.js`** Decides what the chat assistant may know, per role,
in code and before anything reaches Gemini. An end user only gets their own
tickets, staff get all. User-written text is wrapped and stripped of angle
brackets so it can't pose as an instruction.

### Workflow

**`sla.js`** SLA targets per priority (for example Urgent: respond in 1 hour,
resolve in 4). Works out each clock's state: met, breached, at risk (75% of the
time used) or on track. Also computes time spent in each status.

**`ticketFilters.js`** Turns query-string filters into a filter, applies it,
and builds the removable filter chips. The dashboard uses the same code for its
numbers, so a number and the list it opens can never disagree.

**`paginate.js`** Page maths, the page-number window ("1 2 ... 9 10") and a
link builder that keeps filters in the URL.

**`notify.js`** Decides who is notified for each event (claimed, assigned,
status change, comment, auto-assign, escalation), writes the in-app
notification and sends email. You are never notified about your own action,
and it never throws.

**`mailer.js`** Email through SMTP, printed to the console for demos, or off.
`send()` never throws.

**`automation.js`** The manager's rules: auto-assign (by category or least
loaded), auto-escalate when a ticket passes its resolution target (once per
ticket, one priority level), plus the timer that checks every minute.

**`agentReport.js`** Builds the monthly agent report: tickets per agent, a
priority-weighted workload score, share of the team and gap from the average,
resolved count, response and resolution times, SLA breaches.

**`attachments.js`** Upload handling. The file type is read from the file's
first bytes and must match the extension. Files are saved under random names
outside `public/`, and the download route checks you may see the ticket.

### Support

**`audit.js`** The hash chain. Each entry's hash includes the previous entry's
hash, so editing or deleting history breaks every hash after it, and the audit
page can prove nothing was tampered with.

**`activity.js`** `logAction()`: the one-line helper routes use to write to
the audit log. It never throws.

**`csv.js`** Writes CSV safely. Cells starting with `=`, `+`, `-` or `@` get a
leading apostrophe so Excel can't run a ticket title as a formula.

**`viewHelpers.js`** Functions every template can use: `icon()`, `timeAgo()`,
`duration()`, `slug()`, `initials()`, `pageWindow()`.

---

## `routes/` (URL handlers)

**`auth.routes.js`** Login, register (End User only, unless the demo switch
is on), logout, forgot-password and reset. Reset tokens are random, only their
SHA-256 hash is stored, they expire after 60 minutes and work once. The forgot
reply is identical whether or not the email exists.

**`dashboard.routes.js`** `/` is the public homepage. `/dashboard` shows a
different dashboard per role.

**`tickets.routes.js`** The busiest route file. `canView` is the access rule
(end users see only their own tickets). It covers the filtered list, the new
ticket form with category suggestion, creation (validate, save attachments,
create, run duplicate check, auto-assign, notify, audit), the ticket page,
claim, assign, status change (checks allowed transitions), comments, re-running
the duplicate check, and attachment upload and download.

**`kb.routes.js`** Knowledge base: browse and search for everyone, vote on
helpfulness, write and edit for staff, delete for managers.

**`notifications.routes.js`** List notifications, open one (marks it read,
goes to the ticket), mark all read.

**`assistant.routes.js`** The AI chat page. It streams the answer as
server-sent events, keeps history in the session, limits each user's
questions to protect quota, and builds context per role.

**`users.routes.js`** Manager only. Add people, change roles, switch accounts
on or off, issue temporary passwords. A manager can't change their own role or
switch themselves off. Temporary passwords are shown once through a one-time
session message, never in a URL.

**`account.routes.js`** Change your own password (needs the current one) and
choose whether to get email.

**`automation.routes.js`** Manager only. Save the rules, run the escalation
check now, manage saved replies.

**`admin.routes.js`** Manager only. The audit log, the AI evaluation page, the
ticket CSV export, the monthly agent report and its CSV.

---

## `views/` (EJS templates)

**`partials/layout-top.ejs` and `layout-bottom.ejs`** The app shell: sidebar
that changes with your role, search box, theme toggle, notification bell.
Every page starts and ends with these.

**`partials/head.ejs`** Meta tags, font preload, the stylesheet, and a tiny
script that applies dark mode before the page paints so it doesn't flash.

**`partials/ticket-strip.ejs`** One ticket row in a list: priority colour,
title, status, SLA clock.

**`partials/sla-pill.ejs`, `dup-badge.ejs`, `pagination.ejs`, `toast.ejs`,
`error-page.ejs`** Small reusable pieces: the SLA label, the "Dup?" badge,
page links, the success toast, the shared error layout.

**`partials/auth-layout-top.ejs` and `auth-aside.ejs`** The two-column layout
used by login and register.

**`home.ejs`** The public landing page.

**`login.ejs`, `register.ejs`, `forgot.ejs`, `reset.ejs`** The sign-in,
sign-up and password recovery forms.

**`dashboard-enduser.ejs`, `dashboard-agent.ejs`, `dashboard-manager.ejs`**
One dashboard per role. The manager one has the SLA watch list and clickable
counts.

**`tickets-list.ejs`** The filtered ticket list, with the collapsible filter
panel and pagination.

**`ticket-new.ejs`** The new-ticket form with suggestions and file upload.

**`ticket-show.ejs`** One ticket: details, files, duplicates panel, activity
timeline, comment box with saved replies, assignment and status controls, SLA
sidebar.

**`kb-list.ejs`, `kb-show.ejs`, `kb-form.ejs`** Knowledge base list, article
and editor.

**`notifications.ejs`** The notification list.

**`assistant.ejs`** The chat page, including the browser script that reads the
streamed answer.

**`users.ejs`, `account.ejs`, `automation.ejs`** The manager user table, the
account page, and the automation and saved replies page.

**`reports.ejs`** The monthly agent report.

**`audit.ejs`, `evaluation.ejs`** The audit log and the AI-vs-baseline results.

**`400.ejs`, `403.ejs`, `404.ejs`, `500.ejs`** Error pages.

---

## `public/` and `src/`

**`src/styles/app.css`** The Tailwind source: colours, dark mode, and the
reusable classes (`btn`, `panel`, `pill`, `strip`). Edit this one.

**`public/css/app.css`** The compiled result the browser loads. Rebuild it
with `npm run build:css` after changing templates or the source. Never edit by
hand.

**`public/js/app.js`** Small extras: theme toggle, mobile menu, the `/`
search shortcut, button busy labels. Every page still works without it.

**`public/fonts/`, `public/img/`** Fonts and the two homepage screenshots.

---

## `data/`

**`tickets.json`** The 20 seed tickets, each with a hand-labelled `cluster`
(for example "vpn"). Two tickets in the same cluster count as a true duplicate
pair for evaluation.

**`eval-holdout.json`** 12 tickets never used for tuning, for a fair test.

**`kb.json`** The 10 starter knowledge-base articles.

---

## `scripts/`

**`seed.js`** Wipes MongoDB and loads the demo data.

**`evaluate.js`** Runs the evaluation and writes `docs/evaluation-results.md`.

**`copy-fonts.js`** Copies font files into `public/fonts/` before the CSS
build.

**`smoke-test.js`** Starts the server and walks through the core flows
(login, roles, tickets, duplicates, dashboard links, audit chain).

**`features-test.js`** The same idea for the newer features: users,
passwords, pagination, attachments, email, automation, the agent report and
the duplicates summary.

---

## Three flows worth knowing by heart

**Creating a ticket.** `POST /tickets` checks the role, validates the form,
checks the files, creates the ticket, runs both duplicate methods and stores
the results, applies auto-assign if it is on, notifies people, writes the
audit entry, and redirects to the ticket page.

**Why a disabled user is logged out at once.** The session holds a copy of the
user, but `server.js` compares it with the stored user on every request. If the
account is disabled or the role changed, the session is updated or cleared on
the next click.

**Why two duplicate methods.** The keyword method is a simple baseline. The AI
method has to beat it to be worth its cost, so both run, both are stored
separately, and `/evaluation` measures them against hand-labelled answers.
