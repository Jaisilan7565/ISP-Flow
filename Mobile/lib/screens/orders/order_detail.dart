import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../api/api_client.dart';
import '../../state/auth_state.dart';
import '../../widgets/actions.dart';
import '../../widgets/common.dart';
import '../../widgets/documents_panel.dart';
import '../../widgets/status.dart';
import 'order_form.dart';
import 'site_row.dart';

/// One order: header, stage counts, money and every site (GET /orders/:id).
class OrderDetailScreen extends StatefulWidget {
  const OrderDetailScreen({super.key, required this.id});
  final String id;

  @override
  State<OrderDetailScreen> createState() => _OrderDetailScreenState();
}

class _OrderDetailScreenState extends State<OrderDetailScreen> {
  Key _reload = UniqueKey();
  Map<String, dynamic>? _order;

  void _refresh() => setState(() => _reload = UniqueKey());

  bool _canEdit(AuthState auth, Map o) =>
      auth.can('orders.create') && (!auth.ownsOnly || o['owner_id'] == null || o['owner_id'] == auth.userId);

  Future<void> _menu(String action) async {
    final api = context.read<ApiClient>();
    final o = _order!;
    switch (action) {
      case 'edit':
        final ok = await Navigator.push<String>(context, MaterialPageRoute(builder: (_) => OrderFormScreen(order: o)));
        if (ok != null) _refresh();
      case 'sites':
        final ok = await Navigator.push<String>(context, MaterialPageRoute(builder: (_) => OrderFormScreen(addSitesTo: o)));
        if (ok != null) _refresh();
      case 'delete':
        if (!await confirm(context, 'Delete ${o['code']}?',
            message: 'The order and all its site requests are deleted. This cannot be undone. '
                'Only allowed while no site has a quote.',
            ok: 'Delete',
            danger: true)) {
          return;
        }
        if (!mounted) return;
        final r = await runAction(context, () => api.delete('/orders/${o['id']}'), success: '${o['code']} deleted');
        if (r != null && mounted) Navigator.pop(context);
    }
  }

  @override
  Widget build(BuildContext context) {
    final api = context.read<ApiClient>();
    final auth = context.watch<AuthState>();
    return Scaffold(
      appBar: AppBar(
        title: Text('${_order?['code'] ?? 'Order'}'),
        actions: [
          if (_order != null && _canEdit(auth, _order!))
            PopupMenuButton<String>(
              onSelected: _menu,
              itemBuilder: (_) => const [
                PopupMenuItem(value: 'sites', child: Text('Add sites')),
                PopupMenuItem(value: 'edit', child: Text('Edit order')),
                PopupMenuItem(value: 'delete', child: Text('Delete order')),
              ],
            ),
        ],
      ),
      body: AsyncView<Map<String, dynamic>>(
        key: _reload,
        load: () async {
          final d = await api.one('/orders/${widget.id}');
          if (mounted) setState(() => _order = d);
          return d;
        },
        builder: (context, o) {
          final m = o['money'] as Map?;
          final stages = (o['stages'] as Map?) ?? {};
          final sites = (o['sites'] as List?) ?? [];
          return ListView(
            physics: const AlwaysScrollableScrollPhysics(),
            padding: const EdgeInsets.only(bottom: 32),
            children: [
              const SizedBox(height: 8),
              InfoRow('Client', o['customer_name']),
              InfoRow('Client ref', o['client_ref']),
              InfoRow('Received', '${shortDate(o['received_date'])} via ${statusLabel(o['received_via'])}'),
              InfoRow('Contact', [o['client_contact_name'], o['client_contact_phone']].whereType<String>().join(' · '),
                  onTap: o['client_contact_phone'] == null ? null : () => callPhone(context, o['client_contact_phone'] as String)),
              InfoRow('Expected by', o['expected_by'] == null ? null : shortDate(o['expected_by'])),
              InfoRow('Owner', o['owner_name']),
              InfoRow('Logged by', o['created_by_name']),
              if ((o['notes'] ?? '').toString().isNotEmpty) InfoRow('Notes', o['notes']),
              if (m != null) ...[
                const SectionTitle('Money'),
                StatGrid(children: [
                  StatTile(label: 'Billed', value: money(m['billed'])),
                  StatTile(label: 'Received', value: money(m['received']), color: Colors.green.shade700),
                  StatTile(label: 'Outstanding', value: money(m['outstanding'])),
                  if (m['live_mrc'] != null) StatTile(label: 'Live MRC', value: money(m['live_mrc'])),
                ]),
              ],
              const SectionTitle('Stages'),
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 16),
                child: Wrap(spacing: 8, runSpacing: 8, children: [
                  for (final e in stages.entries)
                    if ((e.value as num) > 0) StatusChip(e.key, label: '${statusLabel(e.key)} ${e.value}'),
                ]),
              ),
              SectionTitle('Sites', trailing: Text('${sites.length}')),
              for (final s in sites.cast<Map>()) SiteRow(site: s),
              if ((o['raw_message'] ?? '').toString().isNotEmpty)
                ExpansionTile(
                  title: const Text('Original message'),
                  children: [Padding(padding: const EdgeInsets.all(16), child: SelectableText('${o['raw_message']}'))],
                ),
              DocumentsPanel(entityType: 'ORDER', entityId: widget.id),
            ],
          );
        },
      ),
    );
  }
}
