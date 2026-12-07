import React, { useEffect, useRef, useState } from 'react';
import { useSelector } from 'react-redux';
import { motion } from 'framer-motion';
import { Send, Play, RotateCcw, Receipt, BellRing, Wallet, Sparkles, Loader2, AlertTriangle, CheckCircle2, FileClock, FileInput, Activity, RefreshCw, Pencil, Mail } from 'lucide-react';
import { page, rise, list } from '../../utils/motion';
import { Button, Card, CardTitle, Status, StatusBadge } from '../../components/common/ui';
import PageHeader from '../../components/common/PageHeader';
import PillTabs from '../../components/common/PillTabs';
import { Modal, Field, inputClass } from '../../components/common/Overlay';
import { Table, Loading, ErrorBox, KV, Section, NextStep } from '../../components/common/kit';
import { useApi, useAction } from '../../api/hooks';
import { api, post, put } from '../../api/client';
import { hasPerm } from '../../store/slices/authSlice';
import { formatCurrency, formatDate, formatDateTime } from '../../utils/formatters';

const AGENTS = {
  INVOICE_TRACKING: { label: 'Invoice Tracking Agent', icon: Receipt, blurb: 'Tracks every bill: pending, part paid, overdue, paid. Daily invoice summary.' },
  PAYMENT_DUE_ALERTS: { label: 'Payment Due Alert Agent', icon: BellRing, blurb: 'Checks due dates every day at 7 AM IST and emails the team 2 days before, on the due day and when overdue.' },
  PAYMENT_RECORDS: { label: 'Payment Record Agent', icon: Wallet, blurb: 'Matches payments received with bills, tracks payments to ISPs, flags possible duplicates.' },
  INVOICE_SEND_ALERTS: { label: 'Invoice Send Alert Agent', icon: FileClock, blurb: 'Emails the team 7 days before each site renewal to send the invoice to the client, and again every 3 days until it is marked done.' },
  ISP_INVOICE_ALERTS: { label: 'ISP Invoice Alert Agent', icon: FileInput, blurb: 'Emails the team 3 days before each site renewal to check the renewal invoice from the ISP has arrived, and again every 3 days until the ISP bill is recorded or marked received.' },
  LINK_MONITOR: { label: 'Link Monitor Agent', icon: Activity, blurb: 'Pings every live static-IP site every minute. Emails the team when a link stays down past the grace period (15 min) and when it is back.' }
};

const TRACK_TONE = { NOT_SUBMITTED: 'warn', PENDING_PAYMENT: 'info', PARTIALLY_PAID: 'warn', OVERDUE: 'bad', PAID: 'good', CANCELLED: 'off' };
const TRACK_LABEL = { NOT_SUBMITTED: 'Not submitted', PENDING_PAYMENT: 'Awaiting payment', PARTIALLY_PAID: 'Part paid', OVERDUE: 'Overdue', PAID: 'Paid', CANCELLED: 'Cancelled' };
const TYPE_LABEL = { D_MINUS: 'Due soon (D-2)', DUE_TODAY: 'Due today', OVERDUE: 'Overdue', MANUAL: 'Manual' };
const TrackBadge = ({ s }) => <StatusBadge tone={TRACK_TONE[s] || 'off'}>{TRACK_LABEL[s] || s}</StatusBadge>;
const dueText = (d) => (d === null || d === undefined ? '—' : d > 0 ? `in ${d} day${d === 1 ? '' : 's'}` : d === 0 ? 'today' : `${-d} day${d === -1 ? '' : 's'} late`);

const Stat = ({ label, value, hint, tone }) => (
  <Card className="!p-4">
    <p className="text-[12px] font-medium text-muted">{label}</p>
    <p className={`mt-1 text-2xl font-semibold tracking-tight ${tone === 'bad' ? 'text-[#C0283C]' : 'text-ink'}`}>{value}</p>
    {hint && <p className="mt-0.5 text-[12px] text-subtle">{hint}</p>}
  </Card>
);

// ─────────────────────────── Overview ───────────────────────────

const Overview = ({ ov, onOpenEmail }) => {
  const s = ov.invoice_summary;
  const runs = Object.fromEntries((ov.last_runs || []).map((r) => [r.agent, r]));
  return (
    <motion.div variants={list} className="space-y-4">
      {(!ov.email.recipients.length || !ov.email.smtp_configured || !ov.assistant_configured) && (
        <NextStep tone="warn">
          {!ov.email.recipients.length && <>No alert email set — add one under <b>Settings</b>. </>}
          {!ov.email.smtp_configured && <>Email server (SMTP) not configured: alert emails are saved to the server outbox instead of being sent. </>}
          {!ov.assistant_configured && <>AI chat needs an AI key on the server (GEMINI_API_KEY or ANTHROPIC_API_KEY). Alerts, summaries and reports work without it.</>}
        </NextStep>
      )}
      <motion.div variants={list} className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Outstanding (submitted bills)" value={formatCurrency(s.total_outstanding_submitted)} hint={`${s.customers_with_unpaid.length} customer(s) with unpaid bills`} />
        <Stat label="Overdue" value={formatCurrency(s.total_overdue)} hint={`${ov.upcoming.overdue.length} bill(s) past due`} tone={s.total_overdue > 0 ? 'bad' : undefined} />
        <Stat label="Due in next 7 days" value={formatCurrency(ov.upcoming.upcoming.reduce((a, b) => a + b.outstanding, 0))} hint={`${ov.upcoming.upcoming.length} bill(s)`} />
        <Stat label="Alert emails" value={ov.reminders.sent} hint={`${ov.reminders.sent_today} today · ${ov.reminders.failed} failed`} tone={ov.reminders.failed ? 'bad' : undefined} />
      </motion.div>

      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {Object.entries(AGENTS).map(([key, a]) => {
          const r = runs[key]; const Icon = a.icon;
          return (
            <Card key={key}>
              <div className="flex items-start gap-3">
                <div className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-brand-800 text-white"><Icon className="h-5 w-5" /></div>
                <div className="min-w-0">
                  <CardTitle className="!text-[15px] !font-semibold">{a.label}</CardTitle>
                  <p className="mt-1 text-[12.5px] leading-relaxed text-muted">{a.blurb}</p>
                </div>
              </div>
              <div className="mt-4 flex items-center justify-between text-[12px]">
                <span className="text-subtle">{r ? `Last run ${formatDateTime(r.finished_at || r.started_at)} · ${r.trigger === 'SCHEDULER' ? 'scheduled' : 'manual'}` : 'Not run yet'}</span>
                {r && <StatusBadge tone={r.status === 'SUCCESS' ? 'good' : r.status === 'FAILED' ? 'bad' : 'info'}>{r.status === 'SUCCESS' ? 'OK' : r.status}</StatusBadge>}
              </div>
              {r?.error && <p className="mt-2 text-[12px] text-[#C0283C]">{r.error}</p>}
            </Card>
          );
        })}
      </div>

      <Card>
        <CardTitle>Renewal invoices to send to clients</CardTitle>
        <p className="mt-1 text-[12.5px] text-muted">Open alerts: the team is emailed again every few days until the bill submission is recorded or someone clicks Mark done (Invoice send alerts tab).</p>
        <div className="mt-3">
          <Table rowKey="id" empty="No renewal invoices waiting to be sent" rows={ov.invoice_alerts_open || []} columns={[
            { key: 'client_name', label: 'Client', render: (r) => <span className="font-medium text-ink">{r.client_name}</span> },
            { key: 'site_code', label: 'Site', render: (r) => <span>{r.site_code}<span className="block text-[11px] text-subtle">{r.site_name}</span></span> },
            { key: 'renewal_date', label: 'Renewal', render: (r) => <span>{formatDate(r.renewal_date)} <span className={`text-[12px] ${r.days_to_renewal < 0 ? 'text-[#C0283C]' : 'text-subtle'}`}>({dueText(r.days_to_renewal)})</span></span> },
            { key: 'emails_sent', label: 'Emails sent' },
            { key: 'next_send_on', label: 'Next email', render: (r) => formatDate(r.next_send_on) }
          ]} />
        </div>
      </Card>

      <Card>
        <CardTitle>Renewal invoices expected from ISPs</CardTitle>
        <p className="mt-1 text-[12.5px] text-muted">Open alerts: the team is emailed again every few days until the ISP bill is recorded or someone clicks Mark received (ISP invoice alerts tab).</p>
        <div className="mt-3">
          <Table rowKey="id" empty="No ISP renewal invoices waiting" rows={ov.isp_invoice_alerts_open || []} columns={[
            { key: 'isp_name', label: 'ISP', render: (r) => <span className="font-medium text-ink">{r.isp_name || '—'}</span> },
            { key: 'site_code', label: 'Site', render: (r) => <span>{r.site_code}<span className="block text-[11px] text-subtle">{r.client_name}</span></span> },
            { key: 'renewal_date', label: 'Renewal', render: (r) => <span>{formatDate(r.renewal_date)} <span className={`text-[12px] ${r.days_to_renewal < 0 ? 'text-[#C0283C]' : 'text-subtle'}`}>({dueText(r.days_to_renewal)})</span></span> },
            { key: 'expected_amount', label: 'Expected', className: 'text-right', render: (r) => formatCurrency(r.expected_amount) },
            { key: 'isp_pay_by', label: 'Pay ISP by', render: (r) => formatDate(r.isp_pay_by) },
            { key: 'emails_sent', label: 'Emails sent' }
          ]} />
        </div>
      </Card>

      <Card>
        <CardTitle>Upcoming & overdue payments</CardTitle>
        <p className="mt-1 text-[12.5px] text-muted">Submitted bills with money still due. Paid bills and bills not yet submitted are never reminded.</p>
        <div className="mt-3">
          <Table rowKey="id" empty="Nothing due in the next 7 days" rows={[...ov.upcoming.overdue, ...ov.upcoming.upcoming]} columns={[
            { key: 'invoice_number', label: 'Invoice', render: (r) => <span className="font-medium text-ink">{r.invoice_number}</span> },
            { key: 'customer_name', label: 'Customer' },
            { key: 'isp_name', label: 'ISP' },
            { key: 'outstanding', label: 'Outstanding', className: 'text-right', render: (r) => formatCurrency(r.outstanding) },
            { key: 'due_date', label: 'Due', render: (r) => <span>{formatDate(r.due_date)} <span className={`text-[12px] ${r.days_to_due < 0 ? 'text-[#C0283C]' : 'text-subtle'}`}>({dueText(r.days_to_due)})</span></span> },
            { key: 'tracking_status', label: 'Status', render: (r) => <TrackBadge s={r.tracking_status} /> }
          ]} />
        </div>
      </Card>

      <Card>
        <CardTitle>Outstanding by customer</CardTitle>
        <div className="mt-3">
          <Table rowKey="customer_name" empty="No outstanding balances" rows={ov.balances.customers} columns={[
            { key: 'customer_name', label: 'Customer', render: (r) => <span className="font-medium text-ink">{r.customer_name}</span> },
            { key: 'open_invoices', label: 'Open bills' },
            { key: 'outstanding', label: 'Outstanding', className: 'text-right', render: (r) => formatCurrency(r.outstanding) },
            { key: 'overdue_amount', label: 'Overdue', className: 'text-right', render: (r) => <span className={r.overdue_amount ? 'text-[#C0283C]' : ''}>{formatCurrency(r.overdue_amount)}</span> },
            { key: 'oldest_due_date', label: 'Oldest due', render: (r) => formatDate(r.oldest_due_date) }
          ]} />
        </div>
      </Card>
      <RecentAlerts onOpen={onOpenEmail} limit={5} />
    </motion.div>
  );
};

