/**
 * Agent 4 — Invoice Send Alert agent.
 *
 * Every day (with the other agents, 07:00 Asia/Kolkata by default), for each live site:
 *   • N days before the renewal date (N = 7 unless changed in settings) an email asks the team whether the renewal
 *     invoice has been sent to the client.
 *   • If nobody responds, the email is sent again every R days (R = 3), until the alert is done.
 *   • "Done" = the renewal bill's submission is recorded in the CRM (Billing → Record submission) — detected
 *     automatically — or someone clicks "Mark done" on the alert. A disconnected site closes its alert.
 * Only renewals (cycle 2 onward) — the first bill is raised and sent at go-live.
 *
 * Duplicate protection: one alert per site + cycle (unique), and at most one email per alert per day
 * (UNIQUE alert_id + send_on, claimed before sending). Failed emails are retried up to MAX_ATTEMPTS times.
 */
const db = require('../../config/db');
const { today, addDays, inr, dmy, round2 } = require('../../utils/helpers');
const activity = require('../../utils/activity');
const logger = require('../../utils/logger');
const env = require('../../config/env');
const mailer = require('./mailer');
const billing = require('../billing/billing.engine');

const MAX_ATTEMPTS = Number(process.env.REMINDER_MAX_ATTEMPTS) || 3;
const SENT_STATES = ['SUBMITTED', 'PARTIALLY_PAID', 'PAID'];

const daysBetween = (a, b) => Math.round((new Date(`${b}T00:00:00Z`) - new Date(`${a}T00:00:00Z`)) / 86400000);
const crmLink = () => `${String(env.clientUrl || '').replace(/\/+$/, '')}/#agents`;

const ALERT_SQL = `
  SELECT a.*, a.renewal_date::text AS renewal_date, a.next_send_on::text AS next_send_on, a.last_sent_on::text AS last_sent_on,
         s.code AS site_code, s.site_name, s.status AS site_status, s.billing_frequency, s.terminated_on::text AS terminated_on,
         c.name AS client_name, v.name AS isp_name,
         i.id AS invoice_id, i.invoice_number, i.status AS invoice_status, i.total_amount::float AS invoice_amount,
         i.submission_date::text AS submission_date, i.submission_mode, u.name AS done_by_name
    FROM invoice_send_alerts a
    JOIN sites s ON s.id = a.site_id JOIN customers c ON c.id = s.customer_id LEFT JOIN vendors v ON v.id = s.vendor_id
    LEFT JOIN LATERAL (SELECT * FROM invoices x WHERE x.site_id = a.site_id AND x.invoice_type = 'RECURRING' AND x.cycle_no = a.cycle_no
                        AND x.status <> 'CANCELLED' ORDER BY x.created_at DESC LIMIT 1) i ON TRUE
    LEFT JOIN users u ON u.id = a.done_by`;

/** Expected bill amount for a cycle not raised yet: link + static IP for the period, plus GST */
const expectedAmount = async (site, cycleNo) => {
  const p = await billing.pricesFor(db, site, cycleNo);
  const k = billing.monthsPerCycle(site.billing_frequency);
  const t = await db.one('SELECT gst_pct FROM tenant_settings WHERE tenant_id = $1', [site.tenant_id]);
  const base = round2((p.clientMrc + p.clientIpMrc) * k);
  return round2(base * (1 + Number(t?.gst_pct || 0) / 100));
};

