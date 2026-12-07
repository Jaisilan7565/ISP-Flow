/**
 * Agent 5 — ISP Invoice Alert agent (the vendor-side twin of Agent 4).
 *
 * Every day (with the other agents, 07:00 Asia/Kolkata by default), for each live site:
 *   • N days before the renewal date (N = 3 unless changed in settings) an email asks the team whether the ISP's
 *     renewal invoice for that site has been received, with the expected ISP amount and the ISP payment due date
 *     (renewal date + the ISP's payment terms).
 *   • If nobody responds, the email is sent again every R days (R = 3), until the alert is done.
 *   • "Done" = the ISP's bill covering the renewal date is recorded in the CRM (ISPs & Vendors → the ISP → Record an
 *     ISP bill, for that site or for all its sites) — detected automatically — or someone clicks "Mark received" on
 *     the alert (optionally entering the ISP's invoice number, amount and date). A disconnected site closes its alert.
 * Only renewals (cycle 2 onward) — the ISP's first bill comes with the installation.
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

const daysBetween = (a, b) => Math.round((new Date(`${b}T00:00:00Z`) - new Date(`${a}T00:00:00Z`)) / 86400000);
const crmLink = () => `${String(env.clientUrl || '').replace(/\/+$/, '')}/#agents`;

const ALERT_SQL = `
  SELECT a.*, a.renewal_date::text AS renewal_date, a.next_send_on::text AS next_send_on, a.last_sent_on::text AS last_sent_on,
         a.isp_invoice_date::text AS isp_invoice_date, a.expected_amount::float AS expected_amount, a.isp_invoice_amount::float AS isp_invoice_amount,
         s.code AS site_code, s.site_name, s.status AS site_status, s.billing_frequency, s.terminated_on::text AS terminated_on, s.circuit_id,
         c.name AS client_name, v.name AS isp_name, v.contact_name AS isp_contact_name, v.contact_email AS isp_contact_email,
         v.contact_phone AS isp_contact_phone, v.payment_terms_days, u.name AS done_by_name
    FROM isp_invoice_alerts a
    JOIN sites s ON s.id = a.site_id JOIN customers c ON c.id = s.customer_id
    LEFT JOIN vendors v ON v.id = COALESCE(a.vendor_id, s.vendor_id)
    LEFT JOIN users u ON u.id = a.done_by`;

/** Expected ISP bill for a cycle: ISP link + static IP charges for the period, plus GST */
const expectedAmount = async (site, cycleNo) => {
  const p = await billing.pricesFor(db, site, cycleNo);
  const k = billing.monthsPerCycle(site.billing_frequency);
  const t = await db.one('SELECT gst_pct FROM tenant_settings WHERE tenant_id = $1', [site.tenant_id]);
  const base = round2((Number(p.vendorMrc || 0) + Number(p.vendorIpMrc || 0)) * k);
  return round2(base * (1 + Number(t?.gst_pct || 0) / 100));
};

const ispPayBy = (a) => addDays(a.renewal_date, Number(a.payment_terms_days ?? 30));

const compose = async (a, settings, now) => {
  const n = a.emails_sent + 1;
  const days = daysBetween(now, a.renewal_date);
  const when = days > 1 ? `in ${days} days` : days === 1 ? 'tomorrow' : days === 0 ? 'today' : `${-days} day${days === -1 ? '' : 's'} ago`;
  const site = await db.one('SELECT * FROM sites WHERE id = $1', [a.site_id]);
  const periodEnd = billing.cycleEnd(site, a.cycle_no);
  const amount = a.expected_amount ?? await expectedAmount(site, a.cycle_no);
  const contact = [a.isp_contact_name, a.isp_contact_email, a.isp_contact_phone].filter(Boolean).join(' · ');
  const subject = n === 1
    ? `ISP invoice check – ${a.isp_name || 'ISP'} – ${a.site_code} renews on ${dmy(a.renewal_date)}`
    : `Reminder ${n}: ISP invoice not received yet – ${a.isp_name || 'ISP'} – ${a.site_code} (renewal ${dmy(a.renewal_date)})`;
  const text = [
    'Hello Team,',
    '',
    n === 1
      ? `The following site renews ${when}. Please check that the renewal invoice from the ISP has been received.`
      : `We have had no update on the ISP renewal invoice below (reminder ${n}). The site renews ${when}.`,
    '',
    `ISP Name: ${a.isp_name || '—'}`,
    ...(contact ? [`ISP Contact: ${contact}`] : []),
    `Client Name: ${a.client_name}`,
    `Site: ${a.site_code} – ${a.site_name}`,
    ...(a.circuit_id ? [`Circuit ID: ${a.circuit_id}`] : []),
    `Billing: ${a.billing_frequency === 'QUARTERLY' ? 'Quarterly' : 'Monthly'}`,
    `Renewal Date: ${dmy(a.renewal_date)}`,
    `Period: ${dmy(a.renewal_date)} to ${dmy(periodEnd)}`,
    `Expected ISP Amount (incl. GST): ${inr(amount)}`,
    `ISP Payment Due By: ${dmy(ispPayBy(a))} (${Number(a.payment_terms_days ?? 30)} days credit)`,
    '',
    'Has the ISP invoice been received? Please update the CRM:',
    `  • Received → record it under ISPs & Vendors → ${a.isp_name || 'the ISP'} → Record an ISP bill (the CRM checks it against the expected cost). This alert then closes by itself.`,
    '  • Or open AI Agents → ISP invoice alerts and click "Mark received".',
    '  • Not received → ask the ISP for the renewal invoice.',
    '',
    `If there is no update, this reminder will be sent again in ${settings.isp_invoice_repeat_days} days.`,
    `CRM: ${crmLink()}`,
    '',
    'Regards,',
    'SuperLink ISP CRM Automation'
  ].join('\n');
  return { subject, text, sendNo: n };
};

