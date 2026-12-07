import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../api/api_client.dart';
import '../../state/auth_state.dart';
import '../../widgets/common.dart';
import '../../widgets/status.dart';
import 'site_detail.dart';

const _tabs = <(String, String, String?)>[
  ('ACTIVE', 'In progress', 'AWAITING_PO,PO_RECEIVED,WORK_STARTED,BLOCKED'),
  ('PO', 'Awaiting PO', 'AWAITING_PO'),
  ('READY', 'PO received', 'PO_RECEIVED'),
  ('WORK', 'In delivery', 'WORK_STARTED'),
  ('BLOCKED', 'Blocked', 'BLOCKED'),
  ('LIVE', 'Live', 'LIVE'),
  ('ALL', 'All', null),
];

/// Implementation: sites from Bid Win to go-live (GET /sites).
class SitesScreen extends StatefulWidget {
  const SitesScreen({super.key});

  @override
  State<SitesScreen> createState() => _SitesScreenState();
}

class _SitesScreenState extends State<SitesScreen> {
  String _tab = 'ACTIVE';
  late bool _mine = context.read<AuthState>().ownsOnly;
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
        child: Row(children: [
          Expanded(
            child: TextField(
              decoration: const InputDecoration(prefixIcon: Icon(Icons.search), hintText: 'Site, code, PO, client', isDense: true, border: OutlineInputBorder()),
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
          load: () => api.list('/sites', query: {if (status != null) 'status': status, if (_mine) 'mine': '1'}),
          builder: (context, all) {
            final list = _q.isEmpty
                ? all
                : all.where((s) => '${s['code']} ${s['site_name']} ${s['customer_name']} ${s['po_number'] ?? ''} ${s['vendor_name']}'.toLowerCase().contains(_q)).toList();
            return ListView.builder(
              physics: const AlwaysScrollableScrollPhysics(),
              itemCount: list.isEmpty ? 1 : list.length,
              itemBuilder: (context, i) {
                if (list.isEmpty) return EmptyNote(all.isEmpty ? 'No sites here.' : 'No match.');
                final s = list[i];
                final blocker = s['current_blocker'] as Map?;
                final fault = s['open_fault'] as Map?;
                final cs = Theme.of(context).colorScheme;
                return ListTile(
                  title: Text('${s['site_name']}'),
                  subtitle: Text([
                    '${s['code']} · ${s['customer_name']} · ${s['vendor_name']}',
                    if (fault != null) 'LINK DOWN since ${dateTime(fault['reported_at'])}'
                    else if (blocker != null) 'Pending with ${statusLabel(blocker['party']).toLowerCase()}: ${blocker['reason']}'
                    else if (s['status'] == 'WORK_STARTED') 'Day ${s['days_elapsed'] ?? '-'} · target ${shortDate(s['target_live_date'])}${s['sla_overdue'] == true ? ' · SLA OVERDUE' : ''}'
                    else if (s['status'] == 'LIVE') 'Live ${shortDate(s['live_date'])}${s['uptime_30d'] != null ? ' · uptime ${s['uptime_30d']}%' : ''}'
                    else 'Owner: ${s['owner_name'] ?? 'unassigned'}',
                  ].join('\n'), maxLines: 2, overflow: TextOverflow.ellipsis,
                      style: (fault != null || s['sla_overdue'] == true) ? TextStyle(color: cs.error) : null),
                  isThreeLine: true,
                  trailing: StatusChip(s['status']),
                  onTap: () async {
                    await Navigator.push(context, MaterialPageRoute(builder: (_) => SiteDetailScreen(id: '${s['id']}')));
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
