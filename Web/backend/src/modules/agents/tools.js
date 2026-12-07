/**
 * The ONLY functions Claude may call. Each tool belongs to one agent, declares the CRM permission it needs
 * (checked against the signed-in user's role on every call) and runs backend code against the caller's company.
 * There is no SQL or free-form database access, and no tool can change invoice amounts, statuses or payments.
 */
const { can } = require('../../constants/roles');
const data = require('./data');
const reminders = require('./reminders');

const DATE = { type: 'string', description: 'Date as YYYY-MM-DD', pattern: '^\\d{4}-\\d{2}-\\d{2}$' };
const MONTH = { type: 'string', description: 'Month as YYYY-MM (default: current month)', pattern: '^\\d{4}-\\d{2}$' };
const obj = (properties = {}, required = []) => ({ type: 'object', properties, required, additionalProperties: false });

const STATUSES = ['NOT_SUBMITTED', 'PENDING_PAYMENT', 'PARTIALLY_PAID', 'OVERDUE', 'PAID', 'CANCELLED'];

const TOOLS = [
  // ── Agent 1: Invoice Tracking ──
  {
    agent: 'INVOICE_TRACKING', perm: 'billing.view', name: 'get_invoices',
    description: 'List invoices from the CRM with invoice number, date, customer, ISP, amount, amount received, outstanding, due date and tracking_status (NOT_SUBMITTED = bill not yet given to the client, PENDING_PAYMENT = submitted and not yet due, PARTIALLY_PAID, OVERDUE, PAID, CANCELLED). Filter by status, customer name (partial match) or invoice date range.',
    input_schema: obj({ status: { type: 'array', items: { type: 'string', enum: STATUSES } }, customer: { type: 'string' }, from: DATE, to: DATE, limit: { type: 'integer', minimum: 1, maximum: 200 } }),
    run: (ctx, i) => data.getInvoices(ctx.tenantId, i)
  },
  {
    agent: 'INVOICE_TRACKING', perm: 'billing.view', name: 'get_pending_invoices',
    description: 'All invoices that are not fully paid yet (not submitted, pending payment, partially paid or overdue).',
    input_schema: obj(), run: (ctx) => data.getPendingInvoices(ctx.tenantId)
  },
  {
    agent: 'INVOICE_TRACKING', perm: 'billing.view', name: 'get_overdue_invoices',
    description: 'Invoices past their payment due date with money still outstanding, most overdue first.',
    input_schema: obj(), run: (ctx) => data.getOverdueInvoices(ctx.tenantId)
  },
  {
    agent: 'INVOICE_TRACKING', perm: 'billing.view', name: 'get_invoice_summary',
    description: 'Invoice summary: invoices raised in a month by status, all-time totals by status, total outstanding, total overdue, value not yet submitted, and the customers with unpaid invoices.',
    input_schema: obj({ month: MONTH }), run: (ctx, i) => data.invoiceSummary(ctx.tenantId, i)
  },
  // ── Agent 2: Payment Due Dates & Alerts ──
  {
    agent: 'PAYMENT_DUE_ALERTS', perm: 'billing.view', name: 'get_upcoming_payments',
    description: 'Open invoices whose payment is due within the next N days (default 7), plus the ones already overdue, with days_to_due.',
    input_schema: obj({ days: { type: 'integer', minimum: 0, maximum: 90 } }), run: (ctx, i) => data.getUpcomingPayments(ctx.tenantId, i)
  },
  {
    agent: 'PAYMENT_DUE_ALERTS', perm: 'billing.view', name: 'get_payment_due_dates',
    description: 'Every open invoice that has a payment due date, sorted by due date.',
    input_schema: obj(), run: (ctx) => data.getPaymentDueDates(ctx.tenantId)
  },
  {
    agent: 'PAYMENT_DUE_ALERTS', perm: 'billing.view', name: 'get_reminder_history',
    description: 'Payment reminder emails the automation has sent or tried to send: type (D_MINUS, DUE_TODAY, OVERDUE, MANUAL), status (SENT, FAILED, SKIPPED), recipients, attempts, errors and time.',
    input_schema: obj({ invoice_number: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 200 } }),
    run: (ctx, i) => data.getReminderHistory(ctx.tenantId, { limit: i.limit, invoiceNumber: i.invoice_number })
  },
  {
    agent: 'PAYMENT_DUE_ALERTS', perm: 'billing.manage', name: 'send_payment_reminder', action: true,
    description: 'Send one payment reminder email to the configured company recipients for an open invoice. Only use this when the user explicitly asks to send a reminder for a named invoice. It never contacts the customer, and at most one reminder per invoice per day is allowed.',
    input_schema: obj({ invoice_number: { type: 'string' } }, ['invoice_number']),
    run: (ctx, i) => reminders.sendManualReminder(ctx.tenantId, { invoiceNumber: i.invoice_number, userId: ctx.user.id, triggeredBy: 'ASSISTANT' })
  },
  // ── Agent 4: Invoice Send Alerts ──
  {
    agent: 'INVOICE_SEND_ALERTS', perm: 'billing.view', name: 'get_invoice_send_alerts',
    description: 'Renewal invoices that must be sent to clients. An alert opens 7 days before a site renewal and the team is emailed again every 3 days until it is done (the bill submission is recorded, or someone clicks Mark done). Returns site, client, renewal date, days to renewal, emails sent, next email date, invoice number/status and how it was closed. status: OPEN (not sent yet), DONE, CLOSED (site disconnected).',
    input_schema: obj({ status: { type: 'string', enum: ['OPEN', 'DONE', 'CLOSED'] }, limit: { type: 'integer', minimum: 1, maximum: 200 } }),
    run: (ctx, i) => require('./invoiceSend').list(ctx.tenantId, { status: i.status, limit: i.limit })
  },
  // ── Agent 5: ISP Invoice Alerts ──
  {
    agent: 'ISP_INVOICE_ALERTS', perm: 'billing.view', name: 'get_isp_invoice_alerts',
    description: 'Renewal invoices expected FROM the ISPs (vendors) for each site. An alert opens 3 days before a site renewal and the team is emailed again every 3 days until the ISP bill is recorded (ISPs & Vendors → Record an ISP bill) or someone clicks Mark received. Returns site, client, ISP name, renewal date, days to renewal, expected ISP amount (incl. GST), ISP payment due date, emails sent, and the ISP invoice number/amount/date once received. status: OPEN (not received yet), RECEIVED, CLOSED (site disconnected).',
    input_schema: obj({ status: { type: 'string', enum: ['OPEN', 'RECEIVED', 'CLOSED'] }, limit: { type: 'integer', minimum: 1, maximum: 200 } }),
    run: (ctx, i) => require('./ispInvoice').list(ctx.tenantId, { status: i.status, limit: i.limit })
  },
  // ── Agent 3: Payment Records ──
  {
    agent: 'PAYMENT_RECORDS', perm: 'billing.view', name: 'get_payment_records',
    description: 'Payments RECEIVED from customers (receipts): date, amount, TDS, UTR/reference, payment method, invoice, customer. Filter by date range, customer or invoice number.',
    input_schema: obj({ from: DATE, to: DATE, customer: { type: 'string' }, invoice_number: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 500 } }),
    run: (ctx, i) => data.getPaymentRecords(ctx.tenantId, { ...i, invoiceNumber: i.invoice_number })
  },
  {
    agent: 'PAYMENT_RECORDS', perm: 'treasury.view', name: 'get_payments_made',
    description: 'Payments MADE by the company (payouts): category VENDOR = paid to an ISP / vendor, LOAN = loan EMI, SALARY = salary. Filter by date range, category or vendor name.',
    input_schema: obj({ from: DATE, to: DATE, category: { type: 'string', enum: ['VENDOR', 'LOAN', 'SALARY'] }, vendor: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 500 } }),
    run: (ctx, i) => data.getPayouts(ctx.tenantId, i)
  },
  {
    agent: 'PAYMENT_RECORDS', perm: 'billing.view', name: 'get_outstanding_balances',
    description: 'Outstanding balance per customer (open invoices, outstanding, overdue amount, oldest due date) and the totals.',
    input_schema: obj(), run: (ctx) => data.getOutstandingBalances(ctx.tenantId)
  },
  {
    agent: 'PAYMENT_RECORDS', perm: 'billing.view', name: 'get_customer_payment_history',
    description: "One customer's invoices and payments received, with totals billed / received / TDS / outstanding. Customer name can be partial.",
    input_schema: obj({ customer: { type: 'string' } }, ['customer']), run: (ctx, i) => data.getCustomerPaymentHistory(ctx.tenantId, i)
  },
  {
    agent: 'PAYMENT_RECORDS', perm: 'billing.view', name: 'compare_invoices_with_payments',
    description: 'Compare each invoice amount with the payments recorded against it: receipts total, TDS, credit, outstanding, payment_state (FULLY_PAID / PARTIALLY_PAID / UNPAID / NOT_SUBMITTED) and MATCHED / MISMATCH between the invoice and its receipts.',
    input_schema: obj({ customer: { type: 'string' } }), run: (ctx, i) => data.compareInvoicesWithPayments(ctx.tenantId, i)
  },
  {
    agent: 'PAYMENT_RECORDS', perm: 'billing.view', name: 'find_duplicate_payments',
    description: 'Possible duplicate payment records for a person to verify (same invoice and amount within 3 days, or near-identical references).',
    input_schema: obj(), run: (ctx) => data.findDuplicatePayments(ctx.tenantId)
  },
  {
    agent: 'PAYMENT_RECORDS', perm: 'billing.view', name: 'generate_payment_report',
    description: "Payment report for today or for a month: payments received (by method), payments made (by category, incl. to ISPs), outstanding now and pending payments count. Payments-made details are only included if the user may view treasury.",
    input_schema: obj({ period: { type: 'string', enum: ['today', 'month'] }, month: MONTH, date: DATE }),
    run: async (ctx, i) => {
      const r = await data.paymentReport(ctx.tenantId, i);
      if (!can(ctx.user.role, 'treasury.view')) r.paid_out = { hidden: 'Your role cannot view payments made (treasury).' };
      return r;
    }
  }
];

