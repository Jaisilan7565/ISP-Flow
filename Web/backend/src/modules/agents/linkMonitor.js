/**
 * Agent 5 — Link Monitor.
 *
 * Every LIVE site that has static IPs is checked from the server every monitor_interval_seconds (default 60 s):
 *   1. ICMP ping (2 packets) to the site's static IP (the WAN IP only if no static IP is recorded);
 *   2. if ping gets no reply, a TCP connect to the site's ports (or the company default ports). A connection that is
 *      accepted OR refused proves the host answered, so either counts as UP.
 *
 * State per site (sites.link_state / link_down_since):
 *   • first failed check          → DOWN, down-since recorded, no email yet;
 *   • still down after the grace  → incident opened (one per site — partial unique index), a fault is logged on the site
 *     period (default 15 min)       (if none is open) so it shows in Live Sites and uptime, and a DOWN email is sent;
 *   • still down every N hours    → REMINDER email (monitor_repeat_hours, 0 = off);
 *   • reachable again             → UP; if there was an incident: closed, the fault it opened is restored, RECOVERED email
 *                                   with the total downtime. Short blips (under the grace period) send nothing.
 *
 * Mass-failure guard: when at least 5 sites are checked and 60 % or more fail in the same round, the problem is almost
 * certainly the server's own connection — no new incidents or reminders that round, one DEGRADED note per hour instead.
 *
 * Every email is CLAIMED first (link_alert_mails UNIQUE (incident_id, kind, seq)) and only the claimer sends it.
 * Failed emails are retried with back-off, like the other agents.
 */
const net = require('net');
const { execFile } = require('child_process');
const db = require('../../config/db');
const activity = require('../../utils/activity');
const logger = require('../../utils/logger');
const mailer = require('./mailer');
const reminders = require('./reminders');

const TIMEZONE = process.env.APP_TIMEZONE || 'Asia/Kolkata';
const MAX_ATTEMPTS = Number(process.env.REMINDER_MAX_ATTEMPTS) || 3;
const CONCURRENCY = Number(process.env.LINK_MONITOR_CONCURRENCY) || 20;
const MASS_MIN_SITES = 5;
const MASS_FAIL_RATIO = 0.6;
const DEFAULT_PORTS = '80,443,8291,22';

// ─────────── Probe ───────────

const stripIp = (v) => String(v || '').split('/')[0].trim();
/** Which IP is pinged: the static IP (the client's public IP); the WAN IP only if no static IP is recorded */
const targetSource = (site) => (stripIp(site.static_ip_block) ? 'STATIC' : stripIp(site.wan_ip) ? 'WAN' : null);
const targetIp = (site) => {
  const ip = stripIp(site.static_ip_block) || stripIp(site.wan_ip);
  return net.isIP(ip) ? ip : null;
};
const parsePorts = (s) => [...new Set(String(s || '').split(/[,;\s]+/).map((p) => Number(p)).filter((p) => Number.isInteger(p) && p > 0 && p < 65536))].slice(0, 8);

const ping = (ip) => new Promise((resolve) => {
  const win = process.platform === 'win32';
  const args = win ? ['-n', '2', '-w', '2000', ip] : ['-c', '2', '-W', '2', '-n', ip];
  execFile('ping', args, { timeout: 9000, windowsHide: true }, (err, stdout) => {
    const out = String(stdout || '');
    // Windows can exit 0 on "Destination host unreachable" — a real reply always carries a TTL
    const replied = win ? /ttl=/i.test(out) : !err && /ttl=/i.test(out);
    if (!replied) return resolve({ up: false });
    const times = [...out.matchAll(/time[=<]\s*([\d.]+)\s*ms/gi)].map((m) => Number(m[1])).filter(Number.isFinite);
    return resolve({ up: true, method: 'ICMP', rttMs: times.length ? Math.round((times.reduce((a, b) => a + b, 0) / times.length) * 100) / 100 : null });
  });
});

const tcp = (ip, port, timeoutMs = 3000) => new Promise((resolve) => {
  const started = process.hrtime.bigint();
  const sock = net.connect({ host: ip, port });
  const done = (up) => {
    sock.destroy();
    resolve(up ? { up: true, method: `TCP:${port}`, rttMs: Math.round(Number(process.hrtime.bigint() - started) / 1e4) / 100 } : { up: false });
  };
  sock.setTimeout(timeoutMs, () => done(false));
  sock.once('connect', () => done(true));
  sock.once('error', (e) => done(e.code === 'ECONNREFUSED')); // refused = the host itself answered
});

