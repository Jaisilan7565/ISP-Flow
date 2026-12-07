import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../api/api_client.dart';
import '../../api/lookups.dart';
import '../../state/auth_state.dart';
import '../../widgets/action_form.dart';
import '../../widgets/actions.dart';
import '../../widgets/common.dart';
import '../../widgets/documents_panel.dart';
import '../../widgets/form_fields.dart';
import '../../widgets/status.dart';
import '../site360_screen.dart';

const _parties = [
  ('CLIENT', 'Client'),
  ('VENDOR', 'ISP / vendor'),
  ('COMPANY', 'Our company (internal)'),
  ('CUSTOMER', 'Customer at site'),
  ('AUTHORITY', 'Authority / permission'),
  ('OTHER', 'Other'),
];

/// One site with every delivery action (site.routes.js): owner, PO, work start,
/// pending items, go-live, faults, renew, disconnect, reconnect, bandwidth change.
class SiteDetailScreen extends StatefulWidget {
  const SiteDetailScreen({super.key, required this.id});
  final String id;

  @override
  State<SiteDetailScreen> createState() => _SiteDetailScreenState();
}

class _SiteDetailScreenState extends State<SiteDetailScreen> {
  Key _reload = UniqueKey();
  Map<String, dynamic>? _s;

  ApiClient get _api => context.read<ApiClient>();
  String get _base => '/sites/${widget.id}';
  void _refresh() => setState(() => _reload = UniqueKey());

  Future<void> _form(String title, List<FSpec> fields, String path, {String? intro, String? success, String saveLabel = 'Save'}) async {
    final ok = await openActionForm(context,
        title: title, fields: fields, intro: intro, success: success, saveLabel: saveLabel, submit: (b) => _api.post('$_base$path', b));
    if (ok) _refresh();
  }

  Future<void> _owner() async {
    final users = await runAction(context, () => _api.surveyors());
    if (users == null || !mounted) return;
    final u = await pickFrom<Map<String, dynamic>>(context, 'Site owner', users, (u) => '${u['name']}', subtitle: (u) => statusLabel(u['role']));
    if (u == null || !mounted) return;
    if (await runAction(context, () => _api.post('$_base/owner', {'ownerId': u['id']}), success: 'Owner set to ${u['name']}') != null) _refresh();
  }

  Future<void> _workStart(Map s, bool manage) async {
    List<Map<String, dynamic>> users = [];
    if (manage) users = await runAction(context, () => _api.surveyors()) ?? [];
    if (!mounted) return;
    await _form('Start ISP work · ${s['code']}', [
      const FSpec('workOrderNo', 'Work order no.', required: true),
      FSpec('workStartDate', 'Work start date', type: FType.date, required: true, initial: todayIso()),
      const FSpec('slaDays', 'Delivery SLA (days)', type: FType.integer, required: true, initial: 30),
      if (manage) FSpec('ownerId', 'Owner', type: FType.choice, initial: s['owner_id'], options: [for (final u in users) ('${u['id']}', '${u['name']}')]),
    ], '/work-start', success: 'Work started');
  }

  Future<void> _resolve(Map b) async {
    final text = await askText(context, 'Resolve pending item', label: 'How was it resolved? *', minLength: 3, ok: 'Resolve');
    if (text == null || !mounted) return;
    if (await runAction(context, () => _api.post('$_base/blockers/${b['id']}/resolve', {'resolution': text}), success: 'Resolved') != null) _refresh();
  }

  Future<void> _restore(Map f) async {
    await _form('Link restored', [
      const FSpec('restoredAt', 'Restored at', type: FType.dateTime, required: true),
      const FSpec('cause', 'Cause / fix', type: FType.multiline, required: true, minLength: 3),
    ], '/faults/${f['id']}/restore', success: 'Link marked restored');
  }

