import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../api/api_client.dart';
import '../../api/lookups.dart';
import '../../state/auth_state.dart';
import '../../widgets/actions.dart';
import '../../widgets/common.dart';
import '../../widgets/documents_panel.dart';
import '../../widgets/status.dart';
import '../site360_screen.dart';
import 'finalize_price.dart';
import 'request_form.dart';
import 'survey_form.dart';

const _steps = ['NEW', 'ASSIGNED', 'SURVEY_DONE', 'PRICE_FINALIZED', 'COMPLETED'];
const _stepLabels = ['Logged', 'Assigned', 'Surveyed', 'Priced', 'Quote'];

/// One feasibility request with every action the user's role allows
/// (same status rules as feasibility.routes.js).
class FeasibilityDetailScreen extends StatefulWidget {
  const FeasibilityDetailScreen({super.key, required this.id});
  final String id;

  @override
  State<FeasibilityDetailScreen> createState() => _FeasibilityDetailScreenState();
}

class _FeasibilityDetailScreenState extends State<FeasibilityDetailScreen> {
  Key _reload = UniqueKey();
  Map<String, dynamic>? _f;

  void _refresh() => setState(() => _reload = UniqueKey());
  ApiClient get _api => context.read<ApiClient>();

  bool _owner(AuthState auth, Map f) => !auth.ownsOnly || f['assigned_to'] == auth.userId;

  Future<void> _assign(Map f) async {
    final users = await runAction(context, () => _api.surveyors());
    if (users == null || !mounted) return;
    final u = await pickFrom<Map<String, dynamic>>(context, 'Assign surveyor', users, (u) => '${u['name']}',
        subtitle: (u) => [statusLabel(u['role']), u['zone']].whereType<String>().join(' · '));
    if (u == null || !mounted) return;
    final r = await runAction(context, () => _api.post('/feasibility/${f['id']}/assign', {'assignedTo': u['id']}),
        success: 'Assigned to ${u['name']}');
    if (r != null) _refresh();
  }

  Future<void> _complete(Map f) async {
    if (!await confirm(context, 'Complete feasibility?',
        message: 'A quote is created in Commercial with the finalised price.', ok: 'Complete')) {
      return;
    }
    if (!mounted) return;
    final r = await runAction(context, () => _api.post('/feasibility/${f['id']}/complete', {}), success: 'Quote created');
    if (r != null) _refresh();
  }

  Future<void> _stop(Map f) async {
    final outcome = await pickFrom<(String, String)>(
        context, 'Stop this request', const [('NOT_FEASIBLE', 'Not feasible'), ('CANCELLED', 'Cancelled by client')], (o) => o.$2);
    if (outcome == null || !mounted) return;
    final reason = await askText(context, outcome.$2, label: 'Reason *', minLength: 3, ok: 'Stop request');
    if (reason == null || !mounted) return;
    final r = await runAction(context, () => _api.post('/feasibility/${f['id']}/stop', {'outcome': outcome.$1, 'reason': reason}),
        success: 'Request stopped');
    if (r != null) _refresh();
  }

  Future<void> _open(Widget page) async {
    final changed = await Navigator.push<bool>(context, MaterialPageRoute(builder: (_) => page));
    if (changed == true) _refresh();
  }