const compose = async (a, settings, now) => {
  const n = a.emails_sent + 1;
  const days = daysBetween(now, a.renewal_date);
  const when = days > 1 ? `in ${days} days` : days === 1 ? 'tomorrow' : days === 0 ? 'today' : `${-days} day${days === -1 ? '' : 's'} ago`;
  const site = await db.one('SELECT * FROM sites WHERE id = $1', [a.site_id]);
  const periodEnd = billing.cycleEnd(site, a.cycle_no);
  const invoiceLine = a.invoice_number
    ? `Invoice: ${a.invoice_number} — created, submission to the client not recorded yet`
    : 'Invoice: not created yet';
  const amount = a.invoice_number ? a.invoice_amount : await expectedAmount(site, a.cycle_no);
  const subject = n === 1
    ? `Invoice to send – ${a.client_name} – ${a.site_code} renews on ${dmy(a.renewal_date)}`
    : `Reminder ${n}: Invoice not sent yet – ${a.client_name} – ${a.site_code} (renewal ${dmy(a.renewal_date)})`;
  const text = [
    'Hello Team,',
    '',
    n === 1
      ? `The following site renews ${when}. Please send the renewal invoice to the client.`
      : `We have had no update on the renewal invoice below (reminder ${n}). The site renews ${when}.`,
    '',
    `Client Name: ${a.client_name}`,
    `Site: ${a.site_code} – ${a.site_name}`,
    `ISP Name: ${a.isp_name || '—'}`,
    `Billing: ${a.billing_frequency === 'QUARTERLY' ? 'Quarterly' : 'Monthly'}`,
    `Renewal Date: ${dmy(a.renewal_date)}`,
    `Period: ${dmy(a.renewal_date)} to ${dmy(periodEnd)}`,
    `${a.invoice_number ? 'Invoice Amount' : 'Expected Amount (incl. GST)'}: ${inr(amount)}`,
    invoiceLine,
    '',
    'Is it done? Please update the CRM:',
    '  • Sent to the client → record the bill submission (Billing → the invoice → Record submission). This alert then closes by itself.',
    '  • Or open AI Agents → Invoice send alerts and click "Mark done".',
    ...(a.invoice_number ? [] : ['  • Bill not created yet → open the site and click "Next cycle" to raise it now.']),
    '',
    `If there is no update, this reminder will be sent again in ${settings.invoice_send_repeat_days} days.`,
    `CRM: ${crmLink()}`,
    '',
    'Regards,',
    'SuperLink ISP CRM Automation'
  ].join('\n');
  return { subject, text, sendNo: n };
};

const deliver = async (mail, alert, tenantId, now) => {
  try {
    const r = await mailer.send({ to: mail.recipients, subject: mail.subject, text: mail.body });
    await db.query(`UPDATE invoice_send_mails SET status = 'SENT', attempts = attempts + 1, transport = $2, message_id = $3, last_error = NULL, sent_at = NOW(), updated_at = NOW() WHERE id = $1`,
      [mail.id, r.transport, r.messageId || null]);
    await activity.log(null, { tenantId, entityType: 'SITE', entityId: alert.site_id, action: 'AI_INVOICE_SEND_ALERT',
      message: `Invoice send alert ${mail.send_no} for ${alert.site_code} (renewal ${dmy(alert.renewal_date)}) ${r.transport === 'OUTBOX' ? 'saved to outbox (SMTP not configured)' : `emailed to ${mail.recipients}`}`,
      meta: { alertId: alert.id, mailId: mail.id } });
    return { ok: true, transport: r.transport };
  } catch (e) {
    const msg = String(e?.message || e).slice(0, 500);
    await db.query(`UPDATE invoice_send_mails SET status = 'FAILED', attempts = attempts + 1, last_error = $2, updated_at = NOW() WHERE id = $1`, [mail.id, msg]);
    logger.error(`Invoice send alert mail ${mail.id} (${alert.site_code}) failed: ${msg}`);
    await activity.log(null, { tenantId, entityType: 'SITE', entityId: alert.site_id, action: 'AI_INVOICE_SEND_ALERT_FAILED',
      message: `Invoice send alert for ${alert.site_code} failed to send: ${msg}`, meta: { alertId: alert.id, mailId: mail.id } });
    return { ok: false, error: msg };
  }
};

/** Counts as sent on success; the next email is due `repeat` days later */
const markSent = (alertId, now, repeat) => db.query(
  `UPDATE invoice_send_alerts SET emails_sent = emails_sent + 1, last_sent_on = $2, next_send_on = $3, updated_at = NOW() WHERE id = $1`,
  [alertId, now, addDays(now, repeat)]);

/**
 * Retry today's failed emails. A failed email from an earlier day is not retried: the alert's next_send_on did not
 * move, so the daily run already sends a fresh email for it today — retrying the old one too would email twice.
 */
const retryFailed = async (tenantId, now = today()) => {
  const settings = await require('./reminders').getSettings(tenantId);
  const rows = await db.many(
    `SELECT m.id, m.alert_id, m.send_no, m.send_on::text AS send_on, m.recipients, m.subject, m.body
       FROM invoice_send_mails m JOIN invoice_send_alerts a ON a.id = m.alert_id
      WHERE m.tenant_id = $1 AND m.status = 'FAILED' AND m.attempts < $2 AND a.status = 'OPEN' AND m.send_on = $3::date
        AND m.updated_at <= NOW() - (INTERVAL '10 minutes' * m.attempts)`, [tenantId, MAX_ATTEMPTS, now]);
  const out = [];
  for (const m of rows) {
    const alert = await db.one(`${ALERT_SQL} WHERE a.id = $1`, [m.alert_id]);
    const r = await deliver(m, alert, tenantId, now);
    if (r.ok) await markSent(alert.id, m.send_on, settings.invoice_send_repeat_days);
    out.push({ site: alert.site_code, ...r });
  }
  return out;
};

