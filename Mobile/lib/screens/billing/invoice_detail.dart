import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../api/api_client.dart';
import '../../state/auth_state.dart';
import '../../widgets/action_form.dart';
import '../../widgets/actions.dart';
import '../../widgets/common.dart';
import '../../widgets/documents_panel.dart';
import '../../widgets/form_fields.dart';
import '../../widgets/status.dart';
import '../site360_screen.dart';

/// One invoice: amounts, submission, payments, credit notes, and billing actions.
class InvoiceDetailScreen extends StatefulWidget {
  const InvoiceDetailScreen({super.key, required this.id});
  final String id;

  @override
  State<InvoiceDetailScreen> createState() => _InvoiceDetailScreenState();
}

class _InvoiceDetailScreenState extends State<InvoiceDetailScreen> {
  Key _reload = UniqueKey();
  Map<String, dynamic>? _inv;

  ApiClient get _api => context.read<ApiClient>();
  void _refresh() => setState(() => _reload = UniqueKey());

  Future<void> _go(String title, List<FSpec> fields, Future<dynamic> Function(Map<String, dynamic>) submit,
      {String? intro, String saveLabel = 'Save', String? success}) async {
    if (await openActionForm(context, title: title, fields: fields, submit: submit, intro: intro, saveLabel: saveLabel, success: success)) _refresh();
  }

  List<Widget> _actions(AuthState auth, Map i) {
    final st = '${i['status']}';
    final out = <Widget>[];
    void add(String label, IconData icon, VoidCallback onTap, {bool primary = false}) => out.add(primary
        ? FilledButton.icon(onPressed: onTap, icon: Icon(icon), label: Text(label))
        : OutlinedButton.icon(onPressed: onTap, icon: Icon(icon), label: Text(label)));
    final billing = auth.can('billing.manage');
    final canReceive = auth.can('treasury.manage') || billing;

    if (billing && st == 'PENDING_SUBMISSION') {
      add('Record submission', Icons.outbox, () => _go('Submitted to client', [
            const FSpec('submissionMode', 'How', type: FType.choice, required: true,
                options: [('PHYSICAL', 'By hand'), ('COURIER', 'Courier'), ('PORTAL', 'Client portal'), ('EMAIL', 'Email')]),
            FSpec('submissionDate', 'Submission date', type: FType.date, required: true, initial: todayIso()),
            const FSpec('courierAwb', 'Courier AWB (if courier)'),
            const FSpec('acknowledgedBy', 'Received by (if by hand)'),
            const FSpec('remarks', 'Remarks', type: FType.multiline),
          ], (b) => _api.post('/invoices/${i['id']}/submission', b), success: 'Submission recorded',
              intro: 'Upload the acknowledgement / courier receipt below afterwards.'), primary: true);
    }
    if (canReceive && ['SUBMITTED', 'PARTIALLY_PAID'].contains(st)) {
      add('Record payment', Icons.payments_outlined, () => _go('Payment received', [
            FSpec('amount', 'Amount received ₹', type: FType.number, required: true, initial: i['outstanding']),
            const FSpec('tdsAmount', 'TDS deducted ₹', type: FType.number, initial: 0),
            FSpec('receivedDate', 'Received on', type: FType.date, required: true, initial: todayIso()),
            const FSpec('utrRef', 'UTR / cheque no.', required: true, minLength: 4),
            const FSpec('mode', 'Mode', type: FType.choice, required: true, initial: 'NEFT',
                options: [('NEFT', 'NEFT'), ('RTGS', 'RTGS'), ('IMPS', 'IMPS'), ('UPI', 'UPI'), ('CHEQUE', 'Cheque'), ('OTHER', 'Other')]),
            const FSpec('remarks', 'Remarks', type: FType.multiline),
          ], (b) => _api.post('/treasury/receipts', {...b, 'invoiceId': i['id']}), success: serverMessage, saveLabel: 'Save payment'), primary: true);
    }
    if (billing && !['CANCELLED'].contains(st)) {
      add('Credit note', Icons.remove_circle_outline, () => _go('Credit note', [
            const FSpec('amount', 'Credit before GST ₹', type: FType.number, required: true),
            const FSpec('reason', 'Reason', type: FType.multiline, required: true, minLength: 3),
            const FSpec('reduceIspCost', 'Also reduce ISP cost ₹', type: FType.number, initial: 0),
          ], (b) => _api.post('/invoices/${i['id']}/credit-notes', b), success: serverMessage, intro: 'GST is added at the bill rate.'));
    }
    num n(String k) => num.tryParse('${i[k]}') ?? 0;
    if (billing && st != 'CANCELLED' && n('amount_received') == 0 && n('tds_amount') == 0 && n('credit_amount') == 0) {
      add('Cancel', Icons.cancel_outlined, () => _go('Cancel ${i['invoice_number']}', [
            const FSpec('reason', 'Reason', type: FType.multiline, required: true, minLength: 3),
            const FSpec('reissue', 'Raise a corrected bill for the same cycle', type: FType.toggle, initial: true),
          ], (b) => _api.post('/invoices/${i['id']}/cancel', b), success: serverMessage, saveLabel: 'Cancel invoice'));
    }
    return out;
  }