const realProbe = async (ip, ports) => {
  const p = await ping(ip);
  if (p.up) return p;
  const results = await Promise.all(ports.map((port) => tcp(ip, port)));
  return results.find((r) => r.up) || { up: false, method: ports.length ? `ICMP+TCP` : 'ICMP' };
};

/** Tests swap the probe to simulate links going down and coming back without a network */
let probeImpl = realProbe;
const setProbe = (fn) => { probeImpl = fn || realProbe; };

// ─────────── Settings, recipients, sites ───────────

const SETTING_DEFAULTS = { monitor_enabled: true, monitor_emails: '', monitor_grace_minutes: 15, monitor_interval_seconds: 60, monitor_repeat_hours: 4, monitor_default_ports: DEFAULT_PORTS };
const getSettings = async (tenantId) => ({ ...SETTING_DEFAULTS, ...(await reminders.getSettings(tenantId)) });

/** Link Monitor's own list → the payment alert list → ALERT_EMAILS env → company contact email */
const recipientsFor = async (tenantId, settings) => {
  const own = reminders.parseEmails(settings.monitor_emails);
  return own.length ? own : reminders.recipientsFor(tenantId, settings);
};

const MONITORED = `s.status = 'LIVE' AND COALESCE(s.static_ip_count, 0) > 0 AND s.monitor_enabled AND COALESCE(NULLIF(s.static_ip_block, ''), NULLIF(s.wan_ip, '')) IS NOT NULL`;

const SITE_SQL = `
  SELECT s.id, s.tenant_id, s.code, s.site_name, s.vendor_id, s.circuit_id, s.wan_ip, s.static_ip_block, s.static_ip_count, s.monitor_enabled,
         s.monitor_ports, s.link_state, s.link_down_since, s.link_checked_at, s.link_last_up_at, s.link_rtt_ms, s.link_method, s.status,
         s.address, s.client_site_ref, s.site_contact_name, s.site_contact_phone, s.bandwidth_mbps, s.medium, s.link_role, s.gateway_ip,
         c.name AS customer_name, c.contact_name AS client_contact_name, c.contact_phone AS client_contact_phone, c.contact_email AS client_contact_email,
         v.name AS isp_name, v.contact_name AS isp_contact_name, v.contact_phone AS isp_contact_phone, v.contact_email AS isp_contact_email,
         o.name AS owner_name, o.phone AS owner_phone, o.email AS owner_email,
         li.id AS incident_id, li.down_since AS incident_down_since, li.alerted_at, li.last_reminder_at, li.reminder_count, li.fault_id,
         (SELECT f.docket_no FROM site_faults f WHERE f.site_id = s.id AND f.restored_at IS NULL LIMIT 1) AS open_docket
    FROM sites s
    JOIN customers c ON c.id = s.customer_id
    LEFT JOIN vendors v ON v.id = s.vendor_id
    LEFT JOIN users o ON o.id = s.owner_id
    LEFT JOIN link_incidents li ON li.site_id = s.id AND li.recovered_at IS NULL`;

const monitoredSites = (tenantId) => db.many(`${SITE_SQL} WHERE s.tenant_id = $1 AND ${MONITORED} ORDER BY s.code`, [tenantId]);

// ─────────── Email ───────────

const fmtTime = (d) => new Intl.DateTimeFormat('en-IN', { timeZone: TIMEZONE, day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true }).format(new Date(d));
const fmtDuration = (ms) => {
  const mins = Math.max(0, Math.round(ms / 60000));
  const d = Math.floor(mins / 1440); const h = Math.floor((mins % 1440) / 60); const m = mins % 60;
  return [d && `${d} d`, (d || h) && `${h} h`, `${m} min`].filter(Boolean).join(' ');
};

const MEDIUM = { FIBER: 'Fiber', BROADBAND: 'Broadband', LEASED_LINE: 'Leased line', RF: 'RF / Microwave', '4G_5G': '4G / 5G' };
const MISSING = 'not on record';
/** "Name · phone · email", or a note saying where to add it */
const contactLine = (name, phone, email, whereToAdd) => {
  const parts = [name, phone, email].filter((x) => x && String(x).trim());
  return parts.length ? parts.join(' · ') : `${MISSING} — add it in ${whereToAdd}`;
};
const plain = (v) => (v ? String(v).split('/')[0].trim() : '');

