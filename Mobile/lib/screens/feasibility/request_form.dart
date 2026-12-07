import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../api/api_client.dart';
import '../../api/lookups.dart';
import '../../state/auth_state.dart';
import '../../widgets/actions.dart';
import '../../widgets/form_fields.dart';
import '../orders/site_editor.dart';

const sourceChannels = [('WHATSAPP', 'WhatsApp'), ('MAPS', 'Maps pin'), ('EMAIL', 'Email'), ('PHONE', 'Phone'), ('MANUAL', 'Manual')];

/// Single feasibility request without an order (POST /feasibility), or edit one (PATCH /feasibility/:id).
/// Pops with the request id.
class RequestFormScreen extends StatefulWidget {
  const RequestFormScreen({super.key, this.request});
  final Map<String, dynamic>? request;

  @override
  State<RequestFormScreen> createState() => _RequestFormScreenState();
}

class _RequestFormScreenState extends State<RequestFormScreen> {
  final _key = GlobalKey<FormState>();
  late final Map<String, TextEditingController> c;
  String? _customerId;
  String _channel = 'WHATSAPP';
  String _medium = 'FIBER';
  String _role = 'PRIMARY';
  String? _assignedTo;
  List<Map<String, dynamic>> _customers = [];
  List<Map<String, dynamic>>? _assignees;
  bool _loading = true;
  bool _locating = false;

  bool get _isEdit => widget.request != null;

  @override
  void initState() {
    super.initState();
    final r = widget.request ?? {};
    String v(String k) => r[k] == null ? '' : '${r[k]}';
    c = {
      'siteName': TextEditingController(text: v('site_name')),
      'address': TextEditingController(text: v('address')),
      'city': TextEditingController(text: v('city')),
      'pincode': TextEditingController(text: v('pincode')),
      'mapsUrl': TextEditingController(text: v('maps_url')),
      'latitude': TextEditingController(text: v('latitude')),
      'longitude': TextEditingController(text: v('longitude')),
      'bandwidthMbps': TextEditingController(text: v('bandwidth_mbps')),
      'staticIpCount': TextEditingController(text: r['static_ip_count'] == null ? '0' : v('static_ip_count')),
      'clientSiteRef': TextEditingController(text: v('client_site_ref')),
      'siteContactName': TextEditingController(text: v('site_contact_name')),
      'siteContactPhone': TextEditingController(text: v('site_contact_phone')),
      'requesterName': TextEditingController(text: v('requester_name')),
      'requesterPhone': TextEditingController(text: v('requester_phone')),
      'rawMessage': TextEditingController(text: v('raw_message')),
    };
    _customerId = r['customer_id'] as String?;
    _channel = (r['source_channel'] as String?) ?? 'WHATSAPP';
    _medium = (r['medium'] as String?) ?? 'FIBER';
    _role = (r['link_role'] as String?) ?? 'PRIMARY';
    _load();
  }

  Future<void> _load() async {
    final api = context.read<ApiClient>();
    final canAssign = context.read<AuthState>().can('feasibility.assign');
    final res = await runAction(context, () => Future.wait([api.customers(), if (canAssign && !_isEdit) api.surveyors()]));
    if (!mounted) return;
    setState(() {
      _customers = res?[0] ?? [];
      _assignees = (res != null && res.length > 1) ? res[1] : null;
      _loading = false;
    });
  }

  @override
  void dispose() {
    for (final t in c.values) {
      t.dispose();
    }
    super.dispose();
  }

  /// Paste a WhatsApp message / maps pin → server fills what it can read.
  Future<void> _paste() async {
    final text = await askText(context, 'Paste the message or maps link', label: 'Text', maxLines: 10, minLength: 3, ok: 'Read');
    if (text == null || !mounted) return;
    final r = await runAction(context, () => context.read<ApiClient>().post('/feasibility/parse', {'text': text}));
    if (r is! Map) return;
    void fill(String key, dynamic v) {
      if (v != null && '$v'.isNotEmpty && c[key]!.t.isEmpty) c[key]!.text = '$v';
    }

    setState(() {
      c['rawMessage']!.text = text;
      for (final k in ['siteName', 'address', 'clientSiteRef', 'siteContactName', 'mapsUrl', 'latitude', 'longitude', 'pincode', 'bandwidthMbps', 'requesterPhone']) {
        fill(k, r[k]);
      }
      if (r['coordinatesFound'] == true || (r['mapsUrl'] != null)) _channel = 'MAPS';
    });
  }

