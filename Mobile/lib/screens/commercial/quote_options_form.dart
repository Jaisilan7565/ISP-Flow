import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../api/api_client.dart';
import '../../widgets/actions.dart';
import '../../widgets/common.dart';
import '../../widgets/form_fields.dart';

class _Opt {
  _Opt({Map? from})
      : vendorId = from?['vendor_id'] as String?,
        vOtc = TextEditingController(text: _s(from?['vendor_otc'])),
        vMrc = TextEditingController(text: _s(from?['vendor_mrc'])),
        vIp = TextEditingController(text: _s(from?['vendor_ip_mrc'])),
        cOtc = TextEditingController(text: _s(from?['client_otc'])),
        cMrc = TextEditingController(text: _s(from?['client_mrc'])),
        cIp = TextEditingController(text: _s(from?['client_ip_mrc'])),
        sla = TextEditingController(text: _s(from?['sla_pct'])),
        notes = TextEditingController(text: from?['notes'] as String? ?? '');

  static String _s(dynamic v) {
    final n = num.tryParse('${v ?? ''}');
    if (n == null) return '';
    return n == n.roundToDouble() ? '${n.toInt()}' : '$n';
  }

  String? vendorId;
  final TextEditingController vOtc, vMrc, vIp, cOtc, cMrc, cIp, sla, notes;

  void dispose() {
    for (final c in [vOtc, vMrc, vIp, cOtc, cMrc, cIp, sla, notes]) {
      c.dispose();
    }
  }

  num _n(TextEditingController c) => num.tryParse(c.t) ?? 0;

  /// Same formula as commercial.routes.js withMargin.
  (num, num) totals(int months) {
    final client = _n(cOtc) + (_n(cMrc) + _n(cIp)) * months;
    final vendor = _n(vOtc) + (_n(vMrc) + _n(vIp)) * months;
    return (client, client - vendor);
  }
}

/// Edit up to 3 quote options and the contract length (PUT /quotes/:id/options).
class QuoteOptionsForm extends StatefulWidget {
  const QuoteOptionsForm({super.key, required this.quote, required this.isps});
  final Map<String, dynamic> quote;
  final List<Map<String, dynamic>> isps;

  @override
  State<QuoteOptionsForm> createState() => _QuoteOptionsFormState();
}

class _QuoteOptionsFormState extends State<QuoteOptionsForm> {
  final _key = GlobalKey<FormState>();
  late final _months = TextEditingController(text: '${widget.quote['contract_months'] ?? 12}');
  late final List<_Opt> _opts = [
    for (final o in ((widget.quote['options'] as List?) ?? []).cast<Map>()) _Opt(from: o),
  ];

  bool get _ip => ((widget.quote['static_ip_count'] as num?) ?? 0) > 0;
  int get _m => int.tryParse(_months.t) ?? 12;

  @override
  void initState() {
    super.initState();
    if (_opts.isEmpty) _opts.add(_Opt());
  }

  @override
  void dispose() {
    _months.dispose();
    for (final o in _opts) {
      o.dispose();
    }
    super.dispose();
  }

  Future<void> _save() async {
    final body = {
      'contractMonths': _m,
      'options': [
        for (var i = 0; i < _opts.length; i++)
          {
            'optionNo': i + 1,
            'vendorId': _opts[i].vendorId,
            'vendorOtc': num.tryParse(_opts[i].vOtc.t) ?? 0,
            'vendorMrc': num.tryParse(_opts[i].vMrc.t) ?? 0,
            'clientOtc': num.tryParse(_opts[i].cOtc.t) ?? 0,
            'clientMrc': num.tryParse(_opts[i].cMrc.t) ?? 0,
            if (_ip) 'vendorIpMrc': num.tryParse(_opts[i].vIp.t) ?? 0,
            if (_ip) 'clientIpMrc': num.tryParse(_opts[i].cIp.t) ?? 0,
            if (_opts[i].sla.t.isNotEmpty) 'slaPct': num.tryParse(_opts[i].sla.t),
            'notes': _opts[i].notes.t,
          },
      ],
    };
    final r = await runAction(context, () => context.read<ApiClient>().put('/quotes/${widget.quote['id']}/options', body), success: 'Quote options saved');
    if (r != null && mounted) Navigator.pop(context, true);
  }

  @override
  Widget build(BuildContext context) {
    return FormPage(
      title: 'Options · ${widget.quote['code']}',
      formKey: _key,
      onSave: _save,
      children: [
        Field('Contract months *', _months, keyboard: TextInputType.number,
            validator: (v) => (int.tryParse(v ?? '') ?? 0) < 1 ? 'Required' : null),
        for (var i = 0; i < _opts.length; i++) _card(i),
        if (_opts.length < 3)
          OutlinedButton.icon(onPressed: () => setState(() => _opts.add(_Opt())), icon: const Icon(Icons.add), label: Text('Add Quote-${_opts.length + 1}')),
      ],
    );
  }

  Widget _card(int i) {
    final o = _opts[i];
    final (total, margin) = o.totals(_m);
    void changed(String _) => setState(() {});
    Widget num2(String a, TextEditingController ca, String b, TextEditingController cb, {bool req = false}) => Row(children: [
          Expanded(child: Field(a, ca, keyboard: TextInputType.number, validator: req ? (v) => (num.tryParse(v ?? '') ?? 0) > 0 ? null : '> 0' : null)),
          const SizedBox(width: 8),
          Expanded(child: Field(b, cb, keyboard: TextInputType.number)),
        ]);
    return Card(
      margin: const EdgeInsets.only(bottom: 12),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(12, 4, 12, 8),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            Expanded(child: Text('Quote-${i + 1}', style: const TextStyle(fontWeight: FontWeight.w600))),
            if (_opts.length > 1)
              IconButton(icon: const Icon(Icons.delete_outline), onPressed: () => setState(() => _opts.removeAt(i).dispose())),
          ]),
          Choice<String>('ISP *', o.vendorId, [for (final v in widget.isps) ('${v['id']}', '${v['name']}')], (v) => setState(() => o.vendorId = v),
              validator: (v) => v == null ? 'Pick the ISP' : null),
          Focus(
            onFocusChange: (_) => changed(''),
            child: Column(children: [
              num2('Client MRC ₹ *', o.cMrc, 'Client OTC ₹', o.cOtc, req: true),
              num2('ISP MRC ₹', o.vMrc, 'ISP OTC ₹', o.vOtc),
              if (_ip) num2('Client IP ₹/mo', o.cIp, 'ISP IP ₹/mo', o.vIp),
              Row(children: [
                Expanded(child: Field('SLA %', o.sla, keyboard: TextInputType.number)),
                const SizedBox(width: 8),
                Expanded(flex: 2, child: Field('Notes', o.notes)),
              ]),
            ]),
          ),
          Text('Contract ${money(total)} · margin ${money(margin)}',
              style: TextStyle(fontWeight: FontWeight.w600, color: margin < 0 ? Theme.of(context).colorScheme.error : Colors.green.shade700)),
        ]),
      ),
    );
  }
}
