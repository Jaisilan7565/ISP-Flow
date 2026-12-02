/**
 * ⑥ AI AGENTS — Invoice Tracking, Payment Due Alerts, Payment Records, Invoice Send Alerts + the AI assistant.
 * Uses the existing JWT auth, company scoping and role permissions. Read endpoints need billing.view;
 * running/resending alerts needs billing.manage; settings and alert reset need settings.manage (company admin).
 */
const router = require('express').Router();
const Joi = require('joi');
const db = require('../../config/db');
const ApiError = require('../../utils/apiError');
const { ah, today } = require('../../utils/helpers');
const { sendSuccess } = require('../../utils/response');
const validate = require('../../middlewares/validate.middleware');
const { authenticate, requireTenant, requirePerm } = require('../../middlewares/auth.middleware');
const { can } = require('../../constants/roles');
const { guardIds } = require('../../validation/rules');
const activity = require('../../utils/activity');
const data = require('./data');
const reminders = require('./reminders');
const assistant = require('./assistant');
const mailer = require('./mailer');
const invoiceSend = require('./invoiceSend');

router.use(authenticate, requireTenant);

/** Simple per-user rate limit for the assistant (protects the API key's budget) */
const hits = new Map();
const chatLimit = (req, res, next) => {
  const now = Date.now(); const key = req.user.id;
  const list = (hits.get(key) || []).filter((t) => now - t < 60000);
  if (list.length >= 15) return next(new ApiError(429, 'Too many questions in a minute — please wait a moment.'));
  list.push(now); hits.set(key, list); return next();
};

router.post('/chat', requirePerm('billing.view'), chatLimit, validate(Joi.object({
  question: Joi.string().trim().min(2).max(2000).required(),
  history: Joi.array().items(Joi.object({ role: Joi.string().valid('user', 'assistant').required(), content: Joi.string().allow('').max(20000).required() })).max(40).default([])
})), ah(async (req, res) => sendSuccess(res, await assistant.ask({ user: req.user, tenantId: req.tenantId, question: req.body.question, history: req.body.history }))));

/** Overview for the AI Agents screen: status of each agent + headline numbers */
router.get('/overview', requirePerm('billing.view'), ah(async (req, res) => {
  const t = req.tenantId;
  const [summary, upcoming, balances, settings, lastRuns, reminderCounts] = await Promise.all([
    data.invoiceSummary(t, {}),
    data.getUpcomingPayments(t, { days: 7 }),
    data.getOutstandingBalances(t),
    reminders.getSettings(t),
    db.many(`SELECT DISTINCT ON (agent) agent, trigger, status, started_at, finished_at, error, summary FROM agent_runs
              WHERE tenant_id = $1 AND agent <> 'ASSISTANT' ORDER BY agent, started_at DESC`, [t]),
    db.one(`SELECT COUNT(*) FILTER (WHERE status = 'SENT')::int AS sent, COUNT(*) FILTER (WHERE status = 'FAILED')::int AS failed,
                   COUNT(*) FILTER (WHERE status = 'SENT' AND (sent_at AT TIME ZONE $3)::date = $2::date)::int AS sent_today FROM payment_reminders WHERE tenant_id = $1`,
    [t, today(), process.env.APP_TIMEZONE || 'Asia/Kolkata'])
  ]);
  const invoiceAlerts = await invoiceSend.list(t, { status: 'OPEN' });
  const recipients = await reminders.recipientsFor(t, settings);
  return sendSuccess(res, {
    today: today(),
    assistant_configured: assistant.configured(),
    assistant_provider: assistant.providerLabel(),
    email: { smtp_configured: mailer.smtpConfigured(), recipients, reminders_enabled: settings.reminders_enabled, days_before: settings.reminder_days_before },
    invoice_summary: summary,
    upcoming,
    balances,
    reminders: reminderCounts,
    invoice_alerts_open: invoiceAlerts,
    last_runs: lastRuns
  });
}));