const deliver = async (mail, alert, tenantId) => {
  try {
    const r = await mailer.send({ to: mail.recipients, subject: mail.subject, text: mail.body });
    await db.query(`UPDATE isp_invoice_mails SET status = 'SENT', attempts = attempts + 1, transport = $2, message_id = $3, last_error = NULL, sent_at = NOW(), updated_at = NOW() WHERE id = $1`,
      [mail.id, r.transport, r.messageId || null]);
    await activity.log(null, { tenantId, entityType: 'SITE', entityId: alert.site_id, action: 'AI_ISP_INVOICE_ALERT',
      message: `ISP invoice alert ${mail.send_no} for ${alert.site_code} (${alert.isp_name || 'ISP'}, renewal ${dmy(alert.renewal_date)}) ${r.transport === 'OUTBOX' ? 'saved to outbox (SMTP not configured)' : `emailed to ${mail.recipients}`}`,
      meta: { alertId: alert.id, mailId: mail.id } });
    return { ok: true, transport: r.transport };
  } catch (e) {
    const msg = String(e?.message || e).slice(0, 500);
    await db.query(`UPDATE isp_invoice_mails SET status = 'FAILED', attempts = attempts + 1, last_error = $2, updated_at = NOW() WHERE id = $1`, [mail.id, msg]);
    logger.error(`ISP invoice alert mail ${mail.id} (${alert.site_code}) failed: ${msg}`);
    await activity.log(null, { tenantId, entityType: 'SITE', entityId: alert.site_id, action: 'AI_ISP_INVOICE_ALERT_FAILED',
      message: `ISP invoice alert for ${alert.site_code} failed to send: ${msg}`, meta: { alertId: alert.id, mailId: mail.id } });
    return { ok: false, error: msg };
  }
};

/** Counts as sent on success; the next email is due `repeat` days later */
const markSent = (alertId, sentOn, repeat) => db.query(
  `UPDATE isp_invoice_alerts SET emails_sent = emails_sent + 1, last_sent_on = $2, next_send_on = $3, updated_at = NOW() WHERE id = $1`,
  [alertId, sentOn, addDays(sentOn, repeat)]);

const retryFailed = async (tenantId) => {
  const settings = await require('./reminders').getSettings(tenantId);
  const rows = await db.many(
    `SELECT m.id, m.alert_id, m.send_no, m.send_on::text AS send_on, m.recipients, m.subject, m.body
       FROM isp_invoice_mails m JOIN isp_invoice_alerts a ON a.id = m.alert_id
      WHERE m.tenant_id = $1 AND m.status = 'FAILED' AND m.attempts < $2 AND a.status = 'OPEN'
        AND m.updated_at <= NOW() - (INTERVAL '10 minutes' * m.attempts)`, [tenantId, MAX_ATTEMPTS]);
  const out = [];
  for (const m of rows) {
    const alert = await db.one(`${ALERT_SQL} WHERE a.id = $1`, [m.alert_id]);
    const r = await deliver(m, alert, tenantId);
    if (r.ok) await markSent(alert.id, m.send_on, settings.isp_invoice_repeat_days);
    out.push({ site: alert.site_code, ...r });
  }
  return out;
};

/** The ISP bill recorded in the CRM that covers this renewal: same ISP, for this site (or for all its sites), period spanning the renewal date */
const coveringBill = (vendorId, siteId, renewalDate) => db.one(
  `SELECT id, bill_number, bill_date::text AS bill_date, (amount + gst_amount)::float AS total FROM vendor_bills
    WHERE vendor_id = $1 AND (site_id = $2 OR site_id IS NULL) AND period_from <= $3::date AND period_to >= $3::date
    ORDER BY (site_id IS NULL), created_at DESC LIMIT 1`, [vendorId, siteId, renewalDate]);

