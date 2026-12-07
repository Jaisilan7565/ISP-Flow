/**
 * Agent 2 — Payment Date Tracking & Email Alert Agent.
 *
 * Daily (07:00 Asia/Kolkata by default) for every active company:
 *   • D-N  — open invoices due exactly N days from today (N = 2 unless changed in settings)
 *   • DUE_TODAY — open invoices due today
 *   • OVERDUE   — open invoices past their due date (one alert per invoice + due date)
 * "Open" = SUBMITTED or PARTIALLY_PAID with money still outstanding, so paid / cancelled / not-yet-submitted bills
 * never get a reminder.
 *
 * Duplicate protection: the reminder row is CLAIMED first (INSERT … ON CONFLICT DO NOTHING on a partial unique
 * index) and only the run that inserted it sends the email — two overlapping runs cannot both send.
 * Failures are recorded and retried up to MAX_ATTEMPTS with back-off; an admin can reset an alert to allow a resend.
 */
const db = require('../../config/db');
const { today, addDays, inr, dmy, round2 } = require('../../utils/helpers');
const activity = require('../../utils/activity');
const mailer = require('./mailer');
const data = require('./data');
const logger = require('../../utils/logger');

const MAX_ATTEMPTS = Number(process.env.REMINDER_MAX_ATTEMPTS) || 3;
const TIMEZONE = process.env.APP_TIMEZONE || 'Asia/Kolkata';
const OPEN = ['SUBMITTED', 'PARTIALLY_PAID'];

const getSettings = async (tenantId) => {
  const s = await db.one('SELECT * FROM agent_settings WHERE tenant_id = $1', [tenantId]);
  return s || { tenant_id: tenantId, reminder_emails: '', reminders_enabled: true, overdue_alerts_enabled: true, reminder_days_before: 2,
    invoice_send_enabled: true, invoice_send_days_before: 7, invoice_send_repeat_days: 3,
    isp_invoice_enabled: true, isp_invoice_days_before: 3, isp_invoice_repeat_days: 3 };
};

const parseEmails = (s) => [...new Set(String(s || '').split(/[,;\s]+/).map((e) => e.trim().toLowerCase()).filter((e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)))];

/** Settings list → ALERT_EMAILS env → company contact email */
const recipientsFor = async (tenantId, settings) => {
  let list = parseEmails(settings.reminder_emails);
  if (!list.length) list = parseEmails(process.env.ALERT_EMAILS);
  if (!list.length) {
    const t = await db.one('SELECT contact_email FROM tenants WHERE id = $1', [tenantId]);
    list = parseEmails(t?.contact_email);
  }
  return list;
};

const INVOICE_SQL = `
  SELECT i.id, i.invoice_number, i.due_date::text AS due_date, i.status, i.total_amount::float AS total_amount,
         (i.total_amount - i.amount_received - i.tds_amount - i.credit_amount)::float AS outstanding,
         c.name AS customer_name, s.code AS site_code, s.site_name, v.name AS isp_name
    FROM invoices i JOIN customers c ON c.id = i.customer_id JOIN sites s ON s.id = i.site_id LEFT JOIN vendors v ON v.id = s.vendor_id`;

const remainingText = (days) => (days > 1 ? `${days} Days` : days === 1 ? '1 Day' : days === 0 ? '0 Days (due today)' : `Overdue by ${Math.abs(days)} day${Math.abs(days) === 1 ? '' : 's'}`);

