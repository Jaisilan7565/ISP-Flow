/**
 * TEST DATA ONLY — fills the demo company (TGT, from seed-demo.js) with live sites, bills and payments so the
 * AI agents have something to track. Everything goes through the real API (feasibility → quote → PO → live →
 * bill submission → receipt → payout), so the records are exactly what the CRM itself would create.
 * Never run this against a production database.
 *   node src/database/seed-agents-demo.js
 */
const { pool, one } = require('../config/db');
const app = require('../app');
const { today, addDays } = require('../utils/helpers');

if (/prod/i.test(process.env.NODE_ENV || '')) { console.error('Refusing to seed demo data with NODE_ENV=production'); process.exit(1); }

const iso = (daysAgo) => addDays(today(), -daysAgo);
let base;
const api = async (method, p, token, body) => {
  const res = await fetch(`${base}/api/v1${p}`, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${p} → ${res.status}: ${json.message}`);
  return json.data;
};

// [code, client, ISP, site, Mbps, clientOtc, clientMrc, ispOtc, ispMrc, liveDaysAgo, submitDaysAgo | null, payments[], payout]
const SITES = [
  ['A', 'HDFC Bank', 'Bharti Airtel', 'HDFC Koramangala Branch', 100, 15000, 12000, 6000, 7000, 45, 28, [], null],
  ['B', 'Apollo Pharmacy', 'Reliance Jio', 'Apollo Anna Nagar Store', 50, 10000, 9000, 5000, 5500, 40, 30, [], null],
  ['C', 'RailTel Corporation of India Ltd', 'Tata Tele', 'RailTel Mysuru Station', 200, 25000, 30000, 12000, 18000, 80, 60, [[10000, 5, 'RTLUTR5501', 'NEFT'], [10000, 4, 'RTLUTR5517', 'NEFT']], null],
  ['D', 'HDFC Bank', 'BSNL', 'HDFC Indiranagar ATM', 20, 8000, 6000, 3000, 3500, 45, 28, [['FULL', 0, 'HDFCN88120', 'RTGS']], [5000, 0, 'BSNL-PAY-0091']],
  ['E', 'Apollo Pharmacy', 'Bharti Airtel', 'Apollo Velachery Store', 50, 9000, 8500, 4000, 5000, 20, 10, [], null],
  ['F', 'RailTel Corporation of India Ltd', 'Reliance Jio', 'RailTel Hubli Junction', 100, 20000, 18000, 9000, 11000, 5, null, [], null],
  ['G', 'HDFC Bank', 'Reliance Jio', 'HDFC Whitefield Branch', 100, 12000, 11000, 5000, 6500, 50, 35, [], null]
];

const run = async () => {
  await new Promise((r) => { const s = app.listen(0, () => { base = `http://127.0.0.1:${s.address().port}`; r(); }); run.server = s; });
  const t = await one("SELECT id FROM tenants WHERE code = 'TGT'");
  if (!t) throw new Error('Run "npm run seed:demo" first (creates the TGT demo company)');
  const existing = await one('SELECT COUNT(*)::int AS n FROM invoices WHERE tenant_id = $1', [t.id]);
  if (existing.n > 0) { console.log(`Demo company already has ${existing.n} invoice(s) — nothing to do.`); return; }

  const password = process.env.DEMO_PASSWORD || 'Demo@1234';
  const admin = (await api('POST', '/auth/login', null, { email: 'admin@techglora.local', password })).token;
  const customers = await api('GET', '/admin/customers', admin);
  const vendors = await api('GET', '/admin/vendors', admin);
  const users = await api('GET', '/admin/users', admin);
  const engineer = users.find((u) => u.email === 'muthu@techglora.local');
  const muthu = (await api('POST', '/auth/login', null, { email: 'muthu@techglora.local', password })).token;
  const cust = (n) => customers.find((c) => c.name === n).id;
  const vend = (n) => vendors.find((v) => v.name === n).id;

  for (const [code, client, isp, siteName, mbps, cOtc, cMrc, vOtc, vMrc, liveAgo, submitAgo, payments, payout] of SITES) {
    const f = await api('POST', '/feasibility', admin, { customerId: cust(client), siteName, address: `${siteName}, India`, bandwidthMbps: mbps, sourceChannel: 'EMAIL', assignedTo: engineer.id });
    const sv = await api('PUT', `/feasibility/${f.id}/survey`, muthu, { options: [{ vendorId: vend(isp), isFeasible: true, medium: 'FIBER', vendorOtc: vOtc, vendorMrc: vMrc }] });
    await api('POST', `/feasibility/${f.id}/finalize-price`, admin, { selectedOptionId: sv.options[0].id, clientOtc: cOtc, clientMrc: cMrc });
    const done = await api('POST', `/feasibility/${f.id}/complete`, admin);
    await api('POST', `/quotes/${done.quoteId}/send`, admin);
    const { siteId } = await api('POST', `/quotes/${done.quoteId}/bid-win`, admin, { optionNo: 1, vendorPct: 55, partnerPct: 25, capexPct: 20 });
    await api('POST', '/sites/po-bulk', admin, { poNumber: `PO-DEMO-${code}`, poDate: iso(liveAgo + 15), items: [{ siteId, poValue: cOtc + cMrc * 12 }] });
    await api('POST', `/sites/${siteId}/work-start`, muthu, { workOrderNo: `WO-${code}`, workStartDate: iso(liveAgo + 10), slaDays: 30 });
    const live = await api('POST', `/sites/${siteId}/live`, muthu, { liveDate: iso(liveAgo), circuitId: `CKT-${code}-${mbps}`, wanIp: `103.24.12.${10 + code.charCodeAt(0) - 64}/30`, atSignoffDate: iso(liveAgo), atSignedBy: 'Client engineer' });
    const first = live.invoices[0];
    const inv = await api('GET', `/invoices/${first.id || first}`, admin);
    let line = `Site ${code} ${siteName}: bill ${inv.invoice_number} ₹${inv.total_amount}`;
    if (submitAgo !== null) {
      const s = await api('POST', `/invoices/${inv.id}/submission`, admin, { submissionMode: 'EMAIL', submissionDate: iso(submitAgo) });
      line += `, submitted ${iso(submitAgo)}, due ${s.due_date}`;
      for (const [amount, ago, utr, mode] of payments) {
        const amt = amount === 'FULL' ? Number(inv.total_amount) : amount;
        const r = await api('POST', '/treasury/receipts', admin, { invoiceId: inv.id, amount: amt, receivedDate: iso(ago), utrRef: utr, mode });
        line += `, received ₹${amt} (${utr}) → ${r.invoiceStatus}`;
      }
      if (payout) {
        const [amt, ago, ref] = payout;
        await api('POST', '/treasury/payouts', admin, { category: 'VENDOR', siteId, amount: amt, paidDate: iso(ago), reference: ref });
        line += `, paid ISP ₹${amt} (${ref})`;
      }
    } else line += ', not submitted yet';
    console.log(line);
  }
};

run()
  .then(() => console.log('Demo data ready.'))
  .catch((e) => { console.error(e.message); process.exitCode = 1; })
  .finally(async () => { run.server?.close(); await pool.end(); });