// ─────────────────────────── AI Assistant ───────────────────────────

/** Tiny markdown renderer for the assistant's replies: tables, **bold**, bullet lists, paragraphs */
const inline = (t) => t.replace(/`([^`]+)`/g, '$1').replace(/(^|\s)\*([^*\s][^*]*)\*(?=\s|$|[.,;:])/g, '$1$2').split(/(\*\*[^*]+\*\*)/g).map((p, i) => (p.startsWith('**') && p.endsWith('**') ? <b key={i}>{p.slice(2, -2)}</b> : <React.Fragment key={i}>{p}</React.Fragment>));
const Markdown = ({ text }) => {
  const lines = text.split('\n'); const out = []; let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (/^\s*\|/.test(l)) {
      const rows = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) { rows.push(lines[i]); i += 1; }
      const cells = rows.filter((r) => !/^\s*\|[\s:|-]+\|\s*$/.test(r)).map((r) => r.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim()));
      out.push(
        <div key={`t${i}`} className="my-2 overflow-x-auto rounded-xl border border-line">
          <table className="w-full text-left text-[12.5px]">
            <thead><tr className="bg-brand-50/70">{cells[0].map((c, j) => <th key={j} className="px-3 py-2 font-semibold text-ink">{inline(c)}</th>)}</tr></thead>
            <tbody>{cells.slice(1).map((r, k) => <tr key={k} className="border-t border-line/70">{r.map((c, j) => <td key={j} className="px-3 py-1.5 text-ink-2">{inline(c)}</td>)}</tr>)}</tbody>
          </table>
        </div>
      );
      continue;
    }
    if (/^\s*[-*•]\s+/.test(l)) {
      const items = [];
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) { items.push(lines[i].replace(/^\s*[-*•]\s+/, '')); i += 1; }
      out.push(<ul key={`u${i}`} className="my-1.5 list-disc space-y-0.5 pl-5">{items.map((t, k) => <li key={k}>{inline(t)}</li>)}</ul>);
      continue;
    }
    if (/^\s*(-{3,}|\*{3,})\s*$/.test(l)) { out.push(<hr key={i} className="my-2 border-line" />); i += 1; continue; }
    if (/^#{1,4}\s/.test(l)) out.push(<p key={i} className="mt-2 font-semibold text-ink">{inline(l.replace(/^#+\s/, ''))}</p>);
    else if (l.trim()) out.push(<p key={i} className="my-1">{inline(l)}</p>);
    i += 1;
  }
  return <div className="text-[13.5px] leading-relaxed text-ink-2">{out}</div>;
};

const SUGGESTIONS = [
  'Show all pending invoices', 'Show overdue invoices', 'Which customers have unpaid invoices?', "Show this month's invoice summary",
  'What is the total outstanding invoice amount?', "Show today's received payments", 'Show payments made to ISPs this month',
  'Compare invoices with received payments', 'Show the payment history of HDFC Bank', "Generate this month's payment report", 'Which renewal invoices are not sent to clients yet?'
];

export const Assistant = ({ configured, compact = false }) => {
  const [msgs, setMsgs] = useState([]);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const end = useRef(null);
  useEffect(() => { end.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }); }, [msgs, busy]);

  const ask = async (question) => {
    const text = (question ?? q).trim();
    if (!text || busy) return;
    const history = msgs.filter((m) => !m.error).map((m) => ({ role: m.role, content: m.content }));
    setMsgs((m) => [...m, { role: 'user', content: text }]); setQ(''); setBusy(true);
    try {
      const r = await api.post('/agents/chat', { question: text, history }, { timeout: 150000 });
      setMsgs((m) => [...m, { role: 'assistant', content: r.data.reply, tools: r.data.toolsUsed }]);
    } catch (e) {
      setMsgs((m) => [...m, { role: 'assistant', content: e.message, error: true }]);
    } finally { setBusy(false); }
  };

  return (
    <Card className={compact ? 'flex h-full flex-col !rounded-none !shadow-none' : 'flex min-h-[560px] flex-col'}>
      <div className="flex items-center gap-2">
        <Sparkles className="h-4 w-4 text-brand-700" />
        <CardTitle>Ask the agents</CardTitle>
      </div>
      <p className="mt-1 text-[12.5px] text-muted">Answers come only from your CRM records, through read-only tools checked against your role. The assistant cannot change bills or payments.</p>
      {configured === false && <div className="mt-3"><NextStep tone="warn">The AI chat is not switched on yet — the server needs an AI key (GEMINI_API_KEY or ANTHROPIC_API_KEY). Everything else on this page works without it.</NextStep></div>}

      <div className="mt-4 flex-1 space-y-3 overflow-y-auto pr-1">
        {!msgs.length && (
          <div className="flex flex-wrap gap-2">
            {(compact ? SUGGESTIONS.slice(0, 6) : SUGGESTIONS).map((s) => <button key={s} type="button" onClick={() => ask(s)} className="rounded-full border border-line bg-card px-3 py-1.5 text-[12.5px] text-ink-2 hover:border-brand-300 hover:bg-brand-50">{s}</button>)}
          </div>
        )}
        {msgs.map((m, i) => (
          <motion.div key={i} variants={rise} initial="hidden" animate="visible" className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
            <div className={`max-w-[92%] rounded-2xl px-4 py-2.5 ${m.role === 'user' ? 'btn-primary text-white' : m.error ? 'border border-[#E0566A] bg-[#FDF0F1] text-[#C0283C]' : 'bg-brand-50/60'}`}>
              {m.role === 'user' || m.error ? <p className="text-[13.5px]">{m.content}</p> : <Markdown text={m.content} />}
              {m.tools?.length > 0 && (
                <p className="mt-2 border-t border-line/70 pt-1.5 text-[11px] text-subtle">
                  Checked: {m.tools.map((t) => `${t.name.replace(/_/g, ' ')}${t.ok ? '' : ' (not allowed / failed)'}`).join(' · ')}
                </p>
              )}
            </div>
          </motion.div>
        ))}
        {busy && <div className="flex items-center gap-2 text-[13px] text-muted"><Loader2 className="h-4 w-4 animate-spin" /> Checking CRM records…</div>}
        {/* After each finished answer, offer the next questions (ones not asked yet first) */}
        {!busy && msgs.length > 0 && (() => {
          const asked = new Set(msgs.filter((m) => m.role === 'user').map((m) => m.content));
          const next = [...SUGGESTIONS.filter((s) => !asked.has(s)), ...SUGGESTIONS.filter((s) => asked.has(s))].slice(0, compact ? 4 : 6);
          return (
            <motion.div variants={rise} initial="hidden" animate="visible" className="pt-1">
              <p className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-subtle">Ask next</p>
              <div className="flex flex-wrap gap-2">
                {next.map((s) => <button key={s} type="button" onClick={() => ask(s)} className="rounded-full border border-line bg-card px-3 py-1.5 text-[12.5px] text-ink-2 hover:border-brand-300 hover:bg-brand-50">{s}</button>)}
              </div>
            </motion.div>
          );
        })()}
        <div ref={end} />
      </div>

      <form className="mt-4 flex gap-2" onSubmit={(e) => { e.preventDefault(); ask(); }}>
        <input className={`${inputClass} flex-1`} value={q} onChange={(e) => setQ(e.target.value)} placeholder="e.g. Which customers have unpaid invoices?" maxLength={2000} disabled={busy} />
        <Button type="submit" disabled={busy || !q.trim()}><Send className="h-4 w-4" /> Ask</Button>
      </form>
    </Card>
  );
};

// ─────────────────────────── Alerts & email history ───────────────────────────

const RecentAlerts = ({ onOpen, limit }) => {
  const user = useSelector((s) => s.auth.user);
  const { data, isLoading, error } = useApi('/agents/reminders', { limit: limit || 100 });
  const reset = useAction((id) => post(`/agents/reminders/${id}/reset`));
  if (isLoading) return <Loading />;
  if (error) return <ErrorBox error={error} />;
  return (
    <Card>
      <CardTitle>{limit ? 'Latest alert emails' : 'Email notification history'}</CardTitle>
      <p className="mt-1 text-[12.5px] text-muted">One alert per bill and type — the daily check never sends the same alert twice. Failed emails are retried up to 3 times.</p>
      <div className="mt-3">
        <Table rowKey="id" empty="No alert emails yet" rows={data} onRowClick={(r) => onOpen(r.id)} columns={[
          { key: 'created_at', label: 'When', render: (r) => formatDateTime(r.sent_at || r.created_at) },
          { key: 'invoice_number', label: 'Invoice', render: (r) => <span className="font-medium text-ink">{r.invoice_number}</span> },
          { key: 'customer_name', label: 'Customer' },
          { key: 'reminder_type', label: 'Alert', render: (r) => TYPE_LABEL[r.reminder_type] || r.reminder_type },
          { key: 'recipients', label: 'Sent to', render: (r) => <span className="text-[12px]">{r.recipients}</span> },
          { key: 'status', label: 'Delivery', render: (r) => (
            <div className="space-y-1">
              <StatusBadge tone={r.status === 'SENT' ? 'good' : r.status === 'FAILED' ? 'bad' : 'warn'}>{r.status === 'SENT' && r.transport === 'OUTBOX' ? 'Saved (no SMTP)' : r.status}</StatusBadge>
              {r.attempts > 1 && <p className="text-[11px] text-subtle">{r.attempts} attempts</p>}
              {r.last_error && <p className="max-w-[220px] text-[11px] text-[#C0283C]">{r.last_error}</p>}
              {!r.is_active && <p className="text-[11px] text-subtle">reset {r.reset_by_name ? `by ${r.reset_by_name}` : ''}</p>}
            </div>
          ) },
          ...(hasPerm(user, 'settings.manage') && !limit ? [{ key: 'reset', label: '', render: (r) => r.is_active && r.reminder_type !== 'MANUAL' && (
            <Button size="sm" variant="ghost" title="Allow this alert to be sent again" onClick={(e) => { e.stopPropagation(); reset.mutate(r.id); }}><RotateCcw className="h-3.5 w-3.5" /> Reset</Button>
          ) }] : [])
        ]} />
      </div>
    </Card>
  );
};

const EmailPreview = ({ id, onClose }) => {
  const { data, isLoading, error } = useApi(id ? `/agents/reminders/${id}/email` : null);
  return (
    <Modal open={Boolean(id)} onClose={onClose} title="Alert email" width="max-w-[620px]">
      {isLoading && <Loading />}
      {error && <ErrorBox error={error} />}
      {data && (
        <div className="space-y-3">
          <KV items={[['To', data.recipients], ['Delivery', data.status === 'SENT' && data.transport === 'OUTBOX' ? 'Saved to server outbox (SMTP not set up)' : data.status]]} />
          <p className="text-sm font-semibold text-ink">{data.subject}</p>
          <pre className="whitespace-pre-wrap rounded-xl bg-brand-50/60 p-4 font-sans text-[13px] leading-relaxed text-ink-2">{data.body}</pre>
          {data.last_error && <ErrorBox error={data.last_error} />}
        </div>
      )}
    </Modal>
  );
};

// ─────────────────────────── Invoice send alerts ───────────────────────────

const ALERT_STATE = { OPEN: ['Not sent yet', 'warn'], DONE: ['Done', 'good'], CLOSED: ['Closed', 'off'] };
const DONE_VIA = { INVOICE_SUBMITTED: 'Bill submission recorded', MARKED_DONE: 'Marked done', SITE_DISCONNECTED: 'Site disconnected' };

const InvoiceSendAlerts = () => {
  const user = useSelector((s) => s.auth.user);
  const [filter, setFilter] = useState('OPEN');
  const [openId, setOpenId] = useState(null);
  const { data, isLoading, error } = useApi('/agents/invoice-alerts');
  const done = useAction((id) => post(`/agents/invoice-alerts/${id}/done`, { note: '' }));
  if (isLoading) return <Loading />;
  if (error) return <ErrorBox error={error} />;
  const rows = data.filter((a) => filter === 'ALL' || a.status === filter);
  const count = (st) => data.filter((a) => a.status === st).length;
  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <CardTitle>Invoice send alerts</CardTitle>
          <p className="mt-1 max-w-3xl text-[12.5px] text-muted">7 days before each site renewal the team is asked to send the invoice to the client. With no update, the email is repeated every 3 days. It stops when the bill submission is recorded in Billing, or when you click Mark done.</p>
        </div>
        <PillTabs size="sm" value={filter} onChange={setFilter} options={[{ id: 'OPEN', label: 'Not sent yet', count: count('OPEN') }, { id: 'DONE', label: 'Done', count: count('DONE') }, { id: 'ALL', label: 'All', count: data.length }]} />
      </div>
      <div className="mt-3">
        <Table rowKey="id" empty="Nothing here" rows={rows} onRowClick={(r) => setOpenId(r.id)} columns={[
          { key: 'client_name', label: 'Client', render: (r) => <span className="font-medium text-ink">{r.client_name}</span> },
          { key: 'site_code', label: 'Site', render: (r) => <span>{r.site_code}<span className="block text-[11px] text-subtle">{r.site_name}</span></span> },
          { key: 'renewal_date', label: 'Renewal', render: (r) => <span>{formatDate(r.renewal_date)}{r.status === 'OPEN' && <span className={`block text-[11px] ${r.days_to_renewal < 0 ? 'text-[#C0283C]' : 'text-subtle'}`}>{dueText(r.days_to_renewal)}</span>}</span> },
          { key: 'invoice_number', label: 'Invoice', render: (r) => r.invoice_number || <span className="text-subtle">Not created yet</span> },
          { key: 'emails_sent', label: 'Emails', render: (r) => <span>{r.emails_sent}{r.next_send_on && <span className="block text-[11px] text-subtle">next {formatDate(r.next_send_on)}</span>}</span> },
          { key: 'status', label: 'Status', render: (r) => (
            <div className="space-y-1">
              <StatusBadge tone={ALERT_STATE[r.status][1]}>{ALERT_STATE[r.status][0]}</StatusBadge>
              {r.done_via && <p className="max-w-[220px] text-[11px] text-subtle">{DONE_VIA[r.done_via]}{r.done_by_name ? ` by ${r.done_by_name}` : ''}{r.done_note ? ` · ${r.done_note}` : ''}</p>}
            </div>
          ) },
          ...(hasPerm(user, 'billing.manage') ? [{ key: 'done', label: '', render: (r) => r.status === 'OPEN' && (
            <Button size="sm" variant="outline" disabled={done.isPending} title="The invoice has been sent to the client — stop the reminders" onClick={(e) => { e.stopPropagation(); done.mutate(r.id); }}><CheckCircle2 className="h-3.5 w-3.5" /> Mark done</Button>
          ) }] : [])
        ]} />
      </div>
      <InvoiceAlertEmails id={openId} onClose={() => setOpenId(null)} />
    </Card>
  );
};

const InvoiceAlertEmails = ({ id, onClose }) => {
  const { data, isLoading, error } = useApi(id ? `/agents/invoice-alerts/${id}/emails` : null);
  return (
    <Modal open={Boolean(id)} onClose={onClose} title="Invoice send alert emails" width="max-w-[620px]">
      {isLoading && <Loading />}
      {error && <ErrorBox error={error} />}
      {data && !data.length && <p className="text-sm text-muted">No email sent for this alert yet.</p>}
      {data && data.map((m) => (
        <div key={m.id} className="mb-4 space-y-2">
          <KV items={[['Email', `#${m.send_no} · ${formatDate(m.send_on)}`], ['To', m.recipients], ['Delivery', m.status === 'SENT' && m.transport === 'OUTBOX' ? 'Saved to server outbox (SMTP not set up)' : m.status]]} />
          <p className="text-sm font-semibold text-ink">{m.subject}</p>
          <pre className="whitespace-pre-wrap rounded-xl bg-brand-50/60 p-4 font-sans text-[13px] leading-relaxed text-ink-2">{m.body}</pre>
          {m.last_error && <ErrorBox error={m.last_error} />}
        </div>
      ))}
    </Modal>
  );
};