/** Close open alerts whose ISP bill has been recorded, or whose site is no longer live */
const closeFinished = async (tenantId) => {
  const open = await db.many(`${ALERT_SQL} WHERE a.tenant_id = $1 AND a.status = 'OPEN'`, [tenantId]);
  const closed = [];
  for (const a of open) {
    const bill = a.vendor_id ? await coveringBill(a.vendor_id, a.site_id, a.renewal_date) : null;
    if (bill) {
      const note = `ISP bill ${bill.bill_number} recorded (${inr(bill.total)}, dated ${dmy(bill.bill_date)})`;
      await db.query(`UPDATE isp_invoice_alerts SET status = 'RECEIVED', done_via = 'ISP_BILL_RECORDED', done_note = $2, done_at = NOW(), updated_at = NOW(),
                             vendor_bill_id = $3, isp_invoice_number = $4, isp_invoice_amount = $5, isp_invoice_date = $6 WHERE id = $1 AND status = 'OPEN'`,
      [a.id, note, bill.id, bill.bill_number, bill.total, bill.bill_date]);
      closed.push({ site: a.site_code, renewal_date: a.renewal_date, via: 'ISP_BILL_RECORDED', note });
      continue;
    }
    if (a.site_status === 'LIVE' && !(a.terminated_on && a.terminated_on < a.renewal_date)) continue;
    const note = 'Site disconnected — no ISP renewal bill';
    await db.query(`UPDATE isp_invoice_alerts SET status = 'CLOSED', done_via = 'SITE_DISCONNECTED', done_note = $2, done_at = NOW(), updated_at = NOW() WHERE id = $1 AND status = 'OPEN'`, [a.id, note]);
    closed.push({ site: a.site_code, renewal_date: a.renewal_date, via: 'SITE_DISCONNECTED', note });
  }
  return closed;
};

/** Open an alert for every live site whose renewal falls within the next N days */
const openNew = async (tenantId, settings, now) => {
  const horizon = addDays(now, settings.isp_invoice_days_before);
  const sites = await db.many("SELECT * FROM sites WHERE tenant_id = $1 AND status = 'LIVE' AND (billing_start IS NOT NULL OR live_date IS NOT NULL)", [tenantId]);
  const opened = [];
  for (const site of sites) {
    for (let n = Math.max(2, Number(site.last_cycle_no)); n <= Number(site.last_cycle_no) + 3; n += 1) {
      const start = billing.cycleStart(site, n);
      if (start > horizon) break;
      if (start < now) continue;
      if (site.terminated_on && String(site.terminated_on).slice(0, 10) < start) continue;
      if (await coveringBill(site.vendor_id, site.id, start)) continue; // ISP bill already recorded — nothing to chase
      const amount = await expectedAmount(site, n);
      const row = await db.one(
        `INSERT INTO isp_invoice_alerts (tenant_id, site_id, vendor_id, cycle_no, renewal_date, expected_amount, next_send_on) VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (site_id, cycle_no) DO NOTHING RETURNING id`, [tenantId, site.id, site.vendor_id, n, start, amount, now]);
      if (row) opened.push({ site: site.code, cycle_no: n, renewal_date: start });
    }
  }
  return opened;
};

