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
const ispInvoice = require('./ispInvoice');
const linkMonitor = require('./linkMonitor');

router.use(authenticate, requireTenant);

/** Comma-separated TCP ports, e.g. "80,443,8291" (empty = none) */
const PORTS = Joi.string().trim().allow('').max(64).pattern(/^\d{1,5}(\s*,\s*\d{1,5})*$/).custom((v, h) => (v.split(',').every((p) => Number(p) > 0 && Number(p) < 65536) ? v : h.message('Ports must be between 1 and 65535')))
  .messages({ 'string.pattern.base': 'Ports: numbers separated by commas, e.g. 80,443,8291' });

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
  const ispAlerts = await ispInvoice.list(t, { status: 'OPEN' });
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
    isp_invoice_alerts_open: ispAlerts,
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
  const isp = await ispInvoice.runIspInvoiceAlerts(req.tenantId, { trigger: 'MANUAL', userId: req.user.id });
  await reminders.runDailySummaries(req.tenantId, { trigger: 'MANUAL', userId: req.user.id });
  s.invoice_send = inv;
  s.isp_invoice = isp;
  await activity.log(null, { tenantId: req.tenantId, userId: req.user.id, entityType: 'AI_AGENT', action: 'AI_ALERTS_RUN',
    message: `Payment alert check run by ${req.user.name}: ${s.sent.length} sent, ${s.failed.length} failed, ${s.skipped_already_sent.length} already sent earlier; invoice send alerts: ${inv.sent.length} sent; ISP invoice alerts: ${isp.sent.length} sent` });
  return sendSuccess(res, s, `Payment alerts: ${s.sent.length} sent${s.failed.length ? `, ${s.failed.length} failed` : ''}${s.skipped_already_sent.length ? `, ${s.skipped_already_sent.length} already sent before` : ''} · Invoice send alerts: ${inv.sent.length} sent${inv.failed.length ? `, ${inv.failed.length} failed` : ''}${inv.closed.length ? `, ${inv.closed.length} closed` : ''} · ISP invoice alerts: ${isp.sent.length} sent${isp.failed.length ? `, ${isp.failed.length} failed` : ''}`);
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

/** ISP invoice alerts: renewal invoices expected FROM the ISP (3 days before renewal, repeated every 3 days until received) */
router.get('/isp-invoice-alerts', requirePerm('billing.view'), ah(async (req, res) => sendSuccess(res, await ispInvoice.list(req.tenantId, {
  status: ['OPEN', 'RECEIVED', 'CLOSED'].includes(req.query.status) ? req.query.status : undefined, limit: Number(req.query.limit) || 100 }))));
router.get('/isp-invoice-alerts/:id/emails', requirePerm('billing.view'), ah(async (req, res) => sendSuccess(res, await ispInvoice.mails(req.tenantId, req.params.id))));
router.post('/isp-invoice-alerts/:id/received', requirePerm('billing.manage'), validate(Joi.object({
  invoiceNumber: Joi.string().trim().allow('').max(64).default(''),
  amount: Joi.number().min(0).max(1e10).allow(null).default(null),
  invoiceDate: Joi.date().iso().allow(null, '').default(null),
  note: Joi.string().trim().allow('').max(500).default('')
})), ah(async (req, res) => {
  const b = req.body;
  const r = await ispInvoice.markReceived(req.tenantId, req.params.id, req.user.id, {
    invoiceNumber: b.invoiceNumber || null, amount: b.amount, invoiceDate: b.invoiceDate ? new Date(b.invoiceDate).toISOString().slice(0, 10) : null, note: b.note });
  if (!r) throw ApiError.notFound('Open ISP invoice alert');
  return sendSuccess(res, r, 'Marked as received — no more reminders for this ISP renewal invoice');
}));