// ─────────────────────────── Link Monitor ───────────────────────────

const LINK_TONE = { UP: 'good', DOWN: 'bad', UNKNOWN: 'off' };
const LINK_LABEL = { UP: 'Up', DOWN: 'Down', UNKNOWN: 'Not checked' };
const ago = (d) => {
  if (!d) return '';
  const m = Math.max(0, Math.round((Date.now() - new Date(d)) / 60000));
  return m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${Math.floor(m / 1440)} d ${Math.floor((m % 1440) / 60)} h`;
};
const duration = (sec) => (sec == null ? '' : ago(Date.now() - sec * 1000));

const LinkMonitor = () => {
  const user = useSelector((s) => s.auth.user);
  const admin = hasPerm(user, 'settings.manage');
  const { data, isLoading, error } = useApi('/agents/link-monitor', null, { refetchInterval: 30000 });
  const [filter, setFilter] = useState('ALL');
  const [edit, setEdit] = useState(null);
  const [incId, setIncId] = useState(null);
  const check = useAction((id) => post(`/agents/link-monitor/check/${id}`));
  const runAll = useAction(() => post('/agents/link-monitor/run'));
  if (isLoading) return <Loading />;
  if (error) return <ErrorBox error={error} />;
  const count = (st) => data.sites.filter((s) => s.link_state === st).length;
  const rows = data.sites.filter((s) => filter === 'ALL' || s.link_state === filter);
  const lr = data.last_round;
  return (
    <motion.div variants={list} className="space-y-4">
      {(!data.enabled || !data.recipients.length || !data.smtp_configured) && (
        <NextStep tone="warn">
          {!data.enabled && <>Link Monitor is switched off — turn it on under <b>Settings</b>. </>}
          {!data.recipients.length && <>No alert email set — add one under <b>Settings</b>. </>}
          {!data.smtp_configured && <>Email server (SMTP) not configured: link alerts are saved to the server outbox instead of being sent.</>}
        </NextStep>
      )}
      <motion.div variants={list} className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Monitored links" value={data.sites.filter((s) => s.monitored).length} hint={`checked every ${data.interval_seconds} s`} />
        <Stat label="Up" value={count('UP')} />
        <Stat label="Down now" value={count('DOWN')} hint={`email after ${data.grace_minutes} min down`} tone={count('DOWN') ? 'bad' : undefined} />
        <Stat label="Last check" value={lr ? ago(lr.at) || 'just now' : '—'} hint={lr ? (lr.degraded ? 'Most sites unreachable — server connection suspected' : `${lr.up} up · ${lr.down} down`) : 'waiting for the first round'} tone={lr?.degraded ? 'bad' : undefined} />
      </motion.div>

      <Card>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle>Live static-IP links</CardTitle>
            <p className="mt-1 max-w-3xl text-[12.5px] text-muted">Each site is pinged; if ping is blocked, the TCP ports are tried ({data.default_ports || 'none'} unless set on the site). The static IP is pinged (the WAN IP only if no static IP is recorded). A link down for more than {data.grace_minutes} min opens a fault on the site and emails {data.recipients.join(', ') || 'nobody (set recipients)'}.</p>
          </div>
          <div className="flex items-center gap-2">
            <PillTabs size="sm" value={filter} onChange={setFilter} options={[{ id: 'ALL', label: 'All', count: data.sites.length }, { id: 'DOWN', label: 'Down', count: count('DOWN') }, { id: 'UP', label: 'Up', count: count('UP') }, { id: 'UNKNOWN', label: 'Not checked', count: count('UNKNOWN') }]} />
            {admin && <Button size="sm" variant="outline" disabled={runAll.isPending} onClick={() => runAll.mutate()}>{runAll.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />} Check all now</Button>}
          </div>
        </div>
        <div className="mt-3">
          <Table rowKey="id" empty="No live site with static IPs" rows={rows} columns={[
            { key: 'site', label: 'Site / client', render: (s) => <span><span className="font-medium text-ink">{s.code}</span> {s.site_name}<span className="block text-[11px] text-subtle">{s.customer_name}{s.isp_name ? ` · ${s.isp_name}` : ''}</span></span> },
            { key: 'ip', label: 'Checked IP', render: (s) => <span className="text-[12.5px]">{s.target_ip || <span className="text-[#C0283C]">No valid IP</span>}<span className="block text-[11px] text-subtle">{{ STATIC: 'static IP', WAN: 'WAN IP' }[s.target_source] || '—'}{s.monitor_ports ? ` · ports ${s.monitor_ports}` : ''}</span></span> },
            { key: 'state', label: 'Status', render: (s) => (
              <div className="space-y-1">
                {s.monitored ? <StatusBadge tone={LINK_TONE[s.link_state]}>{LINK_LABEL[s.link_state]}</StatusBadge> : <StatusBadge tone="off">Not monitored</StatusBadge>}
                {s.link_state === 'DOWN' && <p className="text-[11px] text-[#C0283C]">for {ago(s.link_down_since)}{s.incident_id ? ' · team emailed' : ` · email after ${data.grace_minutes} min`}</p>}
              </div>
            ) },
            { key: 'rtt', label: 'Reply', render: (s) => (s.link_state === 'UP' ? <span className="text-[12.5px]">{s.link_rtt_ms != null ? `${s.link_rtt_ms} ms` : '—'}<span className="block text-[11px] text-subtle">{s.link_method}</span></span> : '—') },
            { key: 'checked', label: 'Last check', render: (s) => <span className="text-[12px] text-subtle">{s.link_checked_at ? formatDateTime(s.link_checked_at) : '—'}</span> },
            ...(admin ? [{ key: 'act', label: '', render: (s) => (
              <div className="flex justify-end gap-1.5">
                <Button size="sm" variant="ghost" title="Check this link now" disabled={check.isPending && check.variables === s.id} onClick={(e) => { e.stopPropagation(); check.mutate(s.id); }}>
                  {check.isPending && check.variables === s.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                </Button>
                <Button size="sm" variant="ghost" title="Ports, on/off" onClick={(e) => { e.stopPropagation(); setEdit(s); }}><Pencil className="h-3.5 w-3.5" /></Button>
              </div>
            ) }] : [])
          ]} />
        </div>
      </Card>

      <Card>
        <CardTitle>Outages</CardTitle>
        <p className="mt-1 text-[12.5px] text-muted">Links that stayed down past the grace period. Click one to see the emails sent.</p>
        <div className="mt-3">
          <Table rowKey="id" empty="No outages recorded" rows={data.incidents} onRowClick={(r) => setIncId(r.id)} columns={[
            { key: 'site', label: 'Site / client', render: (r) => <span><span className="font-medium text-ink">{r.site_code}</span> {r.site_name}<span className="block text-[11px] text-subtle">{r.customer_name}</span></span> },
            { key: 'target_ip', label: 'IP' },
            { key: 'down_since', label: 'Down since', render: (r) => formatDateTime(r.down_since) },
            { key: 'recovered_at', label: 'Back up', render: (r) => (r.recovered_at ? formatDateTime(r.recovered_at) : <StatusBadge tone="bad">Still down</StatusBadge>) },
            { key: 'dur', label: 'Downtime', render: (r) => (r.recovered_at ? duration(r.duration_sec) : ago(r.down_since)) },
            { key: 'emails', label: 'Emails', render: (r) => <span>{r.emails_sent}{r.emails_failed ? <span className="ml-1 text-[11px] text-[#C0283C]">({r.emails_failed} failed)</span> : null}</span> }
          ]} />
        </div>
      </Card>
      <MonitorEdit site={edit} onClose={() => setEdit(null)} />
      <IncidentEmails id={incId} onClose={() => setIncId(null)} />
    </motion.div>
  );
};

const MonitorEdit = ({ site, onClose }) => {
  const [form, setForm] = useState(null);
  useEffect(() => { if (site) setForm({ monitorEnabled: site.monitor_enabled, monitorPorts: site.monitor_ports || '' }); }, [site]);
  const save = useAction((b) => put(`/sites/${site.id}/monitor`, b), { onSuccess: onClose });
  return (
    <Modal open={Boolean(site)} onClose={onClose} title={site ? `Link monitoring · ${site.code}` : ''}>
      {form && site && (
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(form); }}>
          <label className="flex items-center gap-2 text-sm text-ink-2"><input type="checkbox" checked={form.monitorEnabled} onChange={(e) => setForm({ ...form, monitorEnabled: e.target.checked })} /> Monitor this link</label>
          <p className="text-[12.5px] text-muted">Pinged IP: <span className="font-medium text-ink-2">{site.target_ip || 'none recorded'}</span>{site.target_source === 'WAN' ? ' (WAN IP — no static IP recorded)' : ''}. To change it, edit the site's Static IP in Live Sites → Edit details.</p>
          <Field label="TCP ports to try when ping is blocked" hint="Leave empty to use the company default from Settings, e.g. 80,443,8291">
            <input className={inputClass} value={form.monitorPorts} onChange={(e) => setForm({ ...form, monitorPorts: e.target.value })} placeholder="80,443,8291" />
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={save.isPending}>{save.isPending && <Loader2 className="h-4 w-4 animate-spin" />} Save</Button>
          </div>
        </form>
      )}
    </Modal>
  );
};

const KIND_LABEL = { DOWN: 'Link down', REMINDER: 'Still down', RECOVERED: 'Recovered' };
const IncidentEmails = ({ id, onClose }) => {
  const { data, isLoading, error } = useApi(id ? `/agents/link-monitor/incidents/${id}/emails` : null);
  return (
    <Modal open={Boolean(id)} onClose={onClose} title="Link alert emails" width="max-w-[620px]">
      {isLoading && <Loading />}
      {error && <ErrorBox error={error} />}
      {data && !data.length && <p className="text-sm text-muted">No email was sent for this outage (no recipient was set).</p>}
      {data && data.map((m) => (
        <div key={m.id} className="mb-4 space-y-2">
          <KV items={[['Email', `${KIND_LABEL[m.kind] || m.kind}${m.kind === 'REMINDER' ? ` #${m.seq}` : ''} · ${formatDateTime(m.created_at)}`], ['To', m.recipients], ['Delivery', m.status === 'SENT' && m.transport === 'OUTBOX' ? 'Saved to server outbox (SMTP not set up)' : m.status]]} />
          <p className="text-sm font-semibold text-ink">{m.subject}</p>
          <pre className="whitespace-pre-wrap rounded-xl bg-brand-50/60 p-4 font-sans text-[13px] leading-relaxed text-ink-2">{m.body}</pre>
          {m.last_error && <ErrorBox error={m.last_error} />}
        </div>
      ))}
    </Modal>
  );
};

// ─────────────────────────── ISP invoice alerts ───────────────────────────

const ISP_STATE = { OPEN: ['Not received yet', 'warn'], RECEIVED: ['Received', 'good'], CLOSED: ['Closed', 'off'] };
const ISP_DONE_VIA = { ISP_BILL_RECORDED: 'ISP bill recorded', MARKED_RECEIVED: 'Marked received', SITE_DISCONNECTED: 'Site disconnected' };

const IspInvoiceAlerts = () => {
  const user = useSelector((s) => s.auth.user);
  const [filter, setFilter] = useState('OPEN');
  const [openId, setOpenId] = useState(null);
  const [receiving, setReceiving] = useState(null);
  const { data, isLoading, error } = useApi('/agents/isp-invoice-alerts');
  if (isLoading) return <Loading />;
  if (error) return <ErrorBox error={error} />;
  const rows = data.filter((a) => filter === 'ALL' || a.status === filter);
  const count = (st) => data.filter((a) => a.status === st).length;
  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <CardTitle>ISP invoice alerts</CardTitle>
          <p className="mt-1 max-w-3xl text-[12.5px] text-muted">3 days before each site renewal the team is asked to check that the renewal invoice from the ISP has been received. With no update, the email is repeated every 3 days. It stops when the ISP bill is recorded (ISPs & Vendors → Record an ISP bill), or when you click Mark received.</p>
        </div>
        <PillTabs size="sm" value={filter} onChange={setFilter} options={[{ id: 'OPEN', label: 'Not received yet', count: count('OPEN') }, { id: 'RECEIVED', label: 'Received', count: count('RECEIVED') }, { id: 'ALL', label: 'All', count: data.length }]} />
      </div>
      <div className="mt-3">
        <Table rowKey="id" empty="Nothing here" rows={rows} onRowClick={(r) => setOpenId(r.id)} columns={[
          { key: 'isp_name', label: 'ISP', render: (r) => <span className="font-medium text-ink">{r.isp_name || '—'}</span> },
          { key: 'site_code', label: 'Site', render: (r) => <span>{r.site_code}<span className="block text-[11px] text-subtle">{r.client_name} · {r.site_name}</span></span> },
          { key: 'renewal_date', label: 'Renewal', render: (r) => <span>{formatDate(r.renewal_date)}{r.status === 'OPEN' && <span className={`block text-[11px] ${r.days_to_renewal < 0 ? 'text-[#C0283C]' : 'text-subtle'}`}>{dueText(r.days_to_renewal)}</span>}</span> },
          { key: 'expected_amount', label: 'Expected', className: 'text-right', render: (r) => <span>{formatCurrency(r.expected_amount)}{r.isp_invoice_amount != null && <span className="block text-[11px] text-subtle">billed {formatCurrency(r.isp_invoice_amount)}</span>}</span> },
          { key: 'isp_pay_by', label: 'Pay ISP by', render: (r) => formatDate(r.isp_pay_by) },
          { key: 'emails_sent', label: 'Emails', render: (r) => <span>{r.emails_sent}{r.next_send_on && <span className="block text-[11px] text-subtle">next {formatDate(r.next_send_on)}</span>}</span> },
          { key: 'status', label: 'Status', render: (r) => (
            <div className="space-y-1">
              <StatusBadge tone={ISP_STATE[r.status][1]}>{ISP_STATE[r.status][0]}</StatusBadge>
              {r.done_via && <p className="max-w-[220px] text-[11px] text-subtle">{ISP_DONE_VIA[r.done_via]}{r.done_by_name ? ` by ${r.done_by_name}` : ''}{r.isp_invoice_number ? ` · ${r.isp_invoice_number}` : ''}{r.done_note ? ` · ${r.done_note}` : ''}</p>}
            </div>
          ) },
          ...(hasPerm(user, 'billing.manage') ? [{ key: 'received', label: '', render: (r) => r.status === 'OPEN' && (
            <Button size="sm" variant="outline" title="The ISP's renewal invoice has been received — stop the reminders" onClick={(e) => { e.stopPropagation(); setReceiving(r); }}><CheckCircle2 className="h-3.5 w-3.5" /> Mark received</Button>
          ) }] : [])
        ]} />
      </div>
      <IspAlertEmails id={openId} onClose={() => setOpenId(null)} />
      <MarkIspReceived alert={receiving} onClose={() => setReceiving(null)} />
    </Card>
  );
};

const MarkIspReceived = ({ alert, onClose }) => {
  const [form, setForm] = useState({ invoiceNumber: '', amount: '', invoiceDate: '', note: '' });
  useEffect(() => { if (alert) setForm({ invoiceNumber: '', amount: alert.expected_amount ?? '', invoiceDate: '', note: '' }); }, [alert]);
  const save = useAction((b) => post(`/agents/isp-invoice-alerts/${alert.id}/received`, b));
  const submit = (e) => {
    e.preventDefault();
    save.mutate({ invoiceNumber: form.invoiceNumber, amount: form.amount === '' ? null : Number(form.amount), invoiceDate: form.invoiceDate || null, note: form.note },
      { onSuccess: onClose });
  };
  return (
    <Modal open={Boolean(alert)} onClose={onClose} title="Mark ISP invoice received" width="max-w-[480px]">
      {alert && (
        <form className="space-y-3" onSubmit={submit}>
          <p className="text-[13px] text-muted">{alert.isp_name} · {alert.site_code} · renewal {formatDate(alert.renewal_date)} · expected {formatCurrency(alert.expected_amount)}</p>
          <Field label="ISP invoice number"><input className={inputClass} value={form.invoiceNumber} onChange={(e) => setForm({ ...form, invoiceNumber: e.target.value })} /></Field>
          <div className="flex flex-wrap gap-3">
            <Field label="Invoice amount (incl. GST)"><input type="number" min={0} step="0.01" className={`${inputClass} max-w-[180px]`} value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></Field>
            <Field label="Invoice date"><input type="date" className={`${inputClass} max-w-[180px]`} value={form.invoiceDate} onChange={(e) => setForm({ ...form, invoiceDate: e.target.value })} /></Field>
          </div>
          <Field label="Note"><input className={inputClass} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} /></Field>
          <div className="flex justify-end"><Button type="submit" disabled={save.isPending}>{save.isPending && <Loader2 className="h-4 w-4 animate-spin" />} Mark received</Button></div>
        </form>
      )}
    </Modal>
  );
};

const IspAlertEmails = ({ id, onClose }) => {
  const { data, isLoading, error } = useApi(id ? `/agents/isp-invoice-alerts/${id}/emails` : null);
  return (
    <Modal open={Boolean(id)} onClose={onClose} title="ISP invoice alert emails" width="max-w-[620px]">
      {isLoading && <Loading />}
      {error && <ErrorBox error={error} />}
      {data && !data.length && <p className="text-sm text-muted">No email sent for this alert yet.</p>}
      {data && data.map((m) => (
        <div key={m.id} className="mb-4 space-y-2">
          <KV items={[['Email', `#${m.send_no} · ${formatDate(m.send_on)}`], ['To', m.recipients], ['Delivery', m.status === 'SENT' && m.transport === 'OUTBOX' ? 'Saved to server outbox (SMTP not set up)' : m.status]]} />
          <p className="text-sm font-semibold text-ink">{m.subject}</p>
          <pre className="whitespace-pre-wrap rounded-xl bg-brand-50/60 p-4 font-sans text-[13px] leading-relaxed text-ink-2">{m.body}</pre>
          {m.last_error && <ErrorBox error={m.last_error} />}
        </div>
      ))}
    </Modal>
  );
};