/** Email text — follows the template agreed in the brief */
const compose = (type, inv, daysToDue) => {
  const who = `${inv.customer_name} – ${inv.site_code} ${inv.site_name}`;
  const subject = type === 'OVERDUE' ? `Payment Overdue Alert – ${who} – ${inv.invoice_number}`
    : type === 'DUE_TODAY' ? `Payment Due Today – ${who} – ${inv.invoice_number}`
      : `Payment Due Reminder – ${who} – ${inv.invoice_number}`;
  const intro = type === 'OVERDUE' ? `This is an automated alert that the following payment is overdue by ${Math.abs(daysToDue)} day${Math.abs(daysToDue) === 1 ? '' : 's'}.`
    : type === 'DUE_TODAY' ? 'This is an automated reminder that the following payment is due today.'
      : type === 'MANUAL' ? 'This is a reminder (sent on request) for the following payment.'
        : `This is an automated reminder that the following payment is due in ${daysToDue === 2 ? 'two' : daysToDue} days.`;
  const text = [
    'Hello Team,',
    '',
    intro,
    '',
    `Client Name: ${inv.customer_name}`,
    `Site: ${inv.site_code} – ${inv.site_name}`,
    `ISP Name: ${inv.isp_name || '—'}`,
    `Invoice Number: ${inv.invoice_number}`,
    `Invoice Amount: ${inr(inv.total_amount)}`,
    `Payment Amount (outstanding): ${inr(round2(inv.outstanding))}`,
    `Payment Due Date: ${dmy(inv.due_date)}`,
    `Remaining Days: ${remainingText(daysToDue)}`,
    '',
    type === 'OVERDUE' ? 'Please follow up with the client on this payment immediately.' : 'Please process or follow up on this payment before the due date.',
    '',
    'Regards,',
    'SuperLink ISP CRM Automation'
  ].join('\n');
  return { subject, text };
};

const daysBetween = (a, b) => Math.round((new Date(`${b}T00:00:00Z`) - new Date(`${a}T00:00:00Z`)) / 86400000);

/** Send (or re-send) one claimed reminder row; records the outcome */
const deliver = async (row, tenantId) => {
  try {
    const r = await mailer.send({ to: row.recipients, subject: row.subject, text: row.body });
    await db.query(`UPDATE payment_reminders SET status = 'SENT', attempts = attempts + 1, transport = $2, message_id = $3, last_error = NULL, sent_at = NOW(), updated_at = NOW() WHERE id = $1`,
      [row.id, r.transport, r.messageId || null]);
    await activity.log(null, { tenantId, entityType: 'INVOICE', entityId: row.invoice_id, action: 'AI_REMINDER_SENT',
      message: `${row.reminder_type === 'D_MINUS' ? 'Payment due reminder' : row.reminder_type === 'DUE_TODAY' ? 'Payment due today alert' : row.reminder_type === 'OVERDUE' ? 'Overdue payment alert' : 'Payment reminder'} for ${row.invoice_number} ${r.transport === 'OUTBOX' ? 'saved to outbox (SMTP not configured)' : `emailed to ${row.recipients}`}`,
      meta: { reminderId: row.id, transport: r.transport } });
    return { ok: true, transport: r.transport };
  } catch (e) {
    const msg = String(e?.message || e).slice(0, 500);
    await db.query(`UPDATE payment_reminders SET status = 'FAILED', attempts = attempts + 1, last_error = $2, updated_at = NOW() WHERE id = $1`, [row.id, msg]);
    logger.error(`Reminder ${row.id} (${row.invoice_number}) failed: ${msg}`);
    await activity.log(null, { tenantId, entityType: 'INVOICE', entityId: row.invoice_id, action: 'AI_REMINDER_FAILED',
      message: `Payment reminder for ${row.invoice_number} failed to send: ${msg}`, meta: { reminderId: row.id } });
    return { ok: false, error: msg };
  }
};

/** Claims a reminder slot. Returns the row only if THIS call inserted it (i.e. it was not already sent). */
const claim = async ({ tenantId, inv, type, recipients, triggeredBy, userId, daysToDue }) => {
  const { subject, text } = compose(type, inv, daysToDue);
  const row = await db.one(
    `INSERT INTO payment_reminders (tenant_id, invoice_id, reminder_type, due_date, recipients, subject, body, triggered_by, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     ON CONFLICT (invoice_id, reminder_type, due_date) WHERE is_active AND reminder_type <> 'MANUAL' DO NOTHING
     RETURNING id, invoice_id, reminder_type, recipients, subject, body`,
    [tenantId, inv.id, type, inv.due_date, recipients.join(', '), subject, text, triggeredBy, userId || null]);
  return row ? { ...row, invoice_number: inv.invoice_number } : null;
};

/** Retry failed reminders that are still relevant (invoice still open), with back-off of 10 min × attempts */
const retryFailed = async (tenantId) => {
  const rows = await db.many(
    `SELECT r.id, r.invoice_id, r.reminder_type, r.recipients, r.subject, r.body, i.invoice_number
       FROM payment_reminders r JOIN invoices i ON i.id = r.invoice_id
      WHERE r.tenant_id = $1 AND r.status = 'FAILED' AND r.is_active AND r.attempts < $2 AND i.status = ANY($3)
        AND (i.total_amount - i.amount_received - i.tds_amount - i.credit_amount) > 0
        AND r.updated_at <= NOW() - (INTERVAL '10 minutes' * r.attempts)`, [tenantId, MAX_ATTEMPTS, OPEN]);
  const out = [];
  for (const r of rows) out.push({ invoice: r.invoice_number, ...(await deliver(r, tenantId)) });
  return out;
};

