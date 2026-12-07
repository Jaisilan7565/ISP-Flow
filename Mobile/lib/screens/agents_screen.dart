import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../api/api_client.dart';
import '../state/auth_state.dart';
import '../widgets/action_form.dart';
import '../widgets/actions.dart';
import '../widgets/common.dart';

const _agentNames = {
  'INVOICE_TRACKING': 'Invoice tracking',
  'PAYMENT_DUE_ALERTS': 'Payment due alerts',
  'PAYMENT_REMINDERS': 'Payment reminders',
  'PAYMENT_TRACKING': 'Payment tracking',
  'INVOICE_SEND_ALERTS': 'Invoice send alerts',
  'INVOICE_SEND': 'Invoice send alerts',
  'ISP_INVOICE_ALERTS': 'ISP invoice alerts',
  'LINK_MONITOR': 'Link monitor',
};

String _agentLabel(dynamic code) {
  final c = '$code';
  return _agentNames[c] ??
      c.split('_').map((w) => w.isEmpty ? w : w[0] + w.substring(1).toLowerCase()).join(' ');
}

/// What the daily 7 AM agents found: run status, overdue / due-soon invoices,
/// reminder counts, open "send the invoice" alerts and ISP renewal invoices still
/// to arrive. Billing managers can run the reminders now, mark an invoice-send
/// alert as done and mark an ISP invoice as received.
class AgentsScreen extends StatefulWidget {
  const AgentsScreen({super.key});

  @override
  State<AgentsScreen> createState() => _AgentsScreenState();
}

class _AgentsScreenState extends State<AgentsScreen> {
  Key _reload = UniqueKey();

  void _refresh() => setState(() => _reload = UniqueKey());

  Future<void> _runReminders() async {
    if (!await confirm(context, 'Run payment reminders now?',
        message: "Sends today's due / overdue reminder emails to the alert recipients (the 7 AM run does the same).", ok: 'Run now')) {
      return;
    }
    if (!mounted) return;
    if (await runAction(context, () => context.read<ApiClient>().post('/agents/reminders/run', {}), success: serverMessage) != null) _refresh();
  }

  Future<void> _markDone(Map a) async {
    final note = await askText(context, 'Invoice sent to ${a['client_name'] ?? 'client'}?', label: 'Note (optional)', ok: 'Mark sent');
    if (note == null || !mounted) return;
    if (await runAction(context, () => context.read<ApiClient>().post('/agents/invoice-alerts/${a['id']}/done', {'note': note}), success: serverMessage) != null) {
      _refresh();
    }
  }

  Future<void> _markIspReceived(Map a) async {
    final api = context.read<ApiClient>();
    final ok = await openActionForm(
      context,
      title: 'ISP invoice received',
      intro: '${a['isp_name'] ?? 'ISP'} · ${a['site_code'] ?? ''} · renewal ${shortDate(a['renewal_date'])}\n'
          'Expected ${money(a['expected_amount'])}. Saving stops the reminder emails.',
      saveLabel: 'Mark received',
      success: 'Marked as received',
      fields: [
        const FSpec('invoiceNumber', 'ISP invoice number'),
        FSpec('amount', 'Invoice amount incl. GST (₹)', type: FType.number, initial: a['expected_amount']),
        const FSpec('invoiceDate', 'Invoice date', type: FType.date),
        const FSpec('note', 'Note', type: FType.multiline),
      ],
      submit: (body) => api.post('/agents/isp-invoice-alerts/${a['id']}/received', body),
    );
    if (ok && mounted) _refresh();
  }