// ─────────────────────────── Invoices & payments ───────────────────────────

const InvoicesAndPayments = () => {
  const user = useSelector((s) => s.auth.user);
  const [filter, setFilter] = useState('ALL');
  const invoices = useApi('/agents/invoices');
  const report = useApi('/agents/payments/report', { period: 'month' });
  const today = useApi('/agents/payments/report', { period: 'today' });
  const compare = useApi('/agents/payments/compare');
  const dups = useApi('/agents/payments/duplicates');
  if (invoices.isLoading || report.isLoading) return <Loading />;
  if (invoices.error) return <ErrorBox error={invoices.error} />;
  const rows = invoices.data.filter((i) => filter === 'ALL' || i.tracking_status === filter);
  const count = (s) => invoices.data.filter((i) => i.tracking_status === s).length;
  const r = report.data; const dupList = dups.data?.same_invoice_same_amount_within_3_days || [];
  return (
    <motion.div variants={list} className="space-y-4">
      <motion.div variants={list} className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Received today" value={formatCurrency(today.data?.received.total)} hint={`${today.data?.received.count ?? 0} payment(s)`} />
        <Stat label={`Received in ${r.report.replace('Month ', '')}`} value={formatCurrency(r.received.total)} hint={`TDS ${formatCurrency(r.received.tds)}`} />
        {r.paid_out ? <Stat label="Paid to ISPs this month" value={formatCurrency(r.paid_out.to_isps.reduce((a, b) => a + b.amount, 0))} hint={`${r.paid_out.to_isps.length} payment(s)`} /> : <Stat label="Paid out" value="—" hint="Needs Payments access" />}
        <Stat label="Possible duplicates" value={dupList.length} hint="for a person to check" tone={dupList.length ? 'bad' : undefined} />
      </motion.div>

      {dupList.length > 0 && (
        <NextStep tone="warn">
          <AlertTriangle className="mr-1 inline h-4 w-4" />
          {dupList.map((d) => `${d.invoice_number} (${d.customer_name}): ${formatCurrency(d.amount)} received on ${formatDate(d.first_date)} (${d.first_reference}) and again on ${formatDate(d.second_date)} (${d.second_reference})`).join(' · ')} — please check against the bank statement. Nothing is changed automatically.
        </NextStep>
      )}

      <Card>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle>Invoice tracking</CardTitle>
          <PillTabs size="sm" value={filter} onChange={setFilter} options={[{ id: 'ALL', label: 'All', count: invoices.data.length },
            ...['OVERDUE', 'PENDING_PAYMENT', 'PARTIALLY_PAID', 'NOT_SUBMITTED', 'PAID'].map((s) => ({ id: s, label: TRACK_LABEL[s], count: count(s) }))]} />
        </div>
        <div className="mt-3">
          <Table rowKey="id" empty="No invoices in this view" rows={rows} columns={[
            { key: 'invoice_number', label: 'Invoice', render: (x) => <span className="font-medium text-ink">{x.invoice_number}</span> },
            { key: 'invoice_date', label: 'Date', render: (x) => formatDate(x.invoice_date) },
            { key: 'customer_name', label: 'Customer', render: (x) => <span>{x.customer_name}<span className="block text-[11px] text-subtle">{x.site_code} · {x.isp_name}</span></span> },
            { key: 'total_amount', label: 'Amount', className: 'text-right', render: (x) => formatCurrency(x.total_amount) },
            { key: 'amount_received', label: 'Received', className: 'text-right', render: (x) => formatCurrency(x.amount_received) },
            { key: 'outstanding', label: 'Outstanding', className: 'text-right', render: (x) => formatCurrency(x.outstanding) },
            { key: 'due_date', label: 'Due', render: (x) => (x.due_date ? <span>{formatDate(x.due_date)}{x.outstanding > 0 && <span className="block text-[11px] text-subtle">{dueText(x.days_to_due)}</span>}</span> : '—') },
            { key: 'tracking_status', label: 'Status', render: (x) => <TrackBadge s={x.tracking_status} /> }
          ]} />
        </div>
      </Card>

      <Card>
        <CardTitle>Invoices vs payments received</CardTitle>
        <div className="mt-3">
          <Table rowKey="invoice_number" rows={compare.data || []} columns={[
            { key: 'invoice_number', label: 'Invoice', render: (x) => <span className="font-medium text-ink">{x.invoice_number}</span> },
            { key: 'customer_name', label: 'Customer' },
            { key: 'invoice_amount', label: 'Billed', className: 'text-right', render: (x) => formatCurrency(x.invoice_amount) },
            { key: 'receipts_total', label: 'Received', className: 'text-right', render: (x) => `${formatCurrency(x.receipts_total)}${x.receipt_count > 1 ? ` (${x.receipt_count})` : ''}` },
            { key: 'outstanding', label: 'Balance', className: 'text-right', render: (x) => formatCurrency(x.outstanding) },
            { key: 'payment_state', label: 'Payment', render: (x) => <StatusBadge tone={x.payment_state === 'FULLY_PAID' ? 'good' : x.payment_state === 'PARTIALLY_PAID' ? 'warn' : x.is_overdue ? 'bad' : 'off'}>{x.payment_state.replace(/_/g, ' ')}</StatusBadge> },
            { key: 'match', label: 'Records', render: (x) => (x.match === 'MATCHED' ? <span className="inline-flex items-center gap-1 text-[12px] text-[#1F7A4D]"><CheckCircle2 className="h-3.5 w-3.5" /> Match</span> : <span className="text-[12px] text-[#C0283C]">Mismatch</span>) }
          ]} />
        </div>
      </Card>

      <Card>
        <CardTitle>Payments this month</CardTitle>
        <Section title={`Received from customers · ${formatCurrency(r.received.total)}`}>
          <Table rowKey="id" empty="No payments received this month" rows={r.received.records} columns={[
            { key: 'received_date', label: 'Date', render: (x) => formatDate(x.received_date) },
            { key: 'customer_name', label: 'Customer' },
            { key: 'invoice_number', label: 'Invoice' },
            { key: 'amount', label: 'Amount', className: 'text-right', render: (x) => formatCurrency(x.amount) },
            { key: 'payment_method', label: 'Method' },
            { key: 'reference', label: 'UTR / reference' },
            { key: 'invoice_status', label: 'Bill now', render: (x) => <Status value={x.invoice_status} /> }
          ]} />
        </Section>
        {r.paid_out && hasPerm(user, 'treasury.view') && (
          <Section title={`Paid out · ${formatCurrency(r.paid_out.total)}`}>
            <Table rowKey="id" empty="No payments made this month" rows={r.paid_out.records} columns={[
              { key: 'paid_date', label: 'Date', render: (x) => formatDate(x.paid_date) },
              { key: 'category', label: 'Type', render: (x) => (x.category === 'VENDOR' ? 'ISP / vendor' : x.category === 'LOAN' ? 'Loan EMI' : 'Salary') },
              { key: 'vendor_name', label: 'Paid to', render: (x) => x.vendor_name || '—' },
              { key: 'site_code', label: 'Site', render: (x) => x.site_code || '—' },
              { key: 'amount', label: 'Amount', className: 'text-right', render: (x) => formatCurrency(x.amount) },
              { key: 'reference', label: 'Reference' }
            ]} />
          </Section>
        )}
      </Card>
    </motion.div>
  );
};

