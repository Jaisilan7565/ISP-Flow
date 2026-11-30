/**
 * AI agents — read-only CRM data access.
 * Every function takes the caller's tenantId and only reads that company's rows. Nothing here writes to
 * invoices, receipts or payouts: invoice status and amounts stay owned by the existing Billing / Payments
 * modules (status moves only when a verified receipt is recorded there).
 */
const db = require('../../config/db');
const { today, addDays, round2 } = require('../../utils/helpers');

const OPEN = ['SUBMITTED', 'PARTIALLY_PAID'];
const monthBounds = (month) => {
  const m = /^\d{4}-\d{2}$/.test(month || '') ? month : today().slice(0, 7);
  const [y, mo] = m.split('-').map(Number);
  const next = mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`;
  return { month: m, from: `${m}-01`, to: addDays(`${next}-01`, -1) };
};

const INVOICE_SQL = `
  SELECT i.id, i.invoice_number, i.invoice_type, i.cycle_no, i.invoice_date::text AS invoice_date, i.due_date::text AS due_date,
         i.submission_date::text AS submission_date, i.status, i.period_start::text AS period_start, i.period_end::text AS period_end,
         i.total_amount::float AS total_amount, i.amount_received::float AS amount_received, i.tds_amount::float AS tds_amount,
         i.credit_amount::float AS credit_amount,
         (i.total_amount - i.amount_received - i.tds_amount - i.credit_amount)::float AS outstanding,
         c.id AS customer_id, c.name AS customer_name, c.contact_email AS customer_email,
         s.code AS site_code, s.site_name, v.name AS isp_name
    FROM invoices i
    JOIN customers c ON c.id = i.customer_id
    JOIN sites s ON s.id = i.site_id
    LEFT JOIN vendors v ON v.id = s.vendor_id`;

/** Agent-facing status: the CRM status plus OVERDUE, which the CRM derives from the due date */
const tracking = (i, now = today()) => {
  const overdue = Boolean(i.due_date && i.due_date < now && OPEN.includes(i.status));
  const outstanding = Math.max(0, round2(i.outstanding));
  let state;
  if (i.status === 'CANCELLED') state = 'CANCELLED';
  else if (i.status === 'PAID') state = 'PAID';
  else if (overdue) state = 'OVERDUE';
  else if (i.status === 'PARTIALLY_PAID') state = 'PARTIALLY_PAID';
  else if (i.status === 'SUBMITTED') state = 'PENDING_PAYMENT';
  else state = 'NOT_SUBMITTED';
  const daysToDue = i.due_date ? Math.round((new Date(`${i.due_date}T00:00:00Z`) - new Date(`${now}T00:00:00Z`)) / 86400000) : null;
  return { ...i, outstanding, tracking_status: state, is_overdue: overdue, days_to_due: daysToDue };
};

const like = (s) => `%${String(s).trim()}%`;

// ───────────────────────── Agent 1: invoices ─────────────────────────

const getInvoices = async (tenantId, { status, customer, from, to, limit = 50 } = {}) => {
  const p = [tenantId]; let w = 'i.tenant_id = $1';
  if (customer) { p.push(like(customer)); w += ` AND c.name ILIKE $${p.length}`; }
  if (from) { p.push(from); w += ` AND i.invoice_date >= $${p.length}::date`; }
  if (to) { p.push(to); w += ` AND i.invoice_date <= $${p.length}::date`; }
  const rows = (await db.many(`${INVOICE_SQL} WHERE ${w} ORDER BY i.invoice_date DESC, i.invoice_number`, p)).map((r) => tracking(r));
  const filtered = status ? rows.filter((r) => [].concat(status).includes(r.tracking_status)) : rows;
  return filtered.slice(0, Math.min(Number(limit) || 50, 200));
};

const getPendingInvoices = (tenantId) => getInvoices(tenantId, { status: ['NOT_SUBMITTED', 'PENDING_PAYMENT', 'PARTIALLY_PAID', 'OVERDUE'], limit: 200 });
const getOverdueInvoices = async (tenantId) => (await getInvoices(tenantId, { status: 'OVERDUE', limit: 200 })).sort((a, b) => a.days_to_due - b.days_to_due);

const invoiceSummary = async (tenantId, { month } = {}) => {
  const b = monthBounds(month);
  const all = (await db.many(`${INVOICE_SQL} WHERE i.tenant_id = $1 AND i.status <> 'CANCELLED'`, [tenantId])).map((r) => tracking(r));
  const inMonth = all.filter((r) => r.invoice_date >= b.from && r.invoice_date <= b.to);
  const bucket = (rows) => {
    const out = {};
    for (const r of rows) {
      const k = r.tracking_status;
      out[k] = out[k] || { count: 0, billed: 0, outstanding: 0 };
      out[k].count += 1; out[k].billed = round2(out[k].billed + r.total_amount); out[k].outstanding = round2(out[k].outstanding + r.outstanding);
    }
    return out;
  };
  const open = all.filter((r) => ['PENDING_PAYMENT', 'PARTIALLY_PAID', 'OVERDUE'].includes(r.tracking_status));
  return {
    month: b.month,
    period: { from: b.from, to: b.to },
    raised_this_month: { count: inMonth.length, billed: round2(inMonth.reduce((s, r) => s + r.total_amount, 0)), by_status: bucket(inMonth) },
    all_time_by_status: bucket(all),
    total_outstanding_submitted: round2(open.reduce((s, r) => s + r.outstanding, 0)),
    total_overdue: round2(open.filter((r) => r.is_overdue).reduce((s, r) => s + r.outstanding, 0)),
    not_yet_submitted_value: round2(all.filter((r) => r.tracking_status === 'NOT_SUBMITTED').reduce((s, r) => s + r.outstanding, 0)),
    customers_with_unpaid: [...new Set(open.map((r) => r.customer_name))].sort()
  };
};

// ───────────────────────── Agent 2: due dates ─────────────────────────

/** Open (submitted / part-paid) invoices with a due date within `days` from today; overdue ones listed separately */
const getUpcomingPayments = async (tenantId, { days = 7 } = {}) => {
  const now = today();
  const until = addDays(now, Math.min(Math.max(Number(days) || 7, 0), 90));
  const rows = (await db.many(
    `${INVOICE_SQL} WHERE i.tenant_id = $1 AND i.status = ANY($2) AND i.due_date IS NOT NULL AND i.due_date <= $3::date ORDER BY i.due_date, i.invoice_number`,
    [tenantId, OPEN, until])).map((r) => tracking(r, now)).filter((r) => r.outstanding > 0);
  return { today: now, window_until: until, upcoming: rows.filter((r) => r.days_to_due >= 0), overdue: rows.filter((r) => r.days_to_due < 0) };
};

const getPaymentDueDates = async (tenantId) => (await db.many(
  `${INVOICE_SQL} WHERE i.tenant_id = $1 AND i.status = ANY($2) AND i.due_date IS NOT NULL ORDER BY i.due_date`, [tenantId, OPEN]))
  .map((r) => tracking(r)).filter((r) => r.outstanding > 0);

const getReminderHistory = (tenantId, { limit = 50, invoiceNumber } = {}) => {
  const p = [tenantId]; let w = 'r.tenant_id = $1';
  if (invoiceNumber) { p.push(invoiceNumber); w += ` AND i.invoice_number = $${p.length}`; }
  p.push(Math.min(Number(limit) || 50, 200));
  return db.many(
    `SELECT r.id, r.reminder_type, r.due_date::text AS due_date, r.recipients, r.subject, r.status, r.transport, r.attempts, r.last_error,
            r.triggered_by, r.is_active, r.sent_at, r.created_at, r.reset_at, i.invoice_number, c.name AS customer_name,
            u.name AS created_by_name, ru.name AS reset_by_name
       FROM payment_reminders r JOIN invoices i ON i.id = r.invoice_id JOIN customers c ON c.id = i.customer_id
       LEFT JOIN users u ON u.id = r.created_by LEFT JOIN users ru ON ru.id = r.reset_by
      WHERE ${w} ORDER BY r.created_at DESC LIMIT $${p.length}`, p);
};

// ───────────────────────── Agent 3: payment records ─────────────────────────

const getPaymentRecords = (tenantId, { from, to, customer, invoiceNumber, limit = 100 } = {}) => {
  const p = [tenantId]; let w = 'r.tenant_id = $1';
  if (from) { p.push(from); w += ` AND r.received_date >= $${p.length}::date`; }
  if (to) { p.push(to); w += ` AND r.received_date <= $${p.length}::date`; }
  if (customer) { p.push(like(customer)); w += ` AND c.name ILIKE $${p.length}`; }
  if (invoiceNumber) { p.push(invoiceNumber); w += ` AND i.invoice_number = $${p.length}`; }
  p.push(Math.min(Number(limit) || 100, 500));
  return db.many(
    `SELECT r.id, r.received_date::text AS received_date, r.amount::float AS amount, r.tds_amount::float AS tds_amount, r.utr_ref AS reference,
            r.mode AS payment_method, r.remarks, i.invoice_number, i.status AS invoice_status, c.name AS customer_name, s.code AS site_code,
            'RECEIVED' AS record_status
       FROM receipts r JOIN invoices i ON i.id = r.invoice_id JOIN customers c ON c.id = i.customer_id JOIN sites s ON s.id = r.site_id
      WHERE ${w} ORDER BY r.received_date DESC, r.created_at DESC LIMIT $${p.length}`, p);
};

/** Payments made out (to ISPs / vendors, loan EMI, salary) — the CRM's payouts table */
const getPayouts = (tenantId, { from, to, category, vendor, limit = 100 } = {}) => {
  const p = [tenantId]; let w = 'p.tenant_id = $1';
  if (from) { p.push(from); w += ` AND p.paid_date >= $${p.length}::date`; }
  if (to) { p.push(to); w += ` AND p.paid_date <= $${p.length}::date`; }
  if (category) { p.push(category); w += ` AND p.category = $${p.length}`; }
  if (vendor) { p.push(like(vendor)); w += ` AND v.name ILIKE $${p.length}`; }
  p.push(Math.min(Number(limit) || 100, 500));
  return db.many(
    `SELECT p.id, p.paid_date::text AS paid_date, p.category, p.amount::float AS amount, p.reference, p.period_label, p.remarks,
            v.name AS vendor_name, s.code AS site_code
       FROM payouts p LEFT JOIN vendors v ON v.id = p.vendor_id LEFT JOIN sites s ON s.id = p.site_id
      WHERE ${w} ORDER BY p.paid_date DESC, p.created_at DESC LIMIT $${p.length}`, p);
};

const getOutstandingBalances = async (tenantId) => {
  const rows = (await db.many(`${INVOICE_SQL} WHERE i.tenant_id = $1 AND i.status = ANY($2)`, [tenantId, OPEN])).map((r) => tracking(r));
  const by = new Map();
  for (const r of rows) {
    if (r.outstanding <= 0) continue;
    const e = by.get(r.customer_name) || { customer_name: r.customer_name, open_invoices: 0, outstanding: 0, overdue_amount: 0, oldest_due_date: null };
    e.open_invoices += 1; e.outstanding = round2(e.outstanding + r.outstanding);
    if (r.is_overdue) e.overdue_amount = round2(e.overdue_amount + r.outstanding);
    if (!e.oldest_due_date || r.due_date < e.oldest_due_date) e.oldest_due_date = r.due_date;
    by.set(r.customer_name, e);
  }
  const list = [...by.values()].sort((a, b) => b.outstanding - a.outstanding);
  return { customers: list, total_outstanding: round2(list.reduce((s, c) => s + c.outstanding, 0)), total_overdue: round2(list.reduce((s, c) => s + c.overdue_amount, 0)) };
};

const getCustomerPaymentHistory = async (tenantId, { customer }) => {
  if (!customer) return { error: 'customer is required' };
  const matches = await db.many('SELECT id, name FROM customers WHERE tenant_id = $1 AND name ILIKE $2 ORDER BY name LIMIT 5', [tenantId, like(customer)]);
  if (!matches.length) return { error: `No customer matching "${customer}"` };
  if (matches.length > 1 && !matches.some((m) => m.name.toLowerCase() === customer.toLowerCase())) {
    return { error: 'More than one customer matches — ask which one', matches: matches.map((m) => m.name) };
  }
  const c = matches.find((m) => m.name.toLowerCase() === customer.toLowerCase()) || matches[0];
  const invoices = (await db.many(`${INVOICE_SQL} WHERE i.tenant_id = $1 AND i.customer_id = $2 ORDER BY i.invoice_date DESC`, [tenantId, c.id])).map((r) => tracking(r));
  const payments = await getPaymentRecords(tenantId, { customer: c.name, limit: 200 });
  return {
    customer_name: c.name,
    invoices,
    payments,
    totals: {
      billed: round2(invoices.filter((i) => i.status !== 'CANCELLED').reduce((s, i) => s + i.total_amount, 0)),
      received: round2(payments.reduce((s, p) => s + p.amount, 0)),
      tds: round2(payments.reduce((s, p) => s + p.tds_amount, 0)),
      outstanding: round2(invoices.filter((i) => OPEN.includes(i.status)).reduce((s, i) => s + i.outstanding, 0))
    }
  };
};

/** Invoice vs recorded receipts: flags any invoice whose amount_received does not equal the sum of its receipts */
const compareInvoicesWithPayments = async (tenantId, { customer } = {}) => {
  const p = [tenantId]; let w = "i.tenant_id = $1 AND i.status <> 'CANCELLED'";
  if (customer) { p.push(like(customer)); w += ` AND c.name ILIKE $${p.length}`; }
  const rows = await db.many(
    `SELECT i.invoice_number, c.name AS customer_name, i.status, i.due_date::text AS due_date, i.total_amount::float AS invoice_amount,
            i.amount_received::float AS recorded_on_invoice, i.tds_amount::float AS tds, i.credit_amount::float AS credit,
            COALESCE(SUM(r.amount),0)::float AS receipts_total, COUNT(r.id)::int AS receipt_count,
            (i.total_amount - i.amount_received - i.tds_amount - i.credit_amount)::float AS outstanding
       FROM invoices i JOIN customers c ON c.id = i.customer_id LEFT JOIN receipts r ON r.invoice_id = i.id
      WHERE ${w} GROUP BY i.id, c.name ORDER BY c.name, i.invoice_date`, p);
  const now = today();
  return rows.map((r) => ({
    ...r,
    outstanding: Math.max(0, round2(r.outstanding)),
    match: Math.abs(r.receipts_total - r.recorded_on_invoice) < 0.5 ? 'MATCHED' : 'MISMATCH',
    payment_state: r.status === 'PAID' ? 'FULLY_PAID' : r.status === 'PARTIALLY_PAID' ? 'PARTIALLY_PAID'
      : r.status === 'PENDING_SUBMISSION' ? 'NOT_SUBMITTED' : 'UNPAID',
    is_overdue: Boolean(r.due_date && r.due_date < now && OPEN.includes(r.status))
  }));
};

/**
 * Possible duplicate receipts. The CRM already blocks a repeated UTR, so this looks for the softer signs:
 * same invoice + same amount within 3 days, or the same UTR differing only by case / spaces.
 */
const findDuplicatePayments = async (tenantId) => {
  const sameAmount = await db.many(
    `SELECT i.invoice_number, c.name AS customer_name, a.amount::float AS amount,
            a.received_date::text AS first_date, a.utr_ref AS first_reference, b.received_date::text AS second_date, b.utr_ref AS second_reference
       FROM receipts a JOIN receipts b ON b.invoice_id = a.invoice_id AND b.id <> a.id AND b.amount = a.amount
            AND b.received_date BETWEEN a.received_date AND a.received_date + 3 AND (b.received_date > a.received_date OR b.created_at > a.created_at)
       JOIN invoices i ON i.id = a.invoice_id JOIN customers c ON c.id = i.customer_id
      WHERE a.tenant_id = $1 ORDER BY a.received_date DESC`, [tenantId]);
  const similarRef = await db.many(
    `SELECT UPPER(REPLACE(r.utr_ref,' ','')) AS normalised_reference, COUNT(*)::int AS times, ARRAY_AGG(r.utr_ref) AS references,
            ARRAY_AGG(i.invoice_number) AS invoices, SUM(r.amount)::float AS total
       FROM receipts r JOIN invoices i ON i.id = r.invoice_id
      WHERE r.tenant_id = $1 GROUP BY 1 HAVING COUNT(*) > 1`, [tenantId]);
  return {
    same_invoice_same_amount_within_3_days: sameAmount.map((d) => ({ ...d, reason: 'Same invoice and amount received twice within 3 days — check with the bank statement' })),
    similar_references: similarRef,
    note: 'These are possible duplicates for a person to verify. The agent never deletes or changes payment records.'
  };
};

const paymentReport = async (tenantId, { period = 'month', month, date } = {}) => {
  let from; let to; let label;
  if (period === 'today' || period === 'day') { from = to = date || today(); label = `Day ${from}`; }
  else { const b = monthBounds(month); from = b.from; to = b.to; label = `Month ${b.month}`; }
  const received = await getPaymentRecords(tenantId, { from, to, limit: 500 });
  const paidOut = await getPayouts(tenantId, { from, to, limit: 500 });
  const byMode = {};
  for (const r of received) byMode[r.payment_method] = round2((byMode[r.payment_method] || 0) + r.amount);
  const byCat = {};
  for (const p of paidOut) byCat[p.category] = round2((byCat[p.category] || 0) + p.amount);
  const balances = await getOutstandingBalances(tenantId);
  return {
    report: label, from, to,
    received: { count: received.length, total: round2(received.reduce((s, r) => s + r.amount, 0)), tds: round2(received.reduce((s, r) => s + r.tds_amount, 0)), by_method: byMode, records: received },
    paid_out: { count: paidOut.length, total: round2(paidOut.reduce((s, p) => s + p.amount, 0)), by_category: byCat, to_isps: paidOut.filter((p) => p.category === 'VENDOR'), records: paidOut },
    outstanding_now: { total: balances.total_outstanding, overdue: balances.total_overdue },
    pending_payments: (await getPendingInvoices(tenantId)).filter((i) => i.tracking_status !== 'NOT_SUBMITTED').length
  };
};

module.exports = {
  tracking, monthBounds,
  getInvoices, getPendingInvoices, getOverdueInvoices, invoiceSummary,
  getUpcomingPayments, getPaymentDueDates, getReminderHistory,
  getPaymentRecords, getPayouts, getOutstandingBalances, getCustomerPaymentHistory,
  compareInvoicesWithPayments, findDuplicatePayments, paymentReport
};
