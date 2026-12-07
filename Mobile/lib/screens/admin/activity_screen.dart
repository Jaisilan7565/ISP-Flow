import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../api/api_client.dart';
import '../../widgets/common.dart';

const _icons = <String, IconData>{
  'ORDER': Icons.inbox_outlined,
  'FEASIBILITY': Icons.travel_explore,
  'QUOTE': Icons.request_quote_outlined,
  'SITE': Icons.construction,
  'INVOICE': Icons.receipt_long_outlined,
  'RECEIPT': Icons.payments_outlined,
  'PAYOUT': Icons.outbox,
  'CUSTOMER': Icons.business_outlined,
  'VENDOR': Icons.router_outlined,
  'USER': Icons.person_outline,
  'SETTINGS': Icons.settings_outlined,
};

/// Recent activity the signed-in role may see (GET /admin/activity).
class ActivityScreen extends StatelessWidget {
  const ActivityScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final api = context.read<ApiClient>();
    return Scaffold(
      appBar: AppBar(title: const Text('Activity log')),
      body: AsyncView<List<Map<String, dynamic>>>(
        load: () => api.list('/admin/activity', query: {'limit': '200'}),
        builder: (context, list) => ListView.builder(
          physics: const AlwaysScrollableScrollPhysics(),
          itemCount: list.isEmpty ? 1 : list.length,
          itemBuilder: (context, i) {
            if (list.isEmpty) return const EmptyNote('No activity yet.');
            final a = list[i];
            return ListTile(
              dense: true,
              leading: Icon(_icons[a['entity_type']] ?? Icons.history),
              title: Text('${a['message'] ?? a['action']}'),
              subtitle: Text('${dateTime(a['created_at'])}${a['user_name'] != null ? ' · ${a['user_name']}' : ''}'),
            );
          },
        ),
      ),
    );
  }
}
