import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../api/api_client.dart';
import '../../widgets/actions.dart';
import '../../widgets/common.dart';
import '../../widgets/form_fields.dart';

/// Pick the ISP and set the client price (POST /feasibility/:id/finalize-price).
class FinalizePriceScreen extends StatefulWidget {
  const FinalizePriceScreen({super.key, required this.feasibility});
  final Map<String, dynamic> feasibility;

  @override
  State<FinalizePriceScreen> createState() => _FinalizePriceScreenState();
}

class _FinalizePriceScreenState extends State<FinalizePriceScreen> {
  final _key = GlobalKey<FormState>();
  late final _otc = TextEditingController(text: _s(widget.feasibility['final_client_otc']));
  late final _mrc = TextEditingController(text: _s(widget.feasibility['final_client_mrc']));
  late final _ipMrc = TextEditingController(text: _s(widget.feasibility['final_client_ip_mrc']));
  late String? _selected = widget.feasibility['selected_option_id'] as String? ?? _feasible.firstOrNull?['id'] as String?;

  static String _s(dynamic v) => v == null ? '' : '${num.tryParse('$v')?.round() ?? v}';
  List<Map> get _feasible => ((widget.feasibility['options'] as List?) ?? []).cast<Map>().where((o) => o['is_feasible'] == true).toList();
  bool get _needsIp => ((widget.feasibility['static_ip_count'] as num?) ?? 0) > 0;
  Map? get _opt => _feasible.where((o) => o['id'] == _selected).firstOrNull;

  @override
  void initState() {
    super.initState();
    _mrc.addListener(_onPrice); // live margin
  }

  void _onPrice() => setState(() {});

  @override
  void dispose() {
    _mrc.removeListener(_onPrice);
    _otc.dispose();
    _mrc.dispose();
    _ipMrc.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    final r = await runAction(
      context,
      () => context.read<ApiClient>().post('/feasibility/${widget.feasibility['id']}/finalize-price', {
        'selectedOptionId': _selected,
        'clientOtc': num.tryParse(_otc.t) ?? 0,
        'clientMrc': num.tryParse(_mrc.t) ?? 0,
        if (_needsIp) 'clientIpMrc': num.tryParse(_ipMrc.t) ?? 0,
      }),
      success: 'Price finalised',
    );
    if (r != null && mounted) Navigator.pop(context, true);
  }

  @override
  Widget build(BuildContext context) {
    final cost = num.tryParse('${_opt?['vendor_mrc']}') ?? 0;
    final price = num.tryParse(_mrc.t) ?? 0;
    final margin = price - cost;
    return FormPage(
      title: 'Client price · ${widget.feasibility['code']}',
      formKey: _key,
      onSave: _save,
      saveLabel: 'Finalise price',
      children: [
        const FormSection('ISP to use'),
        if (_feasible.isEmpty) const Text('No feasible ISP in the survey.'),
        RadioGroup<String>(
          groupValue: _selected,
          onChanged: (v) => setState(() => _selected = v),
          child: Column(children: [
            for (final o in _feasible)
              RadioListTile<String>(
                contentPadding: EdgeInsets.zero,
                value: '${o['id']}',
                title: Text('${o['vendor_name']}'),
                subtitle: Text('Cost MRC ${money(o['vendor_mrc'])} · OTC ${money(o['vendor_otc'])}'
                    '${_needsIp ? ' · IP ${money(o['vendor_ip_mrc'])}' : ''}'),
              ),
          ]),
        ),
        const FormSection('Client price'),
        Field('Client MRC ₹ / month *', _mrc,
            keyboard: TextInputType.number, validator: (v) => (num.tryParse(v ?? '') ?? 0) > 0 ? null : 'Required'),
        Field('Client OTC ₹', _otc, keyboard: TextInputType.number),
        if (_needsIp) Field('Client static IP ₹ / month', _ipMrc, keyboard: TextInputType.number),
        Text(
          _opt == null ? '' : 'Monthly margin: ${money(margin)}${margin < 0 ? ' (below ISP cost)' : ''}',
          style: TextStyle(color: margin < 0 ? Theme.of(context).colorScheme.error : Colors.green.shade700, fontWeight: FontWeight.w600),
        ),
      ],
    );
  }
}