/* ---------------- Link Monitor: LIVE static-IP sites checked every minute, emails when down past the grace period ---------------- */
router.get('/link-monitor', requirePerm('implementation.view'), ah(async (req, res) => sendSuccess(res, await linkMonitor.overview(req.tenantId))));
router.get('/link-monitor/incidents/:id/emails', requirePerm('implementation.view'), ah(async (req, res) => sendSuccess(res, await linkMonitor.incidentMails(req.tenantId, req.params.id))));
router.post('/link-monitor/check/:id', requirePerm('settings.manage'), ah(async (req, res) => {
  const r = await linkMonitor.checkSite(req.tenantId, req.params.id);
  if (!r) throw ApiError.notFound('Site');
  return sendSuccess(res, r, r.error ? r.error : `${r.site} (${r.ip}) is ${r.up ? `UP${r.method ? ` via ${r.method}` : ''}${r.rttMs != null ? ` · ${r.rttMs} ms` : ''}` : 'NOT reachable'}`);
}));
router.post('/link-monitor/run', requirePerm('settings.manage'), ah(async (req, res) => {
  const r = await linkMonitor.runLinkMonitor(req.tenantId, { trigger: 'MANUAL', userId: req.user.id });
  return sendSuccess(res, r, r.disabled ? 'Link Monitor is switched off in Settings' : `Checked ${r.checked} site(s): ${r.up} up, ${r.down} down${r.degraded ? ' — most sites unreachable, server connectivity suspected' : ''}`);
}));
router.post('/link-monitor/test-email', requirePerm('settings.manage'), ah(async (req, res) => {
  const r = await linkMonitor.sendTestEmail(req.tenantId, req.user.name);
  if (!r.ok) throw ApiError.conflict(r.error);
  return sendSuccess(res, r, r.transport === 'OUTBOX' ? 'Test email saved to the server outbox (SMTP not configured)' : `Test email sent to ${r.recipients.join(', ')}`);
}));

router.get('/settings', requirePerm('billing.view'), ah(async (req, res) => {
  const s = await linkMonitor.getSettings(req.tenantId);
  return sendSuccess(res, { ...s, effective_recipients: await reminders.recipientsFor(req.tenantId, s), monitor_effective_recipients: await linkMonitor.recipientsFor(req.tenantId, s), smtp_configured: mailer.smtpConfigured(), assistant_configured: assistant.configured(), assistant_provider: assistant.providerLabel() });
}));