const compose = (kind, site, { ip, downSince, now, method, reminderNo, ports }) => {
  const who = `${site.customer_name} / ${site.code} – ${site.site_name}`;
  const subject = kind === 'DOWN' ? `[ISP-Flow] LINK DOWN – ${who} (${ip})`
    : kind === 'REMINDER' ? `[ISP-Flow] STILL DOWN (${fmtDuration(now - downSince)}) – ${who} (${ip})`
      : `[ISP-Flow] LINK RECOVERED – ${who} (${ip})`;
  const intro = kind === 'DOWN' ? 'This is an automated alert: the following link is not reachable and did not come back within the grace period.'
    : kind === 'REMINDER' ? `Reminder ${reminderNo}: the following link is still not reachable.`
      : 'The following link is reachable again.';
  const wan = plain(site.wan_ip);
  const stat = plain(site.static_ip_block);
  const ipNote = [wan && wan !== ip && `WAN IP ${wan}`, stat && stat !== ip && `static IP ${stat}${site.static_ip_count ? `, ${site.static_ip_count} IPs` : ''}`,
    site.gateway_ip && `gateway ${plain(site.gateway_ip)}`].filter(Boolean).join(' · ');
  const link = [site.bandwidth_mbps && `${site.bandwidth_mbps} Mbps`, MEDIUM[site.medium] || site.medium, site.link_role === 'SECONDARY' ? 'Secondary (backup) link' : 'Primary link'].filter(Boolean).join(' · ');
  const down = kind !== 'RECOVERED';
  const text = [
    'Hello Team,',
    '',
    intro,
    '',
    '── LINK ──',
    `Client Name: ${site.customer_name}${site.client_site_ref ? ` (client's site ID ${site.client_site_ref})` : ''}`,
    `Site: ${site.code} – ${site.site_name}`,
    `Address: ${site.address || MISSING}`,
    `Link: ${link || '—'}`,
    `ISP Name: ${site.isp_name || '—'}`,
    `Circuit ID: ${site.circuit_id || '—'}`,
    `Monitored IP: ${ip}${ipNote ? ` (${ipNote})` : ''}`,
    '',
    '── STATUS ──',
    `Down Since: ${fmtTime(downSince)}`,
    down ? `Down For: ${fmtDuration(now - downSince)}` : `Back Up At: ${fmtTime(now)}`,
    down ? `Checked: ping${ports.length ? ` and TCP ports ${ports.join(', ')}` : ''} — no reply` : `Total Downtime: ${fmtDuration(now - downSince)}${method ? ` (reachable via ${method})` : ''}`,
    `ISP Docket: ${site.open_docket || (down ? 'not raised yet' : MISSING)}`,
    '',
    `── ISP – ${down ? 'RAISE THE COMPLAINT' : 'CLOSE THE COMPLAINT'} ──`,
    `${site.isp_name || 'ISP'}: ${contactLine(site.isp_contact_name, site.isp_contact_phone, site.isp_contact_email, 'ISPs & Vendors')}`,
    `Quote: circuit ${site.circuit_id || '—'}, IP ${wan || ip}`,
    '',
    '── CONTACT AT SITE ──',
    contactLine(site.site_contact_name, site.site_contact_phone, null, 'the site (Edit details)'),
    '',
    '── CLIENT CONTACT ──',
    `${site.customer_name}: ${contactLine(site.client_contact_name, site.client_contact_phone, site.client_contact_email, 'Clients & Orders')}`,
    '',
    '── OUR ENGINEER FOR THIS SITE ──',
    site.owner_name ? contactLine(site.owner_name, site.owner_phone, site.owner_email) : `${MISSING} — set a delivery owner on the site`,
    '',
    down ? 'What to do:' : 'Next:',
    ...(down ? [
      `1. Call ${site.isp_name || 'the ISP'} with the circuit ID and raise a complaint.`,
      '2. Enter the docket number on the fault (ISP-Flow → Link Alerts → # button).',
      '3. Check power / router at the site with the site contact; inform the client if the outage will be long.'
    ] : [
      'The fault logged automatically for this outage has been marked restored.',
      'Please confirm with the site, close the ISP complaint and add the cause on the fault if known.'
    ]),
    '',
    'Regards,',
    'SuperLink ISP CRM Automation'
  ].join('\n');
  return { subject, text };
};

/** Claim one email row. Returns it only if THIS call inserted it. c = transaction (or db) */
const claimMail = (c, { tenantId, incidentId, kind, seq = 0, recipients, subject, text }) => c.one(
  `INSERT INTO link_alert_mails (tenant_id, incident_id, kind, seq, recipients, subject, body) VALUES ($1,$2,$3,$4,$5,$6,$7)
   ON CONFLICT (incident_id, kind, seq) WHERE incident_id IS NOT NULL DO NOTHING
   RETURNING id, tenant_id, incident_id, kind, recipients, subject, body`,
  [tenantId, incidentId, kind, seq, recipients.join(', '), subject, text]);

const deliver = async (row, siteId) => {
  try {
    const r = await mailer.send({ to: row.recipients, subject: row.subject, text: row.body });
    await db.query(`UPDATE link_alert_mails SET status = 'SENT', attempts = attempts + 1, transport = $2, message_id = $3, last_error = NULL, sent_at = NOW(), updated_at = NOW() WHERE id = $1`,
      [row.id, r.transport, r.messageId || null]);
    return { ok: true, transport: r.transport };
  } catch (e) {
    const msg = String(e?.message || e).slice(0, 500);
    await db.query(`UPDATE link_alert_mails SET status = 'FAILED', attempts = attempts + 1, last_error = $2, updated_at = NOW() WHERE id = $1`, [row.id, msg]);
    logger.error(`Link monitor email ${row.id} failed: ${msg}`);
    await activity.log(null, { tenantId: row.tenant_id, entityType: 'SITE', entityId: siteId || null, action: 'LINK_ALERT_FAILED', message: `Link alert email failed to send: ${msg}`, meta: { mailId: row.id } });
    return { ok: false, error: msg };
  }
};

/** Retry failed emails (10 min × attempts back-off). DOWN / REMINDER emails for an outage that is already over are dropped. */
const retryFailed = async (tenantId) => {
  const rows = await db.many(
    `SELECT m.id, m.tenant_id, m.incident_id, m.kind, m.recipients, m.subject, m.body, li.site_id
       FROM link_alert_mails m LEFT JOIN link_incidents li ON li.id = m.incident_id
      WHERE m.tenant_id = $1 AND m.status = 'FAILED' AND m.attempts < $2
        AND m.updated_at <= NOW() - (INTERVAL '10 minutes' * m.attempts)
        AND NOT (m.kind IN ('DOWN','REMINDER') AND li.recovered_at IS NOT NULL)`, [tenantId, MAX_ATTEMPTS]);
  const out = [];
  for (const r of rows) out.push({ kind: r.kind, ...(await deliver(r, r.site_id)) });
  return out;
};

// ─────────── State machine ───────────

const openIncident = async (tenantId, site, { ip, downSince, now, recipients, ports }) => {
  const res = await db.tx(async (c) => {
    const inc = await c.one(
      `INSERT INTO link_incidents (tenant_id, site_id, target_ip, down_since, alerted_at) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (site_id) WHERE recovered_at IS NULL DO NOTHING RETURNING id`, [tenantId, site.id, ip, downSince, now]);
    if (!inc) return null;
    const fault = await c.one(
      `INSERT INTO site_faults (tenant_id, site_id, vendor_id, reported_at, description) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (site_id) WHERE restored_at IS NULL DO NOTHING RETURNING id`,
      [tenantId, site.id, site.vendor_id, downSince, `Auto-detected by Link Monitor: ${ip} not reachable (ping${ports.length ? ` + TCP ${ports.join(',')}` : ''})`]);
    if (fault) await c.query('UPDATE link_incidents SET fault_id = $2 WHERE id = $1', [inc.id, fault.id]);
    await activity.log(c, { tenantId, entityType: 'SITE', entityId: site.id, action: 'LINK_DOWN',
      message: `${site.code} link DOWN — ${ip} not reachable for ${fmtDuration(now - downSince)} (auto-detected)${fault ? '' : '; a fault was already open'}`, meta: { siteId: site.id, incidentId: inc.id } });
    const mail = recipients.length ? await claimMail(c, { tenantId, incidentId: inc.id, kind: 'DOWN', recipients, ...compose('DOWN', site, { ip, downSince, now, ports }) }) : null;
    return { incidentId: inc.id, faultId: fault?.id || null, mail };
  });
  if (res?.mail) res.delivery = await deliver(res.mail, site.id);
  return res;
};

const sendReminder = async (tenantId, site, { ip, now, recipients, ports }) => {
  const seq = Number(site.reminder_count) + 1;
  const downSince = new Date(site.incident_down_since);
  const res = await db.tx(async (c) => {
    const ok = await c.one('UPDATE link_incidents SET reminder_count = $2, last_reminder_at = $3 WHERE id = $1 AND reminder_count = $4 AND recovered_at IS NULL RETURNING id',
      [site.incident_id, seq, now, seq - 1]);
    if (!ok) return null;
    return { mail: await claimMail(c, { tenantId, incidentId: site.incident_id, kind: 'REMINDER', seq, recipients, ...compose('REMINDER', site, { ip, downSince, now, reminderNo: seq, ports }) }) };
  });
  if (res?.mail) res.delivery = await deliver(res.mail, site.id);
  return res;
};

const recover = async (tenantId, site, { ip, now, method, recipients }) => {
  const downSince = new Date(site.incident_down_since);
  const res = await db.tx(async (c) => {
    const inc = await c.one(
      `UPDATE link_incidents SET recovered_at = $2, duration_sec = GREATEST(0, EXTRACT(EPOCH FROM ($2::timestamptz - down_since)))::int
        WHERE id = $1 AND recovered_at IS NULL RETURNING id, fault_id`, [site.incident_id, now]);
    if (!inc) return null;
    // only the fault this monitor opened is closed — a fault someone logged by hand is left for them
    if (inc.fault_id) {
      await c.query(`UPDATE site_faults SET restored_at = GREATEST($2::timestamptz, reported_at), cause = 'Link reachable again (auto-detected by Link Monitor)' WHERE id = $1 AND restored_at IS NULL`,
        [inc.fault_id, now]);
    }
    await activity.log(c, { tenantId, entityType: 'SITE', entityId: site.id, action: 'LINK_UP',
      message: `${site.code} link restored after ${fmtDuration(now - downSince)} (auto-detected${method ? ` via ${method}` : ''})`, meta: { siteId: site.id, incidentId: inc.id } });
    const mail = recipients.length ? await claimMail(c, { tenantId, incidentId: inc.id, kind: 'RECOVERED', recipients, ...compose('RECOVERED', site, { ip, downSince, now, method, ports: [] }) }) : null;
    return { incidentId: inc.id, mail };
  });
  if (res?.mail) res.delivery = await deliver(res.mail, site.id);
  return res;
};

/** Apply one probe result to one site. degraded = mass-failure round: record state, but raise nothing new. */
const applyResult = async (tenantId, site, result, { now, settings, recipients, degraded, summary }) => {
  const ip = targetIp(site);
  const ports = parsePorts(site.monitor_ports || settings.monitor_default_ports);
  const who = { site: site.code, client: site.customer_name, ip };
  if (result.up) {
    await db.query(`UPDATE sites SET link_state = 'UP', link_checked_at = $2, link_last_up_at = $2, link_down_since = NULL, link_rtt_ms = $3, link_method = $4 WHERE id = $1`,
      [site.id, now, result.rttMs ?? null, result.method || null]);
    if (site.incident_id) {
      const r = await recover(tenantId, site, { ip, now, method: result.method, recipients });
      if (r) summary.recovered.push({ ...who, email: r.delivery ? (r.delivery.ok ? r.delivery.transport : `FAILED: ${r.delivery.error}`) : 'no recipient' });
    }
    return;
  }
  const row = await db.one(`UPDATE sites SET link_state = 'DOWN', link_checked_at = $2, link_down_since = COALESCE(link_down_since, $2), link_rtt_ms = NULL, link_method = $3
                             WHERE id = $1 RETURNING link_down_since`, [site.id, now, result.method || null]);
  const downSince = new Date(row.link_down_since);
  if (degraded) return;
  if (!site.incident_id) {
    if (now - downSince < settings.monitor_grace_minutes * 60000) { summary.down_in_grace.push(who); return; }
    const r = await openIncident(tenantId, site, { ip, downSince, now, recipients, ports });
    if (r) summary.opened.push({ ...who, down_since: downSince, email: r.delivery ? (r.delivery.ok ? r.delivery.transport : `FAILED: ${r.delivery.error}`) : 'no recipient' });
    return;
  }
  const repeatMs = Number(settings.monitor_repeat_hours) * 3600000;
  const last = new Date(site.last_reminder_at || site.alerted_at);
  if (repeatMs > 0 && now - last >= repeatMs) {
    const r = await sendReminder(tenantId, site, { ip, now, recipients, ports });
    if (r) summary.reminded.push({ ...who, email: r.delivery ? (r.delivery.ok ? r.delivery.transport : `FAILED: ${r.delivery.error}`) : 'no recipient' });
  }
};

const mapLimit = async (items, limit, fn) => {
  const out = new Array(items.length); let i = 0;
  const worker = async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k]); } };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
};