  @override
  Widget build(BuildContext context) {
    final api = context.read<ApiClient>();
    final manage = context.watch<AuthState>().can('billing.manage');
    return AsyncView<Map<String, dynamic>>(
      key: _reload,
      load: api.agentsOverview,
      builder: (context, d) {
        final summary = (d['invoice_summary'] as Map?) ?? {};
        final upcoming = (d['upcoming'] as Map?) ?? {};
        final dueSoon = (upcoming['upcoming'] as List?) ?? [];
        final overdue = (upcoming['overdue'] as List?) ?? [];
        final reminders = (d['reminders'] as Map?) ?? {};
        final alerts = (d['invoice_alerts_open'] as List?) ?? [];
        final ispAlerts = (d['isp_invoice_alerts_open'] as List?) ?? [];
        final runs = (d['last_runs'] as List?) ?? [];
        final email = (d['email'] as Map?) ?? {};
        final cs = Theme.of(context).colorScheme;

        return ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: const EdgeInsets.only(bottom: 24),
          children: [
            const SectionTitle('Headlines'),
            StatGrid(children: [
              StatTile(label: 'Overdue', value: money(summary['total_overdue']), color: cs.error),
              StatTile(label: 'Outstanding (submitted)', value: money(summary['total_outstanding_submitted'])),
              StatTile(label: 'Not yet submitted', value: money(summary['not_yet_submitted_value'])),
              StatTile(label: 'Reminders sent today', value: '${reminders['sent_today'] ?? 0}'),
            ]),
            if (email['reminders_enabled'] == false || email['smtp_configured'] == false)
              Card(
                color: cs.errorContainer,
                margin: const EdgeInsets.fromLTRB(16, 12, 16, 0),
                child: ListTile(
                  leading: Icon(Icons.mark_email_unread_outlined, color: cs.onErrorContainer),
                  title: Text(
                    email['smtp_configured'] == false
                        ? 'Email is not set up on the server. Alerts are not being sent.'
                        : 'Payment reminders are switched off.',
                    style: TextStyle(color: cs.onErrorContainer),
                  ),
                ),
              ),
            SectionTitle('Agents · last run',
                trailing: manage ? TextButton.icon(onPressed: _runReminders, icon: const Icon(Icons.play_arrow), label: const Text('Run reminders')) : null),
            if (runs.isEmpty) const EmptyNote('No runs yet. Agents run daily at 7:00 AM.'),
            for (final r in runs.cast<Map>()) _RunTile(run: r),
            SectionTitle('Overdue invoices', trailing: Text('${overdue.length}')),
            if (overdue.isEmpty) const EmptyNote('None overdue.'),
            for (final i in overdue.cast<Map>()) _InvoiceTile(inv: i, overdue: true),
            SectionTitle('Due in next 7 days', trailing: Text('${dueSoon.length}')),
            if (dueSoon.isEmpty) const EmptyNote('Nothing due this week.'),
            for (final i in dueSoon.cast<Map>()) _InvoiceTile(inv: i),
            SectionTitle('Invoices to send (open alerts)', trailing: Text('${alerts.length}')),
            if (alerts.isEmpty) const EmptyNote('No open invoice-send alerts.'),
            for (final a in alerts.cast<Map>())
              ListTile(
                leading: const Icon(Icons.outgoing_mail),
                title: Text('${a['site_code'] ?? ''} · ${a['client_name'] ?? ''}'),
                subtitle: Text([
                  a['site_name'],
                  'Cycle ${a['cycle_no']} renews ${shortDate(a['renewal_date'])}',
                  '${a['emails_sent'] ?? 0} email(s) sent',
                ].whereType<String>().join('\n')),
                isThreeLine: true,
                trailing: _DaysChip(days: a['days_to_renewal']),
                onTap: manage ? () => _markDone(a) : null,
              ),
            if (manage && alerts.isNotEmpty) const EmptyNote('Tap an alert once the invoice is sent to stop its reminders.'),
            SectionTitle('ISP invoices to receive', trailing: Text('${ispAlerts.length}')),
            if (ispAlerts.isEmpty) const EmptyNote('No ISP renewal invoices waiting.'),
            for (final a in ispAlerts.cast<Map>())
              ListTile(
                leading: const Icon(Icons.move_to_inbox_outlined),
                title: Text('${a['isp_name'] ?? 'ISP'} · ${a['site_code'] ?? ''}'),
                subtitle: Text([
                  '${a['client_name'] ?? ''} · renews ${shortDate(a['renewal_date'])}',
                  'Expected ${money(a['expected_amount'])} · pay ISP by ${shortDate(a['isp_pay_by'])}',
                  '${a['emails_sent'] ?? 0} email(s) sent',
                ].join('\n')),
                isThreeLine: true,
                trailing: _DaysChip(days: a['days_to_renewal']),
                onTap: manage ? () => _markIspReceived(a) : null,
              ),
            if (manage && ispAlerts.isNotEmpty)
              const EmptyNote('Tap an ISP invoice once it arrives (or record it under ISPs & Vendors) to stop its reminders.'),
          ],
        );
      },
    );
  }
}