  List<Widget> _actions(AuthState auth, Map<String, dynamic> f) {
    final s = '${f['status']}';
    final out = <Widget>[];
    void add(String label, IconData icon, VoidCallback onTap, {bool primary = false}) => out.add(primary
        ? FilledButton.icon(onPressed: onTap, icon: Icon(icon), label: Text(label))
        : OutlinedButton.icon(onPressed: onTap, icon: Icon(icon), label: Text(label)));

    if (auth.can('feasibility.survey') && _owner(auth, f) && ['ASSIGNED', 'SURVEY_DONE'].contains(s)) {
      add(s == 'ASSIGNED' ? 'Record survey' : 'Edit survey', Icons.fact_check_outlined, () => _open(SurveyFormScreen(feasibility: f)),
          primary: s == 'ASSIGNED');
    }
    if (auth.can('feasibility.finalize') && ['SURVEY_DONE', 'PRICE_FINALIZED'].contains(s)) {
      add(s == 'SURVEY_DONE' ? 'Finalise price' : 'Change price', Icons.currency_rupee, () => _open(FinalizePriceScreen(feasibility: f)),
          primary: s == 'SURVEY_DONE');
    }
    if (auth.can('feasibility.finalize') && s == 'PRICE_FINALIZED') {
      add('Complete → quote', Icons.task_alt, () => _complete(f), primary: true);
    }
    if (auth.can('feasibility.assign') && ['NEW', 'ASSIGNED', 'SURVEY_DONE'].contains(s)) {
      add(s == 'NEW' ? 'Assign surveyor' : 'Reassign', Icons.person_add_alt, () => _assign(f), primary: s == 'NEW');
    }
    if (auth.can('feasibility.create') && _owner(auth, f) && ['NEW', 'ASSIGNED', 'SURVEY_DONE'].contains(s)) {
      add('Edit request', Icons.edit_outlined, () => _open(RequestFormScreen(request: f)));
    }
    if ((auth.can('feasibility.finalize') || auth.can('feasibility.assign')) && ['NEW', 'ASSIGNED', 'SURVEY_DONE', 'PRICE_FINALIZED'].contains(s)) {
      add('Stop', Icons.block, () => _stop(f));
    }
    return out;
  }

