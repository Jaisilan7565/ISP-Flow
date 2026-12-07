import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../api/api_client.dart';
import '../../api/lookups.dart';
import '../../state/auth_state.dart';
import '../../widgets/actions.dart';
import '../../widgets/form_fields.dart';
import 'orders_screen.dart';
import 'site_editor.dart';

/// Three modes:
///  * new order (header + sites)            POST  /orders
///  * edit order header (`order`)           PATCH /orders/:id
///  * add sites to an order (`addSitesTo`)  POST  /orders/:id/sites
/// Pops with the order id on success.
class OrderFormScreen extends StatefulWidget {
  const OrderFormScreen({super.key, this.order, this.addSitesTo});
  final Map<String, dynamic>? order;
  final Map<String, dynamic>? addSitesTo;

  @override
  State<OrderFormScreen> createState() => _OrderFormScreenState();
}

class _OrderFormScreenState extends State<OrderFormScreen> {
  final _key = GlobalKey<FormState>();
  final c = <String, TextEditingController>{
    for (final k in ['clientRef', 'clientContactName', 'clientContactPhone', 'clientContactEmail', 'receivedDate', 'expectedBy', 'notes', 'rawMessage'])
      k: TextEditingController(),
  };
  String? _customerId;
  String? _ownerId;
  String _via = 'WHATSAPP';
  final List<Map<String, dynamic>> _sites = [];
  int? _defaultBw;

  List<Map<String, dynamic>> _customers = [];
  List<Map<String, dynamic>>? _assignees; // null = user may not assign
  bool _loading = true;
  String? _error;

  bool get _isEdit => widget.order != null;
  bool get _isAddSites => widget.addSitesTo != null;
  bool get _showSites => !_isEdit;
  bool get _showHeader => !_isAddSites;

  @override
  void initState() {
    super.initState();
    final o = widget.order;
    if (o != null) {
      String v(String k) => o[k] == null ? '' : '${o[k]}'.split('T').first;
      c['clientRef']!.text = v('client_ref');
      c['clientContactName']!.text = v('client_contact_name');
      c['clientContactPhone']!.text = v('client_contact_phone');
      c['clientContactEmail']!.text = v('client_contact_email');
      c['receivedDate']!.text = v('received_date');
      c['expectedBy']!.text = v('expected_by');
      c['notes']!.text = v('notes');
      _customerId = o['customer_id'] as String?;
      _ownerId = o['owner_id'] as String?;
      _via = (o['received_via'] as String?) ?? 'WHATSAPP';
    } else {
      c['receivedDate']!.text = todayIso();
    }
    _loadLookups();
  }

  Future<void> _loadLookups() async {
    final api = context.read<ApiClient>();
    final auth = context.read<AuthState>();
    try {
      final results = await Future.wait([
        api.customers(),
        if (auth.can('feasibility.assign')) api.surveyors(),
      ]);
      setState(() {
        _customers = results[0];
        _assignees = results.length > 1 ? results[1] : null;
        _loading = false;
      });
    } on ApiException catch (e) {
      setState(() {
        _error = e.message;
        _loading = false;
      });
    }
  }

  @override
  void dispose() {
    for (final t in c.values) {
      t.dispose();
    }
    super.dispose();
  }