const probeSite = async (site, settings) => {
  const ip = targetIp(site);
  if (!ip) return { up: false, method: 'NO_IP' };
  try { return await probeImpl(ip, parsePorts(site.monitor_ports || settings.monitor_default_ports)); } catch (e) { return { up: false, error: e.message }; }
};

/** Last round per company, for the screen (kept in memory — no DB row every minute) */
const lastRounds = new Map();

const sendDegradedNote = async (tenantId, recipients, { checked, failed, now }) => {
  if (!recipients.length) return;
  const recent = await db.one(`SELECT 1 FROM link_alert_mails WHERE tenant_id = $1 AND kind = 'DEGRADED' AND created_at > $2::timestamptz - INTERVAL '1 hour'`, [tenantId, now]);
  if (recent) return;
  const subject = `[ISP-Flow] Link Monitor: ${failed} of ${checked} sites unreachable — check the server's connection`;
  const text = ['Hello Team,', '', `In the latest check ${failed} of ${checked} monitored sites did not answer at the same time (${fmtTime(now)}).`,
    'This usually means the ISP-Flow server itself has lost connectivity, so no individual LINK DOWN alerts are being raised until most sites answer again.',
    '', 'Please check the server / data-centre connection.', '', 'Regards,', 'SuperLink ISP CRM Automation'].join('\n');
  const row = await db.one(`INSERT INTO link_alert_mails (tenant_id, kind, recipients, subject, body, created_at) VALUES ($1,'DEGRADED',$2,$3,$4,$5) RETURNING id, tenant_id, incident_id, kind, recipients, subject, body`,
    [tenantId, recipients.join(', '), subject, text, now]);
  await deliver(row, null);
};

