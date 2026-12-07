import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../api/api_client.dart';
import '../../api/lookups.dart';
import '../../state/auth_state.dart';
import '../../widgets/action_form.dart';
import '../../widgets/actions.dart';
import '../../widgets/common.dart';
import '../../widgets/documents_panel.dart';
import '../../widgets/status.dart';
import '../site360_screen.dart';
import 'quote_options_form.dart';

/// One quote: options with margins, and Commercial actions
/// (edit options, send, Bid Win with budget split, mark lost).
class QuoteDetailScreen extends StatefulWidget {
  const QuoteDetailScreen({super.key, required this.id});
  final String id;

  @override
  State<QuoteDetailScreen> createState() => _QuoteDetailScreenState();
}

class _QuoteDetailScreenState extends State<QuoteDetailScreen> {
  Key _reload = UniqueKey();
  Map<String, dynamic>? _q;

  ApiClient get _api => context.read<ApiClient>();
  void _refresh() => setState(() => _reload = UniqueKey());

  Future<void> _send(Map q) async {
    if (!await confirm(context, 'Mark ${q['code']} as sent to the client?', ok: 'Mark sent')) return;
    if (!mounted) return;
    if (await runAction(context, () => _api.post('/quotes/${q['id']}/send', {}), success: 'Quote marked sent') != null) _refresh();
  }

  Future<void> _lost(Map q) async {
    final reason = await askText(context, 'Bid lost', label: 'Reason *', minLength: 3, ok: 'Mark lost');
    if (reason == null || !mounted) return;
    if (await runAction(context, () => _api.post('/quotes/${q['id']}/lost', {'reason': reason}), success: 'Marked lost') != null) _refresh();
  }

  Future<void> _bidWin(Map q) async {
    final opts = ((q['options'] as List?) ?? []).cast<Map>();
    final partners = await runAction(context, () => _api.list('/admin/vendors'));
    if (partners == null || !mounted) return;
    final ok = await openActionForm(
      context,
      title: 'Bid Win · ${q['code']}',
      intro: 'Pick the winning option. Budget A (ISP) + B (partner) + C (capex) must add up to 100%. '
          'A site is created in Implementation, waiting for the client PO.',
      saveLabel: 'Record Bid Win',
      success: 'Bid won, site created',
      fields: [
        FSpec('optionNo', 'Winning option', type: FType.choice, required: true, options: [
          for (final o in opts) ('${o['option_no']}', 'Quote-${o['option_no']}: ${o['vendor_name']} · ${money(o['client_mrc'])}/mo'),
        ]),
        const FSpec('finalClientMrc', 'Final client MRC ₹ (if changed)', type: FType.number),
        const FSpec('finalClientOtc', 'Final client OTC ₹ (if changed)', type: FType.number),
        if (((q['static_ip_count'] as num?) ?? 0) > 0) const FSpec('finalClientIpMrc', 'Final static IP ₹/month (if changed)', type: FType.number),
        FSpec('contractMonths', 'Contract months', type: FType.integer, initial: q['contract_months']),
        const FSpec('vendorPct', 'Budget A: ISP %', type: FType.number, required: true, initial: 100),
        const FSpec('partnerPct', 'Budget B: partner %', type: FType.number, required: true, initial: 0),
        const FSpec('capexPct', 'Budget C: capex %', type: FType.number, required: true, initial: 0),
        FSpec('partnerVendorId', 'Partner (if B > 0)', type: FType.choice, options: [
          for (final v in partners.where((v) => v['vendor_type'] != 'ISP')) ('${v['id']}', '${v['name']}'),
        ]),
      ],
      submit: (b) {
        b['optionNo'] = int.parse('${b['optionNo']}');
        return _api.post('/quotes/${q['id']}/bid-win', b);
      },
    );
    if (ok) _refresh();
  }

  Future<void> _editOptions(Map<String, dynamic> q) async {
    final isps = await runAction(context, () => _api.isps());
    if (isps == null || !mounted) return;
    final ok = await Navigator.push<bool>(context, MaterialPageRoute(builder: (_) => QuoteOptionsForm(quote: q, isps: isps)));
    if (ok == true) _refresh();
  }