/** Close open alerts whose renewal bill has been submitted, or whose site is no longer live */
const closeFinished = async (tenantId) => {
  const open = await db.many(`${ALERT_SQL} WHERE a.tenant_id = $1 AND a.status = 'OPEN'`, [tenantId]);
  const closed = [];
  for (const a of open) {
    let via = null; let note = null;
    if (a.invoice_status && SENT_STATES.includes(a.invoice_status)) {
      via = 'INVOICE_SUBMITTED';
      note = `${a.invoice_number} submitted to the client${a.submission_mode ? ` by ${a.submission_mode.toLowerCase()}` : ''}${a.submission_date ? ` on ${dmy(a.submission_date)}` : ''}`;
    } else if (a.site_status !== 'LIVE' || (a.terminated_on && a.terminated_on < a.renewal_date)) {
      via = 'SITE_DISCONNECTED'; note = 'Site disconnected — no renewal bill';
    }
    if (!via) continue;
    await db.query(`UPDATE invoice_send_alerts SET status = $2, done_via = $3, done_note = $4, done_at = NOW(), updated_at = NOW() WHERE id = $1 AND status = 'OPEN'`,
      [a.id, via === 'INVOICE_SUBMITTED' ? 'DONE' : 'CLOSED', via, note]);
    closed.push({ site: a.site_code, renewal_date: a.renewal_date, via, note });
  }
  return closed;
};

/** Open an alert for every live site whose renewal falls within the next N days */
const openNew = async (tenantId, settings, now) => {
  const horizon = addDays(now, settings.invoice_send_days_before);
  const sites = await db.many("SELECT * FROM sites WHERE tenant_id = $1 AND status = 'LIVE' AND (billing_start IS NOT NULL OR live_date IS NOT NULL)", [tenantId]);
  const opened = [];
  for (const site of sites) {
    for (let n = Math.max(2, Number(site.last_cycle_no)); n <= Number(site.last_cycle_no) + 3; n += 1) {
      const start = billing.cycleStart(site, n);
      if (start > horizon) break;
      if (start < now) continue;
      if (site.terminated_on && String(site.terminated_on).slice(0, 10) < start) continue;
      const done = await db.one(`SELECT 1 FROM invoices WHERE site_id = $1 AND invoice_type = 'RECURRING' AND cycle_no = $2 AND status = ANY($3)`, [site.id, n, SENT_STATES]);
      if (done) continue;
      const row = await db.one(
        `INSERT INTO invoice_send_alerts (tenant_id, site_id, cycle_no, renewal_date, next_send_on) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (site_id, cycle_no) DO NOTHING RETURNING id`, [tenantId, site.id, n, start, now]);
      if (row) opened.push({ site: site.code, cycle_no: n, renewal_date: start });
    }
  }
  return opened;
};

