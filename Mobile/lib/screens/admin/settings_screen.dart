import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../api/api_client.dart';
import '../../state/auth_state.dart';
import '../../widgets/action_form.dart';
import '../../widgets/actions.dart';
import '../../widgets/common.dart';
import '../../widgets/form_fields.dart';
import '../../widgets/status.dart';
import 'activity_screen.dart';
import 'change_password_screen.dart';

/// Settings: my account, company / billing defaults, AI agent alerts.
class SettingsScreen extends StatefulWidget {
  const SettingsScreen({super.key});

  @override
  State<SettingsScreen> createState() => _SettingsScreenState();
}

class _SettingsScreenState extends State<SettingsScreen> {
  Key _reload = UniqueKey();

  ApiClient get _api => context.read<ApiClient>();
  void _refresh() => setState(() => _reload = UniqueKey());

  Future<void> _editCompany(Map s) async {
    final ok = await openActionForm(
      context,
      title: 'Company & billing',
      success: serverMessage,
      fields: [
        FSpec('companyGstin', 'Company GSTIN', initial: s['company_gstin'], validator: vGstin),
        FSpec('companyAddress', 'Company address', type: FType.multiline, initial: s['company_address']),
        FSpec('companyState', 'Company state', initial: s['company_state']),
        FSpec('invoicePrefix', 'Invoice prefix', required: true, initial: s['invoice_prefix']),
        FSpec('authorityLabel', 'Authorised signatory label', required: true, initial: s['authority_label']),
        FSpec('gstPct', 'GST %', type: FType.number, required: true, initial: s['gst_pct']),
        FSpec('defaultVendorPct', 'Default ISP share %', type: FType.number, required: true, initial: s['default_vendor_pct']),
        FSpec('defaultPartnerPct', 'Default partner share %', type: FType.number, required: true, initial: s['default_partner_pct']),
        FSpec('defaultCapexPct', 'Default capex %', type: FType.number, required: true, initial: s['default_capex_pct']),
        FSpec('defaultContractMonths', 'Default contract (months)', type: FType.integer, required: true, initial: s['default_contract_months']),
        FSpec('defaultCreditDays', 'Client credit days', type: FType.integer, required: true, initial: s['default_credit_days']),
        FSpec('defaultSlaDays', 'Delivery SLA (days)', type: FType.integer, required: true, initial: s['default_sla_days']),
        FSpec('monthlySalaryBurn', 'Monthly salaries ₹', type: FType.number, required: true, initial: s['monthly_salary_burn']),
        FSpec('salaryReserveMonths', 'Salary reserve (months)', type: FType.integer, required: true, initial: s['salary_reserve_months']),
        FSpec('loanEmiMonthly', 'Loan EMI per month ₹', type: FType.number, required: true, initial: s['loan_emi_monthly']),
        FSpec('loanAccountRef', 'Loan account ref', initial: s['loan_account_ref']),
      ],
      submit: (b) => _api.put('/admin/settings', b),
    );
    if (ok) _refresh();
  }

  Future<void> _editAgents(Map a) async {
    final ok = await openActionForm(
      context,
      title: 'AI agent alerts',
      success: serverMessage,
      fields: [
        FSpec('reminderEmails', 'Alert emails (comma separated)', type: FType.multiline, initial: a['reminder_emails'] ?? ''),
        FSpec('remindersEnabled', 'Payment due reminders', type: FType.toggle, initial: a['reminders_enabled'] == true),
        FSpec('reminderDaysBefore', 'Remind days before due (1–30)', type: FType.integer, required: true, initial: a['reminder_days_before'] ?? 2),
        FSpec('overdueAlertsEnabled', 'Overdue alerts', type: FType.toggle, initial: a['overdue_alerts_enabled'] == true),
        FSpec('invoiceSendEnabled', 'Invoice send alerts before renewal', type: FType.toggle, initial: a['invoice_send_enabled'] != false),
        FSpec('invoiceSendDaysBefore', 'Days before renewal (1–30)', type: FType.integer, required: true, initial: a['invoice_send_days_before'] ?? 7),
        FSpec('invoiceSendRepeatDays', 'Repeat every N days (1–15)', type: FType.integer, required: true, initial: a['invoice_send_repeat_days'] ?? 3),
      ],
      // The server requires reminderEmails even when blank.
      submit: (b) => _api.put('/agents/settings', {'reminderEmails': '', ...b}),
    );
    if (ok) _refresh();
  }

