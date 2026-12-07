import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../api/api_client.dart';
import '../../state/auth_state.dart';
import '../../widgets/common.dart';
import '../../widgets/status.dart';
import 'order_detail.dart';
import 'order_form.dart';

const receivedVia = [
  ('WHATSAPP', 'WhatsApp'),
  ('EMAIL', 'Email'),
  ('PORTAL', 'Portal'),
  ('LETTER', 'Letter'),
  ('PHONE', 'Phone'),
];

/// Client orders (GET /orders). Field engineers see "Mine" by default.
class OrdersScreen extends StatefulWidget {
  const OrdersScreen({super.key});

  @override
  State<OrdersScreen> createState() => _OrdersScreenState();
}

class _OrdersScreenState extends State<OrdersScreen> {
  late bool _mine = context.read<AuthState>().ownsOnly;
  Key _reload = UniqueKey();
  String _q = '';

  void _refresh() => setState(() => _reload = UniqueKey());

  @override
  Widget build(BuildContext context) {
    final api = context.read<ApiClient>();
    final auth = context.watch<AuthState>();
    return Scaffold(
      floatingActionButton: auth.can('orders.create')
          ? FloatingActionButton.extended(
              icon: const Icon(Icons.add),
              label: const Text('Order'),
              onPressed: () async {
                final id = await Navigator.push<String>(context, MaterialPageRoute(builder: (_) => const OrderFormScreen()));
                if (id != null && context.mounted) {
                  _refresh();
                  Navigator.push(context, MaterialPageRoute(builder: (_) => OrderDetailScreen(id: id)));
                }
              },
            )
          : null,
      body: Column(children: [
        FilterBar<bool>(
          options: const [(false, 'All orders'), (true, 'Mine')],
          value: _mine,
          onChanged: (v) => setState(() {
            _mine = v;
            _reload = UniqueKey();
          }),
        ),
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 0, 12, 4),
          child: TextField(
            decoration: const InputDecoration(prefixIcon: Icon(Icons.search), hintText: 'Order code, client, ref', isDense: true, border: OutlineInputBorder()),
            onChanged: (v) => setState(() => _q = v.trim().toLowerCase()),
          ),
        ),
        Expanded(
          child: AsyncView<List<Map<String, dynamic>>>(
            key: _reload,
            load: () => api.list('/orders', query: _mine ? {'mine': '1'} : null),
            builder: (context, all) {
              final list = _q.isEmpty
                  ? all
                  : all.where((o) => '${o['code']} ${o['customer_name']} ${o['client_ref'] ?? ''}'.toLowerCase().contains(_q)).toList();
              return ListView.builder(
                physics: const AlwaysScrollableScrollPhysics(),
                padding: const EdgeInsets.only(bottom: 90),
                itemCount: list.isEmpty ? 1 : list.length,
                itemBuilder: (context, i) {
                  if (list.isEmpty) return EmptyNote(all.isEmpty ? 'No orders yet.' : 'No match.');
                  final o = list[i];
                  final st = (o['stages'] as Map?) ?? {};
                  return ListTile(
                    title: Text('${o['code']} · ${o['customer_name']}'),
                    subtitle: Text([
                      if (o['client_ref'] != null) 'Ref ${o['client_ref']}',
                      '${shortDate(o['received_date'])} via ${statusLabel(o['received_via'])}',
                      '${o['site_count']} site(s): ${st['LIVE'] ?? 0} live, ${st['FEASIBILITY'] ?? 0} in feasibility',
                    ].join('\n')),
                    isThreeLine: true,
                    trailing: const Icon(Icons.chevron_right),
                    onTap: () async {
                      await Navigator.push(context, MaterialPageRoute(builder: (_) => OrderDetailScreen(id: '${o['id']}')));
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