/** Agent 4 main run for one company. `date` lets tests run the agent as if it were another day. */
const runInvoiceSendAlerts = async (tenantId, { trigger = 'SCHEDULER', userId = null, date } = {}) => {
  const now = date || today();
  const reminders = require('./reminders');
  const run = await db.one('INSERT INTO agent_runs (tenant_id, agent, trigger, run_date, user_id) VALUES ($1,$2,$3,$4,$5) RETURNING id',
    [tenantId, 'INVOICE_SEND_ALERTS', trigger, now, userId || null]);
  const finish = (status, summary, error) => db.query('UPDATE agent_runs SET status = $2, summary = $3, error = $4, finished_at = NOW() WHERE id = $1',
    [run.id, status, summary ? JSON.stringify(summary) : null, error || null]);
  try {
    const settings = await reminders.getSettings(tenantId);
    const summary = { date: now, days_before: settings.invoice_send_days_before, repeat_days: settings.invoice_send_repeat_days,
      closed: [], opened: [], sent: [], failed: [], already_sent_today: [], retried: [], open_alerts: 0, no_recipients: false };
    summary.closed = await closeFinished(tenantId);
    if (!settings.invoice_send_enabled) { summary.disabled = true; await finish('SUCCESS', summary); return summary; }
    summary.opened = await openNew(tenantId, settings, now);
    const due = await db.many(`${ALERT_SQL} WHERE a.tenant_id = $1 AND a.status = 'OPEN' AND a.next_send_on <= $2 ORDER BY a.renewal_date`, [tenantId, now]);
    summary.open_alerts = (await db.one("SELECT COUNT(*)::int AS n FROM invoice_send_alerts WHERE tenant_id = $1 AND status = 'OPEN'", [tenantId])).n;
    const recipients = await reminders.recipientsFor(tenantId, settings);
    if (due.length && !recipients.length) {
      summary.no_recipients = true;
      summary.error = 'No alert recipient configured — set one in AI Agents → Settings';
    } else {
      for (const a of due) {
        const { subject, text, sendNo } = await compose(a, settings, now);
        const mail = await db.one(
          `INSERT INTO invoice_send_mails (tenant_id, alert_id, send_no, send_on, recipients, subject, body, triggered_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (alert_id, send_on) DO NOTHING
           RETURNING id, alert_id, send_no, recipients, subject, body`,
          [tenantId, a.id, sendNo, now, recipients.join(', '), subject, text, trigger === 'MANUAL' ? 'MANUAL' : 'SCHEDULER']);
        if (!mail) { summary.already_sent_today.push({ site: a.site_code }); continue; }
        const r = await deliver(mail, a, tenantId, now);
        if (r.ok) await markSent(a.id, now, settings.invoice_send_repeat_days);
        (r.ok ? summary.sent : summary.failed).push({ site: a.site_code, client: a.client_name, renewal_date: a.renewal_date, email_no: sendNo,
          ...(r.ok ? { transport: r.transport } : { error: r.error }) });
      }
    }
    summary.retried = await retryFailed(tenantId, now);
    await finish(summary.failed.length || summary.no_recipients ? 'FAILED' : 'SUCCESS', summary, summary.error);
    return summary;
  } catch (e) {
    await finish('FAILED', null, e.message);
    throw e;
  }
};

/** A person confirms the invoice was sent (e.g. emailed outside the CRM) — stops further reminders */
const markDone = async (tenantId, id, userId, note) => {
  const r = await db.one(
    `UPDATE invoice_send_alerts SET status = 'DONE', done_via = 'MARKED_DONE', done_by = $3, done_note = $4, done_at = NOW(), updated_at = NOW()
      WHERE id = $1 AND tenant_id = $2 AND status = 'OPEN' RETURNING id, site_id, renewal_date::text AS renewal_date`, [id, tenantId, userId, note || null]);
  if (r) {
    const s = await db.one('SELECT code FROM sites WHERE id = $1', [r.site_id]);
    await activity.log(null, { tenantId, userId, entityType: 'SITE', entityId: r.site_id, action: 'AI_INVOICE_SEND_DONE',
      message: `Renewal invoice for ${s.code} (renewal ${dmy(r.renewal_date)}) marked as sent${note ? `: ${note}` : ''} — reminders stopped`, meta: { alertId: r.id } });
  }
  return r;
};

const list = async (tenantId, { status, limit = 100 } = {}) => {
  const p = [tenantId]; let w = 'a.tenant_id = $1';
  if (status) { p.push(status); w += ` AND a.status = $${p.length}`; }
  p.push(Math.min(Number(limit) || 100, 200));
  const rows = await db.many(`${ALERT_SQL} WHERE ${w} ORDER BY (a.status = 'OPEN') DESC, a.renewal_date ASC LIMIT $${p.length}`, p);
  const now = today();
  return rows.map((a) => ({
    id: a.id, site_code: a.site_code, site_name: a.site_name, client_name: a.client_name, isp_name: a.isp_name, cycle_no: a.cycle_no,
    renewal_date: a.renewal_date, days_to_renewal: daysBetween(now, a.renewal_date), status: a.status, emails_sent: a.emails_sent,
    last_sent_on: a.last_sent_on, next_send_on: a.status === 'OPEN' ? a.next_send_on : null,
    invoice_number: a.invoice_number, invoice_status: a.invoice_status, done_via: a.done_via, done_note: a.done_note, done_at: a.done_at, done_by_name: a.done_by_name
  }));
};

const mails = (tenantId, alertId) => db.many(
  `SELECT id, send_no, send_on::text AS send_on, recipients, subject, body, status, transport, attempts, last_error, sent_at
     FROM invoice_send_mails WHERE tenant_id = $1 AND alert_id = $2 ORDER BY send_no`, [tenantId, alertId]);

module.exports = { runInvoiceSendAlerts, markDone, list, mails, retryFailed };
