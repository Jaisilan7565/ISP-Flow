/**
 * 017: ISP Invoice Alert agent (additive — adds 2 tables and 3 settings columns, allows one more agent name).
 *   isp_invoice_alerts — one row per site renewal (site + cycle): OPEN until the ISP's bill covering the renewal is
 *                        recorded in the CRM (ISPs & Vendors → Record an ISP bill), someone clicks "Mark received"
 *                        (optionally with the ISP's invoice number / amount / date), or the site is disconnected.
 *   isp_invoice_mails  — every email sent for an alert (1st, 2nd, …). UNIQUE (alert_id, send_on) means at most one
 *                        email per alert per day, even if two runs overlap.
 */
module.exports = {
  up: async ({ context: { queryInterface: q, transaction } }) => {
    await q.sequelize.query(`
      ALTER TABLE agent_settings
        ADD COLUMN IF NOT EXISTS isp_invoice_enabled BOOLEAN NOT NULL DEFAULT TRUE,
        ADD COLUMN IF NOT EXISTS isp_invoice_days_before INT NOT NULL DEFAULT 3 CHECK (isp_invoice_days_before BETWEEN 0 AND 30),
        ADD COLUMN IF NOT EXISTS isp_invoice_repeat_days INT NOT NULL DEFAULT 3 CHECK (isp_invoice_repeat_days BETWEEN 1 AND 15);

      ALTER TABLE agent_runs DROP CONSTRAINT IF EXISTS agent_runs_agent_check;
      ALTER TABLE agent_runs ADD CONSTRAINT agent_runs_agent_check
        CHECK (agent IN ('INVOICE_TRACKING','PAYMENT_DUE_ALERTS','PAYMENT_RECORDS','ASSISTANT','INVOICE_SEND_ALERTS','LINK_MONITOR','ISP_INVOICE_ALERTS'));

      CREATE TABLE IF NOT EXISTS isp_invoice_alerts (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        site_id UUID NOT NULL REFERENCES sites(id),
        vendor_id UUID REFERENCES vendors(id),
        cycle_no INT NOT NULL,
        renewal_date DATE NOT NULL,
        expected_amount NUMERIC(14,2),
        status VARCHAR(16) NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','RECEIVED','CLOSED')),
        emails_sent INT NOT NULL DEFAULT 0,
        last_sent_on DATE,
        next_send_on DATE NOT NULL,
        isp_invoice_number VARCHAR(64),
        isp_invoice_amount NUMERIC(14,2),
        isp_invoice_date DATE,
        done_via VARCHAR(24) CHECK (done_via IN ('ISP_BILL_RECORDED','MARKED_RECEIVED','SITE_DISCONNECTED')),
        vendor_bill_id UUID REFERENCES vendor_bills(id) ON DELETE SET NULL,
        done_by UUID REFERENCES users(id) ON DELETE SET NULL,
        done_at TIMESTAMPTZ,
        done_note TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (site_id, cycle_no)
      );
      CREATE INDEX IF NOT EXISTS idx_isp_invoice_alerts_open ON isp_invoice_alerts(tenant_id, status, next_send_on);

      CREATE TABLE IF NOT EXISTS isp_invoice_mails (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        alert_id UUID NOT NULL REFERENCES isp_invoice_alerts(id) ON DELETE CASCADE,
        send_no INT NOT NULL,
        send_on DATE NOT NULL,
        recipients TEXT NOT NULL,
        subject TEXT NOT NULL,
        body TEXT NOT NULL,
        status VARCHAR(16) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','SENT','FAILED')),
        transport VARCHAR(16),
        attempts INT NOT NULL DEFAULT 0,
        last_error TEXT,
        message_id TEXT,
        triggered_by VARCHAR(16) NOT NULL DEFAULT 'SCHEDULER' CHECK (triggered_by IN ('SCHEDULER','MANUAL')),
        sent_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (alert_id, send_on)
      );
      CREATE INDEX IF NOT EXISTS idx_isp_invoice_mails_tenant ON isp_invoice_mails(tenant_id, created_at DESC);
    `, { transaction });
  },
  down: async ({ context: { queryInterface: q, transaction } }) => {
    await q.sequelize.query(`
      DROP TABLE IF EXISTS isp_invoice_mails; DROP TABLE IF EXISTS isp_invoice_alerts;
      ALTER TABLE agent_settings DROP COLUMN IF EXISTS isp_invoice_enabled, DROP COLUMN IF EXISTS isp_invoice_days_before, DROP COLUMN IF EXISTS isp_invoice_repeat_days;
      ALTER TABLE agent_runs DROP CONSTRAINT IF EXISTS agent_runs_agent_check;
      ALTER TABLE agent_runs ADD CONSTRAINT agent_runs_agent_check
        CHECK (agent IN ('INVOICE_TRACKING','PAYMENT_DUE_ALERTS','PAYMENT_RECORDS','ASSISTANT','INVOICE_SEND_ALERTS','LINK_MONITOR'));
    `, { transaction });
  }
};
