import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../api/api_client.dart';
import '../widgets/actions.dart';
import '../widgets/common.dart';
import '../widgets/status.dart';

const _stages = ['FEASIBILITY', 'COMMERCIAL', 'IMPLEMENTATION', 'BILLING', 'PAYMENT'];
const _stageLabels = ['Feasibility', 'Quote', 'Delivery', 'Billing', 'Payment'];

/// Site 360: the whole chain for one site (GET /dashboard/lifecycle/:id).
/// Accepts a feasibility, quote, site or invoice id.
class Site360Screen extends StatelessWidget {
  const Site360Screen({super.key, required this.id});
  final String id;

  @override
  Widget build(BuildContext context) {
    final api = context.read<ApiClient>();
    return Scaffold(
      appBar: AppBar(title: const Text('Site 360')),
      body: AsyncView<Map<String, dynamic>>(
        load: () => api.one('/dashboard/lifecycle/$id'),
        builder: (context, d) {
          final f = (d['feasibility'] as Map?) ?? {};
          final q = d['quote'] as Map?;
          final s = d['site'] as Map?;
          final blockers = (d['blockers'] as List?) ?? [];
          final invoices = (d['invoices'] as List?) ?? [];
          final receipts = (d['receipts'] as List?) ?? [];
          final docs = (d['documents'] as List?) ?? [];
          final timeline = (d['timeline'] as List?) ?? [];
          final stage = _stages.indexOf('${d['stage']}');
          final t = Theme.of(context);

          return ListView(
            physics: const AlwaysScrollableScrollPhysics(),
            padding: const EdgeInsets.only(bottom: 32),
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 16, 16, 4),
                child: Text('${f['site_name'] ?? ''}', style: t.textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w700)),
              ),
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 16),
                child: Text('${f['customer_name'] ?? ''} · ${f['code'] ?? ''}${f['order_code'] != null ? ' · ${f['order_code']}' : ''}'),
              ),
              _StageBar(current: stage),
              const SectionTitle('Feasibility'),
              InfoRow('Status', statusLabel(f['status'])),
              InfoRow('Address', f['address'], icon: Icons.map_outlined, onTap: () => openMap(context, f)),
              InfoRow('Bandwidth', f['bandwidth_mbps'] == null ? null : '${f['bandwidth_mbps']} Mbps'),
              InfoRow('Surveyor', f['assigned_name']),
              InfoRow('Site contact', [f['site_contact_name'], f['site_contact_phone']].whereType<String>().join(' · '),
                  onTap: f['site_contact_phone'] == null ? null : () => callPhone(context, f['site_contact_phone'] as String)),
              if (q != null) ...[
                const SectionTitle('Quote'),
                InfoRow('Quote', '${q['code']} · ${statusLabel(q['status'])}'),
                if (q['restricted'] != true) ...[
                  InfoRow('Final value', q['finalized_value'] == null ? null : money(q['finalized_value'])),
                  InfoRow('Final ISP', q['final_vendor_name']),
                ],
              ],
              if (s != null) ...[
                const SectionTitle('Site'),
                InfoRow('Site', '${s['code']} · ${statusLabel(s['status'])}'),
                InfoRow('ISP', s['vendor_name']),
                InfoRow('Owner', s['owner_name']),
                InfoRow('PO number', s['po_number']),
                InfoRow('Target live', shortDate(s['target_live_date'])),
                InfoRow('Live date', s['live_date'] == null ? null : shortDate(s['live_date'])),
                if (s['client_mrc'] != null) InfoRow('Client MRC', money(s['client_mrc'])),
              ],
              if (blockers.isNotEmpty) ...[
                const SectionTitle('Pending with'),
                for (final b in blockers.cast<Map>())
                  ListTile(
                    dense: true,
                    leading: Icon(b['resolved_at'] == null ? Icons.pause_circle : Icons.check_circle,
                        color: b['resolved_at'] == null ? t.colorScheme.error : Colors.green.shade700),
                    title: Text('${statusLabel(b['party'])}: ${b['reason'] ?? ''}'),
                    subtitle: Text('Raised ${shortDate(b['raised_at'])}'
                        '${b['resolved_at'] != null ? ' · resolved ${shortDate(b['resolved_at'])}' : ''}'),
                  ),
              ],
              if (invoices.isNotEmpty) ...[
                const SectionTitle('Invoices'),
                for (final i in invoices.cast<Map>())
                  ListTile(
                    dense: true,
                    title: Text('${i['invoice_number'] ?? 'Draft'} · cycle ${i['cycle_no'] ?? '-'}'),
                    subtitle: Text('${shortDate(i['invoice_date'])} · due ${shortDate(i['due_date'])}'),
                    trailing: Column(mainAxisAlignment: MainAxisAlignment.center, crossAxisAlignment: CrossAxisAlignment.end, children: [
                      Text(money(i['total_amount'])),
                      StatusChip(i['status']),
                    ]),
                  ),
              ],
              if (receipts.isNotEmpty) ...[
                const SectionTitle('Payments received'),
                for (final r in receipts.cast<Map>())
                  ListTile(
                    dense: true,
                    title: Text(money(r['amount'])),
                    subtitle: Text('${shortDate(r['received_date'])} · ${r['invoice_number'] ?? ''}'),
                  ),
              ],
              if (docs.isNotEmpty) ...[
                const SectionTitle('Documents'),
                for (final doc in docs.cast<Map>())
                  ListTile(
                    dense: true,
                    leading: const Icon(Icons.attach_file),
                    title: Text('${doc['file_name'] ?? doc['doc_type']}'),
                    subtitle: Text('${statusLabel(doc['doc_type'])} · ${shortDate(doc['created_at'])}'),
                  ),
              ],
              const SectionTitle('Timeline'),
              if (timeline.isEmpty) const EmptyNote('No activity yet.'),
              for (final a in timeline.reversed.cast<Map>())
                ListTile(
                  dense: true,
                  leading: const Icon(Icons.circle, size: 10),
                  minLeadingWidth: 10,
                  title: Text('${a['message'] ?? a['action']}'),
                  subtitle: Text([a['user_name'], dateTime(a['created_at'])].whereType<String>().join(' · ')),
                ),
            ],
          );
        },
      ),
    );
  }
}

class _StageBar extends StatelessWidget {
  const _StageBar({required this.current});
  final int current;

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 16, 16, 0),
      child: Row(children: [
        for (var i = 0; i < _stageLabels.length; i++)
          Expanded(
            child: Column(children: [
              Container(
                height: 6,
                margin: const EdgeInsets.symmetric(horizontal: 2),
                decoration: BoxDecoration(
                  color: i <= current ? cs.primary : cs.surfaceContainerHighest,
                  borderRadius: BorderRadius.circular(3),
                ),
              ),
              const SizedBox(height: 4),
              Text(_stageLabels[i],
                  style: TextStyle(fontSize: 10, color: i == current ? cs.primary : cs.outline,
                      fontWeight: i == current ? FontWeight.w700 : FontWeight.normal)),
            ]),
          ),
      ]),
    );
  }
}
