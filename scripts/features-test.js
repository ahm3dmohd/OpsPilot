// Tests for the newer features: user management, passwords, pagination,
// attachments, email and automation. Starts its own server (mock-data mode,
// 60 extra tickets, email printed to the console, uploads in a temp folder).
//
//   node scripts/features-test.js      (also run by `npm test`)
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 3800 + Math.floor(Math.random() * 90);
const BASE = `http://localhost:${PORT}`;
const PASSWORD = 'password123';

let failures = 0;
let passes = 0;
function check(name, condition, extra = '') {
  if (condition) {
    passes += 1;
    console.log(`  ok   ${name}`);
  } else {
    failures += 1;
    console.log(`  FAIL ${name} ${extra}`);
  }
}

function client() {
  let cookie = '';
  async function request(method, url, form, files) {
    const headers = {};
    if (cookie) headers.Cookie = cookie;
    let body;
    if (files) {
      body = new FormData();
      Object.entries(form || {}).forEach(([k, v]) => body.append(k, v));
      files.forEach((f) => body.append('files', new Blob([f.data], { type: f.type || 'application/octet-stream' }), f.name));
    } else if (form) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      body = new URLSearchParams(form).toString();
    }
    const res = await fetch(BASE + url, { method, headers, body, redirect: 'manual' });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';')[0];
    const buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, location: res.headers.get('location') || '', headers: res.headers, buf, text: buf.toString('utf8') };
  }
  return {
    get: (url) => request('GET', url),
    post: (url, form = {}) => request('POST', url, form),
    upload: (url, form, files) => request('POST', url, form, files),
    login: (email, password = PASSWORD) => request('POST', '/login', { email, password }),
  };
}

