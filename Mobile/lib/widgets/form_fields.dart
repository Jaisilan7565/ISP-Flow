import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:intl/intl.dart';

/// Same patterns the server validates with (validation/rules.js), so most
/// mistakes are caught before sending.
final _email = RegExp(r'^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$');
final _phone = RegExp(r'^\+?[0-9][0-9 -]{8,16}[0-9]$');
final _gstin = RegExp(r'^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$');
final _pincode = RegExp(r'^[1-9][0-9]{5}$');

String? vRequired(String? v) => (v ?? '').trim().isEmpty ? 'Required' : null;
String? vEmail(String? v) => (v ?? '').trim().isEmpty || _email.hasMatch(v!.trim()) ? null : 'Enter a valid email';
String? vPhone(String? v) => (v ?? '').trim().isEmpty || _phone.hasMatch(v!.trim()) ? null : '10–15 digits';
String? vGstin(String? v) =>
    (v ?? '').trim().isEmpty || _gstin.hasMatch(v!.trim().toUpperCase()) ? null : '15-character GSTIN, e.g. 29ABCDE1234F1Z5';
String? vPincode(String? v) => (v ?? '').trim().isEmpty || _pincode.hasMatch(v!.trim()) ? null : '6-digit pincode';
String? vNumber(String? v) => (v ?? '').trim().isEmpty || num.tryParse(v!.trim()) != null ? null : 'Enter a number';

String? Function(String?) both(String? Function(String?) a, String? Function(String?) b) =>
    (v) => a(v) ?? b(v);

/// Outlined text field with consistent spacing.
class Field extends StatelessWidget {
  const Field(this.label, this.controller,
      {super.key,
      this.validator,
      this.keyboard,
      this.maxLines = 1,
      this.hint,
      this.prefix,
      this.suffix,
      this.readOnly = false,
      this.onTap,
      this.caps = TextCapitalization.none});
  final String label;
  final TextEditingController controller;
  final String? Function(String?)? validator;
  final TextInputType? keyboard;
  final int maxLines;
  final String? hint;
  final String? prefix;
  final Widget? suffix;
  final bool readOnly;
  final VoidCallback? onTap;
  final TextCapitalization caps;

  @override
  Widget build(BuildContext context) {
    final numeric = keyboard == TextInputType.number;
    return Padding(
      padding: const EdgeInsets.only(bottom: 14),
      child: TextFormField(
        controller: controller,
        validator: validator,
        keyboardType: numeric ? const TextInputType.numberWithOptions(decimal: true) : keyboard,
        inputFormatters: numeric ? [FilteringTextInputFormatter.allow(RegExp(r'[0-9.]'))] : null,
        minLines: 1,
        maxLines: maxLines,
        readOnly: readOnly,
        onTap: onTap,
        textCapitalization: caps,
        decoration: InputDecoration(
          labelText: label,
          hintText: hint,
          prefixText: prefix,
          suffixIcon: suffix,
          border: const OutlineInputBorder(),
        ),
      ),
    );
  }
}

/// Dropdown over (value, label) pairs.
class Choice<T> extends StatelessWidget {
  const Choice(this.label, this.value, this.options, this.onChanged, {super.key, this.validator});
  final String label;
  final T? value;
  final List<(T, String)> options;
  final ValueChanged<T?> onChanged;
  final String? Function(T?)? validator;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 14),
      child: DropdownButtonFormField<T>(
        initialValue: value,
        isExpanded: true,
        validator: validator,
        decoration: InputDecoration(labelText: label, border: const OutlineInputBorder()),
        items: [for (final (v, l) in options) DropdownMenuItem(value: v, child: Text(l, overflow: TextOverflow.ellipsis))],
        onChanged: onChanged,
      ),
    );
  }
}

/// Read-only field that opens a date picker. Stores yyyy-MM-dd in the controller.
class DateField extends StatelessWidget {
  const DateField(this.label, this.controller, {super.key, this.required = false, this.lastDate, this.firstDate});
  final String label;
  final TextEditingController controller;
  final bool required;
  final DateTime? lastDate;
  final DateTime? firstDate;

  @override
  Widget build(BuildContext context) {
    return Field(
      label,
      controller,
      readOnly: true,
      validator: required ? vRequired : null,
      suffix: const Icon(Icons.calendar_today, size: 18),
      onTap: () async {
        final now = DateTime.now();
        final cur = DateTime.tryParse(controller.text) ?? now;
        final d = await showDatePicker(
          context: context,
          initialDate: cur,
          firstDate: firstDate ?? DateTime(2015),
          lastDate: lastDate ?? DateTime(now.year + 5),
        );
        if (d != null) controller.text = DateFormat('yyyy-MM-dd').format(d);
      },
    );
  }
}

String todayIso() => DateFormat('yyyy-MM-dd').format(DateTime.now());

/// Removes empty strings / nulls so optional fields are simply omitted.
Map<String, dynamic> compact(Map<String, dynamic> m) =>
    Map.fromEntries(m.entries.where((e) => e.value != null && !(e.value is String && (e.value as String).trim().isEmpty)));

/// Text of a controller, trimmed.
extension Txt on TextEditingController {
  String get t => text.trim();
}

/// Standard form page: scrollable body + save button that shows a spinner.
class FormPage extends StatefulWidget {
  const FormPage({super.key, required this.title, required this.formKey, required this.children, required this.onSave, this.saveLabel = 'Save'});
  final String title;
  final GlobalKey<FormState> formKey;
  final List<Widget> children;
  final Future<void> Function() onSave;
  final String saveLabel;

  @override
  State<FormPage> createState() => _FormPageState();
}

class _FormPageState extends State<FormPage> {
  bool _busy = false;

  Future<void> _save() async {
    if (!widget.formKey.currentState!.validate()) return;
    setState(() => _busy = true);
    try {
      await widget.onSave();
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: Text(widget.title)),
      body: Form(
        key: widget.formKey,
        child: ListView(padding: const EdgeInsets.fromLTRB(16, 16, 16, 100), children: widget.children),
      ),
      bottomNavigationBar: SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(12),
          child: FilledButton(
            onPressed: _busy ? null : _save,
            style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(50)),
            child: _busy
                ? const SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2))
                : Text(widget.saveLabel),
          ),
        ),
      ),
    );
  }
}

class FormSection extends StatelessWidget {
  const FormSection(this.text, {super.key});
  final String text;

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.only(top: 8, bottom: 12),
        child: Text(text, style: Theme.of(context).textTheme.titleSmall?.copyWith(color: Theme.of(context).colorScheme.primary)),
      );
}
