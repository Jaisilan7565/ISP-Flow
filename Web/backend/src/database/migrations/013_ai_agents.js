/**
 * 013: AI automation agents (additive only — no existing table or column is changed).
 *   agent_settings    — per company: who receives payment alerts, on/off switches
 *   payment_reminders — one row per alert email (D-2 / due today / overdue / manual), with delivery status,
 *                       attempts and errors. A partial unique index allows only ONE active alert of a type
 *                       per invoice + due date, so the daily job can never send duplicates. An admin "reset"
 *                       retires the row (is_active = false) so the alert can be sent again.
 *   agent_runs        — every agent run (scheduled or manual) with its summary, for the activity screen
 */
module.exports = {
  up: async ({ context: { queryInterface: q, transaction } }) => {
    await q.sequelize.query(`
      CREATE TABLE IF NOT EXISTS agent_settings (
        tenant_id UUID PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
        reminder_emails TEXT NOT NULL DEFAULT '',
        reminders_enabled BOOLEAN NOT NULL DEFAULT TRUE,
        overdue_alerts_enabled BOOLEAN NOT NULL DEFAULT TRUE,
        reminder_days_before INT NOT NULL DEFAULT 2 CHECK (reminder_days_before BETWEEN 1 AND 30),
        updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS payment_reminders (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        invoice_id UUID NOT NULL REFERENCES invoices(id),
        reminder_type VARCHAR(16) NOT NULL CHECK (reminder_type IN ('D_MINUS','DUE_TODAY','OVERDUE','MANUAL')),
        due_date DATE NOT NULL,
        recipients TEXT NOT NULL,
        subject TEXT NOT NULL,
        body TEXT NOT NULL,
        status VARCHAR(16) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','SENT','FAILED','SKIPPED')),
        transport VARCHAR(16),
        attempts INT NOT NULL DEFAULT 0,
        last_error TEXT,
        message_id TEXT,
        triggered_by VARCHAR(16) NOT NULL DEFAULT 'SCHEDULER' CHECK (triggered_by IN ('SCHEDULER','MANUAL','ASSISTANT')),
        created_by UUID REFERENCES users(id) ON DELETE SET NULL,
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        reset_by UUID REFERENCES users(id) ON DELETE SET NULL,
        reset_at TIMESTAMPTZ,
        sent_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_reminder_once
        ON payment_reminders(invoice_id, reminder_type, due_date) WHERE is_active AND reminder_type <> 'MANUAL';
      CREATE INDEX IF NOT EXISTS idx_payment_reminders_tenant ON payment_reminders(tenant_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_payment_reminders_retry ON payment_reminders(status, attempts) WHERE status = 'FAILED';

      CREATE TABLE IF NOT EXISTS agent_runs (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        agent VARCHAR(32) NOT NULL CHECK (agent IN ('INVOICE_TRACKING','PAYMENT_DUE_ALERTS','PAYMENT_RECORDS','ASSISTANT')),
        trigger VARCHAR(16) NOT NULL CHECK (trigger IN ('SCHEDULER','MANUAL','CHAT')),
        run_date DATE NOT NULL,
        status VARCHAR(16) NOT NULL DEFAULT 'RUNNING' CHECK (status IN ('RUNNING','SUCCESS','FAILED')),
        summary JSONB,
        error TEXT,
        user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        finished_at TIMESTAMPTZ
      );
      CREATE INDEX IF NOT EXISTS idx_agent_runs_tenant ON agent_runs(tenant_id, started_at DESC);
      CREATE INDEX IF NOT EXISTS idx_agent_runs_daily ON agent_runs(tenant_id, agent, run_date, status);
    `, { transaction });
  },
  down: async ({ context: { queryInterface: q, transaction } }) => {
    await q.sequelize.query('DROP TABLE IF EXISTS agent_runs; DROP TABLE IF EXISTS payment_reminders; DROP TABLE IF EXISTS agent_settings;', { transaction });
  }
};