/** Agent 5 main run for one company. `date` lets tests run the agent as if it were another day. */
const runIspInvoiceAlerts = async (tenantId, { trigger = 'SCHEDULER', userId = null, date } = {}) => {
  const now = date || today();
  const reminders = require('./reminders');
  const run = await db.one('INSERT INTO agent_runs (tenant_id, agent, trigger, run_date, user_id) VALUES ($1,$2,$3,$4,$5) RETURNING id',
    [tenantId, 'ISP_INVOICE_ALERTS', trigger, now, userId || null]);
  const finish = (status, summary, error) => db.query('UPDATE agent_runs SET status = $2, summary = $3, error = $4, finished_at = NOW() WHERE id = $1',
    [run.id, status, summary ? JSON.stringify(summary) : null, error || null]);
  try {
    const settings = await reminders.getSettings(tenantId);
    const summary = { date: now, days_before: settings.isp_invoice_days_before, repeat_days: settings.isp_invoice_repeat_days,
      closed: [], opened: [], sent: [], failed: [], already_sent_today: [], retried: [], open_alerts: 0, no_recipients: false };
    summary.closed = await closeFinished(tenantId);
    if (!settings.isp_invoice_enabled) { summary.disabled = true; await finish('SUCCESS', summary); return summary; }
    summary.opened = await openNew(tenantId, settings, now);
    const due = await db.many(`${ALERT_SQL} WHERE a.tenant_id = $1 AND a.status = 'OPEN' AND a.next_send_on <= $2 ORDER BY a.renewal_date`, [tenantId, now]);
    summary.open_alerts = (await db.one("SELECT COUNT(*)::int AS n FROM isp_invoice_alerts WHERE tenant_id = $1 AND status = 'OPEN'", [tenantId])).n;
    const recipients = await reminders.recipientsFor(tenantId, settings);
    if (due.length && !recipients.length) {
      summary.no_recipients = true;
      summary.error = 'No alert recipient configured — set one in AI Agents → Settings';
    } else {
      for (const a of due) {
        const { subject, text, sendNo } = await compose(a, settings, now);
        const mail = await db.one(
          `INSERT INTO isp_invoice_mails (tenant_id, alert_id, send_no, send_on, recipients, subject, body, triggered_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (alert_id, send_on) DO NOTHING
           RETURNING id, alert_id, send_no, recipients, subject, body`,
          [tenantId, a.id, sendNo, now, recipients.join(', '), subject, text, trigger === 'MANUAL' ? 'MANUAL' : 'SCHEDULER']);
        if (!mail) { summary.already_sent_today.push({ site: a.site_code }); continue; }
        const r = await deliver(mail, a, tenantId);
        if (r.ok) await markSent(a.id, now, settings.isp_invoice_repeat_days);
        (r.ok ? summary.sent : summary.failed).push({ site: a.site_code, isp: a.isp_name, client: a.client_name, renewal_date: a.renewal_date, email_no: sendNo,
          ...(r.ok ? { transport: r.transport } : { error: r.error }) });
      }
    }
    summary.retried = await retryFailed(tenantId);
    await finish(summary.failed.length || summary.no_recipients ? 'FAILED' : 'SUCCESS', summary, summary.error);
    return summary;
  } catch (e) {
    await finish('FAILED', null, e.message);
    throw e;
  }
};

/** A person confirms the ISP's renewal invoice was received — stops further reminders */
const markReceived = async (tenantId, id, userId, { invoiceNumber, amount, invoiceDate, note } = {}) => {
  const r = await db.one(
    `UPDATE isp_invoice_alerts SET status = 'RECEIVED', done_via = 'MARKED_RECEIVED', done_by = $3, done_note = $4, done_at = NOW(), updated_at = NOW(),
            isp_invoice_number = $5, isp_invoice_amount = $6, isp_invoice_date = $7
      WHERE id = $1 AND tenant_id = $2 AND status = 'OPEN' RETURNING id, site_id, renewal_date::text AS renewal_date, expected_amount::float AS expected_amount`,
    [id, tenantId, userId, note || null, invoiceNumber || null, amount ?? null, invoiceDate || null]);
  if (r) {
    const s = await db.one('SELECT code FROM sites WHERE id = $1', [r.site_id]);
    const diff = amount != null && r.expected_amount != null ? round2(amount - r.expected_amount) : 0;
    await activity.log(null, { tenantId, userId, entityType: 'SITE', entityId: r.site_id, action: 'AI_ISP_INVOICE_RECEIVED',
      message: `ISP renewal invoice for ${s.code} (renewal ${dmy(r.renewal_date)}) marked received${invoiceNumber ? ` — ${invoiceNumber}` : ''}${amount != null ? ` ${inr(amount)}` : ''}${diff ? ` (differs from expected by ${inr(diff)})` : ''}${note ? `: ${note}` : ''} — reminders stopped`,
      meta: { alertId: r.id } });
    r.amount_difference = diff;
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
    renewal_date: a.renewal_date, days_to_renewal: daysBetween(now, a.renewal_date), isp_pay_by: ispPayBy(a), expected_amount: a.expected_amount,
    status: a.status, emails_sent: a.emails_sent, last_sent_on: a.last_sent_on, next_send_on: a.status === 'OPEN' ? a.next_send_on : null,
    isp_invoice_number: a.isp_invoice_number, isp_invoice_amount: a.isp_invoice_amount, isp_invoice_date: a.isp_invoice_date,
    done_via: a.done_via, done_note: a.done_note, done_at: a.done_at, done_by_name: a.done_by_name
  }));
};

const mails = (tenantId, alertId) => db.many(
  `SELECT id, send_no, send_on::text AS send_on, recipients, subject, body, status, transport, attempts, last_error, sent_at
     FROM isp_invoice_mails WHERE tenant_id = $1 AND alert_id = $2 ORDER BY send_no`, [tenantId, alertId]);

module.exports = { runIspInvoiceAlerts, markReceived, list, mails, retryFailed, expectedAmount };
