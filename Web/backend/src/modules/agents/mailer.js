/**
 * Email delivery for the agents (nodemailer).
 *   SMTP_HOST set  → real SMTP delivery (credentials only from environment variables)
 *   SMTP_HOST empty → "outbox" mode: the full email is written to <UPLOAD_DIR>/outbox/*.eml and recorded with
 *                     transport OUTBOX, so nobody is told it was emailed when it was not.
 */
const fs = require('fs');
const path = require('path');
const nodemailer = require('nodemailer');
const env = require('../../config/env');

const smtpConfigured = () => Boolean(process.env.SMTP_HOST);
const fromAddress = () => process.env.MAIL_FROM || process.env.SMTP_USER || 'SuperLink ISP CRM Automation <no-reply@localhost>';

let transporter = null;
const getTransport = () => {
  if (transporter) return transporter;
  transporter = smtpConfigured()
    ? nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT) || 587,
      secure: String(process.env.SMTP_SECURE || '').toLowerCase() === 'true',
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
      connectionTimeout: 15000,
      greetingTimeout: 15000,
      socketTimeout: 20000
    })
    : nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'unix' });
  return transporter;
};

/** Tests can swap the sender to simulate SMTP failures without a network */
let override = null;
const setSender = (fn) => { override = fn; };

/** Sends one email. Resolves { transport, messageId } or throws with the SMTP error message. */
const send = async ({ to, subject, text }) => {
  if (override) return override({ to, subject, text });
  const t = getTransport();
  const info = await t.sendMail({ from: fromAddress(), to, subject, text });
  if (smtpConfigured()) return { transport: 'SMTP', messageId: info.messageId };
  const dir = path.join(process.cwd(), env.uploadDir, 'outbox');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}-${Math.random().toString(36).slice(2, 8)}.eml`);
  fs.writeFileSync(file, info.message);
  return { transport: 'OUTBOX', messageId: path.basename(file) };
};

module.exports = { send, setSender, smtpConfigured };