const byName = new Map(TOOLS.map((t) => [t.name, t]));

/** Tool definitions for the Claude request — only the tools this user's role may use */
const definitionsFor = (role) => TOOLS.filter((t) => can(role, t.perm)).map(({ name, description, input_schema }) => ({ name, description, input_schema }));

/** Light server-side validation of model-supplied input against the declared schema */
const validate = (tool, input) => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return 'input must be an object';
  const { properties, required } = tool.input_schema;
  for (const k of required) if (input[k] === undefined || input[k] === '') return `${k} is required`;
  for (const [k, v] of Object.entries(input)) {
    const s = properties[k];
    if (!s) return `unknown field ${k}`;
    if (s.type === 'string' && typeof v !== 'string') return `${k} must be text`;
    if (s.type === 'integer' && !Number.isInteger(v)) return `${k} must be a whole number`;
    if (s.pattern && !new RegExp(s.pattern).test(v)) return `${k} has the wrong format`;
    if (s.enum && !s.enum.includes(v)) return `${k} must be one of ${s.enum.join(', ')}`;
    if (s.type === 'array' && (!Array.isArray(v) || (s.items?.enum && v.some((x) => !s.items.enum.includes(x))))) return `${k} has an invalid value`;
  }
  return null;
};

/** Execute a Claude tool call for this user. Permission is re-checked here, never trusted from the model. */
const execute = async (ctx, name, input) => {
  const tool = byName.get(name);
  if (!tool) return { error: `Unknown tool ${name}` };
  if (!can(ctx.user.role, tool.perm)) return { error: `Your role is not allowed to use ${name}` };
  const bad = validate(tool, input);
  if (bad) return { error: `Invalid input: ${bad}` };
  return tool.run(ctx, input);
};

module.exports = { TOOLS, definitionsFor, execute, byName };