const startRun = (tenantId, agent, trigger, userId) => db.one(
  'INSERT INTO agent_runs (tenant_id, agent, trigger, run_date, user_id) VALUES ($1,$2,$3,$4,$5) RETURNING id', [tenantId, agent, trigger, today(), userId || null]);
const finishRun = (id, status, summary, error) => db.query(
  'UPDATE agent_runs SET status = $2, summary = $3, error = $4, finished_at = NOW() WHERE id = $1', [id, status, summary ? JSON.stringify(summary) : null, error || null]);

/** Agent 2 main run for one company */
const runDueAlerts = async (tenantId, { trigger = 'SCHEDULER', userId = null } = {}) => {
  const run = await startRun(tenantId, 'PAYMENT_DUE_ALERTS', trigger, userId);
  try {
    const settings = await getSettings(tenantId);
    const now = today();
    const summary = { date: now, days_before: settings.reminder_days_before, sent: [], failed: [], skipped_already_sent: [], retried: [], no_recipients: false, overdue_found: 0, due_soon_found: 0, due_today_found: 0 };
    if (!settings.reminders_enabled) { summary.disabled = true; await finishRun(run.id, 'SUCCESS', summary); return summary; }
    const recipients = await recipientsFor(tenantId, settings);
    const open = (await db.many(`${INVOICE_SQL} WHERE i.tenant_id = $1 AND i.status = ANY($2) AND i.due_date IS NOT NULL AND i.due_date <= $3::date`,
      [tenantId, OPEN, addDays(now, settings.reminder_days_before)])).filter((i) => round2(i.outstanding) > 0);

    const target = addDays(now, settings.reminder_days_before);
    const plan = [];
    for (const inv of open) {
      const d = daysBetween(now, inv.due_date);
      if (inv.due_date === target) { summary.due_soon_found += 1; plan.push(['D_MINUS', inv, d]); }
      else if (d === 0) { summary.due_today_found += 1; plan.push(['DUE_TODAY', inv, d]); }
      else if (d < 0) { summary.overdue_found += 1; if (settings.overdue_alerts_enabled) plan.push(['OVERDUE', inv, d]); }
    }
    if (plan.length && !recipients.length) {
      summary.no_recipients = true;
      summary.error = 'No alert recipient configured — set one in AI Agents → Settings';
    } else {
      for (const [type, inv, d] of plan) {
        const row = await claim({ tenantId, inv, type, recipients, triggeredBy: trigger === 'MANUAL' ? 'MANUAL' : 'SCHEDULER', userId, daysToDue: d });
        if (!row) { summary.skipped_already_sent.push({ invoice: inv.invoice_number, type }); continue; }
        const r = await deliver(row, tenantId);
        (r.ok ? summary.sent : summary.failed).push({ invoice: inv.invoice_number, type, customer: inv.customer_name, due_date: inv.due_date, ...(r.ok ? { transport: r.transport } : { error: r.error }) });
      }
    }
    summary.retried = await retryFailed(tenantId);
    await finishRun(run.id, summary.failed.length || summary.no_recipients ? 'FAILED' : 'SUCCESS', summary, summary.error);
    return summary;
  } catch (e) {
    await finishRun(run.id, 'FAILED', null, e.message);
    throw e;
  }
};

/** Invoices with a manual reminder being sent right now (the API runs as one process), so a double click sends once */
const manualInFlight = new Set();

