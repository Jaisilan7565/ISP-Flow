import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../api/api_client.dart';
import '../../state/auth_state.dart';
import '../../widgets/common.dart';
import '../../widgets/status.dart';
import 'site_detail.dart';

/// Live sites register: every live / disconnected link with contract end, next bill,
/// margin (commercial roles) and outstanding (billing roles). GET /sites/register.
class LiveSitesScreen extends StatefulWidget {
  const LiveSitesScreen({super.key});

  @override
  State<LiveSitesScreen> createState() => _LiveSitesScreenState();
}

class _LiveSitesScreenState extends State<LiveSitesScreen> {
  String _filter = 'LIVE';
  late bool _mine = context.read<AuthState>().ownsOnly;
  String _q = '';
  Key _reload = UniqueKey();

  @override
  Widget build(BuildContext context) {
    final api = context.read<ApiClient>();
    return Column(children: [
      FilterBar<String>(
        options: const [('LIVE', 'Live'), ('DOWN', 'Link down'), ('ENDING', 'Contract ending'), ('TERMINATED', 'Disconnected'), ('ALL', 'All')],
        value: _filter,
        onChanged: (v) => setState(() => _filter = v),
      ),
      Padding(
        padding: const EdgeInsets.fromLTRB(12, 0, 12, 4),
        child: Row(children: [
          Expanded(
            child: TextField(
              decoration: const InputDecoration(prefixIcon: Icon(Icons.search), hintText: 'Site, circuit, client, ISP', isDense: true, border: OutlineInputBorder()),
              onChanged: (v) => setState(() => _q = v.trim().toLowerCase()),
            ),
          ),
          const SizedBox(width: 8),
          FilterChip(label: const Text('Mine'), selected: _mine, onSelected: (v) => setState(() {
                _mine = v;
                _reload = UniqueKey();
              })),
        ]),
      ),
      Expanded(
        child: AsyncView<List<Map<String, dynamic>>>(
          key: _reload,
          load: () => api.list('/sites/register', query: _mine ? {'mine': '1'} : null),
          builder: (context, all) {
            bool match(Map s) {
              switch (_filter) {
                case 'LIVE':
                  return s['status'] == 'LIVE';
                case 'DOWN':
                  return s['open_fault'] != null;
                case 'ENDING':
                  return s['status'] == 'LIVE' && ((s['contract_days_left'] as num?) ?? 9999) <= 60;
                case 'TERMINATED':
                  return s['status'] == 'TERMINATED';
              }
              return true;
            }

            final list = all
                .where(match)
                .where((s) => _q.isEmpty ||
                    '${s['code']} ${s['site_name']} ${s['customer_name']} ${s['vendor_name']} ${s['circuit_id'] ?? ''}'.toLowerCase().contains(_q))
                .toList();
            final live = all.where((s) => s['status'] == 'LIVE');
            final mrc = live.fold<num>(0, (a, s) => a + ((s['monthly_price'] as num?) ?? 0));
            final margin = live.fold<num>(0, (a, s) => a + ((s['monthly_margin'] as num?) ?? 0));
            final hasMoney = all.any((s) => s['monthly_price'] != null);
            final cs = Theme.of(context).colorScheme;

            return ListView(
              physics: const AlwaysScrollableScrollPhysics(),
              padding: const EdgeInsets.only(bottom: 24),
              children: [
                const SizedBox(height: 8),
                StatGrid(children: [
                  StatTile(label: 'Live links', value: '${live.length}'),
                  StatTile(label: 'Link down', value: '${all.where((s) => s['open_fault'] != null).length}', color: cs.error),
                  if (hasMoney) StatTile(label: 'Monthly billing', value: money(mrc)),
                  if (hasMoney) StatTile(label: 'Monthly margin', value: money(margin), color: Colors.green.shade700),
                ]),
                const SizedBox(height: 8),
                if (list.isEmpty) const EmptyNote('Nothing here.'),
                for (final s in list)
                  ListTile(
                    title: Text('${s['site_name']}'),
                    subtitle: Text([
                      '${s['code']} · ${s['customer_name']} · ${s['vendor_name']}',
                      [
                        if (s['open_fault'] != null) 'LINK DOWN',
                        if (s['contract_end'] != null) 'ends ${shortDate(s['contract_end'])}',
                        if (s['next_bill_date'] != null) 'next bill ${shortDate(s['next_bill_date'])}',
                        if (s['uptime_30d'] != null) 'uptime ${s['uptime_30d']}%',
                      ].join(' · '),
                    ].join('\n'), style: s['open_fault'] != null ? TextStyle(color: cs.error) : null),
                    isThreeLine: true,
                    trailing: Column(mainAxisAlignment: MainAxisAlignment.center, crossAxisAlignment: CrossAxisAlignment.end, children: [
                      StatusChip(s['status']),
                      if (((s['outstanding'] as num?) ?? 0) > 0)
                        Padding(padding: const EdgeInsets.only(top: 4), child: Text(money(s['outstanding']), style: const TextStyle(fontSize: 12))),
                    ]),
                    onTap: () async {
                      await Navigator.push(context, MaterialPageRoute(builder: (_) => SiteDetailScreen(id: '${s['id']}')));
                      setState(() => _reload = UniqueKey());
                    },
                  ),
              ],
            );
          },
        ),
      ),
    ]);
  }
}
