import 'package:flutter/material.dart';
import 'package:geolocator/geolocator.dart';

import '../../widgets/form_fields.dart';

const mediums = [('FIBER', 'Fiber'), ('RF', 'RF'), ('LEASED_LINE', 'Leased line'), ('BROADBAND', 'Broadband'), ('4G_5G', '4G / 5G')];

/// Reads the phone's GPS. Returns (lat, lng) or throws a readable message.
Future<(double, double)> currentLocation() async {
  if (!await Geolocator.isLocationServiceEnabled()) throw 'Turn on location (GPS) on the phone.';
  var p = await Geolocator.checkPermission();
  if (p == LocationPermission.denied) p = await Geolocator.requestPermission();
  if (p == LocationPermission.denied || p == LocationPermission.deniedForever) {
    throw 'Location permission is off for this app. Allow it in phone Settings.';
  }
  final pos = await Geolocator.getCurrentPosition(
    locationSettings: const LocationSettings(accuracy: LocationAccuracy.high, timeLimit: Duration(seconds: 20)),
  );
  return (double.parse(pos.latitude.toStringAsFixed(6)), double.parse(pos.longitude.toStringAsFixed(6)));
}

/// Add / edit one site of an order (fields = request.service.js `siteFields`).
/// Returns the site as a map with the API's camelCase keys.
class SiteEditorScreen extends StatefulWidget {
  const SiteEditorScreen({super.key, this.site, this.assignees, this.defaultBandwidth});
  final Map<String, dynamic>? site;
  /// When not null, the user may pick who surveys this site.
  final List<Map<String, dynamic>>? assignees;
  final int? defaultBandwidth;

  @override
  State<SiteEditorScreen> createState() => _SiteEditorScreenState();
}

class _SiteEditorScreenState extends State<SiteEditorScreen> {
  final _key = GlobalKey<FormState>();
  late final Map<String, TextEditingController> c;
  late String _medium;
  late String _role;
  String? _assignedTo;
  bool _locating = false;

  @override
  void initState() {
    super.initState();
    final s = widget.site ?? {};
    String v(String k) => s[k] == null ? '' : '${s[k]}';
    c = {
      for (final k in ['siteName', 'address', 'city', 'pincode', 'mapsUrl', 'latitude', 'longitude', 'clientSiteRef',
        'siteContactName', 'siteContactPhone', 'notes'])
        k: TextEditingController(text: v(k)),
      'bandwidthMbps': TextEditingController(text: s['bandwidthMbps'] != null ? v('bandwidthMbps') : (widget.defaultBandwidth?.toString() ?? '')),
      'staticIpCount': TextEditingController(text: s['staticIpCount'] != null ? v('staticIpCount') : '0'),
    };
    _medium = (s['medium'] as String?) ?? 'FIBER';
    _role = (s['linkRole'] as String?) ?? 'PRIMARY';
    _assignedTo = s['assignedTo'] as String?;
  }

  @override
  void dispose() {
    for (final t in c.values) {
      t.dispose();
    }
    super.dispose();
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

  void _done() {
    if (!_key.currentState!.validate()) return;
    Navigator.pop(context, compact({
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
      'notes': c['notes']!.t,
      'assignedTo': _assignedTo,
    }));
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: Text(widget.site == null ? 'Add site' : 'Edit site'),
        actions: [TextButton(onPressed: _done, child: const Text('Done'))],
      ),
      body: Form(
        key: _key,
        child: ListView(padding: const EdgeInsets.all(16), children: [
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
                    keyboard: TextInputType.number,
                    validator: (v) => (int.tryParse(v ?? '') ?? 0) < 1 ? 'Required' : null)),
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
            icon: _locating
                ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))
                : const Icon(Icons.my_location),
            label: const Text('Use my current location'),
          ),
          const SizedBox(height: 16),
          const FormSection('Site contact'),
          Field('Contact name', c['siteContactName']!, caps: TextCapitalization.words),
          Field('Contact phone', c['siteContactPhone']!, validator: vPhone, keyboard: TextInputType.phone),
          if (widget.assignees != null)
            Choice<String?>('Surveyor', _assignedTo, [
              (null, 'Order owner / unassigned'),
              for (final u in widget.assignees!) ('${u['id']}', '${u['name']}'),
            ], (v) => setState(() => _assignedTo = v)),
          Field('Notes', c['notes']!, maxLines: 4),
        ]),
      ),
    );
  }
}