  @override
  Widget build(BuildContext context) {
    final auth = context.watch<AuthState>();
    final admin = auth.can('settings.manage');
    final seeAgents = auth.can('billing.view');
    return AsyncView<(Map<String, dynamic>, Map<String, dynamic>?)>(
      key: _reload,
      load: () async => (await _api.one('/admin/settings'), seeAgents ? await _api.one('/agents/settings') : null),
      builder: (context, data) {
        final (s, a) = data;
        return ListView(physics: const AlwaysScrollableScrollPhysics(), padding: const EdgeInsets.only(bottom: 32), children: [
          const SectionTitle('My account'),
          InfoRow('Name', auth.name),
          InfoRow('Email', '${auth.user?['email'] ?? ''}'),
          InfoRow('Role', auth.roleLabel),
          ListTile(
            leading: const Icon(Icons.lock_outline),
            title: const Text('Change password'),
            trailing: const Icon(Icons.chevron_right),
            onTap: () => Navigator.push(context, MaterialPageRoute(builder: (_) => const ChangePasswordScreen())),
          ),
          ListTile(
            leading: const Icon(Icons.history),
            title: const Text('Activity log'),
            trailing: const Icon(Icons.chevron_right),
            onTap: () => Navigator.push(context, MaterialPageRoute(builder: (_) => const ActivityScreen())),
          ),
          SectionTitle('Company & billing',
              trailing: admin ? TextButton.icon(onPressed: () => _editCompany(s), icon: const Icon(Icons.edit_outlined), label: const Text('Edit')) : null),
          InfoRow('Company', s['company_name']),
          InfoRow('GSTIN', s['company_gstin']),
          InfoRow('State', s['company_state']),
          InfoRow('Invoice prefix', s['invoice_prefix']),
          InfoRow('GST', '${s['gst_pct']}%'),
          InfoRow('Client credit', '${s['default_credit_days']} days'),
          InfoRow('Delivery SLA', '${s['default_sla_days']} days'),
          InfoRow('Default contract', '${s['default_contract_months']} months'),
          InfoRow('ISP / partner / capex', '${s['default_vendor_pct']}% / ${s['default_partner_pct']}% / ${s['default_capex_pct']}%'),
          if (auth.can('treasury.view')) ...[
            InfoRow('Monthly salaries', money(s['monthly_salary_burn'])),
            InfoRow('Salary reserve', '${s['salary_reserve_months']} months'),
            InfoRow('Loan EMI', money(s['loan_emi_monthly'])),
          ],
          if (a != null) ...[
            SectionTitle('AI agent alerts',
                trailing: admin ? TextButton.icon(onPressed: () => _editAgents(a), icon: const Icon(Icons.edit_outlined), label: const Text('Edit')) : null),
            InfoRow('Payment reminders', a['reminders_enabled'] == true ? 'On · ${a['reminder_days_before']} days before due' : 'Off'),
            InfoRow('Overdue alerts', a['overdue_alerts_enabled'] == true ? 'On' : 'Off'),
            InfoRow('Invoice send alerts',
                a['invoice_send_enabled'] != false ? 'On · ${a['invoice_send_days_before']} days before, every ${a['invoice_send_repeat_days']} days' : 'Off'),
            InfoRow('Sent to', '${a['effective_recipients'] is List ? (a['effective_recipients'] as List).join(', ') : (a['effective_recipients'] ?? a['reminder_emails'] ?? '')}'),
            InfoRow('Email (SMTP)', a['smtp_configured'] == true ? 'Configured' : 'Not configured on server'),
            InfoRow('AI assistant', a['assistant_configured'] == true ? '${a['assistant_provider'] ?? 'Configured'}' : 'Not configured on server'),
          ],
        ]);
      },
    );
  }
}
