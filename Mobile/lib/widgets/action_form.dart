import 'package:flutter/material.dart';
import 'package:intl/intl.dart';

import 'actions.dart';
import 'form_fields.dart';

enum FType { text, multiline, number, integer, date, dateTime, choice, toggle, phone, email }

/// One field of a server action form. `key` is the JSON key the API expects.
class FSpec {
  const FSpec(this.key, this.label,
      {this.type = FType.text, this.required = false, this.options = const [], this.initial, this.hint, this.validator, this.minLength = 0});
  final String key;
  final String label;
  final FType type;
  final bool required;
  final List<(String, String)> options;
  final dynamic initial;
  final String? hint;
  final String? Function(String?)? validator;
  final int minLength;
}

/// Generic form page for one server action: renders the fields, builds the JSON
/// body (numbers as numbers, blanks omitted) and calls `submit`. Pops `true` on success.
class ActionFormScreen extends StatefulWidget {
  const ActionFormScreen({super.key, required this.title, required this.fields, required this.submit, this.saveLabel = 'Save', this.intro, this.success});
  final String title;
  final List<FSpec> fields;
  final Future<dynamic> Function(Map<String, dynamic> body) submit;
  final String saveLabel;
  final String? intro;
  final String? success;

  @override
  State<ActionFormScreen> createState() => _ActionFormScreenState();
}

class _ActionFormScreenState extends State<ActionFormScreen> {
  final _key = GlobalKey<FormState>();
  final Map<String, TextEditingController> _text = {};
  final Map<String, dynamic> _values = {};

  @override
  void initState() {
    super.initState();
    for (final f in widget.fields) {
      switch (f.type) {
        case FType.choice:
          _values[f.key] = f.initial ?? (f.required && f.options.isNotEmpty ? f.options.first.$1 : null);
        case FType.toggle:
          _values[f.key] = f.initial == true;
        default:
          _text[f.key] = TextEditingController(text: f.initial == null ? '' : '${f.initial}');
      }
    }
  }

  @override
  void dispose() {
    for (final c in _text.values) {
      c.dispose();
    }
    super.dispose();
  }

  Map<String, dynamic> _body() {
    final out = <String, dynamic>{};
    for (final f in widget.fields) {
      switch (f.type) {
        case FType.choice:
        case FType.toggle:
          if (_values[f.key] != null) out[f.key] = _values[f.key];
        case FType.number:
          final n = num.tryParse(_text[f.key]!.t);
          if (n != null) out[f.key] = n;
        case FType.integer:
          final n = int.tryParse(_text[f.key]!.t);
          if (n != null) out[f.key] = n;
        case FType.dateTime:
          final d = DateTime.tryParse(_text[f.key]!.t.replaceFirst(' ', 'T'));
          if (d != null) out[f.key] = d.toUtc().toIso8601String();
        default:
          if (_text[f.key]!.t.isNotEmpty) out[f.key] = _text[f.key]!.t;
      }
    }
    return out;
  }

  Future<void> _save() async {
    final r = await runAction(context, () => widget.submit(_body()), success: widget.success);
    if (r != null && mounted) Navigator.pop(context, true);
  }

  String? Function(String?)? _validator(FSpec f) {
    final checks = <String? Function(String?)>[
      if (f.required) vRequired,
      if (f.minLength > 0) (v) => (v ?? '').trim().isNotEmpty && v!.trim().length < f.minLength ? 'At least ${f.minLength} characters' : null,
      if (f.type == FType.number || f.type == FType.integer) vNumber,
      if (f.type == FType.phone) vPhone,
      if (f.type == FType.email) vEmail,
      if (f.validator != null) f.validator!,
    ];
    if (checks.isEmpty) return null;
    return (v) {
      for (final c in checks) {
        final r = c(v);
        if (r != null) return r;
      }
      return null;
    };
  }

  Widget _field(FSpec f) {
    final label = f.required ? '${f.label} *' : f.label;
    switch (f.type) {
      case FType.choice:
        return Choice<String>(label, _values[f.key] as String?, f.options, (v) => setState(() => _values[f.key] = v),
            validator: f.required ? (v) => v == null ? 'Required' : null : null);
      case FType.toggle:
        return SwitchListTile(contentPadding: EdgeInsets.zero, title: Text(f.label), value: _values[f.key] as bool,
            onChanged: (v) => setState(() => _values[f.key] = v));
      case FType.date:
        return DateField(label, _text[f.key]!, required: f.required);
      case FType.dateTime:
        return _DateTimeField(label, _text[f.key]!, required: f.required);
      case FType.multiline:
        return Field(label, _text[f.key]!, maxLines: 5, hint: f.hint, validator: _validator(f));
      case FType.number:
      case FType.integer:
        return Field(label, _text[f.key]!, keyboard: TextInputType.number, hint: f.hint, validator: _validator(f));
      case FType.phone:
        return Field(label, _text[f.key]!, keyboard: TextInputType.phone, hint: f.hint, validator: _validator(f));
      case FType.email:
        return Field(label, _text[f.key]!, keyboard: TextInputType.emailAddress, hint: f.hint, validator: _validator(f));
      case FType.text:
        return Field(label, _text[f.key]!, hint: f.hint, validator: _validator(f));
    }
  }

  @override
  Widget build(BuildContext context) {
    return FormPage(
      title: widget.title,
      formKey: _key,
      onSave: _save,
      saveLabel: widget.saveLabel,
      children: [
        if (widget.intro != null) Padding(padding: const EdgeInsets.only(bottom: 16), child: Text(widget.intro!)),
        for (final f in widget.fields) _field(f),
      ],
    );
  }
}

/// Date + time picker. Stores "yyyy-MM-dd HH:mm" (local time) in the controller.
class _DateTimeField extends StatelessWidget {
  const _DateTimeField(this.label, this.controller, {this.required = false});
  final String label;
  final TextEditingController controller;
  final bool required;

  @override
  Widget build(BuildContext context) {
    return Field(
      label,
      controller,
      readOnly: true,
      validator: required ? vRequired : null,
      suffix: const Icon(Icons.schedule, size: 18),
      onTap: () async {
        final now = DateTime.now();
        final d = await showDatePicker(context: context, initialDate: now, firstDate: DateTime(now.year - 2), lastDate: now);
        if (d == null || !context.mounted) return;
        final t = await showTimePicker(context: context, initialTime: TimeOfDay.fromDateTime(now));
        if (t == null) return;
        controller.text = DateFormat('yyyy-MM-dd HH:mm').format(DateTime(d.year, d.month, d.day, t.hour, t.minute));
      },
    );
  }
}

/// Opens an ActionFormScreen and returns true when the action succeeded.
Future<bool> openActionForm(BuildContext context,
    {required String title,
    required List<FSpec> fields,
    required Future<dynamic> Function(Map<String, dynamic>) submit,
    String saveLabel = 'Save',
    String? intro,
    String? success}) async {
  final r = await Navigator.push<bool>(
    context,
    MaterialPageRoute(
        builder: (_) => ActionFormScreen(title: title, fields: fields, submit: submit, saveLabel: saveLabel, intro: intro, success: success)),
  );
  return r == true;
}
