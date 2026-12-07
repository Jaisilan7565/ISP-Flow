import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../api/api_client.dart';
import '../../state/auth_state.dart';
import '../../widgets/action_form.dart';
import '../../widgets/actions.dart';
import '../../widgets/common.dart';
import '../../widgets/form_fields.dart';
import '../../widgets/status.dart';
import '../site360_screen.dart';

const _types = [('ISP', 'ISP'), ('PARTNER', 'Partner'), ('CONTRACTOR', 'Contractor')];

/// Add or edit an ISP / vendor (POST or PUT /admin/vendors). Returns true when saved.
Future<bool> editVendor(BuildContext context, [Map? v]) {
  final api = context.read<ApiClient>();
  return openActionForm(
    context,
    title: v == null ? 'New ISP / vendor' : 'Edit ${v['name']}',
    success: serverMessage,
    fields: [
      FSpec('name', 'Name', required: true, initial: v?['name']),
      FSpec('vendorType', 'Type', type: FType.choice, required: true, options: _types, initial: v?['vendor_type'] ?? 'ISP'),
      FSpec('contactName', 'Contact person', initial: v?['contact_name']),
      FSpec('contactPhone', 'Contact phone', type: FType.phone, initial: v?['contact_phone']),
      FSpec('contactEmail', 'Contact email', type: FType.email, initial: v?['contact_email']),
      FSpec('gstin', 'GSTIN', initial: v?['gstin'], validator: vGstin),
      FSpec('paymentTermsDays', 'Payment terms (days)', type: FType.integer, initial: v?['payment_terms_days']),
      FSpec('bankDetails', 'Bank details', type: FType.multiline, initial: v?['bank_details']),
      FSpec('address', 'Address', type: FType.multiline, initial: v?['address']),
      FSpec('city', 'City', initial: v?['city']),
      FSpec('state', 'State', initial: v?['state']),
      FSpec('pincode', 'Pincode', initial: v?['pincode'], validator: vPincode),
      FSpec('mapsUrl', 'Google Maps link', initial: v?['maps_url']),
      FSpec('notes', 'Notes', type: FType.multiline, initial: v?['notes']),
      if (v != null) FSpec('isActive', 'Active', type: FType.toggle, initial: v['is_active'] != false),
    ],
    submit: (b) => v == null ? api.post('/admin/vendors', b) : api.put('/admin/vendors/${v['id']}', b),
  );
}

/// ISPs & vendors master list.
class VendorsScreen extends StatefulWidget {
  const VendorsScreen({super.key});

  @override
  State<VendorsScreen> createState() => _VendorsScreenState();
}

class _VendorsScreenState extends State<VendorsScreen> {
  String _type = 'ISP';
  String _q = '';
  Key _reload = UniqueKey();

  void _refresh() => setState(() => _reload = UniqueKey());

  @override
  Widget build(BuildContext context) {
    final api = context.read<ApiClient>();
    final canManage = context.watch<AuthState>().can('masters.manage');
    return Scaffold(
      floatingActionButton: canManage
          ? FloatingActionButton.extended(
              onPressed: () async {
                if (await editVendor(context)) _refresh();
              },
              icon: const Icon(Icons.add),
              label: const Text('Vendor'))
          : null,
      body: Column(children: [
        FilterBar<String>(
          options: const [..._types, ('ALL', 'All')],
          value: _type,
          onChanged: (v) => setState(() {
            _type = v;
            _reload = UniqueKey();
          }),
        ),
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 0, 12, 4),
          child: TextField(
            decoration: const InputDecoration(prefixIcon: Icon(Icons.search), hintText: 'Name, city, contact', isDense: true, border: OutlineInputBorder()),
            onChanged: (v) => setState(() => _q = v.trim().toLowerCase()),
          ),
        ),
        Expanded(
          child: AsyncView<List<Map<String, dynamic>>>(
            key: _reload,
            load: () => api.list('/admin/vendors', query: _type == 'ALL' ? null : {'type': _type}),
            builder: (context, all) {
              final list = _q.isEmpty
                  ? all
                  : all.where((v) => '${v['name']} ${v['city']} ${v['contact_name']}'.toLowerCase().contains(_q)).toList();
              return ListView.builder(
                physics: const AlwaysScrollableScrollPhysics(),
                padding: const EdgeInsets.only(bottom: 90),
                itemCount: list.isEmpty ? 1 : list.length,
                itemBuilder: (context, i) {
                  if (list.isEmpty) return EmptyNote(all.isEmpty ? 'None yet.' : 'No match.');
                  final v = list[i];
                  return ListTile(
                    leading: Icon(v['vendor_type'] == 'ISP' ? Icons.router_outlined : (v['vendor_type'] == 'PARTNER' ? Icons.handshake_outlined : Icons.engineering_outlined)),
                    title: Text('${v['name']}${v['is_active'] == false ? ' (inactive)' : ''}'),
                    subtitle: Text([statusLabel(v['vendor_type']), v['city'], v['used_in']].where((s) => s != null && '$s'.isNotEmpty).join(' · ')),
                    onTap: () async {
                      await Navigator.push(context, MaterialPageRoute(builder: (_) => VendorDetailScreen(id: '${v['id']}')));
                      _refresh();
                    },
                  );
                },
              );
            },
          ),
        ),
      ]),
    );
  }
}