router.get('/invoices', requirePerm('billing.view'), ah(async (req, res) => sendSuccess(res, await data.getInvoices(req.tenantId, {
  status: req.query.status ? String(req.query.status).split(',') : undefined, customer: req.query.customer, from: req.query.from, to: req.query.to, limit: 200
}))));
router.get('/upcoming', requirePerm('billing.view'), ah(async (req, res) => sendSuccess(res, await data.getUpcomingPayments(req.tenantId, { days: Number(req.query.days) || 7 }))));
router.get('/reminders', requirePerm('billing.view'), ah(async (req, res) => sendSuccess(res, await data.getReminderHistory(req.tenantId, { limit: Number(req.query.limit) || 100 }))));
router.get('/reminders/:id/email', requirePerm('billing.view'), ah(async (req, res) => {
  const r = await db.one('SELECT subject, body, recipients, status, transport, last_error FROM payment_reminders WHERE id = $1 AND tenant_id = $2', [req.params.id, req.tenantId]);
  if (!r) throw ApiError.notFound('Reminder');
  return sendSuccess(res, r);
}));
router.get('/runs', requirePerm('billing.view'), ah(async (req, res) => sendSuccess(res, await db.many(
  `SELECT r.id, r.agent, r.trigger, r.run_date::text AS run_date, r.status, r.summary, r.error, r.started_at, r.finished_at, u.name AS user_name
     FROM agent_runs r LEFT JOIN users u ON u.id = r.user_id WHERE r.tenant_id = $1 ORDER BY r.started_at DESC LIMIT 100`, [req.tenantId]))));

router.get('/payments/report', requirePerm('billing.view'), ah(async (req, res) => {
  const r = await data.paymentReport(req.tenantId, { period: req.query.period === 'today' ? 'today' : 'month', month: req.query.month });
  if (!can(req.user.role, 'treasury.view')) r.paid_out = null;
  return sendSuccess(res, r);
}));
router.get('/payments/compare', requirePerm('billing.view'), ah(async (req, res) => sendSuccess(res, await data.compareInvoicesWithPayments(req.tenantId, { customer: req.query.customer }))));
router.get('/payments/duplicates', requirePerm('billing.view'), ah(async (req, res) => sendSuccess(res, await data.findDuplicatePayments(req.tenantId))));
router.get('/balances', requirePerm('billing.view'), ah(async (req, res) => sendSuccess(res, await data.getOutstandingBalances(req.tenantId))));

/** Run the payment-due check now (the scheduler also runs it daily) — duplicate-safe */
router.post('/reminders/run', requirePerm('billing.manage'), ah(async (req, res) => {
  const s = await reminders.runDueAlerts(req.tenantId, { trigger: 'MANUAL', userId: req.user.id });
  const inv = await invoiceSend.runInvoiceSendAlerts(req.tenantId, { trigger: 'MANUAL', userId: req.user.id });
  await reminders.runDailySummaries(req.tenantId, { trigger: 'MANUAL', userId: req.user.id });
  s.invoice_send = inv;
  await activity.log(null, { tenantId: req.tenantId, userId: req.user.id, entityType: 'AI_AGENT', action: 'AI_ALERTS_RUN',
    message: `Payment alert check run by ${req.user.name}: ${s.sent.length} sent, ${s.failed.length} failed, ${s.skipped_already_sent.length} already sent earlier; invoice send alerts: ${inv.sent.length} sent` });
  return sendSuccess(res, s, `Payment alerts: ${s.sent.length} sent${s.failed.length ? `, ${s.failed.length} failed` : ''}${s.skipped_already_sent.length ? `, ${s.skipped_already_sent.length} already sent before` : ''} · Invoice send alerts: ${inv.sent.length} sent${inv.failed.length ? `, ${inv.failed.length} failed` : ''}${inv.closed.length ? `, ${inv.closed.length} closed` : ''}`);
}));

router.post('/reminders/send', requirePerm('billing.manage'), validate(Joi.object({ invoiceNumber: Joi.string().trim().max(64).required() })), ah(async (req, res) => {
  const r = await reminders.sendManualReminder(req.tenantId, { invoiceNumber: req.body.invoiceNumber, userId: req.user.id, triggeredBy: 'MANUAL' });
  if (!r.ok) throw ApiError.conflict(r.error);
  return sendSuccess(res, r, `Reminder for ${r.invoice} ${r.transport === 'OUTBOX' ? 'saved to outbox' : 'sent'}`);
}));

router.post('/reminders/:id/reset', requirePerm('settings.manage'), ah(async (req, res) => {
  const r = await reminders.resetReminder(req.tenantId, req.params.id, req.user.id);
  if (!r) throw ApiError.notFound('Active reminder');
  return sendSuccess(res, r, 'Reminder reset — the next check can send it again');
}));