/** One monitoring round for one company. */
const runLinkMonitor = async (tenantId, { now = new Date(), trigger = 'SCHEDULER', userId = null } = {}) => {
  const settings = await getSettings(tenantId);
  const summary = { at: now, checked: 0, up: 0, down: 0, degraded: false, opened: [], recovered: [], reminded: [], down_in_grace: [], no_recipients: false };
  if (!settings.monitor_enabled) { summary.disabled = true; lastRounds.set(tenantId, summary); return summary; }

  // Sites that left monitoring (disconnected, monitor switched off, static IPs removed): close their incident quietly
  await db.query(
    `WITH closed AS (
       UPDATE link_incidents li SET recovered_at = $2, duration_sec = GREATEST(0, EXTRACT(EPOCH FROM ($2::timestamptz - li.down_since)))::int
         FROM sites s WHERE li.site_id = s.id AND li.tenant_id = $1 AND li.recovered_at IS NULL AND NOT (${MONITORED})
       RETURNING li.fault_id)
     UPDATE site_faults f SET restored_at = GREATEST($2::timestamptz, f.reported_at), cause = 'Monitoring stopped for this site (Link Monitor) — confirm the real restore time'
       FROM closed WHERE f.id = closed.fault_id AND f.restored_at IS NULL`, [tenantId, now]);
  await db.query(`UPDATE sites s SET link_state = 'UNKNOWN', link_down_since = NULL WHERE s.tenant_id = $1 AND s.link_state <> 'UNKNOWN' AND NOT (${MONITORED})`, [tenantId]);

  const sites = await monitoredSites(tenantId);
  const results = await mapLimit(sites, CONCURRENCY, (s) => probeSite(s, settings));
  summary.checked = sites.length;
  summary.down = results.filter((r) => !r.up).length;
  summary.up = summary.checked - summary.down;
  summary.degraded = summary.checked >= MASS_MIN_SITES && summary.down / summary.checked >= MASS_FAIL_RATIO;
  const recipients = await recipientsFor(tenantId, settings);
  summary.no_recipients = !recipients.length;

  for (let k = 0; k < sites.length; k++) {
    // one site's error never stops the others
    await applyResult(tenantId, sites[k], results[k], { now, settings, recipients, degraded: summary.degraded, summary })
      .catch((e) => logger.error(`Link monitor: site ${sites[k].code} failed: ${e.message}`));
  }
  if (summary.degraded) {
    const first = !lastRounds.get(tenantId)?.degraded;
    if (first) await activity.log(null, { tenantId, entityType: 'AI_AGENT', action: 'LINK_MONITOR_DEGRADED', message: `Link Monitor: ${summary.down} of ${summary.checked} sites unreachable at once — server connectivity suspected, alerts paused` });
    await sendDegradedNote(tenantId, recipients, { checked: summary.checked, failed: summary.down, now }).catch((e) => logger.error(`Link monitor degraded note failed: ${e.message}`));
  }
  summary.retried = await retryFailed(tenantId);

  // A run is logged only when something happened, so the run history is not filled with one row a minute
  if (summary.opened.length || summary.recovered.length || summary.reminded.length || trigger === 'MANUAL') {
    await db.query(`INSERT INTO agent_runs (tenant_id, agent, trigger, run_date, user_id, status, summary, finished_at) VALUES ($1,'LINK_MONITOR',$2,$3,$4,$5,$6,NOW())`,
      [tenantId, trigger, new Intl.DateTimeFormat('en-CA', { timeZone: TIMEZONE }).format(now), userId, summary.no_recipients && summary.opened.length ? 'FAILED' : 'SUCCESS',
        JSON.stringify(summary)]).catch((e) => logger.error(`Link monitor run log failed: ${e.message}`));
  }
  lastRounds.set(tenantId, summary);
  return summary;
};

