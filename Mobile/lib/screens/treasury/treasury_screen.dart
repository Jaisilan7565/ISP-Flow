import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../api/api_client.dart';
import '../../state/auth_state.dart';
import '../../widgets/action_form.dart';
import '../../widgets/actions.dart';
import '../../widgets/common.dart';
import '../../widgets/form_fields.dart';
import '../../widgets/status.dart';
import '../billing/invoice_detail.dart';

/// Payments & treasury: receivables, the payment waterfall pools (ISP / loan / salary),
/// receipts, payouts and what is still owed to each ISP.
class TreasuryScreen extends StatefulWidget {
  const TreasuryScreen({super.key});

  @override
  State<TreasuryScreen> createState() => _TreasuryScreenState();
}

class _TreasuryScreenState extends State<TreasuryScreen> {
  String _tab = 'SUMMARY';
  Key _reload = UniqueKey();

  void _refresh() => setState(() => _reload = UniqueKey());

  Future<void> _payout() async {
    final api = context.read<ApiClient>();
    final sites = await runAction(context, () => api.list('/sites', query: {'status': 'LIVE,TERMINATED,WORK_STARTED,BLOCKED,PO_RECEIVED'}));
    if (sites == null || !mounted) return;
    final ok = await openActionForm(
      context,
      title: 'Record payout',
      intro: 'Money paid out: an ISP bill for a site, the loan EMI or salaries.',
      success: serverMessage,
      fields: [
        const FSpec('category', 'Paid for', type: FType.choice, required: true, options: [('VENDOR', 'ISP / vendor (one site)'), ('LOAN', 'Loan EMI'), ('SALARY', 'Salaries')]),
        FSpec('siteId', 'Site (for ISP payouts)', type: FType.choice, options: [
          for (final s in sites) ('${s['id']}', '${s['code']} · ${s['site_name']} · ${s['vendor_name']}'),
        ]),
        const FSpec('amount', 'Amount ₹', type: FType.number, required: true),
        FSpec('paidDate', 'Paid on', type: FType.date, required: true, initial: todayIso()),
        const FSpec('reference', 'UTR / reference', required: true, minLength: 3),
        const FSpec('periodLabel', 'Period (e.g. Nov 2026)'),
        const FSpec('remarks', 'Remarks', type: FType.multiline),
      ],
      submit: (b) => api.post('/treasury/payouts', b),
    );
    if (ok) _refresh();
  }

  @override
  Widget build(BuildContext context) {
    final api = context.read<ApiClient>();
    final auth = context.watch<AuthState>();
    final canTreasury = auth.can('treasury.view');
    final tabs = [
      if (canTreasury) ('SUMMARY', 'Summary'),
      ('RECEIPTS', 'Receipts'),
      if (canTreasury) ('PAYOUTS', 'Payouts'),
      if (canTreasury) ('PAYABLES', 'ISP payables'),
    ];
    if (!tabs.any((t) => t.$1 == _tab)) _tab = tabs.first.$1;
    return Scaffold(
      floatingActionButton: auth.can('treasury.manage') && _tab == 'PAYOUTS'
          ? FloatingActionButton.extended(onPressed: _payout, icon: const Icon(Icons.add), label: const Text('Payout'))
          : null,
      body: Column(children: [
        FilterBar<String>(options: tabs, value: _tab, onChanged: (v) => setState(() => _tab = v)),
        Expanded(
          child: switch (_tab) {
            'SUMMARY' => AsyncView<Map<String, dynamic>>(key: ValueKey('s$_reload'), load: () => api.one('/treasury/summary'), builder: _summary),
            'RECEIPTS' => AsyncView<List<Map<String, dynamic>>>(key: ValueKey('r$_reload'), load: () => api.list('/treasury/receipts'), builder: _receipts),
            'PAYOUTS' => AsyncView<List<Map<String, dynamic>>>(key: ValueKey('p$_reload'), load: () => api.list('/treasury/payouts'), builder: _payouts),
            _ => AsyncView<Map<String, dynamic>>(key: ValueKey('y$_reload'), load: () => api.one('/treasury/summary'), builder: _payables),
          },
        ),
      ]),
    );
  }

