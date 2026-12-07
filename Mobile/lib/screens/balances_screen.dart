import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../api/api_client.dart';
import '../widgets/common.dart';

/// Outstanding balance per customer (GET /agents/balances).
class BalancesScreen extends StatefulWidget {
  const BalancesScreen({super.key});

  @override
  State<BalancesScreen> createState() => _BalancesScreenState();
}

class _BalancesScreenState extends State<BalancesScreen> {
  String _query = '';

  @override
  Widget build(BuildContext context) {
    final api = context.read<ApiClient>();
    final cs = Theme.of(context).colorScheme;
    return AsyncView<Map<String, dynamic>>(
      load: api.balances,
      builder: (context, d) {
        final all = ((d['customers'] as List?) ?? []).cast<Map>().toList()
          ..sort((a, b) => ((b['outstanding'] as num?) ?? 0).compareTo((a['outstanding'] as num?) ?? 0));
        final list = _query.isEmpty
            ? all
            : all.where((c) => '${c['customer_name']}'.toLowerCase().contains(_query)).toList();

        return ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: const EdgeInsets.only(bottom: 24),
          children: [
            const SizedBox(height: 16),
            StatGrid(children: [
              StatTile(label: 'Total outstanding', value: money(d['total_outstanding'])),
              StatTile(label: 'Total overdue', value: money(d['total_overdue']), color: cs.error),
            ]),
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 16, 16, 4),
              child: TextField(
                onChanged: (v) => setState(() => _query = v.trim().toLowerCase()),
                decoration: const InputDecoration(
                  prefixIcon: Icon(Icons.search),
                  hintText: 'Search customer',
                  border: OutlineInputBorder(),
                  isDense: true,
                ),
              ),
            ),
            if (list.isEmpty)
              EmptyNote(all.isEmpty ? 'No unpaid invoices.' : 'No customer matches "$_query".'),
            for (final c in list)
              ListTile(
                leading: CircleAvatar(child: Text('${c['customer_name']}'.characters.first.toUpperCase())),
                title: Text('${c['customer_name']}'),
                subtitle: Text('${c['open_invoices']} open invoice(s) · oldest due ${shortDate(c['oldest_due_date'])}'),
                trailing: Column(
                  mainAxisAlignment: MainAxisAlignment.center,
                  crossAxisAlignment: CrossAxisAlignment.end,
                  children: [
                    Text(money(c['outstanding']), style: const TextStyle(fontWeight: FontWeight.w600)),
                    if (((c['overdue_amount'] as num?) ?? 0) > 0)
                      Text('${money(c['overdue_amount'])} overdue',
                          style: TextStyle(color: cs.error, fontSize: 12)),
                  ],
                ),
              ),
          ],
        );
      },
    );
  }
}