/// One ISP / vendor: summary, sites, faults, its bills to us, payouts, surveys.
class VendorDetailScreen extends StatefulWidget {
  const VendorDetailScreen({super.key, required this.id});
  final String id;

  @override
  State<VendorDetailScreen> createState() => _VendorDetailScreenState();
}

class _VendorDetailScreenState extends State<VendorDetailScreen> {
  Key _reload = UniqueKey();
  Map<String, dynamic>? _v;

  ApiClient get _api => context.read<ApiClient>();
  void _refresh() => setState(() => _reload = UniqueKey());

  Future<void> _addBill(List<Map> sites) async {
    final ok = await openActionForm(
      context,
      title: 'ISP bill received',
      intro: 'The bill is checked against the ISP cost booked for that period.',
      success: serverMessage,
      fields: [
        const FSpec('billNumber', 'Bill number', required: true),
        FSpec('billDate', 'Bill date', type: FType.date, required: true, initial: todayIso()),
        const FSpec('periodFrom', 'Period from', type: FType.date, required: true),
        const FSpec('periodTo', 'Period to', type: FType.date, required: true),
        const FSpec('amount', 'Amount before GST ₹', type: FType.number, required: true),
        const FSpec('gstAmount', 'GST ₹', type: FType.number, initial: 0),
        FSpec('siteId', 'Site (blank = whole bill)', type: FType.choice, options: [
          for (final s in sites.where((s) => s['relation'] == 'ISP')) ('${s['id']}', '${s['code']} · ${s['site_name']}'),
        ]),
        const FSpec('notes', 'Notes', type: FType.multiline),
      ],
      submit: (b) => _api.post('/admin/vendors/${widget.id}/bills', b),
    );
    if (ok) _refresh();
  }

  Future<void> _deleteBill(Map b) async {
    if (!await confirm(context, 'Delete bill ${b['bill_number']}?', ok: 'Delete', danger: true)) return;
    if (!mounted) return;
    if (await runAction(context, () => _api.delete('/admin/vendors/${widget.id}/bills/${b['id']}'), success: serverMessage) != null) _refresh();
  }

  Future<void> _deleteVendor(Map v) async {
    if (!await confirm(context, 'Delete ${v['name']}?', message: 'Only possible when it is not used anywhere. Otherwise mark it inactive.', ok: 'Delete', danger: true)) return;
    if (!mounted) return;
    if (await runAction(context, () => _api.delete('/admin/vendors/${v['id']}'), success: serverMessage) != null && mounted) Navigator.pop(context);
  }