  List<Widget> _actions(AuthState auth, Map s) {
    final st = '${s['status']}';
    final manage = auth.can('implementation.manage');
    final deliver = manage || auth.can('implementation.execute');
    final owner = !auth.ownsOnly || s['owner_id'] == auth.userId;
    final out = <Widget>[];
    void add(String label, IconData icon, VoidCallback onTap, {bool primary = false}) => out.add(primary
        ? FilledButton.icon(onPressed: onTap, icon: Icon(icon), label: Text(label))
        : OutlinedButton.icon(onPressed: onTap, icon: Icon(icon), label: Text(label)));

    if (manage && ['AWAITING_PO', 'PO_RECEIVED'].contains(st)) {
      add(st == 'AWAITING_PO' ? 'Record PO' : 'Edit PO', Icons.receipt_outlined, () => _form('Client PO · ${s['code']}', [
            FSpec('poNumber', 'PO number', required: true, initial: s['po_number']),
            FSpec('poDate', 'PO date', type: FType.date, required: true, initial: (s['po_date'] ?? todayIso()).toString().split('T').first),
            FSpec('poValue', 'PO value ₹', type: FType.number, required: true, initial: s['po_value']),
          ], '/po', success: 'PO recorded'), primary: st == 'AWAITING_PO');
    }
    if (deliver && owner && st == 'PO_RECEIVED') add('Start work', Icons.construction, () => _workStart(s, manage), primary: true);
    if (deliver && owner && st == 'WORK_STARTED') {
      add('Mark live', Icons.check_circle_outline, () => _form('Go live · ${s['code']}', [
            FSpec('liveDate', 'Live date', type: FType.date, required: true, initial: todayIso()),
            const FSpec('circuitId', 'Circuit ID', required: true),
            const FSpec('wanIp', 'WAN IP (e.g. 10.1.1.2/30)', required: true),
            const FSpec('subnetMask', 'Subnet mask'),
            const FSpec('gatewayIp', 'Gateway IP'),
            const FSpec('primaryDns', 'Primary DNS'),
            const FSpec('secondaryDns', 'Secondary DNS'),
            if (((s['static_ip_count'] as num?) ?? 0) > 0) const FSpec('staticIpBlock', 'Static IP block (e.g. 103.21.4.8/29)', required: true),
            const FSpec('latencyMs', 'Latency (ms)', type: FType.number),
            const FSpec('packetLossPct', 'Packet loss %', type: FType.number),
            const FSpec('mrtgUrl', 'MRTG / graph URL'),
            FSpec('atSignoffDate', 'AT sign-off date', type: FType.date, required: true, initial: todayIso()),
            const FSpec('atSignedBy', 'AT signed by', required: true),
            const FSpec('remarks', 'Remarks', type: FType.multiline),
          ], '/live', intro: 'Upload the AT sign-off document below after going live.', success: 'Site is live', saveLabel: 'Mark live'), primary: true);
    }
    if (deliver && owner && ['WORK_STARTED', 'BLOCKED'].contains(st)) {
      add('Pending item', Icons.pause_circle_outline, () => _form('Raise pending item', [
            const FSpec('party', 'Pending with', type: FType.choice, required: true, options: _parties),
            const FSpec('reason', 'What is pending?', type: FType.multiline, required: true, minLength: 3),
          ], '/blockers', success: 'Pending item raised'));
    }
    if (deliver && owner && st == 'LIVE' && s['open_fault'] == null) {
      add('Report link down', Icons.signal_wifi_connected_no_internet_4, () => _form('Link down · ${s['code']}', [
            const FSpec('reportedAt', 'Went down at', type: FType.dateTime, required: true),
            const FSpec('docketNo', 'ISP docket / complaint no.'),
            const FSpec('description', 'What happened?', type: FType.multiline, required: true, minLength: 3),
          ], '/faults', success: 'Fault reported'));
    }
    if (manage && st == 'LIVE') {
      add('Renew contract', Icons.autorenew, () => _form('Renew contract', [
            const FSpec('extendMonths', 'Extend by (months)', type: FType.integer, required: true, initial: 12),
            const FSpec('poNumber', 'New PO number'),
            const FSpec('poDate', 'PO date', type: FType.date),
            const FSpec('remarks', 'Remarks', type: FType.multiline),
          ], '/renew', success: 'Contract renewed'));
      add('Disconnect', Icons.link_off, () => _form('Disconnect ${s['code']}', [
            FSpec('disconnectDate', 'Disconnect date', type: FType.date, required: true, initial: todayIso()),
            const FSpec('reason', 'Reason', type: FType.multiline, required: true, minLength: 3),
          ], '/disconnect', intro: 'Billing stops from this date.', success: 'Site disconnected', saveLabel: 'Disconnect'));
    }
    if (auth.can('commercial.manage') && st == 'LIVE') {
      add('Change bandwidth / price', Icons.speed, () => _form('Bandwidth / price change', [
            FSpec('bandwidthMbps', 'New bandwidth (Mbps)', type: FType.integer, required: true, initial: s['bandwidth_mbps']),
            FSpec('clientMrc', 'New client MRC ₹', type: FType.number, required: true, initial: s['client_mrc']),
            FSpec('clientIpMrc', 'New client IP ₹/mo', type: FType.number, initial: s['client_ip_mrc']),
            FSpec('vendorMrc', 'New ISP MRC ₹', type: FType.number, required: true, initial: s['vendor_mrc']),
            FSpec('vendorIpMrc', 'New ISP IP ₹/mo', type: FType.number, initial: s['vendor_ip_mrc']),
            const FSpec('fromCycle', 'From bill cycle no. (blank = next)', type: FType.integer),
            const FSpec('poNumber', 'Revised PO number'),
            const FSpec('reason', 'Reason', type: FType.multiline, required: true, minLength: 3),
          ], '/revisions', success: 'Change recorded'));
    }
    if (manage && st == 'TERMINATED') {
      add('Reconnect', Icons.link, () => _form('Reconnect ${s['code']}', [
            FSpec('reconnectDate', 'Reconnect date', type: FType.date, required: true, initial: todayIso()),
            const FSpec('reason', 'Reason', type: FType.multiline, required: true, minLength: 3),
            const FSpec('reconnectCharge', 'Reconnection charge to client ₹', type: FType.number, initial: 0),
            const FSpec('reconnectVendorCharge', 'ISP reconnection charge ₹', type: FType.number, initial: 0),
            const FSpec('contractMonths', 'Restart contract for (months, blank = keep)', type: FType.integer),
            const FSpec('circuitId', 'New circuit ID'),
          ], '/reconnect', success: 'Site reconnected', saveLabel: 'Reconnect'), primary: true);
    }
    if (manage && !['LIVE', 'TERMINATED'].contains(st)) add('Change owner', Icons.person_outline, _owner);
    return out;
  }