  @override
  Widget build(BuildContext context) {
    final auth = context.watch<AuthState>();
    return Scaffold(
      appBar: AppBar(
        title: Text('${_f?['code'] ?? 'Feasibility'}'),
        actions: [
          if (_f != null)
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
          final d = await _api.one('/feasibility/${widget.id}');
          if (mounted) setState(() => _f = d);
          return d;
        },
        builder: (context, f) {
          final options = (f['options'] as List?) ?? [];
          final stopped = ['NOT_FEASIBLE', 'CANCELLED'].contains(f['status']);
          final step = _steps.indexOf('${f['status']}');
          final actions = _actions(auth, f);
          final t = Theme.of(context);
          return ListView(
            physics: const AlwaysScrollableScrollPhysics(),
            padding: const EdgeInsets.only(bottom: 32),
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 16, 16, 4),
                child: Row(children: [
                  Expanded(child: Text('${f['site_name']}', style: t.textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w700))),
                  StatusChip(f['status']),
                ]),
              ),
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 16),
                child: Text('${f['customer_name']}${f['order_code'] != null ? ' · ${f['order_code']}' : ''}'),
              ),
              if (!stopped) _Stepper(current: step),
              if (stopped)
                Card(
                  color: t.colorScheme.errorContainer,
                  margin: const EdgeInsets.all(16),
                  child: ListTile(title: Text('${statusLabel(f['status'])}: ${f['stop_reason'] ?? ''}')),
                ),
              if (actions.isNotEmpty)
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 16, 16, 0),
                  child: Wrap(spacing: 8, runSpacing: 8, children: actions),
                ),
              const SectionTitle('Site'),
              InfoRow('Address', f['address'], icon: Icons.directions, onTap: () => openMap(context, f)),
              InfoRow('City / PIN', [f['city'], f['pincode']].whereType<String>().join(' · ')),
              InfoRow('Bandwidth', '${f['bandwidth_mbps']} Mbps · ${statusLabel(f['medium'])}'),
              InfoRow('Link', '${statusLabel(f['link_role'])}${(f['static_ip_count'] ?? 0) > 0 ? ' · ${f['static_ip_count']} static IP(s)' : ''}'),
              InfoRow('Client site ref', f['client_site_ref']),
              InfoRow('Site contact', [f['site_contact_name'], f['site_contact_phone']].whereType<String>().join(' · '),
                  icon: f['site_contact_phone'] == null ? null : Icons.call,
                  onTap: f['site_contact_phone'] == null ? null : () => callPhone(context, f['site_contact_phone'] as String)),
              InfoRow('Requested by', [f['requester_name'], f['requester_phone']].whereType<String>().join(' · '),
                  onTap: f['requester_phone'] == null ? null : () => callPhone(context, f['requester_phone'] as String)),
              InfoRow('Surveyor', f['assigned_name']),
              InfoRow('Logged', '${shortDate(f['created_at'])} by ${f['created_by_name'] ?? '-'} via ${statusLabel(f['source_channel'])}'),
              if (f['quote_code'] != null) InfoRow('Quote', '${f['quote_code']} · ${statusLabel(f['quote_status'])}'),
              if (f['nearest_pop_m'] != null || (f['survey_notes'] ?? '').toString().isNotEmpty) ...[
                const SectionTitle('Survey'),
                InfoRow('Nearest POP', f['nearest_pop_m'] == null ? null : '${f['nearest_pop_m']} m'),
                InfoRow('Notes', f['survey_notes']),
                InfoRow('Surveyed', f['surveyed_at'] == null ? null : dateTime(f['surveyed_at'])),
              ],
              SectionTitle('ISP options', trailing: Text('${options.length}')),
              if (options.isEmpty) const EmptyNote('No survey yet.'),
              for (final o in options.cast<Map>())
                ListTile(
                  leading: Icon(o['is_feasible'] == true ? Icons.check_circle : Icons.cancel,
                      color: o['is_feasible'] == true ? Colors.green.shade700 : t.colorScheme.error),
                  title: Row(children: [
                    Expanded(child: Text('${o['vendor_name']}')),
                    if (o['id'] == f['selected_option_id']) const StatusChip('WON', label: 'Selected'),
                  ]),
                  subtitle: Text(o['is_feasible'] == true
                      ? [
                          'MRC ${money(o['vendor_mrc'])} · OTC ${money(o['vendor_otc'])}',
                          if ((num.tryParse('${o['vendor_ip_mrc']}') ?? 0) > 0) 'IP ${money(o['vendor_ip_mrc'])}/mo',
                          [if (o['medium'] != null) '${o['medium']}', if (o['distance_m'] != null) '${o['distance_m']} m',
                            if (o['lead_time_days'] != null) '${o['lead_time_days']} days'].join(' · '),
                          if ((o['remarks'] ?? '').toString().isNotEmpty) '${o['remarks']}',
                        ].where((s) => s.isNotEmpty).join('\n')
                      : 'Not feasible: ${o['remarks'] ?? ''}'),
                ),
              if (f['selected_option_id'] != null && f['final_client_mrc'] != null) ...[
                const SectionTitle('Client price'),
                InfoRow('MRC', money(f['final_client_mrc'])),
                InfoRow('OTC', money(f['final_client_otc'])),
                if ((num.tryParse('${f['final_client_ip_mrc']}') ?? 0) > 0) InfoRow('IP MRC', money(f['final_client_ip_mrc'])),
              ],
              if ((f['raw_message'] ?? '').toString().isNotEmpty)
                ExpansionTile(
                  title: const Text('Original message'),
                  children: [Padding(padding: const EdgeInsets.all(16), child: SelectableText('${f['raw_message']}'))],
                ),
              DocumentsPanel(entityType: 'FEASIBILITY', entityId: widget.id),
            ],
          );
        },
      ),
    );
  }
}

class _Stepper extends StatelessWidget {
  const _Stepper({required this.current});
  final int current;

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 16, 16, 0),
      child: Row(children: [
        for (var i = 0; i < _stepLabels.length; i++)
          Expanded(
            child: Column(children: [
              CircleAvatar(
                radius: 12,
                backgroundColor: i <= current ? cs.primary : cs.surfaceContainerHighest,
                child: i < current
                    ? Icon(Icons.check, size: 14, color: cs.onPrimary)
                    : Text('${i + 1}', style: TextStyle(fontSize: 11, color: i <= current ? cs.onPrimary : cs.outline)),
              ),
              const SizedBox(height: 4),
              Text(_stepLabels[i], style: TextStyle(fontSize: 10, color: i == current ? cs.primary : cs.outline)),
            ]),
          ),
      ]),
    );
  }
}
