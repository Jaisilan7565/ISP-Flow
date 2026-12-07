import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../api/api_client.dart';
import '../../state/auth_state.dart';
import '../../widgets/actions.dart';
import '../../widgets/common.dart';
import '../../widgets/status.dart';
import '../orders/order_detail.dart';
import '../orders/site_row.dart';
import 'client_form.dart';
import 'clients_screen.dart';

/// One client: money, stage counts, orders and every site (GET /clients/:id).
class ClientDetailScreen extends StatefulWidget {
  const ClientDetailScreen({super.key, required this.id});
  final String id;

  @override
  State<ClientDetailScreen> createState() => _ClientDetailScreenState();
}

class _ClientDetailScreenState extends State<ClientDetailScreen> {
  Key _reload = UniqueKey();
  Map<String, dynamic>? _client;

  @override
  Widget build(BuildContext context) {
    final api = context.read<ApiClient>();
    final auth = context.watch<AuthState>();
    return Scaffold(
      appBar: AppBar(
        title: Text('${_client?['name'] ?? 'Client'}'),
        actions: [
          if (auth.can('masters.manage') && _client != null)
            IconButton(
              icon: const Icon(Icons.edit_outlined),
              onPressed: () async {
                final ok = await Navigator.push<bool>(context, MaterialPageRoute(builder: (_) => ClientFormScreen(client: _client)));
                if (ok == true) setState(() => _reload = UniqueKey());
              },
            ),
        ],
      ),
      body: AsyncView<Map<String, dynamic>>(
        key: _reload,
        load: () async {
          final d = await api.one('/clients/${widget.id}');
          // Keep the latest record for the title and the edit form.
          if (mounted) setState(() => _client = d);
          return d;
        },
        builder: (context, d) {
          final m = d['money'] as Map?;
          final stages = (d['stages'] as Map?) ?? {};
          final orders = (d['orders'] as List?) ?? [];
          final sites = (d['sites'] as List?) ?? [];
          return ListView(
            physics: const AlwaysScrollableScrollPhysics(),
            padding: const EdgeInsets.only(bottom: 32),
            children: [
              const SizedBox(height: 8),
              InfoRow('Type', clientTypeLabel(d['client_type'])),
              InfoRow('GSTIN', d['gstin']),
              InfoRow('Contact', [d['contact_name'], d['contact_phone']].whereType<String>().join(' · '),
                  onTap: d['contact_phone'] == null ? null : () => callPhone(context, d['contact_phone'] as String)),
              InfoRow('Email', d['contact_email']),
              InfoRow('Credit', '${d['credit_days'] ?? 30} days · ${statusLabel(d['billing_frequency'])}'),
              if (m != null) ...[
                const SectionTitle('Money'),
                StatGrid(children: [
                  StatTile(label: 'Outstanding', value: money(m['outstanding'])),
                  StatTile(label: 'Overdue', value: money(m['overdue_amount']), color: Theme.of(context).colorScheme.error),
                  StatTile(label: 'Billed', value: money(m['billed'])),
                  StatTile(label: 'Received', value: money(m['received']), color: Colors.green.shade700),
                ]),
              ],
              const SectionTitle('Sites by stage'),
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 16),
                child: Wrap(spacing: 8, runSpacing: 8, children: [
                  for (final e in stages.entries)
                    if ((e.value as num) > 0) StatusChip(e.key, label: '${statusLabel(e.key)} ${e.value}'),
                ]),
              ),
              SectionTitle('Orders', trailing: Text('${orders.length}')),
              if (orders.isEmpty) const EmptyNote('No orders yet.'),
              for (final o in orders.cast<Map>())
                ListTile(
                  leading: const Icon(Icons.inbox_outlined),
                  title: Text('${o['code']}${o['client_ref'] != null ? ' · ${o['client_ref']}' : ''}'),
                  subtitle: Text('${shortDate(o['received_date'])} · ${o['site_count']} site(s)'),
                  trailing: const Icon(Icons.chevron_right),
                  onTap: () => Navigator.push(context, MaterialPageRoute(builder: (_) => OrderDetailScreen(id: '${o['id']}'))),
                ),
              SectionTitle('Sites', trailing: Text('${sites.length}')),
              for (final s in sites.cast<Map>()) SiteRow(site: s),
            ],
          );
        },
      ),
    );
  }
}
