import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../api/api_client.dart';
import '../../state/auth_state.dart';
import '../../widgets/actions.dart';
import '../../widgets/common.dart';
import '../../widgets/status.dart';
import 'invoice_detail.dart';

const _tabs = <(String, String, String?)>[
  ('TODO', 'Not submitted', 'PENDING_SUBMISSION'),
  ('OPEN', 'Awaiting payment', 'SUBMITTED,PARTIALLY_PAID'),
  ('OVERDUE', 'Overdue', 'SUBMITTED,PARTIALLY_PAID'),
  ('PAID', 'Paid', 'PAID'),
  ('CANCELLED', 'Cancelled', 'CANCELLED'),
  ('ALL', 'All', null),
];

/// Billing: invoices per site cycle (GET /invoices).
class InvoicesScreen extends StatefulWidget {
  const InvoicesScreen({super.key});

  @override
  State<InvoicesScreen> createState() => _InvoicesScreenState();
}

class _InvoicesScreenState extends State<InvoicesScreen> {
  String _tab = 'TODO';
  String _q = '';
  Key _reload = UniqueKey();

  void _refresh() => setState(() => _reload = UniqueKey());

  Future<void> _runBilling() async {
    if (!await confirm(context, 'Generate due bills?', message: 'Raises every cycle invoice that is due today for live sites.', ok: 'Generate')) return;
    if (!mounted) return;
    if (await runAction(context, () => context.read<ApiClient>().post('/invoices/run-billing', {}), success: serverMessage) != null) _refresh();
  }

  @override
  Widget build(BuildContext context) {
    final api = context.read<ApiClient>();
    final auth = context.watch<AuthState>();
    final status = _tabs.firstWhere((t) => t.$1 == _tab).$3;
    return Scaffold(
      floatingActionButton: auth.can('billing.manage')
          ? FloatingActionButton.extended(onPressed: _runBilling, icon: const Icon(Icons.bolt), label: const Text('Run billing'))
          : null,
      body: Column(children: [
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
            decoration: const InputDecoration(prefixIcon: Icon(Icons.search), hintText: 'Invoice no., site, client', isDense: true, border: OutlineInputBorder()),
            onChanged: (v) => setState(() => _q = v.trim().toLowerCase()),
          ),
        ),
        Expanded(
          child: AsyncView<List<Map<String, dynamic>>>(
            key: _reload,
            load: () => api.list('/invoices', query: status == null ? null : {'status': status}),
            builder: (context, all) {
              var list = _tab == 'OVERDUE' ? all.where((i) => i['is_overdue'] == true).toList() : all;
              if (_q.isNotEmpty) {
                list = list.where((i) => '${i['invoice_number']} ${i['site_code']} ${i['site_name']} ${i['customer_name']}'.toLowerCase().contains(_q)).toList();
              }
              final total = list.fold<num>(0, (a, i) => a + (num.tryParse('${i['outstanding']}') ?? 0));
              return ListView.builder(
                physics: const AlwaysScrollableScrollPhysics(),
                padding: const EdgeInsets.only(bottom: 90),
                itemCount: list.isEmpty ? 1 : list.length + 1,
                itemBuilder: (context, idx) {
                  if (list.isEmpty) return EmptyNote(all.isEmpty ? 'No invoices here.' : 'No match.');
                  if (idx == 0) return EmptyNote('${list.length} invoice(s) · outstanding ${money(total)}');
                  final i = list[idx - 1];
                  return ListTile(
                    title: Text('${i['invoice_number'] ?? 'Draft'} · ${i['customer_name']}'),
                    subtitle: Text('${i['site_code']} ${i['site_name']} · ${i['label']}\n'
                        '${shortDate(i['invoice_date'])}${i['due_date'] != null ? ' · due ${shortDate(i['due_date'])}' : ''}'),
                    isThreeLine: true,
                    trailing: Column(mainAxisAlignment: MainAxisAlignment.center, crossAxisAlignment: CrossAxisAlignment.end, children: [
                      Text(money(i['total_amount']), style: const TextStyle(fontWeight: FontWeight.w600)),
                      const SizedBox(height: 4),
                      StatusChip(i['is_overdue'] == true ? 'OVERDUE' : i['status']),
                    ]),
                    onTap: () async {
                      await Navigator.push(context, MaterialPageRoute(builder: (_) => InvoiceDetailScreen(id: '${i['id']}')));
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
