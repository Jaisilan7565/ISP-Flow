import React, { useEffect, useState } from 'react';
import { useSelector } from 'react-redux';
import { motion } from 'framer-motion';
import { Siren, Timer, CircleCheck, Activity, RefreshCw, Hash, Loader2, BellRing } from 'lucide-react';
import { page, rise, list } from '../../utils/motion';
import { Button, Card, CardTitle, StatusBadge } from '../../components/common/ui';
import PageHeader from '../../components/common/PageHeader';
import PillTabs from '../../components/common/PillTabs';
import { Modal, Field, inputClass } from '../../components/common/Overlay';
import { Table, Loading, ErrorBox, NextStep } from '../../components/common/kit';
import { useApi, useAction } from '../../api/hooks';
import { post, put } from '../../api/client';
import { hasPerm } from '../../store/slices/authSlice';
import { formatDateTime } from '../../utils/formatters';
import { Code, linkTarget, LINK_TARGET_LABEL } from '../shared';
import { SiteDrawer } from '../implementation/pages/ImplementationPage';

/** DOWN = ticket open and link not answering · GRACE = monitor sees it down, not yet long enough to alert · CHECK = ticket open but link answers again */
const STATE = {
  DOWN: { label: 'Down', tone: 'bad', hint: 'Ticket open — link not answering' },
  GRACE: { label: 'Going down', tone: 'warn', hint: 'Not answering — ticket and email after the grace period' },
  CHECK: { label: 'Answering again', tone: 'info', hint: 'Ticket still open but the link answers — confirm and close it' }
};

