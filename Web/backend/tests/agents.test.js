/**
 * AI agents — the 12 test scenarios from the brief, on real CRM records created through the API.
 * Uses its OWN database (AGENTS_TEST_DATABASE_URL, default isp_flow_agents_test) and wipes it first —
 * never point it at a real database.
 *   node --test tests/agents.test.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

const TEST_DB = process.env.AGENTS_TEST_DATABASE_URL || 'postgres://postgres@localhost:5432/isp_flow_agents_test';
if (!/test/i.test(TEST_DB)) throw new Error('AGENTS_TEST_DATABASE_URL must point at a database whose name contains "test"');
process.env.DATABASE_URL = TEST_DB;
process.env.AGENT_SCHEDULER_MINUTES = '0';
// empty (not deleted) so dotenv cannot fill them from a developer's .env
for (const k of ['ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'AI_PROVIDER', 'SMTP_HOST', 'SMTP_PASS', 'ALERT_EMAILS']) process.env[k] = '';

const { pool, one, query } = require('../src/config/db');
const { today, addDays } = require('../src/utils/helpers');

let data; let reminders; let mailer; let tools; let app; let server; let base; let tenantId;
const outbox = [];
const okSender = async (m) => { outbox.push(m); return { transport: 'TEST', messageId: `t-${outbox.length}` }; };

const api = async (method, p, token, body) => {
  const res = await fetch(`${base}/api/v1${p}`, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, ...(await res.json().catch(() => ({}))) };
};
const login = async (email) => (await api('POST', '/auth/login', null, { email, password: 'Demo@1234' })).data.token;
const inv = (rows, n) => rows.find((r) => r.invoice_number === `TGT/${n}`);

test.before(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  const env = { ...process.env, DATABASE_URL: TEST_DB, NODE_ENV: 'test' };
  const cwd = path.join(__dirname, '..');
  execFileSync(process.execPath, ['src/database/seed-demo.js'], { env, cwd, stdio: 'ignore' });
  execFileSync(process.execPath, ['src/database/seed-agents-demo.js'], { env, cwd, stdio: 'ignore' });
  data = require('../src/modules/agents/data');
  reminders = require('../src/modules/agents/reminders');
  mailer = require('../src/modules/agents/mailer');
  tools = require('../src/modules/agents/tools');
  app = require('../src/app');
  await new Promise((r) => { server = app.listen(0, () => { base = `http://127.0.0.1:${server.address().port}`; r(); }); });
  tenantId = (await one("SELECT id FROM tenants WHERE code = 'TGT'")).id;
  await query("INSERT INTO agent_settings (tenant_id, reminder_emails) VALUES ($1, 'accounts@superlink.test, ceo@superlink.test')", [tenantId]);
  mailer.setSender(okSender);
});

test.after(async () => { server?.close(); await pool.end(); });

// the invoice number prefix includes the financial year, e.g. TGT/26-27/0001
const fy = async () => (await one("SELECT split_part(invoice_number,'/',2) AS fy FROM invoices LIMIT 1")).fy;

test('1 · Pending invoice detection', async () => {
  const y = await fy();
  const pending = await data.getPendingInvoices(tenantId);
  const nums = pending.map((p) => p.invoice_number).sort();
  assert.deepEqual(nums, ['0001', '0002', '0003', '0005', '0006', '0007'].map((n) => `TGT/${y}/${n}`));
  assert.equal(inv(pending, `${y}/0006`).tracking_status, 'NOT_SUBMITTED');
  assert.equal(inv(pending, `${y}/0005`).tracking_status, 'PENDING_PAYMENT');
});

test('2 · Paid invoice detection', async () => {
  const y = await fy();
  const paid = await data.getInvoices(tenantId, { status: ['PAID'] });
  assert.deepEqual(paid.map((p) => p.invoice_number), [`TGT/${y}/0004`]);
  assert.equal(paid[0].outstanding, 0);
});

test('3 · Overdue invoice detection (incl. partially paid)', async () => {
  const y = await fy();
  const overdue = await data.getOverdueInvoices(tenantId);
  assert.deepEqual(overdue.map((o) => o.invoice_number), [`TGT/${y}/0003`, `TGT/${y}/0007`], 'most overdue first');
  assert.equal(overdue[0].days_to_due, -15);
  assert.equal(overdue[0].outstanding, 44900, '64,900 billed − 20,000 received');
  assert.equal(overdue[1].days_to_due, -5);
});

test('4, 5, 6 · D-2 reminder, due-today alert, overdue alerts — and no reminder for the paid bill', async () => {
  const y = await fy();
  outbox.length = 0;
  const s = await reminders.runDueAlerts(tenantId, { trigger: 'MANUAL' });
  const sent = Object.fromEntries(s.sent.map((x) => [x.invoice, x.type]));
  assert.equal(sent[`TGT/${y}/0001`], 'D_MINUS', 'due in exactly 2 days → D-2 reminder');
  assert.equal(sent[`TGT/${y}/0002`], 'DUE_TODAY', 'due today → due-today alert');
  assert.equal(sent[`TGT/${y}/0003`], 'OVERDUE');
  assert.equal(sent[`TGT/${y}/0007`], 'OVERDUE');
  assert.equal(sent[`TGT/${y}/0004`], undefined, 'paid bill due in 2 days gets NO reminder');
  assert.equal(sent[`TGT/${y}/0005`], undefined, 'due in 20 days: not yet');
  assert.equal(sent[`TGT/${y}/0006`], undefined, 'not submitted: no due date yet');
  assert.equal(s.sent.length, 4);

  const d2 = outbox.find((m) => m.subject.includes(`TGT/${y}/0001`));
  assert.equal(d2.to, 'accounts@superlink.test, ceo@superlink.test');
  assert.match(d2.subject, /^Payment Due Reminder – HDFC Bank – \S+ HDFC Koramangala Branch – TGT\//, 'subject names the client and the site');
  for (const line of ['Hello Team,', 'due in two days', 'Client Name: HDFC Bank', 'HDFC Koramangala Branch','ISP Name: Bharti Airtel', `Invoice Number: TGT/${y}/0001`, 'Payment Amount (outstanding): ₹31,860', 'Remaining Days: 2 Days', 'SuperLink ISP CRM Automation']) {
    assert.ok(d2.text.includes(line), `email contains "${line}"`);
  }
  const row = await one("SELECT status, attempts, sent_at, transport FROM payment_reminders WHERE reminder_type = 'D_MINUS'");
  assert.equal(row.status, 'SENT'); assert.equal(row.attempts, 1); assert.ok(row.sent_at, 'send time recorded');
});

test('7 · Duplicate email prevention (re-run and two runs at the same time)', async () => {
  outbox.length = 0;
  const again = await reminders.runDueAlerts(tenantId, { trigger: 'MANUAL' });
  assert.equal(again.sent.length, 0);
  assert.equal(again.skipped_already_sent.length, 4);
  await Promise.all([reminders.runDueAlerts(tenantId, { trigger: 'SCHEDULER' }), reminders.runDueAlerts(tenantId, { trigger: 'SCHEDULER' })]);
  assert.equal(outbox.length, 0, 'no email sent twice');
  const counts = await one("SELECT COUNT(*)::int AS n FROM payment_reminders WHERE is_active AND reminder_type <> 'MANUAL'");
  assert.equal(counts.n, 4);

  // admin reset allows exactly one resend
  const d2 = await one("SELECT id FROM payment_reminders WHERE reminder_type = 'D_MINUS' AND is_active");
  await reminders.resetReminder(tenantId, d2.id, null);
  const afterReset = await reminders.runDueAlerts(tenantId, { trigger: 'MANUAL' });
  assert.equal(afterReset.sent.length, 1);
  assert.equal(afterReset.sent[0].type, 'D_MINUS');
});

test('8 · Email delivery failure is logged and retried safely', async () => {
  const y = await fy();
  await query("UPDATE payment_reminders SET is_active = FALSE WHERE reminder_type = 'DUE_TODAY'");
  mailer.setSender(async () => { throw new Error('SMTP connection refused'); });
  const s = await reminders.runDueAlerts(tenantId, { trigger: 'MANUAL' });
  assert.equal(s.failed.length, 1);
  assert.equal(s.failed[0].invoice, `TGT/${y}/0002`);
  assert.match(s.failed[0].error, /connection refused/);
  let row = await one("SELECT id, status, attempts, last_error FROM payment_reminders WHERE reminder_type = 'DUE_TODAY' AND is_active");
  assert.equal(row.status, 'FAILED'); assert.equal(row.attempts, 1); assert.match(row.last_error, /refused/);
  const run = await one("SELECT status FROM agent_runs WHERE agent = 'PAYMENT_DUE_ALERTS' ORDER BY started_at DESC LIMIT 1");
  assert.equal(run.status, 'FAILED', 'run marked failed so it shows on the screen');
  const logged = await one("SELECT COUNT(*)::int AS n FROM activity_log WHERE action = 'AI_REMINDER_FAILED'");
  assert.equal(logged.n, 1, 'failure written to the activity log');

  // retry waits for back-off, then succeeds — still a single row, attempts = 2
  mailer.setSender(okSender);
  assert.equal((await reminders.retryFailed(tenantId)).length, 0, 'not retried before the back-off');
  await query("UPDATE payment_reminders SET updated_at = NOW() - INTERVAL '1 hour' WHERE id = $1", [row.id]);
  const retried = await reminders.retryFailed(tenantId);
  assert.equal(retried.length, 1); assert.equal(retried[0].ok, true);
  row = await one('SELECT status, attempts FROM payment_reminders WHERE id = $1', [row.id]);
  assert.equal(row.status, 'SENT'); assert.equal(row.attempts, 2);

  // gives up after MAX_ATTEMPTS
  mailer.setSender(async () => { throw new Error('still down'); });
  await query("UPDATE payment_reminders SET status = 'FAILED', attempts = $2, updated_at = NOW() - INTERVAL '1 day' WHERE id = $1", [row.id, reminders.MAX_ATTEMPTS]);
  assert.equal((await reminders.retryFailed(tenantId)).length, 0, 'no endless retries');
  mailer.setSender(okSender);
});

test('9 · Payment record retrieval (received, today, made to ISPs)', async () => {
  const all = await data.getPaymentRecords(tenantId, {});
  assert.equal(all.length, 3);
  const todays = await data.getPaymentRecords(tenantId, { from: today(), to: today() });
  assert.deepEqual(todays.map((r) => [r.reference, r.amount, r.payment_method]), [['HDFCN88120', 16520, 'RTGS']]);
  const toIsps = await data.getPayouts(tenantId, { category: 'VENDOR' });
  assert.deepEqual(toIsps.map((p) => [p.vendor_name, p.amount, p.reference]), [['BSNL', 5000, 'BSNL-PAY-0091']]);
  const hist = await data.getCustomerPaymentHistory(tenantId, { customer: 'railtel' });
  assert.equal(hist.customer_name, 'RailTel Corporation of India Ltd');
  assert.equal(hist.totals.received, 20000);
  const dup = await data.findDuplicatePayments(tenantId);
  assert.equal(dup.same_invoice_same_amount_within_3_days.length, 1, 'two ₹10,000 receipts a day apart on the same bill are flagged');
  const cmp = await data.compareInvoicesWithPayments(tenantId);
  assert.ok(cmp.every((c) => c.match === 'MATCHED'));
  assert.equal(cmp.find((c) => c.payment_state === 'PARTIALLY_PAID').outstanding, 44900);
});

test('10 & 12 · Outstanding balance calculation across multiple customers', async () => {
  const b = await data.getOutstandingBalances(tenantId);
  const by = Object.fromEntries(b.customers.map((c) => [c.customer_name, c]));
  assert.equal(Object.keys(by).length, 3, 'three customers with open bills');
  assert.equal(by['HDFC Bank'].outstanding, 31860 + 27140, 'paid bill 0004 excluded');
  assert.equal(by['HDFC Bank'].overdue_amount, 27140);
  assert.equal(by['Apollo Pharmacy'].outstanding, 43660 + 40710);
  assert.equal(by['RailTel Corporation of India Ltd'].outstanding, 44900, 'part-paid; unsubmitted 0006 not counted as due');
  assert.equal(b.total_outstanding, 59000 + 84370 + 44900);
  const s = await data.invoiceSummary(tenantId, {});
  assert.equal(s.total_outstanding_submitted, b.total_outstanding);
  assert.equal(s.total_overdue, 44900 + 27140);
  assert.deepEqual(s.customers_with_unpaid, ['Apollo Pharmacy', 'HDFC Bank', 'RailTel Corporation of India Ltd']);
});

test('11 · User permission restrictions', async () => {
  const engineer = await login('muthu@techglora.local');
  const billing = await login('billing@techglora.local');
  const finance = await login('finance@techglora.local');
  const admin = await login('admin@techglora.local');

  assert.equal((await api('GET', '/agents/overview', engineer)).status, 403, 'field engineer cannot see financial data');
  assert.equal((await api('POST', '/agents/chat', engineer, { question: 'show invoices' })).status, 403);
  assert.equal((await api('GET', '/agents/overview')).status, 401, 'must be signed in');
  assert.equal((await api('GET', '/agents/overview', billing)).status, 200);
  assert.equal((await api('PUT', '/agents/settings', billing, { reminderEmails: 'x@y.z', remindersEnabled: true, overdueAlertsEnabled: true })).status, 403, 'only the company admin changes recipients');
  assert.equal((await api('POST', '/agents/reminders/run', engineer)).status, 403);

  // Claude only gets the tools the role allows, and the backend re-checks on every call
  const opsTools = tools.definitionsFor('OPERATIONS').map((t) => t.name);
  assert.ok(!opsTools.includes('get_payments_made'), 'operations role cannot see treasury payouts');
  assert.ok(opsTools.includes('get_invoices'), 'operations may view billing');
  assert.ok(tools.definitionsFor('FINANCE_HEAD').some((t) => t.name === 'get_payments_made'));
  assert.equal(tools.definitionsFor('FIELD_ENGINEER').length, 0);
  const denied = await tools.execute({ tenantId, user: { id: null, role: 'OPERATIONS' } }, 'get_payments_made', {});
  assert.match(denied.error, /not allowed/);
  const opsSend = await tools.execute({ tenantId, user: { id: null, role: 'OPERATIONS' } }, 'send_payment_reminder', { invoice_number: 'x' });
  assert.match(opsSend.error, /not allowed/, 'operations can view but not send');
  const badInput = await tools.execute({ tenantId, user: { id: null, role: 'TENANT_ADMIN' } }, 'get_invoices', { sql: 'DROP TABLE invoices' });
  assert.match(badInput.error, /unknown field/);

  // another company sees none of these records
  const other = await one("INSERT INTO tenants (code, name) VALUES ('OTH','Other ISP') RETURNING id");
  assert.equal((await data.getInvoices(other.id, {})).length, 0);
  assert.equal((await data.getOutstandingBalances(other.id)).customers.length, 0);

  const ops = await login('ops@techglora.local');
  const report = await api('GET', '/agents/payments/report?period=month', ops);
  assert.equal(report.data.paid_out, null, 'operations role does not see payouts in the report');
  const report2 = await api('GET', '/agents/payments/report?period=month', finance);
  assert.equal(report2.data.paid_out.to_isps.length, 1);

  const saved = await api('PUT', '/agents/settings', admin, { reminderEmails: 'accounts@superlink.test', remindersEnabled: true, overdueAlertsEnabled: true, reminderDaysBefore: 2 });
  assert.equal(saved.status, 200);
  assert.equal((await api('PUT', '/agents/settings', admin, { reminderEmails: 'not-an-email', remindersEnabled: true, overdueAlertsEnabled: true })).status, 400);
});

test('Assistant without an API key fails clearly; manual reminder rules hold', async () => {
  const y = await fy();
  const billing = await login('billing@techglora.local');
  const r = await api('POST', '/agents/chat', billing, { question: 'Show overdue invoices' });
  assert.equal(r.status, 503);
  assert.match(r.message, /GEMINI_API_KEY/);
  const paid = await api('POST', '/agents/reminders/send', billing, { invoiceNumber: `TGT/${y}/0004` });
  assert.equal(paid.status, 409, 'no reminder for a paid bill');
  const first = await api('POST', '/agents/reminders/send', billing, { invoiceNumber: `TGT/${y}/0005` });
  assert.equal(first.status, 200);
  const second = await api('POST', '/agents/reminders/send', billing, { invoiceNumber: `TGT/${y}/0005` });
  assert.equal(second.status, 409, 'one manual reminder per invoice per day');
  // amounts in the CRM are untouched by everything above
  const totals = await one("SELECT SUM(total_amount)::float AS billed, SUM(amount_received)::float AS received FROM invoices WHERE tenant_id = $1", [tenantId]);
  assert.deepEqual(totals, { billed: 31860 + 43660 + 64900 + 16520 + 40710 + 44840 + 27140, received: 36520 });
  const summaries = await reminders.runDailySummaries(tenantId, { trigger: 'MANUAL' });
  assert.equal(summaries.PAYMENT_RECORDS.received_today, 16520);
  assert.equal(summaries.INVOICE_TRACKING.overdue_invoices.length, 2);
  assert.ok(addDays(today(), 2));
});

test('Invoice send alerts · 7 days before renewal, repeat every 3 days, stop on Mark done or bill submission', async () => {
  const billingEngine = require('../src/modules/billing/billing.engine');
  const invoiceSend = require('../src/modules/agents/invoiceSend');
  const site = async (name) => one('SELECT * FROM sites WHERE site_name = $1', [name]);
  const mailsFor = (siteId) => query('SELECT m.send_no, m.subject, m.status FROM invoice_send_mails m JOIN invoice_send_alerts a ON a.id = m.alert_id WHERE a.site_id = $1 ORDER BY m.send_no', [siteId]).then((r) => r.rows || r);
  const alertFor = (siteId) => one('SELECT * FROM invoice_send_alerts WHERE site_id = $1', [siteId]);
  const run = (date) => invoiceSend.runInvoiceSendAlerts(tenantId, { trigger: 'MANUAL', date });

  // ── Site A (HDFC Bank): first email exactly 7 days before the renewal ──
  const a = await site('HDFC Koramangala Branch');
  const renewal = billingEngine.cycleStart(a, Number(a.last_cycle_no) + 1);
  const d0 = addDays(renewal, -7);
  assert.equal((await run(addDays(d0, -1))).sent.filter((x) => x.site === a.code).length, 0, '8 days before: nothing yet');
  outbox.length = 0;
  const s1 = await run(d0);
  assert.deepEqual(s1.sent.filter((x) => x.site === a.code).map((x) => x.email_no), [1], '7 days before: first email');
  const m1 = outbox.find((m) => m.subject.includes(a.code));
  assert.equal(m1.to, 'accounts@superlink.test', 'goes to the configured recipients');
  assert.match(m1.subject, /^Invoice to send – HDFC Bank – /);
  for (const line of ['Client Name: HDFC Bank', `Site: ${a.code} – HDFC Koramangala Branch`, 'ISP Name: Bharti Airtel', 'renews in 7 days', 'Is it done?', 'Mark done', 'sent again in 3 days', 'Expected Amount (incl. GST): ₹14,160']) {
    assert.ok(m1.text.includes(line), `email contains "${line}"`);
  }

  // same day again, and the next two days: no new email
  for (const d of [d0, addDays(d0, 1), addDays(d0, 2)]) await run(d);
  assert.equal((await mailsFor(a.id)).length, 1, 'no duplicate on re-run / before 3 days');

  // no response → 3 days later the 2nd email
  const s2 = await run(addDays(d0, 3));
  assert.deepEqual(s2.sent.filter((x) => x.site === a.code).map((x) => x.email_no), [2]);
  const mails = await mailsFor(a.id);
  assert.match(mails[1].subject, /^Reminder 2: Invoice not sent yet – HDFC Bank – /);

  // permissions: operations cannot mark done; billing can
  const alert = await alertFor(a.id);
  const ops = await login('ops@techglora.local');
  assert.equal((await api('POST', `/agents/invoice-alerts/${alert.id}/done`, ops, { note: '' })).status, 403);
  const billing = await login('billing@techglora.local');
  const done = await api('POST', `/agents/invoice-alerts/${alert.id}/done`, billing, { note: 'Emailed to client' });
  assert.equal(done.status, 200);
  assert.equal((await api('POST', `/agents/invoice-alerts/${alert.id}/done`, billing, { note: '' })).status, 404, 'already done');
  await run(addDays(d0, 6));
  assert.equal((await mailsFor(a.id)).length, 2, 'Mark done stops the reminders');
  const aDone = await alertFor(a.id);
  assert.equal(aDone.status, 'DONE'); assert.equal(aDone.done_via, 'MARKED_DONE');

  // ── Site B (Apollo): recording the bill submission in the CRM closes the alert by itself ──
  const b = await site('Apollo Anna Nagar Store');
  const rb = billingEngine.cycleStart(b, Number(b.last_cycle_no) + 1);
  await run(addDays(rb, -7));
  assert.equal((await mailsFor(b.id)).length, 1);
  const raised = await api('POST', `/invoices/sites/${b.id}/next-cycle`, billing);
  assert.equal(raised.status, 201, raised.message);
  const sub = await api('POST', `/invoices/${raised.data.id}/submission`, billing, { submissionMode: 'EMAIL', submissionDate: today() });
  assert.equal(sub.status, 200, sub.message);
  const s3 = await run(addDays(rb, -4));
  assert.ok(s3.closed.some((x) => x.site === b.code && x.via === 'INVOICE_SUBMITTED'));
  assert.equal((await mailsFor(b.id)).length, 1, 'no more emails after the submission');

  // list API for the screen, and the email preview
  const list = await api('GET', '/agents/invoice-alerts', billing);
  assert.equal(list.status, 200);
  assert.ok(list.data.find((x) => x.site_code === a.code && x.status === 'DONE' && x.done_by_name));
  const emails = await api('GET', `/agents/invoice-alerts/${alert.id}/emails`, billing);
  assert.equal(emails.data.length, 2);
  // settings: invoice send defaults
  const st = await api('GET', '/agents/settings', billing);
  assert.equal(st.data.invoice_send_days_before, 7); assert.equal(st.data.invoice_send_repeat_days, 3);
});

test('Scheduler · a crashed run is tried again, a finished one is not, adding a recipient re-runs the same day', async () => {
  const now = today();
  await query("DELETE FROM agent_runs WHERE trigger = 'SCHEDULER'");
  const addRun = (agent, date, status, summary, startedAgo = '1 hour') => query(
    `INSERT INTO agent_runs (tenant_id, agent, trigger, run_date, status, summary, started_at, finished_at)
     VALUES ($1,$2,'SCHEDULER',$3,$4,$5, NOW() - $6::interval, NOW())`, [tenantId, agent, date, status, summary ? JSON.stringify(summary) : null, startedAgo]);

  // a run that crashed (no summary) does not block the day
  await addRun('PAYMENT_DUE_ALERTS', now, 'FAILED', null);
  assert.equal(await reminders.scheduledRunDone(tenantId, 'PAYMENT_DUE_ALERTS', now), false);
  await reminders.tickTenant(tenantId, 0);
  for (const agent of ['PAYMENT_DUE_ALERTS', 'INVOICE_SEND_ALERTS', 'INVOICE_TRACKING']) {
    assert.equal(await reminders.scheduledRunDone(tenantId, agent, now), true, `${agent} done after the tick`);
  }
  const before = (await one("SELECT COUNT(*)::int AS n FROM agent_runs WHERE trigger = 'SCHEDULER'")).n;
  await reminders.tickTenant(tenantId, 0);
  assert.equal((await one("SELECT COUNT(*)::int AS n FROM agent_runs WHERE trigger = 'SCHEDULER'")).n, before, 'not run twice in a day');

  // a job that keeps crashing is given up for the day after 3 tries
  for (let i = 0; i < 3; i += 1) await addRun('PAYMENT_DUE_ALERTS', '2000-01-01', 'FAILED', null);
  assert.equal(await reminders.scheduledRunDone(tenantId, 'PAYMENT_DUE_ALERTS', '2000-01-01'), true);

  // no recipient: stays done until the settings are saved after that run
  await addRun('INVOICE_SEND_ALERTS', '2000-01-02', 'FAILED', { no_recipients: true });
  await query("UPDATE agent_settings SET updated_at = NOW() - INTERVAL '2 hours' WHERE tenant_id = $1", [tenantId]);
  assert.equal(await reminders.scheduledRunDone(tenantId, 'INVOICE_SEND_ALERTS', '2000-01-02'), true);
  await query('UPDATE agent_settings SET updated_at = NOW() WHERE tenant_id = $1', [tenantId]);
  assert.equal(await reminders.scheduledRunDone(tenantId, 'INVOICE_SEND_ALERTS', '2000-01-02'), false, 'recipient added → run again');
});

test('Invoice send alerts · a failed email from an earlier day is not retried (the daily run sends a fresh one)', async () => {
  const invoiceSend = require('../src/modules/agents/invoiceSend');
  const s = await one("SELECT id, tenant_id FROM sites WHERE site_name = 'HDFC Koramangala Branch'");
  const alert = await one(`INSERT INTO invoice_send_alerts (tenant_id, site_id, cycle_no, renewal_date, next_send_on)
                           VALUES ($1,$2,99,$3,$3) RETURNING id`, [tenantId, s.id, addDays(today(), 5)]);
  const mail = await one(`INSERT INTO invoice_send_mails (tenant_id, alert_id, send_no, send_on, recipients, subject, body, status, attempts, updated_at)
                          VALUES ($1,$2,1,$3,'accounts@superlink.test','s','b','FAILED',1, NOW() - INTERVAL '1 day') RETURNING id`, [tenantId, alert.id, addDays(today(), -1)]);
  outbox.length = 0;
  assert.equal((await invoiceSend.retryFailed(tenantId)).length, 0, "yesterday's failed email is not resent");
  await query('UPDATE invoice_send_mails SET send_on = $2 WHERE id = $1', [mail.id, today()]);
  const r = await invoiceSend.retryFailed(tenantId);
  assert.equal(r.length, 1); assert.equal(r[0].ok, true, "today's failed email is retried");
  await query("UPDATE invoice_send_alerts SET status = 'CLOSED' WHERE id = $1", [alert.id]);
});

test('Manual reminder · a double click sends one email', async () => {
  const y = await fy();
  outbox.length = 0;
  // a slow mail server keeps the first send in progress while the second click arrives
  mailer.setSender(async (m) => { await new Promise((r) => { setTimeout(r, 300); }); return okSender(m); });
  const send = () => reminders.sendManualReminder(tenantId, { invoiceNumber: `TGT/${y}/0001`, userId: null });
  const first = send();
  await new Promise((r) => { setTimeout(r, 100); });
  const both = await Promise.all([first, send()]);
  mailer.setSender(okSender);
  assert.equal(both.filter((r) => r.ok).length, 1);
  assert.equal(outbox.length, 1);
});

test('ISP invoice alerts · 3 days before renewal, repeat every 3 days, stop on Mark received', async () => {
  const billingEngine = require('../src/modules/billing/billing.engine');
  const ispInvoice = require('../src/modules/agents/ispInvoice');
  const site = async (name) => one('SELECT * FROM sites WHERE site_name = $1', [name]);
  const mailsFor = (siteId) => query('SELECT m.send_no, m.subject, m.status FROM isp_invoice_mails m JOIN isp_invoice_alerts a ON a.id = m.alert_id WHERE a.site_id = $1 ORDER BY m.send_no', [siteId]).then((r) => r.rows || r);
  const alertFor = (siteId) => one('SELECT * FROM isp_invoice_alerts WHERE site_id = $1', [siteId]);
  const run = (date) => ispInvoice.runIspInvoiceAlerts(tenantId, { trigger: 'MANUAL', date });

  // HDFC Koramangala Branch: ISP Bharti Airtel, ISP MRC ₹7,000 monthly → expected ₹8,260 incl. 18% GST
  const a = await site('HDFC Koramangala Branch');
  const renewal = billingEngine.cycleStart(a, Number(a.last_cycle_no) + 1);
  const d0 = addDays(renewal, -3);
  assert.equal((await run(addDays(d0, -1))).sent.filter((x) => x.site === a.code).length, 0, '4 days before: nothing yet');
  outbox.length = 0;
  const s1 = await run(d0);
  assert.deepEqual(s1.sent.filter((x) => x.site === a.code).map((x) => x.email_no), [1], '3 days before: first email');
  const m1 = outbox.find((m) => m.subject.includes(a.code));
  assert.ok(m1.to.includes('accounts@superlink.test'), 'goes to the configured recipients');
  assert.match(m1.subject, /^ISP invoice check – Bharti Airtel – /);
  for (const line of ['ISP Name: Bharti Airtel', 'Client Name: HDFC Bank', `Site: ${a.code} – HDFC Koramangala Branch`, 'renews in 3 days',
    'renewal invoice from the ISP', 'Expected ISP Amount (incl. GST): ₹8,260', 'ISP Payment Due By:', 'Record an ISP bill', 'Mark received', 'sent again in 3 days']) {
    assert.ok(m1.text.includes(line), `email contains "${line}"`);
  }

  // re-runs on the same day and the next two days: no new email
  for (const d of [d0, addDays(d0, 1), addDays(d0, 2)]) await run(d);
  assert.equal((await mailsFor(a.id)).length, 1, 'no duplicate on re-run / before 3 days');

  // no response → 3 days later the 2nd email
  const s2 = await run(addDays(d0, 3));
  assert.deepEqual(s2.sent.filter((x) => x.site === a.code).map((x) => x.email_no), [2]);
  assert.match((await mailsFor(a.id))[1].subject, /^Reminder 2: ISP invoice not received yet – Bharti Airtel – /);

  // permissions: operations cannot mark received; billing can, with the ISP's invoice details
  const alert = await alertFor(a.id);
  const ops = await login('ops@techglora.local');
  assert.equal((await api('POST', `/agents/isp-invoice-alerts/${alert.id}/received`, ops, {})).status, 403);
  const billing = await login('billing@techglora.local');
  const rec = await api('POST', `/agents/isp-invoice-alerts/${alert.id}/received`, billing, { invoiceNumber: 'AIRTEL/INV/7781', amount: 8260, invoiceDate: renewal, note: 'Received by email' });
  assert.equal(rec.status, 200, rec.message);
  assert.equal((await api('POST', `/agents/isp-invoice-alerts/${alert.id}/received`, billing, {})).status, 404, 'already received');
  await run(addDays(d0, 6));
  assert.equal((await mailsFor(a.id)).length, 2, 'Mark received stops the reminders');
  const done = await alertFor(a.id);
  assert.equal(done.status, 'RECEIVED'); assert.equal(done.done_via, 'MARKED_RECEIVED'); assert.equal(done.isp_invoice_number, 'AIRTEL/INV/7781');

  // ── HDFC Whitefield Branch (Reliance Jio): recording the ISP bill in the CRM closes the alert by itself ──
  const g = await site('HDFC Whitefield Branch');
  const rg = billingEngine.cycleStart(g, Number(g.last_cycle_no) + 1);
  await run(addDays(rg, -3));
  assert.equal((await mailsFor(g.id)).length, 1);
  const vb = await api('POST', `/admin/vendors/${g.vendor_id}/bills`, billing, { billNumber: 'JIO/REN/0042', billDate: today(), periodFrom: rg, periodTo: addDays(rg, 29), amount: 6500, gstAmount: 1170, siteId: g.id });
  assert.equal(vb.status, 201, vb.message);
  const sg = await run(addDays(rg, -2));
  assert.ok(sg.closed.some((x) => x.site === g.code && x.via === 'ISP_BILL_RECORDED'));
  const gDone = await alertFor(g.id);
  assert.equal(gDone.status, 'RECEIVED'); assert.equal(gDone.isp_invoice_number, 'JIO/REN/0042'); assert.equal(Number(gDone.isp_invoice_amount), 7670);
  await run(addDays(rg, 0));
  assert.equal((await mailsFor(g.id)).length, 1, 'no more emails after the ISP bill is recorded');

  // list API, email preview, overview and settings
  const list = await api('GET', '/agents/isp-invoice-alerts', billing);
  assert.equal(list.status, 200);
  const row = list.data.find((x) => x.site_code === a.code);
  assert.equal(row.status, 'RECEIVED'); assert.equal(row.expected_amount, 8260); assert.equal(row.isp_invoice_amount, 8260); assert.ok(row.done_by_name);
  const emails = await api('GET', `/agents/isp-invoice-alerts/${alert.id}/emails`, billing);
  assert.equal(emails.data.length, 2);
  const ov = await api('GET', '/agents/overview', billing);
  assert.ok(Array.isArray(ov.data.isp_invoice_alerts_open));
  const st = await api('GET', '/agents/settings', billing);
  assert.equal(st.data.isp_invoice_days_before, 3); assert.equal(st.data.isp_invoice_repeat_days, 3); assert.equal(st.data.isp_invoice_enabled, true);
  const admin = await login('admin@techglora.local');
  const put = await api('PUT', '/agents/settings', admin, { reminderEmails: 'accounts@superlink.test', remindersEnabled: true, overdueAlertsEnabled: true, ispInvoiceDaysBefore: 5, ispInvoiceRepeatDays: 2 });
  assert.equal(put.status, 200, put.message);
  assert.equal(put.data.isp_invoice_days_before, 5); assert.equal(put.data.isp_invoice_repeat_days, 2);
});

// keep this test last: it deletes the company's data
test('Clear all company data works with the agent tables and keeps the alert settings', async () => {
  const admin = await login('admin@techglora.local');
  const { name } = await one('SELECT name FROM tenants WHERE id = $1', [tenantId]);
  const before = await one('SELECT reminder_emails FROM agent_settings WHERE tenant_id = $1', [tenantId]);
  const r = await api('POST', '/admin/data/clear', admin, { confirmName: name, password: 'Demo@1234' });
  assert.equal(r.status, 200, r.message);
  for (const t of ['payment_reminders', 'agent_runs', 'invoice_send_mails', 'invoice_send_alerts', 'isp_invoice_mails', 'isp_invoice_alerts', 'invoices']) {
    assert.equal((await one(`SELECT COUNT(*)::int AS n FROM ${t} WHERE tenant_id = $1`, [tenantId])).n, 0, `${t} cleared`);
  }
  const after = await one('SELECT reminder_emails FROM agent_settings WHERE tenant_id = $1', [tenantId]);
  assert.equal(after?.reminder_emails, before.reminder_emails, 'alert recipients kept');
});
