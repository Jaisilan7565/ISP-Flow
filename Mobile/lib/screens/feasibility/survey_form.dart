import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../api/api_client.dart';
import '../../api/lookups.dart';
import '../../widgets/actions.dart';
import '../../widgets/form_fields.dart';

/// One ISP checked during the survey.
class _Opt {
  _Opt(this.vendorId, this.vendorName, {Map? from})
      : feasible = from?['is_feasible'] != false,
        medium = TextEditingController(text: from?['medium'] as String? ?? ''),
        distance = TextEditingController(text: _s(from?['distance_m'])),
        otc = TextEditingController(text: _s(from?['vendor_otc'])),
        mrc = TextEditingController(text: _s(from?['vendor_mrc'])),
        ipMrc = TextEditingController(text: _s(from?['vendor_ip_mrc'])),
        lead = TextEditingController(text: _s(from?['lead_time_days'])),
        remarks = TextEditingController(text: from?['remarks'] as String? ?? '');

  static String _s(dynamic v) {
    if (v == null) return '';
    final n = num.tryParse('$v');
    if (n == null) return '$v';
    return n == n.roundToDouble() ? n.toInt().toString() : '$n';
  }

  final String vendorId;
  final String vendorName;
  bool feasible;
  final TextEditingController medium, distance, otc, mrc, ipMrc, lead, remarks;

  void dispose() {
    for (final c in [medium, distance, otc, mrc, ipMrc, lead, remarks]) {
      c.dispose();
    }
  }

  Map<String, dynamic> toJson(bool needsIp) => {
        'vendorId': vendorId,
        'isFeasible': feasible,
        'medium': medium.t,
        'distanceM': int.tryParse(distance.t),
        'vendorOtc': num.tryParse(otc.t) ?? 0,
        'vendorMrc': num.tryParse(mrc.t) ?? 0,
        if (needsIp) 'vendorIpMrc': num.tryParse(ipMrc.t) ?? 0,
        'leadTimeDays': int.tryParse(lead.t),
        'remarks': remarks.t,
      };
}

/// Record / edit the survey: which ISPs were checked, feasible or not, and their prices
/// (PUT /feasibility/:id/survey). A missing ISP can be added to Masters from here.
class SurveyFormScreen extends StatefulWidget {
  const SurveyFormScreen({super.key, required this.feasibility});
  final Map<String, dynamic> feasibility;

  @override
  State<SurveyFormScreen> createState() => _SurveyFormScreenState();
}

class _SurveyFormScreenState extends State<SurveyFormScreen> {
  final _key = GlobalKey<FormState>();
  final _pop = TextEditingController();
  final _notes = TextEditingController();
  final List<_Opt> _opts = [];
  List<Map<String, dynamic>> _isps = [];
  bool _loading = true;

  bool get _needsIp => ((widget.feasibility['static_ip_count'] as num?) ?? 0) > 0;

  @override
  void initState() {
    super.initState();
    final f = widget.feasibility;
    _pop.text = f['nearest_pop_m'] == null ? '' : '${f['nearest_pop_m']}';
    _notes.text = (f['survey_notes'] as String?) ?? '';
    for (final o in ((f['options'] as List?) ?? []).cast<Map>()) {
      _opts.add(_Opt('${o['vendor_id']}', '${o['vendor_name']}', from: o));
    }
    _load();
  }

  Future<void> _load() async {
    final r = await runAction(context, () => context.read<ApiClient>().isps());
    if (mounted) {
      setState(() {
        _isps = r ?? [];
        _loading = false;
      });
    }
  }

  @override
  void dispose() {
    _pop.dispose();
    _notes.dispose();
    for (final o in _opts) {
      o.dispose();
    }
    super.dispose();
  }

  Future<void> _addIsp() async {
    final used = _opts.map((o) => o.vendorId).toSet();
    final choices = [
      {'id': '__new__', 'name': '+ Add a new ISP to Masters'},
      ..._isps.where((v) => !used.contains('${v['id']}')),
    ];
    final v = await pickFrom<Map<String, dynamic>>(context, 'Which ISP did you check?', choices, (v) => '${v['name']}',
        subtitle: (v) => v['id'] == '__new__' ? '' : [v['city'], v['contact_name']].whereType<String>().join(' · '));
    if (v == null || !mounted) return;
    if (v['id'] == '__new__') {
      final name = await askText(context, 'New ISP', label: 'ISP name *', minLength: 2, ok: 'Add');
      if (name == null || !mounted) return;
      final created = await runAction(context, () => context.read<ApiClient>().post('/admin/vendors', {'name': name, 'vendorType': 'ISP'}),
          success: '$name added to Masters');
      if (created is! Map) return;
      setState(() {
        _isps.add(Map<String, dynamic>.from(created));
        _opts.add(_Opt('${created['id']}', '${created['name']}'));
      });
      return;
    }
    setState(() => _opts.add(_Opt('${v['id']}', '${v['name']}')));
  }