/** "Check now" for one site: probes it and applies the result (no mass-failure guard for a single site) */
const checkSite = async (tenantId, siteId, { now = new Date() } = {}) => {
  const site = await db.one(`${SITE_SQL} WHERE s.tenant_id = $1 AND s.id = $2`, [tenantId, siteId]);
  if (!site) return null;
  const settings = await getSettings(tenantId);
  const ip = targetIp(site);
  if (!ip) return { site: site.code, ip: null, up: false, error: 'No valid IPv4 address to check — enter the static IP on the site (Edit details)' };
  const result = await probeSite(site, settings);
  const monitored = await db.one(`SELECT 1 FROM sites s WHERE s.id = $1 AND ${MONITORED}`, [siteId]);
  if (monitored && settings.monitor_enabled) {
    const summary = { opened: [], recovered: [], reminded: [], down_in_grace: [] };
    await applyResult(tenantId, site, result, { now, settings, recipients: await recipientsFor(tenantId, settings), degraded: false, summary });
  }
  return { site: site.code, ip, monitored: Boolean(monitored), ...result };
};

/** Everything the Link Monitor screen shows */
const overview = async (tenantId) => {
  const settings = await getSettings(tenantId);
  const sites = await db.many(
    `${SITE_SQL} WHERE s.tenant_id = $1 AND s.status = 'LIVE' AND COALESCE(s.static_ip_count, 0) > 0 ORDER BY (s.link_state = 'DOWN') DESC, s.code`, [tenantId]);
  const incidents = await db.many(
    `SELECT li.id, li.site_id, li.target_ip, li.down_since, li.alerted_at, li.reminder_count, li.recovered_at, li.duration_sec, li.fault_id,
            s.code AS site_code, s.site_name, c.name AS customer_name,
            (SELECT COUNT(*) FROM link_alert_mails m WHERE m.incident_id = li.id AND m.status = 'SENT')::int AS emails_sent,
            (SELECT COUNT(*) FROM link_alert_mails m WHERE m.incident_id = li.id AND m.status = 'FAILED')::int AS emails_failed
       FROM link_incidents li JOIN sites s ON s.id = li.site_id JOIN customers c ON c.id = s.customer_id
      WHERE li.tenant_id = $1 ORDER BY li.recovered_at IS NULL DESC, li.down_since DESC LIMIT 100`, [tenantId]);
  return {
    enabled: settings.monitor_enabled,
    grace_minutes: settings.monitor_grace_minutes,
    interval_seconds: settings.monitor_interval_seconds,
    repeat_hours: settings.monitor_repeat_hours,
    default_ports: settings.monitor_default_ports,
    recipients: await recipientsFor(tenantId, settings),
    smtp_configured: mailer.smtpConfigured(),
    scheduler_running: Boolean(timer),
    last_round: lastRounds.get(tenantId) || null,
    sites: sites.map((s) => ({
      id: s.id, code: s.code, site_name: s.site_name, customer_name: s.customer_name, isp_name: s.isp_name, circuit_id: s.circuit_id,
      wan_ip: s.wan_ip, static_ip_block: s.static_ip_block, monitor_ports: s.monitor_ports, monitor_enabled: s.monitor_enabled,
      target_ip: targetIp(s), target_source: targetSource(s), monitored: s.monitor_enabled && Boolean(targetIp(s)),
      link_state: s.link_state, link_down_since: s.link_down_since, link_checked_at: s.link_checked_at, link_last_up_at: s.link_last_up_at,
      link_rtt_ms: s.link_rtt_ms === null ? null : Number(s.link_rtt_ms), link_method: s.link_method, incident_id: s.incident_id, alerted_at: s.alerted_at
    })),
    incidents
  };
};