// 1x1 PNG
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BREACHED = (html) => (html.match(/class="strip/g) || []).length;

async function main() {
  const uploads = fs.mkdtempSync(path.join(os.tmpdir(), 'opspilot-uploads-'));
  const env = {
    ...process.env, PORT: String(PORT), MONGODB_URI: '', LLM_API_KEY: '', GEMINI_API_KEY: '',
    MOCK_EXTRA_TICKETS: '60', MAIL_TRANSPORT: 'console', SMTP_HOST: '', UPLOAD_DIR: uploads, NODE_ENV: 'test',
  };
  const proc = spawn(process.execPath, [path.join(__dirname, '../server.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  proc.stdout.on('data', (d) => (out += d));
  proc.stderr.on('data', (d) => (out += d));
  try {
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`Server did not start:\n${out}`)), 15000);
      const iv = setInterval(() => { if (out.includes('OpsPilot running')) { clearTimeout(t); clearInterval(iv); resolve(); } }, 100);
    });
    console.log(`Server up on ${BASE}\n`);

    const manager = client(); const agent = client(); const agent2 = client(); const endUser = client(); const anon = client();
    await manager.login('manager@opspilot.test');
    await agent.login('agent@opspilot.test');
    await agent2.login('agent2@opspilot.test');
    await endUser.login('enduser@opspilot.test');
    let r;

    console.log('User management');
    r = await manager.get('/users');
    check('manager sees the users page', r.status === 200 && r.text.includes('Mona Saleh') && r.text.includes('Add a person'));
    check('agent gets 403 on /users', (await agent.get('/users')).status === 403);
    check('end user gets 403 on /users', (await endUser.get('/users')).status === 403);
    check('anonymous is sent to log in', (await anon.get('/users')).location === '/login');
    r = await manager.post('/users', { name: 'Noor Test', email: 'bad-email', role: 'agent', password: '' });
    check('bad email is rejected', r.status === 400 && r.text.includes('does not look like an email'));
    r = await manager.post('/users', { name: 'Dup', email: 'agent@opspilot.test', role: 'agent', password: '' });
    check('duplicate email is rejected', r.status === 400 && r.text.includes('already exists'));
    r = await manager.post('/users', { name: 'Noor Test', email: 'noor@opspilot.test', role: 'agent', password: 'short' });
    check('short typed password is rejected', r.status === 400);
    r = await manager.post('/users', { name: 'Noor Test', email: 'noor@opspilot.test', role: 'agent', password: '' });
    check('adding a person redirects back', r.status === 302 && r.location === '/users');
    r = await manager.get('/users');
    const generated = (r.text.match(/select-all">([^<]+)</) || [])[1];
    check('generated password is shown once', !!generated && generated.length >= 10);
    check('password is not shown again', !(await manager.get('/users')).text.includes(generated));
    const noor = client();
    r = await noor.login('noor@opspilot.test', generated);
    check('new person can log in with the generated password', r.status === 302);
    check('new agent reaches the tickets list', (await noor.get('/tickets')).status === 200);
    check('...but not the users page', (await noor.get('/users')).status === 403);

    r = await manager.post('/users/role', { email: 'noor@opspilot.test', role: 'manager' });
    check('role change is accepted', r.status === 302);
    check('role change applies to the live session at once', (await noor.get('/users')).status === 200);
    await manager.post('/users/role', { email: 'noor@opspilot.test', role: 'end_user' });
    check('demoting applies at once', (await noor.get('/users')).status === 403 && (await noor.get('/tickets/new')).status === 200);

    r = await manager.post('/users/role', { email: 'manager@opspilot.test', role: 'agent' });
    check('manager cannot change their own role', (await manager.get('/users')).status === 200);
    await manager.post('/users/active', { email: 'manager@opspilot.test', active: 'false' });
    check('manager cannot switch themselves off', (await manager.get('/users')).status === 200);

    await manager.post('/users/active', { email: 'noor@opspilot.test', active: 'false' });
    r = await noor.get('/dashboard');
    check('switching off logs the person out at once', r.status === 302 && r.location === '/login');
    r = await client().login('noor@opspilot.test', generated);
    check('switched-off account cannot log in', r.status === 403 && r.text.includes('disabled'));
    await manager.post('/users/active', { email: 'noor@opspilot.test', active: 'true' });
    check('switching on lets them in again', (await client().login('noor@opspilot.test', generated)).status === 302);

    await manager.post('/users/reset', { email: 'noor@opspilot.test' });
    r = await manager.get('/users');
    const temp = (r.text.match(/select-all">([^<]+)</) || [])[1];
    check('temporary password is shown', !!temp && temp !== generated);
    check('old password stops working', (await client().login('noor@opspilot.test', generated)).status === 401);
    check('temporary password works', (await client().login('noor@opspilot.test', temp)).status === 302);

    console.log('\nPasswords');
    const noor2 = client(); await noor2.login('noor@opspilot.test', temp);
    r = await noor2.post('/account/password', { current: 'wrong-one', password: 'brand-new-pass', confirm: 'brand-new-pass' });
    check('wrong current password is refused', r.status === 400 && r.text.includes('not right'));
    r = await noor2.post('/account/password', { current: temp, password: 'short', confirm: 'short' });
    check('short new password is refused', r.status === 400);
    r = await noor2.post('/account/password', { current: temp, password: 'brand-new-pass', confirm: 'different-pass' });
    check('mismatched confirmation is refused', r.status === 400);
    r = await noor2.post('/account/password', { current: temp, password: 'brand-new-pass', confirm: 'brand-new-pass' });
    check('password change succeeds', r.status === 302 && r.location.includes('done=password'));
    check('new password logs in', (await client().login('noor@opspilot.test', 'brand-new-pass')).status === 302);
    check('old password no longer works', (await client().login('noor@opspilot.test', temp)).status === 401);

    r = await anon.post('/forgot', { email: 'nobody@nowhere.test' });
    check('forgot-password says the same for an unknown email', r.status === 200 && r.text.includes('If that email has an OpsPilot account'));
    r = await anon.post('/forgot', { email: 'noor@opspilot.test' });
    check('forgot-password says the same for a real email', r.status === 200 && r.text.includes('If that email has an OpsPilot account'));
    await sleep(500);
    const link = (out.match(/\[mail\]\s+(http:\/\/localhost:\d+\/reset\/[a-f0-9]{64})/) || [])[1];
    check('reset email was sent with a link', !!link);
    check('no email for the unknown address', !out.includes('to nobody@nowhere.test'));
    const tokenPath = link ? link.replace(/^http:\/\/localhost:\d+/, '') : '/reset/x';
    r = await anon.get(tokenPath);
    check('reset page opens, with no referrer leak', r.status === 200 && r.headers.get('referrer-policy') === 'no-referrer');
    check('malformed token is refused', (await anon.get('/reset/not-a-token')).status === 400);
    r = await anon.post(tokenPath, { password: 'reset-pass-1', confirm: 'nope' });
    check('mismatch on reset is refused', r.status === 400);
    r = await anon.post(tokenPath, { password: 'reset-pass-1', confirm: 'reset-pass-1' });
    check('reset succeeds', r.status === 302 && r.location.includes('/login'));
    check('reset password works', (await client().login('noor@opspilot.test', 'reset-pass-1')).status === 302);
    check('reset link works only once', (await anon.get(tokenPath)).status === 400);

    console.log('\nPagination');
    r = await manager.get('/tickets');
    check('first page shows 20 of 80', r.text.includes('Showing 1 to 20 of 80') && BREACHED(r.text) === 20, `(${BREACHED(r.text)} rows)`);
    r = await manager.get('/tickets?page=2');
    check('page 2 shows 21 to 40', r.text.includes('Showing 21 to 40 of 80'));
    r = await manager.get('/tickets?page=999');
    check('page past the end shows the last page', r.text.includes('Showing 61 to 80 of 80'));
    r = await manager.get('/tickets?page=abc');
    check('junk page number falls back to page 1', r.text.includes('Showing 1 to 20 of 80'));
    r = await manager.get('/tickets?sort=oldest&page=2');
    check('sort and page work together; links keep the sort', r.status === 200 && /href="\/tickets\?sort=oldest&amp;page=3"/.test(r.text));
    check('heading counts all matches, not just the page', /data-count="(\d+)"/.test(r.text) && Number(r.text.match(/data-count="(\d+)"/)[1]) > 20);
    r = await manager.get('/audit?page=1');
    check('audit log is paged', r.status === 200 && r.text.includes('Showing 1 to'));
    check('notifications page works', (await agent.get('/notifications?page=1')).status === 200);

    console.log('\nAttachments');
    let form = { title: 'Screen is black', description: 'Monitor shows nothing after the update', category: 'Hardware', priority: 'Medium' };
    r = await endUser.upload('/tickets', form, [{ name: 'screen.png', data: PNG, type: 'image/png' }]);
    const ticketUrl = r.location;
    check('ticket with a screenshot is created', r.status === 302 && /^\/tickets\/T-\d+$/.test(ticketUrl), `(${r.status} ${r.location})`);
    const tid = ticketUrl.split('/').pop();
    r = await endUser.get(ticketUrl);
    const attId = (r.text.match(/\/attachments\/([a-f0-9]{32})/) || [])[1];
    check('ticket page lists the file', r.text.includes('screen.png') && !!attId);
    r = await endUser.get(`${ticketUrl}/attachments/${attId}`);
    check('requester can download it', r.status === 200 && r.headers.get('content-type') === 'image/png' && r.buf.equals(PNG));
    check('download is nosniff and sandboxed', r.headers.get('x-content-type-options') === 'nosniff' && /sandbox/.test(r.headers.get('content-security-policy') || ''));
    check('staff can download it', (await agent.get(`${ticketUrl}/attachments/${attId}`)).status === 200);
    const other = client();
    await other.post('/register', { name: 'Other User', email: 'other@opspilot.test', password: 'password123' });
    check('another end user cannot download it', (await other.get(`${ticketUrl}/attachments/${attId}`)).status === 403);
    check('anonymous cannot download it', (await anon.get(`${ticketUrl}/attachments/${attId}`)).location === '/login');
    check('unknown file id is 404', (await endUser.get(`${ticketUrl}/attachments/${'0'.repeat(32)}`)).status === 404);
    check('path tricks are 404', (await endUser.get(`${ticketUrl}/attachments/..%2F..%2Fserver.js`)).status === 404);
    check('stored under a random name, not the original', fs.readdirSync(uploads).every((f) => /^[a-f0-9]{32}$/.test(f)));

    r = await endUser.upload('/tickets', form, [{ name: 'evil.png', data: Buffer.from('MZ\x90\x00\x03\x00 not an image'), type: 'image/png' }]);
    check('a program renamed .png is refused', r.status === 400 && r.text.includes('not an allowed file'));
    r = await endUser.upload('/tickets', form, [{ name: 'page.html', data: Buffer.from('<script>alert(1)</script>'), type: 'text/html' }]);
    check('html is refused', r.status === 400);
    r = await endUser.upload('/tickets', form, [{ name: 'pic.svg', data: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), type: 'image/svg+xml' }]);
    check('svg is refused', r.status === 400);
    r = await endUser.upload('/tickets', form, [{ name: 'notes.png', data: Buffer.from('plain text pretending'), type: 'image/png' }]);
    check('text with an image extension is refused', r.status === 400);
    r = await endUser.upload('/tickets', form, [{ name: 'big.png', data: Buffer.concat([PNG, Buffer.alloc(6 * 1024 * 1024)]), type: 'image/png' }]);
    check('a file over 5 MB is refused with a clear message', r.status === 400 && r.text.includes('over 5 MB'));
    r = await endUser.upload('/tickets', form, [1, 2, 3, 4].map((i) => ({ name: `f${i}.png`, data: PNG, type: 'image/png' })));
    check('more than 3 files at once is refused', r.status === 400 && r.text.includes('at most 3'));
    r = await endUser.upload('/tickets', form, [{ name: '../../x.txt', data: Buffer.from('log line'), type: 'text/plain' }]);
    check('a path in the file name is cleaned, not followed', r.status === 302);
    const t2 = r.location;
    const t2html = (await endUser.get(t2)).text;
    check('...and shown as a plain name', />x\.txt</.test(t2html) && !/>[^<]*\.\.\/[^<]*</.test(t2html));

    r = await endUser.upload(`${ticketUrl}/attachments`, {}, [{ name: 'log.txt', data: Buffer.from('error 42'), type: 'text/plain' }]);
    check('files can be added to an existing ticket', r.status === 302 && r.location.includes('done=attached'));
    check('now two files listed', ((await endUser.get(ticketUrl)).text.match(/\/attachments\/[a-f0-9]{32}/g) || []).length >= 2);
    r = await other.upload(`${ticketUrl}/attachments`, {}, [{ name: 'a.txt', data: Buffer.from('x'), type: 'text/plain' }]);
    check('someone else cannot add files to it', r.status === 403);
    r = await endUser.upload(`${ticketUrl}/attachments`, {}, [{ name: 'a.exe', data: Buffer.from('MZ'), type: 'application/octet-stream' }]);
    check('bad file on an existing ticket is explained', r.location.includes('upload_rejected') && (await endUser.get(r.location)).text.includes('not an allowed file'));

    console.log('\nEmail');
    const before = out.length;
    await agent.post(`/tickets/${tid}/claim`);
    await sleep(400);
    const mailed = out.slice(before);
    check('claiming a ticket emails the requester', mailed.includes('[mail] to enduser@opspilot.test') && mailed.includes(tid));
    check('email carries a link to the ticket', mailed.includes(`/tickets/${tid}`));
    check('the person who acted gets no email', !mailed.includes('to agent@opspilot.test'));
    await endUser.post('/account/notifications', {});
    const before2 = out.length;
    await agent.post(`/tickets/${tid}/comment`, { body: 'Looking at it now.' });
    await sleep(400);
    check('opted-out person gets no email', !out.slice(before2).includes('to enduser@opspilot.test'));
    check('...but still gets the in-app notification', (await endUser.get('/notifications')).text.includes('commented on'));
    await endUser.post('/account/notifications', { emailNotifications: 'on' });
    const before3 = out.length;
    await agent.post(`/tickets/${tid}/comment`, { body: 'Update: replaced the cable.' });
    await sleep(400);
    check('opting back in brings the emails back', out.slice(before3).includes('to enduser@opspilot.test'));

    console.log('\nAutomation');
    check('agent gets 403 on /automation', (await agent.get('/automation')).status === 403);
    check('manager sees the page and 4 starter replies', (await manager.get('/automation')).text.split('/automation/canned/CR-').length > 4);
    r = await endUser.post('/tickets', { ...form, title: 'Keyboard dead', description: 'No keys work at all' });
    let t = (await manager.get(r.location)).text;
    check('rules are off by default: new ticket stays unassigned', t.includes('Unassigned'));
    await manager.post('/automation/rules', { autoAssignEnabled: 'on', mode: 'least_loaded' });
    r = await endUser.post('/tickets', { ...form, title: 'Mouse broken', description: 'Cursor jumps around' });
    t = (await manager.get(r.location)).text;
    check('auto-assign gives the new ticket an agent', !t.includes('Unassigned'));
    check('it stays Open, with the clock still running', />Open</.test(t));
    check('the agent is notified', ((await agent.get('/notifications')).text + (await agent2.get('/notifications')).text).includes('Automation assigned'));
    await manager.post('/automation/rules', { autoAssignEnabled: 'on', mode: 'category', cat_Network: 'agent2@opspilot.test' });
    r = await endUser.post('/tickets', { ...form, category: 'Network', title: 'Cable unplugged', description: 'Switch port is dead' });
    t = (await manager.get(r.location)).text;
    check('category rule sends Network tickets to Sara', t.includes('Sara Ali'));
    await manager.post('/users/active', { email: 'agent2@opspilot.test', active: 'false' });
    r = await endUser.post('/tickets', { ...form, category: 'Network', title: 'Another cable', description: 'Second dead port' });
    t = (await manager.get(r.location)).text;
    check('a switched-off agent is skipped', !t.includes('Sara Ali') && !t.includes('Unassigned'));
    await manager.post('/users/active', { email: 'agent2@opspilot.test', active: 'true' });
    await manager.post('/automation/rules', {});

    r = await manager.post('/automation/run');
    check('escalation refuses to run while off', (await manager.get('/automation')).text.includes('Auto-escalate is off'));
    await manager.post('/automation/rules', { autoEscalateEnabled: 'on' });
    const listBefore = (await manager.get('/tickets?sla=breached&sort=priority&state=active')).text;
    r = await manager.post('/automation/run');
    const page = (await manager.get('/automation')).text;
    check('escalation raises overdue tickets', /Raised the priority of \d+ ticket/.test(page));
    check('it is logged as the system', (await manager.get('/audit')).text.includes('automation.escalate'));
    const raised = (page.match(/Raised the priority of (\d+)/) || [])[1];
    await manager.post('/automation/run');
    check('a second run changes nothing (once per ticket)', (await manager.get('/automation')).text.includes('No ticket needs escalating'));
    const firstId = (page.match(/: (T-\d+)/) || [])[1];
    t = (await manager.get(`/tickets/${firstId}`)).text;
    check('the ticket carries an automatic note', t.includes('Priority raised from') && t.includes('Automatic'));
    check('managers are notified', (await manager.get('/notifications')).text.includes('Automation raised'));
    check('escalation count is plausible', Number(raised) >= 1, `(${raised})`);

    r = await agent.get(ticketUrl);
    check('agent sees saved replies on a ticket', r.text.includes('Insert a saved reply') && r.text.includes('Ask for more details'));
    check('end user does not see them', !(await endUser.get(ticketUrl)).text.includes('Insert a saved reply'));
    r = await manager.post('/automation/canned', { title: 'Test reply', body: 'Hello from a saved reply.' });
    check('manager can add a saved reply', (await manager.get('/automation')).text.includes('Test reply'));
    const rid = ((await manager.get('/automation')).text.match(/automation\/canned\/(CR-\d+)"[^>]*>\s*<label class="field">Title\s*<input[^>]*value="Test reply"/) || [])[1];
    check('...and delete it', !!rid && (await manager.post(`/automation/canned/${rid}/delete`)).status === 302 && !(await manager.get('/automation')).text.includes('Test reply'));
    check('empty saved reply is refused', (await manager.get((await manager.post('/automation/canned', { title: '', body: '' })).location)).text.includes('needs both'));

    console.log('\nAgent report');
    check('agent gets 403 on /reports', (await agent.get('/reports')).status === 403);
    check('end user gets 403 on /reports', (await endUser.get('/reports')).status === 403);
    check('anonymous is sent to log in', (await anon.get('/reports')).location === '/login');
    check('agent gets 403 on the report CSV', (await agent.get('/reports/agents.csv')).status === 403);
    r = await manager.get('/reports');
    check('manager sees the report with both agents', r.status === 200 && r.text.includes('Adel Haddad') && r.text.includes('Sara Ali') && r.text.includes('Workload points'));
    check('current month has no Next link', r.text.includes('pointer-events-none'));
    check('a junk month falls back to the current month', (await manager.get('/reports?month=zzz')).status === 200);
    check('an empty month says so', (await manager.get('/reports?month=2020-01')).text.includes('No assigned tickets in January 2020'));
    r = await manager.get('/reports/agents.csv');
    const csvLines = r.text.trim().split('\r\n').length;
    check('CSV downloads with one row per active agent', r.status === 200 && /text\/csv/.test(r.headers.get('content-type')) && csvLines === 3, `(${csvLines} lines)`);
    check('CSV has the workload columns', r.text.includes('workloadPoints') && r.text.includes('vsTeamAverage%'));
    check('exports are in the audit log', (await manager.get('/audit')).text.includes('report.agents'));

    // Known numbers: two agents, one month, hand-counted.
    const { buildAgentReport } = require('../lib/agentReport');
    const now = new Date('2026-06-20T12:00:00Z');
    const at = (d, h = 9) => new Date(Date.UTC(2026, 5, d, h));
    const mk = (id, who, priority, created, o = {}) => ({
      ticketId: id, assigneeEmail: who, priority, status: o.status || 'Open', createdAt: created,
      firstResponseAt: o.fr || null, resolvedAt: o.res || null,
    });
    const users = [
      { email: 'a@x', name: 'Ann', role: 'agent', active: true },
      { email: 'b@x', name: 'Bob', role: 'agent', active: true },
      { email: 'm@x', name: 'Mia', role: 'manager', active: true },
    ];
    const tix = [
      mk('1', 'a@x', 'Urgent', at(2), { fr: at(2, 10), res: at(2, 12), status: 'Resolved' }),
      mk('2', 'a@x', 'High', at(3), { fr: at(3, 10), res: at(4, 9), status: 'Resolved' }),
      mk('3', 'a@x', 'Low', at(5), { status: 'In Progress' }),
      mk('4', 'b@x', 'Low', at(6), { fr: at(6, 10), res: at(6, 11), status: 'Resolved' }),
      mk('5', 'b@x', 'Low', at(7), { status: 'Open' }),
      mk('6', null, 'High', at(8)),
      mk('7', 'a@x', 'Medium', new Date(Date.UTC(2026, 4, 28)), { fr: new Date(Date.UTC(2026, 4, 28, 10)), res: at(1, 9), status: 'Resolved' }),
    ];
    const rep = buildAgentReport(tix, users, '2026-06', now);
    const ann = rep.rows.find((x) => x.email === 'a@x');
    const bob = rep.rows.find((x) => x.email === 'b@x');
    check('managers are not listed as agents', rep.rows.length === 2);
    check('assigned counts only that month', ann.received === 3 && bob.received === 2);
    check('points weight priority (4+3+1 vs 1+1)', ann.points === 8 && bob.points === 2);
    check('priority split is right', ann.byPriority.Urgent === 1 && ann.byPriority.High === 1 && ann.byPriority.Low === 1 && ann.byPriority.Medium === 0);
    check('a ticket from last month, resolved this month, counts as resolved', ann.resolved === 3 && ann.resolvedPoints === 9);
    check('unassigned tickets are counted separately', rep.unassigned === 1);
    check('share and gap vs average are right', ann.share === 80 && bob.share === 20 && ann.vsAverage === 60 && bob.vsAverage === -60);
    check('heavy and light are flagged', ann.flag === 'heavy' && bob.flag === 'light');
    check('average first response in hours', ann.avgFirstResponse === 1 && bob.avgFirstResponse === 1);
    check('open now counts active work only', ann.openNow === 1 && bob.openNow === 1);
    check('heaviest agent is sorted first', rep.rows[0].email === 'a@x');
    const solo = buildAgentReport(tix, users.filter((x) => x.email !== 'b@x'), '2026-06', now);
    check('one agent alone gets no fairness flag', solo.canCompare === false && solo.rows[0].flag === 'none');
    const even = buildAgentReport([mk('a', 'a@x', 'High', at(2)), mk('b', 'b@x', 'High', at(3))], users, '2026-06', now);
    check('equal workloads are flagged in line', even.rows.every((x) => x.flag === 'even'));
    const off = buildAgentReport(tix, users.map((x) => (x.email === 'b@x' ? { ...x, active: false } : x)), '2026-06', now);
    check('a switched-off agent with work still appears, not compared', off.rows.some((x) => x.email === 'b@x' && x.flag === 'none'));
    const quiet = buildAgentReport([], users.map((x) => (x.email === 'b@x' ? { ...x, active: false } : x)), '2026-06', now);
    check('a switched-off agent with no work is hidden', quiet.rows.length === 1);

    console.log('\nDuplicates panel summary');
    const { summarizeForAgent } = require('../lib/duplicates');
    const m1 = { ticketId: 'T-1', title: 'old title', status: 'Open', score: 0.9 };
    const m2 = { ticketId: 'T-2', title: 'Two', status: 'Open', score: 0.2 };
    const m3 = { ticketId: 'T-3', title: 'Three', status: 'Closed', score: 0.95 };
    const sum = await summarizeForAgent(
      { ai: { status: 'ok', matches: [m1, m3] }, baseline: { status: 'ok', matches: [m1, m2] } },
      async (id) => (id === 'T-1' ? { status: 'Resolved', title: 'New title' } : null)
    );
    check('one list, no repeats', sum.matches.length === 3);
    check('both methods agreeing = likely', sum.matches[0].ticketId === 'T-1' && sum.matches[0].level === 'likely' && sum.likely === 1);
    check('one method only = possibly related', sum.matches.find((x) => x.ticketId === 'T-2').level === 'possible');
    check('likely sorts above stronger single-method matches', sum.matches[0].ticketId === 'T-1');
    check('status and title are refreshed from the live ticket', sum.matches[0].status === 'Resolved' && sum.matches[0].title === 'New title');
    check('a missing live ticket keeps the stored values', sum.matches.find((x) => x.ticketId === 'T-3').status === 'Closed');
    const skip = await summarizeForAgent({ ai: { status: 'skipped', reason: 'No key' }, baseline: { status: 'ok', matches: [m2] } });
    check('skipped AI is reported, keyword results still shown', skip.aiUsed === false && skip.aiProblem === 'No key' && skip.matches.length === 1);
    check('no result yet gives null', (await summarizeForAgent(null)) === null);
  } finally {
    proc.kill();
    fs.rmSync(uploads, { recursive: true, force: true });
  }
  console.log(`\n${passes} passed, ${failures} failed`);
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
