// AI assistant chat: a Claude-style conversation page backed by Gemini.
//
//   GET  /assistant          the chat page (history comes from the session)
//   POST /assistant/message  { message } -> streamed answer (server-sent events)
//   POST /assistant/reset    start a new chat
//
// What the model may know is decided in lib/chatContext.js, per role.
// Conversation history lives in the session (req.session.chat), so it is
// remembered until logout or restart and never touches the database.

const express = require('express');
const router = express.Router();
const { requireLogin, asyncHandler } = require('../middleware/auth');
const gemini = require('../lib/gemini');
const { buildContext } = require('../lib/chatContext');
const { logAction } = require('../lib/activity');

const MAX_MESSAGE = 2000; // characters per question
const MAX_HISTORY = 16; // messages remembered (8 exchanges)
const RATE = { windowMs: 10 * 60 * 1000, max: 20 }; // 20 questions per 10 minutes per user

// Every question costs Gemini quota, so each user gets a small allowance and
// one answer at a time. In memory like the sessions: fine for one process.
const recent = new Map(); // email -> [timestamps]
const inFlight = new Set(); // emails with an answer being written

function allowed(email) {
  const now = Date.now();
  const hits = (recent.get(email) || []).filter((t) => now - t < RATE.windowMs);
  if (hits.length >= RATE.max) {
    recent.set(email, hits);
    return false;
  }
  hits.push(now);
  recent.set(email, hits);
  return true;
}

const STARTERS = {
  end_user: ["What's the status of my tickets?", 'How do I fix a VPN that keeps disconnecting?', 'Is there a help article about resetting my password?'],
  agent: ['What should I work on first?', 'Summarise the tickets assigned to me', 'Which tickets are close to missing their SLA?'],
  manager: ["Give me a summary of the helpdesk right now", 'Which agents have the most work in progress?', 'What is at risk of breaching SLA?'],
};

// JSON for a <script type="application/json"> tag: "<" is escaped so the
// text can never close the tag early.
const safeJson = (value) => JSON.stringify(value).replace(/</g, '\\u003c');

router.get('/', requireLogin, (req, res) => {
  const user = req.session.user;
  res.render('assistant', {
    title: 'Assistant',
    configured: gemini.isConfigured(),
    starters: STARTERS[user.role] || STARTERS.end_user,
    historyJson: safeJson({ messages: req.session.chat || [], refs: req.session.chatRefs || [] }),
  });
});

// JSON-only: a plain HTML form on another site can't send this content type
// without CORS, which is the CSRF protection for these two POSTs.
const jsonOnly = (req, res, next) => (req.is('application/json') ? next() : res.status(415).json({ error: 'Expected JSON.' }));

router.post('/reset', requireLogin, jsonOnly, (req, res) => {
  delete req.session.chat;
  delete req.session.chatRefs;
  req.session.save(() => res.json({ ok: true }));
});

router.post('/message', requireLogin, jsonOnly, asyncHandler(async (req, res) => {
  const user = req.session.user;
  const message = String((req.body && req.body.message) || '').trim().slice(0, MAX_MESSAGE);

  // Problems found before streaming starts are ordinary JSON errors.
  if (!message) return res.status(400).json({ error: 'Type a question first.' });
  if (!gemini.isConfigured()) return res.status(503).json({ error: 'The assistant is not set up yet: add GEMINI_API_KEY to .env and restart the server.' });
  if (inFlight.has(user.email)) return res.status(409).json({ error: 'Wait for the current answer to finish.' });
  if (!allowed(user.email)) return res.status(429).json({ error: 'You have asked a lot of questions in a short time. Try again in a few minutes.' });

  inFlight.add(user.email);
  res.status(200).set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no', // tell proxies (nginx) not to hold the stream back
  });
  res.flushHeaders();

  const send = (event, data) => {
    if (res.writableEnded || res.destroyed) return;
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  // Stop button or closed tab: cancel the Gemini request too.
  const abort = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) abort.abort();
  });

  try {
    let history = (req.session.chat || []).slice(-MAX_HISTORY);
    while (history.length && history[0].role !== 'user') history = history.slice(1); // Gemini wants user-first turns

    // The last couple of questions pick which KB articles go in the prompt, so
    // a follow-up like "and the second one?" still finds the right article.
    const queryText = [...history.filter((m) => m.role === 'user').slice(-1).map((m) => m.text), message].join('\n');
    const { system, refs } = await buildContext(user, queryText);
    send('meta', { refs });

    let answer = '';
    let finish = null;
    for await (const ev of gemini.streamChat({ system, messages: [...history, { role: 'user', text: message }], signal: abort.signal })) {
      if (ev.type === 'text') {
        answer += ev.text;
        send('delta', { text: ev.text });
      } else if (ev.type === 'finish') {
        finish = ev.reason;
      }
    }
    if (!answer.trim()) {
      throw new gemini.GeminiError('Empty answer', { userMessage: 'Gemini returned an empty answer. Try rephrasing the question.' });
    }

    // Only a finished exchange is remembered, so the turns always alternate.
    req.session.chat = [...history, { role: 'user', text: message }, { role: 'assistant', text: answer }].slice(-MAX_HISTORY);
    req.session.chatRefs = [...new Set([...(req.session.chatRefs || []), ...refs.tickets, ...refs.articles])].slice(-300);
    await new Promise((resolve) => req.session.save(resolve));
    send('done', { truncated: finish === 'MAX_TOKENS' });
    // Log that a question was asked, never what it said.
    await logAction(user, 'assistant.message', { chars: message.length });
  } catch (err) {
    if (!abort.signal.aborted) {
      console.error('Assistant error:', err.message);
      send('error', { message: err.userMessage || 'Something went wrong while answering. Try again.' });
    }
  } finally {
    inFlight.delete(user.email);
    res.end();
  }
}));

module.exports = router;
