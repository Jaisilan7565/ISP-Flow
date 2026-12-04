/**
 * 015: Link Monitor agent (additive).
 *   sites            — per-site monitor switch / target override / ports, and the last probe result (link_state …).
 *   agent_settings   — monitor on/off, its own recipient list, grace period, check interval, repeat reminder, default ports.
 *   link_incidents   — one row per outage that lasted past the grace period. A partial unique index allows only ONE open
 *                      incident per site, so two overlapping checks cannot both alert.
 *   link_alert_mails — every email sent for an incident (DOWN, REMINDER n, RECOVERED). UNIQUE (incident_id, kind, seq)
 *                      means each email is claimed — and sent — once.
 */
module.exports = {
  up: async ({ context: { queryInterface: q, transaction } }) => {
    await q.sequelize.query(`
      ALTER TABLE sites
        ADD COLUMN IF NOT EXISTS monitor_enabled BOOLEAN NOT NULL DEFAULT TRUE,
        ADD COLUMN IF NOT EXISTS monitor_ip VARCHAR(64),
        ADD COLUMN IF NOT EXISTS monitor_ports VARCHAR(64),
        ADD COLUMN IF NOT EXISTS link_state VARCHAR(12) NOT NULL DEFAULT 'UNKNOWN' CHECK (link_state IN ('UP','DOWN','UNKNOWN')),
        ADD COLUMN IF NOT EXISTS link_checked_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS link_last_up_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS link_down_since TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS link_rtt_ms NUMERIC(10,2),
        ADD COLUMN IF NOT EXISTS link_method VARCHAR(16);

      ALTER TABLE agent_settings
        ADD COLUMN IF NOT EXISTS monitor_enabled BOOLEAN NOT NULL DEFAULT TRUE,
        ADD COLUMN IF NOT EXISTS monitor_emails TEXT NOT NULL DEFAULT '',
        ADD COLUMN IF NOT EXISTS monitor_grace_minutes INT NOT NULL DEFAULT 15 CHECK (monitor_grace_minutes BETWEEN 1 AND 240),
        ADD COLUMN IF NOT EXISTS monitor_interval_seconds INT NOT NULL DEFAULT 60 CHECK (monitor_interval_seconds BETWEEN 30 AND 900),
        ADD COLUMN IF NOT EXISTS monitor_repeat_hours INT NOT NULL DEFAULT 4 CHECK (monitor_repeat_hours BETWEEN 0 AND 48),
        ADD COLUMN IF NOT EXISTS monitor_default_ports VARCHAR(64) NOT NULL DEFAULT '80,443,8291,22';

      ALTER TABLE agent_runs DROP CONSTRAINT IF EXISTS agent_runs_agent_check;
      ALTER TABLE agent_runs ADD CONSTRAINT agent_runs_agent_check
        CHECK (agent IN ('INVOICE_TRACKING','PAYMENT_DUE_ALERTS','PAYMENT_RECORDS','ASSISTANT','INVOICE_SEND_ALERTS','LINK_MONITOR'));

      CREATE TABLE IF NOT EXISTS link_incidents (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        site_id UUID NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
        target_ip VARCHAR(64) NOT NULL,
        down_since TIMESTAMPTZ NOT NULL,
        alerted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        last_reminder_at TIMESTAMPTZ,
        reminder_count INT NOT NULL DEFAULT 0,
        recovered_at TIMESTAMPTZ,
        duration_sec INT,
        fault_id UUID REFERENCES site_faults(id) ON DELETE SET NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_link_incident_open ON link_incidents(site_id) WHERE recovered_at IS NULL;
      CREATE INDEX IF NOT EXISTS idx_link_incidents_tenant ON link_incidents(tenant_id, down_since DESC);

      CREATE TABLE IF NOT EXISTS link_alert_mails (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        incident_id UUID REFERENCES link_incidents(id) ON DELETE CASCADE,
        kind VARCHAR(16) NOT NULL CHECK (kind IN ('DOWN','REMINDER','RECOVERED','DEGRADED','TEST')),
        seq INT NOT NULL DEFAULT 0,
        recipients TEXT NOT NULL,
        subject TEXT NOT NULL,
        body TEXT NOT NULL,
        status VARCHAR(16) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','SENT','FAILED')),
        transport VARCHAR(16),
        attempts INT NOT NULL DEFAULT 0,
        last_error TEXT,
        message_id TEXT,
        sent_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_link_alert_once ON link_alert_mails(incident_id, kind, seq) WHERE incident_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_link_alert_mails_tenant ON link_alert_mails(tenant_id, created_at DESC);
    `, { transaction });
  },
  down: async ({ context: { queryInterface: q, transaction } }) => {
    await q.sequelize.query(`
      DROP TABLE IF EXISTS link_alert_mails; DROP TABLE IF EXISTS link_incidents;
      ALTER TABLE agent_settings DROP COLUMN IF EXISTS monitor_enabled, DROP COLUMN IF EXISTS monitor_emails, DROP COLUMN IF EXISTS monitor_grace_minutes,
        DROP COLUMN IF EXISTS monitor_interval_seconds, DROP COLUMN IF EXISTS monitor_repeat_hours, DROP COLUMN IF EXISTS monitor_default_ports;
      ALTER TABLE sites DROP COLUMN IF EXISTS monitor_enabled, DROP COLUMN IF EXISTS monitor_ip, DROP COLUMN IF EXISTS monitor_ports, DROP COLUMN IF EXISTS link_state,
        DROP COLUMN IF EXISTS link_checked_at, DROP COLUMN IF EXISTS link_last_up_at, DROP COLUMN IF EXISTS link_down_since, DROP COLUMN IF EXISTS link_rtt_ms, DROP COLUMN IF EXISTS link_method;
      ALTER TABLE agent_runs DROP CONSTRAINT IF EXISTS agent_runs_agent_check;
      ALTER TABLE agent_runs ADD CONSTRAINT agent_runs_agent_check CHECK (agent IN ('INVOICE_TRACKING','PAYMENT_DUE_ALERTS','PAYMENT_RECORDS','ASSISTANT','INVOICE_SEND_ALERTS'));
    `, { transaction });
  }
};