// ─────────────────────────── Settings ───────────────────────────

const Settings = () => {
  const user = useSelector((s) => s.auth.user);
  const canEdit = hasPerm(user, 'settings.manage');
  const { data, isLoading, error } = useApi('/agents/settings');
  const [form, setForm] = useState(null);
  useEffect(() => { if (data) setForm({ reminderEmails: data.reminder_emails, remindersEnabled: data.reminders_enabled, overdueAlertsEnabled: data.overdue_alerts_enabled, reminderDaysBefore: data.reminder_days_before,
    invoiceSendEnabled: data.invoice_send_enabled ?? true, invoiceSendDaysBefore: data.invoice_send_days_before ?? 7, invoiceSendRepeatDays: data.invoice_send_repeat_days ?? 3,
    ispInvoiceEnabled: data.isp_invoice_enabled ?? true, ispInvoiceDaysBefore: data.isp_invoice_days_before ?? 3, ispInvoiceRepeatDays: data.isp_invoice_repeat_days ?? 3,
    monitorEnabled: data.monitor_enabled ?? true, monitorEmails: data.monitor_emails || '', monitorGraceMinutes: data.monitor_grace_minutes ?? 15,
    monitorIntervalSeconds: data.monitor_interval_seconds ?? 60, monitorRepeatHours: data.monitor_repeat_hours ?? 4, monitorDefaultPorts: data.monitor_default_ports ?? '80,443,8291,22' }); }, [data]);
  const save = useAction((b) => put('/agents/settings', b));
  const testMail = useAction(() => post('/agents/link-monitor/test-email'));
  if (isLoading || !form) return <Loading />;
  if (error) return <ErrorBox error={error} />;
  return (
    <Card className="max-w-2xl">
      <CardTitle>Alert settings</CardTitle>
      <p className="mt-1 text-[12.5px] text-muted">The agents run every day at 7:00 AM India time. Alerts go only to these company addresses — never to clients.</p>
      <form className="mt-4 space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate({ ...form, reminderDaysBefore: Number(form.reminderDaysBefore), invoiceSendDaysBefore: Number(form.invoiceSendDaysBefore), invoiceSendRepeatDays: Number(form.invoiceSendRepeatDays),
        ispInvoiceDaysBefore: Number(form.ispInvoiceDaysBefore), ispInvoiceRepeatDays: Number(form.ispInvoiceRepeatDays),
        monitorGraceMinutes: Number(form.monitorGraceMinutes), monitorIntervalSeconds: Number(form.monitorIntervalSeconds), monitorRepeatHours: Number(form.monitorRepeatHours), monitorDefaultPorts: form.monitorDefaultPorts.replace(/\s+/g, '') }); }}>
        <Field label="Alert email recipients" hint={`Separate with commas. ${data.effective_recipients.length && !form.reminderEmails ? `Using company contact: ${data.effective_recipients.join(', ')}` : ''}`}>
          <input className={inputClass} value={form.reminderEmails} disabled={!canEdit} onChange={(e) => setForm({ ...form, reminderEmails: e.target.value })} placeholder="accounts@superlink.in, owner@superlink.in" />
        </Field>
        <Field label="Remind how many days before the due date" hint="Default 2 (D-2). A due-today alert and overdue alerts are also sent.">
          <input type="number" min={1} max={30} className={`${inputClass} max-w-[120px]`} value={form.reminderDaysBefore} disabled={!canEdit} onChange={(e) => setForm({ ...form, reminderDaysBefore: e.target.value })} />
        </Field>
        <label className="flex items-center gap-2 text-sm text-ink-2"><input type="checkbox" checked={form.remindersEnabled} disabled={!canEdit} onChange={(e) => setForm({ ...form, remindersEnabled: e.target.checked })} /> Send payment due reminders</label>
        <label className="flex items-center gap-2 text-sm text-ink-2"><input type="checkbox" checked={form.overdueAlertsEnabled} disabled={!canEdit} onChange={(e) => setForm({ ...form, overdueAlertsEnabled: e.target.checked })} /> Send overdue payment alerts</label>
        <div className="border-t border-line pt-4">
          <p className="text-sm font-semibold text-ink">Invoice send alerts (renewals)</p>
          <div className="mt-3 flex flex-wrap gap-4">
            <Field label="First email, days before renewal" hint="Default 7">
              <input type="number" min={1} max={30} className={`${inputClass} max-w-[120px]`} value={form.invoiceSendDaysBefore} disabled={!canEdit} onChange={(e) => setForm({ ...form, invoiceSendDaysBefore: e.target.value })} />
            </Field>
            <Field label="Repeat every (days) until done" hint="Default 3">
              <input type="number" min={1} max={15} className={`${inputClass} max-w-[120px]`} value={form.invoiceSendRepeatDays} disabled={!canEdit} onChange={(e) => setForm({ ...form, invoiceSendRepeatDays: e.target.value })} />
            </Field>
          </div>
          <label className="mt-2 flex items-center gap-2 text-sm text-ink-2"><input type="checkbox" checked={form.invoiceSendEnabled} disabled={!canEdit} onChange={(e) => setForm({ ...form, invoiceSendEnabled: e.target.checked })} /> Send invoice send alerts</label>
        </div>
        <div className="border-t border-line pt-4">
          <p className="text-sm font-semibold text-ink">ISP invoice alerts (renewal invoices from ISPs)</p>
          <div className="mt-3 flex flex-wrap gap-4">
            <Field label="First email, days before renewal" hint="Default 3 (0 = on the renewal day)">
              <input type="number" min={0} max={30} className={`${inputClass} max-w-[120px]`} value={form.ispInvoiceDaysBefore} disabled={!canEdit} onChange={(e) => setForm({ ...form, ispInvoiceDaysBefore: e.target.value })} />
            </Field>
            <Field label="Repeat every (days) until received" hint="Default 3">
              <input type="number" min={1} max={15} className={`${inputClass} max-w-[120px]`} value={form.ispInvoiceRepeatDays} disabled={!canEdit} onChange={(e) => setForm({ ...form, ispInvoiceRepeatDays: e.target.value })} />
            </Field>
          </div>
          <label className="mt-2 flex items-center gap-2 text-sm text-ink-2"><input type="checkbox" checked={form.ispInvoiceEnabled} disabled={!canEdit} onChange={(e) => setForm({ ...form, ispInvoiceEnabled: e.target.checked })} /> Send ISP invoice alerts</label>
        </div>
        <div className="border-t border-line pt-4">
          <p className="text-sm font-semibold text-ink">Link Monitor (live static-IP sites)</p>
          <p className="mt-0.5 text-[12px] text-muted">Every live site with static IPs is pinged from the server. If it stays down longer than the grace period, a fault is opened on the site and these addresses are emailed; another email goes out when it is back.</p>
          <Field className="mt-3" label="Link alert recipients" hint={`Separate with commas. Empty = same as the payment alert recipients${!form.monitorEmails && data.monitor_effective_recipients?.length ? ` (${data.monitor_effective_recipients.join(', ')})` : ''}.`}>
            <input className={inputClass} value={form.monitorEmails} disabled={!canEdit} onChange={(e) => setForm({ ...form, monitorEmails: e.target.value })} placeholder="noc@superlink.in, support@superlink.in" />
          </Field>
          <div className="mt-3 flex flex-wrap gap-4">
            <Field label="Alert after down for (minutes)" hint="Default 15 · 5–240">
              <input type="number" min={5} max={240} className={`${inputClass} max-w-[120px]`} value={form.monitorGraceMinutes} disabled={!canEdit} onChange={(e) => setForm({ ...form, monitorGraceMinutes: e.target.value })} />
            </Field>
            <Field label="Check every (seconds)" hint="Default 60 · 30–900">
              <input type="number" min={30} max={900} className={`${inputClass} max-w-[120px]`} value={form.monitorIntervalSeconds} disabled={!canEdit} onChange={(e) => setForm({ ...form, monitorIntervalSeconds: e.target.value })} />
            </Field>
            <Field label="Remind while down, every (hours)" hint="Default 4 · 0 = off">
              <input type="number" min={0} max={48} className={`${inputClass} max-w-[120px]`} value={form.monitorRepeatHours} disabled={!canEdit} onChange={(e) => setForm({ ...form, monitorRepeatHours: e.target.value })} />
            </Field>
          </div>
          <Field className="mt-3" label="TCP ports to try when ping is blocked" hint="Default for all sites; a site can have its own (Link Monitor tab). A connection accepted or refused both mean the site is up.">
            <input className={`${inputClass} max-w-[260px]`} value={form.monitorDefaultPorts} disabled={!canEdit} onChange={(e) => setForm({ ...form, monitorDefaultPorts: e.target.value })} placeholder="80,443,8291,22" />
          </Field>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            <label className="flex items-center gap-2 text-sm text-ink-2"><input type="checkbox" checked={form.monitorEnabled} disabled={!canEdit} onChange={(e) => setForm({ ...form, monitorEnabled: e.target.checked })} /> Monitor live links and send link alerts</label>
            {canEdit && <Button type="button" size="sm" variant="outline" disabled={testMail.isPending} title="Save first if you changed the recipients" onClick={() => testMail.mutate()}>{testMail.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Mail className="h-3.5 w-3.5" />} Send test email</Button>}
          </div>
        </div>
        <KV items={[['Email server (SMTP)', data.smtp_configured ? 'Configured' : 'Not configured — emails saved to server outbox'], ['AI chat', data.assistant_configured ? `Configured · ${data.assistant_provider}` : 'Not configured (GEMINI_API_KEY or ANTHROPIC_API_KEY)']]} />
        {canEdit ? <div className="flex justify-end"><Button type="submit" disabled={save.isPending}>{save.isPending && <Loader2 className="h-4 w-4 animate-spin" />} Save settings</Button></div>
          : <NextStep>Only the company admin can change alert settings.</NextStep>}
      </form>
    </Card>
  );
};

