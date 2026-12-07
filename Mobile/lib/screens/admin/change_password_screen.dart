import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../api/api_client.dart';
import '../../state/auth_state.dart';

final _pattern = RegExp(r'^(?=.*[A-Za-z])(?=.*[0-9]).{8,72}$');

/// POST /auth/change-password. With `forced`, shown after sign-in when the
/// account still has a temporary password (no back button, sign-out instead).
class ChangePasswordScreen extends StatefulWidget {
  const ChangePasswordScreen({super.key, this.forced = false});
  final bool forced;

  @override
  State<ChangePasswordScreen> createState() => _ChangePasswordScreenState();
}

class _ChangePasswordScreenState extends State<ChangePasswordScreen> {
  final _key = GlobalKey<FormState>();
  final _current = TextEditingController();
  final _new = TextEditingController();
  final _again = TextEditingController();
  bool _busy = false;
  bool _show = false;
  String? _error;

  @override
  void dispose() {
    _current.dispose();
    _new.dispose();
    _again.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    if (!_key.currentState!.validate()) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    final auth = context.read<AuthState>();
    try {
      await context.read<ApiClient>().post('/auth/change-password', {'currentPassword': _current.text, 'newPassword': _new.text});
      auth.passwordChanged();
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Password changed')));
      if (!widget.forced) Navigator.pop(context);
    } on ApiException catch (e) {
      setState(() => _error = e.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final auth = context.read<AuthState>();
    InputDecoration deco(String label) => InputDecoration(
          labelText: label,
          border: const OutlineInputBorder(),
          suffixIcon: IconButton(icon: Icon(_show ? Icons.visibility_off : Icons.visibility), onPressed: () => setState(() => _show = !_show)),
        );
    return Scaffold(
      appBar: AppBar(
        title: const Text('Change password'),
        automaticallyImplyLeading: !widget.forced,
        actions: [if (widget.forced) TextButton(onPressed: () => auth.signOut(), child: const Text('Sign out'))],
      ),
      body: Form(
        key: _key,
        child: ListView(padding: const EdgeInsets.all(16), children: [
          if (widget.forced)
            const Padding(
              padding: EdgeInsets.only(bottom: 16),
              child: Text('You are using a temporary password. Choose your own to continue.'),
            ),
          TextFormField(
            controller: _current,
            obscureText: !_show,
            decoration: deco(widget.forced ? 'Temporary password' : 'Current password'),
            validator: (v) => (v ?? '').isEmpty ? 'Required' : null,
          ),
          const SizedBox(height: 12),
          TextFormField(
            controller: _new,
            obscureText: !_show,
            decoration: deco('New password'),
            validator: (v) {
              if (!_pattern.hasMatch(v ?? '')) return '8–72 characters with at least one letter and one number';
              if (v == _current.text) return 'Must differ from the current one';
              return null;
            },
          ),
          const SizedBox(height: 12),
          TextFormField(
            controller: _again,
            obscureText: !_show,
            decoration: deco('New password again'),
            validator: (v) => v != _new.text ? 'Does not match' : null,
          ),
          if (_error != null) Padding(padding: const EdgeInsets.only(top: 12), child: Text(_error!, style: TextStyle(color: Theme.of(context).colorScheme.error))),
          const SizedBox(height: 20),
          FilledButton(
            onPressed: _busy ? null : _save,
            child: _busy ? const SizedBox(height: 20, width: 20, child: CircularProgressIndicator(strokeWidth: 2)) : const Text('Change password'),
          ),
        ]),
      ),
    );
  }
}