  Widget _summary(BuildContext context, Map<String, dynamic> d) {
    final r = (d['receivables'] as Map?) ?? {};
    final p = (d['pools'] as Map?) ?? {};
    final cs = Theme.of(context).colorScheme;
    return ListView(physics: const AlwaysScrollableScrollPhysics(), padding: const EdgeInsets.only(bottom: 90), children: [
      const SectionTitle('Receivables'),
      StatGrid(children: [
        StatTile(label: 'Submitted, unpaid', value: money(r['receivable_submitted'])),
        StatTile(label: 'Overdue', value: money(r['overdue']), color: cs.error),
        StatTile(label: 'Not yet submitted', value: money(r['not_yet_submitted'])),
        StatTile(label: 'Collected this month', value: money(d['collected_this_month']), color: Colors.green.shade700),
      ]),
      const SectionTitle('Payment waterfall'),
      StatGrid(children: [
        StatTile(label: 'ISP pool (ready to pay)', value: money(p['vendor_pool'])),
        StatTile(label: 'Salary reserve', value: money(p['salary_reserve'])),
        StatTile(label: 'Loan EMI this month', value: '${d['loan_emi_coverage_pct'] ?? 0}%'),
        StatTile(label: 'Surplus', value: money(p['surplus_total']), color: Colors.green.shade700),
      ]),
      const SizedBox(height: 12),
      InfoRow('Salary target', money(d['salary_target'])),
      InfoRow('Salary coverage', '${d['salary_coverage_pct'] ?? 0}%'),
      InfoRow('Runway', d['runway_months'] == null ? 'Set salary burn in Settings' : '${d['runway_months']} months'),
      InfoRow('ISP cost accrued', money(p['vendor_accrued'])),
      InfoRow('ISP paid', money(p['vendor_paid'])),
      InfoRow('Still owed to ISPs', money(p['vendor_payable_outstanding'])),
      InfoRow('Loan paid', money(p['loan_paid'])),
      InfoRow('Salary paid', money(p['salary_paid'])),
    ]);
  }

  Widget _receipts(BuildContext context, List<Map<String, dynamic>> list) => ListView.builder(
        physics: const AlwaysScrollableScrollPhysics(),
        itemCount: list.isEmpty ? 1 : list.length,
        itemBuilder: (context, i) {
          if (list.isEmpty) return const EmptyNote('No payments received yet.');
          final r = list[i];
          return ListTile(
            title: Text('${money(r['amount'])} · ${r['customer_name']}'),
            subtitle: Text('${shortDate(r['received_date'])} · ${r['invoice_number']} · ${r['site_code']}\n${r['mode'] ?? ''} ${r['utr_ref'] ?? ''}'),
            isThreeLine: true,
            trailing: (num.tryParse('${r['tds_amount']}') ?? 0) > 0 ? Text('TDS ${money(r['tds_amount'])}', style: const TextStyle(fontSize: 12)) : null,
            onTap: () => Navigator.push(context, MaterialPageRoute(builder: (_) => InvoiceDetailScreen(id: '${r['invoice_id']}'))),
          );
        },
      );

  Widget _payouts(BuildContext context, List<Map<String, dynamic>> list) => ListView.builder(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.only(bottom: 90),
        itemCount: list.isEmpty ? 1 : list.length,
        itemBuilder: (context, i) {
          if (list.isEmpty) return const EmptyNote('No payouts yet.');
          final p = list[i];
          final what = p['category'] == 'VENDOR' ? '${p['vendor_name'] ?? 'ISP'} · ${p['site_code'] ?? ''}' : (p['category'] == 'LOAN' ? 'Loan EMI' : 'Salaries');
          return ListTile(
            leading: Icon(p['category'] == 'VENDOR' ? Icons.router_outlined : (p['category'] == 'LOAN' ? Icons.account_balance : Icons.groups_outlined)),
            title: Text('${money(p['amount'])} · $what'),
            subtitle: Text('${shortDate(p['paid_date'])} · ${p['reference'] ?? ''}${p['period_label'] != null ? ' · ${p['period_label']}' : ''}'),
          );
        },
      );

  Widget _payables(BuildContext context, Map<String, dynamic> d) {
    final rows = ((d['site_payables'] as List?) ?? []).cast<Map>();
    return ListView.builder(
      physics: const AlwaysScrollableScrollPhysics(),
      itemCount: rows.isEmpty ? 1 : rows.length,
      itemBuilder: (context, i) {
        if (rows.isEmpty) return const EmptyNote('Nothing owed to ISPs.');
        final r = rows[i];
        final unfunded = num.tryParse('${r['unfunded']}') ?? 0;
        return ListTile(
          title: Text('${r['vendor_name']} · ${r['site_code']}'),
          subtitle: Text('${r['site_name']} · ${r['customer_name']}\n'
              'Ready to pay ${money(r['ready_to_pay'])}${unfunded > 0 ? ' · unfunded ${money(unfunded)}' : ''}'),
          isThreeLine: true,
          trailing: Text(money(r['outstanding']), style: const TextStyle(fontWeight: FontWeight.w600)),
        );
      },
    );
  }
}