/** Reminder sent on request (from the AI assistant or the Alerts screen). At most one per invoice per day. */
const sendManualReminder = async (tenantId, { invoiceNumber, userId, triggeredBy = 'MANUAL' }) => {
  const inv = await db.one(`${INVOICE_SQL} WHERE i.tenant_id = $1 AND i.invoice_number = $2`, [tenantId, invoiceNumber]);
  if (!inv) return { ok: false, error: `Invoice ${invoiceNumber} not found` };
  if (!OPEN.includes(inv.status) || round2(inv.outstanding) <= 0) return { ok: false, error: `${invoiceNumber} is ${inv.status.replace('_', ' ').toLowerCase()} — no reminder needed` };
  if (!inv.due_date) return { ok: false, error: `${invoiceNumber} has no due date yet` };
  if (manualInFlight.has(inv.id)) return { ok: false, error: `A reminder for ${invoiceNumber} is being sent right now` };
  manualInFlight.add(inv.id);
  try {
    const already = await db.one(
      `SELECT id FROM payment_reminders WHERE invoice_id = $1 AND reminder_type = 'MANUAL' AND status IN ('SENT','PENDING')
          AND (created_at AT TIME ZONE $3)::date = $2::date LIMIT 1`, [inv.id, today(), TIMEZONE]);
    if (already) return { ok: false, error: `A reminder for ${invoiceNumber} was already sent today` };
    const recipients = await recipientsFor(tenantId, await getSettings(tenantId));
    if (!recipients.length) return { ok: false, error: 'No alert recipient configured — set one in AI Agents → Settings' };
    const row = await claim({ tenantId, inv, type: 'MANUAL', recipients, triggeredBy, userId, daysToDue: daysBetween(today(), inv.due_date) });
    const r = await deliver(row, tenantId);
    return r.ok ? { ok: true, invoice: invoiceNumber, recipients, transport: r.transport } : { ok: false, error: r.error };
  } finally {
    manualInFlight.delete(inv.id);
  }
};

/** Admin reset: retire an alert so the daily job may send it again */
const resetReminder = async (tenantId, id, userId) => {
  const r = await db.one(`UPDATE payment_reminders SET is_active = FALSE, reset_by = $3, reset_at = NOW(), updated_at = NOW() WHERE id = $1 AND tenant_id = $2 AND is_active RETURNING id, invoice_id, reminder_type`, [id, tenantId, userId]);
  if (r) await activity.log(null, { tenantId, userId, entityType: 'INVOICE', entityId: r.invoice_id, action: 'AI_REMINDER_RESET', message: `Payment alert (${r.reminder_type}) reset — it can be sent again`, meta: { reminderId: r.id } });
  return r;
};

// ─────────── Daily summaries for Agent 1 (invoices) and Agent 3 (payments) ───────────

const runDailySummaries = async (tenantId, { trigger = 'SCHEDULER', userId = null } = {}) => {
  const out = {};
  for (const [agent, fn] of [
    ['INVOICE_TRACKING', async () => {
      const s = await data.invoiceSummary(tenantId, {});
      const overdue = await data.getOverdueInvoices(tenantId);
      return { ...s, overdue_invoices: overdue.map((i) => ({ invoice: i.invoice_number, customer: i.customer_name, outstanding: i.outstanding, due_date: i.due_date })) };
    }],
    ['PAYMENT_RECORDS', async () => {
      const day = await data.paymentReport(tenantId, { period: 'today' });
      const dup = await data.findDuplicatePayments(tenantId);
      const mismatches = (await data.compareInvoicesWithPayments(tenantId)).filter((r) => r.match === 'MISMATCH');
      return { date: day.from, received_today: day.received.total, receipts_today: day.received.count, paid_out_today: day.paid_out.total,
        outstanding: day.outstanding_now, possible_duplicates: dup.same_invoice_same_amount_within_3_days.length + dup.similar_references.length, invoice_payment_mismatches: mismatches.length };
    }]
  ]) {
    const run = await startRun(tenantId, agent, trigger, userId);
    try { out[agent] = await fn(); await finishRun(run.id, 'SUCCESS', out[agent]); } catch (e) { await finishRun(run.id, 'FAILED', null, e.message); out[agent] = { error: e.message }; }
  }
  return out;
};

// ─────────── Scheduler ───────────

const istHour = () => Number(new Intl.DateTimeFormat('en-GB', { timeZone: TIMEZONE, hour: '2-digit', hourCycle: 'h23' }).format(new Date()));
let busy = false;
const MAX_CRASHES_PER_DAY = 3;

/**
 * Has today's scheduled run of this agent been done? A run counts when it finished with a summary (emails that
 * failed to send are retried separately, so they do not repeat the run). It does NOT count when:
 *   • it crashed (no summary) — it is tried again on the next tick, at most MAX_CRASHES_PER_DAY times a day;
 *   • it found no alert recipient and the settings were saved after it — so adding a recipient takes effect the same day.
 */
