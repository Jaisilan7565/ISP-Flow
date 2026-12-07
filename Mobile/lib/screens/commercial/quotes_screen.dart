import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../api/api_client.dart';
import '../../widgets/common.dart';
import '../../widgets/status.dart';
import 'quote_detail.dart';

const _tabs = <(String, String, String?)>[
  ('OPEN', 'Open', 'DRAFT,SENT'),
  ('DRAFT', 'Draft', 'DRAFT'),
  ('SENT', 'Sent', 'SENT'),
  ('WON', 'Won', 'WON'),
  ('LOST', 'Lost', 'LOST'),
  ('ALL', 'All', null),
];

/// Commercial: quotes created from completed feasibility (GET /quotes).
class QuotesScreen extends StatefulWidget {
  const QuotesScreen({super.key});

  @override
  State<QuotesScreen> createState() => _QuotesScreenState();
}

class _QuotesScreenState extends State<QuotesScreen> {
  String _tab = 'OPEN';
  String _q = '';
  Key _reload = UniqueKey();

  @override
  Widget build(BuildContext context) {
    final api = context.read<ApiClient>();
    final status = _tabs.firstWhere((t) => t.$1 == _tab).$3;
    return Column(children: [
      FilterBar<String>(
        options: [for (final t in _tabs) (t.$1, t.$2)],
        value: _tab,
        onChanged: (v) => setState(() {
          _tab = v;
          _reload = UniqueKey();
        }),
      ),
      Padding(
        padding: const EdgeInsets.fromLTRB(12, 0, 12, 4),
        child: TextField(
          decoration: const InputDecoration(prefixIcon: Icon(Icons.search), hintText: 'Quote, site, client', isDense: true, border: OutlineInputBorder()),
          onChanged: (v) => setState(() => _q = v.trim().toLowerCase()),
        ),
      ),
      Expanded(
        child: AsyncView<List<Map<String, dynamic>>>(
          key: _reload,
          load: () => api.list('/quotes', query: status == null ? null : {'status': status}),
          builder: (context, all) {
            final list = _q.isEmpty
                ? all
                : all.where((x) => '${x['code']} ${x['site_name']} ${x['customer_name']} ${x['order_code'] ?? ''}'.toLowerCase().contains(_q)).toList();
            return ListView.builder(
              physics: const AlwaysScrollableScrollPhysics(),
              itemCount: list.isEmpty ? 1 : list.length,
              itemBuilder: (context, i) {
                if (list.isEmpty) return EmptyNote(all.isEmpty ? 'No quotes here.' : 'No match.');
                final x = list[i];
                final opts = ((x['options'] as List?) ?? []).cast<Map>();
                final best = opts.isEmpty ? null : opts.reduce((a, b) => (a['margin'] as num) >= (b['margin'] as num) ? a : b);
                return ListTile(
                  title: Text('${x['site_name']}'),
                  subtitle: Text([
                    '${x['code']} · ${x['customer_name']} · ${x['bandwidth_mbps']} Mbps',
                    x['status'] == 'WON'
                        ? 'Won with ${x['final_vendor_name'] ?? '-'} · ${money(x['finalized_value'])}'
                        : '${opts.length} option(s)${best != null ? ' · best margin ${money(best['margin'])} (${best['margin_pct']}%)' : ''}',
                  ].join('\n')),
                  isThreeLine: true,
                  trailing: StatusChip(x['status']),
                  onTap: () async {
                    await Navigator.push(context, MaterialPageRoute(builder: (_) => QuoteDetailScreen(id: '${x['id']}')));
                    setState(() => _reload = UniqueKey());
                  },
                );
              },
            );
          },
        ),
      ),
    ]);
  }
}