  Future<void> _save() async {
    if (_opts.isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Add at least one ISP you checked')));
      return;
    }
    final r = await runAction(
      context,
      () => context.read<ApiClient>().put('/feasibility/${widget.feasibility['id']}/survey', {
        'nearestPopM': int.tryParse(_pop.t),
        'surveyNotes': _notes.t,
        'options': [for (final o in _opts) o.toJson(_needsIp)],
      }),
      success: 'Survey saved',
    );
    if (r != null && mounted) Navigator.pop(context, true);
  }

  @override
  Widget build(BuildContext context) {
    final f = widget.feasibility;
    return FormPage(
      title: 'Survey · ${f['code']}',
      formKey: _key,
      onSave: _save,
      saveLabel: 'Save survey',
      children: [
        Text('${f['site_name']} · ${f['bandwidth_mbps']} Mbps${_needsIp ? ' · ${f['static_ip_count']} static IP(s)' : ''}',
            style: Theme.of(context).textTheme.titleSmall),
        const SizedBox(height: 16),
        Field('Nearest POP (metres)', _pop, keyboard: TextInputType.number),
        Field('Survey notes', _notes, maxLines: 4),
        Row(children: [
          Expanded(child: FormSection('ISPs checked (${_opts.length})')),
          TextButton.icon(onPressed: _loading ? null : _addIsp, icon: const Icon(Icons.add), label: const Text('Add ISP')),
        ]),
        if (_opts.isEmpty) const Text('Add every ISP you checked, feasible or not.'),
        for (final o in _opts) _OptCard(opt: o, needsIp: _needsIp, onRemove: () => setState(() {
              _opts.remove(o);
              o.dispose();
            }), onChanged: () => setState(() {})),
      ],
    );
  }
}

class _OptCard extends StatelessWidget {
  const _OptCard({required this.opt, required this.needsIp, required this.onRemove, required this.onChanged});
  final _Opt opt;
  final bool needsIp;
  final VoidCallback onRemove;
  final VoidCallback onChanged;

  @override
  Widget build(BuildContext context) {
    return Card(
      margin: const EdgeInsets.only(bottom: 12),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(12, 4, 12, 0),
        child: Column(children: [
          Row(children: [
            Expanded(child: Text(opt.vendorName, style: const TextStyle(fontWeight: FontWeight.w600))),
            const Text('Feasible'),
            Switch(value: opt.feasible, onChanged: (v) {
              opt.feasible = v;
              onChanged();
            }),
            IconButton(icon: const Icon(Icons.delete_outline), onPressed: onRemove),
          ]),
          if (opt.feasible) ...[
            Row(children: [
              Expanded(
                  child: Field('MRC ₹ *', opt.mrc,
                      keyboard: TextInputType.number, validator: (v) => (num.tryParse(v ?? '') ?? 0) > 0 ? null : 'Monthly price > 0')),
              const SizedBox(width: 8),
              Expanded(child: Field('OTC ₹', opt.otc, keyboard: TextInputType.number)),
            ]),
            if (needsIp) Field('Static IP ₹ / month', opt.ipMrc, keyboard: TextInputType.number),
            Row(children: [
              Expanded(child: Field('Medium', opt.medium, hint: 'Fiber / RF')),
              const SizedBox(width: 8),
              Expanded(child: Field('Distance m', opt.distance, keyboard: TextInputType.number)),
              const SizedBox(width: 8),
              Expanded(child: Field('Lead days', opt.lead, keyboard: TextInputType.number)),
            ]),
          ],
          Field(opt.feasible ? 'Remarks' : 'Why not feasible? *', opt.remarks,
              maxLines: 2, validator: opt.feasible ? null : (v) => (v ?? '').trim().length < 3 ? 'Say why the ISP is not feasible' : null),
        ]),
      ),
    );
  }
}
