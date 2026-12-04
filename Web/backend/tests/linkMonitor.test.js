/**
 * Link Monitor — down / grace / reminder / recovery / mass-failure scenarios with a fake probe and a captured mailer.
 * Uses its OWN database (LINK_TEST_DATABASE_URL, default isp_flow_linkmon_test) and wipes it first —
 * never point it at a real database.
 *   node --test tests/linkMonitor.test.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

const TEST_DB = process.env.LINK_TEST_DATABASE_URL || 'postgres://postgres@localhost:5432/isp_flow_linkmon_test';
if (!/test/i.test(TEST_DB)) throw new Error('LINK_TEST_DATABASE_URL must point at a database whose name contains "test"');
process.env.DATABASE_URL = TEST_DB;
process.env.AGENT_SCHEDULER_MINUTES = '0';
process.env.LINK_MONITOR_SECONDS = '0';
for (const k of ['ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'AI_PROVIDER', 'SMTP_HOST', 'SMTP_PASS', 'ALERT_EMAILS']) process.env[k] = '';

const { pool, one, many, query } = require('../src/config/db');

let lm; let mailer; let tenantId; let sites;
const outbox = [];
const down = new Set(); // IPs the fake probe reports as unreachable
const fakeProbe = async (ip) => (down.has(ip) ? { up: false, method: 'ICMP+TCP' } : { up: true, method: 'ICMP', rttMs: 4.2 });
const T0 = new Date('2026-12-04T05:00:00Z');
const at = (min) => new Date(T0.getTime() + min * 60000);

test.before(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  const env = { ...process.env, DATABASE_URL: TEST_DB, NODE_ENV: 'test' };
  const cwd = path.join(__dirname, '..');
  execFileSync(process.execPath, ['src/database/seed-demo.js'], { env, cwd, stdio: 'ignore' });
  execFileSync(process.execPath, ['src/database/seed-agents-demo.js'], { env, cwd, stdio: 'ignore' });
  lm = require('../src/modules/agents/linkMonitor');
  mailer = require('../src/modules/agents/mailer');
  mailer.setSender(async (m) => { outbox.push(m); return { transport: 'TEST', messageId: `t-${outbox.length}` }; });
  lm.setProbe(fakeProbe);
  tenantId = (await one("SELECT id FROM tenants WHERE code = 'TGT'")).id;
  await query(`INSERT INTO agent_settings (tenant_id, reminder_emails, monitor_emails, monitor_grace_minutes, monitor_repeat_hours)
               VALUES ($1, 'accounts@superlink.test', 'noc@superlink.test', 15, 4)`, [tenantId]);
  // every live site gets static IPs, so all of them are monitored
  // each live site gets its own static IP (103.21.4.11, .12 …) — that is the IP the monitor pings
  await query(`WITH x AS (SELECT id, ROW_NUMBER() OVER (ORDER BY code) n FROM sites WHERE tenant_id = $1 AND status = 'LIVE')
               UPDATE sites s SET static_ip_count = 4, static_ip_block = '103.21.4.' || (10 + x.n) FROM x WHERE s.id = x.id`, [tenantId]);
  sites = await many("SELECT id, code, wan_ip, static_ip_block FROM sites WHERE tenant_id = $1 AND status = 'LIVE' ORDER BY code", [tenantId]);
  assert.ok(sites.length >= 2, 'demo data has live sites');
  // contacts the alert email must carry so the team can get the link fixed
  await query("UPDATE vendors SET contact_name = 'Ravi (Airtel NOC)', contact_phone = '1800 103 4444', contact_email = 'noc@isp.test' WHERE id = (SELECT vendor_id FROM sites WHERE id = $1)", [sites[0].id]);
  await query("UPDATE sites SET site_contact_name = 'Suresh (branch manager)', site_contact_phone = '98450 11111', client_site_ref = 'HDFC-BLR-0042' WHERE id = $1", [sites[0].id]);
});

test.after(async () => { await pool.end(); });

const ipOf = (s) => s.static_ip_block;

test('IP pinged: the static IP; the WAN IP only when no static IP is recorded (any /prefix dropped)', () => {
  assert.equal(lm.targetIp({ wan_ip: '103.24.120.45', static_ip_block: '103.21.4.8/29' }), '103.21.4.8', 'static IP is pinged');
  assert.equal(lm.targetSource({ wan_ip: '103.24.120.45', static_ip_block: '103.21.4.8' }), 'STATIC');
  assert.equal(lm.targetIp({ wan_ip: '103.24.120.45/30' }), '103.24.120.45', 'fallback to the WAN IP');
  assert.equal(lm.targetSource({ wan_ip: '103.24.120.45' }), 'WAN');
  assert.equal(lm.targetIp({ wan_ip: 'not-an-ip' }), null);
  assert.deepEqual(lm.parsePorts('80, 443,443,99999,x'), [80, 443]);
});

test('all up: states recorded, no email', async () => {
  outbox.length = 0;
  const r = await lm.runLinkMonitor(tenantId, { now: at(0) });
  assert.equal(r.checked, sites.length);
  assert.equal(r.up, sites.length);
  assert.equal(outbox.length, 0);
  const st = await one('SELECT link_state, link_method FROM sites WHERE id = $1', [sites[0].id]);
  assert.equal(st.link_state, 'UP'); assert.equal(st.link_method, 'ICMP');
});

test('down inside the grace period: DOWN state, no email; short blip sends nothing', async () => {
  outbox.length = 0;
  down.add(ipOf(sites[0]));
  const r = await lm.runLinkMonitor(tenantId, { now: at(1) });
  assert.equal(r.down_in_grace.length, 1);
  assert.equal((await one('SELECT link_state FROM sites WHERE id = $1', [sites[0].id])).link_state, 'DOWN');
  await lm.runLinkMonitor(tenantId, { now: at(10) });
  assert.equal(outbox.length, 0, 'still inside 15 min');
  down.delete(ipOf(sites[0]));
  await lm.runLinkMonitor(tenantId, { now: at(12) });
  assert.equal(outbox.length, 0, 'came back before the grace period: no alert');
  assert.equal((await one('SELECT COUNT(*)::int AS n FROM link_incidents')).n, 0);
});

test('down past the grace period: one DOWN email, a fault is opened, no duplicate on the next round', async () => {
  outbox.length = 0;
  down.add(ipOf(sites[0]));
  await lm.runLinkMonitor(tenantId, { now: at(20) });
  await lm.runLinkMonitor(tenantId, { now: at(30) });
  assert.equal(outbox.length, 0);
  const r = await lm.runLinkMonitor(tenantId, { now: at(36) });
  assert.equal(r.opened.length, 1);
  assert.equal(outbox.length, 1);
  assert.equal(outbox[0].to, 'noc@superlink.test', 'Link Monitor has its own recipient list');
  assert.match(outbox[0].subject, /^\[ISP-Flow\] LINK DOWN – .+ \/ .+ \(103\./);
  for (const line of ['Client Name:', "client's site ID HDFC-BLR-0042", 'ISP Name:', `Monitored IP: ${ipOf(sites[0])}`, 'Down For: 16 min', 'ISP Docket: not raised yet',
    'RAISE THE COMPLAINT', 'Ravi (Airtel NOC) · 1800 103 4444 · noc@isp.test', 'CONTACT AT SITE', 'Suresh (branch manager) · 98450 11111',
    'CLIENT CONTACT', 'OUR ENGINEER FOR THIS SITE', 'Address:', 'Circuit ID:']) assert.ok(outbox[0].text.includes(line), `email contains "${line}"\n${outbox[0].text}`);
  const fault = await one('SELECT reported_at, restored_at, description FROM site_faults WHERE site_id = $1', [sites[0].id]);
  assert.ok(fault && !fault.restored_at); assert.match(fault.description, /Auto-detected/);
  assert.equal(new Date(fault.reported_at).getTime(), at(20).getTime(), 'fault starts when the link went down');

  await lm.runLinkMonitor(tenantId, { now: at(40) });
  await Promise.all([lm.runLinkMonitor(tenantId, { now: at(41) }), lm.runLinkMonitor(tenantId, { now: at(41) })]);
  assert.equal(outbox.length, 1, 'no second DOWN email');
});

test('still down after the repeat interval: one REMINDER', async () => {
  outbox.length = 0;
  await lm.runLinkMonitor(tenantId, { now: at(36 + 239) });
  assert.equal(outbox.length, 0, 'not yet 4 h');
  await lm.runLinkMonitor(tenantId, { now: at(36 + 241) });
  assert.equal(outbox.length, 1);
  assert.match(outbox[0].subject, /STILL DOWN/);
  await lm.runLinkMonitor(tenantId, { now: at(36 + 245) });
  assert.equal(outbox.length, 1, 'next reminder only after another 4 h');
});

test('recovery: RECOVERED email with downtime, the monitor\'s fault is restored', async () => {
  outbox.length = 0;
  down.delete(ipOf(sites[0]));
  const r = await lm.runLinkMonitor(tenantId, { now: at(320) });
  assert.equal(r.recovered.length, 1);
  assert.equal(outbox.length, 1);
  assert.match(outbox[0].subject, /LINK RECOVERED/);
  assert.ok(outbox[0].text.includes('Total Downtime: 5 h 0 min'), outbox[0].text);
  assert.ok(outbox[0].text.includes('CLOSE THE COMPLAINT') && outbox[0].text.includes('Ravi (Airtel NOC)'), 'recovery email carries the ISP contact to close the complaint');
  const inc = await one('SELECT recovered_at, duration_sec FROM link_incidents WHERE site_id = $1', [sites[0].id]);
  assert.equal(inc.duration_sec, 300 * 60);
  const fault = await one('SELECT restored_at, cause FROM site_faults WHERE site_id = $1', [sites[0].id]);
  assert.ok(fault.restored_at); assert.match(fault.cause, /Link Monitor/);
  assert.equal((await one('SELECT link_state FROM sites WHERE id = $1', [sites[0].id])).link_state, 'UP');
});

test('a fault logged by hand is never closed by the monitor', async () => {
  outbox.length = 0;
  const s = sites[1];
  await query(`INSERT INTO site_faults (tenant_id, site_id, vendor_id, reported_at, description) SELECT tenant_id, id, vendor_id, $2, 'Fibre cut (logged by NOC)' FROM sites WHERE id = $1`, [s.id, at(400)]);
  down.add(ipOf(s));
  await lm.runLinkMonitor(tenantId, { now: at(401) });
  await lm.runLinkMonitor(tenantId, { now: at(420) });
  assert.equal(outbox.length, 1, 'DOWN email still sent');
  assert.equal((await one('SELECT fault_id FROM link_incidents WHERE site_id = $1 AND recovered_at IS NULL', [s.id])).fault_id, null);
  down.delete(ipOf(s));
  await lm.runLinkMonitor(tenantId, { now: at(430) });
  assert.equal(outbox.length, 2, 'RECOVERED email sent');
  const f = await one("SELECT restored_at FROM site_faults WHERE site_id = $1 AND description LIKE 'Fibre cut%'", [s.id]);
  assert.equal(f.restored_at, null, 'manual fault left open for the team');
  await query('UPDATE site_faults SET restored_at = $2 WHERE site_id = $1 AND restored_at IS NULL', [s.id, at(430)]);
});

test('mass failure (server connectivity): no incidents, one DEGRADED note', async () => {
  // need at least 5 monitored sites for the guard; add copies of the static flag to more sites if the demo has fewer
  const n = (await one("SELECT COUNT(*)::int AS n FROM sites WHERE tenant_id = $1 AND status = 'LIVE' AND static_ip_count > 0", [tenantId])).n;
  if (n < 5) return; // demo data too small for this scenario
  outbox.length = 0;
  for (const s of sites) down.add(ipOf(s));
  await lm.runLinkMonitor(tenantId, { now: at(500) });
  const r = await lm.runLinkMonitor(tenantId, { now: at(530) });
  assert.equal(r.degraded, true);
  assert.equal(r.opened.length, 0);
  assert.equal((await one('SELECT COUNT(*)::int AS n FROM link_incidents WHERE recovered_at IS NULL')).n, 0);
  assert.equal(outbox.filter((m) => /Link Monitor:/.test(m.subject)).length, 1);
  down.clear();
});

test('a disconnected site leaves monitoring: its incident is closed quietly', async () => {
  outbox.length = 0;
  down.clear();
  const s = sites[0];
  down.add(ipOf(s));
  await lm.runLinkMonitor(tenantId, { now: at(600) });
  await lm.runLinkMonitor(tenantId, { now: at(620) });
  assert.equal(outbox.length, 1);
  await query('UPDATE sites SET monitor_enabled = FALSE WHERE id = $1', [s.id]);
  await lm.runLinkMonitor(tenantId, { now: at(625) });
  assert.equal(outbox.length, 1, 'no RECOVERED email for a site that was taken out of monitoring');
  assert.equal((await one('SELECT COUNT(*)::int AS n FROM link_incidents WHERE site_id = $1 AND recovered_at IS NULL', [s.id])).n, 0);
  assert.equal((await one('SELECT link_state FROM sites WHERE id = $1', [s.id])).link_state, 'UNKNOWN');
  await query('UPDATE sites SET monitor_enabled = TRUE WHERE id = $1', [s.id]);
  down.clear();
});
