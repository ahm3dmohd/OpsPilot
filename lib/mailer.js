// Email, optional. Three modes, picked from the environment:
//
//   SMTP_HOST set          -> real email through that SMTP server
//   MAIL_TRANSPORT=console -> nothing leaves the machine; each email is
//                             printed to the console and kept in `outbox`
//                             (handy for demos and tests)
//   neither                -> email is off, and everything else still works
//
// send() never throws: a mail server being down must not break the action
// that triggered the email.
const nodemailer = require('nodemailer');

const outbox = []; // last 50 emails in console mode
let transport = null;

function mode() {
  if (process.env.MAIL_TRANSPORT === 'console') return 'console';
  if (process.env.SMTP_HOST) return 'smtp';
  return 'off';
}

const isConfigured = () => mode() !== 'off';

function getTransport() {
  if (transport) return transport;
  if (mode() === 'smtp') {
    const port = parseInt(process.env.SMTP_PORT, 10) || 587;
    transport = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port,
      secure: port === 465,
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000,
    });
  } else {
    transport = nodemailer.createTransport({ jsonTransport: true });
  }
  return transport;
}

// Base URL used in email links. Set APP_URL when deployed.
function appUrl() {
  return (process.env.APP_URL || `http://localhost:${process.env.PORT || 3000}`).replace(/\/+$/, '');
}

async function send({ to, subject, text }) {
  if (!isConfigured()) return false;
  try {
    const message = { from: process.env.MAIL_FROM || 'OpsPilot <no-reply@opspilot.local>', to, subject, text };
    await getTransport().sendMail(message);
    if (mode() === 'console') {
      outbox.push({ to, subject, text, at: new Date() });
      if (outbox.length > 50) outbox.shift();
      console.log(`[mail] to ${to}: ${subject}\n${text.split('\n').map((l) => `[mail]   ${l}`).join('\n')}`);
    }
    return true;
  } catch (err) {
    console.error(`Email to ${to} failed:`, err.message);
    return false;
  }
}

// Test helper: forget the cached transport and any captured emails.
function reset() {
  transport = null;
  outbox.length = 0;
}

module.exports = { send, isConfigured, mode, appUrl, outbox, reset };
