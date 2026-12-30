// Gemini text generation (streaming) for the assistant chat.
//
// embeddings.js only does embeddings; this file is the "talks back" half.
// Same key rules: GEMINI_API_KEY wins, otherwise LLM_API_KEY is reused when
// it is not an OpenAI key ("sk-..." keys belong to the OpenAI embeddings
// path in embeddings.js).
//
// The key stays on the server: the browser only ever talks to /assistant,
// never to Google. It is sent in a header, not the URL, so it can't end up
// in access logs.

const DEFAULT_MODEL = 'gemini-3.8-flash';
const DEFAULT_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const TIMEOUT_MS = 90000; // whole answer, not just the first byte
const MAX_OUTPUT_TOKENS = 2048;

class GeminiError extends Error {
  // userMessage is safe to show in the chat; message is for the server log.
  constructor(message, { status = null, userMessage = null } = {}) {
    super(message);
    this.name = 'GeminiError';
    this.status = status;
    this.userMessage = userMessage || 'The assistant could not get an answer from Gemini. Try again in a moment.';
  }
}

function config() {
  let apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    const shared = (process.env.LLM_API_KEY || '').trim();
    if (shared && !shared.startsWith('sk-')) apiKey = shared;
  }
  if (!apiKey) return null;
  return {
    apiKey,
    model: (process.env.GEMINI_MODEL || DEFAULT_MODEL).trim(),
    // Only overridden by the test harness (a fake Gemini on localhost).
    base: (process.env.GEMINI_BASE_URL || DEFAULT_BASE).replace(/\/+$/, ''),
  };
}

function friendlyMessage(status, apiMessage, model) {
  if (status === 400 && /api key/i.test(apiMessage || '')) return 'Gemini rejected the API key. Check GEMINI_API_KEY in .env.';
  if (status === 401 || status === 403) return 'Gemini refused the request. Check that the API key is valid and has access to the model.';
  if (status === 404) return `Gemini does not recognise the model "${model}". Set GEMINI_MODEL in .env to a current model.`;
  if (status === 429) return 'The Gemini quota or rate limit was reached. Wait a minute and try again.';
  if (status >= 500) return 'Gemini is having problems right now. Try again shortly.';
  return null;
}

// Turns an SSE text block ("event: x\ndata: {...}") into parsed JSON, or null.
function parseSseBlock(block) {
  const data = block
    .split(/\r?\n/)
    .filter((l) => l.startsWith('data:'))
    .map((l) => l.slice(5).trimStart())
    .join('\n');
  if (!data || data === '[DONE]') return null;
  try {
    return JSON.parse(data);
  } catch {
    return null;
  }
}

// Streams an answer. Yields { type: 'text', text } for each piece and one
// { type: 'finish', reason } at the end. Throws GeminiError on failure.
//
//   system   - system instruction text
//   messages - [{ role: 'user' | 'assistant', text }], ending with a user turn
//   signal   - optional AbortSignal (client disconnected / pressed Stop)
async function* streamChat({ system, messages, signal }) {
  const cfg = config();
  if (!cfg) throw new GeminiError('No Gemini API key configured', { userMessage: 'The assistant is not set up yet: add GEMINI_API_KEY to .env and restart the server.' });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const onAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }

  try {
    let res;
    try {
      res = await fetch(`${cfg.base}/models/${encodeURIComponent(cfg.model)}:streamGenerateContent?alt=sse`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': cfg.apiKey },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents: messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.text }] })),
          generationConfig: { maxOutputTokens: MAX_OUTPUT_TOKENS },
        }),
        signal: controller.signal,
      });
    } catch (err) {
      if (controller.signal.aborted && !(signal && signal.aborted)) {
        throw new GeminiError('Gemini request timed out', { userMessage: 'Gemini took too long to answer. Try again.' });
      }
      if (signal && signal.aborted) throw err; // the caller cancelled; not an error to report
      throw new GeminiError(`Network error: ${err.message}`, { userMessage: 'Could not reach Gemini. Check the internet connection and try again.' });
    }

    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      const apiMessage = (body.error && (body.error.message || body.error)) || res.statusText;
      throw new GeminiError(`HTTP ${res.status}: ${apiMessage}`, { status: res.status, userMessage: friendlyMessage(res.status, String(apiMessage), cfg.model) });
    }

    const decoder = new TextDecoder();
    let buffer = '';
    let finishReason = null;
    let sawText = false;

    // Handles one parsed chunk; returns text pieces to yield.
    const handle = (json) => {
      const pieces = [];
      if (json.promptFeedback && json.promptFeedback.blockReason) {
        throw new GeminiError(`Prompt blocked: ${json.promptFeedback.blockReason}`, { userMessage: "Gemini's safety filter blocked that message. Try rephrasing it." });
      }
      const cand = json.candidates && json.candidates[0];
      if (!cand) return pieces;
      for (const part of (cand.content && cand.content.parts) || []) {
        if (part.text && !part.thought) pieces.push(part.text);
      }
      if (cand.finishReason) finishReason = cand.finishReason;
      return pieces;
    };

    try {
      for await (const chunk of res.body) {
        buffer += decoder.decode(chunk, { stream: true });
        let m;
        while ((m = /\r?\n\r?\n/.exec(buffer))) {
          const block = buffer.slice(0, m.index);
          buffer = buffer.slice(m.index + m[0].length);
          const json = parseSseBlock(block);
          if (!json) continue;
          for (const text of handle(json)) {
            sawText = true;
            yield { type: 'text', text };
          }
        }
      }
      buffer += decoder.decode();
      const last = buffer.trim() ? parseSseBlock(buffer) : null;
      if (last) for (const text of handle(last)) { sawText = true; yield { type: 'text', text }; }
    } catch (err) {
      if (err instanceof GeminiError) throw err;
      if (signal && signal.aborted) throw err;
      if (controller.signal.aborted) throw new GeminiError('Gemini stream timed out', { userMessage: 'Gemini took too long to answer. Try again.' });
      throw new GeminiError(`Stream error: ${err.message}`, { userMessage: 'The connection to Gemini dropped mid-answer. Try again.' });
    }

    if (!sawText && finishReason && finishReason !== 'STOP') {
      throw new GeminiError(`No text, finishReason ${finishReason}`, { userMessage: "Gemini's safety filter blocked that answer. Try rephrasing the question." });
    }
    yield { type: 'finish', reason: finishReason };
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

module.exports = { streamChat, GeminiError, isConfigured: () => !!config(), modelName: () => (config() || {}).model || DEFAULT_MODEL };