router.put('/settings', requirePerm('settings.manage'), validate(Joi.object({
  reminderEmails: Joi.string().allow('').max(2000).required(),
  remindersEnabled: Joi.boolean().required(),
  overdueAlertsEnabled: Joi.boolean().required(),
  reminderDaysBefore: Joi.number().integer().min(1).max(30).default(2),
  invoiceSendEnabled: Joi.boolean().default(true),
  invoiceSendDaysBefore: Joi.number().integer().min(1).max(30).default(7),
  invoiceSendRepeatDays: Joi.number().integer().min(1).max(15).default(3),
  // ISP invoice alerts — optional, left unchanged when not sent
  ispInvoiceEnabled: Joi.boolean(),
  ispInvoiceDaysBefore: Joi.number().integer().min(0).max(30),
  ispInvoiceRepeatDays: Joi.number().integer().min(1).max(15),
  // Link Monitor — optional, left unchanged when not sent
  monitorEnabled: Joi.boolean(),
  monitorEmails: Joi.string().allow('').max(2000),
  monitorGraceMinutes: Joi.number().integer().min(5).max(240),
  monitorIntervalSeconds: Joi.number().integer().min(30).max(900),
  monitorRepeatHours: Joi.number().integer().min(0).max(48),
  monitorDefaultPorts: PORTS
})), ah(async (req, res) => {
  const b = req.body;
  const emails = reminders.parseEmails(b.reminderEmails);
  const bad = String(b.reminderEmails).split(/[,;\s]+/).filter((e) => e.trim() && !emails.includes(e.trim().toLowerCase()));
  if (bad.length) throw ApiError.badRequest(`Not a valid email: ${bad.join(', ')}`);
  const monitorEmails = b.monitorEmails === undefined ? undefined : reminders.parseEmails(b.monitorEmails);
  if (monitorEmails) {
    const badM = String(b.monitorEmails).split(/[,;\s]+/).filter((e) => e.trim() && !monitorEmails.includes(e.trim().toLowerCase()));
    if (badM.length) throw ApiError.badRequest(`Not a valid email: ${badM.join(', ')}`);
  }
  await db.query(
    `INSERT INTO agent_settings (tenant_id, reminder_emails, reminders_enabled, overdue_alerts_enabled, reminder_days_before, updated_by, updated_at,
       invoice_send_enabled, invoice_send_days_before, invoice_send_repeat_days)
     VALUES ($1,$2,$3,$4,$5,$6,NOW(),$7,$8,$9)
     ON CONFLICT (tenant_id) DO UPDATE SET reminder_emails = $2, reminders_enabled = $3, overdue_alerts_enabled = $4, reminder_days_before = $5, updated_by = $6, updated_at = NOW(),
       invoice_send_enabled = $7, invoice_send_days_before = $8, invoice_send_repeat_days = $9`,
    [req.tenantId, emails.join(', '), b.remindersEnabled, b.overdueAlertsEnabled, b.reminderDaysBefore, req.user.id, b.invoiceSendEnabled, b.invoiceSendDaysBefore, b.invoiceSendRepeatDays]);
  if (['ispInvoiceEnabled', 'ispInvoiceDaysBefore', 'ispInvoiceRepeatDays'].some((k) => b[k] !== undefined)) {
    await db.query(
      `UPDATE agent_settings SET isp_invoice_enabled = COALESCE($2, isp_invoice_enabled), isp_invoice_days_before = COALESCE($3, isp_invoice_days_before),
         isp_invoice_repeat_days = COALESCE($4, isp_invoice_repeat_days) WHERE tenant_id = $1`,
      [req.tenantId, b.ispInvoiceEnabled ?? null, b.ispInvoiceDaysBefore ?? null, b.ispInvoiceRepeatDays ?? null]);
  }
  const monitorTouched = ['monitorEnabled', 'monitorEmails', 'monitorGraceMinutes', 'monitorIntervalSeconds', 'monitorRepeatHours', 'monitorDefaultPorts'].some((k) => b[k] !== undefined);
  if (monitorTouched) {
    await db.query(
      `UPDATE agent_settings SET monitor_enabled = COALESCE($2, monitor_enabled), monitor_emails = COALESCE($3, monitor_emails),
         monitor_grace_minutes = COALESCE($4, monitor_grace_minutes), monitor_interval_seconds = COALESCE($5, monitor_interval_seconds),
         monitor_repeat_hours = COALESCE($6, monitor_repeat_hours), monitor_default_ports = COALESCE($7, monitor_default_ports) WHERE tenant_id = $1`,
      [req.tenantId, b.monitorEnabled ?? null, monitorEmails ? monitorEmails.join(', ') : null, b.monitorGraceMinutes ?? null, b.monitorIntervalSeconds ?? null,
        b.monitorRepeatHours ?? null, b.monitorDefaultPorts !== undefined ? linkMonitor.parsePorts(b.monitorDefaultPorts).join(',') : null]);
    const s = await linkMonitor.getSettings(req.tenantId);
    await activity.log(null, { tenantId: req.tenantId, userId: req.user.id, entityType: 'AI_AGENT', action: 'LINK_MONITOR_SETTINGS',
      message: `Link Monitor settings: ${s.monitor_enabled ? 'on' : 'off'}, alert after ${s.monitor_grace_minutes} min down, check every ${s.monitor_interval_seconds} s, repeat ${s.monitor_repeat_hours ? `every ${s.monitor_repeat_hours} h` : 'off'}, ports ${s.monitor_default_ports}, recipients ${s.monitor_emails || '(same as payment alerts)'}` });
  }
  await activity.log(null, { tenantId: req.tenantId, userId: req.user.id, entityType: 'AI_AGENT', action: 'AI_SETTINGS_UPDATED',
    message: `Payment alert settings changed: recipients ${emails.join(', ') || '(none)'}, D-${b.reminderDaysBefore}, reminders ${b.remindersEnabled ? 'on' : 'off'}, overdue alerts ${b.overdueAlertsEnabled ? 'on' : 'off'}; invoice send alerts ${b.invoiceSendEnabled ? `on (${b.invoiceSendDaysBefore} days before renewal, repeat every ${b.invoiceSendRepeatDays} days)` : 'off'}${b.ispInvoiceEnabled !== undefined ? `; ISP invoice alerts ${b.ispInvoiceEnabled ? `on (${b.ispInvoiceDaysBefore ?? 3} days before renewal, repeat every ${b.ispInvoiceRepeatDays ?? 3} days)` : 'off'}` : ''}` });
  return sendSuccess(res, await reminders.getSettings(req.tenantId), 'Alert settings saved');
}));

guardIds(router, ['id']);

module.exports = router;