  @override
  Widget build(BuildContext context) {
    final auth = context.watch<AuthState>();
    return Scaffold(
      appBar: AppBar(
        title: Text('${_s?['code'] ?? 'Site'}'),
        actions: [
          IconButton(
            tooltip: 'Site 360',
            icon: const Icon(Icons.account_tree_outlined),
            onPressed: () => Navigator.push(context, MaterialPageRoute(builder: (_) => Site360Screen(id: widget.id))),
          ),
        ],
      ),
      body: AsyncView<Map<String, dynamic>>(
        key: _reload,
        load: () async {
          final d = await _api.one(_base);
          if (mounted) setState(() => _s = d);
          return d;
        },
        builder: (context, s) {
          final t = Theme.of(context);
          final blockers = ((s['blockers'] as List?) ?? []).cast<Map>();
          final faults = ((s['faults'] as List?) ?? []).cast<Map>();
          final revisions = ((s['revisions'] as List?) ?? []).cast<Map>();
          final openFault = s['open_fault'] as Map?;
          final actions = _actions(auth, s);
          final deliver = auth.can('implementation.manage') || auth.can('implementation.execute');
          final owner = !auth.ownsOnly || s['owner_id'] == auth.userId;
          return ListView(
            physics: const AlwaysScrollableScrollPhysics(),
            padding: const EdgeInsets.only(bottom: 32),
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 16, 16, 4),
                child: Row(children: [
                  Expanded(child: Text('${s['site_name']}', style: t.textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w700))),
                  StatusChip(s['status']),
                ]),
              ),
              Padding(padding: const EdgeInsets.symmetric(horizontal: 16), child: Text('${s['customer_name']} · ${s['vendor_name']}')),
              if (openFault != null)
                Card(
                  color: t.colorScheme.errorContainer,
                  margin: const EdgeInsets.fromLTRB(16, 12, 16, 0),
                  child: ListTile(
                    leading: Icon(Icons.warning_amber, color: t.colorScheme.onErrorContainer),
                    title: Text('Link down since ${dateTime(openFault['reported_at'])}'),
                    subtitle: Text('${openFault['docket_no'] != null ? 'Docket ${openFault['docket_no']} · ' : ''}${openFault['description'] ?? ''}'),
                    trailing: deliver && owner ? TextButton(onPressed: () => _restore(openFault), child: const Text('Restored')) : null,
                  ),
                ),
              if (actions.isNotEmpty)
                Padding(padding: const EdgeInsets.fromLTRB(16, 16, 16, 0), child: Wrap(spacing: 8, runSpacing: 8, children: actions)),
              const SectionTitle('Site'),
              InfoRow('Address', s['address'], icon: Icons.directions, onTap: () => openMap(context, s)),
              InfoRow('Bandwidth', '${s['bandwidth_mbps']} Mbps'),
              InfoRow('Owner', s['owner_name']),
              InfoRow('Order', [s['order_code'], s['order_client_ref']].whereType<String>().join(' · ')),
              InfoRow('Quote', s['quote_code']),
              if (s['client_mrc'] != null) InfoRow('Client', '${money(s['client_mrc'])}/mo · OTC ${money(s['client_otc'])}'),
              if (s['vendor_mrc'] != null) InfoRow('ISP cost', '${money(s['vendor_mrc'])}/mo · OTC ${money(s['vendor_otc'])}'),
              InfoRow('Contract', '${s['contract_months']} months${s['contract_end'] != null ? ' · ends ${shortDate(s['contract_end'])}' : ''}'
                  '${s['contract_days_left'] != null ? ' (${s['contract_days_left']} days left)' : ''}'),
              const SectionTitle('PO & delivery'),
              InfoRow('PO', s['po_number'] == null ? null : '${s['po_number']} · ${shortDate(s['po_date'])}${s['po_value'] != null ? ' · ${money(s['po_value'])}' : ''}'),
              InfoRow('Work order', s['work_order_no']),
              InfoRow('Work started', s['work_start_date'] == null ? null : shortDate(s['work_start_date'])),
              InfoRow('Target live', s['target_live_date'] == null ? null : '${shortDate(s['target_live_date'])} (${s['sla_days']} days SLA)'
                  '${s['sla_overdue'] == true ? ' · OVERDUE' : ''}'),
              if (s['live_date'] != null) ...[
                const SectionTitle('Live link'),
                InfoRow('Live since', shortDate(s['live_date'])),
                InfoRow('Uptime (30 days)', s['uptime_30d'] == null ? null : '${s['uptime_30d']}%'),
                InfoRow('Circuit ID', s['circuit_id']),
                InfoRow('WAN IP', s['wan_ip']),
                InfoRow('Gateway', s['gateway_ip']),
                InfoRow('DNS', [s['primary_dns'], s['secondary_dns']].whereType<String>().join(', ')),
                if (s['static_ip_block'] != null) InfoRow('Static IPs', s['static_ip_block']),
                InfoRow('AT sign-off', s['at_signoff_date'] == null ? null : '${shortDate(s['at_signoff_date'])} by ${s['at_signed_by'] ?? '-'}'),
                if (s['mrtg_url'] != null) InfoRow('MRTG', s['mrtg_url'], onTap: () => openLink(context, '${s['mrtg_url']}')),
              ],
              if (blockers.isNotEmpty) ...[
                const SectionTitle('Pending items'),
                for (final b in blockers)
                  ListTile(
                    leading: Icon(b['resolved_at'] == null ? Icons.pause_circle : Icons.check_circle,
                        color: b['resolved_at'] == null ? t.colorScheme.error : Colors.green.shade700),
                    title: Text('${statusLabel(b['party'])}: ${b['reason']}'),
                    subtitle: Text(b['resolved_at'] == null
                        ? 'Open ${b['days_pending']} day(s) · raised by ${b['raised_by_name'] ?? '-'}'
                        : 'Resolved ${shortDate(b['resolved_at'])}: ${b['resolution'] ?? ''}'),
                    trailing: b['resolved_at'] == null && deliver && owner
                        ? TextButton(onPressed: () => _resolve(b), child: const Text('Resolve'))
                        : null,
                  ),
              ],
              if (faults.isNotEmpty) ...[
                const SectionTitle('Faults'),
                for (final f in faults)
                  ListTile(
                    dense: true,
                    leading: Icon(f['restored_at'] == null ? Icons.error : Icons.check, color: f['restored_at'] == null ? t.colorScheme.error : null),
                    title: Text('${dateTime(f['reported_at'])} · ${f['description']}'),
                    subtitle: Text(f['restored_at'] == null
                        ? 'Still down (${f['down_minutes']} min)'
                        : 'Restored ${dateTime(f['restored_at'])} · ${f['down_minutes']} min · ${f['cause'] ?? ''}'),
                  ),
              ],
              if (revisions.isNotEmpty) ...[
                const SectionTitle('Bandwidth / price changes'),
                for (final r in revisions)
                  ListTile(
                    dense: true,
                    title: Text('From cycle ${r['from_cycle']}: ${r['old_bandwidth_mbps'] ?? '-'} → ${r['new_bandwidth_mbps'] ?? '-'} Mbps'),
                    subtitle: Text('${r['reason'] ?? ''}${r['new_client_mrc'] != null ? ' · client ${money(r['new_client_mrc'])}/mo' : ''}'),
                  ),
              ],
              DocumentsPanel(entityType: 'SITE', entityId: widget.id, onChanged: _refresh),
            ],
          );
        },
      ),
    );
  }
}