const incidentMails = (tenantId, incidentId) => db.many(
  `SELECT id, kind, seq, recipients, subject, body, status, transport, attempts, last_error, sent_at, created_at
     FROM link_alert_mails WHERE tenant_id = $1 AND incident_id = $2 ORDER BY created_at`, [tenantId, incidentId]);

const sendTestEmail = async (tenantId, userName) => {
  const recipients = await recipientsFor(tenantId, await getSettings(tenantId));
  if (!recipients.length) return { ok: false, error: 'No alert recipient configured' };
  const subject = '[ISP-Flow] Link Monitor test email';
  const text = ['Hello Team,', '', `This is a test email from the ISP-Flow Link Monitor, sent by ${userName || 'an admin'} at ${fmtTime(new Date())}.`,
    'LINK DOWN / RECOVERED alerts for your live sites will arrive at this address.', '', 'Regards,', 'SuperLink ISP CRM Automation'].join('\n');
  const row = await db.one(`INSERT INTO link_alert_mails (tenant_id, kind, recipients, subject, body) VALUES ($1,'TEST',$2,$3,$4) RETURNING id, tenant_id, incident_id, kind, recipients, subject, body`,
    [tenantId, recipients.join(', '), subject, text]);
  const r = await deliver(row, null);
  return r.ok ? { ok: true, recipients, transport: r.transport } : { ok: false, error: r.error };
};