  @override
  Widget build(BuildContext context) {
    final auth = context.watch<AuthState>();
    return Scaffold(
      appBar: AppBar(
        title: Text('${_inv?['invoice_number'] ?? 'Invoice'}'),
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
          final d = await _api.one('/invoices/${widget.id}');
          if (mounted) setState(() => _inv = d);
          return d;
        },
        builder: (context, i) {
          final t = Theme.of(context);
          final receipts = ((i['receipts'] as List?) ?? []).cast<Map>();
          final notes = ((i['credit_notes'] as List?) ?? []).cast<Map>();
          final actions = _actions(auth, i);
          return ListView(
            physics: const AlwaysScrollableScrollPhysics(),
            padding: const EdgeInsets.only(bottom: 32),
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 16, 16, 4),
                child: Row(children: [
                  Expanded(child: Text('${i['customer_name']}', style: t.textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w700))),
                  StatusChip(i['is_overdue'] == true ? 'OVERDUE' : i['status']),
                ]),
              ),
              Padding(padding: const EdgeInsets.symmetric(horizontal: 16), child: Text('${i['site_code']} · ${i['site_name']} · ${i['label']}')),
              const SizedBox(height: 12),
              StatGrid(children: [
                StatTile(label: 'Invoice total', value: money(i['total_amount'])),
                StatTile(label: 'Outstanding', value: money(i['outstanding']), color: i['is_overdue'] == true ? t.colorScheme.error : null),
                StatTile(label: 'Received', value: money(i['amount_received']), color: Colors.green.shade700),
                StatTile(label: 'TDS + credit', value: money((num.tryParse('${i['tds_amount']}') ?? 0) + (num.tryParse('${i['credit_amount']}') ?? 0))),
              ]),
              if (actions.isNotEmpty) Padding(padding: const EdgeInsets.fromLTRB(16, 16, 16, 0), child: Wrap(spacing: 8, runSpacing: 8, children: actions)),
              const SectionTitle('Bill'),
              InfoRow('Invoice date', shortDate(i['invoice_date'])),
              InfoRow('Period', i['period_start'] == null ? null : '${shortDate(i['period_start'])} – ${shortDate(i['period_end'])}'),
              InfoRow('Due', i['due_date'] == null ? null : shortDate(i['due_date'])),
              InfoRow('Bandwidth', '${i['bandwidth_mbps']} Mbps'),
              InfoRow('Taxable', money(i['base_amount'])),
              InfoRow('GST', money(i['gst_amount'])),
              InfoRow('PO', [i['po_number'], i['po_date'] == null ? null : shortDate(i['po_date'])].whereType<String>().join(' · ')),
              InfoRow('Client GSTIN', i['customer_gstin']),
              if ((num.tryParse('${i['excess_received']}') ?? 0) > 0) InfoRow('Excess received', money(i['excess_received'])),
              if (i['submission_date'] != null) ...[
                const SectionTitle('Submission'),
                InfoRow('Submitted', '${shortDate(i['submission_date'])} · ${statusLabel(i['submission_mode'])}'),
                if (i['courier_awb'] != null) InfoRow('Courier AWB', i['courier_awb']),
                if (i['acknowledged_by'] != null) InfoRow('Received by', i['acknowledged_by']),
              ],
              if (i['submission_remarks'] != null) InfoRow('Remarks', i['submission_remarks']),
              if (receipts.isNotEmpty) ...[
                const SectionTitle('Payments'),
                for (final r in receipts)
                  ListTile(
                    dense: true,
                    leading: const Icon(Icons.payments_outlined),
                    title: Text('${money(r['amount'])}${(num.tryParse('${r['tds_amount']}') ?? 0) > 0 ? ' + TDS ${money(r['tds_amount'])}' : ''}'),
                    subtitle: Text('${shortDate(r['received_date'])} · ${r['mode'] ?? ''} ${r['utr_ref'] ?? ''}'),
                  ),
              ],
              if (notes.isNotEmpty) ...[
                const SectionTitle('Credit notes'),
                for (final n in notes)
                  ListTile(
                    dense: true,
                    title: Text('${n['credit_number'] ?? ''} · ${money(n['total_amount'])}'),
                    subtitle: Text('${shortDate(n['credit_date'] ?? n['created_at'])} · ${n['reason'] ?? ''}'),
                  ),
              ],
              DocumentsPanel(entityType: 'INVOICE', entityId: widget.id),
            ],
          );
        },
      ),
    );
  }
}