  @override
  Widget build(BuildContext context) {
    final auth = context.watch<AuthState>();
    return Scaffold(
      appBar: AppBar(
        title: Text('${_q?['code'] ?? 'Quote'}'),
        actions: [
          IconButton(
            tooltip: 'Site 360',
            icon: const Icon(Icons.account_tree_outlined),
            onPressed: () => Navigator.push(context, MaterialPageRoute(builder: (_) => Site360Screen(id: widget.id))),
          ),
        ],
      ),
      body: AsyncView<Map<String, dynamic>>(
        key: _reload,
        load: () async {
          final d = await _api.one('/quotes/${widget.id}');
          if (mounted) setState(() => _q = d);
          return d;
        },
        builder: (context, q) {
          final s = '${q['status']}';
          final opts = ((q['options'] as List?) ?? []).cast<Map>();
          final manage = auth.can('commercial.manage');
          final t = Theme.of(context);
          return ListView(
            physics: const AlwaysScrollableScrollPhysics(),
            padding: const EdgeInsets.only(bottom: 32),
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 16, 16, 4),
                child: Row(children: [
                  Expanded(child: Text('${q['site_name']}', style: t.textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w700))),
                  StatusChip(s),
                ]),
              ),
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 16),
                child: Text('${q['customer_name']} · ${q['bandwidth_mbps']} Mbps · ${q['contract_months']} months'),
              ),
              if (manage)
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 16, 16, 0),
                  child: Wrap(spacing: 8, runSpacing: 8, children: [
                    if (s == 'DRAFT' || s == 'SENT')
                      OutlinedButton.icon(onPressed: () => _editOptions(q), icon: const Icon(Icons.edit_outlined), label: const Text('Edit options')),
                    if (s == 'DRAFT') FilledButton.icon(onPressed: () => _send(q), icon: const Icon(Icons.send), label: const Text('Mark sent')),
                    if (s == 'SENT') FilledButton.icon(onPressed: () => _bidWin(q), icon: const Icon(Icons.emoji_events_outlined), label: const Text('Bid Win')),
                    if (s == 'DRAFT' || s == 'SENT') OutlinedButton.icon(onPressed: () => _lost(q), icon: const Icon(Icons.thumb_down_outlined), label: const Text('Lost')),
                  ]),
                ),
              if (s == 'LOST') Card(color: t.colorScheme.errorContainer, margin: const EdgeInsets.all(16), child: ListTile(title: Text('Lost: ${q['lost_reason'] ?? ''}'))),
              const SectionTitle('Details'),
              InfoRow('Feasibility', q['feasibility_code']),
              InfoRow('Order', q['order_code']),
              InfoRow('Field owner', q['field_owner_name']),
              InfoRow('Sent', q['sent_at'] == null ? null : shortDate(q['sent_at'])),
              if (s == 'WON') ...[
                InfoRow('Won option', 'Quote-${q['won_option_no']} · ${q['final_vendor_name'] ?? ''}'),
                InfoRow('Final client', '${money(q['final_client_mrc'])}/mo · OTC ${money(q['final_client_otc'])}'),
                InfoRow('Contract value', money(q['finalized_value'])),
                InfoRow('Budget A / B / C', '${q['vendor_pct']}% / ${q['partner_pct']}% / ${q['capex_pct']}%'),
                if (q['partner_vendor_name'] != null) InfoRow('Partner', q['partner_vendor_name']),
                if (q['site_code'] != null) InfoRow('Site', '${q['site_code']} · ${statusLabel(q['site_status'])}'),
              ],
              SectionTitle('Options', trailing: Text('${opts.length}')),
              for (final o in opts)
                Card(
                  margin: const EdgeInsets.symmetric(horizontal: 16, vertical: 4),
                  child: Padding(
                    padding: const EdgeInsets.all(12),
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Row(children: [
                        Expanded(child: Text('Quote-${o['option_no']} · ${o['vendor_name']}', style: const TextStyle(fontWeight: FontWeight.w600))),
                        if (q['won_option_no'] == o['option_no']) const StatusChip('WON'),
                      ]),
                      const SizedBox(height: 6),
                      Text('Client: ${money(o['client_mrc'])}/mo · OTC ${money(o['client_otc'])}'
                          '${(num.tryParse('${o['client_ip_mrc']}') ?? 0) > 0 ? ' · IP ${money(o['client_ip_mrc'])}' : ''}'),
                      Text('ISP: ${money(o['vendor_mrc'])}/mo · OTC ${money(o['vendor_otc'])}'
                          '${(num.tryParse('${o['vendor_ip_mrc']}') ?? 0) > 0 ? ' · IP ${money(o['vendor_ip_mrc'])}' : ''}'),
                      const SizedBox(height: 4),
                      Text('Contract ${money(o['client_total'])} · margin ${money(o['margin'])} (${o['margin_pct']}%)',
                          style: TextStyle(fontWeight: FontWeight.w600, color: (o['margin'] as num) < 0 ? t.colorScheme.error : Colors.green.shade700)),
                      if (o['sla_pct'] != null) Text('SLA ${o['sla_pct']}%'),
                      if ((o['notes'] ?? '').toString().isNotEmpty) Text('${o['notes']}', style: t.textTheme.bodySmall),
                    ]),
                  ),
                ),
              DocumentsPanel(entityType: 'QUOTE', entityId: widget.id),
            ],
          );
        },
      ),
    );
  }
}