class _RunTile extends StatelessWidget {
  const _RunTile({required this.run});
  final Map run;

  String? _summaryText() {
    var s = run['summary'];
    if (s is String) {
      try {
        s = jsonDecode(s);
      } catch (_) {
        return s;
      }
    }
    if (s is! Map) return null;
    final parts = <String>[];
    void add(String key, String label) {
      final v = s[key];
      if (v is List && v.isNotEmpty) parts.add('${v.length} $label');
      if (v is num && v > 0) parts.add('$v $label');
    }

    add('sent', 'sent');
    add('failed', 'failed');
    add('overdue_found', 'overdue');
    add('due_soon_found', 'due soon');
    add('opened', 'opened');
    if (s['disabled'] == true) parts.add('disabled in settings');
    return parts.isEmpty ? null : parts.join(' · ');
  }

  @override
  Widget build(BuildContext context) {
    final ok = run['status'] == 'SUCCESS';
    final running = run['status'] == 'RUNNING';
    final cs = Theme.of(context).colorScheme;
    final sub = [dateTime(run['started_at']), _summaryText(), if (run['error'] != null) '${run['error']}']
        .whereType<String>()
        .join('\n');
    return ListTile(
      leading: Icon(
        running ? Icons.autorenew : (ok ? Icons.check_circle : Icons.error),
        color: running ? cs.primary : (ok ? Colors.green.shade700 : cs.error),
      ),
      title: Text(_agentLabel(run['agent'])),
      subtitle: Text(sub),
      isThreeLine: sub.contains('\n'),
    );
  }
}

class _InvoiceTile extends StatelessWidget {
  const _InvoiceTile({required this.inv, this.overdue = false});
  final Map inv;
  final bool overdue;

  @override
  Widget build(BuildContext context) {
    return ListTile(
      title: Text('${inv['customer_name'] ?? ''}'),
      subtitle: Text('${inv['invoice_number']} · ${inv['site_code'] ?? ''}\nDue ${shortDate(inv['due_date'])}'),
      isThreeLine: true,
      trailing: Column(
        mainAxisAlignment: MainAxisAlignment.center,
        crossAxisAlignment: CrossAxisAlignment.end,
        children: [
          Text(money(inv['outstanding']), style: const TextStyle(fontWeight: FontWeight.w600)),
          const SizedBox(height: 4),
          _DaysChip(days: inv['days_to_due']),
        ],
      ),
    );
  }
}

class _DaysChip extends StatelessWidget {
  const _DaysChip({required this.days});
  final dynamic days;

  @override
  Widget build(BuildContext context) {
    final n = days is num ? days.toInt() : int.tryParse('$days');
    if (n == null) return const SizedBox.shrink();
    final cs = Theme.of(context).colorScheme;
    final late = n < 0;
    final label = late ? '${-n}d late' : (n == 0 ? 'today' : 'in ${n}d');
    final color = late ? cs.error : (n <= 2 ? Colors.orange.shade800 : cs.primary);
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
      decoration: BoxDecoration(color: color.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(10)),
      child: Text(label, style: TextStyle(color: color, fontSize: 12, fontWeight: FontWeight.w600)),
    );
  }
}