const fmtMins = (mins) => {
  const m = Math.max(0, Math.round(mins));
  return m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${Math.floor(m / 1440)} d ${Math.floor((m % 1440) / 60)} h`;
};
const since = (d) => (d ? fmtMins((Date.now() - new Date(d)) / 60000) : '—');

/** Re-render every 30 s so "down for" keeps counting between data refreshes */
const useTick = (ms = 30000) => {
  const [, set] = useState(0);
  useEffect(() => { const t = setInterval(() => set((x) => x + 1), ms); return () => clearInterval(t); }, [ms]);
};

const Tile = ({ label, value, sub, icon: Icon, tone }) => (
  <Card className={tone === 'bad' && value ? 'ring-1 ring-[#F3C5CB]' : ''}>
    <p className="flex items-center gap-1.5 text-xs font-medium text-muted"><Icon className="h-3.5 w-3.5" />{label}</p>
    <p className={`mt-1.5 text-xl font-semibold tnum ${tone === 'bad' && value ? 'text-[#C0283C]' : tone === 'warn' && value ? 'text-[#B26B00]' : 'text-ink'}`}>{value}</p>
    <p className="text-[11px] text-muted">{sub}</p>
  </Card>
);

const DocketModal = ({ row, onClose }) => {
  const [value, setValue] = useState('');
  useEffect(() => { if (row) setValue(row.docket_no || ''); }, [row]);
  const save = useAction((v) => put(`/sites/${row.site_id}/faults/${row.fault_id}/docket`, { docketNo: v }), { onSuccess: onClose });
  return (
    <Modal open={Boolean(row)} onClose={onClose} title={row ? `ISP docket · ${row.code}` : ''}>
      {row && (
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(value.trim()); }}>
          <p className="text-[12.5px] text-muted">Complaint / docket number given by {row.isp_name || 'the ISP'} for this outage{row.circuit_id ? ` (circuit ${row.circuit_id})` : ''}.</p>
          <Field label="Docket number">
            <input autoFocus className={inputClass} value={value} maxLength={64} onChange={(e) => setValue(e.target.value)} placeholder="e.g. AIRTEL-INC-458812" />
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

/** Link Alerts: links down now, links going down, open tickets and the last 30 days of restored faults */
export const LinkAlertsPage = () => {
  useTick();
  const user = useSelector((s) => s.auth.user);
  const admin = hasPerm(user, 'settings.manage');
  const deliver = hasPerm(user, 'implementation.manage') || hasPerm(user, 'implementation.execute');
  const { data, isLoading, error } = useApi('/sites/alerts', null, { refetchInterval: 30000 });
  const [tab, setTab] = useState('OPEN');
  const [siteId, setSiteId] = useState(null);
  const [docket, setDocket] = useState(null);
  const check = useAction((id) => post(`/agents/link-monitor/check/${id}`));

  if (isLoading) return <Loading />;
  if (error) return <ErrorBox error={error} />;
  const n = (st) => data.open.filter((r) => r.alert_state === st).length;
  const open = tab === 'OPEN' ? data.open : data.open.filter((r) => r.alert_state === tab);

  return (
    <motion.div variants={page} initial="hidden" animate="visible" exit="exit" className="space-y-4">
      <PageHeader title="Link Alerts" subtitle="Links down right now, links going down, open fault tickets and what was restored recently. Click a row to open the site and mark the fault restored." />
      {!data.monitor_enabled && <NextStep tone="warn">The Link Monitor is switched off (AI Agents → Settings), so only faults logged by hand appear here.</NextStep>}

      <motion.div variants={list} className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Tile label="Down now" value={n('DOWN')} sub="open ticket, not answering" icon={Siren} tone="bad" />
        <Tile label="Going down" value={n('GRACE')} sub={`alert after ${data.grace_minutes} min`} icon={Timer} tone="warn" />
        <Tile label="Tickets to close" value={n('CHECK')} sub="link answers again" icon={BellRing} />
        <Tile label="Restored (30 days)" value={data.stats.restored_30d} sub={data.stats.restored_30d ? `avg ${fmtMins(data.stats.avg_restore_min)} to restore` : 'no outages'} icon={CircleCheck} />
        <Tile label="Links monitored" value={data.stats.monitored} sub="live static-IP sites" icon={Activity} />
      </motion.div>

      <PillTabs value={tab} onChange={setTab} options={[
        { id: 'OPEN', label: 'All open', count: data.open.length },
        { id: 'DOWN', label: 'Down', count: n('DOWN') },
        { id: 'GRACE', label: 'Going down', count: n('GRACE') },
        { id: 'CHECK', label: 'To close', count: n('CHECK') },
        { id: 'HISTORY', label: 'Restored · 30 days', count: data.recent.length }
      ]} />

      <motion.div variants={rise}>
        {tab !== 'HISTORY' ? (
          <Table rowKey="site_id" rows={open} onRowClick={(r) => setSiteId(r.site_id)}
            empty={data.open.length ? 'Nothing in this group.' : 'All links are up — no open tickets.'}
            columns={[
              { key: 'state', label: 'Status', render: (r) => <div className="space-y-1"><StatusBadge tone={STATE[r.alert_state].tone}>{STATE[r.alert_state].label}</StatusBadge><p className="max-w-[170px] text-[11px] leading-snug text-subtle">{STATE[r.alert_state].hint}</p></div> },
              { key: 'site', label: 'Site / client', render: (r) => <div><p className="font-semibold text-ink"><Code>{r.code}</Code> {r.site_name}</p><p className="text-[11px] text-muted">{r.customer_name}</p></div> },
              { key: 'isp', label: 'ISP · circuit', render: (r) => <div className="text-xs"><p className="font-medium text-ink-2">{r.isp_name || '—'}</p><p className="text-muted">{r.circuit_id || '—'}</p></div> },
              { key: 'ip', label: 'IP pinged', render: (r) => {
                const t = linkTarget(r);
                const wan = (r.wan_ip || '').split('/')[0];
                return (
                  <div className="text-xs">
                    <p>{t.ip || '—'} {t.source && <span className={t.source === 'WAN' ? 'text-[#B26B00]' : 'text-muted'} title={t.source === 'WAN' ? 'No static IP recorded — the WAN IP is pinged' : undefined}>({LINK_TARGET_LABEL[t.source]})</span>}</p>
                    {t.source !== 'WAN' && wan && <p className="text-muted">WAN {wan}</p>}
                    <p className="text-muted">{r.monitored ? (r.link_checked_at ? `checked ${since(r.link_checked_at)} ago` : 'not checked yet') : 'not monitored'}</p>
                  </div>
                );
              } },
              { key: 'since', label: 'Down for', render: (r) => { const from = r.reported_at || r.link_down_since; return <div className="text-xs"><p className={`font-semibold tnum ${r.alert_state === 'DOWN' ? 'text-[#C0283C]' : r.alert_state === 'GRACE' ? 'text-[#B26B00]' : 'text-ink-2'}`}>{since(from)}</p><p className="text-muted">since {formatDateTime(from)}</p></div>; } },
              { key: 'ticket', label: 'Ticket', render: (r) => (r.fault_id ? (
                <div className="text-xs">
                  <p className="font-medium text-ink-2">{r.docket_no ? `Docket ${r.docket_no}` : <span className="text-[#B26B00]">No ISP docket yet</span>}</p>
                  <p className="text-muted">{r.auto_detected ? 'Auto-detected' : `Logged by ${r.reported_by_name || '—'}`}{r.emails_sent ? ` · ${r.emails_sent} email${r.emails_sent === 1 ? '' : 's'}` : ''}</p>
                </div>
              ) : <span className="text-xs text-muted">Opens after {data.grace_minutes} min</span>) },
              { key: 'act', label: '', render: (r) => (
                <div className="flex justify-end gap-1.5">
                  {deliver && r.fault_id && <Button size="sm" variant="ghost" title="Add / change the ISP docket number" onClick={(e) => { e.stopPropagation(); setDocket(r); }}><Hash className="h-3.5 w-3.5" /></Button>}
                  {admin && r.monitored && (
                    <Button size="sm" variant="ghost" title="Check this link now" disabled={check.isPending && check.variables === r.site_id} onClick={(e) => { e.stopPropagation(); check.mutate(r.site_id); }}>
                      {check.isPending && check.variables === r.site_id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                    </Button>
                  )}
                </div>
              ) }
            ]} />
        ) : (
          <Card>
            <CardTitle>Restored in the last 30 days</CardTitle>
            <div className="mt-3">
              <Table rowKey="id" rows={data.recent} onRowClick={(r) => setSiteId(r.site_id)} empty="No outages in the last 30 days." columns={[
                { key: 'site', label: 'Site / client', render: (r) => <div><p className="font-semibold text-ink"><Code>{r.code}</Code> {r.site_name}</p><p className="text-[11px] text-muted">{r.customer_name}</p></div> },
                { key: 'isp', label: 'ISP', render: (r) => <span className="text-xs">{r.isp_name || '—'}{r.docket_no && <span className="block text-muted">Docket {r.docket_no}</span>}</span> },
                { key: 'down', label: 'Down', render: (r) => <span className="text-xs">{formatDateTime(r.reported_at)}</span> },
                { key: 'up', label: 'Restored', render: (r) => <span className="text-xs">{formatDateTime(r.restored_at)}</span> },
                { key: 'dur', label: 'Downtime', render: (r) => <span className="text-xs font-semibold tnum">{fmtMins(r.duration_sec / 60)}</span> },
                { key: 'cause', label: 'Cause', render: (r) => <span className="block max-w-[260px] text-xs text-muted">{r.cause || '—'}<span className="block text-[11px] text-subtle">{r.auto_detected ? 'Auto-detected' : 'Logged by hand'}{r.restored_by_name ? ` · closed by ${r.restored_by_name}` : ''}</span></span> }
              ]} />
            </div>
          </Card>
        )}
      </motion.div>

      <SiteDrawer id={siteId} onClose={() => setSiteId(null)} />
      <DocketModal row={docket} onClose={() => setDocket(null)} />
    </motion.div>
  );
};

export default LinkAlertsPage;
