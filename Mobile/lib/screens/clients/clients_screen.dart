import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../api/api_client.dart';
import '../../state/auth_state.dart';
import '../../widgets/common.dart';
import 'client_detail.dart';
import 'client_form.dart';

const clientTypes = [
  ('PSU_GOVT', 'PSU / Govt'),
  ('TELECOM', 'Telecom'),
  ('BFSI', 'Bank / BFSI'),
  ('ENTERPRISE', 'Enterprise'),
  ('OTHER', 'Other'),
];
String clientTypeLabel(dynamic v) => clientTypes.firstWhere((t) => t.$1 == v, orElse: () => ('', '$v')).$2;

/// Clients with site counts per stage (GET /clients).
class ClientsScreen extends StatefulWidget {
  const ClientsScreen({super.key});

  @override
  State<ClientsScreen> createState() => _ClientsScreenState();
}

class _ClientsScreenState extends State<ClientsScreen> {
  String _q = '';
  Key _reload = UniqueKey();

  void _refresh() => setState(() => _reload = UniqueKey());

  @override
  Widget build(BuildContext context) {
    final api = context.read<ApiClient>();
    final auth = context.watch<AuthState>();
    return Scaffold(
      floatingActionButton: auth.can('masters.manage')
          ? FloatingActionButton.extended(
              icon: const Icon(Icons.add),
              label: const Text('Client'),
              onPressed: () async {
                final saved = await Navigator.push<bool>(context, MaterialPageRoute(builder: (_) => const ClientFormScreen()));
                if (saved == true) _refresh();
              },
            )
          : null,
      body: AsyncView<List<Map<String, dynamic>>>(
        key: _reload,
        load: () => api.list('/clients'),
        builder: (context, all) {
          final list = _q.isEmpty ? all : all.where((c) => '${c['name']}'.toLowerCase().contains(_q)).toList();
          return ListView(
            physics: const AlwaysScrollableScrollPhysics(),
            padding: const EdgeInsets.only(bottom: 90),
            children: [
              Padding(
                padding: const EdgeInsets.all(12),
                child: TextField(
                  decoration: const InputDecoration(prefixIcon: Icon(Icons.search), hintText: 'Search clients', isDense: true, border: OutlineInputBorder()),
                  onChanged: (v) => setState(() => _q = v.trim().toLowerCase()),
                ),
              ),
              if (list.isEmpty) EmptyNote(all.isEmpty ? 'No clients yet.' : 'No match.'),
              for (final c in list)
                ListTile(
                  leading: CircleAvatar(child: Text('${c['name']}'.characters.first.toUpperCase())),
                  title: Row(children: [
                    Expanded(child: Text('${c['name']}')),
                    if (c['is_active'] == false) const Text('inactive', style: TextStyle(fontSize: 11)),
                  ]),
                  subtitle: Text('${clientTypeLabel(c['client_type'])} · ${c['order_count'] ?? 0} orders · '
                      '${c['site_count'] ?? 0} sites · ${(c['stages'] as Map?)?['LIVE'] ?? 0} live'),
                  trailing: (c['money'] as Map?)?['outstanding'] != null && ((c['money'] as Map)['outstanding'] as num) > 0
                      ? Text(money((c['money'] as Map)['outstanding']), style: const TextStyle(fontWeight: FontWeight.w600))
                      : const Icon(Icons.chevron_right),
                  onTap: () async {
                    await Navigator.push(context, MaterialPageRoute(builder: (_) => ClientDetailScreen(id: '${c['id']}')));
                    _refresh();
                  },
                ),
            ],
          );
        },
      ),
    );
  }
}