// ─────────── Scheduler ───────────

let timer = null;
let busy = false;
const lastRunAt = new Map();

const tick = async () => {
  if (busy) return; busy = true;
  try {
    const tenants = await db.many("SELECT id FROM tenants WHERE status = 'ACTIVE'");
    for (const t of tenants) {
      try {
        const s = await getSettings(t.id);
        if (!s.monitor_enabled) continue;
        if (Date.now() - (lastRunAt.get(t.id) || 0) < s.monitor_interval_seconds * 1000 - 2000) continue;
        lastRunAt.set(t.id, Date.now());
        const r = await runLinkMonitor(t.id);
        if (r.opened.length || r.recovered.length) logger.info(`Link monitor tenant ${t.id}: ${r.opened.length} down, ${r.recovered.length} recovered`);
      } catch (e) { logger.error(`Link monitor failed for tenant ${t.id}: ${e.message}`); }
    }
  } catch (e) {
    logger.error(`Link monitor tick failed: ${e.message}`);
  } finally { busy = false; }
};

const startLinkMonitor = () => {
  const seconds = Number(process.env.LINK_MONITOR_SECONDS ?? 30);
  if (!(seconds > 0)) return null;
  setTimeout(tick, 15000);
  timer = setInterval(tick, seconds * 1000);
  return timer;
};

module.exports = { targetSource, runLinkMonitor, checkSite, overview, incidentMails, sendTestEmail, retryFailed, startLinkMonitor, tick, setProbe, realProbe, targetIp, parsePorts, compose, getSettings, recipientsFor };
