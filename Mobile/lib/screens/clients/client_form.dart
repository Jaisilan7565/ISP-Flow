import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../api/api_client.dart';
import '../../widgets/actions.dart';
import '../../widgets/form_fields.dart';
import 'clients_screen.dart';

/// Add / edit a client (POST /admin/customers, PUT /admin/customers/:id). Needs masters.manage.
class ClientFormScreen extends StatefulWidget {
  const ClientFormScreen({super.key, this.client});
  final Map<String, dynamic>? client;

  @override
  State<ClientFormScreen> createState() => _ClientFormScreenState();
}

class _ClientFormScreenState extends State<ClientFormScreen> {
  final _key = GlobalKey<FormState>();
  late final Map<String, TextEditingController> c;
  late String _type;
  late String _freq;
  late bool _active;

  @override
  void initState() {
    super.initState();
    final x = widget.client ?? {};
    String s(String k) => x[k] == null ? '' : '${x[k]}';
    c = {
      'name': TextEditingController(text: s('name')),
      'gstin': TextEditingController(text: s('gstin')),
      'billingAddress': TextEditingController(text: s('billing_address')),
      'state': TextEditingController(text: s('state')),
      'contactName': TextEditingController(text: s('contact_name')),
      'contactPhone': TextEditingController(text: s('contact_phone')),
      'contactEmail': TextEditingController(text: s('contact_email')),
      'creditDays': TextEditingController(text: x['credit_days'] == null ? '30' : s('credit_days')),
      'notes': TextEditingController(text: s('notes')),
    };
    _type = (x['client_type'] as String?) ?? 'ENTERPRISE';
    _freq = (x['billing_frequency'] as String?) ?? 'MONTHLY';
    _active = x['is_active'] != false;
  }

  @override
  void dispose() {
    for (final t in c.values) {
      t.dispose();
    }
    super.dispose();
  }

  Future<void> _save() async {
    final api = context.read<ApiClient>();
    final body = {
      'name': c['name']!.t,
      'clientType': _type,
      'gstin': c['gstin']!.t.toUpperCase(),
      'billingAddress': c['billingAddress']!.t,
      'state': c['state']!.t,
      'contactName': c['contactName']!.t,
      'contactPhone': c['contactPhone']!.t,
      'contactEmail': c['contactEmail']!.t,
      'creditDays': int.tryParse(c['creditDays']!.t) ?? 30,
      'billingFrequency': _freq,
      'notes': c['notes']!.t,
      'isActive': _active,
    };
    final id = widget.client?['id'];
    final r = await runAction(context,
        () => id == null ? api.post('/admin/customers', body) : api.put('/admin/customers/$id', body),
        success: id == null ? 'Client added' : 'Client updated');
    if (r != null && mounted) Navigator.pop(context, true);
  }

  @override
  Widget build(BuildContext context) {
    return FormPage(
      title: widget.client == null ? 'New client' : 'Edit client',
      formKey: _key,
      onSave: _save,
      children: [
        Field('Client name *', c['name']!, validator: vRequired, caps: TextCapitalization.words),
        Choice('Type', _type, clientTypes, (v) => setState(() => _type = v!)),
        Field('GSTIN', c['gstin']!, validator: vGstin, caps: TextCapitalization.characters),
        Field('Billing address', c['billingAddress']!, maxLines: 3),
        Field('State', c['state']!),
        const FormSection('Contact'),
        Field('Contact name', c['contactName']!, caps: TextCapitalization.words),
        Field('Phone', c['contactPhone']!, validator: vPhone, keyboard: TextInputType.phone),
        Field('Email', c['contactEmail']!, validator: vEmail, keyboard: TextInputType.emailAddress),
        const FormSection('Billing'),
        Field('Credit days', c['creditDays']!, keyboard: TextInputType.number, validator: vNumber),
        Choice('Billing frequency', _freq, const [('MONTHLY', 'Monthly'), ('QUARTERLY', 'Quarterly')], (v) => setState(() => _freq = v!)),
        Field('Notes', c['notes']!, maxLines: 3),
        SwitchListTile(contentPadding: EdgeInsets.zero, title: const Text('Active'), value: _active, onChanged: (v) => setState(() => _active = v)),
      ],
    );
  }
}