  /// Paste a WhatsApp / email order: the server's parser fills the header and site list.
  Future<void> _paste() async {
    final text = await askText(context, 'Paste the client\'s message',
        label: 'WhatsApp / email text', maxLines: 12, minLength: 5, ok: 'Read sites');
    if (text == null || !mounted) return;
    final api = context.read<ApiClient>();
    final r = await runAction(context, () => api.post('/orders/parse', {'text': text}));
    if (r is! Map) return;
    setState(() {
      c['rawMessage']!.text = text;
      if (c['clientRef']!.t.isEmpty && r['clientRef'] != null) c['clientRef']!.text = '${r['clientRef']}';
      if (c['clientContactName']!.t.isEmpty && r['clientContactName'] != null) c['clientContactName']!.text = '${r['clientContactName']}';
      if (c['clientContactPhone']!.t.isEmpty && r['clientContactPhone'] != null) c['clientContactPhone']!.text = '${r['clientContactPhone']}';
      _defaultBw = (r['defaultBandwidthMbps'] as num?)?.toInt();
      for (final s in (r['sites'] as List? ?? []).cast<Map>()) {
        final site = compact(Map<String, dynamic>.from(s));
        site['bandwidthMbps'] ??= _defaultBw;
        _sites.add(site);
      }
    });
    if (mounted) {
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(
          content: Text('${(r['sites'] as List?)?.length ?? 0} site(s) read. Check each one, especially bandwidth.')));
    }
  }

  Future<void> _editSite([int? i]) async {
    final r = await Navigator.push<Map<String, dynamic>>(
      context,
      MaterialPageRoute(builder: (_) => SiteEditorScreen(site: i == null ? null : _sites[i], assignees: _assignees, defaultBandwidth: _defaultBw)),
    );
    if (r == null) return;
    setState(() => i == null ? _sites.add(r) : _sites[i] = r);
  }

  String? _siteProblem(Map s) {
    if ((s['siteName'] ?? '').toString().isEmpty) return 'site name missing';
    if ((s['address'] ?? '').toString().isEmpty) return 'address missing';
    if (s['bandwidthMbps'] == null) return 'bandwidth missing';
    return null;
  }

  Future<void> _save() async {
    final api = context.read<ApiClient>();
    if (_showSites) {
      if (_sites.isEmpty) {
        ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Add at least one site')));
        return;
      }
      final bad = _sites.indexWhere((s) => _siteProblem(s) != null);
      if (bad >= 0) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('Site ${bad + 1}: ${_siteProblem(_sites[bad])}')));
        return;
      }
    }
    final header = {
      'clientRef': c['clientRef']!.t,
      'receivedVia': _via,
      'receivedDate': c['receivedDate']!.t,
      'clientContactName': c['clientContactName']!.t,
      'clientContactPhone': c['clientContactPhone']!.t,
      'clientContactEmail': c['clientContactEmail']!.t,
      'expectedBy': c['expectedBy']!.t,
      'notes': c['notes']!.t,
    };
    dynamic r;
    if (_isAddSites) {
      r = await runAction(context, () => api.post('/orders/${widget.addSitesTo!['id']}/sites', {'sites': _sites}),
          success: '${_sites.length} site(s) added');
    } else if (_isEdit) {
      final body = {
        ...header.map((k, v) => MapEntry(k, v)), // '' clears a field on the server
        'customerId': _customerId,
        if (_assignees != null) 'ownerId': _ownerId ?? '',
      }..remove('rawMessage');
      r = await runAction(context, () => api.patch('/orders/${widget.order!['id']}', body), success: 'Order updated');
    } else {
      r = await runAction(
          context,
          () => api.post('/orders', {
                ...compact(header),
                'customerId': _customerId,
                if (_ownerId != null) 'ownerId': _ownerId,
                if (c['rawMessage']!.t.isNotEmpty) 'rawMessage': c['rawMessage']!.t,
                'sites': _sites,
              }),
          success: 'Order logged: ${_sites.length} site request(s) created');
    }
    if (r is Map && mounted) Navigator.pop(context, '${r['id']}');
  }

  @override
  Widget build(BuildContext context) {
    final title = _isAddSites ? 'Add sites to ${widget.addSitesTo!['code']}' : (_isEdit ? 'Edit ${widget.order!['code']}' : 'New client order');
    if (_loading || _error != null) {
      return Scaffold(
        appBar: AppBar(title: Text(title)),
        body: Center(child: _error != null ? Text(_error!) : const CircularProgressIndicator()),
      );
    }
    return FormPage(
      title: title,
      formKey: _key,
      onSave: _save,
      saveLabel: _isAddSites ? 'Add ${_sites.length} site(s)' : (_isEdit ? 'Save' : 'Log order (${_sites.length} site(s))'),
      children: [
        if (_showSites && !_isEdit)
          Card(
            child: ListTile(
              leading: const Icon(Icons.content_paste),
              title: const Text('Paste WhatsApp / email message'),
              subtitle: const Text('Reads the sites, contacts and client ref for you'),
              onTap: _paste,
            ),
          ),
        if (_showHeader) ...[
          const FormSection('Order'),
          Choice<String>('Client *', _customerId, [for (final x in _customers) ('${x['id']}', '${x['name']}')],
              (v) => setState(() => _customerId = v), validator: (v) => v == null ? 'Pick the client' : null),
          Field('Client ref / PO / ticket', c['clientRef']!),
          Row(children: [
            Expanded(child: Choice('Received via', _via, receivedVia, (v) => setState(() => _via = v!))),
            const SizedBox(width: 10),
            Expanded(child: DateField('Received on', c['receivedDate']!, lastDate: DateTime.now())),
          ]),
          DateField('Expected by', c['expectedBy']!),
          if (_assignees != null)
            Choice<String?>('Order owner', _ownerId, [
              (null, 'No owner'),
              for (final u in _assignees!) ('${u['id']}', '${u['name']}'),
            ], (v) => setState(() => _ownerId = v)),
          const FormSection('Client contact'),
          Field('Name', c['clientContactName']!, caps: TextCapitalization.words),
          Field('Phone', c['clientContactPhone']!, validator: vPhone, keyboard: TextInputType.phone),
          Field('Email', c['clientContactEmail']!, validator: vEmail, keyboard: TextInputType.emailAddress),
          Field('Notes', c['notes']!, maxLines: 3),
        ],
        if (_showSites) ...[
          Row(children: [
            Expanded(child: FormSection('Sites (${_sites.length})')),
            TextButton.icon(onPressed: () => _editSite(), icon: const Icon(Icons.add), label: const Text('Add site')),
          ]),
          if (_sites.isEmpty) const Text('No sites yet. Paste a message or add sites one by one.'),
          for (var i = 0; i < _sites.length; i++)
            Card(
              child: ListTile(
                title: Text('${i + 1}. ${_sites[i]['siteName'] ?? '(no name)'}'),
                subtitle: Text(_siteProblem(_sites[i]) ??
                    '${_sites[i]['bandwidthMbps']} Mbps · ${_sites[i]['address'] ?? ''}',
                    maxLines: 2, overflow: TextOverflow.ellipsis,
                    style: _siteProblem(_sites[i]) == null ? null : TextStyle(color: Theme.of(context).colorScheme.error)),
                onTap: () => _editSite(i),
                trailing: IconButton(icon: const Icon(Icons.delete_outline), onPressed: () => setState(() => _sites.removeAt(i))),
              ),
            ),
        ],
      ],
    );
  }
}