  Future<void> _locate() async {
    setState(() => _locating = true);
    try {
      final (lat, lng) = await currentLocation();
      c['latitude']!.text = '$lat';
      c['longitude']!.text = '$lng';
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('$e')));
    } finally {
      if (mounted) setState(() => _locating = false);
    }
  }

  Future<void> _save() async {
    final api = context.read<ApiClient>();
    final body = {
      'customerId': _customerId,
      'siteName': c['siteName']!.t,
      'address': c['address']!.t,
      'city': c['city']!.t,
      'pincode': c['pincode']!.t,
      'mapsUrl': c['mapsUrl']!.t,
      'latitude': num.tryParse(c['latitude']!.t),
      'longitude': num.tryParse(c['longitude']!.t),
      'bandwidthMbps': int.tryParse(c['bandwidthMbps']!.t),
      'medium': _medium,
      'linkRole': _role,
      'staticIpCount': int.tryParse(c['staticIpCount']!.t) ?? 0,
      'clientSiteRef': c['clientSiteRef']!.t,
      'siteContactName': c['siteContactName']!.t,
      'siteContactPhone': c['siteContactPhone']!.t,
      'sourceChannel': _channel,
      'requesterName': c['requesterName']!.t,
      'requesterPhone': c['requesterPhone']!.t,
      'rawMessage': c['rawMessage']!.t,
      if (!_isEdit && _assignedTo != null) 'assignedTo': _assignedTo,
    };
    final r = await runAction(
      context,
      () => _isEdit ? api.patch('/feasibility/${widget.request!['id']}', body) : api.post('/feasibility', compact(body)),
      success: _isEdit ? 'Request updated' : 'Feasibility request created',
    );
    if (r is Map && mounted) Navigator.pop(context, _isEdit ? true : '${r['id']}');
  }

  @override
  Widget build(BuildContext context) {
    final title = _isEdit ? 'Edit ${widget.request!['code']}' : 'New feasibility request';
    if (_loading) return Scaffold(appBar: AppBar(title: Text(title)), body: const Center(child: CircularProgressIndicator()));
    return FormPage(
      title: title,
      formKey: _key,
      onSave: _save,
      children: [
        if (!_isEdit)
          Card(
            child: ListTile(
              leading: const Icon(Icons.content_paste),
              title: const Text('Paste WhatsApp message / maps link'),
              onTap: _paste,
            ),
          ),
        Choice<String>('Client *', _customerId, [for (final x in _customers) ('${x['id']}', '${x['name']}')],
            (v) => setState(() => _customerId = v), validator: (v) => v == null ? 'Pick the client' : null),
        Field('Site name *', c['siteName']!, validator: vRequired, caps: TextCapitalization.words),
        Field('Address *', c['address']!, validator: vRequired, maxLines: 3),
        Row(children: [
          Expanded(child: Field('City', c['city']!)),
          const SizedBox(width: 10),
          Expanded(child: Field('Pincode', c['pincode']!, validator: vPincode, keyboard: TextInputType.number)),
        ]),
        Row(children: [
          Expanded(
              child: Field('Bandwidth (Mbps) *', c['bandwidthMbps']!,
                  keyboard: TextInputType.number, validator: (v) => (int.tryParse(v ?? '') ?? 0) < 1 ? 'Required' : null)),
          const SizedBox(width: 10),
          Expanded(child: Choice('Medium', _medium, mediums, (v) => setState(() => _medium = v!))),
        ]),
        Row(children: [
          Expanded(child: Choice('Link', _role, const [('PRIMARY', 'Primary'), ('SECONDARY', 'Backup')], (v) => setState(() => _role = v!))),
          const SizedBox(width: 10),
          Expanded(child: Field('Static IPs', c['staticIpCount']!, keyboard: TextInputType.number)),
        ]),
        Field('Client site ref', c['clientSiteRef']!),
        const FormSection('Location'),
        Field('Google Maps link', c['mapsUrl']!, keyboard: TextInputType.url),
        Row(children: [
          Expanded(child: Field('Latitude', c['latitude']!, keyboard: TextInputType.number, validator: vNumber)),
          const SizedBox(width: 10),
          Expanded(child: Field('Longitude', c['longitude']!, keyboard: TextInputType.number, validator: vNumber)),
        ]),
        OutlinedButton.icon(
          onPressed: _locating ? null : _locate,
          icon: _locating ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)) : const Icon(Icons.my_location),
          label: const Text('Use my current location'),
        ),
        const SizedBox(height: 16),
        const FormSection('Contacts'),
        Field('Site contact name', c['siteContactName']!, caps: TextCapitalization.words),
        Field('Site contact phone', c['siteContactPhone']!, validator: vPhone, keyboard: TextInputType.phone),
        Choice('Received via', _channel, sourceChannels, (v) => setState(() => _channel = v!)),
        Field('Requested by', c['requesterName']!, caps: TextCapitalization.words),
        Field('Requester phone', c['requesterPhone']!, validator: vPhone, keyboard: TextInputType.phone),
        if (_assignees != null)
          Choice<String?>('Surveyor', _assignedTo, [
            (null, 'Assign later'),
            for (final u in _assignees!) ('${u['id']}', '${u['name']}'),
          ], (v) => setState(() => _assignedTo = v)),
        Field('Message / notes', c['rawMessage']!, maxLines: 5),
      ],
    );
  }
}