// ─────────────────────────── Page ───────────────────────────

const TABS = [{ id: 'overview', label: 'Overview' }, { id: 'assistant', label: 'AI Assistant' }, { id: 'tracking', label: 'Invoices & Payments' }, { id: 'invoice-alerts', label: 'Invoice send alerts' }, { id: 'isp-alerts', label: 'ISP invoice alerts' }, { id: 'link-monitor', label: 'Link Monitor' }, { id: 'alerts', label: 'Email history' }, { id: 'settings', label: 'Settings' }];

export const AgentsPage = () => {
  const user = useSelector((s) => s.auth.user);
  const [tab, setTab] = useState('overview');
  const [emailId, setEmailId] = useState(null);
  const ov = useApi('/agents/overview');
  const run = useAction(() => post('/agents/reminders/run'));
  return (
    <motion.div variants={page} initial="hidden" animate="visible" exit="exit" className="space-y-4">
      <PageHeader title="AI Agents" subtitle="Invoice tracking · payment due alerts · payment records · invoice send alerts · ISP invoice alerts — automated on your CRM data, daily at 7 AM"
        actions={hasPerm(user, 'billing.manage') && <Button variant="outline" disabled={run.isPending} onClick={() => run.mutate()}>{run.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />} Run checks now</Button>} />
      <PillTabs options={TABS} value={tab} onChange={setTab} />
      {tab === 'overview' && (ov.isLoading ? <Loading /> : ov.error ? <ErrorBox error={ov.error} /> : <Overview ov={ov.data} onOpenEmail={setEmailId} />)}
      {tab === 'assistant' && <Assistant configured={ov.data?.assistant_configured} />}
      {tab === 'tracking' && <InvoicesAndPayments />}
      {tab === 'invoice-alerts' && <InvoiceSendAlerts />}
      {tab === 'isp-alerts' && <IspInvoiceAlerts />}
      {tab === 'link-monitor' && <LinkMonitor />}
      {tab === 'alerts' && <RecentAlerts onOpen={setEmailId} />}
      {tab === 'settings' && <Settings />}
      <EmailPreview id={emailId} onClose={() => setEmailId(null)} />
    </motion.div>
  );
};

export default AgentsPage;