const scheduledRunDone = async (tenantId, agent, date) => {
  const r = await db.one(
    `SELECT COUNT(*) FILTER (WHERE r.summary IS NOT NULL
              AND NOT (COALESCE((r.summary->>'no_recipients')::boolean, FALSE) AND COALESCE(s.updated_at > r.started_at, FALSE)))::int AS done,
            COUNT(*) FILTER (WHERE r.status = 'FAILED' AND r.summary IS NULL)::int AS crashed
       FROM agent_runs r LEFT JOIN agent_settings s ON s.tenant_id = r.tenant_id
      WHERE r.tenant_id = $1 AND r.agent = $2 AND r.trigger = 'SCHEDULER' AND r.run_date = $3`, [tenantId, agent, date]);
  return r.done > 0 || r.crashed >= MAX_CRASHES_PER_DAY;
};

/** Today's scheduled jobs for one company, each run until it is done (see scheduledRunDone); then retry failed emails */
const tickTenant = async (tenantId, hour) => {
  const invoiceSend = require('./invoiceSend');
  const ispInvoice = require('./ispInvoice');
  const now = today();
  if (istHour() >= hour) {
    if (!(await scheduledRunDone(tenantId, 'PAYMENT_DUE_ALERTS', now))) {
      const s = await runDueAlerts(tenantId, { trigger: 'SCHEDULER' })
        .catch((e) => { logger.error(`Payment alerts for tenant ${tenantId} failed: ${e.message}`); return null; });
      if (s && (s.sent.length || s.failed.length)) logger.info(`Payment alerts for tenant ${tenantId}: ${s.sent.length} sent, ${s.failed.length} failed`);
    }
    if (!(await scheduledRunDone(tenantId, 'INVOICE_SEND_ALERTS', now))) {
      const inv = await invoiceSend.runInvoiceSendAlerts(tenantId, { trigger: 'SCHEDULER' })
        .catch((e) => { logger.error(`Invoice send alerts for tenant ${tenantId} failed: ${e.message}`); return null; });
      if (inv && (inv.sent.length || inv.failed.length)) logger.info(`Invoice send alerts for tenant ${tenantId}: ${inv.sent.length} sent, ${inv.failed.length} failed`);
    }
    if (!(await scheduledRunDone(tenantId, 'ISP_INVOICE_ALERTS', now))) {
      const isp = await ispInvoice.runIspInvoiceAlerts(tenantId, { trigger: 'SCHEDULER' })
        .catch((e) => { logger.error(`ISP invoice alerts for tenant ${tenantId} failed: ${e.message}`); return null; });
      if (isp && (isp.sent.length || isp.failed.length)) logger.info(`ISP invoice alerts for tenant ${tenantId}: ${isp.sent.length} sent, ${isp.failed.length} failed`);
    }
    if (!(await scheduledRunDone(tenantId, 'INVOICE_TRACKING', now))) await runDailySummaries(tenantId, { trigger: 'SCHEDULER' });
  }
  await retryFailed(tenantId);
  await invoiceSend.retryFailed(tenantId);
  await ispInvoice.retryFailed(tenantId);
};

/** One scheduler tick: for each active company, run today's jobs after the configured hour; retry failures */
const tick = async () => {
  if (busy) return; busy = true;
  try {
    const hour = Number(process.env.REMINDER_HOUR || 7);
    const tenants = await db.many("SELECT id FROM tenants WHERE status = 'ACTIVE'");
    for (const t of tenants) {
      // one company's error never stops the others
      await tickTenant(t.id, hour).catch((e) => logger.error(`Agent scheduler failed for tenant ${t.id}: ${e.message}`));
    }
  } catch (e) {
    logger.error(`Agent scheduler failed: ${e.message}`);
  } finally { busy = false; }
};

const startScheduler = () => {
  const minutes = Number(process.env.AGENT_SCHEDULER_MINUTES ?? 10);
  if (!(minutes > 0)) return null;
  setTimeout(tick, 8000);
  return setInterval(tick, minutes * 60 * 1000);
};

module.exports = { runDueAlerts, runDailySummaries, sendManualReminder, resetReminder, retryFailed, getSettings, recipientsFor, parseEmails, compose, startScheduler, tick, tickTenant, scheduledRunDone, MAX_ATTEMPTS };