/** Invoice send alerts: renewal invoices to send to clients (7 days before renewal, repeated every 3 days until done) */
router.get('/invoice-alerts', requirePerm('billing.view'), ah(async (req, res) => sendSuccess(res, await invoiceSend.list(req.tenantId, {
  status: ['OPEN', 'DONE', 'CLOSED'].includes(req.query.status) ? req.query.status : undefined, limit: Number(req.query.limit) || 100 }))));
router.get('/invoice-alerts/:id/emails', requirePerm('billing.view'), ah(async (req, res) => sendSuccess(res, await invoiceSend.mails(req.tenantId, req.params.id))));
router.post('/invoice-alerts/:id/done', requirePerm('billing.manage'), validate(Joi.object({ note: Joi.string().trim().allow('').max(500).default('') })), ah(async (req, res) => {
  const r = await invoiceSend.markDone(req.tenantId, req.params.id, req.user.id, req.body.note);
  if (!r) throw ApiError.notFound('Open invoice send alert');
  return sendSuccess(res, r, 'Marked as sent — no more reminders for this renewal');
}));

router.get('/settings', requirePerm('billing.view'), ah(async (req, res) => {
  const s = await reminders.getSettings(req.tenantId);
  return sendSuccess(res, { ...s, effective_recipients: await reminders.recipientsFor(req.tenantId, s), smtp_configured: mailer.smtpConfigured(), assistant_configured: assistant.configured(), assistant_provider: assistant.providerLabel() });
}));

router.put('/settings', requirePerm('settings.manage'), validate(Joi.object({
  reminderEmails: Joi.string().allow('').max(2000).required(),
  remindersEnabled: Joi.boolean().required(),
  overdueAlertsEnabled: Joi.boolean().required(),
  reminderDaysBefore: Joi.number().integer().min(1).max(30).default(2),
  invoiceSendEnabled: Joi.boolean().default(true),
  invoiceSendDaysBefore: Joi.number().integer().min(1).max(30).default(7),
  invoiceSendRepeatDays: Joi.number().integer().min(1).max(15).default(3)
})), ah(async (req, res) => {
  const b = req.body;
  const emails = reminders.parseEmails(b.reminderEmails);
  const bad = String(b.reminderEmails).split(/[,;\s]+/).filter((e) => e.trim() && !emails.includes(e.trim().toLowerCase()));
  if (bad.length) throw ApiError.badRequest(`Not a valid email: ${bad.join(', ')}`);
  await db.query(
    `INSERT INTO agent_settings (tenant_id, reminder_emails, reminders_enabled, overdue_alerts_enabled, reminder_days_before, updated_by, updated_at,
       invoice_send_enabled, invoice_send_days_before, invoice_send_repeat_days)
     VALUES ($1,$2,$3,$4,$5,$6,NOW(),$7,$8,$9)
     ON CONFLICT (tenant_id) DO UPDATE SET reminder_emails = $2, reminders_enabled = $3, overdue_alerts_enabled = $4, reminder_days_before = $5, updated_by = $6, updated_at = NOW(),
       invoice_send_enabled = $7, invoice_send_days_before = $8, invoice_send_repeat_days = $9`,
    [req.tenantId, emails.join(', '), b.remindersEnabled, b.overdueAlertsEnabled, b.reminderDaysBefore, req.user.id, b.invoiceSendEnabled, b.invoiceSendDaysBefore, b.invoiceSendRepeatDays]);
  await activity.log(null, { tenantId: req.tenantId, userId: req.user.id, entityType: 'AI_AGENT', action: 'AI_SETTINGS_UPDATED',
    message: `Payment alert settings changed: recipients ${emails.join(', ') || '(none)'}, D-${b.reminderDaysBefore}, reminders ${b.remindersEnabled ? 'on' : 'off'}, overdue alerts ${b.overdueAlertsEnabled ? 'on' : 'off'}; invoice send alerts ${b.invoiceSendEnabled ? `on (${b.invoiceSendDaysBefore} days before renewal, repeat every ${b.invoiceSendRepeatDays} days)` : 'off'}` });
  return sendSuccess(res, await reminders.getSettings(req.tenantId), 'Alert settings saved');
}));

guardIds(router, ['id']);

module.exports = router;
