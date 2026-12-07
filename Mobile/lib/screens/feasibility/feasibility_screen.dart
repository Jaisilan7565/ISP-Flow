import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../api/api_client.dart';
import '../../state/auth_state.dart';
import '../../widgets/common.dart';
import '../../widgets/status.dart';
import 'feasibility_detail.dart';
import 'request_form.dart';

/// Same tabs as the web Feasibility page.
const feasTabs = <(String, String, String?)>[
  ('ALL', 'All', null),
  ('NEW', 'To assign', 'NEW'),
  ('SURVEY', 'In survey', 'ASSIGNED'),
  ('PRICE', 'Pricing', 'SURVEY_DONE,PRICE_FINALIZED'),
  ('DONE', 'Complete', 'COMPLETED'),
  ('STOP', 'Stopped', 'NOT_FEASIBLE,CANCELLED'),
];

class FeasibilityScreen extends StatefulWidget {
  const FeasibilityScreen({super.key});

  @override
  State<FeasibilityScreen> createState() => _FeasibilityScreenState();
}

class _FeasibilityScreenState extends State<FeasibilityScreen> {
  late final bool _field = context.read<AuthState>().ownsOnly;
  late String _tab = _field ? 'SURVEY' : 'ALL';
  late bool _mine = _field;
  String _q = '';
  Key _reload = UniqueKey();

  void _refresh() => setState(() => _reload = UniqueKey());

  @override
  Widget build(BuildContext context) {
    final api = context.read<ApiClient>();
    final auth = context.watch<AuthState>();
    final status = feasTabs.firstWhere((t) => t.$1 == _tab).$3;
    return Scaffold(
      floatingActionButton: auth.can('feasibility.create')
          ? FloatingActionButton.extended(
              icon: const Icon(Icons.add_location_alt_outlined),
              label: const Text('Request'),
              onPressed: () async {
                final id = await Navigator.push<String>(context, MaterialPageRoute(builder: (_) => const RequestFormScreen()));
                if (id != null && context.mounted) {
                  _refresh();
                  Navigator.push(context, MaterialPageRoute(builder: (_) => FeasibilityDetailScreen(id: id)));
                }
              },
            )
          : null,
      body: Column(children: [
        FilterBar<String>(
          options: [for (final t in feasTabs) (t.$1, t.$2)],
          value: _tab,
          onChanged: (v) => setState(() {
            _tab = v;
            _reload = UniqueKey();
          }),
        ),
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 0, 12, 0),
          child: Row(children: [
            Expanded(
              child: TextField(
                decoration: const InputDecoration(prefixIcon: Icon(Icons.search), hintText: 'Site, code, client, area', isDense: true, border: OutlineInputBorder()),
                onChanged: (v) => setState(() => _q = v.trim().toLowerCase()),
              ),
            ),
            const SizedBox(width: 8),
            FilterChip(
              label: const Text('Mine'),
              selected: _mine,
              onSelected: (v) => setState(() {
                _mine = v;
                _reload = UniqueKey();
              }),
            ),
          ]),
        ),
        Expanded(
          child: AsyncView<List<Map<String, dynamic>>>(
            key: _reload,
            load: () => api.list('/feasibility', query: {
              if (status != null) 'status': status,
              if (_mine) 'mine': '1',
            }),
            builder: (context, all) {
              final list = _q.isEmpty
                  ? all
                  : all
                      .where((f) => '${f['code']} ${f['site_name']} ${f['customer_name']} ${f['address']} ${f['client_site_ref'] ?? ''} ${f['order_code'] ?? ''}'
                          .toLowerCase()
                          .contains(_q))
                      .toList();
              return ListView.builder(
                physics: const AlwaysScrollableScrollPhysics(),
                padding: const EdgeInsets.only(top: 4, bottom: 90),
                itemCount: list.isEmpty ? 1 : list.length + 1,
                itemBuilder: (context, i) {
                  if (list.isEmpty) return EmptyNote(all.isEmpty ? 'Nothing here.' : 'No match.');
                  if (i == 0) return EmptyNote('${list.length} request(s)');
                  final f = list[i - 1];
                  return ListTile(
                    title: Text('${f['site_name']}'),
                    subtitle: Text([
                      '${f['code']} · ${f['customer_name']}${f['order_code'] != null ? ' · ${f['order_code']}' : ''}',
                      '${f['bandwidth_mbps']} Mbps · ${f['assigned_name'] ?? 'Unassigned'}'
                          '${(f['feasible_count'] ?? 0) > 0 ? ' · ${f['feasible_count']}/${f['option_count']} ISPs feasible' : ''}',
                    ].join('\n')),
                    isThreeLine: true,
                    trailing: StatusChip(f['status']),
                    onTap: () async {
                      await Navigator.push(context, MaterialPageRoute(builder: (_) => FeasibilityDetailScreen(id: '${f['id']}')));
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