  @override
  Widget build(BuildContext context) {
    final auth = context.watch<AuthState>();
    final v = _v;
    return Scaffold(
      appBar: AppBar(
        title: Text('${v?['name'] ?? 'Vendor'}'),
        actions: [
          if (v != null && auth.can('masters.manage')) ...[
            IconButton(
              tooltip: 'Edit',
              icon: const Icon(Icons.edit_outlined),
              onPressed: () async {
                if (await editVendor(context, v)) _refresh();
              },
            ),
            IconButton(tooltip: 'Delete', icon: const Icon(Icons.delete_outline), onPressed: () => _deleteVendor(v)),
          ],
        ],
      ),
      body: AsyncView<Map<String, dynamic>>(
        key: _reload,
        load: () async {
          final d = await _api.one('/admin/vendors/${widget.id}/overview');
          if (mounted) setState(() => _v = (d['vendor'] as Map).cast<String, dynamic>());
          return d;
        },
        builder: (context, d) {
          final v = (d['vendor'] as Map?) ?? {};
          final s = (d['summary'] as Map?) ?? {};
          final sites = ((d['sites'] as List?) ?? []).cast<Map>();
          final faults = ((d['faults'] as List?) ?? []).cast<Map>();
          final bills = (d['bills'] as List?)?.cast<Map>();
          final payouts = (d['payouts'] as List?)?.cast<Map>();
          final surveys = ((d['surveys'] as List?) ?? []).cast<Map>();
          final t = Theme.of(context);
          return ListView(physics: const AlwaysScrollableScrollPhysics(), padding: const EdgeInsets.only(bottom: 32), children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 16, 16, 4),
              child: Row(children: [
                Expanded(child: Text('${v['name']}', style: t.textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w700))),
                StatusChip(v['vendor_type']),
              ]),
            ),
            const SizedBox(height: 8),
            StatGrid(children: [
              StatTile(label: 'Live links', value: '${s['live'] ?? 0}'),
              StatTile(label: 'In delivery', value: '${s['in_delivery'] ?? 0}'),
              StatTile(label: 'Live bandwidth', value: '${s['live_bandwidth_mbps'] ?? 0} Mbps'),
              StatTile(label: 'Open faults', value: '${s['faults_open'] ?? 0}', color: ((s['faults_open'] as num?) ?? 0) > 0 ? t.colorScheme.error : null),
              if (s.containsKey('monthly_cost')) StatTile(label: 'Monthly cost', value: money(s['monthly_cost'])),
              if (s.containsKey('monthly_billing')) StatTile(label: 'Monthly billing', value: money(s['monthly_billing'])),
              if (s.containsKey('outstanding')) StatTile(label: 'We owe', value: money(s['outstanding'])),
              if (s.containsKey('paid')) StatTile(label: 'Paid so far', value: money(s['paid']), color: Colors.green.shade700),
            ]),
            const SectionTitle('Details'),
            InfoRow('Contact', [v['contact_name'], v['contact_phone']].where((x) => x != null).join(' · ')),
            InfoRow('Email', v['contact_email']),
            InfoRow('GSTIN', v['gstin']),
            InfoRow('Payment terms', v['payment_terms_days'] == null ? null : '${v['payment_terms_days']} days'),
            InfoRow('Address', [v['address'], v['city'], v['state'], v['pincode']].where((x) => x != null && '$x'.isNotEmpty).join(', ')),
            InfoRow('Bank', v['bank_details']),
            InfoRow('Faults (90 days)', '${s['faults_90d'] ?? 0}${s['avg_restore_hours'] != null ? ' · avg restore ${s['avg_restore_hours']} h' : ''}'),
            InfoRow('Surveys', '${s['surveys'] ?? 0} · feasible ${s['feasible'] ?? 0}'),
            InfoRow('Notes', v['notes']),
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
              child: Wrap(spacing: 8, children: [
                if (v['contact_phone'] != null)
                  OutlinedButton.icon(onPressed: () => callPhone(context, '${v['contact_phone']}'), icon: const Icon(Icons.call), label: const Text('Call')),
                if (v['maps_url'] != null)
                  OutlinedButton.icon(onPressed: () => openLink(context, '${v['maps_url']}'), icon: const Icon(Icons.map_outlined), label: const Text('Map')),
              ]),
            ),
            SectionTitle('Sites (${sites.length})'),
            if (sites.isEmpty) const EmptyNote('No sites yet.'),
            for (final x in sites)
              ListTile(
                dense: true,
                title: Text('${x['code']} · ${x['site_name']}'),
                subtitle: Text('${x['customer_name']} · ${x['bandwidth_mbps']} Mbps${x['relation'] == 'PARTNER' ? ' · as partner' : ''}'
                    '${x.containsKey('vendor_mrc') ? ' · cost ${money(x['vendor_mrc'])}/m' : ''}'),
                trailing: StatusChip(x['status']),
                onTap: () => Navigator.push(context, MaterialPageRoute(builder: (_) => Site360Screen(id: '${x['id']}'))),
              ),
            if (faults.isNotEmpty) ...[
              const SectionTitle('Faults'),
              for (final f in faults.take(20))
                ListTile(
                  dense: true,
                  leading: Icon(f['restored_at'] == null ? Icons.error_outline : Icons.check_circle_outline,
                      color: f['restored_at'] == null ? t.colorScheme.error : Colors.green.shade700),
                  title: Text('${f['site_code']} · ${f['description'] ?? f['cause'] ?? 'Link down'}'),
                  subtitle: Text('${dateTime(f['reported_at'])} · down ${_mins(f['down_minutes'])}${f['docket_no'] != null ? ' · docket ${f['docket_no']}' : ''}'),
                ),
            ],
            if (bills != null) ...[
              SectionTitle('ISP bills',
                  trailing: auth.can('billing.manage') || auth.can('treasury.manage')
                      ? TextButton.icon(onPressed: () => _addBill(sites), icon: const Icon(Icons.add), label: const Text('Add'))
                      : null),
              if (bills.isEmpty) const EmptyNote('No bills recorded.'),
              for (final b in bills)
                ListTile(
                  dense: true,
                  title: Text('${b['bill_number']} · ${money(b['amount'])}${b['site_code'] != null ? ' · ${b['site_code']}' : ''}'),
                  subtitle: Text('${shortDate(b['bill_date'])} · period ${shortDate(b['period_from'])} – ${shortDate(b['period_to'])}\n'
                      'Expected ${money(b['expected_amount'])}${b['mismatch'] == true ? ' · differs by ${money(b['difference'])}' : ' · matches'}'),
                  isThreeLine: true,
                  leading: Icon(b['mismatch'] == true ? Icons.warning_amber : Icons.check, color: b['mismatch'] == true ? Colors.orange.shade800 : Colors.green.shade700),
                  onLongPress: auth.can('billing.manage') || auth.can('treasury.manage') ? () => _deleteBill(b) : null,
                ),
              if (bills.isNotEmpty) const EmptyNote('Long-press a bill to delete it.'),
            ],
            if (payouts != null && payouts.isNotEmpty) ...[
              const SectionTitle('Payouts'),
              for (final p in payouts)
                ListTile(
                  dense: true,
                  title: Text('${money(p['amount'])}${p['site_code'] != null ? ' · ${p['site_code']}' : ''}'),
                  subtitle: Text('${shortDate(p['paid_date'])} · ${p['reference'] ?? ''}${p['period_label'] != null ? ' · ${p['period_label']}' : ''}'),
                ),
            ],
            if (surveys.isNotEmpty) ...[
              SectionTitle('Surveys (${surveys.length})'),
              for (final x in surveys.take(30))
                ListTile(
                  dense: true,
                  title: Text('${x['code']} · ${x['site_name']}'),
                  subtitle: Text('${x['customer_name']} · ${x['is_feasible'] == true ? 'feasible' : 'not feasible'}${x['medium'] != null ? ' · ${x['medium']}' : ''}'
                      '${x['vendor_mrc'] != null ? ' · ${money(x['vendor_mrc'])}/m' : ''}'),
                  onTap: () => Navigator.push(context, MaterialPageRoute(builder: (_) => Site360Screen(id: '${x['feasibility_id']}'))),
                ),
            ],
          ]);
        },
      ),
    );
  }

  String _mins(dynamic m) {
    final n = (m as num?)?.toInt() ?? 0;
    if (n < 60) return '$n min';
    if (n < 1440) return '${(n / 60).toStringAsFixed(1)} h';
    return '${(n / 1440).toStringAsFixed(1)} days';
  }
}
